import { Array as Arr, Effect, FileSystem, Option, String as Str } from "effect"
import { element, type FiniteSpace, finite } from "#gen.ts"
import { ran } from "#runner/consumer.fixtures.ts"

/**
 * The names a repository's tracked files are drawn from: one whose name begins with a space, one beginning with a tab,
 * one ending with a space, and a plain one. git lists paths in byte order, so a tab's and a space's come first.
 */
const NAMES = ["plain.ts", " leading-space.ts", "\tleading-tab.ts", "trailing-space.ts "] as const

/** Every non-empty set of NAMES a repository tracks, as each draws them in NAMES' order. */
export const trackedNames: FiniteSpace<ReadonlyArray<string>> = finite((source) => {
	const kept = Arr.filter(NAMES, () => source.draw(element([false, true])))
	return Arr.isReadonlyArrayNonEmpty(kept) ? kept : [NAMES[0]]
})

/** What each set of names reaches: its first path in git's order beginning with white space, or not. */
export const TRACKED_SITUATIONS = [
	"its first path begins with white space",
	"it begins plainly"
] as const

/** The situation a set of names reaches (TRACKED_SITUATIONS). */
export const trackedSituationOf = (
	names: ReadonlyArray<string>
): (typeof TRACKED_SITUATIONS)[number] =>
	Arr.some(names, (name) => name !== Str.trimStart(name))
		? "its first path begins with white space"
		: "it begins plainly"

/** Writes each of `names` into `directory`, a git repository made there, and adds them all to its index. */
export const repositoryTracking = (directory: string, names: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* ran(directory, "git", ["init", "-q"], {})
		yield* Effect.forEach(names, (name) => fs.writeFileString(`${directory}/${name}`, ""), {
			discard: true
		})
		yield* ran(directory, "git", ["add", "--", ...names], {})
		return directory
	})

/** The repository runner entries are placed against (runnerEntries). */
export const REPOSITORY = "/checkout/repo"

/**
 * A runner's one entry as a path names it: a file of the repository written plainly, through `..` that stays in it,
 * through `..` that leaves it and comes back, through a doubled slash, under its node_modules (an installed runner),
 * through `..` that leaves it, elsewhere, and its root.
 */
const ENTRIES = [
	"/checkout/repo/runner/cli-entry.ts",
	"/checkout/repo/runner/search/../cli-entry.ts",
	"/checkout/repo/../repo/runner/cli-entry.ts",
	"/checkout/repo//runner/cli-entry.ts",
	"/checkout/repo/node_modules/@bjornpagen/testing/src/runner/cli-entry.ts",
	"/checkout/repo/../other/runner/cli-entry.ts",
	"/elsewhere/runner/cli-entry.ts",
	"/checkout/repo/."
] as const

/** An entry of ENTRIES. */
type Entry = (typeof ENTRIES)[number]

/** Every entry of ENTRIES. */
export const runnerEntries: FiniteSpace<Entry> = finite((source) => source.draw(element(ENTRIES)))

/**
 * Where an entry places a runner, by the specification: its roots, the entry's file as its path from the repository's
 * root, or none for an installed runner (its closure held by the lockfile); or the refusal of an entry that lies
 * outside the repository, or is its root.
 */
export type Placed =
	| Readonly<{ kind: "roots"; roots: ReadonlyArray<string> }>
	| Readonly<{ kind: "refused"; because: Because }>

/** What a refusal of a runner says of its entry against the repository. */
const REFUSALS = ["lies outside", "is the root of"] as const

/** What a refusal says (REFUSALS), or that it says neither. */
type Because = (typeof REFUSALS)[number] | "says neither"

/** What a refusal's message says of its entry against the repository (Because). */
export const becauseOf = (message: string): Because =>
	Option.getOrElse(
		Arr.findFirst(REFUSALS, (reason) => Str.includes(` ${reason} `)(message)),
		(): Because => "says neither"
	)

/** Where each entry places its runner (Placed): as the path resolves, `.`, `..` and empty segments resolved. */
export const PLACED: Readonly<Record<Entry, Placed>> = {
	"/checkout/repo/runner/cli-entry.ts": { kind: "roots", roots: ["runner/cli-entry.ts"] },
	"/checkout/repo/runner/search/../cli-entry.ts": { kind: "roots", roots: ["runner/cli-entry.ts"] },
	"/checkout/repo/../repo/runner/cli-entry.ts": { kind: "roots", roots: ["runner/cli-entry.ts"] },
	"/checkout/repo//runner/cli-entry.ts": { kind: "roots", roots: ["runner/cli-entry.ts"] },
	"/checkout/repo/node_modules/@bjornpagen/testing/src/runner/cli-entry.ts": {
		kind: "roots",
		roots: []
	},
	"/checkout/repo/../other/runner/cli-entry.ts": { kind: "refused", because: "lies outside" },
	"/elsewhere/runner/cli-entry.ts": { kind: "refused", because: "lies outside" },
	"/checkout/repo/.": { kind: "refused", because: "is the root of" }
}

