/**
 * The runner's searches (runner/search.ts), each held to what it promises over inner searches run in this process on
 * an evaluator that judges as many batches at once as a drawn width (search.fixtures.ts), so every property below
 * holds at every width a pool may have:
 *
 * - Streams: over drawn limits (rotating runs of 0 to 48, floors of 1 to 12, windows of 1 to 16), the floor runs its
 *   limit's cases and the rotating stream its runs, the residual counting the rotating cases alone.
 * - The rotating stream, sent as series its processes draw and sum up, runs the stream's cases (its first `runs` by
 *   value, as sample draws them) and leaves the residual they leave added one by one; a failing value is found at the
 *   first case of the stream that draws one, at any width.
 * - A property's own budget replaces the runner's: its rotating stream runs its `runs`, its floor a quarter of them
 *   rounded up, and its steered phase stops at its `steered`.
 * - Shrinking: a property failing at every draw of at least a drawn threshold shrinks to the threshold, its own draw
 *   edited with the case.
 * - Tokens: a replayed token that no longer runs as it says (steered by a requirement the property does not declare,
 *   its draws left over, or run out) is stale, never passed; a kept token's case is never a witness, so a situation only
 *   it reaches stays unreached; a kept case that fails prints its property's draws; a kept token whose draws run out or
 *   are left over is stale, never filled in; and what the system decided is recorded without counting as a draw.
 * - Steering: an aim draws a case only while its situation is pending when the case's window begins, in the floor's
 *   and steered phase's windows alone; a kept case is drawn by nothing, and a rotating case is drawn unsteered, as its
 *   token says.
 * - Exhaustion: over drawn spaces (a × b values, a property drawing one of c more), every case runs once at any width,
 *   and a space too large to count within the case deadline fails as uncountable with no case run; at any width it
 *   finds exactly what it finds at one: the same count, or the same first failing case.
 * - The coverage verdict is a function of the property's identity: two run seeds at two widths give the same verdict
 *   and the same witnesses, and the floor stream decides it where its cases already reach what is required.
 * - An aimed case is the case that ran: the one its failure prints, its token replays, and its kept token runs again.
 * - A steered space reads its case's whole steering: one floor case reaches every pending situation where an aimed
 *   space's reaches its turn's alone, and its token replays it under the pending set it was drawn under.
 * - An aimed space's steered budget is its aims': under any steered budget the runner states, from none to many past
 *   its aims, its search reaches every aim's situation and runs at most one steered case per aim.
 * - Replay fidelity: every failure replays alone from its token as the same case under the same steering, is found at
 *   any width, a witness's on every run seed, and its token kept fails as kept.
 * - Losses: a case its worker was lost on is named by a token that loses it again, or its finding says why not; one lost
 *   among a batch's cases, every one of which its unit answers lost, is named by its own place and chooser, as it is
 *   sent alone.
 *
 * Oracles are stated per property.
 */
import { Array as Arr, Effect, Number as Num, Option, Order } from "effect"
import { assert } from "#assert.ts"
import { casesToTarget } from "#features.ts"
import { boolean, characterOf, element, finite, int, string } from "#gen.ts"
import { assertThat, atMost, eq } from "#matcher.ts"
import { type Case, property, ReplayToken } from "#property.ts"
import { replayTokenOf } from "#replay.ts"
import { needStallMillis, runnerLimits } from "#runner/limits.ts"
import type { CasePhase } from "#runner/protocol.ts"
import {
	aimedOneSearch,
	aimedSearch,
	batchedOf,
	batchedShapes,
	aimedBudgetRun,
	aimedBudgetSketches,
	aimedSketches,
	aimRecorder,
	bestsSoFarAt,
	candidateEvaluationsAt,
	caseOf,
	copiesOf,
	cutOf,
	cutsKey,
	drawsFrom,
	drawsOnce,
	endless,
	EVERY_AIMED,
	everyAimedSearch,
	evaluationsAt,
	failsAfter,
	fidelityRun,
	fidelitySearch,
	fidelitySketches,
	falsifiedOf,
	findingOf,
	floorDecides,
	fullRun,
	keptOf,
	leakyChannel,
	observing,
	pairsOf,
	passing,
	rareByDraw,
	rareDraw,
	replayedAt,
	searchedAt,
	seriesCutAt,
	shortlexBelow,
	spaceOf,
	steeredSearch,
	steeredSituations,
	steeredSketches,
	printedNumber,
	residualOfValues,
	rotatingCaseOf,
	seeds,
	shownOf,
	type SpaceShape,
	staleOf,
	STALE_KINDS,
	staleCases,
	sketchExhaustion,
	streamed,
	streamedShapes,
	streamOf,
	tokenDrawn,
	tokenValues,
	unreachedOf,
	verdictKind,
	verdictSketches,
	widths,
	widthSketches,
	witnessLimits,
	witnessRun,
	lossNamedUnder,
	lossSearched,
	lossShapes,
	batchLossNamed,
	batchLossShapes,
	LOSS_WINDOW
} from "#runner/search.fixtures.ts"

/** A drawn inner search's reach, limits and run: its floor, window, width and run seed. */
type StreamShape = Readonly<{
	reach: "full" | "witnesses"
	floor: number
	window: number
	width: number
	seed: number
}>

export const streams = property.explore(
	(source): StreamShape => ({
		reach: source.draw(element(["full", "witnesses"] as const)),
		floor: source.draw(int(1, 12)),
		window: source.draw(int(1, 16)),
		width: source.draw(widths),
		seed: source.draw(seeds)
	}),
	{
		needs: {},
		situations: ["the witnesses alone", "a rotating stream", "a floor of several windows"],
		check: (_resources, c) => (shape) =>
			Effect.gen(function* () {
				const rotating = shape.reach === "full" ? casesToTarget(0, 0) : 0
				c.note(shape.reach === "full" ? "a rotating stream" : "the witnesses alone")
				if (shape.floor > shape.window) {
					c.note("a floor of several windows")
				}
				const verdict = yield* searchedAt(passing, {
					id: "streams/inner",
					seed: shape.seed,
					reach: shape.reach,
					limits: {
						...runnerLimits,
						floor: shape.floor,
						steered: 0,
						window: shape.window,
						deadline: runnerLimits.deadline
					},
					stall: needStallMillis,
					width: shape.width
				})
				assert.deepEqual(
					verdict.kind === "explored"
						? Option.some({
								cases: verdict.cases,
								floor: verdict.floor,
								steered: verdict.steered,
								independent: verdict.residual.cases
							})
						: Option.none(),
					Option.some({
						cases: shape.floor + rotating,
						floor: shape.floor,
						steered: 0,
						independent: rotating
					})
				)
			}),
		oracle: {
			kind: "specification",
			name: "the floor runs its limit's cases and the rotating stream, at a full reach only, the cases a stream noting nothing runs to its bound, which alone the residual counts"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/search.ts",
				original: "streamSeriesOf(run, floor, floorCases, unit",
				replacement: "streamSeriesOf(run, floor, floorCases - 1, unit",
				why: "The floor stream runs one case fewer than its limit (explore-floor-rounded-down, re-anchored from explore.ts's floor count to the floor of a property that requires no situation, sent as series); the streams property fails."
			}
		]
	}
)

