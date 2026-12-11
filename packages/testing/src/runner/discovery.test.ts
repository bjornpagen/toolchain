/**
 * `toolchain-test run` names a package's properties by their modules' discoveries (runner/loads.ts discoveredBy): a
 * module's property identities, kept under its closure, the toolchain and its load's environment, with the trace of
 * every read its load made that no closure holds (runner/traces.ts), found in a load's processes and never in the run's
 * own. Of a consumer whose three modules record each import of them, one observing past every key at its top level,
 * one plain, and one exporting a family whose members are the lines of a data file it reads at its top level, run
 * twice and then once more after a change: the last run names exactly the properties the modules export as they stand
 * (a member added to the data is named), its load's processes import exactly the modules whose discovery does not
 * stand, and the run of an unchanged package answers every property but the observer's from the cache and imports in
 * its own process only the observer's module, to run it.
 * Each case writes the consumer from the checkout's own library (Checkout.dir, so a kill's mutant is in it) and runs
 * the runner's own entry in a unit of its own, on one worker. Oracle: the specification, stated per case
 * (discovery.fixtures.ts expectedLastOf).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	comparedLastOf,
	expectedLastOf,
	lastOf,
	lastRunChanges
} from "#runner/discovery.fixtures.ts"

export const aRunNamesItsPropertiesByTheirDiscoveries = property.exhaust(lastRunChanges, {
	box: "a consumer of an observing module, a plain one and one whose family's members are the lines of a data file, run twice, then once more with nothing changed, a member added to the data, or the plain module's text changed",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(change) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const last = yield* lastOf(scratch, library, change)
				assert.deepEqual(comparedLastOf(change, last), expectedLastOf(change))
			}),
	oracle: {
		kind: "specification",
		name: "a run names exactly the properties its modules export as they stand, loads exactly the modules whose discovery does not stand, and imports in its own process no module whose discovery and verdicts stand"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/loads.ts",
			original:
				"\t\t\t\t\t\tstands ? Option.some({ ids: held.ids, refusals: held.refusals }) : Option.none()\n",
			replacement: "\t\t\t\t\t\tOption.some({ ids: held.ids, refusals: held.refusals })\n",
			why: "A discovery answers without its trace, so the family whose data gained a member is named as its record holds it, the new member never named nor run; the property fails."
		},
		{
			file: "packages/testing/src/runner/load-child.ts",
			original: '\t\t\t\treported.kind === "ambient" || Arr.isReadonlyArrayNonEmpty(told)\n',
			replacement: '\t\t\t\treported.kind === "ambient"\n',
			why: "A load's process goes on after a module that observed, so every module it loads after the observer holds the observation and keeps no discovery, and each run's load imports them again; the property fails."
		},
		{
			file: "packages/testing/src/runner/cli.ts",
			original: "\t\t\t\t\t? cached.length + keying.due.length\n",
			replacement: "\t\t\t\t\t? (yield* loadPackage(at, selected)).discovered.length\n",
			why: "A run counts its properties by importing every module in its own process, so a run of an unchanged package imports every module there; the property fails."
		}
	]
})
