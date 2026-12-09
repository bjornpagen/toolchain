import { Array as Arr, Effect } from "effect"
import { assert } from "#assert.ts"
import { array, element } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { imagesOf } from "#mutate/image.ts"
import {
	CHECKS,
	checkoutOf,
	expectedOf,
	type Gate,
	KILL_NAMES,
	KILLS,
	LOADED,
	loadedFor,
	LOADINGS,
	OVERRUN_DEADLINE,
	OVERRUN_KILLS,
	overranExpected,
	overranOf,
	PLACES,
	placesMet,
	reportOf
} from "#mutate/kills.fixtures.ts"
import { killsOf } from "#mutate/kills.ts"
import { realPathOf } from "#mutate/mutated.ts"
import { OVERRUNS, overrunSpace, overruns } from "#mutate/overrun.fixtures.ts"
import { checkProperty, processPool } from "#mutate/processes.fixtures.ts"
import type { Subject } from "#mutate/schedule.ts"
import { treesOf } from "#mutate/tree.ts"
import { property, PropertyId, withKills } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
/**
 * The kill gate (mutate/kills.ts), on real worker images: each kill is applied to its file in a checkout and its
 * property's check runs on a process started from the kill's image, the module hook for a property that loads the code
 * in process, a worker tree for one that needs Checkout.dir; a kill whose original stands anywhere but once is stale; a
 * kill whose mutant of a module does not parse is unparsed and never tried, though every check that loads it, in its own
 * process or a child's, would go red, but one of a file that is no module, or of a module whose own text does not
 * parse, is tried; a kill of a check that goes red with no mutant is unjudged, whatever its own trial would
 * show; a kill the check catches
 * is killed, whether the check runs the file in its own process or, from a tree, in a child; a kill the check catches
 * only in a child it starts, on workers in process, is outside, even when its own process loads the mutant too (it
 * passed in process and went red written on disk); a kill whose check's case is ended where it sees the bug is
 * unjudged, red by its run, never killed or outside; a kill it misses survives; and a kill whose check reads a file git
 * ignores is unjudged on disk, where the tree lacks it with no mutant as well. The check starts processes that load the
 * hook (hook.ts), so the property needs Checkout.dir. And on leases of the mutator's own pool (runner/lease.ts), one
 * worker wide so that its subject's two cases are one unit, a kill whose trial freezes its case, its guard with it,
 * has its worker ended by the pool within that case's deadline and the grace, never every case's of its unit, and is
 * unjudged, red by its run, whoever's the overrun: a kill that freezes the case itself, run alone too, or an
 * equivalent kill whose trial a machine loaded for its lease starves until its first case, its unit's overrun the
 * finding since every case passes run again alone, and which a baseline run again after it would pass.
 */
import { workerEnvironmentOf } from "#runner/environment.ts"
import { mutantPoolOf } from "#runner/lease.ts"
import { runnerLimits } from "#runner/limits.ts"
import { widthOf } from "#workers.ts"

