import {
	array,
	boolean,
	constant,
	element,
	finite,
	type Gen,
	map,
	oneOf,
	option
} from "@bjornpagen/testing/gen"
import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Path,
	Record,
	Result,
	Schema,
	String as Str
} from "effect"
import {
	directoryTsconfigs,
	readTsconfig,
	rosterFindings,
	tsconfigFindings
} from "#workspace/tsconfigs.ts"

/**
 * The workspaces the tsconfig gate's properties draw (tsconfigs.test.ts), how a case writes one into its scratch
 * directory, and what the gate finds there: a root tsconfig.json, a `tsconfig.v.json` beside it, and the packages under
 * `packages/`, each with a tsconfig.json and a `tsconfig.v.json` beside it, each one of the shapes the rules read and
 * written as TypeScript reads a tsconfig, JSON with a comment and a trailing comma, so every directory and every file
 * carries the number of findings the rules' contract gives it. And the shared base's listings the roster property
 * draws, each diagnostic of a small roster listed by its exact name or another spelling, or not at all.
 */

/** The plugins a drawn tsconfig may declare: the Effect language service, which the root declares once, or another. */
const PLUGINS = ["@effect/language-service", "a-plugin-of-its-own"] as const

type Plugin = (typeof PLUGINS)[number]

const EFFECT_PLUGIN: Plugin = "@effect/language-service"

/**
 * A tsconfig beside a directory's tsconfig.json, or a package's tsconfig.json, as the rule reads it: one that extends
 * its directory's block (the root's, or for a variant its own directory's tsconfig.json) and declares nothing; one that
 * extends a package's tsconfig (the dev tools' Effect-free base, found in the workspace's node_modules, or the shared
 * base beside the root) and declares nothing; one that declares plugins of its own (an empty list too, which drops the
 * root's block as surely as any); or one that extends a tsconfig that is not there.
 */
type Config =
	| Readonly<{ kind: "inherits" }>
	| Readonly<{ kind: "based" }>
	| Readonly<{ kind: "declares"; plugins: ReadonlyArray<Plugin> }>
	| Readonly<{ kind: "dangling" }>

/** A package's tsconfig.json: none at all, or one of the shapes a tsconfig takes. */
type PackageConfig = Readonly<{ kind: "absent" }> | Config

/** A package of a drawn workspace: its tsconfig.json, its `tsconfig.v.json` when it has one, and whether the
 * toolchain's effectFree lists it. */
type Package = Readonly<{ config: PackageConfig; variant: Option.Option<Config>; listed: boolean }>

/**
 * A drawn workspace: the plugins its root tsconfig.json declares (none: no plugins key at all), its root's
 * `tsconfig.v.json` when it has one, and its packages, the i-th at `packages/p<i>`.
 */
export type Workspace = Readonly<{
	root: Option.Option<ReadonlyArray<Plugin>>
	rootVariant: Option.Option<Config>
	packages: ReadonlyArray<Package>
}>

/** What a tsconfig of a drawn workspace is, as the property names its situations. */
export type Feature =
	| "a directory that holds the block as it should"
	| "a package that declares plugins"
	| "a package that declares an empty plugin list"
	| "a package with no tsconfig"
	| "a package that extends a tsconfig that is not there"
	| "a root that does not declare the plugin once"
	| "a variant tsconfig that holds the block as it should"
	| "a variant tsconfig that declares plugins"
	| "a variant tsconfig that extends a tsconfig that is not there"

/** A directory of a workspace (relative to its root, "" for the root), the effect-plugin-block findings the rule's
 * contract gives it, and what its tsconfigs are. */
export type Directory = Readonly<{
	directory: string
	findings: number
	kinds: ReadonlyArray<Feature>
}>

const pluginsGen = array(element(PLUGINS), { min: 0, max: 3 })

const configGen: Gen<Config> = oneOf<Config>([
	constant({ kind: "inherits" }),
	constant({ kind: "based" }),
	map(pluginsGen, (plugins): Config => ({ kind: "declares", plugins })),
	constant({ kind: "dangling" })
])

const packageConfigGen: Gen<PackageConfig> = oneOf<PackageConfig>([
	configGen,
	constant({ kind: "absent" })
])

const packageGen: Gen<Package> = (source) => ({
	config: source.draw(packageConfigGen),
	variant: source.draw(option(configGen)),
	listed: source.draw(boolean)
})

/** A workspace of up to four packages, its root declaring any plugins or none, with or without variants. */
export const workspaces: Gen<Workspace> = (source) => ({
	root: source.draw(option(pluginsGen)),
	rootVariant: source.draw(option(configGen)),
	packages: source.draw(array(packageGen, { min: 0, max: 4 }))
})

