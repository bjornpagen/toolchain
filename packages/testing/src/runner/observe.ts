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
 * accounts for. Each act has one owner (ActOwner), decided as it is made:
 *
 * - the property, for an act in its window (a unit of it, from its readying to its last case and its stopped cases'
 *   cleanups, or its first evaluation run again at its retire: guardWindow) outside its module's import and outside
 *   a need's open, and for every act of a child it started so, whenever the child's record is read: a child's exit
 *   read while another property's window is open is still its starter's;
 * - the need, for an act made in its open (the fiber its open runs on and every fiber that one forks, guardOpening)
 *   and for every act of a child started there, for as long as the process holds the need: every property that holds
 *   the need on the process takes the need's acts so far each time it answers (runner/pool.ts answeredOn), as every
 *   opener of a database template takes its build's;
 * - the process, for what has no better owner: an act made while a test module is imported (guardImporting), since
 *   every property of the module rests on what its top level read; an act outside any window (the worker's start,
 *   its runner config's modules evaluated, a need's release); and an act no fiber made (a callback of Node's, a
 *   promise's continuation) while a need's open is in flight, which may be that open's. Its keyable reads join every
 *   later trace of the worker, and its observation leaves every property the worker answers after unclean.
 *
 * The guard is installed as a worker's first act once its resolutions are (runner/worker-entry.ts),
 * after only its coverage's modules, its resolutions' and its own (the runner's and Effect's) load, so every module of
 * the process takes the wrapped functions, whenever it reads them; the runner's own acts in a
 * window are no property's: its modules use Node's functions as they were before the guard (unwatched: live.ts's
 * watchdog thread, runner/work.ts's and usage.ts's reads of /proc, live.ts processWorkNow's of a child's tree among them, resources/scratch.ts's remover), and the toolchain
 * digest keys them, as are the acts of a fiber doing the runner's own work (runner/infrastructure.ts: a worker's
 * services built, a cluster's members held, brought up and settled, its sessions opened), which the worker tells the
 * guard of (guardRunnerOwn). A connection to a loopback port the process's own server listens at, or one it was told is its own
 * (guardOwnPort: a run's browser, a case's server), is nothing, and to any other an observation. A connection to one of the run's own servers (guardServers: its cluster's members) is a
 * keyable read of the PostgreSQL that serves it, the runner's or a property's alike, never an observation: the server's
 * state is the run's own, clones of templates its closures declare.
 *
 * A property's trace is then its own reads, its needs' and the process's, and it is unclean by its own observation, a
 * need's it holds or the process's (runner/pool.ts Observed): what one property reads or observes in its cases is no
 * other's, whichever properties share its worker. Until 2026-12-26 every act was the process's for the rest of its
 * life, which covered a value a module computes from a read made in one property's case and keeps for another's (a
 * lazy module-level memo, a module first loaded in a case); that is now assumed absent, below. A child's stat is keyed by what it names (the path's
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
 * anything, and a value a module, a library or a need's value computes from what one property's case read and keeps
 * for another property's case: a lazy module-level memo, an in-process cache, a state a need's value fills at its
 * first use, a module first loaded in one property's case whose top level reads a file, which Node keeps loaded. The
 * second property's trace lacks the read. Repositories under this toolchain's lint hold no module state
 * (devtools/no-module-state) and load no module in a case (devtools/no-dynamic-imports); a third-party library could
 * do either. And the checkout's absolute path, which a key cannot hold without ending every reuse across checkouts.
 * Properties draw their randomness from their tapes, results leave the database in canonical order, tests
 * move their clocks, and verdicts do not depend on the machine's load or which properties shared their worker: the
 * runner already schedules any unit on any worker.
 */

/** What a process observed past its verdict's key, the first time: what it did, and on what. */
export type Observation =
	| Readonly<{ kind: "read"; call: string; path: string }>
	| Readonly<{ kind: "child"; call: string; command: string }>
	| Readonly<{ kind: "network"; call: string; target: string }>
	| Readonly<{ kind: "thread"; entry: string }>

/**
 * @formatConstant unix(7): an address in Linux's abstract socket namespace is one whose first byte is NUL, the bytes
 * after it its name. A path on disk and a host with its port hold no NUL.
 */
const ABSTRACT = regex("^\0(?<name>.*)$", "s")

/**
 * A connection's target as a line of a report shows it: a name in Linux's abstract socket namespace with `@` for its
 * NUL byte, as ss(8) and /proc/net/unix show it; any other as it is. A NUL in a line makes the whole log of a run a
 * binary file to grep, which then prints none of its lines, a `FAILED` among them (lane STARTER, 2026-12-26: the
 * first property to connect to an abstract socket, pg/settle.fixtures.ts drawerLives, and a gate's log read as
 * holding no failure).
 */
const shownTarget = (target: string): string => {
	const name = ABSTRACT.exec(target)?.groups.name
	return name === undefined ? target : `@${name}`
}

/** An observation as a line of a report. */
export const observationText = (observation: Observation): string => {
	switch (observation.kind) {
		case "read":
			return `it read ${observation.path} (${observation.call})`
		case "child":
			return `it started a child process, ${observation.command} (${observation.call})`
		case "network":
			return `it opened a connection to ${shownTarget(observation.target)} (${observation.call})`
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
 * Who owns an act (the module's doc): the property whose window it was made in, by its identity; the need whose open
 * made it, by its key; or the process itself.
 */
export type ActOwner =
	| Readonly<{ kind: "property"; property: string }>
	| Readonly<{ kind: "need"; need: string }>
	| Readonly<{ kind: "worker" }>

/** An owner as the key the guard keeps its acts under. */
const ownerKeyOf = (owner: ActOwner): string => {
	switch (owner.kind) {
		case "property":
			return `property ${owner.property}`
		case "need":
			return `need ${owner.need}`
		case "worker":
			return "worker"
	}
}

/**
 * What runs now, as a worker tells the guard (guardOpening, runner/collected.ts openingNow): a fiber in a need's open,
 * by the need's key; a fiber in none (`none`); or no fiber at all (`outside`: a callback of Node's, a promise's
 * continuation).
 */
export type OpeningNow = Readonly<{ need: string }> | "none" | "outside"

/** The keyable reads one owner made since the last drain, each once (readKeyOf), in the order it made them. */
type OwnedReads = {
	readonly owner: ActOwner
	readonly reads: Array<KeyedRead>
	readonly keys: Set<string>
}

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

/** A loopback connection's target (connectionTargetOf), by its port; every name under `localhost` is loopback (RFC 6761). */
const LOOPBACK = regex(
	"^(?:localhost|[^:/]+\\.localhost|127\\.0\\.0\\.1|::1|\\[::1\\]):(?<port>[0-9]+)$"
)

/** A fetch's target as a connection's (connectionTargetOf), where its first argument names a URL: its host and port. */
const fetchedFrom = (given: unknown): string => {
	const address =
		typeof given === "object" && given !== null && "url" in given
			? String(given.url)
			: String(given)
	const url = URL.parse(address)
	return url === null ? address : `${url.hostname}:${url.port}`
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
 * The process's guard: its window; whether a test module is being imported in it (guardImporting); who has been told
 * an observation (told: an owner by its key, once the process's life, and a property one was made for, by its own,
 * once each of its windows); how deep in Node's module loader it is; the keyable reads the process made since the last
 * drain, by their owner, each once an owner, and who made the windows' keyable reads since then; what tells a need's
 * open from the rest (guardOpening) and how many opens are in flight; the watched children that have not ended, by
 * their pid, each by the reading of its record directory so far; the reader of their records, none until a worker
 * gives it; and the threads that run a property's code beside the main thread (threadStarted), how many run now and
 * how many ever started.
 */
const guard: {
	window: Window
	importing: boolean
	told: Set<string>
	loading: number
	owned: Map<string, OwnedReads>
	by: ReadBy
	opening: () => OpeningNow
	opens: number
	live: Map<number, () => void>
	reader: ChildReader | undefined
	readerStarted: () => void
	observed: (observation: Observation, owner: ActOwner, made: string | undefined) => void
	servers: Set<string>
	ports: Map<number, number>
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
	importing: false,
	told: new Set(),
	loading: 0,
	owned: new Map(),
	by: "none",
	opening: () => "none",
	opens: 0,
	live: new Map(),
	reader: undefined,
	readerStarted: () => undefined,
	observed: () => undefined,
	servers: new Set(),
	ports: new Map(),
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
 * Opens a property's window (its identity) or closes the window (none): the first observation made for a property in
 * each of its windows is told, so a window that opens forgets its property was told one.
 */
export const guardWindow = (window: Window): void => {
	guard.window = window
	if (window.kind === "open") {
		guard.told.delete(ownerKeyOf({ kind: "property", property: window.property }))
	}
}

/**
 * Tells the guard a test module's import begins (`true`) or has ended (`false`), in the window of the property a
 * worker readies (runner/worker.ts ready): what the module's top level and the modules it loads do as they are
 * evaluated is the process's, every later property's of the worker, never the readied property's alone, since each
 * property of the module, and of every module that shares one of those, rests on it.
 */
export const guardImporting = (importing: boolean): void => {
	guard.importing = importing
}

/**
 * Gives the guard what tells a need's open from the rest of the process's work (runner/collected.ts openingNow): the
 * need whose open the running fiber is in, none, or that no fiber runs.
 */
export const guardOpening = (probe: () => OpeningNow): void => {
	guard.opening = probe
}

/**
 * A need's open, begun now (runner/case.ts needCacheOf): what it gives is called once the open has ended. While one is
 * in flight, an act no fiber made may be its own, so it is the process's (the module's doc).
 */
export const openBegun = (): (() => void) => {
	guard.opens += 1
	return () => {
		guard.opens -= 1
	}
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
 * Tells the guard a loopback port something the property's own work or its run's needs started listens at (a browser, a
 * case's server in a child process), until the act given back is called: a connection to it, or a fetch from it, is no
 * act of its own, since what serves it is the run's, whose reads the guard keys as it keys theirs. A server this process
 * itself listens with is its own without being told (guardInstalled).
 */
export const guardOwnPort = (port: number): (() => void) => {
	guard.ports.set(port, (guard.ports.get(port) ?? 0) + 1)
	return () => {
		const left = (guard.ports.get(port) ?? 1) - 1
		if (left === 0) {
			guard.ports.delete(port)
		} else {
			guard.ports.set(port, left)
		}
	}
}

/**
 * Gives the guard the reader of its children's record directories (runner/child-record.ts childOutcomeOf), and starts
 * the reader thread that reads them (runner/trace-reader.ts), as the worker readies: until then a child is no keyable act.
 * The thread, a Node environment of its own, 7 to 10 ms of CPU to boot, boots beside the worker's readying and is
 * waited for where it is first needed, as a child is first watched (trace-reader.ts ready). Its boot is no group of
 * needs' work wherever it falls: a group is charged its opens' own fibers and the threads started since it began
 * (runner/work.ts chargedLeg), and this thread started before any.
 */
export const guardChildren = (reader: ChildReader): void => {
	guard.reader = reader
	guard.readerStarted()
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

/** The keyable reads one owner made since the last drain (Drained `owned`), each once, in the order it made them. */
type Owned = Readonly<{ owner: ActOwner; reads: ReadonlyArray<KeyedRead> }>

/**
 * What a drain gives: the keyable reads (KeyedRead) the process made since the last drain, by their owner (`owned`,
 * each read once an owner a drain: a read two properties make is each one's) and all of them together (`reads`, what
 * a process with one window at a time and no need, a module's load or an isolate's thread, takes whole); and who made
 * the windows' keyable reads since then (ReadBy), each counted whether or not it read anew.
 */
type Drained = Readonly<{
	reads: ReadonlyArray<KeyedRead>
	owned: ReadonlyArray<Owned>
	by: ReadBy
}>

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
	const owned: Array<Owned> = []
	const reads: Array<KeyedRead> = []
	for (const one of guard.owned.values()) {
		owned.push({ owner: one.owner, reads: one.reads })
		for (const read of one.reads) {
			reads.push(read)
		}
	}
	const drained: Drained = { reads, owned, by: guard.by }
	guard.owned = new Map()
	guard.by = "none"
	return drained
}

/**
 * Installs this process's guard (the module's doc): wraps node:fs's reading and making calls, node:fs/promises',
 * node:child_process's, node:net's and node:tls's connections, fetch and worker_threads' Worker, and brackets Node's
 * module loader so its reads are no observation; `observed` is told an observation past every key with its owner
 * (ActOwner) and the property it was made for (`made`: its owner where a property owns it, else the property whose
 * window was open, none outside any), the first of each owner and the first made for a property in each of its
 * windows. A file's bytes read, a directory listed or a path probed is a keyable read (KeyedRead), its owner's,
 * drained by guardDrain; a child a window starts is watched when the guard has its reader (a Node child under its own
 * recorder, runner/recorder.ts, any other under strace, runner/strace.ts), its reads keyable as the process's own and
 * its starter's owner's, and is an observation otherwise. Called once, as a worker's first act
 * (runner/worker-entry.ts).
 */
export const guardInstalled = (
	observed: (observation: Observation, owner: ActOwner, made: string | undefined) => void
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
	 * Who owns an act made now (ActOwner, the module's doc): the need whose open the running fiber is in; the process,
	 * where no fiber runs while a need's open is in flight, where a test module is being imported, or where no window
	 * is open; else the open window's property.
	 */
	const ownerNow = (): ActOwner => {
		const opening = guard.opening()
		if (typeof opening === "object") {
			return { kind: "need", need: opening.need }
		}
		if (opening === "outside" && guard.opens > 0) {
			return { kind: "worker" }
		}
		return guard.window.kind === "open" && !guard.importing
			? { kind: "property", property: guard.window.property }
			: { kind: "worker" }
	}
	/** An act past every key made now, its owner whoever owns an act now (ownerNow); nothing where it is no property's. */
	const saw = (observation: Observation): void => {
		if (!acting()) {
			return
		}
		told(observation, guard.collecting(), ownerNow())
	}
	/**
	 * An act past every key `owner` made, told to the collection `into` it goes to (if any) and to the process's parent
	 * (guardInstalled `observed`) with the property it was made for: its owner where a property owns it (a child's
	 * observation is its starter's whatever window is open as its record is read), else the property whose window is
	 * open, none outside any. The first of each owner is told, and the first made for a property in each of its
	 * windows.
	 */
	const told = (
		observation: Observation,
		into: CollectedActs | undefined,
		owner: ActOwner
	): void => {
		if (into !== undefined && into.observed === undefined) {
			into.observed = observation
		}
		const made =
			owner.kind === "property"
				? owner.property
				: guard.window.kind === "open"
					? guard.window.property
					: undefined
		const owning = ownerKeyOf(owner)
		const making = made === undefined ? owning : ownerKeyOf({ kind: "property", property: made })
		if (guard.told.has(owning) && guard.told.has(making)) {
			return
		}
		guard.told.add(owning)
		guard.told.add(making)
		observed(observation, owner, made)
	}
	const made = (file: string | undefined, directory: boolean): void => {
		if (file !== undefined) {
			;(directory ? ownDirectories : ownFiles).add(file)
		}
	}
	/**
	 * A read of `file` a property made: nothing where the file is the process's own or a run's server holds it
	 * (isOwn); an observation where the file is the machine's live state, which `seen` is told; else a keyable read
	 * (kept), told once the call has answered.
	 */
	const reading = (
		file: string,
		call: string,
		seen: (observation: Observation) => void
	): "kept" | "none" => {
		if (isOwn(file)) {
			return "none"
		}
		if (isLive(file)) {
			seen({ kind: "read", call, path: file })
			return "none"
		}
		return "kept"
	}
	/**
	 * A keyable read `owner` made, with what it found (`read`), told to the collection `into` its act went to (if any)
	 * and kept as its owner's, once an owner between two drains (readKeyOf: a path found both ways is kept both ways).
	 */
	const traced = (read: KeyedRead, into: CollectedActs | undefined, owner: ActOwner): void => {
		into?.reads.push(read)
		if (guard.window.kind === "open") {
			guard.by = widerOf(guard.by, "process")
		}
		const owning = ownerKeyOf(owner)
		const kept = guard.owned.get(owning) ?? { owner, reads: [], keys: new Set<string>() }
		guard.owned.set(owning, kept)
		const key = readKeyOf(read)
		if (!kept.keys.has(key)) {
			kept.keys.add(key)
			kept.reads.push(read)
		}
	}
	/**
	 * A call of node:fs named `name` (its FS_ACTS name) reading `kind` of its path, its arguments `args`: a keyable read
	 * told with what the call found there (intercept.ts outcomeOf) once it has answered, to the collection its call was
	 * made in and the owner it was made for; nothing where the act is no property's or the call names no path.
	 */
	const readOf =
		(name: string, readBy: (file: string, answer: Answer) => KeyedRead) =>
		(call: string, args: Array<unknown>): After => {
			const read = pathOf(args[0])
			if (!acting() || read === undefined || reading(read, call, saw) === "none") {
				return undefined
			}
			const into = guard.collecting()
			const owner = ownerNow()
			return answering(name, args, (answer) => {
				traced(readBy(read, answer), into, owner)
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
					if (acting() && source !== undefined && reading(source, call, saw) === "kept") {
						traced(
							contentReadOf(original, "file", source, "present"),
							guard.collecting(),
							ownerNow()
						)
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
	 * whole file), its acts its starter's owner's (its makings the process's own data,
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
		const owner = ownerNow()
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
		/** An observation of the child's, its starter's owner's (`owner`, whoever owned an act as the child started). */
		const seen = (observation: Observation): void => {
			told(observation, into, owner)
		}
		/**
		 * A child's acts its starter's owner's, whatever window is open as its record is read: its makings the process's
		 * own data, its reads keyable reads (those not of the process's own data), and its first observation told.
		 */
		const applied = (acts: ChildOutcome["acts"], observation: Observation | undefined): void => {
			for (const one of acts.made) {
				made(one.path, one.directory)
			}
			for (const one of acts.reads) {
				if (reading(one.path, by, seen) === "kept") {
					traced(one, into, owner)
				}
			}
			if (observation !== undefined) {
				seen(observation)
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
				if (isNode && runs !== undefined && reading(runs, by, seen) === "kept") {
					traced(contentReadOf(original, "file", runs, "present"), into, owner)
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
	 * where the process told it), whose reads the guard keys as it keys theirs; to a loopback port that is its own (a
	 * server of this process listens there now, or the guard was told of it, guardOwnPort), nothing for the same reason,
	 * as a fetch from one is; to anything else, an observation. Every socket that
	 * connects, whoever's, is registered as the process's own (guardSockets) until it closes: connect answers its
	 * socket.
	 */
	const sockets = new Map<object, Connected>()
	guard.sockets = sockets
	const { Server, Socket } = process.getBuiltinModule("node:net")
	const isOwnPort = (target: string): boolean => {
		const port = LOOPBACK.exec(target)?.groups.port
		return port !== undefined && guard.ports.has(Number(port))
	}
	wrapped(
		Server.prototype,
		"listen",
		() => (answer) => {
			const server = answer.kind === "gave" ? answer.value : undefined
			if (server instanceof Server) {
				server.prependOnceListener("listening", () => {
					const address = server.address()
					if (typeof address === "object" && address !== null) {
						server.once("close", guardOwnPort(address.port))
					}
				})
			}
			return answer
		},
		asIs
	)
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
				traced({ kind: "postgres", path: "", outcome: "present" }, guard.collecting(), ownerNow())
				return registered
			}
			if (isOwn(target) || isOwnPort(target)) {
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
			if (!isOwnPort(fetchedFrom(args[0]))) {
				saw({ kind: "network", call: "fetch", target: targetOf(args[0]) })
			}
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
			if (read.kind === "postgres" || reading(read.path, by, saw) === "kept") {
				traced(read, guard.collecting(), ownerNow())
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
