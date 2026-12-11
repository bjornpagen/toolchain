import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Order,
	Path,
	Record,
	Result,
	Schema,
	String as Str
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { PLUGIN_MODULE } from "#preset.ts"
import { DevtoolFailure, failureFrom } from "#shared/devtool.ts"
import type { ForeignTree } from "#shared/git.ts"
import { jsoncValueOf } from "#shared/jsonc.ts"
import { relativeTo } from "#shared/repository.ts"
import { commandAt } from "#shared/threads.ts"
import { pluginFileOf, STATED, STATED_MODULE } from "#workspace/core-lint-stated.ts"
import type { WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The core lint set (core-lint): every oxlint configuration a repository holds loads the dev tools' plugin and holds
 * every rule of its core that runs on every file at error (the preset's CORE_RULES), as oxlint resolves it
 * (`oxlint -c <configuration> --print-config`), never as its text reads, so a configuration built by hand, one that
 * names the plugin and a list of rules itself, or one of a package's own beside the root's, is refused the moment it
 * misses a core rule, as a hand-written list does once the toolchain adds one. Every configuration the preset's
 * standard builds holds the set. No exception excuses it: a repository that lints without the core set runs none of
 * the rules that hold its code, as qti-pie's package configuration, built on another preset, ran none.
 *
 * And no rule a configuration turns on is silent: oxlint runs a built-in plugin's rules only where the scope that names
 * them loads the plugin (eslint's always; an override loads its own plugins beside its configuration's), drops a rule
 * of one it does not load from that scope's resolution and says nothing of it, and refuses only a rule of no plugin it
 * knows, so a rule named for a built-in plugin its scope does not load never runs there (edullm-bd, 2026-11-27:
 * jsdoc/check-tag-names and promise/prefer-await-to-then, named on a preset that loaded neither plugin). What a
 * configuration states, oxlint reads too: the configuration resolved with every built-in plugin loaded and every
 * category off (core-lint-stated.ts) holds exactly the rules each of its scopes names, at the levels it names them,
 * under oxlint's own names for them, each configuration it extends merged in as oxlint merges it (by path from a JSON
 * configuration, by value from a module), JSON with comments read as oxlint reads it. A rule a scope states at warn or
 * deny that oxlint's resolution of the same scope does not hold is silent there: the configuration's top, which every
 * file reads, or one of its overrides, in the order oxlint's resolution lists them, an extended configuration's first.
 */

/**
 * An oxlint configuration of the repository's, by how oxlint reads it: JSON with comments (`.oxlintrc.json` or
 * `.oxlintrc.jsonc`), which extends other JSON configurations by their paths, or a JavaScript or TypeScript module whose
 * default export is the configuration (`oxlint.config.<ext>` or `oxlint.<variant>.config.<ext>`, the commit gate's
 * oxlint.ast.config.ts among them), which extends configurations it holds as values.
 */
export type LintConfiguration = Readonly<{ kind: "json" | "module"; file: string }>

/** The extensions a module configuration is named with. */
const MODULE_EXTENSIONS: ReadonlyArray<string> = ["ts", "mts", "js", "mjs"]

/** The configuration a repository's file is to oxlint (LintConfiguration), by its name; none where oxlint reads none. */
const lintConfigurationOf = (file: string): Option.Option<LintConfiguration> => {
	const name = Arr.lastNonEmpty(Str.split("/")(file))
	const parts = Str.split(".")(name)
	if (name === ".oxlintrc.json" || name === ".oxlintrc.jsonc") {
		return Option.some({ kind: "json", file })
	}
	return Arr.headNonEmpty(parts) === "oxlint" &&
		(parts.length === 3 || (parts.length === 4 && parts[1] !== "")) &&
		parts[parts.length - 2] === "config" &&
		Arr.contains(MODULE_EXTENSIONS, Arr.lastNonEmpty(parts))
		? Option.some({ kind: "module", file })
		: Option.none()
}

/**
 * A JavaScript plugin a configuration loads, as oxlint states one (its ExternalPluginEntry): the plugin's path or
 * package name, or that under a name of its own (`{ name, specifier }`, as ultracite writes its plugins).
 */
const PluginEntry = Schema.Union([
	Schema.String,
	Schema.Struct({ name: Schema.String, specifier: Schema.String })
])

/** The path or package name a plugin entry loads its plugin from (PluginEntry): the text itself, or its specifier. */
const specifierOf = (entry: typeof PluginEntry.Type): string =>
	typeof entry === "string" ? entry : entry.specifier

/** A scope's JavaScript plugins, as oxlint's ExternalPluginEntry list: none where it states none. */
const PluginEntries = PluginEntry.pipe(Schema.Array, Schema.NullOr, Schema.optionalKey)

/** A rule's level as oxlint's resolution prints it: allow (off), warn or deny (error). */
const Level = Schema.Literals(["allow", "warn", "deny"])

/** A rule's level as oxlint's resolution prints it (Level). */
type Level = typeof Level.Type

/** A rule's entry as oxlint's resolution prints it: its level, alone or before the rule's options. */
const Entry = Schema.Union([Level, Schema.TupleWithRest(Schema.Tuple([Level]), [Schema.Unknown])])

/** A scope's rules as oxlint's resolution prints them, each under the name oxlint gives it. */
const Rules = Schema.Record(Schema.String, Entry)

/**
 * A configuration as oxlint resolves it (`--print-config`), as far as the gate reads it: the JavaScript plugins its top
 * loads, its top's rules, and each of its overrides, every configuration it extends merged in, with the files it holds
 * and the files it leaves out, and its rules.
 */
const Resolution = Schema.fromJsonString(
	Schema.Struct({
		jsPlugins: PluginEntries,
		rules: Rules,
		overrides: Schema.Struct({
			files: Schema.Array(Schema.String),
			excludeFiles: Schema.String.pipe(
				Schema.Array,
				Schema.withDecodingDefaultKey(Effect.succeed([]))
			),
			rules: Rules
		}).pipe(Schema.Array, Schema.withDecodingDefaultKey(Effect.succeed([])))
	})
)

/** A JSON configuration as it locates its plugins: the JavaScript plugins it loads and the JSON configurations it
 * extends, each by a path relative to its own directory. */
const JsonPlugins = Schema.Struct({
	jsPlugins: PluginEntries,
	extends: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([])))
})

