import { regex } from "arkregex"
import { Array as Arr, Console, Effect, FileSystem, Option } from "effect"
import { TestConsole } from "effect/testing"
import { casesToTarget } from "#features.ts"
import { element, finite, type Gen, int, option } from "#gen.ts"
import { type Property, property } from "#property.ts"
import { UNRUN_BUDGET } from "#runner/budgets.fixtures.ts"
import { sharedStore } from "#runner/compile-cache.ts"
import { workerEnvironmentOf } from "#runner/environment.ts"
import { fuzzOn } from "#runner/fuzz.ts"
import { needStallMillis, runnerLimits } from "#runner/limits.ts"
import { passesAtOnce } from "#runner/pool.fixtures.ts"
import { placesOf, poolOf } from "#runner/pool.ts"
import {
	type CaseResult,
	type Evaluator,
	lostOtherwise,
	lostResult,
	type Reach,
	type SeriesFrom,
	type SeriesOrder,
	type SeriesRan,
	unwritten,
	type Verdict
} from "#runner/protocol.ts"
import { WORKER_ENTRY } from "#runner/run.ts"
import { seriesRun } from "#runner/series.ts"
import type { PoolUsage } from "#runner/usage.ts"
import { widthOf } from "#workers.ts"

/**
 * The fuzz budget's properties (runner/fuzz.test.ts) cut a run's sample as it runs: a series here (runner/series.ts
 * seriesRun), searches of planted properties on a pool of their own (runner/pool.ts Pool `cut`), and a fuzz run of a
 * planted package (runner/fuzz.ts fuzzOn); this module is those planted properties and package, and the support of the
 * properties that run them.
 */

/** Node's URLs, to name a checkout's module as a planted package imports it. */
const url = process.getBuiltinModule("node:url")

/** How many cases a cut series holds. */
const SERIES_CASES = 4

/** Where a cut series' cases come from: the rotating stream's seeds, the floor stream's, or an exhaustion's sketches. */
type CutSource = "rotating" | "floor" | "sketches"

/**
 * A series cut as it runs: where its four cases come from, how many of them go by before its run's sample is cut
 * (`cutAfter`, none to all four), the case planted to fail, if one is, and how many cases one evaluation takes.
 */
type CutSeries = Readonly<{
	source: CutSource
	cutAfter: number
	failsAt: Option.Option<number>
	group: number
}>

/** Every cut series: each source, cut after none to all four cases, failing at none or one, one or two to an evaluation. */
export const cutSeries: Gen<CutSeries> = (source) => ({
	source: source.draw(element(["rotating", "floor", "sketches"] as const)),
	cutAfter: source.draw(int(0, SERIES_CASES)),
	failsAt: source.draw(option(int(0, SERIES_CASES - 1))),
	group: source.draw(int(1, 2))
})

/** The space a cut series' sketches enumerate, the first four of it theirs. */
const cutSpace = int(0, 7)

/** A cut series' case seeds, one a case. */
const cutSeeds = (): Float64Array => Float64Array.from({ length: SERIES_CASES }, (_, at) => at + 1)

/**
 * Where a cut series' cases come from (protocol.ts SeriesFrom): the rotating stream drawn unsteered, the floor stream of
 * a property that requires no situation steered toward none, or the first four sketches of cutSpace.
 */
const cutFrom = (source: CutSource): SeriesFrom => {
	switch (source) {
		case "rotating":
			return { kind: "stream", seeds: cutSeeds(), drawn: { kind: "unsteered" } }
		case "floor":
			return { kind: "stream", seeds: cutSeeds(), drawn: { kind: "steered", pending: [] } }
		case "sketches":
			return { kind: "sketches", start: Float64Array.of(), length: 0, count: SERIES_CASES }
	}
}

/** A cut series' order, its cases `group` to an evaluation under the runner's case deadline. */
const cutOrder = (cut: CutSeries): SeriesOrder => ({
	property: "src/runner/fuzz.fixtures.ts#cutSeries",
	from: cutFrom(cut.source),
	group: cut.group,
	deadline: runnerLimits.deadline
})

