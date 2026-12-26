import { Array as Arr, Effect, Order, Schema, String as Str } from "effect"
import { element, finite, int } from "#gen.ts"
import type { CheckoutDir } from "#mutate/checkout.ts"
import {
	LEFT,
	type Left,
	pages,
	readsItsNames,
	REPORTED,
	type Reported,
	type Use,
	USES
} from "#resources/dom-entries.fixtures.ts"
import { type Isolate, isolateOpened, type Isolated } from "#resources/isolate.ts"
import { ran } from "#runner/consumer.fixtures.ts"

/**
 * What the DOM properties (dom.test.ts) run and expect: their cases, what came of one run of an entry on a page
 * (dom-entries.fixtures.ts), what the specification says must come of each, and, for what a DOM's open reads, a fresh
 * Node process that installs the checkout's guard as a worker does and opens the pages' DOM.
 */

/**
 * What came of one run of an entry: what it returned; or its failure, by its kind and its error's first line, a place
 * that line names (" at ") cut to whether it lies in the entries' module, since a line and a column are no part of a
 * specification.
 */
export type Outcome<B> =
	| Readonly<{ kind: "returned"; value: B }>
	| Readonly<{ kind: "threw" | "ended"; text: string }>

/** The entries' module, as a stack names a place in it. */
const ENTRIES = "/resources/dom-entries.fixtures.ts:"

/** A failure's text as an Outcome states it. */
const failureOf = (message: string): string => {
	const line = Arr.headNonEmpty(Str.split(message, "\n"))
	const [head, ...places] = Str.split(line, " at ")
	if (!Arr.isArrayNonEmpty(places)) {
		return line
	}
	return `${head} at ${Arr.some(places, Str.includes(ENTRIES)) ? "its entry" : "another place"}`
}

/** One run of `entry` with `value` on a page of `isolate`'s, and what came of it. */
export const outcomeOf = <A, B>(isolate: Isolate, entry: Isolated<A, B>, value: A) =>
	isolate.run(entry, value).pipe(
		Effect.match({
			onSuccess: (returned): Outcome<B> => ({ kind: "returned", value: returned }),
			onFailure: (failed): Outcome<B> => ({ kind: failed.kind, text: failureOf(failed.message) })
		})
	)

/** How a window's names must read in a DOM's thread (readsItsNames): each a window's, at the import as in a step. */
const NAMES_READ =
	"document object, window object, HTMLElement function, MutationObserver function, getComputedStyle function, requestAnimationFrame function"

/** What readsItsNames must answer, by the specification. */
export const namesExpected: ReadonlyArray<string> = [
	`at its import: ${NAMES_READ}`,
	`in a step: ${NAMES_READ}`,
	"its window's document is the document: true",
	"its window is the thread's global object: false"
]

/** What leavesItsMark must answer of any page, by the specification: nothing an earlier step left. */
export const pageExpected: ReadonlyArray<string> = [
	"0 nodes in its body",
	"0 keys in its local store",
	"0 keys in its session's",
	"its window's mark is undefined",
	'its title is ""'
]

/** How long after the timeout of 50 ms the timeout it sets is due: before, with and after the timeout of 55 ms. */
export const laters = finite(int(0, 10))

/**
 * What `schedules` must answer, by the specification: its own code, then its microtask, then what it scheduled by
 * each one's time and, of two due at one time, the one set first; never the timeout it cleared.
 */
export const scheduleExpected = (later: number): ReadonlyArray<string> => {
	const scheduled = [
		{ at: 50, name: "the timeout of 50 ms" },
		{ at: 55, name: "the timeout of 55 ms" },
		{ at: 0, name: "the timeout of no delay" },
		{ at: 0, name: "the immediate" },
		{ at: 1000 / 60, name: "the animation frame" },
		{ at: 3_600_000, name: "the timeout of an hour" },
		{ at: 50 + later, name: "the timeout it set" }
	]
	const byTime = Arr.sortWith(scheduled, (each) => each.at, Order.Number)
	return ["its own code", "the microtask", ...Arr.map(byTime, (each) => each.name)]
}

