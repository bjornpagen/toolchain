import { Effect, Schema, type Scope, Semaphore, String as Str } from "effect"
import { countingOf } from "#coverage.ts"
import type { Need } from "#property.ts"
import type {
	IsolateActs,
	IsolateAnswer,
	IsolateRequest,
	Realm,
	Step
} from "#resources/isolate-protocol.ts"
import { openingOf } from "#runner/collected.ts"
import { guardRecorded, threadStarted, unwatched } from "#runner/observe.ts"
import { NeedFailed } from "#runner/services.ts"

/**
 * A V8 isolate of a worker's own, a worker_threads thread, for the cases of the properties that read the heap: a
 * property that counts what is alive (node:v8 queryObjects, which collects the whole heap and then walks every object
 * on it) reads, in its worker's main isolate, everything every property that worker ran before it left loaded or
 * memoized, so its cost grows with the run and is paid by each case (grizzle's GREEN2 suite: table-retention at 1.4 s a
 * case where it ran 25 cases, 4.6 s at 459). In an isolate of its own a case's heap holds only the modules its entry
 * module loads and what the case makes: queryObjects there costs a scan of that heap alone, whatever else the worker
 * ran.
 *
 * A module that runs in an isolate states it once, `isolate(import.meta.url, budget)`, and exports each function the
 * isolate runs as `.entry(crossing, run)`, in the module's own evaluation, so the isolate's thread, which imports the
 * module afresh, makes the same entries in the same order and finds each among the module's exports by its place. A
 * case takes the module's need (`.need`) and runs an entry with a value (`(yield* isolate).run(entry, value)`): the
 * value crosses to the thread by structured clone and is read there by the entry's reader (Crossing), the entry runs,
 * and what it returns crosses back and is read by its own, or what it threw fails the run. Its module is imported by
 * the property's own module, so it is in the property's closure, which keys its verdict; its acts in the
 * thread are watched by a guard of the thread's own (runner/observe.ts guardInstalled), and every keyable read and
 * first observation of a run is made the running property's (guardRecorded), as if its worker's process had made it;
 * what its module's import does there is the need's, every property's that holds the isolate on the worker, at the
 * need's open and each time a take starts the thread again (runner/collected.ts openingOf).
 *
 * The thread is the runner's own (runner/observe.ts unwatched): one per worker and module, started when the need opens,
 * its module imported in the open, and kept warm for every later case of every property that takes it; one run at a
 * time. A run interrupted (its case's deadline) ends the thread, and so does a thread that dies (its heap exhausted, an
 * exit), each failing the run it was in; the next take starts the module's thread again. Its coverage counts calls
 * where its worker's does (coverage.ts), from before it imports the module, so an entry counts calls (calls.ts
 * processCalls) exactly where the property that runs it holds callCounting, and nowhere else.
 */

/**
 * How an entry's value and answer cross between a worker and its isolate: each by structured clone (what a worker
 * thread's messages carry: plain data, Maps, Sets, typed arrays; never a function, and a class's instance arrives as a
 * plain object), read on its far side by its reader, the entry's owner's: one that narrows or rebuilds what crossed (a
 * Schema's decoder, a narrowing reader of the owner's own), or one that trusts it, where the owner sent the value
 * itself (a test's own data).
 */
export type Crossing<A, B> = Readonly<{
	value: (cloned: unknown) => A
	answer: (cloned: unknown) => B
}>

/**
 * A function an isolate runs: its module, its place among the module's entries, how its value and answer cross, and
 * its step, the function itself between them (what the isolate's thread runs: read the value that crossed, run).
 */
export type Isolated<A, B> = Readonly<{
	module: string
	index: number
	crossing: Crossing<A, B>
	step: Step
}>

/** A case's isolate: runs `entry`, one of its module's, with `value`, in the module's thread. */
export type Isolate = Readonly<{
	run: <A, B>(entry: Isolated<A, B>, value: A) => Effect.Effect<B, IsolateFailed>
}>

/** A module's isolate: its need, and the maker of its entries. */
export type IsolateModule = Readonly<{
	module: string
	need: Need<Isolate>
	entry: <A, B>(crossing: Crossing<A, B>, run: (value: A) => B | Promise<B>) => Isolated<A, B>
}>

