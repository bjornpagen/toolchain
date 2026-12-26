import { Array as Arr, Effect, Option, Redacted, type Scope, String as Str } from "effect"
import pg from "pg"
import { bootstrapSuperuser } from "#pg/server.ts"
import type { PgMember } from "#pg/settle.ts"
import type { PgSession, Statements } from "#resources/cluster.ts"
import { type Carriers, observeBackend, registerServerAt, serverLetGo } from "#runner/backends.ts"
import { needStallMillis } from "#runner/limits.ts"
import { NeedFailed } from "#runner/services.ts"
import { sessionClosed, sessionOpened } from "#runner/work.ts"

/**
 * How a repository's own client counts its backends as its run's (runner/work.ts): `sessionOpened(pid)` once it knows
 * its backend's pid (node-postgres's BackendKeyData), `sessionClosed(pid)` before it ends the connection, as the
 * runner's own sessions do (pgSession), so a driver a repository hands its code counts in its run's budget.
 */
export { sessionClosed, sessionOpened }

/** A failure of a session on `member` as the need it failed: what it was doing, and what the driver said. */
const sessionFailed = (member: PgMember, doing: string) => (cause: unknown) =>
	NeedFailed.make({
		need: "the local cluster",
		message: `${doing} on member ${member.name}: ${Error.isError(cause) ? cause.message : String(cause)}`
	})

/**
 * The statement a server answers what its backends wait on with (runner/backends.ts Carriers), `$1` the backends of a
 * case's process tree: for each, the pids whose CPU carries its wait. A backend behind a heavyweight lock is carried by
 * every backend holding a lock it waits behind, at any remove (pg_blocking_pids, again for each holder found; a
 * prepared transaction is pid 0, in no row of pg_stat_activity), that works: active and behind no heavyweight lock. A
 * holder idle in a transaction, idle between statements or prepared carries nothing, so a wait on one moves nothing
 * and its case is judged a stall: nothing moves until that holder's client acts, and when the client is the waiter's
 * own process, which awaits the statement, nothing ever will (grizzle's test/pg/substrate/budget.test.ts under its first
 * kill, UNITREDS, 2026-11-22: its holder idle in transaction on ACCESS EXCLUSIVE and two pool reads of its own behind
 * it, 14 to 73 minutes with no verdict). A backend waiting for a safe snapshot (a SERIALIZABLE READ ONLY DEFERRABLE
 * transaction's first, wait event SafeSnapshot) waits out the serializable read-write transactions active when it took
 * its snapshot, as a den step's read waits out every serializable writer on the whole cluster (PostgreSQL 19's
 * Transaction Isolation; trunk@metis b35b5a76, 2026-11-22), and is carried by every backend of its server holding an
 * assigned xid (backend_xid) whose transaction began before its statement, that works: more than it waits out, since an
 * unrelated writer counts too, so such a wait is judged hung later while some writer works, never stalled while one it
 * waits out does; a serializable transaction that has written nothing yet holds no xid and carries nothing.
 * pg_safe_snapshot_blocking_pids would name them exactly, but PostgreSQL 19 answers it from the first serializable
 * transaction of the pid it finds (predicate.c GetSafeSnapshotBlockingPids), which for a session that ran serializable
 * transactions before (grizzle's and den's, every one of theirs) is one already committed, and so answers none. A
 * backend waiting on a checkpoint (CREATE DATABASE's FILE_COPY) is carried by the checkpointer, no one's backend; one
 * waiting on I/O (wait_event_type IO) by the server's I/O workers (io_method worker), which every backend of the server
 * shares, so none is a case's own work.
 */
const CARRIERS = `WITH RECURSIVE asked AS (
	SELECT a.pid, a.wait_event_type, a.wait_event, a.query_start FROM pg_catalog.pg_stat_activity AS a WHERE a.pid = ANY($1::int4[])
), blockers (waiter, pid) AS (
	SELECT asked.pid, pg_catalog.unnest(pg_catalog.pg_blocking_pids(asked.pid)) FROM asked
	WHERE asked.wait_event_type = 'Lock'
	UNION
	SELECT asked.pid, w.pid FROM asked JOIN pg_catalog.pg_stat_activity AS w
		ON w.backend_xid IS NOT NULL AND w.xact_start < asked.query_start AND w.pid <> asked.pid
	WHERE asked.wait_event = 'SafeSnapshot'
	UNION
	SELECT blockers.waiter, pg_catalog.unnest(pg_catalog.pg_blocking_pids(blockers.pid)) FROM blockers
)
SELECT asked.pid::text, pg_catalog.array_to_string(
	ARRAY(
		SELECT h.pid::text FROM blockers JOIN pg_catalog.pg_stat_activity AS h ON h.pid = blockers.pid
		WHERE blockers.waiter = asked.pid AND h.state = 'active' AND h.wait_event_type IS DISTINCT FROM 'Lock'
		UNION ALL
		SELECT c.pid::text FROM pg_catalog.pg_stat_activity AS c
		WHERE c.backend_type = 'checkpointer' AND asked.wait_event IN ('CheckpointStart', 'CheckpointDone')
		UNION ALL
		SELECT w.pid::text FROM pg_catalog.pg_stat_activity AS w
		WHERE w.backend_type = 'io worker' AND asked.wait_event_type = 'IO'
	),
	' '
)
FROM asked`