/** A scope's rules, each by the name oxlint gives it, at its level. */
type ScopeRules = Readonly<Record<string, Level>>

/** A scope's rules as oxlint resolves them, each under the name oxlint gives it, its level alone or before its
 * options. */
type ResolvedRules = typeof Rules.Type

/** A rule's entry's level (Entry): the entry itself, or its first. */
const levelOf = (entry: typeof Entry.Type): Level => (typeof entry === "string" ? entry : entry[0])

/** A scope's rules as oxlint prints them, each at its level alone (ScopeRules). */
const scopeRulesOf = (rules: ResolvedRules): ScopeRules => Record.map(rules, levelOf)

/**
 * A scope of a configuration, its rules as oxlint resolves them (those of the plugins the scope loads, a category's
 * among them), each with its options, and as the configuration states them (every rule the scope names, at the level it
 * names it, whatever plugin runs it).
 */
type Scope = Readonly<{ resolved: ResolvedRules; stated: ScopeRules }>

/**
 * A configuration of the repository as the gate judges it: its path, whether its top loads the dev tools' plugin, and
 * its scopes, as oxlint resolves them and as the configuration states them: its top, which every file reads, and each
 * of its overrides, in the order oxlint's resolution lists them, with the files it holds and those it leaves out. It is
 * the gate's one reading of a configuration: the core lint set, the test system's gates and the dead paths each read
 * these.
 */
type JudgedConfiguration = Readonly<{
	file: string
	loadsPlugin: boolean
	top: Scope
	overrides: ReadonlyArray<
		Scope & Readonly<{ files: ReadonlyArray<string>; excludeFiles: ReadonlyArray<string> }>
	>
}>

/** Where a configuration names a rule: at its top, or in one of its overrides, by the override's index in oxlint's
 * resolution and the files it holds. */
type Place =
	| Readonly<{ kind: "top" }>
	| Readonly<{ kind: "override"; index: number; files: ReadonlyArray<string> }>

/** A rule a configuration turns on where oxlint never runs it, and where. */
export type SilentRule = Readonly<{ rule: string; place: Place }>

/** What a configuration lacks of the core set: whether its top loads no dev tools plugin, each core rule its top holds
 * at less than error, in the set's order, and each rule a scope turns on that oxlint's resolution of the scope does not
 * hold, scope by scope, the top's first, in name order within each. */
export type CoreFaults = Readonly<{
	noPlugin: boolean
	missing: ReadonlyArray<string>
	silent: ReadonlyArray<SilentRule>
}>

