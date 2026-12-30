import { Array as Arr, Effect, Option, Stream, String as Str } from "effect"
import { ChildProcess, type ChildProcessSpawner } from "effect/process"
import { failedWhole, lostWhole, passedWhole, wholeFindingOf } from "#mutate/foreign.ts"
import { type MutantPool, servedArgv } from "#mutate/pool.ts"
import { type Kept, type Kill, Property } from "#property.ts"
import type { Batch, CaseResult, Verdict } from "#runner/protocol.ts"
import { widthOf } from "#workers.ts"

/** One case of property `id`, as a search orders it. */
export const oneCase = (id: string, deadline: number): Batch => [
	{
		property: id,
		chooser: { kind: "simplest" },
		drawn: { kind: "unsteered" },
		keep: "nothing",
		sense: { kind: "notes" },
		deadline,
		print: "failing"
	}
]

/**
 * A property whose search is one case under its identity, run on the search's evaluator: red as that case found, run
 * whole (mutate/foreign.ts wholeFindingOf). A process pool (processPool) runs the case as a process of the property's
 * own check.
 */
export const checkProperty = (kills: ReadonlyArray<Kill>, kept: ReadonlyArray<Kept>): Property =>
	new Property({
		kind: "explore",
		guide: { kind: "notes" },
		needs: {},
		situations: [],
		oracle: { kind: "unstated" },
		kept,
		kills,
		search: (run) =>
			Effect.map(
				run.evaluator.evaluate([oneCase(run.id, run.limits.deadline)], () => true, 0),
				(results) =>
					Option.match(wholeFindingOf(run.id, Arr.flatten(results)), {
						onNone: (): Verdict => ({
							kind: "exhausted",
							cases: 1,
							box: "the check",
							measures: []
						}),
						onSome: (finding): Verdict => ({ kind: "failed", finding })
					})
			),
		keep: () => ({ kind: "unfound", why: "a fixture keeps nothing" }),
		exhaustible: () => Option.none(),
		replay: () => Effect.succeed({ kind: "exhausted", cases: 1, box: "the check", measures: [] }),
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

/**
 * A pool whose workers are processes started from their image, its flags, root and environment: a case of property
 * `<name>` runs `<name>.ts` in the image's root, run whole, and passes when it prints green, is lost with its worker
 * when it prints ended, as a case its pool ends for time is, and fails otherwise.
 */
export const processPool = Effect.map(
	Effect.context<ChildProcessSpawner.ChildProcessSpawner>(),
	(services): MutantPool<never> => ({
		width: widthOf(4),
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
									const handle = yield* ChildProcess.make(
										process.execPath,
										[...servedArgv(image.served), `${order.property}.ts`],
										{ cwd: image.root, env: image.env, extendEnv: true, stdin: "ignore" }
									)
									const [printed] = yield* Effect.all(
										[
											handle.stdout.pipe(Stream.decodeText, Stream.mkString),
											Stream.runDrain(handle.stderr),
											handle.exitCode
										],
										{ concurrency: "unbounded" }
									)
									return ANSWERS[Str.trim(printed)] ?? failedWhole(printed)
								})
							).pipe(Effect.orDie, Effect.provideContext(services))
						)
					),
				width: Effect.succeed(1),
				workers: 1,
				ended: () => Effect.void,
				sampling: Effect.succeed(true)
			})
	})
)

/** What a process pool's case answers by what its check printed, failed for anything else. */
const ANSWERS: Readonly<Record<string, CaseResult>> = {
	green: passedWhole,
	ended: lostWhole("its pool ended it")
}

/** Runs a shell command in `directory` to its end: the fixtures' git setup. */
export const shell = (directory: string, command: string) =>
	Effect.scoped(
		Effect.gen(function* () {
			const handle = yield* ChildProcess.make("sh", ["-c", command], {
				cwd: directory,
				extendEnv: true,
				stdin: "ignore"
			})
			const [, , code] = yield* Effect.all(
				[Stream.runDrain(handle.stdout), Stream.runDrain(handle.stderr), handle.exitCode],
				{ concurrency: "unbounded" }
			)
			return code
		})
	)
