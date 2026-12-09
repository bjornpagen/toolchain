/**
 * The workspace gate's vendoring rule (src/workspace/vendoring.ts), in two properties.
 *
 * Its findings (vendoringFindingsOf), exhausted over what it reads of a repository that vendors by snapshot
 * (vendoring.fixtures.ts layouts): a manifest of no entry, one, or two laid out side by side, one outside vendor/, one
 * under the other's dest, one whose dest the other's name prefixes, or one dest listed twice; each entry's tree
 * recorded, drifted or no directory; and any of the hazards beside them. It must report exactly a finding at each
 * .gitmodules, at the root or in a vendored tree, each gitlink, each nested repository, each directory holding a .git
 * and each file under vendor/ in no tree, and, at the manifest's line of the entry's own dest, one for each other entry
 * whose dest its dest lies at or under and one for a dest that is no directory, and at its own treeSha's line one for
 * a drifted tree, and nothing else: no finding for a dest beside one its name prefixes, a dest outside vendor/ or the
 * manifest itself. Oracle: the specification, the rule's JSDoc. Features: each hazard, each layout, a recorded tree, a
 * drifted tree, a dest that is no directory.
 *
 * And a dest's tree (destTreesUnder), exhausted over checkouts of real repositories (vendoring.fixtures.ts checkouts)
 * whose vendored tree, committed with names git sorts by their bytes, an executable and a symbolic link, the working
 * tree holds with any of a file changed, made executable, deleted, added, a symbolic link added, an ignored file added,
 * a file replaced by a directory, a directory replaced by a symbolic link to its copy and the dest replaced by one,
 * beside a change and an untracked file of the root's own. Its id must be the one git records of the dest: `git add
 * -A` of the dest into a copy of the index, then `git write-tree --prefix` of the dest, or no directory where git
 * records a link in its place. Oracle: a second implementation, git's own. Features: each edit, and none.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Array as Arr, Effect } from "effect"
import {
	checkoutFeaturesOf,
	checkouts,
	expectedOf,
	featuresOf,
	inputOf,
	layouts,
	type Located,
	sortedLocated,
	treesOf
} from "#workspace/vendoring.fixtures.ts"
import { vendoringFindingsOf } from "#workspace/vendoring.ts"

/** Refuse exactly what the contract refuses of a repository that vendors by snapshot, each where it is written. */
export const refusesWhatTheContractRefuses = property.exhaust(layouts, {
	box: "a manifest of no entry, one, or two side by side, outside vendor/, under another's dest, name-prefixed or listed twice; each tree recorded, drifted or no directory; any subset of the six hazards",
	needs: {},
	situations: [
		"a .gitmodules at the root",
		"a vendored tree's .gitmodules",
		"a gitlink",
		"a nested repository",
		"a directory holding a .git",
		"a file under vendor/ in no tree",
		"no entries",
		"two trees side by side",
		"a dest outside vendor/",
		"a dest under another's",
		"a dest another's name prefixes",
		"a dest listed twice",
		"a recorded tree",
		"a drifted tree",
		"a dest that is no directory"
	],
	check: (_resources, c) => (layout) =>
		Effect.sync(() => {
			c.noteAll(featuresOf(layout))
			const found: ReadonlyArray<Located> = Arr.map(
				vendoringFindingsOf(inputOf(layout)),
				({ file, line, rule }) => ({ file, line, rule })
			)
			assert.deepEqual(sortedLocated(found), expectedOf(layout))
		}),
	oracle: { kind: "specification", name: "the vendoring rule's stated contract" },
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: '\t\t\tArr.lastNonEmpty(Str.split("/")(path)) === GITMODULES\n',
			replacement: "\t\t\tpath === GITMODULES\n",
			why: "A vendored tree's own .gitmodules, which the copy strips, passes the gate when the copy keeps it, and the repository vendors two ways; the layouts holding one fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: "\t\t...Arr.map(input.gitlinks, (path) =>\n",
			replacement: "\t\t...Arr.map(Arr.empty<string>(), (path) =>\n",
			why: "A gitlink, another repository's commit in place of its files, passes in a repository that vendors by snapshot, which then holds a submodule's tree nobody copies; the layouts holding one fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: "\t\t...Arr.map(input.gitDirectories, (directory) =>\n",
			replacement: "\t\t...Arr.map(Arr.empty<string>(), (directory) =>\n",
			why: "A directory holding a .git, a tree copied with its history, passes, and the next `git add` records it as a gitlink; the layouts holding one fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: "\t\t\tpath !== VENDORED_MANIFEST &&\n",
			replacement: "\t\t\ttrue &&\n",
			why: "The manifest itself is refused as a file under vendor/ in no tree, so no repository that vendors by snapshot passes; every layout fails."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: "\t\t\t!Arr.some(dests, (dest) => isAtOrUnder(dest)(path))\n",
			replacement: "\t\t\ttrue\n",
			why: "Every vendored tree's file is refused as one under vendor/ in no tree; the layouts with a tree under vendor/ fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: `\tpath === directory || Str.startsWith(\`\${directory}/\`)(path)\n`,
			replacement: "\tStr.startsWith(directory)(path)\n",
			why: "A dest beside one its name prefixes (vendor/grizzle-notes beside vendor/grizzle) is refused as lying under it; the name-prefixed layouts fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original:
				"\tconst others = Arr.filter(input.manifest.entries, (_other, other) => other !== index)\n",
			replacement: "\tconst others = input.manifest.entries\n",
			why: "Every entry lies at its own dest, so every manifest with an entry is refused; every layout with one fails."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: "\tconst tree = Option.flatten(Option.fromUndefinedOr(input.trees[index]))\n",
			replacement: "\tconst tree = Option.flatten(Option.fromUndefinedOr(input.trees[0]))\n",
			why: "Each entry is judged by the first entry's tree, so a second tree drifted or gone passes beside a first one recorded; the two-entry layouts whose trees differ fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: "\t\t\t\tactual === entry.treeSha\n",
			replacement: "\t\t\t\ttrue\n",
			why: "A vendored tree edited in place passes, its bytes no longer the commit its entry names, and the fix never goes upstream; the drifted layouts fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: "\treturn Arr.get(holding, occurrence).pipe(Option.getOrElse(() => 1))\n",
			replacement: "\treturn Arr.get(holding, 0).pipe(Option.getOrElse(() => 1))\n",
			why: "A dest listed twice is reported both times at its first entry's line, so the second entry is never pointed at; the listed-twice layouts fail."
		}
	]
})

