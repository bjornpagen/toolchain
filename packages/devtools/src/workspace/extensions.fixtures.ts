import { array, boolean, element, type Gen, option } from "@bjornpagen/testing/gen"
import { Array as Arr, Option, Order, String as Str } from "effect"
import { tsOnlyExtensionFindings } from "#workspace/extensions.ts"

/**
 * The repositories the extensions property draws (extensions.test.ts), from a grammar of the rule's contract: files of
 * every extension the rule tells apart (TypeScript's, a declaration's, JavaScript's, TypeScript's of a module kind and
 * their declarations, and names that only end like a JSON file's loader), and JSON files each with or without its
 * file, its loader and its declaration, each piece's text one the contract admits (its code alone, after a header or
 * after line comments) or one it refuses (more code, another JSON's import, a comment after the code or left open,
 * a declaration typed any). And the files the contract refuses in one.
 */

/** What a file or a JSON file's pieces are in a repository, as the property names its situations. */
export type Feature =
	| "a TypeScript file"
	| "a JavaScript file"
	| "a loader that stands whole"
	| "a loader without its JSON file"
	| "a loader without its declaration"
	| "a declaration without its loader"
	| "a loader of other code"
	| "a declaration of other code"

/** Files of every extension the rule tells apart, each with whether the contract refuses it on its own. */
const FILES = [
	["src/a.ts", false],
	["src/b.tsx", false],
	["types/env.d.ts", false],
	["src/data.json", false],
	["README.md", false],
	["scripts/x.js", true],
	["web/y.jsx", true],
	["tools/z.mjs", true],
	["tools/w.cjs", true],
	["src/m.mts", true],
	["src/c.cts", true],
	["types/t.d.mts", true],
	["src/data.json.js", true],
	["src/data.json.mts", true]
] as const

/** The JSON files a repository may hold, by path: served beside a login's module, at a package's root, at the root. */
const JSONS = ["migrations/qti/served/web.json", "packages/a/app.json", "data.json"] as const

/** A piece's text, by what it holds past its leading comments. */
type LoaderText =
	| "code"
	| "headed"
	| "line comments"
	| "more code"
	| "another JSON"
	| "trailing comment"
	| "open comment"

type DeclarationText = "code" | "headed" | "typed any" | "more code"

/** The loader texts the contract admits, and the declaration texts. */
const LOADERS_ADMITTED: ReadonlyArray<LoaderText> = ["code", "headed", "line comments"]

const DECLARATIONS_ADMITTED: ReadonlyArray<DeclarationText> = ["code", "headed"]

const HEADER = "/**\n * The loader of a login's served file, written by grizzle generate.\n */\n"

/** A loader's text for its JSON file's name. */
const loaderTextOf = (text: LoaderText, name: string): string => {
	const code = `import file from "./${name}" with { type: "json" }\n\nexport default file\n`
	const texts: Readonly<Record<LoaderText, string>> = {
		code,
		headed: `${HEADER}${code}`,
		"line comments": `// generated\n// by a tool\n${code}`,
		"more code": `${code}console.log(file)\n`,
		"another JSON": `import file from "./other.json" with { type: "json" }\n\nexport default file\n`,
		"trailing comment": `import file from "./${name}" with { type: "json" }\n\nexport default file // the file\n`,
		"open comment": `/* generated\n${code}`
	}
	return texts[text]
}

const DECLARATION_TEXTS: Readonly<Record<DeclarationText, string>> = {
	code: "declare const file: unknown\n\nexport default file\n",
	headed: `${HEADER}declare const file: unknown\n\nexport default file\n`,
	"typed any": "declare const file: any\n\nexport default file\n",
	"more code":
		"declare const file: unknown\n\nexport default file\nexport declare const more: number\n"
}

/** A JSON file and its pieces: whether the repository holds the JSON file, and its loader's and declaration's texts,
 * none for a piece it does not hold. */
type Loaded = Readonly<{
	json: string
	present: boolean
	loader: Option.Option<LoaderText>
	declaration: Option.Option<DeclarationText>
}>

/** A repository: its files of every extension, and its JSON files with their pieces. */
export type Repository = Readonly<{
	files: ReadonlyArray<readonly [path: string, refused: boolean]>
	loaded: ReadonlyArray<Loaded>
}>

const loaderGen: Gen<LoaderText> = element([
	"code",
	"headed",
	"line comments",
	"more code",
	"another JSON",
	"trailing comment",
	"open comment"
] as const)

const declarationGen: Gen<DeclarationText> = element([
	"code",
	"headed",
	"typed any",
	"more code"
] as const)

