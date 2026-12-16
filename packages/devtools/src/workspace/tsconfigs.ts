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
import { DevtoolFailure } from "#shared/devtool.ts"
import { jsoncValueOf } from "#shared/jsonc.ts"
import { relativeTo } from "#shared/repository.ts"
import { segmentMatchesText } from "#workspace/dead-paths.ts"
import { EffectFree, type TsconfigRule, type WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The repository's tsconfig gate, run by the workspace gate at the repository root: the Effect diagnostics every
 * tsconfig sets, the shared base's list held to the installed @effect/tsgo's roster, the one plugin block the root
 * tsconfig declares, the Effect-free packages the repository's toolchain lists, and the files each project roots. The
 * tsconfigs it holds are the two bases the dev tools ship and every tsconfig.json and `tsconfig.<name>.json` of the
 * repository's own files, at any depth: a base the root tsconfig.json's chain reaches, and every other a project, which
 * a typecheck's `-p` may name. It reads each once, as TypeScript reads it, JSON with comments, follows every extends of
 * its chain once, and opens no TypeScript program. A workspace package under the root's vendor/ is another repository's, checked
 * by that repository's own gate, so the gate leaves it alone.
 */

const inspectionFailure = (subject: string) => (cause: unknown) =>
	DevtoolFailure.make({ detail: `${subject} could not be inspected`, cause })

/** The Effect language service's plugin name in a tsconfig's `compilerOptions.plugins`. */
const EFFECT_PLUGIN = "@effect/language-service"

/** The tsconfig a directory's typecheck reads when it names none. */
const PRIMARY = "tsconfig.json"

/** The options of the Effect plugin that decide whether its diagnostics reach a check's verdict at all: whether it
 * reports any (`diagnostics`), whether an error, a warning or a suggestion of it fails the exit status, and whether
 * suggestions are reported. Every block that declares the plugin states each as the shared base does (or leaves it to
 * the default the installed @effect/tsgo's schema gives it, where the base's is the same), so no repository turns its
 * diagnostics out of its verdict in one flag. */
const VERDICT_OPTIONS = [
	"diagnostics",
	"ignoreEffectErrorsInTscExitCode",
	"ignoreEffectWarningsInTscExitCode",
	"ignoreEffectSuggestionsInTscExitCode",
	"includeSuggestionsInTsc"
] as const

type VerdictOption = (typeof VERDICT_OPTIONS)[number]

/** A per-file override of the Effect plugin's options: the files it holds, which the gate reads as literal paths from
 * the tsconfig's directory, the files it leaves out, and the severities it sets there. */
const Override = Schema.Struct({
	include: Schema.String.pipe(Schema.Array, Schema.optionalKey),
	exclude: Schema.String.pipe(Schema.Array, Schema.optionalKey),
	options: Schema.optionalKey(
		Schema.Struct({
			diagnosticSeverity: Schema.optionalKey(Schema.Record(Schema.String, Schema.String))
		})
	)
})

/** A compiler plugin a tsconfig declares, read as the Effect plugin's options are: its name, the severity it sets per
 * diagnostic, the options that decide its verdict, and its per-file overrides. */
const Plugin = Schema.Struct({
	name: Schema.String,
	diagnosticSeverity: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
	diagnostics: Schema.optionalKey(Schema.Boolean),
	ignoreEffectErrorsInTscExitCode: Schema.optionalKey(Schema.Boolean),
	ignoreEffectWarningsInTscExitCode: Schema.optionalKey(Schema.Boolean),
	ignoreEffectSuggestionsInTscExitCode: Schema.optionalKey(Schema.Boolean),
	includeSuggestionsInTsc: Schema.optionalKey(Schema.Boolean),
	overrides: Override.pipe(Schema.Array, Schema.optionalKey)
})

type Plugin = typeof Plugin.Type

/** What the gate reads of a tsconfig: the configs it extends, the files it roots (its files, include and exclude, each
 * relative to its own directory), the projects it references, and the plugins it declares. */
const Tsconfig = Schema.Struct({
	extends: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
	files: Schema.String.pipe(Schema.Array, Schema.optionalKey),
	include: Schema.String.pipe(Schema.Array, Schema.optionalKey),
	exclude: Schema.String.pipe(Schema.Array, Schema.optionalKey),
	references: Schema.Struct({ path: Schema.String }).pipe(Schema.Array, Schema.optionalKey),
	compilerOptions: Schema.optionalKey(
		Schema.Struct({ plugins: Plugin.pipe(Schema.Array, Schema.optionalKey) })
	)
})

const decodeTsconfig = Schema.decodeUnknownEffect(Tsconfig)

/** A tsconfig as the gate read it: its file, its text, and what the gate reads of it. */
type TsconfigRead = Readonly<{ file: string; text: string; config: typeof Tsconfig.Type }>

/** The tsconfig at `file`, read as TypeScript reads one: JSON with comments. A tsconfig that cannot be read, or that
 * is not JSON with comments of the shape the gate reads, fails the run. */
export const readTsconfig = Effect.fn("readTsconfig")(function* (file: string) {
	const fs = yield* FileSystem.FileSystem
	const text = yield* fs.readFileString(file).pipe(Effect.mapError(inspectionFailure(file)))
	const value = yield* jsoncValueOf(file, text)
	const config = yield* decodeTsconfig(value).pipe(
		Effect.mapError((cause) =>
			DevtoolFailure.make({ detail: `${file} is not a tsconfig this gate reads`, cause })
		)
	)
	const read: TsconfigRead = { file, text, config }
	return read
})

/** The Effect language-service plugins a tsconfig declares. */
const effectBlocksIn = (config: typeof Tsconfig.Type): ReadonlyArray<Plugin> =>
	Arr.filter(config.compilerOptions?.plugins ?? [], (plugin) => plugin.name === EFFECT_PLUGIN)

/** The severities each Effect language-service plugin a tsconfig declares sets, by diagnostic. */
const severitiesIn = (
	config: typeof Tsconfig.Type
): ReadonlyArray<Readonly<Record<string, string>>> =>
	Arr.map(effectBlocksIn(config), (plugin) => plugin.diagnosticSeverity ?? {})

/** The tsconfig base the dev tools ship, which sets every diagnostic of the installed @effect/tsgo to error, or off where
 * the toolchain drops it: each repository's root tsconfig restates the plugin once with its own rejections off too. */
const TSCONFIG_BASE = `${import.meta.dirname}/../../tsconfig.base.json`

/** The tsconfig base the dev tools ship for an Effect-free package, as a package's tsconfig names it, and where it lies:
 * the shared base with an empty plugin list. A repository's own base that sets no plugin serves as well, as the gate
 * judges what a tsconfig resolves to, never which file it names. */
const EFFECT_FREE_BASE = "@bjornpagen/devtools/tsconfig.effect-free.json"

const EFFECT_FREE_BASE_FILE = `${import.meta.dirname}/../../tsconfig.effect-free.json`

/**
 * The Effect diagnostics the toolchain turns off for every repository, each with why. The shared base lists each at
 * off, and so does every tsconfig that restates the plugin, so no repository is asked to obey one or rejects it on its
 * own.
 */
const DROPPED_DIAGNOSTICS: Readonly<Record<string, string>> = {
	missingConcurrencyOption:
		"Effect.forEach and Effect.all run one effect at a time when no concurrency is stated, so the option it demands restates the default as { concurrency: 1 }, and a width is a limit that answers to its evidence where it is written, not to a diagnostic (Bjorn, 2026-11-14)"
}

/** Whether a file's name is a tsconfig's: a directory's tsconfig.json, or a `tsconfig.<name>.json` beside it. */
const isTsconfigName = (name: string): boolean =>
	name === PRIMARY || (Str.startsWith("tsconfig.")(name) && Str.endsWith(".json")(name))

/** A tsconfig and the chain it extends, each config of it read once: what each of its extends names, in its order. */
type Chain = TsconfigRead & Readonly<{ extended: ReadonlyArray<Extended> }>

/** What one extends of a tsconfig names: a tsconfig the gate found, with its own chain; a specifier that names no
 * tsconfig the gate finds; or a tsconfig the chain already passed through, which TypeScript refuses as a cycle. */
type Extended =
	| Readonly<{ kind: "found"; chain: Chain }>
	| Readonly<{ kind: "missing"; specifier: string }>
	| Readonly<{ kind: "cycle"; file: string }>

/** The chains read so far, by file, so no tsconfig is read twice however many chains pass through it. */
type Memo = Readonly<Record<string, Chain>>

/** A tsconfig's extends read so far, and the chains read by then. */
type Folded = Readonly<{ extended: ReadonlyArray<Extended>; memo: Memo }>

const appended = (sofar: Folded, extended: Extended, memo: Memo): Folded => ({
	extended: [...sofar.extended, extended],
	memo
})

/** The configs a tsconfig extends: none, the one it names, or each of a list. */
const extendedOf = (config: typeof Tsconfig.Type): ReadonlyArray<string> => {
	const named = config.extends
	if (named === undefined) {
		return []
	}
	return typeof named === "string" ? [named] : named
}

/** A tsconfig a config extends, found as TypeScript finds it: a path relative to the config, or a package's file looked
 * up in the node_modules above it; a name without `.json` is tried with it, and a package with its tsconfig.json. */
const extendedFile = (from: string, specifier: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		const directory = path.dirname(from)
		const candidatesAt = (target: string): ReadonlyArray<string> =>
			Str.endsWith(".json")(target) ? [target] : [`${target}.json`, `${target}/tsconfig.json`]
		const candidates =
			Str.startsWith(".")(specifier) || Str.startsWith("/")(specifier)
				? candidatesAt(path.resolve(directory, specifier))
				: Arr.flatMap(
						Arr.map(directoriesUp(directory), (above) => `${above}/node_modules/${specifier}`),
						candidatesAt
					)
		const found = yield* Effect.filter(candidates, (candidate) =>
			fs.exists(candidate).pipe(Effect.mapError(inspectionFailure(candidate)))
		)
		return Arr.head(found)
	})

