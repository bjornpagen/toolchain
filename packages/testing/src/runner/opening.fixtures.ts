import type { NodeServices } from "@effect/platform-node/NodeServices"
import {
	Array as Arr,
	Context,
	Deferred,
	Duration,
	Effect,
	Fiber,
	Option,
	Result,
	Scope,
	String as Str
} from "effect"
import { threadCpuNow } from "#cpu.ts"
import { boolean, element, finite, type Gen, int } from "#gen.ts"
import { liveSleep, waitingOn } from "#live.ts"
import type { Need } from "#property.ts"
import { needCacheOf } from "#runner/case.ts"
import { needStallMillis } from "#runner/limits.ts"
import { moduleClosureAt } from "#runner/module-closure.ts"
import { runValuesOf } from "#runner/runs.ts"
import { ModuleClosure, type NeedFailed, RunValues, WorkerIndex } from "#runner/services.ts"
import { ownCpu, servantStarted } from "#runner/work.ts"

/** How much CPU (ms) one burst of a spending open spends before it yields, so its group's judge can read it. */
const BURST_MILLIS = 5

/** Spends `millis` of this process's CPU in bursts, yielding after each, so a live-clock timer runs between them. */
const spending = (millis: number): Effect.Effect<void> =>
	Effect.forEach(
		Array.from({ length: Math.ceil(millis / BURST_MILLIS) }, (_, at) => at),
		() =>
			Effect.andThen(
				Effect.sync(() => {
					const until = ownCpu() + BURST_MILLIS
					let spins = 0
					while (ownCpu() < until) {
						spins += 1
					}
					return spins
				}),
				Effect.yieldNow
			),
		{ discard: true }
	)

/** A need of key `key` and budget `budget` (ms of CPU) whose open spends `spend` ms of its process's CPU. */
const spendingNeed = (key: string, budget: number, spend: number): Need<void> => ({
	key,
	budget,
	runNeeds: [],
	open: Effect.as(spending(spend), Effect.void)
})

/** The budget (ms of CPU) every member of a planted group states: long enough that a burst's noise is a fraction of it. */
const MEMBER_BUDGET = 200

/** Whether a planted group spends under its members' budgets summed, or over them. */
const SPENDS = ["under", "over"] as const

type Spends = (typeof SPENDS)[number]

/** How a planted group's members share what it spends: evenly, or one member spends all of it. */
const SHARES = ["evenly", "one spends all"] as const

type Share = (typeof SHARES)[number]

/** A planted group of needs opened at once: how many, whether it spends under or over its budgets summed, and how. */
type Group = Readonly<{ members: number; spends: Spends; share: Share }>

/**
 * What a group spends in all, in ms of CPU, of its members' budgets summed: under, three fifths of it, which is more
 * than any one member's budget for a group of two or more (so judging the group by its largest budget fails it); over,
 * twice it.
 */
const spentOf = (group: Group): number =>
	(group.spends === "under" ? 0.6 : 2) * group.members * MEMBER_BUDGET

/** The group's needs: each MEMBER_BUDGET, spending its share of what the group spends. */
export const groupOf = (group: Group): Arr.NonEmptyReadonlyArray<Need<void>> => {
	const spent = spentOf(group)
	const shareOf = (at: number): number => {
		switch (group.share) {
			case "evenly":
				return spent / group.members
			case "one spends all":
				return at === 0 ? spent : 0
		}
	}
	return Arr.prepend(
		Array.from({ length: group.members - 1 }, (_, at) =>
			spendingNeed(`opening.fixtures.ts member ${at + 1}`, MEMBER_BUDGET, shareOf(at + 1))
		),
		spendingNeed("opening.fixtures.ts member 0", MEMBER_BUDGET, shareOf(0))
	)
}

/**
 * The worker threads a threaded need's open spends on: none, its main thread spending; or one or four of its own, its
 * main thread held in Atomics.wait until they have spent.
 */
const THREADS = [0, 1, 4] as const

