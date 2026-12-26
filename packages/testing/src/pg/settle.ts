import { totalmem } from "node:os"
import { regex } from "arkregex"
import {
	Array as Arr,
	Config,
	Effect,
	FileSystem,
	Option,
	Record as Rec,
	Redacted,
	Result,
	type Scope,
	String as Str
} from "effect"
import { ChildProcess, type ChildProcessSpawner } from "effect/process"
import { familiesCollected, settleNameOf } from "#pg/collect.ts"
import {
	darwinCaFile,
	darwinSocketOf,
	darwinTlsReady,
	darwinWithSettleLock,
	isDarwin
} from "#pg/darwin.ts"
import {
	type Checkout,
	type CheckoutFamily,
	checkoutRecorded,
	checkoutVariable,
	familyOf,
	type Homes,
	foreignListeners,
	imagesOf,
	memberNames,
	portsClaimed,
	portClaimed,
	portMoved,
	portsHeld,
	sliceOf,
	stateOf,
	familiesAt,
	stateWidth,
	unitOf,
	widthRecorded
} from "#pg/family.ts"
import { familyHeld, type HeldFamily, leaseRestarted, leaseStarted } from "#pg/hold.ts"
import {
	adminSql,
	bootstrapSuperuser,
	ClusterFailed,
	failed,
	freshPassword,
	serverBin,
	type SocketAt,
	type Step,
	succeeded,
	unitAwaited,
	unrelatedCa
} from "#pg/server.ts"
import {
	fixedSettings,
	membersOf,
	type Setting,
	settingLine,
	settingText,
	shareOf,
	sizedSettings
} from "#pg/settings.ts"
import { factsOf, type LocalCluster } from "#pg/spec.ts"
import { testWorkers } from "#workers.ts"

/**
 * A repository's cluster at a checkout (family.ts CheckoutFamily) as units of the workbench's PostgreSQL
 * (~/Documents/beefy-workspace/workbench/parts/postgres): member i of a family is the unit `postgres@<family>-<i>`,
 * which systemd makes on its first start (initdb, trust for the account) and runs, its data and its socket the unit's,
 * until its settle points it at its family's hba file and ident map (hbaOf, identOf).
 * Nothing here makes, starts or stops a server by its own programs: a member's settle (memberSettled, its unit's
 * `toolchain-pg settle <index>`) starts the member by its lease (hold.ts leaseStarted) and gives it what the spec
 * states, by ALTER SYSTEM and the bootstrap superuser's statements, restarting the unit only when a setting it changed
 * waits for one. `toolchain-pg settle` (settled) settles the family's state and its first member; a run's worker holds
 * its family (hold.ts familyHeld) and brings up the member it reaches on its first need (memberBroughtUp), and no
 * other, so a family runs the members its live holders reached, and none once the last of them has ended. A read
 * (memberRead) starts nothing, and refuses a member that is not as its spec states, naming the command.
 */

/** The platform a cluster's settling and reading run on: its processes and its files. */
export type Platform = ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem

/**
 * How a client verifies a member's server: over its socket alone (`socket`), or over verify-full TLS at localhost,
 * `ca` being the PEM text of the CA that signed the server's certificate and `caFile` its path, as the workbench's
 * PostgreSQL part installs it, and `wrongCa` the PEM text of a CA that signed nothing the server presents, for the
 * checks that must refuse a server they cannot verify.
 */
export type MemberTls =
	| Readonly<{ kind: "socket" }>
	| Readonly<{ kind: "tls"; ca: string; caFile: string; wrongCa: string }>

/**
 * A member as its clients reach it: its name (its unit's instance, `<unit>-<i>`), its socket directory (the unit's
 * runtime directory) and the port its socket file and, over TLS, its TCP listener at localhost are named by, the owner
 * role and its password (and the file that holds it, for a script's PGPASSFILE), and how a client verifies it.
 */
export type PgMember = Readonly<{
	name: string
	socket: string
	port: number
	owner: string
	password: Redacted.Redacted
	passwordFile: string
	tls: MemberTls
}>

/**
 * The variable that names the file of the CA the workbench's PostgreSQL part signs its servers' certificates with,
 * which every verify-full client of a member reads.
 */
export const caVariable = "PGSSLROOTCERT"

/** A member's socket directory, its unit's runtime directory: `$XDG_RUNTIME_DIR/postgresql-<name>`. */
const socketOf = (name: string): Effect.Effect<string, ClusterFailed> =>
	isDarwin
		? Effect.succeed(darwinSocketOf(name))
		: Effect.mapBoth(Config.String("XDG_RUNTIME_DIR"), {
				onFailure: () =>
					ClusterFailed.make({
						cluster: name,
						message:
							"XDG_RUNTIME_DIR is unset: a member's socket is in its unit's runtime directory"
					}),
				onSuccess: (runtime) => `${runtime}/postgresql-${name}`
			})

/**
 * The files a family's state holds (family.ts stateOf, `<statesHome>/<family>`, beside no server's data): its owner's
 * password, its hba file (each member's hba_file), its ident map (each member's ident_file) and its unrelated CA,
 * beside the checkout it records.
 */
const stateFiles = (state: string) => ({
	password: `${state}/owner.password`,
	hba: `${state}/pg_hba.conf`,
	ident: `${state}/pg_ident.conf`,
	wrongCa: `${state}/wrong-ca.crt`
})

/** A socket file's name: PostgreSQL's `.s.PGSQL.<port>`. */
const socketFile = regex("^\\.s\\.PGSQL\\.([0-9]{1,5})$")

/**
 * The member at `name` as its socket directory holds it now: the port its socket file is named by, which the unit's
 * server listens on (5432, PostgreSQL's default, until settle gives it its spec's).
 */
const socketNow = (
	name: string,
	step: Step
): Effect.Effect<SocketAt, ClusterFailed, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const socket = yield* socketOf(name)
		const listed = yield* Effect.mapError(fs.readDirectory(socket), (error) =>
			failed(
				step,
				`${socket}: ${error.message}: is ${unitOf(name)} running? \`toolchain-pg settle\` starts it`
			)
		)
		const ports = Arr.getSomes(
			Arr.map(listed, (entry) =>
				Option.map(Option.fromNullishOr(socketFile.exec(entry)), ([, port]) => Number(port))
			)
		)
		const port = yield* Arr.head(ports).pipe(
			Effect.fromOption,
			Effect.mapError(() => failed(step, `${socket} holds no socket: is ${unitOf(name)} running?`))
		)
		const at: SocketAt = { socket, port }
		return at
	})

/** An identifier quoted for SQL. */
const ident = (name: string): string => `"${Str.replaceAll('"', '""')(name)}"`

