/**
 * toolchain-turbo hands every task the root's submodules' key as TOOLCHAIN_SUBMODULES (turbo.ts,
 * shared/submodule-key.ts submoduleKeyUnder), whichever repository the workspace lies in: `{}` where no repository
 * holds it, where git finds none from its root, and where its repository's index records no submodule; each submodule
 * by its path from the workspace's root and its checkout's commit where it vendors one, at the repository's root or a
 * directory below it. Each case runs toolchain-turbo from the checkout as `run task` at the workspace's root, turbo a
 * stub in its root's node_modules/.bin that answers its configuration and dry run as a run of one task and writes down
 * the key its run is handed.
 *
 * Oracle: the specification, turbo.ts's JSDoc of the key it sets and submoduleKeyUnder's of the key itself.
 */
import { assert } from "@bjornpagen/testing/assert"
import { Checkout } from "@bjornpagen/testing/checkout"
import { property } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Effect } from "effect"
import { keyHandedIn, wrappedLayouts } from "#turbo-submodules.fixtures.ts"

/** Hand every task the workspace's submodules' key, in a repository or none, at its root or below it. */
export const submoduleKeyHanded = property.exhaust(wrappedLayouts, {
	box: "toolchain-turbo run at the root of a workspace in no repository, in a repository of no submodule, in one vendoring a toolchain checked out, or a directory below its repository's root vendoring the toolchain beneath it",
	needs: { dir: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ dir, checkout }) =>
		(layout) =>
			Effect.gen(function* () {
				const packageRoot = yield* checkout
				const directory = yield* dir
				const { run, expected } = yield* keyHandedIn(packageRoot, directory, layout)
				assert.deepEqual(run, expected)
			}),
	oracle: {
		kind: "specification",
		name: "toolchain-turbo hands every task TOOLCHAIN_SUBMODULES, the workspace root's submodules' key, `{}` where no repository holds it or its index records no submodule"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/turbo.ts",
			original: "\t\t\t\t\t[SUBMODULE_KEY]: key,\n",
			replacement: "",
			why: "toolchain-turbo hands its tasks no key, as before, so turbo.json's globalEnv hashes TOOLCHAIN_SUBMODULES as unset in every run and a task whose tool lives in vendor/toolchain replays its pass across every bump; every case fails."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: "\t\treturn parent === directory ? false : yield* inRepository(parent)\n",
			replacement: "\t\treturn false\n",
			why: "A workspace below its repository's root is read as in no repository, so its key is `{}` though it vendors a toolchain, and its tasks replay across every bump; the case of a workspace below its repository's root fails."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: "\t\tconst held = yield* inRepository(root)\n",
			replacement: "\t\tconst held = true\n",
			why: "git is asked for the index of a workspace no repository holds, which it refuses, so toolchain-turbo fails where turbo hashes every file itself, a fresh tree's or a worker's copy's; the case of no repository fails."
		}
	]
})
