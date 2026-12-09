import { Array as Arr, Effect, Exit, Fiber, Formatter, Option, Order, Schema, Struct } from "effect"
import { array, type Gen, int, shuffled } from "#gen.ts"
import type { Aimed, Case, CheckContext, ExploreSpec, Needs, Resources, Space } from "#property.ts"
import { searchStarted } from "#searches.ts"
import type { Observed } from "#source.ts"

/**
 * The sessions of an interleaving, keyed by name: each runs its moves in order, and starts only once the session it
 * names `after` is done. The names are the record's keys, so a session that names one that does not exist is a type
 * error.
 */
export type Sessions<S extends string, M> = {
	readonly [K in S]: Readonly<{ moves: Arr.NonEmptyReadonlyArray<M>; after: Option.Option<S> }>
}

/**
 * What an interleaving explores: its sessions; groups of sessions that share one lane and so never have moves in
 * flight at once (a pooled connection, a wait no lock shows); and the query that reads the system's final state, if
 * the judgment needs one. It has no name of its own: what names it is the property whose case it is.
 */
export type Interleave<S extends string, M, Q> = Readonly<{
	sessions: Sessions<S, M>
	exclusive: ReadonlyArray<Arr.NonEmptyReadonlyArray<S>>
	state: Option.Option<Q>
}>

/** How the engine reads an ended move: its outcome's key, which `seen` shows, and whether it ends its session. */
export type Classified = Readonly<{ key: string; session: "continues" | "ends" }>

/**
 * What the engine asks of the system under test. Everything particular to it lives here: how a move runs, how a
 * waiting move is seen and who it waits on, when the system has decided every wait it will decide, what an outcome
 * means, and which moves commute.
 * - `reset` puts the system in its initial state before each run;
 * - `run` runs one move to its end; it never fails, a failure being an outcome, and interrupting it cancels the move;
 * - `waitOf` completes once the driver sees a move in flight waiting, with the schedule's sessions it waits on and what
 *   the driver saw of the wait (PostgreSQL's lock and mode), and never completes for a move the driver never sees
 *   waiting (`Effect.never` for a driver that sees no waits). The engine races it against the move's own end, so it
 *   waits on one of the two and never asks again while the move runs: a driver that can only observe a wait, never be
 *   told of one, observes it inside its `waitOf`, at the pace its observation allows;
 * - `quiesce` returns only once the system has decided every wait it will decide on its own (PostgreSQL's deadlock
 *   check, which runs `deadlock_timeout` after a wait begins), so its choices repeat; the engine never infers that from
 *   time;
 * - `outcome` reads how a move ended, with its outcome or cancelled where it waited, as `seen` shows it and as ending
 *   its session or not;
 * - `release` ends whatever a session still holds once it will run no more moves (its open transaction, by a
 *   ROLLBACK), and does nothing for a session that holds nothing. The engine releases every session a run started,
 *   exactly once: at once when a failed move ends it before its last move, so the sessions waiting on it go on, and
 *   otherwise when the run's decisions end, however they end (finished, pruned, stopped, failed or interrupted), every
 *   such session at once, after the run's moves in flight are interrupted and before its state is read and it is
 *   judged. So no run leaves a session open for the next reset or the state's read to wait on, whatever a driver
 *   forgets, and one session's release queued behind its own cancelled statement ends once another's frees the lock
 *   it waits on. It never fails: a session that cannot be released is a defect;
 * - `commute` says whether two moves issued in either order are the same execution;
 * - `onWait` says whether a move seen waiting is left to wait or cancelled;
 * - `read` answers a query from outside every session, for a script's reads and the final state, which it reads once
 *   every session the run started is released, and never for a run `every` prunes.
 *
 * It is an interface, so a driver's type keeps its arguments: property.interleave reads the types of the runs its judge
 * reads from the driver the property builds.
 */
export interface Driver<S extends string, M, O, Q, A, W, E, R> {
	readonly reset: Effect.Effect<void, E, R>
	readonly run: (session: S, move: M) => Effect.Effect<O, never, R>
	readonly waitOf: (session: S, move: M) => Effect.Effect<Wait<S, W>, E, R>
	readonly quiesce: (waiting: ReadonlyArray<S>) => Effect.Effect<void, E, R>
	readonly outcome: (move: M, ended: Ended<O>) => Classified
	readonly release: (session: S) => Effect.Effect<void, never, R>
	readonly commute: (first: M, second: M) => boolean
	readonly onWait: (move: M) => "wait" | "interrupt"
	readonly read: (query: Q) => Effect.Effect<A, E, R>
}

/** One decision of a schedule: issue a session's next move, require its last move to have ended, or read. */
export type Choice<S extends string, Q> =
	| Readonly<{ kind: "move"; session: S }>
	| Readonly<{ kind: "join"; session: S }>
	| Readonly<{ kind: "read"; query: Q }>

/**
 * Where a run records what the system decided: a case's tape, or a recording's. A property's Case is one, so a PCT
 * schedule drawn in its space runs on it.
 */
export type Observer = Readonly<{ observe: (decided: string) => Observed }>

/** Where a schedule's decisions come from when they are drawn: a tape, and its record of what the system decided. A
 * harness's DrawingCase is one. */
export type Nature = Observer & Readonly<{ draw: <X>(generator: Gen<X>) => X }>

/**
 * A PCT schedule: the sessions from the highest priority down, and the moves (counted from one) after which the moving
 * session drops below every other.
 */
export type PctSchedule<S extends string> = Readonly<{
	priorities: Arr.NonEmptyReadonlyArray<S>
	changes: ReadonlyArray<number>
}>

/** Whether `every` prunes orders that differ only in commuting moves, or runs them all. */
export type Reduction = "sleep-sets" | "none"

