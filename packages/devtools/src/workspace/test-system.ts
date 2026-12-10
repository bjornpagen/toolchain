import { MODULE_RULES } from "@bjornpagen/testing/oxlint"
import { CONFIG_FILE, includes, isUnsupportedGlob } from "@bjornpagen/testing/runner/include"
import { TEST_SUFFIXES } from "@bjornpagen/testing/scope"
import {
	Array as Arr,
	Effect,
	Option,
	Order,
	Record,
	Result,
	Schema,
	type Scope,
	String as Str
} from "effect"
import * as ts from "typescript/ast"
import type { API } from "typescript/sync"
import type { PackName } from "#config.ts"
import { DevtoolFailure, failureFrom } from "#shared/devtool.ts"
import { jsonTreeOf, memberOf } from "#shared/jsonc.ts"
import { nativeSession, syntaxOf } from "#shared/native-api.ts"
import { TEST_SYSTEM_RULES, type TestSystemRule, type WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The workspace gate's checks of the test system, over the repository's file list, the files they read, each read once
 * by what its name makes it (ReadFile), the Vitest runs its package scripts start, and the overrides of every oxlint
 * configuration of its own: the toolchain's runner is the one test runner and the case is its unit of parallelism, so no file of the
 * repository configures another runner, splits a test module into numbered shards, asks a runner for fewer workers,
 * keeps a plant, or is a test module no runner runs, and no override holds a test module to less than its shape. The
 * rules of the properties pack (another runner's configuration, a shard) hold a repository once its tests are
 * properties; the core's (a worker flag, a plant, a test module neither a runner config's include nor a Vitest run
 * reaches) hold every repository.
 */

/** A package script: its name, its command, and the line of its manifest its name is written on. */
type Script = Readonly<{ name: string; command: string; line: number }>

/** A command a file runs, and the line it is written on. */
type Command = Readonly<{ line: number; command: string }>

/** What a Vitest configuration reaches from its run's root, as Vitest globs its test files (globTestFiles): the globs
 * it includes, and those it excludes. */
type Reach = Readonly<{ include: ReadonlyArray<string>; exclude: ReadonlyArray<string> }>

/**
 * A file a check reads, read once by what its name makes it: a package manifest, as its scripts; lefthook's
 * configuration or a shell script, as its commands, every line but a comment; a Vite configuration, as the line of the
 * first mark that makes it Vitest's, none where nothing does, and what it reaches as a Vitest run's configuration; a
 * file Vitest's own configurations are named as, as what it reaches; and a runner config (test.config.ts), as the
 * globs of its include. What a configuration reaches is the reason the gate cannot read it where it cannot, which
 * fails the gate only where a run takes it.
 */
type ReadFile =
	| Readonly<{ kind: "manifest"; path: string; scripts: ReadonlyArray<Script> }>
	| Readonly<{ kind: "commands"; path: string; commands: ReadonlyArray<Command> }>
	| Readonly<{
			kind: "vite-config"
			path: string
			vitest: Option.Option<number>
			reach: Result.Result<Reach, string>
	  }>
	| Readonly<{ kind: "vitest-config"; path: string; reach: Result.Result<Reach, string> }>
	| Readonly<{ kind: "runner-config"; path: string; include: ReadonlyArray<string> }>

/** What a file is read as. */
type ReadKind = ReadFile["kind"]

/**
 * A Vitest run a package script starts, as Vitest places it (cli-api.js resolveConfig, globTestFiles): its root, the
 * directory of the script's manifest, where pnpm runs a script and Vitest takes the directory it runs in as its root,
 * from which its configuration's globs and its filters are read; what its configuration reaches; and the filters its
 * positional words narrow it to, none where it runs every file it reaches.
 */
type VitestRun = Readonly<{ root: string; reach: Reach; filters: ReadonlyArray<string> }>

/** An oxlint configuration of the repository's own as the gates read it, as oxlint resolves it (core-lint.ts
 * JudgedConfiguration, the gate's one reading of every configuration): its file, absolute, and each of its overrides,
 * with the files it holds and its rules, each by the name oxlint gives it. */
type LintOverrides = Readonly<{
	file: string
	overrides: ReadonlyArray<
		Readonly<{ files: ReadonlyArray<string>; resolved: Readonly<Record<string, unknown>> }>
	>
}>

/**
 * A repository as the checks read it: its root, every file git shows by its path from the root, the files a check
 * reads and the Vitest runs its package scripts start (readFilesOf), and its oxlint configurations (LintOverrides).
 */
type Tree = Readonly<{
	root: string
	files: ReadonlyArray<string>
	read: ReadonlyArray<ReadFile>
	runs: ReadonlyArray<VitestRun>
	lint: ReadonlyArray<LintOverrides>
}>

const baseNameOf = (path: string): string => Arr.lastNonEmpty(Str.split("/")(path))

/** The words of a Vitest configuration's name that follow `vitest` in it, any one of which makes it one. */
const VITEST_CONFIG_WORDS: ReadonlyArray<string> = ["config", "workspace"]

/** Whether a file is Vitest's own configuration by its name: among the name's dot-separated words, `vitest` and, after
 * it, `config` or `workspace`; so vitest.config.ts, vitest.workspace.ts, vitest.unit.config.ts and
 * quarantine.vitest.config.ts all are, and vitest.setup.ts and vitest0.ts are not. */
const isVitestConfigName = (name: string): boolean => {
	const words = Str.split(".")(name)
	return Option.exists(
		Arr.findFirstIndex(words, (word) => word === "vitest"),
		(at) => Arr.some(Arr.drop(words, at + 1), (word) => Arr.contains(VITEST_CONFIG_WORDS, word))
	)
}

/** What each kind of file a check reads is named: package.json is a manifest, lefthook's configuration and a shell
 * script hold commands, a name beginning `vite.config.` is Vite's configuration, a name Vitest's own configurations
 * are given is Vitest's (isVitestConfigName), and test.config.ts is a runner's. */
const READ_KINDS: ReadonlyArray<readonly [kind: ReadKind, named: (name: string) => boolean]> = [
	["manifest", (name) => name === "package.json"],
	[
		"commands",
		(name) => name === "lefthook.yml" || name === "lefthook.yaml" || Str.endsWith(".sh")(name)
	],
	["vite-config", Str.startsWith("vite.config.")],
	["vitest-config", isVitestConfigName],
	["runner-config", (name) => name === CONFIG_FILE]
]

/** What a file is read as, by its name; none for a file no check reads. */
const readKindOf = (path: string): Option.Option<ReadKind> =>
	Option.map(
		Arr.findFirst(READ_KINDS, ([, named]) => named(baseNameOf(path))),
		([kind]) => kind
	)

/** The flags that tell a test runner how many workers to run, or to run its files one at a time, as its CLI lists them:
 * a command may spell each in camelCase or kebab-case, negated with `no-` or not, and flagNameOf reads every spelling
 * as one name. */
export const WORKER_FLAGS: ReadonlyArray<string> = [
	"--maxWorkers",
	"--minWorkers",
	"--no-file-parallelism",
	"--fileParallelism",
	"--runInBand",
	"--threads",
	"--no-threads",
	"--singleThread",
	"--singleFork"
]

/** The flag prefixes of a test runner's pool, every one of which picks or sizes its workers: `--pool`, `--poolOptions…`. */
export const WORKER_FLAG_PREFIXES: ReadonlyArray<string> = ["--pool"]

/** The directory a plant's patch lies under, at any depth. */
export const PLANTS_DIRECTORY = "plants"

/** The directory whose every file is a plant's: grizzle's test tree's. */
export const TEST_PLANTS = "test/plants/"

/** The package scripts that ran or checked plants: `plants`, and every `plants:` script. */
export const PLANT_SCRIPT = "plants"

/** A word's flag, the word before any `=`: `--maxWorkers` of `--maxWorkers=2`. */
const flagOf = (word: string): string => Arr.headNonEmpty(Str.split("=")(word))

/** A word's flag name, read as a runner's CLI reads its flags: the flag past its `--`, its hyphens dropped and
 * lowercased, so `--max-workers=2`, `--maxWorkers` and `--maxworkers` are one name, `maxworkers`; none for a word that
 * is no long flag. */
const flagNameOf = (word: string): Option.Option<string> =>
	Str.startsWith("--")(word)
		? Option.some(Str.toLowerCase(Str.replaceAll("-", "")(Str.slice(2)(flagOf(word)))))
		: Option.none()

/** The flag names of WORKER_FLAGS. */
const WORKER_NAMES: ReadonlySet<string> = new Set(
	Arr.flatMap(WORKER_FLAGS, (flag) => Option.toArray(flagNameOf(flag)))
)

/** The flag names of WORKER_FLAG_PREFIXES. */
const WORKER_PREFIX_NAMES: ReadonlyArray<string> = Arr.flatMap(WORKER_FLAG_PREFIXES, (flag) =>
	Option.toArray(flagNameOf(flag))
)

/** Whether a word is a worker flag: its flag name is one of WORKER_FLAGS's, or begins with one of
 * WORKER_FLAG_PREFIXES's. */
const isWorkerFlag = (word: string): boolean =>
	Option.exists(
		flagNameOf(word),
		(name) =>
			WORKER_NAMES.has(name) ||
			Arr.some(WORKER_PREFIX_NAMES, (prefix) => Str.startsWith(prefix)(name))
	)

/** The characters that end a word of a command: white space, a line's carriage return, quotes, and the punctuation a
 * shell or YAML parts words with. */
const WORD_ENDS: ReadonlySet<string> = new Set([
	" ",
	"\t",
	"\r",
	"\n",
	'"',
	"'",
	"`",
	";",
	"|",
	"&",
	"(",
	")",
	"[",
	"]",
	"{",
	"}",
	",",
	"<",
	">"
])

/** The characters that part a command into the simple commands a shell runs one after another or at once: `;`, `|`,
 * `&` and a line's end. */
const COMMAND_ENDS: ReadonlySet<string> = new Set([";", "|", "&", "\n"])

/** A text's parts, read in one pass: each run of characters between ends, none empty. */
const partsOf = (ends: ReadonlySet<string>, text: string): ReadonlyArray<string> => {
	const parts: Array<string> = []
	let part = ""
	for (const character of text) {
		if (ends.has(character)) {
			if (part !== "") {
				parts.push(part)
			}
			part = ""
		} else {
			part = `${part}${character}`
		}
	}
	return part === "" ? parts : [...parts, part]
}

/** A command's words: its parts between word ends. */
const wordsOf = (command: string): ReadonlyArray<string> => partsOf(WORD_ENDS, command)

/** The 1-based line of a text that an offset into it lies on. */
const lineAt = (text: string, offset: number): number =>
	Str.split("\n")(Str.slice(0, offset)(text)).length

/** The commands of lefthook's configuration or of a shell script: every line but a comment, each with its 1-based line.
 * A line's carriage return is a word end, so a file written with CRLF reads as one written with LF. */
const commandLinesOf = (text: string): ReadonlyArray<Command> =>
	Arr.filterMap(Str.split("\n")(text), (command, at): Result.Result<Command, void> =>
		Str.startsWith("#")(Str.trim(command))
			? Result.failVoid
			: Result.succeed({ line: at + 1, command })
	)

/** A manifest's top, as far as it is read: an object. */
const ObjectNode = Schema.Struct({ type: Schema.Literal("object") })

/** A manifest's `scripts` member as its tree holds it: an object, each of whose properties is a string key, at its
 * offset, and a string command. */
const ScriptsNode = Schema.Struct({
	type: Schema.Literal("object"),
	children: Schema.Array(
		Schema.Struct({
			children: Schema.Tuple([
				Schema.Struct({
					type: Schema.Literal("string"),
					value: Schema.String,
					offset: Schema.Finite
				}),
				Schema.Struct({ type: Schema.Literal("string"), value: Schema.String })
			])
		})
	)
})

/** A package manifest, read as Node reads the file, as its scripts, each at the line its name is written on: a manifest
 * that is no JSON object, or whose `scripts` is no object of string commands, fails the gate, so no manifest's scripts
 * go unread. */
const manifestOf = (path: string, text: string): Effect.Effect<ReadFile, DevtoolFailure> =>
	Effect.gen(function* () {
		const tree = yield* jsonTreeOf(path, text)
		yield* Schema.decodeUnknownEffect(ObjectNode)(tree).pipe(
			Effect.mapError(failureFrom(`${path} is no JSON object`))
		)
		const scripts = yield* Option.match(memberOf(tree, "scripts"), {
			onNone: () => Effect.succeed<ReadonlyArray<Script>>([]),
			onSome: (node) =>
				Schema.decodeUnknownEffect(ScriptsNode)(node).pipe(
					Effect.mapBoth({
						onSuccess: (decoded) =>
							Arr.map(decoded.children, ({ children: [name, command] }): Script => ({
								name: name.value,
								command: command.value,
								line: lineAt(text, name.offset)
							})),
						onFailure: failureFrom(
							`${path} holds a scripts member that is no object of string commands`
						)
					})
				)
		})
		return { kind: "manifest", path, scripts }
	})

/** Whether a module specifier names Vitest or one of its entries: `vitest`, `vitest/config`. */
const isVitestModule = (specifier: string): boolean =>
	specifier === "vitest" || Str.startsWith("vitest/")(specifier)

/** A configuration's member at its top: every member of an object literal but a spread, whose object's members are the
 * configuration's own. */
type Member = Exclude<ts.ObjectLiteralElementLike, ts.SpreadAssignment>

/** The module Vitest exports its configuration's defaults from, `configDefaults`, whose include and exclude are the
 * lists Vitest reads where a configuration states none (DEFAULT_REACH): vitest/config alone, since the runner's entry,
 * `vitest`, exports none, and a configuration importing it from there reads undefined. */
const DEFAULTS_MODULES: ReadonlyArray<string> = ["vitest/config"]

/** What a module's top names that a configuration's lists may read: what each name it declares holds (a variable's
 * initializer, or a function declaration), and each name it imports Vitest's `configDefaults` as from DEFAULTS_MODULES,
 * under its own name or another, by a value import: a type-only one is erased when Vite loads the configuration. */
type Declared = Readonly<{ held: ReadonlyMap<string, ts.Node>; defaults: ReadonlySet<string> }>

const declaredOf = (tree: ts.SourceFile): Declared => ({
	held: new Map(
		Arr.flatMap(tree.statements, (statement): ReadonlyArray<readonly [string, ts.Node]> => {
			if (ts.isVariableStatement(statement)) {
				return Arr.filterMap(
					statement.declarationList.declarations,
					(declaration): Result.Result<readonly [string, ts.Node], void> =>
						ts.isIdentifier(declaration.name) && declaration.initializer !== undefined
							? Result.succeed([declaration.name.text, declaration.initializer])
							: Result.failVoid
				)
			}
			return ts.isFunctionDeclaration(statement) && statement.name !== undefined
				? [[statement.name.text, statement]]
				: []
		})
	),
	defaults: new Set(
		Arr.flatMap(tree.statements, (statement): ReadonlyArray<string> => {
			const bindings = ts.isImportDeclaration(statement)
				? statement.importClause?.namedBindings
				: undefined
			return ts.isImportDeclaration(statement) &&
				ts.isStringLiteral(statement.moduleSpecifier) &&
				Arr.contains(DEFAULTS_MODULES, statement.moduleSpecifier.text) &&
				statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword &&
				bindings !== undefined &&
				ts.isNamedImports(bindings)
				? Arr.filterMap(bindings.elements, (element): Result.Result<string, void> =>
						!element.isTypeOnly && (element.propertyName ?? element.name).text === "configDefaults"
							? Result.succeed(element.name.text)
							: Result.failVoid
					)
				: []
		})
	)
})

/** What a name declared at a module's top holds, and the names followed to reach it, this one among them: none for a
 * node that is no name, a name followed already, which names itself through another, or one the top declares not. */
const heldOf = (
	declared: Declared,
	followed: ReadonlySet<string>,
	node: ts.Node
): Option.Option<readonly [held: ts.Node, followed: ReadonlySet<string>]> =>
	ts.isIdentifier(node) && !followed.has(node.text)
		? Option.fromUndefinedOr(declared.held.get(node.text)).pipe(
				Option.map((held) => [held, new Set([...followed, node.text])] as const)
			)
		: Option.none()

/** The expressions a function's body returns: each `return`'s, at any depth of its statements but within no function
 * of its own. */
const returnsOf = (node: ts.Node): ReadonlyArray<ts.Expression> => {
	if (ts.isReturnStatement(node)) {
		return Option.toArray(Option.fromUndefinedOr(node.expression))
	}
	return ts.isFunctionLikeDeclaration(node)
		? []
		: Arr.flatMap(Arr.fromIterable(node.childrenIter()), returnsOf)
}

/** The builders a configuration's module calls with the configuration it builds, whose arguments' members are its own:
 * Vite's and Vitest's `defineConfig` and `defineProject`, the testing library's `defineTestConfig` and the runner's
 * `defineRunner`. */
const BUILDERS: ReadonlyArray<string> = [
	"defineConfig",
	"defineProject",
	"defineTestConfig",
	"defineRunner"
]

/** The members at the top of a configuration as far as its syntax says, and where it says not which members the
 * configuration holds, each a reason only running the module knows them there. */
type Members = Readonly<{ members: ReadonlyArray<Member>; unsaid: ReadonlyArray<string> }>

/** Members the syntax states, none unsaid. */
const saidMembers = (members: ReadonlyArray<Member>): Members => ({ members, unsaid: [] })

/** The members of a configuration's parts, together. */
const joinedMembers = (parts: ReadonlyArray<Members>): Members => ({
	members: Arr.flatMap(parts, (part) => part.members),
	unsaid: Arr.flatMap(parts, (part) => part.unsaid)
})

/** The members of parts the syntax says not which of the configuration holds: all of them, and why. */
const unsaidMembers = (why: string, parts: ReadonlyArray<Members>): Members => {
	const joined = joinedMembers(parts)
	return { members: joined.members, unsaid: [why, ...joined.unsaid] }
}

/** What a function's block returns: its one `return`'s members, or every return's, unsaid, where it has none or
 * several. */
const returnedOf = (returned: ReadonlyArray<Members>): Members =>
	returned.length === 1
		? joinedMembers(returned)
		: unsaidMembers("a function returning it by no single return builds it", returned)

/**
 * The members at the top of the configuration an expression evaluates to, as far as its syntax says: an object
 * literal's own and those of each object it spreads; through parentheses, `as`, `satisfies`, `!`, a type assertion and
 * `await`; a builder's arguments (BUILDERS); what a function returns, its expression body or its block's one `return`;
 * and what a name declared at the module's top holds (heldOf). Every argument of another call, both branches of a
 * conditional and each `return` of a block of several are read too, as a Vite configuration's marks take them, but
 * unsaid, as is a name the module's top declares not: only running the module knows which members it holds there.
 */
const membersOf = (declared: Declared, followed: ReadonlySet<string>, node: ts.Node): Members => {
	const of = (inner: ts.Node): Members => membersOf(declared, followed, inner)
	if (ts.isObjectLiteralExpression(node)) {
		return joinedMembers(
			Arr.map(node.properties, (member) =>
				ts.isSpreadAssignment(member) ? of(member.expression) : saidMembers([member])
			)
		)
	}
	if (
		ts.isParenthesizedExpression(node) ||
		ts.isAsExpression(node) ||
		ts.isSatisfiesExpression(node) ||
		ts.isNonNullExpression(node) ||
		ts.isTypeAssertion(node) ||
		ts.isAwaitExpression(node)
	) {
		return of(node.expression)
	}
	if (ts.isCallExpression(node)) {
		const read = Arr.map(node.arguments, of)
		return ts.isIdentifier(node.expression) && Arr.contains(BUILDERS, node.expression.text)
			? joinedMembers(read)
			: unsaidMembers("a call of no configuration builder builds it", read)
	}
	if (ts.isConditionalExpression(node)) {
		return unsaidMembers("a conditional chooses it", [of(node.whenTrue), of(node.whenFalse)])
	}
	if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) {
		return Option.match(Option.fromUndefinedOr(node.body), {
			onNone: () => unsaidMembers("a function without a body builds it", []),
			onSome: (body) => (ts.isBlock(body) ? returnedOf(Arr.map(returnsOf(body), of)) : of(body))
		})
	}
	return Option.match(heldOf(declared, followed, node), {
		onNone: () => unsaidMembers("a name the module's top declares not holds it", []),
		onSome: ([held, names]) => membersOf(declared, names, held)
	})
}

