import { Array as Arr, Effect, Option, Schema, String as Str } from "effect"
import { button, css, label, nth, within } from "#browser/browser.ts"
import type { Case, Device, Look, Page, Person, Target, WalkFailed } from "#browser/types.ts"

/** Everything a person does in a frame, on a page whose frame stands below its fold, drawn larger, behind a border. */

/** How a frame comes by its document: two its page may read, and two Chrome runs in a process of their own. */
export const FRAMES = ["same", "written", "sandboxed", "data"] as const

type Kind = (typeof FRAMES)[number]

const OUTER = `<!doctype html><title>Outer</title><meta name="viewport" content="width=device-width">
<style>body { margin: 0; height: 3000px; font: 12px sans-serif } button { width: 100px; height: 30px }</style>
<button>Mine</button> <button id="hide">Cover</button><button id="away">Remove</button><button id="fill">Fill</button>
<p data-fact="page">0</p><p data-fact="outside"></p><p data-fact="active">no</p><p data-fact="shared">outer</p>
<div style="position: absolute; top: 1200px; left: 16px; zoom: 1.25">
<div id="hold"></div><button id="under">Mine</button><div id="over" hidden style="position: absolute; inset: 0"></div></div>
<script>
const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
const frame = document.createElement("iframe")
frame.style.cssText = "display: block; width: 240px; height: 200px; border: 4px solid; padding: 6px"
const kind = location.search.slice(1)
const heard = []
for (const name of ["focus", "blur"]) { addEventListener(name, () => { heard.push(name); fact("outside", heard.join(" ")) }) }
document.querySelector("#hide").onclick = () => { document.querySelector("#over").hidden = false }
document.querySelector("#under").onclick = () => { fact("page", "under") }
document.querySelector("#fill").onclick = () => { document.documentElement.requestFullscreen() }
document.querySelector("#away").onclick = () => { frame.remove() }
addEventListener("message", ({ data, source }) => {
	fact("active", navigator.userActivation.isActive ? "yes" : "no")
	fact("page", data)
	if (data < 60) { source.postMessage(data + 1, "*") }
})
const placed = async () => {
	if (kind === "same") { frame.src = "/inner" }
	if (kind === "written") { frame.srcdoc = await (await fetch("/inner")).text() }
	if (kind === "sandboxed" || kind === "data") { frame.sandbox = "allow-scripts" }
	if (kind === "sandboxed") { frame.src = "/inner" }
	if (kind === "data") { frame.src = "data:text/html;charset=utf-8," + encodeURIComponent(await (await fetch("/inner")).text()) }
	document.querySelector("#hold").append(frame)
}
void placed()
</script>`

const INNER = `<!doctype html><title>Inner</title>
<style>body { margin: 0; height: 2000px; font: 12px sans-serif } body > * { position: absolute; margin: 0 }
button { width: 100px; height: 30px } @keyframes go { from { left: 0 } to { left: 50px } }</style>
<label style="top: 5px; left: 10px">Field <input style="width: 100px"></label>
<div id="pad" style="top: 40px; left: 20px; width: 200px; height: 80px; background: #eee; touch-action: none"></div>
<div id="card" draggable="true" style="top: 130px; left: 10px; width: 60px; height: 40px; background: #ccc">Card</div>
<div id="slot" style="top: 130px; left: 120px; width: 60px; height: 40px; background: #ddd">Slot</div>
<button id="far" style="top: 1400px; left: 40px">Far</button><button id="serve" style="top: 1500px; left: 40px">Serve</button><button id="empty" style="top: 1550px; left: 40px">Empty</button>
<p style="top: 1600px"><b data-fact="clicks">0</b> <b data-fact="field"></b> <b data-fact="stroke"></b> <b data-fact="slot">empty</b>
<b data-fact="frame">0</b> <b data-fact="inside"></b> <b data-fact="beats">0</b> <b data-fact="grown">0</b> <b data-fact="scrolled">0</b>
<b data-fact="shared">inner</b> <b data-fact="bar"></b></p><i id="moves" style="top: 180px">.</i>
<script>
const at = (name) => document.querySelector(name)
const fact = (name, text) => { at("[data-fact=" + name + "]").textContent = text }
const more = (name) => fact(name, Number(at("[data-fact=" + name + "]").textContent) + 1)
at("#far").onclick = () => more("clicks")
at("input").oninput = ({ target }) => fact("field", target.value)
const strokes = []
for (const name of ["pointerdown", "pointermove", "pointerup"]) {
	at("#pad").addEventListener(name, (event) => {
		if (name === "pointermove" && event.buttons === 0) { return }
		strokes.push(Math.round(event.offsetX) + "," + Math.round(event.offsetY))
		fact("stroke", strokes.join(" "))
	})
}
at("#card").ondragstart = (event) => event.dataTransfer.setData("text/plain", "the card")
at("#slot").ondragover = (event) => event.preventDefault()
at("#slot").ondrop = (event) => { event.preventDefault(); fact("slot", event.dataTransfer.getData("text/plain")) }
const heard = []
for (const name of ["focus", "blur"]) { addEventListener(name, () => { heard.push(name); fact("inside", heard.join(" ")) }) }
addEventListener("message", async ({ data }) => { fact("frame", data); await null; parent.postMessage(data + 1, "*") })
at("#serve").onclick = () => { at("#pad").style.height = "90px"; parent.postMessage(1, "*") }
at("#empty").onclick = () => { const root = document.documentElement; root.remove(); setTimeout(() => document.append(root), 500) }
new ResizeObserver(() => more("grown")).observe(at("#pad"))
addEventListener("scroll", () => fact("scrolled", scrollY))
addEventListener("load", () => fact("bar", innerWidth > document.documentElement.clientWidth ? "beside" : "over"))
setInterval(() => more("beats"), 100)
at("#moves").style.animation = "go 1s"
</script>`

