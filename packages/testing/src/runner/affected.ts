import { layerDigest } from "@effect/platform-node/NodeCrypto"
import { regex } from "arkregex"
import {
	Array as Arr,
	Brand,
	Console,
	Context,
	Effect,
	Exit,
	FileSystem,
	Inspectable,
	Layer,
	Option,
	type Path,
	Result,
	Schema,
	type Scope,
	Stream,
	String as Str
} from "effect"
import { Digest } from "effect/crypto"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { killApplied } from "#mutants.ts"
import type { Judged } from "#mutate/kills.ts"
import { type Kill, leastOf, type Property, PropertyId, withKills } from "#property.ts"
import { toolchainTestCache } from "#runner/cache-home.ts"
import {
	type Edit,
	editOf,
	discoveryCacheAt,
	recordOf,
	repositoryKeyOf,
	verdictFileOf,
	SeedPolicy,
	type TextLoadKey,
	textLoadCacheAt,
	type VerdictCache,
	VerdictCacheUnusable,
	type VerdictKey,
	verdictCacheAt
} from "#runner/cache.ts"
import { claimed, holderOf } from "#runner/claims.ts"
import {
	type Closure,
	closuresOf,
	contentHashOf,
	jointClosureOf,
	ModuleSyntax,
	moduleSyntax,
	type RepoPath,
	repoPathOf,
	type Files,
	workingTree
} from "#runner/closure.ts"
import type { RunnerConfig } from "#runner/config.ts"
import { counted } from "#runner/counted.ts"
import { type KeyGrounds, keyGroundsOf, postgresSeen } from "#runner/grounds.ts"
import { CONFIG_FILE } from "#runner/include.ts"
import { runnerLimits } from "#runner/limits.ts"
import { type Discovered, type Named, runnersAt } from "#runner/load.ts"
import {
	type DiscoveryTraces,
	discoveredBy,
	type LoadKeying,
	type NamingKeying
} from "#runner/loads.ts"
import { observationText, type ReadBy } from "#runner/observe.ts"
import type { Observed } from "#runner/pool.ts"
import {
	answersForItsKey,
	type Conduct,
	type Due,
	namePackage,
	type RunOutcome,
	WORKER_ENTRY
} from "#runner/run.ts"
import { Seed } from "#runner/seed.ts"
import { traceLookupOf, traceStands, tracesRemoved, tracesWritten } from "#runner/traces.ts"

/**
 * The verdict cache's side of `toolchain-test run` (runKeyingAt) and of the commands that judge kills and mutants
 * (verdictsAt), and `toolchain-test verified <ref>`: every property of a package weighed, its key read. A property whose
 * key holds a pass is a known answer and never runs again while its key stands; every other runs, and its pass is kept
 * only when no worker that ran it observed past its key (runner/observe.ts); a failure removes the pass its key held.
 * No kill is judged here, as no run judges one: whether a property's kills still turn it red is the kill census's
 * (`toolchain-test kills`), whose verdicts are records of the same cache under edits (EDIT_SEEDS).
 *
 * A property's key (cache.ts VerdictKey) is its identity; the joint closure (closure.ts) of its module, the package's
 * test.config.ts, its pg.config.ts where it has one, and the runner's own entry modules (the CLI and the worker), each
 * hashed under the config's conditions and this Node's version; the run's grounds (grounds.ts KeyGrounds: the
 * toolchain's digest and its workers' environment's); and its seeds, a search's rotating stream seeded by the rest of
 * its key unless TEST_SEED names a seed (Seeding). What a property reads at run time that nothing imports (a fixture, a
 * prelude, a catalog, a child's reads, and the PostgreSQL that serves it, its installation and its cluster's
 * configuration) lies in no key but in its pass's trace (runner/traces.ts), which every reader of a pass weighs with its
 * record (standsAt): a pass whose trace no longer reads alike answers for nothing. The runner that runs
 * must be the repository's own or installed in it (runnerRootsIn): another checkout's runner keys nothing. A verdict
 * under an edit joins the closure of the edited file (editKeyOf), and an edit that loads a module its file does not
 * keys nothing (cache.ts editOf). Verdicts live in `${XDG_CACHE_HOME:-~/.cache}/toolchain-test/<repository
 * key>/verdicts`, the repository's key (cache.ts), so every clone and workspace of a repository shares them.
 */

/**
 * The seed policy of a search's verdict: at full reach, its floor and steered phases seeded by the property's identity,
 * its rotating stream by `seed`, which a run derives from the rest of the key (derivedSeedOf) unless TEST_SEED names
 * one, so a search is a function of its key: a pass answers for exactly the cases a run at that key draws.
 */
const runSeedsOf = (seed: Seed): SeedPolicy =>
	SeedPolicy(
		`full reach: floor and steered phases seeded by the property's identity, the rotating stream by ${seed}`
	)

/** How a run seeds its searches' rotating streams: by TEST_SEED's seed, the same for every property, or each by its key. */
export type Seeding = Readonly<{ kind: "given"; seed: Seed }> | Readonly<{ kind: "derived" }>

/**
 * A search's key but its seeds and its edit (a search's is none): its property, joint closure, toolchain and
 * environment, what a run derives the property's seed from (derivedSeedOf).
 */
type KeyCore = Omit<VerdictKey, "seeds" | "edit">

/**
 * The seed a key's rest derives: the first 32 bits of the SHA-256 of its record with its seeds unnamed, so a property
 * whose closure, toolchain or environment moved draws a new rotating stream, and one whose key stands draws the same.
 * What lies only in a pass's trace (a fixture, the PostgreSQL that serves it) moves no seed: a pass whose trace no
 * longer reads alike runs again at the same stream.
 */
const derivedSeedOf = (core: KeyCore) =>
	Effect.gen(function* () {
		const digest = yield* Digest.Digest
		const record = yield* recordOf({ ...core, seeds: SeedPolicy("derived"), edit: Option.none() })
		const hex = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(record))
		return Seed.make(Number.parseInt(Str.slice(0, 8)(hex), 16))
	})

/**
 * The seed policy of a cached verdict under an edit: the property's witnesses (kept tokens, floor and steered phase,
 * fixed by its identity) with one file edited, as the kill census runs them under a kill and the mutator under an
 * operator mutant. Witnesses that went red under an edit are a known answer for as long as the property's closure and
 * the edit (its file's text, and the text it makes) stand, whichever of a kill or a mutant made it.
 */
const EDIT_SEEDS = SeedPolicy(
	"witnesses under an edit of one file: kept tokens, floor and steered phase, fixed by the property's identity"
)

/**
 * A command of the verdict cache under Node's SHA-256 (layerDigest), built once at the command's entry: a service with
 * no finalizer, so what the command gives back (a run's record, a load cache, the kills' verdicts) keeps it past the
 * entry's scope, and nothing it weighs carries a hasher of its own.
 */
const withNodeDigest = <A, E, R>(command: Effect.Effect<A, E, R>) =>
	layerDigest.pipe(
		Layer.build,
		Effect.flatMap((built) =>
			Effect.provideService(command, Digest.Digest, Context.get(built, Digest.Digest))
		),
		Effect.scoped
	)

/** `effect` under the module parser (closure.ts moduleSyntax), which only a closure's walk and an edit's reading need. */
const withSyntax = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	moduleSyntax.pipe(
		Layer.build,
		Effect.flatMap((built) =>
			Effect.provideService(effect, ModuleSyntax, Context.get(built, ModuleSyntax))
		),
		Effect.scoped
	)

/** A command of the verdict cache could not run: its usage, the repository or a ref it could not read. */
class AffectedRefused extends Schema.TaggedError<
	AffectedRefused,
	{ readonly brand: unique symbol }
>()("AffectedRefused", { message: Schema.String }) {}

/**
 * git run in `cwd`: its standard output when it exits 0, else how it failed, its exit status and what it said on its
 * standard error, which names the cause (a ref it cannot read, a directory that is no repository).
 */
export const gitOf = (cwd: string, args: ReadonlyArray<string>) =>
	Effect.scoped(
		Effect.gen(function* () {
			const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
			const handle = yield* spawner.spawn(ChildProcess.make("git", args, { cwd, stdin: "ignore" }))
			const [stdout, stderr, exitCode] = yield* Effect.all(
				[
					handle.stdout.pipe(Stream.decodeText, Stream.mkString),
					handle.stderr.pipe(Stream.decodeText, Stream.mkString),
					handle.exitCode
				],
				{ concurrency: "unbounded" }
			)
			return exitCode === 0
				? Result.succeed(stdout)
				: Result.fail(`git exited ${String(exitCode)}: ${Str.trim(stderr)}`)
		})
	)

/** The files the repository at `repository` holds, paths from its root: a submodule's files are another repository's. */
export const trackedIn = (repository: string) =>
	gitPaths(repository, ["ls-files", "-z"], `git ls-files failed in ${repository}`)

/** A git answer that must exist, as git wrote it, or the refusal `why` states, with how git failed. */
const required = (cwd: string, args: ReadonlyArray<string>, why: string) =>
	Effect.flatMap(gitOf(cwd, args), (answer) =>
		Result.match(answer, {
			onFailure: (failed) => Effect.fail(AffectedRefused.make({ message: `${why}: ${failed}` })),
			onSuccess: Effect.succeed
		})
	)

