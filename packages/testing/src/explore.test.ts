/**
 * A search's case (explore.ts, the engine `searched` runs a Vitest suite's searches on) is judged by its work under
 * `caseHang`, as the runner judges a case (runner/case.ts guarded, runner/work.ts), never by the live clock, which judged
 * the machine: qti-pie's pantry suite test/inclusion-cycles was reported hung at its first case under load 290 (FORM-AUDIO,
 * 2026-11-25), its 1.5 s of CPU, the suite's one-time costs among it, past its 30 s hang limit in wall time, and again at
 * a CPU quota of 3 % with its CPU moving every second (QP-GATE). Held over searches of one case run in this process
 * (explore.fixtures.ts searchedOnce), each the runner's planted work (runner/work.fixtures.ts):
 *
 * - A case the machine slows is not hung: its CPU comes in bursts between stalls on the live clock, its wall time runs
 *   past its hang limit, its CPU stays a tenth of it and moves in every window, and its search explores; the same
 *   stalls with no burst between them, still, are hung at their first whole window, so it is the case's CPU its guard
 *   reads, never the clock, and never nothing.
 * - A CPU runaway is hung, its report naming the CPU leg: it yields as it spends many limits of CPU, so only the CPU
 *   budget stops it.
 * - A deadlocked case is hung, its report naming the stall leg: it waits on the live clock for many limits, spending
 *   nothing.
 *
 * Budget: each property's space is two to four shapes, exhausted, each one search of one case; the slow shapes take
 * four to five seconds of wall time apiece and the still one three, almost none of it CPU.
 *
 * Oracles are stated per property.
 */
import { Effect, String as Str } from "effect"
import { assert } from "#assert.ts"
import { searchedOnce } from "#explore.fixtures.ts"
import { finite } from "#gen.ts"
import { property } from "#property.ts"
import {
	deadlockedWork,
	deadlocks,
	allocatingWork,
	pacedShapes,
	runaways,
	runawayWork,
	SLOW_DEADLINE,
	slowWork
} from "#runner/work.fixtures.ts"

export const searchSlowIsNotHung = property.exhaust(finite(pacedShapes), {
	box: "a slow case's bursts of CPU and stalls on the live clock, three shapes past a 3,000 ms hang limit in wall time, and one of the same stalls with no burst between them, ten limits long",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const ended = yield* searchedOnce(slowWork(shape), SLOW_DEADLINE)
			const stalled =
				Str.startsWith("hung: ")(ended) &&
				Str.includes(": the busiest process of its tree moved ")(ended)
			assert.equal(
				stalled ? "hung on the stall leg" : ended,
				shape.burstMillis > 0 ? "explored" : "hung on the stall leg",
				`the search ended: ${ended}`
			)
		}),
	oracle: {
		kind: "specification",
		name: "a search's case whose CPU moves in every window of its hang limit and stays within it is never hung, however long the machine stretches its wall time, and the same stalls with no CPU between them are hung on the stall leg: what its guard reads is the case's CPU, so nothing else tells the two apart"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/explore.ts",
			original:
				"\t\t\t\t\t\trunning.pipe(Fiber.await, Effect.map(settledOf)),\n\t\t\t\t\t\twork,\n",
			replacement:
				"\t\t\t\t\t\trunning.pipe(Fiber.await, Effect.map(settledOf)),\n\t\t\t\t\t\t{ ...work, refresh: Effect.map(work.refresh, (read) => ({ ...read, effort: work.began })) },\n",
			why: "A search's case is judged by work that never moves, every reading its beginning's: its main thread, which read itself running as the work began, reads as runnable ever since with nothing run, so all of every window is time the machine held it (runner/work.ts threadHeld), no window is ever whole and no CPU is ever spent, and no case of a search is hung. The still case waits to its end and its search explores; the property fails. Until a thread runnable at two readings was read as held between them (9b2b1bd, 2026-12-11) such work was hung once a hang limit of wall time passed and the slow shapes killed this; since then they could not, and it survived the censuses of 2026-12-26 at 499da97 and 0b17813."
		},
		{
			file: "packages/testing/src/explore.ts",
			original:
				"\t\t\t\t\t\trunning.pipe(Fiber.await, Effect.map(settledOf)),\n\t\t\t\t\t\twork,\n",
			replacement:
				"\t\t\t\t\t\trunning.pipe(Fiber.await, Effect.map(settledOf)),\n\t\t\t\t\t\t{ ...work, refresh: Effect.map(work.refresh, (read) => ({ ...read, effort: { ...work.began, held: { threads: new Map(), stalls: new Map() } } })) },\n",
			why: "A search's case is judged by work that never moves and by no sign that the machine held it, so it is hung once a hang limit of wall time passes, as the live clock judged it (pantry's test/inclusion-cycles at load 290): the slow case, whose CPU moves and stays a tenth of its limit, is hung; the property fails."
		}
	]
})

