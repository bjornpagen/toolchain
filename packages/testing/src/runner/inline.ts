import { Array as Arr, Context, Effect, Option, Semaphore, type Scope } from "effect"
import { CallCounter, processCalls } from "#calls.ts"
import { type NeedContext, type Property, runNeedsOf } from "#property.ts"
import {
	LateUses,
	NeedCache,
	needCacheOf,
	type Readied,
	doneOf,
	readiedOf,
	Stopped,
	stoppedOf,
	withLateUses
} from "#runner/case.ts"
import { type Limits, needStallMillis, runnerLimits } from "#runner/limits.ts"
import { moduleClosureAt } from "#runner/module-closure.ts"
import { Perception, perceptionOf } from "#runner/perceive.ts"
import {
	type CaseOrder,
	type CaseResult,
	countAnswerOf,
	listedOf,
	type Evaluator,
	type Printed,
	type Reach,
	resultsOf,
	type SeriesRan,
	seriesRanOf,
	unwritten,
	type Verdict,
	type Work
} from "#runner/protocol.ts"
import { openedRuns, runValuesOf } from "#runner/runs.ts"
import { uncut } from "#runner/series.ts"
import { type ModuleClosure, providedOf, RunValues, type WorkerIndex } from "#runner/services.ts"

/**
 * What a search run in this process needs from its caller: every need's context but the worker index, which is 0, the
 * module closures, which this process hashes for the package it runs in, and the run need values, which this process
 * opens itself.
 */
type InlineContext = Exclude<NeedContext, WorkerIndex | ModuleClosure | RunValues>

/**
 * The evaluator of one property in this process: each batch evaluated in turn, here, the property readied first as a
 * worker readies it: the run needs its needs read opened here once, as the runner's process opens them (runner/runs.ts),
 * given this process's directory, then its needs opened at once in the caller's scope and services, before any case and
 * outside every case's deadline, and a need that did not open giving every case that one outcome; every group of opens
 * judged under `stall` as its stall window (runner/limits.ts needStallMillis, or a meta-test's own). A meta-test of the library's own searches, and a search nested inside a case, run on it: a search finds
 * on it exactly what it finds on the pool. Evaluations take turns, in the order they were asked for (a search that sends
 * two streams at once has them run one after the other, as one process runs them), and every one, however it ends
 * (interrupted included), waits for the cleanups of the cases it stopped as hung (Stopped) before it returns, so none
 * outlives it. No fuzz budget bounds a search run here, so its sample is never cut (Evaluator `sampling`).
 */
