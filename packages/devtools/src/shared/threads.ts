import {
	type InstalledCommand,
	installedCommand,
	processors,
	startedTasksAtOnce,
	type Width,
	widthOf
} from "@bjornpagen/testing/workers"
import { Array as Arr, Effect, Option, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { DevtoolFailure, failureFrom } from "#shared/devtool.ts"
import { Repository } from "#shared/repository.ts"

/**
 * How many threads each tool of the gate takes (GATETHREADS, 2026-11-20): its task's share of the machine, testing's
 * processors, the one width source every tool and every test pool of a run derives from (workers.ts shareHere: the CPU
 * allowance over the tasks the enclosing turbo run executes at once), where each tool sized its pool to the whole
 * machine under a turbo of many tasks (oxlint's "using 64 threads" in each of 32 tasks; one live gate's oxlint ran at
 * about 5,400% CPU). A repository's scripts run turbo through toolchain-turbo, which sets TURBO_CONCURRENCY to the tasks
 * the run executes at once (runWidth: the fewer of turbo's concurrency and the tasks its dry run plans), which turbo
 * hands each task. No script names a thread count (the workspace gate's no-worker-flags).
 */

/**
 * The tasks a run started here executes at once on its own CPUs (testing's startedTasksAtOnce), or the failure that its
 * concurrency is no count or turbo's configuration could not be read.
 */
const tasksAtOnce = Effect.try({
	try: () => startedTasksAtOnce(processors),
	catch: failureFrom(
		"turbo's concurrency could not be read: a whole number of at least 1 or a share of the processors, N%"
	)
})

/**
 * The command turbo's dry run names for a task whose package has no script of its name, which it plans and never
 * runs.
 *
 * @formatConstant turbo 2.11.14's `turbo run --dry=json`: each task's `command`, this text for a package without the
 *   script
 */
const NONEXISTENT = "<NONEXISTENT>"

/** What a dry run of `turbo run` reports that this reads: each task it plans, by the command it runs. */
const DryRun = Schema.fromJsonString(
	Schema.Struct({ tasks: Schema.Array(Schema.Struct({ command: Schema.String })) })
)

/**
 * A `turbo run` as toolchain-turbo is given it, parsed once (turbo.ts): `run` and turbo's own arguments, at least one
 * task or flag beside it, none of them a flag that states what the wrapper decides (its width, its directory); and
 * the arguments turbo passes its tasks, `--` and what follows it, none where it is given none.
 */
export type TurboRun = Readonly<{
	own: readonly ["run", string, ...Array<string>]
	passed: ReadonlyArray<string>
}>

/** The tasks a run runs, as its dry run plans them (a task whose package has no such script runs nothing and is none
 * of them). */
const tasksOfRun = (run: TurboRun) =>
	Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const turbo = yield* rootCommand("turbo")
		const planned = yield* spawner
			.string(ChildProcess.make(turbo, [...run.own, "--dry=json"], { stderr: "ignore" }))
			.pipe(Effect.mapError(failureFrom("turbo's dry run could not be run")))
		const plan = yield* Schema.decodeEffect(DryRun)(planned).pipe(
			Effect.mapError(failureFrom("turbo's dry run reported no tasks this reads"))
		)
		return Arr.filter(plan.tasks, (task) => task.command !== NONEXISTENT).length
	})

/**
 * The tasks a run executes at once (toolchain-turbo): the fewer of its width (testing's startedTasksAtOnce: the count of
 * tasks the TURBO_CONCURRENCY it is started under names, else turbo's configured concurrency on its own allowance,
 * processors, the share a TURBO_CONCURRENCY of `N%` names of the kernel's CPUs, spent on the allowance alone) and the
 * tasks the run has, one at least, so a run of a few tasks at a wide concurrency hands each tool a share of the machine
 * its tasks can use, a run of many never holds more than its allowance, and a narrow unit runs its independent tasks
 * side by side, one CPU each, where it ran them one after another.
 */
export const runWidth = (run: TurboRun) =>
	Effect.gen(function* () {
		const width = yield* tasksAtOnce
		const tasks = yield* tasksOfRun(run)
		return widthOf(Math.min(width, tasks))
	})

/** The variables a tool is started with beside its threads, read once before it starts. */
type Environment = Effect.Effect<Readonly<Record<string, string>>, DevtoolFailure, Repository>

