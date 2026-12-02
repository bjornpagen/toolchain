import { queryObjects } from "node:v8"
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

/** A reader of what crosses: the value where `is` holds of it, refused otherwise. */
const readerOf =
	<A>(what: string, is: (cloned: unknown) => cloned is A) =>
	(cloned: unknown): A => {
		if (!is(cloned)) {
			throw new TypeError(`${String(cloned)} crossed where ${what} was sent`)
		}
		return cloned
	}

/** Readers of what crosses: a text, a finite number, nothing. */
const text = readerOf("a text", (cloned) => typeof cloned === "string")
const number = readerOf(
	"a finite number",
	(cloned): cloned is number => typeof cloned === "number" && Number.isFinite(cloned)
)
const nothing = readerOf("nothing", (cloned) => cloned === null)

/** The probes' isolate. */
export const probes = isolate(import.meta.url, probesBudgetMillis)

/** Reads the bytes of the file at its path. */
export const readsAFile = probes.entry({ value: text, answer: nothing }, (path) => {
	process.getBuiltinModule("node:fs").readFileSync(path)
	return null
})

/** Reads the status of the file at its path, which no key holds. */
export const statsAFile = probes.entry({ value: text, answer: nothing }, (path) => {
	process.getBuiltinModule("node:fs").statSync(path)
	return null
})

/** Makes as many probes as it is given, holds them, and answers how many probes its isolate holds. */
export const countsItsProbes = probes.entry({ value: number, answer: number }, (count) => {
	const made = Array.from({ length: count }, () => new Probe())
	const alive = queryObjects(Probe, { format: "count" })
	return made.length === count ? alive : -1
})

/** Throws an error of the text it is given. */
export const throws = probes.entry({ value: text, answer: nothing }, (message) => {
	throw new Error(message)
})

/** Runs until its thread is ended: its case is interrupted. */
export const spins = probes.entry({ value: nothing, answer: nothing }, () => {
	for (;;) {
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
	}
})

/** Answers the number after the one it is given. */
export const answers = probes.entry({ value: number, answer: number }, (n) => n + 1)
