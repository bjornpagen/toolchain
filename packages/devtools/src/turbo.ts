#!/usr/bin/env -S node

import { compileCacheOf } from "@bjornpagen/testing/compile-cache"
import { processors, runAllowanceVariable } from "@bjornpagen/testing/workers"
import { Array as Arr, Effect, Option, Record, Schema, Stdio, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { DevtoolFailure, failureFrom } from "#shared/devtool.ts"
import { Repository } from "#shared/repository.ts"
import { runDevtool } from "#shared/run.ts"
import { SUBMODULE_KEY, submoduleKeyUnder } from "#shared/submodule-key.ts"
import { rootCommand, runWidth, type TurboRun } from "#shared/threads.ts"
import { PNPM_WORKSPACE } from "#workspace/pass-through.ts"

/**
 * toolchain-turbo: `turbo run` with the arguments it is given, at the width it executes at (shared/threads.ts
 * runWidth: the fewer of its tasks at once and the tasks its dry run plans), which it sets as TURBO_CONCURRENCY, and
 * its own CPU allowance, which it sets as TURBO_TOOLCHAIN_CPU_ALLOWANCE (testing's runAllowanceVariable): turbo runs at
 * the width and passes both to every task, which takes the allowance over the width as its share (testing's processors),
 * every tool's threads and every test pool's workers. Its own allowance is its share as a process of no turbo run
 * (testing's processors): the CPUs the kernel states of it, or the share of them the TURBO_CONCURRENCY it is started
 * under names, `N%` of them, its tasks at once then turbo's configured concurrency on that share (testing's
 * startedTasksAtOnce), so a unit that starts it at 25% on 64 CPUs, in a repository configured at 100%, runs sixteen tasks
 * at once on one CPU each; a count leaves it them all and names its tasks at once, so one started at 4 hands each of its
 * four tasks a quarter of the machine.
 * So a check of six tasks at a concurrency of every processor hands each tool a sixth of the machine, where the
 * concurrency alone would have handed it one thread, and a run of more tasks than processors hands each one. It sets
 * NODE_COMPILE_CACHE to the repository root's compile cache (testing's runner/compile-cache.ts: its own directory in
 * toolchain-test's store, which no other checkout writes), which turbo passes to every task (turbo.json's
 * globalPassThroughEnv, which the workspace gate holds a repository to: workspace/pass-through.ts): a tool a task runs
 * that enables Node's compile cache naming no directory (vite's, rolldown's, jiti's and alchemy's commands) keeps it
 * there, where Node would keep it under os.tmpdir(), a tmpfs of bounded inodes on a machine like cassowary (main,
 * 2026-11-20: /tmp at 1,048,460 of its 1,048,576 inodes, 435,000 of them node-compile-cache entries, every lane's shell
 * failing with ENOSPC); the root is the repository's (shared/repository.ts), from whichever of its directories the run
 * starts in, so a run from a package's directory and one from the root keep one cache, where a run keyed the cache to
 * its working directory, one per directory it started in. It sets TOOLCHAIN_SUBMODULES to the root's submodules' key
 * (shared/submodule-key.ts: every submodule the index records, at any depth, by its checkout's commit and its files'
 * changes from it), which turbo hashes into every task (turbo.json's globalEnv, which the workspace gate holds a
 * repository with a submodule to: workspace/turbo-key.ts), so a task whose tool or configuration lives in a submodule
 * runs again when the submodule's checkout or files change, where turbo, hashing a task by its package's files alone,
 * replayed the pass another commit of the toolchain had given. It sets pnpm_config_workspace_dir to the root
 * (turbo.json's globalPassThroughEnv, which the workspace gate holds a repository to: workspace/pass-through.ts), so
 * each task's `pnpm run` reads the workspace turbo runs, the root's settings and install, where pnpm takes the nearest
 * pnpm-workspace.yaml above the task's package: a vendored toolchain package's is the toolchain's own
 * (verifyDepsBeforeRun: error), whose install no consumer makes, so every task of it failed with
 * ERR_PNPM_VERIFY_DEPS_BEFORE_RUN in a run no pnpm run started (scripts/land-push.sh, a forced typecheck; grizzle
 * 2026-12-11), passing only on turbo's cache hits. A repository's scripts run their turbo through it. Its arguments are
 * parsed once, before anything runs (turboRunOf): the width and the directory are the wrapper's, so a
 * `--concurrency` (which turbo would run at, over the TURBO_CONCURRENCY its every task divides the machine by) or a
 * `--cwd` (another directory than the one whose repository keys the cache) or a `--root-turbo-json` (a configuration
 * other than the root's turbo.json, which the workspace gate checks) among turbo's own arguments is refused; a
 * run's width is the count its environment's TURBO_CONCURRENCY names, else turbo's configured concurrency. It answers turbo's exit
 * status.
 */

/** turbo's own arguments, before any `--`: `run`, and at least one task or flag. */
const OwnArguments = Schema.TupleWithRest(Schema.Tuple([Schema.Literal("run"), Schema.String]), [
	Schema.String
])

/**
 * The flags of turbo run's that state what the wrapper decides, each spelled `--flag value` or `--flag=value`, with
 * what it decides: the width (runWidth's, handed to turbo and to every task as TURBO_CONCURRENCY) and the directory
 * (the working directory, whose repository's root keys the compile cache).
 */
const OWNED_FLAGS = {
	"--concurrency":
		"its width: the count its environment's TURBO_CONCURRENCY names, else turbo's configured concurrency on the share of the CPUs a TURBO_CONCURRENCY of N% names, which it hands turbo and every task alike. Set TURBO_CONCURRENCY instead",
	"--root-turbo-json":
		"its configuration: the turbo.json at the repository's root, the one file the workspace gate holds to passing every variable a task needs and registering every root task (workspace/root-tasks.ts, workspace/pass-through.ts). Write the configuration there instead",
	"--cwd":
		"its directory: the one it starts in, whose repository's root keys the compile cache. Start it in that directory instead"
} as const satisfies Readonly<Record<string, string>>

/** The run toolchain-turbo is given (TurboRun), or the failure that it is no run the wrapper runs. */
const turboRunOf = (given: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const [own, passed] = Option.match(
			Arr.findFirstIndex(given, (arg) => arg === "--"),
			{ onNone: () => [given, []] as const, onSome: (at) => Arr.splitAt(given, at) }
		)
		const run = yield* Schema.decodeUnknownEffect(OwnArguments)(own).pipe(
			Effect.mapError(
				failureFrom(
					"usage: toolchain-turbo run <turbo run's tasks and flags> [-- <the tasks' arguments>]"
				)
			)
		)
		const owned = Arr.findFirst(run, (arg) =>
			Arr.findFirst(
				Record.toEntries(OWNED_FLAGS),
				([flag]) => arg === flag || Str.startsWith(`${flag}=`)(arg)
			)
		)
		if (Option.isSome(owned)) {
			const [flag, decided] = owned.value
			return yield* DevtoolFailure.make({
				detail: `toolchain-turbo is given ${flag}, which it decides itself, ${decided}.`
			})
		}
		return { own: run, passed } satisfies TurboRun
	})

const main = Effect.gen(function* () {
	const stdio = yield* Stdio.Stdio
	const given = yield* stdio.args
	const run = yield* turboRunOf(given)
	const width = yield* runWidth(run)
	const { root } = yield* Repository
	const compiled = yield* compileCacheOf(root).pipe(
		Effect.mapError(failureFrom("the compile cache's directory could not be read"))
	)
	const key = yield* submoduleKeyUnder(root)
	const turbo = yield* rootCommand("turbo")
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	return yield* spawner
		.exitCode(
			ChildProcess.make(turbo, [...run.own, ...run.passed], {
				env: {
					TURBO_CONCURRENCY: `${width}`,
					[runAllowanceVariable]: `${processors}`,
					NODE_COMPILE_CACHE: compiled,
					[SUBMODULE_KEY]: key,
					[PNPM_WORKSPACE]: root
				},
				extendEnv: true,
				stdin: "inherit",
				stdout: "inherit",
				stderr: "inherit"
			})
		)
		.pipe(Effect.mapError(failureFrom("turbo could not be run")))
})

runDevtool(main)
