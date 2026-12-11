import { Effect, Option, type Scope } from "effect"

/**
 * Claims on verdict keys between concurrent runs of the machine (runner/cli.ts runnerRun): a run due to run a property
 * claims its key first, and a run that finds the key claimed by another waits for its release, then weighs the key
 * again, so two runs never judge one key at once and the second answers from the first's pass. A claim is a Linux
 * abstract unix socket named by its key (`\0toolchain-test/<name>`), bound by its claimant: a bind is exclusive in the
 * network namespace, the first wins and every other fails (EADDRINUSE), and the kernel releases the name when its
 * claimant closes it or its process ends however it ends, so a killed run holds nothing and no file is left. A waiter
 * connects to the name and waits for its connection's end, which the claimant's release makes (it closes its server
 * and every connection it accepted); a refused connection is a name no claimant holds. No file, no poll, no clock.
 */

/** The abstract socket address a claim on `name` binds: a leading NUL, which Linux reads as no path of the file system. */
const addressOf = (name: string): string => `\0toolchain-test/${name}`

/**
 * The claim on `name`, held for the enclosing scope and released when it closes: true once this run's bind of its name
 * took it, false where another process holds it (the bind failed, EADDRINUSE). A bind failing otherwise is a
 * defect: the machine cannot name sockets.
 */
export const claimed = (name: string): Effect.Effect<boolean, never, Scope.Scope> =>
	Effect.flatMap(
		Effect.callback<Option.Option<() => void>>((resume) => {
			const net = process.getBuiltinModule("node:net")
			const accepted = new Set<import("node:net").Socket>()
			const server = net.createServer((socket) => {
				accepted.add(socket)
				socket.once("close", () => accepted.delete(socket))
				socket.on("error", () => socket.destroy())
			})
			server.unref()
			server.once("error", (error: NodeJS.ErrnoException) => {
				resume(error.code === "EADDRINUSE" ? Effect.succeedNone : Effect.die(error))
			})
			server.listen({ path: addressOf(name) }, () => {
				resume(
					Effect.succeedSome(() => {
						server.close()
						for (const socket of accepted) {
							socket.destroy()
						}
					})
				)
			})
		}),
		Option.match({
			onNone: () => Effect.succeed(false),
			onSome: (release) =>
				Effect.as(
					Effect.addFinalizer(() => Effect.sync(release)),
					true
				)
		})
	)

/**
 * Waits until no process holds the claim on `name`: at once where none does (the connection is refused), else when
 * the claimant releases it or ends (the connection ends).
 */
export const released = (name: string): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		const socket = process.getBuiltinModule("node:net").connect({ path: addressOf(name) })
		const done = () => {
			socket.destroy()
			resume(Effect.void)
		}
		socket.once("close", done)
		socket.once("error", done)
		socket.resume()
		return Effect.sync(() => socket.destroy())
	})
