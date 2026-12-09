import { Effect, type Fiber } from "effect"

/**
 * CPU as the testing library reads it, in milliseconds, two ways: `work`, what a thread or process ran in user mode, its
 * own instructions, the one measure every budget counts (a case's, a need's open, a run's, a fuzz run's, an
 * enumeration's); and `ran`, all it ran, the kernel's work for it among it, the measure of whether it moves
 * (runner/work.ts standingOf's stall leg), which no budget reads.
 *
 * What the kernel runs for a process is the machine's as much as the process's: under memory pressure each page it
 * faults back from compressed swap is decompressed, and each page it allocates past the free ones is first reclaimed,
 * other processes' pages compressed to swap, all of it on the process's CPU as system time. The same work, 2,048 MB
 * of pages touched six times over, ran 151.7 ms in user mode and 2,179.6 ms in the kernel in a unit with room, and
 * 549.7 ms and 41,186.2 ms in a unit whose MemoryHigh held it to 1 GiB, zram behind it (lane TESTRES-READY, cassowary,
 * 2026-11-30, ~/.cache/grizzle/TESTRES-READY-tmp/probe/touch.mjs): nineteen times the system time for the same work.
 * So a budget of all CPU was a budget load spent: den's slice clone, whose open spends 31 s alone, spent its 220 s of
 * CPU at load ~600 and failed its property unopened (grizzle STARCUT's den-net2.log, 2026-11-30).
 *
 * The stated limit of `work`: user-mode CPU still grows with what contends for the caches, never with work the kernel
 * does for the machine. The touch above, nothing but cache misses on pages just faulted in, ran 3.6 times its user-mode
 * CPU under that contention, so a budget of `work` holds a run to its own work within the machine's cache contention,
 * and a budget's headroom answers for that factor. No hardware counter is read: perf_event_paranoid stays at 4, which
 * gives an unprivileged process none (Bjorn, 2026-12-01).
 */
export type Cpu = Readonly<{ work: number; ran: number }>

/** Microseconds in a millisecond, process.cpuUsage's unit. */
export const microsPerMilli = 1000

/** A reading of process.cpuUsage or process.threadCpuUsage, in milliseconds, both ways (Cpu). */
export const cpuOf = (usage: NodeJS.CpuUsage): Cpu => ({
	work: usage.user / microsPerMilli,
	ran: (usage.user + usage.system) / microsPerMilli
})

/** Two readings of CPU summed, both ways. */
export const cpuPlus = (one: Cpu, other: Cpu): Cpu => ({
	work: one.work + other.work,
	ran: one.ran + other.ran
})

/** What `later` holds past `earlier`, both ways. */
export const cpuMinus = (later: Cpu, earlier: Cpu): Cpu => ({
	work: later.work - earlier.work,
	ran: later.ran - earlier.ran
})

/** No CPU. */
export const noCpu: Cpu = { work: 0, ran: 0 }

/**
 * This thread's CPU so far, both ways (Cpu), read exactly: process.threadCpuUsage (getrusage RUSAGE_THREAD) states the
 * thread's runtime as the scheduler last brought it up to date, at its last switch or tick, so a reading taken while the
 * thread runs misses all it ran since, up to a tick; process.cpuUsage (RUSAGE_SELF) brings the calling thread's runtime
 * up to date as it reads the process's, so called first it makes the thread's reading exact. Summed over the brackets a
 * guard's readings are observed in, each opened as the thread woke and closed mid-run, the stale readings left about
 * 0.6 ms of every bracket on the case (200 brackets of 20 ms each with a 1 ms sleep between, lane TEARDOWN, cassowary,
 * 2026-11-30: 118 ms of 4,206 ms left outside them, 32 ms settled, the loop's own sleeps among it), which counted as the
 * case's own CPU, its progress and its budget (work.test.ts aGuardsReadingsAreNoneOfItsWork, resources.test.ts
 * lockedByAnIdleHolderIsHung at load ~550).
 */
export const threadUsageNow = (): Cpu => {
	process.cpuUsage()
	return cpuOf(process.threadCpuUsage())
}

