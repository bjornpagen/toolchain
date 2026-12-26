import { Array as Arr, Option, String as Str } from "effect"

/**
 * The DOM of an isolate's thread, for a module that states one (resources/dom.ts): jsdom's, loaded from where the
 * module's own package resolves it, and the thread's timers made a clock of the page's own, so a step is run to its
 * end by what it schedules and by no wall time. The thread (resources/isolate-thread.ts) installs it once, in its
 * import step's window, and runs every step, the module's import and each entry, on a page of its own (Staged).
 *
 * A page is a fresh window and document, at http://localhost/, opened as the step begins and closed as it ends, so no
 * step sees what an earlier one left in a document, a store or a clock. What a module keeps of its import's page (a
 * node, the document) is that closed page's.
 *
 * The page's names are the thread's while it is open. Every name a window has that Node's global object lacks
 * (document, window, HTMLElement, MutationObserver, getComputedStyle) is an accessor on the thread's global object
 * that reads and writes the open page's window, so a module reads `document` by its bare name, at its import and in
 * each step, as it would in a browser. Of the names both have, the ones a window's own methods take, make and throw
 * are the window's too (WINDOWS: an Event to dispatch, a signal to listen under, a DOMException to catch, FormData of
 * a form, the stores, the navigator), and every other stays Node's (fetch, URL, TextEncoder, structuredClone,
 * MessageChannel, performance, console, crypto), the window's console being the thread's too. The thread's global
 * object is still Node's, not the window: `window !== globalThis`, and a name a step adds to one is not on the other.
 *
 * The clock: setTimeout, setInterval, setImmediate, requestAnimationFrame and what clears each are one function each
 * for the thread's life (a library keeps the one it read as it loaded: React's scheduler its setImmediate), which
 * schedule on the open page's clock and are Node's own while no page is open. Nothing scheduled on a page runs until
 * its step asks: `settled()` runs every microtask queued, then the earliest scheduled task, moving the page's time to
 * it, again and again until no timeout, immediate or animation frame is left; an interval ticks in its turn and is
 * never waited out. Ids are numbers, as a browser's, and a frame comes at the next sixtieth of a second.
 *
 * A step that returns is judged as its page closes, and fails, naming each, by anything still scheduled on its clock
 * (its kind and where it was set, an interval among them) and by anything jsdom reported in its page: an error no one
 * caught (a listener's throw that no `error` listener prevented), and what jsdom does not do (a navigation, a
 * stylesheet it cannot parse), since a step that passed over either says nothing of what a browser would have done.
 *
 * Its limits: the pump is explicit, so an entry that awaits what only a timer answers, without `settled()`, waits to
 * its case's deadline, Effect's own yields to its scheduler among them, and a chain of timeouts that never ends does
 * too; Date and performance read the machine's clock, not the page's; what a MessageChannel or real input and output
 * schedule is outside the clock; jsdom lays nothing out and animates nothing; and the thread stays warm, so a
 * library's module state lasts from step to step.
 *
 * What it loads is keyed by a read: no import names jsdom, so nothing in a property's closure states its version or
 * that of what it loads, and the install reads the nearest pnpm-lock.yaml above the module, a keyable read of the
 * step (runner/observe.ts), by which the property's verdict answers only while the lockfile reads alike.
 */

/** A step's page, as the entry the step runs is given it (resources/dom.ts). */
export type Page = Readonly<{
	/**
	 * Runs what the page's code has scheduled, in the page's time, until no timeout, immediate or animation frame is
	 * left: every microtask first, then the earliest task, again and again. Rejects with what a task threw.
	 */
	settled: () => Promise<void>
}>

/**
 * How a thread runs one step, its module's import or an entry of it: `run` on a page opened for it, the page judged
 * and closed when `run` settles; or, in a thread that holds no DOM, `run` alone.
 */
export type Staged = <A>(run: () => Promise<A>) => Promise<A>

/** A step run with no page: how a thread that holds no DOM runs each. */
export const unstaged: Staged = (run) => run()

