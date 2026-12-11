import { element, finite, type FiniteSpace, subset } from "@bjornpagen/testing/gen"
import { Array as Arr, Effect, FileSystem, Option, Order, Stream, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { DevtoolFailure } from "#shared/devtool.ts"
import { VENDORED_MANIFEST, type VendoredEntry } from "#shared/vendored.ts"
import { type DestTree, destTreesUnder, type VendoringInput } from "#workspace/vendoring.ts"

/**
 * What the vendoring properties draw (vendoring.test.ts). The rule's findings property draws what the rule reads of a
 * repository that vendors by snapshot: a manifest of none, one or two entries, laid out as the contract tells them
 * apart (two trees side by side, one outside vendor/, one under another's dest, one whose dest the other's name
 * prefixes, one dest listed twice); each entry's tree recorded, drifted from its treeSha, or no directory; and any of
 * the hazards the rule refuses beside them (a .gitmodules at the root or in a vendored tree, a gitlink, a nested
 * repository, a directory holding a .git, a file under vendor/ in no tree). And the findings the contract gives one.
 *
 * The tree property draws a checkout of a real repository whose vendor/den holds a vendored tree committed (files whose
 * names git sorts by their bytes, a tree among them that sorts by its name and a "/", an executable file and a
 * symbolic link) and any of the edits a working tree may hold over it: a file changed, made executable, deleted, added,
 * a symbolic link added, an ignored file added, a file replaced by a directory. And git's own tree of the dest, which
 * `git add -A` records in a private index and `git write-tree` names.
 */

/** A manifest's entry as the findings property lays it out: its name and its dest. */
type Placed = readonly [name: string, dest: string]

/** How a manifest's entries' dests lie. */
type LayoutName =
	| "none"
	| "one"
	| "side by side"
	| "outside vendor/"
	| "under another's"
	| "name prefixed"
	| "listed twice"

/** The manifests the findings property draws, by how their entries' dests lie. */
const LAYOUTS: Readonly<Record<LayoutName, ReadonlyArray<Placed>>> = {
	none: [],
	one: [["grizzle", "vendor/grizzle"]],
	"side by side": [
		["grizzle", "vendor/grizzle"],
		["den", "vendor/den"]
	],
	"outside vendor/": [
		["grizzle", "vendor/grizzle"],
		["qti-pie", "legacy/app/vendor/qti-pie"]
	],
	"under another's": [
		["grizzle", "vendor/grizzle"],
		["engine", "vendor/grizzle/packages/engine"]
	],
	"name prefixed": [
		["grizzle", "vendor/grizzle"],
		["notes", "vendor/grizzle-notes"]
	],
	"listed twice": [
		["grizzle", "vendor/grizzle"],
		["again", "vendor/grizzle"]
	]
}

const LAYOUT_NAMES: Arr.NonEmptyReadonlyArray<LayoutName> = [
	"none",
	"one",
	"side by side",
	"outside vendor/",
	"under another's",
	"name prefixed",
	"listed twice"
]

/** What an entry's dest holds: the tree its treeSha records, another tree, or no directory. */
type TreeState = "recorded" | "drifted" | "absent"

const TREE_STATES: Arr.NonEmptyReadonlyArray<TreeState> = ["recorded", "drifted", "absent"]

/** What the rule refuses beside the manifest's entries. */
type Hazard =
	| "a .gitmodules at the root"
	| "a vendored tree's .gitmodules"
	| "a gitlink"
	| "a nested repository"
	| "a directory holding a .git"
	| "a file under vendor/ in no tree"

const HAZARDS: ReadonlyArray<Hazard> = [
	"a .gitmodules at the root",
	"a vendored tree's .gitmodules",
	"a gitlink",
	"a nested repository",
	"a directory holding a .git",
	"a file under vendor/ in no tree"
]

/** A repository as the findings property lays it out: its manifest's layout, each entry's tree and its hazards. */
type Layout = Readonly<{
	layout: LayoutName
	trees: ReadonlyArray<TreeState>
	hazards: ReadonlyArray<Hazard>
}>

export const layouts = finite((source): Layout => {
	const layout = source.draw(element(LAYOUT_NAMES))
	return {
		layout,
		trees: Arr.map(LAYOUTS[layout], () => source.draw(element(TREE_STATES))),
		hazards: source.draw(subset(HAZARDS, { min: 0, max: HAZARDS.length }))
	}
}) satisfies FiniteSpace<Layout>

/** The treeSha each entry records, by its place in the manifest. */
const RECORDED = [
	"1111111111111111111111111111111111111111",
	"2222222222222222222222222222222222222222"
] as const

/** The tree a drifted dest holds. */
const DRIFTED = "ffffffffffffffffffffffffffffffffffffffff"

/** The repository root every layout is read under. */
const ROOT = "/repo"

/** The files of the root's own every layout holds: a directory among them that may hold a .git. */
const OWN_FILES = ["package.json", "apps/web/index.ts", VENDORED_MANIFEST] as const

/** The paths the hazards place. */
const ROOT_GITMODULES = ".gitmodules"
const GITLINK = "packages/qti-pie"
const NESTED = "tools/scratch/"
const GIT_DIRECTORY = "apps/web"
const STRAY = "vendor/README.md"

/** The manifest's line of an entry's name, by its place: line 1 is "{", 2 its version, 3 its entries' "[", and each
 * entry five lines, "{", name, dest, treeSha, "}". */
const nameLine = (index: number): number => 5 + index * 5

/** The entries of a layout, each with the treeSha its place records. */
const entriesOf = (layout: Layout): ReadonlyArray<VendoredEntry> =>
	Arr.map(LAYOUTS[layout.layout], ([name, dest], index) => ({
		name,
		dest,
		treeSha: RECORDED[index] ?? DRIFTED
	}))

/** The manifest's text, each entry on five lines of its own. */
const manifestTextOf = (layout: Layout): string => {
	const entries = entriesOf(layout)
	return Arr.join(
		[
			"{",
			'\t"version": 1,',
			'\t"entries": [',
			...Arr.flatMap(entries, (entry, index) => [
				"\t\t{",
				`\t\t\t"name": "${entry.name}",`,
				`\t\t\t"dest": "${entry.dest}",`,
				`\t\t\t"treeSha": "${entry.treeSha}"`,
				index === entries.length - 1 ? "\t\t}" : "\t\t},"
			]),
			"\t]",
			"}",
			""
		],
		"\n"
	)
}

/** The dest of the first entry whose tree is a directory, which a vendored tree's .gitmodules is placed in. */
const firstPresentDest = (layout: Layout): Option.Option<string> =>
	Option.map(
		Arr.findFirst(Arr.zip(entriesOf(layout), layout.trees), ([, state]) => state !== "absent"),
		([entry]) => entry.dest
	)

/** Whether a layout holds a hazard where it can be placed: a vendored tree's .gitmodules needs a tree to be in. */
const holds = (layout: Layout, hazard: Hazard): boolean =>
	Arr.contains(layout.hazards, hazard) &&
	(hazard !== "a vendored tree's .gitmodules" || Option.isSome(firstPresentDest(layout)))

/** What the rule reads of a layout. */
export const inputOf = (layout: Layout): VendoringInput => {
	const entries = entriesOf(layout)
	const trees = Arr.map(Arr.zip(entries, layout.trees), ([entry, state], index): DestTree =>
		state === "absent"
			? Option.none()
			: Option.some({
					tree: state === "recorded" ? (RECORDED[index] ?? DRIFTED) : DRIFTED,
					files: [`${entry.dest}/package.json`]
				})
	)
	return {
		root: ROOT,
		manifest: { text: manifestTextOf(layout), entries },
		files: Arr.dedupe([
			...OWN_FILES,
			...Arr.flatMap(trees, (tree) =>
				Option.match(tree, { onNone: () => [], onSome: (held) => held.files })
			),
			...(holds(layout, "a .gitmodules at the root") ? [ROOT_GITMODULES] : []),
			...(holds(layout, "a vendored tree's .gitmodules")
				? Option.match(firstPresentDest(layout), {
						onNone: () => [],
						onSome: (dest) => [`${dest}/.gitmodules`]
					})
				: []),
			...(holds(layout, "a gitlink") ? [GITLINK] : []),
			...(holds(layout, "a nested repository") ? [NESTED] : []),
			...(holds(layout, "a file under vendor/ in no tree") ? [STRAY] : [])
		]),
		gitlinks: holds(layout, "a gitlink") ? [GITLINK] : [],
		gitDirectories: holds(layout, "a directory holding a .git") ? [GIT_DIRECTORY] : [],
		trees
	}
}

/** A finding as the property compares it. */
export type Located = Readonly<{ file: string; line: number; rule: string }>

/** Whether `path` is `directory` or lies under it. */
const atOrUnder = (directory: string, path: string): boolean =>
	path === directory || Str.startsWith(`${directory}/`)(path)

/**
 * The findings the contract gives a layout, as file, line and rule, in path and line order: one at each hazard's path
 * (a nested repository's directory without its "/", a directory holding a .git at that .git), and for each entry, at
 * its dest's line, one for each other entry whose dest its own lies at or under and one where its dest is no directory,
 * and at its treeSha's line one where its tree drifted.
 */
export const expectedOf = (layout: Layout): ReadonlyArray<Located> => {
	const manifest = `${ROOT}/${VENDORED_MANIFEST}`
	const entries = entriesOf(layout)
	const at = (path: string): Located => ({ file: `${ROOT}/${path}`, line: 1, rule: "vendoring" })
	const hazards: ReadonlyArray<Located> = [
		...(holds(layout, "a .gitmodules at the root") ? [at(ROOT_GITMODULES)] : []),
		...(holds(layout, "a vendored tree's .gitmodules")
			? Option.match(firstPresentDest(layout), {
					onNone: () => [],
					onSome: (dest) => [at(`${dest}/.gitmodules`)]
				})
			: []),
		...(holds(layout, "a gitlink") ? [at(GITLINK)] : []),
		...(holds(layout, "a nested repository") ? [at(Str.slice(0, -1)(NESTED))] : []),
		...(holds(layout, "a directory holding a .git") ? [at(`${GIT_DIRECTORY}/.git`)] : []),
		...(holds(layout, "a file under vendor/ in no tree") ? [at(STRAY)] : [])
	]
	const ofEntries = Arr.flatMap(entries, (entry: VendoredEntry, index): ReadonlyArray<Located> => {
		const state = layout.trees[index]
		const destLine: Located = { file: manifest, line: nameLine(index) + 1, rule: "vendoring" }
		return [
			...Arr.flatMap(entries, (other: VendoredEntry, place) =>
				place !== index && atOrUnder(other.dest, entry.dest) ? [destLine] : []
			),
			...(state === "absent" ? [destLine] : []),
			...(state === "drifted"
				? [{ file: manifest, line: nameLine(index) + 2, rule: "vendoring" }]
				: [])
		]
	})
	return sortedLocated([...hazards, ...ofEntries])
}

/** Findings in file, then line order. */
const LOCATED_ORDER = Order.combine(
	Order.mapInput(Order.String, (finding: Located) => finding.file),
	Order.mapInput(Order.Number, (finding: Located) => finding.line)
)

/** Findings in file, then line order. */
export const sortedLocated = (findings: ReadonlyArray<Located>): ReadonlyArray<Located> =>
	Arr.sort(findings, LOCATED_ORDER)

/** What a layout holds, as the findings property names its situations. */
type Feature =
	| Hazard
	| "no entries"
	| "two trees side by side"
	| "a dest outside vendor/"
	| "a dest under another's"
	| "a dest another's name prefixes"
	| "a dest listed twice"
	| "a recorded tree"
	| "a drifted tree"
	| "a dest that is no directory"

export const featuresOf = (layout: Layout): ReadonlyArray<Feature> => {
	const shaped: ReadonlyArray<readonly [Feature, boolean]> = [
		["no entries", layout.layout === "none"],
		["two trees side by side", layout.layout === "side by side"],
		["a dest outside vendor/", layout.layout === "outside vendor/"],
		["a dest under another's", layout.layout === "under another's"],
		["a dest another's name prefixes", layout.layout === "name prefixed"],
		["a dest listed twice", layout.layout === "listed twice"],
		["a recorded tree", Arr.contains(layout.trees, "recorded")],
		["a drifted tree", Arr.contains(layout.trees, "drifted")],
		["a dest that is no directory", Arr.contains(layout.trees, "absent")]
	]
	return [
		...Arr.filter(HAZARDS, (hazard) => holds(layout, hazard)),
		...Arr.flatMap(shaped, ([feature, held]) => (held ? [feature] : []))
	]
}

/** The edits a working tree may hold over the vendored tree its index records. */
type Edit =
	| "a file changed"
	| "a file made executable"
	| "a file deleted"
	| "a file added"
	| "a symbolic link added"
	| "an ignored file added"
	| "a file replaced by a directory"
	| "a directory replaced by a symbolic link to its copy"
	| "the dest replaced by a symbolic link to its copy"

const EDITS: ReadonlyArray<Edit> = [
	"a file changed",
	"a file made executable",
	"a file deleted",
	"a file added",
	"a symbolic link added",
	"an ignored file added",
	"a file replaced by a directory",
	"a directory replaced by a symbolic link to its copy",
	"the dest replaced by a symbolic link to its copy"
]

/** A checkout of the tree property: the edits its working tree holds over its index. */
type Checkout = Readonly<{ edits: ReadonlyArray<Edit> }>

export const checkouts = finite((source): Checkout => ({
	edits: source.draw(subset(EDITS, { min: 0, max: EDITS.length }))
})) satisfies FiniteSpace<Checkout>

export const checkoutFeaturesOf = (checkout: Checkout): ReadonlyArray<Edit | "no edit"> =>
	Arr.isReadonlyArrayNonEmpty(checkout.edits) ? checkout.edits : ["no edit"]

/** The dest the tree property vendors a tree at. */
const DEST = "vendor/den"

/**
 * The vendored tree's committed files, by their paths under the dest: names git sorts by their bytes ("a-b" before
 * "a.b" before the tree "a" before "a0", which a tree sorted by its bare name would put first), a file of a nested
 * tree, and an executable.
 */
const COMMITTED = ["a-b", "a.b", "a/b", "a/c/d", "a0"] as const

/** The committed file its owner may execute. */
const EXECUTABLE_FILE = "a.b"

/** The committed symbolic link, and its target. */
const LINK = "link"
const LINK_TARGET = "a0"

/** Every git command of a checkout runs with an identity, and the commit with no configuration of the machine's. */
const GIT_ENV: Readonly<Record<string, string>> = Object.freeze({
	GIT_AUTHOR_NAME: "vendoring",
	GIT_AUTHOR_EMAIL: "vendoring@localhost",
	GIT_COMMITTER_NAME: "vendoring",
	GIT_COMMITTER_EMAIL: "vendoring@localhost",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1"
})

/** Runs git in a directory with `env` beside the process's own, answering its output, failing the case where it
 * fails. */
const git = Effect.fn("git")(function* (
	cwd: string,
	args: ReadonlyArray<string>,
	env: Readonly<Record<string, string>>
) {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const [stdout, status] = yield* spawner
		.spawn(ChildProcess.make("git", args, { cwd, stdin: "ignore", extendEnv: true, env }))
		.pipe(
			Effect.flatMap((handle) =>
				Effect.all([handle.stdout.pipe(Stream.decodeText, Stream.mkString), handle.exitCode], {
					concurrency: "unbounded"
				})
			),
			Effect.scoped
		)
	if (status !== 0) {
		return yield* DevtoolFailure.make({
			detail: `git ${Arr.join(args, " ")} exited ${String(status)} in ${cwd}`
		})
	}
	return Str.trim(stdout)
})

/** Writes a file, its directory made first. */
const written = Effect.fn("written")(function* (file: string, text: string) {
	const fs = yield* FileSystem.FileSystem
	yield* fs.makeDirectory(Arr.join(Arr.dropRight(Str.split("/")(file), 1), "/"), {
		recursive: true
	})
	yield* fs.writeFileString(file, text)
})

/** A directory moved to `copy`, outside the repository, and a symbolic link to it left in its place. */
const linkedToCopy = Effect.fn("linkedToCopy")(function* (directory: string, copy: string) {
	const fs = yield* FileSystem.FileSystem
	yield* fs.rename(directory, copy)
	yield* fs.symlink(copy, directory)
})

/**
 * The edits of a checkout, made in the working tree of the repository at `root` over its committed dest, `scratch`
 * outside it holding the copies a link points to: the dest's own link is made last, of the dest every other edit left.
 */
const edited = Effect.fn("edited")(function* (
	root: string,
	scratch: string,
	edits: ReadonlyArray<Edit>
) {
	const fs = yield* FileSystem.FileSystem
	const dest = `${root}/${DEST}`
	const made = {
		"a file changed": written(`${dest}/a/b`, "changed\n"),
		"a file made executable": fs.chmod(`${dest}/a-b`, 0o755),
		"a file deleted": fs.remove(`${dest}/a/c/d`),
		"a file added": written(`${dest}/new/e`, "added\n"),
		"a symbolic link added": fs.symlink("../a/b", `${dest}/new/link`),
		"an ignored file added": written(`${dest}/debug.log`, "ignored\n"),
		"a file replaced by a directory": fs
			.remove(`${dest}/a0`)
			.pipe(Effect.andThen(written(`${dest}/a0/f`, "now a directory's\n"))),
		"a directory replaced by a symbolic link to its copy": linkedToCopy(
			`${dest}/a/c`,
			`${scratch}/c`
		),
		"the dest replaced by a symbolic link to its copy": Effect.void
	} satisfies Readonly<Record<Edit, Effect.Effect<void, unknown, FileSystem.FileSystem>>>
	yield* fs.makeDirectory(`${dest}/new`, { recursive: true })
	yield* Effect.forEach(edits, (edit) => made[edit], { discard: true })
	if (Arr.contains(edits, "the dest replaced by a symbolic link to its copy")) {
		yield* linkedToCopy(dest, `${scratch}/den`)
	}
})

/**
 * A checkout written as a real repository under a fresh directory: its root's .gitignore (ignoring *.log) and
 * package.json, and the vendored tree at vendor/den, committed; then the checkout's edits, a change to the root's
 * package.json and an untracked file of the root's own, which no dest's tree holds. And the tree destTreesUnder reads
 * of the dest there, with the one git records of it: `git add -A` of the dest into a copy of the index, and `git
 * write-tree --prefix` of the dest, run with the process's own git configuration, as destTreesUnder's git runs, or no
 * directory where that index holds nothing under the dest (a link in its place).
 */
export const treesOf = (checkout: Checkout) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "vendoring-" })
		const root = `${scratch}/root`
		const dest = `${root}/${DEST}`
		yield* fs.makeDirectory(root, { recursive: true })
		yield* git(root, ["init", "-q", "-b", "main"], GIT_ENV)
		yield* written(`${root}/.gitignore`, "*.log\n")
		yield* written(`${root}/package.json`, "{}\n")
		yield* Effect.forEach(COMMITTED, (path) => written(`${dest}/${path}`, `${path}\n`), {
			discard: true
		})
		yield* fs.chmod(`${dest}/${EXECUTABLE_FILE}`, 0o755)
		yield* fs.symlink(LINK_TARGET, `${dest}/${LINK}`)
		yield* git(root, ["add", "--", ".gitignore", "package.json", DEST], GIT_ENV)
		yield* git(root, ["commit", "-qm", "vendor den"], GIT_ENV)
		yield* edited(root, scratch, checkout.edits)
		yield* written(`${root}/package.json`, '{ "private": true }\n')
		yield* written(`${root}/notes.txt`, "the root's own\n")
		const read = yield* destTreesUnder(root, [DEST])
		const index = `${scratch}/index`
		yield* fs.copyFile(`${root}/.git/index`, index)
		const own = { GIT_INDEX_FILE: index }
		yield* git(root, ["add", "-A", "--", DEST], own)
		const listed = yield* git(root, ["ls-files", "-z"], own)
		const staged = Str.split("\0")(listed)
		const recorded = Arr.some(staged, Str.startsWith(`${DEST}/`))
			? yield* git(root, ["write-tree", `--prefix=${DEST}/`], own)
			: "no directory"
		const tree = Option.flatten(Arr.head(read.trees))
		return {
			read: Option.match(tree, { onNone: () => "no directory", onSome: (held) => held.tree }),
			recorded
		}
	})
