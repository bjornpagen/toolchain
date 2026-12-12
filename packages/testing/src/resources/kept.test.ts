/**
 * A value a worker keeps once made (kept.ts keptOnceMade: its family's hold, a member brought up, an owner opened,
 * resources/cluster.ts) is made by one attempt that every caller asking while it runs shares; once an attempt succeeds,
 * every later caller gets its value and none makes another; an attempt that fails answers only the callers that shared
 * it, and the next caller makes a fresh one. So one refusal of the account's manager, met by one member's bring-up,
 * fails the needs that awaited that bring-up and no later need of the worker (fullsuite-2520fefb7a4d, 2026-12-11: 248
 * properties failed on one such refusal). Two callers at once, round after round, the attempts' outcomes drawn, stand
 * in for a worker's needs (kept.fixtures.ts askedRounds). Oracle: the specification (expectedRounds).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { property } from "#property.ts"
import { askedRounds, expectedRounds, outcomes } from "#resources/kept.fixtures.ts"

export const aFailedAttemptAnswersOnlyItsCallers = property.exhaust(outcomes, {
	box: "one to four attempts, each succeeding or failing, asked by two callers at once each round",
	needs: {},
	situations: [],
	check: () => (drawn) =>
		Effect.map(askedRounds(drawn), (rounds) => assert.deepEqual(rounds, expectedRounds(drawn))),
	oracle: {
		kind: "specification",
		name: "the two callers of a round share one attempt; until an attempt succeeds each round makes a fresh one and both hear its outcome; after, every round hears the success and makes none"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/kept.ts",
			original: '\t\t\t\t\tnow.kind === "attempted" && now.attempt === attempt ? empty : now\n',
			replacement: "\t\t\t\t\tnow\n",
			why: "A failed attempt stays the cell's for the worker's life, so every later need answers its failure: one refusal of the manager failed 248 properties of a grizzle full suite (fullsuite-2520fefb7a4d); the property fails at the round after the first failure."
		},
		{
			file: "packages/testing/src/resources/kept.ts",
			original: "\t\t\treturn [{ attempt: now.attempt, begins: false }, now]\n",
			replacement: "\t\t\treturn [{ attempt: now.attempt, begins: true }, now]\n",
			why: "A caller that finds an attempt makes one of its own: two needs at once bring one member up twice, and every later need again; the property fails at the first round's attempt count."
		}
	]
})