/** A case's result that passed at once: no decision made, nothing noted, measured or traced. */
const PASSED: CaseResult = {
	drew: { kind: "complete", decisions: 0 },
	notes: [],
	measures: [],
	trace: [],
	outcome: { kind: "passed", kept: { kind: "nothing" }, shown: { kind: "unshown" } },
	millis: 0,
	cpu: 0
}

/** The result of a cut series' case `at` (from 0, in order): lost where the series plants its failure, passed elsewhere. */
const cutResultAt = (cut: CutSeries, at: number): CaseResult =>
	Option.exists(cut.failsAt, (failsAt) => failsAt === at)
		? lostResult("a case planted to fail", lostOtherwise)
		: PASSED

/** What a cut series gave back: how many cases it ran and passed and whether one stopped it, and how many were evaluated. */
type CutRan = Readonly<{
	ran: number
	passed: number
	stopped: SeriesRan["stopped"]["kind"]
	evaluated: number
}>

/**
 * Runs a cut series here (runner/series.ts seriesRun), each evaluation counting its cases, its sample cut once
 * `cutAfter` of them were evaluated, and gives back what it gave back with the cases evaluated.
 */
export const cutRun = (cut: CutSeries): Effect.Effect<CutRan> =>
	Effect.suspend(() => {
		let evaluated = 0
		return Effect.map(
			seriesRun(
				cutSpace,
				(batch) =>
					Effect.sync(() =>
						Arr.map(batch, () => {
							const result = cutResultAt(cut, evaluated)
							evaluated += 1
							return result
						})
					),
				() => Option.none(),
				cutOrder(cut),
				() => evaluated < cut.cutAfter
			),
			(ran) => ({ ran: ran.ran, passed: ran.passed, stopped: ran.stopped.kind, evaluated })
		)
	})

/**
 * What a cut series gives back, as its specification says: the rotating stream's, its run's sample, starts an
 * evaluation only while fewer than `cutAfter` of its cases went by, so it reaches the first whole evaluation at or past
 * `cutAfter`, all four at most, and every other series all four, whatever the cut; it runs through the evaluation that
 * holds the first failing case it reaches, those before that case passed, and it counts every case it evaluated.
 */
export const cutRanExpected = (cut: CutSeries): CutRan => {
	const reach =
		cut.source === "rotating"
			? Math.min(SERIES_CASES, Math.ceil(cut.cutAfter / cut.group) * cut.group)
			: SERIES_CASES
	return cut.failsAt.pipe(
		Option.filter((failsAt) => failsAt < reach),
		Option.match({
			onNone: () => ({ ran: reach, passed: reach, stopped: "none", evaluated: reach }),
			onSome: (failsAt) => {
				const ran = Math.min(reach, (Math.floor(failsAt / cut.group) + 1) * cut.group)
				return { ran, passed: failsAt, stopped: "stopped", evaluated: ran }
			}
		})
	)
}

/** A planted exploration whose every case passes at once. */
export const exploresAtOnce = property.explore(int(0, 1000), {
	needs: {},
	situations: [],
	check: () => () => Effect.void,
	oracle: { kind: "specification", name: "a property planted to pass at once, exploring" },
	kept: [],
	kills: []
})

/** A planted exhaustion whose two cases pass at once. */
export const exhaustsAtOnce = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () => Effect.void,
	oracle: { kind: "specification", name: "a property planted to pass at once, exhausting" },
	kept: [],
	kills: []
})

/** A search cut before it starts: of the planted exhaustion, the planted exploration, or its rotating stream alone. */
type CutSearch = "an exhaustion" | "an exploration" | "a rotating stream alone"

/** When a pool's run's sample is cut: before its one worker started, or once it is ready, having run another search. */
type CutWhen = "before its worker starts" | "once its worker is ready"

/** A search cut before it starts, and when its pool was cut. */
type CutBefore = Readonly<{ search: CutSearch; when: CutWhen }>

/** Every search cut before it starts, at either moment of its pool. */
export const cutBefore: Gen<CutBefore> = (source) => ({
	search: source.draw(
		element(["an exhaustion", "an exploration", "a rotating stream alone"] as const)
	),
	when: source.draw(element(["before its worker starts", "once its worker is ready"] as const))
})

