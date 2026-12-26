/**
 * A module's DOM (resources/dom.ts) is its thread's own (resources/dom-realm.ts): the module is imported, and each of
 * its entries run, on a page of its own, whose window's names the thread answers to; a page holds nothing an earlier
 * step left; what a step schedules runs on its page's clock, in the page's time, only as the step settles its page; a
 * step that returns with work still scheduled, or in whose page jsdom reported anything, fails, naming it; and the
 * DOM's open is keyed by the lockfile above its module and observes nothing. Every property but the last runs its
 * cases on the pages' DOM (dom-entries.fixtures.ts), a kill's mutant reaching the thread from disk as an isolate's does
 * (isolate.test.ts). Oracle: the specification, stated per property (dom.fixtures.ts).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { boolean, finite, int } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import {
	isReported,
	leavesItsMark,
	leavesScheduled,
	pages,
	readsItsNames,
	schedules,
	ticksUnderATimeout,
	usesAWindowsOwn
} from "#resources/dom-entries.fixtures.ts"
import {
	laters,
	leftExpected,
	lefts,
	namesExpected,
	openedExpected,
	openedOf,
	outcomeOf,
	pageExpected,
	reportExpected,
	reports,
	scheduleExpected,
	stepCounts,
	ticksExpected,
	useExpected,
	uses
} from "#resources/dom.fixtures.ts"
import { Scratch } from "#resources/scratch.ts"

/**
 * A module that states a DOM reads a window's names bare, as it is imported and in every step: its import runs on a
 * page, as each entry does, and the worker that runs the property gains none of them. Oracle: the specification.
 */
export const aDomsModuleReadsAWindowsNamesAtItsImportAndInEveryStep = property.exhaust(
	finite(int(1, 3)),
	{
		box: "one to three steps in a row on the pages' DOM, each reading a window's names as its module was imported and now",
		needs: { isolate: pages.need },
		situations: [],
		check:
			({ isolate }) =>
			(steps) =>
				Effect.gen(function* () {
					const page = yield* isolate
					for (let step = 0; step < steps; step += 1) {
						const answered = yield* page.run(readsItsNames, null)
						assert.deepEqual(answered, namesExpected)
					}
					assert.equal(
						Reflect.has(globalThis, "document"),
						false,
						"the worker's own global object names a document"
					)
				}),
		oracle: {
			kind: "specification",
			name: "a window's names are the thread's at its module's import and in each step, and never its worker's"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/resources/isolate-thread.ts",
				original: "\t\t\t\tstaged((): Promise<object> => import(module)).then(\n",
				replacement: "\t\t\t\tunstaged((): Promise<object> => import(module)).then(\n",
				why: "The module is imported on no page, so a renderer that reads `document` as it loads finds none; every name reads undefined at the import and the property fails."
			}
		]
	}
)

/**
 * Each step's page is its own: a step that leaves a node, a key in each store, a member of its window and a title
 * finds none of them left by the step before it. Oracle: the specification.
 */
export const aStepsPageHoldsNothingAnEarlierStepLeft = property.exhaust(finite(int(2, 4)), {
	box: "two to four steps in a row on the pages' DOM, each answering what its page held and then leaving its mark on it",
	needs: { isolate: pages.need },
	situations: [],
	check:
		({ isolate }) =>
		(steps) =>
			Effect.gen(function* () {
				const page = yield* isolate
				for (let step = 0; step < steps; step += 1) {
					const found = yield* page.run(leavesItsMark, `step ${step}`)
					assert.deepEqual(found, pageExpected)
				}
			}),
	oracle: {
		kind: "specification",
		name: "a step's document, stores and window are fresh, whatever earlier steps left on theirs"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: "\treturn { JSDOM, VirtualConsole }\n",
			replacement:
				"\tconst kept: { made: object | undefined } = { made: undefined }\n\treturn {\n\t\tJSDOM: function (...given: Array<unknown>): object {\n\t\t\tconst made: object = kept.made ?? Reflect.construct(JSDOM, given)\n\t\t\tkept.made = made\n\t\t\treturn made\n\t\t},\n\t\tVirtualConsole\n\t}\n",
			why: "Every page is one window, the first made, so a step reads the nodes, keys and title the steps before it left; the property fails."
		}
	]
})