/** Every case of a step that returns: each thing it may leave scheduled, and nothing. */
export const lefts = finite((source): Left => source.draw(element(LEFT)))

/** A step failed by what its page was left with, as an Outcome states it. */
const leftWith = (what: string): Outcome<null> => ({
	kind: "threw",
	text: `Error: the step's page was left with ${what}`
})

/**
 * What must come of a step that leaves `left` scheduled, by the specification: a step that leaves nothing returns;
 * any other fails, naming what it left, when it was due and where its entry set it.
 */
export const leftExpected = (left: Left): Outcome<null> => {
	const scheduled = (what: string) =>
		leftWith(`work still scheduled as it ended: ${what} at its entry`)
	switch (left) {
		case "nothing":
			return { kind: "returned", value: null }
		case "a timeout":
			return scheduled("a timeout due 50 ms on, set")
		case "an interval":
			return scheduled("an interval of 10 ms, set")
		case "an immediate":
			return scheduled("an immediate set")
		case "an animation frame":
			return scheduled("an animation frame asked for")
	}
}

/**
 * What must come of ticksUnderATimeout, by the specification: the interval ticks at 10, 20 and 30 ms, before the
 * timeout at 35, and no more, a step that clears it returns the three, and one that leaves it fails, naming it.
 */
export const ticksExpected = (clears: boolean): Outcome<number> =>
	clears
		? { kind: "returned", value: 3 }
		: {
				kind: "threw",
				text: "Error: the step's page was left with work still scheduled as it ended: an interval of 10 ms, set at its entry"
			}

/** Every case of a use: each. */
export const uses = finite((source): Use => source.draw(element(USES)))

/**
 * What usesAWindowsOwn must answer of `use`, by the specification: the window's own class does what a browser's does
 * (a listener hears its node's event, once where its signal is aborted before a second; a form's data holds its
 * field; a node throws the DOMException the thread names; the window is listened on by bare names; the navigator is
 * the page's).
 */
export const useExpected = (use: Use): ReadonlyArray<string> => {
	switch (use) {
		case "an event dispatched on a node":
		case "a listener under a signal, aborted":
		case "an event dispatched on the window, by bare names":
			return ["its listener heard it"]
		case "a form's data":
			return ["its field is filled"]
		case "an exception a node throws":
			return ["a DOMException was thrown: true"]
		case "the navigator":
			return ["its agent names jsdom: true"]
	}
}

/** Every case of a report: each. */
export const reports = finite((source): Reported => source.draw(element(REPORTED)))

/**
 * What must come of isReported, by the specification: a listener's throw no one caught fails the step, by the error;
 * one the window's own error listener prevented does not; what jsdom does not do fails it, by what; and what a timeout
 * throws as the page settles is the settling's own failure, and so the step's.
 */
export const reportExpected = (what: Reported): Outcome<null> => {
	switch (what) {
		case "a listener throws":
			return leftWith("an error no one caught: Error: boom")
		case "a listener throws, and the window's error listener prevents it":
			return { kind: "returned", value: null }
		case "an alert":
			return leftWith(
				"what jsdom does not do (not-implemented): Error: Not implemented: Window's alert() method"
			)
		case "a timeout throws as its page settles":
			return { kind: "threw", text: "Error: boom" }
	}
}

/** How many steps a fresh process runs on the pages' DOM it opened: one, or two. */
export const stepCounts = finite(int(1, 2))

/**
 * What a fresh process did as it opened the pages' DOM and ran steps on it: the reads of a lockfile its guard drained,
 * each by its kind and its place from the checkout; its first observation past every key, if any; and what its last
 * step answered.
 */
type Opened = Readonly<{
	reads: ReadonlyArray<string>
	observed: string | null
	answered: ReadonlyArray<string>
}>

/** What the program prints (Opened). */
const Printed = Schema.fromJsonString(
	Schema.Struct({
		reads: Schema.Array(Schema.String),
		observed: Schema.NullOr(Schema.String),
		answered: Schema.Array(Schema.String)
	})
)

