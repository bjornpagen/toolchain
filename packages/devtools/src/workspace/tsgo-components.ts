import { Array as Arr, Effect, FileSystem, Option, Path, Predicate, Record, Schema } from "effect"
import { DevtoolFailure } from "#shared/devtool.ts"
import type { Finding } from "#shared/finding.ts"

/**
 * The components law (tsgo-components): every component @effect/tsgo patches that the repository installs is at a
 * version the installed @effect/tsgo ships a patched build of. TypeScript 7 loads no plugin, so @effect/tsgo ships an
 * Effect-patched build of each version it supports of each component (typescript, tsrs, oxlint, oxlint-tsgolint), and
 * runs the one of the installed version when it ships it and otherwise, silently, the latest it ships: so an
 * @effect/tsgo that no longer supports the installed tsrs (0.74.1 ships tsrs2, tsrs4 and tsrs5, where the toolchain pins
 * tsrs3) checks every program with a compiler the lockfile names nowhere. The supported versions are read from the
 * platform package's table of what it ships (`lib/upstream.json`, its `components`), the installed ones from each
 * component's own manifest, both as the dev tools resolve them. tsrs must be installed: the typecheck runs it
 * (`effect-tsgo tsrs`), and with none installed it runs the latest build @effect/tsgo ships, a version no lockfile names.
 * A component the table names that the repository installs no copy of, other than tsrs, is no law's to judge. A table
 * that cannot be found or read fails the gate: an unknown table is never a pass. No exception excuses a finding.
 */

/** The rule's id, as its findings name it. */
export const TSGO_COMPONENTS_RULE = "tsgo-components"

/** The component the typecheck runs through @effect/tsgo, which must be installed. */
const TYPECHECKER = "tsrs"

/** What the law reads of the platform package's table: each component it ships, by its package name, and its versions. */
const Upstream = Schema.fromJsonString(
	Schema.Struct({
		components: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown))
	})
)

/** A component as the repository installs it: its package name, its version, and the manifest that states it. */
export type InstalledComponent = Readonly<{ name: string; version: string; file: string }>

/**
 * What the law judges: the installed @effect/tsgo's version and the file of its table, each component the table names
 * with the versions it ships, and each of those components the repository installs.
 */
export type Components = Readonly<{
	tsgo: string
	table: string
	supported: ReadonlyMap<string, ReadonlyArray<string>>
	installed: ReadonlyArray<InstalledComponent>
}>

/** One way the installed components break the law. */
type Unsupported = Readonly<
	| { kind: "unsupported"; component: InstalledComponent; supported: ReadonlyArray<string> }
	| { kind: "absent"; name: string; supported: ReadonlyArray<string> }
>

/** Every component the repository installs at a version the table does not ship, and the typechecker if none is installed. */
const unsupportedOf = (components: Components): ReadonlyArray<Unsupported> => [
	...Arr.flatMap(components.installed, (component): ReadonlyArray<Unsupported> =>
		Option.match(Option.fromUndefinedOr(components.supported.get(component.name)), {
			onNone: () => [],
			onSome: (supported) =>
				Arr.contains(supported, component.version)
					? []
					: [{ kind: "unsupported", component, supported }]
		})
	),
	...Option.match(Option.fromUndefinedOr(components.supported.get(TYPECHECKER)), {
		onNone: () => [],
		onSome: (supported): ReadonlyArray<Unsupported> =>
			Arr.some(components.installed, (component) => component.name === TYPECHECKER)
				? []
				: [{ kind: "absent", name: TYPECHECKER, supported }]
	})
]

/** Versions as a list a reader takes in at a glance. */
const listed = (versions: ReadonlyArray<string>): string => Arr.join(versions, ", ")

