import { Array as Arr, Effect, FileSystem, Order, Stream, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { DevtoolFailure } from "#shared/devtool.ts"
import { vendoredDestsUnder } from "#shared/vendored.ts"

const inspectionFailure = (subject: string) => (cause: unknown) =>
	DevtoolFailure.make({ detail: `${subject} could not be read`, cause })

/**
 * The paths .gitmodules under a directory names: each holds another repository's files, not this one's. A directory
 * with no .gitmodules has none.
 */
const submodulePathsUnder = Effect.fn("submodulePathsUnder")(function* (directory: string) {
	const fs = yield* FileSystem.FileSystem
	const manifest = `${directory}/.gitmodules`
	const present = yield* fs.exists(manifest).pipe(Effect.mapError(inspectionFailure(manifest)))
	if (!present) {
		return []
	}
	const text = yield* fs.readFileString(manifest).pipe(Effect.mapError(inspectionFailure(manifest)))
	return Arr.flatMap(Str.split("\n")(text), (line) => {
		const [key, ...value] = Str.split("=")(line)
		return Str.trim(key) === "path" && value.length > 0
			? [`${directory}/${Str.trim(Arr.join(value, "="))}`]
			: []
	})
})

/**
 * The paths under a directory that hold another repository's files, not this one's, by either way a repository
 * vendors: each submodule .gitmodules names, and each tree vendor/VENDORED.json lists (shared/vendored.ts), whose files
 * are plain files of the directory's own tree, which every check here takes as it takes a submodule's. A directory with
 * neither has none.
 */
const foreignPathsUnder = Effect.fn("foreignPathsUnder")(function* (directory: string) {
	const submodules = yield* submodulePathsUnder(directory)
	const snapshots = yield* vendoredDestsUnder(directory)
	return [...submodules, ...snapshots]
})

/** Whether a file is a submodule's, one of `submodules` (absolute paths) or under one. */
const inSubmodule =
	(submodules: ReadonlyArray<string>) =>
	(file: string): boolean =>
		Arr.some(submodules, (path) => file === path || Str.startsWith(`${path}/`)(file))

/** The records `git <command> <options>` prints in `directory`, each ended by NUL (`-z`, which `options` pass), in its
 * order. */
const recordsIn = Effect.fn("recordsIn")(function* (
	directory: string,
	command: "ls-files" | "diff-files",
	options: ReadonlyArray<string>
) {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const spawned = ChildProcess.make("git", [command, ...options], { cwd: directory })
	const [output, exitCode] = yield* spawner.spawn(spawned).pipe(
		Effect.flatMap((handle) =>
			Effect.all([handle.stdout.pipe(Stream.decodeText, Stream.mkString), handle.exitCode], {
				concurrency: "unbounded"
			})
		),
		Effect.scoped,
		Effect.mapError(inspectionFailure(`The git ${command} of ${directory}`))
	)
	if (exitCode !== 0) {
		return yield* DevtoolFailure.make({
			detail: `git ${command} exited with ${exitCode} in ${directory}`
		})
	}
	return Arr.filter(Str.split("\0")(output), Str.isNonEmpty)
})

/** The records `git ls-files <options>` prints in `directory`, each ended by NUL (`-z`, which `options` pass), in its
 * order. */
export const lsFilesIn = (directory: string, options: ReadonlyArray<string>) =>
	recordsIn(directory, "ls-files", options)

/** The records `git diff-files <options>` prints in `directory`, each ended by NUL (`-z`, which `options` pass), in its
 * order: the index's entries the working tree differs from (with `--raw`, each a colon line and then its path). */
export const diffFilesIn = (directory: string, options: ReadonlyArray<string>) =>
	recordsIn(directory, "diff-files", options)

/** gitFilesUnder's list, of the files `pathspecs` (git's pathspecs, relative to `directory`) match, or all for none. */
const listedUnder = Effect.fn("listedUnder")(function* (
	directory: string,
	pathspecs: ReadonlyArray<string>
) {
	const fs = yield* FileSystem.FileSystem
	const listed = yield* lsFilesIn(directory, [
		"--cached",
		"--others",
		"--exclude-standard",
		"-z",
		"--",
		...pathspecs
	])
	const submodules = yield* foreignPathsUnder(directory)
	const files = Arr.filter(
		Arr.map(listed, (relative) => `${directory}/${relative}`),
		(file) => !inSubmodule(submodules)(file)
	)
	return yield* Effect.filter(Arr.sort(files, Order.String), (file) =>
		fs.exists(file).pipe(Effect.mapError(inspectionFailure(file)))
	)
})

/**
 * The files git shows under a directory, tracked or untracked but not ignored, that still exist, in path order, leaving
 * out each submodule's files. A working tree lists a submodule as its one gitlink, but the gate's snapshot (a fresh git
 * repository with each submodule filled in as plain files) would list every file in it as untracked, so a check reading
 * this list would judge another repository's files in the snapshot and not in the tree. Leaving the submodule's paths
 * out makes the two lists the same. A tree vendor/VENDORED.json lists is left out as a submodule is
 * (foreignPathsUnder): its files are tracked, but another repository's. A nested repository git has not been told of (a
 * directory holding a .git of its own, untracked) is listed as git lists it, its directory, ending in "/".
 */
export const gitFilesUnder = (directory: string) => listedUnder(directory, [])

/**
 * The files named `name` under `directory` at any depth, the directory's own (gitFilesUnder's) and each submodule's or
 * vendored tree's (foreignPathsUnder), a submodule's submodules' among them, in path order: what a check of everything
 * a repository runs reads where another repository's copy of a file matters as much as the repository's own (each pnpm
 * workspace's manifest, for the catalog agreement). A submodule's files are its own repository's list in a working tree
 * and the snapshot's under it in the gate's snapshot, which fills each submodule in as plain files, so both read the
 * same files; a submodule left uninitialized, or absent, holds none. A vendored tree's files are the directory's own
 * repository's list under it, in a working tree and a snapshot alike.
 */
export const filesNamedUnder = (
	directory: string,
	name: string
): Effect.Effect<
	ReadonlyArray<string>,
	DevtoolFailure,
	FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const own = yield* listedUnder(directory, [`*${name}`])
		const listed = yield* foreignPathsUnder(directory)
		const submodules = yield* Effect.filter(listed, (submodule) =>
			fs.exists(submodule).pipe(Effect.mapError(inspectionFailure(submodule)))
		)
		const nested = yield* Effect.forEach(submodules, (submodule) =>
			filesNamedUnder(submodule, name)
		)
		return Arr.sort(
			[...Arr.filter(own, Str.endsWith(`/${name}`)), ...Arr.flatten(nested)],
			Order.String
		)
	})

