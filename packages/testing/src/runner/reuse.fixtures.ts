import { regex } from "arkregex"
import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Record as Rec,
	type Scope,
	String as Str
} from "effect"
import type { ChildProcessSpawner } from "effect/process"
import { element, finite } from "#gen.ts"
import { waitingOn } from "#live.ts"
import { accountStatesOf, caseUnit, freePorts, unitRemovedAtEnd } from "#pg/settle.fixtures.ts"
import { plantedBudget } from "#planted.fixtures.ts"
import {
	type ConsumerFiles,
	consumerIn,
	type Layout,
	manifestOf,
	ran
} from "#runner/consumer.fixtures.ts"

/**
 * What the reuse property (reuse.test.ts) runs: a consumer package holding the library as a workspace link, in a git
 * repository with its lockfile, so its verdicts are keyed, whose one property `toolchain-test run` runs twice, one input
 * of its verdict's key changed between the runs, or none, or one input that is no part of it; or whose property observes
 * past its key, which no run answers from the cache; or whose property clones a database template on a cluster of the
 * consumer's own, the template's build reading a file; or whose property fails, which no run answers from the cache; or
 * whose second run's read changes while it runs, a third run following once the file reads as the first run read it.
 */

/**
 * What changes between a case's two runs: nothing; a module the property imports; a file of the toolchain no module
 * imports; the value of a variable the runner config gives its workers; the value of a variable it does not, which the
 * property reads and must find unset; TEST_SEED, set for the second run; nothing, or the file, of a property that reads
 * a fixture file at run time, of one whose child process reads it, of one that resolves a path (realpath, whose own
 * walk of the path is no act of the property's) and of one that reads a symbolic link's text; another checkout of the
 * repository running it second, its property resolving the checkout's own root; nothing, of a property that reads a
 * file's status, which no key holds; nothing, of a property that reads the kernel's identity (/proc/version), keyed by
 * its bytes, and of one that reads the machine's live state beside it (/proc/sys/kernel/hostname), which no key holds; nothing, or the file, of a property that clones a database template whose
 * build reads a file, the property reading nothing itself; and nothing, of one that does so and starts a Node child
 * that reads its member's socket directory, a path the member holds (its substrate's state), which no key holds and
 * which changes whenever the member starts; nothing, of a property that fails, whose failure keeps no pass; and a
 * file a property reads at run time, which its second run touches as it runs (TOUCHES), restored before a third run;
 * and nothing, of a property that makes and removes a link to a file it reads as it runs (RELINKS), as another
 * checkout's install of a shared store's file moves its status-change time and nothing it holds.
 */
const CHANGES = [
	"nothing",
	"a module it imports",
	"a file of the toolchain",
	"a variable its workers are given",
	"a variable its workers are not given",
	"TEST_SEED",
	"nothing, a file read at run time",
	"a file it reads at run time",
	"a file it reads at run time, touched as it ran, then restored",
	"nothing, a file it reads at run time, linked to as it ran",
	"nothing, a file its child process reads",
	"a file its child process reads",
	"nothing, a path resolved at run time",
	"a path it resolves at run time",
	"nothing, a link read at run time",
	"a link it reads at run time",
	"another checkout of it, its root resolved at run time",
	"nothing, a file's status read at run time",
	"nothing, the kernel's identity read at run time",
	"nothing, the machine's live state read at run time",
	"nothing, a file its template's build reads",
	"a file its template's build reads",
	"nothing, its child reads its member's socket directory",
	"nothing, a property that fails"
] as const

type Change = (typeof CHANGES)[number]

/** Every case: each change. */
export const changes = finite((source): Change => source.draw(element(CHANGES)))

/** The consumer's layout: the library linked, in a git repository with its lockfile and TypeScript, so it is keyed. */
const layout: Layout = { library: "link", git: true, lockfile: true, typescript: true }

/** The variable the consumer's runner config gives its workers, and one it does not. */
const GIVEN = "TOOLCHAIN_REUSE_GIVEN"

const UNGIVEN = "TOOLCHAIN_REUSE_UNGIVEN"

/** A check that observes nothing past its key, and finds the variable no worker is given unset. */
const PLAIN_CHECK = `() => (a) => (process.env["${UNGIVEN}"] === undefined && a + shared >= 0 ? Effect.void : Effect.die("a variable no worker is given reached one"))`

/** A check that reads a fixture file at run time, which its trace keys. */
const READS = `() => (a) => (readFileSync(new URL("./data.txt", import.meta.url), "utf8").length + a >= 0 ? Effect.void : Effect.die("never"))`

/** A check whose child process reads a fixture file, which the child's trace keys. */
const CHILD_READS = `() => (a) => (spawnSync("cat", [new URL("./data.txt", import.meta.url).pathname]).status === 0 && a >= 0 ? Effect.void : Effect.die("cat failed"))`

