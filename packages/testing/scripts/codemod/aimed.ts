import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { regex } from "arkregex"
import {
	Array as Arr,
	Console,
	Effect,
	FileSystem,
	Option,
	Order,
	Path,
	Record as Rec,
	Result,
	Schema,
	String as Str
} from "effect"
import { Command, Flag } from "effect/cli"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as ts from "typescript/ast"
import { docLine, endsParagraph, wrapped } from "#codemod/budget-docs.ts"
import { type Parsed, openParser, stringValueOf, textOf, unparenthesized } from "#codemod/syntax.ts"

/**
 * `node packages/testing/scripts/codemod/aimed.ts --repo <checkout> --report <file.tsv>`: rewrites every
 * `aimed(space, pairs)` of a repository into the record form (gen.ts Aims), in place, in the checkout named. Its pairs
 * are read where they are written: a literal list of `[situation, space]`, a roster mapped to
 * `[situation, <space of situation>]` (each situation's space written with the situation in place of the parameter),
 * spreads of those, or a name bound to any of them in its module or imported from another. A space is aimed (`aimed`)
 * where every property that reads it is proven to state nothing the space does not: its situations are its aims' keys
 * in their order (a roster, a list, or the aims' own situations), and its steered budget is their count (a numeral, a
 * list's length). Each such property's `situations` and `steered` are deleted, the steered clause of its budget's
 * `@derivation`, and its budget block's `@owner`, `@unit` and `@scope` lines, which state the Budget type's facts. Every
 * other aimed space becomes `steeredAt` with the same record, a steered space whose property keeps its situations and
 * its measured budget, so its cases are the cases it drew. A roster no module reads any more is deleted with its
 * imports. Everything it cannot read is listed in the report, a TSV of the module, the line and why, for a person.
 * Format the modules it wrote with the repository's formatter afterwards.
 */

/** A package manifest's import map, where it states one of plain targets. */
const manifestOf = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Struct({ imports: Schema.Record(Schema.String, Schema.String) }))
)

/** One text edit: the range it replaces and what replaces it. */
type Edit = Readonly<{ start: number; end: number; text: string }>

/** A finding the report lists: where, and what was done or left. */
type Row = Readonly<{ file: string; line: number; what: string }>

/** A module, parsed, with the edits made to it so far. */
type Module = Parsed & Readonly<{ edits: Array<Edit> }>

/** A string list a roster or a property's situations resolve to, and the declarations it was read from. */
type Listed = Readonly<{ values: ReadonlyArray<string>; from: ReadonlyArray<Declared> }>

/** A `const` a name resolves to: its module and its declaration. */
type Declared = Readonly<{ module: Module; declaration: ts.VariableDeclaration }>

/** An aims argument read: its entries (key, the aim's text), and the rosters it was mapped over. */
type Entries = Readonly<{
	entries: ReadonlyArray<readonly [string, string]>
	rosters: ReadonlyArray<Declared>
}>

/** Why a construct could not be read, beside where. */
type Unread = Readonly<{ node: ts.Node; why: string }>

const isDigits = regex("^(?:0|[1-9][0-9]*)$")
const identifierName = regex("^[A-Za-z_$][A-Za-z0-9_$]*$")

/** The 1-based line of a position in a module. */
const lineAt = (module: Module, position: number): number =>
	Str.split(Str.slice(0, position)(module.text), "\n").length

/** An expression without `as const`, `satisfies T` or parentheses around it. */
const bare = (expression: ts.Expression): ts.Expression => {
	const unwrapped = unparenthesized(expression)
	return ts.isAsExpression(unwrapped) || ts.isSatisfiesExpression(unwrapped)
		? bare(unwrapped.expression)
		: unwrapped
}

/** A string literal of `text`, double-quoted, its backslashes, quotes and line ends escaped. */
const quoted = (text: string): string =>
	`"${Str.replaceAll("\n", "\\n")(Str.replaceAll('"', '\\"')(Str.replaceAll("\\", "\\\\")(text)))}"`

/** A situation's key as a record literal writes it: a name as it is, any other text quoted. */
const keyText = (key: string): string => (identifierName.test(key) ? key : quoted(key))

/**
 * The modules of a repository and how one names another: a module's import specifier resolved against its own
 * directory, or the nearest package's `imports` map (`#test/*` and the like).
 */
type Repo = Readonly<{
	modules: ReadonlyMap<string, Module>
	resolve: (from: string, specifier: string) => Option.Option<string>
}>

