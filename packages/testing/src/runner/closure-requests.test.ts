/**
 * A worker's asks of its parent for a module's closure hash (runner/closure-requests.ts): every asker of a module waits,
 * declared, on the parent's walk of it from its ask until the parent answers, and only then, so a case whose first take
 * resolves a template is never judged idle while the parent walks; the parent is asked once a module, and every asker
 * gets its answer, the hash or the failure. Oracle: stated in the property, from the drawn askers and answer
 * (closure-requests.fixtures.ts expectedOf).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { property } from "#property.ts"
import { askedAtOnce, asks, expectedOf } from "#runner/closure-requests.fixtures.ts"

export const everyAskerWaitsDeclaredUntilItsAnswer = property.exhaust(asks, {
	box: "one to three askers of one module's closure hash, its parent hashing it or failing to",
	needs: {},
	situations: [],
	check: () => (drawn) =>
		Effect.map(askedAtOnce(drawn), (seen) => {
			assert.deepEqual(seen, expectedOf(drawn))
		}),
	oracle: {
		kind: "specification",
		name: "while the parent has not answered, every asker of the module waits, declared, on its walk; once it has, none does, the parent was asked once, and every asker got the answer"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/closure-requests.ts",
			original: "\t\t\t\twaitingOn(walkOf(module))(\n",
			replacement: "\t\t\t\t((waiting) => waiting)(\n",
			why: "A worker's wait for its parent's closure walk is declared as no wait on work, so a property's first case, resolving its template while a census's parent walks, is judged hung with its tree idle and 0.0 s in declared waits (FOLDHANG, grizzle's census 6 and 7); the property fails."
		}
	]
})