/** A threaded need: the threads of its own its open spends on, and whether it spends under its budget or over it. */
type Threaded = Readonly<{ threads: (typeof THREADS)[number]; spends: Spends }>

/** Every threaded need: on its main thread, or on one or four threads of its own, spending under or over its budget. */
export const threadeds = finite((source): Threaded => ({
	threads: source.draw(element(THREADS)),
	spends: source.draw(element(SPENDS))
}))

/**
 * The budget (ms of CPU) a threaded need states, and so the wall time from its open's beginning its judge's timer first
 * reads it at, which the open's main thread, held until its spending ends, never lets it.
 */
const THREADED_BUDGET = 500

/** What a threaded need's open spends (ms of CPU): a fifth of its budget beside its threads' starts, or twice it. */
const threadedSpentOf = (threaded: Threaded): number =>
	(threaded.spends === "under" ? 0.2 : 2) * THREADED_BUDGET

/**
 * The program a threaded need's worker thread runs: whole-number sums until its thread has spent `micros` of CPU in
 * user mode, between its readings of it, then one more on the count `done` shares, which wakes the main thread waiting
 * on it, whatever the sums did. Written without types, since the thread evaluates its text.
 */
const THREAD_PROGRAM = `const { workerData } = require("node:worker_threads")
const done = new Int32Array(workerData.done)
let sum = 0
try {
	while (process.threadCpuUsage().user < workerData.micros) {
		for (let at = 0; at < 100000; at += 1) {
			sum += at
		}
	}
} finally {
	Atomics.add(done, 0, 1)
	Atomics.notify(done, 0)
}`

/**
 * `millis` of CPU spent on this process's main thread, which it holds until they are spent, or on `threads` worker
 * threads, an even share each, started with no arguments of the process's and the main thread held in Atomics.wait
 * until every one has spent its share and is gone from the process's tasks (a worker thread's task is named
 * WorkerThread), so its group's judge reads none of them there (runner/work.ts threadsStartedSince's threads gone).
 * A task listed whose name can no longer be read ended between the listing and the read, so it is gone and is not
 * counted: the threads end while the tasks are read, and a read that threw for one of them failed the open with ENOENT
 * (lane STARTER, 2026-12-26: opening#anOpenIsJudgedAsItEnds red on the gate of 17b2984, four threads, `open
 * /proc/self/task/66598/comm`; four threads ending beside such a listing threw in 44 of 300 rounds).
 */
const threadSpending = (threads: number, millis: number): Effect.Effect<void> =>
	Effect.asVoid(
		Effect.sync(() => {
			if (threads === 0) {
				const until = ownCpu() + millis
				let spins = 0
				while (ownCpu() < until) {
					spins += 1
				}
				return spins
			}
			const { Worker } = process.getBuiltinModule("node:worker_threads")
			const fs = process.getBuiltinModule("node:fs")
			const tasks = () =>
				Arr.filter(fs.readdirSync("/proc/self/task"), (task) =>
					Result.try(() => fs.readFileSync(`/proc/self/task/${task}/comm`, "utf8")).pipe(
						Result.getSuccess,
						Option.exists(Str.startsWith("WorkerThread"))
					)
				).length
			const before = tasks()
			const done = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
			const started = Array.from(
				{ length: threads },
				() =>
					new Worker(THREAD_PROGRAM, {
						eval: true,
						execArgv: [],
						workerData: { done: done.buffer, micros: (millis / threads) * 1000 }
					})
			)
			for (let seen = Atomics.load(done, 0); seen < threads; seen = Atomics.load(done, 0)) {
				Atomics.wait(done, 0, seen)
			}
			while (tasks() > before) {
				Atomics.wait(done, 0, threads, 1)
			}
			return started.length
		})
	)

/** A threaded need: THREADED_BUDGET, its open spending as `threaded` says on the threads it says. */
export const threadedNeed = (threaded: Threaded): Need<void> => ({
	key: `opening.fixtures.ts on ${String(threaded.threads)} threads, ${threaded.spends}`,
	budget: THREADED_BUDGET,
	runNeeds: [],
	open: Effect.as(threadSpending(threaded.threads, threadedSpentOf(threaded)), Effect.void)
})

