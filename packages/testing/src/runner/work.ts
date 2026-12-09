import { Array as Arr, Effect, Option, Result, Schema, String as Str } from "effect"
import { type Cpu, cpuMinus, cpuOf, cpuPlus, noCpu, threadUsageNow } from "#cpu.ts"
import {
	backendsOf,
	carriersOf,
	guardReadCounted,
	observedCpu,
	observerPids,
	refreshBackends
} from "#runner/backends.ts"
import { isCallable } from "#runner/intercept.ts"
import { stalledShareOfCpu, waitedWindows } from "#runner/limits.ts"
import { unwatched } from "#runner/observe.ts"

/**
 * What a case's deadline measures: the work the case does, not the time the machine takes to let it. A case is hung when
 * its process tree (the process that runs it, the children it waits for, and every live descendant) has spent its
 * deadline in work (cpu.ts Cpu: what it ran in user mode, which the kernel's work for the machine never moves), a
 * runaway; or when, over a whole deadline of wall time, that CPU has not moved, a case blocked on
 * something that will not come. A case the machine merely slows (CPU it waits for, pages it waits on, IO behind other
 * work) keeps moving and is never hung for it: on cassowary at load 260 to 880, one of the toolchain's gate cases took
 * 1.0 to 92.1 s of wall time for the same 0.8 to 4.3 s of its own CPU (CHECK-ROOT, 2026-11-17), so a deadline on the live
 * clock judged the machine, not the case. Nor is a case hung for a declared wait on work other processes do (Waits): a
 * template's build lock, PostgreSQL's work behind a need's open, spends no CPU of its tree, and its wall time is no
 * stall. Linux states a process tree's CPU in /proc; a system without it states only the process's own CPU
 * (process.cpuUsage), and a case that waits on a child there is judged by the stall alone, which is the live clock's
 * old deadline.
 */

/**
 * @formatConstant Node's names for the threads of V8's platform (src/node_platform.cc: `node-V8Worker`, written to
 * /proc/<pid>/task/<tid>/comm by uv_thread_setname), the threads its garbage collector and its compiler run on.
 */
const RUNTIME_THREAD = "node-V8Worker"

/**
 * @formatConstant Linux's /proc/<pid>/stat (proc(5)): its fields after the command's closing parenthesis, from the third
 * (the state); the parent's pid the 4th; the process's user and system time the 14th and 15th, those of the children it
 * has waited for the 16th and 17th, and the moment it started the 22nd, since the machine booted; every time in clock
 * ticks of USER_HZ, which Linux fixes at 100 a second for every program whatever the kernel's own tick.
 * /proc/<pid>/task/<tid>/children lists the children each thread started.
 */
const PROC = {
	firstField: 3,
	parent: 4,
	user: 14,
	system: 15,
	childrenUser: 16,
	childrenSystem: 17,
	started: 22,
	ticksPerSecond: 100
} as const

/** Milliseconds in a second. */
const millisPerSecond = 1000

/** The smallest change in a child's CPU Linux states, and the grain of a process's start: one clock tick, in ms. */
export const TICK_MILLIS = millisPerSecond / PROC.ticksPerSecond

/** node:fs's reads as they were before any guard: the runner's own reads of /proc, never a property's (runner/observe.ts). */
const { readFileSync, readdirSync } = unwatched

/** A file's text, none when it cannot be read (a process gone, a system without /proc). */
const textOf = (path: string): Option.Option<string> => {
	guardReadCounted()
	return Result.getSuccess(Result.try(() => readFileSync(path, "utf8")))
}

/** A directory's entries, none when it cannot be read. */
const entriesOf = (path: string): ReadonlyArray<string> => {
	guardReadCounted()
	return Result.try(() => readdirSync(path)).pipe(
		Result.getSuccess,
		Option.getOrElse(() => [])
	)
}

/** A process's stat fields, by number, as /proc states them; none for a process gone or a system without /proc. */
const fieldsOf = (pid: string): Option.Option<(field: number) => number> =>
	Option.flatMap(textOf(`/proc/${pid}/stat`), (stat) =>
		Option.map(Str.lastIndexOf(")")(stat), (closing) => {
			const values = Str.split(" ")(Str.trim(Str.slice(closing + 1)(stat)))
			return (field: number) => Number(values[field - PROC.firstField])
		})
	)

/** A process's stat fields, by number, in milliseconds; none for a process gone or a system without /proc. */
const statOf = (pid: string): Option.Option<(field: number) => number> =>
	Option.map(
		fieldsOf(pid),
		(field) => (at: number) => (field(at) * millisPerSecond) / PROC.ticksPerSecond
	)

/** A process's work and its waited-for children's (their user time, cpu.ts Cpu), in milliseconds. */
const workOf = (field: (field: number) => number): number =>
	field(PROC.user) + field(PROC.childrenUser)

/** The children of a process, every thread's. */
const childrenOf = (pid: string): ReadonlyArray<string> =>
	Arr.flatMap(entriesOf(`/proc/${pid}/task`), (thread) =>
		Option.match(textOf(`/proc/${pid}/task/${thread}/children`), {
			onNone: () => [],
			onSome: (text) => Arr.filter(Str.split(" ")(Str.trim(text)), Str.isNonEmpty)
		})
	)

/**
 * @formatConstant Linux's /proc/<pid>/schedstat and /proc/<pid>/task/<tid>/schedstat (Documentation/scheduler/
 * sched-stats.rst): three numbers on a line, the time the task ran, the time it spent runnable on a runqueue waiting to
 * run, both in nanoseconds, and the timeslices it ran; and /proc/<pid>/io (proc(5)): `name: value` lines, write_bytes the bytes it caused to be written to storage.
 */
const SCHEDSTAT = {
	ran: 0,
	waited: 1,
	nanosPerMilli: 1_000_000,
	written: "write_bytes"
} as const

/**
 * The CPU (ms) one thread of a process has run (its schedstat's first field), to the nanosecond, where its stat states
 * whole clock ticks, each rounded down: a thread that ran a moment read a tick, or none, by where the tick fell. None for
 * a thread gone or a system without /proc.
 */
const threadRanMillis = (pid: string, thread: string): number =>
	textOf(`/proc/${pid}/task/${thread}/schedstat`).pipe(
		Option.flatMap((text) => Arr.get(Str.split(" ")(Str.trim(text)), SCHEDSTAT.ran)),
		Option.match({ onNone: () => 0, onSome: (nanos) => Number(nanos) / SCHEDSTAT.nanosPerMilli })
	)

/**
 * The CPU (ms) a process's own threads ran, to the nanosecond (threadRanMillis), and its waited-for children's (its
 * stat's, in ticks): what a guard reads one process moved by (Effort moving), where a tick a process's stat crossed by a
 * moment's work read as one: of forty idle event loops, three moved a tick between two readings eight seconds apart,
 * past the progress of a two-second window, each having run a fraction of a millisecond (lane TEARDOWN, 2026-11-29).
 * None for a process gone or a system without /proc.
 */
const ranMillis = (pid: string): number =>
	Arr.reduce(
		entriesOf(`/proc/${pid}/task`),
		0,
		(total, thread) => total + threadRanMillis(pid, thread)
	) + Option.match(statOf(pid), { onNone: () => 0, onSome: reapedOf })

/**
 * The CPU (ms) a process's runtime spent on its own helper threads (V8's platform workers, named `node-V8Worker`: its
 * garbage collector's and its compiler's), to the nanosecond (threadRanMillis), which follow the work of the process's
 * own threads and are none of a case's, on either leg of a guard (standingOf):
 * an idle worker's spent 1.3 ms a second under load (a kill trial of pool.test.ts#workersLeaveNoChild on toolchain
 * 182542c0, 2026-11-28, 40 ms over 30 s), past the 1 ms a second that shows a case's progress (runner/limits.ts
 * stalledShareOfCpu), so a case blocked for good read as working. None for a process gone or a system without /proc.
 */
const runtimeOf = (pid: string): number => ranBy(pid, runtimeThreadsOf(pid))

/** The threads of process `pid` that are its runtime's own (RUNTIME_THREAD), by their names. */
const runtimeThreadsOf = (pid: string): ReadonlyArray<string> =>
	Arr.filter(entriesOf(`/proc/${pid}/task`), (thread) =>
		Option.exists(textOf(`/proc/${pid}/task/${thread}/comm`), Str.startsWith(RUNTIME_THREAD))
	)

/** The CPU (ms) the threads `threads` of process `pid` ran (threadRanMillis), none for a thread gone. */
const ranBy = (pid: string, threads: ReadonlyArray<string>): number =>
	Arr.reduce(threads, 0, (total, thread) => total + threadRanMillis(pid, thread))

/**
 * This process's runtime threads (runtimeThreadsOf), named once for its life: Node starts its platform's workers as the
 * process starts, before any module of its runs, and they live as long as it does, so the names read the first time
 * hold for good. Read again at every work's beginning, a thread's name each, they were two thirds of an inline case's
 * CPU (lane TOOLCHAIN2's profile of one steered climb, 2026-11-30: runtimeOf 62.5% of the worker's samples, a case
 * 4.1 ms of CPU).
 */
