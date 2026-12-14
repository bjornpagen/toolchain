/**
 * A case's deadline is a budget of its own work (runner/work.ts, case.ts guarded), held over inner searches run in this
 * process (search.fixtures.ts, work.fixtures.ts):
 *
 * - A case the machine slows is not hung: its CPU comes in bursts between stalls on the live clock, its wall time runs
 *   past its deadline, its CPU stays a tenth of it and moves in every deadline's window, and it passes.
 * - A case's work counts its live children's CPU: while a working child is alive and unreaped, the tree's CPU since the
 *   work began holds what the child says it spent, to Linux's clock tick.
 * - A reading names the declared waits holding its work: those open, or where none is, the last that closed, so a
 *   poll of waits is never read as held by none between two of them.
 * - A child started before a work began is no part of it, however late its process's Node began after the kernel
 *   started the process: the work's beginning and a process's start are read on one clock, the boot clock.
 * - A CPU runaway is hung at its deadline: it yields as it spends many deadlines of CPU, so only the CPU budget stops
 *   it, and it is hung, never passed.
 * - A deadlocked case is hung after one deadline of wall time: it waits on the live clock for many deadlines, spending
 *   nothing, and it is hung, never passed.
 * - A case whose wait is a declared one (live.ts waitingOn), a wait on a resource other processes hold, is never hung
 *   for it: the same wait as the deadlocked case's, declared, passes.
 * - A deadlocked case is hung though its tree holds a child that wakes on a timer: the child's wake-ups spend a little
 *   CPU and wait a little to run, short of progress, so the wait is a stall still.
 * - A wait to run is never progress: it is time the work could not run, taken out of its window, the longest-waiting
 *   process's alone, so a thread that only waits is stalled however long its wake-ups wait to run, forty that each wait
 *   a little are stalled too, and one the machine starves for all its window never is.
 * - A stall window keeps what its readings showed: a sign at any reading begins it again, so a process counted at one
 *   reading and gone by the next is never lost, and work that stops moving is stalled a stall window after it last
 *   moved; a wait to run inside a declared wait leaves the window never less than empty.
 * - A helper a need stated is counted only while a process of the start stated lives: one gone, or one whose pid another
 *   process now holds, is none of the work.
 * - A live child's writes to storage and its waits to run are read off /proc, its own counts.
 * - Work judged outside a run's cases (live.ts withinBound) is judged as a case is: a runaway is ended by its CPU
 *   budget, spent, and a deadlocked wait by its stall window, stalled, named with the step it stood in; work that ends
 *   in time gives its outcome, and the CPU it spent reads at least what it burned (live.ts spentOn).
 * - A cgroup's stalls are read off its pressure files as opened once, read again in place: asked for again, the same
 *   descriptors, each reading as current as the file is.
 *
 * Each inner case ends of itself well past its deadline (its search explores), so a guard that misjudges it lets it
 * pass.
 *
 * Budget: each property's space is a few shapes, exhausted, each one inner search of a case or two; the slow shapes
 * take four to five seconds of wall time apiece, almost none of it CPU.
 *
 * Oracles are stated per property.
 */
import { Array as Arr, Effect, Option, Result } from "effect"
import { assert } from "#assert.ts"
import type { Reached } from "#features.ts"
import { finite, int } from "#gen.ts"
import { boundOver, ownWorkNow, spentOn, withinBound } from "#live.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { searchedAt, verdictKind } from "#runner/search.fixtures.ts"
import {
	atItsEnds,
	childBurns,
	childCounted,
	endJudged,
	helperBurns,
	helperKeysOf,
	helperSeen,
	holdingOf,
	storedSizes,
	childSeen,
	deadlockedCase,
	deadlocks,
	INNER_SEED,
	innerRun,
	lateSeen,
	lateStarts,
	pressureReadingsOf,
	pressureReads,
	manyLoops,
	manyLoopsJudged,
	OUTSIDE_STEP,
	otherMoves,
	outsides,
	outsideWork,
	runawayCase,
	runaways,
	siblingJudged,
	siblings,
	SLOW_DEADLINE,
	slowCase,
	slowShapes,
	IDLE_CHILDREN,
	childStarts,
	idleTreeOf,
	READING_SHARE,
	readingsBeyondIdle,
	reapedAcross,
	STATED_CPU_SHORTFALL_MILLIS,
	type StatedHelper,
	statedHelpers,
	storageDirectory,
	storyJudged,
	unwatchedReadingsOf,
	unwatchedReads,
	waitingCase,
	waitingThreads,
	waitingWindowOf,
	waitSteps,
	wakingCase,
	windowOf,
	type WindowStory,
	windowStories
} from "#runner/work.fixtures.ts"
import { enterWait, leaveWait, progressOver, readingOf, standingOf } from "#runner/work.ts"

export const slowIsNotHung = property.exhaust(finite(slowShapes), {
	box: "a slow case's bursts of CPU and stalls on the live clock, three shapes past a 3,000 ms deadline in wall time",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const verdict = yield* searchedAt(
				slowCase(shape),
				innerRun("work/slow", INNER_SEED, SLOW_DEADLINE)
			)
			assert.equal(verdictKind(verdict), "explored")
		}),
	oracle: {
		kind: "specification",
		name: "a case whose CPU moves in every window of its deadline and stays within it is never hung, however long the machine stretches its wall time"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst next = progress ? freshWindow(now) : windowAfter(window, now)\n",
			replacement: "\tconst next = windowAfter(window, now)\n",
			why: "A case is hung once a deadline of wall time passes, as the live clock's old deadline judged it: the slow case, whose CPU moves and stays a tenth of its deadline, is hung; the slow-case property fails."
		}
	]
})

export const childWorkCounts = property.exhaust(finite(childBurns), {
	box: "a working child's CPU before it says so, three amounts from 40 to 120 ms",
	needs: {},
	situations: [],
	check: () => (burnMillis) =>
		Effect.gen(function* () {
			const seen = yield* childSeen(burnMillis)
			assert.equal(seen.treeCpu >= seen.childCpu - STATED_CPU_SHORTFALL_MILLIS, true)
		}),
	oracle: {
		kind: "specification",
		name: "a case's work counts its live children's CPU: the tree's CPU since the work began holds a live child's, to the tick Linux rounds each of its user and system CPU down to"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\treturn effortOf(main, [theirs, served, helped])\n",
			replacement: "\t\t\treturn effortOf(main, [served, helped])\n",
			why: "A live child's CPU is left out until the child is reaped, so a case that waits on a working child spends nothing of its own and is stalled after a window; the child-work property fails."
		}
	]
})

