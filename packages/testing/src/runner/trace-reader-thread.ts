import { MessagePort, workerData } from "node:worker_threads"
import { Array as Arr, Option, String as Str } from "effect"
import { recordSoFarOf } from "#runner/child-record.ts"
import { NODE_SEEING, RECORD_FILE, STRACE } from "#runner/intercept.ts"
import { traceHeldBytes, traceReadChunkBytes, traceReadPeriodMillis } from "#runner/limits.ts"
import type { Observation } from "#runner/observe.ts"
import type { RecordedLine } from "#runner/recorder.ts"
import {
	type ChildActs,
	type KeyedRead,
	type Made,
	readKeyOf,
	type Carried,
	carriedAnew,
	type KeyedActs,
	madeKeyOf,
	seenReadOf,
	memoAnew,
	straceBytesRead
} from "#runner/strace.ts"
import {
	type Answered,
	type Bound,
	CHILD_PREFIX,
	PUNCH_BYTES,
	type Reading,
	SIGNAL,
	TASK_STATE,
	type Told,
	traceBoundText
} from "#runner/trace-reading.ts"

/**
 * The reader thread (runner/trace-reading.ts), started by the guard's reader (runner/trace-reader.ts traceReaderOf)
 * with its port to the guard and the signal it answers on.
 */

/** fallocate(1), which punches a file's read bytes out of it. */
const FALLOCATE = "/usr/bin/fallocate"

/**
 * How far the thread has read one file: the bytes it has read and punched; for a trace, what it carries from one reading
 * to the next (runner/strace.ts Carried: its calls unfinished, the calls read since the last pass) and the acts of its
 * whole life; for the record, its lines.
 */
type FileRead = {
	read: number
	punched: number
	carried: Carried
	reads: Map<string, KeyedRead>
	made: Map<string, Made>
	lines: Array<RecordedLine>
}

/**
 * A child's directory as the thread reads it: who the child is, each file's reading, the acts since the guard's last
 * reading, its bound once passed and whether the guard was told, the failure of a reading the guard did not ask for,
 * and whether the child has ended (its directory read on, unasked, while a process its tree left behind writes there).
 */
type DirectoryRead = {
	child: string
	files: Map<string, FileRead>
	reads: Map<string, KeyedRead>
	made: Map<string, Made>
	observation: Observation | undefined
	bound: Bound | undefined
	told: boolean
	failed: string | undefined
	ended: boolean
}

/** The key a making is kept once under. */

/** `acts` kept in `reads` and `made`, each once. */
const keptIn = (acts: ChildActs, reads: Map<string, KeyedRead>, made: Map<string, Made>): void => {
	for (const one of acts.reads) {
		reads.set(readKeyOf(one), one)
	}
	for (const one of acts.made) {
		made.set(madeKeyOf(one), one)
	}
}

/**
 * A call's acts with their keys (KeyedActs) kept in `reads` and `made`, each once: a read the first time its key is
 * read, with what stood at its path then (runner/strace.ts seenReadOf).
 */
const keyedIn = (acts: KeyedActs, reads: Map<string, KeyedRead>, made: Map<string, Made>): void => {
	for (const [key, one] of acts.reads) {
		if (!reads.has(key)) {
			reads.set(key, seenReadOf(NODE_SEEING, one))
		}
	}
	for (const [key, one] of acts.made) {
		made.set(key, one)
	}
}

/**
 * Whether a process was started for `directory`, by its arguments (NUL-separated, as /proc states them): a strace whose
 * trace is there (`/usr/bin/strace ... -o <directory>/<file>`), or a Node child's recorder whose record directory it is
 * (its module's URL, `?to=<directory>&`, runner/recorder.ts recorderArguments); never a process that merely names it.
 */
const startedFor = (command: string, directory: string): boolean => {
	const words = Str.split("\u0000")(command)
	const traced =
		words[0] === STRACE &&
		Arr.some(
			Arr.zip(words, Arr.drop(words, 1)),
			([flag, file]) => flag === "-o" && Str.startsWith(`${directory}/`)(file)
		)
	const to = `to=${encodeURIComponent(directory)}&`
	return traced || Arr.some(words, (word) => Str.includes(to)(word))
}

/** A process's arguments, NUL-separated on Linux (/proc) or space-separated via ps on non-Linux; none where gone. */
const commandOf = (pid: number): string | undefined => {
	if (process.platform !== "linux") {
		const result = process
			.getBuiltinModule("node:child_process")
			.spawnSync("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" })
		return result.status === 0 && Str.isNonEmpty(Str.trim(result.stdout))
			? result.stdout
			: undefined
	}
	try {
		return process.getBuiltinModule("node:fs").readFileSync(`/proc/${String(pid)}/cmdline`, "utf8")
	} catch {
		return undefined
	}
}

