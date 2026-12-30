import { Array as Arr, Effect, Option, Ref } from "effect"
import { callCounting } from "#calls.ts"
import type { CoverageMode } from "#coverage.ts"
import { array, element, type Gen, int, shuffled } from "#gen.ts"
import { failedWhole, lostWhole, passedWhole, wholeFindingOf } from "#mutate/foreign.ts"
import type { MutantPool, Serves, WorkerImage } from "#mutate/pool.ts"
import { oneCase } from "#mutate/processes.fixtures.ts"
import { type Red, type Runs, SHARINGS, type Sharing, type TrialVerdict } from "#mutate/schedule.ts"
import { Property, PropertyId } from "#property.ts"
import {
	type Batch,
	type CaseResult,
	type Finding,
	lostOtherwise,
	type Reach,
	unopenedResult,
	type Verdict
} from "#runner/protocol.ts"
import { type Width, widthOf } from "#workers.ts"

/** The properties a stage's draw names. */
const NAMES = ["p0", "p1", "p2", "p3"] as const

/** The modes a property's workers' coverage may start in. */
const COVERAGES = ["none", "calls", "blocks"] as const

/**
 * How a property goes on a stage's image: green, red by its checks (its case failed), red by its run (its case lost
 * with its worker), or unopened (a need of it did not open), its checks' red in a trial and its run's in a control
 * (schedule.ts Runs).
 */
const GOES = ["green", "red by its checks", "red by its run", "unopened"] as const

type Goes = (typeof GOES)[number]

/**
 * A stage as drawn: what it runs (a control or a trial, schedule.ts Runs), its properties, distinct and in order, how
 * each goes on the stage's image, and the mode its workers' coverage serves each in (property.ts Property coverage):
 * blocks where it guides its search by blocks, calls where its needs count calls, none otherwise.
 */
type DrawnStage = Readonly<{
	runs: Runs
	properties: Arr.NonEmptyReadonlyArray<
		Readonly<{ name: string; goes: Goes; coverage: CoverageMode }>
	>
}>

/** A case: the pool's width, the trials, each its stages, and how they share the pool. */
type Schedule = Readonly<{
	width: Width
	trials: ReadonlyArray<Arr.NonEmptyReadonlyArray<DrawnStage>>
	sharing: Sharing
}>

/**
 * What the fake pool saw over a run: among it, each lease's stage (by its image's STAGE) and the coverage mode it asked.
 */
export type Seen = Readonly<{
	live: number
	most: number
	open: number
	leased: ReadonlyArray<number>
	coverages: ReadonlyArray<readonly [stage: string, coverage: CoverageMode]>
	strays: ReadonlyArray<string>
	reaches: ReadonlyArray<Reach>
}>

export const unseen: Seen = {
	live: 0,
	most: 0,
	open: 0,
	leased: [],
	coverages: [],
	strays: [],
	reaches: []
}

/** The need the fake pool says a property's case could not have (ANSWERS). */
const NEED = "the fake's need"

/**
 * What the fake's one case found: unopened when its need did not open, else as a run whole finds it
 * (mutate/foreign.ts wholeFindingOf).
 */
const fakeFindingOf = (id: string, results: ReadonlyArray<CaseResult>): Option.Option<Finding> =>
	Option.orElse(
		Arr.findFirst(results, ({ outcome }) =>
			outcome.kind === "unopened"
				? Option.some<Finding>({ kind: "unopened", need: outcome.need, message: outcome.message })
				: Option.none()
		),
		() => wholeFindingOf(id, results)
	)

/**
 * A property whose search orders one case under its identity and reads its verdict from the result (fakeFindingOf):
 * red by its checks when the case failed, by its run when it was lost, unopened when its need did not open. It records
 * the reach every search ran with. Its workers' coverage serves it in `coverage`: it guides its search by blocks, or
 * its needs count calls, or neither.
 */