/**
 * A check that resolves `path` (from the property's module) at run time through realpath's callback form, which walks
 * the path with lstat, stat and readlink.
 */
const resolving = (path: string): string =>
	`() => (a) => Effect.asVoid(Effect.promise(() => new Promise((answer) => realpath(new URL("${path}", import.meta.url).pathname, (failure, to) => answer([failure, to, a])))))`

/** A check that resolves the link the link-reading check reads (POINTER). */
const RESOLVES = resolving("./pointer")

/** A check that resolves its checkout's root, which every checkout of the repository resolves alike. */
const RESOLVES_ROOT = resolving("..")

/** A check that reads a symbolic link's text at run time, the link pointing at a file in both runs. */
const READS_LINK = `() => (a) => (readlinkSync(new URL("./pointer", import.meta.url)).length + a >= 0 ? Effect.void : Effect.die("never"))`

/** A check that reads the kernel's identity at run time, as is-wsl does as it loads, which its trace keys by its bytes. */
const KERNEL = `() => (a) => (readFileSync("/proc/version", "utf8").length + a >= 0 ? Effect.void : Effect.die("never"))`

/**
 * A check that reads the machine's live state at run time, the kernel's host name, beside its identity, which no key
 * holds (a host name may be set at any time), though it reads alike across the case's runs.
 */
const LIVE = `() => (a) => (readFileSync("/proc/sys/kernel/hostname", "utf8").length + a >= 0 ? Effect.void : Effect.die("never"))`

/** A check that reads a file's status at run time, which no key holds (its times, its inode). */
const STATUS = `() => (a) => (statSync(new URL("./data.txt", import.meta.url)).size + a >= 0 ? Effect.void : Effect.die("never"))`

/**
 * A check that reads a marker file at run time and, while it reads `touch`, sets the marker's times to now (utimes,
 * which no guard sees, so the run observes nothing past its key), so its read of the marker changed while it ran.
 */
const TOUCHES = `() => (a) => (readFileSync(new URL("./marker.txt", import.meta.url), "utf8") === "touch\\n" ? utimesSync(new URL("./marker.txt", import.meta.url), new Date(), new Date()) : undefined, a >= 0 ? Effect.void : Effect.die("never"))`

/**
 * A check that reads a fixture file at run time, then makes and removes a hard link to it (linkSync, whose new name is
 * the property's own; unlinkSync, which no guard sees), as another checkout's install of a shared store's file does:
 * the file's status-change time moves while what it holds, its length and its modification time stay as the check
 * read them.
 */
const RELINKS = `() => (a) => (readFileSync(new URL("./data.txt", import.meta.url), "utf8").length, linkSync(new URL("./data.txt", import.meta.url), new URL("./data.link", import.meta.url)), unlinkSync(new URL("./data.link", import.meta.url)), a >= 0 ? Effect.void : Effect.die("never"))`

/** The marker TOUCHES reads, as a case writes it: `keep`, or `touch`. */
const markerOf = (text: "keep" | "touch"): Write => ({
	kind: "file",
	path: "test/marker.txt",
	text: `${text}\n`
})

/** A check that fails on every case. */
const FAILS = `() => () => Effect.die("it fails")`

/** Both runs' variables: the given one's and the ungiven one's first values. */
const FIRST: Readonly<Record<string, string>> = { [GIVEN]: "first", [UNGIVEN]: "first" }

/** What a case writes in the consumer, by a path from its root: a file's text, or a symbolic link to a target. */
type Write =
	| Readonly<{ kind: "file"; path: string; text: string }>
	| Readonly<{ kind: "link"; path: string; to: string }>

/**
 * The consumer's property: one whose check is a check's text (what it observes at run time), needing nothing; or one
 * that clones a database template of the consumer's own cluster (databaseProperty), its Node child reading its
 * member's socket directory or none.
 */
type ConsumerProperty =
	| Readonly<{ kind: "check"; check: string }>
	| Readonly<{ kind: "database"; child: "none" | "the member's socket directory" }>

/**
 * What a change is: the consumer's property and whether it passes, what is written before the first run and between
 * the runs, the second run's variables, the checkout the second run runs in: the first run's, or another of the same
 * repository, written alike; and, where the change makes a third run, what is written before it, in the second's
 * checkout under its variables.
 */
type Making = Readonly<{
	property: ConsumerProperty
	passes: boolean
	first: ReadonlyArray<Write>
	between: ReadonlyArray<Write>
	second: Readonly<Record<string, string>>
	checkout: "same" | "another"
	third: Option.Option<ReadonlyArray<Write>>
}>

