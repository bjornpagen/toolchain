/**
 * A case's isolate (resources/isolate.ts) is a V8 isolate of its own whose acts are its case's: an entry's read of a
 * file's bytes in it is a keyable read of the worker's process, its read of a file's status an observation past every
 * key, as the worker's own would be, and an observation of each unit in whose window it is read, though one thread
 * serves them all; what it counts on its heap (a census, resources/census.ts) is what its isolate holds and none of the
 * worker's; a throw fails its run with the error's text; and a run interrupted ends its thread, the next run answered
 * by a thread started afresh. Each case makes one act in a fresh Node process that installs the checkout's guard as a
 * worker does and opens the probes' isolate (Checkout.dir, so a kill's mutant is what it loads).
 * Oracle: the specification, stated per act (isolate.fixtures.ts expectedOf).
 */
import { Array as Arr, Effect } from "effect"
import { assert } from "#assert.ts"
import { boolean, finite, int } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import {
	aliveAfterCollection,
	functionCensuses,
	answers,
	censusCosts,
	censusOverQuery,
	censusOfHeld,
	probes
} from "#resources/isolate-entries.fixtures.ts"
import { acts, expectedOf, madeOf } from "#resources/isolate.fixtures.ts"
import { Scratch } from "#resources/scratch.ts"

export const anIsolatesActsAreItsCasesOwn = property.exhaust(acts, {
	box: "one act of an entry in its isolate: a file's bytes read, a file's status read, a file's status read once in each of two units' windows, its probes counted beside a thousand of its worker's, a throw, an interrupted run and the run after it",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(act) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const made = yield* madeOf(scratch, library, act)
				assert.deepEqual(made, expectedOf(act))
			}),
	oracle: {
		kind: "specification",
		name: "an isolate's reads are its worker's keyable reads and its status read an observation, of each unit that makes one; its heap holds its own probes alone; a throw fails the run by its text; an interrupted run's thread is replaced for the next"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/isolate.ts",
			original: "\t\t\t\t\t\trecorded(answer.acts)\n\t\t\t\t\t\treturn yield* Effect.try({\n",
			replacement: "\t\t\t\t\t\treturn yield* Effect.try({\n",
			why: "A run's acts in its thread are dropped, so a property that reads a file only in its isolate is cached past a change to the file; the file's bytes case fails."
		},
		{
			file: "packages/testing/src/resources/isolate-thread.ts",
			original: '\t\tguardWindow({ kind: "open", property: "isolate" })\n',
			replacement: "",
			why: "The thread's guard opens no window at a step, so what its entries do is the thread's own, whose first observation is told once its life: a status read a second unit makes in a thread that served one before is never told, and that unit's verdict is cached past it; the two units' case fails."
		},
		{
			file: "packages/testing/src/resources/isolate.ts",
			original: "\t\t\t\tconst answer = yield* answerOf(thread)\n",
			replacement:
				'\t\t\t\tconst answer = yield* Effect.promise(() => at.step(value)).pipe(\n\t\t\t\t\tEffect.map(\n\t\t\t\t\t\t(returned): IsolateAnswer | Readonly<{ kind: "ended"; message: string }> => ({\n\t\t\t\t\t\t\tkind: "returned",\n\t\t\t\t\t\t\tvalue: returned,\n\t\t\t\t\t\t\tacts: { reads: [], observed: undefined }\n\t\t\t\t\t\t})\n\t\t\t\t\t)\n\t\t\t\t)\n',
			why: "The entry runs in the worker's own isolate, so its heap read counts the worker's probes beside its own, as every heap property did before isolates; the count case fails."
		},
		{
			file: "packages/testing/src/resources/isolate.ts",
			original: "\t\t\t\tif (current.ended !== undefined) {\n",
			replacement: '\t\t\t\tif (current.ended === "never") {\n',
			why: "A thread ended under an interrupted run is never replaced, so every later case of its worker's properties fails; the interrupted case's next run ends."
		}
	]
})

/**
 * An isolate runs the checkout's code: an entry run in a property's isolate, its property needing nothing else, answers
 * by the code on disk where the property's workers run, so a kill's mutant of the isolate's module reaches the thread,
 * which imports it afresh beyond its worker's module hook (mutate/checkout.ts loadingOf: an isolate's property loads
 * from a worker tree). Oracle: the specification, the number after the one given.
 */