export const fakeProperty = (seen: Ref.Ref<Seen>, coverage: CoverageMode): Property =>
	new Property({
		kind: "explore",
		situations: [],
		oracle: { kind: "unstated" },
		kept: [],
		kills: [],
		needs: coverage === "calls" ? { calls: callCounting } : {},
		guide: coverage === "blocks" ? { kind: "blocks", files: ["guided.ts"] } : { kind: "notes" },
		keep: () => ({ kind: "unfound", why: "a fixture keeps nothing" }),
		exhaustible: () => Option.none(),
		search: (run) =>
			Effect.gen(function* () {
				yield* Ref.update(seen, (s) => ({ ...s, reaches: [...s.reaches, run.reach] }))
				const results = yield* run.evaluator.evaluate(
					[oneCase(run.id, run.limits.deadline)],
					() => true,
					0
				)
				return Option.match(fakeFindingOf(run.id, Arr.flatten(results)), {
					onNone: (): Verdict => ({
						kind: "exhausted",
						cases: 1,
						box: "one fake case",
						measures: []
					}),
					onSome: (finding): Verdict => ({ kind: "failed", finding })
				})
			}),
		replay: () =>
			Effect.succeed({ kind: "exhausted", cases: 1, box: "one fake case", measures: [] }),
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

/** The image key of stage `stage` of trial `trial`, which its leases are known by. */
export const keyOf = (trial: number, stage: number) => `${String(trial)}/${String(stage)}`

/**
 * The fake pool: a lease's evaluator fails the case of a property red by its checks on its image's stage, loses the
 * case of one red by its run, and passes every other, yielding once per case so leases overlap; a case of a property
 * the stage does not run is a stray. Live workers are counted as leases open and close.
 */
export const fakePool = (
	width: Width,
	stages: ReadonlyMap<string, DrawnStage>,
	seen: Ref.Ref<Seen>
): MutantPool<never> => ({
	width,
	lease: (image: WorkerImage, workers: number, { coverage }: Serves) =>
		Effect.acquireRelease(
			seen.pipe(
				Ref.update((s) => ({
					...s,
					live: s.live + workers,
					most: Math.max(s.most, s.live + workers),
					leased: [...s.leased, workers],
					coverages: [...s.coverages, [image.env["STAGE"] ?? "", coverage] as const]
				})),
				Effect.as({
					series: () => Effect.succeed([]),
					count: () => Effect.succeed({ kind: "uncountable" } as const),
					list: () => Effect.succeed({ kind: "listed", cases: [] } as const),
					evaluate: (batches: ReadonlyArray<Batch>) =>
						Effect.forEach(batches, (batch) =>
							Effect.forEach(batch, (order) => {
								const red = Option.flatMap(
									Option.fromUndefinedOr(stages.get(image.env["STAGE"] ?? "")),
									(stage) => Arr.findFirst(stage.properties, (p) => p.name === order.property)
								)
								return Option.match(red, {
									onNone: () =>
										seen.pipe(
											Ref.update((s) => ({ ...s, strays: [...s.strays, order.property] })),
											Effect.as(passedWhole)
										),
									onSome: (p) => Effect.as(Effect.yieldNow, ANSWERS[p.goes])
								})
							})
						),
					width: Effect.succeed(workers),
					workers,
					ended: () => Effect.void,
					sampling: Effect.succeed(true)
				})
			),
			() => Ref.update(seen, (s) => ({ ...s, live: s.live - workers }))
		)
})

/** How the fake pool answers the case of a property that goes each way. */
const ANSWERS = {
	green: passedWhole,
	"red by its checks": failedWhole("red on this image"),
	"red by its run": lostWhole("red on this image"),
	unopened: unopenedResult(NEED, "red on this image")
} as const satisfies Readonly<Record<Goes, unknown>>

/** How a property named `name` that goes `goes` on a stage that `runs` turns red: by its checks or by its run. */
const redOfGoes = (name: string, runs: Runs, goes: Exclude<Goes, "green">): Red => {
	switch (goes) {
		case "red by its checks":
			return {
				kind: "checked",
				finding: { kind: "rejected", where: name, report: "red on this image" }
			}
		case "red by its run":
			return {
				kind: "unchecked",
				finding: {
					kind: "lost",
					phase: "floor",
					where: name,
					by: lostOtherwise,
					report: "red on this image",
					witness: { kind: "unnamed", why: "a check run whole draws no case a token could name" }
				}
			}
		case "unopened": {
			const finding = { kind: "unopened", need: NEED, message: "red on this image" } as const
			return runs === "trial" ? { kind: "checked", finding } : { kind: "unchecked", finding }
		}
	}
}

/** Each red of a trial's properties, run one at a time, its stages and their properties in order. */
const redsOf = (stages: ReadonlyArray<DrawnStage>) =>
	Arr.flatMap(stages, (stage, index) =>
		Arr.flatMap(stage.properties, (p) =>
			p.goes === "green"
				? []
				: [
						{
							kind: "red",
							stage: index,
							property: PropertyId(p.name),
							red: redOfGoes(p.name, stage.runs, p.goes)
						} as const
					]
		)
	)

/**
 * The verdict a trial must get: its stages and properties run one at a time, the first red by its checks; else the
 * first red by its run; else green.
 */
export const expectedOf = (stages: ReadonlyArray<DrawnStage>): TrialVerdict<number> => {
	const reds = redsOf(stages)
	return Arr.findFirst(reds, (one) => one.red.kind === "checked").pipe(
		Option.orElse(() => Arr.head(reds)),
		Option.getOrElse((): TrialVerdict<number> => ({ kind: "green" }))
	)
}

/** Whether a trial's properties, run in order, go red by their run before one goes red by its checks. */
export const checkedPastRunOf = (stages: ReadonlyArray<DrawnStage>): boolean => {
	const kinds = Arr.map(redsOf(stages), (one) => one.red.kind)
	const checked = kinds.indexOf("checked")
	const run = kinds.indexOf("unchecked")
	return checked > run && run >= 0
}

/**
 * A stage: a control or a trial, and one to three of the properties, distinct, each going one of the four ways, each
 * served by a coverage mode of its own.
 */
const stageGen: Gen<DrawnStage> = (source) => {
	const first = source.draw(element(NAMES))
	const rest = source.draw(
		shuffled(
			Arr.filter(NAMES, (name) => name !== first),
			{ min: 0, max: 2 }
		)
	)
	return {
		runs: source.draw(element(["control", "trial"] as const)),
		properties: Arr.map(Arr.prepend(rest, first), (name) => ({
			name,
			goes: source.draw(element(GOES)),
			coverage: source.draw(element(COVERAGES))
		}))
	}
}

/** A trial: one or two stages. */
const trialGen: Gen<Arr.NonEmptyReadonlyArray<DrawnStage>> = (source) =>
	Arr.prepend(source.draw(array(stageGen, { min: 0, max: 1 })), source.draw(stageGen))

/** A case: a pool one to eight wide, up to twelve trials, and either way of sharing the pool. */
export const scheduleGen: Gen<Schedule> = (source) => ({
	width: widthOf(source.draw(int(1, 8))),
	trials: source.draw(array(trialGen, { min: 0, max: 12 })),
	sharing: source.draw(element(SHARINGS))
})