/** The processes below `pid`, read off /proc's children lists on Linux or pgrep on non-Linux, each once. */
const descendantsOf = (pid: number): ReadonlyArray<number> => {
	const found = new Set<number>()
	const pending = [pid]
	if (process.platform !== "linux") {
		const spawnSync = process.getBuiltinModule("node:child_process").spawnSync
		for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
			const result = spawnSync("/usr/bin/pgrep", ["-P", String(next)], { encoding: "utf8" })
			if (result.status !== 0) {
				continue
			}
			for (const word of Str.split("\n")(result.stdout)) {
				const child = Number.parseInt(Str.trim(word), 10)
				if (Number.isInteger(child) && !found.has(child)) {
					found.add(child)
					pending.push(child)
				}
			}
		}
		return [...found]
	}
	const fs = process.getBuiltinModule("node:fs")
	for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
		let tasks: ReadonlyArray<string> = []
		try {
			tasks = fs.readdirSync(`/proc/${String(next)}/task`)
		} catch {
			continue
		}
		for (const task of tasks) {
			let children = ""
			try {
				children = fs.readFileSync(`/proc/${String(next)}/task/${task}/children`, "utf8")
			} catch {
				continue
			}
			for (const word of Str.split(" ")(children)) {
				const child = Number.parseInt(word, 10)
				if (Number.isInteger(child) && !found.has(child)) {
					found.add(child)
					pending.push(child)
				}
			}
		}
	}
	return [...found]
}

/** Every process of the machine started for `directory` (startedFor): a child's tree, and what outlived it. */
const startedAnywhere = (directory: string): ReadonlyArray<number> => {
	const found: Array<number> = []
	if (process.platform !== "linux") {
		const result = process
			.getBuiltinModule("node:child_process")
			.spawnSync("/bin/ps", ["-ww", "-axo", "pid=,command="], { encoding: "utf8" })
		if (result.status !== 0) {
			return found
		}
		for (const line of Str.split("\n")(result.stdout)) {
			const trimmed = Str.trim(line)
			const space = Str.indexOf(" ")(trimmed)
			if (Option.isNone(space) || space.value <= 0) {
				continue
			}
			const pid = Number.parseInt(Str.slice(0, space.value)(trimmed), 10)
			const command = Str.slice(space.value + 1)(trimmed)
			if (Number.isInteger(pid) && startedFor(command, directory)) {
				found.push(pid)
			}
		}
		return found
	}
	let entries: ReadonlyArray<string> = []
	try {
		entries = process.getBuiltinModule("node:fs").readdirSync("/proc")
	} catch {
		return found
	}
	for (const entry of entries) {
		const pid = Number.parseInt(entry, 10)
		const command = Number.isInteger(pid) ? commandOf(pid) : undefined
		if (command !== undefined && startedFor(command, directory)) {
			found.push(pid)
		}
	}
	return found
}

/** Whether `pid` was sent SIGKILL: none where it is gone already. */
const killed = (pid: number): boolean => {
	try {
		process.kill(pid, "SIGKILL")
		return true
	} catch {
		return false
	}
}

/**
 * Kills every process started for `directory` (startedFor: its strace, a Node child's recorder), of this process's tree,
 * or, the child ended, any its tree left behind anywhere, and every process below each.
 */
const treeKilled = (directory: string, ended: boolean): void => {
	const doomed = new Set<number>()
	const starts = ended
		? startedAnywhere(directory)
		: Arr.filter(descendantsOf(process.pid), (pid) => startedFor(commandOf(pid) ?? "", directory))
	for (const pid of starts) {
		doomed.add(pid)
		for (const below of descendantsOf(pid)) {
			doomed.add(below)
		}
	}
	for (const pid of doomed) {
		killed(pid)
	}
}

/**
 * This thread's task id, off /proc/thread-self (`<pid>/task/<tid>`); `TASK_STATE.readyNoProc` (-1) on platforms
 * without /proc (such as macOS) so the guard wakes immediately instead of blocking on 0 for the case deadline.
 */
