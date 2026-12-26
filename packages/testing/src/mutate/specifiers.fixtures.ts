import {
	Array as Arr,
	Config,
	ConfigProvider,
	Context,
	Effect,
	FileSystem,
	Layer,
	Option,
	Schema
} from "effect"
import { Digest } from "effect/crypto"
import { element, finite, int } from "#gen.ts"
import { property } from "#property.ts"
import { toolchainTestCache } from "#runner/cache-home.ts"
import { digests } from "#runner/cache.fixtures.ts"
import {
	contentHashOf,
	ModuleSyntax,
	moduleSyntax,
	parserIdentity,
	repoPathOf
} from "#runner/closure.ts"
import type { Batch } from "#runner/protocol.ts"
import { specifierKeyOf } from "#runner/specifier-store.ts"
import { childRecordRoot } from "#runner/trace-reading.ts"

/**
 * A mutant's image keeps a toolchain-test cache of its own (specifiers.test.ts), proven by runs of a planted
 * property on pools of their own, some serving a mutant: this module is that property, and the support of the property
 * that leases them.
 */

/** The variable of a worker's environment naming the file the planted case writes what it read to. */
export const READ_FILE = "TOOLCHAIN_TEST_SPECIFIERS_READ_FILE"

/** The planted property's identity, as its pool's workers load it from the testing package's root. */
const PLANTED = "src/mutate/specifiers.fixtures.ts#readsSpecifiers"

/** The module text the planted case reads the specifiers of: no file's, so only a run of this property stores it. */
const TEXT = 'import "./named-by-the-planted-text.ts"\n'

/** What a parse of the planted text reads. */
const PARSED: ReadonlyArray<string> = ["./named-by-the-planted-text.ts"]

/** The path the planted case reads its text under: the store keys a reading by the path's kind. */
const MODULE = Option.getOrThrow(repoPathOf("src/mutate/planted-text.ts"))

/** What a run's workers are started from: the checkout as it is, or serving a mutant. */
type Loads = "unmutated" | "mutant"

/** Two runs one after another, their images open at once: every pair of the loadings. */
export const runPairs = finite((source): readonly [Loads, Loads] => [
	source.draw(element<Loads>(["unmutated", "mutant"])),
	source.draw(element<Loads>(["unmutated", "mutant"]))
])

/** The situation a pair of runs stands for, in the order they ran. */
export const situationOf = ([first, second]: readonly [Loads, Loads]) => {
	if (first === second) {
		return first === "unmutated" ? "two unmutated runs" : "runs of two mutants' images"
	}
	return first === "mutant"
		? "an unmutated run after a mutant's"
		: "a mutant's run after an unmutated one"
}

/** The reading the property leaves in the store a run used, in place of the parse: it names the run that used it. */
export const leftBy = (run: number): ReadonlyArray<string> => [`left after run ${String(run)}`]

/** The planted text's key in a store read by this process's parser (specifier-store.ts specifierKeyOf). */
export const plantedKey = Effect.gen(function* () {
	const parser = yield* parserIdentity
	const content = yield* contentHashOf(new TextEncoder().encode(TEXT))
	return specifierKeyOf(parser, MODULE, content)
})

/**
 * What the planted case writes, as JSON: the specifiers it read of the planted text, where its process keeps
 * toolchain-test's cache (cache-home.ts) and its watched children's records (trace-reading.ts childRecordRoot), and
 * where a program it starts under a cache home of its own would keep its cache (givenHomeOf).
 */
export const ReadJson = Schema.fromJsonString(
	Schema.Struct({
		specifiers: Schema.String.pipe(Schema.Array),
		cache: Schema.String,
		children: Schema.String,
		given: Schema.String
	})
)

/** The cache home the planted case gives a program of its own, beside the file it writes to. */
export const givenHomeOf = (file: string): string => `${file}.home`

/** Whose cache a directory a run's worker named lies in: its forker's, its image's own, or neither. */
export type Place = "forker's" | "own" | "elsewhere"

