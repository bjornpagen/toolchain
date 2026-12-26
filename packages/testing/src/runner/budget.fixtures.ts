import { Array as Arr, Effect, FileSystem, Record as Rec, Schema, String as Str } from "effect"
import { element, finite, int } from "#gen.ts"
import type { RunBudget } from "#runner/config.ts"
import {
	CONSUMER_BUDGET,
	consumerIn,
	type Layout,
	manifestOf,
	ran,
	runnerConfigOf,
	runnerFilesOf
} from "#runner/consumer.fixtures.ts"
import { allowanceVariable } from "#workers.ts"

/**
 * What the budget property (budget.test.ts) runs: the consumer's `toolchain-test run` under its runner config's measured
 * budget; under a run budget of none, 0 ms, beside its measured import budget; and under an import budget of none, 0
 * modules, beside its measured run budget. Every run spends past a part of none.
 */
const BUDGETS = ["its measured budget", "a run budget of none", "an import budget of none"] as const

/** A budget of BUDGETS. */
type Budgeted = (typeof BUDGETS)[number]

/** Every case: each budget. */
export const budgets = finite((source): Budgeted => source.draw(element(BUDGETS)))

/** The consumer's layout: the library linked, outside git, with no lockfile, TypeScript installed. */
const layout: Layout = { library: "link", git: false, lockfile: false, typescript: true }

/**
 * What a run's JSON record says it spent (runner/usage.ts UsageRecord), in ms: beyond its workers' starts and readyings
 * and its run needs' opens (`run`), its parent's while its pools ran (`pooled`), each worker's start, and each
 * property's imports on its workers, their CPU and the modules each loaded, its rows in the record's order.
 */
const Recorded = Schema.fromJsonString(
	Schema.Struct({
		report: Schema.Struct({
			run: Schema.Finite,
			pooled: Schema.Finite,
			workerStarts: Schema.Array(Schema.Finite),
			rows: Schema.Array(
				Schema.Struct({
					label: Schema.String,
					imports: Schema.Array(Schema.Finite),
					modules: Schema.Array(Schema.Finite)
				})
			)
		})
	})
)

/** What a run's record says it spent. */
type Spent = (typeof Recorded.Type)["report"]

/** The budget `budgeted` names. */
const budgetOf = (budgeted: Budgeted): RunBudget => {
	switch (budgeted) {
		case "its measured budget":
			return CONSUMER_BUDGET
		case "a run budget of none":
			return { ...CONSUMER_BUDGET, run: 0 }
		case "an import budget of none":
			return { ...CONSUMER_BUDGET, modules: 0 }
	}
}

/** Seconds from milliseconds, as the run prints them. */
const seconds = (millis: number) => `${(millis / 1000).toFixed(1)} s`

/**
 * The most of a property's imports on any worker, the CPU one took or the modules one loaded; none for a property no
 * worker imported.
 */
const mostOf = (imports: ReadonlyArray<number>): number =>
	Arr.reduce(imports, 0, (larger, one) => Math.max(larger, one))

/** A count of modules as a run prints it: `1 module`, and `<n> modules` for every other count. */
const modulesText = (modules: number): string =>
	modules === 1 ? "1 module" : `${String(modules)} modules`

/**
 * The lines a run that spent `spent` ends with under `budget`, by the specification: one naming its CPU beyond its
 * readyings where that passed the run part, then one for each property, in its record's order, whose largest import
 * loaded more modules than the import part, the CPU of its most costly import stated beside.
 */
export const overLinesOf = (
	spent: Pick<Spent, "run" | "rows">,
	budget: RunBudget
): ReadonlyArray<string> => [
	...(spent.run > budget.run
		? [
				`over its run budget: the run spent ${seconds(spent.run)} of CPU beyond its workers' starts and readyings, its run needs' opens and its pools' span (its parent's and its cases', their children's and backends' among it), its test.config.ts's run budget ${seconds(budget.run)}`
			]
		: []),
	...Arr.flatMap(spent.rows, (row) =>
		mostOf(row.modules) > budget.modules
			? [
					`over its import budget: ${row.label}'s module loads ${modulesText(mostOf(row.modules))} as a worker imports it, its test.config.ts's import budget ${String(budget.modules)} (its import took ${seconds(mostOf(row.imports))} of CPU)`
				]
			: []
	)
]

