/**
 * The verdict cache's reads of a repository through git (runner/affected.ts): the files it tracks, listed NUL-ended
 * (`-z`), are read with each path as git wrote it, over every set of a plain name and names beginning or ending with
 * white space. Oracles are stated per property.
 */
import { Effect } from "effect"
import { assertThat, setOf } from "#matcher.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	repositoryTracking,
	TRACKED_SITUATIONS,
	trackedNames,
	trackedSituationOf
} from "#runner/affected.fixtures.ts"
import { trackedIn } from "#runner/affected.ts"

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
