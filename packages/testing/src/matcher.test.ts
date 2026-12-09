/**
 * The matchers (matcher.ts), each held to its definition over a box of small whole numbers and overlapping matchers:
 * the pairing matchers (unorderedElementsAre, isSupersetOf, isSubsetOf) agree with a search of every permutation and
 * injection, so a maximum matching, never a greedy pairing, decides them; setOf is equality of sets that refuses a
 * repeat on either side; the container matchers (containsElement, each, sizeIs, isEmpty, elementsAre) and the
 * combinators (not, allOf, anyOf, oneOf, where, fieldsAre, atMost, atLeast, between, eq) agree with what they mean,
 * and each describes itself as its negation's negation; and assertThat passes exactly on a match, and its failure
 * states what was expected and which part of the value failed.
 */
import { AssertionError } from "node:assert"
import { isDeepStrictEqual } from "node:util"
import { regex } from "arkregex"
import { Array as Arr, Effect, Number as Num, Option, Order, String as Str } from "effect"
import { assert } from "#assert.ts"
import { finite, int } from "#gen.ts"
import {
	ASSERTIONS,
	MULTISETS,
	REORDERED,
	reorders,
	shapes,
	valueOf,
	COMBINATORS,
	CONTAINERS,
	directions,
	distinct,
	everyElementHasItsOwnSpec,
	everySpecHasItsOwnElement,
	greedyPairsAll,
	holds,
	inOrder,
	orderIn,
	PAIRINGS,
	SETS,
	SORTEDNESS,
	somePermutationMatches,
	spec,
	specMatcher,
	specs,
	values
} from "#matcher.fixtures.ts"
import {
	allOf,
	anyOf,
	assertThat,
	atLeast,
	atMost,
	between,
	containsElement,
	each,
	elementsAre,
	eq,
	fieldsAre,
	hasSubstr,
	isEmpty,
	isSortedBy,
	isSubsetOf,
	isSupersetOf,
	matches,
	multisetOf,
	canonicalKey,
	matchesPattern,
	not,
	oneOf,
	setOf,
	sizeIs,
	truly,
	unorderedElementsAre,
	where,
	anything
} from "#matcher.ts"
import { property } from "#property.ts"

export const pairingMatchersAgreeWithEveryPermutation = property.exhaust(
	finite((source) => ({ xs: source.draw(values), ss: source.draw(specs) })),
	{
		box: "every list of up to 3 of the values 0, 1 and 2 against every list of up to 3 matchers eq, atMost or atLeast of one of them",
		needs: {},
		situations: PAIRINGS,
		check:
			(_resources, c) =>
			({ xs, ss }) =>
				Effect.sync(() => {
					const ms = Arr.map(ss, specMatcher)
					const permuted = somePermutationMatches(xs, ss)
					c.note(permuted ? "a permutation matches" : "no permutation matches")
					if (permuted && !greedyPairsAll(xs, ss)) {
						c.note("the greedy pairing fails where a permutation matches")
					}
					const everyEdge =
						Arr.every(xs, (x) => Arr.some(ss, (s) => holds(s, x))) &&
						Arr.every(ss, (s) => Arr.some(xs, (x) => holds(s, x)))
					if (!permuted && xs.length === ss.length && everyEdge) {
						c.note("every element and matcher has a partner yet no permutation matches")
					}
					const unordered = unorderedElementsAre(ms).explain(xs)
					assert.equal(
						unordered.matched,
						permuted,
						"unorderedElementsAre matches exactly where a permutation does"
					)
					assert.equal(
						unordered.matched,
						unordered.why === "",
						"a mismatch, and only a mismatch, says why"
					)
					assert.equal(
						isSupersetOf(ms).explain(xs).matched,
						everySpecHasItsOwnElement(xs, ss),
						"isSupersetOf matches exactly where each matcher has an element of its own"
					)
					assert.equal(
						isSubsetOf(ms).explain(xs).matched,
						everyElementHasItsOwnSpec(xs, ss),
						"isSubsetOf matches exactly where each element has a matcher of its own"
					)
				}),
		oracle: {
			kind: "specification",
			name: "every permutation of the elements, and every injection of matchers into elements and of elements into matchers, tried by definition"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/matcher.ts",
				original: "if (!(w === free || (layer[w] === (layer[u] ?? 0) + 1 && augment(w)))) {",
				replacement: "if (!(w === free)) {",
				why: "A pairing that never re-routes a matched element is the greedy one, which leaves an element unpaired where another order of pairing pairs every one."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "\t\t\t\t\t? matchersCovered\n",
				replacement: "\t\t\t\t\t? elementsCovered\n",
				why: "isSupersetOf asks that every element be paired, not every matcher, so a list with more elements than matchers never matches and one that leaves a matcher unpaired does."
			}
		]
	}
)

