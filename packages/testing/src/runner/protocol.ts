import { Array as Arr, Effect, Option, Schema } from "effect"
import type { Residual } from "#features.ts"
import { wordsOf } from "#random.ts"
import { ClosureAnswer } from "#runner/closure-hash.ts"
import type { Limits } from "#runner/limits.ts"
import { Helper, Overrun } from "#runner/work.ts"
import {
	type Chooser,
	forcedChooser,
	prefixChooser,
	randomChooser,
	simplestChooser
} from "#source.ts"
import { KeyedReadSchema } from "#traces.ts"

/**
 * The seam between a search and the processes that evaluate its cases. A search (the parent's state machine) never
 * runs a case: it sends a CaseOrder, data that crosses a process boundary by structured cloning, and reads back a
 * CaseResult, data too, decoded at the boundary, so a case evaluates the same in-process (the inline evaluator) or on
 * any worker of the pool, and nothing a search finds depends on where a case ran or how many workers exist.
 */

const Float64s = Schema.declare((input): input is Float64Array => input instanceof Float64Array)

const Int32s = Schema.declare((input): input is Int32Array => input instanceof Int32Array)

/**
 * How a case's decisions are chosen, as data a process rebuilds its chooser from: a random stream (a case seed, after
 * `skip` words its search already drew from it, as a mutation draws its edits first), exactly given values (a replay,
 * a shrink candidate), given values and then the `rest` chooser (a mutant, an
 * enumeration's branch), or every decision at its simplest.
 */
export type ChooserSpec =
	| Readonly<{ kind: "random"; seed: number; skip: number }>
	| Readonly<{ kind: "forced"; values: Float64Array }>
	| Readonly<{ kind: "prefix"; values: Float64Array; rest: ChooserSpec }>
	| Readonly<{ kind: "simplest" }>

const ChooserSpec: Schema.Codec<ChooserSpec> = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("random"), seed: Schema.Finite, skip: Schema.Finite }),
	Schema.Struct({ kind: Schema.Literal("forced"), values: Float64s }),
	Schema.Struct({
		kind: Schema.Literal("prefix"),
		values: Float64s,
		rest: Schema.suspend(() => ChooserSpec)
	}),
	Schema.Struct({ kind: Schema.Literal("simplest") })
])

/** The chooser a spec names. */
export const chooserOf = (spec: ChooserSpec): Chooser => {
	switch (spec.kind) {
		case "random": {
			const words = wordsOf(spec.seed)
			for (let used = 0; used < spec.skip; used += 1) {
				words.next()
			}
			return randomChooser(words)
		}
		case "forced":
			return forcedChooser(spec.values, spec.values.length)
		case "prefix":
			return prefixChooser(spec.values, spec.values.length, chooserOf(spec.rest))
		case "simplest":
			return simplestChooser
	}
}

/** What a case was drawn under (replay.ts Drawn), as an order carries it. */
const Drawn = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("unsteered") }),
	Schema.Struct({ kind: Schema.Literal("steered"), pending: Schema.Array(Schema.Finite) })
])

/**
 * What a case perceives beyond its notes: nothing (`notes`), or V8's block coverage of the files whose URL ends with
 * one of `files` (`blocks`), a trace a steered search keeps seeds by.
 */
const Sense = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("notes") }),
	Schema.Struct({ kind: Schema.Literal("blocks"), files: Schema.NonEmptyArray(Schema.String) })
])

export type Sense = typeof Sense.Type

/**
 * One case, as a search orders it: the property (by identity), how its decisions are chosen, the steering it is drawn
 * under, whether its tape comes back when it passes (`tape`, for a seed or an enumeration's next branch), what it
 * perceives, how long it may run before it is hung (milliseconds), and whether a passing case is printed too (a failing
 * or hung case always is).
 */
const CaseOrder = Schema.Struct({
	property: Schema.String,
	chooser: ChooserSpec,
	drawn: Drawn,
	keep: Schema.Literals(["nothing", "tape"]),
	sense: Sense,
	deadline: Schema.Finite,
	print: Schema.Literals(["failing", "always"])
})

export type CaseOrder = typeof CaseOrder.Type

/**
 * The orders one evaluation takes at once, all of one property: one case, or a batched property's batch, whose cases
 * its check takes together.
 */
const Batch = Schema.NonEmptyArray(CaseOrder)

export type Batch = typeof Batch.Type

/** A case's tape (tape.ts Tape), as a result carries it. */
const Tape = Schema.Struct({
	length: Schema.Finite,
	values: Float64s,
	lo: Float64s,
	hi: Float64s,
	spanStart: Int32s,
	spanEnd: Int32s,
	spanDepth: Int32s,
	spanLabel: Schema.Array(Schema.String),
	status: Schema.Literals(["complete", "overrun"])
})

/**
 * A case as the report prints it: its value as it ran (the property's show, or its structural form) with what the
 * property drew from the case's own tape, or `undrawn` when its space never finished drawing it.
 */
const Printed = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("drawn"),
		value: Schema.String,
		draws: Schema.Array(Schema.String)
	}),
	Schema.Struct({ kind: Schema.Literal("undrawn"), why: Schema.String })
])

export type Printed = typeof Printed.Type

/**
 * Who ended the process of a case lost with it: its pool, past the bound it watched the case's phase under and the
 * grace, by the leg of its watch that fired (`bound`, runner/pool.ts, with what that leg measured), which a case that
 * never ends reaches, and so may a machine loaded past telling a case's progress from none; its property's module,
 * which threw as its worker imported it (`import`, runner/load.ts LoadFailed, the module's path and what it threw), so
 * no case ran; or anything else (`other`): a crash, a signal its pool did not send (its own watchdog's), a message its
 * pool's protocol does not read, a worker that could not start or answered amiss. None is a check of the property, so
 * the mutator never counts a red any brings about as a mutant's catch (mutate/schedule.ts Red); an import's is the one
 * no machine's load brings about, so the kill gate names it (mutate/verdict.ts Unjudged `red at its import`).
 */
