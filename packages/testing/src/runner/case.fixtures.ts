import { createHook } from "node:async_hooks"
import * as NodeServices from "@effect/platform-node/NodeServices"
import {
	Array as Arr,
	Console,
	Context,
	Deferred,
	Duration,
	Effect,
	Fiber,
	Option,
	Record as Rec,
	Schema,
	Scope,
	String as Str
} from "effect"
import { threadCpuNow } from "#cpu.ts"
import { element, finite, followed, type Gen, int, map, subarray } from "#gen.ts"
import { HUNG_CLEANUP_GRACE, liveSleep } from "#live.ts"
import type { CheckoutDir } from "#mutate/checkout.ts"
import { plantedBudget } from "#planted.fixtures.ts"
import {
	type Case,
	type Need,
	NeedFailed,
	type Property,
	property,
	type Resources
} from "#property.ts"
import { Database } from "#resources/database.ts"
import { probes } from "#resources/isolate-entries.fixtures.ts"
import { isolateOpened } from "#resources/isolate.ts"
import { type DatabaseTemplate, Template } from "#resources/template.ts"
import { guardReads, refreshBackends } from "#runner/backends.ts"
import { needCacheOf } from "#runner/case.ts"
import { HARDENED_FLAGS } from "#runner/config.ts"
import { needStallMillis, runnerLimits, yieldGraceTurns } from "#runner/limits.ts"
import { moduleClosureAt } from "#runner/module-closure.ts"
import { guardInstalled, threadStarted, unwatched } from "#runner/observe.ts"
import { runValuesOf } from "#runner/runs.ts"
import { fullRun, type InnerRun, searchedAt, widths } from "#runner/search.fixtures.ts"
import { ModuleClosure, RunValues, WorkerIndex } from "#runner/services.ts"
import { ownCpu } from "#runner/work.ts"

/**
 * What the meta-tests of a case's evaluation (runner/case.ts) share: inner properties that hang, that use their case
 * after it ended, that run synchronously, whose cases hold a resource with a cleanup of a drawn length, and whose needs
 * take a drawn time to open and end as drawn; and the reads of planted cases' guards, measured in a process of their
 * own, which this module is when run (readsOver), its cases ending as drawn (CaseEnd) while it holds nothing more,
 * descriptors more, a client of no backend or an isolate's thread (Holding).
 */

/** The oracle of an inner search: a property planted to exercise a case's evaluation. */
const planted = {
	kind: "specification",
	name: "a property planted to exercise a case's evaluation"
} as const

/** An inner search over 0..9 whose every case hangs. */
export const hanging: Property = property.explore(int(0, 9), {
	needs: {},
	situations: [],
	check: () => () => Effect.never,
	oracle: planted,
	kept: [],
	kills: []
})

/** The step a stepped hanging case waits in, as a browser journey names one. */
export const HUNG_STEP = "open /login"

/** An inner search whose every case waits forever inside a span named HUNG_STEP, inside a span of its own. */
export const hangingInAStep: Property = property.explore(int(0, 9), {
	needs: {},
	situations: [],
	check: () => () =>
		Effect.never.pipe(
			Effect.withSpan(HUNG_STEP),
			Effect.withSpan("case.fixtures.ts the journey around the step")
		),
	oracle: planted,
	kept: [],
	kills: []
})

/** How a property uses its case after the case ended: by a note, an observation or a measure. */
export const LATE_USES = ["a note", "an observation", "a measure"] as const

type LateUse = (typeof LATE_USES)[number]

export const lateUses: Gen<LateUse> = (source) => source.draw(element(LATE_USES))

/** Uses an ended case as `use` says. */
const useLate = (use: LateUse, ended: Case<"late">): void => {
	switch (use) {
		case "a note":
			ended.note("late")
			return
		case "an observation":
			ended.observe("decided late")
			return
		case "a measure":
			ended.measure("late", 1)
			return
	}
}

/** An inner search over 0..9 whose property uses every earlier case, each ended by now, as `use` says. */
export const usingLate = (use: LateUse): Property => {
	const ended: Array<Case<"late">> = []
	return property.explore(int(0, 9), {
		needs: {},
		situations: [],
		check: (_resources, c: Case<"late">) => () =>
			Effect.sync(() => {
				for (const earlier of ended) {
					useLate(use, earlier)
				}
				ended.push(c)
			}),
		oracle: planted,
		kept: [],
		kills: []
	})
}

/** The kinds of synchronous property the inline gate runs: none of them ever yields to the event loop. */
export const SYNC_PROPERTIES = ["void", "sync", "steps"] as const

type SyncProperty = (typeof SYNC_PROPERTIES)[number]

export const syncProperties: Gen<SyncProperty> = (source) => source.draw(element(SYNC_PROPERTIES))

/** A property of each kind, every one synchronous. */
const syncCheck = (kind: SyncProperty) => (value: number) => {
	switch (kind) {
		case "void":
			return Effect.void
		case "sync":
			return Effect.asVoid(Effect.sync(() => value * 2))
		case "steps":
			return Effect.gen(function* () {
				const doubled = yield* Effect.succeed(value * 2)
				yield* Effect.sync(() => doubled + 1)
			})
	}
}

/** An exhaustion of `cases` values whose property is synchronous. */
export const syncExhaustion = (kind: SyncProperty, cases: number): Property =>
	property.exhaust(finite(int(0, cases - 1)), {
		box: "every value below the drawn count",
		needs: {},
		situations: [],
		check: () => syncCheck(kind),
		oracle: planted,
		kept: [],
		kills: []
	})

/**
 * The timers and the event-loop hops a run of `effect` makes: the Timeout and Immediate resources Node creates while it
 * runs, read through an async hook, which sees every one whatever schedules it.
 */
export const scheduledBy = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const made = { timers: 0, hops: 0 }
		const hook = createHook({
			init: (_id, type) => {
				if (type === "Timeout") {
					made.timers += 1
				}
				if (type === "Immediate") {
					made.hops += 1
				}
			}
		})
		yield* Effect.acquireUseRelease(
			Effect.sync(() => hook.enable()),
			() => effect,
			() => Effect.sync(() => hook.disable())
		)
		return made
	})

/** The hung-cleanup grace, in milliseconds: how long a hung case's cleanup is waited for before its case is reported. */
export const graceMillis = Duration.toMillis(HUNG_CLEANUP_GRACE)

/** A cleanup the grace waits for: a short release. */
export const shortReleases: Gen<number> = int(0, 200)

/** A cleanup past the hung-cleanup grace, which the grace does not wait for and the process's keeper does. */
export const pastTheGrace: Gen<number> = map(int(500, 1500), (past) => graceMillis + past)

