import { Array as Arr, Option, Result, Schema, String as Str } from "effect"
import { withoutLead } from "#oxlint/comments.ts"
import {
	type AnyNode,
	type Comment,
	type Context,
	configured,
	isFileAt,
	type NodeOf
} from "#oxlint/rule.ts"
import { ancestorsOf } from "#oxlint/syntax.ts"

/** A parameter's property a proven function calls: a callback, which its callers pass there. */
const Invoked = Schema.Struct({
	parameter: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	property: Schema.String
})

type Invoked = typeof Invoked.Type

/**
 * A marked function of another module that a marked function may call: its exported name, whether it returns only
 * function literals, so that calling what it returns calls a proven body too (`values` otherwise), and the callbacks it
 * calls, which every call of it passes as function literals this rule proves.
 */
const Proven = Schema.Struct({
	name: Schema.String,
	returns: Schema.Literals(["values", "functions"]),
	invokes: Schema.Array(Invoked)
})

type Proven = typeof Proven.Type

/** What a proven function's proof says of it, a marked function of this module's or a listed one's alike. */
type FunctionProof = Readonly<{ returns: Proven["returns"]; invokes: ReadonlyArray<Invoked> }>

/**
 * A module whose proven functions and constants other modules read: its file from the repository root, the specifiers
 * other files import it by, its proven functions, and its proven constants (module-level consts whose value is a
 * primitive, a frozen literal or a proven call's result), each by the name the module exports it as. The module's own
 * file checks every claim listed for it, so the list proves nothing its module does not.
 */
const Module = Schema.Struct({
	file: Schema.String,
	specifiers: Schema.Array(Schema.String),
	functions: Schema.Array(Proven),
	constants: Schema.Array(Schema.String)
})

type Module = typeof Module.Type

/** The modules other modules read proven functions and constants of. */
const Options = Schema.Struct({
	modules: Schema.Array(Module)
})

/**
 * The files the options list modules at, each a path from the repository's root. The rule checks a listing in the file
 * at its path alone, so a listing at no file proves its claims to every file importing it and is checked nowhere: the
 * workspace gate holds each to a file the repository holds (workspace/dead-paths.ts), since a lint rule reads no files.
 */
export const listedFilesOf = (options: typeof Options.Type): ReadonlyArray<string> =>
	Arr.map(options.modules, (module) => module.file)

/** The leads that mark a function as having no side effects, as bundlers read them. */
export const MARKS: ReadonlyArray<string> = ["@__NO_SIDE_EFFECTS__", "#__NO_SIDE_EFFECTS__"]

/** Math's functions, every one but `random`, which draws from state it changes. */
export const MATH_FUNCTIONS: ReadonlyArray<string> = [
	"abs",
	"acos",
	"acosh",
	"asin",
	"asinh",
	"atan",
	"atan2",
	"atanh",
	"cbrt",
	"ceil",
	"clz32",
	"cos",
	"cosh",
	"exp",
	"expm1",
	"floor",
	"fround",
	"hypot",
	"imul",
	"log",
	"log10",
	"log1p",
	"log2",
	"max",
	"min",
	"pow",
	"round",
	"sign",
	"sin",
	"sinh",
	"sqrt",
	"tan",
	"tanh",
	"trunc"
]

/**
 * What a call of the language's own proves: it computes a primitive from its arguments and calls none of them
 * (`primitive`), or it freezes its argument, which it changes, so it is proven only on a literal the call itself builds
 * (`freezeLiteral`).
 */
type BuiltinRule = "primitive" | "freezeLiteral"

/** The calls of the language's own objects a proven function may make, by object and property, each with its rule. */
export const BUILTIN_CALLS: ReadonlyMap<string, ReadonlyMap<string, BuiltinRule>> = new Map([
	[
		"Object",
		new Map<string, BuiltinRule>([
			["freeze", "freezeLiteral"],
			["is", "primitive"]
		])
	],
	[
		"Number",
		new Map<string, BuiltinRule>(
			Arr.map(
				["isFinite", "isInteger", "isNaN", "isSafeInteger"],
				(name) => [name, "primitive"] as const
			)
		)
	],
	["Array", new Map<string, BuiltinRule>([["isArray", "primitive"]])],
	[
		"Math",
		new Map<string, BuiltinRule>(Arr.map(MATH_FUNCTIONS, (name) => [name, "primitive"] as const))
	]
])

/** The language's conversions a proven function may call by name: each answers a primitive of its argument. */
export const CALLABLE_GLOBALS: ReadonlyArray<string> = ["BigInt", "Number", "String"]

/**
 * The globals a proven function may read: the language's constants, the objects of its proven calls and its
 * conversions.
 */
export const PURE_GLOBALS: ReadonlyArray<string> = [
	"undefined",
	"NaN",
	"Infinity",
	...BUILTIN_CALLS.keys(),
	...CALLABLE_GLOBALS
]

/** The syntax a proven function never holds, by node type, each with what it does that no proof covers. */
export const FORBIDDEN: ReadonlyMap<string, string> = new Map([
	["ThisExpression", "reads `this`, which its caller binds"],
	["Super", "reads `super`, which its class binds"],
	["AwaitExpression", "awaits, which runs whatever the awaited value schedules"],
	["YieldExpression", "yields, which hands control to its caller's code"],
	["ThrowStatement", "throws, which its caller observes and a dropped call does not"],
	["TaggedTemplateExpression", "calls a template tag"],
	["ImportExpression", "imports a module, which runs it"],
	["NewExpression", "constructs with `new`, which runs a constructor"],
	["ClassDeclaration", "declares a class, whose static blocks and fields run code"],
	["ClassExpression", "declares a class, whose static blocks and fields run code"],
	["MetaProperty", "reads `import.meta` or `new.target`"],
	["DebuggerStatement", "holds a debugger statement"],
	["WithStatement", "holds a with statement"]
])

/** What a forbidden node does: its type's (FORBIDDEN), an asynchronous iteration's, or a disposable binding's. */
const forbiddenOf = (node: AnyNode): Option.Option<string> => {
	if (node.type === "ForOfStatement" && node.await) {
		return Option.some(
			"iterates with `for await`, which runs whatever its iterator's promises schedule"
		)
	}
	if (
		node.type === "VariableDeclaration" &&
		(node.kind === "using" || node.kind === "await using")
	) {
		return Option.some("declares a disposable binding, whose disposal runs the value's own code")
	}
	return Option.fromUndefinedOr(FORBIDDEN.get(node.type))
}

/**
 * The keys under which a node holds types alone, which run nothing: an annotation, type arguments and parameters, a
 * return type, and a class's implemented interfaces and its superclass's type arguments.
 */
