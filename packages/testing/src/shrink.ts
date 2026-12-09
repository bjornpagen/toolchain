import { Array as Arr, Effect, Function as Fn, Number as Num, Option, Order } from "effect"
import type { Gen } from "#gen.ts"
import { type Generated, forcedChooser, generate, recorder } from "#source.ts"
import { digestOf, shortlex, type Tape } from "#tape.ts"

/**
 * How much shrinking may cost, counted in candidates run, never in wall time, so the same failure shrinks to the
 * same case on every machine.
 */
export type ShrinkBudget =
	| Readonly<{ kind: "complete" }>
	| Readonly<{ kind: "bounded"; candidates: number }>

/** Shrink until no pass makes progress. */
export const completeShrink: ShrinkBudget = { kind: "complete" }

/** Shrink at most `candidates` candidates. */
export const boundedShrink = (candidates: number): ShrinkBudget => ({ kind: "bounded", candidates })

/** A failing case: the tape it drew, and what the caller reports of its failure. */
export type Failing<X> = Readonly<{ tape: Tape; failure: X }>

/**
 * One run of a candidate, with the tape it really drew: it still fails, with what the caller reports of the failure,
 * or it holds.
 */
export type Attempt<X> =
	| Readonly<{ kind: "fails"; tape: Tape; failure: X }>
	| Readonly<{ kind: "holds"; tape: Tape }>

/** Why shrinking ended: no pass made progress, or its budget of candidates ran out. */
export type ShrinkEnd = "minimal" | "budget"

/** The smallest failing case shrinking reached, how many candidates it ran to their end, and why it ended. */
export type Shrunk<X> = Readonly<{ best: Failing<X>; candidates: number; ended: ShrinkEnd }>

/** Values with the decisions `[start, end)` removed. */
const without = (values: Float64Array, start: number, end: number) => {
	const kept = new Float64Array(values.length - (end - start))
	kept.set(values.subarray(0, start))
	kept.set(values.subarray(end), start)
	return kept
}

/** Values with the value at `at` replaced. */
const replaced = (values: Float64Array, at: number, value: number) => {
	const copy = values.slice()
	copy[at] = value
	return copy
}

/** Values with the decisions `[start, end)` at their simplest. */
const simplified = (tape: Tape, start: number, end: number) => {
	const copy = tape.values.slice()
	copy.set(tape.lo.subarray(start, end), start)
	return copy
}

/** The `element` span that follows an `element` span in the same collection: the next one at its depth that starts
 * where it ends. */
const nextItemOf = (tape: Tape, element: number): Option.Option<number> => {
	const depth = tape.spanDepth[element] ?? 0
	const end = tape.spanEnd[element] ?? 0
	for (let span = element + 1; span < tape.spanLabel.length; span += 1) {
		const spanDepth = tape.spanDepth[span] ?? 0
		if (spanDepth < depth) {
			return Option.none()
		}
		if (spanDepth === depth && tape.spanLabel[span] === "element") {
			return (tape.spanStart[span] ?? 0) === end ? Option.some(span) : Option.none()
		}
	}
	return Option.none()
}

/**
 * One collection of a tape: the tape's decisions, the decisions `[start, bounds[0])` that count its items, and its
 * items, item `i` the decisions `[bounds[i], bounds[i + 1])`. Its items are `element` spans at one depth, each starting
 * where the one before it ends with no shallower span between them. The `array` span that holds them counts them by its
 * decisions before its first item: its length, or none when its size admits one length; a run of items no `array` span
 * holds has no count. Its bounds never decrease and end within the decisions it carries, so deleting or reordering its
 * items is an edit of those decisions alone.
 */
type Collection = Readonly<{ values: Float64Array; start: number; bounds: ReadonlyArray<number> }>

/** One item of a tape: the collection it is an item of, and which of its items it is. */
type Item = Readonly<{ collection: Collection; at: number }>

/**
 * Where the decisions that count a collection begin: at the start of the span its first item is directly inside, the
 * nearest one before it a level out, when that span is an `array`, and otherwise at its first item, counting nothing.
 */