/** A planted search: its property's identity, the property, and how far its search reaches. */
type Planted = Readonly<{ id: string; planted: Property; reach: Reach }>

/** The planted search a cut search runs. */
const plantedOf = (search: CutSearch): Planted => {
	switch (search) {
		case "an exhaustion":
			return {
				id: "src/runner/fuzz.fixtures.ts#exhaustsAtOnce",
				planted: exhaustsAtOnce,
				reach: "full"
			}
		case "an exploration":
			return {
				id: "src/runner/fuzz.fixtures.ts#exploresAtOnce",
				planted: exploresAtOnce,
				reach: "full"
			}
		case "a rotating stream alone":
			return {
				id: "src/runner/fuzz.fixtures.ts#exploresAtOnce",
				planted: exploresAtOnce,
				reach: "rotating"
			}
	}
}

/**
 * What runs on a pool before it is cut: nothing, so its one worker starts after the cut; or another planted search,
 * runner/pool.fixtures.ts passesAtOnce's, whose units start its worker, so the cut finds it ready.
 */
const beforeTheCut = (when: CutWhen, evaluator: Evaluator): Effect.Effect<void> => {
	switch (when) {
		case "before its worker starts":
			return Effect.void
		case "once its worker is ready":
			return Effect.asVoid(
				passesAtOnce.search({
					id: "src/runner/pool.fixtures.ts#passesAtOnce",
					seed: 1,
					limits: runnerLimits,
					evaluator,
					reach: "full",
					bestSoFar: unwritten
				})
			)
	}
}

/** What a cut search gave back: its verdict's kind and its cases, and how many times a worker imported its property. */
type CutFound = Readonly<{ verdict: Verdict["kind"]; cases: number; imports: number }>

/** A verdict's cases: an exploration's or an exhaustion's, none of any other. */
const casesOf = (verdict: Verdict): number => {
	switch (verdict.kind) {
		case "explored":
		case "exhausted":
			return verdict.cases
		case "replayed":
		case "failed":
			return 0
	}
}

/** The times a worker of a pool (`usage`) imported the property `id`: once each readying of it. */
const importsOf = (usage: PoolUsage, id: string): number =>
	Option.match(
		Arr.findFirst(usage.properties, (used) => used.label === id),
		{ onNone: () => 0, onSome: (used) => used.imports.length }
	)

/**
 * Runs a search cut before it starts on a pool of one worker over the package at `root` (the checkout, so a mutant of
 * the worker reaches it), its pool cut as `cut.when` says, and gives back what it found, its property's imports read
 * from the pool's usage.
 */
export const cutSearchFound = (root: string, cut: CutBefore) =>
	Effect.scoped(
		Effect.gen(function* () {
			const pool = yield* poolOf({
				entry: WORKER_ENTRY,
				root,
				cwd: root,
				env: workerEnvironmentOf([], process.env),
				compile: sharedStore,
				places: placesOf(widthOf(1)),
				kinds: { only: { execArgv: process.execArgv, coverage: "none" } },
				served: Option.none(),
				runs: [],
				stall: needStallMillis,
				bounding: "summed"
			})
			yield* beforeTheCut(cut.when, pool.evaluatorOf("only"))
			yield* pool.cut
			const { id, planted, reach } = plantedOf(cut.search)
			const verdict = yield* planted.search({
				id,
				seed: 1,
				limits: runnerLimits,
				evaluator: pool.evaluatorOf("only"),
				reach,
				bestSoFar: unwritten
			})
			const usage = yield* pool.usage
			return {
				verdict: verdict.kind,
				cases: casesOf(verdict),
				imports: importsOf(usage, id)
			} satisfies CutFound
		})
	)

/**
 * What a search cut before it starts gives back, as its specification says: no case of the rotating stream, its run's
 * sample, starts, and its property is readied for none, while a verdict's witnesses run whole: the exhaustion's two
 * cases, the exploration's floor stream, each property imported once.
 */