/** A callable, as a timer's handler or a window's method is called. */
type Callable = (...args: Array<unknown>) => unknown

/** Whether a value is callable. */
const isCallable = (value: unknown): value is Callable => typeof value === "function"

/** Node's own timers, as the thread had them when this module loaded: what the thread's are while no page is open. */
const native = {
	setTimeout: globalThis.setTimeout,
	clearTimeout: globalThis.clearTimeout,
	setInterval: globalThis.setInterval,
	clearInterval: globalThis.clearInterval,
	setImmediate: globalThis.setImmediate,
	clearImmediate: globalThis.clearImmediate
} as const

/**
 * One turn of the thread's own event loop: every microtask queued before it has run, and each that those queued. It
 * is Node's own immediate, and a promise of the thread's own, since Effect's runtime schedules by the very timers a
 * page's clock holds.
 */
const turn = (): Promise<void> => {
	const { promise, resolve } = Promise.withResolvers<void>()
	native.setImmediate(resolve)
	return promise
}

/**
 * The time between two animation frames, in milliseconds: a display's sixty a second, the rate jsdom's own
 * requestAnimationFrame keeps where a page pretends to be visual, which a page here does.
 */
const FRAME_MILLIS = 1000 / 60

/** What a page's clock holds: a timeout, an interval, an immediate, an animation frame asked for. */
type Kind = "timeout" | "interval" | "immediate" | "frame"

/**
 * One thing scheduled on a page's clock: when it is due, in the page's time; its period, an interval's; its place
 * among those due at one time; what running it calls; and where it was set, an error made there for its stack.
 */
type Task = {
	readonly id: number
	readonly kind: Kind
	at: number
	readonly period: number
	order: number
	readonly run: () => void
	readonly set: Error
}

/**
 * A page's clock: what its step scheduled, run only as the step asks (Page settled). Each setter takes what the
 * thread's timer of its name was given, a handler, a delay where it has one, and what the handler is called with.
 */
type Clock = Readonly<{
	timeout: (handler: unknown, delay: unknown, ...args: Array<unknown>) => number
	interval: (handler: unknown, delay: unknown, ...args: Array<unknown>) => number
	immediate: (handler: unknown, ...args: Array<unknown>) => number
	frame: (handler: unknown) => number
	clear: (id: unknown) => void
	settled: () => Promise<void>
	pending: () => ReadonlyArray<string>
	dropped: () => void
}>

/** This module's path as a stack names it: a frame of its own is no place a step set anything. */
const OWN_FRAME = "/resources/dom-realm.ts"

/** What a stack's frame begins with, before the place it names. */
const FRAME_HEAD = "at "

/** Where a task was set: the first frame of its stack outside this module, as the stack words it. */
const siteOf = (set: Error): string => {
	const frames = Arr.drop(Str.split(set.stack ?? "", "\n"), 1)
	return Arr.findFirst(frames, (line) => !Str.includes(OWN_FRAME)(line)).pipe(
		Option.match({
			onNone: () => "a place its stack does not name",
			onSome: (frame) => {
				const text = Str.trim(frame)
				return Str.startsWith(FRAME_HEAD)(text) ? Str.slice(FRAME_HEAD.length)(text) : text
			}
		})
	)
}

/** A delay as a timer takes it: a finite number of milliseconds, none below zero; anything else is zero. */
const delayOf = (delay: unknown): number => {
	const millis = Number(delay)
	return Number.isFinite(millis) ? Math.max(0, millis) : 0
}

/** A timer's handler, as running it calls it. One that is no function is refused. */
const handlerOf = (handler: unknown): Callable => {
	if (!isCallable(handler)) {
		throw new TypeError("a timer's handler is a function: a page's clock compiles no text")
	}
	return handler
}