/** The `const` a name read in `module` resolves to: declared there, or imported from a module of the repository. */
const declaredOf = (repo: Repo, module: Module, name: string): Option.Option<Declared> => {
	for (const statement of module.tree.statements) {
		if (ts.isVariableStatement(statement)) {
			for (const declaration of statement.declarationList.declarations) {
				if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
					return Option.some({ module, declaration })
				}
			}
		}
		if (
			ts.isImportDeclaration(statement) &&
			statement.importClause?.namedBindings !== undefined &&
			ts.isNamedImports(statement.importClause.namedBindings) &&
			ts.isStringLiteral(statement.moduleSpecifier)
		) {
			for (const element of statement.importClause.namedBindings.elements) {
				if (element.name.text === name) {
					const exported = element.propertyName === undefined ? name : textOf(element.propertyName)
					return repo.resolve(module.file, statement.moduleSpecifier.text).pipe(
						Option.flatMap((file) => Option.fromUndefinedOr(repo.modules.get(file))),
						Option.flatMap((other) => declaredOf(repo, other, exported))
					)
				}
			}
		}
	}
	return Option.none()
}

/** A string list an expression is: a literal list of strings, spreads of such lists, or a name bound to one. */
const listedOf = (
	repo: Repo,
	module: Module,
	expression: ts.Expression
): Result.Result<Listed, Unread> => {
	const node = bare(expression)
	if (ts.isIdentifier(node)) {
		return Option.match(declaredOf(repo, module, node.text), {
			onNone: () => Result.fail({ node, why: `${node.text} is no const of the repository` }),
			onSome: (declared) =>
				declared.declaration.initializer === undefined
					? Result.fail({ node, why: `${node.text} has no initializer` })
					: Result.map(
							listedOf(repo, declared.module, declared.declaration.initializer),
							(listed) => ({ values: listed.values, from: [declared, ...listed.from] })
						)
		})
	}
	if (ts.isArrayLiteralExpression(node)) {
		const values: Array<string> = []
		const from: Array<Declared> = []
		for (const element of node.elements) {
			if (ts.isSpreadElement(element)) {
				const spread = listedOf(repo, module, element.expression)
				if (Result.isFailure(spread)) {
					return spread
				}
				for (const listed of spread.success.values) {
					values.push(listed)
				}
				for (const bound of spread.success.from) {
					from.push(bound)
				}
				continue
			}
			const value = stringValueOf(element)
			if (Option.isNone(value)) {
				return Result.fail({ node: element, why: "a member is no string literal" })
			}
			values.push(value.value)
		}
		return Result.succeed({ values, from })
	}
	return Result.fail({ node, why: "no string list" })
}

/** Every reference to `parameter` under `node`, as edits that write `value` in its place. */
const substituted = (node: ts.Node, parameter: string, value: string): string => {
	const tree = node.getSourceFile()
	const start = node.getStart(tree)
	const edits: Array<Edit> = []
	const visit = (child: ts.Node): undefined => {
		if (
			ts.isIdentifier(child) &&
			child.text === parameter &&
			!(ts.isPropertyAccessExpression(child.parent) && child.parent.name === child) &&
			!(ts.isPropertyAssignment(child.parent) && child.parent.name === child)
		) {
			edits.push({
				start: child.getStart(tree) - start,
				end: child.end - start,
				text: ts.isShorthandPropertyAssignment(child.parent) ? `${parameter}: ${value}` : value
			})
		}
		child.forEachChild(visit)
		return undefined
	}
	visit(node)
	return applied(textOf(node), edits)
}

/** A text with its edits applied, the last first, so each range is read before an earlier edit moves it. */
const applied = (text: string, edits: ReadonlyArray<Edit>): string =>
	Arr.reduce(
		Arr.sort(
			edits,
			Order.mapInput(Order.Number, (edit: Edit) => -edit.start)
		),
		text,
		(written, edit) =>
			`${Str.slice(0, edit.start)(written)}${edit.text}${Str.slice(edit.end)(written)}`
	)