/**
 * A page's clock runs what its step scheduled only as the step settles it, and in the page's time: its microtasks
 * first, then each task at its time, of two due together the one set first, a timeout set by a timeout counted from
 * the time it was set at, an hour's timeout as soon as a millisecond's, and never a timeout cleared. Oracle: the
 * specification (dom.fixtures.ts scheduleExpected).
 */
export const aPagesClockRunsWhatWasScheduledByItsTime = property.exhaust(laters, {
	box: "one of each thing a page's clock holds, a timeout set by the timeout of 50 ms 0 to 10 ms after it among them, the page then settled",
	needs: { isolate: pages.need },
	situations: [],
	check:
		({ isolate }) =>
		(later) =>
			Effect.gen(function* () {
				const page = yield* isolate
				const ran = yield* page.run(schedules, later)
				assert.deepEqual(ran, scheduleExpected(later))
			}),
	oracle: {
		kind: "specification",
		name: "a settled page ran what was scheduled on it by time, then by when it was set, and nothing cleared"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: "\t\tstate.now = Math.max(state.now, task.at)\n",
			replacement: "",
			why: "The page's time never moves, so a timeout set by a timeout is counted from zero and runs before one due earlier than it; every case whose inner timeout is due after the timeout of 55 ms fails."
		},
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: "\t\t\t\ttask.at < first.at ||\n",
			replacement: "\t\t\t\ttask.at > first.at ||\n",
			why: "The clock runs the task due last first, so an hour's timeout runs before one of no delay; the property fails."
		},
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: '\t\t\tif (typeof id === "number") {\n\t\t\t\twaiting.delete(id)\n\t\t\t}\n',
			replacement: "",
			why: "A cleared timeout stays on the clock and runs; the property fails."
		}
	]
})

/**
 * A step that returns with anything still scheduled on its page fails, naming what, when it was due and that its
 * entry set it; a step that leaves nothing returns. Oracle: the specification (dom.fixtures.ts leftExpected).
 */
export const aStepThatLeavesWorkScheduledFailsNamingIt = property.exhaust(lefts, {
	box: "a step that returns having left a timeout, an interval, an immediate, an animation frame or nothing scheduled on its page",
	needs: { isolate: pages.need },
	situations: [],
	check:
		({ isolate }) =>
		(left) =>
			Effect.gen(function* () {
				const page = yield* isolate
				const outcome = yield* outcomeOf(page, leavesScheduled, left)
				assert.deepEqual(outcome, leftExpected(left))
			}),
	oracle: {
		kind: "specification",
		name: "a step fails by each thing left scheduled on its page, named by its kind, its time and its entry"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: "\t\tconst pending = page.clock.pending()\n",
			replacement: "\t\tconst pending: ReadonlyArray<string> = []\n",
			why: "A step's page is closed with what it still had scheduled dropped unseen, so a render whose last effect never ran passes; every case that leaves anything fails."
		},
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: "\treturn Arr.findFirst(frames, (line) => !Str.includes(OWN_FRAME)(line)).pipe(\n",
			replacement:
				"\treturn Arr.findFirst(frames, (line) => Str.includes(OWN_FRAME)(line)).pipe(\n",
			why: "What was left is named by a frame of the realm's own, the clock's, which says nothing of where the entry set it; every case that leaves anything fails."
		}
	]
})

/**
 * An interval ticks in its turn while anything else is scheduled and is never waited out: under a timeout of 35 ms an
 * interval of 10 ticks three times, and it is left scheduled, failing its step, unless the step clears it. Oracle: the
 * specification (dom.fixtures.ts ticksExpected).
 */
export const anIntervalTicksInItsTurnAndIsNeverWaitedOut = property.exhaust(finite(boolean), {
	box: "an interval of 10 ms and a timeout of 35 on a page, settled, the interval then cleared or left",
	needs: { isolate: pages.need },
	situations: [],
	check:
		({ isolate }) =>
		(clears) =>
			Effect.gen(function* () {
				const page = yield* isolate
				const outcome = yield* outcomeOf(page, ticksUnderATimeout, clears)
				assert.deepEqual(outcome, ticksExpected(clears))
			}),
	oracle: {
		kind: "specification",
		name: "an interval ticks once a period until nothing else is scheduled, and is left scheduled then"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: "\t\t\ttask.at = state.now + task.period\n",
			replacement: "\t\t\ttask.at = state.now + 2 * task.period\n",
			why: "An interval ticks every second period, twice under the timeout where a browser's ticks three times; the property fails."
		}
	]
})

