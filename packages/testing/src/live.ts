import { isMainThread } from "node:worker_threads"
import {
	Array as Arr,
	Clock,
	Duration,
	Effect,
	type Exit,
	Fiber,
	Option,
	Record as Rec,
	Result,
	Tracer
} from "effect"
import { type Cpu, type Ledger, microsPerMilli, noCpu } from "#cpu.ts"
import { wrapped } from "#runner/intercept.ts"
import { stalledShareOfCpu, yieldGraceTurns } from "#runner/limits.ts"
import { unwatched } from "#runner/observe.ts"
import {
	type Bound,
	chargedWork,
	deadlineBound,
	enterWait,
	firstWindowOf,
	judgeOf,
	leaveWait,
	noWaits,
	type Overrun,
	overrunText,
	overspent,
	ownUsage,
	mainThreadWork,
	ownWork,
	processWork,
	quietSince,
	quietStill,
	quietWork,
	readingOf,
	reapedMark,
	reapedNow,
	type StallWindow,
	standingOf,
	TICK_MILLIS,
	type TreeWork,
	waitedBy,
	waitEntered,
	waitLeft,
	type Waits
} from "#runner/work.ts"

/**
 * How long the main thread may go without answering the watchdog once a case in flight has passed the moment its
 * guard would have stopped it (live.ts's watchdog). A live thread answers a ping as soon as the synchronous work it is
 * in yields, so this bounds how long a live case may hold the thread past that moment, not the case's hang limit. A
 * Node 26 thread cannot be stopped inside synchronous JavaScript without aborting the process, so a case that never
 * yields ends its process here, and this grace is what separates it from one that is merely slow.
 *
 * @limitKind measured
 * @owner the choice-stream testing library (live.ts's watchdog)
 * @unit milliseconds
 * @scope every case a search runs on a process's main thread, once it is past its hang limit
 * @evidence packages/testing/out/watchdog-grace/20261116T064618/ in the toolchain's checkout on cassowary
 *   (/Users/bjorn/Documents/toolchain), the uncommitted record of `sh run.sh` there: probe.mjs, whose worker pings the
 *   main thread as the watchdog does (postMessage, the answer through shared memory) while the main thread runs
 *   synchronous segments that allocate, between yields; alone-1.json to alone-3.json and together-1.json to
 *   together-4.json, every ping's latency; runs.log and environment.txt. packages/testing/src/blocking.test.ts
 *   re-verifies the grace's use: its well-behaved bodies hold the main thread past their hang limit and are never
 *   ended, and its runaways end within their limit and this grace
 * @observed 2026-11-16 06:46:22 to 06:47:27 UTC
 * @environment cassowary, Ubuntu 26.04.1 (Linux 7.0.0-1016-aws) on an AWS Graviton3 (Neoverse-V1, arm64) instance with
 *   64 logical CPUs and 247 GiB, Node 26.13.1; load average 105 to 155 from other sessions throughout
 * @workload seven runs, three of 15 s one after another and four of 20 s at once; in each the main thread runs
 *   synchronous segments of 1, 5, 20, 50, 100 and 200 ms in turn, allocating throughout, and the worker sends its next
 *   ping after a random wait of 0 to 20 ms once the last is answered: 1,436 pings
 * @result per run p50 46 to 49 ms, p99 197 to 200 ms, slowest 198.7 to 201.0 ms; the slowest answer of all 201.0 ms. A
 *   ping waits for the segment in flight, so every answer came within the longest segment, 200 ms, and the machine's
 *   scheduling delay. No errors; the watchdog's own cost per case was not measured again
 * @decision 5 s is 24 times the slowest answer seen and allows a live case a synchronous segment of seconds past its
 *   moment; a case past its moment is a hang whichever way it ends, so the grace only decides whether its verdict is
 *   the guard's typed one or the watchdog's report. Kept at the old record's value, whose slowest answer, 386 ms on a
 *   macOS VM loaded four to six times over its ten cores, shows the machine sets the latency
 * @revalidate a Node or V8 upgrade; a different machine; a suite whose property holds the thread in one synchronous
 *   segment for seconds; a process the watchdog ended whose report shows a case that yields
 */
export const watchdogGraceMillis = 5000

/**
 * How long a search waits on a hung case's cleanup, on the live clock, before it reports the hang or goes on to its next
 * case (live.ts's awaitWithinGrace). The case stays among the fibers its search awaits before it returns, so a cleanup
 * past the grace delays the search's end and never outlives it.
 *
 * @limitKind provisional
 * @owner the choice-stream testing library (live.ts, a hung case's cleanup)
 * @unit seconds
 * @scope the cleanup of each case a search stops as hung, before the search reports or runs its next case
 * @guards without it a search waits on a hung case's cleanup for as long as the cleanup takes, so a cleanup that
 *   itself hangs holds the hang's report, and the next case, until the gate's progress watch
 * @measure time the cleanup of every case the library's and the consumers' suites stop as hung (their releases: a
 *   fiber's finalizers, a database schema's drop), on cassowary, with the suites running at their usual width; the
 *   grace is the slowest cleanup seen, with its headroom stated, and never shorter than the slowest release the report
 *   margin is measured against
 * @origin written with no evidence before the testing library came into this repository as one package in 20b4112
 *   (2026-11-13), from grizzle's, superstarter's and edullm's copies
 * @recorded 2026-11-16
 */
const hungCleanupGraceSeconds = 5

/** A sleep on the live clock, whatever clock the caller runs under: a hang guard must not wait on a TestClock. */
export const liveSleep = (duration: Duration.Input) =>
	Effect.sleep(duration).pipe(Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()))

/**
 * The live clock's time, whatever clock the caller runs under. Read here alone: a guard's readings of the work it judges
 * (overrun), a declared wait's span, a stopwatch's start; no module outside this one and runner/work.ts holds a reading
 * of it (the testing plugin's no-wall-clock-verdict counts each of this module's readers as a read of the clock), so no
 * verdict rests on the machine's speed.
 */
const liveMillis = Clock.currentTimeMillis.pipe(
	Effect.provideService(Clock.Clock, Clock.Clock.defaultValue())
)

/** The live clock's time, read where no effect runs: a tracer's span as it opens (spansOpenOver). */
const liveMillisNow = (): number => Clock.Clock.defaultValue().currentTimeMillisUnsafe()

/**
 * A stopwatch on the live clock from now, for what a report states and a scheduler estimates (how long a run, a case or
 * a worker's unit took), never a verdict, which a guard judges by the work it reads (overrun): `elapsed` is the
 * milliseconds since it started, as an effect, and `elapsedNow` the same where no effect runs.
 */
export type Stopwatch = Readonly<{ elapsed: Effect.Effect<number>; elapsedNow: () => number }>

