import { AssertionError } from "node:assert"
import { inspect, isDeepStrictEqual } from "node:util"
import { Array as Arr, Option, Order, Record as Rec, String as Str } from "effect"

/**
 * Matchers, gMock's (googletest's googlemock/include/gmock/gmock-matchers.h): a test states the property it claims as a
 * value that matches every answer the contract allows and nothing else, so it fails only when something that matters
 * broke, never at an order, a spelling or a count the contract leaves open. A matcher describes itself and its negation
 * in words a failure prints ("has 2 elements that match, in some order, ..."), and explains a mismatch: which element,
 * which field, which part of a composite failed and how, gMock's MatchAndExplain. Matchers compose: the container,
 * field and composite matchers take matchers, and a plain value where a matcher is taken stands for `eq` of it.
 * `assertThat(actual, matcher)` is the assertion; `matches(matcher)` the predicate.
 */

/** What a matcher says of one value: whether it matches, and why, in words that follow the value ("which ..."). */
export type Verdict = Readonly<{ matched: boolean; why: string }>

/**
 * A matcher's judgement, typed as a method's parameter is: a matcher of numbers stands where a pattern of `like` takes a
 * matcher of any value, at the place a number stands.
 */
type Judge<T> = { judge(actual: T): Verdict }["judge"]

/** A predicate over values of T that describes itself and its negation and explains its verdict. */
export class Matcher<T> {
	readonly description: string
	readonly negation: string
	readonly explain: Judge<T>
	constructor(description: string, negation: string, explain: Judge<T>) {
		this.description = description
		this.negation = negation
		this.explain = explain
	}
	[inspect.custom](): string {
		return this.description
	}
}

const shown = (value: unknown): string =>
	inspect(value, { depth: 6, breakLength: Number.POSITIVE_INFINITY })

const matched: Verdict = { matched: true, why: "" }

const unmatched = (why: string): Verdict => ({ matched: false, why })

/** `why` after a comma, or nothing when it is empty. */
const further = (why: string): string => (why === "" ? "" : `, ${why}`)

/** Whether `value` is a matcher, of whatever type. */
export const isMatcher = (value: unknown): value is Matcher<unknown> => value instanceof Matcher

/** A matcher, or a plain value standing for `eq` of it. */
export type Matching<T> = Matcher<T> | T

const isMatcherOf = <T>(m: Matching<T>): m is Matcher<T> => m instanceof Matcher

/** `m` as a matcher: a plain value is `eq` of it. */
const matcherOf = <T>(m: Matching<T>): Matcher<T> => (isMatcherOf(m) ? m : eq(m))

/** Whether `actual` matches `m`: the matcher as a predicate. */
export const matches =
	<T>(m: Matching<T>) =>
	(actual: T): boolean =>
		matcherOf(m).explain(actual).matched

/** A matcher of its own, gMock's Truly: its words and its test. */
export const truly = <T>(description: string, test: (actual: T) => boolean): Matcher<T> =>
	new Matcher(description, `is not ${description}`, (actual) => ({
		matched: test(actual),
		why: ""
	}))

const isPlain = (value: unknown): value is Readonly<Record<string, unknown>> =>
	value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype

/**
 * Where two values differ under deep strict equality, a path into them, or none where they agree: a list by its length
 * and then its first differing element, a plain object by its first differing field, anything else whole.
 */
