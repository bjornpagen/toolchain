import { Array as Arr, Option } from "effect"
import { type Fraction, fraction, times } from "#chance.fixtures.ts"
import { casesToTarget, RISK_TARGET, riskBoundOf } from "#features.ts"
import { array, element, type Gen, int, option } from "#gen.ts"

/**
 * What the residual's properties (features.ts) share: the situations their cases note, and the exact distributions they
 * judge the residual's bound and its Good–Turing identity against.
 */

/** The situations a residual test's cases note. */
const SITUATIONS = ["a", "b", "c", "d", "e"] as const

/** Up to twelve cases, each noting up to three of the situations. */
export const notedCases: Gen<ReadonlyArray<ReadonlyArray<string>>> = array(
	array(element(SITUATIONS), { min: 0, max: 3 }),
	{ min: 0, max: 12 }
)

/** The situations of the Good–Turing identity's space, each noted by a case with the chance its weight gives. */
export const NOTED = ["x", "y", "z"] as const

/** What a residual's risk can be, as the residual test notes it. */
export const RISK_SHAPES = ["no cases", "nothing noted", "saturated", "seen once"] as const

export type RiskShape = (typeof RISK_SHAPES)[number]

/** How many cases the bound's box runs to. */
export const BOUND_RUNS = 10

/** Every distribution of one situation a case over 1 to 4 situations, each weighted 1 to 4. */
export const weightings: Gen<ReadonlyArray<number>> = (source) =>
	Array.from({ length: source.draw(int(1, 4)) }, () => source.draw(int(1, 4)))

/** How many discoveries a run of one situation a case made: one per situation it reached, the bits of its mask. */
const discoveriesOf = (seen: number): number => {
	let discoveries = 0
	for (let rest = seen; rest !== 0; rest &= rest - 1) {
		discoveries += 1
	}
	return discoveries
}

/**
 * For each run of 1 to `most` cases, each noting one situation drawn with the chance its weight gives, the chance that
 * the next case reaches a situation none reached with a chance above the residual's bound: the bound's miss. It is
 * computed exactly over the distribution of each run's seen situations, as a bit mask, and its last new case, which
 * are all the bound and the missing mass depend on.
 */
export const missesOf = (weights: ReadonlyArray<number>, most: number): ReadonlyArray<number> => {
	const total = Arr.reduce(weights, 0, (sum, weight) => sum + weight)
	const missingOf = (seen: number) =>
		Arr.reduce(weights, 0, (mass, weight, situation) =>
			(seen & (1 << situation)) === 0 ? mass + weight / total : mass
		)
	let runs = new Map<string, Readonly<{ seen: number; lastNew: number; chance: number }>>([
		["0:0", { seen: 0, lastNew: 0, chance: 1 }]
	])
	const misses: Array<number> = []
	for (let cases = 1; cases <= most; cases += 1) {
		const next = new Map<string, Readonly<{ seen: number; lastNew: number; chance: number }>>()
		for (const run of runs.values()) {
			for (const [situation, weight] of weights.entries()) {
				const bit = 1 << situation
				const seen = run.seen | bit
				const lastNew = (run.seen & bit) === 0 ? cases : run.lastNew
				const key = `${seen}:${lastNew}`
				next.set(key, {
					seen,
					lastNew,
					chance: (next.get(key)?.chance ?? 0) + (run.chance * weight) / total
				})
			}
		}
		runs = next
		misses.push(
			Arr.reduce(Arr.fromIterable(runs.values()), 0, (missed, run) =>
				missingOf(run.seen) > riskBoundOf(discoveriesOf(run.seen), cases - run.lastNew)
					? missed + run.chance
					: missed
			)
		)
	}
	return misses
}

/** Every sequence of `length` situations of NOTED, each with its chance under `weights`. */
export const sequencesOf = (
	length: number,
	weights: ReadonlyArray<number>
): ReadonlyArray<readonly [ReadonlyArray<number>, Fraction]> => {
	const total = BigInt(Arr.reduce(weights, 0, (sum, weight) => sum + weight))
	let sequences: ReadonlyArray<readonly [ReadonlyArray<number>, Fraction]> = [
		[[], fraction(1n, 1n)]
	]
	for (let step = 0; step < length; step += 1) {
		sequences = Arr.flatMap(sequences, ([sequence, chance]) =>
			Arr.map(
				weights,
				(weight, situation) =>
					[Arr.append(sequence, situation), times(chance, fraction(BigInt(weight), total))] as const
			)
		)
	}
	return sequences
}

/** The features a drawn label stream's cases note, each at the one case it arrives at. */
const ARRIVING = ["a", "b", "c", "d"] as const

/**
 * A rotating stream's labels, as a drawn shape: the case each of up to four features first and only appears at, 0 to
 * 3,000, so a stream reaches something new in its opening round, after it, or past where it stops, and notes nothing
 * when none arrives; and the case its property fails at, if any.
 */
export type LabelStream = Readonly<{
	arrivals: ReadonlyArray<number>
	failsAt: Option.Option<number>
}>

/** Label streams of up to four arrivals, each at a case 0 to 3,000, failing at a case 0 to 4,000 or never. */
export const labelStreams: Gen<LabelStream> = (source) => ({
	arrivals: source.draw(array(int(0, 3000), { min: 0, max: 4 })),
	failsAt: source.draw(option(int(0, 4000)))
})

/** The features a stream's case `index` notes: each whose arrival it is. */
export const notesAt = (stream: LabelStream, index: number): ReadonlySet<string> =>
	new Set(
		Arr.flatMap(stream.arrivals, (at, feature) =>
			at === index ? [Arr.getUnsafe(ARRIVING, feature)] : []
		)
	)

