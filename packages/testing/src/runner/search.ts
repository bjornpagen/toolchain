import { Array as Arr, Effect, Fiber, Option, Result, String as Str } from "effect"
import {
	casesToTarget,
	residualOf,
	rotatingRounds,
	type SteeringPhase,
	type Tally,
	tallyOf,
	turnsOf
} from "#features.ts"
import { mutate } from "#mutate.ts"
import {
	between,
	caseSeed,
	countedWords,
	floorSeed,
	rotatingSeed,
	type Stream,
	steeredSeed
} from "#random.ts"
import {
	type Drawn,
	type ReplayCase,
	replayOf,
	replayTokenOf,
	type TapeCase,
	type TokenChooser
} from "#replay.ts"
import {
	type CaseOrder,
	type CaseOutcome,
	type CasePhase,
	type CaseResult,
	type Measures,
	type Reach,
	type Sense,
	stops,
	type Trace,
	type ChooserSpec,
	type Finding,
	type Witness,
	type SearchRun,
	type Noted,
	type SeriesOrder,
	type SeriesRan,
	type Shrinking,
	type Verdict
} from "#runner/protocol.ts"
import { runOfLabel } from "#runner/stack.ts"
import { seedsOf } from "#seeds.ts"
import {
	boundedShrink,
	completeShrink,
	type Judged,
	type Ordered,
	type ShrinkBudget,
	shrinkInOrder
} from "#shrink.ts"
import type { Tape } from "#tape.ts"

/**
 * The parent's side of every search: the state machines that choose each case (kept tokens first, the floor stream,
 * the steered phase, the rotating stream, an exhaustion's enumeration), judge each window's results in case order,
 * keep the coverage verdict on the witnesses alone, and shrink a failure. Cases evaluate wherever the run's Evaluator
 * sends them; every case is fixed by its index in its stream and the window it is drawn under, never by when or where
 * it ran, so a search finds the same at any width.
 */

/** A kept regression as a search reads it: its replay token, and why it is kept. */
export type KeptToken = Readonly<{ token: string; reason: string }>

/**
 * What every kind of search reads of its property: its required situations (by key, in declared order), its kept
 * tokens, and what its steered phase perceives (its guide).
 */
export type Searched = Readonly<{
	situations: ReadonlyArray<string>
	kept: ReadonlyArray<KeptToken>
	guide: Sense
}>

/** One steered case in this many is a fresh draw rather than a mutant of a seed. */
const FRESH_EVERY = 4

const hex = (seed: number) => `0x${Str.padStart(8, "0")((seed >>> 0).toString(16))}`

/** A case's replay token: its property's identity, the steering it was drawn under, and its tape's values. */
const tokenOf = (id: string, drawn: Drawn, tape: Tape): string =>
	replayTokenOf(id, {
		kind: "tape",
		drawn,
		values: Arr.fromIterable(tape.values.subarray(0, tape.length))
	})

/**
 * The replay token of a case its process gave no tape back for, by the chooser its order drew it with (namedOf): a
 * chooser of fixed values (a replay's, a shrink candidate's) by those values, as a tape; any other by itself (replay.ts
 * TokenChooser).
 */
const chooserTokenOf = (id: string, drawn: Drawn, chooser: ChooserSpec): string => {
	const named = namedOf(chooser)
	return replayTokenOf(
		id,
		named.kind === "values"
			? { kind: "tape", drawn, values: Arr.fromIterable(named.values) }
			: { kind: "chooser", drawn, chooser: named.chooser }
	)
}

/**
 * What a chooser draws, as a token can name it: fixed values, or a chooser of none fixed throughout. A prefix whose rest
 * is fixed values draws those values past the prefix at their own places (source.ts prefixChooser), so it draws what
 * the values its prefix and its rest give each place draw.
 */
const namedOf = (
	chooser: ChooserSpec
):
	| Readonly<{ kind: "values"; values: ReadonlyArray<number> }>
	| Readonly<{ kind: "chooser"; chooser: TokenChooser }> => {
	switch (chooser.kind) {
		case "forced":
		case "translated":
			return { kind: "values", values: Arr.fromIterable(chooser.values) }
		case "random":
			return {
				kind: "chooser",
				chooser: { kind: "random", seed: chooser.seed, skip: chooser.skip }
			}
		case "simplest":
			return { kind: "chooser", chooser: { kind: "simplest" } }
		case "prefix": {
			const rest = namedOf(chooser.rest)
			const prefix = Arr.fromIterable(chooser.values)
			switch (rest.kind) {
				case "values":
					return {
						kind: "values",
						values: Array.from({ length: Math.max(prefix.length, rest.values.length) }, (_, at) =>
							at < prefix.length ? (prefix[at] ?? 0) : (rest.values[at] ?? 0)
						)
					}
				case "chooser":
					return {
						kind: "chooser",
						chooser: { kind: "prefix", values: prefix, rest: rest.chooser }
					}
			}
		}
	}
}

/** The chooser a token's chooser names, as an order carries it (tokenChooserOf's inverse). */
const chooserSpecOf = (chooser: TokenChooser): ChooserSpec => {
	switch (chooser.kind) {
		case "random":
			return { kind: "random", seed: chooser.seed, skip: chooser.skip }
		case "simplest":
			return { kind: "simplest" }
		case "prefix":
			return {
				kind: "prefix",
				values: Float64Array.from(chooser.values),
				rest: chooserSpecOf(chooser.rest)
			}
	}
}

/** One case of a search, as it is drawn: its chooser and its steering. */
type Draw = Readonly<{ chooser: ChooserSpec; drawn: Drawn }>

/** How a window's cases are ordered: whether their tapes come back, what they perceive, and how many to a batch. */
type Ordering = Readonly<{ keep: "nothing" | "tape"; sense: Sense; group: number }>

/** Cases ordered one to a batch, perceiving their notes alone, keeping `keep`. */
const plainly = (keep: "nothing" | "tape"): Ordering => ({ keep, sense: notesOnly, group: 1 })

/** The sense that perceives notes alone. */
const notesOnly: Sense = { kind: "notes" }

/** The order of one drawn case of a search's property. */
const orderOf = (run: SearchRun, draw: Draw, ordering: Ordering): CaseOrder => ({
	property: run.id,
	chooser: draw.chooser,
	drawn: draw.drawn,
	keep: ordering.keep,
	sense: ordering.sense,
	deadline: run.limits.deadline,
	print: "failing"
})

/**
 * A window's results, in case order, its orders evaluated `ordering.group` to a batch (a batched property's size, one
 * otherwise): one result per order up to the first that did not pass, which ends it. `ahead` is how many dependent
 * rounds the search's plan holds after it (protocol.ts Evaluator).
 */
