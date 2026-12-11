import { defineRunner, noMutation } from "@bjornpagen/testing/runner"
import { Layer } from "effect"

/**
 * The CPU a run of the dev tools' package may spend beyond its workers' starts and readyings and its run needs' opens
 * (runner/config.ts RunBudget run).
 * @limitKind measured
 * @owner the testing library's runner
 * @unit milliseconds of CPU, the run's parent's outside its run needs' opens and its cases', their children's and
 *   backends' among it (runner/usage.ts UsageReport run)
 * @scope each `toolchain-test run` of this package, every property run and none answered from the verdict cache
 * @evidence ~/.cache/metis/METIS-DBOPT/runs/budget/3b/475789729-2121283.json in lane METIS-DBOPT's tree, the run's own report
 * @observed 2026-11-27 14:43 to 14:45 UTC
 * @environment cassowary, Ubuntu 26.04 (Linux 7.0.0-1018-aws) on AWS Graviton3, 64 arm64 CPUs, 247 GiB, load 340 to
 *   480 from other sessions; Node 26.13.1; the toolchain at 24300eac with the change that states this budget
 * @workload every property of the dev tools' package, 29, at 4 workers (CPUQuota 800%), none answered from a verdict
 *   cache (a fresh XDG_CACHE_HOME), TEST_SEED unset
 * @result 166,514 ms: the parent's 14,058 and its cases' 152,456; 0 of 29 failed
 * @decision twice it, 333,028 ms
 * @revalidate a property added or one whose work grows, a change to the runner's own work in a run, or another machine
 */
const devtoolsRunBudget = 333_028

/**
 * The most modules one import of a property's module may load on a worker of a run of the dev tools' package
 * (runner/config.ts RunBudget modules).
 * @limitKind measured
 * @owner the testing library's runner
 * @unit modules, a test module's import on a worker: itself and every module it reaches but Node's builtins
 *   (runner/usage.ts PropertyUsage modules, runner/resolutions.ts modulesLoadedBy)
 * @scope each import of a test module on a worker of a `toolchain-test run` of this package
 * @evidence ~/.cache/toolchain/N-TC-RUNNER-tmp/modules-2026-12-09.jsonl in lane N-TC-RUNNER's tree: one line per package or
 *   consumer, what measure.mjs beside it printed, every test module its config includes imported in one Node process
 *   under runner/resolutions.ts's hooks and the modules each import loads (modulesLoadedBy) counted
 * @observed 2026-12-09 07:58 UTC
 * @environment metis-box, Ubuntu 26.04.1 (Linux 7.0.0-1021-aws) on AWS Graviton (Neoverse-V3), 64 arm64 CPUs, 494 GiB;
 *   Node 26.13.1; the toolchain at b023cb36 with the change that states this budget (a count, the same at any load)
 * @workload every test module of the dev tools' package, 36, each imported once, the testing library at this checkout
 * @result the most 605 (src/oxlint/tool-comments.test.ts), the least 309 (src/workspace/extensions.test.ts)
 * @decision twice the most, 1,210
 * @revalidate a test module's imports grown, or a change to what the testing library's or the dev tools' modules import
 */
const devtoolsImportBudget = 1_210

/**
 * The dev tools' runner config: the test modules toolchain-test runs, every property module of the package; no export
 * conditions; no services beyond the runner's own; and the library's operators alone for mutation.
 */
export default defineRunner({
	budget: { run: devtoolsRunBudget, modules: devtoolsImportBudget },
	include: [
		"src/land.test.ts",
		"src/threads.test.ts",
		"src/compile-cache.test.ts",
		"src/turbo.test.ts",
		"src/turbo-submodules.test.ts",
		"src/turbo-workspace.test.ts",
		"src/tool-oxlint.test.ts",
		"src/typecheck.test.ts",
		"src/preset.test.ts",
		"src/preset-types.test.ts",
		"src/patched-arkregex.test.ts",
		"src/case-draws.test.ts",
		"src/oxlint/environment.test.ts",
		"src/oxlint/tool-comments.test.ts",
		"src/workspace/tsconfigs.test.ts",
		"src/workspace/core-lint.test.ts",
		"src/oxlint/rules/bearer-owners.test.ts",
		"src/oxlint/rules/side-effect-free.test.ts",
		"src/oxlint/rules/no-case-list.test.ts",
		"src/oxlint/rules/no-variadic-callback.test.ts",
		"src/oxlint/rules/grizzle-star-imports.test.ts",
		"src/oxlint/rules/no-plant.test.ts",
		"src/oxlint/rules/single-permit-owners.test.ts",
		"src/shared/git.test.ts",
		"src/shared/repository.test.ts",
		"src/shared/submodule-key.test.ts",
		"src/workspace/banned-packages.test.ts",
		"src/workspace/catalog-agreement.test.ts",
		"src/workspace/dead-paths.test.ts",
		"src/workspace/exceptions.test.ts",
		"src/workspace/extensions.test.ts",
		"src/workspace/pass-through.test.ts",
		"src/workspace/root-files.test.ts",
		"src/workspace/root-tasks.test.ts",
		"src/workspace/submodules.test.ts",
		"src/workspace/test-system.test.ts",
		"src/workspace/tsgo-components.test.ts",
		"src/workspace/turbo-key.test.ts",
		"src/workspace/vendoring.test.ts"
	],
	smallStack: [],
	conditions: [],
	environment: [],
	layer: Layer.empty,
	mutation: noMutation
})