const TYPE_KEYS: ReadonlyArray<string> = [
	"typeAnnotation",
	"typeArguments",
	"typeParameters",
	"returnType",
	"implements",
	"superTypeArguments"
]

/** The declarations that declare types alone, every child of which is a type: they run nothing. */
const TYPE_DECLARATIONS: ReadonlyArray<string> = [
	"TSTypeAliasDeclaration",
	"TSInterfaceDeclaration",
	"TSDeclareFunction",
	"TSEmptyBodyFunctionExpression"
]

/**
 * A function's syntax as the parser types it: a declaration or expression, its type one with the bodiless declarations
 * TypeScript adds.
 */
type FunctionSyntax = Extract<
	AnyNode,
	{
		type:
			| "FunctionDeclaration"
			| "FunctionExpression"
			| "TSDeclareFunction"
			| "TSEmptyBodyFunctionExpression"
	}
>

/** A function this rule proves: an arrow, or a function declaration or expression with a body. */
type FunctionNode =
	| NodeOf<"ArrowFunctionExpression">
	| (FunctionSyntax &
			Readonly<{
				type: "FunctionDeclaration" | "FunctionExpression"
				body: NonNullable<FunctionSyntax["body"]>
			}>)

type Scope = ReturnType<Context["sourceCode"]["getScope"]>

type Variable = Scope["variables"][number]

const isFunction = (node: AnyNode): node is FunctionNode =>
	node.type === "ArrowFunctionExpression" ||
	((node.type === "FunctionExpression" || node.type === "FunctionDeclaration") &&
		node.body !== null)

/** A value as an AST node: an object carrying its type. */
const isNode = (value: unknown): value is AnyNode =>
	typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"

/** Whether `parent` holds `child` as a type: under one of TYPE_KEYS, or as a part of a type's declaration. */
const isTypeEdge = (parent: AnyNode, child: AnyNode): boolean =>
	Arr.contains(TYPE_DECLARATIONS, parent.type) ||
	Arr.some(TYPE_KEYS, (key) => {
		const value: unknown = Reflect.get(parent, key)
		return value === child || (Arr.isArray(value) && Arr.contains(value, child))
	})

/** The nodes `node` holds that run, in source order: every child but the types it holds. */
const childrenOf = (context: Context, node: AnyNode): ReadonlyArray<AnyNode> => {
	const keys: ReadonlyArray<string> = context.sourceCode.visitorKeys[node.type] ?? []
	const children: Array<AnyNode> = []
	for (const key of keys) {
		const value: unknown = Arr.contains(TYPE_KEYS, key) ? undefined : Reflect.get(node, key)
		for (const child of Arr.isArray(value) ? value : [value]) {
			if (isNode(child)) {
				children.push(child)
			}
		}
	}
	return children
}

/**
 * Every node under `root` that runs, nested functions' included, stopping at a node `stop` takes: a type's
 * declaration never runs, and whatever else the caller stops at.
 */
const nodesUnder = (
	context: Context,
	root: AnyNode,
	stop: (node: AnyNode) => boolean
): ReadonlyArray<AnyNode> => {
	const found: Array<AnyNode> = []
	const pending: Array<AnyNode> = [...childrenOf(context, root)]
	for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
		if (!Arr.contains(TYPE_DECLARATIONS, next.type) && !stop(next)) {
			found.push(next)
			for (const child of childrenOf(context, next)) {
				pending.push(child)
			}
		}
	}
	return found
}

/** Whether an identifier stands in a type within `root`: some edge between it and `root` holds a type. */
const isTypePosition = (identifier: AnyNode, root: AnyNode): boolean => {
	for (let node = identifier; node !== root; node = node.parent) {
		if (node.parent === null) {
			return false
		}
		if (isTypeEdge(node.parent, node)) {
			return true
		}
	}
	return false
}

/** Whether `scope` lies within the function `root`: the function's own scope, its name's, or one nested in it. */
const isWithin = (scope: Scope, root: FunctionNode): boolean => {
	for (let current: Scope | null = scope; current !== null; current = current.upper) {
		if (current.block === root) {
			return true
		}
	}
	return false
}

/** A global the environment declares, which no file of the program does: the language's and the runtime's own. */
const isGlobal = (variable: Variable): boolean =>
	variable.scope.type === "global" && !Arr.isArrayNonEmpty(variable.defs)

/** A binding's writes past its declaration: a function declaration, a parameter or a const's name assigned again. */
const writesOf = (variable: Variable): ReadonlyArray<Variable["references"][number]> =>
	Arr.filter(variable.references, (reference) => reference.isWrite() && !reference.init)

/** Whether a binding is ever assigned past its declaration. */
const isReassigned = (variable: Variable): boolean =>
	Arr.isReadonlyArrayNonEmpty(writesOf(variable))

/** The variable an identifier names where it stands: the nearest scope's of its name; none for a global. */
const resolve = (context: Context, identifier: NodeOf<"Identifier">): Option.Option<Variable> => {
	for (
		let scope: Scope | null = context.sourceCode.getScope(identifier);
		scope !== null;
		scope = scope.upper
	) {
		const found = scope.set.get(identifier.name)
		if (found !== undefined) {
			return isGlobal(found) ? Option.none() : Option.some(found)
		}
	}
	return Option.none()
}

/** The one function a declaration declares: a function declaration, or a const declaration of one binding to one. */
const declaredFunction = (node: AnyNode | null): Option.Option<FunctionNode> => {
	if (node === null) {
		return Option.none()
	}
	if (node.type === "FunctionDeclaration") {
		return isFunction(node) ? Option.some(node) : Option.none()
	}
	if (
		node.type !== "VariableDeclaration" ||
		node.kind !== "const" ||
		node.declarations.length !== 1
	) {
		return Option.none()
	}
	const init = node.declarations[0]?.init
	return init !== null && init !== undefined && isFunction(init) ? Option.some(init) : Option.none()
}

/**
 * The function a mark marks: the first token after the comment opens it, or opens the declaration of it, an
 * exported one included. None for a mark on anything else.
 */
const markedFunctionAt = (context: Context, comment: Comment): Option.Option<FunctionNode> => {
	const next = context.sourceCode.getTokenAfter(comment)
	const node = next === null ? null : context.sourceCode.getNodeByRangeIndex(next.start)
	if (next === null || node === null) {
		return Option.none()
	}
	const starting = Arr.takeWhile([node, ...ancestorsOf(node)], (each) => each.start === next.start)
	return Arr.findFirst(starting, (each): Option.Option<FunctionNode> => {
		const declared =
			each.type === "ExportNamedDeclaration" || each.type === "ExportDefaultDeclaration"
				? each.declaration
				: each
		return declared !== null && isFunction(declared)
			? Option.some(declared)
			: declaredFunction(declared)
	})
}