/** How long a declared wait of a waiting need's open waits, in stall windows of WAIT_STALL. */
const WAIT_WINDOWS = 3

/** The stall window a waiting need's open is judged under, in milliseconds: a meta-test's own, short. */
export const WAIT_STALL = 200

/**
 * A need whose open waits spending nothing: when `declared`, WAIT_WINDOWS stall windows of wall time in a declared wait
 * on another process's work (live.ts waitingOn), which then ends and the need opens; else on nothing that ever comes, a
 * stall only its judge ends. The undeclared wait was a sleep of the same wall time, which under load ended before a
 * whole window of time the judged process could run had passed (its waits to run take time out of the window), so the
 * need opened where it stalls (lane TEARDOWN, 2026-11-29: opening#declaredWaitsDoNotStall red on GATE's tc-gate at
 * e40f05df and on every gate of 85d1c95b, load 370 to 600): no wall time decides that verdict now, only the judge.
 */
/** WAIT_WINDOWS stall windows of wall time, declared as a wait on another process's work. */
const declaredWait = Duration.millis(WAIT_WINDOWS * WAIT_STALL).pipe(
	liveSleep,
	waitingOn("opening.fixtures.ts's wait")
)

export const waitingNeed = (declared: boolean): Need<void> => ({
	key: `opening.fixtures.ts waits ${declared ? "declared" : "undeclared"}`,
	budget: MEMBER_BUDGET,
	runNeeds: [],
	open: Effect.as(declared ? declaredWait : Effect.never, Effect.void)
})

/**
 * Which process of a readying's tree spends its kernel work, the work the kernel does on the tree's CPU for the machine
 * under load (cpu.ts Cpu: reclaim, swap, faults): the readying process itself; a child it waits on, alive as the judge
 * reads it; or a child it starts synchronously, reaped as the start returns.
 */
const SPENDERS = [
	"the readying process",
	"a child it waits on",
	"a child it starts synchronously"
] as const

type Spender = (typeof SPENDERS)[number]

/** A readying under load or not: whether the kernel works beside its open, and in which process of its tree. */
type Loaded = Readonly<{ kernel: boolean; spender: Spender }>

/** Every loaded readying: with the kernel's work or without it, in each process of the tree. */
export const loadeds = finite((source): Loaded => ({
	kernel: source.draw(boolean),
	spender: source.draw(element(SPENDERS))
}))

/** The budget (ms of CPU) a loaded readying's need states: its work, a child's start among it, a fraction of it. */
const LOADED_BUDGET = 1000

/** The work (ms, cpu.ts Cpu) a loaded readying's open spends of its own after its kernel work, in bursts. */
const LOADED_WORK = LOADED_BUDGET / 5

/** The kernel's work (ms of system time) beside a loaded readying: three budgets, past any bound that counted it. */
const KERNEL_MILLIS = 3 * LOADED_BUDGET

/**
 * One round of kernel work: 64 MiB of memory no process touched yet, each 4 KiB page faulted in by a write of one byte
 * and zeroed by the kernel, then freed, so the next round faults its pages again. Of 1,809.7 ms of system time a loop of
 * it spent 79.5 ms in user mode, its process's start among it (lane TESTRES-READY, cassowary, 2026-11-30). Written
 * without types, since a child runs its text (childProgram).
 */
const faultedRound = () => {
	const page = 4096
	const bytes = 64 * 1024 * 1024
	const buffer = new ArrayBuffer(bytes)
	const view = new Uint8Array(buffer)
	for (let at = 0; at < bytes; at += page) {
		view[at] = 1
	}
	buffer.transfer(0)
}

/** The system time (ms) the kernel spends beside a readying: KERNEL_MILLIS under load, none without. */
const kernelOf = (loaded: Loaded): number => (loaded.kernel ? KERNEL_MILLIS : 0)

