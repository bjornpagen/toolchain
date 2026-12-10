import { Array as Arr, type Context, Effect, String as Str } from "effect"
import { Digest } from "effect/crypto"
import { element, finite } from "#gen.ts"
import { contentReadOf, NODE_SEEING } from "#runner/intercept.ts"
import {
	absoluteOf,
	digestOf,
	type KeyedRead,
	type Outcome,
	type Presence,
	placeOf,
	standingOf,
	stands
} from "#traces.ts"

/**
 * What the reads property (traces.test.ts) reads: a repository written in a case's scratch directory, a read of one of
 * its paths (or of the repository's root, or of a file outside it), and what standingOf makes of it.
 *
 * The repository holds `data.txt` ("data\n"), a directory `dir` of the files `a`, `b` and `c<newline>d` (a name may hold
 * a newline, so only a NUL joins names unambiguously), a symbolic link `link` to `data.txt`, and one, `dangling`, to a
 * path that is not there; beside it lies `outside.txt`, the machine's.
 */

/** A path of a case: one of the repository's, its root, an absent one, or the file outside it. */
const TARGETS = ["data.txt", "dir", "link", "dangling", "missing", "root", "outside"] as const

type Target = (typeof TARGETS)[number]

/** One case: a read's kind, the path it reads, and what it found when it was made, whose lens a presence read reads by. */
type Read = Readonly<{ kind: KeyedRead["kind"]; target: Target; found: Presence }>

/** Every case: each read of the specification's (expectedOf) that a cache makes. */
const READS: ReadonlyArray<Read> & Readonly<{ 0: Read }> = [
	{ kind: "file", target: "data.txt", found: "present" },
	{ kind: "file", target: "dir", found: "present" },
	{ kind: "file", target: "missing", found: "absent" },
	{ kind: "directory", target: "dir", found: "present" },
	{ kind: "directory", target: "data.txt", found: "present" },
	{ kind: "presence", target: "data.txt", found: "file" },
	{ kind: "presence", target: "data.txt", found: "present" },
	{ kind: "presence", target: "dir", found: "directory" },
	{ kind: "presence", target: "dir", found: "own directory" },
	{ kind: "presence", target: "missing", found: "absent" },
	{ kind: "presence", target: "missing", found: "own absent" },
	{ kind: "presence", target: "link", found: "file" },
	{ kind: "presence", target: "link", found: "own link" },
	{ kind: "presence", target: "dangling", found: "present" },
	{ kind: "presence", target: "dangling", found: "own link" },
	{ kind: "resolution", target: "link", found: "present" },
	{ kind: "resolution", target: "root", found: "present" },
	{ kind: "resolution", target: "outside", found: "present" },
	{ kind: "resolution", target: "dangling", found: "absent" },
	{ kind: "link", target: "link", found: "present" },
	{ kind: "link", target: "data.txt", found: "present" },
	{ kind: "link", target: "missing", found: "absent" }
]

export const reads = finite((source): Read => source.draw(element(READS)))

/** The repository and the file outside it, written afresh in `directory`: the repository's root, resolved. */
const repositoryIn = (directory: string): string => {
	const fs = process.getBuiltinModule("node:fs")
	fs.rmSync(`${directory}/repo`, { recursive: true, force: true })
	fs.mkdirSync(`${directory}/repo/dir`, { recursive: true })
	fs.writeFileSync(`${directory}/repo/data.txt`, "data\n")
	for (const name of ["a", "b", "c\nd"]) {
		fs.writeFileSync(`${directory}/repo/dir/${name}`, "")
	}
	fs.symlinkSync("data.txt", `${directory}/repo/link`)
	fs.symlinkSync("missing", `${directory}/repo/dangling`)
	fs.writeFileSync(`${directory}/outside.txt`, "outside\n")
	return fs.realpathSync(`${directory}/repo`)
}

