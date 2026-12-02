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
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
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