export const seriesPerWorker = property.explore(
	(source) => ({
		stream: source.draw(int(0, 96)),
		space: source.draw(int(1, 96)),
		window: source.draw(int(1, 16)),
		width: source.draw(widths),
		seed: source.draw(seeds)
	}),
	{
		needs: {},
		situations: ["a stream cut by its workers", "a space cut by its workers"],
		check: (_resources, c) => (shape) =>
			Effect.gen(function* () {
				const limits = {
					...runnerLimits,
					floor: shape.stream,
					steered: 0,
					window: shape.window,
					deadline: runnerLimits.deadline
				}
				const opening = casesToTarget(0, 0)
				const streamSize = Math.max(shape.window, Math.ceil(shape.stream / shape.width))
				const openingSize = Math.max(shape.window, Math.ceil(opening / shape.width))
				const windows = Math.ceil(shape.space / shape.window)
				const spaceSize = Math.max(1, Math.ceil(windows / shape.width)) * shape.window
				if (streamSize > shape.window || openingSize > shape.window) {
					c.note("a stream cut by its workers")
				}
				if (spaceSize > shape.window) {
					c.note("a space cut by its workers")
				}
				const explored = yield* seriesCutAt(passing, {
					id: "series/explored",
					seed: shape.seed,
					reach: "full",
					limits,
					stall: needStallMillis,
					width: shape.width
				})
				const exhausted = yield* seriesCutAt(spaceOf(shape.space), {
					id: "series/exhausted",
					seed: shape.seed,
					reach: "full",
					limits,
					stall: needStallMillis,
					width: shape.width
				})
				assert.deepEqual(
					{
						explored: cutsKey(explored.cuts),
						exploredCases: explored.verdict.kind === "explored" ? explored.verdict.cases : -1,
						exhausted: cutsKey(exhausted.cuts),
						exhaustedCases: exhausted.verdict.kind === "exhausted" ? exhausted.verdict.cases : -1
					},
					{
						explored: cutsKey([cutOf(shape.stream, streamSize), cutOf(opening, openingSize)]),
						exploredCases: shape.stream + opening,
						exhausted: cutsKey([cutOf(shape.space, spaceSize)]),
						exhaustedCases: shape.space
					}
				)
			}),
		oracle: {
			kind: "specification",
			name: "a stream or space is cut into series of a window's cases, or of an even share for each of its evaluator's workers when that is more, and runs every case once whatever the cut"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/search.ts",
				original: "\t\t\treturn Math.max(window, Math.ceil(count / run.evaluator.workers))",
				replacement: "\t\t\treturn window",
				why: "A stream is cut into series of one steering window whatever its length, as before: grizzle's unit tier sent 66,103 series of 16 cases each, its parent answering each at 3.9 ms and busy throughout while its workers idled; this property fails."
			},
			{
				file: "packages/testing/src/runner/search.ts",
				original: "own ? 1 : seriesSizeOf(run, counted.starts.length, 1)",
				replacement: "1",
				why: "A space is cut into series of one steering window whatever its size, as before, each a unit its parent answers apart; this property fails."
			}
		]
	}
)

export const batchedWindows = property.explore(batchedShapes, {
	needs: {},
	situations: [
		"a window checked in several batches",
		"kept cases sent together",
		"a required residue"
	],
	check: (_resources, c) => (shape) =>
		Effect.gen(function* () {
			const id = "batched/inner"
			const group = Math.ceil(shape.window / shape.batches)
			const run = {
				...fullRun(id, shape.seed),
				limits: { ...runnerLimits, floor: shape.floor, steered: shape.steered },
				stall: needStallMillis,
				width: shape.width
			}
			const split = batchedOf(id, shape, shape.batches)
			const whole = batchedOf(id, shape, 1)
			const { verdict, sent } = yield* evaluationsAt(split.property, run)
			const once = yield* searchedAt(whole.property, run)
			const larger = Arr.filter(split.checked(), (size) => size > group)
			assert.deepEqual(
				larger,
				[],
				`no batch holds more than ⌈${shape.window} / ${shape.batches}⌉ cases`
			)
			if (Arr.isReadonlyArrayNonEmpty(shape.kept)) {
				assert.deepEqual(Arr.head(sent), Option.some(cutOf(shape.kept.length, group)))
			}
			const summary = (v: typeof verdict) => ({
				kind: verdictKind(v),
				cases: v.kind === "explored" ? v.cases : -1
			})
			assert.deepEqual(summary(verdict), summary(once))
			if (split.checked().length > whole.checked().length) {
				c.note("a window checked in several batches")
			}
			if (shape.kept.length > 1 && group > 1) {
				c.note("kept cases sent together")
			}
			if (shape.required) {
				c.note("a required residue")
			}
		}),
	oracle: {
		kind: "second-implementation",
		name: "the same search checking each window in one batch, and no batch more than its share of the window"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/property.ts",
			original: "\tgroup: Math.ceil(spec.window / spec.batches)",
			replacement: "\tgroup: spec.window",
			why: "A batched property checks each window in one batch whatever its batches, as before: a type tier's window of 150 cases is one program on one worker, its windows run one after another; this property fails."
		},
		{
			file: "packages/testing/src/runner/search.ts",
			original: "\t\t\t\t\t(one) => tokenOrderOf(run, one.replayed),\n\t\t\t\t\tgroup,\n",
			replacement: "\t\t\t\t\t(one) => tokenOrderOf(run, one.replayed),\n\t\t\t\t\t1,\n",
			why: "Each kept case is a batch of its own, as before: a type tier's five kept cases are five programs, each paying its compiler's fixed load; this property fails."
		}
	]
})

export const shrunkDraws = property.explore(
	(source) => ({ threshold: source.draw(int(1, 500)), seed: source.draw(seeds) }),
	{
		needs: {},
		situations: [],
		check:
			() =>
			({ threshold, seed }) =>
				Effect.gen(function* () {
					const verdict = yield* searchedAt(
						drawsFrom(threshold),
						fullRun("shrunk draws/inner", seed)
					)
					const values = yield* findingOf(verdict).pipe(
						Option.flatMap((finding) =>
							finding.kind === "falsified" ? Option.some(finding.token) : Option.none()
						),
						Option.match({ onNone: () => Effect.succeedNone, onSome: tokenValues })
					)
					assert.deepEqual(values, Option.some([0, threshold]))
				}),
		oracle: {
			kind: "specification",
			name: "a failure at every draw of at least a threshold shrinks to the threshold itself"
		},
		kept: [],
		kills: []
	}
)

/**
 * A shrink's evaluation of its speculated candidates stops only at one that fails or whose need fails it (runner/search.ts
 * judgedOf, candidatesOf): a candidate that hangs, is misused or loses its worker holds, and every candidate after it
 * comes back judged, never dropped to be sent again. The planted search fails at every draw of at least a threshold, on
 * an evaluator of two to eight lanes that loses every candidate that would pass (search.fixtures.ts
 * candidateEvaluationsAt). Oracle: the specification, each evaluation of candidates that comes back short holding a
 * failing one.
 */
