import { userInfo } from "node:os"
import { Array as Arr, Effect, Option, Result, type Scope, String as Str } from "effect"
import { ChildProcess, type ChildProcessSpawner } from "effect/process"
import {
	bootstrapSuperuser,
	type ClusterFailed,
	failed,
	opensslBin,
	ran,
	serverBin,
	type Step,
	succeeded
} from "#pg/server.ts"
import { unwatched } from "#runner/observe.ts"

/** Minimal shape of a family needed by the macOS `pg_ctl`/`lockf` backend without importing `#pg/family.ts`. */
export type DarwinFamily = Readonly<{
	name: string
	stateDir: string
	dataHome: string
	statesHome: string
	tls: boolean
	members: ReadonlyArray<string>
}>

/**
 * Local PostgreSQL cluster lifecycle on macOS (`darwin`), where systemd user units do not exist: each member's
 * PostgreSQL server is initialized with `initdb` and controlled with `pg_ctl`, its Unix socket placed in a short
 * per-user directory under `/private/tmp` (within macOS's 104-byte `sun_path` limit), its localhost TLS certificate
 * issued once by a local CA under the states home, and cross-process holds and settle serialization enforced clock-free
 * by the kernel through `/usr/bin/lockf`.
 */

/** Whether this process runs on macOS, where clusters use `pg_ctl` and `lockf` instead of systemd user units. */
export const isDarwin: boolean = process.platform === "darwin"

/** Node's file system, used for lock directories and per-member config outside test observation. */
const nodeFs = process.getBuiltinModule("node:fs")

/** Node's cryptography, used to mint unique hold lock filenames. */
const crypto = process.getBuiltinModule("node:crypto")

/**
 * The command `/usr/bin/lockf` runs while holding a lock: prints one line once the kernel grants the exclusive lock,
 * then waits for EOF on stdin, which arrives when the holder closes the pipe or exits however it exits (including
 * SIGKILL).
 */
const LOCK_HOLDER = "echo locked; while read -r _; do :; done"

/**
 * Lifetime of the local macOS CA and localhost leaf server certificate, matching the unrelated CA in server.ts.
 *
 * @limitKind provisional
 * @owner the toolchain's local clusters on macOS (pg/darwin.ts)
 * @unit days
 * @scope the local macOS TLS CA and localhost server certificate under the states home
 * @guards an expired local certificate would fail verify-full checks for expiry rather than chain validity
 * @measure none while states are recreated sooner than this; revisit if a checkout outlives it
 * @origin pg/server.ts certificateDays (3650 days)
 * @recorded 2026-12-10
 */
const certificateDays = 3650

/**
 * File permission bits for private keys and directories: owner read/write (0o600 = 384) and owner rwx (0o700 = 448).
 *
 * @formatConstant POSIX file mode bits: 0o600 (384) for private keys (required by PostgreSQL for ssl_key_file) and
 * 0o700 (448) for socket and TLS directories
 */
const MODE = { privateFile: 384, privateDir: 448 } as const

/**
 * Number of random bytes in a hold lockfile's suffix: 4 bytes (8 hex digits), matching hold.ts scope suffixes.
 *
 * @formatConstant hold lockfile suffix: 4 random bytes as 8 lowercase hex digits
 */
const holdIdBytes = 4

/** A member's socket directory on macOS: `/private/tmp/tc-pg-<uid>/<name>`, well under macOS's 104-byte sun_path limit. */
export const darwinSocketOf = (name: string): string =>
	`/private/tmp/tc-pg-${String(userInfo().uid)}/${name}`

/** The per-user root holding every macOS member's socket directory. */
const socketRoot = (): string => `/private/tmp/tc-pg-${String(userInfo().uid)}`

/** The TLS files kept once under `<statesHome>/darwin-tls` for macOS verify-full TLS clusters. */
const darwinTlsFiles = (statesHome: string) => {
	const dir = `${statesHome}/darwin-tls`
	return {
		dir,
		caKey: `${dir}/ca.key`,
		caCert: `${dir}/ca.crt`,
		caConfig: `${dir}/ca.cnf`,
		serverKey: `${dir}/server.key`,
		serverCert: `${dir}/server.crt`,
		serverCsr: `${dir}/server.csr`,
		ext: `${dir}/server.ext`,
		serial: `${dir}/ca.srl`,
		lock: `${statesHome}/darwin-tls.lock`
	}
}

