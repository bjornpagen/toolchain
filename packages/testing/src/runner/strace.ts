import { regex } from "arkregex"
import { Array as Arr, String as Str } from "effect"
import { isLive } from "#runner/intercept.ts"
import { type Outcome, READ_KINDS } from "#traces.ts"

/**
 * A child process's acts on the file system, read from strace(1)'s trace of it and of every process it starts (`strace
 * -f -y`): which paths it read, listed or probed (KeyedRead), which it made, and so are the starting process's own data,
 * and which it read that are the machine's live state (/proc, /sys, /dev: a runtime's look at itself, its CPUs and
 * cgroup, its terminal), which no key holds and which the runner assumes change no verdict. The guard (runner/observe.ts)
 * starts a property's child processes that are not Node under strace, its trace written to a file of its child's record
 * directory, and reads it here once the child has exited (runner/child-record.ts), through the reader a worker gives it once
 * its own modules have loaded (worker.ts); a Node child records its own (runner/recorder.ts), as this reads a trace.
 */

/**
 * What a runner's keyable read reads: a file-system read of its path (traces.ts READ_KINDS: a file's bytes, a directory's
 * entries, a path's presence, where it resolves to, a link's text), or, for a connection to one of the run's own
 * PostgreSQL servers (`postgres`, its path empty), the installation that serves it.
 */
export const RUNNER_READ_KINDS = [...READ_KINDS, "postgres"] as const

/**
 * One keyable read of the runner's: what it reads (RUNNER_READ_KINDS) of its absolute path, and what it found there when
 * it was made (traces.ts Outcome; a connection's, `present`: the server it reached).
 */
export type KeyedRead = Readonly<{
	kind: (typeof RUNNER_READ_KINDS)[number]
	path: string
	outcome: Outcome
}>

/** The key a read is kept once under: its kind, what it found and its path, so a path found both ways is kept both ways. */
export const readKeyOf = (read: KeyedRead): string =>
	`${read.kind}\u0000${read.outcome}\u0000${read.path}`

/** A path a child made: a file it created or wrote, a directory it made, a name it renamed or linked to. */
export type Made = Readonly<{ path: string; directory: boolean }>

/** What a child's trace says it did: its keyable reads, and what it made. */
export type ChildActs = Readonly<{ reads: ReadonlyArray<KeyedRead>; made: ReadonlyArray<Made> }>

/** A finished call of a trace's line: its process, its name, its arguments' text and its result's text. */
type Call = Readonly<{ name: string; args: string; result: string }>

/** A line of a call that ran to its end at once: `<pid> <name>(<args>) = <result>`. */
const WHOLE = regex("^([0-9]+) ([a-z0-9_]+)\\((.*)\\) += (.*)$")

/** A line of a call another thread's interrupted: `<pid> <name>(<args> <unfinished ...>`. */
const UNFINISHED = regex("^([0-9]+) ([a-z0-9_]+)\\((.*) <unfinished \\.\\.\\.>$")

/** A line that ends an interrupted call: `<pid> <... <name> resumed><rest>) = <result>`. */
const RESUMED = regex("^([0-9]+) <\\.\\.\\. ([a-z0-9_]+) resumed>(.*)\\) += (.*)$")

/**
 * The calls of a trace in progress interrupted by another thread's, not resumed yet: each call's arguments so far, by
 * its process and name (`<pid> <name>`). A trace read so far (straceSoFarOf) hands them to its next reading, where the
 * call resumes.
 */
export type Unfinished = ReadonlyMap<string, string>

/**
 * The calls of a trace's lines, each whole, and the calls left unfinished: a call interrupted by another thread's is
 * joined with its resumption, by process and name, `unfinished` those its earlier lines began; a line of no call (a
 * signal, an exit) is none.
 */
const callsOf = (
	lines: ReadonlyArray<string>,
	unfinished: Unfinished
): Readonly<{ calls: ReadonlyArray<Call>; unfinished: Unfinished }> => {
	const calls: Array<Call> = []
	const pending = new Map(unfinished)
	for (const line of lines) {
		const whole = WHOLE.exec(line)
		if (whole !== null) {
			const [, , name, args, result] = whole
			calls.push({ name, args, result })
			continue
		}
		const begun = UNFINISHED.exec(line)
		if (begun !== null) {
			const [, pid, name, args] = begun
			pending.set(`${pid} ${name}`, args)
			continue
		}
		const resumed = RESUMED.exec(line)
		if (resumed !== null) {
			const [, pid, name, rest, result] = resumed
			const first = pending.get(`${pid} ${name}`)
			if (first !== undefined) {
				pending.delete(`${pid} ${name}`)
				calls.push({ name, args: `${first}${rest}`, result })
			}
		}
	}
	return { calls, unfinished: pending }
}