export const anEarlierChildIsNoneOfTheWork = property.exhaust(finite(lateStarts), {
	box: "a child started a twentieth of a second before a work began, in a process whose Node began two or four seconds after the kernel started it",
	needs: { checkout: Checkout.dir },
	situations: [],
	check: () => (delaySeconds) =>
		Effect.gen(function* () {
			const seen = yield* lateSeen(delaySeconds)
			assert.deepEqual(
				{
					excess:
						seen.excess <= 0
							? "none of the child's CPU"
							: `${String(seen.excess)} ms of the child's ${String(seen.childCpu)} ms`
				},
				{ excess: "none of the child's CPU" }
			)
		}),
	oracle: {
		kind: "specification",
		name: "a work counts the descendants started since it began, on the boot clock a process's start is stated in: a child that slept and said so before the work began is no part of it, so the work's CPU passes the process's own by none, however late the process's Node began"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst since = observedRead(() => bootMillisAgo(now - wall))\n",
			replacement:
				'\tconst since = observedRead(() => Option.map(statAt("/proc/self/stat"), (stat) => BootMillis.make(stat.started + (wall - performance.timeOrigin))))\n',
			why: "The work's beginning placed on the boot clock through the process's time origin lands as early as its Node began late, so a child started before the work counts all of its CPU as the work's; the property fails."
		}
	]
})

export const aWorkIsHeldByItsLastWaitBetweenTwo = property.exhaust(waitSteps, {
	box: "one to three steps of the process's declared waits, each opening one on a or b or closing the earliest open, after a wait on start opened and closed",
	needs: {},
	situations: [],
	check: () => (steps) =>
		Effect.gen(function* () {
			const work = yield* ownWorkNow
			leaveWait(0, enterWait(0, "start"))
			const none: ReadonlyArray<number> = []
			const opened = Arr.reduce(steps, none, (open, step) => {
				switch (step.kind) {
					case "open":
						return Arr.append(open, enterWait(0, step.on))
					case "close":
						return Option.match(Arr.head(open), {
							onNone: () => open,
							onSome: (earliest) => {
								leaveWait(0, earliest)
								return Arr.drop(open, 1)
							}
						})
				}
			})
			const holding = readingOf(work, work.effort(), 0).holding
			Arr.forEach(opened, (id) => {
				leaveWait(0, id)
			})
			assert.deepEqual(holding, holdingOf("start", steps))
		}),
	oracle: {
		kind: "specification",
		name: "a reading names the declared waits holding its work: those open, in the order they opened, or where none is, the last that closed (work.fixtures.ts holdingOf)"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\tledger.last = Option.map(Arr.get(ledger.open, at), (closed) => closed.on)\n",
			replacement: "",
			why: "A work between two of its waits reads as held by none, so a case its polls of waits held past their bound is reported waiting on nothing; the property fails."
		}
	]
})

export const runawayIsHung = property.exhaust(finite(runaways), {
	box: "a runaway's deadline and how many deadlines of CPU it would spend, two shapes",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const verdict = yield* searchedAt(
				runawayCase(shape),
				innerRun("work/runaway", INNER_SEED, shape.deadline)
			)
			assert.equal(verdictKind(verdict), "hung")
		}),
	oracle: {
		kind: "specification",
		name: "a case whose process tree spends its deadline in CPU is hung, however much it yields"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tif (spent >= bound.cpu) {",
			replacement: "\tif (spent >= bound.cpu * 1000) {",
			why: "The CPU budget is never reached: a runaway that yields moves its CPU in every window and is never stalled, so it runs to its end and passes; the runaway property fails."
		}
	]
})

export const aGuardReadsItsWorksCpuAsItEnds = property.exhaust(finite(atItsEnds), {
	box: "work ending at once, every reading of it saying its tree spent a fifth of its budget or twice it, an hour of CPU, before any timer of its guard comes due",
	needs: {},
	situations: [],
	check: () => (atItsEnd) =>
		Effect.gen(function* () {
			const judged = yield* endJudged(atItsEnd)
			assert.equal(judged, atItsEnd === "under" ? "ended" : "overran: spent")
		}),
	oracle: {
		kind: "specification",
		name: "a case's guard reads its work's CPU leg as the work ends (live.ts guardedEnd): work whose tree spent its budget is over it on the CPU leg however soon it ended, before any reading of its guard's timer, as a tree whose CPU outruns the live clock does; work under its budget ends"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/live.ts",
			original: "\t\t\t\toverspentNow(work, bound),\n",
			replacement: "\t\t\t\tEffect.succeedNone,\n",
			why: "A guard reads its work on its timer alone, as a case's and a search's case's did: work whose tree spent its budget faster than the live clock and ended before the timer's first reading passes, as runaways of four deadlines of CPU did in loaded full-suite runs (work.test.ts runawayIsHung, explore.test.ts searchAllocatorIsHung, explored, 2026-12-14); the property fails."
		}
	]
})

export const deadlockIsHung = property.exhaust(finite(deadlocks), {
	box: "a deadlocked case's deadline and how many deadlines it waits, two shapes",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const verdict = yield* searchedAt(
				deadlockedCase(shape),
				innerRun("work/deadlock", INNER_SEED, shape.deadline)
			)
			assert.equal(verdictKind(verdict), "hung")
		}),
	oracle: {
		kind: "specification",
		name: "a case whose process tree's CPU does not move over a whole deadline of wall time is hung"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tif (next.over >= bound.stall) {",
			replacement: "\tif (next.over < 0) {",
			why: "No window is ever stalled: a case that waits spends nothing and never reaches its CPU budget, so it waits to its end and passes; the deadlock property fails."
		}
	]
})

