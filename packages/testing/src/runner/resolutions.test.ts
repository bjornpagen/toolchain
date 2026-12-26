/**
 * A runner process's resolutions (runner/resolutions.ts): a process handed what another resolved over the same files
 * resolves every module that one did to the same URL without Node's resolver, whatever kind of specifier names it (a
 * relative path, a package's imports map, a dependency's main export and a subpath of its exports through a symlink as
 * pnpm links one, a builtin), and loads the same modules; the first process, handed nothing, resolved each by Node's.
 * Oracle: second-implementation, Node's own resolver, the first run's, whose every answer the second run gives.
 */
import { Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { finite } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	countedAlone,
	countedAs,
	countedGraphIn,
	countedLives,
	graphIn,
	kindSets,
	mergedAs,
	namesOf,
	ranAs,
	resolutionsProgram
} from "#runner/resolutions.fixtures.ts"

export const resolvedAsHanded = property.exhaust(finite(kindSets), {
	box: "every non-empty set of the kinds of specifier a module names",
	needs: { checkout: Checkout.dir, directory: Scratch.dir },
	situations: [],
	check:
		({ checkout, directory }) =>
		(kinds) =>
			Effect.gen(function* () {
				const dir = yield* checkout
				const program = resolutionsProgram(dir)
				const graph = yield* directory
				yield* graphIn(graph, kinds)
				const first = yield* ranAs(program, graph, "parent")
				const second = yield* Option.match(first, {
					onNone: () => Effect.succeedNone,
					onSome: () => ranAs(program, graph, "worker")
				})
				assert.deepEqual(
					{
						first: Option.map(first, (ran) => ({
							names: ran.names,
							byNode: ran.byNode - ran.resolved
						})),
						second: Option.map(second, (ran) => ({
							names: ran.names,
							byNode: ran.byNode,
							resolved: ran.resolved
						}))
					},
					{
						first: Option.some({ names: namesOf(kinds), byNode: 0 }),
						second: Option.map(first, (ran) => ({
							names: namesOf(kinds),
							byNode: 0,
							resolved: ran.resolved
						}))
					}
				)
			}),
	oracle: {
		kind: "second-implementation",
		name: "Node's own resolver, the first run's, every answer of which the second run gives without it"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/resolutions.ts",
			original: "if (!isUnplain(fields)) {",
			replacement: "if (!isUnplain(key)) {",
			why: "A resolution is kept only when its key, tabs and all, holds no tab, so none is: a run's parent hands its workers nothing and every worker resolves every module again by Node's resolver (this lane's first cut did so, unseen until an edullm run counted 0 hits); this property fails."
		},
		{
			file: "packages/testing/src/runner/resolutions.ts",
			original: "text += `${key}\\t${answer.url}\\t${answer.format}\\n`",
			replacement: "text += `${key}\\t${answer.format}\\t${answer.url}\\n`",
			why: "A resolution is handed with its URL and format swapped, so the worker handed it resolves a module to its format's name and cannot load it; this property fails. The swap is stated where a parent writes what it hands, not where a worker reads it: a kill's trial runs on workers that read what their own pool handed them through the mutant before they are ready, so a swap in the reading ends every such worker as it starts and no case judges it (unjudged, red by its run, in every census since kills were judged by their checks alone, 9972d36)."
		}
	]
})

/**
 * A load's parent hands each resolution once (resolutions.ts freshChunksOf): the processes of a load that start
 * together are handed the same and so hand back the same, and the parent keeps of each chunk only what it did not hold,
 * so a later process is handed every resolution once, never each copy (grizzle's first sixteen processes handed back
 * about 7,000 resolutions each, nearly all the same, and every later one parsed them all: 1.23 CPU-s a process where
 * 0.96 is its own, 2026-11-26, lane LOADFAST). Oracle: the specification, each resolution once.
 */