/** A marked function's binding: a function declaration's own, or the const declarator it initializes. */
const declaredBindingOf = (context: Context, node: FunctionNode): Option.Option<Variable> => {
	const named = node.type === "FunctionDeclaration" ? node : node.parent
	const id =
		named.type === "FunctionDeclaration" ||
		(named.type === "VariableDeclarator" &&
			named.parent.type === "VariableDeclaration" &&
			named.parent.kind === "const")
			? named.id
			: null
	return id?.type === "Identifier"
		? Arr.findFirst(context.sourceCode.getDeclaredVariables(named), (variable) =>
				Arr.some(variable.identifiers, (identifier) => identifier === id)
			)
		: Option.none()
}

/** An expression its type assertions and parentheses wrap, unwrapped: `x as T`, `<T>x`, `x!`, `f<T>` hold x's value. */
const unwrapped = (node: AnyNode): AnyNode =>
	node.type === "TSAsExpression" ||
	node.type === "TSSatisfiesExpression" ||
	node.type === "TSNonNullExpression" ||
	node.type === "TSTypeAssertion" ||
	node.type === "TSInstantiationExpression" ||
	node.type === "ParenthesizedExpression"
		? unwrapped(node.expression)
		: node

/** The outermost expression that wraps `node` in type assertions and parentheses alone, whose value is node's. */
const wrapperOf = (node: AnyNode): AnyNode =>
	node.parent !== null && unwrapped(node.parent) === unwrapped(node) ? wrapperOf(node.parent) : node

/** Whether a returned value is a function literal, through its type assertions. */
const isReturnedFunction = (node: AnyNode): boolean => isFunction(unwrapped(node))

/** The unlabeled breaks a switch's cases hold, outside its nested loops, switches and functions. */
const breaksOut = (context: Context, node: NodeOf<"SwitchStatement">): boolean =>
	Arr.some(
		nodesUnder(
			context,
			node,
			(each) =>
				isFunction(each) ||
				each.type === "SwitchStatement" ||
				each.type === "ForStatement" ||
				each.type === "ForInStatement" ||
				each.type === "ForOfStatement" ||
				each.type === "WhileStatement" ||
				each.type === "DoWhileStatement"
		),
		(each) => each.type === "BreakStatement" && each.label === null
	)

/**
 * Whether a statement returns on every path through it: a return; a block whose last statement does; an `if` both of
 * whose branches do; a switch with a default case whose every case, but those falling through, ends in one, and no
 * break out of it. Any other statement may complete.
 */
const alwaysReturns = (context: Context, statement: AnyNode): boolean => {
	if (statement.type === "ReturnStatement") {
		return true
	}
	if (statement.type === "BlockStatement") {
		return Option.exists(Arr.last(statement.body), (last) => alwaysReturns(context, last))
	}
	if (statement.type === "IfStatement") {
		return (
			statement.alternate !== null &&
			alwaysReturns(context, statement.consequent) &&
			alwaysReturns(context, statement.alternate)
		)
	}
	return (
		statement.type === "SwitchStatement" &&
		Arr.some(statement.cases, (each) => each.test === null) &&
		Option.exists(Arr.last(statement.cases), (last) => Arr.isArrayNonEmpty(last.consequent)) &&
		Arr.every(
			statement.cases,
			(each) =>
				!Arr.isArrayNonEmpty(each.consequent) ||
				Option.exists(Arr.last(each.consequent), (last) => alwaysReturns(context, last))
		) &&
		!breaksOut(context, statement)
	)
}

/**
 * Whether every value a function returns is a function literal, so calling what it returns calls a proven body: its
 * expression body is one, or its block returns on every path and every return of it returns one.
 */
const returnsFunctions = (context: Context, node: FunctionNode): boolean => {
	const body = node.body
	if (body.type !== "BlockStatement") {
		return isReturnedFunction(body)
	}
	return (
		alwaysReturns(context, body) &&
		Arr.every(
			nodesUnder(context, body, isFunction),
			(each) =>
				each.type !== "ReturnStatement" ||
				(each.argument !== null && isReturnedFunction(each.argument))
		)
	)
}

/** The members a pattern assigns: each property or element target, at any depth, of an assignment's left side. */
const memberTargets = (context: Context, target: AnyNode): ReadonlyArray<AnyNode> => {
	const pattern = unwrapped(target)
	if (pattern.type === "MemberExpression") {
		return [pattern]
	}
	if (pattern.type === "ArrayPattern" || pattern.type === "ObjectPattern") {
		return Arr.flatMap(childrenOf(context, pattern), (part) =>
			memberTargets(context, part.type === "Property" ? part.value : part)
		)
	}
	if (pattern.type === "AssignmentPattern") {
		return memberTargets(context, pattern.left)
	}
	return pattern.type === "RestElement" ? memberTargets(context, pattern.argument) : []
}

/** A property's name as written: an identifier or a string, never a computed key. */
const propertyNameOf = (property: NodeOf<"Property">): Option.Option<string> => {
	if (property.computed) {
		return Option.none()
	}
	if (property.key.type === "Identifier") {
		return Option.some(property.key.name)
	}
	return property.key.type === "Literal" && typeof property.key.value === "string"
		? Option.some(property.key.value)
		: Option.none()
}

/** A name a module exports or imports, as written: an identifier or a string. */
const exportNameOf = (name: NodeOf<"ExportSpecifier">["exported"]): string =>
	name.type === "Literal" ? name.value : name.name

/** Why a call site's argument holds no callback this rule can read at its property. */
type CallbackLookupError =
	| "notObjectLiteral"
	| "dynamicOrSpread"
	| "missing"
	| "duplicate"
	| "notInitProperty"

const CALLBACK_LOOKUP_ERRORS: { readonly [E in CallbackLookupError]: string } = {
	notObjectLiteral: "as no object literal this rule can read",
	dynamicOrSpread: "in an object literal with a spread or a computed key, which may replace it",
	missing: "in an object literal that holds no such property",
	duplicate: "in an object literal that holds the property more than once",
	notInitProperty: "as a getter, a setter or a method, which is no value the callee calls"
}

/** What a call site's argument holds where its callee calls a callback: the object literal's one property there. */
const callbackAt = (
	argument: AnyNode | undefined,
	property: string
): Result.Result<AnyNode, CallbackLookupError> => {
	const value = argument === undefined ? argument : unwrapped(argument)
	if (value?.type !== "ObjectExpression") {
		return Result.fail("notObjectLiteral")
	}
	const matches: Array<NodeOf<"Property">> = []
	for (const entry of value.properties) {
		if (entry.type === "SpreadElement" || entry.computed) {
			return Result.fail("dynamicOrSpread")
		}
		if (Option.contains(propertyNameOf(entry), property)) {
			matches.push(entry)
		}
	}
	const [only, ...rest] = matches
	if (only === undefined) {
		return Result.fail("missing")
	}
	if (Arr.isArrayNonEmpty(rest)) {
		return Result.fail("duplicate")
	}
	return only.kind === "init" && !only.method
		? Result.succeed(unwrapped(only.value))
		: Result.fail("notInitProperty")
}