/** A directory and each one above it, nearest first. */
const directoriesUp = (directory: string): ReadonlyArray<string> => {
	const segments = Str.split("/")(directory)
	return Arr.map(Arr.take(segments, segments.length - 1), (_, index) =>
		Arr.join(Arr.take(segments, segments.length - index), "/")
	)
}

/** The tsconfig at `file` with its whole chain, `through` the configs that led to it, each config read once across
 * every chain `memo` holds. */
const chainOf = (
	file: string,
	through: ReadonlyArray<string>,
	memo: Memo
): Effect.Effect<
	Readonly<{ chain: Chain; memo: Memo }>,
	DevtoolFailure,
	FileSystem.FileSystem | Path.Path
> =>
	Option.match(Record.get(memo, file), {
		onSome: (chain) => Effect.succeed({ chain, memo }),
		onNone: () =>
			Effect.gen(function* () {
				const read = yield* readTsconfig(file)
				const passed = [...through, file]
				const folded = yield* Effect.reduce(
					extendedOf(read.config),
					(): Folded => ({ extended: [], memo }),
					(sofar, specifier) =>
						Effect.flatMap(extendedFile(file, specifier), (target) =>
							Option.match(target, {
								onNone: () =>
									Effect.succeed(appended(sofar, { kind: "missing", specifier }, sofar.memo)),
								onSome: (found) =>
									Arr.contains(passed, found)
										? Effect.succeed(appended(sofar, { kind: "cycle", file: found }, sofar.memo))
										: Effect.map(chainOf(found, passed, sofar.memo), (next) =>
												appended(sofar, { kind: "found", chain: next.chain }, next.memo)
											)
							})
						)
				)
				const chain: Chain = { ...read, extended: folded.extended }
				return { chain, memo: { ...folded.memo, [file]: chain } }
			})
	})

/** A workspace package as the gate holds it: its root, and whether the toolchain's effectFree lists it. */
type Package = Readonly<{ leaf: string; listed: boolean }>

/** What a tsconfig of the repository's own, other than its root tsconfig.json, is, by the extends graph: a base the root
 * tsconfig.json's chain reaches, which the root's block replaces; or a project, a typecheck's `-p` target, held to the
 * root's one plugin block unless it lies in a package the toolchain's effectFree lists (that package). */
type Role =
	| Readonly<{ kind: "base" }>
	| Readonly<{ kind: "project"; effectFree: Option.Option<Package> }>

/** A tsconfig of the repository's own, with its chain, and what it is. */
type Held = Readonly<{ chain: Chain; role: Role }>

/** The dependency fields of a package.json, each by package name. */
const Dependencies = Schema.optionalKey(Schema.Record(Schema.String, Schema.String))

/** What the gate reads of a package's package.json: every package it depends on, by field. */
const PackageManifest = Schema.fromJsonString(
	Schema.Struct({
		dependencies: Dependencies,
		devDependencies: Dependencies,
		peerDependencies: Dependencies,
		optionalDependencies: Dependencies
	})
)

const decodePackageManifest = Schema.decodeUnknownEffect(PackageManifest)

/** The tsconfigs the gate holds in a workspace, each read once with its chain: the two bases the dev tools ship, the
 * root tsconfig.json, and every other of the repository's own with what it is; the own packages with no tsconfig.json;
 * the manifest of each package the toolchain's effectFree lists; every own package; the directories effectFree lists,
 * relative to the root; and the repository's files, by their paths from the root, which its projects root. */
type Tsconfigs = Readonly<{
	root: string
	base: Chain
	effectFreeBase: Chain
	rootTsconfig: Chain
	others: ReadonlyArray<Held>
	bare: ReadonlyArray<Package>
	manifests: ReadonlyArray<Readonly<{ leaf: string; manifest: typeof PackageManifest.Type }>>
	packages: ReadonlyArray<Package>
	effectFree: ReadonlyArray<string>
	files: ReadonlyArray<string>
}>

/** The package.json of a package's root. */
const readManifest = Effect.fn("readManifest")(function* (leaf: string) {
	const fs = yield* FileSystem.FileSystem
	const file = `${leaf}/package.json`
	const text = yield* fs.readFileString(file).pipe(Effect.mapError(inspectionFailure(file)))
	const manifest = yield* decodePackageManifest(text).pipe(
		Effect.mapError((cause) =>
			DevtoolFailure.make({ detail: `${file} is not a package.json this lint reads`, cause })
		)
	)
	return { leaf, manifest }
})

/** Every config a chain's extends reach, at any depth. */
const reachedFrom = (chain: Chain): ReadonlyArray<string> =>
	Arr.flatMap(chain.extended, (one) =>
		one.kind === "found" ? [one.chain.file, ...reachedFrom(one.chain)] : []
	)

/**
 * Every tsconfig the gate holds in the workspace at `root`, by its file list (paths from the root), its own packages'
 * roots and the package directories, relative to the root, its toolchain's effectFree lists: the root tsconfig.json,
 * and every tsconfig.json and `tsconfig.<name>.json` of the list at any depth, each read once, and every config its
 * chain extends once. What each is comes from the extends graph: one the root tsconfig.json's chain reaches is a base,
 * every other a project, in the innermost package whose root holds it, if any. A base the dev tools ship is held as one
 * wherever it lies, the dev tools' own package's root in the toolchain repository among them.
 */
