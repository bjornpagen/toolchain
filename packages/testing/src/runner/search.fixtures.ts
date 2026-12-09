import { regex } from "arkregex"
import { Array as Arr, Effect, Option, Order, type Scope, String as Str } from "effect"
import { CHANNEL, channelMixes, channelOf, channelReal } from "#channel.fixtures.ts"
import { rotatingLengthOf } from "#features.fixtures.ts"
import { type Residual, residualOf, tallyOf } from "#features.ts"
import {
	type Aimed,
	aimed,
	array,
	boolean,
	constant,
	element,
	finite,
	followed,
	type Gen,
	int,
	map,
	type Steered,
	steered
} from "#gen.ts"
import {
	type Case,
	type Kept,
	type NeedContext,
	type Property,
	property,
	ReplayToken
} from "#property.ts"
import { floorSeed, rotatingSeed } from "#random.ts"
import { type Drawn, type ReplayCase, replayOf, replayTokenOf } from "#replay.ts"
import { inlineEvaluator, searchInline } from "#runner/inline.ts"
import { type Limits, needStallMillis, runnerLimits } from "#runner/limits.ts"
import {
	type Batch,
	type CaseOrder,
	type CasePhase,
	type CaseResult,
	type Evaluator,
	type Finding,
	lostOtherwise,
	lostResult,
	type Printed,
	type Reach,
	type SeriesOrder,
	type SeriesRan,
	unwritten,
	type Verdict,
	workOf
} from "#runner/protocol.ts"
import type { ModuleClosure, RunValues, WorkerIndex } from "#runner/services.ts"
import { sample } from "#source.ts"
import { shortlex } from "#tape.ts"

/**
 * What the meta-tests of the runner's searches share: an inner search run as a meta-test states it (its identity, run
 * seed, reach, limits and width), on an evaluator in this process that judges as many batches at once as the width it
 * is given, as a pool of that many workers would; and the readings of a verdict the properties compare.
 */

/** An inner search's run: its property's identity, the run's seed, which cases it runs, its limits and its width. */
export type InnerRun = Readonly<{
	id: string
	seed: number
	reach: Reach
	limits: Limits
	stall: number
	width: number
}>

/** The results of judged batches, in batch order, through the first batch holding a result `stop` holds of. */
const throughStop = (
	judged: ReadonlyArray<ReadonlyArray<CaseResult>>,
	stop: (result: CaseResult) => boolean
): ReadonlyArray<ReadonlyArray<CaseResult>> =>
	Option.match(
		Arr.findFirstIndex(judged, (batch) => Arr.some(batch, stop)),
		{ onNone: () => judged, onSome: (at) => Arr.take(judged, at + 1) }
	)

/**
 * What a search run in this process needs from its caller: every need's context but the worker index, which is 0, the
 * module closures, which the inline evaluator hashes for the package it runs in, and the run need values, which it
 * opens itself.
 */
type InProcess = Exclude<NeedContext, WorkerIndex | ModuleClosure | RunValues> | Scope.Scope

/**
 * An evaluator of one property in this process that judges `width` batches at once and gives back their results in
 * batch order through the first that stops its search, starting no batch after a group whose results stopped it: the
 * pool's contract, at a width the meta-test draws, so a property can hold a search to finding the same at every width.
 * Each of its `width` lanes is the library's inline evaluator (runner/inline.ts), with its own needs, as a worker has.
 */
const widthEvaluator = (
	inner: Property,
	width: number,
	stall: number
): Effect.Effect<Evaluator, never, InProcess> =>
	Effect.gen(function* () {
		const lanes = yield* Effect.forEach(
			Array.from({ length: width }, (_, lane) => lane),
			() => inlineEvaluator(inner, stall)
		)
		const one = (batch: Batch, lane: number) =>
			Option.match(Arr.get(lanes, lane), {
				onNone: () => Effect.die(`no lane ${lane} of ${width}`),
				onSome: (evaluator) =>
					Effect.map(
						evaluator.evaluate([batch], () => false, 0),
						(results) => Arr.flatten(results)
					)
			})
		const drawn = (series: SeriesOrder, lane: number) =>
			Option.match(Arr.get(lanes, lane), {
				onNone: () => Effect.die(`no lane ${lane} of ${width}`),
				onSome: (evaluator) => evaluator.series([series], 0)
			})
		const evaluator: Evaluator = {
			evaluate: (batches, stop) =>
				Effect.gen(function* () {
					const judged: Array<ReadonlyArray<CaseResult>> = []
					for (const group of Arr.chunksOf(batches, width)) {
						const results = yield* Effect.forEach(group, one, { concurrency: "unbounded" })
						for (const batch of results) {
							judged.push(batch)
						}
						if (Arr.some(results, (batch) => Arr.some(batch, stop))) {
							return throughStop(judged, stop)
						}
					}
					return judged
				}),
			series: (orders) =>
				Effect.gen(function* () {
					const summaries: Array<SeriesRan> = []
					for (const group of Arr.chunksOf(orders, width)) {
						const ran = yield* Effect.forEach(group, drawn, { concurrency: "unbounded" })
						for (const summary of Arr.flatten(ran)) {
							summaries.push(summary)
							if (summary.stopped.kind === "stopped") {
								return summaries
							}
						}
					}
					return summaries
				}),
			count: (order) =>
				Option.match(Arr.get(lanes, 0), {
					onNone: () => Effect.die(`no lane 0 of ${width}`),
					onSome: (lane) => lane.count(order, 0)
				}),
			list: (series) =>
				Option.match(Arr.get(lanes, 0), {
					onNone: () => Effect.die(`no lane 0 of ${width}`),
					onSome: (lane) => lane.list(series, 0)
				}),
			width: Effect.succeed(width),
			workers: width,
			ended: () => Effect.void,
			sampling: Effect.succeed(true)
		}
		return evaluator
	})

/** An inner search's verdict: the property's search, run as `run` states, on an evaluator of its width. */
export const searchedAt = (
	inner: Property,
	run: InnerRun
): Effect.Effect<Verdict, never, InProcess> =>
	Effect.flatMap(widthEvaluator(inner, run.width, run.stall), (evaluator) =>
		inner.search({
			id: run.id,
			seed: run.seed,
			reach: run.reach,
			limits: run.limits,
			evaluator,
			bestSoFar: unwritten
		})
	)

/**
 * An inner search's verdict and each token it wrote out as its shrink's best so far (protocol.ts SearchRun bestSoFar),
 * in the order it wrote them, on an evaluator of the run's width.
 */
export const bestsSoFarAt = (
	inner: Property,
	run: InnerRun
): Effect.Effect<
	Readonly<{ verdict: Verdict; written: ReadonlyArray<string> }>,
	never,
	InProcess
> =>
	Effect.gen(function* () {
		const evaluator = yield* widthEvaluator(inner, run.width, run.stall)
		const written: Array<string> = []
		const verdict = yield* inner.search({
			id: run.id,
			seed: run.seed,
			reach: run.reach,
			limits: run.limits,
			evaluator,
			bestSoFar: (token) =>
				Effect.sync(() => {
					written.push(token)
				})
		})
		return { verdict, written }
	})

/**
 * An inner search's verdict and how it cut its series: for each call it made of its evaluator's `series`, in order, how
 * many cases each series of that call holds, on an evaluator of the run's width.
 */
