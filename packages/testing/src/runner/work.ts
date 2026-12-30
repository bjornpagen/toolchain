import {
	Array as Arr,
	Effect,
	Number as Num,
	Option,
	Order,
	Result,
	Schema,
	String as Str
} from "effect"
import {
	type Cpu,
	cpuMinus,
	cpuOf,
	cpuPlus,
	type Ledger,
	noCpu,
	observedRead,
	observingCpu,
	threadUsageNow
} from "#cpu.ts"
import {
	backendsOf,
	carriersOf,
	clientOfNone,
	guardReadCounted,
	observerPids,
	refreshBackends
} from "#runner/backends.ts"
import { isCallable } from "#runner/intercept.ts"
import { stalledShareOfCpu, waitedWindows } from "#runner/limits.ts"
import { guardThreads, unwatched } from "#runner/observe.ts"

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
 * @formatConstant Linux's /proc/<pid>/stat and a thread's /proc/<pid>/task/<tid>/stat (proc(5)): its fields after the
 * command's closing parenthesis, from the third (the state); the process's user time the 14th (the thread's, in a
 * thread's stat), the user and system time of the children it has waited for the 16th and 17th, and the moment it
 * started the 22nd, since the machine booted; every time in clock ticks of USER_HZ, which Linux fixes at 100 a second
 * for every program whatever the kernel's own tick. /proc/<pid>/task/<tid>/children lists the children each thread
 * started.
 */
const PROC = {
	firstField: 3,
	user: 14,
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
const { readFileSync, readdirSync, openSync, readSync } = unwatched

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

/** The number a line's fields hold at `at`, none where it holds no field there or the field is no finite number. */
const numberAt = (fields: ReadonlyArray<string>, at: number): Option.Option<number> =>
	Arr.get(fields, at).pipe(Option.map(Number), Option.filter(Number.isFinite))

/** Clock ticks of USER_HZ (PROC) in milliseconds. */
const ticksMillis = (ticks: number): number => (ticks * millisPerSecond) / PROC.ticksPerSecond

/**
 * A moment on the boot clock, in milliseconds since the machine booted: the clock /proc states a process's start in
 * (its stat's 22nd field, PROC), and the one a work's beginning is placed on to be compared with it (bootMillisAgo), so
 * no start is a count of clock ticks or a moment on the live clock: a start read in ticks beside one read in
 * milliseconds keyed one process twice, and a start of 0 for a process gone named a gone helper as live for good
 * (tc-runner1.1, 2026-12-08). Minted off /proc alone (statAt, bootMillisAgo) and as the boot itself (BOOT); a schema,
 * since a helper crosses from a runner to its workers (runner/protocol.ts ToWorker `runs`).
 */
export const BootMillis = Schema.Finite.pipe(Schema.brand("BootMillis"))

/** A moment on the boot clock (BootMillis). */
export type BootMillis = typeof BootMillis.Type

/** The machine's boot, before every process's start: a walk of descendants from it counts each, whenever it started. */
const BOOT = BootMillis.make(0)

/**
 * A process's stat (/proc/<pid>/stat), or one thread's (/proc/<pid>/task/<tid>/stat), parsed once, in milliseconds
 * (PROC): its user time (`user`), the user and system time of the children it has waited for (`childrenUser`,
 * `childrenSystem`), and its start (`started`, BootMillis).
 */
type ProcStat = Readonly<{
	user: number
	childrenUser: number
	childrenSystem: number
	started: BootMillis
}>

/** The stat at `path` (ProcStat); none for a process gone, a system without /proc, or a stat missing a field. */
const statAt = (path: string): Option.Option<ProcStat> =>
	Option.flatMap(textOf(path), (text) =>
		Option.flatMap(Str.lastIndexOf(")")(text), (closing) => {
			const fields = Str.split(" ")(Str.trim(Str.slice(closing + 1)(text)))
			const millisAt = (field: number): Option.Option<number> =>
				Option.map(numberAt(fields, field - PROC.firstField), ticksMillis)
			return Option.all({
				user: millisAt(PROC.user),
				childrenUser: millisAt(PROC.childrenUser),
				childrenSystem: millisAt(PROC.childrenSystem),
				started: Option.map(millisAt(PROC.started), (started) => BootMillis.make(started))
			})
		})
	)

/**
 * A live process as one read of its stat found it: its pid and its stat (ProcStat), read once for every count a guard
 * makes of it, where a reading read each process's stat three and four times over, apart.
 */
type Proc = Readonly<{ pid: string; stat: ProcStat }>

/** The process `pid` (Proc); none for a process gone or a system without /proc. */
const procOf = (pid: string): Option.Option<Proc> =>
	Option.map(statAt(`/proc/${pid}/stat`), (stat) => ({ pid, stat }))

/** The pids of `procs`. */
const pidsOf = (procs: ReadonlyArray<Proc>): ReadonlyArray<string> =>
	Arr.map(procs, (proc) => proc.pid)

/** A process's work and its waited-for children's (their user time, cpu.ts Cpu), in milliseconds. */
const workOf = (stat: ProcStat): number => stat.user + stat.childrenUser

/** The CPU (ms) of the children a process has waited for, all they ran (cpu.ts Cpu `ran`). */
const reapedOf = (stat: ProcStat): number => stat.childrenUser + stat.childrenSystem

/** The CPU (ms) of the children a process has waited for, both ways (cpu.ts Cpu). */
const reapedUsageOf = (stat: ProcStat): Cpu => ({
	work: stat.childrenUser,
	ran: reapedOf(stat)
})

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
 * What one process a work counts has done as a guard reads it apart (Effort moving), only growing over its life: `ran`,
 * the CPU (ms) it ran, its threads' to the nanosecond off their schedstats and its waited-for children's. A process
 * blocked on something that does not come (a lock, a pipe, a stop) moves it by its wake-ups' little runs alone.
 */
export type Moving = Readonly<{ ran: number }>

/**
 * A thread as a reading reads it for the time the machine held it (Held threads): all it ran and all it waited on a
 * runqueue (ms, schedAt), whether it was runnable as read (running or waiting to run), and the times it has slept (its
 * voluntary switches, STATUS), each count only growing.
 */
export type ThreadSign = Readonly<{ ran: number; queued: number; runnable: boolean; slept: number }>

/**
 * The signs a work reads of the time the machine held it from running (Effort held): `threads`, every thread of each
 * process it counts (ThreadSign), keyed by the process's key and the thread's id (schedOf), so a main thread blocked on a
 * sibling the machine starves (a collector's helper, the trace reader, a worker thread it waits on in Atomics.wait) is
 * held by its sibling's wait, where one read of the first thread alone read none of it; and `stalls`, its judged
 * process's cgroup's stalls on memory and on IO (ms, pressureOf), keyed by the file and the cgroup, which no runqueue
 * states: a task reclaiming pages under its
 * cgroup's memory.high, or waiting on a device behind other work, is not runnable, and its wait to run reads nothing. A
 * hang verdict at 1 in ~975,000 cases of metis's mastery-qti under load 290 to 1,060 read "0.0 ms it waited to run" of a
 * synchronous in-memory case whose first thread was not runnable, its slice over memory.high 1.48 million times (lane
 * HANG-JUDGE, 2026-12-11).
 */
type Held = Readonly<{
	threads: ReadonlyMap<string, ThreadSign>
	stalls: ReadonlyMap<string, number>
}>

/** No signs read. */
const noHeld: Held = { threads: new Map(), stalls: new Map() }

/** The signs of works whose sources are their own, each read by one of them, as one (Held). */
const heldOf = (works: ReadonlyArray<Held>): Held => ({
	threads: new Map(Arr.flatMap(works, (held) => Arr.fromIterable(held.threads))),
	stalls: new Map(Arr.flatMap(works, (held) => Arr.fromIterable(held.stalls)))
})

/**
 * A task's schedstat at `path` (SCHEDSTAT), in milliseconds, to the nanosecond, where its stat states whole clock ticks,
 * each rounded down: a thread that ran a moment read a tick, or none, by where the tick fell: all it ran, and all it
 * waited on a runqueue while runnable. None for a task gone or a system without /proc.
 */
const schedAt = (path: string): Option.Option<Readonly<{ ran: number; queued: number }>> =>
	Option.flatMap(textOf(path), (text) => {
		const fields = Str.split(" ")(Str.trim(text))
		const millisAt = (field: number): Option.Option<number> =>
			Option.map(numberAt(fields, field), (nanos) => nanos / SCHEDSTAT.nanosPerMilli)
		return Option.all({ ran: millisAt(SCHEDSTAT.ran), queued: millisAt(SCHEDSTAT.waited) })
	})

/**
 * @formatConstant Linux's /proc/<pid>/task/<tid>/status (proc(5)): `name:\tvalue` lines, `State` its state's letter
 * first (R running or runnable) and `voluntary_ctxt_switches` the times it gave up its CPU to wait, which a thread does
 * whenever it stops being runnable (kernel/sched/core.c __schedule counts a blocking switch in nvcsw), so a thread
 * runnable at two readings whose count stands was runnable all the time between.
 */
const STATUS = { state: "State:", runnable: "R", slept: "voluntary_ctxt_switches:" } as const

/** The value of the `name:` line of a status text (STATUS), trimmed; none where it has none. */
const statusField = (text: string, name: string): Option.Option<string> =>
	Arr.findFirst(Str.split("\n")(text), Str.startsWith(name)).pipe(
		Option.map((line) => Str.trim(Str.slice(name.length)(line)))
	)

/** A thread's sign (ThreadSign), off its schedstat and its status; none for a thread gone or a system without /proc. */
const threadSignAt = (task: string): Option.Option<ThreadSign> =>
	Option.flatMap(schedAt(`${task}/schedstat`), (sched) =>
		Option.flatMap(textOf(`${task}/status`), (status) =>
			Option.all({
				state: statusField(status, STATUS.state),
				slept: statusField(status, STATUS.slept).pipe(
					Option.map(Number),
					Option.filter(Number.isFinite)
				)
			}).pipe(
				Option.map(({ state, slept }) => ({
					ran: sched.ran,
					queued: sched.queued,
					runnable: Str.startsWith(STATUS.runnable)(state),
					slept
				}))
			)
		)
	)

/** All a process's threads ran (ms) and each one's sign (Held threads), as one pass over them reads them. */
type Sched = Readonly<{ ran: number; threads: ReadonlyArray<readonly [string, ThreadSign]> }>

/** The sign of each thread of process `pid` (threadSignAt), keyed under `key` and the thread's id, and all they ran. */
const threadsSchedOf = (pid: string, key: string): Sched => {
	const threads = Arr.getSomes(
		Arr.map(entriesOf(`/proc/${pid}/task`), (thread) =>
			Option.map(threadSignAt(`/proc/${pid}/task/${thread}`), (sign) => ({ thread, sign }))
		)
	)
	return {
		ran: Arr.reduce(threads, 0, (total, { sign }) => total + sign.ran),
		threads: Arr.map(threads, ({ thread, sign }) => [`${key}/${thread}`, sign] as const)
	}
}

/**
 * What a process has done as a guard reads it (Moving), in one pass over its threads: all its threads ran, to the
 * nanosecond (schedAt), and its waited-for children's (its stat's, in ticks), where a tick a process's stat crossed by a
 * moment's work read as one: of forty idle event loops, three moved a tick between two readings eight seconds apart,
 * past the progress of a two-second window, each having run a fraction of a millisecond (lane TEARDOWN, 2026-11-29);
 * and the waits to run of every thread of it (Held), keyed under `key`. A thread gone runs nothing.
 */
const schedOf = (proc: Proc, key: string): Sched => {
	const threads = threadsSchedOf(proc.pid, key)
	return { ran: reapedOf(proc.stat) + threads.ran, threads: threads.threads }
}

/**
 * @formatConstant cgroup v2's /proc/<pid>/cgroup (cgroups(7): one line `0::<path>`, the path under /sys/fs/cgroup) and
 * its pressure stall files (Documentation/accounting/psi.rst): `some avg10=… avg60=… avg300=… total=<µs>`, the time at
 * least one task of the cgroup stalled on the resource, in microseconds, only growing. Unprivileged to read, where the
 * delay accounting of a single task's memory and IO stalls is off on this machine's kernel (kernel.task_delayacct 0)
 * and only root may turn it on.
 */
const PRESSURE = {
	membership: "0::",
	root: "/sys/fs/cgroup",
	files: ["memory.pressure", "io.pressure"],
	some: "some ",
	total: "total=",
	microsPerMilli: 1000,
	bufferBytes: 4096
} as const

/** The cgroup directory process `pid` is in (PRESSURE), none without cgroup v2 or /proc. */
export const cgroupOf = (pid: string): Option.Option<string> =>
	Option.flatMap(textOf(`/proc/${pid}/cgroup`), (text) =>
		Arr.findFirst(Str.split("\n")(text), Str.startsWith(PRESSURE.membership)).pipe(
			Option.map((line) => `${PRESSURE.root}${Str.slice(PRESSURE.membership.length)(line)}`)
		)
	)

/**
 * A cgroup's pressure files (PRESSURE), opened: each one's key (the file and the cgroup, Held) and its descriptor, kept
 * for the life of this process. A reading reads them again in place (pressureOf), and takes only files opened, so no
 * reading opens one: opening a file of the cgroup filesystem looks its path up under that filesystem's one lock
 * (kernfs_dop_revalidate), which every cgroup the machine makes or removes takes for writing, so an open waits on the
 * whole machine's churn in uninterruptible sleep, neither running nor waiting to run, which no sign of Held reads.
 * Opened at every reading, on the main thread of the work it judges, the two files held a worker's main thread up to
 * 0.23 s each under load 215 to 290, so a stall window of 0.4 s counted the guard's own reading as its case's stall:
 * mastery-qti's bundle-folder.test.ts#aRunsFolderIsBundledWholeOrNotAtAll, whose cases run in memory, was judged hung
 * in 4 of 5 runs under a probe of its workers' main threads, each caught in D state opening memory.pressure or
 * io.pressure (an open and a read: p99 89 ms, at most 350 ms; a read of a kept descriptor: at most 0.1 ms; lane
 * BUGFIX-BUNDLE-FOLDER-1214, 2026-12-13).
 */
type Pressure = ReadonlyArray<readonly [string, number]>

/**
 * The pressure files of cgroup `cgroup` (Pressure), each opened the first time this process asks for the cgroup's and
 * kept; none for a file that cannot be opened.
 */
export const pressureFilesOf: (cgroup: string) => Pressure = (() => {
	const opened = new Map<string, Pressure>()
	return (cgroup) => {
		const known = opened.get(cgroup)
		if (known !== undefined) {
			return known
		}
		const files = Arr.getSomes(
			Arr.map(PRESSURE.files, (file) =>
				Result.try(() => openSync(`${cgroup}/${file}`, "r")).pipe(
					Result.getSuccess,
					Option.map((descriptor) => [`${file} ${cgroup}`, descriptor] as const)
				)
			)
		)
		opened.set(cgroup, files)
		return files
	}
})()

/** The one buffer a pressure file is read into (pressureTextOf): a file states two lines, far within it. */
const pressureBuffer = new Uint8Array(PRESSURE.bufferBytes)

/** The text of a kept pressure file's descriptor (Pressure), read from its start; none for a cgroup gone. */
const pressureTextOf = (descriptor: number): Option.Option<string> => {
	guardReadCounted()
	return Result.try(() => readSync(descriptor, pressureBuffer, 0, pressureBuffer.length, 0)).pipe(
		Result.getSuccess,
		Option.map((length) => new TextDecoder().decode(pressureBuffer.subarray(0, length)))
	)
}

/**
 * The stalls on memory and on IO of a cgroup so far (PRESSURE: each file's `some` total), in milliseconds, keyed by the
 * file and the cgroup (Held), read off its kept files (Pressure); none for a file unreadable.
 */
export const pressureOf = (pressure: Pressure): ReadonlyArray<readonly [string, number]> =>
	Arr.getSomes(
		Arr.map(pressure, ([key, descriptor]) =>
			Option.flatMap(pressureTextOf(descriptor), (text) =>
				Arr.findFirst(Str.split("\n")(text), Str.startsWith(PRESSURE.some)).pipe(
					Option.flatMap((line) =>
						Arr.findFirst(Str.split(" ")(line), Str.startsWith(PRESSURE.total))
					),
					Option.map((field) => Number(Str.slice(PRESSURE.total.length)(field))),
					Option.filter(Number.isFinite),
					Option.map((micros) => [key, micros / PRESSURE.microsPerMilli] as const)
				)
			)
		)
	)

/**
 * This process's cgroup's pressure files (Pressure), opened as this module loads: a worker is started in its run's
 * cgroup and stays there, so the cgroup named then (cgroupOf) holds for good, and no work's reading opens them.
 */
const ownPressure: Option.Option<Pressure> = Option.map(cgroupOf("self"), pressureFilesOf)

/**
 * The signs this process reads of the time the machine held it from running (Held), now: every thread's waits to run,
 * under JUDGED, and its cgroup's stalls on memory and IO. Its observers' threads among them, which wait to run as any
 * thread does and spend nothing a case is judged by.
 */
const ownHeld = (): Held => ({
	threads: new Map(threadsSchedOf("self", JUDGED).threads),
	stalls: new Map(Option.match(ownPressure, { onNone: () => [], onSome: pressureOf }))
})

/** The bytes process `pid` caused to be written to storage (SCHEDSTAT `written`); none for a process gone or without /proc. */
const writtenOf = (pid: string): number =>
	Option.match(textOf(`/proc/${pid}/io`), {
		onNone: () => 0,
		onSome: (text) =>
			Arr.reduce(Str.split("\n")(text), 0, (total, line) => {
				const [name, value] = Str.split(":")(line)
				return name === SCHEDSTAT.written ? total + Number(value) : total
			})
	})

/**
 * The CPU (ms, both ways: cpu.ts Cpu) the threads `threads` of process `pid` spent: their work off each one's stat (its
 * user time, the unit a budget counts) and all they ran off each one's schedstat (schedAt, the unit a stall leg
 * counts); none for a thread gone.
 */
const usageOfThreads = (pid: string, threads: ReadonlyArray<string>): Cpu =>
	Arr.reduce(threads, noCpu, (total, thread) =>
		cpuPlus(total, {
			work: Option.match(statAt(`/proc/${pid}/task/${thread}/stat`), {
				onNone: () => 0,
				onSome: (stat) => stat.user
			}),
			ran: Option.match(schedAt(`/proc/${pid}/task/${thread}/schedstat`), {
				onNone: () => 0,
				onSome: (sched) => sched.ran
			})
		})
	)

/**
 * The CPU (ms, both ways: usageOfThreads) a process's runtime spent on its own helper threads (V8's platform workers,
 * named `node-V8Worker`: its garbage collector's and its compiler's), which follow the work of the process's own
 * threads and are none of a case's, on either leg of a guard (effortOf): an idle worker's ran 1.3 ms a second under
 * load (a kill trial of pool.test.ts#workersLeaveNoChild on toolchain 182542c0, 2026-11-28, 40 ms over 30 s), past the
 * 1 ms a second that shows a case's progress (runner/limits.ts stalledShareOfCpu), so a case blocked for good read as
 * working. Each leg leaves out its own unit of it: the budget their work, the stall leg all they ran, where a budget of
 * user time less all they ran took their kernel's work, which it never counted, out of it too (tc-runner1.2, 2026-12-08).
 * None for a process gone or a system without /proc.
 */
const runtimeOf = (pid: string): Cpu => usageOfThreads(pid, runtimeThreadsOf(pid))

/** The threads of process `pid` that are its runtime's own (RUNTIME_THREAD), by their names. */
const runtimeThreadsOf = (pid: string): ReadonlyArray<string> =>
	Arr.filter(entriesOf(`/proc/${pid}/task`), (thread) =>
		Option.exists(textOf(`/proc/${pid}/task/${thread}/comm`), Str.startsWith(RUNTIME_THREAD))
	)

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

/** The CPU (ms, both ways) this process's runtime spent on its own threads (runtimeOf, by its threads named once). */
const ownRuntime = (): Cpu => usageOfThreads("self", ownRuntimeThreads())

/**
 * Whether a process that started at `started` started at or after `since` on the boot clock, to the grain of a start
 * (TICK_MILLIS): /proc states a start in whole ticks, rounded down, so one a tick before `since` may be after it.
 */
const startedSince = (started: BootMillis, since: BootMillis): boolean =>
	started + TICK_MILLIS >= since

/** A child as this process starts it (ChildProcess). */
type Started = ReturnType<typeof unwatched.spawn>

declare global {
	var bjornpagenTestingServants: Set<string> | undefined
}

/** The live children this process keeps for the cases of other processes (servantStarted), by pid. */
const servantsOf = (): Set<string> => {
	globalThis.bjornpagenTestingServants ??= new Set()
	return globalThis.bjornpagenTestingServants
}

/**
 * `child`, just started here for another process's cases (a worker's Chrome, browser/chrome.ts), is no work of this
 * process's: neither it nor what descends from it counts in any reading of a work here, while it lives or once it is
 * waited for. A runner that opened one property's run needs while another's workers asked it for their Chromes counted
 * the Chromes' starts as the opens', 2.9 s of CPU against a budget of 2.0 s for a certificate and a socket, and failed
 * them (the browser layer's kills on 8 workers, 2026-12-30).
 */
export const servantStarted = (child: Started): void => {
	Option.map(Option.fromUndefinedOr(child.pid), (pid) => servantsOf().add(String(pid)))
}

/** A process's live children (Proc), every thread's, the observers and servants left out: a stage's server, its browser, a fake's process. */
const childProcsOf = (pid: string): ReadonlyArray<Proc> => {
	const observers = observerPids()
	const servants = servantsOf()
	return Arr.getSomes(
		Arr.map(
			Arr.filter(childrenOf(pid), (child) => !(observers.has(child) || servants.has(child))),
			procOf
		)
	)
}

/**
 * A process's live descendants started at or after `since` (startedSince), each read once (Proc): a descendant started
 * earlier (a helper a need left running) is another case's, or no case's, and none of its own descendants is either. A
 * descendant reaped between two reads is counted in its reaper's waited-for children from then on.
 */
const descendantsOf = (pid: string, since: BootMillis): ReadonlyArray<Proc> =>
	Arr.flatMap(childProcsOf(pid), (child): ReadonlyArray<Proc> =>
		startedSince(child.stat.started, since) ? [child, ...descendantsOf(child.pid, since)] : []
	)

/** A process's tree read at once (lineageOf): its live descendants started since a work began, and its helpers. */
type Lineage = Readonly<{ descendants: ReadonlyArray<Proc>; helpers: ReadonlyArray<Proc> }>

/**
 * A process's live descendants started at or after `since` (descendantsOf), and the helpers its needs left running as
 * a work of it began (the pool's watch of a worker, processWork): its live children started before `since`, each with
 * every live descendant of its own whenever it started. A worker runs one unit at a time (runner/worker.ts), so a
 * helper its needs left running serves no other case, and a case waiting on it waits on its work. Both from one read of
 * its children and of each child's stat, where a reading of the pool's read them apart, twice (lane T-PARENT,
 * 2026-12-01).
 */
const lineageOf = (pid: string, since: BootMillis): Lineage => {
	const [descendants, helpers] = Arr.partition(childProcsOf(pid), (child) =>
		startedSince(child.stat.started, since)
			? Result.succeed([child, ...descendantsOf(child.pid, since)])
			: Result.fail([child, ...descendantsOf(child.pid, BOOT)])
	)
	return { descendants: Arr.flatten(descendants), helpers: Arr.flatten(helpers) }
}

/**
 * What each thread of a process, and each process descending from it whenever it started, had spent at a reading
 * (spentByNow): its user time, in milliseconds, what a budget counts (cpu.ts Cpu `work`; a process's with its
 * waited-for children's, workOf), by a key naming it and its name (its comm): `thread <tid> <comm>` or
 * `process <pid> <comm>`.
 */
export type SpentBy = ReadonlyMap<string, number>

/** The name a process or a thread gave itself (its comm at `path`), `?` where it is gone. */
const commOf = (path: string): string =>
	Option.match(textOf(path), { onNone: () => "?", onSome: Str.trim })

/**
 * Process `pid`'s SpentBy now: every thread of it and every live process descending from it, observed. What a pool
 * reads of a worker as its watch begins and again as the watch ends it past its CPU bound (runner/pool.ts), so the
 * report names which thread or process spent the bound (spentByText): a worker ended at 16.0 s of CPU against its
 * readying budget of 16.0 s, readying alone 0.1 to 0.5 s, its report naming nothing of it (pool.test.ts
 * workersTakeTheirPlaces on N-PIPE's tc-check5, 2026-12-14).
 */
export const spentByNow = (pid: number): SpentBy =>
	observedRead(() => {
		const id = String(pid)
		const threads = Arr.getSomes(
			Arr.map(entriesOf(`/proc/${id}/task`), (tid) =>
				Option.map(
					statAt(`/proc/${id}/task/${tid}/stat`),
					(stat) => [`thread ${tid} ${commOf(`/proc/${id}/task/${tid}/comm`)}`, stat.user] as const
				)
			)
		)
		const processes = Arr.map(
			descendantsOf(id, BOOT),
			(proc) =>
				[`process ${proc.pid} ${commOf(`/proc/${proc.pid}/comm`)}`, workOf(proc.stat)] as const
		)
		return new Map([...threads, ...processes])
	})

/**
 * What each thread and process of `after` spent since `before` (SpentBy, a thread or process new since counting all
 * it spent), those that spent any, the most first, for a report; or that none of those still there spent any, so what
 * was spent was spent by threads or processes gone since.
 */
export const spentByText = (before: SpentBy, after: SpentBy): string => {
	const spent = Arr.sort(
		Arr.filter(
			Arr.map(
				Arr.fromIterable(after),
				([key, now]) => [key, now - (before.get(key) ?? 0)] as const
			),
			([, moved]) => moved > 0
		),
		Order.mapInput(Order.flip(Num.Order), ([, moved]: readonly [string, number]) => moved)
	)
	return Arr.isReadonlyArrayNonEmpty(spent)
		? `what each thread and process of its tree spent since its watch began, the most first: ${Arr.join(
				Arr.map(spent, ([key, moved]) => `${key} ${(moved / millisPerSecond).toFixed(2)} s`),
				", "
			)}`
		: "no thread or process of its tree still there spent any CPU since its watch began"
}

/**
 * A helper a need's open left running: its pid and its start (BootMillis), so a pid reused is not it. A schema, since
 * the run needs' helpers cross from a runner to the workers it forks (runner/protocol.ts ToWorker `runs`).
 */
export const Helper = Schema.Struct({ pid: Schema.String, started: BootMillis })

/** A helper a need's open left running (Helper). */
export type Helper = typeof Helper.Type

declare global {
	var bjornpagenTestingHelpers: ReadonlyArray<Helper> | undefined
}

/**
 * Where an open begins, to name what it leaves running (helpersSince): the boot clock now (bootMillisAgo), none without
 * /proc.
 */
export const helpersMark = (): Option.Option<BootMillis> => bootMillisAgo(0)

/**
 * The live descendants of this process started since `mark` (helpersMark), the observers left out: what an open begun
 * there left running once it opened, every open's of a group begun at once among them, each a need's helper, with the
 * start its stat states.
 */
export const helpersSince = (mark: Option.Option<BootMillis>): ReadonlyArray<Helper> =>
	Option.match(mark, {
		onNone: () => [],
		onSome: (at) =>
			Arr.map(descendantsOf("self", at), (proc) => ({ pid: proc.pid, started: proc.stat.started }))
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
 * This process's needs' helpers that live (helpersKnown: a pid whose stat states the start stated), each with every
 * live descendant of its own whenever it started. A helper gone reads no stat, so it is none, where a start read as 0
 * for a process gone matched a helper stated with that start and read it as live for good.
 */
const helpersLive = (): ReadonlyArray<Proc> =>
	Arr.flatMap(helpersKnown(), (helper): ReadonlyArray<Proc> =>
		procOf(helper.pid).pipe(
			Option.filter((proc) => proc.stat.started === helper.started),
			Option.match({ onNone: () => [], onSome: (proc) => [proc, ...descendantsOf(proc.pid, BOOT)] })
		)
	)

/**
 * A process tree's work as a guard reads it at once: the work (ms, cpu.ts Cpu: their user time) its processes spent,
 * each one's own and its waited-for children's, what its budget counts; `written`, the bytes its processes but its
 * judged one caused to be written to storage, work a process does with next to no CPU (wroteBetween); `carried`, the
 * CPU of the processes carrying its backends' waits and of its needs' helpers, which spends none of its budget;
 * `moving`, what each process it counts has done as counted (Moving: all it ran), its judged process under JUDGED,
 * every other by its pid and its start, so a guard reads which one moved, never only their sum; `held`, the signs of
 * the time the machine held it from running (Held), each source apart, so a guard reads the longest of them; and `members`, the processes it counts at this reading by the same
 * keys, its tree's, its backends', the carriers of their waits and its helpers', so a guard sees one first counted or no
 * longer counted: a start or an end of its tree's, and for any process it counts, work over the window that no reading
 * read, before its first count or after its last. All read in one walk of the tree, each process's stat once (Proc), so
 * a reading costs its process no more than its CPU's reading did.
 */
export type Effort = Readonly<{
	cpu: number
	written: number
	carried: number
	moving: ReadonlyMap<string, Moving>
	held: Held
	members: ReadonlySet<string>
}>

/** The key a work's judged process is counted under (Effort moving and members): one process for its life. */
export const JUDGED = "judged"

/** A process's key in a work's counts (Effort moving and members): its pid and its start, so a pid reused is another. */
const keyOf = (pid: string, started: BootMillis): string => `${pid}@${String(started)}`

/** Two processes' counts as one: every key of either, a key counted twice taking each of its larger counts. */
const movingPlus = (
	one: ReadonlyMap<string, Moving>,
	other: ReadonlyMap<string, Moving>
): ReadonlyMap<string, Moving> => {
	const both = new Map(one)
	for (const [key, moving] of other) {
		const seen = both.get(key) ?? moving
		both.set(key, { ran: Math.max(seen.ran, moving.ran) })
	}
	return both
}

/**
 * The effort of a work's live descendants (ownWork, processWork, mainThreadWork) at a reading, each one's whole: their
 * work summed (workOf), their writes summed (writtenOf), each one's run apart, its threads' waits to run (schedOf) and which they are
 * (members), all keyed by one read of each one's stat. A descendant that ended leaves all of it with it, and no count
 * of a window that spans its end is read, its end a change of members (membersChanged): so a window in which a busy
 * child ended never reads its tree's waits to run or its writes as having run back, where a tree summed over its live
 * processes read a negative wait that cancelled its CPU (metis's level-template opens, whose `grizzle generate` and
 * `grizzle migrate` children end inside a window, judged stalled having moved 40 and 68 s of CPU in it, their other
 * processes having "waited -416238.3 ms" and "-216388.2 ms", trunk@metis at a53810cd, 2026-11-22).
 */
const effortOfTree = (procs: ReadonlyArray<Proc>): Effort => {
	const read = Arr.map(procs, (proc) => {
		const key = keyOf(proc.pid, proc.stat.started)
		return { proc, key, sched: schedOf(proc, key) }
	})
	return {
		cpu: Arr.reduce(read, 0, (total, { proc }) => total + workOf(proc.stat)),
		written: Arr.reduce(read, 0, (total, { proc }) => total + writtenOf(proc.pid)),
		carried: 0,
		moving: new Map(Arr.map(read, ({ key, sched }) => [key, { ran: sched.ran }] as const)),
		held: { threads: new Map(Arr.flatMap(read, ({ sched }) => sched.threads)), stalls: new Map() },
		members: new Set(Arr.map(read, ({ key }) => key))
	}
}

/**
 * What a guard reads of one process it counts beside its tree, at once: its work (workOf), the bytes it wrote
 * (writtenOf), and all it ran (schedOf), each only growing over its life.
 */
type Counters = Readonly<{ work: number; written: number; ran: number }>

/** No counters: a process's, counted from its start. */
const noCounters: Counters = { work: 0, written: 0, ran: 0 }

/** A process's counters now (Counters), from its threads' reading `sched` (schedOf). */
const countersOf = (proc: Proc, sched: Sched): Counters => ({
	work: workOf(proc.stat),
	written: writtenOf(proc.pid),
	ran: sched.ran
})

/** Two readings of one process's counters as one: each counter's larger, since a counter of a process never runs back. */
const countersMax = (one: Counters, other: Counters): Counters => ({
	work: Math.max(one.work, other.work),
	written: Math.max(one.written, other.written),
	ran: Math.max(one.ran, other.ran)
})

/**
 * The effort of the processes a work counts beside its tree (each a Proc, read once), as it reads them again and again:
 * each from the reading or the refresh it was first seen at, or all of its effort where it started since the work began
 * (`since`, BootMillis; none, for a set that counts each from its first sight alone), and frozen at its last reading
 * once it leaves the set, so a pooled connection's backend counts only what it did for this work, and the total only
 * grows; each one's count apart (moving), each of its threads' waits to run now (held: a wait is read between two
 * readings, so none needs a base), and the set it was handed now (members), so a process that leaves it, its
 * work since its last reading read by nothing, is seen to leave. Each counter of a process is the largest it was read at
 * (countersMax), so a process that ends between its stat's reading and its other files', which then read as nothing,
 * stays at what it last did, where it read as having run back to none and took its whole count out of the work's. A
 * process gone by its naming is no Proc, so none is counted under a start it does not have.
 */
const keptServed = (
	since: Option.Option<BootMillis>
): ((members: ReadonlyArray<Proc>) => Omit<Effort, "carried">) => {
	const counted = new Map<string, Readonly<{ base: Counters; last: Counters }>>()
	return (members) => {
		const threads: Array<readonly [string, ThreadSign]> = []
		for (const member of members) {
			const key = keyOf(member.pid, member.stat.started)
			const sched = schedOf(member, key)
			for (const entry of sched.threads) {
				threads.push(entry)
			}
			const now = countersOf(member, sched)
			const seen = counted.get(key)
			const fresh = Option.exists(since, (at) => startedSince(member.stat.started, at))
			counted.set(
				key,
				seen === undefined
					? { base: fresh ? noCounters : now, last: now }
					: { base: seen.base, last: countersMax(seen.last, now) }
			)
		}
		const kept = Arr.fromIterable(counted)
		return {
			cpu: Arr.reduce(kept, 0, (total, [, { base, last }]) => total + last.work - base.work),
			written: Arr.reduce(
				kept,
				0,
				(total, [, { base, last }]) => total + last.written - base.written
			),
			moving: new Map(
				Arr.map(kept, ([key, { base, last }]) => [key, { ran: last.ran - base.ran }] as const)
			),
			held: { threads: new Map(threads), stalls: new Map() },
			members: new Set(Arr.map(members, (member) => keyOf(member.pid, member.stat.started)))
		}
	}
}

/**
 * What a tree's backends add to its effort (runner/backends.ts): each backend's CPU and writes as the tree's own, a
 * backend started since the work began with all of its effort, and the CPU of the processes carrying a backend's wait (a
 * lock's holders that work, the checkpointer) as `carried`, which moves the work and spends none of its budget. A carrier
 * counts from the refresh or the reading that first names it, however recently it started (TreeWork refresh counts the
 * work's backends as it names their carriers, so a carrier counts from the ask that names it): what it did before it
 * carried the wait moved nothing of this work, and its count rests on no comparison of its start with the work's
 * beginning, so none turns on how near that beginning it started. So a wait is named only at a refresh, a window's end,
 * and what its carrier did over the window before is read by nothing; and a backend or a carrier that leaves the set,
 * its client's session closed or its wait over, is frozen at its last reading, so what it did since is read by nothing.
 * Each backend and each carrier named is a member, by its key, so a window in which one was first counted or left is not
 * judged on its CPU (standingOf membersChanged), as one in which a process of the tree started or ended is not: a wait
 * carried for all of a window and first named at its end read as a stall (resources.test.ts
 * cloneDropBehindAWorkingHolder's drop, behind a holder that worked all of its first window, "moved 6 ms over 1.0 s",
 * toolchain main at df6a23d1, 2026-11-30), and so did the same drop's wait out of its holder's exit once the holder's
 * backend, busy for all of the window but its last 0.1 s, had ended before the window's end ("moved 2 ms over 1.0 s",
 * toolchain main at 282685e0, 2026-12-08). A backend or a carrier gone by its reading is none.
 */
const keptBackends = (
	since: Option.Option<BootMillis>
): ((tree: ReadonlyArray<string>) => Effort) => {
	const served = keptServed(since)
	const carriers = keptServed(Option.none())
	return (tree) => {
		const backends = backendsOf(tree)
		const own = served(Arr.getSomes(Arr.map(backends, (backend) => procOf(backend.pid))))
		const mine = new Set(Arr.map(backends, (backend) => backend.pid))
		const carrying = carriers(
			Arr.getSomes(
				Arr.map(
					Arr.filter(Arr.dedupe(Arr.flatMap(backends, carriersOf)), (pid) => !mine.has(pid)),
					procOf
				)
			)
		)
		return {
			cpu: own.cpu,
			written: own.written,
			carried: carrying.cpu,
			moving: movingPlus(own.moving, carrying.moving),
			held: heldOf([own.held, carrying.held]),
			members: new Set([...own.members, ...carrying.members])
		}
	}
}

/**
 * What the helpers a work waits on add to its effort (helpersLive, lineageOf): their CPU and their backends', all of it
 * `carried`, which moves the work and spends none of its budget, and their writes and their waits to run, so a helper
 * the machine keeps from running takes that time out of the work's windows as a process of its tree does (standingOf),
 * each counted from the reading or the refresh that first sees it, and each a member of its (Effort members) while it is
 * counted, as a process of its tree is. A helper's work is counted once where it lives, in its worker's readying and
 * reaped children or the runner's run part, so a run on more workers, each of whose servers warms up on its first case,
 * spends no more of any budget; and a case whose only progress is a server working for it under load is never judged
 * idle.
 */
const keptHelpers = (): ((helpers: ReadonlyArray<Proc>) => Effort) => {
	const own = keptServed(Option.none())
	const served = keptBackends(Option.none())
	return (helpers) => {
		const theirs = own(helpers)
		const backends = served(pidsOf(helpers))
		return {
			cpu: 0,
			written: theirs.written + backends.written,
			carried: theirs.cpu + backends.cpu + backends.carried,
			moving: movingPlus(theirs.moving, backends.moving),
			held: heldOf([theirs.held, backends.held]),
			members: new Set([...theirs.members, ...backends.members])
		}
	}
}

/** `helpers` but the members of the work's own tree, whose CPU is its own already, so none is counted twice. */
const helpersApart = (
	helpers: ReadonlyArray<Proc>,
	tree: ReadonlyArray<string>
): ReadonlyArray<Proc> => {
	const own = new Set(tree)
	return Arr.filter(helpers, (helper) => !own.has(helper.pid))
}

/** A judged process's own leg of a reading (effortOf `main`): its CPU, the signs of its time held, its runtime's CPU. */
export type JudgedLeg = Readonly<{ cpu: Cpu; held: Held; runtime: Cpu }>

/**
 * A work's effort at a reading, of its judged process (`main`, JudgedLeg: the CPU it spent both ways, cpu.ts Cpu, the
 * signs of its time held from running, Held, and its runtime's threads' CPU both ways, runtimeOf) and of the others it counts (`others`: its descendants', its
 * backends', its helpers'). Its judged process counts less its runtime's threads, once, each leg its own unit of them:
 * its work (what the budget counts) less theirs, all it ran (what the stall leg reads, under JUDGED) less all they ran,
 * so no leg reads its runtime's compiles and collections and none takes out what it never counted. Its writes are
 * none of the work's: a process its case judges (the case's own, or the worker its pool watches) touches storage on its
 * own to fault its pages back and write its runner's records, as its timers and its guard's readings wake it under
 * memory pressure: an idle kill trial's case process took 72 major faults and read 0.9 MB in a minute on cassowary
 * (toolchain 182542c0, 2026-11-28), which read as a move in every window, so a case blocked for good was never judged.
 * Every other's CPU, writes, carried CPU, counts and keys join it as they are.
 */
export const effortOf = (main: JudgedLeg, others: ReadonlyArray<Effort>): Effort => {
	const own = cpuMinus(main.cpu, main.runtime)
	const judgedMoving: ReadonlyMap<string, Moving> = new Map([[JUDGED, { ran: own.ran }]])
	return {
		cpu: Arr.reduce(others, own.work, (total, other) => total + other.cpu),
		written: Arr.reduce(others, 0, (total, other) => total + other.written),
		carried: Arr.reduce(others, 0, (total, other) => total + other.carried),
		moving: Arr.reduce(others, judgedMoving, (moving, other) => movingPlus(moving, other.moving)),
		held: heldOf([main.held, ...Arr.map(others, (other) => other.held)]),
		members: new Set([JUDGED, ...Arr.flatMap(others, (other) => Arr.fromIterable(other.members))])
	}
}

/**
 * This process's own CPU so far, every thread's but what it spent observing its cases, in milliseconds, both ways
 * (cpu.ts Cpu): process.cpuUsage, a system call and no file, less the observers' (observersCpu: the watchdog thread's
 * CPU, and the main thread's in each reading a guard makes of its work, its walk of /proc for descendants among it), which no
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
 * This process's own work so far as its cases' guards' CPU leg counts it, in milliseconds: its own (ownUsage) less its
 * runtime's threads' (ownRuntime), as effortOf takes them out. What a planted runaway spends its deadlines of CPU in
 * (work.fixtures.ts runawayWork, allocatingWork), so the leg its guard reads has passed its budget by the time it ends,
 * however much of the process's CPU its runtime's collector threads took beside it.
 */
export const judgedCpu = (): number => cpuMinus(ownUsage(), ownRuntime()).work

/**
 * The CPU (ms, both ways: cpu.ts Cpu) this process has spent observing its work, which its own guards leave out of it
 * (ownUsage): its watchdog thread's (live.ts Watchdog observed), where one runs, and its observing (cpu.ts
 * Observing: every reading its guards made, of its works and of the backends around them),
 * whether or not one runs, all of it the runner's, none a case's.
 */
const observersCpu = (): Cpu =>
	cpuPlus(
		Option.match(Option.fromUndefinedOr(globalThis.bjornpagenTestingWatchdog), {
			onNone: () => noCpu,
			onSome: (watchdog) => watchdog.observed()
		}),
		observingCpu()
	)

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
	Option.match(statAt("/proc/self/stat"), { onNone: () => noCpu, onSome: reapedUsageOf })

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

/**
 * Every child this process starts given a slot of the ledger as it starts, and the stat's growth as it is waited for
 * charged to it (ReapedLedger), a servant's (servantStarted) to none. Installed as this module loads.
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
		this.prependListener("exit", () => {
			if (servantsOf().delete(String(this.pid))) {
				ledger.read = reapedNowRead()
			} else {
				chargedTo(ledger, slot)
			}
		})
		return started
	})
}

reapedLedgerOf()

/**
 * The mark a work's reaped CPU is read from (reapedSince): every child started from now on is its, none before. Reads
 * no file, so a case that ends synchronously reads none (case.test.ts aQuietCaseReadsNoFileWithinItsGuardsTurns).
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
 * Whether this thread has started no child since `mark` (reapedMark), off its ledger's slots, no file read: every start
 * of a child opens one (ChildProcess's spawn, a synchronous start as it returns), and so does a reading that charged a
 * child no start had opened one for (chargedLoose), so none opened since is no child started since and no reading made
 * since of any work's reaped children.
 */
const childlessSince = (mark: number): boolean => reapedLedgerOf().charged.length === mark

/**
 * A work found quiet (quietSince): the mark its reaped children are read from, and how many threads running a
 * property's code the process had ever started by then.
 */
type Quiet = Readonly<{ mark: number; threads: number }>

/**
 * Whether a work whose reaped children are read from `mark` (reapedMark, taken as it began) is quiet, by this process's
 * own counters, no file read: nothing a reading of it would count beside the process's own CPU is there. No child
 * started since the mark (childlessSince), so none of its tree's is live and none was waited for; no thread running a
 * property's code runs (runner/observe.ts guardThreads), whose children's starts this thread's ledger never hears of;
 * and the process is a client of no backend (runner/backends.ts clientOfNone). Gives the work as it was found (Quiet),
 * by which a later reading tells whether it is quiet still (quietStill); none where a reading must tell.
 */
export const quietSince = (mark: number): Option.Option<Quiet> => {
	const threads = guardThreads()
	return childlessSince(mark) && threads.running === 0 && clientOfNone()
		? Option.some({ mark, threads: threads.started })
		: Option.none()
}

/** Whether a work found `quiet` is quiet still (quietSince), no thread of a property's having started and ended since. */
export const quietStill = (quiet: Quiet): boolean =>
	Option.exists(quietSince(quiet.mark), (now) => now.threads === quiet.threads)

/**
 * The moment `millis` ago on the boot clock (BootMillis), off /proc/uptime: the clock a process's start is stated in
 * (/proc/<pid>/stat's start), to its hundredth of a second; none without /proc. A work reads it as it begins, so a
 * process's start and the work's beginning are compared on one clock. The live clock placed on the boot clock through
 * this process's start (performance.timeOrigin) is rejected: Node sets its time origin after the kernel starts the
 * process, so it lands as much early as the process took to start (2 to 50 ms measured on cassowary under load), and a
 * process started that long before the work read as started since it.
 */
const bootMillisAgo = (millis: number): Option.Option<BootMillis> =>
	Option.flatMap(textOf("/proc/uptime"), (uptime) =>
		Option.map(numberAt(Str.split(" ")(uptime), 0), (seconds) =>
			BootMillis.make(seconds * millisPerSecond - millis)
		)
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
type Told =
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
	Option.match(statAt(`/proc/${pid}/stat`), { onNone: () => counted, onSome: workOf })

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
 * A process tree's work as a guard reads it: where it began (its effort then, Effort, and the moment on the live clock,
 * its waits, what held it), its effort by now (`effort`, its judged process's net of its runtime's threads, effortOf),
 * the wall milliseconds it has spent in declared waits on work by a moment on the live clock (Waits), and what the
 * declared waits holding it now wait on (`holding`: a process's own, waitsHolding; another's reach its pool unnamed, so
 * none). Its live descendants count only when started since it began; a descendant started earlier (a helper a need
 * left running) and the run's helpers are no part of its budget, and their work, carried, moves it (keptHelpers). Its
 * `refresh` reads its effort, then its backends again, asks their servers what carries their waits and counts each from
 * then (Refreshed), so the window a guard begins with holds the processes its first refresh counted (firstWindowOf), and
 * every reading a guard makes on its timer or as a work ends is a refresh's, its CPU read before the refresh does any.
 */
export type TreeWork = Readonly<{
	began: Reading
	waited: (wall: number) => number
	holding: () => ReadonlyArray<string>
	effort: () => Effort
	refresh: Effect.Effect<Refreshed>
}>

/**
 * What a refresh of a work (TreeWork refresh) reads: the work's effort, its judged process's own leg read as the
 * refresh's first act, before the backends are read again and their servers asked, so none of the refresh's work, nor
 * whatever this process ran while the refresh waited on a server or on the socket table, is the work's; and the
 * processes it counts beside the work's tree as it ends (Effort members). Read after its refresh, a judge's reading
 * counted both: a fresh worker's judge of @bjornpagen/testing/calls callCounting's open (budget 1 ms) read it at 1.25
 * to 1.6 ms of CPU on 2 of 6 replays of calls.test.ts aPropertyCountsCallsOnWorkersThatCountThem, its window to the
 * open's end 0.3 ms of it, the rest the reading's own refresh, which waited on the socket table's first reading (lane
 * S-RUNNER4, 2026-12-09).
 */
type Refreshed = Readonly<{ effort: Effort; counted: ReadonlySet<string> }>

/** A reading of `work` at `wall` on the live clock, its effort `effort` (TreeWork effort, or a refresh's: Refreshed). */
export const readingOf = (work: TreeWork, effort: Effort, wall: number): Reading => ({
	...effort,
	wall,
	waited: work.waited(wall),
	holding: work.holding()
})

/**
 * The window a guard of `work` begins with (live.ts overrun): one fresh from its beginning (freshWindow), after a first
 * refresh (TreeWork refresh), with the processes that refresh counts beside its tree among its members, each counted
 * from then: so a backend that served the work from its beginning, a session a case opened before it began, is no start
 * of its first window, where a window began with its beginning's members alone read each such backend as first counted
 * at its end, and an idle case with a session was judged a whole window late.
 */
export const firstWindowOf = (work: TreeWork): Effect.Effect<StallWindow> =>
	Effect.map(work.refresh, ({ counted }) =>
		freshWindow({
			...work.began,
			members: new Set([...work.began.members, ...counted])
		})
	)

/**
 * This process's work, begun at `wall` on the live clock with `ownThen` CPU (ownUsage, read as the work began), read at
 * `now` on the live clock, its guard's (runner/case.ts guarded): its own CPU, every thread's, its waited-for children's,
 * and its live descendants' started since it began, its budget counting their work and its stall leg all they ran
 * (cpu.ts Cpu), its own less its runtime's threads' (effortOf); the work of the helpers its needs and the run's left
 * running, carried (keptHelpers); and the waits to run of the process itself beside its descendants', so a main thread
 * the machine keeps from running takes that time out of its windows (standingOf) and is never stalled for it, while one
 * that waits by its own choice is. Its guard makes it once the work has yielded, `now` then, so work that runs to its
 * end synchronously reads no file: its beginning on the boot clock is `now`'s less the live clock's time since `wall`,
 * so a child the work started before it yielded is still its own; its reaped children's CPU, its runtime's threads' CPU
 * and its waits to run are read at `now`, so a child it reaped before it first yielded counts none of its CPU, and what
 * its runtime's threads spent before then counts as the work's; its reaped children are those it started from `mark` on
 * (reapedMark, taken as it began), whenever they are waited for, so a child an earlier work started is none of its CPU
 * (ReapedLedger). What it reads as it is made (its beginning on the boot clock, its waits to run, its runtime's threads'
 * CPU) is its guard's reading (observedRead), as each reading of it after is, so none of it is the work's: a need's
 * judge makes it as the open begins, before any of the open's work. Without /proc its own CPU counts alone. A watchdog reads no such work: it judges a held main thread by
 * that thread's own CPU (mainThreadWork).
 */
export const ownWork = (wall: number, ownThen: Cpu, now: number, mark: number): TreeWork =>
	legWork(processLeg(ownThen), wall, now, mark, reapedSince)

/**
 * This process's work as ownWork reads it, made at `now` for a work found quiet when it first yielded (quietSince): no
 * child of it had started by then, so nothing it has waited for by `now` is taken as its beginning's, and every child
 * it starts is its own however soon it is waited for, where a work made once its children may have been waited for
 * (ownWork) counts those of them waited for by then as none of its CPU. What its guard makes when the work outlives the
 * turns it was given to end in, or ends inside them uncleared (live.ts guardedSince): its runtime's threads' CPU and its
 * waits to run are read at `now` as ownWork's are, so what its runtime's threads spent before then counts as the work's.
 */
export const quietWork = (wall: number, ownThen: Cpu, now: number, mark: number): TreeWork =>
	legWork(processLeg(ownThen), wall, now, mark, () => noCpu)

/**
 * The work of a group of opens charged to `ledger` (runner/opening.ts judgedGroup), begun now, at `wall` on the live
 * clock, its reaped children those started from `mark` on: as ownWork reads this process's work, its own leg the CPU of
 * every slice charged to `ledger` (cpu.ts forkCharged: the opens' fibers and every fiber they fork) and of the threads
 * this process started since it began (chargedLeg), never the rest of the process's.
 */
export const chargedWork = (ledger: Ledger, wall: number, mark: number): TreeWork =>
	legWork(chargedLeg(ledger), wall, wall, mark, reapedSince)

/**
 * How a work reads its judged process's own leg, given where the work began on the boot clock: its CPU both ways as the
 * work began (`begun`) and now (`usage`), and what of it its runtime's threads ran (`runtime`, which effortOf takes out
 * of it).
 */
type OwnLeg = (
	since: Option.Option<BootMillis>
) => Readonly<{ begun: Cpu; usage: () => Cpu; runtime: () => Cpu }>

/**
 * A process's own leg as its cases' guards read it, `ownThen` as the work began: every thread's CPU but its observers'
 * (ownUsage), less its runtime's.
 */
const processLeg =
	(ownThen: Cpu): OwnLeg =>
	() => ({ begun: ownThen, usage: ownUsage, runtime: ownRuntime })

/**
 * A group of opens' own leg (chargedWork): the CPU charged to its ledger, exact to the slice (cpu.ts chargedTo), and all
 * the threads this process started since the group began ran (threadsStartedSince); nothing of its runtime's threads,
 * so none is taken out. What runs on the process's threads that were there as it began (its trace reader's, its
 * runtime's compiles and collections, read only to a clock tick, TICK_MILLIS, ten times the least need's budget) and on
 * its main thread outside the group's fibers (the runner's own plumbing around each open, every other fiber the process
 * runs) is none of the group's: counted, as a process's CPU less its observers' and its runtime's, the runner's
 * plumbing and the runtime's threads' unticked CPU were 0.3 to 0.9 ms of a fresh worker's open of
 * @bjornpagen/testing/calls callCounting (budget 1 ms), whose own open ran 0.04 ms, and under the machine's cache
 * contention at load 300 to 550 past its budget, failing every property of the worker that counts calls (lane
 * CALLCOUNT, 2026-12-10).
 */
const chargedLeg =
	(ledger: Ledger): OwnLeg =>
	() => {
		const started = threadsStartedSince(threadsNow())
		const usage = () => cpuPlus(ledger.spent, started())
		return { begun: usage(), usage, runtime: () => noCpu }
	}

/**
 * All this process's threads but its main thread have run, in milliseconds, to the nanosecond (`others`: its CPU less
 * its main thread's, process.cpuUsage and process.threadCpuUsage, each user and system time summed, which the kernel
 * splits from one count of all it ran), and all each thread it has now has run, by its id (`threads`, schedAt). Observed.
 */
type ThreadsRan = Readonly<{ others: number; threads: ReadonlyMap<string, number> }>

/** This process's ThreadsRan now. */
const threadsNow = (): ThreadsRan =>
	observedRead(() => {
		const all = cpuOf(process.cpuUsage()).ran
		const main = cpuOf(process.threadCpuUsage()).ran
		return {
			others: all - main,
			threads: new Map(
				Arr.getSomes(
					Arr.map(entriesOf("/proc/self/task"), (thread) =>
						Option.map(
							schedAt(`/proc/self/task/${thread}/schedstat`),
							({ ran }) => [thread, ran] as const
						)
					)
				)
			)
		}
	})

/**
 * A meter of all the threads this process started since `began` ran (cpu.ts Cpu, both ways: no reading states the
 * user time of a thread gone, so a thread a group started is counted all it ran), but its runtime's (RUNTIME_THREAD),
 * to the nanosecond: those it has, all each has run (schedAt), and those gone, what its threads but its main thread ran
 * since beyond what the threads it has ran since (none, where the readings' order reads it short by a moment). A thread
 * that was there at `began` and is gone by a reading counts what it ran since, as no reading tells a thread gone from
 * another: so a group's open that starts threads is charged all they ran, however soon they end, and one beside which
 * an older thread ends is charged that thread's end, never less than its own.
 */
const threadsStartedSince =
	(began: ThreadsRan): (() => Cpu) =>
	() => {
		const now = threadsNow()
		const runtime = new Set(ownRuntimeThreads())
		const { gone, started } = Arr.reduce(
			Arr.fromIterable(now.threads),
			{ gone: now.others - began.others, started: 0 },
			(total, [thread, ran]) => {
				const before = began.threads.get(thread)
				const isOther = thread !== String(process.pid)
				return {
					gone: total.gone - (isOther ? ran - (before ?? 0) : 0),
					started:
						total.started + (before === undefined && isOther && !runtime.has(thread) ? ran : 0)
				}
			}
		)
		const ran = started + Math.max(gone, 0)
		return { work: ran, ran }
	}

/**
 * A work (TreeWork) whose judged process's own leg `leg` reads, as ownWork states for this process's: `reapedThen` what
 * its beginning takes of the children it started from `mark` on, those waited for as it is made (reapedSince) or none
 * (quietWork).
 */
const legWork = (
	leg: OwnLeg,
	wall: number,
	now: number,
	mark: number,
	reapedThen: (mark: number) => Cpu
): TreeWork => {
	const since = observedRead(() => bootMillisAgo(now - wall))
	const own = leg(since)
	const began = observedRead(() =>
		effortOf(
			{ cpu: cpuPlus(own.begun, reapedThen(mark)), held: ownHeld(), runtime: own.runtime() },
			[]
		)
	)
	const backends = keptBackends(since)
	const helping = keptHelpers()
	const descendants = (): ReadonlyArray<Proc> =>
		Option.match(since, { onNone: () => [], onSome: (at) => descendantsOf("self", at) })
	const treeOf = (procs: ReadonlyArray<Proc>): ReadonlyArray<string> => ["self", ...pidsOf(procs)]
	/**
	 * The judged process's own leg of a reading, read as the reading's first act: its CPU, then, observed, the signs of
	 * its time held from running (ownHeld) and its runtime's threads' CPU, so what the reading does after it, its refresh's work and its waits among it,
	 * is in no reading of the work.
	 */
	const pointNow = (): JudgedLeg => {
		const cpu = cpuPlus(own.usage(), reapedSince(mark))
		return observedRead(() => ({ cpu, held: ownHeld(), runtime: own.runtime() }))
	}
	/** The work's effort with its own leg `main` (pointNow), the rest of it read now. */
	const effortAt = (main: JudgedLeg): Effort =>
		observedRead(() => {
			const procs = descendants()
			const tree = treeOf(procs)
			const theirs = effortOfTree(procs)
			const served = backends(tree)
			const helped = helping(helpersApart(helpersLive(), tree))
			observersTold()
			return effortOf(main, [theirs, served, helped])
		})
	return {
		began: { ...began, wall, waited: ownWaited(wall), holding: waitsHolding() },
		waited: ownWaited,
		holding: waitsHolding,
		effort: () => effortAt(pointNow()),
		refresh: Effect.suspend(() => {
			const main = pointNow()
			return Effect.andThen(
				refreshBackends("self", () => [...treeOf(descendants()), ...pidsOf(helpersLive())]),
				Effect.sync(() =>
					observedRead(() => ({
						effort: effortAt(main),
						counted: new Set([
							...backends(treeOf(descendants())).members,
							...helping(helpersLive()).members
						])
					}))
				)
			)
		})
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
 * (blocking.test.ts#watchdog's body that blocks on a storing child). Its process's signs of being held (Held: its
 * threads' waits to run, its cgroup's stalls) are not read, since reading them as each case begins is a walk of its
 * threads for every case: so a held thread the machine starves for a whole window, its descendants idle, reads as
 * stalled, and one that holds the main thread past its deadline and the watchdog's grace is hung either way; a case
 * that yields is its guard's, which reads them (ownWork).
 */
export const mainThreadWork = (wall: number, liveNow: () => number): TreeWork => {
	const thread = (cpu: Cpu): JudgedLeg => ({ cpu, held: noHeld, runtime: noCpu })
	const began = effortOf(thread(threadUsageNow()), [])
	const since = (() => {
		let placed: Option.Option<Option.Option<BootMillis>> = Option.none()
		return (): Option.Option<BootMillis> =>
			Option.getOrElse(placed, () => {
				const at = bootMillisAgo(liveNow() - wall)
				placed = Option.some(at)
				return at
			})
	})()
	const effort = (): Effort =>
		effortOf(thread(threadUsageNow()), [
			since().pipe(
				Option.match({ onNone: () => [], onSome: (at) => descendantsOf("self", at) }),
				effortOfTree
			)
		])
	return {
		began: { ...began, wall, waited: ownWaited(wall), holding: waitsHolding() },
		waited: ownWaited,
		holding: waitsHolding,
		effort,
		refresh: Effect.sync(() => ({ effort: effort(), counted: new Set<string>() }))
	}
}

/**
 * Another process's work, begun at `wall` on the live clock (the pool's watch of a worker): its own CPU, its waited-for
 * children's, and its live descendants' started since, the work of the helpers its needs and the run's left running,
 * carried (keptHelpers), the wall time `waited` says it spent in declared waits on work, and the waits to run of the
 * worker itself beside its descendants', the work set its own guards read (ownWork), its own less its runtime's threads'
 * (effortOf): as they do, it leaves out the CPU its observers spent, `observers` as the process last told it (Told
 * observing), so a worker whose only work is its guards' readings and its watchdog moves by less than a tick, where it
 * read at about 1.3 ms a second under census load, above the pool's floor of a graced window, and a pool that ignored
 * its declared waits let it be (pool.test.ts declaredWaitKept's kill survived census 7, TOOLCHAIN5's reading,
 * 2026-11-30). A process this one cannot read (none started, gone, or no /proc) reads as spending nothing, so its work
 * never moves and a guard ends it after one deadline of wall time outside its waits, as the live clock did.
 */
/** Parses POSIX/BSD `ps -o time=` output (`[[DD-]HH:]MM:SS[.frac]`) into CPU milliseconds; none if unparseable. */
const psCpuMillisOf = (text: string): Option.Option<number> => {
	const trimmed = Str.trim(text)
	if (!Str.isNonEmpty(trimmed)) {
		return Option.none()
	}
	const [daysPart, clockPart] = Str.includes("-")(trimmed)
		? Str.split("-")(trimmed)
		: ["0", trimmed]
	const days = Number(daysPart)
	const parts = Str.split(":")(clockPart ?? "")
	if (!Number.isFinite(days) || parts.length < 2 || parts.length > 3) {
		return Option.none()
	}
	const hours = parts.length === 3 ? Number(parts[0]) : 0
	const minutes = Number(parts[parts.length - 2])
	const seconds = Number(parts[parts.length - 1])
	if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
		return Option.none()
	}
	return Option.some((((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000)
}

/** Reads total CPU milliseconds of `pid` via `/bin/ps` on non-Linux hosts where `/proc` is absent. */
const darwinCpuOf = (pid: number): Option.Option<Cpu> => {
	const spawnSync = process.getBuiltinModule("node:child_process").spawnSync
	const result = spawnSync("/bin/ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" })
	if (result.status !== 0) {
		return Option.none()
	}
	return Option.map(psCpuMillisOf(result.stdout), (ms): Cpu => ({ work: ms, ran: ms }))
}

export const processWork = (
	pid: Option.Option<number>,
	wall: number,
	waited: (wall: number) => number,
	observers: () => Cpu
): TreeWork => {
	const since = bootMillisAgo(0)
	const owner = Option.match(pid, { onNone: () => "unstarted", onSome: String })
	const backends = keptBackends(since)
	const helping = keptHelpers()
	const read = (): Readonly<{
		tree: ReadonlyArray<string>
		descendants: ReadonlyArray<Proc>
		helpers: ReadonlyArray<Proc>
	}> => {
		const lineage = pid.pipe(
			Option.zipWith(since, (id, at) => lineageOf(String(id), at)),
			Option.getOrElse((): Lineage => ({ descendants: [], helpers: [] }))
		)
		return {
			tree: [...pid.pipe(Option.map(String), Option.toArray), ...pidsOf(lineage.descendants)],
			descendants: lineage.descendants,
			helpers: [...lineage.helpers, ...helpersLive()]
		}
	}
	const pressure = pid.pipe(
		Option.flatMap((id) => cgroupOf(String(id))),
		Option.map(pressureFilesOf)
	)
	const worker = (): JudgedLeg => {
		const observed = observers()
		return pid.pipe(
			Option.flatMap((id) => procOf(String(id))),
			Option.match({
				onNone: () => ({
					cpu: cpuMinus(
						process.platform === "linux"
							? noCpu
							: pid.pipe(
									Option.flatMap(darwinCpuOf),
									Option.getOrElse(() => noCpu)
								),
						observed
					),
					held: noHeld,
					runtime: noCpu
				}),
				onSome: (proc) => {
					const sched = schedOf(proc, JUDGED)
					return {
						cpu: cpuMinus({ work: workOf(proc.stat), ran: sched.ran }, observed),
						held: {
							threads: new Map(sched.threads),
							stalls: new Map(Option.match(pressure, { onNone: () => [], onSome: pressureOf }))
						},
						runtime: runtimeOf(proc.pid)
					}
				}
			})
		)
	}
	/** The work's effort with the worker's own leg `main` (worker), the rest of it read now. */
	const effortAt = (main: JudgedLeg): Effort =>
		observedRead(() => {
			const { tree, descendants, helpers } = read()
			const spawned = effortOfTree(descendants)
			const serving = backends(tree)
			const helpedBy = helping(helpersApart(helpers, tree))
			return effortOf(main, [spawned, serving, helpedBy])
		})
	const effort = (): Effort => effortAt(observedRead(worker))
	return {
		began: { ...effort(), wall, waited: waited(wall), holding: [] },
		waited,
		holding: () => [],
		effort,
		refresh: Effect.suspend(() => {
			const main = observedRead(worker)
			return Effect.andThen(
				refreshBackends(owner, () => {
					const { tree, helpers } = read()
					return [...tree, ...pidsOf(helpers)]
				}),
				Effect.sync(() =>
					observedRead(() => {
						const { tree, helpers } = read()
						return {
							effort: effortAt(main),
							counted: new Set([...backends(tree).members, ...helping(helpers).members])
						}
					})
				)
			)
		})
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
	let window = freshWindow(work.began)
	return (wall) => {
		const standing = standingOf({
			began: work.began,
			window,
			now: readingOf(work, work.effort(), wall),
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
 * A reading of a case's work: its effort (Effort: the work its process tree has spent, cpu.ts Cpu, its writes, the CPU
 * carrying its waits, each counted process's run and waits to run apart, and the processes it counts), the live clock,
 * the wall time it has spent in declared waits on work (Waits), all in milliseconds, and what the declared waits holding
 * it then wait on.
 */
export type Reading = Effort &
	Readonly<{
		wall: number
		waited: number
		holding: ReadonlyArray<string>
	}>

/**
 * A guard's stall window, carried from reading to reading: the reading it began at (`from`, which every sign of
 * progress is read against), the last reading it took in (`last`), and the wall time between them split, reading by
 * reading, three ways, each part of each step at least none and the three its whole: `waited`, its part in declared
 * waits on work; `held`, its part beside them the machine held the work from running by its longest sign (heldBetween);
 * and `over`, the rest, the time the work could have run, which makes the window whole once it reaches a stall window.
 * So a window is never less than empty, however its signs of being held add up or overlap a declared wait, and the
 * next reading is never further than a stall window off, where a tree's waits to run summed, and taken from its wall
 * time beside its declared waits, left a window of less than no time a tree of many waking processes never filled,
 * read again past its stall window (tc-runner1.2, 2026-12-08).
 */
export type StallWindow = Readonly<{
	from: Reading
	last: Reading
	over: number
	waited: number
	held: number
}>

/** A stall window begun at `reading`: none of its time passed. */
export const freshWindow = (reading: Reading): StallWindow => ({
	from: reading,
	last: reading,
	over: 0,
	waited: 0,
	held: 0
})

/**
 * `window` carried to `now`: the wall time since its last reading split three ways (StallWindow), its declared waits'
 * part first, the part the machine held the work from running of what is left next (heldBetween), and the rest the
 * time the work could have run.
 */
const windowAfter = (window: StallWindow, now: Reading): StallWindow => {
	const wall = Math.max(0, now.wall - window.last.wall)
	const waited = Num.clamp(now.waited - window.last.waited, { minimum: 0, maximum: wall })
	const held = Math.min(wall - waited, heldBetween(window.last, now))
	return {
		from: window.from,
		last: now,
		over: window.over + wall - waited - held,
		waited: window.waited + waited,
		held: window.held + held
	}
}

/**
 * Where a piece of work stands against its bound at a reading: working, with the window it is judged over next
 * (StallWindow: its current one carried to this reading, or one fresh from it once the reading shows progress) and when
 * to read it again; or over its bound (Overrun).
 */
export type Standing =
	| Readonly<{ kind: "working"; window: StallWindow; readAgainAt: number }>
	| Overrun

/**
 * Which of a guard's legs a piece of work is over its bound by, with what it measured: `spent`, its tree's CPU since it
 * began (`spent`, ms) at its CPU budget (`budget`, ms), a runaway; `stalled`, the busiest of the processes it counts
 * moved `moved` ms of CPU over a window of `over` ms of time it could have run, a whole stall window (`window`, ms), less
 * than the CPU that shows progress there (progressOver of `window`), with `held` ms of its wall time the machine held
 * it from running (heldBetween) and `waited` ms in declared waits on work besides, which the leg counts none of
 * (StallWindow), while no process it counts was first counted or left, none of its tree started or ended
 * (membersChanged), and none wrote to storage (wroteBetween), so it waited on something that did not come; `waited`, the
 * wall time its declared waits on work held it since it began (`waited`, ms) at its bound (`bound`, ms), with what the
 * waits open then wait on (`on`). A schema, since a case lost with a worker its pool ended carries the leg that fired in
 * its result (runner/protocol.ts LostBy).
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
		held: Schema.Finite,
		over: Schema.Finite,
		waited: Schema.Finite,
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

/**
 * How much one process's CPU must move over a window of `window` wall milliseconds to be progress: stalledShareOfCpu of
 * one CPU over it, and never less than one clock tick, the smallest change Linux states of a child's CPU (and more than
 * a timer's wake-up and a reading cost a process that waits).
 */
export const progressOver = (window: number): number =>
	Math.max(window * stalledShareOfCpu, TICK_MILLIS)

/**
 * An Overrun as a report states it: the leg that fired, what it measured, and the bound it measured against; a waited
 * leg's waits as what held the work in all, open or closed, never as waits each answered, since one wait open for all of
 * its bound fires it too.
 */
export const overrunText = (overrun: Overrun): string => {
	switch (overrun.kind) {
		case "spent":
			return `its process tree spent ${seconds(overrun.spent)} of CPU, its budget ${seconds(overrun.budget)}`
		case "waited":
			return `its declared waits on work held it ${seconds(overrun.waited)} of wall time in all, its bound ${seconds(overrun.bound)}${Arr.match(overrun.on, { onEmpty: () => "", onNonEmpty: (on) => `, waiting on ${Arr.join(on, "; ")}` })}`
		case "stalled":
			return `the busiest process of its tree moved ${overrun.moved.toFixed(0)} ms of CPU over ${seconds(overrun.over)} it could have run (its wall time outside declared waits on work, ${seconds(overrun.waited)} in them besides, less ${overrun.held.toFixed(1)} ms the machine held it from running, between each two readings its longest sign of it: a thread's wait to run, or its cgroup's stall on memory or IO), under the ${progressOver(overrun.window).toFixed(0)} ms that shows progress over its stall window of ${seconds(overrun.window)}, no process of its tree started or ended, and none wrote to storage`
	}
}

/**
 * How long the machine held a work from running between two readings, in milliseconds, by its longest sign of it (Effort
 * held, heldBy): the longest any one thread of a process it counts was runnable and given no CPU, or its judged
 * process's cgroup stalled on memory or on IO. Each is time the work may have been unable to run: its main thread
 * blocked on a sibling the machine starves (a collector's helper, a worker thread it waits on in Atomics.wait) is not
 * runnable itself and waits nothing to run, and a task reclaiming pages or waiting on a device neither; so a window takes
 * it out of
 * its wall time (StallWindow) and standingOf never counts it as progress. A tree the machine starves for a whole window
 * has no time it could have run, however long the window, and is never stalled; a thread that only waits wakes now and
 * then and waits a little to run each time (a timer, a heartbeat, a wait of a second at a time in Atomics.wait), so
 * nearly all its window is time it could have run, and it spends none of it. Counted as progress, as it was, those
 * little waits added up under load: the watchdog's planted thread that waits a second at a time in Atomics.wait read as
 * working at every answer under trunk@toolchain's load and was never ended (blocking.test.ts#watchdog, floor case 2 of
 * seed 0xa5b59f36, its worker lost to the pool's stall window at e7f90259 and 86060d1d, 2026-11-22; 192 such runs 48 at
 * a time on cassowary ended after one to four extra watchdog cycles, ~/.cache/metis/SLOP-FIXER-2-scratch/watchdog/
 * probe3.log). One sign decides, never their sum, as one process decides the CPU a window moved (busiestBetween): forty
 * deadlocked processes each waiting to run a thirtieth of their wall time summed past it, and their window was never
 * whole (tc-runner1.2, 2026-12-08); and the signs overlap, a thread starved while its cgroup stalls. A thread first read
 * since the earlier reading started since it, so all it waited is the window's.
 */
const heldBetween = (before: Reading, after: Reading): number =>
	Math.max(
		Arr.reduce(Arr.fromIterable(after.held.threads), 0, (most, [thread, sign]) =>
			Math.max(
				most,
				threadHeld(
					Option.fromUndefinedOr(before.held.threads.get(thread)),
					sign,
					after.wall - before.wall
				)
			)
		),
		Arr.reduce(Arr.fromIterable(after.held.stalls), 0, (most, [cgroup, total]) =>
			Math.max(most, total - (before.held.stalls.get(cgroup) ?? 0))
		)
	)

/**
 * How long a thread was held between a reading that read it as `before` (none for a thread started since) and one that
 * reads it as `after`, `wall` ms apart (ThreadSign): its waits to run as its schedstat counts them, which Linux adds only as the thread next runs (kernel/sched/stats.h sched_info_arrive), so a
 * thread the machine starves reads none of its wait until it runs, and its wait that has not ended yet reads nothing:
 * of a busy thread pinned beside two busy processes at SCHED_IDLE, the wait read over 2 s was 0, 386, 561, 775 and
 * 1,857 ms (lane HANG-JUDGE, 2026-12-11). So a thread runnable at both readings that slept none between (STATUS) was
 * runnable all that time, and held all of it it did not run: the larger of the two.
 */
const threadHeld = (before: Option.Option<ThreadSign>, after: ThreadSign, wall: number): number =>
	Option.match(before, {
		onNone: () => after.queued,
		onSome: (was) => {
			const queued = after.queued - was.queued
			return was.runnable && after.runnable && was.slept === after.slept
				? Math.max(queued, wall - (after.ran - was.ran))
				: queued
		}
	})

/**
 * Whether a work's processes wrote to storage between two readings, by any amount: a process that writes spends next to
 * no CPU for it, its bytes its only sign of work, and none of the idle trees measured moved them (an idle nested pool's
 * worker, whose bytes stood still over 133 s under load 150 to 250, TOOLCHAIN6, 2026-11-21). Reading from storage and
 * faulting pages in are no sign: a process blocked for good does both on each idle wake-up under swap (car 7's judged
 * process, 72 major faults and 0.9 MB read in a minute), and one that reads for its work spends its CPU on it.
 */
const wroteBetween = (before: Reading, after: Reading): boolean => after.written > before.written

/**
 * The CPU (ms) the busiest of a work's counted processes moved between two readings (Effort moving): each its own, all
 * it ran, its judged process's less its runtime's own threads (effortOf), a process first counted since counting all it
 * was counted. One process decides, never their sum: forty idle event loops, each waking now and then, moved their sum
 * past progress in every window, so a tree of them blocked for good, as metis's deadlocked next build with its 34
 * workers (~/.cache/metis/CONTENT-CLI/gate-stack-a389ef1b.log.run2), was never judged.
 */
const busiestBetween = (before: Reading, after: Reading): number =>
	Arr.reduce(Arr.fromIterable(after.moving), 0, (busiest, [key, moving]) =>
		Math.max(busiest, moving.ran - (before.moving.get(key)?.ran ?? 0))
	)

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
 * A guard's CPU leg alone, standingOf's first: the Overrun of a work whose tree's CPU from `began` to `now` reached
 * `bound`'s budget (`spent`, a runaway), or none. Its other legs are wall time, which a guard's timer reads in time; its
 * CPU a tree of several threads or processes spends faster than one CPU's, the pace standingOf reads it again at, so a
 * judge reads this leg once more as the work ends (live.ts overspentNow).
 */
export const overspent = (
	began: Pick<Reading, "cpu">,
	now: Pick<Effort, "cpu">,
	bound: Bound
): Option.Option<Overrun> => {
	const spent = now.cpu - began.cpu
	if (spent >= bound.cpu) {
		return Option.some(judged({ kind: "spent", spent, budget: bound.cpu }))
	}
	return Option.none()
}

/**
 * A piece of work's standing at `now`, having begun at `began` (its CPU and its declared waits then), its stall window
 * carried to its last reading (`window`, StallWindow), under `bound`: its CPU budget, its stall window and its waits'
 * bound. Its budget counts its tree's work (cpu.ts Cpu: what it ran in user mode, never what the kernel ran for it,
 * which load moves: a need's open of 31 s spent its 220 s of CPU at load ~600), its stall leg all each process ran
 * (Effort moving), both less its judged process's runtime's own threads, each in its own unit (effortOf): a runaway
 * spends its budget on its own threads (an allocator's allocations among them, the main thread's), and the runtime's
 * compiles of the runner's own cold code, which spent half of a cold worker's 150 ms budget for a case that only waits
 * (explore.test.ts searchDeadlockIsHung, 65 to 83 ms of it, lane TEARDOWN, 2026-11-30), are no case's. A reading shows
 * progress when, since its window began, one process's CPU moved by at least progressOver, the busiest of those it
 * counts deciding (busiestBetween), when a process it counts was first counted or left, a start or an end of its tree's
 * among them, whose work over the window before or after nothing read (membersChanged), or when any process of it wrote
 * to storage (wroteBetween); a tree that only wakes now and then, however many its processes, or a held thread that
 * waits by its own choice, does not. Progress begins a fresh window at the reading that shows it, whenever in its window
 * it comes, so a sign seen between two readings is never lost to a later one that cannot see it (a process counted at
 * one reading and gone by the next), and work that stops moving is judged one stall window after it last moved, where
 * a window kept until it was whole forgot a sign seen inside it and judged a work that moved, and judged one that
 * stopped as much as a window late (tc-runner1.2, 2026-12-08). A window is whole once a stall window of time the work
 * could have run lies in it (StallWindow over), so a tree the machine starves is never whole. Work whose declared waits
 * have held it its bound's `waited` in all is over it, whatever its windows. Working work is read again when its window
 * could next be whole, or sooner when its remaining CPU, spent at one CPU, or its remaining waits, held without a break,
 * would reach their bounds first.
 */
export const standingOf = (
	input: Readonly<{
		began: Pick<Reading, "cpu" | "waited">
		window: StallWindow
		now: Reading
		bound: Bound
	}>
): Standing => {
	const { began, window, now, bound } = input
	const runaway = overspent(began, now, bound)
	if (Option.isSome(runaway)) {
		return runaway.value
	}
	const spent = now.cpu - began.cpu
	const waitedAll = now.waited - began.waited
	if (waitedAll >= bound.waited) {
		return judged({ kind: "waited", waited: waitedAll, bound: bound.waited, on: now.holding })
	}
	const moved = busiestBetween(window.from, now)
	const progress =
		moved >= progressOver(bound.stall) ||
		membersChanged(window.from, now) ||
		wroteBetween(window.from, now)
	const next = progress ? freshWindow(now) : windowAfter(window, now)
	if (next.over >= bound.stall) {
		return judged({
			kind: "stalled",
			moved,
			held: next.held,
			over: next.over,
			waited: next.waited,
			window: bound.stall
		})
	}
	return {
		kind: "working",
		window: next,
		readAgainAt:
			now.wall + Math.min(bound.stall - next.over, bound.cpu - spent, bound.waited - waitedAll)
	}
}