export const aShrinkStopsOnlyAtAFailingCandidate = property.explore(
	(source) => ({
		threshold: source.draw(int(1, 500)),
		seed: source.draw(seeds),
		width: source.draw(int(2, 8))
	}),
	{
		needs: {},
		situations: [],
		check:
			() =>
			({ threshold, seed, width }) =>
				Effect.gen(function* () {
					const { verdict, evaluations } = yield* candidateEvaluationsAt(drawsFrom(threshold), {
						...fullRun("shrink stops/inner", seed),
						width
					})
					assert.deepEqual(
						{
							falsified: Option.isSome(falsifiedOf(verdict)),
							cut: Arr.filter(
								evaluations,
								(evaluation) => evaluation.back < evaluation.sent && !evaluation.failed
							)
						},
						{ falsified: true, cut: [] }
					)
				}),
		oracle: {
			kind: "specification",
			name: "a shrink's speculated candidates all come back judged unless one of them fails"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/search.ts",
				original: '\t\t\t\t(result) => judgedOf(result).kind !== "holds",\n',
				replacement: "\t\t\t\tstops,\n",
				why: "A shrink's candidates stop at the first that does not pass, as before (neon tc-runner2.3 #2), so a candidate lost, judged holding, drops every candidate after it; the property fails on an evaluation cut short with none failing."
			}
		]
	}
)

/**
 * A search writes out each failing case its shrink holds as the smallest so far, by its replay token, as it holds it:
 * each smaller than the one before, each failing again when replayed, the last the finding's own token. So a run
 * stopped before its shrink ends keeps the token of the smallest failure it reached.
 */
export const shrinkingWritesItsBestSoFar = property.explore(
	(source) => ({ threshold: source.draw(int(1, 500)), seed: source.draw(seeds) }),
	{
		needs: {},
		situations: ["a shrink that took a smaller case"],
		check:
			(_resources, c) =>
			({ threshold, seed }) =>
				Effect.gen(function* () {
					const inner = drawsFrom(threshold)
					const run = fullRun("best so far/inner", seed)
					const { verdict, written } = yield* bestsSoFarAt(inner, run)
					const values = yield* Effect.forEach(written, (token) =>
						Effect.map(
							tokenValues(token),
							Option.getOrElse((): ReadonlyArray<number> => [])
						)
					)
					const replayed = yield* Effect.forEach(written, (token) => replayedAt(inner, run, token))
					if (written.length > 1) {
						c.note("a shrink that took a smaller case")
					}
					assert.deepEqual(
						{
							last: Arr.last(written),
							smaller: Arr.every(Arr.zip(values, Arr.drop(values, 1)), ([before, after]) =>
								shortlexBelow(after, before)
							),
							replayed: Arr.map(replayed, verdictKind)
						},
						{
							last: Option.flatMap(findingOf(verdict), (finding) =>
								finding.kind === "falsified" ? Option.some(finding.token) : Option.none()
							),
							smaller: true,
							replayed: Arr.map(written, () => "falsified")
						}
					)
				}),
		oracle: {
			kind: "specification",
			name: "a shrink holds smaller failing cases only, each its own token replays failing, and ends at the finding's"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/search.ts",
				original: "\t\t\t\t\t(best) => run.bestSoFar(tokenOf(run.id, drawn, best.tape))",
				replacement: "\t\t\t\t\t() => Effect.void",
				why: "A search writes nothing out while it shrinks, its best in memory until the shrink ends, so a run stopped mid-shrink leaves no token; the best-so-far property fails."
			}
		]
	}
)

export const staleReplays = property.explore(
	(source) => ({
		stale: source.draw(staleCases),
		seed: source.draw(seeds),
		width: source.draw(widths)
	}),
	{
		needs: {},
		situations: STALE_KINDS,
		check:
			(_resources, c) =>
			({ stale: [kind, replayed], seed, width }) =>
				Effect.gen(function* () {
					c.note(kind)
					const id = "stale replay/inner"
					const verdict = yield* replayedAt(
						drawsOnce,
						{ ...fullRun(id, seed), width },
						replayTokenOf(id, replayed)
					)
					assert.equal(verdictKind(verdict), "stale")
				}),
		oracle: {
			kind: "specification",
			name: "a replay that no longer runs exactly as its token says is stale, never passed"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/search.ts",
				original: "\t\t\treturn ranExactly(result, replayed.values.length)\n",
				replacement: '\t\t\treturn result.drew.kind === "complete"\n',
				why: "A replay whose property leaves some of its token's draws over passes, its leftover draws accepted (replay-leftover-accepted, re-anchored from explore.ts to the new search's token run); the stale replay property fails."
			}
		]
	}
)

export const keptNeverWitnesses = property.explore(
	(source) => ({
		value: source.draw(int(0, 9)),
		magic: source.draw(int(2 ** 28, 2 ** 29)),
		seed: source.draw(seeds),
		width: source.draw(widths)
	}),
	{
		needs: {},
		situations: [],
		check:
			() =>
			({ value, magic, seed, width }) =>
				Effect.gen(function* () {
					const id = "kept only/inner"
					const verdict = yield* searchedAt(
						rareByDraw(magic, [
							keptOf(id, { kind: "tape", drawn: { kind: "unsteered" }, values: [value, magic] })
						]),
						{ ...fullRun(id, seed), limits: { ...runnerLimits, steered: 0 }, width }
					)
					assert.deepEqual(unreachedOf(verdict), Option.some(["rare"]))
				}),
		oracle: {
			kind: "specification",
			name: "a kept case is no witness: a situation only it reaches is unreached"
		},
		kept: [],
		kills: []
	}
)

export const keptDrawsPrinted = property.explore(seeds, {
	needs: {},
	situations: [],
	check: () => (seed) =>
		Effect.gen(function* () {
			const id = "kept draws/inner"
			const first = yield* searchedAt(leakyChannel([]), fullRun(id, seed))
			const found = falsifiedOf(first)
			assert.ok(Option.isSome(found), "a channel that keeps a dropped message is falsified")
			const again = yield* searchedAt(
				leakyChannel([
					{
						token: ReplayToken(found.value.token),
						reason: "its falsified case",
						since: "2026-12-02"
					}
				]),
				fullRun(id, seed)
			)
			assert.deepEqual(
				{
					drew: found.value.printed.kind === "drawn" && found.value.printed.draws.length > 0,
					kept: shownOf(again)
				},
				{ drew: true, kept: Option.some({ phase: "kept" as const, printed: found.value.printed }) }
			)
		}),
	oracle: {
		kind: "specification",
		name: "a kept case replays its harness's draws, a reactive run's steps, and its failure prints them"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/case.ts",
			original: "\tdraws: Arr.map(drew, (draw) => Formatter.format(draw))",
			replacement: "\tdraws: []",
			why: "A case's printed form leaves out what its harness drew, so a falsified reactive run prints no steps and a kept one no longer shows the steps its token replays (kept-draws-unprinted, re-anchored from explore.ts's kept report to case.ts printedOf); the kept draws property fails."
		}
	]
})

