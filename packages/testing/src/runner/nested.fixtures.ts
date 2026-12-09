import { regex } from "arkregex"
import { Array as Arr, Effect, FileSystem, Option, String as Str } from "effect"
import { element, finite } from "#gen.ts"
import {
	CONSUMER_BUDGET,
	type ConsumerFiles,
	consumerIn,
	type Layout,
	manifestOf,
	ran
} from "#runner/consumer.fixtures.ts"
import { allowanceVariable } from "#workers.ts"

/**
 * A consumer package holding a nested runner (nested.test.ts): its own runner, whose include also names the nested
 * runner's directory and, by a glob from its root, the nested runner's module; a nested runner in `nested/`, a
 * directory of its own with no package.json; and another package in `other/`, a package.json of its own, whose runner
 * holds a property that fails. Each property imports a library module of its runner. The consumer is run twice by
 * `toolchain-test run` from its root, in a git repository with its lockfile, so its verdicts are kept, the second time
 * after one library module is edited, or none.
 */

/** The consumer's layout: the library linked, in a git repository, with its lockfile and TypeScript, so it is keyed. */
const layout: Layout = { library: "link", git: true, lockfile: true, typescript: true }

/** What changes between the two runs: nothing, the nested runner's library module, or the package's own one. */
export type Edited = "nothing" | "the nested runner's library" | "the package's own library"

/** Each edit, one case each. */
export const edits = finite((source): Edited =>
	source.draw(
		element(["nothing", "the nested runner's library", "the package's own library"] as const)
	)
)

/** A runner config of the consumer's budget (consumer.fixtures.ts CONSUMER_BUDGET) over `include`. */
const configOf = (include: ReadonlyArray<string>) =>
	`import { defineRunner, noMutation } from "@bjornpagen/testing/runner"\nimport { Layer } from "effect"\n\nexport default defineRunner({ budget: { run: ${String(CONSUMER_BUDGET.run)}, modules: ${String(CONSUMER_BUDGET.modules)} }, include: [${Arr.join(
		Arr.map(include, (glob) => `"${glob}"`),
		", "
	)}], smallStack: [], conditions: [], environment: [], layer: Layer.empty, mutation: noMutation })\n`

/** A test module of one property `name`, that `nine` from `library` is 9: true of either library's text, else false. */
const moduleOf = (name: string, library: string) =>
	`import { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\nimport { nine } from "${library}"\n\nexport const ${name} = property.explore(int(0, 9), {\n\tneeds: {},\n\tsituations: [],\n\tcheck: () => (a) => (a + (nine - a) === 9 ? Effect.void : Effect.die("not nine")),\n\toracle: { kind: "specification", name: "a + (nine - a) is 9" },\n\tkept: [],\n\tkills: []\n})\n`

/** A library module's text before an edit, and after: the same value, so an edit changes the closure alone. */
const LIBRARY_TEXT = "export const nine = 9\n"
const EDITED_TEXT = "export const nine = 4 + 5\n"

/** The consumer's files: its manifest, its own runner, the nested runner, and the other package. */
const nestedFiles: ConsumerFiles = [
	["package.json", manifestOf(layout)],
	["test.config.ts", configOf(["test/*.test.ts", "nested/*.test.ts", "**/far.test.ts"])],
	["lib/own.ts", LIBRARY_TEXT],
	["test/own.test.ts", moduleOf("own", "../lib/own.ts")],
	["nested/test.config.ts", configOf(["*.test.ts"])],
	["nested/far-lib.ts", LIBRARY_TEXT],
	["nested/far.test.ts", moduleOf("far", "./far-lib.ts")],
	[
		"other/package.json",
		`{ "name": "other", "version": "0.0.0", "private": true, "type": "module" }\n`
	],
	["other/test.config.ts", configOf(["*.test.ts"])],
	[
		"other/broken.test.ts",
		`import { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\n\nexport const broken = property.explore(int(0, 9), {\n\tneeds: {},\n\tsituations: [],\n\tcheck: () => () => Effect.die("another package's property, which this package's run never runs"),\n\toracle: { kind: "specification", name: "never run from the consumer" },\n\tkept: [],\n\tkills: []\n})\n`
	]
]

