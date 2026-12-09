/**
 * A token's replay (`toolchain-test replay`, runner/run.ts replayToken) answers with everything it opened closed: the
 * pool of one worker it forked for the property its token names, that worker ended, before it answers, inside a scope
 * of the caller's that is still open; a token naming a property its module does not hold forks nothing; and one whose
 * label is no property identity loads no module. Over a planted package whose config and test module say which
 * processes loaded them. And a run's TEST_SEED (givenSeed) names a seed exactly when its text writes a 32-bit word, in
 * decimal or in hexadecimal after `0x`; every other text is refused. Oracles are stated per property.
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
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
	tokenOf
} from "#runner/run.fixtures.ts"
import { replayToken } from "#runner/run.ts"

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
				const { id, token } = tokenOf(replayed)
				const left = yield* Effect.scoped(
					Effect.gen(function* () {
						const { verdict } = yield* replayToken(root, id, token)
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
			original: "\t\t}).pipe(Effect.scoped)\n\t\treturn { id, oracle: property.oracle, verdict }\n",
			replacement:
				"\t\t}).pipe(Effect.orDie)\n\t\treturn { id, oracle: property.oracle, verdict }\n",
			why: "The replay's pool is forked in its caller's scope, so its worker still runs as the replay answers, until that scope closes; the property fails."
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
			file: "packages/testing/src/runner/run.ts",
			original: "Schema.isBetween({ minimum: 0, maximum: 0xffff_ffff })",
			replacement: "Schema.isBetween({ minimum: 0, maximum: 9_999_999_999 })",
			why: "A decimal past 32 bits names a seed outside the space a search's rotating stream is drawn from, as the grammar alone admits it; the property fails."
		}
	]
})
