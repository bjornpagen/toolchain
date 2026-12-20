import { Array as Arr, Effect, Option, Order, Record, Result, Schema, String as Str } from "effect"
import { Yaml } from "effect/encoding"
import { DevtoolFailure, failureFrom } from "#shared/devtool.ts"
import { isLine, lineOf, yamlKey } from "#workspace/banned-packages.ts"
import type { WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The catalog agreement (catalog-agreement): one package, one version and one patch, through every pnpm workspace a
 * repository holds.
 * A repository holds, beside its root's pnpm workspace, every other one in its tree at any depth, its own or a
 * submodule's (qti-pie's inside edullm and metis, a vendored grizzle's or toolchain's, and what each vendors in turn):
 * each is the workspace its repository's packages install by when that repository is installed alone, so a version one
 * of them states that the root states otherwise is a second version of one package, the one the vendored repository
 * proves its code against and not the one the root runs it with. Four rules hold every workspace to the root's, over
 * each entry the two share (both state it; an entry one side alone states is no agreement's to judge):
 * - version: the workspace states the entry at the root's versions;
 * - exclusion: the workspace states the root's release-age exclusions of the entry, as written, and no other, so the
 *   tree trusts a fresh release of it by one policy (`effect` and `@effect/*` as much as `@ui-sdk/core@0.1.0-beta.2`);
 * - excluded version: a release-age exclusion that names versions (`name@1.2.3`, `name@1.2.3 || 1.2.4`) names only the
 *   root's of each entry it names that its workspace shares: a vendored workspace's, of the entries it shares with the
 *   root; the root's, of the entries any vendored workspace shares with it;
 * - patch: the workspace patches the entry (patchedDependencies, keyed by the package's name or `name@version`) with
 *   the text the root patches it with, or neither patches it, so the tree installs one release of it, as the root's
 *   patch leaves it (the toolchain's arkregex patch, its header naming the upstream draft it waits on).
 * A workspace is read resolved, as pnpm resolves it: an entry's versions are those its catalogs state (the default one,
 * written `catalog` or `catalogs.default`, and each named one, `catalogs.<name>`), or, where an override names the
 * entry, that override's alone, an override of `catalog:` or `catalog:<name>` the version that catalog states for the
 * package the override targets (an override scoped to a parent or a range, `a>b` or `b@<2`, targets `b`, and is an entry
 * of its own selector, which only the same selector shares). A version disagreement points at the entry's first
 * statement of a version the root's does not state; a patch disagreement points at the workspace's patch of the entry,
 * or, where it states none, at its patchedDependencies. An exclusion names an entry by its package pattern, a name or a
 * glob of `*` (`@effect/*`). A manifest pnpm would refuse fails the gate: a default catalog written both ways, an
 * override of a catalog that states no version of its target, an exclusion naming an empty version (`name@`), a patch
 * whose file the gate cannot read. A
 * repository whose root holds no pnpm workspace has no versions to agree with. No exception excuses a finding.
 */

/** A catalog's entries, each a version or a specifier. */
const Catalog = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite]))

/** What the agreement reads of a pnpm-workspace.yaml. */
const Workspace = Schema.Struct({
	catalog: Catalog.pipe(Schema.NullOr, Schema.optionalKey),
	catalogs: Schema.Record(Schema.String, Schema.NullOr(Catalog)).pipe(
		Schema.NullOr,
		Schema.optionalKey
	),
	overrides: Catalog.pipe(Schema.NullOr, Schema.optionalKey),
	minimumReleaseAgeExclude: Schema.String.pipe(Schema.Array, Schema.NullOr, Schema.optionalKey),
	patchedDependencies: Schema.Record(Schema.String, Schema.String).pipe(
		Schema.NullOr,
		Schema.optionalKey
	)
})

/** A workspace manifest: its file (absolute) and its text. */
export type WorkspaceText = Readonly<{ file: string; text: string }>