/** A drawn inner search whose cases hold a resource: how many it runs, which one blocks, its cleanup, its deadline. */
type Lifetimes = Readonly<{
	cases: number
	blocksAt: number
	releaseMillis: number
	deadline: number
	width: number
}>

/** A drawn lifetimes search whose cleanups take what `releases` draws. */
export const lifetimes =
	(releases: Gen<number>): Gen<Lifetimes> =>
	(source) => {
		const cases = source.draw(int(1, 4))
		return {
			cases,
			blocksAt: source.draw(int(0, cases)),
			releaseMillis: source.draw(releases),
			deadline: source.draw(int(20, 200)),
			width: source.draw(widths)
		}
	}

/** What a lifetimes search did: the cases it started, the resources they acquired, and the ones released. */
type Counts = { started: number; acquired: number; released: number }

/**
 * An inner search whose every case acquires a resource whose release takes `releaseMillis` on the live clock, and whose
 * case at `blocksAt` then never ends, so it is hung at its deadline; and the counts it keeps.
 */
export const lifetimesOf = (shape: Lifetimes): Readonly<{ counts: Counts; property: Property }> => {
	const counts: Counts = { started: 0, acquired: 0, released: 0 }
	return {
		counts,
		property: property.explore(int(0, 2 ** 31 - 1), {
			needs: {},
			situations: [],
			check: () => () =>
				Effect.suspend(() => {
					const index = counts.started
					counts.started += 1
					return Effect.scoped(
						Effect.gen(function* () {
							yield* Effect.acquireRelease(
								Effect.sync(() => {
									counts.acquired += 1
								}),
								() =>
									Duration.millis(shape.releaseMillis).pipe(
										liveSleep,
										Effect.andThen(
											Effect.sync(() => {
												counts.released += 1
											})
										)
									)
							)
							if (index === shape.blocksAt) {
								return yield* Effect.never
							}
						})
					)
				}),
			oracle: planted,
			kept: [],
			kills: []
		})
	}
}

/** How a drawn need's open ends: it opens, its open fails, or it stalls past the stall window, spending no CPU. */
const OPEN_ENDINGS = ["opens", "fails", "stalls past the stall window"] as const

type OpenEnding = (typeof OPEN_ENDINGS)[number]

/** The ways a need may fail to open. */
export const UNOPENED_ENDINGS = ["fails", "stalls past the stall window"] as const

type UnopenedEnding = (typeof UNOPENED_ENDINGS)[number]

export const unopenedEndings: Gen<UnopenedEnding> = (source) =>
	source.draw(element(UNOPENED_ENDINGS))

/** The message a drawn need's failing open fails with. */
export const FAILED_OPEN = "the drawn need's open failed"

/** What a needing search counted: the opens its needs started, and the checks its cases started. */
type OpenCounts = { opens: number; checks: number }

/**
 * A need of key `key` whose open counts itself in `counts`, takes `millis` on the live clock (none at once), then ends
 * as `ending` says: opens (its resource the count of opens so far), or fails with FAILED_OPEN; an open meant to stall
 * past its stall window opens, late.
 */
const drawnNeed = (
	key: string,
	millis: number,
	ending: OpenEnding,
	counts: OpenCounts
): Need<number> => ({
	key,
	budget: plantedBudget,
	runNeeds: [],
	open: Effect.andThen(
		Effect.sync(() => {
			counts.opens += 1
		}),
		Effect.andThen(
			millis > 0 ? liveSleep(Duration.millis(millis)) : Effect.void,
			ending === "fails"
				? Effect.fail(NeedFailed.make({ need: key, message: FAILED_OPEN }))
				: Effect.sync(() => Effect.succeed(counts.opens))
		)
	)
})

/**
 * An inner search over 0..9 whose property needs one drawn need, `drawn` (its open `millis` long, ending as `ending`
 * says), beside `others` needs that open at once, and whose every case takes each of them; and its counts.
 */
export const needing = (
	millis: number,
	ending: OpenEnding,
	others: number
): Readonly<{ counts: OpenCounts; property: Property }> => {
	const counts: OpenCounts = { opens: 0, checks: 0 }
	const needs: Readonly<Record<string, Need<number>>> = {
		drawn: drawnNeed("drawn", millis, ending, counts),
		...Rec.fromEntries(
			Array.from(
				{ length: others },
				(_, at) => [`other${at}`, drawnNeed(`other${at}`, 0, "opens", counts)] as const
			)
		)
	}
	return {
		counts,
		property: property.explore(int(0, 9), {
			needs,
			situations: [],
			check: (resources) => () =>
				Effect.gen(function* () {
					counts.checks += 1
					for (const resource of Rec.values(resources)) {
						yield* resource
					}
				}),
			oracle: planted,
			kept: [],
			kills: []
		})
	}
}

/**
 * Where a case meets a need's failure: taking a need its property opened (a clone of a template missing on its member),
 * or opening a need in its check itself.
 */
export const CASE_NEED_FAILURES = ["its take", "a need its check opens"] as const

type CaseNeedFailure = (typeof CASE_NEED_FAILURES)[number]

export const caseNeedFailures: Gen<CaseNeedFailure> = (source) =>
	source.draw(element(CASE_NEED_FAILURES))

/** How a property checks its cases: one at a time, or a batch at a time in one check. */
export const CHECKINGS = ["one at a time", "a batch at a time"] as const

type Checking = (typeof CHECKINGS)[number]

export const checkings: Gen<Checking> = (source) => source.draw(element(CHECKINGS))

/** The key of the need that fails the cases reaching it. */
export const FAILING_NEED = "failing"

/** The message the failing need fails a case with. */
export const FAILED_CASE = "the drawn need failed the case"

/** How many times an inner search's cases reached the failing need. */
type Reaches = { reached: number }

/** The failing need's failure, met by a case: counted in `counts`. */
const failingIn = (counts: Reaches): Effect.Effect<never, NeedFailed> =>
	Effect.suspend(() => {
		counts.reached += 1
		return Effect.fail(NeedFailed.make({ need: FAILING_NEED, message: FAILED_CASE }))
	})

/** The needs of an inner search whose cases meet a need's failure: the failing need alone. */
type FailingNeeds = Readonly<{ failing: Need<never> }>

/** The failing need: it opens, and its every take fails the case taking it, counted in `counts`. */
const failingTake = (counts: Reaches): FailingNeeds => ({
	failing: {
		key: FAILING_NEED,
		budget: plantedBudget,
		runNeeds: [],
		open: Effect.succeed(failingIn(counts))
	}
})

/** An inner search's cases: one of 0..9, beside a whole number up to 2^30, room a shrink would spend candidates on. */
const roomy = followed(int(0, 9), () => int(0, 2 ** 30))

