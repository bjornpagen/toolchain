import { registerHooks, syncBuiltinESMExports } from "node:module"
import type { WorkerOptions } from "node:worker_threads"
import { regex } from "arkregex"
import type { ChildOutcome, ChildRecord } from "#runner/child-record.ts"
import {
	type Act,
	type After,
	type Answer,
	answering,
	asIs,
	contentReadOf,
	cwdOf,
	executableStatus,
	FS_ACTS,
	isCallable,
	isList,
	isLive,
	lookedFor,
	pathOf,
	LAUNCHED_RECORD,
	outcomeOf,
	presenceOf,
	RECORD_FILE,
	recordFileOf,
	recordLaunchOf,
	recorded,
	restarted,
	type Runs,
	searchPathOf,
	STRACE,
	STRACE_PREFIX,
	startOf,
	throughShell,
	takesStreams,
	traceFileOf,
	withStream,
	wrapped,
	writes
} from "#runner/intercept.ts"
import { recorderArguments } from "#runner/recorder.ts"
import { type KeyedRead, readKeyOf } from "#runner/strace.ts"
import { traceReaderOf } from "#runner/trace-reader.ts"
import { CHILD_PREFIX, traceBoundText } from "#runner/trace-reading.ts"
import type { ContentKind } from "#traces.ts"

/**
 * What a property does past its verdict's key, watched in the process that runs it (runner/worker.ts). A verdict is
 * keyed by what the property can load (its joint closure, runner/affected.ts), the toolchain that runs it, the runtime,
 * the environment its workers are given and its seeds (runner/cache.ts VerdictKey). The guard sees every act of the
 * process past that: node:fs's calls that read the file system, node:child_process's starts, node:net's and node:tls's
 * connections, fetch, and worker_threads' Worker, wrapped once as the process starts (guardInstalled) and given to every
 * ES module importing them (syncBuiltinESMExports), and sorts them in two:
 *
 * - a keyable read (runner/strace.ts KeyedRead): a file's bytes read, a directory listed, a path's presence probed, a
 *   path resolved (realpath, whose own walk of the path with lstat, stat and readlink is its one act), a symbolic
 *   link's text read, by the process or by a child it starts, once the worker gives the guard its reader
 *   (guardChildren): a Node child records its own (runner/recorder.ts), any other runs under strace (runner/strace.ts),
 *   and a child that outlives its unit (a worker's own, kept across its units) is read as far as it goes at each drain.
 *   Each is told once its call has answered, with what it found at its path (traces.ts Outcome, intercept.ts
 *   answering and outcomeOf), drained with the unit it answers (guardDrain), and a pass keeps their digests beside its
 *   key (runner/traces.ts): it answers while they read alike;
 * - an observation past every key: a path's status or watch (a time, an inode), the machine's live state read as a
 *   file (/proc, /sys, /dev, but the kernel's identity, intercept.ts KERNEL_IDENTITY), a child the guard cannot watch (a shell, exec, fork, one not Node where strace is missing),
 *   what a Node child's recorder cannot see into, a connection, a thread. A property that made one is never answered
 *   from the cache (runner/cli.ts `run`).
 *
 * An act counts when the process is outside Node's module loader, whose reads are the closure's, which the closure hash
 * keys; and none when it reads the process's own data: a path under a directory the process (or a child it traced)
 * made or a file it wrote, whatever made it; nor when it reads the substrate's state, a path one of the run's own
 * servers holds (guardServers: a member's socket directory, its password file, its CA), which the database it is
 * accounts for. In a property's window (a unit of it, from its readying to its last case and its stopped cases'
 * cleanups, or its first evaluation run again at its retire: guardWindow) an act is that property's; outside any window (the worker's start, its runner config's modules evaluated, a
 * property's work that outlives its window) a keyable read joins the process's reads all the same, which every later
 * trace of the worker takes, and an observation is the next window's first, so its property and every later one of the
 * worker are unclean. The guard is installed as a worker's first act once its resolutions are (runner/worker-entry.ts),
 * after only its coverage's modules, its resolutions' and its own (the runner's and Effect's) load, so every module of
 * the process takes the wrapped functions, whenever it reads them; the runner's own acts in a
 * window are no property's: its modules use Node's functions as they were before the guard (unwatched: live.ts's
 * watchdog thread, runner/work.ts's and usage.ts's reads of /proc, live.ts processWorkNow's of a child's tree among them, resources/scratch.ts's remover), and the toolchain
 * digest keys them, as are the acts of a fiber doing the runner's own work (runner/infrastructure.ts: a worker's
 * services built, a cluster's members held, brought up and settled, its sessions opened), which the worker tells the
 * guard of (guardRunnerOwn). A connection to one of the run's own servers (guardServers: its cluster's members) is a
 * keyable read of the PostgreSQL that serves it, the runner's or a property's alike, never an observation: the server's
 * state is the run's own, clones of templates its closures declare.
 *
 * A process that observed once is unclean for the rest of its life, so every property it runs a unit of after is
 * unclean too, and every keyable read it made is in the trace of every property it runs a unit of after: a module may
 * keep what it read for a later property (a memo, a module-level value), which that property then reads through it
 * without reading anything itself (runner/pool.ts Observed). A child's stat is keyed by what it names (the path's
 * presence and kind, and its bytes where the child reads them), not by its times or inode, and its reads of the
 * machine's live state are none: tsgo, a compiler's tools and the libraries they load read no time to decide a verdict.
 *
 * A database property's server is keyed by what it is: its template by the template's identity, in its closure (the
 * declaring module's import closure, the template's name and content), and by what its build read, which the template
 * keeps and every opener that did not build it is given as its own reads (guardRecorded, resources/template.ts), a
 * build's acts collected apart beside its window (guardCollecting, runner/collected.ts); the PostgreSQL serving the run's own members by
 * the `postgres` read every connection to one makes, the digest of every byte of the installation (its version, its
 * extensions) and of the workbench's postgres@.service and the files its lines name; the members' settings by
 * pg.config.ts, in every closure, from which settle writes them. A clone starts with its template's database settings
 * and sequence states, which the template's build made.
 *
 * What no act shows is out of reach of the guard, and of any key (main's rulings, 2026-11-24 and 2026-11-25), and so is
 * assumed of every property: the clock, in-process or the server's (now(), a transaction's timestamps); a random
 * number not drawn from the case's tape, in-process or the server's (random()); the machine's live state read through
 * node:os or process (load, memory, a process's id); the cluster's identities (OIDs, transaction ids, backend pids, as
 * a file's inode); other sessions' activity on the cluster (autovacuum, statistics, the plans they lead to, other runs'
 * roles in its shared catalogs); a value one property leaves in a module's state for another without reading
 * anything; and the checkout's absolute path, which a key cannot hold without ending every reuse across checkouts. Properties draw their randomness from their tapes, results leave the database in canonical order, tests
 * move their clocks, and verdicts do not depend on the machine's load or which properties shared their worker: the
 * runner already schedules any unit on any worker.
 */

