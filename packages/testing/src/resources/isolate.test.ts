/**
 * A case's isolate (resources/isolate.ts) is a V8 isolate of its own whose acts are its case's: an entry's read of a
 * file's bytes in it is a keyable read of the worker's process, its read of a file's status an observation past every
 * key, as the worker's own would be; what it counts on its heap (node:v8 queryObjects) is what its isolate holds and
 * none of the worker's; a throw fails its run with the error's text; and a run interrupted ends its thread, the next
 * run answered by a thread started afresh. Each case makes one act in a fresh Node process that installs the
 * checkout's guard as a worker does and opens the probes' isolate (Checkout.dir, so a kill's mutant is what it loads).
 * Oracle: the specification, stated per act (isolate.fixtures.ts expectedOf).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { finite, int } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { answers, probes } from "#resources/isolate-entries.fixtures.ts"
import { acts, expectedOf, madeOf } from "#resources/isolate.fixtures.ts"
import { Scratch } from "#resources/scratch.ts"

export const anIsolatesActsAreItsCasesOwn = property.exhaust(acts, {
	box: "one act of an entry in its isolate: a file's bytes read, a file's status read, its probes counted beside a thousand of its worker's, a throw, an interrupted run and the run after it",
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
		name: "an isolate's reads are its worker's keyable reads and its status read an observation; its heap holds its own probes alone; a throw fails the run by its text; an interrupted run's thread is replaced for the next"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/isolate.ts",
			original: "\t\t\t\t\t\trecorded(answer.acts)\n\t\t\t\t\t\treturn yield* Effect.mapError(\n",
			replacement: "\t\t\t\t\t\treturn yield* Effect.mapError(\n",
			why: "A run's acts in its thread are dropped, so a property that reads a file only in its isolate is cached past a change to the file; the file's bytes case fails."
		},
		{
			file: "packages/testing/src/resources/isolate-thread.ts",
			original: '\t\tguardWindow({ kind: "open", unit: 0 })\n',
			replacement: "",
			why: "The thread's guard never opens a window, so nothing its entries do is seen; the file's bytes and status cases fail."
		},
		{
			file: "packages/testing/src/resources/isolate.ts",
			original: "\t\t\t\tconst answer = yield* answerOf(thread)\n",
			replacement:
				'\t\t\t\tconst answer: IsolateAnswer | Readonly<{ kind: "ended"; message: string }> = { kind: "returned", value: yield* Effect.promise(() => at.step(encoded)), acts: { reads: [], observed: undefined } }\n',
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