export const declaredWaitIsNoStall = property.exhaust(finite(deadlocks), {
	box: "a deadlocked case's wait, declared, under each deadline",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const verdict = yield* searchedAt(
				waitingCase(shape),
				innerRun("work/waiting", INNER_SEED, shape.deadline)
			)
			assert.equal(verdictKind(verdict), "explored")
		}),
	oracle: {
		kind: "specification",
		name: "a case that spends a whole deadline of wall time and more in a declared wait, spending nothing, is not hung"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"\tconst waited = Num.clamp(now.waited - window.last.waited, { minimum: 0, maximum: wall })\n",
			replacement: "\tconst waited = 0\n",
			why: "A declared wait counted as a stall, as every wait was before (SELECTWHOLE's thirteen: a lease wait judged stalled), so the waiting case is hung; the property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original:
				"\t\t\tEffect.flatMap(liveMillis, (wall) => Effect.sync(() => enterWait(wall, on))),\n\t\t\t() => effect,\n\t\t\t(id) => Effect.flatMap(liveMillis, (wall) => Effect.sync(() => leaveWait(wall, id)))",
			replacement: "\t\t\tEffect.succeed(0),\n\t\t\t() => effect,\n\t\t\t() => Effect.void",
			why: "waitingOn declares nothing, so a declared wait's wall time is a stall after all; the property fails."
		}
	]
})

