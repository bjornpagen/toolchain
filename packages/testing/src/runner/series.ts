import { Array as Arr, Effect, Option } from "effect"
import { type Branch, enumerated } from "#enumerate.ts"
import type { Gen } from "#gen.ts"
import {
	type CaseOrder,
	type CaseResult,
	type ChooserSpec,
	judgedLate,
	type Listed,
	type Noted,
	type Printed,
	type SeriesFrom,
	type SeriesOrder,
	type SeriesRan,
	sampledSeries,
	stops
} from "#runner/protocol.ts"
import { recorder } from "#source.ts"

/**
 * A series run on the process it was sent to (protocol.ts SeriesOrder): the process draws the series' cases itself, an
 * exhaustion's sketches enumerated over the property's space from the branch it was given or an exploration's stream
 * from its case seeds, runs them as the parent's window did, and gives back one summary in order, so the
 * search's cases cross no process boundary one by one and the first failing case in order is the same whoever ran which
 * series.
 */

/** The chooser of an enumeration's branch: its fixed decisions, every later one at its simplest. */
const branchChooser = (branch: Branch): ChooserSpec => ({
	kind: "prefix",
	values: branch.values.slice(0, branch.length),
	rest: { kind: "simplest" }
})

/**
 * The order of a series' case drawn by `chooser` under `drawn`'s steering, its tape kept as `keep` says, its notes
 * perceived, under the series' deadline.
 */
const orderOf = (
	series: SeriesOrder,
	chooser: ChooserSpec,
	drawn: CaseOrder["drawn"],
	keep: CaseOrder["keep"]
): CaseOrder => ({
	property: series.property,
	chooser,
	drawn,
	keep,
	sense: { kind: "notes" },
	deadline: series.deadline,
	print: "failing"
})

/**
 * The sketches a series names, each one case's branch: `count` from its start, in enumeration order over `space`, fewer
 * when the space ends.
 */
const sketchesOf = (
	space: Gen<unknown>,
	from: Extract<SeriesFrom, { kind: "sketches" }>
): ReadonlyArray<Branch> => {
	const recorded = recorder()
	const sketches: Array<Branch> = []
	let next: Option.Option<Branch> = Option.some({ values: from.start, length: from.length })
	while (Option.isSome(next) && sketches.length < from.count) {
		sketches.push(next.value)
		next = enumerated(recorded, space, next.value).next
	}
	return sketches
}

/**
 * A round's results: its orders evaluated `group` to an evaluation, in order, none after the first evaluation that
 * holds a case that did not pass, and none once `going` says no before an evaluation starts (its run's sample cut,
 * seriesRun), so the cases it ran are kept and only unstarted ones dropped.
 */
const roundOf = <R>(
	orders: ReadonlyArray<CaseOrder>,
	group: number,
	evaluate: (
		batch: Arr.NonEmptyReadonlyArray<CaseOrder>
	) => Effect.Effect<ReadonlyArray<CaseResult>, never, R>,
	going: () => boolean
): Effect.Effect<ReadonlyArray<CaseResult>, never, R> =>
	Effect.gen(function* () {
		const results: Array<CaseResult> = []
		for (const batch of Arr.chunksOf(orders, Math.max(1, group))) {
			if (!Arr.isReadonlyArrayNonEmpty(batch) || !going()) {
				break
			}
			const evaluated = yield* evaluate(batch)
			for (const result of evaluated) {
				results.push(result)
			}
			if (Arr.some(evaluated, stops)) {
				break
			}
		}
		return results
	})

/** A case as its series reads it: its result, a passing case its property used after it ended being misused. */
const judgedOf =
	(lateOf: (order: CaseOrder) => Option.Option<Printed>) =>
	(order: CaseOrder, result: CaseResult): CaseResult =>
		judgedLate(result, lateOf(order))

/** What the process spent on a series: how many cases it ran, and their milliseconds and CPU. */
type Spent = Readonly<{ ran: number; millis: number; cpu: number }>

/**
 * A series' summary from its cases in order through the first that stopped: those that passed, each noted situation
 * with how many noted it and the first of them that did, what they measured, and the case that stopped, if one did.
 */
