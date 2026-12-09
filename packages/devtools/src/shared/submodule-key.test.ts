/**
 * The submodules' key (src/shared/submodule-key.ts submoduleKeyUnder), which toolchain-turbo hands every turbo task as
 * TOOLCHAIN_SUBMODULES, over trees of real repositories: a root vendoring a toolchain checked out, uninitialized, with
 * its directory gone or not at all, beside a qti-pie vendoring grizzle or none, each read before a change, after it,
 * after another of its kind, after the first again and after it is undone. The key holds an entry for every submodule
 * the index records at any depth, each before its own, in the index's order: a checkout's commit alone where its files
 * are that commit's, `missing` and `unchecked` where it has none; a commit made in a checkout moves its entry, and
 * every change of a checkout's own files, text or binary, staged or not, an untracked file, link or repository, gives
 * it its commit and a digest of the changes, the same changes the same digest and others another, and its commit alone
 * again once they are undone; no change of the root's own files, nor a file a checkout's ignore rules leave out,
 * changes it.
 *
 * Oracle: the specification, submoduleKeyUnder's JSDoc. Features: a submodule checked out, uninitialized, or whose
 * directory is gone, a submodule's submodule, the root's own files changed, and each change of a submodule's checkout
 * and of its submodule's.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import {
	comparedOf,
	expectedReadsOf,
	keyedFeaturesOf,
	keyedTrees,
	readsOf
} from "#shared/submodule-key.fixtures.ts"

/** State every submodule at any depth by its checkout and its files, changed by nothing else. */
export const submoduleKeys = property.exhaust(keyedTrees, {
	box: "a root vendoring a toolchain checked out, uninitialized, gone or not at all, beside a qti-pie vendoring grizzle or none, read before and after a change of the root's own files, of a file of a checkout's own as text or binary, staged or not, of an untracked file, an ignored one, an untracked link or a nested repository, or of a checkout's commit, after another of its kind, after the first again and after it is undone",
	needs: {},
	situations: [
		"a submodule checked out",
		"an uninitialized submodule",
		"a submodule whose directory is gone",
		"a submodule's submodule",
		"the root's own files changed",
		"a file edited in a submodule",
		"a binary edit in a submodule",
		"an edit staged in a submodule",
		"an untracked file in a submodule",
		"an ignored file in a submodule",
		"an untracked link in a submodule",
		"a nested repository in a submodule",
		"a commit made in a submodule",
		"a file edited in a submodule's submodule",
		"a commit made in a submodule's submodule"
	],
	check: (_resources, c) => (keyed) =>
		Effect.scoped(
			Effect.gen(function* () {
				c.noteAll(keyedFeaturesOf(keyed))
				const { reads, commits } = yield* readsOf(keyed)
				assert.deepEqual(comparedOf(reads, commits), expectedReadsOf(keyed))
			})
		),
	oracle: { kind: "specification", name: "submoduleKeyUnder's stated contract" },
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: '\t"diff",\n\t"HEAD",\n',
			replacement: '\t"diff",\n',
			why: "The diff is of the index to the working tree, so an edit staged, as a bump's checkout often holds one, leaves the key alike; the cases staging an edit in the toolchain's checkout fail."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: '\t"--no-textconv",\n\t"--ignore-submodules=all"\n',
			replacement: '\t"--no-textconv"\n',
			why: "A checkout's diff states its own submodules' commits and changes, so qti-pie's entry changes with grizzle's, which has its own; the cases changing grizzle's checkout fail."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: "\t\tif (diff.size === 0 && !Arr.isReadonlyArrayNonEmpty(untracked)) {\n",
			replacement: "\t\tif (diff.size === 0) {\n",
			why: "A checkout whose only change is an untracked file is stated as its commit alone, so a task replays the pass of the files before it was written; the cases writing an untracked file, link or repository fail."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original:
				'\t\tconst untracked = yield* lsFilesIn(directory, ["--others", "--exclude-standard", "-z"])\n',
			replacement: '\t\tconst untracked = yield* lsFilesIn(directory, ["--others", "-z"])\n',
			why: "A file the checkout's ignore rules leave out, its node_modules' among them, changes the key, so every install misses every task's cache; the cases writing an ignored file fail."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: `\t\t\t\t.update(Arr.join([\`diff\\0\${diff.digest}\`, ...records], "\\0"))\n`,
			replacement: `\t\t\t\t.update(\`diff\\0\${diff.digest}\`)\n`,
			why: "The digest reads the diff alone, so one untracked file's bytes read like another's; the cases writing a second untracked file, link or repository after a first fail."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: `\t\treturn \`\${relative}\\0file\\0\${bytes.digest}\`\n`,
			replacement: `\t\treturn \`\${relative}\\0file\\0\`\n`,
			why: "An untracked file is read by its path alone, so its edits leave the key alike; the cases rewriting an untracked file fail."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: "\t\tif (Result.isSuccess(link)) {\n",
			replacement: "\t\tif (Result.isSuccess(link) && relative.length < 0) {\n",
			why: "An untracked link is read as the file it names, a directory there, which no stream reads; the cases writing an untracked link fail."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: '\t\tif (Str.endsWith("/")(relative)) {\n',
			replacement: "\t\tif (false) {\n",
			why: "A nested repository, which git lists by its directory, is read as a file, which no stream reads; the cases initializing a nested repository fail."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: '\t\t\t\tArr.join([checkout.head, ...changes], "+")\n',
			replacement: "\t\t\t\tcheckout.head\n",
			why: "A checkout is stated by its commit alone, so its changes leave the key alike and a task replays the pass of the files of its commit; every case changing a checkout's files fails."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: "\t\t: Effect.succeed(checkout.kind)\n",
			replacement: '\t\t: Effect.succeed("missing")\n',
			why: "An uninitialized checkout is stated as gone; the cases with an uninitialized toolchain fail."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original:
				'\t\t...(submodule.checkout.kind === "at" ? flattened(submodule.checkout.submodules) : [])\n',
			replacement: "",
			why: "A submodule's own submodules go unread, so grizzle in qti-pie is stated by nothing; every case vendoring qti-pie fails."
		},
		{
			file: "packages/devtools/src/shared/submodule-key.ts",
			original: "\t\tconst submodules = held ? yield* submodulesUnder(root) : []\n",
			replacement: "\t\tconst submodules: ReadonlyArray<Submodule> = []\n",
			why: "No submodule is read, so the key is `{}` wherever the root vendors one and every task replays its pass across every bump; every case vendoring a submodule fails."
		}
	]
})
