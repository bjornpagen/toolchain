import { regex } from "arkregex"
import { Array as Arr, Config, Duration, Effect, FileSystem, Number as Num, Ref } from "effect"
import { boolean, element, finite, type Gen, int, map } from "#gen.ts"
import { HUNG_CLEANUP_GRACE, liveSleep, waitingOn, watchdogGraceMillis } from "#live.ts"
import { plantedBudget } from "#planted.fixtures.ts"
import { type Need, property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { UNRUN_BUDGET } from "#runner/budgets.fixtures.ts"
import { asInfrastructure } from "#runner/infrastructure.ts"
import { unwatched } from "#runner/observe.ts"
import type { Batch, Evaluator, SeriesOrder } from "#runner/protocol.ts"
import { WorkerIndex } from "#runner/services.ts"
import { helpersMark, helpersSince, helpersStated, ownCpu } from "#runner/work.ts"
import { syntaxOf } from "#syntax.ts"

/**
 * The pool's teardown property (pool.test.ts) runs a planted property on a pool of its own: this module is that
 * property, and the support of the property that runs it.
 */

/** Node's child processes, as the process holds them: the planted case starts its children outside any scope. */
const childProcesses = process.getBuiltinModule("node:child_process")

/** The variable of a worker's environment naming the file the planted property writes its child's process id to. */
export const CHILD_FILE = "TOOLCHAIN_TEST_CHILD_FILE"

/** The planted property's identity, as its pool's workers load it from the testing package's root. */
const PLANTED = "src/runner/pool.fixtures.ts#leavesChildren"

/**
 * What the planted property's case does: how many children it starts, one to three, and whether it then ends its
 * worker, or passes and leaves its worker running.
 */
export type Leaving = Readonly<{ children: number; endsItsWorker: boolean }>

/** The planted property's cases, as its space and the teardown property's draw them. */
export const leavings: Gen<Leaving> = (source) => ({
	children: source.draw(int(1, 3)),
	endsItsWorker: source.draw(boolean)
})

/**
 * A property planted to leave children behind its worker: its case starts as many children as its value says, each
 * running until it is ended, in its worker's process group, started as the runner's own work (runner/infrastructure.ts)
 * as a need's server is (resources/cluster.ts), so the guard follows none of them: a child the guard follows it records,
 * and once the child's worker has ended any process's sweep of the ended worker's record directories ends it
 * (runner/trace-reader-thread.ts swept), which ended every child of this property's while its children were its case's
 * own, the pool's end of the group unreached (its three kills survived). Each is unreferenced, so its worker may still
 * exit on its own, and the case writes their process ids, a line each, to the file CHILD_FILE names. Then it ends its
 * worker with SIGKILL, as its watchdog ends it (or the pool, past a phase's bound and grace), so nothing of the worker's
 * own ends a child, or passes, leaving its worker running with them.
 */
export const leavesChildren = property.exhaust(finite(leavings), {
	box: "one to three children, the worker ended or left running",
	needs: {},
	situations: [],
	check: () => (leaving) =>
		Effect.gen(function* () {
			const file = yield* Config.String(CHILD_FILE)
			const fs = yield* FileSystem.FileSystem
			const pids = yield* asInfrastructure(
				Effect.sync(() =>
					Array.from({ length: leaving.children }, () => {
						const child = childProcesses.spawn(
							process.execPath,
							["-e", "setInterval(() => undefined, 2 ** 30)"],
							{ stdio: "ignore" }
						)
						child.unref()
						return String(child.pid)
					})
				)
			)
			yield* fs.writeFileString(file, Arr.join(pids, "\n"))
			if (leaving.endsItsWorker) {
				process.kill(process.pid, "SIGKILL")
			}
		}),
	oracle: { kind: "specification", name: "a property planted to leave children behind its worker" },
	kept: [],
	kills: []
})

/** The identity of runsAwayWithAChild, as a pool's workers load it from the testing package's root. */
export const RUNAWAY = "src/runner/pool.fixtures.ts#runsAwayWithAChild"

/** The cell a runaway case's loop reads, which nothing writes. */
const runawayCell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))

/**
 * A property planted to run away with a child of its own (pool.test.ts workersEndWithTheirParent): its case starts one
 * child in its worker's process group, running until it is ended, as a property's program is (blocking.fixtures.ts
 * programRun), writes the child's process id to the file CHILD_FILE names, then holds its worker's main thread for
 * ever, as a mutant's runaway does, so nothing of the worker's own can end either.
 */
export const runsAwayWithAChild = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () =>
		Effect.gen(function* () {
			const file = yield* Config.String(CHILD_FILE)
			const fs = yield* FileSystem.FileSystem
			const child = childProcesses.spawn(
				process.execPath,
				["-e", "setInterval(() => undefined, 2 ** 30)"],
				{
					stdio: "ignore"
				}
			)
			child.unref()
			yield* fs.writeFileString(file, String(child.pid))
			while (Atomics.load(runawayCell, 0) === 0) {
				Atomics.add(runawayCell, 0, 0)
			}
		}),
	oracle: { kind: "specification", name: "a property planted to run away with a child of its own" },
	kept: [],
	kills: []
})

/**
 * The planted property's case that does what `leaving` says, as a search orders it: its decisions, the count's offset
 * from one, then whether it ends its worker.
 */
export const plantedCase = (leaving: Leaving, deadline: number): Batch => [
	{
		property: PLANTED,
		chooser: {
			kind: "forced",
			values: Float64Array.of(leaving.children - 1, leaving.endsItsWorker ? 1 : 0)
		},
		drawn: { kind: "unsteered" },
		keep: "nothing",
		sense: { kind: "notes" },
		deadline,
		print: "failing"
	}
]

/** Whether the process `pid` is alive: a signal 0 to it reaches a process. */
const alive = (pid: number): boolean => {
	try {
		return process.kill(pid, 0)
	} catch {
		return false
	}
}

/**
 * Waits for the process `pid` to end, on the kernel's own notice, never on a clock: pidwait (procps-ng) waits on the
 * process's pidfd, which is readable once the process exits, so a zombie nothing has reaped yet has ended, and answers
 * at once, its status 1, for a process already gone. Its pid is handed over in a file of `directory`, its --pidfile. A
 * signal 0, which reaches a zombie, read a killed child as running until init reaped it, which under load took longer
 * than any grace a property gave it. A process that never ends holds its case, whose guard reports it hung. pidwait is
 * the harness's own wait, started by Node's spawn as it was before the worker's guard wrapped it (runner/observe.ts
 * unwatched): under the guard's strace its reads of /proc, thousands a second, and strace's writes of them were its
 * case's progress, so a case waiting on a process that never ends was never judged hung (lane TOOLTRUST2, 2026-11-26).
 */
