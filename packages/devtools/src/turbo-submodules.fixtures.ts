import { element, finite } from "@bjornpagen/testing/gen"
import { Array as Arr, Effect, FileSystem, Option } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { git, repositoryAt, submoduleAdded } from "#shared/git.fixtures.ts"
import { SUBMODULE_KEY } from "#shared/submodule-key.ts"

/**
 * What the submodules' key property (turbo-submodules.test.ts) runs: toolchain-turbo from the checkout, `run task`, at
 * the root of a workspace in a fresh directory that is no repository, a repository of no submodule, one vendoring a
 * toolchain checked out, or a workspace a directory below its repository's root vendoring the toolchain beneath it,
 * turbo a stub in its root's node_modules/.bin that answers its configuration and its dry run as a run of one task and
 * writes down the TOOLCHAIN_SUBMODULES its run is handed. And the key the contract gives each.
 */

/** Where a case's workspace lies and what its repository vendors. */
const LAYOUTS = [
	"no repository",
	"a repository of no submodule",
	"a submodule checked out",
	"a workspace below its repository's root"
] as const

type Layout = (typeof LAYOUTS)[number]

/** Every layout. */
export const wrappedLayouts = finite((source): Layout => source.draw(element(LAYOUTS)))

/** The variable naming the file the stub writes its run's TOOLCHAIN_SUBMODULES to. */
const KEYED = "TOOLCHAIN_TURBO_KEYED"

/** A stub turbo: it answers its configuration and its dry run as a run of one task, and runs nothing but writes down
 * the TOOLCHAIN_SUBMODULES it is handed. */
const STUB_TURBO = Arr.join(
	[
		"#!/bin/sh",
		'case " $* " in',
		`*" --dry=json "*) printf '%s\\n' '{"tasks":[{"command":"node script.ts"}]}' ;;`,
		`" config ") printf '%s\\n' '{"concurrency":"1"}' ;;`,
		`*) printf '%s' "$${SUBMODULE_KEY}" > "$${KEYED}" ;;`,
		"esac",
		""
	],
	"\n"
)

/** A workspace's manifest, which makes a directory the root toolchain-turbo keys. */
const MANIFEST = "pnpm-workspace.yaml"

/**
 * The workspace of `layout` written under `directory`, and where toolchain-turbo starts in it with the key the
 * contract gives it: `{}` where no repository holds it or its repository vendors nothing, and the toolchain's path from
 * the workspace's root at the commit it was vendored at where it vendors one, below the repository's root or at it.
 */
const layoutAt = Effect.fn("layoutAt")(function* (directory: string, layout: Layout) {
	const fs = yield* FileSystem.FileSystem
	const repository = `${directory}/repo`
	switch (layout) {
		case "no repository":
			yield* fs.makeDirectory(repository, { recursive: true })
			yield* fs.writeFileString(`${repository}/${MANIFEST}`, "packages: []\n")
			return { root: repository, expected: "{}" }
		case "a repository of no submodule":
			yield* repositoryAt(repository, [])
			return { root: repository, expected: "{}" }
		case "a submodule checked out":
		case "a workspace below its repository's root": {
			const below = layout === "a workspace below its repository's root"
			yield* repositoryAt(`${directory}/toolchain`, ["toolchain.md"])
			const head = yield* git(`${directory}/toolchain`, ["rev-parse", "HEAD"])
			yield* repositoryAt(repository, below ? [`workspace/${MANIFEST}`] : [])
			yield* submoduleAdded(
				repository,
				`${directory}/toolchain`,
				below ? "workspace/vendor/toolchain" : "vendor/toolchain"
			)
			return {
				root: below ? `${repository}/workspace` : repository,
				expected: `{"vendor/toolchain":"${head}"}`
			}
		}
	}
})

/** What the stub wrote to `path`, the TOOLCHAIN_SUBMODULES its run was handed, or none where no run wrote it. */
const keyedAt = Effect.fn("keyedAt")(function* (path: string) {
	const fs = yield* FileSystem.FileSystem
	const written = yield* fs.exists(path)
	if (!written) {
		return Option.none<string>()
	}
	const text = yield* fs.readFileString(path)
	return Option.some(text)
})

/**
 * Runs toolchain-turbo of the dev tools in the checkout, `packageRoot` (Checkout.dir, so a mutant of the dev tools is
 * what the case runs), as `run task`, at the root of the workspace of `layout` under `directory`, turbo a stub in its
 * node_modules/.bin (threads.ts rootCommand), with only PATH (git, and no turbo), HOME and XDG_CACHE_HOME in its
 * environment; and reads its exit status, the TOOLCHAIN_SUBMODULES turbo's run was handed, where it ran, and the key
 * the contract gives the layout.
 */
export const keyHandedIn = (packageRoot: string, directory: string, layout: Layout) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const { root, expected } = yield* layoutAt(directory, layout)
		yield* fs.makeDirectory(`${root}/node_modules/.bin`, { recursive: true })
		yield* fs.writeFileString(`${root}/node_modules/.bin/turbo`, STUB_TURBO)
		yield* fs.chmod(`${root}/node_modules/.bin/turbo`, 0o755)
		const keyed = `${directory}/keyed.txt`
		const status = yield* spawner.exitCode(
			ChildProcess.make(process.execPath, [`${packageRoot}/src/turbo.ts`, "run", "task"], {
				cwd: root,
				env: {
					PATH: "/usr/bin:/bin",
					HOME: directory,
					XDG_CACHE_HOME: `${directory}/cache`,
					[KEYED]: keyed
				},
				extendEnv: false,
				stdin: "ignore",
				stdout: "ignore",
				stderr: "ignore"
			})
		)
		const handed = yield* keyedAt(keyed)
		return {
			run: { status: Number(status), handed },
			expected: { status: 0, handed: Option.some(expected) }
		}
	})
