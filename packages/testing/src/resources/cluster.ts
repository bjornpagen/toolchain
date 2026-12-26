import { regex } from "arkregex"
import {
	Array as Arr,
	Brand,
	Context,
	Effect,
	Layer,
	Number as Num,
	Option,
	Predicate,
	Ref,
	Scope,
	String as Str
} from "effect"
import { checkoutHere, familyOf, homesHere, memberNames } from "#pg/family.ts"
import { familyHeld } from "#pg/hold.ts"
import { memberRegistered } from "#pg/session.ts"
import {
	membersRunningAt,
	memberBroughtUp,
	type PgMember,
	type Platform,
	unitSettler
} from "#pg/settle.ts"
import type { LocalCluster, WorkerSizing } from "#pg/spec.ts"
import { keptByKey, keptOnceMade } from "#resources/kept.ts"
import { asInfrastructure } from "#runner/infrastructure.ts"
import { runnerLimits } from "#runner/limits.ts"
import { guardServers } from "#runner/observe.ts"
import { NeedFailed, WorkerIndex } from "#runner/services.ts"
import { testWorkers } from "#workers.ts"

export type { PgMember } from "#pg/settle.ts"

/**
 * A session on one member as the cluster's owner role (the role that may CREATE DATABASE and owns what it creates),
 * which the repository opens over its own client: one statement at a time, concurrent callers taking turns, each with
 * text parameters. Every statement this library sends casts each column it reads to text, so a row's columns arrive as
 * strings, or null, from any client. No statement is a declared wait: the session's backend is the peer of a socket
 * its process holds, so a guard counts its CPU as its case's own (runner/backends.ts), whatever client the repository
 * opens it over, and a statement the member keeps busy is no stall of its case.
 */
export interface PgSession {
	readonly query: (
		sql: string,
		params: ReadonlyArray<string>
	) => Effect.Effect<ReadonlyArray<ReadonlyArray<unknown>>, NeedFailed>
}

/**
 * What the library asks of a session: its statements' rows (PgSession's query). A repository's PgSession may carry
 * more, which it declares on the interface (grizzle's connection, for its own code over the owner's session); a session
 * of the bootstrap superuser is the library's alone (PgClusterSpec's superuser), asked for its statements and nothing
 * more, so a repository gives it no more than that.
 */
export type Statements = Pick<PgSession, "query">

/** A statement's rows as this library reads them: each column the server's text, or null. */
export type TextRows = ReadonlyArray<ReadonlyArray<string | null>>

/** The prefix every database this library names on a cluster carries: the repository's, so its sweep can tell them. */
export type DatabasePrefix = string & Brand.Brand<"DatabasePrefix">

/**
 * A prefix is a lowercase letter, then lowercase letters, digits and underscores, at most 27 characters in all, so the
 * longest name this library mints after it (names.ts templateName: `tpl_` and 32 hex digits) fits PostgreSQL's
 * identifiers.
 *
 * @formatConstant PostgreSQL's NAMEDATALEN of 64: an identifier is at most 63 bytes
 * (https://github.com/postgres/postgres/blob/REL_19_0/src/include/pg_config_manual.h#L39), less the 36 of the
 * longest suffix
 */
const prefixPattern = regex("^[a-z][a-z0-9_]{0,26}$")

/** The repository's prefix, refused unless it is a lowercase identifier short enough for every name minted after it. */
export const DatabasePrefix = Brand.make<DatabasePrefix>((text) => prefixPattern.test(text))

/** A database name on a member: minted only in names.ts, after the cluster's prefix. */
export type DatabaseName = string & Brand.Brand<"DatabaseName">

