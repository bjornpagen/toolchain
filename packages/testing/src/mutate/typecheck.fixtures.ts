import { Array as Arr } from "effect"
import { boolean, element, finite, type Gen, int } from "#gen.ts"
import { JAVASCRIPT } from "#mutate/typecheck.ts"

/** How a file reads its parent: through a value import, or through `import type` alone. */
const EDGES = ["value", "type"] as const

type Edge = (typeof EDGES)[number]

/**
 * What the mutant of f0 changes:
 *
 * - declaration: `n` becomes a string, so its type, f0's surface, changes, and a file that uses `N` as a number no
 *   longer typechecks;
 * - literal: `n` becomes another number, so its type, `1` or `2`, and f0's surface change, but no file's use breaks;
 * - body: the body of `k`, whose return type is annotated, becomes a string, a type error in f0 alone, its surface
 *   kept;
 * - value: the body of `k` becomes another number, no type error anywhere, its surface kept.
 */
const MUTATIONS = ["declaration", "literal", "body", "value"] as const

type Mutation = (typeof MUTATIONS)[number]

/**
 * Where the package's files stand in the repository, whose own tsconfig includes the files of its root:
 *
 * - root: at the repository's root, held by the repository's tsconfig;
 * - package: in `pkg/`, a package of its own with its own tsconfig, which the repository's never includes, as grizzle's
 *   CLI generator is;
 * - read: in `pkg/` with its own tsconfig too, but f0 read by the repository's own file, which uses its `N` as a number,
 *   so the repository's program holds f0 as well, as grizzle's root tests hold its engine;
 * - stray: in `stray/`, which no tsconfig holds.
 */
const PLACEMENTS = ["root", "package", "read", "stray"] as const

type Placement = (typeof PLACEMENTS)[number]

/**
 * A package of files: f0 exports a number `n`, its type `N` and a function `k` whose return type is annotated; each
 * later file reads its parent's `n` and `N` through a value import or a type import and exports its own; a stranger
 * reads nothing. One file (or the stranger) uses `N` as a number, and holds a type error of its own, unmutated, when it
 * is `broken`. The mutant of f0 changes what `mutation` says. The package stands where `placement` says.
 */
type Package = Readonly<{
	parents: ReadonlyArray<Readonly<{ parent: number; edge: Edge }>>
	user: number
	broken: boolean
	mutation: Mutation
	placement: Placement
}>

export const packageGen: Gen<Package> = (source) => {
	const files = source.draw(int(1, 4))
	const parents = Array.from({ length: files - 1 }, (_, index) => ({
		parent: source.draw(int(0, index)),
		edge: source.draw(element(EDGES))
	}))
	const stranger = source.draw(boolean)
	return {
		parents,
		user: stranger ? -1 : source.draw(int(0, files - 1)),
		broken: source.draw(boolean),
		mutation: source.draw(element(MUTATIONS)),
		placement: source.draw(element(PLACEMENTS))
	}
}

/** The use of `N` as a number, and the user's own type error when the package is broken. */
const useOf = (pkg: Package) =>
	`export const used = (x: N): number => x\n${pkg.broken ? "export const broken: string = 1\n" : ""}`

/** f0's text with `n` and `k`'s body as given, and the use when f0 is the user. */
const rootOf = (pkg: Package, n: string, k: string) =>
	`export const n = ${n}\nexport type N = typeof n\nexport const k = (): number => ${k}\n${pkg.user === 0 ? useOf(pkg) : ""}`

/** f0's own text. */
const rootText = (pkg: Package) => rootOf(pkg, "1", "1")

/** f0's text with the package's mutation applied. */
export const mutantText = (pkg: Package) => {
	switch (pkg.mutation) {
		case "declaration":
			return rootOf(pkg, '"one"', "1")
		case "literal":
			return rootOf(pkg, "2", "1")
		case "body":
			return rootOf(pkg, "1", '"one"')
		case "value":
			return rootOf(pkg, "1", "2")
	}
}

/** A tsconfig typing the files of its own folder. */
const TSCONFIG = `{"compilerOptions":{"strict":true,"noEmit":true,"target":"esnext","module":"nodenext","allowImportingTsExtensions":true,"types":[],"lib":["esnext"]},"include":["*.ts"]}`