const LostBy = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("bound"), overrun: Overrun }),
	Schema.Struct({ kind: Schema.Literal("import"), module: Schema.String }),
	Schema.Struct({ kind: Schema.Literal("other") })
])

export type LostBy = typeof LostBy.Type

/** A loss its pool's bound did not bring about. */
export const lostOtherwise: LostBy = { kind: "other" }

/**
 * How a case ended: it passed, keeping its tape and its printed form as its order asked; it passed but used its case
 * after the case ended (`misused`); its check failed, with the failure as its report states it; it ran past its
 * deadline (`hung`); its process ended while it ran (`lost`: a blocked event loop its watchdog ended, a crash, its pool
 * past its bound, LostBy), which the parent reports with what the process last wrote; or it could not have its
 * resources, because a need of its property did not open on its process or failed the case (its check failed with a
 * NeedFailed: a take of a need, or a need the check opened itself), `unopened`, which is no fact of the case's value. A
 * failed or hung case carries its tape and its printed form.
 */
const CaseOutcome = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("passed"),
		kept: Schema.Union([
			Schema.Struct({ kind: Schema.Literal("nothing") }),
			Schema.Struct({ kind: Schema.Literal("tape"), tape: Tape })
		]),
		shown: Schema.Union([
			Schema.Struct({ kind: Schema.Literal("unshown") }),
			Schema.Struct({ kind: Schema.Literal("shown"), printed: Printed })
		])
	}),
	Schema.Struct({ kind: Schema.Literal("misused"), printed: Printed }),
	Schema.Struct({
		kind: Schema.Literal("failed"),
		failure: Schema.String,
		tape: Tape,
		printed: Printed
	}),
	Schema.Struct({ kind: Schema.Literal("hung"), leg: Schema.String, tape: Tape, printed: Printed }),
	Schema.Struct({ kind: Schema.Literal("lost"), by: LostBy, report: Schema.String }),
	Schema.Struct({ kind: Schema.Literal("unopened"), need: Schema.String, message: Schema.String })
])

export type CaseOutcome = typeof CaseOutcome.Type

/**
 * One case's trace under the `blocks` sense: each range of code it ran, keyed by its script's URL and its offsets
 * (`<url>:<start>:<end>`), so traces from different processes merge, with the class of its count there.
 */
const Trace = Schema.Array(Schema.Tuple([Schema.String, Schema.Finite]))

export type Trace = typeof Trace.Type

/**
 * How a case's draw ended: every decision it made, its count, or a forced chooser (a replay's, a kept case's) ran out or
 * no longer fit, where its count says nothing of the values it was given (`overrun`).
 */
const Drew = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("complete"), decisions: Schema.Finite }),
	Schema.Struct({ kind: Schema.Literal("overrun") })
])

export type Drew = typeof Drew.Type

/**
 * One case's result: how its draw ended, the situations it noted, what it measured (Case.measure, by name), its trace,
 * how it ended, how long it took in milliseconds, and how many milliseconds of its process's CPU (user and system) it
 * took meanwhile.
 */
const CaseResult = Schema.Struct({
	drew: Drew,
	notes: Schema.Array(Schema.String),
	measures: Schema.Array(Schema.Tuple([Schema.String, Schema.Finite])),
	trace: Trace,
	outcome: CaseOutcome,
	millis: Schema.Finite,
	cpu: Schema.Finite
})

export type CaseResult = typeof CaseResult.Type

/**
 * Where a series' cases come from, which its process draws itself: an exhaustion's sketches, `count` of them enumerated
 * over the property's space from the branch of the first (the first `length` of `start`), a sketch being one case of the
 * space and every case its property's own draws enumerate from it, fewer when the space ends first; or a stream of an
 * exploration's cases, one a seed, each drawn from its case seed (random.ts caseSeed) under the stream's steering: the
 * rotating stream's unsteered, the floor's of a property that requires no situation, steered toward none.
 */
const SeriesFrom = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("sketches"),
		start: Float64s,
		length: Schema.Finite,
		count: Schema.Finite
	}),
	Schema.Struct({ kind: Schema.Literal("stream"), seeds: Float64s, drawn: Drawn })
])

export type SeriesFrom = typeof SeriesFrom.Type

/**
 * A series of one property's cases on one process, the unit an exhaustion and an exploration's rotating stream are sent
 * in: its property, where its cases come from, how many of them one evaluation takes (`group`: one, or a batched
 * property's batch size), and each case's deadline. The process draws the cases itself, runs them in order, and gives
 * back one summary, so its cases cross no process boundary one by one.
 */
const SeriesOrder = Schema.Struct({
	property: Schema.String,
	from: SeriesFrom,
	group: Schema.Finite,
	deadline: Schema.Finite
})

export type SeriesOrder = typeof SeriesOrder.Type

/**
 * Whether a series is of its run's sample: a rotating stream's, the one stream drawn unsteered (SeriesFrom), whose cases
 * a fuzz budget bounds (runner/fuzz.ts); the only series a cut stops before its end (Evaluator `sampling`, ToWorker
 * `cut`). An exhaustion's sketches and a floor stream are a verdict's witnesses, and always run whole.
 */
export const sampledSeries = (series: SeriesOrder): boolean =>
	series.from.kind === "stream" && series.from.drawn.kind === "unsteered"