/** One statement of an entry: the version it states, and the section headers above the line that states it. */
type Source = Readonly<{ version: string; section: ReadonlyArray<string> }>

/** An entry as a workspace states it: its versions, sorted and distinct, and each statement of it, in order. */
type Stated = Readonly<{
	versions: Arr.NonEmptyReadonlyArray<string>
	sources: Arr.NonEmptyReadonlyArray<Source>
}>

/** A release-age exclusion, parsed once: as written, its package pattern, and the versions it names, if it names any
 * (`name@1.2.3 || 1.2.4`, a scope's leading `@` aside). */
type Exclusion = Readonly<
	{ raw: string; pattern: string } & (
		| { kind: "unversioned" }
		| { kind: "versioned"; versions: Arr.NonEmptyReadonlyArray<string> }
	)
>

/** A patch's file read: its absolute path in, its text out, or a failure the gate reports. */
export type PatchReader = (file: string) => Effect.Effect<string, DevtoolFailure>

/** A workspace as pnpm resolves it: each entry as it states it, its release-age exclusions, and the text it patches
 * each patched entry with. */
type ResolvedWorkspace = WorkspaceText &
	Readonly<{
		entries: ReadonlyMap<string, Stated>
		exclusions: ReadonlyArray<Exclusion>
		patches: ReadonlyMap<string, string>
	}>

/** The default catalog's name, as `catalog:default` and `catalogs.default` write it. */
const DEFAULT_CATALOG = "default"

/** The prefix of a specifier that names a catalog's version. */
const CATALOG_PROTOCOL = "catalog:"

/** A catalog a workspace states: the section headers above its entries, and its entries. */
type StatedCatalog = Readonly<{
	section: ReadonlyArray<string>
	entries: Readonly<Record<string, string | number>>
}>

/** What an override's specifier is: a version, or a reference to the version a catalog states. */
type Override =
	| Readonly<{ kind: "version"; version: string }>
	| Readonly<{ kind: "catalog"; catalog: string }>

const overrideOf = (specifier: string): Override =>
	Str.startsWith(CATALOG_PROTOCOL)(specifier)
		? { kind: "catalog", catalog: Str.slice(CATALOG_PROTOCOL.length)(specifier) || DEFAULT_CATALOG }
		: { kind: "version", version: specifier }

/** The package an override's selector targets: past its last parent (`a>b`), its range aside (`b@<2`, `@s/b@<2`). */
const targetOf = (selector: string): string => {
	const target = Str.trim(Arr.lastNonEmpty(Str.split(">")(selector)))
	return Option.match(Str.indexOf("@")(Str.slice(1)(target)), {
		onNone: () => target,
		onSome: (at) => Str.slice(0, at + 1)(target)
	})
}

/** The catalogs a workspace states, by name: `catalog` the default, and each of `catalogs`; the default stated both
 * ways fails, as pnpm refuses it. */
const catalogsOf = (
	file: string,
	workspace: typeof Workspace.Type
): Effect.Effect<ReadonlyMap<string, StatedCatalog>, DevtoolFailure> => {
	const named = Arr.map(
		Record.toEntries(workspace.catalogs ?? {}),
		([name, entries]): readonly [string, StatedCatalog] => [
			name,
			{ section: ["catalogs:", `  ${name}:`], entries: entries ?? {} }
		]
	)
	return Option.match(Option.fromNullishOr(workspace.catalog), {
		onNone: () => Effect.succeed(new Map(named)),
		onSome: (entries) =>
			Arr.some(named, ([name]) => name === DEFAULT_CATALOG)
				? Effect.fail(
						DevtoolFailure.make({
							detail: `${file} states the default catalog twice, as catalog and as catalogs.default: pnpm refuses it`
						})
					)
				: Effect.succeed(
						new Map([[DEFAULT_CATALOG, { section: ["catalog:"], entries }] as const, ...named])
					)
	})
}