/** A Stopwatch started now, read in nanoseconds, so a case of a fraction of a millisecond is measured as one. */
export const stopwatch: Effect.Effect<Stopwatch> = Effect.sync(() => {
	const clock = Clock.Clock.defaultValue()
	const started = clock.currentTimeNanosUnsafe()
	const since = () => Number(clock.currentTimeNanosUnsafe() - started) / 1e6
	return { elapsed: Effect.sync(since), elapsedNow: since }
})

/**
 * A sleep on the live clock until it reads `moment`, in milliseconds since the epoch, or later. A timer may fire a
 * millisecond before the clock reads its moment, so the sleep sleeps again until it does, and whatever reads the clock
 * once it has ended finds the moment passed.
 */
const liveSleepUntil = (moment: number): Effect.Effect<void> =>
	Effect.flatMap(liveMillis, (now) =>
		now >= moment
			? Effect.void
			: Duration.millis(moment - now).pipe(liveSleep, Effect.andThen(liveSleepUntil(moment)))
	)

/**
 * How long a search waits on a hung case's cleanup, on the live clock, before it reports the hang or goes on to its next
 * case: hungCleanupGraceSeconds. The case stays among the fibers its search awaits before it
 * returns (explore.ts withCaseLives), so a cleanup past the grace delays the search's end and never outlives it.
 */
export const HUNG_CLEANUP_GRACE = Duration.seconds(hungCleanupGraceSeconds)

/** Interrupts a fiber without waiting for its cleanup: its caller keeps the fiber and awaits it later. */
export const abandon = <A, E>(running: Fiber.Fiber<A, E>): Effect.Effect<void> =>
	running.pipe(Fiber.interrupt, Effect.forkDetach, Effect.asVoid)

/** Waits for an interrupted fiber's cleanup for HUNG_CLEANUP_GRACE at most: the fiber's keeper awaits the rest. */
export const awaitWithinGrace = <A, E>(running: Fiber.Fiber<A, E>): Effect.Effect<void> =>
	running.pipe(Fiber.await, Effect.asVoid, Effect.raceFirst(liveSleep(HUNG_CLEANUP_GRACE)))

/**
 * Interrupts a hung fiber and waits until its cleanup has ended, however long that takes: no cleanup outlives the guard
 * that stopped it, and one that never ends holds the guard, which the gate's progress watch then names.
 */
export const stopHung = <A, E>(running: Fiber.Fiber<A, E>): Effect.Effect<void> =>
	running.pipe(Fiber.interrupt, Effect.asVoid)

/**
 * @formatConstant the watchdog's shared memory, its slots and their offsets
 *
 * Where the watchdog's two threads meet in their shared memory: three Int32 counters (bumped when a case's moment comes
 * before the one the watchdog's thread will wake at; bumped at every sign of life of the main thread, a case's start or
 * end or an answer to a ping; one nothing writes, for the watchdog's thread to time a wait on), then, at the first
 * 8-byte boundary past them, two BigInt64 moments, whole milliseconds since the epoch, each read and written atomically
 * (the earliest moment a case in flight passes the moment its guard would stop it, and the moment the watchdog's thread
 * will next wake of itself; `never`, Number.MAX_SAFE_INTEGER, for none), and two BigInt64 counts (the watchdog thread's
 * own CPU so far, in microseconds, its work and all it ran, cpu.ts Cpu, as it states them after each turn: work.ts
 * observer), then one Float64 (how long the earliest case's thread then has to answer, in milliseconds).
 */
const LAYOUT = {
	generation: 0,
	progress: 1,
	timer: 2,
	counters: 3,
	earliest: 0,
	wakes: 1,
	observedWork: 2,
	observedRan: 3,
	stamps: 4,
	stampsOffset: 16,
	grace: 0,
	moments: 1,
	momentsOffset: 48,
	bytes: 56,
	never: Number.MAX_SAFE_INTEGER,
	stalledShare: stalledShareOfCpu,
	tickMillis: TICK_MILLIS
} as const

type Layout = typeof LAYOUT

/**
 * What the main thread answers the watchdog's thread when it asks through the inspector, which interrupts even a
 * synchronous loop: that a case in flight has passed the moment its guard would stop it, with the report of every case
 * in flight, since the watchdog cannot tell which one holds the thread; or that none has, so the thread watches on.
 */
type Answer = Readonly<{ kind: "blocked"; report: string }> | Readonly<{ kind: "running" }>

/**
 * What a main thread did over one grace of the watchdog's while it answered nothing: the CPU it spent, user and system
 * (`cpu`), its user CPU alone (`user`), and how long its cgroup's tasks stalled on memory meanwhile (`stall`, its
 * memory.pressure's `some` total, the share of the window in which at least one of them waited on memory), each in
 * milliseconds.
 */
export type Silence = Readonly<{ cpu: number; user: number; stall: number }>

/**
 * Whether a main thread that answered nothing over a window spent past `progress` in it, a hang (the watchdog's
 * `burned`): its CPU, where its cgroup did not stall on memory for `progress` of the window; its user CPU alone where it
 * did, since a task memory.high throttles, or makes reclaim in place, spends system time while it runs no JavaScript and
 * cannot answer, which read as a thread running without yielding. trunk@metis at d07c3409 (2026-11-22) lost two workers
 * so, ended as hangs 71 and 76 s into their cases with metis.slice at 78.7 of its 80 GiB memory.high, 192,570 times
 * throttled; both cases pass by their seeds once the slice was under its line. Its source is the watchdog's thread's
 * argument (watchdogThread), so it reads nothing but its arguments.
 */
export const hangOver = (silence: Silence, progress: number): boolean =>
	(silence.stall >= progress ? silence.user : silence.cpu) >= progress

/**
 * The watchdog's thread, evaluated from its source text in a worker of its own, so it reads no module of the library
 * and none a transform could rewrite, only Node's built-ins. It sleeps until the earliest moment a case in flight
 * passes the moment its guard would stop it; then it notes the main thread's progress, pings it by a message, and waits
 * that case's grace. The main thread makes progress at every case boundary, a case's start or end, which a run of
 * synchronous cases reaches without returning to its event loop, and on its event loop, where it answers the ping. A
 * main thread that made progress is alive, so the case's own guard reports it, and the thread sleeps on; so does one
 * that, though silent, no longer has a case in flight past its moment. Otherwise the main thread is running JavaScript
 * that never yields, a synchronous loop its guard cannot interrupt, since the guard's timer runs on the thread the loop
 * holds: the thread asks it, through the inspector, which interrupts even a synchronous loop, for its Answer, judged on
 * the main thread itself, whose cases cannot change while it is interrupted. A blocked answer is written to the
 * process's stderr, and the process is ended with SIGKILL, the one signal a blocked thread cannot hold; a running one
 * sends the thread back to sleep. A main thread whose inspector does not answer either, which still has made no progress
 * and has a case in flight past its moment, is judged by its own CPU over each grace more, as a guard judges a work
 * (runner/work.ts progressOver), never by the grace alone: one that spent past progress in it runs without answering, a
 * hang, and is ended with a report that says only that; one that spent nothing is waiting (a machine that pages it out
 * or starves it, a call that blocks it in the kernel) and is never ended for its silence, the pool judging its
 * process's tree by its work (pool.ts), so a live case under memory pressure is never killed for not answering (the
 * REDFIX2 deaths, 2026-11-20 21:10 to 21:20 UTC, memory pressure 63 to 74%).
 * Its open port keeps it alive; the main thread unrefs it. Its layout is its argument, written into its source text,
 * since the thread shares no module with the main thread.
 */
