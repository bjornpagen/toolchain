import { regex } from "arkregex"
import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Order,
	Path,
	Predicate,
	Record as Rec,
	Result,
	Schema,
	String as Str
} from "effect"
import { Family, Property, type PropertyId, PropertyId as propertyId } from "#property.ts"
import { HARDENED_FLAGS, RunnerConfig } from "#runner/config.ts"
import { CONFIG_FILE, globMatches, isUnsupportedGlob } from "#runner/include.ts"

/**
 * What the runner loads at run time, by paths it learns only then: a package's runner config and its test modules.
 * This module alone imports dynamically, and checks what it loads: a config's default export is a RunnerConfig, and
 * every export of a test module is a Property or a Family.
 */

/** A runner config or a test module that could not be loaded as one, and why. */
export class LoadFailed extends Schema.TaggedError<LoadFailed, { readonly brand: unique symbol }>()(
	"LoadFailed",
	{ path: Schema.String, message: Schema.String }
) {}

/**
 * Imports `href` with the whole stack of anything its evaluation throws: a module that throws as it loads, at its own
 * top level or in what that calls (a compile, a digest, a schema built where the module loads), keeps every frame down
 * to the import's own, so thrownAt names that module however deep the throw. V8 cuts a stack at Error.stackTraceLimit
 * frames as it is thrown, ten by default, which a throw inside a compile passes; the limit is raised while the import
 * runs and given back when it settles.
 */
const importWhole = (href: string): Promise<unknown> => {
	const limit = Error.stackTraceLimit
	Error.stackTraceLimit = Number.POSITIVE_INFINITY
	return import(href).finally(() => {
		Error.stackTraceLimit = limit
	})
}

/** A stack frame's location, `file:///<path>:<line>:<column>`, bare or in parentheses after its function's name. */
const frameLocation = regex("(file://[^\\s()]+:\\d+:\\d+)")

/**
 * The module whose evaluation threw `cause` as an import loaded it, by its location: the last frame of the throw's stack
 * before node's own module evaluation (`node:internal/modules/esm/module_job`), which is that module's top level; none
 * where the throw carries no stack or its stack holds no such frame.
 */
const thrownAt = (cause: unknown): Option.Option<string> => {
	if (!Predicate.hasProperty(cause, "stack") || typeof cause.stack !== "string") {
		return Option.none()
	}
	const lines = Str.split(cause.stack, "\n")
	return Arr.findFirstIndex(lines, (line) =>
		Str.includes("node:internal/modules/esm/module_job")(line)
	).pipe(
		Option.flatMap((at) => Arr.get(lines, at - 1)),
		Option.flatMap((line) => Option.fromNullishOr(frameLocation.exec(line)?.[1]))
	)
}

/** A module's namespace, imported from its path under `root`. */
const imported = (root: string, path: string): Effect.Effect<object, LoadFailed, Path.Path> =>
	Effect.gen(function* () {
		const paths = yield* Path.Path
		const url = yield* Effect.mapError(paths.toFileUrl(paths.join(root, path)), (bad) =>
			LoadFailed.make({ path, message: `${path} has no file URL: ${bad.message}` })
		)
		const namespace = yield* Effect.tryPromise({
			try: (): Promise<unknown> => importWhole(url.href),
			catch: (cause) =>
				LoadFailed.make({
					path,
					message: `${path} did not load: ${String(cause)}${Option.match(thrownAt(cause), {
						onNone: () => "",
						onSome: (at) => `, thrown as ${at} loaded`
					})}`
				})
		})
		return yield* Effect.filterOrFail(
			Effect.succeed(namespace),
			(loaded): loaded is object => typeof loaded === "object" && loaded !== null,
			() => LoadFailed.make({ path, message: `${path} has no module namespace` })
		)
	})

