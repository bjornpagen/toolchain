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
import { keyOf, pendingAt, type Reached } from "#features.ts"
import { array, constant, element, finite, int, steeredAtList } from "#gen.ts"
import { property } from "#property.ts"
import { floorSeed } from "#random.ts"
import { sample } from "#source.ts"

/** The situations a steered list's box requires: two features, their pair, and one no entry names. */
const REQUIRED: ReadonlyArray<Reached<"a" | "b" | "c">> = ["a", "b", ["a", "b"], "c"]

/** Every list of up to three entries over the first three required situations, and a pending set with its turn. */
const steeredLists = finite((source) => ({
	entries: source.draw(array(int(0, 2), { min: 0, max: 3 })),
	turn: source.draw(int(0, 3)),
	others: source.draw(array(element([0, 1, 2, 3] as const), { min: 0, max: 2 })),
	unsteered: source.draw(element([false, true] as const))
}))

export const steeredAtListDrawsFromTheFirstEntryItsTurnNames = property.exhaust(steeredLists, {
	box: "every list of up to three entries over two features and their pair, under every pending set of four situations and its turn, and unsteered",
	needs: {},
	situations: [],
	check:
		() =>
		({ entries, turn, others, unsteered }) =>
			Effect.sync(() => {
				const space = steeredAtList(
					constant(-1),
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
					? -1
					: Option.getOrElse(
							Arr.findFirstIndex(entries, (at) => keyOf(Arr.getUnsafe(REQUIRED, at)) === aimedAt),
							() => -1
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