/** The program a loaded readying's child runs: rounds of faultedRound until its system time is `kernel` ms. */
const childProgram = (kernel: number): string => `const round = ${faultedRound.toString()}
const since = process.cpuUsage()
while (process.cpuUsage(since).system < ${String(kernel * 1000)}) {
	round()
}`

/** `kernel` ms of system time in this process, a round of faultedRound at a time, yielding after each. */
const kernelHere = (kernel: number): Effect.Effect<void> =>
	Effect.suspend(() => {
		const since = process.cpuUsage()
		const rounds: Effect.Effect<void> = Effect.suspend(() =>
			process.cpuUsage(since).system >= kernel * 1000
				? Effect.void
				: Effect.sync(faultedRound).pipe(Effect.andThen(Effect.yieldNow), Effect.andThen(rounds))
		)
		return rounds
	})

/** childProgram in a child this process waits on, alive, until it exits. */
const kernelInChild = (kernel: number): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		const child = process
			.getBuiltinModule("node:child_process")
			.spawn(process.execPath, ["-e", childProgram(kernel)], { stdio: "ignore" })
		child.once("exit", () => resume(Effect.void))
		return Effect.sync(() => {
			child.kill("SIGKILL")
		})
	})

/** childProgram in a child this process starts synchronously, its main thread held until the child is reaped. */
const kernelInSynchronousChild = (kernel: number): Effect.Effect<void> =>
	Effect.sync(() => {
		process
			.getBuiltinModule("node:child_process")
			.spawnSync(process.execPath, ["-e", childProgram(kernel)], { stdio: "ignore" })
	})

/** The kernel's work beside a loaded readying, in its spender. */
const kernelIn = (loaded: Loaded): Effect.Effect<void> => {
	switch (loaded.spender) {
		case "the readying process":
			return kernelHere(kernelOf(loaded))
		case "a child it waits on":
			return kernelInChild(kernelOf(loaded))
		case "a child it starts synchronously":
			return kernelInSynchronousChild(kernelOf(loaded))
	}
}

/**
 * A need whose open is the same work under load or not: its spender's kernel work (KERNEL_MILLIS of system time under
 * load, none without), then LOADED_WORK of its own work in bursts, so its judge reads it after the kernel's work, under
 * LOADED_BUDGET.
 */
export const loadedNeed = (loaded: Loaded): Need<void> => ({
	key: `opening.fixtures.ts ${loaded.kernel ? "loaded" : "unloaded"}, ${loaded.spender}`,
	budget: LOADED_BUDGET,
	runNeeds: [],
	open: kernelIn(loaded).pipe(Effect.andThen(spending(LOADED_WORK)), Effect.as(Effect.void))
})

/**
 * The context a worker's needs open in, as a worker of one gives it: the caller's scope with the platform, worker 0 of
 * 1, this package's module closures and no run need values.
 */
const needContext = Effect.gen(function* () {
	const scope = yield* Scope.Scope
	const platform = yield* Effect.context<NodeServices>()
	const closures = yield* moduleClosureAt(process.cwd(), Option.none())
	return platform.pipe(
		Context.add(WorkerIndex, { index: 0, workers: 1 }),
		Context.add(ModuleClosure, closures),
		Context.add(RunValues, runValuesOf([])),
		Context.add(Scope.Scope, scope)
	)
})

/** A need cache of this process, as a worker keeps one, its groups judged under `stall`, its needs opening in needContext. */
export const cacheOf = (stall: number) =>
	Effect.flatMap(needContext, (context) => needCacheOf(Effect.succeed(context), stall))

/**
 * How a planted worker's services build, waited on by one need whose open spends nothing: spending twice that need's
 * budget, on this process's main thread in bursts; spending twice a load's bound under WAIT_STALL on its main thread,
 * which it holds, so only the reading as it ends sees it; stalling, waiting on nothing that comes; or waiting on nothing
 * that comes until the one open waiting on it is released, which abandons it.
 */
const BUILDS = [
	"spending twice its need's budget",
	"spending twice a load's bound, its main thread held",
	"stalling",
	"abandoned, its one open released"
] as const

