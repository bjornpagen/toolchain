/**
 * The workspace gate's core-lint rule (src/workspace/core-lint.ts), exhausted over the configurations its contract
 * tells apart (core-lint.fixtures.ts, src/workspace/fixtures/core-lint): one on another preset, which loads no dev tools
 * plugin; one that loads the plugin by a relative path and holds two core rules, one other off and one a warning; one
 * that loads it under a name of its own, oxlint's `{ name, specifier }` entry as ultracite writes it, beside a plugin
 * named by its package, an entry of text, and holds the same two (qti-pie's configuration failed edullm's gate at every
 * toolchain while the reader took plugin entries for texts alone, 2026-11-26); one that loads it by a package's import,
 * which the reader once took for no plugin (neon tc-gate1.3 #5); one that names the plugin and the core rules by hand as
 * they stood before the toolchain added no-variadic-callback; one that turns on rules of built-in plugins it does not
 * load, jsdoc's and promise's at its top and react's in an override that loads vitest (edullm-bd, 2026-11-27:
 * jsdoc/check-tag-names and promise/prefer-await-to-then named on a preset that loaded neither); one that turns on a
 * rule of jsx-a11y, which it loads and whose rules oxlint's resolution spells under jsx_a11y (bjornpagen.com,
 * 2026-11-28: the preset's own jsx-a11y/anchor-ambiguous-text read as a rule that never runs); one that turns a rule of
 * a plugin it does not load off as `allow`, one that turns off a rule a configuration it extends turns on, one that
 * turns on at its top a rule only an override's plugin runs, a JSON one that extends by its path a JSON one in another
 * directory, which loads the plugin and turns on a rule no plugin runs, and a JSON one with comments and a trailing
 * comma (neon tc-gate1-r3 #2, tc-gate1.3 #1 and #2: the reader took `allow` for on, unioned the extended and the
 * child's rules, pooled every scope's resolution, skipped an extends by path and parsed JSON with comments as JSON);
 * and one the preset's standard builds. Each is resolved by oxlint itself (`--print-config`), as it is and as it states
 * itself (core-lint-stated.ts), and the rule must find exactly what it lacks of the core set: the plugin where it
 * loads none, every core rule it holds at less than error, and every rule it turns on where no plugin of the scope
 * runs it, and where; the preset's nothing.
 *
 * And the configurations the rule judges (configurationsOf), over a repository that vendors a package (vendoredLayouts):
 * the package at its tree's root or beneath it, its configuration at the package's root or nested beneath it, and a
 * tree the package's tree holds in turn beneath it or none, beside the repository's own configurations at its root and
 * nested in a package of its own: they are exactly the repository's own and the vendored package's at any depth in its
 * own tree, never its tree's beside it or another tree's (neon-r2 gate-model#1: a vendored package's root alone was
 * read, so a configuration nested beneath it, which oxlint loads, was never judged).
 *
 * Oracle: the specification, the rule's JSDoc read over the preset's CORE_RULES, and configurationsOf's.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import { CORE_RULES } from "#preset.ts"
import {
	coreConfigurations,
	expectedOf,
	layoutConfigurationsOf,
	layoutFilesOf,
	lintConfigurationOf,
	vendoredLayouts
} from "#workspace/core-lint.fixtures.ts"
import {
	configurationsOf,
	coreFaults,
	coreLintFindings,
	devToolsPlugin,
	judgedConfiguration
} from "#workspace/core-lint.ts"

/** The core lint set holds a configuration exactly where oxlint resolves it to load the plugin and every core rule, and
 * it turns on no rule where oxlint never runs it. */
