import { boolean, element, finite, type Gen, subset } from "@bjornpagen/testing/gen"
import { Array as Arr, Effect, FileSystem, Order, Stream, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { DevtoolFailure } from "#shared/devtool.ts"
import { filesNamed, ownPackagesUnder, submoduleInputsUnder, treeFilesUnder } from "#shared/git.ts"
import { VENDORED_MANIFEST } from "#shared/vendored.ts"

/**
 * The repositories the submodule-inputs property draws (git.test.ts): a root holding up to two submodules, which
 * .gitmodules names, each with the files a submodule's checkout holds or lacks, files of the root's own beside them,
 * and the repository-relative paths a style option names among all of these: a submodule's file that is there, one
 * that is not, a submodule's directory, and a file of the root's own. And the inputs the contract reads off one.
 */

/** A path a repository may hold, by whose it is: a submodule's (in one of SUBMODULES) or the root's own. */
type Place = Readonly<{ path: string; owner: "submodule" | "root" }>

/** The submodules a root may hold, by their paths. */
const SUBMODULES = ["packages/qti-pie", "vendor/toolchain"] as const

/** The paths a repository's files and a style option's names are drawn from. */
const PLACES: ReadonlyArray<Place> = [
	{ path: "packages/qti-pie/packages/plate/src/vocabulary.ts", owner: "submodule" },
	{ path: "packages/qti-pie/README.md", owner: "submodule" },
	{ path: "vendor/toolchain/packages/devtools/src/style/engine.ts", owner: "submodule" },
	{ path: "packages/qti-pie-notes/vocabulary.ts", owner: "root" },
	{ path: "packages/qti-app/src/web.ts", owner: "root" },
	{ path: "vendor/toolchain.md", owner: "root" }
]

/** A repository: the submodules .gitmodules names, the places it holds a file at, and the paths its options name. */
type Repository = Readonly<{
	submodules: ReadonlyArray<string>
	held: ReadonlyArray<string>
	named: ReadonlyArray<string>
}>

export const repositories: Gen<Repository> = (source) => ({
	submodules: source.draw(subset(SUBMODULES, { min: 0, max: 2 })),
	held: source.draw(
		subset(
			Arr.map(PLACES, (place) => place.path),
			{ min: 0, max: PLACES.length }
		)
	),
	named: [
		...source.draw(
			subset(
				Arr.map(PLACES, (place) => place.path),
				{ min: 0, max: PLACES.length }
			)
		),
		...(source.draw(boolean)
			? [source.draw(element(["packages/qti-pie/", "vendor/toolchain/packages/"]))]
			: [])
	]
})

/** What a repository's named paths are, as the property names its situations. */
type Feature =
	| "a submodule's file named"
	| "a submodule's missing file named"
	| "a submodule's directory named"
	| "a root file named"
	| "a submodule's file not named"

/** Whether a path lies in one of the repository's submodules. */
const inSubmodules =
	(repository: Repository) =>
	(path: string): boolean =>
		Arr.some(
			repository.submodules,
			(submodule) => path === submodule || Str.startsWith(`${submodule}/`)(path)
		)

export const featuresOf = (repository: Repository): ReadonlyArray<Feature> => {
	const inside = inSubmodules(repository)
	return [
		...(Arr.some(
			repository.named,
			(path) => inside(path) && !Str.endsWith("/")(path) && Arr.contains(repository.held, path)
		)
			? ["a submodule's file named" as const]
			: []),
		...(Arr.some(
			repository.named,
			(path) => inside(path) && !Str.endsWith("/")(path) && !Arr.contains(repository.held, path)
		)
			? ["a submodule's missing file named" as const]
			: []),
		...(Arr.some(repository.named, (path) => Str.endsWith("/")(path) && inside(path))
			? ["a submodule's directory named" as const]
			: []),
		...(Arr.some(repository.named, (path) => !inside(path)) ? ["a root file named" as const] : []),
		...(Arr.some(repository.held, (path) => inside(path) && !Arr.contains(repository.named, path))
			? ["a submodule's file not named" as const]
			: [])
	]
}

/**
 * The inputs the contract reads off a repository at `root`: every named path that is a file (no trailing `/`), lies in a
 * submodule .gitmodules names, and is held, as an absolute path, once each, in path order.
 */
export const expectedOf = (root: string, repository: Repository): ReadonlyArray<string> =>
	Arr.sort(
		Arr.dedupe(
			Arr.map(
				Arr.filter(
					repository.named,
					(path) =>
						!Str.endsWith("/")(path) &&
						inSubmodules(repository)(path) &&
						Arr.contains(repository.held, path)
				),
				(path) => `${root}/${path}`
			)
		),
		Order.String
	)

/** The repository written under a fresh directory, and what submoduleInputsUnder reads off it there. */
export const inputsOf = (repository: Repository) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const root = yield* fs.makeTempDirectoryScoped({ prefix: "submodule-inputs-" })
		yield* fs.writeFileString(
			`${root}/.gitmodules`,
			Arr.join(
				Arr.map(
					repository.submodules,
					(path) =>
						`[submodule "${path}"]\n\tpath = ${path}\n\turl = https://example.invalid/${path}.git\n`
				),
				""
			)
		)
		yield* Effect.forEach(
			repository.held,
			(path) =>
				Effect.andThen(
					fs.makeDirectory(`${root}/${Arr.join(Arr.dropRight(Str.split("/")(path), 1), "/")}`, {
						recursive: true
					}),
					fs.writeFileString(`${root}/${path}`, `// ${path}\n`)
				),
			{ discard: true }
		)
		const inputs = yield* submoduleInputsUnder(root, repository.named)
		return { root, inputs }
	})