export const keptStale = property.explore(
	(source) => ({
		value: source.draw(int(0, 9)),
		ranOut: source.draw(boolean),
		over: source.draw(int(0, 989)),
		extra: source.draw(int(0, 9)),
		seed: source.draw(seeds)
	}),
	{
		needs: {},
		situations: ["draws run out", "draws left over"],
		check:
			(_resources, c) =>
			({ value, ranOut, over, extra, seed }) =>
				Effect.gen(function* () {
					const id = "stale kept/inner"
					const values = ranOut ? [value] : [value, over, extra]
					c.note(ranOut ? "draws run out" : "draws left over")
					const verdict = yield* searchedAt(
						rareDraw([keptOf(id, { kind: "tape", drawn: { kind: "unsteered" }, values })]),
						fullRun(id, seed)
					)
					assert.deepEqual(staleOf(verdict), Option.some("kept"))
				}),
		oracle: {
			kind: "specification",
			name: "a kept case whose draws run out or are left over is stale, never filled in"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/search.ts",
				original: '\t\t\treturn { kind: "forced", values: Float64Array.from(replayed.values) }\n',
				replacement:
					'\t\t\treturn { kind: "prefix", values: Float64Array.from(replayed.values), rest: { kind: "simplest" } }\n',
				why: "A token's case whose draws run out is filled in with simplest values, not failed as stale (kept-ran-out-filled, re-anchored from explore.ts's kept chooser to the new search's token order); the stale kept property fails."
			}
		]
	}
)

export const keptObservations = property.explore(
	(source) => ({
		value: source.draw(int(0, 9)),
		decided: [
			source.draw(string(characterOf(["a", "b", " "]), { min: 0, max: 6 })),
			source.draw(string(characterOf(["a", "b", " "]), { min: 0, max: 6 }))
		] as const,
		seed: source.draw(seeds)
	}),
	{
		needs: {},
		situations: [],
		check:
			() =>
			({ value, decided, seed }) =>
				Effect.gen(function* () {
					const id = "kept observations/inner"
					const verdict = yield* searchedAt(
						observing(decided, [
							keptOf(id, { kind: "tape", drawn: { kind: "unsteered" }, values: [value] })
						]),
						fullRun(id, seed)
					)
					assert.equal(verdictKind(verdict), "explored")
				}),
		oracle: {
			kind: "specification",
			name: "a decision of the system under test is recorded beside the case's draws, never counted as one"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/source.ts",
				original: "\t\tobserve: (value) => {",
				replacement:
					'\t\tobserve: (value) => {\n\t\t\tif (chooser.exhausted(length) && status === "complete") {\n\t\t\t\tstatus = "overrun"\n\t\t\t}',
				why: "An observation past a kept case's draws counts as a draw that ran out, so a kept case that observes is stale; the observations property fails."
			}
		]
	}
)

/** A drawn inner search's reach and limits for the steering property: its floor and window. */
type PhaseShape = Readonly<{
	reach: "full" | "witnesses"
	floor: number
	window: number
	kept: number
	seed: number
}>

export const steeringPhases = property.explore(
	(source): PhaseShape => ({
		reach: source.draw(element(["full", "witnesses"] as const)),
		floor: source.draw(int(1, 12)),
		window: source.draw(int(1, 16)),
		kept: source.draw(int(0, 9)),
		seed: source.draw(seeds)
	}),
	{
		needs: {},
		situations: ["the witnesses alone", "a floor past its first window", "a rotating failure"],
		check: (_resources, c) => (shape) =>
			Effect.gen(function* () {
				const id = "steering phases/inner"
				const limits = {
					...runnerLimits,
					floor: shape.floor,
					steered: runnerLimits.steered,
					window: shape.window,
					deadline: runnerLimits.deadline
				}
				const inner = aimRecorder([
					keptOf(id, { kind: "tape", drawn: { kind: "unsteered" }, values: [shape.kept] })
				])
				yield* searchedAt(inner.property, {
					...fullRun(id, shape.seed),
					reach: shape.reach,
					limits
				})
				const aimedFloor = Math.min(shape.window, shape.floor)
				if (shape.floor > shape.window) {
					c.note("a floor past its first window")
				}
				assert.deepEqual(inner.aims, [
					false,
					...copiesOf(true, aimedFloor),
					...copiesOf(false, shape.floor - aimedFloor),
					...copiesOf(false, shape.reach === "full" ? casesToTarget(0, 0) : 0)
				])
				if (shape.reach === "witnesses") {
					c.note("the witnesses alone")
					return
				}
				c.note("a rotating failure")
				const rotating = yield* searchedAt(failsAfter(shape.floor), {
					...fullRun(id, shape.seed),
					limits
				})
				const drawn = yield* findingOf(rotating).pipe(
					Option.flatMap((finding) =>
						finding.kind === "falsified" && finding.phase === "independent"
							? Option.some(finding.token)
							: Option.none()
					),
					Option.match({ onNone: () => Effect.succeedNone, onSome: tokenDrawn })
				)
				assert.deepEqual(drawn, Option.some({ kind: "unsteered" }))
			}),
		oracle: {
			kind: "specification",
			name: "an aim draws a case only while its situation is pending as its floor or steered window begins; a kept case and a rotating one are drawn unsteered"
		},
		kept: [],
		kills: []
	}
)

