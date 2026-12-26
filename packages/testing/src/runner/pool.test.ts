import {
	Array as Arr,
	Effect,
	Exit,
	Fiber,
	FileSystem,
	Number as Num,
	Option,
	String as Str
} from "effect"
import { assert } from "#assert.ts"
import { countWithin } from "#enumerate.ts"
import { array, boolean, element, finite, int } from "#gen.ts"
import { waitingOn } from "#live.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property, ReplayToken } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { sharedStore } from "#runner/compile-cache.ts"
/**
 * The pool's teardown (runner/pool.ts), over a pool of its own running a planted property (pool.fixtures.ts) from the
 * checkout (Checkout.dir, so a mutant of pool.ts reaches it): a worker leaves none of the children it started running,
 * children the guard does not follow (started as the runner's own work, as a need's server is), which nothing but the
 * pool ends, for the pool ends the worker's process group with it, at once when the worker ends with no finalizer of its
 * own run (SIGKILL, as its watchdog ends it), while the pool is still open, and once the worker has exited when the pool
 * closes. A unit whose worker never finishes loading its module (its top level loops forever), whatever its property
 * needs, is reported lost while readying, within a load's bound and the silence grace, never left waiting for a word
 * from a worker that cannot send one; and a unit sent to a worker that can no longer say anything (its main thread held
 * between units) is reported lost too, watched from the moment it was sent; and a worker whose runner config's load never
 * ends is ended within a load's bound and the grace, its units lost, not waited for; and a worker whose parent is killed
 * ends with it, with every process it started in its group (its launch binds the group to the parent, intercept.ts
 * workerLaunchOf), even with its main thread held; and a worker that kept to a search whose shrink ran its last round
 * with rounds ahead in its budget is freed as the search ends, and runs the next search's units; and a pool none of
 * whose workers can start (each fails as it starts, as every worker of a kill's probe of a mutant that throws as a module
 * the runner imports loads) answers every unit lost, one queued after its last worker broke as it is queued, so a search
 * isolating a lost case never waits on it. Oracle: stated per property.
 */
import { workerEnvironmentOf } from "#runner/environment.ts"
import { placesLeased } from "#runner/lease.ts"
import { needStallMillis, runnerLimits } from "#runner/limits.ts"
import { heldProgram, orphansProgram } from "#runner/orphans.fixtures.ts"
import {
	askedLater,
	COUNTED,
	countsEvery,
	CHILD_FILE,
	CLEANED,
	CLEANUP_ENDS_LATE,
	CLEANUP_ENDS_LATE_DEADLINE,
	CLEANUP_JOURNAL,
	CLEANUP_NEVER_ENDS,
	CLEANUP_NEVER_ENDS_DEADLINE,
	countedValues,
	placedCase,
	RELEASED,
	RELEASED_AFTER,
	releasingRoot,
	DIED_OPENING,
	dyingProperty,
	ended,
	exitOf,
	HELPER_BURN,
	HELPER_SOCKET,
	helperCaseOf,
	helperRuns,
	LATER_ASKS,
	leavings,
	loopingProperty,
	passesAtOnce,
	PASSES,
	pastZeroOf,
	plantedCase,
	RUNAWAY,
	runHelperStarted,
	SLOW_START_PROPERTY,
	SLOW_WORKER_DEADLINE,
	endOfRunAgain,
	runAgainOf,
	sampledPass,
	shortCase,
	declaredWaitDeadlines,
	legSaid,
	SPENDS,
	SPENT_FIRST_BY_ITS_MAIN_THREAD,
	SPENT_MILLIS,
	silenceSpace,
	silencerOf,
	silencing,
	speakerOf,
	stoppedThenNext,
	UNREAD_DEADLINE,
	UNREAD_ORDER_SAID,
	UNREAD_RUNS,
	unreadOrderOf,
	WAITS_DECLARED,
	slowlyWorkingProperty,
	slowStartRoot,
	startlessRoot,
	unreadyRoot
} from "#runner/pool.fixtures.ts"
import { placesOf, poolOf, SILENCE_GRACE_MILLIS } from "#runner/pool.ts"
import { unwritten } from "#runner/protocol.ts"
import { runPackage, WORKER_ENTRY } from "#runner/run.ts"
import { Seed } from "#runner/seed.ts"
import { widthOf } from "#workers.ts"

export const workersLeaveNoChild = property.exhaust(finite(leavings), {
	box: "one to three children the guard does not follow, their worker ended or left running",
	needs: { checkout: Checkout.dir, directory: Scratch.dir },
	situations: [],
	check:
		({ checkout, directory }) =>
		(leaving) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				const root = yield* checkout
				const scratch = yield* directory
				const file = `${scratch}/children`
				const open = yield* Effect.scoped(
					Effect.gen(function* () {
						const pool = yield* poolOf({
							entry: WORKER_ENTRY,
							root,
							cwd: root,
							env: { ...workerEnvironmentOf([], process.env), [CHILD_FILE]: file },
							compile: sharedStore,
							places: placesOf(widthOf(1)),
							kinds: { only: { execArgv: process.execArgv, coverage: "none" } },
							served: Option.none(),
							runs: [],
							stall: needStallMillis,
							bounding: "summed"
						})
						const results = yield* pool
							.evaluatorOf("only")
							.evaluate([plantedCase(leaving, runnerLimits.deadline)], () => true, 0)
						const written = yield* fs.readFileString(file)
						const pids = Arr.map(Str.split("\n")(written), Number)
						const endedWhileOpen = leaving.endsItsWorker
							? (yield* Effect.forEach(pids, (pid) => exitOf(pid, scratch))).length
							: 0
						return { results, pids, endedWhileOpen }
					})
				)
				yield* Effect.ensuring(
					Effect.gen(function* () {
						const endedOnceClosed = (yield* Effect.forEach(open.pids, (pid) =>
							exitOf(pid, scratch)
						)).length
						assert.deepEqual(
							{
								outcomes: Arr.map(Arr.flatten(open.results), (result) => result.outcome.kind),
								children: open.pids.length,
								endedWhileOpen: open.endedWhileOpen,
								endedOnceClosed
							},
							{
								outcomes: [leaving.endsItsWorker ? "lost" : "passed"],
								children: leaving.children,
								endedWhileOpen: leaving.endsItsWorker ? leaving.children : 0,
								endedOnceClosed: leaving.children
							}
						)
					}),
					Effect.forEach(open.pids, ended, { discard: true })
				)
			}),
	oracle: {
		kind: "specification",
		name: "a worker leaves none of its children running, ended at once or at the pool's close: each child's exit, waited on, never timed"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				'\t\t\t\t\t\tyield* endGroup(worker.child)\n\t\t\t\t\t\tconst wasReady = worker.stage !== "starting"',
			replacement: '\t\t\t\t\t\tconst wasReady = worker.stage !== "starting"',
			why: "A worker's exit leaves its process group as it is, as the pool did before: the children of a worker its watchdog ended run on, parented to init, until the pool closes, a run's or a lease's end (a mutant's runaway programs at a core each for hours, MIGRATE-TC); this property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				"\t\t\t\t\t(worker) => Effect.andThen(workerClosed(worker), endGroup(worker.child)),\n",
			replacement: "\t\t\t\t\t(worker) => workerClosed(worker),\n",
			why: "A closing pool waits for each worker to exit and leaves its process group as it is: what a worker started outside its own scopes runs on past the run; this property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: '\t\t\t\tstdio: ["pipe", "pipe", "pipe", "ipc", "pipe"],\n\t\t\t\tdetached: true',
			replacement: '\t\t\t\tstdio: ["pipe", "pipe", "pipe", "ipc", "pipe"]',
			why: "A worker is forked into the run's own process group, so it leads none, and ending its group ends nothing of it: its children run on; this property fails."
		}
	]
})

