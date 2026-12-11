/**
 * What the guard (runner/observe.ts) and a Node child's recorder (runner/recorder.ts) share to wrap Node's process-wide
 * functions in place and to start a child process watched: a path as node:fs takes one, open's flags, the one wrapper,
 * node:fs's calls by what each does with its arguments, the machine's live state, a command found on a search path, the
 * arguments that start a child under strace(1), and whether a thread runs under a recorder. This module loads only Node's own, so the recorder that imports it
 * is in place before any module of the child's loads.
 */

import { TRACED_CALLS, VERBOSE_CALLS } from "#runner/traced-calls.ts"
import type { ContentKind, KeyedRead, Outcome, OwnKind, Presence } from "#traces.ts"

/** A callable, as a wrapper wraps one. */
type Callable = (...args: Array<unknown>) => unknown

/** Whether a value is callable. */
export const isCallable = (value: unknown): value is Callable => typeof value === "function"

/** Whether a value is an iterable object: a list of arguments, never an options object. */
export const isList = (value: unknown): value is Iterable<unknown> =>
	typeof value === "object" && value !== null && Symbol.iterator in value

/** A call's answer to its caller: what it gave (`gave`: its value), or how it failed (`failed`: what it threw). */
export type Answer =
	| Readonly<{ kind: "gave"; value: unknown }>
	| Readonly<{ kind: "failed"; failure: unknown }>

/**
 * What a wrapped call does once the original has answered, given its answer: the answer its caller gets, the original's
 * own or one made over (a promise that tells its settling first, answering).
 */
export type After = ((answer: Answer) => Answer) | undefined

/** How a wrapped call runs its original, given the call of it: as it is, or inside a context of the wrapper's. */
export type Runs = (apply: () => unknown) => unknown

/** A wrapped call's original run as it is. */
export const asIs: Runs = (apply) => apply()

/**
 * Replaces `host[name]` by a function that calls `before` with the call's arguments, then the original as `runs` runs it,
 * then what `before` gave with the original's answer (what it returned or threw), answering its caller as that says,
 * keeping the original's own properties (util.promisify's custom form among them); nothing where the host has no such
 * function.
 */
export const wrapped = (
	host: object,
	name: string,
	before: (args: Array<unknown>) => After,
	runs: Runs
): void => {
	const original: unknown = Reflect.get(host, name)
	if (!isCallable(original)) {
		return
	}
	const wrapper = function (this: unknown, ...args: Array<unknown>): unknown {
		const after = before(args)
		return runs(() => {
			if (after === undefined) {
				return Reflect.apply(original, this, args)
			}
			let answer: Answer
			try {
				answer = { kind: "gave", value: Reflect.apply(original, this, args) }
			} catch (failure) {
				answer = { kind: "failed", failure }
			}
			const answered = after(answer)
			if (answered.kind === "failed") {
				throw answered.failure
			}
			return answered.value
		})
	}
	Object.defineProperties(wrapper, Object.getOwnPropertyDescriptors(original))
	Reflect.set(host, name, wrapper)
}

/**
 * Makes a call of node:fs, by its arguments `args`, over in place so that `told` is told its answer before its caller
 * hears it, whatever form the answer takes, once: a callback's (its last argument, given its failure or else its value;
 * exists's its one value), a promise's (the caller given one that settles as it does once `told` is told, so a rejection
 * no one awaits is still unhandled), a read stream's (its open, or its failure, heard by the error monitor, which leaves
 * the stream's own error handling as it was), or the call's own (what it returned or threw). Gives the After a wrapper
 * runs it with.
 */
