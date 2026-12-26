import * as NodeServices from "@effect/platform-node/NodeServices"
import {
	Array as Arr,
	Brand,
	Cause,
	Context,
	Deferred,
	Effect,
	FileSystem,
	Layer,
	Option,
	Queue,
	type Scope,
	Stream,
	String as Str
} from "effect"
import { ChildProcess, type ChildProcessSpawner } from "effect/process"
import pg from "pg"
import { dictionary, word } from "#dictionary.ts"
import { array, boolean, characterOf, followed, type Gen, int, map, string } from "#gen.ts"
import testingCluster from "#pg.config.ts"
import { bootstrapSuperuser, serverBin } from "#pg/server.ts"
import { pgOwnerSession, pgSuperuserSession } from "#pg/session.ts"
import { templateClaimsTable } from "#pg/settle.ts"
import type { LocalCluster, WorkerSizing } from "#pg/spec.ts"
import { plantedBudget } from "#planted.fixtures.ts"
import type { Need } from "#property.ts"
import {
	DatabasePrefix,
	PgCluster,
	pgClusterLayer,
	type PgClusterSpec,
	type PgMember,
	quoteIdent,
	quoteLiteral,
	required,
	run,
	single,
	type DatabaseName,
	type TextRows
} from "#resources/cluster.ts"
import type { TemplateDatabase } from "#resources/database.ts"
import { type DatabaseTemplate, Template } from "#resources/template.ts"
import { UNRUN_BUDGET } from "#runner/budgets.fixtures.ts"
import { defineRunner, noMutation, type RunnerConfig } from "#runner/config.ts"
import { runnerLimits } from "#runner/limits.ts"
import { unwatched } from "#runner/observe.ts"
import { ModuleClosure, NeedFailed, RunValues, WorkerIndex } from "#runner/services.ts"
import {
	deadlineBound,
	readingOf,
	type StallWindow,
	type Standing,
	standingOf,
	type TreeWork
} from "#runner/work.ts"

/** A database name the fixture read back from the cluster. */
const databaseNameOf = Brand.nominal<DatabaseName>()

/**
 * The cluster the library's own resource properties run against: the testing package's local cluster (its
 * pg.config.ts), which the layer makes and starts the first time a need reaches it, databases under `tc_`, every
 * session the owner's or the bootstrap superuser's over node-postgres (pg/session.ts).
 */
const fixtureCluster: PgClusterSpec = {
	prefix: DatabasePrefix("tc_"),
	cluster: testingCluster,
	connect: pgOwnerSession("toolchain fixtures"),
	superuser: pgSuperuserSession("toolchain fixtures superuser")
}

/** The fixture's runner services: the testing package's cluster; the runner gives the closure hashes. */
export const fixtureServices = pgClusterLayer(fixtureCluster)

/** The services a property about the resources themselves runs their internals under, from its worker's need context. */
type Services = Context.Context<PgCluster | ModuleClosure | WorkerIndex | RunValues>

/** A need giving each case its worker's services, so a check can open templates and pools itself. */
export const services: Need<Services> = {
	key: "@bjornpagen/testing/resources fixture services",
	budget: plantedBudget,
	runNeeds: [],
	open: Effect.map(
		Effect.gen(function* () {
			const cluster = yield* required(PgCluster, "the fixture's runner config provides it")
			const closures = yield* ModuleClosure
			const worker = yield* WorkerIndex
			const runs = yield* RunValues
			return Context.make(PgCluster, cluster).pipe(
				Context.add(ModuleClosure, closures),
				Context.add(WorkerIndex, worker),
				Context.add(RunValues, runs)
			)
		}),
		Effect.succeed
	)
}

/** One statement as the cluster's owner in `database` on the worker's member, its rows as text. */
export const inDatabase = (
	database: TemplateDatabase,
	sql: string,
	params: ReadonlyArray<string>
): Effect.Effect<TextRows, NeedFailed, PgCluster> =>
	Effect.scoped(
		Effect.gen(function* () {
			const cluster = yield* PgCluster
			const session = yield* cluster.connect(database.member, database.name)
			return yield* run(session, sql, params)
		})
	)

/** Whether a database of `name` exists on the worker's member, as the owner's database sees it. */
export const exists = (database: TemplateDatabase): Effect.Effect<boolean, NeedFailed, PgCluster> =>
	Effect.scoped(
		Effect.gen(function* () {
			const cluster = yield* PgCluster
			const session = yield* cluster.connect(database.member, cluster.maintenance)
			const found = yield* single(
				session,
				"SELECT pg_catalog.count(*)::text FROM pg_catalog.pg_database WHERE datname = $1::name",
				[database.name]
			)
			return found === "1"
		})
	)

