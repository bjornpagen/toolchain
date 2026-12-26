import { Effect, FileSystem, Option } from "effect"
import { element, finite } from "#gen.ts"
import {
	type ConsumerFiles,
	consumerIn,
	type Layout,
	manifestOf,
	ran
} from "#runner/consumer.fixtures.ts"
import { PLAIN_CONFIG, runIn, type Summary } from "#runner/reuse.fixtures.ts"

/**
 * What the owners properties (owners.test.ts) run: a consumer package holding the library as a workspace link, in a git
 * repository with its lockfile, so its verdicts are keyed, whose properties `toolchain-test run` runs three times, each
 * on one worker (reuse.fixtures.ts unitIn): once, again with nothing changed, and again after the one file its
 * properties read past their keys (test/data.txt) changed. What each run answered from the cache and what it ran says
 * whose each act was (runner/observe.ts ActOwner): a property's cases', a module's import's, a warm need's open's.
 */

/** The consumer's layout: the library linked, in a git repository with its lockfile, as reuse.fixtures.ts's. */
const layout: Layout = { library: "link", git: true, lockfile: true, typescript: true }

/** The remote the consumer names, so its verdicts are its own repository's. */
const REMOTE = "https://consumer.invalid/owners.git"

/** How a consumer's three runs went: its first, its second, nothing changed since, and its third, the file changed. */
type Runs = Readonly<{ first: Summary; unchanged: Summary; changed: Summary }>

/** A run that passed, `cached` properties answered from the cache and `ranNow` run. */
const passing = (cached: number, ranNow: number): Summary => ({ passed: true, cached, ran: ranNow })

/**
 * Writes the consumer of the test files `files` into `directory` from the checkout whose testing package is at
 * `library` (Checkout.dir, so a kill's mutant is in it), with the plain runner config and the file its properties read,
 * and runs `toolchain-test run` there three times, the file rewritten otherwise before the third: how each went
 * (Runs), none where a run printed no summary.
 */
const runsOf = (directory: string, library: string, files: ConsumerFiles) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const env = { XDG_CACHE_HOME: `${directory}/cache`, XDG_STATE_HOME: `${directory}/state` }
		const consumer = `${directory}/consumer`
		yield* consumerIn(consumer, layout, library, [
			["package.json", manifestOf(layout)],
			["test.config.ts", PLAIN_CONFIG],
			["test/data.txt", "data\n"],
			...files
		])
		yield* ran(consumer, "git", ["remote", "add", "origin", REMOTE], {})
		const first = yield* runIn(consumer, env)
		const unchanged = yield* runIn(consumer, env)
		yield* fs.writeFileString(`${consumer}/test/data.txt`, "other data\n")
		const changed = yield* runIn(consumer, env)
		return Option.all({ first, unchanged, changed })
	})

/** What every test module of the consumer imports. */
const HEAD = `import { spawnSync } from "node:child_process"\nimport { readFileSync, statSync } from "node:fs"\nimport { Effect } from "effect"\nimport { finite, int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\n`

/** A property of the consumer that never fails, of three cases, its needs `needs` and its check `check`, each as written. */
const propertyOf = (needs: string, check: string): string =>
	`property.exhaust(finite(int(0, 2)), {\n\tbox: "three numbers",\n\tneeds: ${needs},\n\tsituations: [],\n\tcheck: ${check},\n\toracle: { kind: "specification", name: "never fails" },\n\tkept: [],\n\tkills: []\n})`

/** A test module of the consumer that exports one property, `name`, needing nothing, its check `check`. */
const moduleOf = (name: string, check: string): string =>
	`${HEAD}\nexport const ${name} = ${propertyOf("{}", check)}\n`

/** A check that does nothing past its key. */
const PURE = `() => (a) => (a >= 0 ? Effect.void : Effect.die("never"))`

/** A check that reads the file at run time, which its trace keys. */
const READS = `() => (a) => (readFileSync(new URL("./data.txt", import.meta.url), "utf8").length + a >= 0 ? Effect.void : Effect.die("never"))`

/**
 * A check that reads the file at run time and starts a Node child that lists its directory recursively, which the
 * child's recorder cannot key (runner/recorder.ts): an observation past every key, its starter's.
 */
const ACTS = `() => (a) => (readFileSync(new URL("./data.txt", import.meta.url), "utf8").length + a >= 0 && spawnSync(process.execPath, ["-e", 'process.getBuiltinModule("node:fs").readdirSync(process.argv[1], { recursive: true })', new URL(".", import.meta.url).pathname]).status === 0 ? Effect.void : Effect.die("the child failed"))`

/**
 * Where the modules of the two properties that act past their keys sort among the consumer's four, the other two
 * pure: before them, or after them.
 */
const ORDERS = [
	"before the pure properties' modules",
	"after the pure properties' modules"
] as const

type Order = (typeof ORDERS)[number]

/** Every case of the shared worker: each order. */
export const orders = finite((source): Order => source.draw(element(ORDERS)))