export const answering = (
	call: string,
	args: Array<unknown>,
	told: (answer: Answer) => void
): ((answer: Answer) => Answer) => {
	let heard = false
	const tell = (answer: Answer): void => {
		if (!heard) {
			heard = true
			told(answer)
		}
	}
	const last = args.length - 1
	const callback = args[last]
	if (isCallable(callback)) {
		args[last] = function (this: unknown, ...given: Array<unknown>): unknown {
			const [failure, value] = given
			tell(
				call === "exists"
					? { kind: "gave", value: failure }
					: failure === null || failure === undefined
						? { kind: "gave", value }
						: { kind: "failed", failure }
			)
			return Reflect.apply(callback, this, given)
		}
		return (answer) => {
			if (answer.kind === "failed") {
				tell(answer)
			}
			return answer
		}
	}
	return (answer) => {
		if (answer.kind === "failed") {
			tell(answer)
			return answer
		}
		const value = answer.value
		if (value instanceof Promise) {
			return {
				kind: "gave",
				value: value.then(
					(settled: unknown) => {
						tell({ kind: "gave", value: settled })
						return settled
					},
					(failure: unknown) => {
						tell({ kind: "failed", failure })
						throw failure
					}
				)
			}
		}
		if (value instanceof process.getBuiltinModule("node:fs").ReadStream) {
			value.prependOnceListener("open", () => {
				tell({ kind: "gave", value })
			})
			value.on(process.getBuiltinModule("node:events").errorMonitor, (failure: unknown) => {
				tell({ kind: "failed", failure })
			})
			return answer
		}
		tell(answer)
		return answer
	}
}

/** The failure codes of a call that found nothing at its path: no entry, or a component of it no directory. */
const ABSENCES: ReadonlySet<unknown> = new Set(["ENOENT", "ENOTDIR"])

/** The calls whose answer of none (statSync's throwIfNoEntry: false) says no entry stands at their path. */
const STATUSES: ReadonlySet<string> = new Set(["stat", "lstat", "statfs"])

/**
 * What a call of node:fs named `name` (its name in FS_ACTS, whatever its form: Sync, native, promises) found at its
 * path by its answer (traces.ts Outcome): nothing where it failed for no entry (ABSENCES), an existence probe answered
 * false, or a status answered none (STATUSES); else something, a failure of another code among them.
 */
export const outcomeOf = (name: string, answer: Answer): Outcome => {
	if (answer.kind === "failed") {
		const failure = answer.failure
		return typeof failure === "object" &&
			failure !== null &&
			ABSENCES.has(Reflect.get(failure, "code"))
			? "absent"
			: "present"
	}
	return (name === "exists" && answer.value === false) ||
		(STATUSES.has(name) && answer.value === undefined)
		? "absent"
		: "present"
}

/**
 * The calls of node:fs seenOf reads a path by, as the process holds them before it wraps any (a recorder's or a guard's
 * originals, or node:fs's own in a process that wraps none), so reading what stands at a path is no read of its own.
 */
export type SeeingCalls = Readonly<{
	statSync: typeof import("node:fs").statSync
	readlinkSync: typeof import("node:fs").readlinkSync
	realpathNative: typeof import("node:fs").realpathSync.native
}>

/**
 * node:fs's own calls seenOf reads a path by, as this module finds them when it loads: in a process whose node:fs a
 * guard or a recorder wraps (each wraps it after it loads this module), its originals still, so reading what stands at
 * a path is no read of the process's; in any other (the runner's, a reader thread), node:fs's own.
 */
export const NODE_SEEING: SeeingCalls = {
	statSync: process.getBuiltinModule("node:fs").statSync,
	readlinkSync: process.getBuiltinModule("node:fs").readlinkSync,
	realpathNative: process.getBuiltinModule("node:fs").realpathSync.native
}

/** A failure's code (ENOENT, EINVAL …), or `failed` where it states none. */
const codeOf = (failure: unknown): string => {
	const code: unknown =
		typeof failure === "object" && failure !== null ? Reflect.get(failure, "code") : undefined
	return typeof code === "string" ? code : "failed"
}

/**
 * What stands at `path` as a read of `kind` sees it, the moment it is called (traces.ts KeyedRead `seen`): for a file's
 * bytes or a directory's entries, which file stands there and the version of it (its device, inode, length and
 * modification time in nanoseconds, every link followed: any write moves its length or its modification time, a file
 * put in its place its inode); for a link, its text; for a resolution, the path it resolves to; each the failure's code
 * where its call fails. Its status-change time is none of it, so a link made to the file from elsewhere, which moves
 * only that, changes nothing a read saw. Taken as the read is made, beside its call, and again at keep, so a read
 * stands exactly while the two are one (traces.ts stands), with no clock.
 */