/**
 * How decisions are made:
 * - `every` runs every distinct order, as a stateless depth-first search whose tree branches on what the system showed
 *   after each decision, so nature's choices are explored rather than replayed; sleep sets prune orders that differ
 *   only in commuting moves; the runner's case deadline is its one runaway guard;
 * - `pct` runs the highest-priority session that can move, by a schedule of priorities and change points drawn before
 *   the run (pctSchedule), recording on its observer what the system decided;
 * - `drawn` draws each decision from the case's tape, so a schedule replays from its token, shrinks like any value and
 *   is mutated by a fuzz run;
 * - `script` makes the decisions it lists.
 */
export type Strategy<S extends string, Q> =
	| Readonly<{ kind: "every"; reduction: Reduction }>
	| Readonly<{ kind: "pct"; schedule: PctSchedule<S>; nature: Observer }>
	| Readonly<{ kind: "drawn"; nature: Nature }>
	| Readonly<{ kind: "script"; choices: ReadonlyArray<Choice<S, Q>> }>

/** A move seen waiting: the schedule's sessions it waits on, and what the driver saw of the wait. */
export type Wait<S extends string, W> = Readonly<{ on: Arr.NonEmptyReadonlyArray<S>; detail: W }>

/** What settled a move in flight first: its end, or its driver seeing it waiting. */
type Settling<S extends string, O, W> =
	| Readonly<{ kind: "ended"; settled: Exit.Exit<O> }>
	| Readonly<{ kind: "waiting"; seen: Wait<S, W> }>

/** How an issued move ended: with its outcome, or cancelled where it was seen waiting. */
export type Ended<O> = Readonly<{ kind: "ended"; outcome: O }> | Readonly<{ kind: "cancelled" }>

/** How an issued move ended, and the key its driver gave that ending. */
export type MoveResult<O> = Readonly<{ ended: Ended<O>; key: string }>

/**
 * One issued move: its session and place there, when it was issued and ended on the run's event clock (which counts
 * issues and endings, never time), the first wait it was seen in and when, and how it ended, if it did.
 */
export type MoveRecord<S extends string, M, O, W> = Readonly<{
	session: S
	index: number
	move: M
	issued: number
	ended: Option.Option<number>
	waited: Option.Option<Readonly<{ wait: Wait<S, W>; at: number }>>
	result: Option.Option<MoveResult<O>>
}>

/**
 * A deadlock broken in a run: a cycle of waits the engine saw standing among the moves in flight, which the system broke
 * while the engine settled their waits (driver `quiesce`, where PostgreSQL's deadlock check runs), or, standing after
 * that, the first of its moves to end broke. The cycle is in the order its sessions began to wait, with the sessions
 * that could move meanwhile, and whom the system aborted, if it aborted anyone rather than granting a lock.
 */
export type Deadlock<S extends string> = Readonly<{
	cycle: Arr.NonEmptyReadonlyArray<S>
	runnable: ReadonlyArray<S>
	victim: Option.Option<S>
}>

/** A read a script made, and when. */
export type Read<Q, A> = Readonly<{ query: Q; value: A; at: number }>

/**
 * One decision as made: what the system showed (who can move, who waits on whom, and the outcome key of every move that
 * has ended, so a move that ended otherwise is another sight, whether or not it ended its session), who could move, and
 * the choice.
 */
export type Decision<S extends string, Q> = Readonly<{
	seen: string
	runnable: ReadonlyArray<S>
	choice: Choice<S, Q>
}>

/**
 * Whether a run followed the tape it replayed: as taped; branched, when `every`'s planned order met a state nature had
 * not shown before; or diverged, when a replayed tape recorded another observation at a decision. A divergence where
 * one move was in flight is the system's own nondeterminism, a finding; one where several were is nature choosing.
 */
export type Replay =
	| Readonly<{ kind: "as-taped" }>
	| Readonly<{ kind: "branched"; at: number }>
	| Readonly<{ kind: "diverged"; at: number; nature: "chose" | "had no choice" }>

/**
 * How a judged run ended: every session done, or a script's decision that could not be made. A run `every` prunes,
 * where every session that could move was asleep so the rest of it is equivalent to one already judged, stops unjudged
 * and is never an Interleaving.
 */
export type Ending<S extends string, Q> =
	| Readonly<{ kind: "finished" }>
	| Readonly<{ kind: "stopped"; at: number; choice: Choice<S, Q>; why: string }>

/** How a session ended: done, ended early by a failed move's outcome, or left unfinished by a stopped script. */
export type SessionEnd =
	| Readonly<{ kind: "done" }>
	| Readonly<{ kind: "ended"; key: string }>
	| Readonly<{ kind: "unfinished" }>

/** One run of an interleaving, everything a judgment reads. */
export type Interleaving<S extends string, M, O, Q, A, W> = Readonly<{
	order: ReadonlyArray<MoveRecord<S, M, O, W>>
	sessions: ReadonlyMap<S, SessionEnd>
	state: Option.Option<A>
	deadlocks: ReadonlyArray<Deadlock<S>>
	reads: ReadonlyArray<Read<Q, A>>
	tape: ReadonlyArray<Decision<S, Q>>
	replay: Replay
	ending: Ending<S, Q>
}>

/**
 * What an exploration ran: the runs it judged, those it pruned as equivalent to one judged, and how many judged runs
 * saw a wait, a branch of nature's, a divergence and a deadlock.
 */
export type InterleavingReport = Readonly<{
	interleavings: number
	pruned: number
	blocked: number
	branched: number
	diverged: number
	deadlocked: number
}>

/** Sessions whose `after`s form a cycle, so none of them could ever start. */
export class AfterCycle extends Schema.TaggedError<AfterCycle, { readonly brand: unique symbol }>()(
	"AfterCycle",
	{ cycle: Schema.Array(Schema.String), message: Schema.String }
) {}

