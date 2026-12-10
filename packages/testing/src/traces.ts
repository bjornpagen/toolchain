import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Order,
	type PlatformError,
	Result,
	Schema,
	String as Str
} from "effect"
import { Digest } from "effect/crypto"
import { kindOfStatus, NODE_SEEING, seenOf } from "#runner/intercept.ts"

/**
 * The reads a verifying trace keys a run by: a cache that answers a run while every read the run made stands (the
 * verdict cache's traces, grizzle's generate) records each read with what it read, and answers again exactly while
 * each reads alike. A read is what it reads of a path (READ_KINDS) and where the path lies (Place); what it reads as it
 * stands is standingOf's, the one implementation every such cache records and verifies by.
 */

/**
 * What a read reads of its path: a file's bytes (`file`); a directory's entries (`directory`); the path's presence and
 * kind (`presence`: opened and refused, stat, access); where the path resolves to, every symbolic link followed
 * (`resolution`: realpath); or a symbolic link's text (`link`: readlink). A read names its path as the program named it,
 * never resolved: following a link is a read of its own, so a link pointed elsewhere changes what it reads.
 */
export const READ_KINDS = ["file", "directory", "presence", "resolution", "link"] as const

/** The kinds of read whose outcome is whether something stood at the path (Outcome): every kind but `presence`. */
export const CONTENT_KINDS = [
	"file",
	"directory",
	"resolution",
	"link"
] as const satisfies ReadonlyArray<Exclude<(typeof READ_KINDS)[number], "presence">>

/** A kind of read whose outcome is whether something stood at the path (CONTENT_KINDS). */
export type ContentKind = (typeof CONTENT_KINDS)[number]

/**
 * What a read of a path's bytes, entries, resolution or link found at its path when it was made, as the call that made
 * it answered: nothing (`absent`: the call failed with ENOENT or ENOTDIR), or something (`present`: any other answer, a
 * failure of another code among them), with what stood there as the call saw it (KeyedRead `seen`, runner/intercept.ts seenOf). What it read
 * is digested at keep, where the read stands exactly while what stands there is what it saw (stands), with no clock: a
 * file another checkout's install links to, its status-change time moved and nothing it holds, reads as it saw it.
 */
export const OUTCOMES = ["absent", "present"] as const

/** What a read of a path's bytes, entries, resolution or link found at its path when it was made (OUTCOMES). */
export type Outcome = (typeof OUTCOMES)[number]

/**
 * What stands at a path itself, as lstat(2) finds it: nothing (no entry, or a component of it no directory), a regular
 * file, a directory, a symbolic link, or something else (a device, a socket, a pipe, or a status that failed with
 * another code).
 */
export type OwnKind = "absent" | "file" | "directory" | "link" | "other"

/** What stands at a path with every symbolic link followed, as stat(2) finds it: no link (OwnKind). */
export type FollowedKind = Exclude<OwnKind, "link">

/**
 * What a presence read saw at its path when it was made, all it read there, through the lens its call looks: whether
 * anything stands there, every link followed (`absent` or `present`: an existence probe, an access, an open refused);
 * what kind stands there, every link followed (`absent`, `file`, `directory`, `other`: a stat, the module loader's
 * status); or what kind stands at the path itself (`own <OwnKind>`: an lstat, a component of a real-path walk). A
 * presence read is whole when made, so it stands exactly while its lens sees the same now (digestOf, LENSES), with
 * no time: an entry made inside a directory read by its presence changes nothing it read.
 */
export const PRESENCES = [
	"absent",
	"present",
	"file",
	"directory",
	"other",
	"own absent",
	"own file",
	"own directory",
	"own link",
	"own other"
] as const

/** What a presence read saw at its path when it was made (PRESENCES). */
export type Presence = (typeof PRESENCES)[number]

/**
 * One read: what it reads (READ_KINDS) of its absolute path, and what it found there when it was made: a presence read
 * what it saw (Presence), any other what its call found (Outcome), and, where it found something, what stood there as
 * the call saw it (`seen`, seenOf).
 */
