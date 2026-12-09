import { boolean, element, finite } from "@bjornpagen/testing/gen"
import { Array as Arr, Effect, FileSystem, Option, Record, Schema, String as Str } from "effect"
import { git, repositoryAt, submoduleAdded } from "#shared/git.fixtures.ts"
import { submoduleKeyUnder } from "#shared/submodule-key.ts"

/**
 * The trees the submodule-key property draws (submodule-key.test.ts), each real git repositories in a fresh directory,
 * each holding a file named for itself, so no two commit alike: a root vendoring a toolchain as a submodule, checked
 * out, uninitialized, with its directory gone, or not at all, and a qti-pie vendoring grizzle, both checked out, or
 * none; and what a case changes, twice over and back: nothing; the root's own files; in the toolchain's checkout a file
 * of its own, as text or as binary, an edit of one staged, an untracked file, an ignored one, an untracked link, a
 * nested repository, or its commit; and in grizzle's a file of its own or its commit. Each case reads the key before
 * the change, after it, after another change of the same kind, after the first again, and after the change is undone.
 * And the reads the contract gives one.
 */

/** Where the root vendors each repository, and where qti-pie vendors grizzle, from the root. */
const TOOLCHAIN = "vendor/toolchain"
const QTI_PIE = "packages/qti-pie"
const GRIZZLE = `${QTI_PIE}/vendor/grizzle`

/** The toolchain's states: not vendored, checked out at its gitlink, uninitialized, or its directory gone. */
const TOOLCHAIN_STATES = ["absent", "checked out", "uninitialized", "removed"] as const

/** The changes a case makes in the toolchain's checkout, each of what a change does in a submodule's checkout. */
const TOOLCHAIN_KINDS = [
	"a file edited",
	"a binary edit",
	"an edit staged",
	"an untracked file",
	"an ignored file",
	"an untracked link",
	"a nested repository",
	"a commit made"
] as const

/** What a change does in a submodule's checkout. */
type Kind = (typeof TOOLCHAIN_KINDS)[number]

/** The changes a case makes in grizzle's checkout. */
const GRIZZLE_KINDS = ["a file edited", "a commit made"] as const satisfies ReadonlyArray<Kind>
type GrizzleKind = (typeof GRIZZLE_KINDS)[number]

/** A change: the root's own files, or one of a submodule's checkout, by its path from the root. */
type Change =
	| Readonly<{ where: "the root" }>
	| Readonly<{ where: typeof TOOLCHAIN; kind: Kind }>
	| Readonly<{ where: typeof GRIZZLE; kind: GrizzleKind }>

/** A case: the toolchain's state, whether qti-pie vendors grizzle beside it, and what the case changes, if anything. */
type Keyed = Readonly<{
	toolchain: (typeof TOOLCHAIN_STATES)[number]
	grizzle: boolean
	change: Option.Option<Change>
}>

/** Every case: each toolchain state, with qti-pie or without, and each change its checkouts admit, or none. */
export const keyedTrees = finite((source): Keyed => {
	const toolchain = source.draw(element(TOOLCHAIN_STATES))
	const grizzle = source.draw(boolean)
	const changes: ReadonlyArray<Option.Option<Change>> & Readonly<{ 0: Option.Option<Change> }> = [
		Option.none<Change>(),
		Option.some<Change>({ where: "the root" }),
		...(toolchain === "checked out"
			? Arr.map(TOOLCHAIN_KINDS, (kind) => Option.some<Change>({ where: TOOLCHAIN, kind }))
			: []),
		...(grizzle
			? Arr.map(GRIZZLE_KINDS, (kind) => Option.some<Change>({ where: GRIZZLE, kind }))
			: [])
	]
	return { toolchain, grizzle, change: source.draw(element(changes)) }
})

/** What a case holds and changes, as the property names its situations. */
type KeyedFeature =
	| "a submodule checked out"
	| "an uninitialized submodule"
	| "a submodule whose directory is gone"
	| "a submodule's submodule"
	| "the root's own files changed"
	| `${Kind} in a submodule`
	| `${GrizzleKind} in a submodule's submodule`

export const keyedFeaturesOf = (keyed: Keyed): ReadonlyArray<KeyedFeature> => [
	...(keyed.toolchain === "checked out" || keyed.grizzle
		? ["a submodule checked out" as const]
		: []),
	...(keyed.toolchain === "uninitialized" ? ["an uninitialized submodule" as const] : []),
	...(keyed.toolchain === "removed" ? ["a submodule whose directory is gone" as const] : []),
	...(keyed.grizzle ? ["a submodule's submodule" as const] : []),
	...Option.match(keyed.change, {
		onNone: () => [],
		onSome: (change): ReadonlyArray<KeyedFeature> =>
			change.where === "the root"
				? ["the root's own files changed"]
				: change.where === TOOLCHAIN
					? [`${change.kind} in a submodule`]
					: [`${change.kind} in a submodule's submodule`]
	})
]