export const othersMoveTheWork = property.exhaust(finite(otherMoves), {
	box: "a window of two deadlines of a work whose CPU did not move, in which nothing else moved, a child woke and waited to run a little, a thread waited to run for progress and slept the rest, a child waited to run all the window, each of forty processes waited to run a thirtieth of it, a child wrote the least to storage, a holder of the lock its backend waits behind spent progress of CPU, or a tick short of it, its runtime's own threads (V8's garbage collector and compiler) spent four times progress of CPU or twice its CPU budget, or ran half a deadline in the kernel while its case spent its budget in user time, each of forty processes moved a tick short of progress, a child moved progress, or a child started or ended, or a holder of the lock its backend waits behind was first named carrying it, or a sibling of its judged thread waited to run all the window, or was runnable at both readings and slept none between or slept between, or its cgroup stalled on memory or on IO all of it",
	needs: {},
	situations: [],
	check: () => (move) =>
		Effect.sync(() => {
			const standing = standingOf(windowOf(move))
			assert.equal(
				standing.kind,
				move === "its runtime's threads ran in the kernel while its case spent its budget"
					? "spent"
					: move === "a child waited to run all the window" ||
						  move === "a child wrote" ||
						  move === "a holder of its backend's lock worked" ||
						  move === "a child moved progress" ||
						  move === "a child started" ||
						  move === "a child ended" ||
						  move === "a carrier of its backend's wait was first named" ||
						  move === "a sibling of its judged thread waited to run all the window" ||
						  move ===
								"a sibling of its judged thread was runnable all the window, its wait not yet counted" ||
						  move === "its cgroup stalled on memory all the window" ||
						  move === "its cgroup stalled on IO all the window"
						? "working"
						: "stalled"
			)
		}),
	oracle: {
		kind: "specification",
		name: "a window is stalled when a whole deadline of time the work could have run (its wall time outside declared waits, less what its longest-waiting process waited to run) passed with no counted process's CPU, its own or one carrying its backends' waits (runner/backends.ts), moving progress, no process of its tree starting or ending, and none writing to storage: one process decides, never their sum, so forty that each moved a tick short of progress are stalled, and forty that each waited to run a thirtieth of the window, their sum past its wall time, leave most of it time they could have run and are stalled; a wait to run is never a move, so a thread that waited to run for progress and slept the rest is stalled, a child starved for all the window leaves no time it could have run, so it is working, a backend behind a lock whose holder spent progress is working, its runtime's own threads, which follow its work and are none of it, move nothing and spend none of its budget, each leg less them in its own unit, so a case that spent its budget in user time while its runtime ran in the kernel has spent it, and a window in which a process was first named carrying its backend's wait, whose CPU before its naming nothing read, is working; a window held from running all through by any one sign, a sibling thread's wait to run (the thread its main thread waits on, starved) or its cgroup's stall on memory or IO, holds no time it could have run and is working, as does a sibling runnable at both readings that slept none between, never run, whose wait Linux has not counted yet; one that slept between is held by none of it, a stall"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst own = cpuMinus(main.cpu, main.runtime)\n",
			replacement: "\tconst own = { work: main.cpu.work, ran: main.cpu.ran - main.runtime.ran }\n",
			why: "The CPU leg counts the runtime's own threads, as it did, so a work its runtime's compiles and collections spend past its budget is judged a runaway, as a deadlocked case on a cold worker was, half its 150 ms budget the runtime's (explore.test.ts searchDeadlockIsHung, 2026-11-30); the property fails on the runtime spending past the budget."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tMath.max(busiest, moving.ran - (before.moving.get(key)?.ran ?? 0))\n",
			replacement: "\t\tbusiest + moving.ran - (before.moving.get(key)?.ran ?? 0)\n",
			why: "A window moves by its processes' CPU summed, as it did: forty processes each a tick short of progress read as working, so a tree of idle event loops blocked for good is never judged (metis's deadlocked next build, 34 workers); the property fails on the many processes."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tArr.some(Arr.fromIterable(before.members), (key) => !after.members.has(key))\n",
			replacement: "\tfalse\n",
			why: "A process of the tree that ends moves nothing, only one that starts: a window in which a child ended with little CPU is stalled; the property fails on the child that ended."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst own = cpuMinus(main.cpu, main.runtime)\n",
			replacement: "\tconst own = { work: main.cpu.work - main.runtime.work, ran: main.cpu.ran }\n",
			why: "The runtime's own threads move a case's window: a case blocked for good is read as working while V8's garbage collector runs at 1.3 ms a second under load (a kill trial of workersLeaveNoChild sat 26 minutes on toolchain 182542c0); the property fails on its runtime's threads."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tmembersChanged(window.from, now) ||\n\t\twroteBetween(window.from, now)\n",
			replacement: "\t\tmembersChanged(window.from, now)\n",
			why: "The guard reads CPU alone in its window: a child blocked on storage or swap is no move, so a wait behind it is stalled (land #4's contended red, 2026-11-20, load 230 to 330, memory pressure full near 20%); the property fails on the child that stored."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\twroteBetween(window.from, now)\n",
			replacement: "\t\twroteBetween(window.from, now) ||\n\t\theldBetween(window.from, now) > 0\n",
			why: "A runqueue wait of any length counts as a move, as it did: a child that only woke and waited a little reads as working, so a case whose tree holds an idle process that wakes now and then is never hung (workersLeaveNoChild's kill trials ran for an hour and more, 2026-11-21); the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"const wroteBetween = (before: Reading, after: Reading): boolean => after.written > before.written\n",
			replacement:
				"const wroteBetween = (before: Reading, after: Reading): boolean => after.written > before.written + 1\n",
			why: "A write counts only past a threshold, so the least a counter moves is none; the property fails on the child that wrote."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tmoved >= progressOver(bound.stall) ||\n",
			replacement: "\t\tmoved + heldBetween(window.from, now) >= progressOver(bound.stall) ||\n",
			why: "A wait to run counts as progress, as it did: a thread whose wake-ups waited to run for progress reads as working, so the watchdog's planted thread that waits a second at a time was never ended under trunk@toolchain's load (floor case 2 of seed 0xa5b59f36, 2026-11-22); the property fails on that thread."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"\tArr.some(Arr.fromIterable(after.members), (key) => !before.members.has(key)) ||\n",
			replacement: "\tfalse ||\n",
			why: "A process first counted at a window's end is read from its first count alone, as a carrier first named was: a wait carried for all of a window, first named at its end, is stalled, as resources.test.ts cloneDropBehindAWorkingHolder's drop behind a holder that worked all its first window was (\"moved 6 ms over 1.0 s\", toolchain main at df6a23d1, 2026-11-30), and a child that started with little CPU moves nothing; the property fails on the child started and the carrier first named."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tover: window.over + wall - waited - held,\n",
			replacement: "\t\tover: window.over + wall - waited,\n",
			why: "A wait to run is not taken out of the window's time, so a child the machine starves for all the window, which could not run at all, has a whole window that spent nothing, and is stalled; the property fails on the starved child."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\tMath.max(\n\t\t\t\tmost,\n\t\t\t\tthreadHeld(\n",
			replacement: "\t\t\tMath.max(\n\t\t\t\tmost,\n\t\t\t\tmost +\n\t\t\t\tthreadHeld(\n",
			why: "A window's waits to run are its processes' summed, as they were: forty deadlocked processes that each waited to run a thirtieth of their wall time sum past it, so the window holds no time they could have run and is never whole, and a tree of them blocked for good is never judged (tc-runner1.2, 2026-12-08); the property fails on the many processes that waited."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst own = cpuMinus(main.cpu, main.runtime)\n",
			replacement:
				"\tconst own = cpuMinus(main.cpu, { work: main.runtime.ran, ran: main.runtime.ran })\n",
			why: "The budget's user time less all its runtime's threads ran, their kernel time among it, as it was: a case that spent its budget in user time while its runtime ran in the kernel reads as having spent less than its budget, the kernel time it never counted taken out of it (tc-runner1.2, 2026-12-08); the property fails on the runtime that ran in the kernel."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\tMath.max(most, total - (before.held.stalls.get(cgroup) ?? 0))\n",
			replacement: "\t\t\tmost\n",
			why: "A cgroup's stalls on memory and IO hold the work for none of their time, as before: a task reclaiming pages under memory.high, not runnable, waits nothing to run, and a window it could not run in is judged stalled (metis.slice over memory.high 1.48 million times, lane HANG-JUDGE, 2026-12-11); the property fails on the cgroup that stalled."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\treturn was.runnable && after.runnable && was.slept === after.slept\n",
			replacement: "\t\t\treturn was.runnable && after.runnable\n",
			why: "A thread runnable at two readings reads as runnable all the time between though it slept and woke in it, so a work whose idle thread happens to be read awake twice is held for a whole window and never judged; the property fails on the sibling that slept between."
		}
	]
})

type WaitingFeature =
	| "a thread that waited to run past progress"
	| "a thread that waited to run short of progress"
	| "a thread the machine starved"

export const waitingToRunIsNoProgress = property.explore(waitingThreads, {
	needs: {},
	situations: [
		"a thread that waited to run past progress",
		"a thread that waited to run short of progress",
		"a thread the machine starved"
	] satisfies ReadonlyArray<Reached<WaitingFeature>>,
	check: (_, c) => (thread) =>
		Effect.sync(() => {
			const standing = standingOf(waitingWindowOf(thread))
			if (thread.starved) {
				c.note("a thread the machine starved")
				assert.equal(
					standing.kind,
					"working",
					"a thread kept from running all its window is never stalled"
				)
				return
			}
			c.note(
				thread.queued >= progressOver(thread.deadline)
					? "a thread that waited to run past progress"
					: "a thread that waited to run short of progress"
			)
			assert.equal(standing.kind, "stalled", "a thread that only waits reads as not progressing")
		}),
	oracle: {
		kind: "specification",
		name: "a thread that only waits, its CPU short of progress, is stalled once a whole deadline of time it could have run has passed, however long its wake-ups waited to run under a run-queue delay; one the machine kept from running for all its window outside declared waits never is (grizzle, 2026-11-22: a wait to run is never progress)"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tmoved >= progressOver(bound.stall) ||\n",
			replacement: "\t\tmoved + heldBetween(window.from, now) >= progressOver(bound.stall) ||\n",
			why: "A wait to run counts as progress, as it did: a thread whose wake-ups waited to run for progress under load reads as working however long it only waits (blocking.test.ts#watchdog's floor case 2, its worker lost at e7f90259 and 86060d1d, 2026-11-22); the property fails on a thread that waited to run past progress."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tover: window.over + wall - waited - held,\n",
			replacement: "\t\tover: window.over + wall - waited,\n",
			why: "A wait to run is not taken out of the window's time, so a thread the machine starved has a whole window in which it spent nothing, and is stalled though it could not run (the starved app servers of trunk@metis's browser runs, 86 to 96 s of 95 on the run queue, 2026-11-22); the property fails on the starved thread."
		}
	]
})

export const wakingTreeIsHung = property.exhaust(finite(deadlocks), {
	box: "a deadlocked case holding a child that wakes on a timer, under each deadline",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const verdict = yield* searchedAt(
				wakingCase(shape),
				innerRun("work/waking", INNER_SEED, shape.deadline)
			)
			assert.equal(verdictKind(verdict), "hung")
		}),
	oracle: {
		kind: "specification",
		name: "a case that waits on something that does not come is hung though its tree holds a process that wakes now and then, its wake-ups' CPU and runqueue waits short of progress"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\twroteBetween(window.from, now)\n",
			replacement: "\t\twroteBetween(window.from, now) ||\n\t\theldBetween(window.from, now) > 0\n",
			why: "A runqueue wait of any length counts as a move, as it did: the waking child's little waits keep every window working, so the case waits to its end and passes, as workersLeaveNoChild's kill trials waited for an hour and more (2026-11-21); the property fails."
		}
	]
})