/**
 * A quoted C string's escapes as strace writes them: `\"`, `\\`, `\n`, `\t`, `\xHH` and octal `\NNN`; made anew for each
 * string read, since a global pattern keeps where it stopped.
 */
const escapesIn = () => regex('\\\\(x[0-9a-fA-F]{2}|[0-7]{1,3}|[\\\\"ntrvfab])', "g")

/** The character one escape's code (escapesIn's capture) stands for. */
const escaped = (code: string): string => {
	switch (code) {
		case "n":
			return "\n"
		case "t":
			return "\t"
		case "r":
			return "\r"
		case "v":
			return "\v"
		case "f":
			return "\f"
		case "a":
			return "\u0007"
		case "b":
			return "\b"
		case "\\":
			return "\\"
		case '"':
			return '"'
		default:
			return String.fromCharCode(
				Str.startsWith("x")(code)
					? Number.parseInt(Str.slice(1)(code), 16)
					: Number.parseInt(code, 8)
			)
	}
}

/** The text a C string literal's body stands for: each escape (escapesIn) the character it names. */
const unquoted = (body: string): string => {
	const pattern = escapesIn()
	let text = ""
	let from = 0
	for (let found = pattern.exec(body); found !== null; found = pattern.exec(body)) {
		text += Str.slice(from, found.index)(body) + escaped(found[1])
		from = found.index + found[0].length
	}
	return text + Str.slice(from)(body)
}

/** A call's first quoted string argument, the path it names, and the directory a relative one is read from. */
const PATH_ARGUMENT = regex('^(?:(?:AT_FDCWD|[0-9]+)<([^>]*)>, )?"((?:[^"\\\\]|\\\\.)*)"')

/** A call's second quoted string argument after its first: the target of a rename or a link. */
const SECOND_PATH = regex(
	'"(?:[^"\\\\]|\\\\.)*", (?:(?:AT_FDCWD|[0-9]+)<([^>]*)>, )?"((?:[^"\\\\]|\\\\.)*)"'
)

/** A file descriptor and the path strace gives it: `<n><path>`. */
const DESCRIPTOR = regex("^[0-9]+<([^>]*)>")

/** The absolute path a call names: its own when absolute, else read from the directory before it. */
const absolute = (directory: string | undefined, path: string): string => {
	const resolve = process.getBuiltinModule("node:path").resolve
	return directory === undefined ? resolve(path) : resolve(directory, path)
}

/** A call's path argument, absolute, or none where it names none (a call on a descriptor alone). */
const pathOfCall = (call: Call): string | undefined => {
	const found = PATH_ARGUMENT.exec(call.args)
	if (found === null) {
		return undefined
	}
	const [, directory, quoted] = found
	const path = unquoted(quoted)
	return path === "" ? undefined : absolute(directory, path)
}

/** Whether a call succeeded: its result no failure (`-1 ENOENT …`). */
const succeeded = (call: Call): boolean => !Str.startsWith("-1")(call.result)

/** A failed call's result that found nothing at its path: no entry, or a component of it no directory. */
const ABSENT = regex("^-1 (?:ENOENT|ENOTDIR) ")

/** What a call found at its path (traces.ts Outcome): nothing where it failed for no entry (ABSENT), else something. */
const outcomeOfCall = (call: Call): Outcome => (ABSENT.test(call.result) ? "absent" : "present")

/** The calls whose path a child probes for its presence and kind: stats and accesses. */
const PROBES: ReadonlySet<string> = new Set([
	"newfstatat",
	"fstatat64",
	"statx",
	"stat",
	"lstat",
	"stat64",
	"lstat64",
	"access",
	"faccessat",
	"faccessat2"
])

/** The calls that read a symbolic link's text at their path. */
const LINK_READS: ReadonlySet<string> = new Set(["readlink", "readlinkat"])

/** The calls that make a directory at their path. */
const MAKE_DIRECTORY: ReadonlySet<string> = new Set(["mkdir", "mkdirat"])

/** The calls whose second path a child makes: a rename's target, a link's or a symbolic link's name. */
const MAKE_SECOND: ReadonlySet<string> = new Set([
	"rename",
	"renameat",
	"renameat2",
	"link",
	"linkat",
	"symlink",
	"symlinkat"
])

/** Whether open's flags, as strace writes them, write or create. */
const WRITES = regex("O_WRONLY|O_RDWR|O_CREAT|O_TRUNC")

