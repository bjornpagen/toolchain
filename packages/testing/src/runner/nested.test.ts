import { Effect } from "effect"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { type Edited, edits, nestedRuns, oneRun } from "#runner/nested.fixtures.ts"

/**
 * Every runner a package holds is gated wherever the package is: `toolchain-test run` from a consumer's root runs its
 * own runner and the runner nested in `nested/` (a directory of its own with no package.json, load.ts runnersAt), each
 * one property, the package's own first; the nested runner's module is its own alone, though the package's include
 * names its directory and, by a glob from the root, the module (load.ts globbed); the runner of `other/`, another
 * package, is not run, though its property fails. Run again after an edit, each runner runs its property exactly when
 * the edit is in its closure and answers it from the verdict cache otherwise. Each case writes the consumer from the
 * checkout's own library (Checkout.dir) and runs it in a child process. Oracle: the specification, over the runs'
 * exit codes and each runner's summary, whose noun is its count's (`1 property`, runner/counted.ts counted).
 */
export const everyNestedRunnerRunsWhereItsClosureChanged = property.exhaust(edits, {
	box: "a consumer whose runner nests one runner and holds another package, run, then run again after an edit of nothing, of the nested runner's library, or of the package's own",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(edited: Edited) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const runs = yield* nestedRuns(scratch, library, edited)
				assert.deepEqual(runs, {
					first: { exitCode: 0, summaries: [oneRun(true), oneRun(true)] },
					second: {
						exitCode: 0,
						summaries: [
							oneRun(edited === "the package's own library"),
							oneRun(edited === "the nested runner's library")
						]
					}
				})
			}),
	oracle: {
		kind: "specification",
		name: "a package's run runs its own runner and every nested one, each module one runner's and no other package's, each property where its closure changed"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/load.ts",
			original: '\tconst runners = ["", ...nested]\n',
			replacement: '\tconst runners = [""]\n',
			why: "A nested runner stands outside every gate, as `by hand` stood: a package's run runs its own runner alone, so the differential suite's properties never run where the package is gated; the property fails on a run with one summary."
		},
		{
			file: "packages/testing/src/runner/load.ts",
			original: "\t\tif (!exists || nestedAbove) {\n",
			replacement: "\t\tif (!exists) {\n",
			why: "A glob whose leading directory is a nested runner's matches that runner's modules for the package's own runner, so one module is two runners' and runs under the wrong config; the property fails on the package's runner holding two properties."
		},
		{
			file: "packages/testing/src/runner/load.ts",
			original: "\t\t\t!Arr.some(directoriesAbove(relative), (above) => nested.has(above)) &&\n",
			replacement: "\t\t\t",
			why: "A glob from the package's root reaches into a nested runner's directory, so its module is the package's runner's too; the property fails on the package's runner holding two properties."
		},
		{
			file: "packages/testing/src/runner/load.ts",
			original: '\t\t\t\tif (relative !== "" && names.has(PACKAGE_FILE)) {\n',
			replacement: "\t\t\t\tif (false) {\n",
			why: "Another package's runner is run as a nested one of this package, so its failing property turns this package's run red; the property fails on a third summary and exit 1."
		},
		{
			file: "packages/testing/src/runner/counted.ts",
			original: "count === 1 ? one : many",
			replacement: "many",
			why: "A runner's run of its one property says `1 properties`, a noun that is not its count's; the property fails on runs with no summary."
		}
	]
})
