import { element, type Gen, subset, weighted } from "@bjornpagen/testing/gen"
import { Array as Arr, Effect, Option, Order, Result, String as Str } from "effect"
import { DevtoolFailure } from "#shared/devtool.ts"
import { WORKSPACE_MANIFEST } from "#workspace/banned-packages.ts"
import {
	catalogAgreementFindings,
	type Disagreement,
	disagreementsOf,
	type PatchReader,
	resolvedWorkspace,
	type WorkspaceText
} from "#workspace/catalog-agreement.ts"

/**
 * The repositories the catalog-agreement property draws (catalog-agreement.test.ts), from a grammar of the agreement's
 * contract: a root's pnpm workspace, or none, and one to three other workspaces in its tree, one vendored inside
 * another. Each workspace states each of a roster of packages at one of two versions, or not at all, in one of the ways
 * pnpm resolves: in its catalog, in a named catalog, in both at two versions, under an override in the catalog's place,
 * or under an override of `catalog:` that defers to it; and states some of a roster of release-age exclusions: by name,
 * by a glob of `*`, and by versions, one or two; and patches some of the packages, each with one of two texts. A
 * vendored workspace mostly copies the root's statements, patches and
 * exclusions, so agreement is common and each disagreement is one drawn change. Each writer records the line of every
 * statement and exclusion it writes, where the agreement must report a disagreement over it.
 */

/** What a repository reaches, as the property names its situations. */
type Feature =
	| "a workspace that agrees with the root's"
	| "a version mismatch"
	| "an entry one side alone states"
	| "an override in a catalog's place"
	| "an override deferring to the catalog"
	| "a scoped override deferring to the catalog"
	| "a named catalog's entry"
	| "a default catalog written under catalogs"
	| "a version disagreeing in a later catalog"
	| "an exclusion both state"
	| "an exclusion the root alone states"
	| "an exclusion the workspace alone states"
	| "a versioned exclusion naming the root's version"
	| "a versioned exclusion naming another version"
	| "a versioned exclusion of an entry another workspace alone shares"
	| "a glob exclusion"
	| "a refused workspace"
	| "a root with no workspace"
	| "a workspace vendored inside another"
	| "a patch both state alike"
	| "a patch the root alone states"
	| "a patch the workspace alone states"
	| "a patch stated two ways"

/** The packages a workspace may state, each at one of two versions. */
const PACKAGES = [
	{ name: "oxfmt", versions: ["0.78.0", "0.79.0"] },
	{ name: "effect", versions: ["4.0.0-beta.70", "4.0.0-beta.71"] },
	{ name: "@effect/vitest", versions: ["4.0.0-beta.70", "4.0.0-beta.71"] },
	{ name: "@ui-sdk/core", versions: ["0.1.0-beta.10", "0.1.0-beta.17"] }
] as const

type Package = (typeof PACKAGES)[number]

/** Which of a package's two versions. */
type Version = 0 | 1

/** How an override scopes its selector to a package: under a parent (`a>b`) or to a range of it (`b@<9`). */
type Scope = "parent" | "range"

/**
 * How a workspace states a package, if it does: in a catalog, the named one, or both; under an override of its own
 * version, of `catalog:`, or of `catalog:` scoped to a parent or a range (the selector an entry of its own, beside the
 * package's catalog entry); or under an override of a catalog the workspace does not state, which pnpm refuses.
 */
type Statement = Readonly<
	| { kind: "absent" }
	| { kind: "catalog"; version: Version }
	| { kind: "named"; version: Version }
	| { kind: "both"; version: Version; named: Version }
	| { kind: "overridden"; version: Version; override: Version }
	| { kind: "deferred"; version: Version }
	| { kind: "scoped"; version: Version; scope: Scope }
	| { kind: "dangling" }
>

/** A release-age exclusion as written, the entries it names and the versions it names, none for every version; or one
 * that names an empty version, which the agreement refuses. */
type Exclusion = Readonly<
	{ text: string } & (
		| { kind: "read"; names: ReadonlyArray<string>; versions: ReadonlyArray<string> }
		| { kind: "malformed" }
	)
>

