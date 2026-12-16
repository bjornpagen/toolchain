/**
 * The verdict cache's reads of a repository (runner/affected.ts): the files it tracks, listed NUL-ended by git (`-z`),
 * are read with each path as git wrote it, over every set of a plain name and names beginning or ending with white
 * space; and a runner's entry is placed against the repository as its path resolves (runnerRootsIn), a file of it, an
 * installed runner, or refused as lying outside it or being its root. Oracles are stated per property.
 */
import { Effect, Result } from "effect"
import { assert } from "#assert.ts"
import { assertThat, setOf } from "#matcher.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	becauseOf,
	CLONE_SITUATIONS,
	cloneShapes,
	cloneSituationOf,
	cloneTopologyAt,
	ENTRY_SITUATIONS,
	entrySituationOf,
	expectedCanonicalRemoteOf,
	type Placed,
	PLACED,
	REMOTE_SITUATIONS,
	remoteSituationOf,
	remoteSpellings,
	REPOSITORY,
	repositoryTracking,
	runnerEntries,
	TRACKED_SITUATIONS,
	trackedNames,
	trackedSituationOf
} from "#runner/affected.fixtures.ts"
import { canonicalRemoteOf, identityOf, runnerRootsIn, trackedIn } from "#runner/affected.ts"

export const aTrackedPathIsReadAsGitWritesIt = property.exhaust(trackedNames, {
	box: "every non-empty set of a plain name, a name beginning with a space, one beginning with a tab and one ending with a space, tracked by a repository of its own",
	needs: { directory: Scratch.dir },
	situations: TRACKED_SITUATIONS,
	check:
		({ directory }, c) =>
		(names) =>
			Effect.gen(function* () {
				c.note(trackedSituationOf(names))
				const scratch = yield* directory
				const repository = yield* repositoryTracking(scratch, names)
				const tracked = yield* trackedIn(repository)
				assertThat(tracked, setOf(names))
			}),
	oracle: {
		kind: "specification",
		name: "the files a repository tracks are read with every path as git wrote it, white space at either end kept"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "\t\trequired(cwd, args, why),\n\t\t(text): ReadonlySet<string> =>",
			replacement: "\t\tgitLine(cwd, args, why),\n\t\t(text): ReadonlySet<string> =>",
			why: "A list of paths is read as a one-line answer, trimmed, so a first path that begins with white space is read without it, a file the repository does not track; the property fails."
		}
	]
})

export const aRunnerEntryIsPlacedAsItsPathResolves = property.exhaust(runnerEntries, {
	box: "a runner's one entry: a file of the repository written plainly, through `..` that stays in it, through `..` that leaves it and comes back, through a doubled slash, under its node_modules, through `..` that leaves it, elsewhere, and its root",
	needs: {},
	situations: ENTRY_SITUATIONS,
	check: (_resources, c) => (entry) =>
		Effect.sync(() => {
			c.note(entrySituationOf(entry))
			const placed = Result.match(runnerRootsIn(REPOSITORY, [entry]), {
				onSuccess: (roots): Placed => ({ kind: "roots", roots }),
				onFailure: (refused): Placed => ({ kind: "refused", because: becauseOf(refused.message) })
			})
			assert.deepEqual(placed, PLACED[entry])
		}),
	oracle: {
		kind: "specification",
		name: "a runner entry is a file of the repository, an installed runner or refused exactly as its path resolves, its `.`, `..` and empty segments resolved"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "\treturn repoPathOf(Str.slice(1)(path)).pipe(\n",
			replacement: "\treturn Option.some(Str.slice(1)(path)).pipe(\n",
			why: "A path is placed by its text, not as it resolves, so an entry that leaves the repository by `..` and comes back, or leaves it for another, is refused as the root; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original:
				'\t\t\tResult.fromOption(repoPathOf(Str.slice(root.length + 1)(resolved)), (): Misplaced => "root")\n',
			replacement:
				'\t\t\tResult.fromOption(repoPathOf(Str.slice(root.length + 1)(resolved)), (): Misplaced => "outside")\n',
			why: "The repository's root is said to lie outside it, so a path naming the root is refused as one outside the repository; the property fails."
		}
	]
})

export const aRemoteUrlCanonicalizesToOneIdentity = property.exhaust(remoteSpellings, {
	box: "every spelling of a repository's network remote URL: HTTPS with or without .git, trailing slash, uppercase host, credentials, default ports, SSH URL, SCP form, and a non-default port",
	needs: {},
	situations: REMOTE_SITUATIONS,
	check: (_resources, c) => (spelling) =>
		Effect.sync(() => {
			c.note(remoteSituationOf(spelling))
			assert.equal(canonicalRemoteOf(spelling), expectedCanonicalRemoteOf(spelling))
		}),
	oracle: {
		kind: "specification",
		name: "every network remote URL spelling of one repository canonicalizes to https://<host>/<path>.git while preserving non-default ports"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original:
				'\trepoPath === "" || Str.endsWith(".git")(repoPath) ? repoPath : `${repoPath}.git`\n',
			replacement: "\trepoPath\n",
			why: "A URL omitting `.git` gets a distinct cache identity from the `.git` form; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "\tconst scp = SCP_REMOTE.exec(trimmed)\n",
			replacement: "\tconst scp = null\n",
			why: "An SCP remote (`git@host:org/repo`) is left uncanonicalized and misses the HTTPS cache identity; the property fails."
		}
	]
})

export const aCloneSharesItsRepositoriesIdentity = property.exhaust(cloneShapes, {
	box: "every clone topology: direct HTTPS and SSH remotes, clones via local bare hub (absolute, file://, relative), symlinked checkout, two local hops, local-only bare hub (absolute and file://), mutual cycle, and standalone repo",
	needs: { directory: Scratch.dir },
	situations: CLONE_SITUATIONS,
	check:
		({ directory }, c) =>
		(shape) =>
			Effect.gen(function* () {
				c.note(cloneSituationOf(shape))
				const scratch = yield* directory
				const { repository, expected } = yield* cloneTopologyAt(scratch, shape)
				const identity = yield* identityOf(repository)
				assert.equal(identity, expected)
			}),
	oracle: {
		kind: "specification",
		name: "every clone of a repository resolves through local origin hops and URL spelling variants to the same canonical identity, terminating cleanly on cycles and falling back to the deepest common git dir"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "\t\t\tconst local = localRemoteOf(current, origin.value)\n",
			replacement: "\t\t\tconst local = Option.none<string>()\n",
			why: "A clone pointing at a local bare hub never follows the hub's origin, fragmenting the verdict cache by local path; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original:
				'\tif (Str.startsWith("file:///")(trimmed)) {\n\t\treturn Option.some(Str.slice(7)(trimmed))\n\t}\n',
			replacement: "",
			why: "A clone whose origin is a `file://` URL is treated as a network remote and never follows the local hub; the property fails."
		}
	]
})