type Build = (typeof BUILDS)[number]

/** Every planted build (Build). */
export const builds: Gen<Build> = element(BUILDS)

/** The budget (ms of CPU) of the need a planted build is waited on by, whose open spends nothing. */
const BUILT_BUDGET = 50

/** A need of key `key` and BUILT_BUDGET whose open spends nothing. */
const idleNeed = (key: string): Need<void> => ({
	key,
	budget: BUILT_BUDGET,
	runNeeds: [],
	open: Effect.succeed(Effect.void)
})

/** A planted build of `context`, as `build` says (Build), `begun` filled as it begins. */
const buildOf = <A>(build: Build, context: A, begun: Deferred.Deferred<void>): Effect.Effect<A> => {
	const built = (): Effect.Effect<A> => {
		switch (build) {
			case "spending twice its need's budget":
				return Effect.as(spending(2 * BUILT_BUDGET), context)
			case "spending twice a load's bound, its main thread held":
				return Effect.as(threadSpending(0, 2 * WAIT_STALL), context)
			case "stalling":
			case "abandoned, its one open released":
				return Effect.never
		}
	}
	return begun.pipe(Deferred.succeed<void>(undefined), Effect.andThen(Effect.suspend(built)))
}

/**
 * What a planted build gave the one need that waits on it, its services built from needContext as `build` says under
 * WAIT_STALL: the budget its worker would tell its pool of the opening before the build (NeedCache budget), and of an
 * opening of no need then; how the need's open ended (as endingOf says, a failure its services' build gave it named as
 * theirs), or, abandoned, its ask given up as a refused property's is once the build began and the need released; and
 * the budget it would tell of another need once the build has ended or was stopped.
 */
export const builtOf = (build: Build) =>
	Effect.gen(function* () {
		const context = yield* needContext
		const begun = yield* Deferred.make<void>()
		const cache = yield* needCacheOf(buildOf(build, context, begun), WAIT_STALL)
		const need = idleNeed("opening.fixtures.ts waits on its services")
		const told = cache.budget([need])
		const none = cache.budget([])
		if (build === "abandoned, its one open released") {
			const asking = yield* cache.opened([need]).pipe(Effect.exit, Effect.forkChild)
			yield* Deferred.await(begun)
			yield* Fiber.interrupt(asking)
			yield* cache.release([need.key])
			return {
				told,
				none,
				ended: "released",
				after: cache.budget([idleNeed("opening.fixtures.ts after its services")])
			}
		}
		const opened = yield* Effect.result(cache.opened([need]))
		const ended = endingOf(opened)
		return {
			told,
			none,
			ended:
				Result.isFailure(opened) &&
				Str.startsWith("its worker's services did not build: ")(opened.failure.message)
					? `its services: ${ended}`
					: ended,
			after: cache.budget([idleNeed("opening.fixtures.ts after its services")])
		}
	})

/**
 * What a planted build gives by the specification (builtOf): a told budget of the need's and a load's bound, the stall
 * window on each leg, and none for no need; the need opened, or failed by its services' build, over its bound or
 * stalled, or released; and the need's budget alone once the build ended, or the need's and a load's bound again once
 * it was stopped, since the next open builds the services again.
 */
export const expectedBuiltOf = (build: Build) => {
	const endedOf = (): string => {
		switch (build) {
			case "spending twice its need's budget":
				return "opened"
			case "spending twice a load's bound, its main thread held":
				return "its services: over its budget"
			case "stalling":
				return "its services: stalled"
			case "abandoned, its one open released":
				return "released"
		}
	}
	return {
		told: BUILT_BUDGET + WAIT_STALL,
		none: 0,
		ended: endedOf(),
		after: build === "abandoned, its one open released" ? BUILT_BUDGET + WAIT_STALL : BUILT_BUDGET
	}
}

/** Every planted group: one to three needs, spending under or over their budgets summed, evenly or by one alone. */
export const groups = finite((source): Group => ({
	members: source.draw(int(1, 3)),
	spends: source.draw(element(SPENDS)),
	share: source.draw(element(SHARES))
}))

