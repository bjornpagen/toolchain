import {
	Array as Arr,
	Console,
	Deferred,
	Duration,
	Effect,
	Exit,
	Fiber,
	Inspectable,
	Option,
	Queue,
	Record as Rec,
	Result,
	Schema,
	Scope,
	String as Str
} from "effect"
import type { CoverageMode } from "#coverage.ts"
import {
	HUNG_CLEANUP_GRACE,
	overrun,
	processWorkNow,
	stopwatch,
	type ToldLedger,
	toldLedger,
	watchdogGraceMillis
} from "#live.ts"
import { type Served, servedArgv } from "#mutate/pool.ts"
import { withLateUses } from "#runner/case.ts"
import { childCompileCacheOf, type CompileStore } from "#runner/compile-cache.ts"
import { childEnvironmentOf } from "#runner/environment.ts"
import { workerLaunchOf } from "#runner/intercept.ts"
import { moduleClosureAt } from "#runner/module-closure.ts"
import {
	type Observation,
	type ActOwner,
	type ReadBy,
	unwatched,
	widerOf
} from "#runner/observe.ts"
import { loadBoundOf } from "#runner/opening.ts"
import {
	type UnitAnswer,
	type CountAnswer,
	countAnswerOf,
	type Listed,
	listedOf,
	type Done,
	type DrainedWire,
	deadlinesOf,
	doneWith,
	type Evaluator,
	FromWorker,
	longestDeadlineOf,
	type LostBy,
	lostOtherwise,
	lostResult,
	type ChildrenCpu,
	type Printed,
	ranOf,
	resultsOf,
	type RunsOrder,
	type RunValue,
	seriesRanOf,
	type ToWorker,
	unsampled,
	type Work,
	workOf
} from "#runner/protocol.ts"
import { resolutionsPayload } from "#runner/resolutions.ts"
import {
	afterFinished,
	afterQueued,
	type Choice,
	feedAll as feedIdle,
	type PlaceState,
	placingOf,
	moduleOfLabel,
	schedulerOf,
	type View
} from "#runner/schedule.ts"
import { type KeyedRead, readKeyOf } from "#runner/strace.ts"
import type { WorkerReads } from "#runner/traces.ts"
import {
	type ChildrenStated,
	type PoolUsage,
	type PropertyUsage,
	summed,
	type Timeline,
	timelineOf,
	unused
} from "#runner/usage.ts"
import {
	type Bound,
	boundOver,
	deadlineBound,
	helpersKnown,
	type Overrun,
	overrunText,
	type SpentBy,
	spentByNow,
	spentByText
} from "#runner/work.ts"
import { type Width, widthOf, workerPoolFlag } from "#workers.ts"

/**
 * The pool: worker processes, at most one a core and forked as the queue wants them (one for each module a new worker
 * would start sooner than its holders, every module no worker holds among them, more as a module outgrows its holders
 * within a new worker's start), that evaluate the cases of every property
 * of a run, and the parent's side of them. Every search's evaluator puts its batches (units) on one queue, and the pool's scheduling (runner/schedule.ts)
 * gives each idle worker what it should run next: queued units of one property of a module it holds (it readied a
 * property there), else of a module it would start sooner than every worker that holds it (one no worker holds, or
 * one whose holders run a longer search's chain first), else of a module whose queued work outgrows what its holders drain
 * within the module's measured readying, each message as many units as fill messageWorkMillis (runner/schedule.ts) at
 * the property's measured mean case time, never more than its fair share of what is queued; or, when it may take
 * nothing queued, a busy worker's unstarted tail, revoked from it and handed to this worker, by the same preference. A
 * worker that ran a search's round to its end keeps to the search while its chain outranks what it could take, until
 * the search queues its next round or ends (its evaluator's `ended`). A
 * worker reports how long it spent readying each property, which is what the scheduling measures a module's readying
 * by. Which worker runs a case never reaches its result. A worker runs a unit in
 * phases it tells the parent of: readying the unit's property, the first unit of it the worker took (its module
 * imported, then its needs opened), then evaluating its cases; the parent watches a unit from the moment it sends it, in
 * the importing phase until the worker says otherwise, since a worker whose module's load never ends (a top-level loop,
 * a mutant's) may never get a word out; a worker silent past its phase's bound (a load's, the budgets of the needs it
 * opens summed, or the cases' deadlines added up) and the silence grace is killed, its unit reported lost with the phase it was in, and a new
 * worker forked in its place. Which worker ran a case never reaches a result, so a search finds the same at
 * any width.
 */

/**
 * One unit of work: a batch of one property's orders or a series of its cases, the kind of worker that runs it, the
 * property and the module it is declared in (its key naming its kind, kindModule), how many cases it holds (a series, those its source names), how many dependent rounds its search's plan
 * holds after its round (protocol.ts Evaluator), and where what it gives back goes.
 */
type Unit = Readonly<{
	id: number
	kind: string
	work: Work
	property: string
	module: string
	cases: number
	ahead: number
	done: Deferred.Deferred<Done>
}>

/**
 * What a worker is doing with the unit it runs: readying the unit's property, before any case of it and outside every
 * case's deadline, by importing its module (`importing`, from the moment the parent sends the unit, until the worker
 * says it opens its needs) and then opening the needs not yet open on it at once (`opening`, under `budget`, as the
 * worker states it: their budgets summed, and a load's bound where its services build first, runner/case.ts NeedCache
 * budget); or evaluating its cases. The parent watches each phase under its own bound.
 */
type Phase =
	| Readonly<{ kind: "importing" }>
	| Readonly<{ kind: "opening"; budget: number }>
	| Readonly<{ kind: "evaluating" }>

/** The importing phase, as every watch of it is. */
const importing: Phase = { kind: "importing" }

/** The evaluating phase, as every watch of it is. */
const evaluating: Phase = { kind: "evaluating" }

/**
 * A worker process and what the parent knows of it: the units it was sent and has not finished, the one it runs and in
 * what phase, the idle worker its unstarted tail is being revoked for, the busy worker whose tail it waits for, the
 * last of what it wrote, the last message it sent and when (`heard`), why the pool ended it, should it have (`ended`),
 * its declared waits on work as it reported them, on the parent's clock (`waits`), what its process reported of its
 * CPU, and since when (on the parent's clock) its next unit to finish has held it, with the
 * readying in that time to take out.
 */
/**
 * Why the pool ended a worker: silent past a phase's bound and the grace (the leg of its watch that fired, and what
 * each thread and process of its tree spent over the watch, spentByText), or for a
 * message it sent that the pool's protocol does not read, as a worker whose own modules no longer speak the protocol
 * sends (a mutant of them, in a kill trial or the census), which would otherwise hold its unit unanswered for the
 * unit's whole bound.
 */
type Ending =
	| Readonly<{ kind: "silent"; overrun: Overrun; spentBy: string }>
	| Readonly<{ kind: "unread"; message: string }>

/** A worker's unit in one of its phases, as the pool watches it: the watch of its silence. */
type Running = Readonly<{ unit: Unit; phase: Phase; silence: Fiber.Fiber<void> }>

/**
 * A property's retire on a worker that ran a case of it (Pool `retire`): the first evaluation it ran of it, which it
 * runs again warm (protocol.ts firstEvaluationOf), and the retire's wait for its end: answered, or not run, none; or
 * the report of the worker's end while it ran it.
 */
type Retiring = Readonly<{
	property: string
	again: Work
	retired: Deferred.Deferred<Option.Option<string>>
}>

/** A retire a worker was sent and runs, under the watch of its silence. */
type Rerunning = Readonly<{ retiring: Retiring; silence: Fiber.Fiber<void> }>

/**
 * A worker that answered `unit` still holding a case of it that it stopped as hung, whose cleanup had not ended
 * (protocol.ts UnitAnswer `draining`), under the watch of that cleanup: until the worker says its stopped cases have
 * ended (FromWorker `drained`) it starts nothing, so the pool gives it nothing.
 */
type Draining = Readonly<{ unit: Unit; silence: Fiber.Fiber<void> }>

/**
 * Where a worker stands at its place: forked and not yet ready (`starting`), ready (`live`), or ended by the placing for
 * another kind and not yet exited (`evicting`, runner/schedule.ts placingOf), its place still its own until it exits.
 */
type Stage = "starting" | "live" | "evicting"

/**
 * The keyable reads one owner made (runner/observe.ts ActOwner), as its drains gave them, each once (runner/strace.ts
 * readKeyOf), in the order it first made them: a trace's list, of which a property takes a prefix (runner/traces.ts
 * WorkerReads).
 */
type Reads = { readonly reads: Array<KeyedRead>; readonly keys: Set<string> }

/** An owner's reads, none yet. */
const noReads = (): Reads => ({ reads: [], keys: new Set() })

/** What a need did on one worker past every key (runner/observe.ts ActOwner): its reads, and its first observation. */
type NeedActs = { readonly traces: Reads; observed: Option.Option<Observation> }

type Worker = {
	readonly index: number
	readonly of: string
	child: ChildProcess
	stage: Stage
	sent: Array<Unit>
	running: Option.Option<Running>
	starting: Option.Option<Fiber.Fiber<void>>
	revokingFor: Option.Option<Worker>
	awaiting: Option.Option<Worker>
	output: string
	heard: Option.Option<Readonly<{ kind: string; at: number }>>
	ended: Option.Option<Ending>
	told: ToldLedger
	usage: { started: number; reported: number }
	occupiedSince: number
	readyingMillis: number
	observed: Option.Option<Observation>
	traces: Reads
	needs: Map<string, NeedActs>
	ran: Map<string, Work>
	retiring: Array<Retiring>
	rerunning: Option.Option<Rerunning>
	draining: Option.Option<Draining>
}

