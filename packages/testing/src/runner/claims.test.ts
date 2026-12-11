/**
 * Two `toolchain-test run`s of one property at one key, started at once (runner/claims.ts, runner/cli.ts sharedRounds):
 * the run that claims the key runs the property; the other says it waits on that claim and, once it is released,
 * weighs the key again, answering the property from the first's pass, running nothing, where it passed, and running
 * it itself where it failed, since a failure keeps no pass. So two lanes' runs of one tree's property pay for one
 * search. Each case writes the consumer from the checkout's own library (Checkout.dir, so a kill's mutant is in it) and
 * runs the runner's own entry in two units of their own, on one worker each. Oracle: the specification, stated per case
 * (claims.fixtures.ts expectedSharedOf).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { expectedSharedOf, sharedOf, sharedOutcomes } from "#runner/claims.fixtures.ts"

export const aSecondRunWaitsForTheFirstsVerdict = property.exhaust(sharedOutcomes, {
	box: "a consumer's property that passes or fails, its first case holding until a run says it waits, run by two runs started at once",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(outcome) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const shared = yield* sharedOf(scratch, library, outcome)
				assert.deepEqual(shared, expectedSharedOf(outcome))
			}),
	oracle: {
		kind: "specification",
		name: "of two runs at one key, one runs the property and the other waits for its claim, answering from its pass or running it after a failure"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original:
				'\t\t\t\t\t\t\tone.due.conduct === "observing" ? Effect.succeed(true) : claimed(one.claim),\n',
			replacement: "\t\t\t\t\t\t\tEffect.succeed(true),\n",
			why: "A run claims nothing, so both runs run the passing property, and neither waits; the property fails."
		},
		{
			file: "packages/testing/src/runner/cli.ts",
			original: "\t\t\t\tconst again = yield* keying.sharing.reweighed(theirs)\n",
			replacement:
				"\t\t\t\tconst again = { ...(yield* keying.sharing.reweighed([])), due: theirs }\n",
			why: "A run that waited runs the property again however the first's run went, so the passing property runs twice; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "\t\t\treleased: (one) => released(one.claim),\n",
			replacement: "\t\t\treleased: () => Effect.void,\n",
			why: "A run that finds a key claimed weighs it again at once, before the claimant kept its verdict, and so again in round after round, saying it waits each time, until the claim is released: it spins where it should wait once; the property fails."
		}
	]
})