/** A task still scheduled as a step ends, in words: its kind, when it was due, and where it was set. */
const pendingText = (task: Task, now: number): string => {
	switch (task.kind) {
		case "timeout":
			return `a timeout due ${Math.round(task.at - now)} ms on, set at ${siteOf(task.set)}`
		case "interval":
			return `an interval of ${Math.round(task.period)} ms, set at ${siteOf(task.set)}`
		case "immediate":
			return `an immediate set at ${siteOf(task.set)}`
		case "frame":
			return `an animation frame asked for at ${siteOf(task.set)}`
	}
}

/** A clock at time zero with nothing scheduled. */
const clockOf = (): Clock => {
	const waiting = new Map<number, Task>()
	const state = { now: 0, made: 0, placed: 0 }
	const add = (kind: Kind, at: number, period: number, run: () => void): number => {
		state.made += 1
		state.placed += 1
		waiting.set(state.made, {
			id: state.made,
			kind,
			at,
			period,
			order: state.placed,
			run,
			set: new Error("set")
		})
		return state.made
	}
	/** The task due first, by time and then by when it was placed, while anything but an interval is left. */
	const due = (): Task | undefined => {
		let first: Task | undefined
		let oneShot = false
		for (const task of waiting.values()) {
			oneShot ||= task.kind !== "interval"
			if (
				first === undefined ||
				task.at < first.at ||
				(task.at === first.at && task.order < first.order)
			) {
				first = task
			}
		}
		return oneShot ? first : undefined
	}
	/** Runs `task` at its time: an interval is placed again a period on, anything else is spent. */
	const ran = (task: Task): void => {
		state.now = Math.max(state.now, task.at)
		if (task.kind === "interval") {
			state.placed += 1
			task.at = state.now + task.period
			task.order = state.placed
		} else {
			waiting.delete(task.id)
		}
		task.run()
	}
	const settled = (): Promise<void> =>
		turn().then(() => {
			const task = due()
			if (task === undefined) {
				return
			}
			ran(task)
			return settled()
		})
	return {
		timeout: (handler, delay, ...args) => {
			const call = handlerOf(handler)
			return add("timeout", state.now + delayOf(delay), 0, () => {
				call(...args)
			})
		},
		/** An interval's period is a millisecond at least, so time moves on under one and what is due after it comes. */
		interval: (handler, delay, ...args) => {
			const call = handlerOf(handler)
			const period = Math.max(1, delayOf(delay))
			return add("interval", state.now + period, period, () => {
				call(...args)
			})
		},
		immediate: (handler, ...args) => {
			const call = handlerOf(handler)
			return add("immediate", state.now, 0, () => {
				call(...args)
			})
		},
		/** A frame's handler is called with its time, as a browser's is. */
		frame: (handler) => {
			const call = handlerOf(handler)
			const at = (Math.floor(state.now / FRAME_MILLIS) + 1) * FRAME_MILLIS
			return add("frame", at, 0, () => {
				call(at)
			})
		},
		clear: (id) => {
			if (typeof id === "number") {
				waiting.delete(id)
			}
		},
		settled,
		pending: () => Array.from(waiting.values(), (task) => pendingText(task, state.now)),
		dropped: () => {
			waiting.clear()
		}
	}
}

/** A page open on this thread: its clock; its window, once jsdom has made it; and what jsdom reported in it, in words. */
type Open = {
	readonly clock: Clock
	window: object | undefined
	readonly reported: Array<string>
}

/** This thread's stage: the page of the step now running on it, where one runs. */
const stage: { page: Open | undefined } = { page: undefined }

/** The page of the step now running on this thread, as its entry is given it; none where no page is open. */
export const pageNow = (): Page | undefined => {
	const page = stage.page
	return page === undefined ? undefined : { settled: page.clock.settled }
}

/** The names the thread's timers go by, each a function of the thread's for its whole life. */
const CLOCK_NAMES = [
	"setTimeout",
	"clearTimeout",
	"setInterval",
	"clearInterval",
	"setImmediate",
	"clearImmediate",
	"requestAnimationFrame",
	"cancelAnimationFrame"
] as const