/** Where an inner search's case meets the failing need's failure, as `failure` says. */
const failingOf = (
	failure: CaseNeedFailure,
	counts: Reaches,
	resources: Resources<FailingNeeds>
): Effect.Effect<void, NeedFailed, Scope.Scope> => {
	switch (failure) {
		case "its take":
			return Effect.asVoid(resources.failing)
		case "a need its check opens":
			return failingIn(counts)
	}
}

/**
 * An inner search over 0..9, each case beside a whole number up to 2^30 of its own, room a shrink would spend
 * candidates on, whose every case meets the failing need's failure where `failure` says, checked as `checking` says (a batch of
 * four meeting it once); and its counts.
 */
export const failingInCases = (
	failure: CaseNeedFailure,
	checking: Checking
): Readonly<{ counts: Reaches; property: Property }> => {
	const counts: Reaches = { reached: 0 }
	const needs = failingTake(counts)
	switch (checking) {
		case "one at a time":
			return {
				counts,
				property: property.explore(roomy, {
					needs,
					situations: [],
					check: (resources) => () => failingOf(failure, counts, resources),
					oracle: planted,
					kept: [],
					kills: []
				})
			}
		case "a batch at a time":
			return {
				counts,
				property: property.batched(roomy, {
					needs,
					situations: [],
					window: 4,
					batches: 1,
					checkAll: (resources) => (cases) =>
						Effect.as(
							failingOf(failure, counts, resources),
							Arr.map(cases, () => Effect.void)
						),
					oracle: planted,
					kept: [],
					kills: []
				})
			}
	}
}

/**
 * An inner search over 0..9, each case beside a whole number up to 2^30 of its own, whose property fails when that
 * number is `threshold` or more, a failure a shrink lowers toward the threshold; from its failing case after the first `good` on, a case takes
 * the failing need first, as every clone fails once a template goes missing mid-run; its counts; and how many of its
 * cases failed (`failures`). A shrink that is minimal before it runs `good` failing candidates, its first failing case
 * at the threshold already, never reaches the need.
 */
export const failingMidShrink = (
	threshold: number,
	good: number
): Readonly<{ counts: Reaches; failures: () => number; property: Property }> => {
	const counts: Reaches = { reached: 0 }
	let failures = 0
	return {
		counts,
		failures: () => failures,
		property: property.explore(roomy, {
			needs: failingTake(counts),
			situations: [],
			check:
				(resources) =>
				([, drawn]) =>
					Effect.suspend(() => {
						if (drawn < threshold) {
							return Effect.void
						}
						failures += 1
						return failures > good ? Effect.asVoid(resources.failing) : Effect.die("drew too much")
					}),
			oracle: planted,
			kept: [],
			kills: []
		})
	}
}

/** A need slower to open than the case deadline: the deadline, and the open, three to eight deadlines long. */
type SlowOpen = Readonly<{ deadline: number; openMillis: number }>

export const slowOpens: Gen<SlowOpen> = (source) => {
	const deadline = source.draw(int(10, 50))
	return { deadline, openMillis: source.draw(int(3 * deadline, 8 * deadline)) }
}

/** The need keys a holdings history draws from. */
const HELD_KEYS = ["k0", "k1", "k2", "k3"] as const

/** One step of a holdings history: a property readied with its needs' keys, or a property retired. */
type HoldingStep =
	| Readonly<{ kind: "readied"; property: string; keys: ReadonlyArray<string> }>
	| Readonly<{ kind: "retired"; property: string }>

/**
 * Histories of up to six properties on one process: each readied once with one to three of four need keys, some
 * retired later, in a drawn order.
 */
export const holdingHistories: Gen<ReadonlyArray<HoldingStep>> = (source) => {
	const count = source.draw(int(1, 6))
	const keysOf = Array.from({ length: count }, () =>
		Arr.dedupe(
			Array.from({ length: source.draw(int(1, 3)) }, () => source.draw(element(HELD_KEYS)))
		)
	)
	const steps: Array<HoldingStep> = []
	const unreadied = Array.from({ length: count }, (_, at) => at)
	const live: Array<number> = []
	while (unreadied.length > 0 || live.length > 0) {
		const readying = unreadied.length > 0 && (live.length === 0 || source.draw(int(0, 1)) === 0)
		if (readying) {
			const [at] = unreadied.splice(source.draw(int(0, unreadied.length - 1)), 1)
			if (at !== undefined) {
				steps.push({ kind: "readied", property: `p${at}`, keys: keysOf[at] ?? [] })
				live.push(at)
			}
			continue
		}
		const [at] = live.splice(source.draw(int(0, live.length - 1)), 1)
		if (at !== undefined && source.draw(int(0, 3)) > 0) {
			steps.push({ kind: "retired", property: `p${at}` })
		}
	}
	return steps
}

/**
 * The keys a retirement at `at` of a history releases, recounted from the history: the retired property's keys that no
 * property readied before it and not retired before it uses.
 */
export const releasedAt = (
	history: ReadonlyArray<HoldingStep>,
	at: number
): ReadonlyArray<string> => {
	const step = history[at]
	if (step?.kind !== "retired") {
		return []
	}
	const before = Arr.take(history, at)
	const keysOf = (named: string) =>
		Arr.flatMap(before, (earlier) =>
			earlier.kind === "readied" && earlier.property === named ? earlier.keys : []
		)
	const retired = new Set(
		Arr.flatMap(before, (earlier) => (earlier.kind === "retired" ? [earlier.property] : []))
	)
	const live = Arr.flatMap(before, (earlier) =>
		earlier.kind === "readied" &&
		earlier.property !== step.property &&
		!retired.has(earlier.property)
			? [earlier.property]
			: []
	)
	return Arr.filter(
		keysOf(step.property),
		(key) => !Arr.some(live, (other) => Arr.contains(keysOf(other), key))
	)
}

/** What a released need counted: its opens and the releases of what each open acquired. */
type HeldCounts = { opens: number; releases: number }

/** A need of key `key` whose open acquires one resource in the need's scope, counted in `counts`. */
const countedNeed = (key: string, counts: HeldCounts): Need<number> => ({
	key,
	budget: plantedBudget,
	runNeeds: [],
	open: Effect.map(
		Effect.acquireRelease(
			Effect.sync(() => {
				counts.opens += 1
				return counts.opens
			}),
			() =>
				Effect.sync(() => {
					counts.releases += 1
				})
		),
		(opened) => Effect.succeed(opened)
	)
})

/**
 * The context a need of this process opens in, as a worker of one keeps it: `scope` (a case's) with the platform, worker
 * 0 of 1, this package's module closures and a lease of its own, held in that scope.
 */
