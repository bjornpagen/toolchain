import { regex } from "arkregex"
import { Array as Arr, Config, Effect, FileSystem, Option, Order, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { type ContentHash, contentHashOf } from "#runner/closure.ts"
import type { RunnerConfig } from "#runner/config.ts"
import { workerEnvironmentOf, workerEnvironmentText } from "#runner/environment.ts"
import type { ReadStanding } from "#runner/traces.ts"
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

/** When something last changed, in milliseconds since the epoch, and the path of what changed then. */
type Changed = Readonly<{ at: number; where: string }>

/** Changes by when they were made, so the latest of them is their max (the first of those made at once). */
const byWhen = Order.mapInput(Order.Number, (changed: Changed) => changed.at)

/** When the file system entry `info` at `where` last changed: its modification time, the epoch where it states none. */
const changeAt = (where: string, info: FileSystem.File.Info): Changed => ({
	at: info.mtime.pipe(
		Option.map((at) => at.getTime()),
		Option.getOrElse(() => 0)
	),
	where
})

/**
 * The digest of the tree at `directory`: each file's path and the SHA-256 of its bytes (filesUnder), so two trees
 * digest alike exactly when they hold the same files with the same bytes; and when it last changed: its latest file's
 * modification time, in milliseconds, and that file's path (the directory's own, at the epoch, where it holds none).
 */
const treeStandingOf = (directory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const files = yield* filesUnder(directory)
		const entries = yield* Effect.forEach(files, (file) =>
			Effect.gen(function* () {
				const path = `${directory}/${file}`
				const hash = yield* fs.readFile(path).pipe(Effect.orDie, Effect.flatMap(contentHashOf))
				const info = yield* Effect.orDie(fs.stat(path))
				return { file, hash, changed: changeAt(path, info) }
			})
		)
		const digest = yield* listDigestOf(Arr.map(entries, (one) => [one.file, one.hash] as const))
		return {
			digest,
			changed: Arr.max(
				Arr.prepend(
					Arr.map(entries, (one) => one.changed),
					{ at: 0, where: directory }
				),
				byWhen
			)
		}
	})

/**
 * The toolchain that runs a verdict: the digest of the runner's own package (this module's, two directories up), every
 * file of it as it stands, its runner, its search and its budgets (runner/limits.ts) among them, whatever loads them:
 * the toolchain's commit, read from its files, so a toolchain moved, or edited in the working tree, keys anew.
 */
const toolchainDigest = FileSystem.FileSystem.pipe(
	Effect.flatMap((fs) => Effect.orDie(fs.realPath(`${import.meta.dirname}/../..`))),
	Effect.flatMap(treeStandingOf),
	Effect.map((standing) => standing.digest)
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

/**
 * The PostgreSQL a run's clusters are served by, as a property that connects to a member reads it (a KeyedRead of kind
 * `postgres`, runner/traces.ts): the digest of the installation the workbench's units run (the directory above `pg_config --bindir`, its programs,
 * libraries and shared files, every byte), of the workbench's unit template (`systemctl --user cat postgres@.service`,
 * its drop-ins among it) and of each file or directory its lines name under the account's home (its cluster script and
 * configuration files, %h read as the home), so another build, version or cluster configuration keys anew; changed when
 * the latest file of them changed, which it names where the read no longer stands, since the read's path is empty.
 */
export const postgresStanding = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const printed = yield* outputOf("pg_config", ["--bindir"])
	const bin = Str.trim(printed)
	const installation = yield* treeStandingOf(Arr.join(Arr.dropRight(Str.split("/")(bin), 1), "/"))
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
					return Option.some([path, yield* treeStandingOf(path)] as const)
				case "file": {
					const digest = yield* fs.readFile(path).pipe(Effect.orDie, Effect.flatMap(contentHashOf))
					return Option.some([path, { digest, changed: changeAt(path, info.value) }] as const)
				}
				case "none":
					return Option.none()
			}
		})
	)
	const unitHash = yield* contentHashOf(new TextEncoder().encode(unit))
	const digest = yield* listDigestOf([
		["installation", installation.digest],
		["postgres@.service", unitHash],
		...Arr.getSomes(
			Arr.map(
				configured,
				Option.map(([path, standing]) => [path, standing.digest] as const)
			)
		)
	])
	const changed = Arr.max(
		Arr.prepend(
			Arr.getSomes(
				Arr.map(
					configured,
					Option.map(([, standing]) => standing.changed)
				)
			),
			installation.changed
		),
		byWhen
	)
	return {
		standing: { digest, there: { kind: "present", changed: Option.some(changed.at) } },
		named: `the PostgreSQL serving the run's clusters (${changed.where})`
	} satisfies ReadStanding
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
