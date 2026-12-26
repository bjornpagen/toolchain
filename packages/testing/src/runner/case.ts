import type { NodeServices } from "@effect/platform-node/NodeServices"
import {
	Array as Arr,
	Cause,
	Context,
	Deferred,
	Duration,
	Effect,
	Exit,
	Fiber,
	Formatter,
	Option,
	Record as Rec,
	Result,
	Schema,
	Scope,
	Struct
} from "effect"
import type { CallCounter } from "#calls.ts"
import { cpuOf, threadCpuNow } from "#cpu.ts"
import { countWithin } from "#enumerate.ts"
import { failureText } from "#failure.ts"
import { keyOf, type Pending, pendingAt, type Reached } from "#features.ts"
import type { Gen } from "#gen.ts"
import {
	abandon,
	awaitWithinGrace,
	guardedSince,
	begunNow,
	spansOpenOver,
	type StoodIn,
	stopwatch,
	watchedCase,
	withinText
} from "#live.ts"
import type { CheckContext, Need, NeedContext, Needs, NeedValue, Resources } from "#property.ts"
import { fnv1a32 } from "#random.ts"
import { type Drawn, replayTokenOf } from "#replay.ts"
import { openingOf } from "#runner/collected.ts"
import type { RunnerServicesFailed } from "#runner/config.ts"
import {
	budgetOf,
	type Judged,
	judgedGroup,
	judgedLoad,
	loadBoundOf,
	type Member
} from "#runner/opening.ts"
import { Perception } from "#runner/perceive.ts"
import {
	type CaseOrder,
	type CaseOutcome,
	type CaseResult,
	judgedLate,
	chooserOf,
	type CountAnswer,
	type CountOrder,
	type Listed,
	type Done,
	doneWith,
	type Drew,
	type Printed,
	type SeriesOrder,
	type SeriesRan,
	type Trace,
	unopenedResult,
	type Work
} from "#runner/protocol.ts"
import { listOf, seriesRun } from "#runner/series.ts"
import { NeedFailed } from "#runner/services.ts"
import {
	deadlineBound,
	type Overrun,
	overrunText,
	waitedOnNow,
	waitedOnText
} from "#runner/work.ts"
import { type Observed, type Recording, recording, simplestChooser } from "#source.ts"

/**
 * What a property sees of the case it runs: it notes the situations it reached, and records on the tape what the
 * system under test decided (and learns whether a replay decided the same). It draws nothing: a property's space is its
 * whole case, so what an exhaustion enumerates and what the load counts (property.ts exhaustibleOf) are its cases. A
 * case never gives itself up: a precondition is a property of the space, which constructs only cases that meet it. A
 * note, an observation or a measure made after the case ended is a misuse, reported as one. `measure` adds an amount
 * to a named count of its property (schedules explored), summed over every case its search ran and printed on its
 * report line.
 */
export type Case<F extends string> = Readonly<{
	note: (feature: F) => void
	noteAll: (features: Iterable<F>) => void
	pair: (first: F, second: F) => void
	observe: (decided: string) => Observed
	measure: (name: string, amount: number) => void
}>

/**
 * The case a harness of the library's own runs (interleave.ts's schedules, commands.ts's reactive steps): a Case that
 * also draws more from the case's own tape, as the run goes, so a schedule or a step replays and shrinks with its case.
 * No property's check is handed one: its check takes a Case. A draw made after the case ended is a misuse.
 */
type DrawingCase<F extends string> = Case<F> & Readonly<{ draw: <A>(generator: Gen<A>) => A }>

/** A need's resource as one case takes it, in the case's scope. */
type Taker<A> = Effect.Effect<A, NeedFailed, Scope.Scope>

/**
 * A need's entry in a process's cache, one a key: the slot every ask of the need awaits, which its open fills once, and
 * the scope that holds the open, its fiber and the scope its resources are in, from the moment it is owed until a
 * release closes it. Closing it ends the open wherever it is (building the process's services, opening, or done), and
 * releases what it acquired, before the close returns.
 */
type NeedEntry<A> = Readonly<{
	slot: Deferred.Deferred<Taker<A>, NeedFailed>
	held: Scope.Closeable
}>

/** The entry a need of key `key` is kept under in a process's cache: one per key, so needs of one key share it. */
const entryOf = <A>(key: string) =>
	Context.Service<NeedEntry<A>>(`@bjornpagen/testing/runner/case/need/${key}`)

/**
 * The needs an evaluating process has opened. `opened` opens those of `needs` the process has not opened (needs of one
 * key share one), all at once, as one group judged under their budgets summed and the stall window (runner/opening.ts
 * judgedGroup: the process's CPU, or its CPU's stall over a whole window of wall time outside declared waits, so a wait
 * on another process's work is no part of it), each in a scope of its own under the process's and with the process's
 * services, on a fiber of its own, and awaits every one of `needs`; `taker` gives one need's taker, opening it alone
 * (under its own budget) when the process has not; `budget` is what `opened` would judge `needs`' group by now, the
 * budgets of those not yet opened, summed, and, while the process's services have not built, a load's bound, which
 * their build is judged by first (needCacheOf): what a worker tells its pool its opening may spend. Every later ask gets
 * what the first open gave: the need's taker, or the NeedFailed it failed with (its group past its bound among them, and
 * an open that died, its defect's text the failure's message, so a defect opening a need refuses its property on that
 * process, every case unopened, never ending the process with nothing said), which no later ask retries; an open that
 * fails releases what it acquired then. What a need keeps warm stays warm across cases and properties until `release`
 * closes its entry's hold (NeedEntry), which stops its open wherever it is and releases what it holds (clones,
 * sessions, lease permits) before the release returns, and forgets it, so a later ask opens it again.
 */
export class NeedCache extends Context.Service<
	NeedCache,
	Readonly<{
		opened: (needs: ReadonlyArray<Need<unknown>>) => Effect.Effect<void, NeedFailed>
		taker: <A>(need: Need<A>) => Effect.Effect<Taker<A>, NeedFailed>
		budget: (needs: ReadonlyArray<Need<unknown>>) => number
		release: (keys: ReadonlyArray<string>) => Effect.Effect<void>
	}>
