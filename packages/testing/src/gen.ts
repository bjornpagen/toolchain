import { Array as Arr, Option, Record as Rec, Schema } from "effect"
import { enumerated, firstBranch, nextBranch } from "#enumerate.ts"
import type { Pending, Reached } from "#features.ts"
import {
	forcedChooser,
	type Generated,
	generate,
	recorder,
	type Source,
	weightsOf
} from "#source.ts"
import type { Tape } from "#tape.ts"

/**
 * A generator: a pure, synchronous function of the decisions it draws. Purity is what lets one generator be searched
 * at random, enumerated exhaustively, replayed from a tape and shrunk by editing its tape: none of those could see
 * through an effect or a hidden cache. A struct, a tuple or a value that depends on an earlier one is a plain function
 * body that draws from the same source: `(s) => ({ id: s.draw(todoId), done: s.draw(boolean) })`.
 */
export type Gen<A> = (source: Source) => A

/** The value a generator produces. */
export type GenValue<G> = G extends Gen<infer A> ? A : never

/** How many items a collection may hold. Every collection states its bound: small inputs find most bugs, and an
 * unbounded generator cannot be enumerated. */
export type Size = Readonly<{ min: number; max: number }>

/**
 * The whole number of `lo..hi` a decision's offset stands for, ordered by distance from zero: the value nearest zero
 * first, then outward one step at a time, the positive side before the negative, and past the shorter side's end the
 * longer side's remaining values. The order is a bijection, so a uniform offset is a uniform value.
 */
const nearZero = (offset: number, lo: number, hi: number): number => {
	if (lo >= 0) {
		return lo + offset
	}
	if (hi <= 0) {
		return hi - offset
	}
	if (offset === 0) {
		return 0
	}
	const paired = Math.min(hi, -lo)
	if (offset <= 2 * paired) {
		const distance = Math.ceil(offset / 2)
		return offset % 2 === 1 ? distance : -distance
	}
	const distance = offset - paired
	return hi > -lo ? distance : -distance
}

const WORD_SPAN = 0x1_0000_0000

/**
 * A whole number between `lo` and `hi`, inclusive, shrinking toward the value nearest zero: zero when the range holds
 * it, otherwise the bound nearest zero. Enumeration yields values in the same order. A range of up to 2^32 values is
 * one decision; a wider one, up to `Number.MAX_SAFE_INTEGER` wide, is two, the high word first and the low one bounded
 * so the whole never passes `hi`. A whole number wider still is a `bigint`.
 */
export const int = (lo: number, hi: number): Gen<number> => {
	const span = hi - lo
	if (span < WORD_SPAN) {
		return (source) => nearZero(source.choose(0, span), lo, hi)
	}
	const highest = Math.floor(span / WORD_SPAN)
	const lowestAtTop = span % WORD_SPAN
	return (source) => {
		const high = source.choose(0, highest)
		const low = source.choose(0, high === highest ? lowestAtTop : WORD_SPAN - 1)
		return nearZero(high * WORD_SPAN + low, lo, hi)
	}
}

/** `false` or `true`, shrinking toward `false`. */
export const boolean: Gen<boolean> = (source) => source.choose(0, 1) === 1

/** Always `value`, drawing nothing. */
export const constant =
	<A>(value: A): Gen<A> =>
	() =>
		value

const caseList: unique symbol = Symbol("@bjornpagen/testing/gen/CaseList")

/**
 * A pick from a literal list: a generator, so a generator may draw one inside a case it builds (an alphabet, a tag), but
 * never a Space by itself, since a space that is a list of cases is an example table. `element` returns one.
 */
export type CaseList<A> = Gen<A> & Readonly<{ [caseList]: true }>

/** What a property draws its cases from: a generator built from generators, never a CaseList. */
export type Space<A> = Gen<A> & Readonly<{ [caseList]?: never }>

/**
 * A space an exhaustion runs every case of, declared with `finite`: the runner counts it before any case runs, and a
 * space too large to count within the case deadline fails, naming it. It is no generator but a space held for an
 * exhaustion, as an Aimed or a Steered space is held for a sampled search, so a sampled search cannot take it, through a
 * generator, a combinator or a wider type alike: its every case runs once, never a sample of it.
 */
export type FiniteSpace<A> = Readonly<{ kind: "finite"; space: Space<A> }>

