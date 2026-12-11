import { findPackageJSON } from "node:module"
import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	type PlatformError,
	Record as Rec,
	Schema,
	Stream,
	String as Str
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { boolean, element, type FiniteSpace, finite } from "#gen.ts"
import type { RunBudget } from "#runner/config.ts"

/**
 * Consumer packages for consumer.test.ts: a tiny package with two passing properties, one of them with a kill that
 * survives, laid out as a repository holds the library (a workspace link to the library's files in the repository, as
 * grizzle's vendor/toolchain; or installed under node_modules), in a git repository or not, with a lockfile or not,
 * with TypeScript installed or not. Each is written in a scratch directory from this checkout's own library files, and
 * run in a child process through the library's run keying (affected.ts runKeyingAt, where the closure hasher loads),
 * its loadPackage and its inline evaluator, so the run is the one `toolchain-test run` does, with no pool nested in
 * the case.
 */

/**
 * How a consumer holds the library, whether it lies in a git repository and has a lockfile, and whether TypeScript, the
 * closure hasher's optional peer, is installed.
 */
export type Layout = Readonly<{
	library: "link" | "installed"
	git: boolean
	lockfile: boolean
	typescript: boolean
}>

/** Every layout: the library linked or installed, in git or not, with a lockfile or not, with TypeScript or not. */
export const layouts: FiniteSpace<Layout> = finite((source) => ({
	library: source.draw(element(["link", "installed"])),
	git: source.draw(boolean),
	lockfile: source.draw(boolean),
	typescript: source.draw(boolean)
}))

/**
 * Whether a layout's properties have their verdicts recorded: it lies in a git repository, the closure hasher loads, and
 * a lockfile keys the closures.
 */
export const keyed = (layout: Layout): boolean => layout.git && layout.typescript && layout.lockfile

/** What a layout exercises. */
type LayoutSituation =
	| "a workspace link with a verdict key"
	| "an installed library with a verdict key"
	| "a package in no git repository"
	| "a package with no lockfile"
	| "a package with no TypeScript"

/** The situations a layout reaches. */
export const layoutSituationsOf = (layout: Layout): ReadonlyArray<LayoutSituation> => [
	...(keyed(layout)
		? [
				layout.library === "link"
					? ("a workspace link with a verdict key" as const)
					: ("an installed library with a verdict key" as const)
			]
		: []),
	...(layout.git ? [] : ["a package in no git repository" as const]),
	...(layout.lockfile ? [] : ["a package with no lockfile" as const]),
	...(layout.typescript ? [] : ["a package with no TypeScript" as const])
]

/** The repository a package of it lies in: the toolchain's root, two directories above packages/<name>. */
const repositoryOf = (packageDirectory: string): string =>
	Arr.join(Arr.dropRight(Str.split("/")(packageDirectory), 2), "/")

/** The library's packages a consumer holds, by their directory under packages/. */
const LIBRARY = ["testing"] as const

/** Copies every file under `from` into `to`, node_modules aside. */
const copied = (
	from: string,
	to: string
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* fs.makeDirectory(to, { recursive: true })
		for (const name of yield* fs.readDirectory(from)) {
			if (name === "node_modules") {
				continue
			}
			const info = yield* fs.stat(`${from}/${name}`)
			if (info.type === "Directory") {
				yield* copied(`${from}/${name}`, `${to}/${name}`)
			} else {
				yield* fs.copyFile(`${from}/${name}`, `${to}/${name}`)
			}
		}
	})

/** The lines a lockfile nests under `header`, its first line so written: those after it indented by `indent` or more. */
const nestedUnder = (
	lines: ReadonlyArray<string>,
	header: string,
	indent: string
): Option.Option<ReadonlyArray<string>> =>
	Option.map(
		Arr.findFirstIndex(lines, (line) => line === header),
		(at) => Arr.takeWhile(Arr.drop(lines, at + 1), Str.startsWith(indent))
	)

/**
 * The effect a checkout's workspace catalog locks: the `version` its lockfile's record of pnpm-workspace.yaml's default
 * catalog (`catalogs: default:`) states for `effect`, whichever specifier, a hold or a range, the catalog states.
 */