const windowOf = (
	run: SearchRun,
	draws: ReadonlyArray<Draw>,
	ordering: Ordering,
	ahead: number
): Effect.Effect<ReadonlyArray<CaseResult>> =>
	Effect.map(
		run.evaluator.evaluate(
			Arr.chunksOf(
				Arr.map(draws, (draw) => orderOf(run, draw, ordering)),
				ordering.group
			),
			stops,
			ahead
		),
		Arr.flatten
	)

/**
 * A search's numbering of the ranges its cases' traces name, in the order it first meets them, so a trace from any
 * process becomes the dense trace its seeds are kept by (seeds.ts).
 */
const tracerOf = (): ((trace: Trace) => Uint8Array) => {
	const numbers = new Map<string, number>()
	return (trace) => {
		for (const [range] of trace) {
			if (!numbers.has(range)) {
				numbers.set(range, numbers.size)
			}
		}
		const dense = new Uint8Array(numbers.size)
		for (const [range, traced] of trace) {
			const at = numbers.get(range) ?? 0
			dense[at] = Math.max(dense[at] ?? 0, traced)
		}
		return dense
	}
}

/** A search's measures being summed: `add` takes a passing case's, `sums` gives them by first use. */
const measuring = () => {
	const sums = new Map<string, number>()
	const addAll = (measured: ReadonlyArray<readonly [string, number]>) => {
		for (const [name, amount] of measured) {
			sums.set(name, (sums.get(name) ?? 0) + amount)
		}
	}
	return {
		add: (result: CaseResult) => addAll(result.measures),
		addAll,
		sums: (): Measures => Arr.fromIterable(sums.entries())
	}
}

/** A case that could not have a need's resource: the need, and why. */
type Unopened = Extract<CaseOutcome, Readonly<{ kind: "unopened" }>>

/**
 * A shrink candidate's verdict: a smaller case of the failure only when its check failed; never judged when a need of
 * its property failed it (unopened), which ends the shrink, since every later candidate would take that need again.
 */
const judgedOf = (result: CaseResult): Judged<CaseResult, Unopened> => {
	const outcome = result.outcome
	switch (outcome.kind) {
		case "failed":
			return { kind: "fails", tape: outcome.tape, failure: result }
		case "unopened":
			return { kind: "unjudged", why: outcome }
		case "passed":
		case "misused":
		case "hung":
		case "lost":
			return { kind: "holds" }
	}
}

/** How far a shrink in candidate order went, as a finding states it. */
const shrinkingOf = (shrunk: Ordered<CaseResult, Unopened>): Shrinking => {
	switch (shrunk.ended) {
		case "minimal":
			return { kind: "minimal", candidates: shrunk.candidates }
		case "budget":
			return { kind: "budget", candidates: shrunk.candidates }
		case "unjudged":
			return {
				kind: "unopened",
				candidates: shrunk.candidates,
				need: shrunk.why.need,
				message: shrunk.why.message
			}
	}
}

/** Shrink candidates' verdicts, judged together: each its values forced, under the steering its failure was drawn
 * under, alone in its evaluation; `ahead`, the rounds the shrink's budget leaves after them (shrink.ts shrinkInOrder). */
const candidatesOf =
	(run: SearchRun, drawn: Drawn) =>
	(
		candidates: Arr.NonEmptyReadonlyArray<Float64Array>,
		ahead: number
	): Effect.Effect<ReadonlyArray<Judged<CaseResult, Unopened>>> =>
		Effect.map(
			windowOf(
				run,
				Arr.map(candidates, (values): Draw => ({ chooser: { kind: "forced", values }, drawn })),
				plainly("nothing"),
				ahead
			),
			Arr.map(judgedOf)
		)

/**
 * How a failing case is reported: shrunk within a budget, or as it ran. A kill's verdict reads witnesses alone and only
 * whether they went red, so a search of reach `witnesses` never shrinks (shrinkOf).
 */
type Shrink = Readonly<{ kind: "unshrunk" }> | Readonly<{ kind: "shrunk"; budget: ShrinkBudget }>

/** How a search of `run` reports a failing case: unshrunk under reach `witnesses`, shrunk within `budget` otherwise. */
const shrinkOf = (run: SearchRun, budget: ShrinkBudget): Shrink => {
	switch (run.reach) {
		case "witnesses":
			return { kind: "unshrunk" }
		case "full":
		case "rotating":
			return { kind: "shrunk", budget }
	}
}

/**
 * How a case of a search was sent, which names it where its process gives no tape back: drawn by its order's chooser,
 * alone in its unit or among others of a batch evaluated together (`alone`); among a series' cases, which its process
 * drew itself; or no case, a count of a space.
 */
type Sent =
	| Readonly<{ kind: "drawn"; chooser: ChooserSpec; alone: boolean }>
	| Readonly<{ kind: "series"; series: SeriesOrder }>
	| Readonly<{ kind: "count" }>

/** Where a case of a search came from, as a finding names it, how it was sent, and how a failure there is reported. */
type Origin = Readonly<{
	phase: CasePhase
	where: string
	drawn: Drawn
	sent: Sent
	shrink: Shrink
}>

/**
 * A case that did not pass, as its search reports it: a failure shrunk under the steering it was drawn under, each
 * failing case its shrink holds as the best so far written out by its token as it holds it (SearchRun bestSoFar), and
 * reported with its phase and token; a hang as drawn, with its token; a misuse and a lost case as drawn, named as
 * witnessed (witnessOf).
 */