const ownRuntimeThreads: () => ReadonlyArray<string> = (() => {
	let named: Option.Option<ReadonlyArray<string>> = Option.none()
	return () =>
		Option.getOrElse(named, () => {
			const threads = runtimeThreadsOf("self")
			named = Option.some(threads)
			return threads
		})
})()

/** The CPU (ms) this process's runtime spent on its own threads (runtimeOf, by its threads named once). */
const ownRuntime = (): number => ranBy("self", ownRuntimeThreads())

/**
 * The time (ms) a process's first thread waited on a runqueue while runnable (its schedstat's second field), one read;
 * none for a process gone or a system without /proc.
 */
const queuedOf = (pid: string): number =>
	textOf(`/proc/${pid}/schedstat`).pipe(
		Option.flatMap((text) => Arr.get(Str.split(" ")(Str.trim(text)), SCHEDSTAT.waited)),
		Option.match({ onNone: () => 0, onSome: (nanos) => Number(nanos) / SCHEDSTAT.nanosPerMilli })
	)

/**
 * `read`'s answer, the CPU this thread spent reading it reported to the process's watchdog as observation (live.ts
 * Watchdog observing), so no guard counts its own reading of /proc as the work it reads.
 */
const observedRead = <A>(read: () => A): A =>
	Option.match(Option.fromUndefinedOr(globalThis.bjornpagenTestingWatchdog), {
		onNone: read,
		onSome: (watchdog) => {
			const before = threadUsageNow()
			const answer = read()
			watchdog.observing(cpuMinus(threadUsageNow(), before))
			return answer
		}
	})

/**
 * A process's live descendants started at or after `since` (ms since the machine booted): a descendant started earlier
 * (a helper a need left running) is another case's, or no case's, and none of its own descendants is either. A
 * descendant reaped between two reads is counted in its reaper's waited-for children from then on.
 */
const descendantsOf = (pid: string, since: number): ReadonlyArray<string> => {
	const observers = observerPids()
	const children: ReadonlyArray<string> = Arr.filter(
		childrenOf(pid),
		(child) => !observers.has(child)
	)
	return Arr.flatMap(children, (child): ReadonlyArray<string> =>
		Option.match(statOf(child), {
			onNone: () => [],
			onSome: (field) =>
				field(PROC.started) + TICK_MILLIS < since ? [] : [child, ...descendantsOf(child, since)]
		})
	)
}

/** A process's tree read at once (lineageOf): its live descendants started since a work began, and its helpers. */
type Lineage = Readonly<{ descendants: ReadonlyArray<string>; helpers: ReadonlyArray<string> }>

/**
 * A process's live descendants started at or after `since` (ms since the machine booted; descendantsOf), and the
 * helpers its needs left running as a work of it began (the pool's watch of a worker, processWork): its live children
 * started before `since`, each with every live descendant of its own whenever it started, the observers left out: a
 * stage's server, its browser, a fake's process. A worker runs one unit at a time (runner/worker.ts), so a helper its
 * needs left running serves no other case, and a case waiting on it waits on its work. Both from one read of its
 * children and of each child's stat, where a reading of the pool's read them apart, twice (lane T-PARENT, 2026-12-01).
 */
const lineageOf = (pid: string, since: number): Lineage => {
	const observers = observerPids()
	const stated = Arr.getSomes(
		Arr.map(
			Arr.filter(childrenOf(pid), (child) => !observers.has(child)),
			(child) => Option.map(statOf(child), (field) => ({ child, started: field(PROC.started) }))
		)
	)
	const [descendants, helpers] = Arr.partition(stated, ({ child, started }) =>
		started + TICK_MILLIS < since
			? Result.fail([child, ...descendantsOf(child, 0)])
			: Result.succeed([child, ...descendantsOf(child, since)])
	)
	return { descendants: Arr.flatten(descendants), helpers: Arr.flatten(helpers) }
}

/** A helper a need's open left running: its pid and its start (ms since the machine booted), so a pid reused is not it. */
export type Helper = Readonly<{ pid: string; started: number }>

declare global {
	var bjornpagenTestingHelpers: ReadonlyArray<Helper> | undefined
}

/**
 * Where an open begins, to name what it leaves running (helpersSince): the boot clock now (bootMillisNow), none without
 * /proc.
 */
export const helpersMark = (): Option.Option<number> => bootMillisNow()

/**
 * The live descendants of this process started since `mark` (helpersMark), the observers left out: what an open begun
 * there left running once it opened, every open's of a group begun at once among them, each a need's helper.
 */
export const helpersSince = (mark: Option.Option<number>): ReadonlyArray<Helper> =>
	Option.match(mark, {
		onNone: () => [],
		onSome: (at) =>
			Arr.map(descendantsOf("self", at), (pid) => ({ pid, started: startedMillis(pid) }))
	})

/**
 * This process's needs' helpers gain `helpers`: what an open of its own left running (runner/opening.ts judgedGroup), or
 * the run needs' helpers its runner sent it (runner/protocol.ts ToWorker `runs`), so a worker knows the servers every
 * case of the run may wait on.
 */
export const helpersStated = (helpers: ReadonlyArray<Helper>): void => {
	globalThis.bjornpagenTestingHelpers = Arr.dedupeWith(
		[...(globalThis.bjornpagenTestingHelpers ?? []), ...helpers],
		(one, other) => one.pid === other.pid && one.started === other.started
	)
}

/** This process's needs' helpers as they were stated (helpersStated), every one: what its runner sends a worker it forks. */
export const helpersKnown = (): ReadonlyArray<Helper> => globalThis.bjornpagenTestingHelpers ?? []

/**
 * This process's needs' helpers that live (helpersKnown: a pid whose start is still the one stated), each with every live
 * descendant of its own whenever it started.
 */
const helpersLive = (): ReadonlyArray<string> =>
	Arr.flatMap(helpersKnown(), (helper): ReadonlyArray<string> =>
		startedMillis(helper.pid) === helper.started
			? [helper.pid, ...descendantsOf(helper.pid, 0)]
			: []
	)

/**
 * What a process tree has done that a guard counts beside its CPU: `queued`, the milliseconds its processes waited on a
 * runqueue while runnable, the machine's delay of work that wants to run; and `written`, the bytes its processes caused
 * to be written to storage, work a process does with next to no CPU. Both only grow, a tree's as its ledger keeps them
 * (StirLedger); a process blocked on something that does not come (a lock, a pipe, a stop) moves `written` not at all
 * and `queued` by its wake-ups' little waits alone (queuedBetween).
 */
export type Stir = Readonly<{ queued: number; written: number }>

/** No stir: a tree of no other process. */
const noStir: Stir = { queued: 0, written: 0 }

/**
 * A process tree's work as a guard reads it at once: the work (ms, cpu.ts Cpu: their user time) its processes spent,
 * each one's own and its waited-for children's, what its budget counts, and what they did beside (Stir), read in one walk of the tree, so a reading costs its process
 * no more than its CPU's reading did; `carried`, the CPU of the processes carrying its backends' waits and of its
 * needs' helpers, which spends none of its budget; `moving`, the CPU (ms) each process it counts has spent as counted
 * (its judged process under JUDGED, every other by its pid and its start), so a guard reads which one moved, never only
 * their sum; and `members`, the processes it counts at this reading by the same keys, its tree's, its backends', the
 * carriers of their waits and its helpers', so a guard sees one first counted or no longer counted: a start or an end of
 * its tree's, and for any process it counts, work over the window that no reading read, before its first count or after
 * its last.
 */
export type Effort = Readonly<{
	cpu: number
	stir: Stir
	carried: number
	moving: ReadonlyMap<string, number>
	members: ReadonlySet<string>
}>

/** No effort: no process. */
const noEffort: Effort = {
	cpu: 0,
	stir: noStir,
	carried: 0,
	moving: new Map(),
	members: new Set()
}

/** The key a work's judged process is counted under (Effort moving and members): one process for its life. */
export const JUDGED = "judged"

/** A process's key in a work's counts (Effort moving and members): its pid and its start, so a pid reused is another. */
const keyOf = (pid: string, started: number): string => `${pid}@${String(started)}`

/** Two processes' counts as one: every key of either, a key counted twice taking its larger count. */
const movingPlus = (
	one: ReadonlyMap<string, number>,
	other: ReadonlyMap<string, number>
): ReadonlyMap<string, number> => {
	const both = new Map(one)
	for (const [key, cpu] of other) {
		both.set(key, Math.max(both.get(key) ?? cpu, cpu))
	}
	return both
}

/**
 * What a process has done, its work (its user time and its waited-for children's, cpu.ts Cpu) and its stir: the time it waited to run while runnable, in milliseconds
 * (/proc/<pid>/schedstat, its first thread's), and the bytes it caused to be written to storage (/proc/<pid>/io); none
 * for a process gone or a system without /proc.
 */
