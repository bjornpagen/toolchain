/**
 * How a process judges the needs it opens at once (runner/opening.ts judgedGroup, runner/case.ts NeedCache): as one
 * piece of work, since a process states its CPU and not a fiber's. A group whose opens spend under their budgets summed
 * opens, however its members share the spending, and one that spends over them fails, unopened, naming the bound: a need
 * that opens alone is judged by its own budget, never the runner's, and is judged as its open ends as well as on its
 * judge's timer, so one that spends over its budget on threads of its own fails, however soon it ends. A need's open
 * that waits past the stall window in a declared wait on another process's work (live.ts waitingOn) opens, and one that
 * waits as long undeclared stalls and fails. A group is charged its opens' own work alone, every fiber they fork and
 * every thread they start, and none of the process's beside it. A readying is judged by its work alone (cpu.ts Cpu), so load, which spends
 * the kernel's CPU on its tree, never changes its verdict. Oracles are stated per property.
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { boolean, finite } from "#gen.ts"
import { property } from "#property.ts"
import {
	besideds,
	besideNeed,
	besideOf,
	builds,
	builtOf,
	cacheOf,
	endingOf,
	expectedBuiltOf,
	groupOf,
	groups,
	loadedNeed,
	loadeds,
	RUNNER_STALL,
	threadedNeed,
	threadeds,
	WAIT_STALL,
	waitingNeed
} from "#runner/opening.fixtures.ts"

export const groupsByTheirBudgets = property.exhaust(groups, {
	box: "one to three needs opened at once, spending three fifths of their budgets summed or twice them, evenly or by one alone",
	needs: {},
	situations: [],
	check: () => (group) =>
		Effect.scoped(
			Effect.gen(function* () {
				const cache = yield* cacheOf(RUNNER_STALL)
				const opened = yield* Effect.result(cache.opened(groupOf(group)))
				assert.equal(endingOf(opened), group.spends === "under" ? "opened" : "over its budget")
			})
		),
	oracle: {
		kind: "specification",
		name: "a group of needs opened at once opens when it spends under their budgets summed and fails, unopened, over them; a need alone is held to its own"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/opening.ts",
			original: "\t\tconst bound = boundOver(budgetOf(members), stall)\n",
			replacement: "\t\tconst bound = boundOver(300_000, stall)\n",
			why: "Every open is held to the runner-wide open bound, 300 s of CPU (needOpenMillis), as before each need stated its budget: a group spending twice its budgets opens; the property fails."
		},
		{
			file: "packages/testing/src/runner/opening.ts",
			original: "\tArr.reduce(members, 0, (total, member) => total + member.budget)\n",
			replacement: "\tArr.reduce(members, 0, (most, member) => Math.max(most, member.budget))\n",
			why: "A group opened at once is held to its largest member's budget, not to their sum: a group of two or three spending three fifths of its budgets summed, more than any one of them, fails; the property fails."
		}
	]
})

/**
 * A need's open is judged as it ends, not only on its judge's timer, which reads it first at its beginning plus its
 * budget of wall time: an open that spends twice its budget on its main thread, which it holds, or on one or four
 * threads of its own, its main thread held until they end, ends before that reading, and fails, unopened, over its
 * budget, and one that spends a fifth of it opens. Read on its timer alone, such an open opened however far over its
 * budget it was, as a type-checking open whose workers spend on several CPUs at once does (lane S-TYPECLI, 2026-12-09).
 * Oracle: the specification.
 */
export const anOpenIsJudgedAsItEnds = property.exhaust(threadeds, {
	box: "a need's open spending a fifth of its budget or twice it on its main thread, which it holds, or on one or four threads of its own, its main thread held until they end",
	needs: {},
	situations: [],
	check: () => (threaded) =>
		Effect.scoped(
			Effect.gen(function* () {
				const cache = yield* cacheOf(RUNNER_STALL)
				const opened = yield* Effect.result(cache.opened([threadedNeed(threaded)]))
				assert.equal(endingOf(opened), threaded.spends === "under" ? "opened" : "over its budget")
			})
		),
	oracle: {
		kind: "specification",
		name: "a need's open that spends over its budget fails, unopened, though it ends before its judge's timer first reads it, and one under its budget opens"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/opening.ts",
			original: "\t\t\t\t\t\toverspentNow(work, bound),\n",
			replacement: "\t\t\t\t\t\t\t\tEffect.succeedNone,\n",
			why: "A need's open is judged on its judge's timer alone, first at its beginning plus its budget of wall time, as it was: an open that spends twice its budget on threads of its own, or on a main thread it holds, and ends before then opens; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tconst ran = started + Math.max(gone, 0)\n",
			replacement: "\t\tconst ran = started\n",
			why: "A group is charged only the threads its opens started that are there as it is read: an open spending twice its budget on four threads of its own, which end before its judge reads it, opens; the property fails."
		}
	]
})