const EXCLUSIONS: ReadonlyArray<Exclusion> = [
	{ text: "effect", kind: "read", names: ["effect"], versions: [] },
	{
		text: "@effect/*",
		kind: "read",
		names: ["@effect/vitest", "@effect/vitest@<9"],
		versions: []
	},
	{ text: "@ui-sdk/*", kind: "read", names: ["@ui-sdk/core", "@ui-sdk/core@<9"], versions: [] },
	{
		text: "@ui-sdk/core@0.1.0-beta.10",
		kind: "read",
		names: ["@ui-sdk/core"],
		versions: ["0.1.0-beta.10"]
	},
	{
		text: "@ui-sdk/core@0.1.0-beta.17",
		kind: "read",
		names: ["@ui-sdk/core"],
		versions: ["0.1.0-beta.17"]
	},
	{
		text: "oxfmt@0.78.0 || 0.79.0",
		kind: "read",
		names: ["oxfmt"],
		versions: ["0.78.0", "0.79.0"]
	}
]

const MALFORMED: Exclusion = { text: "oxfmt@", kind: "malformed" }

/** Where a workspace writes its default catalog: as `catalog`, as `catalogs.default`, or as both, which pnpm refuses. */
type DefaultAs = "catalog" | "catalogs.default" | "both"

/** A workspace: its statement of each package (PACKAGES' order), its exclusions, where its default catalog is, and
 * which of two patch texts it patches each package with, if any (PACKAGES' order). */
type Workspace = Readonly<{
	statements: ReadonlyArray<Statement>
	exclusions: ReadonlyArray<Exclusion>
	defaultAs: DefaultAs
	patches: ReadonlyArray<Option.Option<Version>>
}>

/** A repository: its root's workspace, if it holds one, and the other workspaces of its tree (VENDORED's order). */
type Repository = Readonly<{
	root: Option.Option<Workspace>
	vendored: ReadonlyArray<Workspace>
}>

/** Where the other workspaces lie: the second inside the first's repository. */
const VENDORED = ["vendor/a", "vendor/a/vendor/b", "packages/c"] as const

const ROOT = "/repository"

const versionGen: Gen<Version> = element([0, 1] as const)

const statementGen: Gen<Statement> = weighted<Statement>([
	[4, () => ({ kind: "absent" })],
	[4, (source) => ({ kind: "catalog", version: source.draw(versionGen) })],
	[4, (source) => ({ kind: "named", version: source.draw(versionGen) })],
	[
		4,
		(source) => ({ kind: "both", version: source.draw(versionGen), named: source.draw(versionGen) })
	],
	[
		4,
		(source) => ({
			kind: "overridden",
			version: source.draw(versionGen),
			override: source.draw(versionGen)
		})
	],
	[4, (source) => ({ kind: "deferred", version: source.draw(versionGen) })],
	[
		4,
		(source) => ({
			kind: "scoped",
			version: source.draw(versionGen),
			scope: source.draw(element(["parent", "range"] as const))
		})
	],
	[1, () => ({ kind: "dangling" })]
])

const exclusionsGen: Gen<ReadonlyArray<Exclusion>> = (source) => [
	...source.draw(subset(EXCLUSIONS, { min: 0, max: EXCLUSIONS.length })),
	...source.draw(
		weighted<ReadonlyArray<Exclusion>>([
			[24, () => []],
			[1, () => [MALFORMED]]
		])
	)
]

const defaultAsGen: Gen<DefaultAs> = weighted<DefaultAs>([
	[12, () => "catalog"],
	[12, () => "catalogs.default"],
	[1, () => "both"]
])

const patchGen: Gen<Option.Option<Version>> = weighted<Option.Option<Version>>([
	[3, () => Option.none()],
	[1, (source) => Option.some(source.draw(versionGen))]
])

const freshGen: Gen<Workspace> = (source) => ({
	statements: Arr.map(PACKAGES, () => source.draw(statementGen)),
	exclusions: source.draw(exclusionsGen),
	defaultAs: source.draw(defaultAsGen),
	patches: Arr.map(PACKAGES, () => source.draw(patchGen))
})

/** A workspace vendored beside `root`: each statement the root's or a fresh one, and the root's exclusions or fresh ones. */
const vendoredGen =
	(root: Workspace): Gen<Workspace> =>
	(source) => ({
		statements: Arr.map(root.statements, (statement) =>
			source.draw(
				weighted<Statement>([
					[3, () => statement],
					[1, statementGen]
				])
			)
		),
		exclusions: source.draw(
			weighted<ReadonlyArray<Exclusion>>([
				[3, () => root.exclusions],
				[1, exclusionsGen]
			])
		),
		defaultAs: source.draw(defaultAsGen),
		patches: Arr.map(root.patches, (patch) =>
			source.draw(
				weighted<Option.Option<Version>>([
					[3, () => patch],
					[1, patchGen]
				])
			)
		)
	})

