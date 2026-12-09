import {
	Array as Arr,
	Effect,
	FileSystem,
	Path,
	Record,
	Result,
	Schema,
	Stream,
	String as Str
} from "effect"
import type { ChildProcessSpawner } from "effect/process"
import { type DevtoolFailure, failureFrom } from "#shared/devtool.ts"
import { gitReadIn, lsFilesIn, type Submodule, submodulesUnder } from "#shared/git.ts"

/**
 * The submodules' key: the state of every submodule a repository's index records, at any depth, which toolchain-turbo
 * hands every turbo task as TOOLCHAIN_SUBMODULES (turbo.ts) and turbo.json's globalEnv lists (workspace/turbo-key.ts),
 * so every task's hash holds it. turbo hashes a task by its package's files and its dependencies' hashes, and a task
 * whose tool or configuration lives in a submodule names none of the submodule's files: each consumer's package
 * typecheck runs toolchain-typecheck, vendor/toolchain/packages/devtools/src/tool-typecheck.ts, over a tsconfig that
 * extends the toolchain's base, so grizzle's @bjornpagen/grizzle#typecheck hashed alike with vendor/toolchain checked
 * out at 436562a, at bd9e715, with a file of its own edited and with an untracked file in it (turbo 2.11.14's dry run,
 * 2026-12-09), and a run after a bump replayed the pass the toolchain of the commit before had given.
 */

/** The variable toolchain-turbo hands every task the key in, which turbo.json's globalEnv lists. */
export const SUBMODULE_KEY = "TOOLCHAIN_SUBMODULES"

/** node:crypto, whose SHA-256 digests a checkout's changes. */
const crypto = process.getBuiltinModule("node:crypto")

/** What a stream of bytes carries, read as it comes: how many bytes, and their SHA-256 in hex. */
type Digested = Readonly<{ size: number; digest: string }>

const digestedOf = <E, R>(bytes: Stream.Stream<Uint8Array, E, R>): Effect.Effect<Digested, E, R> =>
	bytes.pipe(
		Stream.runFold(
			() => ({ size: 0, hash: crypto.createHash("sha256") }),
			(read, chunk) => ({ size: read.size + chunk.length, hash: read.hash.update(chunk) })
		),
		Effect.map(({ size, hash }) => ({ size, digest: hash.digest("hex") }))
	)

/**
 * The changes of a checkout's own files from its HEAD, alike whatever the repository's configuration says of a diff:
 * the diff of HEAD to the working tree (what is staged and what is not alike), whose `index` line names each changed
 * file's objects by their full ids, the working tree's as git hashes its bytes, so a binary file's change, which the
 * diff states as "Binary files differ", is read by its bytes as a text file's is; no rename found, no color, no
 * external diff or text conversion, and each submodule of its own left to its own entry of the key.
 * `--no-optional-locks` takes no lock of the index, which a diff would refresh.
 */
const CHANGES = [
	"--no-optional-locks",
	"diff",
	"HEAD",
	"--full-index",
	"--no-renames",
	"--no-color",
	"--no-ext-diff",
	"--no-textconv",
	"--ignore-submodules=all"
] as const

/**
 * What the key reads of a path no commit of the checkout at `directory` records and its ignore rules leave in, by the
 * path, its kind and what it holds, a NUL between each: a nested repository's directory (a path ending in "/", as git
 * lists one) by its name alone, a symbolic link by its text, any other file by its bytes' SHA-256.
 */
const untrackedOf = (
	directory: string,
	relative: string
): Effect.Effect<string, DevtoolFailure, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = `${directory}/${relative}`
		if (Str.endsWith("/")(relative)) {
			return `${relative}\0directory\0`
		}
		const link = yield* Effect.result(fs.readLink(path))
		if (Result.isSuccess(link)) {
			return `${relative}\0link\0${link.success}`
		}
		const bytes = yield* digestedOf(fs.stream(path)).pipe(
			Effect.mapError(failureFrom(`${path} could not be read`))
		)
		return `${relative}\0file\0${bytes.digest}`
	})

