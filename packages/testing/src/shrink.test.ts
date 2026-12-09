/**
 * Shrinking in candidate order (shrink.ts shrinkInOrder), held to what it promises over tapes of every shape: a failing
 * case shrinks to one that still fails, no larger, the same on a repeat and the same at every width and however its
 * judge gives verdicts back, to a local least of its moves, and to its space's least wherever its moves reach it; it
 * never throws, and proposes only its documented moves of the smallest failing case so far, accepting the first smaller
 * failure in candidate order and counting exactly the verdicts it read, giving out each case it holds as its best as it
 * takes it, its failing case first, and returning one its own decisions replay; and it spends at most its budget of
 * candidates, saying so when the budget stopped it; and it stops at the first candidate in candidate order its judge
 * could not judge, judging none after it; and it sorts a list whole in a logarithm of its length's candidates, tries
 * every two neighbouring items out of order as a run of two, and lowers a decision whose failure is a threshold to it
 * by halving, within the candidates its lowering states. Each
 * shrink is driven directly: a drawn generator and failure, and a judge that replays each candidate's values through
 * the generator. Oracles are stated per property.
 */
import { Array as Arr, Effect, Order } from "effect"
import { assert } from "#assert.ts"
import { followed, int } from "#gen.ts"
import { allOf, assertThat, isSortedBy, multisetOf } from "#matcher.ts"
import { property } from "#property.ts"
import {
	acceptedMovesOf,
	budgetedProblems,
	FOUND,
	failingOf,
	failingStart,
	failsBy,
	formedProblems,
	generatorOfShape,
	heldBy,
	JUDGING_FEATURES,
	judgedBy,
	judgedOf,
	judgedProblems,
	judgingFeaturesOf,
	leastOf,
	loweredJudge,
	loweredProblems,
	loweringCostOf,
	mostLoweringsOf,
	outcomeOf,
	outOfOrderJudge,
	PREDICATES,
	ranOn,
	reachedOf,
	reachesLeast,
	reorderingsOf,
	SHAPE_NAMES,
	sequential,
	shrunkUnder,
	sortableJudge,
	sortableProblems,
	spansWithin,
	stopOf,
	stoppedAt,
	stoppedBy,
	straysOf,
	thresholdOf,
	unjudgedAt,
	unjudgedProblems,
	wholeOn,
	widthPastRoom
} from "#shrink.fixtures.ts"
import { boundedShrink, completeShrink } from "#shrink.ts"
import { recorder } from "#source.ts"
import { shortlex, valuesOf } from "#tape.ts"

/**
 * A failing case shrinks to one that still fails, no larger, the same on a repeat and the same at every width and
 * either way of giving verdicts back: a local least of its moves, none of which it would accept, and its space's least
 * wherever its moves reach it.
 */
export const shrinksToTheLeast = property.explore(followed(judgedProblems, failingStart), {
	needs: {},
	situations: [...SHAPE_NAMES, ...PREDICATES, ...JUDGING_FEATURES],
	check:
		(_resources, c) =>
		([{ problem, judging }, at]) =>
			Effect.gen(function* () {
				const { fails, failing } = failingOf(problem)
				c.note(problem.shape)
				c.note(problem.predicate)
				const begun = Arr.getUnsafe(failing, at)
				const start = { tape: begun.tape, failure: begun.value }
				const run = judgedBy(generatorOfShape(problem.shape), fails)
				const alone = yield* shrunkUnder(sequential, start, run, completeShrink)
				const again = yield* shrunkUnder(sequential, start, run, completeShrink)
				const judged = yield* shrunkUnder(judging, start, run, completeShrink)
				c.noteAll(judgingFeaturesOf(judged.rounds))
				const accepted = yield* acceptedMovesOf(alone.shrunk.best.tape, run)
				assert.deepEqual(
					{
						fails: fails(alone.shrunk.best.failure),
						noLarger:
							shortlex(
								alone.shrunk.best.tape.values,
								alone.shrunk.best.tape.length,
								begun.tape.values,
								begun.tape.length
							) <= 0,
						ended: alone.shrunk.ended,
						localLeast: Arr.take(accepted, 1),
						repeat: outcomeOf(again),
						judged: outcomeOf(judged),
						seen: judged.seen
					},
					{
						fails: true,
						noLarger: true,
						ended: "minimal",
						localLeast: [],
						repeat: outcomeOf(alone),
						judged: outcomeOf(alone),
						seen: reachedOf(judged)
					}
				)
				if (reachesLeast(problem.shape, problem.predicate)) {
					assert.deepEqual(valuesOf(alone.shrunk.best.tape), valuesOf(leastOf(failing).tape))
				}
			}),
	oracle: {
		kind: "second-implementation",
		name: "the space enumerated whole, its least failing case in shortlex order; the shrunk case's documented moves judged again; the sequential shrink, one candidate a round"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/shrink.ts",
			original: "\t\t\t\t\t\tvalues: replaced(best.tape.values, at, value - 1),",
			replacement: "\t\t\t\t\t\tvalues: replaced(best.tape.values, at, value - 2),",
			why: "Lowering a decision tries two below its value, never one, so a decision one above the least value that fails stays there, no bisection after it; the least-case property fails."
		}
	]
})

