/**
 * The budgets codemod's doc pass (scripts/codemod/budget-docs.ts): a stale `@derivation runs N` paragraph is restated
 * to the floor ⌈N / 4⌉ and the rotating stream run to its bound, keeping the rest of the paragraph's words in order
 * and every line around it as it stood, and a comment line still naming a runs count elsewhere is listed, not touched.
 * Oracle: the specification, over an exhausted box of counts, clauses, rests, widths and the lines around them.
 */
import { regex } from "arkregex"
import { Array as Arr, Effect, String as Str } from "effect"
import { assert } from "#assert.ts"
import { DOC_SITUATIONS, docCases, moduleOf, NAMING, PLAIN, TAG } from "#budget-docs.fixtures.ts"
import { docsRewritten } from "#codemod/budget-docs.ts"
import { property } from "#property.ts"

export const aStaleDerivationIsRestatedAndEveryOtherLineKept = property.exhaust(docCases, {
	box: "every count 1, 4, 5, 300 and 1,000, two clauses, a rest or none, widths 80 and 120, and nothing, a plain line or a line naming runs before it, and a tag, the comment's end or a blank line after it",
	needs: {},
	situations: DOC_SITUATIONS,
	check: (_resources, c) => (k) =>
		Effect.sync(() => {
			c.note(k.rest === "" ? "no rest" : "a rest after the clause")
			c.note(
				k.after === "a tag"
					? "a tag after it"
					: k.after === "a blank line"
						? "a blank line after it"
						: "the comment's end after it"
			)
			if (k.before === "a line naming runs") {
				c.note("a line naming runs before it")
			}
			const text = moduleOf(k)
			const out = docsRewritten(text)
			assert.equal(out.restated, 1, "the one stale paragraph is restated")
			assert.ok(!Str.includes("@derivation runs")(out.text), "no paragraph states runs")
			const words = Arr.filter(
				Str.split(out.text, regex("\\s+", "u")),
				(w) => w !== "" && w !== "*"
			)
			const at = Arr.findFirstIndex(words, (w) => w === "@derivation")
			const restated = Arr.join(Arr.drop(words, at._tag === "Some" ? at.value : 0), " ")
			assert.ok(
				Str.startsWith(`@derivation floor ${Math.ceil(k.count / 4)}, the floor stream it ran`)(
					restated
				),
				`the floor its runs ran: ${restated}`
			)
			if (k.rest !== "") {
				assert.ok(
					Str.includes(`; ${k.rest}`)(restated),
					"the rest of the paragraph stays, its words in order"
				)
			}
			for (const kept of [
				...(k.before === "a plain line" ? [PLAIN] : []),
				...(k.after === "the comment's end" ? [] : [TAG])
			]) {
				assert.ok(
					Arr.contains(Str.split(out.text, "\n"), kept),
					`the line around it stays: ${kept}`
				)
			}
			assert.equal(
				Arr.some(out.left, (l) => l.text === Str.trim(NAMING)),
				k.before === "a line naming runs",
				"a line naming runs elsewhere is listed, and only it"
			)
			assert.equal(
				Arr.contains(Str.split(out.text, "\n"), NAMING),
				k.before === "a line naming runs",
				"and left as it stood"
			)
		}),
	oracle: {
		kind: "specification",
		name: "the restated paragraph, the floor ⌈N / 4⌉, and every other line kept"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/scripts/codemod/budget-docs.ts",
			original: "const floor = Math.ceil(",
			replacement: "const floor = Math.floor(",
			why: "A count that is no multiple of four is restated to a floor one short of the one the budget keeps."
		},
		{
			file: "packages/testing/scripts/codemod/budget-docs.ts",
			original: `\t\t\tmatch[3] === undefined || Str.trim(match[3]) === "" ? "" : \`; \${Str.trim(match[3])}\``,
			replacement: '\t\t\t""',
			why: "The paragraph's words after its runs clause are dropped."
		},
		{
			file: "packages/testing/scripts/codemod/budget-docs.ts",
			original: "endsParagraph(more.value.body, next) || ",
			replacement: "",
			why: "The paragraph runs on into the next tag, which is folded into it and lost as a tag."
		},
		{
			file: "packages/testing/scripts/codemod/budget-docs.ts",
			original: "left.push({ line: i + 1, text: Str.trim(line) })",
			replacement: "void 0",
			why: "A line naming runs outside a derivation is never listed, so no one rewords it."
		}
	]
})