>()("@bjornpagen/testing/runner/case/NeedCache") {}

/**
 * A need this process owes an open: its key and budget, and its open begun, under its group's judge, on a fiber its
 * entry holds.
 */
type Owed = Member &
	Readonly<{ begun: (judging: Effect.Effect<Judged>) => Effect.Effect<Fiber.Fiber<boolean>> }>

/** The key a worker's services' build is judged under (runner/opening.ts judgedLoad), which its failure names. */
const SERVICES_KEY = "its worker's services"

/**
 * The need cache of a process whose needs open in the context `services` gives: its scope, the platform, its worker
 * index, its run's run need values and the repository's services, which the process builds the first time a need opens,
 * so a process whose cases take no need never builds them. Their build is a load, the repository's config's, which no
 * need's owner states: it is judged once, as a load (runner/opening.ts judgedLoad, loadBoundOf `stall`), and every
 * group of needs is judged only once the services it opens in are built, so the first need a worker opens is held to
 * its own budget and never to the build: at grizzle b24548b2 each of 6 runs on fresh caches of openapi.test.ts's
 * property whose one need is callCounting (1 ms) failed on its fresh worker, its group's judge counting 3.5 to 5.5 ms
 * of CPU, the build among it (lane S-RUNNER, 2026-12-09, after lane G-SCOPE's replays at 2ca87f79).
 * Services that fail to build, or build past a load's bound, fail every need that opens, its failure naming them (`its
 * worker's services did not build: ...`); a build every open waiting on it gave up on is stopped, and the next open
 * builds them again. Each group of needs it opens is judged under `stall` as its stall window (runner/limits.ts
 * needStallMillis, or a test's own).
 */
export const needCacheOf = (
	services: Effect.Effect<Context.Context<NeedContext>, RunnerServicesFailed>,
	stall: number
): Effect.Effect<Context.Service.Shape<typeof NeedCache>> =>
	Effect.gen(function* () {
		let entries: Context.Context<never> = Context.empty()
		/** Whether the services' build has ended, built or failed: until then an owed group's budget holds a load's. */
		let settled = false
		const built = yield* judgedLoad(
			SERVICES_KEY,
			Effect.mapError(services, (failed) =>
				NeedFailed.make({ need: SERVICES_KEY, message: failed.message })
			),
			stall
		).pipe(
			Effect.onExit((exit) =>
				Effect.sync(() => {
					settled ||= Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)
				})
			),
			Effect.cached
		)
		/**
		 * A need's open, judged as a member of its group once the services it opens in are built, in a scope of its own
		 * under the process's: its entry's hold closes it, and it closes at once when the open fails or is stopped, or when
		 * its judge fails it as it ends (its group's CPU read then, runner/opening.ts judgedGroup), so what a failed open
		 * acquired waits for no release. The judge holds the open alone (Judged within), so the scope's making and its
		 * slot's filling are the runner's, none of the group's work, and a judge's failure as the open ends is the open's
		 * own, closing its scope where the open's own failure does. What the open does past every key is the need's
		 * (runner/collected.ts openingOf), every property's that holds it here, whichever readying opened it.
		 */
		const openOf = <A>(
			need: Need<A>,
			entry: NeedEntry<A>,
			judging: Effect.Effect<Judged>
		): Effect.Effect<Taker<A>, NeedFailed> =>
			built.pipe(
				Effect.mapError((failed) =>
					NeedFailed.make({
						need: need.key,
						message: `its worker's services did not build: ${failed.message}`
					})
				),
				Effect.flatMap((context) =>
					Effect.flatMap(judging, (judged) =>
						Effect.uninterruptibleMask((restore) =>
							context.pipe(
								Context.get(Scope.Scope),
								Scope.fork,
								Effect.flatMap((scope) =>
									Scope.addFinalizer(entry.held, Scope.close(scope, Exit.void)).pipe(
										Effect.andThen(
											Effect.onError(
												restore(
													judged.within(
														need.key,
														need.open.pipe(
															Effect.provideContext(Context.add(context, Scope.Scope, scope)),
															openingOf(need.key)
														)
													)
												),
												(cause) => Scope.close(scope, Exit.failCause(cause))
											)
										)
									)
								)
							)
						)
					)
				),
				Effect.catchCauseIf(
					(cause) => !Cause.hasInterruptsOnly(cause),
					(cause) =>
						cause.pipe(
							Cause.findErrorOption,
							Option.getOrElse(() =>
								NeedFailed.make({ need: need.key, message: failureText(cause) })
							),
							Effect.fail
						)
				)
			)
		/** The entry `need` is kept in here, and the open it is owed when this ask makes the entry. */
		const askOf = <A>(
			need: Need<A>
		): Readonly<{ entry: NeedEntry<A>; owed: Option.Option<Owed> }> =>
			entries.pipe(
				Context.getOption(entryOf<A>(need.key)),
				Option.match({
					onSome: (entry) => ({ entry, owed: Option.none() }),
					onNone: () => {
						const entry: NeedEntry<A> = { slot: Deferred.makeUnsafe(), held: Scope.makeUnsafe() }
						entries = Context.add(entries, entryOf<A>(need.key), entry)
						const owed: Owed = {
							key: need.key,
							budget: need.budget,
							begun: (judging) =>
								openOf(need, entry, judging).pipe(
									Deferred.into(entry.slot),
									Effect.forkIn(entry.held)
								)
						}
						return { entry, owed: Option.some(owed) }
					}
				})
			)
		/**
		 * Begins the owed opens at once, as one group under one judge, which the first of them to run begins: each fills its
		 * own slot, whatever its open does, and the judge ends once every one of them has.
		 */
		const begin = (owed: ReadonlyArray<Owed>): Effect.Effect<void> =>
			Arr.match(owed, {
				onEmpty: () => Effect.void,
				onNonEmpty: (group) =>
					judgedGroup(group, stall).pipe(
						Effect.cached,
						Effect.flatMap((judging) =>
							Effect.flatMap(
								Effect.forEach(group, (one) => one.begun(judging)),
								(opens) =>
									Fiber.awaitAll(opens).pipe(
										Effect.ensuring(Effect.flatMap(judging, (judged) => judged.ended)),
										Effect.forkDetach,
										Effect.asVoid
									)
							)
						)
					)
			})
		/** `needs`, each key once. */
		const distinct = (needs: ReadonlyArray<Need<unknown>>): ReadonlyArray<Need<unknown>> =>
			Arr.dedupeWith(needs, (one, other) => one.key === other.key)
		return {
			opened: (needs) =>
				Effect.suspend(() => {
					const asked = Arr.map(distinct(needs), askOf)
					return Effect.as(begin(Arr.getSomes(Arr.map(asked, ({ owed }) => owed))), asked)
				}).pipe(
					Effect.uninterruptible,
					Effect.flatMap((asked) =>
						Effect.forEach(asked, ({ entry }) => Deferred.await(entry.slot), {
							concurrency: "unbounded",
							discard: true
						})
					)
				),
			taker: (need) =>
				Effect.suspend(() => {
					const { entry, owed } = askOf(need)
					return owed.pipe(Option.toArray, begin, Effect.as(entry))
				}).pipe(
					Effect.uninterruptible,
					Effect.flatMap((entry) => Deferred.await(entry.slot))
				),
			budget: (needs) => {
				const owed = Arr.filter(distinct(needs), (need) =>
					entries.pipe(Context.getOption(entryOf(need.key)), Option.isNone)
				)
				return budgetOf(owed) + (owed.length > 0 && !settled ? loadBoundOf(stall).cpu : 0)
			},
			release: (keys) =>
				Effect.forEach(
					keys,
					(key) =>
						Effect.suspend(() =>
							entries.pipe(
								Context.getOption(entryOf(key)),
								Option.match({
									onNone: () => Effect.void,
									onSome: (entry) => {
										entries = Context.omit(entryOf(key))(entries)
										return Scope.close(entry.held, Exit.void)
									}
								})
							)
						),
					{ discard: true }
				)
		}
	})

