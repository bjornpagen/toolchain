/**
 * The comments a tool reads, under the preset (src/preset.ts, src/oxlint/rules/no-comment.ts): no-comment keeps a
 * comment led by a tag a tool reads, and jsdoc/check-tag-names, as the preset holds a module to it, admits that tag, so
 * the JSX pragma TypeScript reads as a JSDoc block's `@jsxImportSource preact` passes the lint that kept it. The preset
 * admitted JSDoc's tags and the limits' alone, so it refused the pragma's JSDoc block, `@preserve`'s and the bundler
 * annotations' though no-comment kept them; the two rules now read one list of the tags (KEPT_TAGS).
 *
 * thePresetReportsACommentExactlyWhereNoToolReadsIt exhausts its box (tool-comments.fixtures.ts): a module's leading
 * comment, led by the JSX pragma, a legal notice's tag, a bundler's annotation or a tag no tool reads, as a JSDoc block,
 * a block or a line comment, linted by oxlint under the two rules exactly as the preset holds the module to them, with
 * the plugin loaded from the checkout (Checkout.dir, so a kill of no-comment reaches the oxlint process). A comment a
 * tool reads draws no report in any form; the tag no tool reads draws check-tag-names's refusal as a JSDoc block,
 * which no-comment keeps as documentation, and no-comment's as any other comment, so a run that loaded neither rule
 * fails too.
 *
 * Oracle: the specification, the preset's JSDoc for its tag check and no-comment's for the comments it keeps.
 */
import { assert } from "@bjornpagen/testing/assert"
import { Checkout } from "@bjornpagen/testing/checkout"
import { finite } from "@bjornpagen/testing/gen"
import { property } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Effect, type Option } from "effect"
import {
	toolCommentFeaturesOf,
	toolCommentRefusalsOf,
	toolCommentReportedOf,
	toolComments
} from "#oxlint/tool-comments.fixtures.ts"

/** Hold each module's leading comment to the codes the contract gives it. */
export const thePresetReportsACommentExactlyWhereNoToolReadsIt = property.exhaust(
	finite(toolComments),
	{
		box: "the JSX pragma, a legal notice's tags, a bundler's annotations and a tag no tool reads, each as a JSDoc block, a block and a line comment",
		needs: { dir: Scratch.dir, checkout: Checkout.dir },
		situations: [
			"the JSX pragma",
			"a legal notice",
			"a bundler's annotation",
			"a tag no tool reads",
			"a JSDoc block",
			"a line comment"
		],
		check:
			({ dir, checkout }, c) =>
			(cell) =>
				Effect.gen(function* () {
					c.noteAll(toolCommentFeaturesOf(cell))
					const scratch = yield* dir
					const tree = yield* checkout
					const reported: ReadonlyArray<Option.Option<string>> = yield* toolCommentReportedOf(
						scratch,
						tree,
						cell
					)
					assert.deepEqual(reported, toolCommentRefusalsOf(cell))
				}),
		oracle: {
			kind: "specification",
			name: "the preset's stated contract for its tag check and no-comment's for the comments it keeps"
		},
		kept: [],
		kills: [
			{
				file: "packages/devtools/src/preset.ts",
				original: "definedTags: [...LIMIT_TAGS, ...KEPT_TAGS]",
				replacement: "definedTags: [...LIMIT_TAGS]",
				why: "The preset admits JSDoc's tags and the limits' alone, as it did: the JSX pragma's JSDoc block, `@preserve`'s and the bundler annotations' draw check-tag-names though no-comment keeps them; those cells fail."
			},
			{
				file: "packages/devtools/src/oxlint/rules/no-comment.ts",
				original: '\t"__NO_SIDE_EFFECTS__",\n\t"jsxImportSource"\n',
				replacement: '\t"__NO_SIDE_EFFECTS__"\n',
				why: "The JSX pragma is no tool's comment: no-comment strips its block and line comments and check-tag-names refuses its JSDoc block; the pragma's cells fail."
			},
			{
				file: "packages/devtools/src/oxlint/rules/no-comment.ts",
				original: `\t...Arr.map(KEPT_TAGS, (tag) => \`@\${tag}\`),\n`,
				replacement: "\t...KEPT_TAGS,\n",
				why: "The rule reads a tool's tag without its `@`, so it keeps no tag-led comment but a declaration's JSDoc block: the block and line comments of every tag a tool reads fail."
			}
		]
	}
)