/**
 * What a repository states about its cluster, which `pgClusterLayer` turns into the runner service its databases come
 * from: the prefix of every name this library mints there; its local cluster (@bjornpagen/testing/pg's LocalCluster),
 * one sized for workers (WorkerSizing), which `toolchain-pg settle` gives its spec and the layer reads the first time a
 * need reaches it, whose members a run's workers spread over (worker i on member i mod their count), whose template
 * every template built from the cluster itself copies (IS_TEMPLATE, never connected to), and in whose owner's own
 * database this library's sessions and advisory locks live; and how to open a session on a member in a database, over
 * the repository's own client, from the member's facts: as the owner (`connect`, its port, CA and password), and as the
 * member's bootstrap superuser (`superuser`, over its socket), which remakes in a clone what only a superuser may be
 * sure to make, a role's setting in the database (template.ts replayOf).
 */
export type PgClusterSpec = Readonly<{
	prefix: DatabasePrefix
	cluster: LocalCluster<WorkerSizing>
	connect: (member: PgMember, database: string) => Effect.Effect<PgSession, NeedFailed, Scope.Scope>
	superuser: (
		member: PgMember,
		database: string
	) => Effect.Effect<Statements, NeedFailed, Scope.Scope>
}>

/**
 * A worker's owner session on one member, opened the first time the worker reaches the member and held for the
 * worker's life: every create and drop of the worker's databases there runs on it, and it holds the session-level
 * advisory lock of the worker's owner key, which every clone the worker makes carries in its name. A clone whose owner
 * lock is free belongs to a worker that has ended, so collection drops it (collect.ts); the lock, not a process id, is
 * what tells, so it holds across machines and reused pids. `reached` is what the worker does once on the member before
 * it opens anything there (template.ts memberSettled): the first caller's `settle`, kept once it succeeds
 * (resources/kept.ts keptOnceMade), so every open on the member awaits the one attempt, each caller begins at most one,
 * and a failed attempt answers only the callers that awaited it.
 */
export type Owner = Readonly<{
	member: PgMember
	session: PgSession
	key: OwnerKey
	serial: Effect.Effect<number>
	counted: Counted
	reached: (settle: Effect.Effect<void, NeedFailed>) => Effect.Effect<void, NeedFailed>
}>

/**
 * What a worker holds on the cluster (PgClusterShape held): its clones that stand, made and not yet dropped (a clone
 * whose drop the server refused stands, and is counted, until a collection drops it once the worker has ended), and the
 * templates it holds in use, each by its name on its member, origins included (template.ts holdInUse, held for the
 * worker's life).
 */
export type Held = Readonly<{ clones: number; templates: number }>

/**
 * How a worker's makes and drops count what it holds (Held): a clone made (`1`) or dropped (`-1`), and a template held
 * in use on the owner's member by its name there, counted once however many of its needs open it.
 */
type Counted = Readonly<{
	clone: (by: 1 | -1) => Effect.Effect<void>
	template: (name: DatabaseName) => Effect.Effect<void>
}>

/** A worker's owner key on a member: 16 lowercase hex digits, 64 random bits, an advisory lock's bigint key. */
export type OwnerKey = string & Brand.Brand<"OwnerKey">

const ownerKey = Brand.nominal<OwnerKey>()