export const aChildsWritesAndWaitsAreRead = property.exhaust(finite(storedSizes), {
	box: "a child that writes a quarter of a mebibyte or a whole one and syncs it to storage, alive",
	needs: {},
	situations: [],
	check: () => (bytes) =>
		Effect.scoped(
			Effect.gen(function* () {
				const directory = yield* storageDirectory
				const counted = yield* childCounted(directory, bytes)
				assert.deepEqual(
					{
						written: counted.written >= bytes,
						waits: counted.waits,
						read: counted.read
					},
					{ written: true, waits: true, read: counted.threads }
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "a guard reads a live child's writes to storage and its threads' waits to run off /proc: a child that synced some bytes to storage has written them at least, and every thread /proc lists of it has its wait to run read, each a count of milliseconds"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\t\treturn name === SCHEDSTAT.written ? total + Number(value) : total\n",
			replacement: "\t\t\t\treturn total\n",
			why: "A process's writes are read as none, so a child that writes is no move, and a wait behind it is stalled; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"\t\theld: { threads: new Map(Arr.flatMap(read, ({ sched }) => sched.threads)), stalls: new Map() },\n",
			replacement: "\t\theld: { threads: new Map(), stalls: new Map() },\n",
			why: "A tree's processes are read for none of their threads' waits to run, so a child the machine keeps from running takes none of that time out of its work's windows; the property fails on the child read for no thread."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: `\t\tthreads: Arr.map(threads, ({ thread, sign }) => [\`\${key}/\${thread}\`, sign] as const)\n`,
			replacement: `\t\tthreads: Arr.map(Arr.take(threads, 1), ({ thread, sign }) => [\`\${key}/\${thread}\`, sign] as const)\n`,
			why: "A process's waits to run are its first thread's alone, as they were (schedOf read the thread its pid names): a main thread blocked on a sibling the machine starves reads no wait, and a synchronous case of metis's mastery-qti was judged hung under load at \"0.0 ms it waited to run\" (lane HANG-JUDGE, 2026-12-11); the property fails on the child's other threads, read for nothing."
		}
	]
})

export const aMainThreadWaitingOnAStarvedSiblingIsHeld = property.exhaust(finite(siblings), {
	box: "a child whose main thread waits in Atomics.wait on its worker thread, the worker starved (held to one CPU at SCHED_IDLE beside two busy processes) or asleep too, judged as the pool watches a worker over a stall window of a second, read two and a half seconds on",
	needs: {},
	situations: [],
	check: () => (sibling) =>
		Effect.gen(function* () {
			const standing = yield* siblingJudged(sibling)
			assert.equal(standing, sibling === "starved" ? "working" : "stalled")
		}),
	oracle: {
		kind: "specification",
		name: "a work is judged stalled only on evidence that it could have run and did not: a main thread blocked on a sibling thread the machine starves is held by that sibling, whose wait to run Linux counts only as it next runs, so the window holds no time the work could have run and it is working; the same main thread blocked on a sibling asleep too is stalled"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: `\t\tthreads: Arr.map(threads, ({ thread, sign }) => [\`\${key}/\${thread}\`, sign] as const)\n`,
			replacement: `\t\tthreads: Arr.map(Arr.take(threads, 1), ({ thread, sign }) => [\`\${key}/\${thread}\`, sign] as const)\n`,
			why: "A process's signs are its first thread's alone (the main thread, /proc listing a process's threads by id), as they were: the starved sibling the main thread waits on reads no wait, and the child is judged stalled; the property fails on the starved sibling."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"\t\t\treturn was.runnable && after.runnable && was.slept === after.slept\n\t\t\t\t? Math.max(queued, wall - (after.ran - was.ran))\n\t\t\t\t: queued\n",
			replacement: "\t\t\treturn queued\n",
			why: "A thread is held only by the waits its schedstat counts, which Linux adds only as it next runs: a sibling starved for the whole window, never run, reads none, so the child is judged stalled; the property fails on the starved sibling (the wait read over 2 s of such a thread was 0, 386, 561, 775 and 1,857 ms, lane HANG-JUDGE, 2026-12-11)."
		}
	]
})

export const aWindowKeepsWhatItsReadingsShowed = property.exhaust(finite(windowStories), {
	box: "a work read a few times under a stall window of a second, a process counted at a reading half a window in and gone a window later, its judged process moving progress half a window in and still for a window after, or waiting to run all through a declared wait of half a window",
	needs: {},
	situations: [],
	check: () => (story) =>
		Effect.sync(() => {
			const judgedAtEachReading: Readonly<Record<WindowStory, ReadonlyArray<string>>> = {
				"a process joined the window and left it": ["working", "working"],
				"it moved, then stood still": ["working", "working", "stalled"],
				"it waited to run inside a declared wait": ["working"]
			}
			assert.deepEqual(storyJudged(story), judgedAtEachReading[story])
		}),
	oracle: {
		kind: "specification",
		name: "a sign of progress at any reading begins its window again, so a process counted at one reading and gone by the next is working at both, work that stops moving is stalled one stall window after it last moved and not before, and a wait to run inside a declared wait takes none of the window's time twice, so the window is never less than empty and its next reading never past a stall window off"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst next = progress ? freshWindow(now) : windowAfter(window, now)\n",
			replacement:
				"\tconst next = progress && windowAfter(window, now).over >= bound.stall ? freshWindow(now) : windowAfter(window, now)\n",
			why: "A window is begun again only once it is whole, as it was: the process counted half a window in and gone by its end is a sign its last reading cannot see, so the window is judged stalled though it held a start and an end, and work that moved half a window in is judged half a window late (tc-runner1.2, 2026-12-08); the property fails on both."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst held = Math.min(wall - waited, heldBetween(window.last, now))\n",
			replacement: "\tconst held = heldBetween(window.last, now)\n",
			why: "A window's held time is taken from its wall time beside its declared waits, overlapping them, as they were: a process that waited to run all through a declared wait leaves its window less than empty, so it is read again half a window past its stall window (tc-runner1.2, 2026-12-08); the property fails on that story."
		}
	]
})

