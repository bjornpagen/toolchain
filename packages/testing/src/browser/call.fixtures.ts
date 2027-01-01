import { Array as Arr, Effect, Option, Schema } from "effect"
import { ending, LAPTOP, MORNING, notes, saying } from "#browser/browser.fixtures.ts"
import { button } from "#browser/browser.ts"
import { type CallRoom, callRoom, type CallSeen } from "#browser/call.ts"
import type { Case, Page, Person, Server, Stand, WalkFailed } from "#browser/types.ts"

/**
 * What the call's property (call.test.ts) walks: a page that speaks the few words of Daily's protocol `callRoom`
 * answers, with a call machine of its own that `callRoom` serves. Daily's own client and machine are not in this
 * repository: that they come to the same is seen in a repository that has them.
 */

/** The page's client: it looks the room up, speaks on the room's socket, and says what it hears and when. */
const CLIENT = `(() => {
	const began = Date.now()
	const story = []
	const fact = (name, text) => { document.querySelector("[data-fact=" + name + "]").textContent = text }
	const say = (word) => { story.push([Date.now() - began, word].join(" ")); fact("story", story.join(", ")) }
	let line
	let answers = 0
	let presence = {}
	const send = (msgStr, msgData) => line.send(JSON.stringify({ mtgStr: "case/room", from: "someone", msgStr, msgData }))
	const shows = (more) => { presence = { ...presence, ...more }; send("sig-presence", presence) }
	const join = async (name) => {
		let room
		try {
			const form = new URLSearchParams({ joinToken: "a token" })
			room = await (await fetch("https://gs.daily.co/rooms/check/case/" + name, { method: "POST", body: form })).json()
		} catch { say("unreached"); return }
		if (room.error) { say(room.error); return }
		const socket = new WebSocket(room.worker.wssUri)
		let beat
		line = socket
		socket.onopen = () => {
			send("join-for-sig", { presence, lTs: "joined" })
			beat = setInterval(() => send("sig-ack", { lTs: "beat" }), 2000)
		}
		socket.onmessage = ({ data }) => {
			const { msgStr, topology, lTs } = JSON.parse(data)
			if (msgStr !== "sig-ack") { say(msgStr); return }
			if (lTs === "joined") { say(["in", topology].join(" ")) }
			if (lTs.length > 9) { say(["long", lTs.length].join(" ")) }
			answers += 1
			fact("answers", answers)
		}
		socket.onclose = ({ code }) => { clearInterval(beat); say(["closed", code].join(" ")) }
	}
	const acts = {
		Join: () => join("room"),
		Other: () => join("other"),
		Camera: () => shows({ camInfo: {}, videoState: "", audioState: "u" }),
		Share: () => shows({ screenInfo: {}, screenVideoState: "" }),
		Again: () => shows({}),
		Unshare: () => shows({ screenInfo: undefined }),
		Long: () => { for (const length of [200, 70_000]) { send("sig-ack", { lTs: "x".repeat(length) }) } },
		Leave: () => { send("sig-presence", "sig-disconnect"); line.close() }
	}
	for (const [name, act] of Object.entries(acts)) {
		const button = document.createElement("button")
		button.textContent = name
		button.onclick = act
		document.body.append(button)
	}
})()`

const VERSION = "1.2.3"

const PAGE = `<!doctype html><title>Call</title><p data-fact="story"></p><p data-fact="answers"></p>
<script src="https://c.daily.co/call-machine/versioned/${VERSION}/static/call-machine-object-bundle.js"></script>`

/** The page, by its path. */
const PATH = "/call"

/** The notes' server with a call beside it, whose page is its own. */
export const calls: Server<string, CallRoom> = {
	key: "calls",
	budget: notes.budget,
	shared: {
		key: "browser fixtures calls",
		budget: 1_000,
		value: Schema.String,
		open: () => Effect.succeed("calls")
	},
	reads: () => [],
	open: () =>
		Effect.succeed((own) =>
			Effect.gen(function* () {
				const room = yield* callRoom(own, {
					version: VERSION,
					script: Buffer.from(CLIENT, "utf8")
				})
				const port = yield* ending(saying("text/html", PAGE))
				return {
					port,
					routes: room.routes,
					waiting: room.waiting,
					parties: [room.party],
					handle: room
				}
			})
		)
}

type Turn = Readonly<{
	name: string
	does: (page: Page, person: Person, it: Case<CallRoom>) => Effect.Effect<unknown, WalkFailed>
	/** What the page says it heard, and what the far side saw of it. */
	story: string
	seen: ReadonlyArray<CallSeen>
}>

const asked = (at: number, room = "case/room"): CallSeen => ({
	at,
	kind: "asked",
	room,
	token: "a token"
})
const met = (at: number, kind: "joined" | "left" | "lost"): CallSeen => ({
	at,
	kind,
	who: "someone"
})
const shows = (camera: string, microphone: string, screen: string): CallSeen => ({
	at: 0,
	kind: "shows",
	who: "someone",
	camera,
	microphone,
	screen
})

const pressed = (page: Page, ...names: ReadonlyArray<string>) =>
	Effect.forEach(names, (name) => page.click(button(name)), { discard: true })