/**
 * Registers `member` with this process for the scope (runner/backends.ts registerServerAt), so a guard asks it what
 * carries its backends' waits, on the scope's own monitor connection to it (monitorOf, bounded by monitorBoundMillis):
 * what the cluster does for each member it brings up in a worker (resources/cluster.ts pgClusterLayer), in the
 * layer's scope, so every client of every repository reaches a registered member, the repository's own as the
 * toolchain's sessions, and none can forget it (grizzle passed its own sessions, which never registered: a lock wait
 * behind an outside holder that worked, and an I/O worker's, counted as nothing until a stall window passed). As the
 * scope closes the member is let go and its monitor ended, so a worker whose guards asked a carrier ends on its own once
 * its services have closed, where a monitor kept for the process's life held every such worker open past its pool's
 * close until the pool's grace ran out and it was killed (lane TEARDOWN, 2026-11-28). Gives what the member is asked
 * with (Carriers): a member that cannot be asked carries nothing.
 */
export const memberRegistered = (member: PgMember): Effect.Effect<Carriers, never, Scope.Scope> =>
	Effect.flatMap(monitorOf(member, monitorBoundMillis), (monitor) => {
		const carriers: Carriers = (backends) => Effect.runPromise(carriersWithin(monitor, backends))
		return Effect.as(
			Effect.acquireRelease(
				Effect.sync(() => registerServerAt(member.socket, member.port, carriers)),
				(postmaster) => Effect.sync(() => serverLetGo(postmaster, carriers))
			),
			carriers
		)
	})

/**
 * What `monitor`'s member says carries each of `backends`' waits (CARRIERS), one statement at a time on the monitor: a
 * fresh connection each reading cost its process milliseconds of CPU at every reading (lockedStatementIsDeclared spent
 * its 150 ms case's budget so under trunk's load at da272aeb, 2026-11-22), and a connect a busy member never answered
 * held a guard 69 minutes, so the monitor is bounded and a member that cannot be asked carries nothing: its connection
 * failed or overran its bound (and is opened again at the next ask), or its scope has ended.
 */
export const carriersWithin = (
	monitor: Monitor,
	backends: ReadonlyArray<string>
): Effect.Effect<ReadonlyMap<string, ReadonlyArray<string>>> =>
	Effect.orElseSucceed(
		Effect.tryPromise({
			try: () => monitor.ask(backends),
			catch: () => "unasked" as const
		}),
		(): ReadonlyMap<string, ReadonlyArray<string>> => new Map()
	)

/**
 * How long a monitor connection to a member may take to open, or to answer one ask, before it is dropped and the ask
 * answers as one that cannot be made: a member that takes the connection and never answers would hold the monitor, and
 * every later ask of every case on that member, for good.
 *
 * @limitKind derived
 * @owner the testing library's carrier asks (pg/session.ts monitorOf)
 * @unit milliseconds
 * @scope the open of one monitor connection, and each ask made on it
 * @derivation an ask that has not answered within a need's stall window answers nothing a guard could use: the stall
 *   window bounds every wait a guard does not count (runner/limits.ts needStallMillis)
 * @from runner/limits.ts needStallMillis
 */
const monitorBoundMillis = needStallMillis

/**
 * A monitor connection to one member, its scope's (monitorOf): what it asks, and whether it holds a connection now.
 */
export type Monitor = Readonly<{
	ask: (backends: ReadonlyArray<string>) => Promise<ReadonlyMap<string, ReadonlyArray<string>>>
	held: () => boolean
}>

/** Node's sockets, as the process holds them: a monitor's connection runs over one of its own (Opened). */
const { Socket } = process.getBuiltinModule("node:net")

/**
 * A monitor's connection while it is open: its client, the socket the client runs over, which the monitor made and so
 * can end itself, and the turn its next statement waits for.
 */
type Opened = {
	readonly client: pg.Client
	readonly socket: InstanceType<typeof Socket>
	turn: Promise<unknown>
}

