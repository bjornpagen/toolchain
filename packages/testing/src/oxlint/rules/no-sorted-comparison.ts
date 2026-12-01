import { Array as Arr, Option } from "effect"
import { type AnyNode, type Context, refusal } from "#oxlint/rule.ts"
import { EQUALITIES, isCallTo, isNamed, sidesOf, valueOf } from "#oxlint/syntax.ts"

/** The calls that sort: Effect's Array sorts, under the name each is known by, given what they sort or applied to it. */
export const SORTS: ReadonlyArray<string> = ["Array.sort", "Array.sortBy", "Array.sortWith"]

/** The methods that sort what they are called on: an array's `sort`, in place, and its `toSorted`, a copy. */
export const SORT_METHODS: ReadonlyArray<string> = ["sort", "toSorted"]

/** The pipe that applies a data-last sort: Effect's `pipe` function, and any value's `pipe` method. */
export const PIPES: ReadonlyArray<string> = ["pipe"]

const isMethodCall = (node: AnyNode, names: ReadonlyArray<string>): boolean =>
	node.type === "CallExpression" &&
	node.callee.type === "MemberExpression" &&
	!node.callee.computed &&
	Arr.contains(names, node.callee.property.name)

/**
 * A sorted value as a sort spells it: a sort given what it sorts (`Arr.sort(items, order)`), a data-last sort applied to
 * it (`Arr.sortBy(order)(items)`) or piped into last (`pipe(items, Arr.sort(order))`, `items.pipe(Arr.sort(order))`), or
 * a sort method's call (`items.toSorted(order)`).
 */
const isSortCall = (context: Context, node: AnyNode): boolean => {
	if (isCallTo(context, node, SORTS) || isMethodCall(node, SORT_METHODS)) {
		return true
	}
	if (node.type !== "CallExpression") {
		return false
	}
	if (isCallTo(context, node.callee, SORTS)) {
		return true
	}
	return (
		(isNamed(context, node.callee, PIPES) || isMethodCall(node, PIPES)) &&
		Option.exists(Arr.last(node.arguments), (last) => isCallTo(context, last, SORTS))
	)
}

/** Whether a function returns a sort's value: its expression body, or a return statement of its block. */
const returnsSorted = (context: Context, fn: AnyNode): boolean => {
	if (fn.type !== "ArrowFunctionExpression" && fn.type !== "FunctionExpression") {
		return false
	}
	const body = fn.body
	if (body === null) {
		return false
	}
	if (body.type !== "BlockStatement") {
		return isSortCall(context, valueOf(context, body))
	}
	return Arr.some(
		body.body,
		(statement) =>
			statement.type === "ReturnStatement" &&
			statement.argument !== null &&
			isSortCall(context, valueOf(context, statement.argument))
	)
}

/**
 * A sorted value: a sort's call, or a call of a sorting helper, a `const` function that returns one (`const sorted =
 * (names) => Arr.sort(names, Order.String)`).
 */
const isSorted = (context: Context, node: AnyNode): boolean =>
	isSortCall(context, node) ||
	(node.type === "CallExpression" && returnsSorted(context, valueOf(context, node.callee)))

/**
 * A compared value that is, or holds in an object or array literal, a sorted value, each looked through the `const`
 * that names it.
 */
const holdsSorted = (context: Context, compared: AnyNode): boolean => {
	const node = valueOf(context, compared)
	if (isSorted(context, node)) {
		return true
	}
	if (node.type === "ObjectExpression") {
		return Arr.some(
			node.properties,
			(property) => property.type === "Property" && holdsSorted(context, property.value)
		)
	}
	return (
		node.type === "ArrayExpression" &&
		Arr.some(
			node.elements,
			(element) =>
				element !== null && element.type !== "SpreadElement" && holdsSorted(context, element)
		)
	)
}

/**
 * An equality assertion with a sorted value on either side. A sort before a comparison states neither claim a result
 * can make: an unordered result is compared as the multiset or set it is, and an ordered one is asserted to be in its
 * order, where a sorted copy compared with it recomputes the order it claims and reports a difference as a reordered
 * list.
 */
export const noSortedComparison = refusal(
	"sorted",
	"This compares a sorted copy, which states neither that a result promises no order nor the order it promises. Compare an unordered result with setOf or multisetOf (@bjornpagen/testing/matcher), and assert an ordered one with isSortedBy.",
	(context, refuse) => ({
		CallExpression: (node) => {
			if (
				Option.exists(sidesOf(context, node, EQUALITIES), (sides) =>
					Arr.some(sides, (side) => holdsSorted(context, side))
				)
			) {
				refuse(node)
			}
		}
	})
)