export const repositories: Gen<Repository> = (source) => {
	const root = source.draw(
		weighted<Option.Option<Workspace>>([
			[5, (s) => Option.some(s.draw(freshGen))],
			[1, () => Option.none()]
		])
	)
	const count = source.draw(element([1, 2, 3] as const))
	return {
		root,
		vendored: Arr.map(Arr.take(VENDORED, count), () =>
			source.draw(Option.match(root, { onNone: () => freshGen, onSome: vendoredGen }))
		)
	}
}

/** The selector a scoped override writes for a package. */
const selectorOf = (pkg: Package, scope: Scope): string => {
	switch (scope) {
		case "parent":
			return `a>${pkg.name}`
		case "range":
			return `${pkg.name}@<9`
	}
}

/** One statement of an entry: its version and the tag of the line that writes it. */
type Source = Readonly<{ version: string; tag: string }>

/** An entry a statement resolves, as pnpm resolves it: its name (a package's, or an override's selector), its versions,
 * sorted and distinct, and its statements, the default catalog's first. */
type Entry = Readonly<{
	entry: string
	versions: Arr.NonEmptyReadonlyArray<string>
	sources: Arr.NonEmptyReadonlyArray<Source>
}>

const entryOf = (entry: string, sources: Arr.NonEmptyReadonlyArray<Source>): Entry => ({
	entry,
	versions: Arr.sort(Arr.dedupe(Arr.map(sources, (source) => source.version)), Order.String),
	sources
})

/** The entries a statement of a package resolves to; none for a package it leaves unstated. */
const entriesOf = (pkg: Package, statement: Statement): ReadonlyArray<Entry> => {
	const at = (version: Version): string => pkg.versions[version]
	const catalog = (version: Version): Source => ({
		version: at(version),
		tag: `catalog:${pkg.name}`
	})
	const override = (version: Version, entry: string): Source => ({
		version: at(version),
		tag: `override:${entry}`
	})
	switch (statement.kind) {
		case "absent":
		case "dangling":
			return []
		case "catalog":
			return [entryOf(pkg.name, [catalog(statement.version)])]
		case "named":
			return [entryOf(pkg.name, [{ version: at(statement.version), tag: `named:${pkg.name}` }])]
		case "both":
			return [
				entryOf(pkg.name, [
					catalog(statement.version),
					{ version: at(statement.named), tag: `named:${pkg.name}` }
				])
			]
		case "overridden":
			return [entryOf(pkg.name, [override(statement.override, pkg.name)])]
		case "deferred":
			return [entryOf(pkg.name, [override(statement.version, pkg.name)])]
		case "scoped": {
			const selector = selectorOf(pkg, statement.scope)
			return [
				entryOf(pkg.name, [catalog(statement.version)]),
				entryOf(selector, [override(statement.version, selector)])
			]
		}
	}
}

/** Every entry a workspace resolves, in PACKAGES' order. */
const workspaceEntriesOf = (workspace: Workspace): ReadonlyArray<Entry> =>
	Arr.flatMap(
		Arr.zip(PACKAGES, workspace.statements),
		([pkg, statement]: readonly [Package, Statement]) => entriesOf(pkg, statement)
	)

/** Whether the agreement refuses a workspace: a default catalog it states twice, an override of a catalog it does not
 * state, or an exclusion naming an empty version. */
const isRefused = (workspace: Workspace): boolean =>
	(workspace.defaultAs === "both" &&
		Arr.some(
			workspace.statements,
			(statement) => statement.kind !== "absent" && statement.kind !== "named"
		)) ||
	Arr.some(workspace.statements, (statement) => statement.kind === "dangling") ||
	Arr.some(workspace.exclusions, (exclusion) => exclusion.kind === "malformed")

/** A written manifest, the 1-based line of each tagged line in it, and the patch files beside it, by absolute path. */
type Written = WorkspaceText &
	Readonly<{ lines: ReadonlyMap<string, number>; patchFiles: ReadonlyMap<string, string> }>

/** The text of a package's patch, by which of two it is. */
const patchText = (pkg: Package, version: Version): string => `patch ${pkg.name} ${version}\n`

/** The file a workspace patches a package from, beside its manifest. */
const patchPath = (at: number, version: Version): string => `patches/${at}-${version}.patch`

type Line = readonly [string, Option.Option<string>]

const plain = (line: string): Line => [line, Option.none()]

const tagged = (line: string, tag: string): Line => [line, Option.some(tag)]

/** A section's header and its lines, or nothing for a section with none. */
const section = (header: ReadonlyArray<string>, lines: ReadonlyArray<Line>): ReadonlyArray<Line> =>
	Arr.isReadonlyArrayNonEmpty(lines) ? [...Arr.map(header, plain), ...lines] : []

