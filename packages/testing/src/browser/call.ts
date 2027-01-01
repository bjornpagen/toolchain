import { Array as Arr, Effect, Option, Schema, type Scope, String as Str } from "effect"
import { jsonOf, memberOf, textOf } from "#browser/cdp.ts"
import { listening } from "#browser/chrome.ts"
import { accept, closed, framed, messagesIn } from "#browser/socket.ts"
import type { Own, Party } from "#browser/types.ts"
import type { NeedFailed } from "#runner/services.ts"

/**
 * The far side of a Daily call, for one case: what Daily's own client in the page reaches, and nothing of what it is.
 * The page runs daily-js as it ships and the call machine Daily serves for that version, both real; this answers the
 * room's lookup and speaks the signalling socket. A person is alone in the room, as Daily's own `peer` topology has it,
 * so the client opens no connection for media: no picture or sound leaves the page, and none is recorded.
 *
 * A second person in a room is not told of the first.
 */

type Duplex = import("node:stream").Duplex
type ServerResponse = import("node:http").ServerResponse

const http = process.getBuiltinModule("node:http")

/** Daily's own code for the page's client, which it fetches as it first joins: the file Daily serves for that version. */
export type CallMachine = Readonly<{ version: string; script: Uint8Array }>

/**
 * How Daily answers from now on. `slow`: a lookup stands for `by` milliseconds of the case's clock. `refuse`: in
 * Daily's own words, the room has ended, has not begun, or is none. `away`: nothing of Daily answers and every line to
 * it is cut, while the app's own server is reached as before.
 */
export type CallAnswer =
	| Readonly<{ kind: "open" }>
	| Readonly<{ kind: "slow"; by: number }>
	| Readonly<{ kind: "refuse"; why: "exp-room" | "nbf-room" | "no-room" }>
	| Readonly<{ kind: "away" }>

/**
 * What Daily saw, and when. `shows` is what the client last said it sends, in Daily's words: `on`, `none`, or why a
 * track is muted. `left` said so; `lost` is gone without a word.
 */
export type CallSeen = Readonly<{ at: number }> &
	(
		| Readonly<{ kind: "asked"; room: string; token: string }>
		| Readonly<{ kind: "joined" | "left" | "lost"; who: string }>
		| Readonly<{ kind: "shows"; who: string; camera: string; microphone: string; screen: string }>
	)

/** The far side of a case's calls. `routes`, `party` and `waiting` are what `Served` takes of it. */
export type CallRoom = Readonly<{
	routes: ReadonlyMap<string, number>
	party: Party
	waiting: Effect.Effect<number>
	/** All Daily saw, in order. */
	seen: Effect.Effect<ReadonlyArray<CallSeen>>
	answer: (how: CallAnswer) => Effect.Effect<void>
	/** End it for everyone in it: put them out, or delete every room a page asked for so far, which is none after. */
	end: (how: "eject" | "delete") => Effect.Effect<void>
}>

/** Where Daily's client finds it, with the two places it asks for its code when the first does not answer. */
const HOSTS = [
	"https://c.daily.co",
	"https://c.dailywebrtc.com",
	"https://c.dailywebrtc.net",
	"https://gs.daily.co",
	"https://room.wss.daily.co"
] as const

const LOOKUP = "/rooms/check/"

/** What a student's token allows. */
const PERMISSIONS = {
	hasPresence: true,
	canSend: true,
	canReceive: { base: true },
	canAdmin: false
} as const

const ENDS = { eject: "eject-please", delete: "room-deleted" } as const

const Said = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({
			msgStr: Schema.String,
			from: Schema.optionalKey(Schema.String),
			msgData: Schema.optionalKey(Schema.Unknown)
		})
	)
)

/** What a presence says of a track: Daily's own word where it is muted, else whether it sends one at all. */
const trackOf = (presence: unknown, state: string, sent: string): string => {
	const muted = textOf(presence, state)
	return muted !== "" ? muted : memberOf(presence, sent) === undefined ? "none" : "on"
}

type Lookup = Readonly<{ due: number; answer: () => void; cut: () => void }>
type Line = { readonly socket: Duplex; who: string; shows: string; open: boolean }