/** A pair `[situation, aim]` as a literal writes it, with the parameter it is mapped over written as `value`. */
const pairOf = (
	element: ts.Expression,
	parameter: Option.Option<readonly [string, string]>
): Result.Result<readonly [string, string], Unread> => {
	const pair = bare(element)
	if (!ts.isArrayLiteralExpression(pair) || pair.elements.length !== 2) {
		return Result.fail({ node: element, why: "an aim is no [situation, space] pair" })
	}
	const [situation, aim] = [Arr.getUnsafe(pair.elements, 0), Arr.getUnsafe(pair.elements, 1)]
	const key = Option.match(parameter, {
		onNone: () => stringValueOf(situation),
		onSome: ([name, value]) => {
			const written = bare(situation)
			if (ts.isIdentifier(written) && written.text === name) {
				return Option.some(value)
			}
			if (ts.isTemplateExpression(written)) {
				const spans = Arr.map(written.templateSpans, (span) => {
					const read = bare(span.expression)
					return ts.isIdentifier(read) && read.text === name
						? Option.some(`${value}${span.literal.text}`)
						: Option.none()
				})
				return Arr.every(spans, Option.isSome)
					? Option.some(`${written.head.text}${Arr.join(Arr.getSomes(spans), "")}`)
					: Option.none()
			}
			return stringValueOf(situation)
		}
	})
	if (Option.isNone(key)) {
		return Result.fail({
			node: situation,
			why: "a situation is no string (a pair, or text it cannot read)"
		})
	}
	return Result.succeed([
		key.value,
		Option.match(parameter, {
			onNone: () => textOf(aim),
			onSome: ([name, value]) => substituted(aim, name, quoted(value))
		})
	])
}

/** The aims an `Arr.map(roster, (situation) => [situation, aim])` call writes, one per member of the roster. */
const mappedOf = (
	repo: Repo,
	module: Module,
	call: ts.CallExpression
): Result.Result<Entries, Unread> => {
	const [roster, mapping] = [Arr.get(call.arguments, 0), Arr.get(call.arguments, 1)]
	if (
		Option.isNone(roster) ||
		Option.isNone(mapping) ||
		!ts.isArrowFunction(mapping.value) ||
		mapping.value.parameters.length !== 1 ||
		!ts.isIdentifier(Arr.getUnsafe(mapping.value.parameters, 0).name) ||
		ts.isBlock(mapping.value.body)
	) {
		return Result.fail({ node: call, why: "a map that is no (situation) => [situation, aim]" })
	}
	const parameter = textOf(Arr.getUnsafe(mapping.value.parameters, 0).name)
	const body = mapping.value.body
	return Result.flatMap(
		listedOf(repo, module, roster.value),
		(listed): Result.Result<Entries, Unread> => {
			const entries: Array<readonly [string, string]> = []
			for (const value of listed.values) {
				const pair = pairOf(body, Option.some([parameter, value]))
				if (Result.isFailure(pair)) {
					return Result.fail(pair.failure)
				}
				entries.push(pair.success)
			}
			return Result.succeed({ entries, rosters: listed.from })
		}
	)
}

/** The aims an expression writes: a literal list of pairs, spreads of mapped rosters, or a name bound to either. */
const entriesOf = (
	repo: Repo,
	module: Module,
	expression: ts.Expression
): Result.Result<Entries & Readonly<{ bound: Option.Option<Declared> }>, Unread> => {
	const node = bare(expression)
	if (ts.isIdentifier(node)) {
		return Option.match(declaredOf(repo, module, node.text), {
			onNone: () => Result.fail({ node, why: `${node.text} is no const of the repository` }),
			onSome: (declared) =>
				declared.declaration.initializer === undefined
					? Result.fail({ node, why: `${node.text} has no initializer` })
					: Result.map(
							entriesOf(repo, declared.module, declared.declaration.initializer),
							(read) => ({
								...read,
								bound: Option.some(declared)
							})
						)
		})
	}
	if (ts.isCallExpression(node) && textOf(node.expression) === "Arr.map") {
		return Result.map(mappedOf(repo, module, node), (read) => ({ ...read, bound: Option.none() }))
	}
	if (ts.isArrayLiteralExpression(node)) {
		const entries: Array<readonly [string, string]> = []
		const rosters: Array<Declared> = []
		for (const element of node.elements) {
			if (ts.isSpreadElement(element)) {
				const spread = bare(element.expression)
				if (!ts.isCallExpression(spread) || textOf(spread.expression) !== "Arr.map") {
					return Result.fail({ node: element, why: "a spread that is no mapped roster" })
				}
				const mapped = mappedOf(repo, module, spread)
				if (Result.isFailure(mapped)) {
					return Result.fail(mapped.failure)
				}
				for (const entry of mapped.success.entries) {
					entries.push(entry)
				}
				for (const roster of mapped.success.rosters) {
					rosters.push(roster)
				}
				continue
			}
			const pair = pairOf(element, Option.none())
			if (Result.isFailure(pair)) {
				return Result.fail(pair.failure)
			}
			entries.push(pair.success)
		}
		return Result.succeed({ entries, rosters, bound: Option.none() })
	}
	return Result.fail({ node, why: "aims it cannot read" })
}