/** One of `values`, shrinking toward the first: list the simplest first. A pick from a literal list is a CaseList. */
export const element = <const A>(values: ReadonlyArray<A> & Readonly<{ 0: A }>): CaseList<A> =>
	Object.assign((source: Source): A => Arr.getUnsafe(values, source.pick(0, values.length - 1)), {
		[caseList]: true
	} as const)

/**
 * For each situation a property requires, the space that reaches it on every draw: one record whose keys are the
 * situations, so they are written once, there, and a situation has an aim by construction (no roster beside it to
 * forget one in). Its keys' order is the situations' order, a replay token's places among them.
 */
export type Aims<A, F extends string> = { readonly [S in F]: Space<A> }

/**
 * A space whose cases aim at the required situations still pending: a case whose turn aims at a situation is drawn
 * from that situation's aim, a case constructed to reach it, and every other case from `space`. The cases of one
 * steering window aim at distinct pending requirements (features.ts Turns).
 *
 * A property over an aimed space states neither its situations nor its steered budget: the runner reads both off the
 * space (property.ts situatedOf). Its situations are the aims' keys, in order. Its steered budget is one case per
 * situation: each aim reaches its situation on every draw, and the turns aim a window's cases at distinct pending
 * situations, so no situation is pending after as many steered cases as there are aims. An aim that misses its
 * situation fails the property as unreached, so the count is never a guess.
 */
export type Aimed<A, F extends string> = Readonly<{
	kind: "aimed"
	space: Space<A>
	aims: ReadonlyArray<readonly [F, Space<A>]>
}>

/** A space aimed at its situations: `space`, and for each situation, a key of `aims`, the space that reaches it. */
export const aimed = <A, const F extends string>(
	space: Space<A>,
	aims: Aims<A, F>
): Aimed<A, F> => ({
	kind: "aimed",
	space,
	aims: Rec.toEntries(aims)
})

/**
 * A space read of its case's steering (features.ts Pending): none for a case of the rotating stream; for a case of the
 * floor stream or the steered phase, every required situation still pending as its window began, its turn's aim among
 * them. A suite whose case aims at whichever pending situation the state it draws offers (a program aiming each action
 * at every pending feature) reads them all, where an Aimed space hands a case its turn's situation alone. A replay hands
 * the space the pending set its token records, so a replayed case draws as its case did.
 */
export type Steered<A, F extends string> = Readonly<{
	kind: "steered"
	under: (steering: Option.Option<Pending<F>>) => Space<A>
}>

/** A space read of its case's steering: `under` the pending situations, or none for a case drawn unsteered. */
export const steered = <A, const F extends string>(
	under: (steering: Option.Option<Pending<F>>) => Space<A>
): Steered<A, F> => ({ kind: "steered", under })

/**
 * A steered space aimed at some of its property's situations: a case whose turn aims at a situation, a key of `aims`,
 * is drawn from that situation's space, and every other case from `space`, so a situation `aims` leaves out is reached
 * by the draws alone. A steered space, so its property states its situations and its steered budget, measured, where
 * aiming at every situation (aimed) derives both. Its record's entries, in order, are steeredAtList's aims.
 */
export const steeredAt = <A, const F extends string>(
	space: Space<A>,
	aims: Aims<A, F>
): Steered<A, F> => steeredAtList(space, Rec.toEntries(aims))

/**
 * A steered space aimed by a list its module builds at run time, a roster mapped or flattened into `[situation, space]`
 * entries, or an aim at an ordered pair of features, neither of which a record's literal keys state: a case whose turn
 * aims at a situation an entry names is drawn from the first such entry's space, and every other case from `space`.
 * A steered space, as steeredAt's.
 */
export const steeredAtList = <A, const F extends string>(
	space: Space<A>,
	aims: ReadonlyArray<readonly [Reached<F>, Space<A>]>
): Steered<A, F> =>
	steered((steering) =>
		Option.match(
			Option.flatMap(steering, (pending) =>
				Arr.findFirst(aims, ([situation]) => pending.aimed(situation))
			),
			{ onNone: () => space, onSome: ([, aim]) => aim }
		)
	)