/**
 * What a run saw and left: what its planted case read of the planted text, whose cache its worker kept its cache and
 * its children's records in, whether a program it gives a cache home keeps its cache under that home, and what its
 * forker's store and its image's own store (none for an image without a cache of its own) held under the text's key as
 * the run ended.
 */
export type Seen = Readonly<{
	read: ReadonlyArray<string>
	places: Readonly<{ cache: Place; children: Place; given: "under its home" | "elsewhere" }>
	forkers: Option.Option<ReadonlyArray<string>>
	own: Option.Option<ReadonlyArray<string>>
}>

/**
 * What each run of a pair must see, where the forker's store is empty as the first begins and the property leaves
 * `leftBy(run)` in the store each run used as it ends: an unmutated run keeps its caches in its forker's and reads
 * what the latest unmutated run before it left in the forker's store, or the text's parse, which it then keeps there;
 * a mutant's run keeps its caches in its image's own, reads the text's parse whatever any store held, keeps it in its
 * image's own store, and leaves the forker's as it was; and a program either gives a cache home keeps its cache under
 * that home.
 */
export const expectedOf = (pair: readonly [Loads, Loads]): ReadonlyArray<Seen> =>
	Arr.mapAccum(pair, Option.none<ReadonlyArray<string>>(), (forkers, loads, run) => {
		if (loads === "mutant") {
			const seen: Seen = {
				read: PARSED,
				places: { cache: "own", children: "own", given: "under its home" },
				forkers,
				own: Option.some(PARSED)
			}
			return [forkers, seen]
		}
		const read = Option.getOrElse(forkers, () => PARSED)
		const seen: Seen = {
			read,
			places: { cache: "forker's", children: "forker's", given: "under its home" },
			forkers: Option.some(read),
			own: Option.none()
		}
		return [Option.some(leftBy(run)), seen]
	})[1]

/**
 * A property planted to read the planted text's specifiers as its process reads every module's (closure.ts
 * moduleSyntax, over the store its process reads), and write them, with where its process keeps its caches and where
 * a program started with its environment and a cache home of its own would keep its cache, to the file READ_FILE
 * names.
 */
export const readsSpecifiers = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: { digest: digests },
	situations: [],
	check:
		({ digest }) =>
		() =>
			Effect.gen(function* () {
				const file = yield* Config.String(READ_FILE)
				const sha = yield* digest
				const content = yield* Effect.provideService(
					contentHashOf(new TextEncoder().encode(TEXT)),
					Digest.Digest,
					sha
				)
				const services = yield* Layer.build(moduleSyntax)
				const syntax = Context.get(services, ModuleSyntax)
				const specifiers = yield* syntax.runtimeSpecifiers(MODULE, content, TEXT)
				const cache = yield* toolchainTestCache
				const given = yield* Effect.provideService(
					toolchainTestCache,
					ConfigProvider.ConfigProvider,
					ConfigProvider.orElse(
						ConfigProvider.fromEnvRecord({ XDG_CACHE_HOME: givenHomeOf(file) }),
						ConfigProvider.fromEnv()
					)
				)
				const fs = yield* FileSystem.FileSystem
				const text = yield* Schema.encodeEffect(ReadJson)({
					specifiers,
					cache,
					children: childRecordRoot(),
					given
				})
				yield* fs.writeFileString(file, text)
			}).pipe(Effect.scoped),
	oracle: {
		kind: "specification",
		name: "a property planted to read a text's specifiers through its process's store and say what it read"
	},
	kept: [],
	kills: []
})

/** The planted property's one case, as a search orders it, at the runner's deadline. */
export const readCase = (deadline: number): Batch => [
	{
		property: PLANTED,
		chooser: { kind: "simplest" },
		drawn: { kind: "unsteered" },
		keep: "nothing",
		sense: { kind: "notes" },
		deadline,
		print: "failing"
	}
]