const firstDifference = (
	actual: unknown,
	expected: unknown,
	path: string
): Option.Option<string> => {
	if (isDeepStrictEqual(actual, expected)) {
		return Option.none()
	}
	const at = path === "" ? "it" : path
	if (Arr.isArray(expected) && Arr.isArray(actual)) {
		if (actual.length !== expected.length) {
			return Option.some(
				`${at} has ${actual.length} elements where ${expected.length} were expected`
			)
		}
		for (const [i, e] of expected.entries()) {
			const inner = firstDifference(actual[i], e, `${path}[${i}]`)
			if (Option.isSome(inner)) {
				return inner
			}
		}
	}
	if (isPlain(expected) && isPlain(actual)) {
		for (const k of new Set([...Rec.keys(expected), ...Rec.keys(actual)])) {
			if (!(k in actual)) {
				return Option.some(`${at} lacks ${k}`)
			}
			if (!(k in expected)) {
				return Option.some(`${at} has ${k} where none was expected`)
			}
			const inner = firstDifference(actual[k], expected[k], `${path}.${k}`)
			if (Option.isSome(inner)) {
				return inner
			}
		}
	}
	return Option.some(`${at} is ${shown(actual)} where ${shown(expected)} was expected`)
}

/** Deep strict equality with `expected`; a mismatch names the first place the values differ. */
export const eq = <T>(expected: T): Matcher<T> =>
	new Matcher(`is equal to ${shown(expected)}`, `is not equal to ${shown(expected)}`, (actual) =>
		Option.match(firstDifference(actual, expected, ""), {
			onNone: () => matched,
			onSome: (difference) => unmatched(`where ${difference}`)
		})
	)

/** Any value. */
export const anything = <T>(): Matcher<T> =>
	new Matcher("is anything", "is never anything", () => matched)

/** The negation of `m`: its description is `m`'s negation, and the reverse. */
export const not = <T>(m: Matching<T>): Matcher<T> => {
	const inner = matcherOf(m)
	return new Matcher(inner.negation, inner.description, (actual) => {
		const verdict = inner.explain(actual)
		return { matched: !verdict.matched, why: verdict.why }
	})
}

const joined = (parts: ReadonlyArray<string>, word: string): string =>
	parts.length === 1
		? (parts[0] ?? "")
		: Arr.join(
				Arr.map(parts, (p) => `(${p})`),
				` ${word} `
			)

/** Every one of `ms`; a mismatch names the first that fails and why. */
export const allOf = <T>(ms: Arr.NonEmptyReadonlyArray<Matching<T>>): Matcher<T> => {
	const inner = Arr.map(ms, matcherOf)
	return new Matcher(
		joined(
			Arr.map(inner, (m) => m.description),
			"and"
		),
		joined(
			Arr.map(inner, (m) => m.negation),
			"or"
		),
		(actual) =>
			Option.match(
				Arr.findFirst(
					Arr.map(inner, (m) => [m, m.explain(actual)] as const),
					([, verdict]) => !verdict.matched
				),
				{
					onNone: () => matched,
					onSome: ([m, verdict]) => unmatched(`which ${m.negation}${further(verdict.why)}`)
				}
			)
	)
}

/** At least one of `ms`; a mismatch says why each failed. */
export const anyOf = <T>(ms: Arr.NonEmptyReadonlyArray<Matching<T>>): Matcher<T> => {
	const inner = Arr.map(ms, matcherOf)
	return new Matcher(
		joined(
			Arr.map(inner, (m) => m.description),
			"or"
		),
		joined(
			Arr.map(inner, (m) => m.negation),
			"and"
		),
		(actual) => {
			const verdicts: ReadonlyArray<Verdict> = Arr.map(inner, (m) => m.explain(actual))
			const some = Arr.some(verdicts, (v) => v.matched)
			return some
				? matched
				: unmatched(
						Arr.join(
							Arr.flatMap(verdicts, (v, i) => (v.why === "" ? [] : [`#${i}: ${v.why}`])),
							"; "
						)
					)
		}
	)
}

/** Deep-equal to one of `values`: an outcome among the set the contract allows. */
export const oneOf = <T>(values: ReadonlyArray<T>): Matcher<T> =>
	new Matcher(`is one of ${shown(values)}`, `is none of ${shown(values)}`, (actual) =>
		Arr.some(values, (v) => isDeepStrictEqual(actual, v)) ? matched : unmatched("")
	)