/** A module's named exports, by name, in their order. */
const exportsOf = (namespace: object): ReadonlyArray<readonly [string, unknown]> =>
	Arr.flatMap(Reflect.ownKeys(namespace), (key) => {
		if (typeof key !== "string") {
			return []
		}
		const value: unknown = Reflect.get(namespace, key)
		return [[key, value] as const]
	})

/** The runner config of the package at `root`: its test.config.ts's default export. */
export const configOf = (root: string): Effect.Effect<RunnerConfig, LoadFailed, Path.Path> =>
	Effect.flatMap(imported(root, CONFIG_FILE), (namespace) => {
		const config: unknown = Reflect.get(namespace, "default")
		return config instanceof RunnerConfig
			? Effect.succeed(config)
			: Effect.fail(
					LoadFailed.make({
						path: CONFIG_FILE,
						message: `${CONFIG_FILE} must export defineRunner({ include, conditions, layer }) as its default`
					})
				)
	})

/**
 * The runner config of the package at `root` where it states one (a test.config.ts), or none: a package whose tests
 * another runner runs alone (Vitest modules, which a census judges as foreign commands) states no runner config. A
 * config that is there but does not load fails, as configOf does.
 */
export const statedConfigOf = (
	root: string
): Effect.Effect<Option.Option<RunnerConfig>, LoadFailed, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const paths = yield* Path.Path
		const stated = yield* Effect.mapError(fs.exists(paths.join(root, CONFIG_FILE)), (cause) =>
			LoadFailed.make({
				path: CONFIG_FILE,
				message: `${CONFIG_FILE} could not be looked for: ${cause.message}`
			})
		)
		return stated ? yield* Effect.asSome(configOf(root)) : Option.none()
	})

/** The file that makes a directory a package's root, whose own gate runs its runners. */
const PACKAGE_FILE = "package.json"

/**
 * The nested runners of the package at `root`, each its directory's path from `root`, in path order: every directory
 * below `root` that holds a test.config.ts of its own (a suite whose services, include or budget are its own, as a
 * differential suite whose services open sandboxes over a foreign checkout), found by a walk of the package that
 * enters no node_modules, no directory whose name starts with a dot, and no directory holding a package.json, another
 * package, whose own run runs its runners. `toolchain-test run` runs the package's runner and every nested one, each
 * keyed by its verdict cache (affected.ts runKeyingAt), so whatever gate runs the package runs each nested runner's
 * properties exactly where their closures changed, and no runner stands outside every gate. A nested runner's test
 * modules are its own alone (globbed).
 */
export const runnersAt = (
	root: string
): Effect.Effect<ReadonlyArray<string>, LoadFailed, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const below = (
			relative: string
		): Effect.Effect<ReadonlyArray<string>, LoadFailed, FileSystem.FileSystem> =>
			Effect.gen(function* () {
				const directory = relative === "" ? root : `${root}/${relative}`
				const entries = yield* Effect.mapError(fs.readDirectoryEntries(directory), (failed) =>
					LoadFailed.make({
						path: directory,
						message: `${directory} could not be read: ${failed.message}`
					})
				)
				const names = new Set(Arr.map(entries, (entry) => entry.name))
				if (relative !== "" && names.has(PACKAGE_FILE)) {
					return []
				}
				const inner = yield* Effect.forEach(
					Arr.filter(
						entries,
						(entry) => entry.name !== "node_modules" && !Str.startsWith(".")(entry.name)
					),
					(entry) =>
						Effect.gen(function* () {
							const path = relative === "" ? entry.name : `${relative}/${entry.name}`
							const type =
								entry.type === "Unknown"
									? (yield* Effect.mapError(fs.stat(`${root}/${path}`), (failed) =>
											LoadFailed.make({
												path,
												message: `${path} could not be read: ${failed.message}`
											})
										)).type
									: entry.type
							return type === "Directory" ? yield* below(path) : []
						})
				)
				return [
					...(relative !== "" && names.has(CONFIG_FILE) ? [relative] : []),
					...Arr.flatten(inner)
				]
			})
		const found = yield* below("")
		return Arr.sort(found, Order.String)
	})

