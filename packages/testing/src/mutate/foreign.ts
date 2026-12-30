import { Array as Arr, type Context, Effect, Option, Stream, String as Str } from "effect"
import { ChildProcess, type ChildProcessSpawner } from "effect/process"
import { cacheEnvironmentOf, type MutantPool } from "#mutate/pool.ts"
import type { Subject } from "#mutate/schedule.ts"
import { Property, PropertyId } from "#property.ts"
import { workerEnvironmentOf } from "#runner/environment.ts"
import { runnerLimits } from "#runner/limits.ts"
import {
	type Batch,
	type CaseResult,
	type Finding,
	lostOtherwise,
	type Verdict
} from "#runner/protocol.ts"
import { testWorkers } from "#workers.ts"

/**
 * A foreign test command (Bjorn's ruling through grizzle main, 2026-11-19: judge a test where it is, never convert it
 * before its verdict): a test module another runner runs, a Vitest file among them, judged by the census as a witness
 * of its own. Its witness is the command run whole with the module's path appended, in the package's directory of a
 * fresh image, a worker tree for a mutant (so the other runner reads the mutant from disk, as it reads every file) and
 * the checkout for its coverage pass (NODE_V8_COVERAGE, which every process the command starts inherits): green when the
 * command exits 0, red by its check otherwise, and lost when the command cannot run. It states no kill and no kept
 * case, so only an operator mutant shows it caught a bug, and a module red with no mutant is unjudged, as any property
 * is.
 */

/** A foreign test command: its argument vector, run from `directory` (a path from the checkout's root). */
type Foreign = Readonly<{ argv: Arr.NonEmptyReadonlyArray<string>; directory: string }>

/** A run whole that passed, as a worker answers a case. */
export const passedWhole: CaseResult = {
	drew: { kind: "complete", decisions: 0 },
	notes: [],
	measures: [],
	trace: [],
	outcome: { kind: "passed", kept: { kind: "nothing" }, shown: { kind: "unshown" } },
	millis: 0,
	cpu: 0
}

/**
 * A run whole whose check said red, with what it printed (`report`), as a worker answers a failed case: one that drew
 * nothing, its tape empty.
 */
export const failedWhole = (report: string): CaseResult => ({
	...passedWhole,
	outcome: {
		kind: "failed",
		failure: report,
		tape: {
			length: 0,
			values: new Float64Array(0),
			lo: new Float64Array(0),
			hi: new Float64Array(0),
			spanStart: new Int32Array(0),
			spanEnd: new Int32Array(0),
			spanDepth: new Int32Array(0),
			spanLabel: [],
			status: "complete"
		},
		printed: { kind: "undrawn", why: "a check run whole draws nothing" }
	}
})

/** A run whole that could not run, with why (`report`), as a worker answers a case lost with its process. */
export const lostWhole = (report: string): CaseResult => ({
	...passedWhole,
	outcome: { kind: "lost", by: lostOtherwise, report }
})

/**
 * What runs whole found (a foreign module's command, foreignPool's answers): none when each passed; else the first that
 * did not, red by its check when it failed (`rejected`, with what it printed), and lost otherwise, a run that could not
 * run or an answer no run whole gives, its pool's (protocol.ts LostBy other).
 */
export const wholeFindingOf = (
	where: string,
	results: ReadonlyArray<CaseResult>
): Option.Option<Finding> =>
	Option.map(
		Arr.findFirst(results, (result) => result.outcome.kind !== "passed"),
		({ outcome }): Finding =>
			outcome.kind === "failed"
				? { kind: "rejected", where, report: outcome.failure }
				: {
						kind: "lost",
						phase: "floor",
						where,
						by: lostOtherwise,
						report: outcome.kind === "lost" ? outcome.report : `its pool answered ${outcome.kind}`,
						witness: { kind: "unnamed", why: "a check run whole draws no case a token could name" }
					}
	)

