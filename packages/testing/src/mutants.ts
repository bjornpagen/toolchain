import { regex } from "arkregex"
import { Array as Arr, Effect, Option, Result, Schema, String as Str } from "effect"
import * as ts from "typescript/ast"
import type { Kill } from "#property.ts"
import { syntaxOf } from "#syntax.ts"

/**
 * Source mutation, for measuring whether a suite catches a wrong change: each operator rewrites one span of a source
 * file the way a real slip would (a comparison flipped, a conjunct dropped, a guard deleted, an early exit removed, two
 * arms swapped, a pipe stage dropped, a bound moved by one, a predicate made constant), so a mutant the suite still
 * passes on names behaviour no test pins. The operators read TypeScript 7's native syntax tree and never type
 * information, so a mutant may not typecheck; the mutator sets those aside as invalid. A caller adds the operators of
 * its own domain as a family (`Family`), and a property states the mutants it must kill by hand as its kills
 * (`killApplied`).
 */
export const OPERATORS = [
	"comparison",
	"conjunct",
	"disjunct",
	"negation",
	"boolean",
	"arm-swap",
	"statement",
	"guard",
	"bound",
	"fallback",
	"operand-swap",
	"quantifier",
	"element",
	"pipe-stage",
	"boolean-return"
] as const

export type Operator = (typeof OPERATORS)[number]

/**
 * One mutant of one file: the operator that made it, the library's or a family's, the span it replaces, what it puts
 * there, and where a person reads it. `source` is the unmutated text of the mutant's file.
 */
export type Mutant<O extends string> = Readonly<{
	id: string
	file: string
	source: string
	operator: O
	start: number
	end: number
	replacement: string
	line: number
	column: number
	fn: string
	original: string
}>

/** The mutant's file with its span replaced. */
export const applied = <O extends string>(mutant: Mutant<O>): string =>
	`${Str.slice(0, mutant.start)(mutant.source)}${mutant.replacement}${Str.slice(mutant.end)(mutant.source)}`

/** The native parser did not read a source it was asked to read. */
export class MutationSourceRefused extends Schema.TaggedError<
	MutationSourceRefused,
	{ readonly brand: unique symbol }
>()("MutationSourceRefused", { file: Schema.String }) {}

/** A span of a source's text, as offsets into it. */
export type Span = Readonly<{ start: number; end: number }>

type Draft<O extends string> = Span & Readonly<{ operator: O; replacement: string; fn: string }>

const FLIPPED: ReadonlyMap<ts.SyntaxKind, string> = new Map([
	[ts.SyntaxKind.LessThanToken, ">="],
	[ts.SyntaxKind.LessThanEqualsToken, ">"],
	[ts.SyntaxKind.GreaterThanToken, "<="],
	[ts.SyntaxKind.GreaterThanEqualsToken, "<"],
	[ts.SyntaxKind.EqualsEqualsEqualsToken, "!=="],
	[ts.SyntaxKind.ExclamationEqualsEqualsToken, "==="],
	[ts.SyntaxKind.EqualsEqualsToken, "!="],
	[ts.SyntaxKind.ExclamationEqualsToken, "=="]
])

const isExit = (s: ts.Statement) =>
	ts.isReturnStatement(s) ||
	ts.isContinueStatement(s) ||
	ts.isBreakStatement(s) ||
	ts.isThrowStatement(s)

const method = (node: ts.Node) =>
	ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
		? { call: node, callee: node.expression }
		: undefined

/** The method names an Effect function is made by: `fn`, traced, and `fnUntraced`. */
const EFFECT_FNS: ReadonlySet<string> = new Set(["fn", "fnUntraced"])

/** An Effect function's making: the call that makes it, what its body and pipeables are applied to, and both. */
type EffectFn = Readonly<{
	head: ts.Expression
	body: ts.Expression
	pipeables: ReadonlyArray<ts.Expression>
}>

