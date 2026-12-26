import {
	Array as Arr,
	Clock,
	Config,
	Duration,
	Effect,
	FileSystem,
	Number as Num,
	Option,
	Order,
	pipe,
	Schema,
	String as Str
} from "effect"
import { type Cpu, noCpu } from "#cpu.ts"
import { array, constant, element, finite, type Gen, int, map, oneOf } from "#gen.ts"
import {
	begunNow,
	boundOver,
	guardedEnd,
	liveSleep,
	overrun,
	ownWorkNow,
	toldLedger,
	processWorkNow,
	stopwatch,
	waitingOn
} from "#live.ts"
import type { CheckoutDir } from "#mutate/checkout.ts"
import { plantedBudget } from "#planted.fixtures.ts"
import { type Need, type Property, property } from "#property.ts"
import { HARDENED_FLAGS } from "#runner/config.ts"
import { type Limits, runnerLimits } from "#runner/limits.ts"
import { unwatched } from "#runner/observe.ts"
import { fullRun, type InnerRun } from "#runner/search.fixtures.ts"
import {
	BootMillis,
	type Bound,
	cgroupOf,
	deadlineBound,
	type Effort,
	effortOf,
	freshWindow,
	helpersStated,
	JUDGED,
	judgedCpu,
	judgeOf,
	type JudgedLeg,
	type Moving,
	type ThreadSign,
	ownCpu,
	ownWork,
	pressureFilesOf,
	pressureOf,
	progressOver,
	type Reading,
	readingOf,
	type StallWindow,
	type Standing,
	standingOf,
	TICK_MILLIS,
	type TreeWork
} from "#runner/work.ts"

/**
 * What the meta-tests of a case's deadline as a budget of its work (runner/work.ts, case.ts guarded) share: inner
 * properties whose one case is slow but working (its CPU in bursts between stalls of the live clock), a CPU runaway,
 * or deadlocked (waiting on the live clock and spending nothing), each ending of itself well past the deadline, so a
 * guard that misjudges it lets it pass.
 */

/** The oracle of an inner search: a property planted to exercise a case's deadline. */
const planted = {
	kind: "specification",
	name: "a property planted to exercise a case's deadline"
} as const

/** Spends `millis` of this process's CPU, measured as CPU, not as the live clock, so a loaded machine stretches its wall
 * time and never shrinks its work. */
const burn = (millis: number): Effect.Effect<void> =>
	Effect.sync(() => {
		const until = ownCpu() + millis
		let spins = 0
		while (ownCpu() < until) {
			spins += 1
		}
		return spins
	})

/** A slow case's shape: how many bursts of CPU, each how long, with how long a stall on the live clock after each. */
type Slow = Readonly<{ bursts: number; burstMillis: number; stallMillis: number }>

/** The deadline the slow shapes run under, in milliseconds. */
export const SLOW_DEADLINE = 3000

/**
 * Slow shapes under SLOW_DEADLINE: five to seven bursts of 20 ms of CPU, each followed by a stall of 700 ms on the live
 * clock, so every one takes 3.6 to 5.0 s of wall time, past the deadline, spends 100 to 140 ms of CPU, under a tenth of
 * it, and moves its CPU by four bursts in every deadline's window, past what progress takes (runner/work.ts
 * progressOver: 10 ms at this deadline). The deadline is seconds long so a stall the machine itself imposes (a child's
 * start paged in from swap) spans no whole window.
 */

export const slowShapes: Gen<Slow> = map(int(0, 2), (step) => ({
	bursts: 5 + step,
	burstMillis: 20,
	stallMillis: 700
}))

/**
 * How many stalls a still case makes (pacedShapes): ten deadlines of wall time, where a slow shape ends within two. A
 * window counts only the time the case could have run (runner/work.ts StallWindow), so under load one comes whole later
 * than a deadline of wall time; a hung case is interrupted at its first whole window, so the stalls it is given cost
 * nothing, and a guard that misjudges it lets it end within the runner's own case deadline. A test's own time, no limit.
 */
const STILL_STALLS = 43

/**
 * What a search's guard is shown under SLOW_DEADLINE (explore.test.ts searchSlowIsNotHung): each slow shape, and one
 * still, a slow shape's stalls with no burst of CPU between them (`burstMillis` 0), which moves no CPU in any window.
 * The slow and the still differ in their CPU alone, both far past the deadline in wall time, so a guard that tells
 * them apart reads the case's CPU: one that reads the clock hangs both, and one that reads nothing hangs neither.
 */
export const pacedShapes: Gen<Slow> = oneOf([
	slowShapes,
	constant<Slow>({ bursts: STILL_STALLS, burstMillis: 0, stallMillis: 700 })
])

/** A slow case's work: bursts of CPU between stalls on the live clock, then it ends. */
export const slowWork = (shape: Slow): Effect.Effect<void> =>
	Effect.forEach(
		Array.from({ length: shape.bursts }, (_, at) => at),
		() => Effect.andThen(burn(shape.burstMillis), liveSleep(Duration.millis(shape.stallMillis))),
		{ discard: true }
	)

/** An inner search whose case, whatever its value, is slow (slowWork), then it passes. */
export const slowCase = (shape: Slow): Property =>
	property.explore(int(0, 9), {
		needs: {},
		situations: [],
		check: () => () => slowWork(shape),
		oracle: planted,
		kept: [],
		kills: []
	})

/** How much CPU a working child spends before it says so, in milliseconds: three amounts. */
export const childBurns: Gen<number> = map(int(0, 2), (step) => 40 + 40 * step)

/**
 * The program a working child runs: it spends `burnMillis` of its own work (cpu.ts Cpu: its user time), writes its work
 * so far (ms) on a line, and waits, alive, until its stdin closes.
 */
const childProgram = (burnMillis: number): string =>
	`const cpu = () => process.cpuUsage().user / 1000
const until = cpu() + ${burnMillis}
while (cpu() < until) {}
process.stdout.write(String(cpu()) + "\\n")
process.stdin.resume()
process.stdin.on("end", () => process.exit(0))`

/** What a reading of this process's tree saw while its working child was alive: the child's CPU as the child stated it,
 * and the tree's CPU since the work began, both in milliseconds. */
type ChildSeen = Readonly<{ childCpu: number; treeCpu: number }>

/**
 * Begins a case's work, starts a working child that spends `burnMillis` of CPU, and once the child says how much it
 * spent, while it is still alive and unreaped, reads the tree's CPU since the work began; then ends the child.
 */
export const childSeen = (burnMillis: number): Effect.Effect<ChildSeen> =>
	Effect.flatMap(ownWorkNow, (work) =>
		Effect.callback<ChildSeen>((resume) => {
			const child = process
				.getBuiltinModule("node:child_process")
				.spawn(process.execPath, ["-e", childProgram(burnMillis)], {
					stdio: ["pipe", "pipe", "ignore"]
				})
			let said = ""
			child.stdout.on("data", (chunk: Buffer) => {
				said += chunk.toString("utf8")
				if (!Str.includes("\n")(said)) {
					return
				}
				const treeCpu = work.effort().cpu - work.began.cpu
				child.stdin.end()
				resume(Effect.succeed({ childCpu: Number(Str.trim(said)), treeCpu }))
			})
			return Effect.sync(() => {
				child.kill("SIGKILL")
			})
		})
	)

/** How late, in seconds, a process's Node begins after the kernel starts it: two delays. */
export const lateStarts: Gen<number> = map(int(0, 1), (step) => 2 + 2 * step)

/** A string as a JavaScript string literal that decodes to it: its URI encoding holds no quote and no backslash. */
const literal = (text: string) => `decodeURIComponent("${encodeURIComponent(text)}")`

/**
 * The program of a process whose Node began late: it starts a shell child that sleeps a twentieth of a second, says so,
 * works a loop of its own CPU and says so, and works on; it begins a work (runner/work.ts ownWork) once the child slept,
 * so the child started before it, reads the work's tree once the child worked, and writes on a line how far the work's
 * CPU since it began passed this process's own (ms) and the child's CPU so far, then ends the child.
 */
const lateProgram = (work: string): string =>
	`const { ownCpu, ownUsage, ownWork, reapedMark } = await import(${literal(work)})
const { readFileSync } = await import("node:fs")
const { spawn } = await import("node:child_process")
const child = spawn("/bin/sh", ["-c", "sleep 0.05; echo slept; i=0; while [ $i -lt 300000 ]; do i=$((i+1)); done; echo worked; while :; do :; done"], { stdio: ["ignore", "pipe", "ignore"] })
let said = ""
let work
let ownAtBegin = 0
child.stdout.on("data", (chunk) => {
	said += chunk.toString("utf8")
	if (work === undefined && said.includes("slept\\n")) {
		const began = ownUsage()
		ownAtBegin = began.work
		const at = Date.now()
		work = ownWork(at, began, at, reapedMark())
	}
	if (work !== undefined && said.includes("worked\\n")) {
		const reading = work.effort()
		const own = ownCpu()
		const stat = readFileSync("/proc/" + String(child.pid) + "/stat", "utf8")
		const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
		const childCpu = Number(fields[11]) * 10
		process.stdout.write(String(reading.cpu - work.began.cpu - (own - ownAtBegin)) + " " + String(childCpu) + "\\n")
		child.kill("SIGKILL")
	}
})`

/**
 * What a work begun in a process whose Node began late saw of a child started before the work: how far the work's CPU
 * passed the process's own (ms; at most none where the child is no part of the work) and the child's CPU then (ms).
 */
type LateSeen = Readonly<{ excess: number; childCpu: number }>

/**
 * Starts a process whose Node begins `delaySeconds` after the kernel starts it (a shell that sleeps, then becomes Node,
 * keeping its start), so its time origin lags its start by more than that, runs lateProgram in it, and reads its line.
 */
export const lateSeen = (delaySeconds: number): Effect.Effect<LateSeen> =>
	Effect.callback<LateSeen>((resume) => {
		const late = process
			.getBuiltinModule("node:child_process")
			.spawn(
				"/bin/sh",
				[
					"-c",
					'sleep "$1"; shift; exec "$@"',
					"sh",
					String(delaySeconds),
					process.execPath,
					"--input-type=module",
					"-e",
					lateProgram(import.meta.resolve("#runner/work.ts"))
				],
				{ stdio: ["ignore", "pipe", "ignore"] }
			)
		let said = ""
		late.stdout.on("data", (chunk: Buffer) => {
			said += chunk.toString("utf8")
			if (!Str.includes("\n")(said)) {
				return
			}
			const [excess, childCpu] = Str.split(" ")(Str.trim(said))
			resume(Effect.succeed({ excess: Number(excess), childCpu: Number(childCpu) }))
		})
		return Effect.sync(() => {
			late.kill("SIGKILL")
		})
	})

