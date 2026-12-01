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
 * - A wait to run is never progress: it is time the work could not run, taken out of its window, so a thread that only
 *   waits is stalled however long its wake-ups wait to run, and one the machine starves for all its window never is.
 * - Work judged outside a run's cases (live.ts withinBound) is judged as a case is: a runaway is ended by its CPU
 *   budget, spent, and a deadlocked wait by its stall window, stalled, named with the step it stood in; work that ends
 *   in time gives its outcome, and the CPU it spent reads at least what it burned (live.ts spentOn).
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
	childBurns,
	childStir,
	helperBurns,
	helperSeen,
	holdingOf,
	storedSizes,
	childSeen,
	deadlockedCase,
	deadlocks,
	INNER_SEED,
	innerRun,
	lastSeenAt,
	lateSeen,
	lateStarts,
	liveAt,
	livesGen,
	manyLoops,
	manyLoopsJudged,
	OUTSIDE_STEP,
	otherMoves,
	outsides,
	outsideWork,
	runawayCase,
	runaways,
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
	storageDirectory,
	waitingCase,
	waitingThreads,
	waitingWindowOf,
	waitSteps,
	wakingCase,
	windowOf
} from "#runner/work.fixtures.ts"
import {
	noStirLedger,
	enterWait,
	leaveWait,
	progressOver,
	readingOf,
	type StirLedger,
	standingOf,
	stirLedgerAfter,
	stirOfLedger
} from "#runner/work.ts"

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
			original: "\tif (whole && moved < progress && !sign) {",
			replacement: "\tif (whole) {",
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
			original: "\t\t\t\tcpu: cpu + descendants.cpu + served.cpu,\n\t\t\t\tstir,\n",
			replacement: "\t\t\t\tcpu: cpu + served.cpu,\n\t\t\t\tstir,\n",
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
			original: "\tconst since = Option.map(bootMillisNow(), (boot) => boot - (now - wall))\n",
			replacement:
				'\tconst since = Option.map(statOf("self"), (field) => field(PROC.started) + (wall - performance.timeOrigin))\n',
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
			const holding = readingOf(work, 0).holding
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
			original: "\tif (whole && moved < progress && !sign) {",
			replacement: "\tif (whole && moved < 0) {",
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
			original: "\tconst waited = now.waited - window.waited\n",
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
	box: "a window of two deadlines of a work whose CPU did not move, in which nothing else moved, a child woke and waited to run a little, a thread waited to run for progress and slept the rest, a child waited to run all the window, a child wrote the least to storage, a holder of the lock its backend waits behind spent progress of CPU, or a tick short of it, its runtime's own threads (V8's garbage collector and compiler) spent four times progress of CPU or twice its CPU budget, each of forty processes moved a tick short of progress, a child moved progress, or a child started or ended, or a holder of the lock its backend waits behind was first named carrying it",
	needs: {},
	situations: [],
	check: () => (move) =>
		Effect.sync(() => {
			const standing = standingOf({ began: windowOf(move).window, ...windowOf(move) })
			assert.equal(
				standing.kind,
				move === "a child waited to run all the window" ||
					move === "a child wrote" ||
					move === "a holder of its backend's lock worked" ||
					move === "a child moved progress" ||
					move === "a child started" ||
					move === "a child ended" ||
					move === "a carrier of its backend's wait was first named"
					? "working"
					: "stalled"
			)
		}),
	oracle: {
		kind: "specification",
		name: "a window is stalled when a whole deadline of time the work could have run (its wall time outside declared waits, less its processes' waits to run) passed with no counted process's CPU, its own or one carrying its backends' waits (runner/backends.ts), moving progress, no process of its tree starting or ending, and none writing to storage: one process decides, never their sum, so forty that each moved a tick short of progress are stalled; a wait to run is never a move, so a thread that waited to run for progress and slept the rest is stalled, a child starved for all the window leaves no time it could have run, so it is working, a backend behind a lock whose holder spent progress is working, its runtime's own threads, which follow its work and are none of it, move nothing and spend none of its budget, and a window in which a process was first named carrying its backend's wait, whose CPU before its naming nothing read, is working"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst spent = now.cpu - now.runtime - (began.cpu - began.runtime)\n",
			replacement: "\tconst spent = now.cpu - began.cpu\n",
			why: "The CPU leg counts the runtime's own threads, as it did, so a work its runtime's compiles and collections spend past its budget is judged a runaway, as a deadlocked case on a cold worker was, half its 150 ms budget the runtime's (explore.test.ts searchDeadlockIsHung, 2026-11-30); the property fails on the runtime spending past the budget."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tMath.max(busiest, movedOf(before, after, key, cpu))\n",
			replacement: "\t\tbusiest + movedOf(before, after, key, cpu)\n",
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
			original:
				"\tcpu - (before.moving.get(key) ?? 0) - (key === JUDGED ? after.runtime - before.runtime : 0)\n",
			replacement: "\tcpu - (before.moving.get(key) ?? 0)\n",
			why: "The runtime's own threads move a case's window: a case blocked for good is read as working while V8's garbage collector runs at 1.3 ms a second under load (a kill trial of workersLeaveNoChild sat 26 minutes on toolchain 182542c0); the property fails on its runtime's threads."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"\tconst sign = membersChanged(window, now) || wroteBetween(window, now) || carrierNamed(window, now)\n",
			replacement: "\tconst sign = membersChanged(window, now) || carrierNamed(window, now)\n",
			why: "The guard reads CPU alone in its window: a child blocked on storage or swap is no move, so a wait behind it is stalled (land #4's contended red, 2026-11-20, load 230 to 330, memory pressure full near 20%); the property fails on the child that stored."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tif (whole && moved < progress && !sign) {",
			replacement: "\tif (whole && moved < progress && !(queued > 0) && !sign) {",
			why: "A runqueue wait of any length counts as a move, as it did: a child that only woke and waited a little reads as working, so a case whose tree holds an idle process that wakes now and then is never hung (workersLeaveNoChild's kill trials ran for an hour and more, 2026-11-21); the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"const wroteBetween = (before: Reading, after: Reading): boolean =>\n\tafter.stir.written > before.stir.written\n",
			replacement:
				"const wroteBetween = (before: Reading, after: Reading): boolean =>\n\tafter.stir.written > before.stir.written + 1\n",
			why: "A write counts only past a threshold, so the least a counter moves is none; the property fails on the child that wrote."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tif (whole && moved < progress && !sign) {",
			replacement: "\tif (whole && moved + queued < progress && !sign) {",
			why: "A wait to run counts as progress, as it did: a thread whose wake-ups waited to run for progress reads as working, so the watchdog's planted thread that waits a second at a time was never ended under trunk@toolchain's load (floor case 2 of seed 0xa5b59f36, 2026-11-22); the property fails on that thread."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"\tconst sign = membersChanged(window, now) || wroteBetween(window, now) || carrierNamed(window, now)\n",
			replacement: "\tconst sign = membersChanged(window, now) || wroteBetween(window, now)\n",
			why: "A carrier first named at a window's end is read from its naming alone, as it was: a wait carried for all of a window, first named at its end, is stalled, as resources.test.ts cloneDropBehindAWorkingHolder's drop behind a holder that worked all its first window was (\"moved 6 ms over 1.0 s\", toolchain main at df6a23d1, 2026-11-30); the property fails on the carrier first named."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst over = now.wall - window.wall - waited - queued\n",
			replacement: "\tconst over = now.wall - window.wall - waited\n",
			why: "A wait to run is not taken out of the window's time, so a child the machine starves for all the window, which could not run at all, has a whole window that spent nothing, and is stalled; the property fails on the starved child."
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
			const { window, now, bound } = waitingWindowOf(thread)
			const standing = standingOf({ began: window, window, now, bound })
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
			original: "\tif (whole && moved < progress && !sign) {",
			replacement: "\tif (whole && moved + queued < progress && !sign) {",
			why: "A wait to run counts as progress, as it did: a thread whose wake-ups waited to run for progress under load reads as working however long it only waits (blocking.test.ts#watchdog's floor case 2, its worker lost at e7f90259 and 86060d1d, 2026-11-22); the property fails on a thread that waited to run past progress."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst over = now.wall - window.wall - waited - queued\n",
			replacement: "\tconst over = now.wall - window.wall - waited\n",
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
			original: "\tif (whole && moved < progress && !sign) {",
			replacement: "\tif (whole && moved < progress && !(queued > 0) && !sign) {",
			why: "A runqueue wait of any length counts as a move, as it did: the waking child's little waits keep every window working, so the case waits to its end and passes, as workersLeaveNoChild's kill trials waited for an hour and more (2026-11-21); the property fails."
		}
	]
})