/** The directory of the i-th package, relative to the root. */
const packageDirectory = (index: number): string => `packages/p${String(index)}`

/** A tsconfig's effect-plugin-block findings by the rule's contract, and what it is, as a package's tsconfig.json or as
 * a variant: one finding for each way it is not its directory's block, none for one that holds it. */
const configOf = (
	config: Config,
	features: Readonly<{ held: Feature; declares: Feature; empty: Feature; dangling: Feature }>
): Readonly<{ findings: number; kind: Feature }> => {
	switch (config.kind) {
		case "inherits":
		case "based":
			return { findings: 0, kind: features.held }
		case "declares":
			return {
				findings: 1,
				kind: Arr.isReadonlyArrayNonEmpty(config.plugins) ? features.declares : features.empty
			}
		case "dangling":
			return { findings: 1, kind: features.dangling }
	}
}

const PRIMARY_FEATURES = {
	held: "a directory that holds the block as it should",
	declares: "a package that declares plugins",
	empty: "a package that declares an empty plugin list",
	dangling: "a package that extends a tsconfig that is not there"
} as const

const VARIANT_FEATURES = {
	held: "a variant tsconfig that holds the block as it should",
	declares: "a variant tsconfig that declares plugins",
	empty: "a variant tsconfig that declares plugins",
	dangling: "a variant tsconfig that extends a tsconfig that is not there"
} as const

/** A directory of the contract's: its tsconfig.json's findings and kind, and its variant's, when it has one. */
const directoryOf = (
	directory: string,
	primary: Readonly<{ findings: number; kind: Feature }>,
	variant: Option.Option<Config>
): Directory => {
	const variants = variant.pipe(
		Option.toArray,
		Arr.map((config) => configOf(config, VARIANT_FEATURES))
	)
	return {
		directory,
		findings: primary.findings + Arr.reduce(variants, 0, (total, one) => total + one.findings),
		kinds: [primary.kind, ...Arr.map(variants, (one) => one.kind)]
	}
}

/**
 * Every directory of a workspace with the findings the rule's contract gives it: the root holds the block when it
 * declares the Effect plugin exactly once, each package as its tsconfig.json is, and each variant beside either as it
 * is.
 */
export const directoriesOf = (workspace: Workspace): ReadonlyArray<Directory> => {
	const effectPlugins = Option.match(workspace.root, {
		onNone: () => 0,
		onSome: (plugins) => Arr.filter(plugins, (plugin) => plugin === EFFECT_PLUGIN).length
	})
	const root =
		effectPlugins === 1
			? { findings: 0, kind: PRIMARY_FEATURES.held }
			: { findings: 1, kind: "a root that does not declare the plugin once" as const }
	return [
		directoryOf("", root, workspace.rootVariant),
		...Arr.map(workspace.packages, (one, index) =>
			directoryOf(
				packageDirectory(index),
				one.config.kind === "absent"
					? { findings: 1, kind: "a package with no tsconfig" }
					: configOf(one.config, PRIMARY_FEATURES),
				one.variant
			)
		)
	]
}

/** A tsconfig as a case writes it: what it extends, and the plugins it declares, when it declares any, each with the
 * severities it sets when it sets any. */
const WrittenTsconfig = Schema.fromJsonString(
	Schema.Struct({
		extends: Schema.optionalKey(Schema.String),
		compilerOptions: Schema.optionalKey(
			Schema.Struct({
				plugins: Schema.Array(
					Schema.Struct({
						name: Schema.String,
						diagnosticSeverity: Schema.optionalKey(Schema.Record(Schema.String, Schema.String))
					})
				)
			})
		)
	})
)

type WrittenTsconfig = typeof WrittenTsconfig.Type

const encodeTsconfig = Schema.encodeEffect(WrittenTsconfig)

/** A tsconfig's text as TypeScript reads it: a comment above the JSON, and a trailing comma after its last member. */
const tsconfigText = (config: WrittenTsconfig) =>
	Effect.map(encodeTsconfig(config), (text) =>
		Arr.join(
			[
				"// TypeScript reads a tsconfig as JSON with comments, and so does the gate.",
				text === "{}" ? text : `${Str.slice(0, -1)(text)},}`,
				""
			],
			"\n"
		)
	)