/** One case of property `id`, as its search orders it: the module's one run. */
const oneRun = (id: string): Batch => [
	{
		property: id,
		chooser: { kind: "simplest" },
		drawn: { kind: "unsteered" },
		keep: "nothing",
		sense: { kind: "notes" },
		deadline: runnerLimits.deadline,
		print: "failing"
	}
]

/**
 * A module of a foreign command as the census judges it: a subject whose search is the module's one run on the search's
 * evaluator (foreignPool's), red as that run found (wholeFindingOf), loaded from a worker tree.
 */
export const foreignSubject = (module: string): Subject => ({
	id: PropertyId(module),
	loading: "tree",
	property: new Property({
		kind: "explore",
		guide: { kind: "notes" },
		needs: {},
		situations: [],
		oracle: { kind: "unstated" },
		kept: [],
		kills: [],
		search: (run) =>
			Effect.map(
				run.evaluator.evaluate([oneRun(run.id)], () => true, 0),
				(results) =>
					Option.match(wholeFindingOf(run.id, Arr.flatten(results)), {
						onNone: (): Verdict => ({
							kind: "exhausted",
							cases: 1,
							box: "the module's run",
							measures: []
						}),
						onSome: (finding): Verdict => ({ kind: "failed", finding })
					})
			),
		keep: () => ({ kind: "unfound", why: "a foreign module keeps nothing" }),
		exhaustible: () => Option.none(),
		replay: () =>
			Effect.succeed({ kind: "exhausted", cases: 1, box: "the module's run", measures: [] }),
		ready: Effect.succeed({
			cases: () => Effect.succeed([]),
			series: () =>
				Effect.succeed({
					ran: 0,
					passed: 0,
					notes: [],
					measures: [],
					millis: 0,
					cpu: 0,
					first: 0,
					stopped: { kind: "none" }
				} as const),
			count: () => Effect.succeed({ kind: "uncountable" } as const),
			list: () => Effect.succeed({ kind: "listed", cases: [] } as const)
		})
	})
})

/**
 * The pool a foreign command's modules are judged on, the machine's width: a lease's evaluator runs each case's module
 * as the command with the module's path appended, in the command's directory of the lease's image, with the image's
 * environment (its coverage directory) and its toolchain-test cache, where it has its own (pool.ts Cache), named for
 * the cache home this process's environment gives the command: passed when
 * it exits 0, failed otherwise, with the tail of what it printed, and
 * lost when it cannot run.
 */
export const foreignPool = (
	foreign: Foreign,
	services: Context.Context<ChildProcessSpawner.ChildProcessSpawner>
): MutantPool<never> => ({
	width: testWorkers,
	lease: (image) =>
		Effect.succeed({
			series: () => Effect.succeed([]),
			count: () => Effect.succeed({ kind: "uncountable" } as const),
			list: () => Effect.succeed({ kind: "listed", cases: [] } as const),
			evaluate: (batches) =>
				Effect.forEach(batches, (batch) =>
					Effect.forEach(batch, (order) =>
						Effect.scoped(
							Effect.gen(function* () {
								const [command, ...rest] = foreign.argv
								const named = yield* cacheEnvironmentOf(image.cache, {
									...workerEnvironmentOf([], process.env),
									...image.env
								})
								const handle = yield* ChildProcess.make(command, [...rest, order.property], {
									cwd: `${image.root}/${foreign.directory}`,
									env: { ...image.env, ...named },
									extendEnv: true,
									stdin: "ignore"
								})
								const [printed, , code] = yield* Effect.all(
									[
										handle.stdout.pipe(Stream.decodeText, Stream.mkString),
										Stream.runDrain(handle.stderr),
										handle.exitCode
									],
									{ concurrency: "unbounded" }
								)
								return code === 0 ? passedWhole : failedWhole(Str.slice(-2000)(printed))
							})
						).pipe(
							Effect.provideContext(services),
							Effect.catch((cause) => Effect.succeed(lostWhole(String(cause))))
						)
					)
				),
			width: Effect.succeed(1),
			workers: 1,
			ended: () => Effect.void,
			sampling: Effect.succeed(true)
		})
})