/**
 * A session of the bootstrap superuser in `database` on `member` over its socket that is no declared wait of this
 * process (a node-postgres client of the fixture's own, outside pg/session.ts): what it runs stands for another
 * process's work, of which this process's guard knows nothing. Each statement runs to its answer, or fails with what the
 * server said; the session ends with the scope.
 */
export const undeclaredSession = (
	member: PgMember,
	database: string
): Effect.Effect<(sql: string) => Effect.Effect<void, string>, never, Scope.Scope> =>
	Effect.map(
		Effect.acquireRelease(
			Effect.tap(
				Effect.sync(
					() =>
						new pg.Client({
							host: member.socket,
							port: member.port,
							user: bootstrapSuperuser(),
							database,
							application_name: "toolchain undeclared session"
						})
				),
				(client) => Effect.promise(() => client.connect())
			),
			(client) => Effect.promise(() => client.end())
		),
		(client) => (sql: string) =>
			Effect.asVoid(
				Effect.tryPromise({
					try: () => client.query(sql),
					catch: (cause) => (Error.isError(cause) ? cause.message : String(cause))
				})
			)
	)

/**
 * The deadlines the backend properties judge under (resources.test.ts statementWorkIsTheCases and the others over a
 * case's backends), and how many of them a statement's work lasts: long enough that a guard's readings, each asking the
 * case's servers what carries its backends' waits, take their answers into account at a machine's load.
 */
export const backendShapes: Gen<Readonly<{ deadline: number; deadlines: number }>> = map(
	int(0, 1),
	(step) => ({
		deadline: 1000 + 1000 * step,
		deadlines: 4
	})
)

/**
 * A statement that keeps its backend running on a CPU for `millis` milliseconds and then ends: a busy loop on
 * clock_timestamp, the stand-in for a statement whose work is long (a large install's, a scan), where pg_sleep spends
 * nothing and is no work.
 */
export const busyFor = (millis: number): string =>
	`DO $$ DECLARE stop timestamptz := pg_catalog.clock_timestamp() + ${String(millis)} * interval '1 millisecond'; BEGIN WHILE pg_catalog.clock_timestamp() < stop LOOP END LOOP; END $$`

/**
 * How long resources.test.ts anOutsideSessionEndsWithItsScope's outside session works where it is active as its scope
 * closes, in ms: a minute, long past the scope's close, so a session left to end only once its input closed is still in
 * the clone when the property counts. A test's own time, no limit.
 */
const OUTSIDE_BUSY_MILLIS = 60_000

/**
 * The states of pg_stat_activity an outside session (outsideSession) stands in as its scope closes, every state a
 * psql's backend reaches: idle; active, a statement working (busyFor); idle in a transaction; and idle in one a
 * statement's error aborted. PostgreSQL's two others are no psql's: `fastpath function call` is libpq's fast-path
 * interface, which psql never calls, and `disabled` a backend's under track_activities off, which no member sets.
 */
const OUTSIDE_STATES = dictionary([
	"idle",
	"active",
	"idle in transaction",
	"idle in transaction (aborted)"
])

/** A state an outside session stands in as its scope closes (OUTSIDE_STATES). */
type OutsideState = (typeof OUTSIDE_STATES)[number]

/** Each state an outside session stands in as its scope closes (OUTSIDE_STATES). */
export const outsideStates: Gen<OutsideState> = word(OUTSIDE_STATES)

/** The statements an outside session is handed to stand in each state (OUTSIDE_STATES), in order. */
export const statementsInto: Readonly<Record<OutsideState, ReadonlyArray<string>>> = {
	idle: [],
	active: [busyFor(OUTSIDE_BUSY_MILLIS)],
	"idle in transaction": ["BEGIN"],
	"idle in transaction (aborted)": ["BEGIN", "SELECT pg_catalog.int4div(1, 0)"]
}

/**
 * How long resources.test.ts carriedFromItsNaming's holder works, in ms, before the property cancels it once it has read the work: long
 * past any setup the case's load can delay, so the holder still works when the work is read. A test's own time, no
 * limit.
 */
export const HOLDER_BUSY_MILLIS = 600_000

/**
 * A stall window of an hour, in ms, which windowStandingAfter (resources.test.ts
 * aProcessLeavingOrFirstCountedMovesItsWindow) judges a case's first window under at two of them past its work's
 * beginning: whole whatever its processes waited on a runqueue, and moved by no CPU they spent in the few seconds the
 * property takes (progressOver: 3.6 s), so a process first counted or leaving moves it alone.
 */
const AN_HOUR = 3_600_000

/** Where `work`'s first window (`window`) stands, read again and judged at two stall windows of an hour past its beginning. */
export const windowStandingAfter = (
	work: TreeWork,
	window: StallWindow
): Effect.Effect<Standing["kind"]> =>
	Effect.map(
		work.refresh,
		() =>
			standingOf({
				began: work.began,
				window,
				now: readingOf(work, work.effort(), work.began.wall + 2 * AN_HOUR),
				bound: deadlineBound(AN_HOUR)
			}).kind
	)