/**
 * The files the repository-relative paths `named` (style/paths.ts) name inside a submodule or a vendored tree of
 * `directory` (foreignPathsUnder) that exist on disk, in path order: a check may read such a file as an input, an option
 * naming a source of another repository the root holds as a submodule (edullm's qti-app style options name plate's
 * vocabulary under packages/qti-pie), though it never lists, lints or reports a submodule's files (gitFilesUnder). The
 * gate's snapshot fills every submodule, so the file is there in a snapshot as in the working tree. A path that names a
 * directory (ending in `/`) names no input: an input is one file.
 */
export const submoduleInputsUnder = Effect.fn("submoduleInputsUnder")(function* (
	directory: string,
	named: ReadonlyArray<string>
) {
	const fs = yield* FileSystem.FileSystem
	const submodules = yield* foreignPathsUnder(directory)
	const candidates = Arr.dedupe(
		Arr.filter(
			Arr.map(
				Arr.filter(named, (path) => !Str.endsWith("/")(path)),
				(path) => `${directory}/${path}`
			),
			inSubmodule(submodules)
		)
	)
	return yield* Effect.filter(Arr.sort(candidates, Order.String), (file) =>
		fs.exists(file).pipe(Effect.mapError(inspectionFailure(file)))
	)
})

/**
 * The packages of `packages` (absolute roots) that are the repository at `directory`'s own: every one but those at or
 * under a submodule .gitmodules lists or a tree vendor/VENDORED.json lists (foreignPathsUnder), which hold another
 * repository's packages (a vendored toolchain, edullm's qti-pie, and whatever that repository vendors in turn, which
 * lies under it), so no check of this repository judges them. A vendored directory is one case of this: a repository
 * vendors by submodule or by snapshot.
 */
export const ownPackagesUnder = Effect.fn("ownPackagesUnder")(function* (
	directory: string,
	packages: ReadonlyArray<string>
) {
	const submodules = yield* foreignPathsUnder(directory)
	return Arr.filter(packages, (root) => !inSubmodule(submodules)(root))
})