/** A git answer of one line (a commit, a directory), its line without the white space git ends it with. */
const gitLine = (cwd: string, args: ReadonlyArray<string>, why: string) =>
	Effect.map(required(cwd, args, why), Str.trim)

/**
 * A git answer that lists paths, each ended by NUL (`-z`), as the set of them, each path as git wrote it: a path may
 * begin or end with white space.
 */
const gitPaths = (cwd: string, args: ReadonlyArray<string>, why: string) =>
	Effect.map(
		required(cwd, args, why),
		(text): ReadonlySet<string> => new Set(Arr.filter(Str.split("\0")(text), Str.isNonEmpty))
	)

/** How a path misses a file of the repository (placedIn): it lies outside the repository, or it is its root. */
type Misplaced = "outside" | "root"

/** Each way a path misses a file of the repository (Misplaced), as a refusal says it before the repository's path. */
const MISPLACED: Readonly<Record<Misplaced, string>> = {
	outside: "lies outside",
	root: "is the root of"
}

/**
 * Where the absolute path `path` lies against the repository at `repository`, a real path: read as the path resolves,
 * its `.`, `..` and empty segments resolved from the file system's root (closure.ts repoPathOf), a file of the
 * repository at its RepoPath, or how it misses one (Misplaced). So a path that leaves the repository by `..` lies
 * outside it, and one that leaves it and comes back, or doubles a slash, names its file.
 */
const placedIn = (repository: string, path: string): Result.Result<RepoPath, Misplaced> => {
	const root = Str.slice(1)(repository)
	return repoPathOf(Str.slice(1)(path)).pipe(
		Option.filter((resolved) => resolved === root || Str.startsWith(`${root}/`)(resolved)),
		Result.fromOption((): Misplaced => "outside"),
		Result.flatMap((resolved) =>
			Result.fromOption(repoPathOf(Str.slice(root.length + 1)(resolved)), (): Misplaced => "root")
		)
	)
}

/** A path under the repository as a RepoPath (placedIn), or the refusal saying how it misses a file of it. */
const underRepository = (repository: string, path: string) =>
	placedIn(repository, path).pipe(
		Effect.fromResult,
		Effect.mapError((misplaced) =>
			AffectedRefused.make({
				message: `${path} ${MISPLACED[misplaced]} the repository ${repository}, so its closure cannot be hashed`
			})
		)
	)

/** The files that differ between `base` and the working tree, untracked ones among them. */
const changedSince = (repository: string, base: string) =>
	Effect.map(
		Effect.all([
			gitPaths(repository, ["diff", "--name-only", "-z", base], `git diff against ${base} failed`),
			gitPaths(
				repository,
				["ls-files", "--others", "--exclude-standard", "-z"],
				"git ls-files failed"
			)
		]),
		([tracked, untracked]): ReadonlySet<string> => new Set([...tracked, ...untracked])
	)

/** Whether a file, or a directory above it (a submodule's gitlink), is among the changed. */
export const isChanged = (changed: ReadonlySet<string>, file: string): boolean =>
	Arr.reduce(Str.split("/")(file), { prefix: "", found: false }, (state, segment) => {
		const prefix = state.prefix === "" ? segment : `${state.prefix}/${segment}`
		return { prefix, found: state.found || changed.has(prefix) }
	}).found

/**
 * A kill as the edit it makes of its file (cache.ts Edit), the file's text as `texts` holds it (each edited file the
 * tree holds, read once for every kill of it): none when the file is not there or the kill's original does not stand
 * once in it, so a stale kill keys nothing and the kill census judges it, and refuses it, again; none too when the
 * kill's text loads a module its file does not (cache.ts editOf), so its verdict is judged on every run.
 */
const editOfKill = (texts: ReadonlyMap<RepoPath, string>, kill: Kill) =>
	repoPathOf(kill.file).pipe(
		Option.flatMap((path) => Option.fromUndefinedOr(texts.get(path))),
		Option.flatMap((own) =>
			killApplied(kill, own).pipe(
				Result.getSuccess,
				Option.map((mutated) => editOf(kill.file, own, mutated))
			)
		),
		Effect.transposeOption,
		Effect.map(Option.flatten)
	)

/**
 * A kill by its natural key, the edit it names (its file, its original and its replacement), whatever object holds it:
 * a kill rebuilt, cloned or copied finds its edit as the one discovered does.
 */
type KillKey = string & Brand.Brand<"KillKey">

/** The natural key of `kill` (KillKey): its file, original and replacement, each after its length, so none runs on. */
const killKeyOf = (kill: Kill): KillKey =>
	Brand.nominal<KillKey>()(
		Arr.join(
			Arr.map(
				[kill.file, kill.original, kill.replacement],
				(part) => `${Str.length(part)}:${part}`
			),
			""
		)
	)

/**
 * One property as a search's verdict of it is keyed: what it is, its joint closure, the key of its search's verdict
 * and the seed of its rotating stream in it.
 */
type Weighed = Readonly<{
	found: Named
	closure: Closure
	key: VerdictKey
	seed: number
}>

/**
 * A property as a landing may touch it: the files of its closure, and whether its closure holds an installed package
 * (whose lockfile entry it reads).
 */
export type Footprint = Readonly<{
	id: PropertyId
	files: ReadonlyArray<string>
	packages: boolean
}>

/**
 * Whether a landing whose changed files are `changed` touches a property: a file of its closure is among them (or
 * below a changed submodule's gitlink), or the lockfile is, where its closure holds a package.
 */
export const touchedBy = (changed: ReadonlySet<string>, one: Footprint): boolean =>
	Arr.some(one.files, (file) => isChanged(changed, file)) ||
	(one.packages && changed.has("pnpm-lock.yaml"))

/** What a landing does to a package's properties: those it touches, and of those, those it carries unverified. */
type Landing<A extends Footprint> = Readonly<{
	touched: ReadonlyArray<A>
	unverified: ReadonlyArray<A>
}>

/**
 * What a landing whose changed files are `changed` does to `properties` (Landing): the ones it touches (touchedBy), and
 * of those the ones it carries with no green verdict at what it lands (`verified`'s refusals), each one no pass stands
 * for (`stands`, standsAt: its key holds none, or the trace of the one it holds no longer reads alike). Only a touched
 * property is asked, so no record or trace of one the landing leaves is read.
 */
export const landingOf = <A extends Footprint, E, R>(
	changed: ReadonlySet<string>,
	properties: ReadonlyArray<A>,
	stands: (one: A) => Effect.Effect<boolean, E, R>
): Effect.Effect<Landing<A>, E, R> =>
	Effect.gen(function* () {
		const touched = Arr.filter(properties, (one) => touchedBy(changed, one))
		const unverified = yield* Effect.filter(touched, (one) =>
			Effect.map(stands(one), (passed) => !passed)
		)
		return { touched, unverified }
	})

/** Where a package stands: its root, and the repository it lies in, none when it lies in no git repository. */
type Grounds = Readonly<{ packageRoot: string; repository: Option.Option<string> }>

/** The package at `root` and the git repository it lies in (real paths). */
const groundsOf = (root: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const packageRoot = yield* fs.realPath(root)
		const toplevel = yield* Effect.map(
			gitOf(packageRoot, ["rev-parse", "--show-toplevel"]),
			Result.getSuccess
		)
		const repository = yield* toplevel.pipe(
			Option.map(Str.trim),
			Option.map((top) => fs.realPath(top)),
			Effect.transposeOption
		)
		return { packageRoot, repository } satisfies Grounds
	})

/** The repository `grounds` lie in, or the refusal that the package at `root` lies in none. */
const repositoryIn = (root: string, grounds: Grounds) =>
	grounds.repository.pipe(
		Effect.fromOption,
		Effect.mapError(() => AffectedRefused.make({ message: `${root} lies in no git repository` }))
	)

/**
 * A repository as a command weighs its packages for the verdict cache, made once a command whatever packages and
 * runners it weighs: its root (a real path), its working tree, the runner's own roots of its keys
 * (runnerRootsOf), its cache's directory (`<toolchain-test cache>/<repository key>`) and verdict cache there, and the
 * grounds of its keys under a runner config (grounds.ts keyGroundsOf: the toolchain's digest, read at most once a
 * command and only by one that keys a verdict, and the config's environment's).
 */
type Weighing = Readonly<{
	repository: string
	tree: Files
	runner: ReadonlyArray<RepoPath>
	home: string
	verdicts: string
	cache: VerdictCache
	groundsUnder: (config: RunnerConfig) => Effect.Effect<KeyGrounds, never, FileSystem.FileSystem>
}>

/**
 * The runner's own entry modules (`entries`, real paths: the CLI, which reaches the search, its limits and the pool,
 * and the worker, which the pool forks by path) as roots of every verdict key of `repository`, by where the runner that
 * runs lies. A file of the repository (the toolchain's own packages, a workspace link such as grizzle's
 * vendor/toolchain): each a root. Installed in the repository's node_modules: no root, since the package's
 * test.config.ts imports it and its closure holds it as every external package is held, by its lockfile entry.
 * Anywhere else, another checkout's runner run in this one: refused, since no closure of this repository holds the
 * runner that judges, so no key of it answers for what that runner judged, and its verdicts key nothing.
 */