/** The version an override states for its selector: its own, or the one the catalog it names states for its target. */
const overriddenOf = (
	file: string,
	catalogs: ReadonlyMap<string, StatedCatalog>,
	selector: string,
	override: Override
): Effect.Effect<string, DevtoolFailure> => {
	switch (override.kind) {
		case "version":
			return Effect.succeed(override.version)
		case "catalog": {
			const target = targetOf(selector)
			return Option.fromUndefinedOr(catalogs.get(override.catalog)).pipe(
				Option.flatMap((catalog) => Record.get(catalog.entries, target)),
				Option.match({
					onNone: () =>
						Effect.fail(
							DevtoolFailure.make({
								detail: `${file} overrides ${selector} by catalog:${override.catalog}, which states no ${target}`
							})
						),
					onSome: (version) => Effect.succeed(String(version))
				})
			)
		}
	}
}

/** An exclusion as written, parsed; a version list with an empty version (`name@`, `name@1 ||`) fails. */
const exclusionOf = (file: string, raw: string): Effect.Effect<Exclusion, DevtoolFailure> =>
	Str.lastIndexOf("@")(raw).pipe(
		Option.filter((index) => index > 0),
		Option.match({
			onNone: () => Effect.succeed({ raw, pattern: raw, kind: "unversioned" }),
			onSome: (index) => {
				const versions = Arr.map(Str.split("||")(Str.slice(index + 1)(raw)), Str.trim)
				return Arr.isReadonlyArrayNonEmpty(versions) && Arr.every(versions, Str.isNonEmpty)
					? Effect.succeed({
							raw,
							pattern: Str.slice(0, index)(raw),
							kind: "versioned",
							versions
						})
					: Effect.fail(
							DevtoolFailure.make({
								detail: `${file} excludes ${raw} from the release-age wait, which names an empty version`
							})
						)
			}
		})
	)

/** The directory a manifest's file is in: what a path it states is relative to. */
const directoryOf = (file: string): string =>
	Option.match(Str.lastIndexOf("/")(file), {
		onNone: () => ".",
		onSome: (at) => Str.slice(0, at)(file)
	})

/** An entry stated by its sources. */
const statedOf = (sources: Arr.NonEmptyReadonlyArray<Source>): Stated => ({
	versions: Arr.sort(Arr.dedupe(Arr.map(sources, (source) => source.version)), Order.String),
	sources
})

/** The workspace a manifest holds, resolved, each patch read by `readPatch` from its file beside the manifest; a text
 * that is no workspace manifest, a default catalog stated twice, an override naming a catalog that states no version of
 * its target, an exclusion naming an empty version, or a patch whose file cannot be read, fails the gate. */
export const resolvedWorkspace = (
	manifest: WorkspaceText,
	readPatch: PatchReader
): Effect.Effect<ResolvedWorkspace, DevtoolFailure> =>
	Effect.gen(function* () {
		const parsed = yield* Effect.fromResult(Yaml.parse(manifest.text)).pipe(
			Effect.mapError(failureFrom(`${manifest.file} is no YAML the catalog agreement reads`))
		)
		const workspace = yield* Schema.decodeUnknownEffect(Workspace)(parsed).pipe(
			Effect.mapError(
				failureFrom(`${manifest.file} is no workspace manifest the catalog agreement reads`)
			)
		)
		const catalogs = yield* catalogsOf(manifest.file, workspace)
		const sources = new Map<string, Arr.NonEmptyReadonlyArray<Source>>()
		for (const catalog of catalogs.values()) {
			for (const [entry, version] of Record.toEntries(catalog.entries)) {
				const source = { version: String(version), section: catalog.section }
				const stated = sources.get(entry)
				sources.set(entry, stated === undefined ? [source] : Arr.append(stated, source))
			}
		}
		for (const [selector, specifier] of Record.toEntries(workspace.overrides ?? {})) {
			const version = yield* overriddenOf(
				manifest.file,
				catalogs,
				selector,
				overrideOf(String(specifier))
			)
			sources.set(selector, [{ version, section: ["overrides:"] }])
		}
		const exclusions = yield* Effect.forEach(workspace.minimumReleaseAgeExclude ?? [], (raw) =>
			exclusionOf(manifest.file, raw)
		)
		const patches = yield* Effect.forEach(
			Record.toEntries(workspace.patchedDependencies ?? {}),
			([key, path]) =>
				Effect.map(
					readPatch(`${directoryOf(manifest.file)}/${path}`),
					(text) => [targetOf(key), text] as const
				)
		)
		return {
			...manifest,
			entries: new Map(Arr.map([...sources], ([entry, each]) => [entry, statedOf(each)])),
			exclusions,
			patches: new Map(patches)
		}
	})