/** A commit a case makes, by its repository: the toolchain's, qti-pie's and grizzle's, and the two a change of commit
 * makes in a checkout, the first and then another on it. */
type Commit = "toolchain" | "qti-pie" | "grizzle" | "moved first" | "moved second"

/** The commits a case made, each with its id. */
type Commits = ReadonlyArray<readonly [Commit, string]>

/** A read of a case's key: its entries in order, each a submodule's path from the root and its state. */
type Entries = ReadonlyArray<readonly [string, string]>

/** The reads of a case's key: before the change, after it, after another change of its kind, after the first again,
 * and after it is undone. */
type Reads = Readonly<{
	before: Entries
	first: Entries
	second: Entries
	again: Entries
	undone: Entries
}>

/** The key's text, as the property decodes it: JSON of each submodule's path and its state. */
const KeyText = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))

/** The key of the root at `root`, as its entries in order. */
const entriesUnder = (root: string) =>
	Effect.flatMap(submoduleKeyUnder(root), (text) =>
		Effect.map(Schema.decodeEffect(KeyText)(text), Record.toEntries)
	)

/** The toolchain vendored at TOOLCHAIN in the root as `state` says, and the commit it made. */
const toolchainVendored = Effect.fn("toolchainVendored")(function* (
	scratch: string,
	root: string,
	state: Exclude<Keyed["toolchain"], "absent">
) {
	const fs = yield* FileSystem.FileSystem
	yield* repositoryAt(`${scratch}/toolchain`, ["toolchain.md"])
	const head = yield* git(`${scratch}/toolchain`, ["rev-parse", "HEAD"])
	yield* submoduleAdded(root, `${scratch}/toolchain`, TOOLCHAIN)
	if (state !== "checked out") {
		yield* git(root, ["submodule", "deinit", "-q", "-f", TOOLCHAIN])
	}
	if (state === "removed") {
		yield* fs.remove(`${root}/${TOOLCHAIN}`, { recursive: true })
	}
	return [["toolchain", head]] as const
})

/** qti-pie vendored at QTI_PIE in the root, vendoring grizzle, both checked out, and the commits they made. */
const qtiPieVendored = Effect.fn("qtiPieVendored")(function* (scratch: string, root: string) {
	yield* repositoryAt(`${scratch}/grizzle`, ["grizzle.md"])
	const grizzle = yield* git(`${scratch}/grizzle`, ["rev-parse", "HEAD"])
	yield* repositoryAt(`${scratch}/qti-pie`, ["qti-pie.md"])
	yield* submoduleAdded(`${scratch}/qti-pie`, `${scratch}/grizzle`, "vendor/grizzle")
	const qtiPie = yield* git(`${scratch}/qti-pie`, ["rev-parse", "HEAD"])
	yield* submoduleAdded(root, `${scratch}/qti-pie`, QTI_PIE)
	yield* git(`${root}/${QTI_PIE}`, ["submodule", "update", "--init", "-q"])
	return [
		["qti-pie", qtiPie],
		["grizzle", grizzle]
	] as const
})

/** A change's variant: the first, or another of its kind. */
type Variant = "first" | "second"

/** The bytes a binary edit writes, as `variant` says: a NUL among them, so git's diff takes the file for binary. */
const BINARY: Readonly<Record<Variant, Uint8Array>> = {
	first: Uint8Array.of(0, 1, 2),
	second: Uint8Array.of(0, 1, 3)
}

/** The nested repositories a change initializes, one for each variant. */
const NESTED = ["nested-first", "nested-second"] as const

/**
 * Makes `kind`'s change of `variant` in the checkout at `directory`, over whatever change of its kind stands there:
 * its workspace manifest (a file its commit records) edited, written as bytes git's diff takes for binary, or edited and
 * staged; an untracked notes.md written; a file
 * under node_modules, which its .gitignore ignores, written; a link `current` to one of its directories; a repository
 * of its own initialized in it, untracked; or a commit made on its checkout. It answers the commit it is at.
 */