/** What a process observed past its verdict's key, the first time: what it did, and on what. */
export type Observation =
	| Readonly<{ kind: "read"; call: string; path: string }>
	| Readonly<{ kind: "child"; call: string; command: string }>
	| Readonly<{ kind: "network"; call: string; target: string }>
	| Readonly<{ kind: "thread"; entry: string }>

/** An observation as a line of a report. */
export const observationText = (observation: Observation): string => {
	switch (observation.kind) {
		case "read":
			return `it read ${observation.path} (${observation.call})`
		case "child":
			return `it started a child process, ${observation.command} (${observation.call})`
		case "network":
			return `it opened a connection to ${observation.target} (${observation.call})`
		case "thread":
			return `it started a thread, ${observation.entry}`
	}
}

/**
 * Node's functions the runner's own code acts with in a property's window, as they were when this module loaded, before
 * any guard wrapped them: its acts are the toolchain's, which its digest keys, never a property's observation.
 */
export const unwatched = Object.freeze({
	readFileSync: process.getBuiltinModule("node:fs").readFileSync,
	readdirSync: process.getBuiltinModule("node:fs").readdirSync,
	readlinkSync: process.getBuiltinModule("node:fs").readlinkSync,
	fstatSync: process.getBuiltinModule("node:fs").fstatSync,
	existsSync: process.getBuiltinModule("node:fs").existsSync,
	openSync: process.getBuiltinModule("node:fs").openSync,
	readSync: process.getBuiltinModule("node:fs").readSync,
	spawn: process.getBuiltinModule("node:child_process").spawn,
	Worker: process.getBuiltinModule("node:worker_threads").Worker
})

/**
 * The window a process is in: a property's, by its identity (a unit of it, or its first evaluation run again at its
 * retire, runner/worker.ts), or none.
 */
type Window = Readonly<{ kind: "open"; property: string }> | Readonly<{ kind: "closed" }>

/**
 * The tracer of this process, as /proc/self/status states it: 0 for none. A process already traced (a child of a traced
 * property: a run a property starts) cannot trace its own children, since a process has one tracer, so its children are
 * observations.
 */
const TRACER = regex("^TracerPid:\\s*([0-9]+)$", "m")

/**
 * Where a socket's connection goes, as Socket.prototype.connect's arguments name it: a socket's path (`path`, or a text
 * alone), or `host:port` (an options object's, or a port and a host, `localhost` where none is named); net.connect hands
 * it its arguments normalized, as one list.
 */
const connectionTargetOf = (args: ReadonlyArray<unknown>): string => {
	const [given, also] = args
	if (isList(given)) {
		const normalized: Array<unknown> = []
		for (const one of given) {
			normalized.push(one)
		}
		return connectionTargetOf(normalized)
	}
	const first = given
	const second = also
	if (typeof first === "string") {
		return first
	}
	if (typeof first === "number") {
		return `${typeof second === "string" ? second : "localhost"}:${first}`
	}
	if (typeof first === "object" && first !== null) {
		const options: Record<string, unknown> = { ...first }
		const path = options["path"]
		if (typeof path === "string") {
			return path
		}
		const host = options["host"]
		const port = options["port"]
		return `${typeof host === "string" ? host : "localhost"}:${typeof port === "number" || typeof port === "string" ? `${port}` : ""}`
	}
	return String(first)
}