/**
 * Ends a monitor's connection, waiting on nothing its member does: node-postgres's end sends its Terminate where the
 * connection takes one and then waits for the member to close its side, so the monitor destroys the socket itself, and
 * the end follows at once. A member that took the connection and never answered held that end for good while the
 * connection was still opening, and the close of the monitor's scope with it: a case its guard had judged hung on such
 * an ask never ended its cleanup, so its worker never reported it and was ended by its pool, the guard's verdict lost
 * with it (pg/monitor.test.ts deadMemberWedgesNoCheck's first kill, unjudged so until 2026-12-26).
 */
const closed = (opened: Opened): Promise<void> => {
	const ending = opened.client.end().catch(() => undefined)
	opened.socket.destroy()
	return ending
}

/**
 * A monitor connection to `member` for the scope, made the first time a check asks it and kept until the scope closes,
 * as the bootstrap superuser over the member's socket, its statements one at a time (pg 8 refuses a statement sent while
 * another runs, and the hardened flags make that fatal); its open and each statement bounded by `bound` (node-postgres's
 * connectionTimeoutMillis and query_timeout), and a connection that fails or overruns is dropped and ended, so the next
 * check makes it again. As the scope closes the connection is ended and its socket destroyed (closed), the close
 * waiting on nothing the member does, and every ask in flight on it and every ask after it fails as one that cannot be
 * made, so nothing of the monitor holds the process open past its scope and no ask waits past it: node-postgres
 * settles no connect of a connection it is told to end while it opens (its end clears the open's bound and calls
 * nothing back), so an ask made while its monitor's connection was opening, its scope then closed, once never
 * settled, and whatever waited on it waited for good (pg/monitor.test.ts anAskInFlightAsItsMonitorEndsFailsWithIt).
 */
export const monitorOf = (
	member: PgMember,
	bound: number
): Effect.Effect<Monitor, never, Scope.Scope> =>
	Effect.map(
		Effect.acquireRelease(
			Effect.sync(() => monitorOver(member, bound)),
			(made) => Effect.promise(made.end)
		),
		(made) => made.monitor
	)

/**
 * A monitor of `member` bounded by `bound` (monitorOf), and its end, which fails every ask in flight (`inFlight`, what
 * fails each) before it ends the connection.
 */
const monitorOver = (
	member: PgMember,
	bound: number
): Readonly<{ monitor: Monitor; end: () => Promise<void> }> => {
	let open: Option.Option<Opened> = Option.none()
	let ended = false
	const inFlight = new Set<(cause: Error) => void>()
	const endedWithItsScope = () =>
		new Error(`the monitor of member ${member.name} has ended with its scope`)
	const dropped = (failed: Opened) => {
		if (Option.exists(open, (opened) => opened === failed)) {
			open = Option.none()
			void closed(failed)
		}
	}
	const opening = (): Opened => {
		const socket = new Socket()
		const client = new pg.Client({
			host: member.socket,
			port: member.port,
			user: bootstrapSuperuser(),
			database: "postgres",
			application_name: "toolchain carrier ask",
			stream: () => socket,
			connectionTimeoutMillis: bound,
			query_timeout: bound
		})
		const opened: Opened = { client, socket, turn: Promise.resolve() }
		client.on("error", () => dropped(opened))
		opened.turn = client
			.connect()
			.then(() =>
				client.query<[number]>({ text: "SELECT pg_catalog.pg_backend_pid()", rowMode: "array" })
			)
			.then((own) => {
				observeBackend(String(own.rows[0]?.[0] ?? ""))
			})
		open = Option.some(opened)
		return opened
	}
	return {
		monitor: {
			ask: (backends) => {
				if (ended) {
					return Promise.reject(endedWithItsScope())
				}
				const opened = Option.getOrElse(open, opening)
				const asked = opened.turn.then(() =>
					opened.client.query<[string, string]>({
						text: CARRIERS,
						values: [Arr.map(backends, Number)],
						rowMode: "array"
					})
				)
				opened.turn = asked.catch(() => undefined)
				const answered = asked.then(
					(result) =>
						new Map(
							Arr.map(result.rows, ([pid, carriers]) => [
								pid,
								Arr.filter(Str.split(" ")(carriers), Str.isNonEmpty)
							])
						),
					(cause: unknown) => {
						dropped(opened)
						throw cause
					}
				)
				const settled = Promise.withResolvers<ReadonlyMap<string, ReadonlyArray<string>>>()
				inFlight.add(settled.reject)
				void answered
					.then(settled.resolve, settled.reject)
					.finally(() => inFlight.delete(settled.reject))
				return settled.promise
			},
			held: () => Option.isSome(open)
		},
		end: () => {
			ended = true
			for (const fail of inFlight) {
				fail(endedWithItsScope())
			}
			inFlight.clear()
			return Option.match(open, {
				onNone: () => Promise.resolve(),
				onSome: (opened) => {
					open = Option.none()
					return closed(opened)
				}
			})
		}
	}
}

