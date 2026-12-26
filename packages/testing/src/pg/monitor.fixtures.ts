import { Array as Arr, Effect, Redacted, type Scope } from "effect"
import type { CheckoutDir } from "#mutate/checkout.ts"
import { bootstrapSuperuser } from "#pg/server.ts"
import { memberRegistered, pgSuperuserSession } from "#pg/session.ts"
import type { PgMember } from "#pg/settle.ts"
import { single } from "#resources/cluster.ts"
import { endsWithItsWork } from "#runner/backends.fixtures.ts"

/**
 * A member that takes every connection and never answers, for the carrier asks' monitor (pg/session.ts monitorOf): a
 * socket at a member's path in a directory of the scope's own, whose server accepts and writes nothing. Beside it, a
 * program of its own, run as a child, that registers a member, asks its carriers and lets it go (askedAsProgram).
 *
 * @module
 */

/** Node's sockets and files, as the process holds them. */
const net = process.getBuiltinModule("node:net")
const fs = process.getBuiltinModule("node:fs")
const os = process.getBuiltinModule("node:os")
const path = process.getBuiltinModule("node:path")

/** The port a silent member's socket is named for, as PostgreSQL names its socket `.s.PGSQL.<port>`. */
const SILENT_PORT = 5999

/** A member at a socket of the scope's own whose server takes each connection and never answers, closed with the scope. */
export const silentMember: Effect.Effect<PgMember, never, Scope.Scope> = Effect.acquireRelease(
	Effect.callback<Readonly<{ member: PgMember; close: () => void }>>((resume) => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "toolchain-silent-member-"))
		const held: Array<ReturnType<typeof net.createConnection>> = []
		const server = net.createServer((socket) => {
			held.push(socket)
		})
		server.listen(path.join(directory, `.s.PGSQL.${String(SILENT_PORT)}`), () =>
			resume(
				Effect.succeed({
					member: {
						name: "silent-0",
						socket: directory,
						port: SILENT_PORT,
						owner: "silent",
						password: Redacted.make(""),
						passwordFile: "",
						tls: { kind: "socket" }
					},
					close: () => {
						for (const socket of held) {
							socket.destroy()
						}
						server.close()
						fs.rmSync(directory, { recursive: true, force: true })
					}
				})
			)
		)
	}),
	(opened) => Effect.sync(() => opened.close())
).pipe(Effect.map((opened) => opened.member))

/**
 * The bound of a monitor whose asks are to be in flight as its scope closes, in milliseconds: a case's whole deadline
 * (runner/limits.ts, 60 s), so no ask of the case's ends by its bound, only by its monitor's end.
 */
export const UNREACHED_BOUND = 60_000

/** What an ask that has not settled is read as (endsWithinATurn). */
const IN_FLIGHT = "in flight still"

/**
 * What an ask comes to, read from the moment it is made, so its failure is never one nothing handles: answered, or
 * failed saying why.
 */
export const endOf = (ask: Promise<unknown>): Promise<string> =>
	ask.then(
		() => "answered",
		(cause: unknown) => `failed: ${String(cause)}`
	)

/**
 * What each of `ends` (endOf) says once the event loop has turned once, every promise job queued before that turn
 * run: what its ask came to, or that it is in flight still (IN_FLIGHT). Each is raced against the turn as this starts,
 * before the turn, so one settled by then is read as what it came to.
 */
export const endsWithinATurn = (
	ends: ReadonlyArray<Promise<string>>
): Effect.Effect<ReadonlyArray<string>> =>
	Effect.suspend(() => {
		const turned = Promise.withResolvers<string>()
		setImmediate(() => turned.resolve(IN_FLIGHT))
		const raced = Arr.map(ends, (end) => Promise.race([end, turned.promise]))
		return Effect.forEach(raced, (end) => Effect.promise(() => end))
	})

/** The program's path in a checkout of the testing package (this module, run). */
export const askingProgram = (checkout: CheckoutDir): string =>
	`${checkout}/src/pg/monitor.fixtures.ts`

/** The member at `socket` and `port` as its bootstrap superuser reaches it over the socket, all a program is told. */
const memberAtSocket = (socket: string, port: number): PgMember => ({
	name: `member-at-${String(port)}`,
	socket,
	port,
	owner: bootstrapSuperuser(),
	password: Redacted.make(""),
	passwordFile: "",
	tls: { kind: "socket" }
})

/**
 * The program: `member` registered with the process for a scope (pg/session.ts memberRegistered), as a worker's cluster
 * registers each member it brings up, and asked `asks` times what carries its own session's backend, which its monitor
 * answers (the program fails where it does not); then the scope closed, as a worker's services close after its
 * disconnect, and it returns: its process ends when nothing holds it open.
 */
const askedAsProgram = (member: PgMember, asks: number) =>
	Effect.scoped(
		Effect.gen(function* () {
			const carriers = yield* memberRegistered(member)
			const session = yield* pgSuperuserSession("toolchain monitor program")(member, "postgres")
			const pid = (yield* single(session, "SELECT pg_catalog.pg_backend_pid()::text", [])) ?? ""
			for (const _ of Array.from({ length: asks })) {
				const answered = yield* Effect.promise(() => carriers([pid]))
				if (!answered.has(pid)) {
					return yield* Effect.die(
						`member ${member.name}'s monitor did not answer for backend ${pid}`
					)
				}
			}
		})
	)

if (import.meta.main) {
	const [socket, port, asks, report] = process.argv.slice(2)
	if (socket !== undefined && port !== undefined && asks !== undefined && report !== undefined) {
		await Effect.runPromise(
			endsWithItsWork(askedAsProgram(memberAtSocket(socket, Number(port)), Number(asks)), report)
		)
	}
}
