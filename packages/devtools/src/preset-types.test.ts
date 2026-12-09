/**
 * The preset's rule names (src/preset.ts), proven by the compiler: a toolchain rejects only a built-in rule, by its
 * canonical name, that the preset does not name (Rejectable), so a rejection never reaches a rule of the standard by a
 * respelling, a plugin's rule or a rule the preset sets; and a block's rules name each built-in rule by its canonical
 * name and name no rejected rule and no rule the preset builds from lists (ActiveRules), so no block brings a rejected
 * rule back or narrows the lists on its files, by any spelling oxlint reads as the rule.
 *
 * namesTyped exhausts its box: each rule the preset builds from lists and each rule the program's toolchain rejects
 * under every name oxlint reads as it, other built-in rules respelled, and the names a block may hold, each in an
 * `active` call of its own line; and the rules the preset names, plugin rules, respellings and rules a toolchain may
 * reject, each the one rejection of a toolchain of its own line. The program is written into a directory of its own and
 * checked by the native compiler against the checkout's preset. Each case's verdict is its own line's errors: one or
 * more where the case is refused, none where it is not.
 *
 * Oracle: the specification, the preset's JSDoc for Rejectable and ActiveRules.
 */
import { assert } from "@bjornpagen/testing/assert"
import { Checkout } from "@bjornpagen/testing/checkout"
import { finite } from "@bjornpagen/testing/gen"
import { property } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Array as Arr, Effect } from "effect"
import { BOX, cells as box, checkedLines, featureOf, refused } from "#preset-types.fixtures.ts"

export const namesTyped = property.exhaustBatched(finite(box), {
	box: "every rule the preset builds from lists and every rejected rule under every name oxlint reads as it, other built-in rules respelled and the names a block may hold, in a block; and the rules the preset names, plugin rules, respellings and rules a toolchain may reject, rejected",
	needs: { dir: Scratch.dir, checkout: Checkout.dir },
	situations: [
		"a listed rule a block names",
		"a rejected rule a block names",
		"a respelled rule a block names",
		"a rule a block may name",
		"a rule the preset names, rejected",
		"a plugin rule, rejected",
		"a respelled rule, rejected",
		"a rule a toolchain may reject"
	],
	window: BOX,
	batches: 1,
	show: (cell) => `${cell.site}: ${cell.rule}`,
	checkAll:
		({ dir, checkout }) =>
		(cells) =>
			Effect.gen(function* () {
				for (const [cell, c] of cells) {
					c.note(featureOf(cell))
				}
				const scratch = yield* dir
				const tree = yield* checkout
				const erring = yield* checkedLines(
					scratch,
					tree,
					Arr.map(cells, ([cell]) => cell)
				)
				return Arr.map(cells, ([cell], at) =>
					Effect.sync(() => {
						assert.equal(Arr.contains(erring, at), refused(cell))
					})
				)
			}),
	oracle: {
		kind: "specification",
		name: "the preset's stated contract for Rejectable and ActiveRules"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/preset.ts",
			original: "\tPartial<Record<Respelled, never>> &\n",
			replacement: "",
			why: "A block may respell a built-in rule bare or under `typescript/`: `no-unused-vars` brings the rejected rule back over its `off`, `no-unassigned-import` replaces the allowed imports; those cells compile and fail."
		},
		{
			file: "packages/devtools/src/preset.ts",
			original:
				'type AliasPrefix =\n\t| "@typescript-eslint"\n\t| "typescript-eslint"\n\t| "import-x"\n\t| "react-hooks"\n\t| "jsx_a11y"\n\t| "react_perf"\n\t| "@next"\n\t| "deepscan"\n',
			replacement: "type AliasPrefix =\n",
			why: "A block may name a rule under one of oxlint's named alias prefixes (`@typescript-eslint/`, `import-x/`, `jsx_a11y/`): `import-x/no-self-import` brings the rejected rule back; those cells compile and fail."
		},
		{
			file: "packages/devtools/src/preset.ts",
			original: "\tPartial<Record<Rejected | ListedRule, never>>",
			replacement: "\tPartial<Record<Rejected, never>>",
			why: "A block may name a listed rule by its canonical name and replace the lists on its files, the shared bans with them; those cells compile and fail."
		},
		{
			file: "packages/devtools/src/preset.ts",
			original: "\tPartial<Record<Rejected | ListedRule, never>>",
			replacement: "\tPartial<Record<ListedRule, never>>",
			why: "A block may name a rejected rule by its canonical name, which the `off` spread after it overrides unseen, so the block reads as turning the rule on where it stays off; those cells compile and fail."
		},
		{
			file: "packages/devtools/src/preset.ts",
			original: "type Rejectable = Exclude<BuiltInRule, StandardRule>",
			replacement: "type Rejectable = BuiltInRule",
			why: "A toolchain may reject a rule the preset names, and the `off` spread last in every block turns the standard's rule off; those cells compile and fail."
		},
		{
			file: "packages/devtools/src/preset.ts",
			original: "\t| ListedRule\n\t| keyof typeof VITEST_RULES",
			replacement: "\t| ListedRule",
			why: "A toolchain may reject the testing library's Vitest rules, which test scope's block holds at error and its `off` then turns off; those cells compile and fail."
		},
		{
			file: "packages/devtools/src/preset.ts",
			original:
				'type Unrejectable<T extends Toolchain> = Exclude<keyof T["rejected"]["rules"], Rejectable>',
			replacement:
				'type Unrejectable<T extends Toolchain> = Extract<keyof T["rejected"]["rules"], StandardRule>',
			why: "A toolchain may reject a respelling or a plugin rule, as it could before: `no-restricted-imports` turns the shared bans off after every block's lists, `testing/no-sleep-wait` the testing library's rule; those cells compile and fail."
		}
	]
})