/** Where a connection goes, as its first argument names it: a path, a port, or an options object's path, host and port. */
const targetOf = (given: unknown): string => {
	if (typeof given === "object" && given !== null) {
		const options: Record<string, unknown> = { ...given }
		const part = (name: string): string => {
			const value = options[name]
			return typeof value === "string" || typeof value === "number" ? `${value}` : ""
		}
		return `${part("path")}:${part("host")}:${part("port")}`
	}
	return String(given)
}

/**
 * What an ended watched child did, off what the reader thread read of its record directory over its life
 * (runner/trace-reader.ts): the reader a worker gives the guard once its own modules have loaded (runner/child-record.ts
 * childReader).
 */
type ChildReader = Readonly<{
	outcome: (record: ChildRecord) => ChildOutcome
}>

/**
 * The sockets this process holds, as the guard knows them (guardSockets): every socket its code connected and has not
 * closed (`registered`, each by its descriptor's inode once it has one), whole while the guard has seen every
 * connection the process made, as it does from the worker's first act (guardInstalled) until a thread of a property's
 * runs (its connections are its own thread's Socket's, which no wrapper of this thread sees); else none known
 * (`unregistered`: no guard installed, or a property's thread started), the process's descriptors the one account of them.
 */
export type OwnSockets =
	| Readonly<{ kind: "registered"; inodes: ReadonlySet<string> }>
	| Readonly<{ kind: "unregistered" }>

/** A socket the guard saw connect: its descriptor's inode, none until its handle holds one (a host's name looked up first). */
type Connected = { inode: string | undefined }

/**
 * The process's guard: its window; whether the window has observed past every key; the observation made outside any
 * window, which the next window is told; how deep in Node's module loader it is; the keyable reads the process made,
 * each once, those not yet drained apart, and who made the windows' keyable reads since the last drain; the watched
 * children that have not ended, by their pid, each by the reading of its record directory so far; the reader of their records, none until a
 * worker gives it; and the threads that run a property's code beside the main thread (threadStarted), how many run now
 * and how many ever started.
 */
const guard: {
	window: Window
	seen: boolean
	pending: Observation | undefined
	loading: number
	traced: Set<string>
	undrained: Array<KeyedRead>
	by: ReadBy
	live: Map<number, () => void>
	reader: ChildReader | undefined
	readerStarted: () => void
	readerSettled: () => void
	observed: (observation: Observation, property: string) => void
	servers: Set<string>
	held: Set<string>
	runnersOwn: () => boolean
	collecting: () => CollectedActs | undefined
	recorded: (
		reads: ReadonlyArray<KeyedRead>,
		observation: Observation | undefined,
		by: string
	) => void
	sockets: Map<object, Connected> | undefined
	threads: { running: number; started: number }
} = {
	window: { kind: "closed" },
	seen: false,
	pending: undefined,
	loading: 0,
	traced: new Set(),
	undrained: [],
	by: "none",
	live: new Map(),
	reader: undefined,
	readerStarted: () => undefined,
	readerSettled: () => undefined,
	observed: () => undefined,
	servers: new Set(),
	held: new Set(),
	runnersOwn: () => false,
	collecting: () => undefined,
	recorded: () => undefined,
	sockets: undefined,
	threads: { running: 0, started: 0 }
}

/**
 * The sockets this process holds as the guard knows them (OwnSockets): each registered socket's inode, read off its
 * handle's descriptor (fstat(2)) the first time it holds one, so a guard's refresh reads the process's own sockets in
 * work bounded by its open connections, never a walk of every descriptor it holds (runner/backends.ts heldBy).
 */
export const guardSockets = (): OwnSockets => {
	const sockets = guard.sockets
	if (sockets === undefined) {
		return { kind: "unregistered" }
	}
	const inodes = new Set<string>()
	for (const [socket, connected] of sockets) {
		const handle: unknown = Reflect.get(socket, "_handle")
		const fd: unknown =
			typeof handle === "object" && handle !== null ? Reflect.get(handle, "fd") : undefined
		if (connected.inode === undefined && typeof fd === "number" && fd >= 0) {
			try {
				connected.inode = String(unwatched.fstatSync(fd).ino)
			} catch {
				connected.inode = undefined
			}
		}
		if (connected.inode !== undefined) {
			inodes.add(connected.inode)
		}
	}
	return { kind: "registered", inodes }
}

/**
 * A thread of this process's that runs a property's code beside its main thread, started now (an isolate's,
 * resources/isolate.ts, which starts it by `unwatched`'s Worker, so the guard sees none of it): what it gives is called
 * once the thread has ended. While one runs, what the process's own counters hold is not all its work: a child such a
 * thread starts opens no slot of the main thread's ledger (runner/work.ts ReapedLedger, each thread's its own), so a
 * guard that would clear a case on those counters alone reads its work instead (runner/work.ts quietSince).
 */
export const threadStarted = (): (() => void) => {
	guard.threads.running += 1
	guard.threads.started += 1
	return () => {
		guard.threads.running -= 1
	}
}

/** The threads that run a property's code beside the main thread (threadStarted): how many run now, how many ever started. */
export const guardThreads = (): Readonly<{ running: number; started: number }> => guard.threads