export const exitOf = (pid: number, directory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const file = `${directory}/exit-${pid}`
		yield* fs.writeFileString(file, String(pid))
		const status = yield* Effect.callback<number | null>((resume) => {
			const waiting = unwatched.spawn("pidwait", ["--pidfile", file], { stdio: "ignore" })
			waiting.once("exit", (code) => resume(Effect.succeed(code)))
			return Effect.sync(() => {
				waiting.kill("SIGKILL")
			})
		})
		if (status !== 0 && status !== 1) {
			return yield* Effect.die(`pidwait --pidfile ${file} exited ${String(status)}`)
		}
	})

/** Ends the process `pid` should it still run, as the property's cleanup does for a child its worker left behind. */
export const ended = (pid: number) =>
	Effect.sync(() => {
		if (alive(pid)) {
			process.kill(pid, "SIGKILL")
		}
	})

/** The identity of a property of loops.fixtures.ts, whose module's load never ends: one with needs, or one without. */
export const loopingProperty = (needs: boolean): string =>
	needs ? "src/runner/loops.fixtures.ts#withNeeds" : "src/runner/loops.fixtures.ts#withoutNeeds"

/**
 * The one case of a property `id` ordered at a case deadline, so a worker that never reports on it is ended within it
 * (or its pool's stall window, readying) and the silence grace.
 */
export const shortCase = (id: string, deadline: number): Batch => [
	{
		property: id,
		chooser: { kind: "simplest" },
		drawn: { kind: "unsteered" },
		keep: "nothing",
		sense: { kind: "notes" },
		deadline,
		print: "failing"
	}
]

/** The identities of the planted properties of a worker silenced between two units: the one that silences it, then the next. */
export const silencing = (nextNeeds: boolean) =>
	({
		silences: "src/runner/pool.fixtures.ts#silencesItsWorker",
		next: nextNeeds
			? "src/runner/pool.fixtures.ts#passesWithANeed"
			: "src/runner/pool.fixtures.ts#passesAtOnce"
	}) as const

/**
 * How a planted property silences its worker once it retires: `spins`, its main thread held in a loop that spends CPU
 * (silencesItsWorker), which the pool's CPU leg ends; or `blocks`, held in a wait that spends none (blocksItsWorker),
 * which its stall leg ends.
 */
export type Silence = "spins" | "blocks"

/** Both silences, a worker blocked or spinning. */
export const silenceSpace: Gen<Silence> = map(boolean, (blocks): Silence =>
	blocks ? "blocks" : "spins"
)

/** The identity of the planted property that silences its worker as `silence` says. */
export const silencerOf = (silence: Silence): string => {
	switch (silence) {
		case "spins":
			return "src/runner/pool.fixtures.ts#silencesItsWorker"
		case "blocks":
			return "src/runner/pool.fixtures.ts#blocksItsWorker"
	}
}

/** What a lost unit's report says of the leg of the pool's watch that ended its worker, by silence (runner/work.ts overrunText). */
export const legSaid = (silence: Silence): string => {
	switch (silence) {
		case "spins":
			return "by the pool, past its bound and the grace: its process tree spent "
		case "blocks":
			return "by the pool, past its bound and the grace: the busiest process of its tree moved "
	}
}

/**
 * A lost unit's report naming its worker's main thread first among what spent its bound (runner/work.ts spentByText),
 * which Node names `node-MainThread`.
 */
export const SPENT_FIRST_BY_ITS_MAIN_THREAD = regex("the most first: thread \\d+ node-MainThread ")

/**
 * A need whose release holds its worker's main thread forever in a wait that spends no CPU, outside any case: a futex
 * wait on a cell nothing ever wakes, as a worker blocked on a lock or a pipe is held.
 */
const waitsOnRelease: Need<void> = {
	key: "pool.fixtures.ts waits on release",
	budget: plantedBudget,
	runNeeds: [],
	open: Effect.as(
		Effect.addFinalizer(() =>
			Effect.sync(() => {
				const cell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
				Atomics.wait(cell, 0, 0)
			})
		),
		Effect.void
	)
}

/** A property planted to block its worker once it retires: its cases pass, holding a need whose release never wakes. */
export const blocksItsWorker = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { blocker: waitsOnRelease },
	situations: [],
	check: () => () => Effect.void,
	oracle: {
		kind: "specification",
		name: "a property planted to block its worker in a wait that spends nothing once it retires"
	},
	kept: [],
	kills: []
})

/** The identity of the planted property whose case waits, declared, past its deadline and the pool's silence grace. */
export const WAITS_DECLARED = "src/runner/pool.fixtures.ts#waitsDeclared"

/**
 * The deadlines its case runs under, in milliseconds, each with six of the pool's windows within its wait
 * (DECLARED_WAIT), and its wait within the wall time a case's declared waits may hold it (runner/limits.ts
 * waitedWindows of its deadline: thirty 5 s windows, 150 s, the shorter's).
 */
export const declaredWaitDeadlines: Gen<number> = map(boolean, (longer) => (longer ? 6000 : 5000))

/**
 * How many of the pool's windows the planted case's declared wait spans, so the pool's kill of a worker whose waits it
 * ignores is judged however its idle noise falls: the pool reads an idle worker from /proc, its watchdog and readings
 * among it, at 10 ms in 35 of 48 steady 17 s windows, 20 ms in 10 and 30 ms in 3, under load 182 to 292
 * (~/.cache/metis/SLOP-FIXER-2-scratch/watchdog/idle-probe.log, 2026-11-22), so 13 of 48 idle windows read above the
 * pool's 0.1% of progress; a wait of two windows let the ignoring pool keep the worker in about 0.27² of trials, 7%, as
 * one whole-package run did, and six leave it about 0.27⁶, 0.04% (grizzle, 2026-11-22).
 */
const POOL_WINDOWS = 6

/**
 * The planted case's declared wait: POOL_WINDOWS of the pool's windows at the longer deadline, the deadline and the
 * silence grace (runner/pool.ts SILENCE_GRACE_MILLIS: the watchdog's grace twice and a hung case's cleanup grace),
 * 126 s.
 */
const DECLARED_WAIT = Duration.millis(
	POOL_WINDOWS * (6000 + 2 * watchdogGraceMillis + Duration.toMillis(HUNG_CLEANUP_GRACE))
)