const catalogEffectOf = (text: string): Option.Option<string> =>
	nestedUnder(Str.split("\n")(text), "catalogs:", "  ").pipe(
		Option.flatMap((catalogs) => nestedUnder(catalogs, "  default:", "    ")),
		Option.flatMap((catalog) => nestedUnder(catalog, "    effect:", "      ")),
		Option.flatMap(Arr.findFirst(Str.startsWith("      version: "))),
		Option.map(Str.slice("      version: ".length))
	)

/**
 * The consumer's own importer in its lockfile: the library as its layout holds it, and effect at `effect`, the version
 * the checkout's catalog locks (catalogEffectOf), which its manifest's `*` resolves to.
 */
const importerOf = (layout: Layout, effect: string): string =>
	Arr.join(
		[
			"  .:",
			"    dependencies:",
			"      '@bjornpagen/testing':",
			`        specifier: ${layout.library === "link" ? "link:vendor/testing" : "file:testing.tgz"}`,
			`        version: ${layout.library === "link" ? "link:vendor/testing" : "file:testing.tgz"}`,
			"      effect:",
			"        specifier: '*'",
			`        version: ${effect}`,
			""
		],
		"\n"
	)

/**
 * The consumer's lockfile, from this checkout's: the library's importers renamed to where a workspace link keeps them
 * (vendor/<package>), the root's importer the consumer's, its effect at `effect`, and for an installed library its
 * package entry by its tarball.
 */
const lockfileOf = (text: string, layout: Layout, effect: string): string => {
	const [first, ...rest] = Str.split("\n---\n")(text)
	const lines = Str.split("\n")(Arr.join(rest, "\n---\n"))
	const importers = Arr.findFirstIndex(lines, (line) => line === "importers:")
	const own = Option.flatMap(importers, (at) =>
		Option.map(
			Arr.findFirstIndex(Arr.drop(lines, at), (line) => line === "  .:"),
			(offset) => at + offset
		)
	)
	const ownEnd = Option.flatMap(own, (at) =>
		Option.map(
			Arr.findFirstIndex(
				Arr.drop(lines, at + 1),
				(line) => Str.startsWith("  ")(line) && !Str.startsWith("   ")(line)
			),
			(offset) => at + 1 + offset
		)
	)
	const replaced = Option.match(Option.all([own, ownEnd]), {
		onNone: () => lines,
		onSome: ([start, end]) => [
			...Arr.take(lines, start),
			...Str.split("\n")(importerOf(layout, effect)),
			...Arr.drop(lines, end)
		]
	})
	const renamed = Arr.map(replaced, (line) =>
		Arr.reduce(LIBRARY, line, (now, name) =>
			now === `  packages/${name}:` || now === `  packages/${name}: {}`
				? `  vendor/${Str.slice(`  packages/`.length)(now)}`
				: now
		)
	)
	const installed =
		layout.library === "installed"
			? Arr.flatMap(renamed, (line) =>
					line === "packages:"
						? [
								line,
								"",
								"  '@bjornpagen/testing@file:testing.tgz':",
								"    resolution: {integrity: sha512-consumer, tarball: 'file:testing.tgz'}"
							]
						: [line]
				)
			: renamed
	const snapshots =
		layout.library === "installed"
			? [...installed, "  '@bjornpagen/testing@file:testing.tgz': {}", ""]
			: installed
	return `${first}\n---\n${Arr.join(snapshots, "\n")}`
}

/** A consumer's own files, each its path from the consumer's root and its text. */
export type ConsumerFiles = ReadonlyArray<readonly [path: string, text: string]>

/**
 * A consumer's manifest: the library as its layout holds it, and effect at `*`, its lockfile's importer stating the
 * version (importerOf).
 */
export const manifestOf = (layout: Layout): string =>
	`{ "name": "consumer", "version": "0.0.0", "private": true, "type": "module", "dependencies": { "@bjornpagen/testing": "${layout.library === "link" ? "link:vendor/testing" : "file:testing.tgz"}", "effect": "*" } }\n`