export const aStatedHelperCountsOnlyWhileItLives = property.exhaust(finite(statedHelpers), {
	box: "a helper stated with a pid no process holds, or with this process's pid and a start at the boot",
	needs: {},
	situations: [],
	check: () => (helper: StatedHelper) =>
		Effect.map(helperKeysOf(helper), (keys) => {
			assert.deepEqual(keys, [])
		}),
	oracle: {
		kind: "specification",
		name: "a helper a need stated is counted only while a process of its pid with the start stated lives, so one gone, or whose pid another process holds, is none of the work's counts"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\tOption.filter((proc) => proc.stat.started === helper.started),\n",
			replacement: "",
			why: "A stated helper is counted by its pid alone, whatever process holds it: this process, holding the pid of a helper stated as started at the boot, is counted as that helper, its work carried for good (tc-runner1.1, 2026-12-08); the property fails on the pid another process's."
		}
	]
})

export const boundedOutsideACase = property.exhaust(finite(outsides), {
	box: "two runaways, two deadlocked waits and work that ends, each under a bound of its deadline",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const { work, deadline } = outsideWork(shape)
			const [ended, spent] = yield* spentOn(
				withinBound(boundOver(deadline, deadline), Effect.withSpan(work, OUTSIDE_STEP))
			)
			switch (shape.kind) {
				case "runaway":
					assert.equal(Result.isFailure(ended) ? ended.failure.overrun.kind : "ended", "spent")
					return
				case "deadlock":
					assert.equal(Result.isFailure(ended) ? ended.failure.overrun.kind : "ended", "stalled")
					assert.equal(
						Result.isFailure(ended)
							? ended.failure.within.pipe(
									Option.map((span) => span.name),
									Option.getOrNull
								)
							: null,
						OUTSIDE_STEP
					)
					return
				case "ends":
					assert.equal(Result.isSuccess(ended) ? "ended" : "overran", "ended")
					assert.ok(
						spent >= shape.burn - STATED_CPU_SHORTFALL_MILLIS,
						`the work burned ${String(shape.burn)} ms of CPU and its spending read ${String(spent)} ms`
					)
			}
		}),
	oracle: {
		kind: "specification",
		name: "work its caller judges under a bound is ended as a case under that deadline is: a runaway at its CPU budget, a wait that spends nothing at its first whole stall window, named with the innermost span it stood in; work that ends in time gives its outcome, and the CPU it spent reads at least what it burned, to the ticks Linux rounds it down to"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/live.ts",
			original:
				"\t\t\t\townWorkNow.pipe(\n\t\t\t\t\tEffect.flatMap((work) => overrun(work, bound)),\n",
			replacement: "\t\t\t\tEffect.never.pipe(\n",
			why: "Work under withinBound has no guard, so a mutant's hung trial holds its caller forever, as syzkaller-browser's journeys kills did on 2026-11-22 (the refresh journey's first kill, stopped after twenty minutes); the runaway and the deadlocked wait end of themselves, and this property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original: "Effect.sync(() => work.effort().cpu - work.began.cpu)",
			replacement: "Effect.sync(() => work.began.cpu - work.began.cpu)",
			why: "The work's spending reads nothing, so a caller that bounds a trial by its baseline's spending bounds it by nothing; this property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original: "\t\t\tEffect.withTracer(spans.tracer),\n",
			replacement: "",
			why: "Work its guard ended is reported without the step it stood in, so a kill trial hung on a page that never comes says only that its tree spent its budget, not which step waited (a clean refresh journey hung over five minutes at seed 17 on 2026-11-22, its step unknown); this property fails."
		}
	]
})

/**
 * A worker whose case blocks on the helper its need left running is never judged stalled by its pool's watch, and the
 * helper's work spends none of the worker's budget: a helper the worker started before the watch began (a stage's
 * server, its browser) burns two and a half or four one-second stall windows of CPU once the worker asks it, while the
 * worker spends nothing of its own. The pool's watch reads the worker's children started before it began as its helpers
 * (runner/work.ts processWork, lineageOf): the helper answers before the watch judges the worker stalled, and the
 * work's CPU, its budget's measure, moves by less than half the burn. The case's own guard in a worker reads its needs'
 * helpers as their opens stated them (pool.test.ts aHelperMovesTheCaseWaitingOnIt). Oracle: the specification, over
 * the watch's verdict and the work's own reading.
 */
export const aWorkersHelperMovesItsWatch = property.exhaust(finite(helperBurns), {
	box: "a helper a worker started before its pool's watch began, burning two and a half or four stall windows of CPU while the worker blocks on it",
	needs: {},
	situations: [],
	check: () => (burnMillis) =>
		Effect.gen(function* () {
			const seen = yield* helperSeen(burnMillis)
			assert.deepEqual(
				{
					verdict: seen.verdict,
					spent: seen.spent < burnMillis / 2 ? "none of its budget" : `${String(seen.spent)} ms`
				},
				{ verdict: "answered", spent: "none of its budget" }
			)
		}),
	oracle: {
		kind: "specification",
		name: "a worker's helper's work, carried, moves the pool's watch of it and spends none of its budget, so a worker blocked on a server working under load is never judged silent"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\treturn effortOf(main, [spawned, serving, helpedBy])\n",
			replacement: "\t\t\treturn effortOf(main, [spawned, serving])\n",
			why: "The pool's watch of a worker reads none of its needs' helpers' work, so it ends a worker whose case waits on its stage's server as silent; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\tmoving: movingPlus(theirs.moving, backends.moving),\n",
			replacement: "\t\t\tmoving: backends.moving,\n",
			why: "A helper's own CPU counted as none of its work, its backends' alone, is no progress while it computes for the case, so the worker is judged stalled; the property fails."
		}
	]
})

