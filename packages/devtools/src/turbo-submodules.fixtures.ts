import { element, finite } from "@bjornpagen/testing/gen"
import { Array as Arr, Effect, FileSystem, Option } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { git, repositoryAt, submoduleAdded } from "#shared/git.fixtures.ts"
import { SUBMODULE_KEY } from "#shared/submodule-key.ts"
import { PNPM_WORKSPACE } from "#workspace/pass-through.ts"

/**
 * What the submodules' key property (turbo-submodules.test.ts) and the pnpm workspace property (turbo-workspace.test.ts)
 * run: toolchain-turbo from the checkout, `run task`, at the root of a workspace in a fresh directory that is no
 * repository, a repository of no submodule, one vendoring a toolchain checked out, or a workspace a directory below its
 * repository's root vendoring the toolchain beneath it, turbo a stub in its root's node_modules/.bin that answers its
 * configuration and its dry run as a run of one task and writes down the TOOLCHAIN_SUBMODULES and the
 * pnpm_config_workspace_dir its run is handed. And what the contract gives each: the key, and the workspace's root.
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

/** The variable naming the directory the stub writes what its run is handed to, a file each variable. */
const KEYED = "TOOLCHAIN_TURBO_KEYED"

/** A stub turbo: it answers its configuration and its dry run as a run of one task, and runs nothing but writes down
 * the TOOLCHAIN_SUBMODULES and the pnpm_config_workspace_dir it is handed, each to a file of its name, and nothing for
 * a variable it is not handed. */
const STUB_TURBO = Arr.join(
	[
		"#!/bin/sh",
		'case " $* " in',
		`*" --dry=json "*) printf '%s\\n' '{"tasks":[{"command":"node script.ts"}]}' ;;`,
		`" config ") printf '%s\\n' '{"concurrency":"1"}' ;;`,
		`*) printf '%s' "$${SUBMODULE_KEY}" > "$${KEYED}/${SUBMODULE_KEY}"`,
		`   if [ -n "\${${PNPM_WORKSPACE}+set}" ]; then printf '%s' "$${PNPM_WORKSPACE}" > "$${KEYED}/${PNPM_WORKSPACE}"; fi ;;`,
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

/** What the stub wrote to `path`, a variable its run was handed, or none where it was not handed it or no run wrote it. */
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
 * environment; and reads its exit status, the TOOLCHAIN_SUBMODULES and the pnpm_config_workspace_dir turbo's run was
 * handed, where it ran, and what the contract gives the layout: its key, and the workspace's root by its real path.
 */
const handedIn = (packageRoot: string, directory: string, layout: Layout) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const { root, expected } = yield* layoutAt(directory, layout)
		yield* fs.makeDirectory(`${root}/node_modules/.bin`, { recursive: true })
		yield* fs.writeFileString(`${root}/node_modules/.bin/turbo`, STUB_TURBO)
		yield* fs.chmod(`${root}/node_modules/.bin/turbo`, 0o755)
		const keyed = `${directory}/keyed`
		yield* fs.makeDirectory(keyed)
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
		return {
			status: Number(status),
			key: yield* keyedAt(`${keyed}/${SUBMODULE_KEY}`),
			workspace: yield* keyedAt(`${keyed}/${PNPM_WORKSPACE}`),
			expectedKey: expected,
			root: yield* fs.realPath(root)
		}
	})

/** The exit status and TOOLCHAIN_SUBMODULES of toolchain-turbo's run in the workspace of `layout` (handedIn), and the
 * contract's: 0, and the layout's key. */
export const keyHandedIn = (packageRoot: string, directory: string, layout: Layout) =>
	Effect.map(handedIn(packageRoot, directory, layout), (handed) => ({
		run: { status: handed.status, handed: handed.key },
		expected: { status: 0, handed: Option.some(handed.expectedKey) }
	}))

/** The exit status and pnpm_config_workspace_dir of toolchain-turbo's run in the workspace of `layout` (handedIn), and
 * the contract's: 0, and the workspace's root. */
export const workspaceHandedIn = (packageRoot: string, directory: string, layout: Layout) =>
	Effect.map(handedIn(packageRoot, directory, layout), (handed) => ({
		run: { status: handed.status, handed: handed.workspace },
		expected: { status: 0, handed: Option.some(handed.root) }
	}))
