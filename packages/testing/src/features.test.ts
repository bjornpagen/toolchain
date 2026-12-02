/**
 * The residual (features.ts residualOf), the risk a search reports from its rotating stream's independent cases:
 *
 * - It counts each situation once per case that noted it, those seen once and twice, and the cases since the last new
 *   one, and knows no risk when no case ran or nothing was noted. Oracle: an independent recount, in order.
 * - Its 95% bound holds at a stop the labels fix: after every run of 1 to 10 cases, over every distribution in the box,
 *   the next case's chance of a situation none reached exceeds the bound with chance at most 5%. Oracle: the
 *   specification, by the exact distribution of each run's seen situations and its last new case.
 * - Its 95% bound holds at a rotating stream's stop, its first case whose bound meets RISK_TARGET: over every box of
 *   situations noted independently, a group of 1 to 48 at a chance of 1/2 to 1/2048 beside up to two of their own, the
 *   stream stops with the next case's chance of a situation none reached above its bound with chance at most 5%.
 *   Oracle: the specification, by the exact chain of the stream's discoveries (features.fixtures.ts stopMissOf).
 * - Its estimate is Good–Turing's: the expectation of the singletons over the cases equals the missing mass one case
 *   earlier, over every sequence of up to 5 cases. Oracle: the identity, by exact enumeration.
 * - A rotating stream (rotatingRounds) runs exactly to the first case after which its bound meets RISK_TARGET, never
 *   before and never past it, its first round at case 0, whether its cases are tallied one by one or summed
 *   up a series at a time, and stops at its first failing case. Its length is a function of its labels alone. Oracle:
 *   the specification, read case by case (features.fixtures.ts rotatingLengthOf).
 */
import { Array as Arr, Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { fraction, plus, times } from "#chance.fixtures.ts"
import {
	BOUND_RUNS,
	groupings,
	labelStreams,
	missesOf,
	NOTED,
	notedCases,
	notesAt,
	RISK_SHAPES,
	type RiskShape,
	rotatingLengthOf,
	sequencesOf,
	stopMissOf,
	summaryOf,
	weightings
} from "#features.fixtures.ts"
import {
	casesToTarget,
	RISK_BOUND_MISS,
	type Risk,
	residualOf,
	riskBoundOf,
	rotatingRounds,
	type TallyBuilder,
	tallyOf
} from "#features.ts"
import { finite, int } from "#gen.ts"
import { type Case, property } from "#property.ts"

export const residualCounts = property.explore(notedCases, {
	needs: {},
	situations: RISK_SHAPES,
	check: (_resources, c: Case<RiskShape>) => (cases) =>
		Effect.sync(() => {
			const tally = tallyOf("independent")
			for (const notes of cases) {
				tally.add(new Set(notes))
			}
			const counts = Arr.map(
				Arr.dedupe(Arr.flatten(cases)),
				(situation) => Arr.filter(cases, (notes) => Arr.contains(notes, situation)).length
			)
			const singletons = Arr.filter(counts, (count) => count === 1).length
			const discovering = Arr.flatMap(cases, (notes, at) =>
				Arr.some(notes, (situation) =>
					Arr.every(Arr.take(cases, at), (earlier) => !Arr.contains(earlier, situation))
				)
					? [at + 1]
					: []
			)
			const lastNew = Option.getOrElse(Arr.last(discovering), () => 0)
			const risk: Risk =
				cases.length === 0
					? { kind: "unknown", why: "no-cases" }
					: counts.length === 0
						? { kind: "unknown", why: "nothing-noted" }
						: {
								kind: "estimated",
								estimate: singletons / cases.length,
								bound: riskBoundOf(discovering.length, cases.length - lastNew)
							}
			c.note(
				risk.kind === "unknown"
					? risk.why === "no-cases"
						? "no cases"
						: "nothing noted"
					: singletons === 0
						? "saturated"
						: "seen once"
			)
			const residual = residualOf(tally.tally())
			assert.deepEqual(
				{
					cases: residual.cases,
					observed: residual.observed,
					singletons: residual.singletons,
					doubletons: residual.doubletons,
					sinceNew: residual.sinceNew,
					risk: residual.risk,
					estimated: Option.isSome(residual.unseen)
				},
				{
					cases: cases.length,
					observed: counts.length,
					singletons,
					doubletons: Arr.filter(counts, (count) => count === 2).length,
					sinceNew: cases.length - lastNew,
					risk,
					estimated: risk.kind === "estimated"
				}
			)
		}),
	oracle: {
		kind: "second-implementation",
		name: "an independent recount of the cases that noted each situation, in order"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/features.ts",
			original: "\tconst doubletons = Arr.filter(counts, (count) => count === 2).length",
			replacement: "\tconst doubletons = Arr.filter(counts, (count) => count >= 2).length",
			why: "Every situation seen twice or more counts as a doubleton, not only those seen exactly twice; the recount property fails."
		}
	]
})