export const anIsolateRunsTheCheckoutsCode = property.exhaust(finite(int(0, 2)), {
	box: "the numbers 0 to 2, each answered in the isolate",
	needs: { isolate: probes.need },
	situations: [],
	check:
		({ isolate }) =>
		(n) =>
			Effect.gen(function* () {
				const answered = yield* (yield* isolate).run(answers, n)
				assert.equal(answered, n + 1)
			}),
	oracle: { kind: "specification", name: "the isolate answers the number after the one given" },
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/isolate-entries.fixtures.ts",
			original: "(n) => n + 1)\n",
			replacement: "(n) => n + 2)\n",
			why: "The isolate's module answers wrong; only a thread that imports the mutant from disk, a worker tree's, sees it, so a property of an isolate that loaded in process would pass every mutant of its isolate's code; the property fails."
		}
	]
})

/**
 * A census (resources/census.ts) counts, after a full collection, every instance its isolate holds of each class it is
 * asked about, by the class's prototype chain: an entry holding some probes and some seconds (a subclass of Probe's)
 * counts the probes and seconds together as Probes and the seconds as Seconds, whatever earlier cases made and let go,
 * and the closures it made as functions beyond those a census just before counted (a builtin's instances, functions
 * among them).
 * Oracle: the specification.
 */
export const aCensusCountsEveryInstanceOfEachClassByItsPrototypeChain = property.exhaust(
	finite((source) => ({
		probe: source.draw(int(0, 2)),
		second: source.draw(int(0, 2)),
		closure: source.draw(int(0, 1))
	})),
	{
		box: "zero to two probes, zero to two seconds and zero or one closure held in the isolate, counted by a census",
		needs: { isolate: probes.need },
		situations: [],
		check:
			({ isolate }) =>
			(made) =>
				Effect.gen(function* () {
					const counted = yield* (yield* isolate).run(censusOfHeld, made)
					assert.deepEqual(counted, {
						probe: made.probe + made.second,
						second: made.second,
						closure: made.closure
					})
				}),
		oracle: {
			kind: "specification",
			name: "a census counts each class's live instances by prototype chain, a subclass's under both"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/resources/census.ts",
				original: "\t\t\tif (Object.prototype.isPrototypeOf.call(of.prototype, object)) {\n",
				replacement: "\t\t\tif (Reflect.getPrototypeOf(object) === of.prototype) {\n",
				why: "A census counts an object under its own class alone, so a subclass's instance is no instance of its base; every case holding a second fails."
			},
			{
				file: "packages/testing/src/resources/census.ts",
				why: 'A census counts no function, a function being no object to a test of `typeof` "object" alone (effect\'s Predicate.isObject); every case holding a closure fails.',
				original:
					'\t\tif (!(typeof object === "function" || Predicate.isObject(object)) || isAPrototype(object)) {\n',
				replacement: "\t\tif (!Predicate.isObject(object) || isAPrototype(object)) {\n"
			},
			{
				file: "packages/testing/src/resources/census.ts",
				why: "A class's prototype is counted as an instance of the classes up its chain, as node:v8 queryObjects counts it, so Second's prototype is a Probe; every case's Probe count is one over.",
				original:
					'\t\tif (!(typeof object === "function" || Predicate.isObject(object)) || isAPrototype(object)) {\n',
				replacement: '\t\tif (!(typeof object === "function" || Predicate.isObject(object))) {\n'
			},
			{
				file: "packages/testing/src/resources/census.ts",
				original: "\t\t\t\tcounts[key] += 1\n",
				replacement: "\t\t\t\tcounts[key] += 1\n\t\t\t\tbreak\n",
				why: "An object is counted under the first class it is an instance of, so a second is a Probe and never a Second; every case holding a second fails."
			}
		]
	}
)

/**
 * A census asks the heap once, however many classes it counts: in the isolate, a census of one to four classes costs at
 * most twice what one node:v8 query of one class costs over the same heap (censusOverQuery). Oracle: the
 * specification.
 */