/** How a group's open ended, as its property judges it: opened, or failed naming the leg that fired, or otherwise. */
export const endingOf = (opened: Result.Result<void, NeedFailed>): string =>
	Result.match(opened, {
		onSuccess: () => "opened",
		onFailure: (failed) =>
			Str.includes("of CPU, its budget")(failed.message)
				? "over its budget"
				: Str.includes("under the")(failed.message) &&
					  Str.includes("that shows progress over its stall window")(failed.message)
					? "stalled"
					: failed.message
	})

/** The runner's stall window, which a group of spending needs never comes near. */
export const RUNNER_STALL = needStallMillis

/**
 * Work of the process's beside a group's open, made while the open waits for it: none; another fiber's, on the main
 * thread, which the open's go resumes inline on the open's own stack; or a thread's, one the process started before the
 * group began, which the open's go wakes; or a child's the process starts for another process's cases (runner/work.ts
 * servantStarted) as the open goes, there still as the group is judged or gone and waited for by then.
 */
const BESIDES = [
	"nothing",
	"another fiber's work on the main thread",
	"a thread's work, the thread there before the group",
	"a servant's work, there still",
	"a servant's work, gone"
] as const

type Beside = (typeof BESIDES)[number]

/** Where a beside need's open spends its own work: on its own fiber, or on a fiber it forks and joins. */
const ONS = ["its own fiber", "a fiber it forks"] as const

type On = (typeof ONS)[number]

/** A need whose open spends its own work beside the process's work (Beside), under its budget or over it, on `on`. */
type Besided = Readonly<{ beside: Beside; spends: Spends; on: On }>

/** Every Besided: the process's work beside it, under or over its budget, on its own fiber or one it forks. */
export const besideds = finite((source): Besided => ({
	beside: source.draw(element(BESIDES)),
	spends: source.draw(element(SPENDS)),
	on: source.draw(element(ONS))
}))

/** The budget (ms of CPU) a beside need states. */
const BESIDE_BUDGET = 100

/** The work (ms of CPU) the process does beside a beside need's open: three of its budgets. */
const BESIDE_MILLIS = 3 * BESIDE_BUDGET

/** What a beside need's open spends of its own (ms of CPU): a fifth of its budget, or twice it. */
const besideSpentOf = (besided: Besided): number =>
	(besided.spends === "under" ? 0.2 : 2) * BESIDE_BUDGET

/** Spends `millis` of this thread's CPU, on it, now. */
const threadSpent = (millis: number): void => {
	const until = threadCpuNow() + millis
	let now = threadCpuNow()
	while (now < until) {
		now = threadCpuNow()
	}
}

/**
 * The program of the thread there before the group: it waits until the signal's first cell is 1, spends `micros` of its
 * own CPU, then sets the second cell and wakes whoever waits on it, and lives on until the third cell is set, so it is
 * there as the group's judge reads it (a thread gone is read by no reading of its own, runner/work.ts
 * threadsStartedSince). Written without types, since the thread evaluates its text.
 */
const BESIDE_THREAD_PROGRAM = `const { workerData } = require("node:worker_threads")
const signal = new Int32Array(workerData.signal)
Atomics.wait(signal, 0, 0)
while (process.threadCpuUsage().user < workerData.micros) {
	for (let at = 0; at < 100000; at += 1) {}
}
Atomics.store(signal, 1, 1)
Atomics.notify(signal, 1)
Atomics.wait(signal, 2, 0)`

/** The program of a servant: it spends `micros` of its own CPU, says so, and stays or ends. */
const servantProgram = (stays: boolean): string => `
while (process.cpuUsage().user < ${String(BESIDE_MILLIS * 1000)}) {
	for (let at = 0; at < 100000; at += 1) {}
}
process.stdout.write("spent")
${stays ? "setInterval(() => {}, 1000)" : ""}`

