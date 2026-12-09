import type { FromWorker } from "#runner/protocol.ts"

/**
 * The IPC channel a pool's worker was forked with (runner/pool.ts forks it with one), read once as the worker's entry
 * starts (runner/worker-entry.ts), before any module of it but this one loads: a worker run without one fails at once.
 * This module loads nothing at run time (its import is a type's), so the guard installed beside it is still the
 * worker's first act.
 */
const channel = process.send?.bind(process)

if (channel === undefined) {
	throw new Error(
		"a worker runs only as a pool's child, over the IPC channel the pool forks it with"
	)
}

/**
 * Sends a message to the parent, now, over the worker's channel: the one sender of every message a worker sends
 * (protocol.ts FromWorker), the guard's observations (runner/worker-entry.ts) and the worker's own (runner/worker.ts).
 */
export const toParent = (message: FromWorker): void => {
	channel(message)
}