export const setOfIsEqualityOfSets = property.exhaust(
	finite((source) => ({ actual: source.draw(values), expected: source.draw(values) })),
	{
		box: "every pair of lists of up to 3 of the values 0, 1 and 2",
		needs: {},
		situations: SETS,
		check:
			(_resources, c) =>
			({ actual, expected }) =>
				Effect.sync(() => {
					const same =
						distinct(actual) &&
						distinct(expected) &&
						isDeepStrictEqual(Arr.sort(actual, Order.Number), Arr.sort(expected, Order.Number))
					c.note(
						!distinct(actual)
							? "a repeat on the actual side"
							: !distinct(expected)
								? "a repeat on the expected side"
								: same
									? "equal sets"
									: "different sets"
					)
					const verdict = setOf(expected).explain(actual)
					assert.equal(
						verdict.matched,
						same,
						"setOf matches exactly the same elements, each once on both sides"
					)
					if (!distinct(actual) || !distinct(expected)) {
						assert.ok(
							Str.includes("more than once")(verdict.why),
							`the repeat is named: ${verdict.why}`
						)
					}
				}),
		oracle: {
			kind: "second-implementation",
			name: "both sides checked distinct, then sorted and compared"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/matcher.ts",
				original: "const repeated = difference.repeatedActual.pipe(",
				replacement:
					'const repeated = Option.none<readonly [E, "actual" | "expected"]>()\n\t\t\tconst unread = difference.repeatedActual.pipe(',
				why: "A side that repeats an element is read as the multiset it is, so [1, 1] and [1, 1] are taken for one set."
			}
		]
	}
)

export const containerMatchersAgreeWithTheirDefinitions = property.exhaust(
	finite((source) => ({ xs: source.draw(values), ss: source.draw(specs) })),
	{
		box: "every list of up to 3 of the values 0, 1 and 2 against every list of up to 3 matchers eq, atMost or atLeast of one of them",
		needs: {},
		situations: CONTAINERS,
		check:
			(_resources, c) =>
			({ xs, ss }) =>
				Effect.sync(() => {
					const ms = Arr.map(ss, specMatcher)
					const pointwise =
						xs.length === ss.length && Arr.every(ss, (s, i) => holds(s, xs[i] ?? -1))
					assert.equal(
						elementsAre(ms).explain(xs).matched,
						pointwise,
						"elementsAre matches element by element"
					)
					assert.equal(
						sizeIs(ss.length).explain(xs).matched,
						xs.length === ss.length,
						"sizeIs matches the size"
					)
					assert.equal(isEmpty().explain(xs).matched, xs.length === 0, "isEmpty matches no element")
					const first = ss[0]
					if (xs.length === 0) {
						c.note("an empty list")
					}
					if (first !== undefined) {
						const m = specMatcher(first)
						const some = Arr.some(xs, (x) => holds(first, x))
						const all = Arr.every(xs, (x) => holds(first, x))
						if (xs.length > 0) {
							c.note(
								all
									? "a list one matcher accepts all of"
									: some
										? "a list one matcher accepts some of"
										: "a list one matcher accepts none of"
							)
						}
						assert.equal(
							containsElement(m).explain(xs).matched,
							some,
							"containsElement matches some element"
						)
						assert.equal(each(m).explain(xs).matched, all, "each matches every element")
					}
				}),
		oracle: {
			kind: "specification",
			name: "some, every, the size and the elements place by place, by definition"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/matcher.ts",
				original: "const at = Arr.findFirstIndex(listOf(actual), (e) => inner.explain(e).matched)",
				replacement:
					"const at = Arr.findFirstIndex(listOf(actual), (e) => !inner.explain(e).matched)",
				why: "containsElement looks for an element the matcher refuses, so it matches a list holding none it accepts."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "for (const [i, e] of listOf(actual).entries()) {",
				replacement:
					"for (const [i] of listOf(actual).entries()) {\n\t\t\t\tconst e = Arr.getUnsafe(listOf(actual), 0)",
				why: "each reads only the first element, so a list whose later element fails matches."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "for (const [i, [e, m]] of Arr.zip(items, inner).entries()) {",
				replacement:
					"for (const [i, [, m]] of Arr.zip(items, inner).entries()) {\n\t\t\t\tconst e = Arr.getUnsafe(items, 0)",
				why: "elementsAre holds every matcher to the first element, so an order that differs past it matches."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: 'where("whose size", (a: Iterable<E>) => listOf(a).length, m)',
				replacement: 'where("whose size", (a: Iterable<E>) => listOf(a).length + 1, m)',
				why: "sizeIs counts one element too many."
			}
		]
	}
)

