/**
 * The workspace gate's pass-through rules (src/workspace/pass-through.ts: turbo-compile-cache, turbo-pnpm-workspace),
 * exhausted over the turbo.json shapes their contract tells apart (pass-through.fixtures.ts): none, one with no
 * globalPassThroughEnv, and one whose globalPassThroughEnv names any subset of the toolchain's own (TMPDIR, NODE_OPTIONS,
 * NODE_COMPILE_CACHE, pnpm_config_workspace_dir). They must report exactly each variable of PASSED a turbo.json
 * does not pass, at its globalPassThroughEnv key where it has one and its first line where it has none, and nothing
 * else. Oracle: the specification, the rules' JSDoc read over the names their module exports.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Array as Arr, Effect } from "effect"
import { expectedOf, textOf, turbos } from "#workspace/pass-through.fixtures.ts"
import { passThroughFindings } from "#workspace/pass-through.ts"

export const everyVariableATaskNeedsIsPassed = property.exhaust(turbos, {
	box: "no turbo.json, and turbo.json with no pass-through or a pass-through of each subset of the toolchain's own",
	needs: {},
	situations: [],
	check: () => (turbo) =>
		Effect.gen(function* () {
			const findings = yield* passThroughFindings({ root: "/repo", turbo: textOf(turbo) })
			assert.deepEqual<ReadonlyArray<Readonly<{ file: string; line: number; rule: string }>>>(
				Arr.map(findings, ({ file, line, rule }) => ({ file, line, rule })),
				expectedOf(turbo)
			)
		}),
	oracle: {
		kind: "specification",
		name: "the rules' stated contract over the names their module exports"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/pass-through.ts",
			original: "\t\t\t\t\t\t\tArr.contains(config.globalPassThroughEnv ?? [], passed.variable)\n",
			replacement: "\t\t\t\t\t\t\ttrue\n",
			why: "A turbo.json that drops a variable its tasks need passes the gate, NODE_COMPILE_CACHE among them, so a tool its tasks run keeps Node's compile cache under os.tmpdir(), the tmpfs whose inodes ran out on cassowary (main, 2026-11-20); the property fails for every turbo.json without one."
		},
		{
			file: "packages/devtools/src/workspace/pass-through.ts",
			original: "\t\tvariable: PNPM_WORKSPACE,\n",
			replacement: "\t\tvariable: COMPILE_CACHE,\n",
			why: "A turbo.json that drops pnpm_config_workspace_dir passes the gate, so a vendored toolchain package's tasks read the pnpm workspace nearest them, one its consumer never installs, and fail with ERR_PNPM_VERIFY_DEPS_BEFORE_RUN (grizzle's census 8, 2026-11-30); the property fails for every turbo.json without it."
		}
	]
})
