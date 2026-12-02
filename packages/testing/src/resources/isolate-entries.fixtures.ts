import { queryObjects } from "node:v8"
import { Schema } from "effect"
import { isolate } from "#resources/isolate.ts"

/**
 * The isolate module of the isolate property (isolate.test.ts): the entries its cases run in their isolate, each one
 * act, and the class whose instances one of them counts.
 */

/** What the counting entry makes and counts: an instance of a class of this module's, in whichever isolate made it. */
export class Probe {
	readonly kind = "probe"
}

/**
 * The CPU the probes' isolate may spend opening (property.ts Need budget): a test's own planted need, its thread
 * started and this module imported in it (effect's Schema and the library's isolate), a test's input.
 */
const probesBudgetMillis = 5000

/** The probes' isolate. */
export const probes = isolate(import.meta.url, probesBudgetMillis)

/** Reads the bytes of the file at its path. */
export const readsAFile = probes.entry({ value: Schema.String, answer: Schema.Null }, (path) => {
	process.getBuiltinModule("node:fs").readFileSync(path)
	return null
})

/** Reads the status of the file at its path, which no key holds. */
export const statsAFile = probes.entry({ value: Schema.String, answer: Schema.Null }, (path) => {
	process.getBuiltinModule("node:fs").statSync(path)
	return null
})

/** Makes as many probes as it is given, holds them, and answers how many probes its isolate holds. */
export const countsItsProbes = probes.entry(
	{ value: Schema.Finite, answer: Schema.Finite },
	(count) => {
		const made = Array.from({ length: count }, () => new Probe())
		const alive = queryObjects(Probe, { format: "count" })
		return made.length === count ? alive : -1
	}
)

/** Throws an error of the text it is given. */
export const throws = probes.entry({ value: Schema.String, answer: Schema.Null }, (message) => {
	throw new Error(message)
})

/** Runs until its thread is ended: its case is interrupted. */
export const spins = probes.entry({ value: Schema.Null, answer: Schema.Null }, () => {
	for (;;) {
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
	}
})

/** Answers the number after the one it is given. */
export const answers = probes.entry({ value: Schema.Finite, answer: Schema.Finite }, (n) => n + 1)