/**
 * The flags a command must run under in the package at `root`: the hardened flags, and the export conditions of the
 * runner config it states, where it states one (statedConfigOf).
 */
export const requiredFlagsAt = (root: string) =>
	Effect.map(statedConfigOf(root), (stated): ReadonlyArray<string> => [
		...HARDENED_FLAGS,
		...Option.match(stated, {
			onNone: () => [],
			onSome: (config) => Arr.map(config.conditions, (condition) => `--conditions=${condition}`)
		})
	])

/** One property a test module exports, as a command names it: its identity, and its module's path from the package root. */
export type Named = Readonly<{ id: PropertyId; module: string }>

/** One property a test module exports, loaded: its identity and module (Named), and the property. */
export type Discovered = Named & Readonly<{ property: Property }>

/**
 * The properties of one test module, each export a Property or a Family, a family's members each its own property
 * (`<export>/<key>`). Any other export fails the load, naming it: a test module is properties and nothing else.
 */
const propertiesOf = (
	path: string,
	namespace: object
): Effect.Effect<ReadonlyArray<Discovered>, LoadFailed> =>
	Effect.forEach(exportsOf(namespace), ([name, value]) => {
		if (value instanceof Property) {
			return Effect.succeed([{ id: propertyId(`${path}#${name}`), module: path, property: value }])
		}
		if (value instanceof Family) {
			return Effect.succeed(
				Arr.map(Rec.toEntries(value.members), ([key, member]) => ({
					id: propertyId(`${path}#${name}/${key}`),
					module: path,
					property: member
				}))
			)
		}
		return Effect.fail(
			LoadFailed.make({
				path,
				message: `${path}#${name} is neither a Property nor a Family: a test module exports properties alone (property.explore, property.exhaust, property.batched, property.interleave, property.stateful, family)`
			})
		)
	}).pipe(Effect.map(Arr.flatten))

/** Every leading run of `segments`, joined by `/`, the shortest first: none of the empty run, the whole run last. */
const leadingOf = (segments: ReadonlyArray<string>): ReadonlyArray<string> =>
	Arr.drop(
		Arr.scan(segments, "", (above, segment) => (above === "" ? segment : `${above}/${segment}`)),
		1
	)

/** The directories above a file of these path segments, each its path joined by `/`, the shortest first. */
const directoriesAbove = (segments: ReadonlyArray<string>): ReadonlyArray<string> =>
	Arr.dropRight(leadingOf(segments), 1)

/**
 * The files one glob matches under `root`: the directory its literal leading segments name, walked, every file there
 * matched against the rest; nothing under a node_modules directory, and nothing of another runner: a directory below
 * `root` that holds a test.config.ts of its own is a nested runner's (runnersAt), so no file in it, nor in any
 * directory under it, is this runner's, and each test module is the one runner's whose directory is nearest above it.
 * A glob with syntax beyond `*` and `**` fails the load, naming it, rather than match something else.
 */