/**
 * A change whose check is `check`, a passing one, `between` written between its runs, `second` the second run's
 * variables.
 */
const making = (
	check: string,
	between: ReadonlyArray<Write>,
	second: Readonly<Record<string, string>>
): Making => ({
	property: { kind: "check", check },
	passes: true,
	first: [],
	between,
	second,
	checkout: "same",
	third: Option.none()
})

/**
 * A change of the property that clones a template whose build reads a file, its Node child `child`, `between` written
 * between its runs.
 */
const databaseMaking = (
	between: ReadonlyArray<Write>,
	child: "none" | "the member's socket directory"
): Making => ({
	property: { kind: "database", child },
	passes: true,
	first: [],
	between,
	second: FIRST,
	checkout: "same",
	third: Option.none()
})

/** The remote every checkout of the consumer names, so its checkouts are one repository's and share its verdicts. */
const REMOTE = "https://consumer.invalid/consumer.git"

/** The link the link-reading check reads, written before its first run. */
const POINTER: Write = { kind: "link", path: "test/pointer", to: "data.txt" }

/** Each change as it is made. */
const MAKINGS: Readonly<Record<Change, Making>> = {
	nothing: making(PLAIN_CHECK, [], FIRST),
	"a module it imports": making(
		PLAIN_CHECK,
		[{ kind: "file", path: "test/shared.ts", text: "export const shared = 2\n" }],
		FIRST
	),
	"a file of the toolchain": making(
		PLAIN_CHECK,
		[{ kind: "file", path: "vendor/testing/src/unloaded.txt", text: "no module loads this\n" }],
		FIRST
	),
	"a variable its workers are given": making(PLAIN_CHECK, [], { ...FIRST, [GIVEN]: "second" }),
	"a variable its workers are not given": making(PLAIN_CHECK, [], {
		...FIRST,
		[UNGIVEN]: "second"
	}),
	TEST_SEED: making(PLAIN_CHECK, [], { ...FIRST, TEST_SEED: "7" }),
	"nothing, a file read at run time": making(READS, [], FIRST),
	"nothing, a file it reads at run time, linked to as it ran": making(RELINKS, [], FIRST),
	"a file it reads at run time": making(
		READS,
		[{ kind: "file", path: "test/data.txt", text: "other data\n" }],
		FIRST
	),
	"a file it reads at run time, touched as it ran, then restored": {
		...making(TOUCHES, [markerOf("touch")], FIRST),
		first: [markerOf("keep")],
		third: Option.some([markerOf("keep")])
	},
	"nothing, a file its child process reads": making(CHILD_READS, [], FIRST),
	"a file its child process reads": making(
		CHILD_READS,
		[{ kind: "file", path: "test/data.txt", text: "other data\n" }],
		FIRST
	),
	"nothing, a path resolved at run time": { ...making(RESOLVES, [], FIRST), first: [POINTER] },
	"a path it resolves at run time": {
		...making(RESOLVES, [{ kind: "link", path: "test/pointer", to: "shared.ts" }], FIRST),
		first: [POINTER]
	},
	"nothing, a link read at run time": { ...making(READS_LINK, [], FIRST), first: [POINTER] },
	"a link it reads at run time": {
		...making(READS_LINK, [{ kind: "link", path: "test/pointer", to: "shared.ts" }], FIRST),
		first: [POINTER]
	},
	"another checkout of it, its root resolved at run time": {
		...making(RESOLVES_ROOT, [], FIRST),
		checkout: "another"
	},
	"nothing, a file's status read at run time": making(STATUS, [], FIRST),
	"nothing, the kernel's identity read at run time": making(KERNEL, [], FIRST),
	"nothing, the machine's live state read at run time": making(LIVE, [], FIRST),
	"nothing, a file its template's build reads": databaseMaking([], "none"),
	"a file its template's build reads": databaseMaking(
		[{ kind: "file", path: "test/schema.sql", text: "CREATE TABLE other ()\n" }],
		"none"
	),
	"nothing, its child reads its member's socket directory": databaseMaking(
		[],
		"the member's socket directory"
	),
	"nothing, a property that fails": { ...making(FAILS, [], FIRST), passes: false }
}

/** Writes `write` in the consumer at `consumer`, a link replacing whatever its path held. */
const written = (consumer: string, write: Write) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = `${consumer}/${write.path}`
		switch (write.kind) {
			case "file":
				return yield* fs.writeFileString(path, write.text)
			case "link":
				yield* fs.remove(path, { force: true })
				return yield* fs.symlink(write.to, path)
		}
	})

/** How a consumer's cluster is reached: over its socket alone, or over TLS at localhost too, its member's port claimed from `from`. */
type ConsumerNetwork = Readonly<{ kind: "socket" }> | Readonly<{ kind: "tls"; from: number }>