/** How many cases a series' source names: its sketches (one deadline each), or its stream's seeds. */
const seriesCases = (from: SeriesFrom): number => {
	switch (from.kind) {
		case "sketches":
			return from.count
		case "stream":
			return from.seeds.length
	}
}

/**
 * A situation the cases of a series noted: its key, how many of the series' passing cases noted it, and the place among
 * them of the first that did, from 0, so a search adds a series to its tally as it would add its cases one by one.
 */
const Noted = Schema.Tuple([Schema.String, Schema.Finite, Schema.Finite])

export type Noted = typeof Noted.Type

/**
 * What a series found, in order through its first case that stopped (every case, when none did): how many of those
 * cases passed, the situations they noted, what they measured (by name, summed), and the first case that did not pass,
 * if one did; and how many cases the process ran for it in all, with their milliseconds and CPU (cases of later
 * sketches that ran in the same rounds among them).
 */
const SeriesRan = Schema.Struct({
	ran: Schema.Finite,
	passed: Schema.Finite,
	notes: Schema.Array(Noted),
	measures: Schema.Array(Schema.Tuple([Schema.String, Schema.Finite])),
	millis: Schema.Finite,
	cpu: Schema.Finite,
	first: Schema.Finite,
	stopped: Schema.Union([
		Schema.Struct({ kind: Schema.Literal("none") }),
		Schema.Struct({ kind: Schema.Literal("stopped"), result: CaseResult })
	])
})

export type SeriesRan = typeof SeriesRan.Type

/**
 * An order to count an exhaustion's space on the process it is sent to, before any of its cases runs: its property,
 * every how many cases to give the branch of (where the exhaustion's series start), and the CPU the count may spend
 * before the space is uncountable (enumerate.ts countWithin).
 */
const CountOrder = Schema.Struct({
	property: Schema.String,
	every: Schema.Finite,
	cpu: Schema.Finite
})

export type CountOrder = typeof CountOrder.Type

/** A point in enumeration order, as a count gives it back (enumerate.ts Branch). */
const Branch = Schema.Struct({ values: Float64s, length: Schema.Finite })

/**
 * What a count gave back: the space counted (how many cases, and the branch of every `every`-th from the first); a space
 * whose count took more than its CPU, too large to exhaust; or the result that stopped it before it counted, its
 * property not readied on its process (a need that did not open, a module that did not load) or its process lost.
 */
const CountAnswer = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("counted"),
		cases: Schema.Finite,
		starts: Schema.Array(Branch)
	}),
	Schema.Struct({ kind: Schema.Literal("uncountable") }),
	Schema.Struct({ kind: Schema.Literal("stopped"), result: CaseResult })
])

export type CountAnswer = typeof CountAnswer.Type

/**
 * A series' cases as its process lists them without running any (Work `list`): each one's order, so its search can run
 * them one at a time to find the one that lost its worker (runner/search.ts isolated); or the result that stopped it
 * before it listed, its property not readied on its process or its process lost.
 */
const Listed = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("listed"), cases: Schema.Array(CaseOrder) }),
	Schema.Struct({ kind: Schema.Literal("stopped"), result: CaseResult })
])

export type Listed = typeof Listed.Type

/**
 * What a unit holds: a batch of one property's cases, a series of them its process draws, or the count of an
 * exhaustion's space.
 */
const Work = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("cases"), batch: Batch }),
	Schema.Struct({ kind: Schema.Literal("series"), series: SeriesOrder }),
	Schema.Struct({ kind: Schema.Literal("count"), count: CountOrder }),
	Schema.Struct({ kind: Schema.Literal("list"), list: SeriesOrder })
])

export type Work = typeof Work.Type

/** The property a unit's work is of, and how many cases it holds, as its orders carry them. */
export const workOf = (work: Work): Readonly<{ property: string; cases: number }> => {
	switch (work.kind) {
		case "cases":
			return { property: Arr.headNonEmpty(work.batch).property, cases: work.batch.length }
		case "series":
			return { property: work.series.property, cases: seriesCases(work.series.from) }
		case "count":
			return { property: work.count.property, cases: 0 }
		case "list":
			return { property: work.list.property, cases: 0 }
	}
}

/** What a unit gave back: its batch's results, one an order, its series' summary, or its count's answer. */
const Done = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("cases"), results: Schema.Array(CaseResult) }),
	Schema.Struct({ kind: Schema.Literal("series"), ran: SeriesRan }),
	Schema.Struct({ kind: Schema.Literal("count"), answer: CountAnswer, cpu: Schema.Finite }),
	Schema.Struct({ kind: Schema.Literal("list"), listed: Listed })
])

export type Done = typeof Done.Type

/** Whether a unit's work is a series of its run's sample (sampledSeries), which a cut stops. */
export const sampledWork = (work: Work): boolean =>
	work.kind === "series" && sampledSeries(work.series)

/**
 * A series of its run's sample answered once the sample is cut before the series started (Evaluator `sampling`): no
 * case of it run, none stopped, its every case unstarted.
 */
export const unsampled: Done = {
	kind: "series",
	ran: {
		ran: 0,
		passed: 0,
		notes: [],
		measures: [],
		millis: 0,
		cpu: 0,
		first: 0,
		stopped: { kind: "none" }
	}
}

/** The result of a case that never ran: no decision made, nothing noted, measured or traced, and why. */
const unranResult = (outcome: CaseOutcome): CaseResult => ({
	drew: { kind: "complete", decisions: 0 },
	notes: [],
	measures: [],
	trace: [],
	outcome,
	millis: 0,
	cpu: 0
})