export const coreLintSetHeld = property.exhaust(coreConfigurations, {
	box: "a configuration on another preset, a partial one, one loading the plugin under a name of its own beside a plugin named by its package, one loading it by a package's import, a hand-wired one missing the newest core rule, one turning on rules of built-in plugins it does not load, one turning on a rule of a built-in plugin it loads that oxlint's resolution spells otherwise, one turning such a rule off as allow, one turning off a rule the configuration it extends turns on, one turning on at its top a rule only an override's plugin runs, a JSON one extending one by its path, a JSON one with comments, and the preset's",
	needs: {},
	situations: [],
	check: () => (configuration) =>
		Effect.gen(function* () {
			const plugin = yield* devToolsPlugin
			const judged = yield* judgedConfiguration(
				`${import.meta.dirname}/../..`,
				lintConfigurationOf(configuration),
				plugin
			)
			const expected = expectedOf(configuration)
			assert.deepEqual(coreFaults(judged, CORE_RULES), expected)
			assert.equal(
				coreLintFindings([judged], CORE_RULES).length,
				(expected.noPlugin ? 1 : 0) +
					(expected.missing.length > 0 ? 1 : 0) +
					(expected.silent.length > 0 ? 1 : 0)
			)
		}),
	oracle: {
		kind: "specification",
		name: "the rule's stated contract over the preset's CORE_RULES, each configuration resolved by oxlint"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original: '\t\t\t\t(entry) => levelOf(entry) === "deny"\n',
			replacement: "\t\t\t\t() => true\n",
			why: "A core rule held at less than error reads as held: the partial configuration's no-spread-argument, a warning, is no fault."
		},
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original: "\t\t\t\tloadsPlugin: Arr.contains(loaded, plugin),\n",
			replacement: "\t\t\t\tloadsPlugin: true,\n",
			why: "A configuration that loads no dev tools plugin passes the plugin's check: the bare one, on another preset, is refused only for its rules."
		},
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original:
				"\tSchema.String,\n\tSchema.Struct({ name: Schema.String, specifier: Schema.String })\n",
			replacement:
				"\tSchema.String,\n\tSchema.Struct({ name: Schema.Never, specifier: Schema.String })\n",
			why: "A plugin entry of oxlint's `{ name, specifier }` form is no entry the reader decodes: the aliased configuration's resolution is refused as no configuration the gate reads, as qti-pie's was."
		},
		{
			file: "packages/devtools/src/workspace/core-lint-stated.ts",
			original: "\tcreateRequire(file).resolve(specifier)\n",
			replacement: '\tnew URL(specifier, "file://" + file).pathname\n',
			why: "A plugin loaded by its package's name or by a package's import is read as a path relative to its configuration: the by-package and aliased configurations' plugins name no plugin, and the rule refuses or fails what oxlint runs."
		},
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original:
				"\t\t\tjsonPluginFiles(path.resolve(path.dirname(file), extended))\n\t\t)\n\t\treturn [...own, ...Arr.flatten(extended)]\n",
			replacement:
				"\t\t\tjsonPluginFiles(path.resolve(path.dirname(file), extended))\n\t\t)\n\t\treturn own\n",
			why: "A plugin a JSON configuration loads through one it extends by its path is no plugin to the rule: the path-extends configuration, whose plugin oxlint loads from the configuration it extends, is refused as loading none."
		},
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original: '\t\t\t\tlevel !== "allow" && !Record.has(scope.resolved, rule)\n',
			replacement: "\t\t\t\t!Record.has(scope.resolved, rule)\n",
			why: "A rule turned off as `allow` reads as turned on: the allowed configuration's jsdoc rule, which its plugin does not run and nobody asks it to, is a fault."
		},
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original:
				'\t\t...Arr.flatMap(configuration.overrides, (override, index) =>\n\t\t\tsilentIn(override, { kind: "override", index, files: override.files })\n\t\t)\n',
			replacement: "",
			why: "A configuration's overrides state no rule to the check: the silent configuration's override's react rule, which oxlint drops from the override's resolution, is no fault."
		},
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original: "\t\t\t\ttop: { resolved: resolved.rules, stated: scopeRulesOf(stated.rules) },\n",
			replacement:
				"\t\t\t\ttop: {\n\t\t\t\t\tresolved: Record.union(\n\t\t\t\t\t\tresolved.rules,\n\t\t\t\t\t\tRecord.fromEntries(\n\t\t\t\t\t\t\tArr.flatMap(resolved.overrides, (override) => Record.toEntries(override.rules))\n\t\t\t\t\t\t),\n\t\t\t\t\t\t(level) => level\n\t\t\t\t\t),\n\t\t\t\t\tstated: scopeRulesOf(stated.rules)\n\t\t\t\t},\n",
			why: "The top's resolution pools every override's: the masked configuration's vitest rule, which oxlint runs only on its override's files, reads as one its top runs."
		},
		{
			file: "packages/devtools/src/workspace/core-lint-stated.ts",
			original: '\tcorrectness: "off",\n',
			replacement: '\tcorrectness: "error",\n',
			why: "The stated configuration keeps a category on: it holds every correctness rule of every plugin, which the configurations do not name, and the JSON configurations read as turning on rules no plugin of theirs runs."
		},
		{
			file: "packages/devtools/src/workspace/core-lint-stated.ts",
			original: "\tplugins: Record.keys(BUILT_IN_PLUGINS),\n",
			replacement:
				'\tplugins: Arr.filter(Record.keys(BUILT_IN_PLUGINS), (plugin) => plugin !== "jsdoc"),\n',
			why: "The stated configuration loads no jsdoc: it drops the jsdoc rules a configuration names as oxlint drops them, and the commented configuration's jsdoc rule, which its plugin does not run, is no fault (a module's stated configuration is the module oxlint's own process loads, which a kill does not reach; a JSON configuration's is written from STATED as the gate reads it)."
		},
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original:
				"\t\t\treturn yield* Schema.encodeEffect(JsonText)({ extends: [file], ...STATED }).pipe(\n",
			replacement: "\t\t\treturn yield* Schema.encodeEffect(JsonText)({ ...STATED }).pipe(\n",
			why: "A JSON configuration states nothing: the path-extends and commented configurations' rules, which no plugin of theirs runs, are no fault."
		}
	]
})