/**
 * `space`, and beside it the values regressions recorded, each reachable only through its replay token: every case a
 * search draws, enumerates, mutates or shrinks to is drawn from `space`, and a replay whose recalled decision is k, from
 * 1 to the values' count, is `values[k - 1]` (source.ts recall). A value lying outside what `space` draws, or deeper than
 * `toolchain-test keep` reaches, is kept this way; keep finds its token as it finds a drawn value's. Wrap a property's
 * whole space, inside its aims or its steering, so the recalled decision is its case's first and an unsteered token
 * reaches it.
 */
export const recorded =
	<A>(space: Space<A>, values: Arr.NonEmptyReadonlyArray<A>): Space<A> =>
	(source) => {
		const at = source.recall(values.length)
		return at === 0 ? space(source) : Arr.getUnsafe(values, at - 1)
	}

/** A space declared finite, for an exhaustion: the runner counts it before any case runs. */
export const finite = <A>(space: Space<A>): FiniteSpace<A> => ({ kind: "finite", space })

/** A generator's values, transformed. */
export const map =
	<A, B>(generator: Gen<A>, transform: (value: A) => B): Gen<B> =>
	(source) =>
		transform(generator(source))

/**
 * A value of `first`, then a value of the generator `next` makes of it, drawn in that order on one tape: a case whose
 * later part ranges over what its first part chose (a value within drawn bounds, a subset of a drawn program's steps).
 * A property's space is its whole case, so what a check would have drawn of its value is drawn here.
 */
export const followed =
	<A, B>(first: Gen<A>, next: (value: A) => Gen<B>): Gen<readonly [A, B]> =>
	(source) => {
		const value = first(source)
		return [value, next(value)(source)] as const
	}

/** Labels a generator's decisions, so shrinking and mutation see them as one unit. */
export const span =
	<A>(label: string, generator: Gen<A>): Gen<A> =>
	(source) =>
		source.span(label, () => generator(source))

/** The whole numbers below `N`, built by a tail-recursive count, so a weight is a literal the type admits. */
type Below<N extends number, Counted extends Array<number> = []> = Counted["length"] extends N
	? Counted[number]
	: Below<N, [...Counted, Counted["length"]]>

/**
 * How often an option is drawn: a whole number from 1 to 99. Zero is not a weight, so a choice whose weights are all
 * zero cannot be written; a choice whose options switch off case by case is a swarm choice, which names its floor.
 */
export type Weight = Exclude<Below<100>, 0>

/** One option and how often it is drawn. */
export type Weighted<A> = readonly [weight: Weight, generator: Gen<A>]

/**
 * One of several generators, drawn in proportion to their weights, and shrinking toward the first: one weighted
 * decision (Source.weigh), which a random search draws uniformly over the total weight, so no option is favoured by its
 * position or by an encoding, and which an enumeration meets once an option, so an exhaustive search runs each option's
 * cases once whatever its weight. Every weight is at least one, so the total never is zero.
 */
export const weighted = <A>(options: Arr.NonEmptyReadonlyArray<Weighted<A>>): Gen<A> => {
	const weights = weightsOf(Arr.map(options, ([weight]) => weight))
	return (source) => {
		source.open("weighted")
		const value = Arr.getUnsafe(options, source.weigh(weights))[1](source)
		source.close()
		return value
	}
}

/**
 * One of several generators in proportion to weights computed when the generator is built (a share of a total, a count
 * a model holds), where `weighted` takes weights written in the source. A weight is a whole number, and zero for an
 * option that cannot be drawn there. An option alone in having weight is no choice and draws nothing; when every weight
 * is zero the first option, the floor, is drawn the same way, as a swarm choice draws its floor. The draw is one
 * weighted decision over the options with weight (Source.weigh) and shrinks toward the first of them.
 */
export const proportional =
	<A>(options: Arr.NonEmptyReadonlyArray<readonly [weight: number, generator: Gen<A>]>): Gen<A> =>
	(source) => {
		const live = Arr.filter(options, ([weight]) => Math.floor(weight) > 0)
		if (!Arr.isReadonlyArrayNonEmpty(live)) {
			return Arr.headNonEmpty(options)[1](source)
		}
		if (live.length === 1) {
			return Arr.headNonEmpty(live)[1](source)
		}
		source.open("weighted")
		const chosen = source.weigh(weightsOf(Arr.map(live, ([weight]) => Math.floor(weight))))
		const value = Arr.getUnsafe(live, chosen)[1](source)
		source.close()
		return value
	}