/**
 * What bounds a unit's evaluation on a worker: each of its cases' deadlines, added up; a series, one deadline a case of
 * its source (a sketch, a stream's case); a count, the CPU it may spend.
 */
export const deadlinesOf = (work: Work): number => {
	switch (work.kind) {
		case "cases":
			return Arr.reduce(work.batch, 0, (total, order) => total + order.deadline)
		case "series":
			return seriesCases(work.series.from) * work.series.deadline
		case "count":
			return work.count.cpu
		case "list":
			return seriesCases(work.list.from) * work.list.deadline
	}
}

/**
 * The longest deadline of one case of a unit: the longest of a batch's orders' deadlines, a series' one deadline a case,
 * a count's CPU.
 */
export const longestDeadlineOf = (work: Work): number => {
	switch (work.kind) {
		case "cases":
			return Arr.reduce(work.batch, 0, (longest, order) => Math.max(longest, order.deadline))
		case "series":
			return work.series.deadline
		case "count":
			return work.count.cpu
		case "list":
			return work.list.deadline
	}
}

/**
 * A unit's first evaluation, as a worker runs it again warm when it retires the unit's property (runner/worker.ts
 * retire; never for a property whose cases run in child processes, worker.ts Again): a batch is one evaluation, so a
 * batch's unit is its own; a series', its source's first `group` cases (a batched property's batch, one case
 * otherwise); a count runs no case, none.
 */
export const firstEvaluationOf = (work: Work): Option.Option<Work> => {
	switch (work.kind) {
		case "cases":
			return Option.some(work)
		case "series":
			return Option.some({
				kind: "series",
				series: { ...work.series, from: firstGroupOf(work.series.from, work.series.group) }
			})
		case "count":
		case "list":
			return Option.none()
	}
}

/** A series' source cut to its first `group` cases: its first `group` sketches, or its stream's first `group` seeds. */
const firstGroupOf = (from: SeriesFrom, group: number): SeriesFrom => {
	switch (from.kind) {
		case "sketches":
			return { ...from, count: Math.min(from.count, group) }
		case "stream":
			return { ...from, seeds: from.seeds.slice(0, group) }
	}
}

/**
 * The CPU (ms) of the first case a unit's answer says its worker ran: a batch's first result's, a series' first case's,
 * none for a count. A worker's first case of a property runs its code cold (V8 interprets and compiles it on that
 * worker, each worker's pools sized to its share), so a run on more workers runs more cases cold: the worker runs the
 * unit's first evaluation again as it retires the property (firstEvaluationOf), and what that first case spent cold
 * beyond what it spends warm is the property's readying on that worker, never its cases' work (runner/worker.ts retire).
 * A property whose cases run in child processes has no evaluation run again (worker.ts Again): what its first case
 * spends is its children's, as much the second time, so all of it counts as its cases' work.
 */
export const firstCaseCpuOf = (done: Done): number => {
	switch (done.kind) {
		case "cases":
			return Option.match(Arr.head(done.results), {
				onNone: () => 0,
				onSome: (result) => result.cpu
			})
		case "series":
			return done.ran.first
		case "count":
		case "list":
			return 0
	}
}

/** How many cases a unit's answer says its worker ran, and their milliseconds and CPU. */
export const ranOf = (done: Done): Readonly<{ cases: number; millis: number; cpu: number }> => {
	switch (done.kind) {
		case "cases":
			return {
				cases: done.results.length,
				millis: Arr.reduce(done.results, 0, (total, result) => total + result.millis),
				cpu: Arr.reduce(done.results, 0, (total, result) => total + result.cpu)
			}
		case "series":
			return { cases: done.ran.ran, millis: done.ran.millis, cpu: done.ran.cpu }
		case "count":
			return { cases: 0, millis: 0, cpu: done.cpu }
		case "list":
			return { cases: 0, millis: 0, cpu: 0 }
	}
}

/** The report of a worker that answered a unit with the other kind of answer: a defect of its process. */
const misanswered = "its worker answered it with the other kind of answer than its unit holds"

/** A batch's results, as its worker answered them; a series' summary in their place is a lost case. */
export const resultsOf = (done: Done): ReadonlyArray<CaseResult> => {
	switch (done.kind) {
		case "cases":
			return done.results
		case "series":
		case "count":
		case "list":
			return [lostResult(misanswered, lostOtherwise)]
	}
}

/** A series' summary, as its worker answered it; a batch's results in its place stop it, lost. */
export const seriesRanOf = (done: Done): SeriesRan => {
	switch (done.kind) {
		case "series":
			return done.ran
		case "cases":
		case "count":
		case "list":
			return {
				ran: 0,
				passed: 0,
				notes: [],
				measures: [],
				millis: 0,
				cpu: 0,
				first: 0,
				stopped: { kind: "stopped", result: lostResult(misanswered, lostOtherwise) }
			}
	}
}

/** A count's answer, as its worker answered it; any other answer in its place stops it, lost. */
export const countAnswerOf = (done: Done): CountAnswer => {
	switch (done.kind) {
		case "count":
			return done.answer
		case "cases":
		case "series":
		case "list":
			return { kind: "stopped", result: lostResult(misanswered, lostOtherwise) }
	}
}

/** A list's answer, as its worker answered it; any other answer in its place stops it, lost. */
export const listedOf = (done: Done): Listed => {
	switch (done.kind) {
		case "list":
			return done.listed
		case "cases":
		case "series":
		case "count":
			return { kind: "stopped", result: lostResult(misanswered, lostOtherwise) }
	}
}

/**
 * A case's result as its search judges it once it knows whether the case was used after it ended (`late`, printed as
 * it ran): a passing case so used is misused, whichever evaluation ran it, a batch or a series; any other stands.
 */