const findingOf = (
	run: SearchRun,
	result: CaseResult,
	origin: Origin
): Effect.Effect<Option.Option<Finding>> => {
	const { phase, where, drawn } = origin
	const outcome = result.outcome
	switch (outcome.kind) {
		case "passed":
			return Effect.succeedNone
		case "misused":
			return Effect.map(witnessOf(run, origin, "misused"), (witnessed): Option.Option<Finding> =>
				Option.some(
					witnessed.kind === "found"
						? witnessed.finding
						: {
								kind: "misused",
								phase,
								where,
								printed: outcome.printed,
								witness: witnessed.witness
							}
				)
			)
		case "lost":
			return Effect.map(witnessOf(run, origin, "lost"), (witnessed): Option.Option<Finding> =>
				Option.some(
					witnessed.kind === "found"
						? witnessed.finding
						: {
								kind: "lost",
								phase,
								where,
								by: outcome.by,
								report: outcome.report,
								witness: witnessed.witness
							}
				)
			)
		case "unopened":
			return Effect.succeedSome({ kind: "unopened", need: outcome.need, message: outcome.message })
		case "hung":
			return Effect.succeedSome({
				kind: "hung",
				phase,
				where,
				leg: outcome.leg,
				printed: outcome.printed,
				token: tokenOf(run.id, drawn, outcome.tape)
			})
		case "failed": {
			const shrink = origin.shrink
			if (shrink.kind === "unshrunk") {
				return Effect.succeedSome({
					kind: "falsified",
					phase,
					where,
					printed: outcome.printed,
					failure: outcome.failure,
					shrinking: { kind: "unshrunk" },
					token: tokenOf(run.id, drawn, outcome.tape)
				})
			}
			return Effect.map(
				shrinkInOrder(
					{ tape: outcome.tape, failure: result },
					candidatesOf(run, drawn),
					run.evaluator.width,
					shrink.budget,
					(best) => run.bestSoFar(tokenOf(run.id, drawn, best.tape))
				),
				(shrunk): Option.Option<Finding> => {
					const best = shrunk.best.failure.outcome
					return Option.some({
						kind: "falsified",
						phase,
						where,
						printed: best.kind === "failed" ? best.printed : outcome.printed,
						failure: best.kind === "failed" ? best.failure : outcome.failure,
						shrinking: shrinkingOf(shrunk),
						token: tokenOf(run.id, drawn, shrunk.best.tape)
					})
				}
			)
		}
	}
}

/**
 * How a case that gave back no tape is named (protocol.ts Witness): a case drawn alone in its unit, by its order's
 * chooser (chooserTokenOf); a case of a batch evaluated together or of a series, by isolating it (isolated); a count,
 * which runs no case, unnamed. Isolating it may meet another of its cases that fails first, which is the finding.
 */
const witnessOf = (
	run: SearchRun,
	origin: Origin,
	ended: "misused" | "lost"
): Effect.Effect<Witnessed> => {
	const sent = origin.sent
	switch (sent.kind) {
		case "drawn":
			return sent.alone || ended === "misused"
				? Effect.succeed({
						kind: "witness",
						witness: { kind: "token", token: chooserTokenOf(run.id, origin.drawn, sent.chooser) }
					})
				: isolated(
						run,
						origin,
						[{ kind: "drawn", chooser: sent.chooser, drawn: origin.drawn }],
						ended,
						"a batch of cases evaluated together"
					)
		case "series":
			return Effect.flatMap(run.evaluator.list(sent.series, ISOLATION_AFTER_LIST), (listed) =>
				listed.kind === "listed"
					? isolated(
							run,
							origin,
							Arr.map(listed.cases, (order) => ({ kind: "listed", order }) as const),
							ended,
							`a series of ${listed.cases.length} ${sent.series.from.kind === "sketches" ? "sketches" : "cases"} its process drew itself`
						)
					: Effect.succeed<Witnessed>({
							kind: "witness",
							witness: {
								kind: "unnamed",
								why: `its series, listed to run its cases one at a time, ended ${listed.result.outcome.kind} before it listed them`
							}
						})
			)
		case "count":
			return Effect.succeed({
				kind: "witness",
				witness: { kind: "unnamed", why: "a count of its space runs no case" }
			})
	}
}

/** The rounds a series' list has after it at least: its cases' isolation, one of them alone (isolated). */
const ISOLATION_AFTER_LIST = 1

/** A case's naming (witnessOf): its witness, or the finding of another of its cases that its isolation met first. */
type Witnessed =
	| Readonly<{ kind: "witness"; witness: Witness }>
	| Readonly<{ kind: "found"; finding: Finding }>

/** A case its isolation runs alone: one drawn by a known chooser, or one of a series' as its process listed it. */
type Isolating =
	| Readonly<{ kind: "drawn"; chooser: ChooserSpec; drawn: Drawn }>
	| Readonly<{ kind: "listed"; order: CaseOrder }>

/**
 * The case among `cases` that ends `ended` again when each runs alone in a unit of its own, in order: named by its
 * chooser. A case that fails otherwise is the finding (findingOf, as run alone); cases that all
 * pass, or end some other way that names nothing, leave the case unnamed, why said: the one way a case of a search goes
 * without a token.
 */
const isolated = (
	run: SearchRun,
	origin: Origin,
	cases: ReadonlyArray<Isolating>,
	ended: "misused" | "lost",
	among: string
): Effect.Effect<Witnessed> =>
	Effect.gen(function* () {
		for (const [at, one] of cases.entries()) {
			const order = isolatedOrder(run, one)
			const result = yield* Effect.map(
				run.evaluator.evaluate([[order]], stops, cases.length - 1 - at),
				(batches) => Arr.head(Arr.flatten(batches))
			)
			if (Option.isNone(result)) {
				continue
			}
			const outcome = result.value.outcome
			if (outcome.kind === ended) {
				return {
					kind: "witness",
					witness: { kind: "token", token: chooserTokenOf(run.id, order.drawn, order.chooser) }
				}
			}
			if (outcome.kind === "failed" || outcome.kind === "hung") {
				const found = yield* findingOf(run, result.value, {
					...origin,
					drawn: order.drawn,
					sent: { kind: "drawn", chooser: order.chooser, alone: true }
				})
				if (Option.isSome(found)) {
					return { kind: "found", finding: found.value }
				}
			}
		}
		return {
			kind: "witness",
			witness: {
				kind: "unnamed",
				why: `it ended ${ended} among ${among}, and run again one case at a time, ${cases.length} cases, none ended so`
			}
		}
	})

/** An isolated case's order: alone, its tape kept, printed only should it fail. */
const isolatedOrder = (run: SearchRun, one: Isolating): CaseOrder => {
	switch (one.kind) {
		case "drawn":
			return {
				property: run.id,
				chooser: one.chooser,
				drawn: one.drawn,
				keep: "tape",
				sense: notesOnly,
				deadline: run.limits.deadline,
				print: "failing"
			}
		case "listed":
			return { ...one.order, keep: "tape" }
	}
}

/** Whether a case replayed from given values ran exactly them: none ran out or no longer fit, none was left over. */
const ranExactly = (result: CaseResult, given: number): boolean => {
	switch (result.drew.kind) {
		case "complete":
			return result.drew.decisions >= given
		case "overrun":
			return false
	}
}

/** How a stale case's values differ from what its property now draws. */
const drewInstead = (result: CaseResult, given: number): string => {
	switch (result.drew.kind) {
		case "complete":
			return `it gives ${given} decisions, and its property now draws ${result.drew.decisions}`
		case "overrun":
			return `it gives ${given} decisions, and its property now draws others than those`
	}
}

