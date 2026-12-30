import type { NodeServices } from "@effect/platform-node/NodeServices"
import {
	Array as Arr,
	Brand,
	Effect,
	Formatter,
	Option,
	Record as Rec,
	Schema,
	type Scope
} from "effect"
import { CALL_COUNTING_KEY, type CallCounter, type Calls } from "#calls.ts"
import type {
	CommandName,
	NoCommands,
	ReactiveMix,
	StatefulMachine,
	StatefulSpec
} from "#commands.ts"
import { statefulExplore } from "#commands.ts"
import type { CoverageMode } from "#coverage.ts"
import { countAtMost } from "#enumerate.ts"
import type { Oracle } from "#explore.ts"
import {
	casesToTarget,
	type FiniteVocabulary,
	keyOf,
	type Pending,
	pendingAt,
	type Reached
} from "#features.ts"
import type { Aimed, FiniteSpace, Gen, Space, Steered } from "#gen.ts"
import type { Interleaved, InterleaveSpec } from "#interleave.ts"
import { interleaveExplore } from "#interleave.ts"
import type { TapeCase } from "#replay.ts"
import {
	type BatchCheck,
	batchesReadied,
	type Case,
	type CaseCheck,
	casesReadied,
	type Drawing,
	type Readying
} from "#runner/case.ts"
import { keptOf } from "#runner/keep.ts"
import { runnerLimits } from "#runner/limits.ts"
import type { SearchRun, Sense, Verdict } from "#runner/protocol.ts"
import {
	type Batching,
	exhaustSearch,
	exploreSearch,
	oneByOne,
	replay,
	type Searched
} from "#runner/search.ts"
import { type ModuleClosure, NeedFailed, RunValues, type WorkerIndex } from "#runner/services.ts"
import { boundedShrink } from "#shrink.ts"

export type { Aimed, Case, FiniteSpace, Oracle, Space, Steered }
export { ModuleClosure, NeedFailed, RunValues, WorkerIndex } from "#runner/services.ts"
export type { Dictionary } from "#dictionary.ts"
export type { CaseList } from "#gen.ts"

/**
 * A test is a value, not a callback. A test module exports properties and nothing else
 * (`export const x = property.explore({ ... })`), and the runner, which owns every search's state machine, evaluates
 * their cases on a pool of workers, one for every two CPUs of the run's allowance (testWorkers): the unit of parallelism is the case. Nothing in a property can ask
 * for serial execution (no concurrency, sequence, retry, hook or timeout field), its resources exist only through
 * `needs` and are per case, its space comes only from generators, its regressions are replay tokens and its bugs are
 * kept mutants it must kill.
 *
 * Identity is the module (its path from the package root), the export, and a family's key: a replay token names it.
 */

/** A property's identity: `<module path from the package root>#<export>`, then `/<key>` for a family's member. */
export type PropertyId = string & Brand.Brand<"PropertyId">

export const PropertyId = Brand.nominal<PropertyId>()

/**
 * A replay token: a property's identity and one case's tape and steering. Replay is by token only; a kept case is a
 * token.
 */
export type ReplayToken = string & Brand.Brand<"ReplayToken">

export const ReplayToken = Brand.nominal<ReplayToken>()

/**
 * The services every need may require, by name: the platform, and the services a repository's runner config provides
 * through its `layer` (a database cluster, a repository root), which the repository declares with a module augmentation
 * of this interface, one property per service:
 * `declare module "@bjornpagen/testing/property" { interface RunnerServices { cluster: Cluster } }`.
 */
export interface RunnerServices {
	readonly platform: NodeServices
	readonly worker: WorkerIndex
	readonly closures: ModuleClosure
	readonly runs: RunValues
}

/** What a need may require: the worker's scope and the runner's services. */
export type NeedContext = Scope.Scope | RunnerServices[keyof RunnerServices]

/**
 * A per-case resource. `open` runs once per worker, in the worker's scope, when the worker readies the first property
 * that needs it (needs with the same `key` share it): before that property's first case there and outside every case's
 * deadline, so a need that fails to open fails the property once, never a case. A property's needs open at once, judged
 * as one group of work: their process may spend the sum of their `budget`s in CPU, and its CPU must move over every
 * stall window of wall time outside declared waits (runner/limits.ts needStallMillis), or every need of the group still
 * opening fails, unopened; a need that opens alone is judged by its own budget. `budget` is the CPU, in milliseconds,
 * its open may spend: its owner's measured choice, stated at the need with its evidence, since only the owner knows
 * what its open does. It keeps warm what the need keeps warm (a pool of pre-cloned databases); the effect it returns
 * gives one case its resource in the case's scope, released when the case ends; a take that fails (NeedFailed) fails
 * the property once as well, unopened, never the case, and is never shrunk. `runNeeds` are the run needs its open reads
 * the values of (Need.overRun), which the runner opens once before it forks a worker; none for a need that reads none.
 * A shared mutable resource is unrepresentable: what is shared is immutable (a Template, a run need's value) and what a
 * case gets is its own.
 */