export const handedOnce = property.exhaust(finite(kindSets), {
	box: "a parent run's payload over every non-empty set of the kinds of specifier a module names, taken as two processes' chunks at once and then as a third's",
	needs: { checkout: Checkout.dir, directory: Scratch.dir },
	situations: [],
	check:
		({ checkout, directory }) =>
		(kinds) =>
			Effect.gen(function* () {
				const dir = yield* checkout
				const program = resolutionsProgram(dir)
				const graph = yield* directory
				yield* graphIn(graph, kinds)
				const parent = yield* ranAs(program, graph, "parent")
				const merged = yield* Option.match(parent, {
					onNone: () => Effect.succeedNone,
					onSome: () => mergedAs(program, graph)
				})
				assert.deepEqual(
					Option.map(merged, (taken) => ({
						eachOnce: taken.handed === taken.distinct,
						some: taken.handed > 0,
						again: taken.again
					})),
					Option.some({ eachOnce: true, some: true, again: 0 })
				)
			}),
	oracle: { kind: "specification", name: "a load's parent hands each resolution once" },
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/resolutions.ts",
			original: "\t\t\tif (!known.has(key)) {\n",
			replacement: "\t\t\tif (key.length > 0) {\n",
			why: "A load's parent keeps every resolution its processes hand back, each copy, so a later process is handed what its earlier ones resolved together once for each of them; the property fails."
		}
	]
})

/**
 * An import's modules are the same whatever its process did before (resolutions.ts modulesLoadedBy): a process that
 * imports one to three test modules in any order through a loader each of them names, as a worker imports each through
 * runner/load.ts, running after each import the acts a case of it would (an import(), a require through a CommonJS
 * package, a specifier resolved and never loaded), counts for every module, as its import settles and again once every
 * act is done, exactly what an import of it alone loads: a module one of them only resolves as it loads once, as a
 * process that loaded nothing counts each URL its import resolves, with nothing another module loaded through it. The
 * testing package's own run failed its import budget of 1,028 modules on 2026-12-25 with every property passing: one
 * module's import counted 528 to 1,285 across the workers of one run, since every resolution a module made was kept
 * under it for its process's life, so the loader named every test module its worker had imported and each module that
 * reaches the loader counted them all, and which properties went over moved from run to run with what each worker had
 * run first. Oracle: the specification, the modules each import loads in a process that loaded nothing, by the graph
 * as written.
 */
export const countedAlike = property.exhaust(finite(countedLives), {
	box: "one to three test modules of a graph in every order a worker may import them, each subset of them acted on once imported",
	needs: { checkout: Checkout.dir, directory: Scratch.dir },
	situations: [],
	check:
		({ checkout, directory }) =>
		([order, acted]) =>
			Effect.gen(function* () {
				const dir = yield* checkout
				const graph = yield* directory
				yield* countedGraphIn(graph)
				const counted = yield* countedAs(dir, graph, order, acted)
				const alone = countedAlone(order)
				assert.deepEqual(counted, Option.some({ readied: alone, ended: alone }))
			}),
	oracle: {
		kind: "specification",
		name: "an import loads its module, the modules it names as it loads and theirs, and those one of them only resolves as it loads, each once, whatever its process loaded before"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/resolutions.ts",
			original: "\tif (loading !== undefined && unsettled.has(loading)) {\n",
			replacement: "\tif (loading !== undefined) {\n",
			why: "A module names what it resolves for the rest of its process's life, as before: the loader names every module imported through it, and a module whose case imported another names that one, so an import counts what its worker ran before it; the property fails."
		},
		{
			file: "packages/testing/src/runner/resolutions.ts",
			original: '\tsubscribe("tracing:module.import:asyncStart", settled)\n',
			replacement: "",
			why: "An import() never settles, so every module it loaded is loading for good and names whatever it resolves later, the loader every module imported through it; the property fails."
		},
		{
			file: "packages/testing/src/runner/resolutions.ts",
			original:
				'\t\tif (made.kind === "bare") {\n\t\t\tkept(onlyResolved, parent, url)\n\t\t\treturn\n\t\t}\n',
			replacement: "",
			why: "A module a loading module only resolves is a name of it, followed, and loaded in its call: an import that only resolves a package's entry counts the part another import loaded through that entry before it, and an import that loads the entry after counts no part of it, the entry's load taken for settled; the property fails."
		},
		{
			file: "packages/testing/src/runner/resolutions.ts",
			original: "\t\t\tkept(onlyResolved, parent, url)\n",
			replacement: "",
			why: "A module a loading module only resolves is not counted, so its import counts one module fewer than a process that loaded nothing resolves as it imports it; the property fails."
		}
	]
})