/**
 * How far below a child's own reading of its CPU the tree's can read, in milliseconds: Linux states a process's user and
 * system CPU (/proc/<pid>/stat utime and stime) as two counts of clock ticks of USER_HZ (runner/work.ts), each rounded
 * down, so their sum can fall short of the CPU the process spent, which it reads to the microsecond, by up to a tick
 * each. One tick, as this was, failed childWorkCounts at 40 ms on toolchain c400d74's push gate (a child whose system
 * time had a part tick of its own), while the same case passed alone four times in four.
 */
export const STATED_CPU_SHORTFALL_MILLIS = 2 * 10

/** A runaway's deadline and how many deadlines of CPU it spends, yielding between short bursts, before it passes. */
type Runaway = Readonly<{ deadline: number; deadlines: number }>

/** Runaways under a deadline of a second or one and a half, each spending four deadlines of CPU if nothing stops it:
 * windows long enough that a stall the machine imposes spans none, so the runaway moves in every one. */
export const runaways: Gen<Runaway> = map(int(0, 1), (step) => ({
	deadline: 1000 + 500 * step,
	deadlines: 4
}))

/** How long one burst of a runaway lasts before it yields, in CPU milliseconds. */
const RUNAWAY_BURST_MILLIS = 5

/**
 * Bursts of `burst` (each RUNAWAY_BURST_MILLIS of CPU), a yield after each, until the CPU leg a guard reads of this
 * process (judgedCpu) has moved `shape`'s deadlines of its deadline: so a runaway ends only once the very leg its guard
 * judges is that many budgets past, never by a count of bursts some of whose CPU the runtime's threads took, which the
 * leg leaves out.
 */
const spentPastItsDeadlines = (
	shape: Runaway,
	burst: (millis: number) => Effect.Effect<void>
): Effect.Effect<void> =>
	Effect.suspend(() => {
		const until = judgedCpu() + shape.deadline * shape.deadlines
		const bursts: Effect.Effect<void> = Effect.suspend(() =>
			judgedCpu() >= until
				? Effect.void
				: burst(RUNAWAY_BURST_MILLIS).pipe(Effect.andThen(Effect.yieldNow), Effect.andThen(bursts))
		)
		return bursts
	})

/** A runaway's work: it spends its deadline's CPU many times over, as its guard's CPU leg counts it (judgedCpu),
 * yielding as it goes, so only a CPU budget stops it; then it ends. */
export const runawayWork = (shape: Runaway): Effect.Effect<void> =>
	spentPastItsDeadlines(shape, burn)

/**
 * A runaway allocator's work: it allocates and drops arrays of a hundred thousand numbers until its main thread has
 * spent its deadline's CPU many times over, as its guard's CPU leg counts it (judgedCpu), yielding as it goes, so the
 * garbage it makes keeps the runtime's collector threads at work beside it, whose CPU no leg counts (standingOf), and
 * only its main thread's own allocation work spends its CPU budget; then it ends.
 */
export const allocatingWork = (shape: Runaway): Effect.Effect<void> =>
	spentPastItsDeadlines(shape, allocated)

/** How much of its budget a work has spent as it ends (endJudged): a fifth of it, or twice it. */
type AtItsEnd = "under" | "over"

/** Both: a work under its budget as it ends, and one over it. */
export const atItsEnds: Gen<AtItsEnd> = (source) => source.draw(element(["under", "over"]))

/**
 * A budget, of CPU and of stall window, that no timer of a guard comes due within while a property runs, in
 * milliseconds: an hour, so a guard of work that ends at once reads it only as it ends (live.ts guardedEnd).
 */
const UNREACHED_BUDGET = Duration.toMillis(Duration.hours(1))

/**
 * How live.ts guardedEnd judges work begun now (ownWorkNow) that ends at once, every reading of it saying its tree
 * spent `atItsEnd` of its budget (UNREACHED_BUDGET): a tree of many processes or threads, whose CPU outran the live
 * clock, before the guard's first timer came due: `ended`, or `overran: ` and the leg that fired.
 */
export const endJudged = (atItsEnd: AtItsEnd): Effect.Effect<string> =>
	Effect.gen(function* () {
		const work = yield* ownWorkNow
		const spent = atItsEnd === "under" ? UNREACHED_BUDGET / 5 : UNREACHED_BUDGET * 2
		const effort = (): Effort => ({ ...work.began, cpu: work.began.cpu + spent })
		const judged = yield* guardedEnd(
			Effect.void,
			{
				...work,
				effort,
				refresh: Effect.sync(() => ({ effort: effort(), counted: new Set<string>() }))
			},
			boundOver(UNREACHED_BUDGET, UNREACHED_BUDGET)
		)
		return judged.kind === "ended" ? "ended" : `overran: ${judged.overrun.kind}`
	})

/** Allocates and drops arrays until this process's own CPU has moved `millis` (ownCpu). */
const allocated = (millis: number): Effect.Effect<void> =>
	Effect.sync(() => {
		const until = ownCpu() + millis
		let kept = 0
		while (ownCpu() < until) {
			kept += Array.from({ length: 100_000 }, (_, at) => at).length
		}
		return kept
	})

/** An inner search whose one case is a runaway (runawayWork); then it passes. */
export const runawayCase = (shape: Runaway): Property =>
	property.explore(int(0, 9), {
		needs: {},
		situations: [],
		check: () => () => runawayWork(shape),
		oracle: planted,
		kept: [],
		kills: []
	})

/** A deadlocked case's deadline and how many deadlines it waits, spending nothing, before it passes. */
type Deadlock = Readonly<{ deadline: number; deadlines: number }>

/** The last of the steps a deadlocked case's deadline is drawn over. */
const LAST_DEADLOCK_STEP = 1

/** A deadlocked case's deadline at a step (ms): 150, and 150 more a step. */
const deadlockDeadlineAt = (step: number): number => 150 + 150 * step

export const deadlocks: Gen<Deadlock> = map(int(0, LAST_DEADLOCK_STEP), (step) => ({
	deadline: deadlockDeadlineAt(step),
	deadlines: 6
}))

/**
 * How many deadlines a case its guard must judge hung waits before it would pass: twenty, where a case that passes
 * waits its shape's six. A window counts only the time the case's tree could have run, its processes' waits to run
 * taken out, so under trunk's load a 150 ms window comes whole later than 150 ms of wall time (wakingTreeIsHung's
 * waking case passed in six at load 384, 2026-11-22); a hung case is interrupted at its first stalled window, so the
 * deadlines it is given cost nothing. A test's own time, no limit.
 */
const HUNG_DEADLINES = 20

/** A deadlocked case's work: it waits on the live clock, spending nothing, the twenty deadlines a hung case is given
 * (HUNG_DEADLINES), so a guard that misjudges it lets it end. */
export const deadlockedWork = (shape: Deadlock): Effect.Effect<void> =>
	liveSleep(Duration.millis(shape.deadline * HUNG_DEADLINES))

/** An inner search whose one case waits on the live clock for many deadlines, spending nothing, then passes. */
export const deadlockedCase = (shape: Deadlock): Property =>
	property.explore(int(0, 9), {
		needs: {},
		situations: [],
		check: () => () => deadlockedWork(shape),
		oracle: planted,
		kept: [],
		kills: []
	})

/**
 * An inner search whose one case waits on the live clock for many deadlines, spending nothing, inside a declared wait
 * (live.ts waitingOn), as a case waits on a lease another run holds, then passes.
 */
export const waitingCase = (shape: Deadlock): Property =>
	property.explore(int(0, 9), {
		needs: {},
		situations: [],
		check: () => () =>
			Duration.millis(shape.deadline * shape.deadlines).pipe(
				liveSleep,
				waitingOn("work.fixtures.ts waitingCase's sleep")
			),
		oracle: planted,
		kept: [],
		kills: []
	})

/**
 * The program of a child that wakes on a timer and does nothing else, as an idle worker or a server does: it says so on
 * its stdout once its timer is set, then each wake-up spends a little CPU and waits a little to run, until its stdin
 * closes.
 */
const WAKING_PROGRAM = `const timer = setInterval(() => undefined, 50)
process.stdout.write("waking\\n")
process.stdin.resume()
process.stdin.on("end", () => clearInterval(timer))`

/** The waking child's process, its stdin and stdout piped. */
const spawnWaking = () =>
	process
		.getBuiltinModule("node:child_process")
		.spawn(process.execPath, ["-e", WAKING_PROGRAM], { stdio: ["pipe", "pipe", "ignore"] })

/**
 * A child that wakes on a timer (WAKING_PROGRAM), started and waited on until it says it is waking, so its start's CPU
 * is spent before the wait that follows; it is ended with SIGKILL as the enclosing scope closes, however the case ends.
 */
const wakingChild = Effect.acquireRelease(
	Effect.callback<ReturnType<typeof spawnWaking>>((resume) => {
		const child = spawnWaking()
		let said = ""
		child.stdout.on("data", (chunk: Buffer) => {
			said += chunk.toString("utf8")
			if (Str.includes("\n")(said)) {
				resume(Effect.succeed(child))
			}
		})
		return Effect.sync(() => {
			child.kill("SIGKILL")
		})
	}),
	(child) =>
		Effect.sync(() => {
			child.kill("SIGKILL")
		})
)

/**
 * A need whose open starts a child that wakes on a timer (wakingChild) and leaves it running, so the child is its
 * worker's helper (runner/opening.ts helpersStated), as an idle worker or a server a need starts is: its CPU carried, its
 * waits to run its case's to take out of its windows, and its start spent outside any case. Started inside the case, its start's CPU, its
 * Node's 0.2 to 0.4 s, spent the case's whole budget of 0.1 or 0.3 s, so wakingTreeIsHung's case was hung on its CPU leg
 * and no kill of its stall leg reached it (lane TOOLCHAIN2's kill census at 0d007fc1: "its process tree spent 0.2 s of
 * CPU, its budget 0.1 s").
 */
const wakingNeed: Need<void> = {
	key: "work.fixtures.ts a child that wakes on a timer",
	budget: plantedBudget,
	runNeeds: [],
	open: Effect.as(wakingChild, Effect.void)
}

/**
 * An inner search whose one case holds a child that wakes on a timer (wakingNeed), then waits on the live clock for many
 * deadlines, spending nothing itself, and passes.
 */
export const wakingCase = (shape: Deadlock): Property =>
	property.explore(int(0, 9), {
		needs: { waking: wakingNeed },
		situations: [],
		check: () => () => liveSleep(Duration.millis(shape.deadline * HUNG_DEADLINES)),
		oracle: planted,
		kept: [],
		kills: []
	})

/** The seed every inner search runs at: its cases' values decide nothing of what they do. */
export const INNER_SEED = 1

/** One run of an inner search under `deadline`: its witnesses alone, its floor cut to one case. */
export const innerRun = (id: string, seed: number, deadline: number): InnerRun => {
	const limits: Limits = { ...runnerLimits, deadline, floor: 1, steered: 0 }
	return { ...fullRun(id, seed), reach: "witnesses", limits }
}

