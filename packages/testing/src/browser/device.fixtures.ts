import { Array as Arr, Effect, Option, Schema } from "effect"
import { ending, LAPTOP, MORNING, notes, saying } from "#browser/browser.fixtures.ts"
import { button } from "#browser/browser.ts"
import type { App, Case, Page, Person, Server, Stand, WalkFailed } from "#browser/types.ts"

/**
 * What the device's property (device.test.ts) walks: a page that says what it is told of the time of day, of who shows
 * it, and of what each of the two lets it do.
 */

const PAGE = `<!doctype html><title>Device</title>
<p data-fact="heard"></p><p data-fact="keys"></p>
<button id="share">Share</button><button id="fill">Fill</button><button id="tab">Open</button><button id="guard">Guard</button>
<script>
const [heard, keys] = [[], []]
const say = (word) => { heard.push(word); document.querySelector("[data-fact=heard]").textContent = heard.join(", ") }
const said = (asked, word) => asked.then((given) => say(word(given)), (error) => say([error.name, error.message].join(": ")))
share.onclick = async () => {
	await said(navigator.mediaDevices.getDisplayMedia({ video: true }), (stream) => stream.getVideoTracks()[0].getSettings().displaySurface)
	if (!navigator.userAgent.includes("Electron/")) { return }
	const video = { mandatory: { chromeMediaSource: "desktop" } }
	await said(navigator.mediaDevices.getUserMedia({ audio: false, video }), (stream) => {
		const [track] = stream.getVideoTracks()
		track.onended = () => say("ended")
		return [track.label, track.getSettings().displaySurface].join(" ")
	})
}
fill.onclick = () => said(document.documentElement.requestFullscreen(), () => document.fullscreenElement === document.documentElement ? "filled" : "not filled")
document.onfullscreenchange = () => say(document.fullscreenElement === null ? "window" : "full")
document.onkeydown = (event) => { keys.push(event.key); document.querySelector("[data-fact=keys]").textContent = keys.join(" ") }
tab.onclick = () => say(String(window.open("/other") === null))
guard.onclick = () => { onbeforeunload = (event) => event.preventDefault(); say("guarded") }
</script>`

/** A server of that page alone. */
export const pages: Server<string, undefined> = {
	key: "device",
	budget: notes.budget,
	shared: {
		key: "browser fixtures device",
		budget: 1_000,
		value: Schema.String,
		open: () => Effect.succeed("device")
	},
	reads: () => [],
	open: () =>
		Effect.succeed(() =>
			Effect.map(ending(saying("text/html", PAGE)), (port) => ({
				port,
				routes: new Map(),
				waiting: Effect.succeed(0),
				parties: [],
				handle: undefined
			}))
		)
}

const SCREEN =
	"[screen.width, screen.height, outerWidth, outerHeight, innerWidth, innerHeight, screen.isExtended].join()"

type Deed = Readonly<{
	name: string
	does: (page: Page, person: Person, it: Case<undefined>) => Effect.Effect<unknown, WalkFailed>
	shows: (app: App, ahead: number) => unknown
}>

const heard = (page: Page) => Effect.map(page.look, ({ facts }) => facts["heard"])

const Texts = Schema.Array(Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]))