export const seriesCutAt = (
	inner: Property,
	run: InnerRun
): Effect.Effect<
	Readonly<{ verdict: Verdict; cuts: ReadonlyArray<ReadonlyArray<number>> }>,
	never,
	InProcess
> =>
	Effect.gen(function* () {
		const evaluator = yield* widthEvaluator(inner, run.width, run.stall)
		const cuts: Array<ReadonlyArray<number>> = []
		const recording: Evaluator = {
			...evaluator,
			series: (orders, ahead) =>
				Effect.andThen(
					Effect.sync(() => {
						cuts.push(Arr.map(orders, (series) => workOf({ kind: "series", series }).cases))
					}),
					evaluator.series(orders, ahead)
				)
		}
		const verdict = yield* inner.search({
			id: run.id,
			seed: run.seed,
			reach: run.reach,
			limits: run.limits,
			evaluator: recording,
			bestSoFar: unwritten
		})
		return { verdict, cuts }
	})

/** An inner exhaustion of a space of `values` cases, 0 to one less, whose every case passes. */
export const spaceOf = (values: number): Property =>
	property.exhaust(finite(int(0, values - 1)), {
		box: `the ${values} values from 0`,
		needs: {},
		situations: [],
		check: () => () => Effect.void,
		oracle: planted,
		kept: [],
		kills: []
	})

/** `count` cases cut into series of `size` each, the last holding what is left. */
export const cutOf = (count: number, size: number): ReadonlyArray<number> =>
	Array.from({ length: Math.ceil(count / size) }, (_, at) => Math.min(size, count - at * size))

/** The cuts of a search's series as one comparable list: each call's series sizes, the calls in a fixed order. */
export const cutsKey = (cuts: ReadonlyArray<ReadonlyArray<number>>): ReadonlyArray<string> =>
	Arr.sort(
		Arr.map(cuts, (cut) => Arr.join(Arr.map(cut, String), ",")),
		Order.String
	)

