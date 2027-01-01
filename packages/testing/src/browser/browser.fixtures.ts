import {
	Array as Arr,
	Deferred,
	Effect,
	FileSystem,
	Option,
	Schema,
	type Scope,
	String as Str,
	Struct
} from "effect"
import { agentsOf } from "#browser/agent.ts"
import { button, chance, css, label, link, nth, text, within } from "#browser/browser.ts"
import { chromeOf, chromes, listening } from "#browser/chrome.ts"
import { clockOf } from "#browser/clock.ts"
import { FRAME_PAGES } from "#browser/frames.fixtures.ts"
import { opened } from "#browser/page.ts"
import { type Browsing, browsing, doorman, plantedCode } from "#browser/person.ts"
import { signalled } from "#browser/signal.ts"
import { accept, closed, framed, messagesIn } from "#browser/socket.ts"
import {
	type Answer,
	type Case,
	type Device,
	type Gear,
	type Look,
	type Network,
	type Own,
	type Page,
	type Party,
	type Person,
	type Seed,
	type Server,
	type Stand,
	type Standing,
	type Trouble,
	type WalkFailed,
	ORIGIN
} from "#browser/types.ts"
import { array, boolean, element, finite, type Gen, int } from "#gen.ts"
import { Need, NeedFailed } from "#property.ts"
import type { Trace } from "#runner/protocol.ts"
import { classOf } from "#sense.ts"

const http = process.getBuiltinModule("node:http")
const crypto = process.getBuiltinModule("node:crypto")

/** A phone, held in a hand. */
export const PHONE: Device = {
	width: 390,
	height: 844,
	scale: 3,
	hands: "touch",
	timezone: "America/Chicago",
	language: "es-US",
	ahead: 0,
	app: "chrome"
}

/** A laptop, for a walk whose law is not the device's. */
export const LAPTOP: Device = {
	width: 1280,
	height: 800,
	scale: 1,
	hands: "mouse",
	timezone: "America/Chicago",
	language: "en-US",
	ahead: 0,
	app: "chrome"
}

/** The first instant of a case here: a Monday morning in Chicago. */
export const MORNING = Date.UTC(2027, 0, 4, 15)

/** A tablet and its pen. */
export const TABLET: Device = { ...LAPTOP, width: 1024, height: 768, scale: 2, hands: "pen" }

/** Nothing went wrong, but for how often Chrome's own calls home were refused. */
export const NO_TROUBLE: Omit<Trouble, "sealed"> = {
	console: [],
	dropped: 0,
	uncaught: [],
	crashes: [],
	egress: [],
	failed: []
}

/** What went wrong that is the app's. */
export const faultsOf = (trouble: Trouble): Omit<Trouble, "sealed"> =>
	Struct.omit(trouble, ["sealed"])

/**
 * A page that keeps what is typed: two seconds after the last key it sends the whole note, and sends it again a second
 * after a send that failed. What the server had at its load, it shows.
 */
const NOTES = `<!doctype html><title>Notes</title>
<label>Note <textarea id="note"></textarea></label>
<p>Draft: <span data-fact="draft"></span> <span data-fact="state">loading</span> <span data-fact="at"></span></p>
<script>
const note = document.querySelector("#note")
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
let timer
const send = async () => {
	const text = note.value
	try {
		const answer = await fetch("/save", { method: "POST", body: text })
		if (!answer.ok) { throw new Error("refused") }
		fact("at", Date.now())
		fact("state", note.value === text ? "saved" : "unsaved")
	} catch {
		fact("state", "unsaved")
		timer = setTimeout(send, 1000)
	}
}
note.addEventListener("input", () => {
	fact("draft", note.value)
	fact("state", "unsaved")
	clearTimeout(timer)
	timer = setTimeout(send, 2000)
})
fetch("/draft").then((answer) => answer.text()).then((text) => {
	note.value = text
	fact("draft", text || "none")
	fact("state", "saved")
	fact("at", Date.now())
})
</script>`

/** A page of buttons, each of which does one bad thing. */
const FAULTS = `<!doctype html><title>Faults</title>
<button id="hang">Hang</button><button id="flood">Flood</button><button id="throw">Throw</button>
<button id="reach">Reach</button><button id="miss">Miss</button><p data-fact="state">ready</p>
<script>
const on = (id, act) => document.querySelector("#" + id).addEventListener("click", act)
on("hang", () => { fetch("/draft"); for (;;) {} })
on("flood", () => { for (let at = 0; at < 20000; at += 1) { console.error("flood " + at) } })
on("miss", () => fetch("/nowhere"))
on("throw", () => { throw new Error("thrown") })
on("reach", () => { fetch("https://elsewhere.example/beacon").catch(() => {
	document.querySelector("[data-fact=state]").textContent = "refused"
}) })
</script>`

/** The clocks and the chance of a page, its worker and its service worker, each said once a second. */
const CLOCKS = `<!doctype html><title>Clocks</title>
<p>Page <span data-fact="page"></span></p><p>Worker <span data-fact="worker"></span></p>
<p>Service <span data-fact="service"></span></p><p>Chance <span data-fact="chance"></span></p>
<p>Faded <span data-fact="faded">no</span></p><p>Dimmed <span data-fact="dimmed">no</span></p>
<style>@keyframes fade { from { opacity: 0.5 } to { opacity: 1 } } #fade { animation: fade 1500ms linear } #dim { animation: fade 1200.4ms linear }</style>
<div id="fade">Fading</div><div id="dim">Dimming</div>
<script>
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
const say = () => fact("page", Date.now())
say()
setInterval(say, 1000)
fact("chance", String(Math.random()) + crypto.randomUUID())
document.querySelector("#fade").addEventListener("animationend", () => fact("faded", String(Date.now())))
document.querySelector("#dim").addEventListener("animationend", () => fact("dimmed", String(Date.now())))
new Worker("/worker.js").onmessage = (event) => fact("worker", event.data)
navigator.serviceWorker.addEventListener("message", (event) => fact("service", event.data))
navigator.serviceWorker.register("/service.js").then(() => navigator.serviceWorker.ready).then(({ active }) => {
	setInterval(() => active.postMessage("time"), 1000)
})
</script>`

/** A page of chance alone. */
const CHANCE = `<!doctype html><title>Chance</title><p data-fact="page"></p><p data-fact="worker"></p>
<script>
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
fact("page", [Math.random(), crypto.randomUUID(), crypto.getRandomValues(new Uint8Array(4)).join(" ")].join(" "))
new Worker(URL.createObjectURL(new Blob(["postMessage(Math.random() + crypto.randomUUID())"]))).onmessage = (event) => fact("worker", event.data)
for (const body of "abcdef") { fetch("/save", { method: "POST", body }) }
</script>`

const WORKER = `postMessage(Date.now()); setInterval(() => postMessage(Date.now()), 1000)`
const SERVICE = `addEventListener("message", (event) => event.source.postMessage(Date.now()))`
/** A service worker that every request of its pages goes through, those of the page it came with among them. */
const PASSING = `addEventListener("activate", (event) => event.waitUntil(clients.claim()))
addEventListener("fetch", (event) => event.respondWith(fetch(event.request)))`

/**
 * What a page does by itself, each on its own button: its name, its code, and what the page says it came to by the
 * instant of the press, with no time of the case passed.
 */