/** One of several generators, equally often, shrinking toward the first. */
export const oneOf = <A>(generators: Arr.NonEmptyReadonlyArray<Gen<A>>): Gen<A> =>
	weighted(Arr.map(generators, (generator): Weighted<A> => [1, generator]))

/**
 * Between `size.min` and `size.max` items, the length chosen uniformly and first, then each item in its own span.
 * Shrinking deletes items by deleting their spans and lowering the length, and simplifies each item in place.
 */
export const array =
	<A>(item: Gen<A>, size: Size): Gen<ReadonlyArray<A>> =>
	(source) => {
		source.open("array")
		const length = source.choose(size.min, size.max)
		const items: Array<A> = []
		for (let index = 0; index < length; index += 1) {
			source.open("element")
			items.push(item(source))
			source.close()
		}
		source.close()
		return items
	}

/** One character whose code point lies between `lo` and `hi`, shrinking toward `lo`. */
export const codePoint = (lo: number, hi: number): Gen<string> =>
	map(int(lo, hi), (point) => String.fromCodePoint(point))

/** The first and last surrogate code points, which only pair into a character and are none on their own. */
const SURROGATES = { first: 0xd800, count: 0x800 } as const

/**
 * Any Unicode scalar value, every code point but a surrogate, shrinking toward U+0000: the characters well-formed text is
 * made of, where `codePoint(0, 0x10ffff)` would also draw a lone surrogate, which is no text at all.
 */
export const unicodeScalar: Gen<string> = map(int(0, 0x10_ffff - SURROGATES.count), (index) =>
	String.fromCodePoint(index < SURROGATES.first ? index : index + SURROGATES.count)
)

/** A string of between `size.min` and `size.max` characters from `character`. */
export const string = (character: Gen<string>, size: Size): Gen<string> =>
	map(array(character, size), Arr.join(""))

/** One character of `alphabet`, shrinking toward its first: build the alphabet from the literals the tests use. */
export const characterOf = (alphabet: Arr.NonEmptyReadonlyArray<string>): Gen<string> =>
	element(alphabet)

/** Some of `values`, in their order, each kept or left by its own decision, shrinking toward fewer. */
export const subarray =
	<A>(values: ReadonlyArray<A>): Gen<ReadonlyArray<A>> =>
	(source) => {
		source.open("subarray")
		const kept: Array<A> = []
		for (const value of values) {
			if (source.choose(0, 1) === 1) {
				kept.push(value)
			}
		}
		source.close()
		return kept
	}

/**
 * A recursive structure at most `depth` levels deep: at each level the base case or one more step, the base case
 * first so shrinking flattens the structure. The bound keeps every value finite and every space enumerable.
 */
export const recursive = <A>(
	base: Gen<A>,
	step: (inner: Gen<A>) => Gen<A>,
	depth: number
): Gen<A> => (depth === 0 ? base : oneOf([base, step(recursive(base, step, depth - 1))]))

/** `Option.none()` one draw in six, otherwise a value of `generator`, shrinking toward none. */
export const option = <A>(generator: Gen<A>): Gen<Option.Option<A>> =>
	weighted([
		[1, constant(Option.none())],
		[5, map(generator, Option.some)]
	])

/**
 * Production's constant five draws in six, otherwise one of `small`, shrinking toward the constant. A threshold the
 * code under test takes as a parameter is drawn this way: the constant in force is what most cases meet and what a
 * failure shrinks to, and the small values put both sides of the threshold within a small case.
 */
export const production = <A>(inForce: A, small: Arr.NonEmptyReadonlyArray<A>): Gen<A> =>
	weighted([
		[5, constant(inForce)],
		[1, element(small)]
	])

/**
 * A non-empty subset of `letters`, drawn per case: one letter that every case has, then each other letter kept or
 * left by its own decision. Strings drawn from a few letters repeat them, which strings drawn from every letter almost
 * never do, and repetition is where code that compares, deduplicates or escapes text goes wrong. The kept letter comes
 * first, so characters drawn from the subset shrink toward it, and it shrinks toward the first of `letters`.
 */