/**
 * Which needs a process holds open for which of its properties: a property readied there uses the keys of its needs;
 * once every property that used a key has retired (its search ended, so no case of it comes again), the key is no
 * longer used and is released, so a worker holds a held need (a pool's clones, a lease's permit) only while
 * a property that needs it may still run there.
 */
type Holdings = Readonly<{
	/** A property readied here uses these need keys. */
	readied: (property: string, keys: ReadonlyArray<string>) => void
	/** The need keys a property readied here and not retired uses, none for any other. */
	held: (property: string) => ReadonlyArray<string>
	/** A property retired: the keys no property readied here and not retired uses any more, to release. */
	retired: (property: string) => ReadonlyArray<string>
}>

/** A process's holdings, holding nothing. */
export const holdingsOf = (): Holdings => {
	const users = new Map<string, Set<string>>()
	const keysOf = new Map<string, ReadonlyArray<string>>()
	return {
		readied: (property, keys) => {
			keysOf.set(property, keys)
			for (const key of keys) {
				users.set(key, (users.get(key) ?? new Set()).add(property))
			}
		},
		held: (property) => keysOf.get(property) ?? [],
		retired: (property) => {
			const keys = keysOf.get(property) ?? []
			keysOf.delete(property)
			return Arr.filter(keys, (key) => {
				const using = users.get(key) ?? new Set<string>()
				using.delete(property)
				if (using.size > 0) {
					return false
				}
				users.delete(key)
				return true
			})
		}
	}
}

/** The keys of a property's needs, each once. */
export const needKeysOf = (needs: Needs): ReadonlyArray<string> =>
	Arr.dedupe(Arr.map(Rec.values(needs), (need) => need.key))

/**
 * What an evaluating process provides every case of a property it readied: its opened needs, its perception, its call
 * counter (calls.ts), the platform, and where it reports a late use and holds a stopped case.
 */
type CaseEnv = NeedCache | Perception | CallCounter | LateUses | Stopped | NodeServices

/**
 * A property's needs opened on this process, all at once, as one group under their budgets summed (NeedCache.opened),
 * before any case of the property and outside every case's deadline: the first that does not open is why the
 * property's cases cannot run here.
 */
const openAll = (needs: Needs): Effect.Effect<void, NeedFailed, NeedCache> =>
	NeedCache.use((cache) => cache.opened(Rec.values(needs)))

/** One case's take of a need its process opened, as `Struct.map` maps a property's needs. */
interface Taking extends Struct.Lambda {
	<A>(need: Need<A>): Effect.Effect<A, NeedFailed>
	readonly "~lambda.out": Effect.Effect<NeedValue<this["~lambda.in"]>, NeedFailed>
}

/**
 * An effect whose first run forks `take` into `scope`, on a fiber the scope holds (begun by the run that completes
 * `begun`, so by one run only), and whose every run waits for that take's exit: a run interrupted while it waits leaves
 * the take running for the others, and the scope's close interrupts a take still running.
 */
const takenIn = <A>(
	take: Effect.Effect<A, NeedFailed, Scope.Scope>,
	scope: Scope.Scope
): Effect.Effect<A, NeedFailed> => {
	const begun = Deferred.makeUnsafe<void>()
	const taken = Deferred.makeUnsafe<A, NeedFailed>()
	return Effect.uninterruptibleMask((restore) =>
		take.pipe(
			Scope.provide(scope),
			Deferred.into(taken),
			Effect.forkIn(scope, {
				startImmediately: true
			}),
			Effect.when(Deferred.succeed(begun, undefined)),
			Effect.andThen(restore(Deferred.await(taken)))
		)
	)
}

/**
 * One case's resources, by the name its check reads each under, made in the case's scope (a batch's, for a batched
 * property): each an effect that takes the need's resource, the need opened on this process before the case
 * (openAll), in that scope the first time the check yields it, whatever scope the yield is in and whichever of the
 * check's fibers yields it, and gives the same resource every later time.
 */
const resourcesOf = <N extends Needs>(
	needs: N
): Effect.Effect<Resources<N>, never, NeedCache | Scope.Scope> =>
	Effect.gen(function* () {
		const scope = yield* Effect.scope
		const cache = yield* NeedCache
		return Struct.map(
			needs,
			Struct.lambda<Taking>((need) => takenIn(Effect.flatten(cache.taker(need)), scope))
		)
	})