const countStartOf = (tape: Tape, first: number): number => {
	const depth = (tape.spanDepth[first] ?? 0) - 1
	for (let span = first - 1; span >= 0; span -= 1) {
		if ((tape.spanDepth[span] ?? 0) === depth) {
			return tape.spanLabel[span] === "array"
				? (tape.spanStart[span] ?? 0)
				: (tape.spanStart[first] ?? 0)
		}
	}
	return tape.spanStart[first] ?? 0
}

/**
 * Every `element` span of a tape as an item of its collection, in the order the spans opened. A collection begins at an
 * `element` span no earlier one is followed by, and holds every item that follows it.
 */
const itemsOf = (tape: Tape): ReadonlyArray<Item> => {
	const found = new Map<number, Item>()
	for (let span = 0; span < tape.spanLabel.length; span += 1) {
		if (tape.spanLabel[span] !== "element" || found.has(span)) {
			continue
		}
		const members = [span]
		for (
			let next = nextItemOf(tape, span);
			Option.isSome(next);
			next = nextItemOf(tape, next.value)
		) {
			members.push(next.value)
		}
		const collection: Collection = {
			values: tape.values,
			start: countStartOf(tape, span),
			bounds: [
				tape.spanStart[span] ?? 0,
				...Arr.map(members, (member) => tape.spanEnd[member] ?? 0)
			]
		}
		for (const [at, member] of members.entries()) {
			found.set(member, { collection, at })
		}
	}
	return Arr.getSomes(
		Arr.map(Arr.fromIterable(tape.spanLabel.keys()), (span) =>
			Option.fromUndefinedOr(found.get(span))
		)
	)
}

/** An item's collection's decisions with the item removed and every decision that counts its items one lower. */
const withoutItem = ({ collection, at }: Item) => {
	const { values, start, bounds } = collection
	const shorter = without(values, bounds[at] ?? 0, bounds[at + 1] ?? 0)
	for (let count = start; count < (bounds[0] ?? 0); count += 1) {
		shorter[count] = (shorter[count] ?? 0) - 1
	}
	return shorter
}

/** Decisions `[start, end)` of a tape: one item of a collection. */
type Run = Readonly<{ start: number; end: number }>

/**
 * The order that puts a run of items at the least of its orders: an item goes before another when its decisions then
 * the other's read below the other's then its own, the least-concatenation order by which words are ordered to join
 * into the least word. The two joins are as long, so they compare as words do, and the order is a total preorder (its
 * comparisons are transitive), so a sort by it is sound; two items tie exactly when their joins are equal, as when both
 * repeat one word (x and xx), and then either may go first with the run reading the same. A run sorted by it reads no
 * larger than in any other order of its items, and the same exactly when no two neighbours in it are out of this order.
 */
const arrangementOf = (values: Float64Array): Order.Order<Run> =>
	Order.make((left, right) => {
		const length = left.end - left.start + right.end - right.start
		const joined = (first: Run, second: Run) => {
			const both = new Float64Array(length)
			both.set(values.subarray(first.start, first.end))
			both.set(values.subarray(second.start, second.end), first.end - first.start)
			return both
		}
		return shortlex(joined(left, right), length, joined(right, left), length)
	})

/**
 * A collection's decisions with its `run` items from its item `at` in their least order (arrangementOf), every other
 * decision kept.
 */
const sortedRun = ({ values, bounds }: Collection, at: number, run: number): Float64Array => {
	const items = Array.from({ length: run }, (_, item) => ({
		start: bounds[at + item] ?? 0,
		end: bounds[at + item + 1] ?? 0
	}))
	const copy = values.slice()
	let to = bounds[at] ?? 0
	for (const item of Arr.sort(items, arrangementOf(values))) {
		copy.set(values.subarray(item.start, item.end), to)
		to += item.end - item.start
	}
	return copy
}

/**
 * A failing case with its tape's items and collections, parsed when it becomes the best, so a pass reads the items of
 * the tape it edits. Its collections are in the order their first items open.
 */