const processNeedContext = Effect.gen(function* () {
	const scope = yield* Scope.Scope
	const platform = yield* Effect.context<NodeServices.NodeServices>()
	const closures = yield* moduleClosureAt(process.cwd(), Option.none())
	return platform.pipe(
		Context.add(WorkerIndex, { index: 0, workers: 1 }),
		Context.add(ModuleClosure, closures),
		Context.add(RunValues, runValuesOf([])),
		Context.add(Scope.Scope, scope)
	)
})

/** A need cache of this process, its needs opening in its context (processNeedContext). */
const processNeedCache = Effect.flatMap(processNeedContext, (context) =>
	needCacheOf(Effect.succeed(context), needStallMillis)
)

/** An open, released and opened again need's counts after each release, from `cycles` cycles. */
export const cycledReleases = (cycles: number, kept: number) =>
	Effect.gen(function* () {
		const cache = yield* processNeedCache
		const cycled: HeldCounts = { opens: 0, releases: 0 }
		const others: HeldCounts = { opens: 0, releases: 0 }
		const keptNeeds = Array.from({ length: kept }, (_, at) => countedNeed(`kept${at}`, others))
		for (const need of keptNeeds) {
			yield* Effect.ignore(cache.opened([need]))
		}
		const after: Array<Readonly<{ opens: number; releases: number; others: number }>> = []
		for (let cycle = 0; cycle < cycles; cycle += 1) {
			yield* Effect.ignore(cache.opened([countedNeed("cycled", cycled)]))
			yield* cache.release(["cycled"])
			after.push({ opens: cycled.opens, releases: cycled.releases, others: others.releases })
		}
		return { after, kept: Option.some(others.opens) }
	})

/**
 * Where a need's open ends before it opens: a release overtakes it while its process's services build, or inside its own
 * open, past what it acquired first; or it fails there; or it opens, every acquire made, over its budget, which its
 * group's judge reads as it ends (runner/opening.ts judgedGroup).
 */
const OPEN_ENDS = [
	"released while its services build",
	"released inside its open",
	"failed inside its open",
	"over its budget as it ends"
] as const

type OpenEnd = (typeof OPEN_ENDS)[number]

/** Every way a need's open ends before it opens (OpenEnd). */
export const openEnds: Gen<OpenEnd> = element(OPEN_ENDS)

/** The key of the need whose open ends before it opens. */
const ENDED_KEY = "ended early"

/**
 * The budget (ms of CPU) of a need whose open ends over it: a need that spends twice it on its main thread, which it
 * holds, so its judge's timer, which reads it first at its beginning plus this of wall time, never reads it before its
 * open ends.
 */
const OVERSPENT_BUDGET = 20

/**
 * `millis` of this thread's CPU, the main thread held until they are spent (cpu.ts threadCpuNow): what a group's judge
 * charges the open that spends them (cpu.ts forkCharged), whatever the process's other threads spend beside it. Spent
 * as the process's CPU, the 40 ms of an open on a fresh worker were less than its budget of 20 ms on its own thread,
 * the rest its process's other threads', and the open opened (lane STARTER, 2026-12-26: this property run alone, red
 * in each of 5 runs, 2 of them at 56725af, and its two kills unjudged in a census).
 */
const heldSpending = (millis: number): Effect.Effect<void> =>
	Effect.asVoid(
		Effect.sync(() => {
			const until = threadCpuNow() + millis
			let spins = 0
			while (threadCpuNow() < until) {
				spins += 1
			}
			return spins
		})
	)

/**
 * A need of process cache whose open ends as `end` says (OpenEnd), its property's ask given up as a refused property's
 * is; then, for a release, the need asked again and released, so the cache settles: what the first open left behind,
 * the resources it acquired after its end and the resources of its key still held.
 */
export const openEndedEarly = (end: OpenEnd) =>
	Effect.gen(function* () {
		const context = yield* processNeedContext
		const gate = yield* Deferred.make<void>()
		const reached = yield* Deferred.make<void>()
		const counts = { acquired: 0, released: 0 }
		const acquire = Effect.acquireRelease(
			Effect.sync(() => {
				counts.acquired += 1
			}),
			() =>
				Effect.sync(() => {
					counts.released += 1
				})
		)
		const waited = reached.pipe(
			Deferred.succeed<void>(undefined),
			Effect.andThen(Deferred.await(gate))
		)
		const cache = yield* needCacheOf(
			end === "released while its services build"
				? Effect.as(waited, context)
				: Effect.succeed(context),
			needStallMillis
		)
		const inside = end === "released while its services build" ? Effect.void : waited
		const need = (opening: Effect.Effect<void, NeedFailed>): Need<void> => ({
			key: ENDED_KEY,
			budget: plantedBudget,
			runNeeds: [],
			open: Effect.andThen(acquire, Effect.andThen(opening, Effect.as(acquire, Effect.void)))
		})
		if (end === "failed inside its open") {
			yield* Effect.exit(
				cache.opened([
					NeedFailed.make({ need: ENDED_KEY, message: "planted" }).pipe(Effect.fail, need)
				])
			)
			return { acquiredAfter: 0, held: counts.acquired - counts.released }
		}
		if (end === "over its budget as it ends") {
			yield* Effect.exit(
				cache.opened([{ ...need(heldSpending(2 * OVERSPENT_BUDGET)), budget: OVERSPENT_BUDGET }])
			)
			return { acquiredAfter: 0, held: counts.acquired - counts.released }
		}
		const asking = yield* cache.opened([need(inside)]).pipe(Effect.exit, Effect.forkChild)
		yield* Deferred.await(reached)
		yield* Fiber.interrupt(asking)
		yield* cache.release([ENDED_KEY])
		const acquiredBefore = counts.acquired
		yield* Deferred.succeed(gate, undefined)
		yield* Effect.exit(cache.opened([need(Effect.void)]))
		const acquiredAfter = counts.acquired - acquiredBefore - 2
		yield* cache.release([ENDED_KEY])
		return { acquiredAfter, held: counts.acquired - counts.released }
	})

/**
 * How a case takes a need's resource twice: first inside a scope of its own that closes before the second take, or on
 * two fibers at once, the first interrupted while its take runs.
 */
const TAKES = [
	"first inside an inner scope",
	"on two fibers, the first interrupted mid-take"
] as const

type Take = (typeof TAKES)[number]

export const takes: Gen<Take> = element(TAKES)

/** A resource a case took: whether its release ran. */
type Taken = { released: boolean }

/**
 * What a taking search counted: the checks it ran, the resources their takes acquired and released, and the checks
 * that ended holding the resource they took.
 */