/**
 * Shrinking never throws and proposes only its documented moves of the smallest failing case so far, over tapes of
 * every shape failing at their end or inside a draw on a reused recorder, judged at any width; it accepts the first
 * smaller failure in candidate order, counts exactly the verdicts it read, and gives out its failing case and then each
 * it accepts, as it takes it; and it returns a failing case no larger
 * than where it began, a local least of its moves, which its own decisions replay, the same as the sequential
 * shrink's.
 */
export const shrinksByItsMoves = property.explore(
	followed(
		followed(formedProblems, ({ form }) => wholeOn(recorder(), form)),
		([{ predicate }, whole]) => int(1, Math.max(1, thresholdOf(predicate, whole.leaves)))
	),
	{
		needs: {},
		situations: [...FOUND, ...PREDICATES, ...JUDGING_FEATURES],
		check:
			(_resources, c) =>
			([[{ form, predicate, found, judging }, whole], threshold]) =>
				Effect.gen(function* () {
					const recorded = recorder()
					const fails = failsBy(predicate, threshold)
					const attempt = ranOn(
						recorded,
						form,
						fails,
						found === "inside a draw" ? fails : () => false
					)
					const begun = yield* attempt(whole.tape.values)
					if (begun.kind === "holds") {
						return
					}
					c.note(found)
					c.note(predicate)
					const run = (values: Float64Array) => Effect.map(attempt(values), judgedOf)
					const judged = yield* shrunkUnder(judging, begun, run, completeShrink)
					const alone = yield* shrunkUnder(sequential, begun, run, completeShrink)
					c.noteAll(judgingFeaturesOf(judged.rounds))
					const replayed = yield* attempt(judged.shrunk.best.tape.values)
					const accepted = yield* acceptedMovesOf(judged.shrunk.best.tape, run)
					assert.deepEqual(
						{
							fails: fails(judged.shrunk.best.failure),
							noLarger:
								shortlex(
									judged.shrunk.best.tape.values,
									judged.shrunk.best.tape.length,
									begun.tape.values,
									begun.tape.length
								) <= 0,
							replayed: { kind: replayed.kind, values: valuesOf(replayed.tape) },
							ended: judged.shrunk.ended,
							localLeast: Arr.take(accepted, 1),
							spansWithin: [spansWithin(begun.tape), spansWithin(judged.shrunk.best.tape)],
							strays: Arr.take(straysOf(judged.rounds), 1),
							seen: judged.seen,
							alone: outcomeOf(alone)
						},
						{
							fails: true,
							noLarger: true,
							replayed: { kind: "fails", values: valuesOf(judged.shrunk.best.tape) },
							ended: "minimal",
							localLeast: [],
							spansWithin: [true, true],
							strays: [],
							seen: reachedOf(judged),
							alone: outcomeOf(judged)
						}
					)
				}),
		oracle: {
			kind: "second-implementation",
			name: "the shrinker's documented moves built again from each tape's spans: a span deleted or simplest, an array's item deleted with its count lowered, a run of its items in the least of every order of them, one decision lowered, and of those its last round judges two neighbouring items exchanged; its acceptance rule restated over each round's verdicts"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/shrink.ts",
				original: "\t\t\t\t\t\tvalues: replaced(best.tape.values, at, lo),",
				replacement: "\t\t\t\t\t\tvalues: replaced(best.tape.values, at, lo - 1),",
				why: "Lowering a decision first proposes a value below the decision's simplest, a move the shrinker does not document; the moves property fails."
			},
			{
				file: "packages/testing/src/shrink.ts",
				original: "\t\tyield* held(failing)",
				replacement: "\t\tyield* Effect.void",
				why: "A shrink gives out no case before it takes a smaller one, so a run stopped before then has no token, not even the unshrunk failure's; the moves property fails."
			},
			{
				file: "packages/testing/src/shrink.ts",
				original: "\t\t\t\t\tyield* held({ tape: best.tape, failure: best.failure })",
				replacement: "\t\t\t\t\tyield* Effect.void",
				why: "A shrink gives out its failing case and none it accepts after it, so what it gave out last is not the best it reached; the moves property fails."
			}
		]
	}
)