const watchdogThread = (layout: Layout, judge: typeof hangOver): void => {
	const threads = process.getBuiltinModule("node:worker_threads")
	const { Session } = process.getBuiltinModule("node:inspector")
	const { existsSync, openSync, readFileSync, readSync, writeSync } =
		process.getBuiltinModule("node:fs")
	const port = threads.parentPort
	if (port === null || !(threads.workerData instanceof SharedArrayBuffer)) {
		return
	}
	const shared: SharedArrayBuffer = threads.workerData
	const counters = new Int32Array(shared, 0, layout.counters)
	const stamps = new BigInt64Array(shared, layout.stampsOffset, layout.stamps)
	const moments = new Float64Array(shared, layout.momentsOffset, layout.moments)
	const nowMillis = () => performance.timeOrigin + performance.now()
	const earliestMoment = (): number => Number(Atomics.load(stamps, layout.earliest))
	/**
	 * Says when this thread will next wake of itself, `moment`, so a case whose moment comes sooner wakes it and any
	 * other lets it sleep: the main thread writes a case's moment and then reads this one, and this thread writes this
	 * one and then reads the earliest moment again, so of a case published as it says so one of the two sees the other.
	 * Gives the earliest moment as it stands once said.
	 */
	const wakesAt = (moment: number): number => {
		Atomics.store(stamps, layout.wakes, BigInt(Math.min(Math.ceil(moment), layout.never)))
		return earliestMoment()
	}
	/**
	 * States this thread's CPU so far, in microseconds, for the main thread to leave out of its cases' (work.ts ownCpu),
	 * each time the thread goes to sleep: whatever it spent since, its start among it, is stated before any case can read
	 * it, so no case's window opens on CPU of this thread's that a later reading leaves out (stated only after a turn,
	 * a planted case's windows read the thread's start, about 17 to 22 ms, as negative progress), read exactly as cpu.ts
	 * threadCpuNow reads it (the process's usage read first brings this thread's runtime up to date).
	 */
	const stateOwnCpu = (): void => {
		process.cpuUsage()
		const spent = process.threadCpuUsage()
		Atomics.store(stamps, layout.observedWork, BigInt(spent.user))
		Atomics.store(stamps, layout.observedRan, BigInt(spent.user + spent.system))
	}
	const after = (waited: ReturnType<typeof Atomics.waitAsync>, then: () => void): void => {
		stateOwnCpu()
		if (waited.async) {
			void waited.value.then(then)
		} else {
			void Promise.resolve().then(then)
		}
	}
	/**
	 * How long this thread has waited to run, in milliseconds: the second number of its /proc/thread-self/schedstat
	 * (the time it was runnable on a runqueue, in nanoseconds; work.ts SCHEDSTAT); none without /proc. A report states it,
	 * so a late end under load can be told from a watchdog that waited too long of itself.
	 */
	const waitedToRun = (): number => {
		const file = "/proc/thread-self/schedstat"
		if (!existsSync(file)) {
			return 0
		}
		const stat = readFileSync(file)
		return Number.parseInt(stat.toString("latin1", stat.indexOf(0x20) + 1), 10) / 1_000_000
	}
	/**
	 * Ends the process with `report`, saying what the thread waited before it did: the grace it waited past the moment,
	 * `graceMillis`, and the CPU (ms) the main thread spent in each grace more it waited on a silent thread (`silent`), each
	 * short of progress (a thread the machine kept from running, never one this thread chose to wait on longer), so a
	 * report says by what the watchdog decided, never by how late the machine let it.
	 */
	const end = (report: string, graceMillis: number, silent: ReadonlyArray<number>): void => {
		let spending = ""
		for (const spent of silent) {
			spending += ` ${spent.toFixed(1)}`
		}
		writeSync(
			2,
			`\n${report}\nits watchdog ended it a grace of ${graceMillis.toFixed(0)} ms past its moment and ${String(silent.length)} graces more, its main thread spending${spending} ms in them\nits watchdog waited ${waitedToRun().toFixed(0)} ms to run\n`
		)
		process.kill(process.pid, "SIGKILL")
	}
	const stillBlocked = (looked: number): boolean =>
		Atomics.load(counters, layout.progress) === looked && earliestMoment() <= nowMillis()
	/**
	 * The CPU the main thread has spent, in milliseconds, by its own /proc stat (its task's utime and stime, the 12th
	 * and 13th fields after its command's closing parenthesis, in clock ticks), and its user CPU alone; none without
	 * /proc.
	 */
	const mainTimes = (): Readonly<{ cpu: number; user: number }> => {
		const file = `/proc/self/task/${process.pid}/stat`
		if (!existsSync(file)) {
			const usage = process.cpuUsage()
			return { cpu: (usage.user + usage.system) / 1000, user: usage.user / 1000 }
		}
		const stat = readFileSync(file)
		const fields: Array<number> = []
		let field = 0
		for (let at = stat.lastIndexOf(0x29) + 2; at <= stat.length; at += 1) {
			const byte = stat[at] ?? 0x20
			if (byte === 0x20) {
				fields.push(field)
				field = 0
			} else {
				field = field * 10 + (byte - 0x30)
			}
		}
		const user = (fields[11] ?? 0) * layout.tickMillis
		return { cpu: user + (fields[12] ?? 0) * layout.tickMillis, user }
	}
	/**
	 * The memory.pressure file of this process's cgroup (/proc/self/cgroup's one line of cgroup v2, `0::<path>`), opened
	 * as the watchdog starts and its descriptor kept, read again in place at each reading (memoryStall); none where the
	 * cgroup or pressure stall information is absent. Never opened at a reading: an open of a file of the cgroup
	 * filesystem waits on that filesystem's one lock, which the whole machine's cgroup churn takes (runner/work.ts
	 * Pressure), up to 0.35 s under load 215 to 290 (lane BUGFIX-BUNDLE-FOLDER-1214, 2026-12-13).
	 */
	const memoryPressure = ((): number | undefined => {
		const membership = "/proc/self/cgroup"
		if (!existsSync(membership)) {
			return undefined
		}
		const cgroups = readFileSync(membership)
		const at = cgroups.indexOf("0::")
		if (at < 0) {
			return undefined
		}
		const lineEnd = cgroups.indexOf(0x0a, at)
		const pressure = `/sys/fs/cgroup${cgroups.toString("utf8", at + 3, lineEnd < 0 ? cgroups.length : lineEnd)}/memory.pressure`
		try {
			return openSync(pressure, "r")
		} catch {
			return undefined
		}
	})()
	/** The buffer memory.pressure is read into: the file states two lines, far within it. */
	const pressureBytes = Buffer.alloc(4096)
	/**
	 * How long this process's cgroup's tasks have stalled on memory, in milliseconds: the `some` line's total (in
	 * microseconds) of its kept memory.pressure (memoryPressure), read from its start; none read as no stall, where the
	 * cgroup or pressure stall information is absent.
	 */
	const memoryStall = (): number => {
		if (memoryPressure === undefined) {
			return 0
		}
		const stalls = pressureBytes.subarray(
			0,
			readSync(memoryPressure, pressureBytes, 0, pressureBytes.length, 0)
		)
		const some = stalls.indexOf("some ")
		const total = some < 0 ? -1 : stalls.indexOf("total=", some)
		if (total < 0) {
			return 0
		}
		return Number.parseInt(stalls.toString("latin1", total + 6), 10) / 1000
	}
	/** The main thread's CPU and its cgroup's memory stall now, a silence's start. */
	const reading = (): Silence => ({ ...mainTimes(), stall: memoryStall() })
	/**
	 * Whether the main thread spent past progress over a window of `windowMillis` since `since` (work.ts progressOver),
	 * as hangOver judges it beside its cgroup's memory stall; what it spent in the window joins `spent`.
	 */
	const burned = (since: Silence, windowMillis: number, spent: Array<number>): boolean => {
		const now = reading()
		spent.push(now.cpu - since.cpu)
		return judge(
			{ cpu: now.cpu - since.cpu, user: now.user - since.user, stall: now.stall - since.stall },
			Math.max(windowMillis * layout.stalledShare, layout.tickMillis)
		)
	}
	const unanswered =
		"@bjornpagen/testing: a case held its process's main thread without yielding past the moment its guard would stop it, and the thread's inspector did not answer for its report; the watchdog ended the process: a hang"
	const blocked = (looked: number, graceMillis: number): void => {
		const spent: Array<number> = []
		const session = new Session()
		session.connectToMainThread()
		let pending = true
		const settle = (then: () => void): void => {
			if (pending) {
				pending = false
				then()
			}
		}
		session.post(
			"Runtime.evaluate",
			{ expression: "globalThis.bjornpagenTestingWatchdog?.answer()", returnByValue: true },
			(error, evaluated) => {
				const answer: unknown = error === null ? evaluated.result.value : undefined
				settle(() => {
					if (typeof answer === "object" && answer !== null && "kind" in answer) {
						if (answer.kind === "running") {
							session.disconnect()
							rest(graceMillis)
							return
						}
						if ("report" in answer && typeof answer.report === "string") {
							end(answer.report, graceMillis, spent)
							return
						}
					}
					end(unanswered, graceMillis, spent)
				})
			}
		)
		const silent = (since: Silence): void =>
			after(Atomics.waitAsync(counters, layout.timer, 0, graceMillis), () => {
				if (!pending) {
					return
				}
				if (!stillBlocked(looked)) {
					settle(() => {
						session.disconnect()
						rest(graceMillis)
					})
					return
				}
				if (burned(since, graceMillis, spent)) {
					settle(() => end(unanswered, graceMillis, spent.slice(0, -1)))
					return
				}
				silent(reading())
			})
		silent(reading())
	}
	const watch = (): void => {
		const looked = Atomics.load(counters, layout.progress)
		const generation = Atomics.load(counters, layout.generation)
		const hangsAt = earliestMoment()
		if (wakesAt(hangsAt) !== hangsAt) {
			watch()
			return
		}
		const graceMillis = moments[layout.grace] ?? 0
		const waitMillis = hangsAt >= layout.never ? Number.POSITIVE_INFINITY : hangsAt - nowMillis()
		if (waitMillis > 0) {
			after(Atomics.waitAsync(counters, layout.generation, generation, waitMillis), watch)
			return
		}
		port.postMessage(looked)
		after(Atomics.waitAsync(counters, layout.timer, 0, graceMillis), () => {
			if (stillBlocked(looked)) {
				blocked(looked, graceMillis)
				return
			}
			rest(graceMillis)
		})
	}
	const rest = (graceMillis: number): void => {
		const generation = Atomics.load(counters, layout.generation)
		wakesAt(nowMillis() + graceMillis)
		after(Atomics.waitAsync(counters, layout.generation, generation, graceMillis), watch)
	}
	port.on("message", () => undefined)
	watch()
}