/** The first requirement a token's steering names that a property of `declared` requirements does not have. */
const undeclaredIn = (drawn: Drawn, declared: number): Option.Option<number> => {
	switch (drawn.kind) {
		case "unsteered":
			return Option.none()
		case "steered":
			return Arr.findFirst(drawn.pending, (place) => place >= declared)
	}
}

/** The case a token names, when it names this property and only requirements it declares; why not, otherwise. */
const tokenCaseOf = (
	run: SearchRun,
	searched: Searched,
	token: string
): Effect.Effect<ReplayCase, string> =>
	Effect.flatMap(
		Effect.mapError(replayOf(token), (unreadable) => unreadable.message),
		(replay) => {
			if (runOfLabel(replay.suite).id !== runOfLabel(run.id).id) {
				return Effect.fail(`the token names ${replay.suite}, not ${run.id}`)
			}
			return Option.match(undeclaredIn(replay.replayed.drawn, searched.situations.length), {
				onNone: () => Effect.succeed(replay.replayed),
				onSome: (place) =>
					Effect.fail(
						`the token steers by requirement ${place}, and the property declares ${searched.situations.length}`
					)
			})
		}
	)

/** A case a token names, as an order printed whether it passes or not. */
const tokenOrderOf = (run: SearchRun, replayed: ReplayCase): CaseOrder => ({
	property: run.id,
	chooser: tokenChooserSpecOf(replayed),
	drawn: replayed.drawn,
	keep: "nothing",
	sense: notesOnly,
	deadline: run.limits.deadline,
	print: "always"
})

/** The chooser a token's case is drawn by: its tape's values forced, or its chooser. */
const tokenChooserSpecOf = (replayed: ReplayCase): ChooserSpec => {
	switch (replayed.kind) {
		case "tape":
			return { kind: "forced", values: Float64Array.from(replayed.values) }
		case "chooser":
			return chooserSpecOf(replayed.chooser)
	}
}

/**
 * Whether a token's case ran as its token says: a tape's case ran exactly its values; a chooser's case ran whatever its
 * chooser drew, which is its case.
 */
const ranAsToken = (result: CaseResult, replayed: ReplayCase): boolean => {
	switch (replayed.kind) {
		case "tape":
			return ranExactly(result, replayed.values.length)
		case "chooser":
			return true
	}
}

/** How a token's case ran: it passed as its token says, or a finding. */
type TokenRan =
	| Readonly<{ kind: "passed"; result: CaseResult }>
	| Readonly<{ kind: "found"; finding: Finding }>

/** A token that names no case of this property, or a requirement it no longer declares: stale. */
const staleFinding = (phase: CasePhase, where: string, why: string, token: string): Finding => ({
	kind: "stale",
	phase,
	where,
	why,
	token
})

/**
 * How the case a token names ran, judged as its token says: a pass that ran exactly its values passes; a pass that did
 * not is stale; anything else is reported as it ran, unshrunk, with its token again.
 */
const judgedToken = (
	run: SearchRun,
	replayed: ReplayCase,
	result: CaseResult,
	phase: CasePhase,
	where: string,
	alone: boolean
): Effect.Effect<TokenRan> => {
	const outcome = result.outcome
	switch (outcome.kind) {
		case "passed":
			return Effect.succeed<TokenRan>(
				ranAsToken(result, replayed)
					? { kind: "passed", result }
					: {
							kind: "found",
							finding: staleFinding(
								phase,
								where,
								`${where} passed, but not as its token says: ${drewInstead(result, replayed.kind === "tape" ? replayed.values.length : 0)}; replay it from a fresh failure`,
								replayTokenOf(run.id, replayed)
							)
						}
			)
		case "failed":
			return Effect.succeed<TokenRan>({
				kind: "found",
				finding: {
					kind: "falsified",
					phase,
					where,
					printed: outcome.printed,
					failure: outcome.failure,
					shrinking: { kind: "unshrunk" },
					token: tokenOf(run.id, replayed.drawn, outcome.tape)
				}
			})
		case "misused":
		case "hung":
		case "lost":
		case "unopened":
			return Effect.map(
				findingOf(run, result, {
					phase,
					where,
					drawn: replayed.drawn,
					sent: { kind: "drawn", chooser: tokenChooserSpecOf(replayed), alone },
					shrink: { kind: "unshrunk" }
				}),
				(found): TokenRan =>
					Option.match(found, {
						onNone: () => ({ kind: "passed", result }),
						onSome: (finding) => ({ kind: "found", finding })
					})
			)
	}
}

/**
 * Runs the case a token names, in place of every stream: a token that names another property or a requirement the
 * property no longer declares is stale; the case it names is judged as its token says (judgedToken).
 */
const tokenRun = (
	run: SearchRun,
	searched: Searched,
	token: string,
	phase: CasePhase,
	where: string
): Effect.Effect<TokenRan> =>
	Effect.matchEffect(tokenCaseOf(run, searched, token), {
		onFailure: (why) =>
			Effect.succeed<TokenRan>({ kind: "found", finding: staleFinding(phase, where, why, token) }),
		onSuccess: (replayed) =>
			Effect.flatMap(run.evaluator.evaluate([[tokenOrderOf(run, replayed)]], stops, 0), (batches) =>
				Option.match(Arr.head(Arr.flatten(batches)), {
					onNone: () => Effect.die(`${run.id}: ${where} came back with no result`),
					onSome: (result) => judgedToken(run, replayed, result, phase, where, true)
				})
			)
	})

/** A search's verdict on a finding. */
const failed = (finding: Finding): Verdict => ({ kind: "failed", finding })

/**
 * The kept tokens' cases, in the order kept, before any stream, all sent at once, `group` to a batch (a batched
 * property's evaluation, one otherwise), as a window's cases are: the first that does not pass as kept is the finding.
 * A batch whose case fails ends the evaluation, and every case before it in kept order was judged, so the cases after
 * it, unrun, are never read. `ahead` is how many dependent rounds the search's plan holds after them.
 */
const keptFinding = (
	run: SearchRun,
	searched: Searched,
	group: number,
	ahead: number
): Effect.Effect<Option.Option<Finding>> =>
	Effect.gen(function* () {
		const read = yield* Effect.forEach(searched.kept, (kept) =>
			Effect.map(Effect.result(tokenCaseOf(run, searched, kept.token)), (decoded) => ({
				where: `the kept case "${kept.reason}"`,
				token: kept.token,
				decoded
			}))
		)
		const runnable = Arr.flatMap(read, ({ decoded }) =>
			Result.isSuccess(decoded) ? [decoded.success] : []
		)
		const batches = Arr.chunksOf(
			Arr.map(runnable, (replayed) => tokenOrderOf(run, replayed)),
			group
		)
		const evaluated = Arr.isReadonlyArrayNonEmpty(batches)
			? yield* run.evaluator.evaluate(batches, stops, ahead)
			: []
		const results = Arr.flatten(evaluated)
		let ran = 0
		for (const { where, token, decoded } of read) {
			if (Result.isFailure(decoded)) {
				return Option.some(staleFinding("kept", where, decoded.failure, token))
			}
			const result = Arr.get(results, ran)
			ran += 1
			if (Option.isNone(result)) {
				return yield* Effect.die(`${run.id}: ${where} came back with no result`)
			}
			const judged = yield* judgedToken(
				run,
				decoded.success,
				result.value,
				"kept",
				where,
				group === 1
			)
			if (judged.kind === "found") {
				return Option.some(judged.finding)
			}
		}
		return Option.none()
	})