export type KeyedRead =
	| Readonly<{ kind: "presence"; path: string; outcome: Presence }>
	| Readonly<{ kind: ContentKind; path: string; outcome: "absent" }>
	| Readonly<{ kind: ContentKind; path: string; outcome: "present"; seen: string }>

/**
 * Where a read's path lies: under the repository, by its path from the repository's root (the root itself the empty
 * path), so every checkout of the repository reads its own copy and shares what another recorded; or the machine's,
 * absolute (a program, a library, an installation).
 */
export type Place =
	| Readonly<{ kind: "repository"; path: string }>
	| Readonly<{ kind: "machine"; path: string }>

/** A read's schema (KeyedRead), its absolute path among its fields: as a read crosses from a process to another. */
export const KeyedReadSchema = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("presence"),
		path: Schema.String,
		outcome: Schema.Literals(PRESENCES)
	}),
	Schema.Struct({
		kind: Schema.Literals(CONTENT_KINDS),
		path: Schema.String,
		outcome: Schema.Literal("absent")
	}),
	Schema.Struct({
		kind: Schema.Literals(CONTENT_KINDS),
		path: Schema.String,
		outcome: Schema.Literal("present"),
		seen: Schema.String
	})
])

/**
 * A read as a trace keeps it, of the read kinds `kinds` beside `presence`: what it read, where (Place), what it found
 * when it was made (a presence read what it saw, any other what its call found), and the digest of what it read
 * (digestOf). What stood there as its call saw it is no part of it: a lookup weighs a read by its digest alone.
 */
export const TracedReadOf = <const Kinds extends ReadonlyArray<string>>(kinds: Kinds) => {
	const fields = {
		place: Schema.Literals(["repository", "machine"]),
		path: Schema.String,
		digest: Schema.String
	}
	return Schema.Union([
		Schema.Struct({
			kind: Schema.Literal("presence"),
			outcome: Schema.Literals(PRESENCES),
			...fields
		}),
		Schema.Struct({ kind: Schema.Literals(kinds), outcome: Schema.Literals(OUTCOMES), ...fields })
	])
}

/**
 * A read as a trace keeps it (TracedReadOf), at `place`, with the digest of what it read: what it found when it was
 * made, without what stood there as its call saw it.
 */
export const tracedOf = (read: KeyedRead, place: Place, digest: string): typeof TracedRead.Type =>
	read.kind === "presence"
		? { kind: read.kind, outcome: read.outcome, place: place.kind, path: place.path, digest }
		: { kind: read.kind, outcome: read.outcome, place: place.kind, path: place.path, digest }

/**
 * A read a trace kept (TracedRead), at its absolute path `path`, as it stands now (`standing`, its digest the one the
 * trace kept), as a process that read it now would record it (KeyedRead): where it found something, with what stands
 * there now; none where what stands is no read of what it found.
 */
export const readNowOf = (
	read: typeof TracedRead.Type,
	path: string,
	standing: Standing
): Option.Option<KeyedRead> => {
	if (read.kind === "presence") {
		return Option.some({ kind: read.kind, path, outcome: read.outcome })
	}
	if (read.outcome === "absent") {
		return Option.some({ kind: read.kind, path, outcome: read.outcome })
	}
	return standing.kind === "present"
		? Option.some({ kind: read.kind, path, outcome: read.outcome, seen: standing.seen })
		: Option.none()
}

/** A file-system read as a trace keeps it (TracedReadOf). */
export const TracedRead = TracedReadOf(CONTENT_KINDS)

/** Where the absolute path `path` lies (Place), the repository's root `repository`. */
export const placeOf = (repository: string, path: string): Place =>
	path === repository
		? { kind: "repository", path: "" }
		: Str.startsWith(`${repository}/`)(path)
			? { kind: "repository", path: Str.slice(repository.length + 1)(path) }
			: { kind: "machine", path }

/** A place's absolute path in the repository at `repository` (placeOf's inverse). */
export const absoluteOf = (repository: string, place: Place): string =>
	place.kind === "machine"
		? place.path
		: place.path === ""
			? repository
			: `${repository}/${place.path}`

