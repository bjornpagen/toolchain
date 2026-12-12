import { Deferred, Effect, Ref, type Scope } from "effect"

/**
 * What a worker keeps of a value it makes once for its life (resources/cluster.ts: its checkout, its family's hold, a
 * member brought up, an owner opened): nothing yet, or an attempt, in flight or succeeded, which every caller awaits. A
 * failed attempt is no state: it empties its cell as it ends, so it answers only the callers that awaited it, and the
 * next caller makes a fresh attempt. A worker whose member's bring-up met the account's manager refusing one transient
 * unit once ("Failed to start transient service unit: Connection timed out") kept that refusal for its life, and 248
 * properties of a grizzle full suite failed on it (fullsuite-2520fefb7a4d, 2026-12-11), every later need of the worker
 * answered the one failed attempt's failure.
 */
type Cell<A, E> =
	| Readonly<{ kind: "empty" }>
	| Readonly<{ kind: "attempted"; attempt: Deferred.Deferred<A, E> }>

const empty: Cell<never, never> = { kind: "empty" }

/** The attempt a caller awaits, and whether this caller begins it. */
type Taken<A, E> = Readonly<{ attempt: Deferred.Deferred<A, E>; begins: boolean }>

/**
 * `make`, made once it succeeds: the first caller begins an attempt, on a fiber of `scope` (the worker's), so no caller's
 * end or interruption cuts it short for the others; every caller while it runs awaits it; once one succeeds every later
 * caller gets its value without a new one. An attempt that fails (or is interrupted, as `scope` closes) empties the
 * cell before its callers hear of it, so each caller begins at most one attempt and a failure answers only the callers
 * that awaited the attempt that met it. The cell's taking and its attempt's fork are one uninterruptible step, so no
 * cell is left awaiting an attempt no fiber runs.
 */
export const keptOnceMade = <A, E, R>(
	make: Effect.Effect<A, E, R>,
	scope: Scope.Scope
): Effect.Effect<A, E, R> => {
	const cell = Ref.makeUnsafe<Cell<A, E>>(empty)
	const begun = (attempt: Deferred.Deferred<A, E>) =>
		make.pipe(
			Effect.onError(() =>
				Ref.update(cell, (now) =>
					now.kind === "attempted" && now.attempt === attempt ? empty : now
				)
			),
			Deferred.into(attempt),
			Effect.forkIn(scope)
		)
	return Ref.modify(cell, (now): readonly [Taken<A, E>, Cell<A, E>] => {
		if (now.kind === "attempted") {
			return [{ attempt: now.attempt, begins: false }, now]
		}
		const attempt = Deferred.makeUnsafe<A, E>()
		return [
			{ attempt, begins: true },
			{ kind: "attempted", attempt }
		]
	}).pipe(
		Effect.tap(({ attempt, begins }) => (begins ? begun(attempt) : Effect.void)),
		Effect.uninterruptible,
		Effect.flatMap(({ attempt }) => Deferred.await(attempt))
	)
}

/**
 * `make` of each input, made once it succeeds for the input's key (`keyOf`, keptOnceMade, on `scope`): a cell for each key asked,
 * made as it is first asked, by the input that asked it.
 */
export const keptByKey = <I, A, E, R>(
	keyOf: (input: I) => string | number,
	make: (input: I) => Effect.Effect<A, E, R>,
	scope: Scope.Scope
): ((input: I) => Effect.Effect<A, E, R>) => {
	const cells = new Map<string | number, Effect.Effect<A, E, R>>()
	return (input) =>
		Effect.suspend(() => {
			const key = keyOf(input)
			const kept = cells.get(key)
			if (kept !== undefined) {
				return kept
			}
			const made = keptOnceMade(make(input), scope)
			cells.set(key, made)
			return made
		})
}
