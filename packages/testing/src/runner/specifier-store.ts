import { Config, Effect, Option, Schema, String as Str } from "effect"
import { toolchainTestCache } from "#runner/cache-home.ts"

/**
 * What each module text loads at run time (closure.ts ModuleSyntax), kept on disk by the text's content, so a process
 * that meets a text an earlier process read takes its specifiers from the store and never starts TypeScript's native
 * parser for it (syntax.ts: a compiler process of 26 threads for the run's life). A run reads its whole closure, every
 * module its test modules load, so every `toolchain-test` process started one: on 2026-12-10 ~02:15 UTC, 107 of them
 * ran beside 107 runs (~2,800 threads), each having parsed texts that every earlier run had parsed already. Where every
 * text of a run's closure is in the store, the run starts no parser at all.
 *
 * An entry's key is the SHA-256 of the parser's identity (TypeScript's version), the text's kind (its file's
 * extension, which the parse reads as TS, TSX, JS or JSX) and the text's own SHA-256, so a text is read once for every
 * path, checkout and repository that holds it, and a new parser reads every text again. Its value is the specifiers in
 * the order the text names them, as JSON. An entry is written whole beside its place, then renamed onto it, so a reader
 * finds a whole entry or none; a value that is no list of strings is read as none, and read again.
 */

/** An entry the store could not read or write: none read, the text parsed instead; none written, parsed again later. */
class StoreUnavailable extends Schema.TaggedError<
	StoreUnavailable,
	{ readonly brand: unique symbol }
>()("StoreUnavailable", { cause: Schema.Defect() }) {}

/** The store's layout and reading's version: a change to what a reading keeps names a new store. */
const SPECIFIER_STORE = "specifiers-v1"

/** The store of specifiers in `cache` (toolchain-test's cache directory). */
const specifierStoreIn = (cache: string): string => `${cache}/${SPECIFIER_STORE}`

/**
 * The variable by which a process's starter names the store the process reads in place of toolchain-test's own. An
 * entry's key holds the text and the parser, never the code that reads the parse (closure.ts), so a process that runs
 * a mutant of that code would keep its mutant's reading under the key every later process takes the text by: a worker
 * started from an image that holds a mutant is given a store of that image's own (mutate/pool.ts Specifiers), and it is
 * a worker variable (runner/environment.ts), so every pool such a worker starts hands it on to its own workers.
 */
export const specifiersVariable = "TOOLCHAIN_TEST_SPECIFIERS"

/** The store this process reads: the one its starter named (specifiersVariable), or toolchain-test's own. */
export const specifierStoreHere = Effect.all([
	toolchainTestCache,
	Config.option(Config.String(specifiersVariable))
]).pipe(Effect.map(([cache, named]) => Option.getOrElse(named, () => specifierStoreIn(cache))))

/** An entry's key: the hex SHA-256 of the parser's identity, the text's kind and the text's own hash. */
export const specifierKeyOf = (parser: string, module: string, content: string): string =>
	process
		.getBuiltinModule("node:crypto")
		.createHash("sha256")
		.update(`${parser}\0${kindOf(module)}\0${content}`)
		.digest("hex")

/** A module's kind as the parser reads it: its file's extension, or none. */
const kindOf = (module: string): string => {
	const name = Option.match(Str.lastIndexOf("/")(module), {
		onNone: () => module,
		onSome: (slash) => Str.slice(slash + 1)(module)
	})
	return Option.match(Str.lastIndexOf(".")(name), {
		onNone: () => "",
		onSome: (dot) => Str.slice(dot)(name)
	})
}

/** An entry's value: the specifiers, in order, as JSON. */
const Entry = Schema.fromJsonString(Schema.String.pipe(Schema.Array))

/** An entry's file in the store: `<store>/<first two hex digits>/<key>.json`, so a directory holds 1/256 of them. */
const entryOf = (store: string, key: string): string =>
	`${store}/${Str.slice(0, 2)(key)}/${key}.json`

/** The specifiers an entry holds, or none for an entry that is absent or holds no list of strings. */
export const storedSpecifiers = (
	store: string,
	key: string
): Effect.Effect<Option.Option<ReadonlyArray<string>>> =>
	Effect.try({
		try: () => process.getBuiltinModule("node:fs").readFileSync(entryOf(store, key), "utf8"),
		catch: (cause) => StoreUnavailable.make({ cause })
	}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Entry)), Effect.option)

/**
 * Writes an entry: whole, beside its place (a name of this process's), then renamed onto it. A write that fails leaves
 * the store as it was, so a later process parses the text again; it is never this process's failure.
 */
export const storeSpecifiers = (
	store: string,
	key: string,
	specifiers: ReadonlyArray<string>
): Effect.Effect<void> =>
	Schema.encodeEffect(Entry)(specifiers).pipe(
		Effect.flatMap((text) =>
			Effect.try({
				try: () => {
					const fs = process.getBuiltinModule("node:fs")
					const entry = entryOf(store, key)
					const beside = `${entry}.${process.pid}`
					fs.mkdirSync(`${store}/${Str.slice(0, 2)(key)}`, { recursive: true })
					fs.writeFileSync(beside, text)
					fs.renameSync(beside, entry)
				},
				catch: (cause) => StoreUnavailable.make({ cause })
			})
		),
		Effect.ignore
	)