export const runnerRootsIn = (
	repository: string,
	entries: ReadonlyArray<string>
): Result.Result<ReadonlyArray<RepoPath>, AffectedRefused> =>
	Result.all(Arr.map(entries, (real) => placedIn(repository, real))).pipe(
		Result.map((paths): ReadonlyArray<RepoPath> => (Arr.some(paths, isInstalled) ? [] : paths)),
		Result.mapError((misplaced) =>
			AffectedRefused.make({
				message: `the runner at ${Arr.join(entries, ", ")} ${MISPLACED[misplaced]} ${repository}: only a runner that is a file of the repository keys its verdicts`
			})
		)
	)

/** Whether a file of the repository lies in a node_modules directory: a package installed in it. */
const isInstalled = (path: RepoPath): boolean =>
	Str.startsWith("node_modules/")(path) || Str.includes("/node_modules/")(path)

/** The roots of every verdict key of `repository` that the runner running this process gives (runnerRootsIn). */
const runnerRootsOf = (repository: string) =>
	Effect.flatMap(
		Effect.forEach([`${import.meta.dirname}/cli-entry.ts`, WORKER_ENTRY], (file) =>
			Effect.flatMap(FileSystem.FileSystem, (fs) => fs.realPath(file))
		),
		(entries) => Effect.fromResult(runnerRootsIn(repository, entries))
	)

/** Maximum number of local `remote.origin.url` hops followed when resolving a clone's canonical repository identity. */
const MAX_ORIGIN_HOPS = 8

/** A URL carrying a scheme (`https://`, `ssh://`, `file://`, ...). */
const SCHEME_REMOTE = regex("^[a-zA-Z][a-zA-Z0-9+.-]*://")

/** An SCP-style SSH remote (`git@host:org/repo(.git)`). */
const SCP_REMOTE = regex("^[^/:@]+@([^/:]+):(.+)$")

/** A network Git remote URL (`http://`, `https://`, `ssh://`, `git://`), with optional userinfo. */
const NETWORK_REMOTE = regex("^(https?|ssh|git)://(?:[^/@]+@)?([^/]+)/(.*)$", "i")

/** Strips trailing `/` characters from `text` while preserving `"/"` itself. */
const stripTrailingSlashes = (text: string): string => {
	let end = text.length
	while (end > 1 && text[end - 1] === "/") {
		end -= 1
	}
	return end === text.length ? text : Str.slice(0, end)(text)
}

/** Strips leading `/` characters from `text`. */
const stripLeadingSlashes = (text: string): string => {
	let start = 0
	while (start < text.length && text[start] === "/") {
		start += 1
	}
	return start === 0 ? text : Str.slice(start)(text)
}

/** Removes the default port for `scheme` from `authority`, leaving non-default ports untouched. */
const withoutDefaultPort = (scheme: string, authority: string): string => {
	const suffix =
		scheme === "ssh"
			? ":22"
			: scheme === "https"
				? ":443"
				: scheme === "http"
					? ":80"
					: scheme === "git"
						? ":9418"
						: ""
	return suffix !== "" && Str.endsWith(suffix)(authority)
		? Str.slice(0, authority.length - suffix.length)(authority)
		: authority
}

/** Ensures a non-empty repository path carries a `.git` suffix so URL spelling variants agree with existing keys. */
const withGitSuffix = (repoPath: string): string =>
	repoPath === "" || Str.endsWith(".git")(repoPath) ? repoPath : `${repoPath}.git`

/**
 * Canonical spelling of a non-local remote URL so clones using HTTPS, SSH, SCP (`git@host:org/repo`), embedded
 * credentials, uppercase host names, trailing slashes, or omitted `.git` share one cache identity (preserving the
 * standard `https://host/path.git` spelling used by existing caches).
 */
export const canonicalRemoteOf = (url: string): string => {
	const trimmed = stripTrailingSlashes(Str.trim(url))
	const network = NETWORK_REMOTE.exec(trimmed)
	if (network !== null) {
		const scheme = Str.toLowerCase(network[1])
		const authority = withoutDefaultPort(scheme, Str.toLowerCase(network[2]))
		const repoPath = withGitSuffix(stripLeadingSlashes(stripTrailingSlashes(network[3])))
		return `https://${authority}/${repoPath}`
	}
	const scp = SCP_REMOTE.exec(trimmed)
	if (scp !== null) {
		const host = Str.toLowerCase(scp[1])
		const repoPath = withGitSuffix(stripLeadingSlashes(stripTrailingSlashes(scp[2])))
		return `https://${host}/${repoPath}`
	}
	return trimmed
}

/**
 * The local filesystem path a `remote.origin.url` points to from `fromDirectory`, or none when the URL names a network
 * remote: handles `file:///...`, `file://localhost/...`, absolute paths, and repository-relative paths.
 */
const localRemoteOf = (fromDirectory: string, url: string): Option.Option<string> => {
	const trimmed = Str.trim(url)
	if (Str.startsWith("file://localhost/")(trimmed)) {
		return Option.some(Str.slice(16)(trimmed))
	}
	if (Str.startsWith("file:///")(trimmed)) {
		return Option.some(Str.slice(7)(trimmed))
	}
	if (SCHEME_REMOTE.test(trimmed) || SCP_REMOTE.test(trimmed)) {
		return Option.none()
	}
	return Option.some(Str.startsWith("/")(trimmed) ? trimmed : `${fromDirectory}/${trimmed}`)
}

/** The canonical real path of `directory`'s common git directory, so symlinks to one repo agree. */
const commonDirOf = (directory: string) =>
	Effect.flatMap(
		gitLine(
			directory,
			["rev-parse", "--path-format=absolute", "--git-common-dir"],
			"the repository has no git directory"
		),
		(dir) =>
			Effect.flatMap(FileSystem.FileSystem, (fs) =>
				fs.realPath(dir).pipe(Effect.orElseSucceed(() => dir))
			)
	)

/** The configured `remote.origin.url` of `directory`, trimmed, or none when unset. */
const originUrlOf = (directory: string) =>
	Effect.map(gitOf(directory, ["config", "--get", "remote.origin.url"]), (url) =>
		url.pipe(Result.getSuccess, Option.map(Str.trim), Option.filter(Str.isNonEmpty))
	)

/**
 * The repository's canonical identity: follows local `remote.origin.url` hops (such as clones of a local bare hub or
 * another local checkout, with symlink and cycle handling) to the upstream remote URL and canonicalizes its spelling,
 * falling back to the deepest local repository's real common git directory when no upstream remote is configured.
 */
export const identityOf = (repository: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const start = yield* fs.realPath(repository).pipe(Effect.orElseSucceed(() => repository))
		const startCommon = yield* Effect.option(commonDirOf(start))
		const visited = new Set<string>([start, ...Option.toArray(startCommon)])
		let current = start
		for (let hop = 0; hop < MAX_ORIGIN_HOPS; hop += 1) {
			const origin = yield* originUrlOf(current)
			if (Option.isNone(origin)) {
				return yield* commonDirOf(current)
			}
			const local = localRemoteOf(current, origin.value)
			if (Option.isNone(local)) {
				return canonicalRemoteOf(origin.value)
			}
			const resolved = yield* Effect.option(fs.realPath(local.value))
			if (Option.isNone(resolved)) {
				return stripTrailingSlashes(local.value)
			}
			const target = resolved.value
			const targetCommon = yield* Effect.option(commonDirOf(target))
			if (Option.isNone(targetCommon)) {
				return target
			}
			if (visited.has(target) || visited.has(targetCommon.value)) {
				return targetCommon.value
			}
			visited.add(target)
			visited.add(targetCommon.value)
			current = target
		}
		return yield* commonDirOf(current)
	})

/**
 * What a package's verdict keys are hashed from: its tree, the runner config's conditions, the runtime, the runner's
 * roots (its own entry modules, runnerRootsIn, and the package's test.config.ts), its test modules, and the files an
 * edit a verdict is judged under may touch (a kill's file, an operator mutant's).
 */
type ClosuresInput = Readonly<{
	tree: Files
	conditions: ReadonlyArray<string>
	runtime: string
	runner: ReadonlyArray<RepoPath>
	modules: ReadonlyArray<RepoPath>
	edited: ReadonlyArray<RepoPath>
}>

/**
 * The closures a package's verdicts are keyed by: each test module's joint closure with the runner's roots, a search's
 * (searchKeyOf), and each edited file's own, which the key of a verdict under an edit of it joins (editKeyOf); none for
 * a path the input did not name.
 */
type Closures = Readonly<{
	jointOf: (module: RepoPath) => Option.Option<Closure>
	editedOf: (file: RepoPath) => Option.Option<Closure>
}>

/**
 * The closure of `root` among `closures`, those of a walk whose roots held it (closure.ts closuresOf, which fails for a
 * root no file holds), or the refusal that it was not hashed.
 */
const closureAt = (closures: ReadonlyMap<RepoPath, Closure>, root: RepoPath) =>
	Option.fromUndefinedOr(closures.get(root)).pipe(
		Effect.fromOption,
		Effect.mapError(() => AffectedRefused.make({ message: `${root} was not hashed` }))
	)