/**
 * The Effect function a call makes: `Effect.fn(body, ...pipeables)`, `Effect.fnUntraced(body, ...pipeables)`, or the
 * traced `Effect.fn("name", options)(body, ...pipeables)`, its head `Effect.fn("name", options)`. A call that is
 * itself applied is a head, never a making, so a span's name and options are never read as a body and pipeables.
 */
const effectFnOf = (node: ts.Node): EffectFn | undefined => {
	if (
		!ts.isCallExpression(node) ||
		(ts.isCallExpression(node.parent) && node.parent.expression === node)
	) {
		return undefined
	}
	const head = node.expression
	const made = method(ts.isCallExpression(head) ? head : node)
	const [body, ...pipeables] = node.arguments
	return made !== undefined && EFFECT_FNS.has(made.callee.name.text) && body !== undefined
		? { head, body, pipeables }
		: undefined
}

/** A declaration's name where an identifier spells it: a function's, a method's, or a variable's or property's. */
const declaredName = (node: ts.Node): string | undefined =>
	(ts.isFunctionDeclaration(node) ||
		ts.isMethodDeclaration(node) ||
		ts.isVariableDeclaration(node) ||
		ts.isPropertyAssignment(node) ||
		ts.isPropertyDeclaration(node)) &&
	node.name !== undefined &&
	ts.isIdentifier(node.name)
		? node.name.text
		: undefined

/**
 * The name a function is known by, where it has one: a declared function's or method's own, an Effect function body's
 * the declaration's that holds its making (effectFnOf), and any other function's the declaration's that holds it.
 */
const nameOf = (node: ts.Node): string | undefined =>
	ts.isArrowFunction(node) || ts.isFunctionExpression(node)
		? declaredName(effectFnOf(node.parent)?.body === node ? node.parent.parent : node.parent)
		: ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)
			? declaredName(node)
			: undefined

/** The operands of a left-nested chain of one binary operator, from its top node. */
const chainOf = (node: ts.BinaryExpression, kind: ts.SyntaxKind): Array<ts.Expression> => {
	const operands: Array<ts.Expression> = []
	let left: ts.Expression = node
	while (ts.isBinaryExpression(left) && left.operatorToken.kind === kind) {
		operands.unshift(left.right)
		left = left.left
	}
	operands.unshift(left)
	return operands
}

const isChainTop = (node: ts.BinaryExpression, kind: ts.SyntaxKind) =>
	node.operatorToken.kind === kind &&
	!(
		ts.isBinaryExpression(node.parent) &&
		node.parent.operatorToken.kind === kind &&
		node.parent.left === node
	)

/**
 * Where a rule finds its spans: the file by its name and its text, its syntax tree, the text and the span of a node,
 * and the one way to record a mutant, which records the text an edit makes once however many rules propose it, over
 * whatever spans.
 */
export type Site<O extends string> = Readonly<{
	file: string
	text: string
	source: ts.SourceFile
	slice: (node: ts.Node) => string
	span: (node: ts.Node) => Span
	add: (operator: O, span: Span, replacement: string) => void
}>

/** One way to find mutants: it is handed every node of a file outside type positions and imports, outermost first. */
export type Rule<O extends string> = (node: ts.Node, site: Site<O>) => void

/**
 * A caller's family of operators, for slips of its own domain the library's operators cannot see (SQL text a compiler
 * prints, the grants a world installs): the operators it names, which files it mutates, and the rules that find its
 * mutants there. Its mutants carry its operators' names, so a run chooses them as it chooses the library's.
 */
export type Family<O extends string> = Readonly<{
	operators: Arr.NonEmptyReadonlyArray<O>
	applies: (file: string) => boolean
	rules: Arr.NonEmptyReadonlyArray<Rule<O>>
}>

/** No family: the library's operators alone. */
export const noFamilies: ReadonlyArray<Family<never>> = []

/**
 * A mutant a person judged equivalent, by its file (its path from the checkout, as a run names its mutants) and its id:
 * it changes nothing any caller can observe, so no property can kill it, and `why` is the argument. A mutation run gives
 * it no trial and leaves it out of its score and its survivors, and refuses to run while an entry names a file the run
 * mutates and an id none of that file's current mutants has: its code moved or changed, so the judgment is stale.
 */
