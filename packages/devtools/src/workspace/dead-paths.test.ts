/**
 * The dead-paths gate (src/workspace/dead-paths.ts), searched over repositories drawn from a grammar of its contract: a
 * tree of files, and the globs of its oxlint overrides and the files its side-effect-free
 * options list modules at, each built from a file of the tree (live: the file itself, a directory above it with `**`,
 * its name under `**`, a star for one segment's part, a `?` for one character, a choice of `{a,b}`; a listing at the
 * file itself, at the top of the configuration, in an override or in both) or from a path no file holds (dead: a file
 * beside the tree's, a directory beneath none, a name no file ends in; a listing beneath a directory no file is under,
 * at a file's directory or at a file's path from other than the root, at the top, in an override or in both), beside a
 * glob the gate cannot read (a character class, a negation) and the preset's own globs (test modules, test scope),
 * which it leaves alone; and globs a package's own configuration states, read from its directory as oxlint reads them
 * (live: built from a file beneath it; dead: that file's path from the root), where the gate read the root's
 * configuration alone (neon-r2 gate-model#2). Every glob, path and listing carries the findings the contract gives it, one for a dead or
 * unreadable one, however many scopes list it, and none else, and the gate's findings over the repository must be
 * exactly that many.
 *
 * Oracle: the specification, the gate's JSDoc: every path a repository states about its files names one. Features: a
 * live glob, a dead glob, a live glob in a package's configuration, a root path in a package's configuration, an
 * unreadable glob, a standard glob, a live listing, a
 * dead listing, one in an override, one twice, and side-effect-free's entries with options beside its first, which it
 * does not read; and, for the glob forms alone, each way a live glob is built from its file.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import {
	expectedOf,
	featuresOf,
	findingsOf,
	matched,
	repositories
} from "#workspace/dead-paths.fixtures.ts"
import { globMatches } from "#workspace/dead-paths.ts"

/** Finds exactly the globs and side-effect-free listings that name no file. */
export const deadPathsFound = property.explore(repositories, {
	needs: {},
	situations: [
		"a live glob",
		"a dead glob",
		"a live glob in a package's configuration",
		"a root path in a package's configuration",
		"an unreadable glob",
		"a standard glob",
		"a live listing",
		"a dead listing",
		"a dead listing in an override",
		"a dead listing twice",
		"an entry with further options"
	],
	check: (_resources, c) => (repository) =>
		Effect.sync(() => {
			c.noteAll(featuresOf(repository))
			assert.deepEqual(findingsOf(repository), expectedOf(repository))
		}),
	oracle: {
		kind: "specification",
		name: "the gate's stated contract: every path a repository states about its files names one"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/dead-paths.ts",
			original: "\t\tconst files = filesFrom(stated.files, lint.path)\n",
			replacement: "\t\tconst files = stated.files\n",
			why: "A package's configuration's globs are read from the root, where oxlint reads them from the configuration's directory: a glob of the package's own files is dead and one naming the package from the root is live (neon-r2 gate-model#2)."
		},
		{
			file: "packages/devtools/src/workspace/dead-paths.ts",
			original: "\treturn [...deadGlobs, ...deadListings]\n",
			replacement: "\treturn [...deadGlobs]\n",
			why: "A side-effect-free listing at no file draws no finding, as before, so grizzle's listing of vendor/toolchain/packages/limit/src/limit.ts, a file the toolchain deleted, proves its four functions to every file importing @bjornpagen/limit and is checked nowhere; the property fails at every dead listing."
		},
		{
			file: "packages/devtools/src/workspace/dead-paths.ts",
			original: "\t\tArr.flatMap(scopes, (rules) =>\n",
			replacement: "\t\tArr.flatMap(Arr.take(scopes, 1), (rules) =>\n",
			why: "Only the configuration's top is read, so an override that sets side-effect-free's options lists its modules unchecked; the property fails at a dead listing in an override."
		},
		{
			file: "packages/devtools/src/workspace/dead-paths.ts",
			original:
				"\tArr.dedupe(\n\t\tArr.flatMap(scopes, (rules) =>\n\t\t\tOption.match(decodeListing(rules[LISTING_RULE]), {\n\t\t\t\tonNone: () => [],\n\t\t\t\tonSome: ([, options]) => listedFilesOf(options)\n\t\t\t})\n\t\t)\n\t)\n",
			replacement:
				"\tArr.flatMap(scopes, (rules) =>\n\t\tOption.match(decodeListing(rules[LISTING_RULE]), {\n\t\t\tonNone: () => [],\n\t\t\tonSome: ([, options]) => listedFilesOf(options)\n\t\t})\n\t)\n",
			why: "A path the top and an override both list is reported once for each, two findings for one dead listing; the property fails at a dead listing twice."
		},
		{
			file: "packages/devtools/src/workspace/dead-paths.ts",
			original: "\t\t\tArr.filter(lint.listed, (path) => !Arr.contains(stated.files, path)),\n",
			replacement:
				'\t\t\tArr.filter(\n\t\t\t\tlint.listed,\n\t\t\t\t(path) => !Arr.some(stated.files, (file) => file === path || Str.startsWith(path + "/")(file))\n\t\t\t),\n',
			why: "A listing at a directory counts as held when a file lies beneath it, though the rule checks a listing in one file at its path and never in a directory; the property fails at a listing at a file's directory."
		},
		{
			file: "packages/devtools/src/workspace/dead-paths.ts",
			original:
				"\tSchema.TupleWithRest(Schema.Tuple([Schema.Unknown, sideEffectFree.options]), [Schema.Unknown])\n",
			replacement: "\tSchema.Tuple([Schema.Unknown, sideEffectFree.options])\n",
			why: "An entry with options beside its first does not decode, so it lists none, though oxlint hands the rule its first options and the rule checks them; the property fails at a dead listing in such an entry."
		}
	]
})

/** Matches every file a live glob is built from, by each form the gate reads. */
export const liveGlobMatchesItsFile = property.explore(matched, {
	needs: {},
	situations: [
		"the file itself",
		"its name under **",
		"a directory above it",
		"its extension anywhere",
		"a star for its name",
		"a ? for one character",
		"a choice of names"
	],
	check: (_resources, c) => (one) =>
		Effect.sync(() => {
			c.note(one.built.form)
			assert.deepEqual(globMatches(one.built.glob, one.file), true)
		}),
	oracle: {
		kind: "specification",
		name: "the gate's glob forms: a glob built from a file matches it"
	},
	kept: [],
	kills: []
})
