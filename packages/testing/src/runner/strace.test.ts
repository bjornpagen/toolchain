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
import { alike, cuts, LIVE_TRACE } from "#runner/strace.fixtures.ts"
import { carriedAnew, memoAnew, readKeyOf, straceActsOf, straceSoFarOf } from "#runner/strace.ts"

export const aTraceReadSoFarHoldsWhatItHoldsWhole = property.exhaust(cuts, {
	box: "every byte a trace of two threads' interrupted calls is cut at between two readings",
	needs: {},
	situations: [],
	check: () => (cut) =>
		Effect.sync(() => {
			const bytes = new TextEncoder().encode(LIVE_TRACE)
			const decoded = (from: number, to: number): string =>
				new TextDecoder().decode(bytes.subarray(from, to))
			const carried = carriedAnew()
			const memo = memoAnew(Number.POSITIVE_INFINITY, bytes.length)
			const first = straceSoFarOf(decoded(0, cut), carried, memo)
			const second = straceSoFarOf(decoded(first.taken, bytes.length), carried, memo)
			const whole = straceActsOf(LIVE_TRACE)
			const keys = (reads: ReadonlyArray<Parameters<typeof readKeyOf>[0]>) =>
				Arr.dedupe(Arr.map(reads, readKeyOf))
			unorderedEqual(keys([...first.acts.reads, ...second.acts.reads]), keys(whole.reads))
			assert.deepEqual(
				{
					taken: first.taken + second.taken,
					unfinished: Arr.filter([...carried.pending.values()], (one) => one.length > 0).length,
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
			original: "\tconst taken = straceBytesRead(bytes, bytes.length, carried, memo, (acts) => {\n",
			replacement:
				"\tconst taken = straceBytesRead(bytes, bytes.length, { pending: new Map() }, memo, (acts) => {\n",
			why: "A reading forgets the calls the last left unfinished, so a call interrupted before a drain and resumed after it is no read of either: a kept server's open of a file one thread began as another's interrupted it goes unkeyed; the property fails at every cut between the two."
		},
		{
			file: "packages/testing/src/runner/strace.ts",
			original: "\treturn at\n}\n",
			replacement: "\treturn length\n}\n",
			why: "A reading takes a line strace is still writing as read, so the part written after the drain is read on its own and the call it ends is lost; the property fails at every cut inside a line."
		}
	]
})

export const aCallAlikeButForWhatNoReadingReadsIsParsedOnce = property.exhaust(alike, {
	box: "pairs of lines from two processes alike but for a buffer's address, an answer's descriptor, a listed directory's descriptor number or an absolute path's directory, one pair begun and resumed",
	needs: {},
	situations: [],
	check: () => (pair) =>
		Effect.sync(() => {
			const [first, second] = pair
			const memo = memoAnew(Number.POSITIVE_INFINITY, first.length + second.length)
			const one = straceSoFarOf(first, carriedAnew(), memo)
			const other = straceSoFarOf(second, carriedAnew(), memo)
			const keys = (reads: ReadonlyArray<Parameters<typeof readKeyOf>[0]>) =>
				Arr.dedupe(Arr.map(reads, readKeyOf))
			let kept = 0
			for (const under of memo.calls.values()) {
				kept += under.length
			}
			assert.deepEqual(
				{ kept, one: keys(one.acts.reads), other: keys(other.acts.reads) },
				{ kept: 1, one: keys(straceActsOf(first).reads), other: keys(straceActsOf(second).reads) }
			)
		}),
	oracle: {
		kind: "specification",
		name: "the memo keeps one canonical line for the pair, and each line's acts are its whole reading's"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/strace.ts",
			original: "\t\tif (digit(byte)) {\n",
			replacement: "\t\tif (false) {\n",
			why: "An address or a descriptor's number is kept in a call's canonical line, so the memo parses again a call alike but for them, as every process's is (ASLR): every pair but the absolute path's directory fails."
		},
		{
			file: "packages/testing/src/runner/strace.ts",
			original: "\t\t\tif (close > one && close < to && unread(bytes, close + 1, to)) {\n",
			replacement: "\t\t\tif (false) {\n",
			why: "A descriptor's path no reading reads (an answer's, an absolute path's directory) is kept in the canonical line, so a module walk from another directory parses every call again; the statx and openat pairs fail."
		}
	]
})