/** Where an edit writes: the library module it edits, from the consumer's root, none for no edit. */
const editedFile = (edited: Edited): Option.Option<string> => {
	switch (edited) {
		case "nothing":
			return Option.none()
		case "the nested runner's library":
			return Option.some("nested/far-lib.ts")
		case "the package's own library":
			return Option.some("lib/own.ts")
	}
}

/** One runner's run as its summary line states it: its properties, how many were cached, run and failed. */
export type Summary = Readonly<{ properties: number; cached: number; run: number; failed: number }>

/** A runner's summary of its one property: run where its closure changed, else answered from the cache. */
export const oneRun = (changed: boolean): Summary => ({
	properties: 1,
	cached: changed ? 0 : 1,
	run: changed ? 1 : 0,
	failed: 0
})

/** A run of the consumer: its exit code and each runner's summary, in the order they ran. */
export type Ran = Readonly<{ exitCode: number; summaries: ReadonlyArray<Summary> }>

/**
 * A run's summary lines: `<n> properties: <c> cached, <r> run (...), <f> failed, in <t> ms on <w> workers`, `1 property`
 * and `1 worker` for one.
 */
const SUMMARY = regex(
	"^(\\d+) (property|properties): (\\d+) cached, (\\d+) run \\(.*\\), (\\d+) failed, in \\d+ ms on (\\d+) (worker|workers)$"
)

/** Whether a summary's noun is its count's: `one` for 1 and the plural for every other. */
const agrees = (count: string, noun: string, one: string): boolean =>
	(count === "1") === (noun === one)

/**
 * The summaries a run printed, in order: each line of the summary's form whose nouns are their counts', `property` and
 * `worker` for 1 and the plurals for every other, so a summary that names one property `1 properties` is none.
 */
const summariesOf = (printed: string): ReadonlyArray<Summary> =>
	Arr.flatMap(Str.split("\n")(printed), (line) => {
		const match = SUMMARY.exec(line)
		if (match === null) {
			return []
		}
		return agrees(match[1], match[2], "property") && agrees(match[6], match[7], "worker")
			? [
					{
						properties: Number(match[1]),
						cached: Number(match[3]),
						run: Number(match[4]),
						failed: Number(match[5])
					}
				]
			: []
	})

/** `toolchain-test run` from the consumer's root, on one worker, its verdict cache in the scratch directory. */
const runOnce = (directory: string, consumer: string) =>
	Effect.map(
		ran(
			consumer,
			process.execPath,
			["--disable-warning=ExperimentalWarning", "vendor/testing/src/runner/cli-entry.ts", "run"],
			{
				XDG_CACHE_HOME: `${directory}/cache`,
				GIT_CEILING_DIRECTORIES: directory,
				NO_COLOR: "1",
				[allowanceVariable]: "2"
			}
		),
		([exitCode, stdout]): Ran => ({ exitCode: Number(exitCode), summaries: summariesOf(stdout) })
	)

/**
 * Writes the consumer into `directory` from the library at `library`, runs it, makes `edited`'s edit, and runs it
 * again, answering both runs.
 */
export const nestedRuns = (directory: string, library: string, edited: Edited) =>
	Effect.gen(function* () {
		const consumer = `${directory}/consumer`
		yield* consumerIn(consumer, layout, library, nestedFiles)
		const first = yield* runOnce(directory, consumer)
		const fs = yield* FileSystem.FileSystem
		for (const file of Option.toArray(editedFile(edited))) {
			yield* fs.writeFileString(`${consumer}/${file}`, EDITED_TEXT)
		}
		const second = yield* runOnce(directory, consumer)
		return { first, second }
	})