/** The manifest a workspace writes at `file`, each package and exclusion on a tagged line. */
const writtenOf = (file: string, workspace: Workspace): Written => {
	const stated = Arr.zip(PACKAGES, workspace.statements)
	const entry = (indent: string, key: string, value: string, tag: string): Line =>
		tagged(`${indent}"${key}": "${value}"`, `${tag}:${key}`)
	const defaults = (indent: string) =>
		Arr.flatMap(stated, ([pkg, statement]): ReadonlyArray<Line> => {
			switch (statement.kind) {
				case "catalog":
				case "both":
				case "overridden":
				case "deferred":
				case "scoped":
					return [entry(indent, pkg.name, pkg.versions[statement.version], "catalog")]
				case "absent":
				case "named":
				case "dangling":
					return []
			}
		})
	const named = Arr.flatMap(stated, ([pkg, statement]): ReadonlyArray<Line> => {
		switch (statement.kind) {
			case "named":
				return [entry("    ", pkg.name, pkg.versions[statement.version], "named")]
			case "both":
				return [entry("    ", pkg.name, pkg.versions[statement.named], "named")]
			case "absent":
			case "catalog":
			case "overridden":
			case "deferred":
			case "scoped":
			case "dangling":
				return []
		}
	})
	const overrides = Arr.flatMap(stated, ([pkg, statement]): ReadonlyArray<Line> => {
		switch (statement.kind) {
			case "overridden":
				return [entry("  ", pkg.name, pkg.versions[statement.override], "override")]
			case "deferred":
				return [entry("  ", pkg.name, "catalog:", "override")]
			case "scoped":
				return [entry("  ", selectorOf(pkg, statement.scope), "catalog:", "override")]
			case "dangling":
				return [entry("  ", pkg.name, "catalog:missing", "override")]
			case "absent":
			case "catalog":
			case "named":
			case "both":
				return []
		}
	})
	const patched = Arr.flatMap(
		Arr.zip(PACKAGES, workspace.patches),
		([pkg, patch]: readonly [Package, Option.Option<Version>], at) =>
			Option.match(patch, {
				onNone: (): ReadonlyArray<readonly [Line, string, string]> => [],
				onSome: (version: Version) => [
					[
						entry("  ", pkg.name, patchPath(at, version), "patch"),
						patchPath(at, version),
						patchText(pkg, version)
					] as const
				]
			})
	)
	const catalogs = (defaulted: ReadonlyArray<Line>): ReadonlyArray<Line> =>
		section(["catalogs:"], [...section(["  default:"], defaulted), ...section(["  next:"], named)])
	const catalogSections = (): ReadonlyArray<Line> => {
		switch (workspace.defaultAs) {
			case "catalog":
				return [...section(["catalog:"], defaults("  ")), ...catalogs([])]
			case "catalogs.default":
				return catalogs(defaults("    "))
			case "both":
				return [
					...section(["catalog:"], defaults("  ")),
					...catalogs(Arr.map(defaults("    "), ([line]) => plain(line)))
				]
		}
	}
	const lines: ReadonlyArray<Line> = [
		plain("packages:"),
		plain("  - packages/*"),
		...(Arr.isReadonlyArrayNonEmpty(workspace.exclusions)
			? [
					tagged("minimumReleaseAgeExclude:", "exclusions"),
					...Arr.map(workspace.exclusions, (exclusion) =>
						tagged(`  - "${exclusion.text}"`, `exclusion:${exclusion.text}`)
					)
				]
			: []),
		...catalogSections(),
		...section(["overrides:"], overrides),
		...(Arr.isReadonlyArrayNonEmpty(patched)
			? [tagged("patchedDependencies:", "patches"), ...Arr.map(patched, ([line]) => line)]
			: [])
	]
	const directory = Str.slice(0, file.length - WORKSPACE_MANIFEST.length - 1)(file)
	return {
		file,
		text: Arr.join(
			Arr.map(lines, ([line]) => line),
			"\n"
		),
		lines: new Map(
			Arr.flatMap(lines, ([, tag], at) =>
				Option.match(tag, { onNone: () => [], onSome: (t) => [[t, at + 1] as const] })
			)
		),
		patchFiles: new Map(
			Arr.map(patched, ([, path, text]) => [`${directory}/${path}`, text] as const)
		)
	}
}

const rootFile = `${ROOT}/${WORKSPACE_MANIFEST}`

