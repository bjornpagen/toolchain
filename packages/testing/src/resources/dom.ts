import type { Need } from "#property.ts"
import { type Page, pageNow } from "#resources/dom-realm.ts"
import {
	type Crossing,
	type Isolate,
	type Isolated,
	isolateNeed,
	placing
} from "#resources/isolate.ts"

/**
 * An isolate with a DOM (resources/isolate.ts, resources/dom-realm.ts): a thread of a worker's own for the cases of
 * the properties that render, whose global object answers to a window's names (document, window, HTMLElement, each
 * the open page's), and whose timers are a clock each step runs for itself. A component rendered in a worker's own
 * process would need the DOM installed there, on the global object every other property of the worker reads, and
 * would wait real time for what it schedules; here the DOM is the thread's alone, each step opens a page of its own
 * and closes it, and a step ends when its own work has, to the millisecond its clock says and none the machine's.
 *
 * A module states its DOM once, `dom(import.meta.url, budget)`, and exports each function its thread runs as
 * `.entry(crossing, run)`, as an isolate's module does. The thread opens a page and imports the module on it, so the
 * module and everything it imports (a renderer, a component library) load with `document` and `window` in reach by
 * their bare names; then each run opens a page of its own, a fresh document at http://localhost/, and runs the entry
 * with its value and the page. `page.settled()` runs what the entry has scheduled, in the page's time, until no
 * timeout, immediate or animation frame is left, and answers once nothing is: a press, then `await page.settled()`,
 * then what the document shows. An entry that returns with work still scheduled on its page fails its run, naming
 * each timer by where it was set, as does one in whose page an error went uncaught: what a render would have done
 * next is never dropped unseen. The realm's own doc (resources/dom-realm.ts) states the names, the clock and their
 * limits.
 *
 * jsdom is the package's own, never this library's: the thread loads it from where the module resolves it, so a
 * package whose tests state a DOM has `jsdom` among its devDependencies and the DOM's types among its compiler's
 * libraries, and a repository that states none installs nothing. Its verdicts are keyed as an isolate's are, with the
 * lockfile above the module for what no import names (resources/dom-realm.ts).
 */

/** A module's DOM: its need, and the maker of its entries, each run with its value and its step's page. */
export type DomModule = Readonly<{
	module: string
	need: Need<Isolate>
	entry: <A, B>(
		crossing: Crossing<A, B>,
		run: (value: A, page: Page) => B | Promise<B>
	) => Isolated<A, B>
}>

/**
 * `module`'s DOM (the module's doc): `budget` is the CPU, in milliseconds, its open may spend, its thread started,
 * jsdom loaded and the module imported on a page (property.ts Need budget), the module's owner's measured choice.
 */
export const dom = (module: string, budget: number): DomModule => {
	const placed = placing(module)
	/** The page of the step now running, which only a thread that holds a DOM opens. */
	const paged = (): Page => {
		const page = pageNow()
		if (page === undefined) {
			throw new Error(
				`${module}'s entries run on a page, which its DOM's thread alone opens: no page is open here`
			)
		}
		return page
	}
	return {
		module,
		need: isolateNeed(module, "dom", budget),
		entry: (crossing, run) =>
			placed(crossing, (value) =>
				Promise.resolve(value)
					.then(crossing.value)
					.then((read) => run(read, paged()))
			)
	}
}