export const loadsNever = property.exhaust(finite(boolean), {
	box: "a property with needs and one without",
	needs: { checkout: Checkout.dir },
	situations: ["a property with needs", "a property without needs"],
	check:
		({ checkout }, c) =>
		(needs) =>
			Effect.gen(function* () {
				c.note(needs ? "a property with needs" : "a property without needs")
				const root = yield* checkout
				const results = yield* poolOf({
					entry: WORKER_ENTRY,
					root,
					cwd: root,
					env: workerEnvironmentOf([], process.env),
					compile: sharedStore,
					places: placesOf(widthOf(1)),
					kinds: { only: { execArgv: process.execArgv, coverage: "none" } },
					served: Option.none(),
					runs: [],
					stall: 1000,
					bounding: "summed"
				}).pipe(
					Effect.flatMap((pool) =>
						pool
							.evaluatorOf("only")
							.evaluate([shortCase(loopingProperty(needs), 100)], () => true, 0)
					),
					Effect.scoped
				)
				assert.deepEqual(
					Arr.map(Arr.flatten(results), (result) =>
						result.outcome.kind === "lost"
							? Str.includes("the worker readying its property")(result.outcome.report)
							: false
					),
					[true]
				)
			}),
	oracle: {
		kind: "specification",
		name: "a unit whose worker never finishes loading its module is reported lost, readying, within a load's bound and the silence grace"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\treturn loadBoundOf(stall)\n",
			replacement:
				"\t\t\treturn { cpu: Number.POSITIVE_INFINITY, stall: Number.POSITIVE_INFINITY, waited: Number.POSITIVE_INFINITY }\n",
			why: "A unit's readying has no bound, so a worker whose module's load never ends is never ended and its search never returns; this property's case hangs past its deadline."
		}
	]
})

export const slowWorkerKept = property.exhaust(finite(boolean), {
	box: "a slow unit whose work is its worker's, and one whose work is a child's",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(inChild) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const outcomes = yield* Effect.scoped(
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
							stall: 1000,
							bounding: "summed"
						})
						const results = yield* pool
							.evaluatorOf("only")
							.evaluate(
								[shortCase(slowlyWorkingProperty(inChild), SLOW_WORKER_DEADLINE)],
								() => true,
								0
							)
						return Arr.map(Arr.flatten(results), (result) => result.outcome.kind)
					})
				)
				assert.deepEqual(outcomes, ["passed"])
			}),
	oracle: {
		kind: "specification",
		name: "a worker silent past its unit's bound and the silence grace while its process tree's CPU moves and stays within them, in the worker or in a child, is left to finish, never killed as lost"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				"overrun(\n\t\t\t\t\twork,\n\t\t\t\t\tgraced(boundOf(unit.value, phase, spec.stall, spec.bounding))\n\t\t\t\t)",
			replacement:
				"overrun(\n\t\t\t\t\t{ ...work, refresh: Effect.map(work.refresh, (read) => ({ ...read, effort: { ...read.effort, cpu: work.began.cpu, moving: work.began.moving, written: work.began.written } })) },\n\t\t\t\t\tgraced(boundOf(unit.value, phase, spec.stall, spec.bounding))\n\t\t\t\t)",
			why: "The parent's watch reads a worker's work as never moving, so a worker silent past its bound and grace is killed whatever it is doing, as the live clock's watch killed it: the slow worker's unit is lost; the slow-worker property fails. Only what each process ran, spent and wrote reads as its beginning's: a reading that is its beginning's whole, its threads' waits to run among it, shows every thread runnable then as held from running ever since, so its window never fills and the kill survived (17.0 s held of 17.0 s, 2026-12-26)."
		}
	]
})

export const silentBeforeReadying = property.exhaust(finite(boolean), {
	box: "a next unit with a need and one without",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(nextNeeds) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const planted = silencing(nextNeeds)
				const outcomes = yield* Effect.scoped(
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
							stall: 1000,
							bounding: "summed"
						})
						const silenced = yield* pool
							.evaluatorOf("only")
							.evaluate([shortCase(planted.silences, runnerLimits.deadline)], () => true, 0)
						yield* pool.retire(planted.silences)
						const next = yield* pool
							.evaluatorOf("only")
							.evaluate([shortCase(planted.next, runnerLimits.deadline)], () => true, 0)
						return Arr.map(Arr.flatten([...silenced, ...next]), (result) => result.outcome.kind)
					})
				)
				assert.deepEqual(outcomes, ["passed", "lost"])
			}),
	oracle: {
		kind: "specification",
		name: "a unit sent to a worker that can no longer say anything is reported lost within a load's bound and the silence grace"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				'\t\t\t\tQueue.offerUnsafe(events, { kind: "sent", worker, unit: Arr.headNonEmpty(sent).unit })\n',
			replacement: "",
			why: "A unit is watched only once its worker says it is readying it, as before: a worker that cannot get that word out (its main thread held, a load that never ends, a full channel) is never ended, so its unit is never reported and its search never returns (CATCH: a mutant's lease silent past an hour); this property's case hangs past its deadline."
		}
	]
})

export const lostNamesItsLeg = property.exhaust(finite(silenceSpace), {
	box: "a worker silenced between units by a loop that spends CPU and by a wait that spends none",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(silence) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const outcomes = yield* Effect.scoped(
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
							stall: 1000,
							bounding: "summed"
						})
						const silencer = silencerOf(silence)
						const silenced = yield* pool
							.evaluatorOf("only")
							.evaluate([shortCase(silencer, runnerLimits.deadline)], () => true, 0)
						yield* pool.retire(silencer)
						const next = yield* pool
							.evaluatorOf("only")
							.evaluate(
								[shortCase("src/runner/pool.fixtures.ts#passesAtOnce", runnerLimits.deadline)],
								() => true,
								0
							)
						return Arr.flatten([...silenced, ...next])
					})
				)
				assert.deepEqual(
					Arr.map(outcomes, (result) => result.outcome.kind),
					["passed", "lost"]
				)
				const lost = Arr.flatMap(outcomes, (result) =>
					result.outcome.kind === "lost" ? [result.outcome.report] : []
				)
				assert.deepEqual(
					Arr.map(lost, (report) => Str.includes(legSaid(silence))(report)),
					[true]
				)
				assert.deepEqual(
					Arr.map(lost, (report) => Str.includes('its last message "retired"')(report)),
					[true]
				)
				assert.deepEqual(
					Arr.map(lost, (report) => SPENT_FIRST_BY_ITS_MAIN_THREAD.test(report)),
					[silence === "spins"],
					"the report names what spent the bound, the worker's main thread first where it spins"
				)
			}),
	oracle: {
		kind: "specification",
		name: "a unit lost with a worker the pool ended names the leg of its watch that fired, the CPU its tree spent or how little it moved over how much wall time against which bound, what each thread and process of its tree spent over the watch, the most first, and the last message the worker sent"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				'\t\t\t\t\t\t\tworker.ended = Option.some({\n\t\t\t\t\t\t\t\tkind: "silent",\n\t\t\t\t\t\t\t\toverrun: event.overrun,\n\t\t\t\t\t\t\t\tspentBy: event.spentBy\n\t\t\t\t\t\t\t})\n',
			replacement: "",
			why: "The pool ends a silent worker without keeping the leg that fired, so its lost unit reads as a crash, as every lost report read before (SELECTWHOLE: thirteen kills unjudged, lost with nothing said); the property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: `\${overrunText(ending.overrun)}; \${ending.spentBy}\``,
			replacement: `\${overrunText(ending.overrun)}\``,
			why: "A worker ended past its CPU bound is reported by the total its tree spent alone, as it was, so a report cannot say which thread or process spent it: a worker ended at 16.0 s of CPU against its readying budget of 16.0 s, readying alone 0.1 to 0.5 s, named nothing of it (pool.test.ts workersTakeTheirPlaces on N-PIPE's tc-check5, 2026-12-14); the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: '\t\treturn Option.some(judged({ kind: "spent", spent, budget: bound.cpu }))',
			replacement:
				'\t\treturn Option.some(judged({ kind: "stalled", moved: spent, held: 0, over: 0, waited: 0, window: bound.stall }))',
			why: "A CPU runaway reported as a stall, so the report names the wrong leg; the spinning worker's case fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\t\t\tworker.heard = Option.some({ kind: received.kind, at: now })\n",
			replacement: "",
			why: "The worker's last message is never kept, so a lost report says it sent none; the property fails."
		}
	]
})

/**
 * A retire runs the first evaluation its worker ran of the property again, warm (runner/worker.ts retire), under the
 * pool's watch: a worker silenced as it does is ended, and the retire answers with the report of its end, never waiting
 * on it. The planted property passes its first case and, run again, stops its worker's process, its watchdog's thread
 * with it, which only the pool's watch ends, on its stall leg; or holds its main thread in a loop, which its watchdog
 * ends. The retire returns that one report, and the next unit passes on the worker that replaced it. Oracle: the
 * specification, over the retire's reports and the units' outcomes.
 */