const ownTask = (): number => {
	if (process.platform !== "linux") {
		return TASK_STATE.readyNoProc
	}
	try {
		const link = process.getBuiltinModule("node:fs").readlinkSync("/proc/thread-self")
		return Option.match(Str.lastIndexOf("/")(link), {
			onNone: () => TASK_STATE.pending,
			onSome: (at) => Number.parseInt(Str.slice(at + 1)(link), 10)
		})
	} catch {
		return TASK_STATE.pending
	}
}

/** Whether a process `pid` runs (signal 0 answered); a pid of no process, or of none this account may signal, does not. */
const alive = (pid: number): boolean => {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

/**
 * The record directories under `root` of workers that have ended (`child-<pid>-…`, runner/observe.ts, the pid no
 * process's any more): what such a worker left (killed with a child alive, a reading that threw) and any strace still
 * writing there with no reader, killed, and the directories removed, so the cache holds no trace of a run that is over.
 */
const swept = (root: string): void => {
	const fs = process.getBuiltinModule("node:fs")
	let entries: ReadonlyArray<string> = []
	try {
		entries = fs.readdirSync(root)
	} catch {
		return
	}
	for (const entry of entries) {
		const pid = Option.match(Str.indexOf("-")(Str.slice(CHILD_PREFIX.length)(entry)), {
			onNone: () => Number.NaN,
			onSome: (at) =>
				Number.parseInt(Str.slice(CHILD_PREFIX.length, CHILD_PREFIX.length + at)(entry), 10)
		})
		if (
			!Str.startsWith(CHILD_PREFIX)(entry) ||
			!Number.isInteger(pid) ||
			pid === process.pid ||
			alive(pid)
		) {
			continue
		}
		const directory = `${root}/${entry}`
		for (const strace of startedAnywhere(directory)) {
			killed(strace)
		}
		fs.rmSync(directory, { recursive: true, force: true })
	}
}

/** The thread's reading of its directories: what the guard tells it, and every period. */
const readerThread = (port: MessagePort, signal: Int32Array): void => {
	const fs = process.getBuiltinModule("node:fs")
	const path = process.getBuiltinModule("node:path")
	const spawnSync = process.getBuiltinModule("node:child_process").spawnSync
	const directories = new Map<string, DirectoryRead>()
	const chunk = new Uint8Array(traceReadChunkBytes)
	const decoder = new TextDecoder()
	/** What the thread knows of every call it has read, across its traces and children (runner/strace.ts Memo). */
	const memo = memoAnew(PUNCH_BYTES, traceReadChunkBytes)
	/** A file's reading, made at its first. */
	const fileReadOf = (directory: DirectoryRead, name: string): FileRead => {
		const known = directory.files.get(name)
		if (known !== undefined) {
			return known
		}
		const made: FileRead = {
			read: 0,
			punched: 0,
			carried: carriedAnew(),
			reads: new Map(),
			made: new Map(),
			lines: []
		}
		directory.files.set(name, made)
		return made
	}
	/** The first `length` bytes of the chunk as a record's, kept; the bytes its ended lines take. */
	const recordTaken = (directory: DirectoryRead, file: FileRead, length: number): number => {
		const soFar = recordSoFarOf(decoder.decode(chunk.subarray(0, length)))
		for (const line of soFar.lines) {
			file.lines.push(line)
		}
		keptIn(soFar.acts, directory.reads, directory.made)
		directory.observation = directory.observation ?? soFar.observation
		return soFar.taken
	}
	/**
	 * The first `length` bytes of the chunk as a trace's, kept: its lines that have ended, read by their bytes with what
	 * the file carried and the thread's memo (runner/strace.ts straceBytesRead: the calls left unfinished, and every call
	 * any trace held, a call made again costing its line's canonical copy, hash and compare); the bytes those lines take.
	 */
	const traceTaken = (directory: DirectoryRead, file: FileRead, length: number): number =>
		straceBytesRead(chunk, length, file.carried, memo, (acts) => {
			keyedIn(acts, file.reads, file.made)
			keyedIn(acts, directory.reads, directory.made)
		})
	/**
	 * `directory` failed, `why` (a TraceBound, or a punch that failed), its child's tree killed so nothing writes there
	 * more; an ended child's told on the worker's standard error, since no reading of the guard's will ask.
	 */
	const failed = (name: string, directory: DirectoryRead, why: string): void => {
		treeKilled(name, directory.ended)
		if (directory.ended) {
			process.stderr.write(`toolchain-test: ${why}\n`)
		}
	}
	/** The bytes of `at`'s file read so far punched out of it; false where fallocate failed. */
	const punched = (at: string, file: FileRead): boolean => {
		if (process.platform !== "linux") {
			file.punched = file.read
			return true
		}
		const done = spawnSync(
			FALLOCATE,
			[
				"--punch-hole",
				"--offset",
				String(file.punched),
				"--length",
				String(file.read - file.punched),
				at
			],
			{ stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" }
		)
		if (done.status !== 0) {
			return false
		}
		file.punched = file.read
		return true
	}
	/**
	 * What each live file holds on the disk past what was punched out of it, by its path, as its last reading found it,
	 * with its directory: the process's traces held together to the bound, so it bounds what one worker's children hold
	 * however many files they write.
	 */
	const held = new Map<
		string,
		Readonly<{ bytes: number; name: string; directory: DirectoryRead }>
	>()
	/** `name`'s files held no more (its directory gone). */
	const heldGone = (name: string): void => {
		for (const [at, one] of held) {
			if (one.name === name) {
				held.delete(at)
			}
		}
	}
	/**
	 * The files' bytes held to the bound together: past it, the directory of the file that holds the most fails
	 * (TraceBound), its child's tree killed, and its files held no more.
	 */
	const boundHeld = (): void => {
		let total = 0
		let most:
			| Readonly<{ at: string; bytes: number; name: string; directory: DirectoryRead }>
			| undefined
		for (const [at, one] of held) {
			total += one.bytes
			most = most === undefined || one.bytes > most.bytes ? { at, ...one } : most
		}
		if (total <= traceHeldBytes || most === undefined) {
			return
		}
		most.directory.bound = most.directory.bound ?? {
			file: most.at,
			held: most.bytes,
			total,
			child: most.directory.child
		}
		failed(most.name, most.directory, traceBoundText(most.directory.bound))
		heldGone(most.name)
	}
	/**
	 * Reads one file of `name`'s directory on from where it stopped, a chunk at a time, to its last ended line as its
	 * size stood when the reading began (`ending`: the child has ended, and what remains unread past a line longer than a
	 * chunk fails); its read bytes punched out each PUNCH_BYTES, and its bytes past what was punched held to the bound with
	 * every other live file's (boundHeld), against its size now, at each chunk, so a reader slower than its straces fails
	 * a child rather than the disk.
	 */
	const fileReadOn = (
		name: string,
		directory: DirectoryRead,
		entry: string,
		ending: boolean
	): void => {
		const at = path.join(name, entry)
		const file = fileReadOf(directory, entry)
		let fd: number
		try {
			fd = fs.openSync(at, "r")
		} catch {
			return
		}
		try {
			const target = fs.fstatSync(fd).size
			for (;;) {
				held.set(at, { bytes: fs.fstatSync(fd).size - file.punched, name, directory })
				boundHeld()
				if (directory.bound !== undefined || file.read >= target) {
					return
				}
				const length = Math.min(chunk.length, target - file.read)
				fs.readSync(fd, chunk, 0, length, file.read)
				const taken =
					entry === RECORD_FILE
						? recordTaken(directory, file, length)
						: traceTaken(directory, file, length)
				if (taken === 0) {
					if (ending && length === chunk.length) {
						directory.failed =
							directory.failed ??
							`${at} holds a line longer than ${String(chunk.length)} bytes at ${String(file.read)}`
					}
					return
				}
				file.read += taken
				if (file.read - file.punched >= PUNCH_BYTES && !punched(at, file)) {
					directory.failed =
						directory.failed ??
						`fallocate --punch-hole failed on ${at}: what was read stays on the disk`
					failed(name, directory, directory.failed)
					return
				}
			}
		} finally {
			fs.closeSync(fd)
		}
	}
	/** Reads every file of `name`'s directory on (fileReadOn); none where the directory is gone. */
	const readOn = (name: string, ending: boolean): void => {
		const directory = directories.get(name)
		if (directory === undefined) {
			return
		}
		let entries: ReadonlyArray<string> = []
		try {
			entries = fs.readdirSync(name)
		} catch {
			return
		}
		for (const entry of entries) {
			fileReadOn(name, directory, entry, ending)
		}
	}
	/**
	 * An ended child's directory, read on unasked: removed once no process anywhere was started for it (startedFor; only
	 * a Node child's recorder starts a strace of its own that can outlive it, a strace the guard started killing its
	 * tracees as it ends).
	 */
	const endedReadOn = (name: string, directory: DirectoryRead): void => {
		readOn(name, false)
		directory.reads = new Map()
		directory.made = new Map()
		if (startedAnywhere(name).length > 0) {
			return
		}
		directories.delete(name)
		heldGone(name)
		fs.rmSync(name, { recursive: true, force: true })
	}
	/**
	 * A reading of `name`'s directory now (Reading): the acts since the last; `ending`, the child's whole record, and the
	 * directory then removed, or, where a strace its tree started still writes there, read on unasked (endedReadOn).
	 */
	const readingOf = (name: string, ending: boolean): Reading => {
		readOn(name, ending)
		const directory = directories.get(name)
		if (directory === undefined) {
			return {
				kind: "read",
				acts: { reads: [], made: [] },
				observation: undefined,
				bound: undefined,
				ended: ending ? { lines: [], traces: [] } : undefined
			}
		}
		const reading = readingNow(directory, ending)
		if (ending) {
			directory.ended = true
			directory.files = new Map(
				Arr.map([...directory.files], ([entry, file]) => [
					entry,
					{ ...file, lines: [], reads: new Map(), made: new Map() }
				])
			)
			if (directory.files.size <= 1 || startedAnywhere(name).length === 0) {
				directories.delete(name)
				heldGone(name)
				fs.rmSync(name, { recursive: true, force: true })
			}
		}
		return reading
	}
	/** What the guard is told of `directory` now: its failure, once, or the acts since the last reading (Reading). */
	const readingNow = (directory: DirectoryRead, ending: boolean): Reading => {
		if (directory.failed !== undefined) {
			const message = directory.failed
			directory.failed = undefined
			return { kind: "failed", message }
		}
		const bound = directory.told ? undefined : directory.bound
		directory.told = directory.bound !== undefined
		const reading: Reading = {
			kind: "read",
			acts: { reads: [...directory.reads.values()], made: [...directory.made.values()] },
			observation: directory.observation,
			bound,
			ended: ending
				? {
						lines: [...(directory.files.get(RECORD_FILE)?.lines ?? [])],
						traces: Arr.map(
							Arr.filter([...directory.files], ([entry]) => entry !== RECORD_FILE),
							([, file]) => ({ reads: [...file.reads.values()], made: [...file.made.values()] })
						)
					}
				: undefined
		}
		directory.reads = new Map()
		directory.made = new Map()
		directory.observation = undefined
		return reading
	}
	port.on("message", (told: Told) => {
		switch (told.kind) {
			case "watch":
				directories.set(told.directory, {
					child: told.child,
					files: new Map(),
					reads: new Map(),
					made: new Map(),
					observation: undefined,
					bound: undefined,
					told: false,
					failed: undefined,
					ended: false
				})
				return
			case "forget":
				directories.delete(told.directory)
				heldGone(told.directory)
				return
			case "read": {
				let reading: Reading
				try {
					reading = readingOf(told.directory, told.ending)
				} catch (error) {
					reading = { kind: "failed", message: String(error) }
				}
				const answered: Answered = { turn: told.turn, reading }
				port.postMessage(answered, [])
				Atomics.store(signal, SIGNAL.answered, told.turn)
				Atomics.notify(signal, SIGNAL.answered)
			}
		}
	})
	/**
	 * Every period, every directory read on (a failure kept for the guard's next reading of it, its child's tree killed,
	 * an ended child's told on standard error): a wait on the signal's clock cell, which nothing wakes, is the clock.
	 */
	const period = (): void => {
		for (const [name, directory] of directories) {
			try {
				if (directory.ended) {
					endedReadOn(name, directory)
				} else {
					readOn(name, false)
				}
			} catch (error) {
				directory.failed = directory.failed ?? `a period's reading failed: ${String(error)}`
				failed(name, directory, directory.failed)
			}
		}
		const waited = Atomics.waitAsync(signal, SIGNAL.clock, 0, traceReadPeriodMillis)
		void (waited.async ? waited.value : Promise.resolve()).then(period)
	}
	process.once("exit", () => {
		Atomics.store(signal, SIGNAL.task, TASK_STATE.exited)
		Atomics.notify(signal, SIGNAL.answered)
	})
	Atomics.store(signal, SIGNAL.task, ownTask())
	Atomics.notify(signal, SIGNAL.task)
	period()
}

const given: unknown = workerData
if (
	typeof given !== "object" ||
	given === null ||
	!("port" in given) ||
	!(given.port instanceof MessagePort) ||
	!("signal" in given) ||
	!(given.signal instanceof Int32Array) ||
	!("root" in given) ||
	typeof given.root !== "string"
) {
	throw new Error("the trace reader thread was started without its port, its signal and its root")
}
swept(given.root)
readerThread(given.port, given.signal)
