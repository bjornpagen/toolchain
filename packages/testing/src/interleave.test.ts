/**
 * The interleaving engine (interleave.ts) and property.interleave over a lock manager its fixtures plant
 * (interleave.fixtures.ts), against what they promise. Oracles are stated per property.
 */
import { Array as Arr, Effect, Option, String as Str, Struct } from "effect"
import { assert } from "#assert.ts"
import { aimed, finite, followed, int } from "#gen.ts"
import {
	aftersGen,
	afterSessions,
	crossingSessions,
	decidedBy,
	decisionsChooser,
	decisionsOver,
	drawnScheduling,
	disjointSessions,
	followedOf,
	isAfterCycle,
	lockingSessions,
	lockManager,
	loopsOf,
	multinomialOf,
	type Named,
	natureOf,
	onLocks,
	oneDrawnRun,
	oneTossedRun,
	releaseCases,
	releaseWatched,
	resultsOf,
	sameMembers,
	scriptedCases,
	sessionSets,
	tossSessions,
	turnSessions,
	turnTaker,
	walkScript
} from "#interleave.fixtures.ts"
import { interleave, movesOf, type Strategy } from "#interleave.ts"
import { assertThat, multisetOf, setOf } from "#matcher.ts"
import { property } from "#property.ts"
import { forcedChooser, recording } from "#source.ts"

/** Every order with sleep sets reaches every result every order without them reaches, running no more orders. */
export const sleepSetsSound = property.explore(sessionSets, {
	needs: {},
	situations: [],
	check: () => (sessions) =>
		Effect.gen(function* () {
			const reduced = yield* resultsOf(sessions, "sleep-sets")
			const full = yield* resultsOf(sessions, "none")
			assertThat(reduced.results, setOf(Arr.fromIterable(full.results)))
			assert.ok(
				reduced.report.interleavings <= full.report.interleavings,
				`sleep sets ran ${reduced.report.interleavings} orders, no more than the ${full.report.interleavings} without them`
			)
		}),
	oracle: { kind: "second-implementation", name: "the same search with no sleep-set reduction" },
	kept: [],
	kills: [
		{
			file: "packages/testing/src/interleave.ts",
			original:
				"\t\t\t\t\t\t\t\t\t\t\tstartable(session) &&\n\t\t\t\t\t\t\t\t\t\t\tdriver.commute(nextMoveOf(session), nextMoveOf(choice))",
			replacement: "\t\t\t\t\t\t\t\t\t\t\tstartable(session)",
			why: "Every session put to sleep, commuting or not: orders that reach other results are pruned."
		}
	]
})

/**
 * Sessions whose every move commutes with every other's run one order under sleep sets, and every order without
 * them, the multinomial of their lengths.
 */
export const commutingSessions = property.exhaust(finite(disjointSessions), {
	box: "three sessions, each writing its own resource once, at either value, or twice",
	needs: {},
	situations: [],
	check: () => (sessions) =>
		Effect.gen(function* () {
			const reduced = yield* resultsOf(sessions, "sleep-sets")
			const full = yield* resultsOf(sessions, "none")
			assert.deepEqual(
				{
					reduced: reduced.report.interleavings,
					full: full.report.interleavings,
					pruned: full.report.pruned,
					results: [reduced.results.size, full.results.size]
				},
				{
					reduced: 1,
					full: multinomialOf(
						Arr.map(Struct.keys(sessions), (name) => sessions[name].moves.length)
					),
					pruned: 0,
					results: [1, 1]
				}
			)
		}),
	oracle: {
		kind: "specification",
		name: "sleep sets run one order of moves that all commute; without them every order, the multinomial of the sessions' moves"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/interleave.ts",
			original:
				"\t\t\t\t\tconst asleep = new Set(Arr.filter([...resolved.sleep], (session) => !woken.has(session)))",
			replacement: "\t\t\t\t\tconst asleep = new Set<S>()",
			why: "Sleep sets off, no session ever asleep: commuting sessions run every order."
		}
	]
})

