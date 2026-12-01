/**
 * A client of the account's manager awaited by the cluster's code (pg/server.ts unitAwaited: a lease's start, a
 * member's start or restart, a settle) is a declared wait on the unit's work for as long as it runs, and no longer,
 * however it exits, so a worker's first need that brings its member up is never read as a case standing still while
 * the manager works. A process that blocks on its own until the property releases it stands in for the client
 * (server.fixtures.ts awaitedWhileBlocked). Oracle: stated in the property.
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { awaitedWhileBlocked, exits } from "#pg/server.fixtures.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"

export const aManagersClientIsAwaitedDeclared = property.exhaust(exits, {
	box: "a stand-in client that blocks until released, then exits 0 or 1",
	needs: { directory: Scratch.dir },
	situations: [],
	check:
		({ directory }) =>
		(code) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const seen = yield* awaitedWhileBlocked(scratch, code)
				assert.deepEqual(seen, { during: 1, after: 0, succeeded: code === 0 })
			}),
	oracle: {
		kind: "specification",
		name: "while the client blocks, one declared wait names its unit; once it has exited, none does, and the wait's outcome is the client's"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/pg/server.ts",
			original: `\twaitingOn(\`the unit \${unit}, \${step.doing}\`)(succeeded(step, command))\n`,
			replacement: "\tsucceeded(step, command)\n",
			why: "A worker waiting on a unit of the manager, its member's start or a settle that outlasts a stall window, declares no wait, so its first case is judged hung with its tree idle and 0.0 s in declared waits (FOLDHANG's (b), grizzle's census 6 and 7); the property fails."
		}
	]
})