/** A tsconfig that extends `extended`, when it extends anything, and declares `plugins`, when it declares any. */
const tsconfigOf = (
	extended: Option.Option<string>,
	plugins: Option.Option<ReadonlyArray<Plugin>>
): WrittenTsconfig => ({
	...Option.match(extended, { onNone: () => ({}), onSome: (named) => ({ extends: named }) }),
	...Option.match(plugins, {
		onNone: () => ({}),
		onSome: (declared) => ({
			compilerOptions: { plugins: Arr.map(declared, (name) => ({ name })) }
		})
	})
})

/** A drawn tsconfig, its block the one `inherits` names and its base the one `based` names. */
const writtenOf = (
	config: Config,
	names: Readonly<{ inherits: string; based: string }>
): WrittenTsconfig => {
	switch (config.kind) {
		case "inherits":
			return tsconfigOf(Option.some(names.inherits), Option.none())
		case "based":
			return tsconfigOf(Option.some(names.based), Option.none())
		case "declares":
			return tsconfigOf(Option.some(names.inherits), Option.some(config.plugins))
		case "dangling":
			return tsconfigOf(Option.some("./tsconfig.missing.json"), Option.none())
	}
}

/** The tsconfigs of a package's directory, by file name: its tsconfig.json, when it has one, and its variant, which
 * extends the package's tsconfig.json as its block. */
const packageTsconfigs = (one: Package): ReadonlyArray<readonly [string, WrittenTsconfig]> => [
	...(one.config.kind === "absent"
		? []
		: [
				[
					"tsconfig.json",
					writtenOf(one.config, {
						inherits: "../../tsconfig.json",
						based: "@bjornpagen/devtools/tsconfig.effect-free.json"
					})
				] as const
			]),
	...one.variant.pipe(
		Option.toArray,
		Arr.map(
			(config) =>
				[
					"tsconfig.v.json",
					writtenOf(config, {
						inherits: one.config.kind === "absent" ? "../../tsconfig.json" : "./tsconfig.json",
						based: "@bjornpagen/devtools/tsconfig.effect-free.json"
					})
				] as const
		)
	)
]

/** The dev tools' package root, which a drawn workspace's node_modules links as @bjornpagen/devtools. */
const DEVTOOLS = `${import.meta.dirname}/../..`

/** The root of a workspace under `scratch`, with node_modules/@bjornpagen/devtools linked to the dev tools. */
const workspaceRoot = Effect.fn("workspaceRoot")(function* (scratch: string) {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const root = path.join(scratch, "workspace")
	yield* fs.makeDirectory(path.join(root, "node_modules", "@bjornpagen"), { recursive: true })
	yield* fs.symlink(
		path.resolve(DEVTOOLS),
		path.join(root, "node_modules", "@bjornpagen", "devtools")
	)
	return root
})

/** Writes each tsconfig of `files` into `directory`, by file name. */
const writeTsconfigs = (
	directory: string,
	files: ReadonlyArray<readonly [string, WrittenTsconfig]>
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* Effect.forEach(files, ([name, config]) =>
			Effect.flatMap(tsconfigText(config), (text) =>
				fs.writeFileString(`${directory}/${name}`, text)
			)
		)
	})

/** Writes the package of `directory` (relative to `root`) with its package.json and its tsconfigs. */
const writePackage = (
	root: string,
	directory: string,
	files: ReadonlyArray<readonly [string, WrittenTsconfig]>
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const leaf = `${root}/${directory}`
		yield* fs.makeDirectory(leaf, { recursive: true })
		yield* fs.writeFileString(`${leaf}/package.json`, `{"name":"${directory}","private":true}\n`)
		yield* writeTsconfigs(leaf, files)
		return leaf
	})

/**
 * Writes a workspace under `scratch` and answers its root: the root tsconfig.json and its variant, node_modules/
 * @bjornpagen/devtools linked to the dev tools, and each package's package.json and tsconfigs, as drawn.
 */
export const written = Effect.fn("written")(function* (scratch: string, workspace: Workspace) {
	const root = yield* workspaceRoot(scratch)
	yield* writeTsconfigs(root, [
		["tsconfig.json", tsconfigOf(Option.none(), workspace.root)],
		...workspace.rootVariant.pipe(
			Option.toArray,
			Arr.map(
				(config) =>
					[
						"tsconfig.v.json",
						writtenOf(config, {
							inherits: "./tsconfig.json",
							based: "@bjornpagen/devtools/tsconfig.base.json"
						})
					] as const
			)
		)
	])
	yield* Effect.forEach(workspace.packages, (one, index) =>
		writePackage(root, packageDirectory(index), packageTsconfigs(one))
	)
	return root
})

/** Each of `places` with the number of `reported` at it, and last the count of those at none of them. */
const countsAt = (places: ReadonlyArray<string>, reported: ReadonlyArray<string>) => [
	...Arr.map(places, (place) => Arr.filter(reported, (at) => at === place).length),
	Arr.filter(reported, (at) => !Arr.contains(places, at)).length
]