export type Need<A> = Readonly<{
	key: string
	budget: number
	runNeeds: ReadonlyArray<RunNeed<unknown>>
	open: Effect.Effect<Effect.Effect<A, NeedFailed, Scope.Scope>, NeedFailed, NeedContext>
}>

/**
 * What a run need's open may require: the run's scope, which what it makes (a build's directory, a server) lives in
 * until the run's pools have closed; the platform; and the closures of the package its workers run in (ModuleClosure:
 * a module's whole import closure's digest, the one the runner keys verdicts by), so an open that makes what a module
 * closure determines (a compile of a program's sources) records that digest and skips its work while the digest it
 * recorded stands: one make per distinct closure, never one per run.
 */
export type RunNeedContext = Scope.Scope | NodeServices | ModuleClosure

/**
 * A resource made once per run, for every worker of it: `open` runs ONCE, in the runner's own process, before it forks
 * any worker (runner/runs.ts), given the directory the run's workers run in (the package's directory in the checkout,
 * or a worker tree's under a mutant, which a mutant therefore reaches only on disk), within its `budget` of CPU and the
 * stall window; its value crosses to every worker as data, `value`'s JSON encoding, so no worker builds it or waits on
 * another that does. A need reads it through Need.overRun. One that fails to open, or whose value does not encode,
 * fails every need that reads it with its NeedFailed, unopened, never a case. Run needs of one key share one open.
 */
export type RunNeed<A> = Readonly<{
	key: string
	budget: number
	value: Schema.Codec<A, Schema.Json>
	open: (directory: string) => Effect.Effect<A, NeedFailed, RunNeedContext>
}>

/**
 * What a need over a run need states (Need.overRun): its key and budget, as any need's, and its open given the run
 * need's value.
 */
export type OverRun<R, A> = Readonly<{
	key: string
	budget: number
	open: (
		value: R
	) => Effect.Effect<Effect.Effect<A, NeedFailed, Scope.Scope>, NeedFailed, NeedContext>
}>

/**
 * The value of `run` on this process, as the runner sent it (RunValues), decoded by its schema: what the runner's open
 * gave, or the NeedFailed it failed with there.
 */
const runValueOf = <R>(run: RunNeed<R>): Effect.Effect<R, NeedFailed, RunValues> =>
	Effect.flatMap(
		RunValues.use((values) => values.encoded(run.key)),
		(encoded) =>
			Effect.mapError(Schema.decodeEffect(run.value)(encoded), (error) =>
				NeedFailed.make({
					need: run.key,
					message: `the value the runner sent does not decode: ${error.message}`
				})
			)
	)

/**
 * Needs as values: `Need.overRun(run, need)`, a need whose open reads the value of the run need `run`, which it
 * declares (runNeeds), so the runner opens `run` once before its workers start and each worker's open gets its value.
 */
export const Need = {
	overRun: <R, A>(run: RunNeed<R>, need: OverRun<R, A>): Need<A> => ({
		key: need.key,
		budget: need.budget,
		runNeeds: [run],
		open: Effect.flatMap(runValueOf(run), need.open)
	})
} as const

/** A property's needs, by the name its check reads each resource under. */
export type Needs = Readonly<Record<string, Need<unknown>>>

/**
 * The resources a case receives for its needs, by the name its check reads each under: each an effect that takes the
 * need's resource in the case's scope (a batched property's: its batch's) the first time the check yields it (`const db
 * = yield* resources.db`), whatever scope that yield is in and whichever of the check's fibers yields it, and gives the
 * same resource every later time, so a check takes only what it uses and holds it until the case ends.
 */
export type Resources<N extends Needs> = {
	readonly [K in keyof N]: Effect.Effect<NeedValue<N[K]>, NeedFailed>
}

/** The resource a need gives. */
export type NeedValue<X> = X extends Need<infer A> ? A : never

/** The run needs `needs` read the values of, each key once: what the runner opens before it forks their workers. */
export const runNeedsOf = (needs: ReadonlyArray<Needs>): ReadonlyArray<RunNeed<unknown>> =>
	Arr.dedupeWith(
		Arr.flatMap(needs, (each) => Arr.flatMap(Rec.values(each), (need) => need.runNeeds)),
		(one, other) => one.key === other.key
	)

/** What a check may require beyond its resources: the case's scope and the platform. */
export type CheckContext = Scope.Scope | NodeServices

/** Whether `N` holds a need that counts calls (calls.ts callCounting): `true` where one does. */
type CountsCalls<N extends Needs> = [Extract<N[keyof N], Need<Calls>>] extends [never]
	? false
	: true

/**
 * What a check of a property whose needs are `N` may require beyond CheckContext: the call counter (calls.ts
 * CallCounter) where its needs hold callCounting, so a check that counts calls states it in its needs, and the runner,
 * which reads its needs, runs it on workers that count them from their start; nothing otherwise.
 */
export type CountingContext<N extends Needs> = CountsCalls<N> extends true ? CallCounter : never