export const rotatingSeries = property.explore(streamedShapes, {
	needs: {},
	situations: [
		"every case passes",
		"a failing case",
		"several series at once",
		"rounds past the opening one"
	],
	check: (_resources, c) => (shape) =>
		Effect.gen(function* () {
			const id = "rotating series/inner"
			const inner = streamed(shape.failing)
			const verdict = yield* searchedAt(inner.property, {
				id,
				seed: shape.seed,
				reach: "rotating",
				limits: { ...runnerLimits, window: shape.window },
				stall: needStallMillis,
				width: shape.width
			})
			const values = streamOf(id, shape)
			const failingAt = Arr.findFirstIndex(values, (value) => Arr.contains(shape.failing, value))
			c.note(Option.isSome(failingAt) ? "a failing case" : "every case passes")
			if (shape.width > 1 && values.length > shape.window) {
				c.note("several series at once")
			}
			if (values.length > casesToTarget(0, 0)) {
				c.note("rounds past the opening one")
			}
			assert.deepEqual(
				verdict.kind === "explored"
					? {
							kind: "explored",
							cases: verdict.cases,
							residual: Option.some(verdict.residual),
							seen: Arr.sort(inner.seen(), Order.Number),
							at: Option.none<number>()
						}
					: {
							kind: verdictKind(verdict),
							cases: 0,
							residual: Option.none(),
							seen: [],
							at: rotatingCaseOf(verdict)
						},
				Option.match(failingAt, {
					onNone: () => ({
						kind: "explored",
						cases: values.length,
						residual: Option.some(residualOfValues(values)),
						seen: Arr.sort(values, Order.Number),
						at: Option.none<number>()
					}),
					onSome: (at) => ({
						kind: "falsified",
						cases: 0,
						residual: Option.none(),
						seen: [],
						at: Option.some(at)
					})
				})
			)
		}),
	oracle: {
		kind: "specification",
		name: "the rotating stream runs its first cases through the first after which its bound meets the target, read case by case (features.fixtures.ts rotatingLengthOf), leaves the residual they leave one by one, and is falsified at its first failing case, at any width"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/search.ts",
			original:
				"\t\t\t\t\t\t\tconst series = from === 0 ? openingSeries : rotatingSeriesOf(from, count)",
			replacement:
				"\t\t\t\t\t\t\tconst series = from === 0 ? openingSeries : rotatingSeriesOf(0, count)",
			why: "A round past the opening one runs the stream's first cases again in place of its next ones, so a stream that reached something new in its opening round never draws past it; this property fails."
		},
		{
			file: "packages/testing/src/runner/series.ts",
			original: '\t\t\torderOf(series, { kind: "random", seed, skip: 0 }, from.drawn, "nothing")',
			replacement:
				'\t\t\torderOf(series, { kind: "random", seed, skip: 1 }, from.drawn, "nothing")',
			why: "A stream's case is drawn one word into its case seed, so the series runs other cases than the stream's; this property fails."
		},
		{
			file: "packages/testing/src/runner/search.ts",
			original: "where: place.where(firsts + summary.passed)",
			replacement: "where: place.where(firsts)",
			why: "A falsified rotating case is reported at its series' first case, not its own place in the stream; this property fails."
		},
		{
			file: "packages/testing/src/features.ts",
			original: "\t\t\t\t\tlastNew = Math.max(lastNew, cases + first + 1)",
			replacement: "\t\t\t\t\tlastNew = Math.max(lastNew, cases + 1)",
			why: "A series' new situation is counted new at the series' first case, not its own, so the residual's run of cases since the last new situation is too long; this property fails."
		}
	]
})

export const exhaustsEverything = property.explore(
	(source): SpaceShape => ({
		a: source.draw(int(1, 4)),
		b: source.draw(int(1, 4)),
		c: source.draw(int(1, 3)),
		width: source.draw(widths),
		deadline: source.draw(int(1, 20))
	}),
	{
		needs: {},
		situations: [
			"a space run whole",
			"a space run whole, sketches at once",
			"a third range enumerated",
			"a space too large to count"
		],
		check: (_resources, k) => (shape) =>
			Effect.gen(function* () {
				const space = shape.a * shape.b * shape.c
				const id = "exhaustive spaces/inner"
				if (shape.c > 1) {
					k.note("a third range enumerated")
				}
				k.note(shape.width > 1 ? "a space run whole, sketches at once" : "a space run whole")
				const pairs = pairsOf(shape)
				const exhausted = yield* searchedAt(pairs.property, {
					...fullRun(id, 0),
					width: shape.width
				})
				assert.deepEqual(
					{
						cases: exhausted.kind === "exhausted" ? exhausted.cases : -1,
						ran: pairs.ran(),
						distinct: pairs.seen.size
					},
					{ cases: space, ran: space, distinct: space }
				)
				k.note("a space too large to count")
				const uncounted = endless()
				const counted = yield* searchedAt(uncounted.property, {
					...fullRun(id, 0),
					limits: { ...runnerLimits, deadline: shape.deadline },
					width: shape.width
				})
				assert.deepEqual(
					{ verdict: verdictKind(counted), ran: uncounted.ran() },
					{ verdict: "uncountable", ran: 0 }
				)
			}),
		oracle: {
			kind: "specification",
			name: "a space of a × b × c values holds a·b·c cases, each run once at any width; a space too large to count within the case deadline fails, uncountable, with no case run"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/search.ts",
				original:
					'\t\t\t\treturn failed({ kind: "uncountable", box, deadline: run.limits.deadline })',
				replacement: '\t\t\t\treturn { kind: "exhausted", cases: 0, box, measures: [] }',
				why: "An exhaustion reads a space it could not count within the case deadline as a pass, with no case run (exhaust-deadline-passed, re-anchored from explore.ts's test-deadline cut to the new search's uncountable space); the exhaustive spaces property fails."
			},
			{
				file: "packages/testing/src/runner/series.ts",
				original: "\twhile (Option.isSome(next) && sketches.length < from.count) {",
				replacement: "\twhile (Option.isSome(next) && sketches.length < from.count - 1) {",
				why: "A series enumerates one sketch short of its count, so the last case of each series never runs (re-anchored from the sketch that ran on one decision late, since a sketch is one case: series.ts sketchesOf); the exhaustive spaces property fails."
			}
		]
	}
)

export const exhaustAtAnyWidth = property.explore(widthSketches, {
	needs: {},
	situations: ["exhausted", "falsified", "several failing values"],
	check: (_resources, k) => (sketch) =>
		Effect.gen(function* () {
			const id = "exhaust at any width/inner"
			const one = yield* searchedAt(sketchExhaustion(sketch), fullRun(id, 0))
			const many = yield* searchedAt(sketchExhaustion(sketch), {
				...fullRun(id, 0),
				width: sketch.width
			})
			assert.deepEqual(many, one)
			k.note(one.kind === "exhausted" ? "exhausted" : "falsified")
			if (sketch.failing.length > 1) {
				k.note("several failing values")
			}
		}),
	oracle: {
		kind: "specification",
		name: "one case at a time is the definition: every case runs in enumeration order"
	},
	kept: [],
	kills: []
})

export const coverageVerdict = property.explore(verdictSketches, {
	needs: {},
	situations: ["met by the floor", "unreachable", "left to the steered phase"],
	check: (_resources, c) => (sketch) =>
		Effect.gen(function* () {
			const [first, second] = sketch.runs
			const one = yield* witnessRun(sketch, first)
			const other = yield* witnessRun(sketch, second)
			assert.deepEqual(other, one)
			const limits = witnessLimits(sketch.budget)
			const verdict = one.verdict
			switch (floorDecides(sketch)) {
				case "met":
					c.note("met by the floor")
					assert.deepEqual(
						verdict.kind === "explored" ? Option.some(verdict.steered) : Option.none(),
						Option.some(0)
					)
					break
				case "unreachable":
					c.note("unreachable")
					assert.deepEqual(
						findingOf(verdict),
						Option.some({
							kind: "unreached",
							missing: ["rare"],
							witnessed: { kind: "streams", floor: limits.floor, steered: sketch.budget }
						})
					)
					break
				case "steered":
					c.note("left to the steered phase")
					assert.deepEqual(
						verdict.kind === "explored"
							? Num.between(verdict.steered, { minimum: 1, maximum: sketch.budget })
							: Option.exists(
									findingOf(verdict),
									(finding) =>
										finding.kind === "unreached" &&
										Arr.isReadonlyArrayNonEmpty(finding.missing) &&
										finding.missing.length === 1 &&
										finding.witnessed.kind === "streams" &&
										finding.witnessed.steered === sketch.budget
								),
						true
					)
					break
			}
		}),
	oracle: {
		kind: "universal",
		name: "metamorphic: the coverage verdict and its witnesses are unchanged under another run seed and another width"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/search.ts",
			original: "\t\t\t\tconst stream = steeredSeed(floor)",
			replacement: '\t\t\t\tconst stream = steeredSeed(floorSeed(run.id + " " + String(run.seed)))',
			why: "The steered phase's stream is drawn from the run's seed, so the coverage verdict and its witnesses move with the seed (coverage-verdict-run-seeded, re-anchored from explore.ts to the new search's steered stream); the coverage verdict property fails."
		}
	]
})