const LABS: ReadonlyArray<readonly [name: string, code: string, shows: string]> = [
	[
		"a date is a Date",
		`class Own extends Date {}
		return [new Date() instanceof Date, new Date().constructor === Date, Object.getPrototypeOf(new Date()) === Date.prototype,
			new Own() instanceof Own, new Own().getTime() - Date.now(), new Date(5).getTime(), Date.UTC(1970, 0, 2), Date.parse("1970-01-01T00:00:01Z"), typeof Date()].join(" ")`,
		"true true true true 0 5 86400000 1000 string"
	],
	[
		"every clock says the instant",
		`const now = performance.now()
		return [event.timeStamp - now, document.timeline.currentTime - now, new File([], "a").lastModified - Date.now(),
			new Intl.DateTimeFormat("en-US", { year: "numeric" }).formatToParts()[0].value,
			new Intl.DateTimeFormat("en-US", { year: "numeric" }).format(), Temporal.Now.instant().epochMilliseconds - Date.now()].join(" ")`,
		"0 0 0 2027 2027 0"
	],
	[
		"a request made before it is sent",
		`return (await fetch(new Request("/save", { method: "POST", body: "early", keepalive: true }))).text()`,
		"kept"
	],
	[
		"more than may outlive a page",
		`const body = "x".repeat(70_000)
		const sent = navigator.sendBeacon("/save", body)
		return [sent, await fetch("/save", { method: "POST", body, keepalive: true }).catch((error) => error.name)].join(" ")`,
		"false TypeError"
	],
	[
		"a module compiled",
		`const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])
		for (let at = 0; at < 20; at += 1) { await WebAssembly.compile(bytes); await WebAssembly.instantiate(bytes) }
		return (await WebAssembly.instantiateStreaming(fetch("/empty.wasm"))).module instanceof WebAssembly.Module`,
		"true"
	],
	[
		"a key wrapped",
		`const keys = await Promise.all([1, 2].map(() => crypto.subtle.generateKey({ name: "AES-KW", length: 256 }, true, ["wrapKey", "unwrapKey"])))
		for (let at = 0; at < 20; at += 1) { await crypto.subtle.wrapKey("raw", keys[0], keys[1], "AES-KW") }
		return "wrapped"`,
		"wrapped"
	],
	[
		"a cookie of the store",
		`for (let at = 0; at < 10; at += 1) { await cookieStore.set("at", String(at)) }
		const { value } = await cookieStore.get("at")
		await cookieStore.delete("at")
		return value`,
		"9"
	],
	[
		"a lock taken in turn",
		`let count = 0
		await Promise.all([1, 2, 3, 4].map(() => navigator.locks.request("one", async () => { count += 1 })))
		return count`,
		"4"
	],
	[
		"a picture drawn",
		`const one = new Image()
		const loaded = new Promise((resolve) => { one.onload = resolve })
		one.src = "/dot.svg"
		await loaded
		await one.decode()
		document.body.insertAdjacentHTML("beforeend", "<img src='/dot.svg?again'>")
		await new Promise((resolve) => { document.body.lastElementChild.onload = resolve })
		return one.naturalWidth`,
		"7"
	],
	[
		"a page never idle",
		`const again = () => requestIdleCallback(again)
		again()
		return new Promise((resolve) => requestIdleCallback(() => resolve("idle")))`,
		"idle"
	],
	[
		"a frame taken away at work",
		`const frame = document.createElement("iframe")
		frame.src = "/notes"
		document.body.append(frame)
		await new Promise((resolve) => { frame.onload = resolve })
		void frame.contentWindow.crypto.subtle.generateKey({ name: "RSA-PSS", modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign"])
		frame.remove()
		return "gone"`,
		"gone"
	],
	[
		"a sound that is none",
		`const one = new Audio("/dot.svg")
		const said = (promise) => promise.then(() => "plays", (error) => error.name + ": " + error.message)
		const first = await said(one.play())
		const from = document.createElement("audio")
		from.innerHTML = "<source src='/dot.svg?source'>"
		document.body.append(from)
		void from.play()
		return [first, await said(one.play()), one.paused, from.paused].join(", ")`,
		"NotSupportedError: Failed to load because no supported source was found., NotSupportedError: The element has no supported sources., false, false"
	],
	[
		"a sound whose length alone is asked",
		`const one = new Audio()
		one.preload = "metadata"
		one.src = "/long.wav"
		await new Promise((resolve) => { one.onloadedmetadata = resolve })
		return one.duration`,
		"3000"
	],
	[
		"an error the page takes itself",
		`addEventListener("error", (event) => event.preventDefault())
		addEventListener("unhandledrejection", (event) => event.preventDefault())
		void Promise.reject(new Error("mine"))
		setTimeout(() => { throw new Error("mine") }, 0)
		return new Promise((resolve) => setTimeout(() => resolve("taken"), 0))`,
		"taken"
	],
	[
		"an answer beside a poll given up",
		`const leaving = new AbortController()
		fetch("/poll", { signal: leaving.signal }).catch(() => undefined)
		await new Promise((resolve) => setTimeout(resolve, 0))
		await fetch("/cookies")
		leaving.abort()
		return (await fetch("/work")).text()`,
		"worked"
	],
	[
		"an answer that waits for the case's clock",
		`fetch("/poll").catch(() => undefined)
		return "asked"`,
		"asked"
	],
	[
		"a socket that waits for the case's clock",
		`new WebSocket("ws://case.localhost/late")
		return "asked"`,
		"asked"
	],
	[
		"what a browser asks before a service worker's request",
		`const registration = await navigator.serviceWorker.register("/passing.js")
		if (navigator.serviceWorker.controller === null) {
			await new Promise((resolve) => { navigator.serviceWorker.oncontrollerchange = resolve })
		}
		const answer = await fetch("https://outside.example/word", { headers: { "x-own": "1" } })
		await registration.unregister()
		return answer.text()`,
		"a word"
	]
]

/** The page of them. */
const LAB = `<!doctype html><title>Lab</title><p data-fact="said"></p>
<script>
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
const acts = {${Arr.join(
	Arr.map(LABS, ([name, code]) => `"${name}": async (event) => {${code}}`),
	",\n"
)}}
for (const [name, act] of Object.entries(acts)) {
	const button = document.createElement("button")
	button.textContent = name
	button.onclick = (event) => act(event).then((said) => fact("said", said), (error) => fact("said", error.name + ": " + error.message))
	document.body.append(button)
}
</script>`

/** A page to lay hands on: a field that says each key it hears, targets nobody can hit, and one that fills the screen. */
const HANDS = `<!doctype html><title>Hands</title><meta name="viewport" content="width=device-width">
<label>Field <textarea id="field"></textarea></label><p data-fact="keys"></p><p data-fact="said"></p>
<ul><li><button>Same</button></li><li><button>Same</button></li></ul><a href="/notes">Away</a><p>Plain</p>
<button disabled>Off</button><button style="display: none">Gone</button>
<div style="position: relative"><button>Under</button><div style="position: absolute; inset: 0"></div></div>
<button style="position: fixed; left: -300px">Beyond</button>
<div id="cut" style="width: 40px; height: 20px; overflow: hidden; white-space: nowrap">More than it holds</div>
<button id="fill">Fill</button><div style="height: 3000px"></div>
<script>
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
const [keys, heard] = [[], []]
field.onkeydown = (event) => { keys.push([event.key, event.code, event.keyCode, event.shiftKey].join(" ")); fact("keys", keys.join(" / ")) }
const same = [...document.querySelectorAll("li button")]
for (const one of same) { one.onclick = () => fact("said", String(same.indexOf(one))) }
document.querySelector("p:not([data-fact])").onclick = () => fact("said", "plain")
fill.onclick = () => document.documentElement.requestFullscreen()
document.onfullscreenchange = () => { heard.push(document.fullscreenElement === null ? "window" : "full"); fact("said", heard.join(" ")) }
document.onvisibilitychange = () => { heard.push(document.visibilityState); fact("said", heard.join(" ")) }
</script>`

/** A script with a branch for each of its page's buttons, and the page. */
const BRANCHES = {
	page: `<!doctype html><title>Branches</title><button>a</button><button>b</button><button>c</button>
<script src="/branches.js"></script>`,
	script: `addEventListener("click", (event) => {
	const pressed = event.target.textContent
	if (pressed === "a") {
		document.title = "a"
	}
	if (pressed === "b") {
		document.title = "b"
	}
	if (pressed === "c") {
		document.title = "c"
	}
})`
} as const

/** The buttons that page has. */
export const BRANCH_NAMES = ["a", "b", "c"] as const

/** The script, as a guide names it. */
export const BRANCH_SCRIPT = "/branches.js"

/** The branches a trace says its case passed by: V8 counts one that ran as often as what encloses it with that. */
export const passedBy = (trace: Trace): ReadonlyArray<string> =>
	Arr.filter(BRANCH_NAMES, (name) => {
		const at = Option.getOrThrow(Str.indexOf(`{\n\t\tdocument.title = "${name}"`)(BRANCHES.script))
		return Arr.some(
			trace,
			([range, count]) =>
				count === classOf(0) && Str.includes(`${BRANCH_SCRIPT}:${String(at)}:`)(range)
		)
	})

/** A page with one thing for each way a person or a server reaches it. */
const REACHED = `<!doctype html><title>Reached</title>
<meta name="viewport" content="width=device-width"><style>div { padding: 30px }</style><p data-fact="cookie"></p><p data-fact="hands"></p><p data-fact="dated"></p>
<p data-fact="stream"></p><p data-fact="socket"></p><p data-fact="outside"></p><p data-fact="kept"></p><p data-fact="slot"></p>
<button id="touch">Touch</button><button id="stream">Stream</button><button id="socket">Socket</button>
<button id="outside">Outside</button><button id="open">Open</button><button id="keep">Keep</button>
<button id="serve">Serve</button>
 <div id="pad" style="touch-action: none; height: 100px"></div><p data-fact="stroke"></p>
<div id="card" style="touch-action: none" draggable="true">Card</div><div id="slot">Slot</div>
<script>
const on = (id, kind, act) => document.querySelector("#" + id).addEventListener(kind, act)
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
fetch("/cookies").then((answer) => {
	fact("dated", String(Date.parse(answer.headers.get("date"))))
	return answer.text()
}).then((text) => fact("cookie", text))
fact("kept", localStorage.getItem("kept") || "nothing")
on("touch", "pointerdown", (event) => fact("hands", event.pointerType))
on("stream", "click", () => { new EventSource("/stream").onmessage = (event) => fact("stream", event.data) })
on("socket", "click", () => {
	const socket = new WebSocket("ws://case.localhost/socket")
	socket.onopen = () => socket.send("hello")
	socket.onmessage = (event) => fact("socket", event.data)
})
on("outside", "click", () => {
	fetch("https://outside.example/word").then((answer) => answer.text()).then((text) => fact("outside", text))
})
on("open", "click", () => window.open("/notes"))
on("keep", "click", () => localStorage.setItem("kept", "something"))
on("serve", "click", () => navigator.serviceWorker.register("/service.js"))
const moves = []
on("pad", "pointermove", (event) => {
	if (event.buttons > 0) { moves.push([event.pointerType, event.pressure, event.offsetY].join(" ")) }
})
on("pad", "pointerup", () => fact("stroke", moves.join(", ")))
on("card", "dragstart", (event) => event.dataTransfer.setData("text/plain", "the card"))
on("card", "pointerup", (event) => {
	if (event.pointerType === "touch") {
		fact("slot", "a finger on " + document.elementFromPoint(event.clientX, event.clientY).id)
	}
})
on("slot", "dragover", (event) => event.preventDefault())
on("slot", "drop", (event) => { event.preventDefault(); fact("slot", event.dataTransfer.getData("text/plain")) })
addEventListener("pagehide", () => navigator.sendBeacon("/save", "bye"))
</script>`