/** A servant started as the open goes, which waits until it has spent BESIDE_MILLIS and, unless it `stays`, is gone. */
const servantBeside = (stays: boolean): Effect.Effect<Effect.Effect<void>, never, Scope.Scope> =>
	Effect.map(Effect.scope, (scope) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const child = process
					.getBuiltinModule("node:child_process")
					.spawn(process.execPath, ["-e", servantProgram(stays)], {
						stdio: ["ignore", "pipe", "ignore"]
					})
				servantStarted(child)
				return child
			}),
			(child) => Effect.sync(() => child.kill("SIGKILL"))
		).pipe(
			Scope.provide(scope),
			Effect.flatMap((child) =>
				Effect.callback<void>((resume) => {
					const over = (): void => resume(Effect.void)
					if (stays) {
						child.stdout.once("data", over)
					} else {
						child.once("exit", over)
					}
				})
			)
		)
	)

/**
 * The process's work beside a group's open (Beside), made now, before the group begins: the effect the open runs to set
 * it going and wait until it is done. Another fiber's waits on the open's go and spends BESIDE_MILLIS on the main
 * thread; a thread's, started now and ended with the scope, waits on the go's signal and spends them on its own.
 */
export const besideOf = (
	beside: Beside
): Effect.Effect<Effect.Effect<void>, never, Scope.Scope> => {
	switch (beside) {
		case "nothing":
			return Effect.succeed(Effect.void)
		case "a servant's work, there still":
			return servantBeside(true)
		case "a servant's work, gone":
			return servantBeside(false)
		case "another fiber's work on the main thread":
			return Effect.all([Deferred.make<void>(), Deferred.make<void>()]).pipe(
				Effect.tap(([go, done]) =>
					Deferred.await(go).pipe(
						Effect.andThen(Effect.sync(() => threadSpent(BESIDE_MILLIS))),
						Effect.andThen(Deferred.succeed(done, undefined)),
						Effect.forkScoped
					)
				),
				Effect.map(([go, done]) =>
					go.pipe(Deferred.succeed<void>(undefined), Effect.andThen(Deferred.await(done)))
				)
			)
		case "a thread's work, the thread there before the group": {
			const signal = new Int32Array(new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT))
			const { Worker } = process.getBuiltinModule("node:worker_threads")
			const finished = Effect.callback<void>((resume) => {
				const waited = Atomics.waitAsync(signal, 1, 0)
				if (waited.async) {
					void waited.value.then(() => resume(Effect.void))
				} else {
					resume(Effect.void)
				}
			})
			return Effect.acquireRelease(
				Effect.sync(
					() =>
						new Worker(BESIDE_THREAD_PROGRAM, {
							eval: true,
							execArgv: [],
							workerData: { signal: signal.buffer, micros: BESIDE_MILLIS * 1000 }
						})
				),
				(thread) =>
					Effect.promise(() => {
						Atomics.store(signal, 2, 1)
						Atomics.notify(signal, 2)
						return thread.terminate()
					})
			).pipe(
				Effect.as(
					Effect.sync(() => {
						Atomics.store(signal, 0, 1)
						Atomics.notify(signal, 0)
					}).pipe(Effect.andThen(finished))
				)
			)
		}
	}
}

/**
 * A need whose open sets the process's work beside it going (`beside`, besideOf's) and waits until it is done, then
 * spends its own work (besideSpentOf) on `besided.on`: its own fiber, or a fiber it forks and joins.
 */
export const besideNeed = (besided: Besided, beside: Effect.Effect<void>): Need<void> => {
	const own = Effect.sync(() => threadSpent(besideSpentOf(besided)))
	return {
		key: `opening.fixtures.ts beside ${besided.beside}, ${besided.spends} on ${besided.on}`,
		budget: BESIDE_BUDGET,
		runNeeds: [],
		open: Effect.andThen(
			beside,
			besided.on === "its own fiber" ? own : own.pipe(Effect.forkChild, Effect.flatMap(Fiber.join))
		).pipe(Effect.as(Effect.void))
	}
}