export const combinatorsAgreeWithTheirDefinitions = property.exhaust(
	finite((source) => ({ x: source.draw(int(0, 3)), a: source.draw(spec), b: source.draw(spec) })),
	{
		box: "every value 0 to 3 against every pair of matchers eq, atMost or atLeast of 0, 1 or 2",
		needs: {},
		situations: COMBINATORS,
		check:
			(_resources, c) =>
			({ x, a, b }) =>
				Effect.sync(() => {
					const [ma, mb] = [specMatcher(a), specMatcher(b)]
					const [ha, hb] = [holds(a, x), holds(b, x)]
					c.note(
						ha && hb
							? "both match"
							: ha
								? "only the first matches"
								: hb
									? "only the second matches"
									: "neither matches"
					)
					const means = (claim: string, matched: boolean, expected: boolean): void => {
						assert.equal(matched, expected, claim)
					}
					means("not negates", not(ma).explain(x).matched, !ha)
					means("allOf is a conjunction", allOf([ma, mb]).explain(x).matched, ha && hb)
					means("anyOf is a disjunction", anyOf([ma, mb]).explain(x).matched, ha || hb)
					means("oneOf is membership", oneOf([a.k, b.k]).explain(x).matched, x === a.k || x === b.k)
					means(
						"between includes both ends",
						between(Math.min(a.k, b.k), Math.max(a.k, b.k)).explain(x).matched,
						Num.between(x, { minimum: Math.min(a.k, b.k), maximum: Math.max(a.k, b.k) })
					)
					means(
						"hasSubstr is a substring",
						hasSubstr(String(a.k)).explain(String(x * 10 + b.k)).matched,
						Str.includes(String(a.k))(String(x * 10 + b.k))
					)
					means(
						"matchesPattern is a match",
						matchesPattern(regex("^1")).explain(String(x * 10 + a.k)).matched,
						Str.startsWith("1")(String(x * 10 + a.k))
					)
					means(
						"truly is its test",
						truly("even", (n: number) => n % 2 === 0).explain(x).matched,
						x % 2 === 0
					)
					means("matches is the predicate", matches(ma)(x), ha)
					means("anything matches", anything<number>().explain(x).matched, true)
					means("atMost is at most", atMost(a.k).explain(x).matched, x <= a.k)
					means("atLeast is at least", atLeast(a.k).explain(x).matched, x >= a.k)
					means(
						"where reads its part",
						where("doubled", (n: number) => n * 2, eq(2 * a.k)).explain(x).matched,
						x === a.k
					)
					const value = { first: [x], second: x }
					means(
						"fieldsAre reads each stated field",
						fieldsAre<typeof value>({ first: containsElement(ma), second: mb }).explain(value)
							.matched,
						ha && hb
					)
					const expected = { first: [a.k], second: x }
					const equal = eq(expected).explain(value)
					means("eq is deep equality", equal.matched, isDeepStrictEqual(value, expected))
					if (!equal.matched) {
						assert.ok(
							Str.includes(".first[0]")(equal.why),
							`eq names the field that differs: ${equal.why}`
						)
					}
					assert.equal(
						not(ma).description,
						ma.negation,
						"not's description is its matcher's negation"
					)
					assert.equal(
						not(ma).negation,
						ma.description,
						"and its negation the matcher's description"
					)
					assert.ok(
						Str.includes(ma.description)(allOf([ma, mb]).description) &&
							Str.includes(mb.description)(anyOf([ma, mb]).description),
						"a composite describes itself by its parts"
					)
				}),
		oracle: {
			kind: "specification",
			name: "each combinator's meaning written in plain boolean logic over the box's matchers"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/matcher.ts",
				original: "return { matched: !verdict.matched, why: verdict.why }",
				replacement: "return { matched: verdict.matched, why: verdict.why }",
				why: "not matches what its matcher matches."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "([, verdict]) => !verdict.matched",
				replacement: "([, verdict]) => verdict.matched && !verdict.matched",
				why: "allOf never finds a failing part, so it matches whatever its first part refuses."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "const some = Arr.some(verdicts, (v) => v.matched)",
				replacement: "const some = Arr.every(verdicts, (v) => v.matched)",
				why: "anyOf is a conjunction."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "Arr.some(values, (v) => isDeepStrictEqual(actual, v))",
				replacement: "isDeepStrictEqual(actual, values[0])",
				why: "oneOf admits only the first outcome of its set."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "matched: Str.includes(needle)(actual),",
				replacement: "matched: Str.startsWith(needle)(actual),",
				why: "hasSubstr finds its needle only at the start of the text."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "matched: test(actual),",
				replacement: "matched: !test(actual),",
				why: "truly matches what its test refuses."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "actual >= lo && actual <= hi",
				replacement: "actual > lo && actual <= hi",
				why: "between leaves out its lower end."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "const value: unknown = Reflect.get(actual, k)",
				replacement: "const value: unknown = Reflect.get(actual, stated[0]?.[0] ?? k)",
				why: "fieldsAre holds every stated field's matcher to the first field."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: `\`\${path}.\${k}\``,
				replacement: "path",
				why: "eq's explanation loses the field a difference is in."
			}
		]
	}
)

