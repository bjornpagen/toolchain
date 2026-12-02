import type { Schema } from "effect"
import type { Observation } from "#runner/observe.ts"
import type { KeyedRead } from "#runner/strace.ts"

/**
 * What an isolate (resources/isolate.ts) and its thread (resources/isolate-thread.ts) say to each other, and how the
 * thread finds an entry: nothing here loads a module at run time, so the thread's guard is installed before any module
 * of its own but the guard's loads.
 */

/** What a thread did past its verdict's key in one step (its module's import, a run): runner/observe.ts's acts. */
export type IsolateActs = Readonly<{
	reads: ReadonlyArray<KeyedRead>
	observed: Observation | undefined
}>

/** What a thread sends: its module imported, or a run's outcome, each with what the step did. */
export type IsolateAnswer =
	| Readonly<{ kind: "ready"; acts: IsolateActs }>
	| Readonly<{ kind: "failed"; message: string; acts: IsolateActs }>
	| Readonly<{ kind: "returned"; value: Schema.Json; acts: IsolateActs }>
	| Readonly<{ kind: "threw"; message: string; acts: IsolateActs }>

/** What a thread is sent: run the entry at `index` of its module with `value`. */
export type IsolateRequest = Readonly<{ index: number; value: Schema.Json }>

/** An entry as its thread runs it: its value's JSON in, its answer's JSON out (Isolated step). */
export type Step = (encoded: Schema.Json) => Promise<Schema.Json>

/**
 * Whether an export of `module`'s is its entry at `index` (Isolated): what the isolate's thread finds among the
 * module's exports, which its evaluation made afresh there.
 */
export const isEntryOf = (
	value: unknown,
	module: string,
	index: number
): value is Readonly<{ step: Step }> =>
	typeof value === "object" &&
	value !== null &&
	"module" in value &&
	value.module === module &&
	"index" in value &&
	value.index === index &&
	"step" in value &&
	typeof value.step === "function"