/** The absolute path a case's target names in the repository at `repository`. */
const pathOf = (repository: string, target: Target): string =>
	target === "root"
		? repository
		: target === "outside"
			? `${process.getBuiltinModule("node:path").dirname(repository)}/outside.txt`
			: `${repository}/${target}`

/** What a case read: its digest as standingOf states it, and whether its path's place returns to the path. */
type Stood = Readonly<{ digest: string; placed: boolean }>

/**
 * What standingOf makes of `read` in a repository written in `directory`, its SHA-256 `digest`'s, and its path's
 * place's round trip; with the repository's resolved root, which the expectation reads.
 */
export const readOf = (
	directory: string,
	digest: Context.Service.Shape<typeof Digest.Digest>,
	read: Read
) =>
	Effect.gen(function* () {
		const repository = repositoryIn(directory)
		const path = pathOf(repository, read.target)
		const standing = yield* Effect.provideService(
			standingOf(repository, read.kind, path),
			Digest.Digest,
			digest
		)
		const stood: Stood = {
			digest: digestOf(read.found, standing),
			placed: absoluteOf(repository, placeOf(repository, path)) === path
		}
		return { repository, stood }
	})

/** The SHA-256 of a text, in hex, by node:crypto: a second implementation of the digest. */
const sha256 = (text: string): string =>
	process.getBuiltinModule("node:crypto").createHash("sha256").update(text).digest("hex")

/** What stands at each target itself (lstat) and every link followed (stat). */
const STANDS: Readonly<Record<Target, Readonly<{ own: string; followed: string }>>> = {
	"data.txt": { own: "file", followed: "file" },
	dir: { own: "directory", followed: "directory" },
	link: { own: "link", followed: "file" },
	dangling: { own: "link", followed: "absent" },
	missing: { own: "absent", followed: "absent" },
	root: { own: "directory", followed: "directory" },
	outside: { own: "file", followed: "file" }
}

/**
 * What a presence read sees now, by the specification, through the lens of what it found: an existence probe's
 * (`present`, `absent`) whether anything stands there every link followed; an own kind's (`own <kind>`) the kind at the
 * path itself; any other the kind every link followed.
 */
const seenOf = (read: Read): string => {
	const at = STANDS[read.target]
	if (read.found === "present") {
		return at.followed === "absent" ? "absent" : "present"
	}
	return Str.startsWith("own ")(read.found) ? `own ${at.own}` : at.followed
}

/**
 * What a read must read, by the specification, in the repository at `repository`: a file's bytes' SHA-256, a
 * directory's names sorted and NUL-joined, a path's kind, a resolution's place from the repository's root (its root the
 * empty path, the file outside it the machine's), a link's text, `absent` or the failure's errno; and every path's place
 * returns to the path.
 */
export const expectedOf = (repository: string, read: Read): Stood => {
	const digest = (): string => {
		switch (read.kind) {
			case "file":
				return read.target === "data.txt"
					? sha256("data\n")
					: read.target === "dir"
						? "directory"
						: "absent"
			case "directory":
				return read.target === "dir"
					? sha256(Arr.join(["a", "b", "c\nd"], "\u0000"))
					: "no directory"
			case "presence":
				return seenOf(read)
			case "resolution":
				return read.target === "link"
					? "repository data.txt"
					: read.target === "root"
						? "repository "
						: read.target === "outside"
							? `machine ${pathOf(repository, "outside")}`
							: "ENOENT"
			case "link":
				return read.target === "link"
					? "to data.txt"
					: read.target === "data.txt"
						? "EINVAL"
						: "ENOENT"
		}
	}
	return { digest: digest(), placed: true }
}

/**
 * Whether a read of `kind` that found `found` at `path`, made now as a process makes it (a presence read with what it
 * saw, any other with what stands there as its call saw it, runner/intercept.ts contentReadOf), stands at keep once
 * `change` ran after it (traces.ts stands), by what standingOf makes of the path then, with no clock.
 */
