import { regex } from "arkregex"
import { Config, Effect, Option, Random, Schema, SchemaGetter } from "effect"

/** A run seed: a 32-bit word, the seed space a search's rotating stream is drawn from (random.ts rotatingSeed). */
export const Seed = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0xffff_ffff })).pipe(
	Schema.brand("Seed")
)

export type Seed = typeof Seed.Type

/**
 * A run seed as a person writes it, decimal or hexadecimal after `0x`, decoded into the seed it names; a decimal past
 * 32 bits (4294967296 to 9999999999) is refused, as a text outside the grammar is, never read as another seed. TEST_SEED
 * reads it (givenSeed), and so does the mutator's `--seed`, which draws a `--sample` (mutate/commands.ts).
 */
export const SeedText = Schema.String.check(
	Schema.isPattern(regex("^(0x[0-9a-fA-F]{1,8}|[0-9]{1,10})$"))
).pipe(
	Schema.decodeTo(Seed, { decode: SchemaGetter.transform(Number), encode: SchemaGetter.String() })
)

/**
 * TEST_SEED's seed, which reproduces a run, when it names one: the runner's (runner/cli.ts) and the Vitest
 * integration's (vitest/global-setup.ts), one grammar for both.
 */
export const givenSeed: Effect.Effect<
	Option.Option<Seed>,
	Config.ConfigError | Schema.SchemaError
> = Config.String("TEST_SEED").pipe(
	Config.option,
	Effect.flatMap((given) =>
		given.pipe(Option.map(Schema.decodeEffect(SeedText)), Effect.transposeOption)
	)
)

/** A run seed drawn fresh, for a run whose seeds no key derives and TEST_SEED names none. */
export const drawnSeed: Effect.Effect<Seed> = Random.nextIntBetween(0, 0xffff_ffff).pipe(
	Effect.map((drawn) => Seed.make(drawn))
)