/**
 * Each placement's folder for the package's files, from the repository's root; the files it adds there beside them, a
 * package's own tsconfig; and whether the repository's own file reads f0.
 */
const PLACED: Readonly<
	Record<
		Placement,
		Readonly<{ folder: string; files: ReadonlyArray<readonly [string, string]>; read: boolean }>
	>
> = {
	root: { folder: "", files: [], read: false },
	package: { folder: "pkg/", files: [["tsconfig.json", TSCONFIG]], read: false },
	read: { folder: "pkg/", files: [["tsconfig.json", TSCONFIG]], read: true },
	stray: { folder: "stray/", files: [], read: false }
}

/** The path of the package's file `name` from the repository's root. */
export const pathOf = (pkg: Package, name: string) => `${PLACED[pkg.placement].folder}${name}`

/**
 * The repository's own file, at its root, with `r` as given: a number of its own, after a use of f0's `N` as a number
 * where its placement reads f0.
 */
const ownOf = (pkg: Package, r: string) => {
	const reader = `import type { N } from "./${pathOf(pkg, "f0.ts")}"\nexport const used = (x: N): number => x\n`
	return `${PLACED[pkg.placement].read ? reader : ""}export const r: number = ${r}\n`
}

/** The repository's own file's mutant: a type error of its own. */
export const ownMutantText = (pkg: Package) => ownOf(pkg, '"one"')

/** The text of each file of the package, by its name, and the stranger's. */
const packageFilesOf = (pkg: Package): ReadonlyArray<readonly [string, string]> => {
	const later = Arr.map(pkg.parents, ({ parent, edge }, index): readonly [string, string] => {
		const body =
			edge === "value"
				? `import { n as m } from "./f${String(parent)}.ts"\nexport const n = m\nexport type N = typeof n\n`
				: `import type { N as M } from "./f${String(parent)}.ts"\nexport type N = M\nexport const n = 0 as unknown as N\n`
		return [`f${String(index + 1)}.ts`, pkg.user === index + 1 ? `${body}${useOf(pkg)}` : body]
	})
	return [
		["f0.ts", rootText(pkg)],
		...later,
		["stranger.ts", `export type N = number\n${pkg.user === -1 ? useOf(pkg) : ""}`]
	]
}

/**
 * The repository's files, by their paths from its root: its package.json and its tsconfig, its own file at `own.ts`,
 * and the package's files where the package stands, with what its placement adds beside them.
 */
export const filesOf = (pkg: Package): ReadonlyArray<readonly [string, string]> => [
	["package.json", `{"type":"module"}`],
	["tsconfig.json", TSCONFIG],
	["own.ts", ownOf(pkg, "1")],
	...Arr.map(
		[...PLACED[pkg.placement].files, ...packageFilesOf(pkg)],
		([name, text]) => [pathOf(pkg, name), text] as const
	)
]

/** The path from f0 to the user, by the edges it crosses: none for the stranger. */
export const edgesTo = (pkg: Package): ReadonlyArray<Edge> => {
	const edges: Array<Edge> = []
	for (let at = pkg.user; at > 0;) {
		const { parent, edge } = Arr.getUnsafe(pkg.parents, at - 1)
		edges.push(edge)
		at = parent
	}
	return edges
}

/**
 * What typing the mutant must answer, the same whether the user's file holds an error of its own unmutated or not:
 * invalid exactly when the mutant puts a type error in a file that reads it, the repository's own file among them
 * where it reads f0.
 */
const invalidOf = (pkg: Package): boolean => {
	switch (pkg.mutation) {
		case "declaration":
			return pkg.user !== -1 || PLACED[pkg.placement].read
		case "literal":
			return false
		case "body":
			return true
		case "value":
			return false
	}
}

/**
 * What a session answers of f0's mutant, of the user's file as it is, and of the repository's own file's mutant, in
 * turn, wherever the package stands: f0's mutant as invalidOf says, the user's file valid, the own file's mutant
 * invalid, each file typed by the tsconfig that holds it. A package no tsconfig holds is refused.
 */
export const verdictsOf = (pkg: Package) =>
	pkg.placement === "stray" ? "refused" : { invalid: invalidOf(pkg), after: false, own: true }

/** Every extension of a script. */
export const scripts = finite((source) => source.draw(element(JAVASCRIPT)))