type TakeCounts = { checks: number; acquired: number; released: number; held: number }

/**
 * The needs of a taking search: one need, whose every take acquires a resource of its own in the taker's scope, then
 * yields once before it gives it.
 */
type TakenNeeds = Readonly<{ taken: Need<Taken> }>

/** The taken need, its acquisitions and releases counted in `counts`. */
const takenNeeds = (counts: TakeCounts): TakenNeeds => ({
	taken: {
		key: "taken",
		budget: plantedBudget,
		runNeeds: [],
		open: Effect.acquireRelease(
			Effect.sync((): Taken => {
				counts.acquired += 1
				return { released: false }
			}),
			(taken) =>
				Effect.sync(() => {
					taken.released = true
					counts.released += 1
				})
		).pipe(
			Effect.tap(() => Effect.yieldNow),
			Effect.succeed
		)
	}
})

/** A check's two takes of the taken need, as `take` says: the resource the second gave. */
const takenAs = (
	take: Take,
	resources: Resources<TakenNeeds>
): Effect.Effect<Taken, NeedFailed> => {
	switch (take) {
		case "first inside an inner scope":
			return resources.taken.pipe(Effect.scoped, Effect.andThen(resources.taken))
		case "on two fibers, the first interrupted mid-take":
			return Effect.gen(function* () {
				const first = yield* Effect.forkChild(resources.taken, { startImmediately: true })
				const second = yield* Effect.forkChild(resources.taken, { startImmediately: true })
				yield* Fiber.interrupt(first)
				return yield* Fiber.join(second)
			})
	}
}

/** A check that takes the taken need as `take` says, counted: the check, and whether it ended holding the resource. */
const checkedTaking = (take: Take, counts: TakeCounts, resources: Resources<TakenNeeds>) =>
	Effect.gen(function* () {
		counts.checks += 1
		const taken = yield* takenAs(take, resources)
		counts.held += taken.released ? 0 : 1
	})

/**
 * An inner search over 0..9 whose property takes the taken need twice as `take` says, checked as `checking` says (a
 * batch of four taking it once); and its counts.
 */
export const takingAs = (
	take: Take,
	checking: Checking
): Readonly<{ counts: TakeCounts; property: Property }> => {
	const counts: TakeCounts = { checks: 0, acquired: 0, released: 0, held: 0 }
	const needs = takenNeeds(counts)
	switch (checking) {
		case "one at a time":
			return {
				counts,
				property: property.explore(int(0, 9), {
					needs,
					situations: [],
					check: (resources) => () => checkedTaking(take, counts, resources),
					oracle: planted,
					kept: [],
					kills: []
				})
			}
		case "a batch at a time":
			return {
				counts,
				property: property.batched(int(0, 9), {
					needs,
					situations: [],
					window: 4,
					batches: 1,
					checkAll: (resources) => (cases) =>
						Effect.as(
							checkedTaking(take, counts, resources),
							Arr.map(cases, () => Effect.void)
						),
					oracle: planted,
					kept: [],
					kills: []
				})
			}
	}
}

/** How long a hung verdict's cleanup runs: within the hung-cleanup grace, which its case waits for, or past it. */
const CLEANUPS = ["within the grace", "past the grace"] as const

type Cleanup = (typeof CLEANUPS)[number]

export const cleanups: Gen<Cleanup> = element(CLEANUPS)

/** The milliseconds a hung verdict's cleanup of each length runs on the live clock. */
const cleanupMillis = (cleanup: Cleanup): number => {
	switch (cleanup) {
		case "within the grace":
			return 100
		case "past the grace":
			return graceMillis + 500
	}
}

/**
 * What a batch-holding search counted: the resources its batches took and released, the cleanups its hung verdicts
 * ran, and the cleanups that ended with their batch's resource still held.
 */
type BatchHoldCounts = {
	acquired: number
	released: number
	cleanups: number
	heldThroughCleanup: number
}

/**
 * An inner batched search over 0..9, four cases a batch, whose check takes one resource for its batch and gives its
 * first case a verdict that never ends, whose cleanup, once the verdict is stopped as hung, runs as `cleanup` says
 * before it reads whether the batch's resource is still held; and its counts.
 */
export const holdingThroughCleanup = (
	cleanup: Cleanup
): Readonly<{ counts: BatchHoldCounts; property: Property }> => {
	const counts: BatchHoldCounts = { acquired: 0, released: 0, cleanups: 0, heldThroughCleanup: 0 }
	const held: Need<Taken> = {
		key: "held through cleanup",
		budget: plantedBudget,
		runNeeds: [],
		open: Effect.succeed(
			Effect.acquireRelease(
				Effect.sync((): Taken => {
					counts.acquired += 1
					return { released: false }
				}),
				(taken) =>
					Effect.sync(() => {
						taken.released = true
						counts.released += 1
					})
			)
		)
	}
	const stuck = (taken: Taken): Effect.Effect<void> =>
		Effect.onInterrupt(Effect.never, () =>
			Duration.millis(cleanupMillis(cleanup)).pipe(
				liveSleep,
				Effect.andThen(
					Effect.sync(() => {
						counts.cleanups += 1
						counts.heldThroughCleanup += taken.released ? 0 : 1
					})
				)
			)
		)
	return {
		counts,
		property: property.batched(int(0, 9), {
			needs: { held },
			situations: [],
			window: 4,
			batches: 1,
			checkAll: (resources) => (cases) =>
				Effect.map(resources.held, (taken) =>
					Arr.map(cases, (_, at) => (at === 0 ? stuck(taken) : Effect.void))
				),
			oracle: planted,
			kept: [],
			kills: []
		})
	}
}

/** The members of the choice an inner search of `choosing` needs. */
export const CHOICE_MEMBERS = ["first", "second", "third"] as const

type ChoiceMember = (typeof CHOICE_MEMBERS)[number]

/** The members every case of a `choosing` search takes: any of them, none among them, all three. */
export const takenMembers: Gen<ReadonlyArray<ChoiceMember>> = subarray(CHOICE_MEMBERS)

/** A choice member's template: never built, as its need (choosing) counts its open and touches no cluster. */
const unbuilt = (member: ChoiceMember): DatabaseTemplate =>
	Template.database({
		declaredIn: import.meta,
		name: `choice ${member}`,
		content: { member },
		from: Template.cluster,
		budget: plantedBudget,
		build: () => Effect.void
	})

/**
 * An inner search over 0..9 whose property's needs are one choice (resources/database.ts Database.oneOf) over three
 * templates, each member's need counting its opens under the member's name and taking nothing of a cluster, and whose
 * every case takes the members `taken` names, each twice; and the opens of each member.
 */