export const inlineEvaluator = (
	property: Property,
	stall: number
): Effect.Effect<Evaluator, never, Scope.Scope | InlineContext> =>
	Effect.gen(function* () {
		const caller = yield* Effect.context<InlineContext | Scope.Scope>()
		const closures = yield* moduleClosureAt(process.cwd(), Option.none())
		const runs = yield* openedRuns(runNeedsOf([property.needs]), process.cwd(), stall).pipe(
			Effect.provideContext(caller),
			Effect.cached
		)
		const context = caller.pipe(
			Context.merge(providedOf({ index: 0, workers: 1 }, closures)),
			Context.add(RunValues, {
				encoded: (key) => Effect.flatMap(runs, (values) => runValuesOf(values).encoded(key))
			})
		)
		const perception = yield* perceptionOf
		const cache = yield* needCacheOf(Effect.succeed(context), stall)
		const lateUses = new Map<CaseOrder, Printed>()
		const stopped = stoppedOf()
		const turn = yield* Semaphore.make(1)
		let readied = Option.none<Readied>()
		const readiedHere: Effect.Effect<Readied, never, NeedCache> = Effect.suspend(() =>
			Option.match(readied, {
				onSome: Effect.succeed,
				onNone: () =>
					property.ready.pipe(
						readiedOf,
						Effect.map((made) => {
							readied = Option.some(made)
							return made
						})
					)
			})
		)
		const done = (work: Work) =>
			Effect.flatMap(readiedHere, (made) => doneOf(made, work, uncut)).pipe(
				Effect.provideService(NeedCache, cache),
				Effect.provideService(Perception, perception),
				Effect.provideService(CallCounter, processCalls),
				Effect.provideService(Stopped, stopped),
				Effect.provideService(LateUses, {
					report: (order, printed) => {
						lateUses.set(order, printed)
					}
				}),
				Effect.provideContext(context)
			)
		const evaluator: Evaluator = {
			evaluate: (batches, stop) =>
				Effect.gen(function* () {
					const results: Array<ReadonlyArray<CaseResult>> = []
					const judged = () =>
						withLateUses(
							results,
							(batchAt, at) =>
								Arr.get(batches, batchAt).pipe(
									Option.flatMap((batch) => Arr.get(batch, at)),
									Option.flatMap((order) => Option.fromUndefinedOr(lateUses.get(order)))
								),
							stop
						)
					for (const batch of batches) {
						const answered = yield* done({ kind: "cases", batch })
						yield* stopped.drained
						const evaluated = resultsOf(answered)
						results.push(evaluated)
						if (Arr.some(evaluated, stop)) {
							return judged()
						}
					}
					return judged()
				}).pipe(Effect.ensuring(stopped.drained), turn.withPermits(1)),
			series: (orders) =>
				Effect.gen(function* () {
					const ran: Array<SeriesRan> = []
					for (const series of orders) {
						const answered = yield* done({ kind: "series", series })
						yield* stopped.drained
						const summary = seriesRanOf(answered)
						ran.push(summary)
						if (summary.stopped.kind === "stopped") {
							return ran
						}
					}
					return ran
				}).pipe(Effect.ensuring(stopped.drained), turn.withPermits(1)),
			count: (order) =>
				Effect.map(done({ kind: "count", count: order }), countAnswerOf).pipe(turn.withPermits(1)),
			list: (series) =>
				Effect.map(done({ kind: "list", list: series }), listedOf).pipe(turn.withPermits(1)),
			width: Effect.succeed(1),
			workers: 1,
			ended: () => Effect.void,
			sampling: Effect.succeed(true)
		}
		return evaluator
	})

/**
 * How a search run in this process is identified and bounded: its identity, run seed, reach and limits, and the stall
 * window its needs' opens are judged under.
 */
export type InlineRun = Readonly<{
	id: string
	seed: number
	reach: Reach
	limits: Limits
	stall: number
}>

/** The runner's own limits and stall window for a search run inline, with this identity and run seed, every phase run. */
export const inlineRun = (id: string, seed: number): InlineRun => ({
	id,
	seed,
	reach: "full",
	limits: runnerLimits,
	stall: needStallMillis
})

/**
 * Runs one property's search in this process (inlineEvaluator) and gives its verdict: a meta-test states the property
 * it searches as a value, runs it here, and judges the verdict, a finding included, as data.
 */
export const searchInline = (
	property: Property,
	run: InlineRun
): Effect.Effect<Verdict, never, Scope.Scope | InlineContext> =>
	Effect.flatMap(inlineEvaluator(property, run.stall), (evaluator) =>
		property.search({
			id: run.id,
			seed: run.seed,
			reach: run.reach,
			limits: run.limits,
			evaluator,
			bestSoFar: unwritten
		})
	)

/** Replays one token of a property in this process, as `toolchain-test replay` does on the pool. */
export const replayInline = (
	property: Property,
	run: InlineRun,
	token: string
): Effect.Effect<Verdict, never, Scope.Scope | InlineContext> =>
	Effect.flatMap(inlineEvaluator(property, run.stall), (evaluator) =>
		property.replay(
			{
				id: run.id,
				seed: run.seed,
				reach: run.reach,
				limits: run.limits,
				evaluator,
				bestSoFar: unwritten
			},
			token
		)
	)
