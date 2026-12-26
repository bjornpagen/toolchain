import "#resources/isolate-coverage.ts"
import { domInstalled, type Staged, unstaged } from "#resources/dom-realm.ts"
import {
	type IsolateAnswer,
	type IsolateRequest,
	isEntryOf,
	type Realm
} from "#resources/isolate-protocol.ts"
import { guardDrain, guardInstalled, guardWindow, type Observation } from "#runner/observe.ts"

/**
 * An isolate's thread (resources/isolate.ts), started by its worker with its module (workerData.module) and its realm
 * (workerData.realm): its coverage starts first, in its worker's mode (resources/isolate-coverage.ts); it installs a
 * guard of its own next, before any other module loads but the realm's, which reads nothing as it loads, so every act
 * of the module and its entries is watched as its worker's own are (runner/observe.ts); then, where its realm is a
 * DOM, installs it (resources/dom-realm.ts), and imports the module, whose evaluation makes its entries, and answers
 * `ready`, or `failed` with why the install or the import failed; then runs each entry it is sent, one at a time,
 * found among the module's exports by its place, and answers what it returned or threw. In a DOM's thread each step,
 * the import as each entry, runs on a page of its own, and a step that leaves work scheduled on its page throws. Each
 * answer carries the step's keyable reads and its first observation past every key, which the worker makes the
 * running property's.
 */

/** An error's stack, or its text where it has none. */
const textOf = (error: unknown): string =>
	Error.isError(error) ? (error.stack ?? error.message) : String(error)

/** What a thread is given to run (workerData): its module, and its realm, Node's alone unless a DOM is named. */
const givenOf = (given: unknown): Readonly<{ module: string; realm: Realm }> | undefined =>
	typeof given === "object" &&
	given !== null &&
	"module" in given &&
	typeof given.module === "string"
		? { module: given.module, realm: "realm" in given && given.realm === "dom" ? "dom" : "node" }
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

/** How a thread of `realm` runs each step of `module`: as it is, or on a page of the DOM installed here for it. */
const stagedOf = (realm: Realm, module: string): Staged => {
	switch (realm) {
		case "node":
			return unstaged
		case "dom":
			return domInstalled(module)
	}
}

/** The thread's work, from its guard's install to its last answer. */
const threadRun = (): Promise<void> => {
	const threads = process.getBuiltinModule("node:worker_threads")
	const port = threads.parentPort
	const given = givenOf(threads.workerData)
	if (port === null || given === undefined) {
		throw new Error("an isolate's thread runs only as its worker starts it, given its module")
	}
	const { module, realm } = given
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
	/** Runs each entry it is sent, from the module's namespace, as `staged` runs a step. */
	const serving = (namespace: object, staged: Staged): void => {
		answered({ kind: "ready", acts: acts() })
		port.on("message", (request: IsolateRequest) => {
			begun()
			served(namespace, staged, request)
		})
	}
	/** Runs the entry `request` names and answers what it returned or threw. */
	const served = (namespace: object, staged: Staged, request: IsolateRequest): void => {
		const entry = entryAt(namespace, module, request.index)
		if (entry === undefined) {
			answered({
				kind: "threw",
				message: `${module} exports no entry of its isolate at ${request.index}`,
				acts: acts()
			})
			return
		}
		void staged(() => entry.step(request.value)).then(
			(value) => returned(value),
			(error: unknown) => answered({ kind: "threw", message: textOf(error), acts: acts() })
		)
	}
	/** The realm's install or the module's import failed: why, answered. */
	const failed = (error: unknown): void => {
		answered({ kind: "failed", message: textOf(error), acts: acts() })
	}
	begun()
	return Promise.resolve()
		.then(() => stagedOf(realm, module))
		.then(
			(staged) =>
				staged((): Promise<object> => import(module)).then(
					(namespace) => serving(namespace, staged),
					failed
				),
			failed
		)
}

await threadRun()