/** What an import binding names: a module's export by its name (`default` for a default import), or its namespace. */
type Imported =
	| Readonly<{ kind: "named"; specifier: string; name: string }>
	| Readonly<{ kind: "namespace"; specifier: string }>

const importOf = (variable: Variable): Option.Option<Imported> =>
	Arr.findFirst(variable.defs, (def): Option.Option<Imported> => {
		if (def.type !== "ImportBinding" || def.parent?.type !== "ImportDeclaration") {
			return Option.none()
		}
		const specifier = def.parent.source.value
		if (def.node.type === "ImportSpecifier") {
			return Option.some({ kind: "named", specifier, name: exportNameOf(def.node.imported) })
		}
		if (def.node.type === "ImportDefaultSpecifier") {
			return Option.some({ kind: "named", specifier, name: "default" })
		}
		return def.node.type === "ImportNamespaceSpecifier"
			? Option.some({ kind: "namespace", specifier })
			: Option.none()
	})

/** What the options prove of the modules a specifier imports: their functions and constants, by exported name. */
type Listing = Readonly<{
	functions: ReadonlyMap<string, FunctionProof>
	constants: ReadonlySet<string>
}>

/** A namespace import's member as a read names it: the member expression, its name, and the listing of its module. */
type NamespaceMember = Readonly<{ member: AnyNode; name: string; listing: Listing }>

/** The options' modules by each specifier that imports them, read once. */
const listingsOf = (modules: ReadonlyArray<Module>): ReadonlyMap<string, Listing> =>
	new Map(
		Arr.map(Arr.dedupe(Arr.flatMap(modules, (module) => module.specifiers)), (specifier) => {
			const listed = Arr.filter(modules, (module) => Arr.contains(module.specifiers, specifier))
			return [
				specifier,
				{
					functions: new Map(
						Arr.flatMap(listed, (module) =>
							Arr.map(module.functions, (proven) => [proven.name, proven] as const)
						)
					),
					constants: new Set(Arr.flatMap(listed, (module) => module.constants))
				}
			] as const
		})
	)

/** What a module exports under a name: one of its bindings, or a value its default export writes in place. */
type ExportTarget =
	| Readonly<{ kind: "binding"; variable: Variable }>
	| Readonly<{ kind: "value"; node: AnyNode }>

/** The scope a module's own declarations and imports live in: its module scope, below the global one. */
const moduleScopeOf = (context: Context, program: NodeOf<"Program">): Scope => {
	const global = context.sourceCode.getScope(program)
	return Option.getOrElse(
		Arr.findFirst(global.childScopes, (scope) => scope.type === "module"),
		() => global
	)
}