/** What each entry reaches: a file of the repository, an installed runner, or a refusal. */
export const ENTRY_SITUATIONS = [
	"a file of the repository",
	"an installed runner",
	"refused"
] as const

/** The situation an entry reaches (ENTRY_SITUATIONS), by where it places its runner (PLACED). */
export const entrySituationOf = (entry: Entry): (typeof ENTRY_SITUATIONS)[number] => {
	const placed = PLACED[entry]
	if (placed.kind === "refused") {
		return "refused"
	}
	return Arr.isReadonlyArrayNonEmpty(placed.roots)
		? "a file of the repository"
		: "an installed runner"
}

/** The canonical identity shared by every spelling of the primary test remote. */
const CANONICAL_REMOTE = "https://consumer.invalid/org/repo.git"

/** The canonical identity for a remote carrying an explicit non-default port. */
const NON_DEFAULT_PORT_REMOTE = "https://consumer.invalid:8443/org/repo.git"

/** Every spelling variant of a network Git remote URL exercised by canonicalRemoteOf. */
const REMOTE_SPELLINGS = [
	"https://consumer.invalid/org/repo.git",
	"https://consumer.invalid/org/repo",
	"https://consumer.invalid/org/repo/",
	"https://consumer.invalid/org/repo.git/",
	"https://CONSUMER.INVALID/org/repo.git",
	"https://x-access-token:secret@consumer.invalid/org/repo.git",
	"https://consumer.invalid:443/org/repo",
	"http://consumer.invalid:80/org/repo",
	"ssh://git@consumer.invalid/org/repo.git",
	"ssh://git@consumer.invalid:22/org/repo",
	"git://consumer.invalid:9418/org/repo.git",
	"git@consumer.invalid:org/repo.git",
	"git@consumer.invalid:org/repo",
	"git@CONSUMER.INVALID:/org/repo/",
	"https://consumer.invalid:8443/org/repo"
] as const

/** One remote spelling from REMOTE_SPELLINGS. */
type RemoteSpelling = (typeof REMOTE_SPELLINGS)[number]

/** Every remote spelling in REMOTE_SPELLINGS. */
export const remoteSpellings: FiniteSpace<RemoteSpelling> = finite((source) =>
	source.draw(element(REMOTE_SPELLINGS))
)

/** What canonicalRemoteOf must return for `spelling`. */
export const expectedCanonicalRemoteOf = (spelling: RemoteSpelling): string =>
	Str.includes(":8443")(spelling) ? NON_DEFAULT_PORT_REMOTE : CANONICAL_REMOTE

/** The spelling families covered by remoteSpellings. */
export const REMOTE_SITUATIONS = [
	"https or http",
	"ssh url",
	"scp remote",
	"non-default port"
] as const

/** The situation a remote spelling reaches. */
export const remoteSituationOf = (spelling: RemoteSpelling): (typeof REMOTE_SITUATIONS)[number] => {
	if (Str.includes(":8443")(spelling)) {
		return "non-default port"
	}
	if (Str.startsWith("ssh://")(spelling)) {
		return "ssh url"
	}
	if (Str.startsWith("git@")(spelling)) {
		return "scp remote"
	}
	return "https or http"
}

/**
 * Clone topologies exercised against real git repositories on disk: direct HTTPS and SSH remotes, clones pointing at a
 * local bare hub by path, `file://` URL or relative path, a symlinked local checkout, two local hops, a local-only bare
 * hub with no upstream remote (by path and `file://`), a mutual local cycle, and a standalone repository with no origin.
 */
const CLONE_SHAPES = [
	"direct https remote",
	"direct ssh remote",
	"local bare hub",
	"file url bare hub",
	"relative local bare hub",
	"symlinked local checkout",
	"two local hops",
	"local-only bare hub",
	"local-only file url bare hub",
	"mutual local cycle",
	"standalone without origin"
] as const

/** One clone topology from CLONE_SHAPES. */
type CloneShape = (typeof CLONE_SHAPES)[number]

/** Every clone topology in CLONE_SHAPES. */
export const cloneShapes: FiniteSpace<CloneShape> = finite((source) =>
	source.draw(element(CLONE_SHAPES))
)

/** The situations covered by cloneShapes. */
export const CLONE_SITUATIONS = [
	"resolves to upstream remote",
	"resolves to local bare hub",
	"terminates on cycle",
	"falls back to own git dir"
] as const