export const aFailedAssertionSaysWhatWasExpectedAndWhichPartFailed = property.exhaust(
	finite((source) => ({ xs: source.draw(values), ss: source.draw(specs) })),
	{
		box: "every list of up to 3 of the values 0, 1 and 2 against every list of up to 3 matchers eq, atMost or atLeast of one of them",
		needs: {},
		situations: ASSERTIONS,
		check:
			(_resources, c) =>
			({ xs, ss }) =>
				Effect.sync(() => {
					const m = unorderedElementsAre(Arr.map(ss, specMatcher))
					const verdict = m.explain(xs)
					const thrown = (() => {
						try {
							assertThat(xs, m, "the reason")
							return undefined
						} catch (error) {
							return error
						}
					})()
					c.note(verdict.matched ? "a passing assertion" : "a failing assertion")
					assert.equal(
						thrown === undefined,
						verdict.matched,
						"assertThat passes exactly on a match"
					)
					if (thrown === undefined) {
						return
					}
					assert.ok(thrown instanceof AssertionError, "a failure is an AssertionError")
					const message = thrown instanceof AssertionError ? thrown.message : ""
					assert.ok(
						Str.startsWith("the reason\n\n")(message) &&
							Str.includes(`Expected: ${m.description}`)(message) &&
							Str.includes("  Actual: ")(message) &&
							Str.includes(`   Which: ${verdict.why}`)(message),
						`the report states the reason, the description, the value and which part failed: ${message}`
					)
				}),
		oracle: {
			kind: "specification",
			name: "gMock's report: the reason, Expected, Actual and Which"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/matcher.ts",
				original: `Which: \${verdict.why}`,
				replacement: "Which: ",
				why: "The report never says which part of the value failed."
			}
		]
	}
)

export const multisetOfIsEqualityOfMultisets = property.exhaust(
	finite((source) => ({ actual: source.draw(values), expected: source.draw(values) })),
	{
		box: "every pair of lists of up to 3 of the values 0, 1 and 2",
		needs: {},
		situations: MULTISETS,
		check:
			(_resources, c) =>
			({ actual, expected }) =>
				Effect.sync(() => {
					const same = isDeepStrictEqual(
						Arr.sort(actual, Order.Number),
						Arr.sort(expected, Order.Number)
					)
					c.note(
						same
							? distinct(actual)
								? "equal multisets"
								: "equal multisets that repeat an element"
							: actual.length === expected.length
								? "different multisets of one size"
								: "different multisets"
					)
					const verdict = multisetOf(expected).explain(actual)
					assert.equal(
						verdict.matched,
						same,
						"multisetOf matches exactly the same elements, each as often"
					)
					assert.equal(
						verdict.matched,
						verdict.why === "",
						"a mismatch, and only a mismatch, says why"
					)
				}),
		oracle: { kind: "second-implementation", name: "both sides sorted and compared" },
		kept: [],
		kills: [
			{
				file: "packages/testing/src/matcher.ts",
				original: "return t.count > held ? [{ element: t.element, count: t.count - held }] : []",
				replacement: "return held === 0 ? [{ element: t.element, count: t.count - held }] : []",
				why: "A bag comparison asks only whether the other side holds an element, never how often, so [1, 1, 2] and [1, 2, 2] are one multiset."
			}
		]
	}
)

