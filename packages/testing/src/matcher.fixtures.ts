import { isDeepStrictEqual } from "node:util"
import { Array as Arr, Option, Order, Record as Rec } from "effect"
import { array, element, finite } from "#gen.ts"
import { atLeast, atMost, eq, type Matcher } from "#matcher.ts"

/**
 * The matchers' box: small whole numbers, and matchers over them that overlap, so a pairing of elements with matchers
 * has choices to get wrong (atLeast(0) accepts every element, eq(k) one), which is where a greedy pairing fails.
 */
const VALUES = [0, 1, 2] as const

const KINDS = ["eq", "atMost", "atLeast"] as const

export type Kind = (typeof KINDS)[number]

/** A matcher of the box, as data: its kind and its bound. */
export type Spec = Readonly<{ kind: Kind; k: number }>

/** The matcher a spec names. */
export const specMatcher = (s: Spec): Matcher<number> =>
	s.kind === "eq" ? eq(s.k) : s.kind === "atMost" ? atMost(s.k) : atLeast(s.k)

/** What the spec's matcher means, written from its definition alone. */
export const holds = (s: Spec, x: number): boolean =>
	s.kind === "eq" ? x === s.k : s.kind === "atMost" ? x <= s.k : x >= s.k

/** Every ordering of `items`, by definition: the first item at each place, then every ordering of the rest. */
const permutations = <A>(items: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> =>
	items.length === 0
		? [[]]
		: Arr.flatMap(items, (item, i) =>
				Arr.map(permutations([...Arr.take(items, i), ...Arr.drop(items, i + 1)]), (rest) => [
					item,
					...rest
				])
			)

/** Every list of `n` distinct indices below `m`, in every order: the injections of n places into m. */
const injections = (n: number, m: number): ReadonlyArray<ReadonlyArray<number>> =>
	n === 0
		? [[]]
		: Arr.flatMap(injections(n - 1, m), (prefix) =>
				Arr.flatMap(
					Array.from({ length: m }, (_, j) => j),
					(j) => (Arr.contains(prefix, j) ? [] : [[...prefix, j]])
				)
			)

/** Whether some permutation of `xs` matches `specs` place by place: UnorderedElementsAre's definition. */
export const somePermutationMatches = (
	xs: ReadonlyArray<number>,
	specs: ReadonlyArray<Spec>
): boolean =>
	xs.length === specs.length &&
	Arr.some(permutations(xs), (p) => Arr.every(specs, (s, i) => holds(s, p[i] ?? -1)))

/** Whether each spec can take an element of its own that it matches: IsSupersetOf's definition. */
export const everySpecHasItsOwnElement = (
	xs: ReadonlyArray<number>,
	specs: ReadonlyArray<Spec>
): boolean =>
	Arr.some(injections(specs.length, xs.length), (into) =>
		Arr.every(specs, (s, i) => holds(s, xs[into[i] ?? -1] ?? -1))
	)

/** Whether each element can take a spec of its own that matches it: IsSubsetOf's definition. */
export const everyElementHasItsOwnSpec = (
	xs: ReadonlyArray<number>,
	specs: ReadonlyArray<Spec>
): boolean =>
	Arr.some(injections(xs.length, specs.length), (into) =>
		Arr.every(xs, (x, i) => {
			const s = specs[into[i] ?? -1]
			return s !== undefined && holds(s, x)
		})
	)

/**
 * Whether pairing each element in turn with the first spec still free that matches it pairs every element: the greedy
 * pairing, which a box case where it fails and a permutation matches tells from a maximum matching.
 */
export const greedyPairsAll = (xs: ReadonlyArray<number>, specs: ReadonlyArray<Spec>): boolean => {
	const taken = new Set<number>()
	return (
		xs.length === specs.length &&
		Arr.every(xs, (x) => {
			const j = Arr.findFirstIndex(specs, (s, at) => !taken.has(at) && holds(s, x))
			return Option.match(j, {
				onNone: () => false,
				onSome: (at) => {
					taken.add(at)
					return true
				}
			})
		})
	)
}

/** Whether a list holds no element twice. */
export const distinct = (xs: ReadonlyArray<number>): boolean =>
	Arr.every(xs, (x, i) => !Arr.some(Arr.drop(xs, i + 1), (y) => isDeepStrictEqual(x, y)))

export const spec = finite((source): Spec => ({
	kind: source.draw(element(KINDS)),
	k: source.draw(element(VALUES))
}))

export const values = array(element(VALUES), { min: 0, max: 3 })

export const specs = array(spec, { min: 0, max: 3 })

export const PAIRINGS = [
	"a permutation matches",
	"no permutation matches",
	"the greedy pairing fails where a permutation matches",
	"every element and matcher has a partner yet no permutation matches"
] as const

export const SETS = [
	"equal sets",
	"different sets",
	"a repeat on the actual side",
	"a repeat on the expected side"
] as const

export const CONTAINERS = [
	"an empty list",
	"a list one matcher accepts all of",
	"a list one matcher accepts some of",
	"a list one matcher accepts none of"
] as const

export const COMBINATORS = [
	"both match",
	"only the first matches",
	"only the second matches",
	"neither matches"
] as const

export const ASSERTIONS = ["a passing assertion", "a failing assertion"] as const

/** The leaves of the canonical-key box: the values deep strict equality tells apart by more than their text. */
const LEAVES = [0, -0, 1n, "a"] as const

/** A container of the box, as data: its kind and its members, built into two values that differ only in order. */
export type Shape =
	| Readonly<{ kind: "leaf"; value: (typeof LEAVES)[number] }>
	| Readonly<{ kind: "list" | "object" | "map" | "set"; members: ReadonlyArray<Shape> }>

const CONTAINER_KINDS = ["list", "object", "map", "set"] as const

const leaf = finite((source): Shape => ({ kind: "leaf", value: source.draw(element(LEAVES)) }))

const inner = finite((source): Shape =>
	source.draw(element(["leaf", "container"] as const)) === "leaf"
		? source.draw(leaf)
		: {
				kind: source.draw(element(CONTAINER_KINDS)),
				members: source.draw(array(leaf, { min: 0, max: 2 }))
			}
)

/** Every container of up to 2 members, each a leaf or a container of up to 2 leaves. */
export const shapes = finite((source): Shape => ({
	kind: source.draw(element(CONTAINER_KINDS)),
	members: source.draw(array(inner, { min: 0, max: 2 }))
}))

/**
 * The value a shape names, its members inserted in order (`reversed` false) or in reverse (true): an object's fields
 * are named by position ("a", "b"), a Map maps each member to one constant (so members a Map takes for one key, 0 and -0 among them, are one entry whichever comes first), a Set's elements are its
 * members, and a list keeps its order whichever way, so the two values are deep-strictly equal by construction.
 */
export const valueOf = (shape: Shape, reversed: boolean): unknown => {
	if (shape.kind === "leaf") {
		return shape.value
	}
	const members = Arr.map(shape.members, (m, i) => [i, valueOf(m, reversed)] as const)
	const inserted = reversed && shape.kind !== "list" ? Arr.reverse(members) : members
	switch (shape.kind) {
		case "list":
			return Arr.map(inserted, ([, v]) => v)
		case "object":
			return Rec.fromEntries(Arr.map(inserted, ([i, v]) => [i === 0 ? "a" : "b", v] as const))
		case "map":
			return new Map(Arr.map(inserted, ([, v]) => [v, "member"]))
		case "set":
			return new Set(Arr.map(inserted, ([, v]) => v))
	}
}

/** Whether the shape holds a container of `kind` with two members, whose order its twin reverses. */
export const reorders = (shape: Shape, kind: Shape["kind"]): boolean =>
	shape.kind !== "leaf" &&
	((shape.kind === kind && shape.members.length === 2) ||
		Arr.some(shape.members, (m) => reorders(m, kind)))

export const MULTISETS = [
	"equal multisets",
	"equal multisets that repeat an element",
	"different multisets of one size",
	"different multisets"
] as const

export const REORDERED = ["a reordered object", "a reordered map", "a reordered set"] as const

/** The directions of the sortedness box: the numbers ascending and descending, so a matcher that reads no order fails one. */
export const directions = element(["ascending", "descending"] as const)

/** The order a direction names. */
export const orderIn = (direction: "ascending" | "descending"): Order.Order<number> =>
	direction === "ascending" ? Order.Number : Order.flip(Order.Number)

/** Whether every element of `xs` is in `order` with every later one: sortedness by its definition, every pair. */
export const inOrder = (xs: ReadonlyArray<number>, order: Order.Order<number>): boolean =>
	Arr.every(xs, (x, i) => Arr.every(Arr.drop(xs, i + 1), (y) => order(x, y) <= 0))

export const SORTEDNESS = [
	"a list of at most one element",
	"a sorted list of distinct elements",
	"a sorted list that repeats an element",
	"a list out of order"
] as const