/** A run that stalled with every session waiting on no cycle: the engine's own failure. A run the judgment refuses fails
 * with the judge's refusal instead (interleave). */
export class InterleavingFailed extends Schema.TaggedError<
	InterleavingFailed,
	{ readonly brand: unique symbol }
>()("InterleavingFailed", { message: Schema.String }) {}

/**
 * A PCT schedule over `sessions`: a priority order and up to `depth - 1` change points among `moves` moves, each drawn
 * with equal chance, as PCT's bound requires. It shrinks toward the sessions' own order with no change points.
 */
export const pctSchedule = <S extends string>(
	sessions: Arr.NonEmptyReadonlyArray<S>,
	depth: number,
	moves: number
): Gen<PctSchedule<S>> => {
	const order = shuffled(sessions, { min: sessions.length, max: sessions.length })
	const changes = array(int(1, moves), { min: 0, max: Math.max(0, depth - 1) })
	return (source) => {
		const [first = Arr.headNonEmpty(sessions), ...rest] = source.draw(order)
		return { priorities: [first, ...rest], changes: source.draw(changes) }
	}
}

/** How many moves an interleaving's sessions make when every move runs: PCT's k. */
export const movesOf = <S extends string, M>(sessions: Sessions<S, M>): number =>
	Arr.reduce(Struct.keys(sessions), 0, (total, name) => total + sessions[name].moves.length)

/**
 * A node of `every`'s tree: the sessions it has tried, those whose move it issued was seen waiting, the sessions asleep
 * there, and its children by the choice taken and what the system showed next, as the number its search gave that
 * sight when it first saw it.
 */
type Node<S extends string> = {
	readonly explored: Set<S>
	readonly waited: Set<S>
	readonly sleep: ReadonlySet<S>
	readonly children: Map<S, Map<number, Node<S>>>
}

const nodeOf = <S extends string>(sleep: ReadonlySet<S>): Node<S> => ({
	explored: new Set(),
	waited: new Set(),
	sleep,
	children: new Map()
})

/** A decision `every` made on one run's path: its node, who could move, who was asleep then, and the choice. */
type Point<S extends string> = Readonly<{
	node: Node<S>
	runnable: ReadonlyArray<S>
	asleep: ReadonlySet<S>
	taken: S
}>

/** The order `every` replays next: the choices up to a decision point, then an alternative at its node. */
type Plan<S extends string> = Readonly<{
	prefix: ReadonlyArray<S>
	target: Option.Option<Readonly<{ node: Node<S>; alternative: S }>>
}>

type Pending<S extends string, M, O, W> = {
	readonly session: S
	readonly index: number
	readonly move: M
	readonly fiber: Fiber.Fiber<O>
	readonly record: Recorded<S, M, O, W>
	readonly issuedAt: Option.Option<Node<S>>
	waiting: Option.Option<Wait<S, W>>
}

type Recorded<S extends string, M, O, W> = {
	-readonly [K in keyof MoveRecord<S, M, O, W>]: MoveRecord<S, M, O, W>[K]
}

/** The first cycle in a wait-for graph, in the order its sessions wait on each other. */
const cycleOf = <S extends string>(
	waits: ReadonlyMap<S, ReadonlyArray<S>>
): Option.Option<Arr.NonEmptyReadonlyArray<S>> => {
	for (const start of waits.keys()) {
		const path: Array<S> = []
		let current: Option.Option<S> = Option.some(start)
		while (Option.isSome(current) && !Arr.contains(path, current.value)) {
			path.push(current.value)
			current = Arr.findFirst(waits.get(current.value) ?? [], (holder) => waits.has(holder))
		}
		if (Option.isSome(current)) {
			const cycle = Arr.dropWhile(path, (session) => session !== current.value)
			if (Arr.isReadonlyArrayNonEmpty(cycle)) {
				return Option.some(cycle)
			}
		}
	}
	return Option.none()
}

/** The sessions whose `after`s form a cycle, if any do. */
const afterCycleOf = <S extends string, M>(sessions: Sessions<S, M>) =>
	cycleOf(
		new Map(
			Arr.map(
				Struct.keys(sessions),
				(name) => [name, Option.toArray(sessions[name].after)] as const
			)
		)
	)

const describeChoice = <S extends string, Q>(choice: Choice<S, Q>): string =>
	choice.kind === "read"
		? `read ${Formatter.format(choice.query)}`
		: `${choice.kind} ${choice.session}`

const describeEnding = <S extends string, Q>(ending: Ending<S, Q>): string => {
	switch (ending.kind) {
		case "finished":
			return "finished"
		case "stopped":
			return `stopped at decision ${ending.at}, ${describeChoice(ending.choice)}: ${ending.why}`
	}
}

const describeEnd = (end: SessionEnd): string =>
	end.kind === "ended" ? `ended ${end.key}` : end.kind

/** A run as a reader needs it: how it ended, each session's end, the state, the replay and the decisions in order. */
export const describeRun = <S extends string, M, O, Q, A, W>(
	run: Interleaving<S, M, O, Q, A, W>
): string =>
	Arr.join(
		[
			`run ${describeEnding(run.ending)}`,
			`sessions: ${Arr.join(
				Arr.map([...run.sessions], ([session, end]) => `${session} ${describeEnd(end)}`),
				", "
			)}`,
			...Option.match(run.state, {
				onNone: () => [],
				onSome: (state) => [`state: ${Formatter.format(state)}`]
			}),
			...(run.replay.kind === "as-taped"
				? []
				: run.replay.kind === "branched"
					? [`branched from its tape at decision ${run.replay.at}`]
					: [
							`nature decided otherwise at decision ${run.replay.at}${run.replay.nature === "had no choice" ? ", where one move was in flight: the system is not deterministic" : ""}`
						]),
			`schedule: ${Arr.join(
				Arr.map(run.tape, (decision) => describeChoice(decision.choice)),
				" | "
			)}`,
			`replay: ${Formatter.format(Arr.map(run.tape, (decision) => decision.choice))}`
		],
		"\n"
	)