/** How much of what a worker wrote the parent keeps, to report a lost case with: the end of it. */
const OUTPUT_TAIL = 16_384

/** The report of a count the pool gave back no answer for, which ranInOrder never does with a unit queued. */
const uncounted = "the pool gave back no answer for a count it was sent"

/** The report of a list the pool gave back no answer for, which ranInOrder never does with a unit queued. */
const unlisted = "the pool gave back no answer for a list it was sent"

/**
 * Where a pool's workers stand among the processes that run at once: the place of each worker the pool may fork, by its
 * index in the pool (one place a worker, so how many workers it may have), and how many places there are. A worker
 * reports its place as its WorkerIndex, which a repository's services read (a cluster's: worker i reaches member i mod
 * the members' count, resources/cluster.ts memberOf), so workers that run at once take distinct places: a run's pool
 * holds every place, and each lease of the mutator's pool holds places no other lease holds.
 */
export type Places = Readonly<{ at: Arr.NonEmptyReadonlyArray<number>; of: Width }>

/** Every place of `workers` processes, a pool's own, the first worker at the first. */
export const placesOf = (workers: Width): Places => ({
	at: Arr.prepend(
		Array.from({ length: workers - 1 }, (_, place) => place + 1),
		0
	),
	of: workers
})

/**
 * What the pool's workers start from: the worker's entry module, the package root its test modules load from, the
 * directory it runs in, its Node flags, the mutant its module hook serves, if any (mutate/pool.ts Served: the pool adds
 * the hook to the flags, and hashes the closures it answers its workers with over the files as they load them), and
 * the environment a worker is given, the whole of it but the pool's own plumbing (runner/environment.ts
 * workerEnvironmentOf: no variable of this process's reaches a worker unless the caller names it there), beside this
 * process's CPU allowance, which every worker is given (workers.ts allowanceVariable), so a worker forked late, after
 * its cgroup's quota moved, is of the run's width still;
 * the store its workers keep Node's compile cache in, in their root's
 * directory (runner/compile-cache.ts); the places its workers take (one a core for a run); the mode
 * its workers' coverage starts in, before any of their modules loads (coverage.ts CoverageMode); and the values of the run
 * needs its properties read (runner/runs.ts), opened once before the pool, which every worker it forks is sent before
 * any unit. A worker the parent kills is forked again from the same spec, in the same place. `stall` is the stall window
 * the pool watches its workers' loads and opens under (runner/limits.ts needStallMillis; a meta-test's own, shorter):
 * within a load's bound (loadBoundOf) and the silence grace a worker must be ready (its runner config loaded, its
 * services declared), judged over its process tree's work as a phase is (live.ts processWorkNow: its CPU spent, or not
 * moving over a whole window), never over the live clock, or it is ended as one that cannot start. `bounding` is how it bounds a unit's evaluation
 * (Bounding): summed for a run's pool, per case for the mutator's leases.
 */
export type PoolSpec<K extends string> = Readonly<{
	entry: string
	root: string
	cwd: string
	env: Readonly<Record<string, string>>
	compile: CompileStore
	places: Places
	kinds: Readonly<Record<K, WorkerKind>>
	served: Option.Option<Served>
	runs: ReadonlyArray<RunValue>
	stall: number
	bounding: Bounding
}>

/**
 * A kind of worker a pool forks: the Node flags its process starts with (a stack size among them) and the mode its
 * coverage starts in, before any of its modules loads (coverage.ts CoverageMode). Neither changes in a live process, so
 * a worker runs units of its own kind alone; a pool's kinds share its places (runner/schedule.ts placingOf), and a run
 * keys its kinds by what segregates its properties' workers beside these (runner/run.ts: stack, coverage and conduct).
 */
export type WorkerKind = Readonly<{ execArgv: ReadonlyArray<string>; coverage: CoverageMode }>

/**
 * A module's key in a pool's scheduling: the module, of a kind, so what a worker holds, imports and opens is of its own
 * kind (runner/schedule.ts Scheduled).
 */
const kindModule = (kind: string, module: string): string => `${kind}\u0000${module}`

/**
 * How a pool bounds a unit's evaluation, the cases it runs (boundOf). `summed`, a run's: each leg by its cases'
 * deadlines added up, a backstop behind each case's own guard in its worker, which ends the case within its deadline.
 * `per case`, the mutator's leases': a mutant may disable the very guard that would end its case, so the parent ends
 * the case within one case's deadline: its CPU the deadlines added up, as a run's, its stall window its longest case's
 * deadline, its declared waits waitedWindows of that window (runner/work.ts boundOver). Summed, the parent waited out
 * every case's deadline of a trial's unit, and thirty times that in the waits its mutated worker reported: a kill of
 * work.ts that left a wait open in its worker's ledger held a trial 69 minutes, its case under a planted PostgreSQL
 * holder idle in a transaction, which the mutated guard never ended (trunk@toolchain, 2026-11-22); a kill of pool.ts
 * that forked workers undetached held one 25 minutes and more (lane SLOP-FIXER-2, the same day).
 */
type Bounding = "summed" | "per case"

/**
 * The pool as a run uses it: the evaluator of each kind, which every search of the kind shares; `retire`, which tells every worker a property's search
 * ended and waits until each that ran a case of it has answered or ended, a worker running the first evaluation it ran
 * of the property again warm, so the property's readying there holds what its first case spent cold beyond that
 * (protocol.ts Rerun), and each worker releasing the needs only that property held there, giving the report of each
 * worker that ended while it ran it again, the workers it tells those ready when it runs, whenever it was built (a run
 * builds it before its search, runner/alone.ts searchedAlone's `ended`); what its workers measured of their CPU (runner/usage.ts); a property's timeline (runner/usage.ts Timeline) and what it
 * observed (runner/observe.ts), each by its label (Observed); `begun`, which ends once a unit of a property's search
 * is first sent to a worker, so its search holds a worker from then on (a keyed run claims its key then, run.ts
 * Admission); and `cut`, which ends its run's sample (its fuzz budget spent, runner/fuzz.ts): from then on no case of it starts
 * (protocol.ts sampledSeries), as every worker, those forked later too, is told (ToWorker `cut`), so each series of it
 * running stops before its next case, its summary through the cases it ran, and every one it is sent and has not
 * started is answered unstarted (protocol.ts unsampled), its property not readied for it; nothing else stops, so every
 * finished case's verdict and any failure stand, and a search's next round reads the cut (Evaluator `sampling`).
 */
type Pool<K extends string> = Readonly<{
	evaluatorOf: (kind: K) => Evaluator
	cut: Effect.Effect<void>
	retire: (property: string) => Effect.Effect<ReadonlyArray<string>>
	usage: Effect.Effect<PoolUsage>
	timeline: (label: string) => Effect.Effect<Timeline>
	observed: (label: string) => Effect.Effect<Observed>
	begun: (label: string) => Effect.Effect<void>
}>

/**
 * What a property's run did past its key (runner/observe.ts), as a pool saw it. `unclean`: the first observation that
 * leaves its verdict depending on something no key holds, as it stood at an answer of its (a readying, a unit, a
 * retire): one made for it (its own, or a need's open's or its module's import's in a window of its own), else one its
 * worker owned by then (a module's import's, an act outside any window), else one of a need it held there; none when
 * there was none up to its last answer on every worker that ran it. `traces`: the keyable reads (runner/strace.ts
 * KeyedRead) its verdict may rest on, each a list and how many of its first reads (runner/traces.ts WorkerReads): its
 * own, on whichever workers, and for each worker that ran it the worker's own and those of each need it held there,
 * each up to its last answer there. What another property read or observed in its cases on the same worker is none of
 * them (runner/observe.ts ActOwner). `own`: the first observation made for it, none when none was; and `readBy`, the
 * widest reader of its own windows' keyable reads (runner/observe.ts ReadBy).
 */
export type Observed = Readonly<{
	unclean: Option.Option<Observation>
	traces: ReadonlyArray<WorkerReads>
	own: Option.Option<Observation>
	readBy: ReadBy
}>

/**
 * The pool failed to start: the compile cache its workers would read has no directory (compilingOf), and why. A worker
 * that cannot start, its runner config or a module it loads failing before it is ready, fails no pool: once no worker
 * the pool forked can start, every unit queued at it comes back lost (breaks).
 */
export class PoolFailed extends Schema.TaggedError<PoolFailed, { readonly brand: unique symbol }>()(
	"PoolFailed",
	{ message: Schema.String }
) {}

const decode = Schema.decodeUnknownOption(FromWorker)

/**
 * Node's child processes, which the pool forks with an IPC channel and structured cloning: Effect's ChildProcess
 * spawns without one, so the pool takes Node's own module, as the process holds it.
 */
/**
 * node:child_process as this module loads, before a worker's guard wraps it (runner/observe.ts): a pool's workers are the
 * runner's own processes, never a property's child, though a property may open a pool (the pool's own properties).
 */
const childProcesses = Object.freeze({ spawn: unwatched.spawn })

/** A forked worker process. */
type ChildProcess = ReturnType<typeof childProcesses.spawn>

/**
 * Ends a worker with every process it started and did not detach (a property's program, a server its need started):
 * the worker leads a process group of its own (it is forked detached), and the whole group is sent SIGKILL. A worker
 * ended by SIGKILL, by its watchdog or by the pool, runs no finalizer, so its children would otherwise run on, parented
 * to init, past the run (MIGRATE-TC found a mutant's runaway programs at a core each hours after their kill trials). A
 * group with no process left in it has nothing to end, the one failure a signal to a group this process made can meet
 * (ESRCH).
 */
