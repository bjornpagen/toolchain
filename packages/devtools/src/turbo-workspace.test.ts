/**
 * toolchain-turbo hands every task the workspace's root as pnpm_config_workspace_dir (turbo.ts), so each task's
 * `pnpm run` reads the workspace turbo runs, whichever pnpm-workspace.yaml lies nearer its package, and whatever
 * started toolchain-turbo: a vendored toolchain package's nearest is the toolchain's own (verifyDepsBeforeRun: error),
 * which no consumer installs, so in a run no pnpm run started (scripts/land-push.sh, a forced typecheck) every task of
 * it failed with ERR_PNPM_VERIFY_DEPS_BEFORE_RUN and passed only on turbo's cache hits (grizzle, 2026-12-11). Each case
 * runs toolchain-turbo from the checkout as `run task` at the workspace's root, with no pnpm variable in its
 * environment, turbo a stub in its root's node_modules/.bin that answers its configuration and dry run as a run of one
 * task and writes down the variables its run is handed (turbo-submodules.fixtures.ts).
 *
 * Oracle: the specification, turbo.ts's JSDoc of the variable it sets, over the root shared/repository.ts names.
 */
import { assert } from "@bjornpagen/testing/assert"
import { Checkout } from "@bjornpagen/testing/checkout"
import { property } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Effect } from "effect"
import { workspaceHandedIn, wrappedLayouts } from "#turbo-submodules.fixtures.ts"

/** Hand every task the workspace's root as pnpm's workspace, in a repository or none, at its root or below it. */
export const pnpmWorkspaceHanded = property.exhaust(wrappedLayouts, {
	box: "toolchain-turbo run, started by no pnpm, at the root of a workspace in no repository, in a repository of no submodule, in one vendoring a toolchain checked out, or a directory below its repository's root vendoring the toolchain beneath it",
	needs: { dir: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ dir, checkout }) =>
		(layout) =>
			Effect.gen(function* () {
				const packageRoot = yield* checkout
				const directory = yield* dir
				const { run, expected } = yield* workspaceHandedIn(packageRoot, directory, layout)
				assert.deepEqual(run, expected)
			}),
	oracle: {
		kind: "specification",
		name: "toolchain-turbo hands every task pnpm_config_workspace_dir, the workspace's root, whatever started it"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/turbo.ts",
			original: "\t\t\t\t\t[PNPM_WORKSPACE]: root\n",
			replacement: "",
			why: "toolchain-turbo hands its tasks no pnpm workspace, as before, so a run no pnpm run started leaves each task's pnpm the pnpm-workspace.yaml nearest its package, a vendored toolchain package's the toolchain's own, which fails every task of it with ERR_PNPM_VERIFY_DEPS_BEFORE_RUN; every case fails."
		}
	]
})