/**
 * A backend's own CPU so far, its user and system time off /proc/<pid>/stat (at 100 ticks a second), in ms: what a
 * property reads of a carrier beside the work that counts it.
 */
export const backendCpuOf = (pid: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const stat = yield* Effect.orDie(fs.readFileString(`/proc/${pid}/stat`))
		const closing = Option.getOrElse(Str.lastIndexOf(")")(stat), () => 0)
		const fields = Str.split(" ")(Str.slice(closing + 2)(stat))
		return (Number(Arr.getUnsafe(fields, 11)) + Number(Arr.getUnsafe(fields, 12))) * 10
	})

/**
 * A session of the member's bootstrap superuser in `database` over its socket, in a psql the scope starts now and ends
 * with it: another process's session, as a sibling case's or another run's is, by construction. Its psql runs in a
 * transient unit of the account's manager (`systemd-run --pipe`), its standard input the pipe this process writes,
 * so it is no descendant of this process and its backend no work's of this process (runner/backends.ts), whenever any
 * work began; a psql started as this process's child was the work's own when the work began within a clock tick of its
 * start (runner/work.ts descendantsOf), and its busy backend spent the case's budget (siblingWorkIsNoCases and
 * lockedByAnIdleHolderIsHung under the toolchain merge's gate, 2026-11-26: "spent" where they stalled). It is handed out
 * once its backend has named itself (pg_backend_pid, the first line its psql prints), and runs each statement it is
 * handed, in order, its answers read and dropped. Its session ends with the scope whatever it is running
 * (outsideEnded), so it is its case's: a psql that ended only once its input closed ran its statement on past its
 * case, siblingWorkIsNoCases's forty deadlines' work after the case was judged, and held its clone through the clone's
 * drop and the run's collection, whose forced drop the owner may not end a superuser's session by ("permission denied
 * to terminate process", 2026-12-08: every resources.test.ts run's collection after it refused).
 */
export const outsideSession = (member: PgMember, database: string) =>
	Effect.gen(function* () {
		const cluster = yield* PgCluster
		const bin = yield* Effect.mapError(
			serverBin({ cluster: member.name, doing: "an outside session" }),
			(failure) => NeedFailed.make({ need: "pg", message: failure.message })
		)
		const handle = yield* ChildProcess.make(
			"systemd-run",
			[
				"--user",
				"--quiet",
				"--pipe",
				"--collect",
				"--",
				`${bin}/psql`,
				"-X",
				"-q",
				"-A",
				"-t",
				"-h",
				member.socket,
				"-p",
				`${member.port}`,
				"-U",
				bootstrapSuperuser(),
				"-d",
				database
			],
			{ stdin: "pipe", stdout: "pipe", stderr: "ignore" }
		)
		const named = yield* Deferred.make<string, NeedFailed>()
		yield* handle.stdout.pipe(
			Stream.decodeText,
			Stream.splitLines,
			Stream.runForEach((line) => Deferred.succeed(named, line)),
			Effect.ignore,
			Effect.andThen(
				Deferred.fail(
					named,
					NeedFailed.make({
						need: "pg",
						message: `an outside session in ${database} on ${member.name} ended before its backend named itself`
					})
				)
			),
			Effect.forkScoped
		)
		const statements = yield* Queue.unbounded<string, Cause.Done>()
		yield* Stream.fromQueue(statements).pipe(
			Stream.encodeText,
			Stream.run(handle.stdin),
			Effect.ignore,
			Effect.forkScoped
		)
		yield* Queue.offer(statements, "SELECT pg_catalog.pg_backend_pid();\n")
		const backend = yield* Deferred.await(named)
		yield* Effect.addFinalizer(() => outsideEnded(cluster, member, backend, statements, handle))
		return (sql: string) => Effect.asVoid(Queue.offer(statements, `${sql};\n`))
	})

/**
 * How long an outside session's end waits for its backend to exit once terminated (pg_terminate_backend's timeout):
 * the case deadline, as a drop waits for a terminated walsender (resources/cluster.ts walsenderExitWait).
 *
 * @limitKind derived
 * @owner the testing library's resource fixtures (resources.fixtures.ts outsideEnded)
 * @unit milliseconds
 * @scope one outside session's backend's exit, waited for once as its scope closes
 * @derivation the session's end is its case's teardown, which the case deadline bounds, so a backend that outlives a
 *   whole deadline after its termination has hung
 * @from {@link runnerLimits}
 */
const outsideExitWait = runnerLimits.deadline

/**
 * The end of an outside session (outsideSession) whose backend is `backend`, the pid it named itself by: that backend
 * terminated and its exit waited for (pg_terminate_backend, outsideExitWait), from the bootstrap superuser's session in
 * the cluster's maintenance database, so whatever statement it is running ends now; then its input ended and its
 * psql's exit awaited (`systemd-run --pipe` waits for its unit's process), so no session of it is left once the scope
 * has closed.
 */