export const aWorkerSilencedAsItRunsAPropertyAgainIsEndedAndReported = property.exhaust(
	finite(boolean),
	{
		box: "a property whose case, run again at its retire, stops its worker's process, and one whose case holds its main thread",
		needs: { checkout: Checkout.dir },
		situations: [],
		check:
			({ checkout }) =>
			(stops) =>
				Effect.gen(function* () {
					const root = yield* checkout
					const silence = stops ? "stops" : "spins"
					const seen = yield* Effect.scoped(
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
								stall: 1000,
								bounding: "summed"
							})
							const ran = yield* pool
								.evaluatorOf("only")
								.evaluate([shortCase(runAgainOf(silence), SLOW_WORKER_DEADLINE)], () => true, 0)
							const reports = yield* pool.retire(runAgainOf(silence))
							const next = yield* pool
								.evaluatorOf("only")
								.evaluate(
									[shortCase("src/runner/pool.fixtures.ts#passesAtOnce", runnerLimits.deadline)],
									() => true,
									0
								)
							return { outcomes: Arr.flatten([...ran, ...next]), reports }
						})
					)
					assert.deepEqual(
						{
							outcomes: Arr.map(seen.outcomes, (result) => result.outcome.kind),
							reports: Arr.map(seen.reports, Str.includes(endOfRunAgain(silence)))
						},
						{ outcomes: ["passed", "passed"], reports: [true] }
					)
				}),
		oracle: {
			kind: "specification",
			name: "a worker silenced while it runs a property's first evaluation again at its retire is ended, the retire answering with the report of its end, and the next unit runs on its replacement"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/pool.ts",
				original:
					"\t\t\t\t\t\tif (workers.get(worker.index) === worker) {\n\t\t\t\t\t\t\tworkers.delete(worker.index)\n\t\t\t\t\t\t}\n",
				replacement: "",
				why: "A worker that exited keeps its place: the pool forks no worker there, and the unit queued once its retire is answered is given to the exited worker, whose channel has closed, and waits for good; the next unit hangs."
			},
			{
				file: "packages/testing/src/runner/pool.ts",
				original:
					"overrun(\n\t\t\t\t\t\t\t\twork,\n\t\t\t\t\t\t\t\tgraced(evaluationBound(retiring.again, spec.bounding))\n\t\t\t\t\t\t\t)",
				replacement: "Effect.never",
				why: "The pool does not watch a worker as it runs a property again at its retire, so a worker stopped there is never ended and the retire waits on it for good, and the run with it; the stopped worker's case hangs."
			}
		]
	}
)

/**
 * A worker's first parse starts its parser as the runner's own process (syntax.ts parser): a property whose case is its
 * worker's first parse, and one whose case passes at once after it, each run on a fresh pool of one worker, observe
 * nothing past their keys and read nothing in their windows (Observed readBy), so both are cached with no conduct noted
 * (runner/affected.ts readerNotes): the parser's start, its compiler's executable looked up in its package and its
 * process, is no unit's. Oracle: the specification, over what the pool says each observed and read.
 */
export const aWorkersFirstParseIsNoneOfItsUnit = property.exhaust(finite(boolean), {
	box: "a property whose case is its worker's first parse, then one that passes at once, or the parse alone",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(thenAnother) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const seen = yield* Effect.scoped(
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
						const ids = [
							"src/runner/pool.fixtures.ts#parsesFirst",
							...(thenAnother ? ["src/runner/pool.fixtures.ts#passesAtOnce"] : [])
						]
						return yield* Effect.forEach(ids, (id) =>
							Effect.gen(function* () {
								const ran = yield* pool
									.evaluatorOf("only")
									.evaluate([shortCase(id, runnerLimits.deadline)], () => true, 0)
								yield* pool.retire(id)
								const observed = yield* pool.observed(id)
								return {
									outcomes: Arr.map(Arr.flatten(ran), (result) => result.outcome.kind),
									observed: Option.isSome(observed.unclean) || Option.isSome(observed.own),
									readBy: observed.readBy
								}
							})
						)
					})
				)
				assert.deepEqual(
					seen,
					Arr.map(thenAnother ? [0, 1] : [0], () => ({
						outcomes: ["passed"],
						observed: false,
						readBy: "none"
					}))
				)
			}),
	oracle: {
		kind: "specification",
		name: "a worker's parser is the runner's own process, so the unit whose case first parses, and every unit after it, observes nothing past its key and reads nothing in its windows"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/syntax.ts",
			original: "const parser: Effect.Effect<API, SyntaxUnread> = asInfrastructure(\n",
			replacement: "const parser: Effect.Effect<API, SyntaxUnread> = ((parse) => parse)(\n",
			why: "A worker's parser starts as its first parsing case's own work, as it did: the case's window reads the compiler's package to find its executable, and the compiler runs as the case's child under strace, so the unit that first parses reads past its key, its process the reader, and is noted for its conduct, keyed by the runner's own files (where once the guard read the child still running as the unit ended as unclean: 70 properties of grizzle's census 5 never cached); the property fails, that unit's reads its process's."
		}
	]
})

export const unreadMessageEndsItsWorker = property.exhaust(finite(boolean), {
	box: "a worker whose case sends its parent a message the pool's protocol does not read, then waits for nothing, and one whose case passes at once",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(unread) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const outcomes = yield* Effect.scoped(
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
							stall: 1000,
							bounding: "summed"
						})
						const evaluated = yield* pool
							.evaluatorOf("only")
							.evaluate([shortCase(speakerOf(unread), UNREAD_DEADLINE)], () => true, 0)
						return Arr.flatten(evaluated)
					})
				)
				assert.deepEqual(
					Arr.map(outcomes, (result) => result.outcome.kind),
					[unread ? "lost" : "passed"]
				)
				assert.deepEqual(
					Arr.map(
						Arr.flatMap(outcomes, (result) =>
							result.outcome.kind === "lost" ? [result.outcome.report] : []
						),
						(report) =>
							Str.includes("for a message it sent that the pool's protocol does not read")(report)
					),
					unread ? [true] : []
				)
			}),
	oracle: {
		kind: "specification",
		name: "a worker that sends a message the pool's protocol does not read is ended by the pool at once, its unit lost with the report saying why, and one that speaks the protocol passes"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				'\t\t\t\t\t\t\tworker.ended = Option.some({\n\t\t\t\t\t\t\t\tkind: "unread",\n\t\t\t\t\t\t\t\tmessage: Str.slice(0, OUTPUT_TAIL)(Inspectable.toStringUnknown(event.message, 0))\n\t\t\t\t\t\t\t})\n\t\t\t\t\t\t\tyield* endGroup(worker.child)\n',
			replacement: "",
			why: "A message the protocol does not read is dropped, as it was: a worker whose code no longer speaks the protocol (a mutant of case.ts made its \"done\" one the schema refuses) keeps its unit unanswered for the unit's whole bound, every case's deadline added up, so the toolchain's own census waited on one trial for hours; here the case runs to its deadline and is hung, and the property fails."
		}
	]
})

export const declaredWaitKept = property.exhaust(finite(declaredWaitDeadlines), {
	box: "a case that waits, declared, six of its pool's windows past its deadline, under two deadlines",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(deadline) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const outcomes = yield* Effect.scoped(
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
							stall: 1000,
							bounding: "summed"
						})
						const results = yield* pool
							.evaluatorOf("only")
							.evaluate([shortCase(WAITS_DECLARED, deadline)], () => true, 0)
							.pipe(
								waitingOn(
									"pool.test.ts declaredWaitKept's pool, its case in a declared wait of its own"
								)
							)
						return Arr.map(Arr.flatten(results), (result) => result.outcome.kind)
					})
				)
				assert.deepEqual(outcomes, ["passed"])
			}),
	oracle: {
		kind: "specification",
		name: "a case that waits, declared, on a resource other processes hold spends no stall: past its deadline and its pool's bound and grace in wall time, spending nothing, it is neither hung by its own guard nor killed by its pool, and passes"
	},
	kept: [
		{
			token: ReplayToken("src/runner/pool.test.ts#declaredWaitKept:-:0"),
			reason:
				"the shorter deadline's case, whose kill of the pool ignoring declared waits survived one whole-package run when its wait spanned two of the pool's windows, an idle worker read from /proc above the pool's floor in both (2026-11-22)",
			since: "2026-11-22"
		}
	],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\t\t\t\t\tyield* worker.told.entered\n",
			replacement: "",
			why: "The pool ignores a worker's declared waits, so it kills a worker whose case waits on another process's lease past its bound and grace, as the stall leg killed SELECTWHOLE's thirteen; the case is lost and the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"\tconst waited = Num.clamp(now.waited - window.last.waited, { minimum: 0, maximum: wall })\n",
			replacement: "\tconst waited = 0\n",
			why: "No guard counts a declared wait out of its stall leg, so the waiting case is hung, or its worker lost; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\twaits.spent + (waits.open > 0 ? wall - waits.since : 0)",
			replacement: "\twaits.spent",
			why: "An open wait's span counts only once it closes, so a wait longer than a deadline is a stall while it lasts; the property fails."
		}
	]
})