/**
 * Opens a property's window (its identity) or closes the window (none): each window's first observation is told, an observation
 * made outside any window since the last being the first of the window that opens next.
 */
export const guardWindow = (window: Window): void => {
	guard.window = window
	guard.seen = false
	if (window.kind === "closed" || guard.pending === undefined) {
		return
	}
	guard.seen = true
	guard.observed(guard.pending, window.property)
	guard.pending = undefined
}

/**
 * Gives the guard what tells the runner's own work from a property's (runner/infrastructure.ts inInfrastructure): an act
 * of the runner's own (a cluster's holds, leases and settles, its sessions, a worker's services built) is no property's,
 * which the toolchain digest keys.
 */
export const guardRunnerOwn = (probe: () => boolean): void => {
	guard.runnersOwn = probe
}

/**
 * Tells the guard one of the run's own servers, a member of the run's cluster (resources/cluster.ts), whose state is
 * the run's own (clones of templates its closures declare) and whose software the PostgreSQL digest states: every
 * address a client reaches it at (a socket's path, `host:port`), so a connection to it, the runner's or a property's,
 * is a keyable read of the PostgreSQL that serves it (a KeyedRead of kind `postgres`), never an observation; and every
 * path it holds, as its cluster's spec declares them (its socket directory, its owner's password file, its CA), the
 * substrate's state, which the verdict accounts for as the database it is, so a read under one, the process's or a
 * child's, is neither a keyable read nor an observation (a child connecting over the socket stats its directory, which
 * changes whenever the member starts: grizzle's exitsOnceItsScopesClose was never kept, lane TRACE, 2026-11-26).
 */
export const guardServers = (
	server: Readonly<{ addresses: ReadonlyArray<string>; holds: ReadonlyArray<string> }>
): void => {
	for (const address of server.addresses) {
		guard.servers.add(address)
	}
	for (const held of server.holds) {
		guard.held.add(held)
	}
}

/**
 * Gives the guard the reader of its children's record directories (runner/child-record.ts childOutcomeOf), and starts
 * the reader thread that reads them (runner/trace-reader.ts), as the worker readies: until then a child is no keyable act.
 */
export const guardChildren = (reader: ChildReader): void => {
	guard.reader = reader
	guard.readerStarted()
}

/**
 * Waits until the reader thread guardChildren started has stated its task, or failed to (runner/trace-reader.ts ready,
 * whose failure a watched child's reading reports), so the thread's start, a Node environment of its own booted on a
 * thread of the worker's, 7 to 10 ms of CPU, is spent before any need opens. Started and left to boot beside the
 * worker's readying, it ran on into the first group of needs a fresh worker opened, whose judge counts every thread's
 * CPU but the runtime's: at toolchain cc7ac44 each of 3 replays of calls.test.ts aPropertyCountsCallsOnWorkersThatCountThem
 * failed, @bjornpagen/testing/calls callCounting's open (budget 1 ms) judged at 3.3 to 7.7 ms, 7.0 to 9.7 ms of it
 * on that thread (lane S-RUNNER3, 2026-12-09).
 */
export const guardChildrenSettled = (): void => {
	guard.readerSettled()
}

/**
 * What a piece of a property's work read and observed while it ran (runner/collected.ts collectedOf: a database
 * template's build, resources/template.ts): every keyable read its process made, or a child it started then made, each
 * as the guard keys it and whether or not the process had made it before; and its first observation past every key.
 */
export type CollectedActs = { readonly reads: Array<KeyedRead>; observed: Observation | undefined }

/**
 * Gives the guard what tells it the collection the running fiber's acts go to, beside its window (runner/collected.ts
 * collectingNow): none outside one. A child's acts go to the collection its start was made in.
 */
export const guardCollecting = (probe: () => CollectedActs | undefined): void => {
	guard.collecting = probe
}

/**
 * Makes `reads` and `observation` acts of the property now running, as if its process had made them, `by` naming who
 * made them in a report: what a database template's build read and observed, given to every opener of the template
 * that did not build it (resources/template.ts), so a verdict that rests on what the template holds rests on what its
 * build read; what an isolate's thread did in one of the property's steps (resources/isolate.ts), its own guard's acts.
 * Nothing where no guard is installed, or where the runner's own work makes them.
 */
export const guardRecorded = (
	reads: ReadonlyArray<KeyedRead>,
	observation: Observation | undefined,
	by: string
): void => {
	guard.recorded(reads, observation, by)
}

/**
 * Who made a window's keyable reads, the widest reader first: a child the window started under strace (`children`),
 * the process itself (`process`), or no one (`none`). A property's windows' widest reader is its conduct (runner/run.ts
 * Conduct), which places it among workers of its kind.
 */
export type ReadBy = "none" | "process" | "children"

/** The wider of two readers (ReadBy). */
export const widerOf = (left: ReadBy, right: ReadBy): ReadBy =>
	left === "children" || right === "children"
		? "children"
		: left === "process" || right === "process"
			? "process"
			: "none"

/**
 * What a drain gives: the keyable reads (KeyedRead) the process made since the last drain, each read once over the
 * process's life, and who made the windows' keyable reads since then (ReadBy), each counted whether or not it read
 * anew.
 */
export type Drained = Readonly<{ reads: ReadonlyArray<KeyedRead>; by: ReadBy }>