/**
 * What a work's processes did in a window beside its judged process's CPU, which spent nothing (runner/work.ts
 * heldBetween, wroteBetween, busiestBetween, membersChanged, effortOf): nothing, so the window is stalled; a child
 * woke and waited to run a little, by the least a counter moves, a stall still; a thread waited to run for the window's
 * whole progress and slept the rest, the waits of its wake-ups under load, a stall still, since a wait to run is time it
 * could not run and never a move; a child waited to run for all the window's wall time, the machine starving it, so the
 * window holds no time it could have run and is working; each of its forty processes waited to run a thirtieth of the
 * window, their sum past its wall time, a stall, since the longest-waiting decides; a child wrote the least to storage,
 * working too; a holder carrying its backend's wait worked progress, working, or a tick short of it, a stall; its
 * runtime's own threads worked, a stall, or spent twice its budget, a stall, none of it the case's; its runtime's
 * threads ran in the kernel while its case spent its budget in user time, spent, since its budget is its user time
 * less theirs; each of its forty processes moved a tick short of progress, their sum far past it, a stall, since the
 * busiest decides; a child moved progress, working; a child started or one ended, working; a process first named
 * carrying its backend's wait, whose CPU before its naming nothing read, working; a sibling of its judged thread waited
 * to run all the window, the machine starving the thread its main thread waits on, or was runnable at both readings and
 * slept none between, never run, its wait not yet counted (runner/work.ts threadHeld), or its cgroup stalled on memory
 * or on IO all of it, so the window holds no time it could have run, working; a sibling runnable at both readings that
 * slept between, its waits counted none, a stall.
 */
type OtherMove =
	| "none"
	| "a child woke and waited a little"
	| "a thread waited to run for progress and slept the rest"
	| "a child waited to run all the window"
	| "each of its many processes waited to run a little"
	| "a child wrote"
	| "a holder of its backend's lock worked"
	| "a holder of its backend's lock worked short of progress"
	| "its runtime's threads worked"
	| "its runtime's threads spent past its budget"
	| "its runtime's threads ran in the kernel while its case spent its budget"
	| "each of its many processes moved short of progress"
	| "a child moved progress"
	| "a child started"
	| "a child ended"
	| "a carrier of its backend's wait was first named"
	| "a sibling of its judged thread waited to run all the window"
	| "a sibling of its judged thread was runnable all the window, its wait not yet counted"
	| "a sibling of its judged thread was runnable at both readings and slept between"
	| "its cgroup stalled on memory all the window"
	| "its cgroup stalled on IO all the window"

/** Every move, one case each. */
export const otherMoves: Gen<OtherMove> = (source) =>
	source.draw(
		element([
			"none",
			"a child woke and waited a little",
			"a thread waited to run for progress and slept the rest",
			"a child waited to run all the window",
			"each of its many processes waited to run a little",
			"a child wrote",
			"a holder of its backend's lock worked",
			"a holder of its backend's lock worked short of progress",
			"its runtime's threads worked",
			"its runtime's threads spent past its budget",
			"its runtime's threads ran in the kernel while its case spent its budget",
			"each of its many processes moved short of progress",
			"a child moved progress",
			"a child started",
			"a child ended",
			"a carrier of its backend's wait was first named",
			"a sibling of its judged thread waited to run all the window",
			"a sibling of its judged thread was runnable all the window, its wait not yet counted",
			"a sibling of its judged thread was runnable at both readings and slept between",
			"its cgroup stalled on memory all the window",
			"its cgroup stalled on IO all the window"
		] as const)
	)

/**
 * The deadline of the drawn windows, in milliseconds, and its progress (work.ts progressOver: a clock tick, which is more
 * than a thousandth of the deadline); the least a counter moves is one.
 */
const WINDOW_DEADLINE = 1000
const WINDOW_PROGRESS = 10

/** A drawn window's wall time: two deadlines, so a window that waited to run a little still holds a whole deadline. */
const WINDOW_WALL = 2 * WINDOW_DEADLINE

/**
 * The sources of a drawn window's judged process's signs of being held (runner/work.ts Held): its main thread's wait to
 * run, a sibling thread's, and its cgroup's stalls on memory and on IO.
 */
const MAIN_THREAD = `${JUDGED}/100`
const SIBLING_THREAD = `${JUDGED}/101`
const MEMORY_STALL = "memory.pressure /sys/fs/cgroup/run.scope"
const IO_STALL = "io.pressure /sys/fs/cgroup/run.scope"

/** A thread asleep as read (ThreadSign), having waited `queued` ms to run, run 1 ms and slept once. */
const asleep = (queued: number): ThreadSign => ({ ran: 1, queued, runnable: false, slept: 1 })

/** A drawn window's judged process at its first reading: a little CPU, each sign of it held a little, its runtime's none. */
const QUIET_JUDGED: JudgedLeg = {
	cpu: { work: 5, ran: 5 },
	held: {
		threads: new Map([
			[MAIN_THREAD, asleep(10)],
			[SIBLING_THREAD, asleep(10)]
		]),
		stalls: new Map([
			[MEMORY_STALL, 10],
			[IO_STALL, 10]
		])
	},
	runtime: noCpu
}

/** QUIET_JUDGED with its thread `thread` read as `sign` at the window's end, and as `was` at its start. */
const judgedThread = (thread: string, sign: ThreadSign): JudgedLeg => ({
	...QUIET_JUDGED,
	held: { ...QUIET_JUDGED.held, threads: new Map([...QUIET_JUDGED.held.threads, [thread, sign]]) }
})

/** QUIET_JUDGED with its cgroup's stall `stall` grown `by` milliseconds. */
const judgedStalled = (stall: string, by: number): JudgedLeg => ({
	...QUIET_JUDGED,
	held: {
		...QUIET_JUDGED.held,
		stalls: new Map([
			...QUIET_JUDGED.held.stalls,
			[stall, (QUIET_JUDGED.held.stalls.get(stall) ?? 0) + by]
		])
	}
})

/**
 * The keys of a drawn window's processes beside its judged one: a child, a holder carrying its wait, a child started, a
 * holder first named carrying it.
 */
const CHILD = "200@10"
const HOLDER = "300@10"
const STARTED = "201@20"
const NAMED = "301@20"

/** The keys of a drawn window's forty processes that each wake now and then, as forty idle event loops do. */
const MANY: ReadonlyArray<string> = Array.from({ length: 40 }, (_, at) => `${String(400 + at)}@10`)

/** No move of one process (runner/work.ts Moving). */
const still: Moving = { ran: 0 }

/** The key of the first thread of the process keyed `key` (runner/work.ts Held). */
const firstThreadOf = (key: string): string => `${key}/${Arr.headNonEmpty(Str.split("@")(key))}`

/** How a drawn window's other process moved: all it ran, and the wait to run of its first thread. */
type Step = Readonly<{ ran: number; queued: number }>

/**
 * A drawn window's other processes at its first reading (Effort): a child, a holder carrying its backend's wait and
 * forty processes that each wake now and then, each its count, and the bytes they wrote.
 */
const QUIET_OTHERS: Effort = {
	cpu: 0,
	written: 10,
	carried: 3,
	moving: new Map([
		[CHILD, still],
		[HOLDER, { ran: 3 }],
		...Arr.map(MANY, (key) => [key, still] as const)
	]),
	held: {
		threads: new Map(
			Arr.map([CHILD, HOLDER, ...MANY], (key) => [firstThreadOf(key), asleep(0)] as const)
		),
		stalls: new Map()
	},
	members: new Set([CHILD, HOLDER, ...MANY])
}

/** A reading at `wall` of a work whose judged process and other processes read `judged` and `others`. */
const windowReading = (wall: number, judged: JudgedLeg, others: Effort): Reading => ({
	...effortOf(judged, [others]),
	wall,
	waited: 0,
	holding: []
})

/**
 * The quiet other processes (QUIET_OTHERS) with each of `keys` having moved by `by` (Step) since the window's first
 * reading.
 */
const othersMoved = (keys: ReadonlyArray<string>, by: Step): Effort => ({
	...QUIET_OTHERS,
	moving: new Map([
		...QUIET_OTHERS.moving,
		...Arr.map(
			keys,
			(key) => [key, { ran: (QUIET_OTHERS.moving.get(key) ?? still).ran + by.ran }] as const
		)
	]),
	held: {
		...QUIET_OTHERS.held,
		threads: new Map([
			...QUIET_OTHERS.held.threads,
			...Arr.map(keys, (key) => {
				const thread = firstThreadOf(key)
				const was = QUIET_OTHERS.held.threads.get(thread) ?? asleep(0)
				return [thread, { ...was, queued: was.queued + by.queued, slept: was.slept + 1 }] as const
			})
		])
	}
})

/**
 * A window of a work whose own process spent no CPU, two deadlines of wall time, begun at its first reading (`began`,
 * its window fresh from it), `move` the one thing that moved by its second (`now`): what standingOf judges there.
 */