/** The lines of what a run printed that say it went past a part of its budget. */
export const budgetLinesOf = (printed: string): ReadonlyArray<string> =>
	Arr.filter(
		Str.split("\n")(printed),
		(line) =>
			Str.startsWith("over its run budget: ")(line) ||
			Str.startsWith("over its import budget: ")(line)
	)

/** How a run ended: its exit status, and the lines it printed that say it went past a part of its budget. */
type Ended = Readonly<{ exitCode: number; budgetLines: ReadonlyArray<string> }>

/**
 * What a run under `budgeted` must end with, by the specification, given what its own record says it spent: within both
 * parts, exit 0 and no budget line; past either, exit 1 and a line for each part it went past.
 */
export const budgetEndOf = (budgeted: Budgeted, spent: Spent): Ended => {
	const lines = overLinesOf(spent, budgetOf(budgeted))
	return { exitCode: Arr.isReadonlyArrayNonEmpty(lines) ? 1 : 0, budgetLines: lines }
}

/** What `toolchain-test run` is, run from a consumer's directory: the linked library's entry, by Node. */
const runCommand = [
	process.execPath,
	"--disable-warning=ExperimentalWarning",
	"vendor/testing/src/runner/cli-entry.ts",
	"run"
] as const

/** The record a run in `directory`'s consumer left in its cache, what it says it spent. */
const recordIn = (directory: string) =>
	FileSystem.FileSystem.pipe(
		Effect.flatMap((fs) => fs.readFileString(`${directory}/cache/toolchain-test/runs/last.json`)),
		Effect.flatMap(Schema.decodeEffect(Recorded))
	)

/**
 * Runs `toolchain-test run` in the consumer at `consumer` in a child process, its cache under `directory`, and answers
 * how it ended and what its JSON record says it spent.
 */
const endedIn = (directory: string, consumer: string) =>
	Effect.gen(function* () {
		const [exitCode, stdout, stderr] = yield* ran(
			consumer,
			runCommand[0],
			Arr.drop(runCommand, 1),
			{
				XDG_CACHE_HOME: `${directory}/cache`,
				GIT_CEILING_DIRECTORIES: directory,
				NO_COLOR: "1"
			}
		)
		const ended: Ended = { exitCode, budgetLines: budgetLinesOf(`${stdout}${stderr}`) }
		return { ended, spent: (yield* recordIn(directory)).report }
	})

/**
 * Writes the consumer into `directory` from the library at `library`, its runner config at the budget `budgeted` names,
 * and runs it (endedIn).
 */
export const budgetedRun = (directory: string, library: string, budgeted: Budgeted) =>
	Effect.gen(function* () {
		const consumer = `${directory}/consumer`
		const files = Arr.map(runnerFilesOf(layout), ([path, text]) =>
			path === "test.config.ts"
				? ([path, runnerConfigOf(budgetOf(budgeted))] as const)
				: ([path, text] as const)
		)
		yield* consumerIn(consumer, layout, library, files)
		return yield* endedIn(directory, consumer)
	})

/** A program's text that spends `millis` of this process's work (cpu.ts Cpu), then goes on. */
const burnText = (millis: number): string =>
	`{ const cpu = () => process.cpuUsage().user / 1000; const until = cpu() + ${String(millis)}; while (cpu() < until) {} }`

/** The CPU the burning consumer's sums module spends at its top level as a worker imports it: two or four seconds. */
export const importBurns = finite((source) => 2000 * source.draw(int(1, 2)))

/** The consumer's test module whose top level burns (burnedImportRun). */
const BURNED_MODULE = "test/sums.test.ts"

/**
 * A program that prints how many modules an import of the module at the path its argument names loads in a fresh Node
 * process: every URL a resolution made while it imports resolved to, Node's builtins left out, the module's own among
 * them. A second count beside runner/resolutions.ts modulesLoadedBy's walk of its graph, from a process that loaded
 * nothing of it before.
 */
const COUNT_PROGRAM = `import { registerHooks } from "node:module"\nimport { pathToFileURL } from "node:url"\n\nconst seen = new Set()\nregisterHooks({ resolve: (specifier, context, nextResolve) => { const resolved = nextResolve(specifier, context); if (!resolved.url.startsWith("node:")) seen.add(resolved.url); return resolved } })\nawait import(pathToFileURL(process.argv[2]).href)\nprocess.stdout.write(String(seen.size))\n`

