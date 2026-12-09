/**
 * A pass a run does not keep names what changed (runner/traces.ts tracesWritten): of the reads its trace takes, the
 * first its worker made that no longer stands since the run began, a file read by its path and the PostgreSQL's read,
 * whose path is empty, as the PostgreSQL and whichever file of its installation or its cluster's configuration changed
 * last (grounds.ts postgresStanding); and a pass whose trace stops short of the changed read, or whose every read
 * stands, is kept. Each case writes a layout in its scratch directory, ages it, marks the run's start, edits its files,
 * and weighs its passes over one worker's reads. Oracle: the specification, stated per read (traces.fixtures.ts
 * expectedOf).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { digests } from "#runner/cache.fixtures.ts"
import { expectedOf, notKept, notKeptOf } from "#runner/traces.fixtures.ts"

export const aPassNotKeptNamesTheReadThatChanged = property.exhaust(notKept, {
	box: "a run's passes over one worker's reads of a repository's files, an absent path and the PostgreSQL, each pass taking a prefix of them, files of the repository, the installation and the cluster's configuration edited once the run began",
	needs: { directory: Scratch.dir, digest: digests },
	situations: [],
	check:
		({ directory, digest }) =>
		(gate) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const sha256 = yield* digest
				const { at, named } = yield* notKeptOf(scratch, sha256, gate)
				assert.deepEqual(named, expectedOf(at, gate))
			}),
	oracle: {
		kind: "specification",
		name: "a pass not kept names its trace's first read that changed since the run began, a file by its path, the PostgreSQL by the file of it that changed last; a pass whose reads all stand is kept"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/traces.ts",
			original: "changes.set(made, { at, named: weighed.named })",
			replacement: "changes.set(made, { at, named: read.path })",
			why: "A pass not kept names its changed read by the read's path, which the PostgreSQL's read leaves empty, so the runner says its pass is not kept since `, which its trace reads,` changed; the PostgreSQL cases fail."
		},
		{
			file: "packages/testing/src/runner/traces.ts",
			original: "(standing) => ({ standing, named: path })",
			replacement: "(standing) => ({ standing, named: repository })",
			why: "A file read that changed is named by the repository it lies in, not its path, so the runner never says which file changed; the file cases fail."
		},
		{
			file: "packages/testing/src/runner/traces.ts",
			original: "if (!changes.has(made) && !standsSince(",
			replacement: "if (!standsSince(",
			why: "A worker's last read that changed is the one named, not its first, so a pass whose trace stops between them is named by a read it never took; the case of two changed reads fails."
		},
		{
			file: "packages/testing/src/runner/traces.ts",
			original: "Option.filter((change) => change.at < trace.upTo)",
			replacement: "Option.filter((change) => change.at <= trace.upTo)",
			why: "A pass whose trace stops just short of its worker's changed read is not kept, as though it took it; the case of a pass over the absent path alone, its worker's next read changed, fails."
		},
		{
			file: "packages/testing/src/runner/grounds.ts",
			original: "Option.map(([, standing]) => standing.changed)",
			replacement: "Option.map(() => installation.changed)",
			why: "The PostgreSQL changes only with its installation, so a pass whose cluster's configuration was edited while it ran is kept; the settings case fails."
		},
		{
			file: "packages/testing/src/runner/grounds.ts",
			original: "return { file, hash, changed: changeAt(path, info) }",
			replacement: "return { file, hash, changed: changeAt(directory, info) }",
			why: "A tree's change is named by the tree's directory, not the file that changed, so an edited library of the installation reads as the installation; the library case fails."
		}
	]
})
