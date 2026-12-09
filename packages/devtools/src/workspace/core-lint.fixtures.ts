/**
 * What core-lint.test.ts reads: the configurations of src/workspace/fixtures/core-lint, each with how oxlint reads it
 * and what it lacks of the core set by the rule's contract.
 */
import { boolean, element, finite } from "@bjornpagen/testing/gen"
import { Array as Arr } from "effect"
import { CORE_RULES } from "#preset.ts"
import type { ForeignTree } from "#shared/git.ts"
import type { CoreFaults, LintConfiguration, SilentRule } from "#workspace/core-lint.ts"

/** A configuration of the box: one on another preset; one that loads the plugin and holds two core rules; one that loads
 * it under a name of its own beside a plugin named by its package (each form of oxlint's plugin entry) and holds the
 * same two; one that loads it by a package's import; one that names the plugin and the core rules by hand as they stood
 * before the newest; one that holds the same two and turns on rules of built-in plugins it does not load; one that
 * turns on a rule of a built-in plugin it loads, which oxlint's resolution spells otherwise; one that turns a rule of a
 * plugin it does not load off as `allow`; one that turns off a rule a configuration it extends turns on; one that turns
 * on at its top a rule whose plugin an override alone loads; a JSON one that extends by its path a JSON one in another
 * directory, which loads the plugin and turns on a rule of a plugin neither loads; a JSON one with comments and a
 * trailing comma, which turns on such a rule; and one the preset's standard builds. */
type CoreConfiguration =
	| "bare"
	| "partial"
	| "aliased"
	| "by-package"
	| "hand-wired"
	| "silent"
	| "respelled"
	| "allowed"
	| "extends-off"
	| "masked"
	| "path-extends"
	| "commented"
	| "preset"

const CONFIGURATIONS = [
	"bare",
	"partial",
	"aliased",
	"by-package",
	"hand-wired",
	"silent",
	"respelled",
	"allowed",
	"extends-off",
	"masked",
	"path-extends",
	"commented",
	"preset"
] as const satisfies ReadonlyArray<CoreConfiguration>

export const coreConfigurations = finite((source) => source.draw(element(CONFIGURATIONS)))

/** The configuration as oxlint reads it, its file relative to the dev tools' package: the JSON ones by their names, every
 * other a TypeScript module. */
export const lintConfigurationOf = (configuration: CoreConfiguration): LintConfiguration => {
	const directory = "src/workspace/fixtures/core-lint"
	switch (configuration) {
		case "path-extends":
			return { kind: "json", file: `${directory}/path-extends.json` }
		case "commented":
			return { kind: "json", file: `${directory}/commented.jsonc` }
		case "bare":
		case "partial":
		case "aliased":
		case "by-package":
		case "hand-wired":
		case "silent":
		case "respelled":
		case "allowed":
		case "extends-off":
		case "masked":
		case "preset":
			return { kind: "module", file: `${directory}/${configuration}.config.ts` }
	}
}

/** The core rules the toolchain added after the hand-wired configuration was written, which it therefore lacks. */
const ADDED_SINCE_HAND_WIRING: ReadonlyArray<string> = [
	"devtools/no-variadic-callback",
	"devtools/grizzle-star-imports"
]

/** The core rules a configuration holds at error, by its text: none, every one but those added since the hand-wired one
 * was written, all, or two. */
const heldOf = (configuration: CoreConfiguration): ReadonlyArray<string> => {
	switch (configuration) {
		case "bare":
			return []
		case "hand-wired":
			return Arr.filter(CORE_RULES, (rule) => !Arr.contains(ADDED_SINCE_HAND_WIRING, rule))
		case "preset":
			return CORE_RULES
		case "partial":
		case "aliased":
		case "by-package":
		case "silent":
		case "respelled":
		case "allowed":
		case "extends-off":
		case "masked":
		case "path-extends":
		case "commented":
			return ["devtools/no-comment", "devtools/no-raw-regexp"]
	}
}

/** A rule at a configuration's top. */
const atTop = (rule: string): SilentRule => ({ rule, place: { kind: "top" } })

/**
 * The rules a configuration turns on where no plugin its scope loads runs them, scope by scope, in name order within
 * each: the silent one's jsdoc and promise rules at its top and react's in its override, never its react rule turned
 * off or its override's vitest rule, which the override loads; the masked one's vitest rule at its top, which only its
 * override loads; the JSON one's promise rule, which the configuration it extends turns on; and the commented one's
 * jsdoc rule. None for any other: the respelled one's jsx-a11y rule, which its plugin runs, the allowed one's jsdoc
 * rule, which `allow` turns off, and the jsdoc rule the extends-off one turns off over the configuration it extends.
 */
