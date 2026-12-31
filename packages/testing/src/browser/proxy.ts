import { regex } from "arkregex"
import { Array as Arr, DateTime, Effect, Record as Rec, type Scope, String as Str } from "effect"
import { listening } from "#browser/chrome.ts"
import type { Signal } from "#browser/signal.ts"
import { messagesIn } from "#browser/socket.ts"
import { type Network, ORIGIN, type Stream } from "#browser/types.ts"
import { NeedFailed } from "#runner/services.ts"

/**
 * One person's network: every byte their pages, workers and service workers send goes through this proxy (Chrome's
 * per-context proxy, loopback included), and nothing gets past it but to the case's own server and its pretend outside
 * services. A document, a fetch or a form is held here twice, once before the server sees it and once with its answer,
 * until the case's clock lets one go, so the case's seed decides their order and never the machine; a script, a style
 * or an image passes at once, since a page holds its own load for it.
 *
 * The tab's icon no page named, Chrome asks for by itself some time after a load: it is answered here with none.
 * Each connection carries one exchange: Chrome sends a request again by itself when a connection it reuses breaks, and
 * a lost answer must stay lost.
 */

type IncomingHttpHeaders = import("node:http").IncomingHttpHeaders
type IncomingMessage = import("node:http").IncomingMessage
type ServerResponse = import("node:http").ServerResponse
type Duplex = import("node:stream").Duplex

const http = process.getBuiltinModule("node:http")
const tls = process.getBuiltinModule("node:tls")

/** Something here that waits to be let go: when its latency ends, and what orders it, the same on every run. */
type Held = Readonly<{ order: string; due: number; release: () => void }>

/** An exchange open here, as the page's side can be compared with it (browser/person.ts). */
type Line = Readonly<{
	url: string
	way: "whole" | "stream" | "socket"
	/** Messages received from the page, on a socket. */
	up: number
	/** Bytes of a stream or messages of a socket given to the page. */
	down: number
}>

export type Proxy = Readonly<{
	port: number
	network: (state: Network) => void
	held: () => ReadonlyArray<Held>
	/** Exchanges the server has and has not answered. */
	handed: () => number
	/** The addresses of the scripts, styles and images on their way, and of what is on its way to or from here. */
	passing: () => ReadonlyArray<string>
	lines: () => ReadonlyArray<Line>
	/** How many exchanges of an address have ever come here. */
	arrived: (url: string) => number
	/** Whether the address's host has as many exchanges open as Chrome opens to one host. */
	crowded: (url: string) => boolean
	refused: () => ReadonlyArray<string>
	failed: () => ReadonlyArray<Readonly<{ method: string; path: string; status: number }>>
}>

/** What a person's network is made of. */
type Wiring = Readonly<{
	id: string
	/** The case's own origin, and the outside ones, each to the loopback port that answers it. */
	origins: ReadonlyMap<string, number>
	key: string
	certificate: string
	signal: Signal
	now: () => number
	/** What says how long an answer takes: one stream for each request that asks the same, so no request shifts another's. */
	latency: (order: string) => Stream
	/** What a document that ended said last. */
	last: (word: string) => void
	/** A cookie was given that ends at an instant. */
	aged: () => void
}>

type Exchange = {
	readonly url: string
	readonly method: string
	readonly port: number
	readonly document: boolean
	stage: "arriving" | "asked" | "handed" | "answered" | "going" | "stream" | "socket"
	order: string
	due: number
	release: () => void
	up: number
	down: number
	/** Ends both sides at once: the network went. */
	cut: () => void
}

/** What stands in a page's way as it loads, by what Chrome says a request is for. */
const HELD: ReadonlySet<string> = new Set(["empty", "document", "iframe", "frame"])

/** What Chrome reads piece by piece, as far as its element wants it. */
const PIECEWISE: ReadonlySet<string> = new Set(["audio", "video"])

/** Where a document that ends sends its last word (realm.js), answered here. */
const LAST = "/@bjornpagen/testing/last"

/** What a service worker tells a leaving page with (browser/realm.js), and no server hears of. */
const HEARD = "__caseHeard="
/** The headers of a question, as the page's own cookies have it. */
const askedHeaders = ({ cookie, ...headers }: IncomingHttpHeaders): IncomingHttpHeaders => {
	const own = Arr.filter(Str.split(cookie ?? "", "; "), (one) => !Str.startsWith(HEARD)(one))
	return cookie === undefined || Arr.join(own, "") === ""
		? headers
		: { ...headers, cookie: Arr.join(own, "; ") }
}

const CONNECTIONS_A_HOST = 6

const hostOf = (url: string): string => new URL(url).host

