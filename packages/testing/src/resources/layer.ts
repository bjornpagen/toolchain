import type { NodeServices } from "@effect/platform-node/NodeServices"
import { Context, Effect, Layer, Option, Scope } from "effect"
import type { RunnerServices } from "#property.ts"
import type { RunnerConfig, RunnerServicesFailed } from "#runner/config.ts"
import { moduleClosureAt } from "#runner/module-closure.ts"
import { runValuesOf } from "#runner/runs.ts"
import { providedOf, RunValues, type WorkerIndex } from "#runner/services.ts"

/**
 * Where a program outside any property opens resources from: the runner config of the package it stands for (its
 * `test.config.ts` default export, whose layer provides the repository's services, a PgCluster), the package's
 * directory (the root the module closures resolve from and a template's claim names as its runner, as a run's
 * workers' is), and the worker it stands as among how many (WorkerIndex: which member of the cluster it reaches).
 */
export type ResourcesSpec = Readonly<{
	config: RunnerConfig
	root: string
	worker: Context.Service.Shape<typeof WorkerIndex>
}>

/**
 * Every service a need reads (property.ts RunnerServices), built as a run's worker builds them (runner/worker.ts),
 * for a program outside any property: a campaign or a script. The platform it is given; the worker it stands as and
 * the module closures of the package at `root` (runner/services.ts providedOf); the repository's services from the
 * config's layer, built in the layer's scope (a cluster's owner sessions, held while it lasts, and the family held,
 * pg/hold.ts familyHeld, while the process lives); and no run need's value (RunValues): a need over a run need
 * (property.ts Need.overRun) fails, naming it. So `Template.database(...)`'s `open` and its clones, and
 * `Database.fresh(...)`'s, run in a plain `Effect.scoped` program as in a property's case, under the same names, claims
 * and collection: a template the program opens is held in use and claimed by its checkout while the layer lasts, and
 * every clone it made is its owner's, so once its process has ended, however it ended, the next collection drops them
 * (collect.ts). What a build reads is recorded only where the runner's guard watches the process (runner/observe.ts),
 * so a program's template stands on its identity alone: a file its build reads belongs in its content. The runner's
 * own collection opens its cluster through it (runner/run.ts collected).
 */
const layer = (
	spec: ResourcesSpec
): Layer.Layer<RunnerServices[keyof RunnerServices], RunnerServicesFailed, NodeServices> =>
	Layer.effectContext(
		Effect.gen(function* () {
			const scope = yield* Effect.scope
			const platform = yield* Effect.context<NodeServices>()
			const closures = yield* moduleClosureAt(spec.root, Option.none())
			const runner = Context.merge(providedOf(spec.worker, closures), platform)
			const built = yield* Effect.provideContext(
				spec.config.services,
				Context.add(runner, Scope.Scope, scope)
			)
			return runner.pipe(Context.merge(built), Context.add(RunValues, runValuesOf([])))
		})
	)

/** Resources outside any property: `Resources.layer({ config, root, worker })`. */
export const Resources = { layer } as const