export const fortyIdleEventLoopsAreStalledAndOneBusyChildAmongThemIsNot = property.exhaust(
	finite(manyLoops),
	{
		box: "a tree of forty idle Node event loops, each ticking once a second, read once they are up and again eight ticks later under a stall window of two seconds; beside them a busy child, a shell that ends between the readings, or nothing more",
		needs: {},
		situations: [],
		check: () => (loops) =>
			Effect.map(manyLoopsJudged(loops), (judged) =>
				assert.equal(
					judged.standing,
					loops === "forty idle loops" ? "stalled" : "working",
					`forty idle loops are stalled, the busiest of them deciding; a busy child among them, or one that ends, is work (the judge measured ${judged.measured})`
				)
			),
		oracle: {
			kind: "specification",
			name: "a tree is stalled over a window only when no single process's CPU moved progress, no process started or ended and none wrote to storage: forty idle event loops, whose sum moves past progress, are stalled, and a busy child among them, or a child that ends, is work"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/work.ts",
				original: "\t\tMath.max(busiest, moving.ran - (before.moving.get(key)?.ran ?? 0))\n",
				replacement: "\t\tbusiest + moving.ran - (before.moving.get(key)?.ran ?? 0)\n",
				why: "A window moves by its processes' CPU summed, as it did: forty idle loops read as working, so a tree of them blocked for good, as metis's deadlocked next build with its 34 workers (~/.cache/metis/CONTENT-CLI/gate-stack-a389ef1b.log.run2), is never judged; the property fails on the idle loops."
			},
			{
				file: "packages/testing/src/runner/work.ts",
				original:
					"\tArr.some(Arr.fromIterable(before.members), (key) => !after.members.has(key))\n",
				replacement: "\tfalse\n",
				why: "A child that ends moves nothing: a window in which the shell ended is stalled; the property fails on the child that ends."
			}
		]
	}
)

/**
 * A guard's readings of its work are none of its work: an idle case's guard refreshes its tree's backends and helpers
 * and reads its work, a hundred or two hundred times over, and the work it reads grows, beyond what it grows by over
 * the same wall time again unread (work.fixtures.ts readingsBeyondIdle, so the process's background, which grows with
 * the wall time, cancels), by less than READING_SHARE of the CPU its main thread spent reading, its own threads' CPU
 * less its runtime's (standingOf's reading); a share it went past at load 262 by the background alone (census 6 at
 * f1e6c800: 201.7 ms of 2,387.5 ms against a twelfth). Each walk of the
 * tree a reading takes is its observing (runner/backends.ts observed, runner/work.ts observedRead); counted as the
 * case's, a deadlocked case's guard, reading again ever sooner as its CPU budget nears, spent the budget itself
 * (explore.test.ts searchDeadlockIsHung, red on toolchain main at df6a23d1, 2026-11-30). Oracle: the specification,
 * over the main thread's own CPU.
 */
export const aGuardsReadingsAreNoneOfItsWork = property.exhaust(
	finite((source) => 100 * source.draw(int(1, 2))),
	{
		box: "an idle case's guard refreshing and reading its work a hundred or two hundred times",
		needs: {},
		situations: [],
		check: () => (readings) =>
			Effect.gen(function* () {
				const work = yield* ownWorkNow
				const tree = yield* idleTreeOf(IDLE_CHILDREN)
				const { reading, beyond } = yield* readingsBeyondIdle(work, readings)
				yield* tree.end
				assert.deepEqual(
					{
						counted:
							beyond < reading * READING_SHARE
								? "less than the share of its readings"
								: `${beyond.toFixed(1)} ms beyond its unread growth, of ${reading.toFixed(1)} ms of readings`
					},
					{ counted: "less than the share of its readings" }
				)
			}),
		oracle: {
			kind: "specification",
			name: "the work a guard reads grows by none of the CPU its own readings take, every walk of its tree its observing"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/backends.ts",
				original: "\t\tconst tree = observedRead(pids)\n",
				replacement: "\t\tconst tree = pids()\n",
				why: "A guard's walk of its tree for the backends it serves counts as the case's work, as it did; the property fails."
			},
			{
				file: "packages/testing/src/runner/work.ts",
				original:
					"\t\t\t\tEffect.sync(() =>\n\t\t\t\t\tobservedRead(() => ({\n\t\t\t\t\t\teffort: effortAt(main),\n\t\t\t\t\t\tcounted: new Set([\n\t\t\t\t\t\t\t...backends(treeOf(descendants())).members,\n",
				replacement:
					"\t\t\t\tEffect.sync(() =>\n\t\t\t\t\t((observe: () => Refreshed) => observe())(() => ({\n\t\t\t\t\t\teffort: effortAt(main),\n\t\t\t\t\t\tcounted: new Set([\n\t\t\t\t\t\t\t...backends(treeOf(descendants())).members,\n",
				why: "A guard's refresh of its tree's backends and helpers counts as the case's work, as it did; the property fails."
			}
		]
	}
)

/**
 * A guard's readings of its work are none of its work in a process no watchdog runs in, as in a watched case's
 * (aGuardsReadingsAreNoneOfItsWork): a program of the checkout's that starts no watchdog (work.fixtures.ts
 * unwatchedReadingsOf, from Checkout.dir, so a mutant of runner/work.ts reaches it on disk) refreshes and reads an idle
 * work of its own a hundred times, or makes a thousand works where that work began, as a guard makes the work it
 * judges (runner/work.ts ownWork), and the work it read grows, beyond what it grows by over the same wall time again
 * unread, by less than READING_SHARE of the CPU its main thread spent on them. Kept by the watchdog alone, as they were,
 * the readings of a guard no watched case held were the work's: a fresh worker's judge of its first need (runner/
 * opening.ts judgedGroup) counted its own making of the work, its first refresh and its reading as the open ended,
 * 1.8 ms at the median, against the 0.3 ms the open of @bjornpagen/testing/calls callCounting spent of its budget of
 * 1 ms, and 30 of 32 such opens on fresh caches at grizzle b24548b2 failed (lane S-RUNNER, 2026-12-09). Oracle: the
 * specification, over the main thread's own CPU.
 */