/**
 * A bounded shrink spends at most its budget of candidates at any width, says so when the budget stopped it, and
 * otherwise reaches what a complete shrink reaches.
 */
export const shrinkSpendsItsBudget = property.explore(followed(budgetedProblems, failingStart), {
	needs: {},
	situations: [
		"stopped by its budget",
		"minimal within its budget",
		"a width past its remaining budget"
	],
	check:
		(_resources, c) =>
		([{ problem, budget, judging }, at]) =>
			Effect.gen(function* () {
				const { fails, failing } = failingOf(problem)
				const begun = Arr.getUnsafe(failing, at)
				const start = { tape: begun.tape, failure: begun.value }
				const run = judgedBy(generatorOfShape(problem.shape), fails)
				const bounded = yield* shrunkUnder(judging, start, run, boundedShrink(budget))
				const alone = yield* shrunkUnder(sequential, start, run, boundedShrink(budget))
				const complete = yield* shrunkUnder(sequential, start, run, completeShrink)
				if (widthPastRoom(bounded.rounds, budget)) {
					c.note("a width past its remaining budget")
				}
				assert.ok(
					bounded.shrunk.candidates <= budget,
					`${bounded.shrunk.candidates} candidates within ${budget}`
				)
				assert.deepEqual(
					{ judged: outcomeOf(bounded), seen: bounded.seen },
					{ judged: outcomeOf(alone), seen: reachedOf(bounded) }
				)
				switch (bounded.shrunk.ended) {
					case "budget":
						c.note("stopped by its budget")
						assert.equal(bounded.shrunk.candidates, budget)
						break
					case "minimal":
						c.note("minimal within its budget")
						assert.deepEqual(
							valuesOf(bounded.shrunk.best.tape),
							valuesOf(complete.shrunk.best.tape)
						)
						break
					case "unjudged":
						assert.fail(
							"a shrink whose judge judged every candidate stopped at one it could not judge"
						)
				}
			}),
	oracle: {
		kind: "specification",
		name: "a bounded shrink spends at most its candidates and says when it stopped short; the sequential shrink under the same budget"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/shrink.ts",
			original:
				'budget.kind === "bounded" ? budget.candidates - candidates : Number.POSITIVE_INFINITY',
			replacement:
				'budget.kind === "bounded" ? budget.candidates + 1 - candidates : Number.POSITIVE_INFINITY',
			why: "A bounded shrink runs one candidate past its budget; the budget property fails."
		}
	]
})

/**
 * A shrink stops at the first candidate in candidate order its judge could not judge (what judging it needed could not
 * be had, as when a need of its property fails it), uncounted and with nothing judged after it, keeping the smallest
 * failure so far: where the sequential shrink that finds those candidates holding stands at its first round that
 * proposes one, at every width and either way of giving verdicts back.
 */