const DEEDS: Arr.NonEmptyReadonlyArray<Deed> = [
	{
		name: "the time of day, wherever it is read, and what waits",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* it.clock.advance(5_000)
				const year = "{ year: 'numeric' }"
				const said = yield* page.read(
					`(async () => {
						const worker = new Worker(URL.createObjectURL(new Blob(["postMessage(Date.now())"])))
						const there = await new Promise((resolve) => { worker.onmessage = (event) => resolve(event.data) })
						const from = ${String(MORNING)}
						return [Date.now() - from, new Date().getTime() - from, there - from, performance.timeOrigin - from,
							Temporal.Now.instant().epochMilliseconds - from, new File([], "a").lastModified - from, performance.now(),
							new Intl.DateTimeFormat("en-US", ${year}).format(), new Intl.DateTimeFormat("en-US", ${year}).formatToParts()[0].value]
					})()`,
					Texts
				)
				return said
			}),
		shows: (_, ahead) => {
			const year = ahead < 0 ? "2026" : "2027"
			return [
				ahead + 5_000,
				ahead + 5_000,
				ahead + 5_000,
				ahead,
				ahead + 5_000,
				ahead + 5_000,
				5_000,
				year,
				year
			]
		}
	},
	{
		name: "a timer, and a cookie the page ends by its own clock",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* page.read(
					`(setTimeout(() => say("late"), 3000), document.cookie = "a=1; expires=" + new Date(Date.now() + 60000).toUTCString())`,
					Schema.String
				)
				const cookie = page.read("document.cookie", Schema.String)
				yield* it.clock.advance(2_999)
				const before = yield* heard(page)
				yield* it.clock.advance(1)
				const after = yield* heard(page)
				yield* it.clock.advance(55_000)
				const held = yield* cookie
				yield* it.clock.advance(5_000)
				const gone = yield* cookie
				return [before, after, held, gone]
			}),
		shows: () => ["", "late", "a=1", ""]
	},
	{
		name: "who shows it",
		does: (page) =>
			page.read(
				`(async () => {
					const { fullVersionList } = await navigator.userAgentData.getHighEntropyValues(["fullVersionList"])
					const worker = new Worker(URL.createObjectURL(new Blob(["postMessage(navigator.userAgent)"])))
					const there = await new Promise((resolve) => { worker.onmessage = (event) => resolve(event.data) })
					return [there === navigator.userAgent, / TimeBack\\/\\S+ Chrome\\/156\\S+ Electron\\/45/.test(there), navigator.platform,
						fullVersionList.length, Object.keys(chrome).length === 0, navigator.webdriver]
				})()`,
				Texts
			),
		shows: (app) =>
			app === "timeback"
				? [true, true, "MacIntel", 2, true, false]
				: [true, false, "Linux x86_64", 3, false, false]
	},
	{
		name: "what it may do before anyone was asked",
		does: (page) =>
			page.read(
				`(async () => {
					const states = await Promise.all(["camera", "microphone", "notifications", "geolocation"].map((name) => navigator.permissions.query({ name })))
					const devices = await navigator.mediaDevices.enumerateDevices()
					return [...states.map(({ state }) => state), ...devices.map(({ label }) => label), await navigator.storage.persist()]
				})()`,
				Texts
			),
		shows: (app) =>
			app === "timeback"
				? ["granted", "granted", "granted", "granted", "Camera", "Microphone", true]
				: ["prompt", "prompt", "prompt", "prompt", "", "", false]
	},
	{
		name: "the screen shared, and its sharing ended by the system",
		does: (page, person) =>
			Effect.gen(function* () {
				yield* person.permission("screen", "granted")
				yield* page.click(button("Share"))
				yield* person.equip({ kind: "screen", state: "stopped" })
				return yield* heard(page)
			}),
		shows: (app) =>
			app === "timeback" ? "NotSupportedError: Not supported, Screen , ended" : "monitor"
	},
	{
		name: "the screen refused by the system",
		does: (page, person) =>
			person
				.permission("screen", "blocked")
				.pipe(Effect.andThen(page.click(button("Share"))), Effect.andThen(heard(page))),
		shows: (app) =>
			app === "timeback"
				? "NotSupportedError: Not supported, NotAllowedError: Permission denied by system"
				: "NotAllowedError: Permission denied by system"
	},
	{
		name: "the screen filled, and the key that leaves it",
		does: (page) =>
			Effect.gen(function* () {
				yield* page.click(button("Fill"))
				yield* page.key("Escape")
				yield* page.stand("hidden")
				yield* page.stand("active")
				const { facts } = yield* page.look
				return [facts["heard"], facts["keys"]]
			}),
		shows: (app) => (app === "timeback" ? ["filled", "Escape"] : ["filled, full, window", ""])
	},
	{
		name: "its one screen, and a window over all of it, filled or not",
		does: (page) =>
			Effect.gen(function* () {
				const before = yield* page.read(SCREEN, Schema.String)
				yield* page.click(button("Fill"))
				return [before, yield* page.read(SCREEN, Schema.String)]
			}),
		shows: () => ["1280,800,1280,800,1280,800,false", "1280,800,1280,800,1280,800,false"]
	},
	{
		name: "a question put to the person by the page",
		does: (page) =>
			page.read(
				`(() => { try { return ["answered", prompt("Name?")] } catch (error) { return [error.message] } })()`,
				Texts
			),
		shows: (app) => (app === "timeback" ? ["prompt() is not supported."] : ["answered", ""])
	},
	{
		name: "a page that asks before it is left",
		does: (page, person) =>
			Effect.gen(function* () {
				yield* page.click(button("Guard"))
				yield* page.reload
				const after = yield* heard(page)
				yield* page.click(button("Guard"))
				yield* page.go("/other")
				const { path } = yield* page.look
				yield* page.close
				const left = yield* person.tabs
				return [after, path, left.length]
			}),
		shows: (app) => (app === "timeback" ? ["guarded", "/", 0] : ["", "/other", 0])
	},
	{
		name: "a tab the page opens",
		does: (page, person) =>
			Effect.gen(function* () {
				yield* page.click(button("Open"))
				const none = yield* heard(page)
				const tabs = yield* person.tabs
				const paths = yield* Effect.forEach(tabs, (tab) => Effect.map(tab.look, ({ path }) => path))
				return [none, ...paths]
			}),
		shows: (app) => [String(app === "timeback"), "/", "/other"]
	}
]

export const DEVICE_DEEDS = Arr.map(DEEDS, ({ name }) => name)

/** On time, five seconds fast, and four days slow, which is another year. */
export const AHEADS = [0, 5_000, -345_600_000] as const

const BY_NAME: ReadonlyMap<string, Deed> = new Map(Arr.map(DEEDS, (deed) => [deed.name, deed]))

/** What a deed came to on such a device, beside what it is to come to. */
export const shownBy = (stand: Stand<undefined>, name: string, app: App, ahead: number) =>
	Effect.gen(function* () {
		const deed = Option.getOrThrow(Option.fromUndefinedOr(BY_NAME.get(name)))
		const it = yield* stand.begin({ chance: 0, start: MORNING })
		const person = yield* it.browser.person({ ...LAPTOP, app, ahead })
		const page = yield* person.tab("/")
		return { is: yield* deed.does(page, person, it), shall: deed.shows(app, ahead) }
	})

/** What announces the size of a JPEG picture, in the kind Chrome writes: the mark, its length, the depth, then both. */
const FRAME = Buffer.from([0xff, 0xc0])

/** The size of a JPEG picture in its own pixels. */
export const sizeOf = (jpeg: Uint8Array): Readonly<{ width: number; height: number }> => {
	const bytes = Buffer.from(jpeg)
	const at = bytes.indexOf(FRAME)
	return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) }
}