/**
 * A group is charged its opens' own work alone (runner/opening.ts judgedGroup, cpu.ts forkCharged): the work of the
 * open's fiber and of every fiber it forks, never the process's beside it, another fiber's on the main thread, resumed
 * inline on the open's own stack, or a thread's that was there before the group began, however much of it falls in the
 * open's window. So a need's open spending a fifth of its budget opens beside three budgets of the process's work, and
 * one spending twice it fails, on its own fiber or on one it forks. Counted as the process's CPU less its observers' and
 * its runtime's threads', the process's work beside an open was the open's: a fresh worker's open of
 * @bjornpagen/testing/calls callCounting (budget 1 ms), which ran 0.04 ms, was read at 0.4 to 0.9 ms idle, the runner's
 * plumbing around it and its runtime's threads' unticked CPU, and failed under the cache contention of load 300 to 550,
 * with every property of its worker that counts calls (lane CALLCOUNT, 2026-12-10).
 * Oracle: the specification.
 */
export const aGroupIsChargedItsOwnWorkAlone = property.exhaust(besideds, {
	box: "a need's open spending a fifth of its budget or twice it, on its own fiber or on one it forks, beside nothing, three budgets of another fiber's work on the main thread, three budgets of a thread's that was there before the group, or three budgets of a child's kept for another process's cases, there still or gone, each made while the open waits on it",
	needs: {},
	situations: [],
	check: () => (besided) =>
		Effect.scoped(
			Effect.gen(function* () {
				const beside = yield* besideOf(besided.beside)
				const cache = yield* cacheOf(RUNNER_STALL)
				const opened = yield* Effect.result(cache.opened([besideNeed(besided, beside)]))
				assert.equal(endingOf(opened), besided.spends === "under" ? "opened" : "over its budget")
			})
		),
	oracle: {
		kind: "specification",
		name: "a group is charged its opens' own work, every fiber they fork among it, and none of the process's beside them"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original: "!(observers.has(child) || servants.has(child))",
			replacement: "!observers.has(child)",
			why: "A Chrome the runner starts for one property's worker while it opens another's run needs is those opens' work, as it was: three budgets of a servant's work beside an open spending a fifth of its budget are the open's, and it fails; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\t\t\tledger.read = reapedNowRead()\n",
			replacement: "\t\t\t\tchargedTo(ledger, slot)\n",
			why: "A servant that ends while a group opens is charged to the group as it is waited for; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tconst usage = () => cpuPlus(ledger.spent, started())\n",
			replacement: "\t\tconst usage = () => cpuPlus(ownUsage(), started())\n",
			why: "A group is charged the process's CPU less its observers', as it was: three budgets of another fiber's work, or of a thread's there before the group, beside an open spending a fifth of its budget are the open's, and it fails; the property fails."
		},
		{
			file: "packages/testing/src/cpu.ts",
			original: "\t\t\t\t\tCharged,\n\t\t\t\t\tledger\n",
			replacement: "\t\t\t\t\tCharged,\n\t\t\t\t\tundefined\n",
			why: "An open's fiber is charged to no ledger, so its own work is none of its group's: an open spending twice its budget opens; the property fails."
		},
		{
			file: "packages/testing/src/cpu.ts",
			original: "\t\tpassTo(outer)\n",
			replacement: "\t\tpassTo(undefined)\n",
			why: "A slice run inline on another's stack gives the charge back to the process, not to the slice it ran inside: the open's go resumes the other fiber on the open's stack, and the open's own work after it in that slice is charged to no one, so an open spending twice its budget beside it opens; the property fails."
		}
	]
})

