import { regex } from "arkregex"
import { Array as Arr, Effect, FileSystem, Option, String as Str } from "effect"
import { element, finite } from "#gen.ts"
import { consumerIn, type Layout, manifestOf, ran } from "#runner/consumer.fixtures.ts"
import {
	REUSE_PLAIN_IMPORT_BUDGET,
	REUSE_PLAIN_RUN_BUDGET,
	unitIn
} from "#runner/reuse.fixtures.ts"

/**
 * What the discovery property (discovery.test.ts) runs: a consumer package holding the library as a workspace link, in
 * a git repository with its lockfile, so its verdicts and its modules' discoveries are keyed, whose `toolchain-test run`
 * runs twice, so every property that passes has a pass kept and the runner knows what each does past its key (a
 * property a worker ran after the observer's import in its first run is unclean there, and its second runs it on
 * workers of its own kind), then once more after a change. Its three test modules each append their own name to imports.log as they load, so a case reads off the
 * log which modules each run imported, in any process: a.test.ts reads a file's status at its top level (an
 * observation past every key, runner/observe.ts), b.test.ts exports one property, and z.test.ts exports a family whose
 * members are the lines of members.txt, which it reads at its top level (a read no closure holds, so its discovery's
 * trace's, and the trace of each member's pass: its worker read it). Before the last run nothing changes, or a member
 * is added to members.txt, or b.test.ts's text changes.
 */

/** What changes before a case's last run. */
const CHANGES = ["nothing", "a member added to the family's data", "a module's text"] as const

type Change = (typeof CHANGES)[number]

/** Every change, drawn whole: a finite space, which the property exhausts. */
export const lastRunChanges = finite((source): Change => source.draw(element(CHANGES)))

/** The consumer's layout: the library linked, in a git repository with its lockfile, as reuse.fixtures.ts's. */
const layout: Layout = { library: "link", git: true, lockfile: true, typescript: true }

/** The remote the consumer names, so its verdicts and discoveries are its own repository's. */
const REMOTE = "https://consumer.invalid/discovery.git"

/** The plain runner config, its budgets the reuse property's plain consumer's (reuse.fixtures.ts), whose modules import alike. */
const CONFIG = `import { defineRunner, noMutation } from "@bjornpagen/testing/runner"\nimport { Layer } from "effect"\n\nexport default defineRunner({ budget: { run: ${String(REUSE_PLAIN_RUN_BUDGET)}, modules: ${String(REUSE_PLAIN_IMPORT_BUDGET)} }, include: ["test/*.test.ts"], smallStack: [], conditions: [], environment: [], layer: Layer.empty, mutation: noMutation })\n`

/**
 * The imports of a test module, and its line appending to imports.log, as it loads, its name and the entry of the
 * process loading it: a load's process (load-entry.ts), a pool's worker (worker-entry.ts) or the run's own
 * (cli-entry.ts).
 */
const headOf = (name: string): string =>
	`import { appendFileSync, readFileSync, statSync } from "node:fs"\nimport { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { family, property } from "@bjornpagen/testing/property"\n\nappendFileSync(new URL("../imports.log", import.meta.url), \`${name} \${(process.argv[1] ?? "").split("/").at(-1)}\\n\`)\n`

/** A property of a test module that never fails, its check reading `reads` (an expression of the module's). */
const propertyOf = (reads: string): string =>
	`property.explore(int(0, 9), {\n\tneeds: {},\n\tsituations: [],\n\tcheck: () => (n) => (n + ${reads} >= 0 ? Effect.void : Effect.die("never")),\n\toracle: { kind: "specification", name: "never fails" },\n\tkept: [],\n\tkills: []\n})`

/** The consumer's files as its first run finds them, b.test.ts's text `plain`'s. */
const filesOf = (plain: string) => [
	["package.json", manifestOf(layout)] as const,
	["test.config.ts", CONFIG] as const,
	["test/members.txt", "x\ny\n"] as const,
	[
		"test/a.test.ts",
		`${headOf("a")}\nconst size = statSync(new URL("./members.txt", import.meta.url)).size\n\nexport const observes = ${propertyOf("size")}\n`
	] as const,
	["test/b.test.ts", plain] as const,
	[
		"test/z.test.ts",
		`${headOf("z")}\nconst keys = readFileSync(new URL("./members.txt", import.meta.url), "utf8").split("\\n").filter((key) => key !== "")\n\nexport const members = family(Object.fromEntries(keys.map((key) => [key, ${propertyOf("key.length")}])))\n`
	] as const
]

/** b.test.ts's text as the first run finds it. */
const PLAIN = `${headOf("b")}\nexport const plain = ${propertyOf("0")}\n`

/** What each change writes between the runs, by a path from the consumer's root. */
const BETWEEN: Readonly<Record<Change, ReadonlyArray<readonly [string, string]>>> = {
	nothing: [],
	"a member added to the family's data": [["test/members.txt", "x\ny\nw\n"]],
	"a module's text": [["test/b.test.ts", `${PLAIN}// edited\n`]]
}

