import { regex } from "arkregex"
import {
	Array as Arr,
	Deferred,
	Effect,
	Fiber,
	FileSystem,
	Option,
	Order,
	Record as Rec,
	Stream,
	String as Str
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { element, finite } from "#gen.ts"
import { waitingOn } from "#live.ts"
import { consumerIn, type Layout, manifestOf, ran } from "#runner/consumer.fixtures.ts"
import { REUSE_PLAIN_IMPORT_BUDGET, REUSE_PLAIN_RUN_BUDGET } from "#runner/reuse.fixtures.ts"

/**
 * What the sharing property (claims.test.ts) runs: a consumer package holding the library as a workspace link, in a
 * git repository with its lockfile, so its verdicts are keyed, whose one property `toolchain-test run` runs in two runs
 * started at once in the one checkout, at one key. The first case its check runs, in whichever run, makes
 * test/started (exclusively, so only one case of all makes it) and holds until test/release is there; the case writes
 * the release once either run says it waits on a concurrent run's claim, or once either run ends. Every case appends
 * its worker's parent's process id to test/ran.log, the run whose pool forked it, so the case reads off which runs ran
 * the property. Its property either passes or fails.
 */

/** Whether the consumer's property passes. */
const OUTCOMES = ["passes", "fails"] as const

type Outcome = (typeof OUTCOMES)[number]

/** Both outcomes, drawn whole: a finite space, which the property exhausts. */
export const sharedOutcomes = finite((source): Outcome => source.draw(element(OUTCOMES)))

/** The consumer's layout: the library linked, in a git repository with its lockfile, as reuse.fixtures.ts's. */
const layout: Layout = { library: "link", git: true, lockfile: true, typescript: true }

/** The remote the consumer names, so its verdicts are its own repository's. */
const REMOTE = "https://consumer.invalid/claims.git"

/** The plain runner config, its budgets the reuse property's plain consumer's (reuse.fixtures.ts), whose module imports alike. */
const CONFIG = `import { defineRunner, noMutation } from "@bjornpagen/testing/runner"\nimport { Layer } from "effect"\n\nexport default defineRunner({ budget: { run: ${String(REUSE_PLAIN_RUN_BUDGET)}, modules: ${String(REUSE_PLAIN_IMPORT_BUDGET)} }, include: ["test/*.test.ts"], smallStack: [], conditions: [], environment: [], layer: Layer.empty, mutation: noMutation })\n`

/**
 * The consumer's property, passing or failing as `outcome` says: each case appends its run's process id to ran.log, and the
 * first case of all (the one that makes started, exclusively) holds until release is there.
 */
const moduleOf = (outcome: Outcome): string =>
	`import { appendFileSync, existsSync, writeFileSync } from "node:fs"\nimport { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\n\nconst at = (name: string) => new URL(\`./\${name}\`, import.meta.url)\n\nconst first = (): boolean => {\n\ttry {\n\t\twriteFileSync(at("started"), "", { flag: "wx" })\n\t\treturn true\n\t} catch {\n\t\treturn false\n\t}\n}\n\nexport const shared = property.explore(int(0, 9), {\n\tneeds: {},\n\tsituations: [],\n\tcheck: () => (n) =>\n\t\tEffect.sync(() => {\n\t\t\tappendFileSync(at("ran.log"), \`\${process.ppid}\\n\`)\n\t\t\tif (first()) {\n\t\t\t\twhile (!existsSync(at("release"))) {\n\t\t\t\t\tAtomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)\n\t\t\t\t}\n\t\t\t}\n\t\t}).pipe(Effect.andThen(${outcome === "passes" ? "n >= 0" : "n < 0"} ? Effect.void : Effect.die("it fails"))),\n\toracle: { kind: "specification", name: "${outcome === "passes" ? "never fails" : "always fails"}" },\n\tkept: [],\n\tkills: []\n})\n`

/** The summary line a run ends on: `<n> properties: <c> cached, <r> run (...)`. */
const SUMMARY = regex("([0-9]+) propert(?:y|ies): ([0-9]+) cached, ([0-9]+) run")

/**
 * How one run went: whether it passed, how many properties it answered cached and ran, and how many times it said it
 * waited on a concurrent run's claim.
 */
type Run = Readonly<{ passed: boolean; cached: number; ran: number; waited: number }>

/**
 * How the two runs went: each run's (Run), the one that did not wait first, and how many runs ran the property
 * (ran.log's process ids, each once).
 */
type Shared = Readonly<{ runs: ReadonlyArray<Option.Option<Run>>; ranBy: number }>

/** The line a run says when it waits on a concurrent run's claim (runner/cli.ts sharedRounds). */
const WAITING = ": WAITING: "

/**
 * `toolchain-test run` in the consumer at `directory`, as reuse.fixtures.ts unitIn runs it (a unit of its own, one
 * worker, git looking no higher, the case's cache and states homes), its standard output read as it goes: `said` is
 * completed when it says it waits on a concurrent run's claim, or when it ends; the run gives its exit code and its
 * output.
 */
const runStreamed = (
	directory: string,
	env: Readonly<Record<string, string>>,
	said: Deferred.Deferred<void>
) =>
	Effect.scoped(
		Effect.gen(function* () {
			const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
			const handle = yield* spawner.spawn(
				ChildProcess.make(
					"systemd-run",
					[
						"--user",
						"--quiet",
						"--wait",
						"--pipe",
						"--collect",
						`--working-directory=${directory}`,
						...Arr.flatMap(
							Rec.toEntries({
								...env,
								GIT_CEILING_DIRECTORIES: Arr.join(Arr.initNonEmpty(Str.split("/")(directory)), "/"),
								TOOLCHAIN_CPU_ALLOWANCE: "2"
							}),
							([name, value]) => ["-E", `${name}=${value}`]
						),
						"--",
						process.execPath,
						"--disable-warning=ExperimentalWarning",
						"vendor/testing/src/runner/cli-entry.ts",
						"run"
					],
					{ cwd: directory, stdin: "ignore" }
				)
			)
			const lines: Array<string> = []
			yield* handle.stdout.pipe(
				Stream.decodeText,
				Stream.splitLines,
				Stream.runForEach((line) =>
					Effect.sync(() => lines.push(line)).pipe(
						Effect.andThen(
							Str.includes(WAITING)(line) ? Deferred.succeed(said, undefined) : Effect.void
						)
					)
				)
			)
			const exitCode = yield* handle.exitCode
			yield* Deferred.succeed(said, undefined)
			return { exitCode, stdout: Arr.join(lines, "\n") }
		})
	).pipe(waitingOn("a consumer's run in a unit of its own"))

/** How a run went, off its exit code and output (Run), none where it printed no summary. */
const runOf = ({ exitCode, stdout }: Readonly<{ exitCode: number; stdout: string }>) =>
	Option.map(Option.fromNullishOr(SUMMARY.exec(stdout)), (found): Run => ({
		passed: exitCode === 0,
		cached: Number(found[2]),
		ran: Number(found[3]),
		waited: Arr.filter(Str.split("\n")(stdout), Str.includes(WAITING)).length
	}))

/**
 * Writes the consumer for `outcome` into `directory` from the checkout whose testing package is at `library`
 * (Checkout.dir, so a kill's mutant is in it), starts two runs of it at once, writes the release once either says it
 * waits or either ends, and gives how both went (Shared).
 */
export const sharedOf = (directory: string, library: string, outcome: Outcome) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const env = { XDG_CACHE_HOME: `${directory}/cache`, XDG_STATE_HOME: `${directory}/state` }
		const consumer = `${directory}/consumer`
		yield* consumerIn(consumer, layout, library, [
			["package.json", manifestOf(layout)],
			["test.config.ts", CONFIG],
			["test/shared.test.ts", moduleOf(outcome)]
		])
		yield* ran(consumer, "git", ["remote", "add", "origin", REMOTE], {})
		const said = yield* Deferred.make<void>()
		const both = yield* Effect.forkChild(
			Effect.all([runStreamed(consumer, env, said), runStreamed(consumer, env, said)], {
				concurrency: "unbounded"
			})
		)
		yield* Deferred.await(said)
		yield* fs.writeFileString(`${consumer}/test/release`, "")
		const [first, second] = yield* Fiber.join(both)
		const log = yield* fs.readFileString(`${consumer}/test/ran.log`)
		const ranBy = Arr.dedupe(Arr.filter(Str.split("\n")(log), Str.isNonEmpty)).length
		const shared: Shared = {
			runs: Arr.sort(
				[runOf(first), runOf(second)],
				Order.mapInput(Order.Number, (run: Option.Option<Run>) =>
					Option.match(run, { onNone: () => 2, onSome: (one) => (one.waited > 0 ? 1 : 0) })
				)
			),
			ranBy
		}
		return shared
	})

/**
 * How the two runs must go, by the specification. A passing property: exactly one run ran it, the one that claimed its
 * key, and passed; the other said once that it waited on that claim, then answered the property from the pass the
 * first kept, running nothing. A failing property: the run that claimed its key ran it and failed; the other waited
 * once, found no pass at the key once the claim was released, and ran it itself, failing too: both ran it.
 */
export const expectedSharedOf = (outcome: Outcome): Shared => {
	switch (outcome) {
		case "passes":
			return {
				runs: [
					Option.some({ passed: true, cached: 0, ran: 1, waited: 0 }),
					Option.some({ passed: true, cached: 1, ran: 0, waited: 1 })
				],
				ranBy: 1
			}
		case "fails":
			return {
				runs: [
					Option.some({ passed: false, cached: 0, ran: 1, waited: 0 }),
					Option.some({ passed: false, cached: 0, ran: 1, waited: 1 })
				],
				ranBy: 2
			}
	}
}