/** A case the watchdog watches: when it passes the moment its guard would first judge it, how long the thread then has
 * to answer, its report should it block, and whether, read at a moment, its work is over its deadline (runner/work.ts:
 * spent in CPU, or stalled over a whole deadline of wall time), so a case the machine slows is never ended for it. */
type Watched = Readonly<{
	hangsAt: number
	graceMillis: number
	report: () => string
	judged: (now: number) => Option.Option<string>
}>

/**
 * What the main thread answers the watchdog at `now`, with `inFlight` its cases in flight: blocked, with the report of
 * every case in flight, when one of them has passed the moment its guard would first judge it and its work is over its
 * deadline, each such case's report naming the leg its guard read and what it measured (its CPU spent, or its CPU and
 * its stir over a whole window: runner/work.ts overrunText), so a hang under load says whether the case spent its
 * deadline or stood still (UNITREDS, 2026-11-21: bound-identity ended under trunk's load with neither said); running
 * when none is, so a thread that was merely slow to answer (a machine that pages it out or starves
 * it), between cases, or in a case whose work still moves within its deadline, is never ended.
 */
export const answerOf = (inFlight: ReadonlyArray<Watched>, now: number): Answer => {
	const judged = Arr.map(inFlight, (watched) => ({
		watched,
		over: watched.hangsAt <= now ? watched.judged(now) : Option.none<string>()
	}))
	if (!Arr.some(judged, (one) => Option.isSome(one.over))) {
		return { kind: "running" }
	}
	const reports = Arr.map(judged, ({ watched, over }) =>
		Option.match(over, {
			onNone: () => watched.report(),
			onSome: (leg) => `${watched.report()}\nits guard read: ${leg}`
		})
	)
	return {
		kind: "blocked",
		report:
			reports.length === 1
				? Arr.join(reports, "")
				: Arr.join(
						[
							`one of these ${reports.length} cases in flight blocked the process, and the watchdog cannot tell which:`,
							...reports
						],
						"\n\n"
					)
	}
}