/** The summary line a run ends on: `<n> properties: <c> cached, <r> run (...)`. */
const SUMMARY = regex("([0-9]+) propert(?:y|ies): ([0-9]+) cached, ([0-9]+) run")

/** A process that imported a test module, by its entry (headOf): a load's, or the run's own. */
type Importer = "load-entry.ts" | "cli-entry.ts"

/**
 * How the last run went: whether it passed, how many properties it named, answered cached and ran, and which test
 * modules each of its load's processes and its own process imported (imports.log's lines it added, each module once,
 * in path order); a worker's imports are the verdicts' and no part of it.
 */
type Last = Readonly<{
	passed: boolean
	named: number
	cached: number
	ran: number
	loaded: ReadonlyArray<string>
	own: ReadonlyArray<string>
}>

/** The modules of `lines` (imports.log's) that a process of `importer` imported, each once, in path order. */
const importedBy = (lines: ReadonlyArray<string>, importer: Importer): ReadonlyArray<string> =>
	Arr.sort(
		Arr.dedupe(
			Arr.flatMap(lines, (line) => {
				const [module, entry] = Str.split(" ")(line)
				return entry === importer ? [module] : []
			})
		),
		Str.Order
	)

/** The lines of the consumer's imports.log at `consumer`, none before any module loaded. */
const importsOf = (consumer: string) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.readFileString(`${consumer}/imports.log`).pipe(
			Effect.map((text) => Arr.filter(Str.split("\n")(text), Str.isNonEmpty)),
			Effect.orElseSucceed((): ReadonlyArray<string> => [])
		)
	)

/**
 * Writes the consumer into `directory` from the checkout whose testing package is at `library` (Checkout.dir, so a
 * kill's mutant is in it), runs `toolchain-test run` there twice (reuse.fixtures.ts unitIn: a unit of its own, one
 * worker), makes the change, and runs it again: how that last run went (Last), none where it printed no summary.
 */
export const lastOf = (directory: string, library: string, change: Change) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const env = { XDG_CACHE_HOME: `${directory}/cache`, XDG_STATE_HOME: `${directory}/state` }
		const consumer = `${directory}/consumer`
		yield* consumerIn(consumer, layout, library, filesOf(PLAIN))
		yield* ran(consumer, "git", ["remote", "add", "origin", REMOTE], {})
		yield* unitIn(consumer, env, "runner/cli-entry.ts", ["run"])
		yield* unitIn(consumer, env, "runner/cli-entry.ts", ["run"])
		yield* Effect.forEach(
			BETWEEN[change],
			([path, text]) => fs.writeFileString(`${consumer}/${path}`, text),
			{ discard: true }
		)
		const before = yield* importsOf(consumer)
		const [exitCode, stdout] = yield* unitIn(consumer, env, "runner/cli-entry.ts", ["run"])
		const after = yield* importsOf(consumer)
		return Option.map(Option.fromNullishOr(SUMMARY.exec(stdout)), (found): Last => {
			const added = Arr.drop(after, before.length)
			return {
				passed: exitCode === 0,
				named: Number(found[1]),
				cached: Number(found[2]),
				ran: Number(found[3]),
				loaded: importedBy(added, "load-entry.ts"),
				own: importedBy(added, "cli-entry.ts")
			}
		})
	})

/**
 * What the specification decides of how the last run went (Last), the whole of it where nothing changed: whether it
 * passed, how many properties it named, which modules its load's processes imported; and, where nothing changed, how
 * many it answered cached and ran and which modules its own process imported. Where something changed, which
 * properties run again depends on what shared a worker with what in the first run (a pass's trace holds every read a
 * module's import made on its worker by then, runner/observe.ts ActOwner), which the verdicts' own properties judge
 * (reuse.test.ts, owners.test.ts).
 */
export const comparedLastOf = (change: Change, last: Option.Option<Last>) =>
	Option.map(last, (run) =>
		change === "nothing" ? run : { passed: run.passed, named: run.named, loaded: run.loaded }
	)

/**
 * How the last run must go, by the specification: it passes; it names every property the modules export as they
 * stand, the family's members as members.txt lists them then (three where a member was added, else two), beside the
 * observer's and b.test.ts's; its load's processes import exactly the modules whose discovery does not stand: the
 * observer's, which no discovery keeps (its load saw it observe past every key), z.test.ts where the data its members
 * come from changed, b.test.ts where its text changed. Where nothing changed, it answers from the cache every property
 * but the observer's, which it runs, and its own process imports only the observer's module, to run it: a run whose
 * passes all stand imports nothing but what observes.
 */
export const expectedLastOf = (change: Change) => {
	switch (change) {
		case "nothing":
			return comparedLastOf(
				change,
				Option.some({ passed: true, named: 4, cached: 3, ran: 1, loaded: ["a"], own: ["a"] })
			)
		case "a member added to the family's data":
			return Option.some({ passed: true, named: 5, loaded: ["a", "z"] })
		case "a module's text":
			return Option.some({ passed: true, named: 4, loaded: ["a", "b"] })
	}
}