export type Equivalent = Readonly<{ file: string; mutant: string; why: string }>

type LibraryRule = Rule<Operator>

const without = (items: ReadonlyArray<string>, index: number) => Arr.remove(items, index)

/** A comparison flipped to its complement. */
const comparison: LibraryRule = (node, { add, span }) => {
	const flip = ts.isBinaryExpression(node) ? FLIPPED.get(node.operatorToken.kind) : undefined
	if (ts.isBinaryExpression(node) && flip !== undefined) {
		add("comparison", span(node.operatorToken), flip)
	}
}

const CHAINS = [
	[ts.SyntaxKind.AmpersandAmpersandToken, "conjunct", " && "],
	[ts.SyntaxKind.BarBarToken, "disjunct", " || "]
] as const

/** One operand of an && or || chain dropped. */
const chain: LibraryRule = (node, { add, slice, span }) => {
	if (!ts.isBinaryExpression(node)) {
		return
	}
	for (const [kind, operator, glue] of Arr.filter(CHAINS, ([top]) => isChainTop(node, top))) {
		const operands = Arr.map(chainOf(node, kind), slice)
		for (const index of operands.keys()) {
			add(operator, span(node), Arr.join(without(operands, index), glue))
		}
	}
}

/** A fallback dropped, and a difference's operands swapped. */
const arithmetic: LibraryRule = (node, { add, slice, span }) => {
	if (!ts.isBinaryExpression(node)) {
		return
	}
	if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
		add("fallback", span(node), slice(node.left))
	}
	if (node.operatorToken.kind === ts.SyntaxKind.MinusToken) {
		add("operand-swap", span(node), `${slice(node.right)} - ${slice(node.left)}`)
	}
}

/** `some` and `every` exchanged, on a collection: never on `Option.some`, which constructs an Option. */
const quantifier: LibraryRule = (node, { add, span }) => {
	const found = method(node)
	const name = found?.callee.name
	const constructsOption =
		found !== undefined &&
		ts.isIdentifier(found.callee.expression) &&
		found.callee.expression.text === "Option"
	if (!constructsOption && (name?.text === "some" || name?.text === "every")) {
		add("quantifier", span(name), name.text === "some" ? "every" : "some")
	}
}

/** One stage of a pipe dropped, or one pipeable of an Effect function's making (effectFnOf). */
const pipeStage: LibraryRule = (node, { add, slice, span }) => {
	const found = method(node)
	if (found?.callee.name.text === "pipe") {
		const subject = slice(found.callee.expression)
		const stages = Arr.map(found.call.arguments, slice)
		for (const index of stages.keys()) {
			const kept = without(stages, index)
			add(
				"pipe-stage",
				span(node),
				kept.length === 0 ? subject : `${subject}.pipe(${Arr.join(kept, ", ")})`
			)
		}
	}
	const made = effectFnOf(node)
	if (made !== undefined) {
		const stages = Arr.map(made.pipeables, slice)
		for (const index of stages.keys()) {
			add(
				"pipe-stage",
				span(node),
				`${slice(made.head)}(${Arr.join([slice(made.body), ...without(stages, index)], ", ")})`
			)
		}
	}
}

const exits = (then: ts.Statement) =>
	ts.isBlock(then)
		? then.statements.length === 1 && Arr.every(then.statements, isExit)
		: isExit(then)

/** An early exit deleted, and an if's arms swapped. */
const branch: LibraryRule = (node, { add, slice, span }) => {
	if (!ts.isIfStatement(node)) {
		return
	}
	const otherwise = node.elseStatement
	if (otherwise === undefined && exits(node.thenStatement)) {
		add("guard", span(node), "{}")
	}
	if (otherwise !== undefined) {
		add(
			"arm-swap",
			span(node),
			`if (${slice(node.expression)}) ${slice(otherwise)} else ${slice(node.thenStatement)}`
		)
	}
}