export const choosing = (
	taken: ReadonlyArray<ChoiceMember>
): Readonly<{ opens: Record<ChoiceMember, number>; property: Property }> => {
	const opens: Record<ChoiceMember, number> = { first: 0, second: 0, third: 0 }
	const templates: Readonly<Record<ChoiceMember, DatabaseTemplate>> = {
		first: unbuilt("first"),
		second: unbuilt("second"),
		third: unbuilt("third")
	}
	const needs = Database.oneOf(templates, (template) => ({
		key: `choosing ${template.name}`,
		template,
		budget: template.budget,
		runNeeds: [],
		open: Effect.sync(() => {
			const member = Arr.findFirst(CHOICE_MEMBERS, (name) => templates[name] === template)
			if (Option.isSome(member)) {
				opens[member.value] += 1
			}
			return Effect.void
		})
	}))
	return {
		opens,
		property: property.explore(int(0, 9), {
			needs,
			situations: [],
			check: (resources) => () =>
				Effect.forEach([...taken, ...taken], (member) => resources[member], { discard: true }),
			oracle: planted,
			kept: [],
			kills: []
		})
	}
}

/**
 * How a planted case's check ends in a process that stays quiet (endingProperty; runner/work.ts quietSince): at once,
 * its effect running to its end synchronously; once it has yielded to the scheduler; once it has yielded as many times
 * as its guard gives a quiet case turns to end in (runner/limits.ts yieldGraceTurns); or once more than that, so its
 * guard reads its work.
 */
const QUIET_ENDS = [
	"synchronously",
	"after a yield",
	"after as many yields as its guard waits",
	"after one yield more than its guard waits"
] as const

/** A way a planted case ends in a process that stays quiet (QUIET_ENDS). */
type QuietEnd = (typeof QUIET_ENDS)[number]

/** Every way a planted case ends in a process that stays quiet (QuietEnd). */
export const quietEnds: Gen<QuietEnd> = element(QUIET_ENDS)

/**
 * How a planted case's check ends having done what its process's own counters hold not all of, or more than its guard
 * clears unread (endingProperty): a child started before its one yield, or after it; its deadline's CPU spent before
 * it; its thread held, spending nothing, past the moment its guard first reads on its timer, between two yields; or a
 * thread of a property's started and ended after its one yield.
 */
const UNQUIET_ENDS = [
	"after starting a child and a yield",
	"after a yield and starting a child",
	"after spending its deadline's CPU and a yield",
	"after a yield, its thread held past its deadline and a yield",
	"after a yield and a thread of a property's started and ended"
] as const

/** Every way a planted case's check ends (endingProperty). */
const CASE_ENDS = [...QUIET_ENDS, ...UNQUIET_ENDS] as const

/** A way a planted case's check ends (CASE_ENDS). */
type CaseEnd = (typeof CASE_ENDS)[number]

/**
 * The deadline of the planted cases that spend it or hold their thread past it (CaseEnd), in milliseconds: a test's own
 * planted work, short so the case costs little, and far under the watchdog's grace (live.ts watchdogGraceMillis), which
 * a case holding the thread that long never reaches.
 */
const SPENT_DEADLINE = 20

/** `count` yields to the scheduler, one after another. */
const yieldsOf = (count: number): Effect.Effect<void> =>
	count <= 0
		? Effect.void
		: Effect.andThen(
				Effect.yieldNow,
				Effect.suspend(() => yieldsOf(count - 1))
			)

/** A child of this process's, as Node's spawn gives it. */
type StartedChild = ReturnType<typeof unwatched.spawn>

/**
 * A child of this process's started and kept among `children`, one that holds nothing and runs until it is killed
 * (childEnded): a `tail` following a file nothing writes, by Node's spawn as it was before the guard wrapped it
 * (runner/observe.ts unwatched), so only the work's own ledger hears of it. It outlives its search, so none of the
 * search's reads is its exit's: the ledger reads the process's stat once for each child it waits for (runner/work.ts
 * ReapedLedger), whether or not any guard reads any work.
 */
const childStarted = (children: Array<StartedChild>) =>
	Effect.sync(() => {
		children.push(unwatched.spawn("tail", ["-f", "/dev/null"], { stdio: "ignore" }))
	})

/** `child` killed, its exit awaited: one that had ended already is waited for no longer. */
const childEnded = (child: StartedChild): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		if (child.exitCode !== null || child.signalCode !== null) {
			resume(Effect.void)
			return
		}
		child.once("exit", () => {
			resume(Effect.void)
		})
		child.kill("SIGKILL")
	})

/** This process's CPU moved by SPENT_DEADLINE (runner/work.ts ownCpu, what a guard reads without a file), held to it. */
const deadlineSpent = Effect.sync(() => {
	const until = ownCpu() + SPENT_DEADLINE
	let spins = 0
	while (ownCpu() < until) {
		spins += 1
	}
	return spins
})

/**
 * This thread held for twice SPENT_DEADLINE of wall time, spending nothing: a wait on a cell no one wakes, which ends
 * at its timeout and no sooner, so a guard whose turn comes after it is past the moment it first reads on its timer.
 */
const threadHeldPastDeadline = Effect.sync(() => {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2 * SPENT_DEADLINE)
})

/**
 * A thread of a property's started and ended, as the guard hears of one (runner/observe.ts threadStarted, what an
 * isolate tells it of its own thread): the two registrations alone, no thread made, since a thread's own start and end
 * come at no turn a test can name.
 */
const threadStartedAndEnded = Effect.sync(() => {
	const ended = threadStarted()
	ended()
})

/** What a planted case's check does to end as `end` says (CaseEnd), the children it starts kept among `children`. */
const endingBy = (end: CaseEnd, children: Array<StartedChild>): Effect.Effect<void> => {
	switch (end) {
		case "synchronously":
			return Effect.void
		case "after a yield":
			return Effect.yieldNow
		case "after as many yields as its guard waits":
			return yieldsOf(yieldGraceTurns)
		case "after one yield more than its guard waits":
			return yieldsOf(yieldGraceTurns + 1)
		case "after starting a child and a yield":
			return Effect.andThen(childStarted(children), Effect.yieldNow)
		case "after a yield and starting a child":
			return Effect.andThen(Effect.yieldNow, childStarted(children))
		case "after spending its deadline's CPU and a yield":
			return Effect.andThen(deadlineSpent, Effect.yieldNow)
		case "after a yield, its thread held past its deadline and a yield":
			return Effect.yieldNow.pipe(
				Effect.andThen(threadHeldPastDeadline),
				Effect.andThen(Effect.yieldNow)
			)
		case "after a yield and a thread of a property's started and ended":
			return Effect.andThen(Effect.yieldNow, threadStartedAndEnded)
	}
}

