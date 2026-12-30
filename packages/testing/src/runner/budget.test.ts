import { Array as Arr, Effect } from "effect"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property, ReplayToken } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	budgetedRun,
	budgetEndOf,
	budgets,
	burnedCpuOf,
	burnedImportRun,
	countedCases,
	countedRun,
	importBurns,
	modulesOf,
	readyingBurns,
	readyingRun,
	RUN_NEED_STEP,
	runNeedBurns,
	runNeedRun,
	startsRun,
	startWorkers,
	warmUpBurns,
	warmUpRun,
	WIDTH_PARTITION_SHARE,
	WORKER_START_BUDGET,
	widthRuns,
	widthSeen
} from "#runner/budget.fixtures.ts"

/**
 * A run spends at most both parts of its runner config's CPU budget (runner/config.ts RunBudget): the consumer's
 * `toolchain-test run` under its measured budget passes and says nothing of it; under a run budget of none, 0 ms, it
 * fails in one line naming the CPU its own JSON record says it spent beyond its workers' starts and readyings
 * (usage.ts UsageReport run) and the run part; under an import budget of none, 0 modules, in a line for each property
 * naming the most modules its module loads as a worker imports it and the import part. Each case writes the consumer from the checkout's own
 * library (Checkout.dir, so a kill's mutant is in it) and runs it in a child process. Oracle: the specification, stated
 * per case (budget.fixtures.ts budgetEndOf), over the run's own record of what it spent.
 */
export const aRunSpendsAtMostItsBudget = property.exhaust(budgets, {
	box: "a consumer's toolchain-test run of two passing properties under its measured budget, under a run budget of 0 ms, and under an import budget of 0 modules",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(budgeted) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const { ended, spent } = yield* budgetedRun(scratch, library, budgeted)
				assert.deepEqual(ended, budgetEndOf(budgeted, spent))
			}),
	oracle: {
		kind: "specification",
		name: "a run within both parts of its CPU budget ends as its properties do; a run past either fails, a line for each part it went past naming what its record says it spent and the part"
	},
	kept: [
		{
			token: ReplayToken("src/runner/budget.test.ts#aRunSpendsAtMostItsBudget:-:0"),
			reason:
				"the measured budget's run, whose worker thread a recorded pool worker started under its process's per-process arguments (--disable-proto=delete, --v8-pool-size), died with ERR_WORKER_INVALID_EXEC_ARGV, so the run exited 1 with no budget line (toolchain census 8 at 6e79703f, 2026-11-30)",
			since: "2026-11-30"
		}
	],
	kills: [
		{
			file: "packages/testing/src/runner/cli.ts",
			original: 'Arr.isReadonlyArrayNonEmpty(failing) || spent.kind === "over" ? 1 : 0',
			replacement: "Arr.isReadonlyArrayNonEmpty(failing) ? 1 : 0",
			why: "A run past its budget exits 0, so a suite that grew past what it was measured to spend passes its gate; the property fails."
		},
		{
			file: "packages/testing/src/runner/usage.ts",
			original: "\t\t...(report.run > budget.run\n",
			replacement: "\t\t...(report.run < budget.run\n",
			why: "The run part's comparison turned around fails a run within it and passes one past it; the property fails."
		},
		{
			file: "packages/testing/src/runner/usage.ts",
			original: "\t\t\treturn most > budget.modules\n",
			replacement: "\t\t\treturn most < 0\n",
			why: "An import past the import part passes, so a module whose imports grew past what it was measured to load passes its gate; the property fails."
		},
		{
			file: "packages/testing/src/runner/cli.ts",
			original: '\t\t\t\t\t\t...(spent.kind === "over" ? spent.lines : [])\n',
			replacement: "",
			why: "A run past its budget fails without saying why, so its gate names no cause; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original: "\t\t\tfor (const one of stated ? [] : refusedOf(failure)) {\n",
			replacement: "\t\t\tfor (const one of [] as ReadonlyArray<string>) {\n",
			why: "A recorded process's worker thread that states no arguments of its own is started with every one of its process's, the per-process ones among them, as it was: Node refuses it, the consumer's workers die and its run exits 1; the property fails."
		}
	]
})