const changedIn = Effect.fn("changedIn")(function* (
	directory: string,
	kind: Kind,
	variant: Variant
) {
	const fs = yield* FileSystem.FileSystem
	switch (kind) {
		case "a file edited":
			yield* fs.writeFileString(`${directory}/pnpm-workspace.yaml`, `packages: [] # ${variant}\n`)
			break
		case "a binary edit":
			yield* fs.writeFile(`${directory}/pnpm-workspace.yaml`, BINARY[variant])
			break
		case "an edit staged":
			yield* fs.writeFileString(`${directory}/pnpm-workspace.yaml`, `packages: [] # ${variant}\n`)
			yield* git(directory, ["add", "pnpm-workspace.yaml"])
			break
		case "an untracked file":
			yield* fs.writeFileString(`${directory}/notes.md`, `${variant}\n`)
			break
		case "an ignored file":
			yield* fs.makeDirectory(`${directory}/node_modules/x`, { recursive: true })
			yield* fs.writeFileString(`${directory}/node_modules/x/notes.md`, `${variant}\n`)
			break
		case "an untracked link":
			yield* fs.remove(`${directory}/current`, { force: true })
			yield* fs.symlink(variant === "first" ? "docs" : "node_modules", `${directory}/current`)
			break
		case "a nested repository":
			yield* Effect.forEach(
				NESTED,
				(path) => fs.remove(`${directory}/${path}`, { recursive: true, force: true }),
				{ discard: true }
			)
			yield* git(directory, ["init", "-q", `nested-${variant}`])
			break
		case "a commit made":
			yield* git(directory, ["commit", "-q", "--allow-empty", "-m", `moved, ${variant}`])
			break
	}
	return yield* git(directory, ["rev-parse", "HEAD"])
})

/** Undoes every change of `kind` in the checkout at `directory`, back at `head`, the commit it was vendored at. */
const undoneIn = Effect.fn("undoneIn")(function* (directory: string, kind: Kind, head: string) {
	const fs = yield* FileSystem.FileSystem
	yield* git(directory, ["checkout", "-q", head])
	yield* git(directory, ["checkout", "-q", "HEAD", "--", "pnpm-workspace.yaml"])
	yield* Effect.forEach(
		[
			"notes.md",
			"node_modules/x/notes.md",
			"current",
			...(kind === "a nested repository" ? NESTED : [])
		],
		(path) => fs.remove(`${directory}/${path}`, { recursive: true, force: true }),
		{ discard: true }
	)
})

/** Changes the root's own files, as `variant` says: its workspace manifest edited and an untracked notes.md written,
 * or both of them committed. */
const rootChanged = Effect.fn("rootChanged")(function* (root: string, variant: Variant) {
	const fs = yield* FileSystem.FileSystem
	yield* fs.writeFileString(`${root}/pnpm-workspace.yaml`, `packages: [] # ${variant}\n`)
	yield* fs.writeFileString(`${root}/notes.md`, `${variant}\n`)
	if (variant === "second") {
		yield* git(root, ["add", "pnpm-workspace.yaml", "notes.md"])
		yield* git(root, ["commit", "-qm", "the root's own files"])
	}
})

/**
 * The case's tree written under a fresh directory and its key read five times over (Reads): before its change, after
 * it, after the change of its kind's second variant, after its first again, and after every change of its kind is
 * undone; and the commits it made.
 */
export const readsOf = (keyed: Keyed) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "submodule-key-" })
		const root = `${scratch}/root`
		yield* repositoryAt(root, [])
		const qtiPie: Commits = keyed.grizzle ? yield* qtiPieVendored(scratch, root) : []
		const toolchain: Commits =
			keyed.toolchain === "absent" ? [] : yield* toolchainVendored(scratch, root, keyed.toolchain)
		const vendored = [...qtiPie, ...toolchain]
		const read = entriesUnder(root)
		const before = yield* read
		const change = Option.getOrUndefined(keyed.change)
		if (change === undefined || change.where === "the root") {
			const changed = (variant: Variant) =>
				change === undefined ? Effect.void : rootChanged(root, variant)
			yield* changed("first")
			const first = yield* read
			yield* changed("second")
			const second = yield* read
			yield* changed("first")
			const again = yield* read
			return { reads: { before, first, second, again, undone: yield* read }, commits: vendored }
		}
		const directory = `${root}/${change.where}`
		const [, head] = Arr.getUnsafe(
			Arr.filter(
				vendored,
				([name]) => name === (change.where === TOOLCHAIN ? "toolchain" : "grizzle")
			),
			0
		)
		const firstHead = yield* changedIn(directory, change.kind, "first")
		const first = yield* read
		const secondHead = yield* changedIn(directory, change.kind, "second")
		const second = yield* read
		if (change.kind === "a commit made") {
			yield* git(directory, ["checkout", "-q", firstHead])
		} else {
			yield* changedIn(directory, change.kind, "first")
		}
		const again = yield* read
		yield* undoneIn(directory, change.kind, head)
		const undone = yield* read
		const moved: Commits =
			change.kind === "a commit made"
				? [
						["moved first", firstHead],
						["moved second", secondHead]
					]
				: []
		return { reads: { before, first, second, again, undone }, commits: [...vendored, ...moved] }
	})