/**
 * A property planted to wait on a resource other processes hold, as a case's lease or lock wait does: its case spends
 * nothing for DECLARED_WAIT, past its deadline and the pool's bound and grace, inside a declared wait (live.ts
 * waitingOn), then passes.
 */
export const waitsDeclared = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () =>
		DECLARED_WAIT.pipe(liveSleep, waitingOn("pool.fixtures.ts waitsDeclared's sleep")),
	oracle: {
		kind: "specification",
		name: "a property planted to wait, declared, past its deadline and its pool's bound and grace"
	},
	kept: [],
	kills: []
})

/**
 * A need whose release holds its worker's main thread forever, outside any case (so no watchdog sees it), as a load
 * that never ends holds it: once its property retires, the worker never gets a word out about the next unit it is sent.
 */
const blocksOnRelease: Need<void> = {
	key: "pool.fixtures.ts blocks on release",
	budget: plantedBudget,
	runNeeds: [],
	open: Effect.as(
		Effect.addFinalizer(() =>
			Effect.sync(() => {
				const cell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
				while (Atomics.load(cell, 0) === 0) {
					Atomics.add(cell, 0, 0)
				}
			})
		),
		Effect.void
	)
}

/** A property planted to silence its worker once it retires: its cases pass, holding a need whose release never ends. */
export const silencesItsWorker = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { blocker: blocksOnRelease },
	situations: [],
	check: () => () => Effect.void,
	oracle: {
		kind: "specification",
		name: "a property planted to silence its worker once it retires"
	},
	kept: [],
	kills: []
})

/** The case deadline the slow planted properties run under, in milliseconds. */
export const SLOW_WORKER_DEADLINE = 2000

/** How many bursts of CPU a slow planted case spends, one every SLOW_STALL_MILLIS, each SLOW_BURST_MILLIS long. */
const SLOW_BURSTS = 38

const SLOW_BURST_MILLIS = 20

const SLOW_STALL_MILLIS = 500

/**
 * The slow planted work as a program's text: SLOW_BURSTS bursts of SLOW_BURST_MILLIS of CPU, one every
 * SLOW_STALL_MILLIS of the live clock, then `then`, a statement.
 */
const slowSteps = (then: string): string => `const cpu = () => process.cpuUsage().user / 1000
const burst = () => { const until = cpu() + ${SLOW_BURST_MILLIS}; while (cpu() < until) {} }
const step = (left) => { if (left === 0) { ${then}; return } burst(); setTimeout(() => step(left - 1), ${SLOW_STALL_MILLIS}) }
step(${SLOW_BURSTS})`

/** The program a slow planted case's child runs: the bursts and stalls of the case itself, then it exits. */
const SLOW_CHILD_PROGRAM = slowSteps("")

/** `millis` of this process's own CPU spent in a loop. */
const burst = (millis: number) =>
	Effect.sync(() => {
		const until = ownCpu() + millis
		let spins = 0
		while (ownCpu() < until) {
			spins += 1
		}
		return spins
	})

/** One burst of a slow planted case's own CPU. */
const slowBurst = burst(SLOW_BURST_MILLIS)

/** A slow planted case's work in its worker: its bursts, each followed by its stall on the live clock. */
const slowInWorker = Effect.forEach(
	Array.from({ length: SLOW_BURSTS }, (_, at) => at),
	() => Effect.andThen(slowBurst, liveSleep(Duration.millis(SLOW_STALL_MILLIS))),
	{ discard: true }
)

/** A slow planted case's work in a child of its worker, which waits for it to exit. */
const slowInChild = Effect.callback<void>((resume) => {
	const child = process
		.getBuiltinModule("node:child_process")
		.spawn(process.execPath, ["-e", SLOW_CHILD_PROGRAM], { stdio: "ignore" })
	child.on("exit", () => resume(Effect.void))
	return Effect.sync(() => {
		child.kill("SIGKILL")
	})
})

/**
 * Properties planted to keep their worker silent and working past their unit's bound and the silence grace: the one
 * case spends 20 ms of CPU every 500 ms of the live clock for 19 s, in the worker or in a child it waits on, so its work
 * moves in every window of its 2 s deadline (three bursts or more, past the 10 ms progress takes) and spends about
 * 760 ms in all, under the deadline; its worker sends nothing until the case ends, past the 2 s bound and the 15 s
 * grace in wall time. Then it passes.
 */
export const slowlyWorking = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () => slowInWorker,
	oracle: {
		kind: "specification",
		name: "a property planted to keep its worker silent and working"
	},
	kept: [],
	kills: []
})

export const slowlyWorkingChild = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () => slowInChild,
	oracle: {
		kind: "specification",
		name: "a property planted to keep its worker silent while its child works"
	},
	kept: [],
	kills: []
})

/** The identity of a slow planted property, as a pool's workers load it: its work in its worker, or in a child. */
export const slowlyWorkingProperty = (inChild: boolean): string =>
	inChild
		? "src/runner/pool.fixtures.ts#slowlyWorkingChild"
		: "src/runner/pool.fixtures.ts#slowlyWorking"

/**
 * What a worker that no longer speaks the pool's protocol says, as one whose own modules a mutant changed can (a "done"
 * whose results its schema refuses): a message of no kind the pool reads.
 */
export const UNREAD_MESSAGE = { kind: "a message of no kind the pool reads" } as const

/**
 * The case deadline the property planted to speak out of the protocol runs under, in milliseconds: short, so a pool
 * that drops its message, as it once did, ends the case as hung within it rather than reporting the worker lost.
 */
export const UNREAD_DEADLINE = 2000

/**
 * The planted properties of the pool's protocol: one whose case sends its parent a message the protocol does not read
 * (UNREAD_MESSAGE) and then waits for nothing, so only the pool ends it; or one that passes at once.
 */
export const speakerOf = (unread: boolean): string =>
	unread
		? "src/runner/pool.fixtures.ts#sendsAnUnreadMessage"
		: "src/runner/pool.fixtures.ts#passesAtOnce"

/** A property planted to send its parent a message the pool's protocol does not read, then wait for nothing. */
export const sendsAnUnreadMessage = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () =>
		Effect.andThen(
			Effect.sync(() => process.send?.(UNREAD_MESSAGE)),
			Effect.never
		),
	oracle: {
		kind: "specification",
		name: "a property planted to send its parent a message the pool's protocol does not read"
	},
	kept: [],
	kills: []
})

/**
 * How a planted property silences its worker when its first evaluation runs again at its retire (runner/worker.ts
 * retire): `stops`, its process stopped (SIGSTOP), its watchdog's thread with it, which only the pool's watch of the
 * retire ends, on its stall leg; or `spins`, its main thread held in a loop inside the case, which its watchdog ends.
 */