export const loadedTsconfigs = Effect.fn("loadedTsconfigs")(function* (
	input: Readonly<{
		root: string
		packages: ReadonlyArray<string>
		files: ReadonlyArray<string>
		effectFree: ReadonlyArray<string>
	}>
) {
	const path = yield* Path.Path
	const shown = relativeTo(input.root)
	const packages = Arr.map(input.packages, (leaf): Package => ({
		leaf,
		listed: Arr.contains(input.effectFree, shown(leaf))
	}))
	const hasPrimary = (one: Package): boolean =>
		Arr.contains(input.files, `${shown(one.leaf)}/${PRIMARY}`)
	const baseFile = path.resolve(TSCONFIG_BASE)
	const effectFreeFile = path.resolve(EFFECT_FREE_BASE_FILE)
	const own = Arr.filterMap(input.files, (file) =>
		file !== PRIMARY &&
		isTsconfigName(path.basename(file)) &&
		`${input.root}/${file}` !== baseFile &&
		`${input.root}/${file}` !== effectFreeFile
			? Result.succeed(`${input.root}/${file}`)
			: Result.failVoid
	)
	const base = yield* chainOf(baseFile, [], {})
	const effectFreeBase = yield* chainOf(effectFreeFile, [], base.memo)
	const rootTsconfig = yield* chainOf(`${input.root}/${PRIMARY}`, [], effectFreeBase.memo)
	const read = yield* Effect.reduce(
		own,
		(): Readonly<{ chains: ReadonlyArray<Chain>; memo: Memo }> => ({
			chains: [],
			memo: rootTsconfig.memo
		}),
		(sofar, file) =>
			Effect.map(chainOf(file, [], sofar.memo), (next) => ({
				chains: [...sofar.chains, next.chain],
				memo: next.memo
			}))
	)
	const bases = reachedFrom(rootTsconfig.chain)
	const innermost = Arr.sort(
		packages,
		Order.mapInput(Order.Number, (one: Package) => -one.leaf.length)
	)
	const roleOf = (file: string): Role =>
		Arr.contains(bases, file)
			? { kind: "base" }
			: {
					kind: "project",
					effectFree: Option.filter(
						Arr.findFirst(innermost, (one) => Str.startsWith(`${one.leaf}/`)(file)),
						(one) => one.listed
					)
				}
	const manifests = yield* Effect.forEach(
		Arr.filter(packages, (one) => one.listed),
		(one) => readManifest(one.leaf)
	)
	const tsconfigs: Tsconfigs = {
		root: input.root,
		base: base.chain,
		effectFreeBase: effectFreeBase.chain,
		rootTsconfig: rootTsconfig.chain,
		others: Arr.map(read.chains, (chain): Held => ({ chain, role: roleOf(chain.file) })),
		bare: Arr.filter(packages, (one) => !hasPrimary(one)),
		manifests,
		packages,
		effectFree: input.effectFree,
		files: input.files
	}
	return tsconfigs
})

/** The tsconfigs of a workspace on disk, its file list every file beneath its root (no directory), node_modules aside: the files a
 * typecheck's `-p` reads, as the fixture workspaces and the properties write them. */
export const directoryTsconfigs = Effect.fn("directoryTsconfigs")(function* (
	input: Readonly<{
		root: string
		packages: ReadonlyArray<string>
		effectFree: ReadonlyArray<string>
	}>
) {
	const fs = yield* FileSystem.FileSystem
	const entries = yield* fs
		.readDirectory(input.root, { recursive: true })
		.pipe(Effect.mapError(inspectionFailure(input.root)))
	const files = yield* Effect.filter(
		Arr.filter(entries, (entry) => !Arr.contains(Str.split("/")(entry), "node_modules")),
		(entry) =>
			fs.stat(`${input.root}/${entry}`).pipe(
				Effect.mapBoth({
					onSuccess: (info) => info.type === "File",
					onFailure: inspectionFailure(entry)
				})
			)
	)
	return yield* loadedTsconfigs({ ...input, files })
})

/** The extensions of the TypeScript files a project roots. */
export const TYPESCRIPT_EXTENSIONS: ReadonlyArray<string> = [".ts", ".tsx", ".mts", ".cts"]

const isTypeScript = (file: string): boolean =>
	Arr.some(TYPESCRIPT_EXTENSIONS, (extension) => Str.endsWith(extension)(file))

/** A path as it resolves: its empty and `.` segments dropped (a leading one kept), each `..` taking the one before. */
const resolvedPath = (path: string): string =>
	Arr.join(
		Arr.reduce(Str.split("/")(path), Arr.empty<string>(), (kept, segment, index) =>
			segment === ".."
				? Arr.dropRight(kept, 1)
				: index > 0 && (segment === "" || segment === ".")
					? kept
					: [...kept, segment]
		),
		"/"
	)

/** An entry of a tsconfig at `file` (of its files, include or exclude) as a path from the root, "" for the root itself;
 * none where it resolves outside the root, which names no file of the repository's own. */
const fromRoot =
	(root: string, file: string) =>
	(entry: string): Option.Option<string> => {
		const at = resolvedPath(
			`${Str.slice(0, Str.lastIndexOf("/")(file).pipe(Option.getOrElse(() => 0)))(file)}/${entry}`
		)
		return at === root
			? Option.some("")
			: Str.startsWith(`${root}/`)(at)
				? Option.some(Str.slice(root.length + 1)(at))
				: Option.none()
	}

/** The keys of a tsconfig that say which files its project roots. */
type RootSpec = "files" | "include" | "exclude"

/** A root spec of a tsconfig as TypeScript takes it: its own, else that of the nearest config its chain extends that
 * states it (a later extends over an earlier), each entry a path from the root; none where no config of its chain
 * states it. */
const specOf =
	(root: string, spec: RootSpec) =>
	(chain: Chain): Option.Option<ReadonlyArray<string>> =>
		Option.match(Option.fromUndefinedOr(chain.config[spec]), {
			onSome: (entries) => Option.some(Arr.getSomes(Arr.map(entries, fromRoot(root, chain.file)))),
			onNone: () =>
				Arr.findFirst(Arr.reverse(chain.extended), (one) =>
					one.kind === "found" ? specOf(root, spec)(one.chain) : Option.none()
				)
		})

/** Which files a project's include and exclude reach: TypeScript patterns, each a path from the root. */
type Reach = Readonly<{ include: ReadonlyArray<string>; exclude: ReadonlyArray<string> }>

/** The directories TypeScript's `**` never walks into, beside those whose names begin with a dot. */
const UNWALKED: ReadonlyArray<string> = ["node_modules", "bower_components", "jspm_packages"]

/** A pattern's components, as TypeScript reads one: a last component with no `.`, `*` or `?` names a directory, so
 * every file beneath it. */
const componentsOf = (pattern: string): ReadonlyArray<string> => {
	const components = Arr.filter(
		Str.split("/")(pattern),
		(component) => Str.isNonEmpty(component) && component !== "."
	)
	return Option.exists(Arr.last(components), (last) =>
		Arr.some([".", "*", "?"], (mark) => Str.includes(mark)(last))
	)
		? components
		: [...components, "**", "*"]
}

/** Whether a path segment matches a pattern's component: `*` within it any run of characters, `?` one, and a component
 * that begins with either never a name that begins with a dot. */
const componentMatches = (component: string, segment: string): boolean =>
	!(
		Str.startsWith(".")(segment) &&
		(Str.startsWith("*")(component) || Str.startsWith("?")(component))
	) && segmentMatchesText(component, segment)

/** Whether a directory is walked by TypeScript's `**` include: neither hidden nor UNWALKED. */
const isWalkedDirectory = (directory: string): boolean =>
	!Str.startsWith(".")(directory) && !Arr.contains(UNWALKED, directory)

/**
 * Exact NFA state-set simulation for `components` over `segments`, each run of directories a `**` takes passing
 * `walked`. When `anyPrefix` is true (exclude matching), returns true as soon as any non-empty prefix matches;
 * otherwise requires the whole path to match. Uses a zero-allocation bitmask for patterns up to 30 components and a
 * Uint8Array fallback beyond that, so multiple `**` components beside unwalked directories match identically to the
 * recursive specification in O(|components| * |segments|) time.
 */