/** `network` as the consumer's pg.config.ts states it. */
const networkText = (network: ConsumerNetwork): string =>
	network.kind === "tls" ? `{ kind: "tls", from: ${network.from} }` : `{ kind: "socket" }`

/**
 * The consumer's cluster of its own, under the case cluster's unit name `unit` (pg/settle.fixtures.ts caseUnit): one
 * member, in memory (the workbench's memory list names `tcs-*`), reached as `network` states: over its socket alone,
 * claiming no port, or over TLS, its clients' sessions connecting to its port at localhost.
 */
export const clusterConfigOf = (unit: string, network: ConsumerNetwork): string =>
	`import { localCluster } from "@bjornpagen/testing/pg"\n\nexport default localCluster({ unit: "${unit}", network: ${networkText(network)}, owner: "toolchain_reuse", template: "toolchain_reuse_template", extensions: [], preload: [], ownerParameters: [], durability: "throwaway", sizing: { kind: "workers", family: { kind: "one" }, connections: { kind: "capacity", backendBytes: 37_301_248 }, replication: { kind: "default" }, sharedBuffers: { kind: "default" }, locks: { kind: "default" }, predicateLocks: { kind: "perBackend" } } })\n`

/**
 * The property that clones a template of the consumer's cluster whose build reads test/schema.sql, a file no module
 * loads, and queries its clone over a session of its own (the owner's, as the consumer's own code reaches its cluster),
 * no session of the runner's: a connection to one of the run's own members, which the guard keys by the PostgreSQL
 * serving it. The property reads nothing itself, so what its verdict rests on of the file is its template's build's. With
 * a child, it starts a Node child that lists its clone's member's socket directory, which the member holds (its
 * substrate's state, runner/observe.ts guardServers).
 */
const databaseProperty = (child: "none" | "the member's socket directory"): string =>
	`import { readFileSync } from "node:fs"\nimport { spawnSync } from "node:child_process"\nimport { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { pgOwnerSession } from "@bjornpagen/testing/pg-session"\nimport { property } from "@bjornpagen/testing/property"\nimport { Database, Template } from "@bjornpagen/testing/resources"\n\nconst schema = Template.database({ declaredIn: import.meta, name: "schema", content: {}, from: Template.cluster, budget: ${String(plantedBudget)}, build: () => Effect.sync(() => readFileSync(new URL("./schema.sql", import.meta.url), "utf8")) })\n\nexport const reused = property.explore(int(0, 9), {\n\tneeds: { db: Database.fresh(schema) },\n\tsituations: [],\n\tcheck: ({ db }) => (a) => Effect.scoped(Effect.gen(function* () {\n\t\tconst clone = yield* db\n\t\tconst session = yield* pgOwnerSession("reused")(clone.member, clone.name)\n\t\tconst rows = yield* session.query("SELECT $1::int4 + 0", [String(a)])\n${child === "none" ? "" : '\t\tconst listed = spawnSync(process.execPath, ["-e", "process.getBuiltinModule(\\"node:fs\\").readdirSync(process.argv[1])", clone.member.socket])\n\t\tif (listed.status !== 0) { return yield* Effect.die("the child failed") }\n'}\t\treturn rows.length === 1 ? undefined : yield* Effect.die("not one row")\n\t})),\n\toracle: { kind: "specification", name: "a clone answers a query of its own" },\n\tkept: [],\n\tkills: []\n})\n`

/**
 * The CPU a run of the plain consumer (PLAIN_CONFIG) may spend beyond its workers' starts and readyings
 * (runner/config.ts RunBudget run).
 * @limitKind measured
 * @owner the testing library's fixtures
 * @unit milliseconds of CPU, the run's parent's outside its run needs' opens and its cases', their children's and
 *   backends' among it (runner/usage.ts UsageReport run)
 * @scope each `toolchain-test run` of the reuse property's plain consumer, and of the discovery property's
 *   (discovery.fixtures.ts) and the owners properties' (owners.fixtures.ts), whose modules import as its does
 * @evidence ~/.cache/metis/METIS-DBOPT/runs/budget/3b/dbopt-3b-measure.jsonl in lane METIS-DBOPT's tree: one line per
 *   runPackage of any runner config during a whole run of the testing package (instrument3b.patch.py over runner/run.ts,
 *   read by budget-measure3b.py, beside it), each with its config's placeholder budget and its report's parts
 * @observed 2026-11-27 13:30 to 14:42 UTC
 * @environment cassowary, Ubuntu 26.04 (Linux 7.0.0-1018-aws) on AWS Graviton3, 64 arm64 CPUs, 247 GiB, load 340 to
 *   480 from other sessions; Node 26.13.1; the toolchain at 24300eac with the change that states this budget
 * @workload every property of the testing package, 284, at 4 workers (CPUQuota 800%), none answered from a verdict
 *   cache (a fresh XDG_CACHE_HOME); each run of this config one the properties make in a consumer of their own
 * @result 25 runs of it, median 2,186 ms, most 5,088 ms
 * @decision twice the most, 10,177 ms, rounded up to the millisecond
 * @revalidate a change to the consumer's property or template, to the runner's own work in a run, or another machine
 */