type Parsed<X> = Failing<X> &
	Readonly<{ items: ReadonlyArray<Item>; collections: ReadonlyArray<Collection> }>

const parsedOf = <X>(failing: Failing<X>): Parsed<X> => {
	const items = itemsOf(failing.tape)
	return {
		...failing,
		items,
		collections: Arr.map(
			Arr.filter(items, (item) => item.at === 0),
			(item) => item.collection
		)
	}
}

/**
 * A candidate's verdict as a shrink in candidate order reads it: it still fails, with the tape it drew; it holds; or it
 * was never judged (`unjudged`, with why: what judging it needed could not be had), which says nothing of the failure,
 * and no later candidate, judged by the same means, would say more.
 */
export type Judged<X, U> =
	| Readonly<{ kind: "fails"; tape: Tape; failure: X }>
	| Readonly<{ kind: "holds" }>
	| Readonly<{ kind: "unjudged"; why: U }>

/** Why a shrink in candidate order ended with every candidate it ran judged: no pass made progress, or its budget of
 * candidates ran out. */
export type OrderedEnd = "minimal" | "budget"

/**
 * The smallest failing case a shrink in candidate order reached and the candidates it judged: it ended as OrderedEnd
 * says, or at the first candidate in candidate order it could not judge (`unjudged`, with why), every candidate before
 * it judged and none after it run.
 */
export type Ordered<X, U> =
	| Readonly<{ best: Failing<X>; candidates: number; ended: OrderedEnd }>
	| Readonly<{ best: Failing<X>; candidates: number; ended: "unjudged"; why: U }>

/**
 * Where a shrink is among its passes. A round runs them in this order, each candidate built from the best case so far
 * and every candidate of an item from its own collection's decisions:
 * - delete one item of a collection (its decisions, and one off each decision that counts the collection), from the
 *   last item of the tape (`cursor`);
 * - delete any span outright, from the last span (`span`);
 * - set every decision of a span to its simplest, from the last span (`span`);
 * - sort runs of a collection's items into their least order (arrangementOf), collection by collection in the order
 *   their first items open (`collection`), each run from its item `at` as Sorting says, so a sequence whose failure
 *   needs its items in some order reaches the simplest order, which deleting and lowering alone cannot reorder into;
 * - lower each decision toward its simplest, from the first (`at`), as Lowering says.
 * So a round from a best case of I items, S spans and D decisions proposes at most I candidates deleting items, 2S
 * deleting and simplifying spans, 3I sorting (⌈log2 n⌉ for a collection of n items that sorts whole from its first),
 * and 2D lowering, with a bisection's ⌈log2 r⌉ for each decision lowered below one under its value, r its range left.
 */
type Cursor =
	| Readonly<{ pass: "delete-items"; cursor: number }>
	| Readonly<{ pass: "delete-spans"; span: number }>
	| Readonly<{ pass: "simplify-spans"; span: number }>
	| Readonly<{ pass: "sort-items"; collection: number; at: number; search: Sorting }>
	| Readonly<{ pass: "lower-choices"; at: number; search: Lowering }>

/**
 * How long a run of a collection's items, from one of them, is being sorted: growing, the run doubled past the longest
 * known to sort (`sorted`), then narrowed by bisection between the longest known to sort (`low`) and the shortest
 * known not to (`high`). A run sorts when its candidate is accepted or it is already in its least order, which costs no
 * candidate; once the longest is found, the next run starts at its last item, so every two neighbours out of order are
 * tried as a run of two, and a collection costs at most three candidates an item.
 */
type Sorting =
	| Readonly<{ kind: "grow"; sorted: number }>
	| Readonly<{ kind: "narrow"; low: number; high: number }>

/**
 * How a decision is being lowered: straight to its simplest, then to one below its value, then, once that is
 * accepted, by bisection between them; a decision no lower value fails costs two candidates.
 */
type Lowering =
	| Readonly<{ kind: "lowest" }>
	| Readonly<{ kind: "below" }>
	| Readonly<{ kind: "bisect"; low: number; high: number }>