/** A package's closures (Closures), walked once for every root, under the input's conditions and runtime. */
export const closuresWeighedOf = Effect.fn("closuresWeighedOf")(function* (input: ClosuresInput) {
	const closures = yield* closuresOf({
		tree: input.tree,
		conditions: input.conditions,
		runtime: input.runtime,
		roots: [...input.runner, ...input.modules, ...input.edited]
	})
	const shared = yield* Effect.forEach(input.runner, (path) => closureAt(closures, path))
	const joined = yield* Effect.forEach(input.modules, (module) =>
		Effect.flatMap(closureAt(closures, module), (own) =>
			Effect.map(jointClosureOf([own, ...shared]), (joint): readonly [RepoPath, Closure] => [
				module,
				joint
			])
		)
	)
	const joints = new Map(joined)
	return {
		jointOf: (module) => Option.fromUndefinedOr(joints.get(module)),
		editedOf: (path) => Option.fromUndefinedOr(closures.get(path))
	} satisfies Closures
})

/** The directory of `repository`'s caches, `<toolchain-test cache>/<repository key>`, placed by its identity's key. */
const homeOf = (repository: string) =>
	Effect.gen(function* () {
		const identity = yield* identityOf(repository)
		const cacheHome = yield* toolchainTestCache
		const repositoryKey = yield* repositoryKeyOf(identity)
		return `${cacheHome}/${repositoryKey}`
	})

/**
 * The repository at `repository` as a command weighs it (Weighing): its identity read, its cache's directory placed by
 * its key, and the runner's roots of its keys found, once, under the command's Digest, which its grounds keep.
 */
const weighingOf = (repository: string) =>
	Effect.gen(function* () {
		const home = yield* homeOf(repository)
		const digest = yield* Digest.Digest
		const tree = yield* workingTree(repository)
		const runner = yield* runnerRootsOf(repository)
		const cache = yield* verdictCacheAt(`${home}/verdicts`)
		const grounds = yield* keyGroundsOf.pipe(
			Effect.provideService(Digest.Digest, digest),
			Effect.cached
		)
		return {
			repository,
			tree,
			runner,
			home,
			verdicts: `${home}/verdicts`,
			cache,
			groundsUnder: (config) =>
				Effect.flatMap(grounds, (under) =>
					Effect.provideService(under(config), Digest.Digest, digest)
				)
		} satisfies Weighing
	})

/**
 * A package's test modules as every cached answer of the repository weighs them: each module's joint closure with the
 * package's test.config.ts, its pg.config.ts where it has one (which the runner loads by path, so no import names it:
 * pg/config-file.ts specAt) and the runner's own entry modules (Weighing `runner`), and the closure of each file of
 * `edited`, which the tree holds, hashed under the config's conditions and this Node's version (closuresWeighedOf), so
 * an edit to anything a module, the config, the runner or an edited file loads makes its closure new.
 */
const modulesWeighedOf = (
	weighing: Weighing,
	packageRoot: string,
	config: RunnerConfig,
	modules: ReadonlyArray<string>,
	edited: ReadonlyArray<RepoPath>
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const repository = weighing.repository
		const packageFile = (path: string) => underRepository(repository, `${packageRoot}/${path}`)
		const configRoot = yield* Effect.flatMap(fs.realPath(`${packageRoot}/test.config.ts`), (real) =>
			underRepository(repository, real)
		)
		const clusterFile = `${packageRoot}/pg.config.ts`
		const clustered = yield* fs.exists(clusterFile)
		const clusterRoot = clustered
			? yield* fs.realPath(clusterFile).pipe(
					Effect.flatMap((real) => underRepository(repository, real)),
					Effect.asSome
				)
			: Option.none()
		const pathEntries = yield* Effect.forEach(Arr.dedupe(modules), (module) =>
			Effect.map(packageFile(module), (path) => [module, path] as const)
		)
		const paths = new Map(pathEntries)
		const closures = yield* closuresWeighedOf({
			tree: weighing.tree,
			conditions: config.conditions,
			runtime: process.version,
			runner: [...weighing.runner, configRoot, ...Option.toArray(clusterRoot)],
			modules: [...paths.values()],
			edited
		}).pipe(withSyntax)
		return {
			editedOf: closures.editedOf,
			jointOf: (module: string) =>
				Option.fromUndefinedOr(paths.get(module)).pipe(
					Option.flatMap(closures.jointOf),
					Effect.fromOption,
					Effect.mapError(() => AffectedRefused.make({ message: `${module} was not hashed` }))
				)
		}
	})

/** A package's test modules as modulesWeighedOf weighs them: each module's joint closure, and each edited file's. */
type ModulesWeighed = Effect.Success<ReturnType<typeof modulesWeighedOf>>

/**
 * The key of a property's search of the program as it stands: its identity and joint closure, the run's grounds (its
 * toolchain and its workers' environment), and its seeds, TEST_SEED's or derived from the rest of the key (Seeding).
 */
export const searchKeyOf = (
	property: PropertyId,
	searched: Closure,
	grounds: KeyGrounds,
	seeding: Seeding
) =>
	Effect.gen(function* () {
		const core: KeyCore = {
			property,
			closure: searched.hash,
			toolchain: grounds.toolchain,
			environment: grounds.environment
		}
		const seed = seeding.kind === "given" ? seeding.seed : yield* derivedSeedOf(core)
		return {
			key: { ...core, seeds: runSeedsOf(seed), edit: Option.none() } satisfies VerdictKey,
			seed
		}
	})

/**
 * The joint closure a property's witnesses run under an edit are keyed by (editKeyOf): its joint closure (`searched`,
 * a search's) joined with the closure of the edited file as the tree holds it (`edited`). So the key holds every
 * module the edited program loads (those the property loads, and those the edited file loads, to which an edit adds
 * none, cache.ts editOf) whether or not the property's own closure holds the file: a check that runs it in a child
 * process, or reads it at run time, keyed by the file's bytes alone, kept a red the file's imports had since taken
 * away (grizzle's type properties and its CLI's, 58 of its 1,017 kills' files on 2026-11-23).
 */
export const editedJointOf = (searched: Closure, edited: Closure) =>
	jointClosureOf([searched, edited])

/**
 * The key of a property's witnesses run under an edit: its identity, the joint closure of it and the edited file
 * (editedJointOf), the seeds of witnesses under an edit, and the edit.
 */
export const editKeyOf = (
	property: PropertyId,
	joint: Closure,
	edit: Edit,
	grounds: KeyGrounds
): VerdictKey => ({
	property,
	closure: joint.hash,
	toolchain: grounds.toolchain,
	environment: grounds.environment,
	seeds: EDIT_SEEDS,
	edit: Option.some(edit)
})

/**
 * The properties `named` as their searches' verdicts are keyed (Weighed), their modules weighed (`modules`,
 * modulesWeighedOf, no edited file among them), in `weighing`'s repository: each one's joint closure, the grounds of the
 * package's runner config, and its key and seed under `seeding` (searchKeyOf).
 */
const searchesOf = (
	weighing: Weighing,
	modules: ModulesWeighed,
	config: RunnerConfig,
	named: ReadonlyArray<Named>,
	seeding: Seeding
) =>
	Effect.gen(function* () {
		const grounds = yield* weighing.groundsUnder(config)
		return yield* Effect.forEach(named, (found) =>
			Effect.gen(function* () {
				const closure = yield* modules.jointOf(found.module)
				const { key, seed } = yield* searchKeyOf(found.id, closure, grounds, seeding)
				return { found, closure, key, seed } satisfies Weighed
			})
		)
	})

/**
 * The properties `selected` names in the package at `packageRoot` (run.ts namePackage), as their searches' verdicts are
 * keyed (searchesOf) in `weighing`'s repository: the modules the selection reaches keyed by text and weighed once
 * (textKeysOf, then modulesWeighedOf), their identities found by their discoveries (loads.ts discoveredBy, from the
 * discovery cache or a load's processes, keyed by closure from the same weighing: closureKeyingOf), so no test module
 * is imported here, and each named property's key read off its module's weighed closure. With the runner config.
 */
const namedSearchesOf = (
	weighing: Weighing,
	packageRoot: string,
	selected: ReadonlyArray<string>,
	seeding: Seeding
) =>
	Effect.gen(function* () {
		const { config, named, carried } = yield* namePackage(
			packageRoot,
			selected,
			(runner, modules) =>
				Effect.gen(function* () {
					const texts = yield* textKeysOf(weighing.repository, packageRoot, modules)
					const weighed = yield* modulesWeighedOf(weighing, packageRoot, runner, modules, [])
					const keying = yield* closureKeyingOf(weighing, runner, texts, weighed)
					const found = yield* discoveredBy(packageRoot, runner, modules, keying)
					return { found, carried: weighed }
				})
		)
		const searched = yield* searchesOf(weighing, carried, config, named, seeding)
		return { config, searched }
	})

/**
 * A package's properties as their verdicts under edits are keyed (editKeyOf), in a weighing's repository: the cache,
 * the key of a property's witnesses under an edit, none when the property was not weighed or the tree does not hold the
 * edited file, and the edit a property's kill makes (editOfKill), none when it is stale.
 */
