/**
 * The workspace gate's tsconfig rules (src/workspace/tsconfigs.ts), over every tsconfig.json and `tsconfig.<name>.json`
 * of a workspace, at any depth, every one written as TypeScript reads a tsconfig, JSON with a comment and a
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
 * at the root's tsconfig.json, beside it, at a package's or beside that, with the standard's block or one that departs
 * from it: a diagnostic the standard sets to error off, the plugin's errors kept out of the exit status, its diagnostics
 * off, or a per-file override whose include names the tsconfig's own file, a glob, its directory, a file not there, or
 * nothing: the gate finds one rejected-diagnostics finding at a restatement that departs but by an override of its own
 * file, and none anywhere else. Oracle: the specification, the rule's contract: every tsconfig that declares the plugin
 * sets every diagnostic and every option that decides its verdict as the standard does, and sets a diagnostic apart only
 * in an override that names its files.
 *
 * rolesFollowTheExtendsGraph exhausts what a tsconfig is over where it lies (beside the root's, deeper in a directory
 * that is no package, deeper in a package), what it extends (the root, the shared base, nothing) and whether the root's
 * chain reaches it: one the root's chain reaches is its base, held to nothing of the block but a chain that ends, and
 * every other is a project held to the root's block. Oracle: the specification, that contract.
 *
 * projectsRootTheirFiles exhausts the project-roots rule over how a package's tsconfig roots its files (src/a.ts and
 * .hidden/b.ts): TypeScript's default, an include of src, of a directory with no file, ending in `**`, of `*` before a
 * dotted directory, files naming its file, no files beside references, an exclude of its file, an include it inherits
 * from a base: one finding where it roots no file as TypeScript reads it, none at the root, which roots every file.
 * Oracle: the specification, TypeScript's reading of files, include and exclude through a chain.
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
	expectedProjectRootCounts,
	expectedReachesOf,
	expectedReadingOf,
	expectedRoleCount,
	expectedStandardCounts,
	listings,
	pluginBlockCounts,
	projectRootCounts,
	reachCases,
	restatements,
	roleCounts,
	roles,
	rootings,
	rosterReadingOf,
	standardCounts,
	workspaces,
	written
} from "#workspace/tsconfigs.fixtures.ts"
import { reaches } from "#workspace/tsconfigs.ts"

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
			original: "\t\tisTsconfigName(path.basename(file)) &&\n",
			replacement: "\t\tpath.basename(file) === PRIMARY &&\n",
			why: "A tsconfig.<name>.json goes unread, as before the variants were held, so one a typecheck's -p names (grizzle's packages/grizzle/tsconfig.dom.json) may declare plugins or extend nothing that exists and draw no finding; the directory property fails at a variant that does."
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
				'\t\t\t[\n\t\t\t\ttsconfigs.rootTsconfig,\n\t\t\t\t...Arr.filterMap(tsconfigs.others, (one) =>\n\t\t\t\t\tStr.endsWith("/tsconfig.json")(one.chain.file) ? Result.succeed(one.chain) : Result.failVoid\n\t\t\t\t)\n\t\t\t],\n',
			why: "A tsconfig.<name>.json is held to no standard, as before, so a variant a typecheck's -p names may restate the Effect plugin with a diagnostic turned off and no reason; the property fails at each variant that does."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\t\t\t\tVERDICT_OPTIONS,\n",
			replacement: "\t\t\t\tArr.empty<VerdictOption>(),\n",
			why: "The verdict options go unread, as before, so a root tsconfig that keeps the plugin's errors out of the exit status, or turns its diagnostics off, passes rejected-diagnostics while no Effect diagnostic can fail a typecheck; the property fails at each such restatement."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\t\t\t...overrideFindings(tsconfigs, file, plugin),\n",
			replacement: "",
			why: "A per-file override goes unread, as before, so one whose include is a glob, a directory or nothing turns a diagnostic off across the repository with no reason; the property fails at each such override."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\t\treturn Arr.isReadonlyArrayNonEmpty(include)\n",
			replacement: "\t\treturn true\n",
			why: "An override with no include is read as one of no file, where the language service holds every file to it; the property fails at the override of no file."
		}
	]
})

export const rolesFollowTheExtendsGraph = property.exhaust(roles, {
	box: "a tsconfig beside the root's, deeper in no package or deeper in a package, extending the root, the shared base or nothing, the root's chain reaching it or not",
	needs: { dir: Scratch.dir },
	situations: [],
	check:
		({ dir }) =>
		(roled) =>
			Effect.gen(function* () {
				const scratch = yield* dir
				const counted = yield* roleCounts(scratch, roled)
				assert.equal(counted, expectedRoleCount(roled))
			}),
	oracle: {
		kind: "specification",
		name: "the rule's contract: a tsconfig the root tsconfig.json's chain reaches is its base, which the root's block replaces, and every other tsconfig, at any depth, is a project held to the root's block"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\t\tArr.contains(bases, file)\n",
			replacement: "\t\ttrue\n",
			why: "Every tsconfig is read as a base, as every one beside the root's was, so a root variant a typecheck's -p names may take its plugins from the shared base or none and pass; the property fails at each project that does."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\tconst bases = reachedFrom(rootTsconfig.chain)\n",
			replacement: "\tconst bases = Arr.empty<string>()\n",
			why: "No tsconfig is read as the root's base, so a base the root extends, whose block the root's replaces, is held to the root's block it cannot carry; the property fails at each base the root reaches."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\t\tfile !== PRIMARY &&\n",
			replacement:
				'\t\tfile !== PRIMARY &&\n\t\t(!Str.includes("/")(file) || Str.startsWith("packages/p/tsconfig")(file)) &&\n',
			why: "A tsconfig below the root's directory or a package's goes unread, as before, so one deeper in the tree may take its plugins from anywhere; the property fails at each deeper place."
		}
	]
})

export const projectsRootTheirFiles = property.exhaust(rootings, {
	box: "a package tsconfig rooting its files by default, by include, files, exclude or an inherited include, each as TypeScript reads it",
	needs: { dir: Scratch.dir },
	situations: [],
	check:
		({ dir }) =>
		(rooting) =>
			Effect.gen(function* () {
				const scratch = yield* dir
				const counted = yield* projectRootCounts(scratch, rooting)
				assert.deepEqual(counted, [...expectedProjectRootCounts(rooting)])
			}),
	oracle: {
		kind: "specification",
		name: "the rule's contract: every project roots a TypeScript file of the repository's own, as TypeScript reads its files, include and exclude through its chain"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\tconst reach: Reach = { include, exclude: excludeOf(tsconfigs.root, chain) }\n",
			replacement: "\tconst reach: Reach = { include, exclude: [] }\n",
			why: "A project's exclude goes unread, so one whose exclude drops every file it includes passes as rooting them; the property fails at the exclude rooting."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: '\t\t\t\t\tone.kind === "found" ? specOf(root, spec)(one.chain) : Option.none()\n',
			replacement: "\t\t\t\t\tOption.none()\n",
			why: "A spec is never inherited from a base, so a project that takes its include from one is read as including its own directory; the property fails at the inherited include."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: '\t\t\t\t!Option.contains(Arr.last(components), "**") &&\n',
			replacement: "",
			why: "An include ending in ** is read as every file beneath it, which TypeScript reads as none; the property fails at that rooting."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: '\t\tStr.startsWith(".")(segment) &&\n',
			replacement: "\t\tfalse &&\n",
			why: "A wildcard is read as matching a name that begins with a dot, which TypeScript's never does; the property fails at the * before a dotted directory."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\tconst listed = Option.getOrElse(files, () => [])\n",
			replacement: "\tconst listed = Arr.empty<string>()\n",
			why: "A project's files go unread, so one that names its file there roots nothing; the property fails at the files rooting."
		},
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original: "\t\t\tArr.isReadonlyArrayNonEmpty(rootedBy(tsconfigs, chain))\n",
			replacement: "\t\t\ttrue\n",
			why: "No project is held to rooting a file, as before, so a solution-style tsconfig of no files, or one whose include names nothing, passes a typecheck that checked nothing; the property fails at each such rooting."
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

export const reachesAgreesWithRecursiveMatcher = property.exhaust(reachCases, {
	box: "include patterns with multiple ** wildcards beside unwalked directories (node_modules, .hidden), paired with prefix and full excludes across matching and non-matching paths",
	needs: {},
	situations: [],
	check: () => (reachCase) =>
		Effect.sync(() => {
			const actual = reaches(
				{
					include: [reachCase.include],
					exclude: reachCase.exclude === "" ? [] : [reachCase.exclude]
				},
				reachCase.file
			)
			assert.equal(actual, expectedReachesOf(reachCase))
		}),
	oracle: {
		kind: "second-implementation",
		name: "recursive backtracking implementation of TypeScript include and exclude matching"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/tsconfigs.ts",
			original:
				"\t\t\t\t\tcanWalk ??= walked(seg)\n\t\t\t\t\tif (canWalk) {\n\t\t\t\t\t\tnext |= 1 << c\n\t\t\t\t\t}\n",
			replacement: "\t\t\t\t\tnext |= 1 << c\n",
			why: "A `**` include walks through unwalked directories (`node_modules`, `.hidden`), matching files TypeScript skips; the property fails."
		}
	]
})