/** The submodules a workspace may hold, a vendored toolchain among them, as edullm and every consumer vendor. */
const WORKSPACE_SUBMODULES = ["vendor/toolchain", "packages/qti-pie"] as const

/** The trees a workspace may vendor by snapshot, which vendor/VENDORED.json lists, as metis vendors: one under vendor/,
 * and one a legacy app of the root's own vendors under its own directory. */
const WORKSPACE_SNAPSHOTS = ["vendor/den", "legacy/app/vendor/qti-pie"] as const

/**
 * The workspace packages a root may list, by where they lie: a submodule's (and a package of the repository that
 * submodule vendors in turn, under it), a vendored tree's, and the root's own, one of whose names a submodule's or a
 * vendored tree's is a prefix of, and one a vendored tree lies under.
 */
const WORKSPACE_PACKAGES = [
	"vendor/toolchain/packages/testing",
	"packages/qti-pie",
	"packages/qti-pie/packages/plate",
	"packages/qti-pie/vendor/grizzle/packages/engine",
	"packages/qti-pie-notes",
	"packages/qti-app",
	"vendor/toolchain-notes",
	"vendor/den",
	"vendor/den/packages/core",
	"vendor/den-notes",
	"legacy/app",
	"legacy/app/vendor/qti-pie/packages/plate"
] as const

/** A workspace: the submodules .gitmodules names, the trees vendor/VENDORED.json lists (none: no manifest) and the
 * packages pnpm-workspace.yaml selects. */
type Workspace = Readonly<{
	submodules: ReadonlyArray<string>
	snapshots: ReadonlyArray<string>
	packages: ReadonlyArray<string>
}>

export const workspaces: Gen<Workspace> = (source) => ({
	submodules: source.draw(subset(WORKSPACE_SUBMODULES, { min: 0, max: 2 })),
	snapshots: source.draw(subset(WORKSPACE_SNAPSHOTS, { min: 0, max: 2 })),
	packages: source.draw(subset(WORKSPACE_PACKAGES, { min: 1, max: WORKSPACE_PACKAGES.length }))
})

/** What a workspace's packages are, as the own-packages property names its situations. */
type PackageFeature =
	| "a submodule's own package"
	| "a package under a submodule"
	| "a nested repository's package"
	| "an own package a submodule's name prefixes"
	| "a submodule not listed in .gitmodules"
	| "a vendored tree's own package"
	| "a package under a vendored tree"
	| "a package of a vendored tree outside vendor/"
	| "an own package a vendored tree's name prefixes"
	| "an own package a vendored tree lies under"