/**
 * The CPU a run of the consumer (runnerConfigOf) may spend beyond its workers' starts and readyings (runner/config.ts
 * RunBudget run).
 * @limitKind measured
 * @owner the testing library's fixtures
 * @unit milliseconds of CPU, the run's parent's outside its run needs' opens and its cases', their children's and
 *   backends' among it (runner/usage.ts UsageReport run)
 * @scope each `toolchain-test run` of the consumer's two properties
 * @evidence ~/.cache/metis/METIS-DBOPT/runs/budget/3b/dbopt-3b-measure.jsonl in lane METIS-DBOPT's tree: one line per
 *   runPackage of any runner config during a whole run of the testing package (instrument3b.patch.py over runner/run.ts,
 *   read by budget-measure3b.py, beside it), each with its config's placeholder budget and its report's parts
 * @observed 2026-11-27 13:30 to 14:42 UTC
 * @environment cassowary, Ubuntu 26.04 (Linux 7.0.0-1018-aws) on AWS Graviton3, 64 arm64 CPUs, 247 GiB, load 340 to
 *   480 from other sessions; Node 26.13.1; the toolchain at 24300eac with the change that states this budget
 * @workload every property of the testing package, 284, at 4 workers (CPUQuota 800%), none answered from a verdict
 *   cache (a fresh XDG_CACHE_HOME); each run of this config one the properties make in a consumer of their own
 * @result 4 runs of it (under its measured budget and under each part of none), the most 2,614 ms
 * @decision twice it, 5,228 ms
 * @revalidate a change to the consumer's properties, to the runner's own work in a run, or another machine
 */
const CONSUMER_RUN_BUDGET = 5_228

/**
 * The most modules one import of a property's module may load on a worker of a run of the consumer
 * (runner/config.ts RunBudget modules).
 * @limitKind measured
 * @owner the testing library's fixtures
 * @unit modules, a test module's import on a worker: itself and every module it reaches but Node's builtins
 *   (runner/usage.ts PropertyUsage modules, runner/resolutions.ts modulesLoadedBy)
 * @scope each import of the consumer's test modules on a worker of its `toolchain-test run`
 * @evidence ~/.cache/toolchain/N-TC-RUNNER-tmp/modules-2026-12-09.jsonl in lane N-TC-RUNNER's tree: one line per package or
 *   consumer, what measure.mjs beside it printed, every test module its config includes imported in one Node process
 *   under runner/resolutions.ts's hooks and the modules each import loads (modulesLoadedBy) counted; the consumer's test
 *   modules (mcons/ beside it) its own, the library and effect resolved as its layout resolves them
 * @observed 2026-12-09 07:58 UTC
 * @environment metis-box, Ubuntu 26.04.1 (Linux 7.0.0-1021-aws) on AWS Graviton (Neoverse-V3), 64 arm64 CPUs, 494 GiB;
 *   Node 26.13.1; the toolchain at b023cb36 with the change that states this budget (a count, the same at any load)
 * @workload the consumer's two test modules (runnerFilesOf), each imported once
 * @result 305 each, effect's and the library's gen and property entries' modules among them
 * @decision twice the most, 610
 * @revalidate a change to the consumer's test modules, or to what the library's entries they import import
 */
const CONSUMER_IMPORT_BUDGET = 610

/** The consumer's budget: both parts, measured. */
export const CONSUMER_BUDGET: RunBudget = {
	run: CONSUMER_RUN_BUDGET,
	modules: CONSUMER_IMPORT_BUDGET
}

/** The consumer's runner config: its test modules, nothing beyond the runner's own, and `budget`. */
export const runnerConfigOf = (budget: RunBudget): string =>
	`import { defineRunner, noMutation } from "@bjornpagen/testing/runner"\nimport { Layer } from "effect"\n\nexport default defineRunner({ budget: { run: ${String(budget.run)}, modules: ${String(budget.modules)} }, include: ["test/*.test.ts"], smallStack: [], conditions: [], environment: [], layer: Layer.empty, mutation: noMutation })\n`

/**
 * The consumer's files: its manifest, runner config, a passing property, a passing property whose kill survives (its
 * replacement is the same product), and the script that runs them inline.
 */