const componentsMatch = (
	components: ReadonlyArray<string>,
	segments: ReadonlyArray<string>,
	walked: (directory: string) => boolean,
	anyPrefix: boolean
): boolean => {
	const count = components.length
	if (count <= 30) {
		const accept = 1 << count
		let cur = 1
		for (let c = 0; c < count; c += 1) {
			if ((cur & (1 << c)) !== 0 && components[c] === "**") {
				cur |= 1 << (c + 1)
			}
		}
		for (const seg of segments) {
			let next = 0
			let canWalk: boolean | undefined
			for (let c = 0; c < count; c += 1) {
				if ((cur & (1 << c)) === 0) {
					continue
				}
				const comp = components[c]
				if (comp === "**") {
					canWalk ??= walked(seg)
					if (canWalk) {
						next |= 1 << c
					}
				} else if (comp !== undefined && componentMatches(comp, seg)) {
					next |= 1 << (c + 1)
				}
			}
			if (next === 0) {
				return false
			}
			for (let c = 0; c < count; c += 1) {
				if ((next & (1 << c)) !== 0 && components[c] === "**") {
					next |= 1 << (c + 1)
				}
			}
			cur = next
			if (anyPrefix && (cur & accept) !== 0) {
				return true
			}
		}
		return !anyPrefix && (cur & accept) !== 0
	}
	let cur = new Uint8Array(count + 1)
	let next = new Uint8Array(count + 1)
	cur[0] = 1
	for (let c = 0; c < count; c += 1) {
		if (cur[c] === 1 && components[c] === "**") {
			cur[c + 1] = 1
		}
	}
	for (const seg of segments) {
		next.fill(0)
		let any = false
		let canWalk: boolean | undefined
		for (let c = 0; c < count; c += 1) {
			if (cur[c] !== 1) {
				continue
			}
			const comp = components[c]
			if (comp === "**") {
				canWalk ??= walked(seg)
				if (canWalk) {
					next[c] = 1
					any = true
				}
			} else if (comp !== undefined && componentMatches(comp, seg)) {
				next[c + 1] = 1
				any = true
			}
		}
		if (!any) {
			return false
		}
		for (let c = 0; c < count; c += 1) {
			if (next[c] === 1 && components[c] === "**") {
				next[c + 1] = 1
			}
		}
		const prev = cur
		cur = next
		next = prev
		if (anyPrefix && cur[count] === 1) {
			return true
		}
	}
	return !anyPrefix && cur[count] === 1
}

/** The leading literal directory prefix of a parsed include pattern, empty when the first component holds wildcards. */
const literalPrefixOf = (components: ReadonlyArray<string>): string => {
	let count = 0
	while (count < components.length) {
		const comp = components[count] ?? ""
		if (comp === "**" || Str.includes("*")(comp) || Str.includes("?")(comp)) {
			break
		}
		count += 1
	}
	return count > 0 ? Arr.join(Arr.take(components, count), "/") : ""
}

/** Pre-parsed reach matcher shared by `reaches` and `rootedBy`. */
const matcherOf = (reach: Reach): ((file: string) => boolean) => {
	const includes = Arr.map(reach.include, (pattern) => {
		const components = componentsOf(pattern)
		return { components, literal: literalPrefixOf(components) }
	})
	const excludes = Arr.map(reach.exclude, componentsOf)
	return (file: string): boolean => {
		let segments: ReadonlyArray<string> | undefined
		const included = Arr.some(includes, ({ components, literal }) => {
			if (literal !== "" && file !== literal && !Str.startsWith(`${literal}/`)(file)) {
				return false
			}
			segments ??= Str.split("/")(file)
			return (
				!Option.contains(Arr.last(components), "**") &&
				componentsMatch(components, segments, isWalkedDirectory, false)
			)
		})
		if (!included) {
			return false
		}
		const excludedSegments = segments ?? Str.split("/")(file)
		return !Arr.some(excludes, (components) =>
			componentsMatch(components, excludedSegments, () => true, true)
		)
	}
}

/** Whether a file is one a project's include and exclude reach, as TypeScript matches them: an include pattern matches
 * it whole (one ending in `**` matches nothing), its `**` walking no directory UNWALKED names or whose name begins with
 * a dot; and no exclude pattern matches it or a directory above it. */
export const reaches = (reach: Reach, file: string): boolean => matcherOf(reach)(file)

/** The exclude a tsconfig's project takes, as TypeScript takes it through its chain, each pattern from the root. */
export const excludeOf = (root: string, chain: Chain): ReadonlyArray<string> =>
	Option.getOrElse(specOf(root, "exclude")(chain), () => [])

/** The TypeScript files of the repository's own a project roots: those its files names, and those its include and
 * exclude reach; a chain that states neither files nor include includes its own directory. */
const rootedBy = (tsconfigs: Tsconfigs, chain: Chain): ReadonlyArray<string> => {
	const files = specOf(tsconfigs.root, "files")(chain)
	const include = Option.getOrElse(specOf(tsconfigs.root, "include")(chain), () =>
		Option.isSome(files) ? [] : Option.toArray(fromRoot(tsconfigs.root, chain.file)("."))
	)
	const listed = Option.getOrElse(files, () => [])
	const reach: Reach = { include, exclude: excludeOf(tsconfigs.root, chain) }
	const listedSet = new Set(listed)
	const matches = matcherOf(reach)
	return Arr.filter(
		tsconfigs.files,
		(file) => isTypeScript(file) && (listedSet.has(file) || matches(file))
	)
}

/** The diagnostics a tsconfig's Effect plugin lists, by name. */
const listedIn = (chain: Chain): ReadonlyArray<string> =>
	Arr.flatMap(severitiesIn(chain.config), Record.keys)

/** A tsconfig held to the standard, and whose standard it is: a base the dev tools ship, which sets off only what the
 * toolchain drops, or one of the repository's own, which sets off what the repository's toolchain rejects too. */
type Standard = Readonly<{ chain: Chain; off: ReadonlyArray<string>; shipped: boolean }>

/**
 * Every Effect diagnostic the shared base lists is set the same way in every tsconfig that declares the plugin. The
 * base sets each to error, or off where the toolchain drops it, since a rejection is a repository's own; the repository's
 * tsconfigs set it off exactly when the toolchain drops it or the repository's toolchain rejects it, with its reason,
 * and error otherwise. So a diagnostic is turned off with its reason or not at all, and no tsconfig of the repository,
 * the root's, which restates the plugin with the repository's rejections and its per-file overrides, or any other,
 * can drift from the standard.
 */
/** The default the installed @effect/tsgo's schema gives each verdict option, which a block that states it not takes. */
type VerdictDefaults = Readonly<Record<VerdictOption, boolean>>

/** Whether an override's include entry, from the tsconfig at `file`, names a file of the repository's own: a pattern
 * (`*`, `?`), which holds every file it matches, or a directory, which holds every file beneath it, names none. */
const namesOwnFile = (tsconfigs: Tsconfigs, file: string, entry: string): boolean =>
	Option.exists(fromRoot(tsconfigs.root, file)(entry), (path) =>
		Arr.contains(tsconfigs.files, path)
	)

/** Every per-file override of an Effect plugin block that holds more than files it names one by one: one with no
 * include, which holds every file, and each include entry that is a pattern, a directory or names no file. CONTRIBUTING
 * makes the per-file override the one way a file sets a diagnostic apart, so it names its files. */
