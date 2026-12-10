/**
 * That a run may keep verdicts (runner/affected.ts verdictsWritable), known by a mark made in its verdicts directory:
 * in a directory it may write, the mark is gone once made, while the run's own scope stays open, so no run leaves a
 * mark behind, a killed one included; under a regular file, where no directory can be made, the cache refuses
 * (VerdictCacheUnusable), a failure the run's keying states, never a defect. Each case writes its directory in a
 * scratch directory of its own (writable.fixtures.ts). Oracle: the specification, stated per place.
 */
import { Effect } from "effect"
import { assert, failureOf } from "#assert.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { verdictsWritable } from "#runner/affected.ts"
import { marksIn, places, verdictsDirectoryAt } from "#runner/writable.fixtures.ts"

export const aRunsWritableCheckLeavesNoMark = property.exhaust(places, {
	box: "a verdicts directory a run may make and write, and a path under a regular file",
	needs: { directory: Scratch.dir },
	situations: [],
	check:
		({ directory }) =>
		(place) =>
			Effect.scoped(
				Effect.gen(function* () {
					const root = yield* directory
					const verdicts = yield* verdictsDirectoryAt(root, place)
					if (place === "writable") {
						yield* verdictsWritable(verdicts)
						const marks = yield* marksIn(verdicts)
						assert.deepEqual(marks, [])
						return
					}
					const refused = yield* failureOf(verdictsWritable(verdicts))
					assert.deepEqual([refused._tag, refused.path], ["VerdictCacheUnusable", verdicts])
				})
			),
	oracle: {
		kind: "specification",
		name: "a run knows its verdicts writable by a mark gone once made, and a directory no mark can be made in is the cache's refusal"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "export const verdictsWritable = (verdicts: string) =>\n\tEffect.scoped(\n",
			replacement:
				"export const verdictsWritable = (verdicts: string) =>\n\tEffect.suspend(() =>\n",
			why: "The mark lives as long as the scope of whoever asks whether the cache is writable (the run's, cli.ts runnerRun), so a killed run leaves it in the cache's directory; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original:
				"\t\t\tyield* Effect.mapError(fs.makeDirectory(verdicts, { recursive: true }), unusable(verdicts))\n",
			replacement: "\t\t\tyield* Effect.orDie(fs.makeDirectory(verdicts, { recursive: true }))\n",
			why: "A verdicts directory the run cannot make dies as a defect, no refusal the run's keying states; the property fails."
		}
	]
})