/** The record an aims argument becomes, or why it cannot: a key twice, or a key an index, which a record reorders. */
const recordOf = (
	entries: ReadonlyArray<readonly [string, string]>
): Result.Result<string, string> => {
	const keys = Arr.map(entries, ([key]) => key)
	if (Arr.dedupe(keys).length !== keys.length) {
		return Result.fail("a situation aimed at twice")
	}
	if (Arr.some(keys, (key) => isDigits.test(key))) {
		return Result.fail("a situation named by an index, which a record would reorder")
	}
	return Result.succeed(
		`{\n${Arr.join(
			Arr.map(entries, ([key, aim]) => `\t${keyText(key)}: ${aim}`),
			",\n"
		)}\n}`
	)
}

/** A property read of a space: the call's spec, and the space's aimed call it resolves to. */
type Reader = Readonly<{
	module: Module
	spec: ts.ObjectLiteralExpression
	call: ts.CallExpression
}>

/** The `aimed(...)` call a space argument is: written there, or a const bound to one. */
const aimedCallOf = (
	repo: Repo,
	module: Module,
	expression: ts.Expression
): Option.Option<readonly [Module, ts.CallExpression]> => {
	const node = bare(expression)
	if (
		ts.isCallExpression(node) &&
		ts.isIdentifier(node.expression) &&
		node.expression.text === "aimed"
	) {
		return Option.some([module, node])
	}
	if (ts.isIdentifier(node)) {
		return Option.flatMap(declaredOf(repo, module, node.text), (declared) =>
			declared.declaration.initializer === undefined
				? Option.none()
				: aimedCallOf(repo, declared.module, declared.declaration.initializer)
		)
	}
	return Option.none()
}

/** A named property assignment of an object literal. */
const assignmentOf = (
	literal: ts.ObjectLiteralExpression,
	name: string
): Option.Option<ts.PropertyAssignment> =>
	Arr.findFirst(
		literal.properties,
		(property): property is ts.PropertyAssignment =>
			ts.isPropertyAssignment(property) &&
			ts.isIdentifier(property.name) &&
			property.name.text === name
	)

/** A count an expression states: a numeral, or the length of a list it resolves to. */
const countOf = (repo: Repo, module: Module, expression: ts.Expression): Option.Option<number> => {
	const node = bare(expression)
	if (ts.isNumericLiteral(node)) {
		return Option.some(Number(Str.replaceAll("_", "")(node.text)))
	}
	if (ts.isPropertyAccessExpression(node) && node.name.text === "length") {
		return listedOf(repo, module, node.expression).pipe(
			Result.getSuccess,
			Option.map((listed) => listed.values.length),
			Option.orElse(() =>
				entriesOf(repo, module, node.expression).pipe(
					Result.getSuccess,
					Option.map((read) => read.entries.length)
				)
			)
		)
	}
	return Option.none()
}

/**
 * Whether a property's spec states what its aimed space now states: situations its aims' keys in order (a list that
 * resolves to them, or the aims' own situations mapped off them), and a steered budget of their count, or none stated.
 */
const restates = (
	repo: Repo,
	reader: Reader,
	keys: ReadonlyArray<string>,
	aimsName: Option.Option<string>
): boolean => {
	const situations = assignmentOf(reader.spec, "situations")
	if (Option.isNone(situations)) {
		return false
	}
	const stated = bare(situations.value.initializer)
	const listed = Result.getSuccess(listedOf(repo, reader.module, stated))
	const same =
		Option.match(listed, {
			onNone: () => false,
			onSome: (list) => Arr.makeEquivalence(Str.Equivalence)(list.values, keys)
		}) ||
		(ts.isCallExpression(stated) &&
			textOf(stated.expression) === "Arr.map" &&
			Option.exists(Arr.get(stated.arguments, 0), (first) =>
				Option.contains(aimsName, textOf(bare(first)))
			))
	const budget = Option.map(assignmentOf(reader.spec, "budget"), (assignment) =>
		bare(assignment.initializer)
	)
	const steered = Option.flatMap(budget, (literal) =>
		ts.isObjectLiteralExpression(literal) ? assignmentOf(literal, "steered") : Option.none()
	)
	const counted = Option.match(steered, {
		onNone: () => Option.isNone(budget),
		onSome: (assignment) =>
			Option.contains(countOf(repo, reader.module, assignment.initializer), keys.length)
	})
	return same && counted
}