/**
 * What a read reads of a path as it stands (standingOf): for a presence read, what stands there (`seen`), its own kind
 * and its kind with every link followed, which its lens reads (LENSES); for any other, its digest, and whether anything
 * stands there: nothing (`absent`: no entry at the path, or a component of it no directory), or something (`present`),
 * with what stands there as a call would see it now (`seen`, seenOf).
 */
export type Standing =
	| Readonly<{ kind: "seen"; own: OwnKind; followed: FollowedKind }>
	| Readonly<{ kind: "absent"; digest: string }>
	| Readonly<{ kind: "present"; digest: string; seen: string }>

/** What a presence read that saw each Presence sees now of what stands at its path (Standing `seen`), through its lens. */
const LENSES: Readonly<
	Record<Presence, (seen: Readonly<{ own: OwnKind; followed: FollowedKind }>) => Presence>
> = {
	absent: (seen) => seen.followed,
	present: (seen) => (seen.followed === "absent" ? "absent" : "present"),
	file: (seen) => seen.followed,
	directory: (seen) => seen.followed,
	other: (seen) => seen.followed,
	"own absent": (seen) => `own ${seen.own}`,
	"own file": (seen) => `own ${seen.own}`,
	"own directory": (seen) => `own ${seen.own}`,
	"own link": (seen) => `own ${seen.own}`,
	"own other": (seen) => `own ${seen.own}`
}

/**
 * What a read that found `outcome` when it was made reads now of what `standing` holds, the digest a trace keeps and a
 * lookup compares: a presence read's, what its lens sees (LENSES); any other's, its standing's digest.
 */
export const digestOf = (outcome: Presence, standing: Standing): string =>
	standing.kind === "seen" ? LENSES[outcome](standing) : standing.digest

/**
 * Whether `read` still reads what its call saw, by what `standing` holds, at keep: a presence read, exactly where its
 * lens sees what it saw; a read that found nothing, exactly where nothing stands; one that found something, exactly
 * where what stands there is what its call saw (seenOf: the same file of the same length and modification, the same
 * link text, the same resolution). No clock weighs it, so a file whose status-change time alone moved (a link made to
 * it from another checkout's install of a shared store) stands, and the digest kept then is what the read read.
 */
export const stands = (read: KeyedRead, standing: Standing): boolean => {
	switch (standing.kind) {
		case "seen":
			return read.kind === "presence" && LENSES[read.outcome](standing) === read.outcome
		case "absent":
			return read.outcome === "absent"
		case "present":
			return read.kind !== "presence" && read.outcome === "present" && read.seen === standing.seen
	}
}

/** The failure codes of a path at which nothing stands: no entry, or a component of it no directory. */
const ABSENCES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"])

/** A failed call's code: its errno's (ENOENT, EINVAL, ELOOP …) where the platform states one, else its kind. */
const failureOf = (error: PlatformError.PlatformError): string => {
	const reason = error.reason
	const cause: unknown = reason._tag === "BadArgument" ? undefined : reason.cause
	return typeof cause === "object" &&
		cause !== null &&
		"code" in cause &&
		typeof cause.code === "string"
		? cause.code
		: reason._tag
}

/** node:fs/promises, whose stat and lstat state what kind of entry stands at a path (kindBy). */
const statuses = process.getBuiltinModule("node:fs").promises

/** The SHA-256 of `bytes`, in hex. */
const sha256Of = (bytes: Uint8Array) =>
	Effect.flatMap(Digest.Digest, (digest) => digest.digestHex(Digest.sha256, bytes))

/** What `status` (node:fs/promises' stat or lstat) finds at a path (OwnKind): nothing where it fails for no entry (ABSENCES). */
const kindBy = (status: (path: string) => Promise<unknown>, path: string): Effect.Effect<OwnKind> =>
	Effect.tryPromise({
		try: () => status(path),
		catch: (cause): string =>
			typeof cause === "object" && cause !== null && "code" in cause
				? String(cause.code)
				: "no code"
	}).pipe(
		Effect.match({
			onFailure: (code): OwnKind => (ABSENCES.has(code) ? "absent" : "other"),
			onSuccess: kindOfStatus
		})
	)