/** Each workspace of a repository as written, with its file: the root's first where it holds one. */
const manifestsOf = (
	repository: Repository
): Readonly<{ root: Option.Option<Written>; vendored: ReadonlyArray<Written> }> => ({
	root: Option.map(repository.root, (workspace) => writtenOf(rootFile, workspace)),
	vendored: Arr.map(repository.vendored, (workspace, at) =>
		writtenOf(`${ROOT}/${Arr.getUnsafe(VENDORED, at)}/${WORKSPACE_MANIFEST}`, workspace)
	)
})

/** The patch files of a repository's written manifests, read as the gate reads them; every file the manifests name is
 * written, so a read of another fails as an unreadable file fails the gate. */
const patchReaderOf =
	(written: ReadonlyArray<Written>): PatchReader =>
	(file) =>
		Option.match(
			Arr.findFirst(written, (one) => one.patchFiles.has(file)),
			{
				onNone: () => Effect.fail(DevtoolFailure.make({ detail: `${file} could not be read` })),
				onSome: (one) => Effect.succeed(one.patchFiles.get(file) ?? "")
			}
		)

/** A tagged line's number; every tag the contract reads is written. */
const lineAt = (written: Written, tag: string): number => written.lines.get(tag) ?? 0

/** The exclusions of a workspace that name an entry, as written. */
const namingOf = (workspace: Workspace, entry: string): ReadonlyArray<string> =>
	Arr.filterMap(workspace.exclusions, (exclusion) => {
		switch (exclusion.kind) {
			case "read":
				return Arr.contains(exclusion.names, entry)
					? Result.succeed(exclusion.text)
					: Result.failVoid
			case "malformed":
				return Result.failVoid
		}
	})

/** An entry both a workspace and the root state, with both statements of it. */
type Shared = Readonly<{ entry: string; ours: Entry; theirs: Entry }>

/** The entries both a workspace and the root state, in the root's order. */
const sharedOf = (root: Workspace, workspace: Workspace): ReadonlyArray<Shared> => {
	const theirs = workspaceEntriesOf(workspace)
	return Arr.flatMap(workspaceEntriesOf(root), (ours) =>
		Option.match(
			Arr.findFirst(theirs, (each) => each.entry === ours.entry),
			{ onNone: () => [], onSome: (one) => [{ entry: ours.entry, ours, theirs: one }] }
		)
	)
}

/** The line a version disagreement points at: the workspace's first statement of a version the root's does not state,
 * else its first. */
const disagreeingTag = (shared: Shared): string =>
	Option.getOrElse(
		Arr.findFirst(
			shared.theirs.sources,
			(source) => !Arr.contains(shared.ours.versions, source.version)
		),
		() => Arr.headNonEmpty(shared.theirs.sources)
	).tag

/** One order of disagreements, whatever order they were found in. */
const byPlace = Order.combineAll<Disagreement>([
	Order.mapInput(Order.String, (d: Disagreement) => d.file),
	Order.mapInput(Order.Number, (d: Disagreement) => d.line),
	Order.mapInput(Order.String, (d: Disagreement) => d.rule),
	Order.mapInput(Order.String, (d: Disagreement) => d.entry),
	Order.mapInput(Order.String, (d: Disagreement) => ("exclusion" in d ? d.exclusion : ""))
])

const sorted = (disagreements: ReadonlyArray<Disagreement>): ReadonlyArray<Disagreement> =>
	Arr.sort(disagreements, byPlace)

/** The excluded-version disagreements of a workspace's versioned exclusions over the entries it shares with the root. */
const excludedOf = (
	workspace: Workspace,
	written: Written,
	shared: ReadonlyArray<Shared>
): ReadonlyArray<Disagreement> => {
	const entries = [...new Map(Arr.map(shared, (one) => [one.entry, one] as const)).values()]
	return Arr.flatMap(workspace.exclusions, (exclusion): ReadonlyArray<Disagreement> => {
		switch (exclusion.kind) {
			case "malformed":
				return []
			case "read":
				return Arr.flatMap(entries, ({ entry, ours }: Shared): ReadonlyArray<Disagreement> =>
					Arr.contains(exclusion.names, entry) &&
					!Arr.every(exclusion.versions, (version) => Arr.contains(ours.versions, version))
						? [
								{
									rule: "excluded version",
									file: written.file,
									line: lineAt(written, `exclusion:${exclusion.text}`),
									entry,
									exclusion: exclusion.text,
									root: ours.versions
								}
							]
						: []
				)
		}
	})
}