/** A text quoted as an SQL literal. */
const literal = (text: string): string => `'${Str.replaceAll("'", "''")(text)}'`

/**
 * The name of the ident map every member's hba file signs in over its socket by (identOf): the account, as every role.
 */
export const identMap = "owner"

/**
 * What the ident map every member reads holds (its ident_file): the account this process runs as (server.ts
 * bootstrapSuperuser), the unit's and so the server's, mapped to every role (PostgreSQL's `all`), and no other OS user
 * to any. The kernel names a socket's peer (peer authentication, SO_PEERCRED), so the account signs in over a member's
 * socket as any role with no secret, and a process of any other account is refused whatever role it asks for.
 */
const identOf = (): string =>
	Arr.join(
		[
			"# A local cluster of the toolchain's (@bjornpagen/testing/pg, settle.ts), written by `toolchain-pg settle`.",
			`${identMap}   ${bootstrapSuperuser()}   all`,
			""
		],
		"\n"
	)

/**
 * What the hba file every member of `cluster` reads holds: over the socket, peer authentication through the ident map
 * (identOf), so the account signs in as any role and no other OS user as any; over TLS, every role by SCRAM.
 */
const hbaOf = (cluster: LocalCluster): string =>
	Arr.join(
		[
			"# A local cluster of the toolchain's (@bjornpagen/testing/pg, settle.ts), written by `toolchain-pg settle`.",
			`local   all   all                    peer map=${identMap}`,
			...(cluster.network.kind === "tls"
				? [
						"hostssl all   all        127.0.0.1/32  scram-sha-256",
						"hostssl all   all        ::1/128       scram-sha-256"
					]
				: []),
			""
		],
		"\n"
	)

/**
 * PostgreSQL's port, which a member reached over its socket alone keeps: its socket file's name, in a directory of its
 * own.
 *
 * @limitKind published
 * @owner PostgreSQL 19.0
 * @unit port
 * @scope the port of a member whose network is its socket alone
 * @constraint configurable default
 * @source https://github.com/postgres/postgres/blob/REL_19_0/src/backend/utils/misc/guc_parameters.dat
 * @quote boot_val => 'DEF_PGPORT',
 * @verified 2026-11-21
 */
const defaultPort = 5432

/** The CA file the workbench's PostgreSQL part names (caVariable), for `step`. */
const caFileOf = (step: Step): Effect.Effect<string, ClusterFailed> =>
	Effect.mapError(Config.String(caVariable), () =>
		failed(
			step,
			`${caVariable} is unset: the workbench's PostgreSQL part names the CA its servers' certificates chain to`
		)
	)

/**
 * The settings a member of `family` at `port` holds exactly, on a server of `blockSize` bytes a page: every member's
 * (fixedSettings), its sizing's for the family's width over the machine's memory (sizedSettings: its members among
 * that many workers and its share of them), its hba file and ident map, and over TLS its port (its family's claim) and localhost's
 * listener, which its unit opts into by them (the workbench's postgres@ part listens on no network until a cluster's own
 * postgresql.auto.conf says so) and TLS on, which the part's included tls.conf gives every member, with the server
 * certificate its CA (caVariable) signed.
 */
const expectedSettings = (
	family: CheckoutFamily,
	port: number,
	files: Readonly<{ hba: string; ident: string }>,
	blockSize: number
): ReadonlyArray<Setting> => {
	const { cluster, width } = family
	const members = membersOf(cluster.sizing, width)
	return [
		...fixedSettings(cluster),
		...sizedSettings(cluster, members, shareOf(width, members), totalmem(), blockSize),
		["hba_file", files.hba],
		["ident_file", files.ident],
		...(cluster.network.kind === "tls"
			? ([
					["port", `${port}`],
					["listen_addresses", "localhost"],
					["ssl", "on"]
				] satisfies ReadonlyArray<Setting>)
			: [])
	]
}

/**
 * How a member departs from its spec, a setting at a time: one the spec states that the member holds otherwise
 * (`held`: what the spec states and what the member holds), or one ALTER SYSTEM wrote to the member's
 * postgresql.auto.conf that the spec does not state (`unstated`: what was written), left by a spec of before or by a
 * person. The spec is the whole of what ALTER SYSTEM holds for a member, so a settle resets an unstated one, and a run
 * refuses a member that holds either.
 */
type Drift =
	| Readonly<{ kind: "held"; name: string; expected: string; actual: string }>
	| Readonly<{ kind: "unstated"; name: string; written: string }>

/**
 * What the drift query prints of a setting, between bars: whether the row is pg_settings' value of a setting the spec
 * states (`held`) or postgresql.auto.conf's line of one it does not (`written`), the setting's name, and its value.
 */
const settingRow = regex("^(held|written)\\|([^|]+)\\|(.*)$")

/** A drift as a report states it. */
const driftText = (drift: Drift): string =>
	drift.kind === "held"
		? `${drift.name} ${drift.actual} where its spec states ${drift.expected}`
		: `${drift.name} ${drift.written} written by ALTER SYSTEM, which its spec does not state`

/**
 * How the member at `at` departs from `expected` (Drift): each setting of `expected` it holds otherwise, as pg_settings
 * states its value, and each setting its postgresql.auto.conf holds that `expected` does not name (pg_file_settings,
 * the lines of the configuration files as the server reads them, of the one in its data directory that ALTER SYSTEM
 * writes). A setting's name is matched without its case, as PostgreSQL matches it: ALTER SYSTEM writes TimeZone as
 * `timezone`.
 */
const differing = (
	bin: string,
	at: SocketAt,
	expected: ReadonlyArray<Setting>,
	step: Step
): Effect.Effect<ReadonlyArray<Drift>, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> => {
	const names = Arr.join(
		Arr.map(expected, ([name]) => literal(name)),
		", "
	)
	const lowered = Arr.join(
		Arr.map(expected, ([name]) => literal(Str.toLowerCase(name))),
		", "
	)
	return Effect.map(
		adminSql(
			bin,
			at,
			"postgres",
			[
				`SELECT 'held', name, setting FROM pg_catalog.pg_settings WHERE name IN (${names}) UNION ALL SELECT 'written', name, setting FROM pg_catalog.pg_file_settings WHERE sourcefile = pg_catalog.current_setting('data_directory') || '/postgresql.auto.conf' AND pg_catalog.lower(name) NOT IN (${lowered})`
			],
			{ ...step, doing: `${step.doing}: reading its settings` }
		),
		(lines) => {
			const rows = Arr.getSomes(
				Arr.map(lines, (line) =>
					Option.map(
						Option.fromNullishOr(settingRow.exec(line)),
						([, source = "", name = "", value = ""]) => ({ source, name, value })
					)
				)
			)
			const held = new Map(
				Arr.map(
					Arr.filter(rows, (row) => row.source === "held"),
					(row) => [row.name, row.value] as const
				)
			)
			return [
				...Arr.flatMap(expected, ([name, value]): ReadonlyArray<Drift> => {
					const actual = held.get(name) ?? "(absent)"
					const text = settingText(value)
					return actual === text ? [] : [{ kind: "held", name, expected: text, actual }]
				}),
				...Arr.map(
					Arr.filter(rows, (row) => row.source === "written"),
					(row): Drift => ({ kind: "unstated", name: row.name, written: row.value })
				)
			]
		}
	)
}