export const REUSE_PLAIN_RUN_BUDGET = 10_177

/**
 * The most modules one import of a property's module may load on a worker of a run of the plain consumer
 * (PLAIN_CONFIG; runner/config.ts RunBudget modules).
 * @limitKind measured
 * @owner the testing library's fixtures
 * @unit modules, a test module's import on a worker: itself and every module it reaches but Node's builtins
 *   (runner/usage.ts PropertyUsage modules, runner/resolutions.ts modulesLoadedBy)
 * @scope each import of a test module on a worker of the reuse property's plain consumer, and of the discovery
 *   property's (discovery.fixtures.ts) and the owners properties' (owners.fixtures.ts)
 * @evidence ~/.cache/toolchain/N-TC-RUNNER-tmp/modules-2026-12-09.jsonl in lane N-TC-RUNNER's tree: one line per package or
 *   consumer, what measure.mjs beside it printed, every test module its config includes imported in one Node process
 *   under runner/resolutions.ts's hooks and the modules each import loads (modulesLoadedBy) counted; the consumer's test
 *   modules (mcons/ beside it) its own, the library and effect resolved as its layout resolves them
 * @observed 2026-12-09 07:58 UTC
 * @environment metis-box, Ubuntu 26.04.1 (Linux 7.0.0-1021-aws) on AWS Graviton (Neoverse-V3), 64 arm64 CPUs, 494 GiB;
 *   Node 26.13.1; the toolchain at b023cb36 with the change that states this budget (a count, the same at any load)
 * @workload the plain consumer's test module (propertyFilesOf's check), its imports the case's own, imported once
 * @result 306, effect's, the library's gen and property entries' and its shared.ts among them
 * @decision twice it, 612
 * @revalidate a change to the consumer's test modules, or to what the library's entries they import import
 */
export const REUSE_PLAIN_IMPORT_BUDGET = 612

/**
 * The CPU a run of the database consumer (DATABASE_CONFIG) may spend beyond its workers' starts and readyings, its
 * cases' backends' among it (runner/config.ts RunBudget run).
 * @limitKind measured
 * @owner the testing library's fixtures
 * @unit milliseconds of CPU, the run's parent's outside its run needs' opens and its cases', their children's and
 *   backends' among it (runner/usage.ts UsageReport run)
 * @scope each `toolchain-test run` of the reuse property's database consumer
 * @evidence ~/.cache/metis/METIS-DBOPT/runs/budget/3b/dbopt-3b-measure.jsonl in lane METIS-DBOPT's tree: one line per
 *   runPackage of any runner config during a whole run of the testing package (instrument3b.patch.py over runner/run.ts,
 *   read by budget-measure3b.py, beside it), each with its config's placeholder budget and its report's parts
 * @observed 2026-11-27 13:30 to 14:42 UTC
 * @environment cassowary, Ubuntu 26.04 (Linux 7.0.0-1018-aws) on AWS Graviton3, 64 arm64 CPUs, 247 GiB, load 340 to
 *   480 from other sessions; Node 26.13.1; the toolchain at 24300eac with the change that states this budget
 * @workload every property of the testing package, 284, at 4 workers (CPUQuota 800%), none answered from a verdict
 *   cache (a fresh XDG_CACHE_HOME); each run of this config one the properties make in a consumer of their own
 * @result 4 runs of it, median 23,530 ms, most 58,039 ms
 * @decision twice the most, 116,078 ms
 * @revalidate a change to the consumer's property or template, to the runner's own work in a run, or another machine
 */
const REUSE_DATABASE_RUN_BUDGET = 116_078