/** What the count program printed: the modules an import loads. */
const Counted = Schema.fromJsonString(Schema.Finite)

/**
 * Writes the consumer into `directory` from the library at `library` under its measured budget (CONSUMER_BUDGET), its
 * sums module spending `burn` ms of its worker's CPU at its top level (burnText), so its import takes that much more CPU
 * and loads the same modules, as an import on a loaded machine takes more CPU than at rest; runs it (endedIn); and
 * answers how it ended, what its record says it spent, and how many modules a fresh process's import of each of its
 * test modules loads (COUNT_PROGRAM), by its path.
 */
export const burnedImportRun = (directory: string, library: string, burn: number) =>
	Effect.gen(function* () {
		const consumer = `${directory}/consumer`
		const files = Arr.map(runnerFilesOf(layout), ([path, text]) =>
			path === BURNED_MODULE
				? ([
						path,
						Str.replace("export const sums", `${burnText(burn)}\n\nexport const sums`)(text)
					] as const)
				: ([path, text] as const)
		)
		yield* consumerIn(consumer, layout, library, [...files, ["count.mjs", COUNT_PROGRAM] as const])
		const run = yield* endedIn(directory, consumer)
		const tested = Arr.filter(files, ([path]) => Str.startsWith("test/")(path))
		const counts = yield* Effect.forEach(tested, ([path]) =>
			Effect.flatMap(
				ran(
					consumer,
					process.execPath,
					["--disable-warning=ExperimentalWarning", "count.mjs", path],
					{}
				),
				([exitCode, stdout, stderr]) =>
					exitCode === 0
						? Effect.map(Schema.decodeEffect(Counted)(stdout), (count) => [path, count] as const)
						: Effect.die(
								`the count of ${path}'s modules exited ${String(exitCode)}: ${stdout}${stderr}`
							)
			)
		)
		const counted: Readonly<Record<string, number>> = Rec.fromEntries(counts)
		return { ...run, counted }
	})

/** The module a row's label names: its property's id, `<module>#<name>` (runner/stack.ts labelOf), its module. */
const moduleOfLabel = (label: string): string => Arr.headNonEmpty(Str.split("#")(label))

/**
 * What a run's record says each test module's imports loaded, by its path: the most modules any worker's import of it
 * loaded, for any property of it.
 */
export const modulesOf = (spent: Spent): Readonly<Record<string, number>> =>
	Arr.reduce(spent.rows, {}, (by: Readonly<Record<string, number>>, row) => {
		const module = moduleOfLabel(row.label)
		return { ...by, [module]: Math.max(by[module] ?? 0, mostOf(row.modules)) }
	})

/** The most CPU any worker's import of the burned module took, by a run's record. */
export const burnedCpuOf = (spent: Spent): number =>
	Arr.reduce(spent.rows, 0, (larger, row) =>
		moduleOfLabel(row.label) === BURNED_MODULE ? Math.max(larger, mostOf(row.imports)) : larger
	)

/** A consumer's runner config under budget parts of none: a property that reads what its record says, not how it ends. */
const unjudgedConfig = `import { defineRunner, noMutation } from "@bjornpagen/testing/runner"\nimport { Layer } from "effect"\n\nexport default defineRunner({ budget: { run: 0, modules: 0 }, include: ["test/*.test.ts"], smallStack: [], conditions: [], environment: [], layer: Layer.empty, mutation: noMutation })\n`

/** The CPU the readying property's costly need spends opening, on each worker that opens it: two or four seconds. */
export const readyingBurns = finite((source) => 2000 * source.draw(int(1, 2)))

/**
 * The readying consumer's files: its manifest, its runner config (unjudgedConfig), a need whose open spends `burn` ms
 * of the worker's CPU (a readying's, what no run part holds), and a test module of two light properties over it.
 */
