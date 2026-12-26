import { Array as Arr, String as Str } from "effect"
import { dom } from "#resources/dom.ts"

/**
 * The DOM module of the DOM properties (dom.test.ts): the entries their cases run, each on a page of its own in the
 * module's thread, and what the module read of a window's names as it was imported. The toolchain compiles with no
 * DOM's types, so each entry reaches what a window holds by its name, as a module that renders reads it bare; its
 * timers too, which in a step are the page's clock's (resources/dom-realm.ts), run as the step settles its page and
 * under no time of the machine's.
 */

/**
 * The CPU the pages' DOM may spend opening (property.ts Need budget): a test's own planted need, its thread started,
 * jsdom loaded and this module imported on a page, a test's input. Its open spent 0.6 s of CPU where this module's
 * properties ran alone on a 64-CPU arm64 machine (STARTER, 2026-12-26).
 */
const pagesBudgetMillis = 5000

/** A reader of what crosses: the value where `is` holds of it, refused otherwise. */
const readerOf =
	<A>(what: string, is: (cloned: unknown) => cloned is A) =>
	(cloned: unknown): A => {
		if (!is(cloned)) {
			throw new TypeError(`${String(cloned)} crossed where ${what} was sent`)
		}
		return cloned
	}

/** A reader of one of `values`, each a text. */
const oneOf = <const A extends string>(values: ReadonlyArray<A>) =>
	readerOf(`one of ${Arr.join(values, ", ")}`, (cloned): cloned is A =>
		Arr.some(values, (value) => value === cloned)
	)

/** Readers of what crosses: a text, a finite number, a yes or no, nothing, a list of texts. */
const text = readerOf("a text", (cloned) => typeof cloned === "string")
const number = readerOf(
	"a finite number",
	(cloned): cloned is number => typeof cloned === "number" && Number.isFinite(cloned)
)
const yesOrNo = readerOf("a boolean", (cloned) => typeof cloned === "boolean")
const nothing = readerOf("nothing", (cloned) => cloned === null)
const texts = readerOf(
	"a list of texts",
	(cloned): cloned is ReadonlyArray<string> =>
		Arr.isArray(cloned) && Arr.every(cloned, (each) => typeof each === "string")
)

/** A name of the thread's global object, as a module reads it by its bare name. */
const named = (name: string): unknown => Reflect.get(globalThis, name)

/** A member of something a window made; nothing of what holds no members. */
const memberOf = (holder: unknown, name: string): unknown =>
	(typeof holder === "object" && holder !== null) || typeof holder === "function"
		? Reflect.get(holder, name)
		: undefined

/** A member of something a window made, set. */
const assigned = (holder: unknown, name: string, value: unknown): void => {
	if (typeof holder !== "object" || holder === null) {
		throw new TypeError(`${name} is set on what holds no members`)
	}
	Reflect.set(holder, name, value)
}

/** A member of something a window made, called as its method. */
const calledOn = (holder: unknown, name: string, ...args: Array<unknown>): unknown => {
	const method = memberOf(holder, name)
	if (typeof method !== "function") {
		throw new TypeError(`${name} is no method of what was asked for it`)
	}
	const answered: unknown = Reflect.apply(method, holder, args)
	return answered
}

/** One of the thread's own functions, called by its bare name: a timer of its page's clock, a window's listening. */
const bare = (name: string, ...args: Array<unknown>): unknown => calledOn(globalThis, name, ...args)

/** An instance of a class the thread's global object names, made with `args`. */
const madeOf = (name: string, ...args: Array<unknown>): unknown => {
	const made = named(name)
	if (typeof made !== "function") {
		throw new TypeError(`${name} is no class of the thread's`)
	}
	const instance: unknown = Reflect.construct(made, args)
	return instance
}

/** The pages' DOM. */
export const pages = dom(import.meta.url, pagesBudgetMillis)

/** Names a module that renders reads bare, each a window's and none Node's. */
const NAMES = [
	"document",
	"window",
	"HTMLElement",
	"MutationObserver",
	"getComputedStyle",
	"requestAnimationFrame"
] as const

