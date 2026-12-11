/**
 * Each task of a turbo run takes its share of the machine, the one width every tool and pool derives from (testing's
 * workers.ts processors, shareHere): each wrapper (toolchain-oxlint, toolchain-oxfmt, toolchain-fallow,
 * toolchain-typecheck), run as a task of a turbo run toolchain-turbo starts, hands its tool the machine's CPU allowance
 * over the tasks the run executes at once (the fewer of turbo's concurrency and the tasks its dry run plans that run a
 * script), rounded down and one at least, by the tool's own flag (oxlint's and oxfmt's `--threads=N`, fallow's
 * `--threads N`) and by RAYON_NUM_THREADS always, tsrs by RAYON_NUM_THREADS alone with one checker (`--checkers 1`, a
 * checker no thread but a universe of types, shared/threads.ts ONE_CHECKER), and passes the caller's arguments on; and
 * a test task takes the same share, its test pool half of it (testWorkers) and the V8 pool of each Node process it
 * starts all of it (nodePoolFlag), so the tasks' pools sum to the run's allowance at most: so a narrow run's tools use
 * the machine (six tasks at every processor, a sixth each, where the concurrency alone would hand each one thread) and
 * a wide run's sum to the machine's CPUs at most, where every tool took the whole machine (GATETHREADS, 2026-11-20: 64
 * threads in each of 32 oxlint tasks, one live gate's oxlint at about 5,400% CPU). A load alone (loadWorkers) takes
 * half the run's allowance, not of its share: it is the check's long tail, and held to its share of a check of 24 tasks
 * it ran one process for 1h50m while the CPUs its siblings left stood idle (main's ruling, 2026-11-26, lane LOADFAST).
 * So the invariant that holds is: the run's tasks hold their shares, the allowance at most, and a load among them holds
 * half the allowance where it would hold its share, so the run holds at most one and a half times its allowance while
 * its tasks run beside its load, and half of it once only the load runs. A TURBO_CONCURRENCY of `N%` that
 * toolchain-turbo is started under names its allowance alone, N% of the kernel's CPUs: its tasks at once are turbo's
 * configured concurrency on that allowance, never the share again, which ran a unit's independent tasks one after
 * another (GATE-PARALLEL, 2026-12-10). Each case runs toolchain-turbo from the checkout, turbo a stub in its root's
 * node_modules/.bin answering its configuration and dry run as a turbo of the case's shape would and running the case's
 * wrapper as its task, the wrapper's tool a stub that writes down what it was handed. Oracle: the specification,
 * threadsPerTask's JSDoc and turbo's documented concurrency (a whole number of tasks, or a share of the processors).
 */
import { assert } from "@bjornpagen/testing/assert"
import { Checkout } from "@bjornpagen/testing/checkout"
import { property, ReplayToken } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Effect, Option } from "effect"
import { allowanceOfRun, handedTo, tasksOf, threadings } from "#threads.fixtures.ts"