export const packageFeaturesOf = (workspace: Workspace): ReadonlyArray<PackageFeature> => {
	const listed = (path: string) => Arr.contains(workspace.submodules, path)
	const snapshot = (path: string) => Arr.contains(workspace.snapshots, path)
	const holds = (path: string) => Arr.contains(workspace.packages, path)
	return [
		...(listed("packages/qti-pie") && holds("packages/qti-pie")
			? ["a submodule's own package" as const]
			: []),
		...((listed("packages/qti-pie") && holds("packages/qti-pie/packages/plate")) ||
		(listed("vendor/toolchain") && holds("vendor/toolchain/packages/testing"))
			? ["a package under a submodule" as const]
			: []),
		...(listed("packages/qti-pie") && holds("packages/qti-pie/vendor/grizzle/packages/engine")
			? ["a nested repository's package" as const]
			: []),
		...((listed("packages/qti-pie") && holds("packages/qti-pie-notes")) ||
		(listed("vendor/toolchain") && holds("vendor/toolchain-notes"))
			? ["an own package a submodule's name prefixes" as const]
			: []),
		...(Arr.some(
			WORKSPACE_SUBMODULES,
			(path) => !listed(path) && Arr.some(workspace.packages, Str.startsWith(path))
		)
			? ["a submodule not listed in .gitmodules" as const]
			: []),
		...(snapshot("vendor/den") && holds("vendor/den")
			? ["a vendored tree's own package" as const]
			: []),
		...(snapshot("vendor/den") && holds("vendor/den/packages/core")
			? ["a package under a vendored tree" as const]
			: []),
		...(snapshot("legacy/app/vendor/qti-pie") && holds("legacy/app/vendor/qti-pie/packages/plate")
			? ["a package of a vendored tree outside vendor/" as const]
			: []),
		...(snapshot("vendor/den") && holds("vendor/den-notes")
			? ["an own package a vendored tree's name prefixes" as const]
			: []),
		...(snapshot("legacy/app/vendor/qti-pie") && holds("legacy/app")
			? ["an own package a vendored tree lies under" as const]
			: [])
	]
}

/** The packages the contract calls the root's own: every listed one not at or under a submodule .gitmodules names or a
 * tree vendor/VENDORED.json lists. */
export const ownExpectedOf = (root: string, workspace: Workspace): ReadonlyArray<string> =>
	Arr.map(
		Arr.filter(
			workspace.packages,
			(path) =>
				!Arr.some(
					[...workspace.submodules, ...workspace.snapshots],
					(foreign) => path === foreign || Str.startsWith(`${foreign}/`)(path)
				)
		),
		(path) => `${root}/${path}`
	)

/** vendor/VENDORED.json listing `dests`, each entry with the keys the dev tools read and one of vendor-sync's own (its
 * upstream), which they pass over. */
const vendoredManifestOf = (dests: ReadonlyArray<string>): string =>
	`{ "version": 1, "entries": [${Arr.join(
		Arr.map(
			dests,
			(dest) =>
				`{ "name": "${Arr.lastNonEmpty(Str.split("/")(dest))}", "dest": "${dest}", "treeSha": "4b825dc642cb6eb9a060e54bf8d69288fbee4904", "upstream": { "url": "https://example.invalid/${dest}.git" } }`
		),
		", "
	)}] }\n`

/** The workspace's .gitmodules written under a fresh directory, and the packages ownPackagesUnder keeps there. */
export const ownPackagesOf = (workspace: Workspace) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const root = yield* fs.makeTempDirectoryScoped({ prefix: "own-packages-" })
		yield* fs.writeFileString(
			`${root}/.gitmodules`,
			Arr.join(
				Arr.map(
					workspace.submodules,
					(path) =>
						`[submodule "${path}"]\n\tpath = ${path}\n\turl = https://example.invalid/${path}.git\n`
				),
				""
			)
		)
		if (Arr.isReadonlyArrayNonEmpty(workspace.snapshots)) {
			yield* fs.makeDirectory(`${root}/vendor`, { recursive: true })
			yield* fs.writeFileString(
				`${root}/${VENDORED_MANIFEST}`,
				vendoredManifestOf(workspace.snapshots)
			)
		}
		const own = yield* ownPackagesUnder(
			root,
			Arr.map(workspace.packages, (path) => `${root}/${path}`)
		)
		return { root, own }
	})