/**
 * `project(actual)` matches `m`: gMock's ResultOf and Property, a matcher of one part of a value, `what` naming the part
 * ("whose rows", "the laws it names").
 */
export const where = <T, U>(
	what: string,
	project: (actual: T) => U,
	m: Matching<U>
): Matcher<T> => {
	const inner = matcherOf(m)
	return new Matcher(`${what} ${inner.description}`, `${what} ${inner.negation}`, (actual) => {
		const part = project(actual)
		const verdict = inner.explain(part)
		return verdict.matched ? matched : unmatched(`${what} is ${shown(part)}${further(verdict.why)}`)
	})
}

/** The matchers of an object's stated fields, each a matcher or a value of its field's type. */
type Fields<T> = { readonly [K in keyof T]?: Matching<T[K]> }

/**
 * An object with at least the stated fields, each matching its matcher or equal to its value: gMock's Field, the
 * narrow assertion of the parts a property claims, every other field left open.
 */
export const fieldsAre = <T extends object>(fields: Fields<T>): Matcher<T> => {
	const stated: ReadonlyArray<readonly [string, Matcher<unknown>]> = Arr.map(
		Rec.toEntries(fields),
		([k, m]) => [k, matcherOf(m)] as const
	)
	return new Matcher(
		`has ${Arr.join(
			Arr.map(stated, ([k, m]) => `${k} that ${m.description}`),
			", "
		)}`,
		`has ${Arr.join(
			Arr.map(stated, ([k, m]) => `${k} that ${m.negation}`),
			" or "
		)}`,
		(actual) => {
			for (const [k, m] of stated) {
				const value: unknown = Reflect.get(actual, k)
				if (!(k in actual)) {
					return unmatched(`which has no ${k}`)
				}
				const verdict = m.explain(value)
				if (!verdict.matched) {
					return unmatched(`whose ${k} is ${shown(value)}${further(verdict.why)}`)
				}
			}
			return matched
		}
	)
}

type Ordered = number | bigint

/** At most `bound`: a bound the structure gives, never a measured count. */
export const atMost = <T extends Ordered>(bound: T): Matcher<T> =>
	new Matcher(`is at most ${bound}`, `is more than ${bound}`, (actual) =>
		actual <= bound ? matched : unmatched("which is past it")
	)

/** At least `bound`. */
export const atLeast = <T extends Ordered>(bound: T): Matcher<T> =>
	new Matcher(`is at least ${bound}`, `is less than ${bound}`, (actual) =>
		actual >= bound ? matched : unmatched("which is short of it")
	)

/** Between `lo` and `hi`, both included. */
export const between = <T extends Ordered>(lo: T, hi: T): Matcher<T> =>
	new Matcher(`is between ${lo} and ${hi}`, `is outside ${lo} to ${hi}`, (actual) =>
		actual >= lo && actual <= hi ? matched : unmatched("")
	)

/** A text holding `needle`. */
export const hasSubstr = (needle: string): Matcher<string> =>
	new Matcher(
		`has the substring ${shown(needle)}`,
		`has no substring ${shown(needle)}`,
		(actual) => ({
			matched: Str.includes(needle)(actual),
			why: ""
		})
	)

/** A text matching `pattern`. */
export const matchesPattern = (pattern: RegExp): Matcher<string> =>
	new Matcher(`matches ${String(pattern)}`, `does not match ${String(pattern)}`, (actual) => ({
		matched: pattern.test(actual),
		why: ""
	}))

const listOf = <E>(actual: Iterable<E>): ReadonlyArray<E> => Arr.fromIterable(actual)

const elementWord = (n: number): string => `${n} element${n === 1 ? "" : "s"}`

/** 0 to n - 1, none for 0. */
const indicesBelow = (n: number): ReadonlyArray<number> => Array.from({ length: n }, (_, i) => i)