/** Where a shrink is, and whether its round has accepted a candidate yet. */
type Walk = Readonly<{ cursor: Cursor; progressed: boolean }>

/**
 * The next thing a walk does from where it is, against the best case so far: propose a candidate, whose verdict
 * (`after`, given whether it was accepted and the best case then) says where the walk goes next; move on without one
 * (a span with no decisions, a run already in its least order, a decision already at its simplest); or end its round.
 */
type Step =
	| Readonly<{
			kind: "propose"
			values: Float64Array
			after: (accepted: boolean, best: Parsed<unknown>) => Walk
	  }>
	| Readonly<{ kind: "move"; walk: Walk }>
	| Readonly<{ kind: "round-end"; progressed: boolean }>

/** A round's first walk: deleting the best case's last item. */
const roundOf = (best: Parsed<unknown>): Walk => ({
	cursor: { pass: "delete-items", cursor: best.items.length - 1 },
	progressed: false
})

/** A walk at `cursor` that keeps its round's progress, and adds an accepted candidate's. */
const walkTo = (walk: Walk, cursor: Cursor, accepted: boolean): Walk => ({
	cursor,
	progressed: walk.progressed || accepted
})

/** Sorting the first run of a collection: from its first item. */
const sortingFrom = (collection: number): Cursor => ({
	pass: "sort-items",
	collection,
	at: 0,
	search: { kind: "grow", sorted: 1 }
})

/**
 * What a walk sorting a run of `collection`'s items does next (Sorting): try the run its search reaches, or, once it
 * has found the longest that sorts, start the next run at that run's last item, and the next collection once fewer
 * than two items are left.
 */
const sortingStep = (
	walk: Walk,
	cursor: Extract<Cursor, { pass: "sort-items" }>,
	collection: Collection,
	best: Parsed<unknown>
): Step => {
	const move = (next: Cursor): Step => ({ kind: "move", walk: walkTo(walk, next, false) })
	const left = collection.bounds.length - 1 - cursor.at
	const searching = (search: Sorting): Cursor => ({ ...cursor, search })
	const found = (sorted: number): Step =>
		move({
			...cursor,
			at: cursor.at + Math.max(1, sorted - 1),
			search: { kind: "grow", sorted: 1 }
		})
	const tried = (run: number, sorts: Sorting, unsorted: Sorting): Step => {
		const values = sortedRun(collection, cursor.at, run)
		if (shortlex(values, values.length, best.tape.values, best.tape.length) === 0) {
			return move(searching(sorts))
		}
		return {
			kind: "propose",
			values,
			after: (accepted) => walkTo(walk, searching(accepted ? sorts : unsorted), accepted)
		}
	}
	if (left < 2) {
		return move(sortingFrom(cursor.collection + 1))
	}
	const search = cursor.search
	switch (search.kind) {
		case "grow": {
			if (search.sorted >= left) {
				return found(left)
			}
			const run = Math.min(2 * search.sorted, left)
			return tried(
				run,
				{ kind: "grow", sorted: run },
				{ kind: "narrow", low: search.sorted, high: run }
			)
		}
		case "narrow": {
			const high = Math.min(search.high, left + 1)
			if (search.low + 1 >= high) {
				return found(search.low)
			}
			const middle = search.low + Math.floor((high - search.low) / 2)
			return tried(
				middle,
				{ kind: "narrow", low: middle, high },
				{ kind: "narrow", low: search.low, high: middle }
			)
		}
	}
}