export const aCensusWalksTheHeapOnceForAllItsClasses = property.exhaust(finite(int(1, 4)), {
	box: "a census of one to four classes and a query of one, each timed thrice in the isolate",
	needs: { isolate: probes.need },
	situations: [],
	check:
		({ isolate }) =>
		(classes) =>
			Effect.gen(function* () {
				const costs = yield* (yield* isolate).run(censusCosts, classes)
				assert.ok(
					costs.census <= censusOverQuery * costs.query,
					`a census of ${classes} classes cost ${costs.census} ms of CPU, a query of one ${costs.query}`
				)
			}),
	oracle: {
		kind: "specification",
		name: "a census costs one walk of the heap for every class it counts"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/census.ts",
			original: "\t\tconst found = named(\n",
			replacement:
				'\t\tfor (const _key of Rec.keys(classes)) {\n\t\t\tanswered<Runtime.QueryObjectsReturnType>((reply) =>\n\t\t\t\tsession.post("Runtime.queryObjects", { prototypeObjectId: prototype }, reply)\n\t\t\t)\n\t\t}\n\t\tconst found = named(\n',
			why: "A census walks the heap once more for each class it counts, as a node:v8 query per class did; three to five walks cost three to five times one; the property fails."
		}
	]
})

/**
 * A collection (resources/census.ts collected) collects every object nothing holds: a probe its entry holds is alive
 * after it, one it dropped is not. Oracle: the specification.
 */
export const aCollectionCollectsWhatNothingHolds = property.exhaust(finite(boolean), {
	box: "a probe held or dropped by its entry, referred to weakly, the heap collected",
	needs: { isolate: probes.need },
	situations: [],
	check:
		({ isolate }) =>
		(held) =>
			Effect.gen(function* () {
				const alive = yield* (yield* isolate).run(aliveAfterCollection, held)
				assert.equal(alive, held)
			}),
	oracle: {
		kind: "specification",
		name: "a collection leaves alive what is held and nothing else"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/census.ts",
			original:
				'\t(session) => Effect.asVoid(Effect.promise(() => session.post("HeapProfiler.collectGarbage"))),\n',
			replacement:
				'\t(session) => Effect.asVoid(Effect.promise(() => session.post("Runtime.enable"))),\n',
			why: "A collection asks the inspector for nothing that collects, so a dropped probe whose collection no allocation forces is still alive; the dropped case fails."
		}
	]
})

/**
 * A census of an unchanged heap counts what an earlier one counted: eight to ten censuses of the isolate's
 * functions in a row count one number, so nothing a census runs (its classifier, compiled on another thread as it runs)
 * is alive at a later census's walk and not at another's. Oracle: the specification.
 */
export const censusesOfAnUnchangedHeapCountAlike = property.exhaust(finite(int(8, 10)), {
	box: "eight to ten censuses of the isolate's functions in a row",
	needs: { isolate: probes.need },
	situations: [],
	check:
		({ isolate }) =>
		(times) =>
			Effect.gen(function* () {
				const counts = yield* (yield* isolate).run(functionCensuses, times)
				assert.equal(
					new Set(counts).size,
					1,
					`the censuses counted ${Arr.join(Arr.map(counts, String), ", ")}`
				)
			}),
	oracle: { kind: "specification", name: "a census of an unchanged heap counts alike" },
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/census.ts",
			original: "\t\tclassified(found, Rec.toEntries(classes), counts)\n",
			replacement:
				'\t\tconst asked = Rec.toEntries(classes)\n\t\tconst local = (all: unknown): void => {\n\t\t\tif (!Arr.isArray(all)) {\n\t\t\t\treturn\n\t\t\t}\n\t\t\tfor (const object of all) {\n\t\t\t\tif (typeof object === "function" || Predicate.isObject(object)) {\n\t\t\t\t\tfor (const [key, of] of asked) {\n\t\t\t\t\t\tif (Object.prototype.isPrototypeOf.call(of.prototype, object)) {\n\t\t\t\t\t\t\tcounts[key] += 1\n\t\t\t\t\t\t}\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t\tlocal(found)\n',
			why: "Each census makes its own classifier, whose hot loop V8 compiles on another thread, the job holding the classifier alive until it is done: a census's function count is one more or not as the last census's job ran on; the counts differ."
		}
	]
})