export const judgedLate = (result: CaseResult, late: Option.Option<Printed>): CaseResult =>
	Option.match(late, {
		onNone: () => result,
		onSome: (printed) =>
			result.outcome.kind === "passed"
				? { ...result, outcome: { kind: "misused", printed } }
				: result
	})

/**
 * A result no process gave: the case's process ended while it ran, by `by` (LostBy), with what the process last
 * wrote.
 */
export const lostResult = (report: string, by: LostBy): CaseResult =>
	unranResult({ kind: "lost", by, report })

/** What a unit no process could run gives back: each of its cases, or its series, ended as `result` says. */
export const doneWith = (work: Work, result: CaseResult): Done => {
	switch (work.kind) {
		case "cases":
			return { kind: "cases", results: Arr.map(work.batch, () => result) }
		case "series":
			return {
				kind: "series",
				ran: {
					ran: 0,
					passed: 0,
					notes: [],
					measures: [],
					millis: 0,
					cpu: 0,
					first: 0,
					stopped: { kind: "stopped", result }
				}
			}
		case "count":
			return { kind: "count", answer: { kind: "stopped", result }, cpu: 0 }
		case "list":
			return { kind: "list", listed: { kind: "stopped", result } }
	}
}

/**
 * The result of a case whose property's need `need` did not open on its process: why (its NeedFailed's message, its
 * open past its group's bound among them).
 */
export const unopenedResult = (need: string, message: string): CaseResult =>
	unranResult({ kind: "unopened", need, message })

/**
 * Where a search's cases evaluate. `evaluate` runs batches and gives back each batch's results in order, ending with the
 * first batch in order that holds a result `stop` holds of (a window whose case failed, a shrink whose candidate
 * failed); the batches after it that have not started are dropped, and those that have run to their end unread.
 * `series` runs series of cases their processes draw and gives back each one's summary in order, ending with the first
 * whose case stopped, the same way. `count` counts an exhaustion's space where its cases run (on a worker of the pool,
 * so no count holds the pool's parent, which answers every worker). `width` is how many batches could start at once now, at least one, what a shrink
 * speculates over and a window of series counts them by. `workers` is how many processes may ever run its units at
 * once, the most a search's sample can spread over, which a search cuts its streams and spaces into no more series
 * than. Two exist: the pool (a worker a core) and inline (this process, one batch at a time), and a search finds the
 * same on either.
 *
 * Each of `evaluate`, `series`, `count` and `list` is one round of its search, and says how many dependent rounds its
 * search's plan still holds after it (`ahead`): rounds whose cases it cannot draw until this one's results are read.
 * A plan states what its budgets bound and its own structure fixes: a witness window's later windows and the steered
 * phase at its budget, a rotating stream's opening round, an enumeration's series after its count, a shrink's
 * candidates left in its budget. A round a result alone calls for (a rotating round past the opening, which runs only
 * when a case reached something new) is counted by no plan before it, so `ahead` is 0 at a search's last planned round.
 * The pool orders its queue by it (runner/schedule.ts Scheduled), so a long chain of rounds is never starved behind
 * independent units, and a worker that ran a round's last unit, with rounds ahead, keeps to its search until the next
 * round is queued. It moves when work runs, never what it finds. `ended` says a property's search, replay or
 * migration ran its last round (its id, the property its units name): with rounds still ahead in its plan (a shrink
 * that reached its minimum, a search stopped by a failure), no worker keeps to it any longer. `sampling` says whether
 * it still starts its run's sample's cases (sampledSeries): until its run's fuzz budget is spent (runner/fuzz.ts, Pool
 * `cut`), after which every series of the sample it holds stops before its next case and gives back its summary
 * through the cases it ran, every finished case's verdict kept, so a rotating stream ends with the cases its last
 * round ran (runner/search.ts exploreSearch).
 */
export type Evaluator = Readonly<{
	evaluate: (
		batches: ReadonlyArray<Batch>,
		stop: (result: CaseResult) => boolean,
		ahead: number
	) => Effect.Effect<ReadonlyArray<ReadonlyArray<CaseResult>>>
	series: (
		orders: ReadonlyArray<SeriesOrder>,
		ahead: number
	) => Effect.Effect<ReadonlyArray<SeriesRan>>
	count: (order: CountOrder, ahead: number) => Effect.Effect<CountAnswer>
	list: (series: SeriesOrder, ahead: number) => Effect.Effect<Listed>
	width: Effect.Effect<number>
	workers: number
	ended: (property: string) => Effect.Effect<void>
	sampling: Effect.Effect<boolean>
}>

/**
 * Which cases a search runs: every phase (`full`); its witnesses alone (kept tokens, the floor and steered phase, an
 * exhaustion's every case), as a kill's verdict reads them; or its rotating stream alone, as a fuzz round runs one, its
 * witnesses being the same on every seed. An exhaustion has no rotating stream and runs its every case at any reach.
 */
export type Reach = "full" | "witnesses" | "rotating"

/**
 * What a search runs with: its property's identity, the run's seed, the runner's limits, its evaluator and reach, and
 * where it writes each failing case its shrink holds as the smallest so far (`bestSoFar`), by its replay token, as it
 * takes it: the case as it failed, then each smaller one the shrink accepts (shrink.ts shrinkInOrder). A shrink can
 * run for hours, and its best is otherwise in memory until it ends, so a run stopped before then keeps the smallest
 * failure it reached.
 */
export type SearchRun = Readonly<{
	id: string
	seed: number
	limits: Limits
	evaluator: Evaluator
	reach: Reach
	bestSoFar: (token: string) => Effect.Effect<void>
}>