/** What a trace's whole calls say its child did (ChildActs; straceActsOf). */
const actsOfCalls = (calls: ReadonlyArray<Call>): ChildActs => {
	const reads = new Map<string, KeyedRead>()
	const made: Array<Made> = []
	const read = (
		kind: "file" | "directory" | "presence" | "link",
		path: string | undefined,
		outcome: Outcome
	): void => {
		if (path !== undefined && !isLive(path)) {
			const one: KeyedRead = { kind, path, outcome }
			reads.set(readKeyOf(one), one)
		}
	}
	for (const call of calls) {
		const path = pathOfCall(call)
		if (call.name === "openat" || call.name === "open" || call.name === "creat") {
			if (call.name === "creat" || WRITES.test(call.args)) {
				if (path !== undefined && succeeded(call)) {
					made.push({ path, directory: false })
				}
				continue
			}
			if (!succeeded(call)) {
				read("presence", path, outcomeOfCall(call))
				continue
			}
			read(Str.includes("O_DIRECTORY")(call.args) ? "directory" : "file", path, "present")
			continue
		}
		if (call.name === "execve" || call.name === "execveat") {
			read(succeeded(call) ? "file" : "presence", path, outcomeOfCall(call))
			continue
		}
		if (call.name === "getdents64" || call.name === "getdents") {
			const listed = DESCRIPTOR.exec(call.args)
			if (listed !== null) {
				read("directory", listed[1], "present")
			}
			continue
		}
		if (PROBES.has(call.name)) {
			read("presence", path, outcomeOfCall(call))
			continue
		}
		if (LINK_READS.has(call.name)) {
			read("link", path, outcomeOfCall(call))
			continue
		}
		if (MAKE_DIRECTORY.has(call.name) && path !== undefined && succeeded(call)) {
			made.push({ path, directory: true })
			continue
		}
		if (MAKE_SECOND.has(call.name) && succeeded(call)) {
			const second = SECOND_PATH.exec(call.args)
			if (second !== null) {
				made.push({ path: absolute(second[1], unquoted(second[2])), directory: false })
			}
		}
	}
	return { reads: [...reads.values()], made }
}

/**
 * What a child's trace says it did (ChildActs), its own data among its reads (ownedOut takes it out): each file it opened
 * to read (its bytes), each directory it opened or listed (its entries), each path it probed or failed to open (its
 * presence), each link it read (its text), each program it executed (its bytes), and each path it created, wrote, made,
 * renamed or linked to; its reads of the machine's live state are none of them.
 */
export const straceActsOf = (text: string): ChildActs =>
	actsOfCalls(callsOf(Str.split("\n")(text), new Map()).calls)

/**
 * What a live child's trace holds from where its last reading stopped (`text`, its trace past that point), its calls
 * `unfinished` there carried in: the acts of the calls of its lines that have ended (ChildActs, as straceActsOf reads a
 * whole trace; strace writes a line out whole once its call has answered or another thread's interrupts it), the calls
 * still unfinished, which the next reading resumes, and how many bytes of the text, encoded as the trace holds it
 * (UTF-8), those lines take, where the next reading goes on. The guard reads a live child's trace so at each drain
 * (runner/observe.ts guardDrain), so the reads a traced child that outlives its unit made up to then are the unit's,
 * keyed, as a Node child's record is read so far (runner/child-record.ts RecordSoFar).
 */
export type TraceSoFar = Readonly<{ acts: ChildActs; unfinished: Unfinished; taken: number }>

/** A live child's trace from where its last reading stopped (TraceSoFar). */
export const straceSoFarOf = (text: string, unfinished: Unfinished): TraceSoFar => {
	const lines = Str.split("\n")(text)
	const ended = Arr.dropRight(lines, 1)
	const read = callsOf(ended, unfinished)
	return {
		acts: actsOfCalls(read.calls),
		unfinished: read.unfinished,
		taken: new TextEncoder().encode(
			Arr.join(
				Arr.map(ended, (line) => `${line}\n`),
				""
			)
		).length
	}
}

/**
 * A child's acts with its own data taken out: each read, once, of a path it did not make itself (a file it made, or any
 * path under a directory it made), whatever process of its tree made it and whenever, its reads and its making read off
 * its trace or its record alike.
 */
export const ownedOut = (acts: ChildActs): ChildActs => {
	const madeFiles = new Set<string>()
	const madeDirectories = new Set<string>()
	for (const one of acts.made) {
		;(one.directory ? madeDirectories : madeFiles).add(one.path)
	}
	const dirname = process.getBuiltinModule("node:path").dirname
	const isMade = (path: string): boolean => {
		if (madeFiles.has(path)) {
			return true
		}
		let at = path
		for (;;) {
			if (madeDirectories.has(at)) {
				return true
			}
			const up = dirname(at)
			if (up === at) {
				return false
			}
			at = up
		}
	}
	const kept = new Map<string, KeyedRead>()
	for (const one of acts.reads) {
		if (!isMade(one.path)) {
			kept.set(readKeyOf(one), one)
		}
	}
	return { reads: [...kept.values()], made: acts.made }
}