/** A collection whose size matches `m`. */
export const sizeIs = <E>(m: Matching<number>): Matcher<Iterable<E>> =>
	where("whose size", (a: Iterable<E>) => listOf(a).length, m)

/** A collection of no element. */
export const isEmpty = <E>(): Matcher<Iterable<E>> =>
	new Matcher("is empty", "is not empty", (actual) => {
		const items = listOf(actual)
		return items.length === 0
			? matched
			: unmatched(`which has ${elementWord(items.length)}: ${shown(items)}`)
	})

/** A collection with an element matching `m`. */
export const containsElement = <E>(m: Matching<E>): Matcher<Iterable<E>> => {
	const inner = matcherOf(m)
	return new Matcher(
		`contains an element that ${inner.description}`,
		`contains no element that ${inner.description}`,
		(actual) => {
			const at = Arr.findFirstIndex(listOf(actual), (e) => inner.explain(e).matched)
			return Option.isSome(at) ? matched : unmatched("")
		}
	)
}

/** A collection every element of which matches `m`; a mismatch names the first that does not. */
export const each = <E>(m: Matching<E>): Matcher<Iterable<E>> => {
	const inner = matcherOf(m)
	return new Matcher(
		`only contains elements that ${inner.description}`,
		`contains some element that ${inner.negation}`,
		(actual) => {
			for (const [i, e] of listOf(actual).entries()) {
				const verdict = inner.explain(e)
				if (!verdict.matched) {
					return unmatched(
						`whose element #${i}, ${shown(e)}, ${inner.negation}${further(verdict.why)}`
					)
				}
			}
			return matched
		}
	)
}

const listed = <E>(inner: ReadonlyArray<Matcher<E>>): string =>
	Arr.join(
		Arr.map(inner, (m, j) => `#${j} ${m.description}`),
		", "
	)

/** A collection whose element #i matches `ms[i]`, of exactly as many elements: an order that is the contract. */
export const elementsAre = <E>(ms: ReadonlyArray<Matching<E>>): Matcher<Iterable<E>> => {
	const inner = Arr.map(ms, matcherOf)
	return new Matcher(
		inner.length === 0
			? "is empty"
			: `has ${elementWord(inner.length)}, in order, that match ${listed(inner)}`,
		inner.length === 0
			? "is not empty"
			: `does not have ${elementWord(inner.length)}, in order, that match ${listed(inner)}`,
		(actual) => {
			const items = listOf(actual)
			if (items.length !== inner.length) {
				return unmatched(`which has ${elementWord(items.length)}`)
			}
			for (const [i, [e, m]] of Arr.zip(items, inner).entries()) {
				const verdict = m.explain(e)
				if (!verdict.matched) {
					return unmatched(`whose element #${i}, ${shown(e)}, ${m.negation}${further(verdict.why)}`)
				}
			}
			return matched
		}
	)
}

/**
 * A collection each element of which is in `order` with the next (`order(a, b) <= 0`), equal neighbours included: an
 * order that is the contract, as results leaving a database are ordered by their result key, stated as the order
 * itself, never as a comparison with a sorted copy of the result, which states it only by recomputing it. A mismatch
 * names the first pair out of order.
 */
export const isSortedBy = <E>(order: Order.Order<E>): Matcher<Iterable<E>> =>
	new Matcher(
		"is sorted, each element in order with the next",
		"is not sorted, some element out of order with the next",
		(actual) => {
			const items = listOf(actual)
			for (const [i, [e, next]] of Arr.zip(items, Arr.drop(items, 1)).entries()) {
				if (order(e, next) > 0) {
					return unmatched(
						`whose element #${i}, ${shown(e)}, comes after element #${i + 1}, ${shown(next)}`
					)
				}
			}
			return matched
		}
	)