/**
 * A property's evaluations on a process where its needs are open: of a batch of its cases (the results, one an order,
 * in the batch's order); of a series of them, which the process draws itself, an exhaustion's sketches over the
 * property's space or a stream's cases from their seeds, and runs as the search's window (runner/series.ts), one of its
 * run's sample stopping before its next case once `sampling` says no; and the count of its unsteered space, every case
 * of which an exhaustion runs.
 */
type Evaluation = Readonly<{
	cases: (
		batch: Arr.NonEmptyReadonlyArray<CaseOrder>
	) => Effect.Effect<ReadonlyArray<CaseResult>, never, CaseEnv>
	series: (series: SeriesOrder, sampling: () => boolean) => Effect.Effect<SeriesRan, never, CaseEnv>
	count: (order: CountOrder) => Effect.Effect<CountAnswer>
	list: (series: SeriesOrder) => Effect.Effect<Listed>
}>

/**
 * A property's evaluations from its evaluation of a batch: a series' cases drawn over the unsteered space, each
 * evaluated as a batch's, a late use of one reported to the series itself, which marks the case misused; and the count
 * of that space, which the series of its sketches walk.
 */
const evaluationOf = <S, F extends string>(
	drawing: Drawing<S, F>,
	cases: Evaluation["cases"]
): Evaluation => ({
	cases,
	list: (series) => Effect.sync(() => listOf(drawing.spaceUnder(Option.none()), series)),
	count: (order) =>
		Effect.map(
			countWithin(drawing.spaceUnder(Option.none()), order.cpu, order.every),
			Option.match({
				onNone: (): CountAnswer => ({ kind: "uncountable" }),
				onSome: (counted): CountAnswer => ({
					kind: "counted",
					cases: counted.cases,
					starts: counted.starts
				})
			})
		),
	series: (series, sampling) =>
		Effect.suspend(() => {
			const late = new Map<CaseOrder, Printed>()
			return seriesRun(
				drawing.spaceUnder(Option.none()),
				(batch) =>
					cases(batch).pipe(
						Effect.provideService(LateUses, {
							report: (order, printed) => {
								late.set(order, printed)
							}
						})
					),
				(order) => Option.fromUndefinedOr(late.get(order)),
				series,
				sampling
			)
		})
})

/**
 * How a process readies a property for its cases: it opens the property's needs at once, under their budgets summed,
 * before any case and outside every case's deadline, and gives the evaluation of its batches with them open; or why a
 * need did not open, which no case of the property can run without.
 */
export type Readying = Effect.Effect<Evaluation, NeedFailed, NeedCache>

/**
 * How a property's cases are drawn and printed, its value type erased into closures: the generator a case's steering
 * selects, the situations its steering names by place, and how a value prints (its show, or its structural form).
 */
export type Drawing<S, F extends string> = Readonly<{
	situations: ReadonlyArray<Reached<F>>
	spaceUnder: (steering: Option.Option<Pending<F>>) => Gen<S>
	print: (value: S) => string
}>

/** The steering a case's generator reads, as its order records it. */
const steeringOf = <F extends string>(
	situations: ReadonlyArray<Reached<F>>,
	drawn: Drawn
): Option.Option<Pending<F>> => {
	switch (drawn.kind) {
		case "unsteered":
			return Option.none()
		case "steered":
			return Option.some(pendingAt(situations, drawn.pending))
	}
}

/** What closing a case's handle leaves: its notes, its measures, and what its property drew. */
type Closed = Readonly<{
	notes: ReadonlyArray<string>
	measures: ReadonlyArray<readonly [string, number]>
	drew: ReadonlyArray<unknown>
}>

/** A case's handle, and its closing. */
type Handle<F extends string> = Readonly<{ c: DrawingCase<F>; close: () => Closed }>

/**
 * The handle of a case drawing on `recorded`: open until closed. A use after it closed (a note, a draw, an observation
 * or a measure) touches nothing of the case, whose result may have left the process, and is reported as a late use
 * (`lateUse`, with what the property had drawn), which marks the case misused wherever its result is judged.
 */
const handleOf = <F extends string>(
	recorded: Recording,
	lateUse: (drew: ReadonlyArray<unknown>) => void
): Handle<F> => {
	const notes = new Set<string>()
	const measures = new Map<string, number>()
	const drew: Array<unknown> = []
	let open = true
	const whileOpen = (use: () => void) => {
		if (open) {
			use()
			return
		}
		lateUse(drew)
	}
	const record = (key: string) => whileOpen(() => notes.add(key))
	return {
		c: {
			note: record,
			noteAll: (features) => {
				for (const feature of features) {
					record(feature)
				}
			},
			pair: (first, second) => record(keyOf<F>([first, second])),
			draw: (inner) => {
				if (!open) {
					lateUse(drew)
					return inner(recording(simplestChooser).source)
				}
				const value = inner(recorded.source)
				drew.push(value)
				return value
			},
			observe: (decided) => {
				if (!open) {
					lateUse(drew)
					return "as-recorded"
				}
				return recorded.source.observe(fnv1a32(decided))
			},
			measure: (name, amount) =>
				whileOpen(() => {
					measures.set(name, (measures.get(name) ?? 0) + amount)
				})
		},
		close: () => {
			open = false
			return {
				notes: Arr.fromIterable(notes),
				measures: Arr.fromIterable(measures.entries()),
				drew
			}
		}
	}
}

/**
 * Where a process reports a case its property used after the case ended: the case's order and how it prints. The
 * worker sends it to the parent (a `misused` message), the inline evaluator keeps it, and either marks the case's
 * result misused before its window is judged.
 */
export class LateUses extends Context.Service<
	LateUses,
	Readonly<{ report: (order: CaseOrder, printed: Printed) => void }>
>()("@bjornpagen/testing/runner/case/LateUses") {}

/**
 * Results with every late use reported so far marked: a passing case another fiber used after it ended is misused,
 * printed as it ran; then cut after the first batch in order that holds a result `stop` holds of.
 */