const outsideEnded = (
	cluster: Context.Service.Shape<typeof PgCluster>,
	member: PgMember,
	backend: string,
	statements: Queue.Queue<string, Cause.Done>,
	handle: ChildProcessSpawner.ChildProcessHandle
) =>
	cluster.superuser(member, cluster.maintenance).pipe(
		Effect.flatMap((superuser) =>
			run(superuser, "SELECT pg_catalog.pg_terminate_backend($1::int4, $2::int8)::text", [
				backend,
				`${outsideExitWait}`
			])
		),
		Effect.scoped,
		Effect.ignore,
		Effect.andThen(Effect.andThen(Queue.end(statements), Effect.ignore(handle.exitCode)))
	)

/**
 * Drops every claim of the templates under `prefix` on `member` (pg/settle.ts templateClaimsTable), as collection drops
 * the claims of a checkout that no longer exists: a case's templates are then kept by their use alone, or dropped.
 */
export const claimsGone = (
	member: PgMember,
	prefix: string
): Effect.Effect<void, NeedFailed, PgCluster> =>
	Effect.scoped(
		Effect.gen(function* () {
			const cluster = yield* PgCluster
			const session = yield* cluster.connect(member, cluster.maintenance)
			yield* run(
				session,
				`DELETE FROM public.${templateClaimsTable} WHERE pg_catalog.starts_with(template, $1)`,
				[`${prefix}tpl_`]
			)
		})
	)

/**
 * `template` (a database name) claimed on `member` by `checkout` alone, as a run of that checkout claims what it opens:
 * every other claim of it dropped, its own made.
 */
export const claimedBy = (
	member: PgMember,
	template: string,
	checkout: string
): Effect.Effect<void, NeedFailed, PgCluster> =>
	Effect.scoped(
		Effect.gen(function* () {
			const cluster = yield* PgCluster
			const session = yield* cluster.connect(member, cluster.maintenance)
			yield* run(session, `DELETE FROM public.${templateClaimsTable} WHERE template = $1`, [
				template
			])
			yield* run(
				session,
				`INSERT INTO public.${templateClaimsTable} (template, checkout, runner, logical) VALUES ($1, $2, '.', 'a checkout of its own')`,
				[template, checkout]
			)
		})
	)

/**
 * Drops a template the properties built for one case, as collection would: no longer a template, then gone. One that is
 * gone already is left gone: a worker that reached the member since (template.ts memberSettled) has dropped a template
 * its runner's code no longer opens.
 */
export const dropTemplate = (
	database: TemplateDatabase
): Effect.Effect<void, NeedFailed, PgCluster> =>
	Effect.scoped(
		Effect.gen(function* () {
			const cluster = yield* PgCluster
			const session = yield* cluster.connect(database.member, cluster.maintenance)
			const stands = yield* single(
				session,
				"SELECT pg_catalog.count(*)::text FROM pg_catalog.pg_database WHERE datname = $1::name",
				[database.name]
			)
			if (stands !== "1") {
				return
			}
			yield* run(session, `ALTER DATABASE ${quoteIdent(database.name)} IS_TEMPLATE false`, [])
			yield* run(session, `DROP DATABASE IF EXISTS ${quoteIdent(database.name)} WITH (FORCE)`, [])
		})
	)

/** Runs `statements` in the template being built, as the cluster's owner, one after another. */
const building =
	(statements: ReadonlyArray<string>) =>
	(built: TemplateDatabase): Effect.Effect<void, NeedFailed, Scope.Scope> =>
		Effect.gen(function* () {
			const cluster = yield* required(PgCluster, "the fixture's runner config provides it")
			const session = yield* cluster.connect(built.member, built.name)
			yield* Effect.forEach(statements, (statement) => run(session, statement, []), {
				discard: true
			})
		})

/** The marks table: tokens and values, one row a mark. */
const marksTable = "CREATE TABLE public.marks (token text NOT NULL, value int4 NOT NULL)"

/** The marks template's database settings, which CREATE DATABASE does not copy: one a literal, one a list of names. */
const marksSettings = [
	"DO $$ BEGIN EXECUTE pg_catalog.format('ALTER DATABASE %I SET default_transaction_isolation = %L', pg_catalog.current_database(), 'serializable'); END $$",
	"DO $$ BEGIN EXECUTE pg_catalog.format('ALTER DATABASE %I SET search_path = \"$user\", public, pg_catalog', pg_catalog.current_database()); END $$"
] as const

/** TEMPORARY taken from PUBLIC, the first of the marks template's privileges. */
const temporaryRevoked =
	"DO $$ BEGIN EXECUTE pg_catalog.format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', pg_catalog.current_database()); END $$"

