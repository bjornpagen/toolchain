import { Array as Arr, Option } from "effect"
import { type AnyNode, type Context, refusal } from "#oxlint/rule.ts"
import { enclosingFunctionOf, isCallTo, isNamed, keyOf, valueOf } from "#oxlint/syntax.ts"

/** Effect's handlers that catch a failure and return the effect that replaces it, each handed its failure. */
export const CATCHES: ReadonlyArray<string> = [
	"Effect.catch",
	"Effect.catchCause",
	"Effect.catchCauseFilter",
	"Effect.catchCauseIf",
	"Effect.catchDefect",
	"Effect.catchEager",
	"Effect.catchFilter",
	"Effect.catchIf",
	"Effect.catchReason",
	"Effect.catchReasons",
	"Effect.catchTag",
	"Effect.catchTags"
]

/** Effect's handlers that map a failure to the error that replaces it, which the handler returns. */
export const MAPPERS: ReadonlyArray<string> = ["Effect.mapError", "Effect.mapErrorEager"]

/** Effect's handlers that map a success and a failure alike, each by a field of their options: the failure's is this. */
export const BOTH_MAPPERS: ReadonlyArray<string> = ["Effect.mapBoth", "Effect.mapBothEager"]

/** The field of a mapping of both that maps the failure. */
export const ON_FAILURE = "onFailure"

/** Effect's constructors of a failure or a defect, the value they fail or die with in their arguments. */
export const FAILURES: ReadonlyArray<string> = [
	"Effect.die",
	"Effect.fail",
	"Effect.failCause",
	"Effect.failCauseSync",
	"Effect.failSync"
]

/** What a handler returns: an effect that replaces the failure, or the error that replaces it. */
type Kind = "catch" | "map"

/** The kind of the handler a function is where it is handed: an argument of a handler's call, or a field of its options. */
const handedAs = (context: Context, node: AnyNode): Option.Option<Kind> => {
	const parent = node.parent
	if (parent === null) {
		return Option.none()
	}
	if (parent.type === "CallExpression" && Arr.contains(parent.arguments, node)) {
		if (isNamed(context, parent.callee, CATCHES)) {
			return Option.some("catch")
		}
		return isNamed(context, parent.callee, MAPPERS) ? Option.some("map") : Option.none()
	}
	const options = parent.type === "Property" && parent.value === node ? parent.parent : null
	const call = options?.parent
	if (call?.type !== "CallExpression" || !Arr.contains(call.arguments, options)) {
		return Option.none()
	}
	if (isNamed(context, call.callee, ["Effect.catchTags", "Effect.catchReasons"])) {
		return Option.some("catch")
	}
	return isNamed(context, call.callee, BOTH_MAPPERS) && Option.contains(keyOf(parent), ON_FAILURE)
		? Option.some("map")
		: Option.none()
}

const isFunction = (node: AnyNode): boolean =>
	node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression"

/**
 * The kind of handler a function is: handed to a handler where it is written, or held by a `const` some read of which
 * is handed to one. None for any other function.
 */
const handlerKindOf = (context: Context, fn: AnyNode): Option.Option<Kind> => {
	if (!isFunction(fn)) {
		return Option.none()
	}
	const parent = fn.parent
	if (
		parent?.type === "VariableDeclarator" &&
		parent.init === fn &&
		parent.parent.type === "VariableDeclaration" &&
		parent.parent.kind === "const"
	) {
		return Arr.findFirst(context.sourceCode.getDeclaredVariables(parent), (variable) =>
			Arr.findFirst(variable.references, (reference) => handedAs(context, reference.identifier))
		)
	}
	return handedAs(context, fn)
}

type Variable = ReturnType<Context["sourceCode"]["getDeclaredVariables"]>[number]

const within = (inner: AnyNode, outer: AnyNode): boolean =>
	inner.range[0] >= outer.range[0] && inner.range[1] <= outer.range[1]

/** Every variable a scope and the scopes in it declare. */
const variablesUnder = (scope: Variable["scope"]): ReadonlyArray<Variable> => [
	...scope.variables,
	...Arr.flatMap(scope.childScopes, variablesUnder)
]

/**
 * Whether a value a handler fails with reads what it caught: a read, anywhere in the value, of one of the handler's own
 * parameters (a function inside it takes its own), or of a variable the handler declares whose initializer reads one,
 * followed through as many as hold it.
 */