/**
 * Two sessions that lock two resources in opposite orders reach their deadlock and its victim under every order with
 * sleep sets, whichever resources and values they write.
 */
export const crossingDeadlock = property.exhaust(finite(crossingSessions), {
	box: "two sessions writing two distinct resources in opposite orders, each at either value",
	needs: {},
	situations: [],
	check: () => (sessions) =>
		Effect.gen(function* () {
			const { results, report } = yield* resultsOf(sessions, "sleep-sets")
			assert.ok(report.blocked > 0, "some order made a session wait")
			assert.ok(
				Arr.some([...results], Str.includes("deadlock")),
				`some order ended a session as the deadlock's victim, among ${Arr.join(results, " | ")}`
			)
		}),
	oracle: {
		kind: "specification",
		name: "two transactions locking in opposite orders can deadlock, and the lock manager aborts one"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/interleave.ts",
			original:
				"\t\t\t\t\t\t\t\t\t\t\tstartable(session) &&\n\t\t\t\t\t\t\t\t\t\t\tdriver.commute(nextMoveOf(session), nextMoveOf(choice))",
			replacement: "\t\t\t\t\t\t\t\t\t\t\tstartable(session)",
			why: "Every session put to sleep, commuting or not: the order that deadlocks is pruned."
		}
	]
})

/**
 * A run records every deadlock the lock manager breaks, whose detector runs while the engine settles its waits, as
 * PostgreSQL's deadlock check does: the victims a run's deadlocks name are exactly the sessions the lock manager
 * aborted, over sessions that each write two resources, two of them in the same order or the opposite one. A property
 * of property.interleave: the engine notes the deadlocks its runs broke.
 */
export const deadlocksRecorded = property.interleave(lockingSessions, {
	needs: {},
	sessions: onLocks,
	driver: () => () => Effect.sync(() => lockManager<Named>()),
	strategy: () => ({ kind: "every", reduction: "sleep-sets" }),
	judge: (_resources, c) => () => (run) =>
		Effect.sync(() => {
			const aborted = Arr.flatMap([...run.sessions], ([session, end]) =>
				end.kind === "ended" && end.key === "deadlock" ? [session] : []
			)
			const recorded = Arr.flatMap(run.deadlocks, (deadlock) => Option.toArray(deadlock.victim))
			assertThat(recorded, multisetOf(aborted))
			if (Arr.isReadonlyArrayNonEmpty(recorded)) {
				c.note("a victim recorded")
			}
		}),
	situations: ["a deadlock broken", "a victim recorded", "a move waited", "an order pruned"],
	oracle: {
		kind: "specification",
		name: "the lock manager's own verdict: the sessions a run ended as a deadlock's victim"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/interleave.ts",
			original: "\t\t\t\t\t\t\t\tif (Arr.isReadonlyArrayNonEmpty(broken)) {",
			replacement:
				"\t\t\t\t\t\t\t\tif (Arr.isReadonlyArrayNonEmpty(broken) && broken.length < 0) {",
			why: "A deadlock the lock manager breaks while the engine settles goes unrecorded."
		},
		{
			file: "packages/testing/src/interleave.ts",
			original:
				"\tArr.flatMap(Struct.keys(INTERLEAVED), (count) => (report[count] > 0 ? [INTERLEAVED[count]] : []))",
			replacement:
				"\tArr.flatMap(Struct.keys(INTERLEAVED), (count) => (report[count] < 0 ? [INTERLEAVED[count]] : []))",
			why: "property.interleave notes nothing its runs reached, so no case reaches a deadlock broken."
		}
	]
})

/**
 * Sessions whose afters form a cycle are refused before any runs, naming one of the afters' loops, and every other
 * after relation runs.
 */