/**
 * The process's reads since the last drain (Drained): what a worker sends its parent with each readying and unit it
 * answers (runner/worker.ts). Each live child's record directory is read first, its record (a Node child's) and each
 * trace (a child strace traces, or one a Node child's recorder started under it) up to its last line that has ended, so
 * what a child that outlives its unit (a worker's own, started once and kept: a compiler's server) read so far is this
 * drain's, keyed, whether it is Node or not.
 */
export const guardDrain = (): Drained => {
	let failure: Error | undefined
	for (const drainedSoFar of guard.live.values()) {
		try {
			drainedSoFar()
		} catch (error) {
			failure = failure ?? (Error.isError(error) ? error : new Error(String(error)))
		}
	}
	if (failure !== undefined) {
		throw failure
	}
	const drained: Drained = { reads: guard.undrained, by: guard.by }
	guard.undrained = []
	guard.by = "none"
	return drained
}

/**
 * Installs this process's guard (the module's doc): wraps node:fs's reading and making calls, node:fs/promises',
 * node:child_process's, node:net's and node:tls's connections, fetch and worker_threads' Worker, and brackets Node's
 * module loader so its reads are no observation; `observed` is told each window's first observation past every key and
 * the property whose window it is. A file's bytes read, a directory listed or a path probed in a window is a keyable read
 * (KeyedRead), drained by guardDrain; a child a window starts is watched when the guard has its reader (a Node child
 * under its own recorder, runner/recorder.ts, any other under strace, runner/strace.ts), its reads keyable as the
 * process's own, and is an observation otherwise. Called once, as a worker's first act (runner/worker-entry.ts).
 */