/** Whether a package pattern, a name or a glob whose `*` stands for any run of characters, names an entry. */
const names = (pattern: string, entry: string): boolean => {
	const [first, ...rest] = Str.split("*")(pattern)
	if (!Arr.isReadonlyArrayNonEmpty(rest)) {
		return entry === first
	}
	const last = Arr.lastNonEmpty(rest)
	if (!Str.startsWith(first)(entry) || entry.length < first.length + last.length) {
		return false
	}
	const middle = Arr.reduce(Arr.initNonEmpty(rest), Option.some(first.length), (from, part) =>
		Option.flatMap(from, (at) =>
			Option.map(Str.indexOf(part)(Str.slice(at)(entry)), (found) => at + found + part.length)
		)
	)
	return (
		Option.exists(middle, (at) => at <= entry.length - last.length) && Str.endsWith(last)(entry)
	)
}

/** The exclusions of `exclusions` that name `entry`, as written. */
const naming = (exclusions: ReadonlyArray<Exclusion>, entry: string): ReadonlyArray<string> =>
	Arr.filterMap(exclusions, (exclusion) =>
		names(exclusion.pattern, entry) ? Result.succeed(exclusion.raw) : Result.failVoid
	)

/** One way a workspace disagrees with the root's over an entry they share, at the line of the file that states it. */
export type Disagreement = Readonly<
	{ file: string; line: number; entry: string } & (
		| {
				rule: "version"
				versions: Arr.NonEmptyReadonlyArray<string>
				root: Arr.NonEmptyReadonlyArray<string>
		  }
		| { rule: "exclusion"; exclusion: string; statedBy: "root" | "workspace" }
		| { rule: "excluded version"; exclusion: string; root: Arr.NonEmptyReadonlyArray<string> }
		| { rule: "patch"; patched: "root" | "workspace" | "both" }
	)
>

/** Whether a line opens the release-age exclusions. */
const exclusionsHeader = isLine("minimumReleaseAgeExclude:")

/** Whether a line opens the patched dependencies. */
const patchesHeader = isLine("patchedDependencies:")

/** Which side of a shared entry patches it, where the two do not patch it alike: none where they do. */
const patchedBy = (
	ours: string | undefined,
	theirs: string | undefined
): Option.Option<"root" | "workspace" | "both"> =>
	ours === theirs
		? Option.none()
		: Option.some(ours === undefined ? "workspace" : theirs === undefined ? "root" : "both")

/** Whether a line writes `exclusion` as a list item, bare or quoted. */
const writesItem =
	(exclusion: string) =>
	(line: string): boolean =>
		Arr.contains([`- ${exclusion}`, `- "${exclusion}"`, `- '${exclusion}'`], Str.trim(line))

/** The line of a workspace's manifest that writes `exclusion`. */
const exclusionLine = (workspace: WorkspaceText, exclusion: string): number =>
	lineOf(workspace.text, [exclusionsHeader], writesItem(exclusion))

/** An entry the root and a workspace both state, as each states it. */
type SharedEntry = Readonly<{ entry: string; root: Stated; workspace: Stated }>

