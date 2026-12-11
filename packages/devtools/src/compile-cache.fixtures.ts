import { element, finite } from "@bjornpagen/testing/gen"
import { Array as Arr, Effect, FileSystem, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { repositoryAt } from "#turbo.fixtures.ts"

/**
 * What the compile-cache property (compile-cache.test.ts) runs: toolchain-turbo from the checkout, turbo a stub on the
 * PATH that runs as its task a node program enabling Node's compile cache naming no directory, as vite's, rolldown's,
 * jiti's and alchemy's commands do, which writes down the directory Node took.
 */

/** The variable the stub task writes the directory Node took to the file it names. */
const SEEN = "TOOLCHAIN_COMPILE_CACHE_SEEN"

/** The task: Node's compile cache enabled naming no directory, and the directory it took written down. */
const TASK = `const m = require("node:module"); m.enableCompileCache(); require("node:fs").writeFileSync(process.env.${SEEN}, String(m.getCompileCacheDir()))`

/** A stub turbo: its configuration and dry run as a run of one task, and a run that runs TASK with its environment. */
const stubTurbo = Arr.join(
	[
		"#!/bin/sh",
		'case " $* " in',
		`*" --dry=json "*) printf '%s\\n' '{"tasks":[{"command":"node script.ts"}]}' ;;`,
		`" config ") printf '%s\\n' '{"concurrency":"1"}' ;;`,
		`*) exec '${process.execPath}' -e '${TASK}' ;;`,
		"esac",
		""
	],
	"\n"
)

/** The directories a run starts in: its repository's root, or a package's directory under it. */
const STARTS = ["root", "package"] as const

/**
 * A case: whether the run's caller names a compile cache of its own (a NODE_COMPILE_CACHE under its TMPDIR), and the
 * directory of the repository the run starts in.
 */
type Cached = Readonly<{ inherited: boolean; start: (typeof STARTS)[number] }>

/** Every case: a caller naming a compile cache and one naming none, each from the root and from a package. */
export const cachings = finite((source): Cached => ({
	inherited: source.draw(element([false, true] as const)),
	start: source.draw(element(STARTS))
}))

/**
 * The directory of `root`'s compile cache in toolchain-test's store under `cacheHome`, as testing's
 * runner/compile-cache.ts states it (compileCacheIn): `<store>/<d0d1>/<d2d3>/<d>`, `d` the SHA-256 of the root's path
 * in hex, the store `toolchain-test/compile-v2` in the cache home.
 */
export const rootsCacheIn = (cacheHome: string, root: string): string => {
	const digest = process
		.getBuiltinModule("node:crypto")
		.createHash("sha256")
		.update(root)
		.digest("hex")
	return `${cacheHome}/toolchain-test/compile-v2/${Str.slice(0, 2)(digest)}/${Str.slice(2, 4)(digest)}/${digest}`
}

/**
 * Runs `toolchain-turbo run task` of the dev tools in the checkout, `packageRoot` (Checkout.dir, so a mutant of the dev
 * tools is what the case runs), in a repository of one package under `directory` (turbo.fixtures.ts repositoryAt), from
 * its root or from its package as the case starts, turbo a stub in the root's node_modules/.bin (threads.ts
 * rootCommand), with only PATH (holding no turbo), HOME, TMPDIR and XDG_CACHE_HOME in its environment, the last two
 * under `directory`, and, when the case's caller names one, a NODE_COMPILE_CACHE under that TMPDIR; and reads the
 * directory the task's compile cache took, beside the repository's root and the two directories it may lie under.
 */
export const compileCacheOf = (packageRoot: string, directory: string, cached: Cached) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const tmp = `${directory}/tmp`
		const cache = `${directory}/cache`
		yield* fs.makeDirectory(tmp, { recursive: true })
		const root = yield* repositoryAt(`${directory}/repo`)
		yield* fs.makeDirectory(`${root}/node_modules/.bin`, { recursive: true })
		yield* fs.writeFileString(`${root}/node_modules/.bin/turbo`, stubTurbo)
		yield* fs.chmod(`${root}/node_modules/.bin/turbo`, 0o755)
		const seen = `${directory}/seen.txt`
		const status = yield* spawner.exitCode(
			ChildProcess.make(process.execPath, [`${packageRoot}/src/turbo.ts`, "run", "task"], {
				cwd: cached.start === "root" ? root : `${root}/packages/a`,
				env: {
					PATH: "/usr/bin:/bin",
					HOME: directory,
					TMPDIR: tmp,
					XDG_CACHE_HOME: cache,
					[SEEN]: seen,
					...(cached.inherited ? { NODE_COMPILE_CACHE: `${tmp}/node-compile-cache` } : {})
				},
				extendEnv: false,
				stdin: "ignore",
				stdout: "ignore",
				stderr: "inherit"
			})
		)
		return { status: Number(status), took: yield* fs.readFileString(seen), root, tmp, cache }
	})