const standsOnceChanged = (
	repository: string,
	kind: KeyedRead["kind"],
	found: Presence,
	path: string,
	change: () => void
) =>
	Effect.gen(function* () {
		const read: KeyedRead =
			kind === "presence"
				? { kind, path, outcome: found }
				: contentReadOf(NODE_SEEING, kind, path, found === "absent" ? "absent" : "present")
		change()
		const now = yield* standingOf(repository, kind, path)
		return stands(read, now)
	})

/**
 * What a read found at its path, what happened to the path after the read, the read kinds whose path it applies to,
 * and whether the read stands: a path found present and edited, deleted, or given times of its own (a touch) does not,
 * nor one restored with its bytes and an older modification time (cp -p, rsync -a: another version of the file stood
 * between); one linked from elsewhere (another checkout's install of a shared store's file) or whose mode changed, its
 * status-change time alone moved, does; a link whose own times were set reads its text as it was, and stands; a path
 * found absent stands while it is absent, a sibling made beside it among them, and does not once made.
 */
export const KEPT_SINCE = [
	{ found: "present", since: "edited", stands: false, kinds: ["file", "directory", "link"] },
	{ found: "present", since: "deleted", stands: false, kinds: ["file", "directory", "link"] },
	{
		found: "present",
		since: "edited, then restored with an older modification time",
		stands: false,
		kinds: ["file"]
	},
	{ found: "present", since: "its times set", stands: false, kinds: ["file", "directory"] },
	{ found: "present", since: "its times set", stands: true, kinds: ["link"] },
	{ found: "present", since: "linked from elsewhere", stands: true, kinds: ["file"] },
	{ found: "present", since: "its mode changed", stands: true, kinds: ["file", "directory"] },
	{ found: "absent", since: "untouched", stands: true, kinds: ["file", "directory", "link"] },
	{
		found: "absent",
		since: "a sibling made beside it",
		stands: true,
		kinds: ["file", "directory", "link"]
	},
	{ found: "absent", since: "made", stands: false, kinds: ["file", "directory", "link"] }
] as const satisfies ReadonlyArray<
	Readonly<{
		found: Outcome
		since: string
		stands: boolean
		kinds: ReadonlyArray<"file" | "directory" | "link">
	}>
>

/** One keep case: a read's kind, and what it found and what happened since (KEPT_SINCE). */
export type KeptCase = Readonly<{
	kind: (typeof KEPT_SINCE)[number]["kinds"][number]
	change: (typeof KEPT_SINCE)[number]
}>

/** Makes what a read of `kind` reads at `path`: a symbolic link, a directory of one entry, or a file. */
const madeFor = (kind: KeptCase["kind"], path: string, text: string): void => {
	const fs = process.getBuiltinModule("node:fs")
	if (kind === "link") {
		fs.symlinkSync(text, path)
		return
	}
	if (kind === "directory") {
		fs.mkdirSync(path)
		fs.writeFileSync(`${path}/${text}`, "")
		return
	}
	fs.writeFileSync(path, text)
}

/** The times a restored backup carries, long before any read: 2000-01-01, in seconds since the epoch. */
const BACKED_UP = 946_684_800

/**
 * A keep case run in `directory`: the path made as its read found it (present or not), the read made, its change made
 * after it, and whether the read stands (standsOnceChanged).
 */