/**
 * One case's check: given the case's resources and its handle (notes, observations, measures), it checks the
 * property on one value of the space, which is the whole case: a check draws nothing (Case has no draw), so every
 * value it runs on is one its space enumerates and counts. Any failure falsifies the case but a need's (NeedFailed: a take of its resources,
 * or a need it opens itself), which fails its property once, unopened, and is never shrunk.
 */
export type Check<S, F extends string, N extends Needs, E> = (
	resources: Resources<N>,
	c: Case<F>
) => (value: S) => Effect.Effect<void, E, CheckContext | CountingContext<N>>

/** The day a kept case was kept, as YYYY-MM-DD. */
export type Since = `${number}-${number}-${number}`

/** A regression kept by its replay token, with why it is kept and since when. It replays before any stream. */
export type Kept = Readonly<{ token: ReplayToken; reason: string; since: Since }>

/**
 * A bug the property must catch, kept by value: `original` stands once in `file` (a path from the repository root) and
 * is replaced by `replacement`. With it applied, the property's witness cases (the floor, the steered phase, an
 * exhaustion's every case) must fail. Kills are gated; operator mutation is a measurement.
 */
export type Kill = Readonly<{ file: string; original: string; replacement: string; why: string }>

/** What every kind of property states. */
type Stated<S, F extends string, N extends Needs, E> = Readonly<{
	needs: N
	check: Check<S, F, N, E>
	oracle: Oracle
	kept: ReadonlyArray<Kept>
	kills: ReadonlyArray<Kill>
	/** How a case prints, when its structural form (derived from the value) is not the clearest. */
	show?: (value: S) => string
	/**
	 * How long one of its cases may run, in milliseconds, when the runner's case deadline (caseDeadlineMillis) is too
	 * short for its honest work, or so much longer than it that a case no guard of its own worker ends (a kill's, whose
	 * mutant stopped that guard) holds its trial many times what the honest case takes: a Limit, with the evidence of
	 * what its cases take. Without one, the runner's.
	 */
	caseDeadline?: number
}>

/**
 * The situations a property requires, each to be reached by a witness case (empty for none): an exhaustion's, whose
 * every case is one, as they are; a sampled search's beside its budget (RequiredSituations).
 */
export type Situations<F extends string> = Readonly<{ situations: ReadonlyArray<Reached<F>> }>

/**
 * What a sampled property states of its required situations, where its space does not state them (Situated): the
 * situations, and its own search budget, when the runner's (floorCases, steeredCases) is wrong for it; without one, the
 * runner's. An exhaustion states none: it has no floor stream and no steered phase, only its box's every case.
 */
export type RequiredSituations<F extends string> = Situations<F> & Readonly<{ budget?: Budget }>

/**
 * A property's own witness budget, plain counts: how many cases its floor stream runs (`floor`), and how many steered
 * cases its search may run while a required situation is unreached (`steered`). Both are fixed by the property's
 * identity, the same on every run seed. Its rotating stream states no count, running until its bound meets the
 * runner's target (features.ts rotatingRounds), unless each of its cases is long (a browser walk): then `rotating` is
 * the count it runs, `shrink` bounds its shrink in candidates, and `window` and `series` spread its cases over every
 * worker of the run (runner/limits.ts Limits). An aimed space states the steered count itself, one case per aim
 * (gen.ts Aimed), so its property's budget is its floor alone (Situated).
 *
 * Every budget is owned by its property's search, counts cases, and bounds one run of the property on any run seed
 * (its floor, its steered phase; its rotating stream runs to its bound): its owner, unit and scope, which its docs
 * do not restate. An override cites its evidence in the property's JSDoc (`@limitKind`, `@derivation`): the count its
 * suite stated before it was converted to a property, or a measurement of what its situations or its kills need.
 */
export type Budget = Readonly<{
	floor: number
	steered: number
	/** Exactly how many cases its rotating stream runs, where each is too long for the runner's target. */
	rotating?: number
	/** The most candidates a failing case's shrink runs, where a shrink to its end would run too many long cases. */
	shrink?: number
	/** How many cases its witnesses draw under one snapshot of what is pending and run at once, for the runner's window. */
	window?: number
	/** How many cases of a stream one worker is sent at once, where each is long beside its parent's answer. */
	series?: number
}>

/**
 * What a property states of its situations and its budget, by its space (`P`). Over an aimed space, its floor alone:
 * its situations are its aims' keys and its steered budget one case per aim (gen.ts Aimed), read off the space, so it
 * states neither and its budget's docs state only its floor. Over any other space, its required situations and,
 * when the runner's is wrong for it, its budget.
 */
export type Situated<P, F extends string> =
	P extends Readonly<{ kind: "aimed" }>
		? Readonly<{ budget?: Readonly<{ floor: number }> }>
		: RequiredSituations<F>

/**
 * The situations a property requires and the budget it runs under (Situated): an aimed space's aims' keys, in order,
 * and one steered case per aim beside its stated floor or the runner's; any other space's as stated.
 */