/** Which side patches a package, where the root and a workspace do not patch it alike. */
const patchedOf = (
	ours: Option.Option<Version>,
	theirs: Option.Option<Version>
): Option.Option<"root" | "workspace" | "both"> =>
	Option.match(ours, {
		onNone: () => Option.map(theirs, () => "workspace" as const),
		onSome: (mine) =>
			Option.match(theirs, {
				onNone: () => Option.some("root" as const),
				onSome: (other) => (other === mine ? Option.none() : Option.some("both" as const))
			})
	})

/** The patch disagreement of a workspace with the root over an entry they share, if the entry is a package's: at the
 * workspace's patch of it, or, where it patches none, at its patchedDependencies, else its first line. */
const patchDisagreementsOf = (
	root: Workspace,
	workspace: Workspace,
	written: Written,
	entry: string
): ReadonlyArray<Disagreement> =>
	Arr.flatMap(PACKAGES, (pkg, at): ReadonlyArray<Disagreement> =>
		pkg.name === entry
			? Option.match(
					patchedOf(Arr.getUnsafe(root.patches, at), Arr.getUnsafe(workspace.patches, at)),
					{
						onNone: () => [],
						onSome: (patched) => [
							{
								rule: "patch",
								file: written.file,
								line:
									patched === "root"
										? (written.lines.get("patches") ?? 1)
										: lineAt(written, `patch:${entry}`),
								entry,
								patched
							}
						]
					}
				)
			: []
	)

/** What the contract gives a repository whose workspaces it reads: every disagreement of a vendored workspace with the
 * root's, where written. */
const expectedOf = (repository: Repository): ReadonlyArray<Disagreement> => {
	const manifests = manifestsOf(repository)
	return Option.match(Option.all([repository.root, manifests.root]), {
		onNone: () => [],
		onSome: ([root, rootWritten]) => {
			const vendored = Arr.map(
				Arr.zip(repository.vendored, manifests.vendored),
				([workspace, written]) => ({
					workspace,
					written,
					shared: sharedOf(root, workspace)
				})
			)
			const perWorkspace = Arr.flatMap(vendored, ({ workspace, written, shared }) =>
				Arr.flatMap(shared, (one): ReadonlyArray<Disagreement> => {
					const ourExclusions = namingOf(root, one.entry)
					const theirExclusions = namingOf(workspace, one.entry)
					return [
						...(Arr.makeEquivalence(Str.Equivalence)(one.ours.versions, one.theirs.versions)
							? []
							: [
									{
										rule: "version",
										file: written.file,
										line: lineAt(written, disagreeingTag(one)),
										entry: one.entry,
										versions: one.theirs.versions,
										root: one.ours.versions
									} as const
								]),
						...Arr.flatMap(ourExclusions, (exclusion) =>
							Arr.contains(theirExclusions, exclusion)
								? []
								: [
										{
											rule: "exclusion",
											file: written.file,
											line: written.lines.get("exclusions") ?? 1,
											entry: one.entry,
											exclusion,
											statedBy: "root"
										} as const
									]
						),
						...Arr.flatMap(theirExclusions, (exclusion) =>
							Arr.contains(ourExclusions, exclusion)
								? []
								: [
										{
											rule: "exclusion",
											file: written.file,
											line: lineAt(written, `exclusion:${exclusion}`),
											entry: one.entry,
											exclusion,
											statedBy: "workspace"
										} as const
									]
						),
						...patchDisagreementsOf(root, workspace, written, one.entry)
					]
				})
			)
			return sorted([
				...perWorkspace,
				...excludedOf(
					root,
					rootWritten,
					Arr.flatMap(vendored, ({ shared }) => shared)
				),
				...Arr.flatMap(vendored, ({ workspace, written, shared }) =>
					excludedOf(workspace, written, shared)
				)
			])
		}
	})
}

/** What the agreement gives a repository: its disagreements, read from the written manifests, and its findings' places
 * (each with whether it is the agreement's), in the disagreements' order; or the file whose manifest it refuses. */
type Outcome =
	| Readonly<{
			kind: "judged"
			disagreements: ReadonlyArray<Disagreement>
			placed: ReadonlyArray<string>
	  }>
	| Readonly<{ kind: "refused"; file: string }>

const placesOf = (
	places: ReadonlyArray<Readonly<{ file: string; line: number }>>
): ReadonlyArray<string> =>
	Arr.sort(
		Arr.map(places, ({ file, line }) => `${file}:${line}`),
		Order.String
	)

