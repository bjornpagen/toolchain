/**
 * This thread's CPU so far, in milliseconds, read exactly: process.threadCpuUsage (getrusage RUSAGE_THREAD) states the
 * thread's runtime as the scheduler last brought it up to date, at its last switch or tick, so a reading taken while the
 * thread runs misses all it ran since, up to a tick; process.cpuUsage (RUSAGE_SELF) brings the calling thread's runtime
 * up to date as it reads the process's, so called first it makes the thread's reading exact. Summed over the brackets a
 * guard's readings are observed in, each opened as the thread woke and closed mid-run, the stale readings left about
 * 0.6 ms of every bracket on the case (200 brackets of 20 ms each with a 1 ms sleep between, lane TEARDOWN, cassowary,
 * 2026-11-30: 118 ms of 4,206 ms left outside them, 32 ms settled, the loop's own sleeps among it), which counted as the
 * case's own CPU, its progress and its budget (work.test.ts aGuardsReadingsAreNoneOfItsWork, resources.test.ts
 * lockedByAnIdleHolderIsHung at load ~550).
 */
export const threadCpuNow = (): number => {
	process.cpuUsage()
	const spent = process.threadCpuUsage()
	return (spent.user + spent.system) / 1000
}