const situatedOf = <S, F extends string>(
	space: Space<S> | Aimed<S, F> | Steered<S, F>,
	stated: Readonly<{ situations?: ReadonlyArray<Reached<F>>; budget?: CitedBudget }>
): Readonly<{ situations: ReadonlyArray<Reached<F>>; budget: CitedBudget }> => {
	const { steered: _steered, ...floor }: CitedBudget = stated.budget ?? {}
	if (typeof space !== "function" && space.kind === "aimed") {
		return {
			situations: Arr.map(space.aims, ([situation]) => situation),
			budget: { ...floor, steered: space.aims.length }
		}
	}
	return {
		situations: stated.situations ?? [],
		budget: {
			...floor,
			...(stated.budget?.steered === undefined ? {} : { steered: stated.budget.steered })
		}
	}
}

/**
 * What a sampled search's steered phase perceives beyond its notes: V8's block coverage of the files whose path ends
 * with one of `blocks` (the code under test), so a case that runs a block or a count class no earlier case did is kept
 * as a seed. A guide only steers; it never decides a verdict.
 */
export type Guide = Readonly<{ blocks: Arr.NonEmptyReadonlyArray<string> }>

/**
 * The guide a property whose needs are `N` may state: none where its needs count calls, since a guided property's
 * workers count blocks, which cannot count calls, and no worker changes the mode it counts in (coverage.ts).
 */
export type GuideOf<N extends Needs> = CountsCalls<N> extends true ? never : Guide

/**
 * What a sampled search states beside its space: `property.explore(space, spec)`. `guide` steers its steered phase by
 * block coverage too; without one it steers by notes alone. The space is the constructor's first argument, so the
 * value type a check takes is inferred from it before the check is read.
 */
export type ExploreStated<S, F extends string, N extends Needs, E> = Stated<S, F, N, E> &
	Readonly<{ guide?: GuideOf<N> }>

/**
 * A sampled search with its space and its situations, as a harness that builds one states it (interleave.ts,
 * commands.ts): its check is the harness's own, which draws its schedule or its steps from the case as they run
 * (DrawingCase), where a property's check draws nothing.
 */
export type ExploreSpec<S, F extends string, N extends Needs, E> = Omit<
	ExploreStated<S, F, N, E>,
	"check"
> &
	Readonly<{
		check: CaseCheck<S, F, N, E>
		situations: ReadonlyArray<Reached<F>>
		budget?: CitedBudget
		space: Space<S> | Aimed<S, F> | Steered<S, F>
	}>

/**
 * What an exhaustion states beside its finite space: its situations, and the box it proves the property inside, in
 * words; no count of cases, since it runs its box's every case once, but how many of them one worker is sent at once
 * where each is long (Budget `series`), so a box of browser walks spreads over every worker from its first case. An
 * exhaustion has no steered phase, so `guide` steers nothing: it names the files its workers perceive the blocks of from before they load its module, as a check that
 * reads block coverage itself needs (sense.test.ts).
 */
export type ExhaustSpec<S, F extends string, N extends Needs, E> = Stated<S, F, N, E> &
	Situations<F> &
	Readonly<{ box: string; guide?: GuideOf<N>; budget?: Pick<Budget, "series"> }>

/**
 * What a property whose cases are checked a batch at a time states in place of a check: `checkAll`, which checks a
 * batch of cases in one evaluation (a type-tier batch checked in one compiler run), each case's own effect its verdict.
 */
type BatchStated<S, F extends string, N extends Needs, E> = Omit<Stated<S, F, N, E>, "check"> &
	Readonly<{
		checkAll: (
			resources: Resources<N>
		) => (
			cases: Arr.NonEmptyReadonlyArray<readonly [S, Case<F>]>
		) => Effect.Effect<ReadonlyArray<Effect.Effect<void, E>>, E, CheckContext | CountingContext<N>>
	}>

/**
 * What a batched property states beside its space: cases checked a batch at a time (BatchStated), still drawn, shrunk
 * alone and parallel across batches. `window` is how many cases its search draws under one snapshot of what is pending
 * and runs at once (the runner's steering window when that is more), a constant of the property, never of the machine,
 * so one seed draws the same cases at any width. `batches` is how many evaluations a window of them is checked in at
 * once, each of at most ⌈window / batches⌉ cases: where its cases run, never what they are, so a property may derive
 * it from the machine (a type tier's programs spread over its cores, each paying its compiler's fixed load).
 */
export type BatchedSpec<S, F extends string, N extends Needs, E> = BatchStated<S, F, N, E> &
	Readonly<{ window: number; batches: number }>

/**
 * What a batched exhaustion states beside its finite space: cases checked a batch at a time (BatchStated), its
 * situations and its box as an exhaustion's (ExhaustSpec), and `batchSize`, the most cases one evaluation checks: an
 * exhaustion draws no window, its box's every case sent in batches of that size.
 */
export type ExhaustBatchedSpec<S, F extends string, N extends Needs, E> = BatchStated<S, F, N, E> &
	Situations<F> &
	Readonly<{ box: string; batchSize: number }>