/** The two pages, by their paths. */
export const FRAME_PAGES: ReadonlyArray<readonly [string, readonly [string, string]]> = [
	["/outer", ["text/html", OUTER]],
	["/inner", ["text/html", INNER]]
]

const FRAME = css("iframe")

const factOf = (page: Page, ...names: ReadonlyArray<string>) =>
	Effect.map(page.look, ({ facts }) => Arr.map(names, (name) => facts[name]))

/** Why nobody could. */
const refused = (act: Effect.Effect<void, WalkFailed>) =>
	Effect.match(act, {
		onSuccess: () => "done",
		onFailure: (failure) => (failure._tag === "CannotAct" ? failure.why : failure._tag)
	})

type Deed = Readonly<{
	name: string
	does: (page: Page, person: Person, it: Case<unknown>) => Effect.Effect<unknown, WalkFailed>
	shows: (device: Device) => unknown
}>

const nodeOf = (look: Look, name: string) =>
	Option.getOrThrow(Arr.findFirst(look.nodes, (node) => node.name === name))

const rounded = ({ x, y, width, height }: Look["nodes"][number]["box"]) =>
	Arr.map([x, y, width, height], Math.round)

const every = (target: Target): Target => within(css("#hold"), target)

/** What is done in the frame, and what there is to see for it whatever the frame is. */
const DEEDS: Arr.NonEmptyReadonlyArray<Deed> = [
	{
		name: "a button below the fold of its frame, itself below the fold of its page",
		does: (page) =>
			page.click(button("Far")).pipe(Effect.andThen(factOf(page, "clicks", "shared"))),
		shows: () => ["1", "inner"]
	},
	{
		name: "a field typed into, with the keyboard then in the frame",
		does: (page) =>
			Effect.gen(function* () {
				yield* page.type(label("Field"), "ab")
				yield* page.key("c")
				const look = yield* page.look
				return [
					look.facts["field"],
					look.facts["outside"],
					look.facts["inside"],
					Arr.map(
						Arr.filter(look.nodes, (node) => node.focused),
						(node) => node.name
					)
				]
			}),
		shows: () => ["abc", "blur", "focus", ["Field"]]
	},
	{
		name: "a stroke, in the frame's own measure",
		does: (page) =>
			page
				.stroke(css("#pad"), [
					{ x: 0.1, y: 0.25 },
					{ x: 0.5, y: 0.5 },
					{ x: 0.9, y: 0.75 }
				])
				.pipe(Effect.andThen(factOf(page, "stroke"))),
		shows: () => ["20,20 100,40 180,60 180,60"]
	},
	{
		name: "a drag from one element of the frame to another",
		does: (page) =>
			page.drag(css("#card"), css("#slot"), 4).pipe(Effect.andThen(factOf(page, "slot"))),
		shows: ({ hands }) => [hands === "touch" ? "empty" : "the card"]
	},
	{
		name: "a wheel over the frame",
		does: (page) =>
			page.scroll(css("#pad"), { x: 0, y: 120 }).pipe(Effect.andThen(factOf(page, "scrolled"))),
		shows: () => ["96"]
	},
	{
		name: "the bar it scrolls by, which on a touch screen lies over what it scrolls",
		does: (page) => factOf(page, "bar"),
		shows: ({ hands }) => [hands === "touch" ? "over" : "beside"]
	},
	{
		name: "sixty messages passed to and fro",
		does: (page) =>
			page
				.click(button("Serve"))
				.pipe(Effect.andThen(factOf(page, "page", "frame", "active", "grown"))),
		shows: () => ["61", "60", "yes", "2"]
	},
	{
		name: "a second of its timers",
		does: (page, _, it) => it.clock.advance(1_000).pipe(Effect.andThen(factOf(page, "beats"))),
		shows: () => ["10"]
	},
	{
		name: "a frame out of view, which Chrome draws no more",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* page.click(button("Far"))
				yield* page.read("(scrollTo(0, 0), '')", Schema.String)
				yield* it.clock.advance(1_000)
				const look = yield* page.look
				return [look.facts["beats"], nodeOf(look, "Far").reachable]
			}),
		shows: () => ["10", false]
	},
	{
		name: "a button of the page brought up to where its frame stood until then",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* page.read(
					"(document.querySelector('iframe').style.height = '1400px', scrollTo(0, 1300), '')",
					Schema.String
				)
				yield* it.clock.advance(1_000)
				yield* page.click(css("#under"))
				return yield* factOf(page, "page")
			}),
		shows: () => ["under"]
	},
	{
		name: "where it all is",
		does: (page) =>
			Effect.map(page.look, (look) => [
				rounded(nodeOf(look, "Far").box),
				rounded(nodeOf(look, "Serve").box),
				Str.includes("Slot")(look.text)
			]),
		shows: () => [[83, 3263, 125, 38], [83, 3388, 125, 38], true]
	},
	{
		name: "a frame that is covered",
		does: (page) =>
			Effect.gen(function* () {
				yield* page.click(button("Cover"))
				const why = yield* refused(page.click(button("Far")))
				const look = yield* page.look
				return [why, nodeOf(look, "Far").reachable]
			}),
		shows: () => ["covered", false]
	},
	{
		name: "a frame taken away",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* page.click(button("Far"))
				yield* page.click(button("Remove"))
				yield* it.clock.advance(1_000)
				const why = yield* refused(page.click(button("Far")))
				const [clicks, shared] = yield* factOf(page, "clicks", "shared")
				return [why, clicks, shared]
			}),
		shows: () => ["absent", undefined, "outer"]
	},
	{
		name: "the frame named, and the buttons of page and frame told in their order",
		does: (page) =>
			Effect.gen(function* () {
				const told = yield* refused(page.click(css("button")))
				yield* page.click(nth(4, css("button")))
				yield* page.click(every(button("Far")))
				yield* page.click(within(FRAME, nth(0, css("button"))))
				const outside = yield* refused(page.click(within(FRAME, button("Mine"))))
				return [told, outside, ...(yield* factOf(page, "clicks"))]
			}),
		shows: () => ["several", "absent", "3"]
	},
	{
		name: "a frame with nothing in its document yet as its page fills the screen",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* page.click(button("Empty"))
				yield* page.click(button("Fill"))
				yield* it.clock.advance(1_000)
				yield* page.click(button("Far"))
				return yield* factOf(page, "clicks")
			}),
		shows: () => ["1"]
	},
	{
		name: "another app over the tab whose frame has the keyboard, and back",
		does: (page) =>
			Effect.gen(function* () {
				yield* page.type(label("Field"), "a")
				yield* page.stand("aside")
				yield* page.stand("active")
				yield* page.stand("hidden")
				yield* page.stand("active")
				return yield* factOf(page, "outside", "inside")
			}),
		shows: () => ["blur", "focus blur focus blur focus"]
	},
	{
		name: "a tab stopped by its system, and back",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* page.stand("frozen")
				yield* it.clock.advance(60_000)
				yield* page.stand("active")
				return yield* factOf(page, "beats")
			}),
		shows: () => ["1"]
	}
]

export const FRAME_DEEDS = Arr.map(DEEDS, ({ name }) => name)

const BY_NAME: ReadonlyMap<string, Deed> = new Map(Arr.map(DEEDS, (deed) => [deed.name, deed]))

/** What a deed came to in a frame of this kind, on a page that fills its screen or not, beside what it comes to in every one. */
export const livedIn = (
	it: Case<unknown>,
	person: Person,
	device: Device,
	kind: Kind,
	fills: boolean,
	name: string
): Effect.Effect<Readonly<{ seen: unknown; shown: unknown }>, WalkFailed> =>
	Effect.gen(function* () {
		const deed = Option.getOrThrow(Option.fromUndefinedOr(BY_NAME.get(name)))
		const page = yield* person.tab(`/outer?${kind}`)
		yield* fills ? page.click(button("Fill")) : Effect.void
		return { seen: yield* deed.does(page, person, it), shown: deed.shows(device) }
	})