export const residualBound = property.exhaust(finite(weightings), {
	box: "every distribution of one situation a case over 1 to 4 situations, each weighted 1 to 4, after each of 1 to 10 cases",
	needs: {},
	situations: [],
	check: () => (weights) =>
		Effect.sync(() => {
			for (const [at, missed] of missesOf(weights, BOUND_RUNS).entries()) {
				assert.ok(
					missed <= RISK_BOUND_MISS,
					`after ${at + 1} cases the bound is exceeded with chance ${missed}`
				)
			}
		}),
	oracle: {
		kind: "specification",
		name: "the chance the bound is exceeded, by the exact distribution of each run's seen situations and its last new case"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/features.ts",
			original: "\tsinceNew === 0 ? 1 : 1 - riskShareOf(discoveries) ** (1 / sinceNew)",
			replacement: "\tsinceNew === 0 ? 1 : (1 - riskShareOf(discoveries) ** (1 / sinceNew)) / 2",
			why: "The risk's 95% bound is half what it is, so it is exceeded more often than one run in twenty; the bound property fails."
		}
	]
})

export const residualBoundAtTheStop = property.exhaust(finite(groupings), {
	box: "every rotating stream over a group of 1 to 48 situations, each noted independently at a chance of 1/2 to 1/2048, alone or beside 1 or 2 situations at 1/2, 1/64 or 1/1024, stopped at its first case whose bound meets RISK_TARGET",
	needs: {},
	situations: [],
	check: () => (groups) =>
		Effect.sync(() => {
			const missed = stopMissOf(groups)
			assert.ok(missed <= RISK_BOUND_MISS, `the stream stops past its bound with chance ${missed}`)
		}),
	oracle: {
		kind: "specification",
		name: "the chance the bound is exceeded at the stream's stop, by the exact chain of its discoveries"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/features.ts",
			original: "\tRISK_BOUND_MISS / ((discoveries + 1) * (discoveries + 2))",
			replacement: "\tRISK_BOUND_MISS",
			why: "Every stretch spends the whole miss, as a stream of one length fixed in advance could: a stream whose discoveries each leave the chance of something new just above the target misses at each, so it stops past its bound more often than one run in twenty; the stopping-bound property fails."
		},
		{
			file: "packages/testing/src/features.ts",
			original: "\tRISK_BOUND_MISS / ((discoveries + 1) * (discoveries + 2))",
			replacement: "\tRISK_BOUND_MISS / (discoveries + 1)",
			why: "The shares are harmonic, whose sum over the discoveries grows past the miss: a stream of many discoveries stops past its bound more often than one run in twenty; the stopping-bound property fails."
		}
	]
})

export const goodTuring = property.exhaust(
	finite((source) => ({
		n: source.draw(int(1, 5)),
		weights: Arr.map(NOTED, () => source.draw(int(1, 3)))
	})),
	{
		box: "every sequence of up to 5 cases over 3 situations, under every weighting by 1 to 3",
		needs: {},
		situations: [],
		check:
			() =>
			({ n, weights }) =>
				Effect.sync(() => {
					const total = BigInt(Arr.reduce(weights, 0, (sum, weight) => sum + weight))
					const expectedRisk = Arr.reduce(
						sequencesOf(n, weights),
						fraction(0n, 1n),
						(sum, [sequence, chance]) => {
							const tally = tallyOf("independent")
							for (const situation of sequence) {
								tally.add(new Set([Arr.getUnsafe(NOTED, situation)]))
							}
							const { risk } = residualOf(tally.tally())
							assert.equal(risk.kind, "estimated", "every case notes a situation")
							const estimate = risk.kind === "estimated" ? risk.estimate : Number.NaN
							return plus(sum, times(chance, fraction(BigInt(Math.round(estimate * n)), BigInt(n))))
						}
					)
					const missingMass = Arr.reduce(
						sequencesOf(n - 1, weights),
						fraction(0n, 1n),
						(sum, [sequence, chance]) =>
							plus(
								sum,
								times(
									chance,
									fraction(
										BigInt(
											Arr.reduce(weights, 0, (mass, weight, situation) =>
												Arr.contains(sequence, situation) ? mass : mass + weight
											)
										),
										total
									)
								)
							)
					)
					assert.deepEqual(expectedRisk, missingMass)
				}),
		oracle: {
			kind: "universal",
			name: "Good–Turing: E[singletons(n)]/n equals E[missing mass(n − 1)], by exact enumeration"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/features.ts",
				original: "\t\t\t\t\t\testimate: singletons / tally.cases,",
				replacement: "\t\t\t\t\t\testimate: singletons / (tally.cases + 1),",
				why: "The risk's estimate divides the singletons by one case more than ran; the Good–Turing property fails."
			}
		]
	}
)

/** What a drawn label stream reaches, as the rotating-stream property notes it. */
type StreamShape =
	| "nothing noted"
	| "an arrival in the opening round"
	| "an arrival after the opening round"
	| "an arrival past the stop"
	| "a failure before the stop"