/**
 * What stands at a path for a presence read (Standing `seen`): its own kind (lstat), and its kind with every link
 * followed, the same where it is no link, else its target's (stat).
 */
const seenAt = (path: string): Effect.Effect<Standing> =>
	Effect.gen(function* () {
		const own = yield* kindBy(statuses.lstat, path)
		const followed: FollowedKind = own === "link" ? yield* followedBy(path) : own
		return { kind: "seen", own, followed }
	})

/** What stands at a path with every link followed (FollowedKind): stat(2) finds no link. */
const followedBy = (path: string): Effect.Effect<FollowedKind> =>
	Effect.map(kindBy(statuses.stat, path), (kind) => (kind === "link" ? "other" : kind))

/**
 * What a read reads of a path as it stands (Standing), in the repository at `repository`, every digest SHA-256 in hex:
 * a file's bytes'; a directory's entries' (their names sorted by code unit and NUL-joined, since no name holds a NUL);
 * the path's presence, what stands there (seenAt), which its read's lens reads (digestOf); where it resolves to, every symbolic link followed, by its
 * place (`<repository | machine> <path>`, so every checkout of the repository resolves its own root alike); a symbolic
 * link's text (`to <text>`); each `absent` where its status cannot be read, a file's read of another kind of path that
 * kind (`directory`, `other`), a directory's of something else `no directory`, and a resolution or a link that fails the
 * failure's code (failureOf). What stands there is what the kind's own call finds: nothing where it fails for no entry
 * (ABSENCES), else something.
 */
export const standingOf = (
	repository: string,
	kind: KeyedRead["kind"],
	path: string
): Effect.Effect<Standing, never, FileSystem.FileSystem | Digest.Digest> =>
	kind === "presence" ? seenAt(path) : contentStandingOf(repository, kind, path)

/** What a read of `kind`, none a presence, reads of `path` as it stands (standingOf). */
const contentStandingOf = (
	repository: string,
	kind: ContentKind,
	path: string
): Effect.Effect<Standing, never, FileSystem.FileSystem | Digest.Digest> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		/** Something stands at the path, read as `digest`, seen now as its call would see it (seenOf). */
		const present = (digest: string): Standing => ({
			kind: "present",
			digest,
			seen: seenOf(NODE_SEEING, kind, path)
		})
		/** What stands after a call failed with `error`: nothing where it failed for no entry, else something, read as its code. */
		const failed = (error: PlatformError.PlatformError): Standing => {
			const code = failureOf(error)
			return ABSENCES.has(code) ? { kind: "absent", digest: code } : present(code)
		}
		switch (kind) {
			case "resolution": {
				const answer = yield* Effect.result(fs.realPath(path))
				if (Result.isFailure(answer)) {
					return failed(answer.failure)
				}
				const place = placeOf(repository, answer.success)
				return present(`${place.kind} ${place.path}`)
			}
			case "link": {
				const answer = yield* Effect.result(fs.readLink(path))
				return Result.isSuccess(answer) ? present(`to ${answer.success}`) : failed(answer.failure)
			}
			case "directory":
			case "file": {
				const info = yield* Effect.result(fs.stat(path))
				if (Result.isFailure(info)) {
					return ABSENCES.has(failureOf(info.failure))
						? { kind: "absent", digest: "absent" }
						: present("absent")
				}
				const type = info.success.type
				if (kind === "directory") {
					if (type !== "Directory") {
						return present("no directory")
					}
					const names = yield* Effect.orDie(fs.readDirectory(path))
					const digest = yield* sha256Of(
						new TextEncoder().encode(Arr.join(Arr.sort(names, Order.String), "\u0000"))
					)
					return present(digest)
				}
				if (type !== "File") {
					return present(type === "Directory" ? "directory" : "other")
				}
				const bytes = yield* Effect.orDie(fs.readFile(path))
				const digest = yield* sha256Of(bytes)
				return present(digest)
			}
		}
	})