export const alphabet =
	<A>(letters: Arr.NonEmptyReadonlyArray<A>): Gen<Arr.NonEmptyReadonlyArray<A>> =>
	(source) => {
		source.open("alphabet")
		const kept = source.pick(0, letters.length - 1)
		const others: Array<A> = []
		for (let index = 0; index < letters.length; index += 1) {
			if (index !== kept && source.choose(0, 1) === 1) {
				others.push(Arr.getUnsafe(letters, index))
			}
		}
		source.close()
		return [Arr.getUnsafe(letters, kept), ...others]
	}

/**
 * Between `size.min` and `size.max` of `values`, each at most once, in the order drawn: every item picks one of the
 * values not yet picked, so a draw of all of them is a permutation, and distinct values of a finite domain are drawn
 * by construction, never by retrying. It shrinks toward fewer items and toward the
 * values' own order. `size.max` is at most the number of values.
 */
export const shuffled =
	<A>(values: ReadonlyArray<A>, size: Size): Gen<ReadonlyArray<A>> =>
	(source) => {
		source.open("array")
		const length = source.choose(size.min, size.max)
		let rest = values
		const picked: Array<A> = []
		for (let index = 0; index < length; index += 1) {
			source.open("element")
			const at = source.pick(0, rest.length - 1)
			picked.push(Arr.getUnsafe(rest, at))
			rest = Arr.remove(rest, at)
			source.close()
		}
		source.close()
		return picked
	}

/**
 * Between `size.min` and `size.max` whole numbers of `lo..hi` in ascending order, built from the gaps between them, so
 * every draw is sorted by construction and no draw is filtered: the length first, then each gap, each as large as the
 * slack the gaps before it left, where `step` is the least each value exceeds the one before (1 strictly increasing, 0
 * repeating). Shrinking lowers the gaps toward none, toward the run that starts at `lo`.
 */
const ascending =
	(lo: number, hi: number, size: Size, step: 0 | 1): Gen<ReadonlyArray<number>> =>
	(source) => {
		source.open("array")
		const length = source.choose(size.min, size.max)
		const values: Array<number> = []
		let slack = hi - lo - step * Math.max(0, length - 1)
		let at = lo
		for (let index = 0; index < length; index += 1) {
			source.open("element")
			const gap = source.choose(0, slack)
			at += (index === 0 ? 0 : step) + gap
			slack -= gap
			values.push(at)
			source.close()
		}
		source.close()
		return values
	}

/**
 * Between `size.min` and `size.max` distinct whole numbers of `lo..hi`, strictly increasing: a sorted set drawn by its
 * gaps, never sorted or deduplicated after the fact. `size.max` is at most the range's width, `hi - lo + 1`.
 */
export const increasing = (lo: number, hi: number, size: Size): Gen<ReadonlyArray<number>> =>
	ascending(lo, hi, size, 1)

/** Between `size.min` and `size.max` whole numbers of `lo..hi`, in order and repeating as they may: a sorted list. */
export const nondecreasing = (lo: number, hi: number, size: Size): Gen<ReadonlyArray<number>> =>
	ascending(lo, hi, size, 0)

/**
 * Between `size.min` and `size.max` of `values`, each at most once and in their own order: a subset of a chosen size,
 * drawn as its strictly increasing positions, shrinking toward fewer values and toward the first ones. Where the
 * order of the drawn values matters, `shuffled` draws them in any order, each at most once.
 */
export const subset = <A>(values: ReadonlyArray<A>, size: Size): Gen<ReadonlyArray<A>> =>
	map(increasing(0, values.length - 1, size), (at) =>
		Arr.map(at, (index) => Arr.getUnsafe(values, index))
	)

/**
 * A rooted tree of between `size.min` and `size.max` nodes, numbered from the root, as the parent of every node after
 * the first: entry `i` is the parent of node `i + 1`, a node numbered below it, so every draw is a tree, acyclic and
 * connected by construction. A tree has its root, so `size.min` is at least 1. Shrinking moves every node toward the
 * root, toward a star.
 */
export const parents =
	(size: Size): Gen<ReadonlyArray<number>> =>
	(source) => {
		source.open("array")
		const nodes = source.choose(size.min, size.max)
		const parent: Array<number> = []
		for (let node = 1; node < nodes; node += 1) {
			source.open("element")
			parent.push(source.pick(0, node - 1))
			source.close()
		}
		source.close()
		return parent
	}