export const afterCycles = property.exhaust(finite(aftersGen), {
	box: "every choice of an after, none or a session, for each of three sessions",
	needs: {},
	situations: ["a cycle", "a self-loop", "no cycle", "a chain"],
	check: (_resources, c) => (afters) =>
		Effect.gen(function* () {
			const loops = loopsOf(afters)
			let ran = 0
			const outcome = yield* Effect.result(
				interleave(
					lockManager<Named>(),
					{ sessions: afterSessions(afters), exclusive: [], state: Option.none() },
					{ kind: "every", reduction: "sleep-sets" },
					() =>
						Effect.sync(() => {
							ran += 1
						})
				)
			)
			if (Arr.some(loops, (loop) => loop.length === 1)) {
				c.note("a self-loop")
			}
			if (Arr.isReadonlyArrayEmpty(loops)) {
				c.note("no cycle")
				if (Arr.some(Struct.keys(afters), (name) => Option.isSome(afters[name]))) {
					c.note("a chain")
				}
				assert.equal(outcome._tag, "Success")
				return
			}
			c.note("a cycle")
			const refused = outcome._tag === "Failure" ? outcome.failure : undefined
			assert.ok(isAfterCycle(refused), "the afters' cycle is refused")
			assert.deepEqual(
				{
					ran,
					named: Arr.some(loops, (loop) =>
						sameMembers(loop, isAfterCycle(refused) ? refused.cycle : [])
					)
				},
				{ ran: 0, named: true }
			)
		}),
	oracle: {
		kind: "specification",
		name: "sessions start after their afters: refused exactly when the afters form a cycle, which it names"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/interleave.ts",
			original: "\t\t\t\t(name) => [name, Option.toArray(sessions[name].after)] as const",
			replacement:
				"\t\t\t\t(name) =>\n\t\t\t\t\t[name, sessions[name].after.pipe(Option.filter((after) => after !== name), Option.toArray)] as const",
			why: "A self-loop among the afters unseen, so a session that starts after itself is run rather than refused."
		}
	]
})

/**
 * A script is followed, and stops at the first decision it cannot make: a move of a session that is done or whose
 * move waits, or a join of a session whose move waits, by its decision and choice, never its prose. A property of
 * property.interleave under a script.
 */
export const scriptFollowed = property.interleave(scriptedCases, {
	needs: {},
	sessions: (scripted) => onLocks(scripted.sessions),
	driver: () => () => Effect.sync(() => lockManager<"a" | "b">()),
	strategy: (scripted) => ({ kind: "script", choices: scripted.script }),
	judge: (_resources, c) => (scripted) => (run) =>
		Effect.sync(() => {
			const walked = walkScript(scripted)
			assert.deepEqual(followedOf(run), walked.followed)
			c.note(walked.situation)
		}),
	situations: [
		"the script ran out",
		"stopped at a move of a done session",
		"stopped at a move of a session in flight",
		"stopped at a join of a move in flight"
	],
	oracle: {
		kind: "second-implementation",
		name: "the script walked by hand over one lock: a write waits on the other session's until it commits"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/interleave.ts",
			original: `\t\t\t\t\t\t\t\t: pending.has(choice.session)\n\t\t\t\t\t\t\t\t\t? Option.some(\`\${choice.session} has a move in flight\`)\n\t\t\t\t\t\t\t\t\t: !startable(choice.session) || !laneFree(choice.session)`,
			replacement: "\t\t\t\t\t\t\t\t: !startable(choice.session) || !laneFree(choice.session)",
			why: "A script's move of a session with a move in flight made rather than refused."
		}
	]
})

/**
 * A schedule drawn from a case's tape (a drawn or a PCT one, as property.interleave draws them) reaches only results
 * every order reaches.
 */