/**
 * The statements of the marks template: a table of tokens and values holding one seed row, and what CREATE DATABASE
 * does not copy, so every clone must get it again: the database's own settings (marksSettings) and privileges
 * (TEMPORARY taken from PUBLIC and given to pg_monitor).
 */
const marksSchema = [
	marksTable,
	"INSERT INTO public.marks VALUES ('seed', 0)",
	...marksSettings,
	temporaryRevoked,
	"DO $$ BEGIN EXECUTE pg_catalog.format('GRANT TEMPORARY ON DATABASE %I TO pg_monitor', pg_catalog.current_database()); END $$"
] as const

/** A template whose clones each hold one seed mark: what a fresh clone must hold, and nothing a case before wrote. */
export const marksTemplate = Template.database({
	declaredIn: import.meta,
	name: "marks",
	content: { statements: marksSchema },
	from: Template.cluster,
	budget: plantedBudget,
	build: building(marksSchema)
})

/**
 * A template built from `origin` (not the cluster's base), whose identity is `token`, unique to the case that declares
 * it, so the case builds it: one table more, and nothing of the settings or privileges its origin's build gave its
 * database, which it must keep.
 */
export const derivedTemplate = (origin: DatabaseTemplate, token: string) =>
	Template.database({
		declaredIn: import.meta,
		name: `derived ${token}`,
		content: { token },
		from: origin,
		budget: plantedBudget,
		build: building(["CREATE TABLE public.derived (value int4 NOT NULL)"])
	})

/**
 * A case of the fresh-locale property: a locale the member has (the `pick`-th, modulo their count, of its libc
 * collations of a UTF-8 codeset) or a name no system has (`zz` letters, a territory and a UTF-8 codeset), and two texts
 * of letters in both cases, a hyphen, a space and an accented letter, which a locale may order unlike their code points.
 */
type LocaleCase = Readonly<{
	known: boolean
	pick: number
	unknown: string
	left: string
	right: string
}>

const localeText = string(characterOf(["a", "A", "b", "B", "-", " ", "é"]), { min: 0, max: 4 })

/** The cases of the fresh-locale property (LocaleCase). */
export const localeCases: Gen<LocaleCase> = (source) => ({
	known: boolean(source),
	pick: int(0, 999)(source),
	unknown: `zz${string(characterOf(["q", "x", "z"]), { min: 1, max: 3 })(source)}_ZZ.UTF-8`,
	left: localeText(source),
	right: localeText(source)
})

/** The member's libc collations of a UTF-8 codeset, each its name and its locale, in locale order. */
export const UTF8_COLLATIONS =
	"SELECT c.collname::text, c.collcollate FROM pg_catalog.pg_collation AS c WHERE c.collprovider = 'c' AND c.collcollate ~* 'utf-?8$' ORDER BY c.collcollate, c.collname"

/** A template of nothing built from template0 in `locale`, whose identity is `token`, unique to the case that declares it. */
export const freshTemplate = (locale: string, token: string) =>
	Template.database({
		declaredIn: import.meta,
		name: `fresh ${token}`,
		content: { token },
		from: Template.fresh(locale),
		budget: plantedBudget,
		build: building([])
	})

/** A template of one table whose identity is `token`, unique to the case that declares it, built by `build`. */
export const tokenTemplate = (
	token: string,
	build: (target: TemplateDatabase) => Effect.Effect<void, NeedFailed, Scope.Scope>
) =>
	Template.database({
		declaredIn: import.meta,
		name: `token ${token}`,
		content: { token },
		from: Template.cluster,
		budget: plantedBudget,
		build
	})

/**
 * The states of a database's privileges a replay writes apart (template.ts replayOf), which resources.test.ts
 * derivedKeepsItsOrigin's origin stands in: never set, its datacl null, whose defaults it writes nothing of; set, each
 * privilege given again once all are taken; and set with a grant option, a privilege given WITH GRANT OPTION.
 */
const ORIGIN_PRIVILEGES = dictionary(["default", "granted", "granted with grant option"])

/** A state of an origin's privileges (ORIGIN_PRIVILEGES). */
type OriginPrivileges = (typeof ORIGIN_PRIVILEGES)[number]

/** Each state of an origin's privileges (ORIGIN_PRIVILEGES). */
export const originPrivileges: Gen<OriginPrivileges> = word(ORIGIN_PRIVILEGES)

/**
 * The statements that leave a database's privileges in each state (ORIGIN_PRIVILEGES): TEMPORARY taken from PUBLIC and
 * given to pg_monitor, with its grant option or without.
 */
const privilegesInto: Readonly<Record<OriginPrivileges, ReadonlyArray<string>>> = {
	default: [],
	granted: [
		temporaryRevoked,
		"DO $$ BEGIN EXECUTE pg_catalog.format('GRANT TEMPORARY ON DATABASE %I TO pg_monitor', pg_catalog.current_database()); END $$"
	],
	"granted with grant option": [
		temporaryRevoked,
		"DO $$ BEGIN EXECUTE pg_catalog.format('GRANT TEMPORARY ON DATABASE %I TO pg_monitor WITH GRANT OPTION', pg_catalog.current_database()); END $$"
	]
}

