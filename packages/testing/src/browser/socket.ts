/** The two halves of a WebSocket a server in this process speaks (RFC 6455): its opening, and its messages. */

type Duplex = import("node:stream").Duplex

const crypto = process.getBuiltinModule("node:crypto")

const CLOSE = 8

/** What every opening's answer is made with (RFC 6455, 1.3). */
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

/** Take a page's opening of a WebSocket: from here on the socket carries messages. */
export const accept = (request: import("node:http").IncomingMessage, socket: Duplex): void => {
	const answer = crypto
		.createHash("sha1")
		.update(`${request.headers["sec-websocket-key"] ?? ""}${GUID}`)
		.digest("base64")
	socket.write(
		`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: upgrade\r\nsec-websocket-accept: ${answer}\r\n\r\n`
	)
}

/** The lengths a frame says in its second byte alone, and those it says in two or in eight more (RFC 6455, 5.2). */
const lengthBytes = (length: number): Buffer => {
	if (length < 126) {
		return Buffer.from([length])
	}
	const wide = length < 65_536
	const said = Buffer.alloc(wide ? 3 : 9)
	said[0] = wide ? 126 : 127
	if (wide) {
		said.writeUInt16BE(length, 1)
	} else {
		said.writeBigUInt64BE(BigInt(length), 1)
	}
	return said
}

/** A text as the one frame a server sends of it. */
export const framed = (text: string): Buffer => {
	const body = Buffer.from(text, "utf8")
	return Buffer.concat([Buffer.from([0x81]), lengthBytes(body.length), body])
}

/** A server's word that it heard the page close, after which it ends its side. */
export const closed = (): Buffer => Buffer.from([0x80 | CLOSE, 0])

/** What reads one direction of a WebSocket: each whole message as it ends, and the word that no more follows. */
export type Reader = Readonly<{ message: (body: Buffer) => void; close: () => void }>

/** Read the bytes of one direction as they pass, however they are cut. */
export const messagesIn = (to: Reader): ((bytes: Buffer) => void) => {
	let come = Buffer.alloc(0)
	const parts: Array<Buffer> = []
	/** The length of the frame that begins what has come, and where its body begins; none while its head is not whole. */
	const head = (): Readonly<{ from: number; length: number }> | undefined => {
		const short = (come[1] ?? 0) & 0x7f
		const more = short === 126 ? 2 : short === 127 ? 8 : 0
		const from = 2 + more + (((come[1] ?? 0) & 0x80) === 0 ? 0 : 4)
		if (come.length < from) {
			return undefined
		}
		const length =
			more === 0 ? short : more === 2 ? come.readUInt16BE(2) : Number(come.readBigUInt64BE(2))
		return { from, length }
	}
	const bodyOf = (from: number, length: number): Buffer => {
		const body = come.subarray(from, from + length)
		if (((come[1] ?? 0) & 0x80) === 0) {
			return Buffer.from(body)
		}
		const mask = come.subarray(from - 4, from)
		return Buffer.from(body.map((byte, at) => byte ^ (mask[at % 4] ?? 0)))
	}
	return (bytes) => {
		come = Buffer.concat([come, bytes])
		for (let next = head(); next !== undefined; next = head()) {
			if (come.length < next.from + next.length) {
				return
			}
			const [first] = come
			const kind = (first ?? 0) & 0x0f
			const body = bodyOf(next.from, next.length)
			come = come.subarray(next.from + next.length)
			if (kind === CLOSE) {
				to.close()
			}
			if (kind < CLOSE) {
				parts.push(body)
				if (((first ?? 0) & 0x80) !== 0) {
					to.message(Buffer.concat(parts.splice(0)))
				}
			}
		}
	}
}
