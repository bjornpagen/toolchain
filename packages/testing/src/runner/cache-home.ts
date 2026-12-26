import { Config, Effect } from "effect"

/** The directory the account's programs keep their caches under, `${XDG_CACHE_HOME:-~/.cache}`. */
const cacheHome = Effect.gen(function* () {
	const home = yield* Config.String("HOME")
	return yield* Config.withDefault(Config.String("XDG_CACHE_HOME"), `${home}/.cache`)
})

/**
 * toolchain-test's cache, `${XDG_CACHE_HOME:-~/.cache}/toolchain-test`: every repository's verdicts (affected.ts), the
 * compile cache (compile-cache.ts), each run's CPU report (cli.ts), a run's worker trees (mutate/tree.ts) and the
 * record directories of a worker's traced children (trace-reading.ts).
 */
export const toolchainTestCache = Effect.map(cacheHome, (home) => `${home}/toolchain-test`)

/**
 * The variables that name this process's cache to a program started outside its tree: a unit of systemd's holds its
 * manager's environment and nothing of its starter's, so a program run as one is given these, and what it keeps under
 * toolchain-test's cache is kept where its starter reads it.
 */
export const cacheEnvironment = Effect.map(cacheHome, (home) => ({ XDG_CACHE_HOME: home }))