export const seenOf = (calls: SeeingCalls, kind: ContentKind, path: string): string => {
	try {
		switch (kind) {
			case "file":
			case "directory": {
				const status = calls.statSync(path, { bigint: true, throwIfNoEntry: false })
				return status === undefined
					? "ENOENT"
					: `${String(status.dev)}:${String(status.ino)}:${String(status.size)}:${String(status.mtimeNs)}`
			}
			case "link":
				return `to ${calls.readlinkSync(path, "utf8")}`
			case "resolution":
				return `at ${calls.realpathNative(path, "utf8")}`
		}
	} catch (failure) {
		return codeOf(failure)
	}
}

/**
 * A read of `kind` of `path` that found `outcome`, as a process records it (traces.ts KeyedRead): where it found
 * something, with what stands there now, beside its call (seenOf).
 */
export const contentReadOf = (
	calls: SeeingCalls,
	kind: ContentKind,
	path: string,
	outcome: Outcome
): KeyedRead =>
	outcome === "absent"
		? { kind, path, outcome }
		: { kind, path, outcome, seen: seenOf(calls, kind, path) }

/**
 * What a status of a path (node:fs's stat or lstat, any form) found there (traces.ts OwnKind): a regular file, a
 * directory, a symbolic link, or something else, a value that is no status among it.
 */
export const kindOfStatus = (status: unknown): OwnKind => {
	const is = (test: string): boolean => {
		const method: unknown =
			typeof status === "object" && status !== null ? Reflect.get(status, test) : undefined
		return typeof method === "function" && Reflect.apply(method, status, []) === true
	}
	return is("isFile")
		? "file"
		: is("isDirectory")
			? "directory"
			: is("isSymbolicLink")
				? "link"
				: "other"
}

/** The status calls, by the lens each sees a path's kind through (traces.ts Presence): stat's every link followed, lstat's its own. */
const KIND_LENSES: ReadonlyMap<string, "followed" | "own"> = new Map([
	["stat", "followed"],
	["lstat", "own"]
])

/**
 * What a probe or a status of node:fs named `name` (its FS_ACTS name) saw at its path by its answer (traces.ts
 * Presence): a status (KIND_LENSES) the kind it gave (kindOfStatus), every link followed for a stat, the path's own for
 * an lstat (`own <kind>`), absent where it found nothing (outcomeOf), other where it failed otherwise; any other
 * (exists, access, statfs) whether something stands there (outcomeOf).
 */
export const presenceOf = (name: string, answer: Answer): Presence => {
	const found = outcomeOf(name, answer)
	const lens = KIND_LENSES.get(name)
	if (lens === undefined) {
		return found
	}
	const kind: OwnKind =
		found === "absent" ? "absent" : answer.kind === "failed" ? "other" : kindOfStatus(answer.value)
	if (lens === "own") {
		return `own ${kind}`
	}
	return kind === "link" ? "other" : kind
}

/** A file's path as node:fs takes one: a string, a Buffer or a file: URL, made absolute; none for a file descriptor. */
export const pathOf = (given: unknown): string | undefined => {
	const path = process.getBuiltinModule("node:path")
	if (typeof given === "string") {
		return path.resolve(given)
	}
	if (given instanceof URL) {
		return given.protocol === "file:"
			? process.getBuiltinModule("node:url").fileURLToPath(given)
			: undefined
	}
	if (given instanceof Uint8Array) {
		return path.resolve(new TextDecoder().decode(given))
	}
	return undefined
}

/** The letters of open's text flags that write: w, a and +. */
const WRITING_LETTERS: ReadonlySet<string> = new Set(["w", "a", "+"])

/** Whether open's flags write: a numeric flag with any of O_WRONLY, O_RDWR, O_CREAT, or a text with w, a or +. */
export const writes = (flags: unknown): boolean => {
	const { constants } = process.getBuiltinModule("node:fs")
	if (typeof flags === "number") {
		return (flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT)) !== 0
	}
	if (typeof flags !== "string") {
		return false
	}
	for (const letter of flags) {
		if (WRITING_LETTERS.has(letter)) {
			return true
		}
	}
	return false
}

/**
 * What a call of node:fs does with its arguments: reads its path's bytes; lists its directory; probes its presence;
 * resolves it, every symbolic link followed (realpath); reads its symbolic link's text; inspects its status, which no key
 * holds (a time, an inode); watches it; walks a pattern's matches (glob); opens it, reading or writing as its flags
 * say; makes a temporary directory, its returned path the process's own; makes a directory or a file at its path, the
 * process's own; links its second path to its first, the second its own; moves its first path to its second, the second
 * its own; or reads its first path and makes its second its own.
 */
