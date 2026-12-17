import { regex } from "arkregex"
import { Array as Arr, Config, Effect, FileSystem, Option, Order, String as Str } from "effect"
import type { Digest } from "effect/crypto"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { type ContentHash, contentHashOf } from "#runner/closure.ts"
import type { RunnerConfig } from "#runner/config.ts"
import { workerEnvironmentOf, workerEnvironmentText } from "#runner/environment.ts"
import { NODE_SEEING, seenOf } from "#runner/intercept.ts"
import type { Standing } from "#traces.ts"
import { allowanceVariable, processors } from "#workers.ts"

/**
 * What every verdict key of a run holds beside its property's own (runner/cache.ts VerdictKey): the toolchain that
 * runs it and the environment its workers are given, each read once a run, in the runner's own process, as a digest of
 * what a property can observe of it.
 */
export type KeyGrounds = Readonly<{
	toolchain: ContentHash
	environment: ContentHash
}>

/**
 * The directories of a package of the toolchain that hold no file of it: what its repository's .gitignore names (an
 * install, a build, the tools' caches and run output), which no process of a run loads as the toolchain.
 */
const UNSHIPPED = ["node_modules", "dist", ".turbo", ".fallow", ".vitest", "out"] as const

/**
 * What a digest takes of a file system entry, by its type as stat reads it (following a link to what it names): a
 * directory's files, a file's bytes, and nothing of a device, a socket or a FIFO, which hold no content to load.
 */
const ENTRY_ROLES: Readonly<Record<FileSystem.File.Type, "directory" | "file" | "none">> = {
	File: "file",
	Directory: "directory",
	SymbolicLink: "none",
	BlockDevice: "none",
	CharacterDevice: "none",
	FIFO: "none",
	Socket: "none",
	Unknown: "none"
}

/** Whitespace, which separates the words of a unit's lines. */
const WHITESPACE = regex("\\s+")

/** The digest of a list of named digests: a line `<name>\0<digest>` each, in the order given. */
const listDigestOf = (entries: ReadonlyArray<readonly [name: string, digest: string]>) =>
	contentHashOf(
		new TextEncoder().encode(
			Arr.join(
				Arr.map(entries, ([name, digest]) => `${name}\0${digest}\n`),
				""
			)
		)
	)

/**
 * Every file under `directory`, by its path from it, sorted, each directory UNSHIPPED names passed over: what a tree's
 * digest covers. A link is followed as Node follows it.
 */
const filesUnder = (
	directory: string
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const walk = (
			relative: string
		): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem> =>
			Effect.gen(function* () {
				const here = relative === "" ? directory : `${directory}/${relative}`
				const names = yield* Effect.orDie(fs.readDirectory(here))
				const nested = yield* Effect.forEach(Arr.sort(names, Order.String), (name) =>
					Effect.gen(function* () {
						const path = relative === "" ? name : `${relative}/${name}`
						const info = yield* Effect.orDie(fs.stat(`${directory}/${path}`))
						switch (ENTRY_ROLES[info.type]) {
							case "directory":
								return Arr.contains(UNSHIPPED, name) ? [] : yield* walk(path)
							case "file":
								return [path]
							case "none":
								return []
						}
					})
				)
				return Arr.flatten(nested)
			})
		return yield* walk("")
	})

/** How a digest takes one file at its path: the SHA-256 of its bytes, or what stands there (intercept.ts seenOf). */
type FileTaken = (
	path: string
) => Effect.Effect<string, never, FileSystem.FileSystem | Digest.Digest>

/** A file taken by the SHA-256 of its bytes. */
const bytesOf: FileTaken = (path) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.readFile(path).pipe(Effect.orDie, Effect.flatMap(contentHashOf))
	)

/** A file taken by what stands at its path (intercept.ts seenOf: its device, inode, length and modification). */
const seenFileOf: FileTaken = (path) => Effect.sync(() => seenOf(NODE_SEEING, "file", path))

/**
 * The digest of the tree at `directory`, each file taken by `taken`: each file's path and what it takes of it
 * (filesUnder), so two trees digest alike exactly when they hold the same files taken alike.
 */
const treeDigestOf = (directory: string, taken: FileTaken) =>
	Effect.gen(function* () {
		const files = yield* filesUnder(directory)
		const entries = yield* Effect.forEach(files, (file) =>
			Effect.map(taken(`${directory}/${file}`), (hash) => [file, hash] as const)
		)
		return yield* listDigestOf(entries)
	})