const readyingFiles = (burn: number): ReadonlyArray<readonly [string, string]> => [
	["package.json", manifestOf(layout)],
	["test.config.ts", unjudgedConfig],
	[
		"test/opened.ts",
		`import { Effect } from "effect"\n\nexport const opened = {\n\tkey: "budget readying",\n\tbudget: ${String(4 * Math.max(burn, 1000))},\n\trunNeeds: [],\n\topen: Effect.sync(() => { ${burnText(burn)}; return Effect.succeed("opened") })\n}\n`
	],
	[
		"test/light.test.ts",
		`import { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\nimport { opened } from "./opened.ts"\n\n${Arr.join(
			Array.from(
				{ length: 2 },
				(_, at) =>
					`export const light${String(at)} = property.explore(int(0, 9), {\n\tneeds: { opened },\n\tsituations: [],\n\tcheck: ({ opened: value }) => (a) => Effect.flatMap(value, (read) => (read === "opened" && a + (9 - a) === 9 ? Effect.void : Effect.die("not nine"))),\n\toracle: { kind: "specification", name: "a + (9 - a) is 9" },\n\tkept: [],\n\tkills: []\n})\n`
			),
			"\n"
		)}`
	]
]

/**
 * The lighter of the two burns a run-need case compares, in milliseconds of the run parent's CPU: none or four seconds;
 * its heavier burn is RUN_NEED_STEP more.
 */
export const runNeedBurns = finite((source) => RUN_NEED_STEP * source.draw(int(0, 1)))

/** How much more the heavier run need of a case spends opening than the lighter, in milliseconds: four seconds. */
export const RUN_NEED_STEP = 4000

/**
 * The run-need consumer's files: its manifest, its runner config (unjudgedConfig), a run need whose open spends
 * `burn` ms of the run parent's CPU, and a test module of two properties over a need over it.
 */
const runNeedFiles = (burn: number): ReadonlyArray<readonly [string, string]> => [
	["package.json", manifestOf(layout)],
	["test.config.ts", unjudgedConfig],
	[
		"test/opened.ts",
		`import { Effect, Schema } from "effect"\nimport { Need, type RunNeed } from "@bjornpagen/testing/property"\n\nconst burned: RunNeed<string> = {\n\tkey: "budget burned",\n\tbudget: ${String(4 * burn)},\n\tvalue: Schema.String,\n\topen: () => Effect.sync(() => { ${burnText(burn)}; return "burned" })\n}\n\nexport const opened = Need.overRun(burned, {\n\tkey: "budget opened",\n\tbudget: ${String(4 * burn)},\n\topen: (value) => Effect.succeed(Effect.succeed(value))\n})\n`
	],
	[
		"test/light.test.ts",
		`import { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\nimport { opened } from "./opened.ts"\n\n${Arr.join(
			Array.from(
				{ length: 2 },
				(_, at) =>
					`export const light${String(at)} = property.explore(int(0, 9), {\n\tneeds: { opened },\n\tsituations: [],\n\tcheck: ({ opened: value }) => (a) => Effect.flatMap(value, (read) => (read === "burned" && a + (9 - a) === 9 ? Effect.void : Effect.die("not nine"))),\n\toracle: { kind: "specification", name: "a + (9 - a) is 9" },\n\tkept: [],\n\tkills: []\n})\n`
			),
			"\n"
		)}`
	]
]

/**
 * Runs `toolchain-test run` in the consumer at `consumer` on `workers` workers, its cache under `directory`: its CPU
 * allowance stated to it as the runner states one to every process it starts (workers.ts allowanceVariable), two CPUs
 * a worker, the share a run takes a worker of for every two (workersOf), so the run's width is the case's whatever this
 * process's own allowance is, and no cgroup caps its CPU (a CPU quota on the run, as this ran under, changes the very
 * machine the run part claims to be independent of). It answers what the run's record says it spent.
 */
const recordOn = (directory: string, consumer: string, workers: number) =>
	Effect.andThen(
		ran(consumer, runCommand[0], Arr.drop(runCommand, 1), {
			XDG_CACHE_HOME: `${directory}/cache`,
			GIT_CEILING_DIRECTORIES: directory,
			NO_COLOR: "1",
			[allowanceVariable]: String(CPUS_A_WORKER * workers)
		}),
		Effect.map(recordIn(directory), (recorded) => recorded.report)
	)

/**
 * The CPUs a run's allowance holds for each worker it takes (workers.ts workersOf: its allowance halved).
 *
 * @formatConstant workers.ts workersOf, a worker for every two CPUs of a run's allowance
 */
const CPUS_A_WORKER = 2

/**
 * Writes the readying consumer, its need spending `burn` ms opening, into `directory` from the library at `library` and
 * runs it on one worker (recordOn), answering what its record says it spent beyond its readyings.
 */
