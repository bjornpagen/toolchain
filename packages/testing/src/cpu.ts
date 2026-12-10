import { Context, Effect, type Fiber } from "effect"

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
 * A ledger of this thread's CPU (ms, both ways: Cpu) charged to one account: the process's observing (observingCpu), or
 * a group of needs' opens (runner/opening.ts judgedGroup). What this thread runs is charged to one account at a time,
 * or to none, the process's own (Charging): every slice of a fiber whose context names a ledger (Charged), and every
 * synchronous read observed (observedRead), to that ledger, each read exactly (threadUsageNow) as the charge passes from
 * one account to another, so whatever runs inside a charged stretch is charged once, to the innermost.
 */
export type Ledger = { spent: Cpu }

/**
 * The account this thread is charging now, and its CPU when the charge last passed (threadUsageNow): one a thread, kept
 * on the global object, so every copy of this module a process loads charges alike. None at first: the process's own.
 */
type Charging = { ledger: Ledger | undefined; since: Cpu }

declare global {
	var bjornpagenTestingObserving: Ledger | undefined
	var bjornpagenTestingCharging: Charging | undefined
}

/** This process's ledger of observing: its guards' readings (observedRead) and its judges' fibers (forkObserved). */
const observingOf = (): Ledger => {
	globalThis.bjornpagenTestingObserving ??= { spent: noCpu }
	return globalThis.bjornpagenTestingObserving
}

/** This thread's Charging. */
const chargingOf = (): Charging => {
	globalThis.bjornpagenTestingCharging ??= { ledger: undefined, since: noCpu }
	return globalThis.bjornpagenTestingCharging
}

/**
 * `run`'s answer, all this thread runs in it charged to `ledger` (none: the process's own), and the charge given back to
 * the account it was charging as `run` began, whatever `run` throws. Two exact readings where the charge passes, none
 * where `ledger` is the account already charging, so a stretch charged inside one of its own account costs nothing.
 */
const chargedTo = <A>(ledger: Ledger | undefined, run: () => A): A => {
	const charging = chargingOf()
	const outer = charging.ledger
	if (ledger === outer) {
		return run()
	}
	const passTo = (next: Ledger | undefined) => {
		const now = threadUsageNow()
		if (charging.ledger !== undefined) {
			charging.ledger.spent = cpuPlus(charging.ledger.spent, cpuMinus(now, charging.since))
		}
		charging.ledger = next
		charging.since = now
	}
	passTo(ledger)
	try {
		return run()
	} finally {
		passTo(outer)
	}
}

/**
 * The CPU (ms, both ways: Cpu) this process has spent observing its work: its guards' readings of /proc and of the
 * backends around it, the helper it starts to read socket tables, and its judges' fibers, none of them a case's or a
 * need's. One ledger a process, kept whether or not a watchdog runs in it, so a guard of work no watched case holds (a
 * need's open, judged on a fresh worker before its first case starts the watchdog) leaves its own readings out of that
 * work as a case's guard does: kept by the watchdog alone, a fresh worker's judge counted its readings as the open's,
 * 1.8 ms at the median against the 0.3 ms the open of @bjornpagen/testing/calls callCounting (budget 1 ms) spent, 30 of
 * 32 such opens on fresh caches at grizzle b24548b2 failing (lane S-RUNNER, 2026-12-09); kept in two, the backends'
 * readings made inside a guard's reading counted twice, and a work read past its own CPU (work.test.ts
 * anEarlierChildIsNoneOfTheWork).
 */
export const observingCpu = (): Cpu => observingOf().spent

/** `read`'s answer, all the CPU this thread spent in it observing (Ledger), once however many reads it holds. */
export const observedRead = <A>(read: () => A): A => chargedTo(observingOf(), read)

/**
 * The ledger the slices of a fiber are charged to (Ledger), read off its context, which every fiber it forks inherits:
 * none, the process's own, unless the fiber was forked charged (forkCharged). Private, so no fiber's charge changes
 * while it runs: a slice is charged as its fiber's context reads when it begins.
 */