export const guardInstalled = (
	observed: (observation: Observation, property: string) => void
): void => {
	guard.observed = observed
	const ownDirectories = new Set<string>()
	const ownFiles = new Set<string>()
	const path = process.getBuiltinModule("node:path")
	const fs = process.getBuiltinModule("node:fs")
	const original = {
		readFileSync: fs.readFileSync,
		readdirSync: fs.readdirSync,
		mkdtempSync: fs.mkdtempSync,
		mkdirSync: fs.mkdirSync,
		openSync: fs.openSync,
		closeSync: fs.closeSync,
		rmSync: fs.rmSync,
		existsSync: fs.existsSync,
		statSync: fs.statSync,
		readlinkSync: fs.readlinkSync,
		accessSync: fs.accessSync,
		realpathNative: fs.realpathSync.native,
		fstatSync: fs.fstatSync,
		readSync: fs.readSync
	}
	/** A call of the guard's own that may fail, its failure `failed`. */
	const failing = <A>(call: () => A): A | "failed" => {
		try {
			return call()
		} catch {
			return "failed"
		}
	}
	/**
	 * Whether this process can watch its children: no tracer traces it and no recorder records it (a process has one
	 * tracer, and a recorded process's recorder watches every child it starts itself, runner/recorder.ts).
	 */
	const status = failing(() => original.readFileSync("/proc/self/status", "utf8"))
	const tracer = status === "failed" ? null : TRACER.exec(status)
	const watches = (tracer === null || tracer[1] === "0") && !recorded()
	/** What stands at a path as execvp(3) would run it (intercept.ts Found). */
	const executable = (file: string) => executableStatus(original, file)
	const strace = executable(STRACE) === "runs" ? STRACE : undefined
	/** The reader of the watched children's record directories, its thread started at the first (runner/trace-reader.ts). */
	const traces = traceReaderOf(unwatched.Worker, unwatched.existsSync)
	guard.readerStarted = () => {
		if (watches) {
			traces.start()
		}
	}
	guard.readerSettled = () => {
		if (watches) {
			traces.ready()
		}
	}
	/** This process's own Node, by its real path: a child running it is a Node child, which records its own reads. */
	const node = failing(() => original.realpathNative(process.execPath))
	/** Whether a path is the process's own data (under what it made) or the substrate's (under what a server holds). */
	const isOwn = (file: string): boolean => {
		let at = file
		for (;;) {
			if (ownFiles.has(at) || ownDirectories.has(at) || guard.held.has(at)) {
				return true
			}
			const up = path.dirname(at)
			if (up === at) {
				return false
			}
			at = up
		}
	}
	/**
	 * The context of a call whose own implementation is one act, though it calls node:fs's wrapped functions again: the
	 * callback form of realpath, which walks its path with lstat, stat and readlink. Each of its inner calls is the act's,
	 * none of them a property's; the callback it answers runs outside it, so what the caller does there is watched.
	 */
	const within = new (process.getBuiltinModule("node:async_hooks").AsyncLocalStorage)<true>()
	/** Runs a call inside `within`: its inner calls are its own act's. */
	const inside: Runs = (apply) => within.run(true, apply)
	/** Whether an act now is a property's: outside Node's module loader, a composite call's inside and the runner's own work. */
	const acting = (): boolean =>
		guard.loading === 0 && within.getStore() !== true && !guard.runnersOwn()
	/** Whether an act now is a property's (acting), in its window. */
	const watching = (): boolean => guard.window.kind === "open" && acting()
	/**
	 * A property's act past every key: the window's first is told with its property; one outside any window (a worker's
	 * start, a property's work that outlives its window) is told as the next window's first.
	 */
	const saw = (observation: Observation): void => {
		if (!acting()) {
			return
		}
		told(observation, guard.collecting())
	}
	/**
	 * An act past every key the property made, told to the collection `into` it goes to (if any) and to its window, as
	 * saw tells it: what a watched child's outcome observed, told once the child has ended.
	 */
	const told = (observation: Observation, into: CollectedActs | undefined): void => {
		if (into !== undefined && into.observed === undefined) {
			into.observed = observation
		}
		if (guard.window.kind === "closed") {
			guard.pending = guard.pending ?? observation
			return
		}
		if (!guard.seen) {
			guard.seen = true
			observed(observation, guard.window.property)
		}
	}
	const made = (file: string | undefined, directory: boolean): void => {
		if (file !== undefined) {
			;(directory ? ownDirectories : ownFiles).add(file)
		}
	}
	/**
	 * A read of `file` a property made: nothing where the file is the process's own or a run's server holds it
	 * (isOwn); an observation where the file is the machine's live state; else a keyable read (kept), told once the
	 * call has answered.
	 */
	const reading = (file: string, call: string): "kept" | "none" => {
		if (isOwn(file)) {
			return "none"
		}
		if (isLive(file)) {
			saw({ kind: "read", call, path: file })
			return "none"
		}
		return "kept"
	}
	/**
	 * A keyable read the property made, with what it found (`read`), told to the collection `into` its act went to (if
	 * any), kept once over the process's life (readKeyOf: a path found both ways is kept both ways).
	 */
	const traced = (read: KeyedRead, into: CollectedActs | undefined): void => {
		into?.reads.push(read)
		if (guard.window.kind === "open") {
			guard.by = widerOf(guard.by, "process")
		}
		const key = readKeyOf(read)
		if (!guard.traced.has(key)) {
			guard.traced.add(key)
			guard.undrained.push(read)
		}
	}
	/**
	 * A call of node:fs named `name` (its FS_ACTS name) reading `kind` of its path, its arguments `args`: a keyable read
	 * told with what the call found there (intercept.ts outcomeOf) once it has answered, to the collection its call was
	 * made in; nothing where the act is no property's or the call names no path.
	 */
	const readOf =
		(name: string, readBy: (file: string, answer: Answer) => KeyedRead) =>
		(call: string, args: Array<unknown>): After => {
			const read = pathOf(args[0])
			if (!acting() || read === undefined || reading(read, call) === "none") {
				return undefined
			}
			const into = guard.collecting()
			return answering(name, args, (answer) => {
				traced(readBy(read, answer), into)
			})
		}
	/**
	 * A read of `kind` of its path, with what the call named `name` found there (intercept.ts outcomeOf) and, where it
	 * found something, what stands there as it answered (intercept.ts contentReadOf).
	 */
	const contentOf = (kind: ContentKind, name: string) =>
		readOf(name, (file, answer) => contentReadOf(original, kind, file, outcomeOf(name, answer)))
	/** A call that reads what no key holds (a status, a watch, a glob's walk): an observation of its path. */
	const unkeyable = (call: string, given: unknown): After => {
		const read = pathOf(given)
		if (acting() && read !== undefined && !isOwn(read)) {
			saw({ kind: "read", call, path: read })
		}
		return undefined
	}
	const actOf =
		(name: string, call: string, act: Act) =>
		(args: Array<unknown>): After => {
			switch (act) {
				case "reads":
					return contentOf("file", name)(call, args)
				case "lists":
					return contentOf("directory", name)(call, args)
				case "probes":
					return readOf(name, (file, answer) => ({
						kind: "presence",
						path: file,
						outcome: presenceOf(name, answer)
					}))(call, args)
				case "resolves": {
					const last = args.length - 1
					const callback = args[last]
					if (isCallable(callback)) {
						args[last] = function (this: unknown, ...answered: Array<unknown>): unknown {
							return within.exit(() => Reflect.apply(callback, this, answered))
						}
					}
					return contentOf("resolution", name)(call, args)
				}
				case "readsLink":
					return contentOf("link", name)(call, args)
				case "inspects":
				case "watches":
				case "globs":
					return unkeyable(call, args[0])
				case "opens":
					if (writes(args[1])) {
						made(pathOf(args[0]), false)
						return undefined
					}
					return contentOf("file", name)(call, args)
				case "temporary":
					return answering(name, args, (answer) => {
						if (answer.kind === "gave") {
							made(pathOf(answer.value), true)
						}
					})
				case "makesDirectory":
					made(pathOf(args[0]), true)
					return undefined
				case "makes":
					made(pathOf(args[0]), false)
					return undefined
				case "links":
				case "moves":
					made(pathOf(args[1]), false)
					return undefined
				case "copies": {
					const source = pathOf(args[0])
					if (acting() && source !== undefined && reading(source, call) === "kept") {
						traced(contentReadOf(original, "file", source, "present"), guard.collecting())
					}
					made(pathOf(args[1]), name === "cp")
					return undefined
				}
			}
		}
	const fsHost: Record<string, unknown> = fs
	const promisesHost: Record<string, unknown> = fs.promises
	for (const [name, act] of FS_ACTS) {
		const runs = act === "resolves" ? inside : asIs
		for (const call of [name, `${name}Sync`]) {
			wrapped(fsHost, call, actOf(name, call, act), runs)
			const host: unknown = fsHost[call]
			if (isCallable(host)) {
				wrapped(host, "native", actOf(name, `${call}.native`, act), runs)
			}
		}
		wrapped(promisesHost, name, actOf(name, `promises.${name}`, act), runs)
	}
	/**
	 * What a watched child is to the process: its record directory read so far at each drain while it runs (`drained`),
	 * and once it has ended, read on to its end and gone (`ended`, the reader thread's whole-life reading of it, never a
	 * whole file), its acts the process's own (its makings the process's own data,
	 * its reads keyable reads, its first observation told), or gone unread where it never started (`dropped`).
	 */
	type Watch = Readonly<{
		drained: () => void
		ended: () => void
		dropped: () => void
	}>
	/**
	 * A child about to start for the open window, its call's arguments made over in place to watch it: a Node child
	 * (its command, found as execvp(3) finds it, is this process's own Node) under its own recorder, any other under
	 * strace, each writing to a record directory of its own; none where the guard does not watch it (no reader, no
	 * window, a process that cannot watch its children, a child run through a shell, or no strace for a child not Node),
	 * whose start is then an observation of the window.
	 */
	const watched = (call: string, args: Array<unknown>): Watch | undefined => {
		const start = startOf(args)
		if (!watching()) {
			saw({ kind: "child", call, command: start.command })
			return undefined
		}
		const reader = guard.reader
		if (!watches || reader === undefined || throughShell(start.options)) {
			saw({ kind: "child", call, command: start.command })
			return undefined
		}
		let runs: string | undefined
		for (const one of lookedFor(
			start.command,
			searchPathOf(start.options, process.env),
			cwdOf(start.options),
			executable
		)) {
			runs = one.found === "runs" ? one.path : runs
		}
		const isNode =
			runs !== undefined &&
			node !== "failed" &&
			failing(() => original.realpathNative(runs)) === node
		if (!isNode && strace === undefined) {
			saw({ kind: "child", call, command: start.command })
			return undefined
		}
		const ready = traces.ready()
		if (ready.kind === "failed") {
			saw({ kind: "child", call, command: `${start.command} (${ready.why})` })
			return undefined
		}
		const into = guard.collecting()
		original.mkdirSync(ready.root, { recursive: true })
		const directory = original.mkdtempSync(
			path.join(ready.root, `${CHILD_PREFIX}${String(process.pid)}-`)
		)
		const by = `${call} ${start.command}`
		traces.watch(directory, by)
		const record = path.join(directory, RECORD_FILE)
		const sink = isNode ? original.openSync(record, "a") : undefined
		if (sink === undefined) {
			restarted(args, {
				command: STRACE,
				args: [
					...STRACE_PREFIX,
					path.join(directory, traceFileOf(process.pid, 0, 0)),
					"--",
					start.command,
					...start.args
				],
				options: start.options
			})
		} else if (!takesStreams(call)) {
			const launched = recordLaunchOf(record, start.command, [
				...recorderArguments(directory, { fd: LAUNCHED_RECORD, file: recordFileOf(sink) }),
				...start.args
			])
			restarted(args, { ...launched, options: start.options })
		} else {
			const streamed = withStream(start.options, sink, "spawn")
			restarted(args, {
				command: start.command,
				args: [
					...recorderArguments(directory, { fd: streamed.at, file: recordFileOf(sink) }),
					...start.args
				],
				options: streamed.options
			})
			args[2] = streamed.options
		}
		const closed = () => {
			if (sink !== undefined) {
				original.closeSync(sink)
			}
		}
		/**
		 * A child's acts the process's own: its makings the process's own data, its reads keyable reads (those not of the
		 * process's own data), and its first observation told.
		 */
		const applied = (acts: ChildOutcome["acts"], observation: Observation | undefined): void => {
			for (const one of acts.made) {
				made(one.path, one.directory)
			}
			for (const one of acts.reads) {
				if (reading(one.path, by) === "kept") {
					traced(one, into)
				}
			}
			if (observation !== undefined) {
				told(observation, into)
			}
		}
		/**
		 * The reader thread's reading of the child's record directory now (runner/trace-reading.ts Reading): what its files
		 * held since the last reading, past which the reader read on; a file past its bound (TraceBound) or the reader's
		 * failure thrown, its child's tree killed, once `finished` with the directory. At the child's end the thread removes
		 * the directory, once nothing its tree left behind writes there.
		 */
		const readNow = (ending: boolean, finished: () => void) => {
			const now = traces.read(directory, ending)
			if (now.kind === "failed") {
				finished()
				throw new Error(
					`the trace reader failed reading ${directory}, of \`${by}\`: ${now.message}`
				)
			}
			if (now.bound !== undefined) {
				finished()
				throw new Error(traceBoundText(now.bound))
			}
			return now
		}
		return {
			drained: () => {
				const now = readNow(false, () => undefined)
				applied(now.acts, now.observation)
			},
			ended: () => {
				const now = readNow(true, closed)
				const read = now.ended ?? { lines: [], traces: [] }
				const outcome = reader.outcome({ node: isNode, lines: read.lines, traces: read.traces })
				closed()
				if (isNode && runs !== undefined && reading(runs, by) === "kept") {
					traced(contentReadOf(original, "file", runs, "present"), into)
				}
				applied(outcome.acts, outcome.observation)
				guard.by = "children"
			},
			dropped: () => {
				traces.forget(directory)
				closed()
				original.rmSync(directory, { recursive: true, force: true })
			}
		}
	}
	const childHost: Record<string, unknown> = process.getBuiltinModule("node:child_process")
	/**
	 * Ends a watched child's watch once it exits, whatever window is open then: its record directory was read at every
	 * drain while it ran (guardDrain), so the rest of its reads are the next drain's.
	 */
	const followed = (child: unknown, watch: Watch): void => {
		if (
			typeof child !== "object" ||
			child === null ||
			!("once" in child) ||
			!isCallable(child.once)
		) {
			watch.dropped()
			return
		}
		if (!("pid" in child) || typeof child.pid !== "number") {
			watch.dropped()
			return
		}
		const pid = child.pid
		guard.live.set(pid, watch.drained)
		child.once("exit", () => {
			guard.live.delete(pid)
			watch.ended()
		})
	}
	for (const call of ["spawn", "execFile"] as const) {
		wrapped(
			childHost,
			call,
			(args) => {
				const watch = watched(call, args)
				return watch === undefined
					? undefined
					: (answer) => {
							if (answer.kind === "gave") {
								followed(answer.value, watch)
							} else {
								watch.dropped()
							}
							return answer
						}
			},
			asIs
		)
	}
	for (const call of ["spawnSync", "execFileSync"] as const) {
		wrapped(
			childHost,
			call,
			(args) => {
				const watch = watched(call, args)
				return watch === undefined
					? undefined
					: (answer) => {
							watch.ended()
							return answer
						}
			},
			asIs
		)
	}
	for (const call of ["exec", "execSync", "fork"] as const) {
		wrapped(
			childHost,
			call,
			(args) => {
				saw({ kind: "child", call, command: String(args[0]) })
				return undefined
			},
			asIs
		)
	}
	/**
	 * A socket's connection, however it is reached (net.connect, net.createConnection, tls.connect, a client's own
	 * Socket, fetch's), by its first arguments: to one of the run's own servers (guardServers), a keyable read of the
	 * PostgreSQL that serves it, the runner's or a property's alike; to a socket under the process's own data (isOwn: a
	 * directory it made), nothing, the server there being one its own children started (a compiler's API server listening
	 * where the process told it), whose reads the guard keys as it keys theirs; to anything else, an observation. Every socket that
	 * connects, whoever's, is registered as the process's own (guardSockets) until it closes: connect answers its
	 * socket.
	 */
	const sockets = new Map<object, Connected>()
	guard.sockets = sockets
	const Socket = process.getBuiltinModule("node:net").Socket
	const registered = (answer: Answer): Answer => {
		const socket = answer.kind === "gave" ? answer.value : undefined
		if (!(socket instanceof Socket)) {
			return answer
		}
		const known = sockets.get(socket)
		if (known === undefined) {
			sockets.set(socket, { inode: undefined })
			socket.once("close", () => {
				sockets.delete(socket)
			})
		} else {
			known.inode = undefined
		}
		return answer
	}
	wrapped(
		Socket.prototype,
		"connect",
		(args) => {
			const target = connectionTargetOf(args)
			if (guard.loading === 0 && guard.servers.has(target)) {
				traced({ kind: "postgres", path: "", outcome: "present" }, guard.collecting())
				return registered
			}
			if (isOwn(target)) {
				return registered
			}
			saw({ kind: "network", call: "connect", target })
			return registered
		},
		asIs
	)
	const globalHost: Record<string, unknown> = globalThis
	wrapped(
		globalHost,
		"fetch",
		(args) => {
			saw({ kind: "network", call: "fetch", target: targetOf(args[0]) })
			return undefined
		},
		asIs
	)
	const threads = process.getBuiltinModule("node:worker_threads")
	const Original = threads.Worker
	const threadsHost: Record<string, unknown> = threads
	threadsHost["Worker"] = class extends Original {
		constructor(filename: string | URL, options: WorkerOptions | undefined) {
			saw({ kind: "thread", entry: String(filename) })
			guard.sockets = undefined
			super(filename, options)
		}
	}
	guard.recorded = (reads, observation, by) => {
		if (!acting()) {
			return
		}
		for (const read of reads) {
			if (read.kind === "postgres" || reading(read.path, by) === "kept") {
				traced(read, guard.collecting())
			}
		}
		if (observation !== undefined) {
			saw(observation)
		}
	}
	registerHooks({
		resolve: (specifier, context, nextResolve) => {
			guard.loading += 1
			try {
				return nextResolve(specifier, context)
			} finally {
				guard.loading -= 1
			}
		},
		load: (url, context, nextLoad) => {
			guard.loading += 1
			try {
				return nextLoad(url, context)
			} finally {
				guard.loading -= 1
			}
		}
	})
	syncBuiltinESMExports()
}