/** The service a repository's runner config provides for its cluster (pgClusterLayer of its spec). */
export type PgClusterShape = Readonly<{
	prefix: DatabasePrefix
	base: string
	maintenance: string
	connect: PgClusterSpec["connect"]
	superuser: PgClusterSpec["superuser"]
	/**
	 * Member `index` mod the family's member count, brought up the first time a need asks (pg/settle.ts memberBroughtUp:
	 * read, and where it is absent or not as its spec states settled by its own unit, then read again), kept for the
	 * process once a bring-up succeeds (resources/kept.ts keptOnceMade), the family held by the worker from that first
	 * need to its end (pg/hold.ts familyHeld): so a run starts the members its workers reach, and no other, and each
	 * stops once the last worker holding it has ended, however it ended. A bring-up that fails, the account's manager
	 * refusing one of its transient units among the causes, answers only the needs that awaited it: the next need brings
	 * the member up afresh, by new units, so one refusal never fails the worker's later needs.
	 */
	memberAt: (index: number) => Effect.Effect<PgMember, NeedFailed>
	/** The member a worker reaches: worker i on member i mod the members' count (memberAt), so a run's workers spread over them. */
	memberOf: (
		worker: Context.Service.Shape<typeof WorkerIndex>
	) => Effect.Effect<PgMember, NeedFailed>
	/**
	 * The family's members that run now, each read at the width its state was last settled for, none brought up
	 * (pg/settle.ts membersRunningAt, every width's family), the family at this process's width held first, as a need's
	 * first reach holds it, for the service's life (pg/hold.ts familyHeld), then each width's family the same: what
	 * collection reads, before a run as after it, whatever width settled them; so a member it answers runs until the
	 * service ends, whatever other hold of it ends meanwhile, a run's last worker's among them, and none is read mid-stop.
	 */
	running: Effect.Effect<ReadonlyArray<PgMember>, NeedFailed>
	/** The worker's owner on `member`, opened once (Owner). */
	owner: (member: PgMember) => Effect.Effect<Owner, NeedFailed>
	/**
	 * What the worker holds on the cluster now (Held), over every member it reached, counted by its own makes and drops
	 * (Owner counted), so a consumer reads its footprint without reading the names this library mints.
	 */
	held: Effect.Effect<Held>
	/**
	 * The run's checkout (pg/family.ts checkoutHere: the workspace root of its package, a lane's workspace or trunk's
	 * worktree, which a mutant's worker tree is given), read once the first time a need asks: the checkout whose family the run reaches,
	 * and whose claims a template's use records (template.ts claimed), which collection keeps the template for while the
	 * checkout exists (collect.ts).
	 */
	checkout: Effect.Effect<string, NeedFailed>
}>

/** The decode of a statement's rows: every column a string or null, or NeedFailed naming the statement. */
const textRows = (
	sql: string,
	rows: ReadonlyArray<ReadonlyArray<unknown>>
): Effect.Effect<TextRows, NeedFailed> =>
	Arr.every(rows, (row) =>
		Arr.every(row, (column) => Predicate.isString(column) || Predicate.isNull(column))
	)
		? Effect.succeed(
				Arr.map(rows, (row) =>
					Arr.map(row, (column) => (Predicate.isString(column) ? column : null))
				)
			)
		: Effect.fail(
				NeedFailed.make({
					need: "pg",
					message: `a column of ${sql} came back as neither text nor null: the session must give each column's text`
				})
			)

/**
 * One statement on `session`, its rows decoded as text. The session's query declares it (PgSession): every statement
 * this library sends waits on the member's work, which no guard of the sender's counts as its stall however long the
 * member takes, and which PostgreSQL guards in turn. A clone's CREATE DATABASE waits on the checkpoints its strategy
 * forces and on the template's other users, a DROP DATABASE on every backend of the member taking in its barrier and on
 * the clone's last sessions leaving, an advisory lock on the builder or the collector that holds it (metis's 5451,
 * 2026-11-20: a case hung at 22 ms of CPU over 60 s, its worker in a clone's DROP DATABASE behind the member's
 * ProcSignalBarrier while other clones' FILE_COPY checkpoints ran). A second declaration here, a claim no guard checks,
 * would hide a statement whose answer never comes behind the session's checked one.
 */
export const run = (
	session: Statements,
	sql: string,
	params: ReadonlyArray<string>
): Effect.Effect<TextRows, NeedFailed> =>
	Effect.flatMap(session.query(sql, params), (rows) => textRows(sql, rows))