export const killGate = property.explore(
	(source): Gate => ({
		check: source.draw(element(CHECKS)),
		loading: source.draw(element(LOADINGS)),
		kills: Arr.prepend(
			source.draw(array(element(KILL_NAMES), { min: 0, max: 2 })),
			source.draw(element(KILL_NAMES))
		)
	}),
	{
		needs: { checkout: Checkout.dir },
		situations: [...KILL_NAMES, ...PLACES],
		check: (_resources, c) => (gate) =>
			Effect.gen(function* () {
				c.noteAll([...gate.kills, ...placesMet(gate)])
				const checkout = yield* checkoutOf
				const trees = yield* treesOf(checkout)
				const images = yield* imagesOf(checkout, trees)
				const pool = yield* processPool
				const subject: Subject = {
					id: PropertyId(gate.check),
					property: checkProperty(
						Arr.map(gate.kills, (name) => KILLS[name]),
						[]
					),
					loading: gate.loading
				}
				const judged = yield* killsOf(pool, { seed: 1, limits: runnerLimits }, checkout, images, [
					subject
				])
				assert.deepEqual(
					Arr.map(judged, reportOf),
					Arr.map(gate.kills, (name) => expectedOf(gate, name))
				)
			}),
		oracle: {
			kind: "specification",
			name: "stale unless the original stands once; unparsed when its mutant of a module whose own text parses does not; unjudged when the check goes red with no mutant where it runs, or written on disk where its workers run in process, or when its case is ended where it sees the bug; killed when the check catches it where its workers load the file; outside when it catches it only written on disk; survived otherwise"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/mutate/kills.ts",
				original: "return red === undefined ? Result.succeed(one) : Result.fail({ ...one, red })",
				replacement: "return Result.succeed(one)",
				why: "A property red with no mutant has its kills tried anyway, so any red it shows reads as the kill's, and a kill of nothing is killed."
			},
			{
				file: "packages/testing/src/mutate/kills.ts",
				original: 'onDisk.kind === "green"',
				replacement: "true",
				why: "A survivor on workers in process survives whatever its check sees on disk, so a check that runs the file only in a child it starts reads as one that misses the bug; the child case fails."
			},
			{
				file: "packages/testing/src/mutate/kills.ts",
				original: 'image: images.open("tree", Option.some(mutated)),',
				replacement: "image: images.open(subject.loading, Option.some(mutated)),",
				why: "The on-disk stage serves the kill in process again, so the child it starts never sees it; the child case survives."
			},
			{
				file: "packages/testing/src/mutate/kills.ts",
				original: 'Effect.map(staged(baselineOf(subject, "tree")), (baseline): KillVerdict =>',
				replacement:
					"Effect.map(staged(baselineOf(subject, subject.loading)), (baseline): KillVerdict =>",
				why: "A kill red on disk has its baseline run in process, where a file git ignores is there, so a red the tree's missing file makes reads as the kill's; the ignored case is outside."
			},
			{
				file: "packages/testing/src/mutate/kills.ts",
				original: '\t\t\t\t\t\t\treturn red.kind === "checked"',
				replacement: "\t\t\t\t\t\t\treturn true",
				why: "A kill red on disk by its run, not its checks, has its baseline run on disk, which passes, so a kill whose check's case its pool ended there is called outside; the ended case on workers in process fails."
			},
			{
				file: "packages/testing/src/mutate/kills.ts",
				original: "Arr.isReadonlyArrayNonEmpty(owned) ? Option.none() : Option.some(errors)",
				replacement: "Option.none()",
				why: "A kill whose mutant does not parse is tried, and every check that loads it goes red by its load: a check's own process or a child it starts calls it killed, as N-CLIGEN-EMIT's and N-THEORY's syntax-error kills were; the unparsed case fails."
			},
			{
				file: "packages/testing/src/mutate/kills.ts",
				original: "Arr.isReadonlyArrayNonEmpty(owned) ? Option.none() : Option.some(errors)",
				replacement: "Option.some(errors)",
				why: "A kill whose mutant does not parse is unparsed even where its module's own text does not parse either, so a kill of a module the repository reads as text and loads nowhere is never tried; the unparsed-already case fails."
			},
			{
				file: "packages/testing/src/mutate/kills.ts",
				original: "Arr.some(MODULE_EXTENSIONS, (extension) => Str.endsWith(extension)(target))",
				replacement: "true",
				why: "A kill of a file that is no module (a script, a query, a document) is read as TypeScript, and one whose mutant does not parse as TypeScript is never tried; the no-module case fails."
			},
			{
				file: "packages/testing/src/mutants.ts",
				original: "return places.length === 1 && at !== undefined",
				replacement: "return places.length >= 1 && at !== undefined",
				why: "A kill whose original stands in several places applies at the first of them, never stale."
			}
		]
	}
)

export const killOverran = property.exhaust(overrunSpace, {
	box: "a kill whose trial freezes its subject's case for ever, its overrun its own or the machine's on one lease",
	needs: { checkout: Checkout.dir, directory: Scratch.dir },
	situations: [],
	check:
		({ checkout, directory }) =>
		(whose) =>
			Effect.gen(function* () {
				const dir = yield* checkout
				const root = yield* realPathOf(dir)
				const scratch = yield* directory
				const trees = yield* treesOf(root)
				const images = yield* imagesOf(root, trees)
				const leased = yield* mutantPoolOf(root, root, workerEnvironmentOf([], process.env))
				const pool = yield* loadedFor(
					{ ...leased, width: widthOf(1) },
					`${scratch}/load`,
					LOADED[whose]
				)
				const subject: Subject = {
					id: PropertyId(OVERRUNS),
					property: withKills(overruns, [OVERRUN_KILLS[whose]]),
					loading: "in-process"
				}
				const judged = yield* killsOf(
					pool,
					{ seed: 1, limits: { ...runnerLimits, deadline: OVERRUN_DEADLINE } },
					root,
					images,
					[subject]
				)
				assert.deepEqual(Arr.map(judged, overranOf), [overranExpected(whose)])
			}),
	oracle: {
		kind: "specification",
		name: "a kill whose trial freezes its case is ended by its lease's pool past a stall window of one case's deadline and the grace, and is unjudged, red by its run, whether the kill or the machine froze it"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/lease.ts",
			original: 'bounding: "per case"',
			replacement: 'bounding: "summed"',
			why: "A lease's pool bounds a unit by every case's deadline added up, as a run's does: a mutant that disables its case's guard holds its trial past every case of its unit, thirty times that in the waits it reports (a kill of work.ts held a trial 69 minutes on trunk@toolchain); the frozen case's stall window is its unit's two deadlines, and this property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "return boundOver(deadlinesOf(work), longestDeadlineOf(work))",
			replacement: "return deadlineBound(deadlinesOf(work))",
			why: "A unit bounded per case is bounded by its cases' deadlines added up after all; the frozen case's stall window is its unit's two deadlines, and this property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: 'return { kind: "bound", overrun: ending.overrun }',
			replacement: "return lostOtherwise",
			why: "A unit lost with a worker the pool ended past its bound reads as any other loss, so a kill's overrun is reported with no word of its stall window or that its pool ended it; this property fails."
		},
		{
			file: "packages/testing/src/mutate/kills.ts",
			original: '\t\t: { kind: "unjudged", red, why: "red by its run" }',
			replacement: '\t\t: { kind: "killed", red }',
			why: "A kill red by its run is killed, so an equivalent kill whose trial the machine's load starved past its bound passes the gate, as grizzle's compute.ts kill did at load 200; this property fails."
		}
	]
})