/** The far side of a case's calls, listening until the scope closes. */
export const callRoom = (
	own: Own,
	machine: CallMachine
): Effect.Effect<CallRoom, NeedFailed, Scope.Scope> =>
	Effect.gen(function* () {
		let now = own.start
		let how: CallAnswer = { kind: "open" }
		const rooms = new Set<string>()
		const deleted = new Set<string>()
		/** What was heard, sent and cut: what `Party.settle` counts. */
		let worked = 0
		const seen: Array<CallSeen> = []
		const lookups = new Set<Lookup>()
		const lines = new Set<Line>()
		const say = (line: Line, word: unknown): void => {
			worked += 1
			line.socket.write(framed(jsonOf(word)))
		}
		const over = (line: Line, kind: "left" | "lost"): void => {
			lines.delete(line)
			if (!line.open) {
				return
			}
			line.open = false
			worked += 1
			seen.push({ at: now, kind, who: line.who })
		}
		const shown = (line: Line, presence: unknown): void => {
			const shows = {
				camera: trackOf(presence, "videoState", "camInfo"),
				microphone: trackOf(presence, "audioState", "camInfo"),
				screen: trackOf(presence, "screenVideoState", "screenInfo")
			}
			const said = jsonOf(shows)
			if (said !== line.shows) {
				line.shows = said
				seen.push({ at: now, kind: "shows", who: line.who, ...shows })
			}
		}
		const heard = (line: Line, body: Buffer): void => {
			worked += 1
			const said = Said(body.toString("utf8"))
			if (Option.isNone(said)) {
				return
			}
			const { msgStr: word, from, msgData: told } = said.value
			if (word === "join-for-sig") {
				line.who = from ?? ""
				line.open = true
				seen.push({ at: now, kind: "joined", who: line.who })
			}
			if (word === "join-for-sig" || word === "sig-ack") {
				say(line, {
					msgStr: "sig-ack",
					topology: "peer",
					lTs: memberOf(told, "lTs"),
					mtgSession: memberOf(told, "mtgSession"),
					permissions: PERMISSIONS,
					presences: []
				})
			}
			if (word === "sig-presence") {
				if (told === "sig-disconnect") {
					over(line, "left")
				} else {
					shown(line, told)
				}
			}
		}
		const answered = (response: ServerResponse, room: string): void => {
			const why = deleted.has(room) ? "no-room" : how.kind === "refuse" ? how.why : undefined
			response.writeHead(why === "no-room" ? 404 : 200, {
				"content-type": "application/json",
				"access-control-allow-origin": "*"
			})
			response.end(
				jsonOf(
					why === undefined
						? {
								roomId: own.seed.uuid(`the call's room ${room}`),
								roomName: Option.getOrElse(Arr.last(Str.split(room, "/")), () => ""),
								needToRequest: false,
								canRecord: false,
								domainProps: {},
								roomProps: {},
								joinProps: {},
								permissions: PERMISSIONS,
								worker: { workerId: "w", wssUri: "wss://room.wss.daily.co/" },
								stun: ""
							}
						: { error: why === "no-room" ? "Room does not exist" : why }
				)
			)
		}
		const asked = (response: ServerResponse, room: string, form: string): void => {
			worked += 1
			rooms.add(room)
			seen.push({
				at: now,
				kind: "asked",
				room,
				token: new URLSearchParams(form).get("joinToken") ?? ""
			})
			if (how.kind !== "slow") {
				answered(response, room)
				return
			}
			const lookup: Lookup = {
				due: now + how.by,
				answer: () => answered(response, room),
				cut: () => response.destroy()
			}
			lookups.add(lookup)
			response.on("close", () => lookups.delete(lookup))
		}
		const script = `/call-machine/versioned/${machine.version}/static/call-machine-object-bundle.js`
		const server = http.createServer((request, response) => {
			const path = request.url ?? "/"
			if (how.kind === "away") {
				request.socket.destroy()
				return
			}
			if (path === script) {
				response.writeHead(200, {
					"content-type": "text/javascript",
					"access-control-allow-origin": "*"
				})
				response.end(machine.script)
				return
			}
			if (Str.startsWith(LOOKUP)(path)) {
				const parts: Array<Buffer> = []
				request.on("data", (part: Buffer) => parts.push(part))
				request.on("end", () =>
					asked(response, Str.slice(LOOKUP.length)(path), Buffer.concat(parts).toString("utf8"))
				)
				return
			}
			response.writeHead(404, { "access-control-allow-origin": "*" })
			response.end()
		})
		server.on("upgrade", (request, socket) => {
			socket.on("error", () => socket.destroy())
			if (how.kind === "away") {
				socket.destroy()
				return
			}
			const line: Line = { socket, who: "", shows: "", open: false }
			lines.add(line)
			accept(request, socket)
			socket.on(
				"data",
				messagesIn({
					message: (body) => heard(line, body),
					close: () => {
						socket.end(closed())
					}
				})
			)
			socket.on("end", () => {
				over(line, "lost")
				socket.destroy()
			})
			socket.on("close", () => over(line, "lost"))
		})
		const port = yield* Effect.acquireRelease(listening(server), () =>
			Effect.sync(() => {
				for (const { socket } of lines) {
					socket.destroy()
				}
				server.close()
				server.closeAllConnections()
			})
		)
		const cut = (): void => {
			worked += 1
			for (const lookup of lookups) {
				lookup.cut()
			}
			for (const line of lines) {
				line.socket.destroy()
				over(line, "lost")
			}
		}
		return {
			routes: new Map(Arr.map(HOSTS, (host) => [host, port])),
			party: {
				name: "the call",
				set: (to) =>
					Effect.sync(() => {
						now = to
						for (const lookup of lookups) {
							if (lookup.due <= now) {
								lookups.delete(lookup)
								lookup.answer()
							}
						}
					}),
				next: Effect.sync(() =>
					Arr.reduce([...lookups], Option.none<number>(), (first, { due }) =>
						Option.some(
							Math.min(
								due,
								Option.getOrElse(first, () => due)
							)
						)
					)
				),
				settle: Effect.callback((resume) => {
					setImmediate(() => setImmediate(() => resume(Effect.sync(() => worked))))
				})
			},
			waiting: Effect.sync(() => lookups.size),
			seen: Effect.sync(() => [...seen]),
			answer: (next) =>
				Effect.sync(() => {
					how = next
					if (next.kind === "away") {
						cut()
					}
				}),
			end: (ending) =>
				Effect.sync(() => {
					if (ending === "delete") {
						for (const room of rooms) {
							deleted.add(room)
						}
					}
					for (const line of lines) {
						say(line, { msgStr: ENDS[ending] })
					}
				})
		}
	})