/**
 * The toolchain that runs a verdict: the digest of the runner's own package (this module's, two directories up), every
 * file of it as it stands, its runner, its search and its budgets (runner/limits.ts) among them, whatever loads them:
 * the toolchain's commit, read from its files, so a toolchain moved, or edited in the working tree, keys anew.
 */
const toolchainDigest = FileSystem.FileSystem.pipe(
	Effect.flatMap((fs) => Effect.orDie(fs.realPath(`${import.meta.dirname}/../..`))),
	Effect.flatMap((root) => treeDigestOf(root, bytesOf))
)

/**
 * The environment a run's workers are given, as the verdict key holds it: the digest of each variable the pool gives
 * them (runner/environment.ts, the runner config's among them) and the run's CPU allowance, which every worker is
 * given. The compile cache's directory, which the pool gives a worker too, is none of it: it names the package root's
 * cache, a function of the checkout's path, and Node's compile cache changes no module's meaning.
 */
const environmentDigestOf = (config: RunnerConfig) =>
	contentHashOf(
		new TextEncoder().encode(
			workerEnvironmentText({
				...workerEnvironmentOf(config.environment, process.env),
				[allowanceVariable]: `${processors}`
			})
		)
	)

/** A program's standard output when it exits 0, and its failure, said, otherwise. */
const outputOf = (command: string, args: ReadonlyArray<string>) =>
	Effect.scoped(
		Effect.gen(function* () {
			const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
			return yield* Effect.orDie(
				spawner.string(ChildProcess.make(command, args, { stderr: "ignore" }))
			)
		})
	)

/** Shared system/Homebrew prefixes that must never be hashed whole as a PostgreSQL installation root. */
const SHARED_PREFIXES: ReadonlySet<string> = new Set([
	"",
	"/",
	"/usr",
	"/usr/local",
	"/opt/homebrew",
	"/opt/local"
])

/** Resolves the PostgreSQL binary directory for `postgresTaken` (honoring TOOLCHAIN_PG_BIN, PG_BIN, PATH, and macOS PG 19). */
const postgresBinForGrounds = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const primary = yield* Config.String("TOOLCHAIN_PG_BIN").pipe(Config.option, Effect.orDie)
	const fallback = yield* Config.String("PG_BIN").pipe(Config.option, Effect.orDie)
	const envOverride = primary.pipe(
		Option.map(Str.trim),
		Option.filter(Str.isNonEmpty),
		Option.orElse(() => fallback.pipe(Option.map(Str.trim), Option.filter(Str.isNonEmpty)))
	)
	if (Option.isSome(envOverride)) {
		return envOverride.value
	}
	const fromPath = yield* Effect.option(outputOf("pg_config", ["--bindir"]))
	if (Option.isSome(fromPath) && Str.startsWith("/")(Str.trim(fromPath.value))) {
		if (process.platform !== "darwin") {
			return Str.trim(fromPath.value)
		}
		const pathVersion = yield* Effect.option(outputOf("pg_config", ["--version"]))
		if (Option.isSome(pathVersion) && Str.includes(" 19")(pathVersion.value)) {
			return Str.trim(fromPath.value)
		}
	}
	const home = yield* Config.String("HOME").pipe(Config.withDefault(""), Effect.orDie)
	const localRoot = `${home}/.local/opt/postgresql`
	const localEntries = yield* fs
		.readDirectory(localRoot)
		.pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
	const localPg19 = Arr.map(
		Arr.sort(
			Arr.filter(localEntries, (name) => Str.startsWith("19.")(name) || name === "19"),
			Order.flip(Order.String)
		),
		(name) => `${localRoot}/${name}/bin`
	)
	const candidates =
		process.platform === "darwin"
			? [
					"/opt/homebrew/opt/postgresql@19/bin",
					"/usr/local/opt/postgresql@19/bin",
					"/Applications/Postgres.app/Contents/Versions/19/bin",
					...localPg19
				]
			: [...localPg19, "/usr/lib/postgresql/19/bin"]
	for (const candidate of candidates) {
		if (yield* Effect.orElseSucceed(fs.exists(`${candidate}/postgres`), () => false)) {
			return candidate
		}
	}
	if (Option.isSome(fromPath) && Str.startsWith("/")(Str.trim(fromPath.value))) {
		return Str.trim(fromPath.value)
	}
	return yield* Effect.map(outputOf("pg_config", ["--bindir"]), Str.trim)
})

