/**
 * A token's replay (`toolchain-test replay`, runner/run.ts replayToken) answers with everything it opened closed: the
 * pool of one worker it forked for the property its token names, that worker ended, before it answers, inside a scope
 * of the caller's that is still open; a token naming a property its module does not hold forks nothing; and one whose
 * label is no property identity loads no module. Over a planted package whose config and test module say which
 * processes loaded them. And a run's TEST_SEED (runner/seed.ts givenSeed, which the Vitest integration's setup reads
 * too) names a seed exactly when its text writes a 32-bit word, in decimal or in hexadecimal after `0x`; every other
 * text is refused. And a run (runPackage) looks each property's timeline up once by its label and reads each pool's
 * whole usage once, counted as calls in its process (calls.ts), so the work of its timelines is linear in its
 * properties. Oracles are stated per property.
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { callCounting } from "#calls.ts"
import { element, finite } from "#gen.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	EXPECTED_SEED_READS,
	expectedLeftOf,
	leftOf,
	plantedReplayRoot,
	REPLAYED,
	replayedTokens,
	SEED_TEXTS,
	seedReadOf,
	seedTexts,
	timelineWorkOf,
	tokenOf
} from "#runner/run.fixtures.ts"
import { replayToken } from "#runner/run.ts"
import { countedRunRoot } from "#runner/runs.fixtures.ts"

export const aReplayHoldsNothingPastItsAnswer = property.exhaust(replayedTokens, {
	box: "a token naming a planted package's property, one naming a property its module does not hold, and one whose label is the module's path alone",
	needs: { directory: Scratch.dir },
	situations: REPLAYED,
	check:
		({ directory }, c) =>
		(replayed) =>
			Effect.gen(function* () {
				c.note(replayed)
				const planted = yield* directory
				const root = yield* plantedReplayRoot(planted)
				const { label, token } = tokenOf(replayed)
				const left = yield* Effect.scoped(
					Effect.gen(function* () {
						const { verdict } = yield* replayToken(root, label, token)
						return {
							verdict: verdict.kind === "failed" ? verdict.finding.kind : verdict.kind,
							...(yield* leftOf(root))
						}
					})
				)
				assert.deepEqual(left, expectedLeftOf(replayed))
			}),
	oracle: {
		kind: "specification",
		name: "a replay answers with the pool it forked closed and its worker ended, inside its caller's open scope; a stale token forks nothing, and one that is no property identity loads no module"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/run.ts",
			original:
				"\t\t}).pipe(Effect.scoped)\n\t\treturn { label, oracle: property.oracle, verdict }\n",
			replacement:
				"\t\t}).pipe(Effect.provideServiceEffect(Scope.Scope, Scope.make()))\n\t\treturn { label, oracle: property.oracle, verdict }\n",
			why: "The replay's pool is forked in a scope nothing closes, as it was forked in its caller's scope before, so its worker still runs as the replay answers; the property fails."
		},
		{
			file: "packages/testing/src/runner/run.ts",
			original: "\t\tconst pointed = pointedOf(named.id)\n",
			replacement:
				'\t\tconst pointed = Option.some({ module: Str.replace(/#.*/, "")(named.id), name: "", key: Option.none() })\n',
			why: "A label that is no property identity is read as a module's path, as a command's argument is, so the replay imports the module it names before it finds no property there; the property fails."
		}
	]
})

export const aSeedTextNamesAThirtyTwoBitSeed = property.exhaust(seedTexts, {
	box: "TEST_SEED unset; the least and the greatest 32-bit seeds, in decimal and in hexadecimal; the least decimal past 32 bits and the greatest the grammar admits; nine hexadecimal digits; a negative; a fraction",
	needs: {},
	situations: SEED_TEXTS,
	check: (_resources, c) => (text) =>
		Effect.gen(function* () {
			c.note(text)
			const read = yield* seedReadOf(text)
			assert.deepEqual(read, EXPECTED_SEED_READS[text])
		}),
	oracle: {
		kind: "specification",
		name: "TEST_SEED names a seed exactly when its text writes a 32-bit word, in decimal or in hexadecimal after 0x; every other text is refused"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/seed.ts",
			original: "Schema.isBetween({ minimum: 0, maximum: 0xffff_ffff })",
			replacement: "Schema.isBetween({ minimum: 0, maximum: 9_999_999_999 })",
			why: "A decimal past 32 bits names a seed outside the space a search's rotating stream is drawn from, as the grammar alone admits it; the property fails."
		}
	]
})

export const aRunLooksEachTimelineUpOnce = property.exhaust(
	finite((source) => source.draw(element([1, 4]))),
	{
		box: "a package of 1 or of 4 modules, each one property of two values that reads a run need's value (runner/runs.fixtures.ts countedRunRoot), every property on workers of one kind, so on one pool, run whole",
		needs: { calls: callCounting, directory: Scratch.dir },
		situations: [],
		check:
			({ directory }) =>
			(modules) =>
				Effect.gen(function* () {
					const scratch = yield* directory
					const root = yield* countedRunRoot(scratch, modules)
					const work = yield* timelineWorkOf(root)
					assert.deepEqual(work, {
						verdicts: Array.from({ length: modules }, () => "exhausted" as const),
						lookups: modules,
						reads: 1
					})
				}),
		oracle: {
			kind: "specification",
			name: "a run looks each property's timeline up once by its label and reads its pool's whole usage once, however many properties the pool runs, so the work of its timelines is linear in them"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/run.ts",
				original: "\t\t\t\t\t\tconst timeline = yield* pool.timeline(label)\n",
				replacement:
					"\t\t\t\t\t\tconst timeline = yield* Effect.andThen(pool.usage, pool.timeline(label))\n",
				why: "Each property's search's end reads its pool's whole usage again before it looks its timeline up, the snapshot of every property's usage a run took for each before 14be2447, so a pool of 4 properties reads it 5 times, quadratic work in its properties; the property fails."
			}
		]
	}
)