/**
 * A maximum matching of a bipartite graph, Hopcroft and Karp's: `edges[i]` lists the right vertices left vertex i may
 * pair with, and the answer gives each left vertex its partner, or -1. It runs in O(E·√V), the bound for maximum
 * bipartite matching; a greedy pairing is no matching at all where matchers overlap (an element taken by the first
 * matcher it meets may be the only one a later matcher accepts).
 */
const maximumMatching = (
	edges: ReadonlyArray<ReadonlyArray<number>>,
	right: number
): ReadonlyArray<number> => {
	const free = -1
	const unreached = Number.POSITIVE_INFINITY
	const pairLeft: Array<number> = Array.from({ length: edges.length }, () => free)
	const pairRight: Array<number> = Array.from({ length: right }, () => free)
	const layer: Array<number> = Array.from({ length: edges.length }, () => 0)
	/** Layers the left vertices by distance from a free one along alternating paths; true if one reaches a free right vertex. */
	const layered = (): boolean => {
		const queue: Array<number> = []
		for (const u of indicesBelow(edges.length)) {
			layer[u] = pairLeft[u] === free ? 0 : unreached
			if (pairLeft[u] === free) {
				queue.push(u)
			}
		}
		let found = false
		for (let head = 0; head < queue.length; head += 1) {
			const u = queue[head] ?? 0
			for (const v of edges[u] ?? []) {
				const w = pairRight[v] ?? free
				found ||= w === free
				if (w !== free && layer[w] === unreached) {
					layer[w] = (layer[u] ?? 0) + 1
					queue.push(w)
				}
			}
		}
		return found
	}
	/** An augmenting path from u along the layers, flipped into the matching if found. */
	const augment = (u: number): boolean => {
		for (const v of edges[u] ?? []) {
			const w = pairRight[v] ?? free
			if (!(w === free || (layer[w] === (layer[u] ?? 0) + 1 && augment(w)))) {
				continue
			}
			pairLeft[u] = v
			pairRight[v] = u
			return true
		}
		layer[u] = unreached
		return false
	}
	/** Each phase finds a path when the layers reach a free right vertex; a phase that finds none ends the search. */
	let grew = true
	while (grew && layered()) {
		grew = false
		for (const u of indicesBelow(edges.length)) {
			if (pairLeft[u] === free && augment(u)) {
				grew = true
			}
		}
	}
	return pairLeft
}

/** Which containment of elements in matchers a collection matcher requires: a bijection, or one side covered. */
type Cover = "exact" | "superset" | "subset"

/**
 * A collection whose elements and the matchers `inner` pair off under `cover`: every element with a matcher of its own
 * and every matcher with an element of its own (exact), every matcher (superset), or every element (subset). The pairing
 * is a maximum matching of the graph of which element each matcher accepts; a mismatch names the elements and matchers
 * no pairing covers, as gMock's VerifyMatchMatrix does.
 */
const paired = <E>(
	inner: ReadonlyArray<Matcher<E>>,
	cover: Cover,
	description: string,
	negation: string
): Matcher<Iterable<E>> =>
	new Matcher(description, negation, (actual) => {
		const items = listOf(actual)
		if (cover === "exact" && items.length !== inner.length) {
			return unmatched(`which has ${elementWord(items.length)}`)
		}
		const edges = Arr.map(items, (e) =>
			Arr.flatMap(inner, (m, j) => (m.explain(e).matched ? [j] : []))
		)
		const pairing = maximumMatching(edges, inner.length)
		const unpairedElements = Arr.filter(indicesBelow(items.length), (i) => pairing[i] === -1)
		const pairedMatchers = new Set(pairing)
		const unpairedMatchers = Arr.filter(indicesBelow(inner.length), (j) => !pairedMatchers.has(j))
		const elementsCovered = unpairedElements.length === 0
		const matchersCovered = unpairedMatchers.length === 0
		const covered =
			cover === "exact"
				? elementsCovered && matchersCovered
				: cover === "superset"
					? matchersCovered
					: elementsCovered
		if (covered) {
			return matched
		}
		const loose = [
			...(cover === "superset"
				? []
				: Arr.map(
						unpairedElements,
						(i) =>
							`element #${i}, ${shown(items[i])}, ${(edges[i] ?? []).length === 0 ? "matches no matcher" : "is left over by every pairing"}`
					)),
			...(cover === "subset"
				? []
				: Arr.map(
						unpairedMatchers,
						(j) =>
							`matcher #${j} (${inner[j]?.description ?? ""}) ${Arr.some(edges, (es) => Arr.contains(es, j)) ? "is left over by every pairing" : "matches no element"}`
					))
		]
		return unmatched(`where ${Arr.join(loose, "; ")}`)
	})