/**
 * A template of the marks table and the marks template's settings (marksSettings), its privileges in the state
 * `privileges` names (ORIGIN_PRIVILEGES), whose identity is `token`, unique to the case that declares it: an origin to
 * derive a template from (derivedTemplate).
 */
export const originTemplate = (privileges: OriginPrivileges, token: string) =>
	tokenTemplate(
		`origin ${privileges} ${token}`,
		building([marksTable, ...marksSettings, ...privilegesInto[privileges]])
	)

/**
 * A database's privileges and its own settings, as text, read where any session of its member reads them: its datacl,
 * and its database-wide pg_db_role_setting's settings (setrole 0) in their order, each null where it has none.
 */
export const privilegesAndSettingsOf =
	"SELECT d.datacl::text, pg_catalog.array_to_string(s.setconfig, ',') FROM pg_catalog.pg_database AS d LEFT JOIN pg_catalog.pg_db_role_setting AS s ON s.setdatabase = d.oid AND s.setrole = 0::oid WHERE d.datname = $1::name"

/** Which state of ORIGIN_PRIVILEGES the database named `$1` stands in, read where any session of its member reads it. */
export const privilegesStateOf =
	"SELECT CASE WHEN d.datacl IS NULL THEN 'default' WHEN pg_catalog.has_database_privilege('pg_monitor', d.oid, 'TEMPORARY WITH GRANT OPTION') THEN 'granted with grant option' ELSE 'granted' END FROM pg_catalog.pg_database AS d WHERE d.datname = $1::name"

/**
 * The settings resources.test.ts roleSettingCloned gives a role in a template's database, by how a replay writes each
 * (template.ts settingOf): every list of quoted names (listQuoted) a role may set in one database, which it writes
 * element by element, the other three the server's alone (shared_preload_libraries and unix_socket_directories set at
 * its start, oauth_validator_libraries in its configuration: postgres --describe-config, PostgreSQL 19); and
 * application_name, a setting of one text, which it writes whole, as it writes every setting that is no list.
 */
const ROLE_SETTINGS = dictionary([
	"search_path",
	"temp_tablespaces",
	"local_preload_libraries",
	"session_preload_libraries",
	"output_plugin_libraries",
	"application_name"
])

/** The bytes of a name, past which PostgreSQL truncates an identifier: NAMEDATALEN, 64, less its terminator. */
export const NAME_BYTES = 63

/**
 * A case of roleSettingCloned: a setting (ROLE_SETTINGS) and the texts it is set to, one to three elements of a list
 * and one text of application_name, each of up to 70 characters among a name's letters and digit, a space, a quote of
 * either kind, a comma and a dollar sign, all of one byte, so an element may be empty, need quoting, or run past the
 * bytes of a name (NAME_BYTES).
 */
type RoleSettingCase = Readonly<{
	setting: (typeof ROLE_SETTINGS)[number]
	elements: ReadonlyArray<string>
}>

/** An element a role's setting is set to (RoleSettingCase). */
const settingElement = string(characterOf(["a", "Z", "0", " ", '"', "'", ",", "$"]), {
	min: 0,
	max: 70
})

/** The cases of roleSettingCloned (RoleSettingCase). */
export const roleSettingCases: Gen<RoleSettingCase> = map(
	followed(word(ROLE_SETTINGS), (setting) =>
		array(settingElement, { min: 1, max: setting === "application_name" ? 1 : 3 })
	),
	([setting, elements]) => ({ setting, elements })
)

/** `spec`'s cluster as a program outside any worker builds it: worker 0 of 1, on the platform's services. */
const builtAlone = (spec: PgClusterSpec): Layer.Layer<PgCluster> =>
	Layer.provide(
		pgClusterLayer(spec),
		Layer.mergeAll(NodeServices.layer, Layer.succeed(WorkerIndex, { index: 0, workers: 1 }))
	)

/** The cluster of the fixture's members under a prefix of a case's own, so a case's collection sees only its own. */
export const ownCluster = (prefix: string): Layer.Layer<PgCluster> =>
	builtAlone({ ...fixtureCluster, prefix: DatabasePrefix(prefix) })

/**
 * A runner config whose services are `cluster`, as a package's test.config.ts states its own: what a run's
 * collection, and a program outside any property (resources/layer.ts Resources.layer), build their cluster from. No
 * run of it is judged, so its budget is none a run spends.
 */
const runnerOf = (cluster: Layer.Layer<PgCluster>): RunnerConfig =>
	defineRunner({
		budget: { run: UNRUN_BUDGET, modules: UNRUN_BUDGET },
		include: [],
		smallStack: [],
		conditions: [],
		environment: [],
		layer: cluster,
		mutation: noMutation
	})

