import type { NodeServices } from "@effect/platform-node/NodeServices"
import {
	Array as Arr,
	Context,
	Duration,
	Effect,
	Option,
	Result,
	Scope,
	String as Str
} from "effect"
import { boolean, element, finite, int } from "#gen.ts"
import { liveSleep, waitingOn } from "#live.ts"
import type { Need } from "#property.ts"
import { needCacheOf } from "#runner/case.ts"
import { needStallMillis } from "#runner/limits.ts"
import { moduleClosureAt } from "#runner/module-closure.ts"
import { runValuesOf } from "#runner/runs.ts"
import { ModuleClosure, type NeedFailed, RunValues, WorkerIndex } from "#runner/services.ts"
import { ownCpu } from "#runner/work.ts"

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
export type Loaded = Readonly<{ kernel: boolean; spender: Spender }>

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
				: Effect.andThen(Effect.andThen(Effect.sync(faultedRound), Effect.yieldNow), rounds)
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
	open: Effect.as(Effect.andThen(kernelIn(loaded), spending(LOADED_WORK)), Effect.void)
})

/**
 * A need cache of this process, as a worker keeps one, its groups judged under `stall`, its needs opening in the
 * caller's scope with the platform, worker 0 of 1, this package's module closures and no run need values.
 */
export const cacheOf = (stall: number) =>
	Effect.gen(function* () {
		const scope = yield* Scope.Scope
		const platform = yield* Effect.context<NodeServices>()
		const closures = yield* moduleClosureAt(process.cwd(), Option.none())
		const context = Context.add(
			Context.add(
				Context.add(
					Context.add(platform, WorkerIndex, { index: 0, workers: 1 }),
					ModuleClosure,
					closures
				),
				RunValues,
				runValuesOf([])
			),
			Scope.Scope,
			scope
		)
		return needCacheOf(Effect.succeed(context), stall)
	})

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