/**
 * The case a kept value is, as a replay token holds it: the steering it is drawn under and its tape's values (keep.ts
 * keptOf, under each steering the space aims by), or why none was found.
 */
export type Keeping =
	| Readonly<{ kind: "found"; replayed: TapeCase }>
	| Readonly<{ kind: "unfound"; why: string }>

/**
 * The case a space draws `target` from: unsteered first, then under each of `aims` (an aimed space's situations, by
 * place, each pending and aimed at), so a value only an aim draws is found with the steering that draws it.
 */
const keepingOf =
	<S, F extends string>(drawing: Drawing<S, F>, aims: ReadonlyArray<number>) =>
	(target: unknown): Keeping => {
		const unsteered = keptOf(drawing.spaceUnder(Option.none()), target)
		if (unsteered.kind === "found") {
			return {
				kind: "found",
				replayed: {
					kind: "tape",
					drawn: { kind: "unsteered" },
					values: Arr.fromIterable(unsteered.values)
				}
			}
		}
		for (const place of aims) {
			const kept = keptOf(
				drawing.spaceUnder(Option.some(pendingAt(drawing.situations, [place]))),
				target
			)
			if (kept.kind === "found") {
				return {
					kind: "found",
					replayed: {
						kind: "tape",
						drawn: { kind: "steered", pending: [place] },
						values: Arr.fromIterable(kept.values)
					}
				}
			}
		}
		return { kind: "unfound", why: unsteered.why }
	}

/**
 * The places among `situations` a kept value's case may be drawn steered toward: none for a plain space, those an aimed
 * space aims at, and every one for a steered space, which may read any of them.
 */
const aimPlacesOf = <S, F extends string>(
	space: Space<S> | Aimed<S, F> | Steered<S, F>,
	situations: ReadonlyArray<Reached<F>>
): ReadonlyArray<number> => {
	if (typeof space === "function") {
		return []
	}
	switch (space.kind) {
		case "aimed":
			return Arr.flatMap(situations, (situation, place) =>
				Arr.some(space.aims, ([aimed]) => keyOf(aimed) === keyOf(situation)) ? [place] : []
			)
		case "steered":
			return Arr.map(situations, (_situation, place) => place)
	}
}

/**
 * A sampled property whose space an exhaustion states better: its space holds `cases`, no more than the `least` cases
 * the fewest full run of it runs (its floor stream, and the rotating stream's opening round, casesToTarget(0, 0), which
 * no rotating stream runs fewer cases than), so every case of it, once each, is fewer cases than its sample, and a
 * proof where the sample is a chance. `toolchain-test load` refuses it (runner/load.ts exhaustibleRefusals): an
 * exhaustion is the one way to state a property over such a space.
 */
export type Exhaustible = Readonly<{ cases: number; least: number }>

/**
 * The fewest cases a full sampled run of a property runs when its floor stream runs `floor` cases: its floor, and the
 * rotating stream's opening round, casesToTarget(0, 0), which no rotating stream runs fewer cases than. A sampled space
 * of no more cases is one an exhaustion states (Exhaustible).
 */
export const leastOf = (floor: number): number => floor + casesToTarget(0, 0)

/** A property no exhaustion states: an exhaustion itself, or one whose cases are more than a space's draws. */
const noExhaustion = (): Option.Option<Exhaustible> => Option.none()

/**
 * Whether a sampled property over `space` under `budget` is Exhaustible: a plain space counted (enumerate.ts
 * countAtMost, which generates no more cases than the fewest run does); an aimed space when its space and its aims
 * together hold no more, every case it draws one of theirs; a steered space never, since what it draws is read of a
 * steering an exhaustion has none of.
 */
const exhaustibleOf =
	<S, F extends string>(space: Space<S> | Aimed<S, F> | Steered<S, F>, budget: CitedBudget) =>
	(): Option.Option<Exhaustible> => {
		const floor = budget.floor ?? runnerLimits.floor
		const least = budget.rotating === undefined ? leastOf(floor) : floor + budget.rotating
		const parts: ReadonlyArray<Gen<S>> =
			typeof space === "function"
				? [space]
				: space.kind === "aimed"
					? [space.space, ...Arr.map(space.aims, ([, aim]) => aim)]
					: []
		if (!Arr.isReadonlyArrayNonEmpty(parts)) {
			return Option.none()
		}
		let cases = 0
		for (const part of parts) {
			const counted = countAtMost(part, least - cases)
			if (Option.isNone(counted)) {
				return Option.none()
			}
			cases += counted.value
		}
		return Option.some({ cases, least })
	}

/** What kind of search a property is, as the report names it. */
export type PropertyKind = "explore" | "exhaust" | "batched" | "interleave" | "stateful"

/**
 * The search a property runs and how a process readies it to evaluate its cases (its needs opened first), every type it
 * was stated with erased into closures.
 */