/** The range of a property assignment with the comma after it, so deleting it leaves its object well formed. */
const assignmentRange = (module: Module, assignment: ts.ObjectLiteralElementLike): Edit => {
	const start = assignment.getFullStart()
	const after = Str.slice(assignment.end)(module.text)
	const comma = regex("^\\s*,").exec(after)
	return { start, end: assignment.end + (comma === null ? 0 : comma[0].length), text: "" }
}

/** The steered clause a budget block's `@derivation` restates: from `steered` to the paragraph's end. */
const steeredClause = regex("(?:[;,.]\\s+|^)(?:its\\s+)?steered[\\s,].*$")

/**
 * A budget block's lines that state the Budget type's facts (property.ts Budget), not the property's: its owner, the
 * property's search; its unit, cases; its scope, one run or search of the property.
 */
const genericOwner = regex("^@owner .*(?:property, its search|this property's search|'s property)$")
const genericUnit = regex("^@unit cases\\b")
const genericScope = regex("^@scope one (?:run|search) of (?:the|this) property\\b")

/** Whether a doc paragraph is one of a budget block's generic tags. */
const isGeneric = (paragraph: string): boolean =>
	genericOwner.test(paragraph) || genericUnit.test(paragraph) || genericScope.test(paragraph)

/** The paragraph a JSDoc's line opens: the line's body and every continuation line after it, and where it ends. */
const paragraphAt = (
	lines: ReadonlyArray<string>,
	at: number
): Readonly<{ bodies: ReadonlyArray<string>; next: number }> => {
	const bodies: Array<string> = [Option.getOrThrow(docLine(Arr.getUnsafe(lines, at))).body]
	let next = at + 1
	for (; next < lines.length; next += 1) {
		const line = Arr.getUnsafe(lines, next)
		const body = docLine(line)
		if (Option.isNone(body) || body.value.body === "" || endsParagraph(body.value.body, line)) {
			break
		}
		bodies.push(Str.trim(body.value.body))
	}
	return { bodies, next }
}

/**
 * A JSDoc's text with its `@derivation` paragraph's steered clause deleted (the whole paragraph where that is all it
 * states, and the block's `@limitKind` with it where no `@derivation` is left), and its generic tags deleted.
 */
const restatedDoc = (doc: string): string => {
	const lines = Str.split(doc, "\n")
	const width = Math.max(
		80,
		Arr.reduce(lines, 0, (most, each) => Math.max(most, each.length))
	)
	const out: Array<string> = []
	let derivations = 0
	let at = 0
	while (at < lines.length) {
		const line = Arr.getUnsafe(lines, at)
		const parsed = docLine(line)
		if (Option.isNone(parsed)) {
			out.push(line)
			at += 1
			continue
		}
		const paragraph = paragraphAt(lines, at)
		const joined = Arr.join(paragraph.bodies, " ")
		if (isGeneric(joined)) {
			at = paragraph.next
			continue
		}
		if (Str.startsWith("@derivation ")(joined)) {
			const rest = Str.trimEnd(
				Str.replace(steeredClause, "")(Str.slice("@derivation ".length)(joined))
			)
			if (rest !== "" && !Str.startsWith("steered")(rest)) {
				derivations += 1
				const rewrapped = wrapped(
					Arr.filter(Str.split(`@derivation ${rest}`, " "), Str.isNonEmpty),
					`${parsed.value.indent}* `,
					`${parsed.value.indent}*   `,
					width
				)
				for (const written of rewrapped) {
					out.push(written)
				}
			}
			at = paragraph.next
			continue
		}
		for (const kept of Arr.take(Arr.drop(lines, at), paragraph.next - at)) {
			out.push(kept)
		}
		at = paragraph.next
	}
	const kept =
		derivations > 0
			? out
			: Arr.filter(
					out,
					(line) => !Option.exists(docLine(line), (body) => body.body === "@limitKind derived")
				)
	return Arr.join(collapsed(kept), "\n")
}

/** Doc lines with no two blank `*` lines in a row, and none just before the comment's end. */
const collapsed = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
	Arr.filter(lines, (line, index) => {
		const blank = Option.exists(docLine(line), (body) => body.body === "")
		const next = Arr.get(lines, index + 1)
		return !(
			blank &&
			Option.exists(
				next,
				(after) =>
					Option.exists(docLine(after), (body) => body.body === "") || Str.trim(after) === "*/"
			)
		)
	})

