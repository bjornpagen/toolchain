import { Array as Arr, Effect, FileSystem, String as Str } from "effect"
import { element, type FiniteSpace, finite } from "#gen.ts"
import { replayTokenOf } from "#replay.ts"
import { UNRUN_BUDGET } from "#runner/budgets.fixtures.ts"

/**
 * Each token a replay (`toolchain-test replay`, runner/run.ts replayToken) is given in the planted package: one naming
 * its property, one naming a property its module does not hold, and one whose label is no property identity, the
 * module's path alone.
 */
export const REPLAYED = [
	"names its property",
	"names a property its module does not hold",
	"is no property identity"
] as const

/** A token a replay is given (REPLAYED). */
export type Replayed = (typeof REPLAYED)[number]

/** Every token a replay is given, the one naming its property the simplest. */
export const replayedTokens: FiniteSpace<Replayed> = finite((source) =>
	source.draw(element(REPLAYED))
)

/** The label each token names in the planted package. */
const labelOf = (replayed: Replayed): string => {
	switch (replayed) {
		case "names its property":
			return "planted.test.ts#planted"
		case "names a property its module does not hold":
			return "planted.test.ts#gone"
		case "is no property identity":
			return "planted.test.ts"
	}
}

/** The token each names: its label's, over a tape of one value, drawn unsteered. */
export const tokenOf = (replayed: Replayed): Readonly<{ id: string; token: string }> => {
	const id = labelOf(replayed)
	return {
		id,
		token: replayTokenOf(id, { kind: "tape", drawn: { kind: "unsteered" }, values: [0] })
	}
}

/**
 * Writes into `directory` a package a replay can load and gives the directory: a runner config with no services,
 * which writes `loaded-<pid>` into the directory in every process that loads it (a pool's workers load it as they
 * start, runner/worker.ts), and one test module, `planted.test.ts`, which writes `imported-<pid>` as it is imported and
 * whose one property, `planted`, explores 0 to 1000 and passes. Each import is the file URL this module resolves, as
 * alone.fixtures.ts's planted packages' are; it is written where a case runs, never kept in the checkout.
 */
export const plantedReplayRoot = (directory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const effect = import.meta.resolve("effect")
		yield* fs.writeFileString(
			`${directory}/test.config.ts`,
			Arr.join(
				[
					'import { writeFileSync } from "node:fs"',
					`import { Layer } from "${effect}"`,
					`import { defineRunner, noMutation } from "${import.meta.resolve("#runner/config.ts")}"`,
					'writeFileSync(import.meta.dirname + "/loaded-" + String(process.pid), "")',
					"export default defineRunner({",
					`\tbudget: { run: ${String(UNRUN_BUDGET)}, import: ${String(UNRUN_BUDGET)} },`,
					'\tinclude: ["planted.test.ts"],',
					"\tsmallStack: [],",
					"\tconditions: [],",
					"\tenvironment: [],",
					"\tlayer: Layer.empty,",
					"\tmutation: noMutation",
					"})",
					""
				],
				"\n"
			)
		)
		yield* fs.writeFileString(
			`${directory}/planted.test.ts`,
			Arr.join(
				[
					'import { writeFileSync } from "node:fs"',
					`import { Effect } from "${effect}"`,
					`import { int } from "${import.meta.resolve("#gen.ts")}"`,
					`import { property } from "${import.meta.resolve("#property.ts")}"`,
					'writeFileSync(import.meta.dirname + "/imported-" + String(process.pid), "")',
					"export const planted = property.explore(int(0, 1000), {",
					"\tneeds: {},",
					"\tsituations: [],",
					"\tcheck: () => () => Effect.void,",
					'\toracle: { kind: "specification", name: "a property planted to pass" },',
					"\tkept: [],",
					"\tkills: []",
					"})",
					""
				],
				"\n"
			)
		)
		return directory
	})

/** Whether a process of `pid` is running: a signal 0 to it reaches one. */
const runningOf = (pid: number): Effect.Effect<boolean> =>
	Effect.try({
		try: () => process.kill(pid, 0),
		catch: () => "no process of the pid" as const
	}).pipe(Effect.isSuccess)

/**
 * What processes had made of the planted package at `directory` as a replay answered: how many processes but this one
 * loaded its config (the replay's pool's workers), how many of them still run, and whether this process imported its
 * test module.
 */
export const leftOf = (directory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const names = yield* fs.readDirectory(directory)
		const pidsOf = (prefix: string): ReadonlyArray<number> =>
			Arr.map(Arr.filter(names, Str.startsWith(prefix)), (name) =>
				Number(Str.slice(prefix.length)(name))
			)
		const workers = Arr.filter(pidsOf("loaded-"), (pid) => pid !== process.pid)
		const running = yield* Effect.filter(workers, runningOf)
		return {
			workers: workers.length,
			running: running.length,
			imported: Arr.contains(pidsOf("imported-"), process.pid)
		}
	})

/**
 * What a replay of each token leaves, by the specification: the pool it forked for the property its token names
 * closed, its one worker ended; nothing forked for a stale token, and no module loaded for a label that is no property
 * identity.
 */
export const expectedLeftOf = (
	replayed: Replayed
): Readonly<{
	verdict: "replayed" | "stale"
	workers: number
	running: number
	imported: boolean
}> => {
	switch (replayed) {
		case "names its property":
			return { verdict: "replayed", workers: 1, running: 0, imported: true }
		case "names a property its module does not hold":
			return { verdict: "stale", workers: 0, running: 0, imported: true }
		case "is no property identity":
			return { verdict: "stale", workers: 0, running: 0, imported: false }
	}
}
