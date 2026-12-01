import { Array as Arr, Option } from "effect"
import { type Fraction, fraction, times } from "#chance.fixtures.ts"
import { RISK_TARGET, riskBoundOf } from "#features.ts"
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
				missingOf(run.seen) > riskBoundOf(cases, cases - run.lastNew) ? missed + run.chance : missed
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
	for (let cases = 0; ; cases += 1) {
		if (riskBoundOf(cases, cases - lastNew) <= RISK_TARGET) {
			return cases
		}
		for (const key of notesOf(cases)) {
			if (!seen.has(key)) {
				seen.add(key)
				lastNew = cases + 1
			}
		}
	}
}
