import "#resources/isolate-coverage.ts"
import { type IsolateAnswer, type IsolateRequest, isEntryOf } from "#resources/isolate-protocol.ts"
import { guardDrain, guardInstalled, guardWindow, type Observation } from "#runner/observe.ts"

/**
 * An isolate's thread (resources/isolate.ts), started by its worker with its module (workerData.module): its coverage
 * starts first, in its worker's mode (resources/isolate-coverage.ts); it installs a guard of its own next, before any
 * other module loads, so every act of the module and its entries is watched as its
 * worker's own are (runner/observe.ts); then imports the module, whose evaluation makes its entries, and answers
 * `ready`, or `failed` with why the import failed; then runs each entry it is sent, one at a time, found among the
 * module's exports by its place, and answers what it returned or threw. Each answer carries the step's keyable reads
 * and its first observation past every key, which the worker makes the running property's.
 */

/** An error's stack, or its text where it has none. */
const textOf = (error: unknown): string =>
	Error.isError(error) ? (error.stack ?? error.message) : String(error)

/** The module a thread is given to import (workerData.module), if it is given one. */
const moduleOf = (given: unknown): string | undefined =>
	typeof given === "object" &&
	given !== null &&
	"module" in given &&
	typeof given.module === "string"
		? given.module
		: undefined

/** The export of `namespace` that is its module's entry at `index` (isolate-protocol.ts isEntryOf), if one is. */
const entryAt = (namespace: object, module: string, index: number) => {
	for (const key of Reflect.ownKeys(namespace)) {
		const value: unknown = Reflect.get(namespace, key)
		if (isEntryOf(value, module, index)) {
			return value
		}
	}
	return undefined
}

/** The thread's work, from its guard's install to its last answer. */
const threadRun = (): Promise<void> => {
	const threads = process.getBuiltinModule("node:worker_threads")
	const port = threads.parentPort
	const module = moduleOf(threads.workerData)
	if (port === null || module === undefined) {
		throw new Error("an isolate's thread runs only as its worker starts it, given its module")
	}
	const step: { observed: Observation | undefined } = { observed: undefined }
	guardInstalled((observation) => {
		step.observed ??= observation
	})
	/** A step begins: its window opens afresh, so its first observation is told again. */
	const begun = (): void => {
		step.observed = undefined
		guardWindow({ kind: "open", property: "isolate" })
	}
	/** What the step did: its keyable reads, drained, and its first observation. */
	const acts = () => ({ reads: guardDrain().reads, observed: step.observed })
	const answered = (answer: IsolateAnswer): void => {
		port.postMessage(answer, [])
	}
	/** What an entry returned, answered; or, where it does not cross by structured clone, why. */
	const returned = (value: unknown): void => {
		const made = acts()
		try {
			answered({ kind: "returned", value, acts: made })
		} catch (error) {
			answered({
				kind: "threw",
				message: `what it returned does not cross: ${textOf(error)}`,
				acts: made
			})
		}
	}
	/** Runs each entry it is sent, from the module's namespace. */
	const serving = (namespace: object): void => {
		answered({ kind: "ready", acts: acts() })
		port.on("message", (request: IsolateRequest) => {
			begun()
			served(namespace, request)
		})
	}
	/** Runs the entry `request` names and answers what it returned or threw. */
	const served = (namespace: object, request: IsolateRequest): void => {
		const entry = entryAt(namespace, module, request.index)
		if (entry === undefined) {
			answered({
				kind: "threw",
				message: `${module} exports no entry of its isolate at ${request.index}`,
				acts: acts()
			})
			return
		}
		void entry.step(request.value).then(
			(value) => returned(value),
			(error: unknown) => answered({ kind: "threw", message: textOf(error), acts: acts() })
		)
	}
	begun()
	return import(module).then(serving, (error: unknown) =>
		answered({ kind: "failed", message: textOf(error), acts: acts() })
	)
}

await threadRun()
