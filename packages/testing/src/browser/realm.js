/**
 * What the browser layer plants in every document, worker and service worker of a case before their first line
 * (browser/realms.ts), as plain page code: the case's clock in place of the machine's, chance from the case's seed,
 * what went wrong told to the layer, and what the layer asks of a page: to settle, how it looks, where a target is.
 *
 * Time stands still between two `set`s. Timers, animation frames, idle callbacks, CSS transitions and animations run
 * when the clock reaches them and never by the machine's. `settle` runs all that is due and waits, on completions
 * alone, until no task, message, stored read or digest the page started is still running. A page nobody sees gets its
 * timers as Chrome gives them: on whole seconds, after five minutes at most once a minute, and no animation frames. What it
 * does not hold: Web Audio's own clock, CSS smooth scrolling, a frame of an opaque origin that Chrome runs in its
 * page's own process (a data: address without a sandbox, a sandbox in a sandbox), and a document the page wipes once it has loaded (document.open), which loses every listener of this file's with its own.
 * Sound, camera, microphone and screen are in media.js.
 *
 * It is read as text and evaluated in the page, so it names nothing outside itself.
 */
;(() => {
	const KEY = Symbol.for("@bjornpagen/testing/browser")
	if (globalThis[KEY] !== undefined) {
		return
	}
	/** Where a document's last word goes (browser/proxy.ts). */
	const LAST = "/@bjornpagen/testing/last"
	/** The cookie a service worker says with that it heard one: all a page that is leaving can still read (browser/proxy.ts). */
	const HEARD = "__caseHeard"
	/** How long a leaving page waits for it at most: Chrome ends one that takes half a second. */
	const LEAVING_AT_MOST = 1_000
	const native = {
		Date,
		MessageChannel: globalThis.MessageChannel,
		frame: globalThis.requestAnimationFrame?.bind(globalThis),
		isPage: globalThis.document !== undefined,
		/** The machine's own clock, which no page of the case reads. */
		machine: globalThis.performance.now.bind(globalThis.performance),
		focused: globalThis.Document?.prototype.hasFocus,
		filled: globalThis.matchMedia?.("(display-mode: fullscreen)")
	}
	const put = (on, name, value) => {
		if (on !== undefined && on !== null) {
			Object.defineProperty(on, name, {
				value,
				writable: true,
				configurable: true,
				enumerable: true
			})
		}
	}
	const shared = (() => {
		try {
			return native.isPage && globalThis.top !== globalThis ? globalThis.top[KEY]?.clock : undefined
		} catch {
			return undefined
		}
	})()
	/** The realm's clock, one for a page and its frames: what is due, how much it has done, how much still runs. */
	const clock = shared ?? {
		now: 0,
		began: 0,
		/** How far its person's device is ahead of it, in all that says the time of day; what waits, waits by the clock. */
		ahead: 0,
		next: 1,
		depth: 0,
		worked: 0,
		busy: 0,
		watched: 0,
		stirred: false,
		telling: false,
		/** Whether the page fills its screen, as it was last laid out. */
		filled: false,
		workers: 0,
		extended: 0,
		/** When the page was last hidden, while it is; when a person last acted on it; whether they look at another app. */
		hid: undefined,
		/** When a timer of the page last ran. */
		woke: -Infinity,
		acted: -Infinity,
		away: false,
		/** What still loads, what waits for a person's answer, and who hears of a change of the devices (media.js). */
		loading: new Map(),
		/** The answers its page was given and has not read, each by its address. */
		unread: new Map(),
		asking: new Set(),
		equipped: new Set(),
		gear: { camera: "works", microphone: "works", screen: "monitor", screens: "one" },
		/** What its person last copied, by type. */
		board: {},
		/** The page's document and its frames'; which of its frames are realms of their own, by those realms' names. */
		documents: new Set(),
		frames: new WeakMap(),
		/** Whether its window is drawn: Chrome draws no frame of another's that is out of view, nor tells it of one. */
		drawn: true,
		timers: new Map(),
		idle: () => undefined,
		answers: {}
	}
	/** How much of that is this document's own: a frame taken away at work never hears the end of it. */
	let mine = 0
	const entered = () => {
		mine += 1
		clock.busy += 1
	}
	const left = () => {
		if (mine === 0) {
			return
		}
		mine -= 1
		clock.worked += 1
		clock.busy -= 1
		if (clock.busy === 0) {
			clock.idle()
		}
	}
	const running = (promise) => {
		entered()
		promise.then(left, left)
		return promise
	}

	const FRAME = 16
	/** `kind`: a `task` and a `frame` wait where the page is hidden, what is the `machine`'s own does not. */
	const added = (due, every, run, kind) => {
		const id = clock.next
		clock.next += 1
		clock.timers.set(id, { due, every, run, kind, depth: clock.depth + 1, of: globalThis })
		return id
	}
	const HIDDEN_LONG = 300_000
	const MINUTE = 60_000
	const dueOf = (timer) => {
		if (clock.hid === undefined || timer.kind === "machine") {
			return timer.due
		}
		if (timer.kind === "frame") {
			return Infinity
		}
		/** Chrome 159, minimized for thirteen minutes: a beat of 300 ms came each minute, one of 95 s was never late. */
		const often = timer.depth >= 5 && timer.due - clock.woke < MINUTE
		const grain = often && timer.due - clock.hid >= HIDDEN_LONG ? MINUTE : 1_000
		return Math.ceil(timer.due / grain) * grain
	}
	const delayOf = (delay) => {
		const whole = Math.max(0, Math.trunc(Number(delay) || 0))
		return clock.depth >= 5 ? Math.max(4, whole) : whole
	}
	const calling = (work, args) => () =>
		typeof work === "function" ? work.apply(globalThis, args) : globalThis.eval(String(work))
	const cancel = (id) => {
		clock.timers.delete(Number(id))
	}
	const later = (work, delay, ...args) =>
		added(clock.now + delayOf(delay), undefined, calling(work, args), "task")
	const elapsed = () => clock.now - clock.began
	put(globalThis, "setTimeout", later)
	put(globalThis, "setInterval", (work, delay, ...args) => {
		const every = Math.max(1, delayOf(delay))
		return added(clock.now + every, every, calling(work, args), "task")
	})
	put(globalThis, "clearTimeout", cancel)
	put(globalThis, "clearInterval", cancel)
	if (native.frame !== undefined) {
		put(globalThis, "requestAnimationFrame", (work) =>
			added(clock.now - (clock.now % FRAME) + FRAME, undefined, () => work(elapsed()), "frame")
		)
		put(globalThis, "cancelAnimationFrame", cancel)
	}
	if (globalThis.requestIdleCallback !== undefined) {
		put(globalThis, "requestIdleCallback", (work) =>
			added(
				clock.now + delayOf(0),
				undefined,
				() => work({ didTimeout: false, timeRemaining: () => 50 }),
				"task"
			)
		)
		put(globalThis, "cancelIdleCallback", cancel)
	}

	/** What the device says the time of day is. */
	const wall = () => clock.now + clock.ahead
	const DateOf = function (...args) {
		return new.target === undefined
			? new DateOf().toString()
			: Reflect.construct(native.Date, args.length === 0 ? [wall()] : args, new.target)
	}
	Object.defineProperties(DateOf, Object.getOwnPropertyDescriptors(native.Date))
	put(DateOf, "now", wall)
	native.Date.prototype.constructor = DateOf
	put(globalThis, "Date", DateOf)
	/** An event is of the instant it is first asked for its own, and nothing asks for one's before it is told. */
	const stamps = new WeakMap()
	Object.defineProperty(Event.prototype, "timeStamp", {
		get() {
			if (!stamps.has(this)) {
				stamps.set(this, elapsed())
			}
			return stamps.get(this)
		},
		configurable: true
	})
	const NativeFile = globalThis.File
	const FileOf = function (parts, name, options) {
		return Reflect.construct(
			NativeFile,
			[parts, name, { lastModified: wall(), ...options }],
			new.target
		)
	}
	Object.defineProperties(FileOf, Object.getOwnPropertyDescriptors(NativeFile))
	NativeFile.prototype.constructor = FileOf
	put(globalThis, "File", FileOf)
	if (globalThis.AnimationTimeline !== undefined) {
		Object.defineProperty(AnimationTimeline.prototype, "currentTime", {
			get: elapsed,
			configurable: true
		})
	}
	const { Performance, Temporal, Intl, AbortSignal, Scheduler } = globalThis
	put(Performance?.prototype, "now", elapsed)
	Object.defineProperty(Performance.prototype, "timeOrigin", {
		get: () => clock.began + clock.ahead,
		configurable: true
	})
	if (Temporal !== undefined) {
		const instant = () => Temporal.Instant.fromEpochMilliseconds(wall())
		const zoned = (zone) => instant().toZonedDateTimeISO(zone ?? Temporal.Now.timeZoneId())
		put(Temporal.Now, "instant", instant)
		put(Temporal.Now, "zonedDateTimeISO", zoned)
		put(Temporal.Now, "plainDateTimeISO", (zone) => zoned(zone).toPlainDateTime())
		put(Temporal.Now, "plainDateISO", (zone) => zoned(zone).toPlainDate())
		put(Temporal.Now, "plainTimeISO", (zone) => zoned(zone).toPlainTime())
	}
	const { get: formatOf } = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, "format")
	Object.defineProperty(Intl.DateTimeFormat.prototype, "format", {
		get() {
			const format = formatOf.call(this)
			return (date) => format(date ?? wall())
		},
		configurable: true
	})
	const { formatToParts } = Intl.DateTimeFormat.prototype
	put(Intl.DateTimeFormat.prototype, "formatToParts", function (date) {
		return formatToParts.call(this, date ?? wall())
	})
	put(AbortSignal, "timeout", (delay) => {
		const controller = new AbortController()
		later(() => controller.abort(new DOMException("signal timed out", "TimeoutError")), delay)
		return controller.signal
	})
	if (Scheduler !== undefined) {
		const post = Scheduler.prototype.postTask
		put(Scheduler.prototype, "postTask", function (work, options) {
			const { delay, ...rest } = options ?? {}
			return delay > 0
				? new Promise((resolve, reject) => {
						later(() => post.call(this, work, rest).then(resolve, reject), delay)
					})
				: running(post.call(this, work, rest))
		})
	}

	/** What the realm starts and the machine finishes: each promise its call gives counts as running until it settles. */
	const FINISHING = {
		SubtleCrypto: [
			"digest",
			"encrypt",
			"decrypt",
			"sign",
			"verify",
			"deriveBits",
			"deriveKey",
			"generateKey",
			"importKey",
			"exportKey",
			"wrapKey",
			"unwrapKey"
		],
		CacheStorage: ["open", "has", "delete", "keys", "match"],
		Cache: ["match", "matchAll", "put", "delete", "keys"],
		Blob: ["text", "arrayBuffer", "bytes"],
		StorageManager: ["getDirectory", "estimate", "persist", "persisted"],
		FileSystemDirectoryHandle: ["getFileHandle", "getDirectoryHandle", "removeEntry"],
		FileSystemFileHandle: ["getFile", "createWritable"],
		FileSystemWritableFileStream: ["write", "seek", "truncate", "close"],
		CookieStore: ["get", "getAll", "set", "delete"],
		LockManager: ["query"],
		Worklet: ["addModule"],
		BaseAudioContext: ["decodeAudioData"],
		AudioContext: ["close", "resume", "suspend"],
		OfflineAudioContext: ["startRendering"],
		Permissions: ["query"],
		ServiceWorkerContainer: ["register", "getRegistration", "getRegistrations"],
		ServiceWorkerRegistration: ["update", "unregister"]
	}
	for (const [holder, names] of Object.entries(FINISHING)) {
		for (const name of names) {
			const original = globalThis[holder]?.prototype[name]
			if (original !== undefined) {
				put(globalThis[holder].prototype, name, function (...args) {
					return running(original.apply(this, args))
				})
			}
		}
	}
	/**
	 * Once the page is known here to fill its screen, or no longer to, lay every document of the realm out anew, and leave
	 * it as it was: with the first layout of a frame's document after that, Chrome puts its scrolling back to where it
	 * stood before, whenever that layout comes. A document with nothing in it yet has none.
	 */
	const laidOut = async (filled) => {
		while (native.filled.matches !== filled) {
			await hop()
		}
		clock.filled = filled
		for (const each of clock.documents) {
			const { CSSStyleSheet: Sheet } = each.defaultView
			const sheet = new Sheet()
			sheet.replaceSync("html { padding-top: 1px !important }")
			const before = each.adoptedStyleSheets
			for (const sheets of [[...before, sheet], before]) {
				each.adoptedStyleSheets = sheets
				each.documentElement?.getBoundingClientRect()
			}
		}
	}
	/** What of the document fills the screen, whatever the page made of its own word for that. */
	const filling = () =>
		Object.getOwnPropertyDescriptor(Document.prototype, "fullscreenElement").get.call(document)
	/** That a page fills the screen, or no longer does, it hears with a frame after its call was answered. */
	for (const [holder, name] of [
		["Element", "requestFullscreen"],
		["Document", "exitFullscreen"]
	]) {
		const original = globalThis[holder]?.prototype[name]
		if (original !== undefined) {
			put(globalThis[holder].prototype, name, function (...args) {
				const done = () => {
					clock.telling = true
				}
				const filled = original.apply(this, args)
				void running(
					filled
						.then(done, done)
						.then(() => new Promise((resolve) => native.frame(resolve)))
						.then(() => laidOut(filling() !== null))
				)
				return filled
			})
		}
	}
	/** One that takes an answer still to come runs once that has come. */
	for (const name of ["compile", "instantiate", "compileStreaming", "instantiateStreaming"]) {
		const original = WebAssembly[name]
		put(WebAssembly, name, (source, ...rest) =>
			Promise.resolve(source).then((come) => running(original(come, ...rest)))
		)
	}
	/** A lock that is free is given before the answer to a question asked after it, and one that is held is waited for by nobody here. */
	if (globalThis.LockManager !== undefined) {
		const request = LockManager.prototype.request
		put(LockManager.prototype, "request", function (...args) {
			const granted = request.apply(this, args)
			const next = () => void this.query()
			next()
			granted.then(next, next)
			return granted
		})
	}
	/** Chrome tells of what a document that is leaving still sends if it comes to it, so its last word names all of that. */
	let going
	if (native.isPage && globalThis.top === globalThis) {
		const beacon = navigator.sendBeacon
		put(Navigator.prototype, "sendBeacon", function (...args) {
			const { href } = new URL(args[0], globalThis.location.href)
			if (going !== undefined) {
				told("parting", href, "")
			}
			const sent = beacon.apply(this, args)
			if (sent) {
				going?.push(href)
			} else if (going === undefined) {
				told("unsent", href, "")
			}
			return sent
		})
		const { get, set } = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")
		/**
		 * What a page sends its service worker as it leaves goes from the page's own process, and is lost where Chrome is
		 * done with the page first: it stays until its worker has heard its last word, which it sends last.
		 */
		const lingered = () => {
			const until = native.machine() + LEAVING_AT_MOST
			while (!get.call(document).includes(HEARD) && native.machine() < until) {
				continue
			}
			set.call(document, `${HEARD}=; path=/; max-age=0`)
		}
		/** Where the page has used up what it may send as it ends, its last word goes the other way it knows. */
		const last = () => {
			const word = JSON.stringify(going)
			if (going !== undefined && !beacon.call(navigator, `${LAST}?${encodeURIComponent(word)}`)) {
				told("word", word, "")
			} else if (going !== undefined && navigator.serviceWorker?.controller) {
				lingered()
			}
		}
		/** A page that is seen hears that it is hidden after this, and nothing later: Chrome lets no page have an unload. */
		const hidden = () => {
			if (document.visibilityState === "hidden") {
				last()
			} else {
				globalThis.addEventListener("visibilitychange", last)
			}
		}
		const add = EventTarget.prototype.addEventListener
		const begun = () => {
			going = globalThis.location.protocol.startsWith("http") ? [] : undefined
		}
		add.call(globalThis, "pagehide", begun, true)
		add.call(globalThis, "pagehide", hidden)
		put(EventTarget.prototype, "addEventListener", function (...args) {
			add.apply(this, args)
			if (args[0] === "pagehide") {
				globalThis.removeEventListener("pagehide", hidden)
				add.call(globalThis, "pagehide", hidden)
			}
		})
	}
	/**
	 * A request that outlives its page says so, or its page's end would look like its own. Chrome ends no request whose
	 * answer may not be stored until its page has read it, so what the page was given and leaves unread is known here.
	 */
	const network = globalThis.fetch
	if (globalThis.fetch !== undefined) {
		const original = globalThis.fetch
		put(globalThis, "fetch", function (...args) {
			const lasts = args[1]?.keepalive ?? args[0]?.keepalive
			const { href } = lasts
				? new URL(args[0].url ?? args[0], globalThis.location.href)
				: { href: "" }
			if (lasts) {
				told(going === undefined ? "lasting" : "parting", href, "")
				going?.push(href)
			}
			const answer = original.apply(this ?? globalThis, args)
			answer.then(
				(given) => given.body !== null && clock.unread.set(given, given.url),
				() => lasts && told("unsent", href, "")
			)
			return answer
		})
	}
	/** An answer comes whole but an event stream's, so its body is read to its end with no more of the network. */
	for (const name of ["text", "json", "arrayBuffer", "blob", "bytes", "formData"]) {
		const original = Response.prototype[name]
		if (original !== undefined) {
			put(Response.prototype, name, function (...args) {
				const read = original.apply(this, args)
				const streams = (this.headers.get("content-type") ?? "").startsWith("text/event-stream")
				return this.url === "" || streams ? read : running(read)
			})
		}
	}
	if (globalThis.Worker !== undefined) {
		const Native = globalThis.Worker
		const Counted = function (...args) {
			const made = Reflect.construct(Native, args, new.target ?? Counted)
			clock.workers += 1
			return made
		}
		Counted.prototype = Native.prototype
		Object.setPrototypeOf(Counted, Native)
		put(globalThis, "Worker", Counted)
	}
	/** What a service worker holds up: the requests it has yet to answer, by address, and its own lifetime's promises. */
	if (globalThis.FetchEvent !== undefined) {
		const answering = new WeakSet()
		const respond = FetchEvent.prototype.respondWith
		put(FetchEvent.prototype, "respondWith", function (given) {
			answering.add(this)
			told("answers", this.request.url, "")
			const answer = Promise.resolve(given)
			const done = () => told("let", this.request.url, "")
			answer.then(done, done)
			return respond.call(this, answer)
		})
		globalThis.addEventListener("fetch", (event) => {
			const { pathname, search } = new URL(event.request.url)
			if (pathname === LAST) {
				event.stopImmediatePropagation()
				told("last", decodeURIComponent(search.slice(1)), "")
				respond.call(event, new Response())
				void cookieStore.set(HEARD, "1")
				return
			}
			told("held", event.request.url, "")
			void hop().then(() => {
				if (!answering.has(event)) {
					told("let", event.request.url, "")
				}
			})
		})
		/** What a service worker leaves alone goes on from its page, and is lost if that has ended: this worker sends it, after every listener of its own let it be. */
		const sending = (event) => {
			if (event.request.keepalive && !answering.has(event)) {
				event.respondWith(network(event.request))
			}
		}
		const add = EventTarget.prototype.addEventListener
		add.call(globalThis, "fetch", sending)
		put(EventTarget.prototype, "addEventListener", function (...args) {
			add.apply(this, args)
			if (args[0] === "fetch") {
				globalThis.removeEventListener("fetch", sending)
				add.call(globalThis, "fetch", sending)
			}
		})
		const extend = ExtendableEvent.prototype.waitUntil
		put(ExtendableEvent.prototype, "waitUntil", function (given) {
			clock.extended += 1
			const done = () => {
				clock.extended -= 1
				clock.worked += 1
			}
			const promise = Promise.resolve(given)
			promise.then(done, done)
			return extend.call(this, promise)
		})
	}
	if (globalThis.createImageBitmap !== undefined) {
		const original = globalThis.createImageBitmap
		put(globalThis, "createImageBitmap", (...args) => running(original.apply(globalThis, args)))
	}
	const until = (target, ends) => {
		entered()
		let open = true
		for (const end of ends) {
			target.addEventListener(end, () => {
				if (open) {
					open = false
					left()
				}
			})
		}
		return target
	}
	const { IDBFactory, IDBDatabase } = globalThis
	if (IDBFactory !== undefined) {
		for (const name of ["open", "deleteDatabase"]) {
			const original = IDBFactory.prototype[name]
			put(IDBFactory.prototype, name, function (...args) {
				return until(original.apply(this, args), ["success", "error", "blocked"])
			})
		}
		const begin = IDBDatabase.prototype.transaction
		put(IDBDatabase.prototype, "transaction", function (...args) {
			return until(begin.apply(this, args), ["complete", "abort"])
		})
	}
	for (const name of ["readAsArrayBuffer", "readAsDataURL", "readAsText", "readAsBinaryString"]) {
		const original = globalThis.FileReader?.prototype[name]
		if (original !== undefined) {
			put(FileReader.prototype, name, function (...args) {
				original.apply(this, args)
				until(this, ["loadend"])
			})
		}
	}
	/** A message sent is work of its sender's, so a settled round holds none in flight between two realms. */
	for (const holder of ["MessagePort", "Worker", "ServiceWorker", "Client", "BroadcastChannel"]) {
		const original = globalThis[holder]?.prototype.postMessage
		if (original !== undefined) {
			put(globalThis[holder].prototype, "postMessage", function (...args) {
				clock.worked += 1
				return original.apply(this, args)
			})
		}
	}
	if (!native.isPage && globalThis.postMessage !== undefined) {
		const original = globalThis.postMessage.bind(globalThis)
		put(globalThis, "postMessage", (...args) => {
			clock.worked += 1
			return original(...args)
		})
	}
	/** Messages between a page and a frame that is a realm of its own cross two processes, and nobody but the two knows: one of the layer's own goes behind them, there and back. */
	if (native.isPage) {
		globalThis.addEventListener("message", (event) => {
			const [kind, name, back, filled] = Array.isArray(event.data) ? event.data : []
			if (kind !== PING) {
				return
			}
			event.stopImmediatePropagation()
			if (back) {
				unheard(name)
			} else {
				void (filled === clock.filled ? Promise.resolve() : laidOut(filled)).then(() =>
					event.source.postMessage([PING, name, true], "*")
				)
			}
		})
	}
	for (const name of ["message", "messageerror"]) {
		globalThis.addEventListener(name, () => {
			clock.worked += 1
		})
	}
	/** An observer hears of a change with the next frame, so a page that watches anything settles through one. */
	for (const holder of ["ResizeObserver", "IntersectionObserver"]) {
		const original = globalThis[holder]?.prototype.observe
		if (original !== undefined) {
			put(globalThis[holder].prototype, "observe", function (...args) {
				clock.watched += 1
				clock.stirred = true
				return original.apply(this, args)
			})
		}
	}

	if (native.isPage) {
		/** Every window of a browser without a screen has the focus, so a page that is seen has it from its first line. */
		put(Document.prototype, "hasFocus", function () {
			return (
				!clock.away &&
				(globalThis.top === globalThis
					? document.visibilityState === "visible"
					: native.focused.call(this))
			)
		})
		for (const name of ["focus", "blur", "focusin", "focusout"]) {
			globalThis.addEventListener(
				name,
				(event) => {
					if (!event.isTrusted) {
						return
					}
					const same = event.target === globalThis && focused === (name === "focus")
					const early = event.target === globalThis && document.visibilityState === "hidden"
					if (clock.away || same || early) {
						event.stopImmediatePropagation()
					} else if (event.target === globalThis) {
						focused = name === "focus"
					}
				},
				true
			)
		}
		/** One device has the screens its person has, though the Chrome it is a window of has another for each. */
		if ("isExtended" in Screen.prototype) {
			Object.defineProperty(Screen.prototype, "isExtended", {
				get: () => clock.gear.screens === "two",
				configurable: true
			})
		}
		/** Chrome lets a page do what only a person may ask for within five seconds of their act, here of the case. */
		Object.defineProperty(UserActivation.prototype, "isActive", {
			get: () => clock.now - clock.acted < 5_000,
			configurable: true
		})
		for (const name of ["keydown", "mousedown", "pointerup", "touchend"]) {
			globalThis.addEventListener(
				name,
				(event) => {
					clock.acted = event.isTrusted ? clock.now : clock.acted
				},
				true
			)
		}
		for (const name of ["scroll", "resize", "toggle"]) {
			globalThis.addEventListener(
				name,
				() => {
					clock.stirred = true
				},
				{ capture: true, passive: true }
			)
		}
	}

	const TOLD_AT_MOST = 1000
	/** Of each kind of fault, how many a realm had: a flood of one hides none of another. */
	const said = { error: 0, warning: 0, uncaught: 0 }
	/** Tell the layer; of faults a realm tells so many, and how many more it had when it settles. */
	const told = (kind, text, where) => {
		if (kind in said) {
			said[kind] += 1
			if (said[kind] > TOLD_AT_MOST) {
				return
			}
		}
		const whole = String(text)
		globalThis.__caseTold?.(
			JSON.stringify([kind, kind in said ? whole.slice(0, 2000) : whole, where])
		)
	}
	const placeOf = (stack, skip) => {
		const at = String(stack ?? "")
			.split("\n")
			.filter((line) => /:\d+:\d+\)?$/.test(line))[skip]
		return (at ?? "")
			.replace(/^.*?\(?(?:https?:\/\/[^/]+)?(\/[^\s()]*|<anonymous>)\)?$/, "$1")
			.trim()
	}
	const shown = (value) => {
		if (value instanceof Error) {
			return `${value.name}: ${value.message}`
		}
		if (typeof value !== "object" || value === null) {
			return String(value)
		}
		try {
			return JSON.stringify(value) ?? String(value)
		} catch {
			return Object.prototype.toString.call(value)
		}
	}
	const worded = (args) => {
		const rest = [...args]
		const first =
			typeof rest[0] === "string"
				? String(rest.shift()).replace(/%[sdifoOc]/g, (mark) =>
						rest.length === 0 ? mark : mark === "%c" ? (rest.shift(), "") : shown(rest.shift())
					)
				: undefined
		return [...(first === undefined ? [] : [first]), ...rest.map(shown)].join(" ")
	}
	for (const [name, level] of [
		["error", "error"],
		["warn", "warning"]
	]) {
		put(globalThis.console, name, (...args) => {
			told(level, worded(args), placeOf(new Error().stack, 1))
		})
	}
	/** The rest a flood said past what is told, reported as a count when the realm settles. */
	const unsaid = () => {
		let more = 0
		for (const kind of Object.keys(said)) {
			more += Math.max(0, said[kind] - TOLD_AT_MOST)
			said[kind] = Math.min(said[kind], TOLD_AT_MOST)
		}
		return more
	}
	/** Judged once every listener of the page's own has heard it, and at once in a page that is going. */
	const uncaught = (event, text, stack) => {
		const judged = () => {
			if (!event.defaultPrevented) {
				told("uncaught", text, placeOf(stack, 0))
			}
		}
		if (going === undefined) {
			void hop().then(judged)
		} else {
			judged()
		}
	}
	globalThis.addEventListener("error", (event) => {
		if (event.message !== undefined && event.message !== "") {
			uncaught(event, event.message, event.error?.stack)
		}
	})
	globalThis.addEventListener("unhandledrejection", (event) => {
		uncaught(event, shown(event.reason), event.reason?.stack)
	})

	const channel = new native.MessageChannel()
	const hops = []
	channel.port1.onmessage = () => hops.shift()?.()
	/** One task later, behind every task the page queued before it; its own message is no work of the page's. */
	const hop = () =>
		new Promise((resolve) => {
			hops.push(resolve)
			channel.port2.postMessage(0)
			clock.worked -= 1
		})
	const due = () => {
		let first
		for (const [id, timer] of clock.timers) {
			const at = dueOf(timer)
			if (
				first === undefined ||
				at < first.at ||
				(at === first.at && timer.due < first.timer.due)
			) {
				first = { id, timer, at }
			}
		}
		return first
	}
	const fired = ({ id, timer }) => {
		clock.timers.delete(id)
		if (timer.every !== undefined) {
			/** One that comes late keeps its beat and makes up for none it missed, as Chrome's does. */
			const missed = Math.floor((clock.now - timer.due) / timer.every)
			clock.timers.set(id, {
				...timer,
				depth: timer.depth + 1,
				due: timer.due + (missed + 1) * timer.every
			})
		}
		clock.worked += 1
		clock.woke = timer.kind === "task" ? clock.now : clock.woke
		clock.depth = timer.depth
		try {
			timer.run()
		} catch (failure) {
			globalThis.reportError(failure)
		} finally {
			clock.depth = 0
		}
	}

	/** Chrome keeps an animation's time in seconds, so the milliseconds it was put at come back a last bit off at some of them, and at those it would be put there for ever. */
	const isSame = (one, other) => Math.abs(one - other) < 0.001
	/** Each animation the page and its frames run, by when it began on the case's clock; its own timeline stands (person.ts ready). Where it ends between two milliseconds, the clock stops at the later one (clock.ts). That one began or ended, the browser tells the page with its next frame. */
	const animations = new Map()
	const animated = () => {
		for (const each of clock.documents) {
			for (const animation of each.defaultView === null ? [] : each.getAnimations()) {
				if (
					animation.timeline === each.timeline &&
					animation.playState === "running" &&
					!animations.has(animation)
				) {
					animations.set(animation, clock.now - Number(animation.currentTime ?? 0))
					clock.telling = true
				}
			}
		}
		let next
		for (const [animation, began] of animations) {
			const end = Number(animation.effect?.getComputedTiming().endTime ?? 0)
			if (animation.playState !== "running") {
				animations.delete(animation)
			} else if (clock.now - began >= end) {
				animations.delete(animation)
				clock.worked += 1
				clock.telling = true
				animation.finish()
			} else {
				if (!isSame(Number(animation.currentTime), clock.now - began)) {
					animation.currentTime = clock.now - began
					clock.stirred = true
				}
				next = Math.min(next ?? Infinity, began + end)
			}
		}
		return Number.isFinite(next) ? next : undefined
	}

	const unread = () => {
		for (const given of clock.unread.keys()) {
			if (given.bodyUsed) {
				clock.unread.delete(given)
			}
		}
		return [...clock.unread.values()]
	}

	/**
	 * Run all that is due and wait for all that runs. A frame of the browser's own passes where the page watches its
	 * layout and the layout may have changed, or where the layer asks for one (a wheel's scroll comes with a frame).
	 */
	const settle = async (frame, seenDrawn) => {
		attend()
		clock.drawn = seenDrawn
		clock.stirred ||= frame
		for (;;) {
			const before = clock.worked
			await hop()
			const first = due()
			if (clock.busy > 0) {
				await new Promise((resolve) => {
					clock.idle = resolve
				})
			} else if (first !== undefined && first.at <= clock.now) {
				fired(first)
			} else {
				const at = Math.min(first?.at ?? Infinity, animated() ?? Infinity)
				if (clock.worked !== before) {
					continue
				}
				if (
					clock.drawn &&
					(clock.telling || (clock.stirred && (frame || clock.watched > 0))) &&
					document.visibilityState === "visible"
				) {
					clock.stirred = false
					clock.telling = false
					await new Promise((resolve) => native.frame(resolve))
					continue
				}
				return JSON.stringify({
					worked: clock.worked,
					next: Number.isFinite(at) ? at : null,
					unsaid: unsaid(),
					workers: clock.workers,
					extended: clock.extended,
					unread: unread(),
					loading: [...clock.loading]
						.filter(([one, pends]) => pends(one))
						.map(([one]) => one.currentSrc)
				})
			}
		}
	}

	const spaced = (text) =>
		String(text ?? "")
			.replace(/\s+/g, " ")
			.trim()
	/** The document a frame shows, where its page may read it; the others are realms of their own (person.ts). */
	const innerOf = (one) => (one.localName === "iframe" ? one.contentDocument : null)
	/** Every element under `from`, in document order, through shadow roots and the frames this realm may enter. */
	const everything = (from) => {
		const all = []
		const walk = (root) => {
			for (const one of root.querySelectorAll("*")) {
				all.push(one)
				enter(one)
			}
		}
		const enter = (one) => {
			for (const inner of [one.shadowRoot, innerOf(one)]) {
				if (inner) {
					walk(inner)
				}
			}
		}
		walk(from)
		enter(from)
		return all
	}
	const styleOf = (one) => one.ownerDocument.defaultView.getComputedStyle(one)
	/** The element whose document or shadow holds this one's, or its parent, as they are laid out. */
	const above = (one) => one.assignedSlot ?? one.parentElement ?? one.getRootNode().host ?? null
	/** The frame of this realm's own that a document stands in; none for the realm's first. */
	const frameOf = (one) =>
		one.ownerDocument === document ? null : one.ownerDocument.defaultView.frameElement
	const unhidden = (one) => {
		const frame = frameOf(one)
		return (
			one.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
			(frame === null || seen(frame))
		)
	}
	const seen = (one) => {
		const box = one.getBoundingClientRect()
		return box.width > 0 && box.height > 0 && unhidden(one)
	}
	/** What lies at a point of an element's document, through its shadow roots. */
	const topmost = (one, { x, y }) => {
		let at = one.ownerDocument.elementFromPoint(x, y)
		while (at?.shadowRoot) {
			const inner = at.shadowRoot.elementFromPoint(x, y)
			if (inner === null || inner === at) {
				break
			}
			at = inner
		}
		return at
	}
	const hit = (one, point) => {
		for (let up = topmost(one, point); up; up = up.parentNode ?? up.host) {
			if (up === one || (up.localName === "label" && up.control === one)) {
				return true
			}
		}
		return false
	}
	const boxOf = (one) => {
		const { x, y, width, height } = one.getBoundingClientRect()
		return { x, y, width, height }
	}
	/** Where one is and where a person would put the finger on it, in its own document. */
	const placeIn = (one) => {
		const box = [...one.getClientRects()].find((each) => each.width > 0 && each.height > 0)
		return {
			box: boxOf(one),
			point: box === undefined ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 }
		}
	}
	/** The same as the document the frame stands in has it: past its border, drawn as large as the frame is. */
	const framed = (frame, { box, point }) => {
		const { x, y, width, height } = frame.getBoundingClientRect()
		const style = styleOf(frame)
		const [wide, high] = [width / frame.offsetWidth, height / frame.offsetHeight]
		const left = x + (frame.clientLeft + Number.parseFloat(style.paddingLeft)) * wide
		const top = y + (frame.clientTop + Number.parseFloat(style.paddingTop)) * high
		return {
			box: {
				x: left + box.x * wide,
				y: top + box.y * high,
				width: box.width * wide,
				height: box.height * high
			},
			point: point && { x: left + point.x * wide, y: top + point.y * high }
		}
	}
	const inView = (one, { x, y }) => {
		const { innerWidth, innerHeight } = one.ownerDocument.defaultView
		return x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
	}
	/** Bring a point on one to the middle of all that scrolls around it, in its own document, and say how far it went. */
	const centred = (one, point) => {
		const before = boxOf(one)
		const moved = () => {
			const now = boxOf(one)
			return { x: now.x - before.x, y: now.y - before.y }
		}
		const { defaultView: view, scrollingElement } = one.ownerDocument
		for (let up = one; up !== null && styleOf(up).position !== "fixed"; up = above(up)) {
			const around = above(up)
			if (around !== null) {
				const box =
					around === scrollingElement
						? { x: 0, y: 0, width: view.innerWidth, height: view.innerHeight }
						: boxOf(around)
				const { x, y } = moved()
				around.scrollBy({
					left: point.x + x - box.x - box.width / 2,
					top: point.y + y - box.y - box.height / 2,
					behavior: "instant"
				})
			}
		}
		return moved()
	}
	/**
	 * Where a person reaches one, out through every frame of this realm that it stands in, or why they do not. Each
	 * frame shows no more than its own window, and what covers the frame covers what is in it. A person scrolls to what
	 * is out of view, and to what lies under a bar that stays where it is.
	 */
	const reached = (one, place, scrolls) => {
		let [at, { box, point }] = [one, place]
		let scrolled = false
		for (;;) {
			if (point === null) {
				return { box: outer(frameOf(at), box), why: "hidden" }
			}
			if (scrolls && !(inView(at, point) && hit(at, point))) {
				const { x, y } = centred(at, point)
				scrolled ||= x !== 0 || y !== 0
				point = { x: point.x + x, y: point.y + y }
				box = { ...box, x: box.x + x, y: box.y + y }
			}
			const why = !inView(at, point) ? "outside" : hit(at, point) ? undefined : "covered"
			const frame = frameOf(at)
			if (why !== undefined) {
				return { box: outer(frame, box), why }
			}
			if (frame === null) {
				return { box, point, scrolled }
			}
			;({ box, point } = framed(frame, { box, point }))
			at = frame
		}
	}
	const outer = (frame, box) =>
		frame === null ? box : outer(frameOf(frame), framed(frame, { box, point: null }).box)
	const disabled = (one) => one.matches(":disabled") || one.closest("[aria-disabled=true]") !== null
	const PLAIN = new Set([
		"",
		"generic",
		"none",
		"presentation",
		"StaticText",
		"InlineTextBox",
		"LineBreak"
	])
	/** What a drop-down of the page's own says is chosen: its own words. */
	const listed = (one) => (one.computedRole === "combobox" ? spaced(one.innerText) : null)
	/** Whether the keyboard is with one, in its document and every document that holds it. */
	const focusedOn = (one) => {
		const frame = frameOf(one)
		return one.getRootNode().activeElement === one && (frame === null || focusedOn(frame))
	}
	const described = (one) => {
		const { box, why } = reached(one, placeIn(one), false)
		const holds = "value" in one && typeof one.value === "string" && one.localName !== "button"
		const chosen = one.ariaChecked ?? one.ariaPressed ?? one.ariaSelected ?? null
		const checks =
			one.type === "checkbox" || one.type === "radio"
				? one.checked
				: chosen === null
					? null
					: chosen === "true"
		return {
			role: one.computedRole,
			name: spaced(one.computedName),
			value: holds ? one.value : (one.ariaValueNow ?? listed(one)),
			checked: checks,
			disabled: disabled(one),
			focused: focusedOn(one),
			reachable: why === undefined,
			box
		}
	}
	/** What another realm says of what its frame shows, as it is where the frame stands. */
	const shownIn = (frame, node) => {
		const { box } = node
		const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
		const { box: here, why } = reached(frame, framed(frame, { box, point: middle }), false)
		return {
			...node,
			focused: node.focused && focusedOn(frame),
			reachable: node.reachable && why === undefined,
			box: here
		}
	}
	const nameOf = (one) =>
		one.localName +
		(one.id ? `#${one.id}` : "") +
		[...one.classList].map((each) => `.${each}`).join("")
	const cutOff = (one, style) => {
		const found = []
		if (one.clientWidth > 1 && one.clientHeight > 1) {
			const x = one.scrollWidth - one.clientWidth
			const y = one.scrollHeight - one.clientHeight
			if (x > 1 && /hidden|clip/.test(style.overflowX)) {
				found.push({ element: nameOf(one), axis: "x", by: x })
			}
			if (y > 1 && /hidden|clip/.test(style.overflowY)) {
				found.push({ element: nameOf(one), axis: "y", by: y })
			}
		}
		return found
	}
	/** What the realm shows, with what `given` says of each frame that is a realm of its own, by that realm's name. */
	const look = (given) => {
		const all = everything(document)
		const facts = {}
		const overflows = []
		const texts = [document.body?.innerText]
		const nodes = []
		for (const one of all) {
			const fact = one.getAttribute("data-fact")
			if (fact !== null && unhidden(one)) {
				facts[fact] = spaced(one.textContent)
			}
			if (!seen(one)) {
				continue
			}
			overflows.push(...cutOff(one, styleOf(one)))
			const inner = given[clock.frames.get(one)]
			const own = innerOf(one)
			if (!PLAIN.has(one.computedRole)) {
				nodes.push(described(one))
			}
			if (own !== null) {
				texts.push(own.body?.innerText)
			} else if (inner !== undefined) {
				texts.push(inner.text)
				nodes.push(...inner.nodes.map((node) => shownIn(one, node)))
				overflows.push(...inner.overflows)
				Object.assign(facts, inner.facts)
			}
		}
		const wide = document.scrollingElement
		if (wide !== null && wide.scrollWidth > wide.clientWidth) {
			overflows.push({ element: "html", axis: "x", by: wide.scrollWidth - wide.clientWidth })
		}
		return JSON.stringify({
			path: location.pathname + location.search,
			title: document.title,
			text: spaced(texts.join(" ")),
			nodes,
			facts,
			overflows,
			visibility: document.visibilityState
		})
	}

	const matching = (target, inside) => {
		switch (target.kind) {
			case "role":
				return inside.filter(
					(one) => one.computedRole === target.role && spaced(one.computedName) === target.name
				)
			case "label":
				return inside.filter(
					(one) =>
						one.matches("input,textarea,select,[contenteditable],[role=textbox],[role=combobox]") &&
						spaced(one.computedName) === target.label
				)
			case "text": {
				const all = inside.filter((one) => spaced(one.innerText) === target.text)
				return all.filter((one) => !all.some((other) => other !== one && one.contains(other)))
			}
			case "css":
				return inside.filter((one) => one.matches(target.selector))
		}
	}
	/**
	 * What a simple target names here, under the one at `at` or everywhere: each by its place among all the realm shows,
	 * and among them, in document order, each frame that is a realm of its own, in which the layer looks on (page.ts).
	 */
	const find = (target, at) => {
		const all = everything(document)
		const places = new Map(all.map((one, place) => [one, place]))
		const inside = at === null ? all : everything(all[at])
		const found = new Set(matching(target, inside))
		const frames = at === null ? inside : [all[at], ...inside]
		return JSON.stringify(
			[...new Set([...frames, ...inside])].flatMap((one) => [
				...(found.has(one) ? [{ at: places.get(one), frame: null, seen: seen(one) }] : []),
				...(clock.frames.has(one) && innerOf(one) === null
					? [{ at: places.get(one), frame: clock.frames.get(one), seen: seen(one) }]
					: [])
			])
		)
	}
	/** Where a person would put the finger on the one at `at`, brought on screen; or why nobody could. */
	const reach = (at) => {
		const one = everything(document)[at]
		return JSON.stringify(disabled(one) ? { why: "disabled" } : reached(one, placeIn(one), true))
	}
	const framesOf = (name) => everything(document).find((one) => clock.frames.get(one) === name)
	/** The same of a place in a frame that is a realm of its own, which its realm brought into its window. */
	const through = (name, place) => {
		const frame = framesOf(name)
		return JSON.stringify(
			frame === undefined ? { why: "hidden" } : reached(frame, framed(frame, place), true)
		)
	}
	/** Whether the keyboard is with such a frame. */
	const holds = (name) => {
		const frame = framesOf(name)
		return frame !== undefined && focusedOn(frame)
	}
	/** Two frames of the browser's own: what was laid out before them is drawn where Chrome then looks for a pointer. */
	const drawn = () => new Promise((resolve) => native.frame(() => native.frame(() => resolve())))
	/** A person acted in a frame of the page, which counts as an act on each that holds it. */
	const acted = () => {
		clock.acted = clock.now
	}
	/** This frame is the realm of that name. */
	const names = (frame, name) => {
		clock.frames.set(frame, name)
	}
	/** Who waits for a frame to have heard all that was sent it, by its realm's name. */
	const waiting = new Map()
	const PING = "@bjornpagen/testing/browser frame"
	/** Told once the frame of that name has heard all this page sent it, and this page all that came from it: whether anyone could see it drawn. */
	const flushed = (name) => {
		const frame = framesOf(name)
		if (frame === undefined) {
			return false
		}
		const heard = new Promise((resolve) => waiting.set(name, resolve))
		frame.contentWindow.postMessage([PING, name, false, clock.filled], "*")
		return heard.then(() => {
			const { box } = reached(frame, placeIn(frame), false)
			const { innerWidth, innerHeight } = globalThis
			return (
				clock.drawn &&
				seen(frame) &&
				box.x < innerWidth &&
				box.y < innerHeight &&
				box.x + box.width > 0 &&
				box.y + box.height > 0
			)
		})
	}
	/** The frame left its document, and answers for it no more. */
	const unheard = (name) => {
		waiting.get(name)?.()
		waiting.delete(name)
	}

	/** Leave the full screen as a person does who presses its key, where the page fills it. */
	const unfill = async () => {
		const filled = filling() !== null
		await (filled ? Document.prototype.exitFullscreen.call(document) : undefined)
		return filled
	}

	globalThis.addEventListener(
		"dragstart",
		(event) => {
			void hop().then(() => {
				if (event.isTrusted && !event.defaultPrevented) {
					told("dragging", "", "")
				}
			})
		},
		true
	)

	const begin = (now, words, { ahead, app }, answers, gear, board) => {
		/** A frame has other words than its page, and a page than the one before it, by its path alone: the origin is the case's. */
		/** The answer that brought a document says when it came, later than this script where the network was slow, and which it is. */
		const [arrival] = globalThis.performance.getEntriesByType("navigation")
		const said = arrival?.serverTiming?.find((each) => each.name === "case")?.description ?? "0 0"
		const [came, which] = said.split(" ").map(Number)
		let state = (words ^ Math.imul(which, 0x9e3779b1)) >>> 0
		/** A worker has no location before its first line, and its words are its own by the script it was made of. */
		const own = native.isPage ? `${location.pathname}${location.search}${globalThis.name}` : ""
		for (const letter of own) {
			state = Math.imul(state ^ letter.charCodeAt(0), 0x01000193) >>> 0
		}
		const word = () => {
			state = (state + 0x9e3779b9) >>> 0
			let mixed = state
			mixed = Math.imul(mixed ^ (mixed >>> 16), 0x21f0aaad)
			mixed = Math.imul(mixed ^ (mixed >>> 15), 0x735a2d97)
			return (mixed ^ (mixed >>> 15)) >>> 0
		}
		put(Math, "random", () => word() / 2 ** 32)
		const { Crypto } = globalThis
		put(Crypto?.prototype, "getRandomValues", (into) => {
			const bytes = new Uint8Array(into.buffer, into.byteOffset, into.byteLength)
			for (let at = 0; at < bytes.length; at += 1) {
				bytes[at] = word()
			}
			return into
		})
		if (Crypto?.prototype.randomUUID !== undefined) {
			put(Crypto.prototype, "randomUUID", () => {
				const digits = [word(), word(), word(), word()]
					.map((each) => each.toString(16).padStart(8, "0"))
					.join("")
				return `${digits.slice(0, 8)}-${digits.slice(8, 12)}-4${digits.slice(13, 16)}-a${digits.slice(17, 20)}-${digits.slice(20)}`
			})
		}
		if (shared === undefined) {
			clock.now = Math.max(now, came)
			clock.began = clock.now
			clock.ahead = ahead
			clock.app = app
			clock.answers = answers
			clock.gear = gear
			clock.board = board
		}
		if (app === "timeback") {
			globalThis[KEY].on.desktop?.()
		}
		attend()
	}
	/** Whether anyone sees the page, told to the layer and kept for its timers. */
	let standing
	const seenAs = () => {
		standing = document.visibilityState
		clock.hid = standing === "hidden" ? (clock.hid ?? clock.now) : undefined
		told("seen", standing, "")
	}
	/**
	 * Watch the document there is. The window of a tab a page opens goes on from its first, empty document to its next
	 * with all that was planted, and Chrome runs no start script for that one. And a page that was stopped while it
	 * opened a tab, as every new tab is until it is ready, hears nothing of being covered by it: it hears it here.
	 */
	let attended
	/** Whether the window has said that it has the focus. Chrome says a new page's now before its first line, now after. */
	let focused
	/** A cookie a page gives an end by its own clock ends as long from now by Chrome's (person.ts older). */
	if (native.isPage) {
		const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")
		Object.defineProperty(Document.prototype, "cookie", {
			...cookie,
			set(text) {
				const dated = String(text).replace(/;\s*expires\s*=\s*([^;]+)/i, (whole, end) => {
					const left = native.Date.parse(end) - wall()
					return Number.isNaN(left) || /max-age/i.test(text)
						? whole
						: `; max-age=${Math.round(left / 1_000)}`
				})
				if (/max-age/i.test(dated)) {
					told("aged", "", "")
				}
				cookie.set.call(this, dated)
			}
		})
	}
	const attend = () => {
		if (!native.isPage) {
			return
		}
		if (attended !== document) {
			attended = document
			clock.documents.add(document)
			focused = !clock.away && document.visibilityState === "visible" && keeps()
			going = undefined
			new MutationObserver(() => {
				clock.stirred = true
			}).observe(document, {
				subtree: true,
				childList: true,
				attributes: true,
				characterData: true
			})
			globalThis.addEventListener("visibilitychange", covered, true)
			globalThis.addEventListener("visibilitychange", uncovered)
			if (shared === undefined) {
				document.addEventListener("visibilitychange", seenAs, true)
				document.addEventListener("freeze", () => told("frozen", "", ""), true)
				document.addEventListener("resume", () => told("resumed", "", ""), true)
				seenAs()
			}
		} else if (shared === undefined && document.visibilityState !== standing) {
			document.dispatchEvent(new Event("visibilitychange", { bubbles: true }))
			clock.worked += 1
		}
	}
	/** Whether the keyboard is with this document once its tab has it, and not with a frame in it: one frame alone hears of it. */
	const keeps = () =>
		document.activeElement?.localName !== "iframe" &&
		(globalThis.top === globalThis || native.focused.call(document))
	/** A page loses the focus before it is hidden and has it again after it is seen, whichever of the two Chrome says first. */
	const covered = () => {
		if (document.visibilityState === "hidden" && focused && !clock.away) {
			focusing(false)
		}
	}
	const uncovered = () => {
		if (document.visibilityState === "visible" && !focused && !clock.away && keeps()) {
			focusing(true)
		}
	}
	const focusing = (has) => {
		focused = has
		const one = document.activeElement
		const say = (on, name, bubbles) =>
			on?.dispatchEvent(new FocusEvent(name, { bubbles, composed: true }))
		if (has) {
			say(globalThis, "focus", false)
			say(one, "focus", false)
			say(one, "focusin", true)
		} else {
			say(one, "blur", false)
			say(one, "focusout", true)
			say(globalThis, "blur", false)
		}
	}
	/** Another app over this one: the page is seen and has no focus. No headless Chrome says this by itself. */
	const aside = (away) => {
		if (clock.away === away) {
			return
		}
		clock.away = away
		for (const each of clock.documents) {
			each.defaultView?.[KEY].turned(away)
		}
		clock.worked += 1
	}
	const turned = (away) => {
		if (focused === away && keeps()) {
			focusing(!away)
		}
	}
	const set = (now) => {
		clock.now = Math.max(clock.now, now)
	}
	/** Ask again what waited for an answer or a device. */
	const again = () => {
		clock.worked += 1
		for (const ask of [...clock.asking]) {
			ask()
		}
	}
	/** Who takes their word back takes back what a page has by it. */
	const answer = (answers) => {
		clock.answers = answers
		for (const change of [...clock.equipped]) {
			change()
		}
		again()
	}
	const copied = (board) => {
		clock.board = board
	}
	const equip = (gear, ended) => {
		clock.gear = gear
		for (const change of [...clock.equipped]) {
			change(ended)
		}
		again()
	}
	globalThis.addEventListener("pagehide", () => {
		while (mine > 0) {
			left()
		}
		clock.documents.delete(document)
		for (const [id, timer] of clock.timers) {
			if (timer.of === globalThis) {
				clock.timers.delete(id)
			}
		}
	})
	Object.defineProperty(globalThis, KEY, {
		value: {
			clock,
			begin,
			set,
			answer,
			copied,
			equip,
			aside,
			settle,
			look,
			find,
			reach,
			through,
			holds,
			drawn,
			acted,
			names,
			flushed,
			unheard,
			unfill,
			turned,
			on: { put, added, cancel, told, machine: native.machine }
		}
	})
})()
