import { Array as Arr, Effect, Schema, type Scope } from "effect"
import { servingOf } from "#coverage.ts"
import type { Loading } from "#mutate/checkout.ts"
import { type MutantPool, type Serves, Unstarted, type WorkerImage } from "#mutate/pool.ts"
import { type Property, type PropertyId, runNeedsOf } from "#property.ts"
import type { Limits } from "#runner/limits.ts"
import { type Evaluator, type Finding, unwritten } from "#runner/protocol.ts"
import { findingLines, headlineOf } from "#runner/report.ts"
import { type Width, widthOf } from "#workers.ts"

/**
 * A property as the mutator runs it: its identity, the property, and how its workers load the repository's code
 * (`loadingOf` its needs, read once where the runner discovers it).
 */
export type Subject = Readonly<{ id: PropertyId; property: Property; loading: Loading }>

/**
 * What a witness search runs with besides its evaluator: the run's seed, which no witness reads (the floor and the
 * steered phase are fixed by the property's identity), and the runner's limits.
 */
export type WitnessRun = Readonly<{ seed: number; limits: Limits }>

/**
 * What a stage runs its properties on: the code as it stands (`control`: a kill's baseline, a coverage pass), or a
 * mutant (`trial`). A trial runs only properties whose control went green on this run (mutate/kills.ts tries a kill
 * past its property's baseline alone, mutate/operators.ts a mutant against the properties its coverage pass ran), so
 * every need a trial's property takes opened on the code as it stands, on this machine, in this run.
 */
export type Runs = "control" | "trial"

/**
 * One stage of a trial: the image its workers start from, for the stage's scope (a mutant's text written, a tree lent),
 * what it runs (Runs), the properties they run, in order, and what the stage is to its trial (`label`), which a red
 * verdict names.
 */
export type Stage<E, L> = Readonly<{
	image: Effect.Effect<WorkerImage, E, Scope.Scope>
	runs: Runs
	properties: Arr.NonEmptyReadonlyArray<Subject>
	label: L
}>

/**
 * A trial: one mutant (or probe, or coverage pass) against properties, in stages run in order on fresh workers of each
 * stage's image until a property's checks go red (Checked): a mutant's stages are the ways its properties load the
 * repository's code (checkout.ts Loading), and a kill's are its mutant and then, a survivor on workers that load the
 * code in-process, its mutant written on disk.
 */
export type Trial<E, L> = Arr.NonEmptyReadonlyArray<Stage<E, L>>

/** A need of a property that did not open on a worker, or failed a case there. */
type Unopened = Extract<Finding, Readonly<{ kind: "unopened" }>>

/**
 * The findings a property's checks make of its cases, its assertions and its cases' own guard: a witness case that
 * failed its assertion, a check run whole that said red, a required situation no witness reached, a kept token that no
 * longer runs as it says, a case its guard judged hung (its work stalled or spent past its deadline, waits to run and
 * declared waits counted out), or a case used after it ended; and in a trial, a need that did not open, which its
 * control opened on this run (Runs). Each is a fact of the code the workers loaded, which no machine's load brings
 * about.
 */
type CheckedFinding =
	| Extract<
			Finding,
			Readonly<{ kind: "falsified" | "rejected" | "unreached" | "stale" | "hung" | "misused" }>
	  >
	| Unopened

/**
 * The findings a property's run makes, never its checks: a witness case lost with its worker (its pool ended the
 * worker past its bound, its guard stalled with it, the worker died, or no worker of its lease could start, as a
 * mutant's image that throws while a worker loads its own modules ends them all), an exhaustion's space not counted
 * within its deadline, a failure that did not reproduce alone; and in a control, a need that did not open, which
 * nothing on this run opened.
 */
type RunFinding =
	| Extract<Finding, Readonly<{ kind: "lost" | "uncountable" | "unreproduced" }>>
	| Unopened

/**
 * How a property went red. By its checks (`checked`, CheckedFinding), so with a mutant applied the red is the mutant's.
 * By its run (`unchecked`, RunFinding), or its lease's pool would not start for the stage's image at all (`unstarted`,
 * pool.ts Unstarted: the compile cache its workers would read has no directory). A
 * red by its run is no check of the code: the machine's load brings each about as well as a mutant (a worker starved
 * or frozen past its bound, a need's open starved past its budget where nothing opened it before), so it says nothing
 * of a mutant, which it leaves unjudged (mutate/verdict.ts).
 */