/**
 * Of the names Node and a window both have, the ones a window's own methods take, make and throw are the window's on
 * the thread, and the window's methods as an event target are the thread's by their bare names. Oracle: the
 * specification (dom.fixtures.ts useExpected).
 */
export const aWindowsOwnClassesAreTheThreadsByTheirBareNames = property.exhaust(uses, {
	box: "one use, on a page, of a name Node and a window both have: an Event, an AbortController's signal, FormData, DOMException, the window's own listening, the navigator",
	needs: { isolate: pages.need },
	situations: [],
	check:
		({ isolate }) =>
		(use) =>
			Effect.gen(function* () {
				const page = yield* isolate
				const answered = yield* page.run(usesAWindowsOwn, use)
				assert.deepEqual(answered, useExpected(use))
			}),
	oracle: {
		kind: "specification",
		name: "a window's node takes the thread's Event, signal and FormData and throws its DOMException, as a browser's does"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: '\t"Event",\n',
			replacement: "",
			why: "The thread's Event is Node's, which no node of a window dispatches; every case that dispatches one fails."
		},
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: '\t"AbortController",\n',
			replacement: "",
			why: "The thread's AbortController is Node's, whose signal no node of a window listens under; the signal's case fails."
		},
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: "\t\t\t\ttargeted(name)\n",
			replacement: "",
			why: "The thread has no addEventListener of its own, so a module that listens on the window by the bare name finds none; the bare names' case fails."
		}
	]
})

/**
 * What jsdom reports in a step's page fails the step, named: an error no one caught, and what jsdom does not do; an
 * error the window's own error listener prevented is none; and what a task throws as the page settles is the
 * settling's failure. Oracle: the specification (dom.fixtures.ts reportExpected).
 */
export const whatJsdomReportsInAStepsPageFailsTheStep = property.exhaust(reports, {
	box: "a step in whose page a listener throws, a listener throws under the window's preventing error listener, an alert is raised, or a timeout throws as the page settles",
	needs: { isolate: pages.need },
	situations: [],
	check:
		({ isolate }) =>
		(what) =>
			Effect.gen(function* () {
				const page = yield* isolate
				const outcome = yield* outcomeOf(page, isReported, what)
				assert.deepEqual(outcome, reportExpected(what))
			}),
	oracle: {
		kind: "specification",
		name: "a step fails by every error no one caught in its page and by what jsdom does not do, each named"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: "\t\tpage.reported.push(reportText(reported))\n",
			replacement: "",
			why: "What jsdom reports in a page is dropped, so a step in which a listener threw, or which asked for what jsdom does not do, passes; those two cases fail."
		}
	]
})

/**
 * A DOM's open reads the lockfile above its module, once and as a keyable read, and neither it nor a step observes
 * anything past a verdict's key: a property that renders is cached, and answers again when the lockfile, which alone
 * states what jsdom is, reads otherwise. Each case opens the pages' DOM in a fresh Node process that installs the
 * checkout's guard as a worker does (Checkout.dir, so a kill's mutant is what it loads). Oracle: the specification
 * (dom.fixtures.ts openedExpected).
 */
export const aDomsOpenIsKeyedByItsLockfileAndObservesNothing = property.exhaust(stepCounts, {
	box: "the pages' DOM opened in a fresh process under the checkout's guard, one or two steps run on it",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(steps) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const opened = yield* openedOf(scratch, library, steps)
				assert.deepEqual(opened, openedExpected)
			}),
	oracle: {
		kind: "specification",
		name: "a DOM's open makes one keyable read of the lockfile above its module and no observation, nor does a step"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: "\t\t\tfs.readFileSync(lockfile)\n",
			replacement: "",
			why: "Nothing a verdict is keyed by states which jsdom the DOM is, so a property that renders is cached past an upgrade of jsdom; the lockfile's read is missing and the property fails."
		},
		{
			file: "packages/testing/src/resources/dom-realm.ts",
			original: "\t\tif (fs.existsSync(lockfile)) {\n",
			replacement: "\t\tif (fs.statSync(lockfile, { throwIfNoEntry: false }) !== undefined) {\n",
			why: "The lockfile is looked for by its status, which no key holds, so every property that renders observes past its key and is never cached; the property fails."
		}
	]
})
