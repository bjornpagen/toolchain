/**
 * A property's case draws nothing (testing's runner/case.ts Case), proven by the compiler: a property's space is its
 * whole case, so a check under any constructor, or a harness's callback on a case's resources, that draws from its case
 * fails to typecheck, and one that measures compiles. What an exhaustion enumerates and what the load counts
 * (property.ts exhaustibleOf) are then its cases, exactly.
 *
 * aCheckCannotDraw exhausts its box, every site a property is handed its case (property.explore's, exhaust's, batched's
 * and exhaustBatched's checks, and property.stateful's real) by each use (a draw, a measure), in one program of one export
 * a line, written into a directory of its own and checked by the native compiler against the checkout's testing
 * library. Each case's verdict is its own line's errors: one or more where it draws, none where it measures.
 *
 * Oracle: the specification, runner/case.ts's JSDoc for Case.
 */
import { assert } from "@bjornpagen/testing/assert"
import { Checkout } from "@bjornpagen/testing/checkout"
import { finite } from "@bjornpagen/testing/gen"
import { property } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Array as Arr, Effect } from "effect"
import { cells as box, checkedLines, featureOf } from "#case-draws.fixtures.ts"

export const aCheckCannotDraw = property.exhaustBatched(finite(box), {
	box: "every site a property is handed its case, under each of its constructors, by a draw and by a measure",
	needs: { dir: Scratch.dir, checkout: Checkout.dir },
	situations: ["a draw refused", "a measure admitted"],
	window: 10,
	batches: 1,
	show: (cell) => `${cell.site}, ${cell.use}`,
	checkAll:
		({ dir, checkout }) =>
		(cells) =>
			Effect.gen(function* () {
				for (const [cell, c] of cells) {
					c.note(featureOf(cell))
				}
				const scratch = yield* dir
				const tree = yield* checkout
				const erring = yield* checkedLines(
					scratch,
					tree,
					Arr.map(cells, ([cell]) => cell)
				)
				return Arr.map(cells, ([cell], at) =>
					Effect.sync(() => {
						assert.equal(Arr.contains(erring, at), cell.use === "a draw")
					})
				)
			}),
	oracle: { kind: "specification", name: "testing's stated contract for a property's Case" },
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/case.ts",
			original:
				"\tpair: (first: F, second: F) => void\n\tobserve: (decided: string) => Observed\n\tmeasure: (name: string, amount: number) => void\n}>",
			replacement:
				"\tpair: (first: F, second: F) => void\n\tdraw: <A>(generator: Gen<A>) => A\n\tobserve: (decided: string) => Observed\n\tmeasure: (name: string, amount: number) => void\n}>",
			why: "A property's case draws again, as before the cutover: a check draws past its space, so an exhaustion enumerates more than its space counts and the load's exhaustible count is short of what a search runs (world-model/generate's 4-case space drew thousands); every drawing cell compiles and fails."
		}
	]
})
