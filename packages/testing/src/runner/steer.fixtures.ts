import { Array as Arr, Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { array, finite, type Gen, int, map, steered } from "#gen.ts"
import { type Case, type Property, property } from "#property.ts"
import type { Limits } from "#runner/limits.ts"
import { runnerLimits } from "#runner/limits.ts"

/**
 * What the meta-tests of the steered phase (runner/search.ts) share: a lock that opens on magic values, which a
 * steered search climbs one new note at a time; and inner searches whose aims show whose turn each case was.
 */

/** The oracle of an inner search: a lock planted so that only a steered search opens it. */
const lock = {
	kind: "specification",
	name: "a lock planted so that only a steered search opens it"
} as const

/** How many magic values a case begins with, as it notes it. */
type Matched = `${0 | 1 | 2 | 3 | 4 | 5} matched`

const MATCHED: ReadonlyArray<Matched> = [
	"0 matched",
	"1 matched",
	"2 matched",
	"3 matched",
	"4 matched",
	"5 matched"
]

/** How many magic values a lock's progression holds, and the range each is of: five of 0..31. */
const PROGRESSION = { values: 5, range: 32 } as const

/**
 * The step between a progression lock's magic values (progressionLocks): coprime to the range, so its five values are
 * distinct and spread over it, none an end the mutation's lo and hi edits reach at once, and no two alike, so no
 * structural edit that repeats a span climbs for it.
 */
const PROGRESSION_STEP = 13

/**
 * The locks climbs opens: the progressions of five magic values of 0..31 starting at 0 to 3, each the one before plus
 * PROGRESSION_STEP, around the range ([0,13,26,7,20], [1,14,27,8,21], [2,15,28,9,22], [3,16,29,10,23]), which random search
 * begins with once in 33 million cases each.
 */
export const progressionLocks = finite(
	map(int(0, 3), (start) =>
		Array.from(
			{ length: PROGRESSION.values },
			(_, at) => (start + PROGRESSION_STEP * at) % PROGRESSION.range
		)
	)
)

/**
 * How many steered cases a progression lock's climb takes, at most (progressionLocks): the steered budget climbs holds
 * each lock's search to, the climb's bound. The inner search's streams are its identity's ("lock/inner", run seed 0, one
 * lane), so each lock's climb is one count, the same on every run, worker and machine, and a climb past the bound is a
 * red of the steered search, never a case past its CPU.
 *
 * @limitKind measured
 * @owner the steered phase's meta-tests (runner/steer.test.ts climbs)
 * @unit steered cases of one inner search, at most
 * @scope one inner steered search of one progression lock
 * @evidence ~/.cache/toolchain/TOOLCHAIN2-logs/climb-counts-2.jsonl, a line per lock (the run's record
 *   ~/.cache/toolchain-test/runs/3280743723-2933199.json), from `pnpm exec toolchain-test run
 *   src/runner/climb-measure.test.ts` in packages/testing, a one-off property exhausting the four locks that ran climbs'
 *   blind and unbounded steered searches of each and appended each verdict and its CPU (live.ts spentOn); the same over
 *   twelve other locks, ~/.cache/toolchain/TOOLCHAIN2-logs/climb-counts.jsonl (run 55470574-2449178)
 * @observed 2026-11-30 21:21 UTC (twelve locks) and 21:37 UTC (the four)
 * @environment cassowary, Ubuntu 26.04 (Linux 7.0.0-1018-aws) on AWS Graviton3, 64 arm64 CPUs, 247 GiB, load 390 to
 *   450 from other sessions; Node 26.13.1; the toolchain at b683876d
 * @workload each of the four locks' climbs, the first again warm on its worker's retire
 * @result steered cases 6,096, 7,472, 5,136 and 288, the first again 6,096; each blind search unreached after its 38
 *   floor cases. The twelve others: 28,832 for [21,9,2,18,26] (climbs' floor case 27 on toolchain main, past its 60 s
 *   of CPU), 64 to 7,504 for the rest
 * @decision the most of the four, every lock's: one law for the family
 * @revalidate a change to the steered phase, the seeds' picking or the mutation of a tape, which moves a climb
 */
const progressionClimb = 7472

/**
 * The CPU one inner case of a climb's searches may spend, the most measured of any (progressionClimb's runs: 3.95 to
 * 4.19 ms a steered case warm, 5.77 and 6.37 ms a blind case of a worker's first lock, cold).
 *
 * @limitKind measured
 * @owner the steered phase's meta-tests (runner/steer.test.ts climbs)
 * @unit milliseconds of CPU per inner case, the case's process's all (process.cpuUsage less the observer's)
 * @scope one case of a lock's blind or steered search, run in process at one lane
 * @evidence ~/.cache/toolchain/TOOLCHAIN2-logs/climb-counts.jsonl and climb-counts-2.jsonl, each search's CPU over its
 *   cases
 * @observed 2026-11-30 21:21 and 21:37 UTC
 * @environment as progressionClimb's
 * @workload as progressionClimb's, and its twelve other locks
 * @result 6.37 ms the most, the first blind search of a worker's first lock; 3.95 to 4.19 ms every steered one
 * @decision the most measured
 * @revalidate a change to the runner's in-process evaluation of a case (its per-case guard, far past the microseconds
 *   a case of six draws should cost), or another machine
 */
const climbCaseMillis = 6.37

/**
 * How much of its CPU a climbs case may spend beyond what its searches' cases measure: twice, as the package's run budget
 * (test.config.ts testingRunBudget) is twice its measured run.
 *
 * @limitKind derived
 * @owner the steered phase's meta-tests (runner/steer.test.ts climbs)
 * @unit times the measured CPU
 * @scope one climbs case
 * @derivation the package's own margin over a measured run, so one machine's load moves a climb no further than it moves
 *   the run
 * @from test.config.ts testingRunBudget
 */
const climbHeadroom = 2

/**
 * A climbs case's deadline, in milliseconds: its blind search's floor, its steered search's floor and a lock's climb
 * at its bound (progressionClimb), each case at the most a case measured (climbCaseMillis), twice (climbHeadroom). The
 * runner's minute (runner/limits.ts caseDeadlineMillis) held a climb whose steered budget had no bound, so the costliest
 * case's own CPU, near the minute, decided its verdict: floor case 27 of [21,9,2,18,26], 28,832 steered cases, spent 60.3
 * to 61.7 s of it in five gates of lane TEARDOWN (2026-11-30).
 *
 * @limitKind derived
 * @owner the steered phase's meta-tests (runner/steer.test.ts climbs)
 * @unit milliseconds of CPU, and of wall time outside declared waits, per case
 * @scope each climbs case
 * @derivation (2 floors of runnerLimits.floor + progressionClimb) cases × climbCaseMillis × climbHeadroom
 * @from {@link progressionClimb}, {@link climbCaseMillis}, {@link climbHeadroom}, runner/limits.ts runnerLimits floor
 */
export const climbDeadline = Math.ceil(
	(2 * runnerLimits.floor + progressionClimb) * climbCaseMillis * climbHeadroom
)

/** How many of `magic` the drawn values begin with. */
const matchedOf = (magic: ReadonlyArray<number>, drawnValues: ReadonlyArray<number>): number => {
	let matched = 0
	while (matched < magic.length && drawnValues[matched] === magic[matched]) {
		matched += 1
	}
	return matched
}

/**
 * The lock of `magic`: six values of 0..31, which notes how many of the magic values each case begins with, and
 * requires all five.
 */
export const lockOf = (magic: ReadonlyArray<number>): Property =>
	property.explore(array(int(0, 31), { min: 6, max: 6 }), {
		needs: {},
		situations: ["5 matched"],
		check: (_resources, c: Case<Matched>) => (drawnValues) =>
			Effect.sync(() => c.note(Arr.getUnsafe(MATCHED, matchedOf(magic, drawnValues)))),
		oracle: lock,
		kept: [],
		kills: []
	})

/** The runner's limits with a steered budget of `budget`: none, or unbounded, what a lock's climb is held to. */
export const steeredBy = (budget: number): Limits => ({ ...runnerLimits, steered: budget })

/** The steered budget climbs holds a lock's search to: the climb's bound (progressionClimb). */
export const climbLimits = steeredBy(progressionClimb)

/** The requirements of the turns oracle, by their places: a closed vocabulary, as a sampled property's must be. */
const REQUIREMENTS = [
	"r0",
	"r1",
	"r2",
	"r3",
	"r4",
	"r5",
	"r6",
	"r7",
	"r8",
	"r9",
	"r10",
	"r11"
] as const

/** A requirement of the turns oracle. */
type Requirement = (typeof REQUIREMENTS)[number]

/** The most requirements a turns search requires: every one there is. */
const MOST_REQUIRED = REQUIREMENTS.length

/** The requirement at `place`. */
const requirementAt = (place: number): Requirement => Arr.getUnsafe(REQUIREMENTS, place)

/**
 * A drawn turns search: it requires the first `pending` requirements, steers every `window` cases, runs a floor of
 * `floor` cases and a steered budget of `budget`, and its cases reach the requirement they aim at sometimes or never.
 */
type TurnShape = Readonly<{
	pending: number
	window: number
	floor: number
	budget: number
	reaching: boolean
}>

export const turnShapes: Gen<TurnShape> = (source) => ({
	pending: source.draw(int(1, MOST_REQUIRED)),
	window: source.draw(int(1, 8)),
	floor: source.draw(int(1, 8)),
	budget: source.draw(int(0, 40)),
	reaching: source.draw(int(0, 1)) === 1
})

/** A case of a turns search: a value of 0..3, and the requirement whose aim drew it, if one did. */
type Turned = Readonly<{ value: number; aim: Option.Option<number> }>

/** What a turns search's case was aimed at, and whether it reached (noted) that requirement. */
type Seen = Readonly<{ aim: Option.Option<number>; noted: boolean }>

const turnedBy =
	(aim: Option.Option<number>): Gen<Turned> =>
	(source) => ({ value: source.draw(int(0, 3)), aim })

/**
 * A turns search of `shape`, and what each case it checked was aimed at, in the order checked: a case whose turn aims at
 * a requirement is drawn for it, and notes that requirement when it reaches (a value of 0), so a case's turn is what it
 * was drawn for. Every other case is drawn unaimed. Its space is steered, not aimed, so its steered budget is the
 * shape's own, which an aimed space's aims would fix (gen.ts Aimed).
 */
export const turnsOf = (
	shape: TurnShape
): Readonly<{ seen: ReadonlyArray<Seen>; property: Property }> => {
	const seen: Array<Seen> = []
	const places = Array.from({ length: shape.pending }, (_, place) => place)
	return {
		seen,
		property: property.explore(
			steered<Turned, Requirement>((steering) =>
				turnedBy(
					Option.flatMap(steering, (pending) =>
						Arr.findFirst(places, (place) => pending.aimed(requirementAt(place)))
					)
				)
			),
			{
				needs: {},
				situations: Arr.map(places, requirementAt),
				check: (_resources, c: Case<Requirement>) => (drawnCase) =>
					Effect.sync(() => {
						const noted = shape.reaching && drawnCase.value === 0 && Option.isSome(drawnCase.aim)
						seen.push({ aim: drawnCase.aim, noted })
						if (noted) {
							c.noteAll(drawnCase.aim.pipe(Option.toArray, Arr.map(requirementAt)))
						}
					}),
				oracle: { kind: "specification", name: "what each case was aimed at" },
				kept: [],
				kills: []
			}
		)
	}
}

/** The limits of a turns search, run at its witnesses alone: its floor, steered budget and window. */
export const turnLimits = (shape: TurnShape): Limits => ({
	...runnerLimits,
	floor: shape.floor,
	steered: shape.budget,
	window: shape.window,
	deadline: runnerLimits.deadline
})

/** What the turns oracle notes of a stream's windows. */
export type TurnFeature =
	| "more pending than a window holds"
	| "a window holding more cases than are pending"
	| "a requirement reached between windows"
	| "a steered phase of several windows"

/** One window of a stream: what was pending as it began, and each of its cases' aim. */
type Window = Readonly<{
	pending: ReadonlyArray<number>
	aims: ReadonlyArray<Option.Option<number>>
}>

/**
 * A stream's windows, from its cases in order and the requirements reached before it: each window's pending snapshot is
 * what no earlier case reached, and a case reaches the requirement its aim drew it for when it notes it.
 */
export const windowsOf = (
	cases: ReadonlyArray<Seen>,
	width: number,
	pending: number,
	reachedBefore: ReadonlySet<number>
): Readonly<{ windows: ReadonlyArray<Window>; reached: ReadonlySet<number> }> => {
	const reached = new Set(reachedBefore)
	const windows: Array<Window> = []
	for (const chunk of Arr.chunksOf(cases, width)) {
		windows.push({
			pending: Arr.filter(
				Array.from({ length: pending }, (_, place) => place),
				(place) => !reached.has(place)
			),
			aims: Arr.map(chunk, (turned) => turned.aim)
		})
		for (const turned of chunk) {
			if (turned.noted) {
				Option.map(turned.aim, (place) => reached.add(place))
			}
		}
	}
	return { windows, reached }
}

/**
 * Checks one stream's windows of `width` cases against what the runner promises, and returns the features they reached:
 * each case aims at one pending requirement while any is pending and at none after, a window's aims are distinct while
 * it holds no more cases than are pending, and every requirement still pending is aimed at within ⌈pending / width⌉ full
 * windows.
 */
export const turnsKept = (
	windows: ReadonlyArray<Window>,
	width: number
): ReadonlyArray<TurnFeature> =>
	Arr.flatMap(windows, (window, at): ReadonlyArray<TurnFeature> => {
		const { pending } = window
		const aimedAt = Arr.flatMap(window.aims, Option.toArray)
		assert.equal(aimedAt.length, Arr.isReadonlyArrayNonEmpty(pending) ? window.aims.length : 0)
		assert.ok(
			Arr.every(aimedAt, (aim) => Arr.contains(pending, aim)),
			`window ${at} aims at ${Arr.join(Arr.map(aimedAt, String), ",")}, which is not all pending (${Arr.join(Arr.map(pending, String), ",")})`
		)
		assert.deepEqual(Arr.dedupe(aimedAt).length, Math.min(pending.length, window.aims.length))
		const span = Math.ceil(pending.length / width)
		const sweep = windows.slice(at, at + span)
		const swept =
			pending.length > 0 &&
			sweep.length === span &&
			Arr.every(sweep, (later) => later.aims.length === width)
		if (swept) {
			for (const place of pending) {
				const stillPending = Arr.every(sweep, (later) => Arr.contains(later.pending, place))
				assert.ok(
					!stillPending ||
						Arr.some(sweep, (later) => Arr.some(later.aims, (aim) => Option.contains(aim, place))),
					`requirement ${place} pending through ${sweep.length} windows of ${width} and never aimed at`
				)
			}
		}
		const next = windows[at + 1]
		return [
			...(swept && pending.length > width ? ["more pending than a window holds" as const] : []),
			...(pending.length > 0 && window.aims.length > pending.length
				? ["a window holding more cases than are pending" as const]
				: []),
			...(next !== undefined && next.pending.length > 0 && next.pending.length < pending.length
				? ["a requirement reached between windows" as const]
				: [])
		]
	})
