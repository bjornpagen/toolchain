import { Array as Arr, Option, Schema } from "effect"
import { type AnyNode, type Context, configured } from "#oxlint/rule.ts"
import { isIdentifierIn, readsField } from "#oxlint/syntax.ts"

/** The project's accessors of a statement's SQL text: the functions that return it, and the fields that hold it. */
const Options = Schema.Struct({
	accessors: Schema.Array(Schema.String),
	fields: Schema.Array(Schema.String)
})

/** The operators that compare two values for equality. */
export const EQUALITY_OPERATORS: ReadonlyArray<string> = ["===", "!==", "==", "!="]

/**
 * A text's predicates of a part, each named as a method of the text (`text.includes(part)`) and as Effect's String
 * function of the part applied to the text (`Str.includes(part)(text)`).
 */
export const TEXT_PREDICATES: ReadonlyArray<string> = [
	"includes",
	"startsWith",
	"endsWith",
	"match"
]

/** A regular expression's predicates of a text, `pattern.test(text)`. */
export const PATTERN_PREDICATES: ReadonlyArray<string> = ["test", "exec"]

/** The pipe that applies a data-last predicate: Effect's `pipe` function, and any value's `pipe` method. */
export const PIPES: ReadonlyArray<string> = ["pipe"]

/** A node with TypeScript's annotations, parentheses and optional chaining looked through. */
const bare = (node: AnyNode): AnyNode =>
	node.type === "TSAsExpression" ||
	node.type === "TSSatisfiesExpression" ||
	node.type === "TSNonNullExpression" ||
	node.type === "ChainExpression" ||
	node.type === "ParenthesizedExpression"
		? bare(node.expression)
		: node

type Scope = ReturnType<Context["sourceCode"]["getScope"]>
type Variable = Scope["variables"][number]

const variableIn = (scope: Scope | null, name: string): Option.Option<Variable> =>
	scope === null
		? Option.none()
		: Option.orElse(Option.fromUndefinedOr(scope.set.get(name)), () =>
				variableIn(scope.upper, name)
			)

/** The name a call's callee is called by: its identifier, or the property of a member it reads. */
const calledName = (callee: AnyNode): Option.Option<string> => {
	const plain = bare(callee)
	if (plain.type === "Identifier") {
		return Option.some(plain.name)
	}
	return plain.type === "MemberExpression" &&
		!plain.computed &&
		plain.property.type === "Identifier"
		? Option.some(plain.property.name)
		: Option.none()
}

const isMethodCall = (node: AnyNode, names: ReadonlyArray<string>): boolean =>
	node.type === "CallExpression" &&
	node.callee.type === "MemberExpression" &&
	!node.callee.computed &&
	isIdentifierIn(node.callee.property, names)

/**
 * A statement's SQL text, as the project's options name it: a call of an accessor, by its name or as a member's
 * (`sentSql(statement)`, `support.sentSql(statement)`), a field that holds it (`statement.sql`), a `const` that holds
 * one, and a binding destructured from such a field (`const { sql } = statement`, `({ sql }) => ...`).
 */
const isSqlText = (context: Context, options: typeof Options.Type, node: AnyNode): boolean => {
	const plain = bare(node)
	if (plain.type === "CallExpression") {
		return Option.exists(calledName(plain.callee), (name) => Arr.contains(options.accessors, name))
	}
	if (plain.type !== "Identifier") {
		return readsField(plain, options.fields)
	}
	return Option.exists(
		Option.flatMap(variableIn(context.sourceCode.getScope(plain), plain.name), (variable) =>
			Arr.head(variable.defs)
		),
		(definition) => {
			const bound = definition.name.parent
			if (
				bound.type === "Property" &&
				bound.parent.type === "ObjectPattern" &&
				bound.value === definition.name
			) {
				return (
					!bound.computed &&
					bound.key.type === "Identifier" &&
					Arr.contains(options.fields, bound.key.name)
				)
			}
			const declarator = definition.node
			return (
				declarator.type === "VariableDeclarator" &&
				declarator.id === definition.name &&
				declarator.parent.type === "VariableDeclaration" &&
				declarator.parent.kind === "const" &&
				declarator.init !== null &&
				isSqlText(context, options, declarator.init)
			)
		}
	)
}

const MESSAGE =
	"Do not pick a statement by its SQL text: any statement issued beside it, or a change to how it renders, moves the pick. Select it by the structured fact that names it (its kind, its step, its table), stated by the code that issued it."

/**
 * A selection of a statement by its SQL text in a test, which the project's accessors (`accessors`, `fields`) name: an
 * equality (EQUALITY_OPERATORS) with SQL text on a side, a switch on it, a text predicate (TEXT_PREDICATES) of SQL text
 * or searching for it, as a method of the text, or as Effect's String function applied to the text or piped from it
 * (PIPES), and a pattern's predicate (PATTERN_PREDICATES) of it. A finder's or a filter's predicate built from these is
 * reported where it compares. Running the SQL, a text handed to a query, compares nothing and passes, as does a field of
 * the text (its length).
 */
export const testNoSqlTextSelection = configured(Options, (context, options) => {
	const sql = (node: AnyNode | undefined): boolean =>
		node !== undefined && node.type !== "SpreadElement" && isSqlText(context, options, node)
	const appliedTo = (predicate: AnyNode): Option.Option<AnyNode> => {
		const parent = predicate.parent
		if (parent?.type !== "CallExpression") {
			return Option.none()
		}
		if (parent.callee === predicate) {
			return Arr.head(parent.arguments)
		}
		const piped =
			Option.exists(calledName(parent.callee), (name) => Arr.contains(PIPES, name)) &&
			Option.contains(Arr.last(parent.arguments), predicate)
		if (!piped) {
			return Option.none()
		}
		return parent.callee.type === "MemberExpression"
			? Option.some(parent.callee.object)
			: Arr.head(parent.arguments)
	}
	return {
		BinaryExpression: (node) => {
			if (Arr.contains(EQUALITY_OPERATORS, node.operator) && (sql(node.left) || sql(node.right))) {
				context.report({ node, message: MESSAGE })
			}
		},
		SwitchStatement: (node) => {
			if (sql(node.discriminant)) {
				context.report({ node, message: MESSAGE })
			}
		},
		CallExpression: (node) => {
			const [first] = node.arguments
			const textPredicate = Option.exists(calledName(node.callee), (name) =>
				Arr.contains(TEXT_PREDICATES, name)
			)
			const selects =
				(textPredicate &&
					(sql(first) ||
						(node.callee.type === "MemberExpression" && sql(node.callee.object)) ||
						Option.exists(appliedTo(node), sql))) ||
				(isMethodCall(node, PATTERN_PREDICATES) && sql(first))
			if (selects) {
				context.report({ node, message: MESSAGE })
			}
		}
	}
})
