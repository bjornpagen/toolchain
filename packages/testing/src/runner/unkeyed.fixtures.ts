import { Array as Arr, Console, Effect, Layer } from "effect"
import { TestConsole } from "effect/testing"
import { element, finite } from "#gen.ts"
import { defineRunner, noMutation, type RunnerConfig } from "#runner/config.ts"

/**
 * What the unkeyed-verdicts property (unkeyed.test.ts) draws and runs: where a package a kill command weighs lies, a
 * place no verdict key is (a scratch directory outside any git repository), and a runner config no run of which is
 * judged.
 */

/** Every place of a package with no verdict key, each drawn once. */
export const unkeyedPlaces = finite((source) =>
	source.draw(element(["outside any git repository"] as const))
)

/** A runner config of no module and no service, as a package's test.config.ts states its own; no run of it is judged. */
export const bareRunner: RunnerConfig = defineRunner({
	budget: { run: 0, modules: 0 },
	include: [],
	smallStack: [],
	conditions: [],
	environment: [],
	layer: Layer.empty,
	mutation: noMutation
})

/** What `effect` gives back, and the lines it logs, held (effect's TestConsole). */
export const shownBy = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const shown = yield* TestConsole.make
		const value = yield* Effect.provideService(effect, Console.Console, shown)
		const lines = yield* shown.logLines
		return { value, lines: Arr.map(lines, String) }
	})