const overrideFindings = (
	tsconfigs: Tsconfigs,
	file: string,
	plugin: Plugin
): ReadonlyArray<WorkspaceFinding<TsconfigRule>> => {
	const shown = relativeTo(tsconfigs.root)(file)
	return Arr.flatMap(plugin.overrides ?? [], (override, index) => {
		const include = override.include ?? []
		return Arr.isReadonlyArrayNonEmpty(include)
			? Arr.filterMap(include, (entry): Result.Result<WorkspaceFinding<TsconfigRule>, void> =>
					namesOwnFile(tsconfigs, file, entry)
						? Result.failVoid
						: Result.succeed(
								workspaceFinding({
									file,
									rule: "rejected-diagnostics",
									message: `${shown}'s Effect plugin override ${String(index + 1)} includes ${entry}, which is no path of one file of the repository's own: an override holds the files it names, one by one.`,
									suggestion:
										"Name each file the override holds by its path from this tsconfig's directory, and delete an entry whose file is gone."
								})
							)
				)
			: [
					workspaceFinding({
						file,
						rule: "rejected-diagnostics",
						message: `${shown}'s Effect plugin override ${String(index + 1)} includes no file, so it holds every file.`,
						suggestion:
							"Name each file the override holds in its include, by its path from this tsconfig's directory."
					})
				]
	})
}

const standardFindings = (
	tsconfigs: Tsconfigs,
	rejected: ReadonlyArray<string>,
	defaults: VerdictDefaults
): ReadonlyArray<WorkspaceFinding<TsconfigRule>> => {
	const shown = relativeTo(tsconfigs.root)
	const listed = listedIn(tsconfigs.base)
	const dropped = Record.keys(DROPPED_DIAGNOSTICS)
	const own = Arr.union(dropped, rejected)
	const held: ReadonlyArray<Standard> = [
		{ chain: tsconfigs.base, off: dropped, shipped: true },
		{ chain: tsconfigs.effectFreeBase, off: dropped, shipped: true },
		...Arr.map(
			[tsconfigs.rootTsconfig, ...Arr.map(tsconfigs.others, (one) => one.chain)],
			(chain): Standard => ({ chain, off: own, shipped: false })
		)
	]
	const verdictOf = (plugin: Plugin, option: VerdictOption): boolean =>
		plugin[option] ?? defaults[option]
	const standardVerdict = (option: VerdictOption): boolean =>
		Option.match(Arr.head(effectBlocksIn(tsconfigs.base.config)), {
			onNone: () => defaults[option],
			onSome: (plugin) => verdictOf(plugin, option)
		})
	return Arr.flatMap(held, (standard) => {
		const expected = (diagnostic: string): string =>
			Arr.contains(standard.off, diagnostic) ? "off" : "error"
		const { file, config } = standard.chain
		return Arr.flatMap(effectBlocksIn(config), (plugin) => {
			const severities = plugin.diagnosticSeverity ?? {}
			return [
				...Arr.filterMap(
					VERDICT_OPTIONS,
					(option): Result.Result<WorkspaceFinding<TsconfigRule>, void> =>
						verdictOf(plugin, option) === standardVerdict(option)
							? Result.failVoid
							: Result.succeed({
									file,
									line: 1,
									column: 1,
									rule: "rejected-diagnostics",
									message: `${shown(file)} sets the Effect plugin's ${option} to ${String(verdictOf(plugin, option))}, which the standard sets to ${String(standardVerdict(option))}: it decides whether the plugin's diagnostics reach the typecheck's verdict.`,
									suggestion: `Set ${option} to ${String(standardVerdict(option))}: a diagnostic is turned off by its own severity, with its reason, never by the verdict as a whole.`
								})
				),
				...overrideFindings(tsconfigs, file, plugin),
				...Arr.filterMap(
					Arr.dedupe([...listed, ...standard.off]),
					(diagnostic): Result.Result<WorkspaceFinding<TsconfigRule>, void> => {
						const set = Record.get(severities, diagnostic)
						if (Option.contains(set, expected(diagnostic))) {
							return Result.failVoid
						}
						return Result.succeed({
							file,
							line: 1,
							column: 1,
							rule: "rejected-diagnostics",
							message: `${shown(file)} ${Option.match(set, {
								onNone: () => "does not list",
								onSome: (severity) => `sets ${severity} for`
							})} the Effect diagnostic ${diagnostic}, which the standard sets to ${expected(diagnostic)}.`,
							suggestion: Arr.contains(dropped, diagnostic)
								? "The toolchain drops it for every repository: set it to off."
								: Arr.contains(standard.off, diagnostic)
									? "The repository's toolchain rejects it: set it to off."
									: standard.shipped
										? "Set it to error: a base the dev tools ship sets off only what the toolchain drops for every repository, and a repository rejects a diagnostic in its own root tsconfig.json, with its reason in toolchain.config.ts's rejected.diagnostics."
										: "Set it to error, or reject it in toolchain.config.ts's rejected.diagnostics with its reason, which needs the owner."
						})
					}
				),
				...Arr.map(
					Arr.difference(Record.keys(severities), listed),
					(diagnostic): WorkspaceFinding<TsconfigRule> => ({
						file,
						line: 1,
						column: 1,
						rule: "rejected-diagnostics",
						message: `${shown(file)} lists the Effect diagnostic ${diagnostic}, which the shared base does not.`,
						suggestion: "List every diagnostic in the shared base, and only those."
					})
				)
			]
		})
	})
}

/** The oxlint plugin namespace every preset rule sits in, as `effecttsgo/<kebab-case diagnostic>`. */
const ROSTER_NAMESPACE = "effecttsgo/"

/** One oxlint preset of @effect/tsgo: its rules by name. */
const RosterPreset = Schema.fromJsonString(
	Schema.Struct({ rules: Schema.Record(Schema.String, Schema.Unknown) })
)

const decodeRosterPreset = Schema.decodeUnknownEffect(RosterPreset)

/** What the gate reads of a plugin option in @effect/tsgo's tsconfig schema: its default. */
const OptionDefault = Schema.Struct({ default: Schema.Boolean })

/** What the gate reads of @effect/tsgo's tsconfig schema: every diagnostic its plugin's diagnosticSeverity takes, by the
 * name a tsconfig spells it with, and the default of each verdict option. */
const TsgoSchema = Schema.fromJsonString(
	Schema.Struct({
		definitions: Schema.Struct({
			effectLanguageServicePluginDiagnosticSeverityDefinition: Schema.Struct({
				properties: Schema.Record(Schema.String, Schema.Unknown)
			}),
			effectLanguageServicePluginOptionsDefinition: Schema.Struct({
				properties: Schema.Struct({
					diagnostics: OptionDefault,
					ignoreEffectErrorsInTscExitCode: OptionDefault,
					ignoreEffectWarningsInTscExitCode: OptionDefault,
					ignoreEffectSuggestionsInTscExitCode: OptionDefault,
					includeSuggestionsInTsc: OptionDefault
				} satisfies Readonly<Record<VerdictOption, typeof OptionDefault>>)
			})
		})
	})
)

const decodeTsgoSchema = Schema.decodeUnknownEffect(TsgoSchema)

const isUpper = (character: string): boolean => character !== Str.toLowerCase(character)

const isLower = (character: string): boolean => character !== Str.toUpperCase(character)

/** A diagnostic's name as @effect/tsgo's oxlint presets spell it: kebab case, a run of capitals one word
 * (cryptoRandomUUIDInEffect is crypto-random-uuid-in-effect). */
const kebabOf = (name: string): string => {
	const characters = Str.split("")(name)
	return Arr.join(
		Arr.map(characters, (character, index) =>
			index > 0 &&
			isUpper(character) &&
			(!Option.exists(Arr.get(characters, index - 1), isUpper) ||
				Option.exists(Arr.get(characters, index + 1), isLower))
				? `-${Str.toLowerCase(character)}`
				: Str.toLowerCase(character)
		),
		""
	)
}

/** A diagnostic's name with case and hyphens set aside: never what the gate compares, only how it names the shipped
 * diagnostic a respelling of one means. */
const foldedOf = (name: string): string => Str.replaceAll("-", "")(Str.toLowerCase(name))

/**
 * Every diagnostic of the installed @effect/tsgo, the one the dev tools resolve, by the exact name a tsconfig spells it
 * with: every rule its oxlint presets name, spelled as its tsconfig schema spells that diagnostic. A preset directory
 * that cannot be found or read, that holds no preset, whose presets this gate cannot read, that names a rule outside
 * the namespace or that names no rule, and a schema that spells no diagnostic as a rule names it, fail the run: an
 * unknown roster is never a pass. Beside it, the default the schema gives each verdict option, which no verdict option
 * it gives none is read without.
 */
