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
import type { LintConfig } from "#shared/config.ts"
import { DevtoolFailure, failureFrom } from "#shared/devtool.ts"
import { jsonTreeOf, memberOf } from "#shared/jsonc.ts"
import { nativeSession, syntaxOf } from "#shared/native-api.ts"
import { TEST_SYSTEM_RULES, type TestSystemRule, type WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The workspace gate's checks of the test system, over the repository's file list, the files they read, each read once
 * by what its name makes it (ReadFile), and its oxlint configuration's overrides: the toolchain's runner is the one test
 * runner and the case is its unit of parallelism, so no file of the repository configures another runner, splits a
 * test module into numbered shards, asks a runner for fewer workers, keeps a plant, or is a test module no runner
 * runs, and no override holds a test module to less than its shape. The rules of the properties pack (another runner's
 * configuration, a shard) hold a repository once its tests are properties; the core's (a worker flag, a plant, a test
 * module no runner config's include reaches in a repository that states one) hold every repository.
 */

/** A package script: its name, its command, and the line of its manifest its name is written on. */
type Script = Readonly<{ name: string; command: string; line: number }>

/** A command a file runs, and the line it is written on. */
type Command = Readonly<{ line: number; command: string }>

/**
 * A file a check reads, read once by what its name makes it: a package manifest, as its scripts; lefthook's
 * configuration or a shell script, as its commands, every line but a comment; a Vite configuration, as the line of the
 * first mark that makes it Vitest's, none where nothing does; a runner config (test.config.ts), as the globs of its
 * include.
 */
export type ReadFile =
	| Readonly<{ kind: "manifest"; path: string; scripts: ReadonlyArray<Script> }>
	| Readonly<{ kind: "commands"; path: string; commands: ReadonlyArray<Command> }>
	| Readonly<{ kind: "vite-config"; path: string; vitest: Option.Option<number> }>
	| Readonly<{ kind: "runner-config"; path: string; include: ReadonlyArray<string> }>

/** What a file is read as. */
type ReadKind = ReadFile["kind"]

/**
 * A repository as the checks read it: its root, every file git shows by its path from the root, the files a check
 * reads (readFilesOf), and the overrides of its oxlint configuration, with the configuration's path.
 */
type Tree = Readonly<{
	root: string
	files: ReadonlyArray<string>
	read: ReadonlyArray<ReadFile>
	lint: Readonly<{ path: string; overrides: LintConfig["overrides"] }>
}>

const baseNameOf = (path: string): string => Arr.lastNonEmpty(Str.split("/")(path))

/** What each kind of file a check reads is named: package.json is a manifest, lefthook's configuration and a shell
 * script hold commands, a name beginning `vite.config.` is Vite's configuration, and test.config.ts is a runner's. */
const READ_KINDS: ReadonlyArray<readonly [kind: ReadKind, named: (name: string) => boolean]> = [
	["manifest", (name) => name === "package.json"],
	[
		"commands",
		(name) => name === "lefthook.yml" || name === "lefthook.yaml" || Str.endsWith(".sh")(name)
	],
	["vite-config", Str.startsWith("vite.config.")],
	["runner-config", (name) => name === CONFIG_FILE]
]

/** What a file is read as, by its name; none for a file no check reads. */
const readKindOf = (path: string): Option.Option<ReadKind> =>
	Option.map(
		Arr.findFirst(READ_KINDS, ([, named]) => named(baseNameOf(path))),
		([kind]) => kind
	)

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

/** A command's words, read in one pass: each run of characters between word ends. */
const wordsOf = (command: string): ReadonlyArray<string> => {
	const words: Array<string> = []
	let word = ""
	for (const character of command) {
		if (WORD_ENDS.has(character)) {
			if (word !== "") {
				words.push(word)
			}
			word = ""
		} else {
			word = `${word}${character}`
		}
	}
	return word === "" ? words : [...words, word]
}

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

/** What each name declared at a module's top holds: a variable's initializer, or a function declaration. */
type Declared = ReadonlyMap<string, ts.Node>

const declaredOf = (tree: ts.SourceFile): Declared =>
	new Map(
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
	)

/** What a name declared at a module's top holds, and the names followed to reach it, this one among them: none for a
 * node that is no name, a name followed already, which names itself through another, or one the top declares not. */
const heldOf = (
	declared: Declared,
	followed: ReadonlySet<string>,
	node: ts.Node
): Option.Option<readonly [held: ts.Node, followed: ReadonlySet<string>]> =>
	ts.isIdentifier(node) && !followed.has(node.text)
		? Option.fromUndefinedOr(declared.get(node.text)).pipe(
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

/**
 * The members at the top of the configuration an expression evaluates to, as far as its syntax says: an object
 * literal's own and those of each object it spreads; through parentheses, `as`, `satisfies`, `!`, a type assertion and
 * `await`; every argument of a call (`defineConfig(…)`, `mergeConfig(…, …)`), both branches of a conditional, what a
 * function returns (its expression body, or each `return` of its block), and what a name declared at the module's top
 * holds (heldOf).
 */
const membersOf = (
	declared: Declared,
	followed: ReadonlySet<string>,
	node: ts.Node
): ReadonlyArray<Member> => {
	const of = (inner: ts.Node): ReadonlyArray<Member> => membersOf(declared, followed, inner)
	if (ts.isObjectLiteralExpression(node)) {
		return Arr.flatMap(node.properties, (member) =>
			ts.isSpreadAssignment(member) ? of(member.expression) : [member]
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
		return Arr.flatMap(node.arguments, of)
	}
	if (ts.isConditionalExpression(node)) {
		return [...of(node.whenTrue), ...of(node.whenFalse)]
	}
	if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) {
		return Option.match(Option.fromUndefinedOr(node.body), {
			onNone: () => [],
			onSome: (body) => (ts.isBlock(body) ? Arr.flatMap(returnsOf(body), of) : of(body))
		})
	}
	return Option.match(heldOf(declared, followed, node), {
		onNone: () => [],
		onSome: ([held, names]) => membersOf(declared, names, held)
	})
}

/** Whether a member's name is `test`, as an identifier, a string literal or a shorthand spells it. */
const isTestName = (name: ts.PropertyName): boolean =>
	(ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === "test"

/**
 * Where a Vite configuration is Vitest's, by the position each mark starts at: a reference to Vitest's types, an import
 * or a re-export from Vitest or one of its entries, and a `test` member at the top of the configuration the module
 * exports (membersOf); a plugin's own options lie below the top and are never read.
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
						membersOf(declared, new Set(), statement.expression),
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

/** Whether a member's name is `include`, as an identifier, a string literal or a shorthand spells it. */
const isIncludeName = (name: ts.PropertyName): boolean =>
	(ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === "include"

/** The globs an include's value states: an array, each element a string literal or the globs of an array it spreads,
 * through parentheses, `as`, `satisfies`, `!`, a type assertion and what a name declared at the module's top holds
 * (heldOf); why the gate cannot read them where the value is anything else, which only running the module knows. */
const globsOf = (
	declared: Declared,
	followed: ReadonlySet<string>,
	node: ts.Node
): Result.Result<ReadonlyArray<string>, string> => {
	const of = (inner: ts.Node): Result.Result<ReadonlyArray<string>, string> =>
		globsOf(declared, followed, inner)
	if (ts.isArrayLiteralExpression(node)) {
		return Result.map(
			Result.all(
				Arr.map(node.elements, (element): Result.Result<ReadonlyArray<string>, string> => {
					if (ts.isStringLiteral(element) || ts.isNoSubstitutionTemplateLiteral(element)) {
						return Result.succeed([element.text])
					}
					return ts.isSpreadElement(element)
						? of(element.expression)
						: Result.fail("an element of its include is no string literal")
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
	return Option.match(heldOf(declared, followed, node), {
		onNone: () =>
			Result.fail(
				"its include is neither an array nor a name the module's top declares holding one"
			),
		onSome: ([held, names]) => globsOf(declared, names, held)
	})
}

/**
 * A runner config's include as its syntax states it: the `include` member at the top of the configuration its default
 * export builds (membersOf: `export default defineRunner({ include: [...] })`), the last where it states several, as
 * an object literal keeps its last, its globs read by globsOf; why the gate cannot read it where the configuration
 * holds none, or one it would have to run the module to know.
 */
const includeOf = (tree: ts.SourceFile): Result.Result<ReadonlyArray<string>, string> => {
	const declared = declaredOf(tree)
	const members = Arr.flatMap(tree.statements, (statement): ReadonlyArray<Member> =>
		ts.isExportAssignment(statement) ? membersOf(declared, new Set(), statement.expression) : []
	)
	return Option.match(
		Arr.findLast(members, (member) => isIncludeName(member.name)),
		{
			onNone: () => Result.fail("its default export's configuration holds no include"),
			onSome: (member) => {
				if (ts.isPropertyAssignment(member)) {
					return globsOf(declared, new Set(), member.initializer)
				}
				return ts.isShorthandPropertyAssignment(member)
					? globsOf(declared, new Set(), member.name)
					: Result.fail("its include is no property")
			}
		}
	)
}

/** A runner config's include as the runner takes it: every glob of `*` and `**` alone, or why the runner refuses it. */
const runnerIncludeOf = (tree: ts.SourceFile): Result.Result<ReadonlyArray<string>, string> =>
	Result.flatMap(includeOf(tree), (globs) =>
		Option.match(Arr.findFirst(globs, isUnsupportedGlob), {
			onNone: () => Result.succeed(globs),
			onSome: (glob) =>
				Result.fail(
					`its include glob ${glob} uses syntax beyond * and **, which the runner refuses`
				)
		})
	)

/** A file a check reads, with what its name makes it and its text. */
type Named = Readonly<{ path: string; kind: ReadKind; text: string }>

/** A file read as its kind reads it; a Vite configuration and a runner config parsed by the native compiler's
 * session. */
const readFileOf = (
	session: Effect.Effect<API, DevtoolFailure, Scope.Scope>,
	root: string,
	file: Named
): Effect.Effect<ReadFile, DevtoolFailure, Scope.Scope> => {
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
			return Effect.flatMap(session, (api) =>
				Effect.map(
					syntaxOf({ api, file: `${root}/${file.path}`, text: file.text, read: vitestLineOf }),
					(vitest): ReadFile => ({ kind: "vite-config", path: file.path, vitest })
				)
			)
		case "runner-config":
			return Effect.flatMap(session, (api) =>
				Effect.flatMap(
					syntaxOf({ api, file: `${root}/${file.path}`, text: file.text, read: runnerIncludeOf }),
					(include) =>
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
			)
	}
}

/**
 * The files of a repository the checks read, each read once as what its name makes it (READ_KINDS) from the text
 * `read` gives: a manifest that is no JSON object of string scripts fails the gate, as does a runner config whose
 * include is no array of strings its syntax states or holds a glob the runner refuses, and the Vite and runner
 * configurations are parsed by one native compiler session, which starts only where the repository holds one.
 */
export const readFilesOf = (
	input: Readonly<{
		root: string
		files: ReadonlyArray<string>
		read: (path: string) => Effect.Effect<string, DevtoolFailure>
	}>
): Effect.Effect<ReadonlyArray<ReadFile>, DevtoolFailure> =>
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
			return yield* Effect.forEach(named, (file) => readFileOf(session, input.root, file))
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
 * script's lines but their comments; a Vite configuration and a runner config run none. */
const commandsOf = (file: ReadFile): ReadonlyArray<Command> => {
	switch (file.kind) {
		case "manifest":
			return file.scripts
		case "commands":
			return file.commands
		case "vite-config":
		case "runner-config":
			return []
	}
}

/** A rule's level at error, as oxlint spells it. */
const AtError = Schema.Literals(["error", "deny", 2])

/** Whether a rule's entry holds it at error: its level alone, or first of `[level, ...options]`. */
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

/** Why no runner runs a test module, where none does: no runner config stands in its directory or any above it, or
 * the nearest's include holds no glob that matches the module's path from the config's directory. */
const orphanedOf = (
	runners: ReadonlyMap<string, ReadonlyArray<string>>,
	path: string
): Option.Option<string> =>
	Option.match(runnerOf(runners, path), {
		onNone: () =>
			Option.some(
				`No runner runs this test module: no ${CONFIG_FILE} stands in its directory or any above it, so no runner config's include reaches it. State a runner config above it whose include matches it, or delete the module.`
			),
		onSome: (runner) => {
			const relative = pathFrom(runner.directory, path)
			return Arr.some(runner.include, (glob) => includes(glob, relative))
				? Option.none()
				: Option.some(
						`No runner runs this test module: ${configOf(runner)}, the runner config nearest above it, includes no glob that matches ${relative}. Add one to its include, or delete the module.`
					)
		}
	})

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
			...Arr.flatMap(tree.lint.overrides, (override) =>
				Arr.filterMap(
					MODULE_RULE_NAMES,
					(rule): Result.Result<WorkspaceFinding<"no-vitest-config">, void> =>
						Record.has(override.rules, rule) && !isAtError(override.rules[rule])
							? Result.succeed(
									findingAt(
										tree,
										tree.lint.path,
										1,
										"no-vitest-config",
										`The override for ${Arr.join(override.files, ", ")} holds ${rule} at less than error, which the preset holds every test module to: a test module keeps its shape, and none waits on another runner. Delete the statement.`
									)
								)
							: Result.failVoid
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
			return runners.size === 0
				? []
				: Arr.flatMap(modules, (path): ReadonlyArray<WorkspaceFinding<"no-orphan-test-modules">> =>
						orphanedOf(runners, path).pipe(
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