/**
 * How a drop of a database treats the sessions still in it (databaseDropped): `ended`, terminated by the drop (WITH
 * (FORCE)), for a database no live case holds, a collected clone or template or a build's own; `awaited`, left for
 * their backends to leave within the drop's own wait (dbcommands.c dropdb, CountOtherDBBackends: five seconds), and the
 * drop refused on one still in it, for a clone after its case, whose sessions the case closed: a session the case
 * leaked is the case's to end, never the drop's, whose ending would fail it mid-run in the client that holds it.
 */
export type SessionsAtDrop = "ended" | "awaited"

/**
 * How long a drop waits for a terminated walsender of the database it drops to exit (pg_terminate_backend's timeout)
 * before it drops the walsender's slot: the case deadline.
 *
 * @limitKind derived
 * @owner the testing library's resources (resources/cluster.ts databaseDropped)
 * @unit milliseconds
 * @scope one walsender's exit, waited for by one drop of a database on the local cluster
 * @derivation a clone's drop is its case's teardown, which the case deadline bounds, so a walsender that outlives a
 *   whole deadline after its termination has hung; a collection's or a build's drop waits on no more than a case's
 * @from {@link runnerLimits}
 */
const walsenderExitWait = runnerLimits.deadline

/**
 * The statements that drop database `name`, the one drop of a database, sent from a session outside it whose role
 * holds REPLICATION and pg_signal_backend, as a cluster owner's does (pg/settle.ts), or the bootstrap superuser's:
 * first every replication slot made in it, which PostgreSQL refuses to drop a database under (dbcommands.c dropdb,
 * 55006) and WITH (FORCE) ends neither, each slot's walsender terminated and its exit waited for (walsenderExitWait)
 * before the slot is dropped; then the database, its sessions as `sessions` says (SessionsAtDrop). A logical slot a
 * case's live source made in its clone (grizzle's served leader, `__live_<digest>`, named by its template) outlived the
 * clone's refused drop, and the next case on the member met it, 42710 (TESTRESET4, 2026-11-23,
 * test/pg/net/network.test.ts). A walsender that outlives the wait leaves its slot active, and the slot's drop fails.
 */
export const databaseDropped = (name: string, sessions: SessionsAtDrop): ReadonlyArray<string> => [
	`SELECT pg_catalog.pg_terminate_backend(active_pid, ${walsenderExitWait}) FROM pg_catalog.pg_replication_slots WHERE database = ${quoteLiteral(name)}::name AND active_pid IS NOT NULL`,
	`SELECT pg_catalog.pg_drop_replication_slot(slot_name) FROM pg_catalog.pg_replication_slots WHERE database = ${quoteLiteral(name)}::name`,
	`DROP DATABASE IF EXISTS ${quoteIdent(name)}${sessions === "ended" ? " WITH (FORCE)" : ""}`
]

/** Drops database `name` on `session` (databaseDropped), each statement in turn. */
export const databaseDroppedOn = (
	session: Statements,
	name: string,
	sessions: SessionsAtDrop
): Effect.Effect<void, NeedFailed> =>
	Effect.forEach(databaseDropped(name, sessions), (sql) => run(session, sql, []), { discard: true })

/**
 * The statement that writes a member's list of its templates into its data directory as `templates`: every database
 * marked a template, by name, one a line, in order. A server file, so the bootstrap superuser's session sends it.
 */
const templatesListing = `DO $$ BEGIN EXECUTE pg_catalog.format('COPY (SELECT datname FROM pg_catalog.pg_database WHERE datistemplate ORDER BY datname) TO %L', pg_catalog.current_setting('data_directory') || '/templates'); END $$`

/**
 * `member`'s list of its templates written into its data directory (templatesListing): what the workbench's postgres@
 * unit keys the image it keeps of a throwaway member's folder by, as the member stops (pg/family.ts imagesOf), so a
 * member made from that image again (pg/settle.ts seededFromImage) holds every template the list names. Written after
 * every build of a template on it (template.ts), so a run that ends before its collection leaves its image current; a
 * member made from an image holds the image's list, and a template a collection dropped since stays on it, which only
 * keys the image apart from one of what the member now holds.
 */