/** A search run that writes no shrink's best as it goes: one whose caller judges its verdict alone, as data. */
export const unwritten: SearchRun["bestSoFar"] = () => Effect.void

/**
 * Where a case was drawn: a kept token, a phase of its search (the witnesses `floor`, `steered` and `exhaustive`, the
 * run's `independent` sample), or the case a replay names.
 */
export type CasePhase = "kept" | "floor" | "steered" | "exhaustive" | "independent" | "replayed"

/**
 * How far a failing case was shrunk: no candidate made progress, its budget ran out, a candidate's need failed
 * (`unopened`: the need and why, after which no candidate ran, since every one would take the need again), or it was
 * not shrunk.
 */
export type Shrinking =
	| Readonly<{ kind: "minimal"; candidates: number }>
	| Readonly<{ kind: "budget"; candidates: number }>
	| Readonly<{ kind: "unopened"; candidates: number; need: string; message: string }>
	| Readonly<{ kind: "unshrunk" }>

/** The witnesses a coverage verdict was judged on: an exploration's floor and steered cases, or an exhaustion's every
 * case. */
type Witnessed =
	| Readonly<{ kind: "streams"; floor: number; steered: number }>
	| Readonly<{ kind: "space"; cases: number }>

/**
 * How a finding whose case gave back no tape (a case used after it ended, a case lost with its process) names that
 * case: by its replay token, its tape where its process gave one back or else the chooser that drew it (replay.ts
 * ReplayCase); or, the one way a case goes unnamed, why: a case lost in a series or a batch of several whose cases,
 * run again one at a time, lost no worker (runner/search.ts isolated), or a count, which runs no case.
 */
export type Witness =
	| Readonly<{ kind: "token"; token: string }>
	| Readonly<{ kind: "unnamed"; why: string }>

/**
 * Why a property failed: a case failed (shrunk as far as it went), hung, used its case after it ended, or was lost
 * with its process (by its pool's bound or otherwise, LostBy); a check run whole as one process, which draws no case,
 * said red (`rejected`: a foreign module's command, mutate/foreign.ts, with what it printed); a need of the property did
 * not open on a process or failed a case there, so no case of it was judged (`unopened`, borne by no case, printed
 * once, never shrunk); a required situation no witness reached; a kept or replayed token that no longer runs as it
 * says (`stale`); or an exhaustion's space too large to count within the case deadline. Every case-borne finding names
 * where its case came from and prints it as it ran, with its replay token: a failed or hung case's by its tape, a stale
 * one's as it was given, and a misused or lost case's as its Witness names it. A run names a token as a failure's
 * replay only once the case it names, judged alone in a fresh process, fails as the failure did (runner/alone.ts
 * judgedAlone); a failure whose token does not is `unreproduced`: the finding as its search reported it, its token and
 * what that token did alone (its replay's verdict), and the smallest case its shrink held on the way that does fail so
 * alone, none when none does.
 */
export type Finding =
	| Readonly<{
			kind: "falsified"
			phase: CasePhase
			where: string
			printed: Printed
			failure: string
			shrinking: Shrinking
			token: string
	  }>
	| Readonly<{
			kind: "hung"
			phase: CasePhase
			where: string
			/** What the case's guard read as it stopped it (runner/work.ts overrunText): its CPU spent, or its stall. */
			leg: string
			printed: Printed
			token: string
	  }>
	| Readonly<{
			kind: "misused"
			phase: CasePhase
			where: string
			printed: Printed
			witness: Witness
	  }>
	| Readonly<{
			kind: "lost"
			phase: CasePhase
			where: string
			by: LostBy
			report: string
			witness: Witness
	  }>
	| Readonly<{ kind: "rejected"; where: string; report: string }>
	| Readonly<{ kind: "unopened"; need: string; message: string }>
	| Readonly<{
			kind: "unreached"
			missing: Arr.NonEmptyReadonlyArray<string>
			witnessed: Witnessed
	  }>
	| Readonly<{ kind: "stale"; phase: CasePhase; where: string; why: string; token: string }>
	| Readonly<{ kind: "uncountable"; box: string; deadline: number }>
	| Readonly<{
			kind: "unreproduced"
			finding: Replayable
			token: string
			alone: Verdict
			closest: Option.Option<string>
	  }>

/** A finding a run names by a replay token: a failed case's, a hung one's, and a misused or lost one's (its Witness). */
export type Replayable = Extract<
	Finding,
	Readonly<{ kind: "falsified" | "hung" | "misused" | "lost" }>
>

/** What a property's cases measured (Case.measure): each name's sum over every case its search ran, by first use. */
export type Measures = ReadonlyArray<readonly [name: string, sum: number]>

/**
 * What a search concluded: an exploration's residual over its independent cases and what its coverage cost, an
 * exhaustion's proof inside its box, a replayed case that passed, or a finding; each with what its cases measured.
 */
export type Verdict =
	| Readonly<{
			kind: "explored"
			cases: number
			floor: number
			steered: number
			residual: Residual
			measures: Measures
	  }>
	| Readonly<{ kind: "exhausted"; cases: number; box: string; measures: Measures }>
	| Readonly<{ kind: "replayed"; printed: Printed }>
	| Readonly<{ kind: "failed"; finding: Finding }>

/** Whether a verdict of each kind is a pass: every kind but a finding's, so a kind added to Verdict states whether. */
const passingVerdicts: Readonly<Record<Verdict["kind"], boolean>> = {
	explored: true,
	exhausted: true,
	replayed: true,
	failed: false
}

/** Whether a search's verdict is a pass (`passingVerdicts`, by its kind). */
export const verdictPassed = (verdict: Verdict): boolean => passingVerdicts[verdict.kind]