/**
 * A collection whose elements match `inner` under some permutation, each element its own matcher, gMock's
 * UnorderedElementsAre. Its matchers are predicates with no key, so every element meets every matcher (n·m judgements,
 * the least a pairing of predicates can make); a comparison with values is multisetOf, linear.
 */
export const unorderedElementsAre = <E>(inner: ReadonlyArray<Matcher<E>>): Matcher<Iterable<E>> =>
	paired(
		inner,
		"exact",
		inner.length === 0
			? "is empty"
			: `has ${elementWord(inner.length)} that match, in some order, ${listed(inner)}`,
		inner.length === 0
			? "is not empty"
			: `has no ordering of ${elementWord(inner.length)} that match ${listed(inner)}`
	)

/** A collection with, for each of `ms`, an element of its own that matches it: gMock's IsSupersetOf. */
export const isSupersetOf = <E>(inner: ReadonlyArray<Matcher<E>>): Matcher<Iterable<E>> =>
	paired(
		inner,
		"superset",
		`has, each its own element, elements that match ${listed(inner)}`,
		`lacks, each its own element, elements that match ${listed(inner)}`
	)

/** A collection each element of which matches one of `ms` of its own: gMock's IsSubsetOf. */
export const isSubsetOf = <E>(inner: ReadonlyArray<Matcher<E>>): Matcher<Iterable<E>> =>
	paired(
		inner,
		"subset",
		`has only elements that match, each its own, ${listed(inner)}`,
		`has an element left with none of ${listed(inner)} to match it`
	)

/**
 * A text that two values deep strict equality finds equal always share, gMock's and node:assert's equality made a key:
 * a primitive by its type and value (-0 apart from 0, NaN one value, 1n apart from 1), a list by its elements in order,
 * a Map or a Set by its entries in any order, a Date by its time, and any other object by its prototype's constructor
 * and its own enumerable fields in any order. Values that share a key may still differ (two symbols of one description,
 * a hole and an undefined), so a key only groups the values an equality then compares: a comparison of n values costs
 * n keys and the comparisons within their groups, linear where keys spread, never every pair.
 */
export const canonicalKey = (value: unknown): string => keyOf(value, new Set())

const keyOf = (value: unknown, open: Set<object>): string => {
	switch (typeof value) {
		case "number":
			return Object.is(value, -0) ? "n:-0" : `n:${value}`
		case "bigint":
			return `b:${value}`
		case "string":
			return `s:${inspect(value)}`
		case "boolean":
			return `t:${value}`
		case "undefined":
			return "u"
		case "symbol":
			return `y:${String(value.description)}`
		case "function":
			return `f:${value.name}`
		case "object":
			return value === null ? "null" : objectKeyOf(value, open)
	}
}