export const templatesListed = (
	cluster: PgClusterShape,
	member: PgMember
): Effect.Effect<void, NeedFailed> =>
	cluster.superuser(member, cluster.maintenance).pipe(
		Effect.flatMap((superuser) => Effect.asVoid(run(superuser, templatesListing, []))),
		Effect.scoped
	)

/** The first column of the first row of `sql`'s answer, or NeedFailed when it has none. */
export const single = (
	session: Statements,
	sql: string,
	params: ReadonlyArray<string>
): Effect.Effect<string | null, NeedFailed> =>
	Effect.flatMap(run(session, sql, params), (rows) =>
		Arr.head(rows).pipe(
			Option.flatMap(Arr.head),
			Effect.fromOption,
			Effect.mapError(() => NeedFailed.make({ need: "pg", message: `${sql} answered no row` }))
		)
	)

/** The bigint advisory-lock key a 16-hex-digit text names, in SQL: its 64 bits read as a signed int8. */
export const lockKey = (placeholder: string): string => `('x' || ${placeholder})::bit(64)::int8`

/**
 * The advisory-lock key of a template's use, in SQL, from the same 16 hex digits as its build gate's (lockKey): the two
 * int4 halves of its 64 bits, a key of PostgreSQL's two-int4 space, which no int8 key shares (advisory.c: the lock tag's
 * last field is 2, an int8's 1), so a template's users and its builder never wait on each other.
 */
export const useKey = (placeholder: string): string =>
	`('x' || pg_catalog.substr(${placeholder}, 1, 8))::bit(32)::int4, ('x' || pg_catalog.substr(${placeholder}, 9, 8))::bit(32)::int4`

/**
 * The level every transaction of a worker's owner session runs at, stated on the session as it opens whatever its
 * repository's sessions default to (grizzle's harness defaults to SERIALIZABLE): READ COMMITTED. Its statements are the
 * library's own bookkeeping in the owner's database, each a transaction of its own: a template's claim (template.ts
 * claimed), an upsert ON CONFLICT, which PostgreSQL arbitrates at READ COMMITTED natively, and whose DELETE takes only
 * its own checkout's rows of one logical template, so two checkouts' claims at once both commit, where under
 * SERIALIZABLE their reads of the claims table conflicted with each other's writes and one failed 40001 (grizzle's
 * whole network tier, lane CO-PG, 2026-11-23: 97 properties lost at once, every need whose claim failed); and its clones'
 * creations and drops, its locks and its reads of the catalog, none of which a level changes. A READ COMMITTED
 * transaction holds no SIREAD lock, so none of them fails 40001. The level is the session's, never a BEGIN of each
 * claim: the worker's needs share the session one statement at a time, so a claim's BEGIN and COMMIT, sent as statements
 * of their own, could take another need's CREATE DATABASE between them, which PostgreSQL refuses inside a transaction.
 */
const ownerLevel = "SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL READ COMMITTED"

/**
 * The counts behind a worker's Held, one for all its owners: its clones that stand, and the templates it holds in use,
 * each by its member's name and its own.
 */
type Counts = Readonly<{ clones: Ref.Ref<number>; templates: Ref.Ref<ReadonlySet<string>> }>

/**
 * Opens the worker's owner on `member` in `scope`: a session in the owner's database at READ COMMITTED (`ownerLevel`),
 * holding the lock of a fresh owner key, 64 bits the server draws (pg_catalog.random over int8's whole range, as 16 hex
 * digits) and locks in one statement, the counter of the clones it names, and how its makes and drops count in the
 * worker's `counts` (Counted).
 */