/**
 * An import is judged by the modules it loads, never by its CPU: the consumer's run under its measured budget with its
 * sums module's top level spending none, and two or four seconds of its worker's CPU as it is imported, end alike, as
 * the specification says (budget.fixtures.ts budgetEndOf), the same modules recorded for each property's imports, and
 * those the modules a fresh process's import of the module loads, counted as it resolves them (budget.fixtures.ts
 * burnedImportRun's second count). The burn stands in for a loaded machine, where an import's CPU grows (metis's
 * @metis/deployment and data-infrastructure failed their import budgets of milliseconds at load about 850,
 * 2026-12-09), and no load moves what an import loads. Each run writes the consumer from the checkout's own library
 * (Checkout.dir). Oracle: the specification, and a second count of each import's modules.
 */
export const anImportIsJudgedByTheModulesItLoads = property.exhaust(importBurns, {
	box: "a consumer's toolchain-test run of two passing properties under its measured budget, its sums module's top level spending no CPU, and 2 or 4 s, as a worker imports it",
	needs: { free: Scratch.dir, burned: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ free, burned, checkout }) =>
		(burn) =>
			Effect.gen(function* () {
				const library = yield* checkout
				const freeDirectory = yield* free
				const burnedDirectory = yield* burned
				const none = yield* burnedImportRun(freeDirectory, library, 0)
				const some = yield* burnedImportRun(burnedDirectory, library, burn)
				const grown = burnedCpuOf(some.spent) - burnedCpuOf(none.spent)
				assert.deepEqual(
					{
						free: none.ended,
						burned: some.ended,
						modules: modulesOf(some.spent),
						counted: modulesOf(none.spent),
						burnt:
							grown >= burn / 2
								? "its import's CPU grown by the burn"
								: `${String(burnedCpuOf(none.spent))} ms free, ${String(burnedCpuOf(some.spent))} ms burned`
					},
					{
						free: budgetEndOf("its measured budget", none.spent),
						burned: none.ended,
						modules: modulesOf(none.spent),
						counted: none.counted,
						burnt: "its import's CPU grown by the burn"
					}
				)
			}),
	oracle: {
		kind: "specification",
		name: "an import within its import budget's modules passes whatever CPU it took, its modules a fresh process's import loads"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\t\t\t\t\t\t\t\tmodules: [received.importedModules],\n",
			replacement: "\t\t\t\t\t\t\t\t\t\t\tmodules: [received.importedCpu],\n",
			why: "An import is judged by its CPU again, as it was: the burned import goes past its budget where the free one passes, so a loaded machine fails a package whose code is as it was; the property fails."
		},
		{
			file: "packages/testing/src/runner/resolutions.ts",
			original: "\t\t\t\tpending.push(url)\n",
			replacement: "",
			why: "An import counts only the module and what it names itself, not what those load in turn, so a module that grows by what its imports import passes its budget; the property fails, its count below a fresh process's."
		},
		{
			file: "packages/testing/src/runner/worker-entry.ts",
			original:
				'handedFrom(0)\nresolveKnown()\nconst { guardInstalled } = await import("#runner/observe.ts")\n',
			replacement:
				'handedFrom(0)\nconst { guardInstalled } = await import("#runner/observe.ts")\nresolveKnown()\n',
			why: "The guard's modules, Effect's among them, resolve before the worker's resolutions are in place, as they did while the guard was a static import: their resolutions are not kept, so an import's count stops at each module the guard loaded (41 of the consumer's 305) and a module that grows past its budget there passes; the property fails, its count below a fresh process's."
		},
		{
			file: "packages/testing/src/runner/resolutions.ts",
			original: 'import { registerHooks } from "node:module"\n',
			replacement: 'import { registerHooks } from "node:module"\nimport "arkregex"\n',
			why: "The hooks' module loads a package of its own again, as it loaded arkregex: the package's modules resolve before the hooks are in place, so the graph misses what its entry names, and every import that reaches it counts one module fewer than a fresh process's (304 of 305); the property fails."
		}
	]
})

/**
 * A run's part beyond its workers' starts and readyings holds none of its readyings, so no width of the run moves it:
 * the readying consumer's need spends none, two or four seconds of CPU opening on each worker that readies it, and its
 * run with a costly open spends beyond its readyings within half that open of its run with a free one. A run on more
 * workers differs from one on fewer by more readyings (each worker imports its modules and opens its needs), and which
 * modules a further worker readies is its scheduler's choice (runner/schedule.ts), so the readying's own cost, varied at
 * one width, is what states the part's independence of every width outright. Each run writes the consumer from the
 * checkout's own library (Checkout.dir) and runs it on one worker. Oracle: the specification, over each run's own
 * record.
 */