/** The thread's timers' names, as a set. */
const CLOCK: ReadonlySet<string> = new Set(CLOCK_NAMES)

/**
 * The thread's own that each page's window is given in place of its own: the timers a window has, so what a page's
 * code schedules through its window is on the page's clock, and the console.
 */
const WINDOW_TAKES: ReadonlyArray<string> = [
	"setTimeout",
	"clearTimeout",
	"setInterval",
	"clearInterval",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"console"
]

/** A window's own methods as an event target, which a module calls by their bare names on its global object. */
const TARGET_NAMES = ["addEventListener", "removeEventListener", "dispatchEvent"] as const

/**
 * Of the names Node's global object has too, the window's own: what its methods take, make and throw, its stores and
 * its navigator. A window's node dispatches only its own realm's Event, listens under its own AbortSignal and throws
 * its own DOMException, so a module that names one by its bare name must get the window's.
 */
const WINDOWS: ReadonlySet<string> = new Set([
	"EventTarget",
	"Event",
	"CustomEvent",
	"CloseEvent",
	"ErrorEvent",
	"MessageEvent",
	"AbortController",
	"AbortSignal",
	"DOMException",
	"QuotaExceededError",
	"Blob",
	"File",
	"FormData",
	"Storage",
	"localStorage",
	"sessionStorage",
	"Navigator",
	"navigator"
])

/** The document every page opens with, and the address it opens at. */
const DOCUMENT = "<!doctype html><html><head></head><body></body></html>"
const ADDRESS = "http://localhost/"

/** The lockfile's name: pnpm's, the one package manager a repository of this toolchain installs with. */
const LOCKFILE = "pnpm-lock.yaml"

/**
 * Reads the nearest lockfile above `module`, each directory's probed on the way: a keyable read of the step that
 * installs the DOM (the module's doc). No lockfile above the module fails the install, since nothing would then state
 * what jsdom is.
 */
const keyed = (module: string): void => {
	const fs = process.getBuiltinModule("node:fs")
	const path = process.getBuiltinModule("node:path")
	const from = process.getBuiltinModule("node:url").fileURLToPath(module)
	const found = (directory: string): void => {
		const lockfile = path.join(directory, LOCKFILE)
		if (fs.existsSync(lockfile)) {
			fs.readFileSync(lockfile)
			return
		}
		const parent = path.dirname(directory)
		if (parent === directory) {
			throw new Error(
				`no ${LOCKFILE} stands above ${from}: nothing states which jsdom its DOM is, so no verdict of it could be keyed`
			)
		}
		found(parent)
	}
	found(path.dirname(from))
}

/** jsdom's two classes a page is made of, as `module`'s own package resolves jsdom. */
const jsdomOf = (module: string): Readonly<{ JSDOM: Callable; VirtualConsole: Callable }> => {
	const require = process.getBuiltinModule("node:module").createRequire(module)
	const loaded = ((): unknown => {
		try {
			return require("jsdom")
		} catch (error) {
			throw new Error(
				`${module} states a DOM, and jsdom does not load from it: a package whose tests state one has jsdom among its own devDependencies`,
				{ cause: error }
			)
		}
	})()
	const holder = typeof loaded === "object" && loaded !== null ? loaded : {}
	const JSDOM: unknown = Reflect.get(holder, "JSDOM")
	const VirtualConsole: unknown = Reflect.get(holder, "VirtualConsole")
	if (!isCallable(JSDOM) || !isCallable(VirtualConsole)) {
		throw new Error(`the jsdom ${module} loads exports no JSDOM and VirtualConsole`)
	}
	return { JSDOM, VirtualConsole }
}

/** A member of an object jsdom made, called as its method. */
const called = (holder: object, name: string, ...args: Array<unknown>): unknown => {
	const method: unknown = Reflect.get(holder, name)
	if (!isCallable(method)) {
		throw new TypeError(`jsdom's ${name} is no function`)
	}
	return Reflect.apply(method, holder, args)
}