export type RunAgain = "stops" | "spins"

/**
 * The count of a planted property's cases its worker has run, opened once a worker (so the property's first
 * evaluation run again at its retire reads the count its first run left), its key `silence`'s own.
 */
const runsCounted = (silence: RunAgain): Need<Ref.Ref<number>> => ({
	key: `pool.fixtures.ts runs counted, ${silence}`,
	budget: plantedBudget,
	runNeeds: [],
	open: Effect.map(Ref.make(0), (count) => Effect.succeed(count))
})

/** A case that passes its first time on its worker and silences the worker, as `silence` says, every time after. */
const silencedAgain = <E, R>(silence: RunAgain, counted: Effect.Effect<Ref.Ref<number>, E, R>) =>
	Effect.flatMap(counted, (count) =>
		count.pipe(
			Ref.updateAndGet(Num.increment),
			Effect.flatMap((runs) => (runs > 1 ? silenced(silence) : Effect.void))
		)
	)

/** A worker silenced as `silence` says: its process stopped, or its main thread held in a loop. */
const silenced = (silence: RunAgain) =>
	Effect.sync(() => {
		switch (silence) {
			case "stops":
				process.kill(process.pid, "SIGSTOP")
				return
			case "spins":
				for (;;) {
					Atomics.add(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)), 0, 0)
				}
		}
	})

/** A property planted to stop its worker's process when its first evaluation runs again. */
export const stopsItsWorkerRunAgain = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { counted: runsCounted("stops") },
	situations: [],
	check:
		({ counted }) =>
		() =>
			silencedAgain("stops", counted),
	oracle: {
		kind: "specification",
		name: "a property planted to stop its worker's process when its first evaluation runs again"
	},
	kept: [],
	kills: []
})

/** A property planted to hold its worker's main thread in a loop when its first evaluation runs again. */
export const spinsItsWorkerRunAgain = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { counted: runsCounted("spins") },
	situations: [],
	check:
		({ counted }) =>
		() =>
			silencedAgain("spins", counted),
	oracle: {
		kind: "specification",
		name: "a property planted to hold its worker's main thread when its first evaluation runs again"
	},
	kept: [],
	kills: []
})

/** The identity of the planted property that silences its worker as `silence` says when run again. */
export const runAgainOf = (silence: RunAgain): string => {
	switch (silence) {
		case "stops":
			return "src/runner/pool.fixtures.ts#stopsItsWorkerRunAgain"
		case "spins":
			return "src/runner/pool.fixtures.ts#spinsItsWorkerRunAgain"
	}
}

/**
 * What the report of a worker lost while it ran a planted property's first evaluation again says of its end, by
 * silence: the pool's stall leg, for a stopped process; its own watchdog's SIGKILL, for a held main thread.
 */
export const endOfRunAgain = (silence: RunAgain): string => {
	switch (silence) {
		case "stops":
			return legSaid("blocks")
		case "spins":
			return "ended (SIGKILL) by a crash or a signal the pool did not send"
	}
}

/**
 * A property planted to parse a line of TypeScript in its case (syntax.ts syntaxOf), the first parse of its worker, which
 * starts the worker's parser.
 */
export const parsesFirst = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () => Effect.orDie(syntaxOf("/planted/parsed.ts", "const a = 1\n", () => undefined)),
	oracle: { kind: "specification", name: "a property planted to parse in its case" },
	kept: [],
	kills: []
})

/** A property planted to pass at once, with no need: the next unit a silenced worker is sent. */
export const passesAtOnce = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () => Effect.void,
	oracle: { kind: "specification", name: "a property planted to pass at once" },
	kept: [],
	kills: []
})

/**
 * The CPU a case of the property planted to spend its worker's spends, in milliseconds: many times what a worker
 * spends between two of its reports outside every part it tells its pool of (pool.test.ts
 * aWorkersCpuHoldsEveryPartItsPoolHolds measures that rest), so a whole that lacks one run of the case is less than
 * its parts whatever that rest came to.
 */
export const SPENT_MILLIS = 200

/** The identity of the planted property whose case spends SPENT_MILLIS of its worker's CPU and passes. */
export const SPENDS = "src/runner/pool.fixtures.ts#spendsItsWorkersCpu"

/** A property planted to spend its worker's CPU in its case (SPENT_MILLIS), then pass. */
export const spendsItsWorkersCpu = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () => Effect.asVoid(burst(SPENT_MILLIS)),
	oracle: {
		kind: "specification",
		name: "a property planted to spend its worker's CPU in its case"
	},
	kept: [],
	kills: []
})

/** A planted case that fails on every value but 0. */
const failsPastZero = (value: number): Effect.Effect<void> =>
	value > 0 ? Effect.die("planted to fail past 0") : Effect.void

/**
 * A property planted to fail on every value but 0, exploring: its search finds a failure and shrinks it to 1, the
 * shrink's last round leaving rounds ahead in its budget that no round follows.
 */
export const exploresPastZero = property.explore(int(0, 1000), {
	needs: {},
	situations: [],
	check: () => failsPastZero,
	oracle: { kind: "specification", name: "a property planted to fail on every value but 0" },
	kept: [],
	kills: []
})

/** exploresPastZero's failure, exhausting: its every value but 0 fails. */
export const exhaustsPastZero = property.exhaust(finite(int(0, 63)), {
	box: "64 values",
	needs: {},
	situations: [],
	check: () => failsPastZero,
	oracle: { kind: "specification", name: "a property planted to fail on every value but 0" },
	kept: [],
	kills: []
})

/** A planted property that fails past 0, and shrinks its failure: exploring or exhausting, by its identity. */
export const pastZeroOf = (exploring: boolean) =>
	exploring
		? { id: "src/runner/pool.fixtures.ts#exploresPastZero", planted: exploresPastZero }
		: { id: "src/runner/pool.fixtures.ts#exhaustsPastZero", planted: exhaustsPastZero }

/** A property planted to pass at once, with a need: the next unit a silenced worker is sent. */
export const passesWithANeed = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { directory: Scratch.dir },
	situations: [],
	check: () => () => Effect.void,
	oracle: { kind: "specification", name: "a property planted to pass at once, with a need" },
	kept: [],
	kills: []
})