/**
 * A tool of the gate as its wrapper runs it: the program, a command of the packages the repository's root lists
 * (rootCommand), and the arguments that name the tool, the arguments that hand it a count of threads, which go before
 * the caller's, none for a tool whose pool reads no flag, and the variables it is started with; every tool is handed
 * the count as RAYON_NUM_THREADS too, the variable each one's thread pool reads when no flag sizes it (tsrs's, which
 * reads no flag; oxlint's `tsrs-lint`, the child its type-aware rules run in; the pools of fallow's that its flag
 * leaves to Rayon).
 */
type Tool = Readonly<{
	program: string
	leading: ReadonlyArray<string>
	environment: Environment
	threadArguments: (threads: number) => ReadonlyArray<string>
}>

/** The variables of a tool started with none but its threads. */
const NO_VARIABLES: Environment = Effect.succeed({})

/**
 * The variable oxlint takes its type-aware linter from, ahead of any search: a file, or a directory holding one
 * (oxlint 1.96.0, crates/oxc_linter/src/tsgolint.rs). Without it oxlint takes the nearest node_modules/.bin above its
 * working directory that holds `tsrs-lint` or `tsgolint`, then the PATH's, so a package of its own listing
 * oxlint-tsgolint, a `tsgolint` on the PATH, or the variable left in a caller's environment chose the linter, and the
 * checker it reads, for every file it lints.
 */
const LINTER_VARIABLE = "OXLINT_TSGOLINT_PATH"

/**
 * The command `program` an install links for `directory` (testing's installedCommand: the nearest node_modules/.bin at
 * or above it that holds one), by its path, never by a search of the caller's PATH, or the failure naming it missing
 * and the fix, before anything starts, exit 2.
 */
export const commandAt = (directory: string, program: string) =>
	Effect.try({
		try: () => installedCommand(directory, program),
		catch: failureFrom(`${program} is not installed for ${directory}`)
	})

/**
 * The command `program` of a package the repository's root lists (commandAt the root): a wrapper started as itself
 * (`node_modules/.bin/toolchain-oxlint`, as a test or a lane runs it, with no package manager to put that directory on
 * the PATH) runs the same tool as one a package script starts, where a search of the PATH failed as a spawn's NotFound
 * or ran whatever the PATH held.
 */
export const rootCommand = (program: string) =>
	Effect.flatMap(Repository, ({ root }) => commandAt(root, program))

/**
 * oxlint's type-aware linter, named to it (LINTER_VARIABLE): the `tsrs-lint` of the tsrs package the repository's root
 * lists (rootCommand), tsrs's port of the TypeScript the typecheck reads, whatever directory oxlint runs in and
 * whatever its caller's environment names.
 */
const typeAwareLinter: Environment = Effect.map(rootCommand("tsrs-lint"), (linter) => ({
	[LINTER_VARIABLE]: linter
}))

/**
 * The one type checker tsrs checks a program with (`--checkers 1`, TypeScript's own option): a checker is no thread
 * but a universe of types, each built by the checker that needs it, so a program checked by several builds again, in
 * each, every type their files read across a module boundary that no declaration states, an inferred level of a schema
 * the whole of it, and with one each type the program needs is built once. qti-pie's ledger, one package, at 64
 * checkers, a checker for each thread of its share run alone, made 477 million instantiations and 15.3 GB where one
 * checker makes 45.6 million in 1.3 GB, each of the other 63 deriving pantry's and the ledger's levels again (8 million
 * instantiations a checker), and checked it no sooner (TYPECOST, 2026-11-27: 16 s of check at 4 checkers, 17 s at 64).
 * Four, TypeScript's default, would build each such type four times. The checker runs on no thread of its own beside
 * the pool (KILLFIX's census of one typecheck of the testing package at RAYON_NUM_THREADS=1, 2026-11-25: at its
 * default of four, 2.42 CPU-s on four `checker` threads and 0.66 on the rest, 1.14 cores; at one, none and 2.70 on the
 * rest, 0.94 cores), so the typecheck holds its share.
 */
const ONE_CHECKER = ["--checkers", "1"] as const