export const readyingRun = (directory: string, library: string, burn: number) =>
	Effect.gen(function* () {
		const consumer = `${directory}/consumer`
		yield* consumerIn(consumer, layout, library, readyingFiles(burn))
		const spent = yield* recordOn(directory, consumer, 1)
		return spent.run
	})

/**
 * Writes the run-need consumer, its run need spending `burn` ms, into `directory` from the library at `library` and runs
 * it on one worker (recordOn), answering what its record says it spent beyond its readyings.
 */
export const runNeedRun = (directory: string, library: string, burn: number) =>
	Effect.gen(function* () {
		const consumer = `${directory}/consumer`
		yield* consumerIn(consumer, layout, library, runNeedFiles(burn))
		const spent = yield* recordOn(directory, consumer, 1)
		return spent.run
	})

/**
 * The CPU a worker of a run may spend starting, from its process's start to its ready message (runner/worker.ts, its
 * entry worker-entry.ts): the toolchain's own work, which no package's budget holds, since every worker of every run
 * pays it.
 * @limitKind measured
 * @owner the testing library's runner
 * @unit milliseconds of CPU, a worker's own (runner/usage.ts UsageReport workerStarts)
 * @scope each worker's start in a `toolchain-test run`
 * @evidence ~/.cache/metis/METIS-DBOPT/runs/budget/3b/dbopt-3b-measure.jsonl in lane METIS-DBOPT's tree: one line per
 *   runPackage of any runner config during a whole run of the testing package (instrument3b.patch.py over runner/run.ts,
 *   read by budget-measure3b.py, beside it), each with its config's placeholder budget and its report's parts, and the testing package's own run's report beside it
 * @observed 2026-11-27 13:30 to 14:42 UTC
 * @environment cassowary, Ubuntu 26.04 (Linux 7.0.0-1018-aws) on AWS Graviton3, 64 arm64 CPUs, 247 GiB, load 340 to
 *   480 from other sessions; Node 26.13.1; the toolchain at 24300eac with the change that states this budget
 * @workload every property of the testing package, 284, at 4 workers (CPUQuota 800%), none answered from a verdict
 *   cache (a fresh XDG_CACHE_HOME), TEST_SEED unset
 * @result 60 starts (56 of the consumers' runs, 4 of the testing package's), median 791 ms, most 990 ms
 * @decision twice the most, 1,980 ms
 * @revalidate a change to the worker's entry or to what it loads, a Node upgrade, or another machine
 */
export const WORKER_START_BUDGET = 1_980

/** The most workers of a run of the consumer the start property makes: one or two. */
export const startWorkers = finite((source) => source.draw(int(1, 2)))

/**
 * Writes the consumer into `directory` from the library at `library` and runs it on at most `workers` workers
 * (recordOn), answering what its record says each worker it started spent starting.
 */
export const startsRun = (directory: string, library: string, workers: number) =>
	Effect.gen(function* () {
		const consumer = `${directory}/consumer`
		yield* consumerIn(consumer, layout, library, runnerFilesOf(layout))
		const spent = yield* recordOn(directory, consumer, workers)
		return spent.workerStarts
	})

/**
 * The share of a spend by which a run part may grow, a partition's midpoint: of what a wider run's parent spends more
 * while its pools run (forking, feeding and watching its workers), or of what a costly first case spends cold. The run
 * part of a correct partition holds none of the spend, and the defect each property kills, the parent's per-worker
 * machinery or each worker's first cases counted cold as the run's, holds all of it, so the midpoint separates the two
 * with the most margin either way, however the spend's size falls.
 *
 * @limitKind derived
 * @owner the testing library's budget properties (budget.test.ts aRunsPartHoldsNoWidth and aRunsPartHoldsNoWarmUp)
 * @unit a fraction of the wider run's pooled growth, or of the first case's cold cost
 * @scope each width case of the one, against its parent's pooled growth, and each warm-up case of the other, against its
 *   first case's cold cost
 * @from the two outcomes each property tells apart, a growth of none of the spend and one of all of it
 * @derivation their midpoint, a half
 */
export const WIDTH_PARTITION_SHARE = 1 / 2

/** A width a run is made at beside one worker, and the shape of the cases each of its properties runs. */
type WidthRun = Readonly<{ workers: number; shape: "many short cases" | "few long cases" }>

/** The most workers a width case runs on: four, one for each of the consumer's properties. */
const WIDEST = 4