const effortOfFields = (pid: string, field: (field: number) => number): Effort => {
	const queued = queuedOf(pid)
	const written = Option.match(textOf(`/proc/${pid}/io`), {
		onNone: () => 0,
		onSome: (text) =>
			Arr.reduce(Str.split("\n")(text), 0, (total, line) => {
				const [name, value] = Str.split(":")(line)
				return name === SCHEDSTAT.written ? total + Number(value) : total
			})
	})
	const ticks = (at: number) => (field(at) * millisPerSecond) / PROC.ticksPerSecond
	return {
		cpu: ticks(PROC.user) + ticks(PROC.childrenUser),
		stir: { queued, written },
		carried: 0,
		moving: new Map(),
		members: new Set()
	}
}

/** A process's effort read from its stat (effortOfFields); none for a process gone or a system without /proc. */
const effortOfProcess = (pid: string): Effort =>
	Option.match(fieldsOf(pid), {
		onNone: () => noEffort,
		onSome: (field) => effortOfFields(pid, field)
	})

/**
 * A judged process's own stir as its work counts it: its waits to run, and none of its writes, so its schedstat alone is
 * read (queuedOf). A process its case judges (the case's own, or the worker its pool watches) touches storage on its own
 * to fault its pages back and write its runner's records, as its timers and its guard's readings wake it under memory
 * pressure: an idle kill trial's case process took 72 major faults and read 0.9 MB in a minute on cassowary (toolchain
 * 182542c0, 2026-11-28), which read as a move in every window, so a case blocked for good was never judged. Writes its
 * descendants and its backends make still move it.
 */
const judgedStir = (pid: string): Stir => ({ queued: queuedOf(pid), written: 0 })

/** Two stirs summed. */
const stirPlus = (one: Stir, other: Stir): Stir => ({
	queued: one.queued + other.queued,
	written: one.written + other.written
})

/**
 * A tree's stir as its processes end: `last`, each live process's latest stir by its pid and its start (a pid the kernel
 * hands out again is another process), and `gone`, the stir its ended processes had at their last reading. A process's
 * runqueue wait and storage work leave /proc with it, so a tree summed over its live processes alone read less once a
 * child ended, and a window in which a busy child ended read a negative wait that cancelled its tree's CPU: metis's
 * level-template opens, whose `grizzle generate` and `grizzle migrate` children end inside a window, were judged stalled
 * having moved 40 and 68 s of CPU in it, their other processes having "waited -416238.3 ms" and "-216388.2 ms"
 * (trunk@metis at a53810cd, 2026-11-22).
 */
export type StirLedger = Readonly<{ last: ReadonlyMap<string, Stir>; gone: Stir }>

/** A tree's ledger before its first reading. */
export const noStirLedger: StirLedger = { last: new Map(), gone: noStir }

/** The ledger after a reading of a tree's live processes, by key: an ended process's last stir passes into `gone`. */
export const stirLedgerAfter = (
	ledger: StirLedger,
	live: ReadonlyArray<readonly [string, Stir]>
): StirLedger => {
	const now = new Map(live)
	return {
		last: now,
		gone: Arr.reduce(
			Arr.filter(Arr.fromIterable(ledger.last), ([key]) => !now.has(key)),
			ledger.gone,
			(total, [, stir]) => stirPlus(total, stir)
		)
	}
}

/** A tree's stir as its ledger keeps it: its live processes' and its ended ones' last, so it only grows. */
export const stirOfLedger = (ledger: StirLedger): Stir =>
	Arr.reduce(Arr.fromIterable(ledger.last.values()), ledger.gone, stirPlus)

/**
 * The effort of a tree's processes as a work reads them again and again (ownWork, processWork): their CPU summed, each
 * one's apart (moving) and which they are (members), and their stir kept by a ledger (StirLedger), so an ended
 * process's stays in it.
 */
const keptEffort = (): ((pids: ReadonlyArray<string>) => Effort) => {
	let ledger = noStirLedger
	return (pids) => {
		const read = Arr.flatMap(pids, (pid) =>
			Option.match(fieldsOf(pid), {
				onNone: () => [],
				onSome: (field) => [
					[keyOf(pid, field(PROC.started)), effortOfFields(pid, field), pid] as const
				]
			})
		)
		ledger = stirLedgerAfter(
			ledger,
			Arr.map(read, ([key, effort]) => [key, effort.stir] as const)
		)
		return {
			cpu: Arr.reduce(read, 0, (total, [, effort]) => total + effort.cpu),
			stir: stirOfLedger(ledger),
			carried: 0,
			moving: new Map(Arr.map(read, ([key, , pid]) => [key, ranMillis(pid)] as const)),
			members: new Set(Arr.map(read, ([key]) => key))
		}
	}
}

/** A process a work counts beside its tree: a backend it is the client of, or a process carrying its backend's wait. */
type Served = Readonly<{ pid: string; started: number }>

/** Two readings of one process's counters as one: each counter's larger, since a counter of a process never runs back. */
const counterMax = (one: Effort, other: Effort): Effort => ({
	...one,
	cpu: Math.max(one.cpu, other.cpu),
	stir: {
		queued: Math.max(one.stir.queued, other.stir.queued),
		written: Math.max(one.stir.written, other.stir.written)
	}
})

/**
 * The effort of the processes a work counts beside its tree, as it reads them again and again: each from the reading or
 * the refresh it was first seen at, or all of its effort where it started since the work began (`since`, ms since the
 * machine booted; none, for a set that counts each from its first sight alone), and frozen at its last reading once it
 * leaves the set, so a pooled connection's backend counts only what it did for this work, and the total only grows;
 * each one's count apart (moving), and the set it was handed now that lives (members), so a process that leaves it, its
 * work since its last reading read by nothing, is seen to leave. Each counter of a process is the largest it was read at
 * (counterMax), so a process that ends between its naming and its reading, whose files then read as nothing, stays at
 * what it last did, where it read as having run back to none and took its whole count out of the work's.
 */
const keptServed = (since: Option.Option<number>): ((members: ReadonlyArray<Served>) => Effort) => {
	const counted = new Map<
		string,
		Readonly<{ base: Effort; last: Effort; baseRan: number; lastRan: number }>
	>()
	return (members) => {
		for (const member of members) {
			const key = keyOf(member.pid, member.started)
			const now = effortOfProcess(member.pid)
			const ran = ranMillis(member.pid)
			const seen = counted.get(key)
			const fresh = Option.exists(since, (at) => member.started + TICK_MILLIS >= at)
			counted.set(
				key,
				seen === undefined
					? { base: fresh ? noEffort : now, last: now, baseRan: fresh ? 0 : ran, lastRan: ran }
					: { ...seen, last: counterMax(seen.last, now), lastRan: Math.max(seen.lastRan, ran) }
			)
		}
		const summed = Arr.reduce(
			Arr.fromIterable(counted.values()),
			noEffort,
			(total, { base, last }) => ({
				...total,
				cpu: total.cpu + last.cpu - base.cpu,
				stir: {
					queued: total.stir.queued + last.stir.queued - base.stir.queued,
					written: total.stir.written + last.stir.written - base.stir.written
				}
			})
		)
		return {
			...summed,
			moving: new Map(
				Arr.map(
					Arr.fromIterable(counted),
					([key, { baseRan, lastRan }]) => [key, lastRan - baseRan] as const
				)
			),
			members: new Set(
				Arr.map(
					Arr.filter(members, (member) => member.started > 0),
					(member) => keyOf(member.pid, member.started)
				)
			)
		}
	}
}

/**
 * What a tree's backends add to its effort (runner/backends.ts): each backend's CPU and stir as the tree's own, a backend
 * started since the work began with all of its effort, and the CPU of the processes carrying a backend's wait (a lock's
 * holders that work, the checkpointer) as `carried`, which moves the work and spends none of its budget. A carrier counts
 * from the refresh or the reading that first names it, however recently it started (TreeWork refresh counts the work's
 * backends as it names their carriers, so a carrier counts from the ask that names it): what it did before it carried
 * the wait moved nothing of this work, and its count rests on no comparison of its start with the work's beginning, so
 * none turns on how near that beginning it started. So a wait is named only at a refresh, a window's end, and what its
 * carrier did over the window before is read by nothing; and a backend or a carrier that leaves the set, its client's
 * session closed or its wait over, is frozen at its last reading, so what it did since is read by nothing. Each backend
 * and each carrier named is a member, by its key, so a window in which one was first counted or left is not judged on its
 * CPU (standingOf membersChanged), as one in which a process of the tree started or ended is not: a wait carried for all
 * of a window and first named at its end read as a stall (resources.test.ts cloneDropBehindAWorkingHolder's drop, behind
 * a holder that worked all of its first window, "moved 6 ms over 1.0 s", toolchain main at df6a23d1, 2026-11-30), and
 * so did the same drop's wait out of its holder's exit once the holder's backend, busy for all of the window but its
 * last 0.1 s, had ended before the window's end ("moved 2 ms over 1.0 s", toolchain main at 282685e0, 2026-12-08). A
 * carrier gone by its reading is no carrier.
 */