export const aRunsPartHoldsNoReadying = property.exhaust(readyingBurns, {
	box: "a consumer of two light properties over a need that spends no CPU opening, and one that spends 2 or 4 s, each run on one worker",
	needs: { free: Scratch.dir, costly: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ free, costly, checkout }) =>
		(burn) =>
			Effect.gen(function* () {
				const library = yield* checkout
				const freeDirectory = yield* free
				const costlyDirectory = yield* costly
				const none = yield* readyingRun(freeDirectory, library, 0)
				const some = yield* readyingRun(costlyDirectory, library, burn)
				assert.deepEqual(
					{
						run:
							Math.abs(some - none) < burn / 2
								? "the same whatever its readying spent"
								: `${String(none)} ms with a free open, ${String(some)} ms with one of ${String(burn)} ms`
					},
					{ run: "the same whatever its readying spent" }
				)
			}),
	oracle: {
		kind: "specification",
		name: "the run part holds the parent's CPU outside its run needs' opens and the cases', so a readying of any cost on any number of workers moves it by none of it"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/usage.ts",
			original: "\t\trun: usage.parent - usage.runNeeds - usage.pooled + casesSpent,\n",
			replacement: "\t\trun: usage.parent + workers + children + backends,\n",
			why: "The run part counts every worker's start and readyings again, so a run on more workers, or one whose needs cost more to open, spends more, and a budget measured at one width is refused at another; the property fails."
		}
	]
})

/**
 * A run's part beyond its readyings holds none of its run needs' opens, which their own budgets hold: the run-need
 * consumer is run twice on one worker, its run need spending none or four seconds of the run parent's CPU opening and
 * then four seconds more, and its run part grows by less than half of what the heavier open spent beyond the lighter,
 * whatever the rest of the run costs (it measured the run part against the open alone, which the parent's own work
 * passed under load: 4.9 and 5.3 s against a 4 s open on lane TEARDOWN's gates of 85d1c95b and of car 8, 2026-11-29).
 * Each run writes the consumer from the checkout's own library (Checkout.dir). Oracle: the specification, over each
 * run's own record.
 */
export const aRunNeedsOpenIsNoneOfTheRunPart = property.exhaust(runNeedBurns, {
	box: "a consumer of two light properties over a run need that spends none or 4 s of CPU opening, and 4 s more, run on one worker",
	needs: { lighter: Scratch.dir, heavier: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ lighter, heavier, checkout }) =>
		(burn) =>
			Effect.gen(function* () {
				const library = yield* checkout
				const lighterDirectory = yield* lighter
				const heavierDirectory = yield* heavier
				const light = yield* runNeedRun(lighterDirectory, library, burn)
				const heavy = yield* runNeedRun(heavierDirectory, library, burn + RUN_NEED_STEP)
				assert.deepEqual(
					{
						run:
							heavy - light < RUN_NEED_STEP * WIDTH_PARTITION_SHARE
								? "grown by less than half of the heavier open's more"
								: `${String(light)} ms beside a ${String(burn)} ms open, ${String(heavy)} ms beside ${String(burn + RUN_NEED_STEP)} ms`
					},
					{ run: "grown by less than half of the heavier open's more" }
				)
			}),
	oracle: {
		kind: "specification",
		name: "the run part holds the parent's CPU outside its run needs' opens, so a run whose run need spends more opening spends no more of it"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/usage.ts",
			original: "\t\trun: usage.parent - usage.runNeeds - usage.pooled + casesSpent,\n",
			replacement: "\t\trun: usage.parent - usage.pooled + casesSpent,\n",
			why: "The run part counts the run needs' opens, which their own budgets hold, so a run whose run need found its work done spends less than one that did it, and a budget measured warm is refused cold; the property fails."
		}
	]
})

/**
 * A run's worker starts within the toolchain's own budget for it (budget.fixtures.ts WORKER_START_BUDGET): the
 * consumer's run on at most one worker and on at most two, each worker it started, from its process's start to its
 * ready message, as its record states it. A worker's start is the toolchain's own work, which no package's budget holds
 * (runner/config.ts RunBudget), so a heavier runner entry fails here. Oracle: the specification, over the run's own
 * record.
 */