export const drawnSchedulesSound = property.interleave(
	(source) => ({
		sessions: source.draw(lockingSessions),
		scheduling: source.draw(drawnScheduling)
	}),
	{
		needs: {},
		sessions: (drawn) => onLocks(drawn.sessions),
		driver: () => () => Effect.sync(() => lockManager<Named>()),
		strategy: (drawn) => drawn.scheduling,
		judge: () => (drawn) => (run) =>
			Effect.gen(function* () {
				const every = yield* resultsOf(drawn.sessions, "none")
				assert.ok(
					every.results.has(decidedBy(run)),
					"a drawn schedule's result is one every order reaches"
				)
			}),
		situations: ["a move waited", "a deadlock broken"],
		oracle: { kind: "second-implementation", name: "every order, with no sleep-set reduction" },
		kept: [],
		kills: []
	}
)

/** A schedule drawn from a recording replays exactly from its tape, and every session it starts ends. */
export const drawnReplay = property.explore(followed(sessionSets, decisionsOver), {
	needs: {},
	situations: [],
	check:
		() =>
		([sessions, decisions]) =>
			Effect.gen(function* () {
				const drawnOn = recording(decisionsChooser(decisions))
				const once = yield* oneDrawnRun(sessions, natureOf(drawnOn))
				const taped = drawnOn.tape()
				const again = yield* oneDrawnRun(
					sessions,
					natureOf(recording(forcedChooser(taped.values, taped.length)))
				)
				assert.deepEqual(
					{
						replay: again.replay.kind,
						schedule: Arr.map(again.tape, (decision) => decision.choice)
					},
					{ replay: "as-taped", schedule: Arr.map(once.tape, (decision) => decision.choice) }
				)
				assert.equal(once.replay.kind, "as-taped")
				assert.equal(
					Struct.keys(sessions).length,
					Arr.filter([...once.sessions.values()], (end) => end.kind !== "unfinished").length
				)
			}),
	oracle: {
		kind: "universal",
		name: "round trip: a schedule drawn from a recording replays exactly from its tape"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/interleave.ts",
			original:
				"\t\t\t\t\t\t\t\tArr.getUnsafe(runnable, searching.nature.draw(int(0, runnable.length - 1)))",
			replacement:
				"\t\t\t\t\t\t\t\tArr.getUnsafe(runnable, Math.floor(performance.now() * 1000) % runnable.length)",
			why: "A drawn decision left off the tape, so a replay of the tape makes other decisions."
		}
	]
})

/**
 * A replay whose system decided a move otherwise is told apart from its tape at the next decision, though the move
 * continued its session either way: what a run sees holds every ended move's outcome, so the replay is diverged, never
 * as taped, where the one move in flight left nature no choice.
 */
export const aMoveDecidedOtherwiseDiverges = property.explore(
	followed(tossSessions, (sessions) =>
		followed(decisionsOver(sessions), () => int(0, movesOf(sessions) - 2))
	),
	{
		needs: {},
		situations: [],
		check:
			() =>
			([sessions, [decisions, flipped]]) =>
				Effect.gen(function* () {
					const drawnOn = recording(decisionsChooser(decisions))
					yield* oneTossedRun(sessions, Option.none(), natureOf(drawnOn))
					const taped = drawnOn.tape()
					const again = yield* oneTossedRun(
						sessions,
						Option.some(flipped),
						natureOf(recording(forcedChooser(taped.values, taped.length)))
					)
					assert.deepEqual(again.replay, {
						kind: "diverged",
						at: flipped + 1,
						nature: "had no choice"
					})
				}),
		oracle: {
			kind: "specification",
			name: "a replay meets another sight at the first decision after a move its system decided otherwise"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/interleave.ts",
				original:
					"\t\t\t\t\t\toutcomes.set(pendingMove.session, [\n\t\t\t\t\t\t\t...(outcomes.get(pendingMove.session) ?? []),\n\t\t\t\t\t\t\tclassified.key\n\t\t\t\t\t\t])\n",
				replacement:
					'\t\t\t\t\t\tif (classified.session === "ends") {\n\t\t\t\t\t\t\toutcomes.set(pendingMove.session, [classified.key])\n\t\t\t\t\t\t}\n',
				why: "Only a move that ended its session is seen, as before: a continuing move decided otherwise replays as taped."
			}
		]
	}
)