const silentOf = (configuration: CoreConfiguration): ReadonlyArray<SilentRule> => {
	switch (configuration) {
		case "silent":
			return [
				atTop("jsdoc/check-tag-names"),
				atTop("promise/prefer-await-to-then"),
				{ rule: "react/no-danger", place: { kind: "override", index: 0, files: ["**/*.test.ts"] } }
			]
		case "masked":
			return [atTop("vitest/no-focused-tests")]
		case "path-extends":
			return [atTop("promise/prefer-await-to-then")]
		case "commented":
			return [atTop("jsdoc/check-tag-names")]
		case "bare":
		case "partial":
		case "aliased":
		case "by-package":
		case "hand-wired":
		case "respelled":
		case "allowed":
		case "extends-off":
		case "preset":
			return []
	}
}

/** What the contract finds a configuration lacks: the plugin where it loads none, every core rule it does not hold at
 * error, in the set's order, and every rule it turns on where no plugin its scope loads runs it. */
export const expectedOf = (configuration: CoreConfiguration): CoreFaults => ({
	noPlugin: configuration === "bare",
	missing: Arr.filter(CORE_RULES, (rule) => !Arr.contains(heldOf(configuration), rule)),
	silent: silentOf(configuration)
})

/**
 * A repository that vendors a package, as the configurations property draws it (core-lint.test.ts): the package at its
 * tree's root (as edullm vendors qti-pie) or beneath it (a package of a vendored workspace), its configuration at the
 * package's root or nested beneath it, and whether the package's tree holds another tree in turn beneath the package,
 * which holds a configuration of its own; beside the repository's own configurations, one at its root and one nested in
 * a package of its own.
 */
type VendoredLayout = Readonly<{
	packageAt: "the tree's root" | "beneath the tree's root"
	configuration: "at the package's root" | "nested beneath it"
	inner: boolean
}>

export const vendoredLayouts = finite((source): VendoredLayout => ({
	packageAt: source.draw(element(["the tree's root", "beneath the tree's root"] as const)),
	configuration: source.draw(element(["at the package's root", "nested beneath it"] as const)),
	inner: source.draw(boolean)
}))

/** The repository's root, as the layouts place it. */
const LAYOUT_ROOT = "/repository"

/** A layout's files: the repository's own, by their paths from its root, its foreign trees, each with its own files,
 * absolute, and the vendored package's directory. */
export const layoutFilesOf = (
	layout: VendoredLayout
): Readonly<{
	root: string
	files: ReadonlyArray<string>
	foreign: ReadonlyArray<ForeignTree>
	vendored: ReadonlyArray<string>
}> => {
	const tree = `${LAYOUT_ROOT}/packages/qti-pie`
	const directory = layout.packageAt === "the tree's root" ? tree : `${tree}/packages/plate`
	const configuration =
		layout.configuration === "at the package's root"
			? `${directory}/oxlint.config.ts`
			: `${directory}/src/deep/.oxlintrc.json`
	const inner = `${directory}/vendor/grizzle`
	return {
		root: LAYOUT_ROOT,
		files: ["oxlint.config.ts", "packages/own/src/.oxlintrc.json", "packages/own/src/a.ts"],
		foreign: [
			{
				root: tree,
				files: [
					`${tree}/README.md`,
					...(layout.packageAt === "the tree's root" ? [] : [`${tree}/oxlint.ast.config.ts`]),
					configuration,
					`${directory}/src/a.ts`
				]
			},
			...(layout.inner ? [{ root: inner, files: [`${inner}/oxlint.config.ts`] }] : [])
		],
		vendored: [directory]
	}
}

/** The configurations the contract finds in a layout: the repository's own at any depth, and the vendored package's
 * at any depth beneath it in its own tree, never its tree's beside it or a tree it holds in turn. */
export const layoutConfigurationsOf = (
	layout: VendoredLayout
): Readonly<{
	own: ReadonlyArray<LintConfiguration>
	vendored: ReadonlyArray<LintConfiguration>
}> => {
	const directory =
		layout.packageAt === "the tree's root" ? "packages/qti-pie" : "packages/qti-pie/packages/plate"
	return {
		own: [
			{ kind: "module", file: "oxlint.config.ts" },
			{ kind: "json", file: "packages/own/src/.oxlintrc.json" }
		],
		vendored: [
			layout.configuration === "at the package's root"
				? { kind: "module", file: `${directory}/oxlint.config.ts` }
				: { kind: "json", file: `${directory}/src/deep/.oxlintrc.json` }
		]
	}
}