/** The rules `scope` states at warn or deny that oxlint's resolution of it does not hold, in name order, at `place`. */
const silentIn = (scope: Scope, place: Place): ReadonlyArray<SilentRule> =>
	Arr.map(
		Arr.sort(
			Arr.filterMap(Record.toEntries(scope.stated), ([rule, level]) =>
				level !== "allow" && !Record.has(scope.resolved, rule)
					? Result.succeed(rule)
					: Result.failVoid
			),
			Order.String
		),
		(rule) => ({ rule, place })
	)

/** What a configuration lacks of `core` (CoreFaults). */
export const coreFaults = (
	configuration: JudgedConfiguration,
	core: ReadonlyArray<string>
): CoreFaults => ({
	noPlugin: !configuration.loadsPlugin,
	missing: Arr.filter(
		core,
		(rule) =>
			!Option.exists(
				Record.get(configuration.top.resolved, rule),
				(entry) => levelOf(entry) === "deny"
			)
	),
	silent: [
		...silentIn(configuration.top, { kind: "top" }),
		...Arr.flatMap(configuration.overrides, (override, index) =>
			silentIn(override, { kind: "override", index, files: override.files })
		)
	]
})

/** A silent rule as a finding names it: the rule, and at the configuration's top or in which override. */
const silentText = ({ rule, place }: SilentRule): string =>
	place.kind === "top"
		? `${rule} at its top`
		: `${rule} in its override ${place.index} (${Arr.join(place.files, ", ")})`

/**
 * The findings of the repository's configurations against `core`: one for each configuration that loads no dev tools
 * plugin, one for each that holds a core rule at less than error, naming every such rule, and one for each that turns on
 * a rule where oxlint never runs it, naming every such rule and where (coreFaults).
 */
export const coreLintFindings = (
	configurations: ReadonlyArray<JudgedConfiguration>,
	core: ReadonlyArray<string>
): ReadonlyArray<WorkspaceFinding<"core-lint">> =>
	Arr.flatMap(configurations, (configuration): ReadonlyArray<WorkspaceFinding<"core-lint">> => {
		const { noPlugin, missing, silent } = coreFaults(configuration, core)
		const at = { file: configuration.file, line: 1, column: 1, rule: "core-lint" } as const
		const suggestion =
			"Build the configuration with @bjornpagen/devtools/preset's standard(toolchain).lintConfig(project), which loads the plugin and holds every core rule; never name the plugin or its rules by hand."
		return [
			...(noPlugin
				? [
						{
							...at,
							message:
								"this oxlint configuration loads no dev tools plugin, as oxlint resolves it, so none of the core rules that hold every repository's code runs on its files.",
							suggestion
						}
					]
				: []),
			...(Arr.isReadonlyArrayNonEmpty(missing)
				? [
						{
							...at,
							message: `this oxlint configuration holds ${missing.length} of the dev tools' ${core.length} core rules at less than error, as oxlint resolves it: ${Arr.join(missing, ", ")}.`,
							suggestion
						}
					]
				: []),
			...(Arr.isReadonlyArrayNonEmpty(silent)
				? [
						{
							...at,
							message: `this oxlint configuration turns on ${silent.length} rules of built-in plugins where it does not load them, which oxlint never runs there and never reports, as oxlint resolves it: ${Arr.join(Arr.map(silent, silentText), ", ")}.`,
							suggestion:
								"Load each rule's plugin in the plugins of the scope that names it, or of the configuration's top (the preset loads the core part's, jsdoc and promise among them), or name no rule of a plugin its scope does not load."
						}
					]
				: [])
		]
	})

/** The dev tools' plugin module, by its real path, which a configuration's plugin is compared with; a toolchain whose
 * plugin module is not there fails the gate. */
export const devToolsPlugin = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	return yield* fs
		.realPath(PLUGIN_MODULE)
		.pipe(
			Effect.mapError(
				failureFrom(`the dev tools' plugin module ${PLUGIN_MODULE} is not there to compare with`)
			)
		)
})

/** The file a plugin entry of the configuration `file` names (pluginFileOf), or the failure that names the entry. */
const pluginEntryFile = (file: string, entry: typeof PluginEntry.Type) =>
	Effect.try({
		try: () => pluginFileOf(file, specifierOf(entry)),
		catch: failureFrom(`${specifierOf(entry)}, a JavaScript plugin ${file} loads, names no file`)
	})