const globbed = (
	root: string,
	glob: string
): Effect.Effect<ReadonlyArray<string>, LoadFailed, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		if (isUnsupportedGlob(glob)) {
			return yield* LoadFailed.make({
				path: CONFIG_FILE,
				message: `${CONFIG_FILE}: the include glob ${glob} uses syntax beyond * and **`
			})
		}
		const segments = Str.split(glob, "/")
		const base = Arr.takeWhile(Arr.dropRight(segments, 1), (segment) => !Str.includes("*")(segment))
		const rest = Arr.drop(segments, base.length)
		const directory = Arr.join([root, ...base], "/")
		const fs = yield* FileSystem.FileSystem
		const existing = (path: string) =>
			Effect.mapError(fs.exists(path), (failed) =>
				LoadFailed.make({ path, message: `${path} could not be read: ${failed.message}` })
			)
		const exists = yield* existing(directory)
		const heldAbove = yield* Effect.forEach(leadingOf(base), (above) =>
			existing(`${root}/${above}/${CONFIG_FILE}`)
		)
		const nestedAbove = Arr.some(heldAbove, (held) => held)
		if (!exists || nestedAbove) {
			return []
		}
		const entries = yield* Effect.mapError(
			fs.readDirectory(directory, { recursive: true }),
			(failed) =>
				LoadFailed.make({
					path: directory,
					message: `${directory} could not be read: ${failed.message}`
				})
		)
		const walked = Arr.filter(
			Arr.map(entries, (entry) => Str.split(Str.replaceAll("\\", "/")(entry), "/")),
			(relative) => !Arr.contains(relative, "node_modules")
		)
		const nested = new Set(
			Arr.flatMap(walked, (relative) =>
				relative.length > 1 && Arr.lastNonEmpty(relative) === CONFIG_FILE
					? [Arr.join(Arr.initNonEmpty(relative), "/")]
					: []
			)
		)
		return Arr.flatMap(walked, (relative) =>
			!Arr.some(directoriesAbove(relative), (above) => nested.has(above)) &&
			globMatches(rest, relative)
				? [Arr.join([...base, ...relative], "/")]
				: []
		)
	})

/** The files these globs (a config's include or smallStack) match under `root`, in path order. */
export const matchedBy = (
	root: string,
	globs: ReadonlyArray<string>
): Effect.Effect<ReadonlyArray<string>, LoadFailed, FileSystem.FileSystem> =>
	Effect.map(
		Effect.forEach(globs, (glob) => globbed(root, glob)),
		(found) => Arr.sort(Arr.dedupe(Arr.flatten(found)), Order.String)
	)

/** Every property of these test modules under `root`, in module order and then export order. */
export const discover = (
	root: string,
	modules: ReadonlyArray<string>
): Effect.Effect<ReadonlyArray<Discovered>, LoadFailed, Path.Path> =>
	Effect.map(
		Effect.forEach(modules, (path) =>
			Effect.flatMap(imported(root, path), (namespace) => propertiesOf(path, namespace))
		),
		Arr.flatten
	)

/**
 * The load's refusals of these properties' sampled searches over spaces an exhaustion states better (property.ts
 * Exhaustible), one line each, so a module's load lists all it must restate; none when no property is one. A run never
 * counts a space: only a module's load in a load's process asks (load-child.ts), once per module and closure, and only
 * `toolchain-test load` fails on them; a command that names properties reads its identities whatever they are.
 */
export const exhaustibleRefusals = (discovered: ReadonlyArray<Discovered>): ReadonlyArray<string> =>
	Arr.flatMap(discovered, ({ id, property }) =>
		Option.match(property.exhaustible(), {
			onNone: () => [],
			onSome: ({ cases, least }) => [
				`${id} samples a space of ${cases} cases, no more than the ${least} the fewest full run of it runs: state it property.exhaust(finite(space), { box }) (property.exhaustBatched for a batched one), which runs each case once and is a proof`
			]
		})
	)

/** Where a property identity points: its module, its export, and a family's key. */
export type Pointed = Readonly<{ module: string; name: string; key: Option.Option<string> }>

/** The module, export and key an identity names, none when it is no identity. */
export const pointedOf = (id: string): Option.Option<Pointed> =>
	Option.flatMap(Str.indexOf("#")(id), (hash) => {
		const module = Str.slice(0, hash)(id)
		const rest = Str.slice(hash + 1)(id)
		return Str.isNonEmpty(module) && Str.isNonEmpty(rest)
			? Str.indexOf("/")(rest).pipe(
					Option.match({
						onNone: () => ({ module, name: rest, key: Option.none() }),
						onSome: (slash) => ({
							module,
							name: Str.slice(0, slash)(rest),
							key: Option.some(Str.slice(slash + 1)(rest))
						})
					}),
					Option.some
				)
			: Option.none()
	})