export const aWorkerStartsWithinItsBudget = property.exhaust(startWorkers, {
	box: "a consumer's toolchain-test run of two passing properties on at most one worker and on at most two",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(workers) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const starts = yield* startsRun(scratch, library, workers)
				assert.deepEqual(
					{
						starts:
							Arr.isReadonlyArrayNonEmpty(starts) &&
							Arr.every(starts, (start) => start <= WORKER_START_BUDGET)
								? "each within its budget"
								: `${Arr.join(Arr.map(starts, String), ", ")} ms`
					},
					{ starts: "each within its budget" }
				)
			}),
	oracle: {
		kind: "specification",
		name: "each worker's start, as the run's record states it, within the toolchain's budget for one"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/worker-entry.ts",
			original: "await worker()\n",
			replacement:
				"{\n\tconst cpu = () => process.cpuUsage().user / 1000\n\tconst until = cpu() + 3_960\n\twhile (cpu() < until) {}\n}\nawait worker()\n",
			why: "A worker entry that does more before it runs the worker spends past the toolchain's budget for a start at every worker of every run, which no package's budget holds; the property fails."
		}
	]
})

/**
 * A run's run part holds none of what more workers cost its parent: the width consumer's four properties, each in a
 * module of its own so a wider run spreads them, run on one worker and on two or four, each property's cases many and
 * short (xp's shape) or few and long (mastery-narration's). A wider run forks, feeds and watches more workers, which its
 * parent's CPU while its pools run holds (runner/usage.ts RunUsage `pooled`), so its run part grows by less than half
 * of what its parent spent more while its pools ran: a run part that leaves the pooled CPU out grows by none of it and
 * one that counts it by all of it, so the half, their midpoint, separates the two with the most margin either way
 * (WIDTH_PARTITION_SHARE), and since both sides are CPU the runner attributes, the verdict does not ride on the
 * machine's load. Each worker's need asks the parent for the closure walk of a chain of its own (budget.fixtures.ts
 * walkedNeed), so the wider run's pooled CPU grows by about a walk for each worker it forks more, which holds the
 * midpoint clear of what the run part grows by otherwise (CHAIN_MODULES). Its properties stay one on each worker
 * however wide (a module's cases keep to one), so the first cases each worker runs cold are as many at each width;
 * aRunsPartHoldsNoWarmUp states their part.
 * Each run writes the consumer from the checkout's own library (Checkout.dir). Oracle: the specification, over each
 * run's own record.
 */
export const aRunsPartHoldsNoWidth = property.exhaust(widthRuns, {
	box: "a consumer of four properties in four modules, many short cases each or few long ones, run on one worker and on two or four",
	needs: { narrow: Scratch.dir, wide: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ narrow, wide, checkout }) =>
		(run) =>
			Effect.gen(function* () {
				const library = yield* checkout
				const narrowDirectory = yield* narrow
				const wideDirectory = yield* wide
				const seen = yield* widthSeen(narrowDirectory, wideDirectory, library, run)
				const grown = seen.wide - seen.narrow
				assert.deepEqual(
					{
						run:
							grown < seen.pooledGrown * WIDTH_PARTITION_SHARE
								? "grown by less than half of what its parent spent more while its pools ran"
								: `${String(seen.narrow)} ms on one worker, ${String(seen.wide)} ms on ${String(run.workers)}, its parent ${String(seen.pooledGrown)} ms more while its pools ran`
					},
					{ run: "grown by less than half of what its parent spent more while its pools ran" }
				)
			}),
	oracle: {
		kind: "specification",
		name: "the run part leaves out the parent's CPU while its pools run, so a run on more workers spends what forking, feeding and watching them costs outside it"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/usage.ts",
			original: "\t\trun: usage.parent - usage.runNeeds - usage.pooled + casesSpent,\n",
			replacement: "\t\trun: usage.parent - usage.runNeeds + casesSpent,\n",
			why: "The run part counts the parent's CPU while its pools run, forking, feeding and watching each worker, so a run on more workers spends more of it (metis's xp, 14.2 s on one worker, 39.9 s on nine, RED's review of d3138259); the property fails."
		}
	]
})