export const cutFoundExpected = (search: CutSearch): CutFound => {
	switch (search) {
		case "an exhaustion":
			return { verdict: "exhausted", cases: 2, imports: 1 }
		case "an exploration":
			return { verdict: "explored", cases: runnerLimits.floor, imports: 1 }
		case "a rotating stream alone":
			return { verdict: "explored", cases: 0, imports: 0 }
	}
}

/** The CPU each case of the planted package's property spends, its own, in microseconds as process.cpuUsage reads it. */
const BURN_MICROS = 50_000

/** How a fuzz run names the planted package's property: by its module's path, or by its identity. */
export const burnsNamed: Gen<string> = (source) =>
	source.draw(element(["burns.test.ts", "burns.test.ts#burns"] as const))

/**
 * Writes into `directory` a package whose one property, `burns.test.ts#burns`, explores cases each of which spends
 * BURN_MICROS of its worker's CPU and passes: a package a fuzz run's CPU budget is spent over, its rotating stream's
 * opening round (features.ts casesToTarget(0, 0) cases) many times what a budget of a few seconds reaches. Each import
 * is the file URL of a module of `checkout`, or of its dependency, so a worker started over it runs the checkout's.
 */
const burningRoot = (directory: string, checkout: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const source = (module: string): string => url.pathToFileURL(`${checkout}/src/${module}`).href
		yield* fs.writeFileString(
			`${directory}/test.config.ts`,
			Arr.join(
				[
					`import { Layer } from "${import.meta.resolve("effect")}"`,
					`import { defineRunner, noMutation } from "${source("runner/config.ts")}"`,
					`export default defineRunner({ budget: { run: ${String(UNRUN_BUDGET)}, modules: ${String(UNRUN_BUDGET)} }, include: ["burns.test.ts"], smallStack: [], conditions: [], environment: [], layer: Layer.empty, mutation: noMutation })`,
					""
				],
				"\n"
			)
		)
		yield* fs.writeFileString(
			`${directory}/burns.test.ts`,
			Arr.join(
				[
					`import { Effect } from "${import.meta.resolve("effect")}"`,
					`import { int } from "${source("gen.ts")}"`,
					`import { property } from "${source("property.ts")}"`,
					"const burn = () => {",
					"\tconst start = process.cpuUsage().user",
					`\twhile (process.cpuUsage().user - start < ${String(BURN_MICROS)}) {}`,
					"}",
					"export const burns = property.explore(int(0, 1000), {",
					"\tneeds: {},",
					"\tsituations: [],",
					"\tcheck: () => () => Effect.sync(burn),",
					'\toracle: { kind: "specification", name: "a property planted to spend CPU on every case" },',
					"\tkept: [],",
					"\tkills: []",
					"})",
					""
				],
				"\n"
			)
		)
	})

/**
 * The rounds and cases a fuzz run's last line states, as runner/fuzz.ts writes it once its budget is spent, each count
 * with its one word where it is one (runner/counted.ts counted: `1 round`, `2 rounds`).
 */
const FUZZED = regex("(\\d+) rounds?, (\\d+) cases?")

/**
 * A fuzz run of the planted package in `directory` (burningRoot, its imports `checkout`'s) on one worker, under `budget`,
 * its property named as `named`, its lines held (effect's TestConsole), and what it gave back: its exit code, and the
 * rounds its last line states and whether its cases are fewer than its rotating stream's opening round holds
 * (features.ts casesToTarget(0, 0)), none when the line states neither.
 */
export const fuzzed = (directory: string, checkout: string, budget: string, named: string) =>
	Effect.gen(function* () {
		yield* burningRoot(directory, checkout)
		const shown = yield* TestConsole.make
		const code = yield* Effect.provideService(
			fuzzOn(directory, [budget, named], placesOf(widthOf(1))),
			Console.Console,
			shown
		)
		const lines = yield* shown.logLines
		return Arr.last(lines).pipe(
			Option.flatMap((line) => Option.fromNullishOr(FUZZED.exec(String(line)))),
			Option.map((matched) => ({
				code,
				rounds: Number(matched[1]),
				short: Number(matched[2]) < casesToTarget(0, 0)
			}))
		)
	})
