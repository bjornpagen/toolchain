/**
 * When a run began (runner/affected.ts runBegan), the mark it reads the file system's clock off: in a verdicts
 * directory it may write, the time is read and the mark is gone once it is, while the run's own scope stays open, so no
 * run leaves a mark behind, a killed one included; under a regular file, where no directory can be made, the cache
 * refuses (VerdictCacheUnusable), a failure the run's keying states, never a defect. Each case writes its directory in
 * a scratch directory of its own (began.fixtures.ts). Oracle: the specification, stated per place.
 */
import { Effect } from "effect"
import { assert, failureOf } from "#assert.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { runBegan } from "#runner/affected.ts"
import { marksIn, places, verdictsDirectoryAt } from "#runner/began.fixtures.ts"

export const aRunsBeginningLeavesNoMark = property.exhaust(places, {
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
						const began = yield* runBegan(verdicts)
						assert.ok(began > 0, `the run began at ${String(began)}, no time of the file system's`)
						const marks = yield* marksIn(verdicts)
						assert.deepEqual(marks, [])
						return
					}
					const refused = yield* failureOf(runBegan(verdicts))
					assert.deepEqual([refused._tag, refused.path], ["VerdictCacheUnusable", verdicts])
				})
			),
	oracle: {
		kind: "specification",
		name: "a run's beginning is read off a mark gone once it is read, and a directory no mark can be made in is the cache's refusal"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "export const runBegan = (verdicts: string) =>\n\tEffect.scoped(\n",
			replacement: "export const runBegan = (verdicts: string) =>\n\tEffect.suspend(() =>\n",
			why: "The mark lives as long as the scope of whoever asks when the run began (the run's, cli.ts runnerRun), so a killed run leaves it in the cache's directory; the property fails."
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
