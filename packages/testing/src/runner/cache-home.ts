import { Config, ConfigProvider, Effect, Option, Schema } from "effect"

/**
 * The variable by which a process's starter names the directory the process keeps toolchain-test's cache in, in place
 * of the one under its cache home. What the cache holds is keyed by what was run and never by the code that ran it (a
 * verdict by its property's closure, a module's specifiers by its text, a run's report by its seed), so a process that
 * runs a mutant of the code that writes an entry would keep the mutant's entry where every later process takes it, and
 * would take what unmutated code kept in place of doing its own work: a worker started from an image that holds a
 * mutant is given a cache of that image's own (mutate/pool.ts Cache), and the variable is a worker variable
 * (runner/environment.ts), so every pool and load such a worker starts hands it on to its own children.
 *
 * It names toolchain-test's directory alone, never the cache home (XDG_CACHE_HOME), which other programs a case starts
 * read their own files under (a browser a case drives, a package manager's store). And it names it for one cache home,
 * the one its starter's environment gave the process (Named): a program a case starts under a cache home of the case's
 * own (a consumer's run, each with a cache no other case reads) keeps its cache under that home, as it does under no
 * image, and never in the image's, where every case of the image would read what another's run kept.
 */
export const cacheVariable = "TOOLCHAIN_TEST_CACHE"

/** What cacheVariable holds: the directory, and the cache home whose toolchain-test directory it stands in for. */
const Named = Schema.fromJsonString(Schema.Struct({ home: Schema.String, cache: Schema.String }))

/** The directory an account's programs keep their caches under, `${XDG_CACHE_HOME:-~/.cache}`. */
const cacheHome = Effect.gen(function* () {
	const home = yield* Config.String("HOME")
	return yield* Config.withDefault(Config.String("XDG_CACHE_HOME"), `${home}/.cache`)
})

/**
 * toolchain-test's cache: the directory this process's starter named for its cache home (cacheVariable), or the one
 * under it, `${XDG_CACHE_HOME:-~/.cache}/toolchain-test`. Every repository's verdicts (affected.ts), the specifier
 * store (specifier-store.ts), the compile cache (compile-cache.ts), each run's CPU report (cli.ts), a run's worker
 * trees (mutate/tree.ts), a process's scratch (resources/scratch.ts) and a traced child's record (trace-reading.ts)
 * are directories under what this answers, and it is the one place a process chooses where any of them is: a mutant of
 * one of their writers writes under the cache its image was given, and a mutant of this choice leaves every writer as
 * it is. A variable that holds no such naming is a defect, never read as none: the cache under the home is the one a
 * mutant's image must not keep.
 */
export const toolchainTestCache = Effect.gen(function* () {
	const home = yield* cacheHome
	const variable = yield* Config.option(Config.String(cacheVariable))
	if (Option.isNone(variable)) {
		return `${home}/toolchain-test`
	}
	const named = yield* Effect.orDie(Schema.decodeEffect(Named)(variable.value))
	return named.home === home ? named.cache : `${home}/toolchain-test`
})

/**
 * What cacheVariable holds to name `directory` as toolchain-test's cache to the processes started with `environment`:
 * the directory with the cache home such a process reads, resolved as the process resolves it.
 */
export const cacheNamedFor = (environment: Readonly<Record<string, string>>, directory: string) =>
	cacheHome.pipe(
		Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(environment)),
		Effect.flatMap((home) => Schema.encodeEffect(Named)({ home, cache: directory }))
	)

/**
 * The variables that name this process's cache to a program started outside its tree: a unit of systemd's holds its
 * manager's environment and nothing of its starter's, so a program run as one is given these, its starter's cache home
 * and what its starter was given for it, and what it keeps under toolchain-test's cache is kept where its starter
 * reads it.
 */
export const cacheEnvironment = Effect.gen(function* () {
	const home = yield* cacheHome
	const variable = yield* Config.option(Config.String(cacheVariable))
	const named: Readonly<Record<string, string>> = Option.match(variable, {
		onNone: () => ({}),
		onSome: (value) => ({ [cacheVariable]: value })
	})
	return { XDG_CACHE_HOME: home, ...named }
})