/**
 * Every session a run started is released, however the run ends, so no reset meets one left open; and before its state
 * is read, which is read once for each run judged and never for a run pruned, so no read waits on a session's locks.
 */
export const everyStartedSessionReleased = property.explore(
	aimed(releaseCases(Option.none()), {
		"a run pruned": releaseCases(Option.some("every order")),
		"a run refused": releaseCases(Option.some("every order, the second refused")),
		"a judged run left a session part-way": releaseCases(Option.some("a script"))
	}),
	{
		needs: {},
		check: (_resources, c) => (released) =>
			Effect.gen(function* () {
				const watched = releaseWatched()
				const driver = watched.driver
				let judged = 0
				const strategy: Strategy<Named, "state"> =
					released.ending === "a script"
						? {
								kind: "script",
								choices: Arr.map(released.script, (session) => ({ kind: "move", session }))
							}
						: released.ending === "drawn decisions"
							? { kind: "drawn", nature: natureOf(recording(decisionsChooser(released.decisions))) }
							: { kind: "every", reduction: "sleep-sets" }
				const report = yield* interleave(driver, onLocks(released.sessions), strategy, (run) =>
					Effect.suspend(() => {
						judged += 1
						if (
							Arr.some(run.order, (move) => run.sessions.get(move.session)?.kind === "unfinished")
						) {
							c.note("a judged run left a session part-way")
						}
						if (released.ending === "every order, the second refused" && judged === 2) {
							c.note("a run refused")
							return Effect.fail("refused" as const)
						}
						return Effect.void
					})
				).pipe(
					Effect.asSome,
					Effect.catch(() => Effect.succeedNone)
				)
				if (Option.exists(report, (ran) => ran.pruned > 0)) {
					c.note("a run pruned")
				}
				assert.equal(
					watched.openAtReads().length,
					judged,
					"the state is read once for each run judged"
				)
				assert.deepEqual(
					Arr.filter(watched.openAtReads(), Arr.isReadonlyArrayNonEmpty),
					[],
					"no state is read while a session the run started is unreleased"
				)
				yield* driver.reset
			}),
		oracle: {
			kind: "specification",
			name: "every session a run started is released, however the run ends, before its state is read"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/interleave.ts",
				original:
					"\t\t\t\t\t\tArr.filter([...live.started], (session) => !live.released.has(session)),",
				replacement:
					"\t\t\t\t\t\tArr.filter([...live.started], (session) => live.released.has(session)),",
				why: "No session released when its run ends, so the next reset meets its locks."
			},
			{
				file: "packages/testing/src/interleave.ts",
				original:
					"\t\t\t\tyield* endOf(live)\n\t\t\t\tconst state = yield* Option.match(spec.state, {",
				replacement: "\t\t\t\tconst state = yield* Option.match(spec.state, {",
				why: "The state read before the run's sessions are released, so a read from outside waits on a lock a part-way session holds."
			},
			{
				file: "packages/testing/src/interleave.ts",
				original: "\t\t\t\t\t\t\treturn { run: Option.none(), path }",
				replacement:
					"\t\t\t\t\t\t\tyield* Option.match(spec.state, { onNone: () => Effect.void, onSome: (query) => Effect.asVoid(driver.read(query)) })\n\t\t\t\t\t\t\treturn { run: Option.none(), path }",
				why: "A pruned run's state read, which nothing judges, and which waits on every lock its sessions still hold."
			}
		]
	}
)

/**
 * The engine waits out a move in flight without asking its driver again: each move it issues costs at most one waitOf,
 * however many turns of the scheduler the move takes, so a run costs the work its moves do and not the time they take.
 */