/**
 * The trees the files-named property draws (git.test.ts), each real git repositories in a fresh directory: a root
 * holding a pnpm workspace of its own, another of its own deeper in its tree or not, a vendored toolchain as a
 * submodule (cloned, left uninitialized, its directory removed), as a snapshot (its files the root's own, at a dest
 * vendor/VENDORED.json lists), or none, and a vendored qti-pie (cloned, or none) that
 * vendors grizzle in turn (cloned, left uninitialized, or not vendored); every repository holds a workspace manifest at
 * its root, one under node_modules, which .gitignore ignores, and a file whose name only ends like one.
 */
type Tree = Readonly<{
	ownNested: boolean
	toolchain: "absent" | "cloned" | "uninitialized" | "removed" | "snapshot"
	qtiPie: "absent" | "alone" | "with grizzle" | "with grizzle uninitialized"
}>

export const trees = finite((source): Tree => ({
	ownNested: source.draw(boolean),
	toolchain: source.draw(
		element(["absent", "cloned", "uninitialized", "removed", "snapshot"] as const)
	),
	qtiPie: source.draw(
		element(["absent", "alone", "with grizzle", "with grizzle uninitialized"] as const)
	)
}))

/** What a tree holds, as the files-named property names its situations. */
type TreeFeature =
	| "an own workspace deeper in the tree"
	| "a cloned submodule's workspace"
	| "an uninitialized submodule"
	| "a submodule whose directory is gone"
	| "a submodule's submodule's workspace"
	| "an uninitialized submodule of a submodule"
	| "a vendored tree's workspace"

export const treeFeaturesOf = (tree: Tree): ReadonlyArray<TreeFeature> => {
	const reached: ReadonlyArray<readonly [TreeFeature, boolean]> = [
		["an own workspace deeper in the tree", tree.ownNested],
		["a cloned submodule's workspace", tree.toolchain === "cloned" || tree.qtiPie !== "absent"],
		["an uninitialized submodule", tree.toolchain === "uninitialized"],
		["a submodule whose directory is gone", tree.toolchain === "removed"],
		["a submodule's submodule's workspace", tree.qtiPie === "with grizzle"],
		["an uninitialized submodule of a submodule", tree.qtiPie === "with grizzle uninitialized"],
		["a vendored tree's workspace", tree.toolchain === "snapshot"]
	]
	return Arr.flatMap(reached, ([feature, holds]) => (holds ? [feature] : []))
}

/** The manifest the property finds. */
const MANIFEST = "pnpm-workspace.yaml"

/** The workspace manifests the contract finds in a tree rooted at `root`: every one a repository of it holds on disk,
 * none ignored and none whose name only ends like one, in path order. */
export const treeExpectedOf = (root: string, tree: Tree): ReadonlyArray<string> =>
	Arr.sort(
		Arr.map(
			[
				MANIFEST,
				...(tree.ownNested ? [`packages/editor/${MANIFEST}`] : []),
				...(tree.toolchain === "cloned" || tree.toolchain === "snapshot"
					? [`vendor/toolchain/${MANIFEST}`]
					: []),
				...(tree.qtiPie === "absent" ? [] : [`packages/qti-pie/${MANIFEST}`]),
				...(tree.qtiPie === "with grizzle" ? [`packages/qti-pie/vendor/grizzle/${MANIFEST}`] : [])
			],
			(path) => `${root}/${path}`
		),
		Order.String
	)

/** Every git command of a case runs with an identity, local file transport for submodules, and no configuration of the
 * machine's. */
const GIT_ENV: Readonly<Record<string, string>> = Object.freeze({
	GIT_AUTHOR_NAME: "files-named",
	GIT_AUTHOR_EMAIL: "files-named@localhost",
	GIT_COMMITTER_NAME: "files-named",
	GIT_COMMITTER_EMAIL: "files-named@localhost",
	GIT_ALLOW_PROTOCOL: "file",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1"
})

/** Runs git in a directory, failing the case where it fails, and answers what it prints, trimmed (a commit's id, for
 * `rev-parse HEAD`). */