/** A setting's name as ALTER SYSTEM reads it: each part of a dotted name an identifier, quoted. */
const settingName = (name: string): string =>
	Arr.join(
		Arr.map(Str.split(".")(name), (part) => `"${Str.replaceAll('"', '""')(part)}"`),
		"."
	)

/** The statement that undoes `drift` (Drift): the spec's value set again, or an unstated setting reset. */
const undone = (drift: Drift, expected: ReadonlyArray<Setting>): string =>
	drift.kind === "held"
		? `ALTER SYSTEM SET ${Arr.findFirst(expected, ([named]) => named === drift.name).pipe(
				Option.getOrElse((): Setting => [drift.name, ""]),
				settingLine
			)}`
		: `ALTER SYSTEM RESET ${settingName(drift.name)}`

/** A member's server's page size, as it states it. */
const blockSizeOf = (bin: string, at: SocketAt, step: Step) =>
	Effect.flatMap(
		adminSql(bin, at, "postgres", ["SHOW block_size"], {
			...step,
			doing: `${step.doing}: reading its block size`
		}),
		(lines) =>
			Arr.head(lines).pipe(
				Option.map(Number),
				Option.filter(Number.isInteger),
				Effect.fromOption,
				Effect.mapError(() => failed(step, `SHOW block_size printed [${Arr.join(lines, "\n")}]`))
			)
	)

/** A file of a cluster's state written, this account's alone. */
const written = (step: Step, file: string, text: string) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.writeFileString(file, text).pipe(
			Effect.andThen(fs.chmod(file, 384)),
			Effect.mapError((error) => failed(step, `${file}: ${error.message}`))
		)
	)

/** A file of a cluster's state, if it holds one. */
const readIfThere = (file: string) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.readFileString(file).pipe(
			Effect.map((text) => Option.some(Str.trim(text))),
			Effect.orElseSucceed(() => Option.none<string>())
		)
	)

/**
 * The owner role with `password`, its grants, the template and its extensions, and the owner's own database with the
 * extension of each preloaded library that has one (PreloadedLibraryFacts), in the member at `at`, as the bootstrap
 * superuser makes them: each made where absent and given what every member's holds where present (the role its
 * attributes, password and grants, the template its owner and IS_TEMPLATE).
 */
/**
 * The table in the owner's database that records which runner of which checkout claims which template
 * (resources/template.ts claim, resources/collect.ts): made by settle, the one writer of a cluster's structure, owned by
 * the owner, whose sessions write it. A runner is the package whose runner config opened the template, so two runners of
 * one checkout (metis's [react-server] packages and its plain ones) each keep the digest they use, and neither's claim
 * supersedes the other's.
 */
export const templateClaimsTable = "toolchain_template_claims_by_runner"

/** The table claims were kept in before a claim named its runner (one a checkout), dropped where a member holds it. */
const claimsByCheckout = "toolchain_template_claims"

const owned = (cluster: LocalCluster, bin: string, at: SocketAt, password: string, step: Step) =>
	Effect.gen(function* () {
		const owner = ident(cluster.owner)
		const template = ident(cluster.template)
		const doing = (what: string): Step => ({ ...step, doing: `${step.doing}: ${what}` })
		const [held = ""] = yield* adminSql(
			bin,
			at,
			"postgres",
			[
				`SELECT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = ${literal(cluster.owner)}), EXISTS (SELECT FROM pg_catalog.pg_database WHERE datname = ${literal(cluster.template)}), EXISTS (SELECT FROM pg_catalog.pg_database WHERE datname = ${literal(cluster.owner)})`
			],
			doing("what it holds of its owner and template")
		)
		const [role, hasTemplate, database] = Arr.map(Str.split(held, "|"), (flag) => flag === "t")
		const attributes = `LOGIN CREATEDB CREATEROLE REPLICATION PASSWORD ${literal(password)}`
		yield* adminSql(
			bin,
			at,
			"postgres",
			[
				role ? `ALTER ROLE ${owner} ${attributes}` : `CREATE ROLE ${owner} ${attributes}`,
				...Arr.map(
					cluster.ownerParameters,
					(name) => `GRANT SET ON PARAMETER ${ident(name)} TO ${owner}`
				),
				`GRANT pg_read_all_stats TO ${owner} WITH ADMIN TRUE, INHERIT FALSE, SET TRUE`,
				`GRANT pg_signal_backend TO ${owner}`,
				...(hasTemplate === true
					? [
							`ALTER DATABASE ${template} OWNER TO ${owner}`,
							`ALTER DATABASE ${template} WITH IS_TEMPLATE true ALLOW_CONNECTIONS true`
						]
					: [
							`CREATE DATABASE ${template} OWNER ${owner} TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8' LOCALE 'C' IS_TEMPLATE true`
						])
			],
			doing("its owner and template")
		)
		yield* Arr.match(
			Arr.flatMap(cluster.extensions, ({ name, schema }) => [
				`CREATE SCHEMA IF NOT EXISTS ${ident(schema)} AUTHORIZATION ${owner}`,
				`CREATE EXTENSION IF NOT EXISTS ${ident(name)} SCHEMA ${ident(schema)}`
			]),
			{
				onEmpty: () => Effect.void,
				onNonEmpty: (statements) =>
					Effect.asVoid(
						adminSql(bin, at, cluster.template, statements, doing("its template's extensions"))
					)
			}
		)
		yield* adminSql(
			bin,
			at,
			"postgres",
			Arr.append(
				database === true ? [] : [`CREATE DATABASE ${owner} OWNER ${owner} TEMPLATE ${template}`],
				`ALTER DATABASE ${template} ALLOW_CONNECTIONS false`
			),
			doing("its owner's database")
		)
		yield* adminSql(
			bin,
			at,
			cluster.owner,
			[
				`DROP TABLE IF EXISTS public.${claimsByCheckout}`,
				`CREATE TABLE IF NOT EXISTS public.${templateClaimsTable} (template text NOT NULL, checkout text NOT NULL, runner text NOT NULL, logical text NOT NULL, claimed timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(), PRIMARY KEY (template, checkout, runner))`,
				`ALTER TABLE public.${templateClaimsTable} OWNER TO ${owner}`,
				...Arr.map(
					Arr.filter(cluster.preload, (library) => factsOf(library).extension),
					(library) => `CREATE EXTENSION IF NOT EXISTS ${ident(library)}`
				)
			],
			doing("its template claims and its preloaded libraries' extensions")
		)
	})