export const aMoveInFlightIsWaitedOutNotPolled = property.explore(turnSessions, {
	needs: {},
	situations: [],
	check: () => (sessions) =>
		Effect.gen(function* () {
			const counting = turnTaker()
			yield* interleave(
				counting.driver,
				{ sessions, exclusive: [], state: Option.none() },
				{ kind: "every", reduction: "none" },
				() => Effect.void
			)
			assert.ok(counting.issued() > 0)
			assert.ok(
				counting.asked() <= counting.issued(),
				`the engine asked waitOf ${String(counting.asked())} times for ${String(counting.issued())} moves`
			)
		}),
	oracle: {
		kind: "specification",
		name: "a watch races the move's end against its driver's waitOf, asking once"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/interleave.ts",
			original:
				'\t\t\t\t\t\t\t: pendingMove.fiber.pipe(\n\t\t\t\t\t\t\t\t\tFiber.await,\n\t\t\t\t\t\t\t\t\tEffect.map((settled): Settling<S, O, W> => ({\n\t\t\t\t\t\t\t\t\t\tkind: "ended",\n\t\t\t\t\t\t\t\t\t\tsettled\n\t\t\t\t\t\t\t\t\t})),\n\t\t\t\t\t\t\t\t\tEffect.raceFirst(\n\t\t\t\t\t\t\t\t\t\tEffect.map(\n\t\t\t\t\t\t\t\t\t\t\tdriver.waitOf(pendingMove.session, pendingMove.move),\n\t\t\t\t\t\t\t\t\t\t\t(seen): Settling<S, O, W> => ({ kind: "waiting", seen })\n\t\t\t\t\t\t\t\t\t\t)\n\t\t\t\t\t\t\t\t\t),\n\t\t\t\t\t\t\t\t\tEffect.flatMap((first) =>\n\t\t\t\t\t\t\t\t\t\tfirst.kind === "ended"\n\t\t\t\t\t\t\t\t\t\t\t? Effect.as(ended(pendingMove, first.settled), true)\n\t\t\t\t\t\t\t\t\t\t\t: seenWaiting(pendingMove, first.seen)\n\t\t\t\t\t\t\t\t\t)\n\t\t\t\t\t\t\t\t)',
			replacement: `\t\t\t\t\t\t\t: Effect.gen(function* () {\n\t\t\t\t\t\t\t\t\tfor (;;) {\n\t\t\t\t\t\t\t\t\t\tconst settled = pendingMove.fiber.pollUnsafe()\n\t\t\t\t\t\t\t\t\t\tif (settled !== undefined) {\n\t\t\t\t\t\t\t\t\t\t\treturn yield* Effect.as(ended(pendingMove, settled), true)\n\t\t\t\t\t\t\t\t\t\t}\n\t\t\t\t\t\t\t\t\t\tconst first = yield* driver.waitOf(pendingMove.session, pendingMove.move).pipe(\n\t\t\t\t\t\t\t\t\t\t\tEffect.map((seen): Settling<S, O, W> => ({ kind: "waiting", seen })),\n\t\t\t\t\t\t\t\t\t\t\tEffect.asSome,\n\t\t\t\t\t\t\t\t\t\t\tEffect.raceFirst(Effect.as(Effect.yieldNow, Option.none<Settling<S, O, W>>()))\n\t\t\t\t\t\t\t\t\t\t)\n\t\t\t\t\t\t\t\t\t\tif (Option.isSome(first) && first.value.kind === "waiting") {\n\t\t\t\t\t\t\t\t\t\t\treturn yield* seenWaiting(pendingMove, first.value.seen)\n\t\t\t\t\t\t\t\t\t\t}\n\t\t\t\t\t\t\t\t\t}\n\t\t\t\t\t\t\t\t})`,
			why: "A watch that polls its driver back to back, asking waitOf on every turn of the scheduler while the move runs, spends CPU for the move's whole wall time."
		}
	]
})
