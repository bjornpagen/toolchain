import {
	Array as Arr,
	Effect,
	FileSystem,
	Order,
	Path,
	type PlatformError,
	Result,
	Stream,
	String as Str
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { DevtoolFailure, failureFrom } from "#shared/devtool.ts"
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

/**
 * What `read` makes of what `git <args>` prints to its standard output in `directory`, `subject` naming what it reads
 * where git cannot be run; a failure where git exits other than 0.
 */
export const gitReadIn = <A>(
	directory: string,
	args: ReadonlyArray<string>,
	subject: string,
	read: (
		stdout: Stream.Stream<Uint8Array, PlatformError.PlatformError>
	) => Effect.Effect<A, PlatformError.PlatformError>
): Effect.Effect<A, DevtoolFailure, ChildProcessSpawner.ChildProcessSpawner> =>
	commandReadIn("git", directory, args, subject, read)

/** What `read` makes of what `<program> <args>` (git, or jj) prints in `directory`, as gitReadIn reads git's. */
const commandReadIn = <A>(
	program: "git" | "jj",
	directory: string,
	args: ReadonlyArray<string>,
	subject: string,
	read: (
		stdout: Stream.Stream<Uint8Array, PlatformError.PlatformError>
	) => Effect.Effect<A, PlatformError.PlatformError>
): Effect.Effect<A, DevtoolFailure, ChildProcessSpawner.ChildProcessSpawner> =>
	Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const command = ChildProcess.make(program, args, { cwd: directory })
		const [output, exitCode] = yield* spawner.spawn(command).pipe(
			Effect.flatMap((handle) =>
				Effect.all([read(handle.stdout), handle.exitCode], { concurrency: "unbounded" })
			),
			Effect.scoped,
			Effect.mapError(inspectionFailure(subject))
		)
		if (exitCode !== 0) {
			return yield* DevtoolFailure.make({
				detail: `${program} ${Arr.join(args, " ")} exited with ${exitCode} in ${directory}`
			})
		}
		return output
	})

/** What `<program> <args>` prints to its standard output in `directory`, whole, as commandReadIn reads it. */
const commandOutputIn = (
	program: "git" | "jj",
	directory: string,
	args: ReadonlyArray<string>,
	subject: string
) =>
	commandReadIn(program, directory, args, subject, (stdout) =>
		stdout.pipe(Stream.decodeText, Stream.mkString)
	)

/** What `git <args>` prints to its standard output in `directory`, whole, as gitReadIn reads it. */
const gitOutputIn = (directory: string, args: ReadonlyArray<string>, subject: string) =>
	commandOutputIn("git", directory, args, subject)

/** The records `git <command> <options>` prints in `directory`, each ended by NUL (`-z`, which `options` pass), in its
 * order. */
const recordsIn = (
	directory: string,
	command: "ls-files" | "diff-files",
	options: ReadonlyArray<string>
) =>
	Effect.map(
		gitOutputIn(directory, [command, ...options], `The git ${command} of ${directory}`),
		(output) => Arr.filter(Str.split("\0")(output), Str.isNonEmpty)
	)

/** The records `git ls-files <options>` prints in `directory`, each ended by NUL (`-z`, which `options` pass), in its
 * order. */
export const lsFilesIn = (directory: string, options: ReadonlyArray<string>) =>
	recordsIn(directory, "ls-files", options)

/** The records `git diff-files <options>` prints in `directory`, each ended by NUL (`-z`, which `options` pass), in its
 * order: the index's entries the working tree differs from (with `--raw`, each a colon line and then its path). */
export const diffFilesIn = (directory: string, options: ReadonlyArray<string>) =>
	recordsIn(directory, "diff-files", options)

/** git's mode of a gitlink: an index entry that records another repository's commit in place of its files. */
export const GITLINK = "160000"

/** An entry of a repository's index: its mode, its object's id (a gitlink's the commit it records) and its path. */
type IndexEntry = Readonly<{ path: string; mode: string; id: string }>