export const keptOf = (directory: string, one: KeptCase) =>
	Effect.gen(function* () {
		const fs = process.getBuiltinModule("node:fs")
		const at = `${directory}/kept`
		fs.rmSync(at, { recursive: true, force: true })
		fs.mkdirSync(at)
		const path = `${at}/read`
		if (one.change.found === "present") {
			madeFor(one.kind, path, "first")
		}
		return yield* standsOnceChanged(directory, one.kind, one.change.found, path, () => {
			switch (one.change.since) {
				case "edited":
					fs.rmSync(path, { recursive: true, force: true })
					madeFor(one.kind, path, "other")
					return
				case "edited, then restored with an older modification time":
					fs.writeFileSync(path, "other")
					fs.writeFileSync(path, "first")
					fs.utimesSync(path, BACKED_UP, BACKED_UP)
					return
				case "deleted":
					fs.rmSync(path, { recursive: true, force: true })
					return
				case "its times set":
					fs.lutimesSync(path, BACKED_UP, BACKED_UP)
					return
				case "linked from elsewhere":
					fs.linkSync(path, `${at}/elsewhere`)
					return
				case "its mode changed":
					fs.chmodSync(path, 0o700)
					return
				case "untouched":
					return
				case "a sibling made beside it":
					fs.writeFileSync(`${at}/sibling`, "")
					return
				case "made":
					madeFor(one.kind, path, "first")
					return
			}
		})
	})

/**
 * What stands at a presence case's path when it is read, what the read saw there through its lens (traces.ts Presence),
 * what happened to the path after the read, and whether the
 * read stands: an entry made inside a directory, or a sibling beside a path, changes nothing any lens saw; a directory
 * replaced by a link to a directory like it changes what its own kind is, not what it is every link followed; a file
 * replaced by a directory changes its kind, not that something stands there; a path deleted or made changes every lens.
 */
export const PRESENCE_SINCE = [
	{ made: "directory", found: "own directory", since: "an entry made inside it", stands: true },
	{ made: "directory", found: "directory", since: "an entry made inside it", stands: true },
	{ made: "directory", found: "present", since: "an entry made inside it", stands: true },
	{
		made: "directory",
		found: "own directory",
		since: "replaced by a link to a directory like it",
		stands: false
	},
	{
		made: "directory",
		found: "directory",
		since: "replaced by a link to a directory like it",
		stands: true
	},
	{ made: "file", found: "file", since: "replaced by a directory", stands: false },
	{ made: "file", found: "present", since: "replaced by a directory", stands: true },
	{ made: "file", found: "file", since: "deleted", stands: false },
	{ made: "file", found: "own file", since: "untouched", stands: true },
	{ made: "absent", found: "absent", since: "a sibling made beside it", stands: true },
	{ made: "absent", found: "own absent", since: "made", stands: false }
] as const satisfies ReadonlyArray<
	Readonly<{
		made: "file" | "directory" | "absent"
		found: Presence
		since: string
		stands: boolean
	}>
>

/**
 * A presence case (PRESENCE_SINCE) run in `directory`: the path made as it stands when read, the path changed as the
 * case says after the read, and whether the read stands (standsOnceChanged).
 */
export const presenceKeptOf = (directory: string, one: (typeof PRESENCE_SINCE)[number]) =>
	Effect.gen(function* () {
		const fs = process.getBuiltinModule("node:fs")
		const at = `${directory}/kept`
		fs.rmSync(at, { recursive: true, force: true })
		fs.mkdirSync(at)
		const path = `${at}/read`
		switch (one.made) {
			case "file":
				fs.writeFileSync(path, "first")
				break
			case "directory":
				fs.mkdirSync(path)
				break
			case "absent":
				break
		}
		const change = (): void => {
			switch (one.since) {
				case "an entry made inside it":
					fs.writeFileSync(`${path}/entry`, "")
					return
				case "replaced by a link to a directory like it":
					fs.mkdirSync(`${at}/like`)
					fs.rmSync(path, { recursive: true })
					fs.symlinkSync("like", path)
					return
				case "replaced by a directory":
					fs.rmSync(path)
					fs.mkdirSync(path)
					return
				case "deleted":
					fs.rmSync(path)
					return
				case "untouched":
					return
				case "a sibling made beside it":
					fs.writeFileSync(`${at}/sibling`, "")
					return
				case "made":
					fs.writeFileSync(path, "first")
					return
			}
		}
		return yield* standsOnceChanged(directory, "presence", one.found, path, change)
	})