/** How each of NAMES reads on the thread that asks, now: its type. */
const namesRead = (): string =>
	Arr.join(
		Arr.map(NAMES, (name) => `${name} ${typeof named(name)}`),
		", "
	)

/** How each of NAMES read as this module was imported: on its DOM's thread, on the page its import ran on. */
const AT_IMPORT = namesRead()

/**
 * Answers how a window's names read: as this module was imported, in this step, and whether the step's window holds
 * the document the thread names and is the thread's global object.
 */
export const readsItsNames = pages.entry({ value: nothing, answer: texts }, () => [
	`at its import: ${AT_IMPORT}`,
	`in a step: ${namesRead()}`,
	`its window's document is the document: ${String(memberOf(named("window"), "document") === named("document"))}`,
	`its window is the thread's global object: ${String(named("window") === globalThis)}`
])

/**
 * Answers what its page held as its step began, then leaves `mark` on it everywhere a page holds anything: a node in
 * its body, a key in each of its stores, a member of its window and its document's title.
 */
export const leavesItsMark = pages.entry({ value: text, answer: texts }, (mark) => {
	const document = named("document")
	const window = named("window")
	const body = memberOf(document, "body")
	const found = [
		`${String(memberOf(memberOf(body, "children"), "length"))} nodes in its body`,
		`${String(memberOf(named("localStorage"), "length"))} keys in its local store`,
		`${String(memberOf(named("sessionStorage"), "length"))} keys in its session's`,
		`its window's mark is ${String(memberOf(window, "mark"))}`,
		`its title is "${String(memberOf(document, "title"))}"`
	]
	calledOn(body, "append", calledOn(document, "createElement", "p"))
	calledOn(named("localStorage"), "setItem", mark, mark)
	calledOn(named("sessionStorage"), "setItem", mark, mark)
	assigned(window, "mark", mark)
	assigned(document, "title", mark)
	return found
})

/**
 * Schedules one of everything a page's clock holds, a timeout set by a timeout `later` ms after it among them, and one
 * timeout it clears; settles its page; and answers what ran, in the order it ran.
 */
export const schedules = pages.entry({ value: number, answer: texts }, (later, page) => {
	const ran: Array<string> = []
	bare(
		"setTimeout",
		() => {
			ran.push("the timeout of 50 ms")
			bare("setTimeout", () => ran.push("the timeout it set"), later)
		},
		50
	)
	bare("setTimeout", () => ran.push("the timeout of 55 ms"), 55)
	bare("setTimeout", () => ran.push("the timeout of no delay"), 0)
	bare("setImmediate", () => ran.push("the immediate"))
	bare("requestAnimationFrame", () => ran.push("the animation frame"))
	queueMicrotask(() => ran.push("the microtask"))
	bare("setTimeout", () => ran.push("the timeout of an hour"), 3_600_000)
	bare(
		"clearTimeout",
		bare("setTimeout", () => ran.push("the timeout it cleared"), 5)
	)
	ran.push("its own code")
	return page.settled().then(() => ran)
})

/** Does nothing: what a timer left scheduled would have run. */
const idle = (): undefined => undefined

/** What a step leaves scheduled on its page as it returns (leavesScheduled). */
export const LEFT = [
	"nothing",
	"a timeout",
	"an interval",
	"an immediate",
	"an animation frame"
] as const

export type Left = (typeof LEFT)[number]

/** Leaves `left` scheduled on its page, or nothing, and returns. */
export const leavesScheduled = pages.entry(
	{ value: oneOf(LEFT), answer: nothing },
	(left): null => {
		switch (left) {
			case "nothing":
				return null
			case "a timeout":
				bare("setTimeout", idle, 50)
				return null
			case "an interval":
				bare("setInterval", idle, 10)
				return null
			case "an immediate":
				bare("setImmediate", idle)
				return null
			case "an animation frame":
				bare("requestAnimationFrame", idle)
				return null
		}
	}
)

/**
 * Sets an interval of 10 ms and a timeout of 35, settles its page, clears the interval where it is told to, and
 * answers how many times the interval ticked.
 */