export const withLateUses = (
	results: ReadonlyArray<ReadonlyArray<CaseResult>>,
	lateAt: (batch: number, at: number) => Option.Option<Printed>,
	stop: (result: CaseResult) => boolean
): ReadonlyArray<ReadonlyArray<CaseResult>> => {
	const marked = Arr.map(results, (batch, batchAt) =>
		Arr.map(batch, (result, at) => judgedLate(result, lateAt(batchAt, at)))
	)
	return Option.match(
		Arr.findFirstIndex(marked, (batch) => Arr.some(batch, stop)),
		{ onNone: () => marked, onSome: (first) => Arr.take(marked, first + 1) }
	)
}

/** A value as the report prints it; a show or a value whose printing throws is stated as unprintable. */
const shownOf = <S>(print: (value: S) => string, value: S): string =>
	Result.getOrElse(
		Result.try(() => print(value)),
		() => "unprintable: printing the case throws"
	)

/** A case as the report prints it: its value and what its property drew. */
const printedOf = <S>(
	print: (value: S) => string,
	value: S,
	drew: ReadonlyArray<unknown>
): Printed => ({
	kind: "drawn",
	value: shownOf(print, value),
	draws: Arr.map(drew, (draw) => Formatter.format(draw))
})

/**
 * How a guarded effect ended: it passed, failed with its cause, ran past its deadline (and what the declared waits open
 * then waited on, runner/work.ts waitedOnNow), or could not have a need's resource (`unopened`: a NeedFailed in its error
 * channel, a need's take that failed or a need the check opened itself), which is no fact of its case's value, so no
 * shrink ever sees it.
 */
type Settled =
	| Readonly<{ kind: "passed" }>
	| Readonly<{ kind: "failed"; cause: Cause.Cause<unknown> }>
	| Readonly<{
			kind: "hung"
			overrun: Overrun
			waitedOn: ReadonlyArray<string>
			within: Option.Option<StoodIn>
	  }>
	| Readonly<{ kind: "unopened"; unopened: NeedFailed }>

/**
 * A guarded effect's failure as it settles: unopened by the first need that failed in its error channel, whatever else
 * failed beside it, since a case without its resources says nothing of its value; failed with its cause otherwise.
 */
const failedOf = (cause: Cause.Cause<unknown>): Settled =>
	Option.match(
		Arr.findFirst(cause.reasons, (reason) =>
			Cause.isFailReason(reason) && Schema.is(NeedFailed)(reason.error)
				? Option.some(reason.error)
				: Option.none()
		),
		{
			onNone: (): Settled => ({ kind: "failed", cause }),
			onSome: (unopened): Settled => ({ kind: "unopened", unopened })
		}
	)

const settledOf = <E>(exit: Exit.Exit<Exit.Exit<void, E>>): Settled => {
	if (Exit.isFailure(exit)) {
		return failedOf(exit.cause)
	}
	return Exit.isSuccess(exit.value) ? { kind: "passed" } : failedOf(exit.value.cause)
}

/**
 * The cases a process stopped as hung whose cleanup outran HUNG_CLEANUP_GRACE (live.ts): `keep` holds such a case's
 * fiber, and `drained` waits until every fiber held has ended. A worker drains them once it has answered the unit that
 * stopped them, before it starts its next (runner/worker.ts), and the inline evaluator after each batch, so no stopped
 * case's cleanup runs beside a later case of its process.
 */
export class Stopped extends Context.Service<
	Stopped,
	Readonly<{
		keep: (fiber: Fiber.Fiber<unknown, unknown>) => void
		drained: Effect.Effect<void>
	}>
>()("@bjornpagen/testing/runner/case/Stopped") {}

/**
 * A process's stopped cases, none held yet, and whether it holds one that has not ended (`holding`), which a worker
 * tells its parent with the answer of the unit that stopped it. A fiber is held until it has ended, so a drain that
 * was interrupted leaves it for the next.
 */
export const stoppedOf = (): Context.Service.Shape<typeof Stopped> &
	Readonly<{ holding: () => boolean }> => {
	const held = new Set<Fiber.Fiber<unknown, unknown>>()
	return {
		keep: (fiber) => {
			held.add(fiber)
		},
		drained: Effect.suspend(() =>
			Effect.forEach(
				Arr.fromIterable(held),
				(fiber) =>
					Effect.andThen(
						Fiber.await(fiber),
						Effect.sync(() => {
							held.delete(fiber)
						})
					),
				{ discard: true }
			)
		),
		holding: () => {
			for (const fiber of held) {
				if (fiber.pollUnsafe() !== undefined) {
					held.delete(fiber)
				}
			}
			return held.size > 0
		}
	}
}

/**
 * Runs `effect` in a fiber of its own, guarded under `deadline` milliseconds of its work (live.ts guardedSince): an
 * effect that runs to its end synchronously arms no timer and reads no file, its work's beginning noted by two system
 * calls (begunNow); one that yields in a quiet process and ends within the turns of the scheduler its guard gives it
 * reads none either, cleared on the process's own CPU; every other is raced against its deadline, its work made once
 * its guard must read it and its CPU leg read once more as it ends (live.ts guardedEnd), so an effect whose tree spent
 * its deadline in CPU is hung however soon it ended. A hung effect is interrupted, and its cleanup awaited for
 * HUNG_CLEANUP_GRACE (live.ts) before the case is reported; a cleanup that runs longer is held among the process's
 * stopped cases (Stopped), which the process drains before its next unit. From the fork until the race, the evaluation
 * is uninterruptible, so an interruption that arrives in between reaches the race and stops the fiber rather than
 * leaving it running detached.
 */