/** What a walk does next from where it is (Step), as its passes say (Cursor). */
const stepOf = (walk: Walk, best: Parsed<unknown>): Step => {
	const cursor = walk.cursor
	const move = (next: Cursor): Step => ({ kind: "move", walk: walkTo(walk, next, false) })
	const spanBounds = (span: number) =>
		[best.tape.spanStart[span] ?? 0, best.tape.spanEnd[span] ?? 0] as const
	switch (cursor.pass) {
		case "delete-items": {
			if (cursor.cursor < 0) {
				return move({ pass: "delete-spans", span: best.tape.spanLabel.length - 1 })
			}
			return {
				kind: "propose",
				values: withoutItem(Arr.getUnsafe(best.items, cursor.cursor)),
				after: (accepted, now) =>
					walkTo(
						walk,
						{ pass: "delete-items", cursor: Math.min(cursor.cursor, now.items.length) - 1 },
						accepted
					)
			}
		}
		case "delete-spans":
		case "simplify-spans": {
			if (cursor.span < 0) {
				return move(
					cursor.pass === "delete-spans"
						? { pass: "simplify-spans", span: best.tape.spanLabel.length - 1 }
						: sortingFrom(0)
				)
			}
			const [start, end] = spanBounds(cursor.span)
			const next: Cursor = { pass: cursor.pass, span: cursor.span - 1 }
			if (end <= start) {
				return move(next)
			}
			return {
				kind: "propose",
				values:
					cursor.pass === "delete-spans"
						? without(best.tape.values, start, end)
						: simplified(best.tape, start, end),
				after: (accepted) => walkTo(walk, next, accepted)
			}
		}
		case "sort-items":
			return Option.match(Arr.get(best.collections, cursor.collection), {
				onNone: () => move({ pass: "lower-choices", at: 0, search: { kind: "lowest" } }),
				onSome: (collection) => sortingStep(walk, cursor, collection, best)
			})
		case "lower-choices": {
			const at = cursor.at
			const nextDecision: Cursor = { pass: "lower-choices", at: at + 1, search: { kind: "lowest" } }
			if (at >= best.tape.length) {
				return { kind: "round-end", progressed: walk.progressed }
			}
			const lo = best.tape.lo[at] ?? 0
			const value = best.tape.values[at] ?? 0
			const search = cursor.search
			switch (search.kind) {
				case "lowest": {
					if (value === lo) {
						return move(nextDecision)
					}
					return {
						kind: "propose",
						values: replaced(best.tape.values, at, lo),
						after: (accepted) =>
							walkTo(
								walk,
								accepted ? nextDecision : { pass: "lower-choices", at, search: { kind: "below" } },
								accepted
							)
					}
				}
				case "below": {
					if (value - 1 <= lo) {
						return move(nextDecision)
					}
					return {
						kind: "propose",
						values: replaced(best.tape.values, at, value - 1),
						after: (accepted) =>
							walkTo(
								walk,
								accepted
									? {
											pass: "lower-choices",
											at,
											search: { kind: "bisect", low: lo, high: value - 1 }
										}
									: nextDecision,
								accepted
							)
					}
				}
				case "bisect": {
					if (search.low + 1 >= search.high) {
						return move(nextDecision)
					}
					const middle = search.low + Math.floor((search.high - search.low) / 2)
					return {
						kind: "propose",
						values: replaced(best.tape.values, at, middle),
						after: (accepted) =>
							walkTo(
								walk,
								{
									pass: "lower-choices",
									at,
									search: accepted
										? { kind: "bisect", low: search.low, high: middle }
										: { kind: "bisect", low: middle, high: search.high }
								},
								accepted
							)
					}
				}
			}
		}
	}
}

/** A candidate a walk proposed, and where the walk goes once it is judged. */
type Proposed = Readonly<{
	values: Float64Array
	after: (accepted: boolean, best: Parsed<unknown>) => Walk
}>

/** What a walk proposes ahead of its verdicts: the candidates it would propose were none accepted, or its round's end. */
type Ahead =
	| Readonly<{ kind: "proposed"; proposed: Arr.NonEmptyReadonlyArray<Proposed> }>
	| Readonly<{ kind: "round-end"; progressed: boolean }>

/**
 * The next `wide` candidates a walk proposes from where it is, were none of them accepted, passing over what `skipped`
 * holds of (a candidate already judged, or not smaller than the best) and over a repeat among them; or its round's end,
 * when it reaches it before proposing any.
 */