/** The name a function or class declaration binds in its module: none for an anonymous one, or another node. */
const ownNameOf = (node: AnyNode): Option.Option<string> =>
	(node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id !== null
		? Option.some(node.id.name)
		: Option.none()

/** The names a module exports, each with what it exports there: its own declarations, specifiers and default. */
const exportsOf = (
	context: Context,
	program: NodeOf<"Program">
): ReadonlyMap<string, ExportTarget> => {
	const scope = moduleScopeOf(context, program)
	const local = (name: string): ReadonlyArray<ExportTarget> =>
		Option.match(Option.fromUndefinedOr(scope.set.get(name)), {
			onNone: () => [],
			onSome: (variable) => [{ kind: "binding", variable }]
		})
	/** The bindings a declaration exports: a const's or a variable's names, a function's or a class's own name. */
	const declared = (declaration: AnyNode): ReadonlyArray<readonly [string, ExportTarget]> => {
		if (declaration.type === "VariableDeclaration") {
			return Arr.map(
				context.sourceCode.getDeclaredVariables(declaration),
				(variable) => [variable.name, { kind: "binding", variable }] as const
			)
		}
		return Option.match(ownNameOf(declaration), {
			onNone: () => [],
			onSome: (name) => Arr.map(local(name), (target) => [name, target] as const)
		})
	}
	return new Map(
		Arr.flatMap(program.body, (statement): ReadonlyArray<readonly [string, ExportTarget]> => {
			if (statement.type === "ExportNamedDeclaration") {
				if (statement.declaration !== null) {
					return declared(statement.declaration)
				}
				return statement.source === null
					? Arr.flatMap(statement.specifiers, (specifier) =>
							Arr.map(
								local(exportNameOf(specifier.local)),
								(target) => [exportNameOf(specifier.exported), target] as const
							)
						)
					: []
			}
			if (statement.type !== "ExportDefaultDeclaration") {
				return []
			}
			const { declaration } = statement
			return Option.match(
				declaration.type === "Identifier" ? Option.some(declaration.name) : ownNameOf(declaration),
				{
					onNone: () => [["default", { kind: "value", node: declaration }] as const],
					onSome: (name) => Arr.map(local(name), (target) => ["default", target] as const)
				}
			)
		})
	)
}

/** What a call of the language's own is proven by: a conversion by name, or a global's method. */
const builtinOf = (
	context: Context,
	call: NodeOf<"CallExpression">
): Option.Option<Readonly<{ name: string; rule: Option.Option<BuiltinRule> }>> => {
	const callee = unwrapped(call.callee)
	if (callee.type === "Identifier") {
		return Option.isNone(resolve(context, callee))
			? Option.some({
					name: callee.name,
					rule: Arr.contains(CALLABLE_GLOBALS, callee.name)
						? Option.some("primitive")
						: Option.none()
				})
			: Option.none()
	}
	if (
		callee.type !== "MemberExpression" ||
		callee.computed ||
		callee.property.type !== "Identifier"
	) {
		return Option.none()
	}
	const object = unwrapped(callee.object)
	const property = callee.property.name
	return object.type === "Identifier" && Option.isNone(resolve(context, object))
		? Option.some({
				name: `${object.name}.${property}`,
				rule: Option.flatMap(Option.fromUndefinedOr(BUILTIN_CALLS.get(object.name)), (rules) =>
					Option.fromUndefinedOr(rules.get(property))
				)
			})
		: Option.none()
}

/** Whether a call is one of the language's own that BUILTIN_CALLS proves by `rule`. */
const isBuiltinBy = (
	context: Context,
	call: NodeOf<"CallExpression">,
	rule: BuiltinRule
): boolean => Option.exists(builtinOf(context, call), (each) => Option.contains(each.rule, rule))

/** The literal a call of `Object.freeze` builds and freezes: none for another call, or a value it does not build. */
const frozenLiteralOf = (
	context: Context,
	call: NodeOf<"CallExpression">
): Option.Option<AnyNode> =>
	isBuiltinBy(context, call, "freezeLiteral")
		? Option.fromUndefinedOr(call.arguments[0]).pipe(
				Option.map(unwrapped),
				Option.filter(
					(literal) => literal.type === "ObjectExpression" || literal.type === "ArrayExpression"
				)
			)
		: Option.none()

/**
 * An expression whose value is a primitive by its syntax alone: a literal (not null, not a regular expression),
 * a template literal, a unary operation other than `void` and `delete`, any binary operation, an increment, or a
 * call of the language's own that computes a primitive. Its `toString` is the primitive's own, which calls no
 * code of a value.
 */
const isPrimitiveExpression = (context: Context, node: AnyNode): boolean => {
	const value = unwrapped(node)
	if (value.type === "Literal") {
		return value.value !== null && typeof value.value !== "object"
	}
	if (value.type === "UnaryExpression") {
		return value.operator !== "void" && value.operator !== "delete"
	}
	return (
		value.type === "TemplateLiteral" ||
		value.type === "BinaryExpression" ||
		value.type === "UpdateExpression" ||
		(value.type === "CallExpression" && isBuiltinBy(context, value, "primitive"))
	)
}

/** Whether a call is `x.toString()` or `x.toString(radix)` on a primitive by its syntax. */
const isPrimitiveToString = (context: Context, call: NodeOf<"CallExpression">): boolean => {
	const callee = unwrapped(call.callee)
	return (
		callee.type === "MemberExpression" &&
		!callee.computed &&
		callee.property.type === "Identifier" &&
		callee.property.name === "toString" &&
		call.arguments.length <= 1 &&
		isPrimitiveExpression(context, callee.object) &&
		Arr.every(call.arguments, (argument) => isPrimitiveExpression(context, argument))
	)
}

/**
 * Whether a value holds data alone wherever a read reaches, by its syntax: an object literal's every entry is a
 * plain property or a method under a name as written, no getter, setter, computed key or spread; an array
 * literal holds no spread; and every literal it holds, frozen or not, holds data alone too. Any other value
 * is what its module computed once, at its load.
 */
const holdsDataAlone = (context: Context, node: AnyNode): boolean => {
	const value = unwrapped(node)
	if (value.type === "ObjectExpression") {
		return Arr.every(
			value.properties,
			(entry) =>
				entry.type === "Property" &&
				!entry.computed &&
				entry.kind === "init" &&
				holdsDataAlone(context, entry.value)
		)
	}
	if (value.type === "ArrayExpression") {
		return Arr.every(
			value.elements,
			(element) =>
				element === null || (element.type !== "SpreadElement" && holdsDataAlone(context, element))
		)
	}
	return (
		value.type !== "CallExpression" ||
		frozenLiteralOf(context, value).pipe(
			Option.toArray,
			Arr.every((literal) => holdsDataAlone(context, literal))
		)
	)
}

/**
 * What a call's callee is, as the rule proves it: a function literal called in place or `super` (literal); a global by
 * name or a global's method, with the rule BUILTIN_CALLS or CALLABLE_GLOBALS give it (builtin); a binding of the
 * function proven (local); a binding outside it, or a listed function of a namespace import, with its proof and
 * whether it reads as a proven constant (outer); what a call returns, with whether that call's callee returns function
 * literals alone (returned); `toString` on a primitive (primitiveToString); the function's own parameter's property, a
 * callback (parameterCallback); or a method of any other value (method).
 */
type CallKind =
	| Readonly<{ kind: "literal" }>
	| Readonly<{ kind: "builtin"; name: string; rule: Option.Option<BuiltinRule> }>
	| Readonly<{ kind: "local"; name: string; variable: Variable }>
	| Readonly<{
			kind: "outer"
			name: string
			proof: Option.Option<FunctionProof>
			constant: boolean
	  }>
	| Readonly<{ kind: "returned"; factory: boolean }>
	| Readonly<{ kind: "primitiveToString" }>
	| Readonly<{ kind: "parameterCallback"; invoked: Invoked }>
	| Readonly<{ kind: "method" }>

/**
 * Every function marked `@__NO_SIDE_EFFECTS__` is syntactically pure, so a bundler that drops a call whose value is
 * unused drops nothing the call does. Over the function's whole body, nested functions included:
 *
 * - it reads only its own parameters and locals (its own name among them), the marked functions of its module, the
 *   proven functions the options list of other modules, the proven constants (a module-level const whose value is a
 *   primitive literal, a template literal, a frozen literal that holds data alone at any depth, with no getter, setter,
 *   computed key or spread, or a proven function's result, or one the options list of another module), and the
 *   language's constants, the objects of its proven calls and its conversions (PURE_GLOBALS);
 * - it assigns only its own locals: no property (through any type assertion), no outer variable, no `delete`;
 * - it calls only a function literal it declares (a const or a function declaration never assigned again), a marked or
 *   listed proven function (never a proven constant), what one that returns function literals alone on every path
 *   returns, a proven call of the language's own (BUILTIN_CALLS: Math's functions, Object.freeze on a literal alone), a
 *   conversion (CALLABLE_GLOBALS), `toString` on a primitive by its syntax, or, for a marked function, a property of
 *   its own parameter never assigned again, a callback;
 * - it holds no `this`, `super`, `await`, `for await`, `using`, `yield`, `throw`, `new`, class, tagged template or
 *   dynamic import (FORBIDDEN).
 *
 * A marked function that calls a callback is proven only with its callers: every use of it, in any file, is a call (in
 * any type assertion) that passes there an object literal whose one plain property of that name, beside no spread and
 * no computed key, is a function literal this rule proves too, calling no callback of its own, or a proven function
 * that calls none; a use that hands the function on as a value is reported, since no call of it is checked. What runs
 * implicitly when it reads a value, a getter, an iterator or a conversion of a parameter's value, is that value's own.
 *
 * A mark on anything but a function declaration, a const declaration of one function or a function expression is
 * reported, since a mark the rule cannot check is never a pass, as is a marked function's binding assigned again. The
 * module a listed proof names checks it there, by the name the module exports: its function is marked, returns
 * function literals alone where the proof says so, and calls no callback the proof omits; its constant is a proven one.
 */
export const sideEffectFree = configured(Options, (context, options) => {
	const reportAt = (node: AnyNode | Comment, message: string): void => {
		context.report({ node, message })
	}
	const listings = listingsOf(options.modules)
	const listedHere: ReadonlyArray<Module> = Arr.filter(options.modules, (module) =>
		isFileAt(context.filename, module.file)
	)
	const listingOf = (imported: Imported): Option.Option<Listing> =>
		Option.fromUndefinedOr(listings.get(imported.specifier))
	/** The proof the options give a named import, none for a namespace or an unlisted name. */
	const importedProof = (imported: Imported): Option.Option<FunctionProof> =>
		imported.kind === "named"
			? Option.flatMap(listingOf(imported), (listing) =>
					Option.fromUndefinedOr(listing.functions.get(imported.name))
				)
			: Option.none()
	return {
		Program: (program) => {
			const markedNodes = new Set<FunctionNode>()
			for (const comment of context.sourceCode.getAllComments()) {
				if (!Arr.some(MARKS, (mark) => Str.startsWith(mark)(withoutLead(comment.value)))) {
					continue
				}
				const node = markedFunctionAt(context, comment)
				if (Option.isNone(node)) {
					reportAt(
						comment,
						"A @__NO_SIDE_EFFECTS__ mark on no function this rule checks: mark a function declaration, a const declaration of one function, or a function expression."
					)
				} else {
					markedNodes.add(node.value)
				}
			}
			const marked: ReadonlyArray<FunctionNode> = [...markedNodes]
			const markedByVariable = new Map<Variable, FunctionNode>()
			for (const node of marked) {
				for (const variable of Option.toArray(declaredBindingOf(context, node))) {
					for (const write of writesOf(variable)) {
						reportAt(
							write.identifier,
							`Assigns ${variable.name}, a marked function, so a call of it may call another: a marked function's binding is never assigned again.`
						)
					}
					if (!isReassigned(variable)) {
						markedByVariable.set(variable, node)
					}
				}
			}
			const insideMarked = (node: AnyNode): boolean =>
				Arr.some(ancestorsOf(node), (ancestor) => isFunction(ancestor) && markedNodes.has(ancestor))
			/** The index of the parameter a variable is, when it is `root`'s own, never assigned again. */
			const parameterIndex = (root: FunctionNode, variable: Variable): Option.Option<number> =>
				isReassigned(variable)
					? Option.none()
					: Arr.findFirstIndex(
							root.params,
							(parameter) =>
								parameter.type === "Identifier" &&
								Arr.some(variable.identifiers, (identifier) => identifier === parameter)
						)
			/** The listed function or constant a namespace import's member names, as `namespace.name` reads it. */
			const namespaceMemberOf = (node: AnyNode | null): Option.Option<NamespaceMember> => {
				const member = node === null ? node : unwrapped(node)
				if (
					member?.type !== "MemberExpression" ||
					member.computed ||
					member.property.type !== "Identifier"
				) {
					return Option.none()
				}
				const object = unwrapped(member.object)
				const name = member.property.name
				const imported =
					object.type === "Identifier"
						? Option.flatMap(resolve(context, object), importOf)
						: Option.none()
				return Option.flatMap(imported, (each) =>
					each.kind === "namespace"
						? Option.map(listingOf(each), (listing) => ({ member, name, listing }))
						: Option.none()
				)
			}
			/** The proof of a variable: a marked function of this module's, or a listed function it imports by name. */
			const variableProof = (variable: Variable): Option.Option<FunctionProof> =>
				Option.fromUndefinedOr(markedByVariable.get(variable)).pipe(
					Option.map((node) => proofOfNode(node)),
					Option.orElse(() => Option.flatMap(importOf(variable), importedProof))
				)
			/** The proof of the function an expression names: a proven binding, or a namespace import's listed member. */
			const proofAt = (expression: AnyNode): Option.Option<FunctionProof> => {
				const node = unwrapped(expression)
				if (node.type === "Identifier") {
					return Option.flatMap(resolve(context, node), variableProof)
				}
				return Option.flatMap(namespaceMemberOf(node), ({ name, listing }) =>
					Option.fromUndefinedOr(listing.functions.get(name))
				)
			}
			/**
			 * A value a proven constant may be initialized with: a primitive literal, a template literal, a frozen literal
			 * that holds data alone, or a proven function's result.
			 */
			const isProvenInitializer = (init: AnyNode): boolean => {
				const value = unwrapped(init)
				if (value.type === "Literal") {
					return value.value === null || typeof value.value !== "object"
				}
				if (value.type === "UnaryExpression") {
					return unwrapped(value.argument).type === "Literal"
				}
				return (
					value.type === "TemplateLiteral" ||
					(value.type === "CallExpression" &&
						(Option.exists(frozenLiteralOf(context, value), (literal) =>
							holdsDataAlone(context, literal)
						) ||
							Option.isSome(proofAt(value.callee))))
				)
			}
			/** A module-level const of this file whose value is proven (isProvenInitializer). */
			const isProvenConstant = (variable: Variable): boolean =>
				variable.scope.type === "module" &&
				variable.defs.length === 1 &&
				Arr.every(
					variable.defs,
					(def) =>
						def.type === "Variable" &&
						def.node.type === "VariableDeclarator" &&
						def.node.id.type === "Identifier" &&
						def.parent?.type === "VariableDeclaration" &&
						def.parent.kind === "const" &&
						def.node.init !== null &&
						isProvenInitializer(def.node.init)
				)
			/** Whether a variable reads as a proven constant: this module's, or a listed one it imports by name. */
			const isConstant = (variable: Variable): boolean =>
				isProvenConstant(variable) ||
				Option.exists(
					importOf(variable),
					(imported) =>
						imported.kind === "named" &&
						Option.exists(listingOf(imported), (listing) => listing.constants.has(imported.name))
				)
			const isLocalFunction = (root: FunctionNode, variable: Variable): boolean =>
				isWithin(variable.scope, root) &&
				!isReassigned(variable) &&
				Arr.every(
					variable.defs,
					(def) =>
						def.type === "FunctionName" ||
						(def.type === "Variable" &&
							def.node.type === "VariableDeclarator" &&
							def.parent?.type === "VariableDeclaration" &&
							def.parent.kind === "const" &&
							def.node.init !== null &&
							isFunction(def.node.init))
				)
			/** What a call of `root`'s body calls, as the rule proves it (CallKind). */
			const callKindOf = (root: FunctionNode, call: NodeOf<"CallExpression">): CallKind => {
				const callee = unwrapped(call.callee)
				if (isFunction(callee) || callee.type === "Super") {
					return { kind: "literal" }
				}
				const builtin = builtinOf(context, call)
				if (Option.isSome(builtin)) {
					return { kind: "builtin", ...builtin.value }
				}
				if (callee.type === "CallExpression") {
					return {
						kind: "returned",
						factory: Option.exists(proofAt(callee.callee), (proof) => proof.returns === "functions")
					}
				}
				if (isPrimitiveToString(context, call)) {
					return { kind: "primitiveToString" }
				}
				const namespaced = namespaceMemberOf(callee)
				if (Option.isSome(namespaced)) {
					const { name, listing } = namespaced.value
					return {
						kind: "outer",
						name,
						proof: Option.fromUndefinedOr(listing.functions.get(name)),
						constant: listing.constants.has(name)
					}
				}
				const variable = callee.type === "Identifier" ? resolve(context, callee) : Option.none()
				if (callee.type === "Identifier" && Option.isSome(variable)) {
					return isWithin(variable.value.scope, root)
						? { kind: "local", name: callee.name, variable: variable.value }
						: {
								kind: "outer",
								name: callee.name,
								proof: variableProof(variable.value),
								constant: isConstant(variable.value)
							}
				}
				if (
					callee.type === "MemberExpression" &&
					!callee.computed &&
					callee.property.type === "Identifier"
				) {
					const object = unwrapped(callee.object)
					const property = callee.property.name
					const parameter =
						object.type === "Identifier"
							? Option.flatMap(resolve(context, object), (variable) =>
									parameterIndex(root, variable)
								)
							: Option.none()
					if (Option.isSome(parameter)) {
						return { kind: "parameterCallback", invoked: { parameter: parameter.value, property } }
					}
				}
				return { kind: "method" }
			}
			/** The calls of `root` that run code no other judgment covers, beside the callbacks it calls. */
			const callsUnder = (root: FunctionNode): ReadonlyArray<NodeOf<"CallExpression">> =>
				Arr.filter(
					nodesUnder(context, root, () => false),
					(node): node is NodeOf<"CallExpression"> => node.type === "CallExpression"
				)
			const proofs = new Map<FunctionNode, FunctionProof>()
			/** A marked function's proof, read off its syntax: what it returns and the callbacks it calls, each once. */
			const proofOfNode = (node: FunctionNode): FunctionProof => {
				const known = proofs.get(node)
				if (known !== undefined) {
					return known
				}
				const proof: FunctionProof = {
					returns: returnsFunctions(context, node) ? "functions" : "values",
					invokes: Arr.dedupeWith(
						Arr.filterMap(callsUnder(node), (call) => {
							const kind = callKindOf(node, call)
							return kind.kind === "parameterCallback"
								? Result.succeed(kind.invoked)
								: Result.failVoid
						}),
						(a, b) => a.parameter === b.parameter && a.property === b.property
					)
				}
				proofs.set(node, proof)
				return proof
			}
			/** Reports a call of `root` no proof covers; a callback is covered only where `root` is marked. */
			const proveCall = (
				root: FunctionNode,
				call: NodeOf<"CallExpression">,
				marks: boolean
			): void => {
				const at = call.callee
				const kind = callKindOf(root, call)
				switch (kind.kind) {
					case "literal":
					case "primitiveToString":
						return
					case "builtin":
						if (Option.isNone(kind.rule)) {
							reportAt(at, `Calls the global ${kind.name}, which no proof covers.`)
						} else if (
							kind.rule.value === "freezeLiteral" &&
							Option.isNone(frozenLiteralOf(context, call))
						) {
							reportAt(
								at,
								"Freezes a value it may not own: it freezes only a literal the call builds."
							)
						}
						return
					case "local":
						if (!isLocalFunction(root, kind.variable)) {
							reportAt(
								at,
								`Calls ${kind.name}, a value it cannot prove: it calls only a function literal it declares as a const or a function, never assigned again.`
							)
						}
						return
					case "outer":
						if (Option.isNone(kind.proof) && kind.constant) {
							reportAt(
								at,
								`Calls ${kind.name}, a proven constant and no proven function: it calls only a marked or listed function.`
							)
						}
						return
					case "returned":
						if (!kind.factory) {
							reportAt(
								at,
								"Calls what a call returns, proven only where the callee is a marked or listed function that returns function literals alone."
							)
						}
						return
					case "parameterCallback":
						if (!marks) {
							reportAt(at, "Calls a method of a value it cannot prove.")
						}
						return
					case "method":
						reportAt(at, "Calls a method of a value it cannot prove.")
						return
				}
			}
			/** Whether a reference from `root` reads a value no proof covers. */
			const isUnprovenRead = (identifier: AnyNode, variable: Variable): boolean =>
				!isConstant(variable) &&
				Option.isNone(variableProof(variable)) &&
				!importOf(variable).pipe(
					Option.flatMap((imported) =>
						imported.kind === "namespace"
							? namespaceMemberOf(wrapperOf(identifier).parent)
							: Option.none()
					),
					Option.exists(
						({ name, listing }) => listing.functions.has(name) || listing.constants.has(name)
					)
				)
			const prove = (root: FunctionNode, marks: boolean): void => {
				for (const reference of context.sourceCode.getScope(root).through) {
					const identifier = reference.identifier
					const variable = reference.resolved
					if (isTypePosition(identifier, root)) {
						continue
					}
					if (variable !== null && isWithin(variable.scope, root)) {
						continue
					}
					if (reference.isWrite()) {
						reportAt(identifier, `Assigns ${identifier.name}, which it does not declare.`)
					} else if (variable === null || isGlobal(variable)) {
						if (!Arr.contains(PURE_GLOBALS, identifier.name)) {
							reportAt(identifier, `Reads the global ${identifier.name}, which no proof covers.`)
						}
					} else if (isUnprovenRead(identifier, variable)) {
						reportAt(
							identifier,
							`Reads ${identifier.name}, declared outside it and proven by nothing: it reads only its parameters, its locals, proven functions and proven constants.`
						)
					}
				}
				for (const node of nodesUnder(context, root, () => false)) {
					const forbidden = forbiddenOf(node)
					if (Option.isSome(forbidden)) {
						reportAt(node, `It ${forbidden.value}.`)
					} else if (node.type === "AssignmentExpression") {
						for (const target of memberTargets(context, node.left)) {
							reportAt(target, "Assigns a property of a value it may not own.")
						}
					} else if (
						(node.type === "ForOfStatement" || node.type === "ForInStatement") &&
						node.left.type !== "VariableDeclaration"
					) {
						for (const target of memberTargets(context, node.left)) {
							reportAt(target, "Assigns a property of a value it may not own.")
						}
					} else if (
						node.type === "UpdateExpression" &&
						unwrapped(node.argument).type === "MemberExpression"
					) {
						reportAt(node.argument, "Changes a property of a value it may not own.")
					} else if (node.type === "UnaryExpression" && node.operator === "delete") {
						reportAt(node, "Deletes a property of a value it may not own.")
					} else if (node.type === "CallExpression") {
						proveCall(root, node, marks)
					}
				}
			}
			for (const node of marked) {
				prove(node, true)
			}
			/**
			 * Holds a call of a function that calls callbacks to pass each a callback this rule proves: a function literal,
			 * or a proven function that calls none. A proven function that calls callbacks of its own is reported where it
			 * stands, as a use of it that is no call of it (checkUse).
			 */
			const checkCallbacks = (
				call: NodeOf<"CallExpression">,
				name: string,
				invokes: ReadonlyArray<Invoked>
			): void => {
				for (const each of invokes) {
					const where = `${name}'s argument ${each.parameter + 1}'s ${each.property}, a callback it calls`
					const held = callbackAt(call.arguments[each.parameter], each.property)
					if (Result.isFailure(held)) {
						reportAt(call, `Passes ${where}, ${CALLBACK_LOOKUP_ERRORS[held.failure]}.`)
						continue
					}
					const value = held.success
					if (isFunction(value)) {
						if (!insideMarked(call)) {
							prove(value, false)
						}
					} else if (Option.isNone(proofAt(value))) {
						reportAt(
							value,
							`Passes ${where}, as a value no proof covers: a function literal, or a proven function that calls no callback.`
						)
					}
				}
			}
			/** Holds a use of a function that calls callbacks to be a call of it, whose callbacks it checks. */
			const checkUse = (use: AnyNode, name: string, invokes: ReadonlyArray<Invoked>): void => {
				const site = wrapperOf(use)
				const call = site.parent
				if (call?.type === "CallExpression" && call.callee === site) {
					checkCallbacks(call, name, invokes)
				} else {
					reportAt(
						use,
						`Hands on ${name}, which calls callbacks, as a value: no call of it there is held to pass a proven callback.`
					)
				}
			}
			/** The uses of a binding a check reads: every read of it but an export's and a type's. */
			const usesOf = (variable: Variable): ReadonlyArray<AnyNode> =>
				Arr.filterMap(variable.references, (reference) =>
					reference.isWrite() ||
					reference.identifier.parent.type === "ExportSpecifier" ||
					reference.identifier.parent.type === "ExportDefaultDeclaration" ||
					isTypePosition(reference.identifier, program)
						? Result.failVoid
						: Result.succeed(reference.identifier)
				)
			/** The callbacks a proof says its function calls, none where no proof is. */
			const invokesOf = (proof: Option.Option<FunctionProof>): ReadonlyArray<Invoked> =>
				Option.match(proof, { onNone: () => [], onSome: (each) => each.invokes })
			for (const [variable, node] of markedByVariable) {
				const { invokes } = proofOfNode(node)
				if (Arr.isReadonlyArrayNonEmpty(invokes)) {
					for (const use of usesOf(variable)) {
						checkUse(use, variable.name, invokes)
					}
				}
			}
			/** Holds a use of a namespace import whose module lists functions that call callbacks to call one of them. */
			const checkNamespaceUse = (namespace: string, listing: Listing, use: AnyNode): void => {
				const read = namespaceMemberOf(wrapperOf(use).parent)
				if (Option.isNone(read)) {
					reportAt(
						use,
						`Hands on ${namespace}, a namespace whose functions call callbacks, as a value: no call of them there is held to pass a proven callback.`
					)
					return
				}
				const { member, name } = read.value
				const invokes = invokesOf(Option.fromUndefinedOr(listing.functions.get(name)))
				if (Arr.isReadonlyArrayNonEmpty(invokes)) {
					checkUse(member, `${namespace}.${name}`, invokes)
				}
			}
			/** Whether a module's listing proves a function that calls a callback. */
			const callsCallbacks = (listing: Listing): boolean =>
				Arr.some([...listing.functions.values()], (proof) =>
					Arr.isReadonlyArrayNonEmpty(proof.invokes)
				)
			for (const variable of moduleScopeOf(context, program).variables) {
				for (const imported of Option.toArray(importOf(variable))) {
					if (imported.kind === "named") {
						const invokes = invokesOf(importedProof(imported))
						for (const use of Arr.isReadonlyArrayNonEmpty(invokes) ? usesOf(variable) : []) {
							checkUse(use, variable.name, invokes)
						}
					} else {
						for (const listing of listingOf(imported).pipe(
							Option.filter(callsCallbacks),
							Option.toArray
						)) {
							for (const use of usesOf(variable)) {
								checkNamespaceUse(variable.name, listing, use)
							}
						}
					}
				}
			}
			const exported = exportsOf(context, program)
			/** The marked function an export names, through its binding or its default's value. */
			const markedAt = (target: ExportTarget): Option.Option<FunctionNode> => {
				switch (target.kind) {
					case "binding":
						return Option.fromUndefinedOr(markedByVariable.get(target.variable))
					case "value":
						return isFunction(target.node) && markedNodes.has(target.node)
							? Option.some(target.node)
							: Option.none()
				}
			}
			const listedNames = new Set(
				Arr.flatMap(listedHere, (module) => Arr.map(module.functions, (proven) => proven.name))
			)
			for (const node of marked) {
				const [first] = proofOfNode(node).invokes
				const unlisted = Arr.findFirst([...exported], ([name, target]) =>
					!listedNames.has(name) && Option.contains(markedAt(target), node)
						? Option.some(name)
						: Option.none()
				)
				if (first !== undefined && Option.isSome(unlisted)) {
					reportAt(
						node,
						`It calls its argument ${first.parameter + 1}'s ${first.property}, a callback, and is exported as ${unlisted.value}: the options list it, so every caller in another module is held to pass a proven callback there.`
					)
				}
			}
			for (const module of listedHere) {
				for (const listed of module.functions) {
					const found = Option.flatMap(Option.fromUndefinedOr(exported.get(listed.name)), markedAt)
					if (Option.isNone(found)) {
						reportAt(
							program,
							`The options prove ${listed.name} of this module, which exports no marked function ${listed.name}.`
						)
						continue
					}
					const proof = proofOfNode(found.value)
					if (listed.returns === "functions" && proof.returns !== "functions") {
						reportAt(
							found.value,
							`The options prove ${listed.name} returns function literals alone, and it may return another value.`
						)
					}
					for (const call of proof.invokes) {
						if (
							!Arr.some(
								listed.invokes,
								(each) => each.parameter === call.parameter && each.property === call.property
							)
						) {
							reportAt(
								found.value,
								`${listed.name} calls its argument ${call.parameter + 1}'s ${call.property}, which the options omit, so no caller in another module is held to pass a proven callback there.`
							)
						}
					}
				}
				for (const name of module.constants) {
					const target = Option.fromUndefinedOr(exported.get(name))
					const proven = Option.exists(target, (each) => {
						switch (each.kind) {
							case "binding":
								return isProvenConstant(each.variable)
							case "value":
								return isProvenInitializer(each.node)
						}
					})
					if (!proven) {
						reportAt(
							program,
							`The options prove the constant ${name} of this module, which exports no proven constant ${name}: a module-level const of a primitive, a frozen literal or a proven call's result.`
						)
					}
				}
			}
		}
	}
})