export const aimedCase = property.explore(aimedSketches, {
	needs: {},
	situations: [],
	check: () => (sketch) =>
		Effect.gen(function* () {
			const run = { ...fullRun(sketch.label, 0), width: sketch.width }
			const printed = printedNumber(sketch.aimedAt)
			const found = yield* searchedAt(aimedSearch(sketch, []), run)
			assert.deepEqual(shownOf(found), Option.some({ phase: "floor", printed }))
			const failed = falsifiedOf(found)
			if (Option.isNone(failed)) {
				return
			}
			const token = failed.value.token
			const replayed = yield* replayedAt(aimedSearch(sketch, []), run, token)
			const kept = yield* searchedAt(
				aimedSearch(sketch, [
					{ token: ReplayToken(token), reason: "the printed case", since: "2026-11-16" }
				]),
				run
			)
			assert.deepEqual(
				[shownOf(replayed), shownOf(kept)],
				[
					Option.some({ phase: "replayed" as const, printed }),
					Option.some({ phase: "kept" as const, printed })
				]
			)
		}),
	oracle: {
		kind: "universal",
		name: "one case: the case an aim drew is the one run, printed, replayed and kept"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/case.ts",
			original: "\t\t\tprintedOf(drawing.print, drawn.value, closed.drew)\n\t\t)",
			replacement:
				'\t\t\tprintedOf(\n\t\t\t\tdrawing.print,\n\t\t\t\tdrawing.spaceUnder(Option.none())(\n\t\t\t\t\trecording(chooserOf({ kind: "forced", values: drawn.recorded.tape().values.subarray(0, drawn.recorded.tape().length) })).source\n\t\t\t\t),\n\t\t\t\tclosed.drew\n\t\t\t)\n\t\t)',
			why: "A case's report prints the unsteered draw of its tape, not the case its aim drew and ran (aimed-case-reported-unsteered, re-anchored from explore.ts's sketch to case.ts's printed form); the aimed case property fails."
		}
	]
})

export const steeredCase = property.explore(steeredSketches, {
	needs: {},
	situations: [],
	check: () => (sketch) =>
		Effect.gen(function* () {
			const situations = steeredSituations(sketch.situations)
			const run = {
				...fullRun(sketch.label, sketch.seed),
				width: sketch.width,
				limits: { ...runnerLimits, floor: 1, steered: 0 }
			}
			const everyOne = { kind: "drawn", value: Arr.join(situations, " "), draws: [] } as const
			const found = yield* searchedAt(steeredSearch(situations), run)
			assert.deepEqual(shownOf(found), Option.some({ phase: "floor", printed: everyOne }))
			const token = yield* Option.match(falsifiedOf(found), {
				onNone: () => Effect.die("the steered search's floor case did not fail"),
				onSome: (failed) => Effect.succeed(failed.token)
			})
			const replayed = yield* replayedAt(steeredSearch(situations), run, token)
			assert.deepEqual(shownOf(replayed), Option.some({ phase: "replayed", printed: everyOne }))
			const aimedFound = yield* searchedAt(aimedOneSearch(situations), run)
			assert.deepEqual(
				Option.map(unreachedOf(aimedFound), (missing) => missing.length),
				Option.some(situations.length - 1)
			)
		}),
	oracle: {
		kind: "universal",
		name: "one floor case: a steered space reads every pending situation, so it reaches them all where an aimed one reaches its turn's alone, and its token replays it under the same pending set"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/property.ts",
			original: "\t\t\t\treturn space.under(steering)",
			replacement:
				"\t\t\t\treturn space.under(Option.map(steering, (pending) => ({ ...pending, has: pending.aimed })))",
			why: "A steered space is handed its turn's aim alone, not every pending situation (property.ts spaceUnderOf), so its one floor case reaches one situation and leaves the rest unreached; the steered case property fails."
		}
	]
})

export const aimedSteeredIsOnePerAim = property.explore(aimedBudgetSketches, {
	needs: {},
	situations: [],
	check: () => (sketch) =>
		Effect.gen(function* () {
			const verdict = yield* searchedAt(everyAimedSearch, aimedBudgetRun(sketch))
			assertThat(verdict.kind, eq("explored"), "every aim's situation is reached")
			if (verdict.kind === "explored") {
				assertThat(verdict.steered, atMost(EVERY_AIMED), "at most one steered case per aim")
			}
		}),
	oracle: {
		kind: "universal",
		name: "an aimed space's search reaches every aim's situation in at most one steered case per aim, under any steered budget the runner states"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/property.ts",
			original: "\t\t\tbudget: { ...floor, steered: space.aims.length }",
			replacement: "\t\t\tbudget: floor",
			why: "An aimed property runs under the runner's steered budget, not one case per aim (property.ts situatedOf): a budget of none leaves a situation the floor missed unreached, and one past a window of aims runs more steered cases than aims; the derived-budget property fails."
		}
	]
})

export const replayFidelity = property.explore(fidelitySketches, {
	needs: {},
	situations: ["floor", "steered", "independent", "exhaustive"],
	check: (_resources, c: Case<CasePhase>) => (sketch) =>
		Effect.gen(function* () {
			const [first, second] = sketch.runs
			const inner = fidelitySearch(sketch, [])
			const found = yield* searchedAt(inner, fidelityRun(sketch, first))
			const atOtherWidth = yield* searchedAt(
				inner,
				fidelityRun(sketch, { seed: first.seed, width: second.width })
			)
			const failure = caseOf(found)
			assert.deepEqual(caseOf(atOtherWidth), failure)
			if (Option.isNone(failure)) {
				return
			}
			const [phase, token] = failure.value
			c.note(phase)
			if (phase !== "independent") {
				const atOtherSeed = yield* searchedAt(
					inner,
					fidelityRun(sketch, { seed: second.seed, width: first.width })
				)
				assert.deepEqual(caseOf(atOtherSeed), failure)
			}
			const replayed = yield* replayedAt(inner, fidelityRun(sketch, second), token)
			const kept = yield* searchedAt(
				fidelitySearch(sketch, [
					{ token: ReplayToken(token), reason: "the failure", since: "2026-11-16" }
				]),
				fidelityRun(sketch, second)
			)
			assert.deepEqual(
				[caseOf(replayed), caseOf(kept)],
				[Option.some(["replayed", token] as const), Option.some(["kept", token] as const)]
			)
		}),
	oracle: {
		kind: "universal",
		name: "round trip: a failure's replay token reruns the same case under the same steering"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/search.ts",
			original: '\tdrawn: replayed.drawn,\n\tkeep: "nothing",',
			replacement: '\tdrawn: { kind: "unsteered" },\n\tkeep: "nothing",',
			why: "A replay runs its case unsteered, whatever steering its token records (replay-unsteered, re-anchored from explore.ts to the new search's token order); the replay fidelity property fails."
		}
	]
})