export const ticksUnderATimeout = pages.entry(
	{ value: yesOrNo, answer: number },
	(clears, page) => {
		const ticks = { count: 0 }
		const interval = bare(
			"setInterval",
			() => {
				ticks.count += 1
			},
			10
		)
		bare("setTimeout", idle, 35)
		return page.settled().then(() => {
			if (clears) {
				bare("clearInterval", interval)
			}
			return ticks.count
		})
	}
)

/** A use of a class or an object both Node and a window have (usesAWindowsOwn). */
export const USES = [
	"an event dispatched on a node",
	"a listener under a signal, aborted",
	"a form's data",
	"an exception a node throws",
	"an event dispatched on the window, by bare names",
	"the navigator"
] as const

export type Use = (typeof USES)[number]

/** One use of a class or an object both Node and a window have, by its bare name, on the step's page. */
export const usesAWindowsOwn = pages.entry(
	{ value: oneOf(USES), answer: texts },
	(use): ReadonlyArray<string> => {
		const document = named("document")
		const body = memberOf(document, "body")
		const heard: Array<string> = []
		const hears = (): void => {
			heard.push("its listener heard it")
		}
		switch (use) {
			case "an event dispatched on a node":
				calledOn(body, "addEventListener", "ping", hears)
				calledOn(body, "dispatchEvent", madeOf("Event", "ping"))
				return heard
			case "a listener under a signal, aborted": {
				const controller = madeOf("AbortController")
				calledOn(body, "addEventListener", "ping", hears, {
					signal: memberOf(controller, "signal")
				})
				calledOn(body, "dispatchEvent", madeOf("CustomEvent", "ping"))
				calledOn(controller, "abort")
				calledOn(body, "dispatchEvent", madeOf("CustomEvent", "ping"))
				return heard
			}
			case "a form's data": {
				const form = calledOn(document, "createElement", "form")
				const input = calledOn(document, "createElement", "input")
				assigned(input, "name", "field")
				assigned(input, "value", "filled")
				calledOn(form, "append", input)
				return [`its field is ${String(calledOn(madeOf("FormData", form), "get", "field"))}`]
			}
			case "an exception a node throws": {
				const thrown = named("DOMException")
				try {
					calledOn(document, "createElement", "no name")
					return ["nothing was thrown"]
				} catch (error) {
					return [
						`a DOMException was thrown: ${String(typeof thrown === "function" && error instanceof thrown)}`
					]
				}
			}
			case "an event dispatched on the window, by bare names":
				bare("addEventListener", "ping", hears)
				bare("dispatchEvent", madeOf("Event", "ping"))
				return heard
			case "the navigator":
				return [
					`its agent names jsdom: ${String(Str.includes("jsdom")(String(memberOf(named("navigator"), "userAgent"))))}`
				]
		}
	}
)

/** What a step does that jsdom reports in its page, or that its page's clock throws (isReported). */
export const REPORTED = [
	"a listener throws",
	"a listener throws, and the window's error listener prevents it",
	"an alert",
	"a timeout throws as its page settles"
] as const

export type Reported = (typeof REPORTED)[number]

/** Throws: what a listener or a timeout that fails does. */
const thrower = (): never => {
	throw new Error("boom")
}

/** Does one thing jsdom reports in the step's page, or one its page's clock throws, and returns or settles. */
export const isReported = pages.entry(
	{ value: oneOf(REPORTED), answer: nothing },
	(what, page): null | Promise<null> => {
		const window = named("window")
		const body = memberOf(named("document"), "body")
		switch (what) {
			case "a listener throws":
				calledOn(body, "addEventListener", "ping", thrower)
				calledOn(body, "dispatchEvent", madeOf("Event", "ping"))
				return null
			case "a listener throws, and the window's error listener prevents it":
				calledOn(window, "addEventListener", "error", (event: unknown) =>
					calledOn(event, "preventDefault")
				)
				calledOn(body, "addEventListener", "ping", thrower)
				calledOn(body, "dispatchEvent", madeOf("Event", "ping"))
				return null
			case "an alert":
				calledOn(window, "alert", "read me")
				return null
			case "a timeout throws as its page settles":
				bare("setTimeout", thrower, 5)
				return page.settled().then(() => null)
		}
	}
)
