/**
 * How a process judges the needs it opens at once (runner/opening.ts judgedGroup, runner/case.ts NeedCache): as one
 * piece of work, since a process states its CPU and not a fiber's. A group whose opens spend under their budgets summed
 * opens, however its members share the spending, and one that spends over them fails, unopened, naming the bound: a need
 * that opens alone is judged by its own budget, never the runner's, and is judged as its open ends as well as on its
 * judge's timer, so one that spends over its budget on threads of its own fails, however soon it ends. A need's open
 * that waits past the stall window in a declared wait on another process's work (live.ts waitingOn) opens, and one that
 * waits as long undeclared stalls and fails. A readying is judged by its work alone (cpu.ts Cpu), so load, which spends
 * the kernel's CPU on its tree, never changes its verdict. Oracles are stated per property.
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { boolean, finite } from "#gen.ts"
import { property } from "#property.ts"
import {
	cacheOf,
	endingOf,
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
			original: "\t\t\t\t\t\t\toverspentNow(work, bound),\n",
			replacement: "\t\t\t\t\t\t\tEffect.succeedNone,\n",
			why: "A need's open is judged on its judge's timer alone, first at its beginning plus its budget of wall time, as it was: an open that spends twice its budget on threads of its own, or on a main thread it holds, and ends before then opens; the property fails."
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
			replacement: "\t\tcpu: Arr.reduce(read, 0, (total, { moving }) => total + moving.ran),\n",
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
