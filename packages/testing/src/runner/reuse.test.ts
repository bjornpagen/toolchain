/**
 * `toolchain-test run` answers a property from the verdict cache exactly when nothing its verdict can observe changed:
 * of a consumer's one property run twice, the second run answers it cached when nothing changed between them, or only a
 * variable no worker is given (which the property finds unset); it runs it again when a module it imports, a file of
 * the toolchain no module imports, a variable the runner config gives its workers, or TEST_SEED changed; a property
 * that reads a fixture file at run time, or whose child process reads it, resolves a path or reads a link, is answered
 * cached while what it read stands as it read it and runs again once it changed (runner/traces.ts), a link made to it
 * and removed as it ran (another checkout's install of a shared store's file) changing nothing it read, and a run whose
 * read changed while it ran keeps nothing under its key, so a third run, the file read as the first run read it, answers from the first's
 * pass; another checkout of the repository answers from the first's verdicts, its property resolving its own root; one
 * that reads a file's status,
 * which no key holds, runs every time, as one that reads the machine's live state (/proc/sys/kernel/hostname, beside the identity) does, while one that
 * reads the kernel's identity (/proc/version, as is-wsl does as it loads) is answered cached, keyed by its bytes (runner/observe.ts), as one that fails does, its failure keeping no pass; and one
 * that clones a database template on a cluster of the consumer's own, whose build reads a file, is answered cached
 * while the file stands and runs again once it changed, its connections to its own member keyed by the PostgreSQL
 * serving it, and its family's state kept in the case's own states home, none of it in the account's; and one that does
 * so and starts a Node child that reads its member's socket directory, which the member holds (the substrate's state,
 * no key's), is answered cached. Before each second run, `toolchain-test verified` lets the property land exactly when
 * that run would answer it from the cache (under its key's own seed, never TEST_SEED's): the gate reads a pass with its
 * trace, so a pass whose fixture, child's read, link or template's build file changed lands nothing. Each case writes
 * the consumer from the checkout's own library (Checkout.dir, so a kill's mutant is in it) and runs the runner's own
 * entry in a child process, on one worker. Oracle: the specification, stated per case (reuse.fixtures.ts expectedOf).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { changes, expectedOf, reusedOf } from "#runner/reuse.fixtures.ts"

export const aRunAnswersFromItsKeyAlone = property.exhaust(changes, {
	box: "a consumer's property run twice, nothing changed between, or a module it imports, a toolchain file no module imports, a variable its workers are given, one they are not, or TEST_SEED; a property that reads a fixture, or whose child reads it, the fixture changed or not, linked to as it ran, or touched while its second run ran and restored before a third; one that resolves a link or reads it, the link changed or not; another checkout's run of one that resolves its root; one that reads a file's status; one that reads the kernel's identity, and one the machine's live state; one that clones a template of its own cluster whose build reads a file, the file changed or not; one that does so and whose child reads its member's socket directory; and one that fails",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(change) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const second = yield* reusedOf(scratch, library, change)
				assert.deepEqual(second, expectedOf(change))
			}),
	oracle: {
		kind: "specification",
		name: "a run answers a property from the cache exactly when nothing its key or its trace holds changed and it observed nothing past both, and it passed, and the gate lets it land exactly then; a run whose trace changed while it ran keeps nothing; a variable no worker is given never reaches one"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/intercept.ts",
			original: "\tif (KERNEL_IDENTITY.has(path)) {\n\t\treturn false\n\t}\n",
			replacement: "",
			why: "The kernel's identity is the machine's live state, so every property of a worker that loaded is-wsl (playwright-core bundles it, and it reads /proc/version as it loads) is never cached: metis's mastery-qti and form-kit, 131 properties run at every gate; the property that reads /proc/version is not answered, and the property fails."
		},
		{
			file: "packages/testing/src/runner/intercept.ts",
			original: 'const LIVE: ReadonlySet<string> = new Set(["/proc", "/sys", "/dev"])\n',
			replacement: 'const LIVE: ReadonlySet<string> = new Set(["/sys", "/dev"])\n',
			why: "/proc is a program's input like any file's bytes, so a property that reads the kernel's host name, which may be set at any time, is answered from the cache; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "\tstands: standsAt(weighing, lookup, one)\n",
			replacement: "\tstands: weighing.cache.passed(one.key)\n",
			why: "The gate reads a pass's record without its trace, so a property whose fixture, child's read, link or template's build file changed since its pass lands with no verdict at what lands, as grizzle's database properties would through a PostgreSQL upgrade; the property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\t\t\t([worker, upTo]): WorkerReads => ({ reads: worker.traces, upTo })\n",
			replacement: "\t\t\t\t\t\t([worker]): WorkerReads => ({ reads: worker.traces, upTo: 0 })\n",
			why: "A pass keeps no trace of what it read, so a property that reads a fixture at run time is answered from the cache after the fixture changed; the property fails."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "\t\t\tfor (const one of acts.reads) {\n",
			replacement: "\t\t\tfor (const one of acts.reads.slice(0, 0)) {\n",
			why: "A child's reads are kept from its property's trace, so a property whose child reads a fixture is answered from the cache after the fixture changed; the property fails."
		},
		{
			file: "packages/testing/src/runner/grounds.ts",
			original: "\tconst toolchain = yield* toolchainDigest\n",
			replacement: "\tconst toolchain = yield* contentHashOf(new Uint8Array())\n",
			why: "The key holds no digest of the toolchain, so a run of a toolchain moved since answers from a verdict an older toolchain judged; the property fails."
		},
		{
			file: "packages/testing/src/runner/grounds.ts",
			original: "\t\t\tconst environment = yield* environmentDigestOf(config)\n",
			replacement: "\t\t\tconst environment = toolchain\n",
			why: "The key holds no digest of its workers' environment, so a run whose workers are given another value answers from a verdict judged under the first; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original:
				'\t\tconst seed = seeding.kind === "given" ? seeding.seed : yield* derivedSeedOf(core)\n',
			replacement: "\t\tconst seed = yield* derivedSeedOf(core)\n",
			why: "A key ignores TEST_SEED, so a run told to draw another rotating stream answers from the verdict of the key's own; the property fails."
		},
		{
			file: "packages/testing/src/runner/run.ts",
			original: "\tverdictPassed(ran.verdict) && Option.isNone(ran.observed.unclean)\n",
			replacement: "\tverdictPassed(ran.verdict)\n",
			why: "A property that observed past its key is kept as a pass, so a run answers from the cache a property that reads a file's status, which no key holds; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original: `\t\t\t\t\t\t\t\tonSome: (path) =>\n\t\t\t\t\t\t\t\t\tConsole.log(\n\t\t\t\t\t\t\t\t\t\t\`\${each.one.found.id}: its pass is not kept, since \${path}, which its trace reads, changed while it ran; what its key held stands\`\n\t\t\t\t\t\t\t\t\t)\n`,
			replacement:
				'\t\t\t\t\t\t\t\tonSome: () =>\n\t\t\t\t\t\t\t\t\tEffect.andThen(weighing.cache.record(each.one.key, "failed"), tracesRemoved(each.record))\n',
			why: "A pass whose trace read a file that changed while it ran is recorded as a failure and its key's traces removed, the first run's among them, so the third run, the file reading as the first run read it, runs the property again; the property fails."
		},
		{
			file: "packages/testing/src/runner/protocol.ts",
			original: "\treplayed: true,\n\tfailed: false\n",
			replacement: "\treplayed: true,\n\tfailed: true\n",
			why: "A failed search is a pass, so its property's verdict is kept as one and the second run answers from the cache a property that fails; the property fails."
		},
		{
			file: "packages/testing/src/runner/intercept.ts",
			original:
				'export const FS_ACTS: ReadonlyArray<readonly [name: string, act: Act]> = [\n\t["readFile", "reads"],\n',
			replacement: "export const FS_ACTS: ReadonlyArray<readonly [name: string, act: Act]> = [\n",
			why: "The guard neither traces nor sees node:fs's readFile, so a property that reads a fixture at run time is answered from the cache after the fixture changed; the property fails."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: '\tfor (const call of ["spawnSync", "execFileSync"] as const) {\n',
			replacement: '\tfor (const call of ["execFileSync"] as const) {\n',
			why: "The guard neither traces nor sees spawnSync, so a property whose child reads a fixture is answered from the cache after the fixture changed; the property fails."
		},
		{
			file: "packages/testing/src/resources/cluster.ts",
			original: "\t\t\t\t\t\t\t\t\t\t\t\t\t\taddresses: serverAddressesOf(member),\n",
			replacement: "\t\t\t\t\t\t\t\t\t\t\t\t\t\taddresses: [],\n",
			why: "The guard is told none of the run's own members, so a property's connection to its own cluster is an observation past every key, and a database property runs every time; the property whose template's build file stands is not answered, and the property fails."
		},
		{
			file: "packages/testing/src/resources/cluster.ts",
			original: "\t\t\t\t\t\t\t\t\t\t\t\t\t\tholds: heldPathsOf(member)\n",
			replacement: "\t\t\t\t\t\t\t\t\t\t\t\t\t\tholds: []\n",
			why: "The guard is told no path the run's own members hold, so a child's read of its member's socket directory is keyed, a directory that changes whenever the member starts, as each run starts it: the property whose child reads it is never answered (grizzle's exitsOnceItsScopesClose, 2026-11-26), and the property fails."
		},
		{
			file: "packages/testing/src/resources/template.ts",
			original: "\t\t\t.pipe(Effect.scoped, collectedOf)\n",
			replacement: "\t\t\t.pipe(Effect.scoped, asInfrastructure, collectedOf)\n",
			why: "A template's build is the runner's own work, so nothing it reads reaches its template or the trace of the property that built it; the property is answered after the file its template's build reads changed, and the property fails."
		},
		{
			file: "packages/testing/src/pg/settle.ts",
			original:
				'\tXDG_STATE_HOME: process.getBuiltinModule("node:path").dirname(family.homes.states)\n',
			replacement: "",
			why: "A settle unit takes the manager's environment for its states home, the account's, so a run whose states home is its own has its family's state written outside it: the consumer's run finds its family unsettled and its settle's state is left in the account's states home; the property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\tenv: childEnvironmentOf(spec.env, compilingFor(of)),\n",
			replacement:
				"\t\t\t\tenv: { ...process.env, ...childEnvironmentOf(spec.env, compilingFor(of)) },\n",
			why: "A worker is given the runner's whole environment, so a variable no key holds reaches the property; the property fails."
		}
	]
})