/**
 * What one run holds while it runs, which its end reads however the run ends: its moves in flight, the sessions it
 * started, and those already released.
 */
type Live<S extends string, M, O, W> = Readonly<{
	pending: Map<S, Pending<S, M, O, W>>
	started: Set<S>
	released: Set<S>
}>

/**
 * Explores the interleavings of a set of sessions on the system a driver runs, judging every run, and fails with the
 * first refusal of its judgment, the judge's own typed failure as it gave it: the judge reads the run, so its refusal
 * carries what a report needs of it (describeRun), and a caller tells one refusal from another by its type, never by
 * its prose.
 *
 * Every run resets the system, then loops: it settles every move in flight (each ends, or is seen waiting), lets the
 * system decide every wait it will decide, breaks any deadlock the waits form, and makes the next decision among the
 * sessions that can move. A session can move when it is not done, has no move in flight, the session it waits `after`
 * is done, and no session of its lane has a move in flight. Nothing sleeps and nothing is judged by time: the driver's
 * observations of waits and its quiescence are the only clocks, and a run is bounded by the runner's case deadline. A
 * session seen waiting is not moved again until its move ends, so orders that differ only in where its later moves go
 * are one execution and run once. A defect or an interruption of a move ends the run as a defect, never as an outcome.
 * However a run ends, every session it started is released before its state is read and before the next run's reset
 * (Driver's `release`). Its start is counted as a search's (searchStarted), whatever its strategy, so the test that
 * runs it is a search.
 */