export const canonicalKeyIsSharedByDeepEqualValues = property.exhaust(shapes, {
	box: "every list, object, Map or Set of up to 2 members, each one of 0, -0, 1n and \"a\" or a container of up to 2 of them, against its twin built with every object's, Map's and Set's members inserted in reverse",
	needs: {},
	situations: REORDERED,
	check: (_resources, c) => (shape) =>
		Effect.sync(() => {
			for (const kind of ["object", "map", "set"] as const) {
				if (reorders(shape, kind)) {
					c.note(`a reordered ${kind}`)
				}
			}
			const [value, twin] = [valueOf(shape, false), valueOf(shape, true)]
			assert.ok(
				isDeepStrictEqual(value, twin),
				"the twin is deep-strictly equal to the value, by construction"
			)
			assert.equal(canonicalKey(twin), canonicalKey(value), "deep-equal values share their key")
			assert.ok(
				multisetOf([value, twin]).explain([twin, value]).matched,
				"and compare equal as bags"
			)
		}),
	oracle: {
		kind: "specification",
		name: "node:util isDeepStrictEqual: values it finds equal must share a key"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/matcher.ts",
			original: 'Arr.join(Arr.sort(keys, Order.String), ",")',
			replacement: 'Arr.join(keys, ",")',
			why: "An object's, Map's or Set's key follows its insertion order, so two deep-equal values built in different orders fall in different groups and are taken for different elements."
		}
	]
})

export const isSortedByIsSortedness = property.exhaust(
	finite((source) => ({ xs: source.draw(values), direction: source.draw(directions) })),
	{
		box: "every list of up to 3 of the values 0, 1 and 2 against the numbers' order ascending and descending",
		needs: {},
		situations: SORTEDNESS,
		check:
			(_resources, c) =>
			({ xs, direction }) =>
				Effect.sync(() => {
					const order = orderIn(direction)
					const sorted = inOrder(xs, order)
					c.note(
						xs.length <= 1
							? "a list of at most one element"
							: !sorted
								? "a list out of order"
								: distinct(xs)
									? "a sorted list of distinct elements"
									: "a sorted list that repeats an element"
					)
					const verdict = isSortedBy(order).explain(xs)
					assert.equal(
						verdict.matched,
						sorted,
						"isSortedBy matches exactly where every element is in order with every later one"
					)
					const firstDescent = Arr.findFirstIndex(
						xs,
						(x, i) => i + 1 < xs.length && order(x, xs[i + 1] ?? x) > 0
					)
					if (Option.isSome(firstDescent)) {
						const i = firstDescent.value
						assert.ok(
							Str.includes(`element #${i}, ${xs[i]}, comes after element #${i + 1}, ${xs[i + 1]}`)(
								verdict.why
							),
							`the mismatch names the first pair out of order: ${verdict.why}`
						)
					}
				}),
		oracle: {
			kind: "specification",
			name: "every element against every later one, by the order's definition"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/matcher.ts",
				original: "if (order(e, next) > 0) {",
				replacement: "if (order(e, next) >= 0) {",
				why: "isSortedBy refuses equal neighbours, so a sorted result that repeats a key, as a projection's result may, is taken for one out of order."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "of Arr.zip(items, Arr.drop(items, 1)).entries()) {",
				replacement: "of Arr.zip(Arr.take(items, 1), Arr.drop(items, 1)).entries()) {",
				why: "isSortedBy reads only the first pair, so a list out of order past it matches."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: "if (order(e, next) > 0) {",
				replacement: "if (e > next) {",
				why: "isSortedBy judges by the numbers' ascending order whatever order it is given, so a descending result is refused and an ascending one taken for descending."
			},
			{
				file: "packages/testing/src/matcher.ts",
				original: `\`whose element #\${i}, \${shown(e)}, comes after element #\${i + 1}, \${shown(next)}\``,
				replacement: `\`whose element #0, \${shown(e)}, comes after element #1, \${shown(next)}\``,
				why: "The mismatch names the first two places whichever pair is out of order."
			}
		]
	}
)
