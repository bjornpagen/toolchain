/**
 * What this process counts as observing its work (cpu.ts Observing): every slice of a fiber run observed (forkObserved),
 * however it is resumed, and none of what its end resumes. Oracles are stated per property.
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { observedGrowthOf, resumptions, SLICE_MILLIS } from "#cpu.fixtures.ts"
import { finite } from "#gen.ts"
import { property } from "#property.ts"

export const aFiberRunObservedIsObservingInEverySlice = property.exhaust(finite(resumptions), {
	box: "a fiber run observed, going on at once or resumed by a Deferred another fiber completes or by a callback's answer, spending 5 ms of CPU, its end resuming a joiner that spends 5 ms",
	needs: {},
	situations: [],
	check: () => (resumption) =>
		Effect.gen(function* () {
			const grown = yield* observedGrowthOf(resumption)
			assert.equal(
				grown >= SLICE_MILLIS && grown < 2 * SLICE_MILLIS
					? "its slice and none of its joiner's"
					: `${grown.toFixed(2)} ms observed`,
				"its slice and none of its joiner's"
			)
		}),
	oracle: {
		kind: "specification",
		name: "every slice of a fiber run observed is observing, however it is resumed, and the running its end resumes is not"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/cpu.ts",
			original: "\t\t\tfiber.runLoop = (next) => observedRead(() => run.call(fiber, next))\n",
			replacement: "\t\t\tfiber.runLoop = run\n",
			why: "A fiber run observed runs its slices unobserved, as a judge's did, so its slice is none of the ledger's; the property fails on every resumption."
		},
		{
			file: "packages/testing/src/cpu.ts",
			original: "\t\t\treturn Effect.andThen(Effect.yieldNow, effect)\n",
			replacement: "\t\t\treturn effect\n",
			why: "A fiber run observed runs on in the slice it was forked in, before its slices are observed, so one that goes on at once spends its slice unobserved; the property fails on it."
		},
		{
			file: "packages/testing/src/cpu.ts",
			original:
				"\t\t\tconst run = fiber.runLoop\n\t\t\tfiber.runLoop = (next) => observedRead(() => run.call(fiber, next))\n",
			replacement:
				'\t\t\tconst run = Reflect.get(fiber, "evaluate")\n\t\t\tReflect.set(fiber, "evaluate", (next: unknown) => observedRead(() => Reflect.apply(run, fiber, [next])))\n',
			why: "A fiber run observed observes each resumption whole, its end's among them, so the joiner its end resumes inline runs observed; the property fails on every resumption."
		}
	]
})