/** The property an identity names, loaded from its module under `root`. */
export const propertyAt = (
	root: string,
	id: string
): Effect.Effect<Property, LoadFailed, Path.Path> =>
	Option.match(pointedOf(id), {
		onNone: () =>
			Effect.fail(
				LoadFailed.make({
					path: id,
					message: `${id} is no property identity: <module>#<export>[/<key>]`
				})
			),
		onSome: (pointed) =>
			Effect.flatMap(imported(root, pointed.module), (namespace) => {
				const value: unknown = Reflect.get(namespace, pointed.name)
				const member: unknown = Option.match(pointed.key, {
					onNone: () => value,
					onSome: (key) => (value instanceof Family ? value.members[key] : undefined)
				})
				return member instanceof Property
					? Effect.succeed(member)
					: Effect.fail(
							LoadFailed.make({ path: pointed.module, message: `${id} names no property` })
						)
			})
	})

/** One value a kept regression holds, as a value file states it: the value, why it is kept, and since when. */
const KeptValue = Schema.Struct({
	value: Schema.Unknown,
	reason: Schema.String,
	since: Schema.String.check(Schema.isPattern(regex("^[0-9]{4}-[0-9]{2}-[0-9]{2}$")))
})

/** The kept values a value file states: its default export, an array of { value, reason, since }. */
const KeptValues = Schema.Array(KeptValue)

type KeptValue = typeof KeptValue.Type

/**
 * The kept values of a value file (a module under `root` whose default export is an array of { value, reason, since }),
 * which `toolchain-test keep` turns into replay tokens.
 */
export const keptValuesAt = (
	root: string,
	path: string
): Effect.Effect<ReadonlyArray<KeptValue>, LoadFailed, Path.Path> =>
	Effect.flatMap(imported(root, path), (namespace) =>
		Effect.mapError(
			Schema.decodeUnknownEffect(KeptValues)(Reflect.get(namespace, "default")),
			(wrong) =>
				LoadFailed.make({
					path,
					message: `${path} must export as its default an array of { value, reason, since: "YYYY-MM-DD" }: ${wrong.message}`
				})
		)
	)

/** A runner a run runs (runnersAt: "" the package's own, else a nested one's directory) and what it is given to select. */
type Routed = Readonly<{ runner: string; selected: ReadonlyArray<string> }>

/**
 * What each runner of a package whose nested runners are `nested` (runnersAt) is given of `selected`, the paths and
 * property identities a run names from the package's root: each the deepest nested runner's whose directory holds the
 * path or the identity's module, from that directory, else the package's own; each runner given one, the package's
 * own first and the nested in path order. Every runner, given nothing, when nothing is selected.
 */
export const routedTo = (
	nested: ReadonlyArray<string>,
	selected: ReadonlyArray<string>
): ReadonlyArray<Routed> => {
	const runners = ["", ...nested]
	if (!Arr.isReadonlyArrayNonEmpty(selected)) {
		return Arr.map(runners, (runner) => ({ runner, selected: [] }))
	}
	const placed = Arr.map(selected, (text) => {
		const module = Option.match(pointedOf(text), {
			onNone: () => text,
			onSome: (pointed) => pointed.module
		})
		const holder = Arr.reduce(nested, "", (deepest, runner) =>
			(module === runner || Str.startsWith(`${runner}/`)(module)) && runner.length > deepest.length
				? runner
				: deepest
		)
		return {
			runner: holder,
			text: holder === "" ? text : Str.slice(Math.min(holder.length + 1, text.length))(text)
		}
	})
	return Arr.flatMap(runners, (runner) => {
		const given = Arr.filterMap(placed, (one) =>
			one.runner === runner ? Result.succeed(one.text) : Result.failVoid
		)
		return Arr.isReadonlyArrayNonEmpty(given) ? [{ runner, selected: given }] : []
	})
}