/**
 * The gate's tools, each as its wrapper runs it: toolchain-oxlint's oxlint (`--threads`), toolchain-oxfmt's oxfmt
 * (`--threads`), toolchain-fallow's fallow (`--threads`, its parser's), and toolchain-typecheck's tsrs, Effect-patched
 * by @effect/tsgo (`effect-tsgo tsrs`), whose Rayon pool RAYON_NUM_THREADS sizes and which checks its program with one
 * type checker (ONE_CHECKER), then its load of the package's edited test modules (testing's `toolchain-test
 * load-edited`, whose processes the share's allowance sizes); oxlint is started naming its type-aware linter
 * (typeAwareLinter).
 */
export const TOOLS = {
	oxlint: {
		program: "oxlint",
		leading: [],
		environment: typeAwareLinter,
		threadArguments: (threads) => [`--threads=${threads}`]
	},
	oxfmt: {
		program: "oxfmt",
		leading: [],
		environment: NO_VARIABLES,
		threadArguments: (threads) => [`--threads=${threads}`]
	},
	fallow: {
		program: "fallow",
		leading: [],
		environment: NO_VARIABLES,
		threadArguments: (threads) => ["--threads", `${threads}`]
	},
	loadEdited: {
		program: "toolchain-test",
		leading: ["load-edited"],
		environment: NO_VARIABLES,
		threadArguments: () => []
	},
	tsrs: {
		program: "effect-tsgo",
		leading: ["tsrs", ...ONE_CHECKER],
		environment: NO_VARIABLES,
		threadArguments: () => []
	}
} as const satisfies Readonly<Record<string, Tool>>

/** How a tool's output goes: to this process's own, or kept for its caller to print. */
type Output = "inherit" | "pipe"

/**
 * The command that runs `tool`, its program at `command` (rootCommand), with `args` in `cwd` (this process's own
 * working directory when none), handed `threads`, by its flag and as RAYON_NUM_THREADS, and its `variables` (its
 * environment's, read), its output `output`.
 */
const toolCommand = (
	command: InstalledCommand,
	tool: Tool,
	args: ReadonlyArray<string>,
	cwd: Option.Option<string>,
	threads: Width,
	variables: Readonly<Record<string, string>>,
	output: Output
) =>
	ChildProcess.make(command, [...tool.leading, ...tool.threadArguments(threads), ...args], {
		...Option.match(cwd, {
			onNone: () => ({}),
			onSome: (directory) => ({ cwd: directory })
		}),
		env: { ...variables, RAYON_NUM_THREADS: `${threads}` },
		extendEnv: true,
		stdin: output === "inherit" ? "inherit" : "ignore",
		stdout: output,
		stderr: output
	})

/**
 * `tool` run with `args` in `cwd` (this process's own working directory when none), started with its variables, and
 * handed the threads of this task, its share of its run's CPU allowance (testing's processors: the allowance over the
 * tasks its turbo run executes at once), its output this process's, its exit status the answer.
 */
export const toolRun = (tool: Tool, args: ReadonlyArray<string>, cwd: Option.Option<string>) =>
	Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const command = yield* rootCommand(tool.program)
		const variables = yield* tool.environment
		return yield* spawner
			.exitCode(toolCommand(command, tool, args, cwd, processors, variables, "inherit"))
			.pipe(Effect.mapError(failureFrom(`${tool.program} could not be run`)))
	})

/** What a tool run apart answered: its exit status and what it wrote to its standard output and error. */
type ToolOutput = Readonly<{ status: number; stdout: string; stderr: string }>

/**
 * `tool` run with `args` in this process's working directory beside others of one task, started with its variables,
 * handed `threads`, its part of the task's share, its output kept for its caller to print whole, so the outputs of runs
 * side by side never interleave.
 */
export const toolOutput = (tool: Tool, args: ReadonlyArray<string>, threads: Width) =>
	Effect.gen(function* () {
		const command = yield* rootCommand(tool.program)
		const variables = yield* tool.environment
		return yield* Effect.scoped(
			Effect.gen(function* () {
				const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
				const handle = yield* spawner.spawn(
					toolCommand(command, tool, args, Option.none(), threads, variables, "pipe")
				)
				const [stdout, stderr, status] = yield* Effect.all(
					[
						handle.stdout.pipe(Stream.decodeText, Stream.mkString),
						handle.stderr.pipe(Stream.decodeText, Stream.mkString),
						handle.exitCode
					],
					{ concurrency: "unbounded" }
				)
				return { status: Number(status), stdout, stderr } satisfies ToolOutput
			})
		).pipe(Effect.mapError(failureFrom(`${tool.program} could not be run`)))
	})