const readsCaught = (context: Context, handler: AnyNode, value: AnyNode): boolean => {
	const scope = context.sourceCode.scopeManager.acquire(handler)
	if (scope === null) {
		return false
	}
	const declared = variablesUnder(scope)
	const caught = new Set(
		Arr.filter(scope.variables, (variable) =>
			Arr.some(variable.defs, (definition) => definition.type === "Parameter")
		)
	)
	const readIn = (node: AnyNode): boolean =>
		Arr.some([...caught], (variable) =>
			Arr.some(
				variable.references,
				(reference) => reference.isRead() && within(reference.identifier, node)
			)
		)
	for (let grew = true; grew;) {
		grew = false
		for (const variable of declared) {
			const initialized = Arr.findFirst(variable.defs, (definition) =>
				definition.node.type === "VariableDeclarator" && definition.node.init !== null
					? Option.some(definition.node.init)
					: Option.none()
			)
			if (!caught.has(variable) && Option.exists(initialized, readIn)) {
				caught.add(variable)
				grew = true
			}
		}
	}
	return readIn(value)
}

/** The handler a node is under: the nearest function around it that is one, with its kind. */
const handlerAround = (context: Context, node: AnyNode): Option.Option<readonly [AnyNode, Kind]> =>
	Option.flatMap(enclosingFunctionOf(node), (fn) =>
		Option.match(handlerKindOf(context, fn), {
			onNone: () => handlerAround(context, fn),
			onSome: (kind) => Option.some([fn, kind] as const)
		})
	)

/** The handler a function is, when the function itself is one. */
const asHandler = (context: Context, fn: AnyNode): Option.Option<readonly [AnyNode, Kind]> =>
	Option.map(handlerKindOf(context, fn), (kind) => [fn, kind] as const)

/** The function a returned value leaves: the function an arrow's expression body is, or a return statement's. */
const returnedFrom = (node: AnyNode): Option.Option<AnyNode> => {
	const parent = node.parent
	if (parent?.type === "ArrowFunctionExpression" && parent.body === node) {
		return Option.some(parent)
	}
	return parent?.type === "ReturnStatement" && parent.argument === node
		? enclosingFunctionOf(parent)
		: Option.none()
}

/**
 * An Effect error handler that fails or dies with a new value that does not read what it caught: a failure's or a
 * defect's constructor (FAILURES) or a yielded error under a handler, an error a catch returns, or the error a mapping
 * returns, where the value names no parameter of the handler, nor a variable of its own that reads one. The caught
 * failure is dropped and a verdict stands in its place, so a harness's own failure (a refused compile, an absent
 * index) is reported as the property's (a run no serial order explains). Reading the failure anywhere in the new value
 * passes: its pretty print, its message, a field holding it, the failure itself.
 */
export const noDroppedCause = refusal(
	"droppedCause",
	"This handler fails with a new value that drops the failure it caught, so a harness's own failure is reported as the property's verdict. Carry what it caught in the value it fails with (the cause, Cause.pretty(cause), the error itself), or let the failure through.",
	(context, refuse) => {
		const judge = (
			handler: Option.Option<readonly [AnyNode, Kind]>,
			kind: Kind,
			value: AnyNode
		) => {
			if (
				Option.exists(handler, ([fn, found]) => found === kind && !readsCaught(context, fn, value))
			) {
				refuse(value)
			}
		}
		const returned = (node: AnyNode) => {
			const from = Option.flatMap(returnedFrom(node), (fn) => asHandler(context, fn))
			judge(from, "map", node)
			if (valueOf(context, node).type === "NewExpression") {
				judge(from, "catch", node)
			}
		}
		return {
			CallExpression: (node) => {
				if (isCallTo(context, node, FAILURES)) {
					judge(handlerAround(context, node), "catch", node)
				}
			},
			YieldExpression: (node) => {
				if (node.delegate && node.argument?.type === "NewExpression") {
					judge(handlerAround(context, node), "catch", node.argument)
				}
			},
			ArrowFunctionExpression: (node) => {
				if (node.body.type !== "BlockStatement") {
					returned(node.body)
				}
			},
			ReturnStatement: (node) => {
				if (node.argument !== null) {
					returned(node.argument)
				}
			}
		}
	}
)
