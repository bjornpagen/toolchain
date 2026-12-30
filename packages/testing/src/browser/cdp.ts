import { Effect, Option, Schema, type Scope } from "effect"

/**
 * One worker's connection to its own Chrome (browser/chrome.ts), spoken in the DevTools protocol directly: commands by
 * session, each answered by its own reply, and events told to whoever listens, in the order Chrome sent them. A command
 * whose fiber is interrupted is forgotten and its late reply dropped; one whose session or connection ends fails, so
 * nothing ever waits on a page that is gone. One nobody waits for that Chrome refuses is an event, `Command.refused`.
 */

/** What Chrome says of a command whose target ended before it: no refusal. */
const GONE: ReadonlySet<string> = new Set([
	"No session with given id",
	"Session with given id not found.",
	"Target crashed"
])

/** Chrome refused a command, or the session or connection it was sent on ended before it answered. */
export class CdpFailed extends Schema.TaggedError<CdpFailed, { readonly brand: unique symbol }>()(
	"CdpFailed",
	{ method: Schema.String, ended: Schema.Boolean, message: Schema.String }
) {}

/** A session's name, none for the browser's own. */
export type Session = string | undefined

/** What Chrome tells unasked. */
export type CdpEvent = Readonly<{
	method: string
	session: Session
	params: Readonly<Record<string, unknown>>
}>

/** A connection to a Chrome. */
export type Cdp = Readonly<{
	/** Send a command and read its reply. */
	send: <A>(
		session: Session,
		method: string,
		params: Readonly<Record<string, unknown>>,
		reply: Schema.Codec<A, unknown>
	) => Effect.Effect<A, CdpFailed>
	/** Send a command now and pass over its reply: what must reach a paused target before its own next command. */
	tell: (session: Session, method: string, params: Readonly<Record<string, unknown>>) => void
	/** Hear every event until the act given back is called. */
	hear: (listener: (event: CdpEvent) => void) => () => void
	/** Whether the connection has ended, and why. */
	ended: () => string | undefined
}>

/** A reply passed over. */
export const nothing = Schema.Unknown

const Message = Schema.fromJsonString(
	Schema.Struct({
		id: Schema.optionalKey(Schema.Finite),
		method: Schema.optionalKey(Schema.String),
		sessionId: Schema.optionalKey(Schema.String),
		params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
		result: Schema.optionalKey(Schema.Unknown),
		error: Schema.optionalKey(Schema.Struct({ message: Schema.String }))
	})
)

const encoded = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** A value as JSON's text: what is sent to Chrome, and an argument written into page code. */
export const jsonOf = (value: unknown): string => Option.getOrThrow(encoded(value))

type Reply =
	| Readonly<{ kind: "result"; value: unknown }>
	| Readonly<{ kind: "failed"; failure: CdpFailed }>

type Waiting = Readonly<{ method: string; session: Session; reply: (reply: Reply) => void }>

/** A member of an event's parameters, as a text; empty where it holds none. */
export const textOf = (params: unknown, name: string): string => {
	const value = memberOf(params, name)
	return typeof value === "string" ? value : ""
}

/** A member of an event's parameters; nothing of what holds no members. */
export const memberOf = (holder: unknown, name: string): unknown =>
	typeof holder === "object" && holder !== null ? Reflect.get(holder, name) : undefined

/** A connection to the Chrome that listens at `address`, ended with the scope. */
export const connected = (address: string): Effect.Effect<Cdp, CdpFailed, Scope.Scope> =>
	Effect.gen(function* () {
		const waiting = new Map<number, Waiting>()
		const listeners = new Set<(event: CdpEvent) => void>()
		const told = new Map<number, Readonly<{ method: string; session: Session }>>()
		let last = 0
		let ended: string | undefined
		const failed = (method: string, message: string) =>
			CdpFailed.make({ method, ended: true, message })
		const drop = (why: string, of: (one: Waiting) => boolean): void => {
			for (const [id, one] of waiting) {
				if (of(one)) {
					waiting.delete(id)
					one.reply({ kind: "failed", failure: failed(one.method, why) })
				}
			}
		}
		const socket = yield* Effect.acquireRelease(
			Effect.callback<WebSocket, CdpFailed>((resume) => {
				const opening = new WebSocket(address)
				opening.addEventListener("open", () => resume(Effect.succeed(opening)), { once: true })
				opening.addEventListener(
					"error",
					() => resume(Effect.fail(failed("connect", `no Chrome answers at ${address}`))),
					{ once: true }
				)
			}),
			(open) => Effect.sync(() => open.close())
		)
		const read = Schema.decodeUnknownOption(Message)
		socket.addEventListener("message", ({ data }) => {
			const message = Option.getOrThrow(read(data))
			if (message.id === undefined) {
				const event: CdpEvent = {
					method: message.method ?? "",
					session: message.sessionId,
					params: message.params ?? {}
				}
				if (event.method === "Target.detachedFromTarget") {
					const gone = textOf(event.params, "sessionId")
					drop("the target is gone", (one) => one.session === gone)
				}
				if (event.method === "Inspector.targetCrashed") {
					drop("the target's process died", (one) => one.session === event.session)
				}
				for (const listener of listeners) {
					listener(event)
				}
				return
			}
			const one = waiting.get(message.id)
			waiting.delete(message.id)
			const passed = told.get(message.id)
			told.delete(message.id)
			const refusal = message.error?.message ?? ""
			if (passed !== undefined && refusal !== "" && !GONE.has(refusal)) {
				for (const listener of listeners) {
					listener({
						method: "Command.refused",
						session: passed.session,
						params: { why: `${passed.method}: ${refusal}`, method: passed.method }
					})
				}
			}
			one?.reply(
				message.error === undefined
					? { kind: "result", value: message.result }
					: {
							kind: "failed",
							failure: CdpFailed.make({
								method: one.method,
								ended: GONE.has(message.error.message),
								message: message.error.message
							})
						}
			)
		})
		socket.addEventListener("close", () => {
			ended = "the connection to Chrome closed"
			drop(ended, () => true)
			for (const listener of listeners) {
				listener({ method: "Connection.ended", session: undefined, params: {} })
			}
		})
		const posted = (
			session: Session,
			method: string,
			params: Readonly<Record<string, unknown>>
		): number => {
			last += 1
			socket.send(
				jsonOf({
					id: last,
					method,
					params,
					...(session === undefined ? {} : { sessionId: session })
				})
			)
			return last
		}
		const cdp: Cdp = {
			send: (session, method, params, reply) =>
				Effect.callback<unknown, CdpFailed>((resume) => {
					if (ended !== undefined) {
						resume(Effect.fail(failed(method, ended)))
						return
					}
					const id = posted(session, method, params)
					waiting.set(id, {
						method,
						session,
						reply: (given) =>
							resume(
								given.kind === "result" ? Effect.succeed(given.value) : Effect.fail(given.failure)
							)
					})
					return Effect.sync(() => {
						waiting.delete(id)
					})
				}).pipe(
					Effect.flatMap((value) =>
						Effect.mapError(Schema.decodeUnknownEffect(reply)(value), (error) =>
							CdpFailed.make({
								method,
								ended: false,
								message: `its reply does not read: ${error.message}`
							})
						)
					)
				),
			tell: (session, method, params) => {
				if (ended === undefined) {
					told.set(posted(session, method, params), { method, session })
				}
			},
			hear: (listener) => {
				listeners.add(listener)
				return () => {
					listeners.delete(listener)
				}
			},
			ended: () => ended
		}
		return cdp
	})