/** Two or four workers, and each shape: xp's many short cases, mastery-narration's few long ones. */
export const widthRuns = finite((source): WidthRun => ({
	workers: source.draw(element([2, WIDEST] as const)),
	shape: source.draw(element(["many short cases", "few long cases"] as const))
}))

/**
 * A case's body that runs code cold on a worker the first time (an array built, sorted and summed, its functions
 * interpreted and then compiled by V8 on each worker that runs them), `rounds` times.
 */
const workText = (rounds: number): string =>
	`let total = 0; for (let round = 0; round < ${String(rounds)}; round++) { const items = Array.from({ length: 2000 }, (_, at) => (at * 7919) % 1009); items.sort((a, b) => a - b); total += items.reduce((sum, item) => sum + item, 0) }; if (total < 0) throw new Error("negative")`

/**
 * The width consumer's layout: the budget consumers' (layout) with a lockfile, so the run's parent can hash a module's
 * closure (runner/module-closure.ts finds its workspace by the lockfile nearest above its root).
 */
const widthLayout: Layout = { ...layout, lockfile: true }

/**
 * How many modules each of the width consumer's chains holds (widthFiles): enough that the run's parent's walk of one
 * chain, which each worker the run forks asks for once (walkedNeed), grows a wider run's pooled CPU by far more than its
 * run part grows by otherwise (its cases' CPU on more workers), so half the pooled growth stands clear both of a run part
 * that leaves it out and of one that counts it.
 *
 * @limitKind provisional
 * @owner the testing library's budget properties (budget.test.ts aRunsPartHoldsNoWidth)
 * @unit modules in one chain, each of about 1.3 kB
 * @scope each of the four chains of each width consumer
 * @guards fewer, and a wider run's pooled CPU grows by its parent's per-worker machinery alone, which the kill census of
 *   2026-11-30 at toolchain 0d007fc1 and at 8dc4da26 found cheaper than a worker's start (the property's kill survived
 *   with no chain), so half of it may fall within what a correct run part grows by otherwise and the property tells
 *   neither outcome apart
 * @measure the property's own check, each run's record stating both growths: a case red with its run part grown by about
 *   half its pooled growth asks for more modules; on 2026-12-08 at toolchain c21f287 the four cases' run parts grew by
 *   -60 to 155 ms and their pooled CPU by 536 to 1,879 ms, so the midpoint stood at least 268 ms above the run part's
 *   growth and at least 267 ms below the growth a run part that counts the pooled CPU would make
 * @origin set at 3,000 on 2026-11-30 against a worker's start of about 0.8 s (WORKER_START_BUDGET's evidence) and a
 *   parse and hash of a module of this size of well under a millisecond of the parent's CPU: about 1 to 3 s a chain
 * @recorded 2026-11-30
 */
const CHAIN_MODULES = 3000

/**
 * Module `at` of chain `chain`, `chains/<chain>/link-<at>.ts`: a table of a hundred numbers beside it, so parsing it is
 * a module's work, and an import of the next module of the chain but for the last.
 */
const linkFile = (chain: number, at: number): readonly [string, string] => [
	`chains/${String(chain)}/link-${String(at)}.ts`,
	`${at < CHAIN_MODULES ? `import { link as next } from "./link-${String(at + 1)}.ts"\n\n` : ""}export const table = [${Arr.join(
		Array.from({ length: 100 }, (_, cell) => String((at * 7919 + cell * 104_729) % 1_000_003)),
		", "
	)}]\n\nexport const link = ${at < CHAIN_MODULES ? "next" : String(chain)} + table.length\n`
]

/**
 * The width consumer's need that walks a chain of its own on each worker: its open asks the run's parent for the closure
 * hash of the first module of the chain its worker's index names (ModuleClosure hashOf), which the parent walks once a
 * run, every module of the chain parsed and hashed in the parent while its pools run; no test module imports a chain,
 * so no verdict key reads one. A run on one worker walks one chain, one on two or four as many as it forks workers.
 */
const walkedNeed = `import { Effect } from "effect"\nimport { ModuleClosure, WorkerIndex } from "@bjornpagen/testing/property"\n\nexport const walked = {\n\tkey: "budget walked",\n\tbudget: 60000,\n\trunNeeds: [],\n\topen: Effect.gen(function* () {\n\t\tconst closures = yield* ModuleClosure\n\t\tconst worker = yield* WorkerIndex\n\t\tconst hash = yield* closures.hashOf(new URL(\`../chains/\${String(worker.index)}/link-1.ts\`, import.meta.url).href)\n\t\treturn Effect.succeed(hash)\n\t})\n}\n`