export const ownBudget = property.explore(
	(source) => ({
		floor: source.draw(int(0, 15)),
		steered: source.draw(int(0, 40)),
		seed: source.draw(seeds),
		width: source.draw(widths)
	}),
	{
		needs: {},
		situations: [],
		check: () => (shape) =>
			Effect.gen(function* () {
				const inner = property.explore(int(0, 9), {
					needs: {},
					situations: ["never noted"],
					check: () => () => Effect.void,
					oracle: { kind: "specification", name: "a property that states its own budget" },
					kept: [],
					kills: [],
					budget: { floor: shape.floor, steered: shape.steered }
				})
				const passingInner = property.explore(int(0, 9), {
					needs: {},
					situations: [],
					check: () => () => Effect.void,
					oracle: { kind: "specification", name: "a property that states its own budget" },
					kept: [],
					kills: [],
					budget: { floor: shape.floor, steered: shape.steered }
				})
				const run = { ...fullRun("own budget/inner", shape.seed), width: shape.width }
				const unreached = yield* searchedAt(inner, run)
				const passed = yield* searchedAt(passingInner, run)
				assert.deepEqual(
					{
						witnessed: Option.map(findingOf(unreached), (finding) =>
							finding.kind === "unreached" && finding.witnessed.kind === "streams"
								? { floor: finding.witnessed.floor, steered: finding.witnessed.steered }
								: { floor: -1, steered: -1 }
						),
						rotating: passed.kind === "explored" ? passed.residual.cases : -1
					},
					{
						witnessed: Option.some({ floor: shape.floor, steered: shape.steered }),
						rotating: casesToTarget(0, 0)
					}
				)
			}),
		oracle: {
			kind: "specification",
			name: "a property's own budget replaces the runner's: its floor and its steered phase its own counts, its rotating stream running to its bound as every property's does"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/property.ts",
				original: "\t\t\tfloor: cited.budget?.floor ?? run.limits.floor,",
				replacement: "\t\t\tfloor: run.limits.floor,",
				why: "A property's own floor is ignored, so a property that keeps its suite's old count of witnesses runs the runner's floor; this property fails."
			},
			{
				file: "packages/testing/src/property.ts",
				original: "\t\t\tsteered: cited.budget?.steered ?? run.limits.steered,",
				replacement: "\t\t\tsteered: run.limits.steered,",
				why: "A property's own steered count is ignored, so its steered phase runs the runner's budget; this property fails."
			}
		]
	}
)

/**
 * A property whose cases are each long (a browser walk of seconds) states every count of its search: how many cases its
 * rotating stream runs, none included, where the runner's own is 183 at least and made such a suite pay for walks nobody
 * asked for; how many cases one worker is sent at once, so 40 walks spread over 40 workers; and how many candidates its
 * shrink runs, a bound of cases, so the same seed gives the same shrunk case on a slow machine.
 */
export const longCasesBudget = property.explore(
	(source) => ({
		floor: source.draw(int(1, 40)),
		rotating: source.draw(int(0, 60)),
		series: source.draw(int(1, 5)),
		shrink: source.draw(int(0, 4)),
		seed: source.draw(seeds),
		width: source.draw(widths)
	}),
	{
		needs: {},
		situations: ["no rotating case", "a shrink cut by its budget"],
		check: (_resources, c) => (shape) =>
			Effect.gen(function* () {
				const budget = {
					floor: shape.floor,
					steered: 0,
					rotating: shape.rotating,
					shrink: shape.shrink,
					window: 64,
					series: shape.series
				}
				const run = { ...fullRun("long cases/inner", shape.seed), width: shape.width }
				if (shape.rotating === 0) {
					c.note("no rotating case")
				}
				const planted = {
					needs: {},
					situations: [],
					oracle: { kind: "specification", name: "a property of long cases" },
					kept: [],
					kills: [],
					budget
				} as const
				const passed = yield* seriesCutAt(
					property.explore(int(0, 9), { ...planted, check: () => () => Effect.void }),
					run
				)
				assert.deepEqual(
					{
						cuts: cutsKey(passed.cuts),
						cases: passed.verdict.kind === "explored" ? passed.verdict.cases : -1,
						rotating: passed.verdict.kind === "explored" ? passed.verdict.residual.cases : -1
					},
					{
						cuts: cutsKey([cutOf(shape.floor, shape.series), cutOf(shape.rotating, shape.series)]),
						cases: shape.floor + shape.rotating,
						rotating: shape.rotating
					}
				)
				const box = yield* seriesCutAt(
					property.exhaust(finite(int(1, shape.floor)), {
						...planted,
						box: "a box of long cases",
						budget: { series: shape.series },
						check: () => () => Effect.void
					}),
					run
				)
				assert.deepEqual(cutsKey(box.cuts), cutsKey([cutOf(shape.floor, shape.series)]))
				const failed = yield* searchedAt(
					property.explore(int(1, 1_000_000), {
						...planted,
						check: () => (value) => (value >= 7 ? Effect.die("too much") : Effect.void)
					}),
					run
				)
				const shrinking = findingOf(failed).pipe(
					Option.flatMap((finding) =>
						finding.kind === "falsified" && finding.shrinking.kind !== "unshrunk"
							? Option.some(finding.shrinking)
							: Option.none()
					)
				)
				if (Option.isSome(shrinking) && shrinking.value.kind === "budget") {
					c.note("a shrink cut by its budget")
				}
				assertThat(
					Option.match(shrinking, {
						onNone: () => Number.POSITIVE_INFINITY,
						onSome: (shrunk) => shrunk.candidates
					}),
					atMost(shape.shrink)
				)
			}),
		oracle: {
			kind: "specification",
			name: "a property's own counts are what its search runs: its rotating cases, its series and its shrink's candidates"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/property.ts",
				original: '\t\t\t\t\t: { kind: "counted", cases: cited.budget.rotating },',
				replacement: "\t\t\t\t\t: run.limits.rotating,",
				why: "A property's own rotating count is ignored, as before: a suite of walks of seconds each runs 183 rotating walks at least; this property fails."
			},
			{
				file: "packages/testing/src/property.ts",
				original: '\t\t\t\t\t: { kind: "counted", cases: cited.budget.series },',
				replacement: "\t\t\t\t\t: run.limits.series,",
				why: "A property's own series is ignored, as before: 40 walks are three series, and three workers walk while the rest idle; this property fails."
			},
			{
				file: "packages/testing/src/runner/search.ts",
				original: "own ? series.cases : Math.max(run.limits.window, group)",
				replacement: "Math.max(run.limits.window, group)",
				why: "A box's own series is ignored, as before: 500 browser walks were eight series, and one worker walked the first two, 22 s of the 44 s the run took, while seven waited to be told what a case costs; this property fails."
			},
			{
				file: "packages/testing/src/property.ts",
				original: ": boundedShrink(cited.budget.shrink)",
				replacement: ": run.limits.shrink",
				why: "A property's own shrink bound is ignored, as before: a failing walk of seconds is shrunk through hundreds of walks; this property fails."
			}
		]
	}
)