type EditWeighing = Readonly<{
	cache: VerdictCache
	keyOf: (id: PropertyId, edit: Edit) => Effect.Effect<Option.Option<VerdictKey>>
	killEditOf: (id: PropertyId, kill: Kill) => Option.Option<Edit>
}>

/**
 * The properties `discovered` of the package at `packageRoot` as their verdicts under edits are keyed (EditWeighing),
 * in `weighing`'s repository: each file a kill of theirs names, and each of `mutated` (the files a command's operator
 * mutants edit, paths from the repository root), read once and its closure hashed beside the properties' modules
 * (modulesWeighedOf); each property's closure by its id, and the edits its kills make by their natural keys (KillKey),
 * a stale kill's none; and each joint closure of a property and an edited file joined once (editedJointOf), however
 * many edits of the file are judged against it.
 */
const editWeighingOf = (
	weighing: Weighing,
	packageRoot: string,
	config: RunnerConfig,
	discovered: ReadonlyArray<Discovered>,
	mutated: ReadonlyArray<string>
) =>
	Effect.gen(function* () {
		const named = Arr.dedupe(
			Arr.getSomes(
				Arr.map(
					[
						...Arr.flatMap(discovered, (found) =>
							Arr.map(found.property.kills, (kill) => kill.file)
						),
						...mutated
					],
					repoPathOf
				)
			)
		)
		const read = yield* Effect.forEach(named, (path) =>
			Effect.map(
				weighing.tree.read(path),
				Option.map((bytes) => [path, new TextDecoder().decode(bytes)] as const)
			)
		)
		const texts = new Map(Arr.getSomes(read))
		const modules = yield* modulesWeighedOf(
			weighing,
			packageRoot,
			config,
			Arr.map(discovered, (found) => found.module),
			[...texts.keys()]
		)
		const grounds = yield* weighing.groundsUnder(config)
		const digest = yield* Digest.Digest
		const properties = yield* Effect.forEach(discovered, (found) =>
			Effect.gen(function* () {
				const closure = yield* modules.jointOf(found.module)
				const edits = yield* Effect.forEach(found.property.kills, (kill) =>
					editOfKill(texts, kill)
				).pipe(withSyntax)
				const killEdits: ReadonlyMap<KillKey, Edit> = new Map(
					Arr.getSomes(
						Arr.zipWith(found.property.kills, edits, (kill, edit) =>
							Option.map(edit, (made): readonly [KillKey, Edit] => [killKeyOf(kill), made])
						)
					)
				)
				return [found.id, { closure, killEdits }] as const
			})
		)
		const weighed = new Map(properties)
		const joints = new Map<string, Closure>()
		const jointOf = (searched: Closure, edited: Closure) =>
			Option.match(Option.fromUndefinedOr(joints.get(`${searched.hash}\0${edited.hash}`)), {
				onSome: Effect.succeed,
				onNone: () =>
					Effect.tap(editedJointOf(searched, edited), (joint) =>
						Effect.sync(() => joints.set(`${searched.hash}\0${edited.hash}`, joint))
					)
			})
		return {
			cache: weighing.cache,
			keyOf: (id, edit) =>
				Option.all({
					one: Option.fromUndefinedOr(weighed.get(id)),
					edited: Option.flatMap(repoPathOf(edit.file), modules.editedOf)
				}).pipe(
					Option.map(({ one, edited }) =>
						Effect.map(jointOf(one.closure, edited), (joint) => editKeyOf(id, joint, edit, grounds))
					),
					Effect.transposeOption,
					Effect.provideService(Digest.Digest, digest)
				),
			killEditOf: (id, kill) =>
				Option.flatMap(Option.fromUndefinedOr(weighed.get(id)), (one) =>
					Option.fromUndefinedOr(one.killEdits.get(killKeyOf(kill)))
				)
		} satisfies EditWeighing
	})

/** A lookup of the cache's traces (runner/traces.ts), which weighs each read it is asked of once. */
type TraceLookup = ReturnType<typeof traceLookupOf>

/**
 * Whether a pass stands for `one` at its key in `weighing`'s cache: the key holds a pass, and a trace of that pass reads
 * alike now (runner/traces.ts traceStands, weighed through `lookup`, so a read many traces hold is weighed once a
 * command). The one reading of a pass every reader of one makes, so none reads a pass without its trace: PostgreSQL's
 * installation, a fixture, a prelude, a catalog and a child's reads lie in no key (grounds.ts KeyGrounds) but only in
 * the trace. A record the cache refuses as corrupt is said, and no pass stands for it.
 */
const standsAt = (weighing: Weighing, lookup: TraceLookup, one: Weighed) =>
	weighing.cache.passed(one.key).pipe(
		Effect.flatMap((passed) =>
			passed
				? Effect.flatMap(verdictFileOf(weighing.verdicts, one.key), (placed) =>
						traceStands(lookup, placed.file)
					)
				: Effect.succeed(false)
		),
		Effect.catchTag("VerdictCorrupt", (corrupt) =>
			Effect.as(
				Console.error(
					`${corrupt.path} is no record of its key; no pass stands for ${one.found.id}`
				),
				false
			)
		)
	)

/**
 * Each of `modules` of the package at `packageRoot` with its key by text (cache.ts TextLoadKey): its path from the root
 * of `repository`, so two packages' modules at one path keep apart; its own text's hash; the hash of the package's
 * runner config's text; and the runner's least (property.ts leastOf of its floor). It reads each module's text and
 * nothing it imports, a read and a hash a module whatever its closure.
 */
const textKeysOf = (repository: string, packageRoot: string, modules: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const config = yield* Effect.flatMap(
			fs.readFile(`${packageRoot}/${CONFIG_FILE}`),
			contentHashOf
		)
		const least = leastOf(runnerLimits.floor)
		return yield* Effect.forEach(modules, (module) =>
			Effect.gen(function* () {
				const path = yield* underRepository(repository, `${packageRoot}/${module}`)
				const text = yield* Effect.flatMap(fs.readFile(`${packageRoot}/${module}`), contentHashOf)
				return { module, text: { module: path, text, config, least } satisfies TextLoadKey }
			})
		)
	})

/**
 * What stands of the PostgreSQL a load's reads are weighed against at keep (runner/traces.ts tracesWritten): none
 * serves a load (its process registers no server with its guard, so a connection is an observation), so no read of one
 * stands.
 */
const NO_POSTGRES = "no PostgreSQL serves a load"

/**
 * The traces of the discovery records under `directory` in `repository` (runner/loads.ts DiscoveryTraces), weighed
 * under the command's Digest through one lookup, so each read is weighed once a command however many records hold it.
 */
const discoveryTracesAt = (repository: string, directory: string) =>
	Effect.map(Digest.Digest, (digest): DiscoveryTraces => {
		const lookup = traceLookupOf(repository, directory)
		return {
			stands: (file) => Effect.provideService(traceStands(lookup, file), Digest.Digest, digest),
			written: (kept) =>
				Effect.provideService(
					tracesWritten(repository, directory, NO_POSTGRES, kept),
					Digest.Digest,
					digest
				),
			removed: tracesRemoved
		}
	})

/**
 * How `toolchain-test load`, and every command that names a package's properties, keys the test modules `modules` of
 * the package at `root` (runner/loads.ts LoadKeying, by closure): each module's discovery key (cache.ts DiscoveryKey:
 * its joint closure, modulesWeighedOf, the toolchain's digest and its load's environment's, grounds.ts keyGroundsOf) in
 * the repository's discovery cache (`<repository key>/discoveries`, its traces there too), whether that closure holds
 * no import cycle, and its key by text (textKeysOf, read before
 * the closures, so a module edited while they are hashed keeps its pass by text only under the text it had then, which
 * a load by text no longer meets) in the repository's cache of loads by text (`<repository key>/loads-by-text`); or,
 * where no key can be made (no git repository, a closure that will not hash: a lockfile missing, a package undeclared),
 * why, every module then loaded and none recorded.
 */
export const loadKeyingAt = (
	root: string,
	config: RunnerConfig,
	modules: ReadonlyArray<string>
): Effect.Effect<
	NamingKeying,
	never,
	FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const grounds = yield* groundsOf(root)
		const repository = yield* repositoryIn(root, grounds)
		const texts = yield* textKeysOf(repository, grounds.packageRoot, modules)
		const weighing = yield* weighingOf(repository)
		const weighed = yield* modulesWeighedOf(weighing, grounds.packageRoot, config, modules, [])
		return yield* closureKeyingOf(weighing, config, texts, weighed)
	}).pipe(
		withNodeDigest,
		Effect.catch((unkeyed) =>
			Effect.succeed({
				kind: "unkeyed",
				by: "closure",
				why: Inspectable.toStringUnknown(unkeyed, 0)
			} satisfies NamingKeying)
		)
	)

/**
 * The keying by closure (runner/loads.ts LoadKeying) of the modules `texts` keys by text (textKeysOf, read before
 * `weighed` hashed their closures), in `weighing`'s repository under `config`: each module's discovery key (cache.ts
 * DiscoveryKey: its joint closure, `weighed`'s, and the grounds of `config`), whether its closure holds no import cycle,
 * and its key by text; the repository's discovery cache, its cache of loads by text, and the discoveries' traces.
 */