const guarded = <E, R>(
	effect: Effect.Effect<void, E, R>,
	deadline: number
): Effect.Effect<Settled, never, R | Stopped> =>
	Effect.uninterruptibleMask((restore) =>
		Effect.gen(function* () {
			const stopped = yield* Stopped
			const begun = yield* begunNow
			const tracer = yield* Effect.tracer
			const spans = spansOpenOver(tracer)
			const running = yield* Effect.forkDetach(
				effect.pipe(Effect.withTracer(spans.tracer), Effect.exit),
				{
					startImmediately: true
				}
			)
			const ranThrough = running.pollUnsafe()
			if (ranThrough !== undefined) {
				return settledOf(ranThrough)
			}
			const ended = yield* Effect.onInterrupt(() =>
				running.pipe(abandon, Effect.andThen(Effect.sync(() => stopped.keep(running))))
			)(
				restore(
					guardedSince(running, begun, deadlineBound(deadline)).pipe(
						Effect.map((end): Settled =>
							end.kind === "ended"
								? settledOf(end.value)
								: {
										kind: "hung",
										overrun: end.overrun,
										waitedOn: waitedOnNow(),
										within: spans.innermost()
									}
						)
					)
				)
			)
			if (ended.kind === "hung") {
				yield* abandon(running)
				yield* awaitWithinGrace(running)
				if (running.pollUnsafe() === undefined) {
					stopped.keep(running)
				}
			}
			return ended
		})
	)

/** This process's CPU so far: what a case's CPU is measured from. */
const cpuNow = Effect.sync(() => process.cpuUsage())

/** Milliseconds of this process's work since a reading of cpuNow (cpu.ts Cpu `work`, what a budget counts). */
const cpuSince = (began: NodeJS.CpuUsage) => Effect.sync(() => cpuOf(process.cpuUsage(began)).work)

/**
 * The outcome of a case that drew its value and settled, printed (`printed`, which formats its value) only when the
 * outcome shows it: a failing or hung case, or a passing one its order asks to show. A case that could not have a need's
 * resource is unopened, as a property whose need did not open on its process is: the need and why, no tape and no
 * printed value, which a search reports once and never shrinks.
 */
const outcomeOf = (
	settled: Settled,
	order: CaseOrder,
	recorded: Recording,
	printed: () => Printed
): CaseOutcome => {
	switch (settled.kind) {
		case "passed":
			return {
				kind: "passed",
				kept: order.keep === "tape" ? { kind: "tape", tape: recorded.tape() } : { kind: "nothing" },
				shown:
					order.print === "always" ? { kind: "shown", printed: printed() } : { kind: "unshown" }
			}
		case "failed":
			return {
				kind: "failed",
				failure: failureText(settled.cause),
				tape: recorded.tape(),
				printed: printed()
			}
		case "hung":
			return {
				kind: "hung",
				leg: `${overrunText(settled.overrun)}${waitedOnText(settled.waitedOn)}${withinText(settled.within)}`,
				tape: recorded.tape(),
				printed: printed()
			}
		case "unopened":
			return {
				kind: "unopened",
				need: settled.unopened.need,
				message: settled.unopened.message
			}
	}
}

/** What a case's run settles to before its result is measured. */
type Ran = Readonly<{
	notes: ReadonlyArray<string>
	measures: ReadonlyArray<readonly [string, number]>
	trace: Trace
	outcome: CaseOutcome
}>

/**
 * A property as a process readied it: its needs open, with the evaluation of its batches; or refused, with the one
 * result every case of it gets on that process (unopened when a need did not open; lost when a worker could not load
 * its module).
 */
export type Readied =
	| Readonly<{ kind: "ready"; evaluate: Evaluation }>
	| Readonly<{ kind: "refused"; result: CaseResult }>

/** A property readied on this process, its needs opened: ready, or refused as unopened. */
export const readiedOf = (ready: Readying): Effect.Effect<Readied, never, NeedCache> =>
	Effect.match(ready, {
		onFailure: (unopened): Readied => ({
			kind: "refused",
			result: unopenedResult(unopened.need, unopened.message)
		}),
		onSuccess: (evaluate): Readied => ({ kind: "ready", evaluate })
	})

/**
 * A unit's work done on a process: its batch evaluated, or its series, when its property is ready, one of its run's
 * sample stopping before its next case once `sampling` says no (runner/series.ts seriesRun); the refusal for each of
 * its cases otherwise.
 */
export const doneOf = (
	readied: Readied,
	work: Work,
	sampling: () => boolean
): Effect.Effect<Done, never, CaseEnv> => {
	switch (readied.kind) {
		case "ready":
			switch (work.kind) {
				case "cases":
					return Effect.map(readied.evaluate.cases(work.batch), (results) => ({
						kind: "cases",
						results
					}))
				case "series":
					return Effect.map(readied.evaluate.series(work.series, sampling), (ran) => ({
						kind: "series",
						ran
					}))
				case "count":
					return Effect.suspend(() => {
						const began = threadCpuNow()
						return Effect.map(readied.evaluate.count(work.count), (answer): Done => ({
							kind: "count",
							answer,
							cpu: threadCpuNow() - began
						}))
					})
				case "list":
					return Effect.map(readied.evaluate.list(work.list), (listed) => ({
						kind: "list",
						listed
					}))
			}
		case "refused":
			return Effect.succeed(doneWith(work, readied.result))
	}
}

/**
 * The check of one case a process runs: a property's (a Check, which takes a Case), or a harness's, which draws; its
 * call counter is the one a check of a property whose needs count calls requires (property.ts CountingContext).
 */
export type CaseCheck<S, F extends string, N extends Needs, E> = (
	resources: Resources<N>,
	c: DrawingCase<F>
) => (value: S) => Effect.Effect<void, E, CheckContext | CallCounter>

/** A batched property's check of a batch: each case's own effect is its verdict. */
export type BatchCheck<S, F extends string, N extends Needs, E> = (
	resources: Resources<N>
) => (
	cases: Arr.NonEmptyReadonlyArray<readonly [S, Case<F>]>
) => Effect.Effect<ReadonlyArray<Effect.Effect<void, E>>, E, CheckContext | CallCounter>

/** One case once drawn: its order, recording, value and handle, its sketch's decisions, and its place among its
 * batch's drawn cases, where a batched check's verdict for it is. */
type DrawnCase<S, F extends string> = Readonly<{
	order: CaseOrder
	recorded: Recording
	value: S
	handle: Handle<F>
	at: number
}>

/** A case of an evaluation, drawn, or undrawn because its space threw while drawing it. */
type Slot<S, F extends string> =
	| Readonly<{ kind: "drawn"; drawn: DrawnCase<S, F> }>
	| Readonly<{ kind: "undrawn"; recorded: Recording; ran: Ran }>

