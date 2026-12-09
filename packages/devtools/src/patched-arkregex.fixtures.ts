import type { CheckoutDir } from "@bjornpagen/testing/checkout"
import { element, type Gen } from "@bjornpagen/testing/gen"
import type { ScratchDir } from "@bjornpagen/testing/resources"
import { Array as Arr, Effect, FileSystem, String as Str } from "effect"
import { DiagnosticCategory } from "typescript/sync"
import { failureFrom } from "#shared/devtool.ts"
import { nativeSession, openProject } from "#shared/native-api.ts"

/**
 * The patched arkregex's box (patched-arkregex.test.ts): tests of regexes as qti-pie's call sites write them, each in
 * a line of its own, checked by the native compiler against the arkregex the checkout installs, which pnpm installs
 * patched (the root's patchedDependencies, patches/arkregex.patch). A regex whose pattern widens to string tests as a
 * boolean, so a string it does not match keeps string; a regex of a finite language still narrows a match to its
 * members; and a line that states the narrowing the patch removes, or a member outside the language, is refused.
 */

/** What a cell reaches. */
type Feature =
	| "a widened pattern's false branch"
	| "a literal pattern's guard"
	| "regex.as's false branch"
	| "a false branch read as never, refused"
	| "a match outside its language, refused"

/** One cell: its line's text, what it reaches, and whether the compiler refuses it. */
type Cell = Readonly<{ name: string; line: string; feature: Feature; refused: boolean }>

/** qti-pie's whitespace class body (processing alpha/text.ts whiteSpace), every escape of it a code point. */
const WHITE_SPACE =
	"\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000"

/** A pattern as a JavaScript string literal. */
const literal = (pattern: string): string => `"${Str.replaceAll("\\", "\\\\")(pattern)}"`

/** A cell whose regex widens to string: its false branch keeps string. */
const kept = (name: string, pattern: string): Cell => ({
	name,
	line: `export const ${name} = (s: string): true => { if (!regex(${literal(pattern)}, "u").test(s)) { const kept: Exact<typeof s, string> = true; return kept } return true }`,
	feature: "a widened pattern's false branch",
	refused: false
})

/** The box: qti-pie's four patterns at its joint pin (pantry grammar/domains.test.ts:296 and domains.ts:2266, pantry
 * vocab/derive/derive.ts:1615, processing alpha/operators/math-canonical.ts:73), a finite language, regex.as, and
 * the two lines the contract refuses. */
const CELLS: Arr.NonEmptyReadonlyArray<Cell> = [
	kept("printableAscii", "^[\\u0021-\\u007E]$"),
	kept("integerLexical", "^[+-]?[0-9]+$"),
	kept("digits", "^\\d+$"),
	kept("spaceFirst", `^[${WHITE_SPACE}]`),
	{
		name: "finite",
		line: `export const finite = (s: string): true => { if (regex("^(a|b)$", "u").test(s)) { const narrowed: Exact<typeof s, "a" | "b"> = true; return narrowed } return true }`,
		feature: "a literal pattern's guard",
		refused: false
	},
	{
		name: "dynamic",
		line: `export const dynamic = (s: string): true => { if (!regex.as("^x$").test(s)) { const kept: Exact<typeof s, string> = true; return kept } return true }`,
		feature: "regex.as's false branch",
		refused: false
	},
	{
		name: "neverBranch",
		line: `export const neverBranch = (s: string): never | true => { if (!regex("^[0-9]+$", "u").test(s)) { const gone: never = s; return gone } return true }`,
		feature: "a false branch read as never, refused",
		refused: true
	},
	{
		name: "outside",
		line: `export const outside = (s: string): true => { if (regex("^(a|b)$", "u").test(s)) { const c: "c" = s; void c } return true }`,
		feature: "a match outside its language, refused",
		refused: true
	}
]

/** How many cells the box holds. */
export const BOX = CELLS.length

/** The box: every cell. */
export const cells: Gen<Cell> = element(CELLS)

/** The program's lines before its first cell's. */
const FIRST_CELL = 2

/** The program: the installed arkregex's regex, an exact equality, and each cell on its own line. */
const programOf = (checkout: string, box: ReadonlyArray<Cell>): string =>
	Arr.join(
		[
			`import { regex } from "${checkout}/../../node_modules/arkregex/out/index.js"`,
			"type Exact<t, u> = [t] extends [u] ? ([u] extends [t] ? true : t) : t",
			...Arr.map(box, (cell) => cell.line),
			""
		],
		"\n"
	)

/** The program's compiler options: strict, nothing emitted, the patched declarations checked as well. */
const TSCONFIG = `{
	"compilerOptions": {
		"strict": true,
		"module": "nodenext",
		"moduleResolution": "nodenext",
		"target": "esnext",
		"noEmit": true,
		"skipLibCheck": false,
		"types": []
	},
	"files": ["cases.ts"]
}
`

/** The cells of `box` whose lines the native compiler refuses, by index. */
export const refusedCells = (dir: ScratchDir, checkout: CheckoutDir, box: ReadonlyArray<Cell>) =>
	Effect.scoped(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const write = (name: string, text: string) =>
				fs
					.writeFileString(`${dir}/${name}`, text)
					.pipe(Effect.mapError(failureFrom(`${name} could not be written`)))
			yield* write("package.json", '{ "type": "module" }\n')
			yield* write("tsconfig.json", TSCONFIG)
			yield* write("cases.ts", programOf(checkout, box))
			const api = yield* nativeSession({ cwd: dir })
			const project = yield* openProject({ api, config: `${dir}/tsconfig.json` })
			const diagnostics = project.program.getSemanticDiagnostics(`${dir}/cases.ts`)
			return Arr.dedupe(
				Arr.flatMap(diagnostics, (diagnostic) =>
					diagnostic.category === DiagnosticCategory.Error && diagnostic.startPosition !== undefined
						? [diagnostic.startPosition.line - FIRST_CELL]
						: []
				)
			)
		})
	)
