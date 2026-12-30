import { Array as Arr, Effect, Option, Schema, Struct } from "effect"
import { listening } from "#browser/chrome.ts"
import type { Device, Party, Server, Trouble } from "#browser/types.ts"

const http = process.getBuiltinModule("node:http")

/** A laptop, for a walk whose law is not the device's. */
export const LAPTOP: Device = {
	width: 1280,
	height: 800,
	scale: 1,
	hands: "mouse",
	timezone: "America/Chicago",
	language: "en-US"
}

/** The first instant of a case here: a Monday morning in Chicago. */
export const MORNING = Date.UTC(2027, 0, 4, 15)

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
<p>Draft: <span data-fact="draft"></span> <span data-fact="state">loading</span></p>
<script>
const note = document.querySelector("#note")
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
let timer
const send = async () => {
	const text = note.value
	try {
		const answer = await fetch("/save", { method: "POST", body: text })
		if (!answer.ok) { throw new Error("refused") }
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
})
</script>`

/** A page of buttons, each of which does one bad thing. */
const FAULTS = `<!doctype html><title>Faults</title>
<button id="hang">Hang</button><button id="flood">Flood</button><button id="throw">Throw</button>
<button id="reach">Reach</button><p data-fact="state">ready</p>
<script>
const on = (id, act) => document.querySelector("#" + id).addEventListener("click", act)
on("hang", () => { for (;;) {} })
on("flood", () => { for (let at = 0; at < 20000; at += 1) { console.error("flood " + at) } })
on("throw", () => { throw new Error("thrown") })
on("reach", () => { fetch("https://elsewhere.example/beacon").catch(() => {
	document.querySelector("[data-fact=state]").textContent = "refused"
}) })
</script>`

/** The clocks and the chance of a page, its worker and its service worker, each said once a second. */
const CLOCKS = `<!doctype html><title>Clocks</title>
<p>Page <span data-fact="page"></span></p><p>Worker <span data-fact="worker"></span></p>
<p>Service <span data-fact="service"></span></p><p>Chance <span data-fact="chance"></span></p>
<p>Faded <span data-fact="faded">no</span></p>
<style>@keyframes fade { from { opacity: 0.5 } to { opacity: 1 } } #fade { animation: fade 1500ms linear }</style>
<div id="fade">Fading</div>
<script>
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
const say = () => fact("page", Date.now())
say()
setInterval(say, 1000)
fact("chance", String(Math.random()) + crypto.randomUUID())
document.querySelector("#fade").addEventListener("animationend", () => fact("faded", String(Date.now())))
new Worker("/worker.js").onmessage = (event) => fact("worker", event.data)
navigator.serviceWorker.addEventListener("message", (event) => fact("service", event.data))
navigator.serviceWorker.register("/service.js").then(() => navigator.serviceWorker.ready).then(({ active }) => {
	setInterval(() => active.postMessage("time"), 1000)
})
</script>`

const WORKER = `postMessage(Date.now()); setInterval(() => postMessage(Date.now()), 1000)`
const SERVICE = `addEventListener("message", (event) => event.source.postMessage(Date.now()))`

/** A page that asks to share the screen, and says in what words it was refused. */
const SHARE = `<!doctype html><title>Share</title><button id="share">Share</button><p data-fact="state">ready</p>
<script>
document.querySelector("#share").addEventListener("click", () => {
	document.querySelector("[data-fact=state]").textContent = "asking"
	navigator.mediaDevices.getDisplayMedia({ video: true }).then(
		(stream) => { document.querySelector("[data-fact=state]").textContent = "shared " + stream.getVideoTracks().length },
		(error) => { document.querySelector("[data-fact=state]").textContent = error.name + ": " + error.message }
	)
})
</script>`

const PAGES: ReadonlyMap<string, readonly [string, string]> = new Map([
	["/notes", ["text/html", NOTES]],
	["/faults", ["text/html", FAULTS]],
	["/clocks", ["text/html", CLOCKS]],
	["/share", ["text/html", SHARE]],
	["/worker.js", ["text/javascript", WORKER]],
	["/service.js", ["text/javascript", SERVICE]]
])

/** What a walk may ask of its server: every note it was sent, in order. */
export type Shelf = Readonly<{ saved: Effect.Effect<ReadonlyArray<string>> }>

const still = (name: string): Party => ({
	name,
	set: () => Effect.void,
	next: Effect.succeedNone,
	settle: Effect.succeed(0)
})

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
		Effect.succeed(() =>
			Effect.gen(function* () {
				const saved: Array<string> = []
				const server = http.createServer((request, response) => {
					const path = request.url ?? "/"
					if (path === "/save") {
						const parts: Array<Buffer> = []
						request.on("data", (part: Buffer) => parts.push(part))
						request.on("end", () => {
							saved.push(Buffer.concat(parts).toString("utf8"))
							response.end("kept")
						})
						return
					}
					if (path === "/draft") {
						response.end(Option.getOrElse(Arr.last(saved), () => ""))
						return
					}
					const page = PAGES.get(path)
					response.writeHead(page === undefined ? 404 : 200, {
						"content-type": page?.[0] ?? "text/plain"
					})
					response.end(page?.[1] ?? "nothing here")
				})
				const port = yield* Effect.acquireRelease(listening(server), () =>
					Effect.sync(() => {
						server.close()
						server.closeAllConnections()
					})
				)
				return {
					port,
					routes: new Map(),
					waiting: Effect.succeed(0),
					parties: [still("notes")],
					handle: { saved: Effect.sync(() => [...saved]) }
				}
			})
		)
}