const Charged = Context.Reference<Ledger | undefined>("@bjornpagen/testing/cpu/Charged", {
	defaultValue: () => undefined
})

/** What of a fiber runs it: one call a slice, from its resumption to its next suspension (Effect's FiberImpl.runLoop). */
type Slices = { runLoop: (effect: unknown) => unknown; context: Context.Context<never> }

/** The mark of a fibers' prototype whose slices are charged (chargeSlicesOf), so no copy of this module charges twice. */
const SLICES_CHARGED = Symbol.for("@bjornpagen/testing/cpu slices charged")

/** Whether `prototype`, a fiber's, runs its slices as Slices states. */
const slicedBy = (prototype: object | null): prototype is Slices =>
	prototype !== null && typeof Reflect.get(prototype, "runLoop") === "function"

/**
 * Makes every slice of every fiber of `fiber`'s runtime charged to its fiber's ledger (Charged): its prototype's runLoop,
 * once a process, wrapped in chargedTo. A slice of a fiber the process charges nothing to, every property's and the
 * runner's own, reads its context's one reference and runs on; a slice of a charged fiber run inline inside another's,
 * a waiter resumed on the stack of the fiber that completes what it waits for (Effect's callback resumes call
 * fiber.evaluate) or a fiber forked to start at once, is charged to its own ledger and its caller's charge resumes after
 * it, so each slice is charged to its own fiber's account, however it is resumed.
 */
const chargeSlicesOf = (fiber: object): Effect.Effect<void> => {
	const prototype = Reflect.getPrototypeOf(fiber)
	if (!slicedBy(prototype)) {
		return Effect.die(new Error("Effect's fibers no longer run their slices by runLoop"))
	}
	if (Reflect.has(prototype, SLICES_CHARGED)) {
		return Effect.void
	}
	const run = prototype.runLoop
	prototype.runLoop = function (this: Slices, effect: unknown) {
		return chargedTo(Context.get(this.context, Charged), () => run.call(this, effect))
	}
	Reflect.set(prototype, SLICES_CHARGED, true)
	return Effect.void
}

/**
 * `effect` run on a fiber of its own, forked now and started at once, every slice of which, and of every fiber it forks,
 * is charged to `ledger` (Charged), however it is resumed; what its end resumes, its joiners' running, stays theirs.
 */
export const forkCharged = <A, E, R>(
	ledger: Ledger,
	effect: Effect.Effect<A, E, R>
): Effect.Effect<Fiber.Fiber<A, E>, never, R> =>
	Effect.withFiber((fiber) =>
		fiber.pipe(
			chargeSlicesOf,
			Effect.andThen(
				Effect.provideService(
					Effect.forkDetach(effect, { startImmediately: true }),
					Charged,
					ledger
				)
			)
		)
	)

/**
 * `effect` run on a fiber every slice of which is observing (observingCpu), however it is resumed: a timer's callback,
 * a callback's answer, or a Deferred another fiber completes, which resumes the waiter inline on that fiber's stack, so
 * a guard that judges work beside it, run here, counts none of its own running as that work's, by construction, where
 * islands of observedRead left the plumbing between them on the work: a fresh worker's judge of
 * @bjornpagen/testing/calls callCounting's open (budget 1 ms), resumed inline as the open began, read its work four
 * times before the open ran, 0.3 to 0.6 ms of each reading outside its islands, and counted 1.1 to 2.5 ms of CPU for an
 * open of 0.1 to 0.4 ms (lane S-RUNNER4, 2026-12-09).
 */
export const forkObserved = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<Fiber.Fiber<A, E>> =>
	forkCharged(observingOf(), effect)

/** This thread's work so far (threadUsageNow's `work`): what a budget of the thread's counts. */
export const threadCpuNow = (): number => threadUsageNow().work