export const windowOf = (
	move: OtherMove
): Readonly<{ began: Reading; window: StallWindow; now: Reading; bound: Bound }> => {
	const began = windowReading(0, QUIET_JUDGED, QUIET_OTHERS)
	const judgedAt = (judged: JudgedLeg, others: Effort) => ({
		began,
		window: freshWindow(began),
		now: windowReading(WINDOW_WALL, judged, others),
		bound: deadlineBound(WINDOW_DEADLINE)
	})
	const at = (others: Effort) => judgedAt(QUIET_JUDGED, others)
	/** A window whose judged process's sibling thread read `was` at its start and `sign` at its end, nothing else moving. */
	const runnableSibling = (was: ThreadSign, sign: ThreadSign) => {
		const first = windowReading(0, judgedThread(SIBLING_THREAD, was), QUIET_OTHERS)
		return {
			began: first,
			window: freshWindow(first),
			now: windowReading(WINDOW_WALL, judgedThread(SIBLING_THREAD, sign), QUIET_OTHERS),
			bound: deadlineBound(WINDOW_DEADLINE)
		}
	}
	const ran = (caseWork: number, runtime: Cpu): JudgedLeg => ({
		cpu: {
			work: QUIET_JUDGED.cpu.work + caseWork + runtime.work,
			ran: QUIET_JUDGED.cpu.ran + caseWork + runtime.ran
		},
		held: QUIET_JUDGED.held,
		runtime
	})
	switch (move) {
		case "none":
			return at(QUIET_OTHERS)
		case "a child woke and waited a little":
			return at(othersMoved([CHILD], { ran: 0, queued: 1 }))
		case "a thread waited to run for progress and slept the rest":
			return judgedAt(judgedThread(MAIN_THREAD, asleep(10 + WINDOW_PROGRESS)), QUIET_OTHERS)
		case "a child waited to run all the window":
			return at(othersMoved([CHILD], { ran: 0, queued: WINDOW_WALL }))
		case "each of its many processes waited to run a little":
			return at(othersMoved(MANY, { ran: 0, queued: WINDOW_WALL / 30 }))
		case "a child wrote":
			return at({ ...QUIET_OTHERS, written: QUIET_OTHERS.written + 1 })
		case "a holder of its backend's lock worked":
			return at({
				...othersMoved([HOLDER], { ran: WINDOW_PROGRESS, queued: 0 }),
				carried: QUIET_OTHERS.carried + WINDOW_PROGRESS
			})
		case "a holder of its backend's lock worked short of progress":
			return at({
				...othersMoved([HOLDER], { ran: WINDOW_PROGRESS - 1, queued: 0 }),
				carried: QUIET_OTHERS.carried + WINDOW_PROGRESS - 1
			})
		case "its runtime's threads worked":
			return judgedAt(ran(0, { work: 4 * WINDOW_PROGRESS, ran: 4 * WINDOW_PROGRESS }), QUIET_OTHERS)
		case "its runtime's threads spent past its budget":
			return judgedAt(ran(0, { work: 2 * WINDOW_DEADLINE, ran: 2 * WINDOW_DEADLINE }), QUIET_OTHERS)
		case "its runtime's threads ran in the kernel while its case spent its budget":
			return judgedAt(ran(WINDOW_DEADLINE, { work: 0, ran: WINDOW_DEADLINE / 2 }), QUIET_OTHERS)
		case "each of its many processes moved short of progress":
			return at({
				...othersMoved(MANY, { ran: WINDOW_PROGRESS - 1, queued: 0 }),
				cpu: MANY.length * (WINDOW_PROGRESS - 1)
			})
		case "a child moved progress":
			return at({
				...othersMoved([CHILD], { ran: WINDOW_PROGRESS, queued: 0 }),
				cpu: WINDOW_PROGRESS
			})
		case "a child started":
			return at({
				...QUIET_OTHERS,
				moving: new Map([...QUIET_OTHERS.moving, [STARTED, still]]),
				members: new Set([...QUIET_OTHERS.members, STARTED])
			})
		case "a child ended":
			return at({
				...QUIET_OTHERS,
				moving: new Map(
					Arr.filter(Arr.fromIterable(QUIET_OTHERS.moving), ([key]) => key !== CHILD)
				),
				members: new Set(Arr.filter(Arr.fromIterable(QUIET_OTHERS.members), (key) => key !== CHILD))
			})
		case "a carrier of its backend's wait was first named":
			return at({
				...QUIET_OTHERS,
				moving: new Map([...QUIET_OTHERS.moving, [NAMED, still]]),
				members: new Set([...QUIET_OTHERS.members, NAMED])
			})
		case "a sibling of its judged thread waited to run all the window":
			return judgedAt(judgedThread(SIBLING_THREAD, asleep(10 + WINDOW_WALL)), QUIET_OTHERS)
		case "a sibling of its judged thread was runnable all the window, its wait not yet counted": {
			const runnable: ThreadSign = { ...asleep(10), runnable: true }
			return runnableSibling(runnable, runnable)
		}
		case "a sibling of its judged thread was runnable at both readings and slept between": {
			const runnable: ThreadSign = { ...asleep(10), runnable: true }
			return runnableSibling(runnable, { ...runnable, slept: runnable.slept + 1 })
		}
		case "its cgroup stalled on memory all the window":
			return judgedAt(judgedStalled(MEMORY_STALL, WINDOW_WALL), QUIET_OTHERS)
		case "its cgroup stalled on IO all the window":
			return judgedAt(judgedStalled(IO_STALL, WINDOW_WALL), QUIET_OTHERS)
	}
}

/**
 * What a guard's windows did over a few readings of a work (runner/work.ts standingOf, carrying its window from one
 * reading to the next as a guard does): a process first counted at one reading and gone by the next, its CPU read by
 * none, each a sign; the judged process moved progress at one reading and stood still after it; or its process waited
 * to run all through a declared wait, so the window it carries is never less than empty.
 */
export type WindowStory =
	| "a process joined the window and left it"
	| "it moved, then stood still"
	| "it waited to run inside a declared wait"

/** Every story, one case each. */
export const windowStories: Gen<WindowStory> = (source) =>
	source.draw(
		element([
			"a process joined the window and left it",
			"it moved, then stood still",
			"it waited to run inside a declared wait"
		] as const)
	)

/** A process a story's work counts beside its judged one for a reading or two. */
const JOINED = "500@20"

/**
 * A story's readings judged one after another under a stall window of WINDOW_DEADLINE and a budget no reading reaches,
 * each window carried to the next reading as a guard carries it: each standing's kind, a working one's stated as read
 * again past its stall window where its next reading is further off than one.
 */
export const storyJudged = (story: WindowStory): ReadonlyArray<string> => {
	const bound = boundOver(1_000_000, WINDOW_DEADLINE)
	const reading = (
		wall: number,
		over: Partial<Pick<Reading, "waited" | "moving" | "held" | "members">>
	): Reading => ({
		cpu: 0,
		written: 0,
		carried: 0,
		moving: new Map([[JUDGED, still]]),
		held: { threads: new Map([[MAIN_THREAD, asleep(0)]]), stalls: new Map() },
		members: new Set([JUDGED]),
		wall,
		waited: 0,
		holding: [],
		...over
	})
	const began = reading(0, {})
	const readings = ((): ReadonlyArray<Reading> => {
		switch (story) {
			case "a process joined the window and left it":
				return [
					reading(WINDOW_DEADLINE / 2, {
						moving: new Map([
							[JUDGED, still],
							[JOINED, still]
						]),
						members: new Set([JUDGED, JOINED])
					}),
					reading(1.5 * WINDOW_DEADLINE, {})
				]
			case "it moved, then stood still": {
				const moved = new Map([[JUDGED, { ran: 5 * WINDOW_PROGRESS }]])
				return [
					reading(WINDOW_DEADLINE / 2, { moving: moved }),
					reading(WINDOW_DEADLINE, { moving: moved }),
					reading(1.5 * WINDOW_DEADLINE, { moving: moved })
				]
			}
			case "it waited to run inside a declared wait":
				return [
					reading(WINDOW_DEADLINE / 2, {
						waited: WINDOW_DEADLINE / 2,
						held: {
							threads: new Map([[MAIN_THREAD, asleep(WINDOW_DEADLINE / 2)]]),
							stalls: new Map()
						}
					})
				]
		}
	})()
	const start: readonly [StallWindow, ReadonlyArray<string>] = [freshWindow(began), []]
	const [, kinds] = Arr.reduce(readings, start, ([window, judged], now) => {
		const standing: Standing = standingOf({ began, window, now, bound })
		if (standing.kind !== "working") {
			return [window, Arr.append(judged, standing.kind)] as const
		}
		return [
			standing.window,
			Arr.append(
				judged,
				standing.readAgainAt - now.wall > WINDOW_DEADLINE
					? "working, read again past its stall window"
					: "working"
			)
		] as const
	})
	return kinds
}

/**
 * A thread that only waits, as a stall window's readings hold it: its deadline, the wall time of its window and the part
 * of it in declared waits on work, the CPU it moved, short of progress, and how long it waited to run, under a run-queue
 * delay the machine forces on its wake-ups, never more than leaves a whole deadline it could have run; or, `starved`,
 * runnable and kept from running for all its window outside its declared waits.
 */
type WaitingThread = Readonly<{
	deadline: number
	wall: number
	waited: number
	moved: number
	queued: number
	starved: boolean
}>

/**
 * A thread that only waits under a run-queue delay, or one the machine starves: a deadline of 150 ms, a second or a
 * minute, a window of one to three deadlines with up to a deadline of it in declared waits, CPU short of progress, and a
 * wait to run from none to all the time the window leaves (its progress among the draws), or past it for a starved one.
 */
export const waitingThreads: Gen<WaitingThread> = (source) => {
	const deadline = source.draw(element([150, 1000, 60_000] as const))
	const progress = progressOver(deadline)
	const waited = source.draw(int(0, deadline))
	const wall = waited + source.draw(int(deadline, 3 * deadline))
	const moved = source.draw(int(0, Math.ceil(progress) - 1))
	const starved = source.draw(int(0, 3)) === 0
	const room = wall - waited - deadline
	const queued = starved
		? source.draw(int(room + 1, wall - waited))
		: source.draw(element([0, Math.min(Math.ceil(progress), room), room] as const))
	return { deadline, wall, waited, moved, queued, starved }
}

/**
 * A waiting thread's window, begun at its first reading (`began`, its window fresh from it), as standingOf judges it at
 * its second (`now`).
 */
export const waitingWindowOf = (
	thread: WaitingThread
): Readonly<{ began: Reading; window: StallWindow; now: Reading; bound: Bound }> => {
	const began: Reading = {
		wall: 0,
		cpu: 7,
		waited: 0,
		holding: [],
		written: 4,
		carried: 0,
		moving: new Map([[JUDGED, { ran: 7 }]]),
		held: { threads: new Map([[MAIN_THREAD, asleep(3)]]), stalls: new Map() },
		members: new Set([JUDGED])
	}
	return {
		began,
		window: freshWindow(began),
		now: {
			...began,
			wall: thread.wall,
			cpu: began.cpu + thread.moved,
			waited: thread.waited,
			moving: new Map([[JUDGED, { ran: 7 + thread.moved }]]),
			held: {
				threads: new Map([[MAIN_THREAD, { ...asleep(3 + thread.queued), slept: 2 }]]),
				stalls: new Map()
			}
		},
		bound: deadlineBound(thread.deadline)
	}
}

/**
 * A helper a need's open stated (runner/work.ts Helper) that is no live process of the start it was stated with: gone
 * before any reading, its pid one no process holds; or its pid held by a live process that started at another time,
 * this process, the helper stated as started at the boot.
 */
export type StatedHelper = "gone" | "its pid another process's"

/** Every StatedHelper, one case each. */
export const statedHelpers: Gen<StatedHelper> = (source) =>
	source.draw(element(["gone", "its pid another process's"] as const))

/** A pid past the largest Linux hands out (/proc/sys/kernel/pid_max's ceiling, 2^22), so no process holds it. */
const GONE_PID = "4194305"

/**
 * The keys a reading of this process's work (ownWork) counts once `helper` is stated as one of its needs' helpers
 * (helpersStated): every key of its counts and of its members that names the helper's pid. The helper stays stated for
 * the rest of the process, as an open's helpers do (pool.fixtures.ts): a pid no process holds, or this process's own
 * with a start it did not have, so no reading that checks a helper's start counts it in any other case.
 */
export const helperKeysOf = (helper: StatedHelper): Effect.Effect<ReadonlyArray<string>> =>
	Effect.gen(function* () {
		const pid = helper === "gone" ? GONE_PID : String(process.pid)
		yield* Effect.sync(() => helpersStated([{ pid, started: BootMillis.make(0) }]))
		const work = yield* ownWorkNow
		const effort = work.effort()
		return Arr.filter(
			Arr.dedupe([...effort.moving.keys(), ...effort.members]),
			Str.startsWith(`${pid}@`)
		)
	})

/**
 * The program of a child that writes as many bytes as its second argument says to the file its first argument names
 * and syncs it to storage, then waits, alive, for its stdin to close.
 */