export const countedOnAWorker = property.exhaust(finite(countsEvery), {
	box: "a count's every from one case to more than the space holds, four of them",
	needs: { checkout: Checkout.dir },
	situations: ["one series for the whole space", "several series"],
	check:
		({ checkout }, c) =>
		(every) =>
			Effect.gen(function* () {
				c.note(every >= 64 ? "one series for the whole space" : "several series")
				const root = yield* checkout
				const answer = yield* poolOf({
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
				}).pipe(
					Effect.flatMap((pool) =>
						pool.evaluatorOf("only").count(
							{
								property: COUNTED,
								every,
								cpu: runnerLimits.deadline
							},
							0
						)
					),
					Effect.scoped
				)
				const here = yield* countWithin(countedValues, runnerLimits.deadline, every)
				assert.deepEqual(
					{
						answer:
							answer.kind === "counted"
								? Option.some({
										cases: answer.cases,
										starts: Arr.map(answer.starts, (start) =>
											Array.from(start.values.subarray(0, start.length))
										)
									})
								: Option.none()
					},
					{
						answer: Option.map(here, (counted) => ({
							cases: counted.cases,
							starts: Arr.map(counted.starts, (start) =>
								Array.from(start.values.subarray(0, start.length))
							)
						}))
					}
				)
			}),
	oracle: {
		kind: "second-implementation",
		name: "the space counted in this process (enumerate.ts countWithin), which a worker's count must match"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/case.ts",
			original: "\t\t\tcountWithin(drawing.spaceUnder(Option.none()), order.cpu, order.every),",
			replacement:
				"\t\t\tcountWithin(drawing.spaceUnder(Option.none()), order.cpu, order.every + 1),",
			why: "A worker's count gives the branch of every case but the one its order asks for, so an exhaustion's series start where no window does and its sketches overlap or skip cases; this property fails."
		}
	]
})

export const aWorkerKeptToASearchIsFreedAsItEnds = property.exhaust(finite(boolean), {
	box: "a planted search that fails and shrinks its failure, exploring or exhausting, then one that passes, in turn on a pool of one worker",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(exploring) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const verdicts = yield* poolOf({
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
				}).pipe(
					Effect.flatMap((pool) =>
						Effect.forEach(
							[
								pastZeroOf(exploring),
								{ id: "src/runner/pool.fixtures.ts#passesAtOnce", planted: passesAtOnce }
							],
							({ id, planted }) =>
								planted.search({
									id,
									seed: 1,
									limits: runnerLimits,
									evaluator: pool.evaluatorOf("only"),
									reach: "full",
									bestSoFar: unwritten
								})
						)
					),
					Effect.scoped
				)
				assert.deepEqual(
					Arr.map(verdicts, (verdict) => verdict.kind),
					["failed", "exhausted"]
				)
			}),
	oracle: {
		kind: "specification",
		name: "a search that ends frees the worker that kept to it (runner/schedule.ts Scheduler.ended), whatever its plan held ahead: the next search's units run on it"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\t\t\tscheduler.ended(property)\n",
			replacement: "",
			why: "The pool hears a search end but its scheduler does not: the one worker ran the shrink's last round with its budget's rounds ahead, keeps to the search past its end and takes no unit of the next, which waits for good; the property fails."
		},
		{
			file: "packages/testing/src/property.ts",
			original: "\t\tEffect.ensuring(ran, run.evaluator.ended(run.id))\n",
			replacement: "\t\tran\n",
			why: "A search ends without telling its evaluator, so the worker that ran its shrink's last round keeps to it for good and the next search's units wait; the property fails."
		}
	]
})

export const openDiesUnopened = property.exhaust(finite(boolean), {
	box: "a need's open that throws and one that dies",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(thrown) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const outcomes = yield* Effect.scoped(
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
						const dying = yield* pool
							.evaluatorOf("only")
							.evaluate([shortCase(dyingProperty(thrown), runnerLimits.deadline)], () => false, 0)
						const next = yield* pool
							.evaluatorOf("only")
							.evaluate([shortCase(silencing(false).next, runnerLimits.deadline)], () => false, 0)
						return Arr.map(Arr.flatten([...dying, ...next]), (result) =>
							result.outcome.kind === "unopened"
								? `unopened: ${Str.includes(DIED_OPENING)(result.outcome.message) ? "the open's defect" : result.outcome.message}`
								: result.outcome.kind
						)
					})
				)
				assert.deepEqual(outcomes, ["unopened: the open's defect", "passed"])
			}),
	oracle: {
		kind: "specification",
		name: "a need whose open dies refuses its property's cases as unopened, with the defect, and the worker goes on"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/case.ts",
			original: "\t\t\t(cause) => !Cause.hasInterruptsOnly(cause),",
			replacement: "\t\t\t() => false,",
			why: "A need's open that dies ends its worker, as before: the worker's main effect fails, it says so to the parent and exits 0, and its unit is lost with nothing written (GZ-NETWORK: admission.test.ts's property lost its worker readying, \"ended (exit 0)\"); this property fails."
		}
	]
})

export const closedOnReturn = property.exhaust(finite(boolean), {
	box: "a run of the planted package, twice",
	needs: { directory: Scratch.dir },
	situations: [],
	check:
		({ directory }) =>
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				const scratch = yield* directory
				const root = yield* releasingRoot(scratch, { millis: 0, yielding: false })
				const released = yield* Effect.scoped(
					Effect.gen(function* () {
						const outcome = yield* runPackage({
							root,
							reach: "full",
							properties: { kind: "selected", selected: [], seed: Seed.make(1) }
						})
						const files = yield* fs.readDirectory(root)
						return {
							failed: Arr.filter(outcome.properties, (ran) => ran.verdict.kind === "failed").length,
							released: Arr.filter(files, (file) => Str.startsWith(RELEASED)(file)).length
						}
					})
				)
				assert.deepEqual(
					{ failed: released.failed, released: released.released > 0 },
					{ failed: 0, released: true }
				)
			}),
	oracle: {
		kind: "specification",
		name: "a run's pool is closed when runPackage returns: every worker has ended and released what its services held, before the caller goes on"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/run.ts",
			original: "\t\t\t\t\tconst pool = yield* poolOf({ ...spec, places: placesOf(width) })\n",
			replacement:
				"\t\t\t\t\tconst pool = yield* Effect.provideServiceEffect(poolOf({ ...spec, places: placesOf(width) }), Scope.Scope, Scope.make())\n",
			why: "A run's pool stays open past its properties, in a scope nothing closes, as it stayed open in its caller's scope before: its workers hold what their services drew (a lease's permit) while the caller goes on, as the kills' trials a run judged after its searches once waited for it (GZ-NETWORK: 32 network modules hung, 64 idle workers holding their leases and five trials waiting on the lease gate); this property fails. The pool is made in a scope of its own inside the run's, so the kill gives the pool its scope: one that left the run's own scope open closed the pool all the same, and survived."
		}
	]
})

export const aWorkerStillClosingIsWaitedForNeverEndedByAClock = property.exhaust(finite(boolean), {
	box: "a run of the planted package whose services' release works the pool's former close grace of CPU, SILENCE_GRACE_MILLIS, in one stretch of its main thread or in steps between which it yields",
	needs: { directory: Scratch.dir },
	situations: [],
	check:
		({ directory }) =>
		(yielding) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				const scratch = yield* directory
				const root = yield* releasingRoot(scratch, { millis: SILENCE_GRACE_MILLIS, yielding })
				const released = yield* Effect.scoped(
					Effect.gen(function* () {
						const outcome = yield* runPackage({
							root,
							reach: "full",
							properties: { kind: "selected", selected: [], seed: Seed.make(1) }
						})
						const files = yield* fs.readDirectory(root)
						return {
							failed: Arr.filter(outcome.properties, (ran) => ran.verdict.kind === "failed").length,
							released: Arr.filter(files, (file) => Str.startsWith(RELEASED)(file)).length
						}
					})
				)
				assert.deepEqual(
					{ failed: released.failed, released: released.released > 0 },
					{ failed: 0, released: true },
					"every worker's release ran to its end before its pool's close returned: none ended while it worked"
				)
			}),
	oracle: {
		kind: "specification",
		name: "a pool's close waits for each worker to exit on its own while its close works, however long (runner/pool.ts workerClosed), so a release longer than any fixed grace runs to its end: its file is written"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				"\t\t\t\twatchedWork(worker).pipe(\n\t\t\t\t\tEffect.flatMap((work) => overrun(work, loadBoundOf(spec.stall))),\n",
			replacement:
				"\t\t\t\twatchedWork(worker).pipe(\n\t\t\t\t\tEffect.flatMap((work) =>\n\t\t\t\t\t\tEffect.raceFirst(\n\t\t\t\t\t\t\toverrun(work, loadBoundOf(spec.stall)),\n\t\t\t\t\t\t\tEffect.sleep(Duration.millis(SILENCE_GRACE_MILLIS)).pipe(Effect.andThen(overrun(work, boundOver(0, spec.stall))))\n\t\t\t\t\t\t)\n\t\t\t\t\t),\n",
			why: "The pool's close ends a worker at a fixed grace, as before lane TEARDOWN: a worker whose release works longer than SILENCE_GRACE_MILLIS is killed mid-finalizer by SIGKILL on the normal path, what its services held never released; this property fails, no file written."
		}
	]
})