/**
 * A run in an isolate that did not return: its entry threw (`threw`, its error's stack, or its text where it has none),
 * its value or answer would not cross by its codec (`threw` as well, the codec's error), or its thread ended
 * under it (`ended`: its heap exhausted, an exit, the case interrupted), naming the module and the entry.
 */
export class IsolateFailed extends Schema.TaggedError<
	IsolateFailed,
	{ readonly brand: unique symbol }
>()("IsolateFailed", {
	module: Schema.String,
	entry: Schema.Finite,
	kind: Schema.Literals(["threw", "ended"]),
	message: Schema.String
}) {}

/** The thread's entry module: it installs the thread's guard, imports the module and runs what it is sent. */
const THREAD = new URL("./isolate-thread.ts", import.meta.url)

/** What every isolate need's key begins with: by it the mutator knows a property whose code an isolate loads. */
const ISOLATE_KEY = "@bjornpagen/testing/resources isolate "

/**
 * The key of `module`'s isolate need in `realm`: a module's thread with a DOM is another thread than its thread
 * without, so a need of each never shares one.
 */
const isolateKeyOf = (module: string, realm: Realm): string => {
	switch (realm) {
		case "node":
			return `${ISOLATE_KEY}${module}`
		case "dom":
			return `${ISOLATE_KEY}with a DOM ${module}`
	}
}

/**
 * Whether a need is an isolate's (isolateKeyOf): its thread imports the property's code afresh, out of reach of its
 * worker's module hook, so a mutant reaches it on disk alone (mutate/checkout.ts loadingOf).
 */
export const isIsolateKey = (key: string): boolean => Str.startsWith(ISOLATE_KEY)(key)

/** What a thread's step did, made the running property's acts, as if its worker's process had made them. */
const recorded = (acts: IsolateActs): void => {
	guardRecorded(acts.reads, acts.observed, "an isolate's thread")
}

/** A running thread: its worker, the answer it is waited for by (one at a time), and why it ended, once it has. */
type Thread = {
	readonly worker: InstanceType<typeof unwatched.Worker>
	waiting:
		| ((answer: IsolateAnswer | Readonly<{ kind: "ended"; message: string }>) => void)
		| undefined
	ended: string | undefined
}

/**
 * A thread of `module`'s in `realm`, started, its module not yet imported: it answers `ready` once it is. Its coverage
 * counts calls where this worker's does (resources/isolate-coverage.ts). The guard is told it runs until it has exited
 * (runner/observe.ts threadStarted), so no case beside it is cleared on the main thread's counters alone.
 */
const started = (module: string, realm: Realm): Thread => {
	const coverage = countingOf()?.mode === "calls" ? "calls" : "none"
	const worker = new unwatched.Worker(THREAD, { workerData: { module, coverage, realm } })
	worker.once("exit", threadStarted())
	const thread: Thread = { worker, waiting: undefined, ended: undefined }
	const end = (message: string): void => {
		if (thread.ended !== undefined) {
			return
		}
		thread.ended = message
		const waiting = thread.waiting
		thread.waiting = undefined
		waiting?.({ kind: "ended", message })
	}
	worker.on("message", (answer: IsolateAnswer) => {
		const waiting = thread.waiting
		thread.waiting = undefined
		waiting?.(answer)
	})
	worker.on("error", (error: Error) => end(error.stack ?? error.message))
	worker.on("exit", (code: number) => end(`its thread exited with code ${code}`))
	return thread
}

/**
 * The thread's next answer; interrupted, the thread is ended (terminated), since what it runs cannot be stopped short
 * of that.
 */
const answerOf = (
	thread: Thread
): Effect.Effect<IsolateAnswer | Readonly<{ kind: "ended"; message: string }>> =>
	Effect.callback((resume) => {
		if (thread.ended !== undefined) {
			resume(Effect.succeed({ kind: "ended", message: thread.ended }))
			return
		}
		thread.waiting = (answer) => resume(Effect.succeed(answer))
		return Effect.promise(() => {
			thread.ended ??= "its case was interrupted"
			thread.waiting = undefined
			return thread.worker.terminate()
		})
	})

/**
 * A thread of `module`'s in `realm` with its module imported, its import's acts the need's whose open, or whose
 * thread's restart, runs it (runner/collected.ts openingOf); or why it is not.
 */