const STORING_PROGRAM = `const fs = process.getBuiltinModule("node:fs")
const descriptor = fs.openSync(process.argv[1], "w")
fs.writeSync(descriptor, Buffer.alloc(Number(process.argv[2]), 1))
fs.fsyncSync(descriptor)
fs.closeSync(descriptor)
process.stdout.write("stored\\n")
process.stdin.resume()
process.stdin.on("end", () => process.exit(0))`

/**
 * The program of a child whose main thread waits in Atomics.wait, for good, on a worker thread of its own: the worker
 * says its thread id on a line once it starts, waits for its stdin's first line, then computes for good (`starved`, a
 * thread that always wants a CPU) or waits in Atomics.wait for good too (`asleep`).
 */
const SIBLING_PROGRAM = `const { Worker } = process.getBuiltinModule("node:worker_threads")
const flags = new Int32Array(new SharedArrayBuffer(8))
const worker = new Worker(
	\`const { workerData, parentPort } = process.getBuiltinModule("node:worker_threads")
const flags = new Int32Array(workerData.buffer)
parentPort.postMessage(process.getBuiltinModule("node:fs").readlinkSync("/proc/thread-self").split("/").pop())
Atomics.wait(flags, 0, 0)
if (workerData.sibling === "starved") { for (;;) {} }
Atomics.wait(flags, 1, 0)\`,
	{ eval: true, workerData: { buffer: flags.buffer, sibling: process.argv[1] } }
)
worker.on("message", (thread) => {
	process.stdout.write(thread + "\\n")
	process.stdin.once("data", () => {
		Atomics.store(flags, 0, 1)
		Atomics.notify(flags, 0)
		Atomics.wait(flags, 1, 0)
	})
})`

/**
 * The sibling a main thread waits on (siblingJudged): one the machine starves, which always wants a CPU, or one asleep
 * too, the main thread and it both waiting on what never comes.
 */
type Sibling = "starved" | "asleep"

/** Every Sibling, one case each. */
export const siblings: Gen<Sibling> = (source) =>
	source.draw(element(["starved", "asleep"] as const))

/**
 * The stall window over which siblingJudged judges its child, how far apart its readings are, half a window, and how
 * many it takes, two and a half windows in all. A judge that reads only the wait Linux has counted for a thread
 * (runner/work.ts threadHeld) reads none of it in any step the thread did not run in, and in a step it did, all its
 * wait since it last ran, of which a window takes the step's own length at most (StallWindow held): so each step
 * without a run is time such a judge reads as time the work could have run, and with four steps of five free of one
 * its window is whole, whenever the runs fall. Read once, two and a half windows on, it read most of the thread's wait
 * counted whenever a run fell in the last window and a half, and held the child working.
 */
const SIBLING_WINDOW = 1000
const SIBLING_READ_EVERY = SIBLING_WINDOW / 2
const SIBLING_READINGS = 5

/**
 * How many busy processes a starved sibling shares its one CPU with (siblingJudged): enough that Linux runs it in one
 * step of the judge's readings at most. A thread at SCHED_IDLE weighs 3 beside 1,024 for each busy process and is
 * given a slice about once in the time each of the others takes 1,024 / 3 of them: beside two, 3 ms every 2 s in one
 * run (at 0.1, 2.25 and 4.2 s after it woke, its wait counted then 68, 2,228 and 4,190 ms) and something in four of
 * the five steps in another (at 0.2, 0.3, 1.1, 1.4, 1.7 and 2.4 s), where threadHeld's rule for a thread runnable at
 * two readings was proven by nothing: its kill survived the censuses of 2026-12-26 at 499da97 and 0b17813. Beside
 * eight it ran once in the 6 s of one run and at no time in ten others of 3 to 6 s, the machine at load 43 to 67
 * (~/.cache/starter/sibling-starve-evidence/, 2026-12-26).
 */
const SIBLING_RIVALS = 8

/**
 * The CPU a starved sibling is held to (siblingJudged): the last this process may run on, off its status's
 * Cpus_allowed_list (proc(5): ranges and single CPUs, comma-separated).
 */
const lastAllowedCpu = (): string =>
	pipe(
		Str.split("\n")(unwatched.readFileSync("/proc/self/status", "utf8")),
		Arr.findFirst(Str.startsWith("Cpus_allowed_list:")),
		Option.getOrElse(() => "Cpus_allowed_list:\t0"),
		Str.split(":"),
		Arr.lastNonEmpty,
		Str.trim,
		Str.split(","),
		Arr.lastNonEmpty,
		Str.split("-"),
		Arr.lastNonEmpty
	)

/**
 * A child whose main thread waits in Atomics.wait on its worker thread (SIBLING_PROGRAM), as the pool watches a worker
 * (live.ts processWorkNow), judged under a stall window of SIBLING_WINDOW by one judge that keeps its window, at
 * SIBLING_READINGS readings SIBLING_READ_EVERY apart, as a pool's watch reads a worker again within its window
 * (live.ts overrun): the first verdict's kind, `working` where every reading found it within its bound. A `starved`
 * sibling is held to one CPU with SIBLING_RIVALS busy processes of this one's, none of the child's tree, at SCHED_IDLE
 * (sched(7): a thread may lower its own policy to it unprivileged, and its owner may set its affinity), so it always
 * wants a CPU and is given next to none: its CPU short of progress, its wait to run read only as it next runs
 * (runner/work.ts threadHeld). The work may begin before the sibling has woken, its first reading then of a thread
 * asleep: that step alone is read by the wait Linux counted, half a window at most.
 */
export const siblingJudged = (sibling: Sibling): Effect.Effect<string> =>
	Effect.scoped(
		Effect.gen(function* () {
			const started = (command: string, args: ReadonlyArray<string>) =>
				Effect.acquireRelease(
					Effect.sync(() =>
						unwatched.spawn(command, [...args], { stdio: ["pipe", "pipe", "ignore"] })
					),
					(child) =>
						Effect.sync(() => {
							child.kill("SIGKILL")
						})
				)
			const child = yield* started(process.execPath, ["-e", SIBLING_PROGRAM, sibling])
			const thread = yield* Effect.callback<string>((resume) => {
				let said = ""
				child.stdout.on("data", (chunk: Buffer) => {
					said += chunk.toString("utf8")
					if (Str.includes("\n")(said)) {
						resume(Effect.succeed(Str.trim(said)))
					}
				})
			})
			if (sibling === "starved") {
				const cpu = lastAllowedCpu()
				const run = process.getBuiltinModule("node:child_process").execFileSync
				run("taskset", ["-p", "-c", cpu, thread], { stdio: "ignore" })
				run("chrt", ["--idle", "-p", "0", thread], { stdio: "ignore" })
				for (let rival = 0; rival < SIBLING_RIVALS; rival += 1) {
					yield* started("taskset", ["-c", cpu, process.execPath, "-e", "for (;;) {}"])
				}
			}
			child.stdin.write("go\n")
			const work = yield* processWorkNow(Option.fromUndefinedOr(child.pid), toldLedger())
			const judge = judgeOf(work, deadlineBound(SIBLING_WINDOW))
			const judgedOver = (readings: number): Effect.Effect<string> =>
				liveSleep(Duration.millis(SIBLING_READ_EVERY)).pipe(
					Effect.andThen(liveNow),
					Effect.flatMap((now) =>
						Option.match(judge(now), {
							onNone: () => (readings > 1 ? judgedOver(readings - 1) : Effect.succeed("working")),
							onSome: (verdict) => Effect.succeed<string>(verdict.kind)
						})
					)
				)
			return yield* judgedOver(SIBLING_READINGS)
		})
	)

/** How many bytes the storing child writes and syncs: a quarter of a mebibyte or a whole one. */
export const storedSizes: Gen<number> = map(int(0, 1), (step) => (1 << 18) << (2 * step))

/**
 * A directory of its own on storage, removed as the enclosing scope closes: under the account's cache
 * (`$XDG_CACHE_HOME`, else ~/.cache), never the system's temporary directory, which is a tmpfs on Ubuntu 26.04
 * (cassowary's /tmp, where the scratch resource makes its directories): what a child writes and syncs there reaches no
 * storage, and /proc/<pid>/io counts none of it, so a child's writes read as none of a child that did its part
 * (aChildsWritesAndWaitsAreRead).
 */
export const storageDirectory = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const home = yield* Effect.orDie(Config.String("HOME"))
	const cache = yield* Config.String("XDG_CACHE_HOME").pipe(
		Config.withDefault(`${home}/.cache`),
		Effect.orDie
	)
	const parent = `${cache}/toolchain-test`
	yield* Effect.orDie(fs.makeDirectory(parent, { recursive: true }))
	return yield* Effect.orDie(fs.makeTempDirectoryScoped({ directory: parent, prefix: "stored-" }))
})

/**
 * What a guard of this process's work read of a child that stored its bytes, while it lived: the bytes its tree wrote to
 * storage (Effort written); the threads whose waits to run it keeps under the child's key (Effort held), by their ids,
 * and whether each is a count of milliseconds; and the child's threads as /proc lists them just after.
 */
type ChildCounted = Readonly<{
	written: number
	read: ReadonlyArray<string>
	waits: boolean
	threads: ReadonlyArray<string>
}>

/**
 * Starts a child that stores `bytes` in a file under `directory` and syncs them, and once it says so, while it is alive,
 * reads it as this process's guard reads a child of its work (ownWork); then ends it.
 */
export const childCounted = (directory: string, bytes: number): Effect.Effect<ChildCounted> =>
	Effect.flatMap(ownWorkNow, (work) =>
		Effect.callback<ChildCounted>((resume) => {
			const child = process
				.getBuiltinModule("node:child_process")
				.spawn(
					process.execPath,
					["-e", STORING_PROGRAM, `${directory}/stored.bin`, String(bytes)],
					{
						stdio: ["pipe", "pipe", "ignore"]
					}
				)
			let said = ""
			child.stdout.on("data", (chunk: Buffer) => {
				said += chunk.toString("utf8")
				if (!Str.includes("\n")(said)) {
					return
				}
				const effort = work.effort()
				const threads = unwatched.readdirSync(`/proc/${String(child.pid)}/task`)
				child.stdin.end()
				const held = Arr.filter(Arr.fromIterable(effort.held.threads), ([source]) =>
					Str.startsWith(`${String(child.pid)}@`)(source)
				)
				resume(
					Effect.succeed({
						written: effort.written,
						read: Arr.sort(
							Arr.map(held, ([source]) => Arr.lastNonEmpty(Str.split("/")(source))),
							Order.String
						),
						waits: Arr.every(held, ([, sign]) => Number.isFinite(sign.queued) && sign.queued >= 0),
						threads: Arr.sort(threads, Order.String)
					})
				)
			})
			return Effect.sync(() => {
				child.kill("SIGKILL")
			})
		})
	)

