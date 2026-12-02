import type { Runtime } from "node:inspector"
import { Array as Arr, Effect, Predicate, Record as Rec } from "effect"

/**
 * A census of the heap: how many instances of each of a few classes the calling thread's V8 isolate holds, after a full
 * collection, read in one walk of the heap for every class asked about.
 *
 * V8 reads what is alive only in a query of its heap (HeapProfiler::QueryObjects), and a query costs a whole walk
 * whatever it matches: two unreachable-filtered walks around a forced full collection, ~12 ms of CPU per MB of heap
 * where the collection alone is ~1 (T-QUERYOBJ, 2026-12-02: a 45 MB isolate heap, 530 to 600 ms a query, 50 ms a full
 * collection; ~/.cache/grizzle/T-QUERYOBJ-scratch). node:v8 queryObjects asks it about one class a call, so a count of
 * k classes at one point of a case walked the heap k times. A census asks it once, through the thread's inspector
 * (Runtime.queryObjects over Object.prototype: every object whose prototype chain holds it, which is every object a
 * class makes), and classifies the objects it answers by each class's prototype on their chains, a function among them, so a point of a
 * case costs one walk for all its classes. The walk's own cost is V8's (upstream/v8-queryobjects in the grizzle
 * release cache drafts the fix).
 *
 * Run it synchronously between the steps it measures: the query collects before it walks, so two censuses of one
 * synchronous job differ by exactly what the job between them left alive.
 */

/** A class a census counts, by its prototype: any constructor's, a builtin's among them (Function, Int32Array). */
export type Counted = Readonly<{ prototype: object }>

/**
 * The event the inspector's call emits on `process` with the array of every object the query found: the one way the
 * array reaches this thread's code, which no global names.
 */
const foundEvent = "@bjornpagen/testing/census"

/** The function the inspector calls on the array of every object it found: hands the array to the census. */
const handOver = `function () { process.emit("${foundEvent}", this) }`

/** Posts to the thread's own inspector, which answers before `post` returns, and gives its answer. */
const answered = <A>(post: (reply: (error: Error | null, answer: A) => void) => void): A => {
	const said: Array<Readonly<{ error: Error | null; answer: A }>> = []
	post((error, answer) => {
		said.push({ error, answer })
	})
	const [heard] = said
	if (heard === undefined) {
		throw new Error("the census's inspector did not answer within its post")
	}
	if (heard.error !== null) {
		throw heard.error
	}
	return heard.answer
}

/** The remote object an answer names, refused where it names none. */
const named = (id: string | undefined, what: string): string => {
	if (id === undefined) {
		throw new Error(`the census's inspector named no ${what}`)
	}
	return id
}

/**
 * Whether `object` is a class's prototype (its own `constructor`'s `prototype`, read without running a getter): no
 * instance of the classes up its chain, though they are on it, as a subclass's prototype holds its base's.
 */
const isAPrototype = (object: object): boolean => {
	const made: unknown = Object.getOwnPropertyDescriptor(object, "constructor")?.value
	return (
		Predicate.isFunction(made) &&
		Object.getOwnPropertyDescriptor(made, "prototype")?.value === object
	)
}

/**
 * Counts into `counts` each object of `found` under every class of `asked` whose prototype is on its chain, a class's
 * own prototype under none. Made once, not by each census: its loop over the heap is hot, and V8 compiles it
 * concurrently on another thread (on-stack replacement), whose job holds the function it compiles until it is done, so
 * a census's own classifier was alive at the next census's walk or not as the job ran on (T-QUERYOBJ: one function more
 * or less over twenty censuses of one heap); this one is alive always.
 */
const classified = <K extends string>(
	found: unknown,
	asked: ReadonlyArray<readonly [K, Counted]>,
	counts: Record<K, number>
): void => {
	if (!Arr.isArray(found)) {
		return
	}
	for (const object of found) {
		if (!(typeof object === "function" || Predicate.isObject(object)) || isAPrototype(object)) {
			continue
		}
		for (const [key, of] of asked) {
			if (Object.prototype.isPrototypeOf.call(of.prototype, object)) {
				counts[key] += 1
			}
		}
	}
}

/** A count before a census: none. Made once, so no census makes a function of its own for it. */
const none = (): number => 0

/**
 * How many instances of each class in `classes` the calling thread's isolate holds after a full collection, by the
 * class's key, from one walk of the heap: an object is an instance of every class whose prototype is on its chain, a class's own
 * prototype of none.
 */
export const census = <const K extends string>(
	classes: Readonly<Record<K, Counted>>
): Readonly<Record<K, number>> => {
	const counts: Record<K, number> = Rec.map(classes, none)
	const handed: Array<unknown> = []
	const received = (found: unknown): void => {
		handed.push(found)
	}
	const { Session } = process.getBuiltinModule("node:inspector")
	const session = new Session()
	session.connect()
	process.on(foundEvent, received)
	try {
		const prototype = named(
			answered<Runtime.EvaluateReturnType>((reply) =>
				session.post("Runtime.evaluate", { expression: "Object.prototype" }, reply)
			).result.objectId,
			"Object.prototype"
		)
		const found = named(
			answered<Runtime.QueryObjectsReturnType>((reply) =>
				session.post("Runtime.queryObjects", { prototypeObjectId: prototype }, reply)
			).objects.objectId,
			"array of the objects it found"
		)
		answered<Runtime.CallFunctionOnReturnType>((reply) =>
			session.post(
				"Runtime.callFunctionOn",
				{ objectId: found, functionDeclaration: handOver },
				reply
			)
		)
	} finally {
		process.off(foundEvent, received)
		session.disconnect()
	}
	for (const found of handed) {
		classified(found, Rec.toEntries(classes), counts)
	}
	return counts
}

/**
 * A full collection of the calling thread's isolate, the whole of what a census does but its walks: through its
 * inspector (HeapProfiler.collectGarbage, V8's collection of all it can collect, which it runs as a task of its own once
 * the stack is left, so it settles later), so a property that only needs the heap collected, its weak references' dead
 * targets cleared, pays a collection and not a census (two walks beside it).
 */
export const collected: Effect.Effect<void> = Effect.acquireUseRelease(
	Effect.sync(() => {
		const { Session } = process.getBuiltinModule("node:inspector/promises")
		const session = new Session()
		session.connect()
		return session
	}),
	(session) => Effect.asVoid(Effect.promise(() => session.post("HeapProfiler.collectGarbage"))),
	(session) =>
		Effect.sync(() => {
			session.disconnect()
		})
)
