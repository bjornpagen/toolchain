import { Effect, Stream, String as Str } from "effect"
import type { ChildProcessSpawner } from "effect/process"
import { type ClusterFailed, failed, psql, psqlSignIn, ran, serverBin } from "#pg/server.ts"
import type { PgMember } from "#pg/settle.ts"

/**
 * What a psql script did on a member (psqlOn): ran to its end, with what it printed (each row one unaligned line, its
 * columns separated by `|`) and what it wrote to stderr (the server's report of each refusal a part of the script that
 * sets ON_ERROR_STOP off passed over, and the script's own `\warn` lines); or was refused by the server, psql stopping
 * at the refusal (ON_ERROR_STOP), with the server's verbose report.
 */
export type PsqlRan =
	| Readonly<{ kind: "ran"; output: string; report: string }>
	| Readonly<{ kind: "refused"; report: string }>

/**
 * psql's exit status when the server refused a statement of a script it runs with ON_ERROR_STOP.
 *
 * @limitKind published
 * @owner PostgreSQL 19.0's psql
 * @unit exit status
 * @scope a psql run of a script with ON_ERROR_STOP set
 * @constraint protocol
 * @source https://www.postgresql.org/docs/19/app-psql.html#id-1.9.4.20.7
 * @quote psql returns 0 to the shell if it finished normally, 1 if a fatal error of its own occurs (e.g., out of memory, file not found), 2 if the connection to the server went bad and the session was not interactive, or 3 if an error occurred in a script and the variable ON_ERROR_STOP was set.
 * @verified 2026-12-01
 */
const refusedStatus = 3

/**
 * `script` run by psql on its standard input in `database` on `member` as `role` (server.ts psqlSignIn: over the
 * member's socket, which admits the account as any role by peer authentication, no secret handed; no psqlrc, stopping
 * at the first refusal with the server's verbose report), the server's own psql (server.ts serverBin): as one session,
 * so a whole file of statements, a migration's, reaches the server as psql sends it. A refusal the script lets stop it
 * is its result (PsqlRan refused), never a failure; any other exit (psql gone, the sign-in refused) fails, with what
 * psql said. No declared wait: psql is a child of the process, and its backend, the peer of psql's socket, is the
 * process tree's work (runner/backends.ts).
 */
export const psqlOn = (
	member: PgMember,
	session: Readonly<{ database: string; role: string; script: string }>
): Effect.Effect<PsqlRan, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> =>
	Effect.gen(function* () {
		const step = {
			cluster: member.name,
			doing: `running psql in ${session.database} as ${session.role}`
		}
		const bin = yield* serverBin(step)
		const done = yield* ran(
			step,
			psql(
				bin,
				psqlSignIn({ socket: member.socket, port: member.port }, session.role, session.database),
				{ stdin: Stream.make(new TextEncoder().encode(session.script)) }
			)
		)
		if (done.code === 0) {
			const finished: PsqlRan = { kind: "ran", output: done.stdout, report: done.stderr }
			return finished
		}
		if (done.code === refusedStatus) {
			const refused: PsqlRan = { kind: "refused", report: Str.trim(done.stderr) }
			return refused
		}
		return yield* failed(step, `psql exited ${done.code}: ${Str.trim(done.stderr)}`)
	})