export const workersTakeTheirPlaces = property.exhaust(
	finite((source) => {
		const of = source.draw(int(2, 8))
		return { at: source.draw(int(1, of - 1)), of }
	}),
	{
		box: "a place past the first among two to eight",
		needs: { checkout: Checkout.dir },
		situations: [],
		check:
			({ checkout }) =>
			({ at, of }) =>
				Effect.gen(function* () {
					const root = yield* checkout
					const results = yield* poolOf({
						entry: WORKER_ENTRY,
						root,
						cwd: root,
						env: workerEnvironmentOf([], process.env),
						compile: sharedStore,
						places: { at: [at], of: widthOf(of) },
						kinds: { only: { execArgv: process.execArgv, coverage: "none" } },
						served: Option.none(),
						runs: [],
						stall: needStallMillis,
						bounding: "summed"
					}).pipe(
						Effect.flatMap((pool) =>
							pool
								.evaluatorOf("only")
								.evaluate([placedCase(at, of, runnerLimits.deadline)], () => false, 0)
						),
						Effect.scoped
					)
					assert.deepEqual(
						Arr.map(Arr.flatten(results), (result) => result.outcome.kind),
						["passed"]
					)
				}),
		oracle: {
			kind: "specification",
			name: "a pool's worker reports the place its pool gives it, among as many places as the pool says there are"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/pool.ts",
				original: "String(Arr.get(spec.places.at, index).pipe(Option.getOrElse(() => index)))",
				replacement: "String(index)",
				why: "A worker reports its index in its own pool as its place, as before: every lease's workers report place 0 and take their leases on one member of the family (GZ-NETWORK: kill trials waiting 300 s at substrate_lease_gate); this property fails."
			}
		]
	}
)

export const leasesTakeDistinctPlaces = property.explore(
	(source) => {
		const width = source.draw(int(1, 8))
		return { width, leases: source.draw(array(int(1, width), { min: 1, max: 12 })) }
	},
	{
		needs: {},
		situations: ["more places asked at once than the width holds", "all at once within the width"],
		check:
			(_resources, c) =>
			({ width, leases }) =>
				Effect.gen(function* () {
					c.note(
						Num.sumAll(leases) > width
							? "more places asked at once than the width holds"
							: "all at once within the width"
					)
					const { placesFor } = placesLeased(widthOf(width))
					const held = new Set<number>()
					const clashes: Array<number> = []
					let most = 0
					yield* Effect.forEach(
						leases,
						(workers) =>
							Effect.scoped(
								Effect.gen(function* () {
									const taken = yield* placesFor(widthOf(workers))
									for (const place of taken) {
										if (held.has(place) || place < 0 || place >= width) {
											clashes.push(place)
										}
										held.add(place)
									}
									most = Math.max(most, held.size)
									yield* Effect.yieldNow
									for (const place of taken) {
										held.delete(place)
									}
								})
							),
						{ concurrency: "unbounded", discard: true }
					)
					assert.deepEqual({ clashes, within: most <= width }, { clashes: [], within: true })
				}),
		oracle: {
			kind: "specification",
			name: "the places leases hold at once are distinct and within the pool's width, a lease waiting while too few are free"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/lease.ts",
				original: "\t\t\t\t\t\tEffect.sync(() => free.splice(0, workers)),",
				replacement: "\t\t\t\t\t\tEffect.sync(() => free.slice(0, workers)),",
				why: "A lease takes the first free places without taking them out, so leases open at once share places, as every lease's place 0 did before; this property fails."
			},
			{
				file: "packages/testing/src/runner/lease.ts",
				original: "\t\t\t\tEffect.andThen(leasing.take(workers), () =>",
				replacement: "\t\t\t\tEffect.andThen(Effect.void, () =>",
				why: "A lease takes its places without waiting for them to be free, so more workers are leased at once than the width holds; this property fails."
			}
		]
	}
)

export const startsNever = property.exhaust(finite(boolean), {
	box: "a unit of a property with needs and one without",
	needs: { directory: Scratch.dir },
	situations: [],
	check:
		({ directory }) =>
		(needs) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const root = yield* unreadyRoot(scratch)
				const results = yield* poolOf({
					entry: WORKER_ENTRY,
					root,
					cwd: root,
					env: workerEnvironmentOf([], process.env),
					compile: sharedStore,
					places: placesOf(widthOf(1)),
					kinds: { only: { execArgv: process.execArgv, coverage: "none" } },
					served: Option.none(),
					runs: [],
					stall: 1000,
					bounding: "summed"
				}).pipe(
					Effect.flatMap((pool) =>
						pool
							.evaluatorOf("only")
							.evaluate([shortCase(loopingProperty(needs), 100)], () => true, 0)
					),
					Effect.scoped
				)
				assert.deepEqual(
					Arr.map(Arr.flatten(results), (result) =>
						result.outcome.kind === "lost"
							? Str.includes("was not ready within a load's bound")(result.outcome.report)
							: false
					),
					[true]
				)
			}),
	oracle: {
		kind: "specification",
		name: "a worker whose runner config's load never ends is ended within a load's bound and the grace, its units lost"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\tif (!unstartable.has(worker.of)) {\n",
			replacement: "\t\t\t\tif (unstartable.size >= 0) {\n",
			why: "A kind's later failure replaces its first as its report: the worker not ready within a load's bound is ended, and its exit's report, which says only that it ended before it was ready, is what its units are lost with; the property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: '\t\t\tQueue.offerUnsafe(events, { kind: "forked", worker })\n',
			replacement: "",
			why: "A worker is watched only once it is ready, as before: one whose runner config's load never ends (CATCH: a mutant of grizzle's engine, which the runner config's support loads) is never ended, nor its units given back, and its search never returns; this property's case hangs past its deadline."
		}
	]
})

export const aPoolNoWorkerCanStartAnswersEveryUnitLost = property.exhaust(
	finite((source) => source.draw(element(LATER_ASKS))),
	{
		box: "a batch, then a batch or a list, asked of a pool of one worker that fails as it starts",
		needs: { directory: Scratch.dir },
		situations: [],
		check:
			({ directory }) =>
			(later) =>
				Effect.gen(function* () {
					const scratch = yield* directory
					const root = yield* startlessRoot(scratch)
					const answered = yield* Effect.scoped(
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
								stall: 1000,
								bounding: "summed"
							})
							const first = yield* Effect.map(
								pool
									.evaluatorOf("only")
									.evaluate([shortCase(loopingProperty(false), 100)], () => true, 0),
								(results) => Arr.map(Arr.flatten(results), (result) => result.outcome.kind)
							)
							const asked = yield* Effect.forkChild(askedLater(pool.evaluatorOf("only"), later), {
								startImmediately: true
							})
							const polled = asked.pollUnsafe()
							yield* Fiber.interrupt(asked)
							return {
								first,
								later:
									polled === undefined
										? ["unanswered"]
										: Exit.match(polled, {
												onFailure: () => ["failed"],
												onSuccess: (kinds) => kinds
											})
							}
						})
					)
					assert.deepEqual(answered, { first: ["lost"], later: ["lost"] })
				}),
		oracle: {
			kind: "specification",
			name: "a pool none of whose workers can start answers every unit lost, one queued after its last worker broke as it is queued, before the search that asked takes its next step"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/pool.ts",
				original: "\t\t\t\tlostKinds.set(kind, failure)\n",
				replacement: "",
				why: "A pool whose every worker broke gives back lost only the units queued or sent by then, as before (KILLGATE-HANG): one queued later, the list or the batch a search isolating a lost case asks for (runner/search.ts witnessOf), waits for a worker the pool will not fork, as every kill's probe of a mutant that throws as a module every worker imports loads did, a kills run that never ended; the later unit is unanswered at the search's next step and this property fails."
			},
			{
				file: "packages/testing/src/runner/pool.ts",
				original: "\t\t\tintake(unit)\n",
				replacement: "\t\t\tscheduler.enqueue(unit)\n",
				why: "A unit is queued whatever the pool's workers can do, so one queued after the last worker broke waits for a worker the pool will not fork; the later unit is unanswered at the search's next step and this property fails."
			}
		]
	}
)