export type Red =
	| Readonly<{ kind: "checked"; finding: CheckedFinding }>
	| Readonly<{ kind: "unchecked"; finding: RunFinding }>
	| Readonly<{ kind: "unstarted"; message: string }>

/** A red by its property's checks. */
export type Checked = Extract<Red, Readonly<{ kind: "checked" }>>

/** A red by its property's run, its workers or the machine's load, never its checks. */
export type Unchecked = Exclude<Red, Checked>

/**
 * How a witness finding turned its property red on a stage that `runs` (Runs): by its checks, or by its run; a need
 * that did not open by its checks in a trial, its control having opened it, and by its run in a control.
 */
const redOf = (runs: Runs, finding: Finding): Red => {
	switch (finding.kind) {
		case "falsified":
		case "rejected":
		case "unreached":
		case "stale":
		case "hung":
		case "misused":
			return { kind: "checked", finding }
		case "unopened":
			return runs === "trial" ? { kind: "checked", finding } : { kind: "unchecked", finding }
		case "lost":
		case "uncountable":
		case "unreproduced":
			return { kind: "unchecked", finding }
	}
}

/**
 * What turned a property red, on one line: the runner's own report of its witnesses' finding (runner/report.ts), its
 * headline and each line below it, so an unopened need names the need and why it failed and a hung case its token.
 */
export const redText = (red: Red): string =>
	red.kind === "unstarted"
		? `its workers would not start: ${red.message}`
		: Arr.join([headlineOf(red.finding), ...findingLines(red.finding)], "; ")

/**
 * What a trial found: the first property whose checks went red, in which stage, and how; else the first that went red
 * by its run; or none.
 */
export type TrialVerdict<L> =
	| Readonly<{ kind: "red"; stage: L; property: PropertyId; red: Red }>
	| Readonly<{ kind: "green" }>

/**
 * `items` judged in order by `judge` until one's checks go red, which no later item runs past; else, every item run,
 * the first that went red by its run (`sofar`, green until one does), since a red by its run says nothing of the code
 * and a later item's checks may yet see the mutant; else green.
 */
const untilChecked = <A, L, E>(
	items: ReadonlyArray<A>,
	judge: (item: A) => Effect.Effect<TrialVerdict<L>, E>,
	sofar: TrialVerdict<L>
): Effect.Effect<TrialVerdict<L>, E> => {
	const [item, ...rest] = items
	return item === undefined
		? Effect.succeed(sofar)
		: judge(item).pipe(
				Effect.filterOrElse(
					(verdict) => verdict.kind === "red" && verdict.red.kind === "checked",
					(verdict) => untilChecked(rest, judge, sofar.kind === "green" ? verdict : sofar)
				)
			)
}

/**
 * A stage's properties searched in order under their witnesses on `evaluator`'s workers, until one's checks go red
 * (untilChecked), each red judged by what the stage runs (redOf); green when each passes.
 */
const searchedOn = <L>(
	run: WitnessRun,
	evaluator: Evaluator,
	{ label, runs, properties }: Stage<unknown, L>
): Effect.Effect<TrialVerdict<L>> =>
	untilChecked(
		properties,
		(subject) =>
			Effect.map(
				subject.property.search({
					...run,
					id: subject.id,
					evaluator,
					reach: "witnesses",
					bestSoFar: unwritten
				}),
				(verdict): TrialVerdict<L> =>
					verdict.kind === "failed"
						? { kind: "red", stage: label, property: subject.id, red: redOf(runs, verdict.finding) }
						: { kind: "green" }
			),
		{ kind: "green" }
	)

/**
 * What a stage's properties need of its workers (mutate/pool.ts Serves): the mode their coverage starts in before they
 * load a module, the one that serves them all (coverage.ts servingOf), and the run needs their needs read.
 */
const servesOf = (properties: Arr.NonEmptyReadonlyArray<Subject>): Serves => ({
	coverage: servingOf(Arr.map(properties, (subject) => subject.property.coverage)),
	runs: runNeedsOf(Arr.map(properties, (subject) => subject.property.needs))
})

/**
 * One stage on `workers` fresh workers of its image, for the stage's scope: the first of its properties whose checks go
 * red, else the first red by its run (searchedOn).
 */