/**
 * One run need's value as the runner's process opened it (runner/runs.ts), by its key: its value's JSON encoding, or why
 * it did not open (or did not encode), which every need reading it fails with.
 */
const RunValue = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("opened"), key: Schema.String, value: Schema.Json }),
	Schema.Struct({ kind: Schema.Literal("failed"), key: Schema.String, message: Schema.String })
])

export type RunValue = typeof RunValue.Type

/**
 * The first message the parent sends a worker, as it forks it: its run's run need values and the helpers those needs
 * left running in the parent (runner/work.ts helpersKnown), which the worker holds before it says it is ready, so a
 * worker that cannot read them fails before it is ready and is not forked again.
 */
export const RunsOrder = Schema.Struct({
	kind: Schema.Literal("runs"),
	values: Schema.Array(RunValue),
	helpers: Schema.Array(Helper)
})

export type RunsOrder = typeof RunsOrder.Type

/**
 * Every later message from the parent to a worker: evaluate these units, each a batch under its id; give back these unstarted units; the
 * closure hash of a module it asked for (runner/closure-requests.ts); or a property retired, its search ended, so no
 * unit of it comes after the ones already sent, which a worker that ran a case of it answers (FromWorker `retired`)
 * once it ran the first evaluation it ran of it again, warm, before any unit sent after; or the run's sample cut (Pool
 * `cut`), so every series of it (sampledSeries) the worker runs or holds stops before its next case, the one it runs
 * giving back its summary through the cases it ran and every one it has not started none (`unsampled`).
 */
export const ToWorker = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("evaluate"),
		units: Schema.NonEmptyArray(Schema.Struct({ unit: Schema.Finite, work: Work }))
	}),
	Schema.Struct({ kind: Schema.Literal("revoke"), units: Schema.Array(Schema.Finite) }),
	Schema.Struct({ kind: Schema.Literal("closure"), module: Schema.String, answer: ClosureAnswer }),
	Schema.Struct({ kind: Schema.Literal("retire"), property: Schema.String }),
	Schema.Struct({ kind: Schema.Literal("cut") })
])

export type ToWorker = typeof ToWorker.Type

/**
 * The CPU (ms) a worker's children took while it did one thing (readied a property, ran a unit): those it waited for,
 * user and system, as its system states them (runner/usage.ts childrenCpuNow); or that its system states none.
 */
const ChildrenCpu = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("stated"), millis: Schema.Finite }),
	Schema.Struct({ kind: Schema.Literal("unstated") })
])

export type ChildrenCpu = typeof ChildrenCpu.Type

/** A keyable read as it crosses from a worker to its parent (runner/strace.ts KeyedRead). */
export const TraceWire = Schema.Union([
	KeyedReadSchema,
	Schema.Struct({
		kind: Schema.Literal("postgres"),
		path: Schema.String,
		outcome: Schema.Literal("present")
	})
])

/** Who owns an act as it crosses from a worker to its parent (runner/observe.ts ActOwner). */
const OwnerWire = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("property"), property: Schema.String }),
	Schema.Struct({ kind: Schema.Literal("need"), need: Schema.String }),
	Schema.Struct({ kind: Schema.Literal("worker") })
])

/**
 * A worker's reads since its last drain as they cross to its parent with a property's answer (runner/observe.ts
 * Drained): each owner's (`owned`), who made its windows' (`by`), and the keys of the needs the answered property
 * holds on the worker (`holds`, runner/case.ts Holdings), whose reads so far the property takes with its own
 * (runner/pool.ts answeredOn).
 */
const DrainedWire = Schema.Struct({
	owned: Schema.Array(Schema.Struct({ owner: OwnerWire, reads: Schema.Array(TraceWire) })),
	by: Schema.Literals(["none", "process", "children"]),
	holds: Schema.Array(Schema.String)
})

export type DrainedWire = typeof DrainedWire.Type

/**
 * An observation as it crosses from a worker to its parent (runner/observe.ts Observation), and as a database template
 * keeps its build's (resources/template.ts).
 */
export const ObservationWire = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("read"), call: Schema.String, path: Schema.String }),
	Schema.Struct({ kind: Schema.Literal("child"), call: Schema.String, command: Schema.String }),
	Schema.Struct({ kind: Schema.Literal("network"), call: Schema.String, target: Schema.String }),
	Schema.Struct({ kind: Schema.Literal("thread"), entry: Schema.String })
])

/**
 * What a worker's retire of a property it ran a case of found (runner/worker.ts retire), running the first evaluation
 * it ran of it (firstEvaluationOf) again, warm: what that evaluation's first case spent cold beyond what it spent now
 * (`warmUp`, ms of CPU, which the property's readying on the worker holds and its cases' work does not), and the run
 * again's own wall time and CPU, its children's and its session backends' since the worker's last count, and its reads,
 * all the property's readying on the worker.
 */
const Rerun = Schema.Struct({
	warmUp: Schema.Finite,
	millis: Schema.Finite,
	cpu: Schema.Finite,
	children: ChildrenCpu,
	backends: Schema.Finite,
	drained: DrainedWire
})

export type Rerun = typeof Rerun.Type

/**
 * Whether a unit a worker answered was its property's first evaluation there that ran a case of it, which its retire
 * runs again (runner/worker.ts retire): noted, with that evaluation (firstEvaluationOf), so the parent waits on the
 * retire's answer (FromWorker `retired`) exactly where the worker gives one; or not (it ran no case, it was not the
 * first, or the property's cases run in child processes and nothing of it is run again, worker.ts Again).
 */
const FirstNoted = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("noted"), again: Work }),
	Schema.Struct({ kind: Schema.Literal("unnoted") })
])