/** The rule judges every configuration of the repository's own and of its vendored packages, at any depth, and none of
 * another tree's. */
export const vendoredConfigurationsJudged = property.exhaust(vendoredLayouts, {
	box: "a vendored package at its tree's root or beneath it, its configuration at its root or nested, a tree it holds in turn or none, beside the repository's own configurations at its root and nested",
	needs: {},
	situations: [],
	check: () => (layout) =>
		Effect.sync(() => {
			const { root, files, foreign, vendored } = layoutFilesOf(layout)
			assert.deepEqual(
				configurationsOf(root, files, foreign, vendored),
				layoutConfigurationsOf(layout)
			)
		}),
	oracle: { kind: "specification", name: "configurationsOf's stated contract" },
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original: "\t\t\t\t? Arr.filter(tree.files, under(directory))\n",
			replacement:
				'\t\t\t\t? Arr.filter(tree.files, (file) => under(directory)(file) && !Str.includes("/")(Str.slice(directory.length + 1)(file)))\n',
			why: "A vendored package's root alone is read, as the depth-1 readDirectory read it: a configuration nested beneath the package, which oxlint loads, is never judged; the layouts whose configuration is nested fail (neon-r2 gate-model#1)."
		},
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original: "\t\t\ttree.root === directory || under(tree.root)(directory)\n",
			replacement: "\t\t\ttrue\n",
			why: "Every foreign tree's files beneath the package are read: a tree the package's tree holds in turn, linted where its own packages are, is judged as the package's; the layouts with an inner tree fail."
		},
		{
			file: "packages/devtools/src/workspace/core-lint.ts",
			original: "\t\t\t\t? Arr.filter(tree.files, under(directory))\n",
			replacement: "\t\t\t\t? tree.files\n",
			why: "A vendored package's tree is read whole: its tree's configuration beside the package, which lints none of the package's files, is judged as the package's; the layouts with the package beneath its tree's root fail."
		}
	]
})