/** An index entry, of stage 0, as `git ls-files --stage` prints it: its mode, its object's id and its path. */
const indexEntryOf = (record: string): Result.Result<IndexEntry, void> => {
	const [stage, ...path] = Str.split("\t")(record)
	const [mode, id, number] = Str.split(" ")(stage)
	return id !== undefined && number === "0" && Arr.isReadonlyArrayNonEmpty(path)
		? Result.succeed({ mode, id, path: Arr.join(path, "\t") })
		: Result.failVoid
}

/** The entries of stage 0 of the index of the repository at `directory`, in the index's order, by one `git ls-files
 * --stage`: each file of its own the next commit records, and each gitlink. */
export const indexEntriesIn = (directory: string) =>
	Effect.map(lsFilesIn(directory, ["--stage", "-z"]), Arr.filterMap(indexEntryOf))

/** A tree entry as `git ls-tree -z` prints it: its mode, its type, its object's id, and its path. */
const treeEntryOf = (record: string): Result.Result<IndexEntry, void> => {
	const [head, ...path] = Str.split("\t")(record)
	const [mode, , id] = Str.split(" ")(head)
	return id !== undefined && Arr.isReadonlyArrayNonEmpty(path)
		? Result.succeed({ mode, id, path: Arr.join(path, "\t") })
		: Result.failVoid
}

/** What jj's git backend names the top-level directories of a conflicted commit's tree, each a side or a base of the
 * conflict beside the commit's own entries, which are no paths of the repository. */
const JJ_CONFLICT = ".jjconflict-"

/**
 * The entries the root's next commit records: where the repository holding the root (git's top level from it, a
 * submodule's own where the root is in one) is a jj workspace's own, its `.jj` standing at that top level, its
 * working-copy commit's (`@`, as jj last recorded it, read without a snapshot: a gitlink changes only by a jj
 * operation, never by an edit of a file), since git's index there is `@`'s parent's and lags a gitlink `@` itself
 * changes; else the index's (indexEntriesIn), what `git submodule update` checks out and the next commit records. A jj
 * workspace further up holds another repository, the one that vendors the root's as a submodule, whose commits the
 * root's repository does not hold, so it is never read. Paths are from the root, as git reads them there; a conflicted
 * `@`'s sides and bases, which jj's git backend stores beside its entries (JJ_CONFLICT), are none of them.
 */
const recordedEntriesIn = (root: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const toplevel = yield* Effect.map(
			gitOutputIn(root, ["rev-parse", "--show-toplevel"], `The repository holding ${root}`),
			Str.trim
		)
		const workspace = `${toplevel}/.jj`
		if (!(yield* fs.exists(workspace).pipe(Effect.mapError(inspectionFailure(workspace))))) {
			return yield* indexEntriesIn(root)
		}
		const jjInfo = yield* commandOutputIn(
			"jj",
			toplevel,
			[
				"log",
				"-r",
				"@",
				"--no-graph",
				"--ignore-working-copy",
				"-T",
				'commit_id ++ "\\n" ++ parents.map(|p| p.commit_id()).join(" ")'
			],
			`The working-copy commit of the jj workspace at ${toplevel}`
		)
		const [commit, parentsLine = ""] = Str.split("\n")(Str.trim(jjInfo))
		const gitHead = yield* gitOutputIn(toplevel, ["rev-parse", "HEAD"], `HEAD of ${toplevel}`).pipe(
			Effect.map(Str.trim),
			Effect.orElseSucceed(() => "")
		)
		const parents = Arr.filter(Str.split(" ")(Str.trim(parentsLine)), Str.isNonEmpty)
		if (gitHead !== "" && !Arr.contains(parents, gitHead) && gitHead !== Str.trim(commit)) {
			return yield* Effect.suspend(() => indexEntriesIn(root))
		}
		const records = yield* commandOutputIn(
			"git",
			root,
			["ls-tree", "-r", "-z", Str.trim(commit)],
			`The tree of ${root}'s working-copy commit`
		)
		return Arr.filter(
			Arr.filterMap(Arr.filter(Str.split("\0")(records), Str.isNonEmpty), treeEntryOf),
			(entry) => !Str.startsWith(JJ_CONFLICT)(entry.path)
		)
	})

