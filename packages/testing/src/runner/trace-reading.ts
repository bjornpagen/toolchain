import { Effect } from "effect"
import { toolchainTestCache } from "#runner/cache-home.ts"
import type { ChildRecord } from "#runner/child-record.ts"
import { straceWriteCeiling, traceHeldBytes, traceReadPeriodMillis } from "#runner/limits.ts"
import type { Observation } from "#runner/observe.ts"
import type { ChildActs } from "#runner/strace.ts"

/**
 * What the guard (runner/observe.ts, through runner/trace-reader.ts) and its reader thread (runner/trace-reader-thread.ts)
 * share. The reader of a process's watched children's record directories (runner/observe.ts): one thread a process, started
 * with its first watched child, that reads every file of every live child's directory (a Node child's record, each
 * trace a strace of its tree writes) on from where its last reading stopped, a chunk at a time (traceReadChunkBytes),
 * every period (traceReadPeriodMillis) and whenever the guard asks (each drain, each child's exit), and punches what it
 * has read out of the file (fallocate(1) --punch-hole), so a trace holds on the disk only what is not read yet: a
 * strace writes a line whole as its call answers, before its tracee goes on, so a reading made now holds every call the
 * child's tree finished before it. A reading never holds a file whole, and the guard never reads one: what an ended
 * child did is what the thread read of it over its life (runner/child-record.ts ChildRecord). The thread runs beside
 * the guard's own, so it reads a child while a property holds its process's main thread (a long unit, a spawnSync), and
 * the guard waits on it at a reading (Atomics.wait, receiveMessageOnPort) as a call.
 *
 * A file that holds more than traceHeldBytes past what the thread punched (TraceBound: its reader fell behind any
 * strace's writes, or it is no trace) fails its child: every process of the worker's tree started for the child's
 * directory (its strace, its recorder, and theirs) is killed, and the guard's next reading of it throws, naming the
 * file, its bytes and the child, where the trace filled the disk (three gates' traces of 26 to 31 GB on /tmp,
 * 2026-12-05).
 */

/**
 * Where every watched child's record directory is made: toolchain-test's cache (runner/cache-home.ts), on the disk a
 * user's caches share, never the temporary directory, a tmpfs here (three gates' traces filled /tmp, 2026-12-05).
 */
export const childRecordRoot = (): string => `${Effect.runSync(toolchainTestCache)}/children`

/**
 * How many read bytes a file may keep before they are punched out (runner/trace-reader-thread.ts): an eighth of what a
 * worker's traces may hold, so read and unpunched bytes stay far under the bound while a punch (a process) is paid once
 * each that many bytes.
 */
export const PUNCH_BYTES = traceHeldBytes / 8

/** The start of each record directory's name, before its worker's pid: `child-<pid>-…` (runner/trace-reader-thread.ts swept). */
export const CHILD_PREFIX = "child-"

/**
 * A file past its bound (TraceBound): its path, the bytes it held past what was punched out, what every live file of its
 * worker's held together, and the child it is of.
 */
export type Bound = Readonly<{ file: string; held: number; total: number; child: string }>

/** The failure of a child whose record directory's file passed its bound (Bound), as the guard throws it. */
export const traceBoundText = (bound: Bound): string =>
	`TraceBound: ${bound.file}, of the watched child \`${bound.child}\`, held ${String(bound.held)} bytes on the disk past ` +
	`what its reader read and punched out, its worker's traces ${String(bound.total)} together, over the ` +
	`${String(traceHeldBytes)} they may hold (runner/limits.ts traceHeldBytes: strace's write ceiling of ` +
	`${String(straceWriteCeiling)} bytes a second over two reader periods of ${String(traceReadPeriodMillis)} ms); every ` +
	`process started for the child was killed`

/**
 * What a reading of a child's directory gives the guard: the acts its files held since the last reading (each once),
 * and its record's first observation then; past its bound, the bound (once); and at the child's end, its record
 * directory as read over its life (ChildRecord, without `node`, which the guard knows); or the thread's own failure.
 */
export type Reading =
	| Readonly<{
			kind: "read"
			acts: ChildActs
			observation: Observation | undefined
			bound: Bound | undefined
			ended: Omit<ChildRecord, "node"> | undefined
	  }>
	| Readonly<{ kind: "failed"; message: string }>

/** What the guard tells the thread: a child's directory to read, a reading of one (its turn), one to forget. */
export type Told =
	| Readonly<{ kind: "watch"; directory: string; child: string }>
	| Readonly<{ kind: "read"; directory: string; ending: boolean; turn: number }>
	| Readonly<{ kind: "forget"; directory: string }>

/** A reading's answer, by its turn. */
export type Answered = Readonly<{ turn: number; reading: Reading }>

/** Whether a message on the guard's port is a reading's answer (Answered), as only the reader thread posts there. */
export const isAnswered = (message: unknown): message is Answered =>
	typeof message === "object" &&
	message !== null &&
	"turn" in message &&
	typeof message.turn === "number" &&
	"reading" in message

/**
 * The cells of the signal the guard and the thread share (Int32Array over a SharedArrayBuffer): the last turn the thread
 * answered; a cell nothing writes, whose wait is the thread's clock; and the thread's own task id, so the guard, which
 * cannot hear its events while it waits, can tell it has ended (/proc/self/task/<tid> gone).
 */
export const SIGNAL = { answered: 0, clock: 1, task: 2, cells: 3 } as const

/**
 * Sentinel values written to `SIGNAL.task` on platforms without Linux `/proc/thread-self` (such as macOS):
 * `readyNoProc` (-1) wakes `Atomics.wait(signal, SIGNAL.task, 0, ...)` immediately while telling `ended()` not to
 * probe `/proc/self/task/<tid>`, and `exited` (-2) marks a reader thread that has terminated.
 */
export const TASK_STATE = { pending: 0, readyNoProc: -1, exited: -2 } as const