/**
 * The PostgreSQL a run's clusters are served by, each file of it taken by `taken`: the digest of the installation the
 * workbench's units run (the dedicated directory above `realpath(bindir)`, or only `--bindir`/`--pkglibdir`/`--sharedir`
 * when binaries live directly inside a shared prefix such as `/opt/homebrew` or `/usr/local`), of the workbench's unit
 * template (`systemctl --user cat postgres@.service`, its drop-ins among it) on Linux, and of each file or directory
 * its lines name under the account's home.
 */
const postgresTaken = (taken: FileTaken) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const rawBin = yield* postgresBinForGrounds
		const bin = yield* Effect.orElseSucceed(fs.realPath(rawBin), () => rawBin)
		const prefix = Arr.join(Arr.dropRight(Str.split("/")(bin), 1), "/")
		let installation: ContentHash
		if (SHARED_PREFIXES.has(prefix)) {
			const pgConfig = `${bin}/pg_config`
			const pkglibdir = yield* Effect.option(outputOf(pgConfig, ["--pkglibdir"]))
			const sharedir = yield* Effect.option(outputOf(pgConfig, ["--sharedir"]))
			const dirs = Arr.dedupe(
				Arr.filter(
					[
						bin,
						...pkglibdir.pipe(Option.map(Str.trim), Option.toArray),
						...sharedir.pipe(Option.map(Str.trim), Option.toArray)
					],
					(dir) => Str.startsWith("/")(dir) && !SHARED_PREFIXES.has(dir)
				)
			)
			const entries = yield* Effect.forEach(Arr.sort(dirs, Order.String), (dir) =>
				Effect.map(treeDigestOf(dir, taken), (hash) => [dir, hash] as const)
			)
			installation = yield* listDigestOf(entries)
		} else {
			installation = yield* treeDigestOf(prefix, taken)
		}
		if (process.platform !== "linux") {
			return yield* listDigestOf([["installation", installation]])
		}
		const unit = yield* outputOf("systemctl", ["--user", "cat", "postgres@.service"])
		const home = yield* Effect.orDie(Config.String("HOME"))
		const named = Arr.dedupe(
			Arr.filter(
				Arr.flatMap(Str.split(WHITESPACE)(Str.replaceAll("%h", home)(unit)), (word) =>
					Str.split("=")(word)
				),
				(word) => Str.startsWith(`${home}/`)(word)
			)
		)
		const configured = yield* Effect.forEach(Arr.sort(named, Order.String), (path) =>
			Effect.gen(function* () {
				const info = yield* Effect.option(fs.stat(path))
				if (Option.isNone(info)) {
					return Option.none()
				}
				switch (ENTRY_ROLES[info.value.type]) {
					case "directory":
						return Option.some([path, yield* treeDigestOf(path, taken)] as const)
					case "file":
						return Option.some([path, yield* taken(path)] as const)
					case "none":
						return Option.none()
				}
			})
		)
		const unitHash = yield* contentHashOf(new TextEncoder().encode(unit))
		const digest = yield* listDigestOf([
			["installation", installation],
			["postgres@.service", unitHash],
			...Arr.getSomes(configured)
		])
		return digest
	})

/**
 * What stands of the PostgreSQL a run's clusters are served by (postgresTaken), each file taken by what stands at its
 * path (intercept.ts seenOf): taken as a run starts, and again at keep, so a property's connection to a member stands
 * exactly while the installation and the cluster's configuration are what they were when the run began, with no clock.
 */
export const postgresSeen = postgresTaken(seenFileOf)

/**
 * The PostgreSQL a run's clusters are served by, as a property that connects to a member reads it (a KeyedRead of kind
 * `postgres`, runner/traces.ts): every byte of it (postgresTaken), so another build, version or cluster configuration
 * keys anew; and what stands of it now (postgresSeen).
 */
export const postgresStanding = Effect.gen(function* () {
	const digest = yield* postgresTaken(bytesOf)
	const seen = yield* postgresSeen
	return { kind: "present", digest, seen } satisfies Standing
})

/**
 * The grounds of a command's verdict keys (KeyGrounds) under a runner config: the toolchain's digest, read once, and the
 * config's workers' environment's, so a command that weighs several runners' properties hashes the toolchain once.
 */
export const keyGroundsOf = Effect.gen(function* () {
	const toolchain = yield* toolchainDigest
	return (config: RunnerConfig) =>
		Effect.gen(function* () {
			const environment = yield* environmentDigestOf(config)
			return { toolchain, environment } satisfies KeyGrounds
		})
})
