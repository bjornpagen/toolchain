/**
 * Agreement (oracle.ts agree): it passes exactly when every side agrees with the first under its comparison (in
 * order, as sets, through a projection, within a tolerance, as a set of projected items, as a set of sets), and names
 * the first side that does not. Oracle: each comparison's definition, side by side against the first.
 */
import { Array as Arr, Effect, Exit, Option } from "effect"
import {
	agreements,
	agreesOf,
	type Answer,
	COMPARISONS,
	equivalenceOf,
	repeatsAlike
} from "#agree.fixtures.ts"
import { assert } from "#assert.ts"
import { agree, type Side, type Sides } from "#oracle.ts"
import { property, ReplayToken } from "#property.ts"

export const agreesBySide = property.explore(agreements, {
	needs: {},
	situations: [
		...COMPARISONS,
		"agreed",
		"disagreed",
		"a later side disagreed",
		"two sides of a set repeat an item alike"
	],
	check:
		(_resources, c) =>
		({ comparison, first, rest }) =>
			Effect.gen(function* () {
				c.note(comparison)
				if (repeatsAlike(comparison, first, rest)) {
					c.note("two sides of a set repeat an item alike")
				}
				const head: Side<Answer> = ["side 0", first]
				const [second, ...others] = Arr.map(rest, (answer, at): Side<Answer> => [
					`side ${at + 1}`,
					answer
				])
				const sides: Sides<Answer> = [head, second, ...others]
				const dissenting = Arr.findFirstIndex(
					rest,
					(answer) => !agreesOf(comparison, first, answer)
				)
				c.note(Option.isSome(dissenting) ? "disagreed" : "agreed")
				if (Option.exists(dissenting, (at) => at > 0)) {
					c.note("a later side disagreed")
				}
				const exit = yield* Effect.exit(agree(sides, equivalenceOf(comparison)))
				const judged = Exit.findErrorOption(exit)
				assert.deepEqual(
					Option.map(judged, (disagreement) => [disagreement.first, disagreement.second]),
					Option.map(dissenting, (at) => ["side 0", `side ${at + 1}`])
				)
			}),
	oracle: {
		kind: "second-implementation",
		name: "each comparison's definition, side by side against the first"
	},
	kept: [
		{
			token: ReplayToken("src/agree.test.ts#agreesBySide:-:5.2.0.1.2.1.0"),
			reason:
				"a set holding the set [0, 1] against one holding [1, 0], which agree only where a set's hash ignores its items' order (lane N-TC-TESTING, the set comparison's hash that followed order, hand-applied)",
			since: "2026-12-08"
		}
	],
	kills: [
		{
			file: "packages/testing/src/oracle.ts",
			original: "const repeated = difference.repeatedActual.pipe(",
			replacement:
				'const repeated = Option.none<readonly ["left" | "right", A]>()\n\t\tconst unread = difference.repeatedActual.pipe(',
			why: "Two sides repeating an item alike agree as a set; the agree property fails."
		},
		{
			file: "packages/testing/src/oracle.ts",
			original: "hash: (answer) => inner.hash(project(answer))",
			replacement: "hash: (answer) => Hash.hash(answer)",
			why: "A set of items judged through a projection hashes each whole item, so items whose projections are equal fall in different groups and never meet: 0 and 2 disagree by parity."
		},
		{
			file: "packages/testing/src/oracle.ts",
			original: "(sum, one) => (sum + spread(item.hash(one))) | 0",
			replacement: "(sum, one) => Hash.combine(sum, item.hash(one))",
			why: "A set's hash follows its items' order (each item's folded into the hash before it), so a set holding one set hashes [1, 2] apart from [2, 1] and the equal sets never meet."
		}
	]
})
