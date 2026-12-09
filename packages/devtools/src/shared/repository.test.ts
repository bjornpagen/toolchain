/**
 * The workspace root the dev tools derive (src/shared/repository.ts repositoryAt), over every layout of a vendored
 * repository's workspace (grizzle, which qti-pie vendors) nested in the workspace of a repository between (qti-pie) and
 * of a consumer above it (edullm), each absent, listing other packages or listing the package the dev tools start in,
 * the consumer by a plain glob or a dir/* glob, the dev tools started in the package, under it, or at the vendored
 * repository's root: the root is exactly the outermost workspace that lists the package, else the vendored
 * repository's own, so a consumer's gate runs a vendored package's tools from the consumer's install, and a nested
 * workspace whose package nothing above lists stays its own.
 *
 * Oracle: the specification, Repository's root. Features: a consumer listing the package, a repository between listing
 * it and the consumer not, the reverse, a workspace above listing none, a dir/* glob, a start under the package, a
 * start at the vendored root.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import {
	expectedRootOf,
	layoutFeaturesOf,
	layouts,
	rootDerivedIn
} from "#shared/repository.fixtures.ts"

/** Root the repository at the outermost workspace that lists the working directory's package, else its own. */
export const workspaceRootListsThePackage = property.exhaust(layouts, {
	box: "a vendored repository's workspace, under a repository between and a consumer each absent, listing others or listing the package, by a plain or a dir/* glob, the dev tools started in the package, under it or at the vendored root",
	needs: {},
	situations: [
		"a consumer lists the vendored package",
		"a repository between lists it, the consumer not",
		"a repository between lists it not, the consumer does",
		"a workspace above, none listing it",
		"listed by a dir/* glob",
		"started under its package",
		"started at the vendored repository's root"
	],
	check: (_resources, c) => (layout) =>
		Effect.scoped(
			Effect.gen(function* () {
				c.noteAll(layoutFeaturesOf(layout))
				const root = yield* rootDerivedIn(layout)
				assert.equal(root, expectedRootOf(layout))
			})
		),
	oracle: { kind: "specification", name: "Repository's root, as its JSDoc states it" },
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/shared/repository.ts",
			original:
				"\t\t\tArr.findLast(outer, (workspace) => Arr.contains(workspace.selected, member)),\n",
			replacement: "\t\t\tArr.findLast(outer, () => false),\n",
			why: "The root is the nearest pnpm-workspace.yaml's, as before: edullm's gate ran grizzle's packages, which qti-pie vendors and edullm lists, from grizzle's own workspace, where no install put tsrs-lint, and failed; every layout whose consumer or repository between lists the package fails."
		},
		{
			file: "packages/devtools/src/shared/repository.ts",
			original:
				"\t\t\tArr.findLast(outer, (workspace) => Arr.contains(workspace.selected, member)),\n",
			replacement: "\t\t\tArr.last(outer),\n",
			why: "The root is the outermost workspace whatever it lists, so a nested workspace whose package nothing above lists is judged as the outer one's: every layout whose outermost workspace above lists the package not fails, those with a workspace above listing none among them."
		},
		{
			file: "packages/devtools/src/shared/repository.ts",
			original:
				"\t\t\tArr.findLast(outer, (workspace) => Arr.contains(workspace.selected, member)),\n",
			replacement:
				"\t\t\tArr.findFirst(outer, (workspace) => Arr.contains(workspace.selected, member)),\n",
			why: "The root is the nearest workspace above that lists the package, not the outermost: where qti-pie and edullm both list it, grizzle's packages run from qti-pie's workspace, which edullm's install never fills; the layouts whose consumer and repository between both list it fail."
		},
		{
			file: "packages/devtools/src/shared/repository.ts",
			original:
				"\t\t\tArr.findFirst(directories, (directory) => Arr.contains(nearest.selected, directory)),\n",
			replacement: "\t\t\tOption.none(),\n",
			why: "The package the working directory lies in is always the nearest workspace's root, so a consumer that lists the vendored repository's package, never its root, leaves the root where it was: the layouts started in or under the package with a workspace above listing it fail."
		},
		{
			file: "packages/devtools/src/shared/repository.ts",
			original:
				"\treturn parent === directory ? [directory] : [directory, ...directoriesUp(path, parent)]\n",
			replacement:
				"\treturn parent === directory ? [directory] : [...directoriesUp(path, parent), directory]\n",
			why: "The directories run outermost first, so the outermost workspace is taken for the nearest and the package for the outermost directory it selects, qti-pie's root where a consumer is present: the layouts whose consumer lists it not fail, and those without a consumer whose repository between is present, all but the one started at the vendored root it lists."
		}
	]
})
