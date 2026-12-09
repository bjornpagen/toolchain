/**
 * The toolchain's arkregex patch (patches/arkregex.patch, the root's patchedDependencies), proven by the compiler: a
 * regex whose pattern arkregex widens to string, qti-pie's four at its joint pin among them, tests as a boolean, so a
 * string it does not match keeps string where arkregex's own `s is string` narrowed it to never; a regex of a finite
 * language still narrows a match to its members; regex.as's widened regex tests alike. Each cell is a line of one
 * program checked by the native compiler against the arkregex the checkout installs; a cell's verdict is whether its
 * line errs. No kill: the patch is applied by pnpm at install, to a file no worker tree mutates; reverting it fails
 * this property's widened cells at the next install.
 *
 * Oracle: the specification, the patch's header and its upstream draft (grizzle upstream/arkregex-test-guard-widened).
 */
import { assert } from "@bjornpagen/testing/assert"
import { Checkout } from "@bjornpagen/testing/checkout"
import { finite } from "@bjornpagen/testing/gen"
import { property } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Array as Arr, Effect } from "effect"
import { BOX, cells, refusedCells } from "#patched-arkregex.fixtures.ts"

export const widenedTestsAsBoolean = property.exhaustBatched(finite(cells), {
	box: "qti-pie's four widened patterns, a finite language, regex.as, and the narrowing and member the contract refuses",
	needs: { dir: Scratch.dir, checkout: Checkout.dir },
	situations: [
		"a widened pattern's false branch",
		"a literal pattern's guard",
		"regex.as's false branch",
		"a false branch read as never, refused",
		"a match outside its language, refused"
	],
	batchSize: BOX,
	show: (cell) => cell.name,
	checkAll:
		({ dir, checkout }) =>
		(batch) =>
			Effect.gen(function* () {
				for (const [cell, c] of batch) {
					c.note(cell.feature)
				}
				const scratch = yield* dir
				const tree = yield* checkout
				const erring = yield* refusedCells(
					scratch,
					tree,
					Arr.map(batch, ([cell]) => cell)
				)
				return Arr.map(batch, ([cell], at) =>
					Effect.sync(() => {
						assert.equal(Arr.contains(erring, at), cell.refused)
					})
				)
			}),
	oracle: {
		kind: "specification",
		name: "the patch's header and its upstream draft, grizzle's upstream/arkregex-test-guard-widened"
	},
	kept: [],
	kills: []
})
