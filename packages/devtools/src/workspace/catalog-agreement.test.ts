/**
 * The workspace gate's catalog agreement (src/workspace/catalog-agreement.ts), searched over repositories drawn from a
 * grammar of its contract (catalog-agreement.fixtures.ts): a root's pnpm workspace, or none, and one to three other
 * workspaces of its tree, one vendored inside another, each stating a roster of packages in a catalog, a named catalog,
 * both, under an override or an override deferring to the catalog, or not at all, with release-age exclusions by name,
 * by glob and by versions, and patches of some packages by one of two texts. The agreement must report exactly the
 * disagreements of each workspace with the root's over the entries they share, each where its file states it: a version
 * the root does not state, an exclusion one of them alone states, a versioned exclusion that names a version the root
 * does not install, and a patch one of them alone states or the two state apart; and nothing where the root holds no
 * workspace or a workspace agrees.
 *
 * Oracle: the specification, the agreement's JSDoc read over the names its module exports.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property, ReplayToken } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import {
	expectedOutcomeOf,
	featuresOf,
	outcomeOf,
	repositories
} from "#workspace/catalog-agreement.fixtures.ts"

/** Give each repository exactly the disagreements its workspaces draw, each where its file states it. */
export const catalogAgreementOf = property.explore(repositories, {
	needs: {},
	situations: [
		"a workspace that agrees with the root's",
		"a version mismatch",
		"an entry one side alone states",
		"an override in a catalog's place",
		"an override deferring to the catalog",
		"a scoped override deferring to the catalog",
		"a named catalog's entry",
		"a default catalog written under catalogs",
		"a version disagreeing in a later catalog",
		"an exclusion both state",
		"an exclusion the root alone states",
		"an exclusion the workspace alone states",
		"a versioned exclusion naming the root's version",
		"a versioned exclusion naming another version",
		"a versioned exclusion of an entry another workspace alone shares",
		"a glob exclusion",
		"a refused workspace",
		"a root with no workspace",
		"a workspace vendored inside another",
		"a patch both state alike",
		"a patch the root alone states",
		"a patch the workspace alone states",
		"a patch stated two ways"
	],
	check: (_resources, c) => (repository) =>
		Effect.gen(function* () {
			c.noteAll(featuresOf(repository))
			const outcome = yield* outcomeOf(repository)
			assert.deepEqual(outcome, expectedOutcomeOf(repository))
		}),
	oracle: {
		kind: "specification",
		name: "the agreement's stated contract over the names its module exports"
	},
	kept: [
		{
			token: ReplayToken(
				"src/workspace/catalog-agreement.test.ts#catalogAgreementOf:-:0.3.0.0.1.0.1.0.0.0.0.0.0.0.1.0.0.1.0.0.0.0.0.0.0.0.0.0.0.0.1.3.0.1.0.0.0.0.0.0.0"
			),
			reason:
				"a vendored workspace whose @effect/vitest agrees in its catalog and disagrees in its named catalog, the disagreement at the later statement: drawn on the rotating stream alone (seed 0x1ce3e9b2, case 19) once the grammar draws patches, so the kill of the later statement's line survived the gate's own cases",
			since: "2026-12-09"
		}
	],
	kills: [
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: "patchedBy(root.patches.get(entry), workspace.patches.get(entry))",
			replacement: "patchedBy(root.patches.get(entry), root.patches.get(entry))",
			why: "The patch rule is gone: a vendored workspace that installs arkregex unpatched, or patched another way, beside a root that patches it passes, so the tree installs two releases of one package; every repository with a patch disagreement fails."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original:
				"\t\t\t\t...(Arr.makeEquivalence(Str.Equivalence)(one.workspace.versions, one.root.versions)\n",
			replacement:
				"\t\t\t\t...(Arr.makeEquivalence(Str.Equivalence)(one.workspace.versions, one.workspace.versions)\n",
			why: "The version rule is gone: a vendored workspace that states oxfmt at 0.79.0 where the root states 0.78.0 passes, as edullm's vendored toolchain did; every repository with a version mismatch fails."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: "\t\t\t\t...Arr.map(Arr.difference(ours, theirs), (exclusion) => ({\n",
			replacement: "\t\t\t\t...Arr.map(Arr.difference(ours, ours), (exclusion) => ({\n",
			why: "An exclusion the root alone states passes: the root exempts effect from the release-age wait and a vendored grizzle, sharing effect, does not; the repositories with an exclusion the root alone states fail."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: "\t\t\t\t...Arr.map(Arr.difference(theirs, ours), (exclusion) => ({\n",
			replacement: "\t\t\t\t...Arr.map(Arr.difference(theirs, theirs), (exclusion) => ({\n",
			why: "An exclusion a vendored workspace alone states passes: the tree trusts a fresh release by two policies; the repositories with an exclusion the workspace alone states fail."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original:
				"\t\t\t\t\t!Arr.every(exclusion.versions, (version) => Arr.contains(root.versions, version))\n",
			replacement: "\t\t\t\t\t!Arr.every(exclusion.versions, Str.isNonEmpty)\n",
			why: "A versioned exclusion that names a version the tree does not install passes, as metis's @ui-sdk/core@0.1.0-beta.2 did where the tree installs beta.10; the repositories with an exclusion naming another version fail."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: '\t\t\tsources.set(selector, [{ version, section: ["overrides:"] }])\n',
			replacement:
				'\t\t\tsources.set(selector, [...(sources.get(selector) ?? []), { version, section: ["overrides:"] }])\n',
			why: "An override joins the catalog's version instead of replacing it, though pnpm installs the override alone: a workspace whose override agrees with the root reads as disagreeing, and one whose catalog alone agrees reads as agreeing."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original:
				'\t\t? { kind: "catalog", catalog: Str.slice(CATALOG_PROTOCOL.length)(specifier) || DEFAULT_CATALOG }\n',
			replacement: '\t\t? { kind: "version", version: specifier }\n',
			why: "An override of `catalog:` reads as the version `catalog:` instead of the catalog's: a workspace that defers to its catalog disagrees with a root that states the same version."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: "\tif (!Arr.isReadonlyArrayNonEmpty(rest)) {\n",
			replacement: "\tif (!Arr.isReadonlyArrayNonEmpty(rest) || pattern.length >= 0) {\n",
			why: "A glob names no entry: `@effect/*` exempts no @effect package, so a root's `@effect/*` a vendored workspace lacks passes."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: "\t\tonNone: () => Effect.succeed(new Map(named)),\n",
			replacement:
				"\t\tonNone: () => Effect.succeed(new Map(Arr.filter(named, ([name]) => name !== DEFAULT_CATALOG))),\n",
			why: "A default catalog written as catalogs.default is no default catalog, as the synthetic empty `catalog:` shadowed it: an override of `catalog:` in such a workspace names no version and is refused, and its default entries are unstated; the repositories with a default catalog under catalogs fail."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: "\t\t\tArr.some(named, ([name]) => name === DEFAULT_CATALOG)\n",
			replacement: "\t\t\tfalse\n",
			why: "A default catalog stated both as `catalog` and as `catalogs.default`, which pnpm refuses, is read with the second over the first; the repositories with such a workspace fail."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: "\t\t\tconst target = targetOf(selector)\n",
			replacement: "\t\t\tconst target = selector\n",
			why: "A scoped override of `catalog:` (`a>oxfmt`, `oxfmt@<9`) looks its whole selector up in the catalog, which states no such entry: the repositories with a scoped override deferring to the catalog fail."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: "\t\t\t\t\tonNone: () =>\n\t\t\t\t\t\tEffect.fail(\n",
			replacement:
				"\t\t\t\t\tonNone: () =>\n\t\t\t\t\t\tEffect.succeed(CATALOG_PROTOCOL) ?? Effect.fail(\n",
			why: "An override naming a catalog that states no version of its target reads as the version `catalog:`, the fallback that made two workspaces agree on nothing: the repositories with a dangling catalog reference fail."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original:
				"\t\t\t\treturn Arr.isReadonlyArrayNonEmpty(versions) && Arr.every(versions, Str.isNonEmpty)\n",
			replacement: "\t\t\t\treturn Arr.isReadonlyArrayNonEmpty(versions)\n",
			why: 'An exclusion naming an empty version (`oxfmt@`) is read as excluding the version "": the repositories holding one fail.'
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: "\t\t\t(source) => !Arr.contains(shared.root.versions, source.version)\n",
			replacement: "\t\t\t(source) => Str.isNonEmpty(source.version)\n",
			why: "A version disagreement points at the entry's first statement, though that one agrees and a later catalog's disagrees: the repositories with a version disagreeing in a later catalog fail."
		},
		{
			file: "packages/devtools/src/workspace/catalog-agreement.ts",
			original: "\t\t\texcludedVersionsOf(workspace, sharedMap(shared))\n",
			replacement:
				"\t\t\texcludedVersionsOf(workspace, sharedMap(Arr.flatMap(shares, (each) => each.shared)))\n",
			why: "A vendored workspace's versioned exclusion is judged over the entries every vendored workspace shares with the root, not its own: one that does not state an entry another shares is held to the root's versions of it; the repositories with a versioned exclusion of an entry another workspace alone shares fail."
		}
	]
})