/** A statement of a block or a switch arm deleted. */
const statement: LibraryRule = (node, { add, span }) => {
	const parent =
		ts.isExpressionStatement(node) || ts.isBreakStatement(node) ? node.parent : undefined
	if (
		parent !== undefined &&
		(ts.isBlock(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent))
	) {
		add("statement", span(node), "{}")
	}
}

/** Two neighbouring switch arms' bodies swapped. */
const caseSwap: LibraryRule = (node, { add, text, source }) => {
	if (!ts.isSwitchStatement(node)) {
		return
	}
	const first = (c: ts.CaseOrDefaultClause) => c.statements[0]?.getStart(source) ?? c.end
	const last = (c: ts.CaseOrDefaultClause) => c.statements.at(-1)?.end ?? c.end
	const body = (c: ts.CaseOrDefaultClause) => Str.slice(first(c), last(c))(text)
	const clauses = Arr.filter(node.caseBlock.clauses, (clause) => clause.statements.length > 0)
	for (const [index, clause] of clauses.entries()) {
		const next = clauses[index + 1]
		if (next !== undefined) {
			const between = Str.slice(last(clause), first(next))(text)
			add(
				"arm-swap",
				{ start: first(clause), end: last(next) },
				`${body(next)}${between}${body(clause)}`
			)
		}
	}
}

/**
 * One element of an array literal dropped, with the separator that joins it to its neighbour: the first from the
 * bracket to the next element (the bracket written back), any other from where the element before it ends. The span
 * holds that one element and its separator, so a literal of n elements yields n mutants an element long each, never n
 * copies of the literal, and it begins outside every element, at the bracket or where the element before ends: the
 * place a coverage map reads for it is the literal's, whatever its elements are.
 */
const element: LibraryRule = (node, { add, source }) => {
	if (ts.isArrayLiteralExpression(node)) {
		const pairs = Arr.zip(node.elements, Arr.drop(node.elements, 1))
		for (const [index, [left, right]] of pairs.entries()) {
			if (index === 0) {
				add("element", { start: node.getStart(source), end: right.getStart(source) }, "[")
			}
			add("element", { start: left.end, end: right.end }, "")
		}
	}
}

/** A conditional's arms swapped. */
const conditional: LibraryRule = (node, { add, slice, span }) => {
	if (ts.isConditionalExpression(node)) {
		add(
			"arm-swap",
			span(node),
			`${slice(node.condition)} ? ${slice(node.whenFalse)} : ${slice(node.whenTrue)}`
		)
	}
}

/** A negation dropped. */
const negation: LibraryRule = (node, { add, slice, span }) => {
	if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
		add("negation", span(node), slice(node.operand))
	}
}

/** A whole number as source: in parentheses when negative, so it stays one operand wherever it stands. */
const numberText = (value: number): string => (value < 0 ? `(${String(value)})` : String(value))

/**
 * A boolean literal flipped, and a number an arithmetic or comparison reads moved by one either way, a negated one
 * moved as the negative number it is.
 */
const literal: LibraryRule = (node, { add, span }) => {
	if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
		add("boolean", span(node), node.kind === ts.SyntaxKind.TrueKeyword ? "false" : "true")
	}
	if (!ts.isNumericLiteral(node)) {
		return
	}
	const negated =
		ts.isPrefixUnaryExpression(node.parent) && node.parent.operator === ts.SyntaxKind.MinusToken
	const operand = negated ? node.parent : node
	if (ts.isBinaryExpression(operand.parent)) {
		const value = Number(node.text) * (negated ? -1 : 1)
		add("bound", span(operand), numberText(value - 1))
		add("bound", span(operand), numberText(value + 1))
	}
}

/** Methods whose call is a boolean, for knowing a boolean function with no annotation. */
const BOOLEAN_METHODS: ReadonlySet<string> = new Set([
	"some",
	"every",
	"has",
	"includes",
	"startsWith",
	"endsWith",
	"test",
	"isArray"
])