/**
 * A piece of work its caller judges outside a run's cases (live.ts withinBound) under a bound of its shape's deadline,
 * in CPU and as its stall window: a runaway (runawayWork) and a deadlocked wait (deadlockedWork), each of whose
 * deadlines the guard's own properties use; or work that spends a fifth of a runaway's least deadline and ends.
 */
type Outside =
	| Readonly<{ kind: "runaway"; runaway: Runaway }>
	| Readonly<{ kind: "deadlock"; deadlock: Deadlock }>
	| Readonly<{ kind: "ends"; burn: number; deadline: number }>

/** The work burned by the outside shape that ends: a fifth of the least runaway deadline. */
const ENDING_BURN_MILLIS = 200

export const outsides: Gen<Outside> = map(int(0, 4), (at): Outside => {
	if (at < 2) {
		return { kind: "runaway", runaway: { deadline: 1000 + 500 * at, deadlines: 4 } }
	}
	if (at < 4) {
		return { kind: "deadlock", deadlock: { deadline: 150 + 150 * (at - 2), deadlines: 6 } }
	}
	return { kind: "ends", burn: ENDING_BURN_MILLIS, deadline: 1000 }
})

/** The work of an outside shape and the deadline it is bounded by. */
export const outsideWork = (
	shape: Outside
): Readonly<{ work: Effect.Effect<void>; deadline: number }> => {
	switch (shape.kind) {
		case "runaway":
			return { work: runawayWork(shape.runaway), deadline: shape.runaway.deadline }
		case "deadlock":
			return { work: deadlockedWork(shape.deadlock), deadline: shape.deadlock.deadline }
		case "ends":
			return { work: burn(shape.burn), deadline: shape.deadline }
	}
}

/** The step an outside shape's work runs in, which a guard that ends it names (live.ts withinBound). */
export const OUTSIDE_STEP = "outside step"

/** One step of a process's declared waits: a wait opened on its name, or the earliest open one closed. */
type WaitStep = Readonly<{ kind: "open"; on: string }> | Readonly<{ kind: "close" }>

/** The steps the holding property takes: one to three, each opening a wait on `a` or `b`, or closing the earliest open. */
export const waitSteps = finite((source): ReadonlyArray<WaitStep> =>
	source.draw(
		array(
			element([{ kind: "open", on: "a" }, { kind: "open", on: "b" }, { kind: "close" }] as const),
			{ min: 1, max: 3 }
		)
	)
)

/**
 * What a work's reading names as the waits holding it once `steps` were taken, by the specification: the waits open
 * then, in the order they opened, or where none is open, the last that closed, `first` when no step closed one.
 */
export const holdingOf = (first: string, steps: ReadonlyArray<WaitStep>): ReadonlyArray<string> => {
	const start: readonly [ReadonlyArray<string>, string] = [[], first]
	const [open, last] = Arr.reduce(
		steps,
		start,
		([opened, closed], step): readonly [ReadonlyArray<string>, string] => {
			switch (step.kind) {
				case "open":
					return [Arr.append(opened, step.on), closed]
				case "close":
					return Option.match(Arr.head(opened), {
						onNone: () => [opened, closed],
						onSome: (earliest) => [Arr.drop(opened, 1), earliest]
					})
			}
		}
	)
	return Arr.isReadonlyArrayNonEmpty(open) ? open : [last]
}

/**
 * A poll of declared waits named `on`, each a twentieth of a second on the live clock, one after another for good: the
 * subject a live guard of a case judges as held by its waits (resources.test.ts pollLoopIsHung).
 */
export const pollOfWaits = (on: string) =>
	Duration.millis(50).pipe(liveSleep, waitingOn(on), Effect.forever)

/**
 * How many of the longest deadline its inner guard is drawn a poll's case is given as its own (pollDeadline).
 *
 * @limitKind derived
 * @owner the waited leg's meta-test (resources.test.ts pollLoopIsHung)
 * @unit times the inner guard's longest deadline
 * @scope one pollLoopIsHung case
 * @derivation the package's own margin over a measured run, so one machine's load delays the inner guard's verdict no
 *   further past its bound than it delays the run
 * @from test.config.ts testingRunBudget
 */
const pollHeadroom = 2

/**
 * A pollLoopIsHung case's deadline, in milliseconds, cited in place of the runner's minute (runner/limits.ts
 * caseDeadlineMillis): the longest deadline its inner guard is drawn (deadlocks), twice (pollHeadroom). The case
 * holds a poll of declared waits until its inner guard judges it by them, at waitedWindows of the drawn deadline
 * (runner/work.ts boundOver: 9 s at 300 ms), and its own guard and its pool's watch bound the same waits at
 * waitedWindows of its own deadline. Under the runner's minute that is 30 minutes, which is what a kill that stops the
 * judging of waits held its trial, the mutated worker's own guard judging nothing and the parent's watch alone ending
 * it; at twice the inner guard's longest deadline it is 18 s, and the case's own guard still reads its waits 9 s
 * after the inner one has judged them.
 *
 * @limitKind derived
 * @owner the waited leg's meta-test (resources.test.ts pollLoopIsHung)
 * @unit milliseconds of CPU, and of wall time outside declared waits, per case
 * @scope each pollLoopIsHung case
 * @derivation the longest deadline deadlocks draws × pollHeadroom
 * @from {@link deadlockDeadlineAt}, {@link LAST_DEADLOCK_STEP}, {@link pollHeadroom}
 */
export const pollDeadline = deadlockDeadlineAt(LAST_DEADLOCK_STEP) * pollHeadroom

/** A case's hold of what it took, `millis` on the live clock: a sibling's concurrency, the subject a guard reads. */
export const heldFor = (millis: number) => liveSleep(Duration.millis(millis))

/**
 * The stall window a worker's helper's case is judged under by its pool's watch (ms): a second, so the worker's idle
 * process, at most 0.012 % of a CPU (runner/limits.ts stalledShareOfCpu's evidence), spends about a tenth of the
 * millisecond that shows progress in one.
 */
const HELPER_STALL_MILLIS = 1000

/**
 * The CPU (ms) a worker's helper burns for its case: two and a half or four stall windows, longer than a window, so a
 * watch that reads none of the helper's work judges the worker stalled before the helper answers.
 */
export const helperBurns: Gen<number> = element([
	2.5 * HELPER_STALL_MILLIS,
	4 * HELPER_STALL_MILLIS
])

/**
 * What a watch of a worker that waited on its helper came to: whether the helper answered before the watch judged the
 * worker (`answered`), or the watch judged it stalled first (`hung`), and the CPU (ms) the watch counted against its
 * budget meanwhile.
 */
type HelperSeen = Readonly<{ verdict: "answered" | "hung"; spent: number }>

/**
 * A helper's program: it says it is ready, then burns `burnMillis` ms of its own CPU once a line comes on its stdin, and
 * says it is done: a stage's server, working for a case that blocks on it.
 */
const helperProgram = (burnMillis: number): string =>
	`const cpu = () => process.cpuUsage().user / 1000
process.stdin.once("data", () => {
	const until = cpu() + ${String(burnMillis)}
	while (cpu() < until) {}
	process.stdout.write("done\\n")
})
process.stdout.write("ready\\n")`

/**
 * The program of a worker whose pool watches it (processWork): it starts its helper, says it is ready once the helper
 * is, and on a line of its own stdin asks the helper and says it is done once the helper answers, spending nothing of
 * its own meanwhile.
 */
const watchedProgram = (burnMillis: number): string =>
	`const { spawn } = await import("node:child_process")
const helper = spawn(process.execPath, ["-e", ${literal(helperProgram(burnMillis))}], { stdio: ["pipe", "pipe", "ignore"] })
helper.stdout.once("data", () => {
	process.stdout.write("ready\\n")
	process.stdin.once("data", () => {
		helper.stdout.once("data", () => process.stdout.write("done\\n"))
		helper.stdin.write("go\\n")
	})
})`

/** A child's stdout as waits on its lines: each answers once the line `word` has come, or at once if it has. */
const linesOf = (stream: NodeJS.ReadableStream) => {
	let said = ""
	const waiting: Array<Readonly<{ word: string; resume: () => void }>> = []
	stream.on("data", (chunk: Buffer) => {
		said += chunk.toString("utf8")
		for (const each of Arr.filter(waiting, (one) => Str.includes(`${one.word}\n`)(said))) {
			each.resume()
		}
	})
	return (word: string): Effect.Effect<void> =>
		Effect.callback<void>((resume) => {
			if (Str.includes(`${word}\n`)(said)) {
				resume(Effect.void)
				return
			}
			waiting.push({ word, resume: () => resume(Effect.void) })
		})
}

/**
 * What a pool's watch of a worker came to while the worker's case blocked on the helper its need left running and the
 * helper burned `burnMillis` ms of CPU (HelperSeen): this process watching a worker (watchedProgram) that started the
 * helper before the watch began (live.ts processWorkNow). The worker ends at the scope's end, and its helper with its
 * stdin.
 */
export const helperSeen = (burnMillis: number): Effect.Effect<HelperSeen> =>
	Effect.scoped(
		Effect.gen(function* () {
			const { spawn } = process.getBuiltinModule("node:child_process")
			const child = yield* Effect.acquireRelease(
				Effect.sync(() =>
					spawn(process.execPath, ["--input-type=module", "-e", watchedProgram(burnMillis)], {
						stdio: ["pipe", "pipe", "ignore"]
					})
				),
				(started) =>
					Effect.sync(() => {
						started.kill("SIGKILL")
					})
			)
			const line = linesOf(child.stdout)
			yield* line("ready")
			const work = yield* processWorkNow(Option.fromUndefinedOr(child.pid), toldLedger())
			child.stdin.write("go\n")
			const verdict = yield* line("done").pipe(
				Effect.as("answered" as const),
				Effect.raceFirst(
					Effect.as(overrun(work, boundOver(60000, HELPER_STALL_MILLIS)), "hung" as const)
				)
			)
			return { verdict, spent: work.effort().cpu - work.began.cpu }
		})
	)

/**
 * The share of the CPU a guard's readings take of its main thread by which the work it reads may grow beyond what the
 * same idle work grows by over the same wall time unread (work.test.ts aGuardsReadingsAreNoneOfItsWork): the
 * process's own background (its runtime's timers, its watchdog's CPU since its last stamp) grows with the wall time,
 * not with the readings, so the unread span cancels it, and what is left is the readings' own CPU counted as the
 * work's: none where every walk is observed, all of a walk's cost where one is counted again. The midpoint of none and
 * the cheaper walk's measured share.
 *
 * @limitKind derived
 * @owner the testing library's guard (runner/work.ts standingOf's reading)
 * @unit a fraction of the main thread's CPU in a guard's readings
 * @scope each case of aGuardsReadingsAreNoneOfItsWork, an idle case's tree of IDLE_CHILDREN children
 * @from lane TEARDOWN's runs of the property alone with no unread span (~/.cache/toolchain/TEARDOWN-scratch/dbg/
 *   share-t.log, 2026-11-30, cassowary at load 400 to 530): every walk observed, 2.9% of the readings' CPU, all of it
 *   the background the unread span now cancels; the tree's walk for its backends counted again, 13.6%; the refresh's
 *   walk of its backends and helpers counted again, 23.3%. The cheaper walk is 13.6% less 2.9%, 10.7% of a reading
 * @derivation the midpoint of none and 10.7%, a twentieth
 */