/** A runner config whose services are the fixture's cluster under `prefix` (ownCluster, runnerOf). */
export const ownRunner = (prefix: string): RunnerConfig => runnerOf(ownCluster(prefix))

/**
 * A runner config whose services are a case's own cluster `cluster` (pg/settle.fixtures.ts runClusterOf), its sessions
 * the fixture's (runnerOf): the family it reaches is the one the environment of the process that builds it names
 * (pg/family.ts checkoutHere, homesHere; pg/settle.fixtures.ts reaching).
 */
export const caseRunner = (cluster: LocalCluster<WorkerSizing>): RunnerConfig =>
	runnerOf(builtAlone({ ...fixtureCluster, cluster }))

/** The runs a list of takers forms: each taker alone, but consecutive takers marked together run at once. */
export const runsOf = (together: ReadonlyArray<boolean>): ReadonlyArray<ReadonlyArray<boolean>> => {
	const none: ReadonlyArray<ReadonlyArray<boolean>> = []
	return Arr.reduce(together, none, (runs, at) => {
		const last = Arr.last(runs)
		return at && Option.exists(last, (group) => Arr.every(group, (b) => b))
			? [...Arr.dropRight(runs, 1), [...Option.getOrElse(last, () => []), at]]
			: [...runs, [at]]
	})
}

/** The name of a template a property found by its comment, as the fixture drops it. */
export const templateNameOf = databaseNameOf

/**
 * `script` (an ES module's text) run with `args` by a Node process of its own that no guard watches (runner/observe.ts
 * unwatched: Node's spawn as it was before the guard wrapped it), its work on `path`. What another process wrote is no
 * data of the reader's own, so a template's build that reads it makes a keyable read (runner/observe.ts), as a build
 * reads a repository's file; what the case's own process wrote is its own data, which no key holds.
 */
const ranElsewhere = (
	script: string,
	args: ReadonlyArray<string>,
	path: string
): Effect.Effect<void, NeedFailed> =>
	Effect.callback<void, NeedFailed>((resume) => {
		const child = unwatched.spawn(
			process.execPath,
			["--input-type=module", "-e", script, ...args],
			{
				stdio: "ignore"
			}
		)
		child.once("error", (failure) =>
			resume(Effect.fail(NeedFailed.make({ need: path, message: failure.message })))
		)
		child.once("exit", (code) =>
			resume(
				code === 0
					? Effect.void
					: Effect.fail(
							NeedFailed.make({ need: path, message: `its writer exited ${String(code)}` })
						)
			)
		)
	})

/** `text` written at `file` by a process of its own (ranElsewhere), its directory made. */
export const writtenElsewhere = (file: string, text: string) =>
	ranElsewhere(
		'import { mkdirSync, writeFileSync } from "node:fs"; import { dirname } from "node:path"; const [file, text] = process.argv.slice(1); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text)',
		[file, text],
		file
	)

/** `path` and everything under it removed by a process of its own (ranElsewhere). */
export const removedElsewhere = (path: string) =>
	ranElsewhere(
		'import { rmSync } from "node:fs"; rmSync(process.argv[1], { recursive: true, force: true })',
		[path],
		path
	)

/** This module's URL: a module whose closure differs from a test module's that imports it, so its hash is another. */
export const fixturesModule = import.meta.url

/**
 * A session of the member's bootstrap superuser (the account) in `database`, over the member's socket (psql, its
 * standard input held open), for the enclosing scope: a session the owner cannot end, which pg_signal_backend never
 * lets it terminate, so the owner's DROP DATABASE of the database is refused while it lasts, the collection's WITH
 * (FORCE) too, as a drop is refused when a session it waits for has not left in time (an autovacuum worker under load).
 */
export const superuserSessionIn = (database: TemplateDatabase) =>
	Effect.gen(function* () {
		const bin = yield* Effect.mapError(
			serverBin({ cluster: database.member.name, doing: "a superuser's session" }),
			(failure) => NeedFailed.make({ need: "pg", message: failure.message })
		)
		yield* ChildProcess.make(
			`${bin}/psql`,
			[
				"-X",
				"-q",
				"-h",
				database.member.socket,
				"-p",
				`${database.member.port}`,
				"-U",
				bootstrapSuperuser(),
				"-d",
				database.name
			],
			{ stdin: "pipe", stdout: "ignore", stderr: "ignore" }
		)
	})

/** How many sessions of the bootstrap superuser are in `database` now. */
export const superuserSessions = (
	database: TemplateDatabase
): Effect.Effect<number, NeedFailed, PgCluster> =>
	Effect.scoped(
		Effect.gen(function* () {
			const cluster = yield* PgCluster
			const session = yield* cluster.connect(database.member, cluster.maintenance)
			const found = yield* single(
				session,
				"SELECT pg_catalog.count(*)::text FROM pg_catalog.pg_stat_activity WHERE datname = $1::name AND usename = $2::name",
				[database.name, bootstrapSuperuser()]
			)
			return Number(found)
		})
	)