/** The names of the acting properties' modules and the pure ones', as `order` sorts them. */
const namesOf = (
	order: Order
): Readonly<{ acting: readonly [string, string]; pure: readonly [string, string] }> => {
	switch (order) {
		case "before the pure properties' modules":
			return { acting: ["a", "b"], pure: ["c", "d"] }
		case "after the pure properties' modules":
			return { acting: ["c", "d"], pure: ["a", "b"] }
	}
}

/**
 * The three runs (runsOf) of a consumer of four properties, each in a module of its own, all on one worker in its
 * first run: one that reads the file and starts a child that observes, one that reads the file, and two that do
 * nothing past their keys, the acting two's modules sorted as `order` says.
 */
export const sharedRunsOf = (directory: string, library: string, order: Order) => {
	const { acting, pure } = namesOf(order)
	return runsOf(directory, library, [
		[`test/${acting[0]}.test.ts`, moduleOf("acts", ACTS)],
		[`test/${acting[1]}.test.ts`, moduleOf("reads", READS)],
		[`test/${pure[0]}.test.ts`, moduleOf("pure", PURE)],
		[`test/${pure[1]}.test.ts`, moduleOf("pureToo", PURE)]
	])
}

/**
 * How the four properties' runs must go, by the specification, whichever modules sort first: the first runs all four;
 * the second, nothing changed, answers from the cache the two pure ones and the reader, whose read stands, and runs
 * the observer, which no run answers cached; the third, the file changed, answers the two pure ones from the cache
 * still, since what another property's cases read or observed on their worker is none of theirs, and runs the reader
 * and the observer.
 */
export const SHARED_RUNS: Option.Option<Runs> = Option.some({
	first: passing(0, 4),
	unchanged: passing(3, 1),
	changed: passing(2, 2)
})

/** What is done with the file where no property's case does it: its text read, keyed by a trace; or its status, keyed by none. */
const ACTS_ON_THE_FILE = ["reads the file", "reads the file's status"] as const

type FileAct = (typeof ACTS_ON_THE_FILE)[number]

/** Every case of an act no case makes: each act on the file. */
export const fileActs = finite((source): FileAct => source.draw(element(ACTS_ON_THE_FILE)))

/** `act` as an expression of a consumer's module, a number. */
const actText = (act: FileAct): string => {
	switch (act) {
		case "reads the file":
			return `readFileSync(new URL("./data.txt", import.meta.url), "utf8").length`
		case "reads the file's status":
			return `statSync(new URL("./data.txt", import.meta.url)).size`
	}
}

/** A check that adds its case to a number of its module, `held`. */
const holding = (held: string): string =>
	`() => (a) => (${held} + a >= 0 ? Effect.void : Effect.die("never"))`

/**
 * The three runs (runsOf) of a consumer of one test module whose top level does `act` as it is imported and keeps
 * what it found, which both of its properties' checks read.
 */
export const importRunsOf = (directory: string, library: string, act: FileAct) =>
	runsOf(directory, library, [
		[
			"test/both.test.ts",
			`${HEAD}\nconst top = ${actText(act)}\n\nexport const first = ${propertyOf("{}", holding("top"))}\n\nexport const second = ${propertyOf("{}", holding("top"))}\n`
		]
	])

/** A check that takes the warm need's value, a number, and adds its case to it. */
const TAKES = `({ warm: taken }) => (a) => Effect.scoped(Effect.flatMap(taken, (found) => (found + a >= 0 ? Effect.void : Effect.die("never"))))`

/** A test module of the consumer that exports one property, `name`, which needs the warm need of ./warm.ts. */
const holderOf = (name: string): string =>
	`${HEAD}import { warm } from "./warm.ts"\n\nexport const ${name} = ${propertyOf("{ warm }", TAKES)}\n`

/**
 * The three runs (runsOf) of a consumer of two properties, each in a module of its own, that hold one need (the
 * property module's Need, written out), whose open does `act` once on a worker and gives every case what it found.
 */
export const needRunsOf = (directory: string, library: string, act: FileAct) =>
	runsOf(directory, library, [
		[
			"test/warm.ts",
			`import { readFileSync, statSync } from "node:fs"\nimport { Effect } from "effect"\n\nexport const warm = {\n\tkey: "the consumer's warm need",\n\tbudget: 1000,\n\trunNeeds: [],\n\topen: Effect.sync(() => {\n\t\tconst found = ${actText(act)}\n\t\treturn Effect.succeed(found)\n\t})\n}\n`
		],
		["test/one.test.ts", holderOf("one")],
		["test/two.test.ts", holderOf("two")]
	])

/**
 * How the runs of two properties that rest on one act neither's case made must go, by the specification: the first
 * runs both; where the act read the file, the second, nothing changed, answers both from the cache, and the third, the
 * file changed, runs both, since the act is in both traces; where it read the file's status, which no key holds, every
 * run runs both.
 */
export const bothRunsOf = (act: FileAct): Option.Option<Runs> => {
	switch (act) {
		case "reads the file":
			return Option.some({ first: passing(0, 2), unchanged: passing(2, 0), changed: passing(0, 2) })
		case "reads the file's status":
			return Option.some({ first: passing(0, 2), unchanged: passing(0, 2), changed: passing(0, 2) })
	}
}