/** An object's key: its constructor's name and its contents; an object met again inside itself is a cycle, one key. */
const objectKeyOf = (value: object, open: Set<object>): string => {
	if (open.has(value)) {
		return "cycle"
	}
	open.add(value)
	const prototype: unknown = Object.getPrototypeOf(value)
	const constructor: unknown =
		typeof prototype === "object" && prototype !== null
			? Reflect.get(prototype, "constructor")
			: undefined
	const kind = typeof constructor === "function" ? constructor.name : "none"
	const sorted = (keys: ReadonlyArray<string>): string =>
		Arr.join(Arr.sort(keys, Order.String), ",")
	const contents = Arr.isArray(value)
		? `[${Arr.join(
				Arr.map(value, (e) => keyOf(e, open)),
				","
			)}]`
		: value instanceof Map
			? `{${sorted(Arr.map(Arr.fromIterable(value), ([k, v]) => `${keyOf(k, open)}=>${keyOf(v, open)}`))}}`
			: value instanceof Set
				? `{${sorted(Arr.map(Arr.fromIterable(value), (e) => keyOf(e, open)))}}`
				: value instanceof Date
					? `(${value.getTime()})`
					: value instanceof RegExp
						? `(${value.source}/${value.flags})`
						: value instanceof Error
							? `(${value.name}:${value.message})`
							: ArrayBuffer.isView(value)
								? `(${Arr.join(Arr.map(Arr.fromIterable(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)), String), ",")})`
								: `{${sorted(Arr.map(Rec.keys(value), (k) => `${inspect(k)}:${keyOf(Reflect.get(value, k), open)}`))}}`
	open.delete(value)
	return `${kind}${contents}`
}

/** A class of equal elements of one side of a bag comparison: one of them, and how many times the side holds it. */
type Tally<E> = { readonly element: E; count: number }

/** The elements of `items` tallied into classes of `same`, grouped by `key`, which `same` respects. */
const talliesOf = <E, K>(
	key: (element: E) => K,
	same: (one: E, other: E) => boolean,
	items: ReadonlyArray<E>
): ReadonlyMap<K, ReadonlyArray<Tally<E>>> => {
	const groups = new Map<K, Array<Tally<E>>>()
	for (const element of items) {
		const k = key(element)
		const group = groups.get(k) ?? []
		const tally = Arr.findFirst(group, (t) => same(t.element, element))
		if (Option.isSome(tally)) {
			tally.value.count += 1
		} else {
			group.push({ element, count: 1 })
			groups.set(k, group)
		}
	}
	return groups
}

/** The tallies of `from` that `against` holds fewer of, each by how many more `from` holds. */
const excessOf = <E, K>(
	same: (one: E, other: E) => boolean,
	from: ReadonlyMap<K, ReadonlyArray<Tally<E>>>,
	against: ReadonlyMap<K, ReadonlyArray<Tally<E>>>
): ReadonlyArray<Tally<E>> =>
	Arr.flatMap(Arr.fromIterable(from), ([k, group]) =>
		Arr.flatMap(group, (t) => {
			const held = Option.match(
				Arr.findFirst(against.get(k) ?? [], (o) => same(o.element, t.element)),
				{ onNone: () => 0, onSome: (o) => o.count }
			)
			return t.count > held ? [{ element: t.element, count: t.count - held }] : []
		})
	)

/** How two lists differ as bags: what each holds more of than the other, and the first element each side repeats. */
export type BagDifference<E> = Readonly<{
	extra: ReadonlyArray<Tally<E>>
	missing: ReadonlyArray<Tally<E>>
	repeatedActual: Option.Option<E>
	repeatedExpected: Option.Option<E>
}>

/**
 * Two lists compared as bags under the equivalence `same`, which `key` respects (elements `same` finds equal share a
 * key): each side tallied into classes within its key's group, so the comparison costs a key per element and the
 * comparisons within groups, linear in the lists where keys spread. The one comparison of unordered answers: a set is
 * a bag with no repeat.
 */
