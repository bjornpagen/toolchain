import type { CheckoutDir } from "@bjornpagen/testing/checkout"
import { element, type Gen } from "@bjornpagen/testing/gen"
import type { ScratchDir } from "@bjornpagen/testing/resources"
import { Array as Arr, Effect, FileSystem, Option, Schema } from "effect"
import { NO_CATEGORIES, oxlintDiagnostics } from "#oxlint/prove.ts"
import { configOf, heldRulesOf } from "#preset.fixtures.ts"
import { failureFrom } from "#shared/devtool.ts"

/**
 * The comment box (tool-comments.test.ts): a module's leading comment, led by a tag a tool reads (the JSX pragma, a
 * legal notice's, a bundler's annotations) or by a tag no tool reads, written as a JSDoc block, a block or a line
 * comment; and the codes oxlint reports on the module under no-comment and jsdoc/check-tag-names as the preset holds a
 * module to them, beside what the preset's contract says it reports. The texts are written out here, not read from
 * the rule's list, so a tag the rule stops keeping shows.
 */

/** The tag no tool reads. */
const UNREAD = "@madeUp x"

/** The comments' texts: each tag a tool reads, with the word it takes, and the tag no tool reads. */
const TEXTS = [
	"@jsxImportSource preact",
	"@license MIT",
	"@preserve kept",
	"@__PURE__",
	"@__NO_SIDE_EFFECTS__",
	UNREAD
] as const

const FORMS = ["JSDoc", "block", "line"] as const

export type ToolComment = Readonly<{
	text: (typeof TEXTS)[number]
	form: (typeof FORMS)[number]
}>

type Feature =
	| "the JSX pragma"
	| "a legal notice"
	| "a bundler's annotation"
	| "a tag no tool reads"
	| "a JSDoc block"
	| "a line comment"

/** The box: each text in each form. */
export const toolComments: Gen<ToolComment> = (source) => ({
	text: source.draw(element(TEXTS)),
	form: source.draw(element(FORMS))
})

const textFeatureOf = (cell: ToolComment): Feature => {
	switch (cell.text) {
		case "@jsxImportSource preact":
			return "the JSX pragma"
		case "@license MIT":
		case "@preserve kept":
			return "a legal notice"
		case "@__PURE__":
		case "@__NO_SIDE_EFFECTS__":
			return "a bundler's annotation"
		case UNREAD:
			return "a tag no tool reads"
	}
}

const formFeaturesOf = (cell: ToolComment): ReadonlyArray<Feature> => {
	switch (cell.form) {
		case "JSDoc":
			return ["a JSDoc block"]
		case "block":
			return []
		case "line":
			return ["a line comment"]
	}
}

export const toolCommentFeaturesOf = (cell: ToolComment): ReadonlyArray<Feature> => [
	textFeatureOf(cell),
	...formFeaturesOf(cell)
]

/** The code oxlint gives a tag check-tag-names refuses. */
const TAG_REFUSAL = "jsdoc(check-tag-names)"

/** The code oxlint gives a comment no-comment strips. */
const STRIPPED = "devtools(no-comment)"

/** What the preset's contract says oxlint reports on the module, by code: nothing for a comment a tool reads, in any
 * form, since no-comment keeps it and check-tag-names admits its tag; for the tag no tool reads, check-tag-names's
 * refusal of its JSDoc block, which no-comment keeps as the declaration's documentation, and no-comment's of its block
 * or line comment. */
export const toolCommentRefusalsOf = (cell: ToolComment): ReadonlyArray<Option.Option<string>> => {
	if (cell.text !== UNREAD) {
		return []
	}
	return [Option.some(cell.form === "JSDoc" ? TAG_REFUSAL : STRIPPED)]
}

const commentOf = (cell: ToolComment): string => {
	switch (cell.form) {
		case "JSDoc":
			return `/** ${cell.text} */`
		case "block":
			return `/* ${cell.text} */`
		case "line":
			return `// ${cell.text}`
	}
}

/** The case's module: the comment, then a declaration of JSX the comment leads. */
const MODULE = "src/module.tsx"

/** The rules the module runs under, as the preset holds a module of a project that states no lists of its own. */
const heldRules = heldRulesOf(
	configOf({
		root: {
			restrictedImports: { paths: [], patterns: [] },
			restrictedGlobals: [],
			restrictedProperties: []
		},
		restrictions: [],
		library: [],
		readers: [],
		effectFree: []
	}),
	MODULE
)

/** The oxlint configuration the module runs under: no category, the plugin from the checkout (Checkout.dir, so a
 * mutant of no-comment is the rule oxlint loads), and the two rules exactly as the preset holds the module to them. */
const configTextOf = (checkout: CheckoutDir) =>
	Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
		plugins: ["jsdoc"],
		jsPlugins: [`${checkout}/src/oxlint-plugin.ts`],
		categories: NO_CATEGORIES,
		rules: {
			"jsdoc/check-tag-names": heldRules["jsdoc/check-tag-names"],
			"devtools/no-comment": heldRules["devtools/no-comment"]
		}
	})

/** The codes oxlint reports on the comment's module, each once (none for a diagnostic without one, such as a parse
 * error's), written with its configuration into the scratch directory. */
export const toolCommentReportedOf = (dir: ScratchDir, checkout: CheckoutDir, cell: ToolComment) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const write = (name: string, text: string) =>
			fs
				.writeFileString(`${dir}/${name}`, text)
				.pipe(Effect.mapError(failureFrom(`${name} could not be written`)))
		const config = yield* configTextOf(checkout).pipe(
			Effect.mapError(failureFrom("the configuration does not encode as JSON"))
		)
		yield* write(".oxlintrc.json", config)
		yield* fs
			.makeDirectory(`${dir}/src`)
			.pipe(Effect.mapError(failureFrom("src could not be made")))
		yield* write(MODULE, `${commentOf(cell)}\nexport const a = <b />\n`)
		const diagnostics = yield* oxlintDiagnostics({
			config: `${dir}/.oxlintrc.json`,
			cwd: dir,
			files: [MODULE]
		})
		return Arr.dedupe(Arr.map(diagnostics, (diagnostic) => Option.fromUndefinedOr(diagnostic.code)))
	})