export const READING_SHARE = 1 / 20

/**
 * A reading's CPU of the work's judged process, all it ran less its runtime's threads', as standingOf reads it (Effort
 * moving, JUDGED; effortOf).
 */
const judgedOwn = (at: Reading): number => at.moving.get(JUDGED)?.ran ?? 0

/**
 * An idle work's readings against its unread growth: `readings` refreshes and readings of `work` back to back, the CPU
 * they took of this process's main thread, and what the work's own process grew by beyond what it grows by over the
 * same wall time again with no reading (its CPU less its runtime's, as standingOf reads the judged process, Effort
 * moving), so whatever grows with the wall time alone cancels, and its children, which a reading walks but whose own
 * work (their start, after the work began) no reading makes, are none of it.
 */
export const readingsBeyondIdle = (work: TreeWork, readings: number) =>
	Effect.gen(function* () {
		const grown = (from: Reading, to: Reading) => judgedOwn(to) - judgedOwn(from)
		const before = readingOf(work, work.effort(), work.began.wall)
		const timed = yield* stopwatch
		const thread = process.threadCpuUsage()
		for (let at = 0; at < readings; at += 1) {
			yield* work.refresh
			readingOf(work, work.effort(), work.began.wall)
		}
		const spent = process.threadCpuUsage(thread)
		const read = readingOf(work, work.effort(), work.began.wall)
		const took = yield* timed.elapsed
		yield* liveSleep(Duration.millis(took))
		const unread = readingOf(work, work.effort(), work.began.wall)
		return {
			reading: (spent.user + spent.system) / 1000,
			beyond: grown(before, read) - grown(read, unread)
		}
	})

/**
 * An idle work's beginnings against its unread growth: `count` works of this process made back to back where `work`
 * began, as a guard makes the work it judges (runner/work.ts ownWork, live.ts ownWorkNow and workSince), the CPU they
 * took of this process's main thread, and what `work`'s own process grew by beyond what it grows by over the same wall
 * time again with none made (readingsBeyondIdle's measure).
 */
const beginningsBeyondIdle = (work: TreeWork, count: number) =>
	Effect.gen(function* () {
		const grown = (from: Reading, to: Reading) => judgedOwn(to) - judgedOwn(from)
		const begun = yield* begunNow
		const before = readingOf(work, work.effort(), work.began.wall)
		const timed = yield* stopwatch
		const thread = process.threadCpuUsage()
		for (let at = 0; at < count; at += 1) {
			ownWork(begun.wall, begun.cpu, begun.wall, begun.mark)
		}
		const spent = process.threadCpuUsage(thread)
		const read = readingOf(work, work.effort(), work.began.wall)
		const took = yield* timed.elapsed
		yield* liveSleep(Duration.millis(took))
		const unread = readingOf(work, work.effort(), work.began.wall)
		return {
			reading: (spent.user + spent.system) / 1000,
			beyond: grown(before, read) - grown(read, unread)
		}
	})

/** What a guard does again and again to the work it judges in a program no watchdog runs in (unwatchedReadingsOf). */
const UNWATCHED_READS = ["refreshes and readings", "beginnings of works"] as const

/** What a guard does again and again to the work it judges (UNWATCHED_READS). */
type UnwatchedReads = (typeof UNWATCHED_READS)[number]

/** Every UnwatchedReads, one case each. */
export const unwatchedReads: Gen<UnwatchedReads> = (source) => source.draw(element(UNWATCHED_READS))

/**
 * How many times a program no watchdog runs in does `reads` (unwatchedReadingsOf): a refresh and a reading of its idle
 * work walk its idle tree and its backends, tens of milliseconds of CPU each under load, where a work's making reads a
 * few of its own files, a tenth of a millisecond, so each is done often enough to spend some hundreds of milliseconds.
 */
const unwatchedTimesOf = (reads: UnwatchedReads): number =>
	reads === "beginnings of works" ? 1000 : 100

/**
 * What a program no watchdog runs in saw of its guard's `reads` (unwatchedReadingsOf), as it prints it, as JSON: whether
 * a watchdog ran in it as it ended, the CPU its main thread spent on them, and its work's growth beyond its unread
 * growth (readingsBeyondIdle, beginningsBeyondIdle).
 */
const UnwatchedSeenJson = Schema.fromJsonString(
	Schema.Struct({ watched: Schema.Boolean, reading: Schema.Finite, beyond: Schema.Finite })
)

/** This module, the program a guard's unwatched readings run in, from the package's directory in the checkout. */
const readingsProgramIn = (checkout: CheckoutDir): string =>
	`${checkout}/src/runner/work.fixtures.ts`

/**
 * What a guard's `reads` came to in a program of its own that starts no watchdog (this module, run from `checkout`,
 * Checkout.dir, so a mutant of runner/work.ts reaches it on disk): an idle work of the program's, begun before a tree of
 * IDLE_CHILDREN idle children it walks, refreshed and read, or made again where it began, as many times as unwatchedTimesOf says (the
 * program's main), its seeing printed and read back here (UnwatchedSeenJson). The program is started by Node's spawn as
 * it was before the worker's guard wrapped it (runner/observe.ts unwatched), as blocking.fixtures.ts programRun's is.
 */
export const unwatchedReadingsOf = (checkout: CheckoutDir, reads: UnwatchedReads) =>
	Effect.gen(function* () {
		const printed = yield* Effect.callback<string>((resume) => {
			const child = unwatched.spawn(
				process.execPath,
				[...HARDENED_FLAGS, readingsProgramIn(checkout), reads],
				{ stdio: ["ignore", "pipe", "inherit"] }
			)
			let stdout = ""
			child.stdout.setEncoding("utf8")
			child.stdout.on("data", (chunk: string) => {
				stdout += chunk
			})
			child.once("error", (cause) => {
				resume(Effect.die(cause))
			})
			child.once("close", () => {
				resume(Effect.succeed(stdout))
			})
			return Effect.sync(() => {
				child.kill("SIGKILL")
			})
		})
		return yield* Effect.orDie(Schema.decodeEffect(UnwatchedSeenJson)(printed))
	})

/** A program's guard's `reads` of its idle work (unwatchedReadingsOf, unwatchedTimesOf), as it prints them. */
const unwatchedSeen = (reads: UnwatchedReads): Effect.Effect<void> =>
	Effect.gen(function* () {
		const work = yield* ownWorkNow
		const tree = yield* idleTreeOf(IDLE_CHILDREN)
		const seen =
			reads === "beginnings of works"
				? yield* beginningsBeyondIdle(work, unwatchedTimesOf(reads))
				: yield* readingsBeyondIdle(work, unwatchedTimesOf(reads))
		yield* tree.end
		const printed = yield* Effect.orDie(
			Schema.encodeEffect(UnwatchedSeenJson)({
				watched: globalThis.bjornpagenTestingWatchdog !== undefined,
				...seen
			})
		)
		process.stdout.write(`${printed}\n`)
	})

/** How many idle children an idle case's tree holds while its guard reads it, so each reading walks a tree of them. */
export const IDLE_CHILDREN = 40

/** Once this process has waited for `child` (its exit), at once for a child it waited for already. */
const waitedFor = (child: ReturnType<typeof unwatched.spawn>): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		child.once("exit", () => resume(Effect.void))
		if (child.exitCode !== null || child.signalCode !== null) {
			resume(Effect.void)
		}
	})

/**
 * `count` children of this process that wait on their input and spend nothing (`cat`, its input a pipe this process
 * holds), started now, so a guard begun before them walks each at every reading; and their end, which kills each and
 * waits until this process has reaped it, so what they spent is this process's reaped CPU (Effort moving, JUDGED)
 * before their end returns, where a child reaped later was counted in the next case's readings: the 240 ms of forty
 * children reaped inside case 1's readings were all but 62 ms of its 302 ms (lane TEARDOWN's replay, 2026-11-30).
 */
export const idleTreeOf = (count: number): Effect.Effect<Readonly<{ end: Effect.Effect<void> }>> =>
	Effect.sync(() => {
		const children = Array.from({ length: count }, () =>
			unwatched.spawn("cat", [], { stdio: ["pipe", "ignore", "ignore"] })
		)
		return {
			end: Effect.forEach(
				children,
				(child) =>
					Effect.andThen(
						Effect.sync(() => child.kill("SIGKILL")),
						waitedFor(child)
					),
				{ discard: true }
			)
		}
	})

/**
 * A tree of forty idle event loops as a guard judges it (manyLoopsJudged), beside them one busy child, or a short-lived
 * process that ends in the window, or nothing more.
 */
type ManyLoops =
	| "forty idle loops"
	| "forty idle loops and a busy child"
	| "forty idle loops and a child that ends"

/** Every tree of manyLoops, one case each. */
export const manyLoops: Gen<ManyLoops> = (source) =>
	source.draw(
		element([
			"forty idle loops",
			"forty idle loops and a busy child",
			"forty idle loops and a child that ends"
		] as const)
	)

/** How many idle event loops a judged tree holds, as metis's deadlocked next build held 34 workers. */
const LOOPS = 40

/** How many of an idle loop's once-a-second ticks pass between the tree's two readings, past its stall window. */
const TICKS = 8

/** The stall window the tree is judged under, in milliseconds: a fourth of the ticks between its readings. */
const LOOP_WINDOW = 2000

/** The CPU the tree may spend, in milliseconds: an hour, so its busy child is judged by its window, never its budget. */
const LOOP_BUDGET = 3_600_000

/**
 * The CPU each loop spends at each tick, in milliseconds, on a busy wait: an eighth of a window's progress over its
 * TICKS ticks, so each loop moves under progress between the readings, its wake-ups' own work beside it (a burn of half
 * of progress measured 12.0 to 12.6 ms a loop over 8 s, past progress, at b9a93298), and the LOOPS of them far past it
 * summed. Idle loops that
 * only woke moved their sum under progress at GATE5's load (its kill census at f1e6c800: the summed window's kill
 * survived, every witness passing), so the witness never reached the sum it is to refuse.
 */
const LOOP_BURN = progressOver(LOOP_WINDOW) / (8 * TICKS)

/**
 * The program of the tree's parent: once told `go`, it starts LOOPS idle Node event loops, each ticking once a second,
 * saying `up` at its first tick and `woke` TICKS ticks later, and, as its argument says, a busy child spinning, or a
 * shell that ends when its input does, or nothing more; it says `ready` once every loop is up, ends the shell when told
 * `end`, and says `done` once every loop woke.
 */