export const interleave = <S extends string, M, O, Q, A, W, E, R, F, RJ>(
	driver: Driver<S, M, O, Q, A, W, E, R>,
	spec: Interleave<S, M, Q>,
	strategy: Strategy<S, Q>,
	judge: (run: Interleaving<S, M, O, Q, A, W>) => Effect.Effect<void, F, RJ>
): Effect.Effect<InterleavingReport, E | F | AfterCycle | InterleavingFailed, R | RJ> =>
	Effect.gen(function* () {
		yield* searchStarted
		const names = Struct.keys(spec.sessions)
		const cyclic = afterCycleOf(spec.sessions)
		if (Option.isSome(cyclic)) {
			return yield* AfterCycle.make({
				cycle: cyclic.value,
				message: `${Arr.join(cyclic.value, ", ")} each start after another of them, so none can start`
			})
		}
		const movesAt = (session: S, index: number): M =>
			Arr.getUnsafe(spec.sessions[session].moves, index)
		const lastIndexOf = (session: S): number => spec.sessions[session].moves.length - 1

		const root = nodeOf<S>(new Set())
		const sights = new Map<string, number>()
		const sightOf = (seen: string): number => {
			const known = sights.get(seen)
			if (known !== undefined) {
				return known
			}
			sights.set(seen, sights.size)
			return sights.size - 1
		}

		const runOnce = (plan: Plan<S>, live: Live<S, M, O, W>) => {
			const pending = live.pending
			const release = (session: S) =>
				Effect.suspend(() => {
					live.released.add(session)
					return driver.release(session)
				})
			return Effect.gen(function* () {
				yield* driver.reset
				const next = new Map<S, number>()
				const done = new Set<S>()
				const ends = new Map<S, SessionEnd>()
				const outcomes = new Map<S, Array<string>>()
				const woken = new Set<S>()
				const order: Array<Recorded<S, M, O, W>> = []
				const deadlocks: Array<Deadlock<S>> = []
				const reads: Array<Read<Q, A>> = []
				const tape: Array<Decision<S, Q>> = []
				const path: Array<Point<S>> = []
				const priorities = new Map<S, number>()
				let clock = 0
				let moves = 0
				let inFlight = 0
				let replay: Replay = { kind: "as-taped" }
				let ending: Ending<S, Q> = { kind: "finished" }
				let childSleep: ReadonlySet<S> = new Set()

				if (strategy.kind === "pct") {
					const top = strategy.schedule.priorities.length + strategy.schedule.changes.length
					Arr.forEach(strategy.schedule.priorities, (session, rank) =>
						priorities.set(session, top - rank)
					)
				}

				const finish = (pendingMove: Pending<S, M, O, W>, how: Ended<O>) =>
					Effect.gen(function* () {
						clock += 1
						const classified = driver.outcome(pendingMove.move, how)
						pendingMove.record.ended = Option.some(clock)
						pendingMove.record.result = Option.some({ ended: how, key: classified.key })
						outcomes.set(pendingMove.session, [
							...(outcomes.get(pendingMove.session) ?? []),
							classified.key
						])
						pending.delete(pendingMove.session)
						if (Option.isSome(pendingMove.waiting)) {
							woken.add(pendingMove.session)
						}
						if (classified.session === "ends") {
							ends.set(pendingMove.session, { kind: "ended", key: classified.key })
							done.add(pendingMove.session)
							if (pendingMove.index < lastIndexOf(pendingMove.session)) {
								yield* release(pendingMove.session)
							}
							return
						}
						next.set(pendingMove.session, pendingMove.index + 1)
						if (pendingMove.index === lastIndexOf(pendingMove.session)) {
							ends.set(pendingMove.session, { kind: "done" })
							done.add(pendingMove.session)
						}
					})

				const ended = (pendingMove: Pending<S, M, O, W>, exit: Exit.Exit<O>) =>
					Exit.isSuccess(exit)
						? finish(pendingMove, { kind: "ended", outcome: exit.value })
						: Effect.failCause(exit.cause)

				/**
				 * A move seen waiting: its wait recorded, and, where its driver cancels a waiting move, the move cancelled (true:
				 * it settled); otherwise left to wait (false). A move that ended as it was seen waiting settles as ended.
				 */
				const seenWaiting = (pendingMove: Pending<S, M, O, W>, seen: Wait<S, W>) =>
					Effect.gen(function* () {
						const settledExit = pendingMove.fiber.pollUnsafe()
						if (settledExit !== undefined) {
							return yield* Effect.as(ended(pendingMove, settledExit), true)
						}
						pendingMove.waiting = Option.some(seen)
						Option.map(pendingMove.issuedAt, (node) => node.waited.add(pendingMove.session))
						if (Option.isNone(pendingMove.record.waited)) {
							pendingMove.record.waited = Option.some({ wait: seen, at: clock })
						}
						if (driver.onWait(pendingMove.move) === "interrupt") {
							yield* Fiber.interrupt(pendingMove.fiber)
							yield* finish(pendingMove, { kind: "cancelled" })
							return true
						}
						return false
					})

				/**
				 * Waits for a move in flight to settle: it ends (true), or its driver sees it waiting (seenWaiting). The engine
				 * waits on whichever comes first, the move's end or the driver's word, and asks nothing while it waits; a move
				 * that has already ended settles as ended, whatever its driver would say.
				 */
				const watch = (pendingMove: Pending<S, M, O, W>) =>
					Effect.suspend(() => {
						const exit = pendingMove.fiber.pollUnsafe()
						return exit !== undefined
							? Effect.as(ended(pendingMove, exit), true)
							: pendingMove.fiber.pipe(
									Fiber.await,
									Effect.map((settled): Settling<S, O, W> => ({
										kind: "ended",
										settled
									})),
									Effect.raceFirst(
										Effect.map(
											driver.waitOf(pendingMove.session, pendingMove.move),
											(seen): Settling<S, O, W> => ({ kind: "waiting", seen })
										)
									),
									Effect.flatMap((first) =>
										first.kind === "ended"
											? Effect.as(ended(pendingMove, first.settled), true)
											: seenWaiting(pendingMove, first.seen)
									)
								)
					})

				const settleAll = Effect.gen(function* () {
					let progressed = true
					while (progressed) {
						progressed = false
						for (const name of names) {
							const pendingMove = pending.get(name)
							if (pendingMove !== undefined && (yield* watch(pendingMove))) {
								progressed = true
							}
						}
						if (pending.size > 0) {
							const standing = Option.map(cycleOf(waitsNow()), (cycle) => ({
								cycle: Arr.sort(cycle, Order.mapInput(Order.Number, waitStart)),
								waiting: Arr.flatMap(cycle, (session) =>
									Option.toArray(Option.fromNullishOr(pending.get(session)))
								),
								runnable: runnableNow()
							}))
							yield* driver.quiesce(Arr.filter(names, (name) => pending.has(name)))
							for (const name of names) {
								const pendingMove = pending.get(name)
								const exit = pendingMove?.fiber.pollUnsafe()
								if (pendingMove !== undefined && exit !== undefined) {
									yield* ended(pendingMove, exit)
									progressed = true
								}
							}
							if (Option.isSome(standing)) {
								const { cycle, waiting, runnable } = standing.value
								const broken = Arr.filter(waiting, (move) => pending.get(move.session) !== move)
								if (Arr.isReadonlyArrayNonEmpty(broken)) {
									deadlocks.push({
										cycle,
										runnable,
										victim: Arr.findFirst(
											cycle,
											(session) =>
												Arr.some(broken, (move) => move.session === session) &&
												ends.get(session)?.kind === "ended"
										)
									})
								}
							}
						}
					}
				})

				const startable = (session: S) =>
					Option.match(spec.sessions[session].after, {
						onNone: () => true,
						onSome: (after) => done.has(after)
					})
				const laneFree = (session: S) =>
					!Arr.some(
						spec.exclusive,
						(lane) =>
							Arr.contains(lane, session) &&
							Arr.some(lane, (other) => other !== session && pending.has(other))
					)
				const runnableNow = () =>
					Arr.filter(
						names,
						(session) =>
							!done.has(session) && !pending.has(session) && startable(session) && laneFree(session)
					)

				const waitingOf = (session: S) =>
					Option.flatMap(Option.fromNullishOr(pending.get(session)), (move) => move.waiting)

				/** The wait-for graph of the moves in flight seen waiting: each session and the sessions it waits on. */
				const waitsNow = () =>
					new Map(
						Arr.flatMap(names, (name) =>
							waitingOf(name).pipe(
								Option.map((wait) => [name, wait.on] as const),
								Option.toArray
							)
						)
					)

				/** When a session's move in flight was first seen waiting, on the run's event clock. */
				const waitStart = (session: S) =>
					Option.fromNullishOr(pending.get(session)).pipe(
						Option.flatMap((move) => move.record.waited),
						Option.match({ onNone: () => Number.POSITIVE_INFINITY, onSome: (waited) => waited.at })
					)

				const seenNow = (runnable: ReadonlyArray<S>) =>
					Arr.join(
						[
							`runnable ${Arr.join(runnable, ",")}`,
							`waiting ${Arr.join(
								Arr.flatMap(names, (name) =>
									waitingOf(name).pipe(
										Option.map((wait) => `${name}<${Arr.join(wait.on, "+")}`),
										Option.toArray
									)
								),
								","
							)}`,
							`outcomes ${Arr.join(
								Arr.flatMap(names, (name) =>
									Option.fromNullishOr(outcomes.get(name)).pipe(
										Option.map((keys) => `${name}:${Arr.join(keys, "/")}`),
										Option.toArray
									)
								),
								","
							)}`
						],
						"; "
					)

				const issue = (session: S) =>
					Effect.gen(function* () {
						const index = next.get(session) ?? 0
						const move = movesAt(session, index)
						clock += 1
						const record: Recorded<S, M, O, W> = {
							session,
							index,
							move,
							issued: clock,
							ended: Option.none(),
							waited: Option.none(),
							result: Option.none()
						}
						order.push(record)
						live.started.add(session)
						const fiber = yield* Effect.forkChild(driver.run(session, move))
						pending.set(session, {
							session,
							index,
							move,
							fiber,
							record,
							issuedAt: Option.map(Arr.last(path), (point) => point.node),
							waiting: Option.none()
						})
						inFlight = pending.size
						moves += 1
						if (strategy.kind === "pct") {
							const change = strategy.schedule.changes.indexOf(moves)
							if (change >= 0) {
								priorities.set(session, change - strategy.schedule.changes.length)
							}
						}
					})

				const nextMoveOf = (session: S) => movesAt(session, next.get(session) ?? 0)

				const breakDeadlock = (cycle: Arr.NonEmptyReadonlyArray<S>, runnable: ReadonlyArray<S>) =>
					Effect.gen(function* () {
						const ordered = Arr.sort(cycle, Order.mapInput(Order.Number, waitStart))
						const waiting = Arr.flatMap(cycle, (session) =>
							Option.toArray(Option.fromNullishOr(pending.get(session)))
						)
						const first = yield* Effect.raceAll(
							Arr.map(waiting, (pendingMove) =>
								pendingMove.fiber.pipe(
									Fiber.await,
									Effect.map((exit) => [pendingMove, exit] as const)
								)
							)
						)
						const [pendingMove, exit] = first
						yield* ended(pendingMove, exit)
						const end = ends.get(pendingMove.session)
						deadlocks.push({
							cycle: ordered,
							runnable,
							victim: end?.kind === "ended" ? Option.some(pendingMove.session) : Option.none()
						})
					})

				const everyChoice = (
					depth: number,
					runnable: Arr.NonEmptyReadonlyArray<S>,
					seen: string
				): Option.Option<S> => {
					const resolved = Option.match(Arr.get(path, depth - 1), {
						onNone: () => root,
						onSome: (point) => {
							const byChoice = point.node.children.get(point.taken) ?? new Map<number, Node<S>>()
							point.node.children.set(point.taken, byChoice)
							const sight = sightOf(seen)
							const existing = byChoice.get(sight)
							if (existing !== undefined) {
								return existing
							}
							const replaying = depth < plan.prefix.length
							const created = nodeOf<S>(replaying ? new Set() : childSleep)
							byChoice.set(sight, created)
							if (replaying && replay.kind === "as-taped") {
								replay = { kind: "branched", at: depth }
								Option.map(plan.target, (target) => target.node.explored.add(target.alternative))
							}
							return created
						}
					})
					const asleep = new Set(Arr.filter([...resolved.sleep], (session) => !woken.has(session)))
					const planned = replay.kind === "as-taped" ? Arr.get(plan.prefix, depth) : Option.none()
					if (Option.isNone(planned) && Arr.every(runnable, (session) => asleep.has(session))) {
						return Option.none()
					}
					const choice = planned.pipe(
						Option.filter((session) => Arr.contains(runnable, session)),
						Option.match({
							onSome: (session) => session,
							onNone: () => {
								if (Option.isSome(planned) && replay.kind === "as-taped") {
									replay = { kind: "branched", at: depth }
									Option.map(plan.target, (target) => target.node.explored.add(target.alternative))
								}
								return Option.getOrElse(
									Arr.findFirst(
										runnable,
										(session) => !asleep.has(session) && !resolved.explored.has(session)
									),
									() =>
										Option.getOrElse(
											Arr.findFirst(runnable, (session) => !resolved.explored.has(session)),
											() => Arr.headNonEmpty(runnable)
										)
								)
							}
						})
					)
					resolved.explored.add(choice)
					path.push({ node: resolved, runnable, asleep, taken: choice })
					childSleep =
						strategy.kind === "every" && strategy.reduction === "sleep-sets"
							? new Set(
									Arr.filter(
										[...new Set([...asleep, ...resolved.explored])],
										(session) =>
											session !== choice &&
											!resolved.waited.has(session) &&
											!woken.has(session) &&
											!done.has(session) &&
											!pending.has(session) &&
											startable(session) &&
											driver.commute(nextMoveOf(session), nextMoveOf(choice))
									)
								)
							: new Set()
					return Option.some(choice)
				}

				const observed = (nature: Observer, seen: string) => {
					if (nature.observe(seen) === "diverged" && replay.kind === "as-taped") {
						replay = {
							kind: "diverged",
							at: tape.length,
							nature: inFlight > 1 ? "chose" : "had no choice"
						}
					}
				}

				const decide = (
					searching: Exclude<Strategy<S, Q>, Readonly<{ kind: "script" }>>,
					runnable: Arr.NonEmptyReadonlyArray<S>,
					seen: string
				): Option.Option<S> => {
					switch (searching.kind) {
						case "every":
							return everyChoice(tape.length, runnable, seen)
						case "drawn":
							observed(searching.nature, seen)
							return Option.some(
								Arr.getUnsafe(runnable, searching.nature.draw(int(0, runnable.length - 1)))
							)
						case "pct":
							observed(searching.nature, seen)
							return Option.some(
								Arr.reduce(runnable, Arr.headNonEmpty(runnable), (best, session) =>
									(priorities.get(session) ?? 0) > (priorities.get(best) ?? 0) ? session : best
								)
							)
					}
				}

				const impossible = (choice: Choice<S, Q>): Option.Option<string> => {
					switch (choice.kind) {
						case "move":
							return done.has(choice.session)
								? Option.some(`${choice.session} is done`)
								: pending.has(choice.session)
									? Option.some(`${choice.session} has a move in flight`)
									: !startable(choice.session) || !laneFree(choice.session)
										? Option.some(`${choice.session} cannot start yet`)
										: Option.none()
						case "join":
							return pending.has(choice.session)
								? Option.some(`${choice.session}'s move has not ended`)
								: Option.none()
						case "read":
							return Option.none()
					}
				}

				for (;;) {
					yield* settleAll
					const runnable = runnableNow()
					const cycle = cycleOf(waitsNow())
					if (Option.isSome(cycle)) {
						yield* breakDeadlock(cycle.value, runnable)
						continue
					}
					const seen = seenNow(runnable)
					let choice: Choice<S, Q>
					if (strategy.kind === "script") {
						const scripted = Arr.get(strategy.choices, tape.length)
						if (Option.isNone(scripted)) {
							break
						}
						choice = scripted.value
					} else if (Arr.isReadonlyArrayNonEmpty(runnable)) {
						const decided = decide(strategy, runnable, seen)
						if (Option.isNone(decided)) {
							return { run: Option.none(), path }
						}
						choice = { kind: "move", session: decided.value }
					} else if (pending.size > 0) {
						return yield* InterleavingFailed.make({
							message: `every unfinished session waits, on no cycle (${seen})`
						})
					} else {
						break
					}
					const why = impossible(choice)
					if (Option.isSome(why)) {
						ending = { kind: "stopped", at: tape.length, choice, why: why.value }
						break
					}
					tape.push({ seen, runnable, choice })
					switch (choice.kind) {
						case "move":
							yield* issue(choice.session)
							break
						case "join":
							break
						case "read":
							reads.push({
								query: choice.query,
								value: yield* driver.read(choice.query),
								at: clock
							})
							break
					}
				}
				yield* endOf(live)
				const state = yield* Option.match(spec.state, {
					onNone: () => Effect.succeed(Option.none<A>()),
					onSome: (query) => Effect.asSome(driver.read(query))
				})
				const run: Interleaving<S, M, O, Q, A, W> = {
					order,
					sessions: new Map(
						Arr.map(names, (name) => [name, ends.get(name) ?? { kind: "unfinished" }] as const)
					),
					state,
					deadlocks,
					reads,
					tape,
					replay,
					ending
				}
				return { run: Option.some(run), path }
			})
		}

		/**
		 * The end of every run, however it ended: its moves still in flight are interrupted, then every session it started
		 * and has not released is released, all at once.
		 */
		const endOf = (live: Live<S, M, O, W>) =>
			Effect.suspend(() =>
				Effect.andThen(
					Fiber.interruptAll(
						Arr.map([...live.pending.values()], (pendingMove) => pendingMove.fiber)
					),
					Effect.forEach(
						Arr.filter([...live.started], (session) => !live.released.has(session)),
						(session) => driver.release(session),
						{ concurrency: "unbounded", discard: true }
					)
				)
			)

		const report = {
			interleavings: 0,
			pruned: 0,
			blocked: 0,
			branched: 0,
			diverged: 0,
			deadlocked: 0
		}
		const tally = (run: Interleaving<S, M, O, Q, A, W>) => {
			report.interleavings += 1
			report.blocked += Arr.some(run.order, (move) => Option.isSome(move.waited)) ? 1 : 0
			report.branched += run.replay.kind === "branched" ? 1 : 0
			report.diverged += run.replay.kind === "diverged" ? 1 : 0
			report.deadlocked += run.deadlocks.length > 0 ? 1 : 0
		}

		/** One run, judged unless it was pruned, and ended (endOf) however it ends; the decisions `every` made on its path. */
		const runJudged = (plan: Plan<S>) => {
			const live: Live<S, M, O, W> = { pending: new Map(), started: new Set(), released: new Set() }
			return Effect.gen(function* () {
				const { run, path } = yield* runOnce(plan, live)
				if (Option.isSome(run)) {
					tally(run.value)
					yield* judge(run.value)
				} else {
					report.pruned += 1
				}
				return path
			}).pipe(Effect.ensuring(endOf(live)))
		}

		if (strategy.kind !== "every") {
			yield* runJudged({ prefix: [], target: Option.none() })
			return report
		}

		let plan: Option.Option<Plan<S>> = Option.some({ prefix: [], target: Option.none() })
		while (Option.isSome(plan)) {
			const path = yield* runJudged(plan.value)
			plan = Option.none()
			for (let at = path.length - 1; at >= 0 && Option.isNone(plan); at -= 1) {
				const point = Arr.getUnsafe(path, at)
				const alternative = Arr.findFirst(
					point.runnable,
					(session) => !point.node.explored.has(session) && !point.asleep.has(session)
				)
				if (Option.isSome(alternative)) {
					plan = Option.some({
						prefix: [...Arr.map(Arr.take(path, at), (taken) => taken.taken), alternative.value],
						target: Option.some({ node: point.node, alternative: alternative.value })
					})
				}
			}
		}
		return report
	})