/**
 * What a series of a stream's `count` cases from `from` sums up to, as a series' summary gives it (runner/series.ts):
 * each feature noted in it, how many of its cases noted it (one) and its place among them.
 */
export const summaryOf = (
	stream: LabelStream,
	from: number,
	count: number
): ReadonlyArray<readonly [key: string, count: number, first: number]> =>
	Arr.flatMap(stream.arrivals, (at, feature) =>
		at >= from && at < from + count
			? [[Arr.getUnsafe(ARRIVING, feature), 1, at - from] as const]
			: []
	)

/**
 * How many cases a rotating stream whose case i notes `notesAt(i)` runs, by the specification read case by case: the
 * first count of cases after which the bound its residual line prints, riskBoundOf over the cases and those since the
 * last that reached a key none before it had, is at most RISK_TARGET.
 */
export const rotatingLengthOf = (notesOf: (index: number) => ReadonlySet<string>): number => {
	const seen = new Set<string>()
	let lastNew = 0
	let discoveries = 0
	for (let cases = 0; ; cases += 1) {
		if (riskBoundOf(discoveries, cases - lastNew) <= RISK_TARGET) {
			return cases
		}
		for (const key of notesOf(cases)) {
			if (!seen.has(key)) {
				seen.add(key)
				lastNew = cases + 1
			}
		}
		if (lastNew === cases + 1) {
			discoveries += 1
		}
	}
}

/**
 * A generator of a stopping-bound box: groups of situations, each of `count` situations that a case notes each
 * independently with chance `chance`, so a case can reach several at once, and a discovery can leave the chance of
 * reaching something new barely lower than it was, the case the bound's union over discoveries pays for.
 */
export type Group = Readonly<{ count: number; chance: number }>

/** The counts of situations a stopping-bound group holds. */
export const GROUP_COUNTS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48] as const

/** The chances with which a case notes each situation of a stopping-bound group. */
export const GROUP_CHANCES = [1 / 2, 1 / 8, 1 / 32, 1 / 128, 1 / 512, 1 / 2048] as const

/** What a stopping-bound box holds beside its first group: nothing, or a few situations of their own chances. */
const SECOND_GROUPS = [
	[],
	[{ count: 1, chance: 1 / 2 }],
	[{ count: 1, chance: 1 / 64 }],
	[{ count: 1, chance: 1 / 1024 }],
	[{ count: 2, chance: 1 / 64 }]
] as const satisfies ReadonlyArray<ReadonlyArray<Group>>

/** Every box of one group of GROUP_COUNTS situations at a chance of GROUP_CHANCES, beside each of SECOND_GROUPS. */
export const groupings: Gen<ReadonlyArray<Group>> = (source) => [
	{ count: source.draw(element(GROUP_COUNTS)), chance: source.draw(element(GROUP_CHANCES)) },
	...source.draw(element(SECOND_GROUPS))
]

/** The chance that each of `unseen` situations noted with chance `chance` is reached by `reached` of them, for each. */
const binomialOf = (unseen: number, chance: number): ReadonlyArray<number> => {
	const chances = [(1 - chance) ** unseen]
	for (let reached = 0; reached < unseen; reached += 1) {
		chances.push(
			(Arr.getUnsafe(chances, reached) * (unseen - reached) * chance) /
				((reached + 1) * (1 - chance))
		)
	}
	return chances
}

/**
 * The chance that a rotating stream over `groups` stops with its residual's bound exceeded: that at its stop the next
 * case reaches a situation none reached with a chance above the bound its line prints. Computed exactly over the
 * stream's discoveries, which are all its stop and its bound depend on: after the d-th discovery, with `unseen`
 * situations of each group still unreached, the stream stops if the stretch casesToTarget(d, 0) reaches nothing new,
 * chance (1 − p)^stretch where p is the chance a case reaches something new, exceeding the bound there exactly when
 * p > riskBoundOf(d, stretch); otherwise its next discovery's first case reaches each group's new situations as a case
 * that reaches some new one does, whenever it comes, its cases being independent.
 */
export const stopMissOf = (groups: ReadonlyArray<Group>): number => {
	const reach = (unseen: ReadonlyArray<number>, discoveries: number): number => {
		const missesNothing = Arr.reduce(
			unseen,
			1,
			(chance, count, group) => chance * (1 - Arr.getUnsafe(groups, group).chance) ** count
		)
		const p = 1 - missesNothing
		if (p === 0) {
			return 0
		}
		const stretch = casesToTarget(discoveries, 0)
		const stops = missesNothing ** stretch
		const exceeded = p > riskBoundOf(discoveries, stretch) ? stops : 0
		const outcomes = Arr.reduce(
			unseen,
			[{ left: [] as ReadonlyArray<number>, chance: 1 }],
			(partial, count, group) =>
				Arr.flatMap(partial, ({ left, chance }) =>
					Arr.map(binomialOf(count, Arr.getUnsafe(groups, group).chance), (reached, k) => ({
						left: [...left, count - k],
						chance: chance * reached
					}))
				)
		)
		const onward = Arr.reduce(outcomes, 0, (sum, { left, chance }) =>
			Arr.every(left, (count, group) => count === Arr.getUnsafe(unseen, group))
				? sum
				: sum + (chance / p) * reachOf(left, discoveries + 1)
		)
		return exceeded + (1 - stops) * onward
	}
	const memo = new Map<string, number>()
	const reachOf = (unseen: ReadonlyArray<number>, discoveries: number): number => {
		const key = `${Arr.join(
			Arr.map(unseen, (count) => `${count}`),
			","
		)}:${discoveries}`
		const known = memo.get(key)
		if (known !== undefined) {
			return known
		}
		const missed = reach(unseen, discoveries)
		memo.set(key, missed)
		return missed
	}
	return reachOf(
		Arr.map(groups, (group) => group.count),
		0
	)
}
