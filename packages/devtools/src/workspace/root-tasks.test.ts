/**
 * The workspace gate's root-tasks rule (src/workspace/root-tasks.ts), searched over repositories drawn from a grammar
 * of its contract: for each of a handful of task names, one a prefix of another, turbo.json defines the generic task,
 * the root task (`//#<name>`) and a package's own task (`@scope/a#<name>`) of that name or not, and the root's script
 * of that name runs nothing, a command of its own (one whose words only look like turbo among them) or turbo (as a
 * word, a path's last segment, or one command of several), with the tasks written before or after the root's and the
 * package's, or the repository has no turbo.json. The rule must report exactly the root scripts of their own whose
 * generic task is defined and whose root task is not, each at its generic task's key in turbo.json, and nothing else:
 * nothing at all where there is no turbo.json.
 *
 * Oracle: the specification, the rule's JSDoc read over the names its module exports (ROOT_TASK, TURBO,
 * TURBO_CONFIG). Features: an unregistered root script, a registered one, a root script that runs turbo, a root
 * script with no generic task, a generic task with no root script, a package's own task, a repository with no
 * turbo.json.
 *
 * And turbo's one configuration (turbo-config, root-tasks.ts turboConfigFindings): exhausted over the root's turbo
 * files, none, turbo.json, turbo.jsonc or both, beside a package's own turbo.jsonc, the gate must refuse exactly a root
 * turbo.jsonc, at its first line, which turbo reads where no turbo.json is and which the root-tasks and pass-through
 * rules never read (neon-r2 gate-model#7). Oracle: the specification, the rule's JSDoc over the names its module
 * exports.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Array as Arr, Effect } from "effect"
import {
	expectedOf,
	featuresOf,
	outcomeOf,
	repositories,
	turboFiles
} from "#workspace/root-tasks.fixtures.ts"
import { TURBO_JSONC, turboConfigFindings } from "#workspace/root-tasks.ts"

/** Give each repository exactly the findings its tasks and scripts draw, each where its generic task is written. */
export const rootTaskFindingsOf = property.explore(repositories, {
	needs: {},
	situations: [
		"an unregistered root script",
		"a registered root script",
		"a root script that runs turbo",
		"a root script with no generic task",
		"a generic task with no root script",
		"a package's own task",
		"a repository with no turbo.json"
	],
	check: (_resources, c) => (repository) =>
		Effect.gen(function* () {
			c.noteAll(featuresOf(repository))
			const outcome = yield* outcomeOf(repository)
			assert.deepEqual(outcome, expectedOf(repository))
		}),
	oracle: {
		kind: "specification",
		name: "the rule's stated contract over the names its module exports"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/root-tasks.ts",
			original:
				"\t\t\t\tEffect.succeed(Option.none<Readonly<{ text: string; tasks: ReadonlyArray<string> }>>()),",
			replacement:
				'\t\t\t\tEffect.succeed(Option.some({ text: "", tasks: Record.keys(manifest.scripts ?? {}) })),',
			why: "A repository with no turbo.json is read as one whose every root script is a generic task turbo registers, so each script of its own is reported; the property's repositories with no turbo.json fail."
		},
		{
			file: "packages/devtools/src/workspace/root-tasks.ts",
			original: "\t\t\t\t\t!runsTurbo(command)",
			replacement: "\t\t\t\t\ttrue",
			why: "A root script that runs turbo itself is reported as one turbo passes over; the property's root scripts that run turbo fail."
		},
		{
			file: "packages/devtools/src/workspace/root-tasks.ts",
			original: "Arr.some([TURBO, TOOLCHAIN_TURBO], (turbo) =>",
			replacement: "Arr.some([TURBO], (turbo) =>",
			why: "A root script that runs turbo through toolchain-turbo, as every repository's check does to size its tools, is reported as one turbo passes over; the property's root scripts that run toolchain-turbo fail."
		}
	]
})

export const turboReadsOneConfiguration = property.exhaust(turboFiles, {
	box: "a repository whose root holds no turbo configuration, turbo.json, turbo.jsonc or both, and a package's own turbo.jsonc",
	needs: {},
	situations: [],
	check: () => (root) =>
		Effect.sync(() => {
			assert.deepEqual(
				Arr.map(
					turboConfigFindings("/repo", [...root, `packages/a/${TURBO_JSONC}`, "package.json"]),
					({ file, line, rule }) => ({ file, line, rule })
				),
				Arr.contains(root, TURBO_JSONC)
					? [{ file: `/repo/${TURBO_JSONC}`, line: 1, rule: "turbo-config" }]
					: []
			)
		}),
	oracle: {
		kind: "specification",
		name: "the rule's stated contract over the names its module exports: a root turbo.jsonc is refused, nothing else"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/root-tasks.ts",
			original: "\tArr.contains(files, TURBO_JSONC)\n",
			replacement: "\tfalse\n",
			why: "A root turbo.jsonc passes the gate, as it did: turbo runs its tasks from it while root-tasks and pass-through read the repository as one of no turbo, so a dropped NODE_COMPILE_CACHE and an unregistered root task go unreported; the property fails for both roots that hold one."
		}
	]
})