/**
 * A planted property of `cases` cases, each one's check ending as `end` says (CaseEnd) and reading nothing, the
 * children its cases start kept among `children`.
 */
const endingProperty = (end: CaseEnd, cases: number, children: Array<StartedChild>): Property =>
	property.exhaust(finite(int(1, cases)), {
		box: `${String(cases)} cases that end ${end}`,
		needs: {},
		situations: [],
		check: () => () => endingBy(end, children),
		oracle: planted,
		kept: [],
		kills: []
	})

/**
 * The run of an inline search of planted cases that end as `end` says: a full run at the runner's own limits, the
 * cases that spend their deadline's CPU or hold their thread past it under a deadline of SPENT_DEADLINE.
 */
const endingRun = (end: CaseEnd): InnerRun => {
	const run = fullRun(`work-reads/${end}`, 0)
	return end === "after spending its deadline's CPU and a yield" ||
		end === "after a yield, its thread held past its deadline and a yield"
		? { ...run, limits: { ...runnerLimits, deadline: SPENT_DEADLINE } }
		: run
}

/**
 * The files, directories and links the guards' readings of works read (runner/backends.ts guardReads) over an inline
 * search of `cases` planted cases that end as `end` says, counted before the children its cases started are ended
 * (childEnded), each one's exit awaited so no later search counts it.
 */
const workReadsOver = (end: CaseEnd, cases: number) =>
	Effect.gen(function* () {
		const children: Array<StartedChild> = []
		const before = guardReads()
		yield* searchedAt(endingProperty(end, cases, children), endingRun(end))
		const reads = guardReads() - before
		yield* Effect.forEach(children, childEnded, { discard: true })
		return reads
	})

/** A count of the program's (readsOver): a whole number. */
const Whole = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/**
 * What the program holds open while it measures (heldWhile): nothing more; `count` descriptors more, this module's own
 * file opened `count` times, so a guard that walked the process's descriptors for its sockets would read `count` links
 * more at each read case's first refresh; a client of no backend, a socket connected to a listener of the program's own
 * at a PostgreSQL socket's path, whose peer no postmaster's child holds, as a client of another user's server's, or of
 * a server stopped since, is, told before the search by a guard's reading awaited to its end; such a client no reading
 * has told; or an isolate's thread, running (resources/isolate.ts isolateOpened), which runs none of the cases.
 */
const Holding = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("nothing more") }),
	Schema.Struct({
		kind: Schema.Literal("descriptors"),
		count: Schema.Int.check(Schema.isGreaterThan(0))
	}),
	Schema.Struct({ kind: Schema.Literal("a client of no backend") }),
	Schema.Struct({ kind: Schema.Literal("a client of no backend no reading has told") }),
	Schema.Struct({ kind: Schema.Literal("an isolate's thread") })
])

/** What the program holds open while it measures (Holding). */
type Holding = typeof Holding.Type

/**
 * `count` descriptors more open in this process (Holding `descriptors`): this module's own file opened `count` times,
 * closed with the scope.
 */
const descriptorsHeld = (count: number): Effect.Effect<void, never, Scope.Scope> =>
	Effect.asVoid(
		Effect.acquireRelease(
			Effect.sync(() =>
				Array.from({ length: count }, () =>
					process.getBuiltinModule("node:fs").openSync(import.meta.filename, "r")
				)
			),
			(descriptors) =>
				Effect.sync(() => {
					for (const descriptor of descriptors) {
						process.getBuiltinModule("node:fs").closeSync(descriptor)
					}
				})
		)
	)

/** Node's sockets, as the process holds them. */
const net = process.getBuiltinModule("node:net")

/** A socket of this process's, as node:net makes it. */
type NetSocket = InstanceType<typeof net.Socket>

/**
 * A client of no backend as the program holds it (clientOfNoBackendConnected): the directory it made, the listener at
 * its PostgreSQL socket's path (`socket`), the client connected to it and the listener's end of that connection.
 */
type NoBackendClient = Readonly<{
	directory: string
	socket: string
	server: ReturnType<typeof net.createServer>
	client: NetSocket
	accepted: NetSocket
}>

/**
 * A client of no backend connected in this process and told by no reading yet (Holding `a client of no backend no
 * reading has told`), closed with the scope: a listener of its own at `.s.PGSQL.5432` in a directory it made, and a
 * socket connected to it, held once the listener has accepted it, so the kernel's table states its peer, bound to a
 * PostgreSQL socket's path and held by this process alone.
 *
 * @formatConstant PostgreSQL's Unix socket `<dir>/.s.PGSQL.<port>`, here at its default port, 5432
 */
const clientOfNoBackendConnected: Effect.Effect<void, never, Scope.Scope> = Effect.asVoid(
	Effect.acquireRelease(
		Effect.callback<NoBackendClient>((resume) => {
			const directory = process
				.getBuiltinModule("node:fs")
				.mkdtempSync(`${process.getBuiltinModule("node:os").tmpdir()}/pg-`)
			const socket = `${directory}/.s.PGSQL.5432`
			const server = net.createServer()
			const client = new net.Socket()
			let connected = false
			let accepted: NetSocket | undefined
			const ready = () => {
				if (connected && accepted !== undefined) {
					resume(Effect.succeed({ directory, socket, server, client, accepted }))
				}
			}
			server.once("connection", (peer) => {
				accepted = peer
				ready()
			})
			server.listen(socket, () => {
				client.connect(socket, () => {
					connected = true
					ready()
				})
			})
		}),
		(held) =>
			Effect.sync(() => {
				held.client.destroy()
				held.accepted.destroy()
				held.server.close()
				process.getBuiltinModule("node:fs").rmSync(held.socket, { force: true })
				process.getBuiltinModule("node:fs").rmdirSync(held.directory)
			})
	)
)

/**
 * A client of no backend held open in this process (Holding `a client of no backend`), closed with the scope: one
 * connected (clientOfNoBackendConnected), then told by a guard's reading awaited to its end (runner/backends.ts
 * refreshBackends), as a guard makes one whose case outlives the socket table's reading, where the refresh of a case
 * that ends first is cut short at its end.
 */
const clientOfNoBackendHeld: Effect.Effect<void, never, Scope.Scope> = Effect.andThen(
	clientOfNoBackendConnected,
	refreshBackends("self", () => ["self"])
)

/**
 * An isolate's thread running in this process (Holding `an isolate's thread`), ended with the scope: the probes'
 * isolate opened (resources/isolate-entries.fixtures.ts), none of its entries run.
 */
const isolatesThreadHeld: Effect.Effect<void, never, Scope.Scope> = isolateOpened(
	probes.module,
	"node"
).pipe(Effect.asVoid, Effect.orDie)