/** The digits of a SHA-256 in hex. */
const HEX_DIGITS = "0123456789abcdef"

/** Whether `text` is a SHA-256 in hex, as git and node:crypto write one. */
const isDigest = (text: string): boolean =>
	text.length === 64 && Arr.every(Str.split("")(text), (digit) => Str.includes(digit)(HEX_DIGITS))

/**
 * The reads of a case as the property compares them: each state as it is, but a commit, which becomes the name
 * `commits` gives it ("another commit" for one the case did not make), and a digest after one (`<commit>+<digest>`),
 * which becomes `changes <n>`, `n` the order of its first read among the case's reads, so reads of the same changes
 * state one name and of others another, and one that is no SHA-256 in hex `no digest`.
 */
export const comparedOf = (reads: Reads, commits: Commits): Reads => {
	const digests = Arr.dedupe(
		Arr.filter(
			Arr.flatMap(
				[...reads.before, ...reads.first, ...reads.second, ...reads.again, ...reads.undone],
				([, state]) => Arr.drop(Str.split("+")(state), 1)
			),
			isDigest
		)
	)
	const commitOf = (id: string): string =>
		Arr.findFirst(commits, ([, made]) => made === id).pipe(
			Option.map(([name]) => name),
			Option.getOrElse(() => (id === "missing" || id === "unchecked" ? id : "another commit"))
		)
	const digestOf = (digest: string): string =>
		Option.match(
			Arr.findFirstIndex(digests, (seen) => seen === digest),
			{ onNone: () => "no digest", onSome: (at) => `changes ${String(at + 1)}` }
		)
	const named = (entries: Entries): Entries =>
		Arr.map(entries, ([path, state]) => {
			const [commit, ...digest] = Str.split("+")(state)
			return [path, Arr.join([commitOf(commit), ...Arr.map(digest, digestOf)], "+")] as const
		})
	return {
		before: named(reads.before),
		first: named(reads.first),
		second: named(reads.second),
		again: named(reads.again),
		undone: named(reads.undone)
	}
}

/** The state the contract gives the toolchain's entry, as `state` vendors it, by the case's names for commits. */
const toolchainStateOf = (state: Exclude<Keyed["toolchain"], "absent">): string => {
	switch (state) {
		case "checked out":
			return "toolchain"
		case "uninitialized":
			return "unchecked"
		case "removed":
			return "missing"
	}
}

/**
 * The reads the contract gives a case, as the property compares them (comparedOf): before its change, an entry for
 * each submodule the index records at any depth, in the index's order (qti-pie, grizzle in it, the toolchain), each
 * qti-pie's and grizzle's at the commit it was vendored at, and the toolchain's by its state; nothing changed by a
 * change of the root's own files or of an ignored file, nor by none; a moved checkout's entry at the commit each move
 * leaves it at, and back; a changed checkout's at its commit with its changes' digest, the same changes' the same
 * (`changes 1` again), another's another (`changes 2`), and its commit alone once they are undone.
 */
export const expectedReadsOf = (keyed: Keyed): Reads => {
	const before: Entries = [
		...(keyed.grizzle
			? ([
					[QTI_PIE, "qti-pie"],
					[GRIZZLE, "grizzle"]
				] as const)
			: []),
		...(keyed.toolchain === "absent"
			? []
			: [[TOOLCHAIN, toolchainStateOf(keyed.toolchain)] as const])
	]
	const unchanged: Reads = { before, first: before, second: before, again: before, undone: before }
	const change = Option.getOrUndefined(keyed.change)
	if (change === undefined || change.where === "the root" || change.kind === "an ignored file") {
		return unchanged
	}
	const at = (state: string): Entries =>
		Arr.map(before, ([path, held]) => [path, path === change.where ? state : held] as const)
	const head = change.where === TOOLCHAIN ? "toolchain" : "grizzle"
	return change.kind === "a commit made"
		? {
				before,
				first: at("moved first"),
				second: at("moved second"),
				again: at("moved first"),
				undone: before
			}
		: {
				before,
				first: at(`${head}+changes 1`),
				second: at(`${head}+changes 2`),
				again: at(`${head}+changes 1`),
				undone: before
			}
}