const keptBackends = (since: Option.Option<number>): ((tree: ReadonlyArray<string>) => Effort) => {
	const served = keptServed(since)
	const carriers = keptServed(Option.none())
	return (tree) => {
		const backends = backendsOf(tree)
		const own = served(
			Arr.map(backends, (backend) => ({ pid: backend.pid, started: startedMillis(backend.pid) }))
		)
		const mine = new Set(Arr.map(backends, (backend) => backend.pid))
		const named = Arr.filter(
			Arr.map(
				Arr.filter(Arr.dedupe(Arr.flatMap(backends, carriersOf)), (pid) => !mine.has(pid)),
				(pid) => ({ pid, started: startedMillis(pid) })
			),
			(carrier) => carrier.started > 0
		)
		const carrying = carriers(named)
		return {
			cpu: own.cpu,
			stir: own.stir,
			carried: carrying.cpu,
			moving: movingPlus(own.moving, carrying.moving),
			members: new Set([...own.members, ...carrying.members])
		}
	}
}

/**
 * What the helpers a work waits on add to its effort (helpersLive, lineageOf): their CPU and their backends', all of it
 * `carried`, which moves the work and spends none of its budget, and their stir, so a helper the machine keeps from
 * running takes that time out of the work's windows as a process of its tree does (standingOf), each counted from the
 * reading or the refresh that first sees it, and each a member of its (Effort members) while it is counted, as a
 * process of its tree is. A helper's work is counted once where it lives, in its worker's readying and reaped children or the runner's
 * run part, so a run on more workers, each of whose servers warms up on its first case, spends no more of any budget;
 * and a case whose only progress is a server working for it under load is never judged idle.
 */
const keptHelpers = (): ((helpers: ReadonlyArray<string>) => Effort) => {
	const own = keptServed(Option.none())
	const served = keptBackends(Option.none())
	return (helpers) => {
		const theirs = own(Arr.map(helpers, (pid) => ({ pid, started: startedMillis(pid) })))
		const backends = served(helpers)
		return {
			cpu: 0,
			stir: stirPlus(theirs.stir, backends.stir),
			carried: theirs.cpu + backends.cpu + backends.carried,
			moving: movingPlus(theirs.moving, backends.moving),
			members: new Set([...theirs.members, ...backends.members])
		}
	}
}

/** `helpers` but the members of the work's own tree, whose CPU is its own already, so none is counted twice. */
const helpersApart = (
	helpers: ReadonlyArray<string>,
	tree: ReadonlyArray<string>
): ReadonlyArray<string> => {
	const own = new Set(tree)
	return Arr.filter(helpers, (pid) => !own.has(pid))
}

/** When a process started, in ms since the machine booted; 0 for a process gone. */
const startedMillis = (pid: string): number =>
	Option.match(statOf(pid), { onNone: () => 0, onSome: (field) => field(PROC.started) })

/**
 * This process's own CPU so far, every thread's but what it spent observing its cases, in milliseconds, both ways
 * (cpu.ts Cpu): process.cpuUsage, a system call and no file, less the observer's (live.ts Watchdog's observed: the watchdog thread's
 * CPU, and the main thread's in each reading of a case's work, its walk of /proc for descendants among it), which no
 * case spends. A worker runs its units one at a time and a search its cases one at a time (runner/worker.ts
 * evaluating, explore.ts windowOf), so with the observer left out a case's window holds only its own work.
 * Counted as a case's, the observer's work read as the case's progress and spent its budget: of 192 planted threads
 * that only wait, under a 71 ms deadline, one read as working at its first answer and one spent its 71 ms by its
 * second, neither doing anything (~/.cache/metis/SLOP-FIXER-2-scratch/watchdog/probe4, r4-11 and r2-32, 2026-11-22). A
 * case's own worker threads count, a held case's near none, a running one's real work; V8's helpers are here too, and
 * a guard leaves them out of both its legs (standingOf, runtimeOf).
 */
export const ownUsage = (): Cpu => cpuMinus(cpuOf(process.cpuUsage()), observersCpu())

/** This process's own work so far (ownUsage's `work`, cpu.ts Cpu), in milliseconds: what a budget of it counts. */
export const ownCpu = (): number => ownUsage().work

/**
 * The CPU (ms, both ways: cpu.ts Cpu) this process has spent observing its work, which its own guards leave out of it
 * (ownUsage): its watchdog
 * thread's and every reading its guards made (the watchdog's observing, the backends ledger's observed), all of it the
 * runner's, none a case's.
 */
const observersCpu = (): Cpu =>
	cpuPlus(
		Option.match(Option.fromUndefinedOr(globalThis.bjornpagenTestingWatchdog), {
			onNone: () => noCpu,
			onSome: (watchdog) => watchdog.observed()
		}),
		observedCpu()
	)

/** The CPU (ms) of the children a process has waited for, all they ran (cpu.ts Cpu `ran`). */
const reapedOf = (field: (field: number) => number): number =>
	field(PROC.childrenUser) + field(PROC.childrenSystem)

/** The CPU (ms) of the children a process has waited for, both ways (cpu.ts Cpu). */
const reapedUsageOf = (field: (field: number) => number): Cpu => ({
	work: field(PROC.childrenUser),
	ran: reapedOf(field)
})

/**
 * This process's waited-for children's CPU, charged to the start of the child it was each's (reapedSince): the kernel
 * adds a child's CPU to its parent's stat as the parent waits for it, so a work that read the parent's growth there
 * counted a child of an earlier case's, reaped while it ran, as its own: forty children an idle case killed and did not
 * wait for were reaped in the next case's readings, 240 ms of the 302 ms it grew by beyond its unread growth (lane
 * TEARDOWN, 2026-11-30). Every start of a child (ChildProcess's spawn, which spawn, exec, execFile and fork all reach)
 * opens a slot in the order of the starts, and as the child is waited for (its exit, told in the turn its waitpid
 * returns) the stat's growth since the last charge is the slot's; a synchronous start's child, waited for inside its
 * call, is charged as the call returns (reapedNow) to a slot opened then. A work's reaped CPU is its slots', those
 * opened from its mark (reapedMark) on, a suffix sum over a Fenwick tree of the slots, so a reading costs a logarithm
 * of the starts the process made. What a slot is charged is its child's, except when children are waited for in one
 * turn (the first one's exit is charged all of theirs) or a child no start opened a slot for is waited for (charged to
 * the next charge's slot): none of the runner's are.
 */
type ReapedLedger = {
	/** The CPU (ms, both ways: cpu.ts Cpu) each slot was charged, by slot. */
	charged: Array<Cpu>
	/** The Fenwick tree over `charged`, 1-based, its length a power of two (its slot 0 unused). */
	tree: Array<Cpu>
	/** The waited-for children's CPU (ms, both ways) the stat stated at the last charge. */
	read: Cpu
	/** The slot a charge with no child of its own takes: the last opened, if no start or mark came since. */
	loose: Option.Option<number>
}

/** The CPU (ms, both ways) this process's stat states its waited-for children spent; none without /proc. */
const reapedNowRead = (): Cpu =>
	Option.match(statOf("self"), { onNone: () => noCpu, onSome: reapedUsageOf })

declare global {
	var bjornpagenTestingReaped: ReapedLedger | undefined
}

/**
 * The process's own ledger (each thread's, as each loads its own child_process), made with its starts' hook
 * (childrenCharged) the first time it is read, as this module loads.
 */
const reapedLedgerOf = (): ReapedLedger => {
	if (globalThis.bjornpagenTestingReaped === undefined) {
		const ledger: ReapedLedger = {
			charged: [],
			tree: [noCpu, noCpu],
			read: reapedNowRead(),
			loose: Option.none()
		}
		globalThis.bjornpagenTestingReaped = ledger
		childrenCharged(ledger)
	}
	return globalThis.bjornpagenTestingReaped
}

/** Adds `cpu` to slot `slot` of the ledger's tree. */
const treeAdded = (ledger: ReapedLedger, slot: number, cpu: Cpu): void => {
	for (let at = slot + 1; at < ledger.tree.length; at += at & -at) {
		ledger.tree[at] = cpuPlus(ledger.tree[at] ?? noCpu, cpu)
	}
}

/** What the ledger's slots below `slots` were charged. */
const chargedBelow = (ledger: ReapedLedger, slots: number): Cpu => {
	let sum = noCpu
	for (let at = slots; at > 0; at -= at & -at) {
		sum = cpuPlus(sum, ledger.tree[at] ?? noCpu)
	}
	return sum
}

/** A new slot of the ledger, its tree doubled and rebuilt when it is full. */
const slotOpened = (ledger: ReapedLedger): number => {
	const slot = ledger.charged.length
	ledger.charged.push(noCpu)
	if (ledger.charged.length >= ledger.tree.length) {
		ledger.tree = Array.from({ length: ledger.tree.length * 2 }, () => noCpu)
		Arr.forEach(ledger.charged, (cpu, at) => treeAdded(ledger, at, cpu))
	}
	return slot
}

/** The stat's growth since the last charge charged to `slot`. */
const chargedTo = (ledger: ReapedLedger, slot: number): void => {
	const read = reapedNowRead()
	const grown = cpuMinus(read, ledger.read)
	ledger.read = read
	ledger.charged[slot] = cpuPlus(ledger.charged[slot] ?? noCpu, grown)
	treeAdded(ledger, slot, grown)
}