/** What the program holds open while it measures (Holding), held with the scope. */
const heldWhile = (holding: Holding): Effect.Effect<void, never, Scope.Scope> => {
	switch (holding.kind) {
		case "nothing more":
			return Effect.void
		case "descriptors":
			return descriptorsHeld(holding.count)
		case "a client of no backend":
			return clientOfNoBackendHeld
		case "a client of no backend no reading has told":
			return clientOfNoBackendConnected
		case "an isolate's thread":
			return isolatesThreadHeld
	}
}

/**
 * A measure of the guards' reads (readsOver): an inline search of `cases` planted cases that end as `end` says
 * (CaseEnd), with what `holding` names held open in the process while it runs (heldWhile).
 */
const Measure = Schema.Struct({ cases: Whole, end: Schema.Literals(CASE_ENDS), holding: Holding })

/** A measure of the guards' reads (Measure). */
type Measure = typeof Measure.Type

/** The program's one argument: its two measures, in order. */
const Measures = Schema.fromJsonString(Schema.Struct({ first: Measure, second: Measure }))

/** What the program prints: the reads of its two measures, in order. */
const Reads = Schema.fromJsonString(Schema.Tuple([Whole, Whole]))

/**
 * How a planted case's process is not quiet as the case yields or as it ends, or the case not one its guard clears
 * unread (unquietMeasureOf).
 */
const UNQUIETS = [
	"a child the case started before its yield",
	"a child the case started after its yield",
	"its deadline's CPU spent before its yield",
	"its thread held past its deadline between two yields",
	"a thread of a property's started and ended after its yield",
	"a client of no backend no reading has told",
	"an isolate's thread running"
] as const

/** A way a planted case's process is not quiet (UNQUIETS). */
type Unquiet = (typeof UNQUIETS)[number]

/** Every way a planted case's process is not quiet (Unquiet). */
export const unquiets: Gen<Unquiet> = element(UNQUIETS)

/**
 * A measure of 16 planted cases that each yield and end within the turns their guard gives a quiet case, their process
 * not quiet, or the case not one to clear, as `unquiet` says.
 */
export const unquietMeasureOf = (unquiet: Unquiet): Measure => {
	switch (unquiet) {
		case "a child the case started before its yield":
			return {
				cases: 16,
				end: "after starting a child and a yield",
				holding: { kind: "nothing more" }
			}
		case "a child the case started after its yield":
			return {
				cases: 16,
				end: "after a yield and starting a child",
				holding: { kind: "nothing more" }
			}
		case "its deadline's CPU spent before its yield":
			return {
				cases: 16,
				end: "after spending its deadline's CPU and a yield",
				holding: { kind: "nothing more" }
			}
		case "its thread held past its deadline between two yields":
			return {
				cases: 16,
				end: "after a yield, its thread held past its deadline and a yield",
				holding: { kind: "nothing more" }
			}
		case "a thread of a property's started and ended after its yield":
			return {
				cases: 16,
				end: "after a yield and a thread of a property's started and ended",
				holding: { kind: "nothing more" }
			}
		case "a client of no backend no reading has told":
			return { cases: 16, end: "after a yield", holding: { kind: unquiet } }
		case "an isolate's thread running":
			return { cases: 16, end: "after a yield", holding: { kind: "an isolate's thread" } }
	}
}

/**
 * The reads of `first` and `second` (Measure), in order, in a process of their own: this module run from the checkout
 * at `checkout` (Checkout.dir, so a kill's mutant is what it loads), its guard installed as a worker's is
 * (runner/worker-entry.ts), after two searches of 8 cases its guard reads, which name the runtime's threads and read
 * what a process reads once. That process holds what it opened alone and nothing else guards there, where a worker's
 * reads are every guard's of it over whatever its earlier properties left open (case.test.ts
 * aCaseReadsNoneOfItsDescriptors). It is started by Node's spawn as it was before the worker's guard wrapped it
 * (runner/observe.ts unwatched), as blocking.fixtures.ts programRun's is, and killed when its case is interrupted.
 */
export const readsOver = (
	checkout: CheckoutDir,
	first: Measure,
	second: Measure
): Effect.Effect<readonly [number, number]> =>
	Effect.gen(function* () {
		const given = yield* Schema.encodeEffect(Measures)({ first, second })
		const run = yield* Effect.callback<Readonly<{ stdout: string; stderr: string }>>((resume) => {
			const child = unwatched.spawn(
				process.execPath,
				[...HARDENED_FLAGS, `${checkout}/src/runner/case.fixtures.ts`, given],
				{ stdio: ["ignore", "pipe", "pipe"] }
			)
			let stdout = ""
			let stderr = ""
			child.stdout.setEncoding("utf8")
			child.stderr.setEncoding("utf8")
			child.stdout.on("data", (chunk: string) => {
				stdout += chunk
			})
			child.stderr.on("data", (chunk: string) => {
				stderr += chunk
			})
			child.once("error", (cause) => {
				resume(Effect.die(cause))
			})
			child.once("close", () => {
				resume(Effect.succeed({ stdout, stderr }))
			})
			return Effect.sync(() => {
				child.kill("SIGKILL")
			})
		})
		return yield* Effect.mapError(
			Schema.decodeEffect(Reads)(Str.trim(run.stdout)),
			(error) => `the program printed no reads (${error.message}): ${run.stdout} ${run.stderr}`
		)
	}).pipe(Effect.orDie)

/** The reads of `measure`'s search (Measure), what it holds held through it. */
const measured = (measure: Measure) =>
	heldWhile(measure.holding).pipe(
		Effect.andThen(workReadsOver(measure.end, measure.cases)),
		Effect.scoped
	)

/**
 * The program (readsOver): its argument decoded (Measures), two searches of 8 planted cases that each yield once more
 * than their guard waits, so it reads them, then its two measures, one after the other (measured), their reads printed
 * (Reads).
 */
const measuredAsProgram = (given: unknown) =>
	Effect.gen(function* () {
		const { first, second } = yield* Schema.decodeUnknownEffect(Measures)(given)
		yield* workReadsOver("after one yield more than its guard waits", 8)
		yield* workReadsOver("after one yield more than its guard waits", 8)
		const firstReads = yield* measured(first)
		const secondReads = yield* measured(second)
		const printed = yield* Schema.encodeEffect(Reads)([firstReads, secondReads])
		yield* Console.log(printed)
	})

if (import.meta.main) {
	guardInstalled(() => undefined)
	await measuredAsProgram(process.argv[2]).pipe(
		Effect.scoped,
		Effect.provide(NodeServices.layer),
		Effect.runPromise
	)
}
