import type { CheckoutDir } from "@bjornpagen/testing/checkout"
import { element, type Gen } from "@bjornpagen/testing/gen"
import type { ScratchDir } from "@bjornpagen/testing/resources"
import { Array as Arr, Effect, FileSystem } from "effect"
import { DiagnosticCategory } from "typescript/sync"
import { failureFrom } from "#shared/devtool.ts"
import { nativeSession, openProject } from "#shared/native-api.ts"

/**
 * The case-draws box (case-draws.test.ts): each callback a property states that is handed its case, under each of its
 * constructors, using the case by a draw, refused, or by a measure, admitted; and the program that writes each in an
 * export of its own line, checked by the native compiler against the checkout's testing library.
 */

/** Where a property is handed its case: a constructor's check, or a harness's callback on the case's resources. */
const SITES = ["explore", "exhaust", "batched", "exhaustBatched", "stateful"] as const

export type Site = (typeof SITES)[number]

/** How a callback uses its case: a draw, which no property's case has, or a measure, which every one has. */
const USES = ["a draw", "a measure"] as const

export type Use = (typeof USES)[number]

/** One cell: where the case is handed, and how the callback uses it. */
export type Cell = Readonly<{ site: Site; use: Use }>

export type Feature = "a draw refused" | "a measure admitted"

/** The box: every site, each by every use. */
export const cells: Gen<Cell> = (source) => ({
	site: source.draw(element(SITES)),
	use: source.draw(element(USES))
})

export const featureOf = (cell: Cell): Feature =>
	cell.use === "a draw" ? "a draw refused" : "a measure admitted"

/** A use of the case `c` as one statement. */
const statementOf = (use: Use): string =>
	use === "a draw" ? "c.draw(int(0, 1))" : 'c.measure("x", 1)'

/** What every property states beside its space and its check. */
const STATED =
	'needs: {}, situations: ["x"], oracle: { kind: "universal", name: "none" }, kept: [], kills: []'

/** One cell's export, on one line: a property whose callback is handed its case and uses it as the cell says. */
const caseOf = (cell: Cell, at: number): string => {
	const use = statementOf(cell.use)
	switch (cell.site) {
		case "explore":
			return `export const case${at} = property.explore(int(0, 1), { ${STATED}, check: (_resources, c) => () => Effect.sync(() => { ${use} }) })`
		case "exhaust":
			return `export const case${at} = property.exhaust(finite(int(0, 1)), { box: "0 and 1", ${STATED}, check: (_resources, c) => () => Effect.sync(() => { ${use} }) })`
		case "batched":
			return `export const case${at} = property.batched(int(0, 1), { ${STATED}, window: 2, batches: 1, checkAll: () => (cases) => Effect.sync(() => Arr.map(cases, ([, c]) => Effect.sync(() => { ${use} }))) })`
		case "exhaustBatched":
			return `export const case${at} = property.exhaustBatched(finite(int(0, 1)), { box: "0 and 1", ${STATED}, window: 2, batches: 1, checkAll: () => (cases) => Effect.sync(() => Arr.map(cases, ([, c]) => Effect.sync(() => { ${use} }))) })`
		case "stateful":
			return `export const case${at} = property.stateful({ kind: "reactive", machine: CHANNEL, mix: channelMixes, real: (_resources, c) => () => Effect.sync(() => { ${use}; return channelReal(channelOf({ capacity: 1, reorders: false, leaksDropped: false })) }) }, { size: { min: 0, max: 1 }, needs: {}, situations: [], oracle: { kind: "universal", name: "none" }, kept: [], kills: [] })`
	}
}

/** The program's first case line, 0-based, after its imports. */
const FIRST_CASE = 5

const programOf = (root: string, cells: ReadonlyArray<Cell>): string => {
	const testing = `${root}/packages/testing`
	return Arr.join(
		[
			`import { Array as Arr, Effect } from "${root}/node_modules/effect/dist/index.js"`,
			`import { CHANNEL, channelMixes, channelOf, channelReal } from "${testing}/src/channel.fixtures.ts"`,
			`import { finite, int } from "${testing}/src/gen.ts"`,
			`import { property } from "${testing}/src/property.ts"`,
			"void Arr",
			...Arr.map(cells, caseOf),
			""
		],
		"\n"
	)
}

/** The program's compiler options: the strictness the library's callers check under, and nothing emitted. */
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

/**
 * The cells whose lines the compiler finds an error on, by their place in the program, checked against the testing
 * library of the checkout's repository (the dev tools' package's root, two folders up), and its Effect.
 */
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
			yield* write("cases.ts", programOf(`${checkout}/../..`, cells))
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