/**
 * What the program does in its unit's window: the pages' DOM opened in a scope of its own (closed before it returns),
 * `steps` steps run on it, each reading its names, and the last one's answer.
 */
export const driven = (steps: number): Promise<ReadonlyArray<string>> =>
	Effect.gen(function* () {
		const isolate = yield* isolateOpened(pages.module, "dom")
		let answered: ReadonlyArray<string> = []
		for (let step = 0; step < steps; step += 1) {
			answered = yield* isolate.run(readsItsNames, null)
		}
		return answered
	}).pipe(Effect.scoped, Effect.runPromise)

/**
 * The program a case runs: the checkout's guard installed first, then one unit's window, the DOM opened and `steps`
 * steps driven in it (driven, from the checkout), the reads drained, and what came of it printed as JSON.
 */
const programOf = (checkout: CheckoutDir, steps: number): string => {
	const url = process.getBuiltinModule("node:url")
	const observe = url.pathToFileURL(`${checkout}/src/runner/observe.ts`).href
	const fixtures = url.pathToFileURL(`${checkout}/src/resources/dom.fixtures.ts`).href
	return Arr.join(
		[
			`import { guardInstalled, guardWindow, guardDrain } from "${observe}"`,
			"let observed = null",
			"guardInstalled((observation) => { observed = observed ?? JSON.stringify(observation) })",
			"const path = process.getBuiltinModule('node:path')",
			"const checkout = process.argv[2]",
			`const { driven } = await import("${fixtures}")`,
			"guardWindow({ kind: 'open', property: 'planted' })",
			`const answered = await driven(${steps})`,
			"const reads = guardDrain().reads.filter((read) => read.kind === 'file' && read.path.endsWith('/pnpm-lock.yaml')).map((read) => read.kind + ' ' + path.relative(checkout, read.path))",
			"guardWindow({ kind: 'closed' })",
			"console.log(JSON.stringify({ reads, observed, answered }))",
			""
		],
		"\n"
	)
}

/** The program's unit stopped, should it still run (its exit not judged: a unit that ended is collected already). */
const unitStopped = (directory: string, unit: string) =>
	Effect.ignore(ran(directory, "systemctl", ["--user", "stop", unit], {}))

/**
 * What came of opening the pages' DOM and running `steps` steps on it in a fresh process (programOf), run from the
 * case's own directory, the checkout's library at `checkout` (Checkout.dir, so a kill's mutant is what it loads). The
 * process runs as a transient unit of systemd's, no descendant of the worker that runs the case, whose own guard would
 * trace it, as isolate.fixtures.ts's does.
 */
export const openedOf = (directory: string, checkout: CheckoutDir, steps: number) =>
	Effect.gen(function* () {
		process
			.getBuiltinModule("node:fs")
			.writeFileSync(`${directory}/program.mjs`, programOf(checkout, steps))
		const unit = `dom-fixtures-${process.getBuiltinModule("node:crypto").randomBytes(4).toString("hex")}.service`
		const [, stdout, stderr] = yield* ran(
			directory,
			"systemd-run",
			[
				"--user",
				"--quiet",
				"--wait",
				"--pipe",
				"--collect",
				`--unit=${unit}`,
				`--working-directory=${directory}`,
				"--",
				process.execPath,
				"--disable-warning=ExperimentalWarning",
				`${directory}/program.mjs`,
				checkout
			],
			{}
		).pipe(Effect.ensuring(unitStopped(directory, unit)))
		const printed: Opened = yield* Effect.mapError(
			Schema.decodeEffect(Printed)(Str.trim(stdout)),
			(error) => `the program printed no report (${error.message}): ${stdout} ${stderr}`
		)
		return printed
	}).pipe(Effect.orDie)

/**
 * What must come of a DOM's open and its steps, by the specification: the lockfile above the module read once, a
 * keyable read, as the DOM is installed, and no more however many steps run; nothing observed past every key, jsdom's
 * load and each page's making among what was done; and each step's names a window's.
 */
export const openedExpected: Opened = {
	reads: ["file ../../pnpm-lock.yaml"],
	observed: null,
	answered: namesExpected
}