/**
 * A session over node-postgres (pg, a peer of this module) on `member` with `config` (where and as whom it signs in),
 * in `database`, for the scope, as `applicationName`, in pg's pipeline mode, so a statement sent while another runs
 * follows it on the wire, each its own exchange ending in a Sync, and concurrent callers take turns in the server (a
 * worker's owner session serves its needs at once): 2,000 statements sent at once took 190 to 380 ms pipelined and 413
 * to 1,152 ms queued in the client, which pg 8 deprecates and the hardened flags make fatal, where one after another
 * took the same either way (the shared server at load 350, 2026-11-21); every statement goes out on the extended
 * protocol with its rows positional, each column the server's text. No statement is a declared wait: its backend is
 * the process tree's (runner/backends.ts, the peer of the session's socket), so a guard counts the backend's CPU and
 * storage work as the case's and a wait the member's server says a working holder or the checkpointer carries as moving
 * it, as it would any client's, where a statement held up server-side spent no CPU of this process and was judged hung
 * (RECORDS-ATTACH, 2026-11-21: SSI waits of about 2 s a statement, 25 ms of CPU over 60 s). The member it reaches was
 * registered with the process by the cluster that brought it up (memberRegistered), so a guard can ask it what its
 * backends wait on, whatever client a repository reaches it with. The session registers the backends its pid statement
 * names, its own, with the process's session ledger (runner/work.ts sessionOpened), which counts each one's CPU off its
 * own /proc stat until the session ends, read before its Terminate, as the run's backends' CPU.
 */
const pgSession = (
	applicationName: string,
	member: PgMember,
	database: string,
	config: pg.ClientConfig
): Effect.Effect<PgSession, NeedFailed, Scope.Scope> =>
	Effect.map(
		Effect.acquireRelease(
			Effect.sync(
				() =>
					new pg.Client({
						...config,
						port: member.port,
						database,
						application_name: applicationName,
						pipeline: true
					})
			).pipe(
				Effect.tap((client) =>
					Effect.tryPromise({
						try: () => client.connect(),
						catch: sessionFailed(member, `a session in ${database}`)
					})
				),
				Effect.flatMap((client) =>
					Effect.map(
						Effect.tryPromise({
							try: () =>
								client.query<[string]>({
									text: "SELECT pg_catalog.pg_backend_pid()::text",
									rowMode: "array"
								}),
							catch: sessionFailed(member, `its backend in ${database}`)
						}),
						(result) => {
							const pids = Arr.map(result.rows, ([pid]) => pid)
							Arr.forEach(pids, sessionOpened)
							return { client, pids }
						}
					)
				)
			),
			({ client, pids }) =>
				Effect.andThen(
					Effect.sync(() => Arr.forEach(pids, sessionClosed)),
					Effect.ignore(
						Effect.tryPromise({ try: () => client.end(), catch: sessionFailed(member, "an end") })
					)
				)
		),
		({ client }): PgSession => ({
			query: (sql, params) =>
				Effect.map(
					Effect.tryPromise({
						try: () =>
							client.query<Array<unknown>>({ text: sql, values: [...params], rowMode: "array" }),
						catch: sessionFailed(member, `${sql} in ${database}`)
					}),
					(result) => result.rows
				)
		})
	)

/**
 * The runner's session as the owner in `database` on `member` (pgSession), signed in with the owner's password: over
 * verify-full TLS against the member's CA at localhost where the member is reached over TLS, else over its socket.
 * What a repository whose own code reaches its cluster over pg passes as its PgCluster spec's `connect`.
 */
export const pgOwnerSession =
	(applicationName: string) =>
	(member: PgMember, database: string): Effect.Effect<PgSession, NeedFailed, Scope.Scope> =>
		pgSession(applicationName, member, database, ownerSignIn(member))

/**
 * How the owner signs in to `member`, with its password: over verify-full TLS against the member's CA at localhost
 * where the member is reached over TLS, else over its socket.
 */
const ownerSignIn = (member: PgMember): pg.ClientConfig => ({
	user: member.owner,
	password: Redacted.value(member.password),
	...(member.tls.kind === "tls"
		? { host: "localhost", ssl: { ca: member.tls.ca, servername: "localhost" } }
		: { host: member.socket })
})

/**
 * The runner's session as the member's bootstrap superuser, the account (server.ts bootstrapSuperuser), in `database`
 * on `member` (pgSession): over the member's socket, which its hba admits the account over with no secret. What a
 * repository whose own code reaches its cluster over pg passes as its PgCluster spec's `superuser`.
 */
export const pgSuperuserSession =
	(applicationName: string) =>
	(member: PgMember, database: string): Effect.Effect<Statements, NeedFailed, Scope.Scope> =>
		pgSession(applicationName, member, database, {
			host: member.socket,
			user: bootstrapSuperuser()
		})