export const threadsShared = property.exhaust(threadings, {
	box: "each wrapper of the gate's tools and a test task, each a task of a run toolchain-turbo starts: six tasks at every processor, more tasks than processors at every processor, and more at a quarter of them, each under the kernel's allowance and under 4 given its starter, its starter started under TURBO_CONCURRENCY=25% or none",
	needs: { dir: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ dir, checkout }) =>
		(threaded) =>
			Effect.gen(function* () {
				const directory = yield* dir
				const root = yield* checkout
				const cpus = allowanceOfRun(threaded)
				const tasks = tasksOf(threaded.shape, cpus)
				const share = Math.max(1, Math.floor(cpus / tasks))
				const run = yield* handedTo(root, directory, threaded)
				const { handed } = run
				const held = tasks * (handed.kind === "tool" ? handed.variable : handed.share)
				const heldBesideLoad = handed.kind === "tool" ? held : held - handed.share + handed.load
				assert.deepEqual(
					{
						status: run.status,
						handed,
						passed: run.passed,
						within: held <= cpus,
						withinBesideLoad: heldBesideLoad <= cpus + Math.floor(cpus / 2)
					},
					{
						status: 0,
						handed:
							threaded.wrapped.kind === "tool"
								? {
										kind: "tool",
										variable: share,
										flag: Option.some(threaded.wrapped.flagged(share))
									}
								: {
										kind: "test",
										share,
										workers: Math.max(1, Math.floor(share / 2)),
										pool: share,
										load: Math.max(1, Math.floor(cpus / 2))
									},
						passed: true,
						within: true,
						withinBesideLoad: true
					}
				)
			}),
	oracle: {
		kind: "specification",
		name: "a tool of the gate is handed the machine's logical CPUs over the tasks its run executes at once, the fewer of its concurrency and its tasks, one at least, a share its starter is started under naming its allowance alone, so a narrow run's tools use the machine and a wide run's hold it at most, and the typecheck one checker; a load takes half the run's allowance, so a run holds one and a half times its allowance at most"
	},
	kept: [
		{
			token: ReplayToken("src/threads.test.ts#threadsShared:-:3.0.0.0"),
			reason:
				"toolchain-typecheck as a task, handed an argument its stub turbo wrote as `--an-argument`: since dcc1967 the wrapper refuses every argument but a project and a check flag, so it exited 2 before its tool started; the fixture hands each wrapper an argument it takes (shared/typecheck-flags.ts for the typecheck)",
			since: "2026-12-09"
		}
	],
	kills: [
		{
			file: "packages/testing/src/workers.ts",
			original: "\t\t\treturn threadsPerTask(allowance, tasksAtOnceHere(allowance))\n",
			replacement: "\t\t\treturn allowance\n",
			why: "Every tool is handed the whole machine, as each sized its pool before: a run of many tasks holds their count times the machine's CPUs (GATETHREADS: 32 oxlint tasks of 64 threads each); the property fails."
		},
		{
			file: "packages/devtools/src/shared/threads.ts",
			original: "\t\treturn widthOf(Math.min(width, tasks))\n",
			replacement: "\t\treturn widthOf(width)\n",
			why: "A run is sized by its concurrency alone, so a check of six tasks at a concurrency of every processor hands each tool one thread and leaves the machine idle; the property fails for the narrow run."
		},
		{
			file: "packages/devtools/src/shared/threads.ts",
			original:
				"\t\treturn Arr.filter(plan.tasks, (task) => task.command !== NONEXISTENT).length\n",
			replacement: "\t\treturn plan.tasks.length\n",
			why: "A task the dry run plans for a package without the script counts as one the run executes, so a narrow run reads wider than it is and hands each tool less than its share; the property fails for the narrow run."
		},
		{
			file: "packages/testing/src/workers.ts",
			original:
				"\treturn tasksOn(Option.getOrElse(startedConcurrency(), configuredConcurrency), allowance)\n",
			replacement: "\treturn widthOf(1)\n",
			why: "A task toolchain-turbo told its run's width reads itself as a run of one, so every tool of a turbo run takes the whole machine; the property fails."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "widthOf((processors * concurrency.percent) / 100)",
			replacement: "widthOf(concurrency.percent)",
			why: "A share of the processors is read as a count of tasks, so a run at a quarter of them hands each tool the CPUs over 25 tasks, not over a quarter of the machine; the property fails."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: '\t\t\tOption.filter((concurrency) => concurrency.kind === "tasks"),\n',
			replacement: "",
			why: "toolchain-turbo started under a share reads it again as its tasks at once, a share of the allowance that share named: a unit at 6.25% on 64 CPUs ran its 4 CPUs one task at a time, a gate of 26 independent tasks waiting out their sum (GATE-PARALLEL, grizzle's cold check 986 s for 368 CPU-s); the property fails for every run started at 25%."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "\t\t\tenv: environment,\n",
			replacement: "\t\t\tenv: { ...environment, TURBO_CONCURRENCY: _held },\n",
			why: "turbo's configuration is read with the TURBO_CONCURRENCY toolchain-turbo is started under, which `turbo config` reports over turbo.json's, so a share it is started under is its tasks at once again; the property fails for every run started at 25%."
		},
		{
			file: "packages/devtools/src/shared/threads.ts",
			original: `\t\tenv: { ...variables, RAYON_NUM_THREADS: \`\${threads}\` },\n`,
			replacement: "\t\tenv: variables,\n",
			why: "No tool is handed RAYON_NUM_THREADS, so tsrs, which reads no thread flag, and oxlint's tsrs-lint child size their pools to the whole machine; the property fails."
		},
		{
			file: "packages/devtools/src/shared/threads.ts",
			original: '\t\tleading: ["tsrs", ...ONE_CHECKER],\n',
			replacement: '\t\tleading: ["tsrs"],\n',
			why: "tsrs's checkers are left at its default of four beside its Rayon pool, so one typecheck handed one thread keeps about 1.45 cores busy (TOOLTRUST's probe at allowance 4) and builds each type its files read across a module boundary four times; the property fails for the typecheck."
		},
		{
			file: "packages/devtools/src/shared/threads.ts",
			original: "\t\tthreadArguments: () => []\n\t}\n} as const",
			replacement: `\t\tthreadArguments: (threads) => ["--checkers", \`\${threads}\`]\n\t}\n} as const`,
			why: "tsrs is handed a checker for each thread of its share, as it was: qti-pie's ledger run alone at 64 checkers made 477 million instantiations in 15.3 GB where one makes 45.6 million in 1.3 GB (TYPECOST); the property fails for the typecheck at every share but one."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "export const testWorkers: Width = workersOf(processors)\n",
			replacement: "export const testWorkers: Width = workersOf(allowanceOf(cpuFactsHere()))\n",
			why: "A test task's pool takes half the whole allowance beside every other task of its run, four workers beside four tasks at an allowance of 4, where a test task holds its share; the property fails for the test task."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "export const nodePoolFlag = poolFlagOf(processors)\n",
			replacement: "export const nodePoolFlag = poolFlagOf(allowanceOf(cpuFactsHere()))\n",
			why: "Each Node process a task starts sizes V8's background pool to the whole allowance, not its share; the property fails for the test task."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "export const loadWorkers: Width = workersOf(runAllowance)\n",
			replacement: "export const loadWorkers: Width = workersOf(processors)\n",
			why: "A load takes half its task's share, as it did before: one process in a check of 24 tasks at an allowance of 32, every landing waiting 1h50m on it; the property fails for the test task of every run of more than one task."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "export const loadWorkers: Width = workersOf(runAllowance)\n",
			replacement: "export const loadWorkers: Width = workersOf(allowanceOf(cpuFactsHere()))\n",
			why: "A load takes half the kernel's allowance, not its run's: a check given 4 CPUs runs half the machine's worth of load processes; the property fails for every case given 4."
		},
		{
			file: "packages/devtools/src/turbo.ts",
			original: `\t\t\t\t\t[runAllowanceVariable]: \`\${processors}\`,\n`,
			replacement: "",
			why: "A run given 4 CPUs leaves its tasks to read the kernel's, as turbo strips the allowance it was given: each of four tasks took 64 over 4 and PRINTONCE3's gate at an allowance of 4 kept 13 to 16 cores busy; the property fails for every case given 4."
		}
	]
})