/** The JSDoc before the top-level statement a node stands in, as a range of its module's text. */
const docOf = (
	module: Module,
	node: ts.Node
): Option.Option<Readonly<{ start: number; end: number }>> => {
	let at: ts.Node = node
	while (!ts.isSourceFile(at.parent)) {
		at = at.parent
	}
	const leading = Str.slice(at.getFullStart(), at.getStart(module.tree))(module.text)
	const opened = Str.lastIndexOf("/**")(leading)
	return Option.map(opened, (index) => ({
		start: at.getFullStart() + index,
		end:
			at.getFullStart() + Option.getOrElse(Str.lastIndexOf("*/")(leading), () => leading.length) + 2
	}))
}

const run = Effect.fn("codemod.aimed")(function* (input: {
	readonly repo: string
	readonly report: string
}) {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const repoDir = path.resolve(input.repo)
	const listed = yield* spawner.lines(
		ChildProcess.make("git", ["ls-files", "--", "*.ts"], { cwd: repoDir })
	)
	const parser = yield* Effect.acquireRelease(
		Effect.sync(() => openParser(repoDir)),
		(opened) => Effect.sync(() => opened.close())
	)
	const modules = new Map<string, Module>()
	for (const file of Arr.filter(listed, Str.isNonEmpty)) {
		const text = yield* fs.readFileString(path.join(repoDir, file))
		modules.set(file, { ...parser.parse(file, text), edits: [] })
	}
	const importsOf = (
		dir: string
	): Effect.Effect<Option.Option<readonly [string, Readonly<Record<string, string>>]>> =>
		Effect.gen(function* () {
			const manifest = path.join(repoDir, dir, "package.json")
			const read = yield* Effect.option(fs.readFileString(manifest))
			const parsed = read.pipe(
				Option.flatMap(manifestOf),
				Option.map((held) => held.imports)
			)
			if (Option.isSome(parsed)) {
				return Option.some([dir, parsed.value] as const)
			}
			return dir === "." || dir === "" ? Option.none() : yield* importsOf(path.dirname(dir))
		})
	const mapsByDir = new Map<
		string,
		Option.Option<readonly [string, Readonly<Record<string, string>>]>
	>()
	for (const file of modules.keys()) {
		const dir = path.dirname(file)
		if (!mapsByDir.has(dir)) {
			const imports = yield* importsOf(dir)
			mapsByDir.set(dir, imports)
		}
	}
	const repo: Repo = {
		modules,
		resolve: (from, specifier) => {
			if (Str.startsWith(".")(specifier)) {
				return Option.some(path.normalize(path.join(path.dirname(from), specifier)))
			}
			if (!Str.startsWith("#")(specifier)) {
				return Option.none()
			}
			return Option.fromUndefinedOr(mapsByDir.get(path.dirname(from))).pipe(
				Option.flatten,
				Option.flatMap(([dir, imports]) =>
					Arr.findFirst(Rec.toEntries(imports), ([pattern]) =>
						Str.endsWith("*")(pattern)
							? Str.startsWith(Str.slice(0, -1)(pattern))(specifier)
							: pattern === specifier
					).pipe(
						Option.map(([pattern, target]) =>
							path.normalize(
								path.join(
									dir,
									Str.endsWith("*")(pattern)
										? Str.replace("*", Str.slice(pattern.length - 1)(specifier))(target)
										: target
								)
							)
						)
					)
				)
			)
		}
	}
	const rows: Array<Row> = []
	const note = (module: Module, node: ts.Node, what: string) =>
		rows.push({ file: module.file, line: lineAt(module, node.getStart(module.tree)), what })

	/**
	 * Every property-like call that reads an aimed space: a call whose first argument is a space resolving to an aimed
	 * call and whose second is an object literal stating situations (property.explore and its kin, a helper's call).
	 */
	const readers = new Map<ts.CallExpression, Array<Reader>>()
	const aimedCalls: Array<readonly [Module, ts.CallExpression]> = []
	for (const module of modules.values()) {
		if (!Str.includes("aimed")(module.text) && !Str.includes("situations")(module.text)) {
			continue
		}
		const visit = (node: ts.Node): undefined => {
			if (ts.isCallExpression(node)) {
				if (
					ts.isIdentifier(node.expression) &&
					node.expression.text === "aimed" &&
					node.arguments.length === 2
				) {
					aimedCalls.push([module, node])
				}
				const [space, spec] = [Arr.get(node.arguments, 0), Arr.get(node.arguments, 1)]
				if (
					Option.isSome(space) &&
					Option.isSome(spec) &&
					ts.isObjectLiteralExpression(bare(spec.value))
				) {
					const literal = bare(spec.value)
					if (
						ts.isObjectLiteralExpression(literal) &&
						Option.isSome(assignmentOf(literal, "situations"))
					) {
						for (const [, call] of Option.toArray(aimedCallOf(repo, module, space.value))) {
							const known = readers.get(call) ?? []
							known.push({ module, spec: literal, call })
							readers.set(call, known)
						}
					}
				}
			}
			node.forEachChild(visit)
			return undefined
		}
		module.tree.forEachChild(visit)
	}

	const consumed: Array<Declared> = []
	const derivedReaders: Array<Reader> = []
	for (const [module, call] of aimedCalls) {
		const aims = Arr.getUnsafe(call.arguments, 1)
		const read = entriesOf(repo, module, aims)
		if (Result.isFailure(read)) {
			note(module, read.failure.node, `left: ${read.failure.why}`)
			continue
		}
		const record = recordOf(read.success.entries)
		if (Result.isFailure(record)) {
			note(module, call, `left: ${record.failure}`)
			continue
		}
		const keys = Arr.map(read.success.entries, ([key]) => key)
		const aimsName = Option.map(read.success.bound, (declared) => textOf(declared.declaration.name))
		const calledBy = readers.get(call) ?? []
		const derived =
			Arr.isReadonlyArrayNonEmpty(calledBy) &&
			Arr.every(calledBy, (reader) => restates(repo, reader, keys, aimsName))
		Option.match(read.success.bound, {
			onNone: () => {
				module.edits.push({
					start: aims.getStart(module.tree),
					end: aims.end,
					text: record.success
				})
			},
			onSome: (declared) => {
				const initializer = declared.declaration.initializer
				if (initializer !== undefined) {
					declared.module.edits.push({
						start: declared.declaration.name.end,
						end: initializer.end,
						text: ` = ${record.success}`
					})
				}
			}
		})
		if (!derived) {
			module.edits.push({
				start: call.expression.getStart(module.tree),
				end: call.expression.end,
				text: "steeredAt"
			})
			note(
				module,
				call,
				Arr.isReadonlyArrayNonEmpty(calledBy)
					? "steeredAt: a property it reads states situations or a steered budget its aims do not"
					: "steeredAt: no property found that reads it"
			)
			continue
		}
		for (const roster of read.success.rosters) {
			consumed.push(roster)
		}
		for (const reader of calledBy) {
			derivedReaders.push(reader)
			for (const situations of Option.toArray(assignmentOf(reader.spec, "situations"))) {
				reader.module.edits.push(assignmentRange(reader.module, situations))
			}
			for (const budget of Option.toArray(assignmentOf(reader.spec, "budget"))) {
				const literal = bare(budget.initializer)
				if (ts.isObjectLiteralExpression(literal)) {
					for (const steered of Option.toArray(assignmentOf(literal, "steered"))) {
						reader.module.edits.push(
							literal.properties.length === 1
								? assignmentRange(reader.module, budget)
								: assignmentRange(reader.module, steered)
						)
					}
				}
			}
			for (const doc of Option.toArray(docOf(reader.module, reader.spec))) {
				const text = Str.slice(doc.start, doc.end)(reader.module.text)
				const restated = restatedDoc(text)
				if (restated !== text) {
					reader.module.edits.push({ start: doc.start, end: doc.end, text: restated })
				}
			}
		}
		note(module, call, `aimed: ${calledBy.length} properties derive ${keys.length} situations`)
	}

	for (const module of modules.values()) {
		const writes = Arr.some(module.edits, (edit) => edit.text === "steeredAt")
		if (!writes) {
			continue
		}
		for (const statement of module.tree.statements) {
			if (
				ts.isImportDeclaration(statement) &&
				ts.isStringLiteral(statement.moduleSpecifier) &&
				(statement.moduleSpecifier.text === "@bjornpagen/testing/gen" ||
					statement.moduleSpecifier.text === "#gen.ts") &&
				statement.importClause?.namedBindings !== undefined &&
				ts.isNamedImports(statement.importClause.namedBindings)
			) {
				const bindings = statement.importClause.namedBindings
				if (!Arr.some(bindings.elements, (element) => element.name.text === "steeredAt")) {
					module.edits.push({
						start: bindings.elements.end,
						end: bindings.elements.end,
						text: ", steeredAt"
					})
				}
			}
		}
	}

	/** A roster no module reads once its maps and its properties' situations went: deleted, with its imports. */
	const rosterKeys = Arr.dedupeWith(
		consumed,
		(a, b) => a.module.file === b.module.file && a.declaration === b.declaration
	)
	for (const roster of rosterKeys) {
		const name = textOf(roster.declaration.name)
		const reads: Array<readonly [Module, ts.Identifier]> = []
		const imports: Array<readonly [Module, ts.ImportSpecifier]> = []
		for (const module of modules.values()) {
			if (!Str.includes(name)(module.text)) {
				continue
			}
			const visit = (node: ts.Node): undefined => {
				if (ts.isIdentifier(node) && node.text === name && node !== roster.declaration.name) {
					if (ts.isImportSpecifier(node.parent)) {
						imports.push([module, node.parent])
					} else if (
						!(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
						!ts.isPropertyAssignment(node.parent)
					) {
						const start = node.getStart(module.tree)
						const deleted = Arr.some(
							module.edits,
							(edit) => edit.text === "" && edit.start <= start && node.end <= edit.end
						)
						const rewritten = Arr.some(
							module.edits,
							(edit) => edit.text !== "" && edit.start <= start && node.end <= edit.end
						)
						if (!deleted && !rewritten) {
							reads.push([module, node])
						}
					}
				}
				node.forEachChild(visit)
				return undefined
			}
			module.tree.forEachChild(visit)
		}
		if (Arr.isReadonlyArrayNonEmpty(reads)) {
			continue
		}
		const statement = roster.declaration.parent.parent
		if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1) {
			roster.module.edits.push({ start: statement.getFullStart(), end: statement.end, text: "" })
			note(roster.module, statement, `deleted the roster ${name}`)
		}
		for (const [module, specifier] of imports) {
			const named = specifier.parent
			const clause = named.parent
			const whole =
				ts.isNamedImports(named) &&
				named.elements.length === 1 &&
				ts.isImportClause(clause) &&
				clause.name === undefined
			module.edits.push(
				whole
					? { start: clause.parent.getFullStart(), end: clause.parent.end, text: "" }
					: assignmentLikeRange(module, specifier)
			)
		}
	}

	for (const module of modules.values()) {
		if (!Arr.isReadonlyArrayNonEmpty(module.edits)) {
			continue
		}
		const deduped = Arr.dedupeWith(
			module.edits,
			(a, b) => a.start === b.start && a.end === b.end && a.text === b.text
		)
		const ordered = Arr.sort(
			deduped,
			Order.mapInput(Order.Number, (edit: Edit) => edit.start)
		)
		const overlapping = Arr.some(
			ordered,
			(edit, index) => index > 0 && Arr.getUnsafe(ordered, index - 1).end > edit.start
		)
		if (overlapping) {
			rows.push({ file: module.file, line: 0, what: "left: overlapping edits, written by hand" })
			continue
		}
		yield* fs.writeFileString(path.join(repoDir, module.file), applied(module.text, ordered))
	}
	yield* fs.writeFileString(
		path.resolve(input.report),
		`${Arr.join(
			[
				"file\tline\twhat",
				...Arr.map(
					rows,
					(row) => `${row.file}\t${row.line}\t${Str.replaceAll("\t", " ")(row.what)}`
				)
			],
			"\n"
		)}\n`
	)
	const count = (prefix: string) =>
		Arr.filter(rows, (row) => Str.startsWith(prefix)(row.what)).length
	yield* Console.log(
		`aimed: ${count("aimed:")} spaces aimed, ${derivedReaders.length} properties derive their situations and steered budget; ${count("steeredAt:")} steered at some situations; ${count("deleted")} rosters deleted; ${count("left:")} left for a person; report ${path.resolve(input.report)}`
	)
}, Effect.scoped)

/** An import specifier's range with its comma, so deleting it leaves its import list well formed. */
const assignmentLikeRange = (module: Module, specifier: ts.ImportSpecifier): Edit => {
	const start = specifier.getFullStart()
	const after = Str.slice(specifier.end)(module.text)
	const comma = regex("^\\s*,").exec(after)
	return { start, end: specifier.end + (comma === null ? 0 : comma[0].length), text: "" }
}

const aimedCommand = Command.make(
	"aimed",
	{ repo: Flag.String("repo"), report: Flag.String("report") },
	run
)

NodeRuntime.runMain(
	Command.run(aimedCommand, { version: "source" }).pipe(Effect.provide(NodeServices.layer))
)