/**
 * The files of the JavaScript plugins a JSON configuration's top loads: its own, each read from its file, and those of
 * every JSON configuration it extends, each read from that configuration's, as oxlint reads them. Read once oxlint has
 * resolved the configuration, so the extends it follows hold no cycle, which oxlint refuses.
 */
const jsonPluginFiles = (
	file: string
): Effect.Effect<ReadonlyArray<string>, DevtoolFailure, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		const text = yield* fs
			.readFileString(file)
			.pipe(Effect.mapError(failureFrom(`${file} could not be read`)))
		const value = yield* jsoncValueOf(file, text)
		const stated = yield* Schema.decodeUnknownEffect(JsonPlugins)(value).pipe(
			Effect.mapError(failureFrom(`${file} is not a JSON configuration the gate reads`))
		)
		const own = yield* Effect.forEach(stated.jsPlugins ?? [], (entry) =>
			pluginEntryFile(file, entry)
		)
		const extended = yield* Effect.forEach(stated.extends, (extended) =>
			jsonPluginFiles(path.resolve(path.dirname(file), extended))
		)
		return [...own, ...Arr.flatten(extended)]
	})

/** A file's URL, as a module imports it: it holds no quote, backslash or line break, each percent-encoded. */
const urlOf = (file: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path
		const url = yield* path
			.toFileUrl(file)
			.pipe(Effect.mapError(failureFrom(`${file} has no file URL`)))
		return url.href
	})

/** A JSON value's text. */
const JsonText = Schema.fromJsonString(Schema.Unknown)

/**
 * The text of a stated configuration (core-lint-stated.ts): for a JSON configuration, a JSON one that extends it by its
 * path; for a module, a module whose default export is statedConfiguration over the module's, read from its file.
 */
const statedTextOf = (configuration: LintConfiguration, file: string) =>
	Effect.gen(function* () {
		if (configuration.kind === "json") {
			return yield* Schema.encodeEffect(JsonText)({ extends: [file], ...STATED }).pipe(
				Effect.mapError(failureFrom(`the stated configuration of ${file} has no JSON text`))
			)
		}
		const module = yield* urlOf(file)
		const stated = yield* urlOf(STATED_MODULE)
		return Arr.join(
			[
				`import configuration from "${module}"`,
				`import { statedConfiguration } from "${stated}"`,
				`export default statedConfiguration(configuration, "${module}")`
			],
			"\n"
		)
	})

/** A stated configuration (statedTextOf), written in `directory`: its file. */
const statedFileOf = (configuration: LintConfiguration, file: string, directory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		const stated = path.join(
			directory,
			configuration.kind === "json" ? "stated.json" : "stated.mjs"
		)
		const text = yield* statedTextOf(configuration, file)
		yield* fs
			.writeFileString(stated, text)
			.pipe(
				Effect.mapError(failureFrom(`the stated configuration of ${file} could not be written`))
			)
		return stated
	})

/** `file`, an oxlint configuration, as oxlint resolves it (`--print-config`, run at the repository's root, the oxlint
 * installed for it: commandAt). */
const resolutionOf = (root: string, file: string, of: string) =>
	Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const oxlint = yield* commandAt(root, "oxlint")
		const printed = yield* spawner
			.string(
				ChildProcess.make(oxlint, ["-c", file, "--print-config"], { cwd: root, stderr: "ignore" })
			)
			.pipe(Effect.mapError(failureFrom(`oxlint could not resolve ${of}`)))
		return yield* Schema.decodeEffect(Resolution)(printed).pipe(
			Effect.mapError(
				failureFrom(`oxlint's resolution of ${of} is not the configuration the gate reads`)
			)
		)
	})

/**
 * A configuration judged as oxlint resolves it and as it states itself (JudgedConfiguration): oxlint resolves both, the
 * configuration and its stated configuration, at once; whether one of the JavaScript plugins its top loads is the dev
 * tools' plugin (`plugin`, devToolsPlugin) by the file both name, each read as oxlint reads it (pluginFileOf), from the
 * configuration that names it. A configuration oxlint cannot resolve, a plugin entry that names no file, and two
 * resolutions that do not list the same overrides each fail the gate.
 */