/** The law's findings over `components`, each at the manifest of the component it judges, or at the table. */
export const tsgoComponentFindings = (components: Components): ReadonlyArray<Finding> =>
	Arr.map(unsupportedOf(components), (unsupported): Finding => {
		switch (unsupported.kind) {
			case "unsupported":
				return {
					file: unsupported.component.file,
					line: 1,
					column: 1,
					rule: TSGO_COMPONENTS_RULE,
					message: `${unsupported.component.name} ${unsupported.component.version} is installed, and @effect/tsgo ${components.tsgo} ships no patched build of it (it ships ${listed(unsupported.supported)}), so it runs another version of ${unsupported.component.name} than the lockfile names.`,
					suggestion: `State ${unsupported.component.name} at one of ${listed(unsupported.supported)} in the catalog, or move @effect/tsgo to a release that ships ${unsupported.component.name} ${unsupported.component.version}, in one commit.`
				}
			case "absent":
				return {
					file: components.table,
					line: 1,
					column: 1,
					rule: TSGO_COMPONENTS_RULE,
					message: `${unsupported.name} is not installed, so the typecheck (effect-tsgo ${unsupported.name}) runs the latest build @effect/tsgo ${components.tsgo} ships, a version no lockfile names.`,
					suggestion: `Install ${unsupported.name} at one of ${listed(unsupported.supported)}.`
				}
		}
	})

/** What the law reads of a manifest: its version. */
const Manifest = Schema.fromJsonString(Schema.Struct({ version: Schema.String }))

const inspectionFailure = (subject: string) => (cause: unknown) =>
	DevtoolFailure.make({ detail: `${subject} could not be read`, cause })

/** Whether a failed resolution found no package of the name at all, Node's ERR_MODULE_NOT_FOUND. */
const notFound = (cause: unknown): boolean =>
	Predicate.hasProperty(cause, "code") && cause.code === "ERR_MODULE_NOT_FOUND"

/**
 * The path of `name`'s manifest as the dev tools resolve it, none where nothing installs it; any other failure to
 * resolve it (a package that exports no manifest) fails the gate.
 */
const resolvedManifest = (name: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path
		return yield* Effect.try({
			try: () => new URL(import.meta.resolve(`${name}/package.json`)),
			catch: inspectionFailure(`${name}'s manifest`)
		}).pipe(
			Effect.flatMap((url) =>
				path.fromFileUrl(url).pipe(Effect.mapError(inspectionFailure(url.href)))
			),
			Effect.asSome,
			Effect.catchIf(
				(failure) => notFound(failure.cause),
				() => Effect.succeedNone
			)
		)
	})

/** The version a manifest states. */
const versionAt = (file: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const text = yield* fs.readFileString(file).pipe(Effect.mapError(inspectionFailure(file)))
		const manifest = yield* Schema.decodeEffect(Manifest)(text).pipe(
			Effect.mapError(inspectionFailure(`${file}'s version`))
		)
		return manifest.version
	})

/**
 * The components as the dev tools resolve them: the installed @effect/tsgo, its platform package's table beside it
 * (`@effect/tsgo-<platform>-<arch>`, a sibling of @effect/tsgo in pnpm's layouts, hoisted and isolated alike), and each
 * component the table names that resolves. An @effect/tsgo or a table that cannot be found or read fails the gate.
 */
export const installedComponents = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const tsgoManifest = yield* resolvedManifest("@effect/tsgo")
	if (Option.isNone(tsgoManifest)) {
		return yield* DevtoolFailure.make({ detail: "@effect/tsgo could not be resolved" })
	}
	const tsgoReal = yield* fs
		.realPath(tsgoManifest.value)
		.pipe(Effect.mapError(inspectionFailure(tsgoManifest.value)))
	const tsgoDirectory = path.dirname(tsgoReal)
	const table = path.join(
		path.dirname(tsgoDirectory),
		`tsgo-${process.platform}-${process.arch}`,
		"lib",
		"upstream.json"
	)
	const text = yield* fs.readFileString(table).pipe(Effect.mapError(inspectionFailure(table)))
	const upstream = yield* Schema.decodeEffect(Upstream)(text).pipe(
		Effect.mapError(inspectionFailure(`${table}'s components`))
	)
	const supported = new Map(
		Arr.map(
			Record.toEntries(upstream.components),
			([name, versions]) => [name, Record.keys(versions)] as const
		)
	)
	const installed = yield* Effect.forEach([...supported.keys()], (name) =>
		Effect.flatMap(resolvedManifest(name), (manifest) =>
			Option.match(manifest, {
				onNone: () => Effect.succeed<ReadonlyArray<InstalledComponent>>([]),
				onSome: (file) => Effect.map(versionAt(file), (version) => [{ name, version, file }])
			})
		)
	)
	return {
		tsgo: yield* versionAt(tsgoManifest.value),
		table,
		supported,
		installed: Arr.flatten(installed)
	} satisfies Components
})
