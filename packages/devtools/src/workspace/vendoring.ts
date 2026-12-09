import { Array as Arr, Effect, FileSystem, Option, Order, Result, String as Str } from "effect"
import { failureFrom } from "#shared/devtool.ts"
import { diffFilesIn, lsFilesIn } from "#shared/git.ts"
import {
	VENDORED_MANIFEST,
	type VendoredEntry,
	type VendoredManifest,
	vendoredManifestUnder
} from "#shared/vendored.ts"
import type { WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The vendoring rule (vendoring), for a repository that vendors by snapshot (shared/vendored.ts): one holding
 * vendor/VENDORED.json, whose vendored trees are plain files of its own tree, each held to the tree its entry records,
 * so nothing of git's submodule machinery may hold another repository's files a second way. In such a repository it
 * refuses:
 * - a .gitmodules anywhere: the repository vendors one way, and a vendored tree's own .gitmodules is stripped when the
 *   tree is copied;
 * - a gitlink, an index entry of mode 160000 (another repository's commit recorded in place of its files), and what git
 *   would record as one: a directory holding a .git (a submodule's or a worktree's leftover, a tree copied with its
 *   history), and a nested repository git lists as its directory, untracked;
 * - a file under vendor/ in no entry's dest: vendor/ holds the vendored trees and their manifest alone;
 * - an entry whose dest lies at or under another entry's, whose dest is no directory, or whose dest's tree is not the
 *   tree its treeSha records: a vendored tree's bytes, names and modes change only by copying it again, which writes
 *   the tree's new SHA (metis's `node scripts/vendor-sync.ts sync`), and a fix goes to the tree's repository upstream.
 * A dest's tree is the one `git add -A` would record of it and `git write-tree` name: each index entry under it at its
 * mode and object id, each the working tree deleted left out (as `git diff-files` reads them, which counts a file
 * beneath a symbolic link as deleted, as git add does), and each it changed or added (untracked, not ignored) hashed
 * from its bytes, at mode 120000 for a symbolic link (its target), 100755 for a file its owner may execute and 100644
 * for any other. It is computed here, from the index and the files git names as changed, never by git writing the
 * tree, so the gate writes nothing to the repository's objects and reads no unchanged file. A dest that is a symbolic
 * link, or lies beneath one, is no directory: git records the link in place of the tree. A nested repository git has
 * not been told of is no part of it: it is refused instead. No exception excuses any of it.
 */

/** The directory a repository that vendors by snapshot keeps its vendored trees in, with their manifest. */
const VENDOR = "vendor/"

/** The file that names a repository's submodules. */
const GITMODULES = ".gitmodules"

/** What a directory holds to be a repository of its own, or a checkout of one: a directory, or a file naming one. */
const GIT = ".git"

/** git's modes: of a gitlink, a symbolic link, an executable file, any other file, and a tree. */
const GITLINK = "160000"
const SYMBOLIC_LINK = "120000"
const EXECUTABLE = "100755"
const REGULAR = "100644"
const TREE = "40000"

/** The bit of a file's mode that lets its owner execute it, the one bit of its permissions git records. */
const OWNER_EXECUTE = 0o100

/** One entry of a tree: its name in its directory, its git mode and its object's id, in hexadecimal. */
type TreeEntry = Readonly<{ path: string; mode: string; id: string }>

/** A dest as the rule reads it: none where it is no directory (absent, a file, or a symbolic link or beneath one); else
 * its tree's id and its files, repository-relative, every one git shows (an untracked nested repository's directory
 * among them, ending in "/"). */
export type DestTree = Option.Option<Readonly<{ tree: string; files: ReadonlyArray<string> }>>

/** What the rule reads of a repository that vendors by snapshot. */
export type VendoringInput = Readonly<{
	root: string
	manifest: VendoredManifest
	/** Every file git shows of the repository, repository-relative: its own (git.ts gitFilesUnder's list, which leaves
	 * each dest out) and each dest's, an untracked nested repository's directory among them, ending in "/". */
	files: ReadonlyArray<string>
	/** The repository-relative paths of the index's gitlinks. */
	gitlinks: ReadonlyArray<string>
	/** The repository-relative directories holding a .git, each a directory of a file of `files`, the root aside. */
	gitDirectories: ReadonlyArray<string>
	/** Each entry's dest, in the manifest's order. */
	trees: ReadonlyArray<DestTree>
}>

/** Whether `path` is `directory` or lies under it. */
const isAtOrUnder = (directory: string) => (path: string) =>
	path === directory || Str.startsWith(`${directory}/`)(path)

/**
 * The 1-based line of the manifest that holds `value` in quotes for the `occurrence`th time (0 for the first), as JSON
 * writes a string that holds no quote, backslash or control character (every treeSha, and every dest but a rare one,
 * which falls to the first line), else its first line.
 */
const lineOf = (text: string, value: string, occurrence: number): number => {
	const holding = Arr.filterMap(Str.split("\n")(text), (line, at) =>
		Str.includes(`"${value}"`)(line) ? Result.succeed(at + 1) : Result.failVoid
	)
	return Arr.get(holding, occurrence).pipe(Option.getOrElse(() => 1))
}

/** A finding of the rule at a file's first line. */
const at = (file: string, message: string, suggestion: string): WorkspaceFinding<"vendoring"> => ({
	file,
	line: 1,
	column: 1,
	rule: "vendoring",
	message,
	suggestion
})

/** The findings of one entry: a dest at or under another's, a dest that is no directory, a tree its entry does not
 * record. */
const entryFindings = (
	input: VendoringInput,
	entry: VendoredEntry,
	index: number
): ReadonlyArray<WorkspaceFinding<"vendoring">> => {
	const manifest = `${input.root}/${VENDORED_MANIFEST}`
	const earlier = Arr.take(input.manifest.entries, index)
	const destLine = lineOf(
		input.manifest.text,
		entry.dest,
		Arr.length(Arr.filter(earlier, (other) => other.dest === entry.dest))
	)
	const treeShaLine = lineOf(
		input.manifest.text,
		entry.treeSha,
		Arr.length(Arr.filter(earlier, (other) => other.treeSha === entry.treeSha))
	)
	const others = Arr.filter(input.manifest.entries, (_other, other) => other !== index)
	const overlapping = Arr.filter(others, (other) => isAtOrUnder(other.dest)(entry.dest))
	const overlaps = Arr.map(overlapping, (other): WorkspaceFinding<"vendoring"> => ({
		file: manifest,
		line: destLine,
		column: 1,
		rule: "vendoring",
		message: `${entry.name}'s dest ${entry.dest} lies at or under ${other.name}'s, ${other.dest}: each vendored tree has a directory of its own.`,
		suggestion: `Give ${entry.name} a directory outside ${other.dest}, or vendor what it copies as a source of ${other.name}.`
	}))
	const tree = Option.flatten(Option.fromUndefinedOr(input.trees[index]))
	return [
		...overlaps,
		...Option.match(tree, {
			onNone: (): ReadonlyArray<WorkspaceFinding<"vendoring">> => [
				{
					file: manifest,
					line: destLine,
					column: 1,
					rule: "vendoring",
					message: `${entry.name}'s dest ${entry.dest} is no directory: the tree its entry records was never copied there, or was removed.`,
					suggestion: "Copy the tree again with the repository's vendoring script."
				}
			],
			onSome: ({ tree: actual }): ReadonlyArray<WorkspaceFinding<"vendoring">> =>
				actual === entry.treeSha
					? []
					: [
							{
								file: manifest,
								line: treeShaLine,
								column: 1,
								rule: "vendoring",
								message: `${entry.dest}'s tree is ${actual}, where ${entry.name}'s entry records ${entry.treeSha}: a vendored tree's bytes, names and modes change only by copying it again, never by an edit here.`,
								suggestion:
									"Copy the tree again with the repository's vendoring script, which restores it; a fix goes to the tree's repository upstream, and a copy of the commit that carries it here."
							}
						]
		})
	]
}

/**
 * The rule's findings over what it reads of a repository that vendors by snapshot: each .gitmodules, each gitlink, each
 * nested repository's directory and each directory holding a .git, each file under vendor/ in no dest but the
 * manifest, and each entry's (entryFindings), files at the repository's root.
 */
export const vendoringFindingsOf = (
	input: VendoringInput
): ReadonlyArray<WorkspaceFinding<"vendoring">> => {
	const located = (path: string) => `${input.root}/${path}`
	const dests = Arr.map(input.manifest.entries, (entry) => entry.dest)
	return [
		...Arr.flatMap(input.files, (path) =>
			Arr.lastNonEmpty(Str.split("/")(path)) === GITMODULES
				? [
						at(
							located(path),
							`${path} names submodules in a repository that vendors by snapshot (${VENDORED_MANIFEST}): a repository vendors one way, and a vendored tree's own .gitmodules is stripped when it is copied.`,
							`Delete it, and vendor each repository it names as a tree of ${VENDORED_MANIFEST}.`
						)
					]
				: []
		),
		...Arr.map(input.gitlinks, (path) =>
			at(
				located(path),
				`${path} is a gitlink, another repository's commit recorded in place of its files, in a repository that vendors by snapshot (${VENDORED_MANIFEST}).`,
				`Remove it from the index (git rm --cached ${path}), and vendor the repository as a tree of ${VENDORED_MANIFEST}.`
			)
		),
		...Arr.flatMap(input.files, (path) =>
			Str.endsWith("/")(path)
				? [
						at(
							located(Str.slice(0, -1)(path)),
							`${path} is a repository of its own inside this one, which git records as a gitlink once it is added.`,
							`Remove its ${GIT}, or move it out of the tree.`
						)
					]
				: []
		),
		...Arr.map(input.gitDirectories, (directory) =>
			at(
				located(`${directory}/${GIT}`),
				`${directory} holds a ${GIT}, so git takes it for a repository of its own: a submodule's or a worktree's leftover, or a tree copied with its history.`,
				`Remove ${directory}/${GIT}.`
			)
		),
		...Arr.flatMap(input.files, (path) =>
			Str.startsWith(VENDOR)(path) &&
			path !== VENDORED_MANIFEST &&
			!Arr.some(dests, (dest) => isAtOrUnder(dest)(path))
				? [
						at(
							located(path),
							`${path} lies under ${VENDOR} in no tree ${VENDORED_MANIFEST} lists: ${VENDOR} holds the vendored trees and their manifest alone.`,
							`Vendor it as a tree of ${VENDORED_MANIFEST}, or move it out of ${VENDOR}.`
						)
					]
				: []
		),
		...Arr.flatMap(input.manifest.entries, (entry, index) => entryFindings(input, entry, index))
	]
}

/** node:crypto, which hashes a git object, and node:buffer, which reads and writes an object id's bytes. */
const crypto = process.getBuiltinModule("node:crypto")
const { Buffer } = process.getBuiltinModule("node:buffer")

/** The id of the git object of `kind` whose content is `parts`, joined, in hexadecimal: git's SHA-1 of its header and
 * content. */
const objectIdOf = (kind: "blob" | "tree", parts: ReadonlyArray<Uint8Array>): string =>
	Arr.reduce(
		parts,
		crypto
			.createHash("sha1")
			.update(`${kind} ${String(Arr.reduce(parts, 0, (length, part) => length + part.length))}\0`),
		(hash, part) => hash.update(part)
	).digest("hex")

/** A tree's entry as git writes it: its name, the name git sorts it by (a tree's with "/" after it), its mode and id. */
type Named = Readonly<{ name: string; sorted: string; mode: string; id: string }>

/** Names in the order git sorts a tree's entries: by their bytes. */
const BYTE_ORDER = Order.make<string>((left, right) => {
	const compared = Buffer.compare(Buffer.from(left), Buffer.from(right))
	return compared < 0 ? -1 : compared > 0 ? 1 : 0
})

/**
 * The id of the tree of `entries`, each by its path under the tree's directory: its files at their modes and ids, and
 * each directory a path passes through as a tree of the entries under it, every entry sorted as git sorts it (by its
 * name's bytes, a tree's name with "/" after it).
 */
const treeIdOf = (entries: ReadonlyArray<TreeEntry>): string => {
	const files = Arr.filter(entries, (entry) => !Str.includes("/")(entry.path))
	const nested = Arr.filterMap(entries, (entry) => {
		const [directory, ...rest] = Str.split("/")(entry.path)
		return Arr.isReadonlyArrayNonEmpty(rest)
			? Result.succeed({ directory, entry: { ...entry, path: Arr.join(rest, "/") } })
			: Result.failVoid
	})
	const directories = Arr.dedupe(Arr.map(nested, (held) => held.directory))
	const named: ReadonlyArray<Named> = [
		...Arr.map(files, (entry) => ({
			name: entry.path,
			sorted: entry.path,
			mode: entry.mode,
			id: entry.id
		})),
		...Arr.map(directories, (directory) => ({
			name: directory,
			sorted: `${directory}/`,
			mode: TREE,
			id: treeIdOf(
				Arr.filterMap(nested, (held) =>
					held.directory === directory ? Result.succeed(held.entry) : Result.failVoid
				)
			)
		}))
	]
	const sorted = Arr.sortWith(named, (entry) => entry.sorted, BYTE_ORDER)
	return objectIdOf(
		"tree",
		Arr.flatMap(sorted, (entry) => [
			Buffer.from(`${entry.mode} ${entry.name}\0`),
			Buffer.from(entry.id, "hex")
		])
	)
}

/** The mode and object id of a file as the working tree holds it, `file` absolute: a symbolic link's of its target. No
 * directory reaches it: git names a file of the index the working tree replaced with one as deleted, and its files
 * as untracked. */
const workingBlobOf = Effect.fn("workingBlobOf")(function* (file: string) {
	const fs = yield* FileSystem.FileSystem
	const link = yield* Effect.result(fs.readLink(file))
	if (Result.isSuccess(link)) {
		return { mode: SYMBOLIC_LINK, id: objectIdOf("blob", [Buffer.from(link.success)]) }
	}
	const info = yield* fs.stat(file).pipe(Effect.mapError(failureFrom(`${file} could not be read`)))
	const bytes = yield* fs
		.readFile(file)
		.pipe(Effect.mapError(failureFrom(`${file} could not be read`)))
	return {
		mode: Math.floor(info.mode / OWNER_EXECUTE) % 2 === 1 ? EXECUTABLE : REGULAR,
		id: objectIdOf("blob", [bytes])
	}
})

/** An index entry, of stage 0, as `git ls-files --stage` prints it: its mode, its object's id and its path. */
const indexEntryOf = (record: string): Result.Result<TreeEntry, void> => {
	const [stage, ...path] = Str.split("\t")(record)
	const [mode, id, number] = Str.split(" ")(stage)
	return id !== undefined && number === "0" && Arr.isReadonlyArrayNonEmpty(path)
		? Result.succeed({ mode, id, path: Arr.join(path, "\t") })
		: Result.failVoid
}

/**
 * A `git diff-files --raw -z` entry, its colon line and then its path: the path, and the status letter that ends the
 * line (D where the working tree deleted the file).
 */
const differenceOf = (
	record: ReadonlyArray<string>
): Result.Result<Readonly<{ status: string; path: string }>, void> => {
	const [line, path] = record
	return line !== undefined && Str.startsWith(":")(line) && path !== undefined
		? Result.succeed({ status: Str.slice(-1)(line), path })
		: Result.failVoid
}

/**
 * Each dest's tree, the dests repository-relative, in their order, and the index's gitlinks, over the repository at
 * `root`: one `git ls-files` of its index, one `git diff-files` of the dests' deleted and changed files and one `git
 * ls-files` of their untracked ones, whose changed and untracked files alone are read. A dest that is a symbolic link,
 * or lies beneath one, is no directory.
 */
export const destTreesUnder = Effect.fn("destTreesUnder")(function* (
	root: string,
	dests: ReadonlyArray<string>
) {
	const fs = yield* FileSystem.FileSystem
	const staged = yield* lsFilesIn(root, ["--stage", "-z"])
	const index = Arr.filterMap(staged, indexEntryOf)
	const gitlinks = Arr.sort(
		Arr.filterMap(index, (entry) =>
			entry.mode === GITLINK ? Result.succeed(entry.path) : Result.failVoid
		),
		Order.String
	)
	const pathspecs = Arr.map(dests, (dest) => `:(literal)${dest}`)
	const listed = (lister: typeof lsFilesIn | typeof diffFilesIn, options: ReadonlyArray<string>) =>
		Arr.isReadonlyArrayNonEmpty(pathspecs)
			? lister(root, [...options, "-z", "--", ...pathspecs])
			: Effect.succeed([])
	const differing = yield* listed(diffFilesIn, ["--raw"])
	const differences = Arr.filterMap(Arr.chunksOf(differing, 2), differenceOf)
	const deleted = Arr.filterMap(differences, ({ status, path }) =>
		status === "D" ? Result.succeed(path) : Result.failVoid
	)
	const changed = Arr.filterMap(differences, ({ status, path }) =>
		status === "D" ? Result.failVoid : Result.succeed(path)
	)
	const untracked = yield* listed(lsFilesIn, ["--others", "--exclude-standard"])
	const trees = yield* Effect.forEach(dests, (dest) =>
		Effect.gen(function* () {
			const segments = Str.split("/")(dest)
			const prefixes = Array.from({ length: segments.length }, (_, at) =>
				Arr.join(Arr.take(segments, at + 1), "/")
			)
			const link = yield* Effect.findFirst(prefixes, (prefix) =>
				fs.readLink(`${root}/${prefix}`).pipe(Effect.result, Effect.map(Result.isSuccess))
			)
			const info = yield* Effect.result(fs.stat(`${root}/${dest}`))
			if (Option.isSome(link) || Result.isFailure(info) || info.success.type !== "Directory") {
				return Option.none()
			}
			const under = isAtOrUnder(dest)
			const kept = Arr.filter(
				index,
				(entry) => under(entry.path) && !Arr.contains(deleted, entry.path)
			)
			const added = Arr.filter(untracked, (path) => under(path))
			const read = Arr.filter(
				[
					...Arr.filterMap(kept, (entry) =>
						entry.mode !== GITLINK && Arr.contains(changed, entry.path)
							? Result.succeed(entry.path)
							: Result.failVoid
					),
					...Arr.filter(added, (path) => !Str.endsWith("/")(path))
				],
				(path) => path !== dest
			)
			const blobs = yield* Effect.forEach(read, (path) =>
				Effect.map(workingBlobOf(`${root}/${path}`), (blob) => ({ ...blob, path }))
			)
			const entries = [
				...Arr.filter(kept, (entry) => entry.mode === GITLINK || !Arr.contains(read, entry.path)),
				...blobs
			]
			return Option.some({
				tree: treeIdOf(
					Arr.filterMap(entries, (entry) =>
						entry.path === dest
							? Result.failVoid
							: Result.succeed({ ...entry, path: Str.slice(dest.length + 1)(entry.path) })
					)
				),
				files: [...Arr.map(kept, (entry) => entry.path), ...added]
			})
		})
	)
	return { trees, gitlinks }
})

/** The directories `files` (repository-relative) lie under that hold a .git, in path order, the root aside: a nested
 * repository's own directory is no file's, since git lists it in place of its files, and is refused as one instead. */
const gitDirectoriesOf = Effect.fn("gitDirectoriesOf")(function* (
	root: string,
	files: ReadonlyArray<string>
) {
	const fs = yield* FileSystem.FileSystem
	const directories = Arr.dedupe(
		Arr.flatMap(files, (path) => {
			const segments = Str.split("/")(Str.endsWith("/")(path) ? Str.slice(0, -1)(path) : path)
			return Arr.map(Arr.dropRight(segments, 1), (_segment, depth) =>
				Arr.join(Arr.take(segments, depth + 1), "/")
			)
		})
	)
	return yield* Effect.filter(
		Arr.sort(directories, Order.String),
		(directory) =>
			fs
				.exists(`${root}/${directory}/${GIT}`)
				.pipe(Effect.mapError(failureFrom(`${root}/${directory}/${GIT} could not be read`))),
		{ concurrency: "unbounded" }
	)
})

/**
 * The vendoring rule's findings over the repository at `root`, `files` its own as the gate lists them (git.ts
 * gitFilesUnder's, repository-relative): none where it holds no vendor/VENDORED.json, which is a repository that
 * vendors by submodule or vendors nothing.
 */
export const vendoringFindings = Effect.fn("vendoringFindings")(function* (
	root: string,
	files: ReadonlyArray<string>
) {
	const manifest = yield* vendoredManifestUnder(root)
	if (Option.isNone(manifest)) {
		return []
	}
	const { trees, gitlinks } = yield* destTreesUnder(
		root,
		Arr.map(manifest.value.entries, (entry) => entry.dest)
	)
	const shown = [
		...files,
		...Arr.flatMap(trees, (tree) =>
			Option.match(tree, { onNone: () => [], onSome: (held) => held.files })
		)
	]
	return vendoringFindingsOf({
		root,
		manifest: manifest.value,
		files: shown,
		gitlinks,
		gitDirectories: yield* gitDirectoriesOf(root, shown),
		trees
	})
})