const openOwner = (
	spec: PgClusterSpec,
	member: PgMember,
	scope: Scope.Scope,
	counts: Counts
): Effect.Effect<Owner, NeedFailed> =>
	Effect.gen(function* () {
		const session = yield* Scope.provide(spec.connect(member, spec.cluster.owner), scope)
		yield* run(session, ownerLevel, [])
		const drawn = yield* single(
			session,
			`SELECT k FROM (SELECT pg_catalog.lpad(pg_catalog.to_hex(pg_catalog.random((-9223372036854775808)::int8, 9223372036854775807::int8)), 16, '0') AS k) AS fresh, LATERAL (SELECT pg_catalog.pg_advisory_lock(${lockKey("fresh.k")})) AS locked`,
			[]
		)
		const text = yield* Effect.mapError(Effect.fromNullishOr(drawn), () =>
			NeedFailed.make({ need: "pg", message: "the server drew no owner key" })
		)
		const key = ownerKey(text)
		const serial = yield* Ref.make(0)
		const counted: Counted = {
			clone: (by) => Ref.update(counts.clones, (n) => n + by),
			template: (name) =>
				Ref.update(counts.templates, (held) => new Set(held).add(`${member.name} ${name}`))
		}
		const settled = yield* Ref.make(Option.none<Effect.Effect<void, NeedFailed>>())
		return {
			member,
			session,
			key,
			serial: Ref.updateAndGet(serial, Num.increment),
			counted,
			reached: (settle) =>
				settled.pipe(
					Ref.modify((kept) => {
						const once = Option.getOrElse(kept, () => keptOnceMade(settle, scope))
						return [once, Option.some(once)]
					}),
					Effect.flatten
				)
		}
	})

/**
 * Every address a client reaches `member` at: its socket's file in its runtime directory, and its port at the loopback's
 * names, which a property's own client may use (TLS over TCP): what the guard counts a connection to the run's own
 * server by (runner/observe.ts guardServers).
 */
const serverAddressesOf = (member: PgMember): ReadonlyArray<string> => [
	`${member.socket}/.s.PGSQL.${member.port}`,
	`localhost:${member.port}`,
	`127.0.0.1:${member.port}`,
	`::1:${member.port}`
]

/**
 * Every path `member` holds, as its facts declare them: its socket directory (its unit's runtime directory, which its
 * server makes again at each start), its owner's password file and, over TLS, its CA's: the substrate's state, which a
 * read under is no key's and no observation (runner/observe.ts guardServers).
 */
const heldPathsOf = (member: PgMember): ReadonlyArray<string> => [
	member.socket,
	member.passwordFile,
	...(member.tls.kind === "tls" ? [member.tls.caFile] : [])
]

/** The runner service of a repository's PostgreSQL cluster, from which every Template.database and Database comes. */
export class PgCluster extends Context.Service<PgCluster, PgClusterShape>()(
	"@bjornpagen/testing/resources/cluster/PgCluster"
) {}

/**
 * The service a repository's runner config provides (its `layer`), built once per worker the first time a case
 * there opens a need: it reads nothing then, so a worker whose needs use no database never reaches the cluster; the
 * run's checkout and the account's homes are read once the first time a need asks (pg/family.ts checkoutHere,
 * homesHere), the family held then for the service's life (pg/hold.ts familyHeld), or from a collection's first
 * read of the members that run (running) where that comes first, as every width's family is by that read, and the
 * member a need asks for
 * brought up then (memberAt), and an owner per member opened when the worker first reaches it, held until the
 * worker ends. Each is kept once made (resources/kept.ts keptOnceMade); a make that fails is kept by nothing, so the
 * next need that asks makes it again. Nothing admits a worker or makes it wait: a member past its capacity refuses a connection.
 */