const installedLanguageService = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const manifestUrl = yield* Effect.try({
		try: () => new URL(import.meta.resolve("@effect/tsgo/package.json")),
		catch: inspectionFailure("@effect/tsgo")
	})
	const manifest = yield* path
		.fromFileUrl(manifestUrl)
		.pipe(Effect.mapError(inspectionFailure(manifestUrl.href)))
	const directory = path.join(path.dirname(manifest), "oxlint-presets")
	const entries = yield* fs
		.readDirectory(directory)
		.pipe(Effect.mapError(inspectionFailure(directory)))
	const presets = Arr.filter(entries, Str.endsWith(".json"))
	if (!Arr.isReadonlyArrayNonEmpty(presets)) {
		return yield* DevtoolFailure.make({
			detail: `${directory} holds no @effect/tsgo oxlint preset`
		})
	}
	const rulesByPreset = yield* Effect.forEach(presets, (preset) =>
		Effect.gen(function* () {
			const file = path.join(directory, preset)
			const text = yield* fs.readFileString(file).pipe(Effect.mapError(inspectionFailure(file)))
			const decoded = yield* decodeRosterPreset(text).pipe(
				Effect.mapError((cause) =>
					DevtoolFailure.make({
						detail: `${file} is not an oxlint preset this gate reads`,
						cause
					})
				)
			)
			return Record.keys(decoded.rules)
		})
	)
	const rules = Arr.dedupe(Arr.flatten(rulesByPreset))
	const foreign = Arr.filter(rules, (rule) => !Str.startsWith(ROSTER_NAMESPACE)(rule))
	if (Arr.isReadonlyArrayNonEmpty(foreign)) {
		return yield* DevtoolFailure.make({
			detail: `${directory} names rules outside ${ROSTER_NAMESPACE}: ${Arr.join(foreign, ", ")}`
		})
	}
	if (!Arr.isReadonlyArrayNonEmpty(rules)) {
		return yield* DevtoolFailure.make({ detail: `${directory} names no @effect/tsgo rule` })
	}
	const schemaFile = path.join(path.dirname(manifest), "schema.json")
	const schemaText = yield* fs
		.readFileString(schemaFile)
		.pipe(Effect.mapError(inspectionFailure(schemaFile)))
	const schema = yield* decodeTsgoSchema(schemaText).pipe(
		Effect.mapError((cause) =>
			DevtoolFailure.make({
				detail: `${schemaFile} is not a tsconfig schema this gate reads`,
				cause
			})
		)
	)
	const spelled = Record.keys(
		schema.definitions.effectLanguageServicePluginDiagnosticSeverityDefinition.properties
	)
	const defaults: VerdictDefaults = Record.map(
		schema.definitions.effectLanguageServicePluginOptionsDefinition.properties,
		(option) => option.default
	)
	const roster = yield* Effect.forEach(rules, (rule) =>
		Effect.fromOption(
			Arr.findFirst(spelled, (name) => kebabOf(name) === Str.slice(ROSTER_NAMESPACE.length)(rule))
		).pipe(
			Effect.mapError(() =>
				DevtoolFailure.make({
					detail: `${schemaFile} spells no diagnostic as the preset rule ${rule} names it, so the gate cannot tell how a tsconfig spells it`
				})
			)
		)
	)
	return { roster, defaults }
})

/**
 * The shared base lists exactly the diagnostics the installed @effect/tsgo ships, each by its exact name: a diagnostic
 * a new release adds is listed, at error or dropped for every repository with its reason, and one it drops goes. The
 * language service reads a diagnostic by its exact name, so a respelling (kebab case, another case) sets nothing, and is
 * refused as a diagnostic the release does not ship, its suggestion the name it means.
 */
export const rosterFindings = (
	input: Readonly<{
		root: string
		base: string
		listed: ReadonlyArray<string>
		roster: ReadonlyArray<string>
	}>
): ReadonlyArray<WorkspaceFinding<TsconfigRule>> => {
	const shown = relativeTo(input.root)(input.base)
	const at = (message: string, suggestion: string): WorkspaceFinding<TsconfigRule> => ({
		file: input.base,
		line: 1,
		column: 1,
		rule: "diagnostic-roster",
		message,
		suggestion
	})
	return [
		...Arr.filterMap(input.roster, (diagnostic) =>
			Arr.contains(input.listed, diagnostic)
				? Result.failVoid
				: Result.succeed(
						at(
							`${shown} does not list the Effect diagnostic ${diagnostic}, which the installed @effect/tsgo ships.`,
							"List it in the shared base at error, or, if the toolchain drops it for every repository, at off with its reason in DROPPED_DIAGNOSTICS (workspace/tsconfigs.ts); a repository rejects it in its own root tsconfig.json, never in the shared base."
						)
					)
		),
		...Arr.filterMap(input.listed, (diagnostic) =>
			Arr.contains(input.roster, diagnostic)
				? Result.failVoid
				: Result.succeed(
						at(
							`${shown} lists the Effect diagnostic ${diagnostic}, which the installed @effect/tsgo does not ship.`,
							Option.match(
								Arr.findFirst(
									input.roster,
									(shipped) => foldedOf(shipped) === foldedOf(diagnostic)
								),
								{
									onNone: () =>
										"Remove it from the shared base and every tsconfig that restates the plugin.",
									onSome: (shipped) =>
										`Spell it ${shipped}, as @effect/tsgo does: the language service reads a diagnostic by its exact name, so any other spelling sets nothing.`
								}
							)
						)
					)
		)
	]
}

/** Effect itself, or a package of its `@effect` scope. */
const isEffectPackage = (name: string): boolean =>
	name === "effect" || Str.startsWith("@effect/")(name)

/** The packages one dependency field names. */
const namedIn = (field: Readonly<Record<string, string>> | undefined): ReadonlyArray<string> =>
	field === undefined ? [] : Record.keys(field)

/**
 * The Effect packages an Effect-free package's manifest names where its code would load them at run time: in its
 * dependencies or optional dependencies, or in its dev dependencies without the peer they serve in its own workspace.
 * A peer is the one place Effect may stand: an Effect-free package that names Effect's types (`import type`) declares
 * the peer its declarations need, and the linters hold every Effect import of its sources to `import type`.
 */
const loadedEffectOf = (manifest: typeof PackageManifest.Type): ReadonlyArray<string> => {
	const peers = namedIn(manifest.peerDependencies)
	return Arr.filter(
		Arr.dedupe([
			...namedIn(manifest.dependencies),
			...namedIn(manifest.optionalDependencies),
			...Arr.filter(namedIn(manifest.devDependencies), (name) => !Arr.contains(peers, name))
		]),
		isEffectPackage
	)
}

/** Where a tsconfig's plugins come from: the config that declares them, nearest first along its extends chain (its own
 * declaration, else its extends from last to first, as TypeScript lets a later one override an earlier), and the
 * plugins' names; none when no config of the chain declares any. */
type PluginBlock = Option.Option<Readonly<{ file: string; names: ReadonlyArray<string> }>>

/** A tsconfig whose chain the gate cannot follow, and why. */
type Unread = Readonly<{ file: string; message: string }>

/** The chains a tsconfig extends, last first, or the first of its extends that names no tsconfig or comes back to one
 * the chain passed through. */
const extendedChainsOf = (chain: Chain): Result.Result<ReadonlyArray<Chain>, Unread> =>
	Result.all(
		Arr.map(Arr.reverse(chain.extended), (one): Result.Result<Chain, Unread> => {
			switch (one.kind) {
				case "found":
					return Result.succeed(one.chain)
				case "missing":
					return Result.fail({
						file: chain.file,
						message: `${chain.file} extends ${one.specifier}, which names no tsconfig the gate finds.`
					})
				case "cycle":
					return Result.fail({
						file: chain.file,
						message: `${chain.file} extends ${one.file}, which extends it in turn, so its chain never ends.`
					})
			}
		})
	)

