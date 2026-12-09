/**
 * toolchain-turbo parses its arguments once, before anything runs (turbo.ts turboRunOf): turbo's own, those before any
 * `--`, are `run` and at least one task or flag, none of them a flag that states what the wrapper decides, turbo run's
 * `--concurrency` (its width, which it hands turbo and every task alike as TURBO_CONCURRENCY) or `--cwd` (its
 * directory, whose repository's root keys the compile cache) or `--root-turbo-json` (its configuration, the root's
 * turbo.json the workspace gate checks, where turbo would run one the gate never read; neon-r2 gate-model#7), in either
 * spelling; what follows `--` is the tasks', the
 * wrapper's flags among it passed on untouched. A run it refuses exits 2 and starts no turbo; one it takes runs turbo
 * with every argument it was given, in order, and plans its width by a dry run of turbo's own arguments alone. Where it
 * handed turbo every argument unread, a `--concurrency=1` ran turbo one task at a time while each task divided the
 * machine by the wider TURBO_CONCURRENCY the wrapper had set (metis's gate-tests.sh), and a bare `run` reached turbo.
 * Each case runs toolchain-turbo from the checkout in a repository of one package, turbo a stub on the PATH that
 * answers its configuration and dry run as a run of one task and writes down each run's arguments. Oracle: the
 * specification, turbo.ts's usage (`toolchain-turbo run <turbo run's tasks and flags> [-- <the tasks' arguments>]`)
 * and its refusal of the flags it decides.
 */
import { assert } from "@bjornpagen/testing/assert"
import { Checkout } from "@bjornpagen/testing/checkout"
import { property } from "@bjornpagen/testing/property"
import { Scratch } from "@bjornpagen/testing/resources"
import { Effect, Option } from "effect"
import { argumentsOf, givens, ownOf, turboGiven } from "#turbo.fixtures.ts"

export const turboArgumentsParsed = property.exhaust(givens, {
	box: "toolchain-turbo given `run` alone or with a task and a flag of turbo's own, `--concurrency`, `--root-turbo-json` or `--cwd` after them in either spelling or none, and the tasks passed every owned flag after `--` or nothing",
	needs: { dir: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ dir, checkout }) =>
		(given) =>
			Effect.gen(function* () {
				const directory = yield* dir
				const packageRoot = yield* checkout
				const run = yield* turboGiven(packageRoot, directory, given)
				const refused = given.beside === "nothing" || Option.isSome(given.owned)
				assert.deepEqual(
					run,
					refused
						? { status: 2, started: false, planned: Option.none(), ran: Option.none() }
						: {
								status: 0,
								started: true,
								planned: Option.some([...ownOf(given), "--dry=json"]),
								ran: Option.some(argumentsOf(given))
							}
				)
			}),
	oracle: {
		kind: "specification",
		name: "toolchain-turbo runs turbo with every argument it is given when turbo's own name `run` and a task or flag, and none of `--concurrency`, `--root-turbo-json` and `--cwd`, which it decides itself; it refuses any other run, exit 2, before turbo starts"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/turbo.ts",
			original: "\t\tif (Option.isSome(owned)) {\n",
			replacement: "\t\tif (Option.isSome(owned) && Option.isNone(owned)) {\n",
			why: "toolchain-turbo hands turbo every flag it is given, as it did, so a `--concurrency=1` runs turbo one task at a time while each task divides the machine by the wider TURBO_CONCURRENCY the wrapper set, and a `--cwd` runs it in a directory other than the one whose root keys the compile cache; the property fails for every owned flag."
		},
		{
			file: "packages/devtools/src/turbo.ts",
			original: `arg === flag || Str.startsWith(\`\${flag}=\`)(arg)`,
			replacement: "arg === flag",
			why: "An owned flag spelled `--flag=value`, as metis's scripts spell `--concurrency=1`, passes unread; the property fails for that spelling."
		},
		{
			file: "packages/devtools/src/turbo.ts",
			original: `arg === flag || Str.startsWith(\`\${flag}=\`)(arg)`,
			replacement: `Str.startsWith(\`\${flag}=\`)(arg)`,
			why: "An owned flag spelled `--flag value` passes unread; the property fails for that spelling."
		},
		{
			file: "packages/devtools/src/turbo.ts",
			original:
				'\t"--cwd":\n\t\t"its directory: the one it starts in, whose repository\'s root keys the compile cache. Start it in that directory instead"\n',
			replacement: "",
			why: "A `--cwd` passes unread, so turbo runs its tasks in another directory than the one whose repository's root keys the compile cache; the property fails for `--cwd`."
		},
		{
			file: "packages/devtools/src/turbo.ts",
			original:
				'\t"--root-turbo-json":\n\t\t"its configuration: the turbo.json at the repository\'s root, the one file the workspace gate holds to passing every variable a task needs and registering every root task (workspace/root-tasks.ts, workspace/pass-through.ts). Write the configuration there instead",\n',
			replacement: "",
			why: "A `--root-turbo-json` passes unread, so turbo runs a configuration the workspace gate never checked, one that may pass no NODE_COMPILE_CACHE and register no root task; the property fails for `--root-turbo-json`."
		},
		{
			file: "packages/devtools/src/turbo.ts",
			original: 'Schema.Tuple([Schema.Literal("run"), Schema.String])',
			replacement: 'Schema.Tuple([Schema.Literal("run")])',
			why: "A bare `run`, with nothing beside it or only the tasks' arguments, reaches turbo, as it did; the property fails for every run with nothing beside `run`."
		},
		{
			file: "packages/devtools/src/turbo.ts",
			original: "onSome: (at) => Arr.splitAt(given, at)",
			replacement: "onSome: () => [given, []] as const",
			why: "The tasks' arguments are read as turbo's own: an owned flag passed to the tasks after `--` is refused, and turbo's dry run is handed the tasks' arguments; the property fails for every run that passes its tasks arguments."
		}
	]
})