const readied = (module: string, realm: Realm, key: string): Effect.Effect<Thread, NeedFailed> =>
	Effect.gen(function* () {
		const thread = started(module, realm)
		const answer = yield* answerOf(thread)
		switch (answer.kind) {
			case "ready":
				recorded(answer.acts)
				return thread
			case "failed":
				recorded(answer.acts)
				yield* Effect.promise(() => thread.worker.terminate())
				return yield* NeedFailed.make({ need: key, message: answer.message })
			case "ended":
				return yield* NeedFailed.make({ need: key, message: answer.message })
			case "returned":
			case "threw":
				yield* Effect.promise(() => thread.worker.terminate())
				return yield* NeedFailed.make({
					need: key,
					message: `its thread answered ${answer.kind} before it was asked anything`
				})
		}
	})

/**
 * `module`'s isolate in `realm` opened (IsolateModule need, or resources/dom.ts's): its thread started and the module
 * imported, ended when the scope closes; a run ending its thread starts the next run's afresh.
 */
export const isolateOpened = (
	module: string,
	realm: Realm
): Effect.Effect<Isolate, NeedFailed, Scope.Scope> =>
	Effect.gen(function* () {
		const key = isolateKeyOf(module, realm)
		let current = yield* readied(module, realm, key)
		yield* Effect.addFinalizer(() =>
			Effect.promise(() => current.worker.terminate()).pipe(Effect.asVoid)
		)
		const one = yield* Semaphore.make(1)
		const ran = <A, B>(at: Isolated<A, B>, value: A): Effect.Effect<B, IsolateFailed> =>
			Effect.gen(function* () {
				const failed = (kind: "threw" | "ended", message: string) =>
					IsolateFailed.make({ module, entry: at.index, kind, message })
				if (at.module !== module) {
					return yield* failed("threw", `the entry is ${at.module}'s, not the isolate's module's`)
				}
				if (current.ended !== undefined) {
					current = yield* readied(module, realm, key).pipe(
						openingOf(key),
						Effect.mapError((error) => failed("ended", error.message))
					)
				}
				const thread = current
				const request: IsolateRequest = { index: at.index, value }
				yield* Effect.try({
					try: () => thread.worker.postMessage(request, []),
					catch: (error) => failed("threw", `its value does not cross: ${String(error)}`)
				})
				const answer = yield* answerOf(thread)
				switch (answer.kind) {
					case "returned":
						recorded(answer.acts)
						return yield* Effect.try({
							try: () => at.crossing.answer(answer.value),
							catch: (error) => failed("threw", `its answer does not read: ${String(error)}`)
						})
					case "threw":
						recorded(answer.acts)
						return yield* failed("threw", answer.message)
					case "ended":
						return yield* failed("ended", answer.message)
					case "ready":
					case "failed":
						return yield* failed("ended", `its thread answered ${answer.kind} to a run`)
				}
			})
		const isolated: Isolate = {
			run: (at, value) => one.withPermits(1)(ran(at, value))
		}
		return isolated
	})

/**
 * The maker of `module`'s entries, each placed after the last made: an entry of `crossing` whose thread runs `step`
 * (Isolated).
 */
export const placing = (module: string) => {
	let made = 0
	return <A, B>(crossing: Crossing<A, B>, step: Step): Isolated<A, B> => {
		const one: Isolated<A, B> = { module, index: made, crossing, step }
		made += 1
		return one
	}
}

/**
 * `module`'s need in `realm`: its isolate opened there (isolateOpened), `budget` the CPU, in milliseconds, its open
 * may spend, its thread started and the module imported in it (property.ts Need budget).
 */
export const isolateNeed = (module: string, realm: Realm, budget: number): Need<Isolate> => ({
	key: isolateKeyOf(module, realm),
	budget,
	runNeeds: [],
	open: Effect.map(isolateOpened(module, realm), Effect.succeed)
})

/**
 * `module`'s isolate (the module's doc): `budget` is the CPU, in milliseconds, its open may spend, its thread started
 * and the module imported in it (property.ts Need budget), the module's owner's measured choice.
 */
export const isolate = (module: string, budget: number): IsolateModule => {
	const placed = placing(module)
	return {
		module,
		need: isolateNeed(module, "node", budget),
		entry: (crossing, run) =>
			placed(crossing, (value) => Promise.resolve(value).then(crossing.value).then(run))
	}
}