/** The local macOS CA certificate path under `statesHome`, which verify-full clients trust when PGSSLROOTCERT is unset. */
export const darwinCaFile = (statesHome: string): string => darwinTlsFiles(statesHome).caCert

/** Spawns `/usr/bin/lockf` with piped stdio in its own session, matching hold.ts's `spawned`. */
const spawnLockf = (file: string) =>
	unwatched.spawn("/usr/bin/lockf", ["-k", file, "/bin/sh", "-c", LOCK_HOLDER], {
		detached: true,
		stdio: ["pipe", "pipe", "pipe"]
	})

/** A live `/usr/bin/lockf` process holding an exclusive kernel lock on `file`. */
type LockHolder = Readonly<{
	file: string
	child: ReturnType<typeof spawnLockf>
}>

/** Acquires an exclusive kernel lock on `file` via `/usr/bin/lockf`, clock-free, blocking until granted. */
const lockAcquired = (file: string, step: Step): Effect.Effect<LockHolder, ClusterFailed> =>
	Effect.callback<LockHolder, ClusterFailed>((resume) => {
		const parent = process.getBuiltinModule("node:path").dirname(file)
		const made = Result.try(() => nodeFs.mkdirSync(parent, { recursive: true }))
		if (Result.isFailure(made)) {
			resume(Effect.fail(failed(step, `${parent}: ${String(made.failure)}`)))
			return
		}
		const child = spawnLockf(file)
		let said = ""
		let complained = ""
		const unmade = (code: number | null, signal: string | null) =>
			resume(
				Effect.fail(
					failed(
						step,
						`lockf on ${file} exited ${String(code ?? signal)}: ${Str.trim(`${complained}\n${said}`)}`
					)
				)
			)
		child.stderr.setEncoding("utf8").on("data", (text: string) => {
			complained += text
		})
		child.stdout.setEncoding("utf8").on("data", (text: string) => {
			said += text
			if (!Str.includes("\n")(said)) {
				return
			}
			child.stdout.removeAllListeners("data")
			child.removeListener("close", unmade)
			resume(Effect.succeed({ file, child }))
		})
		child.once("error", (error) => resume(Effect.fail(failed(step, error.message))))
		child.once("close", unmade)
	})

/** Releases a `LockHolder` by closing its stdin pipe and waiting for `lockf` to exit and drop the kernel lock. */
const lockReleased = (holder: LockHolder): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		const { child } = holder
		if (child.exitCode !== null || child.signalCode !== null) {
			resume(Effect.void)
			return
		}
		child.once("exit", () => resume(Effect.void))
		child.stdin.end()
	})