export const bagDifference =
	<E, K>(key: (element: E) => K, same: (one: E, other: E) => boolean) =>
	(actual: ReadonlyArray<E>, expected: ReadonlyArray<E>): BagDifference<E> => {
		const ofActual = talliesOf(key, same, actual)
		const ofExpected = talliesOf(key, same, expected)
		const repeatIn = (tallies: ReadonlyMap<K, ReadonlyArray<Tally<E>>>): Option.Option<E> =>
			Option.map(
				Arr.findFirst(Arr.flatten(Arr.fromIterable(tallies.values())), (t) => t.count > 1),
				(t) => t.element
			)
		return {
			extra: excessOf(same, ofActual, ofExpected),
			missing: excessOf(same, ofExpected, ofActual),
			repeatedActual: repeatIn(ofActual),
			repeatedExpected: repeatIn(ofExpected)
		}
	}

const deepBags = bagDifference(canonicalKey, isDeepStrictEqual)

const talliesShown = (tallies: ReadonlyArray<Tally<unknown>>): string =>
	Arr.join(
		Arr.map(tallies, (t) => (t.count === 1 ? shown(t.element) : `${shown(t.element)} ×${t.count}`)),
		", "
	)

/** Why two bags differ: what is missing and what is extra, each with how many more times. */
const bagWhy = <E>(difference: BagDifference<E>): string =>
	`where ${Arr.join(
		[
			...(difference.missing.length === 0 ? [] : [`it lacks ${talliesShown(difference.missing)}`]),
			...(difference.extra.length === 0 ? [] : [`it has besides ${talliesShown(difference.extra)}`])
		],
		"; "
	)}`

/**
 * The elements of `expected`, each as many times as it holds them, in any order: equality of multisets, each element
 * compared as deep strict equality compares, in time linear in the lists (canonicalKey). A mismatch names what is
 * missing and what is extra, each with its count.
 */
export const multisetOf = <E>(expected: ReadonlyArray<E>): Matcher<Iterable<E>> =>
	new Matcher(
		`is the multiset ${shown(expected)}, in any order`,
		`is not the multiset ${shown(expected)}`,
		(actual) => {
			const difference = deepBags(listOf(actual), expected)
			return difference.extra.length === 0 && difference.missing.length === 0
				? matched
				: unmatched(bagWhy(difference))
		}
	)

/**
 * The elements of `expected`, each once, in any order: equality of sets, in time linear in the lists. A side that holds
 * an element twice is no set, and its repeat is a mismatch named as such, never folded away.
 */
export const setOf = <E>(expected: ReadonlyArray<E>): Matcher<Iterable<E>> =>
	new Matcher(
		`is the set ${shown(expected)}, each element once, in any order`,
		`is not the set ${shown(expected)}`,
		(actual) => {
			const difference = deepBags(listOf(actual), expected)
			const repeated = difference.repeatedActual.pipe(
				Option.map((e) => [e, "actual"] as const),
				Option.orElse(() =>
					Option.map(difference.repeatedExpected, (e) => [e, "expected"] as const)
				)
			)
			return Option.match(repeated, {
				onSome: ([e, side]) =>
					unmatched(`where ${shown(e)} stands more than once in the ${side} side`),
				onNone: () =>
					difference.extra.length === 0 && difference.missing.length === 0
						? matched
						: unmatched(bagWhy(difference))
			})
		}
	)

/**
 * `actual` matches `m`; otherwise the assertion fails, its report the caller's reason and gMock's three lines: what was
 * expected (the matcher's description), the actual value, and which part of it failed and how.
 */
export function assertThat<T>(
	actual: T,
	m: Matching<NoInfer<T>>,
	...why: readonly [] | readonly [why: string]
): void {
	const inner = matcherOf(m)
	const verdict = inner.explain(actual)
	if (verdict.matched) {
		return
	}
	throw new AssertionError({
		message: `${why.length === 0 ? "" : `${why[0]}\n\n`}Expected: ${inner.description}\n  Actual: ${shown(actual)}${verdict.why === "" ? "" : `\n   Which: ${verdict.why}`}`,
		actual,
		expected: inner.description,
		operator: "assertThat"
	})
}