/**
 * Draws one case from its order, the `at`-th of its evaluation's drawn cases should it draw; a use of its handle after
 * it ends is reported to `lateUses`.
 */
const slotOf = <S, F extends string>(
	drawing: Drawing<S, F>,
	lateUses: Context.Service.Shape<typeof LateUses>,
	order: CaseOrder,
	at: number
): Slot<S, F> => {
	const recorded = recording(chooserOf(order.chooser))
	const drawn = Result.try(() =>
		drawing.spaceUnder(steeringOf(drawing.situations, order.drawn))(recorded.source)
	)
	if (Result.isFailure(drawn)) {
		return {
			kind: "undrawn",
			recorded,
			ran: {
				notes: [],
				measures: [],
				trace: [],
				outcome: {
					kind: "failed",
					failure: failureText(Cause.die(drawn.failure)),
					tape: recorded.tape(),
					printed: { kind: "undrawn", why: "its space threw while drawing it" }
				}
			}
		}
	}
	return {
		kind: "drawn",
		drawn: {
			order,
			recorded,
			value: drawn.success,
			handle: handleOf<F>(recorded, (drew) =>
				lateUses.report(order, printedOf(drawing.print, drawn.success, drew))
			),
			at
		}
	}
}

/** A drawn case's run once its verdict settled, with what it perceived. */
const ranOf = <S, F extends string>(
	drawing: Drawing<S, F>,
	drawn: DrawnCase<S, F>,
	settled: Settled,
	trace: Trace
): Ran => {
	const closed = drawn.handle.close()
	return {
		notes: closed.notes,
		measures: closed.measures,
		trace,
		outcome: outcomeOf(settled, drawn.order, drawn.recorded, () =>
			printedOf(drawing.print, drawn.value, closed.drew)
		)
	}
}

/** How a case's draw ended: its decisions, all, or ran out or no longer fit what a forced chooser gave (overrun). */
const drewOf = (recorded: Recording): Drew => {
	switch (recorded.status()) {
		case "complete":
			return { kind: "complete", decisions: recorded.decided() }
		case "overrun":
			return { kind: "overrun" }
	}
}

/** A case's result from its run, its measured time and its process's CPU meanwhile. */
const resultOf = (recorded: Recording, ran: Ran, millis: number, cpu: number): CaseResult => ({
	drew: drewOf(recorded),
	notes: ran.notes,
	measures: ran.measures,
	trace: ran.trace,
	outcome: ran.outcome,
	millis,
	cpu
})

/** The report a case leaves should it block its process's event loop, which the watchdog prints as it ends it. */
const blockedReport =
	<S, F extends string>(slots: ReadonlyArray<Slot<S, F>>, print: (value: S) => string) =>
	() =>
		Arr.join(
			Arr.map(slots, (slot) => {
				switch (slot.kind) {
					case "undrawn":
						return ""
					case "drawn": {
						const { order, recorded, value } = slot.drawn
						const tape = recorded.tape()
						return Arr.join(
							[
								`${order.property}: a case held its worker's event loop past its deadline of ${Duration.format(Duration.millis(order.deadline))} and the watchdog's grace, so its guard could not stop it: a hang`,
								`case: ${shownOf(print, value)}`,
								`replay: toolchain-test replay '${replayTokenOf(order.property, { kind: "tape", drawn: order.drawn, values: Arr.fromIterable(tape.values.subarray(0, tape.length)) })}'`
							],
							"\n"
						)
					}
				}
			}),
			"\n"
		)

/** The deadline an evaluation of these orders runs under: each case's, added up. */
const deadlineOf = (orders: ReadonlyArray<CaseOrder>) =>
	Arr.reduce(orders, 0, (total, order) => total + order.deadline)

/**
 * Evaluates one case of a property whose needs are open: rebuilds its chooser, draws its value from the space its
 * steering selects, and runs its check under the case deadline in the case's own scope, where it takes its needs'
 * resources from its needs, opened on this process before it, perceived as its order's sense asks; the process's watchdog watches it from before its value is drawn. A space that throws while
 * drawing fails the case, undrawn. The tape is copied out only for a case that did not pass and one whose order keeps
 * it.
 */
const evaluateCase =
	<S, F extends string, N extends Needs, E>(
		drawing: Drawing<S, F>,
		needs: N,
		check: CaseCheck<S, F, N, E>
	) =>
	(order: CaseOrder): Effect.Effect<CaseResult, never, CaseEnv> =>
		Effect.gen(function* () {
			const timed = yield* stopwatch
			const cpuBegan = yield* cpuNow
			const lateUses = yield* LateUses
			const slot = slotOf(drawing, lateUses, order, 0)
			const ran = yield* watchedCase(
				{ caseHang: Duration.millis(order.deadline) },
				blockedReport([slot], drawing.print),
				Effect.gen(function* () {
					switch (slot.kind) {
						case "undrawn":
							return slot.ran
						case "drawn": {
							const drawn = slot.drawn
							let trace: Trace = []
							const settled = yield* guarded(
								Perception.use((perception) =>
									Effect.map(
										perception.perceive(
											order.sense,
											resourcesOf(needs).pipe(
												Effect.flatMap((resources) =>
													check(resources, drawn.handle.c)(drawn.value)
												),
												Effect.scoped
											)
										),
										([, perceived]) => {
											trace = perceived
										}
									)
								),
								order.deadline
							)
							return ranOf(drawing, drawn, settled, trace)
						}
					}
				})
			)
			const recorded = slot.kind === "drawn" ? slot.drawn.recorded : slot.recorded
			const millis = yield* timed.elapsed
			const cpu = yield* cpuSince(cpuBegan)
			return resultOf(recorded, ran, millis, cpu)
		})

/**
 * How a property checked one case at a time is readied on a process: its needs opened at once (openAll), then each case
 * of a batch evaluated in turn (evaluateCase).
 */
export const casesReadied = <S, F extends string, N extends Needs, E>(
	drawing: Drawing<S, F>,
	needs: N,
	check: CaseCheck<S, F, N, E>
): Readying =>
	Effect.as(
		openAll(needs),
		evaluationOf(drawing, (batch) => Effect.forEach(batch, evaluateCase(drawing, needs, check)))
	)