const withoutParentheses = (expression: ts.Expression): ts.Expression =>
	ts.isParenthesizedExpression(expression) ? withoutParentheses(expression.expression) : expression

/**
 * Whether an expression is a boolean by its syntax alone: a boolean literal, a negation, a comparison, an
 * `instanceof` or `in`, a logical combination of booleans, or a call of a boolean method.
 */
const isBooleanSyntax = (expression: ts.Expression): boolean => {
	const x = withoutParentheses(expression)
	if (x.kind === ts.SyntaxKind.TrueKeyword || x.kind === ts.SyntaxKind.FalseKeyword) {
		return true
	}
	if (ts.isPrefixUnaryExpression(x)) {
		return x.operator === ts.SyntaxKind.ExclamationToken
	}
	if (ts.isBinaryExpression(x)) {
		const kind = x.operatorToken.kind
		if (
			FLIPPED.has(kind) ||
			kind === ts.SyntaxKind.InstanceOfKeyword ||
			kind === ts.SyntaxKind.InKeyword
		) {
			return true
		}
		return (
			(kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken) &&
			isBooleanSyntax(x.left) &&
			isBooleanSyntax(x.right)
		)
	}
	return (
		ts.isCallExpression(x) &&
		ts.isPropertyAccessExpression(x.expression) &&
		BOOLEAN_METHODS.has(x.expression.name.text)
	)
}

type FunctionLike =
	| ts.FunctionDeclaration
	| ts.MethodDeclaration
	| ts.ArrowFunction
	| ts.FunctionExpression

const isFunctionLike = (node: ts.Node): node is FunctionLike =>
	ts.isFunctionDeclaration(node) ||
	ts.isMethodDeclaration(node) ||
	ts.isArrowFunction(node) ||
	ts.isFunctionExpression(node)

/** The return statements of a function body, and none of a function or class nested in it. */
const returnsOf = (body: ts.Block): ReadonlyArray<ts.ReturnStatement> => {
	const found: Array<ts.ReturnStatement> = []
	const visit = (node: ts.Node): void => {
		if (isFunctionLike(node) || ts.isClassLikeDeclaration(node)) {
			return
		}
		if (ts.isReturnStatement(node)) {
			found.push(node)
		}
		node.forEachChild(visit)
	}
	body.forEachChild(visit)
	return found
}