export type Act =
	| "reads"
	| "lists"
	| "probes"
	| "resolves"
	| "readsLink"
	| "inspects"
	| "watches"
	| "globs"
	| "opens"
	| "temporary"
	| "makesDirectory"
	| "makes"
	| "links"
	| "moves"
	| "copies"

/**
 * node:fs's functions a watcher wraps, by what each does with its arguments: each under its name, its Sync name and its
 * name in node:fs/promises, wherever the module has one.
 */
export const FS_ACTS: ReadonlyArray<readonly [name: string, act: Act]> = [
	["readFile", "reads"],
	["readdir", "lists"],
	["opendir", "lists"],
	["stat", "inspects"],
	["lstat", "inspects"],
	["statfs", "inspects"],
	["exists", "probes"],
	["access", "probes"],
	["realpath", "resolves"],
	["readlink", "readsLink"],
	["watch", "watches"],
	["watchFile", "watches"],
	["glob", "globs"],
	["createReadStream", "reads"],
	["openAsBlob", "reads"],
	["open", "opens"],
	["mkdtemp", "temporary"],
	["mkdir", "makesDirectory"],
	["writeFile", "makes"],
	["appendFile", "makes"],
	["createWriteStream", "makes"],
	["symlink", "links"],
	["link", "links"],
	["copyFile", "copies"],
	["cp", "copies"],
	["rename", "moves"]
]

/** The directories whose files are the machine's live state, never a program's input: proc(5), sysfs, devices. */
const LIVE: ReadonlySet<string> = new Set(["/proc", "/sys", "/dev"])

/**
 * The files under LIVE that state the running kernel's identity, its version banner, release and type, which the
 * kernel fixes at boot and never moves until it stops: a program's input like any file's bytes, keyed by what they hold
 * (traces.ts standingOf digests a file's bytes), so a pass answers while the kernel is the same. A closed roster, each
 * path whole, never a pattern: every other path under LIVE stays live. A runtime's look at its platform reads them as
 * it loads (is-wsl, which playwright-core bundles, reads /proc/version), so with them live every property of a worker
 * that loaded it was unclean (metis's mastery-qti and form-kit, 131 properties never cached).
 */
const KERNEL_IDENTITY: ReadonlySet<string> = new Set([
	"/proc/version",
	"/proc/sys/kernel/osrelease",
	"/proc/sys/kernel/ostype"
])

/**
 * Whether an absolute path lies in the machine's live state (LIVE): it or a directory above it is one of them, told by
 * its first component alone, in one compare a root, where a walk up its directories cost a dirname a level; none of the
 * kernel's identity (KERNEL_IDENTITY).
 */
export const isLive = (path: string): boolean => {
	if (KERNEL_IDENTITY.has(path)) {
		return false
	}
	for (const root of LIVE) {
		if (path === root || beginsWith(path, `${root}/`)) {
			return true
		}
	}
	return false
}

/** Whether `text` begins with `start`, compared a character at a time. */
const beginsWith = (text: string, start: string): boolean => {
	if (text.length < start.length) {
		return false
	}
	for (let at = 0; at < start.length; at += 1) {
		if (text[at] !== start[at]) {
			return false
		}
	}
	return true
}

/** The parts of a text between each occurrence of the one character `separator`, in order, empty ones among them. */
export const partsOf = (text: string, separator: string): ReadonlyArray<string> => {
	const parts: Array<string> = []
	let part = ""
	for (const character of text) {
		if (character === separator) {
			parts.push(part)
			part = ""
		} else {
			part += character
		}
	}
	parts.push(part)
	return parts
}

/**
 * strace's arguments before a child's trace file: every process it starts, exactly the calls its trace is read for
 * (runner/traced-calls.ts TRACED_CALLS), each fd's path, no structure a call points to but a status's (VERBOSE_CALLS,
 * whose mode states the kind it found; a listing's entries, an exec's arguments: an address, where the reader reads
 * none of them) and no signal, and its tracees killed
 * with it; and a signal that would end the child ends strace (`--interruptible=waiting`: fatal
 * signals held only while it writes a call's line), which hands it to the child it started and lets go of the rest, so a
 * traced child ends as its caller ends it. strace's default with `-o` and a command is `never`, every fatal signal
 * ignored: a caller's kill() of a traced child that outlived its unit reached only strace, which ignored it, and the
 * caller waited for its exit for ever (toolchain census 8, observe.test.ts#theGuardSortsEachAct hung on "a traced child
 * that reads a file and outlives its unit", 13 ms of CPU over 60 s).
 */