const collected = (from: IncomingMessage, whole: (body: Buffer) => void): void => {
	const parts: Array<Buffer> = []
	from.on("data", (part: Buffer) => parts.push(part))
	from.on("end", () => whole(Buffer.concat(parts)))
}

/** A cookie that ends by the clock, as its header says it (RFC 6265, 5.2). */
const AGED = regex(";\\s*(max-age|expires)\\s*=", "i")

/** The headers of an answer, dated by the case's clock where its server dated it: Chrome counts a cookie's end from there. */
const datedHeaders = (headers: IncomingHttpHeaders, now: number): IncomingHttpHeaders => ({
	...headers,
	connection: "close",
	...(headers.date === undefined
		? {}
		: { date: DateTime.toDateUtc(DateTime.makeUnsafe(now)).toUTCString() })
})

/** The headers of a whole answer: its body's own length, on a connection that carries nothing after it. */
const wholeHeaders = (headers: IncomingHttpHeaders, length: number): IncomingHttpHeaders => ({
	...Rec.filter(headers, (_, name) => name !== "transfer-encoding" && name !== "keep-alive"),
	...(length === 0 ? {} : { "content-length": String(length) })
})

/** A person's proxy, listening until the scope closes. */
export const proxied = (wiring: Wiring): Effect.Effect<Proxy, NeedFailed, Scope.Scope> =>
	Effect.gen(function* () {
		const { signal } = wiring
		const open = new Set<Exchange>()
		const connections = new Set<Duplex>()
		const refused: Array<string> = []
		const failed: Array<Readonly<{ method: string; path: string; status: number }>> = []
		/** Requests the server has and has not answered, whoever still waits for them. */
		const serving = new Set<import("node:http").ClientRequest>()
		/** What passes at once, which takes one of its host's connections like any other. */
		const passes = new Set<Exchange>()
		/** Those of them somebody waits for the whole of: how much of a sound or a film Chrome reads is its own affair, and the page's element says when it has enough. */
		const passing = new Set<Exchange>()
		let documents = 0
		let state: Network = { kind: "back" }
		const arrived = new Map<string, number>()
		const pathOf = (url: string): string =>
			Str.startsWith(ORIGIN)(url) ? Str.slice(ORIGIN.length)(url) : url
		const refuse = (address: string, socket: Duplex): void => {
			refused.push(address)
			socket.destroy()
			signal.bump()
		}
		const ended = (exchange: Exchange) => (): void => {
			if (open.delete(exchange)) {
				signal.bump()
			}
		}
		const addressOf = (request: IncomingMessage, scheme: string): string => {
			const url = request.url ?? "/"
			const secure = "encrypted" in request.socket ? `${scheme}s` : scheme
			return Str.startsWith("/")(url) ? `${secure}://${request.headers.host ?? ""}${url}` : url
		}
		const portOf = (url: string): number | undefined =>
			wiring.origins.get(
				new URL(Str.startsWith("ws")(url) ? `http${Str.slice(2)(url)}` : url).origin
			)
		const upstream = (
			request: IncomingMessage,
			exchange: Exchange,
			headers: IncomingHttpHeaders
		) => {
			const { pathname, search } = new URL(exchange.url)
			return http.request({
				host: "127.0.0.1",
				port: exchange.port,
				agent: false,
				method: exchange.method,
				path: `${pathname}${search}`,
				headers: {
					...Rec.filter(askedHeaders(headers), (_, name) => name !== "proxy-connection"),
					host: request.headers.host ?? "",
					"x-case": wiring.id
				}
			})
		}
		const moved = (exchange: Exchange, stage: Exchange["stage"]): void => {
			exchange.stage = stage
			signal.bump()
		}
		const served = (asking: import("node:http").ClientRequest): void => {
			if (serving.delete(asking)) {
				signal.bump()
			}
		}
		/** What every answer says of itself as it comes. */
		const come = (exchange: Exchange, from: IncomingMessage): number => {
			const status = from.statusCode ?? 0
			if (status >= 400) {
				failed.push({ method: exchange.method, path: pathOf(exchange.url), status })
			}
			if (Arr.some(from.headers["set-cookie"] ?? [], (cookie) => AGED.test(cookie))) {
				wiring.aged()
			}
			return status
		}
		/** The instant a document comes at and which of its person's it is, told to the page code that begins with it (realm.js begin). */
		const timed = (own: string | ReadonlyArray<string> | undefined): string =>
			Arr.join(
				[
					...Arr.fromIterable(own === undefined ? [] : [String(own)]),
					`case;desc="${String(wiring.now())} ${String(documents)}"`
				],
				", "
			)
		/** When a request, or its answer, comes to its end, by the order it stands in. */
		const dueOf = ({ order }: Exchange, { from, to }: Readonly<{ from: number; to: number }>) =>
			wiring.now() + from + wiring.latency(order).below(to - from + 1)
		const answered = (
			exchange: Exchange,
			response: ServerResponse,
			from: IncomingMessage,
			body: Buffer
		): void => {
			const status = come(exchange, from)
			exchange.order = `${exchange.order} answered`
			exchange.due = state.kind === "slow" ? dueOf(exchange, state) : 0
			exchange.release = () => {
				moved(exchange, "going")
				if (state.kind === "deaf") {
					response.socket?.destroy()
					return
				}
				documents += exchange.document ? 1 : 0
				response.writeHead(status, {
					...wholeHeaders(datedHeaders(from.headers, wiring.now()), body.length),
					...(exchange.document ? { "server-timing": timed(from.headers["server-timing"]) } : {})
				})
				response.end(body)
			}
			moved(exchange, "answered")
		}
		const streamed = (
			exchange: Exchange,
			response: ServerResponse,
			from: IncomingMessage
		): void => {
			moved(exchange, "stream")
			response.on("close", () => from.destroy())
			response.writeHead(come(exchange, from), datedHeaders(from.headers, wiring.now()))
			response.flushHeaders()
			from.on("data", (part: Buffer) => {
				exchange.down += part.length
				response.write(part)
				signal.bump()
			})
			from.on("end", () => response.end())
			from.on("error", () => response.destroy())
		}
		const handed = (
			exchange: Exchange,
			request: IncomingMessage,
			response: ServerResponse,
			body: Buffer
		): void => {
			moved(exchange, "handed")
			const { "accept-encoding": _, ...headers } = request.headers
			const asking = upstream(request, exchange, headers)
			serving.add(asking)
			asking.on("close", () => served(asking))
			const lost = (): void => {
				served(asking)
				response.socket?.destroy()
				ended(exchange)()
			}
			asking.on("error", lost)
			asking.on("response", (from) => {
				from.on("error", lost)
				if (Str.startsWith("text/event-stream")(from.headers["content-type"] ?? "")) {
					streamed(exchange, response, from)
					served(asking)
				} else {
					collected(from, (whole) => {
						answered(exchange, response, from, whole)
						served(asking)
					})
				}
			})
			asking.end(body)
		}
		const exchangeOf = (
			url: string,
			method: string,
			port: number,
			document: boolean,
			cut: () => void
		): Exchange => ({
			url,
			method,
			port,
			document,
			stage: "arriving",
			order: `${method} ${pathOf(url)}`,
			due: 0,
			release: () => undefined,
			up: 0,
			down: 0,
			cut
		})
		const passed = (
			request: IncomingMessage,
			response: ServerResponse,
			exchange: Exchange
		): void => {
			if (!PIECEWISE.has(request.headers["sec-fetch-dest"] ?? "")) {
				passing.add(exchange)
			}
			passes.add(exchange)
			const asking = upstream(request, exchange, request.headers)
			response.on("close", () => {
				passing.delete(exchange)
				passes.delete(exchange)
				asking.destroy()
				signal.bump()
			})
			asking.on("error", () => response.destroy())
			asking.on("response", (from) => {
				from.on("error", () => response.destroy())
				response.writeHead(come(exchange, from), datedHeaders(from.headers, wiring.now()))
				from.pipe(response)
			})
			asking.end()
			signal.bump()
		}
		const server = http.createServer({ keepAlive: false }, (request, response) => {
			response.sendDate = false
			const url = addressOf(request, "http")
			const port = portOf(url)
			const use = request.headers["sec-fetch-dest"] ?? "empty"
			if (port === undefined) {
				refuse(url, request.socket)
				return
			}
			const { pathname, search } = new URL(url)
			if (pathname === "/favicon.ico" || pathname === LAST) {
				response.writeHead(204, { connection: "close" })
				response.end()
				if (pathname === LAST) {
					wiring.last(decodeURIComponent(Str.slice(1)(search)))
				}
				return
			}
			const kept = request.method === "GET" && !HELD.has(use)
			if (!kept && request.method !== "OPTIONS") {
				arrived.set(url, (arrived.get(url) ?? 0) + 1)
			}
			if (state.kind === "off") {
				request.socket.destroy()
				signal.bump()
				return
			}
			const exchange = exchangeOf(
				url,
				request.method ?? "GET",
				port,
				HELD.has(use) && use !== "empty",
				() => {
					request.socket.destroy()
				}
			)
			if (kept) {
				passed(request, response, exchange)
				return
			}
			open.add(exchange)
			response.on("close", ended(exchange))
			signal.bump()
			collected(request, (body) => {
				/** What Chrome draws by chance between the parts of a form orders nothing. */
				const [, boundary] = Str.split(request.headers["content-type"] ?? "", "boundary=")
				const text = body.toString("latin1")
				exchange.order = `${exchange.order} ${boundary === undefined ? text : Str.replaceAll(boundary, "")(text)}`
				exchange.due =
					state.kind === "slow" && state.up !== undefined ? dueOf(exchange, state.up) : 0
				exchange.release = () => handed(exchange, request, response, body)
				moved(exchange, "asked")
			})
		})
		server.on("connect", (request, socket) => {
			const address = new URL(`https://${request.url ?? ""}`).origin
			const secure = wiring.origins.has(address)
			if (!secure && new URL(`http://${request.url ?? ""}`).origin !== ORIGIN) {
				refuse(address, socket)
				return
			}
			socket.on("error", () => socket.destroy())
			socket.write("HTTP/1.1 200 OK\r\n\r\n")
			server.emit(
				"connection",
				secure
					? new tls.TLSSocket(socket, {
							isServer: true,
							key: wiring.key,
							cert: wiring.certificate
						}).on("error", () => socket.destroy())
					: socket
			)
		})
		server.on("upgrade", (request, socket, early) => {
			const url = addressOf(request, "ws")
			const port = portOf(url)
			if (port === undefined) {
				refuse(url, socket)
				return
			}
			if (state.kind === "off") {
				socket.destroy()
				return
			}
			const exchange = exchangeOf(url, "GET", port, false, () => socket.destroy())
			open.add(exchange)
			socket.on("close", ended(exchange))
			socket.on("end", () => socket.destroy())
			socket.on("error", () => socket.destroy())
			exchange.release = () => {
				moved(exchange, "handed")
				const asking = upstream(request, exchange, request.headers)
				serving.add(asking)
				asking.on("close", () => served(asking))
				asking.on("error", () => socket.destroy())
				asking.on("response", (from) => {
					from.resume()
					socket.end(
						`HTTP/1.1 ${String(come(exchange, from))} Refused\r\nconnection: close\r\n\r\n`
					)
				})
				asking.on("upgrade", (from, far, first) => {
					served(asking)
					far.on("error", () => socket.destroy())
					if (socket.destroyed) {
						far.destroy()
						return
					}
					const lines = Arr.map(
						Arr.chunksOf(from.rawHeaders, 2),
						([name, value]) => `${name}: ${value ?? ""}\r\n`
					)
					socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Arr.join(lines, "")}\r\n`)
					moved(exchange, "socket")
					const counting = (way: "up" | "down") =>
						messagesIn({
							message: () => {
								exchange[way] += 1
								signal.bump()
							},
							close: () => undefined
						})
					const [down, up] = [counting("down"), counting("up")]
					const [toPage, toServer] = [
						(bytes: Buffer): void => {
							down(bytes)
							socket.write(bytes)
						},
						(bytes: Buffer): void => {
							up(bytes)
							far.write(bytes)
						}
					]
					toPage(first)
					toServer(early)
					far.on("data", toPage)
					socket.on("data", toServer)
					far.on("end", () => far.end())
					far.on("close", () => socket.end())
					socket.on("close", () => far.destroy())
				})
				asking.end()
			}
			moved(exchange, "asked")
		})
		server.on("connection", (socket: Duplex) => {
			connections.add(socket)
			socket.on("close", () => connections.delete(socket))
		})
		const port = yield* Effect.acquireRelease(listening(server), () =>
			Effect.sync(() => {
				for (const socket of connections) {
					socket.destroy()
				}
				for (const asking of serving) {
					asking.destroy()
				}
				server.close()
			})
		)
		const at = (stage: Exchange["stage"]) => Arr.filter([...open], (one) => one.stage === stage)
		return {
			port,
			network: (next) => {
				state = next
				if (next.kind === "off") {
					for (const exchange of open) {
						exchange.cut()
					}
				}
				signal.bump()
			},
			held: () => Arr.appendAll(at("asked"), at("answered")),
			handed: () => serving.size,
			passing: () =>
				Arr.map([...passing, ...at("arriving"), ...at("going")], (exchange) => exchange.url),
			lines: () =>
				Arr.map([...open], ({ url, stage, up, down }) => ({
					url,
					way: stage === "stream" || stage === "socket" ? stage : "whole",
					up,
					down
				})),
			arrived: (url) => arrived.get(url) ?? 0,
			crowded: (url) =>
				Arr.filter([...open, ...passes], (one) => hostOf(one.url) === hostOf(url)).length >=
				CONNECTIONS_A_HOST,
			refused: () => refused,
			failed: () => failed
		}
	})
