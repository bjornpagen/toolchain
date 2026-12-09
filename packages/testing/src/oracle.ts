import { Array as Arr, Effect, Equal, Formatter, Hash, Option, Schema } from "effect"
import { bagDifference } from "#matcher.ts"

/**
 * How two answers may differ and still agree: a difference in words, or none (`diff`); with a hash that `diff` keeps,
 * so answers it finds equal hash alike (`hash`), and the words an answer is named by in a difference (`describe`). A
 * test asserts exactly what its contract promises and nothing stronger, so an answer whose order the contract leaves
 * open is compared as a set, never as a list whose order happens to be stable today. No answer is a multiset: a
 * repeated item is always a difference.
 *
 * The three travel together, and every combinator derives its hash and its words from its parts', so a set of items
 * compared through a projection, or a set of sets, hashes each item as its own comparison judges it: a hash that
 * disagrees with its comparison cannot be written.
 */
export type Equivalence<O> = Readonly<{
	diff: (left: O, right: O) => Option.Option<string>
	hash: (value: O) => number
	describe: (value: O) => string
}>

/** The same value, by Effect's structural equality, hashed by Effect's structural hash, which Equal.equals keeps. */
export const exact: Equivalence<unknown> = {
	diff: (left, right) =>
		Equal.equals(left, right)
			? Option.none()
			: Option.some(`${Formatter.format(left)} is not ${Formatter.format(right)}`),
	hash: Hash.hash,
	describe: Formatter.format
}

/** The same items in the same order, each compared by `item`. */
export const ordered = <A>(item: Equivalence<A>): Equivalence<ReadonlyArray<A>> => ({
	diff: (left, right) => {
		if (left.length !== right.length) {
			return Option.some(`${left.length} items are not ${right.length}`)
		}
		for (let at = 0; at < left.length; at += 1) {
			const difference = item.diff(Arr.getUnsafe(left, at), Arr.getUnsafe(right, at))
			if (Option.isSome(difference)) {
				return Option.some(`at ${at}: ${difference.value}`)
			}
		}
		return Option.none()
	},
	hash: (items) =>
		Arr.reduce(items, items.length, (h, one) => (Math.imul(h, 31) + item.hash(one)) | 0),
	describe: (items) => `[${Arr.join(Arr.map(items, item.describe), ", ")}]`
})

/** An item's hash spread over every bit, so a sum of spread hashes keeps the items apart that a sum of raw ones folds. */
const spread = (hash: number): number => {
	const once = Math.imul(hash ^ (hash >>> 16), 0x45_d9_f3_b)
	const twice = Math.imul(once ^ (once >>> 16), 0x45_d9_f3_b)
	return twice ^ (twice >>> 16)
}

/**
 * The same items, in any order, each compared by `item`, where neither side holds an item twice: an answer that repeats
 * an item is not the set its contract names, so a repeat on either side is a difference, which names the repeated item,
 * and never folds away. It is the one unordered comparison: no answer is a multiset. The comparison is matcher.ts's
 * bagDifference over `item`'s own hash, which tallies each side by hash and compares only within a hash's group, so it
 * takes time linear in the answers when hashes spread, and finds a repeat or a difference without comparing every pair.
 * Its own hash is the sum of its items' spread hashes, which no order changes, so a set of sets hashes as it compares.
 */
export const set = <A>(item: Equivalence<A>): Equivalence<ReadonlyArray<A>> => ({
	diff: (left, right) => {
		const difference = bagDifference(item.hash, (one: A, other: A) =>
			Option.isNone(item.diff(one, other))
		)(left, right)
		const repeated = difference.repeatedActual.pipe(
			Option.map((value) => ["left", value] as const),
			Option.orElse(() =>
				Option.map(difference.repeatedExpected, (value) => ["right", value] as const)
			)
		)
		const described = (tallies: typeof difference.extra) =>
			`[${Arr.join(
				Arr.map(tallies, (t) => item.describe(t.element)),
				", "
			)}]`
		return Option.match(repeated, {
			onSome: ([side, value]) =>
				Option.some(
					`${side} holds ${item.describe(value)} more than once, and a set holds an item once`
				),
			onNone: () =>
				Arr.isReadonlyArrayEmpty(difference.extra) && Arr.isReadonlyArrayEmpty(difference.missing)
					? Option.none()
					: Option.some(
							`only left: ${described(difference.extra)}; only right: ${described(difference.missing)}`
						)
		})
	},
	hash: (items) =>
		Arr.reduce(items, items.length, (sum, one) => (sum + spread(item.hash(one))) | 0),
	describe: (items) => `{${Arr.join(Arr.map(items, item.describe), ", ")}}`
})

/**
 * Answers that agree when a domain's own equality says so, hashed by `hash`, which `equals` keeps (answers it finds
 * equal hash alike), and each described by `describe` when they do not: the comparison for values structural equality
 * cannot judge, such as class instances that hold private fields.
 */
export const equivalence = <O>(
	equals: (left: O, right: O) => boolean,
	hash: (value: O) => number,
	describe: (answer: O) => string
): Equivalence<O> => ({
	diff: (left, right) =>
		equals(left, right)
			? Option.none()
			: Option.some(`${describe(left)} is not ${describe(right)}`),
	hash,
	describe
})

/**
 * Answers compared through what the contract promises about them: `project` takes that part, `inner` compares, hashes
 * and describes it.
 */
export const by = <O, K>(project: (answer: O) => K, inner: Equivalence<K>): Equivalence<O> => ({
	diff: (left, right) => inner.diff(project(left), project(right)),
	hash: (answer) => inner.hash(project(answer)),
	describe: (answer) => inner.describe(project(answer))
})

/**
 * Two sides of an oracle disagreed: the second side's answer differs from the first's in the way `difference` says,
 * the first side the difference's left and the second its right. Its message is derived from the three, the first side
 * named first, so no message names the sides in another order than its difference reads them.
 */
export class Disagreement extends Schema.TaggedError<
	Disagreement,
	{ readonly brand: unique symbol }
>()("Disagreement", {
	first: Schema.String,
	second: Schema.String,
	difference: Schema.String
}) {
	override get message(): string {
		return `${this.first} disagrees with ${this.second}: ${this.difference}`
	}
}

/** One side of an oracle: its name, and its answer. */
export type Side<O> = readonly [name: string, answer: O]

/** An oracle's sides: a first, which every other is judged against, and at least one other, so agreement is a check. */
export type Sides<O> = readonly [Side<O>, Side<O>, ...ReadonlyArray<Side<O>>]

/**
 * Checks that every side of an oracle agrees with the first: a second implementation, a model, a specification
 * written as a checker. A disagreement fails with both names and the difference, the first side its left and the
 * disagreeing side its right, so the report says which side to suspect, and the model, the code and the documentation
 * are all suspects.
 */
export const agree = <O>(
	sides: Sides<O>,
	comparison: Equivalence<O>
): Effect.Effect<void, Disagreement> => {
	const [[firstName, firstAnswer], ...rest] = sides
	for (const [name, answer] of rest) {
		const difference = comparison.diff(firstAnswer, answer)
		if (Option.isSome(difference)) {
			return Effect.fail(
				Disagreement.make({
					first: firstName,
					second: name,
					difference: difference.value
				})
			)
		}
	}
	return Effect.void
}