const closureKeyingOf = (
	weighing: Weighing,
	config: RunnerConfig,
	texts: ReadonlyArray<Readonly<{ module: string; text: TextLoadKey }>>,
	weighed: ModulesWeighed
) =>
	Effect.gen(function* () {
		const keyGrounds = yield* weighing.groundsUnder(config)
		const keys = yield* Effect.forEach(texts, ({ module, text }) =>
			Effect.map(weighed.jointOf(module), (closure) => ({
				module,
				key: {
					module,
					closure: closure.hash,
					toolchain: keyGrounds.toolchain,
					environment: keyGrounds.environment
				},
				text,
				acyclic: Arr.isReadonlyArrayEmpty(closure.cycles)
			}))
		)
		const directory = `${weighing.home}/discoveries`
		const cache = yield* discoveryCacheAt(directory)
		const textCache = yield* textLoadCacheAt(`${weighing.home}/loads-by-text`)
		return {
			kind: "closure",
			cache,
			texts: textCache,
			keys,
			traces: yield* discoveryTracesAt(weighing.repository, directory)
		} satisfies NamingKeying
	})

/**
 * How `toolchain-test load-edited` keys the test modules `modules` of the package at `root` (runner/loads.ts
 * LoadKeying, by text): each module's key by text (textKeysOf) in the repository's cache of loads by text
 * (`<repository key>/loads-by-text`); or, where the package lies in no git repository or a module cannot be read, why,
 * every module then loaded and none recorded. It reads no module's imports, so it costs a read and a hash a module.
 */
export const textKeyingAt = (
	root: string,
	modules: ReadonlyArray<string>
): Effect.Effect<
	LoadKeying,
	never,
	FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const grounds = yield* groundsOf(root)
		const repository = yield* repositoryIn(root, grounds)
		const texts = yield* textKeysOf(repository, grounds.packageRoot, modules)
		const home = yield* homeOf(repository)
		const cache = yield* textLoadCacheAt(`${home}/loads-by-text`)
		return {
			kind: "text",
			cache,
			keys: Arr.map(texts, ({ module, text }) => ({ module, key: text }))
		} satisfies LoadKeying
	}).pipe(
		withNodeDigest,
		Effect.catch((unkeyed) =>
			Effect.succeed({
				kind: "unkeyed",
				by: "text",
				why: Inspectable.toStringUnknown(unkeyed, 0)
			} satisfies LoadKeying)
		)
	)

/** A kill whose verdict the cache already holds: it turned its property red under the same closure and edit. */
type CachedKill = Readonly<{ property: PropertyId; kill: Kill }>

/**
 * A package's verdicts under edits (cache.ts Edit), a kill's or an operator mutant's alike: `red` answers whether the
 * cache holds the red of a property's witnesses under an edit, at the property's closure, and `record` keeps a judged
 * one, a red as a pass of its key and anything else as a failure. With no verdict key (no git repository, no lockfile,
 * a closure that would not hash) nothing is answered and nothing recorded (noVerdicts).
 */
export type EditVerdicts = Readonly<{
	red: (id: PropertyId, edit: Edit) => Effect.Effect<boolean, VerdictCacheUnusable>
	record: (id: PropertyId, edit: Edit, red: boolean) => Effect.Effect<void, VerdictCacheUnusable>
}>

/**
 * A package's kill verdicts: `split` sets apart the kills of `subjects` the cache answers (each property's remaining
 * kills are the ones to judge), and `record` keeps each judged kill's verdict under its edit's key, a kill that turned
 * its property red as a pass and any other as a failure.
 */
export type KillVerdicts = Readonly<{
	split: <S extends Readonly<{ id: PropertyId; property: Property }>>(
		subjects: ReadonlyArray<S>
	) => Effect.Effect<
		Readonly<{ fresh: ReadonlyArray<S>; cached: ReadonlyArray<CachedKill> }>,
		VerdictCacheUnusable
	>
	record: (judged: ReadonlyArray<Judged>) => Effect.Effect<void, VerdictCacheUnusable>
}>

/** The verdicts under edits of an edit weighing: each read and kept under its edit's key, an edit that keys nothing neither. */
const editVerdictsOf = (weighing: EditWeighing): EditVerdicts => ({
	red: (id, edit) =>
		Effect.flatMap(
			weighing.keyOf(id, edit),
			Option.match({
				onNone: () => Effect.succeed(false),
				onSome: (key) =>
					weighing.cache
						.passed(key)
						.pipe(Effect.catchTag("VerdictCorrupt", () => Effect.succeed(false)))
			})
		),
	record: (id, edit, red) =>
		Effect.flatMap(
			weighing.keyOf(id, edit),
			Option.match({
				onNone: () => Effect.void,
				onSome: (key) => weighing.cache.record(key, red ? "passed" : "failed")
			})
		)
})

/**
 * The kill verdicts of a package: each kill answered and recorded through `edits` under the edit `killEdit` says it
 * makes, a kill that makes none (a stale one) neither.
 */
const killVerdictsOf = (
	edits: EditVerdicts,
	killEdit: (id: PropertyId, kill: Kill) => Option.Option<Edit>
): KillVerdicts => ({
	split: <S extends Readonly<{ id: PropertyId; property: Property }>>(subjects: ReadonlyArray<S>) =>
		Effect.gen(function* () {
			const fresh: Array<S> = []
			const cached: Array<CachedKill> = []
			for (const found of subjects) {
				const remaining: Array<Kill> = []
				for (const kill of found.property.kills) {
					const edit = killEdit(found.id, kill)
					const answered = Option.isSome(edit) && (yield* edits.red(found.id, edit.value))
					if (answered) {
						cached.push({ property: found.id, kill })
					} else {
						remaining.push(kill)
					}
				}
				if (Arr.isReadonlyArrayNonEmpty(remaining)) {
					fresh.push({ ...found, property: withKills(found.property, remaining) })
				}
			}
			return { fresh, cached }
		}),
	record: (judged) =>
		Effect.forEach(
			judged,
			(one) =>
				Option.match(killEdit(one.property, one.kill), {
					onNone: () => Effect.void,
					onSome: (edit) => edits.record(one.property, edit, one.verdict.kind === "killed")
				}),
			{ discard: true }
		)
})

/** The verdicts under edits of a package with no verdict key: none answered, none kept. */
const NO_EDIT_VERDICTS: EditVerdicts = {
	red: () => Effect.succeed(false),
	record: () => Effect.void
}

/** The verdicts of a package with no verdict key: nothing answered, nothing kept. */
export const noVerdicts: Readonly<{ kills: KillVerdicts; edits: EditVerdicts }> = {
	kills: killVerdictsOf(NO_EDIT_VERDICTS, () => Option.none()),
	edits: NO_EDIT_VERDICTS
}

/**
 * The verdicts under edits of the package at `root`, for the properties `discovered` of it under `config`, for a
 * command that judges kills or mutants itself (`toolchain-test kills`, `mutate` and `census`): its kills' and its
 * edits', none kept when the package has no verdict key, a line saying why (a package in no git repository, a closure
 * that will not hash), as `run` says it. Each kill's file and each of `mutated` (the files the command's operator
 * mutants edit, paths from the repository root) is weighed for the keys of edits of it.
 */
export const verdictsAt = (
	root: string,
	config: RunnerConfig,
	discovered: ReadonlyArray<Discovered>,
	mutated: ReadonlyArray<string>
) =>
	Effect.gen(function* () {
		const grounds = yield* groundsOf(root)
		const weighing = yield* repositoryIn(root, grounds).pipe(
			Effect.flatMap(weighingOf),
			Effect.flatMap((weighed) =>
				editWeighingOf(weighed, grounds.packageRoot, config, discovered, mutated)
			),
			Effect.result
		)
		if (Result.isFailure(weighing)) {
			yield* Console.log(
				`verdicts not read or recorded: ${Inspectable.toStringUnknown(weighing.failure, 0)}`
			)
			return noVerdicts
		}
		const edits = editVerdictsOf(weighing.success)
		return { kills: killVerdictsOf(edits, weighing.success.killEditOf), edits }
	}).pipe(withNodeDigest)

/**
 * A weighed property as a landing may touch it (Footprint), named `id`, and whether a pass stands for it at its key
 * (standsAt, through `lookup`), asked only of one the landing touches (landingOf).
 */
const footprintOf = (weighing: Weighing, lookup: TraceLookup, one: Weighed, id: PropertyId) => ({
	id,
	files: one.closure.files,
	packages: Arr.isReadonlyArrayNonEmpty(one.closure.packages),
	stands: standsAt(weighing, lookup, one)
})

/**
 * What a repository's runs know each property does past its key (runner/run.ts Conduct), so a run gives each workers
 * of its conduct's kind (runner/run.ts Workers). `conductOf` answers what its last run did in windows of its own, and
 * `kept` keeps what a run's pools saw it do (noteOf): a note of its conduct, none where it did nothing past its key.
 * A note is one file `<home>/conduct/<SHA-256 of the property id>`, its conduct's name on its first line and why on the
 * next (an observer's observation), written whole by a rename and removed once a run of its property does nothing past
 * its key, which no verdict reads: it only places a property's cases, and deleting it at any time costs one run of the
 * property on a clean worker. A file there whose first line names no conduct is the cache's refusal. A property that observes or reads
 * only through a value another left in a module may lose its note and find it again, run after run.
 */