const loopsParent = `const { spawn } = require("node:child_process")
const mode = process.argv[1]
const loop = "let n = 0; setInterval(() => { n += 1; const until = performance.now() + ${String(LOOP_BURN)}; while (performance.now() < until) {} if (n === 1) process.stdout.write(\\"up\\\\n\\"); if (n === ${String(1 + TICKS)}) process.stdout.write(\\"woke\\\\n\\") }, 1000)"
let up = 0
let woke = 0
let shell
process.stdin.setEncoding("utf8")
process.stdin.on("data", (said) => {
	if (said.includes("go")) {
		for (let at = 0; at < ${String(LOOPS)}; at += 1) {
			const child = spawn(process.execPath, ["-e", loop], { stdio: ["ignore", "pipe", "ignore"] })
			child.stdout.setEncoding("utf8")
			child.stdout.on("data", (line) => {
				up += (line.match(/up/g) ?? []).length
				woke += (line.match(/woke/g) ?? []).length
				if (line.includes("up") && up === ${String(LOOPS)}) process.stdout.write("ready\\n")
				if (line.includes("woke") && woke === ${String(LOOPS)}) process.stdout.write("done\\n")
			})
		}
		if (mode === "busy") spawn(process.execPath, ["-e", "for (;;) {}"], { stdio: "ignore" })
		if (mode === "ends") shell = spawn("/bin/sh", ["-c", "read -r _"], { stdio: ["pipe", "ignore", "ignore"] })
	}
	if (said.includes("end") && shell !== undefined) shell.stdin.end()
})`

/** The live clock's time, whatever clock the caller runs under, as the guards read it (live.ts liveMillis). */
const liveNow = Clock.currentTimeMillis.pipe(
	Effect.provideService(Clock.Clock, Clock.Clock.defaultValue())
)

/**
 * How standingOf judges a tree of manyLoops between a reading once its forty loops are up and one once each ticked
 * TICKS times more: the tree's parent (loopsParent) started in a process group of its own, its work begun in this
 * process (live.ts processWorkNow), so the judge read is this process's own runner/work.ts, a kill's mutant among it,
 * where a judge run in a program of its own imported the file as it stands on disk and no kill of the judge reached it
 * (GATE5's kill census at f1e6c800, and lane TOOLCHAIN2's at b9a93298: the summed window and the ended child survived,
 * every witness passing); `stalled` or `working`, and what the judge measured of the window (its wall time, its
 * processes' waits to run and writes, the three busiest moves, their sum, the processes started and ended).
 */
export const manyLoopsJudged = (
	loops: ManyLoops
): Effect.Effect<Readonly<{ standing: string; measured: string }>> =>
	Effect.scoped(
		Effect.gen(function* () {
			const mode =
				loops === "forty idle loops and a busy child"
					? "busy"
					: loops === "forty idle loops and a child that ends"
						? "ends"
						: "idle"
			const parent = yield* Effect.acquireRelease(
				Effect.sync(() =>
					unwatched.spawn(process.execPath, ["-e", loopsParent, mode], {
						stdio: ["pipe", "pipe", "ignore"],
						detached: true
					})
				),
				(child) =>
					Effect.sync(() => {
						Option.map(Option.fromUndefinedOr(child.pid), (pid) => process.kill(-pid, "SIGKILL"))
					})
			)
			let said = ""
			const heard = (line: string) =>
				Effect.callback<void>((resume) => {
					const listen = (chunk: Buffer): void => {
						said += chunk.toString("utf8")
						if (Str.includes(line)(said)) {
							parent.stdout.off("data", listen)
							resume(Effect.void)
						}
					}
					parent.stdout.on("data", listen)
					listen(Buffer.alloc(0))
					return Effect.sync(() => {
						parent.stdout.off("data", listen)
					})
				})
			const work = yield* processWorkNow(Option.fromUndefinedOr(parent.pid), toldLedger())
			parent.stdin.write("go\n")
			yield* heard("ready\n")
			const readyAt = yield* liveNow
			const first = readingOf(work, work.effort(), readyAt)
			parent.stdin.write("end\n")
			yield* heard("done\n")
			const doneAt = yield* liveNow
			const now = readingOf(work, work.effort(), doneAt)
			const standing = standingOf({
				began: first,
				window: freshWindow(first),
				now,
				bound: boundOver(LOOP_BUDGET, LOOP_WINDOW)
			})
			const since = (count: (moving: Moving) => number) =>
				Arr.map(
					Arr.fromIterable(now.moving),
					([key, moving]) => count(moving) - count(first.moving.get(key) ?? still)
				)
			const moves = Arr.sort(
				since((moving) => moving.ran),
				Order.flip(Order.Number)
			)
			const held = Arr.reduce(Arr.fromIterable(now.held.threads), 0, (most, [thread, sign]) =>
				Math.max(most, sign.queued - (first.held.threads.get(thread)?.queued ?? 0))
			)
			const started = Arr.filter(Arr.fromIterable(now.members), (key) => !first.members.has(key))
			const ended = Arr.filter(Arr.fromIterable(first.members), (key) => !now.members.has(key))
			return {
				standing: standing.kind,
				measured: `wall ${String(now.wall - first.wall)} ms, its longest sign of being held ${held.toFixed(1)} ms, written ${String(now.written - first.written)} bytes, busiest ${Arr.join(
					Arr.map(Arr.take(moves, 3), (move) => move.toFixed(1)),
					" "
				)} ms, summed ${Num.sumAll(moves).toFixed(1)} ms, ${String(started.length)} started, ${String(ended.length)} ended, ${String(now.members.size)} members`
			}
		})
	)

/** Where the busy child whose CPU two works read starts: before the later work began, or after (reapedAcross). */
type ChildStart = "before the later work began" | "after the later work began"

/** Every ChildStart, one case each. */
export const childStarts: Gen<ChildStart> = (source) =>
	source.draw(element(["before the later work began", "after the later work began"] as const))

/** A shell that works a loop of its own CPU, some hundreds of milliseconds, and ends. */
const BUSY_CHILD = "i=0; while [ $i -lt 300000 ]; do i=$((i+1)); done"

/** The CPU (ms) this process's stat states its waited-for children spent, in ticks; none without /proc. */
const reapedStated = (): number => {
	const stat = unwatched.readFileSync("/proc/self/stat", "utf8")
	const closing = Option.getOrElse(Str.lastIndexOf(")")(stat), () => 0)
	const fields = Str.split(" ")(Str.slice(closing + 2)(stat))
	return (Number(fields[13] ?? 0) + Number(fields[14] ?? 0)) * TICK_MILLIS
}

/**
 * Two works of this process, the later begun after the earlier, and a busy child started before the later began or
 * after it, waited for while both read: by how much the earlier grew beyond the later over the span from the child's
 * start to its wait (each its judged process's CPU less its runtime's, Effort moving JUDGED), and what this process's
 * stat states its waited-for children spent over that span. Every CPU the two grow by but the child's is the same
 * process's, read by both.
 */
export const reapedAcross = (start: ChildStart) =>
	Effect.gen(function* () {
		const busy = () => unwatched.spawn("sh", ["-c", BUSY_CHILD], { stdio: "ignore" })
		const earlier = yield* ownWorkNow
		const first = start === "before the later work began" ? Option.some(busy()) : Option.none()
		const later = yield* ownWorkNow
		const child = Option.getOrElse(first, busy)
		const from = [
			readingOf(earlier, earlier.effort(), earlier.began.wall),
			readingOf(later, later.effort(), later.began.wall)
		] as const
		const reapedFrom = reapedStated()
		yield* waitedFor(child)
		const to = [
			readingOf(earlier, earlier.effort(), earlier.began.wall),
			readingOf(later, later.effort(), later.began.wall)
		] as const
		return {
			beyond: judgedOwn(to[0]) - judgedOwn(from[0]) - (judgedOwn(to[1]) - judgedOwn(from[1])),
			reaped: reapedStated() - reapedFrom
		}
	})

if (import.meta.main) {
	await Option.match(
		Arr.findFirst(UNWATCHED_READS, (reads) => reads === process.argv[2]),
		{
			onNone: () =>
				Effect.runPromise(
					Effect.sync(() => {
						process.stderr.write(
							`usage: node work.fixtures.ts <${Arr.join(UNWATCHED_READS, "|")}>\n`
						)
						process.exitCode = 2
					})
				),
			onSome: (reads) => Effect.runPromise(unwatchedSeen(reads))
		}
	)
}

/** How many times a cgroup's pressure files are asked for and read, one after another: 1, 4 or 16. */
export const pressureReads: Gen<number> = map(int(0, 2), (step) => 1 << (2 * step))

/** The name of a kept pressure file's key (runner/work.ts Pressure: `<file> <cgroup>`), its first word. */
const pressureFileOf = (key: string): string =>
	Option.getOrElse(Arr.head(Str.split(" ")(key)), () => key)

/**
 * The `some` total of a pressure file read by its path, in milliseconds (Documentation/accounting/psi.rst: `some
 * avg10=… avg60=… avg300=… total=<µs>`), as no kept descriptor reads it; none where it states none.
 */
const someTotalByPath = (file: string): Option.Option<number> =>
	Arr.findFirst(
		Str.split("\n")(unwatched.readFileSync(file, "utf8")),
		Str.startsWith("some ")
	).pipe(
		Option.flatMap((line) => Arr.findFirst(Str.split(" ")(line), Str.startsWith("total="))),
		Option.map((field) => Number(Str.slice("total=".length)(field)) / 1000)
	)

/**
 * One ask for this process's cgroup's pressure files and one reading of them (runner/work.ts pressureFilesOf,
 * pressureOf): whether the ask answered the very files first asked for, and whether each file's reading lay between a
 * read of it by its path just before and one just after.
 */
type PressureReading = Readonly<{ same: boolean; current: boolean }>

/**
 * This process's cgroup's pressure files, by name, as first asked for, and `reads` asks and readings of them after,
 * one after another (PressureReading).
 */
export const pressureReadingsOf = (
	reads: number
): Readonly<{ files: ReadonlyArray<string>; readings: ReadonlyArray<PressureReading> }> => {
	const cgroup = Option.getOrThrow(cgroupOf("self"))
	const first = pressureFilesOf(cgroup)
	const byPath = (): ReadonlyMap<string, Option.Option<number>> =>
		new Map(
			Arr.map(first, ([key]) => [key, someTotalByPath(`${cgroup}/${pressureFileOf(key)}`)] as const)
		)
	const readings = Array.from({ length: reads }, (): PressureReading => {
		const asked = pressureFilesOf(cgroup)
		const before = byPath()
		const read = new Map(pressureOf(asked))
		const after = byPath()
		return {
			same: asked === first,
			current: Arr.every(first, ([key]) =>
				Option.all({
					total: Option.fromUndefinedOr(read.get(key)),
					minimum: Option.flatten(Option.fromUndefinedOr(before.get(key))),
					maximum: Option.flatten(Option.fromUndefinedOr(after.get(key)))
				}).pipe(Option.exists(({ total, ...bounds }) => Num.between(total, bounds)))
			)
		}
	})
	return { files: Arr.map(first, ([key]) => pressureFileOf(key)), readings }
}