/**
 * This process's watchdog of its main thread, for the hangs a case's own guard cannot stop: a case that loops
 * synchronously holds the thread its guard's timer would run on. `watch` registers a case in flight and returns its
 * release; `answer` is what the main thread tells the watchdog's thread that asks it, interrupted, whether it is
 * blocked; `wakes` is when the watchdog's thread will next wake of itself, as it last said, none until it first says and
 * while it waits for a case to wake it; `observed` is the CPU its thread has spent observing this process's cases, in
 * milliseconds both ways (cpu.ts Cpu), as it states it before each sleep, which work.ts ownUsage leaves out of every
 * case's beside its guards' readings of their works (cpu.ts Observing, kept whether or not a watchdog runs). A
 * process whose tests run off its main thread, in a worker, has none: its watch does nothing, and only the guard's timer
 * stops a case.
 */
type Watchdog = Readonly<{
	watch: (watched: Watched) => () => void
	answer: () => Answer
	wakes: () => Option.Option<number>
	observed: () => Cpu
}>

declare global {
	var bjornpagenTestingWatchdog: Watchdog | undefined
}

/** The watchdog of a process whose tests do not run on its main thread: it watches nothing. */
const offMainThread: Watchdog = {
	watch: () => () => undefined,
	answer: () => ({ kind: "running" }),
	wakes: () => Option.none(),
	observed: () => noCpu
}

/**
 * Starts this process's watchdog: its thread, its shared memory, and the cases it watches. The main thread publishes
 * its cases' earliest moment before it counts the boundary as progress, so a thread that saw the progress before a
 * case's end also sees the moment that end left.
 */
const startedWatchdog = (): Watchdog => {
	const shared = new SharedArrayBuffer(LAYOUT.bytes)
	const counters = new Int32Array(shared, 0, LAYOUT.counters)
	const stamps = new BigInt64Array(shared, LAYOUT.stampsOffset, LAYOUT.stamps)
	const moments = new Float64Array(shared, LAYOUT.momentsOffset, LAYOUT.moments)
	Atomics.store(stamps, LAYOUT.earliest, BigInt(LAYOUT.never))
	Atomics.store(stamps, LAYOUT.wakes, BigInt(LAYOUT.never))
	const layout = `{ ${Arr.join(
		Arr.map(Rec.toEntries(LAYOUT), ([name, at]) => `${name}: ${at}`),
		", "
	)} }`
	const worker = new unwatched.Worker(
		`(${watchdogThread.toString()})(${layout}, ${hangOver.toString()})`,
		{
			eval: true,
			workerData: shared
		}
	)
	const progressed = () => {
		Atomics.add(counters, LAYOUT.progress, 1)
	}
	worker.on("message", progressed)
	worker.unref()
	const inFlight = new Map<number, Watched>()
	let watched = 0
	const publish = () => {
		const earliest = Arr.reduce(
			Arr.fromIterable(inFlight.values()),
			{ hangsAt: Number.POSITIVE_INFINITY, graceMillis: 0 },
			(first, watch) => (watch.hangsAt < first.hangsAt ? watch : first)
		)
		const moment = Math.min(Math.ceil(earliest.hangsAt), LAYOUT.never)
		moments[LAYOUT.grace] = earliest.graceMillis
		Atomics.store(stamps, LAYOUT.earliest, BigInt(moment))
		if (moment < Number(Atomics.load(stamps, LAYOUT.wakes))) {
			Atomics.add(counters, LAYOUT.generation, 1)
			Atomics.notify(counters, LAYOUT.generation)
		}
		progressed()
	}
	return {
		watch: (watch) => {
			watched += 1
			const id = watched
			inFlight.set(id, watch)
			publish()
			return () => {
				inFlight.delete(id)
				publish()
			}
		},
		answer: () =>
			answerOf(Arr.fromIterable(inFlight.values()), performance.timeOrigin + performance.now()),
		observed: () => ({
			work: Number(Atomics.load(stamps, LAYOUT.observedWork)) / microsPerMilli,
			ran: Number(Atomics.load(stamps, LAYOUT.observedRan)) / microsPerMilli
		}),
		wakes: () =>
			Option.filter(
				Option.some(Number(Atomics.load(stamps, LAYOUT.wakes))),
				(moment) => moment < LAYOUT.never
			)
	}
}

/** This process's watchdog, started the first time a case asks for it. */
const watchdogOfProcess = (): Watchdog => {
	globalThis.bjornpagenTestingWatchdog ??= isMainThread ? startedWatchdog() : offMainThread
	return globalThis.bjornpagenTestingWatchdog
}

/**
 * When this process's watchdog thread will next wake of itself, in milliseconds since the epoch, as it last said: none
 * before a case started the watchdog or before its thread first said, and none while the thread waits for a case to
 * wake it. A case whose moment comes before it wakes the thread; any other leaves it asleep. Reading it starts no
 * watchdog. The watchdog's property (blocking.test.ts) reads it to start its runaway only once the thread sleeps until a
 * later moment of its own, the situation in which only that wake-up ends the runaway in time.
 */
export const watchdogWakes: Effect.Effect<Option.Option<number>> = Effect.sync(() =>
	Option.flatMap(Option.fromUndefinedOr(globalThis.bjornpagenTestingWatchdog), (watchdog) =>
		watchdog.wakes()
	)
)

/** When a case's guard would stop it: its hang limit after it began. */
export type CaseLimits = Readonly<{ caseHang: Duration.Input }>

/**
 * `effect`, a case, watched by the process's watchdog for as long as it runs: should it hold the main thread without
 * yielding past the moment its guard would first judge it (CaseLimits) and watchdogGraceMillis more, with its work
 * over its hang limit (its CPU spent, or not moving over a whole hang limit of wall time: runner/work.ts), the process
 * ends with `report`, the case's hang verdict, on its stderr, since nothing on that
 * thread can stop it. A case that yields is the guard's to stop, and the watchdog never acts on it. It judges the main
 * thread's own work (runner/work.ts mainThreadWork), which reads no file, so watching a case costs it none.
 */