/** A page that says what it hears of its person's coming and going, and the instants of a beat every twenty seconds. */
const STANDING = `<!doctype html><title>Standing</title>
<button onclick="window.open('/notes')">Open</button><p data-fact="heard"></p><p data-fact="beats"></p><p data-fact="worked"></p>
<script>
const began = Date.now()
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
const [heard, beats] = [[], []]
const hear = (word) => { heard.push(word); fact("heard", heard.join(" ")) }
for (const name of ["blur", "focus"]) { addEventListener(name, () => hear(name)) }
for (const name of ["freeze", "resume"]) { document.addEventListener(name, () => hear(name)) }
document.addEventListener("visibilitychange", () => hear(document.visibilityState))
setInterval(() => { beats.push(Date.now() - began); fact("beats", beats.join(" ")) }, 20000)
const worked = []
new Worker(URL.createObjectURL(new Blob(["const began = " + began + "; setInterval(() => postMessage(Date.now() - began), 20000)"]))).onmessage = ({ data }) => { worked.push(data); fact("worked", worked.join(" ")) }
</script>`

/** So many seconds of sound, eight thousand bytes each. */
const toneOf = (seconds: number) =>
	Buffer.concat([
		Buffer.from("RIFF"),
		Buffer.from(Uint32Array.of(36 + 8_000 * seconds).buffer),
		Buffer.from("WAVEfmt "),
		Buffer.from(Uint32Array.of(16).buffer),
		Buffer.from(Uint16Array.of(1, 1).buffer),
		Buffer.from(Uint32Array.of(8_000, 8_000).buffer),
		Buffer.from(Uint16Array.of(1, 8).buffer),
		Buffer.from("data"),
		Buffer.from(Uint32Array.of(8_000 * seconds).buffer),
		Buffer.alloc(8_000 * seconds, "a wave")
	])
/** More than a browser takes in of an answer its page does not read. */
const NOTED = Buffer.alloc(16_000_000, "kept as it was given")
const TONE = toneOf(2)
const LONG = toneOf(3_000)

/** A page that plays that sound, and tries to unasked. */
const SOUND = `<!doctype html><title>Sound</title><audio id="tone" src="/tone.wav"></audio>
<button id="play">Play</button><button id="pause">Pause</button><button id="seek">Seek</button>
<p data-fact="unasked"></p><p data-fact="ended"></p>
<script>
const tone = document.querySelector("#tone")
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
new Audio("/tone.wav").play().catch((error) => fact("unasked", error.name))
document.querySelector("#play").onclick = () => tone.play()
document.querySelector("#pause").onclick = () => tone.pause()
document.querySelector("#seek").onclick = () => { tone.currentTime = 0.5 }
tone.onended = () => fact("ended", Date.now())
</script>`

/** A page that asks for each device, shows what the camera takes, and records the microphone. */
const DESK = `<!doctype html><title>Desk</title><video id="seen" muted></video>
<button id="camera">Camera</button><button id="microphone">Microphone</button><button id="screen">Screen</button>
<button id="record">Record</button><button id="stop">Stop</button>
<p data-fact="state">ready</p><p data-fact="ended">no</p><p data-fact="muted">no</p><p data-fact="heard"></p>
<script>
const seen = document.querySelector("#seen")
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
const on = (id, act) => document.querySelector("#" + id).addEventListener("click", act)
const asks = (ask) => async () => {
	fact("state", "asking")
	try {
		const stream = await ask()
		const [track] = stream.getTracks()
		track.onended = () => fact("ended", "yes")
		track.onmute = () => fact("muted", track.muted ? "yes" : "said so and is not")
		track.onunmute = () => fact("muted", track.muted ? "said not and is" : "no")
		if (track.kind === "video") {
			seen.srcObject = new MediaStream([track.clone()])
			await seen.play()
			met()
		}
		fact("state", [track.label, track.getSettings().displaySurface].join(" ").trim())
	} catch (error) { fact("state", error.name + ": " + error.message) }
}
on("camera", asks(() => navigator.mediaDevices.getUserMedia({ video: true })))
on("microphone", asks(() => navigator.mediaDevices.getUserMedia({ audio: true })))
on("screen", asks(() => navigator.mediaDevices.getDisplayMedia({ video: true })))
let last = 0
const met = () => { last = Date.now(); seen.requestVideoFrameCallback(met) }
const moving = () => Date.now() - last <= 1000 ? "yes" : "no"
const picture = () => {
	const canvas = document.createElement("canvas")
	canvas.width = canvas.height = 1
	const pen = canvas.getContext("2d")
	pen.drawImage(seen, 0, 0, 1, 1)
	return pen.getImageData(0, 0, 1, 1).data[0] > 0 ? "light" : "dark"
}
let recorder
on("record", async () => {
	recorder = new MediaRecorder(await navigator.mediaDevices.getUserMedia({ audio: true }))
	const parts = []
	recorder.ondataavailable = (event) => parts.push(event.data)
	recorder.onstop = async () => {
		const sound = await new AudioContext().decodeAudioData(await new Blob(parts).arrayBuffer())
		const loud = sound.getChannelData(0).some((each) => Math.abs(each) > 0.001)
		fact("heard", [Math.round(sound.duration * 1000), loud ? "a voice" : "silence"].join(" "))
	}
	recorder.start()
})
on("stop", () => recorder.stop())
</script>`