/** A tsconfig's plugin block, resolved through its extends chain; an extends that names no file, or a chain that comes
 * back to a config it holds, is reported where it is written. */
const pluginBlockOf = (chain: Chain): Result.Result<PluginBlock, Unread> => {
	const plugins = chain.config.compilerOptions?.plugins
	if (plugins !== undefined) {
		return Result.succeed(
			Option.some({ file: chain.file, names: Arr.map(plugins, (plugin) => plugin.name) })
		)
	}
	const none: Result.Result<PluginBlock, Unread> = Result.succeed(Option.none())
	return Result.flatMap(extendedChainsOf(chain), (extended) =>
		Arr.reduce(extended, none, (found, next) =>
			Result.isSuccess(found) && Option.isNone(found.success) ? pluginBlockOf(next) : found
		)
	)
}

/** Whether a plugin block holds the Effect plugin. */
const carriesEffect = (found: PluginBlock): boolean =>
	Option.exists(found, ({ names }) => Arr.contains(names, EFFECT_PLUGIN))

/** A finding the workspace gate reports at the top of a file. */
const workspaceFinding = (
	input: Readonly<{ file: string; rule: TsconfigRule; message: string; suggestion: string }>
): WorkspaceFinding<TsconfigRule> => ({ ...input, line: 1, column: 1 })

/** A chain the gate cannot follow, where it is written. */
const unreadFinding = (unread: Unread): WorkspaceFinding<TsconfigRule> =>
	workspaceFinding({
		file: unread.file,
		rule: "effect-plugin-block",
		message: unread.message,
		suggestion: "Extend a tsconfig that exists: a path relative to this one, or a package's file."
	})

/** The root tsconfig declares the Effect plugin exactly once: it is the one plugin block every package inherits. */
const rootBlockFindings = (tsconfigs: Tsconfigs): ReadonlyArray<WorkspaceFinding<TsconfigRule>> => {
	const declared = severitiesIn(tsconfigs.rootTsconfig.config).length
	if (declared === 1) {
		return []
	}
	return [
		workspaceFinding({
			file: tsconfigs.rootTsconfig.file,
			rule: "effect-plugin-block",
			message: `The root tsconfig.json declares the Effect plugin ${String(declared)} times; it declares it exactly once, for every package to inherit.`,
			suggestion:
				"Declare the plugin once in the root tsconfig.json, its per-file overrides as root-relative includes."
		})
	]
}

/** The base the dev tools ship for an Effect-free package carries no Effect plugin, so a package that extends it
 * carries none either. */
const effectFreeBaseFindings = (
	tsconfigs: Tsconfigs
): ReadonlyArray<WorkspaceFinding<TsconfigRule>> => {
	const { file } = tsconfigs.effectFreeBase
	return Result.match(pluginBlockOf(tsconfigs.effectFreeBase), {
		onFailure: (unread) => [unreadFinding(unread)],
		onSuccess: (found) =>
			carriesEffect(found)
				? [
						workspaceFinding({
							file,
							rule: "effect-free-packages",
							message: `${relativeTo(tsconfigs.root)(file)}, the base an Effect-free package extends, carries the Effect plugin.`,
							suggestion:
								"Give it an empty plugin list, so nothing it extends gives it the Effect plugin."
						})
					]
				: []
	})
}

/** Every directory the toolchain's effectFree lists is a workspace package. */
const listedFindings = (tsconfigs: Tsconfigs): ReadonlyArray<WorkspaceFinding<TsconfigRule>> => {
	const shown = Arr.map(tsconfigs.packages, (one) => relativeTo(tsconfigs.root)(one.leaf))
	return Arr.filterMap(tsconfigs.effectFree, (directory) =>
		Arr.contains(shown, directory)
			? Result.failVoid
			: Result.succeed(
					workspaceFinding({
						file: `${tsconfigs.root}/package.json`,
						rule: "effect-free-packages",
						message: `toolchain.config.ts's effectFree lists ${directory}, which is no workspace package.`,
						suggestion:
							"List workspace package directories, relative to the root and without a trailing /."
					})
				)
	)
}

/** A project's tsconfig against the block it resolves to: one in a package the toolchain's effectFree lists carries no
 * Effect plugin, and any other's is the root tsconfig.json's, which holds the Effect plugin. */
const projectBlockFindings = (
	tsconfigs: Tsconfigs,
	chain: Chain,
	effectFree: Option.Option<Package>,
	found: PluginBlock
): ReadonlyArray<WorkspaceFinding<TsconfigRule>> => {
	const shown = relativeTo(tsconfigs.root)
	return Option.match(effectFree, {
		onSome: (one) =>
			carriesEffect(found)
				? [
						workspaceFinding({
							file: chain.file,
							rule: "effect-free-packages",
							message: `${shown(one.leaf)} is Effect-free, but ${shown(chain.file)} carries the Effect plugin, from ${Option.match(found, { onNone: () => "nowhere", onSome: ({ file }) => shown(file) })}.`,
							suggestion: `Extend a tsconfig that sets no Effect plugin, such as ${EFFECT_FREE_BASE} or a base of the repository's own, or take it off toolchain.config.ts's effectFree if it uses Effect.`
						})
					]
				: [],
		onNone: () =>
			Option.exists(found, ({ file }) => file === tsconfigs.rootTsconfig.file)
				? []
				: [
						workspaceFinding({
							file: chain.file,
							rule: "effect-free-packages",
							message: `${shown(chain.file)} does not take its plugins from the root tsconfig.json, so it does not carry the Effect plugin block.`,
							suggestion:
								"Extend the root tsconfig.json, or list its package in toolchain.config.ts's effectFree if it uses no Effect."
						})
					]
	})
}

/**
 * One tsconfig of the repository's own against the one plugin block: it declares no plugin of its own, every extends
 * of its chain names a tsconfig, and a project's resolves to the block its package's listing gives it. A base the root
 * tsconfig.json's chain reaches is replaced by the root's block, so it is held to the first two alone.
 */
const heldFindings = (
	tsconfigs: Tsconfigs,
	held: Held
): ReadonlyArray<WorkspaceFinding<TsconfigRule>> => {
	const { chain, role } = held
	const declared =
		chain.config.compilerOptions?.plugins === undefined
			? []
			: [
					workspaceFinding({
						file: chain.file,
						rule: "effect-plugin-block",
						message: `${relativeTo(tsconfigs.root)(chain.file)} declares compiler plugins; the root tsconfig.json holds the one Effect plugin block.`,
						suggestion:
							role.kind === "project" && Option.isSome(role.effectFree)
								? "Drop the plugins: an Effect-free package carries none."
								: "Drop the plugins and move any per-file override into the root tsconfig.json, its include relative to the root."
					})
				]
	const block = Result.match(pluginBlockOf(chain), {
		onFailure: (unread) => [unreadFinding(unread)],
		onSuccess: (found) => {
			switch (role.kind) {
				case "base":
					return []
				case "project":
					return projectBlockFindings(tsconfigs, chain, role.effectFree, found)
			}
		}
	})
	return [...declared, ...block]
}

/** A project that roots no file of the repository's own, whose typecheck checks nothing and passes: the root
 * tsconfig.json, or any tsconfig no base role makes the root's. */