/**
 * Twelve hex digits the server draws, a random UUID's first twelve, every one of them random: a name no other run
 * takes.
 */
export const freshHex =
	"SELECT pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 12)"

/**
 * How many sessions wait, ungranted, on an advisory lock the asking session holds: what the server states of a session
 * queued behind it, which a wait a process declares around a lock it is granted at once never shows.
 */
export const behindItsAdvisoryLocks = Arr.join(
	[
		"SELECT count(*)::text",
		"FROM pg_catalog.pg_locks held",
		"JOIN pg_catalog.pg_locks asked",
		"\tON asked.locktype = held.locktype AND asked.database = held.database AND asked.classid = held.classid",
		"\tAND asked.objid = held.objid AND asked.objsubid = held.objsubid",
		"WHERE held.locktype = 'advisory' AND held.pid = pg_catalog.pg_backend_pid() AND held.granted AND NOT asked.granted"
	],
	"\n"
)

/**
 * What changes between two opens of a template whose build reads a file: nothing; the file rewritten with the text it
 * held; rewritten with another; or rewritten by another process while the first open's first build ran, after the build
 * read it.
 */
export const BUILD_READ_CHANGES = [
	"the file left as it was",
	"the file rewritten alike",
	"the file rewritten otherwise",
	"the file rewritten while its first build ran"
] as const

export type BuildReadChange = (typeof BUILD_READ_CHANGES)[number]

/**
 * Each change as a case makes it and what the specification says of it: the texts written over the file between the
 * opens, whether another process rewrites it while the first build runs, and whether the second open builds again.
 */
export const BUILD_READ_CASES: Readonly<
	Record<
		BuildReadChange,
		Readonly<{ rewrites: ReadonlyArray<string>; whileBuilt: boolean; builtAgain: boolean }>
	>
> = {
	"the file left as it was": { rewrites: [], whileBuilt: false, builtAgain: false },
	"the file rewritten alike": { rewrites: ["first"], whileBuilt: false, builtAgain: false },
	"the file rewritten otherwise": { rewrites: ["second"], whileBuilt: false, builtAgain: true },
	"the file rewritten while its first build ran": {
		rewrites: [],
		whileBuilt: true,
		builtAgain: false
	}
}

/**
 * What changes between a runner's open of a template built from another, whose build read a file, and the next worker
 * of the runner to reach the member, which opens neither: nothing; the closure of the module that declares them; the
 * file the origin's build read, rewritten otherwise; the origin's comment, rewritten as none a build keeps (a former
 * version's); or the closure, under a worker that serves a mutant.
 */
export const REACH_CHANGES = [
	"the code and the file as they were",
	"the declaring module's closure moved",
	"the file its origin's build read rewritten otherwise",
	"its origin's comment none a build keeps",
	"the closure moved under a worker that serves a mutant"
] as const

export type ReachChange = (typeof REACH_CHANGES)[number]

/**
 * Each change as a case makes it and what the specification says of it: whether the reaching worker's closures are
 * another module's, whether the file is rewritten otherwise, whether the origin's comment is, whether the worker serves a
 * mutant, and whether the two templates stand once it has opened another.
 */
export const REACH_CASES: Readonly<
	Record<
		ReachChange,
		Readonly<{
			moved: boolean
			rewritten: boolean
			commented: boolean
			mutant: boolean
			stand: boolean
		}>
	>
> = {
	"the code and the file as they were": {
		moved: false,
		rewritten: false,
		commented: false,
		mutant: false,
		stand: true
	},
	"the declaring module's closure moved": {
		moved: true,
		rewritten: false,
		commented: false,
		mutant: false,
		stand: false
	},
	"the file its origin's build read rewritten otherwise": {
		moved: false,
		rewritten: true,
		commented: false,
		mutant: false,
		stand: false
	},
	"its origin's comment none a build keeps": {
		moved: false,
		rewritten: false,
		commented: true,
		mutant: false,
		stand: false
	},
	"the closure moved under a worker that serves a mutant": {
		moved: true,
		rewritten: false,
		commented: false,
		mutant: true,
		stand: true
	}
}

/** The comment of `database` rewritten as `comment`, on the owner's session in the member's own database. */
export const commented = (
	database: TemplateDatabase,
	comment: string
): Effect.Effect<void, NeedFailed, PgCluster> =>
	Effect.scoped(
		Effect.gen(function* () {
			const cluster = yield* PgCluster
			const session = yield* cluster.connect(database.member, cluster.maintenance)
			yield* run(
				session,
				`COMMENT ON DATABASE ${quoteIdent(database.name)} IS ${quoteLiteral(comment)}`,
				[]
			)
		})
	)