/** The situation a clone topology reaches. */
export const cloneSituationOf = (shape: CloneShape): (typeof CLONE_SITUATIONS)[number] => {
	switch (shape) {
		case "local-only bare hub":
		case "local-only file url bare hub":
			return "resolves to local bare hub"
		case "mutual local cycle":
			return "terminates on cycle"
		case "standalone without origin":
			return "falls back to own git dir"
		case "direct https remote":
		case "direct ssh remote":
		case "local bare hub":
		case "file url bare hub":
		case "relative local bare hub":
		case "symlinked local checkout":
		case "two local hops":
			return "resolves to upstream remote"
	}
}

/** Initializes a repository at `dir` (bare or working tree) and optionally sets `remote.origin.url`. */
const initRepoAt = (dir: string, bare: boolean, origin: Option.Option<string>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* fs.makeDirectory(dir, { recursive: true })
		yield* ran(dir, "git", bare ? ["init", "--bare", "-q"] : ["init", "-q"], {})
		if (Option.isSome(origin)) {
			yield* ran(dir, "git", ["remote", "add", "origin", origin.value], {})
		}
		return dir
	})

/**
 * Builds the scratch git repositories for `shape` under `scratch` and returns both the repository directory to query
 * (`repository`) and the canonical identity that `identityOf(repository)` must produce (`expected`).
 */
export const cloneTopologyAt = (scratch: string, shape: CloneShape) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const realScratch = yield* fs.realPath(scratch)
		switch (shape) {
			case "direct https remote": {
				const repo = yield* initRepoAt(
					`${realScratch}/repo`,
					false,
					Option.some("https://consumer.invalid/org/repo")
				)
				return { repository: repo, expected: CANONICAL_REMOTE }
			}
			case "direct ssh remote": {
				const repo = yield* initRepoAt(
					`${realScratch}/repo`,
					false,
					Option.some("git@consumer.invalid:org/repo")
				)
				return { repository: repo, expected: CANONICAL_REMOTE }
			}
			case "local bare hub": {
				const hub = yield* initRepoAt(`${realScratch}/hub.git`, true, Option.some(CANONICAL_REMOTE))
				const repo = yield* initRepoAt(`${realScratch}/clone`, false, Option.some(hub))
				return { repository: repo, expected: CANONICAL_REMOTE }
			}
			case "file url bare hub": {
				const hub = yield* initRepoAt(`${realScratch}/hub.git`, true, Option.some(CANONICAL_REMOTE))
				const repo = yield* initRepoAt(`${realScratch}/clone`, false, Option.some(`file://${hub}`))
				return { repository: repo, expected: CANONICAL_REMOTE }
			}
			case "relative local bare hub": {
				yield* initRepoAt(`${realScratch}/hub.git`, true, Option.some(CANONICAL_REMOTE))
				const repo = yield* initRepoAt(`${realScratch}/clone`, false, Option.some("../hub.git"))
				return { repository: repo, expected: CANONICAL_REMOTE }
			}
			case "symlinked local checkout": {
				const primary = yield* initRepoAt(
					`${realScratch}/primary`,
					false,
					Option.some(CANONICAL_REMOTE)
				)
				const alias = `${realScratch}/alias`
				yield* fs.symlink(primary, alias)
				const repo = yield* initRepoAt(`${realScratch}/clone`, false, Option.some(alias))
				return { repository: repo, expected: CANONICAL_REMOTE }
			}
			case "two local hops": {
				const hub = yield* initRepoAt(`${realScratch}/hub.git`, true, Option.some(CANONICAL_REMOTE))
				const mid = yield* initRepoAt(`${realScratch}/mid`, false, Option.some(hub))
				const repo = yield* initRepoAt(`${realScratch}/leaf`, false, Option.some(mid))
				return { repository: repo, expected: CANONICAL_REMOTE }
			}
			case "local-only bare hub": {
				const hub = yield* initRepoAt(`${realScratch}/local-hub.git`, true, Option.none())
				const repo = yield* initRepoAt(`${realScratch}/clone`, false, Option.some(hub))
				return { repository: repo, expected: hub }
			}
			case "local-only file url bare hub": {
				const hub = yield* initRepoAt(`${realScratch}/local-hub.git`, true, Option.none())
				const repo = yield* initRepoAt(`${realScratch}/clone`, false, Option.some(`file://${hub}`))
				return { repository: repo, expected: hub }
			}
			case "mutual local cycle": {
				const a = yield* initRepoAt(`${realScratch}/a`, false, Option.none())
				const b = yield* initRepoAt(`${realScratch}/b`, false, Option.some(a))
				yield* ran(a, "git", ["remote", "add", "origin", b], {})
				return { repository: a, expected: `${a}/.git` }
			}
			case "standalone without origin": {
				const repo = yield* initRepoAt(`${realScratch}/solo`, false, Option.none())
				return { repository: repo, expected: `${repo}/.git` }
			}
		}
	})