export const watchedCase = <A, E, R>(
	limits: CaseLimits,
	report: () => string,
	effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> => {
	const hangMillis = Duration.toMillis(Duration.fromInputUnsafe(limits.caseHang))
	return Effect.acquireUseRelease(
		Effect.flatMap(liveMillis, (now) =>
			Effect.sync(() => {
				const judge = judgeOf(mainThreadWork(now, liveMillisNow), deadlineBound(hangMillis))
				return watchdogOfProcess().watch({
					hangsAt: now + hangMillis,
					graceMillis: watchdogGraceMillis,
					report,
					judged: (at) => Option.map(judge(at), overrunText)
				})
			})
		),
		() => effect,
		(release) => Effect.sync(release)
	)
}

/**
 * Every synchronous start of a child this process makes (spawnSync, execFileSync, execSync), from its call to its return,
 * however it ends, a declared wait of the main thread on the child's work (waitingOn's, named by the call and its
 * command): the thread is held in the start, where no guard's timer runs and its inspector cannot answer the watchdog,
 * and once the start returns the child is reaped, its CPU and its writes in no tree, so a work begun before it could not
 * tell the wait from a stall: blocking.test.ts#watchdog's body that blocks on a storing child for 11 s was judged
 * stalled at "6 ms over 11.1 s" by a watchdog that read the main thread's own CPU (lane TOOLCHAIN2, 2026-11-30). Its
 * wall time no stall leg counts, and the waited leg bounds it, as any declared wait's; the children it waited for are
 * charged as it returns, to a start of their own (runner/work.ts reapedNow). Installed as this module loads.
 */
const synchronousStartsWaited = (): void => {
	const host: Record<string, unknown> = process.getBuiltinModule("node:child_process")
	for (const call of ["spawnSync", "execFileSync", "execSync"] as const) {
		wrapped(
			host,
			call,
			() => undefined,
			(apply) => {
				const id = enterWait(liveMillisNow(), `a synchronous ${call}`)
				try {
					return apply()
				} finally {
					reapedNow()
					leaveWait(liveMillisNow(), id)
				}
			}
		)
	}
}

synchronousStartsWaited()

/**
 * This process's work as its guards read it (runner/work.ts ownWork), begun now: its CPU read before the work starts,
 * so a guard begun here counts all of the work's and none of what came before.
 */
export const ownWorkNow: Effect.Effect<TreeWork> = Effect.map(liveMillis, (wall) =>
	ownWork(wall, ownUsage(), wall, reapedMark())
)

/**
 * The work of a group of opens charged to `ledger` (runner/work.ts chargedWork), begun now: what a group's judge reads
 * (runner/opening.ts judgedGroup), so it counts the slices of the group's fibers and the threads they start, and none of
 * the runner's own work around them.
 */
export const chargedWorkNow = (ledger: Ledger): Effect.Effect<TreeWork> =>
	Effect.map(liveMillis, (wall) => chargedWork(ledger, wall, reapedMark()))

/**
 * Where a case's work began: the live clock, this process's CPU (ownUsage, both ways) then and the mark its reaped
 * children are read from (runner/work.ts reapedMark), two system calls and no file.
 */
export type Begun = Readonly<{ wall: number; cpu: Cpu; mark: number }>

/** A case's work beginning now (Begun). */
export const begunNow: Effect.Effect<Begun> = Effect.map(liveMillis, (wall) => ({
	wall,
	cpu: ownUsage(),
	mark: reapedMark()
}))

/**
 * The work that began at `begun`, made now (runner/work.ts ownWork read at the live clock's now): what a case's guard
 * reads once it must read the case (guardedSince), so a case that runs to its end synchronously reads no file
 * (runner/case.ts guarded).
 */
export const workSince = (begun: Begun): Effect.Effect<TreeWork> =>
	Effect.map(liveMillis, (now) => ownWork(begun.wall, begun.cpu, now, begun.mark))

/**
 * Another process's work (runner/work.ts processWork), begun now: the pool's watch of a worker, `told` what the worker
 * told the pool of its declared waits and its observers (a ToldLedger's).
 */
export const processWorkNow = (
	pid: Option.Option<number>,
	told: ToldLedger
): Effect.Effect<TreeWork> =>
	Effect.map(liveMillis, (wall) => processWork(pid, wall, told.waited, told.observers))

/**
 * A meter of this process tree's CPU from now (ownWorkNow: its own, its reaped children's and its descendants' started
 * since): each run of the effect it gives is the CPU, in milliseconds, the tree has spent since. What a fuzz run's
 * budget and its status lines read, so the cases a budget reaches are the same however loaded the machine is.
 */
export const cpuMeter: Effect.Effect<Effect.Effect<number>> = Effect.map(ownWorkNow, (work) =>
	Effect.sync(() => work.effort().cpu - work.began.cpu)
)

/**
 * Ends once `meter` (a cpuMeter's) reads `budget` milliseconds of CPU or more. It reads the meter again when the rest
 * could first be spent: the rest over `cpus`, the most CPUs the tree keeps busy at once (workers.ts allowanceOf), so it
 * never reads after the budget ran out by more than the CPU that moved since; and a tick at least (TICK_MILLIS, the
 * grain a process's CPU is read in), as no sooner reading could move. What cuts a fuzz run's round once its CPU budget
 * is spent (runner/fuzz.ts), the run's cases those it finished.
 */
export const cpuSpent = (
	meter: Effect.Effect<number>,
	budget: number,
	cpus: number
): Effect.Effect<void> =>
	Effect.flatMap(meter, (spent) =>
		spent >= budget
			? Effect.void
			: Duration.millis(Math.max((budget - spent) / cpus, TICK_MILLIS)).pipe(
					liveSleep,
					Effect.andThen(cpuSpent(meter, budget, cpus))
				)
	)

/**
 * What another process tells its parent of its work (runner/protocol.ts FromWorker waiting, waited and observing, as
 * runner/work.ts Told states them): `entered` when its first declared wait opens, `left` when its last closes, each at
 * the live clock's reading then, and `waited` the wall milliseconds they held it by a reading (runner/work.ts
 * waitedBy), what a watch of the process (processWorkNow) counts none of in its stall leg; `observing` the CPU (ms, both
 * ways: cpu.ts Cpu) its observers had spent when it told, and `observers` the last told, what the watch counts none of in its work.
 */
export type ToldLedger = Readonly<{
	entered: Effect.Effect<void>
	left: Effect.Effect<void>
	waited: (wall: number) => number
	observing: (cpu: Cpu) => void
	observers: () => Cpu
}>

/** A ToldLedger of no wait and no observing yet. */
export const toldLedger = (): ToldLedger => {
	let waits: Waits = noWaits
	let observers = noCpu
	return {
		entered: Effect.map(liveMillis, (wall) => {
			waits = waitEntered(waits, wall)
		}),
		left: Effect.map(liveMillis, (wall) => {
			waits = waitLeft(waits, wall)
		}),
		waited: (wall) => waitedBy(waits, wall),
		observing: (cpu) => {
			observers = cpu
		},
		observers: () => observers
	}
}

/**
 * `effect` as a declared wait of this process on work other processes do that names no process this one can read, named
 * by what it waits on, `on` (runner/work.ts Waits): a template's build, which another worker's session holds its gate
 * for while that worker's other connections build it. Its wall time no guard's stall leg counts, from before it starts
 * to after it ends, however it ends, and the waited leg bounds it; a verdict on the case while it is open names it
 * (runner/work.ts waitedOnNow). A statement is no declared wait: its backend is the case's own work (runner/backends.ts).
 */
export const waitingOn =
	(on: string) =>
	<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
		Effect.acquireUseRelease(
			Effect.flatMap(liveMillis, (wall) => Effect.sync(() => enterWait(wall, on))),
			() => effect,
			(id) => Effect.flatMap(liveMillis, (wall) => Effect.sync(() => leaveWait(wall, id)))
		)

/**
 * Ends once `work` has spent its bound's CPU or its CPU has not moved over a whole stall window of wall time outside its
 * declared waits (runner/work.ts standingOf), its CPU its process tree's and its backends', moved as well by the CPU
 * carrying a backend's wait (runner/backends.ts), with the leg that fired and what it measured (Overrun). It reads the
 * work only when its live-clock timer fires, at a window's end or when the CPU left could run out sooner, so work that
 * ends in time pays one timer and no reading; each reading is a refresh's (runner/work.ts Refreshed): the work's CPU
 * read first, then its backends read again and their servers asked what carries their waits, each ask bounded by its
 * monitor (runner/backends.ts refreshBackends), so no reading counts its own refresh's work; its first
 * window the work's beginning with what its first refresh counts (runner/work.ts firstWindowOf).
 */
export const overrun = (work: TreeWork, bound: Bound): Effect.Effect<Overrun> => {
	const watch = (window: StallWindow, readAt: number): Effect.Effect<Overrun> =>
		liveSleepUntil(readAt).pipe(
			Effect.andThen(
				Effect.zipWith(liveMillis, work.refresh, (wall, { effort }) =>
					readingOf(work, effort, wall)
				)
			),
			Effect.flatMap((now) => {
				const standing = standingOf({
					began: work.began,
					window,
					now,
					bound
				})
				return standing.kind === "working"
					? watch(standing.window, standing.readAgainAt)
					: Effect.succeed(standing)
			})
		)
	return Effect.flatMap(firstWindowOf(work), (window) =>
		watch(window, work.began.wall + Math.min(bound.cpu, bound.stall))
	)
}

/**
 * `work`'s CPU leg read once, now, as a refresh begins (runner/work.ts Refreshed), as each of overrun's readings is: the Overrun of a tree that has spent
 * `bound`'s CPU (runner/work.ts overspent), or none. What a judge of work reads as the work ends (runner/opening.ts
 * judgedGroup), since overrun first reads its work at its beginning plus the least of its budget and its stall window of
 * wall time, and again as though its CPU were spent on one CPU: a tree that spends its budget on more CPUs than one, or
 * on a main thread it holds, and ends before that reading was never judged.
 */
export const overspentNow = (work: TreeWork, bound: Bound): Effect.Effect<Option.Option<Overrun>> =>
	Effect.map(work.refresh, ({ effort }) => overspent(work.began, effort, bound))

/** How guarded work came out (guardedEnd): it ended, with what it ended with, or it overran its bound by a leg. */
export type GuardedEnd<A> =
	| Readonly<{ kind: "ended"; value: A }>
	| Readonly<{ kind: "overran"; overrun: Overrun }>

/**
 * `ended`, the end of `work`, raced against its guard under `bound` (overrun), and, where it ends first, `work`'s CPU leg
 * read once more as it ends (overspentNow): what it ended with, or the Overrun of the leg that fired, the CPU leg's
 * however soon the work ended. A case's and a search's case's guard (runner/case.ts guarded, explore.ts), so no case
 * whose tree spent its CPU budget passes for having ended before the guard's timer read it: overrun reads first at the
 * work's beginning plus the least of its budget and its stall window of wall time, and again as though the rest were
 * spent on one CPU, so a tree whose CPU outran the live clock ended unjudged, as a runaway's search of four deadlines
 * of CPU did, its search explored, in full-suite runs on a loaded machine where alone it was hung (work.test.ts
 * runawayIsHung on N-PIPE's tc-check5, explore.test.ts searchAllocatorIsHung on its tc-base-suite, 2026-12-14).
 */
export const guardedEnd = <A>(
	ended: Effect.Effect<A>,
	work: TreeWork,
	bound: Bound
): Effect.Effect<GuardedEnd<A>> =>
	ended.pipe(
		Effect.flatMap((value) =>
			Effect.map(
				overspentNow(work, bound),
				Option.match({
					onNone: (): GuardedEnd<A> => ({ kind: "ended", value }),
					onSome: (ran): GuardedEnd<A> => ({ kind: "overran", overrun: ran })
				})
			)
		),
		Effect.raceFirst(
			Effect.map(overrun(work, bound), (ran): GuardedEnd<A> => ({ kind: "overran", overrun: ran }))
		)
	)

/**
 * The work that began at `begun`, made now for a work found quiet when it first yielded (runner/work.ts quietWork read
 * at the live clock's now): what a guard that gave its work turns of the scheduler to end in reads once it stops
 * waiting (guardedSince).
 */
const quietWorkSince = (begun: Begun): Effect.Effect<TreeWork> =>
	Effect.map(liveMillis, (now) => quietWork(begun.wall, begun.cpu, now, begun.mark))

/**
 * The end of `running`, the fiber of the work that began at `begun` and has just yielded for the first time, guarded
 * under `bound` (guardedEnd), its work read no sooner than it must be. A work quiet as it yields (runner/work.ts
 * quietSince: no child started since it began, no thread of a property's running, the process a client of no backend)
 * is given turns of the scheduler to end in, each a yield of the guard's own behind the work's (runner/limits.ts
 * yieldGraceTurns), a count and no clock. Where a turn finds it ended, quiet still, with all the process's CPU since it
 * began (runner/work.ts ownUsage, a system call and no file) under its budget, it ended as it did and no file is read:
 * that CPU is no less than what a reading would count of the process, its runtime's threads' not taken out, and with no
 * child, no backend and no such thread a reading counts nothing else, so the verdict is the one its end's reading
 * gives. Every other work is read, and judged by its readings as every yielding work was (guardedEnd): one not quiet as
 * it yields, at once (workSince); one a turn finds ended but not to be cleared, or still running at the last turn or at
 * the moment a guard first reads on its timer (its beginning plus the least of its budget and its stall window, so the
 * turns delay no reading of a work that holds the thread between its yields), from that turn (quietWorkSince). Such a
 * work's beginning is read that many turns later, so what its runtime's threads spent over those turns counts as its
 * own, as what they spent before its first yield does; a backend older than the work that it first connects to in them
 * is counted from then; and the processes beside its tree its first window holds are those there then. The turns judge
 * nothing: they decide only when a work is first read.
 *
 * A case's guard (runner/case.ts guarded). A case that yields and ends at once, awaiting a turn of the scheduler or a
 * promise already settled, cost its guard a reading of its work as it yielded, a refresh for its first window and one
 * more as it ended, each a walk of the process's threads, its children and the socket table, 127 files a case
 * (case.fixtures.ts readsOver at toolchain 499da97): 5,000 cases that yield once took 4.9 s of CPU and 5,000 that await
 * a promise 7.2 s, where 5,000 that run through took 0.4 s (lane CANON-CLEAN's guard.out and its profile, 37 s of 43 in
 * reading /proc, 2026-12-26).
 */
export const guardedSince = <A, E>(
	running: Fiber.Fiber<A, E>,
	begun: Begun,
	bound: Bound
): Effect.Effect<GuardedEnd<Exit.Exit<A, E>>> =>
	Effect.suspend(() => {
		const ended = Fiber.await(running)
		return Option.match(quietSince(begun.mark), {
			onNone: () => Effect.flatMap(workSince(begun), (work) => guardedEnd(ended, work, bound)),
			onSome: (quiet) => {
				const read = Effect.flatMap(quietWorkSince(begun), (work) => guardedEnd(ended, work, bound))
				const readsAt = begun.wall + Math.min(bound.cpu, bound.stall)
				const turned = (left: number): Effect.Effect<GuardedEnd<Exit.Exit<A, E>>> =>
					Effect.yieldNow.pipe(
						Effect.andThen(liveMillis),
						Effect.flatMap((now) => {
							const exit = running.pollUnsafe()
							if (exit === undefined) {
								return left > 1 && now < readsAt ? turned(left - 1) : read
							}
							return quietStill(quiet) && ownUsage().work - begun.cpu.work < bound.cpu
								? Effect.succeed<GuardedEnd<Exit.Exit<A, E>>>({ kind: "ended", value: exit })
								: read
						})
					)
				return turned(yieldGraceTurns)
			}
		})
	})

/**
 * `effect`'s outcome with the CPU this process's work spent from now to its end, in milliseconds: runner/work.ts
 * ownWork, the work set this process's guards read (its CPU, its threads' and its reaped children's, and its live
 * descendants' started since). The measure a caller outside a run's cases takes of a piece of work to bound the next
 * like it (withinBound).
 */
export const spentOn = <A, E, R>(
	effect: Effect.Effect<A, E, R>
): Effect.Effect<readonly [A, number], E, R> =>
	Effect.flatMap(cpuMeter, (spentSince) =>
		Effect.zipWith(effect, spentSince, (outcome, cpu) => [outcome, cpu] as const)
	)

/** A span a piece of work opened and had not closed: its name, and when it opened, in milliseconds on the live clock. */
type OpenSpan = Readonly<{ name: string; opened: number }>

/**
 * The span a piece of work stood in when its guard ended it: the innermost it had opened and not closed, its name, and
 * how long it had been open then, in milliseconds.
 */
export type StoodIn = Readonly<{ name: string; openFor: number }>

/**
 * A tracer that hands every span to `inner` and keeps the spans the case or work it traces opened and has not closed,
 * in the order they opened, so a hung case's report, or the overrun of work its guard ended (withinBound), names where
 * it stood: the innermost open span, the last opened (an `Effect.fn`'s name, a step's `Effect.withSpan`), with no
 * second annotation API (grizzle, 2026-11-22). Its opening is read on the live clock, whatever clock its case runs
 * under.
 */
export const spansOpenOver = (inner: Tracer.Tracer) => {
	const open = new Map<string, OpenSpan>()
	return {
		tracer: Tracer.make({
			span: (options) => {
				const span = inner.span(options)
				open.set(span.spanId, {
					name: options.name,
					opened: liveMillisNow()
				})
				return {
					_tag: "Span",
					get name() {
						return span.name
					},
					get spanId() {
						return span.spanId
					},
					get traceId() {
						return span.traceId
					},
					get parent() {
						return span.parent
					},
					get annotations() {
						return span.annotations
					},
					get status() {
						return span.status
					},
					get attributes() {
						return span.attributes
					},
					get links() {
						return span.links
					},
					get sampled() {
						return span.sampled
					},
					get kind() {
						return span.kind
					},
					end: (endTime, exit) => {
						open.delete(span.spanId)
						span.end(endTime, exit)
					},
					attribute: (key, value) => span.attribute(key, value),
					event: (name, startTime, attributes) => span.event(name, startTime, attributes),
					addLinks: (links) => span.addLinks(links)
				} satisfies Tracer.Span
			},
			...(inner.context === undefined ? {} : { context: inner.context })
		}),
		innermost: (): Option.Option<StoodIn> =>
			Option.map(Arr.last(Arr.fromIterable(open.values())), (span) => ({
				name: span.name,
				openFor: liveMillisNow() - span.opened
			}))
	}
}

/** What a hung case's report adds of the span it stood in at its verdict: the innermost open one, its name and how
 * long before it opened, or nothing. */
export const withinText = (within: Option.Option<StoodIn>): string =>
	Option.match(within, {
		onNone: () => "",
		onSome: (span) =>
			`; it stood inside "${span.name}", opened ${(span.openFor / 1000).toFixed(1)} s before`
	})

/**
 * What ended work its guard judged (withinBound): the leg of the guard that fired, with what it measured (Overrun), and
 * the span the work stood in then, the innermost open one (spansOpenOver).
 */
export type Overran = Readonly<{ overrun: Overrun; within: Option.Option<StoodIn> }>

/** An Overran as a report states it: the leg that fired, what it measured, and the span the work stood inside. */
export const overranText = (overran: Overran): string =>
	`${overrunText(overran.overrun)}${withinText(overran.within)}`

/**
 * `effect` judged as this process's work from now under `bound` (overrun of runner/work.ts ownWork, which counts none
 * of the wall time its declared waits on work hold it): its own outcome when it ends first, else what ended it, the leg
 * of the guard that fired and the span it stood in, as a hung case's report names them (Overran), `effect`
 * interrupted. The guard a caller outside a run's cases judges its own work by: a consumer's kill trials run so, an
 * overrun the code's, as a case its guard judges hung is the kill gate's (mutate/verdict.ts RedVerdict).
 */
export const withinBound = <A, E, R>(
	bound: Bound,
	effect: Effect.Effect<A, E, R>
): Effect.Effect<Result.Result<A, Overran>, E, R> =>
	Effect.flatMap(Effect.tracer, (inner) => {
		const spans = spansOpenOver(inner)
		return effect.pipe(
			Effect.withTracer(spans.tracer),
			Effect.map((outcome) => Result.succeed(outcome)),
			Effect.raceFirst(
				ownWorkNow.pipe(
					Effect.flatMap((work) => overrun(work, bound)),
					Effect.map((ran) => Result.fail({ overrun: ran, within: spans.innermost() }))
				)
			)
		)
	})

export { type Bound, boundOver, type Overrun, overrunText } from "#runner/work.ts"
