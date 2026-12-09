/**
 * The workspace gate's turbo-submodule-key rule (src/workspace/turbo-key.ts turboKeyFindings), exhausted over the
 * repositories its contract tells apart (turbo-key.fixtures.ts): no turbo.json, one with no globalEnv, and one whose
 * globalEnv lists any subset of NODE_ENV and TOOLCHAIN_SUBMODULES, each in a repository whose index records a submodule
 * or none. It must report exactly a turbo.json whose globalEnv lists no TOOLCHAIN_SUBMODULES in a repository with a
 * submodule, at its globalEnv key where it has one and its first line where it has none, and nothing else.
 *
 * Oracle: the specification, the rule's JSDoc. Features: no turbo.json, one with no globalEnv, a globalEnv listing the
 * key, a globalEnv listing others alone, a submodule, and none.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Array as Arr, Effect } from "effect"
import {
	expectedOf,
	keyedFeaturesOf,
	keyedRepositories,
	submodulesOf,
	textOf
} from "#workspace/turbo-key.fixtures.ts"
import { turboKeyFindings } from "#workspace/turbo-key.ts"

/** Refuse a turbo.json that hashes no submodules' key into its tasks, in a repository that vendors a submodule. */
export const everySubmoduleIsHashed = property.exhaust(keyedRepositories, {
	box: "no turbo.json, and turbo.json with no globalEnv or a globalEnv of each subset of NODE_ENV and TOOLCHAIN_SUBMODULES, in a repository with a submodule or none",
	needs: {},
	situations: [
		"no turbo.json",
		"a turbo.json with no globalEnv",
		"a globalEnv listing the key",
		"a globalEnv listing others alone",
		"a submodule",
		"no submodule"
	],
	check: (_resources, c) => (keyed) =>
		Effect.gen(function* () {
			c.noteAll(keyedFeaturesOf(keyed))
			const findings = yield* turboKeyFindings({
				root: "/repo",
				turbo: textOf(keyed),
				submodules: submodulesOf(keyed)
			})
			assert.deepEqual<ReadonlyArray<Readonly<{ file: string; line: number; rule: string }>>>(
				Arr.map(findings, ({ file, line, rule }) => ({ file, line, rule })),
				expectedOf(keyed)
			)
		}),
	oracle: { kind: "specification", name: "the turbo-submodule-key rule's stated contract" },
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/turbo-key.ts",
			original: "\t\t\t\t\t\tArr.contains(config.globalEnv ?? [], SUBMODULE_KEY)\n",
			replacement: "\t\t\t\t\t\ttrue\n",
			why: "A turbo.json that hashes no submodules' key passes the gate, so grizzle's package typecheck, whose tool and tsconfig base live in vendor/toolchain, replays across every bump the pass the toolchain before it gave (turbo 2.11.14's dry run, 2026-12-09); the repositories with a submodule and no key listed fail."
		},
		{
			file: "packages/devtools/src/workspace/turbo-key.ts",
			original: "\t\t\t\t\t\t!Arr.isReadonlyArrayNonEmpty(input.submodules) ||\n",
			replacement: "",
			why: "A repository that vendors nothing is refused for a key it has no use for, the toolchain's own turbo.json among them; the repositories with no submodule and no key listed fail."
		},
		{
			file: "packages/devtools/src/workspace/turbo-key.ts",
			original: "\t\tonSome: (at) => at + 1\n",
			replacement: "\t\tonSome: () => 1\n",
			why: "The finding names turbo.json's first line though it has a globalEnv key, so an editor's jump lands off the list to edit; the repositories with a globalEnv lacking the key fail."
		}
	]
})