const projectRootFindings = (tsconfigs: Tsconfigs): ReadonlyArray<WorkspaceFinding<TsconfigRule>> =>
	Arr.filterMap(
		[
			tsconfigs.rootTsconfig,
			...Arr.filterMap(tsconfigs.others, (held) =>
				held.role.kind === "project" ? Result.succeed(held.chain) : Result.failVoid
			)
		],
		(chain): Result.Result<WorkspaceFinding<TsconfigRule>, void> =>
			Arr.isReadonlyArrayNonEmpty(rootedBy(tsconfigs, chain))
				? Result.failVoid
				: Result.succeed(
						workspaceFinding({
							file: chain.file,
							rule: "project-roots",
							message: `${relativeTo(tsconfigs.root)(chain.file)} roots no TypeScript file of the repository's own, so a typecheck of it checks nothing and passes${Arr.isReadonlyArrayNonEmpty(chain.config.references ?? []) ? "; its references are checked by build mode alone, which toolchain-typecheck refuses" : ""}.`,
							suggestion:
								"Name the files it checks in its include or files, or delete it: toolchain-typecheck checks each project its -p names from scratch, one by one."
						})
					)
	)

/** An own package with no tsconfig.json, which nothing type-checks. */
const bareFinding = (tsconfigs: Tsconfigs, one: Package): WorkspaceFinding<TsconfigRule> =>
	workspaceFinding({
		file: `${one.leaf}/package.json`,
		rule: "effect-plugin-block",
		message: `${relativeTo(tsconfigs.root)(one.leaf)} has no tsconfig.json, so nothing type-checks it.`,
		suggestion: one.listed
			? `Give it a tsconfig.json that extends one with no Effect plugin, such as ${EFFECT_FREE_BASE}.`
			: "Give it a tsconfig.json that extends the root tsconfig.json."
	})

/** A listed package's package.json names Effect only as a peer (with the dev copy that serves it in the repository's
 * workspace), the one form a package that is Effect-free at run time and names Effect's types needs. */
const manifestFindings = (
	tsconfigs: Tsconfigs,
	read: Tsconfigs["manifests"][number]
): ReadonlyArray<WorkspaceFinding<TsconfigRule>> => {
	const loaded = loadedEffectOf(read.manifest)
	return Arr.isReadonlyArrayNonEmpty(loaded)
		? [
				workspaceFinding({
					file: `${read.leaf}/package.json`,
					rule: "effect-free-packages",
					message: `${relativeTo(tsconfigs.root)(read.leaf)} is Effect-free, but its package.json names ${Arr.join(loaded, ", ")} where its code would load it at run time.`,
					suggestion:
						"Drop the dependency, or state it as a peer (with the dev copy that serves it) if the package names its types alone, or take the package off toolchain.config.ts's effectFree."
				})
			]
		: []
}

/** Every finding of the one plugin block and the Effect-free list over a workspace's tsconfigs, each once: a broken
 * extends is reported where it is written, however many held tsconfigs extend through it. */
const workspaceFindings = (tsconfigs: Tsconfigs): ReadonlyArray<WorkspaceFinding<TsconfigRule>> =>
	Arr.dedupeWith(
		[
			...rootBlockFindings(tsconfigs),
			...effectFreeBaseFindings(tsconfigs),
			...listedFindings(tsconfigs),
			...Arr.flatMap(tsconfigs.others, (held) => heldFindings(tsconfigs, held)),
			...Arr.map(tsconfigs.bare, (one) => bareFinding(tsconfigs, one)),
			...Arr.flatMap(tsconfigs.manifests, (read) => manifestFindings(tsconfigs, read))
		],
		(one, other) =>
			one.file === other.file && one.rule === other.rule && one.message === other.message
	)

/** Every finding of the tsconfig gate over a workspace's tsconfigs: every tsconfig held to the standard and the
 * repository's rejected diagnostics, the shared base to the roster, the repository's own tsconfigs to the one plugin
 * block and its Effect-free list, and every project to rooting a file. */
export const tsconfigFindings = (tsconfigs: Tsconfigs, rejected: ReadonlyArray<string>) =>
	Effect.map(installedLanguageService, ({ roster, defaults }) => [
		...standardFindings(tsconfigs, rejected, defaults),
		...rosterFindings({
			root: tsconfigs.root,
			base: tsconfigs.base.file,
			listed: listedIn(tsconfigs.base),
			roster
		}),
		...workspaceFindings(tsconfigs),
		...projectRootFindings(tsconfigs)
	])

/** The workspaces that prove the workspace gate: in each `violating-*` one the root and every package draw a finding,
 * and in each `clean-*` one nothing does. */
const WORKSPACE_FIXTURES = `${import.meta.dirname}/fixtures`

/** A fixture workspace's root package.json: the Effect-free list, as the repository's names it. */
const FixtureManifest = Schema.fromJsonString(
	Schema.Struct({
		toolchain: Schema.Struct({ effectFree: EffectFree })
	})
)

const decodeFixtureManifest = Schema.decodeUnknownEffect(FixtureManifest)

/** How one fixture workspace disagrees with the gate: the directories that should draw a finding and drew none, and
 * those that drew one and should not. */
type WorkspaceMismatch = Readonly<{
	workspace: string
	missing: ReadonlyArray<string>
	unexpected: ReadonlyArray<string>
}>

/** One fixture workspace's tsconfigs, read as the gate reads the repository's: its packages are the directories under
 * its `packages/` that hold a package.json. */
const fixtureTsconfigsOf = (root: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const manifestFile = `${root}/package.json`
		const text = yield* fs
			.readFileString(manifestFile)
			.pipe(Effect.mapError(inspectionFailure(manifestFile)))
		const manifest = yield* decodeFixtureManifest(text).pipe(
			Effect.mapError((cause) =>
				DevtoolFailure.make({ detail: `${manifestFile} needs a toolchain.effectFree list`, cause })
			)
		)
		const directory = `${root}/packages`
		const holdsPackages = yield* fs
			.exists(directory)
			.pipe(Effect.mapError(inspectionFailure(directory)))
		const names = holdsPackages
			? yield* fs.readDirectory(directory).pipe(Effect.mapError(inspectionFailure(directory)))
			: []
		const packages = yield* Effect.filter(
			Arr.map(Arr.sort(names, Str.Order), (name) => `${directory}/${name}`),
			(leaf) => fs.exists(`${leaf}/package.json`).pipe(Effect.mapError(inspectionFailure(leaf)))
		)
		return yield* directoryTsconfigs({ root, packages, effectFree: manifest.toolchain.effectFree })
	})

/** Every fixture workspace against the gate, directory for directory. No fixture workspace of either kind is a
 * mismatch too: the gate is never proven by nothing. */
export const workspaceFixtureMismatches = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const names = yield* fs
		.readDirectory(WORKSPACE_FIXTURES)
		.pipe(Effect.mapError(inspectionFailure(WORKSPACE_FIXTURES)))
	const sorted = Arr.sort(names, Str.Order)
	const violating = Arr.filter(sorted, Str.startsWith("violating-"))
	const clean = Arr.filter(sorted, Str.startsWith("clean-"))
	if (!Arr.isReadonlyArrayNonEmpty(violating) || !Arr.isReadonlyArrayNonEmpty(clean)) {
		return yield* DevtoolFailure.make({
			detail: `${WORKSPACE_FIXTURES} needs a violating-* and a clean-* workspace`
		})
	}
	const mismatches = yield* Effect.forEach([...violating, ...clean], (name) =>
		Effect.gen(function* () {
			const tsconfigs = yield* fixtureTsconfigsOf(`${WORKSPACE_FIXTURES}/${name}`)
			const findings = workspaceFindings(tsconfigs)
			const reported = Arr.dedupe(Arr.map(findings, (finding) => path.dirname(finding.file)))
			const expected = Str.startsWith("violating-")(name)
				? [tsconfigs.root, ...Arr.map(tsconfigs.packages, (one) => one.leaf)]
				: []
			const missing = Arr.difference(expected, reported)
			const unexpected = Arr.difference(reported, expected)
			return Arr.isReadonlyArrayNonEmpty(missing) || Arr.isReadonlyArrayNonEmpty(unexpected)
				? Option.some({ workspace: tsconfigs.root, missing, unexpected })
				: Option.none<WorkspaceMismatch>()
		})
	)
	return { workspaces: violating.length + clean.length, mismatches: Arr.getSomes(mismatches) }
})