/** Where the notes' server stands with a certificate, beside the case's own address. */
const INSIDE = "https://inside.example"
const PAGES: ReadonlyMap<string, readonly [string, string]> = new Map([
	["/notes", ["text/html", NOTES]],
	["/faults", ["text/html", FAULTS]],
	["/clocks", ["text/html", CLOCKS]],
	["/lab", ["text/html", LAB]],
	["/chance", ["text/html", CHANCE]],
	["/hands", ["text/html", HANDS]],
	[
		"/dot.svg",
		["image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"></svg>`]
	],
	["/reached", ["text/html", REACHED]],
	["/standing", ["text/html", STANDING]],
	["/sound", ["text/html", SOUND]],
	["/desk", ["text/html", DESK]],
	["/branches", ["text/html", BRANCHES.page]],
	[BRANCH_SCRIPT, ["text/javascript", BRANCHES.script]],
	["/worker.js", ["text/javascript", WORKER]],
	["/service.js", ["text/javascript", SERVICE]],
	["/passing.js", ["text/javascript", PASSING]],
	...FRAME_PAGES
])

/** What a walk may ask of its server: every note it was sent, in order. */
type Shelf = Readonly<{ saved: Effect.Effect<ReadonlyArray<string>> }>

/** Answers each message of a WebSocket with itself. */
const echoed = (
	request: import("node:http").IncomingMessage,
	socket: import("node:stream").Duplex
): void => {
	accept(request, socket)
	socket.on("error", () => socket.destroy())
	socket.on(
		"data",
		messagesIn({
			message: (body) => socket.write(framed(body.toString("utf8"))),
			close: () => socket.end(closed())
		})
	)
}

/** A server that says one thing, to any page. */
export const saying = (type: string, body: string) =>
	http.createServer((_, response) => {
		response.writeHead(200, {
			"access-control-allow-origin": "*",
			"access-control-allow-headers": "*",
			"content-type": type
		})
		response.end(body)
	})

/** Work that ends long after all else of its case has: some tenths of a second. */
const WORK_ROUNDS = 1_000_000

/** A server without timers, once its process has read all that has come to its sockets: how much that was. */
const reading = (name: string, worked: () => number): Party => ({
	name,
	set: () => Effect.void,
	next: Effect.succeedNone,
	settle: Effect.callback((resume) => {
		setImmediate(() => setImmediate(() => resume(Effect.sync(worked))))
	})
})

/** A server that listens until the scope closes. */
export const ending = (server: import("node:http").Server) =>
	Effect.acquireRelease(listening(server), () =>
		Effect.sync(() => {
			server.close()
			server.closeAllConnections()
		})
	)

/** How long the notes' server is at work, by the case's clock, on a note it is asked to keep with care. */
const CARE = 1_000
/** Work a server does by the case's clock: what is put in it is done once its time is there. */
const upcoming = (start: number) => {
	const due: Array<Readonly<{ at: number; work: () => void }>> = []
	let now = start
	return {
		put: (work: () => void) => due.push({ at: now + CARE, work }),
		count: () => due.length,
		next: Effect.sync(() => Option.map(Arr.head(due), ({ at }) => at)),
		set: (instant: number) =>
			Effect.sync(() => {
				now = instant
				const ready = Arr.takeWhile(due, ({ at }) => at <= now)
				due.splice(0, ready.length)
				Arr.forEach(ready, ({ work }) => work())
			})
	}
}

/** A server of the case's own, in the worker's process, that keeps the case's notes in memory. */
export const notes: Server<string, Shelf> = {
	key: "notes",
	budget: 2_000,
	shared: {
		key: "browser fixtures notes",
		budget: 1_000,
		value: Schema.String,
		open: () => Effect.succeed("notes")
	},
	reads: () => [],
	open: () =>
		Effect.succeed(({ start }) =>
			Effect.gen(function* () {
				const saved: Array<string> = []
				const cares = upcoming(start)
				let polls = 0
				const server = http.createServer((request, response) => {
					const { pathname: path } = new URL(request.url ?? "/", ORIGIN)
					if (path === "/save") {
						const parts: Array<Buffer> = []
						request.on("data", (part: Buffer) => parts.push(part))
						request.on("end", () => {
							saved.push(Buffer.concat(parts).toString("utf8"))
							response.end("kept")
						})
						return
					}
					if (path === "/care") {
						const parts: Array<Buffer> = []
						request.on("data", (part: Buffer) => parts.push(part))
						request.on("end", () =>
							cares.put(() => {
								if (!response.destroyed) {
									saved.push(Buffer.concat(parts).toString("utf8"))
									response.end("kept")
								}
							})
						)
						return
					}
					if (path === "/draft") {
						response.end(Option.getOrElse(Arr.last(saved), () => ""))
						return
					}
					if (path === "/brief") {
						response.setHeader("set-cookie", "brief=1; Max-Age=60")
						response.end("given")
						return
					}
					if (path === "/noted") {
						response.writeHead(200, { "cache-control": "no-store" })
						response.end(NOTED)
						return
					}
					if (path === "/cookies") {
						response.end(request.headers.cookie ?? "none")
						return
					}
					if (path === "/stream") {
						response.writeHead(200, { "content-type": "text/event-stream" })
						response.write("data: said\n\n")
						return
					}
					if (path === "/poll") {
						crypto.pbkdf2("late", "", WORK_ROUNDS, 64, "sha512", () => {
							polls += 1
						})
						return
					}
					if (path === "/work") {
						crypto.pbkdf2("work", "", WORK_ROUNDS, 64, "sha512", () => response.end("worked"))
						return
					}
					if (path === "/empty.wasm") {
						response.writeHead(200, { "content-type": "application/wasm" })
						response.end(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]))
						return
					}
					if (path === "/tone.wav") {
						response.writeHead(200, { "content-type": "audio/wav" })
						response.end(TONE)
						return
					}
					if (path === "/long.wav") {
						response.writeHead(200, {
							"content-type": "audio/wav",
							"content-length": String(LONG.length)
						})
						response.end(LONG)
						return
					}
					const page = PAGES.get(path)
					response.writeHead(page === undefined ? 404 : 200, {
						"content-type": page?.[0] ?? "text/plain"
					})
					response.end(page?.[1] ?? "nothing here")
				})
				let heard = 0
				server.on("upgrade", (request, socket) => {
					if (request.url === "/late") {
						polls += 1
						return
					}
					socket.on("data", () => {
						heard += 1
					})
					echoed(request, socket)
				})
				const port = yield* ending(server)
				const beyond = yield* ending(saying("text/plain", "a word"))
				return {
					port,
					routes: new Map([
						["https://outside.example", beyond],
						[INSIDE, port]
					]),
					waiting: Effect.sync(() => polls + cares.count()),
					parties: [{ ...reading("notes", () => heard), set: cares.set, next: cares.next }],
					handle: { saved: Effect.sync(() => [...saved]) }
				}
			})
		)
}

/** A walk of the notes page: what decides its chance, and its steps. */
type Walk = Readonly<{
	chance: number
	steps: ReadonlyArray<
		| Readonly<{ kind: "write"; text: string }>
		| Readonly<{ kind: "wait"; by: number }>
		| Readonly<{ kind: "network"; state: Network }>
		| Readonly<{ kind: "reload" }>
	>
}>

/** One way a page is reached: what is done, on a fresh tab, and what is there to see for it. */
type Deed = Readonly<{
	does: (person: Person, page: Page, it: Case<Shelf>) => Effect.Effect<unknown, WalkFailed>
	shows: (device: Device) => unknown
}>

const pressing =
	(name: string, fact: string): Deed["does"] =>
	(_, page) =>
		page.click(button(name)).pipe(
			Effect.andThen(page.look),
			Effect.map(({ facts }) => facts[fact])
		)

const Pair = Schema.Tuple([Schema.String, Schema.String])
const FIELD = label("Field")

/** Why nobody can act on what each names. */
const UNREACHED = [
	[button("Nobody"), "absent"],
	[button("Same"), "several"],
	[css("[style='display: none']"), "hidden"],
	[button("Under"), "covered"],
	[button("Off"), "disabled"],
	[button("Beyond"), "outside"]
] as const

/** Every sign a US keyboard types. */
const SIGNS = Buffer.from(Arr.range(32, 126)).toString("latin1")

/** Every way a page says what stands chosen, as a literal of its own script. */
const CHOSEN = `'<input type="checkbox" aria-label="Way box" checked><div role="radio" aria-checked="true">Way radio</div><button aria-pressed="true">Way pressed</button><button aria-pressed="false">Way not pressed</button><div role="tab" aria-selected="true">Way selected</div><button>Way neither</button><div role="slider" aria-label="Way slider" aria-valuenow="7" style="width: 9px; height: 9px"></div><button role="combobox" aria-label="Way list">set</button>'`

/** A button at the foot of the window, under a bar that stays there, on a page that goes on below, as a literal of its own script. */
const BARRED = `'<button style="position: absolute; top: calc(100vh - 30px); height: 20px" onclick="document.title = \\'low\\'">Low</button><div style="position: absolute; top: 300vh; height: 1px; width: 1px"></div><div style="position: fixed; inset: auto 0 0; height: 60px; background: white"></div>'`

/** What is done by hand on a page made for it, and what comes of it on every device. */
const HANDLED: ReadonlyArray<
	readonly [
		string,
		(page: Page, person: Person, it: Case<Shelf>) => Effect.Effect<unknown, WalkFailed>,
		unknown
	]
> = [
	[
		"what stands chosen, and where a slider stands",
		(page) =>
			page
				.read(`(document.body.insertAdjacentHTML("beforeend", ${CHOSEN}), "")`, Schema.String)
				.pipe(
					Effect.andThen(page.look),
					Effect.map(({ nodes }) =>
						Arr.map(
							Arr.filter(nodes, ({ name }) => Str.startsWith("Way ")(name)),
							({ name, checked, value }) =>
								Arr.join(
									[name, ...Arr.map(Arr.getSomes([checked]), String), ...Arr.getSomes([value])],
									" "
								)
						)
					)
				),
		[
			"Way box true on",
			"Way radio true",
			"Way pressed true",
			"Way not pressed false",
			"Way selected true",
			"Way neither",
			"Way slider 7",
			"Way list set"
		]
	],
	[
		"what lies under a bar that stays",
		(page) =>
			page
				.read(`(document.body.insertAdjacentHTML("beforeend", ${BARRED}), "")`, Schema.String)
				.pipe(
					Effect.andThen(page.click(button("Low"))),
					Effect.andThen(page.read("String(document.title)", Schema.String))
				),
		"low"
	],
	[
		"every sign typed",
		(page) =>
			page.type(FIELD, SIGNS).pipe(
				Effect.andThen(page.look),
				Effect.map(({ nodes, facts }) => [
					Arr.findFirst(nodes, (node) => node.focused).pipe(Option.flatMap(({ value }) => value)),
					Arr.filter(Str.split(facts["keys"] ?? "", " / "), (_, at) =>
						Arr.contains([1, 17, 26, 33, 65], at)
					)
				])
			),
		[
			Option.some(SIGNS),
			[
				"! Digit1 49 true",
				"1 Digit1 49 false",
				": Semicolon 186 true",
				"A KeyA 65 true",
				"a KeyA 65 false"
			]
		]
	],
	[
		"keys that type nothing",
		(page) =>
			page
				.type(FIELD, "abc")
				.pipe(
					Effect.andThen(page.key("ArrowLeft")),
					Effect.andThen(page.key("Backspace")),
					Effect.andThen(page.key("Shift")),
					Effect.andThen(page.key("Control+a")),
					Effect.andThen(page.key("Enter")),
					Effect.andThen(page.key("Tab")),
					Effect.andThen(page.read("[field.value, document.activeElement.textContent]", Pair))
				),
		["\n", "Same"]
	],
	[
		"what one tab copies and another pastes",
		(page, person) =>
			Effect.gen(function* () {
				yield* page.type(FIELD, "word")
				yield* page.key("Control+a")
				yield* page.key("Control+c")
				const other = yield* person.tab("/hands")
				yield* other.type(FIELD, "a ")
				yield* other.key("Control+v")
				yield* person.permission("clipboard", "granted")
				return yield* other.read(
					"navigator.clipboard.readText().then((text) => [field.value, text])",
					Pair
				)
			}),
		["a word", "word"]
	],
	[
		"what a page puts on the clipboard",
		(page, person) =>
			Effect.gen(function* () {
				yield* person.permission("clipboard", "denied")
				return yield* page.read(
					"navigator.clipboard.writeText('put').then(() => navigator.clipboard.readText()).catch((error) => [error.name, error.message])",
					Pair
				)
			}),
		["NotAllowedError", "Failed to execute 'readText' on 'Clipboard': Read permission denied."]
	],
	[
		"a double click",
		(page) =>
			page
				.type(FIELD, "word")
				.pipe(
					Effect.andThen(page.doubleClick(FIELD)),
					Effect.andThen(
						page.read("[field.selectionStart, field.selectionEnd].join(' ')", Schema.String)
					)
				),
		"0 4"
	],
	[
		"what several and what is inside",
		(page) =>
			page.click(within(css("li:last-child"), button("Same"))).pipe(
				Effect.andThen(page.look),
				Effect.zip(page.tap(nth(0, button("Same"))).pipe(Effect.andThen(page.look))),
				Effect.map(([last, first]) => [last.facts["said"], first.facts["said"]])
			),
		["1", "0"]
	],
	[
		"a text and a link",
		(page) =>
			Effect.gen(function* () {
				yield* page.click(text("Plain"))
				const { facts } = yield* page.look
				yield* page.click(link("Away"))
				const { path } = yield* page.look
				return [facts["said"], path]
			}),
		["plain", "/notes"]
	],
	[
		"what nobody can act on",
		(page) =>
			Effect.forEach(UNREACHED, ([target]) =>
				page.click(target).pipe(
					Effect.as("acted"),
					Effect.catchTag("CannotAct", ({ why }) => Effect.succeed(why))
				)
			),
		Arr.map(UNREACHED, ([, why]) => why)
	],
	[
		"what cannot come",
		(page) =>
			page
				.until("never", () => false, 10)
				.pipe(
					Effect.as("came"),
					Effect.catchTag("NotReached", ({ last }) =>
						Effect.succeed(Option.getOrElse(last, () => ({ title: "" })).title)
					)
				),
		"Hands"
	],
	[
		"a scroll",
		(page) =>
			page
				.scroll(FIELD, { x: 0, y: 200 })
				.pipe(Effect.andThen(page.read("String(scrollY)", Schema.String))),
		"200"
	],
	[
		"a press on what the page moves as it comes into view",
		(page) =>
			page
				.read(
					`(() => {
					const area = document.createElement("div")
					area.style = "height: 200px; overflow: auto; overflow-anchor: none"
					area.innerHTML = '<p style="height: 900px"></p><button style="display: block; height: 40px">First</button><button style="display: block; height: 40px">Second</button><p style="height: 900px"></p>'
					area.addEventListener("scroll", () => { area.firstChild.style.height = "940px" })
					document.body.prepend(area)
					return ""
				})()`,
					Schema.String
				)
				.pipe(
					Effect.andThen(page.click(button("Second"))),
					Effect.andThen(page.read("document.activeElement.textContent", Schema.String))
				),
		"Second"
	],
	[
		"what is cut off and what is covered",
		(page) =>
			Effect.map(page.look, ({ overflows, nodes }) => [
				Arr.map(overflows, (each) => `${each.element} ${each.axis}`),
				Arr.map(
					Arr.filter(nodes, (node) => node.role === "button" && !node.reachable),
					({ name }) => name
				)
			]),
		[["div#cut x"], ["Under", "Beyond"]]
	],
	[
		"a window made another size",
		(page) =>
			page
				.resize(700, 500)
				.pipe(Effect.andThen(page.read("[innerWidth, innerHeight].join(' ')", Schema.String))),
		"700 500"
	],
	[
		"the way there and back",
		(page) =>
			Effect.gen(function* () {
				yield* page.go("/notes")
				yield* page.back
				const back = yield* page.look
				yield* page.back
				const still = yield* page.look
				return [back.path, still.path]
			}),
		["/hands", "/hands"]
	],
	[
		"a tab brought to the front",
		(page, person) =>
			Effect.gen(function* () {
				const other = yield* person.tab("/hands")
				yield* page.front
				const looks = yield* Effect.all([page.look, other.look])
				return Arr.map(looks, ({ visibility }) => visibility)
			}),
		["visible", "hidden"]
	],
	[
		"a full screen left by its key",
		(page) =>
			Effect.gen(function* () {
				yield* page.click(css("#fill"))
				yield* page.key("Escape")
				const { facts } = yield* page.look
				return [facts["said"], facts["keys"]]
			}),
		["full window", ""]
	],
	[
		"a full screen put away",
		(page) =>
			Effect.gen(function* () {
				yield* page.click(css("#fill"))
				yield* page.stand("hidden")
				yield* page.stand("active")
				const { facts } = yield* page.look
				return facts["said"]
			}),
		"full window hidden visible"
	],
	[
		"a full screen under another app",
		(page) =>
			Effect.gen(function* () {
				yield* page.click(css("#fill"))
				yield* page.stand("aside")
				yield* page.stand("active")
				const { facts } = yield* page.look
				return facts["said"]
			}),
		"full"
	],
	[
		"more than a page may still send as it ends",
		(page, _, it) =>
			page
				.read(
					"addEventListener('pagehide', () => navigator.sendBeacon('/save', 'x'.repeat(65_000))) ?? ''",
					Schema.String
				)
				.pipe(
					Effect.andThen(page.close),
					Effect.andThen(it.server.saved),
					Effect.map((saved) =>
						Arr.last(saved).pipe(Option.match({ onNone: () => 0, onSome: Str.length }))
					)
				),
		65_000
	],
	[
		"answers read long after they came",
		(page, _, it) =>
			Effect.gen(function* () {
				yield* page.read(
					"globalThis.sizes = []; for (const from of ['/brief', '/noted', '/long.wav']) fetch(from).then((answer) => setTimeout(async () => sizes.push((await answer.text()).length > 4), 3_000)); 0",
					Schema.Finite
				)
				const early = yield* page.read("sizes", Schema.Array(Schema.Boolean))
				yield* it.clock.advance(3_000)
				return [early, yield* page.read("sizes", Schema.Array(Schema.Boolean))]
			}),
		[[], [true, true, true]]
	],
	[
		"a long wait at which nobody looks: what falls due runs up to a second late, in the last half second to the moment, and the clock reads whole milliseconds",
		(page, _, it) =>
			Effect.gen(function* () {
				yield* page.read(
					"globalThis.from = Date.now(); globalThis.beats = []; globalThis.once = []; setInterval(() => beats.push(Date.now() - from), 250); for (const at of [3_300, 9_600]) setTimeout(() => once.push(Date.now() - from), at); 0",
					Schema.Finite
				)
				yield* it.clock.passes(10_000)
				const beats = yield* page.read("beats.splice(0)", Schema.Array(Schema.Finite))
				yield* it.clock.passes(100_007)
				return [
					beats,
					yield* page.read("once", Schema.Array(Schema.Finite)),
					yield* page.read("beats.every(Number.isInteger)", Schema.Boolean)
				]
			}),
		[
			[...Arr.makeBy(9, (second) => (second + 1) * 1_000), 9_500, 9_750, 10_000],
			[4_000, 9_600],
			true
		]
	],
	[
		"cookies that end by the clock",
		(page, _, it) =>
			Effect.gen(function* () {
				const brief = page.read(
					"document.cookie = 'mine=1; max-age=60'; fetch('/brief').then(() => fetch('/cookies')).then((answer) => answer.text())",
					Schema.String
				)
				const late = page.read(
					"fetch('/cookies').then((answer) => answer.text()).then((text) => text + document.cookie)",
					Schema.String
				)
				const before = yield* brief
				yield* it.clock.leap(59_000)
				const still = yield* late
				yield* it.clock.leap(2_000)
				const after = yield* late
				return Arr.map([before, still, after], (seen) =>
					Arr.map(["mine=1", "brief=1"], (cookie) => Str.includes(cookie)(seen))
				)
			}),
		[
			[true, true],
			[true, true],
			[false, false]
		]
	],
	[
		"an animation that stands and one in a frame",
		(page, _, it) =>
			page
				.read(
					`(async () => {
						const frame = document.createElement("iframe")
						frame.srcdoc = "<p>In</p>"
						document.body.append(frame)
						await new Promise((resolve) => { frame.onload = resolve })
						const moves = [document.body, frame.contentDocument.body, document.body].map((one) => one.animate({ opacity: [0, 1] }, 1000))
						moves[2].pause()
						globalThis.moves = moves
						return ""
					})()`,
					Schema.String
				)
				.pipe(
					Effect.andThen(it.clock.advance(500)),
					Effect.andThen(
						page.read("moves.map((one) => Math.round(one.currentTime)).join(' ')", Schema.String)
					)
				),
		"500 500 0"
	],
	[
		"an animation with no end where the layout is watched",
		(page, _, it) =>
			page
				.read(
					`(() => {
						new ResizeObserver(() => undefined).observe(document.body)
						globalThis.beats = document.body.animate({ opacity: [0, 1] }, { duration: 2000, iterations: Infinity })
						return ""
					})()`,
					Schema.String
				)
				.pipe(
					Effect.andThen(it.clock.advance(1_001)),
					Effect.andThen(page.read("String(Math.round(beats.currentTime))", Schema.String))
				),
		"1001"
	],
	[
		"a camera nobody sees",
		(page, person, it) =>
			Effect.gen(function* () {
				yield* person.permission("camera", "granted")
				yield* page.read(
					`(async () => {
						const seen = document.createElement("video")
						seen.style.display = "none"
						seen.muted = true
						document.body.append(seen)
						seen.srcObject = await navigator.mediaDevices.getUserMedia({ video: true })
						await seen.play()
						return ""
					})()`,
					Schema.String
				)
				yield* person.equip({ kind: "camera", state: "blank" })
				yield* it.clock.advance(3_000)
				return yield* page.read("String(document.querySelector('video').paused)", Schema.String)
			}),
		"false"
	],
	[
		"a call that finds no way out",
		(page) =>
			page.read(
				`(async () => {
					const call = new RTCPeerConnection()
					const ways = []
					call.onicecandidate = ({ candidate }) => { if (candidate?.candidate) { ways.push(candidate.candidate) } }
					call.createDataChannel("one")
					const done = new Promise((resolve) => { call.onicegatheringstatechange = () => { if (call.iceGatheringState === "complete") { resolve() } } })
					await call.setLocalDescription()
					await done
					call.close()
					return ways.length
				})()`,
				Schema.Finite
			),
		0
	]
]

/** Every way a page is reached beside a click, a key and a fetch. */
const WAYS: Arr.NonEmptyReadonlyArray<readonly [string, Deed]> = [
	[
		"a pointer of the device's kind",
		{ does: pressing("Touch", "hands"), shows: ({ hands }) => hands }
	],
	[
		"the date of an answer",
		{
			does: (_, page, it) =>
				page.look.pipe(
					Effect.map(({ facts }) => facts["dated"]),
					Effect.zipWith(it.clock.now, (dated, now) => Number(dated) - now)
				),
			shows: () => 0
		}
	],
	["an event of a stream", { does: pressing("Stream", "stream"), shows: () => "said" }],
	["a message of a socket", { does: pressing("Socket", "socket"), shows: () => "hello" }],
	[
		"an outside service over https",
		{ does: pressing("Outside", "outside"), shows: () => "a word" }
	],
	[
		"a whole address typed",
		{
			does: (person, page) =>
				Effect.gen(function* () {
					const other = yield* person.tab("https://outside.example/word")
					yield* page.go("https://outside.example/word")
					const looks = yield* Effect.all([other.look, page.look])
					return Arr.map(looks, (each) => each.text)
				}),
			shows: () => ["a word", "a word"]
		}
	],
	[
		"a drag",
		{
			does: (_, page) =>
				page.drag(css("#card"), css("#slot"), 4).pipe(
					Effect.andThen(page.look),
					Effect.map(({ facts }) => facts["slot"])
				),
			shows: ({ hands }) => (hands === "touch" ? "a finger on slot" : "the card")
		}
	],
	[
		"a stroke",
		{
			does: (_, page) =>
				page
					.stroke(css("#pad"), [
						{ x: 0.1, y: 0.125 },
						{ x: 0.3, y: 0.25 },
						{ x: 0.5, y: 0.5 },
						{ x: 0.9, y: 0.75 }
					])
					.pipe(
						Effect.andThen(page.look),
						Effect.map(({ facts }) => facts["stroke"])
					),
			shows: ({ hands }) =>
				Arr.join(
					Arr.map([40, 80, 120], (y) => `${hands} ${hands === "touch" ? "1" : "0.5"} ${String(y)}`),
					", "
				)
		}
	],
	[
		"a swipe across",
		{
			does: (_, page) =>
				page
					.stroke(css("#slot"), [
						{ x: 0.1, y: 0.5 },
						{ x: 0.5, y: 0.5 },
						{ x: 0.9, y: 0.5 }
					])
					.pipe(
						Effect.andThen(page.look),
						Effect.map(({ path }) => path)
					),
			shows: () => "/reached"
		}
	],
	[
		"a cookie carried in",
		{
			does: (person) =>
				person.carry([{ name: "session", value: "one", httpOnly: true }]).pipe(
					Effect.andThen(person.tab("/reached")),
					Effect.flatMap((page) => page.look),
					Effect.map(({ facts }) => facts["cookie"])
				),
			shows: () => "session=one"
		}
	],
	[
		"a tab the page opened",
		{
			does: (person, page) =>
				page.click(button("Open")).pipe(
					Effect.andThen(person.tabs),
					Effect.flatMap((tabs) => Option.getOrElse(Arr.last(tabs), () => page).look),
					Effect.map(({ path }) => path)
				),
			shows: () => "/notes"
		}
	],
	[
		"a worker made with no network",
		{
			does: (person, page) =>
				person.network({ kind: "off" }).pipe(
					Effect.andThen(
						page.read(
							`{
								globalThis.says = ""
								new Worker(URL.createObjectURL(new Blob(["postMessage(String(navigator.onLine))"]))).onmessage = ({ data }) => { says = data }
							} ""`,
							Schema.String
						)
					),
					Effect.andThen(page.look),
					Effect.andThen(page.read("[says, String(navigator.onLine)].join(' ')", Schema.String)),
					Effect.tap(() => person.network({ kind: "back" }))
				),
			shows: () => "false false"
		}
	],
	[
		"a page covered by a tab it opened",
		{
			does: (person) =>
				Effect.gen(function* () {
					const page = yield* person.tab("/standing")
					yield* page.click(button("Open"))
					const tabs = yield* person.tabs
					const last = Arr.last(tabs)
					yield* Option.match(last, { onNone: () => Effect.void, onSome: (tab) => tab.close })
					const { facts } = yield* page.look
					return facts["heard"]
				}),
			shows: () => "blur hidden visible focus"
		}
	],
	[
		"a beacon of a closed tab",
		{
			does: (_, page, it) => page.close.pipe(Effect.andThen(it.server.saved), Effect.map(Arr.last)),
			shows: () => Option.some("bye")
		}
	],
	[
		"a beacon of a tab with a service worker",
		{
			does: (_, page, it) =>
				page
					.click(button("Serve"))
					.pipe(
						Effect.andThen(page.reload),
						Effect.andThen(page.close),
						Effect.andThen(it.server.saved),
						Effect.map(Arr.takeRight(2))
					),
			shows: () => ["bye", "bye"]
		}
	],
	[
		"what a browser keeps while closed",
		{
			does: (person, page) =>
				page.click(button("Keep")).pipe(
					Effect.andThen(person.reopen),
					Effect.andThen(person.tabs),
					Effect.flatMap((tabs) =>
						person.tab("/reached").pipe(
							Effect.flatMap((again) => again.look),
							Effect.map(({ facts }) => [Arr.length(tabs), facts["kept"]])
						)
					)
				),
			shows: () => [0, "something"]
		}
	],
	...Arr.map(LABS, ([name, , shows]): readonly [string, Deed] => [
		name,
		{
			does: (person) =>
				person.tab("/lab").pipe(
					Effect.tap((page) => page.click(button(name))),
					Effect.flatMap((page) => page.look),
					Effect.map(({ facts }) => facts["said"])
				),
			shows: () => shows
		}
	]),
	...Arr.map(HANDLED, ([name, does, shows]): readonly [string, Deed] => [
		name,
		{
			does: (person, _, it) =>
				Effect.flatMap(person.tab("/hands"), (page) => does(page, person, it)),
			shows: () => shows
		}
	])
]

/** Those by name. */
export const DEEDS: ReadonlyMap<string, Deed> = new Map(WAYS)

/** Their names. */
export const DEED_NAMES = Arr.map(WAYS, ([name]) => name)

const up = (state: Extract<Network, { kind: "slow" }>) => state.up?.from ?? 0

/** What the notes page and its server came to `passed` milliseconds after one key, under one network. */
export const sentUnder = (
	state: Network,
	passed: number
): Readonly<{ saved: number; state: string }> => {
	const since = passed - 2_000
	if (since < 0 || state.kind === "off") {
		return { saved: 0, state: "unsaved" }
	}
	switch (state.kind) {
		case "back":
			return { saved: 1, state: "saved" }
		case "slow":
			return {
				saved: since >= up(state) ? 1 : 0,
				state: since >= up(state) + state.from ? "saved" : "unsaved"
			}
		case "deaf":
			return { saved: 1 + Math.floor(since / 1_000), state: "unsaved" }
	}
}

/** A network whose every latency is one, so that what comes of it can be told. */
export const plainNetworks: Gen<Network> = (source) => {
	const latency = source.draw(int(1, 3_000))
	const way = source.draw(int(1, 3_000))
	return source.draw(
		element([
			{ kind: "back" },
			{ kind: "off" },
			{ kind: "deaf" },
			{ kind: "slow", from: latency, to: latency },
			{ kind: "slow", from: latency, to: latency, up: { from: way, to: way } }
		] as const satisfies ReadonlyArray<Network>)
	)
}

const SLOW = { kind: "slow", from: 100, to: 3_000 } as const satisfies Network

const states = [
	{ kind: "back" },
	{ kind: "off" },
	SLOW,
	{ kind: "deaf" }
] as const satisfies ReadonlyArray<Network>

/** Every walk of up to six steps, its page's network with them. */
export const walks: Gen<Walk> = (source) => ({
	chance: source.draw(chance),
	steps: source.draw(
		array(
			(step) => {
				switch (step.pick(0, 3)) {
					case 0:
						return { kind: "write", text: step.draw(element(["a", "b", "\n"])) }
					case 1:
						return { kind: "wait", by: step.draw(int(1, 5_000)) }
					case 2:
						return { kind: "network", state: step.draw(element(states)) }
					default:
						return { kind: "reload" }
				}
			},
			{ min: 1, max: 6 }
		)
	)
})

/** Where a tab is put, or how long it is left there. */
type Stay = Readonly<{ kind: "stand"; where: Standing }> | Readonly<{ kind: "wait"; by: number }>

/** Every way to come and go, a while at each. */
export const stays: Gen<ReadonlyArray<Stay>> = array(
	(step) =>
		step.draw(boolean)
			? {
					kind: "stand",
					where: step.draw(element(["active", "aside", "hidden", "frozen"] as const))
				}
			: { kind: "wait", by: step.draw(int(1, 400_000)) },
	{ min: 1, max: 6 }
)

const EVERY = 20_000

/** What a page hears on its way from one standing to another. */
const heardBetween = (from: Standing, to: Standing): ReadonlyArray<string> => {
	if (from === to) {
		return []
	}
	const shown = (one: Standing) => one === "active" || one === "aside"
	return [
		...(from === "frozen" ? ["resume"] : []),
		...(from === "active" ? ["blur"] : []),
		...(shown(from) && !shown(to) ? ["hidden"] : []),
		...(!shown(from) && shown(to) ? ["visible"] : []),
		...(to === "active" ? ["focus"] : []),
		...(to === "frozen" ? ["freeze"] : [])
	]
}

/**
 * What the standing page shows after these stays, by Chrome's rules for a page nobody sees: a beat that comes due more
 * than five minutes after the page was hidden waits for the next whole minute, one of a frozen page for its return,
 * and a late one is one beat, on the old measure. Its worker's beats wait for nothing but a frozen page's return.
 */
export const stayed = (
	steps: ReadonlyArray<Stay>
): Readonly<Record<"heard" | "beats" | "worked" | "focus", string>> => {
	let [now, due, count, hid]: [number, number, number, number] = [
		0,
		EVERY,
		0,
		Number.POSITIVE_INFINITY
	]
	let where: Standing = "active"
	const heard: Array<string> = []
	const beats: Array<number> = []
	const worked: Array<number> = []
	let works = EVERY
	const comes = () => {
		if (where === "frozen") {
			return Number.POSITIVE_INFINITY
		}
		return due - hid >= 300_000 && count >= 4 ? Math.ceil(due / 60_000) * 60_000 : due
	}
	const until = (to: number) => {
		const began = now
		for (let at = comes(); at <= to; at = comes()) {
			now = Math.max(now, at)
			beats.push(now)
			count += 1
			due = (Math.floor(now / EVERY) + 1) * EVERY
		}
		now = began
		while (where !== "frozen" && works <= to) {
			now = Math.max(now, works)
			worked.push(now)
			works = (Math.floor(now / EVERY) + 1) * EVERY
		}
		now = to
	}
	for (const step of steps) {
		if (step.kind === "wait") {
			until(now + step.by)
		} else {
			for (const word of heardBetween(where, step.where)) {
				heard.push(word)
			}
			where = step.where
			hid = where === "active" || where === "aside" ? Number.POSITIVE_INFINITY : Math.min(hid, now)
			until(now)
		}
	}
	return {
		heard: Arr.join(heard, " "),
		beats: Arr.join(Arr.map(beats, String), " "),
		worked: Arr.join(Arr.map(worked, String), " "),
		focus: String(where === "active")
	}
}

/** What is done to a sound of two seconds. */
type Turn = "Play" | "Pause" | "Seek" | number

/** Its buttons, and waits between them. */
export const turns: Gen<ReadonlyArray<Turn>> = array(
	(step) => step.draw(element(["Play", "Pause", "Seek", step.draw(int(1, 2_500))] as const)),
	{ min: 1, max: 8 }
)

/** Where that sound is after them: its place in milliseconds, whether it stands, and when it last came to its end. */
export const soundedAfter = (
	steps: ReadonlyArray<Turn>
): Readonly<{ at: number; paused: boolean; ended: string }> => {
	let [now, at, playing, ended] = [MORNING, 0, false, ""]
	for (const step of steps) {
		if (step === "Play") {
			at = at === 2_000 ? 0 : at
			playing = true
		} else if (step === "Pause") {
			playing = false
		} else if (step === "Seek") {
			at = 500
		} else {
			const left = 2_000 - at
			if (playing && step >= left) {
				ended = String(now + left)
				at = 2_000
				playing = false
			} else {
				at += playing ? step : 0
			}
			now += step
		}
	}
	return { at, paused: !playing, ended }
}

/** Every device, whether the page may have it, and how it does. */
export const desks = finite((source) => {
	const kind = source.draw(element(["Camera", "Microphone", "Screen"] as const))
	const answer = source.draw(element(["granted", "denied", "blocked", "ask"] as const))
	return kind === "Screen"
		? {
				kind,
				answer,
				gear: {
					kind: "screen",
					state: source.draw(element(["monitor", "window", "browser"] as const))
				} as const
			}
		: {
				kind,
				answer,
				gear: {
					kind: kind === "Camera" ? "camera" : "microphone",
					state: source.draw(element(["works", "blank", "muted", "busy", "absent"] as const))
				} as const
			}
})

const SURFACES = {
	monitor: "screen:0:0 monitor",
	window: "window:1:0 window",
	browser: "web-contents-media-stream://1:1 browser"
} as const

/** What a page that asks for a device is told, in Chrome's words. */
export const toldOf = (
	kind: "Camera" | "Microphone" | "Screen",
	answer: Answer,
	state: Gear["state"]
): string => {
	if (state === "absent") {
		return "NotFoundError: Requested device not found"
	}
	switch (answer) {
		case "blocked":
			return "NotAllowedError: Permission denied by system"
		case "denied":
			return `NotAllowedError: Permission denied${kind === "Screen" ? " by user" : ""}`
		case "ask":
			return "asking"
		case "granted":
			switch (state) {
				case "busy":
					return `NotReadableError: Could not start ${kind === "Camera" ? "video" : "audio"} source`
				case "monitor":
				case "window":
				case "browser":
					return SURFACES[state]
				case "works":
				case "blank":
				case "muted":
				case "one":
				case "two":
				case "stopped":
					return kind
			}
	}
}

/** How a camera does, one after another, while a page shows what it takes. */
export const lenses = array(element(["works", "blank", "muted", "absent"] as const), {
	min: 1,
	max: 4
})

/**
 * What that page has seconds later: a camera that still gives pictures; the last one it gave where its computer has shut
 * it; and black as Chrome paints a stream that ended, once it was unplugged.
 */
export const takenBy = (
	ways: ReadonlyArray<"works" | "blank" | "muted" | "absent">
): Readonly<{ ended: string; moving: string; muted: string; picture: string }> => {
	const until = Arr.takeWhile(ways, (state) => state !== "absent")
	const ended = until.length < ways.length
	const isMuted = Option.contains(Arr.last(until), "muted")
	const seen = Arr.findLast(until, (state) => state !== "muted")
	return {
		ended: ended ? "yes" : "no",
		moving: ended || isMuted ? "no" : "yes",
		muted: isMuted ? "yes" : "no",
		picture: !ended && Option.getOrElse(seen, () => "works") === "works" ? "light" : "dark"
	}
}

/** A while of a recording: the microphone as it does then, or the lid closed. */
type While = Readonly<{ ear: "works" | "blank"; by: number }> | Readonly<{ lid: number }>

/** A recording's whiles. */
export const recordings: Gen<ReadonlyArray<While>> = array(
	(step) =>
		step.draw(boolean)
			? { ear: step.draw(element(["works", "blank"] as const)), by: step.draw(int(100, 3_000)) }
			: { lid: step.draw(int(5_000, 100_000)) },
	{ min: 1, max: 4 }
)

/** What such a recording holds: a second counts whole or, at a closed lid, to its end, and packets of twenty milliseconds. */
export const recorded = (whiles: ReadonlyArray<While>): string => {
	let [length, left, voice, ear] = [0, 1_000, false, "works"]
	for (const one of whiles) {
		if ("lid" in one) {
			length += left
			voice ||= ear === "works"
			left = 1_000
		} else {
			ear = one.ear
			length += one.by
			voice ||= ear === "works"
			left = 1_000 - ((1_000 - left + one.by) % 1_000)
		}
	}
	return `${String(length - (length % 20))} ${voice ? "a voice" : "silence"}`
}

/** How many walks a property here runs: each is long beside its worker's answer, so no more than show what it states. */
export const WALK_BUDGET = {
	floor: 12,
	steered: 0,
	rotating: 4,
	shrink: 40,
	window: 64,
	series: 1
} as const

/** Everything a law can read of a walk: each step's look, the page loaded again over a slow network, what the server was sent and what went wrong. */
export const noteWalk = (
	stand: Stand<Shelf>,
	walk: Walk
): Effect.Effect<Readonly<Record<string, unknown>>, WalkFailed, Scope.Scope> =>
	Effect.gen(function* () {
		const it = yield* stand.begin({ chance: walk.chance, start: MORNING })
		const person = yield* it.browser.person(LAPTOP)
		const page = yield* person.tab("/notes")
		const looks: Array<Look | string> = []
		for (const step of walk.steps) {
			switch (step.kind) {
				case "write":
					yield* Effect.ignore(page.type(label("Note"), step.text))
					break
				case "wait":
					yield* it.clock.advance(step.by)
					break
				case "network":
					yield* person.network(step.state)
					break
				case "reload":
					yield* page.reload
			}
			const look = yield* Effect.catchTag(page.look, "PageGone", (failure) =>
				Effect.succeed(failure.message)
			)
			looks.push(look)
		}
		yield* person.network(SLOW)
		yield* page.reload
		const last = yield* page.until("saved", (look) => look.facts["state"] === "saved", 10_000)
		const [saved, trouble] = yield* Effect.all([it.server.saved, person.trouble])
		return { looks, last, saved, trouble: faultsOf(trouble) }
	})

/** All the chance there is in a page: its own, its worker's of no address, and which of four requests under way comes first. */
export const chanceWalk = (
	stand: Stand<Shelf>,
	drawn: number
): Effect.Effect<Readonly<Record<string, unknown>>, WalkFailed, Scope.Scope> =>
	Effect.gen(function* () {
		const it = yield* stand.begin({ chance: drawn, start: MORNING })
		const person = yield* it.browser.person(LAPTOP)
		const page = yield* person.tab("/chance")
		const { facts } = yield* page.look
		const saved = yield* it.server.saved
		return { id: it.seed.uuid("one"), facts, saved }
	})

/** What the clocks page shows once so many milliseconds of the case have passed since it opened. */
export const secondsPassed = (
	passed: number
): Readonly<Record<"page" | "worker" | "service" | "faded" | "dimmed", string>> => {
	const ticked = passed - (passed % 1_000)
	return {
		page: String(MORNING + ticked),
		worker: String(MORNING + ticked),
		service: ticked === 0 ? "" : String(MORNING + ticked),
		faded: passed < 1_500 ? "no" : String(MORNING + 1_500),
		dimmed: passed < 1_201 ? "no" : String(MORNING + 1_201)
	}
}

/** A walk that never ends by itself: its page's one thread runs for good. */
export const hung = (stand: Stand<Shelf>): Effect.Effect<void, WalkFailed, Scope.Scope> =>
	Effect.gen(function* () {
		const it = yield* stand.begin({ chance: 0, start: MORNING })
		const person = yield* it.browser.person(LAPTOP)
		const page = yield* person.tab("/faults")
		yield* page.click(button("Hang"))
	})

/** A walk that kills its tab, loads it again and floods its console, over and over: `begun` once it did all that. */
export const wild = (
	stand: Stand<Shelf>,
	begun: Deferred.Deferred<void>
): Effect.Effect<void, WalkFailed, Scope.Scope> =>
	Effect.gen(function* () {
		const it = yield* stand.begin({ chance: 0, start: MORNING })
		const person = yield* it.browser.person(LAPTOP)
		const page = yield* person.tab("/faults")
		return yield* Effect.forever(
			page
				.click(button("Flood"))
				.pipe(
					Effect.andThen(page.crash),
					Effect.andThen(page.reload),
					Effect.andThen(Deferred.succeed(begun, undefined))
				)
		)
	})

/** How a walk is cut short: with its page hung, or once so many things have happened to its browser. */
type Ending = Readonly<{ hung: boolean; after: number }>

/** Every way to cut a walk short, from before its context was made to a few loads later. */
export const endings: Gen<Ending> = (source) => ({
	hung: source.draw(boolean),
	after: source.draw(int(0, 400))
})

const FIRST: Seed = { stream: () => ({ below: () => 0 }), uuid: (name) => name }

const SPARE: Own = {
	id: "own",
	seed: FIRST,
	start: MORNING,
	directory: "",
	serves: () => Effect.void,
	origin: ORIGIN
}

const Contexts = Schema.Struct({ browserContextIds: Schema.Array(Schema.String) })
const Targets = Schema.Struct({
	targetInfos: Schema.Array(
		Schema.Struct({ type: Schema.String, url: Schema.String, attached: Schema.Boolean })
	)
})
const Processes = Schema.Struct({
	processInfo: Schema.Array(Schema.Struct({ type: Schema.String }))
})

/** The renderers of a Chrome nobody uses: its first tab's, its address bar's, and the one it keeps ready. */
const CHROMES_OWN = 3

/** What such a Chrome holds. */
export const EMPTY: Readonly<{
	contexts: ReadonlyArray<string>
	targets: Array<string>
	extra: number
}> = {
	contexts: [],
	targets: [],
	extra: 0
}

/** A Chrome of the property's own, whose targets it can list, and walks on it that are cut short. */
export const ownChrome = Need.overRun(chromes, {
	key: "browser fixtures own Chrome",
	budget: 1_000,
	open: (value) =>
		Effect.gen(function* () {
			const cdp = yield* chromeOf(value, 1)
			const planted = yield* Effect.flatMap(FileSystem.FileSystem, plantedCode)
			const door = yield* doorman(cdp)
			const remains = Effect.gen(function* () {
				const { browserContextIds } = yield* cdp.send(
					undefined,
					"Target.getBrowserContexts",
					{},
					Contexts
				)
				const { targetInfos } = yield* cdp.send(undefined, "Target.getTargets", {}, Targets)
				const { processInfo } = yield* cdp.send(
					undefined,
					"SystemInfo.getProcessInfo",
					{},
					Processes
				)
				return {
					contexts: browserContextIds,
					targets: Arr.map(
						Arr.filter(targetInfos, (target) => target.attached),
						({ type, url }) => `${type} ${url}`
					),
					extra: Math.max(
						0,
						Arr.filter(processInfo, (process) => process.type === "renderer").length - CHROMES_OWN
					)
				}
			})
			const cut = ({ hung: hangs, after }: Ending) =>
				Effect.scoped(
					Effect.gen(function* () {
						const served = yield* (yield* notes.open("notes"))(SPARE)
						const signal = signalled()
						const people: Array<Browsing> = []
						const walked = Effect.gen(function* () {
							const person = yield* browsing(
								{
									cdp,
									doorman: door,
									chromes: value,
									planted,
									agents: agentsOf("159.0.0.0"),
									id: "own",
									name: "person 0",
									origins: new Map([[ORIGIN, served.port]]),
									seed: FIRST,
									signal,
									now: () => MORNING,
									blocks: undefined
								},
								LAPTOP
							)
							people.push(person)
							const clock = clockOf({
								people: () => people,
								parties: served.parties,
								waiting: served.waiting,
								signal,
								order: FIRST.stream("order"),
								at: { now: MORNING }
							})
							const page = yield* opened(
								{ cdp, clock, person, signal },
								hangs ? "/faults" : "/clocks"
							)
							if (hangs) {
								yield* page.click(button("Hang"))
							}
							return yield* Effect.forever(page.reload)
						})
						const over = Effect.gen(function* () {
							for (let seen = signal.count(); ; seen = signal.count()) {
								const asking = Arr.some(people, (person) =>
									Arr.some(person.proxy.lines(), (line) => line.url === `${ORIGIN}/draft`)
								)
								if (hangs ? asking : seen >= after) {
									return
								}
								yield* signal.past(seen)
							}
						})
						yield* walked.pipe(Effect.scoped, Effect.raceFirst(over))
					})
				)
			return { remains, cut }
		}).pipe(
			Effect.mapBoth({
				onFailure: (error) =>
					NeedFailed.make({ need: "browser fixtures own Chrome", message: error.message }),
				onSuccess: Effect.succeed
			})
		)
})

/** Where the page that is left stands: at the case's own address, or at its server's with a certificate. */
export const LEFT_AT = [INSIDE, ORIGIN] as const
/** Where a page's last notes go: to its server, which keeps them at once or takes its time and drops one whose sender gives up, or to an address that is nobody's. */
export const ADDRESSED = ["/save", "/care", "http://elsewhere.test/note"] as const
const noteTo = (address: string): string =>
	`fetch("${address}", { method: "POST", body: "left", keepalive: true }).catch(() => undefined)`
/** How many notes its server was left by a page that sent one, and one more as it was left, once its person has the network again. */
export const leftBy = Effect.fn("testing.browser.leftBy")(function* (
	{ browser, clock, server }: Case<Shelf>,
	{
		site,
		address,
		served,
		shut,
		network
	}: Readonly<{
		site: (typeof LEFT_AT)[number]
		address: (typeof ADDRESSED)[number]
		served: boolean
		shut: boolean
		network: Network
	}>
) {
	const person = yield* browser.person(LAPTOP)
	const page = yield* person.tab(`${site}/reached`)
	if (served) {
		yield* page.click(button("Serve"))
		yield* page.reload
	}
	yield* page.read(
		`addEventListener("pagehide", () => { ${noteTo(address)} }) ?? ''`,
		Schema.String
	)
	yield* person.network(network)
	yield* page.read(`${noteTo(address)} && ''`, Schema.String)
	const away = shut ? page.close : Effect.exit(page.go(`${site}/notes`))
	yield* away
	yield* clock.advance(CARE)
	yield* person.network({ kind: "back" })
	yield* person.tab(`${site}/reached`)
	const saved = yield* server.saved
	return Arr.filter(saved, (note) => note === "left").length
})
/** What a page shows once it was loaded again over a slow network, while an answer it reads or leaves unread was on its way to it. */
export const reloadedBefore = Effect.fn("testing.browser.reloadedBefore")(function* (
	{ browser, clock }: Case<Shelf>,
	reads: boolean
) {
	const person = yield* browser.person(LAPTOP)
	const page = yield* person.tab("/notes")
	yield* person.network({ kind: "slow", from: LATE, to: LATE })
	yield* page.read(
		`fetch("/noted").then((answer) => ${reads ? "answer.text()" : "answer.status"}) && ''`,
		Schema.String
	)
	yield* clock.advance(LATE / 2)
	yield* page.reload
	yield* clock.advance(LATE * 4)
	const { facts } = yield* page.look
	return facts["state"]
})
/** How many answers a page has of `asks` at once over a slow network and of one more, to where a page closed before it sent what outlived it. */
export const answeredBeside = Effect.fn("testing.browser.answeredBeside")(function* (
	{ browser, clock }: Case<Shelf>,
	asks: number
) {
	const person = yield* browser.person(LAPTOP)
	const left = yield* person.tab("/reached")
	yield* person.network({ kind: "slow", from: LATE, to: LATE })
	yield* left.read(`${noteTo("/save")} && ''`, Schema.String)
	yield* left.close
	yield* clock.advance(LATE * 2)
	yield* person.network({ kind: "back" })
	const page = yield* person.tab("/reached")
	yield* person.network({ kind: "slow", from: LATE, to: LATE })
	yield* page.read(
		`{
			globalThis.had = 0
			const has = (answer) => answer.text().then(() => { globalThis.had += 1 })
			for (let ask = 0; ask < ${asks}; ask += 1) { fetch("/noted?" + ask).then(has) }
			fetch("/save", { method: "POST", body: "one more" }).then(has)
		} ''`,
		Schema.String
	)
	yield* clock.advance(LATE * 8)
	return yield* page.read("globalThis.had", Schema.Finite)
})
/** What a page was given in one answer, its person's other word for one of them, and how each stands then and was told of it. */
export const words = finite((source) => ({
	asked: source.draw(element([["camera"], ["microphone"], ["camera", "microphone"]] as const)),
	over: source.draw(element(["camera", "microphone"] as const)),
	answer: source.draw(element(["granted", "denied", "blocked", "ask"] as const))
}))
export const tracksAfter = Effect.fn("testing.browser.tracksAfter")(function* (
	{ browser }: Case<Shelf>,
	{
		asked,
		over,
		answer
	}: Readonly<{
		asked: ReadonlyArray<"camera" | "microphone">
		over: "camera" | "microphone"
		answer: Parameters<Person["permission"]>[1]
	}>
) {
	const person = yield* browser.person(LAPTOP)
	yield* Effect.forEach(asked, (what) => person.permission(what, "granted"), { discard: true })
	const page = yield* person.tab("/desk")
	yield* page.read(
		`{
			globalThis.had = []
			const keeps = (track) => had.push({ track, told: 0 }) && track.addEventListener("ended", () => { had.find((one) => one.track === track).told += 1 })
			navigator.mediaDevices.getUserMedia({ video: ${Arr.contains<string>(asked, "camera")}, audio: ${Arr.contains<string>(asked, "microphone")} }).then((stream) => stream.getTracks().forEach(keeps))
		} ""`,
		Schema.String
	)
	yield* page.look
	yield* person.permission(over, answer)
	yield* page.look
	return yield* page.read(
		'had.map(({ track, told }) => [track.readyState, told].join(" "))',
		Schema.Array(Schema.String)
	)
})
/** What a page knows of its person's screens, before another is plugged in or out and after. */
export const screensTold = Effect.fn("testing.browser.screensTold")(function* (
	{ browser }: Case<Shelf>,
	ways: ReadonlyArray<"one" | "two">
) {
	const person = yield* browser.person(LAPTOP)
	const page = yield* person.tab("/desk")
	yield* page.read(
		`(globalThis.told = [], screen.addEventListener("change", () => told.push(screen.isExtended)), "")`,
		Schema.String
	)
	yield* Effect.forEach(ways, (state) => person.equip({ kind: "screens", state }), {
		discard: true
	})
	return yield* page.read("[screen.isExtended, ...told]", Schema.Array(Schema.Boolean))
})
const LATE = 2_000