/**
 * Writes into `directory` a runner config whose load never ends, and gives the directory, a package root no worker
 * started over it becomes ready in: its test.config.ts imports a module whose top level loops forever
 * (loops.fixtures.ts), as a mutant's loop in a module a repository's runner config imports does. It is written where a
 * case runs, never kept in the checkout, since every directory holding a test.config.ts is a package a gate runs. Each
 * import is the file URL this module resolves (a file URL holds no quote), so the config loads the same modules a worker
 * does.
 */
export const unreadyRoot = (directory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* fs.writeFileString(
			`${directory}/test.config.ts`,
			Arr.join(
				[
					`import { Layer } from "${import.meta.resolve("effect")}"`,
					`import { defineRunner, noMutation } from "${import.meta.resolve("#runner/config.ts")}"`,
					`import { withNeeds } from "${import.meta.resolve("#runner/loops.fixtures.ts")}"`,
					`export default defineRunner({ budget: { run: ${String(UNRUN_BUDGET)}, modules: ${String(UNRUN_BUDGET)} }, include: [], smallStack: [], conditions: [], environment: [], layer: Layer.empty, mutation: noMutation })`,
					"export const looping = withNeeds",
					""
				],
				"\n"
			)
		)
		return directory
	})

/**
 * Writes into `directory` a runner config that throws as it loads, and gives the directory, a package root no worker
 * started over it ever becomes ready in: each fails as it starts, as every worker of a kill's probe of a module its
 * runner imports does (mutate/mutated.ts probeOf, a mutant that throws as its module loads).
 */
export const startlessRoot = (directory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* fs.writeFileString(
			`${directory}/test.config.ts`,
			'throw new Error("a runner config planted to throw as it loads")\n'
		)
		return directory
	})

/**
 * What a search asks of a pool after a unit of it came back lost: a batch of one case, or the list of a series' cases,
 * as its isolation of a lost case asks (runner/search.ts witnessOf).
 */
export const LATER_ASKS = ["a batch", "a list"] as const

export type LaterAsk = (typeof LATER_ASKS)[number]

/**
 * Asks `evaluator` for `later`, of a property no worker reaches: what each case of a batch ended as, or the outcome a
 * list stopped at ("listed" when it listed).
 */
export const askedLater = (
	evaluator: Evaluator,
	later: LaterAsk
): Effect.Effect<ReadonlyArray<string>> => {
	const id = loopingProperty(false)
	switch (later) {
		case "a batch":
			return Effect.map(
				evaluator.evaluate([shortCase(id, 100)], () => true, 0),
				(batches) => Arr.map(Arr.flatten(batches), (result) => result.outcome.kind)
			)
		case "a list":
			return Effect.map(
				evaluator.list(
					{
						property: id,
						from: { kind: "stream", seeds: Float64Array.of(1), drawn: { kind: "unsteered" } },
						group: 1,
						deadline: 100
					},
					0
				),
				(listed) => (listed.kind === "listed" ? ["listed"] : [listed.result.outcome.kind])
			)
	}
}

/** The identity of the one property of a slowly starting package (slowStartRoot), relative to its root. */
export const SLOW_START_PROPERTY = "starts.test.ts#startedSlowly"

/**
 * Writes into `directory` a package whose worker starts slowly while it works, and gives the directory: its runner
 * config's load spends the slow planted work (slowSteps), 20 ms of CPU every 500 ms of the live clock for 19 s, past a
 * 1 s load bound and the 15 s silence grace in wall time and within them in CPU, its work moving in every window, as a
 * repository's runner config loads on a machine that gives its worker a few percent of a core; then its one property,
 * of no need, passes. Each import is the file URL this module resolves, as unreadyRoot's are.
 */
export const slowStartRoot = (directory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* fs.writeFileString(
			`${directory}/test.config.ts`,
			Arr.join(
				[
					`import { Layer } from "${import.meta.resolve("effect")}"`,
					`import { defineRunner, noMutation } from "${import.meta.resolve("#runner/config.ts")}"`,
					`await new Promise((done) => { ${slowSteps("done(undefined)")} })`,
					`export default defineRunner({ budget: { run: ${String(UNRUN_BUDGET)}, modules: ${String(UNRUN_BUDGET)} }, include: ["starts.test.ts"], smallStack: [], conditions: [], environment: [], layer: Layer.empty, mutation: noMutation })`,
					""
				],
				"\n"
			)
		)
		yield* fs.writeFileString(
			`${directory}/starts.test.ts`,
			Arr.join(
				[
					`import { Effect } from "${import.meta.resolve("effect")}"`,
					`import { finite, int } from "${import.meta.resolve("#gen.ts")}"`,
					`import { property } from "${import.meta.resolve("#property.ts")}"`,
					"export const startedSlowly = property.exhaust(finite(int(0, 1)), {",
					'\tbox: "two values",',
					"\tneeds: {},",
					"\tsituations: [],",
					"\tcheck: () => () => Effect.void,",
					'\toracle: { kind: "specification", name: "a property planted in a package whose worker starts slowly" },',
					"\tkept: [],",
					"\tkills: []",
					"})",
					""
				],
				"\n"
			)
		)
		return directory
	})

/** The identity of the planted property whose space a count draws. */
export const COUNTED = "src/runner/pool.fixtures.ts#countedSpace"

/**
 * Every how many cases the count property asks a worker for the branch of, over the planted space's 64 cases: four
 * steps from each case (1) to more than the space holds (70), so one worker process serves each.
 */
export const countsEvery: Gen<number> = map(int(0, 3), (step) => 1 + 23 * step)

/** The planted space: two values from 0 to 7, every pair once. */
export const countedValues: Gen<readonly [number, number]> = (source) => [
	source.draw(int(0, 7)),
	source.draw(int(0, 7))
]

/** A property planted to be counted: an exhaustion of countedValues whose cases pass. */
export const countedSpace = property.exhaust(finite(countedValues), {
	box: "every pair of values from 0 to 7",
	needs: {},
	situations: [],
	check: () => () => Effect.void,
	oracle: { kind: "specification", name: "a property planted to be counted" },
	kept: [],
	kills: []
})

/** What a planted need's open says as it dies, which the case it refuses must carry. */
export const DIED_OPENING = "the planted need's open died"

/** A need whose open dies, by a thrown error (`thrown`) or by Effect.die, as an unexpected defect opening a need does. */
const diesOpening = (thrown: boolean): Need<void> => ({
	key: `pool.fixtures.ts dies opening ${thrown ? "by a throw" : "by Effect.die"}`,
	budget: plantedBudget,
	runNeeds: [],
	open: thrown
		? Effect.sync(() => {
				throw new Error(DIED_OPENING)
			})
		: Effect.die(DIED_OPENING)
})

