import { Array as Arr, Effect, Equal, Formatter, Hash, Option, Schema } from "effect"
import { bagDifference } from "#matcher.ts"

/**
 * How two answers may differ and still agree: a difference in words, or none. A test asserts exactly what its contract
 * promises and nothing stronger, so an answer whose order the contract leaves open is compared as a set, never as a
 * list whose order happens to be stable today. No answer is a multiset: a repeated item is always a difference.
 */
export type Equivalence<O> = (left: O, right: O) => Option.Option<string>

/** The same value, by Effect's structural equality. */
export const exact: Equivalence<unknown> = (left, right) =>
	Equal.equals(left, right)
		? Option.none()
		: Option.some(`${Formatter.format(left)} is not ${Formatter.format(right)}`)

/** The same items in the same order, each compared by `item`. */
export const ordered =
	<A>(item: Equivalence<A>): Equivalence<ReadonlyArray<A>> =>
	(left, right) => {
		if (left.length !== right.length) {
			return Option.some(`${left.length} items are not ${right.length}`)
		}
		for (let at = 0; at < left.length; at += 1) {
			const difference = item(Arr.getUnsafe(left, at), Arr.getUnsafe(right, at))
			if (Option.isSome(difference)) {
				return Option.some(`at ${at}: ${difference.value}`)
			}
		}
		return Option.none()
	}

/**
 * The key of a set of items compared `exact`ly: Effect's structural hash, which Equal.equals keeps, so equal items have
 * one key, arrays, records, Options and class instances included.
 */
export const structuralHash = (item: unknown): number => Hash.hash(item)

/**
 * The same items, in any order, each compared by `item`, where neither side holds an item twice: an answer that repeats
 * an item is not the set its contract names, so a repeat on either side is a difference, which names the repeated item,
 * and never folds away. It is the one unordered comparison: no answer is a multiset. `key` hashes an item consistently
 * with `item`, so items `item` finds equal have one key (structuralHash is that key for `exact`, and for a row
 * compared by its columns' own equality a hash of their canonical forms). The comparison is matcher.ts's bagDifference,
 * which tallies each side by key and compares only within a key's group, so it takes time linear in the answers when
 * keys spread, and finds a repeat or a difference without comparing every pair.
 */
export const set =
	<A>(key: (item: NoInfer<A>) => number, item: Equivalence<A>): Equivalence<ReadonlyArray<A>> =>
	(left, right) => {
		const difference = bagDifference(key, (one: A, other: A) => Option.isNone(item(one, other)))(
			left,
			right
		)
		const repeated = Option.orElse(
			Option.map(difference.repeatedActual, (value) => ["left", value] as const),
			() => Option.map(difference.repeatedExpected, (value) => ["right", value] as const)
		)
		return Option.match(repeated, {
			onSome: ([side, value]) =>
				Option.some(
					`${side} holds ${Formatter.format(value)} more than once, and a set holds an item once`
				),
			onNone: () =>
				Arr.isReadonlyArrayEmpty(difference.extra) && Arr.isReadonlyArrayEmpty(difference.missing)
					? Option.none()
					: Option.some(
							`only left: ${Formatter.format(Arr.map(difference.extra, (t) => t.element))}; only right: ${Formatter.format(Arr.map(difference.missing, (t) => t.element))}`
						)
		})
	}

/**
 * Answers that agree when a domain's own equality says so, each described by `describe` when they do not: the
 * comparison for values structural equality cannot judge, such as class instances that hold private fields.
 */
export const equivalence =
	<O>(equals: (left: O, right: O) => boolean, describe: (answer: O) => string): Equivalence<O> =>
	(left, right) =>
		equals(left, right) ? Option.none() : Option.some(`${describe(left)} is not ${describe(right)}`)

/** Answers compared through what the contract promises about them: `key` projects that part, `inner` compares it. */
export const by =
	<O, K>(key: (answer: O) => K, inner: Equivalence<K>): Equivalence<O> =>
	(left, right) =>
		inner(key(left), key(right))

/** Two sides of an oracle disagreed: the second side's answer differs from the first's in the way `difference` says. */
export class Disagreement extends Schema.TaggedError<
	Disagreement,
	{ readonly brand: unique symbol }
>()("Disagreement", {
	first: Schema.String,
	second: Schema.String,
	difference: Schema.String,
	message: Schema.String
}) {}

/** One side of an oracle: its name, and its answer. */
export type Side<O> = readonly [name: string, answer: O]

/**
 * Checks that every side of an oracle agrees with the first: a second implementation, a model, a specification
 * written as a checker. A disagreement fails with both names and the difference, so the report says which side to
 * suspect, and the model, the code and the documentation are all suspects.
 */
export const agree = <O>(
	sides: Arr.NonEmptyReadonlyArray<Side<O>>,
	comparison: Equivalence<O>
): Effect.Effect<void, Disagreement> => {
	const [firstName, firstAnswer] = Arr.headNonEmpty(sides)
	for (const [name, answer] of Arr.tailNonEmpty(sides)) {
		const difference = comparison(firstAnswer, answer)
		if (Option.isSome(difference)) {
			return Effect.fail(
				Disagreement.make({
					first: firstName,
					second: name,
					difference: difference.value,
					message: `${name} disagrees with ${firstName}: ${difference.value}`
				})
			)
		}
	}
	return Effect.void
}