/**
 * The port of each of `family`'s members, member i's the i-th (`count` of them): over TLS, the ports its family claims
 * (family.ts portsClaimed: claimed at its first settle, from the spec's first port, and kept), and over its socket alone
 * PostgreSQL's default, a socket file's name in a directory of its own.
 */
const portsOf = (family: CheckoutFamily, count: number, step: Step) => {
	const { network } = family.cluster
	return network.kind === "tls"
		? portsClaimed(family, count, network.from, step)
		: Effect.succeed(Array.from({ length: count }, () => defaultPort))
}

/**
 * `state` with member `index`'s port held by nothing but the member's own unit: where a listener outside it holds the
 * member's claimed port (family.ts foreignListeners), the member moves to a fresh port (family.ts portMoved, from
 * `from`, the spec's first port) and the family's state is read again, so the member settles and starts at the port it
 * now claims and its family's other members keep theirs. A family's members listen only at the ports they claim, and a
 * claim is made only where no member claims and nothing listens, so another listener there took it outside the claims
 * (another repository's server, a test's family claiming in homes of its own, a listener a person started) while the
 * member was stopped: started there, the member's server would fail to bind it, or bind one loopback of two beside the
 * other listener, and nothing outside the harness may fail a property that needs the member (metis's
 * QTISVC-GRADE-lw postgres at 127.0.0.1:20977, grizzle's member 17's claim, 2026-12-11). The member's port setting
 * then differs from its spec's, which its settle writes and applies by the restart a fresh member's start takes.
 * Socket-only members listen at no TCP port.
 */
const portOwned = (
	family: CheckoutFamily,
	state: FamilyState,
	index: number,
	from: number,
	step: Step
): Effect.Effect<FamilyState, ClusterFailed, Platform> =>
	Effect.gen(function* () {
		const [name, port] = yield* memberIn(state, index, step)
		const others = yield* foreignListeners(unitOf(name), port, step)
		if (!Arr.isReadonlyArrayNonEmpty(others)) {
			return state
		}
		yield* portMoved(family, name, from, step)
		return yield* familyState(family, step)
	})

/**
 * Member `name`'s data directory in `data` (`<data>/<name>`) removed where it is a link that names nothing: a member in
 * memory whose files went with its unit's stop or with a restart of the machine, which the workbench's postgres@ unit
 * refuses to start bare rather than make it again as initdb leaves a cluster, its spec gone with its files
 * (~/Documents/beefy-workspace/workbench/parts/postgres/files/postgres-cluster). With the link gone the member's start
 * makes it again, and the settle gives it its spec. A data directory that holds a cluster, on disk or in memory, and
 * one that is not there are left as they are.
 */
const freedForgotten = (data: string, name: string, step: Step) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = `${data}/${name}`
		const linked = yield* Effect.isSuccess(fs.readLink(path))
		const named = yield* Effect.orElseSucceed(fs.exists(path), () => false)
		if (linked && !named) {
			yield* Effect.mapError(fs.remove(path), (error) =>
				failed(step, `${path}, a link to a freed member's data: ${error.message}`)
			)
		}
	})

/**
 * The file a throwaway member's folder holds once its settle started it, which the workbench's postgres@ unit reads as
 * the member stops: its files go with its unit, and where its folder holds its list of templates (cluster.ts
 * templatesListed) they are kept as an image of its family's (family.ts imagesOf)
 * (~/Documents/beefy-workspace/workbench/parts/postgres/files/postgres-cluster).
 */
const throwawayFile = "throwaway"

/** A line of postgresql.auto.conf that sets the port. */
const portLine = regex("^\\s*port\\s*=")

/**
 * Stopped member `name`'s postgresql.auto.conf in `data` (`<data>/<name>`), where it has one, stating `port`, the port
 * it claims: every line setting the port replaced by one setting `port`, so the member starts at its claim, never at a
 * port it held before a listener outside the harness took it (portOwned), where its server could bind no loopback. A
 * member with no such file (a fresh one, one made from an image) starts on the part's settings, and its settle writes
 * its port by ALTER SYSTEM and restarts it.
 */
const portStated = (data: string, name: string, port: number, step: Step) =>
	Effect.gen(function* () {
		const file = `${data}/${name}/postgresql.auto.conf`
		const kept = yield* readIfThere(file)
		if (Option.isNone(kept)) {
			return
		}
		const lines = Arr.filter(Str.split(kept.value, "\n"), (line) => !portLine.test(line))
		yield* written(step, file, `${Arr.join(Arr.append(lines, `port = '${port}'`), "\n")}\n`)
	})

/**
 * Member `name` of a throwaway family made from the family's newest image where its folder is not there, answering
 * whether it was: a member's folder the workbench's postgres@ unit kept as the member stopped, the cluster with every
 * template the family's members built, so the member starts with them and builds none again. The copy is made beside
 * the folder and renamed into place, so a member is made whole or not at all; it holds no postgresql.auto.conf, so the
 * member starts on the part's settings alone as a fresh one does, and its settle writes its spec by ALTER SYSTEM and
 * restarts it, as on a member's first start; and no postmaster.pid, a stopped server's. The images are tried newest
 * first, so an image a newer one put out while it was copied gives way to the next. A member whose folder is there, a
 * family with no image, and a kept family's member are left as they are.
 */