/**
 * Replays the one case a token names, printed as it ran: `replayed` with its printed form when it passes as its token
 * says, its finding otherwise.
 */
export const replay =
	(searched: Searched) =>
	(run: SearchRun, token: string): Effect.Effect<Verdict> =>
		Effect.map(tokenRun(run, searched, token, "replayed", "the replayed case"), (ran): Verdict => {
			switch (ran.kind) {
				case "found":
					return failed(ran.finding)
				case "passed":
					return {
						kind: "replayed",
						printed:
							ran.result.outcome.kind === "passed" && ran.result.outcome.shown.kind === "shown"
								? ran.result.outcome.shown.printed
								: { kind: "undrawn", why: "the case passed unprinted" }
					}
			}
		})

/**
 * What a kept token's migration came to (translate): the case it names with its values as a case records them now, or
 * why it is left as it is.
 */
export type Translation =
	| Readonly<{ kind: "translated"; replayed: TapeCase }>
	| Readonly<{ kind: "untranslated"; why: string }>

/** Why a token's case, run on its values read as they were meant, gave no migration of them. */
const untranslatedBy = (result: CaseResult, given: number): string => {
	const outcome = result.outcome
	switch (outcome.kind) {
		case "passed":
			return outcome.kept.kind === "tape"
				? drewInstead(result, given)
				: "its case passed and kept no tape"
		case "failed":
		case "misused":
		case "hung":
		case "lost":
		case "unopened":
			return `its case, on its values read as they were meant, ended ${outcome.kind}`
	}
}

/**
 * Migrates a kept token written before a weighted decision recorded its option (toolchain 71eb30f), as `toolchain-test
 * kept migrate` asks: the case it names runs on its values read as they were meant (source.ts translatedChooser) and
 * keeps its tape, whose values are the token's as they are written now, when it passes having run exactly its values;
 * else why not (a token of another property, a requirement no longer declared, a case that fails or runs other than
 * exactly its values, as one of a weighted decision of one option does, whose old unit no decision reads now).
 */
export const translate =
	(searched: Searched) =>
	(run: SearchRun, token: string): Effect.Effect<Translation> =>
		Effect.matchEffect(tokenCaseOf(run, searched, token), {
			onFailure: (why) => Effect.succeed<Translation>({ kind: "untranslated", why }),
			onSuccess: (named) =>
				named.kind === "chooser"
					? Effect.succeed<Translation>({
							kind: "untranslated",
							why: "it names its case by a chooser, which records no values to read as they were meant"
						})
					: translated(run, named)
		})

/** A tape token's case run on its values read as they were meant, and what its migration came to (translate). */
const translated = (run: SearchRun, replayed: TapeCase): Effect.Effect<Translation> =>
	Effect.map(
		run.evaluator.evaluate(
			[
				[
					{
						...tokenOrderOf(run, replayed),
						chooser: { kind: "translated", values: Float64Array.from(replayed.values) },
						keep: "tape"
					}
				]
			],
			stops,
			0
		),
		(batches): Translation =>
			Option.match(Arr.head(Arr.flatten(batches)), {
				onNone: () => ({ kind: "untranslated", why: "its case came back with no result" }),
				onSome: (result) =>
					result.outcome.kind === "passed" &&
					result.outcome.kept.kind === "tape" &&
					ranExactly(result, replayed.values.length)
						? {
								kind: "translated",
								replayed: {
									kind: "tape",
									drawn: replayed.drawn,
									values: Arr.take(
										Arr.fromIterable(result.outcome.kept.tape.values),
										result.outcome.kept.tape.length
									)
								}
							}
						: {
								kind: "untranslated",
								why: untranslatedBy(result, replayed.values.length)
							}
			})
	)

/** The places, in declared order, of the required situations no case of these tallies reached. */
const pendingOf = (
	situations: ReadonlyArray<string>,
	tallies: ReadonlyArray<Tally<SteeringPhase>>
): ReadonlyArray<number> =>
	Arr.flatMap(situations, (key, place) =>
		Arr.some(tallies, (tally) => tally.counts.has(key)) ? [] : [place]
	)

/** The keys of the required situations no witness tally reached, in declared order. */
const unreachedOf = (
	situations: ReadonlyArray<string>,
	tallies: ReadonlyArray<Tally<SteeringPhase>>
): ReadonlyArray<string> =>
	Arr.filter(situations, (key) => !Arr.some(tallies, (tally) => tally.counts.has(key)))

/** A window's indices from `start`, `size` of them at most, below `end`. */
const indicesOf = (start: number, size: number, end: number): ReadonlyArray<number> =>
	Array.from({ length: Math.max(0, Math.min(size, end - start)) }, (_, offset) => start + offset)

/**
 * The dependent rounds an exploration's plan holds (protocol.ts Evaluator), as its search sends them: after its kept tokens;
 * after each window of a floor stream drawn in windows (a property that requires situations, each window drawn under
 * the snapshot the one before it left), by the window's place; after each window of its steered phase, by its place.
 * A property that requires situations runs its floor in windows, then its steered phase at its budget's windows at
 * most, then its rotating stream's opening round; one that requires none sends its floor and its rotating stream's
 * opening at once, one round. A rotating round past the opening runs only when a case reached something new, so no
 * plan counts it.
 */
type ExplorationPlan = Readonly<{
	afterKept: number
	afterFloorWindow: (place: number) => number
	afterSteeredWindow: (place: number) => number
}>

/** An exploration's plan (ExplorationPlan), from what its search runs: its phases, its floor, its steered budget, its window. */
const explorationPlan = (
	required: boolean,
	phases: Readonly<{ witnesses: boolean; rotating: boolean }>,
	floorCases: number,
	steeredCases: number,
	window: number
): ExplorationPlan => {
	const rotating = phases.rotating ? 1 : 0
	if (!required) {
		return {
			afterKept: floorCases > 0 || phases.rotating ? 1 : 0,
			afterFloorWindow: () => 0,
			afterSteeredWindow: () => 0
		}
	}
	const floorWindows = Math.ceil(floorCases / window)
	const steeredWindows = phases.witnesses ? Math.ceil(steeredCases / window) : 0
	return {
		afterKept: floorWindows + steeredWindows + rotating,
		afterFloorWindow: (place) => floorWindows - 1 - place + steeredWindows + rotating,
		afterSteeredWindow: (place) => steeredWindows - 1 - place + rotating
	}
}