/**
 * The CPU (ms, both ways: Cpu) this process has spent observing its work (observedFrom): its guards' readings of /proc
 * and of the backends around it, and the helper it starts to read socket tables, none of them a case's or a need's. One ledger a process,
 * kept whether or not a watchdog runs in it, so a guard of work no watched case holds (a need's open, judged on a fresh
 * worker before its first case starts the watchdog) leaves its own readings out of that work as a case's guard does:
 * kept by the watchdog alone, a fresh worker's judge counted its readings as the open's, 1.8 ms at the median against
 * the 0.3 ms the open of @bjornpagen/testing/calls callCounting (budget 1 ms) spent, 30 of 32 such opens on fresh
 * caches at grizzle b24548b2 failing (lane S-RUNNER, 2026-12-09); kept in two, the backends' readings made inside a
 * guard's reading counted twice, and a work read past its own CPU (work.test.ts anEarlierChildIsNoneOfTheWork).
 */
type Observing = { spent: Cpu }

declare global {
	var bjornpagenTestingObserving: Observing | undefined
}

/** This process's ledger of observing (Observing), whatever guard made it. */
const observingOf = (): Observing => {
	globalThis.bjornpagenTestingObserving ??= { spent: noCpu }
	return globalThis.bjornpagenTestingObserving
}

/** The CPU this process has spent observing its work (Observing). */
export const observingCpu = (): Cpu => observingOf().spent

/**
 * A span of observing begun now on this thread, and its end: all the CPU the thread spends from now to the end is
 * observing (Observing), whatever spans it holds inside it counted once, as the outer span's.
 */
const observedFrom = (): (() => void) => {
	const ledger = observingOf()
	const before = { spent: ledger.spent, thread: threadUsageNow() }
	return () => {
		ledger.spent = cpuPlus(before.spent, cpuMinus(threadUsageNow(), before.thread))
	}
}

/** `read`'s answer, all the CPU this thread spent in it observing (observedFrom). */
export const observedRead = <A>(read: () => A): A => {
	const end = observedFrom()
	const answer = read()
	end()
	return answer
}

/** What of a fiber runs it: one call a slice, from its resumption to its next suspension (Effect's FiberImpl.runLoop). */
type Slices = { runLoop: (effect: unknown) => unknown }

/** Whether `fiber` runs its slices as Slices states. */
const slicedBy = (fiber: object): fiber is Slices =>
	typeof Reflect.get(fiber, "runLoop") === "function"

/**
 * `effect` run on a fiber of its own, every slice of which is observing (observedFrom), however it is resumed: a timer's
 * callback, a callback's answer, or a Deferred another fiber completes, which resumes the waiter inline on that fiber's
 * stack (Effect's callback resumes call fiber.evaluate), so a guard that judges work beside it, run here, counts none
 * of its own running as that work's, by construction, where islands of observedRead left the plumbing between them on
 * the work: a fresh worker's judge of @bjornpagen/testing/calls callCounting's open (budget 1 ms), resumed inline as the
 * open began, read its work four times before the open ran, 0.3 to 0.6 ms of each reading outside its islands, and
 * counted 1.1 to 2.5 ms of CPU for an open of 0.1 to 0.4 ms (lane S-RUNNER4, 2026-12-09). Only the slices are: what
 * the fiber's end resumes, its joiners' running, stays theirs. The fiber's first slice ends as it begins, so every
 * slice of `effect` is one the fiber runs observed.
 */
export const forkObserved = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<Fiber.Fiber<A, E>> =>
	Effect.forkDetach(
		Effect.withFiber((fiber) => {
			if (!slicedBy(fiber)) {
				return Effect.die(new Error("Effect's fibers no longer run their slices by runLoop"))
			}
			const run = fiber.runLoop
			fiber.runLoop = (next) => observedRead(() => run.call(fiber, next))
			return Effect.andThen(Effect.yieldNow, effect)
		}),
		{ startImmediately: true }
	)

/** This thread's work so far (threadUsageNow's `work`): what a budget of the thread's counts. */
export const threadCpuNow = (): number => threadUsageNow().work