type Made = Readonly<{
	kind: PropertyKind
	needs: Needs
	/** The situations it requires, each by its key: the count of proven minutes reads the cell one names (cells.ts). */
	situations: ReadonlyArray<string>
	guide: Sense
	oracle: Oracle
	kept: ReadonlyArray<Kept>
	kills: ReadonlyArray<Kill>
	search: (run: SearchRun) => Effect.Effect<Verdict>
	replay: (run: SearchRun, token: string) => Effect.Effect<Verdict>
	keep: (target: unknown) => Keeping
	exhaustible: () => Option.Option<Exhaustible>
	ready: Readying
}>

/**
 * The mode a property's workers' coverage starts in (coverage.ts): blocks for a guided property's, whose steering reads
 * them; calls for one whose needs count calls (calls.ts callCounting); none for the rest. A property that would need
 * both is refused where it is made, since block coverage counts no calls exactly and no worker changes its mode; its
 * constructors' types refuse it first (GuideOf).
 */
const coverageOf = (needs: Needs, guide: Sense): CoverageMode => {
	const counts = Arr.some(Rec.values(needs), (need) => need.key === CALL_COUNTING_KEY)
	if (guide.kind === "blocks" && counts) {
		throw new Error(
			"a guided property counts no calls: its workers count blocks, which cannot count them"
		)
	}
	return guide.kind === "blocks" ? "blocks" : counts ? "calls" : "none"
}

/**
 * What the runner runs: a property, its case type, needs and failures erased at construction into closures (its
 * search, its replay of one token, and how a process readies it: its needs opened, outside any case's deadline, then the
 * evaluation of a batch of its cases), so one runner holds properties of
 * every type with no cast. Its needs stay readable, by key, so the mutator knows a property that needs Checkout.dir, and
 * its kept cases and kills, which the census (mutate/census.ts) reads; and the mode its workers' coverage starts in
 * (coverageOf), which the runner pools its workers by. A test module only ever builds one with a constructor of
 * `property` or a harness constructor that returns one or a Family.
 */
export class Property {
	readonly kind: PropertyKind
	readonly needs: Needs
	readonly situations: ReadonlyArray<string>
	readonly guide: Sense
	readonly coverage: CoverageMode
	readonly oracle: Oracle
	readonly kept: ReadonlyArray<Kept>
	readonly kills: ReadonlyArray<Kill>
	readonly search: Made["search"]
	readonly replay: Made["replay"]
	readonly keep: Made["keep"]
	readonly exhaustible: Made["exhaustible"]
	readonly ready: Made["ready"]

	constructor(made: Made) {
		this.kind = made.kind
		this.needs = made.needs
		this.situations = made.situations
		this.guide = made.guide
		this.coverage = coverageOf(made.needs, made.guide)
		this.oracle = made.oracle
		this.kept = made.kept
		this.kills = made.kills
		this.search = made.search
		this.replay = made.replay
		this.keep = made.keep
		this.exhaustible = made.exhaustible
		this.ready = made.ready
	}
}

/**
 * A property whose kills are `kills`: the same search, needs and evaluation, judged against those kills alone. It names
 * every field of Made, so a field Made gains does not compile here until it is carried.
 */
export const withKills = (property: Property, kills: ReadonlyArray<Kill>): Property =>
	new Property({
		kind: property.kind,
		needs: property.needs,
		situations: property.situations,
		guide: property.guide,
		oracle: property.oracle,
		kept: property.kept,
		kills,
		search: property.search,
		replay: property.replay,
		keep: property.keep,
		exhaustible: property.exhaustible,
		ready: property.ready
	})

/** A harness's properties under keys: the runner expands a family into its members, each `<export>/<key>`. */
export class Family {
	readonly members: Readonly<Record<string, Property>>

	constructor(members: Readonly<Record<string, Property>>) {
		this.members = members
	}
}

/** The search's view of a property's stated situations and kept tokens. */
const searchedOf = <F extends string>(
	situations: ReadonlyArray<Reached<F>>,
	kept: ReadonlyArray<Kept>,
	guide: Sense
): Searched => ({
	situations: Arr.map(situations, keyOf),
	kept: Arr.map(kept, (token) => ({ token: token.token, reason: token.reason })),
	guide
})

/** What a property's steered phase perceives: its guide's blocks, or its notes alone when it states none. */
const senseOf = (guide: Guide | undefined): Sense =>
	guide === undefined ? { kind: "notes" } : { kind: "blocks", files: guide.blocks }

/** How a case prints: the property's show, or the value's structural form. */
const printOf = <S>(show: Stated<S, string, Needs, unknown>["show"]): ((value: S) => string) =>
	show ?? ((value) => Formatter.format(value))

/**
 * The space a case's steering selects: a plain space whatever it is; an aimed space's aim at the pending situation its
 * turn aims at, or its space; a steered space read of the whole steering, the pending set its token records.
 */
const spaceUnderOf =
	<S, F extends string>(space: Space<S> | Aimed<S, F> | Steered<S, F>) =>
	(steering: Option.Option<Pending<F>>): Gen<S> => {
		if (typeof space === "function") {
			return space
		}
		switch (space.kind) {
			case "aimed":
				return Option.match(
					Option.flatMap(steering, (pending) =>
						Arr.findFirst(space.aims, ([situation]) => pending.aimed(situation))
					),
					{ onNone: () => space.space, onSome: ([, aim]) => aim }
				)
			case "steered":
				return space.under(steering)
		}
	}