/** The rounds an exhaustion's plan holds after its kept tokens: its count, then its space's series. */
const EXHAUSTION_AFTER_KEPT = 2

/** The rounds an exhaustion's plan holds after its count: its space's series, sent at once. */
const EXHAUSTION_AFTER_COUNT = 1

/** The phases of an exploration each reach runs: its witnesses (kept tokens, floor, steered phase), its rotating stream. */
const PHASES: Readonly<Record<Reach, Readonly<{ witnesses: boolean; rotating: boolean }>>> = {
	full: { witnesses: true, rotating: true },
	witnesses: { witnesses: true, rotating: false },
	rotating: { witnesses: false, rotating: true }
}

/** A random case of a stream: its case seed, nothing skipped. */
const randomOf = (stream: Stream, index: number): ChooserSpec => ({
	kind: "random",
	seed: caseSeed(stream, index),
	skip: 0
})

/** Where a stream sent as series is: its search phase, its steering, and how a case at a place in it is named. */
type StreamPlace = Readonly<{ phase: CasePhase; drawn: Drawn; where: (place: number) => string }>

/** A stream's series, each with the place of its first case in the stream. */
type StreamSeries = ReadonlyArray<readonly [first: number, series: SeriesOrder]>

/**
 * How many cases each series of a stream or space of `count` cases holds: `window` (a steering window, a batch's worth
 * at least), or an even share of the whole for each process the evaluator may run at once when that is more, so no
 * stream or space is cut into more series than its work can spread over. A series is the unit the evaluator's parent
 * answers one at a time, so every series past that many costs the parent an answer and spreads nothing (grizzle's unit
 * tier: 66,103 series of 16 cases each, 3.9 ms of parent time apiece, its parent busy throughout).
 */
const seriesSizeOf = (run: SearchRun, count: number, window: number): number =>
	Math.max(window, Math.ceil(count / run.evaluator.workers))

/**
 * A stream's `count` cases from its case `from` as series (their case seeds) of seriesSizeOf's size, each to be drawn,
 * run and summed up by the process it is sent to (runner/series.ts) under the stream's steering.
 */
const streamSeriesOf = (
	run: SearchRun,
	stream: Stream,
	count: number,
	window: number,
	group: number,
	drawn: Drawn,
	from: number
): StreamSeries => {
	const series: Array<readonly [number, SeriesOrder]> = []
	const size = seriesSizeOf(run, count, window)
	for (let start = from; start < from + count;) {
		const indices = indicesOf(start, size, from + count)
		series.push([
			start,
			{
				property: run.id,
				from: {
					kind: "stream",
					seeds: Float64Array.from(indices, (index) => caseSeed(stream, index)),
					drawn
				},
				group,
				deadline: run.limits.deadline
			}
		])
		start += indices.length
	}
	return series
}

/**
 * Sends every series of a stream at once, as one round with `ahead` dependent rounds after it in the search's plan; the
 * evaluator gives back their summaries in order through the first that stopped.
 */
const dispatched = (
	run: SearchRun,
	series: StreamSeries,
	ahead: number
): Effect.Effect<ReadonlyArray<SeriesRan>> =>
	run.evaluator.series(
		Arr.map(series, ([, order]) => order),
		ahead
	)

/**
 * A stream's summaries read in stream order into `noted` and `measures` through its first case that stopped: how many
 * passed, and the finding of the one that stopped, when it fails the search.
 */
const judgedStream = (
	run: SearchRun,
	series: StreamSeries,
	ran: ReadonlyArray<SeriesRan>,
	place: StreamPlace,
	noted: (cases: number, notes: ReadonlyArray<Noted>) => void,
	measures: Readonly<{ addAll: (measured: ReadonlyArray<readonly [string, number]>) => void }>
): Effect.Effect<Readonly<{ passed: number; found: Option.Option<Finding> }>> =>
	Effect.gen(function* () {
		let passed = 0
		for (const [at, summary] of ran.entries()) {
			noted(summary.passed, summary.notes)
			measures.addAll(summary.measures)
			passed += summary.passed
			if (summary.stopped.kind === "none") {
				continue
			}
			const firsts = Option.match(Arr.get(series, at), {
				onNone: () => 0,
				onSome: ([first]) => first
			})
			const found = yield* findingOf(run, summary.stopped.result, {
				phase: place.phase,
				where: place.where(firsts + summary.passed),
				drawn: place.drawn,
				sent: Option.match(Arr.get(series, at), {
					onNone: (): Sent => ({ kind: "count" }),
					onSome: ([, order]): Sent => ({ kind: "series", series: order })
				}),
				shrink: shrinkOf(run, completeShrink)
			})
			if (Option.isSome(found)) {
				return { passed, found }
			}
		}
		return { passed, found: Option.none() }
	})

/**
 * How an exploration's cases are drawn and checked: at least `window` of them drawn under one snapshot of what is
 * pending and run at once (the runner's steering window when it is more), a constant of the property, never of the
 * machine, so one seed draws the same cases at any width; and at most `group` of them to an evaluation, where they run
 * and never what they are, a batched property's batch (a type tier's program), one otherwise. A window of more cases
 * than a group is checked in several evaluations at once, and a stream is sent in series of a group's cases or the
 * runner's window, whichever is more.
 */
export type Batching = Readonly<{ window: number; group: number }>

/** An exploration of one case to an evaluation, its window the runner's. */
export const oneByOne: Batching = { window: 1, group: 1 }

/**
 * What ends a rotating stream before its bound meets the target: a failing case's finding, or its run's sample cut
 * (protocol.ts Evaluator `sampling`, a fuzz budget spent), the stream's cases those its last round ran.
 */
type RotatingEnd = Readonly<{ kind: "found"; finding: Finding }> | Readonly<{ kind: "cut" }>

