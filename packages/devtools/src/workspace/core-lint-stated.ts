import { createRequire } from "node:module"
import { Array as Arr, Record } from "effect"
import type { ExternalPluginEntry, OxlintConfig, OxlintOverride, RuleCategories } from "oxlint"

/**
 * A configuration as it states its rules (core-lint.ts): the configuration with every built-in plugin loaded and every
 * category off, which oxlint resolves (`--print-config`) to exactly the rules the configuration names, in each of its
 * scopes, at the levels it names them, under the names oxlint gives them, every configuration it extends merged in as
 * oxlint merges them; and none a category turns on. A JSON configuration is stated by a JSON file that extends it by
 * its path; a JavaScript or TypeScript one by a module whose default export is statedConfiguration over its own. Both
 * stand in a directory of their own, so this module is what such a module imports, by STATED_MODULE.
 */

/** This module's file, which a stated module imports. */
export const STATED_MODULE = import.meta.filename

/** Every built-in plugin oxlint knows: a plugin missing, or one oxlint does not know, is a type error. */
const BUILT_IN_PLUGINS = {
	eslint: true,
	react: true,
	unicorn: true,
	typescript: true,
	oxc: true,
	import: true,
	jsdoc: true,
	jest: true,
	vitest: true,
	"jsx-a11y": true,
	nextjs: true,
	"react-perf": true,
	promise: true,
	node: true,
	vue: true
} as const satisfies Readonly<Record<NonNullable<OxlintConfig["plugins"]>[number], true>>

/** Every category oxlint sorts its rules in, off: a category missing, or one oxlint does not know, is a type error. */
const CATEGORIES_OFF = {
	correctness: "off",
	nursery: "off",
	pedantic: "off",
	perf: "off",
	restriction: "off",
	style: "off",
	suspicious: "off"
} as const satisfies Required<RuleCategories>

/** What a stated configuration sets over the one it states: every built-in plugin loaded, and every category off. */
export const STATED: Readonly<Pick<OxlintConfig, "categories" | "plugins">> = {
	plugins: Record.keys(BUILT_IN_PLUGINS),
	categories: CATEGORIES_OFF
}

/**
 * The file a JavaScript plugin's specifier names, read from the configuration `file` that names it (its path or its
 * file URL), as oxlint reads one: a path absolute or relative to the configuration's directory, or a package (or a
 * package's `#` import) resolved from the configuration, as Node resolves it (the dev tools' plugin, which no package
 * exports under a condition, resolves alike under every one). A specifier that names no file throws, which fails the
 * resolution that asked.
 */
export const pluginFileOf = (file: string, specifier: string): string =>
	createRequire(file).resolve(specifier)

/** A plugin entry, its specifier read from `file` (pluginFileOf). */
const locatedEntry =
	(file: string) =>
	(entry: ExternalPluginEntry): ExternalPluginEntry =>
		typeof entry === "string"
			? pluginFileOf(file, entry)
			: { ...entry, specifier: pluginFileOf(file, entry.specifier) }

/** A scope's JavaScript plugins, each read from `file`: none where it states none. */
const locatedPlugins = (
	file: string,
	plugins: OxlintConfig["jsPlugins"]
): Pick<OxlintConfig, "jsPlugins"> =>
	Arr.isArray(plugins) ? { jsPlugins: Arr.map(plugins, locatedEntry(file)) } : {}

/** A configuration whose every JavaScript plugin, its overrides' and its extended configurations' among them, is read
 * from `file`, so it loads alike from a stated configuration's directory. */
const located =
	(file: string) =>
	(configuration: OxlintConfig): OxlintConfig => ({
		...configuration,
		...locatedPlugins(file, configuration.jsPlugins),
		...(configuration.extends === undefined
			? {}
			: { extends: Arr.map(configuration.extends, located(file)) }),
		...(configuration.overrides === undefined
			? {}
			: {
					overrides: Arr.map(configuration.overrides, (override): OxlintOverride => ({
						...override,
						...locatedPlugins(file, override.jsPlugins)
					}))
				})
	})

/** `configuration`, the default export of the module `file` (its file URL), as it states its rules: its plugins read
 * from `file`, every built-in plugin loaded and every category off (STATED). */
export const statedConfiguration = (configuration: OxlintConfig, file: string): OxlintConfig => ({
	...located(file)(configuration),
	...STATED
})