/** The stat's growth since the last charge charged to the loose slot (ReapedLedger loose), opened if there is none. */
const chargedLoose = (ledger: ReapedLedger): void => {
	const slot = Option.getOrElse(ledger.loose, () => slotOpened(ledger))
	ledger.loose = Option.some(slot)
	chargedTo(ledger, slot)
}

/** A child as this process starts it (ChildProcess). */
type Started = ReturnType<typeof unwatched.spawn>

/**
 * Every child this process starts given a slot of the ledger as it starts, and the stat's growth as it is waited for
 * charged to it (ReapedLedger). Installed as this module loads.
 */
const childrenCharged = (ledger: ReapedLedger): void => {
	const prototype: object = process.getBuiltinModule("node:child_process").ChildProcess.prototype
	const original: unknown = Reflect.get(prototype, "spawn")
	if (!isCallable(original)) {
		return
	}
	Reflect.set(prototype, "spawn", function (this: Started, ...args: Array<unknown>): unknown {
		const slot = slotOpened(ledger)
		ledger.loose = Option.none()
		const started = Reflect.apply(original, this, args)
		this.prependListener("exit", () => chargedTo(ledger, slot))
		return started
	})
}

reapedLedgerOf()

/**
 * The mark a work's reaped CPU is read from (reapedSince): every child started from now on is its, none before. Reads
 * no file, so a case that ends synchronously reads none (case.test.ts aCaseReadsNoFileUnlessItYields).
 */
export const reapedMark = (): number => {
	const ledger = reapedLedgerOf()
	ledger.loose = Option.none()
	return ledger.charged.length
}

/** The CPU (ms, both ways) of the waited-for children started from `mark` on (reapedMark), read now. */
const reapedSince = (mark: number): Cpu => {
	const ledger = reapedLedgerOf()
	chargedLoose(ledger)
	return cpuMinus(chargedBelow(ledger, ledger.charged.length), chargedBelow(ledger, mark))
}

/** The children a synchronous start waited for, charged to a slot of their own as it returns (live.ts). */
export const reapedNow = (): void => {
	const ledger = reapedLedgerOf()
	ledger.loose = Option.none()
	chargedLoose(ledger)
}

/**
 * Now, in milliseconds since the machine booted, off /proc/uptime: the boot clock a process's start is stated in
 * (/proc/<pid>/stat's start), to its hundredth of a second; none without /proc. A work reads it as it begins, so a
 * process's start and the work's beginning are compared on one clock. The live clock placed on the boot clock through
 * this process's start (performance.timeOrigin) is rejected: Node sets its time origin after the kernel starts the
 * process, so it lands as much early as the process took to start (2 to 50 ms measured on cassowary under load), and a
 * process started that long before the work read as started since it.
 */
const bootMillisNow = (): Option.Option<number> =>
	Option.map(
		textOf("/proc/uptime"),
		(uptime) => Number(Arr.getUnsafe(Str.split(" ")(uptime), 0)) * millisPerSecond
	)

/**
 * A process's declared waits on work other processes do (live.ts waitingOn): how many are open, since when (ms on the
 * live clock) the first of the open ones began, and the wall milliseconds the closed ones spent. Such a wait waits on
 * work that names no holder this process can read: a template's build lock, PostgreSQL's work behind a need's open or
 * take. It spends no CPU of the waiter's tree, and it ends once that work is done, each of its doers guarded in turn (a
 * backend by PostgreSQL once its client is gone), so a guard's stall leg counts none of its wall time: the leg is for
 * work blocked on something that will not come.
 */
export type Waits = Readonly<{ open: number; since: number; spent: number }>

/** No wait declared yet. */
export const noWaits: Waits = { open: 0, since: 0, spent: 0 }

/** `waits` with one more wait open, entered at `wall`. */
export const waitEntered = (waits: Waits, wall: number): Waits =>
	waits.open === 0
		? { open: 1, since: wall, spent: waits.spent }
		: { open: waits.open + 1, since: waits.since, spent: waits.spent }

/** `waits` with one open wait closed at `wall`; the last to close ends the span the first opened. */
export const waitLeft = (waits: Waits, wall: number): Waits =>
	waits.open === 1
		? { open: 0, since: 0, spent: waits.spent + (wall - waits.since) }
		: { open: waits.open - 1, since: waits.since, spent: waits.spent }

/** The wall milliseconds spent in declared waits by `wall`: the closed ones', and the open span's so far. */
export const waitedBy = (waits: Waits, wall: number): number =>
	waits.spent + (waits.open > 0 ? wall - waits.since : 0)

/**
 * What a process tells its pool of its work, which the pool watches from outside it (runner/protocol.ts FromWorker): its
 * first declared wait on work opened (`waiting`), its last one closed (`waited`), and the CPU (ms, both ways: cpu.ts Cpu)
 * its observers have spent so far (`observing`, observersCpu), which the pool leaves out of the process's work as its own guards do.
 */
export type Told =
	| Readonly<{ kind: "waiting" }>
	| Readonly<{ kind: "waited" }>
	| Readonly<{ kind: "observing"; cpu: Cpu }>

/** An open declared wait: its own id, and what it waits on (`on`, its name). */
type OpenWait = Readonly<{ id: number; on: string }>

/**
 * A process's declared waits, each open one (its name: a template's build), the name of the last that closed, the next
 * wait's id, the observers' CPU (ms) it last told, and where it tells each (Told): to its pool, in a worker
 * (runner/worker.ts), since the pool watches the worker from outside it; nowhere in a process no pool watches.
 */
type ProcessWaits = {
	waits: Waits
	open: ReadonlyArray<OpenWait>
	last: Option.Option<string>
	next: number
	observing: Cpu
	report: Option.Option<(told: Told) => void>
}

declare global {
	var bjornpagenTestingWaits: ProcessWaits | undefined
}

/** This process's declared waits: one ledger a process, as its waits are its own whatever run or case opened them. */
const processWaits = (): ProcessWaits => {
	globalThis.bjornpagenTestingWaits ??= {
		waits: noWaits,
		open: [],
		last: Option.none(),
		next: 0,
		observing: noCpu,
		report: Option.none()
	}
	return globalThis.bjornpagenTestingWaits
}

/**
 * The PostgreSQL backends this process's sessions opened (pg/session.ts pgSession), by pid, each with the CPU of it this
 * process has counted (ms), and what the ones that closed since its last count spent past theirs: each backend counted
 * by the one process that opened it, off its own /proc stat at each count and as its session ends, before its
 * Terminate, so a backend that came and went between two counts is counted whole, and another process's never.
 */
type SessionBackends = { open: Map<string, number>; closed: number }

declare global {
	var bjornpagenTestingSessionBackends: SessionBackends | undefined
}

/** This process's session backends: one ledger a process, as a backend is its opener's whatever case opened it. */
const sessionBackends = (): SessionBackends => {
	globalThis.bjornpagenTestingSessionBackends ??= { open: new Map(), closed: 0 }
	return globalThis.bjornpagenTestingSessionBackends
}

/** A backend's work so far (ms, cpu.ts Cpu), none past `counted` for a backend gone. */
const backendCpu = (pid: string, counted: number): number =>
	Option.match(statOf(pid), { onNone: () => counted, onSome: workOf })

/** A session of this process opened the backend `pid`, all of whose CPU is its own from its start. */
export const sessionOpened = (pid: string): void => {
	sessionBackends().open.set(pid, 0)
}

/** The session of the backend `pid` ends: what it spent past its last count is counted, read before its Terminate. */
export const sessionClosed = (pid: string): void => {
	const ledger = sessionBackends()
	const counted = ledger.open.get(pid) ?? 0
	ledger.closed += backendCpu(pid, counted) - counted
	ledger.open.delete(pid)
}

/**
 * What this process's session backends spent since its last count (ms): every open one's CPU past its count, each
 * counted again at it, and every closed one's past its last count.
 */
export const sessionsSpent = (): number => {
	const ledger = sessionBackends()
	let spent = ledger.closed
	ledger.closed = 0
	for (const [pid, counted] of ledger.open) {
		const now = backendCpu(pid, counted)
		spent += now - counted
		ledger.open.set(pid, now)
	}
	return spent
}

/** What this process tells of its work (Told) goes to `report` from now on. */
export const reportTo = (report: (told: Told) => void): void => {
	processWaits().report = Option.some(report)
}

/**
 * This process's observers' CPU told, once it has grown a tick (TICK_MILLIS, the grain the pool reads a process's CPU
 * at, off its stat) past what was last told: so the pool's reading of the process holds less than a tick of its
 * observers' work, finer than it reads, and an observer that reads often costs a message no more than once a tick of its
 * CPU. The message is its observing, as its readings are. Told after each reading a guard of the process makes.
 */
const observersTold = (): void => {
	const ledger = processWaits()
	Option.map(ledger.report, (report) => {
		const cpu = observersCpu()
		if (cpu.ran - ledger.observing.ran >= TICK_MILLIS) {
			ledger.observing = cpu
			observedRead(() => report({ kind: "observing", cpu }))
		}
	})
}

/**
 * One of this process's declared waits opens at `wall`, waiting on `on` (live.ts waitingOn), reported when it is the
 * first open: its id, which closes it.
 */