const stageOn = <E, L>(
	pool: MutantPool<E>,
	run: WitnessRun,
	workers: Width,
	stage: Stage<E, L>
): Effect.Effect<TrialVerdict<L>, E> =>
	stage.image.pipe(
		Effect.flatMap((image) =>
			pool.lease(image, workers, servesOf(stage.properties)).pipe(
				Effect.flatMap((evaluator) => searchedOn(run, evaluator, stage)),
				Effect.catchIf(Schema.is(Unstarted), (unstarted): Effect.Effect<TrialVerdict<L>> =>
					Effect.succeed({
						kind: "red",
						stage: stage.label,
						property: Arr.headNonEmpty(stage.properties).id,
						red: { kind: "unstarted", message: unstarted.message }
					})
				)
			)
		),
		Effect.scoped
	)

/** A trial's stages run in order by `staged`, until one's checks go red (untilChecked). */
const trialOn = <E, L>(
	staged: Staged<E, L>,
	stages: ReadonlyArray<Stage<E, L>>
): Effect.Effect<TrialVerdict<L>, E> => untilChecked(stages, staged, { kind: "green" })

/**
 * How a trial runs one of its stages: on fresh workers of the stage's image, a lease of the trial's own width for the
 * stage's scope, which no other stage's case ever runs on, to the first of its properties whose checks go red, else the
 * first red by its run, or green.
 */
export type Staged<E, L> = (stage: Stage<E, L>) => Effect.Effect<TrialVerdict<L>, E>

/**
 * A trial that decides its own stages: given how it runs one (Staged), it runs the stages it decides, one after
 * another, and gives what they found. A Trial is the plainest, its stages in order until one's checks go red; a kill's
 * goes on from what its kill stage found (mutate/kills.ts).
 */
export type Judging<E, L, A> = (staged: Staged<E, L>) => Effect.Effect<A, E>

/**
 * How many workers each trial of a run of `trials` trials leases from a pool `width` wide: the width split evenly among
 * the trials, at least one. With as many trials as workers or more, each runs on one worker and `width` run at once;
 * with fewer, each spreads its cases over its share and all run at once, so the workers leased never pass the width.
 */
export const shareOf = (width: Width, trials: number): Width => widthOf(width / Math.max(1, trials))

/**
 * How a run's trials share the pool: spread, each leasing an even split of the width (shareOf), so that a few trials
 * still fill it; or one each, a worker a trial, for a coverage pass, whose workers start dearly (no compile cache,
 * V8's coverage on, a dump to write) for witnesses that gain little from being spread. Either way as many trials run
 * at once as the width allows, and the workers leased at once never pass it.
 */
export const SHARINGS = ["spread", "one each"] as const

export type Sharing = (typeof SHARINGS)[number]

/** How many workers each trial of `trials` leases from a pool `width` wide, as `sharing` shares it. */
const LEASED: Readonly<Record<Sharing, (width: Width, trials: number) => Width>> = {
	spread: shareOf,
	"one each": () => widthOf(1)
}

/**
 * The verdicts of `trials` on `pool`, in the trials' order: each property of each stage searched under its witnesses
 * alone (reach "witnesses": kept tokens, the floor stream and the steered phase, or an exhaustion's every case, never
 * the rotating stream, so a verdict is the same on every run seed), on workers of the trial's own, as many as
 * `sharing` gives it, started fresh from the stage's image, which no other trial's case ever runs on; never more
 * workers leased at once than the pool's width. A worker never outlives its stage.
 */
export const trialsOn = <E, L>(
	pool: MutantPool<E>,
	run: WitnessRun,
	trials: ReadonlyArray<Trial<E, L>>,
	sharing: Sharing
): Effect.Effect<ReadonlyArray<TrialVerdict<L>>, E> =>
	judgingsOn(
		pool,
		run,
		Arr.map(
			trials,
			(stages): Judging<E, L, TrialVerdict<L>> =>
				(staged) =>
					trialOn(staged, stages)
		),
		sharing
	)

/**
 * What `judgings` found on `pool`, in their order, each run as trialsOn runs a trial: its stages' properties searched
 * under their witnesses alone, each stage on workers of the judging's own, as many as `sharing` gives it, started fresh
 * from the stage's image; never more workers leased at once than the pool's width.
 */
export const judgingsOn = <E, L, A>(
	pool: MutantPool<E>,
	run: WitnessRun,
	judgings: ReadonlyArray<Judging<E, L, A>>,
	sharing: Sharing
): Effect.Effect<ReadonlyArray<A>, E> => {
	const workers = LEASED[sharing](pool.width, judgings.length)
	return Effect.forEach(
		judgings,
		(judging) => judging((stage) => stageOn(pool, run, workers, stage)),
		{
			concurrency: pool.width
		}
	)
}
