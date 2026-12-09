/**
 * A fuzz run's budget cuts its run's sample as it runs and loses nothing it ran (runner/fuzz.ts, runner/pool.ts Pool
 * `cut`): a series of the sample, the rotating stream's, stops before its next evaluation once the sample is cut, its
 * summary counting every case it ran and a failure among them its stop, while a floor stream and an exhaustion's
 * sketches run whole whatever the cut (runner/series.ts seriesRun); a search on a pool of one worker cut before the
 * search starts, its worker started after the cut or ready before it, runs no case of its rotating stream and readies
 * its property for none, its verdict's witnesses run whole (an exhaustion's cases, an exploration's floor stream); and a
 * fuzz run whose CPU budget is spent inside its first round ends that round with the cases it ran, fewer than the round
 * holds, and exits clean (fuzzOn, on one worker, over a planted package whose every case spends CPU). The pool's and
 * the fuzz run's workers run the checkout's modules (Checkout.dir), so a mutant of the worker reaches them. Oracle: the
 * specification, stated per property.
 */
import { Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { finite } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	burnsNamed,
	cutBefore,
	cutFoundExpected,
	cutRanExpected,
	cutRun,
	cutSearchFound,
	cutSeries,
	fuzzed
} from "#runner/fuzz.fixtures.ts"

export const aCutSeriesKeepsWhatItRan = property.exhaust(finite(cutSeries), {
	box: "a series of four cases, the rotating stream's, a floor stream's or an exhaustion's sketches, one or two to an evaluation, its sample cut after none to all four of them, a case planted to fail at none or one of them",
	needs: {},
	situations: [],
	check: () => (cut) =>
		Effect.map(cutRun(cut), (ran) => assert.deepEqual(ran, cutRanExpected(cut))),
	oracle: {
		kind: "specification",
		name: "a cut stops a series of its run's sample before its next evaluation and no other series, its summary through every case it ran, the first failing case among them its stop"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/series.ts",
			original: "\t\t\tif (!Arr.isReadonlyArrayNonEmpty(batch) || !going()) {\n",
			replacement: "\t\t\tif (!Arr.isReadonlyArrayNonEmpty(batch)) {\n",
			why: "A series runs on past its sample's cut: a rotating stream cut after fewer cases than it holds runs them all, the cases a spent budget leaves unstarted among them; this property fails."
		},
		{
			file: "packages/testing/src/runner/series.ts",
			original: "\t\t\tsampledSeries(series) ? sampling : uncut\n",
			replacement: "\t\t\tsampling\n",
			why: "Every series stops at its run's sample's cut, a floor stream's and an exhaustion's sketches too, so a verdict's witnesses end short of their cases; this property fails."
		},
		{
			file: "packages/testing/src/runner/protocol.ts",
			original: '\tseries.from.kind === "stream" && series.from.drawn.kind === "unsteered"\n',
			replacement: '\tseries.from.kind === "stream"\n',
			why: "A floor stream counts as its run's sample, so a cut stops it short of its witnesses; this property fails."
		}
	]
})