type Notes = Readonly<{
	conductOf: (id: PropertyId) => Effect.Effect<Conduct, VerdictCacheUnusable>
	kept: (id: PropertyId, seen: Observed) => Effect.Effect<void, VerdictCacheUnusable>
}>

/** A note's conduct, as its first line names it: any but clean, which no note states. */
const Noted = Schema.Literals(["observing", "spawning", "reading"])

/** A note (Notes): its conduct, and why. */
type Note = Readonly<{ conduct: typeof Noted.Type; why: string }>

/** The note each widest reader of a property's own windows' keyable reads makes (ReadBy): none where none read. */
const readerNotes: Readonly<Record<ReadBy, Option.Option<Note>>> = {
	none: Option.none(),
	process: Option.some({
		conduct: "reading",
		why: "its windows' keyable reads were made by its process"
	}),
	children: Option.some({
		conduct: "spawning",
		why: "its windows' keyable reads were made by its children"
	})
}

/**
 * The note of what a run's pools saw a property do in windows of its own (runner/pool.ts Observed): its first
 * observation; else its widest reader's (readerNotes); none where it did nothing past its key.
 */
const noteOf = (seen: Observed): Option.Option<Note> =>
	Option.match(seen.own, {
		onNone: () => readerNotes[seen.readBy],
		onSome: (observation) =>
			Option.some({ conduct: "observing", why: observationText(observation) })
	})

/** The refusal of the verdict cache's directory or file at `path`, by how the file system failed there. */
const unusable = (path: string) => (cause: unknown) => VerdictCacheUnusable.make({ path, cause })

/**
 * The notes under `home` (Notes): a property's one file under `conduct/`, its conduct read off its first line (Noted),
 * clean where there is none.
 */
export const notesAt = (home: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const digest = yield* Digest.Digest
		const directory = `${home}/conduct`
		const fileOf = (id: PropertyId) =>
			Effect.map(
				digest.digestHex(Digest.sha256, new TextEncoder().encode(id)),
				(hash) => `${directory}/${hash}`
			)
		const written = (file: string, note: Note) =>
			Effect.gen(function* () {
				yield* Effect.mapError(
					fs.makeDirectory(directory, { recursive: true }),
					unusable(directory)
				)
				yield* Effect.scoped(
					Effect.gen(function* () {
						const temporary = yield* Effect.mapError(
							fs.makeTempFileScoped({ directory, prefix: ".note-" }),
							unusable(directory)
						)
						yield* Effect.mapError(
							fs.writeFileString(temporary, `${note.conduct}\n${note.why}\n`),
							unusable(temporary)
						)
						yield* Effect.mapError(fs.rename(temporary, file), unusable(file))
					})
				)
			})
		return {
			conductOf: (id) =>
				Effect.gen(function* () {
					const file = yield* fileOf(id)
					const text = yield* fs.readFileString(file).pipe(
						Effect.asSome,
						Effect.catchReasons(
							"PlatformError",
							{ NotFound: () => Effect.succeedNone },
							(_, cause) => cause.pipe(unusable(file), Effect.fail)
						)
					)
					return yield* Option.match(text, {
						onNone: () => Effect.succeed<Conduct>("clean"),
						onSome: (note) =>
							Effect.mapError(
								Schema.decodeUnknownEffect(Noted)(Arr.headNonEmpty(Str.split("\n")(note))),
								unusable(file)
							)
					})
				}),
			kept: (id, seen) =>
				Effect.flatMap(fileOf(id), (file) =>
					Option.match(noteOf(seen), {
						onNone: () => Effect.mapError(fs.remove(file, { force: true }), unusable(file)),
						onSome: (note) => written(file, note)
					})
				)
		} satisfies Notes
	})

/**
 * Records the verdict of each property `outcome` ran that is weighed in `due` (by its identity), under its key: a pass when its run answers for its key (run.ts answersForItsKey) and every read of its trace
 * stands as its call saw it (traces.ts tracesWritten), its trace written before its record, so a record always has its
 * trace; a failure when its run does not answer for its key, which removes the pass its key held; and nothing where its
 * trace read a path that changed while it ran, which is said: that run answers neither way, so whatever its key held
 * stands. It keeps what each run saw its property do (Notes), so its next run takes workers of their kind. A
 * property the run never ran keeps nothing.
 */
const recorded = (
	weighing: Weighing,
	notes: Notes,
	due: ReadonlyMap<PropertyId, Weighed>,
	outcome: RunOutcome,
	postgres: string
) =>
	Effect.gen(function* () {
		const placed = yield* Effect.forEach(
			Arr.getSomes(
				Arr.map(outcome.properties, (ran) =>
					Option.map(Option.fromUndefinedOr(due.get(ran.id)), (one) => ({ one, ran }))
				)
			),
			({ one, ran }) =>
				Effect.map(verdictFileOf(weighing.verdicts, one.key), (place) => ({
					one,
					ran,
					record: place.file,
					answers: answersForItsKey(ran)
				}))
		)
		const changed = yield* tracesWritten(
			weighing.repository,
			weighing.verdicts,
			postgres,
			Arr.map(
				Arr.filter(placed, (each) => each.answers),
				(each) => ({ record: each.record, traces: each.ran.observed.traces })
			)
		)
		yield* Effect.forEach(
			placed,
			(each) =>
				Effect.andThen(
					each.answers
						? Option.match(Option.fromUndefinedOr(changed.get(each.record)), {
								onNone: () => weighing.cache.record(each.one.key, "passed"),
								onSome: (path) =>
									Console.log(
										`${each.one.found.id}: its pass is not kept, since ${path}, which its trace reads, changed while it ran; what its key held stands`
									)
							})
						: Effect.andThen(
								weighing.cache.record(each.one.key, "failed"),
								tracesRemoved(each.record)
							),
					notes.kept(each.one.found.id, each.ran.observed)
				),
			{ discard: true }
		)
	})

/**
 * That a run may keep verdicts in the cache's directory `verdicts`, known before anything runs: the directory made,
 * and a mark made in it and removed at once. A directory the run cannot make or write is the cache's refusal
 * (VerdictCacheUnusable), before the run spends anything it could not keep.
 */
export const verdictsWritable = (verdicts: string) =>
	Effect.scoped(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			yield* Effect.mapError(fs.makeDirectory(verdicts, { recursive: true }), unusable(verdicts))
			yield* Effect.mapError(
				fs.makeTempFileScoped({ directory: verdicts, prefix: ".run-" }),
				unusable(verdicts)
			)
		})
	)

/**
 * What stands of the PostgreSQL serving a run's clusters as the run begins (grounds.ts postgresSeen), which a pass's
 * connections to its members are weighed against at keep (runner/traces.ts tracesWritten); where none serves it (no
 * pg_config, no unit template), that, which nothing a later PostgreSQL stands as.
 */
const postgresAtStart = postgresSeen.pipe(
	Effect.exit,
	Effect.map((seen) =>
		Exit.isSuccess(seen) ? seen.value : "no PostgreSQL served the run as it began"
	)
)

/** A property `run` answers from the cache: its identity and its key, which holds a pass. */
type Cached = Readonly<{ id: PropertyId; key: VerdictKey }>

/** How a keyed run keeps the verdicts of what it ran (RunKeying's record). */
type Recording = (
	outcome: RunOutcome
) => Effect.Effect<
	void,
	VerdictCacheUnusable,
	FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
>

/**
 * How `toolchain-test run` reads and keeps the verdict cache (runner/cli.ts run). Keyed: each property loaded whose key
 * holds a pass is `cached`, answered without running; every other is `due` (runner/run.ts Due), on its key's seed and
 * in workers of what it is known to do past its key (Notes), and `record` keeps each verdict it ran under its key, and
 * its conduct. Unkeyed (a package in no git repository, a closure that will not hash, the
 * hasher's TypeScript not installed): every property runs, nothing is read or kept, and `why` says why.
 */
export type RunKeying =
	| Readonly<{
			kind: "keyed"
			cached: ReadonlyArray<Cached>
			due: ReadonlyArray<Pending>
			record: Recording
			sharing: Sharing
	  }>
	| Readonly<{ kind: "unkeyed"; why: string }>

/**
 * A property a keyed run is due to run: as the run runs it (runner/run.ts Due: its identity, seed and conduct), the name
 * of its claim (runner/claims.ts: `<repository key>/<SHA-256 of its verdict key's record>`), and its weighing, by which
 * its key is weighed again.
 */
export type Pending = Readonly<{ due: Due; claim: string; weighed: Weighed }>