/**
 * How a property's case schedules its interleaving: a strategy of the engine's, with the case itself as its nature, so
 * whatever a schedule draws is on the case's tape: it replays from the case's token, shrinks with the case and is
 * mutated by a fuzz run.
 * - `every` runs every distinct order;
 * - `pct` draws a PCT schedule of up to `depth - 1` change points over the case's own sessions and the moves they make
 *   (`pctSchedule`, `movesOf`), so the moves it is drawn among are the moves the run makes;
 * - `pct-stated` follows a PCT schedule the case states (a pinned history, a preemption);
 * - `drawn` draws each decision;
 * - `script` makes the decisions it lists.
 */
export type Scheduling<S extends string, Q> =
	| Readonly<{ kind: "every"; reduction: Reduction }>
	| Readonly<{ kind: "pct"; depth: number }>
	| Readonly<{ kind: "pct-stated"; schedule: PctSchedule<S> }>
	| Readonly<{ kind: "drawn" }>
	| Readonly<{ kind: "script"; choices: ReadonlyArray<Choice<S, Q>> }>

/**
 * The engine's strategy for a case's scheduling, its nature the case. Sessions that are none make one run of no
 * decisions whatever its strategy, so a PCT schedule over none is the empty script.
 */
const strategyOf = <S extends string, M, Q>(
	scheduling: Scheduling<S, Q>,
	spec: Interleave<S, M, Q>,
	nature: Nature
): Strategy<S, Q> => {
	switch (scheduling.kind) {
		case "every":
		case "script":
			return scheduling
		case "pct": {
			const names: ReadonlyArray<S> = Struct.keys(spec.sessions)
			return Arr.isReadonlyArrayNonEmpty(names)
				? {
						kind: "pct",
						schedule: nature.draw(pctSchedule(names, scheduling.depth, movesOf(spec.sessions))),
						nature
					}
				: { kind: "script", choices: [] }
		}
		case "pct-stated":
			return { kind: "pct", schedule: scheduling.schedule, nature }
		case "drawn":
			return { kind: "drawn", nature }
	}
}