/** The agreement over a repository's written manifests. */
export const outcomeOf = (repository: Repository) =>
	Effect.gen(function* () {
		const manifests = manifestsOf(repository)
		const files = Arr.map(
			[...Option.toArray(manifests.root), ...manifests.vendored],
			(written) => written.file
		)
		const readPatch = patchReaderOf([...Option.toArray(manifests.root), ...manifests.vendored])
		return yield* catalogAgreementFindings({ ...manifests, readPatch }).pipe(
			Effect.matchEffect({
				onFailure: (failure) =>
					Effect.succeed<Outcome>({
						kind: "refused",
						file: Option.getOrElse(
							Arr.findFirst(files, (file) => Str.startsWith(`${file} `)(failure.detail)),
							() => failure.detail
						)
					}),
				onSuccess: (findings) =>
					manifests.root.pipe(
						Option.match({
							onNone: () => Effect.succeed<ReadonlyArray<Disagreement>>([]),
							onSome: (root) =>
								Effect.map(
									Effect.all([
										resolvedWorkspace(root, readPatch),
										Effect.forEach(manifests.vendored, (one) => resolvedWorkspace(one, readPatch))
									]),
									([resolved, vendored]) => disagreementsOf(resolved, vendored)
								)
						}),
						Effect.map((disagreements): Outcome => ({
							kind: "judged",
							disagreements: sorted(disagreements),
							placed: placesOf(findings)
						}))
					)
			})
		)
	})

/** The workspace the agreement refuses, if it reads any: the first refused, the root's first. */
const refusedOf = (repository: Repository): Option.Option<string> => {
	const manifests = manifestsOf(repository)
	return Option.flatMap(Option.all([repository.root, manifests.root]), ([root, rootWritten]) =>
		Option.map(
			Arr.findFirst(
				[[root, rootWritten] as const, ...Arr.zip(repository.vendored, manifests.vendored)],
				([workspace]) => isRefused(workspace)
			),
			([, written]) => written.file
		)
	)
}

/** The outcome the contract gives a repository: its disagreements, each a finding where it is written, or the file
 * whose manifest it refuses. */
export const expectedOutcomeOf = (repository: Repository): Outcome =>
	Option.match(refusedOf(repository), {
		onNone: () => {
			const disagreements = expectedOf(repository)
			return { kind: "judged", disagreements, placed: placesOf(disagreements) }
		},
		onSome: (file) => ({ kind: "refused", file })
	})