/** Runs `effect` while holding an exclusive kernel lock on `file` via `/usr/bin/lockf`. */
const withDarwinLock = <A, E, R>(
	file: string,
	step: Step,
	effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | ClusterFailed, R> =>
	Effect.scoped(
		Effect.acquireRelease(lockAcquired(file, step), lockReleased).pipe(Effect.andThen(effect))
	)

/**
 * Ensures the local macOS CA and localhost server certificate exist under `<statesHome>/darwin-tls`, creating them once
 * under an exclusive lock and enforcing mode 0o600 on private keys.
 */
export const darwinTlsReady = (
	statesHome: string,
	step: Step
): Effect.Effect<void, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> => {
	const files = darwinTlsFiles(statesHome)
	const present = () =>
		unwatched.existsSync(files.caCert) &&
		unwatched.existsSync(files.serverCert) &&
		unwatched.existsSync(files.serverKey)
	if (present()) {
		return Effect.void
	}
	return withDarwinLock(
		files.lock,
		{ ...step, doing: `${step.doing}: preparing local macOS TLS certificates` },
		Effect.gen(function* () {
			if (present()) {
				return
			}
			yield* Effect.try({
				try: () => nodeFs.mkdirSync(files.dir, { recursive: true, mode: MODE.privateDir }),
				catch: (cause) => failed(step, `${files.dir}: ${String(cause)}`)
			})
			const openssl = opensslBin()
			yield* Effect.try({
				try: () =>
					nodeFs.writeFileSync(
						files.caConfig,
						Arr.join(
							[
								"[req]",
								"distinguished_name=dn",
								"x509_extensions=v3_ca",
								"prompt=no",
								"[dn]",
								"CN=toolchain local CA",
								"[v3_ca]",
								"basicConstraints=critical,CA:TRUE",
								"keyUsage=critical,keyCertSign,cRLSign",
								""
							],
							"\n"
						)
					),
				catch: (cause) => failed(step, `${files.caConfig}: ${String(cause)}`)
			})
			yield* succeeded(
				{ ...step, doing: `${step.doing}: generating local macOS CA key` },
				ChildProcess.make(openssl, [
					"ecparam",
					"-name",
					"prime256v1",
					"-genkey",
					"-noout",
					"-out",
					files.caKey
				])
			)
			yield* succeeded(
				{ ...step, doing: `${step.doing}: generating local macOS CA` },
				ChildProcess.make(openssl, [
					"req",
					"-x509",
					"-new",
					"-key",
					files.caKey,
					"-sha256",
					"-days",
					`${certificateDays}`,
					"-config",
					files.caConfig,
					"-out",
					files.caCert
				])
			)
			yield* succeeded(
				{ ...step, doing: `${step.doing}: generating local macOS server key` },
				ChildProcess.make(openssl, [
					"ecparam",
					"-name",
					"prime256v1",
					"-genkey",
					"-noout",
					"-out",
					files.serverKey
				])
			)
			yield* succeeded(
				{ ...step, doing: `${step.doing}: generating local macOS server CSR` },
				ChildProcess.make(openssl, [
					"req",
					"-new",
					"-key",
					files.serverKey,
					"-subj",
					"/CN=localhost",
					"-out",
					files.serverCsr
				])
			)
			yield* Effect.try({
				try: () =>
					nodeFs.writeFileSync(
						files.ext,
						Arr.join(
							[
								"basicConstraints=CA:FALSE",
								"keyUsage=critical,digitalSignature",
								"extendedKeyUsage=serverAuth",
								"subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1",
								""
							],
							"\n"
						)
					),
				catch: (cause) => failed(step, `${files.ext}: ${String(cause)}`)
			})
			yield* succeeded(
				{ ...step, doing: `${step.doing}: signing local macOS server certificate` },
				ChildProcess.make(openssl, [
					"x509",
					"-req",
					"-in",
					files.serverCsr,
					"-CA",
					files.caCert,
					"-CAkey",
					files.caKey,
					"-CAcreateserial",
					"-out",
					files.serverCert,
					"-days",
					`${certificateDays}`,
					"-sha256",
					"-extfile",
					files.ext
				])
			)
			yield* Effect.try({
				try: () => {
					nodeFs.chmodSync(files.caKey, MODE.privateFile)
					nodeFs.chmodSync(files.serverKey, MODE.privateFile)
					nodeFs.rmSync(files.caConfig, { force: true })
					nodeFs.rmSync(files.serverCsr, { force: true })
					nodeFs.rmSync(files.ext, { force: true })
					nodeFs.rmSync(files.serial, { force: true })
				},
				catch: (cause) => failed(step, `securing local TLS keys: ${String(cause)}`)
			})
		})
	)
}

/** Stops member `name` under `dataHome` if its postmaster is running, ignoring an already-stopped or absent directory. */
const stopMemberIfRunning = (
	dataHome: string,
	name: string,
	mode: "fast" | "immediate"
): Effect.Effect<void, never, ChildProcessSpawner.ChildProcessSpawner> => {
	const dataDir = `${dataHome}/${name}`
	if (!unwatched.existsSync(`${dataDir}/postmaster.pid`)) {
		return Effect.void
	}
	const step: Step = { cluster: name, doing: "stopping local PostgreSQL member" }
	return serverBin(step).pipe(
		Effect.flatMap((bin) =>
			ran(
				step,
				ChildProcess.make(`${bin}/pg_ctl`, ["-D", dataDir, "-m", mode, "-w", "stop"], {
					stdin: "ignore"
				})
			)
		),
		Effect.ignore
	)
}

/** Tests non-blocking whether `lockFile` is currently held by a live process via `/usr/bin/lockf -k -s -t 0`. */
const isHoldLive = (
	lockFile: string,
	step: Step
): Effect.Effect<boolean, never, ChildProcessSpawner.ChildProcessSpawner> =>
	ran(
		step,
		ChildProcess.make("/usr/bin/lockf", ["-k", "-s", "-t", "0", lockFile, "/usr/bin/true"])
	).pipe(
		Effect.map((done) => done.code !== 0),
		Effect.orElseSucceed(() => false)
	)

/** Directory holding one lockfile per live process holding `family` on macOS. */
const holdsDirOf = (family: DarwinFamily): string => `${family.stateDir}/holds`

/** Family-level mutex file serializing hold acquisition/release and last-holder member shutdown on macOS. */
const familyLockOf = (family: DarwinFamily): string => `${family.stateDir}/family.lock`

/** Shared-lock file held (`LOCK_SH`) by every live macOS family holder; the reaper waits on `LOCK_EX` for zero holders. */
const activeLockOf = (family: DarwinFamily): string => `${family.stateDir}/active.lock`

/** Exclusive single-instance lock file for a family's detached SIGKILL-proof reaper process. */
const reaperLockOf = (family: DarwinFamily): string => `${family.stateDir}/reaper.lock`

/** Perl one-liner holding a shared kernel flock (`LOCK_SH`) on `$ARGV[0]` until stdin EOF (or parent SIGKILL). */
const SHARED_FLOCK_HOLDER =
	'use Fcntl qw(:flock); open(my $fh, ">>", $ARGV[0]) or die "$!"; flock($fh, LOCK_SH) or die "$!"; $|=1; print "locked\\n"; while (<STDIN>) {}'

/**
 * Perl one-liner for a family's detached reaper: acquires non-blocking `LOCK_EX` on `reaper.lock` (so only one reaper
 * exists per family), then blocks at 0% CPU on `LOCK_EX` of `active.lock`. When all holders exit or are SIGKILLed, it
 * acquires `family.lock`, re-verifies non-blocking `LOCK_EX` on `active.lock` (bailing if a new holder arrived), and
 * stops every running member via `pg_ctl -m fast -w stop`.
 */
const FAMILY_REAPER =
	'use Fcntl qw(:flock); my ($rlock, $flock, $alock, $pgctl, @dirs) = @ARGV; open(my $rfh, ">>", $rlock) or exit 0; flock($rfh, LOCK_EX | LOCK_NB) or exit 0; open(my $afh, ">>", $alock) or exit 0; flock($afh, LOCK_EX) or exit 0; flock($afh, LOCK_UN); open(my $ffh, ">>", $flock) or exit 0; flock($ffh, LOCK_EX) or exit 0; flock($afh, LOCK_EX | LOCK_NB) or exit 0; for my $d (@dirs) { system($pgctl, "-D", $d, "-m", "fast", "-w", "stop") if -f "$d/postmaster.pid"; }'

/** Spawns a detached shared-flock child on `file` whose stdin closes automatically on release or parent SIGKILL. */
const spawnSharedFlock = (file: string) =>
	unwatched.spawn("/usr/bin/perl", ["-e", SHARED_FLOCK_HOLDER, file], {
		detached: true,
		stdio: ["pipe", "pipe", "pipe"]
	})

/** Acquires a shared kernel flock (`LOCK_SH`) on `file` until released or parent SIGKILL. */
const sharedLockAcquired = (
	file: string,
	step: Step
): Effect.Effect<ReturnType<typeof spawnSharedFlock>, ClusterFailed> =>
	Effect.callback<ReturnType<typeof spawnSharedFlock>, ClusterFailed>((resume) => {
		const parent = process.getBuiltinModule("node:path").dirname(file)
		const made = Result.try(() => nodeFs.mkdirSync(parent, { recursive: true }))
		if (Result.isFailure(made)) {
			resume(Effect.fail(failed(step, `${parent}: ${String(made.failure)}`)))
			return
		}
		const child = spawnSharedFlock(file)
		let said = ""
		let complained = ""
		const unmade = (code: number | null, signal: string | null) =>
			resume(
				Effect.fail(
					failed(
						step,
						`shared flock on ${file} exited ${String(code ?? signal)}: ${Str.trim(`${complained}\n${said}`)}`
					)
				)
			)
		child.stderr.setEncoding("utf8").on("data", (text: string) => {
			complained += text
		})
		child.stdout.setEncoding("utf8").on("data", (text: string) => {
			said += text
			if (!Str.includes("\n")(said)) {
				return
			}
			child.stdout.removeAllListeners("data")
			child.removeListener("close", unmade)
			resume(Effect.succeed(child))
		})
		child.once("error", (error) => resume(Effect.fail(failed(step, error.message))))
		child.once("close", unmade)
	})

/** Ensures one detached SIGKILL-proof reaper waits on `active.lock` to stop `family`'s members when all holders die. */
const ensureDarwinReaper = (family: DarwinFamily, pgCtl: string): void => {
	const dirs = Arr.map(family.members, (name) => `${family.dataHome}/${name}`)
	const child = unwatched.spawn(
		"/usr/bin/perl",
		[
			"-e",
			FAMILY_REAPER,
			reaperLockOf(family),
			familyLockOf(family),
			activeLockOf(family),
			pgCtl,
			...dirs
		],
		{ detached: true, stdio: "ignore" }
	)
	child.unref()
}

/**
 * Holds `family` on macOS for the enclosing scope: acquires both a per-hold `lockf` lock under `<state>/holds/` and a
 * shared kernel flock on `<state>/active.lock` inside the family mutex. If every holder is SIGKILLed, the family's
 * detached reaper immediately receives `LOCK_EX` on `active.lock` and stops every member cleanly.
 */
export const darwinFamilyHeld = (
	family: DarwinFamily
): Effect.Effect<void, ClusterFailed, Scope.Scope | ChildProcessSpawner.ChildProcessSpawner> => {
	const step: Step = { cluster: family.name, doing: "holding local macOS family" }
	const holdsDir = holdsDirOf(family)
	const familyLock = familyLockOf(family)
	const acquire = withDarwinLock(
		familyLock,
		step,
		Effect.gen(function* () {
			const shared = yield* sharedLockAcquired(activeLockOf(family), step)
			const id = crypto.randomBytes(holdIdBytes).toString("hex")
			const holder = yield* lockAcquired(`${holdsDir}/${id}.lock`, step).pipe(
				Effect.tapError(() =>
					Effect.sync(() => {
						shared.stdin.end()
					})
				)
			)
			return { holder, shared }
		})
	)
	const release = ({
		holder,
		shared
	}: Readonly<{ holder: LockHolder; shared: ReturnType<typeof spawnSharedFlock> }>) =>
		Effect.ignore(
			withDarwinLock(
				familyLock,
				{ cluster: family.name, doing: "releasing local macOS family hold" },
				Effect.gen(function* () {
					yield* lockReleased(holder)
					Result.try(() => nodeFs.rmSync(holder.file, { force: true }))
					const entries = Result.try(() => unwatched.readdirSync(holdsDir)).pipe(
						Result.getSuccess,
						Option.getOrElse((): ReadonlyArray<string> => [])
					)
					let live = 0
					for (const entry of entries) {
						const path = `${holdsDir}/${entry}`
						if (yield* isHoldLive(path, step)) {
							live += 1
						} else {
							Result.try(() => nodeFs.rmSync(path, { force: true }))
						}
					}
					if (live === 0) {
						yield* Effect.forEach(
							family.members,
							(name) => stopMemberIfRunning(family.dataHome, name, "fast"),
							{ discard: true }
						)
					}
					if (shared.exitCode === null && shared.signalCode === null) {
						shared.stdin.end()
					}
				})
			)
		)
	return Effect.asVoid(Effect.acquireRelease(acquire, release))
}

/**
 * Starts member `name` of `family` on macOS using `initdb` (on first start) and `pg_ctl -w start`, writing baseline
 * socket and TLS certificate paths into `postgresql.conf` (leaving `postgresql.auto.conf` solely for `ALTER SYSTEM`).
 */
export const darwinLeaseStarted = (
	family: DarwinFamily,
	name: string,
	step: Step
): Effect.Effect<void, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> =>
	Effect.gen(function* () {
		const bin = yield* serverBin(step)
		const dataDir = `${family.dataHome}/${name}`
		const socketDir = darwinSocketOf(name)
		const logFile = `${family.stateDir}/${name}.log`
		yield* Effect.try({
			try: () => {
				nodeFs.mkdirSync(family.dataHome, { recursive: true })
				nodeFs.mkdirSync(family.stateDir, { recursive: true })
				nodeFs.mkdirSync(socketRoot(), { recursive: true, mode: MODE.privateDir })
				nodeFs.mkdirSync(socketDir, { recursive: true, mode: MODE.privateDir })
			},
			catch: (cause) => failed(step, `preparing directories for ${name}: ${String(cause)}`)
		})
		if (family.tls) {
			yield* darwinTlsReady(family.statesHome, step)
		}
		if (unwatched.existsSync(`${dataDir}/PG_VERSION`)) {
			const status = yield* ran(
				{ ...step, doing: `${step.doing}: checking ${name} status` },
				ChildProcess.make(`${bin}/pg_ctl`, ["-D", dataDir, "status"], { stdin: "ignore" })
			)
			if (status.code === 0) {
				return
			}
		} else {
			yield* succeeded(
				{ ...step, doing: `${step.doing}: initializing ${name} with initdb` },
				ChildProcess.make(
					`${bin}/initdb`,
					[
						"-D",
						dataDir,
						"-U",
						bootstrapSuperuser(),
						"-A",
						"trust",
						"--encoding=UTF8",
						"--locale-provider=builtin",
						"--builtin-locale=C.UTF-8"
					],
					{ stdin: "ignore" }
				)
			)
			const tls = darwinTlsFiles(family.statesHome)
			const lines = [
				"",
				"# Managed by @bjornpagen/testing/pg (darwin)",
				`unix_socket_directories = '${socketDir}'`,
				"listen_addresses = ''",
				...(family.tls
					? [`ssl_cert_file = '${tls.serverCert}'`, `ssl_key_file = '${tls.serverKey}'`]
					: []),
				""
			]
			yield* Effect.try({
				try: () => nodeFs.appendFileSync(`${dataDir}/postgresql.conf`, Arr.join(lines, "\n")),
				catch: (cause) => failed(step, `${dataDir}/postgresql.conf: ${String(cause)}`)
			})
		}
		yield* succeeded(
			{ ...step, doing: `${step.doing}: starting ${name} with pg_ctl` },
			ChildProcess.make(`${bin}/pg_ctl`, ["-D", dataDir, "-l", logFile, "-w", "start"], {
				stdin: "ignore"
			})
		)
		ensureDarwinReaper(family, `${bin}/pg_ctl`)
	})

/** Restarts member `name` of `family` on macOS if it is currently running (`try-restart` semantics). */
export const darwinLeaseRestarted = (
	family: DarwinFamily,
	name: string,
	step: Step
): Effect.Effect<void, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> =>
	Effect.gen(function* () {
		const bin = yield* serverBin(step)
		const dataDir = `${family.dataHome}/${name}`
		if (!unwatched.existsSync(`${dataDir}/PG_VERSION`)) {
			return
		}
		const status = yield* ran(
			{ ...step, doing: `${step.doing}: checking ${name} status before restart` },
			ChildProcess.make(`${bin}/pg_ctl`, ["-D", dataDir, "status"], { stdin: "ignore" })
		)
		if (status.code !== 0) {
			return
		}
		const logFile = `${family.stateDir}/${name}.log`
		yield* succeeded(
			{ ...step, doing: `${step.doing}: restarting ${name} with pg_ctl` },
			ChildProcess.make(`${bin}/pg_ctl`, ["-D", dataDir, "-l", logFile, "-w", "restart"], {
				stdin: "ignore"
			})
		)
	})

/** Serializes a family or member settle on macOS across processes using `/usr/bin/lockf`. */
export const darwinWithSettleLock = <A, E, R>(
	stateDir: string,
	clusterName: string,
	tag: string,
	effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | ClusterFailed, R> =>
	withDarwinLock(
		`${stateDir}/settle-${tag}.lock`,
		{ cluster: clusterName, doing: `serializing settle ${tag}` },
		effect
	)

/** Best-effort stops any lingering members of family `name` on macOS and removes their socket directories. */
export const darwinStopFamily = (
	dataHome: string,
	name: string
): Effect.Effect<void, never, ChildProcessSpawner.ChildProcessSpawner> =>
	Effect.gen(function* () {
		const entries = Result.try(() => unwatched.readdirSync(dataHome)).pipe(
			Result.getSuccess,
			Option.getOrElse((): ReadonlyArray<string> => [])
		)
		const members = Arr.filter(entries, (entry) => Str.startsWith(`${name}-`)(entry))
		yield* Effect.forEach(members, (member) => stopMemberIfRunning(dataHome, member, "immediate"), {
			discard: true
		})
		for (const member of members) {
			Result.try(() => nodeFs.rmSync(darwinSocketOf(member), { recursive: true, force: true }))
		}
	})