/** An error's stack, or its text where it has none. */
const textOf = (error: unknown): string =>
	Error.isError(error) ? (error.stack ?? error.message) : String(error)

/** What jsdom reported in a page (its virtual console's `jsdomError`), in words. */
const reportText = (reported: unknown): string => {
	const holder = typeof reported === "object" && reported !== null ? reported : {}
	const kind: unknown = Reflect.get(holder, "type")
	return kind === "unhandled-exception"
		? `an error no one caught: ${textOf(Reflect.get(holder, "cause") ?? reported)}`
		: `what jsdom does not do (${String(kind)}): ${textOf(reported)}`
}

/** One of Node's own clears. */
type Clear = (typeof native)["clearTimeout" | "clearInterval" | "clearImmediate"]

/** Clears `id`: a number is a page's clock's, anything else what Node's own `clear` gave while no page was open. */
const cleared = (clear: Clear, id: unknown): void => {
	if (typeof id === "number") {
		stage.page?.clock.clear(id)
		return
	}
	Reflect.apply(clear, globalThis, [id])
}

/**
 * The thread's timers, installed once: each schedules on the open page's clock, and is Node's own while no page is
 * open, but an animation frame, which Node has none of.
 */
const timersInstalled = (): void => {
	const timers: Record<(typeof CLOCK_NAMES)[number], Callable> = {
		setTimeout: (...given) => {
			const set = stage.page === undefined ? native.setTimeout : stage.page.clock.timeout
			const id: unknown = Reflect.apply(set, globalThis, given)
			return id
		},
		setInterval: (...given) => {
			const set = stage.page === undefined ? native.setInterval : stage.page.clock.interval
			const id: unknown = Reflect.apply(set, globalThis, given)
			return id
		},
		setImmediate: (...given) => {
			const set = stage.page === undefined ? native.setImmediate : stage.page.clock.immediate
			const id: unknown = Reflect.apply(set, globalThis, given)
			return id
		},
		requestAnimationFrame: (handler) => {
			if (stage.page === undefined) {
				throw new Error("requestAnimationFrame was called with no page open: Node has no frames")
			}
			return stage.page.clock.frame(handler)
		},
		clearTimeout: (id) => cleared(native.clearTimeout, id),
		clearInterval: (id) => cleared(native.clearInterval, id),
		clearImmediate: (id) => cleared(native.clearImmediate, id),
		cancelAnimationFrame: (id) => {
			stage.page?.clock.clear(id)
		}
	}
	for (const name of CLOCK_NAMES) {
		Object.defineProperty(globalThis, name, {
			value: timers[name],
			configurable: true,
			writable: true,
			enumerable: true
		})
	}
}

/**
 * Installs the DOM on this thread for `module` (the module's doc), in the step that calls it: the lockfile read,
 * jsdom loaded, the thread's timers made the pages'. What it returns runs one step on a page of its own.
 */