export const othersStirRead = property.exhaust(finite(storedSizes), {
	box: "a child that writes a quarter of a mebibyte or a whole one and syncs it to storage, alive",
	needs: {},
	situations: [],
	check: () => (bytes) =>
		Effect.scoped(
			Effect.gen(function* () {
				const directory = yield* storageDirectory
				const stir = yield* childStir(directory, bytes)
				assert.deepEqual(
					{ written: stir.written >= bytes, queued: stir.queued >= 0 },
					{ written: true, queued: true }
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "a live process's stir reads the bytes it wrote to storage and its runqueue wait from /proc: a child that synced some bytes to storage has written them at least, and its wait to run is a count of milliseconds"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\t\treturn name === SCHEDSTAT.written ? total + Number(value) : total\n",
			replacement: "\t\t\t\treturn total\n",
			why: "A process's writes are read as none, so a child that writes is no move, and a wait behind it is stalled; the property fails."
		}
	]
})

type LedgerFeature = "a process ended between readings" | "a process started between readings"

export const treeStirOnlyGrows = property.explore(livesGen, {
	needs: {},
	situations: [
		"a process ended between readings",
		"a process started between readings"
	] satisfies ReadonlyArray<Reached<LedgerFeature>>,
	check: (_, c) => (lives) =>
		Effect.sync(() => {
			if (Arr.some(lives.processes, (process) => process.end < lives.readings)) {
				c.note("a process ended between readings")
			}
			if (Arr.some(lives.processes, (process) => process.start > 0)) {
				c.note("a process started between readings")
			}
			Arr.reduce(
				Array.from({ length: lives.readings }, (_slot, at) => at),
				noStirLedger,
				(ledger: StirLedger, at) => {
					const after = stirLedgerAfter(ledger, liveAt(lives, at))
					assert.deepEqual(
						stirOfLedger(after),
						lastSeenAt(lives, at),
						`the tree's stir at reading ${String(at)} is every process's last seen, ended ones' included`
					)
					return after
				}
			)
		}),
	oracle: {
		kind: "specification",
		name: "a tree's runqueue wait and storage work are each process's at its last reading, summed, whether it still lives or has ended, so they only grow as /proc forgets an ended process (trunk@metis at a53810cd, 2026-11-22: level-template opens judged stalled with 40 and 68 s of CPU moved, their trees' waits read as -416 s and -216 s)"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\t(total, [, stir]) => stirPlus(total, stir)\n",
			replacement: "\t\t\t(total) => total\n",
			why: "An ended process's stir leaves its tree's with it, as it did: a window in which a busy child ends reads a negative runqueue wait, which cancels its tree's CPU, so a need whose child ends inside its window is judged stalled though it worked (trunk@metis at a53810cd, 2026-11-22); the property fails."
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
							? Option.getOrNull(Option.map(ended.failure.within, (span) => span.name))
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
				"\t\t\t\tEffect.flatMap(ownWorkNow, (work) => overrun(work, bound)),\n\t\t\t\t(ran) => Result.fail(",
			replacement: "\t\t\t\tEffect.never,\n\t\t\t\t(ran) => Result.fail(",
			why: "Work under withinBound has no guard, so a mutant's hung trial holds its caller forever, as syzkaller-browser's journeys kills did on 2026-11-22 (the refresh journey's first kill, stopped after twenty minutes); the runaway and the deadlocked wait end of themselves, and this property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original: "Effect.sync(() => work.effort().cpu - work.began.cpu)",
			replacement: "Effect.sync(() => 0)",
			why: "The work's spending reads nothing, so a caller that bounds a trial by its baseline's spending bounds it by nothing; this property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original:
				"Effect.map(Effect.withTracer(effect, spans.tracer), (outcome) => Result.succeed(outcome))",
			replacement: "Effect.map(effect, (outcome) => Result.succeed(outcome))",
			why: "Work its guard ended is reported without the step it stood in, so a kill trial hung on a page that never comes says only that its tree spent its budget, not which step waited (a clean refresh journey hung over five minutes at seed 17 on 2026-11-22, its step unknown); this property fails."
		}
	]
})

/**
 * A worker whose case blocks on the helper its need left running is never judged stalled by its pool's watch, and the
 * helper's work spends none of the worker's budget: a helper the worker started before the watch began (a stage's
 * server, its browser) burns two and a half or four one-second stall windows of CPU once the worker asks it, while the
 * worker spends nothing of its own. The pool's watch reads the worker's children started before it began as its helpers
 * (runner/work.ts processWork, helpersOf): the helper answers before the watch judges the worker stalled, and the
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
			original:
				"\t\t\t\t\tmovingPlus(movingPlus(new Map([[JUDGED, judged]]), theirs.moving), served.moving),\n\t\t\t\t\thelped.moving\n",
			replacement:
				"\t\t\t\t\tmovingPlus(new Map([[JUDGED, judged]]), theirs.moving),\n\t\t\t\t\tserved.moving\n",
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
				original: "\t\tMath.max(busiest, movedOf(before, after, key, cpu))\n",
				replacement: "\t\tbusiest + movedOf(before, after, key, cpu)\n",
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
				original: "\t\tconst tree = observed(ledger, pids)\n",
				replacement: "\t\tconst tree = pids()\n",
				why: "A guard's walk of its tree for the backends it serves counts as the case's work, as it did; the property fails."
			},
			{
				file: "packages/testing/src/runner/work.ts",
				original:
					"\t\t\tEffect.sync(() =>\n\t\t\t\tobservedRead(() => {\n\t\t\t\t\tbackends(tree())\n\t\t\t\t\thelping(helpers())\n\t\t\t\t})\n\t\t\t)\n\t\t)\n\t}\n}\n\n/**\n * The held main thread's work",
				replacement:
					"\t\t\tEffect.sync(() => {\n\t\t\t\tbackends(tree())\n\t\t\t\thelping(helpers())\n\t\t\t})\n\t\t)\n\t}\n}\n\n/**\n * The held main thread's work",
				why: "A guard's refresh of its tree's backends and helpers counts as the case's work, as it did; the property fails."
			}
		]
	}
)

export const aChildsCpuIsTheWorksBegunBeforeItStarted = property.exhaust(finite(childStarts), {
	box: "two works of this process, the later begun after the earlier, and a busy child started before the later began or after, waited for while both read",
	needs: {},
	situations: [],
	check: () => (start) =>
		Effect.gen(function* () {
			const { beyond, reaped } = yield* reapedAcross(start)
			assert.deepEqual(
				{
					waited: reaped > 0,
					charged: beyond > reaped / 2 ? "the earlier work's alone" : "both works'"
				},
				{
					waited: true,
					charged:
						start === "before the later work began" ? "the earlier work's alone" : "both works'"
				},
				`the earlier work grew ${beyond.toFixed(1)} ms beyond the later, its child's ${reaped.toFixed(1)} ms`
			)
		}),
	oracle: {
		kind: "specification",
		name: "a waited-for child's CPU is every work's begun before it started and none begun after, whenever it is waited for"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\tconst cpu = ownCpu() + reapedSince(mark)\n",
			replacement: "\t\t\tconst cpu = ownCpu() + reapedSince(0)\n",
			why: "A work's reaped CPU is every child's waited for while it reads, whichever work started it, as it was: the child started before the later work began is the later's too; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: '\t\tthis.prependListener("exit", () => chargedTo(ledger, slot))\n',
			replacement: "",
			why: "A child's CPU is charged when it is waited for to whatever slot the next charge takes, never to its start: the later work's reading takes it; the property fails."
		}
	]
})