export const STRACE_PREFIX: ReadonlyArray<string> = [
	"-f",
	"--seccomp-bpf",
	"--kill-on-exit",
	"--interruptible=waiting",
	"-qq",
	"-y",
	"-e",
	`trace=${TRACED_CALLS}`,
	"-e",
	`verbose=${VERBOSE_CALLS}`,
	"-e",
	"signal=none",
	"-o"
]

/** strace(1), where the machine has it. */
export const STRACE = "/usr/bin/strace"

/**
 * The record file of a child's record directory, which every recorder of the child's process tree appends its lines to
 * (runner/recorder.ts); each other file of the directory is the trace of a child strace traced.
 */
export const RECORD_FILE = "reads"

/**
 * The record file as a recorder writes it (runner/recorder.ts): a descriptor of its process's open on it for appending
 * (`fd`), never its path, so a child of Node's permission model, which refuses it every path it was granted no write of
 * (ERR_ACCESS_DENIED, FileSystemWrite) and no descriptor it holds, records as any other does (packages/cli-generator's
 * validate under census 3, 2026-11-29: "toolchain-child-…/reads"); and the file's identity (`file`, its device and its
 * inode, recordFileOf), by which the recorder takes the descriptor for the record file alone, so a recorder's arguments
 * a child hands on as they are (its own execArgv) to one whose streams put something else at that number write nothing
 * there.
 */
export type RecordStream = Readonly<{ fd: number; file: string }>

/** The identity a record file's descriptor states (RecordStream `file`): its device and its inode, off fstat(2). */
export const recordFileOf = (fd: number): string => {
	const stat = process.getBuiltinModule("node:fs").fstatSync(fd, { bigint: true })
	return `${String(stat.dev)}:${String(stat.ino)}`
}

/**
 * Whether `call` gives its child the standard streams its options state and reads nothing else of them (spawn,
 * spawnSync), so a record can be one more of them (withStream): execFile gives its child its three standard streams
 * alone, whatever its `stdio` (child_process execFile states none), and execFileSync echoes its child's standard error
 * only where its options state no `stdio`, so either keeps its options as the caller wrote them.
 */
export const takesStreams = (call: string): boolean => call === "spawn" || call === "spawnSync"

/**
 * The descriptor a Node child started by a call that takes no stream of the caller's (takesStreams) receives its record
 * on, through a record's launch (recordLaunchOf): the first after its three standard streams.
 */
export const LAUNCHED_RECORD = 3

/**
 * A Node child's start under the recorder by a call that takes no stream of the caller's (takesStreams, recordLaunchOf):
 * a shell, which no permission model of Node's binds, opens `$1`, the record file, for appending on LAUNCHED_RECORD, and
 * executes the rest, the child, in its own place, the same process, with it.
 */
const RECORD_LAUNCH = `r=$1; shift; exec "$@" ${String(LAUNCHED_RECORD)}>>"$r"`

/** The start of `command` with `args` through a record's launch (RECORD_LAUNCH), its record file `record`. */
export const recordLaunchOf = (
	record: string,
	command: string,
	args: ReadonlyArray<string>
): Readonly<{ command: string; args: ReadonlyArray<string> }> => ({
	command: LAUNCH_SHELL.path,
	args: ["-c", RECORD_LAUNCH, LAUNCH_SHELL.name, record, command, ...args]
})

/**
 * How a call gives its child its standard streams (Node's `stdio`): spawn and the synchronous calls, three pipes where
 * they state none; fork, its parent's own streams or, `silent`, pipes, and its IPC channel after them where it states no
 * list (child_process stdioStringToArray).
 */
type Streams = "spawn" | "fork"

/**
 * `options` giving the child `fd` as one more standard stream, after every one they give it, and its number in the
 * child: Node starts a child with a stream of a descriptor of the parent's at its place, so the child holds it at once.
 */