/**
 * What a case of `property.interleave` notes of its runs, beside its judge's own notes, by the report's count that
 * notes it: a run where a move was seen waiting, a deadlock the system broke, an order pruned as one already judged,
 * nature branching from `every`'s planned order, and a replay that met another sight than its tape's. A property may
 * require any of them among its situations.
 */
const INTERLEAVED = {
	blocked: "a move waited",
	deadlocked: "a deadlock broken",
	pruned: "an order pruned",
	branched: "nature branched",
	diverged: "nature diverged"
} as const satisfies Readonly<Record<Exclude<keyof InterleavingReport, "interleavings">, string>>

/** A situation the engine notes of a case's runs. */
export type Interleaved = (typeof INTERLEAVED)[keyof typeof INTERLEAVED]

/** The situations a case's report reached. */
const interleavedOf = (report: InterleavingReport): ReadonlyArray<Interleaved> =>
	Arr.flatMap(Struct.keys(INTERLEAVED), (count) => (report[count] > 0 ? [INTERLEAVED[count]] : []))

/**
 * An interleaving property, `property.interleave(space, spec)`: each case draws its value from the space, the
 * constructor's first argument, so the case's type is fixed before the spec is read; gets its resources from `needs` (its database, the
 * connections its sessions hold: its own, for the case alone), and runs the engine (interleave) over the case's
 * sessions, on the driver built for it, as its strategy schedules them, judging every run; the case fails with the
 * judge's first refusal or the engine's own failure, notes what its runs reached (Interleaved) and measures the
 * schedules it judged, pruned and saw deadlock in, which the report sums per property. The concurrency
 * of a case's sessions is the system under test: it is the case's, and nothing in the property asks for more.
 * - `sessions` is the case's interleaving: its sessions and their moves as data, its lanes and the query of its final
 *   state;
 * - `driver` builds the system under test on the case's resources, in the case's scope, and runs those moves;
 * - `strategy` is how its decisions are made (Scheduling), given the interleaving, so a case of few moves may run every
 *   order and one of many a PCT schedule;
 * - `judge` reads each run, on the case's resources, noting what it reached.
 */