export const shrinkStopsUnjudged = property.explore(followed(unjudgedProblems, failingStart), {
	needs: {},
	situations: ["stopped at an unjudged candidate", "ended before any unjudged candidate"],
	check:
		(_resources, c) =>
		([{ problem, every, judging }, at]) =>
			Effect.gen(function* () {
				const { fails, failing } = failingOf(problem)
				const begun = Arr.getUnsafe(failing, at)
				const start = { tape: begun.tape, failure: begun.value }
				const run = judgedBy(generatorOfShape(problem.shape), fails)
				const unjudged = unjudgedAt(every)
				const stopped = yield* shrunkUnder(judging, start, stoppedBy(unjudged, run), completeShrink)
				const held = yield* shrunkUnder(sequential, start, heldBy(unjudged, run), completeShrink)
				const expected = stoppedAt(held, unjudged)
				c.note(
					expected.ended === "unjudged"
						? "stopped at an unjudged candidate"
						: "ended before any unjudged candidate"
				)
				assert.deepEqual(stopOf(stopped), expected)
			}),
	oracle: {
		kind: "second-implementation",
		name: "the sequential shrink that finds the unjudged candidates holding, read up to its first round that proposes one"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/shrink.ts",
			original: '\t\t\t\tif (judged.kind === "unjudged") {',
			replacement: '\t\t\t\tif (judged.kind === "unjudged" && candidates < 0) {',
			why: "A candidate the judge could not judge is read as one that holds, so the shrink goes on past it, judging every later candidate by the same broken means (CALLERROR's write oracle: 749 candidates, each a clone of a missing template); the stopping property fails."
		}
	]
})

/**
 * A list whose failure is its items whatever their order shrinks to its items in order, sorting them whole from its
 * first item in at most ⌈log2 n⌉ candidates for n items, where exchanging two items at a time costs a candidate for
 * each two out of order; and lowering each decision, none of whose lower values fails, costs two candidates, its
 * simplest and one below its value, where a bisection costs one for each halving of its range.
 */
export const shrinkSortsAtOnce = property.explore(sortableProblems, {
	needs: {},
	situations: ["a list out of order", "a list in order"],
	check:
		(_resources, c) =>
		({ start, judging }) =>
			Effect.gen(function* () {
				const items = start.value
				c.note(
					Arr.every(items, (item, at) => (items[at - 1] ?? item) <= item)
						? "a list in order"
						: "a list out of order"
				)
				const watched = yield* shrunkUnder(
					judging,
					{ tape: start.tape, failure: items },
					sortableJudge(items),
					completeShrink
				)
				const reorderings = reorderingsOf(watched.rounds)
				const lowerings = mostLoweringsOf(watched.rounds)
				assertThat(
					watched.shrunk.best.failure,
					allOf([isSortedBy(Order.Number), multisetOf(items)])
				)
				assert.deepEqual(
					{ ended: watched.shrunk.ended, reorderings, lowerings },
					{
						ended: "minimal",
						reorderings: Math.min(reorderings, Math.ceil(Math.log2(Math.max(1, items.length)))),
						lowerings: Math.min(lowerings, 2)
					}
				)
			}),
	oracle: {
		kind: "specification",
		name: "a list whose failure is its items in any order: its items in order, sorted whole in at most the logarithm of its length's candidates, each decision no lower value fails lowered in two"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/shrink.ts",
			original: "\t\t\tconst run = Math.min(2 * search.sorted, left)",
			replacement: "\t\t\tconst run = Math.min(search.sorted + 1, left)",
			why: "A run grows one item past the longest known to sort, not twice as long, so a list that sorts whole costs a candidate for each item it is out of order at; the sorting property fails."
		},
		{
			file: "packages/testing/src/shrink.ts",
			original:
				'\t\t\t\t\t\t\t\taccepted ? nextDecision : { pass: "lower-choices", at, search: { kind: "below" } },',
			replacement:
				'\t\t\t\t\t\t\t\taccepted ? nextDecision : { pass: "lower-choices", at, search: { kind: "bisect", low: lo, high: value } },',
			why: "A decision whose simplest fails nothing is bisected at once, a candidate for each halving of its range, where one below its value would show that no lower value fails; the sorting property fails."
		}
	]
})