/**
 * The width consumer's files: its manifest and lockfile's layout (widthLayout), its runner config (unjudgedConfig), a
 * chain of CHAIN_MODULES modules for each worker the widest run forks, the need that walks its worker's chain
 * (walkedNeed), and four test modules of one property each over it, so a run of more workers spreads them
 * (runner/schedule.ts keeps a module's properties together): many short cases each (explore's), or few long ones (an
 * exhaustion of three).
 */
const widthFiles = (shape: WidthRun["shape"]): ReadonlyArray<readonly [string, string]> => [
	["package.json", manifestOf(widthLayout)],
	["test.config.ts", unjudgedConfig],
	["test/walked.ts", walkedNeed],
	...Array.from({ length: WIDEST * CHAIN_MODULES }, (_, at) =>
		linkFile(Math.floor(at / CHAIN_MODULES), (at % CHAIN_MODULES) + 1)
	),
	...Array.from({ length: 4 }, (_, at): readonly [string, string] => [
		`test/part${String(at)}.test.ts`,
		shape === "many short cases"
			? `import { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\nimport { walked } from "./walked.ts"\n\nexport const part${String(at)} = property.explore(int(0, 9), {\n\tneeds: { walked },\n\tsituations: [],\n\tcheck: ({ walked: hash }) => () => Effect.flatMap(hash, () => Effect.sync(() => { ${workText(4)} })),\n\toracle: { kind: "specification", name: "a sort sums" },\n\tkept: [],\n\tkills: []\n})\n`
			: `import { Effect } from "effect"\nimport { finite, int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\nimport { walked } from "./walked.ts"\n\nexport const part${String(at)} = property.exhaust(finite((source) => source.draw(int(0, 2))), {\n\tneeds: { walked },\n\tsituations: [],\n\tcheck: ({ walked: hash }) => () => Effect.flatMap(hash, () => Effect.sync(() => { ${workText(400)} })),\n\toracle: { kind: "specification", name: "a sort sums" },\n\tkept: [],\n\tkills: []\n})\n`
	])
]

/**
 * What the width consumer's runs at one worker and at `workers` spent, as their records say: each run's run part, and
 * how much more the wider run's parent spent while its pools ran.
 */
type WidthSeen = Readonly<{ narrow: number; wide: number; pooledGrown: number }>

/**
 * Writes the width consumer of `shape` into `narrowDirectory` and `wideDirectory` from the library at `library`, runs
 * it on one worker in the first and on `workers` in the second (recordOn), and answers what each record says.
 */
export const widthSeen = (
	narrowDirectory: string,
	wideDirectory: string,
	library: string,
	run: WidthRun
) =>
	Effect.gen(function* () {
		const narrowConsumer = `${narrowDirectory}/consumer`
		const wideConsumer = `${wideDirectory}/consumer`
		yield* consumerIn(narrowConsumer, widthLayout, library, widthFiles(run.shape))
		yield* consumerIn(wideConsumer, widthLayout, library, widthFiles(run.shape))
		const narrow = yield* recordOn(narrowDirectory, narrowConsumer, 1)
		const wide = yield* recordOn(wideDirectory, wideConsumer, run.workers)
		return {
			narrow: narrow.run,
			wide: wide.run,
			pooledGrown: wide.pooled - narrow.pooled
		} satisfies WidthSeen
	})

/** The CPU the warm-up consumer's costly property spends in its first case on a worker, once: two or four seconds. */
export const warmUpBurns = finite((source) => 2000 * source.draw(int(1, 2)))

/**
 * The warm-up consumer's files: its manifest, its runner config (unjudgedConfig), and a test module of one property
 * whose first case on a worker builds a table the module keeps, spending `burn` ms of the worker's CPU once, every later
 * case reading it: what a worker's cold first case costs beyond a warm one, as a module's caches, V8's compiles of its
 * code and the library's own first steps cost it.
 */