const seededFromImage = (family: CheckoutFamily, name: string, step: Step) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = `${family.homes.data}/${name}`
		const images = imagesOf(family.homes.data, family.name)
		const absent = !(yield* Effect.orElseSucceed(fs.exists(path), () => false))
		const imaged = yield* Effect.orElseSucceed(fs.exists(images), () => false)
		if (family.cluster.durability !== "throwaway" || !absent || !imaged) {
			return false
		}
		const listed = yield* succeeded(
			{ ...step, doing: `${step.doing}: finding its family's images` },
			ChildProcess.make("ls", ["-1t", images])
		)
		const seeding = `${path}.seeding`
		const copied = (image: string) =>
			Effect.gen(function* () {
				yield* Effect.mapError(fs.remove(seeding, { recursive: true, force: true }), (error) =>
					failed(step, `${seeding}, a seed left part made: ${error.message}`)
				)
				yield* succeeded(
					{ ...step, doing: `${step.doing}: making it from its family's image ${image}` },
					ChildProcess.make("cp", ["-a", `${images}/${image}`, seeding])
				)
				yield* Effect.forEach(["postgresql.auto.conf", "postmaster.pid"], (file) =>
					fs.remove(`${seeding}/${file}`, { force: true })
				).pipe(
					Effect.andThen(fs.rename(seeding, path)),
					Effect.mapError((error) =>
						failed(step, `${path}, made from ${images}/${image}: ${error.message}`)
					)
				)
				return true
			})
		return yield* Arr.match(Arr.filter(Str.split("\n")(listed), Str.isNonEmpty), {
			onEmpty: () => Effect.succeed(false),
			onNonEmpty: (newestFirst) => Effect.firstSuccessOf(Arr.map(newestFirst, copied))
		})
	})

/** Member `name` of a throwaway family marked so (throwawayFile), once its unit made its folder; a kept family's is not. */
const markedThrowaway = (family: CheckoutFamily, name: string, step: Step) =>
	family.cluster.durability === "throwaway"
		? Effect.flatMap(FileSystem.FileSystem, (fs) =>
				Effect.mapError(
					fs.writeFileString(`${family.homes.data}/${name}/${throwawayFile}`, ""),
					(error) => failed(step, `marking ${name} throwaway: ${error.message}`)
				)
			)
		: Effect.void

/**
 * What every read and every member's settle of `family` takes from its state, writing nothing: its owner's password,
 * its state's files (stateFiles), how a client verifies its members (over TLS the CA the workbench's part names,
 * caVariable, and the family's unrelated CA), each member's name and port (its family's claim, over TLS) in member
 * order, and the server's bin directory. A family whose state lacks any of them, never settled, or whose state was
 * settled for another width than the family's (family.ts widthRecorded), fails, naming `toolchain-pg settle`: a run's
 * first need settles its own width's state there (memberBroughtUp).
 */
type FamilyState = Readonly<{
	password: string
	files: ReturnType<typeof stateFiles>
	tls: MemberTls
	members: ReadonlyArray<readonly [name: string, port: number]>
	bin: string
}>

/** A refusal of `family` for `why`, at `step`, naming the command that gives its family its spec. */
const unsettledOf =
	(family: CheckoutFamily, step: Step) =>
	(why: string): ClusterFailed =>
		failed(
			step,
			`${why}: run \`node_modules/.bin/toolchain-pg settle\` (as a unit) in ${family.checkout} to give its family its spec`
		)

/** `family`'s state as its reads and its members' settles take it (FamilyState). */
const familyState = (
	family: CheckoutFamily,
	step: Step
): Effect.Effect<FamilyState, ClusterFailed, Platform> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const { cluster } = family
		const unsettled = unsettledOf(family, step)
		const files = stateFiles(stateOf(family))
		const recorded = yield* stateWidth(family)
		if (Option.isNone(recorded)) {
			return yield* unsettled(`${stateOf(family)} records no width its state was settled for`)
		}
		const keptPassword = yield* readIfThere(files.password)
		const password = yield* keptPassword.pipe(
			Effect.fromOption,
			Effect.mapError(() => unsettled(`${files.password} holds no owner password`))
		)
		const tlsOf = Effect.gen(function* () {
			const caFile = yield* isDarwin
				? Effect.orElseSucceed(Config.String(caVariable), () => darwinCaFile(family.homes.states))
				: caFileOf(step)
			const ca = yield* Effect.mapError(fs.readFileString(caFile), (error) =>
				failed(step, `${caFile}: ${error.message}`)
			)
			const keptWrongCa = yield* readIfThere(files.wrongCa)
			const wrongCa = yield* keptWrongCa.pipe(
				Effect.fromOption,
				Effect.mapError(() => unsettled(`${files.wrongCa} holds no unrelated CA`))
			)
			const verified: MemberTls = { kind: "tls", ca, caFile, wrongCa }
			return verified
		})
		const socketOnly: MemberTls = { kind: "socket" }
		const tls = cluster.network.kind === "tls" ? yield* tlsOf : socketOnly
		const names = memberNames(family)
		const claims = new Map(cluster.network.kind === "tls" ? yield* portsHeld(family) : [])
		const members = yield* Effect.forEach(names, (name) =>
			cluster.network.kind === "tls"
				? Option.match(Option.fromUndefinedOr(claims.get(name)), {
						onSome: (port) => Effect.succeed([name, port] as const),
						onNone: () => Effect.fail(unsettled(`its member ${name} claims no port`))
					})
				: Effect.succeed([name, defaultPort] as const)
		)
		const bin = yield* serverBin(step)
		const state: FamilyState = { password, files, tls, members, bin }
		return state
	})

/** Member `index`'s name and port in `state`, or a failure at `step` naming the members there are. */
const memberIn = (state: FamilyState, index: number, step: Step) =>
	Arr.get(state.members, index).pipe(
		Effect.fromOption,
		Effect.mapError(() =>
			failed(step, `it has no member ${index}: its members are 0 to ${state.members.length - 1}`)
		)
	)

/**
 * Member `index` of `family`, which this process holds (hold.ts HeldFamily), so no member of it is stopping, as a run
 * reads it from `state`, writing nothing: its socket and port, its settings against its spec's and its template claims
 * table. A member whose unit runs no server, or that holds a setting other than its spec states, fails, naming
 * `toolchain-pg settle`.
 */
const memberReadIn = (
	family: HeldFamily,
	state: FamilyState,
	index: number
): Effect.Effect<PgMember, ClusterFailed, Platform> =>
	Effect.gen(function* () {
		const { cluster } = family
		const step: Step = { cluster: family.name, doing: `reading its member ${index}` }
		const unsettled = unsettledOf(family, step)
		const [name, port] = yield* memberIn(state, index, step)
		const socket = yield* Effect.mapError(socketNow(name, step), (error) =>
			unsettled(error.message)
		)
		const blockSize = yield* blockSizeOf(state.bin, socket, step)
		const differs = yield* differing(
			state.bin,
			socket,
			expectedSettings(family, port, state.files, blockSize),
			step
		)
		if (Arr.isReadonlyArrayNonEmpty(differs)) {
			return yield* unsettled(`${name} holds ${Arr.join(Arr.map(differs, driftText), ", ")}`)
		}
		const [claims = "f"] = yield* Effect.mapError(
			adminSql(
				state.bin,
				socket,
				cluster.owner,
				[`SELECT pg_catalog.to_regclass('public.${templateClaimsTable}') IS NOT NULL`],
				{ ...step, doing: `${step.doing}: reading its template claims table` }
			),
			(error) => unsettled(error.message)
		)
		if (claims !== "t") {
			return yield* unsettled(`${name} holds no template claims table (${templateClaimsTable})`)
		}
		const member: PgMember = {
			name,
			socket: socket.socket,
			port,
			owner: cluster.owner,
			password: Redacted.make(state.password),
			passwordFile: state.files.password,
			tls: state.tls
		}
		return member
	})