/**
 * A list whose failure is its items in any order with a descent ends where no two neighbouring items, exchanged, still
 * fail smaller, at every width and either way of giving verdicts back: as shrink.ts Sorting states, the run after the
 * longest that sorts starts at that run's last item, so every two neighbours out of order are tried as a run of two.
 */
export const shrinkExchangesNeighbours = property.explore(sortableProblems, {
	needs: {},
	situations: ["one descent of two neighbours", "more than one descent of two neighbours"],
	check:
		(_resources, c) =>
		({ start, judging }) =>
			Effect.gen(function* () {
				const items = start.value
				const descents = Arr.filter(items, (item, at) => item > (items[at + 1] ?? item)).length
				if (descents === 0) {
					return
				}
				c.note(
					descents === 1
						? "one descent of two neighbours"
						: "more than one descent of two neighbours"
				)
				const run = outOfOrderJudge(items)
				const watched = yield* shrunkUnder(
					judging,
					{ tape: start.tape, failure: items },
					run,
					completeShrink
				)
				const accepted = yield* acceptedMovesOf(watched.shrunk.best.tape, run)
				assert.deepEqual(
					{ ended: watched.shrunk.ended, localLeast: Arr.take(accepted, 1) },
					{ ended: "minimal", localLeast: [] }
				)
			}),
	oracle: {
		kind: "specification",
		name: "a list whose failure is its items out of order: where it ends, no two neighbouring items exchanged fail smaller, nor any other documented move"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/shrink.ts",
			original: "\t\t\tat: cursor.at + Math.max(1, sorted - 1),",
			replacement: "\t\t\tat: cursor.at + sorted,",
			why: "A run after the longest that sorts starts past its last item, so the two neighbours across them are never tried as a run of two, and a shrink ends on two neighbours out of order whose exchange still fails smaller, as [2, 3, 1] does with [2, 1, 3] left untried; the exchange property fails."
		}
	]
})

/**
 * A decision whose failure is every value of at least a threshold, lowered alone from a failing start, reaches the
 * threshold in its first round, within what shrink.ts Lowering states: its simplest, one below its start, and a
 * bisection between them, at most 2 + ⌈log2 (start - 1)⌉ candidates, at every width and either way of giving verdicts
 * back; a later round proposes none, each of its candidates already judged.
 */
export const shrinkLowersByHalves = property.explore(loweredProblems, {
	needs: {},
	situations: ["its start the threshold", "its start above the threshold"],
	check:
		(_resources, c) =>
		({ start, threshold, judging }) =>
			Effect.gen(function* () {
				const value = start.value[0] ?? 0
				c.note(value > threshold ? "its start above the threshold" : "its start the threshold")
				const watched = yield* shrunkUnder(
					judging,
					{ tape: start.tape, failure: start.value },
					loweredJudge(threshold),
					completeShrink
				)
				const candidates = watched.shrunk.candidates
				assert.deepEqual(
					{ ended: watched.shrunk.ended, least: watched.shrunk.best.failure, candidates },
					{
						ended: "minimal",
						least: [threshold],
						candidates: Math.min(candidates, loweringCostOf(value, threshold))
					}
				)
			}),
	oracle: {
		kind: "specification",
		name: "a decision lowered alone reaches the least value that fails in two candidates and a bisection's ⌈log2 r⌉ of its range below its start"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/shrink.ts",
			original: "\t\t\t\t\tif (search.low + 1 >= search.high) {",
			replacement: "\t\t\t\t\tif (search.low + 2 >= search.high) {",
			why: "Lowering a decision stops its bisection one step short, above the least value that fails, which the next round's one below its value then reaches by a bisection of its own (over every threshold and start up to 300, 18,660 of 45,150 shrinks past the bound, by up to seven candidates); the lowering property fails."
		},
		{
			file: "packages/testing/src/shrink.ts",
			original: "\t\t\t\t\tconst middle = search.low + Math.floor((search.high - search.low) / 2)",
			replacement: "\t\t\t\t\tconst middle = search.high - 1",
			why: "A bisection steps down one value at a time, a candidate for each value between the least that fails and its start (42,667 of 45,150 shrinks past the bound, by up to 289 candidates); the lowering property fails."
		}
	]
})
