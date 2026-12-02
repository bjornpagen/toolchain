/**
 * A live child's trace read so far (runner/strace.ts straceSoFarOf), as the guard reads a traced child that outlives its
 * unit at each drain (runner/observe.ts guardDrain): read in two, cut at any byte (inside a line, between a call's
 * `<unfinished ...>` and its `<... resumed>`, at either end), its two readings take the whole trace, the second going
 * on where the first stopped with the first's unfinished calls carried in, leave no call unfinished, and hold together
 * the reads and makings the trace holds read whole (straceActsOf, as an ended child's is read). Oracle:
 * second-implementation, the whole trace read at once.
 */
import { Array as Arr, Effect } from "effect"
import { assert, unorderedEqual } from "#assert.ts"
import { property } from "#property.ts"
import { cuts, LIVE_TRACE } from "#runner/strace.fixtures.ts"
import { readKeyOf, straceActsOf, straceSoFarOf } from "#runner/strace.ts"

export const aTraceReadSoFarHoldsWhatItHoldsWhole = property.exhaust(cuts, {
	box: "every byte a trace of two threads' interrupted calls is cut at between two readings",
	needs: {},
	situations: [],
	check: () => (cut) =>
		Effect.sync(() => {
			const bytes = new TextEncoder().encode(LIVE_TRACE)
			const decoded = (from: number, to: number): string =>
				new TextDecoder().decode(bytes.subarray(from, to))
			const first = straceSoFarOf(decoded(0, cut), new Map())
			const second = straceSoFarOf(decoded(first.taken, bytes.length), first.unfinished)
			const whole = straceActsOf(LIVE_TRACE)
			const keys = (reads: ReadonlyArray<Parameters<typeof readKeyOf>[0]>) =>
				Arr.dedupe(Arr.map(reads, readKeyOf))
			unorderedEqual(keys([...first.acts.reads, ...second.acts.reads]), keys(whole.reads))
			assert.deepEqual(
				{
					taken: first.taken + second.taken,
					unfinished: second.unfinished.size,
					made: [...first.acts.made, ...second.acts.made]
				},
				{ taken: bytes.length, unfinished: 0, made: [...whole.made] }
			)
		}),
	oracle: {
		kind: "second-implementation",
		name: "the whole trace read at once (straceActsOf), as an ended child's is"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/strace.ts",
			original: "\tconst read = callsOf(ended, unfinished)\n",
			replacement: "\tconst read = callsOf(ended, new Map())\n",
			why: "A reading forgets the calls the last left unfinished, so a call interrupted before a drain and resumed after it is no read of either: a kept server's open of a file one thread began as another's interrupted it goes unkeyed; the property fails at every cut between the two."
		},
		{
			file: "packages/testing/src/runner/strace.ts",
			original: "\tconst ended = Arr.dropRight(lines, 1)\n",
			replacement: "\tconst ended = lines\n",
			why: "A reading takes a line strace is still writing as ended, so the part written after the drain is read on its own and the call it ends is lost; the property fails at every cut inside a line."
		}
	]
})