export const declaredWaitsDoNotStall = property.exhaust(finite(boolean), {
	box: "a need's open that waits three stall windows in a declared wait, or waits on nothing that comes",
	needs: {},
	situations: [],
	check: () => (declared) =>
		Effect.scoped(
			Effect.gen(function* () {
				const cache = yield* cacheOf(WAIT_STALL)
				const opened = yield* Effect.result(cache.opened([waitingNeed(declared)]))
				assert.equal(endingOf(opened), declared ? "opened" : "stalled")
			})
		),
	oracle: {
		kind: "specification",
		name: "a need's open that waits past its stall window in a declared wait opens, and one that waits undeclared on nothing that comes stalls and fails, its judge ending it"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/live.ts",
			original:
				"\t\t\tEffect.flatMap(liveMillis, (wall) => Effect.sync(() => enterWait(wall, on))),\n\t\t\t() => effect,\n\t\t\t(id) => Effect.flatMap(liveMillis, (wall) => Effect.sync(() => leaveWait(wall, id)))",
			replacement: "\t\t\tEffect.succeed(0),\n\t\t\t() => effect,\n\t\t\t() => Effect.void",
			why: "waitingOn declares nothing, so a need's open that waits on another process's work stalls past the stall window and fails, unopened; the property fails."
		}
	]
})

/**
 * A readying's verdict is the same at every load: its open is the same work, a fifth of its budget, with the kernel's
 * work of three budgets beside it or none, at each site load puts it (cpu.ts Cpu: reclaim, swap and faults run on the
 * tree's CPU as system time), and it opens at each. Its budget counts the tree's work, never the kernel's, so no
 * contention reaches its verdict: den's slice clone, which readies on 31 s of CPU alone, spent its 220 s budget at load
 * ~600 and failed its property unopened (grizzle STARCUT's den-net2.log, 2026-11-30). Oracle: the specification.
 */
export const aReadyingsVerdictIsTheSameAtEveryLoad = property.exhaust(loadeds, {
	box: "a need's open of a fifth of its budget's work, with three budgets of the kernel's work beside it or none, in the readying process, in a child it waits on or in a child it starts synchronously",
	needs: {},
	situations: [],
	check: () => (loaded) =>
		Effect.scoped(
			Effect.gen(function* () {
				const cache = yield* cacheOf(RUNNER_STALL)
				const opened = yield* Effect.result(cache.opened([loadedNeed(loaded)]))
				assert.equal(endingOf(opened), "opened")
			})
		),
	oracle: {
		kind: "specification",
		name: "a need's open under its budget opens whatever the kernel spends on its tree's CPU beside it, its budget counting the work its tree ran in user mode alone"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/cpu.ts",
			original: "\twork: usage.user / microsPerMilli,\n",
			replacement: "\twork: (usage.user + usage.system) / microsPerMilli,\n",
			why: "A process's budget counts what the kernel ran for it, as it did: the kernel's work in the readying process, the machine's under load, spends its budget, and a readying that opens alone fails at load; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\t\tcpu: Arr.reduce(read, 0, (total, { proc }) => total + workOf(proc.stat)),\n",
			replacement: "\t\tcpu: Arr.reduce(read, 0, (total, { sched }) => total + sched.ran),\n",
			why: "A live descendant's budget counts what the kernel ran for it, as it did (den's slice clone at load ~600, its 31 s open over its 220 s budget): a child's kernel work under load spends the readying's budget; the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\twork: stat.childrenUser,\n",
			replacement: "\twork: reapedOf(stat),\n",
			why: "A reaped child's work counts what the kernel ran for it, as it did: a child started synchronously whose kernel work is the machine's spends the readying's budget; the property fails."
		}
	]
})