export const enterWait = (wall: number, on: string): number => {
	const ledger = processWaits()
	const id = ledger.next
	ledger.next = id + 1
	ledger.waits = waitEntered(ledger.waits, wall)
	ledger.open = [...ledger.open, { id, on }]
	if (ledger.waits.open === 1) {
		Option.map(ledger.report, (report) => report({ kind: "waiting" }))
	}
	return id
}

/** The declared wait `id` closes at `wall`, reported when it was the last open. */
export const leaveWait = (wall: number, id: number): void => {
	const ledger = processWaits()
	Option.map(
		Arr.findFirstIndex(ledger.open, (open) => open.id === id),
		(at) => {
			ledger.last = Option.map(Arr.get(ledger.open, at), (closed) => closed.on)
			ledger.open = Arr.remove(ledger.open, at)
			ledger.waits = waitLeft(ledger.waits, wall)
			if (ledger.waits.open === 0) {
				Option.map(ledger.report, (report) => report({ kind: "waited" }))
			}
		}
	)
}

/** What this process's open declared waits on work wait on, in the order they opened: what a verdict's report names. */
export const waitedOnNow = (): ReadonlyArray<string> =>
	Arr.map(processWaits().open, (open) => open.on)

/**
 * The declared waits that hold this process's work now: those open (waitedOnNow), or where none is, the last that
 * closed, since waits that follow one another hold the work between two of them as well (a poll of waits is between two
 * at most readings), so a work its waits held is never read as held by none.
 */
const waitsHolding = (): ReadonlyArray<string> =>
	Arr.match(waitedOnNow(), {
		onEmpty: () => Option.toArray(processWaits().last),
		onNonEmpty: (open) => open
	})

/** What a hung case's report adds of the declared waits open at its verdict: what each waits on, or nothing. */
export const waitedOnText = (on: ReadonlyArray<string>): string =>
	Arr.match(on, {
		onEmpty: () => "",
		onNonEmpty: (open) => `; its declared waits open then wait on ${Arr.join(open, "; ")}`
	})

/** The wall milliseconds this process has spent in declared waits by `wall`. */
const ownWaited = (wall: number): number => waitedBy(processWaits().waits, wall)

/**
 * A process tree's work as a guard reads it: where it began, the CPU (ms) it has spent by now, on the same scale, the
 * wall milliseconds it has spent in declared waits on work by a moment on the live clock (Waits), and what the declared
 * waits holding it now wait on (`holding`: a process's own, waitsHolding; another's reach its pool unnamed, so none).
 * Its live descendants count only when started since it began; a descendant started earlier (a helper a need left
 * running) and the run's helpers are no part of its budget, and their work, carried, moves it (keptHelpers). Its
 * `refresh` reads its backends again, asks their servers what carries their waits and counts each from then, giving
 * the processes it counts beside its tree as it ends (Effort members), so the window a guard begins with holds those its
 * first refresh counted (firstWindowOf).
 */
export type TreeWork = Readonly<{
	began: Reading
	waited: (wall: number) => number
	holding: () => ReadonlyArray<string>
	effort: () => Effort
	runtime: () => number
	refresh: Effect.Effect<ReadonlySet<string>>
}>

/** A reading of `work` at `wall` on the live clock. */
export const readingOf = (work: TreeWork, wall: number): Reading => {
	const effort = work.effort()
	return {
		wall,
		cpu: effort.cpu,
		waited: work.waited(wall),
		holding: work.holding(),
		stir: effort.stir,
		carried: effort.carried,
		runtime: work.runtime(),
		moving: effort.moving,
		members: effort.members
	}
}

/**
 * The window a guard of `work` begins with (live.ts overrun): its beginning, after a first refresh (TreeWork refresh),
 * with the processes that refresh counts beside its tree among its members, each counted from then: so a backend that
 * served the work from its beginning, a session a case opened before it began, is no start of its first window, where a
 * window began with its beginning's members alone read each such backend as first counted at its end, and an idle case
 * with a session was judged a whole window late.
 */
export const firstWindowOf = (work: TreeWork): Effect.Effect<Reading> =>
	Effect.map(work.refresh, (counted) => ({
		...work.began,
		members: new Set([...work.began.members, ...counted])
	}))

/**
 * This process's work, begun at `wall` on the live clock with `ownThen` CPU (ownUsage, read as the work began), read at
 * `now` on the live clock, its guard's (runner/case.ts guarded): its own CPU, every thread's, its waited-for children's,
 * and its live descendants' started since it began, its budget counting their work and its stall leg all they ran
 * (cpu.ts Cpu); the work of the helpers its needs and the run's left running, carried
 * (keptHelpers); and the stir of the process itself beside its descendants', so a main thread the machine keeps from
 * running takes that time out of its windows (standingOf) and is never stalled for it, while one that waits by its own
 * choice is. Its guard makes it once the work has yielded, `now` then, so work that runs to its end synchronously reads
 * no file: its beginning on the boot clock is `now`'s less the live clock's time since `wall`, so a child the work
 * started before it yielded is still its own; its reaped children's CPU, its runtime's threads' CPU and its stir are read
 * at `now`, so a child it reaped before it first yielded counts none of its CPU, and what its runtime's threads spent
 * before then counts as the work's; its reaped children are those it started from `mark` on (reapedMark, taken as it
 * began), whenever they are waited for, so a child an earlier work started is none of its CPU (ReapedLedger). Without
 * /proc its own CPU counts alone. A watchdog reads no such work: it judges a
 * held main thread by that thread's own CPU (mainThreadWork).
 */
export const ownWork = (wall: number, ownThen: Cpu, now: number, mark: number): TreeWork => {
	const stirOwn = (): Stir => judgedStir("self")
	const since = Option.map(bootMillisNow(), (boot) => boot - (now - wall))
	const reaped = reapedSince(mark)
	const kept = keptEffort()
	const backends = keptBackends(since)
	const helping = keptHelpers()
	const tree = (): ReadonlyArray<string> => [
		"self",
		...Option.match(since, { onNone: () => [], onSome: (at) => descendantsOf("self", at) })
	]
	const helpers = helpersLive
	return {
		began: {
			wall,
			cpu: ownThen.work + reaped.work,
			waited: ownWaited(wall),
			holding: waitsHolding(),
			stir: stirOwn(),
			carried: 0,
			runtime: ownRuntime(),
			moving: new Map([[JUDGED, ownThen.ran + reaped.ran]]),
			members: new Set([JUDGED])
		},
		waited: ownWaited,
		holding: waitsHolding,
		runtime: () => observedRead(ownRuntime),
		effort: () => {
			const reading = threadUsageNow()
			const own = cpuPlus(ownUsage(), reapedSince(mark))
			const members = tree()
			const descendants = kept(Arr.drop(members, 1))
			const served = backends(members)
			const helped = helping(helpersApart(helpers(), members))
			const stir = stirPlus(
				stirPlus(stirPlus(stirOwn(), descendants.stir), served.stir),
				helped.stir
			)
			const spent = cpuMinus(threadUsageNow(), reading)
			Option.map(Option.fromUndefinedOr(globalThis.bjornpagenTestingWatchdog), (watchdog) =>
				watchdog.observing(spent)
			)
			observersTold()
			return {
				cpu: own.work + descendants.cpu + served.cpu,
				stir,
				carried: served.carried + helped.carried,
				moving: movingPlus(
					movingPlus(movingPlus(new Map([[JUDGED, own.ran]]), descendants.moving), served.moving),
					helped.moving
				),
				members: new Set([JUDGED, ...descendants.members, ...served.members, ...helped.members])
			}
		},
		refresh: Effect.andThen(
			refreshBackends("self", () => [...tree(), ...helpers()]),
			Effect.sync(() => {
				const counted = observedRead(
					() => new Set([...backends(tree()).members, ...helping(helpers()).members])
				)
				observersTold()
				return counted
			})
		)
	}
}

/**
 * The held main thread's work, begun at `wall` on the live clock (`liveNow` its reading), as a case's watchdog judges it
 * (live.ts watchedCase): the thread's own CPU (cpu.ts threadUsageNow), which its runtime's threads do not move, and the work of the
 * descendants it started since, all of each one's, so it reads no file to begin; a synchronous start is a declared wait
 * of the thread on its child (live.ts synchronousStartsWaited), so a window that held one is never whole: its beginning on the boot clock is placed at its first reading, the
 * boot clock's now less the live clock's time since `wall`. The watchdog acts only on a case that holds the main thread
 * without yielding: one that spends its CPU there is a runaway, one whose thread and descendants do not move (blocked in
 * Atomics.wait, a read that never returns) is stalled, and one blocked on a child that works is working
 * (blocking.test.ts#watchdog's body that blocks on a storing child). Its thread's waits to run are not read, so a held
 * thread the machine starves for a whole window, its descendants idle, reads as stalled: one that holds the main thread
 * past its deadline and the watchdog's grace is hung either way.
 */