/** A submodule's checkout, as its directory holds it: gone, holding no repository of its own, a repository whose git
 * checks out another directory (its core.worktree, as a second workspace's copy of the first's `.git` file makes it),
 * or checked out at a commit, with the files of its directory that differ from that commit (each a status record, its
 * two status letters and its path) and the submodules its own index records. */
type Checkout =
	| Readonly<{ kind: "missing" }>
	| Readonly<{ kind: "unchecked" }>
	| Readonly<{ kind: "elsewhere"; worktree: string }>
	| Readonly<{
			kind: "at"
			head: string
			changed: ReadonlyArray<string>
			submodules: ReadonlyArray<Submodule>
	  }>

/** A submodule: its path from the root it is read from, the commit its gitlink records, and its checkout. */
export type Submodule = Readonly<{ path: string; gitlink: string; checkout: Checkout }>

/** The path from the root of `relative`, a path from the repository at `path` from the root ("" the root itself). */
const withinOf =
	(path: string) =>
	(relative: string): string =>
		path === "" ? relative : `${path}/${relative}`

/** The checkout at `path` from `root`: gone where no directory stands there, none of its own where git run there finds
 * the repository above it (a path prefixes it), elsewhere where its git's working tree is another directory, else the
 * commit its HEAD names, with the files that differ from it (`git status`, untracked files included, ignored ones and
 * submodules' own changes left out, which their own checkouts answer) and its own submodules. */
const checkoutOf = (
	root: string,
	path: string
): Effect.Effect<
	Checkout,
	DevtoolFailure,
	FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const directory = `${root}/${path}`
		const info = yield* Effect.result(fs.stat(directory))
		if (Result.isFailure(info) || info.success.type !== "Directory") {
			return { kind: "missing" }
		}
		const answer = yield* gitOutputIn(
			directory,
			["rev-parse", "--show-prefix", "--show-toplevel", "HEAD"],
			`The checkout of ${directory}`
		)
		const [prefix, worktree = "", head = ""] = Str.split("\n")(answer)
		if (prefix !== "") {
			return { kind: "unchecked" }
		}
		const own = yield* Effect.mapError(
			fs.realPath(directory),
			inspectionFailure(`The directory ${directory}`)
		)
		if (worktree !== own) {
			return { kind: "elsewhere", worktree }
		}
		const changed = yield* Effect.map(
			gitOutputIn(
				directory,
				[
					"status",
					"--porcelain=v1",
					"-z",
					"--no-renames",
					"--untracked-files=all",
					"--ignore-submodules=all"
				],
				`The status of ${directory}`
			),
			(output) => Arr.filter(Str.split("\0")(output), Str.isNonEmpty)
		)
		const submodules = yield* submodulesOf(root, path)
		return { kind: "at", head, changed, submodules }
	})

/** The submodules the index of the repository at `path` from `root` records ("" the root itself), each by its path from
 * the root, in the index's order, with its checkout. */
const submodulesOf = (
	root: string,
	path: string
): Effect.Effect<
	ReadonlyArray<Submodule>,
	DevtoolFailure,
	FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const within = withinOf(path)
		const entries =
			path === "" ? yield* recordedEntriesIn(root) : yield* indexEntriesIn(`${root}/${path}`)
		return yield* Effect.forEach(
			Arr.filter(entries, (entry) => entry.mode === GITLINK),
			(entry) =>
				Effect.map(checkoutOf(root, within(entry.path)), (checkout): Submodule => ({
					path: within(entry.path),
					gitlink: entry.id,
					checkout
				}))
		)
	})

/**
 * The submodules the index of the repository at `root` records, at every depth, each by its path from the root, in the
 * index's order, with the commit its gitlink records and its checkout: gone where no directory stands at its path,
 * holding no repository of its own where git run in its directory finds the one above it (`git rev-parse
 * --show-prefix` names a path there: never initialized, deinitialized, or a copy of files), else at the commit its HEAD
 * names, with the submodules its own index records, read as the root's are. A gitlink is read from the index (an entry
 * of mode 160000 at stage 0, indexEntriesIn), not from HEAD's tree: the index is what `git submodule update` checks out
 * and what the next commit records, and HEAD's tree wherever nothing is staged.
 */
export const submodulesUnder = (root: string) => submodulesOf(root, "")