const speculated = (
	walk: Walk,
	best: Parsed<unknown>,
	wide: number,
	skipped: (values: Float64Array) => boolean
): Ahead => {
	const proposed: Array<Proposed> = []
	const seen = new Map<number, Array<Float64Array>>()
	let ahead = walk
	for (;;) {
		const step = stepOf(ahead, best)
		switch (step.kind) {
			case "round-end":
				return Arr.isReadonlyArrayNonEmpty(proposed)
					? { kind: "proposed", proposed }
					: { kind: "round-end", progressed: step.progressed }
			case "move":
				ahead = step.walk
				break
			case "propose": {
				const digest = digestOf(step.values, step.values.length)
				const repeated = Arr.some(
					seen.get(digest) ?? [],
					(known) => shortlex(known, known.length, step.values, step.values.length) === 0
				)
				if (!repeated && !skipped(step.values)) {
					seen.set(digest, [...(seen.get(digest) ?? []), step.values])
					proposed.push({ values: step.values, after: step.after })
				}
				if (Arr.isReadonlyArrayNonEmpty(proposed) && proposed.length >= wide) {
					return { kind: "proposed", proposed }
				}
				ahead = step.after(false, best)
				break
			}
		}
	}
}

/**
 * Shrinks a failing case by editing its tape, pass by pass (Cursor), while judging many candidates at once: from where
 * it is, it proposes the candidates its walk would propose were none of them accepted, up to `width` of them (read
 * before each round of judging), and `judge` judges them together, in parallel, giving back their verdicts in
 * candidate order up to one that fails (it may stop there). The first candidate in candidate order that fails with a
 * tape smaller than the best (in shortlex order, so shrinking always ends and only ever moves toward simpler cases) is
 * accepted once every candidate before it has been judged, and the walk goes on from it; the candidates judged after
 * it are let go. So the case it reaches, and how many candidates it counts, depend on the failing case alone, never on
 * the width. A candidate already judged in this shrink, or not smaller than the best, is passed over unjudged and
 * uncounted: the candidates judged are remembered for this shrink alone, a digest finds them and their values are
 * compared before one is passed over, so a collision never passes over a distinct candidate, and each accepted case
 * forgets those it is not smaller than, none of which could be proposed again. It ends when a round of every pass
 * accepts nothing (`minimal`) or `budget` candidates have been judged, or at the first candidate in candidate order
 * that `judge` could not judge (`unjudged`), uncounted, with the best so far.
 * Each round is judged with how many rounds the budget leaves after it at most (`ahead`: the candidates left past this
 * round's, each round judging one at least; a complete shrink's unbounded), the chain an evaluator orders its queue by
 * (runner/protocol.ts Evaluator). Each case it holds as its best, `failing` first and then each it accepts, it gives
 * `held` as it takes it, so a caller can write out the smallest failing case so far while it shrinks, and a shrink
 * stopped before its end loses nothing it reached.
 */