export const slowStartKept = property.exhaust(finite(int(0, 1)), {
	box: "a package whose runner config's load works slowly past a load's bound and the grace in wall time",
	needs: { directory: Scratch.dir },
	situations: [],
	check:
		({ directory }) =>
		() =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const root = yield* slowStartRoot(scratch)
				const outcomes = yield* poolOf({
					entry: WORKER_ENTRY,
					root,
					cwd: root,
					env: workerEnvironmentOf([], process.env),
					compile: sharedStore,
					places: placesOf(widthOf(1)),
					kinds: { only: { execArgv: process.execArgv, coverage: "none" } },
					served: Option.none(),
					runs: [],
					stall: 1000,
					bounding: "summed"
				}).pipe(
					Effect.flatMap((pool) =>
						Effect.map(
							pool
								.evaluatorOf("only")
								.evaluate([shortCase(SLOW_START_PROPERTY, SLOW_WORKER_DEADLINE)], () => true, 0),
							(results) => Arr.map(Arr.flatten(results), (result) => result.outcome.kind)
						)
					),
					Effect.scoped
				)
				assert.deepEqual(outcomes, ["passed"])
			}),
	oracle: {
		kind: "specification",
		name: "a worker whose start runs past a load's bound and the grace in wall time while its process tree's CPU moves and stays within them is left to start, never ended as one that cannot"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "overrun(work, graced(loadBoundOf(spec.stall)))",
			replacement:
				"overrun({ ...work, refresh: Effect.map(work.refresh, (read) => ({ ...read, effort: { ...read.effort, cpu: work.began.cpu, moving: work.began.moving, written: work.began.written } })) }, graced(loadBoundOf(spec.stall)))",
			why: "The parent reads a starting worker's work as never moving, so its start is judged by the live clock, as the pool's sleep judged it: a worker past a load's bound and the grace in wall time is ended as one that cannot start whatever it is doing, and the slowly starting package's unit is lost; this property fails. Only what each process ran, spent and wrote reads as its beginning's (slowWorkerKept's kill says why)."
		}
	]
})

export const workersEndWithTheirParent = property.exhaust(finite(boolean), {
	box: "a worker whose parent is killed, held loading a runner config for ever, or running away for ever with a child it started",
	needs: { checkout: Checkout.dir, directory: Scratch.dir },
	situations: [],
	check:
		({ checkout, directory }) =>
		(runsAway) =>
			Effect.gen(function* () {
				const dir = yield* checkout
				const scratch = yield* directory
				const found = yield* heldProgram(orphansProgram(dir), {
					root: runsAway ? dir : yield* unreadyRoot(scratch),
					held: runsAway ? RUNAWAY : loopingProperty(false),
					pidFile: `${scratch}/worker`,
					childFile: `${scratch}/child`,
					child: runsAway
				})
				yield* Effect.sync(() => process.kill(found.program, "SIGKILL")).pipe(
					Effect.andThen(Effect.forEach(found.held, (pid) => exitOf(pid, scratch))),
					Effect.ensuring(Effect.forEach(found.held, ended))
				)
				assert.equal(found.held.length, runsAway ? 2 : 1)
			}),
	oracle: {
		kind: "specification",
		name: "a worker whose parent is killed ends, with every process it started in its group, even with its main thread held: each one's exit, waited on, never timed"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/intercept.ts",
			original: "'{ while read -r _; do :; done; kill -KILL 0; }",
			replacement: "'{ while read -r _; do :; done; }",
			why: "A worker's watcher sees its parent gone and ends nothing, as if the worker were not bound to its parent, as before its orphan guard: leading a process group of its own, a worker outlives a parent killed with no finalizer run, and one whose main thread is held runs on for ever with the children it started (kill trials left such workers and their programs at a core each for hours); this property fails."
		}
	]
})

/**
 * A helper a need left running moves the case that waits on it, its work carried, whoever started it: a pool of one
 * worker evaluates a planted case that blocks over a socket on a helper burning two and a half or four of the case's
 * one-second deadlines of CPU, and the case passes. The helper is the run's, started and stated in the pool's process as
 * a run need's open in the runner's process states it (pool.fixtures.ts runHelperStarted) and sent to the worker
 * (runner/protocol.ts ToWorker `runs`); or a worker need's, started by the planted property's need in the worker,
 * whose open's judge states it (runner/opening.ts judgedGroup). The case's guard in the worker reads either as the
 * case's, under the worker's own watchdog. Oracle: the specification, over the case's outcome as the pool gives it back.
 */
export const aHelperMovesTheCaseWaitingOnIt = property.exhaust(finite(helperRuns), {
	box: "a helper the run's process or a worker's need started, burning two and a half or four of a case's deadlines of CPU for a planted case on a pool of one worker",
	needs: { checkout: Checkout.dir, directory: Scratch.dir },
	situations: [],
	check:
		({ checkout, directory }) =>
		(run) =>
			Effect.scoped(
				Effect.gen(function* () {
					const root = yield* checkout
					const scratch = yield* directory
					const socket = `${scratch}/helper.sock`
					if (run.home === "the run's") {
						yield* runHelperStarted(socket, run.burn)
					}
					const pool = yield* poolOf({
						entry: WORKER_ENTRY,
						root,
						cwd: root,
						env: {
							...workerEnvironmentOf([], process.env),
							[HELPER_SOCKET]: socket,
							[HELPER_BURN]: String(run.burn)
						},
						compile: sharedStore,
						places: placesOf(widthOf(1)),
						kinds: { only: { execArgv: process.execArgv, coverage: "none" } },
						served: Option.none(),
						runs: [],
						stall: needStallMillis,
						bounding: "summed"
					})
					const results = yield* pool
						.evaluatorOf("only")
						.evaluate([helperCaseOf(run.home)], () => true, 0)
					assert.deepEqual(
						Arr.map(Arr.flatten(results), (result) => result.outcome.kind),
						["passed"]
					)
				})
			),
	oracle: {
		kind: "specification",
		name: "a need's helper, the run's or a worker need's, moves every case that waits on it, its work carried"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original: '{ kind: "runs", values: spec.runs, helpers: helpersKnown() } satisfies RunsOrder',
			replacement: '{ kind: "runs", values: spec.runs, helpers: [] } satisfies RunsOrder',
			why: "A worker told none of its run's helpers reads none of their work, so a case blocked on a server a run need left running is judged stalled; the property fails."
		},
		{
			file: "packages/testing/src/runner/worker.ts",
			original: "\thelpersStated(told.value.helpers)\n",
			replacement: "",
			why: "A worker that drops the helpers its runner sent reads none of their work, so a case blocked on its run's server is judged stalled; the property fails."
		},
		{
			file: "packages/testing/src/runner/opening.ts",
			original: ").pipe(helpersNamed, Effect.raceFirst(",
			replacement: ").pipe(Effect.raceFirst(",
			why: "An open that states nothing it left running leaves its helpers unknown, so a case blocked on its worker need's server is judged stalled; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\treturn effortOf(main, [theirs, served, helped])\n",
			replacement: "\t\t\treturn effortOf(main, [theirs, served])\n",
			why: "A case's guard reads none of its needs' helpers' work, so a case blocked on a stage's server working for it is judged stalled; the property fails."
		}
	]
})

/**
 * A worker sent a message its protocol does not read fails, saying so, where it once read the message as its parent
 * gone and ended clean ("exit 0"), saying nothing: the planted case hands its own worker such a message, as though its
 * parent sent it, then waits for nothing, and the unit is lost with a report whose worker's last words name the
 * message. The worker tells why it failed inside its scope, before any finalizer of it runs, so a need of the planted
 * property whose release never ends neither holds nor hides it: the pool's watch ends that worker, and its report
 * names the message all the same. Oracle: the specification, over the unit's outcome and report.
 */
