import { queryObjects } from "node:v8"
import { Array as Arr, Effect, Record as Rec } from "effect"
import { census, collected } from "#resources/census.ts"
import { isolate } from "#resources/isolate.ts"

/**
 * The isolate module of the isolate property (isolate.test.ts): the entries its cases run in their isolate, each one
 * act, and the class whose instances one of them counts.
 */

/** What the counting entry makes and counts: an instance of a class of this module's, in whichever isolate made it. */
export class Probe {
	readonly kind = "probe"
}

/** A subclass of Probe's: each of its instances is a Probe as well, by its prototype chain. */
export class Second extends Probe {
	readonly second = true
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
	const alive = census({ probe: Probe }).probe
	return made.length === count ? alive : -1
})

/** How many probes, seconds and closures an entry makes, and what a census counts of each. */
export type Held = Readonly<{ probe: number; second: number; closure: number }>

/** A reader of a Held: three finite counts. */
const heldCounts = readerOf(
	"three counts",
	(cloned): cloned is Held =>
		typeof cloned === "object" &&
		cloned !== null &&
		"probe" in cloned &&
		typeof cloned.probe === "number" &&
		"second" in cloned &&
		typeof cloned.second === "number" &&
		"closure" in cloned &&
		typeof cloned.closure === "number"
)

/** What `made` asks for, made in a frame of its own, so nothing but what it returns outlives it. */
const madeOf = (made: Held): ReadonlyArray<unknown> => [
	...Array.from({ length: made.probe }, () => new Probe()),
	...Array.from({ length: made.second }, () => new Second()),
	...Array.from({ length: made.closure }, (_, index) => () => index)
]

/**
 * Makes as many probes (Probe alone), seconds and closures as it is given, holds them, and answers a census of its
 * isolate's Probes and Seconds (a second is counted as both) and of the functions it holds beyond those of a census
 * just before it made them.
 */
export const censusOfHeld = probes.entry({ value: heldCounts, answer: heldCounts }, (made) => {
	const asked = { probe: Probe, second: Second, closure: Function }
	const before = census(asked)
	const holding = madeOf(made)
	const after = census(asked)
	return holding.length === made.probe + made.second + made.closure
		? { probe: after.probe, second: after.second, closure: after.closure - before.closure }
		: { probe: -1, second: -1, closure: -1 }
})

/**
 * The CPU a census of up to four classes may spend against one node:v8 query of one class over the same heap: twice. A
 * census asks V8 one query for every class (resources/census.ts), so it costs one walk of the heap and the
 * classifying of what it found; a walk per class, four, costs four.
 *
 * @limitKind derived
 * @owner isolate.test.ts aCensusWalksTheHeapOnceForAllItsClasses
 * @unit ratio of CPU
 * @scope one census of one to four classes against one query, each the least of three in the probes' isolate
 * @evidence ~/.cache/grizzle/T-QUERYOBJ-scratch/census.mjs (T-QUERYOBJ, 2026-12-02): a census of four classes 577 to
 *   585 ms of CPU where a query of one cost 540 to 606, over a 45 MB heap
 * @decision 2: one walk with its classifying sits near 1, a walk per class at 4
 * @revalidate a change to how a census asks V8, a Node upgrade
 */
export const censusOverQuery = 2

/** The CPU of a census of some classes and of one node:v8 query of one class, each its least of three, in ms. */
export type Costs = Readonly<{ census: number; query: number }>

/** A reader of Costs: two finite numbers. */
const costs = readerOf(
	"two costs",
	(cloned): cloned is Costs =>
		typeof cloned === "object" &&
		cloned !== null &&
		"census" in cloned &&
		typeof cloned.census === "number" &&
		"query" in cloned &&
		typeof cloned.query === "number"
)

/** This thread's CPU, user and system, spent by `act`, in milliseconds. */
const cpuOf = (act: () => unknown): number => {
	const before = process.threadCpuUsage()
	act()
	const spent = process.threadCpuUsage(before)
	return (spent.user + spent.system) / 1000
}

/** The classes a census of the cost entry counts, the first so many of them. */
const COUNTED = [
	["probe", Probe],
	["second", Second],
	["function", Function],
	["int32", Int32Array]
] as const

/**
 * Times, in the isolate, a census of the first `classes` of COUNTED and a node:v8 query of Probe alone, alternately,
 * three of each, and answers each's least: what a census costs against one walk of the same heap.
 */
export const censusCosts = probes.entry({ value: number, answer: costs }, (classes) => {
	const counted = Rec.fromEntries(Arr.take(COUNTED, classes))
	let least = { census: Number.POSITIVE_INFINITY, query: Number.POSITIVE_INFINITY }
	for (let round = 0; round < 3; round += 1) {
		least = {
			census: Math.min(
				least.census,
				cpuOf(() => census(counted))
			),
			query: Math.min(
				least.query,
				cpuOf(() => queryObjects(Probe, { format: "count" }))
			)
		}
	}
	return least
})

/** A reader of a list of counts. */
const countsRead = readerOf(
	"a list of counts",
	(cloned): cloned is ReadonlyArray<number> =>
		Arr.isArray(cloned) && Arr.every(cloned, (each) => typeof each === "number")
)

/** Takes as many censuses of the isolate's functions, one after another, as it is given, and answers each's count. */
export const functionCensuses = probes.entry({ value: number, answer: countsRead }, (times) =>
	Array.from({ length: times }, () => census({ functions: Function }).functions)
)

/** A reader of a yes or no. */
const yesOrNo = readerOf("a boolean", (cloned) => typeof cloned === "boolean")

/**
 * Makes a probe, held to the run's end where it is told to hold it and dropped otherwise, refers to it weakly, lets the
 * job that made the reference end (V8 keeps a WeakRef's target to the end of its job), collects the heap, and answers
 * whether the probe is still alive.
 */
export const aliveAfterCollection = probes.entry({ value: yesOrNo, answer: yesOrNo }, (held) => {
	const holding = held ? [new Probe()] : []
	const weak = new WeakRef(holding[0] ?? new Probe())
	return Effect.runPromise(
		Effect.gen(function* () {
			yield* Effect.callback<void>((resume) => {
				setImmediate(() => resume(Effect.void))
			})
			yield* collected
			return weak.deref() !== undefined && holding.length >= 0
		})
	)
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
