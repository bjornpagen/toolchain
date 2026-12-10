/**
 * A pass a run keeps stands exactly while every read of its trace stands as its call saw it (runner/traces.ts
 * tracesWritten, traces.ts stands), with no clock: a file another checkout's install links to while the run runs, or
 * whose mode changes, its status-change time alone moved, is kept and stands; a pass not kept names its trace's first
 * read that no longer stands (a file edited or deleted, a path made while the run ran), and a pass whose trace stops
 * short of it is kept; a kept pass no longer stands once a file it read is edited; the PostgreSQL's read, whose path is
 * empty, stands while the installation and the cluster's configuration are as they were when the run began
 * (grounds.ts postgresSeen), and is named as the PostgreSQL once either changed while it ran. Each case writes a layout
 * in its scratch directory, makes its worker's reads, changes the layout while the run runs and after its keep, then
 * looks each kept pass up. Oracle: the specification, stated per case (traces.fixtures.ts KEPT).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { digests } from "#runner/cache.fixtures.ts"
import { keptCaseOf, keptCases } from "#runner/traces.fixtures.ts"

export const aPassStandsWhileWhatItsReadsSawStands = property.exhaust(keptCases, {
	box: "a run's passes over one worker's reads of a repository's files, an absent path and the PostgreSQL, each pass taking a prefix of them, the layout changed while the run ran (a file linked from elsewhere, its mode changed, edited or deleted, the absent path made, the installation's library or the cluster's configuration edited) and after its keep",
	needs: { directory: Scratch.dir, digest: digests },
	situations: [],
	check:
		({ directory, digest }) =>
		(gate) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const sha256 = yield* digest
				const fates = yield* keptCaseOf(scratch, sha256, gate)
				assert.deepEqual(fates, [...gate.fates])
			}),
	oracle: {
		kind: "specification",
		name: "a pass is kept and stands exactly while its reads stand as their calls saw them, whatever their status-change times; a pass not kept names its first read that no longer stands, the PostgreSQL by name"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/traces.ts",
			original: "changes.set(made, { at, named: namedOf(read) })",
			replacement: "changes.set(made, { at, named: read.path })",
			why: "A pass not kept names its changed read by the read's path, which the PostgreSQL's read leaves empty, so the runner says its pass is not kept since `, which its trace reads,` changed; the PostgreSQL cases fail."
		},
		{
			file: "packages/testing/src/runner/traces.ts",
			original: "if (!changes.has(made) && !standsAtKeep(",
			replacement: "if (!standsAtKeep(",
			why: "A worker's last read that no longer stands is the one named, not its first; the case of a path made and a file deleted while the run ran fails."
		},
		{
			file: "packages/testing/src/runner/traces.ts",
			original: "Option.filter((change) => change.at < trace.upTo)",
			replacement: "Option.filter((change) => change.at <= trace.upTo)",
			why: "A pass whose trace stops just short of its worker's changed read is not kept, as though it took it; the cases of a pass over the reads before the edited file or the made path fail."
		},
		{
			file: "packages/testing/src/runner/traces.ts",
			original: '? standing.kind === "present" && standing.seen === postgres',
			replacement: '? standing.kind === "present"',
			why: "The PostgreSQL's read stands whatever happened to the installation and the cluster's configuration while the run ran, so a pass is kept with the digest of what its clusters never served; the cases of the library and the settings edited while it ran fail."
		},
		{
			file: "packages/testing/src/runner/grounds.ts",
			original: "\t\t...Arr.getSomes(configured)\n",
			replacement: "",
			why: "The PostgreSQL's digest and what stands of it hold its installation alone, so a pass whose cluster's configuration was edited stands; the settings cases fail."
		}
	]
})