/** Whether a member's name is the one given, as an identifier, a string literal or a shorthand spells it. */
const isNamed =
	(text: string) =>
	(name: ts.PropertyName): boolean =>
		(ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === text

/** Whether a member's name is `test`. */
const isTestName = isNamed("test")

/**
 * Where a Vite configuration is Vitest's, by the position each mark starts at: a reference to Vitest's types, an import
 * or a re-export from Vitest or one of its entries, and a `test` member at the top of the configuration the module
 * exports (membersOf, every member it reads, said or not); a plugin's own options lie below the top and are never
 * read.
 */
const vitestMarksOf = (tree: ts.SourceFile): ReadonlyArray<number> => {
	const declared = declaredOf(tree)
	return [
		...Arr.filterMap(tree.typeReferenceDirectives, (reference): Result.Result<number, void> =>
			isVitestModule(reference.fileName) ? Result.succeed(reference.pos) : Result.failVoid
		),
		...Arr.flatMap(tree.statements, (statement): ReadonlyArray<number> => {
			if (
				(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
				statement.moduleSpecifier !== undefined &&
				ts.isStringLiteral(statement.moduleSpecifier) &&
				isVitestModule(statement.moduleSpecifier.text)
			) {
				return [statement.getStart(tree)]
			}
			return ts.isExportAssignment(statement)
				? Arr.filterMap(
						membersOf(declared, new Set(), statement.expression).members,
						(member): Result.Result<number, void> =>
							isTestName(member.name) ? Result.succeed(member.name.getStart(tree)) : Result.failVoid
					)
				: []
		})
	]
}

/** The 1-based line of a Vite configuration's first mark that makes it Vitest's; none where nothing does. */
const vitestLineOf = (tree: ts.SourceFile): Option.Option<number> =>
	Option.map(
		Arr.head(Arr.sort(vitestMarksOf(tree), Order.Number)),
		(position) => tree.getLineAndCharacterOfPosition(position).line + 1
	)

/** A configuration's member of the name given, the last where it states several, as an object literal keeps its
 * last. */
const lastNamed = (members: ReadonlyArray<Member>, name: string): Option.Option<Member> =>
	Arr.findLast(members, (member) => isNamed(name)(member.name))

/** A member's value as its syntax states it: a property's initializer, or a shorthand's name; why the gate cannot read
 * it where the member is a getter or a method. */
const valueOf = (member: Member, name: string): Result.Result<ts.Node, string> => {
	if (ts.isPropertyAssignment(member)) {
		return Result.succeed(member.initializer)
	}
	return ts.isShorthandPropertyAssignment(member)
		? Result.succeed(member.name)
		: Result.fail(`its ${name} is no property`)
}

/** Vitest's default list a node reads, `<configDefaults>.include` or `.exclude` of a name the module imports Vitest's
 * `configDefaults` as (Declared's defaults): the include and exclude Vitest reads where a configuration states none,
 * as the gate takes them (DEFAULT_REACH); none for any other node. */
const defaultListOf = (declared: Declared, node: ts.Node): Option.Option<ReadonlyArray<string>> =>
	ts.isPropertyAccessExpression(node) &&
	ts.isIdentifier(node.expression) &&
	declared.defaults.has(node.expression.text)
		? node.name.text === "include"
			? Option.some(DEFAULT_REACH.include)
			: node.name.text === "exclude"
				? Option.some(DEFAULT_REACH.exclude)
				: Option.none()
		: Option.none()

/** The globs a list of a configuration, its include or another, states: an array, each element a string literal or
 * the globs of an array it spreads, through parentheses, `as`, `satisfies`, `!`, a type assertion, what a name
 * declared at the module's top holds (heldOf) and Vitest's own default list, the include or exclude of its
 * `configDefaults` as the module imports it (defaultListOf); why the gate cannot read them where the value is anything
 * else, which only running the module knows. */
const globsOf = (
	declared: Declared,
	followed: ReadonlySet<string>,
	node: ts.Node,
	name: string
): Result.Result<ReadonlyArray<string>, string> => {
	const of = (inner: ts.Node): Result.Result<ReadonlyArray<string>, string> =>
		globsOf(declared, followed, inner, name)
	if (ts.isArrayLiteralExpression(node)) {
		return Result.map(
			Result.all(
				Arr.map(node.elements, (element): Result.Result<ReadonlyArray<string>, string> => {
					if (ts.isStringLiteral(element) || ts.isNoSubstitutionTemplateLiteral(element)) {
						return Result.succeed([element.text])
					}
					return ts.isSpreadElement(element)
						? of(element.expression)
						: Result.fail(`an element of its ${name} is no string literal`)
				})
			),
			Arr.flatten
		)
	}
	if (
		ts.isParenthesizedExpression(node) ||
		ts.isAsExpression(node) ||
		ts.isSatisfiesExpression(node) ||
		ts.isNonNullExpression(node) ||
		ts.isTypeAssertion(node)
	) {
		return of(node.expression)
	}
	const defaultList = defaultListOf(declared, node)
	if (Option.isSome(defaultList)) {
		return Result.succeed(defaultList.value)
	}
	return Option.match(heldOf(declared, followed, node), {
		onNone: () =>
			Result.fail(
				`its ${name} is neither an array nor a name the module's top declares holding one`
			),
		onSome: ([held, names]) => globsOf(declared, names, held, name)
	})
}

/** The globs a member of a configuration states (valueOf, globsOf), or why the gate cannot read them. */
const memberGlobsOf = (
	declared: Declared,
	member: Member,
	name: string
): Result.Result<ReadonlyArray<string>, string> =>
	Result.flatMap(valueOf(member, name), (value) => globsOf(declared, new Set(), value, name))

/** Members as their syntax states them all, or the first reason it says not which the configuration holds. */
const saidOf = (read: Members): Result.Result<ReadonlyArray<Member>, string> =>
	Option.match(Arr.head(read.unsaid), {
		onNone: () => Result.succeed(read.members),
		onSome: (why) => Result.fail(`its configuration is not all its syntax states: ${why}`)
	})

/** The members at the top of the configuration a module's default export builds, each one its syntax states (membersOf,
 * saidOf); why the gate cannot read them where the module exports none, or its syntax says not which it holds. */
const exportedOf = (
	tree: ts.SourceFile,
	declared: Declared
): Result.Result<ReadonlyArray<Member>, string> =>
	Option.match(Arr.findFirst(tree.statements, ts.isExportAssignment), {
		onNone: () => Result.fail("it has no default export"),
		onSome: (statement) => saidOf(membersOf(declared, new Set(), statement.expression))
	})

/**
 * A runner config's include as its syntax states it: the `include` member at the top of the configuration its default
 * export builds (exportedOf: `export default defineRunner({ include: [...] })`), the last where it states several, its
 * globs read by globsOf; why the gate cannot read it where the configuration holds none, or one it would have to run
 * the module to know.
 */
const includeOf = (tree: ts.SourceFile): Result.Result<ReadonlyArray<string>, string> => {
	const declared = declaredOf(tree)
	return Result.flatMap(exportedOf(tree, declared), (members) =>
		Option.match(lastNamed(members, "include"), {
			onNone: () => Result.fail("its default export's configuration holds no include"),
			onSome: (member) => memberGlobsOf(declared, member, "include")
		})
	)
}

/** Globs the runner's include grammar reads (runner/include.ts), every one of `*` and `**` alone; why the gate cannot
 * read them where one uses syntax beyond, which the runner refuses and the gate matches not. */
const supportedOf = (globs: ReadonlyArray<string>): Result.Result<ReadonlyArray<string>, string> =>
	Option.match(Arr.findFirst(globs, isUnsupportedGlob), {
		onNone: () => Result.succeed(globs),
		onSome: (glob) =>
			Result.fail(
				`its glob ${glob} uses syntax beyond * and **, which the runner's include grammar refuses`
			)
	})

/** A runner config's include as the runner takes it (supportedOf), or why the runner refuses it. */
const runnerIncludeOf = (tree: ts.SourceFile): Result.Result<ReadonlyArray<string>, string> =>
	Result.flatMap(includeOf(tree), supportedOf)

/** The members that place what a Vitest configuration reaches where its include says not: another root or test
 * directory, and projects, each with an include of its own. */
const PLACING_MEMBERS: ReadonlyArray<string> = ["root", "dir", "projects", "workspace"]

/** A configuration's members where none places what a run reaches elsewhere (PLACING_MEMBERS); why the gate cannot
 * read it where one does. */
const unplacedOf = (
	members: ReadonlyArray<Member>,
	where: string
): Result.Result<ReadonlyArray<Member>, string> =>
	Option.match(
		Arr.findFirst(PLACING_MEMBERS, (name) => Option.isSome(lastNamed(members, name))),
		{
			onNone: () => Result.succeed(members),
			onSome: (name) =>
				Result.fail(
					`it states ${name} ${where}, which places what a run reaches where its include says not`
				)
		}
	)

/** What Vitest reaches where its configuration states no include: of its default include, every test module the gate
 * judges (TEST_SUFFIXES), and no exclude but its default's node_modules and .git, which hold none it judges. */
const DEFAULT_REACH: Reach = {
	include: Arr.map(TEST_SUFFIXES, (suffix) => `**/*${suffix}`),
	exclude: []
}

/** A configuration's globs of the name given (memberGlobsOf), those given where it states none. */
const listOf = (
	declared: Declared,
	members: ReadonlyArray<Member>,
	name: string,
	otherwise: ReadonlyArray<string>
): Result.Result<ReadonlyArray<string>, string> =>
	Option.match(lastNamed(members, name), {
		onNone: () => Result.succeed(otherwise),
		onSome: (member) => memberGlobsOf(declared, member, name)
	})

/** What a Vitest configuration's test block reaches: its include, Vitest's default where it states none, and its
 * exclude. */
const blockReachOf = (
	declared: Declared,
	block: ReadonlyArray<Member>
): Result.Result<Reach, string> =>
	Result.map(
		Result.all([
			listOf(declared, block, "include", DEFAULT_REACH.include),
			listOf(declared, block, "exclude", [])
		]),
		([include, exclude]): Reach => ({ include, exclude })
	)

/** What a configuration of the testing library's reaches (vitest/config.ts defineTestConfig): its include, its guided
 * files and its small-stack files, each a project of the configuration it builds, and no exclude. */
const libraryReachOf = (
	declared: Declared,
	top: ReadonlyArray<Member>
): Result.Result<Reach, string> =>
	Result.map(
		Result.all([
			listOf(declared, top, "include", []),
			listOf(declared, top, "guided", []),
			listOf(declared, top, "smallStack", [])
		]),
		(lists): Reach => ({ include: Arr.flatten(lists), exclude: [] })
	)

/**
 * What a Vitest configuration reaches, as Vitest reads the configuration its default export builds (exportedOf): its
 * test block's, the last `test` member at its top (blockReachOf); else, for a configuration of the testing library's,
 * which states its include at its top, its lists' (libraryReachOf); else Vitest's defaults; each glob one the runner's
 * include grammar reads (supportedOf). Why the gate cannot read it where its syntax says not which members it holds,
 * or where it places what a run reaches elsewhere (PLACING_MEMBERS), at its top or in its test block.
 */
const reachOf = (tree: ts.SourceFile): Result.Result<Reach, string> => {
	const declared = declaredOf(tree)
	return exportedOf(tree, declared).pipe(
		Result.flatMap((top) => unplacedOf(top, "at its top")),
		Result.flatMap((top) =>
			Option.match(lastNamed(top, "test"), {
				onSome: (test) =>
					valueOf(test, "test").pipe(
						Result.flatMap((value) => saidOf(membersOf(declared, new Set(), value))),
						Result.flatMap((block) => unplacedOf(block, "in its test block")),
						Result.flatMap((block) => blockReachOf(declared, block))
					),
				onNone: () =>
					Option.isSome(lastNamed(top, "include"))
						? libraryReachOf(declared, top)
						: Result.succeed(DEFAULT_REACH)
			})
		),
		Result.flatMap((reach) =>
			Result.map(Result.all([supportedOf(reach.include), supportedOf(reach.exclude)]), () => reach)
		)
	)
}

/** A file a check reads, with what its name makes it and its text. */
type Named = Readonly<{ path: string; kind: ReadKind; text: string }>

/** A file read as its kind reads it; a Vite configuration, Vitest's and a runner config parsed by the native
 * compiler's session. */
const readFileOf = (
	session: Effect.Effect<API, DevtoolFailure, Scope.Scope>,
	root: string,
	file: Named
): Effect.Effect<ReadFile, DevtoolFailure, Scope.Scope> => {
	const parsed = <A>(
		read: (tree: ts.SourceFile) => A
	): Effect.Effect<A, DevtoolFailure, Scope.Scope> =>
		Effect.flatMap(session, (api) =>
			syntaxOf({ api, file: `${root}/${file.path}`, text: file.text, read })
		)
	switch (file.kind) {
		case "manifest":
			return manifestOf(file.path, file.text)
		case "commands":
			return Effect.succeed({
				kind: "commands",
				path: file.path,
				commands: commandLinesOf(file.text)
			})
		case "vite-config":
			return Effect.map(
				parsed((tree) => ({ vitest: vitestLineOf(tree), reach: reachOf(tree) })),
				({ vitest, reach }): ReadFile => ({ kind: "vite-config", path: file.path, vitest, reach })
			)
		case "vitest-config":
			return Effect.map(parsed(reachOf), (reach): ReadFile => ({
				kind: "vitest-config",
				path: file.path,
				reach
			}))
		case "runner-config":
			return Effect.flatMap(parsed(runnerIncludeOf), (include) =>
				include.pipe(
					Result.mapBoth({
						onSuccess: (globs): ReadFile => ({
							kind: "runner-config",
							path: file.path,
							include: globs
						}),
						onFailure: (why) =>
							DevtoolFailure.make({
								detail: `${file.path} states an include the workspace gate cannot read as the runner does: ${why}`
							})
					}),
					Effect.fromResult
				)
			)
	}
}

/** Whether a word runs Vitest: its binary, by its name or a path to it, or its entry module, vitest.mjs, which a
 * script may hand node. */
const isVitestWord = (word: string): boolean =>
	word === "vitest" || Str.endsWith("/.bin/vitest")(word) || baseNameOf(word) === "vitest.mjs"

/** The commands that move the directory every later command of a script runs in, and so Vitest's root, from the
 * manifest's: `cd` and `pushd`. */
const DIRECTORY_MOVES: ReadonlyArray<string> = ["cd", "pushd"]

/** A flag's spelling-free key, as a CLI reads its flags: a long flag's name (flagNameOf), so `--since-last-run` and
 * `--sinceLastRun` are one, and a short flag itself. */
const flagKeyOf = (word: string): string => Option.getOrElse(flagNameOf(word), () => flagOf(word))

/** Whether a word is one of the flags given, in any spelling of it (flagKeyOf). */
const isFlagOf = (flags: ReadonlyArray<string>): ((word: string) => boolean) => {
	const keys: ReadonlySet<string> = new Set(Arr.map(flags, flagKeyOf))
	return (word) => Str.startsWith("-")(word) && keys.has(flagKeyOf(word))
}

/** A package manager's flags that run the command they start in another directory, or in several: pnpm's `-C`, `--dir`,
 * `-r`, `--recursive`, `--filter`, `-F`, `-w` and `--workspace-root`, npm's `--prefix` and `--workspace`, and yarn's
 * `--cwd`; each moves Vitest's root where it stands before Vitest's word in Vitest's own command. */
const isElsewhereFlag = isFlagOf([
	"-C",
	"--dir",
	"-r",
	"--recursive",
	"--filter",
	"-F",
	"-w",
	"--workspace-root",
	"--prefix",
	"--workspace",
	"--cwd"
])

/** Vitest's flags that place what a run reaches where its configuration and its filters say not: another root or test
 * directory, a project of its configuration's, an exclude, a shard, only the files changed or failed since a run, its
 * type tests alone, or none until one changes. */
const isUnreadVitestFlag = isFlagOf([
	"--root",
	"-r",
	"--dir",
	"--project",
	"--exclude",
	"--shard",
	"--changed",
	"--sinceLastRun",
	"--lastFailed",
	"--typecheck.only",
	"--standalone"
])

/** Vitest's flags that start no run: `--mergeReports` merges the reports of runs before, `--listTags` names the tags its
 * configuration states, and `--clearCache` clears its cache. */
const isNoRunVitestFlag = isFlagOf(["--mergeReports", "--listTags", "--clearCache"])

/** Vitest's commands that run the test files they reach, which a command's first positional word may name: `run`,
 * `watch` and `dev`. */
const RUN_COMMANDS: ReadonlyArray<string> = ["run", "watch", "dev"]

/** Vitest's commands that start no run the gate counts: `bench` runs benchmarks, `list` names tests and runs none,
 * `related` runs only the tests a source file's imports reach, which no glob states, and `init` writes a
 * configuration. */
const NO_RUN_COMMANDS: ReadonlyArray<string> = ["bench", "list", "related", "init"]

/** A Vitest command's arguments as its CLI reads them: the configuration its `--config` names, and its positional
 * words. */
type Arguments = Readonly<{ config: Option.Option<string>; positionals: ReadonlyArray<string> }>

/** A Vitest command's words after Vitest's, read as its CLI reads them: none for a command a flag of which starts no
 * run (isNoRunVitestFlag); `--config` or `-c` and the file it names, after `=` or as the next word; a flag that places
 * what the run reaches (isUnreadVitestFlag), which the gate cannot read; any other flag, skipped, so a value it takes
 * after a space reads as a positional word; and the positional words. */
const argumentsOf = (
	words: ReadonlyArray<string>,
	read: Arguments
): Result.Result<Option.Option<Arguments>, string> =>
	Option.match(Arr.head(words), {
		onNone: () => Result.succeed(Option.some(read)),
		onSome: (word) => {
			const rest = Arr.drop(words, 1)
			const flag = flagOf(word)
			if (isNoRunVitestFlag(word)) {
				return Result.succeed(Option.none())
			}
			if (isUnreadVitestFlag(word)) {
				return Result.fail(
					`its ${flag} places what the run reaches where the workspace gate reads not`
				)
			}
			if (flag === "--config" || flag === "-c") {
				return word === flag
					? Option.match(Arr.head(rest), {
							onNone: () => Result.fail(`its ${flag} names no file`),
							onSome: (config) =>
								argumentsOf(Arr.drop(rest, 1), { ...read, config: Option.some(config) })
						})
					: argumentsOf(rest, { ...read, config: Option.some(Str.slice(flag.length + 1)(word)) })
			}
			return argumentsOf(
				rest,
				Str.startsWith("-")(word) ? read : { ...read, positionals: [...read.positionals, word] }
			)
		}
	})

/** The filters of a Vitest command that runs: its positional words, all but the first where it names a command that
 * runs (RUN_COMMANDS), all where none does; none for a command that starts no run (NO_RUN_COMMANDS). */
const filtersOf = (positionals: ReadonlyArray<string>): Option.Option<ReadonlyArray<string>> =>
	Option.match(Arr.head(positionals), {
		onNone: () => Option.some([]),
		onSome: (first) => {
			if (Arr.contains(NO_RUN_COMMANDS, first)) {
				return Option.none()
			}
			return Option.some(Arr.contains(RUN_COMMANDS, first) ? Arr.drop(positionals, 1) : positionals)
		}
	})

/** The Vitest commands a script's command starts, one a simple command (COMMAND_ENDS), each its arguments
 * (argumentsOf); why the gate cannot read one where it runs in a directory other than its manifest's, moved by a
 * command before it or its own (DIRECTORY_MOVES) or by a flag before Vitest's word in its own (ELSEWHERE_FLAGS), or
 * where it holds an argument the gate reads not. */
const vitestCommandsOf = (command: string): Result.Result<ReadonlyArray<Arguments>, string> => {
	const commands = Arr.map(partsOf(COMMAND_ENDS, command), wordsOf)
	return Result.map(
		Result.all(
			Arr.map(commands, (words, at): Result.Result<Option.Option<Arguments>, string> =>
				Option.match(Arr.findFirstIndex(words, isVitestWord), {
					onNone: () => Result.succeed(Option.none()),
					onSome: (index) => {
						const before = Arr.take(words, index)
						const moved = Option.orElse(
							Arr.findFirst([...Arr.flatten(Arr.take(commands, at)), ...before], (word) =>
								Arr.contains(DIRECTORY_MOVES, word)
							),
							() => Arr.findFirst(before, isElsewhereFlag)
						)
						return Option.match(moved, {
							onSome: (word) =>
								Result.fail(
									`its ${flagOf(word)} moves the directory Vitest runs in, its root, where the workspace gate reads not`
								),
							onNone: () =>
								argumentsOf(Arr.drop(words, index + 1), { config: Option.none(), positionals: [] })
						})
					}
				})
			)
		),
		Arr.getSomes
	)
}

/** Vitest's configuration names, in the order it looks for one in its root where no `--config` names one
 * (constants.js configFiles): vitest.config, then vite.config, each by every extension it reads. */
const VITEST_CONFIG_FILES: ReadonlyArray<string> = Arr.flatMap(
	["vitest.config", "vite.config"],
	(name) =>
		Arr.map([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"], (extension) => `${name}${extension}`)
)

/** A path joined onto a directory, both repository-relative ("" the root), its `.` and `..` resolved; none for an
 * absolute path or one that leaves the repository. */
const joinedOf = (directory: string, path: string): Option.Option<string> => {
	if (Str.startsWith("/")(path)) {
		return Option.none()
	}
	return Option.map(
		Arr.reduce(
			Str.split("/")(path),
			Option.some<ReadonlyArray<string>>(Arr.filter(Str.split("/")(directory), Str.isNonEmpty)),
			(joined, segment) =>
				Option.flatMap(joined, (held): Option.Option<ReadonlyArray<string>> => {
					if (segment === "" || segment === ".") {
						return Option.some(held)
					}
					if (segment === "..") {
						return Arr.isReadonlyArrayNonEmpty(held)
							? Option.some(Arr.dropRight(held, 1))
							: Option.none()
					}
					return Option.some([...held, segment])
				})
		),
		Arr.join("/")
	)
}

/** What each Vitest or Vite configuration of the repository reaches, or why the gate cannot read it, by its path. */
type Configs = ReadonlyMap<string, Result.Result<Reach, string>>

/**
 * The Vitest runs a package script starts, as Vitest places each: at its manifest's directory, its root; its
 * configuration the file its `--config` names from there, which must be a Vitest or Vite configuration of the
 * repository, else the first of Vitest's configuration names the root holds (VITEST_CONFIG_FILES), else none, which
 * reaches Vitest's defaults; and its filters (filtersOf). The gate fails where one cannot be read so, naming the
 * manifest, or the configuration whose reach it cannot read.
 */
const scriptRunsOf = (
	configs: Configs,
	manifest: string,
	script: Script
): Result.Result<ReadonlyArray<VitestRun>, DevtoolFailure> => {
	const root = directoryOf(manifest)
	const unread = (why: string): DevtoolFailure =>
		DevtoolFailure.make({
			detail: `${manifest} script ${script.name} starts a Vitest run the workspace gate cannot read: ${why}`
		})
	const foundOf = (
		file: string
	): Option.Option<readonly [path: string, reach: Result.Result<Reach, string>]> =>
		Option.flatMap(joinedOf(root, file), (path) =>
			Option.map(Option.fromUndefinedOr(configs.get(path)), (reach) => [path, reach] as const)
		)
	return vitestCommandsOf(script.command).pipe(
		Result.mapError(unread),
		Result.flatMap((commands) =>
			Result.all(
				Arr.map(commands, (command): Result.Result<Option.Option<VitestRun>, DevtoolFailure> =>
					Option.match(filtersOf(command.positionals), {
						onNone: () => Result.succeed(Option.none()),
						onSome: (filters) =>
							Option.match(command.config, {
								onNone: () => Result.succeed(Arr.findFirst(VITEST_CONFIG_FILES, foundOf)),
								onSome: (file) =>
									Option.match(foundOf(file), {
										onNone: () =>
											Result.fail(
												`its --config ${file} names no Vitest or Vite configuration of the repository`
											),
										onSome: (found) => Result.succeed(Option.some(found))
									})
							}).pipe(
								Result.mapError(unread),
								Result.flatMap(
									Option.match({
										onNone: () => Result.succeed(DEFAULT_REACH),
										onSome: ([path, reach]) =>
											Result.mapError(reach, (why) =>
												DevtoolFailure.make({
													detail: `${path} is a Vitest configuration the workspace gate cannot read as Vitest does: ${why}`
												})
											)
									})
								),
								Result.map((reach) => Option.some({ root, reach, filters }))
							)
					})
				)
			)
		),
		Result.map(Arr.getSomes)
	)
}

/**
 * The files of a repository the checks read, each read once as what its name makes it (READ_KINDS) from the text
 * `read` gives, and the Vitest runs its package scripts start (scriptRunsOf): a manifest that is no JSON object of
 * string scripts fails the gate, as does a runner config whose include is no array of strings its syntax states or
 * holds a glob the runner refuses, and a script whose Vitest run, or the configuration it takes, the gate cannot read
 * as Vitest does; the Vite, Vitest and runner configurations are parsed by one native compiler session, which starts
 * only where the repository holds one.
 */
export const readFilesOf = (
	input: Readonly<{
		root: string
		files: ReadonlyArray<string>
		read: (path: string) => Effect.Effect<string, DevtoolFailure>
	}>
): Effect.Effect<
	Readonly<{ read: ReadonlyArray<ReadFile>; runs: ReadonlyArray<VitestRun> }>,
	DevtoolFailure
> =>
	Effect.scoped(
		Effect.gen(function* () {
			const named = yield* Effect.forEach(
				Arr.filterMap(input.files, (path) =>
					Option.match(readKindOf(path), {
						onNone: () => Result.failVoid,
						onSome: (kind) => Result.succeed({ path, kind })
					})
				),
				(file) => Effect.map(input.read(file.path), (text): Named => ({ ...file, text })),
				{ concurrency: "unbounded" }
			)
			const session = yield* Effect.cached(nativeSession({ cwd: input.root }))
			const read = yield* Effect.forEach(named, (file) => readFileOf(session, input.root, file))
			const configs: Configs = new Map(
				Arr.flatMap(read, (file): ReadonlyArray<readonly [string, Result.Result<Reach, string>]> =>
					file.kind === "vite-config" || file.kind === "vitest-config"
						? [[file.path, file.reach]]
						: []
				)
			)
			const runs = yield* Effect.fromResult(
				Result.all(
					Arr.flatMap(read, (file) =>
						file.kind === "manifest"
							? Arr.map(file.scripts, (script) => scriptRunsOf(configs, file.path, script))
							: []
					)
				)
			)
			return { read, runs: Arr.flatten(runs) }
		})
	)

/** A finding at a repository-relative path and line. */
const findingAt = <Rule extends TestSystemRule>(
	tree: Tree,
	path: string,
	line: number,
	rule: Rule,
	message: string
): WorkspaceFinding<Rule> => ({ file: `${tree.root}/${path}`, line, column: 1, rule, message })

/** The commands a file runs, each with its line: a manifest's scripts, and lefthook's configuration's and a shell
 * script's lines but their comments; a Vite, Vitest or runner configuration runs none. */
const commandsOf = (file: ReadFile): ReadonlyArray<Command> => {
	switch (file.kind) {
		case "manifest":
			return file.scripts
		case "commands":
			return file.commands
		case "vite-config":
		case "vitest-config":
		case "runner-config":
			return []
	}
}

/** A rule's level at error, as oxlint's resolution prints it. */
const AtError = Schema.Literal("deny")

/** Whether a rule's resolved entry holds it at error: its level alone, or first of `[level, ...options]`. */
const isAtError = Schema.is(
	Schema.Union([AtError, Schema.TupleWithRest(Schema.Tuple([AtError]), [Schema.Unknown])])
)

/** The rules the preset holds every test module to, at error, once the repository runs the properties pack. */
const MODULE_RULE_NAMES: ReadonlyArray<string> = Record.keys({ ...MODULE_RULES })

/** What every finding of another runner's configuration says. */
const VITEST_GONE =
	"Vitest is no longer the runner: the toolchain's runner reads test.config.ts (defineRunner) and runs every test module. Delete this configuration; a Vite configuration keeps no test block and reads nothing of Vitest's."

/** Whether a package script runs or checks plants. */
const isPlantScript = (name: string): boolean =>
	name === PLANT_SCRIPT || Str.startsWith(`${PLANT_SCRIPT}:`)(name)

/** Whether a file name is a numbered shard of a test module: `<stem>-<digits>.test.ts`. */
const isShard = (name: string): boolean =>
	Arr.some(TEST_SUFFIXES, (suffix) => {
		if (!Str.endsWith(suffix)(name)) {
			return false
		}
		const parts = Str.split("-")(Str.slice(0, -suffix.length)(name))
		return (
			parts.length > 1 &&
			Option.exists(
				Arr.last(parts),
				(last) =>
					Str.isNonEmpty(last) &&
					Arr.every(Str.split("")(last), (digit) => Arr.contains(DIGITS, digit))
			)
		)
	})

const DIGITS: ReadonlyArray<string> = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]

/** Whether a path is a plant: a patch beneath a plants directory at any depth, or any file under test/plants/. pnpm's
 * dependency patches lie under patches/ and are no plants. */
const isPlant = (path: string): boolean =>
	Str.startsWith(TEST_PLANTS)(path) ||
	Str.includes(`/${TEST_PLANTS}`)(path) ||
	(Str.endsWith(".patch")(path) &&
		Arr.contains(Arr.dropRight(Str.split("/")(path), 1), PLANTS_DIRECTORY))

/** Whether a path is a test module a runner loads: its name ends in a test suffix, and no directory of it is a
 * node_modules, which no runner walks. */
const isTestModule = (path: string): boolean =>
	Arr.some(TEST_SUFFIXES, (suffix) => Str.endsWith(suffix)(path)) &&
	!Arr.contains(Str.split("/")(path), "node_modules")

/** The directory a file stands in, repository-relative: "" for the root. */
const directoryOf = (path: string): string => Arr.join(Arr.dropRight(Str.split("/")(path), 1), "/")

/** The directories a file lies in, repository-relative, the nearest first and the root's, "", last. */
const directoriesOf = (path: string): ReadonlyArray<string> => {
	const segments = Arr.dropRight(Str.split("/")(path), 1)
	return Array.from({ length: segments.length + 1 }, (_, dropped) =>
		Arr.join(Arr.dropRight(segments, dropped), "/")
	)
}

/** A runner: the directory its config stands in, repository-relative ("" for the root's), and its include. */
type Runner = Readonly<{ directory: string; include: ReadonlyArray<string> }>

/** The runner of a test module, as the runner itself takes it (runner/load.ts globbed): the one whose config stands in
 * the directory nearest above the module, since a directory holding a test.config.ts of its own is a nested runner's
 * and no runner above it reaches in; none where no directory above the module holds one. */
const runnerOf = (
	runners: ReadonlyMap<string, ReadonlyArray<string>>,
	path: string
): Option.Option<Runner> =>
	Arr.findFirst(directoriesOf(path), (directory) =>
		Option.map(Option.fromUndefinedOr(runners.get(directory)), (include): Runner => ({
			directory,
			include
		}))
	)

/** A file's path from a directory it lies in, both repository-relative, the directory "" for the root. */
const pathFrom = (directory: string, path: string): string =>
	directory === "" ? path : Str.slice(directory.length + 1)(path)

/** A runner's config file, repository-relative. */
const configOf = (runner: Runner): string =>
	runner.directory === "" ? CONFIG_FILE : `${runner.directory}/${CONFIG_FILE}`

/** The runners a repository states: each runner config's include, by the directory the config stands in. */
const runnersOf = (tree: Tree): ReadonlyMap<string, ReadonlyArray<string>> =>
	new Map(
		Arr.flatMap(tree.read, (file): ReadonlyArray<readonly [string, ReadonlyArray<string>]> =>
			file.kind === "runner-config" ? [[directoryOf(file.path), file.include]] : []
		)
	)

/** Whether a Vitest filter reaches a module by its path from the run's root, as Vitest's filterTestFiles reads one:
 * the filter's lowercased text, or that of the path it names from the root, a `/` after it where the filter ends in
 * one, lies within the path's lowercased. An absolute filter, which a script writes for no other machine, names no
 * path from the root, and reaches a module only where its own text lies within the module's path. */
const filterReaches = (filter: string, relative: string): boolean =>
	Arr.some(
		[
			filter,
			...joinedOf("", filter).pipe(
				Option.map((named) => (Str.endsWith("/")(filter) ? `${named}/` : named)),
				Option.toArray
			)
		],
		(form) => Str.includes(Str.toLowerCase(form))(Str.toLowerCase(relative))
	)

/** Whether a Vitest run reaches a test module: the module lies under the run's root, its path from there is matched by
 * a glob the run's configuration includes and by none it excludes, and the run has no filter or one that reaches it
 * (filterReaches). */
const reachedBy = (run: VitestRun, path: string): boolean => {
	if (!Arr.contains(directoriesOf(path), run.root)) {
		return false
	}
	const relative = pathFrom(run.root, path)
	return (
		Arr.some(run.reach.include, (glob) => includes(glob, relative)) &&
		!Arr.some(run.reach.exclude, (glob) => includes(glob, relative)) &&
		(Arr.isReadonlyArrayEmpty(run.filters) ||
			Arr.some(run.filters, (filter) => filterReaches(filter, relative)))
	)
}

/** Why no runner runs a test module, where none does: no Vitest run reaches it (reachedBy), and no runner config stands
 * in its directory or any above it, or the nearest's include holds no glob that matches the module's path from the
 * config's directory. */
const orphanedOf = (
	runners: ReadonlyMap<string, ReadonlyArray<string>>,
	runs: ReadonlyArray<VitestRun>,
	path: string
): Option.Option<string> => {
	if (Arr.some(runs, (run) => reachedBy(run, path))) {
		return Option.none()
	}
	const unrun = Arr.isReadonlyArrayEmpty(runs)
		? ""
		: ", and no Vitest run a package script starts reaches it"
	return Option.match(runnerOf(runners, path), {
		onNone: () =>
			Option.some(
				`No runner runs this test module: no ${CONFIG_FILE} stands in its directory or any above it, so no runner config's include reaches it${unrun}. State a runner config above it whose include matches it, or delete the module.`
			),
		onSome: (runner) => {
			const relative = pathFrom(runner.directory, path)
			return Arr.some(runner.include, (glob) => includes(glob, relative))
				? Option.none()
				: Option.some(
						`No runner runs this test module: ${configOf(runner)}, the runner config nearest above it, includes no glob that matches ${relative}${unrun}. Add one to its include, or delete the module.`
					)
		}
	})
}

/** Each rule of the test system's gates: its part and its check. */
const RULES = {
	"no-vitest-config": {
		part: "properties",
		check: (tree: Tree): ReadonlyArray<WorkspaceFinding<"no-vitest-config">> => [
			...Arr.filterMap(
				tree.files,
				(path): Result.Result<WorkspaceFinding<"no-vitest-config">, void> =>
					isVitestConfigName(baseNameOf(path))
						? Result.succeed(findingAt(tree, path, 1, "no-vitest-config", VITEST_GONE))
						: Result.failVoid
			),
			...Arr.filterMap(
				tree.read,
				(file): Result.Result<WorkspaceFinding<"no-vitest-config">, void> =>
					file.kind === "vite-config"
						? Option.match(file.vitest, {
								onNone: () => Result.failVoid,
								onSome: (line) =>
									Result.succeed(findingAt(tree, file.path, line, "no-vitest-config", VITEST_GONE))
							})
						: Result.failVoid
			),
			...Arr.flatMap(tree.lint, (configuration) =>
				Arr.flatMap(configuration.overrides, (override) =>
					Arr.filterMap(
						MODULE_RULE_NAMES,
						(rule): Result.Result<WorkspaceFinding<"no-vitest-config">, void> =>
							Record.has(override.resolved, rule) && !isAtError(override.resolved[rule])
								? Result.succeed({
										file: configuration.file,
										line: 1,
										column: 1,
										rule: "no-vitest-config",
										message: `The override for ${Arr.join(override.files, ", ")} holds ${rule} at less than error, which the preset holds every test module to: a test module keeps its shape, and none waits on another runner. Delete the statement.`
									})
								: Result.failVoid
					)
				)
			)
		]
	},
	"no-plants": {
		part: "core",
		check: (tree: Tree): ReadonlyArray<WorkspaceFinding<"no-plants">> => [
			...Arr.filterMap(tree.files, (path): Result.Result<WorkspaceFinding<"no-plants">, void> =>
				isPlant(path)
					? Result.succeed(
							findingAt(
								tree,
								path,
								1,
								"no-plants",
								"Plants are gone: a bug a property must catch is a kill on that property, which the runner applies and gates. Delete this plant."
							)
						)
					: Result.failVoid
			),
			...Arr.flatMap(tree.read, (file): ReadonlyArray<WorkspaceFinding<"no-plants">> =>
				file.kind === "manifest"
					? Arr.filterMap(
							file.scripts,
							(script): Result.Result<WorkspaceFinding<"no-plants">, void> =>
								isPlantScript(script.name)
									? Result.succeed(
											findingAt(
												tree,
												file.path,
												script.line,
												"no-plants",
												`The script ${script.name} runs or checks plants, which are gone: delete it.`
											)
										)
									: Result.failVoid
						)
					: []
			)
		]
	},
	"no-test-shards": {
		part: "properties",
		check: (tree: Tree): ReadonlyArray<WorkspaceFinding<"no-test-shards">> =>
			Arr.filterMap(tree.files, (path): Result.Result<WorkspaceFinding<"no-test-shards">, void> =>
				isShard(baseNameOf(path))
					? Result.succeed(
							findingAt(
								tree,
								path,
								1,
								"no-test-shards",
								"A numbered shard of a test module splits one property's cases by hand: the runner spreads a property's cases over every core. Merge the shards into one module."
							)
						)
					: Result.failVoid
			)
	},
	"no-worker-flags": {
		part: "core",
		check: (tree: Tree): ReadonlyArray<WorkspaceFinding<"no-worker-flags">> =>
			Arr.flatMap(tree.read, (file) =>
				Arr.filterMap(
					commandsOf(file),
					(command): Result.Result<WorkspaceFinding<"no-worker-flags">, void> =>
						Option.match(Arr.findFirst(wordsOf(command.command), isWorkerFlag), {
							onNone: () => Result.failVoid,
							onSome: (word) =>
								Result.succeed(
									findingAt(
										tree,
										file.path,
										command.line,
										"no-worker-flags",
										`${flagOf(word)} sizes a test runner's workers or runs its files one at a time: the runner runs every case at full width, and no script narrows it. Delete the flag.`
									)
								)
						})
				)
			)
	},
	"no-orphan-test-modules": {
		part: "core",
		check: (tree: Tree): ReadonlyArray<WorkspaceFinding<"no-orphan-test-modules">> => {
			const runners = runnersOf(tree)
			const modules = Arr.filter(tree.files, isTestModule)
			return Arr.flatMap(
				modules,
				(path): ReadonlyArray<WorkspaceFinding<"no-orphan-test-modules">> =>
					orphanedOf(runners, tree.runs, path).pipe(
						Option.map((why) => findingAt(tree, path, 1, "no-orphan-test-modules", why)),
						Option.toArray
					)
			)
		}
	}
} as const satisfies {
	readonly [R in TestSystemRule]: Readonly<{
		part: "core" | Extract<PackName, "properties">
		check: (tree: Tree) => ReadonlyArray<WorkspaceFinding<R>>
	}>
}

/** The findings of the test system's gates a repository runs: the core's always, the properties pack's when it runs
 * that pack. */
export const testSystemFindings = (
	tree: Tree,
	packs: ReadonlyArray<PackName>
): ReadonlyArray<WorkspaceFinding<TestSystemRule>> =>
	Arr.flatMap(TEST_SYSTEM_RULES, (rule): ReadonlyArray<WorkspaceFinding<TestSystemRule>> =>
		RULES[rule].part === "core" || Arr.contains(packs, RULES[rule].part)
			? RULES[rule].check(tree)
			: []
	)