export const mainThreadWork = (wall: number, liveNow: () => number): TreeWork => {
	const began = threadUsageNow()
	const kept = keptEffort()
	const since = (() => {
		let placed: Option.Option<Option.Option<number>> = Option.none()
		return (): Option.Option<number> =>
			Option.getOrElse(placed, () => {
				const at = Option.map(bootMillisNow(), (boot) => boot - (liveNow() - wall))
				placed = Option.some(at)
				return at
			})
	})()
	return {
		began: {
			wall,
			cpu: began.work,
			waited: ownWaited(wall),
			holding: waitsHolding(),
			stir: noStir,
			carried: 0,
			runtime: 0,
			moving: new Map([[JUDGED, began.ran]]),
			members: new Set([JUDGED])
		},
		waited: ownWaited,
		holding: waitsHolding,
		runtime: () => 0,
		effort: () => {
			const cpu = threadUsageNow()
			const descendants = since().pipe(
				Option.match({ onNone: () => [], onSome: (at) => descendantsOf("self", at) }),
				kept
			)
			return {
				cpu: cpu.work + descendants.cpu,
				stir: descendants.stir,
				carried: 0,
				moving: movingPlus(new Map([[JUDGED, cpu.ran]]), descendants.moving),
				members: new Set([JUDGED, ...descendants.members])
			}
		},
		refresh: Effect.succeed(new Set())
	}
}

/**
 * Another process's work, begun at `wall` on the live clock (the pool's watch of a worker): its own CPU, its waited-for
 * children's, and its live descendants' started since, the work of the helpers its needs and the run's left running,
 * carried (keptHelpers), the wall time `waited` says it spent in declared waits on work, and the stir of the worker
 * itself beside its descendants', the work set its own guards read (ownWork): as they do, it leaves out the CPU its
 * observers spent, `observers` as the process last told it (Told observing), so a worker whose only work is its guards'
 * readings and its watchdog moves by less than a tick, where it read at about 1.3 ms a second under census load, above
 * the pool's floor of a graced window, and a pool that ignored its declared waits let it be (pool.test.ts
 * declaredWaitKept's kill survived census 7, TOOLCHAIN5's reading, 2026-11-30). A process this one
 * cannot read (none started, gone, or no /proc) reads as spending nothing, so its work never moves and a guard ends it
 * after one deadline of wall time outside its waits, as the live clock did.
 */
export const processWork = (
	pid: Option.Option<number>,
	wall: number,
	waited: (wall: number) => number,
	observers: () => Cpu
): TreeWork => {
	const since = bootMillisNow()
	const owner = Option.match(pid, { onNone: () => "unstarted", onSome: String })
	const own = () =>
		pid.pipe(
			Option.flatMap((id) => statOf(String(id))),
			Option.match({
				onNone: () => 0,
				onSome: workOf
			})
		)
	const kept = keptEffort()
	const backends = keptBackends(since)
	const helping = keptHelpers()
	const read = (): Readonly<{ tree: ReadonlyArray<string>; helpers: ReadonlyArray<string> }> => {
		const lineage = pid.pipe(
			Option.zipWith(since, (id, at) => lineageOf(String(id), at)),
			Option.getOrElse((): Lineage => ({ descendants: [], helpers: [] }))
		)
		return {
			tree: [...pid.pipe(Option.map(String), Option.toArray), ...lineage.descendants],
			helpers: [...lineage.helpers, ...helpersLive()]
		}
	}
	const runtime = (): number =>
		observedRead(() =>
			Option.match(pid, { onNone: () => 0, onSome: (id) => runtimeOf(String(id)) })
		)
	const effort = (): Effort =>
		observedRead(() => {
			const { tree: members, helpers } = read()
			const theirs = kept(Arr.drop(members, Option.isSome(pid) ? 1 : 0))
			const served = backends(members)
			const helped = helping(helpersApart(helpers, members))
			const its = Option.match(pid, {
				onNone: () => noStir,
				onSome: (id) => judgedStir(String(id))
			})
			const observed = observers()
			const judged =
				Option.match(pid, { onNone: () => 0, onSome: (id) => ranMillis(String(id)) }) - observed.ran
			return {
				cpu: own() - observed.work + theirs.cpu + served.cpu,
				stir: stirPlus(stirPlus(stirPlus(its, theirs.stir), served.stir), helped.stir),
				carried: served.carried + helped.carried,
				moving: movingPlus(
					movingPlus(movingPlus(new Map([[JUDGED, judged]]), theirs.moving), served.moving),
					helped.moving
				),
				members: new Set([JUDGED, ...theirs.members, ...served.members, ...helped.members])
			}
		})
	const began = effort()
	return {
		began: {
			wall,
			cpu: began.cpu,
			waited: waited(wall),
			holding: [],
			stir: began.stir,
			carried: began.carried,
			runtime: runtime(),
			moving: began.moving,
			members: began.members
		},
		waited,
		runtime,
		holding: () => [],
		effort,
		refresh: Effect.andThen(
			refreshBackends(owner, () => {
				const { tree, helpers } = read()
				return [...tree, ...helpers]
			}),
			Effect.sync(() =>
				observedRead(() => {
					const { tree, helpers } = read()
					return new Set([...backends(tree).members, ...helping(helpers).members])
				})
			)
		)
	}
}

/**
 * How much work a piece of work may do, in milliseconds, one number for each of a guard's legs: `cpu`, the CPU its
 * process tree may spend, its budget; and `stall`, the wall time outside declared waits on work over which that CPU must
 * move, its window; and `waited`, the wall time its declared waits on work may hold it in all (boundOver). A case's
 * deadline is the first two (deadlineBound); a need's open is judged by its owner's budget and the runner's stall
 * window (runner/limits.ts needStallMillis), which are different numbers with different evidence.
 */
export type Bound = Readonly<{ cpu: number; stall: number; waited: number }>

/**
 * The bound of `cpu` milliseconds of CPU and a stall window of `stall`: its declared waits on work may hold it
 * waitedWindows of those windows of wall time in all (runner/limits.ts).
 */
export const boundOver = (cpu: number, stall: number): Bound => ({
	cpu,
	stall,
	waited: stall * waitedWindows
})

/** A case's deadline as a guard judges it: `deadline` milliseconds of CPU, and as the window its CPU must move over. */
export const deadlineBound = (deadline: number): Bound => boundOver(deadline, deadline)

/**
 * A judge of `work` under `bound` that keeps its window between readings: at each reading, at `wall` on the live clock,
 * it gives the leg the work is over its bound by, with what it measured (Overrun: spent, or stalled over a whole
 * window), or none, carrying a working window forward.
 */
export const judgeOf = (
	work: TreeWork,
	bound: Bound
): ((wall: number) => Option.Option<Overrun>) => {
	let window = work.began
	return (wall) => {
		const standing = standingOf({
			began: work.began,
			window,
			now: readingOf(work, wall),
			bound
		})
		if (standing.kind !== "working") {
			return Option.some(standing)
		}
		window = standing.window
		return Option.none()
	}
}

/**
 * A reading of a case's work: the live clock, the work its process tree has spent (cpu.ts Cpu), and the wall time it
 * has spent in declared waits on work (Waits), all in milliseconds; the stir of the processes of its tree but the guard's own (Stir);
 * the CPU carrying its waits; its runtime's own threads' CPU (runtimeOf); each counted process's CPU apart (Effort
 * moving), and the processes it counts (Effort members).
 */
export type Reading = Readonly<{
	wall: number
	cpu: number
	waited: number
	holding: ReadonlyArray<string>
	stir: Stir
	carried: number
	runtime: number
	moving: ReadonlyMap<string, number>
	members: ReadonlySet<string>
}>

/**
 * Where a piece of work stands against its bound at a reading: working, with the window it is judged over next (the
 * reading its current window began at, or this one once a whole stall window of wall time outside declared waits has
 * passed) and when to read it again; or over its bound (Overrun).
 */
export type Standing = Readonly<{ kind: "working"; window: Reading; readAgainAt: number }> | Overrun

/**
 * Which of a guard's legs a piece of work is over its bound by, with what it measured: `spent`, its tree's CPU since it
 * began (`spent`, ms) at its CPU budget (`budget`, ms), a runaway; `stalled`, the busiest of the processes it counts
 * moved `moved` ms of CPU over a window of `over` ms of wall time outside its declared waits on work, a whole stall
 * window (`window`, ms), which is less than the `progress` ms that shows progress there even with the `queued` ms the
 * tree's other processes waited on a runqueue for more (queuedBetween), while no process it counts was first counted or
 * left, none of its tree started or ended (membersChanged), and none wrote to storage (wroteBetween), so it waited on
 * something that did not come; `waited`, the window's wall time in declared waits on work besides, which the leg counts none of.
 * `waited`, the wall time its declared waits on work held it since it began (`waited`, ms) at its bound (`bound`, ms):
 * waits answered one after another, a window never whole between them. A schema, since a case lost with a worker its
 * pool ended carries the leg that fired in its result (runner/protocol.ts LostBy).
 */
export const Overrun = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("spent"), spent: Schema.Finite, budget: Schema.Finite }),
	Schema.Struct({
		kind: Schema.Literal("waited"),
		waited: Schema.Finite,
		bound: Schema.Finite,
		on: Schema.Array(Schema.String)
	}),
	Schema.Struct({
		kind: Schema.Literal("stalled"),
		moved: Schema.Finite,
		queued: Schema.Finite,
		over: Schema.Finite,
		waited: Schema.Finite,
		progress: Schema.Finite,
		window: Schema.Finite
	})
]).pipe(Schema.brand("Overrun"))