/** Whether a function returns a boolean: by its annotation, or, with none, by the syntax of everything it returns. */
const returnsBoolean = (fn: FunctionLike): boolean => {
	if (
		fn.body === undefined ||
		fn.asteriskToken !== undefined ||
		Arr.some(fn.modifiers ?? [], (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
	) {
		return false
	}
	if (fn.type !== undefined) {
		return fn.type.kind === ts.SyntaxKind.BooleanKeyword || ts.isTypePredicateNode(fn.type)
	}
	if (!ts.isBlock(fn.body)) {
		return isBooleanSyntax(fn.body)
	}
	const returns = returnsOf(fn.body)
	return (
		returns.length > 0 &&
		Arr.every(
			returns,
			(returned) => returned.expression !== undefined && isBooleanSyntax(returned.expression)
		)
	)
}

/** The body of a boolean function replaced by `true`, and by `false`: a predicate that no longer decides. */
const booleanReturn: LibraryRule = (node, { add, source }) => {
	if (!isFunctionLike(node) || node.body === undefined || !returnsBoolean(node)) {
		return
	}
	const body = { start: node.body.getStart(source), end: node.body.end }
	for (const value of ["true", "false"]) {
		add("boolean-return", body, ts.isBlock(node.body) ? `{ return ${value} }` : value)
	}
}

const RULES: ReadonlyArray<LibraryRule> = [
	booleanReturn,
	comparison,
	chain,
	arithmetic,
	quantifier,
	pipeStage,
	branch,
	statement,
	caseSwap,
	element,
	conditional,
	negation,
	literal
]

/** A mutant before its id: `key` names it among every mutant of its file, and the id is its digest. */
type Located<O extends string> = Omit<Mutant<O>, "id"> & Readonly<{ key: string }>

/**
 * What an edit of `text` changes, whatever span it was proposed over, as a key: where the edited text first differs
 * from `text`, where the two last differ, and what the edited text holds between. Two edits that make one text make
 * one change, however their spans were drawn (a predicate's body `{ return true }` made `{ return false }`, and its
 * `true` made `false`), and an edit that makes `text` itself makes the change an empty edit at its end makes. It reads
 * the edited text through the edit, never building it: from the edit's start onward while the two agree, and back
 * from where the text after the edit begins, which both hold alike.
 */
const changeOf = (text: string, { start, end }: Span, replacement: string): string => {
	const after = (offset: number) =>
		offset < replacement.length ? replacement[offset] : text[end + offset - replacement.length]
	const length = text.length - end + start + replacement.length
	const shorter = Math.min(text.length, length)
	let first = start
	while (first < shorter && text[first] === after(first - start)) {
		first += 1
	}
	let last = Math.min(text.length - end, shorter - first)
	while (
		first + last < shorter &&
		text[text.length - 1 - last] === after(length - 1 - last - start)
	) {
		last += 1
	}
	const [from, to] = [first - start, length - last - start]
	const holds = `${Str.slice(from, to)(replacement)}${Str.slice(
		end + Math.max(from - replacement.length, 0),
		end + Math.max(to - replacement.length, 0)
	)(text)}`
	return Arr.join([String(first), String(text.length - last), holds], "\u0000")
}

/**
 * Every mutant of one parsed source by the library's rules and those of each family that mutates the file, outside
 * type positions (an expression a heritage clause extends is code, and is visited) and imports. Two edits that make one
 * text (changeOf), by two rules, by two visits or over two spans, are one mutant, the first proposed; an edit that
 * makes the source itself is none.
 */
const locatedOf = <O extends string>(
	file: string,
	text: string,
	source: ts.SourceFile,
	families: ReadonlyArray<Family<O>>
): ReadonlyArray<Located<Operator | O>> => {
	const drafts: Array<Draft<Operator | O>> = []
	const made = new Set([changeOf(text, { start: text.length, end: text.length }, "")])
	const functions: Array<string> = []
	const rules: ReadonlyArray<Rule<Operator | O>> = [
		...RULES,
		...Arr.flatMap(families, (family) => (family.applies(file) ? family.rules : []))
	]
	const site: Site<Operator | O> = {
		file,
		text,
		source,
		slice: (node) => Str.slice(node.getStart(source), node.end)(text),
		span: (node) => ({ start: node.getStart(source), end: node.end }),
		add: (operator, { start, end }, replacement) => {
			const change = changeOf(text, { start, end }, replacement)
			if (!made.has(change)) {
				made.add(change)
				drafts.push({ operator, start, end, replacement, fn: functions.at(-1) ?? "<module>" })
			}
		}
	}
	const visit = (node: ts.Node): void => {
		if (
			(ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
			ts.isImportDeclaration(node)
		) {
			return
		}
		const name = nameOf(node)
		if (name !== undefined) {
			functions.push(name)
		}
		for (const rule of rules) {
			rule(node, site)
		}
		node.forEachChild(visit)
		if (name !== undefined) {
			functions.pop()
		}
	}
	visit(source)
	const seen = new Map<string, number>()
	return Arr.map(drafts, (draft) => {
		const original = Str.slice(draft.start, draft.end)(text)
		const key = Arr.join([file, draft.operator, draft.fn, original, draft.replacement], "\u0000")
		const ordinal = seen.get(key) ?? 0
		seen.set(key, ordinal + 1)
		const { line, character } = source.getLineAndCharacterOfPosition(draft.start)
		return {
			key: `${key}\u0000${String(ordinal)}`,
			file,
			source: text,
			...draft,
			line: line + 1,
			column: character + 1,
			original
		}
	})
}

const BYTE_ORDER_MARK = regex("^﻿")

/**
 * A mutant's id: ten hex digits from two FNV-1a lanes over its key's UTF-8, 40 bits. It needs no platform service, so
 * the library uses no crypto API, and it is the same on every machine and run; a file's few thousand mutants collide
 * with negligible probability.
 */
const idOf = (key: string): string => {
	let h1 = 0x811c_9dc5
	let h2 = 0x01_00_01b3
	for (const byte of new TextEncoder().encode(key)) {
		h1 = Math.imul(h1 ^ byte, 0x0100_0193)
		h2 = Math.imul(h2 ^ byte, 0x5bd1_e995)
		h2 ^= h2 >>> 15
	}
	return `${Str.padStart(8, "0")((h1 >>> 0).toString(16))}${Str.padStart(2, "0")((h2 >>> 24).toString(16))}`
}

/**
 * Every mutant of `sources` (each a file's name and its text) by the library's operators and those of `families`, each
 * source's syntax read through the library's one door to it (syntax.ts) as its file's kind (its extension's: a .tsx
 * file's markup is TSX), so nothing on disk but the compiler is read. Each mutant's id is its key's idOf: its file,
 * operator, enclosing function, original and replacement, and its place among the mutants of one key, so it is stable
 * across runs and across edits elsewhere in its file.
 */
export const mutantsOf = Effect.fn("testing.mutants.of")(function* <O extends string>(
	sources: ReadonlyArray<Readonly<{ file: string; text: string }>>,
	families: ReadonlyArray<Family<O>>
) {
	const located = yield* Effect.forEach(sources, (source) =>
		Effect.mapError(
			syntaxOf(`/${source.file}`, Str.replace(BYTE_ORDER_MARK, " ")(source.text), (tree) =>
				locatedOf(source.file, source.text, tree, families)
			),
			() => MutationSourceRefused.make({ file: source.file })
		)
	)
	return Arr.map(Arr.flatten(located), ({ key, ...mutant }): Mutant<Operator | O> => ({
		id: idOf(key),
		...mutant
	}))
})

/** A kill's `original` no longer stands once in its file: its code moved, changed or now repeats. */
export class KillStale extends Schema.TaggedError<KillStale, { readonly brand: unique symbol }>()(
	"KillStale",
	{ file: Schema.String, found: Schema.Finite, message: Schema.String }
) {}

/** A kill whose file the checkout does not hold: stale, as a kill whose original stands nowhere is. */
export const killMissing = (kill: Kill): KillStale =>
	KillStale.make({
		file: kill.file,
		found: 0,
		message: `the kill "${kill.why}" names ${kill.file}, which is not in the checkout`
	})

/** Every place `original` stands in `text`, overlapping places included; an empty `original` stands nowhere. */
const placesOf = (text: string, original: string): ReadonlyArray<number> => {
	const places: Array<number> = []
	let from = 0
	for (;;) {
		const found = Str.isEmpty(original)
			? Option.none()
			: Str.indexOf(original)(Str.slice(from)(text))
		if (Option.isNone(found)) {
			return places
		}
		places.push(from + found.value)
		from += found.value + 1
	}
}

/**
 * The text a kill makes of its file's text: its one `original` replaced by its `replacement`. An `original` that stands
 * nowhere, or in more than one place, is stale, so a kill never lands on code other than the code it was written
 * against. "Revert the fix and see the property fail" is a kill: the fix's text is `original` and the code before it
 * `replacement`, so it replays on every run and the reverted code is never written to the checkout.
 */
export const killApplied = (kill: Kill, text: string): Result.Result<string, KillStale> => {
	const places = placesOf(text, kill.original)
	const [at] = places
	return places.length === 1 && at !== undefined
		? Result.succeed(
				`${Str.slice(0, at)(text)}${kill.replacement}${Str.slice(at + kill.original.length)(text)}`
			)
		: Result.fail(
				KillStale.make({
					file: kill.file,
					found: places.length,
					message: `the kill "${kill.why}" finds its original ${places.length === 0 ? "nowhere" : `${String(places.length)} times`} in ${kill.file}, and must find it once`
				})
			)
}
