/**
 * Every act a worker makes past a verdict's key has one owner (runner/observe.ts ActOwner), and a property's trace and
 * cleanness take only what it could have rested on: its own acts, those of each need it holds, and its worker's own.
 * Each property here runs a consumer three times on one worker (owners.fixtures.ts runsOf): once, again with nothing
 * changed, and again after the file its properties read changed, and compares what each run answered from the cache
 * and what it ran. Of four properties that share a worker, one reading the file and starting a child that observes, one
 * reading the file, two pure: the pure ones are kept and answered from the cache through the file's change, and the
 * reader while the file stands, whatever the observer did beside them. Of two properties of one module whose top level
 * read the file as it was imported, and of two that hold one warm need whose open read it, both run again once the file
 * changed, though only one of them was readied when the act was made; and where that act was an observation (the file's
 * status), neither is ever answered from the cache. Each case writes the consumer from the checkout's own library
 * (Checkout.dir, so a kill's mutant is in it). Oracle: the specification, stated per case (owners.fixtures.ts).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	bothRunsOf,
	fileActs,
	importRunsOf,
	needRunsOf,
	orders,
	SHARED_RUNS,
	sharedRunsOf
} from "#runner/owners.fixtures.ts"

export const aCasesActsAreItsPropertysAlone = property.exhaust(orders, {
	box: "a consumer of four properties on one worker, one that reads a file and starts a child that observes, one that reads the file and two pure, the acting two's modules sorted before the pure ones' or after them, run three times: once, again with nothing changed, again after the file changed",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(order) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const runs = yield* sharedRunsOf(scratch, library, order)
				assert.deepEqual(runs, SHARED_RUNS)
			}),
	oracle: {
		kind: "specification",
		name: "what a property's cases read or observe is its own alone: the pure properties that shared its worker are answered from the cache while it runs again, the reader beside the observer while the file stands"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/observe.ts",
			original: '\t\t\t? { kind: "property", property: guard.window.property }\n',
			replacement: '\t\t\t? { kind: "worker" }\n',
			why: "Every act in a property's window is its worker's, as it was until 2026-12-26, so a child's observation leaves every property the worker answers after it unclean and a case's read joins their traces (Canon's suite: two properties never cached for a child only another started, and 19 pure ones run again in the next run with no file changed); the pure properties are run again, and the property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\t\treturn ownedBy(owner.property)\n",
			replacement: "\t\t\t\t\treturn worker.traces\n",
			why: "A pool keeps a property's reads in its worker's list, so every property the worker answers after takes them: a pure property is run again once a file another's case read changed, and the reader's own trace holds its read only where the worker's does; the property fails."
		}
	]
})

export const anImportsActsAreEveryPropertysOfItsWorker = property.exhaust(fileActs, {
	box: "a consumer of two properties of one module whose top level reads a file, or the file's status, as it is imported, run three times on one worker: once, again with nothing changed, again after the file changed",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(act) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const runs = yield* importRunsOf(scratch, library, act)
				assert.deepEqual(runs, bothRunsOf(act))
			}),
	oracle: {
		kind: "specification",
		name: "what a module does as it is imported is its worker's, whichever property's readying imported it: both of its properties run again once the file it read changed, and neither is answered from the cache where it read the file's status"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/observe.ts",
			original: '\t\treturn guard.window.kind === "open" && !guard.importing\n',
			replacement: '\t\treturn guard.window.kind === "open"\n',
			why: "A module's import is an act of the property whose readying imported it, so its sibling, readied after on the same worker, keeps a pass that holds no read of the file the module's top level read and is answered from the cache after the file changed; the property fails."
		},
		{
			file: "packages/testing/src/runner/pool.ts",
			original: "\t\t\t\t[ownedBy(label), worker.traces],\n",
			replacement: "\t\t\t\t[ownedBy(label)],\n",
			why: "A property's trace takes none of its worker's own reads, so what a module's top level read as it was imported is in no trace and both of its properties are answered from the cache after the file changed; the property fails."
		}
	]
})

export const aNeedsOpensActsAreEveryHoldersOfIt = property.exhaust(fileActs, {
	box: "a consumer of two properties, each in a module of its own, that hold one warm need whose open reads a file, or the file's status, run three times on one worker: once, again with nothing changed, again after the file changed",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(act) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const runs = yield* needRunsOf(scratch, library, act)
				assert.deepEqual(runs, bothRunsOf(act))
			}),
	oracle: {
		kind: "specification",
		name: "what a need's open does is the need's, and every property that holds the need takes it, whichever property's readying opened it: both holders run again once the file the open read changed, and neither is answered from the cache where it read the file's status"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/observe.ts",
			original: '\t\tif (typeof opening === "object") {\n',
			replacement: '\t\tif (typeof opening === "object" && guard.window.kind !== "open") {\n',
			why: "A need's open in a property's window is that property's act, so the second holder of the warm need, readied after on the same worker, keeps a pass that holds no read of the file the open read and is answered from the cache after the file changed; the property fails."
		},
		{
			file: "packages/testing/src/runner/worker.ts",
			original: "\t\treturn { owned, by, holds: holdings.held(property) }\n",
			replacement: "\t\treturn { owned, by, holds: holdings.held(property).slice(0, 0) }\n",
			why: "A worker tells its pool none of the needs an answered property holds, so a need's acts reach no holder: both holders are answered from the cache after the file its open read changed, and the second is where its open read the file's status; the property fails."
		}
	]
})