/**
 * The most modules one import of a property's module may load on a worker of a run of the database consumer
 * (DATABASE_CONFIG; runner/config.ts RunBudget modules).
 * @limitKind measured
 * @owner the testing library's fixtures
 * @unit modules, a test module's import on a worker: itself and every module it reaches but Node's builtins
 *   (runner/usage.ts PropertyUsage modules, runner/resolutions.ts modulesLoadedBy)
 * @scope each import of a test module on a worker of the reuse property's database consumer
 * @evidence ~/.cache/toolchain/N-TC-RUNNER-tmp/modules-2026-12-09.jsonl in lane N-TC-RUNNER's tree: one line per package or
 *   consumer, what measure.mjs beside it printed, every test module its config includes imported in one Node process
 *   under runner/resolutions.ts's hooks and the modules each import loads (modulesLoadedBy) counted; the consumer's test
 *   modules (mcons/ beside it) its own, the library and effect resolved as its layout resolves them
 * @observed 2026-12-09 07:58 UTC
 * @environment metis-box, Ubuntu 26.04.1 (Linux 7.0.0-1021-aws) on AWS Graviton (Neoverse-V3), 64 arm64 CPUs, 494 GiB;
 *   Node 26.13.1; the toolchain at b023cb36 with the change that states this budget (a count, the same at any load)
 * @workload the database consumer's test module (databaseProperty), its imports the case's own, imported once
 * @result 370, effect's and the library's gen, pg-session, property and resources entries' among them
 * @decision twice it, 740
 * @revalidate a change to the consumer's test modules, or to what the library's entries they import import
 */
const REUSE_DATABASE_IMPORT_BUDGET = 740

/** The runner config of a consumer whose property needs nothing: its include, and GIVEN given its workers. */
export const PLAIN_CONFIG = `import { defineRunner, noMutation } from "@bjornpagen/testing/runner"\nimport { Layer } from "effect"\n\nexport default defineRunner({ budget: { run: ${String(REUSE_PLAIN_RUN_BUDGET)}, modules: ${String(REUSE_PLAIN_IMPORT_BUDGET)} }, include: ["test/*.test.ts"], smallStack: [], conditions: [], environment: ["${GIVEN}"], layer: Layer.empty, mutation: noMutation })\n`

/** The runner config of a consumer with a cluster of its own (pg.config.ts): its databases under `r_`. */
const DATABASE_CONFIG = `import { defineRunner, noMutation } from "@bjornpagen/testing/runner"\nimport { pgOwnerSession, pgSuperuserSession } from "@bjornpagen/testing/pg-session"\nimport { DatabasePrefix, pgClusterLayer } from "@bjornpagen/testing/resources"\nimport cluster from "./pg.config.ts"\n\nexport default defineRunner({ budget: { run: ${String(REUSE_DATABASE_RUN_BUDGET)}, modules: ${String(REUSE_DATABASE_IMPORT_BUDGET)} }, include: ["test/*.test.ts"], smallStack: [], conditions: [], environment: ["${GIVEN}"], layer: pgClusterLayer({ prefix: DatabasePrefix("r_"), cluster, connect: pgOwnerSession("reuse"), superuser: pgSuperuserSession("reuse superuser") }), mutation: noMutation })\n`

/**
 * What the consumer's property needs before its first run, in the consumer at `consumer` with the case's variables
 * `env`: nothing, or its cluster's family settled (`toolchain-pg settle`, at the runs' width, as unitIn runs it), since
 * a run reads its family's state and settles only its own member.
 */
type Before = (
	consumer: string,
	env: Readonly<Record<string, string>>
) => Effect.Effect<void, string, ChildProcessSpawner.ChildProcessSpawner>

/**
 * The files of the consumer's property and what it runs under, and what it needs before its first run (Before): a
 * check's property and the plain runner config, needing nothing; or the database property (databaseProperty), the
 * runner config over a cluster of the consumer's own and its pg.config.ts, under a case cluster's unit name held for the
 * case (pg/settle.fixtures.ts caseUnit) and removed at its end, since the consumer's runs make it in processes of their
 * own, its family settled first.
 */
/**
 * The consumer's property as a case writes and runs it: its files, what it needs before its first run (Before), and what
 * its cluster left in the account's states home once its runs ended (Reused's `left`).
 */
type Consumer = Readonly<{
	files: ConsumerFiles
	before: Before
	left: Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem>
}>