const warmUpFiles = (burn: number): ReadonlyArray<readonly [string, string]> => [
	["package.json", manifestOf(layout)],
	["test.config.ts", unjudgedConfig],
	[
		"test/warm.test.ts",
		`import { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\n\nlet table: ReadonlyArray<number> | undefined\n\nconst tableOf = (): ReadonlyArray<number> => {\n\tif (table === undefined) {\n\t\t${burnText(burn)}\n\t\ttable = Array.from({ length: 10 }, (_, at) => 9 - at)\n\t}\n\treturn table\n}\n\nexport const warm = property.explore(int(0, 9), {\n\tneeds: {},\n\tsituations: [],\n\tcheck: () => (a) => (a + (tableOf()[a] ?? 0) === 9 ? Effect.void : Effect.die("not nine")),\n\toracle: { kind: "specification", name: "a + (9 - a) is 9" },\n\tkept: [],\n\tkills: []\n})\n`
	]
]

/**
 * Writes the warm-up consumer, its first case on a worker spending `burn` ms, into `directory` from the library at
 * `library` and runs it on one worker (recordOn), answering what its record says it spent beyond its readyings.
 */
export const warmUpRun = (directory: string, library: string, burn: number) =>
	Effect.gen(function* () {
		const consumer = `${directory}/consumer`
		yield* consumerIn(consumer, layout, library, warmUpFiles(burn))
		const spent = yield* recordOn(directory, consumer, 1)
		return spent.run
	})

/** How many cases the counting consumer's property runs: one to three. */
export const countedCases = finite((source) => source.draw(int(1, 3)))

/** The file the counting consumer's property writes a line to each time its check runs, in the consumer's directory. */
const COUNTED_FILE = "ran.txt"

/**
 * The counting consumer's files: its manifest, its runner config (unjudgedConfig), and a test module of one property
 * over the numbers 1 to `cases` whose check writes a line to COUNTED_FILE in the directory its worker runs in, each time
 * it runs: one that needs Checkout.dir (`inChildren`), as a property whose cases run the repository's code in child
 * processes does, or one that needs nothing.
 */
const countedFiles = (
	cases: number,
	inChildren: boolean
): ReadonlyArray<readonly [string, string]> => [
	["package.json", manifestOf(layout)],
	["test.config.ts", unjudgedConfig],
	[
		"test/counted.test.ts",
		Arr.join(
			[
				'import { appendFileSync } from "node:fs"',
				'import { Effect } from "effect"',
				...(inChildren ? ['import { Checkout } from "@bjornpagen/testing/checkout"'] : []),
				'import { finite, int } from "@bjornpagen/testing/gen"',
				'import { property } from "@bjornpagen/testing/property"',
				"",
				`const written = (directory: string, a: number): void => appendFileSync(directory + "/${COUNTED_FILE}", String(a) + "\\n")`,
				"",
				`export const counted = property.exhaust(finite(int(1, ${String(cases)})), {`,
				`\tbox: "the numbers 1 to ${String(cases)}",`,
				inChildren ? "\tneeds: { checkout: Checkout.dir }," : "\tneeds: {},",
				"\tsituations: [],",
				inChildren
					? "\tcheck: ({ checkout }) => (a) => Effect.map(checkout, (directory) => written(directory, a)),"
					: "\tcheck: () => (a) => Effect.sync(() => written(process.cwd(), a)),",
				'\toracle: { kind: "specification", name: "every number is written" },',
				"\tkept: [],",
				"\tkills: []",
				"})",
				""
			],
			"\n"
		)
	]
]

/**
 * Writes the counting consumer of `cases` cases into `directory` from the library at `library`, its property one that
 * runs in child processes or not (`inChildren`), runs it on one worker, and answers how many times its check ran: the
 * lines its property wrote.
 */
export const countedRun = (
	directory: string,
	library: string,
	cases: number,
	inChildren: boolean
) =>
	Effect.gen(function* () {
		const consumer = `${directory}/consumer`
		yield* consumerIn(consumer, layout, library, countedFiles(cases, inChildren))
		yield* ran(consumer, runCommand[0], Arr.drop(runCommand, 1), {
			XDG_CACHE_HOME: `${directory}/cache`,
			GIT_CEILING_DIRECTORIES: directory,
			NO_COLOR: "1",
			[allowanceVariable]: String(CPUS_A_WORKER)
		})
		const fs = yield* FileSystem.FileSystem
		const written = yield* fs.readFileString(`${consumer}/${COUNTED_FILE}`)
		return Arr.filter(Str.split("\n")(written), Str.isNonEmpty).length
	})
