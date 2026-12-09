import { Array as Arr, Effect, Option, Schema, String as Str } from "effect"
import { DevtoolFailure } from "#shared/devtool.ts"
import { TURBO_CONFIG } from "#workspace/root-tasks.ts"
import type { PassThroughRule, WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The variables a turbo task must get as they are, where turbo's strict environment hands a task only what turbo.json's
 * globalPassThroughEnv names: the gate refuses a turbo.json that drops one, a finding for each (PASSED). A repository
 * with no turbo.json runs no turbo task and is left alone.
 *
 * - NODE_COMPILE_CACHE (turbo-compile-cache): toolchain-turbo sets it to the toolchain's compile cache, on disk
 *   (turbo.ts), so a tool a task runs that enables Node's compile cache naming no directory (vite's, rolldown's, jiti's
 *   and alchemy's commands) keeps it there, where Node keeps a file a module under os.tmpdir(), a tmpfs of bounded inodes
 *   on a machine like cassowary (main, 2026-11-20: /tmp at 1,048,460 of its 1,048,576 inodes, 435,000 of them
 *   node-compile-cache entries from an edullm clone's tasks, every lane's shell failing with ENOSPC).
 * - pnpm_config_verify_deps_before_run (turbo-pnpm-verified): the pnpm run that starts turbo verifies its own
 *   workspace's install, as that workspace's settings say, and hands its scripts this variable at false, so a pnpm run
 *   inside one is its step and verifies nothing again. Dropped, each task's `pnpm run` verifies the workspace of the
 *   pnpm-workspace.yaml nearest its package: a vendored toolchain package's is the toolchain's own (verifyDepsBeforeRun:
 *   error), a workspace its consumer never installs, so every task of it failed with ERR_PNPM_VERIFY_DEPS_BEFORE_RUN on
 *   a fresh tree of the consumer's (grizzle's census 8, 2026-11-30, passing before only on turbo's cache hits), and in
 *   the toolchain's own tree each task verified the install its run had verified.
 */

/** turbo.json's key for the variables every task gets as they are, outside its hash. */
export const PASS_THROUGH = "globalPassThroughEnv"

/** The compile cache's directory toolchain-turbo hands every task. */
export const COMPILE_CACHE = "NODE_COMPILE_CACHE"

/** What a pnpm run hands its scripts to say it verified its workspace's install. */
export const PNPM_VERIFIED = "pnpm_config_verify_deps_before_run"

/** A variable turbo.json must pass through, the rule that holds it there and what its finding says. */
type Passed = Readonly<{ variable: string; rule: PassThroughRule; message: string }>

/** Every variable turbo.json must pass through, in the order the gate reports them. */
const PASSED: ReadonlyArray<Passed> = [
	{
		variable: COMPILE_CACHE,
		rule: "turbo-compile-cache",
		message: `turbo.json passes no ${COMPILE_CACHE} to its tasks, so a tool a task runs that enables Node's compile cache naming no directory keeps it under os.tmpdir(), a tmpfs of bounded inodes, where toolchain-turbo hands every task the toolchain's compile cache on disk.`
	},
	{
		variable: PNPM_VERIFIED,
		rule: "turbo-pnpm-verified",
		message: `turbo.json passes no ${PNPM_VERIFIED} to its tasks, so each task's pnpm run verifies the install of the workspace nearest its package again, a vendored package's the workspace its consumer never installs, where the pnpm run that started turbo verified its own.`
	}
]

/** What the gate reads of turbo.json: the variables it passes through to every task. */
const Turbo = Schema.fromJsonString(
	Schema.Struct({ globalPassThroughEnv: Schema.String.pipe(Schema.Array, Schema.optionalKey) })
)

/** The 1-based line of turbo.json that holds the pass-through key, else the first. */
const passThroughLine = (text: string): number =>
	Option.match(Arr.findFirstIndex(Str.split("\n")(text), Str.includes(`"${PASS_THROUGH}":`)), {
		onNone: () => 1,
		onSome: (at) => at + 1
	})

/**
 * The findings of a turbo.json, one for each variable of PASSED its globalPassThroughEnv does not name, at that key (or
 * the file's first line, where it has none); none for a repository with no turbo.json. A text that is not the JSON the
 * gate reads fails the gate.
 */
export const passThroughFindings = (
	input: Readonly<{ root: string; turbo: Option.Option<string> }>
): Effect.Effect<ReadonlyArray<WorkspaceFinding<PassThroughRule>>, DevtoolFailure> =>
	Option.match(input.turbo, {
		onNone: () => Effect.succeed([]),
		onSome: (text) =>
			Schema.decodeEffect(Turbo)(text).pipe(
				Effect.mapBoth({
					onSuccess: (config): ReadonlyArray<WorkspaceFinding<PassThroughRule>> =>
						Arr.flatMap(PASSED, (passed) =>
							Arr.contains(config.globalPassThroughEnv ?? [], passed.variable)
								? []
								: [
										{
											file: `${input.root}/${TURBO_CONFIG}`,
											line: passThroughLine(text),
											column: 1,
											rule: passed.rule,
											message: passed.message,
											suggestion: `Add "${passed.variable}" to ${TURBO_CONFIG}'s ${PASS_THROUGH}.`
										}
									]
						),
					onFailure: (cause) =>
						DevtoolFailure.make({
							detail: `${TURBO_CONFIG} is not a turbo configuration the gate reads`,
							cause
						})
				})
			)
	})
