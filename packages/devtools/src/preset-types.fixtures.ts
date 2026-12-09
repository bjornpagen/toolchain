import type { CheckoutDir } from "@bjornpagen/testing/checkout"
import { element, type Gen } from "@bjornpagen/testing/gen"
import type { ScratchDir } from "@bjornpagen/testing/resources"
import { Array as Arr, Effect, FileSystem } from "effect"
import { DiagnosticCategory } from "typescript/sync"
import { failureFrom } from "#shared/devtool.ts"
import { nativeSession, openProject } from "#shared/native-api.ts"

/**
 * The rule names' box (preset-types.test.ts): names a block's rules hold and names a toolchain rejects, each refused or
 * not, and the program that writes each in a line of its own, a block's in an `active` call of a standard that rejects
 * REJECTED, a rejection in a `standard` call of a toolchain that rejects it alone, checked by the native compiler
 * against the checkout's preset. Every respelling in the box is one oxlint 1.96.0 reads as the rule it names
 * (`oxlint --print-config` over a configuration of every built-in plugin, one rule at a time; a bare name two plugins'
 * rules share reads as the first's, `no-focused-tests` as jest's).
 */

/** What a case is: a block's rules naming a rule, or a toolchain rejecting one. */
type Site = "block" | "toolchain"

type Feature =
	| "a listed rule a block names"
	| "a rejected rule a block names"
	| "a respelled rule a block names"
	| "a rule a block may name"
	| "a rule the preset names, rejected"
	| "a plugin rule, rejected"
	| "a respelled rule, rejected"
	| "a rule a toolchain may reject"

/** One cell: where a name is written, the name, and what it is. */
type Cell = Readonly<{ site: Site; rule: string; feature: Feature }>

/** The rules the program's toolchain rejects, which a block names under every spelling oxlint reads as each. */
const REJECTED = ["eslint/no-unused-vars", "import/no-self-import"] as const

/** The features whose cells the contract refuses. */
const REFUSED: ReadonlyArray<Feature> = [
	"a listed rule a block names",
	"a rejected rule a block names",
	"a respelled rule a block names",
	"a rule the preset names, rejected",
	"a plugin rule, rejected",
	"a respelled rule, rejected"
]

/** The names of one feature at one site. */
const cellsOf = (
	site: Site,
	feature: Feature,
	rules: Arr.NonEmptyReadonlyArray<string>
): Arr.NonEmptyReadonlyArray<Cell> => Arr.map(rules, (rule) => ({ site, rule, feature }))

/** Every cell of the box. */
const CELLS: Arr.NonEmptyReadonlyArray<Cell> = [
	...cellsOf("block", "a listed rule a block names", [
		"eslint/no-restricted-imports",
		"no-restricted-imports",
		"typescript/no-restricted-imports",
		"@typescript-eslint/no-restricted-imports",
		"typescript-eslint/no-restricted-imports",
		"eslint-plugin-eslint/no-restricted-imports",
		"eslint/no-restricted-globals",
		"no-restricted-globals",
		"eslint/no-restricted-properties",
		"no-restricted-properties",
		"import/no-unassigned-import",
		"no-unassigned-import",
		"import-x/no-unassigned-import",
		"eslint-plugin-import/no-unassigned-import"
	]),
	...cellsOf("block", "a rejected rule a block names", [
		...REJECTED,
		"no-unused-vars",
		"typescript/no-unused-vars",
		"@typescript-eslint/no-unused-vars",
		"typescript-eslint/no-unused-vars",
		"eslint-plugin-eslint/no-unused-vars",
		"no-self-import",
		"import-x/no-self-import",
		"eslint-plugin-import/no-self-import"
	]),
	...cellsOf("block", "a respelled rule a block names", [
		"no-debugger",
		"typescript/no-shadow",
		"@typescript-eslint/no-explicit-any",
		"react-hooks/rules-of-hooks",
		"jsx_a11y/alt-text",
		"react_perf/jsx-no-new-object-as-prop",
		"@next/next/no-img-element",
		"@next/no-img-element",
		"deepscan/bad-array-method-on-arguments",
		"import-x/no-cycle",
		"eslint-plugin-react/jsx-key",
		"jsx-key",
		"consistent-return"
	]),
	...cellsOf("block", "a rule a block may name", [
		"eslint/no-debugger",
		"eslint/no-restricted-exports",
		"typescript/no-explicit-any",
		"typescript/consistent-return",
		"react/rules-of-hooks",
		"jsx-a11y/alt-text",
		"react-perf/jsx-no-new-object-as-prop",
		"nextjs/no-img-element",
		"oxc/bad-array-method-on-arguments",
		"import/no-cycle",
		"devtools/no-try",
		"testing/no-sleep-wait",
		"better-tailwindcss/no-unknown-classes"
	]),
	...cellsOf("toolchain", "a rule the preset names, rejected", [
		"eslint/no-shadow",
		"react/hooks",
		"promise/valid-params",
		"eslint/no-console",
		"eslint/no-restricted-imports",
		"eslint/no-restricted-globals",
		"eslint/no-restricted-properties",
		"import/no-unassigned-import",
		"vitest/no-focused-tests",
		"vitest/no-restricted-vi-methods"
	]),
	...cellsOf("toolchain", "a plugin rule, rejected", [
		"devtools/no-try",
		"devtools/no-comment",
		"testing/no-sleep-wait",
		"testing/test-module-shape",
		"better-tailwindcss/no-unknown-classes",
		"acme/own-rule"
	]),
	...cellsOf("toolchain", "a respelled rule, rejected", [
		"no-shadow",
		"typescript/no-shadow",
		"@typescript-eslint/no-shadow",
		"no-restricted-imports",
		"typescript/no-restricted-imports",
		"@typescript-eslint/no-restricted-imports",
		"no-unassigned-import",
		"import-x/no-unassigned-import",
		"react-hooks/hooks",
		"no-console",
		"eslint-plugin-vitest/no-focused-tests",
		"no-focused-tests",
		"no-debugger",
		"jsx_a11y/alt-text",
		"@next/next/no-img-element",
		"deepscan/bad-array-method-on-arguments"
	]),
	...cellsOf("toolchain", "a rule a toolchain may reject", [
		"eslint/no-debugger",
		"eslint/no-unused-vars",
		"typescript/consistent-return",
		"import/no-self-import",
		"jsx-a11y/alt-text",
		"nextjs/no-img-element",
		"vitest/no-conditional-expect"
	])
]