/**
 * Evaluates a batch of a batched property's cases in one check, its needs open: draws each case (one its space throws
 * on fails alone, undrawn), runs `checkAll` on the drawn cases under the case deadline times their count in the batch's
 * scope, where it takes its needs' resources (opened on this process before it), then each case's own effect under the case deadline as its verdict. A check that
 * fails or hangs as a whole fails or hangs every case it held; a case it gave no verdict fails. Each case's measured
 * time and CPU are the batch's, shared evenly.
 */
const evaluateBatch =
	<S, F extends string, N extends Needs, E>(
		drawing: Drawing<S, F>,
		needs: N,
		checkAll: BatchCheck<S, F, N, E>
	): Evaluation["cases"] =>
	(batch) =>
		Effect.gen(function* () {
			const timed = yield* stopwatch
			const cpuBegan = yield* cpuNow
			const lateUses = yield* LateUses
			const [, slots] = Arr.mapAccum(batch, 0, (drawnSoFar, order) => {
				const slot = slotOf(drawing, lateUses, order, drawnSoFar)
				return [slot.kind === "drawn" ? drawnSoFar + 1 : drawnSoFar, slot] as const
			})
			const runs = yield* watchedCase(
				{ caseHang: Duration.millis(deadlineOf(batch)) },
				blockedReport(slots, drawing.print),
				runsOf(drawing, needs, checkAll, slots, deadlineOf(batch))
			)
			const millis = (yield* timed.elapsed) / batch.length
			const cpu = (yield* cpuSince(cpuBegan)) / batch.length
			return Arr.zipWith(slots, runs, (slot, ran) =>
				resultOf(slot.kind === "drawn" ? slot.drawn.recorded : slot.recorded, ran, millis, cpu)
			)
		})

/** How a batched property is readied on a process: its needs opened at once (openAll), then each batch evaluated in
 * one check (evaluateBatch). */
export const batchesReadied = <S, F extends string, N extends Needs, E>(
	drawing: Drawing<S, F>,
	needs: N,
	checkAll: BatchCheck<S, F, N, E>
): Readying =>
	Effect.as(openAll(needs), evaluationOf(drawing, evaluateBatch(drawing, needs, checkAll)))

/**
 * `effect` in a scope of its own, a batch's, which it is given as its Scope, and with a keeper of stopped cases
 * (Stopped) of its own: the scope is closed with `effect`'s exit once `effect` has ended and every fiber its keeper
 * holds has (closedAfter), so a batch's check or verdict stopped as hung whose cleanup outran HUNG_CLEANUP_GRACE holds
 * the batch's resources until that cleanup ends, and the process drains the close among its stopped cases.
 */
const batchScoped = <A, E>(
	effect: Effect.Effect<A, E, CaseEnv | Scope.Scope>
): Effect.Effect<A, E, CaseEnv> =>
	Effect.gen(function* () {
		const stopped = yield* Stopped
		const scope = yield* Scope.make()
		const held: Array<Fiber.Fiber<unknown, unknown>> = []
		return yield* effect.pipe(
			Scope.provide(scope),
			Effect.provideService(Stopped, {
				keep: (fiber) => {
					held.push(fiber)
				},
				drained: stopped.drained
			}),
			Effect.onExit((exit) => closedAfter(scope, exit, held, stopped))
		)
	})

/**
 * Closes `scope` with `exit` once every fiber `held` holds has ended: at once when it holds none, and otherwise on a
 * fiber of its own, which `stopped` keeps in their place.
 */
const closedAfter = (
	scope: Scope.Closeable,
	exit: Exit.Exit<unknown, unknown>,
	held: ReadonlyArray<Fiber.Fiber<unknown, unknown>>,
	stopped: Context.Service.Shape<typeof Stopped>
): Effect.Effect<void> =>
	Arr.match(held, {
		onEmpty: () => Scope.close(scope, exit),
		onNonEmpty: (fibers) =>
			Fiber.awaitAll(fibers).pipe(
				Effect.andThen(Scope.close(scope, exit)),
				Effect.forkDetach,
				Effect.map((closing) => stopped.keep(closing))
			)
	})

/**
 * Each case's run, in the batch's order: the batch's check over its drawn cases, then each case's verdict, in the
 * batch's scope, closed once every one of them has ended (batchScoped).
 */
const runsOf = <S, F extends string, N extends Needs, E>(
	drawing: Drawing<S, F>,
	needs: N,
	checkAll: BatchCheck<S, F, N, E>,
	slots: ReadonlyArray<Slot<S, F>>,
	deadline: number
): Effect.Effect<ReadonlyArray<Ran>, never, CaseEnv> =>
	batchScoped(
		Effect.gen(function* () {
			const drawnCases = Arr.flatMap(slots, (slot) =>
				slot.kind === "drawn" ? [[slot.drawn.value, slot.drawn.handle.c] as const] : []
			)
			const resources = yield* resourcesOf(needs)
			let verdicts: ReadonlyArray<Effect.Effect<void, E>> = []
			const whole: Settled = Arr.isReadonlyArrayNonEmpty(drawnCases)
				? yield* guarded(
						Effect.map(checkAll(resources)(drawnCases), (given) => {
							verdicts = given
						}),
						deadline
					)
				: { kind: "passed" }
			return yield* Effect.forEach(slots, (slot) => {
				switch (slot.kind) {
					case "undrawn":
						return Effect.succeed(slot.ran)
					case "drawn": {
						const drawn = slot.drawn
						if (whole.kind !== "passed") {
							return Effect.succeed(ranOf(drawing, drawn, whole, []))
						}
						return Arr.get(verdicts, drawn.at).pipe(
							Option.match({
								onNone: () =>
									Effect.succeed<Settled>({
										kind: "failed",
										cause: Cause.die(
											`checkAll gave ${verdicts.length} verdicts for ${drawnCases.length} cases`
										)
									}),
								onSome: (verdict) => guarded(verdict, drawn.order.deadline)
							}),
							Effect.map((settled) => ranOf(drawing, drawn, settled, []))
						)
					}
				}
			})
		})
	)