export const aSearchCutBeforeItStartsRunsNoSample = property.exhaust(finite(cutBefore), {
	box: "a search of a planted exhaustion, a planted exploration or its rotating stream alone on a pool of one worker cut before the search, its worker started after the cut or ready before it",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(cut) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const found = yield* cutSearchFound(root, cut)
				assert.deepEqual(found, cutFoundExpected(cut.search))
			}),
	oracle: {
		kind: "specification",
		name: "once a pool's run's sample is cut no case of a rotating stream starts and no worker readies a property for one, every worker told, those started after the cut too, while a verdict's witnesses run whole"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/worker.ts",
			original: "\t\t\tif (cut && sampledWork(unit.work)) {\n",
			replacement: "\t\t\tif (false) {\n",
			why: "A cut worker readies the property of a series of its run's sample, which then stops before its first case: the rotating stream alone's property is imported once where a cut readies it for none; this property fails."
		},
		{
			file: "packages/testing/src/runner/worker.ts",
			original: '\t\t\t\tcase "cut":\n\t\t\t\t\tcut = true\n\t\t\t\t\tbreak\n',
			replacement: "",
			why: "A worker never hears its run's sample cut and runs every series of it whole, so an exploration's rotating stream runs its opening round's cases; this property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				'\t\t\t\t\t\t\t\tif (!sampling) {\n\t\t\t\t\t\t\t\t\tsend(worker, { kind: "cut" })\n\t\t\t\t\t\t\t\t}\n',
			replacement: "",
			why: "A worker started after its run's sample was cut is never told, so it runs the rotating stream's series whole; this property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				'\t\t\t\t\tif (worker.ready) {\n\t\t\t\t\t\tsend(worker, { kind: "cut" })\n\t\t\t\t\t}\n',
			replacement: "",
			why: "A worker ready as its run's sample is cut is never told, so it runs the rotating stream's series whole; this property fails."
		},
		{
			file: "packages/testing/src/runner/search.ts",
			original:
				'\t\t\t\t\t\t\treturn (yield* run.evaluator.sampling)\n\t\t\t\t\t\t\t\t? Option.none()\n\t\t\t\t\t\t\t\t: Option.some<RotatingEnd>({ kind: "cut" })\n',
			replacement: "\t\t\t\t\t\t\treturn Option.none()\n",
			why: "A rotating stream reads no cut: each round's series comes back unstarted, the stream's bound never meets its target and its rounds go on until the case's deadline; this property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\tsampling: Effect.sync(() => sampling)\n",
			replacement: "\t\t\tsampling: Effect.succeed(true)\n",
			why: "A pool's evaluator says its run still samples after the cut, so a rotating stream whose series come back unstarted goes on round after round until the case's deadline; this property fails."
		}
	]
})

export const aFuzzEndsAtItsBudget = property.exhaust(finite(burnsNamed), {
	box: "a fuzz run of a planted package whose every case spends 50 ms of CPU, on one worker under a budget of 2 s of CPU, its property named by its module's path or by its identity",
	needs: { checkout: Checkout.dir, directory: Scratch.dir },
	situations: [],
	check:
		({ checkout, directory }) =>
		(named) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const root = yield* checkout
				const ran = yield* fuzzed(scratch, root, "2s", named)
				assert.deepEqual(ran, Option.some({ code: 0, rounds: 1, short: true }))
			}),
	oracle: {
		kind: "specification",
		name: "a fuzz run's CPU budget, spent inside a round, cuts that round's sample: the round ends with the cases it ran, fewer than it holds, the last round, its run clean"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/fuzz.ts",
			original:
				'\t\t\tif (budget.kind === "cpu") {\n\t\t\t\tyield* Effect.forkScoped(\n\t\t\t\t\tEffect.andThen(\n\t\t\t\t\t\tcpuSpent(cpuSince, Duration.toMillis(budget.duration), allowanceOf(cpuFactsAt(""))),\n\t\t\t\t\t\tpool.cut\n\t\t\t\t\t)\n\t\t\t\t)\n\t\t\t}\n',
			replacement: "",
			why: "A fuzz run reads its CPU budget only between rounds, as before the cut: its first round runs every case of its opening round, past the budget; this property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original: "\t\tspent >= budget\n",
			replacement: "\t\tfalse\n",
			why: "A spent budget never ends its reading, so no cut comes and the round runs every case of its opening round; this property fails."
		},
		{
			file: "packages/testing/src/runner/worker.ts",
			original: "\t\t\t\t() => !cut,\n",
			replacement: "\t\t\t\tuncut,\n",
			why: "A series of the sample that is running when its cut comes runs on to its end, so the round runs every case of its opening round; this property fails."
		}
	]
})