/** A property planted to need what dies opening by a throw: its cases pass, should they ever run. */
export const throwsOpening = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { dying: diesOpening(true) },
	situations: [],
	check: () => () => Effect.void,
	oracle: { kind: "specification", name: "a property planted to need what throws opening" },
	kept: [],
	kills: []
})

/** A property planted to need what dies opening by Effect.die: its cases pass, should they ever run. */
export const diesOpeningNeed = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { dying: diesOpening(false) },
	situations: [],
	check: () => () => Effect.void,
	oracle: { kind: "specification", name: "a property planted to need what dies opening" },
	kept: [],
	kills: []
})

/** The identity of the planted property whose need dies opening, by a throw or by Effect.die. */
export const dyingProperty = (thrown: boolean): string =>
	thrown
		? "src/runner/pool.fixtures.ts#throwsOpening"
		: "src/runner/pool.fixtures.ts#diesOpeningNeed"

/** The prefix of the file a planted runner config's services write in their package root as they are released. */
export const RELEASED = "released-"

/**
 * Writes into `directory` a package a run can load (a runner config and one test module) and gives the directory: its
 * runner config's services, which a worker builds the first time a need of its opens, work `release.millis` of their
 * process's CPU, in one stretch of its main thread or in steps between which it yields (`release.yielding`), and then
 * write a file named RELEASED and the worker's process id into the root when the worker's scope closes, as the lease a
 * repository's services draw is released only when its worker ends; its one property needs a need, so every worker
 * that runs a case builds them. Each import is the file URL this module resolves, as unreadyRoot's are.
 */
export const releasingRoot = (
	directory: string,
	release: Readonly<{ millis: number; yielding: boolean }>
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* fs.writeFileString(
			`${directory}/test.config.ts`,
			Arr.join(
				[
					`import { Effect, Layer } from "${import.meta.resolve("effect")}"`,
					`import { defineRunner, noMutation } from "${import.meta.resolve("#runner/config.ts")}"`,
					'const { writeFileSync } = process.getBuiltinModule("node:fs")',
					"const spentMillis = (since) => process.cpuUsage(since).user / 1000",
					`const releaseMillis = ${String(release.millis)}`,
					`const written = () => writeFileSync(\`\${import.meta.dirname}/${RELEASED}\${process.pid}\`, "")`,
					release.yielding
						? "const released = Effect.gen(function* () { const since = process.cpuUsage(); while (spentMillis(since) < releaseMillis) { const step = process.cpuUsage(); while (spentMillis(step) < 1) {} yield* Effect.yieldNow } written() })"
						: "const released = Effect.sync(() => { const since = process.cpuUsage(); while (spentMillis(since) < releaseMillis) {} written() })",
					"export default defineRunner({",
					`\tbudget: { run: ${String(UNRUN_BUDGET)}, modules: ${String(UNRUN_BUDGET)} },`,
					'\tinclude: ["held.test.ts"],',
					"\tsmallStack: [],",
					"\tconditions: [],",
					"\tenvironment: [],",
					"\tlayer: Layer.effectDiscard(Effect.addFinalizer(() => released)),",
					"\tmutation: noMutation",
					"})",
					""
				],
				"\n"
			)
		)
		yield* fs.writeFileString(
			`${directory}/held.test.ts`,
			Arr.join(
				[
					`import { Effect } from "${import.meta.resolve("effect")}"`,
					`import { finite, int } from "${import.meta.resolve("#gen.ts")}"`,
					`import { property } from "${import.meta.resolve("#property.ts")}"`,
					"export const holds = property.exhaust(finite(int(0, 1)), {",
					'\tbox: "two values",',
					'\tneeds: { held: { key: "held.test.ts held", budget: 60_000, runNeeds: [], open: Effect.succeed(Effect.void) } },',
					"\tsituations: [],",
					"\tcheck: () => () => Effect.void,",
					'\toracle: { kind: "specification", name: "a property planted to build its worker\'s services" },',
					"\tkept: [],",
					"\tkills: []",
					"})",
					""
				],
				"\n"
			)
		)
		return directory
	})

/** The identity of the planted property whose case checks the place its worker reports. */
const PLACED = "src/runner/pool.fixtures.ts#reportsItsPlace"

/** A need that gives its case the place its worker reports (WorkerIndex), read as the worker opens it. */
const placeOf: Need<Readonly<{ index: number; workers: number }>> = {
	key: "pool.fixtures.ts place",
	budget: plantedBudget,
	runNeeds: [],
	open: WorkerIndex.pipe(
		Effect.service,
		Effect.map((place) => Effect.succeed(place))
	)
}

/**
 * A property planted to check its worker's place: its case's value is the place and the count of places its worker
 * should report, and it fails when the worker reports another.
 */
export const reportsItsPlace = property.exhaust(
	finite((source) => ({ index: source.draw(int(0, 7)), workers: source.draw(int(1, 8)) })),
	{
		box: "a place among up to eight",
		needs: { place: placeOf },
		situations: [],
		check:
			({ place }) =>
			(expected) =>
				Effect.gen(function* () {
					const reported = yield* place
					if (reported.index !== expected.index || reported.workers !== expected.workers) {
						return yield* Effect.fail(
							`its worker reported place ${reported.index} of ${reported.workers}, not ${expected.index} of ${expected.workers}`
						)
					}
				}),
		oracle: { kind: "specification", name: "a property planted to check its worker's place" },
		kept: [],
		kills: []
	}
)

/** The case of the planted place property that expects place `index` of `workers`, at a deadline. */
export const placedCase = (index: number, workers: number, deadline: number): Batch => [
	{
		property: PLACED,
		chooser: { kind: "forced", values: Float64Array.of(index, workers - 1) },
		drawn: { kind: "unsteered" },
		keep: "nothing",
		sense: { kind: "notes" },
		deadline,
		print: "failing"
	}
]

/**
 * The variable of a worker's environment naming the socket of the helper the planted cases ask: the run's, which the
 * pool's process started, or the one a worker's need starts there.
 */
export const HELPER_SOCKET = "TOOLCHAIN_TEST_HELPER_SOCKET"

/** The variable of a worker's environment naming the CPU (ms) the helper a worker's need starts burns for each ask. */
export const HELPER_BURN = "TOOLCHAIN_TEST_HELPER_BURN"

/**
 * The stall window the planted cases run under, their deadline (ms): a second, so a case whose helper's work its guard
 * does not read is judged stalled before the helper answers, and the worker's idle process, at most 0.012 % of a CPU
 * (runner/limits.ts stalledShareOfCpu's evidence), spends about a tenth of the millisecond that shows progress in one.
 */