/**
 * How a keyed run shares a due property's verdict with the machine's concurrent runs (runner/claims.ts), one property
 * at a time: `claimed` claims its key for the enclosing scope, true where this run took it (the property is its own to
 * run) and false where another run holds it, a property known to observe past its key (its conduct, run.ts Conduct) its
 * own without a claim, since no run keeps its verdict for another to answer from; `holder` is the wait for the release
 * of the claim another run holds on its key, none where no run holds it (nor for such a property); `reweighed` weighs it
 * again, through a fresh trace lookup, true where a pass now stands for it (standsAt).
 */
type Sharing = Readonly<{
	claimed: (pending: Pending) => Effect.Effect<boolean, never, Scope.Scope>
	holder: (pending: Pending) => Effect.Effect<Option.Option<Effect.Effect<void>>>
	reweighed: (
		pending: Pending
	) => Effect.Effect<
		boolean,
		VerdictCacheUnusable,
		FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
	>
}>

/**
 * The run keying of the properties `selected` names in the package at `root` (RunKeying), its seeds `seeding`'s: each
 * property weighed (its joint closure, the run's grounds and its seed), its key read; a record the cache refuses as
 * corrupt is said and its property runs. That the cache is writable (verdictsWritable) is known once what is due is known,
 * before any of it runs, and only when something is: a run answered wholly from the cache writes nothing.
 */
export const runKeyingAt = (root: string, selected: ReadonlyArray<string>, seeding: Seeding) =>
	Effect.gen(function* () {
		const grounds = yield* groundsOf(root)
		const weighing = yield* repositoryIn(root, grounds).pipe(
			Effect.flatMap((repository) =>
				Effect.flatMap(weighingOf(repository), (weighed) =>
					Effect.map(
						namedSearchesOf(weighed, grounds.packageRoot, selected, seeding),
						({ searched }) => ({ weighed, searched })
					)
				)
			),
			Effect.result
		)
		if (Result.isFailure(weighing)) {
			if (weighing.failure._tag === "LoadFailed") {
				return yield* weighing.failure
			}
			return {
				kind: "unkeyed",
				why: Inspectable.toStringUnknown(weighing.failure, 0)
			} satisfies RunKeying
		}
		const { weighed, searched } = weighing.success
		const notes = yield* notesAt(weighed.home)
		const digest = yield* Digest.Digest
		const lookup = traceLookupOf(weighed.repository, weighed.verdicts)
		const answered = yield* Effect.forEach(searched, (one) =>
			Effect.map(standsAt(weighed, lookup, one), (passed) => ({ one, passed }))
		)
		const unanswered = Arr.filterMap(answered, ({ one, passed }) =>
			passed ? Result.failVoid : Result.succeed(one)
		)
		const repositoryKey = Arr.lastNonEmpty(Str.split("/")(weighed.home))
		const due = yield* Effect.forEach(unanswered, (one) =>
			Effect.gen(function* () {
				const conduct = yield* notes.conductOf(one.found.id)
				const placed = yield* verdictFileOf(weighed.verdicts, one.key)
				const hash = Str.replace(".json", "")(Arr.lastNonEmpty(Str.split("/")(placed.file)))
				return {
					due: { id: one.found.id, seed: one.seed, conduct },
					claim: `${repositoryKey}/${hash}`,
					weighed: one
				} satisfies Pending
			})
		)
		const sharing: Sharing = {
			claimed: (one) =>
				one.due.conduct === "observing" ? Effect.succeed(true) : claimed(one.claim),
			holder: (one) => (one.due.conduct === "observing" ? Effect.succeedNone : holderOf(one.claim)),
			reweighed: (one) =>
				standsAt(weighed, traceLookupOf(weighed.repository, weighed.verdicts), one.weighed).pipe(
					Effect.provideService(Digest.Digest, digest)
				)
		}
		const byId: ReadonlyMap<PropertyId, Weighed> = new Map(
			Arr.map(unanswered, (one) => [one.found.id, one] as const)
		)
		const record = Arr.isReadonlyArrayNonEmpty(unanswered)
			? Effect.gen(function* () {
					yield* verdictsWritable(weighed.verdicts)
					const postgres = yield* postgresAtStart
					return (outcome: RunOutcome) =>
						recorded(weighed, notes, byId, outcome, postgres).pipe(
							Effect.provideService(Digest.Digest, digest)
						)
				})
			: Effect.succeed<Recording>(() => Effect.void)

		return {
			kind: "keyed",
			cached: Arr.filterMap(answered, ({ one, passed }) =>
				passed ? Result.succeed({ id: one.found.id, key: one.key }) : Result.failVoid
			),
			due,
			record: yield* record,
			sharing
		} satisfies RunKeying
	}).pipe(withNodeDigest)

/**
 * `verified <ref>` in the package at `root`, the push gate of a repository whose gate runs no property itself (grizzle's,
 * whose database properties run only in the machine's one database job): every property of the package's runner and of
 * every runner nested in it (load.ts runnersAt, a nested one's named from the package's root) the landing touched since
 * `<ref>` (touchedBy: a file of its closure, or the lockfile its closure reads) must carry a green verdict at what it
 * lands: a pass its verdict key holds whose trace reads alike now (standsAt: every file, directory, link and PostgreSQL
 * its workers read at run time, which no key holds), the pass `toolchain-test run` would answer it with, which a run
 * records wherever the repository's clones run it (the cache is the repository's, cache.ts). Only a touched property's
 * pass is read, through one trace lookup for every runner. It runs nothing: 1, naming each touched property no pass
 * stands for, so a landing never carries a property that did not run at what it lands, as grizzle's write/instants did
 * from c79ffa503 on, its clock query a syntax error no run had read.
 */
export const verified = (root: string, args: ReadonlyArray<string>) =>
	Effect.scoped(
		Effect.gen(function* () {
			const [ref, ...extra] = args
			if (ref === undefined || Arr.isReadonlyArrayNonEmpty(extra)) {
				return yield* AffectedRefused.make({
					message:
						"verified takes one ref, what the landing is weighed against: toolchain-test verified <ref>"
				})
			}
			const grounds = yield* groundsOf(root)
			const repository = yield* repositoryIn(root, grounds)
			const base = yield* gitLine(
				repository,
				["rev-parse", "--verify", "--quiet", `${ref}^{tree}`],
				`${ref} names no commit or tree`
			)
			const changed = yield* changedSince(repository, base)
			const weighing = yield* weighingOf(repository)
			const searchedAt = (runnerRoot: string) =>
				Effect.map(
					namedSearchesOf(weighing, runnerRoot, [], { kind: "derived" }),
					({ searched }) => searched
				)
			const own = yield* searchedAt(grounds.packageRoot)
			const runners = yield* runnersAt(grounds.packageRoot)
			const nested = yield* Effect.forEach(runners, (runner) =>
				Effect.map(searchedAt(`${grounds.packageRoot}/${runner}`), (searched) => ({
					runner,
					searched
				}))
			)
			const lookup = traceLookupOf(repository, weighing.verdicts)
			const properties = [
				...Arr.map(own, (one) => footprintOf(weighing, lookup, one, one.found.id)),
				...Arr.flatMap(nested, ({ runner, searched }) =>
					Arr.map(searched, (one) =>
						footprintOf(weighing, lookup, one, PropertyId(`${runner}/${one.found.id}`))
					)
				)
			]
			const { touched, unverified } = yield* landingOf(changed, properties, (one) => one.stands)
			yield* Console.log(
				Arr.join(
					[
						...Arr.map(
							unverified,
							(one) =>
								`${one.id}: UNVERIFIED: the landing touches it and no pass stands for it at what it lands (none at its key, or one whose trace no longer reads alike)`
						),
						`${String(touched.length)} of ${counted(properties.length, "property", "properties")} touched since ${ref}: ${counted(touched.length - unverified.length, "carries a green verdict at what it lands", "carry a green verdict at what they land")}, ${counted(unverified.length, "does not", "do not")}${Arr.isReadonlyArrayNonEmpty(unverified) ? `; run them first: toolchain-test run, a database property in the machine's database job` : ""}`
					],
					"\n"
				)
			)
			return Arr.isReadonlyArrayNonEmpty(unverified) ? 1 : 0
		})
	).pipe(withNodeDigest)

/**
 * The repository files each of `modules` (paths from the package root at `root`) imports, itself and every module it
 * reaches by any import, under no export condition but Node's: what a foreign test command's module runs of the
 * repository's code, which another runner transforms as it loads, so no coverage offset of it is the file's own.
 */
export const importClosuresAt = (root: string, modules: ReadonlyArray<string>) =>
	Effect.scoped(
		Effect.gen(function* () {
			const grounds = yield* groundsOf(root)
			const repository = yield* repositoryIn(root, grounds)
			const tree = yield* workingTree(repository)
			const paths = yield* Effect.forEach(modules, (module) =>
				Effect.map(
					underRepository(repository, `${grounds.packageRoot}/${module}`),
					(path) => [module, path] as const
				)
			)
			const closures = yield* closuresOf({
				tree,
				conditions: [],
				runtime: process.version,
				roots: Arr.map(paths, ([, path]) => path)
			}).pipe(withSyntax)
			const files = yield* Effect.forEach(paths, ([module, path]) =>
				Effect.map(
					closureAt(closures, path),
					(closure): readonly [string, ReadonlyArray<string>] => [module, closure.files]
				)
			)
			return new Map(files)
		})
	).pipe(withNodeDigest)