const summaryOf = (
	passed: ReadonlyArray<CaseResult>,
	stopped: Option.Option<CaseResult>,
	spent: Spent
): SeriesRan => {
	const notes = new Map<string, Noted>()
	const measures = new Map<string, number>()
	for (const [place, result] of passed.entries()) {
		for (const key of new Set(result.notes)) {
			const before = notes.get(key)
			notes.set(key, before === undefined ? [key, 1, place] : [key, before[1] + 1, before[2]])
		}
		for (const [name, amount] of result.measures) {
			measures.set(name, (measures.get(name) ?? 0) + amount)
		}
	}
	return {
		ran: spent.ran,
		passed: passed.length,
		notes: Arr.fromIterable(notes.values()),
		measures: Arr.fromIterable(measures.entries()),
		millis: spent.millis,
		cpu: spent.cpu,
		first: Option.match(Arr.head(passed), {
			onNone: () => Option.match(stopped, { onNone: () => 0, onSome: (result) => result.cpu }),
			onSome: (result) => result.cpu
		}),
		stopped: Option.match(stopped, {
			onNone: () => ({ kind: "none" }) as const,
			onSome: (result) => ({ kind: "stopped", result }) as const
		})
	}
}

/**
 * Runs a series' cases here in order, `group` to an evaluation, each with its tape kept only when it fails, through
 * the first evaluation that holds a case that did not pass, or the last before `going` said no: an exhaustion's
 * sketches, each one case of its space, its branch's decisions forced and nothing after them (a property's check draws
 * nothing, so its space's case is the whole case), or a stream's cases, one a seed, each drawn from its case seed under
 * the stream's steering.
 */
const casesRun = <R>(
	evaluate: (
		batch: Arr.NonEmptyReadonlyArray<CaseOrder>
	) => Effect.Effect<ReadonlyArray<CaseResult>, never, R>,
	judged: (order: CaseOrder, result: CaseResult) => CaseResult,
	series: SeriesOrder,
	orders: ReadonlyArray<CaseOrder>,
	going: () => boolean
): Effect.Effect<SeriesRan, never, R> =>
	Effect.gen(function* () {
		const evaluated = yield* roundOf(orders, series.group, evaluate, going)
		const results = Arr.map(evaluated, (result, at): CaseResult =>
			Option.match(Arr.get(orders, at), {
				onNone: () => result,
				onSome: (order) => judged(order, result)
			})
		)
		const stop = Arr.findFirstIndex(results, (result) => result.outcome.kind !== "passed")
		return summaryOf(
			Option.match(stop, { onNone: () => results, onSome: (at) => Arr.take(results, at) }),
			Option.flatMap(stop, (at) => Arr.get(results, at)),
			{
				ran: results.length,
				millis: Arr.reduce(results, 0, (total, result) => total + result.millis),
				cpu: Arr.reduce(results, 0, (total, result) => total + result.cpu)
			}
		)
	})

/**
 * A series' cases' orders, in order, each with its tape kept only when it fails: an exhaustion's sketches over `space`,
 * each one case of it; or a stream's cases, one a seed.
 */
const ordersOf = (space: Gen<unknown>, series: SeriesOrder): ReadonlyArray<CaseOrder> => {
	const from = series.from
	switch (from.kind) {
		case "sketches":
			return Arr.map(sketchesOf(space, from), (sketch) =>
				orderOf(series, branchChooser(sketch), { kind: "unsteered" }, "nothing")
			)
		case "stream":
			return Arr.map(Arr.fromIterable(from.seeds), (seed) =>
				orderOf(series, { kind: "random", seed, skip: 0 }, from.drawn, "nothing")
			)
	}
}

/** A series' cases listed here, none run (protocol.ts Listed): their orders, none of whose cases depends on another. */
export const listOf = (space: Gen<unknown>, series: SeriesOrder): Listed => ({
	kind: "listed",
	cases: ordersOf(space, series)
})

/** Whether a series whose run's sample this process never cuts goes on: always. */
export const uncut = (): boolean => true

/**
 * Runs a series here, as its source says: an exhaustion's sketches over `space`, or a stream's cases. A passing case its
 * property used after it ended (`lateOf`, by its order) is misused, which stops its series. A series of its run's sample
 * (protocol.ts sampledSeries) stops before its next evaluation once `sampling` says this process starts no more of it
 * (its run's sample cut, protocol.ts ToWorker `cut`), its summary through the cases it ran (`ran` fewer than its
 * seeds, none stopped); every other series runs whole, whatever `sampling` says.
 */
export const seriesRun = <R>(
	space: Gen<unknown>,
	evaluate: (
		batch: Arr.NonEmptyReadonlyArray<CaseOrder>
	) => Effect.Effect<ReadonlyArray<CaseResult>, never, R>,
	lateOf: (order: CaseOrder) => Option.Option<Printed>,
	series: SeriesOrder,
	sampling: () => boolean
): Effect.Effect<SeriesRan, never, R> =>
	Effect.suspend(() =>
		casesRun(
			evaluate,
			judgedOf(lateOf),
			series,
			ordersOf(space, series),
			sampledSeries(series) ? sampling : uncut
		)
	)