/**
 * The files git shows under a directory, tracked or untracked but not ignored, that still exist, in path order, leaving
 * out each submodule's files. A working tree lists a submodule as its one gitlink, but the gate's snapshot (a fresh git
 * repository with each submodule filled in as plain files) would list every file in it as untracked, so a check reading
 * this list would judge another repository's files in the snapshot and not in the tree. Leaving the submodule's paths
 * out makes the two lists the same. A tree vendor/VENDORED.json lists is left out as a submodule is
 * (foreignPathsUnder): its files are tracked, but another repository's. A nested repository git has not been told of (a
 * directory holding a .git of its own, untracked) is listed as git lists it, its directory, ending in "/".
 */
export const gitFilesUnder = Effect.fn("gitFilesUnder")(function* (directory: string) {
	const fs = yield* FileSystem.FileSystem
	const listed = yield* lsFilesIn(directory, ["--cached", "--others", "--exclude-standard", "-z"])
	const submodules = yield* foreignPathsUnder(directory)
	const files = Arr.filter(
		Arr.map(listed, (relative) => `${directory}/${relative}`),
		(file) => !inSubmodule(submodules)(file)
	)
	return yield* Effect.filter(Arr.sort(files, Order.String), (file) =>
		fs.exists(file).pipe(Effect.mapError(inspectionFailure(file)))
	)
})

/** A tree of another repository's that a directory holds (foreignPathsUnder): its root, and its own files, absolute,
 * in path order (gitFilesUnder's at its root: the trees it holds in turn are trees of their own). */
export type ForeignTree = Readonly<{ root: string; files: ReadonlyArray<string> }>

/** Every file a directory's tree holds on disk at any depth: its own (gitFilesUnder's), and each foreign tree's, a
 * submodule's submodules' among them, every one by its own list. */
type TreeFiles = Readonly<{
	own: ReadonlyArray<string>
	foreign: ReadonlyArray<ForeignTree>
}>

/**
 * The files of `directory`'s tree (TreeFiles): what a check of everything a repository runs reads where another
 * repository's copy of a file matters as much as the repository's own (each pnpm workspace's manifest, for the catalog
 * agreement; each oxlint configuration a vendored package lints by, for the core lint set). A submodule's files are its
 * own repository's list in a working tree and the snapshot's under it in the gate's snapshot, which fills each submodule
 * in as plain files, so both read the same files; a submodule left uninitialized, or absent, holds none. A vendored
 * tree's files are the directory's own repository's list under it, in a working tree and a snapshot alike.
 */
export const treeFilesUnder = (
	directory: string
): Effect.Effect<
	TreeFiles,
	DevtoolFailure,
	FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const own = yield* gitFilesUnder(directory)
		const listed = yield* foreignPathsUnder(directory)
		const present = yield* Effect.filter(listed, (foreign) =>
			fs.exists(foreign).pipe(Effect.mapError(inspectionFailure(foreign)))
		)
		const nested = yield* Effect.forEach(present, (root) =>
			Effect.map(treeFilesUnder(root), (tree): ReadonlyArray<ForeignTree> => [
				{ root, files: tree.own },
				...tree.foreign
			])
		)
		return { own, foreign: Arr.flatten(nested) }
	})

/** The files named `name` a tree holds at any depth (TreeFiles), its own and each foreign tree's, in path order. */
export const filesNamed = (tree: TreeFiles, name: string): ReadonlyArray<string> =>
	Arr.sort(
		Arr.filter(
			[...tree.own, ...Arr.flatMap(tree.foreign, (foreign) => foreign.files)],
			Str.endsWith(`/${name}`)
		),
		Order.String
	)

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

/** Whether `directory` or a directory above it holds `.git`, where git finds a repository from it. */
const repositoryAbove = (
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
		return parent === directory ? false : yield* repositoryAbove(parent)
	})

/**
 * The submodules of the repository holding `root` (submodulesUnder), and none where git finds no repository from it,
 * whose files are its own and no submodule's.
 */
export const submodulesHeldUnder = (root: string) =>
	Effect.flatMap(repositoryAbove(root), (held) =>
		held ? submodulesUnder(root) : Effect.succeed<ReadonlyArray<Submodule>>([])
	)