export const searchAllocatorIsHung = property.exhaust(finite(runaways), {
	box: "a runaway allocator's hang limit and how many limits of CPU its main thread would spend, two shapes",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const ended = yield* searchedOnce(allocatingWork(shape), shape.deadline)
			assert.ok(
				Str.startsWith("hung: ")(ended) && Str.includes(": its process tree spent ")(ended),
				`the allocator is hung by the CPU leg its guard read: ${ended}`
			)
		}),
	oracle: {
		kind: "specification",
		name: "a search's case that allocates its hang limit's CPU over and over is hung on the CPU leg, its main thread's allocation work its own though the runtime's collector threads it keeps at work are left out"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tconst own = cpuMinus(main.cpu, main.runtime)\n",
			replacement: "\tconst own = main.runtime\n",
			why: "The CPU leg reads only the runtime's own threads, so a case's main thread spends no budget, and an allocator that keeps its collector busy beside it runs past its limit, working in every window; the allocator property fails."
		}
	]
})

export const searchRunawayIsHung = property.exhaust(finite(runaways), {
	box: "a runaway's hang limit and how many limits of CPU it would spend, two shapes",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const ended = yield* searchedOnce(runawayWork(shape), shape.deadline)
			assert.ok(
				Str.startsWith("hung: ")(ended) && Str.includes(": its process tree spent ")(ended),
				`the runaway is hung by the CPU leg its guard read: ${ended}`
			)
		}),
	oracle: {
		kind: "specification",
		name: "a search's case whose process tree spends its hang limit in CPU is hung, however much it yields, and its report names the CPU it spent"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/explore.ts",
			original: `\t\`\${overrunText(hung.overrun)}\${waitedOnText(hung.waitedOn)}\`\n`,
			replacement: '\t""\n',
			why: 'A hung case is reported without the leg its guard read, as it was ("ran past 30s"), so a hang says neither whether the case spent its CPU nor whether it waited on something; the runaway property fails.'
		}
	]
})

export const searchDeadlockIsHung = property.exhaust(finite(deadlocks), {
	box: "a deadlocked case's hang limit and how many limits it waits, two shapes",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const ended = yield* searchedOnce(deadlockedWork(shape), shape.deadline)
			assert.ok(
				Str.startsWith("hung: ")(ended) &&
					Str.includes(": the busiest process of its tree moved ")(ended),
				`the deadlocked case is hung by the stall leg its guard read: ${ended}`
			)
		}),
	oracle: {
		kind: "specification",
		name: "a search's case whose process tree's CPU does not move over a whole hang limit of the time it could have run is hung, and its report names the stall"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/explore.ts",
			original: "Duration.fromInputUnsafe(caseHang).pipe(Duration.toMillis, deadlineBound)",
			replacement:
				"{ ...Duration.fromInputUnsafe(caseHang).pipe(Duration.toMillis, deadlineBound), stall: Infinity }",
			why: "No window of a search's case is ever whole, so a case that waits spends nothing, never reaches its CPU budget, and waits to its end; the deadlock property fails."
		}
	]
})
