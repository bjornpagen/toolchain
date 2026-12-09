import { Array as Arr, Option, Result, String as Str } from "effect"
import type { WorkspaceFinding } from "#workspace/rules.ts"

/** A repository as the rule reads it: its root, every file git shows by its path from the root, and the text of each
 * file the rule reads (readsLoaderText), none for a file the repository does not hold. */
type Tree = Readonly<{
	root: string
	files: ReadonlyArray<string>
	textOf: (path: string) => Option.Option<string>
}>

/** JavaScript's own extensions, and TypeScript's of a module kind (.mts, .cts): a repository's code is .ts or .tsx. */
const JAVASCRIPT_EXTENSIONS: ReadonlyArray<string> = [".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]

/**
 * The one JavaScript a repository holds: a JSON file's loader, `<name>.json.mjs` beside `<name>.json`, whose code is
 * only an import of the JSON and its default export, with its declaration `<name>.json.d.mts`, whose code is only that
 * default declared unknown, each after any leading comment. TypeScript reads a declaration in place of a module only
 * for JavaScript (a JSON file's own, `<name>.d.json.ts`, is refused by every program that does not set
 * allowArbitraryExtensions), so the pair is how a module imports a JSON file that no TypeScript program parses or
 * types: grizzle generate writes one beside each login's served file, whose JSON is megabytes. The pair stands or
 * falls whole: with its JSON file absent, either piece absent, or either's code another, both are refused.
 */
const PIECES = [
	{
		suffix: ".mjs",
		code: (name: string) => [
			`import file from "./${name}" with { type: "json" }`,
			"export default file"
		]
	},
	{ suffix: ".d.mts", code: () => ["declare const file: unknown", "export default file"] }
] as const

/** The JSON file a path would be a piece of, `<name>.json` for `<name>.json.mjs` or `<name>.json.d.mts`. */
const jsonOf = (path: string): Option.Option<string> =>
	Option.map(
		Arr.findFirst(PIECES, (piece) => Str.endsWith(`.json${piece.suffix}`)(path)),
		(piece) => Str.slice(0, -piece.suffix.length)(path)
	)

/** Whether the rule reads a file's text: a piece of a JSON file's loader, by its name. */
export const readsLoaderText = (path: string): boolean => Option.isSome(jsonOf(path))

/** The comments that may lead a piece's code, each by its opening and its close. */
const COMMENTS = [
	["/*", "*/"],
	["//", "\n"]
] as const

/** A text past its leading comments and the white space about them; nothing past a comment left open. */
const pastComments = (text: string): string => {
	const rest = Str.trimStart(text)
	return Option.match(
		Arr.findFirst(COMMENTS, ([open]) => Str.startsWith(open)(rest)),
		{
			onNone: () => rest,
			onSome: ([open, close]) => {
				const body = Str.slice(open.length)(rest)
				return Option.match(Str.indexOf(close)(body), {
					onNone: () => "",
					onSome: (end) => pastComments(Str.slice(end + close.length)(body))
				})
			}
		}
	)
}

/** A text's code: its lines past its leading comments, each trimmed, the blank ones dropped. */
const codeOf = (text: string): ReadonlyArray<string> =>
	Arr.filter(Arr.map(Str.split("\n")(pastComments(text)), Str.trim), Str.isNonEmpty)

const sameLines = Arr.makeEquivalence(Str.Equivalence)

/** Whether a JSON file the repository holds has its loader and its declaration beside it, each holding its code alone. */
const loaded = (tree: Tree, json: string): boolean => {
	const name = Arr.lastNonEmpty(Str.split("/")(json))
	return (
		Arr.contains(tree.files, json) &&
		Arr.every(PIECES, (piece) =>
			Option.exists(tree.textOf(`${json}${piece.suffix}`), (text) =>
				sameLines(codeOf(text), piece.code(name))
			)
		)
	)
}

/** Every file git shows that holds code is TypeScript: a JavaScript extension is refused, except on a piece of a JSON
 * file's loader that stands whole. The repository is its root and its files at the working tree, with the text of each
 * file the rule reads (readsLoaderText). */
export const tsOnlyExtensionFindings = (
	tree: Tree
): ReadonlyArray<WorkspaceFinding<"ts-only-extensions">> =>
	Arr.filterMap(tree.files, (file): Result.Result<WorkspaceFinding<"ts-only-extensions">, void> =>
		Arr.some(JAVASCRIPT_EXTENSIONS, (extension) => Str.endsWith(extension)(file)) &&
		!Option.exists(jsonOf(file), (json) => loaded(tree, json))
			? Result.succeed({
					file: `${tree.root}/${file}`,
					line: 1,
					column: 1,
					rule: "ts-only-extensions",
					message: "Source files are TypeScript: give this file a .ts or .tsx extension.",
					suggestion:
						'The one JavaScript admitted is a JSON file\'s loader: <name>.json.mjs beside <name>.json, its code only `import file from "./<name>.json" with { type: "json" }` and `export default file`, with its declaration <name>.json.d.mts, its code only `declare const file: unknown` and `export default file`.'
				})
			: Result.failVoid
	)