/** The entries `workspace` shares with `root`, in the root's order. */
const sharedEntries = (
	root: ResolvedWorkspace,
	workspace: ResolvedWorkspace
): ReadonlyArray<SharedEntry> =>
	Arr.filterMap([...root.entries], ([entry, rootStated]) =>
		Option.match(Option.fromUndefinedOr(workspace.entries.get(entry)), {
			onNone: () => Result.failVoid,
			onSome: (stated) => Result.succeed({ entry, root: rootStated, workspace: stated })
		})
	)

/** The statement a version disagreement points at: the first that states a version the root's does not, else the first. */
const disagreeingSource = (shared: SharedEntry): Source =>
	Option.getOrElse(
		Arr.findFirst(
			shared.workspace.sources,
			(source) => !Arr.contains(shared.root.versions, source.version)
		),
		() => Arr.headNonEmpty(shared.workspace.sources)
	)

/** The excluded-version disagreements of `workspace`'s versioned exclusions over the entries it shares with the root,
 * each entry by the root's versions of it. */
const excludedVersionsOf = (
	workspace: ResolvedWorkspace,
	shared: ReadonlyMap<string, Stated>
): ReadonlyArray<Disagreement> =>
	Arr.flatMap(workspace.exclusions, (exclusion): ReadonlyArray<Disagreement> => {
		switch (exclusion.kind) {
			case "unversioned":
				return []
			case "versioned":
				return Arr.flatMap([...shared], ([entry, root]): ReadonlyArray<Disagreement> =>
					names(exclusion.pattern, entry) &&
					!Arr.every(exclusion.versions, (version) => Arr.contains(root.versions, version))
						? [
								{
									rule: "excluded version",
									file: workspace.file,
									line: exclusionLine(workspace, exclusion.raw),
									entry,
									exclusion: exclusion.raw,
									root: root.versions
								}
							]
						: []
				)
		}
	})

/** Every way the workspaces `vendored` disagree with `root`'s, by the agreement's three rules. */
export const disagreementsOf = (
	root: ResolvedWorkspace,
	vendored: ReadonlyArray<ResolvedWorkspace>
): ReadonlyArray<Disagreement> => {
	const shares = Arr.map(vendored, (workspace) => ({
		workspace,
		shared: sharedEntries(root, workspace)
	}))
	const perWorkspace = Arr.flatMap(shares, ({ workspace, shared }) =>
		Arr.flatMap(shared, (one): ReadonlyArray<Disagreement> => {
			const { entry } = one
			const theirs = naming(workspace.exclusions, entry)
			const ours = naming(root.exclusions, entry)
			return [
				...(Arr.makeEquivalence(Str.Equivalence)(one.workspace.versions, one.root.versions)
					? []
					: [
							{
								rule: "version",
								file: workspace.file,
								line: lineOf(
									workspace.text,
									Arr.map(disagreeingSource(one).section, isLine),
									yamlKey(entry)
								),
								entry,
								versions: one.workspace.versions,
								root: one.root.versions
							} as const
						]),
				...Arr.map(Arr.difference(ours, theirs), (exclusion) => ({
					rule: "exclusion" as const,
					file: workspace.file,
					line: lineOf(workspace.text, [], exclusionsHeader),
					entry,
					exclusion,
					statedBy: "root" as const
				})),
				...Arr.map(Arr.difference(theirs, ours), (exclusion) => ({
					rule: "exclusion" as const,
					file: workspace.file,
					line: exclusionLine(workspace, exclusion),
					entry,
					exclusion,
					statedBy: "workspace" as const
				})),
				...Option.match(patchedBy(root.patches.get(entry), workspace.patches.get(entry)), {
					onNone: () => [],
					onSome: (patched) => [
						{
							rule: "patch" as const,
							file: workspace.file,
							line: lineOf(
								workspace.text,
								patched === "root" ? [] : [patchesHeader],
								patched === "root" ? patchesHeader : yamlKey(entry)
							),
							entry,
							patched
						}
					]
				})
			]
		})
	)
	const sharedMap = (shared: ReadonlyArray<SharedEntry>): ReadonlyMap<string, Stated> =>
		new Map(Arr.map(shared, (one) => [one.entry, one.root] as const))
	return [
		...perWorkspace,
		...excludedVersionsOf(root, sharedMap(Arr.flatMap(shares, ({ shared }) => shared))),
		...Arr.flatMap(shares, ({ workspace, shared }) =>
			excludedVersionsOf(workspace, sharedMap(shared))
		)
	]
}

