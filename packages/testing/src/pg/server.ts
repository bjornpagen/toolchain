import { userInfo } from "node:os"
import {
	Array as Arr,
	Config,
	Effect,
	Option,
	Order,
	Result,
	Schema,
	Stream,
	String as Str
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { waitingOn } from "#live.ts"
import { unwatched } from "#runner/observe.ts"

/**
 * What every step of a local cluster's settling and reading shares: its failure, a program run to its end, the
 * bootstrap superuser's statements over a member's socket, and the account's identity there.
 */

/**
 * A step of a local cluster's settling or reading failed: the cluster it was for, by its unit name, and what failed,
 * with what the program that refused said. Every command of `toolchain-pg` and every need that reads a cluster fails
 * with it.
 */
export class ClusterFailed extends Schema.TaggedError<
	ClusterFailed,
	{ readonly brand: unique symbol }
>()("ClusterFailed", { cluster: Schema.String, message: Schema.String }) {}

/** A program's run: its exit code and what it wrote to stdout and stderr. */
type Ran = Readonly<{ code: number; stdout: string; stderr: string }>

/** What a cluster's step needs to name its failure: the cluster's unit name and the step. */
export type Step = Readonly<{ cluster: string; doing: string }>

/** A failure of `step`, saying `detail`. */
export const failed = (step: Step, detail: string): ClusterFailed =>
	ClusterFailed.make({ cluster: step.cluster, message: `${step.doing}: ${detail}` })

/** Runs `command` to its end for `step`, its stdout and stderr read whole. */
export const ran = (
	step: Step,
	command: ChildProcess.Command
): Effect.Effect<Ran, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> =>
	ChildProcessSpawner.ChildProcessSpawner.pipe(
		Effect.flatMap((spawner) =>
			Effect.flatMap(spawner.spawn(command), (handle) =>
				Effect.map(
					Effect.all(
						[
							handle.stdout.pipe(Stream.decodeText, Stream.mkString),
							handle.stderr.pipe(Stream.decodeText, Stream.mkString),
							handle.exitCode
						],
						{ concurrency: "unbounded" }
					),
					([stdout, stderr, code]): Ran => ({ code, stdout, stderr })
				)
			)
		),
		Effect.scoped,
		Effect.mapError((error) => failed(step, error.message))
	)

/** `command` run to its end for `step`: its stdout when it exits 0, else the step's failure with what it said. */
export const succeeded = (
	step: Step,
	command: ChildProcess.Command
): Effect.Effect<string, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> =>
	Effect.flatMap(ran(step, command), (done) =>
		done.code === 0
			? Effect.succeed(done.stdout)
			: Effect.fail(
					failed(step, `exited ${done.code}: ${Str.trim(`${done.stderr}\n${done.stdout}`)}`)
				)
	)

/**
 * `command`, a client of the account's manager that waits on the work of the unit `unit` (a lease's start, a member's
 * start or restart, a settle's), run to its end for `step` as `succeeded` runs it, as a declared wait on that work
 * (live.ts waitingOn): the unit's processes are the manager's, outside the waiting case's tree and its backends, and
 * the client spends nothing while it waits, so a worker's first need that brings its member up behind a busy manager or
 * a settle that outlasts a stall window (resources/cluster.ts memberAt) is never read as a case standing still. Its
 * wall time counts in no stall leg, and the waited leg bounds it.
 */
export const unitAwaited = (
	step: Step,
	unit: string,
	command: ChildProcess.Command
): Effect.Effect<string, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> =>
	waitingOn(`the unit ${unit}, ${step.doing}`)(succeeded(step, command))

/**
 * OpenSSL executable path: prefers Homebrew OpenSSL 3 on macOS (where `/usr/bin/openssl` is LibreSSL 3.3.6 lacking
 * OpenSSL 3 flags and ML-KEM), falling back to `openssl` on PATH.
 */
export const opensslBin = (): string => {
	if (process.platform === "darwin") {
		for (const candidate of [
			"/opt/homebrew/opt/openssl@3/bin/openssl",
			"/usr/local/opt/openssl@3/bin/openssl"
		]) {
			if (unwatched.existsSync(candidate)) {
				return candidate
			}
		}
	}
	return "openssl"
}

/** Directories under `<home>/.local/opt/postgresql` matching PostgreSQL 19 (`19.*`), newest first. */
const localPg19Bins = (home: string): ReadonlyArray<string> => {
	const root = `${home}/.local/opt/postgresql`
	const entries = Result.try(() => unwatched.readdirSync(root)).pipe(
		Result.getSuccess,
		Option.getOrElse((): ReadonlyArray<string> => [])
	)
	const pg19 = Arr.sort(
		Arr.filter(entries, (name) => Str.startsWith("19.")(name) || name === "19"),
		Order.flip(Order.String)
	)
	return Arr.map(pg19, (name) => `${root}/${name}/bin`)
}

/** Well-known PostgreSQL 19 binary directories for bare-metal developers on macOS and Linux. */
const wellKnownPg19Bins = (home: string): ReadonlyArray<string> =>
	process.platform === "darwin"
		? [
				"/opt/homebrew/opt/postgresql@19/bin",
				"/usr/local/opt/postgresql@19/bin",
				"/Applications/Postgres.app/Contents/Versions/19/bin",
				...localPg19Bins(home)
			]
		: [...localPg19Bins(home), "/usr/lib/postgresql/19/bin"]

/** Whether `bin` holds the four PostgreSQL server/client tools required for local clusters. */
const hasPgTools = (bin: string): boolean =>
	Str.startsWith("/")(bin) &&
	unwatched.existsSync(`${bin}/postgres`) &&
	unwatched.existsSync(`${bin}/initdb`) &&
	unwatched.existsSync(`${bin}/pg_ctl`) &&
	unwatched.existsSync(`${bin}/psql`)

/** Whether `pg_config` at `command` reports PostgreSQL major version 19 (`PostgreSQL 19...`). */
const isPg19Config = (
	command: string,
	step: Step
): Effect.Effect<boolean, never, ChildProcessSpawner.ChildProcessSpawner> =>
	ran(step, ChildProcess.make(command, ["--version"])).pipe(
		Effect.map((done) => done.code === 0 && Str.includes(" 19")(done.stdout)),
		Effect.orElseSucceed(() => false)
	)

/**
 * The directory of PostgreSQL 19's programs: checks `TOOLCHAIN_PG_BIN` / `PG_BIN`, then `pg_config --bindir` on PATH
 * when it reports PostgreSQL 19, then well-known bare-metal PostgreSQL 19 install paths (Homebrew keg-only
 * `postgresql@19`, Postgres.app v19, `~/.local/opt/postgresql/19.*`, `/usr/lib/postgresql/19/bin`), falling back to
 * `pg_config --bindir` on PATH if none of those exist.
 */
export const serverBin = (
	step: Step
): Effect.Effect<string, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> =>
	Effect.gen(function* () {
		const primary = yield* Config.String("TOOLCHAIN_PG_BIN").pipe(Config.option, Effect.orDie)
		const fallback = yield* Config.String("PG_BIN").pipe(Config.option, Effect.orDie)
		const envOverride = primary.pipe(
			Option.map(Str.trim),
			Option.filter(Str.isNonEmpty),
			Option.orElse(() => fallback.pipe(Option.map(Str.trim), Option.filter(Str.isNonEmpty)))
		)
		if (Option.isSome(envOverride)) {
			const dir = envOverride.value
			if (hasPgTools(dir)) {
				return dir
			}
			return yield* failed(
				step,
				`TOOLCHAIN_PG_BIN/PG_BIN named ${dir}, which does not hold postgres, initdb, pg_ctl, and psql`
			)
		}
		const pathBin = yield* ran(
			{ ...step, doing: `${step.doing}: reading pg_config --bindir` },
			ChildProcess.make("pg_config", ["--bindir"])
		).pipe(
			Effect.map((done) =>
				done.code === 0 && Str.startsWith("/")(Str.trim(done.stdout))
					? Option.some(Str.trim(done.stdout))
					: Option.none<string>()
			),
			Effect.orElseSucceed(() => Option.none<string>())
		)
		if (Option.isSome(pathBin) && (yield* isPg19Config("pg_config", step))) {
			return pathBin.value
		}
		const home = yield* Config.String("HOME").pipe(Config.withDefault(""), Effect.orDie)
		for (const candidate of wellKnownPg19Bins(home)) {
			if (hasPgTools(candidate)) {
				return candidate
			}
		}
		if (Option.isSome(pathBin)) {
			return pathBin.value
		}
		const hint =
			process.platform === "darwin"
				? "install PostgreSQL 19 locally (e.g. `brew install postgresql@19 pgvector openssl@3`) or set TOOLCHAIN_PG_BIN"
				: "install PostgreSQL 19 on PATH or set TOOLCHAIN_PG_BIN"
		return yield* failed(step, `PostgreSQL 19 not found: ${hint}`)
	})

/** psql from the server's bin directory. */
export const psql = (
	bin: string,
	args: ReadonlyArray<string>,
	options: ChildProcess.CommandOptions
): ChildProcess.Command => ChildProcess.make(`${bin}/psql`, args, options)

/** The account this process runs as: a member's bootstrap superuser, the role its unit's initdb made. */
export const bootstrapSuperuser = (): string => userInfo().username

/** Where a member's socket is: its unit's runtime directory and the port its socket file is named by. */
export type SocketAt = Readonly<{ socket: string; port: number }>

/**
 * How psql signs in to the member at `at` as `role` in `database`, and how it reads and answers: over the member's
 * socket, which its hba admits the account over as any role by peer authentication, the kernel naming the account
 * (pg/settle.ts hbaOf, identOf), so no secret is handed; no psqlrc, quiet, each row one unaligned line without headers,
 * and stopping at the first statement the server refuses (ON_ERROR_STOP), its report verbose (the SQLSTATE, the
 * message, its detail, hint, context and location). The one sign-in of every psql this library runs.
 */
export const psqlSignIn = (at: SocketAt, role: string, database: string): ReadonlyArray<string> => [
	"-X",
	"-q",
	"-A",
	"-t",
	"-v",
	"ON_ERROR_STOP=1",
	"-v",
	"VERBOSITY=verbose",
	"-h",
	at.socket,
	"-p",
	`${at.port}`,
	"-U",
	role,
	"-d",
	database
]

/**
 * The rows of `statements`, run one after another as the bootstrap superuser in `database` on the member at `at`
 * (psqlSignIn): each statement its own query (psql's -c), so CREATE DATABASE runs outside a transaction block, the
 * first failing one ending the run; each row one line, its columns separated by `|`. No declared wait: psql is a child of the process, and its backend, the peer of psql's socket, is the process
 * tree's work (runner/backends.ts), its CPU counted as the case's; a run reads a member through it (pg/settle.ts
 * memberRead) the first time a need reaches it.
 */
export const adminSql = (
	bin: string,
	at: SocketAt,
	database: string,
	statements: Arr.NonEmptyReadonlyArray<string>,
	step: Step
): Effect.Effect<ReadonlyArray<string>, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> =>
	Effect.map(
		succeeded(
			step,
			psql(
				bin,
				[
					...psqlSignIn(at, bootstrapSuperuser(), database),
					...Arr.flatMap(statements, (statement) => ["-c", statement])
				],
				{}
			)
		),
		(text) => Arr.filter(Str.split(text, "\n"), Str.isNonEmpty)
	)

/** A fresh password for a cluster's owner: 24 random bytes, as hex. */
export const freshPassword = (step: Step) =>
	Effect.map(succeeded(step, ChildProcess.make(opensslBin(), ["rand", "-hex", "24"])), Str.trim)

/**
 * The lifetime of the unrelated CA a cluster's state holds (unrelatedCa), which `toolchain-pg settle` issues once and
 * keeps.
 *
 * @limitKind provisional
 * @owner the toolchain's local clusters (pg/server.ts unrelatedCa), from grizzle's scripts/pg/init.sh at a5dd3588d
 * @unit days
 * @scope the unrelated CA a cluster's state directory holds, from its issue
 * @guards an expired unrelated CA could fail a refusal check for its expiry rather than for its chain: a lifetime
 *   longer than any cluster's state lives never does
 * @measure none to run while a cluster's state is made again sooner than this; revisit when one outlives it
 * @origin grizzle's scripts/pg/init.sh (3650 days), carried here
 * @recorded 2026-11-18
 */
const certificateDays = 3650

/**
 * A certificate authority no server presents a certificate of, self-signed for `subject`, its PEM text: what a client
 * check that must refuse a server it cannot verify is handed instead of the server's CA. Its key is thrown away.
 * Uses `ecparam` + `req -key` so both OpenSSL 3 and stock macOS LibreSSL accept it.
 */
export const unrelatedCa = (step: Step, subject: string) =>
	Effect.gen(function* () {
		const openssl = opensslBin()
		const nodeFs = process.getBuiltinModule("node:fs")
		const nodeOs = process.getBuiltinModule("node:os")
		const nodeCrypto = process.getBuiltinModule("node:crypto")
		const keyFile = `${nodeOs.tmpdir()}/tc-unrelated-ca-${process.pid}-${nodeCrypto.randomBytes(6).toString("hex")}.key`
		return yield* Effect.gen(function* () {
			yield* succeeded(
				step,
				ChildProcess.make(openssl, [
					"ecparam",
					"-name",
					"prime256v1",
					"-genkey",
					"-noout",
					"-out",
					keyFile
				])
			)
			return yield* succeeded(
				step,
				ChildProcess.make(openssl, [
					"req",
					"-x509",
					"-new",
					"-key",
					keyFile,
					"-sha256",
					"-days",
					`${certificateDays}`,
					"-subj",
					subject
				])
			)
		}).pipe(
			Effect.ensuring(
				Effect.sync(() => {
					Result.try(() => nodeFs.rmSync(keyFile, { force: true }))
				})
			)
		)
	})