/**
 * An exploration's search, its cases drawn and checked as `batching` says: kept tokens first, all sent at once; then the witnesses, the floor stream and, while
 * a required situation is unreached, the steered phase grown from it, both fixed by the property's identity; then,
 * for a full run, the rotating stream, fresh each run seed, in rounds until its bound meets the runner's target
 * (features.ts rotatingRounds), so its length is a function of its cases' labels alone, unless its run's sample is cut
 * (a fuzz budget spent, protocol.ts Evaluator `sampling`): the round that ran then is its last, its cases every one it
 * finished, a failure among them its verdict. A property that requires
 * situations runs its witnesses in windows of the runner's steering window, each drawn under the snapshot of what was
 * pending when its window began, since each window's aims read the tallies before it. Its rotating stream's opening
 * round, which no stream runs fewer cases than (casesToTarget(0, 0)), and both streams of a property that requires none
 * (whose floor is steered toward nothing), depend on no result: each is sent at once, every series of it
 * (a window's case seeds or more, seriesSizeOf, drawn, run and summed up by the process it is sent to,
 * runner/series.ts), the second as soon
 * as the property starts when no witness window precedes it, so a property's queued work is its whole sample and
 * spreads where that pays, with no round trip between its windows. Results are judged in case order, so width changes how fast a search runs and never what it finds. A failing case is shrunk by editing its tape,
 * property draws included, under the steering it was drawn under. The coverage verdict is judged on the witnesses
 * alone, before the rotating stream runs, so it is the same on every run seed. The residual comes from the rotating
 * stream's independent cases alone. A batched property's window holds its batches whole, each of at most `group`
 * cases, so a window of several runs them at once and a batch is never cut short by its window.
 */
export const exploreSearch =
	(searched: Searched, batching: Batching) =>
	(run: SearchRun): Effect.Effect<Verdict> =>
		Effect.gen(function* () {
			const { group } = batching
			const phases = PHASES[run.reach]
			const { situations } = searched
			const { limits } = run
			const floorCases = phases.witnesses ? limits.floor : 0
			const window = Math.max(limits.window, batching.window)
			const unit = Math.max(limits.window, group)
			const required = Arr.isReadonlyArrayNonEmpty(situations)
			const plan = explorationPlan(required, phases, floorCases, limits.steered, window)
			const kept = phases.witnesses
				? yield* keptFinding(run, searched, group, plan.afterKept)
				: Option.none()
			if (Option.isSome(kept)) {
				return failed(kept.value)
			}
			const keep = required ? "tape" : "nothing"
			const floor = floorSeed(run.id)
			const floorTally = tallyOf("floor")
			const steeredTally = tallyOf("steered")
			const independentTally = tallyOf("independent")
			const seeds = seedsOf()
			const traced = tracerOf()
			const measures = measuring()
			let cases = 0
			const rotating = rotatingSeed(run.seed, floor)
			const rotatingSeriesOf = (from: number, count: number) =>
				streamSeriesOf(run, rotating, count, unit, group, { kind: "unsteered" }, from)
			const openingSeries = phases.rotating ? rotatingSeriesOf(0, casesToTarget(0, 0)) : []
			const floorSeries = required
				? []
				: streamSeriesOf(run, floor, floorCases, unit, group, { kind: "steered", pending: [] }, 0)
			const floorSent = yield* Effect.forkChild(dispatched(run, floorSeries, 0))
			const openingSent = yield* Effect.forkChild(
				required ? Effect.succeedNone : Effect.asSome(dispatched(run, openingSeries, 0))
			)
			const witnessedAndSampled: Effect.Effect<Verdict> = Effect.gen(function* () {
				if (required) {
					const floorTurns = turnsOf()
					for (let start = 0; start < floorCases; start += window) {
						const indices = indicesOf(start, window, floorCases)
						const turnAt = floorTurns.window(
							pendingOf(situations, [floorTally.tally()]),
							indices.length
						)
						const draws = Arr.map(indices, (index, offset): Draw => ({
							chooser: randomOf(floor, index),
							drawn: { kind: "steered", pending: turnAt(offset) }
						}))
						const results = yield* windowOf(
							run,
							draws,
							{ keep, sense: notesOnly, group },
							plan.afterFloorWindow(start / window)
						)
						for (const [offset, result] of results.entries()) {
							const draw = Arr.getUnsafe(draws, offset)
							const found = yield* findingOf(run, result, {
								phase: "floor",
								where: `the floor stream (seed ${hex(floor)}), case ${start + offset}`,
								drawn: draw.drawn,
								sent: { kind: "drawn", chooser: draw.chooser, alone: group === 1 },
								shrink: shrinkOf(run, completeShrink)
							})
							if (Option.isSome(found)) {
								return failed(found.value)
							}
							cases += 1
							floorTally.add(new Set(result.notes))
							measures.add(result)
							if (result.outcome.kind === "passed" && result.outcome.kept.kind === "tape") {
								seeds.keep(result.outcome.kept.tape, new Set(result.notes), traced(result.trace))
							}
						}
					}
				} else {
					const floorSummaries = yield* Fiber.join(floorSent)
					const floorRan = yield* judgedStream(
						run,
						floorSeries,
						floorSummaries,
						{
							phase: "floor",
							drawn: { kind: "steered", pending: [] },
							where: (place) => `the floor stream (seed ${hex(floor)}), case ${place}`
						},
						floorTally.addCases,
						measures
					)
					cases += floorRan.passed
					if (Option.isSome(floorRan.found)) {
						return failed(floorRan.found.value)
					}
				}

				if (required && phases.witnesses) {
					const stream = steeredSeed(floor)
					const turns = turnsOf()
					for (
						let start = 0;
						start < limits.steered &&
						Arr.isReadonlyArrayNonEmpty(
							unreachedOf(situations, [floorTally.tally(), steeredTally.tally()])
						);
						start += window
					) {
						const indices = indicesOf(start, window, limits.steered)
						const tallies = [floorTally.tally(), steeredTally.tally()]
						const turnAt = turns.window(pendingOf(situations, tallies), indices.length)
						const pick = seeds.picker(tallies)
						const draws = Arr.map(indices, (index, offset): Draw => {
							const seed = caseSeed(stream, index)
							const counted = countedWords(seed)
							const picked =
								between(counted.words, 0, FRESH_EVERY - 1) === 0
									? Option.none()
									: pick(counted.words)
							const chooser = Option.match(picked, {
								onNone: (): ChooserSpec => ({ kind: "random", seed, skip: counted.used() }),
								onSome: ([mutated, donor]): ChooserSpec => {
									const mutant = mutate(mutated, Option.some(donor), counted.words)
									return {
										kind: "prefix",
										values: mutant.values.slice(0, mutant.length),
										rest: { kind: "random", seed, skip: counted.used() }
									}
								}
							})
							return { chooser, drawn: { kind: "steered", pending: turnAt(offset) } }
						})
						const results = yield* windowOf(
							run,
							draws,
							{ keep: "tape", sense: searched.guide, group },
							plan.afterSteeredWindow(start / window)
						)
						for (const [offset, result] of results.entries()) {
							const draw = Arr.getUnsafe(draws, offset)
							const found = yield* findingOf(run, result, {
								phase: "steered",
								where: `the steered phase (seed ${hex(stream)}), case ${start + offset}`,
								drawn: draw.drawn,
								sent: { kind: "drawn", chooser: draw.chooser, alone: group === 1 },
								shrink: shrinkOf(run, completeShrink)
							})
							if (Option.isSome(found)) {
								return failed(found.value)
							}
							cases += 1
							const notes = new Set(result.notes)
							steeredTally.add(notes)
							measures.add(result)
							if (result.outcome.kind === "passed" && result.outcome.kept.kind === "tape") {
								seeds.keep(result.outcome.kept.tape, notes, traced(result.trace))
							}
						}
					}
					const missing = unreachedOf(situations, [floorTally.tally(), steeredTally.tally()])
					if (Arr.isReadonlyArrayNonEmpty(missing)) {
						return failed({
							kind: "unreached",
							missing,
							witnessed: {
								kind: "streams",
								floor: floorTally.tally().cases,
								steered: steeredTally.tally().cases
							}
						})
					}
				}

				if (phases.rotating) {
					const opened = yield* Fiber.join(openingSent)
					const ended = yield* rotatingRounds(independentTally, (from, count) =>
						Effect.gen(function* () {
							const series = from === 0 ? openingSeries : rotatingSeriesOf(from, count)
							const summaries = yield* Option.match(from === 0 ? opened : Option.none(), {
								onNone: () => dispatched(run, series, 0),
								onSome: Effect.succeed
							})
							const independent = yield* judgedStream(
								run,
								series,
								summaries,
								{
									phase: "independent",
									drawn: { kind: "unsteered" },
									where: (place) => `the rotating stream (seed ${hex(rotating)}), case ${place}`
								},
								independentTally.addCases,
								measures
							)
							cases += independent.passed
							if (Option.isSome(independent.found)) {
								return Option.some<RotatingEnd>({ kind: "found", finding: independent.found.value })
							}
							return (yield* run.evaluator.sampling)
								? Option.none()
								: Option.some<RotatingEnd>({ kind: "cut" })
						})
					)
					if (Option.isSome(ended) && ended.value.kind === "found") {
						return failed(ended.value.finding)
					}
				}
				return {
					kind: "explored",
					cases,
					floor: floorTally.tally().cases,
					steered: steeredTally.tally().cases,
					residual: residualOf(independentTally.tally()),
					measures: measures.sums()
				}
			})
			return yield* witnessedAndSampled.pipe(
				Effect.ensuring(Effect.andThen(Fiber.interrupt(floorSent), Fiber.interrupt(openingSent)))
			)
		})

