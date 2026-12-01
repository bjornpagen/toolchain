import { Array as Arr, Effect, Fiber, FileSystem, Result, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { element, finite } from "#gen.ts"
import { unitAwaited } from "#pg/server.ts"
import { waitedOnNow } from "#runner/work.ts"

/**
 * What server.test.ts drives: a manager's client awaited as a declared wait (unitAwaited), stood in for by a process
 * that blocks on its own, reading a FIFO until the property writes it a line, then exiting as drawn, so the client is
 * waiting for as long as the property holds it, whatever the machine's load.
 */

/** How the client that stands in for a manager's exits once released: 0, or a failure. */
export const exits = finite((source): 0 | 1 => source.draw(element([0, 1] as const)))

/** The unit the stand-in client is said to wait on. */
const UNIT = "server.fixtures.ts-awaited.service"

/** How many of this process's open declared waits wait on UNIT. */
const waitingOnTheUnit = (): number =>
	Arr.filter(waitedOnNow(), Str.startsWith(`the unit ${UNIT},`)).length

/**
 * The stand-in client awaited (unitAwaited) in `directory`, released once the property has read the process's declared
 * waits while it blocks: those that wait on its unit then and once it has ended, and whether it succeeded.
 */
export const awaitedWhileBlocked = (directory: string, code: 0 | 1) =>
	Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const fs = yield* FileSystem.FileSystem
		const fifo = `${directory}/release`
		yield* Effect.orDie(spawner.exitCode(ChildProcess.make("mkfifo", [fifo])))
		const client = yield* Effect.forkChild(
			Effect.result(
				unitAwaited(
					{ cluster: "server.fixtures.ts", doing: "standing in for a manager's client" },
					UNIT,
					ChildProcess.make("/bin/sh", [
						"-c",
						'read -r _ < "$1"; exit "$2"',
						"sh",
						fifo,
						String(code)
					])
				)
			)
		)
		yield* Effect.yieldNow
		const during = waitingOnTheUnit()
		yield* Effect.orDie(fs.writeFileString(fifo, "go\n"))
		const ended = yield* Fiber.join(client)
		return { during, after: waitingOnTheUnit(), succeeded: Result.isSuccess(ended) }
	})
