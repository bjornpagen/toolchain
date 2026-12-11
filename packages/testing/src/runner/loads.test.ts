/**
 * `toolchain-test load` (runner/loads.ts) over a consumer package in a git repository. loadsOnce runs it twice: the first
 * run loads every test module and fails exactly on the modules that throw as they load (a const read in its temporal
 * dead zone, an initializer that throws, an export that is no property, a fixture two modules import that throws, each
 * of the two failing and named, so no failure hides another's, and a module that reads a global only a module loaded
 * before it in the same process sets, which fails as it fails alone), naming each with what it threw, and on one
 * sampling a space of fewer cases than its fewest run (property.ts Exhaustible), naming the property and its count; the
 * second loads only the modules with no cached load, the failing ones again, and a module whose fixture was changed to
 * throw since, which then fails, its closure new though its path is the same; every other module is cached and loads
 * nothing. Each case writes its consumer from the checkout's own library (Checkout.dir, so a kill's mutant is in it)
 * and runs the command's own entry in a child process. Oracle: the specification, stated per case (loads.fixtures.ts
 * expectedOf).
 *
 * loadsByText keeps a package's texts, by a load by text (`toolchain-test load-edited`, the check a package's typecheck
 * runs) or by a load by closure run twice with the cache of loads by text removed between, changes the package, may run a
 * load by closure, and runs a load by text: each refuses a module sampling a space an exhaustion states as `load` does;
 * the last loads only the modules whose own text, with the config's, holds no pass, a load by closure keeping each
 * module it judged by text too (a pass, or none where it failed), so it loads the refused module again, a module changed
 * to sample, every module once the config changed and no load by closure kept them since, and a module whose fixture
 * changed to throw only where a load by closure failed it first. Oracle: the specification (loads.fixtures.ts
 * expectedByText).
 *
 * loadsAtItsBound runs it once, one process at a time, and holds the load to what its guarantee needs and no more
 * (loads.fixtures.ts expectedAtBound): the modules whose closures hold no import cycle in one process, and each module
 * whose closure holds one in a process of its own, so a module that loads only after another (the side of an import
 * cycle that reads the other's const in its temporal dead zone, which loads once the cycle ran from its other side)
 * fails as it would first in a worker, whichever sorts first; each process resolving by Node only the specifiers no
 * process before it met, every other answer handed it (resolutions.ts: the parent's own chunk and each chunk its
 * earlier processes handed back), so resolution is done once a load where each process did it all again (2.77 CPU-s a
 * grizzle module where 0.96 is its own, 2026-11-26, lane LOADFAST); and every process's compile cache in the root's
 * directory of the store, the account's switch never reaching one, so a module is compiled once a load. A shared
 * process evaluates each module of its modules' closures once (1,050 CPU-s for grizzle's 1,664 modules loaded apart,
 * 110 CPU-s loaded together, 2026-12-10, lane GATE-WASTE).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	bounds,
	comparedAtBound,
	comparedByText,
	comparedOf,
	edits,
	expectedByText,
	expectedAtBound,
	expectedOf,
	loadedByText,
	loadedOnce,
	loadedTwice,
	packages
} from "#runner/loads.fixtures.ts"

export const loadsOnce = property.exhaust(packages, {
	box: "a module reading a const in its temporal dead zone, one whose initializer throws, one exporting no property, one exiting as it loads, one leaving a handle open, one sampling a space of 100 cases, two importing a fixture that throws, one setting a global beside one that throws where none set it, or none, beside a module that loads and one that loads through a fixture changed to throw between the runs or not",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(drawn) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const { first, second } = yield* loadedTwice(scratch, library, drawn)
				assert.deepEqual(
					[comparedOf(drawn, first), comparedOf(drawn, second)],
					[expectedOf(drawn, "first"), expectedOf(drawn, "second")]
				)
			}),
	oracle: {
		kind: "specification",
		name: "load fails exactly on the modules that throw as they load, each named whatever other module failed or set a global before it, end their process before it reports or sample a space an exhaustion states, naming each with what it threw or the property and its count, ends every process whatever its module left open, and loads a module again exactly when its closure has no cached load"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/cache.ts",
			original:
				"\tpassCacheAt((key: LoadKey) =>\n\t\tencodeLoadRecord(key).pipe(\n\t\t\tEffect.orDie,\n\t\t\tEffect.flatMap((record) => placedOf(directory, key.module, record))",
			replacement:
				"\tpassCacheAt((key: LoadKey) =>\n\t\tencodeLoadRecord(key).pipe(\n\t\t\tEffect.orDie,\n\t\t\tEffect.flatMap(() => placedOf(directory, key.module, key.module))",
			why: "A load is cached by its module's path, not its closure, so a module whose fixture was changed to throw is taken as loading and its failure is never seen; the property fails."
		},
		{
			file: "packages/testing/src/runner/load.ts",
			original:
				"\t\treturn Effect.fail(\n\t\t\tLoadFailed.make({\n\t\t\t\tpath,\n\t\t\t\tmessage: `",
			replacement:
				"\t\treturn Effect.succeed([])\n\t\treturn Effect.fail(\n\t\t\tLoadFailed.make({\n\t\t\t\tpath,\n\t\t\t\tmessage: `",
			why: "Discover takes an export that is no property as nothing, so a module exporting a helper loads, though every run refuses it; the property fails."
		},
		{
			file: "packages/testing/src/runner/load-child.ts",
			original: "\t\texhaustibleRefusals(module, discovered)\n",
			replacement: "\t\tEffect.void\n",
			why: "The load counts no space, so a module sampling a space of 100 cases, which an exhaustion runs once each, loads; the property fails."
		},
		{
			file: "packages/testing/src/property.ts",
			original: "export const leastOf = (floor: number): number => floor + casesToTarget(0, 0)\n",
			replacement: "export const leastOf = (floor: number): number => floor\n",
			why: "A sample's fewest run is taken as its floor stream alone, the rotating stream's opening round left out, so a space of 100 cases, more than the floor and fewer than the run, is sampled; the property fails."
		},
		{
			file: "packages/testing/src/runner/loads.ts",
			original: `\t\t\tonNone: () => ({\n\t\t\t\tmodule,\n\t\t\t\tkind: "failed",\n\t\t\t\tmessage: Str.trim(\`its process ended before it reported, having printed: \${ran.printed}\`)\n\t\t\t}),\n`,
			replacement: '\t\t\tonNone: () => ({ module, kind: "loads" }),\n',
			why: "A process that ended before it reported is taken as loading, as the exit status 0 of a module's own process.exit was; the property fails on the module exiting as it loads."
		},
		{
			file: "packages/testing/src/runner/loads.ts",
			original: '\t\t\tyield* Effect.ignore(handle.kill({ killSignal: "SIGKILL" }))\n',
			replacement: "",
			why: "The load waits for each process to end on its own, so a module that left a handle open holds its process, and the load, forever; the property's case on it never ends."
		},
		{
			file: "packages/testing/src/runner/loads.ts",
			original: 'outcome.kind === "loads" ? "passed" : "failed"',
			replacement: '"passed"',
			why: "A module that failed to load is recorded as loading, so the next run takes it as cached and passes; the property fails."
		},
		{
			file: "packages/testing/src/runner/load-child.ts",
			original: "Arr.isReadonlyArrayNonEmpty(after) && Arr.isReadonlyArrayNonEmpty(moved)",
			replacement: "Arr.isReadonlyArrayNonEmpty(after) && Arr.isReadonlyArrayEmpty(after)",
			why: "A load's process vouches for every module after one whose import moved its ambient state, so a module that reads a global the module before it set loads, though alone it throws; the property fails."
		},
		{
			file: "packages/testing/src/runner/loads.ts",
			original: "\t\t\t\tEffect.forEach(failed, (module) => loadedAlone(root, module, start)),\n",
			replacement:
				"\t\t\t\tEffect.forEach(Arr.take(failed, 1), (module) => loadedAlone(root, module, start)),\n",
			why: "Of the modules a shared process failed, only the first is judged again, so a second module failing on the same throwing fixture is hidden behind it; the property fails."
		}
	]
})

export const loadsByText = property.exhaust(edits, {
	box: "a package with no fault or a module sampling a space of 100 cases, its texts kept by a load by text or by a load by closure run twice with the cache of loads by text removed between, then with nothing changed, its fixture changed to throw, a module changed to sample a space of 100 cases or its config's text changed, a load by closure run or not, then loaded by text",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(drawn) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const { first, second } = yield* loadedByText(scratch, library, drawn)
				assert.deepEqual(
					[comparedByText(drawn, first), comparedByText(drawn, second)],
					[expectedByText(drawn, "first"), expectedByText(drawn, "second")]
				)
			}),
	oracle: {
		kind: "specification",
		name: "a load by text refuses a module sampling a space an exhaustion states, and loads again exactly the modules whose own text, with the config's, holds no pass, a load by closure keeping each module it judged by text too, a pass where it passed and none where it failed"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original: `\t\t\t\tconst text = yield* Effect.flatMap(fs.readFile(\`\${packageRoot}/\${module}\`), contentHashOf)\n`,
			replacement: "\t\t\t\tconst text = config\n",
			why: "A module's key by text holds no hash of its own text, so a module changed to sample a small space is taken as cached; the property's cases changing it fail."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "text: { module: path, text, config, least } satisfies TextLoadKey",
			replacement: "text: { module: path, text, config: text, least } satisfies TextLoadKey",
			why: "A module's key by text holds no hash of the runner config, so a config changed leaves every pass standing; the property's cases changing the config with no load by closure after fail."
		},
		{
			file: "packages/testing/src/runner/cache.ts",
			original:
				"\tpassCacheAt((key: TextLoadKey) =>\n\t\tencodeTextLoadRecord(key).pipe(\n\t\t\tEffect.orDie,\n\t\t\tEffect.flatMap((record) => placedOf(directory, key.module, record))",
			replacement:
				"\tpassCacheAt((key: TextLoadKey) =>\n\t\tencodeTextLoadRecord(key).pipe(\n\t\t\tEffect.orDie,\n\t\t\tEffect.flatMap(() => placedOf(directory, key.module, key.module))",
			why: "A load by text is cached by its module's path, not its key, so a module whose text changed is taken as cached; the property's cases changing a module or the config fail."
		},
		{
			file: "packages/testing/src/runner/loads.ts",
			original: "(checked) => keptByText(keying.texts, keying.keys, checked)",
			replacement: "() => Effect.void",
			why: "A load by closure keeps nothing by text, so a load by text after it loads every module again; the property's cases kept by a load by closure fail."
		},
		{
			file: "packages/testing/src/runner/loads.ts",
			original: '\t\t\t\t? texts.record(keyed.text, "failed")\n',
			replacement: "\t\t\t\t? Effect.void\n",
			why: "A module a load by closure failed keeps its pass by text, so a load by text takes the module whose fixture now throws as cached; the property's cases with a load by closure after the fixture changed fail."
		},
		{
			file: "packages/testing/src/runner/loads.ts",
			original: "\t\t...checked.cached,\n",
			replacement: "",
			why: "A load by closure keeps by text only the modules it loaded, not those it took as cached, so after its cache of loads by text is removed the next load by text loads every module again; the property's cases kept by a load by closure fail."
		},
		{
			file: "packages/testing/src/runner/cli.ts",
			original: '\t\t\tkeyingWith("text", (module) => module.textKeyingAt(root, modules))\n',
			replacement:
				'\t\t\tkeyingWith("text", (module) => module.loadKeyingAt(root, _config, modules))\n',
			why: "load-edited keys by closure, so a module whose fixture changed loads again where its text did not change; the property's cases changing the fixture with no load by closure after fail."
		},
		{
			file: "packages/testing/src/runner/load-child.ts",
			original: "\t\texhaustibleRefusals(module, discovered)\n",
			replacement: "\t\tEffect.void\n",
			why: "The load counts no space, so a module sampling a space of 100 cases loads by text as by closure; the property's cases with that module fail."
		}
	]
})

export const loadsAtItsBound = property.exhaust(bounds, {
	box: "one load, one process at a time, of two modules sharing fixtures, a third importing none, one, the other or both of them, and two entering one import cycle from its two sides, the one reading the other's const in its temporal dead zone sorted first or second",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(drawn) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const run = yield* loadedOnce(scratch, library, drawn)
				assert.deepEqual(comparedAtBound(drawn, run), expectedAtBound(drawn))
			}),
	oracle: {
		kind: "specification",
		name: "a load runs the modules whose closures hold no import cycle in one process and each other in a process of its own, each resolving by Node only what no process before it met, keeps its compile cache in the root's directory, the account's switch reaching none, and never calls process.exit"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "acyclic: Arr.isReadonlyArrayEmpty(closure.cycles)",
			replacement: "acyclic: true",
			why: "Every module is taken as one whose closure holds no import cycle and shares a process, so the cycle's reading side, loaded after its other side ran the cycle, loads, though first in a worker it fails; the property fails."
		},
		{
			file: "packages/testing/src/runner/load-child.ts",
			original: '\tprocess.getBuiltinModule("node:fs").closeSync(REPORT)\n',
			replacement: '\tprocess.getBuiltinModule("node:fs").closeSync(REPORT)\n\tprocess.exit(0)\n',
			why: "A load's process ends by process.exit once it reported, as it did, whose join of V8's threads can wait forever under load (nodejs/node#54918); the observer sees each call, as each process's report ends only with the process, whatever the machine's load; the property fails."
		},
		{
			file: "packages/testing/src/runner/load-child.ts",
			original: "\twritten(endReportOf(answeredChunk()))\n",
			replacement: "\twritten(endReportOf(new Uint8Array()))\n",
			why: "A load's process hands nothing back, so every process after the first resolves by Node the fixtures the first resolved; the property fails on the second process's count."
		},
		{
			file: "packages/testing/src/runner/loads.ts",
			original: "\t\t\tyield* Ref.update(start.chunks, Arr.appendAll(fresh))\n",
			replacement: "\t\t\tyield* Effect.void\n",
			why: "The load's parent keeps nothing its processes handed back, so each is handed the parent's own resolutions alone and resolves every fixture by Node again; the property fails."
		},
		{
			file: "packages/testing/src/runner/resolutions.ts",
			original: "\t\t\t\tanswered.set(key, answer)\n",
			replacement: "",
			why: "A process keeps no record of what Node answered it, so what it hands back is empty and every process resolves its fixtures again; the property fails."
		},
		{
			file: "packages/testing/src/runner/loads.ts",
			original: "\t\tconst cache = yield* childCompileCacheOf(sharedStore, root, false)\n",
			replacement: "\t\tconst cache = yield* childCompileCacheOf(sharedStore, root, true)\n",
			why: "A load's processes are given no compile cache, as none was on cassowary, so each compiles every module of its closure again; the property fails on every process's directory."
		},
		{
			file: "packages/testing/src/runner/compile-cache.ts",
			original:
				'\t\tconst enabled = yield* Effect.sync(() => {\n\t\t\tReflect.deleteProperty(process.env, SWITCH)\n\t\t\treturn process.getBuiltinModule("node:module").enableCompileCache(directory)\n\t\t})\n',
			replacement:
				'\t\tconst enabled = yield* Effect.sync(() => process.getBuiltinModule("node:module").enableCompileCache(directory))\n',
			why: "The account's switch, which Node reads as the runner enables its cache, turns the runner's own cache off, as on every unit of cassowary's; the property fails on the parent's directory."
		}
	]
})
