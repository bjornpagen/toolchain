/**
 * A tool a turbo task runs that enables Node's compile cache naming no directory keeps it in the toolchain's compile
 * cache, on disk under toolchain-test's cache, never under os.tmpdir() (turbo.ts, testing's runner/compile-cache.ts):
 * toolchain-turbo hands every task NODE_COMPILE_CACHE, which Node takes before os.tmpdir(), a tmpfs of bounded inodes
 * on a machine like cassowary (main, 2026-11-20: /tmp out of inodes, 435,000 of them node-compile-cache entries), and
 * which it sets whatever its caller's environment names; and the cache is the repository root's, whichever of its
 * directories the run starts in (shared/repository.ts), so a run from a package's directory keeps the one cache a run
 * from the root keeps, where toolchain-turbo keyed it to its working directory, a cache for each directory a run
 * started in. The case runs toolchain-turbo from the checkout in a repository of one package, from its root or from
 * the package, with its own TMPDIR and XDG_CACHE_HOME, and a NODE_COMPILE_CACHE under that TMPDIR or none, turbo a
 * stub whose task enables the cache as vite's command does and writes down the directory Node took. Oracle: the
 * specification, Node's documentation of module.enableCompileCache (NODE_COMPILE_CACHE, else
 * os.tmpdir()/node-compile-cache), and the directory of a root's cache in the store as testing's
 * runner/compile-cache.ts states it (compile-cache.fixtures.ts rootsCacheIn).
 */
import { assert } from "@bjornpagen/testing/assert"
import { Checkout } from "@bjornpagen/testing/checkout"
import { property } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Effect, String as Str } from "effect"
import { cachings, compileCacheOf, rootsCacheIn } from "#compile-cache.fixtures.ts"

export const compileCacheOnDisk = property.exhaust(cachings, {
	box: "a turbo run of one task that enables Node's compile cache naming no directory, its caller naming a compile cache under its TMPDIR or none, started in a repository's root or in its package's directory",
	needs: { dir: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ dir, checkout }) =>
		(cached) =>
			Effect.gen(function* () {
				const directory = yield* dir
				const packageRoot = yield* checkout
				const run = yield* compileCacheOf(packageRoot, directory, cached)
				const roots = rootsCacheIn(run.cache, run.root)
				assert.deepEqual(
					{
						status: run.status,
						inTheRootsCache: Str.startsWith(`${roots}/`)(run.took),
						underTmp: Str.startsWith(run.tmp)(run.took)
					},
					{ status: 0, inTheRootsCache: true, underTmp: false }
				)
			}),
	oracle: {
		kind: "specification",
		name: "a task's tool that enables Node's compile cache naming no directory takes NODE_COMPILE_CACHE, which toolchain-turbo sets to the compile cache of its repository's root in the toolchain's store, from whichever of the repository's directories it starts, before os.tmpdir()"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/turbo.ts",
			original: "\t\t\t\t\tNODE_COMPILE_CACHE: compiled,\n",
			replacement: "",
			why: "toolchain-turbo hands its tasks no compile cache, as before, so a tool a task runs that enables Node's compile cache naming no directory keeps it under os.tmpdir(), the tmpfs whose inodes ran out on cassowary (435,000 node-compile-cache entries); the property fails, the cache under the run's TMPDIR."
		},
		{
			file: "packages/devtools/src/turbo.ts",
			original: "\tconst compiled = yield* compileCacheOf(root).pipe(\n",
			replacement: "\tconst compiled = yield* compileCacheOf(process.cwd()).pipe(\n",
			why: "toolchain-turbo keys the compile cache to the directory it starts in, as it did, so a run from a package's directory keeps a cache of its own beside the root's, one for each directory a run starts in; the property fails for every run started in the package."
		}
	]
})