export const aGuardsReadingsAreNoneOfItsWorkWhereNoWatchdogRuns = property.exhaust(
	finite(unwatchedReads),
	{
		box: "a program no watchdog runs in refreshing and reading an idle work a hundred times, or making a thousand works",
		needs: { checkout: Checkout.dir },
		situations: [],
		check:
			({ checkout }) =>
			(reads) =>
				Effect.gen(function* () {
					const dir = yield* checkout
					const seen = yield* unwatchedReadingsOf(dir, reads)
					assert.deepEqual(
						{
							watched: seen.watched,
							counted:
								seen.beyond < seen.reading * READING_SHARE
									? "less than the share of its readings"
									: `${seen.beyond.toFixed(1)} ms beyond its unread growth, of ${seen.reading.toFixed(1)} ms of readings`
						},
						{ watched: false, counted: "less than the share of its readings" }
					)
				}),
		oracle: {
			kind: "specification",
			name: "the work a guard reads grows by none of the CPU its own readings and its making take, whether or not a watchdog runs"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/cpu.ts",
				original:
					"export const observedRead = <A>(read: () => A): A => chargedTo(observingOf(), read)\n",
				replacement:
					"export const observedRead = <A>(read: () => A): A =>\n\tglobalThis.bjornpagenTestingWatchdog === undefined ? read() : chargedTo(observingOf(), read)\n",
				why: "A guard's readings are left out of its work only where a watchdog runs, as they were; the property fails on both."
			},
			{
				file: "packages/testing/src/runner/work.ts",
				original: "\t\tobservingCpu()\n",
				replacement: "\t\tnoCpu\n",
				why: "The process's own CPU leaves out its watchdog's alone, not its observing; the property fails on both."
			},
			{
				file: "packages/testing/src/runner/work.ts",
				original: "\tconst began = observedRead(() =>\n\t\teffortOf(\n",
				replacement: "\tconst began = ((read: () => Effort) => read())(() =>\n\t\teffortOf(\n",
				why: "A work's making reads /proc as the work's own, as it did; the property fails on the beginnings."
			},
			{
				file: "packages/testing/src/runner/work.ts",
				original: "Effort =>\n\t\tobservedRead(() => {\n\t\t\tconst procs = descendants()\n",
				replacement:
					"Effort =>\n\t\t((observe: () => Effort) => observe())(() => {\n\t\t\tconst procs = descendants()\n",
				why: "A reading's walk of the work's tree counts as the work's; the property fails on the refreshes and readings."
			}
		]
	}
)

/**
 * A child's CPU is read off the child (its `times`), never off this process's stat over the span, which grows by every
 * child of the process reaped inside it, whichever work's: so read, the property was red under load and green alone, a
 * busy child started before the later work judged both works' whenever a child of neither (a worker's earlier
 * property's, reaped late under load) was reaped in the span, the product having charged each child to its own start.
 * The red's report was not kept; a planted stray, a 0.23 s child of neither work reaped in the span, turned 4 of 10 such
 * cases red, each work having grown by exactly its own children's CPU (lane BUGFIX-CHILD-CPU-1214, 2026-12-14). So a
 * stray is planted in every case. Each child spends nothing until it is let go, after both works' first readings, and
 * the stray is waited for before the busy child is let go, so no turn of the event loop reaps both, which would charge
 * the first one's exit with both children's CPU (runner/work.ts ReapedLedger).
 */
export const aChildsCpuIsTheWorksBegunBeforeItStarted = property.exhaust(finite(childStarts), {
	box: "two works of this process, the later begun after the earlier, and a busy child started before the later began or after, waited for while both read, beside a stray child of neither work waited for between their readings",
	needs: {},
	situations: [],
	check: () => (start) =>
		Effect.gen(function* () {
			const grown = yield* reapedAcross(start)
			const chargedOf = (grew: number): string =>
				grew < grown.child / 2
					? "none of them"
					: grew < grown.child + grown.stray / 2
						? "the child's"
						: "the child's and the stray's"
			assert.deepEqual(
				{
					waited: grown.child > 0 && grown.stray > 0,
					earlier: chargedOf(grown.earlier),
					later: chargedOf(grown.later)
				},
				{
					waited: true,
					earlier: "the child's",
					later: start === "before the later work began" ? "none of them" : "the child's"
				},
				`the earlier work grew ${grown.earlier.toFixed(1)} ms and the later ${grown.later.toFixed(1)} ms, the child spent ${grown.child.toFixed(1)} ms and the stray ${grown.stray.toFixed(1)} ms`
			)
		}),
	oracle: {
		kind: "specification",
		name: "a waited-for child's CPU, as the child states it, is every work's begun before it started and none begun after, whenever it is waited for, and a child of neither work waited for meanwhile is none of either's"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tconst cpu = cpuPlus(own.usage(), reapedSince(mark))\n",
			replacement: "\t\tconst cpu = cpuPlus(own.usage(), reapedSince(0))\n",
			why: "A work's reaped CPU is every child's waited for while it reads, whichever work started it, as it was: the stray is both works', and the child started before the later work began is the later's too; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: '\t\tthis.prependListener("exit", () => chargedTo(ledger, slot))\n',
			replacement: "",
			why: "A child's CPU is charged when it is waited for to whatever slot the next charge takes, never to its start: the later work's reading takes it; the property fails."
		}
	]
})

export const aCgroupsPressureIsReadOffFilesOpenedOnce = property.exhaust(finite(pressureReads), {
	box: "this process's cgroup's pressure files asked for and read a few times over, each reading between two reads of the files by path",
	needs: {},
	situations: [],
	check: () => (reads) =>
		Effect.sync(() => {
			const { files, readings } = pressureReadingsOf(reads)
			assert.deepEqual(
				{ files, readings },
				{
					files: ["memory.pressure", "io.pressure"],
					readings: Arr.map(readings, () => ({ same: true, current: true }))
				}
			)
		}),
	oracle: {
		kind: "specification",
		name: "a guard's reading opens no file of the cgroup filesystem, whose path lookup waits on the machine's cgroup churn in uninterruptible sleep, which no sign of a work's held time reads: a cgroup's pressure files are opened the first time they are asked for and the same descriptors answer every later ask, and a reading of them states each file's some total as it stands, no less than a read of the file by path before it and no more than one after"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tconst known = opened.get(cgroup)\n",
			replacement: '\t\tconst known = opened.get(cgroup.concat("/"))\n',
			why: "A cgroup's pressure files are opened again at every ask, as they were at every reading: each open waits on the cgroup filesystem's lock, and a worker's main thread waited 0.23 s a file under load 215 to 290, judged as its case's stall (mastery-qti's bundle-folder.test.ts#aRunsFolderIsBundledWholeOrNotAtAll hung in 4 of 5 runs, lane BUGFIX-BUNDLE-FOLDER-1214, 2026-12-13); the property fails on the second ask."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"\treturn Result.try(() => readSync(descriptor, pressureBuffer, 0, pressureBuffer.length, 0)).pipe(\n",
			replacement:
				"\treturn Result.try(() => readSync(descriptor, pressureBuffer, 0, pressureBuffer.length, null)).pipe(\n",
			why: "A kept file is read on from where its last read ended, never from its start: its second reading reads nothing, and a cgroup's stalls read as none; the property fails on the second reading."
		}
	]
})