/** How many cells the box holds, the property's window: one compiler run checks them all. */
export const BOX = CELLS.length

/** The box: every cell. */
export const cells: Gen<Cell> = element(CELLS)

export const featureOf = (cell: Cell): Feature => cell.feature

/** Whether the contract refuses a cell. */
export const refused = (cell: Cell): boolean => Arr.contains(REFUSED, cell.feature)

/** The program's first case line, 0-based, after its imports and the standard it binds. */
const FIRST_CASE = 3

/** The toolchain of one program line, rejecting `rules`. */
const toolchainOf = (rules: ReadonlyArray<string>): string =>
	`toolchain({ rejected: { rules: { ${Arr.join(
		Arr.map(rules, (rule) => `"${rule}": "a reason"`),
		", "
	)} }, diagnostics: {} }, exceptions: [], effectFree: [], packs: {}, bannedPackages: [] })`

/** One cell's line of the program. */
const lineOf = (cell: Cell, at: number): string => {
	switch (cell.site) {
		case "block":
			return `export const case${at} = active({ "${cell.rule}": "off" })`
		case "toolchain":
			return `export const case${at} = standard(${toolchainOf([cell.rule])})`
	}
}

const programOf = (checkout: string, cells: ReadonlyArray<Cell>): string =>
	Arr.join(
		[
			`import { toolchain } from "${checkout}/src/config.ts"`,
			`import { standard } from "${checkout}/src/preset.ts"`,
			`const { active } = standard(${toolchainOf(REJECTED)})`,
			...Arr.map(cells, lineOf),
			""
		],
		"\n"
	)

/** The program's compiler options: the strictness the preset's callers check under, and nothing emitted. */
const TSCONFIG = `{
	"compilerOptions": {
		"strict": true,
		"exactOptionalPropertyTypes": true,
		"module": "nodenext",
		"moduleResolution": "nodenext",
		"target": "esnext",
		"noEmit": true,
		"allowImportingTsExtensions": true,
		"skipLibCheck": true,
		"types": []
	},
	"files": ["cases.ts"]
}
`

/** The cells whose lines the compiler finds an error on, by their place in the program. */
export const checkedLines = (dir: ScratchDir, checkout: CheckoutDir, cells: ReadonlyArray<Cell>) =>
	Effect.scoped(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const write = (name: string, text: string) =>
				fs
					.writeFileString(`${dir}/${name}`, text)
					.pipe(Effect.mapError(failureFrom(`${name} could not be written`)))
			yield* write("package.json", '{ "type": "module" }\n')
			yield* write("tsconfig.json", TSCONFIG)
			yield* write("cases.ts", programOf(checkout, cells))
			const api = yield* nativeSession({ cwd: dir })
			const project = yield* openProject({ api, config: `${dir}/tsconfig.json` })
			const diagnostics = project.program.getSemanticDiagnostics(`${dir}/cases.ts`)
			return Arr.dedupe(
				Arr.flatMap(diagnostics, (diagnostic) =>
					diagnostic.category === DiagnosticCategory.Error && diagnostic.startPosition !== undefined
						? [diagnostic.startPosition.line - FIRST_CASE]
						: []
				)
			)
		})
	)