export const shrinkInOrder = <X, U, R>(
	failing: Failing<X>,
	judge: (
		candidates: Arr.NonEmptyReadonlyArray<Float64Array>,
		ahead: number
	) => Effect.Effect<ReadonlyArray<Judged<X, U>>, never, R>,
	width: Effect.Effect<number, never, R>,
	budget: ShrinkBudget,
	held: (best: Failing<X>) => Effect.Effect<void, never, R>
): Effect.Effect<Ordered<X, U>, never, R> =>
	Effect.gen(function* () {
		let best: Parsed<X> = parsedOf(failing)
		yield* held(failing)
		let walk = roundOf(best)
		let candidates = 0
		const tried = new Map<number, Array<Float64Array>>()
		const seenIn = (seen: ReadonlyMap<number, ReadonlyArray<Float64Array>>, values: Float64Array) =>
			Arr.some(
				seen.get(digestOf(values, values.length)) ?? [],
				(known) => shortlex(known, known.length, values, values.length) === 0
			)
		const remember = (seen: Map<number, Array<Float64Array>>, values: Float64Array) => {
			const digest = digestOf(values, values.length)
			seen.set(digest, [...(seen.get(digest) ?? []), values])
		}
		const belowBest = (values: Float64Array) =>
			shortlex(values, values.length, best.tape.values, best.tape.length) === -1
		const room = () =>
			budget.kind === "bounded" ? budget.candidates - candidates : Number.POSITIVE_INFINITY
		for (;;) {
			if (room() <= 0) {
				return { best: { tape: best.tape, failure: best.failure }, candidates, ended: "budget" }
			}
			const free = yield* width
			const ahead = speculated(
				walk,
				best,
				Num.clamp(free, { minimum: 1, maximum: room() }),
				(values) => seenIn(tried, values) || !belowBest(values)
			)
			if (ahead.kind === "round-end") {
				if (ahead.progressed) {
					walk = roundOf(best)
					continue
				}
				return { best: { tape: best.tape, failure: best.failure }, candidates, ended: "minimal" }
			}
			const proposed = ahead.proposed
			const verdicts = yield* judge(
				Arr.map(proposed, (candidate) => candidate.values),
				Math.max(0, room() - proposed.length)
			)
			for (const [at, candidate] of proposed.entries()) {
				const verdict = Arr.get(verdicts, at)
				if (Option.isNone(verdict)) {
					break
				}
				const judged = verdict.value
				if (judged.kind === "unjudged") {
					return {
						best: { tape: best.tape, failure: best.failure },
						candidates,
						ended: "unjudged",
						why: judged.why
					}
				}
				candidates += 1
				remember(tried, candidate.values)
				const accepted =
					judged.kind === "fails" &&
					shortlex(judged.tape.values, judged.tape.length, best.tape.values, best.tape.length) ===
						-1
				if (accepted) {
					best = parsedOf({ tape: judged.tape, failure: judged.failure })
					yield* held({ tape: best.tape, failure: best.failure })
					for (const [digest, seen] of tried) {
						const below = Arr.filter(seen, belowBest)
						if (Arr.isReadonlyArrayNonEmpty(below)) {
							tried.set(digest, below)
						} else {
							tried.delete(digest)
						}
					}
					walk = candidate.after(true, best)
					break
				}
				walk = candidate.after(false, best)
			}
		}
	})

/**
 * Shrinks a failing attempt by editing its tape, one candidate at a time: shrinkInOrder at width one, `attempt`
 * running each candidate and reporting the tape it really drew, which counts only when it is strictly smaller and
 * still fails. Its passes are shrinkInOrder's one walk, so it proposes the candidates a search's shrink proposes, in
 * their order, and reaches the case it reaches.
 */
export const shrinkAttempt = <X, R>(
	failing: Failing<X>,
	attempt: (values: Float64Array) => Effect.Effect<Attempt<X>, never, R>,
	budget: ShrinkBudget
): Effect.Effect<Shrunk<X>, never, R> =>
	Effect.map(
		shrinkInOrder<X, never, R>(
			failing,
			(candidates) => Effect.forEach(candidates, attempt),
			Effect.succeed(1),
			budget,
			() => Effect.void
		),
		(shrunk): Shrunk<X> => ({
			best: shrunk.best,
			candidates: shrunk.candidates,
			ended: shrunk.ended === "unjudged" ? Fn.absurd<ShrinkEnd>(shrunk.why) : shrunk.ended
		})
	)

/**
 * Shrinks a failing case of a plain generator against a predicate that says whether a value still fails, every
 * candidate generated on one recorder's buffers.
 */
export const shrink = <A, R>(
	generator: Gen<A>,
	failing: Generated<A>,
	stillFails: (value: A) => Effect.Effect<boolean, never, R>,
	budget: ShrinkBudget
): Effect.Effect<Shrunk<A>, never, R> =>
	Effect.suspend(() => {
		const recorded = recorder()
		return shrinkAttempt(
			{ tape: failing.tape, failure: failing.value },
			(values): Effect.Effect<Attempt<A>, never, R> => {
				const candidate = generate(recorded, generator, forcedChooser(values, values.length))
				return Effect.map(stillFails(candidate.value), (fails): Attempt<A> =>
					fails
						? { kind: "fails", tape: candidate.tape, failure: candidate.value }
						: { kind: "holds", tape: candidate.tape }
				)
			},
			budget
		)
	})