/**
 * Every case finding names its case (protocol.ts Witness): a case its worker was lost on, which gave no tape back, is
 * named by the chooser that drew it, a floor case's by its order's, a series' case by running the series' cases each
 * alone, all in one round (runner/search.ts isolated), the first that does not pass its finding: the one it loses its
 * worker again named so, its token, replayed, losing its worker again, and one whose need no longer opens unopened. A
 * series' case that, alone, passes is named by no token, and its finding says why. The planted searches stand a
 * worker's loss for a case that dies of a planted defect (search.fixtures.ts lossSearched): lost wherever its unit ran,
 * or in a series alone, passing alone or its need unopened alone. Oracle: the specification, over each finding, its
 * token's replay, and the one round the search sends its isolation in.
 */
export const aLostCaseIsNamedByItsChooserOrSaysWhyNot = property.exhaust(finite(lossShapes), {
	box: "a planted case lost on the floor stream, on the rotating stream or in an exhaustion, lost again run alone or not",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.map(lossSearched(shape), (seen) =>
			assert.deepEqual(seen, { ...lossNamedUnder(shape.losing), rounds: 1 })
		),
	oracle: {
		kind: "specification",
		name: "a lost case's finding names it by a token that, replayed, loses its worker again, or is the finding of the case alone, or says why it names none: a series' case that alone passes; its isolation one round"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/search.ts",
			original:
				"\t\t\t\t\t\t\tArr.map(listed.cases, (order, place) => ({ where: sent.whereAt(place), order })),\n",
			replacement:
				"\t\t\t\t\t\t\tArr.map(Arr.take(listed.cases, 0), (order, place) => ({ where: sent.whereAt(place), order })),\n",
			why: "A series' lost case is never isolated, its series listed and none of its cases run again alone, so it is named by no token, as every lost case was before; the property fails on the rotating stream and the exhaustion."
		},
		{
			file: "packages/testing/src/runner/search.ts",
			original:
				'\t\t\t\tkind: "chooser",\n\t\t\t\tchooser: { kind: "random", seed: chooser.seed, skip: chooser.skip }\n',
			replacement: '\t\t\t\tkind: "values",\n\t\t\t\tvalues: []\n',
			why: "A random chooser is named by an empty tape, so its token replays its property's simplest case, which loses nothing; the property fails on the floor's case."
		},
		{
			file: "packages/testing/src/runner/search.ts",
			original: '\t\tcase "chooser":\n\t\t\treturn chooserSpecOf(replayed.chooser)\n',
			replacement: '\t\tcase "chooser":\n\t\t\treturn { kind: "simplest" }\n',
			why: "A chooser token's case is drawn by the simplest chooser, not its own, so its replay runs another case; the property fails on the floor's case."
		},
		{
			file: "packages/testing/src/runner/search.ts",
			original:
				'\t\t\tif (Option.isSome(found)) {\n\t\t\t\treturn { kind: "found", finding: found.value }\n',
			replacement:
				'\t\t\tif (Option.isSome(found) && found.value.kind !== "unopened") {\n\t\t\t\treturn { kind: "found", finding: found.value }\n',
			why: "An isolated case whose need no longer opens is passed over, as before (neon tc-runner2.3 #3), so the series' loss goes unnamed where its finding is the case's unopened need; the property fails where a series' case alone is unopened."
		},
		{
			file: "packages/testing/src/runner/search.ts",
			original:
				"\t\tconst batches = yield* run.evaluator.evaluate(\n\t\t\tArr.map(cases, ({ order }) => [order]),\n\t\t\tstops,\n\t\t\t0\n\t\t)\n\t\tconst results = Arr.flatten(batches)\n",
			replacement:
				"\t\tconst rounds = yield* Effect.forEach(cases, ({ order }) => run.evaluator.evaluate([[order]], stops, 0))\n\t\tconst results = Arr.flatten(Arr.flatten(rounds))\n",
			why: "A series' cases are isolated each in an evaluation of its own, one round a case, as before (neon tc-runner2.3 #3); the property fails where a series' loss is isolated, in more than one round."
		}
	]
})

/**
 * A case lost among a batch's cases is named as it is sent alone: a unit its worker was lost on answers every case of
 * its batch lost (protocol.ts doneWith), so its search runs each of the batch's cases alone (runner/search.ts
 * isolated) and names the first that loses its worker again, at its own place and by its own chooser, whichever case of
 * the batch was read first. The planted search's case dies of a planted defect at half its values, which loses its
 * unit (search.fixtures.ts batchLossNamed): kept after a passing kept case, or drawn on the floor stream. Oracle: the
 * specification, the same search with one case to an evaluation, which names its lost case by its chooser.
 */
export const aBatchedLossIsNamedAsAlone = property.exhaust(finite(batchLossShapes), {
	box: "a planted loss kept after a passing kept case or drawn on the floor, a window of 16 checked in one to eight evaluations",
	needs: {},
	situations: [],
	check: () => (shape) =>
		Effect.gen(function* () {
			const batched = yield* batchLossNamed(shape, shape.batches)
			const alone = yield* batchLossNamed(shape, LOSS_WINDOW)
			assert.deepEqual(
				{ batched, tokened: Option.exists(alone, (seen) => seen.witness.kind === "token") },
				{ batched: alone, tokened: true }
			)
		}),
	oracle: {
		kind: "specification",
		name: "a case lost among its batch's cases is named where it is and by the token it is named by sent alone"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/search.ts",
			original: "\t\t\t\t\t\tArr.map(sent.batch, (draw) => isolatingOf(run, draw)),\n",
			replacement:
				"\t\t\t\t\t\t[isolatingOf(run, { where: origin.where, chooser: sent.chooser, drawn: origin.drawn })],\n",
			why: "A lost batch isolates only the case read first, as before (neon tc-runner2.3 #1), which passes alone when another case of its batch lost the worker, so the loss goes unnamed; this property fails."
		},
		{
			file: "packages/testing/src/runner/search.ts",
			original: "\t\t\t\t...origin,\n\t\t\t\twhere,\n",
			replacement: "\t\t\t\t...origin,\n",
			why: "A case its isolation meets is named where the case read first is, as before, so a loss of the second kept case is reported at the first's place; this property fails."
		},
		{
			file: "packages/testing/src/runner/search.ts",
			original: '\tbatch.length === 1\n\t\t? { kind: "alone", chooser: one.chooser }\n',
			replacement: '\tbatch.length >= 1\n\t\t? { kind: "alone", chooser: one.chooser }\n',
			why: "Every case of a batch is sent as alone, so a loss among a batch is named by the chooser of the case read first, unisolated, a token that passes when another case lost the worker; this property fails."
		}
	]
})