/**
 * A need's budget covers its own open, never the build of the services its worker gives it, a load judged once as one
 * before any group of needs (runner/opening.ts judgedLoad, runner/case.ts needCacheOf): a need whose open spends nothing
 * opens though its services' build spent twice its budget, and a build past a load's bound, as it ends or by a stall,
 * fails the need, its failure naming the services; while they are unbuilt, the budget its worker tells its pool of the
 * opening holds a load's bound beside the need's, and nothing for no need; once they have built, or failed to, the
 * need's alone, and once a build every open waiting on it gave up on was stopped, a load's bound again. At grizzle
 * b24548b2 each of 6 runs on fresh caches of
 * openapi.test.ts#aLoginsOpenAPIDocumentBuildsOneWitnessSchemaPerRoleAndOneSetOfSlotSchemasPerMember failed, its one
 * need callCounting (1 ms) the first its fresh worker opened, its group's judge counting 3.5 to 5.5 ms of CPU,
 * grizzle's services' build among it (lane S-RUNNER, 2026-12-09, after lane G-SCOPE's replays at 2ca87f79). Oracle:
 * the specification.
 */
export const aNeedsBudgetCoversNoServicesBuild = property.exhaust(finite(builds), {
	box: "a worker's services that build spending twice the budget of the one need waiting on them, whose open spends nothing, or twice a load's bound on a main thread they hold, or that stall, or that wait until that need is released",
	needs: {},
	situations: [],
	check: () => (build) =>
		Effect.scoped(
			Effect.gen(function* () {
				const built = yield* builtOf(build)
				assert.deepEqual(built, expectedBuiltOf(build))
			})
		),
	oracle: {
		kind: "specification",
		name: "a need's open is judged by its own budget once its worker's services have built, their build judged as a load that fails the need naming them past its bound, and the opening a worker tells its pool holds a load's bound until they built or failed"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/opening.ts",
			original:
				"\tEffect.flatMap(judgedGroup([{ key, budget: loadBoundOf(stall).cpu }], stall), (judged) =>\n",
			replacement:
				"\tEffect.flatMap(judgedGroup([{ key, budget: 3 * loadBoundOf(stall).cpu }], stall), (judged) =>\n",
			why: "A worker's services' build is judged by a budget past a load's bound: a build that spends twice that bound on a main thread it holds builds, and the need waiting on it opens; the property fails."
		},
		{
			file: "packages/testing/src/runner/opening.ts",
			original: "\t\tEffect.ensuring(judged.within(key, load), judged.ended)\n",
			replacement: "\t\tEffect.ensuring(load, judged.ended)\n",
			why: "A worker's services' build runs beside its judge, never raced by it nor read as it ends: a build past a load's bound builds, and the need waiting on it opens; the property fails."
		},
		{
			file: "packages/testing/src/runner/case.ts",
			original: `message: \`its worker's services did not build: \${failed.message}\``,
			replacement: "message: failed.message",
			why: "A need its worker's services failed fails as though its own open had, naming nothing of the build its open never began; the property fails."
		},
		{
			file: "packages/testing/src/runner/case.ts",
			original: "owed.length > 0 && !settled ? loadBoundOf(stall).cpu : 0",
			replacement: "owed.length > 0 && settled ? loadBoundOf(stall).cpu : 0",
			why: "The opening a worker tells its pool holds a load's bound once its services have built and none while they have not, the pool's bound on an opening that builds them its needs' budgets alone, as it was; the property fails."
		},
		{
			file: "packages/testing/src/runner/case.ts",
			original: "owed.length > 0 && !settled ? loadBoundOf(stall).cpu : 0",
			replacement: "!settled ? loadBoundOf(stall).cpu : 0",
			why: "An opening of no need tells its pool a load's bound while the worker's services have not built, though it builds nothing; the property fails."
		},
		{
			file: "packages/testing/src/runner/case.ts",
			original: "settled ||= Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)",
			replacement: "settled ||= Exit.isSuccess(exit)",
			why: "A build that failed is owed again in what a worker tells its pool, a load's bound though no open will build its services again; the property fails."
		},
		{
			file: "packages/testing/src/runner/case.ts",
			original: "settled ||= Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)",
			replacement: "settled ||= !Exit.isSuccess(exit) && !Cause.hasInterruptsOnly(exit.cause)",
			why: "A build that built is owed again in what a worker tells its pool, a load's bound beside every later opening; the property fails."
		},
		{
			file: "packages/testing/src/runner/case.ts",
			original: "settled ||= Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)",
			replacement: "settled ||= Exit.isSuccess(exit) || Exit.isFailure(exit)",
			why: "A build every open waiting on it gave up on, which is stopped and builds again at the next open, counts as ended, so the opening that builds the services again tells its pool its needs' budgets alone; the property fails."
		}
	]
})