export const runnerFilesOf = (layout: Layout): ConsumerFiles => {
	const library =
		layout.library === "link" ? "./vendor/testing" : "./node_modules/@bjornpagen/testing"
	return [
		["package.json", manifestOf(layout)],
		["test.config.ts", runnerConfigOf(CONSUMER_BUDGET)],
		[
			"test/sums.test.ts",
			`import { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\n\nexport const sums = property.explore(int(0, 9), {\n\tneeds: {},\n\tsituations: [],\n\tcheck: () => (a) => (a + (9 - a) === 9 ? Effect.void : Effect.die("not nine")),\n\toracle: { kind: "specification", name: "a + (9 - a) is 9" },\n\tkept: [],\n\tkills: []\n})\n`
		],
		[
			"test/survived.test.ts",
			`import { Effect } from "effect"\nimport { int } from "@bjornpagen/testing/gen"\nimport { property } from "@bjornpagen/testing/property"\n\nexport const survived = property.explore(int(0, 9), {\n\tneeds: {},\n\tsituations: [],\n\tcheck: () => (a) => (a * 0 === 0 ? Effect.void : Effect.die("not zero")),\n\toracle: { kind: "specification", name: "a * 0 is 0" },\n\tkept: [],\n\tkills: [{ file: "test/survived.test.ts", original: "a * 0 === 0", replacement: "0 * a === 0", why: "a kill that survives, which the kill census refuses and no run judges" }]\n})\n`
		],
		[
			"run-inline.mjs",
			`import * as NodeServices from "@effect/platform-node/NodeServices"\nimport { Effect, Option, Result } from "effect"\nimport { inlineRun, searchInline } from "${library}/src/runner/inline.ts"\nimport { emptyOutcome, loadPackage } from "${library}/src/runner/run.ts"\nimport { affectedModule } from "${library}/src/runner/settle.ts"\n\nconst root = process.cwd()\nconst program = Effect.gen(function* () {\n\tconst keying = yield* Effect.flatMap(Effect.result(affectedModule), Result.match({ onSuccess: (module) => module.runKeyingAt(root, [], { kind: "given", seed: 1 }), onFailure: (unloaded) => Effect.succeed({ kind: "unkeyed", why: unloaded.message }) }))\n\tif (keying.kind === "unkeyed") {\n\t\tprocess.stdout.write(\`verdicts not read or recorded: \${keying.why}\\n\`)\n\t}\n\tconst { discovered } = yield* loadPackage(root, [])\n\tconst properties = yield* Effect.forEach(discovered, (found) =>\n\t\tEffect.map(Effect.scoped(searchInline(found.property, inlineRun(found.id, 1))), (verdict) => ({ id: found.id, stack: "default", module: found.module, kind: found.property.kind, oracle: found.property.oracle, verdict, millis: 0, observed: { unclean: Option.none(), traces: [], own: Option.none(), readBy: "none" } }))\n\t)\n\tif (keying.kind === "keyed") {\n\t\tyield* keying.record({ ...emptyOutcome, properties })\n\t}\n\tprocess.stdout.write(JSON.stringify({ verdicts: properties.map((ran) => ran.verdict.kind) }) + "\\n")\n})\nEffect.runPromise(Effect.scoped(program).pipe(Effect.provide(NodeServices.layer))).catch((cause) => {\n\tconsole.error(cause)\n\tprocess.exitCode = 1\n})\n`
		]
	]
}

/** The layout whose verdicts a run records: the library a workspace link, in a git repository, with a lockfile and TypeScript. */
export const KEYED_LINK: Layout = { library: "link", git: true, lockfile: true, typescript: true }

/** Which file of a sealed consumer its run cannot read: one a kill of its names, or one nothing names. */
const SEALINGS = ["an unreadable file a kill names", "an unreadable file nothing names"] as const

type Sealing = (typeof SEALINGS)[number]

export const sealings: FiniteSpace<Sealing> = finite((source) => source.draw(element(SEALINGS)))

/** The file of a sealed consumer its run cannot read, by its path from the consumer's root. */
export const SEALED = "fixtures/sealed.txt"

/**
 * A sealed consumer's files: the keyed layout's (runnerFilesOf), its survived property's kill editing SEALED where
 * `sealing` says a kill names it (SEALED's text the kill's original) and its own module otherwise, and SEALED.
 */
export const sealedFilesOf = (sealing: Sealing): ConsumerFiles => [
	...Arr.map(runnerFilesOf(KEYED_LINK), ([path, text]) =>
		path === "test/survived.test.ts" && sealing === "an unreadable file a kill names"
			? ([path, Str.replace('file: "test/survived.test.ts"', `file: "${SEALED}"`)(text)] as const)
			: ([path, text] as const)
	),
	[SEALED, "a * 0 === 0\n"]
]

/** A library package's manifest as a consumer's install reads it: the packages it names as dependencies and as peers. */
const Manifest = Schema.fromJsonString(
	Schema.Struct({
		dependencies: Schema.Record(Schema.String, Schema.String),
		peerDependencies: Schema.Record(Schema.String, Schema.String)
	})
)

const decodeManifest = Schema.decodeUnknownEffect(Manifest)

