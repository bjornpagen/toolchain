/**
 * What this process counts as observing its work (cpu.ts Ledger, observingCpu): every slice of a fiber run observed
 * (forkObserved), however it is resumed, and none of what its end resumes, each slice charged to its own fiber's ledger
 * (cpu.ts forkCharged), however it is resumed. Oracles are stated per property.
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
			original: "\tforkCharged(observingOf(), effect)\n",
			replacement: "\tEffect.forkDetach(effect, { startImmediately: true })\n",
			why: "A fiber run observed is charged to no ledger, so its slices run unobserved, as a judge's did; the property fails on every resumption."
		},
		{
			file: "packages/testing/src/cpu.ts",
			original: "\tif (ledger === outer) {\n\t\treturn run()\n\t}\n",
			replacement: "\tif (ledger !== undefined) {\n\t\treturn run()\n\t}\n",
			why: "A charged stretch never passes the charge to its ledger, so a fiber run observed charges the observing ledger nothing; the property fails on every resumption."
		}
	]
})