const propertyFilesOf = (
	property: ConsumerProperty
): Effect.Effect<
	Consumer,
	never,
	FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> => {
	switch (property.kind) {
		case "check":
			return Effect.succeed<Consumer>({
				files: [
					["test.config.ts", PLAIN_CONFIG],
					[
						"test/reused.test.ts",
						`import { linkSync, readFileSync, readlinkSync, realpath, statSync, unlinkSync, utimesSync } from "node:fs"\nimport { spawnSync } from "node:child_process"\nimport { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\nimport { shared } from "./shared.ts"\n\nexport const reused = property.explore(int(0, 9), {\n\tneeds: {},\n\tsituations: [],\n\tcheck: ${property.check},\n\toracle: { kind: "specification", name: "never fails" },\n\tkept: [],\n\tkills: []\n})\n`
					]
				],
				before: () => Effect.void,
				left: Effect.succeed([])
			})
		case "database":
			return Effect.gen(function* () {
				const unit = yield* caseUnit("tcs")
				yield* unitRemovedAtEnd(unit)
				const from = yield* freePorts(1)
				const files: ConsumerFiles = [
					["test.config.ts", DATABASE_CONFIG],
					["test/reused.test.ts", databaseProperty(property.child)],
					["pg.config.ts", clusterConfigOf(unit, { kind: "tls", from })]
				]
				const before: Before = (consumer, env) =>
					unitIn(consumer, env, "pg/cli.ts", ["settle"]).pipe(
						Effect.orDie,
						Effect.flatMap(([exitCode, stdout, stderr]) =>
							exitCode === 0
								? Effect.void
								: Effect.fail(`toolchain-pg settle exited ${String(exitCode)}: ${stdout}${stderr}`)
						)
					)
				return { files, before, left: accountStatesOf(unit) }
			})
	}
}

/**
 * The consumer's files: its manifest, the module its property imports, a fixture, the file a template's build reads,
 * and its property's (propertyFilesOf).
 */
const filesOf = (property: ConsumerProperty) =>
	Effect.map(propertyFilesOf(property), (own): Consumer => ({
		files: [
			["package.json", manifestOf(layout)],
			["test/shared.ts", "export const shared = 1\n"],
			["test/data.txt", "data\n"],
			["test/schema.sql", "CREATE TABLE one ()\n"],
			...own.files
		],
		before: own.before,
		left: own.left
	}))

/** A run's summary: whether it passed, and how many properties it answered cached and ran. */
export type Summary = Readonly<{ passed: boolean; cached: number; ran: number }>

/**
 * How the second run went, as the check compares it: its summary, what the case's cluster left in the account's states
 * home (pg/settle.fixtures.ts accountStatesOf) once its runs ended (none, since every settle of a family keeps its state
 * in the family's own states home, the case's), the exit code of `toolchain-test verified` against the empty tree just
 * before it ran (verifiedIn), and the third run's summary, none where the change makes no third run.
 */
type Reused = Summary &
	Readonly<{
		left: ReadonlyArray<string>
		verified: number
		third: Option.Option<Summary>
	}>

/** The summary line a run ends on: `<n> properties: <c> cached, <r> run (...)`, `1 property: ...` for one. */
const SUMMARY = regex("([0-9]+) propert(?:y|ies): ([0-9]+) cached, ([0-9]+) run")

/**
 * The library's entry `entry` run with `args` in the consumer at `directory`, git looking no higher, its CPU allowance
 * two CPUs (one worker), and the variables `env` names added (the case's cache and states homes among them, so its
 * verdicts and its cluster's family state are the case's own): its exit code and what it printed. It runs as a transient
 * unit of systemd's (`systemd-run --user --wait --pipe`), no descendant of this process, so the guard of the worker that
 * runs this case (runner/observe.ts) traces none of it, and the consumer's own workers trace their children as a lane's
 * do: a process has one tracer. Since its work is no process this one can read, the case declares its wait on it
 * (live.ts waitingOn), so the case's guard judges the consumer's run by the waited leg, never by a stall of a tree it
 * leaves idle.
 */
export const unitIn = (
	directory: string,
	env: Readonly<Record<string, string>>,
	entry: string,
	args: ReadonlyArray<string>
) =>
	ran(
		directory,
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
			`vendor/testing/src/${entry}`,
			...args
		],
		{}
	).pipe(waitingOn(`a consumer's ${entry} in a unit of its own`))

/** `toolchain-test run` in the consumer at `directory` (unitIn): its summary, or none when it printed none. */
export const runIn = (directory: string, env: Readonly<Record<string, string>>) =>
	Effect.map(unitIn(directory, env, "runner/cli-entry.ts", ["run"]), ([exitCode, stdout]) =>
		Option.map(Option.fromNullishOr(SUMMARY.exec(stdout)), (found): Summary => ({
			passed: exitCode === 0,
			cached: Number(found[2]),
			ran: Number(found[3])
		}))
	)

/** The empty tree, which every git repository names: a landing weighed against it changed every file it holds. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

/**
 * `toolchain-test verified` against the empty tree in the consumer at `directory` (unitIn), so the landing touches its
 * one property, whatever changed: its exit code, 0 exactly when a pass stands for the property at what lands, the pass a
 * run would answer it with.
 */
const verifiedIn = (directory: string, env: Readonly<Record<string, string>>) =>
	Effect.map(
		unitIn(directory, env, "runner/cli-entry.ts", ["verified", EMPTY_TREE]),
		([exitCode]) => exitCode
	)