/**
 * A run's part holds each worker's first case of each property at what it costs warm: the warm-up consumer's property
 * spends none, or two or four seconds of CPU in its first case on a worker, once, every later case reading what that
 * built, and its run on one worker with a costly first case spends within half that cost of its run with a free one. A
 * run on more workers runs more first cases cold, one on each worker a property's cases spread to, so the cold cost,
 * varied at one width, is what states the part's independence of every width outright, as aRunsPartHoldsNoReadying
 * states it of a readying (each worker runs the first evaluation it ran of a property again as the property retires,
 * runner/protocol.ts Rerun, and its readying holds what the first case spent cold beyond warm). Each run writes the
 * consumer from the checkout's own library (Checkout.dir). Oracle: the specification, over each run's own record.
 */
export const aRunsPartHoldsNoWarmUp = property.exhaust(warmUpBurns, {
	box: "a consumer of one property whose first case on a worker spends 2 or 4 s once, beside one whose first case spends none, each run on one worker",
	needs: { free: Scratch.dir, costly: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ free, costly, checkout }) =>
		(burn) =>
			Effect.gen(function* () {
				const library = yield* checkout
				const freeDirectory = yield* free
				const costlyDirectory = yield* costly
				const none = yield* warmUpRun(freeDirectory, library, 0)
				const some = yield* warmUpRun(costlyDirectory, library, burn)
				assert.deepEqual(
					{
						run:
							Math.abs(some - none) < burn * WIDTH_PARTITION_SHARE
								? "the same whatever its first case spent cold"
								: `${String(none)} ms with a free first case, ${String(some)} ms with one of ${String(burn)} ms`
					},
					{ run: "the same whatever its first case spent cold" }
				)
			}),
	oracle: {
		kind: "specification",
		name: "the run part holds each worker's first case of each property at what it spends warm, so a first case of any cold cost on any number of workers moves it by none of that cost"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\t\t\t\t\t\tcasesCpu: -rerun.warmUp,\n",
			replacement: "",
			why: "Each worker's first case of each property counts as the run's at what it spent cold, so a run on more workers runs more cases cold in its run part (metis's mastery-narration, 13.6 s on one worker, 57.4 s on fourteen); the property fails on a first case of 2 or 4 s."
		}
	]
})

/**
 * A worker runs a property's first evaluation again as it retires the property, but for a property whose cases run the
 * repository's code in child processes, which says so by needing Checkout.dir: the counting consumer's property over
 * one to three numbers writes a line each time its check runs, and its run on one worker leaves as many lines as it has
 * cases where it needs Checkout.dir and more where it needs nothing (its first evaluation's, run again). Each run
 * writes the consumer from the checkout's own library (Checkout.dir). Oracle: the specification.
 */
export const aPropertyRunInChildrenIsNeverRunAgain = property.exhaust(countedCases, {
	box: "a consumer of one property over 1 to 3 numbers whose check writes a line each time it runs, one that needs Checkout.dir beside one that needs nothing, each run on one worker",
	needs: { inChildren: Scratch.dir, inProcess: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ inChildren, inProcess, checkout }) =>
		(cases) =>
			Effect.gen(function* () {
				const library = yield* checkout
				const childrenDirectory = yield* inChildren
				const processDirectory = yield* inProcess
				const children = yield* countedRun(childrenDirectory, library, cases, true)
				const twin = yield* countedRun(processDirectory, library, cases, false)
				assert.deepEqual(
					{
						inChildren: children,
						inProcess: twin > cases ? "more than its cases" : `${String(twin)} of ${String(cases)}`
					},
					{ inChildren: cases, inProcess: "more than its cases" }
				)
			}),
	oracle: {
		kind: "specification",
		name: "a property that needs Checkout.dir runs each case once, and one that needs nothing runs its first evaluation on a worker once more as it retires"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/worker.ts",
			original:
				'\t\t\treturn { ...readied, again: runsInChildren(needs) ? { kind: "never" } : { kind: "awaited" } }\n',
			replacement: '\t\t\treturn { ...readied, again: { kind: "awaited" } }\n',
			why: "A property whose cases run in child processes has its first evaluation run again as every other has, so superstarter's worker boot builds and boots its worker twice for one case; the property that needs Checkout.dir writes more lines than it has cases."
		},
		{
			file: "packages/testing/src/runner/worker.ts",
			original:
				'\t\t\treturn { ...readied, again: runsInChildren(needs) ? { kind: "never" } : { kind: "awaited" } }\n',
			replacement: '\t\t\treturn { ...readied, again: { kind: "never" } }\n',
			why: "No property's first evaluation is run again, so no property's cold first case is measured against a warm one and each worker's warm-up counts as its run's; the property that needs nothing writes as many lines as it has cases."
		}
	]
})
