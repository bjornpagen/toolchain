import type { Reached } from "#features.ts"
import { array, element, finite, int } from "#gen.ts"

/**
 * What the steered spaces' property (gen.test.ts) draws: the situations a steered list's box requires, and every list
 * of entries over them with a pending set and its turn.
 */

/** The situations a steered list's box requires: two features, their pair, and one no entry names. */
export const REQUIRED: ReadonlyArray<Reached<"a" | "b" | "c">> = ["a", "b", ["a", "b"], "c"]

/** Every list of up to three entries over the first three required situations, and a pending set with its turn. */
export const steeredLists = finite((source) => ({
	entries: source.draw(array(int(0, 2), { min: 0, max: 3 })),
	turn: source.draw(int(0, 3)),
	others: source.draw(array(element([0, 1, 2, 3] as const), { min: 0, max: 2 })),
	unsteered: source.draw(element([false, true] as const))
}))