/**
 * The gate's effect-plugin-block findings over a written workspace, counted at each of its directories, and last the
 * count of those at no directory of the workspace (none, by the contract).
 */
export const pluginBlockCounts = Effect.fn("pluginBlockCounts")(function* (
	root: string,
	workspace: Workspace
) {
	const path = yield* Path.Path
	const tsconfigs = yield* directoryTsconfigs({
		root,
		packages: Arr.map(workspace.packages, (_, index) => path.join(root, packageDirectory(index))),
		effectFree: Arr.filterMap(workspace.packages, (one, index) =>
			one.listed ? Result.succeed(packageDirectory(index)) : Result.failVoid
		)
	})
	const findings = yield* tsconfigFindings(tsconfigs, [])
	const reported = Arr.filterMap(findings, (finding) =>
		finding.rule === "effect-plugin-block"
			? Result.succeed(path.relative(root, path.dirname(finding.file)))
			: Result.failVoid
	)
	return countsAt(
		Arr.map(directoriesOf(workspace), (one) => one.directory),
		reported
	)
})

/** Where a restated plugin block lies, as the standard property names its places: the root tsconfig.json, a
 * `tsconfig.<name>.json` beside it, a package's tsconfig.json, or a `tsconfig.<name>.json` beside that. */
const PLACES = [
	"tsconfig.json",
	"tsconfig.v.json",
	"packages/p/tsconfig.json",
	"packages/p/tsconfig.v.json"
] as const

type Place = (typeof PLACES)[number]

/** A tsconfig of the standard property's workspace that restates the Effect plugin: where it lies, and whether it sets
 * a diagnostic the standard sets to error off. */
export type Restatement = Readonly<{ place: Place; off: boolean }>

/** Every place a restatement lies at, setting the standard's severities or one diagnostic off. */
export const restatements = finite((source): Restatement => ({
	place: source.draw(element(PLACES)),
	off: source.draw(boolean)
}))

/** A diagnostic the shared base sets to error, which no repository's toolchain drops. */
const HELD_DIAGNOSTIC = "floatingEffect"

/** The severities the shared base's Effect plugin sets, by diagnostic: the standard of a repository that rejects
 * none. */
const standardSeverities = Effect.gen(function* () {
	const path = yield* Path.Path
	const base = yield* readTsconfig(path.resolve(DEVTOOLS, "tsconfig.base.json"))
	return Arr.reduce(
		Arr.filter(
			base.config.compilerOptions?.plugins ?? [],
			(plugin) => plugin.name === EFFECT_PLUGIN
		),
		{},
		(severities: Readonly<Record<string, string>>, plugin) => ({
			...severities,
			...plugin.diagnosticSeverity
		})
	)
})

/**
 * Writes the standard property's workspace under `scratch` and answers the gate's rejected-diagnostics findings at each
 * of its places, and last those at none of them: the root tsconfig.json declares the Effect plugin with the standard's
 * severities, a `tsconfig.v.json` beside it and package p's tsconfig.json extend it, and a `tsconfig.v.json` beside
 * that extends the package's; the restatement's place declares the plugin with the standard's severities, or with one
 * the standard sets to error off, and the others declare nothing.
 */
export const standardCounts = Effect.fn("standardCounts")(function* (
	scratch: string,
	restatement: Restatement
) {
	const path = yield* Path.Path
	const standard = yield* standardSeverities
	const severities = restatement.off ? { ...standard, [HELD_DIAGNOSTIC]: "off" } : standard
	const at = (place: Place, extended: Option.Option<string>): WrittenTsconfig => ({
		...Option.match(extended, { onNone: () => ({}), onSome: (named) => ({ extends: named }) }),
		...(place === restatement.place || place === "tsconfig.json"
			? {
					compilerOptions: {
						plugins: [
							{
								name: EFFECT_PLUGIN,
								diagnosticSeverity: place === restatement.place ? severities : standard
							}
						]
					}
				}
			: {})
	})
	const root = yield* workspaceRoot(scratch)
	yield* writeTsconfigs(root, [
		["tsconfig.json", at("tsconfig.json", Option.none())],
		["tsconfig.v.json", at("tsconfig.v.json", Option.some("./tsconfig.json"))]
	])
	const leaf = yield* writePackage(root, "packages/p", [
		["tsconfig.json", at("packages/p/tsconfig.json", Option.some("../../tsconfig.json"))],
		["tsconfig.v.json", at("packages/p/tsconfig.v.json", Option.some("./tsconfig.json"))]
	])
	const tsconfigs = yield* directoryTsconfigs({ root, packages: [leaf], effectFree: [] })
	const findings = yield* tsconfigFindings(tsconfigs, [])
	return countsAt(
		PLACES,
		Arr.filterMap(findings, (finding) =>
			finding.rule === "rejected-diagnostics"
				? Result.succeed(path.relative(root, finding.file))
				: Result.failVoid
		)
	)
})