export const HELPER_DEADLINE = 1000

/** Where a planted case's helper was started: in the pool's process, as a run need's, or by a worker's need. */
export type HelperHome = "the run's" | "a worker need's"

/** A planted case's helper: where it was started, and the CPU (ms) it burns for the case. */
export type HelperRun = Readonly<{ home: HelperHome; burn: number }>

/** Each home, and a burn of two and a half or four of the case's deadlines. */
export const helperRuns: Gen<HelperRun> = (source) => ({
	home: source.draw(element(["the run's", "a worker need's"] as const)),
	burn: source.draw(element([2.5 * HELPER_DEADLINE, 4 * HELPER_DEADLINE]))
})

/**
 * The helper's program: it listens on the socket at its first argument and, for each line a client sends, burns the
 * CPU (ms) its second argument names and answers `done`, then says on its stdout that it is ready: a server a need left
 * running, which a case may wait on.
 */
const helperProgram = `const net = await import("node:net")
const [socket, burn] = process.argv.slice(1)
const cpu = () => process.cpuUsage().user / 1000
net.createServer((client) => {
	client.once("data", () => {
		const until = cpu() + Number(burn)
		while (cpu() < until) {}
		client.end("done\\n")
	})
}).listen(socket, () => process.stdout.write("ready\\n"))`

/** The helper started at `socket`, burning `burn` ms for each ask, once it says it is ready; it ends with the scope. */
const helperStarted = (socket: string, burn: number) =>
	Effect.gen(function* () {
		const helper = yield* Effect.acquireRelease(
			Effect.sync(() =>
				childProcesses.spawn(
					process.execPath,
					["--input-type=module", "-e", helperProgram, socket, String(burn)],
					{ stdio: ["ignore", "pipe", "ignore"] }
				)
			),
			(started) =>
				Effect.sync(() => {
					started.kill("SIGKILL")
				})
		)
		yield* Effect.callback<void>((resume) => {
			helper.stdout.once("data", () => resume(Effect.void))
		})
	})

/**
 * The run's helper started in this process at `socket`, burning `burn` ms for each ask, and stated as this process's
 * needs' helpers once it is ready, as a run need's open in the runner's process states what it left running
 * (runner/opening.ts judgedGroup), so a pool this process forks sends it to its workers; it ends with the scope.
 */
export const runHelperStarted = (socket: string, burn: number) =>
	Effect.gen(function* () {
		const mark = helpersMark()
		yield* helperStarted(socket, burn)
		mark.pipe(helpersSince, helpersStated)
	})

/**
 * A worker's need that starts the helper at the socket HELPER_SOCKET names, burning what HELPER_BURN names for each
 * ask, and leaves it running for the worker's life: a stage's server, its open judged as a worker's needs are
 * (runner/case.ts, runner/opening.ts judgedGroup), which states the helper it left running.
 */
const needsHelper: Need<string> = {
	key: "pool.fixtures.ts a need's helper",
	budget: plantedBudget,
	runNeeds: [],
	open: Effect.gen(function* () {
		const socket = yield* Config.String(HELPER_SOCKET)
		const burn = yield* Config.Number(HELPER_BURN)
		yield* helperStarted(socket, burn)
		return socket
	}).pipe(
		Effect.orDie,
		Effect.map((socket) => Effect.succeed(socket))
	)
}

/** A case's ask of the helper at `socket`: it spends nothing until the helper answers. */
const askedOf = (socket: string): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		const client = process.getBuiltinModule("node:net").connect(socket, () => {
			client.write("go\n")
		})
		client.once("data", () => {
			client.end()
			resume(Effect.void)
		})
	})

/** The identity of the planted property whose case blocks on the run's helper. */
export const WAITS_ON_THE_RUNS_HELPER = "src/runner/pool.fixtures.ts#waitsOnTheRunsHelper"

/**
 * A property planted to block on the run's helper: its case asks the helper at the socket HELPER_SOCKET names and spends
 * nothing until it answers, so its guard reads the case's progress in the helper's work alone.
 */
export const waitsOnTheRunsHelper = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () => Config.String(HELPER_SOCKET).pipe(Effect.orDie, Effect.flatMap(askedOf)),
	oracle: { kind: "specification", name: "a property planted to block on its run's helper" },
	kept: [],
	kills: []
})

/** The identity of the planted property whose case blocks on its worker need's helper. */
export const WAITS_ON_ITS_NEEDS_HELPER = "src/runner/pool.fixtures.ts#waitsOnItsNeedsHelper"

/**
 * A property planted to block on the helper its worker's need started (needsHelper): its case asks it and spends nothing
 * until it answers, so its guard reads the case's progress in the helper's work alone.
 */
export const waitsOnItsNeedsHelper = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { helper: needsHelper },
	situations: [],
	check:
		({ helper }) =>
		() =>
			Effect.flatMap(helper, askedOf),
	oracle: {
		kind: "specification",
		name: "a property planted to block on its worker need's helper"
	},
	kept: [],
	kills: []
})

/** The planted case that blocks on a helper `home` started, under HELPER_DEADLINE. */
export const helperCaseOf = (home: HelperHome): Batch => [
	{
		property: home === "the run's" ? WAITS_ON_THE_RUNS_HELPER : WAITS_ON_ITS_NEEDS_HELPER,
		chooser: { kind: "forced", values: Float64Array.of(0) },
		drawn: { kind: "unsteered" },
		keep: "nothing",
		sense: { kind: "notes" },
		deadline: HELPER_DEADLINE,
		print: "failing"
	}
]

/** The identity of the planted property that passes at once. */
export const PASSES = "src/runner/pool.fixtures.ts#passesAtOnce"

/**
 * A message its parent could send a worker that the worker's protocol does not read (runner/protocol.ts ToWorker): an
 * order of no kind it reads.
 */
const UNREAD_ORDER = { kind: "an order of no kind a worker reads" } as const

/**
 * What a worker that was sent a message its protocol does not read says as it fails (runner/worker.ts UnreadOrder),
 * which the report of the unit lost with it quotes among what it last wrote.
 */
export const UNREAD_ORDER_SAID = "the worker was sent a message its protocol does not read"

/** A need whose release never ends: once a worker opened it, the worker's scope never closes. */
const neverReleased: Need<void> = {
	key: "pool.fixtures.ts never released",
	budget: plantedBudget,
	runNeeds: [],
	open: Effect.addFinalizer(() => Effect.never).pipe(Effect.as(Effect.void))
}