/**
 * A judge's verdict on a piece of work, branded: minted here alone, by the judge's reading (standingOf), and decoded
 * where a worker's crosses to its pool (runner/protocol.ts LostBy), so every hang and every loss a bound brought about
 * (a case's, a worker's, a starting worker's, a need's open) carries what a judge of the work measured, and a race
 * against the live clock, which measures the machine, cannot spell one (explore.ts's case guard did, QP-GATE,
 * 2026-11-25). The testing library's oxlint configuration holds the brand to this module (brands-sole-mint).
 */
export type Overrun = typeof Overrun.Type

/** An Overrun of what a judge measured: the brand's one mint. */
const judged = (measured: typeof Overrun.Encoded): Overrun => Overrun.make(measured)

/** Milliseconds as seconds to the tenth, as a report states them. */
const seconds = (millis: number): string => `${(millis / millisPerSecond).toFixed(1)} s`

/** An Overrun as a report states it: the leg that fired, what it measured, and the bound it measured against. */
export const overrunText = (overrun: Overrun): string => {
	switch (overrun.kind) {
		case "spent":
			return `its process tree spent ${seconds(overrun.spent)} of CPU, its budget ${seconds(overrun.budget)}`
		case "waited":
			return `its declared waits on work held it ${seconds(overrun.waited)} of wall time in all, its bound ${seconds(overrun.bound)}, each wait answered and the next begun${Arr.match(overrun.on, { onEmpty: () => "", onNonEmpty: (on) => `, waiting on ${Arr.join(on, "; ")}` })}`
		case "stalled":
			return `the busiest process of its tree moved ${overrun.moved.toFixed(0)} ms of CPU over ${seconds(overrun.over)} it could have run (its wall time outside declared waits on work, ${seconds(overrun.waited)} in them besides, less ${overrun.queued.toFixed(1)} ms its processes waited to run), under the ${overrun.progress.toFixed(0)} ms that shows progress over its stall window of ${seconds(overrun.window)}, no process of its tree started or ended, and none wrote to storage`
	}
}

/**
 * How much one process's CPU must move over a window of `window` wall milliseconds to be progress: stalledShareOfCpu of
 * one CPU over it, and never less than one clock tick, the smallest change Linux states of a child's CPU (and more than
 * a timer's wake-up and a reading cost a process that waits).
 */
export const progressOver = (window: number): number =>
	Math.max(window * stalledShareOfCpu, TICK_MILLIS)

/**
 * How long a work's processes waited on a runqueue between two readings, in milliseconds: time they were runnable and
 * the machine gave them no CPU, which is time the work could not run, so standingOf takes it out of the window's wall
 * time and never counts it as progress. A tree the machine starves for a whole window has no time it could have run,
 * however long the window, and is never stalled; a thread that only waits wakes now and then and waits a little to run
 * each time (a timer, a heartbeat, a wait of a second at a time in Atomics.wait), so nearly all its window is time it
 * could have run, and it spends none of it. Counted as progress, as it was, those little waits added up under load:
 * the watchdog's planted thread that waits a second at a time in Atomics.wait read as working at every answer under
 * trunk@toolchain's load and was never ended (blocking.test.ts#watchdog, floor case 2 of seed 0xa5b59f36, its worker
 * lost to the pool's stall window at e7f90259 and 86060d1d, 2026-11-22; 192 such runs 48 at a time on cassowary ended
 * after one to four extra watchdog cycles, ~/.cache/metis/SLOP-FIXER-2-scratch/watchdog/probe3.log).
 */
const queuedBetween = (before: Reading, after: Reading): number =>
	after.stir.queued - before.stir.queued

/**
 * Whether a work's processes wrote to storage between two readings, by any amount: a process that writes spends next to
 * no CPU for it, its bytes its only sign of work, and none of the idle trees measured moved them (an idle nested pool's
 * worker, whose bytes stood still over 133 s under load 150 to 250, TOOLCHAIN6, 2026-11-21). Reading from storage and
 * faulting pages in are no sign: a process blocked for good does both on each idle wake-up under swap (car 7's judged
 * process, 72 major faults and 0.9 MB read in a minute), and one that reads for its work spends its CPU on it.
 */
const wroteBetween = (before: Reading, after: Reading): boolean =>
	after.stir.written > before.stir.written

/**
 * The CPU (ms) the busiest of a work's counted processes moved between two readings (Effort moving): each its own, the
 * judged process's less its runtime's own threads (runtimeOf), a process first counted since counting all it was
 * counted. One process decides, never their sum: forty idle event loops, each waking now and then, moved their sum past
 * progress in every window, so a tree of them blocked for good, as metis's deadlocked next build with its 34 workers
 * (~/.cache/metis/CONTENT-CLI/gate-stack-a389ef1b.log.run2), was never judged.
 */
const busiestBetween = (before: Reading, after: Reading): number =>
	Arr.reduce(Arr.fromIterable(after.moving), 0, (busiest, [key, cpu]) =>
		Math.max(busiest, movedOf(before, after, key, cpu))
	)

/** What one counted process moved between two readings (busiestBetween). */
const movedOf = (before: Reading, after: Reading, key: string, cpu: number): number =>
	cpu - (before.moving.get(key) ?? 0) - (key === JUDGED ? after.runtime - before.runtime : 0)

/**
 * Whether a process a work counts was first counted or left between two readings (Effort members): a start or an end
 * of its tree's is the tree's work, whatever CPU it took, a child that ran a moment and was reaped among them; and any
 * process counted after the window began, or no longer counted at its end, a backend of its tree, a carrier of their
 * waits or a helper, did work over the window that no reading read, before it was first counted or after it was last
 * (keptServed), so its CPU is no measure of the window.
 */
const membersChanged = (before: Reading, after: Reading): boolean =>
	Arr.some(Arr.fromIterable(after.members), (key) => !before.members.has(key)) ||
	Arr.some(Arr.fromIterable(before.members), (key) => !after.members.has(key))

/**
 * A piece of work's standing at `now`, having begun at `began`, its current window begun at `window`, under `bound`: its
 * CPU budget and its stall window. Its budget counts its tree's work (cpu.ts Cpu: what it ran in user mode, never
 * what the kernel ran for it, which load moves: a need's open of 31 s spent its 220 s of CPU at load ~600), its stall
 * leg all each process ran (Effort moving); both read it less its judged process's runtime's own threads (runtimeOf: all
 * they ran, whose kernel share the budget never counted, so it only loosens the budget by that), one reading of its work
 * for both: a runaway spends its budget on its own threads (an allocator's
 * allocations among them, the main thread's), and the runtime's compiles of the runner's own cold code, which spent half
 * of a cold worker's 150 ms budget for a case that only waits (explore.test.ts searchDeadlockIsHung, 65 to 83 ms of
 * it, lane TEARDOWN, 2026-11-30), are no case's. A window is whole once a stall window of time the work could have run lies in it:
 * its wall time outside declared waits on work, less the time its processes waited on a runqueue (queuedBetween), so a
 * tree the machine starves is never whole. Its work moves by one process's CPU, at least progressOver, the busiest of
 * those it counts deciding (busiestBetween), by a process it counts first counted or leaving, a start or an end of its
 * tree's among them, whose work over the window before or after nothing read (membersChanged), or by any write to
 * storage of its processes (wroteBetween); a tree that only wakes now and then, however many its processes, or a held
 * thread that waits by its own choice, does not.
 * Work whose declared waits have held it its bound's `waited` in all is over it, whatever its windows. Working work is
 * read again when its window could next be whole, or sooner when its remaining CPU, spent at one CPU, or its remaining
 * waits, held without a break, would reach their bounds first.
 */
export const standingOf = (
	input: Readonly<{ began: Reading; window: Reading; now: Reading; bound: Bound }>
): Standing => {
	const { began, window, now, bound } = input
	const spent = now.cpu - now.runtime - (began.cpu - began.runtime)
	if (spent >= bound.cpu) {
		return judged({ kind: "spent", spent, budget: bound.cpu })
	}
	const waitedAll = now.waited - began.waited
	if (waitedAll >= bound.waited) {
		return judged({ kind: "waited", waited: waitedAll, bound: bound.waited, on: now.holding })
	}
	const waited = now.waited - window.waited
	const queued = queuedBetween(window, now)
	const over = now.wall - window.wall - waited - queued
	const progress = progressOver(bound.stall)
	const moved = busiestBetween(window, now)
	const whole = over >= bound.stall
	const sign = membersChanged(window, now) || wroteBetween(window, now)
	if (whole && moved < progress && !sign) {
		return judged({ kind: "stalled", moved, queued, over, waited, progress, window: bound.stall })
	}
	return {
		kind: "working",
		window: whole ? now : window,
		readAgainAt:
			now.wall +
			Math.min(
				whole ? bound.stall : bound.stall - over,
				bound.cpu - spent,
				bound.waited - waitedAll
			)
	}
}
