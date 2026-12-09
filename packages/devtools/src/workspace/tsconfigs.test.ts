/**
 * The workspace gate's tsconfig rules (src/workspace/tsconfigs.ts), over the tsconfigs a typecheck's `-p` reads: the
 * root's tsconfig.json and each `tsconfig.<name>.json` beside it, and each package's tsconfig.json and each
 * `tsconfig.<name>.json` beside that, every one written as TypeScript reads a tsconfig, JSON with a comment and a
 * trailing comma (tsconfigs.fixtures.ts).
 *
 * pluginBlockFindings searches the effect-plugin-block rule over workspaces drawn from the shapes it reads: a root
 * tsconfig.json that declares the Effect plugin once, never, or more than once, beside other plugins or none, and
 * packages under it, each with no tsconfig, one that extends the root, one that extends a package's Effect-free base,
 * one that declares plugins of its own (an empty list among them, which drops the root's block as surely as any), or
 * one that extends a tsconfig that is not there, listed in the toolchain's effectFree or not; and beside the root's
 * tsconfig.json and each package's, a variant of one of those shapes or none. Every directory carries the number of
 * effect-plugin-block findings the rule gives it, one for each way a tsconfig of it is not the root's block alone and
 * none for one that holds it as it should, and the gate's findings over the workspace, counted at that directory, must
 * be exactly that many, with none at any other. Oracle: the specification, the rule's contract: the root tsconfig.json
 * holds the one Effect plugin block, every package has a tsconfig.json, and no tsconfig of the repository's own
 * declares a plugin of its own or extends what does not exist.
 *
 * standardHoldsEveryTsconfig exhausts the rejected-diagnostics rule over where a tsconfig restates the Effect plugin,
 * at the root's tsconfig.json, beside it, at a package's or beside that, with the standard's severities or one the
 * standard sets to error off: the gate finds one rejected-diagnostics finding at a restatement that turns a diagnostic
 * off, and none anywhere else. Oracle: the specification, the rule's contract: every tsconfig that declares the plugin
 * sets every diagnostic as the standard does.
 *
 * rosterNamesEachDiagnosticExactly exhausts the diagnostic-roster rule over a shared base's listing of a small roster,
 * one diagnostic listed by its exact name, respelled in kebab case, in lower case or with a capital first, by both its
 * exact name and its kebab case, not at all, or beside an unknown name: the language service reads a diagnostic by its
 * exact name, so a respelling is no listing of it, and is refused as a name the roster does not ship, its suggestion
 * the exact name. Oracle: the specification, the rule's contract: the shared base lists exactly the roster's
 * diagnostics, by their exact names.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Array as Arr, Effect } from "effect"
import {
	directoriesOf,
	expectedReadingOf,
	expectedStandardCounts,
	listings,
	pluginBlockCounts,
	restatements,
	rosterReadingOf,
	standardCounts,
	workspaces,
	written
} from "#workspace/tsconfigs.fixtures.ts"

export const pluginBlockFindings = property.explore(workspaces, {
	needs: { dir: Scratch.dir },
	situations: [
		"a directory that holds the block as it should",
		"a package that declares plugins",
		"a package that declares an empty plugin list",
		"a package with no tsconfig",
		"a package that extends a tsconfig that is not there",
		"a root that does not declare the plugin once",
		"a variant tsconfig that holds the block as it should",
		"a variant tsconfig that declares plugins",
		"a variant tsconfig that extends a tsconfig that is not there"
	],
	check:
		({ dir }, c) =>
		(workspace) =>
			Effect.gen(function* () {
				const directories = directoriesOf(workspace)
				c.noteAll(Arr.flatMap(directories, (one) => one.kinds))
				const scratch = yield* dir
				const root = yield* written(scratch, workspace)
				const counted = yield* pluginBlockCounts(root, workspace)
				assert.deepEqual(counted, [...Arr.map(directories, (one) => one.findings), 0])
			}),
	oracle: {
		kind: "specification",
		name: "the rule's contract: the root tsconfig.json holds the one Effect plugin block, every package has a tsconfig.json, and no tsconfig of the repository's own declares a plugin of its own or extends what does not exist"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original:
				'\t\tchain.config.compilerOptions?.plugins === undefined\n\t\t\t? []\n\t\t\t: [\n\t\t\t\t\tworkspaceFinding({\n\t\t\t\t\t\tfile: chain.file,\n\t\t\t\t\t\trule: "effect-plugin-block",',
			replacement:
				'\t\tchain.config.compilerOptions?.plugins === undefined ||\n\t\tchain.config.compilerOptions.plugins.length > 0\n\t\t\t? []\n\t\t\t: [\n\t\t\t\t\tworkspaceFinding({\n\t\t\t\t\t\tfile: chain.file,\n\t\t\t\t\t\trule: "effect-plugin-block",',
			why: "A tsconfig's own compiler plugins are read as none, so a package or a variant that declares plugins beside the root's one Effect plugin block draws no effect-plugin-block finding; the directory property fails."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\t\t\t...Arr.map(variantsIn(shown(one.leaf)), (file) => ({\n",
			replacement: "\t\t\t...Arr.map(Arr.empty<string>(), (file) => ({\n",
			why: "A package's tsconfig.<name>.json goes unread, as before, so one a typecheck's -p names (grizzle's packages/grizzle/tsconfig.dom.json) may declare plugins or extend nothing that exists and draw no finding; the directory property fails at a package whose variant does."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original:
				'\t\t...Arr.map(variantsIn("."), (file) => ({ file, role: { kind: "root-variant" } as const })),\n',
			replacement: "",
			why: "A tsconfig.<name>.json beside the root's goes unread, as before, so one that declares a second plugin block or extends nothing that exists draws no finding; the directory property fails at the root."
		},
		{
			file: "packages/devtools/src/shared/jsonc.ts",
			original: "allowTrailingComma: true",
			replacement: "allowTrailingComma: false",
			why: "A tsconfig with a trailing comma, which TypeScript reads, fails the gate, as strict JSON did before: every case fails, its tsconfigs written as TypeScript reads them."
		}
	]
})

export const standardHoldsEveryTsconfig = property.exhaust(restatements, {
	box: "a tsconfig that restates the Effect plugin at the root's tsconfig.json, beside it, at a package's or beside that, with the standard's severities or one set off",
	needs: { dir: Scratch.dir },
	situations: [],
	check:
		({ dir }) =>
		(restatement) =>
			Effect.gen(function* () {
				const scratch = yield* dir
				const counted = yield* standardCounts(scratch, restatement)
				assert.deepEqual(counted, expectedStandardCounts(restatement))
			}),
	oracle: {
		kind: "specification",
		name: "the rule's contract: every tsconfig that declares the Effect plugin sets every diagnostic as the standard does"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original:
				"\t\t\t[tsconfigs.rootTsconfig, ...Arr.map(tsconfigs.others, (one) => one.chain)],\n",
			replacement:
				'\t\t\t[\n\t\t\t\ttsconfigs.rootTsconfig,\n\t\t\t\t...Arr.filterMap(tsconfigs.others, (one) =>\n\t\t\t\t\tone.role.kind === "package" ? Result.succeed(one.chain) : Result.failVoid\n\t\t\t\t)\n\t\t\t],\n',
			why: "A tsconfig.<name>.json is held to no standard, as before, so a variant a typecheck's -p names may restate the Effect plugin with a diagnostic turned off and no reason; the property fails at each variant that does."
		}
	]
})

export const rosterNamesEachDiagnosticExactly = property.exhaust(listings, {
	box: "a shared base's listing of a three-diagnostic roster, one diagnostic by its exact name, respelled, beside a respelling, unlisted or beside an unknown name",
	needs: {},
	situations: [],
	check: () => (listing) =>
		Effect.sync(() => {
			assert.deepEqual(rosterReadingOf(listing), expectedReadingOf(listing))
		}),
	oracle: {
		kind: "specification",
		name: "the rule's contract: the shared base lists exactly the roster's diagnostics, by their exact names"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\t\t\tArr.contains(input.listed, diagnostic)\n",
			replacement:
				"\t\t\tArr.some(input.listed, (name) => foldedOf(name) === foldedOf(diagnostic))\n",
			why: "A roster diagnostic counts as listed under any spelling with case and hyphens set aside, as the old comparison read it, so a shared base that lists floating-effect, which the language service never reads as floatingEffect, passes as listing it; the property fails for every respelling."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\t\t\tArr.contains(input.roster, diagnostic)\n",
			replacement:
				"\t\t\tArr.some(input.roster, (name) => foldedOf(name) === foldedOf(diagnostic))\n",
			why: "A listed name counts as shipped under any spelling with case and hyphens set aside, so a respelling beside the exact name, which sets nothing, passes; the property fails for every respelling."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "(shipped) => foldedOf(shipped) === foldedOf(diagnostic)",
			replacement: "() => false",
			why: "A respelling is refused with the bare advice to remove it, never the exact name it means; the property fails for every respelling, its finding naming no spelling."
		}
	]
})