const TURNS: Arr.NonEmptyReadonlyArray<Turn> = [
	{
		name: "a call joined, and six seconds of it",
		does: (page, _, it) =>
			pressed(page, "Join").pipe(
				Effect.andThen(it.clock.advance(6_000)),
				Effect.andThen(page.until("each beat answered", ({ facts }) => facts["answers"] === "4", 0))
			),
		story: "0 in peer",
		seen: [asked(0), met(0, "joined")]
	},
	{
		name: "a lookup that takes three seconds",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* it.server.answer({ kind: "slow", by: 3_000 })
				yield* pressed(page, "Join")
				yield* it.clock.advance(2_999)
				yield* page.until("no answer yet", ({ facts }) => facts["story"] === "", 0)
				yield* page.until("the answer", ({ facts }) => facts["story"] !== "", 1)
			}),
		story: "3000 in peer",
		seen: [asked(0), met(3_000, "joined")]
	},
	...Arr.map(
		[
			["exp-room", "exp-room"],
			["nbf-room", "nbf-room"],
			["no-room", "Room does not exist"]
		] as const,
		([why, word]): Turn => ({
			name: `a room refused: ${why}`,
			does: (page, _, it) =>
				it.server.answer({ kind: "refuse", why }).pipe(Effect.andThen(pressed(page, "Join"))),
			story: `0 ${word}`,
			seen: [asked(0)]
		})
	),
	{
		name: "Daily away, and back",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* it.server.answer({ kind: "away" })
				yield* pressed(page, "Join")
				yield* it.server.answer({ kind: "open" })
				yield* pressed(page, "Join")
				yield* it.server.answer({ kind: "away" })
				yield* page.until("the line cut", ({ facts }) => facts["story"] !== "", 0)
			}),
		story: "0 unreached, 0 in peer, 0 closed 1006",
		seen: [asked(0), met(0, "joined"), met(0, "lost")]
	},
	{
		name: "Daily away while a lookup stands",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* it.server.answer({ kind: "slow", by: 3_000 })
				yield* pressed(page, "Join")
				yield* it.server.answer({ kind: "away" })
				yield* it.clock.advance(10_000)
			}),
		story: "0 unreached",
		seen: [asked(0)]
	},
	{
		name: "the person's own network gone",
		does: (page, person) =>
			pressed(page, "Join").pipe(Effect.andThen(person.network({ kind: "off" }))),
		story: "0 in peer, 0 closed 1006",
		seen: [asked(0), met(0, "joined"), met(0, "lost")]
	},
	{
		name: "a person put out, who may come back",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* pressed(page, "Join")
				yield* it.server.end("eject")
				yield* page.until("put out", ({ facts }) => facts["story"] !== "0 in peer", 0)
				yield* pressed(page, "Leave", "Join")
			}),
		story: "0 in peer, 0 eject-please, 0 closed 1005, 0 in peer",
		seen: [asked(0), met(0, "joined"), met(0, "left"), asked(0), met(0, "joined")]
	},
	{
		name: "a room deleted, which is none after, and another that is one",
		does: (page, _, it) =>
			Effect.gen(function* () {
				yield* pressed(page, "Join")
				yield* it.server.end("delete")
				yield* page.until("no room", ({ facts }) => facts["story"] !== "0 in peer", 0)
				yield* pressed(page, "Join", "Other")
			}),
		story: "0 in peer, 0 room-deleted, 0 Room does not exist, 0 in peer",
		seen: [asked(0), met(0, "joined"), asked(0), asked(0, "case/other"), met(0, "joined")]
	},
	{
		name: "what the page sends, said once for each change",
		does: (page) => pressed(page, "Join", "Camera", "Share", "Again", "Unshare", "Leave"),
		story: "0 in peer, 0 closed 1005",
		seen: [
			asked(0),
			met(0, "joined"),
			shows("on", "u", "none"),
			shows("on", "u", "on"),
			shows("on", "u", "none"),
			met(0, "left")
		]
	},
	{
		name: "messages of every length",
		does: (page) => pressed(page, "Join", "Long"),
		story: "0 in peer, 0 long 200, 0 long 70000",
		seen: [asked(0), met(0, "joined")]
	}
]

export const TURN_NAMES = Arr.map(TURNS, ({ name }) => name)

const BY_NAME: ReadonlyMap<string, Turn> = new Map(Arr.map(TURNS, (turn) => [turn.name, turn]))

/** What a call came to for the page and for its far side, beside what it is to come to. */
export const called = (stand: Stand<CallRoom>, name: string) =>
	Effect.gen(function* () {
		const turn = Option.getOrThrow(Option.fromUndefinedOr(BY_NAME.get(name)))
		const it = yield* stand.begin({ chance: 0, start: MORNING })
		const person = yield* it.browser.person(LAPTOP)
		const page = yield* person.tab(PATH)
		yield* turn.does(page, person, it)
		const { facts } = yield* page.look
		const all = yield* it.server.seen
		const seen: ReadonlyArray<CallSeen> = Arr.map(all, (one) => ({
			...one,
			at: one.at - MORNING
		}))
		const { egress } = yield* person.trouble
		return {
			is: { story: facts["story"], seen, egress },
			shall: { story: turn.story, seen: turn.seen, egress: [] }
		}
	})