export type FirstNoted = typeof FirstNoted.Type

/**
 * How a worker answered a unit: unsampled, a series of its run's sample come after the sample's cut, answered with no
 * case of it started, its property not readied for it and nothing measured (protocol.ts unsampled); or ran, with what
 * it gave back, whether it was its property's first evaluation there (FirstNoted), its children's CPU while it ran,
 * its session backends' since the worker's last count, the reads it made (runner/observe.ts Drained), and whether the
 * worker still holds a case of it that it stopped as hung, whose cleanup has not ended (`draining`, runner/case.ts
 * Stopped): the answer never waits for that cleanup, so a case's verdict reaches its search whatever its cleanup comes
 * to, and the worker starts nothing until the cleanup has ended, which it then tells its parent (FromWorker `drained`).
 */
const UnitAnswer = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("unsampled") }),
	Schema.Struct({
		kind: Schema.Literal("ran"),
		done: Done,
		first: FirstNoted,
		children: ChildrenCpu,
		backends: Schema.Finite,
		drained: DrainedWire,
		draining: Schema.Boolean
	})
])

export type UnitAnswer = typeof UnitAnswer.Type

/**
 * A message from a worker to the parent: it is ready, and how many milliseconds it took to start, and of CPU; it is readying
 * a unit's property, the first unit of it the worker took (importing its module, then opening its needs); it imported
 * the module and opens the needs not yet open on it, at once, within `budget`, their budgets summed (ms of CPU); it
 * readied it, in how many milliseconds, of which how many importing its module (none when it had before),
 * what scheduling measures readying by, and how many of CPU, of which how many of its own importing the module
 * (`importedCpu`, printed), and how many modules that import loads (`importedModules`, what a run's import budget
 * bounds), its children's beside and its session backends' since its
 * last count (runner/work.ts sessionsSpent); it started a unit's cases; it answered one, with the worker's CPU so far
 * and how (UnitAnswer); it gave back
 * these units, of those the parent revoked, none of which it had started; a case (a unit's `at`-th order) was used
 * after it ended, printed as it ran; it failed, and why (before it was ready, it cannot start; after, it ends, and the
 * unit it ran is lost with this as the last it wrote); it asks for a module's closure hash, which the parent
 * computes once for the whole pool; or it began waiting on work other processes do (`waiting`: its first declared
 * wait on work opened, runner/work.ts Waits) or stopped (`waited`: its last one closed), whose wall time the parent's
 * watch of it counts as no stall; an act past every key was made (`observed`: its owner's first, or the first made for
 * a property in a window of its own, `made`, runner/observe.ts guardInstalled); it retired a property it ran a
 * case of (Rerun), once nothing of it runs there any more; or the stopped cases it held as it answered a unit
 * (UnitAnswer `draining`) have ended (`drained`), with the worker's CPU so far and the reads it made since that answer.
 *
 * Every message that tells the parent a part of the worker's CPU (its start's, a readying's, a unit's cases', a run
 * again's) tells the worker's CPU so far beside it (`cpu` of `ready`, `done` and `drained`; `total` of `readied` and
 * `retired`, whose `cpu` is the part), so the whole the parent holds of a worker is never less than the parts it
 * holds of it, whichever message was the worker's last (runner/usage.ts workersOther).
 */
export const FromWorker = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("ready"), cpu: Schema.Finite, millis: Schema.Finite }),
	Schema.Struct({ kind: Schema.Literal("readying"), unit: Schema.Finite }),
	Schema.Struct({ kind: Schema.Literal("opening"), unit: Schema.Finite, budget: Schema.Finite }),
	Schema.Struct({
		kind: Schema.Literal("readied"),
		unit: Schema.Finite,
		millis: Schema.Finite,
		imported: Schema.Finite,
		importedCpu: Schema.Finite,
		importedModules: Schema.Finite,
		cpu: Schema.Finite,
		total: Schema.Finite,
		children: ChildrenCpu,
		backends: Schema.Finite,
		drained: DrainedWire
	}),
	Schema.Struct({ kind: Schema.Literal("started"), unit: Schema.Finite }),
	Schema.Struct({
		kind: Schema.Literal("done"),
		unit: Schema.Finite,
		cpu: Schema.Finite,
		answer: UnitAnswer
	}),
	Schema.Struct({ kind: Schema.Literal("revoked"), units: Schema.Array(Schema.Finite) }),
	Schema.Struct({
		kind: Schema.Literal("misused"),
		unit: Schema.Finite,
		at: Schema.Finite,
		printed: Printed
	}),
	Schema.Struct({ kind: Schema.Literal("failed"), message: Schema.String }),
	Schema.Struct({ kind: Schema.Literal("closure"), module: Schema.String }),
	Schema.Struct({
		kind: Schema.Literal("observed"),
		owner: OwnerWire,
		made: Schema.NullOr(Schema.String),
		observation: ObservationWire
	}),
	Schema.Struct({ kind: Schema.Literal("waiting") }),
	Schema.Struct({ kind: Schema.Literal("waited") }),
	Schema.Struct({
		kind: Schema.Literal("observing"),
		cpu: Schema.Struct({ work: Schema.Finite, ran: Schema.Finite })
	}),
	Schema.Struct({
		kind: Schema.Literal("retired"),
		property: Schema.String,
		rerun: Rerun,
		total: Schema.Finite
	}),
	Schema.Struct({ kind: Schema.Literal("drained"), cpu: Schema.Finite, drained: DrainedWire })
])

export type FromWorker = typeof FromWorker.Type

/** Whether a result ends its window: a case that did not pass. */
export const stops = (result: CaseResult): boolean => result.outcome.kind !== "passed"
