/**
 * The submodule-checkout rule (src/workspace/submodules.ts submoduleFindings) over the submodules src/shared/git.ts
 * submodulesUnder reads, over trees of real repositories: a root vendoring a toolchain checked out at its gitlink,
 * moved past it by a commit in its checkout, moved with the move staged, left behind a gitlink the root committed a
 * bump of, uninitialized, with its directory gone, or not vendoring one, beside a qti-pie alone, uninitialized though
 * it vendors grizzle, or vendoring grizzle at its gitlink, moved past it or uninitialized, or none. The findings are
 * exactly one at each submodule, at any depth, that is gone, holds no repository of its own, or is checked out at
 * another commit than the index's gitlink records, naming its checkout's commit and then its gitlink's, or its
 * gitlink's alone where nothing is checked out, in the index's order, and nothing of a submodule checked out at its
 * gitlink, a staged move's among them, or of an uninitialized one's own submodules.
 *
 * Oracle: the specification, the rule's JSDoc. Features: a submodule at its gitlink, a submodule moved past its
 * gitlink, a moved submodule its index records, a submodule behind its bumped gitlink, an uninitialized submodule, a
 * submodule whose directory is gone, a submodule's submodule at its gitlink, moved and uninitialized, and an
 * uninitialized submodule's own submodules.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import {
	expectedFindingsOf,
	findingsIn,
	checkoutFeaturesOf,
	checkoutTrees
} from "#workspace/submodules.fixtures.ts"

/** Find every submodule, at any depth, not checked out at the commit the index's gitlink records, and nothing else. */
export const submoduleCheckouts = property.exhaust(checkoutTrees, {
	box: "a root vendoring a toolchain at its gitlink, moved past it, moved and staged, behind a bumped gitlink, uninitialized, gone or not at all, beside a qti-pie alone, uninitialized vendoring grizzle, vendoring grizzle at its gitlink, moved or uninitialized, or none",
	needs: {},
	situations: [
		"a submodule at its gitlink",
		"a submodule moved past its gitlink",
		"a moved submodule its index records",
		"a submodule behind its bumped gitlink",
		"an uninitialized submodule",
		"a submodule whose directory is gone",
		"a submodule's submodule at its gitlink",
		"a submodule's submodule moved",
		"a submodule's submodule uninitialized",
		"an uninitialized submodule's own submodules"
	],
	check: (_resources, c) => (tree) =>
		Effect.scoped(
			Effect.gen(function* () {
				c.noteAll(checkoutFeaturesOf(tree))
				const { root, seen } = yield* findingsIn(tree)
				assert.deepEqual(seen, expectedFindingsOf(root, tree))
			})
		),
	oracle: { kind: "specification", name: "the submodule-checkout rule's stated contract" },
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/submodules.ts",
			original: "\t\t\t\t\t...(checkout.head === gitlink\n",
			replacement: "\t\t\t\t\t...(checkout.head === gitlink || checkout.head.length >= 0\n",
			why: "A checkout at another commit than its gitlink records passes, as every one did: a jj workspace's vendored toolchain left behind a rebased bump ran its gates on the old commit unseen; the trees whose toolchain or grizzle moved, or stayed behind a bump, fail."
		},
		{
			file: "packages/devtools/src/workspace/submodules.ts",
			original: "\t\t\t\t\t...submoduleFindings(root, checkout.submodules)\n",
			replacement: "",
			why: "A submodule's own submodules go unread, so qti-pie's vendored grizzle, checked out at any commit or none, passes; the trees whose grizzle moved or is uninitialized fail."
		},
		{
			file: "packages/devtools/src/shared/git.ts",
			original: '\t\tif (prefix !== "") {\n',
			replacement: "\t\tif (false) {\n",
			why: "An uninitialized submodule's empty directory is read as a checkout at the commit of the repository above it, named as its checkout's; the trees with an uninitialized toolchain, qti-pie or grizzle fail."
		},
		{
			file: "packages/devtools/src/shared/git.ts",
			original: '\t\tif (Result.isFailure(info) || info.success.type !== "Directory") {\n',
			replacement: '\t\tif (Result.isSuccess(info) && info.success.type === "File") {\n',
			why: "A submodule whose directory is gone is read by git run there, which fails, so the gate fails where it should find it; the trees whose toolchain's directory is gone fail."
		},
		{
			file: "packages/devtools/src/shared/git.ts",
			original: `\t\tpath === "" ? relative : \`\${path}/\${relative}\`\n`,
			replacement: "\t\trelative\n",
			why: "A submodule's submodule is read at its path from its own repository as if from the root, where nothing stands, so qti-pie's grizzle is found gone wherever it is; the trees whose qti-pie vendors grizzle checked out fail."
		},
		{
			file: "packages/devtools/src/shared/git.ts",
			original: "\t\t\tArr.filter(entries, (entry) => entry.mode === GITLINK),\n",
			replacement: "\t\t\tentries,\n",
			why: "Every entry of the index is read as a submodule, each file of the root's own found gone; every tree fails."
		},
		{
			file: "packages/devtools/src/workspace/submodules.ts",
			original: `is checked out at \${checkout.head}, where`,
			replacement: `is checked out at \${gitlink}, where`,
			why: "A moved checkout's finding names its gitlink's commit as the checkout's, so it names no commit the checkout is at; the trees whose toolchain or grizzle moved, or stayed behind a bump, fail."
		},
		{
			file: "packages/devtools/src/shared/git.ts",
			original: '\t\t\tdirectory,\n\t\t\t["rev-parse", "--show-prefix", "HEAD"],\n',
			replacement: '\t\t\troot,\n\t\t\t["rev-parse", "--show-prefix", "HEAD"],\n',
			why: "Every submodule's checkout is read as the root's, its HEAD the root's commit, so every checked-out submodule is found at the root's commit; every tree that vendors one checked out fails."
		},
		{
			file: "packages/devtools/src/shared/git.ts",
			original: `\t\tconst entries = yield* indexEntriesIn(path === "" ? root : \`\${root}/\${path}\`)\n`,
			replacement: `\t\tconst listed = yield* gitOutputIn(path === "" ? root : \`\${root}/\${path}\`, ["ls-tree", "-r", "-z", "HEAD"], "HEAD's tree")\n\t\tconst entries = Arr.map(Arr.filter(Str.split("\\0")(listed), Str.isNonEmpty), (record) => {\n\t\t\tconst [meta = "", file = ""] = Str.split("\\t")(record)\n\t\t\tconst [mode = "", , id = ""] = Str.split(" ")(meta)\n\t\t\treturn { mode, id, path: file }\n\t\t})\n`,
			why: "A gitlink is read from HEAD's tree, not the index, so a move staged with its checkout, as a bump is made, is found though the next commit records it; the trees whose toolchain's move is staged fail."
		}
	]
})
