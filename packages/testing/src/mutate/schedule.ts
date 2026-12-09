import { Array as Arr, Effect, Schema, type Scope } from "effect"
import { servingOf } from "#coverage.ts"
import type { Loading } from "#mutate/checkout.ts"
import { type MutantPool, type Serves, Unstarted, type WorkerImage } from "#mutate/pool.ts"
import { type Property, type PropertyId, runNeedsOf } from "#property.ts"
import type { Limits } from "#runner/limits.ts"
import { type Evaluator, type Finding, unwritten } from "#runner/protocol.ts"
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
 * One stage of a trial: the image its workers start from, for the stage's scope (a mutant's text written, a tree lent),
 * the properties they run, in order, and what the stage is to its trial (`label`), which a red verdict names.
 */
export type Stage<E, L> = Readonly<{
	image: Effect.Effect<WorkerImage, E, Scope.Scope>
	properties: Arr.NonEmptyReadonlyArray<Subject>
	label: L
}>

/**
 * A trial: one mutant (or probe, or coverage pass) against properties, in stages run in order on fresh workers of each
 * stage's image until a property goes red: a mutant's stages are the ways its properties load the repository's code
 * (checkout.ts Loading), and a kill's are its mutant and then, a survivor on workers that load the code in-process, its
 * mutant written on disk.
 */
export type Trial<E, L> = Arr.NonEmptyReadonlyArray<Stage<E, L>>

/**
 * How a property went red: its witnesses' finding (a witness case that failed, hung, misused its case or was lost, a
 * required situation no witness reached, a kept token that no longer runs as it says, or an exhaustion past counting),
 * or its workers would not start from the stage's image at all.
 */
export type Red =
	| Readonly<{ kind: "found"; finding: Finding }>
	| Readonly<{ kind: "unstarted"; message: string }>

/** What a trial found: the first property that went red, in which stage, and how, or none. */
export type TrialVerdict<L> =
	| Readonly<{ kind: "red"; stage: L; property: PropertyId; red: Red }>
	| Readonly<{ kind: "green" }>

/**
 * The first of `subjects` to go red under its witnesses on `evaluator`'s workers, run in order; green when each
 * passes.
 */
const firstRed = <L>(
	run: WitnessRun,
	evaluator: Evaluator,
	stage: L,
	subjects: ReadonlyArray<Subject>
): Effect.Effect<TrialVerdict<L>> => {
	const [subject, ...rest] = subjects
	return subject === undefined
		? Effect.succeed({ kind: "green" })
		: Effect.flatMap(
				subject.property.search({
					...run,
					id: subject.id,
					evaluator,
					reach: "witnesses",
					bestSoFar: unwritten
				}),
				(verdict): Effect.Effect<TrialVerdict<L>> =>
					verdict.kind === "failed"
						? Effect.succeed({
								kind: "red",
								stage,
								property: subject.id,
								red: { kind: "found", finding: verdict.finding }
							})
						: firstRed(run, evaluator, stage, rest)
			)
}

/**
 * What a stage's properties need of its workers (mutate/pool.ts Serves): the mode their coverage starts in before they
 * load a module, the one that serves them all (coverage.ts servingOf), and the run needs their needs read.
 */
const servesOf = (properties: Arr.NonEmptyReadonlyArray<Subject>): Serves => ({
	coverage: servingOf(Arr.map(properties, (subject) => subject.property.coverage)),
	runs: runNeedsOf(Arr.map(properties, (subject) => subject.property.needs))
})

/** One stage on `workers` fresh workers of its image, for the stage's scope: the first of its properties to go red. */
const stageOn = <E, L>(
	pool: MutantPool<E>,
	run: WitnessRun,
	workers: Width,
	stage: Stage<E, L>
): Effect.Effect<TrialVerdict<L>, E> =>
	stage.image.pipe(
		Effect.flatMap((image) =>
			pool.lease(image, workers, servesOf(stage.properties)).pipe(
				Effect.flatMap((evaluator) => firstRed(run, evaluator, stage.label, stage.properties)),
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

/** A trial's stages run in order by `staged`, until one goes red. */
const trialOn = <E, L>(
	staged: Staged<E, L>,
	stages: ReadonlyArray<Stage<E, L>>
): Effect.Effect<TrialVerdict<L>, E> => {
	const [stage, ...rest] = stages
	return stage === undefined
		? Effect.succeed({ kind: "green" })
		: staged(stage).pipe(
				Effect.filterOrElse(
					(verdict) => verdict.kind === "red",
					() => trialOn(staged, rest)
				)
			)
}

/**
 * How a trial runs one of its stages: on fresh workers of the stage's image, a lease of the trial's own width for the
 * stage's scope, which no other stage's case ever runs on, to the first of its properties to go red, or green.
 */
export type Staged<E, L> = (stage: Stage<E, L>) => Effect.Effect<TrialVerdict<L>, E>

/**
 * A trial that decides its own stages: given how it runs one (Staged), it runs the stages it decides, one after
 * another, and gives what they found. A Trial is the plainest, its stages in order until one goes red; a kill's goes on
 * from what its kill stage found (mutate/kills.ts).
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