/** A token's case replayed alone, as `toolchain-test replay` replays it, on an evaluator of the run's width. */
export const replayedAt = (
	inner: Property,
	run: InnerRun,
	token: string
): Effect.Effect<Verdict, never, InProcess> =>
	Effect.flatMap(widthEvaluator(inner, run.width, run.stall), (evaluator) =>
		inner.replay(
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

/** A full run of an inner search at the runner's own limits, one batch at a time. */
export const fullRun = (id: string, seed: number): InnerRun => ({
	id,
	seed,
	reach: "full",
	limits: runnerLimits,
	stall: needStallMillis,
	width: 1
})

/** Every 32-bit run seed. */
export const seeds: Gen<number> = int(0, 2 ** 32 - 1)

/** A width a pool may have: one worker to a few dozen. */
export const widths: Gen<number> = int(1, 24)

/** A search's finding, when its verdict is a failure. */
export const findingOf = (verdict: Verdict): Option.Option<Finding> =>
	verdict.kind === "failed" ? Option.some(verdict.finding) : Option.none()

/** Whether `values` comes before `than` in shortlex order: shorter, or as long and smaller at its first difference. */
export const shortlexBelow = (
	values: ReadonlyArray<number>,
	than: ReadonlyArray<number>
): boolean =>
	shortlex(Float64Array.from(values), values.length, Float64Array.from(than), than.length) === -1

/** The values a token replays, when it reads and names a tape. */
export const tokenValues = (token: string): Effect.Effect<Option.Option<ReadonlyArray<number>>> =>
	replayOf(token).pipe(
		Effect.option,
		Effect.map(
			Option.flatMap((replay) =>
				replay.replayed.kind === "tape" ? Option.some(replay.replayed.values) : Option.none()
			)
		)
	)

/** The kind of a verdict, a failure named by its finding's kind. */
export const verdictKind = (verdict: Verdict): string =>
	verdict.kind === "failed" ? verdict.finding.kind : verdict.kind

/** Values of 0..9 tagged with whether an aim drew them: the plain space, and the aim's. */
const tagged = (aimedAt: boolean): Gen<Readonly<{ value: number; aimed: boolean }>> =>
	map(int(0, 9), (value) => ({ value, aimed: aimedAt }))

/** The oracle of an inner search: a property planted to exercise the search itself. */
const planted = {
	kind: "specification",
	name: "a property planted to exercise the search itself"
} as const

/** An inner search over 0..9 whose every case passes. */
export const passing: Property = property.explore(int(0, 9), {
	needs: {},
	situations: [],
	check: () => () => Effect.void,
	oracle: planted,
	kept: [],
	kills: []
})

/** The space of a streamed inner search: 0 to 99. */
const streamSpace = int(0, 99)

/** The situations a streamed inner search's cases note: each value's residue modulo seven. */
const RESIDUES = [
	"residue 0",
	"residue 1",
	"residue 2",
	"residue 3",
	"residue 4",
	"residue 5",
	"residue 6"
] as const

/** The residue a streamed case of `value` notes. */
const residueOf = (value: number) => Arr.getUnsafe(RESIDUES, value % RESIDUES.length)

/** The rare situations a streamed inner search's cases note: each of the values 0, 1 and 2, one case in a hundred. */
const RARE = ["value 0", "value 1", "value 2"] as const

/** What a streamed inner search's case may note. */
type StreamedFeature = (typeof RESIDUES)[number] | (typeof RARE)[number]

/**
 * The situations a streamed case of `value` notes: its residue modulo seven, and the value itself when it is a rare
 * one, so a stream often reaches something new past its opening round and runs more rounds.
 */
const notesOfValue = (value: number): ReadonlySet<StreamedFeature> =>
	new Set<StreamedFeature>([residueOf(value), ...Option.toArray(Arr.get(RARE, value))])

/**
 * The most cases a streamed inner search's rotating stream can run to its bound, past what any of its streams reaches:
 * ten situations, each new one restarting the run of cases its bound needs.
 */
const STREAMED_MOST = 4000

/** A drawn streamed inner search: its window, width and run seed, and the values its property fails on. */
export type StreamedShape = Readonly<{
	window: number
	width: number
	seed: number
	failing: ReadonlyArray<number>
}>

/** Streamed inner searches: windows of 1 to 16, and none to two failing values of 0..99. */
export const streamedShapes: Gen<StreamedShape> = (source) => ({
	window: source.draw(int(1, 16)),
	width: source.draw(widths),
	seed: source.draw(seeds),
	failing: Arr.dedupe(source.draw(array(streamSpace, { min: 0, max: 2 })))
})

/**
 * An inner exploration over 0..99 whose property records every value it sees, notes what it reaches (notesOfValue),
 * and fails on each of `failing`.
 */
export const streamed = (
	failing: ReadonlyArray<number>
): Readonly<{ seen: () => ReadonlyArray<number>; property: Property }> => {
	const seen: Array<number> = []
	return {
		seen: () => seen,
		property: property.explore(streamSpace, {
			needs: {},
			situations: RESIDUES,
			check: (_resources, c: Case<StreamedFeature>) => (value) =>
				Effect.suspend(() => {
					seen.push(value)
					c.noteAll(notesOfValue(value))
					return Arr.contains(failing, value) ? Effect.die("a failing value") : Effect.void
				}),
			oracle: planted,
			kept: [],
			kills: []
		})
	}
}

/**
 * The values of a streamed inner search's rotating stream under `id` and `seed`, in order: its first cases through the
 * first after which its bound meets the runner's target, read case by case (features.fixtures.ts rotatingLengthOf).
 */
export const streamOf = (id: string, shape: StreamedShape): ReadonlyArray<number> => {
	const values = sample(streamSpace, rotatingSeed(shape.seed, floorSeed(id)), STREAMED_MOST)
	return Arr.take(
		values,
		rotatingLengthOf((index) => notesOfValue(Arr.getUnsafe(values, index)))
	)
}

/** Where a falsified case was found in its stream: the place its finding names. */
const AT_CASE = regex(", case (?<at>\\d+)$")

/** The place in its stream of the case a failed search's finding names, when it names one. */
export const rotatingCaseOf = (verdict: Verdict): Option.Option<number> =>
	Option.flatMap(findingOf(verdict), (finding) =>
		"where" in finding
			? Option.map(Option.fromNullishOr(AT_CASE.exec(finding.where)?.groups.at), Number)
			: Option.none()
	)

/** The residual of a streamed search whose rotating cases were `values`, each added to its tally alone, in order. */
export const residualOfValues = (values: ReadonlyArray<number>): Residual => {
	const tally = tallyOf("independent")
	for (const value of values) {
		tally.add(notesOfValue(value))
	}
	return residualOf(tally.tally())
}

/** An inner search over 0..9, each value beside one of 0..1000, whose property fails, whatever the value, when that
 * second is `threshold` or more. */
export const drawsFrom = (threshold: number): Property =>
	property.explore(
		followed(int(0, 9), () => int(0, 1000)),
		{
			needs: {},
			situations: [],
			check:
				() =>
				([, drew]) =>
					drew >= threshold ? Effect.die("drew too much") : Effect.void,
			oracle: planted,
			kept: [],
			kills: []
		}
	)

/** An inner search over pairs of 0..9 that requires "rare". */
export const drawsOnce: Property = property.explore(
	followed(int(0, 9), () => int(0, 9)),
	{
		needs: {},
		situations: ["rare"],
		check: (_resources, c) => () =>
			Effect.sync(() => {
				c.note("rare")
			}),
		oracle: planted,
		kept: [],
		kills: []
	}
)

/** How a replayed token no longer runs as it says. */
export const STALE_KINDS = [
	"a requirement it does not declare",
	"draws left over",
	"draws run out"
] as const

export type StaleKind = (typeof STALE_KINDS)[number]

/**
 * A stale token's case for `drawsOnce`, whose cases take two values: steered by an undeclared requirement, one value
 * too many, or one too few.
 */
export const staleCases: Gen<readonly [StaleKind, ReplayCase]> = (source) => {
	const kind = source.draw(element(STALE_KINDS))
	switch (kind) {
		case "a requirement it does not declare":
			return [
				kind,
				{
					kind: "tape",
					drawn: { kind: "steered", pending: [source.draw(int(1, 8))] },
					values: [source.draw(int(0, 9)), source.draw(int(0, 9))]
				}
			]
		case "draws left over":
			return [
				kind,
				{
					kind: "tape",
					drawn: { kind: "unsteered" },
					values: [source.draw(int(0, 9)), source.draw(int(0, 9)), source.draw(int(0, 9))]
				}
			]
		case "draws run out":
			return [
				kind,
				{ kind: "tape", drawn: { kind: "unsteered" }, values: [source.draw(int(0, 9))] }
			]
	}
}

/**
 * An inner search over 0..9, each value beside one of 0..2^30, requiring "rare", which its property notes only when
 * that second is `magic`,
 * and which keeps the case `kept` names. A magic value in the middle of the range is one neither the random chooser's
 * lean toward the ends nor its floor's few dozen cases reach, so only the kept case reaches "rare".
 */
export const rareByDraw = (magic: number, kept: ReadonlyArray<Kept>): Property =>
	property.explore(
		followed(int(0, 9), () => int(0, 2 ** 30)),
		{
			needs: {},
			situations: ["rare"],
			check:
				(_resources, c) =>
				([, drew]) =>
					Effect.sync(() => {
						if (drew === magic) {
							c.note("rare")
						}
					}),
			oracle: planted,
			kept,
			kills: []
		}
	)

/**
 * A batched inner search's shape: its window, its batches, whether it requires the residues, its kept values, its floor
 * and steered budget.
 */
export type BatchedShape = Readonly<{
	window: number
	batches: number
	required: boolean
	kept: ReadonlyArray<number>
	floor: number
	steered: number
	width: number
	seed: number
}>

/**
 * Batched inner searches over 0..99: windows of 1 to 40 cases checked in 1 to 8 batches, required residues or none, up
 * to four kept values, a floor of up to 15 cases and a steered budget of up to 60.
 */
export const batchedShapes: Gen<BatchedShape> = (source) => ({
	window: source.draw(int(1, 40)),
	batches: source.draw(int(1, 8)),
	required: source.draw(boolean),
	kept: source.draw(array(streamSpace, { min: 0, max: 4 })),
	floor: source.draw(int(0, 15)),
	steered: source.draw(int(0, 60)),
	width: source.draw(widths),
	seed: source.draw(seeds)
})

/**
 * A batched inner search over 0..99 (property.batched) of `shape`'s window and batches, noting each value's residue
 * modulo seven (required, when the shape requires them) and keeping each of the shape's kept values, every case
 * passing; with the size of each batch its checkAll was given, in the order checked.
 */
export const batchedOf = (
	id: string,
	shape: BatchedShape,
	batches: number
): Readonly<{ checked: () => ReadonlyArray<number>; property: Property }> => {
	const checked: Array<number> = []
	return {
		checked: () => checked,
		property: property.batched(streamSpace, {
			needs: {},
			situations: shape.required ? RESIDUES : [],
			window: shape.window,
			batches,
			checkAll: () => (cases) =>
				Effect.sync(() => {
					checked.push(cases.length)
					return Arr.map(cases, ([value, c]) => {
						c.note(residueOf(value))
						return Effect.void
					})
				}),
			oracle: planted,
			kept: Arr.map(shape.kept, (value) =>
				keptOf(id, { kind: "tape", drawn: { kind: "unsteered" }, values: [value] })
			),
			kills: []
		})
	}
}

/**
 * An inner search's verdict and the batches each of its evaluator's `evaluate` calls sent, in order, each by how many
 * cases it holds, on an evaluator of the run's width.
 */
export const evaluationsAt = (
	inner: Property,
	run: InnerRun
): Effect.Effect<
	Readonly<{ verdict: Verdict; sent: ReadonlyArray<ReadonlyArray<number>> }>,
	never,
	InProcess
> =>
	Effect.gen(function* () {
		const evaluator = yield* widthEvaluator(inner, run.width, run.stall)
		const sent: Array<ReadonlyArray<number>> = []
		const recording: Evaluator = {
			...evaluator,
			evaluate: (batches, stop, ahead) =>
				Effect.andThen(
					Effect.sync(() => {
						sent.push(Arr.map(batches, (batch) => batch.length))
					}),
					evaluator.evaluate(batches, stop, ahead)
				)
		}
		const verdict = yield* inner.search({
			id: run.id,
			seed: run.seed,
			reach: run.reach,
			limits: run.limits,
			evaluator: recording,
			bestSoFar: unwritten
		})
		return { verdict, sent }
	})

/** A kept regression of `id`'s case `replayed`, kept today. */
export const keptOf = (id: string, replayed: ReplayCase): Kept => ({
	token: ReplayToken(replayTokenOf(id, replayed)),
	reason: "a case the meta-test keeps",
	since: "2026-11-16"
})

/** An inner search over 0..9, each value beside one of 0..1000, whose property fails when that second is 990 or more. */
export const rareDraw = (kept: ReadonlyArray<Kept>): Property =>
	property.explore(
		followed(int(0, 9), () => int(0, 1000)),
		{
			needs: {},
			situations: [],
			check:
				() =>
				([, drew]) =>
					drew >= 990 ? Effect.die("a rare draw") : Effect.void,
			oracle: planted,
			kept,
			kills: []
		}
	)

/**
 * An inner stateful search of a channel that keeps a dropped message (channel.fixtures.ts), so a run that drops a send
 * and then receives fails; its steps are its harness's draws, which a case prints beside its mix. It keeps `kept`.
 */
export const leakyChannel = (kept: ReadonlyArray<Kept>): Property =>
	property.stateful(
		{
			kind: "reactive",
			machine: CHANNEL,
			mix: channelMixes,
			real: () => () =>
				Effect.sync(() =>
					channelReal(channelOf({ capacity: 1, reorders: false, leaksDropped: true }))
				)
		},
		{ size: { min: 0, max: 16 }, needs: {}, situations: [], oracle: planted, kept, kills: [] }
	)

/** An inner search over 0..9 whose property records two decisions of the system under test, and keeps `kept`. */
export const observing = (
	decided: readonly [string, string],
	kept: ReadonlyArray<Kept>
): Property =>
	property.explore(int(0, 9), {
		needs: {},
		situations: [],
		check: (_resources, c) => () =>
			Effect.sync(() => {
				c.observe(decided[0])
				c.observe(decided[1])
			}),
		oracle: planted,
		kept,
		kills: []
	})

/**
 * An inner search requiring "x", which only a case an aim drew notes: whether each case it checked was drawn by the
 * aim, in the order checked, and the search. Its kept case is drawn by nothing.
 */
export const aimRecorder = (
	kept: ReadonlyArray<Kept>
): Readonly<{ aims: ReadonlyArray<boolean>; property: Property }> => {
	const aims: Array<boolean> = []
	return {
		aims,
		property: property.explore(aimed(tagged(false), { x: tagged(true) }), {
			needs: {},
			check: (_resources, c) => (drawnCase) =>
				Effect.sync(() => {
					aims.push(drawnCase.aimed)
					if (drawnCase.aimed) {
						c.note("x")
					}
				}),
			oracle: planted,
			kept: kept,
			kills: []
		})
	}
}

/**
 * An inner search requiring "x", which only a case an aim drew notes, whose property fails on the case it checks after
 * `floor` cases: with a floor of `floor` cases and none kept, the rotating stream's first.
 */
export const failsAfter = (floor: number): Property => {
	let checked = 0
	return property.explore(aimed(tagged(false), { x: tagged(true) }), {
		needs: {},
		check: (_resources, c) => (drawnCase) =>
			Effect.suspend(() => {
				checked += 1
				if (drawnCase.aimed) {
					c.note("x")
				}
				return checked > floor ? Effect.die("past the floor") : Effect.void
			}),
		oracle: planted,
		kept: [],
		kills: []
	})
}

/** The steering a token's case was drawn under, when the token reads. */
export const tokenDrawn = (token: string): Effect.Effect<Option.Option<Drawn>> =>
	replayOf(token).pipe(Effect.option, Effect.map(Option.map((replay) => replay.replayed.drawn)))

/** `count` copies of `value`. */
export const copiesOf = <A>(value: A, count: number): ReadonlyArray<A> =>
	Array.from({ length: count }, () => value)

/** A drawn exhaustion: a × b × c values, its width, and the deadline its count races. */
export type SpaceShape = Readonly<{
	a: number
	b: number
	c: number
	width: number
	deadline: number
}>

/** An inner exhaustion of the triples below `a`, `b` and `c`, and what it ran. */
export const pairsOf = (
	shape: SpaceShape
): Readonly<{ ran: () => number; seen: ReadonlySet<string>; property: Property }> => {
	let ran = 0
	const seen = new Set<string>()
	return {
		ran: () => ran,
		seen,
		property: property.exhaust(
			finite(
				(source) =>
					[
						source.draw(int(0, shape.a - 1)),
						source.draw(int(0, shape.b - 1)),
						source.draw(int(0, shape.c - 1))
					] as const
			),
			{
				box: "every triple of the drawn ranges",
				needs: {},
				situations: [],
				check:
					() =>
					([x, y, z]) =>
						Effect.gen(function* () {
							yield* Effect.yieldNow
							ran += 1
							seen.add(`${x} ${y} ${z}`)
						}),
				oracle: planted,
				kept: [],
				kills: []
			}
		)
	}
}

/** An inner exhaustion of every whole number below 2^53, too many to count, and how many cases it ran. */
export const endless = (): Readonly<{ ran: () => number; property: Property }> => {
	let ran = 0
	return {
		ran: () => ran,
		property: property.exhaust(finite(int(0, 2 ** 53 - 1)), {
			box: "every whole number below 2^53",
			needs: {},
			situations: [],
			check: () => () =>
				Effect.sync(() => {
					ran += 1
				}),
			oracle: planted,
			kept: [],
			kills: []
		})
	}
}

/**
 * What the width oracle draws: a space of `values` values, each beside one of `draws` more; "rare" noted by the
 * value `rareAt`; failing on the values `failing` at a draw of at least `from`; and the width it runs at beside one.
 */
export type WidthSketch = Readonly<{
	values: number
	draws: number
	rareAt: number
	failing: ReadonlyArray<number>
	from: number
	width: number
}>

export const widthSketches: Gen<WidthSketch> = (source) => {
	const values = source.draw(int(2, 12))
	const draws = source.draw(int(1, 3))
	return {
		values,
		draws,
		rareAt: source.draw(int(0, values - 1)),
		failing: Arr.dedupe(source.draw(array(int(0, values - 1), { min: 0, max: 3 }))),
		from: source.draw(int(0, draws)),
		width: source.draw(int(2, 24))
	}
}

/** The width oracle's inner exhaustion of a sketch. */
export const sketchExhaustion = (sketch: WidthSketch): Property =>
	property.exhaust(finite(followed(int(0, sketch.values - 1), () => int(0, sketch.draws - 1))), {
		box: "every value of the sketch's space, beside each of its draws",
		needs: {},
		situations: ["rare"],
		check:
			(_resources, c) =>
			([value, drew]) =>
				Effect.gen(function* () {
					yield* Effect.yieldNow
					if (value === sketch.rareAt) {
						c.note("rare")
					}
					if (Arr.contains(sketch.failing, value) && drew >= sketch.from) {
						return yield* Effect.die("falsified")
					}
				}),
		oracle: planted,
		kept: [],
		kills: []
	})

/** Inner identities: each fixes its own floor and steered streams, so a property covers several of each. */
const LABELS = [
	"inner a",
	"inner b",
	"inner c",
	"inner d",
	"inner e",
	"inner f",
	"inner g",
	"inner h"
] as const

const labels: Gen<string> = (source) => source.draw(element(LABELS))

/** How the coverage oracle's inner property reaches "rare": never, in one value of fifty, of five, or always. */
const RARE_REACHES = ["never", "one in fifty", "one in five", "always"] as const

export type RareReach = (typeof RARE_REACHES)[number]

const reachesRare = (rare: RareReach, value: number): boolean => {
	switch (rare) {
		case "never":
			return false
		case "one in fifty":
			return value % 50 === 1
		case "one in five":
			return value % 5 === 1
		case "always":
			return true
	}
}

/** One run of an inner search: its seed and its width. */
export type SeedAndWidth = Readonly<{ seed: number; width: number }>

const seedsAndWidths: Gen<SeedAndWidth> = (source) => ({
	seed: source.draw(seeds),
	width: source.draw(widths)
})

/** What the coverage oracle draws: an inner property's identity, how it reaches "rare", its steered budget, two runs. */
export type VerdictSketch = Readonly<{
	label: string
	rare: RareReach
	budget: number
	runs: readonly [first: SeedAndWidth, second: SeedAndWidth]
}>

export const verdictSketches: Gen<VerdictSketch> = (source) => ({
	label: source.draw(labels),
	rare: source.draw(element(RARE_REACHES)),
	budget: source.draw(int(0, 64)),
	runs: [source.draw(seedsAndWidths), source.draw(seedsAndWidths)]
})

/** The values an inner exploration of the coverage oracle draws. */
const innerValues: Gen<number> = int(0, 999)

/** The coverage oracle's inner exploration, and every value its witnesses checked. */
const witnessed = (
	rare: RareReach
): Readonly<{ values: ReadonlyArray<number>; property: Property }> => {
	const values: Array<number> = []
	return {
		values,
		property: property.explore(innerValues, {
			needs: {},
			situations: ["common", "rare"],
			check: (_resources, c) => (value) =>
				Effect.sync(() => {
					values.push(value)
					c.note("common")
					if (reachesRare(rare, value)) {
						c.note("rare")
					}
				}),
			oracle: planted,
			kept: [],
			kills: []
		})
	}
}

/** The limits of an inner run of the coverage oracle: the runner's, with the sketch's steered budget. */
export const witnessLimits = (budget: number): Limits => ({ ...runnerLimits, steered: budget })

/** The witness verdict of a coverage sketch's inner search at one seed and width, and its witnesses' values in order. */
export const witnessRun = (sketch: VerdictSketch, at: SeedAndWidth) =>
	Effect.suspend(() => {
		const inner = witnessed(sketch.rare)
		return Effect.map(
			searchedAt(inner.property, {
				id: sketch.label,
				seed: at.seed,
				reach: "witnesses",
				limits: witnessLimits(sketch.budget),
				stall: needStallMillis,
				width: at.width
			}),
			(verdict) => ({ verdict, witnesses: Arr.sort(inner.values, Order.Number) })
		)
	})

/** What the floor stream alone decides of a coverage verdict: met, unreachable, or left to the steered phase. */
export type FloorDecides = "met" | "unreachable" | "steered"

/** What a sketch's floor stream decides, from the floor's own cases, drawn as the search draws them. */
export const floorDecides = (sketch: VerdictSketch): FloorDecides => {
	if (sketch.rare === "never") {
		return "unreachable"
	}
	const floor = sample(innerValues, floorSeed(sketch.label), runnerLimits.floor)
	return Arr.some(floor, (value) => reachesRare(sketch.rare, value)) ? "met" : "steered"
}

/**
 * What the aimed-case oracle draws: an inner search's identity, the value a case aimed at its pending "rare" draws,
 * which no plain draw of 0..9 reaches, and the width it runs at.
 */
export type AimedSketch = Readonly<{ label: string; aimedAt: number; width: number }>

export const aimedSketches: Gen<AimedSketch> = (source) => ({
	label: source.draw(labels),
	aimedAt: source.draw(int(10, 99)),
	width: source.draw(widths)
})

/**
 * The aimed-case oracle's inner search: values of 0..9, a case aimed at "rare" drawing `aimedAt` instead, the one value
 * that reaches "rare" and fails, printed as the number.
 */
export const aimedSearch = (sketch: AimedSketch, kept: ReadonlyArray<Kept>): Property =>
	property.explore(aimed(int(0, 9), { rare: constant(sketch.aimedAt) }), {
		needs: {},
		check: (_resources, c) => (value) =>
			Effect.gen(function* () {
				if (value === sketch.aimedAt) {
					c.note("rare")
					return yield* Effect.die("falsified")
				}
			}),
		oracle: planted,
		kept,
		kills: [],
		show: String
	})

/**
 * What the steered-case oracle draws: an inner search's identity, how many situations it requires past its first (one
 * to four), its run seed and the width it runs at.
 */
export type SteeredSketch = Readonly<{
	label: string
	situations: number
	seed: number
	width: number
}>

export const steeredSketches: Gen<SteeredSketch> = (source) => ({
	label: source.draw(labels),
	situations: source.draw(int(1, 4)),
	seed: source.draw(seeds),
	width: source.draw(widths)
})

/** The situations a steered-case inner search may require: a closed vocabulary, as a sampled property's must be. */
const STEERED_SITUATIONS = ["s0", "s1", "s2", "s3", "s4"] as const

/** A situation a steered-case inner search may require. */
type SteeredSituation = (typeof STEERED_SITUATIONS)[number]

/** The situations a steered-case inner search requires: "s0" and `more` after it, up to four. */
export const steeredSituations = (more: number): Arr.NonEmptyReadonlyArray<SteeredSituation> => [
	"s0",
	...Arr.take(Arr.drop(STEERED_SITUATIONS, 1), more)
]

/** A value of the steered-case inner searches: the situations its case reaches, beside a draw of 0..9. */
type Reaching = Readonly<{ reaches: ReadonlyArray<SteeredSituation>; value: number }>

/** A draw of 0..9 whose case reaches `reaches`. */
const reaching = (reaches: ReadonlyArray<SteeredSituation>): Gen<Reaching> =>
	map(int(0, 9), (value) => ({ reaches, value }))

/**
 * The steered-case oracle's inner search over `space`, requiring `situations`: a case notes each situation its value
 * reaches and fails once it reaches every one, printed as the situations it reached.
 */
const reachingSearch = (
	situations: Arr.NonEmptyReadonlyArray<SteeredSituation>,
	space: Aimed<Reaching, SteeredSituation> | Steered<Reaching, SteeredSituation>
): Property =>
	property.explore(space, {
		needs: {},
		situations,
		check: (_resources, c) => (value) =>
			Effect.gen(function* () {
				c.noteAll(value.reaches)
				if (value.reaches.length === situations.length) {
					return yield* Effect.die("falsified")
				}
			}),
		oracle: planted,
		kept: [],
		kills: [],
		show: (value) => Arr.join(value.reaches, " ")
	})

/**
 * The steered inner search: a case reaches every required situation its steering holds pending, none unsteered, so
 * one steered case before any is reached reaches them all.
 */
export const steeredSearch = (situations: Arr.NonEmptyReadonlyArray<SteeredSituation>): Property =>
	reachingSearch(
		situations,
		steered((steering) =>
			reaching(
				Option.match(steering, {
					onNone: () => [],
					onSome: (pending) => Arr.filter(situations, (situation) => pending.has(situation))
				})
			)
		)
	)

/**
 * The inner search over the same situations whose case reaches its turn's situation alone, as an aimed space's case
 * does: a steered space, so the run's own steered budget holds, which an aimed space's aims would fix (gen.ts Aimed).
 */
export const aimedOneSearch = (situations: Arr.NonEmptyReadonlyArray<SteeredSituation>): Property =>
	reachingSearch(
		situations,
		steered((steering) =>
			reaching(
				Option.match(steering, {
					onNone: () => [],
					onSome: (pending) =>
						Arr.take(
							Arr.filter(situations, (situation) => pending.aimed(situation)),
							1
						)
				})
			)
		)
	)

/**
 * What the derived-budget oracle draws: an inner search's identity, the runner's floor, steered budget and steering
 * window it runs under (the steered budget anywhere from none to many past its aims), and the width it runs at.
 */
export type AimedBudgetSketch = Readonly<{
	label: string
	floor: number
	steered: number
	window: number
	width: number
}>

export const aimedBudgetSketches: Gen<AimedBudgetSketch> = (source) => ({
	label: source.draw(labels),
	floor: source.draw(int(0, 8)),
	steered: source.draw(int(0, 40)),
	window: source.draw(int(1, 8)),
	width: source.draw(widths)
})

/**
 * An inner search aimed at every steered-case situation, each aim reaching its own alone: its space states its
 * situations and the runner derives its steered budget, one case per aim, whatever the runner's own is.
 */
export const everyAimedSearch: Property = property.explore(
	aimed(reaching([]), {
		s0: reaching(["s0"]),
		s1: reaching(["s1"]),
		s2: reaching(["s2"]),
		s3: reaching(["s3"]),
		s4: reaching(["s4"])
	}),
	{
		needs: {},
		check: (_resources, c) => (value) => Effect.sync(() => c.noteAll(value.reaches)),
		oracle: planted,
		kept: [],
		kills: []
	}
)

/** The run of a derived-budget sketch: its witnesses alone, under its runner limits, at its width. */
export const aimedBudgetRun = (sketch: AimedBudgetSketch): InnerRun => ({
	...fullRun(sketch.label, 0),
	reach: "witnesses",
	limits: { ...runnerLimits, floor: sketch.floor, steered: sketch.steered, window: sketch.window },
	width: sketch.width
})

/** How many aims everyAimedSearch's space has: the steered cases its search may run. */
export const EVERY_AIMED = STEERED_SITUATIONS.length

/** How the replay oracle's inner property fails: on a seventh of its values; on a high draw of a case aimed at "rare";
 * or on a high draw from a case that reached "rare". */
const FAILINGS = ["often", "aimed", "rarely"] as const

export type Failing = (typeof FAILINGS)[number]

/** What the replay oracle draws: an inner search of either kind, its identity, how it fails, its steered budget, and
 * two runs: the first's seed runs at both widths, and a witness's failure is also sought on the second's seed. */
export type FidelitySketch = Readonly<{
	search: "explore" | "exhaust"
	label: string
	failing: Failing
	budget: number
	runs: readonly [first: SeedAndWidth, second: SeedAndWidth]
}>

export const fidelitySketches: Gen<FidelitySketch> = (source) => ({
	search: source.draw(element(["explore", "exhaust"] as const)),
	label: source.draw(labels),
	failing: source.draw(element(FAILINGS)),
	budget: source.draw(int(0, 64)),
	runs: [source.draw(seedsAndWidths), source.draw(seedsAndWidths)]
})

/**
 * A case of the replay oracle's inner search: its value, whether an aim at a pending "rare" drew it, and a number drawn
 * wider where it was aimed.
 */
type FidelityCase = Readonly<{ value: number; aimed: boolean; drew: number }>

const fidelityOf =
	(aimedAt: boolean): Gen<FidelityCase> =>
	(source) => ({
		value: source.draw(innerValues),
		aimed: aimedAt,
		drew: source.draw(int(0, aimedAt ? 99 : 9))
	})

/** Whether a case fails, as its sketch says. */
const failsOn = (failing: Failing, seen: FidelityCase): boolean => {
	switch (failing) {
		case "often":
			return seen.value % 7 === 0
		case "aimed":
			return seen.aimed && seen.drew >= 90
		case "rarely":
			return seen.value % 50 === 1 && seen.drew >= 5
	}
}

/** The replay oracle's inner property: it fails as its sketch says. It yields first, so the cases judged at once
 * interleave. */
const failingCheck =
	(failing: Failing) =>
	(_resources: Readonly<Record<string, never>>, c: Case<"rare">) =>
	(drawnCase: FidelityCase): Effect.Effect<void> =>
		Effect.gen(function* () {
			yield* Effect.yieldNow
			if (drawnCase.value % 50 === 1) {
				c.note("rare")
			}
			if (failsOn(failing, drawnCase)) {
				return yield* Effect.die("falsified")
			}
		})

/** The inner search a fidelity sketch names, keeping `kept`: an exploration steered at "rare", under the sketch's
 * steered budget, or an exhaustion of 0..59, which nothing steers. */
export const fidelitySearch = (sketch: FidelitySketch, kept: ReadonlyArray<Kept>): Property =>
	sketch.search === "explore"
		? property.explore(
				steered<FidelityCase, "rare">((steering) =>
					fidelityOf(Option.exists(steering, (pending) => pending.aimed("rare")))
				),
				{
					needs: {},
					situations: ["rare"],
					check: failingCheck(sketch.failing),
					oracle: planted,
					kept,
					kills: []
				}
			)
		: property.exhaust(
				finite(
					map(
						followed(int(0, 59), () => int(0, 9)),
						([value, drew]): FidelityCase => ({ value, aimed: false, drew })
					)
				),
				{
					box: "every value of 0..59, beside each of 0..9",
					needs: {},
					situations: ["rare"],
					check: failingCheck(sketch.failing),
					oracle: planted,
					kept,
					kills: []
				}
			)

/** A fidelity run of a sketch's inner search at one seed and width. */
export const fidelityRun = (sketch: FidelitySketch, at: SeedAndWidth): InnerRun => ({
	id: sketch.label,
	seed: at.seed,
	reach: "full",
	limits: witnessLimits(sketch.budget),
	stall: needStallMillis,
	width: at.width
})

/** A failure as fidelity compares it: where it was drawn and the token of its case. */
export const caseOf = (
	verdict: Verdict
): Option.Option<readonly [phase: CasePhase, token: string]> =>
	Option.flatMap(findingOf(verdict), (finding) =>
		finding.kind === "falsified"
			? Option.some([finding.phase, finding.token] as const)
			: Option.none()
	)

/** A falsifying finding, as properties compare one: where its case was drawn, how it printed, and its token. */
export type Falsified = Readonly<{ phase: CasePhase; printed: Printed; token: string }>

/** A verdict's falsifying finding, when it failed on a case. */
export const falsifiedOf = (verdict: Verdict): Option.Option<Falsified> =>
	Option.flatMap(findingOf(verdict), (finding) =>
		finding.kind === "falsified"
			? Option.some({ phase: finding.phase, printed: finding.printed, token: finding.token })
			: Option.none()
	)

/** Where a falsified case was drawn and how it printed, without its token. */
export const shownOf = (
	verdict: Verdict
): Option.Option<Readonly<{ phase: CasePhase; printed: Printed }>> =>
	Option.map(falsifiedOf(verdict), (falsified) => ({
		phase: falsified.phase,
		printed: falsified.printed
	}))

/** The situations a verdict found unreached, when it found some. */
export const unreachedOf = (verdict: Verdict): Option.Option<ReadonlyArray<string>> =>
	Option.flatMap(findingOf(verdict), (finding) =>
		finding.kind === "unreached" ? Option.some(finding.missing) : Option.none()
	)

/** Where a stale token's case came from, when a verdict found one stale. */
export const staleOf = (verdict: Verdict): Option.Option<CasePhase> =>
	Option.flatMap(findingOf(verdict), (finding) =>
		finding.kind === "stale" ? Option.some(finding.phase) : Option.none()
	)

/** A drawn case printed as its number, with no draws of its property's. */
export const printedNumber = (value: number): Printed => ({
	kind: "drawn",
	value: String(value),
	draws: []
})

/**
 * An inner search's verdict on the library's inline evaluator itself (runner/inline.ts), which judges a window's
 * batches together, so a late use of a case by a later case of its window is seen before the window is judged.
 */
export const searchedInline = (
	inner: Property,
	run: InnerRun
): Effect.Effect<Verdict, never, InProcess> =>
	searchInline(inner, {
		id: run.id,
		seed: run.seed,
		reach: run.reach,
		limits: run.limits,
		stall: run.stall
	})

/** The defect a planted case dies of to stand for its worker lost as it ran (losingSearch). */
const LOSES = "the planted case loses its worker"

/** Whether a case died of LOSES. */
const losing = (result: CaseResult): boolean =>
	result.outcome.kind === "failed" && Str.includes(LOSES)(result.outcome.failure)

/** A case's result as the losing evaluator gives it back: lost where its case died of LOSES, as it ran otherwise. */
const lostWhereLosing = (result: CaseResult): CaseResult =>
	losing(result) ? lostResult(LOSES, lostOtherwise) : result

/** A case's result as a series-alone loser gives back a case run alone: passed where it died of LOSES. */
const passedWhereLosing = (result: CaseResult): CaseResult =>
	losing(result)
		? {
				...result,
				outcome: { kind: "passed", kept: { kind: "nothing" }, shown: { kind: "unshown" } }
			}
		: result

/** The need a planted case run alone cannot have where it died of LOSES (unopenedWhereLosing). */
const UNOPENED = "the planted need"

/** A case's result as a series-alone loser whose need fails alone gives back a case run alone: unopened where it died of LOSES. */
const unopenedWhereLosing = (result: CaseResult): CaseResult =>
	losing(result)
		? { ...result, outcome: { kind: "unopened", need: UNOPENED, message: LOSES } }
		: result

/**
 * Which units of a planted search lose their worker where a case dies of LOSES: every unit, a case its search sends alone
 * and a series alike, so a case lost in a series is lost again run alone; or a series alone, a case of which, run
 * alone, passes, as a loss that the case alone does not make (another case's leftovers, the machine's) does, or cannot
 * have a need's resource, as a case alone whose need no longer opens (its database gone with the lost worker) cannot.
 */
export type Losing = "every unit" | "a series alone" | "a series alone, its need unopened alone"

/** How a case run alone ends where `units` lose their worker. */
const aloneUnder = (units: Losing): ((result: CaseResult) => CaseResult) => {
	switch (units) {
		case "every unit":
			return lostWhereLosing
		case "a series alone":
			return passedWhereLosing
		case "a series alone, its need unopened alone":
			return unopenedWhereLosing
	}
}

/**
 * What a planted loss's search finds where `units` lose their worker: lost, named by a token whose replay loses its
 * worker again; lost and unnamed, its series' case passing alone; or the case's unopened need, as its isolation found it.
 */
export const lossNamedUnder = (
	units: Losing
): Readonly<{ finding: "lost" | "unopened"; witness: string; replayed: string }> => {
	switch (units) {
		case "every unit":
			return { finding: "lost", witness: "token", replayed: "lost" }
		case "a series alone":
			return { finding: "lost", witness: "unnamed", replayed: "no token" }
		case "a series alone, its need unopened alone":
			return { finding: "unopened", witness: "none", replayed: "no token" }
	}
}

/** Where a planted loss is searched for: the floor stream's cases, sent alone; the rotating stream's series; an exhaustion's. */
export type LossAt = "the floor" | "the rotating stream" | "an exhaustion"

/** A loss to search for: where, and which units lose. The floor's cases are never a series'. */
export type LossShape = Readonly<{ at: LossAt; losing: Losing }>

/** Every loss: the floor's lost case, and the rotating stream's and an exhaustion's, lost again alone or not. */
export const lossShapes: Gen<LossShape> = (source) => {
	const at = source.draw(element(["the floor", "the rotating stream", "an exhaustion"] as const))
	return {
		at,
		losing:
			at === "the floor"
				? "every unit"
				: source.draw(
						element([
							"every unit",
							"a series alone",
							"a series alone, its need unopened alone"
						] as const)
					)
	}
}

/** An inner exploration over 0..99 whose case loses its worker (dies of LOSES) at half its values, 50 and up. */
const losingExplored: Property = property.explore(int(0, 99), {
	needs: {},
	situations: [],
	check: () => (value) => (value >= 50 ? Effect.die(LOSES) : Effect.void),
	oracle: planted,
	kept: [],
	kills: []
})

/** An inner exhaustion of 0..9 whose case loses its worker (dies of LOSES) at 7. */
const losingExhausted: Property = property.exhaust(finite(int(0, 9)), {
	box: "0 to 9",
	needs: {},
	situations: [],
	check: () => (value) => (value === 7 ? Effect.die(LOSES) : Effect.void),
	oracle: planted,
	kept: [],
	kills: []
})

/**
 * A planted loss searched for as `shape` says, and its token, where its finding names one, replayed on the same losing
 * evaluator: the finding's kind and witness, the replay's finding's kind, and how many rounds of cases the search sent
 * its evaluator one at a time (Evaluator evaluate), its isolation's alone, since its streams and space are series.
 */
export const lossSearched = (shape: LossShape) =>
	Effect.gen(function* () {
		const inner = shape.at === "an exhaustion" ? losingExhausted : losingExplored
		const id = `losses/${shape.at}`
		const run: InnerRun = {
			...fullRun(id, 1),
			reach:
				shape.at === "the floor"
					? "witnesses"
					: shape.at === "the rotating stream"
						? "rotating"
						: "full"
		}
		const evaluator = yield* widthEvaluator(inner, run.width, run.stall)
		const alone = aloneUnder(shape.losing)
		let rounds = 0
		const loser: Evaluator = {
			...evaluator,
			evaluate: (batches, stop, ahead) =>
				Effect.sync(() => {
					rounds += 1
				}).pipe(
					Effect.andThen(evaluator.evaluate(batches, (result) => stop(alone(result)), ahead)),
					Effect.map(Arr.map(Arr.map(alone)))
				),
			series: (orders, ahead) =>
				Effect.map(
					evaluator.series(orders, ahead),
					Arr.map((ran): SeriesRan =>
						ran.stopped.kind === "stopped"
							? {
									...ran,
									stopped: { kind: "stopped", result: lostWhereLosing(ran.stopped.result) }
								}
							: ran
					)
				)
		}
		const searchRun = {
			id: run.id,
			seed: run.seed,
			reach: run.reach,
			limits: run.limits,
			evaluator: loser,
			bestSoFar: unwritten
		}
		const verdict = yield* inner.search(searchRun)
		const searched = rounds
		const finding = verdict.kind === "failed" ? Option.some(verdict.finding) : Option.none()
		const witness = Option.flatMap(finding, (found) =>
			found.kind === "lost" ? Option.some(found.witness) : Option.none()
		)
		const replayed = yield* Option.match(witness, {
			onNone: () => Effect.succeed("no token"),
			onSome: (named) =>
				named.kind === "token"
					? Effect.map(inner.replay(searchRun, named.token), (again) =>
							again.kind === "failed" ? again.finding.kind : again.kind
						)
					: Effect.succeed("no token")
		})
		return {
			finding: Option.match(finding, { onNone: () => verdict.kind, onSome: (found) => found.kind }),
			witness: Option.match(witness, { onNone: () => "none", onSome: (named) => named.kind }),
			replayed,
			rounds: searched
		}
	})

/** A unit as a worker lost on it answers it (protocol.ts doneWith): every case of its batch lost, where one dies of LOSES. */
const unitLost = (results: ReadonlyArray<CaseResult>): ReadonlyArray<CaseResult> =>
	Arr.some(results, losing) ? Arr.map(results, () => lostResult(LOSES, lostOtherwise)) : results

/**
 * Where a planted loss among a batch's cases is searched for: among two kept cases, the passing one kept before the
 * losing one; or on the floor stream, its windows the batched property's.
 */
export type BatchLossAt = "the kept cases" | "the floor"

/** A planted loss among a batch's cases: where, and how many evaluations a window of its property's is checked in. */
export type BatchLossShape = Readonly<{ at: BatchLossAt; batches: number }>

/** How many cases a window of the planted batched loss holds: the runner's steering window, so one to a batch is 16. */
export const LOSS_WINDOW = 16

/** Every batched loss: among the kept cases or on the floor, a window of 16 checked in one to eight evaluations. */
export const batchLossShapes: Gen<BatchLossShape> = (source) => ({
	at: source.draw(element(["the kept cases", "the floor"] as const)),
	batches: source.draw(int(1, 8))
})

/**
 * An inner batched search over 0..99, a window of LOSS_WINDOW cases checked in `batches` evaluations, noting each
 * value's residue modulo seven, all required, so its floor runs in windows; a case of 50 and up loses its worker (dies
 * of LOSES), and each of `kept` is kept.
 */
const losingBatched = (batches: number, kept: ReadonlyArray<Kept>): Property =>
	property.batched(streamSpace, {
		needs: {},
		situations: RESIDUES,
		window: LOSS_WINDOW,
		batches,
		checkAll: () => (cases) =>
			Effect.sync(() =>
				Arr.map(cases, ([value, c]) => {
					c.note(residueOf(value))
					return value >= 50 ? Effect.die(LOSES) : Effect.void
				})
			),
		oracle: planted,
		kept,
		kills: []
	})

/** A kept case of `id` that draws `value`, kept for `reason`. */
const keptValueOf = (id: string, value: number, reason: string): Kept => ({
	...keptOf(id, { kind: "tape", drawn: { kind: "unsteered" }, values: [value] }),
	reason
})

/**
 * A planted loss among a batch's cases searched for as `shape` says, a window of it checked in `batches` evaluations,
 * its witnesses alone, on an evaluator whose unit a case of which dies of LOSES answers every case of it lost: where its
 * lost finding names its case, and its witness.
 */
export const batchLossNamed = (shape: BatchLossShape, batches: number) =>
	Effect.gen(function* () {
		const id = `batch losses/${shape.at}`
		const inner = losingBatched(
			batches,
			shape.at === "the kept cases"
				? [keptValueOf(id, 10, "a passing case"), keptValueOf(id, 70, "a losing case")]
				: []
		)
		const run: InnerRun = { ...fullRun(id, 1), reach: "witnesses" }
		const evaluator = yield* widthEvaluator(inner, run.width, run.stall)
		const loser: Evaluator = {
			...evaluator,
			evaluate: (orders, stop, ahead) =>
				Effect.map(
					evaluator.evaluate(orders, (result) => stop(lostWhereLosing(result)), ahead),
					Arr.map(unitLost)
				)
		}
		const verdict = yield* inner.search({
			id: run.id,
			seed: run.seed,
			reach: run.reach,
			limits: run.limits,
			evaluator: loser,
			bestSoFar: unwritten
		})
		return Option.flatMap(findingOf(verdict), (found) =>
			found.kind === "lost"
				? Option.some({ where: found.where, witness: found.witness })
				: Option.none()
		)
	})

/** A case as an evaluator that loses every shrink candidate that would pass gives it back: lost where it held. */
const lostWhereHeld = (order: CaseOrder, result: CaseResult): CaseResult =>
	order.chooser.kind === "forced" && result.outcome.kind === "passed"
		? lostResult(LOSES, lostOtherwise)
		: result

/** One evaluation of a shrink's candidates: how many it sent, how many came back, and whether one of them failed. */
export type CandidateEvaluation = Readonly<{ sent: number; back: number; failed: boolean }>

/**
 * An inner search's verdict on an evaluator of the run's width on which every shrink candidate (a case of forced
 * values, none kept) that would pass loses its worker instead, judged as holding (runner/search.ts judgedOf), each
 * evaluation giving back its results through the first that its search's stop holds of: the verdict, and each of its
 * evaluations of candidates.
 */
export const candidateEvaluationsAt = (
	inner: Property,
	run: InnerRun
): Effect.Effect<
	Readonly<{ verdict: Verdict; evaluations: ReadonlyArray<CandidateEvaluation> }>,
	never,
	InProcess
> =>
	Effect.gen(function* () {
		const evaluator = yield* widthEvaluator(inner, run.width, run.stall)
		const evaluations: Array<CandidateEvaluation> = []
		const loser: Evaluator = {
			...evaluator,
			evaluate: (batches, stop, ahead) =>
				Effect.map(
					evaluator.evaluate(batches, () => false, ahead),
					(judged) => {
						const orders = Arr.flatten(batches)
						const back = throughStop(
							Arr.zipWith(batches, judged, (batch, results) =>
								Arr.zipWith(batch, results, lostWhereHeld)
							),
							stop
						)
						const results = Arr.flatten(back)
						if (Arr.every(orders, (order) => order.chooser.kind === "forced")) {
							evaluations.push({
								sent: orders.length,
								back: results.length,
								failed: Arr.some(results, (result) => result.outcome.kind === "failed")
							})
						}
						return back
					}
				)
		}
		const verdict = yield* inner.search({
			id: run.id,
			seed: run.seed,
			reach: run.reach,
			limits: run.limits,
			evaluator: loser,
			bestSoFar: unwritten
		})
		return { verdict, evaluations }
	})
