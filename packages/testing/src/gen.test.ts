/**
 * The steered spaces gen.ts aims (steeredAtList, and steeredAt through it):
 *
 * - A case whose turn aims at a situation is drawn from the first entry naming it, a feature or an ordered pair, and
 *   every other case, a case drawn unsteered among them, from the base space: over every list of up to three entries
 *   from three situations (two features and their pair, repeats among them) and every pending set of the four required
 *   situations, its turn each of them. Oracle: the specification, read off the list by hand.
 */
import { Array as Arr, Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { keyOf, pendingAt } from "#features.ts"
import { REQUIRED, steeredLists } from "#gen.fixtures.ts"
import { constant, steeredAtList } from "#gen.ts"
import { property } from "#property.ts"
import { floorSeed } from "#random.ts"
import { sample } from "#source.ts"

export const steeredAtListDrawsFromTheFirstEntryItsTurnNames = property.exhaust(steeredLists, {
	box: "every list of up to three entries over two features and their pair, under every pending set of four situations and its turn, and unsteered",
	needs: {},
	situations: [],
	check:
		() =>
		({ entries, turn, others, unsteered }) =>
			Effect.sync(() => {
				const space = steeredAtList(
					constant<number | "base">("base"),
					Arr.map(entries, (at, place) => [Arr.getUnsafe(REQUIRED, at), constant(place)] as const)
				)
				const places = Arr.dedupe([turn, ...Arr.filter(others, (other) => other !== turn)])
				const drawn = sample(
					space.under(unsteered ? Option.none() : Option.some(pendingAt(REQUIRED, places))),
					floorSeed("steered lists"),
					1
				)
				const aimedAt = keyOf(Arr.getUnsafe(REQUIRED, turn))
				const expected = unsteered
					? "base"
					: Option.getOrElse(
							Arr.findFirstIndex(entries, (at) => keyOf(Arr.getUnsafe(REQUIRED, at)) === aimedAt),
							() => "base" as const
						)
				assert.deepEqual(drawn, [expected])
			}),
	oracle: {
		kind: "specification",
		name: "the first entry naming the case's turn, read off the list by hand, or the base space"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/gen.ts",
			original: "\t\t\t\tArr.findFirst(aims, ([situation]) => pending.aimed(situation))",
			replacement: "\t\t\t\tArr.findLast(aims, ([situation]) => pending.aimed(situation))",
			why: "A turn named by two entries draws from the last, not the first; the steered-list property fails."
		},
		{
			file: "packages/testing/src/gen.ts",
			original: "\t\t\t\tArr.findFirst(aims, ([situation]) => pending.aimed(situation))",
			replacement: "\t\t\t\tArr.findFirst(aims, ([situation]) => pending.has(situation))",
			why: "A case draws from the first entry naming any pending situation, not its turn's; the steered-list property fails."
		}
	]
})