/** The rejected-diagnostics findings the contract gives the standard property's workspace at each place, and last at
 * none: one at a restatement that sets a diagnostic off, none anywhere else. */
export const expectedStandardCounts = (restatement: Restatement) => [
	...Arr.map(PLACES, (place) => (restatement.off && place === restatement.place ? 1 : 0)),
	0
]

/** The roster the spelling property holds a listing to: three diagnostics of the installed @effect/tsgo, one with a
 * run of capitals. */
const ROSTER = ["floatingEffect", "cryptoRandomUUID", "globalJson"] as const

type Rostered = (typeof ROSTER)[number]

/** Each roster diagnostic in kebab case, as @effect/tsgo's oxlint presets spell it. */
const KEBAB: Readonly<Record<Rostered, string>> = {
	floatingEffect: "floating-effect",
	cryptoRandomUUID: "crypto-random-uuid",
	globalJson: "global-json"
}

/** How the shared base may list one diagnostic of the roster. */
const SPELLINGS = [
	"by its exact name",
	"in kebab case",
	"in lower case",
	"with a capital first",
	"by its exact name and in kebab case",
	"not at all",
	"by its exact name beside an unknown name"
] as const

type Spelling = (typeof SPELLINGS)[number]

/** A shared base's listing: every diagnostic of the roster by its exact name, but `diagnostic`, which it lists as
 * `spelling` says. */
export type Listing = Readonly<{ diagnostic: Rostered; spelling: Spelling }>

/** Every listing: each diagnostic of the roster, spelled each way. */
export const listings = finite((source): Listing => ({
	diagnostic: source.draw(element(ROSTER)),
	spelling: source.draw(element(SPELLINGS))
}))

/** The names a listing lists one diagnostic of the roster by. */
const spelledAs = (diagnostic: Rostered, spelling: Spelling): ReadonlyArray<string> => {
	switch (spelling) {
		case "by its exact name":
			return [diagnostic]
		case "in kebab case":
			return [KEBAB[diagnostic]]
		case "in lower case":
			return [Str.toLowerCase(diagnostic)]
		case "with a capital first":
			return [Str.capitalize(diagnostic)]
		case "by its exact name and in kebab case":
			return [diagnostic, KEBAB[diagnostic]]
		case "not at all":
			return []
		case "by its exact name beside an unknown name":
			return [diagnostic, "notADiagnostic"]
	}
}

/** What the roster property reads of the gate's diagnostic-roster findings over a listing: how many there are, and
 * whether one names the exact name of the diagnostic the listing respells. */
export type RosterReading = Readonly<{ findings: number; spelled: boolean }>

/** The gate's diagnostic-roster findings over a listing, held to the roster, as the property reads them. */
export const rosterReadingOf = (listing: Listing): RosterReading => {
	const findings = rosterFindings({
		root: "/repo",
		base: "/repo/tsconfig.base.json",
		listed: Arr.flatMap(ROSTER, (diagnostic) =>
			diagnostic === listing.diagnostic ? spelledAs(diagnostic, listing.spelling) : [diagnostic]
		),
		roster: ROSTER
	})
	return {
		findings: findings.length,
		spelled: Arr.some(findings, (finding) =>
			Option.exists(
				Option.fromUndefinedOr(finding.suggestion),
				Str.startsWith(`Spell it ${listing.diagnostic},`)
			)
		)
	}
}

/** What the contract gives a listing: a diagnostic listed by its exact name alone draws nothing; a respelling in its
 * place draws two, the diagnostic unlisted and the respelling unshipped, with its exact name; one beside the exact name
 * draws the respelling alone; an unlisted diagnostic draws one, and so does an unknown name. */
export const expectedReadingOf = (listing: Listing): RosterReading => {
	switch (listing.spelling) {
		case "by its exact name":
			return { findings: 0, spelled: false }
		case "in kebab case":
		case "in lower case":
		case "with a capital first":
			return { findings: 2, spelled: true }
		case "by its exact name and in kebab case":
			return { findings: 1, spelled: true }
		case "not at all":
		case "by its exact name beside an unknown name":
			return { findings: 1, spelled: false }
	}
}
