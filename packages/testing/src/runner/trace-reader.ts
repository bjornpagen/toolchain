import type { MessagePort, Worker as ThreadWorker } from "node:worker_threads"
import { runnerLimits, traceReadPeriodMillis } from "#runner/limits.ts"
import {
	childRecordRoot,
	isAnswered,
	type Reading,
	SIGNAL,
	TASK_STATE,
	type Told
} from "#runner/trace-reading.ts"

/**
 * The reader as the guard holds it: started as its worker readies (`start`); whether it can read (`ready`: its
 * directories' root, or why it cannot, a child then no watched one); a child's directory watched, read now (Reading),
 * or forgotten.
 */
type TraceReader = Readonly<{
	start: () => void
	ready: () => Readonly<{ kind: "ready"; root: string }> | Readonly<{ kind: "failed"; why: string }>
	watch: (directory: string, child: string) => void
	read: (directory: string, ending: boolean) => Reading
	forget: (directory: string) => void
}>

/** The thread as started: its port, the signal it answers on, the last turn asked, and its root. */
type Started = Readonly<{
	port: MessagePort
	signal: Int32Array
	turn: { at: number }
	root: string
}>

/**
 * The guard's reader (TraceReader; runner/trace-reading.ts), its thread (runner/trace-reader-thread.ts) started by
 * `Thread` (worker_threads' Worker as it was before the guard wrapped it, so the thread is the runner's own, no
 * property's) as the worker readies, before any unit, so the thread has stated its task, or its start has failed (an
 * event, heard while the worker readies), before a child is watched; a child is watched only by a thread that stated
 * its task (waited for at most a case's deadline, runner/limits.ts, past which the child is no watched one), so no
 * reading waits on a thread that never ran. A reading posts its turn and waits on the thread's answer,
 * so it holds every call the child finished before it; while it waits it hears none of the thread's events, so each
 * period it asks /proc, by `exists` (node:fs existsSync as it was before the guard wrapped it), whether the thread's
 * task still runs, and a thread that has ended answers its reading as failed.
 */
export const traceReaderOf = (
	Thread: typeof ThreadWorker,
	exists: (path: string) => boolean
): TraceReader => {
	const threads = process.getBuiltinModule("node:worker_threads")
	let started: Started | undefined
	let failure: string | undefined
	const start = (): void => {
		if (started !== undefined || failure !== undefined) {
			return
		}
		let root: string
		try {
			root = childRecordRoot()
		} catch (error) {
			failure = `the cache that holds watched children's records has no place: ${String(error)}`
			return
		}
		const channel = new threads.MessageChannel()
		const signal = new Int32Array(
			new SharedArrayBuffer(SIGNAL.cells * Int32Array.BYTES_PER_ELEMENT)
		)
		try {
			const reader = new Thread(new URL("./trace-reader-thread.ts", import.meta.url), {
				workerData: { port: channel.port2, signal, root },
				transferList: [channel.port2]
			})
			reader.once("error", (error) => {
				failure = failure ?? `the trace reader thread failed: ${String(error)}`
			})
			reader.once("exit", () => {
				failure = failure ?? "the trace reader thread ended"
				Atomics.store(signal, SIGNAL.task, TASK_STATE.exited)
				Atomics.notify(signal, SIGNAL.answered)
			})
			reader.unref()
		} catch (error) {
			failure = `the trace reader thread could not start: ${String(error)}`
			return
		}
		channel.port1.unref()
		started = { port: channel.port1, signal, turn: { at: 0 }, root }
	}
	/**
	 * Whether the thread has ended: on Linux its positive task id gone from /proc, or on taskless platforms (macOS) the
	 * exited sentinel or recorded exit failure.
	 */
	const ended = (signal: Int32Array): boolean => {
		const task = Atomics.load(signal, SIGNAL.task)
		if (task > TASK_STATE.pending) {
			return !exists(`/proc/self/task/${String(task)}`)
		}
		return task === TASK_STATE.exited || failure !== undefined
	}
	const told = (message: Told): void => {
		started?.port.postMessage(message, [])
	}
	return {
		start,
		ready: () => {
			start()
			if (failure !== undefined || started === undefined) {
				return { kind: "failed", why: failure ?? "the trace reader thread did not start" }
			}
			const waiting = Atomics.wait(
				started.signal,
				SIGNAL.task,
				TASK_STATE.pending,
				runnerLimits.deadline
			)
			return waiting === "timed-out"
				? {
						kind: "failed",
						why: `the trace reader thread stated no task within the case deadline (${String(runnerLimits.deadline)} ms)`
					}
				: { kind: "ready", root: started.root }
		},
		watch: (directory, child) => {
			told({ kind: "watch", directory, child })
		},
		forget: (directory) => {
			told({ kind: "forget", directory })
		},
		read: (directory, ending) => {
			if (started === undefined) {
				return { kind: "failed", message: failure ?? "the trace reader thread did not start" }
			}
			const { port, signal, turn } = started
			turn.at += 1
			const asked = turn.at
			told({ kind: "read", directory, ending, turn: asked })
			for (
				let seen = Atomics.load(signal, SIGNAL.answered);
				seen < asked;
				seen = Atomics.load(signal, SIGNAL.answered)
			) {
				if (
					Atomics.wait(signal, SIGNAL.answered, seen, traceReadPeriodMillis) === "timed-out" &&
					ended(signal)
				) {
					return {
						kind: "failed",
						message: `the trace reader thread ended before it read ${directory}`
					}
				}
			}
			for (
				let got = threads.receiveMessageOnPort(port);
				got !== undefined;
				got = threads.receiveMessageOnPort(port)
			) {
				const answered: unknown = got.message
				if (isAnswered(answered) && answered.turn === asked) {
					return answered.reading
				}
			}
			return { kind: "failed", message: `the reader thread answered no reading of ${directory}` }
		}
	}
}
