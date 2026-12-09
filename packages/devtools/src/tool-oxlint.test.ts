/**
 * toolchain-oxlint's type-aware rules run in the `tsrs-lint` of the tsrs package the repository's root lists, whatever
 * directory oxlint runs in and whatever its caller's environment names (shared/threads.ts typeAwareLinter): the
 * wrapper names it to oxlint by its path (OXLINT_TSGOLINT_PATH, which oxlint takes ahead of any search), and a
 * repository whose root holds none fails before oxlint starts, exit 2. Where the wrapper left the linter to oxlint's
 * search, the nearest node_modules/.bin above the directory oxlint ran in that held a `tsrs-lint` or a `tsgolint`, then
 * the PATH's, a package of its own listing oxlint-tsgolint, a `tsgolint` on the PATH, or the variable left in a
 * caller's environment chose the linter, and the TypeScript it reads, for every file the run linted, and a root
 * without tsrs-lint failed only once oxlint had searched. Each case runs toolchain-oxlint from the checkout in a
 * package's directory over a file a type-aware rule reads, oxlint the checkout's, each linter it could take a stub
 * that writes down its name. Oracle: the specification, toolchain-oxlint's statement that the lint reads tsrs's
 * TypeScript, the root's, and oxlint 1.96.0's documented OXLINT_TSGOLINT_PATH (crates/oxc_linter/src/tsgolint.rs).
 */
import { assert } from "@bjornpagen/testing/assert"
import { Checkout } from "@bjornpagen/testing/checkout"
import { property } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Effect } from "effect"
import { linterRun, lintings } from "#tool-oxlint.fixtures.ts"

export const typeAwareLinterIsTheRoots = property.exhaust(lintings, {
	box: "toolchain-oxlint with type-aware rules in a package's directory, the repository's root holding tsrs-lint or none, beside a linter named by OXLINT_TSGOLINT_PATH, in the package's node_modules/.bin, on the PATH, or nowhere",
	needs: { dir: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ dir, checkout }) =>
		(linted) =>
			Effect.gen(function* () {
				const directory = yield* dir
				const packageRoot = yield* checkout
				const run = yield* linterRun(packageRoot, directory, linted)
				assert.deepEqual(
					{ refused: run.status === 2, ran: run.ran },
					linted.rootHolds ? { refused: false, ran: ["root"] } : { refused: true, ran: [] }
				)
			}),
	oracle: {
		kind: "specification",
		name: "oxlint's type-aware linter is the tsrs-lint of the repository's root, named by its path, whatever directory oxlint runs in and whatever the caller's environment or PATH holds; a root without one fails, exit 2, before oxlint starts"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/shared/threads.ts",
			original: "\t\tenvironment: typeAwareLinter,\n",
			replacement: "\t\tenvironment: NO_VARIABLES,\n",
			why: "oxlint is left to its own search, as it was: the caller's OXLINT_TSGOLINT_PATH, the package's own tsgolint or the PATH's chooses the linter, and a root without tsrs-lint fails only after oxlint searched; the property fails."
		},
		{
			file: "packages/devtools/src/shared/threads.ts",
			original: `\tconst linter = \`\${root}/node_modules/.bin/tsrs-lint\`\n`,
			replacement: `\tconst linter = \`\${process.cwd()}/node_modules/.bin/tsrs-lint\`\n`,
			why: "The linter is read from the directory oxlint runs in, not the root, so a package's directory, which holds none, fails though the root holds one; the property fails for every root holding tsrs-lint."
		},
		{
			file: "packages/devtools/src/shared/threads.ts",
			original: "\tif (!present) {\n",
			replacement: "\tif (present && !present) {\n",
			why: "A root without tsrs-lint names oxlint a linter that is missing, so the run fails inside oxlint, not before it starts; the property fails for every root holding none."
		}
	]
})