/**
 * Each package the library's packages name as a dependency or a peer, with the directory Node loads it from for the
 * package that names it: the directory of the manifest Node's resolution finds for the name from that package's
 * manifest (findPackageJSON: the package's own node_modules, then each one above it), where an import of it from the
 * library lands whatever layout installed the checkout, its own install or vendored in another workspace's, whose root
 * holds that workspace's packages and none of the toolchain root's. A name Node finds nowhere is left out; a name two
 * packages name is the first's.
 */
const libraryResolved = (checkout: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const found = yield* Effect.forEach(LIBRARY, (name) =>
			Effect.gen(function* () {
				const manifest = `${checkout}/packages/${name}/package.json`
				const named = yield* fs
					.readFileString(manifest)
					.pipe(Effect.flatMap(decodeManifest), Effect.orDie)
				return yield* Effect.forEach(
					Arr.dedupe([...Rec.keys(named.dependencies), ...Rec.keys(named.peerDependencies)]),
					(dependency) =>
						Effect.try({
							try: () => findPackageJSON(dependency, manifest),
							catch: () => "no package by the name" as const
						}).pipe(
							Effect.option,
							Effect.map((held) =>
								held.pipe(
									Option.flatMap(Option.fromUndefinedOr),
									Option.map(
										(at) =>
											[dependency, Arr.join(Arr.initNonEmpty(Str.split("/")(at)), "/")] as const
									)
								)
							)
						)
				)
			})
		)
		return Arr.dedupeWith(Arr.getSomes(Arr.flatten(found)), ([one], [other]) => one === other)
	})

/**
 * Writes a consumer of `layout` into `directory` from the checkout whose testing package is at `packageDirectory`
 * (Checkout.dir, so a mutant the mutator writes into a worker tree is in the library the consumer holds): its `files`;
 * the library's packages (their manifests, sources and scripts: a member's settle runs toolchain-pg.sh), linked from
 * vendor/ or installed as files under node_modules/@bjornpagen; each package they depend on or name as a peer linked
 * into its node_modules from where Node finds it for them (libraryResolved), as a consumer's install brings them,
 * TypeScript only when it has TypeScript; its lockfile when it has one, its effect the one the checkout's workspace
 * catalog locks (catalogEffectOf); and a git repository when it lies in one.
 */
export const consumerIn = Effect.fn("consumerIn")(function* (
	directory: string,
	layout: Layout,
	packageDirectory: string,
	files: ConsumerFiles
) {
	const fs = yield* FileSystem.FileSystem
	const checkout = repositoryOf(packageDirectory)
	for (const [path, text] of files) {
		yield* fs.makeDirectory(
			Arr.join(Arr.initNonEmpty(Str.split("/")(`${directory}/${path}`)), "/"),
			{
				recursive: true
			}
		)
		yield* fs.writeFileString(`${directory}/${path}`, text)
	}
	yield* fs.makeDirectory(`${directory}/node_modules/@bjornpagen`, { recursive: true })
	for (const name of LIBRARY) {
		const held = `${directory}/${layout.library === "link" ? `vendor/${name}` : `node_modules/@bjornpagen/${name}`}`
		yield* fs.makeDirectory(held, { recursive: true })
		yield* fs.copyFile(`${checkout}/packages/${name}/package.json`, `${held}/package.json`)
		yield* copied(`${checkout}/packages/${name}/src`, `${held}/src`)
		yield* copied(`${checkout}/packages/${name}/scripts`, `${held}/scripts`)
		if (layout.library === "link") {
			yield* fs.symlink(`../../vendor/${name}`, `${directory}/node_modules/@bjornpagen/${name}`)
		}
	}
	const resolved = yield* libraryResolved(checkout)
	const linked = Arr.filter(resolved, ([name]) => layout.typescript || name !== "typescript")
	for (const [name, at] of linked) {
		const link = `${directory}/node_modules/${name}`
		yield* fs.makeDirectory(Arr.join(Arr.initNonEmpty(Str.split("/")(link)), "/"), {
			recursive: true
		})
		yield* fs.symlink(at, link)
	}
	if (layout.lockfile) {
		const text = yield* fs.readFileString(`${checkout}/pnpm-lock.yaml`)
		const effect = yield* Option.match(catalogEffectOf(text), {
			onNone: () =>
				Effect.die(`${checkout}/pnpm-lock.yaml records no effect in its default catalog`),
			onSome: Effect.succeed
		})
		yield* fs.writeFileString(`${directory}/pnpm-lock.yaml`, lockfileOf(text, layout, effect))
	}
	if (layout.git) {
		yield* ran(directory, "git", ["init", "-q"], {})
	}
})