const endGroup = (child: ChildProcess): Effect.Effect<void> =>
	Option.match(Option.fromUndefinedOr(child.pid), {
		onNone: () => Effect.void,
		onSome: (pid) =>
			Effect.ignore(
				Effect.try({
					try: () => process.kill(-pid, "SIGKILL"),
					catch: () => "no process left in the group" as const
				})
			)
	})

/** What happens to a worker, as the pool's one fiber handles it, in order: it was forked, or is still not ready past
 * a load's bound and the grace; units sent to it, a message, its exit, its silence past a phase of a unit's bound and
 * grace (or past the bound of a drain it watched, Draining), an error of its process or channel (its IPC channel
 * failing as it reads, a message it could not be sent),
 * which ends it, the error kept in what it last wrote, so its exit reports its unit lost with it; a retire waiting for
 * it; or its eviction for another kind (evict), whose close the pool then waits on. */
type Event =
	| Readonly<{ kind: "forked"; worker: Worker }>
	| Readonly<{ kind: "unready"; worker: Worker; overrun: Overrun }>
	| Readonly<{ kind: "sent"; worker: Worker; unit: number }>
	| Readonly<{ kind: "message"; worker: Worker; message: unknown }>
	| Readonly<{ kind: "exit"; worker: Worker; code: number | null; signal: string | null }>
	| Readonly<{ kind: "error"; worker: Worker; error: string }>
	| Readonly<{
			kind: "silent"
			worker: Worker
			watched: Watched
			overrun: Overrun
			spentBy: string
	  }>
	| Readonly<{ kind: "retiring"; worker: Worker }>
	| Readonly<{ kind: "evicting"; worker: Worker }>

/**
 * What a watch of a worker watches: a phase of one of its units, its retire of a property (Rerunning), or the stopped
 * cases it held as it answered a unit (Draining).
 */
type Watched =
	| Readonly<{ kind: "unit"; unit: number; phase: Phase }>
	| Readonly<{ kind: "rerun"; property: string }>
	| Readonly<{ kind: "drain"; unit: number }>

/**
 * How long past a phase's bound the parent waits before it kills a worker that has not answered: the watchdog's grace
 * twice (its ping's, then its inspector's, should the main thread be blocked), and the cleanup grace a hung case's
 * guard waits; past that the worker's own guards have failed.
 */
export const SILENCE_GRACE_MILLIS = 2 * watchdogGraceMillis + Duration.toMillis(HUNG_CLEANUP_GRACE)

/** A unit's evaluation's bound, as `bounding` bounds it (Bounding). */
const evaluationBound = (work: Work, bounding: Bounding): Bound => {
	switch (bounding) {
		case "summed":
			return deadlineBound(deadlinesOf(work))
		case "per case":
			return boundOver(deadlinesOf(work), longestDeadlineOf(work))
	}
}

/**
 * A phase's bound for a unit, under the stall window `stall`: importing, a load's (loadBoundOf); opening, the budget
 * the worker stated of the needs it opens at once (their budgets summed, and a load's bound where its services build
 * first), and the stall window; evaluating, its cases' deadlines, as `bounding` bounds them (evaluationBound).
 */
const boundOf = (unit: Unit, phase: Phase, stall: number, bounding: Bounding): Bound => {
	switch (phase.kind) {
		case "importing":
			return loadBoundOf(stall)
		case "opening":
			return boundOver(phase.budget, stall)
		case "evaluating":
			return evaluationBound(unit.work, bounding)
	}
}

/**
 * A worker's work from now, as the pool watches it (live.ts processWorkNow): its process tree's CPU and stir less its
 * observers' CPU, and the wall time its declared waits held it, both of which the worker told the pool of (ToldLedger).
 */
const watchedWork = (worker: Worker) =>
	processWorkNow(Option.fromUndefinedOr(worker.child.pid), worker.told)

/**
 * What each thread and process of a worker's tree has spent so far (runner/work.ts spentByNow): read as a watch of it
 * begins and again as the watch ends it, so its report names what spent its bound. None for a worker not started.
 */
const spentByOf = (worker: Worker): SpentBy =>
	Option.match(Option.fromUndefinedOr(worker.child.pid), {
		onNone: (): SpentBy => new Map(),
		onSome: spentByNow
	})

/** A bound with the silence grace on each leg: past it, the worker's own guards have failed. */
const graced = (bound: Bound): Bound => ({
	cpu: bound.cpu + SILENCE_GRACE_MILLIS,
	stall: bound.stall + SILENCE_GRACE_MILLIS,
	waited: bound.waited + SILENCE_GRACE_MILLIS
})

/**
 * Who ended a worker whose unit is lost: the pool, past the phase's bound and the grace, by the leg of its watch that
 * fired (live.ts overrun), or for a message it sent that the protocol does not read; or not the pool, so the worker
 * crashed or something else killed it.
 */
const endedBy = (ended: Option.Option<Ending>): string =>
	Option.match(ended, {
		onNone: () => "by a crash or a signal the pool did not send",
		onSome: (ending) => {
			switch (ending.kind) {
				case "silent":
					return `by the pool, past its bound and the grace: ${overrunText(ending.overrun)}; ${ending.spentBy}`
				case "unread":
					return `by the pool, for a message it sent that the pool's protocol does not read: ${ending.message}`
			}
		}
	})

/**
 * Who ended a worker whose unit is lost, as the unit's result records it (protocol.ts LostBy): the pool past the
 * phase's bound and the grace, with the leg of its watch that fired; or anything else, the pool ending it for a message
 * its protocol does not read among them.
 */
const lostByOf = (ended: Option.Option<Ending>): LostBy =>
	Option.match(ended, {
		onNone: () => lostOtherwise,
		onSome: (ending): LostBy => {
			switch (ending.kind) {
				case "silent":
					return { kind: "bound", overrun: ending.overrun }
				case "unread":
					return lostOtherwise
			}
		}
	})

/** The last message a worker sent, its kind and how long before `now`, or that it sent none. */
const heardText = (
	heard: Option.Option<Readonly<{ kind: string; at: number }>>,
	now: number
): string =>
	Option.match(heard, {
		onNone: () => "it sent no message",
		onSome: (last) =>
			`its last message "${last.kind}", ${((now - last.at) / 1000).toFixed(1)} s before it ended`
	})

/** Milliseconds as a report states them. */
const formatted = (millis: number): string => Duration.format(Duration.millis(millis))

/** What the report of a unit lost with its worker, watched under the stall window `stall`, says the worker was doing. */
const lostIn = (phase: Phase, stall: number): string => {
	switch (phase.kind) {
		case "importing":
			return `the worker readying its property (importing its module, within a load's bound of ${formatted(stall)} of CPU and the stall window of ${formatted(stall)})`
		case "opening":
			return `the worker readying its property (opening its needs at once, within the budget it stated, ${formatted(phase.budget)} of CPU, their budgets summed and a load's bound where its services build first, and the stall window of ${formatted(stall)})`
		case "evaluating":
			return "the worker running it"
	}
}

/**
 * A worker's compile cache (runner/compile-cache.ts childCompileCacheOf), by its kind: its root's directory in the pool's
 * store, for workers that read no block coverage (their coverage counts no blocks and neither their image nor this process
 * names NODE_V8_COVERAGE), and none for the others.
 */
const compilingOf = <K extends string>(spec: PoolSpec<K>, kind: WorkerKind) =>
	childCompileCacheOf(
		spec.compile,
		spec.root,
		kind.coverage === "blocks" || "NODE_V8_COVERAGE" in spec.env
	)

/**
 * A pool in the run's scope, which forks its workers as its queue wants them, none before a unit is queued (a run with
 * nothing to run boots no worker): closing it disconnects each worker and waits for it to exit on its own (its
 * finalizers run, a coverage dump is written), a close that stalls ended and said (workerClosed), then ends its process
 * group (endGroup), which kills whatever the worker left running. A worker that ends while the pool is open, however it
 * ends, has its group ended too.
 */
