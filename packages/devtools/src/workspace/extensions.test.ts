/**
 * The workspace gate's ts-only-extensions rule (src/workspace/extensions.ts), searched over repositories drawn from a
 * grammar of its contract (extensions.fixtures.ts): files of every extension it tells apart, among them names that only
 * end like a JSON file's loader, and JSON files each with or without its file, its loader and its declaration, each
 * piece's text its code alone, after a header or line comments, or another (more code, another JSON's import, a comment
 * after the code or left open, a declaration typed any). The rule must refuse exactly each file of a JavaScript
 * extension, or TypeScript's of a module kind, but both pieces of a JSON file's loader that stands whole: its JSON file,
 * its loader and its declaration each held, each piece's code its own alone.
 *
 * Oracle: the specification, the rule's JSDoc read over the texts its grammar draws, each drawn as one the contract
 * admits or refuses. Features: a TypeScript file, a JavaScript file, a loader that stands whole, one without its JSON
 * file, one without its declaration, a declaration without its loader, a loader of other code, a declaration of other
 * code.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import { expectedOf, featuresOf, outcomeOf, repositories } from "#workspace/extensions.fixtures.ts"

/** Refuse exactly each JavaScript file of a repository but the pieces of a JSON file's loader that stands whole. */
export const theOneJavaScriptAdmittedIsAJsonFilesLoaderThatStandsWhole = property.explore(
	repositories,
	{
		needs: {},
		situations: [
			"a TypeScript file",
			"a JavaScript file",
			"a loader that stands whole",
			"a loader without its JSON file",
			"a loader without its declaration",
			"a declaration without its loader",
			"a loader of other code",
			"a declaration of other code"
		],
		check: (_resources, c) => (repository) =>
			Effect.sync(() => {
				c.noteAll(featuresOf(repository))
				assert.deepEqual(outcomeOf(repository), expectedOf(repository))
			}),
		oracle: {
			kind: "specification",
			name: "the rule's stated contract over the texts its grammar draws"
		},
		kept: [],
		kills: [
			{
				file: "packages/devtools/src/workspace/extensions.ts",
				original: "\t\tArr.contains(tree.files, json) &&\n",
				replacement: "",
				why: "A loader whose JSON file is absent passes the gate, so a module that imports it fails at run time where the gate passed it; the property fails for every loader without its JSON file."
			},
			{
				file: "packages/devtools/src/workspace/extensions.ts",
				original: "\t\t\t\tsameLines(codeOf(text), piece.code(name))\n",
				replacement: "\t\t\t\ttrue\n",
				why: "Any code in a file named as a JSON file's loader or declaration passes the gate, so the one JavaScript a repository holds may be any JavaScript; the property fails for every loader or declaration of other code."
			},
			{
				file: "packages/devtools/src/workspace/extensions.ts",
				original: "\t\tArr.every(PIECES, (piece) =>\n",
				replacement: "\t\tArr.every([PIECES[0]], (piece) =>\n",
				why: "A loader passes without its declaration, so TypeScript reads the loader itself: with allowJs off it types the import as none, with it on it parses the JSON the loader imports, megabytes in every program; the property fails for every loader without its declaration."
			},
			{
				file: "packages/devtools/src/workspace/extensions.ts",
				original: `\t\t\t\`import file from "./\${name}" with { type: "json" }\`,\n`,
				replacement: '\t\t\t`import file from "./other.json" with { type: "json" }`,\n',
				why: "A loader's import is not held to the JSON file beside it, so a loader that serves another JSON file passes, one no declaration types; the property fails for the loader of another JSON and for every loader of its own."
			},
			{
				file: "packages/devtools/src/workspace/extensions.ts",
				original: 'Arr.map(Str.split("\\n")(pastComments(text)), Str.trim)',
				replacement: 'Arr.map(Str.split("\\n")(text), Str.trim)',
				why: "A piece past a leading comment is refused, every loader and declaration grizzle generate writes, whose header says what it is; the property fails for every headed or commented piece."
			},
			{
				file: "packages/devtools/src/workspace/extensions.ts",
				original: "\t\t\t\t\tonSome: (end) => pastComments(Str.slice(end + close.length)(body))\n",
				replacement: "\t\t\t\t\tonSome: (end) => Str.slice(end + close.length)(body)\n",
				why: "Only a piece's first leading comment is passed, so a piece led by two comments is refused; the property fails for every piece led by line comments."
			},
			{
				file: "packages/devtools/src/workspace/extensions.ts",
				original: '".mjs", ".cjs", ".mts", ".cts"]',
				replacement: '".mjs", ".cjs"]',
				why: "A TypeScript module of another kind (.mts, .cts) passes the gate, so a repository's code is of three module kinds where it states one; the property fails for every such file."
			},
			{
				file: "packages/devtools/src/workspace/extensions.ts",
				original: " &&\n\t\t!Option.exists(jsonOf(file), (json) => loaded(tree, json))\n",
				replacement: "\n",
				why: "Every JavaScript extension is refused, as it was, so a consumer cannot commit the loaders grizzle generate writes beside its served files; the property fails for every loader that stands whole."
			}
		]
	}
)
