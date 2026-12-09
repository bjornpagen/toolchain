import { Array as Arr, ConfigProvider, Effect, FileSystem, Option, String as Str } from "effect"
import { CallCounter, type Coverage } from "#calls.ts"
import { element, type FiniteSpace, finite } from "#gen.ts"
import { replayTokenOf } from "#replay.ts"
import { UNRUN_BUDGET } from "#runner/budgets.fixtures.ts"
import { runPackage } from "#runner/run.ts"
import { givenSeed, Seed } from "#runner/seed.ts"
import { labelOf, type RunLabel } from "#runner/stack.ts"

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
type Replayed = (typeof REPLAYED)[number]

/** Every token a replay is given, the one naming its property the simplest. */
export const replayedTokens: FiniteSpace<Replayed> = finite((source) =>
	source.draw(element(REPLAYED))
)

/** The identity each token names in the planted package, a property's or none, its run on the default stack. */
const identityOf = (replayed: Replayed): string => {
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
export const tokenOf = (replayed: Replayed): Readonly<{ label: RunLabel; token: string }> => {
	const label = labelOf(identityOf(replayed), "default")
	return {
		label,
		token: replayTokenOf(label, { kind: "tape", drawn: { kind: "unsteered" }, values: [0] })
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
					`\tbudget: { run: ${String(UNRUN_BUDGET)}, modules: ${String(UNRUN_BUDGET)} },`,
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

/**
 * Each TEST_SEED a run is given (runner/seed.ts givenSeed): none; the least and the greatest 32-bit seeds, in decimal and
 * in hexadecimal, either case; the least decimal past 32 bits and the greatest decimal the grammar admits; and texts
 * outside the grammar: nine hexadecimal digits, a negative, a fraction.
 */
export const SEED_TEXTS = [
	"unset",
	"0",
	"4294967295",
	"0x0",
	"0xffffffff",
	"0xFFFFFFFF",
	"4294967296",
	"9999999999",
	"0x100000000",
	"-1",
	"1.5"
] as const

/** A TEST_SEED a run is given (SEED_TEXTS). */
export type SeedText = (typeof SEED_TEXTS)[number]

/** Every TEST_SEED a run is given, none the simplest. */
export const seedTexts: FiniteSpace<SeedText> = finite((source) => source.draw(element(SEED_TEXTS)))

/** What a run reads of a TEST_SEED: no seed, the seed it names, or that it is refused. */
export type SeedRead =
	| Readonly<{ kind: "unset" }>
	| Readonly<{ kind: "seed"; seed: number }>
	| Readonly<{ kind: "refused" }>

/** The environment each TEST_SEED is given in: none set, or the text. */
const SEED_ENVIRONMENTS: Readonly<Record<SeedText, Readonly<Record<string, string>>>> = {
	unset: {},
	"0": { TEST_SEED: "0" },
	"4294967295": { TEST_SEED: "4294967295" },
	"0x0": { TEST_SEED: "0x0" },
	"0xffffffff": { TEST_SEED: "0xffffffff" },
	"0xFFFFFFFF": { TEST_SEED: "0xFFFFFFFF" },
	"4294967296": { TEST_SEED: "4294967296" },
	"9999999999": { TEST_SEED: "9999999999" },
	"0x100000000": { TEST_SEED: "0x100000000" },
	"-1": { TEST_SEED: "-1" },
	"1.5": { TEST_SEED: "1.5" }
}

/** What givenSeed reads of `text`, TEST_SEED set to it alone: a text its schema refuses is `refused`. */
export const seedReadOf = (text: SeedText): Effect.Effect<SeedRead> =>
	givenSeed.pipe(
		Effect.map(
			Option.match({
				onNone: (): SeedRead => ({ kind: "unset" }),
				onSome: (seed): SeedRead => ({ kind: "seed", seed })
			})
		),
		Effect.catchTag("SchemaError", (): Effect.Effect<SeedRead> =>
			Effect.succeed({ kind: "refused" })
		),
		Effect.orDie,
		Effect.provideService(
			ConfigProvider.ConfigProvider,
			ConfigProvider.fromEnvRecord(SEED_ENVIRONMENTS[text])
		)
	)

/**
 * What a run reads of each TEST_SEED, by the specification: the 32-bit word a text writes, in decimal or in hexadecimal
 * after `0x`, and every other text refused, a decimal past 32 bits as a text outside the grammar is.
 */
export const EXPECTED_SEED_READS: Readonly<Record<SeedText, SeedRead>> = {
	unset: { kind: "unset" },
	"0": { kind: "seed", seed: 0 },
	"4294967295": { kind: "seed", seed: 0xffff_ffff },
	"0x0": { kind: "seed", seed: 0 },
	"0xffffffff": { kind: "seed", seed: 0xffff_ffff },
	"0xFFFFFFFF": { kind: "seed", seed: 0xffff_ffff },
	"4294967296": { kind: "refused" },
	"9999999999": { kind: "refused" },
	"0x100000000": { kind: "refused" },
	"-1": { kind: "refused" },
	"1.5": { kind: "refused" }
}

/** The pool's module, as a take of a process's calls (calls.ts) names its script. */
const POOL_FILE = "/runner/pool.ts"

/** The calls of the pool's function `name` in a take of a process's calls: its count in each of its scripts. */
const poolCallsOf = (scripts: Coverage, name: string): number =>
	Arr.reduce(
		Arr.filter(scripts, (script) =>
			Str.endsWith(POOL_FILE)(Arr.headNonEmpty(Str.split(script.url, "?")))
		),
		0,
		(n: number, script) =>
			Arr.reduce(
				Arr.filter(script.functions, (f) => f.functionName === name),
				n,
				(m: number, f) => m + Arr.reduce(Arr.take(f.ranges, 1), 0, (c: number, r) => c + r.count)
			)
	)

/**
 * What a whole run of the package at `root` did to give its properties' timelines, under the check's counter
 * (CallCounter), counted from a restart of the counts before it to its end: how many timelines its pools looked up by
 * label (runner/pool.ts Pool timeline) and how many times a pool's whole usage was read (`usageNow`, Pool usage); and
 * each property's verdict, in discovery order.
 */
export const timelineWorkOf = (root: string) =>
	CallCounter.use((calls) =>
		Effect.gen(function* () {
			yield* Effect.sync(() => {
				calls.restart()
				calls.take()
			})
			const outcome = yield* runPackage({
				root,
				reach: "full",
				properties: { kind: "selected", selected: [], seed: Seed.make(1) }
			})
			const taken = yield* Effect.sync(() => calls.take())
			return {
				verdicts: Arr.map(outcome.properties, (ran) => ran.verdict.kind),
				lookups: poolCallsOf(taken, "timeline"),
				reads: poolCallsOf(taken, "usageNow")
			}
		})
	)
