import { Effect } from "effect"
import { mutateArgsOf } from "#mutate/commands.ts"
import { EXPECTED_SEED_READS, type SeedRead, type SeedText } from "#runner/run.fixtures.ts"

/** The arguments of a run of `mutate` sampling one mutant of a file, by each seed's text as its `--seed`, or none. */
const SAMPLE_ARGUMENTS: Readonly<Record<SeedText, ReadonlyArray<string>>> = {
	unset: ["f.ts", "--sample", "1"],
	"0": ["f.ts", "--sample", "1", "--seed", "0"],
	"4294967295": ["f.ts", "--sample", "1", "--seed", "4294967295"],
	"0x0": ["f.ts", "--sample", "1", "--seed", "0x0"],
	"0xffffffff": ["f.ts", "--sample", "1", "--seed", "0xffffffff"],
	"0xFFFFFFFF": ["f.ts", "--sample", "1", "--seed", "0xFFFFFFFF"],
	"4294967296": ["f.ts", "--sample", "1", "--seed", "4294967296"],
	"9999999999": ["f.ts", "--sample", "1", "--seed", "9999999999"],
	"0x100000000": ["f.ts", "--sample", "1", "--seed", "0x100000000"],
	"-1": ["f.ts", "--sample", "1", "--seed", "-1"],
	"1.5": ["f.ts", "--sample", "1", "--seed", "1.5"]
}

/**
 * What `mutate` reads of a sample's `--seed` `text` (mutate/commands.ts mutateArgsOf): the seed its sample is drawn by,
 * none where it draws no sample, or that its arguments are refused.
 */
export const sampleSeedReadOf = (text: SeedText): Effect.Effect<SeedRead> =>
	mutateArgsOf(SAMPLE_ARGUMENTS[text]).pipe(
		Effect.map(({ choice }): SeedRead =>
			choice.kind === "sample" ? { kind: "seed", seed: choice.seed } : { kind: "unset" }
		),
		Effect.catchTag("MutatorRefused", (): Effect.Effect<SeedRead> =>
			Effect.succeed({ kind: "refused" })
		)
	)

/**
 * What `mutate` reads of each sample's `--seed`, by the specification: TEST_SEED's grammar (EXPECTED_SEED_READS), the
 * 32-bit word a text writes in decimal or in hexadecimal after `0x` and every other text refused, and a sample that
 * names no seed refused, since its seed is what draws it.
 */
export const EXPECTED_SAMPLE_SEED_READS: Readonly<Record<SeedText, SeedRead>> = {
	...EXPECTED_SEED_READS,
	unset: { kind: "refused" }
}