export const anUnreadOrderFailsItsWorkerSayingWhy = property.exhaust(finite(boolean), {
	box: "a worker handed a message its protocol does not read, its property's needs released at once or never",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(held) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const outcomes = yield* Effect.scoped(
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
							stall: 1000,
							bounding: "summed"
						})
						const evaluated = yield* pool
							.evaluatorOf("only")
							.evaluate([shortCase(unreadOrderOf(held), UNREAD_DEADLINE)], () => true, 0)
						return Arr.flatten(evaluated)
					})
				)
				assert.deepEqual(
					Arr.map(outcomes, (result) =>
						result.outcome.kind === "lost"
							? Str.includes(UNREAD_ORDER_SAID)(result.outcome.report)
							: result.outcome.kind
					),
					[true]
				)
			}),
	oracle: {
		kind: "specification",
		name: "a worker sent a message its protocol does not read fails saying so, before its scope's finalizers, and its unit is lost with that said"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/worker.ts",
			original: "\t\t\t\t\treturn orderOf(schema, inbound.payload)\n",
			replacement:
				"\t\t\t\t\treturn Effect.orElseSucceed(orderOf(schema, inbound.payload), () => Option.none())\n",
			why: "A message the worker cannot read is read as its parent gone, as worker.ts's decodeUnknownOption did: the worker ends clean, exit 0, saying nothing, and the unit is lost with no cause; both cases fail."
		},
		{
			file: "packages/testing/src/runner/worker.ts",
			original:
				'\tEffect.tapCause((cause) => send({ kind: "failed", message: String(cause) })),\n\tEffect.scoped,\n',
			replacement:
				'\tEffect.scoped,\n\tEffect.tapCause((cause) => send({ kind: "failed", message: String(cause) })),\n',
			why: "The worker tells why it failed only once its scope's finalizers have run, as its catchCause outside the scope did: a need whose release never ends holds the word for good, and the pool's watch ends the worker with nothing said; the held case fails."
		}
	]
})

/**
 * A worker holds its run's run need values (runner/protocol.ts RunsOrder, the first message its pool sends as it
 * forks it) before it says it is ready, so one that cannot read them fails before it is ready and is not forked again:
 * the pool answers every unit lost with the worker's own word for why, where a worker that read them only once ready
 * ended clean for each and was forked again without bound. Values it can read run the unit. Oracle: the specification,
 * over the unit's outcome and whether a worker's end answered it.
 */
export const aWorkerThatCannotReadItsRunsIsNotForkedAgain = property.exhaust(finite(boolean), {
	box: "a pool whose run need values a worker cannot read, and one whose it can",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(unread) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const outcomes = yield* Effect.scoped(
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
							runs: unread ? UNREAD_RUNS : [],
							stall: 1000,
							bounding: "summed"
						})
						const evaluated = yield* pool
							.evaluatorOf("only")
							.evaluate([shortCase(PASSES, runnerLimits.deadline)], () => true, 0)
						return Arr.flatten(evaluated)
					})
				)
				assert.deepEqual(
					Arr.map(outcomes, (result) =>
						result.outcome.kind === "lost"
							? {
									said: Str.includes(UNREAD_ORDER_SAID)(result.outcome.report),
									ended: Str.includes("ended (")(result.outcome.report)
								}
							: result.outcome.kind
					),
					[unread ? { said: true, ended: false } : "passed"]
				)
			}),
	oracle: {
		kind: "specification",
		name: "a worker that cannot read its run need values fails before it is ready, so the pool answers its units lost with why and forks it no more"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/worker.ts",
			original: "\tconst told = yield* nextOrder(RunsOrder)\n",
			replacement:
				'\tyield* send({ kind: "ready", cpu: 0, millis: 0 })\n\tconst told = yield* nextOrder(RunsOrder)\n',
			why: "The worker says it is ready before it holds its run need values, as it did when the pool sent them at its ready: one that cannot read them ends after it is ready, its unit lost with its end, and is forked again for good; the unread case fails."
		}
	]
})

/**
 * A worker's retire of a property is waited on exactly where the worker runs its first evaluation there again: the
 * pool records a property's first evaluation on a worker from the worker's own answer (runner/protocol.ts FirstNoted),
 * never from the unit's work, so a series of the run's sample answered unsampled once the sample was cut, which ran no
 * case, is no first evaluation, and its property's retire is answered at once, where the pool once waited on an
 * answer the worker never sends until its watch ended that healthy worker and reported the retire lost. A series run
 * whole is one, and its retire runs it again and answers. Either way the next unit runs on the same worker. Oracle: the
 * specification, over the retire's reports, the next unit's outcome and the workers the pool forked.
 */
export const aRetireIsWaitedOnOnlyWhereItsWorkerRunsItAgain = property.exhaust(finite(boolean), {
	box: "a series of the run's sample answered unsampled after a cut, and one run whole, each then retired",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(cut) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const seen = yield* Effect.scoped(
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
							stall: 1000,
							bounding: "summed"
						})
						if (cut) {
							yield* pool.cut
						}
						const ran = yield* pool
							.evaluatorOf("only")
							.series([sampledPass(runnerLimits.deadline)], 0)
						const reports = yield* pool.retire(PASSES)
						const next = yield* pool
							.evaluatorOf("only")
							.evaluate([shortCase(PASSES, runnerLimits.deadline)], () => true, 0)
						const usage = yield* pool.usage
						return {
							ran: Arr.map(ran, (series) => series.ran),
							reports,
							next: Arr.map(Arr.flatten(next), (result) => result.outcome.kind),
							workers: usage.workers.length
						}
					})
				)
				assert.deepEqual(seen, {
					ran: [cut ? 0 : 1],
					reports: [],
					next: ["passed"],
					workers: 1
				})
			}),
	oracle: {
		kind: "specification",
		name: "a retire is waited on only where its worker ran a case of the property, so a cut series' retire is answered at once and its worker kept"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original: '\t\t\t\tcase "unsampled":\n\t\t\t\t\treturn unsampled\n',
			replacement:
				'\t\t\t\tcase "unsampled":\n\t\t\t\t\tworker.ran.set(unit.property, unit.work)\n\t\t\t\t\treturn unsampled\n',
			why: "The pool takes an unsampled series for its property's first evaluation on its worker, as finish's firstEvaluationOf of the unit's work did: its retire waits on an answer the worker never sends, until the watch ends that healthy worker and the retire is reported lost; the cut case fails."
		}
	]
})

/**
 * The CPU a pool holds of its workers is never less than the parts it holds of them (their starts', their properties'
 * readyings', cases' and runs again): every message of a worker that tells its pool a part tells the worker's CPU so
 * far beside it (runner/protocol.ts FromWorker), whichever message was the worker's last. A worker's whole was once
 * told by its ready, its units' answers and its drains alone, so the CPU of a run again (told by a retire's answer) and
 * of a readying whose unit was never answered (its worker ended in the case) were parts of no whole, and a run's
 * report stated its workers' rest (runner/usage.ts workersOther) as less than nothing. Oracle: the specification, over
 * the pool's usage once a property whose case spends SPENT_MILLIS of its worker's CPU is run and retired, and once a
 * property's worker is ended in its first case.
 */
export const aWorkersCpuHoldsEveryPartItsPoolHolds = property.exhaust(finite(boolean), {
	box: "a worker whose last message is a retire's answer, its run again spending its CPU, and one whose last is a readying's, ended in its first case",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(retired) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const seen = yield* Effect.scoped(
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
							stall: 1000,
							bounding: "summed"
						})
						const evaluated = yield* pool
							.evaluatorOf("only")
							.evaluate(
								[
									retired
										? shortCase(SPENDS, runnerLimits.deadline)
										: shortCase(speakerOf(true), UNREAD_DEADLINE)
								],
								() => true,
								0
							)
						const reports = retired ? yield* pool.retire(SPENDS) : []
						const usage = yield* pool.usage
						return {
							outcomes: Arr.map(Arr.flatten(evaluated), (result) => result.outcome.kind),
							reports,
							usage
						}
					})
				)
				const whole = Num.sumAll(Arr.map(seen.usage.workers, (worker) => worker.reported))
				const starts = Num.sumAll(Arr.map(seen.usage.workers, (worker) => worker.started))
				const readyings = Num.sumAll(Arr.map(seen.usage.properties, (one) => one.readyingCpu))
				const cases = Num.sumAll(Arr.map(seen.usage.properties, (one) => one.casesCpu))
				assert.deepEqual(
					{
						outcomes: seen.outcomes,
						reports: seen.reports,
						workers: seen.usage.workers.length,
						started: starts > 0,
						readied: readyings > 0,
						spent: readyings + cases >= (retired ? 2 * SPENT_MILLIS : 0)
					},
					{
						outcomes: [retired ? "passed" : "lost"],
						reports: [],
						workers: 1,
						started: true,
						readied: true,
						spent: true
					}
				)
				assert.ok(
					whole >= starts + readyings + cases,
					`the pool holds ${whole} ms of its workers' CPU, less than the parts it holds of it: their starts' ${starts} ms, their readyings' ${readyings} ms and their cases' ${cases} ms`
				)
			}),
	oracle: {
		kind: "specification",
		name: "the CPU a pool holds of its workers is at least their starts', their properties' readyings' and their cases', whichever message was a worker's last"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				"\t\t\t\t\t\t\t\tworker.usage.reported = received.total\n\t\t\t\t\t\t\t\tconst rerun = received.rerun\n",
			replacement: "\t\t\t\t\t\t\t\tconst rerun = received.rerun\n",
			why: "A retire's answer tells the pool its run again's CPU and not the worker's so far, as it did: a worker whose last message it is holds the run again in its parts and not in its whole, so the workers' rest is stated as less than nothing; the retired case fails, its whole a run again's SPENT_MILLIS short of its parts."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original:
				"\t\t\t\t\t\t\t\tworker.usage.reported = received.total\n\t\t\t\t\t\t\t\tOption.map(\n",
			replacement: "\t\t\t\t\t\t\t\tOption.map(\n",
			why: "A readying's message tells the pool the readying's CPU and not the worker's so far, as it did: a worker ended before its unit's answer holds that readying in its parts and not in its whole, which stays its start's; the case of the worker ended in its first case fails, its whole less than its parts by the readying."
		}
	]
})