/** Versions as a list a reader takes in at a glance. */
const listed = (versions: ReadonlyArray<string>): string => Arr.join(versions, " and ")

/** What a disagreement tells its reader: what is wrong, and how to make it agree. */
const wordsOf = (disagreement: Disagreement): Readonly<{ message: string; suggestion: string }> => {
	const { entry } = disagreement
	switch (disagreement.rule) {
		case "version":
			return {
				message: `${entry} is ${listed(disagreement.versions)} in this workspace and ${listed(disagreement.root)} in the root's: one package at two versions in one tree.`,
				suggestion: `State ${entry} at ${listed(disagreement.root)} here, or move the root's to ${listed(disagreement.versions)}: one version everywhere.`
			}
		case "exclusion":
			return disagreement.statedBy === "root"
				? {
						message: `the root's workspace exempts ${entry} from the release-age wait by ${disagreement.exclusion}, which this workspace, sharing ${entry}, does not state.`,
						suggestion: `State ${disagreement.exclusion} here too, or drop it from the root's: one release-age policy for ${entry}.`
					}
				: {
						message: `this workspace exempts ${entry} from the release-age wait by ${disagreement.exclusion}, which the root's, sharing ${entry}, does not state.`,
						suggestion: `State ${disagreement.exclusion} in the root's too, or drop it here: one release-age policy for ${entry}.`
					}
		case "excluded version":
			return {
				message: `the release-age exclusion ${disagreement.exclusion} names a version of ${entry} the tree does not install: it installs ${listed(disagreement.root)}.`,
				suggestion: `Name ${entry}@${Arr.join(disagreement.root, " || ")}, or drop the exclusion.`
			}
		case "patch":
			switch (disagreement.patched) {
				case "root":
					return {
						message: `the root's workspace patches ${entry}, which this workspace, sharing ${entry}, does not patch.`,
						suggestion: `Patch ${entry} here with the root's patch, or drop the root's: one release of ${entry} in one tree.`
					}
				case "workspace":
					return {
						message: `this workspace patches ${entry}, which the root's, sharing ${entry}, does not patch.`,
						suggestion: `Patch ${entry} in the root's with this patch, or drop it here: one release of ${entry} in one tree.`
					}
				case "both":
					return {
						message: `this workspace patches ${entry} with another text than the root's patch of it.`,
						suggestion: `Patch ${entry} here with the root's patch's text, or move the root's to this one: one release of ${entry} in one tree.`
					}
			}
	}
}

/**
 * The agreement's findings over a repository: `root`, its root's workspace manifest where it holds one, and every
 * other one its tree holds, each patch read by `readPatch`, each disagreement at the line of the file that states it.
 */
export const catalogAgreementFindings = (
	input: Readonly<{
		root: Option.Option<WorkspaceText>
		vendored: ReadonlyArray<WorkspaceText>
		readPatch: PatchReader
	}>
): Effect.Effect<ReadonlyArray<WorkspaceFinding<"catalog-agreement">>, DevtoolFailure> =>
	Option.match(input.root, {
		onNone: () => Effect.succeed([]),
		onSome: (manifest) =>
			Effect.gen(function* () {
				const root = yield* resolvedWorkspace(manifest, input.readPatch)
				const vendored = yield* Effect.forEach(input.vendored, (one) =>
					resolvedWorkspace(one, input.readPatch)
				)
				return Arr.map(
					disagreementsOf(root, vendored),
					(disagreement): WorkspaceFinding<"catalog-agreement"> => ({
						file: disagreement.file,
						line: disagreement.line,
						column: 1,
						rule: "catalog-agreement",
						...wordsOf(disagreement)
					})
				)
			})
	})
