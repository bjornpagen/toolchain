import { Array as Arr, Option } from "effect"
import { array, constant, element, type Gen, int, oneOf, shuffled } from "#gen.ts"
import { by, equivalence, exact, ordered, set } from "#oracle.ts"

/**
 * What agree's property (oracle.ts agree) shares: the comparisons an oracle's sides are judged by, each as the library
 * spells it and as its definition says.
 */

/**
 * The comparisons an oracle's sides are judged by: in order, as sets, through a projection, or within a tolerance; and
 * as a set of items each judged through a projection (their parity), and as a set holding one set, whose hashes must
 * follow their items' comparisons for equal sets to meet.
 */
export const COMPARISONS = [
	"ordered",
	"set",
	"by first item",
	"within one",
	"set by parity",
	"set of sets"
] as const

export type Comparison = (typeof COMPARISONS)[number]

/** A side's answer: a few small whole numbers. */
export type Answer = ReadonlyArray<number>

const answers: Gen<Answer> = array(int(0, 3), { min: 0, max: 3 })

/**
 * A comparison, the first side's answer, and one to three more sides', each drawn afresh, the first's own or the first's
 * items in another order, so a set comparison meets two sides that repeat an item equally often, which only the repeat
 * tells from a set, and two sides that hold the same items in different orders, which only an unordered hash meets.
 */
export const agreements: Gen<
	Readonly<{ comparison: Comparison; first: Answer; rest: Arr.NonEmptyReadonlyArray<Answer> }>
> = (source) => {
	const comparison = source.draw(element(COMPARISONS))
	const first = source.draw(answers)
	const later = oneOf([
		answers,
		constant(first),
		shuffled(first, { min: first.length, max: first.length })
	])
	return {
		comparison,
		first,
		rest: [source.draw(later), ...source.draw(array(later, { min: 0, max: 2 }))]
	}
}

/** Whether a set comparison's first side repeats an item and a later side is that very answer. */
export const repeatsAlike = (
	comparison: Comparison,
	first: Answer,
	rest: ReadonlyArray<Answer>
): boolean =>
	comparison === "set" &&
	new Set(first).size < first.length &&
	Arr.some(
		rest,
		(answer) =>
			answer.length === first.length && Arr.every(answer, (item, at) => item === first[at])
	)

/** Each comparison as the library spells it. */
export const equivalenceOf = (comparison: Comparison) => {
	switch (comparison) {
		case "ordered":
			return ordered<number>(exact)
		case "set":
			return set<number>(exact)
		case "by first item":
			return by((answer: Answer) => Option.fromUndefinedOr(answer[0]), exact)
		case "within one":
			return by(
				(answer: Answer) => Arr.reduce(answer, 0, (sum, item) => sum + item),
				equivalence(
					(left: number, right: number) => Math.abs(left - right) <= 1,
					() => 0,
					String
				)
			)
		case "set by parity":
			return set(by((item: number) => item % 2, exact))
		case "set of sets":
			return by((answer: Answer) => [answer], set(set<number>(exact)))
	}
}

/**
 * Whether two answers agree under a comparison, from its definition: the same items in the same order; the same items
 * in any order, neither side repeating one; the same first item, or none on both; sums at most one apart.
 */
export const agreesOf = (comparison: Comparison, left: Answer, right: Answer): boolean => {
	const distinct = (answer: Answer) => new Set(answer).size === answer.length
	const sum = (answer: Answer) => Arr.reduce(answer, 0, (total, item) => total + item)
	switch (comparison) {
		case "ordered":
			return left.length === right.length && Arr.every(left, (item, at) => item === right[at])
		case "set":
			return (
				distinct(left) &&
				distinct(right) &&
				Arr.every(left, (item) => Arr.contains(right, item)) &&
				Arr.every(right, (item) => Arr.contains(left, item))
			)
		case "by first item":
			return left[0] === right[0]
		case "within one":
			return Math.abs(sum(left) - sum(right)) <= 1
		case "set by parity": {
			const parities = (answer: Answer) => Arr.map(answer, (item) => item % 2)
			return agreesOf("set", parities(left), parities(right))
		}
		case "set of sets":
			return agreesOf("set", left, right)
	}
}
