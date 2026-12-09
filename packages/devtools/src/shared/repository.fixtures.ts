/**
 * What repository.test.ts reads: a vendored repository's workspace nested in the workspaces of the repositories that
 * vendor it, as edullm vendors qti-pie, which vendors grizzle, each a pnpm workspace of its own, and where in the
 * vendored repository the dev tools start.
 */
import { element, finite } from "@bjornpagen/testing/gen"
import { Array as Arr, Effect, FileSystem, Path } from "effect"
import { relativeTo, repositoryAt } from "#shared/repository.ts"

/** The vendored repository, from the consumer's root, grizzle where qti-pie vendors it: its workspace selects
 * packages/*. */
const VENDORED = "packages/qti-pie/vendor/grizzle"

/** The repository between, qti-pie, which vendors grizzle and which the consumer vendors in turn. */
const BETWEEN = "packages/qti-pie"

/** The vendored repository's package, which its packages/* selects. */
const PACKAGE = `${VENDORED}/packages/text`

/**
 * A package the dev tools may start in: its path from the consumer's root and from the repository between's, and the
 * dir/* glob, from the consumer's root, that selects it with every package beside it.
 */
type Member = Readonly<{ path: string; fromBetween: string; besides: string }>

/** The vendored repository's package, and its root's own. */
const MEMBERS = {
	package: {
		path: PACKAGE,
		fromBetween: "vendor/grizzle/packages/text",
		besides: `${VENDORED}/packages/*`
	},
	root: { path: VENDORED, fromBetween: "vendor/grizzle", besides: "packages/qti-pie/vendor/*" }
} as const satisfies Readonly<Record<string, Member>>

/** How a workspace above the vendored repository's holds the package the dev tools start in. */
type Listing = "absent" | "lists it not" | "lists it" | "lists its directory's every package"

/**
 * A layout: where the dev tools start in the vendored repository (its package, a directory under its package, or its
 * root, whose package is the root's own); how the repository between holds the package (no workspace, a workspace that
 * lists others, one that lists it by a plain glob); and how the consumer at the top does, by a dir/* glob too.
 */
type Layout = Readonly<{
	start: "package" | "under its package" | "root"
	between: Exclude<Listing, "lists its directory's every package">
	consumer: Listing
}>

export const layouts = finite((source): Layout => ({
	start: source.draw(element(["package", "under its package", "root"] as const)),
	between: source.draw(element(["absent", "lists it not", "lists it"] as const)),
	consumer: source.draw(
		element(["absent", "lists it not", "lists it", "lists its directory's every package"] as const)
	)
}))

/** The package the dev tools start in. */
const memberOf = (layout: Layout): Member =>
	layout.start === "root" ? MEMBERS.root : MEMBERS.package

/** Whether a workspace above lists the package. */
const lists = (listing: Listing): boolean =>
	listing === "lists it" || listing === "lists its directory's every package"

/** What a layout holds, as the property names its situations. */
type LayoutFeature =
	| "a consumer lists the vendored package"
	| "a repository between lists it, the consumer not"
	| "a repository between lists it not, the consumer does"
	| "a workspace above, none listing it"
	| "listed by a dir/* glob"
	| "started under its package"
	| "started at the vendored repository's root"

export const layoutFeaturesOf = (layout: Layout): ReadonlyArray<LayoutFeature> => {
	const reached: ReadonlyArray<readonly [LayoutFeature, boolean]> = [
		["a consumer lists the vendored package", lists(layout.consumer)],
		[
			"a repository between lists it, the consumer not",
			lists(layout.between) && !lists(layout.consumer)
		],
		[
			"a repository between lists it not, the consumer does",
			layout.between === "lists it not" && lists(layout.consumer)
		],
		[
			"a workspace above, none listing it",
			(layout.between === "lists it not" || layout.consumer === "lists it not") &&
				!lists(layout.between) &&
				!lists(layout.consumer)
		],
		["listed by a dir/* glob", layout.consumer === "lists its directory's every package"],
		["started under its package", layout.start === "under its package"],
		["started at the vendored repository's root", layout.start === "root"]
	]
	return Arr.flatMap(reached, ([feature, holds]) => (holds ? [feature] : []))
}

/**
 * The root the contract derives, from the consumer's root (`.` the consumer's own): the outermost workspace that lists
 * the package, else the vendored repository's own.
 */
export const expectedRootOf = (layout: Layout): string =>
	lists(layout.consumer) ? "." : lists(layout.between) ? BETWEEN : VENDORED

/** The consumer's globs: qti-pie's root, and the package by its own path or by the dir/* glob of its directory. */
const consumerGlobs = (layout: Layout): ReadonlyArray<string> =>
	layout.consumer === "lists it"
		? [BETWEEN, memberOf(layout).path]
		: layout.consumer === "lists its directory's every package"
			? [BETWEEN, memberOf(layout).besides]
			: [BETWEEN]

/** The globs of the repository between: its own packages/*, and the package where it lists it. */
const betweenGlobs = (layout: Layout): ReadonlyArray<string> =>
	layout.between === "lists it" ? ["packages/*", memberOf(layout).fromBetween] : ["packages/*"]

/** A pnpm-workspace.yaml of `globs`. */
const manifestOf = (globs: ReadonlyArray<string>): string =>
	`packages:\n${Arr.join(
		Arr.map(globs, (glob) => `  - "${glob}"\n`),
		""
	)}`

/** The directory the dev tools start in, from the consumer's root. */
const startOf = (layout: Layout): string =>
	layout.start === "under its package" ? `${PACKAGE}/src` : memberOf(layout).path

/** The layout written under a fresh directory, and the root repositoryAt derives from where the dev tools start, from
 * that directory (`.` the directory itself). */
export const rootDerivedIn = (layout: Layout) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "workspace-root-" })
		const files: ReadonlyArray<readonly [string, string]> = [
			[`${VENDORED}/pnpm-workspace.yaml`, manifestOf(["packages/*"])],
			[`${VENDORED}/package.json`, '{ "name": "vendored" }\n'],
			[`${PACKAGE}/package.json`, '{ "name": "text" }\n'],
			[`${PACKAGE}/src/index.ts`, "export {}\n"],
			[`${BETWEEN}/package.json`, '{ "name": "between" }\n'],
			[`${BETWEEN}/packages/plate/package.json`, '{ "name": "plate" }\n'],
			...(layout.between === "absent"
				? []
				: [[`${BETWEEN}/pnpm-workspace.yaml`, manifestOf(betweenGlobs(layout))] as const]),
			...(layout.consumer === "absent"
				? []
				: [
						["package.json", '{ "name": "consumer" }\n'] as const,
						["pnpm-workspace.yaml", manifestOf(consumerGlobs(layout))] as const
					])
		]
		yield* Effect.forEach(files, ([file, text]) =>
			fs
				.makeDirectory(path.dirname(`${scratch}/${file}`), { recursive: true })
				.pipe(Effect.andThen(fs.writeFileString(`${scratch}/${file}`, text)))
		)
		const { root } = yield* repositoryAt(`${scratch}/${startOf(layout)}`)
		return relativeTo(scratch)(root)
	})