/** Read each dest's tree as the one git records of it, without writing to the repository. */
export const treeIsWhatGitRecords = property.exhaust(checkouts, {
	box: "a vendored tree at vendor/den, committed, under any subset of the nine working-tree edits",
	needs: {},
	situations: [
		"no edit",
		"a file changed",
		"a file made executable",
		"a file deleted",
		"a file added",
		"a symbolic link added",
		"an ignored file added",
		"a file replaced by a directory",
		"a directory replaced by a symbolic link to its copy",
		"the dest replaced by a symbolic link to its copy"
	],
	check: (_resources, c) => (checkout) =>
		Effect.scoped(
			Effect.gen(function* () {
				c.noteAll(checkoutFeaturesOf(checkout))
				const { read, recorded } = yield* treesOf(checkout)
				assert.equal(read, recorded)
			})
		),
	oracle: {
		kind: "second-implementation",
		name: "git add -A of the dest into a copy of the index, then git write-tree --prefix of the dest"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: `\t\t\tsorted: \`\${directory}/\`,\n`,
			replacement: "\t\t\tsorted: directory,\n",
			why: "A tree's entries sorted by a nested tree's bare name, not git's name and \"/\", put vendor/den/a ahead of a-b and a.b, so every tree holding such names reads as drifted; every checkout fails."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original:
				"\t\tmode: Math.floor(info.mode / OWNER_EXECUTE) % 2 === 1 ? EXECUTABLE : REGULAR,\n",
			replacement: "\t\tmode: REGULAR,\n",
			why: "A file made executable reads as the tree its entry records, so a mode git commits is never compared; the checkouts with one fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: "\t\t\t\t(entry) => under(entry.path) && !Arr.contains(deleted, entry.path)\n",
			replacement: "\t\t\t\t(entry) => under(entry.path)\n",
			why: "A vendored file deleted from the working tree still counts at its index id, so the deletion passes; the checkouts with one fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original:
				'\tconst untracked = yield* listed(lsFilesIn, ["--others", "--exclude-standard"])\n',
			replacement: '\tconst untracked = yield* listed(lsFilesIn, ["--others"])\n',
			why: "An ignored file in a dest, which git add never records, counts as part of its tree, so a build output drifts the tree; the checkouts with one fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: "\t\t\t\t\t\tentry.mode !== GITLINK && Arr.contains(changed, entry.path)\n",
			replacement: "\t\t\t\t\t\tfalse\n",
			why: "A vendored file changed in place counts at its index id, so an edit to the copy passes until it is committed; the checkouts with a changed or chmodded file fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original: "\tif (Result.isSuccess(link)) {\n",
			replacement: "\tif (Result.isSuccess(link) && file.length < 0) {\n",
			why: "A symbolic link added to a dest is hashed as its target's bytes at 100644, not as git records a link; the checkouts adding one fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original:
				'\t\t\tif (Option.isSome(link) || Result.isFailure(info) || info.success.type !== "Directory") {\n',
			replacement: '\t\t\tif (Result.isFailure(info) || info.success.type !== "Directory") {\n',
			why: "A dest the working tree replaced with a symbolic link to a copy of its files is read through the link as the tree it records, where git records the link in its place; the checkouts with one fail."
		},
		{
			file: "packages/devtools/src/workspace/vendoring.ts",
			original:
				'\tconst deleted = Arr.filterMap(differences, ({ status, path }) =>\n\t\tstatus === "D" ? Result.succeed(path) : Result.failVoid\n\t)\n',
			replacement: '\tconst deleted = yield* listed(lsFilesIn, ["--deleted"])\n',
			why: "A vendored directory the working tree replaced with a symbolic link keeps its files at their index ids, which ls-files reads through the link, beside the link git adds in their place; the checkouts with one fail."
		}
	]
})
