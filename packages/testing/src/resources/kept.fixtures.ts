import { Array as Arr, Deferred, Effect, Fiber, Number as Num, Option, Ref, Result } from "effect"
import { array, boolean, finite } from "#gen.ts"
import { keptOnceMade } from "#resources/kept.ts"

/**
 * What kept.test.ts drives: a value kept once made (kept.ts keptOnceMade) asked by two callers at once, round after
 * round, its attempts' outcomes drawn: whether each attempt the cell makes succeeds, in the order it makes them (one
 * past the last drawn succeeds). An attempt holds until both callers of its round are waiting, so the two share it.
 */

/** Whether each attempt succeeds, in order: one to four of them. */
export const outcomes = finite(array(boolean, { min: 1, max: 4 }))

/** What one caller heard: the attempt whose value it got, or the attempt whose failure it got. */
type Heard = Readonly<{ kind: "made" | "failed"; attempt: number }>

/** What a round's two callers heard, and how many attempts the cell had made once both had. */
type Round = Readonly<{ heard: readonly [Heard, Heard]; attempts: number }>

/** What each round of two callers at once should hear: the first success's value once one has been made, else a fresh attempt's outcome. */
export const expectedRounds = (drawn: ReadonlyArray<boolean>): ReadonlyArray<Round> => {
	const succeeding = Arr.append(drawn, true)
	const firstMade = Option.getOrElse(
		Arr.findFirstIndex(succeeding, (made) => made),
		() => drawn.length
	)
	return Arr.map(succeeding, (_, round) => {
		const attempt = Math.min(round, firstMade)
		const one: Heard = { kind: attempt === firstMade ? "made" : "failed", attempt }
		return { heard: [one, one], attempts: attempt + 1 }
	})
}

/** The rounds as two callers at once heard them, one more round than `drawn` holds. */
export const askedRounds = (drawn: ReadonlyArray<boolean>) =>
	Effect.gen(function* () {
		const made = yield* Ref.make(0)
		const firstGate = yield* Deferred.make<void>()
		const gate = yield* Ref.make(firstGate)
		const scope = yield* Effect.scope
		const kept = keptOnceMade(
			Effect.gen(function* () {
				const attempt = yield* Ref.getAndUpdate(made, Num.increment)
				const opened = yield* Ref.get(gate)
				yield* Deferred.await(opened)
				const succeeds = Option.getOrElse(Arr.get(drawn, attempt), () => true)
				return succeeds ? attempt : yield* Effect.fail(attempt)
			}),
			scope
		)
		const heardOf = (answer: Result.Result<number, number>): Heard =>
			Result.isSuccess(answer)
				? { kind: "made", attempt: answer.success }
				: { kind: "failed", attempt: answer.failure }
		const asked = kept.pipe(Effect.result, Effect.forkChild)
		const rounds: ReadonlyArray<Round> = yield* Effect.forEach(
			Array.from({ length: drawn.length + 1 }, (_, round) => round),
			() =>
				Effect.gen(function* () {
					const opened = yield* Deferred.make<void>()
					yield* Ref.set(gate, opened)
					const first = yield* asked
					const second = yield* asked
					yield* Effect.yieldNow
					yield* Effect.yieldNow
					yield* Deferred.succeed(opened, undefined)
					const one = yield* Fiber.join(first)
					const other = yield* Fiber.join(second)
					const attempts = yield* Ref.get(made)
					const round: Round = { heard: [heardOf(one), heardOf(other)], attempts }
					return round
				})
		)
		return rounds
	}).pipe(Effect.scoped)