export type InterleaveSpec<
	C,
	S extends string,
	M,
	O,
	Q,
	A,
	W,
	N extends Needs,
	F extends string,
	E,
	J
> = Omit<ExploreSpec<C, F | Interleaved, N, never>, "check" | "space" | "situations" | "budget"> &
	Readonly<{
		sessions: (value: C) => Interleave<S, M, Q>
		driver: (
			resources: Resources<N>
		) => (value: C) => Effect.Effect<Driver<S, M, O, Q, A, W, E, CheckContext>, E, CheckContext>
		strategy: (value: C, interleaving: Interleave<S, M, Q>) => Scheduling<S, Q>
		judge: (
			resources: Resources<N>,
			c: Case<F>
		) => (value: C) => (run: Interleaving<S, M, O, Q, A, W>) => Effect.Effect<void, J, CheckContext>
	}>

/**
 * The exploration an interleaving property is: its space, and its needs, situations, oracle, kept cases and kills as
 * stated, and a check that runs the engine over the case and notes what its runs reached.
 */
export const interleaveExplore = <
	C,
	S extends string,
	M,
	O,
	Q,
	A,
	W,
	N extends Needs,
	F extends string,
	E,
	J
>(
	space: Space<C> | Aimed<C, F | Interleaved>,
	spec: InterleaveSpec<C, S, M, O, Q, A, W, N, F, E, J> &
		Pick<ExploreSpec<C, F | Interleaved, N, never>, "situations" | "budget">
): ExploreSpec<C, F | Interleaved, N, E | J | AfterCycle | InterleavingFailed> => {
	const { sessions, driver, strategy, judge, ...stated } = spec
	return {
		...stated,
		space,
		check: (resources, c) => (value) =>
			Effect.gen(function* () {
				const interleaving = sessions(value)
				const system = yield* driver(resources)(value)
				const report = yield* interleave(
					system,
					interleaving,
					strategyOf(strategy(value, interleaving), interleaving, c),
					judge(resources, c)(value)
				)
				c.noteAll(interleavedOf(report))
				c.measure("schedules explored", report.interleavings)
				c.measure("schedules pruned", report.pruned)
				c.measure("schedules deadlocked", report.deadlocked)
			})
	}
}