export const judgedConfiguration = (
	root: string,
	configuration: LintConfiguration,
	plugin: string
): Effect.Effect<
	JudgedConfiguration,
	DevtoolFailure,
	ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> =>
	Effect.scoped(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const path = yield* Path.Path
			const file = path.resolve(root, configuration.file)
			const directory = yield* fs
				.makeTempDirectoryScoped({ prefix: "core-lint-" })
				.pipe(Effect.mapError(failureFrom(`no directory could be made to state ${file} in`)))
			const statedFile = yield* statedFileOf(configuration, file, directory)
			const [resolved, stated] = yield* Effect.all(
				[resolutionOf(root, file, file), resolutionOf(root, statedFile, `the stated ${file}`)],
				{ concurrency: 2 }
			)
			if (resolved.overrides.length !== stated.overrides.length) {
				return yield* DevtoolFailure.make({
					detail: `oxlint resolves ${file} to ${resolved.overrides.length} overrides and its stated configuration to ${stated.overrides.length}`
				})
			}
			const pluginFiles =
				configuration.kind === "json"
					? yield* jsonPluginFiles(file)
					: yield* Effect.forEach(resolved.jsPlugins ?? [], (entry) => pluginEntryFile(file, entry))
			const loaded = yield* Effect.forEach(pluginFiles, (pluginFile) =>
				fs
					.realPath(pluginFile)
					.pipe(Effect.mapError(failureFrom(`${pluginFile}, a plugin ${file} loads, is not there`)))
			)
			return {
				file,
				loadsPlugin: Arr.contains(loaded, plugin),
				top: { resolved: resolved.rules, stated: scopeRulesOf(stated.rules) },
				overrides: Arr.zipWith(
					resolved.overrides,
					stated.overrides,
					(override, statedOverride) => ({
						files: override.files,
						excludeFiles: override.excludeFiles,
						resolved: override.rules,
						stated: scopeRulesOf(statedOverride.rules)
					})
				)
			}
		})
	)

/** A repository's configurations, as files or judged: its own, and its vendored packages'. */
type Configurations<A> = Readonly<{ own: ReadonlyArray<A>; vendored: ReadonlyArray<A> }>

/**
 * The repository's oxlint configurations, each a file oxlint reads as one (lintConfigurationOf): its own, every one of
 * its files (`files`, repository-relative, gitFilesUnder's) at any depth, and its vendored packages' (`vendored`,
 * absolute, Repository vendored), every one of the files at any depth under such a package that the foreign tree holding
 * it lists as its own (`foreign`, TreeFiles): a package of another repository's that the repository's workspace runs, as
 * edullm runs its qti-pie submodule's, lints by its configurations wherever oxlint finds one beneath its files, which no
 * file the repository lists names. A file of a tree the package's tree holds in turn is that tree's, linted where that
 * tree's own packages are.
 */
export const configurationsOf = (
	root: string,
	files: ReadonlyArray<string>,
	foreign: ReadonlyArray<ForeignTree>,
	vendored: ReadonlyArray<string>
): Configurations<LintConfiguration> => {
	const under = (directory: string) => (file: string) => Str.startsWith(`${directory}/`)(file)
	const vendoredFiles = Arr.flatMap(vendored, (directory) =>
		Arr.flatMap(foreign, (tree: ForeignTree) =>
			tree.root === directory || under(tree.root)(directory)
				? Arr.filter(tree.files, under(directory))
				: []
		)
	)
	return {
		own: Arr.getSomes(Arr.map(files, lintConfigurationOf)),
		vendored: Arr.getSomes(
			Arr.map(Arr.map(Arr.dedupe(vendoredFiles), relativeTo(root)), lintConfigurationOf)
		)
	}
}

/** The repository's configurations (configurationsOf), each judged against the dev tools' plugin, resolved once: the
 * gate's one lint view, its own configurations apart from its vendored packages'. */
export const judgedConfigurationsOf = (
	root: string,
	configurations: Configurations<LintConfiguration>
): Effect.Effect<
	Configurations<JudgedConfiguration>,
	DevtoolFailure,
	ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> =>
	Effect.gen(function* () {
		const plugin = yield* devToolsPlugin
		const judged = (list: ReadonlyArray<LintConfiguration>) =>
			Effect.forEach(list, (configuration) => judgedConfiguration(root, configuration, plugin), {
				concurrency: "unbounded"
			})
		const [own, vendored] = yield* Effect.all(
			[judged(configurations.own), judged(configurations.vendored)],
			{
				concurrency: 2
			}
		)
		return { own, vendored }
	})