/**
 * Writes the consumer for `change` into `directory` from the checkout whose testing package is at `library`
 * (Checkout.dir, so a kill's mutant is in it), runs `toolchain-test run` there, makes the change, asks
 * `toolchain-test verified` whether the property lands verified (verifiedIn), and runs it again, and a third time where
 * the change makes a third run, what it writes written first; gives how the second run went, and the third's summary.
 */
export const reusedOf = (directory: string, library: string, change: Change) =>
	Effect.scoped(
		Effect.gen(function* () {
			const homes = { XDG_CACHE_HOME: `${directory}/cache`, XDG_STATE_HOME: `${directory}/state` }
			const made = MAKINGS[change]
			const { files, before, left } = yield* filesOf(made.property)
			const checkoutAt = (consumer: string) =>
				Effect.gen(function* () {
					yield* consumerIn(consumer, layout, library, files)
					yield* ran(consumer, "git", ["remote", "add", "origin", REMOTE], {})
					yield* Effect.forEach(made.first, (write) => written(consumer, write), { discard: true })
					return consumer
				})
			const first = yield* checkoutAt(`${directory}/consumer`)
			yield* Effect.orDie(before(first, { ...homes, ...FIRST }))
			yield* runIn(first, { ...homes, ...FIRST })
			const second = made.checkout === "same" ? first : yield* checkoutAt(`${directory}/another`)
			yield* Effect.forEach(made.between, (write) => written(second, write), { discard: true })
			const verified = yield* verifiedIn(second, { ...homes, ...made.second })
			const outcome = yield* runIn(second, { ...homes, ...made.second })
			const third = yield* Option.match(made.third, {
				onNone: () => Effect.succeedNone,
				onSome: (writes) =>
					Effect.andThen(
						Effect.forEach(writes, (write) => written(second, write), { discard: true }),
						runIn(second, { ...homes, ...made.second })
					)
			})
			const leftThere = yield* left
			return Option.map(outcome, (run): Reused => ({ ...run, left: leftThere, verified, third }))
		})
	)

/**
 * Whether the second run answers its one property from the cache, by the specification: exactly when nothing its key
 * or its trace holds changed (nothing, or a variable no worker is given, a file it, its child or its template's build
 * reads, a path it resolves or a link it reads unchanged, another checkout of the repository, a child's read of what its
 * member holds, which no key holds, the kernel's identity, keyed by its bytes), the property observes nothing past both
 * (a file's status, the machine's live state), and it passed: a
 * failure keeps no pass.
 */
const ANSWERED: Readonly<Record<Change, boolean>> = {
	nothing: true,
	"a module it imports": false,
	"a file of the toolchain": false,
	"a variable its workers are given": false,
	"a variable its workers are not given": true,
	TEST_SEED: false,
	"nothing, a file read at run time": true,
	"a file it reads at run time": false,
	"a file it reads at run time, touched as it ran, then restored": false,
	"nothing, a file it reads at run time, linked to as it ran": true,
	"nothing, a file its child process reads": true,
	"a file its child process reads": false,
	"nothing, a path resolved at run time": true,
	"a path it resolves at run time": false,
	"nothing, a link read at run time": true,
	"a link it reads at run time": false,
	"another checkout of it, its root resolved at run time": true,
	"nothing, a file's status read at run time": false,
	"nothing, the kernel's identity read at run time": true,
	"nothing, the machine's live state read at run time": false,
	"nothing, a file its template's build reads": true,
	"a file its template's build reads": false,
	"nothing, its child reads its member's socket directory": true,
	"nothing, a property that fails": false
}

/**
 * Whether `toolchain-test verified` lets the property land before the second run, by the specification: exactly when
 * the pass the second run would answer it with stands (ANSWERED), its trace read with its record, under the seed its
 * key derives, since the gate weighs a landing's own stream and never TEST_SEED's.
 */
const VERIFIED: Readonly<Record<Change, boolean>> = { ...ANSWERED, TEST_SEED: true }

/**
 * How the second run must go: it passes exactly when its property does (Making's passes), and answers its property from
 * the cache or runs it (ANSWERED); the gate before it lets the property land or refuses it (VERIFIED); and a third run,
 * where the change makes one, passes, answering its property from the first run's pass: the second's trace read a file
 * that changed while it ran, so that run kept nothing under its key, and the file reads again as the first run read it.
 */
export const expectedOf = (change: Change): Option.Option<Reused> =>
	Option.some({
		passed: MAKINGS[change].passes,
		cached: ANSWERED[change] ? 1 : 0,
		ran: ANSWERED[change] ? 0 : 1,
		left: [],
		verified: VERIFIED[change] ? 0 : 1,
		third: Option.map(MAKINGS[change].third, (): Summary => ({ passed: true, cached: 1, ran: 0 }))
	})