/**
 * A unit is answered before the cleanups of the cases it stopped as hung (runner/case.ts Stopped) are drained, and
 * independently of them: its worker answers as its last case ends, saying it drains them still, and the pool gives
 * that worker nothing and watches its drain under the unit's own bound (pool.ts Draining). So a stopped case whose
 * cleanup never ends is answered hung, the verdict its own guard gave it, and costs its worker alone, which the watch
 * ends; the next unit, asked with it (held by that worker, unstarted) or after it, runs on the worker that replaced
 * it. The worker once drained inside the unit, before its answer, so the pool ended it with the unit unanswered and
 * reported the hung case lost, a verdict of no one (a kill's trial unjudged where its mutant hung); and before that it
 * drained after the answer under no watch, holding its next unit for ever. A case that passes holds nothing, and its
 * worker runs the next unit. Oracle: the specification, over the two units' outcomes and the workers the pool forked.
 */
export const aStoppedCaseIsAnsweredBeforeItsDrain = property.exhaust(finite(stoppedThenNext), {
	box: "a case that hangs, its cleanup never ending, and one that passes, each before a unit that passes, asked with it or after it",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		({ stuck, next }) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const seen = yield* Effect.scoped(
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
							stall: 1000,
							bounding: "summed"
						})
						const first = shortCase(
							stuck ? CLEANUP_NEVER_ENDS : PASSES,
							CLEANUP_NEVER_ENDS_DEADLINE
						)
						const second = shortCase(PASSES, runnerLimits.deadline)
						const evaluated = yield* Effect.forEach(
							next === "with it" ? [[first, second]] : [[first], [second]],
							(batches) => pool.evaluatorOf("only").evaluate(batches, () => false, 0)
						)
						const usage = yield* pool.usage
						return {
							outcomes: Arr.map(
								Arr.flatten(Arr.flatten(evaluated)),
								(result) => result.outcome.kind
							),
							workers: usage.workers.length
						}
					})
				)
				assert.deepEqual(seen, {
					outcomes: [stuck ? "hung" : "passed", "passed"],
					workers: stuck ? 2 : 1
				})
			}),
	oracle: {
		kind: "specification",
		name: "a unit is answered before its stopped cases are drained, so a cleanup that never ends leaves its case hung and costs its worker alone, the next unit run on a fresh one"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/worker.ts",
			original:
				"\t\t\tconst first = noted(property, made, unit.work, done)\n\t\t\tconst draining = stopped.holding()\n",
			replacement:
				"\t\t\tyield* stopped.drained\n\t\t\tconst first = noted(property, made, unit.work, done)\n\t\t\tconst draining = stopped.holding()\n",
			why: "A unit's stopped cases are drained before its answer, as they once were: a cleanup that never ends holds the answer until the pool's watch of the evaluation ends the worker, and the hung case is reported lost with it; both stuck cases fail."
		},
		{
			file: "packages/testing/src/runner/worker.ts",
			original: "\t\t\tconst draining = stopped.holding()\n",
			replacement: "\t\t\tconst draining = false\n",
			why: "The worker's answer never says it drains: the pool takes a worker its cleanup holds for a free one, gives it the unit asked after, watches that unit's import over the drain and loses it with the worker it ends, and a unit asked with it waits unstarted on a worker under no watch; both stuck cases fail."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\tOption.isNone(worker.rerunning) &&\n\t\t\tOption.isNone(worker.draining)\n",
			replacement: "\t\t\tOption.isNone(worker.rerunning)\n",
			why: "A draining worker counts as free: the unit asked after the stuck one is given to the worker its cleanup holds, and is lost with it as the drain's watch ends it, where it waits for the worker that replaces it; the stuck case asked after fails."
		}
	]
})

/**
 * A stopped case's cleanup that ends is waited for, by its worker and its pool alike: the worker drains it after the
 * unit's answer and tells the pool when it has ended (runner/protocol.ts `drained`), which frees the worker for its
 * next unit, so a slow cleanup costs no worker; and a worker whose pool closes meanwhile drains it before its own
 * scope closes, so no need is released under a cleanup that may still use it. The planted cleanup ends past the
 * grace and journals that it did, and the need its property holds journals its release (pool.fixtures.ts
 * cleanupEndsLate). Oracle: the specification, over the stopped unit's outcome, the next unit's where one is asked,
 * the workers the pool forked and the journal's order.
 */
export const aStoppedCaseIsDrainedBeforeItsWorkerGoesOn = property.exhaust(finite(boolean), {
	box: "a case stopped as hung whose cleanup ends past the grace, its pool then closed, or asked a next unit first",
	needs: { checkout: Checkout.dir, directory: Scratch.dir },
	situations: [],
	check:
		({ checkout, directory }) =>
		(closed) =>
			Effect.gen(function* () {
				const root = yield* checkout
				const scratch = yield* directory
				const fs = yield* FileSystem.FileSystem
				const journal = `${scratch}/journal`
				const seen = yield* Effect.scoped(
					Effect.gen(function* () {
						const pool = yield* poolOf({
							entry: WORKER_ENTRY,
							root,
							cwd: root,
							env: { ...workerEnvironmentOf([], process.env), [CLEANUP_JOURNAL]: journal },
							compile: sharedStore,
							places: placesOf(widthOf(1)),
							kinds: { only: { execArgv: process.execArgv, coverage: "none" } },
							served: Option.none(),
							runs: [],
							stall: needStallMillis,
							bounding: "summed"
						})
						const evaluated = yield* Effect.forEach(
							closed
								? [shortCase(CLEANUP_ENDS_LATE, CLEANUP_ENDS_LATE_DEADLINE)]
								: [
										shortCase(CLEANUP_ENDS_LATE, CLEANUP_ENDS_LATE_DEADLINE),
										shortCase(PASSES, runnerLimits.deadline)
									],
							(batch) => pool.evaluatorOf("only").evaluate([batch], () => false, 0)
						)
						const usage = yield* pool.usage
						return {
							outcomes: Arr.map(
								Arr.flatten(Arr.flatten(evaluated)),
								(result) => result.outcome.kind
							),
							workers: usage.workers.length
						}
					})
				)
				const written = yield* fs.readFileString(journal)
				assert.deepEqual(
					{ ...seen, journal: Str.split(Str.trim(written), "\n") },
					{
						outcomes: closed ? ["hung"] : ["hung", "passed"],
						workers: 1,
						journal: [CLEANED, RELEASED_AFTER]
					}
				)
			}),
	oracle: {
		kind: "specification",
		name: "a stopped case's cleanup that ends frees its worker for the next unit, and is drained before a closing worker releases its needs"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/worker.ts",
			original: "\tyield* Effect.raceFirst(receive, evaluating)\n\tyield* stopped.drained\n",
			replacement: "\tyield* Effect.raceFirst(receive, evaluating)\n",
			why: "A worker whose parent disconnects closes its scope under the stopped cases it still drains: the need is released before the cleanup ends, so the journal reads released first; the closed case fails."
		},
		{
			file: "packages/testing/src/runner/worker.ts",
			original: "\t\t\tif (draining) {\n",
			replacement: "\t\t\tif (!draining) {\n",
			why: "The worker never tells its parent the drain ended: the pool holds the drained worker for draining still until the drain's watch ends it as stalled, so the next unit runs on a second worker and the first one's need is never released; the asked case fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\t\t\t\t\tconst drained = yield* undrain(worker)\n",
			replacement: "\t\t\t\t\t\t\t\tconst drained = worker.draining\n",
			why: "The pool hears a drain ended and neither frees the worker nor ends the drain's watch: the watch ends the idle worker as stalled, so the next unit runs on a second worker and the first one's need is never released; the asked case fails."
		}
	]
})