/** What the consumer's inline run printed last: each property's verdict. */
const Summary = Schema.fromJsonString(Schema.Struct({ verdicts: Schema.Array(Schema.String) }))

const decodeSummary = Schema.decodeUnknownEffect(Summary)

/** A command run to its end in `cwd` with `env` added: its exit code, standard output and standard error. */
export const ran = Effect.fn("ran")(function* (
	cwd: string,
	command: string,
	args: ReadonlyArray<string>,
	env: Readonly<Record<string, string>>
) {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	return yield* spawner
		.spawn(ChildProcess.make(command, args, { cwd, stdin: "ignore", extendEnv: true, env }))
		.pipe(
			Effect.flatMap((handle) =>
				Effect.all(
					[
						handle.exitCode,
						handle.stdout.pipe(Stream.decodeText, Stream.mkString),
						handle.stderr.pipe(Stream.decodeText, Stream.mkString)
					],
					{ concurrency: "unbounded" }
				)
			),
			Effect.scoped
		)
})

/** The load hook toolchain-test.sh imports first, so Node strips the types of the library's files under node_modules. */
const STRIP = `data:text/javascript,import { readFileSync } from "node:fs"; import { registerHooks, stripTypeScriptTypes } from "node:module"; registerHooks({ load: (url, context, nextLoad) => url.includes("/node_modules/") && url.endsWith(".ts") ? { format: "module", source: stripTypeScriptTypes(readFileSync(new URL(url), "utf8")), shortCircuit: true } : nextLoad(url, context) });`

/** What a consumer's inline run did: its exit code, its summary, the lines it said, and the verdicts it recorded. */
type Ran = Readonly<{
	exitCode: number
	summary: Option.Option<typeof Summary.Type>
	said: ReadonlyArray<string>
	recorded: number
	stderr: string
}>

/**
 * Runs the consumer in `directory` inline in a child process, its verdict cache under `cache`, with git looking no
 * further up than the scratch directory.
 */
export const consumerRun = Effect.fn("consumerRun")(function* (directory: string, cache: string) {
	const [exitCode, stdout, stderr] = yield* ran(
		directory,
		process.execPath,
		["--disable-warning=ExperimentalWarning", "--import", STRIP, "./run-inline.mjs"],
		{
			XDG_CACHE_HOME: cache,
			GIT_CEILING_DIRECTORIES: Arr.join(Arr.initNonEmpty(Str.split("/")(directory)), "/")
		}
	)
	const lines = Arr.filter(Str.split("\n")(stdout), Str.isNonEmpty)
	const summary = yield* Arr.last(lines).pipe(
		Effect.fromOption,
		Effect.flatMap(decodeSummary),
		Effect.option
	)
	const records = yield* verdictRecordsUnder(cache)
	return {
		exitCode,
		summary,
		said: Arr.filter(lines, (line) => !Str.startsWith("{")(line)),
		recorded: records,
		stderr
	} satisfies Ran
})

/**
 * How many verdict records a consumer's run left in its cache `cache`: the records under each repository's verdicts
 * directory, `<cache>/toolchain-test/<key>/verdicts` (cache.ts repositoryKeyOf), and nothing else the cache holds (the
 * specifier store's entries, a run's report).
 */
const verdictRecordsUnder = (
	cache: string
): Effect.Effect<number, PlatformError.PlatformError, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const home = `${cache}/toolchain-test`
		if (!(yield* fs.exists(home))) {
			return 0
		}
		let count = 0
		for (const key of yield* fs.readDirectory(home)) {
			const verdicts = `${home}/${key}/verdicts`
			if (yield* fs.exists(verdicts)) {
				count += yield* recordsUnder(verdicts)
			}
		}
		return count
	})

/** How many verdict records lie under a directory. */
const recordsUnder = (
	directory: string
): Effect.Effect<number, PlatformError.PlatformError, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		let count = 0
		for (const name of yield* fs.readDirectory(directory)) {
			const info = yield* fs.stat(`${directory}/${name}`)
			count +=
				info.type === "Directory"
					? yield* recordsUnder(`${directory}/${name}`)
					: Str.endsWith(".json")(name)
						? 1
						: 0
		}
		return count
	})