/**
 * An exhaustion's search: kept tokens first; then its space counted before any case runs, within the case deadline of
 * CPU (enumerate.ts countWithin: the count's own CPU, which no load or other search stretches), since a space too large
 * to count is too large to exhaust; then every case in enumeration order. The space is run by
 * sketches, each one case of the space, which is the whole case (a property's check draws nothing), every series of them
 * sent at once, each the steering window's count of sketches (a batch's worth at least), or as many such windows as
 * leave no more series than the evaluator's workers (seriesSizeOf), sent to one process as one unit
 * (runner/series.ts), so the space's whole work is queued from the start and spreads where that pays: the process enumerates them from the series'
 * first branch, runs their cases `group` to an evaluation (one, or a batched exhaustion's batch size), and gives back
 * one summary, so no case crosses a process boundary alone. The series are judged in enumeration order, so the first failing case is the
 * same at any width, and it is shrunk alone for at most as many candidates as the space holds cases. Every case is a
 * witness, so every required situation must be reached by one of them.
 */
export const exhaustSearch =
	(searched: Searched, box: string, group: number) =>
	(run: SearchRun): Effect.Effect<Verdict> =>
		Effect.gen(function* () {
			const kept = yield* keptFinding(run, searched, group, EXHAUSTION_AFTER_KEPT)
			if (Option.isSome(kept)) {
				return failed(kept.value)
			}
			const perSeries = Math.max(run.limits.window, group)
			const counted = yield* run.evaluator.count(
				{
					property: run.id,
					every: perSeries,
					cpu: run.limits.deadline
				},
				EXHAUSTION_AFTER_COUNT
			)
			if (counted.kind === "uncountable") {
				return failed({ kind: "uncountable", box, deadline: run.limits.deadline })
			}
			if (counted.kind === "stopped") {
				const found = yield* findingOf(run, counted.result, {
					phase: "exhaustive",
					where: "the count of the exhaustive space",
					drawn: { kind: "unsteered" },
					sent: { kind: "count" },
					shrink: shrinkOf(run, completeShrink)
				})
				return failed(
					Option.getOrElse(found, (): Finding => ({
						kind: "uncountable",
						box,
						deadline: run.limits.deadline
					}))
				)
			}
			const size = counted.cases
			const windows = seriesSizeOf(run, counted.starts.length, 1)
			const starts = Arr.filter(counted.starts, (_, at) => at % windows === 0)
			const tally = tallyOf("exhaustive")
			const measures = measuring()
			let cases = 0
			const orders = Arr.map(starts, (start, at): SeriesOrder => ({
				property: run.id,
				from: {
					kind: "sketches",
					start: start.values,
					length: start.length,
					count: Math.min(windows * perSeries, size - at * windows * perSeries)
				},
				group,
				deadline: run.limits.deadline
			}))
			const ran = yield* run.evaluator.series(orders, 0)
			for (const [at, summary] of ran.entries()) {
				cases += summary.passed
				tally.addCases(summary.passed, summary.notes)
				measures.addAll(summary.measures)
				if (summary.stopped.kind === "stopped") {
					const found = yield* findingOf(run, summary.stopped.result, {
						phase: "exhaustive",
						where: `case ${cases} of the exhaustive space of ${size} cases`,
						drawn: { kind: "unsteered" },
						sent: Option.match(Arr.get(orders, at), {
							onNone: (): Sent => ({ kind: "count" }),
							onSome: (order): Sent => ({ kind: "series", series: order })
						}),
						shrink: shrinkOf(run, boundedShrink(size))
					})
					if (Option.isSome(found)) {
						return failed(found.value)
					}
				}
			}
			const missing = unreachedOf(searched.situations, [tally.tally()])
			if (Arr.isReadonlyArrayNonEmpty(missing)) {
				return failed({ kind: "unreached", missing, witnessed: { kind: "space", cases } })
			}
			return { kind: "exhausted", cases, box, measures: measures.sums() }
		})