export const domInstalled = (module: string): Staged => {
	keyed(module)
	const jsdom = jsdomOf(module)
	const host: Record<string, unknown> = globalThis
	const threadNames = new Set(Object.getOwnPropertyNames(globalThis))
	const installed = new Set<string>()
	timersInstalled()

	/** A window's name made the thread's: an accessor onto the open page's window, the thread's own value while none is. */
	const named = (name: string, enumerable: boolean): void => {
		const held = Object.getOwnPropertyDescriptor(globalThis, name)
		const own = (): unknown => {
			if (held === undefined) {
				return undefined
			}
			const getter: unknown = Reflect.get(held, "get")
			const value: unknown = isCallable(getter) ? Reflect.apply(getter, globalThis, []) : held.value
			return value
		}
		Object.defineProperty(globalThis, name, {
			get: (): unknown => {
				const window = stage.page?.window
				return window === undefined ? own() : Reflect.get(window, name)
			},
			set: (value: unknown): void => {
				const window = stage.page?.window
				if (window !== undefined) {
					Reflect.set(window, name, value)
				}
			},
			configurable: true,
			enumerable
		})
	}

	/** A window's method as an event target made the thread's: the open page's window's, called on it. */
	const targeted = (name: string): void => {
		Object.defineProperty(globalThis, name, {
			value: (...given: Array<unknown>): unknown => {
				const window = stage.page?.window
				if (window === undefined) {
					throw new Error(`${name} was called with no page open`)
				}
				return called(window, name, ...given)
			},
			configurable: true,
			writable: true,
			enumerable: true
		})
	}

	/** Each of `window`'s names the thread does not yet answer by, made the thread's (the module's doc). */
	const namesOf = (window: object): void => {
		for (const name of Object.getOwnPropertyNames(window)) {
			const skipped =
				Str.startsWith("_")(name) ||
				installed.has(name) ||
				CLOCK.has(name) ||
				(threadNames.has(name) && !WINDOWS.has(name))
			if (!skipped) {
				installed.add(name)
				named(name, Object.getOwnPropertyDescriptor(window, name)?.enumerable === true)
			}
		}
		for (const name of TARGET_NAMES) {
			if (!installed.has(name)) {
				installed.add(name)
				targeted(name)
			}
		}
	}

	/** A page's console as jsdom reports to it: each report is kept, in words, for the step's end. */
	const consoleOf = (page: Open): object => {
		const virtual: unknown = Reflect.construct(jsdom.VirtualConsole, [])
		if (typeof virtual !== "object" || virtual === null) {
			throw new TypeError("jsdom's VirtualConsole made no object")
		}
		called(virtual, "on", "jsdomError", (reported: unknown): void => {
			page.reported.push(reportText(reported))
		})
		return virtual
	}

	/**
	 * A page opened and loaded: its clock is the thread's before jsdom makes its window, since jsdom schedules the
	 * document's load as it does, which the clock then runs.
	 */
	const opened = (): Promise<Open> => {
		const page: Open = { clock: clockOf(), window: undefined, reported: [] }
		stage.page = page
		const made: unknown = Reflect.construct(jsdom.JSDOM, [
			DOCUMENT,
			{ pretendToBeVisual: true, url: ADDRESS, virtualConsole: consoleOf(page) }
		])
		const window: unknown =
			typeof made === "object" && made !== null ? Reflect.get(made, "window") : undefined
		if (typeof window !== "object" || window === null) {
			throw new TypeError("jsdom made no window")
		}
		for (const name of WINDOW_TAKES) {
			Object.defineProperty(window, name, {
				value: host[name],
				configurable: true,
				writable: true,
				enumerable: true
			})
		}
		page.window = window
		namesOf(window)
		return page.clock.settled().then(() => page)
	}

	/** Closes `page`: its step has ended, what it still had scheduled is dropped, and the thread has no page. */
	const closed = (page: Open): ReadonlyArray<string> => {
		const pending = page.clock.pending()
		page.clock.dropped()
		stage.page = undefined
		if (page.window !== undefined) {
			called(page.window, "close")
		}
		return pending
	}

	/** Ends a step that returned: its page closed, and the step failed by what jsdom reported or it left scheduled. */
	const ended = (page: Open): Promise<void> =>
		turn().then(() => {
			const pending = closed(page)
			const left = [
				...page.reported,
				...(Arr.isReadonlyArrayNonEmpty(pending)
					? [`work still scheduled as it ended: ${Arr.join(pending, "; ")}`]
					: [])
			]
			if (Arr.isReadonlyArrayNonEmpty(left)) {
				throw new Error(`the step's page was left with ${Arr.join(left, "\n")}`)
			}
		})

	return (run) =>
		Promise.resolve()
			.then(opened)
			.then(
				(page) =>
					run().then(
						(value) => ended(page).then(() => value),
						(error: unknown) => {
							closed(page)
							throw error
						}
					),
				(error: unknown) => {
					stage.page = undefined
					throw error
				}
			)
}