export const poolOf = <K extends string>(
	spec: PoolSpec<K>
): Effect.Effect<Pool<K>, PoolFailed, Scope.Scope> =>
	Effect.gen(function* () {
		const scope = yield* Scope.Scope
		const closures = yield* moduleClosureAt(
			spec.root,
			Option.map(spec.served, (served) => served.mutant)
		)
		const events = yield* Queue.unbounded<Event>()
		/**
		 * A watch's verdict on `worker` (`watched`, begun when its tree had spent `before`) told to the pool's one fiber as
		 * its silence, with what each thread and process of its tree spent since (spentByText), read as the verdict comes.
		 */
		const silentSince =
			(worker: Worker, watched: Watched, before: SpentBy) =>
			(verdict: Overrun): Effect.Effect<void> =>
				Effect.asVoid(
					Queue.offer(events, {
						kind: "silent",
						worker,
						watched,
						overrun: verdict,
						spentBy: spentByText(before, spentByOf(worker))
					})
				)
		const most = spec.places.at.length
		const scheduler = schedulerOf<Unit>(most)
		const clock = yield* stopwatch
		let now = 0
		const kinds: ReadonlyArray<readonly [string, WorkerKind]> = Rec.toEntries(spec.kinds)
		const caches = yield* Effect.forEach(kinds, ([kind, worker]) =>
			Effect.mapBoth(compilingOf(spec, worker), {
				onFailure: (missing) =>
					PoolFailed.make({ message: `the compile cache has no directory: ${missing.message}` }),
				onSuccess: (cache) => [kind, cache] as const
			})
		)
		const compiling = new Map(caches)
		const byName = new Map(kinds)
		/** Kind `of` of the pool, which every unit and worker of it names: a kind of its spec. */
		const kindOf = (of: string): WorkerKind =>
			Option.getOrThrowWith(
				Option.fromUndefinedOr(byName.get(of)),
				() => new Error(`the pool has no kind of worker ${of}`)
			)
		/** The compile cache of a worker of kind `of` (compilingOf). */
		const compilingFor = (of: string) =>
			Option.getOrThrowWith(
				Option.fromUndefinedOr(compiling.get(of)),
				() => new Error(`the pool has no kind of worker ${of}`)
			)
		const resolutions = resolutionsPayload()
		/** The worker at each place a worker holds, by its index among the pool's places; a place absent is vacant. */
		const workers = new Map<number, Worker>()
		const lateUses = new Map<number, Map<number, Printed>>()
		const properties = new Map<string, PropertyUsage>()
		const processes: Array<Worker["usage"]> = []
		const uncleanBy = new Map<string, Observation>()
		const ownBy = new Map<string, Observation>()
		const readBy = new Map<string, ReadBy>()
		const owned = new Map<string, Reads>()
		const tracedUpTo = new Map<string, Map<ReadonlyArray<KeyedRead>, number>>()

		/** What the need of key `key` did on `worker` (NeedActs): nothing yet where the worker told none of it. */
		const needOn = (worker: Worker, key: string): NeedActs => {
			const known = worker.needs.get(key)
			if (known !== undefined) {
				return known
			}
			const fresh: NeedActs = { traces: noReads(), observed: Option.none() }
			worker.needs.set(key, fresh)
			return fresh
		}

		/** The reads the property `label` owns, whichever workers made them: none yet where none told any. */
		const ownedBy = (label: string): Reads => {
			const known = owned.get(label)
			if (known !== undefined) {
				return known
			}
			const fresh = noReads()
			owned.set(label, fresh)
			return fresh
		}

		/** The list an owner's reads on `worker` are kept in: a property's own, a need's there, or the worker's. */
		const readsOf = (worker: Worker, owner: ActOwner): Reads => {
			switch (owner.kind) {
				case "property":
					return ownedBy(owner.property)
				case "need":
					return needOn(worker, owner.need).traces
				case "worker":
					return worker.traces
			}
		}

		/**
		 * A property answered on `worker`, what the worker drained with it (protocol.ts DrainedWire). Each owner's reads
		 * since the worker's last drain join the owner's list, each once: the answered property's, another property's
		 * whose child's record the drain read, a need's there, the worker's own. The property's trace is its own list,
		 * the worker's and each need's it holds there, each as far as it reaches now, so what any of them reads after the
		 * property's last answer is none of its trace; and it is unclean by the first observation made for it (ownBy),
		 * else the worker's, else one of a need it holds there.
		 */
		const answeredOn = (worker: Worker, label: string, drained: DrainedWire) => {
			for (const { owner, reads } of drained.owned) {
				const into = readsOf(worker, owner)
				for (const read of reads) {
					const key = readKeyOf(read)
					if (!into.keys.has(key)) {
						into.keys.add(key)
						into.reads.push(read)
					}
				}
			}
			readBy.set(label, widerOf(readBy.get(label) ?? "none", drained.by))
			const held = Arr.map(drained.holds, (key) => needOn(worker, key))
			const marks = tracedUpTo.get(label) ?? new Map<ReadonlyArray<KeyedRead>, number>()
			const lists = Arr.appendAll(
				[ownedBy(label), worker.traces],
				Arr.map(held, (need) => need.traces)
			)
			for (const list of lists) {
				if (list.reads.length > 0) {
					marks.set(list.reads, list.reads.length)
				}
			}
			tracedUpTo.set(label, marks)
			if (uncleanBy.has(label)) {
				return
			}
			Option.fromUndefinedOr(ownBy.get(label)).pipe(
				Option.orElse(() => worker.observed),
				Option.orElse(() => Arr.findFirst(held, (need) => need.observed)),
				Option.map((observation) => uncleanBy.set(label, observation))
			)
		}

		let childrenStated: ChildrenStated = "stated"

		/**
		 * Adds what a property's cases or readying cost to its usage: their CPU, the CPU of the children they ran, and
		 * their wall time on a worker.
		 */
		const spent = (label: string, cost: Partial<Omit<PropertyUsage, "label">>) => {
			properties.set(
				label,
				summed(properties.get(label) ?? unused(label), { ...unused(label), ...cost })
			)
		}

		/**
		 * The wall time a worker's unit held it, as it ends (answered, or its worker ended): from the moment the worker
		 * started it (given it, or done with the unit before) to now, the readying in that span taken out; the worker's
		 * clock for its next unit starts now.
		 */
		const heldBy = (worker: Worker): number => {
			const held = Math.max(0, now - worker.occupiedSince - worker.readyingMillis)
			worker.occupiedSince = now
			worker.readyingMillis = 0
			return held
		}

		/** The CPU a worker's reading of its children states, noting a reading that states none. */
		const childrenMillis = (children: ChildrenCpu): number => {
			switch (children.kind) {
				case "stated":
					return children.millis
				case "unstated":
					childrenStated = "unstated"
					return 0
			}
		}
		/**
		 * Each kind of which a worker could not start (breaks), with the report of that worker and who ended it: the pool
		 * forks no further worker of it.
		 */
		const unstartable = new Map<string, Readonly<{ report: string; lostBy: LostBy }>>()
		/**
		 * Each kind whose units go straight back to their search, lost with the report of the worker of it that could not
		 * start (stranded): a kind none of whose workers can start and none of which is live.
		 */
		const lostKinds = new Map<string, Readonly<{ report: string; lostBy: LostBy }>>()
		/**
		 * Where a unit queued at the pool goes: into its queue, for a worker of its kind to take, while a worker of the kind
		 * runs or may still start; once none can (stranded), straight back to its search, lost with the report of the last
		 * worker of the kind that could not start. So a unit queued at a pool with no worker of its kind, then or later, is
		 * answered as it is queued, never left waiting for a worker the pool will not fork.
		 */
		const intake = (unit: Unit): void => {
			Option.match(Option.fromUndefinedOr(lostKinds.get(unit.kind)), {
				onNone: () => scheduler.enqueue(unit),
				onSome: ({ report, lostBy }) =>
					answer(unit, doneWith(unit.work, lostResult(report, lostBy)))
			})
		}
		/** Whether the pool still starts its run's sample's cases: until it is cut (Pool `cut`). */
		let sampling = true
		/** Each answered unit's span on its worker, its readying included (heldBy's span), until its round reads it. */
		const spans = new Map<number, number>()

		/**
		 * Each property's rounds out at once (a stage of its chain): since when, how many are out, and the longest span on a
		 * worker of a unit of any of them so far. A search sends its rounds one after another, but for an exploration's
		 * floor sent beside its rotating stream's opening: rounds out together are one stage of its chain, whose critical
		 * path is their longest unit's span, never their sum.
		 */
		const stages = new Map<string, { since: number; out: number; longest: number }>()

		/** A round of `property` was queued now: it opens a stage of its chain, or joins the stage still out. */
		const roundOpened = (property: string) => {
			const stage = stages.get(property)
			if (stage === undefined) {
				stages.set(property, { since: now, out: 1, longest: 0 })
				return
			}
			stage.out += 1
		}

		/**
		 * A round of `property` was read through at `ended`, its longest unit's span on a worker `longest`: the stage ends
		 * with its last round, one round of the property's chain, its longest span the chain's, the rest of its wall time
		 * queued (Timeline).
		 */
		const roundClosed = (property: string, longest: number, ended: number) => {
			const stage = stages.get(property)
			if (stage === undefined) {
				return
			}
			stage.longest = Math.max(stage.longest, longest)
			stage.out -= 1
			if (stage.out > 0) {
				return
			}
			stages.delete(property)
			spent(property, {
				rounds: 1,
				chainWall: stage.longest,
				queuedWall: Math.max(0, ended - stage.since - stage.longest)
			})
		}
		let unitIds = 0
		let closing = false

		/**
		 * Sends a worker a message. A worker whose channel has closed is ending, and its exit, which the pool handles,
		 * gives back every unit it was sent; so a message it can no longer take is not sent, and a send that fails as it
		 * closes reaches the callback, never the child's error event, which nothing listens to.
		 */
		const send = (worker: Worker, message: ToWorker) => {
			if (worker.child.connected) {
				worker.child.send(message, () => undefined)
			}
		}

		/** Whether a worker's watch that fired still watches what it was for: the unit's phase, the retire, or the drain. */
		const watching = (worker: Worker, watched: Watched): boolean => {
			switch (watched.kind) {
				case "unit":
					return Option.exists(
						worker.running,
						(running) => running.unit.id === watched.unit && running.phase === watched.phase
					)
				case "rerun":
					return Option.exists(
						worker.rerunning,
						(rerunning) => rerunning.retiring.property === watched.property
					)
				case "drain":
					return Option.exists(worker.draining, (draining) => draining.unit.id === watched.unit)
			}
		}

		/**
		 * Whether a worker holds no unit and no retire: ready, sent none, waiting for no revocation, running no retire,
		 * and draining no stopped case.
		 */
		const free = (worker: Worker) =>
			worker.stage === "live" &&
			worker.sent.length === 0 &&
			Option.isNone(worker.awaiting) &&
			Option.isNone(worker.rerunning) &&
			Option.isNone(worker.draining)

		/**
		 * Whether a worker takes units now: free, with no retire waiting for it to be (its first evaluation of the property
		 * run again before any unit, so no unit's watch counts that run).
		 */
		const idle = (worker: Worker) => free(worker) && worker.retiring.length === 0

		/**
		 * Sends a free worker the first retire waiting for it, and watches it run that property's first evaluation again,
		 * under that evaluation's bound and the grace, as it watches a unit's evaluation: a worker silent past it (a
		 * property's code holding its main thread after its cases, a rerun that hangs) is ended, and its retire with it.
		 * Only the pool's handling of its events runs it, after each event (a retire queued, a unit done or given back, a
		 * retire answered), so no two retires of one worker are ever sent at once. It reads the worker when it runs.
		 */
		const rerunNext = (worker: Worker): Effect.Effect<void> =>
			Effect.suspend(() =>
				Option.match(free(worker) ? Arr.head(worker.retiring) : Option.none(), {
					onNone: () => Effect.void,
					onSome: (retiring) =>
						Effect.gen(function* () {
							worker.retiring = Arr.drop(worker.retiring, 1)
							send(worker, { kind: "retire", property: retiring.property })
							const work = yield* watchedWork(worker)
							const watched: Watched = { kind: "rerun", property: retiring.property }
							const silence = yield* overrun(
								work,
								graced(evaluationBound(retiring.again, spec.bounding))
							).pipe(
								Effect.flatMap(silentSince(worker, watched, spentByOf(worker))),
								Effect.forkIn(scope)
							)
							worker.rerunning = Option.some({ retiring, silence })
						})
				})
			)

		/**
		 * Ends the retire a worker runs, as `ended` says: answered, none; or the report of the worker's end. It reads the
		 * worker when it runs.
		 */
		const unwatchRerun = (worker: Worker, ended: Option.Option<string>): Effect.Effect<void> =>
			Effect.suspend(() =>
				Option.match(worker.rerunning, {
					onNone: () => Effect.void,
					onSome: (rerunning) =>
						Effect.andThen(
							Effect.sync(() => {
								worker.rerunning = Option.none()
								Deferred.doneUnsafe(rerunning.retiring.retired, Effect.succeed(ended))
							}),
							Fiber.interrupt(rerunning.silence)
						)
				})
			)

		/** The units a worker was sent that it has not started: all but the one it runs. */
		const unstartedOf = (worker: Worker) =>
			Arr.filter(worker.sent, (unit) =>
				Option.match(worker.running, {
					onNone: () => true,
					onSome: (running) => running.unit.id !== unit.id
				})
			)

		/** The workers as the scheduling reads them, on demand, by place: every place of the pool, vacant or held. */
		const view: View<Unit> = {
			workers: most,
			sentOf: (index) => workers.get(index)?.sent ?? [],
			unstartedOf: (index) => {
				const worker = workers.get(index)
				return worker === undefined ? [] : unstartedOf(worker)
			},
			stealable: (index) => {
				const worker = workers.get(index)
				return worker?.stage === "live" && Option.isNone(worker.revokingFor)
			},
			idle: (index) => {
				const worker = workers.get(index)
				return !closing && worker !== undefined && idle(worker)
			},
			kindOf: (index) =>
				Option.map(Option.fromUndefinedOr(workers.get(index)), (worker) => worker.of)
		}

		/** Each property's begin, by its label: done once a unit of it is first sent to a worker (give). */
		const begins = new Map<string, Deferred.Deferred<void>>()

		/** The begin of the property labelled `label`, made the first time it is asked for. */
		const beginOf = (label: string): Deferred.Deferred<void> => {
			const known = begins.get(label)
			if (known !== undefined) {
				return known
			}
			const made = Deferred.makeUnsafe<void>()
			begins.set(label, made)
			return made
		}

		/**
		 * Sends a worker units to evaluate, and has the first watched from now, in the readying phase until the worker says
		 * otherwise (Event "sent").
		 */
		const give = (worker: Worker, units: ReadonlyArray<Unit>) => {
			for (const unit of units) {
				Deferred.doneUnsafe(beginOf(unit.property), Exit.void)
			}
			worker.sent = [...units]
			worker.occupiedSince = now
			const sent = Arr.map(units, (unit) => ({ unit: unit.id, work: unit.work }))
			if (Arr.isReadonlyArrayNonEmpty(sent)) {
				send(worker, { kind: "evaluate", units: sent })
				Queue.offerUnsafe(events, { kind: "sent", worker, unit: Arr.headNonEmpty(sent).unit })
			}
		}

		/**
		 * Does what the scheduling chose for an idle worker: queued units, sent at once; a busy worker's unstarted tail,
		 * revoked from it for this worker, which waits for it.
		 */
		const apply = (index: number, choice: Choice<Unit>) =>
			Option.map(Option.fromUndefinedOr(workers.get(index)), (worker) => {
				switch (choice.kind) {
					case "wait":
						return
					case "take":
						give(worker, choice.units)
						return
					case "steal":
						Option.map(Option.fromUndefinedOr(workers.get(choice.victim)), (victim) => {
							victim.revokingFor = Option.some(worker)
							worker.awaiting = Option.some(victim)
							send(victim, { kind: "revoke", units: Arr.map(choice.units, (unit) => unit.id) })
						})
						return
				}
			})

		/** How long a worker of each kind took to start, as the workers measured it, by count and milliseconds. */
		const starts = new Map<string, { count: number; millis: number }>()

		/**
		 * Ends an idle worker for another kind (runner/schedule.ts placingOf): its place is still its own (evicting) until
		 * its process exits, as it does once disconnected and its finalizers have run (Event `evicting`: workerClosed,
		 * which ends a close that stalls), its needs released with it. Its scheduling state is forgotten now, so no unit is
		 * given it and no module counts it a holder; what it measured and its usage stay the pool's.
		 */
		const evict = (worker: Worker) => {
			worker.stage = "evicting"
			scheduler.forget(worker.index)
			Queue.offerUnsafe(events, { kind: "evicting", worker })
		}

		/** Each place as the placing reads it (runner/schedule.ts PlaceState). */
		const placeStates = (): ReadonlyArray<PlaceState> =>
			Array.from({ length: most }, (_, index): PlaceState => {
				const worker = workers.get(index)
				if (worker === undefined) {
					return { kind: "vacant" }
				}
				switch (worker.stage) {
					case "starting":
						return { kind: "starting", of: worker.of }
					case "evicting":
						return { kind: "evicting", of: worker.of }
					case "live":
						return { kind: "live", of: worker.of, taking: scheduler.takes(index, view) }
				}
			})

		/**
		 * Places the pool's workers as its queue wants them (runner/schedule.ts placingOf): forks a worker of the kind each
		 * vacant place is given, and ends each worker the placing names (evict), `finishing` the worker that has just
		 * answered a unit, before it is fed again; so a pool is as wide as its work (a module's cases on one worker, a run of
		 * one small module on one process), never wider than its places, and no place stays idle while another kind's
		 * queue wants a worker. Nothing is placed while the pool closes.
		 */
		const place = (finishing: Option.Option<number>) => {
			if (closing) {
				return
			}
			const placing = placingOf(scheduler, view, {
				places: placeStates(),
				started: (kind) =>
					Option.map(Option.fromUndefinedOr(starts.get(kind)), ({ count, millis }) => ({
						millis: millis / count
					})),
				unstartable: new Set(unstartable.keys()),
				finishing
			})
			for (const index of placing.evictions) {
				Option.map(Option.fromUndefinedOr(workers.get(index)), evict)
			}
			for (const fork of placing.forks) {
				workers.set(fork.place, spawn(fork.place, fork.of))
			}
		}

		/** Forks the workers the queue wants, and ends the idle ones another kind wants the places of (place). */
		const grow = () => place(Option.none())

		/** Re-decides every idle worker, then forks the workers the queue still wants. */
		const feedAll = () => {
			feedIdle(scheduler, view, apply)
			grow()
		}

		/**
		 * Units a revocation gave back: handed to the worker they were revoked for when it still waits for them, and put
		 * back in the queue otherwise.
		 */
		const handBack = (victim: Worker, given: ReadonlyArray<Unit>) => {
			const thief = Option.filter(
				victim.revokingFor,
				(waiting) =>
					workers.get(waiting.index) === waiting &&
					Option.exists(waiting.awaiting, (awaited) => awaited === victim)
			)
			victim.revokingFor = Option.none()
			Option.match(thief, {
				onNone: () => scheduler.requeue(given),
				onSome: (waiting) => {
					waiting.awaiting = Option.none()
					scheduler.hand(waiting.index, given)
					give(waiting, given)
				}
			})
			for (const waiting of workers.values()) {
				if (Option.exists(waiting.awaiting, (awaited) => awaited === victim)) {
					waiting.awaiting = Option.none()
				}
			}
		}

		/** Takes `unit` off its worker and measures what it ran, before its search is answered (answer). */
		const finish = (worker: Worker, unit: Unit, done: Done) => {
			worker.sent = Arr.filter(worker.sent, (sent) => sent.id !== unit.id)
			const ran = ranOf(done)
			scheduler.finished(unit.property, ran.cases, ran.millis)
			spent(unit.property, { cases: ran.cases, casesCpu: ran.cpu })
		}

		/**
		 * What a worker's answer of `unit` gives back (protocol.ts UnitAnswer), and what its running cost the unit's property:
		 * an unsampled series, none of its cases started and nothing measured; or what it ran, its reads, its children's
		 * and its backends' CPU, and its first evaluation there, as the worker noted it (FirstNoted), which the worker's
		 * retire of the property then runs again.
		 */
		const givenBy = (worker: Worker, unit: Unit, answer: UnitAnswer): Done => {
			switch (answer.kind) {
				case "unsampled":
					return unsampled
				case "ran":
					answeredOn(worker, unit.property, answer.drained)
					spent(unit.property, {
						childrenCpu: childrenMillis(answer.children),
						casesChildrenCpu: childrenMillis(answer.children),
						backends: answer.backends,
						casesBackends: answer.backends
					})
					switch (answer.first.kind) {
						case "noted":
							worker.ran.set(unit.property, answer.first.again)
							break
						case "unnoted":
							break
					}
					return answer.done
			}
		}

		/**
		 * Gives `unit`'s search its answer. The search reads it at once, before this returns (Deferred.doneUnsafe resumes
		 * it): its next round is queued, or its end told, within the call. A unit that finished is answered once the pool
		 * has settled what it changed (its worker's keep, Scheduler.ran; the worker's next units and its module's spread,
		 * afterFinished; the forks), so the worker's keep is there when its search queues the round that continues it.
		 * Nothing rests on that order: a keep asked for after the answer was read is refused by the scheduler itself
		 * (Scheduler.ran), the search's next round queued or sent by then, or its end told, as is the keep of a unit
		 * answered after its search ended (sent before a failure stopped the search, read by no search), since nothing
		 * would release either.
		 */
		const answer = (unit: Unit, done: Done) => {
			Deferred.doneUnsafe(unit.done, Effect.succeed(done))
		}

		/** A worker of kind `of` forked at place `index`, a vacant one. */
		const spawn = (index: number, of: string): Worker => {
			const kind = kindOf(of)
			const launch = workerLaunchOf(process.execPath, [
				...kind.execArgv,
				workerPoolFlag(spec.places.of),
				...servedArgv(spec.served),
				spec.entry,
				spec.root,
				String(Arr.get(spec.places.at, index).pipe(Option.getOrElse(() => index))),
				String(spec.places.of),
				kind.coverage
			])
			const child = childProcesses.spawn(launch.command, launch.args, {
				cwd: spec.cwd,
				env: childEnvironmentOf(spec.env, compilingFor(of)),
				serialization: "advanced",
				stdio: ["pipe", "pipe", "pipe", "ipc", "pipe"],
				detached: true
			})
			child.stdin?.on("error", () => undefined)
			child.stdin?.end(resolutions)
			child.send(
				{ kind: "runs", values: spec.runs, helpers: helpersKnown() } satisfies RunsOrder,
				() => undefined
			)
			const worker: Worker = {
				index,
				of,
				child,
				stage: "starting",
				sent: [],
				running: Option.none(),
				starting: Option.none(),
				revokingFor: Option.none(),
				awaiting: Option.none(),
				output: "",
				heard: Option.none(),
				ended: Option.none(),
				told: toldLedger(),
				usage: { started: 0, reported: 0 },
				occupiedSince: now,
				readyingMillis: 0,
				observed: Option.none(),
				traces: noReads(),
				needs: new Map(),
				ran: new Map(),
				retiring: [],
				rerunning: Option.none(),
				draining: Option.none()
			}
			processes.push(worker.usage)
			const keep = (chunk: unknown) => {
				worker.output = Str.slice(-OUTPUT_TAIL)(worker.output + String(chunk))
			}
			child.stdout?.on("data", keep)
			child.stderr?.on("data", keep)
			child.on("message", (message: unknown) => {
				Queue.offerUnsafe(events, { kind: "message", worker, message })
			})
			child.on("exit", (code, signal) => {
				Queue.offerUnsafe(events, { kind: "exit", worker, code, signal })
			})
			child.on("error", (error) => {
				Queue.offerUnsafe(events, { kind: "error", worker, error: String(error) })
			})
			Queue.offerUnsafe(events, { kind: "forked", worker })
			return worker
		}

		/** Ends the watch on a worker's running unit, and gives the unit and the phase it was in. */
		const settle = (worker: Worker) =>
			Effect.gen(function* () {
				const running = worker.running
				worker.running = Option.none()
				if (Option.isSome(running)) {
					yield* Fiber.interrupt(running.value.silence)
				}
				return running
			})

		/**
		 * Watches a worker drain the stopped cases it held as it answered `unit` (Draining): their cleanups are the
		 * property's work past its answer, bounded as the unit's evaluation was, over the worker's work from now. A worker
		 * silent past that bound is ended (Event "silent"), which costs no verdict: the unit is answered, and every unit
		 * the worker has not started is given back as it exits. So a cleanup that never ends holds one worker for one
		 * bound, where it once held its unit's answer until the pool ended the worker and reported the case lost with it,
		 * a hung case read as an unchecked one (a kill's trial unjudged where its mutant hung, 2026-12-26).
		 */
		const drains = (worker: Worker, unit: Unit) =>
			Effect.gen(function* () {
				const work = yield* watchedWork(worker)
				const watched: Watched = { kind: "drain", unit: unit.id }
				const silence = yield* overrun(work, evaluationBound(unit.work, spec.bounding)).pipe(
					Effect.flatMap(silentSince(worker, watched, spentByOf(worker))),
					Effect.forkIn(scope)
				)
				worker.draining = Option.some({ unit, silence })
			})

		/** Ends the watch on a worker's drain, and gives the drain it watched. It reads the worker when it runs. */
		const undrain = (worker: Worker): Effect.Effect<Option.Option<Draining>> =>
			Effect.suspend(() => {
				const draining = worker.draining
				worker.draining = Option.none()
				return Option.match(draining, {
					onNone: () => Effect.succeed(draining),
					onSome: (was) => was.silence.pipe(Fiber.interrupt, Effect.as(draining))
				})
			})

		/**
		 * Watches a worker in a phase of one of its units: silent while its process tree spends the phase's CPU bound and the
		 * grace, or does not move over a whole stall window and grace of the time it could run (live.ts overrun), it is
		 * killed, the leg that fired kept for its report. A worker whose case the machine slows keeps moving and is left to
		 * its own guard. The pool reads the worker from /proc, its watchdog's and its guards' own work among it, which the
		 * worker's own guard leaves out: an idle worker moved 10 ms in 35 of 48 steady 17 s windows, 20 ms in 10 and 30 ms in
		 * 3 under load 182 to 292 (0.06 to 0.18% of a CPU; ~/.cache/metis/SLOP-FIXER-2-scratch/watchdog/idle-probe.log,
		 * 2026-11-22), so about 27% of an idle worker's windows read as progress against the 0.1% its guard's floor holds
		 * too. No share separates idle from a case its own guard calls working, which moves that floor and this noise
		 * together, so the pool keeps the guard's floor: its backstop is coarse by nature and judges a stall later than the
		 * guard, a window or a few (grizzle, 2026-11-22).
		 */
		const watch = (worker: Worker, id: number, phase: Phase) =>
			Effect.gen(function* () {
				yield* settle(worker)
				const unit = Arr.findFirst(worker.sent, (sent) => sent.id === id)
				if (Option.isNone(unit)) {
					return
				}
				const work = yield* watchedWork(worker)
				const watched: Watched = { kind: "unit", unit: id, phase }
				const silence = yield* overrun(
					work,
					graced(boundOf(unit.value, phase, spec.stall, spec.bounding))
				).pipe(
					Effect.flatMap(silentSince(worker, watched, spentByOf(worker))),
					Effect.forkIn(scope)
				)
				worker.running = Option.some({ unit: unit.value, phase, silence })
			})

		/**
		 * Strands kind `kind` once it can run nothing: none of its workers can start (unstartable) and none of them is live
		 * or starting. Its intake then gives every unit of it back lost with the report of its last worker that could not
		 * start, those queued by then first, and each queued later as it is queued (a search isolating a lost case queues
		 * its series' list, or its cases one at a time, runner/search.ts witnessOf), so no evaluator waits on a kind no
		 * worker will run. The intake is the lost one before any unit is answered, since an answer resumes its search at
		 * once, which may queue its next round.
		 */
		const strandedIf = (kind: string) =>
			Option.map(Option.fromUndefinedOr(unstartable.get(kind)), (failure) => {
				if (
					lostKinds.has(kind) ||
					Arr.some(
						Arr.fromIterable(workers.values()),
						(other) => other.of === kind && other.stage !== "evicting"
					)
				) {
					return
				}
				lostKinds.set(kind, failure)
				for (const unit of scheduler.drain(kind)) {
					answer(unit, doneWith(unit.work, lostResult(failure.report, failure.lostBy)))
				}
			})

		/**
		 * A worker that cannot start (it failed before it was ready, or ended before it was): the pool forks no further
		 * worker of its kind (unstartable), and once no worker of the kind is live or starting the kind is stranded
		 * (strandedIf), its place given to the other kinds as it exits. The first failure of a kind is its report: a
		 * worker that said why it fails, or was not ready within a load's bound, then exits, and its exit says less.
		 */
		const breaks = (worker: Worker, report: string, lostBy: LostBy) =>
			Effect.sync(() => {
				if (!unstartable.has(worker.of)) {
					unstartable.set(worker.of, { report, lostBy })
				}
			})

		/** Ends the judge of a worker's start (the "forked" event's), once it is ready or has ended, reading it as it runs. */
		const startJudged = (worker: Worker): Effect.Effect<void> =>
			Effect.suspend(() =>
				Option.match(worker.starting, {
					onNone: () => Effect.void,
					onSome: (judge) =>
						Effect.andThen(
							Effect.sync(() => {
								worker.starting = Option.none()
							}),
							Fiber.interrupt(judge)
						)
				})
			)

		/**
		 * A worker's close as the pool's own close makes it: the worker disconnected and waited for, as it exits on its own
		 * once its finalizers have run (its services released, a coverage dump written), judged meanwhile as a load is
		 * (loadBoundOf): a close that keeps working is waited for however long it takes, and one whose process tree does
		 * not move over a whole stall window is ended, its stall said with what it last wrote. No clock ends a worker: a
		 * fixed grace (SILENCE_GRACE_MILLIS) ended every worker still closing at it by SIGKILL, mid-finalizer whenever its
		 * release took longer than the grace (lane TEARDOWN, 2026-11-28).
		 */
		const workerClosed = (worker: Worker): Effect.Effect<void> =>
			Effect.raceFirst(
				Effect.callback<void>((resume) => {
					if (worker.child.exitCode !== null || worker.child.signalCode !== null) {
						resume(Effect.void)
						return
					}
					worker.child.once("exit", () => resume(Effect.void))
					if (worker.child.connected) {
						worker.child.disconnect()
					}
				}),
				watchedWork(worker).pipe(
					Effect.flatMap((work) => overrun(work, loadBoundOf(spec.stall))),
					Effect.flatMap((verdict) =>
						Console.error(
							`toolchain-test: worker ${String(worker.index)} did not end as its pool closed, its close stalled, so it is ended: ${overrunText(verdict)}; what it last wrote:\n${worker.output}`
						)
					)
				)
			)
		/**
		 * Handles one event of a worker, in the pool's one fiber. A worker's exit vacates its place and forgets its
		 * scheduling first, before it answers a unit, a retire or a revocation, each of which may resume a search that
		 * queues at once: so nothing queued then is given to the exited worker, and the place is forked for whatever the
		 * queue wants (place).
		 */
		const handle = (event: Event): Effect.Effect<void> =>
			Effect.gen(function* () {
				now = yield* clock.elapsed
				const worker = event.worker
				switch (event.kind) {
					case "forked": {
						const judge = yield* watchedWork(worker).pipe(
							Effect.flatMap((work) => overrun(work, graced(loadBoundOf(spec.stall)))),
							Effect.flatMap((verdict) =>
								Queue.offer(events, { kind: "unready", worker, overrun: verdict })
							),
							Effect.asVoid,
							Effect.forkIn(scope)
						)
						worker.starting = Option.some(judge)
						return
					}
					case "unready":
						if (worker.stage === "starting" && workers.get(worker.index) === worker) {
							yield* breaks(
								worker,
								`a worker was not ready within a load's bound of ${formatted(loadBoundOf(spec.stall).cpu)} of CPU and the stall window of ${formatted(loadBoundOf(spec.stall).stall)}, and the grace (its runner config's load never ended, or its services never came), so it is ended and not forked again: ${overrunText(event.overrun)}; what it last wrote:\n${worker.output}`,
								{ kind: "bound", overrun: event.overrun }
							)
							yield* endGroup(worker.child)
						}
						return
					case "error":
						worker.output = Str.slice(-OUTPUT_TAIL)(`${worker.output}\n${event.error}\n`)
						yield* endGroup(worker.child)
						return
					case "sent":
						if (Option.isNone(worker.running)) {
							yield* watch(worker, event.unit, importing)
						}
						return
					case "silent":
						if (watching(worker, event.watched)) {
							worker.ended = Option.some({
								kind: "silent",
								overrun: event.overrun,
								spentBy: event.spentBy
							})
							yield* Option.match(
								event.watched.kind === "drain" ? worker.draining : Option.none(),
								{
									onNone: () => Effect.void,
									onSome: ({ unit }) =>
										Console.error(
											`toolchain-test: worker ${String(worker.index)} still ran the cleanup of a case of ${unit.property} that it had stopped as hung and answered, past that unit's bound, so it is ended and what it had not started is given to another: ${overrunText(event.overrun)}; ${event.spentBy}; what it last wrote:\n${worker.output}`
										)
								}
							)
							yield* endGroup(worker.child)
						}
						return
					case "retiring":
						yield* rerunNext(worker)
						return
					case "evicting":
						yield* workerClosed(worker).pipe(
							Effect.andThen(endGroup(worker.child)),
							Effect.forkIn(scope)
						)
						return
					case "exit": {
						yield* startJudged(worker)
						yield* endGroup(worker.child)
						const wasReady = worker.stage !== "starting"
						const lost = yield* settle(worker)
						yield* undrain(worker)
						const requeued = Arr.filter(worker.sent, (unit) =>
							Option.match(lost, {
								onNone: () => true,
								onSome: (running) => running.unit.id !== unit.id
							})
						)
						worker.sent = []
						if (workers.get(worker.index) === worker) {
							workers.delete(worker.index)
						}
						scheduler.forget(worker.index)
						if (!wasReady) {
							yield* breaks(
								worker,
								`a worker ended (${event.signal ?? `exit ${event.code}`}) before it was ready, so it is not forked again; what it last wrote:\n${worker.output}`,
								lostOtherwise
							)
						}
						scheduler.requeue(requeued)
						const how = event.signal ?? `exit ${event.code}`
						yield* unwatchRerun(
							worker,
							Option.some(
								`its first evaluation on a worker, run again warm to measure its warm-up (runner/protocol.ts Rerun), was lost with the worker, which ended (${how}) ${endedBy(worker.ended)}; ${heardText(worker.heard, now)}; what it last wrote:\n${worker.output}`
							)
						)
						for (const retiring of worker.retiring) {
							Deferred.doneUnsafe(retiring.retired, Effect.succeedNone)
						}
						worker.retiring = []
						Option.map(lost, ({ unit, phase }) => {
							spent(unit.property, { casesWall: heldBy(worker) })
							const report = `${lostIn(phase, spec.stall)} ended (${how}) ${endedBy(worker.ended)}; ${heardText(worker.heard, now)}; what it last wrote:\n${worker.output}`
							const done = doneWith(unit.work, lostResult(report, lostByOf(worker.ended)))
							finish(worker, unit, done)
							answer(unit, done)
						})
						handBack(worker, [])
						strandedIf(worker.of)
						feedAll()
						return
					}
					case "message": {
						const decoded = decode(event.message)
						if (Option.isNone(decoded)) {
							worker.ended = Option.some({
								kind: "unread",
								message: Str.slice(0, OUTPUT_TAIL)(Inspectable.toStringUnknown(event.message, 0))
							})
							yield* endGroup(worker.child)
							return
						}
						const received = decoded.value
						worker.heard = Option.some({ kind: received.kind, at: now })
						switch (received.kind) {
							case "ready":
								worker.usage.started = received.cpu
								worker.usage.reported = received.cpu
								starts.set(worker.of, {
									count: (starts.get(worker.of)?.count ?? 0) + 1,
									millis: (starts.get(worker.of)?.millis ?? 0) + received.millis
								})
								worker.stage = "live"
								yield* startJudged(worker)
								if (!sampling) {
									send(worker, { kind: "cut" })
								}
								feedAll()
								return
							case "failed":
								worker.output = Str.slice(-OUTPUT_TAIL)(`${worker.output}${received.message}\n`)
								if (worker.stage === "starting") {
									yield* breaks(worker, received.message, lostOtherwise)
								}
								return
							case "readying":
								yield* watch(worker, received.unit, importing)
								return
							case "opening":
								yield* watch(worker, received.unit, {
									kind: "opening",
									budget: received.budget
								})
								return
							case "readied":
								worker.usage.reported = received.total
								Option.map(
									Arr.findFirst(worker.sent, (sent) => sent.id === received.unit),
									(unit) => {
										scheduler.readied(worker.index, unit.module, unit.property, {
											importing: received.imported,
											opening: Math.max(0, received.millis - received.imported)
										})
										worker.readyingMillis += received.millis
										answeredOn(worker, unit.property, received.drained)
										spent(unit.property, {
											readyingCpu: received.cpu,
											childrenCpu: childrenMillis(received.children),
											readyingWall: received.millis,
											imports: [received.importedCpu],
											modules: [received.importedModules],
											backends: received.backends
										})
										afterFinished(scheduler, view, apply, worker.index, unit.module)
										grow()
									}
								)
								return
							case "started":
								yield* watch(worker, received.unit, evaluating)
								return
							case "done": {
								worker.usage.reported = received.cpu
								const unit = Arr.findFirst(worker.sent, (sent) => sent.id === received.unit)
								if (Option.isSome(unit)) {
									yield* settle(worker)
									spans.set(unit.value.id, Math.max(0, now - worker.occupiedSince))
									const held = heldBy(worker)
									const done = givenBy(worker, unit.value, received.answer)
									scheduler.occupied(worker.index, unit.value.property, ranOf(done).cases, held)
									spent(unit.value.property, { casesWall: held })
									finish(worker, unit.value, done)
									if (received.answer.kind === "ran" && received.answer.draining) {
										yield* drains(worker, unit.value)
									} else {
										scheduler.ran(worker.index, unit.value, view)
									}
									place(Option.some(worker.index))
									afterFinished(scheduler, view, apply, worker.index, unit.value.module)
									grow()
									answer(unit.value, done)
								}
								return
							}
							case "misused": {
								const marks = lateUses.get(received.unit) ?? new Map<number, Printed>()
								marks.set(received.at, received.printed)
								lateUses.set(received.unit, marks)
								return
							}
							case "observed": {
								const made = received.made
								if (made !== null && !ownBy.has(made)) {
									ownBy.set(made, received.observation)
								}
								switch (received.owner.kind) {
									case "property":
										return
									case "need": {
										const need = needOn(worker, received.owner.need)
										need.observed = Option.orElse(need.observed, () =>
											Option.some(received.observation)
										)
										return
									}
									case "worker":
										worker.observed = Option.orElse(worker.observed, () =>
											Option.some(received.observation)
										)
										return
								}
							}
							case "waiting":
								yield* worker.told.entered
								return
							case "waited":
								yield* worker.told.left
								return
							case "observing":
								worker.told.observing(received.cpu)
								return
							case "retired": {
								worker.usage.reported = received.total
								const rerun = received.rerun
								answeredOn(worker, received.property, rerun.drained)
								spent(received.property, {
									casesCpu: -rerun.warmUp,
									readyingCpu: rerun.warmUp + rerun.cpu,
									childrenCpu: childrenMillis(rerun.children),
									readyingWall: rerun.millis,
									backends: rerun.backends
								})
								if (
									Option.exists(
										worker.rerunning,
										(rerunning) => rerunning.retiring.property === received.property
									)
								) {
									yield* unwatchRerun(worker, Option.none())
								}
								feedAll()
								return
							}
							case "drained": {
								worker.usage.reported = received.cpu
								const drained = yield* undrain(worker)
								Option.map(drained, ({ unit }) => {
									spent(unit.property, { casesWall: heldBy(worker) })
									answeredOn(worker, unit.property, received.drained)
								})
								feedAll()
								return
							}
							case "closure": {
								const module = received.module
								yield* closures.hashOf(module).pipe(
									Effect.result,
									Effect.flatMap((hashed) =>
										Effect.sync(() => {
											send(worker, {
												kind: "closure",
												module,
												answer: Result.match(hashed, {
													onSuccess: (hash) => ({ kind: "hashed", hash }),
													onFailure: (failure) => ({ kind: "unhashed", message: failure.message })
												})
											})
										})
									),
									Effect.forkIn(scope)
								)
								return
							}
							case "revoked": {
								const revoked = new Set(received.units)
								const given = Arr.filter(worker.sent, (unit) => revoked.has(unit.id))
								worker.sent = Arr.filter(worker.sent, (unit) => !revoked.has(unit.id))
								handBack(worker, given)
								feedAll()
								return
							}
						}
					}
				}
			})

		yield* Queue.take(events).pipe(
			Effect.flatMap((event) =>
				Effect.andThen(
					handle(event),
					Effect.forEach(Arr.fromIterable(workers.values()), rerunNext, { discard: true })
				)
			),
			Effect.forever,
			Effect.forkIn(scope)
		)
		yield* Effect.addFinalizer(() =>
			Effect.andThen(
				Effect.sync(() => {
					closing = true
				}),
				Effect.forEach(
					Arr.fromIterable(workers.values()),
					(worker) => Effect.andThen(workerClosed(worker), endGroup(worker.child)),
					{ concurrency: "unbounded", discard: true }
				)
			).pipe(Effect.uninterruptible)
		)

		const enqueue = (kind: string, work: Work, ahead: number): Unit => {
			unitIds += 1
			const { property, cases } = workOf(work)
			const unit: Unit = {
				id: unitIds,
				kind,
				work,
				property,
				module: kindModule(kind, moduleOfLabel(property)),
				cases,
				ahead,
				done: Deferred.makeUnsafe<Done>()
			}
			intake(unit)
			return unit
		}

		/**
		 * Queues one round of a search, `ahead` dependent rounds after it in its plan, and gives back what each unit gave,
		 * in order, through the first that `stops`: the units after it that have not started are taken out of the queue,
		 * and those that have run to their end are not read. A search that stops waiting (a witness that failed while its
		 * rotating stream was out) takes its unstarted units out too. The round adds to its property's timeline (Timed):
		 * one round, its longest unit's span on a worker to its chain, and the rest of its wall time, from queued to its
		 * last unit read, to its time queued.
		 */
		const ranInOrder = <A>(
			kind: string,
			works: ReadonlyArray<Work>,
			ahead: number,
			read: (done: Done) => A,
			stops: (read: A) => boolean
		): Effect.Effect<ReadonlyArray<readonly [Unit, A]>> =>
			Effect.gen(function* () {
				now = yield* clock.elapsed
				const units = Arr.map(works, (work) => enqueue(kind, work, ahead))
				Option.map(Arr.head(units), (first) => roundOpened(first.property))
				for (const module of new Set(Arr.map(units, (unit) => unit.module))) {
					afterQueued(scheduler, view, apply, module)
				}
				grow()
				const given: Array<readonly [Unit, A]> = []
				const timed = Effect.flatMap(clock.elapsed, (ended) =>
					Effect.sync(() => {
						let longest = 0
						for (const unit of units) {
							longest = Math.max(longest, spans.get(unit.id) ?? 0)
							spans.delete(unit.id)
						}
						Option.map(Arr.head(units), (first) => roundClosed(first.property, longest, ended))
					})
				)
				return yield* Effect.gen(function* () {
					for (const [at, unit] of units.entries()) {
						const answered = yield* Deferred.await(unit.done)
						const done = read(answered)
						given.push([unit, done])
						if (stops(done)) {
							scheduler.drop(new Set(Arr.map(Arr.drop(units, at + 1), (other) => other.id)))
							return given
						}
					}
					return given
				}).pipe(
					Effect.onInterrupt(() =>
						Effect.sync(() => {
							scheduler.drop(new Set(Arr.map(Arr.drop(units, given.length), (other) => other.id)))
						})
					),
					Effect.ensuring(timed)
				)
			})

		/**
		 * The evaluator of kind `kind`: its units run on workers of the kind alone. `width` counts the kind's idle workers
		 * less its queued units; `workers` is every place of the pool, which a worker of any kind may come to hold.
		 */
		const evaluatorFor = (kind: string): Evaluator => ({
			evaluate: (batches, stop, ahead) =>
				Effect.map(
					ranInOrder(
						kind,
						Arr.map(batches, (batch): Work => ({ kind: "cases", batch })),
						ahead,
						resultsOf,
						(results) => Arr.some(results, stop)
					),
					(given) => {
						const marked = withLateUses(
							Arr.map(given, ([, results]) => results),
							(batchAt, at) =>
								Option.flatMap(Arr.get(given, batchAt), ([unit]) =>
									Option.fromUndefinedOr(lateUses.get(unit.id)?.get(at))
								),
							stop
						)
						for (const [unit] of given) {
							lateUses.delete(unit.id)
						}
						return marked
					}
				),
			series: (orders, ahead) =>
				Effect.map(
					ranInOrder(
						kind,
						Arr.map(orders, (series): Work => ({ kind: "series", series })),
						ahead,
						seriesRanOf,
						(ran) => ran.stopped.kind === "stopped"
					),
					Arr.map(([, ran]) => ran)
				),
			count: (order, ahead) =>
				Effect.map(
					ranInOrder(kind, [{ kind: "count", count: order }], ahead, countAnswerOf, () => false),
					(given): CountAnswer =>
						Option.match(Arr.head(given), {
							onNone: () => ({ kind: "stopped", result: lostResult(uncounted, lostOtherwise) }),
							onSome: ([, counted]) => counted
						})
				),
			list: (series, ahead) =>
				Effect.map(
					ranInOrder(kind, [{ kind: "list", list: series }], ahead, listedOf, () => false),
					(given): Listed =>
						Option.match(Arr.head(given), {
							onNone: () => ({ kind: "stopped", result: lostResult(unlisted, lostOtherwise) }),
							onSome: ([, listed]) => listed
						})
				),
			width: Effect.sync(() =>
				widthOf(
					Arr.filter(
						Arr.fromIterable(workers.values()),
						(worker) => worker.of === kind && idle(worker)
					).length - scheduler.queuedOf(kind)
				)
			),
			workers: most,
			ended: (property) =>
				Effect.flatMap(clock.elapsed, (elapsed) =>
					Effect.sync(() => {
						now = elapsed
						scheduler.ended(property)
						feedAll()
					})
				),
			sampling: Effect.sync(() => sampling)
		})
		/**
		 * The pool's usage as it stands (Pool usage): its properties', and a copy of each worker process's. Named, so a
		 * count of this process's calls (calls.ts) tells its reads apart (runner/run.test.ts aRunLooksEachTimelineUpOnce).
		 */
		const usageNow = (): PoolUsage => ({
			properties: Arr.fromIterable(properties.values()),
			workers: Arr.map(processes, (usage) => ({ ...usage })),
			children: childrenStated
		})
		return {
			evaluatorOf: evaluatorFor,
			cut: Effect.sync(() => {
				sampling = false
				for (const worker of workers.values()) {
					if (worker.stage === "live") {
						send(worker, { kind: "cut" })
					}
				}
			}),
			retire: (property) =>
				Effect.suspend(() =>
					Effect.flatMap(
						Effect.forEach(
							Arr.filter(
								Arr.fromIterable(workers.values()),
								(worker) => worker.stage === "live" && worker.child.connected
							),
							(worker) =>
								Option.match(Option.fromUndefinedOr(worker.ran.get(property)), {
									onNone: () =>
										Effect.sync(() => {
											send(worker, { kind: "retire", property })
											return Option.none<Deferred.Deferred<Option.Option<string>>>()
										}),
									onSome: (again) => {
										worker.ran.delete(property)
										const retired = Deferred.makeUnsafe<Option.Option<string>>()
										worker.retiring = [...worker.retiring, { property, again, retired }]
										return Effect.as(
											Queue.offer(events, { kind: "retiring", worker }),
											Option.some(retired)
										)
									}
								})
						),
						(waits) => Effect.map(Effect.forEach(Arr.getSomes(waits), Deferred.await), Arr.getSomes)
					)
				),
			usage: Effect.sync(usageNow),
			begun: (label) => Deferred.await(beginOf(label)),
			timeline: (label) => Effect.sync(() => timelineOf(properties.get(label) ?? unused(label))),
			observed: (label) =>
				Effect.sync((): Observed => ({
					unclean: Option.fromUndefinedOr(uncleanBy.get(label)),
					traces: Arr.map(
						Arr.fromIterable(tracedUpTo.get(label) ?? new Map<ReadonlyArray<KeyedRead>, number>()),
						([reads, upTo]): WorkerReads => ({ reads, upTo })
					),
					own: Option.fromUndefinedOr(ownBy.get(label)),
					readBy: readBy.get(label) ?? "none"
				}))
		}
	})
