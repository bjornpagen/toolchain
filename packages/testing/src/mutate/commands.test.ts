/**
 * `toolchain-test mutate`'s arguments (mutate/commands.ts mutateArgsOf): a `--sample` is drawn by its `--seed`, read by
 * the runner's grammar of a seed (runner/seed.ts SeedText) as TEST_SEED is, the 32-bit word its text writes in decimal
 * or in hexadecimal after `0x`; every other text is refused, a decimal past 32 bits as a text outside the grammar is,
 * and so is a sample that names no seed. Oracle: the specification, stated in the property.
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { EXPECTED_SAMPLE_SEED_READS, sampleSeedReadOf } from "#mutate/commands.fixtures.ts"
import { property } from "#property.ts"
import { SEED_TEXTS, seedTexts } from "#runner/run.fixtures.ts"

export const aSampleIsDrawnByAThirtyTwoBitSeed = property.exhaust(seedTexts, {
	box: "a --sample with no --seed; the least and the greatest 32-bit seeds, in decimal and in hexadecimal; the least decimal past 32 bits and the greatest the grammar admits; nine hexadecimal digits; a negative; a fraction",
	needs: {},
	situations: SEED_TEXTS,
	check: (_resources, c) => (text) =>
		Effect.gen(function* () {
			c.note(text)
			const read = yield* sampleSeedReadOf(text)
			assert.deepEqual(read, EXPECTED_SAMPLE_SEED_READS[text])
		}),
	oracle: {
		kind: "specification",
		name: "a --sample is drawn by its --seed exactly when the seed's text writes a 32-bit word, in decimal or in hexadecimal after 0x; every other text, and none, is refused"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/mutate/commands.ts",
			original: "Schema.decodeEffect(SeedText)(given)",
			replacement: "Schema.decodeEffect(SeedText)(String(Number(given) % 2 ** 32))",
			why: "A --seed past 32 bits is read as its number modulo 2^32, as chosenOf's mix read every seed before the bound, so --seed 4294967296 draws the sample --seed 0 draws; the property fails."
		},
		{
			file: "packages/testing/src/mutate/commands.ts",
			original: "const seed = Option.fromUndefinedOr(values.seed)",
			replacement: 'const seed = Option.some(values.seed ?? "0")',
			why: "A --sample that names no --seed is drawn by seed 0, a seed no argument named; the property fails on a sample with no --seed."
		},
		{
			file: "packages/testing/src/runner/seed.ts",
			original: "Schema.isBetween({ minimum: 0, maximum: 0xffff_ffff })",
			replacement: "Schema.isBetween({ minimum: 0, maximum: 9_999_999_999 })",
			why: "A decimal past 32 bits names a seed, as the grammar alone admits it, so --seed 4294967296 draws a sample by a seed chosenOf's mix reads as 0; the property fails."
		}
	]
})