export const git = Effect.fn("git")(function* (cwd: string, args: ReadonlyArray<string>) {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const [output, status] = yield* spawner
		.spawn(
			ChildProcess.make("git", ["-c", "protocol.file.allow=always", ...args], {
				cwd,
				stdin: "ignore",
				extendEnv: true,
				env: GIT_ENV
			})
		)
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
	return Str.trim(output)
})

/** A repository's files at `directory`: a workspace manifest at its root, one ignored under node_modules, a file whose
 * name only ends like one, and the files `extra` names. */
const filesAt = Effect.fn("filesAt")(function* (directory: string, extra: ReadonlyArray<string>) {
	const fs = yield* FileSystem.FileSystem
	yield* Effect.forEach(
		[".gitignore", MANIFEST, `node_modules/x/${MANIFEST}`, `docs/not-${MANIFEST}`, ...extra],
		(path) =>
			Effect.andThen(
				fs.makeDirectory(`${directory}/${Arr.join(Arr.dropRight(Str.split("/")(path), 1), "/")}`, {
					recursive: true
				}),
				fs.writeFileString(
					`${directory}/${path}`,
					path === ".gitignore" ? "node_modules\n" : "packages: []\n"
				)
			),
		{ discard: true }
	)
})

/** A repository at `directory` with its files (filesAt) and the files `extra` names, committed. */
export const repositoryAt = Effect.fn("repositoryAt")(function* (
	directory: string,
	extra: ReadonlyArray<string>
) {
	const fs = yield* FileSystem.FileSystem
	yield* fs.makeDirectory(directory, { recursive: true })
	yield* git(directory, ["init", "-q", "-b", "main"])
	yield* filesAt(directory, extra)
	yield* git(directory, ["add", "-A"])
	yield* git(directory, ["commit", "-qm", "init"])
})

/** Adds the repository at `source` as a submodule of the one at `directory`, at `path`, and commits it. */
export const submoduleAdded = (directory: string, source: string, path: string) =>
	Effect.andThen(
		git(directory, ["submodule", "add", "-q", source, path]),
		git(directory, ["commit", "-qm", `vendor ${path}`])
	)

/** The tree written under a fresh directory, and what filesNamed finds of the workspace manifests there. */
export const manifestsFoundIn = (tree: Tree) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "files-named-" })
		const root = `${scratch}/root`
		yield* repositoryAt(root, tree.ownNested ? [`packages/editor/${MANIFEST}`] : [])
		if (tree.toolchain !== "absent" && tree.toolchain !== "snapshot") {
			yield* repositoryAt(`${scratch}/toolchain`, [])
			yield* submoduleAdded(root, `${scratch}/toolchain`, "vendor/toolchain")
			if (tree.toolchain !== "cloned") {
				yield* git(root, ["submodule", "deinit", "-q", "-f", "vendor/toolchain"])
			}
			if (tree.toolchain === "removed") {
				yield* fs.remove(`${root}/vendor/toolchain`, { recursive: true })
			}
		}
		if (tree.toolchain === "snapshot") {
			yield* filesAt(`${root}/vendor/toolchain`, [])
			yield* fs.writeFileString(
				`${root}/${VENDORED_MANIFEST}`,
				vendoredManifestOf(["vendor/toolchain"])
			)
			yield* git(root, ["add", "-A"])
			yield* git(root, ["commit", "-qm", "vendor toolchain by snapshot"])
		}
		if (tree.qtiPie !== "absent") {
			yield* repositoryAt(`${scratch}/qti-pie`, [])
			if (tree.qtiPie !== "alone") {
				yield* repositoryAt(`${scratch}/grizzle`, [])
				yield* submoduleAdded(`${scratch}/qti-pie`, `${scratch}/grizzle`, "vendor/grizzle")
			}
			yield* submoduleAdded(root, `${scratch}/qti-pie`, "packages/qti-pie")
			if (tree.qtiPie === "with grizzle") {
				yield* git(`${root}/packages/qti-pie`, ["submodule", "update", "--init", "-q"])
			}
		}
		const files = yield* treeFilesUnder(root)
		const found = filesNamed(files, MANIFEST)
		return { root, found }
	})