/** A case that hands its own worker a message its protocol does not read, as though its parent sent it, then waits. */
const hearsAnUnreadOrder = Effect.andThen(
	Effect.sync(() => process.emit("message", UNREAD_ORDER, undefined)),
	Effect.never
)

/** A property planted to hand its worker a message its protocol does not read, its needs none. */
export const hearsAnUnreadOrderReleased = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () => hearsAnUnreadOrder,
	oracle: {
		kind: "specification",
		name: "a property planted to hand its worker a message its protocol does not read"
	},
	kept: [],
	kills: []
})

/** A property planted to hand its worker a message its protocol does not read, holding a need never released. */
export const hearsAnUnreadOrderHeld = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { held: neverReleased },
	situations: [],
	check:
		({ held }) =>
		() =>
			Effect.andThen(held, hearsAnUnreadOrder),
	oracle: {
		kind: "specification",
		name: "a property planted to hand its worker a message its protocol does not read, holding a need never released"
	},
	kept: [],
	kills: []
})

/**
 * The planted property that hands its worker a message its protocol does not read, by whether it holds a need whose
 * release never ends, so the worker's scope never closes after it fails.
 */
export const unreadOrderOf = (held: boolean): string =>
	held
		? "src/runner/pool.fixtures.ts#hearsAnUnreadOrderHeld"
		: "src/runner/pool.fixtures.ts#hearsAnUnreadOrderReleased"

/**
 * A run need's value its worker cannot read as the protocol says (runner/protocol.ts RunsOrder): a number JSON holds
 * none of, so the first message a pool sends each worker it forks does not decode there.
 */
export const UNREAD_RUNS = [
	{ kind: "opened", key: "pool.fixtures.ts unread", value: Number.NaN }
] as const

/** The identity of the planted property whose case hangs and whose cleanup, once it is stopped, never ends. */
export const CLEANUP_NEVER_ENDS = "src/runner/pool.fixtures.ts#cleanupNeverEnds"

/** The case deadline the planted property whose cleanup never ends runs under, in milliseconds: short. */
export const CLEANUP_NEVER_ENDS_DEADLINE = 500

/**
 * How a pool is asked the unit after one whose case may hang: `with it`, both at once, so the first unit's worker holds
 * the next unstarted as it answers; or `after it`, once the pool has answered the first.
 */
export type NextAsked = "with it" | "after it"

/** A unit whose case hangs, its cleanup never ending, or passes, and how the unit after it is asked. */
export type StoppedThenNext = Readonly<{ stuck: boolean; next: NextAsked }>

/** Each of the two units' ways, stuck or passing, the next asked with it or after it. */
export const stoppedThenNext: Gen<StoppedThenNext> = (source) => ({
	stuck: source.draw(boolean),
	next: source.draw(element(["with it", "after it"] as const))
})

/** A property planted to hang, its cleanup, once the case is stopped, never ending, so its worker holds it stopped. */
export const cleanupNeverEnds = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () => Effect.never.pipe(Effect.onInterrupt(() => Effect.never)),
	oracle: {
		kind: "specification",
		name: "a property planted to hang, its cleanup never ending once it is stopped"
	},
	kept: [],
	kills: []
})

/** The variable of a worker's environment naming the file the planted property whose cleanup ends late journals to. */
export const CLEANUP_JOURNAL = "TOOLCHAIN_TEST_CLEANUP_JOURNAL"

/** What the planted property whose cleanup ends late journals as its stopped case's cleanup ends. */
export const CLEANED = "cleaned"

/** What the planted property whose cleanup ends late journals as its worker releases the need it holds. */
export const RELEASED_AFTER = "released"

/** A line appended to the journal CLEANUP_JOURNAL names. */
const journalled = (line: string) =>
	Effect.gen(function* () {
		const file = yield* Config.String(CLEANUP_JOURNAL)
		const fs = yield* FileSystem.FileSystem
		yield* fs.writeFileString(file, `${line}\n`, { flag: "a" })
	}).pipe(Effect.orDie)

/** A need that journals its release: what a worker closes as its scope does, after everything it ran. */
const releaseJournalled: Need<void> = {
	key: "pool.fixtures.ts release journalled",
	budget: plantedBudget,
	runNeeds: [],
	open: Effect.addFinalizer(() => journalled(RELEASED_AFTER)).pipe(Effect.as(Effect.void))
}

/** The identity of the planted property whose case hangs and whose cleanup, once it is stopped, ends past the grace. */
export const CLEANUP_ENDS_LATE = "src/runner/pool.fixtures.ts#cleanupEndsLate"

/**
 * How long past the grace a stopped case waits for its cleanup (live.ts HUNG_CLEANUP_GRACE) the planted cleanup ends,
 * in milliseconds: the case is answered hung at the grace, and the cleanup must still run when its pool reads that
 * answer and asks its next unit or closes, which a second leaves it time for and no measurement bounds.
 */
const CLEANUP_PAST_GRACE = 1000

/**
 * The case deadline the planted property whose cleanup ends late runs under, in milliseconds: twice what its cleanup
 * runs past the grace, since the pool watches a stopped case's cleanup under its unit's bound from its answer on
 * (pool.ts Draining), whose stall leg is this deadline, so the cleanup ends inside it with as long again to spare.
 */
export const CLEANUP_ENDS_LATE_DEADLINE = 2 * CLEANUP_PAST_GRACE

/**
 * A property planted to hang, holding a need that journals its release, its cleanup, once the case is stopped, ending
 * past the grace and journalling that it did: the journal says which came first.
 */
export const cleanupEndsLate = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { held: releaseJournalled },
	situations: [],
	check: () => () =>
		Effect.never.pipe(
			Effect.onInterrupt(() =>
				HUNG_CLEANUP_GRACE.pipe(
					Duration.sum(Duration.millis(CLEANUP_PAST_GRACE)),
					liveSleep,
					Effect.andThen(journalled(CLEANED))
				)
			)
		),
	oracle: {
		kind: "specification",
		name: "a property planted to hang, its cleanup ending past the grace once it is stopped"
	},
	kept: [],
	kills: []
})

/**
 * A series of the run's sample (runner/protocol.ts sampledSeries) of the planted property that passes at once: one case
 * of its rotating stream, unsteered, which a pool whose sample is cut answers unsampled.
 */
export const sampledPass = (deadline: number): SeriesOrder => ({
	property: PASSES,
	from: { kind: "stream", seeds: Float64Array.of(1), drawn: { kind: "unsteered" } },
	group: 1,
	deadline
})