/** An explored property of `kind` as a harness states it, under the budget it states. */
const exploredAs =
	(kind: "explore" | "interleave" | "stateful") =>
	<S, F extends string, N extends Needs, E>(spec: ExploreSpec<S, F, N, E>): Property =>
		exploredUnder(kind, spec, spec.budget ?? {}, noExhaustion)

/**
 * An explored property of `kind` under `budget`: its cases one an evaluation, its search an exploration, Exhaustible
 * as `exhaustible` says (an explore's space counted, none for a harness whose case is more than its space's draw).
 */
const exploredUnder = <S, F extends string, N extends Needs, E>(
	kind: "explore" | "interleave" | "stateful",
	spec: ExploreSpec<S, F, N, E>,
	budget: CitedBudget,
	exhaustible: Made["exhaustible"]
): Property => {
	const searched = searchedOf(spec.situations, spec.kept, senseOf(spec.guide))
	const drawing: Drawing<S, F> = {
		situations: spec.situations,
		spaceUnder: spaceUnderOf(spec.space),
		print: printOf(spec.show)
	}
	return new Property({
		kind,
		needs: spec.needs,
		situations: searched.situations,
		guide: searched.guide,
		oracle: spec.oracle,
		kept: spec.kept,
		kills: spec.kills,
		...boundedBy({ ...spec, budget }, exploreSearch(searched, oneByOne), searched),
		keep: keepingOf(drawing, aimPlacesOf(spec.space, spec.situations)),
		exhaustible,
		ready: casesReadied(drawing, spec.needs, spec.check)
	})
}

/** The witness budget a property runs under, each count the runner's where it has none. */
type CitedBudget = Partial<Budget>

/** The runner's limits a property may replace with its own, each the runner's where it states none. */
type Cited = Readonly<{ caseDeadline?: number; budget?: CitedBudget }>

/** A search run under the limits a property states in place of the runner's, and the runner's otherwise. */
const citedIn =
	(cited: Cited) =>
	(run: SearchRun): SearchRun => ({
		...run,
		limits: {
			...run.limits,
			deadline: cited.caseDeadline ?? run.limits.deadline,
			floor: cited.budget?.floor ?? run.limits.floor,
			steered: cited.budget?.steered ?? run.limits.steered,
			window: cited.budget?.window ?? run.limits.window,
			rotating:
				cited.budget?.rotating === undefined
					? run.limits.rotating
					: { kind: "counted", cases: cited.budget.rotating },
			series:
				cited.budget?.series === undefined
					? run.limits.series
					: { kind: "counted", cases: cited.budget.series },
			shrink:
				cited.budget?.shrink === undefined ? run.limits.shrink : boundedShrink(cited.budget.shrink)
		}
	})

/**
 * A property's search and replay, each run under the limits it cites, and each telling its
 * evaluator it ended however it ends (protocol.ts Evaluator `ended`), so no worker keeps to a search with no round left.
 */
const boundedBy = (
	cited: Cited,
	search: Made["search"],
	searched: Searched
): Pick<Made, "search" | "replay"> => {
	const under = citedIn(cited)
	const ending = <A, E, R>(run: SearchRun, ran: Effect.Effect<A, E, R>) =>
		Effect.ensuring(ran, run.evaluator.ended(run.id))
	return {
		search: (run) => ending(run, search(under(run))),
		replay: (run, token) => ending(run, replay(searched)(under(run), token))
	}
}

/** The constructors a test module builds its properties with, one per kind of search. */
/** A batched property's window, and its evaluations of at most ⌈window / batches⌉ cases each. */
const batchingOf = (spec: Readonly<{ window: number; batches: number }>): Batching => ({
	window: spec.window,
	group: Math.ceil(spec.window / spec.batches)
})