/**
 * `parts` whole numbers, none negative, that sum to `total`: how `total` items fall into `parts` places (members into
 * owners, rows into families), each count drawn from what the counts before it left and the last taking the rest, so
 * the sum holds by construction. Shrinking empties the first places toward the last.
 */
export const composition =
	(total: number, parts: number): Gen<ReadonlyArray<number>> =>
	(source) => {
		source.open("composition")
		const counts: Array<number> = []
		let rest = total
		for (let place = 1; place < parts; place += 1) {
			const count = source.choose(0, rest)
			counts.push(count)
			rest -= count
		}
		if (parts > 0) {
			counts.push(rest)
		}
		source.close()
		return counts
	}

/**
 * A generator's draw from `source`, and the decisions it made there that a tape records, in order: every choice of
 * more than one value, and every observation. Generated again on exactly these decisions (forcedChooser), it gives the
 * same value, so a draw can be moved to a neighbour by editing them, as shrinking edits a tape.
 */
const drawnWithDecisions = <A>(
	generator: Gen<A>,
	source: Source
): Readonly<{ value: A; decisions: Float64Array }> => {
	const taken: Array<number> = []
	const capturing: Source = {
		...source,
		choose: (lo, hi) => {
			const value = source.choose(lo, hi)
			if (lo < hi) {
				taken.push(value)
			}
			return value
		},
		pick: (lo, hi) => {
			const value = source.pick(lo, hi)
			if (lo < hi) {
				taken.push(value)
			}
			return value
		},
		weigh: (weights) => {
			const value = source.weigh(weights)
			if (weights.weights.length > 1) {
				taken.push(value)
			}
			return value
		},
		recall: (count) => {
			const value = source.recall(count)
			taken.push(value)
			return value
		},
		observe: (decided) => {
			taken.push(decided)
			return source.observe(decided)
		},
		draw: (inner) => inner(capturing)
	}
	return { value: generator(capturing), decisions: Float64Array.from(taken) }
}

/** Whether two tapes made the same decisions. */
const sameDecisions = (a: Tape, b: Tape): boolean =>
	a.length === b.length && a.values.every((value, at) => value === b.values[at])

/**
 * The key nearest the one `decisions` draw that `taken` does not hold, or none when the key generator holds no other:
 * first each decision of the drawn key in order, stepped up from its value through as many of its other values as `taken` holds keys,
 * wrapping to its least (a decision the key reads one-to-one meets a new key among them), every other decision kept;
 * then every key of the generator in its enumeration order after `drawn`, wrapping once to the first. Both walk the key
 * generator's own space and nothing beside it, so the walk ends within that space, however large an item built from a
 * key may be. Every candidate is generated on one recorder's buffers.
 */
const nearestNew = <K>(
	key: Gen<K>,
	decisions: Float64Array,
	taken: ReadonlySet<K>
): Option.Option<K> => {
	const buffers = recorder()
	const drawn = generate(buffers, key, forcedChooser(decisions, decisions.length)).tape
	const isNew = (generated: Generated<K>): boolean => !taken.has(generated.value)
	for (let at = 0; at < drawn.length; at += 1) {
		const lo = drawn.lo[at] ?? 0
		const width = (drawn.hi[at] ?? 0) - lo + 1
		const from = (drawn.values[at] ?? 0) - lo
		for (let step = 1; step < width && step <= taken.size; step += 1) {
			const edited = drawn.values.slice(0, drawn.length)
			edited[at] = lo + ((from + step) % width)
			const neighbour = generate(buffers, key, forcedChooser(edited, edited.length))
			if (isNew(neighbour)) {
				return Option.some(neighbour.value)
			}
		}
	}
	let branch = nextBranch(drawn)
	let wrapped = false
	for (;;) {
		if (Option.isNone(branch)) {
			if (wrapped) {
				return Option.none()
			}
			wrapped = true
		}
		const step = enumerated(
			buffers,
			key,
			Option.getOrElse(branch, () => firstBranch)
		)
		if (wrapped && sameDecisions(step.generated.tape, drawn)) {
			return Option.none()
		}
		if (isNew(step.generated)) {
			return Option.some(step.generated.value)
		}
		branch = step.next
	}
}