/**
 * A checkout's files as the key states them, the checkout at `directory` at its HEAD: none where they are HEAD's (no
 * change of a file HEAD records and no untracked file its ignore rules leave in), else the SHA-256 of its changes
 * (CHANGES' diff, by its own SHA-256) and each untracked path it holds (untrackedOf), a NUL between each, in git's order.
 */
const changesOf = (
	directory: string
): Effect.Effect<
	ReadonlyArray<string>,
	DevtoolFailure,
	FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const diff = yield* gitReadIn(directory, CHANGES, `The changes of ${directory}`, digestedOf)
		const untracked = yield* lsFilesIn(directory, ["--others", "--exclude-standard", "-z"])
		if (diff.size === 0 && !Arr.isReadonlyArrayNonEmpty(untracked)) {
			return []
		}
		const records = yield* Effect.forEach(untracked, (relative) => untrackedOf(directory, relative))
		return [
			crypto
				.createHash("sha256")
				.update(Arr.join([`diff\0${diff.digest}`, ...records], "\0"))
				.digest("hex")
		]
	})

/**
 * A submodule's state as the key states it: `missing` where its directory is gone, `unchecked` where it holds no
 * repository of its own, its HEAD's commit where its files are that commit's, and the commit, `+` and the digest of its
 * changes (changesOf) where they are not.
 */
const stateOf = (
	root: string,
	submodule: Submodule
): Effect.Effect<
	string,
	DevtoolFailure,
	FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> => {
	const { checkout } = submodule
	return checkout.kind === "at"
		? Effect.map(changesOf(`${root}/${submodule.path}`), (changes) =>
				Arr.join([checkout.head, ...changes], "+")
			)
		: Effect.succeed(checkout.kind)
}

/** Every submodule of `submodules` and, after each checked out, its own, depth first, in the index's order. */
const flattened = (submodules: ReadonlyArray<Submodule>): ReadonlyArray<Submodule> =>
	Arr.flatMap(submodules, (submodule) => [
		submodule,
		...(submodule.checkout.kind === "at" ? flattened(submodule.checkout.submodules) : [])
	])

/** Whether git finds a repository from `directory`: it or a directory above it holds a `.git`. */
const inRepository = (
	directory: string
): Effect.Effect<boolean, DevtoolFailure, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		const marker = `${directory}/.git`
		if (
			yield* fs.exists(marker).pipe(Effect.mapError(failureFrom(`${marker} could not be read`)))
		) {
			return true
		}
		const parent = path.dirname(directory)
		return parent === directory ? false : yield* inRepository(parent)
	})

/** The key's text: JSON of each submodule's path from the root and its state. */
const KeyText = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))

/**
 * The submodules' key of the repository at `root`: JSON of an object holding, for every submodule its index records at
 * any depth (git.ts submodulesUnder), its path from the root and its state (stateOf), each submodule before its own,
 * in the index's order; `{}` where the index records none, and where git finds no repository from the root, whose
 * files turbo hashes itself, every one of them. A submodule's state changes with its checkout and its files, and no
 * edit of the root's own files, nor a file a submodule's ignore rules leave out, changes it.
 */
export const submoduleKeyUnder = (
	root: string
): Effect.Effect<
	string,
	DevtoolFailure,
	FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const held = yield* inRepository(root)
		const submodules = held ? yield* submodulesUnder(root) : []
		const states = yield* Effect.forEach(flattened(submodules), (submodule) =>
			Effect.map(stateOf(root, submodule), (state) => [submodule.path, state] as const)
		)
		return yield* Schema.encodeEffect(KeyText)(Record.fromEntries(states)).pipe(
			Effect.mapError(failureFrom(`The submodules' key of ${root} has no JSON text`))
		)
	})