export const pgClusterLayer = (
	spec: PgClusterSpec
): Layer.Layer<PgCluster, never, Platform | WorkerIndex> =>
	Layer.effect(
		PgCluster,
		Effect.gen(function* () {
			const scope = yield* Effect.scope
			const platform = yield* Effect.context<Platform>()
			const checkout = keptOnceMade(
				checkoutHere.pipe(
					Effect.provideContext(platform),
					Effect.mapError((failure) =>
						NeedFailed.make({ need: "the local cluster", message: failure.message })
					)
				),
				scope
			)
			const clusterFailed = (failure: Readonly<{ message: string }>) =>
				NeedFailed.make({ need: "the local cluster", message: failure.message })
			const family = keptOnceMade(
				checkout.pipe(
					Effect.flatMap((at) =>
						Effect.mapBoth(homesHere, {
							onFailure: clusterFailed,
							onSuccess: (homes) => familyOf(spec.cluster, at, homes, testWorkers)
						})
					)
				),
				scope
			)
			const held = keptOnceMade(
				family.pipe(
					Effect.flatMap((reached) =>
						familyHeld(reached).pipe(
							Effect.provideContext(platform),
							Scope.provide(scope),
							Effect.mapError(clusterFailed)
						)
					)
				),
				scope
			)
			const brought = keptByKey(
				(at: number) => at,
				(at) =>
					held.pipe(
						Effect.flatMap((reached) => memberBroughtUp(reached, at, unitSettler)),
						Effect.provideContext(platform),
						Effect.mapError(clusterFailed),
						Effect.tap((member) =>
							Effect.andThen(
								Effect.sync(() =>
									guardServers({
										addresses: serverAddressesOf(member),
										holds: heldPathsOf(member)
									})
								),
								Scope.provide(memberRegistered(member), scope)
							)
						)
					),
				scope
			)
			const memberAt = (index: number): Effect.Effect<PgMember, NeedFailed> =>
				held.pipe(
					Effect.flatMap((reached) => brought(index % memberNames(reached).length)),
					asInfrastructure
				)
			const running = Effect.flatMap(held, (reached) =>
				membersRunningAt(reached.cluster, reached.checkout, reached.homes).pipe(
					Scope.provide(scope),
					Effect.provideContext(platform),
					Effect.mapError(clusterFailed)
				)
			)
			const counts: Counts = {
				clones: yield* Ref.make(0),
				templates: yield* Ref.make<ReadonlySet<string>>(new Set())
			}
			const owned = keptByKey(
				(member: PgMember) => member.name,
				(member) => openOwner(spec, member, scope, counts),
				scope
			)
			return {
				prefix: spec.prefix,
				base: spec.cluster.template,
				maintenance: spec.cluster.owner,
				connect: (member, database) => asInfrastructure(spec.connect(member, database)),
				superuser: spec.superuser,
				memberAt,
				memberOf: (worker) => memberAt(worker.index),
				running: asInfrastructure(running),
				checkout: asInfrastructure(checkout),
				held: Effect.map(
					Effect.all([Ref.get(counts.clones), Ref.get(counts.templates)]),
					([clones, templates]): Held => ({ clones, templates: templates.size })
				),
				owner: (member) => asInfrastructure(owned(member))
			}
		})
	)

/**
 * A repository's runner service a need reads (PgCluster, which its runner config's layer provides): the library does
 * not declare it in RunnerServices, so a repository with no database needs provides none; a need that reads one the run
 * lacks fails, naming it.
 */
export const required = <I, S>(key: Context.Key<I, S>, why: string): Effect.Effect<S, NeedFailed> =>
	key.pipe(
		Effect.serviceOption,
		Effect.flatMap((found) =>
			found.pipe(
				Effect.fromOption,
				Effect.mapError(() =>
					NeedFailed.make({ need: key.key, message: `the run provides no ${key.key}: ${why}` })
				)
			)
		)
	)

/** An identifier quoted for SQL: in double quotes, each double quote doubled. */
export const quoteIdent = (name: string): string => `"${Str.replaceAll('"', '""')(name)}"`

/** A text quoted as an SQL literal under standard_conforming_strings: in single quotes, each single quote doubled. */
export const quoteLiteral = (text: string): string => `'${Str.replaceAll("'", "''")(text)}'`