/**
 * A unique array's key generator holds fewer distinct keys than the least length the array was asked for: a defect of
 * the caller's generator, never a case, with the keys it held and the length it needed.
 */
export class UniqueKeysExhausted extends Schema.TaggedError<
	UniqueKeysExhausted,
	{ readonly brand: unique symbol }
>()("UniqueKeysExhausted", { held: Schema.Int, needed: Schema.Int, message: Schema.String }) {}

/**
 * Between `size.min` and `size.max` items of distinct keys, distinct by construction: the length is drawn first, then
 * for each item a key from `key` and the item `itemOf` builds from it. A key an earlier item holds is moved to the
 * nearest key that is new (nearestNew), which walks the key generator's space alone, never an item's, so the walk ends
 * however large what `itemOf` draws beside the key. No case is discarded and no key drawn twice. A key that is new is a
 * plain draw of `key`; one that repeats is a deterministic function of its draw and the keys before it, so a case
 * replays and shrinks as its tape says, shrinking deleting items and simplifying each key and item in place. A key
 * generator whose distinct keys run out stops the array there, and one holding fewer than `size.min` of them is a
 * defect of the caller's generator, never a case. Keys are compared as a `Set` compares, so a key is a string or a
 * number.
 */
export const uniqueArray =
	<K extends string | number, A>(
		key: Gen<K>,
		itemOf: (key: K) => Gen<A>,
		size: Size
	): Gen<ReadonlyArray<A>> =>
	(source) => {
		source.open("array")
		const length = source.choose(size.min, size.max)
		const seen = new Set<K>()
		const items: Array<A> = []
		for (let index = 0; index < length; index += 1) {
			source.open("element")
			const drawn = drawnWithDecisions(key, source)
			const unique = seen.has(drawn.value)
				? nearestNew(key, drawn.decisions, seen)
				: Option.some(drawn.value)
			if (Option.isNone(unique)) {
				source.close()
				if (items.length < size.min) {
					throw UniqueKeysExhausted.make({
						held: items.length,
						needed: size.min,
						message: `uniqueArray: the key generator holds ${items.length} distinct keys, fewer than the ${size.min} the array needs`
					})
				}
				break
			}
			seen.add(unique.value)
			items.push(source.draw(itemOf(unique.value)))
			source.close()
		}
		source.close()
		return items
	}

/** Between `size.min` and `size.max` distinct values of `key`, each drawn as uniqueArray draws a key. */
export const uniqueKeys = <K extends string | number>(
	key: Gen<K>,
	size: Size
): Gen<ReadonlyArray<K>> => uniqueArray(key, constant, size)

/** Between `size.min` and `size.max` bytes, shrinking toward fewer and toward zero. */
export const bytes = (size: Size): Gen<Uint8Array> =>
	map(array(int(0, 255), size), (values) => Uint8Array.from(values))

/**
 * `count` equal values made apart: `generator` runs once on the case's decisions, then again on the same decisions for
 * each twin, so the twins are equal by structure and share no object. A test of code that must not tell equal values
 * by identity, or must not let one mutate the other, takes twins.
 */
export const clone =
	<A>(generator: Gen<A>, count: number): Gen<ReadonlyArray<A>> =>
	(source) => {
		const taken: Array<number> = []
		const capturing: Source = {
			...source,
			choose: (lo, hi) => {
				const value = source.choose(lo, hi)
				taken.push(value)
				return value
			},
			pick: (lo, hi) => {
				const value = source.pick(lo, hi)
				taken.push(value)
				return value
			},
			weigh: (weights) => {
				const value = source.weigh(weights)
				taken.push(value)
				return value
			},
			recall: (options) => {
				const value = source.recall(options)
				taken.push(value)
				return value
			},
			draw: (inner) => inner(capturing)
		}
		const twins: Array<A> = [generator(capturing)]
		while (twins.length < count) {
			let at = 0
			const next = (lo: number) => {
				const value = taken[at] ?? lo
				at += 1
				return value
			}
			const replayed: Source = {
				...source,
				choose: next,
				pick: next,
				weigh: () => next(0),
				recall: () => next(0),
				draw: (inner) => inner(replayed),
				span: (_label, run) => run(),
				open: () => undefined,
				close: () => undefined,
				observe: () => "as-recorded"
			}
			twins.push(generator(replayed))
		}
		return twins
	}