export const rotatingStreamRunsToItsBound = property.explore(labelStreams, {
	needs: {},
	situations: [
		"nothing noted",
		"an arrival in the opening round",
		"an arrival after the opening round",
		"an arrival past the stop",
		"a failure before the stop"
	],
	check: (_resources, c: Case<StreamShape>) => (stream) =>
		Effect.gen(function* () {
			const length = rotatingLengthOf((index) => notesAt(stream, index))
			const opening = casesToTarget(0, 0)
			const failing = Option.filter(stream.failsAt, (at) => at < length)
			if (stream.arrivals.length === 0) {
				c.note("nothing noted")
			}
			for (const at of stream.arrivals) {
				if (at < opening) {
					c.note("an arrival in the opening round")
				} else if (at < length) {
					c.note("an arrival after the opening round")
				} else {
					c.note("an arrival past the stop")
				}
			}
			if (Option.isSome(failing)) {
				c.note("a failure before the stop")
			}
			/** A stream's run: the rounds asked, each case tallied by `add`, through the first failing case. */
			const ran = (
				add: (tally: TallyBuilder<"independent">, from: number, count: number) => void
			) =>
				Effect.gen(function* () {
					const tally = tallyOf("independent")
					const starts: Array<number> = []
					const found = yield* rotatingRounds(tally, (from, count) =>
						Effect.sync(() => {
							starts.push(from)
							const fails = Option.filter(stream.failsAt, (at) => at >= from && at < from + count)
							add(
								tally,
								from,
								Option.match(fails, { onNone: () => count, onSome: (at) => at - from })
							)
							return fails
						})
					)
					return { cases: tally.tally().cases, opensAtZero: starts[0] === 0, found }
				})
			const oneByOne = yield* ran((tally, from, count) => {
				for (let index = from; index < from + count; index += 1) {
					tally.add(notesAt(stream, index))
				}
			})
			const summed = yield* ran((tally, from, count) => {
				tally.addCases(count, summaryOf(stream, from, count))
			})
			const expected = {
				cases: Option.getOrElse(failing, () => length),
				opensAtZero: true,
				found: failing
			}
			assert.deepEqual({ oneByOne, summed }, { oneByOne: expected, summed: expected })
		}),
	oracle: {
		kind: "specification",
		name: "the first count of cases after which riskBoundOf, read case by case, is at most RISK_TARGET, or the first failing case before it"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/features.ts",
			original:
				"\t\t\tconst found = yield* round(cases, count)\n\t\t\tif (Option.isSome(found)) {\n\t\t\t\treturn found\n\t\t\t}\n",
			replacement: "\t\t\treturn yield* round(cases, count)\n",
			why: "The stream stops after its opening round, whatever it reached there: a stream that reached something new runs short of its bound; the rotating-stream property fails."
		},
		{
			file: "packages/testing/src/features.ts",
			original:
				"\t\t\tconst found = yield* round(cases, count)\n\t\t\tif (Option.isSome(found)) {\n\t\t\t\treturn found\n\t\t\t}\n",
			replacement:
				"\t\t\tconst found = yield* round(cases, count)\n\t\t\tif (Option.isSome(found)) {\n\t\t\t\treturn Option.none()\n\t\t\t}\n",
			why: "A stream that stops at a failing case reports none: its failure is dropped and its search passes; the rotating-stream property fails."
		},
		{
			file: "packages/testing/src/features.ts",
			original: "\tMath.max(0, stretchOf(discoveries) - sinceNew)",
			replacement: "\tMath.max(0, stretchOf(0) - sinceNew)",
			why: "A round's count reads the stretch of a stream that discovered nothing, so a stream that reached something new stops short of its bound; the rotating-stream property fails."
		},
		{
			file: "packages/testing/src/features.ts",
			original: "\tMath.max(0, stretchOf(discoveries) - sinceNew)",
			replacement: "\tMath.max(0, stretchOf(discoveries) - sinceNew + 1)",
			why: "Each round runs one case past the first whose bound meets the target, so a stream runs past its bound; the rotating-stream property fails."
		},
		{
			file: "packages/testing/src/features.ts",
			original: "\t\t\tif (lastNew === cases) {",
			replacement: "\t\t\tif (lastNew > 0) {",
			why: "Every case after the first discovery counts as one, so a stream tallied case by case runs past its bound; the rotating-stream property fails."
		},
		{
			file: "packages/testing/src/features.ts",
			original: "\t\t\tdiscoveries += places.size",
			replacement: "\t\t\tdiscoveries += Math.min(places.size, 1)",
			why: "A series' summary counts at most one discovery however many of its cases made one, so a stream summed up a series at a time stops before one tallied case by case; the rotating-stream property fails."
		},
		{
			file: "packages/testing/src/features.ts",
			original: "\t\t\t\t\tlastNew = Math.max(lastNew, cases + first + 1)",
			replacement: "\t\t\t\t\tlastNew = Math.max(lastNew, cases + first)",
			why: "A series' summary places each new key one case early, so a stream summed up a series at a time stops a case before one tallied case by case; the rotating-stream property fails."
		}
	]
})