/** The situations a repository reaches. */
export const featuresOf = (repository: Repository): ReadonlyArray<Feature> =>
	Option.match(repository.root, {
		onNone: () => ["a root with no workspace"],
		onSome: (root): ReadonlyArray<Feature> => {
			if (Option.isSome(refusedOf(repository))) {
				return ["a refused workspace"]
			}
			const expected = expectedOf(repository)
			const manifests = manifestsOf(repository)
			const shared = Arr.map(repository.vendored, (workspace) => sharedOf(root, workspace))
			const sharedStatements = Arr.flatMap(repository.vendored, (workspace, w) =>
				Arr.flatMap(Arr.getUnsafe(shared, w), ({ entry }) =>
					Arr.flatMap(PACKAGES, (pkg, at) =>
						pkg.name === entry
							? [Arr.getUnsafe(root.statements, at), Arr.getUnsafe(workspace.statements, at)]
							: []
					)
				)
			)
			const sharedNamed = Arr.flatMap(repository.vendored, (workspace, w) =>
				Arr.flatMap(Arr.getUnsafe(shared, w), ({ entry }) => [
					...Arr.map(namingOf(root, entry), (text) => ({
						text,
						by: "root" as const,
						entry,
						workspace
					})),
					...Arr.map(namingOf(workspace, entry), (text) => ({
						text,
						by: "workspace" as const,
						entry,
						workspace
					}))
				])
			)
			const sharedEntries = Arr.flatMap(shared, (each) => Arr.map(each, ({ entry }) => entry))
			const versionedNaming = Arr.filter(
				[
					...root.exclusions,
					...Arr.flatMap(repository.vendored, (workspace) => workspace.exclusions)
				],
				(exclusion) =>
					exclusion.kind === "read" &&
					Arr.isReadonlyArrayNonEmpty(exclusion.versions) &&
					Arr.some(sharedEntries, (entry) => Arr.contains(exclusion.names, entry))
			)
			const reached: ReadonlyArray<readonly [Feature, boolean]> = [
				[
					"a workspace that agrees with the root's",
					Arr.some(
						manifests.vendored,
						(written, w) =>
							Arr.isReadonlyArrayNonEmpty(Arr.getUnsafe(shared, w)) &&
							!Arr.some(expected, (d) => d.file === written.file)
					)
				],
				["a version mismatch", Arr.some(expected, (d) => d.rule === "version")],
				[
					"an entry one side alone states",
					Arr.some(repository.vendored, (workspace) =>
						Arr.some(
							PACKAGES,
							(pkg, at) =>
								Arr.isReadonlyArrayNonEmpty(entriesOf(pkg, Arr.getUnsafe(root.statements, at))) !==
								Arr.isReadonlyArrayNonEmpty(entriesOf(pkg, Arr.getUnsafe(workspace.statements, at)))
						)
					)
				],
				[
					"an override in a catalog's place",
					Arr.some(sharedStatements, (s) => s.kind === "overridden")
				],
				[
					"an override deferring to the catalog",
					Arr.some(sharedStatements, (s) => s.kind === "deferred")
				],
				[
					"a scoped override deferring to the catalog",
					Arr.some(sharedEntries, (entry) => Str.includes(">")(entry) || Str.includes("@<")(entry))
				],
				[
					"a named catalog's entry",
					Arr.some(sharedStatements, (s) => s.kind === "named" || s.kind === "both")
				],
				[
					"a default catalog written under catalogs",
					Arr.some(
						[root, ...repository.vendored],
						(workspace) =>
							workspace.defaultAs === "catalogs.default" &&
							Arr.some(workspace.statements, (s) => s.kind === "deferred" || s.kind === "scoped")
					)
				],
				[
					"a version disagreeing in a later catalog",
					Arr.some(
						expected,
						(d) =>
							d.rule === "version" &&
							Arr.some(
								manifests.vendored,
								(written) =>
									written.file === d.file && written.lines.get(`named:${d.entry}`) === d.line
							) &&
							Arr.some(repository.vendored, (workspace) =>
								Arr.some(
									PACKAGES,
									(pkg, at) =>
										pkg.name === d.entry && Arr.getUnsafe(workspace.statements, at).kind === "both"
								)
							)
					)
				],
				[
					"an exclusion both state",
					Arr.some(
						sharedNamed,
						({ text, by, entry, workspace }) =>
							by === "root" && Arr.contains(namingOf(workspace, entry), text)
					)
				],
				[
					"an exclusion the root alone states",
					Arr.some(expected, (d) => d.rule === "exclusion" && d.statedBy === "root")
				],
				[
					"an exclusion the workspace alone states",
					Arr.some(expected, (d) => d.rule === "exclusion" && d.statedBy === "workspace")
				],
				[
					"a versioned exclusion naming the root's version",
					Arr.some(
						versionedNaming,
						(exclusion) =>
							!Arr.some(
								expected,
								(d) => d.rule === "excluded version" && d.exclusion === exclusion.text
							)
					)
				],
				[
					"a versioned exclusion naming another version",
					Arr.some(expected, (d) => d.rule === "excluded version")
				],
				[
					"a versioned exclusion of an entry another workspace alone shares",
					Arr.some(repository.vendored, (workspace, w) =>
						Arr.some(
							workspace.exclusions,
							(exclusion) =>
								exclusion.kind === "read" &&
								Arr.isReadonlyArrayNonEmpty(exclusion.versions) &&
								Arr.some(
									sharedEntries,
									(entry) =>
										Arr.contains(exclusion.names, entry) &&
										!Arr.some(Arr.getUnsafe(shared, w), (one) => one.entry === entry)
								)
						)
					)
				],
				["a glob exclusion", Arr.some(sharedNamed, ({ text }) => Str.includes("*")(text))],
				["a workspace vendored inside another", repository.vendored.length > 1],
				[
					"a patch both state alike",
					Arr.some(repository.vendored, (workspace, w) =>
						Arr.some(Arr.getUnsafe(shared, w), ({ entry }) =>
							Arr.some(
								PACKAGES,
								(pkg, at) =>
									pkg.name === entry &&
									Option.isSome(Arr.getUnsafe(root.patches, at)) &&
									Option.isNone(
										patchedOf(Arr.getUnsafe(root.patches, at), Arr.getUnsafe(workspace.patches, at))
									)
							)
						)
					)
				],
				[
					"a patch the root alone states",
					Arr.some(expected, (d) => d.rule === "patch" && d.patched === "root")
				],
				[
					"a patch the workspace alone states",
					Arr.some(expected, (d) => d.rule === "patch" && d.patched === "workspace")
				],
				[
					"a patch stated two ways",
					Arr.some(expected, (d) => d.rule === "patch" && d.patched === "both")
				]
			]
			return Arr.flatMap(reached, ([feature, holds]) => (holds ? [feature] : []))
		}
	})