export const repositories: Gen<Repository> = (source) => ({
	files: Arr.dedupe(source.draw(array(element(FILES), { min: 0, max: 4 }))),
	loaded: Arr.map(
		Arr.dedupe(source.draw(array(element(JSONS), { min: 1, max: 2 }))),
		(json): Loaded => ({
			json,
			present: source.draw(boolean),
			loader: source.draw(option(loaderGen)),
			declaration: source.draw(option(declarationGen))
		})
	)
})

/** Whether a JSON file's pieces stand whole as the contract reads them: its file, its loader and its declaration
 * each held, each piece's text one it admits. */
const standsWhole = (loaded: Loaded): boolean =>
	loaded.present &&
	Option.exists(loaded.loader, (text) => Arr.contains(LOADERS_ADMITTED, text)) &&
	Option.exists(loaded.declaration, (text) => Arr.contains(DECLARATIONS_ADMITTED, text))

/** A repository's files by path, with each one's text where the rule reads it. */
const treeOf = (
	repository: Repository
): ReadonlyArray<readonly [path: string, text: Option.Option<string>]> => [
	...Arr.map(repository.files, ([path]) => [path, Option.none<string>()] as const),
	...Arr.flatMap(repository.loaded, (loaded) => {
		const name = Arr.lastNonEmpty(Str.split("/")(loaded.json))
		return [
			...(loaded.present ? [[loaded.json, Option.none<string>()] as const] : []),
			...Option.match(loaded.loader, {
				onNone: () => [],
				onSome: (text) => [[`${loaded.json}.mjs`, Option.some(loaderTextOf(text, name))] as const]
			}),
			...Option.match(loaded.declaration, {
				onNone: () => [],
				onSome: (text) => [[`${loaded.json}.d.mts`, Option.some(DECLARATION_TEXTS[text])] as const]
			})
		]
	})
]

const ROOT = "/repository"

/** The files the rule refuses in a repository, by path from its root, sorted. */
export const outcomeOf = (repository: Repository): ReadonlyArray<string> => {
	const tree = treeOf(repository)
	const texts = new Map(tree)
	return Arr.sort(
		Arr.map(
			tsOnlyExtensionFindings({
				root: ROOT,
				files: Arr.map(tree, ([path]) => path),
				textOf: (path) => Option.flatten(Option.fromUndefinedOr(texts.get(path)))
			}),
			(finding) => Str.slice(ROOT.length + 1)(finding.file)
		),
		Order.String
	)
}

/** The files the contract refuses: each file of another extension it refuses on its own, and both pieces of each JSON
 * file whose pieces do not stand whole, each piece the repository holds. */
export const expectedOf = (repository: Repository): ReadonlyArray<string> =>
	Arr.sort(
		[
			...Arr.map(
				Arr.filter(repository.files, ([, refused]) => refused),
				([path]) => path
			),
			...Arr.flatMap(repository.loaded, (loaded) =>
				standsWhole(loaded)
					? []
					: [
							...Option.match(loaded.loader, {
								onNone: () => [],
								onSome: () => [`${loaded.json}.mjs`]
							}),
							...Option.match(loaded.declaration, {
								onNone: () => [],
								onSome: () => [`${loaded.json}.d.mts`]
							})
						]
			)
		],
		Order.String
	)

/** The situation a JSON file's pieces put a repository in, where it holds a loader or a declaration. */
const loadedFeatures = (loaded: Loaded): ReadonlyArray<Feature> =>
	Option.match(loaded.loader, {
		onNone: () => (Option.isSome(loaded.declaration) ? ["a declaration without its loader"] : []),
		onSome: (text) => [
			...(standsWhole(loaded) ? ["a loader that stands whole" as const] : []),
			...(loaded.present ? [] : ["a loader without its JSON file" as const]),
			...(Option.isNone(loaded.declaration) ? ["a loader without its declaration" as const] : []),
			...(Arr.contains(LOADERS_ADMITTED, text) ? [] : ["a loader of other code" as const]),
			...(Option.exists(
				loaded.declaration,
				(declared) => !Arr.contains(DECLARATIONS_ADMITTED, declared)
			)
				? ["a declaration of other code" as const]
				: [])
		]
	})

/** The situations a repository reaches. */
export const featuresOf = (repository: Repository): ReadonlyArray<Feature> => [
	...Arr.map(repository.files, ([, refused]): Feature =>
		refused ? "a JavaScript file" : "a TypeScript file"
	),
	...Arr.flatMap(repository.loaded, loadedFeatures)
]
