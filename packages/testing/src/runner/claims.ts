import { Effect, Option, Result, type Scope, String as Str } from "effect"

/**
 * Claims on verdict keys between concurrent runs of the machine (runner/cli.ts admittedBy): a claim on a key means a
 * run's search of it holds a worker now. A run claims a property's key once its search first sends a unit to a worker,
 * never while it waits in its run's queue; a run that finds the key claimed by another, before its search or as it
 * begins, waits for its release, then weighs the key again, so two runs never judge one key at once, the second
 * answers from the first's pass, and no run waits on another's queue. On Linux a claim is an abstract unix socket named
 * by its key (`\0toolchain-test/<name>`), exclusive in the network namespace and released by the kernel on exit. On
 * macOS (which lacks abstract sockets), a claim pairs a short filesystem socket under `/private/tmp/tc-claims-<uid>`
 * with an exclusive `/usr/bin/lockf` sidecar lock held across a stdin-piped child, so a killed claimant drops the
 * kernel lock and closes every waiter's connection immediately. Neither the server nor a waiter's accepted connection
 * keeps the claimant's process alive. No poll, no clock.
 */

/**
 * @formatConstant hex prefix length for filesystem claim socket names (24 hex chars = 96 bits), keeping
 * `/private/tmp/tc-claims-<uid>/<hash>.sock` well under macOS's 104-byte `sun_path` limit
 */
const claimHashChars = 24

/**
 * @formatConstant POSIX directory mode 0o700 (448) for the per-user claim socket directory on non-Linux hosts
 */
const privateDirMode = 448

/** Command run under `/usr/bin/lockf` to hold a kernel lock until stdin reaches EOF (normal release or SIGKILL). */
const LOCK_HOLDER = "echo locked; while read -r _; do :; done"

/** The abstract socket address on Linux, or the short filesystem socket + lock paths on non-Linux hosts. */
const claimPathsOf = (name: string): Readonly<{ socket: string; lock: Option.Option<string> }> => {
	if (process.platform === "linux") {
		return { socket: `\0toolchain-test/${name}`, lock: Option.none() }
	}
	const os = process.getBuiltinModule("node:os")
	const crypto = process.getBuiltinModule("node:crypto")
	const uid = os.userInfo().uid
	const base =
		process.platform === "darwin"
			? `/private/tmp/tc-claims-${String(uid)}`
			: `${os.tmpdir()}/tc-claims-${String(uid)}`
	const hash = Str.slice(0, claimHashChars)(crypto.createHash("sha256").update(name).digest("hex"))
	return { socket: `${base}/${hash}.sock`, lock: Option.some(`${base}/${hash}.lock`) }
}

/** Non-blocking exclusive kernel lock on `lockFile` via `/usr/bin/lockf -k -s -t 0`; none if another live process holds it. */
const tryLockf = (lockFile: string): Effect.Effect<Option.Option<() => void>> =>
	Effect.callback<Option.Option<() => void>>((resume) => {
		const fs = process.getBuiltinModule("node:fs")
		const path = process.getBuiltinModule("node:path")
		const spawn = process.getBuiltinModule("node:child_process").spawn
		try {
			fs.mkdirSync(path.dirname(lockFile), { recursive: true, mode: privateDirMode })
		} catch (error) {
			resume(Effect.die(error))
			return
		}
		const child = spawn(
			"/usr/bin/lockf",
			["-k", "-s", "-t", "0", lockFile, "/bin/sh", "-c", LOCK_HOLDER],
			{
				detached: true,
				stdio: ["pipe", "pipe", "ignore"]
			}
		)
		child.unref()
		let settled = false
		let out = ""
		const release = () => {
			if (child.exitCode === null && child.signalCode === null) {
				child.stdin.end()
			}
		}
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			out += chunk
			if (!settled && Str.includes("\n")(out)) {
				settled = true
				resume(Effect.succeedSome(release))
			}
		})
		child.once("error", (error) => {
			if (!settled) {
				settled = true
				resume(Effect.die(error))
			}
		})
		child.once("close", () => {
			if (!settled) {
				settled = true
				resume(Effect.succeedNone)
			}
		})
		return Effect.sync(release)
	})

/**
 * The claim on `name`, held for the enclosing scope and released when it closes: true once this run's bind of its name
 * took it, false where another process holds it (the bind failed, EADDRINUSE, or lockf refused). A bind failing
 * otherwise is a defect: the machine cannot name sockets. A claim interrupted before its bind answered closes its
 * server, so an interrupted claim holds nothing.
 */
export const claimed = (name: string): Effect.Effect<boolean, never, Scope.Scope> => {
	const paths = claimPathsOf(name)
	const bindServer = (unlock: () => void): Effect.Effect<Option.Option<() => void>> =>
		Effect.callback<Option.Option<() => void>>((resume) => {
			const net = process.getBuiltinModule("node:net")
			const fs = process.getBuiltinModule("node:fs")
			if (Option.isSome(paths.lock)) {
				Result.try(() => fs.rmSync(paths.socket, { force: true }))
			}
			const accepted = new Set<import("node:net").Socket>()
			const server = net.createServer((socket) => {
				socket.unref()
				accepted.add(socket)
				socket.once("close", () => accepted.delete(socket))
				socket.on("error", () => socket.destroy())
			})
			server.unref()
			const release = () => {
				server.close()
				for (const socket of accepted) {
					socket.destroy()
				}
				if (Option.isSome(paths.lock)) {
					Result.try(() => fs.rmSync(paths.socket, { force: true }))
				}
				unlock()
			}
			server.once("error", (error: NodeJS.ErrnoException) => {
				unlock()
				resume(error.code === "EADDRINUSE" ? Effect.succeedNone : Effect.die(error))
			})
			server.listen({ path: paths.socket }, () => {
				resume(Effect.succeedSome(release))
			})
			return Effect.sync(release)
		})

	const acquired = Option.match(paths.lock, {
		onNone: () => bindServer(() => undefined),
		onSome: (lockFile) =>
			Effect.flatMap(
				tryLockf(lockFile),
				Option.match({
					onNone: () => Effect.succeedNone,
					onSome: (unlock) => bindServer(unlock)
				})
			)
	})

	return Effect.flatMap(
		acquired,
		Option.match({
			onNone: () => Effect.succeed(false),
			onSome: (release) =>
				Effect.as(
					Effect.addFinalizer(() => Effect.sync(release)),
					true
				)
		})
	)
}

/**
 * Whether a process holds the claim on `name`, read by connecting to it: none where the connection is refused (no
 * claimant holds it); else the wait for its release, which ends when the claimant releases it or ends (the connection
 * ends), however long after this answer.
 */
export const holderOf = (name: string): Effect.Effect<Option.Option<Effect.Effect<void>>> =>
	Effect.callback<Option.Option<Effect.Effect<void>>>((resume) => {
		const paths = claimPathsOf(name)
		const socket = process.getBuiltinModule("node:net").connect({ path: paths.socket })
		let ended = false
		const waiters: Array<() => void> = []
		const end = () => {
			if (ended) {
				return
			}
			ended = true
			socket.destroy()
			for (const waiter of waiters) {
				waiter()
			}
		}
		socket.once("error", () => {
			end()
			resume(Effect.succeedNone)
		})
		socket.once("connect", () => {
			socket.once("close", end)
			resume(
				Effect.succeedSome(
					Effect.callback<void>((waited) => {
						if (ended) {
							waited(Effect.void)
							return
						}
						waiters.push(() => waited(Effect.void))
						return Effect.sync(() => socket.destroy())
					})
				)
			)
		})
		socket.resume()
		return Effect.sync(() => socket.destroy())
	})