/**
 * Member `index` of `family`, which this process holds (hold.ts HeldFamily), as a run reads it, writing nothing: what its
 * family's state holds for it (the owner's password, its port, and over TLS the CA the workbench's part names and the
 * family's unrelated CA), its socket, its settings against its spec's and its template claims table. A member whose
 * unit runs no server, whose port its family does not claim, or that holds a setting other than its spec states, fails,
 * naming `toolchain-pg settle`. A read starts nothing and changes no server: a worker's first need brings up its own
 * member (memberBroughtUp). Held, a member it reads runs while the hold lasts, and none is read mid-stop.
 */
export const memberRead = (
	family: HeldFamily,
	index: number
): Effect.Effect<PgMember, ClusterFailed, Platform> =>
	Effect.flatMap(familyState(family, { cluster: family.name, doing: "reading it" }), (state) =>
		memberReadIn(family, state, index)
	)

/**
 * The member of `family`, which this process holds (hold.ts HeldFamily), whose port its family's claims give as `port`
 * (over its socket alone every member is at PostgreSQL's default port, so the first), read as a run reads it
 * (memberRead), reading no other member: what a process its parent lent a member by its port reaches (grizzle's command
 * line children, which read a member a command). A port no member of the family is at fails, naming the members' ports.
 */
export const memberAtPort = (
	family: HeldFamily,
	port: number
): Effect.Effect<PgMember, ClusterFailed, Platform> =>
	Effect.gen(function* () {
		const step: Step = { cluster: family.name, doing: `reading its member at port ${port}` }
		const state = yield* familyState(family, step)
		const index = yield* Arr.findFirstIndex(state.members, ([, held]) => held === port).pipe(
			Effect.fromOption,
			Effect.mapError(() =>
				failed(
					step,
					`no member of it is at port ${port}: its members are at ${Arr.join(
						Arr.map(state.members, ([, held]) => `${held}`),
						", "
					)}`
				)
			)
		)
		return yield* memberReadIn(family, state, index)
	})

/**
 * `family`'s members that run now, which this process holds (hold.ts HeldFamily), in member order, each read as a run
 * reads it (memberRead): a member whose socket directory holds no socket, its unit stopped or never started, or stopped
 * as the hold was made, is not among them. What collection reads (resources/collect.ts) and `toolchain-pg check`, each
 * width's family held first (membersRunningAt): a family runs only the members its runs' workers reached.
 */
export const membersRunning = (
	family: HeldFamily
): Effect.Effect<ReadonlyArray<PgMember>, ClusterFailed, Platform> =>
	Effect.gen(function* () {
		const step: Step = { cluster: family.name, doing: "reading the members that run" }
		const state = yield* familyState(family, step)
		const running = yield* Effect.filter(
			Arr.map(state.members, (_, index) => index),
			(index) =>
				Effect.flatMap(memberIn(state, index, step), ([name]) =>
					Effect.isSuccess(socketNow(name, step))
				)
		)
		return yield* Effect.forEach(running, (index) => memberReadIn(family, state, index), {
			concurrency: "unbounded"
		})
	})

/**
 * `family`'s state settled for its width, its members' own parts aside (memberSettled): first every family on the
 * account that no checkout reaches removed (collect.ts familiesCollected), then its state (the checkout it records; the
 * owner's password, kept once made; its hba file and ident map; its unrelated CA) and the ports of all the members its width gives
 * (portsOf), claimed at once, so each member's port stays its own however many of them run, and last the width it is
 * settled for (family.ts widthRecorded), which every read then requires of its own family. A state settled for a
 * wider run keeps the ports it claimed past this width's members, which a wider run's members take again.
 */
export const familySettled = (
	family: CheckoutFamily
): Effect.Effect<void, ClusterFailed, Platform> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const { cluster } = family
		const step: Step = { cluster: family.name, doing: "settling it" }
		yield* familiesCollected(family.homes, cluster.unit)
		const state = stateOf(family)
		const files = stateFiles(state)
		yield* Effect.mapError(fs.makeDirectory(state, { recursive: true }), (error) =>
			failed(step, `${state}: ${error.message}`)
		)
		yield* checkoutRecorded(family, step)
		const kept = yield* readIfThere(files.password)
		if (Option.isNone(kept)) {
			const fresh = yield* freshPassword(step)
			yield* written(step, files.password, `${fresh}\n`)
		}
		yield* written(step, files.hba, hbaOf(cluster))
		yield* written(step, files.ident, identOf())
		const unrelated = yield* readIfThere(files.wrongCa)
		if (cluster.network.kind === "tls" && isDarwin) {
			yield* darwinTlsReady(family.homes.states, step)
		}
		if (cluster.network.kind === "tls" && Option.isNone(unrelated)) {
			const pem = yield* unrelatedCa(step, "/CN=toolchain unrelated CA")
			yield* written(step, files.wrongCa, pem)
		}
		yield* portsOf(family, memberNames(family).length, step)
		yield* widthRecorded(family, step)
	})

/**
 * Member `index` of `family` settled in this process from its family's state (familyState, which a family never settled
 * lacks), the family held by this process while it settles (hold.ts familyHeld): over TLS its port claimed where it
 * holds none (family.ts portClaimed: a family settled at an older pin), moved to a fresh port where
 * another listener holds its claim (portOwned), and, stopped, its postgresql.auto.conf stating its claim (portStated), a freed member's link to nothing removed (freedForgotten), a throwaway
 * member whose folder is not there made from its family's newest image (seededFromImage), its unit started by its lease
 * (hold.ts leaseStarted: systemd makes it on its first start, and again after it was freed), a throwaway member marked
 * so (markedThrowaway), every setting its spec states written by ALTER SYSTEM and read again (pg_reload_conf), what the bootstrap superuser makes in it (owned),
 * and its unit restarted when a setting it changed waits for a restart (pg_settings' pending_restart), which only a
 * fresh member, a change of the spec or of the machine's memory makes, while its lease holds it (hold.ts
 * leaseRestarted); then it is read as a run reads it (memberRead),
 * which fails if it is still not as its spec states. What the member's settle unit runs (settleUnit, `toolchain-pg
 * settle <index>`), so a member has one settle at a time. The member stays up after it only while another hold of its
 * family lasts: the asker's, a worker's that reached it.
 */