export const withStream = (
	options: unknown,
	fd: number,
	streams: Streams
): Readonly<{ options: object; at: number }> => {
	const own = typeof options === "object" && options !== null ? options : {}
	const stdio = optionOf(options, "stdio")
	const silent = Boolean(optionOf(options, "silent"))
	const word = streams === "fork" && !silent ? "inherit" : "pipe"
	const given: Array<unknown> = []
	if (isList(stdio)) {
		for (const one of stdio) {
			given.push(one)
		}
	} else {
		const each = typeof stdio === "string" ? stdio : word
		given.push(each, each, each)
		if (streams === "fork") {
			given.push("ipc")
		}
	}
	return { options: { ...own, stdio: [...given, fd] }, at: given.length }
}

/** The name of a thread's trace file of a record directory, its process's, its thread's and its count's. */
export const traceFileOf = (pid: number, thread: number, index: number): string =>
	`strace-${pid}-${thread}-${index}`

/** The key under which a process's recorder (runner/recorder.ts) is installed on its globalThis, once a thread. */
export const RECORDER_KEY: unique symbol = Symbol.for("@bjornpagen/testing/recorder")

/** Whether this thread runs under a recorder (runner/recorder.ts), which records every child it starts itself. */
export const recorded = (): boolean => Reflect.has(globalThis, RECORDER_KEY)

/**
 * What stands at a place a command is looked for: an executable regular file, which runs (`runs`); nothing (`absent`);
 * or something that does not run (`present`).
 */
type Found = "runs" | Outcome

/** One place a command was looked for on its search path, and what stood there (Found). */
type Looked = Readonly<{ path: string; found: Found }>

/**
 * Where execvp(3), as libuv runs it, looks for `command` started from `cwd` with the search path `searchPath` (the
 * child's PATH), in order, up to the executable file it runs, read through the process's own `status` (what stands
 * at a path, Found): a command naming a path is that path alone; a bare name each directory of the search path in turn,
 * an empty entry the working directory.
 */
export const lookedFor = (
	command: string,
	searchPath: string,
	cwd: string,
	status: (path: string) => Found
): ReadonlyArray<Looked> => {
	const path = process.getBuiltinModule("node:path")
	if (path.basename(command) !== command) {
		const at = path.resolve(cwd, command)
		return [{ path: at, found: status(at) }]
	}
	const looked: Array<Looked> = []
	for (const directory of partsOf(searchPath, ":")) {
		const at = path.resolve(cwd, directory, command)
		const found = status(at)
		looked.push({ path: at, found })
		if (found === "runs") {
			return looked
		}
	}
	return looked
}

/**
 * What stands at `file` as execvp(3) would run it (Found), read through `original`, node:fs's own functions as they were
 * before any wrapper: an executable regular file runs; nothing is absent where its status finds no entry; anything else
 * is present.
 */
export const executableStatus = (
	original: Readonly<{
		statSync: (
			path: string,
			options: Readonly<{ throwIfNoEntry: false }>
		) => Readonly<{ isFile: () => boolean }> | undefined
		accessSync: (path: string, mode: number) => void
	}>,
	file: string
): Found => {
	let status: Readonly<{ isFile: () => boolean }> | undefined
	try {
		status = original.statSync(file, { throwIfNoEntry: false })
	} catch {
		return "present"
	}
	if (status === undefined) {
		return "absent"
	}
	if (!status.isFile()) {
		return "present"
	}
	try {
		original.accessSync(file, process.getBuiltinModule("node:fs").constants.X_OK)
		return "runs"
	} catch {
		return "present"
	}
}

/** A child's start as node:child_process's spawn, execFile and their Sync forms take it: its command, arguments, options. */
export type ChildStart = Readonly<{
	command: string
	args: ReadonlyArray<string>
	options: unknown
}>

/**
 * A child's start from a call's arguments (`args[0]` the command, then its arguments, a list or none, then its options);
 * the arguments made over to start `start` in its place, in place, keeping what follows the options (execFile's callback).
 */
export const startOf = (args: ReadonlyArray<unknown>): ChildStart => {
	const second = args[1]
	if (isList(second)) {
		const listed: Array<string> = []
		for (const one of second) {
			listed.push(String(one))
		}
		return { command: String(args[0]), args: listed, options: args[2] }
	}
	return { command: String(args[0]), args: [], options: second }
}

