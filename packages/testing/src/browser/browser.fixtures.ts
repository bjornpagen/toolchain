import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Schema,
	type Scope,
	String as Str,
	Struct
} from "effect"
import { button, chance, label } from "#browser/browser.ts"
import { chromeOf, chromes, listening } from "#browser/chrome.ts"
import { clockOf } from "#browser/clock.ts"
import { opened } from "#browser/page.ts"
import { type Browsing, browsing, doorman, plantedCode } from "#browser/person.ts"
import { signalled } from "#browser/signal.ts"
import {
	type Device,
	type Look,
	type Network,
	type Own,
	type Party,
	type Seed,
	type Server,
	type Stand,
	type Trouble,
	type WalkFailed,
	ORIGIN
} from "#browser/types.ts"
import { array, boolean, element, finite, type Gen, int } from "#gen.ts"
import { Need, NeedFailed } from "#property.ts"
import type { Trace } from "#runner/protocol.ts"
import { classOf } from "#sense.ts"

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
on("hang", () => { fetch("/draft"); for (;;) {} })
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

const PAGES: ReadonlyMap<string, readonly [string, string]> = new Map([
	["/notes", ["text/html", NOTES]],
	["/faults", ["text/html", FAULTS]],
	["/clocks", ["text/html", CLOCKS]],
	["/share", ["text/html", SHARE]],
	["/branches", ["text/html", BRANCHES.page]],
	[BRANCH_SCRIPT, ["text/javascript", BRANCHES.script]],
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

/** What a page hears when the screen is refused it, as Chrome 156, Chrome 159 and Edge said it. */
export const REFUSED = {
	denied: "NotAllowedError: Permission denied by user",
	blocked: "NotAllowedError: Permission denied by system"
} as const

/** One refusal, or one and then the other. */
export const refusals = finite(array(element(["denied", "blocked"] as const), { min: 1, max: 2 }))

/** A walk of the notes page: what decides its chance, and its steps. */
export type Walk = Readonly<{
	chance: number
	steps: ReadonlyArray<
		| Readonly<{ kind: "write"; text: string }>
		| Readonly<{ kind: "wait"; by: number }>
		| Readonly<{ kind: "network"; state: Network }>
		| Readonly<{ kind: "reload" }>
	>
}>

const states = [
	{ kind: "back" },
	{ kind: "off" },
	{ kind: "slow", from: 100, to: 3_000 },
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

/** How many walks a property here runs: each is long beside its worker's answer, so no more than show what it states. */
export const WALK_BUDGET = {
	floor: 12,
	steered: 0,
	rotating: 4,
	shrink: 40,
	window: 64,
	series: 1
} as const

/** Everything a law can read of a walk: each step's look, what the server was sent and what went wrong. */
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
		const [saved, trouble] = yield* Effect.all([it.server.saved, person.trouble])
		return { looks, saved, trouble: faultsOf(trouble) }
	})

/** What the clocks page shows once so many milliseconds of the case have passed since it opened. */
export const secondsPassed = (
	passed: number
): Readonly<Record<"page" | "worker" | "service" | "faded", string>> => {
	const ticked = passed - (passed % 1_000)
	return {
		page: String(MORNING + ticked),
		worker: String(MORNING + ticked),
		service: ticked === 0 ? "" : String(MORNING + ticked),
		faded: passed < 1_500 ? "no" : String(MORNING + 1_500)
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

/** A walk that kills its tab, loads it again and floods its console, over and over. */
export const wild = (stand: Stand<Shelf>): Effect.Effect<void, WalkFailed, Scope.Scope> =>
	Effect.gen(function* () {
		const it = yield* stand.begin({ chance: 0, start: MORNING })
		const person = yield* it.browser.person(LAPTOP)
		const page = yield* person.tab("/faults")
		return yield* Effect.forever(
			page.click(button("Flood")).pipe(Effect.andThen(page.crash), Effect.andThen(page.reload))
		)
	})

/** How a walk is cut short: with its page hung, or once so many things have happened to its browser. */
export type Ending = Readonly<{ hung: boolean; after: number }>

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
			const cdp = yield* chromeOf(value)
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
									agent: "a browser",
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
								start: MORNING,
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