export const memberSettled = (
	family: CheckoutFamily,
	index: number
): Effect.Effect<PgMember, ClusterFailed, Platform> =>
	Effect.scoped(
		Effect.gen(function* () {
			const { cluster } = family
			const at: Step = { cluster: family.name, doing: `settling its member ${index}` }
			const named = Arr.get(memberNames(family), index)
			if (cluster.network.kind === "tls" && Option.isSome(named)) {
				yield* portClaimed(family, named.value, cluster.network.from, at)
			}
			const found = yield* familyState(family, at)
			const state =
				cluster.network.kind === "tls"
					? yield* portOwned(family, found, index, cluster.network.from, at)
					: found
			const [name, port] = yield* memberIn(state, index, at)
			const { bin, files, password } = state
			const held = yield* familyHeld(family)
			yield* freedForgotten(family.homes.data, name, at)
			yield* seededFromImage(family, name, at)
			const ranBefore = yield* Effect.isSuccess(socketNow(name, at))
			if (!ranBefore && cluster.network.kind === "tls") {
				yield* portStated(family.homes.data, name, port, at)
			}
			yield* leaseStarted(family, name, at)
			yield* markedThrowaway(family, name, at)
			const socket = yield* socketNow(name, at)
			const blockSize = yield* blockSizeOf(bin, socket, at)
			const expected = expectedSettings(family, port, files, blockSize)
			const changed = yield* differing(bin, socket, expected, at)
			yield* Arr.match(changed, {
				onEmpty: () => Effect.void,
				onNonEmpty: (settings) =>
					Effect.asVoid(
						adminSql(
							bin,
							socket,
							"postgres",
							Arr.append(
								Arr.map(settings, (drift) => undone(drift, expected)),
								"SELECT pg_catalog.pg_reload_conf()"
							),
							{ ...at, doing: `${at.doing}: ALTER SYSTEM` }
						)
					)
			})
			yield* owned(cluster, bin, socket, password, at)
			const [pending = "0"] = yield* adminSql(
				bin,
				socket,
				"postgres",
				["SELECT pg_catalog.count(*) FROM pg_catalog.pg_settings WHERE pending_restart"],
				{ ...at, doing: `${at.doing}: reading what waits for a restart` }
			)
			if (pending !== "0") {
				if (ranBefore) {
					return yield* failed(
						at,
						`${name} runs with settings its spec no longer states (${pending} wait for a restart), and a settle restarts only a member it started itself, never one another process may hold: stop the member's holds and settle again, which applies them by a restart`
					)
				}
				yield* leaseRestarted(family, name, at)
			}
			return yield* memberReadIn(held, state, index)
		})
	)

/**
 * How a family is settled where a worker's first need finds what it reaches not as its run's width states it
 * (memberBroughtUp): its state for that width (familySettled, `family`), and one member (memberSettled, `member`), each
 * by its settle unit (unitSettler), or, in a test of a case's cluster, which no package's pg.config.ts states, in the
 * case's own process (processSettler).
 */
export type Settler = Readonly<{
	family: (family: CheckoutFamily) => Effect.Effect<unknown, ClusterFailed, Platform>
	member: (family: CheckoutFamily, index: number) => Effect.Effect<unknown, ClusterFailed, Platform>
}>

/** A family's settles run in this process: its state's (familySettled) and a member's (memberSettled). */
export const processSettler: Settler = { family: familySettled, member: memberSettled }

/**
 * Member `index` of `family`, which this process holds (hold.ts HeldFamily), so the member a settle starts stays up for
 * the read after it and for as long as the hold lasts, as a worker's first need reaches it: read (memberRead), and
 * where the read refuses it settled by `settle` and read again: first the family's state, where it records another width than the family's or
 * none (a run of another width's, or a family never settled), then the member (absent, freed by its stop, or not as its
 * width's spec states). So a run brings up the members its workers reach and no other, each by the worker that
 * reaches it, at the run's own width whatever width settled them before: a family of another width is settled at the
 * run's, never refused. Each step runs whatever the one before it answered, and the read after them decides: every
 * worker of a run finds the family's state of another width at once, and all but the first find its settle unit
 * running, which systemd refuses to start again and which each then joins, its own start's refusal all it answers
 * however the first asker's settle ended (a grizzle pg run of 8 workers, 2026-11-24: 62 of 63 properties failed, each
 * worker's member never settled behind its family step's refusal). A settle that fails is the worker's failure, with
 * what the member's settle said, else the state's; one that succeeds is answered by the read after it.
 */
export const memberBroughtUp = (
	family: HeldFamily,
	index: number,
	settle: Settler
): Effect.Effect<PgMember, ClusterFailed, Platform> =>
	Effect.catch(memberRead(family, index), () =>
		Effect.gen(function* () {
			const recorded = yield* stateWidth(family)
			const ofState = Option.isSome(recorded)
				? Result.void
				: yield* Effect.result(settle.family(family))
			const ofMember = yield* Effect.result(settle.member(family, index))
			return yield* Effect.mapError(memberRead(family, index), (refused) =>
				Result.isFailure(ofMember)
					? ofMember.failure
					: Result.isFailure(ofState)
						? ofState.failure
						: refused
			)
		})
	)

/**
 * Settles `family` as `toolchain-pg settle` does: its state for its width (familySettled), then its first member, the
 * one `psql`, `admin` and `run` reach, brought up as a worker brings up its own (memberBroughtUp, by `settle`), the
 * family held by this process while it does (hold.ts familyHeld). The member it answers stays up after only while
 * another hold of the family lasts; its other members its runs' workers bring up, each the one it reaches, on its
 * first need.
 */
export const settled = (
	family: CheckoutFamily,
	settle: Settler
): Effect.Effect<PgMember, ClusterFailed, Platform> =>
	Effect.andThen(
		familySettled(family),
		familyHeld(family).pipe(
			Effect.flatMap((held) => memberBroughtUp(held, 0, settle)),
			Effect.scoped
		)
	)

/**
 * `cluster`'s families at `checkout` in `homes` as their states were settled (familySettled), one for each width a run
 * of the checkout settled (family.ts familiesAt): what a command of no width of its own reads (`toolchain-pg check`;
 * collection, which reads the members that run), where a run reads its own width's. None where no run settled one.
 */
export const familiesAsSettled = (
	cluster: LocalCluster,
	checkout: Checkout,
	homes: Homes
): Effect.Effect<ReadonlyArray<CheckoutFamily>, never, FileSystem.FileSystem> =>
	familiesAt(cluster, checkout, homes)

