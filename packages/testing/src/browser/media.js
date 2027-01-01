/**
 * The camera, the microphone, the screen and the sound of a page, as plain page code planted after realm.js: pretend
 * devices the case controls (browser/types.ts Gear), and what is recorded or played, by the case's clock.
 *
 * A pretend track is a real `MediaStreamTrack`, so everything a page does with one works in Chrome's own way: a camera
 * is a canvas's capture, whose picture changes only when the case changes the device; a microphone is a generator's,
 * and what a `MediaRecorder` keeps of it is WebM and Opus of the length the case's clock says. A sound file loads and
 * decodes in Chrome; how far it has played, and every event of its playing, is the clock's.
 *
 * And the clipboard is the person's own, text and markup: Chrome without a screen has one for everyone on it.
 *
 * It does not hold: the picture of a film that plays, which stays at its first frame, and a recording of pictures,
 * which it refuses.
 */
;(() => {
	const planted = globalThis[Symbol.for("@bjornpagen/testing/browser")]
	if (globalThis.document === undefined || planted.on.media) {
		return
	}
	const {
		clock,
		on: { put, added, cancel, told, machine }
	} = planted
	planted.on.media = true
	/** A task of the machine's own, now or at `due`: a hidden page's waits for nothing. */
	const soon = (run) => added(clock.now, undefined, run, "machine")
	const given = (on, name, get) => {
		Object.defineProperty(on, name, { get, configurable: true })
	}

	/** Each device's name, the picture it takes, and what Chrome 156 and 159 say when it cannot. */
	const DEVICES = {
		camera: {
			kind: "videoinput",
			label: "Camera",
			id: "c".repeat(64),
			busy: "video",
			wants: "video"
		},
		microphone: {
			kind: "audioinput",
			label: "Microphone",
			id: "d".repeat(64),
			busy: "audio",
			wants: "audio"
		}
	}
	const GROUP = "e".repeat(64)
	const SURFACES = {
		monitor: { label: "screen:0:0", width: 1920, height: 1080 },
		window: { label: "window:1:0", width: 1280, height: 800 },
		browser: { label: "web-contents-media-stream://1:1", width: 1280, height: 720 }
	}
	const refused = (name, message) => Promise.reject(new DOMException(message, name))

	const live = new Set()
	const recorders = new Set()
	const heard = () => {
		for (const recorder of recorders) {
			recorder.check()
		}
	}
	/**
	 * A real track that says it is the device's, and ends with it. `asked` is all that was asked for together with it:
	 * Chrome ends the whole of an answer when its person takes back their word for any of it.
	 */
	const dressed = (track, what, label, settings, asked, paint) => {
		const one = { track, what, asked, paint }
		const id = crypto.randomUUID()
		given(track, "id", () => id)
		given(track, "label", () => label)
		track.getSettings = () => ({ ...settings })
		const { stop, clone } = track
		track.stop = () => {
			stop.call(track)
			live.delete(one)
			heard()
		}
		track.clone = () => dressed(clone.call(track), what, label, settings, asked, paint)
		given(track, "muted", () => clock.gear[what] === "muted")
		live.add(one)
		if (what === "camera") {
			beats(one)
		}
		return track
	}
	/** A camera gives another picture every second of the case, so a page that counts them knows it for alive. */
	const BEAT = 1_000
	const beats = (one) => {
		added(
			clock.now + BEAT,
			undefined,
			() => {
				if (live.has(one)) {
					repainted([one])
					beats(one)
				}
			},
			"machine"
		)
	}
	/**
	 * Another picture of each of these cameras, which a muted one gives none of. Chrome drops a picture taken within a
	 * millisecond of the one before it, so two of the machine's go first.
	 */
	const repainted = (cameras) => {
		if (cameras.length === 0 || clock.gear.camera === "muted") {
			return
		}
		shown()
		for (const { track, paint } of cameras) {
			for (const from = machine(); machine() - from < 2;) {}
			paint()
			track.requestFrame()
		}
	}
	/**
	 * Who sits before the camera, in the middle of its picture: a drawn face with what a finder of faces looks for, its
	 * brows, eyes, nose and mouth, so a page that waits to see its person sees one.
	 */
	const seated = (pen, width, height) => {
		pen.save()
		pen.translate(width / 2, height * 0.42)
		pen.scale(height / 720, height / 720)
		const oval = (x, y, across, down, fill, from = 0, to = 7) => {
			pen.fillStyle = fill
			pen.beginPath()
			pen.ellipse(x, y, across, down, 0, from, to)
			pen.fill()
		}
		oval(0, 470, 330, 280, "#3b6ea5")
		oval(0, -20, 158, 195, "#3a2a20")
		pen.fillStyle = "#c58f6a"
		pen.fillRect(-54, 100, 108, 120)
		const skin = pen.createRadialGradient(-40, -60, 20, 0, 0, 210)
		skin.addColorStop(0, "#f0c6a4")
		skin.addColorStop(0.7, "#d9a57e")
		skin.addColorStop(1, "#b07a55")
		oval(0, 10, 132, 172, skin)
		oval(0, -110, 128, 62, "#3a2a20", Math.PI, 2 * Math.PI)
		for (const side of [-1, 1]) {
			oval(side * 136, 10, 18, 34, "#c98f68")
			oval(side * 54, -14, 26, 13, "#f7f2ee")
			oval(side * 54, -14, 12, 12, "#120b07")
			pen.strokeStyle = "#3a2a20"
			pen.lineWidth = 9
			pen.beginPath()
			pen.ellipse(side * 54, -40, 36, 14, 0, 3.4, 6)
			pen.stroke()
			oval(side * 14, 58, 8, 6, "#8d5a3c")
		}
		oval(0, 48, 22, 16, "#cf9871")
		oval(-6, 20, 8, 34, "#ecc09c")
		oval(0, 104, 44, 15, "#a94f4a")
		oval(0, 98, 44, 8, "#8b3a38")
		pen.restore()
	}
	const pictured = (what, label, settings, asked = []) => {
		const canvas = document.createElement("canvas")
		canvas.width = settings.width
		canvas.height = settings.height
		const pen = canvas.getContext("2d")
		const paint = () => {
			const { width, height } = settings
			const dark = what === "camera" && clock.gear.camera === "blank"
			pen.fillStyle = dark ? "#000" : "#9ab"
			pen.fillRect(0, 0, width, height)
			if (what === "camera" && !dark) {
				seated(pen, width, height)
			}
			pen.fillStyle = `rgb(0 0 ${Math.floor(clock.now / BEAT) % 8})`
			pen.fillRect(width - 1, height - 1, 1, 1)
		}
		paint()
		return dressed(canvas.captureStream(0).getVideoTracks()[0], what, label, settings, asked, paint)
	}
	const streamOf = (tracks) => {
		const stream = new MediaStream(tracks)
		const id = crypto.randomUUID()
		given(stream, "id", () => id)
		return stream
	}
	const sized = (wanted, fallback) =>
		typeof wanted === "number" ? wanted : (wanted?.exact ?? wanted?.ideal ?? fallback)
	const trackOf = (what, wanted, asked) => {
		const { label, id } = DEVICES[what]
		const settings = { deviceId: id, groupId: GROUP }
		if (what === "microphone") {
			const track = new MediaStreamTrackGenerator({ kind: "audio" })
			return dressed(
				track,
				what,
				label,
				{ ...settings, channelCount: 1, sampleRate: 48_000 },
				asked
			)
		}
		const width = sized(wanted.width, 640)
		const height = sized(wanted.height, 480)
		return pictured(
			what,
			label,
			{
				...settings,
				width,
				height,
				aspectRatio: width / height,
				frameRate: sized(wanted.frameRate, 30),
				resizeMode: "none"
			},
			asked
		)
	}

	/** Ask until there is an answer: a question the case has not answered stands (realm.js again). */
	const asking = (attempt) =>
		new Promise((resolve, reject) => {
			const ask = () => {
				const answer = attempt()
				if (answer !== undefined) {
					clock.asking.delete(ask)
					answer.then(resolve, reject)
				}
			}
			clock.asking.add(ask)
			ask()
		})
	const answerTo = (what) => clock.answers[what] ?? "ask"
	/** The TimeBack app shares the screen with no picker and no press: it is asked of `getUserMedia`, and is the monitor. */
	const desktop = () =>
		asking(() => {
			switch (answerTo("screen")) {
				case "denied":
					return refused("NotAllowedError", "Permission denied")
				case "blocked":
					return refused("NotAllowedError", "Permission denied by system")
				case "ask":
					return undefined
			}
			const { width, height } = SURFACES.monitor
			const settings = {
				deviceId: "screen:-1:0",
				width,
				height,
				aspectRatio: width / height,
				frameRate: 30,
				resizeMode: "crop-and-scale"
			}
			return Promise.resolve(streamOf([pictured("screen", "Screen", settings)]))
		})
	const { MediaDevices, MediaRecorder } = globalThis
	put(MediaDevices?.prototype, "getUserMedia", (constraints) => {
		const whats = Object.keys(DEVICES).filter((what) => constraints?.[DEVICES[what].wants])
		if (whats.length === 0) {
			return Promise.reject(
				new TypeError(
					"Failed to execute 'getUserMedia' on 'MediaDevices': At least one of audio and video must be requested"
				)
			)
		}
		if (clock.app === "timeback" && constraints.video?.mandatory?.chromeMediaSource === "desktop") {
			return desktop()
		}
		return asking(() => {
			if (whats.some((what) => clock.gear[what] === "absent")) {
				return refused("NotFoundError", "Requested device not found")
			}
			for (const what of whats) {
				const { exact } = Object(constraints[DEVICES[what].wants].deviceId)
				if (exact !== undefined && ![exact].flat().includes(DEVICES[what].id)) {
					return Promise.reject(new OverconstrainedError("deviceId", ""))
				}
			}
			const answers = whats.map(answerTo)
			if (answers.includes("blocked")) {
				return refused("NotAllowedError", "Permission denied by system")
			}
			if (answers.includes("denied")) {
				return refused("NotAllowedError", "Permission denied")
			}
			if (answers.includes("ask")) {
				return undefined
			}
			const busy = whats.find((what) => clock.gear[what] === "busy")
			return busy === undefined
				? Promise.resolve(
						streamOf(
							whats.map((what) => trackOf(what, Object(constraints[DEVICES[what].wants]), whats))
						)
					)
				: refused("NotReadableError", `Could not start ${DEVICES[busy].busy} source`)
		})
	})
	/** What a page hears of the screen is what Chrome 156, Chrome 159 and Edge said: no picker is ever shown. */
	put(MediaDevices?.prototype, "getDisplayMedia", () => {
		if (clock.app === "timeback") {
			return refused("NotSupportedError", "Not supported")
		}
		if (!navigator.userActivation.isActive) {
			return refused(
				"InvalidStateError",
				"Failed to execute 'getDisplayMedia' on 'MediaDevices': getDisplayMedia() requires transient activation (user gesture)."
			)
		}
		clock.acted = -Infinity
		return asking(() => {
			switch (answerTo("screen")) {
				case "denied":
					return refused("NotAllowedError", "Permission denied by user")
				case "blocked":
					return refused("NotAllowedError", "Permission denied by system")
				case "ask":
					return undefined
			}
			const { label, width, height } = SURFACES[clock.gear.screen]
			const settings = {
				deviceId: label,
				displaySurface: clock.gear.screen,
				logicalSurface: true,
				cursor: "motion",
				width,
				height,
				aspectRatio: width / height,
				frameRate: 30,
				resizeMode: "none"
			}
			return Promise.resolve(streamOf([pictured("screen", label, settings)]))
		})
	})
	put(MediaDevices?.prototype, "enumerateDevices", () =>
		Promise.resolve(
			Object.keys(DEVICES)
				.filter((what) => clock.gear[what] !== "absent")
				.map((what) => {
					const { kind, label, id } = DEVICES[what]
					const known = answerTo(what) === "granted"
					const device = {
						deviceId: known ? id : "",
						kind,
						label: known ? label : "",
						groupId: known ? GROUP : ""
					}
					return { ...device, toJSON: () => device }
				})
		)
	)

	const { Clipboard } = globalThis
	const copy = (board) => {
		clock.board = board
		told("copied", JSON.stringify(board), "")
	}
	const COPIED = ["text/plain", "text/html"]
	const clipboard = (name, may, act) => {
		const no = (why) =>
			refused("NotAllowedError", `Failed to execute '${name}' on 'Clipboard': ${why}`)
		put(Clipboard?.prototype, name, (given) =>
			asking(() => {
				if (!document.hasFocus()) {
					return no("Document is not focused.")
				}
				switch (may()) {
					case "ask":
						return undefined
					case "granted":
						return act(given)
				}
				return no("Read permission denied.")
			})
		)
	}
	const reads = () => answerTo("clipboard")
	const writes = () => "granted"
	clipboard("readText", reads, async () => clock.board["text/plain"] ?? "")
	clipboard("read", reads, async () => {
		const parts = Object.entries(clock.board)
		return parts.length === 0
			? []
			: [
					new ClipboardItem(
						Object.fromEntries(parts.map(([type, text]) => [type, new Blob([text], { type })]))
					)
				]
	})
	clipboard("writeText", writes, async (text) => copy({ "text/plain": String(text) }))
	clipboard("write", writes, async (items) => {
		const board = {}
		for (const item of items) {
			for (const type of item.types) {
				if (!COPIED.includes(type)) {
					throw new DOMException(`Type ${type} not supported on write.`, "NotAllowedError")
				}
				board[type] = await (await item.getType(type)).text()
			}
		}
		copy(board)
	})
	/** What the person cuts, copies and pastes by key: the page hears it with their own clipboard in it. */
	for (const name of ["copy", "cut", "paste"]) {
		globalThis.addEventListener(
			name,
			(event) => {
				if (!event.isTrusted) {
					return
				}
				event.stopImmediatePropagation()
				const clipboardData = new DataTransfer()
				for (const [type, text] of name === "paste" ? Object.entries(clock.board) : []) {
					clipboardData.setData(type, text)
				}
				const { target } = event
				const said = new ClipboardEvent(name, {
					bubbles: true,
					cancelable: true,
					composed: true,
					clipboardData
				})
				const left = target.dispatchEvent(said)
				if (name === "paste" || !left) {
					event.preventDefault()
				}
				if (name !== "paste") {
					const chosen =
						"selectionStart" in target
							? target.value.slice(target.selectionStart, target.selectionEnd)
							: String(getSelection())
					const own = COPIED.map((type) => [type, clipboardData.getData(type)])
					const board = left
						? chosen === ""
							? clock.board
							: { "text/plain": chosen }
						: Object.fromEntries(own.filter(([, text]) => text !== ""))
					copy(board)
				} else if (left) {
					document.execCommand("insertText", false, clock.board["text/plain"] ?? "")
				}
			},
			true
		)
	}

	/** Every playing element that shows a repainted track shows the new picture before the page is at rest. */
	const showing = new Set()
	const shown = () => {
		for (const one of showing) {
			if (!one.srcObject?.active) {
				showing.delete(one)
			} else if (
				!one.paused &&
				one.isConnected &&
				one.requestVideoFrameCallback &&
				document.visibilityState === "visible"
			) {
				const picture = { currentSrc: "" }
				clock.loading.set(picture, () => true)
				one.requestVideoFrameCallback(() => {
					clock.loading.delete(picture)
					told("loaded", "", "")
				})
			}
		}
	}
	let before = clock.gear
	clock.equipped.add((ended) => {
		const gone = [...live].filter(
			({ what, asked }) =>
				clock.gear[what] === "absent" ||
				(ended === "screen" && what === "screen") ||
				asked.some((each) => ["denied", "ask"].includes(answerTo(each)))
		)
		const other = Object.keys(DEVICES).some(
			(what) => (before[what] === "absent") !== (clock.gear[what] === "absent")
		)
		if (before.camera !== clock.gear.camera && clock.gear.camera !== "absent") {
			repainted([...live].filter(({ what }) => what === "camera"))
		}
		const turned = [...live].filter(
			({ what }) =>
				clock.gear[what] !== "absent" &&
				(before[what] === "muted") !== (clock.gear[what] === "muted")
		)
		for (const { track, what } of turned) {
			const said = clock.gear[what] === "muted" ? "mute" : "unmute"
			soon(() => track.dispatchEvent(new Event(said)))
		}
		if (before.screens !== clock.gear.screens && globalThis.screen instanceof EventTarget) {
			soon(() => globalThis.screen.dispatchEvent(new Event("change")))
		}
		before = clock.gear
		for (const recorder of recorders) {
			recorder.take()
		}
		for (const { track } of gone) {
			track.stop()
			soon(() => track.dispatchEvent(new Event("ended")))
		}
		if (other) {
			soon(() => navigator.mediaDevices.dispatchEvent(new Event("devicechange")))
		}
	})

	/** WebM with one Opus track, made by hand: twenty milliseconds a packet, each a noise or none. */
	const OPUS = 20
	const HISS = [
		0xf8,
		...Array.from({ length: 79 }, (_, at) => (Math.imul(at + 1, 0x9e3779b1) >>> 13) & 255)
	]
	const HUSH = [0xf8, 0xff, 0xfe]
	const number = (value, length) =>
		Array.from({ length }, (_, at) => Math.floor(value / 2 ** (8 * (length - 1 - at))) & 255)
	const bytes = (parts) =>
		parts.flatMap((part) =>
			typeof part === "string" ? [...part].map((letter) => letter.charCodeAt(0)) : part
		)
	const element = (id, ...parts) => {
		const body = bytes(parts)
		return [...id, 0x10, ...number(body.length, 3), ...body]
	}
	const heading = () => [
		...element(
			[0x1a, 0x45, 0xdf, 0xa3],
			element([0x42, 0x86], 1),
			element([0x42, 0xf7], 1),
			element([0x42, 0xf2], 4),
			element([0x42, 0xf3], 8),
			element([0x42, 0x82], "webm"),
			element([0x42, 0x87], 4),
			element([0x42, 0x85], 2)
		),
		...[0x18, 0x53, 0x80, 0x67, 0x01, 255, 255, 255, 255, 255, 255, 255],
		...element(
			[0x15, 0x49, 0xa9, 0x66],
			element([0x2a, 0xd7, 0xb1], number(1_000_000, 3)),
			element([0x4d, 0x80], "case"),
			element([0x57, 0x41], "case")
		),
		...element(
			[0x16, 0x54, 0xae, 0x6b],
			element(
				[0xae],
				element([0xd7], 1),
				element([0x73, 0xc5], 1),
				element([0x83], 2),
				element([0x86], "A_OPUS"),
				element([0x63, 0xa2], "OpusHead", 1, 1, 0, 0, 0x80, 0xbb, 0, 0, 0, 0, 0),
				element([0xe1], element([0xb5], 0x47, 0x3b, 0x80, 0), element([0x9f], 1))
			)
		)
	]
	/** The packets from the `from`-th on, `loud` by packet, a second a cluster. */
	const packets = (from, loud) => {
		const clusters = []
		for (let start = 0; start < loud.length; start += 50) {
			const blocks = loud
				.slice(start, start + 50)
				.map((one, at) => element([0xa3], 0x81, number(at * OPUS, 2), 0x80, one ? HISS : HUSH))
			clusters.push(
				new Uint8Array(
					element(
						[0x1f, 0x43, 0xb6, 0x75],
						element([0xe7], number((from + start) * OPUS, 4)),
						...blocks
					)
				)
			)
		}
		return clusters
	}

	/** Time that passes only while the case's clock visits it: a closed lid's jump counts to where it closed. */
	const running = (every, run) => {
		const one = { since: clock.now, due: clock.now, tick: undefined }
		const next = () => {
			one.since = clock.now
			one.due = clock.now + Math.max(1, Math.ceil(every()))
			one.tick = Number.isFinite(one.due)
				? added(
						one.due,
						undefined,
						() => {
							const passed = one.due - one.since
							one.since = clock.now
							one.due = clock.now
							if (run(passed)) {
								next()
							}
						},
						"machine"
					)
				: undefined
		}
		next()
		/** A closed lid counts to the end of the beat it closed in: whoever slept through the rest heard none of it. */
		const passedOf = () => Math.min(clock.now, one.due) - one.since
		return {
			passed: passedOf,
			/** What has passed since the last tick, counted once. */
			take: () => {
				const passed = passedOf()
				one.since = clock.now
				return passed
			},
			stop: () => cancel(one.tick)
		}
	}

	const handling = (prototype, names) => {
		for (const name of names) {
			const handlers = new WeakMap()
			Object.defineProperty(prototype, `on${name}`, {
				configurable: true,
				enumerable: true,
				get() {
					return handlers.get(this) ?? null
				},
				set(handler) {
					this.removeEventListener(name, handlers.get(this))
					handlers.set(this, typeof handler === "function" ? handler : null)
					this.addEventListener(name, handlers.get(this))
				}
			})
		}
	}
	const REST = 1_000
	class CaseRecorder extends EventTarget {
		#type
		#every
		#run
		#passed = 0
		#given = 0
		#loud = []
		#began = false
		#sliced = false
		#ear = false
		constructor(stream, options) {
			super()
			const type = options?.mimeType ?? ""
			if (type !== "" && !MediaRecorder.isTypeSupported(type)) {
				throw new DOMException(
					`Failed to construct 'MediaRecorder': Failed to initialize native MediaRecorder the type provided (${type}) is not supported.`,
					"NotSupportedError"
				)
			}
			this.stream = stream
			this.#type = type
			this.state = "inactive"
			this.audioBitsPerSecond = options?.audioBitsPerSecond ?? 0
			this.videoBitsPerSecond = options?.videoBitsPerSecond ?? 0
		}
		static isTypeSupported(type) {
			return MediaRecorder.isTypeSupported(type)
		}
		get mimeType() {
			return this.#type
		}
		#be(what, states) {
			if (!states.includes(this.state)) {
				throw new DOMException(
					`Failed to execute '${what}' on 'MediaRecorder': The MediaRecorder's state is '${this.state}'.`,
					"InvalidStateError"
				)
			}
		}
		#say(name) {
			soon(() => this.dispatchEvent(new Event(name)))
		}
		#hears() {
			return this.stream.getAudioTracks().some((track) => track.enabled)
		}
		#kept(passed) {
			this.#passed += passed
			const loud = this.#ear && this.#hears()
			while ((this.#given + this.#loud.length + 1) * OPUS <= this.#passed) {
				this.#loud.push(loud)
			}
		}
		/** What was recorded until now sounds as the microphone did until now. */
		take() {
			if (this.state === "recording") {
				this.#kept(this.#run.take())
				this.#ear = clock.gear.microphone === "works"
			}
		}
		check() {
			if (
				this.state !== "inactive" &&
				this.stream.getTracks().every((track) => track.readyState === "ended")
			) {
				this.#end()
			}
		}
		#go() {
			this.#ear = clock.gear.microphone === "works"
			this.#run = running(
				() => this.#every,
				(passed) => {
					this.#kept(passed)
					if (this.#sliced) {
						this.#flush()
					}
					return true
				}
			)
		}
		#flush() {
			const parts = [
				...(this.#began ? [] : [new Uint8Array(heading())]),
				...packets(this.#given, this.#loud)
			]
			this.#began = true
			this.#given += this.#loud.length
			this.#loud = []
			const data = new Blob(parts, { type: this.#type })
			soon(() =>
				this.dispatchEvent(new BlobEvent("dataavailable", { data, timecode: this.#passed }))
			)
		}
		#end() {
			this.take()
			this.#run.stop()
			this.state = "inactive"
			recorders.delete(this)
			this.#flush()
			this.#say("stop")
		}
		start(slice) {
			this.#be("start", ["inactive"])
			if (this.stream.getVideoTracks().length > 0) {
				throw new DOMException("@bjornpagen/testing records no pictures", "NotSupportedError")
			}
			this.#sliced = slice !== undefined
			this.#every = slice ?? REST
			this.#passed = 0
			this.#given = 0
			this.#loud = []
			this.#began = false
			this.state = "recording"
			recorders.add(this)
			this.#go()
			soon(() => {
				this.#type ||= "audio/webm;codecs=opus"
				this.dispatchEvent(new Event("start"))
			})
		}
		stop() {
			if (this.state !== "inactive") {
				this.#end()
			}
		}
		pause() {
			this.#be("pause", ["recording", "paused"])
			if (this.state === "recording") {
				this.take()
				this.#run.stop()
				this.state = "paused"
				this.#say("pause")
			}
		}
		resume() {
			this.#be("resume", ["recording", "paused"])
			if (this.state === "paused") {
				this.state = "recording"
				this.#go()
				this.#say("resume")
			}
		}
		requestData() {
			this.#be("requestData", ["recording", "paused"])
			this.take()
			this.#flush()
		}
	}
	handling(CaseRecorder.prototype, ["start", "stop", "dataavailable", "pause", "resume", "error"])
	Object.defineProperty(CaseRecorder, "name", { value: "MediaRecorder" })
	put(globalThis, "MediaRecorder", CaseRecorder)

	const MEDIA = HTMLMediaElement.prototype
	const nativeOf = (name) => Object.getOwnPropertyDescriptor(MEDIA, name)
	const native = {
		play: MEDIA.play,
		pause: MEDIA.pause,
		load: MEDIA.load,
		add: MEDIA.addEventListener,
		attribute: MEDIA.setAttribute,
		src: nativeOf("src"),
		srcObject: nativeOf("srcObject"),
		time: nativeOf("currentTime"),
		rate: nativeOf("playbackRate"),
		paused: nativeOf("paused")
	}
	const POLICY =
		"play() failed because the user didn't interact with the document first. https://goo.gl/xX8pDD"
	const BY_PAUSE = "The play() request was interrupted by a call to pause(). https://goo.gl/LdLk22"
	const BY_LOAD = "The play() request was interrupted by a new load request. https://goo.gl/LdLk22"
	const TICK = 250
	/** What the element's own machine says of playing, which stands still: the head says it instead. */
	const PLAYING = [
		"play",
		"playing",
		"pause",
		"timeupdate",
		"ended",
		"seeking",
		"seeked",
		"waiting"
	]
	const heads = new WeakMap()
	const endOf = (one) =>
		Number.isFinite(one.duration)
			? one.duration
			: one.buffered.length > 0
				? one.buffered.end(one.buffered.length - 1)
				: Infinity
	/** An element whose sound or picture is on its way: Chrome reads and decodes it by itself. */
	const pending = (one) => {
		if (one.srcObject) {
			return one.srcObject.active && one.readyState < 4
		}
		const asleep = one.preload === "none" && !heads.get(one).awake
		const nothing = one.networkState === 3 && !one.hasAttribute("src")
		const enough = one.preload === "metadata" && !heads.get(one).awake ? 1 : 4
		return (
			one.error === null && one.readyState < enough && one.networkState !== 0 && !asleep && !nothing
		)
	}
	/** Chrome's own playing of an element begins only by its `autoplay` or its own buttons, and is taken over here. */
	const taken = (event, one) => {
		if (!event.isTrusted || !(one instanceof HTMLMediaElement)) {
			return
		}
		const head = headOf(one)
		if (event.type === "loadstart") {
			clock.loading.set(one, pending)
		} else if (one.srcObject) {
			streams(event, one, head)
		} else {
			event.stopImmediatePropagation()
			if (event.type === "seeking") {
				seek(one, head, native.time.get.call(one))
			}
			if (event.type === "play" && head.own > 0) {
				head.own -= 1
			} else if (event.type === "play") {
				native.pause.call(one)
				if (head.playing) {
					pauses(one, head)
				} else {
					starts(one, head)
				}
			}
		}
	}
	/** A live stream plays in Chrome; its time, and that it passes, are the clock's. */
	const streams = (event, one, head) => {
		if (event.type === "timeupdate") {
			event.stopImmediatePropagation()
		} else if (event.type === "playing" && head.run === undefined) {
			head.run = running(
				() => TICK,
				(passed) => {
					head.base += passed / 1_000
					say(one, "timeupdate")
					return true
				}
			)
		} else if (event.type === "pause") {
			halt(one, head)
		}
	}
	/** How far an element has played: `run` while it does, `base` the seconds before it. */
	const headOf = (one) => {
		const known = heads.get(one)
		if (known !== undefined) {
			return known
		}
		const head = {
			playing: false,
			run: undefined,
			base: 0,
			seeking: 0,
			waiting: [],
			awake: false,
			own: 0
		}
		heads.set(one, head)
		for (const name of [...PLAYING, "loadstart"]) {
			native.add.call(one, name, (event) => taken(event, one), true)
		}
		native.add.call(one, "error", () => {
			halt(one, head)
			const none = "Failed to load because no supported source was found."
			settled(head, ({ reject }) => reject(new DOMException(none, "NotSupportedError")))
		})
		for (const name of ["canplaythrough", "error", "suspend", "emptied"]) {
			native.add.call(one, name, () => {
				if (clock.loading.has(one) && !pending(one)) {
					clock.loading.delete(one)
				}
				told("loaded", "", "")
			})
		}
		native.add.call(one, "canplay", () => {
			if (head.playing && head.run === undefined && !one.srcObject) {
				goes(one, head)
			}
		})
		return head
	}
	const placed = (one, head) =>
		Math.min(endOf(one), head.base + ((head.run?.passed() ?? 0) / 1_000) * one.playbackRate)
	const say = (one, ...names) => {
		for (const name of names) {
			soon(() => one.dispatchEvent(new Event(name)))
		}
	}
	const halt = (one, head) => {
		if (head.run !== undefined) {
			head.base = placed(one, head)
			head.run.stop()
			head.run = undefined
		}
	}
	const settled = (head, settle) => {
		for (const each of head.waiting.splice(0)) {
			settle(each)
		}
	}
	const goes = (one, head) => {
		say(one, "playing")
		soon(() => settled(head, ({ resolve }) => resolve()))
		runs(one, head)
	}
	const runs = (one, head) => {
		head.run = running(
			() => Math.min(TICK, ((endOf(one) - head.base) * 1_000) / one.playbackRate),
			(passed) => {
				head.base = Math.min(endOf(one), head.base + (passed / 1_000) * one.playbackRate)
				say(one, "timeupdate")
				if (head.base < endOf(one)) {
					return true
				}
				head.run = undefined
				if (one.loop) {
					seek(one, head, 0)
				} else {
					head.playing = false
					say(one, "pause", "ended")
				}
				return false
			}
		)
	}
	const seek = (one, head, to) => {
		halt(one, head)
		if (one.readyState === 0) {
			head.base = Math.max(0, to)
			return
		}
		head.base = Math.max(0, Math.min(to, endOf(one)))
		head.seeking += 1
		say(one, "seeking", ...(head.playing ? ["waiting"] : []), "timeupdate")
		soon(() => {
			head.seeking -= 1
			one.dispatchEvent(new Event("seeked"))
		})
		if (head.playing) {
			say(one, "playing")
			runs(one, head)
		}
	}
	const starts = (one, head) => {
		if (head.playing) {
			return
		}
		if (one.ended) {
			seek(one, head, 0)
		}
		head.playing = true
		say(one, "play")
		if (one.readyState >= 3) {
			goes(one, head)
			return
		}
		say(one, "waiting")
		/** Chrome loads what it is told to play, so it is told, and told to stop. */
		head.awake = true
		head.own += 1
		native.play.call(one).catch(() => undefined)
		native.pause.call(one)
		clock.loading.set(one, pending)
	}
	const pauses = (one, head) => {
		if (head.playing) {
			halt(one, head)
			head.playing = false
			say(one, "timeupdate", "pause")
			settled(head, ({ reject }) => reject(new DOMException(BY_PAUSE, "AbortError")))
		}
	}
	/** Another source: what played stops, and what is said of it is of the new one. */
	const renewed = (one) => {
		const head = headOf(one)
		halt(one, head)
		Object.assign(head, { playing: false, base: 0, awake: false })
		settled(head, ({ reject }) => reject(new DOMException(BY_LOAD, "AbortError")))
		clock.loading.set(one, pending)
		if (one.srcObject) {
			showing.add(one)
		}
	}
	put(MEDIA, "play", function () {
		const head = headOf(this)
		if (this.srcObject) {
			const asked = { currentSrc: "" }
			const done = () => {
				clock.loading.delete(asked)
				told("loaded", "", "")
			}
			clock.loading.set(asked, () => this.srcObject?.active)
			const played = native.play.call(this)
			played.then(done, done)
			return played
		}
		if (this.error !== null) {
			return refused("NotSupportedError", "The element has no supported sources.")
		}
		if (!this.muted && !navigator.userActivation.hasBeenActive) {
			return refused("NotAllowedError", POLICY)
		}
		return new Promise((resolve, reject) => {
			head.waiting.push({ resolve, reject })
			if (head.run !== undefined) {
				soon(() => settled(head, (each) => each.resolve()))
			}
			starts(this, head)
		})
	})
	put(MEDIA, "pause", function () {
		if (this.srcObject) {
			native.pause.call(this)
		} else {
			pauses(this, headOf(this))
		}
	})
	put(MEDIA, "load", function () {
		renewed(this)
		native.load.call(this)
	})
	put(MEDIA, "addEventListener", function (...args) {
		headOf(this)
		return native.add.apply(this, args)
	})
	put(MEDIA, "setAttribute", function (name, value) {
		native.attribute.call(this, name, value)
		if (String(name).toLowerCase() === "src") {
			renewed(this)
		}
	})
	const standing = (name, get, set) => {
		Object.defineProperty(MEDIA, name, { get, set, configurable: true, enumerable: true })
	}
	for (const name of ["src", "srcObject"]) {
		standing(
			name,
			function () {
				return native[name].get.call(this)
			},
			function (value) {
				native[name].set.call(this, value)
				renewed(this)
			}
		)
	}
	standing("paused", function () {
		return this.srcObject ? native.paused.get.call(this) : !headOf(this).playing
	})
	standing("ended", function () {
		return (
			!this.srcObject &&
			!this.loop &&
			this.readyState > 0 &&
			placed(this, headOf(this)) >= endOf(this)
		)
	})
	standing("seeking", function () {
		return headOf(this).seeking > 0
	})
	standing(
		"currentTime",
		function () {
			return placed(this, headOf(this))
		},
		function (to) {
			if (!this.srcObject) {
				seek(this, headOf(this), Number(to))
			}
		}
	)
	standing(
		"playbackRate",
		function () {
			return native.rate.get.call(this)
		},
		function (rate) {
			const head = headOf(this)
			const going = head.run !== undefined
			halt(this, head)
			native.rate.set.call(this, rate)
			if (going) {
				runs(this, head)
			}
		}
	)
	for (const name of [...PLAYING, "loadstart"]) {
		globalThis.addEventListener(name, (event) => taken(event, event.target), true)
	}
})()