export const property = {
	/** A sampled search of `space`, steered toward its required situations. */
	explore: <
		S,
		const F extends string,
		N extends Needs,
		E,
		P extends Space<S> | Aimed<S, F> | Steered<S, F>
	>(
		space: P & (Space<S> | Aimed<S, F> | Steered<S, F>),
		spec: ExploreStated<S, F, N, E> & Situated<P, F> & FiniteVocabulary<F>
	): Property => {
		const { situations, budget } = situatedOf(space, spec)
		return exploredUnder(
			"explore",
			{ ...spec, situations, budget, space },
			budget,
			exhaustibleOf(space, budget)
		)
	},
	/** Every case of a finite space: passing is a proof inside the box it names. */
	exhaust: <S, const F extends string, N extends Needs, E>(
		space: FiniteSpace<S>,
		spec: ExhaustSpec<S, F, N, E>
	): Property => {
		const searched = searchedOf(spec.situations, spec.kept, senseOf(spec.guide))
		const drawing: Drawing<S, F> = {
			situations: spec.situations,
			spaceUnder: () => space.space,
			print: printOf(spec.show)
		}
		return new Property({
			kind: "exhaust",
			needs: spec.needs,
			situations: searched.situations,
			guide: searched.guide,
			oracle: spec.oracle,
			kept: spec.kept,
			kills: spec.kills,
			...boundedBy(spec, exhaustSearch(searched, spec.box, 1), searched),
			keep: keepingOf(drawing, []),
			exhaustible: noExhaustion,
			ready: casesReadied(drawing, spec.needs, spec.check)
		})
	},
	/**
	 * Cases checked a batch at a time in one evaluation, still drawn and shrunk one by one, over any space a sampled
	 * property draws from: plain, aimed, or steered (steeredAt, steeredAtList), as explore's.
	 */
	batched: <
		S,
		const F extends string,
		N extends Needs,
		E,
		P extends Space<S> | Aimed<S, F> | Steered<S, F>
	>(
		space: P & (Space<S> | Aimed<S, F> | Steered<S, F>),
		spec: BatchedSpec<S, F, N, E> & Situated<P, F> & FiniteVocabulary<F>
	): Property => {
		const situated = situatedOf(space, spec)
		const searched = searchedOf(situated.situations, spec.kept, { kind: "notes" })
		const checkAll: BatchCheck<S, F, N, E> = spec.checkAll
		const drawing: Drawing<S, F> = {
			situations: situated.situations,
			spaceUnder: spaceUnderOf(space),
			print: printOf(spec.show)
		}
		return new Property({
			kind: "batched",
			needs: spec.needs,
			situations: searched.situations,
			guide: searched.guide,
			oracle: spec.oracle,
			kept: spec.kept,
			kills: spec.kills,
			...boundedBy(
				{ ...spec, budget: situated.budget },
				exploreSearch(searched, batchingOf(spec)),
				searched
			),
			keep: keepingOf(drawing, aimPlacesOf(space, situated.situations)),
			exhaustible: exhaustibleOf(space, situated.budget),
			ready: batchesReadied(drawing, spec.needs, checkAll)
		})
	},
	/**
	 * Every case of a finite space, checked a batch at a time in one evaluation (a box of type agreements checked in one
	 * compiler run per batch): passing is a proof inside the box it names, as an exhaustion's; a failing case is shrunk
	 * alone.
	 */
	exhaustBatched: <S, const F extends string, N extends Needs, E>(
		space: FiniteSpace<S>,
		spec: ExhaustBatchedSpec<S, F, N, E>
	): Property => {
		const searched = searchedOf(spec.situations, spec.kept, { kind: "notes" })
		const checkAll: BatchCheck<S, F, N, E> = spec.checkAll
		const drawing: Drawing<S, F> = {
			situations: spec.situations,
			spaceUnder: () => space.space,
			print: printOf(spec.show)
		}
		return new Property({
			kind: "exhaust",
			needs: spec.needs,
			situations: searched.situations,
			guide: searched.guide,
			oracle: spec.oracle,
			kept: spec.kept,
			kills: spec.kills,
			...boundedBy(spec, exhaustSearch(searched, spec.box, spec.batchSize), searched),
			keep: keepingOf(drawing, []),
			exhaustible: noExhaustion,
			ready: batchesReadied(drawing, spec.needs, checkAll)
		})
	},
	/** Concurrent sessions run under every order or a drawn schedule (interleave.ts). */
	interleave: <
		C,
		S extends string,
		M,
		O,
		Q,
		A,
		W,
		N extends Needs,
		const F extends string,
		E,
		J,
		P extends Space<C> | Aimed<C, F | Interleaved>
	>(
		space: P & (Space<C> | Aimed<C, F | Interleaved>),
		spec: InterleaveSpec<C, S, M, O, Q, A, W, N, F, E, J> &
			Situated<P, F | Interleaved> &
			FiniteVocabulary<F>
	): Property => {
		const { situations, budget } = situatedOf(space, spec)
		return exploredUnder(
			"interleave",
			interleaveExplore(space, { ...spec, situations, budget }),
			budget,
			noExhaustion
		)
	},
	/**
	 * Programs of a machine's commands run against the real system and its model (commands.ts): drawn whole, or, for a
	 * reactive machine, step by step over a mix that may read its case's steering as an explored space does.
	 */
	stateful: <
		M,
		N extends Needs,
		const F extends string,
		E,
		PP = NoCommands,
		V extends string = never,
		PR = NoCommands,
		O extends string = never,
		X = never,
		W extends ReactiveMix<CommandName<PR>> = ReactiveMix<CommandName<PR>>
	>(
		machine: StatefulMachine<M, PP, V, PR, O, X, W, N, F, E>,
		spec: StatefulSpec<PP, V, PR, O, N, F> & FiniteVocabulary<F>
	): Property => statefulExplore(machine, spec, exploredAs("stateful"))
} as const

/** A harness's properties under keys, which the runner runs as `<export>/<key>`. */
export const family = (members: Readonly<Record<string, Property>>): Family => new Family(members)