/**
 * The members that run of every family of `cluster` at `checkout` in `homes` (familiesAsSettled, membersRunning), each
 * family held by this process for the enclosing scope first (hold.ts familyHeld), so every member it answers runs while
 * the scope is open, whatever other hold of it ends meanwhile, and none is read mid-stop: what collection reads, before
 * a run as after it, whatever width the families were settled at.
 */
export const membersRunningAt = (
	cluster: LocalCluster,
	checkout: Checkout,
	homes: Homes
): Effect.Effect<ReadonlyArray<PgMember>, ClusterFailed, Platform | Scope.Scope> =>
	familiesAsSettled(cluster, checkout, homes).pipe(
		Effect.flatMap((families) =>
			Effect.forEach(families, (family) => Effect.flatMap(familyHeld(family), membersRunning))
		),
		Effect.map(Arr.flatten)
	)

/**
 * `cluster`'s family at `checkout` in `homes` as a process that brings up its first member and runs no workers reaches
 * it (`toolchain-pg psql`, `admin` and `run`; a repository's bench or script): the family at this process's own width
 * (testWorkers), each width's family its own, so a person's command never settles the members another width's run holds.
 */
export const familyReached = (
	cluster: LocalCluster,
	checkout: Checkout,
	homes: Homes
): Effect.Effect<CheckoutFamily> => Effect.succeed(familyOf(cluster, checkout, homes, testWorkers))

/** What a settle unit settles: a family's state and its first member (settled), or one member (memberSettled). */
export type SettleTarget =
	| Readonly<{ kind: "family" }>
	| Readonly<{ kind: "member"; index: number }>

/**
 * The variable a settle unit is given the width of the family it settles in, the width of the process that started it
 * (its run's testWorkers, workers.ts): present, `toolchain-pg settle` settles in its own process, the family at that
 * width, and measures nothing of its own (its unit runs in its cluster's repository's slice, under another CPU allowance
 * than its starter's, which sized a family no run of its starter's width reads, lane METISREDS, 2026-11-24: settled in
 * metis.slice, refused in grizzle.slice); absent, it starts the settle's unit (settleUnit), giving it this process's
 * width, and waits on it, so every settle of a family, and every settle of a member, runs as the one unit its name
 * gives, at the width of the run it serves.
 */
export const settleWidthVariable = "TOOLCHAIN_PG_SETTLE_WIDTH"

/** The command a settle unit runs: this package's `toolchain-pg`, which strips the types of its TypeScript source. */
const settleProgram = process
	.getBuiltinModule("node:url")
	.fileURLToPath(new URL("../../scripts/toolchain-pg.sh", import.meta.url))

/**
 * What a settle unit of `family` is given, beside its working directory, whose pg.config.ts states the cluster: the
 * family's checkout, so it settles that family wherever systemd starts it; its width (settleWidthVariable), so it
 * settles the family at the width of the run that reaches it, never at its own; and the family's states home, as
 * XDG_STATE_HOME (family.ts homesHere), so it keeps the family's state where its starter reads it, never in the
 * account's: a unit takes the manager's environment, not its starter's, and a test's run whose states home is its own
 * had its settles write the account's (the reuse property's consumer, 2026-11-26).
 */
export const settleEnvironment = (family: CheckoutFamily): Readonly<Record<string, string>> => ({
	[settleWidthVariable]: `${family.width}`,
	[checkoutVariable]: family.checkout,
	XDG_STATE_HOME: process.getBuiltinModule("node:path").dirname(family.homes.states)
})

/** The command a settle unit of `target` runs (settleUnit): `toolchain-pg settle`, with the member's index for a member. */
export const settleArgv = (target: SettleTarget): Arr.NonEmptyReadonlyArray<string> => [
	"/bin/sh",
	settleProgram,
	"settle",
	...(target.kind === "family" ? [] : [`${target.index}`])
]

/**
 * `target`'s settle as its unit: `<family>-settle` for its family, `<member>-settle` for a member, in its cluster's
 * repository's slice (its unit name's first word), run with `toolchain-pg settle [index]` (settleArgv) in this
 * process's working directory, whose pg.config.ts states the cluster, and given what it settles (settleEnvironment). Type=oneshot, so
 * `systemctl --user start` of the unit while it runs joins its start and returns as it ends (unitSettled).
 * `systemd-run --wait --pipe` answers the unit's exit status and is refused at once while the unit runs.
 */
export const settleUnit = (
	family: CheckoutFamily,
	target: SettleTarget,
	stdio: "inherit" | "pipe"
): Readonly<{ unit: string; command: ChildProcess.Command }> => {
	const named = target.kind === "family" ? family.name : `${family.name}-${target.index}`
	const unit = settleNameOf(named)
	return {
		unit,
		command: ChildProcess.make(
			"systemd-run",
			[
				"--user",
				"-d",
				"-u",
				unit,
				`--slice=${sliceOf(family.cluster)}`,
				"-p",
				"Type=oneshot",
				"--wait",
				"--pipe",
				"--collect",
				...Arr.flatMap(Rec.toEntries(settleEnvironment(family)), ([name, value]) => [
					"-E",
					`${name}=${value}`
				]),
				"--",
				...settleArgv(target)
			],
			{ stdin: stdio, stdout: stdio, stderr: stdio }
		)
	}
}

/**
 * `target`'s settle as its unit (settleUnit), as a run's worker settles what it reaches: run, and where that fails, the
 * unit joined (`systemctl --user start`, which waits on the unit while another process's settle of it runs, and finds
 * none once it has ended), its failure kept for memberBroughtUp to give where the member's read still refuses it after.
 */
const unitSettled = (family: CheckoutFamily, target: SettleTarget) => {
	const { unit, command } = settleUnit(family, target, "pipe")
	const step: Step = { cluster: family.name, doing: `settling it as ${unit}` }
	return Effect.tapError(unitAwaited(step, unit, command), () =>
		Effect.ignore(
			unitAwaited(
				step,
				unit,
				ChildProcess.make("systemctl", ["--user", "start", `${unit}.service`])
			)
		)
	)
}

/** A family's settles run as their units (unitSettled): its state's as `<family>-settle`, a member's as its own. */
export const unitSettler: Settler = {
	family: (family) =>
		isDarwin
			? darwinWithSettleLock(stateOf(family), family.name, "family", familySettled(family))
			: unitSettled(family, { kind: "family" }),
	member: (family, index) =>
		isDarwin
			? darwinWithSettleLock(
					stateOf(family),
					family.name,
					`member-${index}`,
					memberSettled(family, index)
				)
			: unitSettled(family, { kind: "member", index })
}