/**
 * A pool's launch of its worker (runner/pool.ts), bound to the pool's parent: a shell, which leads the worker's process
 * group (it is started detached), first starts in that group a watcher reading the worker's binding pipe (its fifth
 * standard stream, whose other end the parent alone holds) to its end, then executes `command` with `args`, the worker,
 * in its own place, the same process. The pipe ends only once the parent is gone, however it ends (a SIGKILL that runs
 * no finalizer among them), as the kernel closes the parent's end with the process; the watcher then ends the whole group
 * with SIGKILL: the worker, whatever its main thread runs (a load or a case that never yields, a mutant's), and every
 * process the worker started in its group (a property's program, a need's server), a pool such a process holds ending in
 * turn by its own workers' watchers. The watcher starts before the worker loads anything, holds none of the worker's
 * other streams and reads nothing but the end; while the parent lives the pool ends a worker's group itself (endGroup),
 * the watcher with it.
 */
const WORKER_LAUNCH =
	'{ while read -r _; do :; done; kill -KILL 0; } <&4 >/dev/null 2>&1 3<&- 4<&- & exec "$@"'

/** The shell a launch runs (WORKER_LAUNCH, RECORD_LAUNCH), and its name for itself, its `$0`. */
const LAUNCH_SHELL = { path: "/bin/sh", name: "sh" } as const

/** The start of a pool's worker, `command` with `args`, through its launch (WORKER_LAUNCH). */
export const workerLaunchOf = (
	command: string,
	args: ReadonlyArray<string>
): Readonly<{ command: string; args: ReadonlyArray<string> }> => ({
	command: LAUNCH_SHELL.path,
	args: ["-c", WORKER_LAUNCH, LAUNCH_SHELL.name, command, ...args]
})

/**
 * The worker a pool's launch starts (workerLaunchOf's inverse): its command and arguments, its start's options; none for
 * any other start. A process under the recorder (runner/recorder.ts) that opens a pool, a consumer's toolchain-test run
 * a case starts, launches each worker so, and the recorder starts that worker, a Node process, under itself, as it starts
 * every Node child, never the launch's shell and all it runs under strace(1): traced, the worker stopped at each call it
 * made, its every case slower many times over, and its pool, waiting for the worker's own end, waited for strace's,
 * which lasts as long as the watcher, the pool's own parent's life.
 */
export const launchedWorkerOf = (start: ChildStart): ChildStart | undefined => {
	const [flag, script, name, command, ...args] = start.args
	return start.command === LAUNCH_SHELL.path &&
		flag === "-c" &&
		script === WORKER_LAUNCH &&
		name === LAUNCH_SHELL.name &&
		command !== undefined
		? { command, args, options: start.options }
		: undefined
}

/** Makes a call's arguments over in place to start `start` (startOf's inverse), keeping what follows its options. */
export const restarted = (args: Array<unknown>, start: ChildStart): void => {
	const listed = isList(args[1])
	if (!listed) {
		args.splice(1, 0, [])
	}
	args[0] = start.command
	args[1] = [...start.args]
}

/** An options object's field, none where the options are none or lack it. */
export const optionOf = (options: unknown, name: string): unknown =>
	typeof options === "object" && options !== null ? Reflect.get(options, name) : undefined

/** A word quoted for sh(1): every character its own, a single quote closed, escaped and opened again. */
export const shellQuoted = (word: string): string => {
	let quoted = "'"
	for (const character of word) {
		quoted += character === "'" ? "'\\''" : character
	}
	return `${quoted}'`
}

/** Words joined by one space, as a shell reads a command's words and as Node joins a shell child's. */
export const wordsJoined = (words: ReadonlyArray<string>): string => {
	let joined = ""
	for (const word of words) {
		joined = joined === "" ? word : `${joined} ${word}`
	}
	return joined
}

/** Whether a child's options run it through a shell. */
export const throughShell = (options: unknown): boolean => Boolean(optionOf(options, "shell"))

/** The search path a child's options give it: its own environment's PATH, else that of `environment`, this process's. */
export const searchPathOf = (options: unknown, environment: object): string => {
	const env = optionOf(options, "env")
	const own: unknown = Reflect.get(
		typeof env === "object" && env !== null ? env : environment,
		"PATH"
	)
	return typeof own === "string" ? own : ""
}

/** The working directory a child's options give it: their cwd, else this process's. */
export const cwdOf = (options: unknown): string => {
	const cwd = pathOf(optionOf(options, "cwd"))
	return cwd ?? process.cwd()
}
