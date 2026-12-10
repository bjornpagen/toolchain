import { regex } from "arkregex"
import { Array as Arr, Option, String as Str } from "effect"
import { contentReadOf, isLive, type SeeingCalls } from "#runner/intercept.ts"
import {
	EXECUTES,
	LINK_READS,
	LISTS,
	MAKE_DIRECTORY,
	MAKE_SECOND,
	OPENS,
	PROBES,
	STATUSES
} from "#runner/traced-calls.ts"
import {
	CONTENT_KINDS,
	type KeyedRead as FileRead,
	type Outcome,
	type OwnKind,
	type Presence
} from "#traces.ts"

/**
 * A child process's acts on the file system, read from strace(1)'s trace of it and of every process it starts (`strace
 * -f -y`): which paths it read, listed or probed (KeyedRead), which it made, and so are the starting process's own data,
 * and which it read that are the machine's live state (/proc, /sys, /dev: a runtime's look at itself, its CPUs and
 * cgroup, its terminal), which no key holds and which the runner assumes change no verdict. The guard (runner/observe.ts)
 * starts a property's child processes that are not Node under strace, its trace written to a file of its child's record
 * directory, which its reader thread reads here as it goes, a chunk at a time (runner/trace-reading.ts straceSoFarOf's
 * caller); a Node child records its own (runner/recorder.ts), as this reads a trace.
 */

/**
 * What a runner's keyable read reads beside a path's presence, whose outcome is whether something stood there: a
 * file-system read of its path (traces.ts CONTENT_KINDS: a file's bytes, a directory's entries, where it resolves to, a
 * link's text), or, for a connection to one of the run's own PostgreSQL servers (`postgres`, its path empty), the
 * installation that serves it.
 */
export const RUNNER_CONTENT_KINDS = [...CONTENT_KINDS, "postgres"] as const

/**
 * One keyable read of the runner's: what it reads (a presence, or RUNNER_CONTENT_KINDS) of its absolute path, and what
 * it found there when it was made (traces.ts KeyedRead; a connection's, `present`: the server it reached).
 */
export type KeyedRead = FileRead | Readonly<{ kind: "postgres"; path: string; outcome: "present" }>

/**
 * A read as a child's trace states it (TracedActs): what it read of its path and what its call found there, a presence
 * read what it saw; what stood there as the call saw it is no part of a trace, so its reader adds it as it reads the
 * trace (runner/trace-reader-thread.ts, intercept.ts contentReadOf), a moment after the call.
 */
type TracedFileRead =
	| Readonly<{ kind: "presence"; path: string; outcome: Presence }>
	| Readonly<{ kind: "file" | "directory" | "link"; path: string; outcome: Outcome }>

/**
 * A traced read as the guard keys it (KeyedRead): a presence as it is; any other with what stands at its path now, as
 * its trace is read (intercept.ts contentReadOf, by `calls`), a moment after its call answered.
 */
export const seenReadOf = (calls: SeeingCalls, one: TracedFileRead): FileRead =>
	one.kind === "presence" ? one : contentReadOf(calls, one.kind, one.path, one.outcome)

/** What a child's trace says it did: its reads as the trace states them (TracedFileRead), and what it made. */
export type TracedActs = Readonly<{
	reads: ReadonlyArray<TracedFileRead>
	made: ReadonlyArray<Made>
}>

/** The key a read is kept once under: its kind, what it found and its path, so a path found both ways is kept both ways. */
export const readKeyOf = (read: KeyedRead | TracedFileRead): string =>
	`${read.kind}\u0000${read.outcome}\u0000${read.path}`

/** A path a child made: a file it created or wrote, a directory it made, a name it renamed or linked to. */
export type Made = Readonly<{ path: string; directory: boolean }>

/** What a child's trace says it did: its keyable reads, and what it made. */
export type ChildActs = Readonly<{ reads: ReadonlyArray<KeyedRead>; made: ReadonlyArray<Made> }>

/** A finished call of a trace's line: its process, its name, its arguments' text and its result's text. */
type Call = Readonly<{ name: string; args: string; result: string }>

/** A line of a call that ran to its end at once: `<pid> <name>(<args>) = <result>`. */
const WHOLE = regex("^([0-9]+) ([a-z0-9_]+)\\((.*)\\) += (.*)$")

/** The tail strace writes after the arguments so far of a call another thread's interrupted. */
const UNFINISHED_TAIL = " <unfinished ...>"

/** The mark a line that resumes an interrupted call begins its call with, after its pid: `<... <name> resumed>`. */
const RESUMED_MARK = "<... "

/** What follows the name of the call a line resumes. */
const RESUMED_TAIL = " resumed>"

/**
 * The calls of a whole trace's lines, each distinct one once, each whole: a call interrupted by another thread's is
 * joined with its resumption, by process and name; a line of no call (a signal, an exit) is none (straceActsOf, the
 * reading the reader's own, straceBytesRead, answers to). Each line is told apart by its tail or its mark before any
 * pattern reads it, so a line that begins a call never meets the pattern of a whole one.
 */
const callsOf = (lines: ReadonlyArray<string>): ReadonlyArray<Call> => {
	const calls: Array<Call> = []
	const carried = { pending: new Map<string, string>(), seen: new Set<string>() }
	for (const line of lines) {
		const body = bodyOf(line, carried)
		if (body === undefined || carried.seen.has(body)) {
			continue
		}
		carried.seen.add(body)
		const whole = WHOLE.exec(`0 ${body}`)
		if (whole !== null) {
			const [, , name, args, result] = whole
			calls.push({ name, args, result })
		}
	}
	return calls
}

/**
 * The call a trace's line finishes, as one line of its own would state it (`<name>(<args>) = <result>`, no pid), by
 * plain cuts at its first space, its first parenthesis and its tails: a line that begins a call another thread's
 * interrupted is carried (its process and name, its arguments so far) and finishes none; a line that resumes one joins
 * what was carried; a line of no call (a signal, an exit) or a resumption of nothing carried finishes none.
 */
const bodyOf = (
	line: string,
	carried: Readonly<{ pending: Map<string, string> }>
): string | undefined =>
	Str.indexOf(" ")(line).pipe(
		Option.flatMap((space) => {
			const pid = Str.slice(0, space)(line)
			const rest = Str.slice(space + 1)(line)
			if (Str.endsWith(UNFINISHED_TAIL)(rest)) {
				return Option.flatMap(Str.indexOf("(")(rest), (open) => {
					carried.pending.set(
						`${pid} ${Str.slice(0, open)(rest)}`,
						Str.slice(0, rest.length - UNFINISHED_TAIL.length)(rest)
					)
					return Option.none()
				})
			}
			if (!Str.startsWith(RESUMED_MARK)(rest)) {
				return Option.some(rest)
			}
			return Option.flatMap(Str.indexOf(RESUMED_TAIL)(rest), (end) => {
				const key = `${pid} ${Str.slice(RESUMED_MARK.length, end)(rest)}`
				const first = carried.pending.get(key)
				carried.pending.delete(key)
				return first === undefined
					? Option.none()
					: Option.some(`${first}${Str.slice(end + RESUMED_TAIL.length)(rest)}`)
			})
		}),
		Option.getOrUndefined
	)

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

/**
 * What a call found at its path (traces.ts Outcome; an existence probe's Presence, an access or an open refused): nothing
 * where it failed for no entry (ABSENT), else something.
 */
const outcomeOfCall = (call: Call): Outcome => (ABSENT.test(call.result) ? "absent" : "present")

/** A status's mode as strace writes its structure (VERBOSE_CALLS): stat's `st_mode=S_IF<type>`, statx's `stx_mode=`. */
const MODE = regex("stx?_mode=S_IF([A-Z]+)")

/** The kind each type of a mode (MODE) names: a regular file, a directory, a link; any other is `other`. */
const KIND_OF_TYPE: ReadonlyMap<string, OwnKind> = new Map([
	["REG", "file"],
	["DIR", "directory"],
	["LNK", "link"]
])

/** The status calls that read a path's own status, never following a last link, whatever their flags. */
const OWN_STATUSES: ReadonlySet<string> = new Set(["lstat", "lstat64"])

/** The flag by which an fstatat or a statx reads a path's own status. */
const NOFOLLOW = regex("AT_SYMLINK_NOFOLLOW")

/**
 * What a status call saw at its path (traces.ts Presence): nothing where it failed for no entry, else the kind its mode
 * states (KIND_OF_TYPE), `other` where it failed otherwise or names another type; the path's own (`own <kind>`) where
 * the call follows no last link (OWN_STATUSES, NOFOLLOW), else every link followed, where no link stands.
 */
const presenceOfStatus = (call: Call): Presence => {
	const kind: OwnKind = ABSENT.test(call.result)
		? "absent"
		: (KIND_OF_TYPE.get(succeeded(call) ? (MODE.exec(call.args)?.[1] ?? "") : "") ?? "other")
	if (OWN_STATUSES.has(call.name) || NOFOLLOW.test(call.args)) {
		return `own ${kind}`
	}
	return kind === "link" ? "other" : kind
}

/** Whether open's flags, as strace writes them, write or create. */
const WRITES = regex("O_WRONLY|O_RDWR|O_CREAT|O_TRUNC")

/** What a trace's whole calls say its child did (TracedActs; straceActsOf). */
const actsOfCalls = (calls: ReadonlyArray<Call>): TracedActs => {
	const reads = new Map<string, TracedFileRead>()
	const made: Array<Made> = []
	const kept = (one: TracedFileRead): void => {
		if (!isLive(one.path)) {
			reads.set(readKeyOf(one), one)
		}
	}
	const read = (
		kind: "file" | "directory" | "link",
		path: string | undefined,
		outcome: Outcome
	): void => {
		if (path !== undefined) {
			kept({ kind, path, outcome })
		}
	}
	const seen = (path: string | undefined, outcome: Presence): void => {
		if (path !== undefined) {
			kept({ kind: "presence", path, outcome })
		}
	}
	for (const call of calls) {
		const path = pathOfCall(call)
		if (OPENS.has(call.name)) {
			if (call.name === "creat" || WRITES.test(call.args)) {
				if (path !== undefined && succeeded(call)) {
					made.push({ path, directory: false })
				}
				continue
			}
			if (!succeeded(call)) {
				seen(path, outcomeOfCall(call))
				continue
			}
			read(Str.includes("O_DIRECTORY")(call.args) ? "directory" : "file", path, "present")
			continue
		}
		if (EXECUTES.has(call.name)) {
			if (succeeded(call)) {
				read("file", path, "present")
			} else {
				seen(path, outcomeOfCall(call))
			}
			continue
		}
		if (LISTS.has(call.name)) {
			const listed = DESCRIPTOR.exec(call.args)
			if (listed !== null) {
				read("directory", listed[1], "present")
			}
			continue
		}
		if (STATUSES.has(call.name)) {
			seen(path, presenceOfStatus(call))
			continue
		}
		if (PROBES.has(call.name)) {
			seen(path, outcomeOfCall(call))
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
 * What a child's trace says it did (TracedActs), its own data among its reads (ownedOut takes it out): each file it opened
 * to read (its bytes), each directory it opened or listed (its entries), each path it probed or failed to open (its
 * presence), each link it read (its text), each program it executed (its bytes), and each path it created, wrote, made,
 * renamed or linked to; its reads of the machine's live state are none of them.
 */
export const straceActsOf = (text: string): TracedActs =>
	actsOfCalls(callsOf(Str.split("\n")(text)))

/** A call's acts, each with the key it is kept once under (readKeyOf; a making's madeKeyOf). */
export type KeyedActs = Readonly<{
	reads: ReadonlyArray<readonly [string, TracedFileRead]>
	made: ReadonlyArray<readonly [string, Made]>
}>

/** The key a making is kept once under: whether it is a directory, and its path. */
export const madeKeyOf = (one: Made): string => `${String(one.directory)}\u0000${one.path}`

/** One call's line as the memo keeps it: its canonical bytes (canonicalInto) and its acts. */
type Memoized = Readonly<{ line: Buffer; acts: KeyedActs }>

/**
 * What one process's reader knows of the calls it has read, across every trace it reads and every child: each call's
 * canonical line (canonicalInto: no pid, no address, no descriptor's number) and its acts, under its hash, so a call
 * read again, by any child (a server each case starts walks the same node_modules), costs its line's canonical copy,
 * hash and compare, never its parse; and the bytes it keeps, held under its `bound` (it lets every call go past it),
 * with a scratch buffer each line is made canonical in.
 */
type Memo = {
	readonly calls: Map<number, Array<Memoized>>
	kept: number
	readonly bound: number
	readonly scratch: Buffer
	hash: number
}

/** A memo that knows nothing, keeping at most `bound` bytes of lines, its scratch room for two of the longest. */
export const memoAnew = (bound: number, longest: number): Memo => ({
	calls: new Map(),
	kept: 0,
	bound,
	scratch: Buffer.alloc(2 * longest),
	hash: FNV.basis
})

/**
 * What a trace read on from where its last reading stopped carries across readings (straceBytesRead): each thread's
 * call another thread's interrupted, not resumed yet, its line's call so far (`<name>(<args so far>`) by its pid, a
 * thread being in one call at a time.
 */
export type Carried = Readonly<{ pending: Map<number, Pending> }>

/**
 * A thread's call so far, kept in a buffer of the thread's own, reused for each call it begins: its bytes, the first
 * `length` of them (`at`, while the thread is in no call: zero).
 */
type Pending = { bytes: Uint8Array; length: number }

/** What a trace's first reading carries in (Carried): nothing. */
export const carriedAnew = (): Carried => ({ pending: new Map() })

/** @formatConstant The bytes a trace's lines are cut by: newline, space, `"`, `(`, `<`, `>`, `\\`, `x` and 0. */
const BYTE = {
	newline: 10,
	space: 32,
	quote: 34,
	open: 40,
	less: 60,
	greater: 62,
	backslash: 92,
	comma: 44,
	slash: 47,
	x: 120,
	zero: 48
} as const

/** UNFINISHED_TAIL, RESUMED_MARK and RESUMED_TAIL as the bytes a trace holds. */
const TAIL_BYTES = new TextEncoder().encode(UNFINISHED_TAIL)
const MARK_BYTES = new TextEncoder().encode(RESUMED_MARK)
const RESUMED_BYTES = new TextEncoder().encode(RESUMED_TAIL)

/** The decoder of the text of a call read for the first time (UTF-8, as strace writes it). */
const UTF8 = new TextDecoder()

/** @formatConstant FNV-1a's 32-bit offset basis and prime. */
const FNV = { basis: 0x811c9dc5, prime: 0x01000193 } as const

/**
 * By the byte, 1 where it is one of `members` and 0 elsewhere: a byte's class read in one load, as the trace's per-byte
 * loops read it (canonicalInto, pidOf), where Number.between, an Order's two comparisons and the closures they make,
 * costs some twenty times as much a byte and a trace runs to gigabytes.
 */
const classOf = (members: string): Uint8Array => {
	const bytes = new TextEncoder().encode(members)
	return Uint8Array.from({ length: 256 }, (_, byte) => Number(bytes.includes(byte)))
}

/** The decimal digits, and the lowercase hexadecimal ones strace writes an address in, by the byte (classOf). */
const DIGITS = classOf("0123456789")
const HEX_DIGITS = classOf("0123456789abcdef")

/** Whether a byte is a decimal digit. */
const digit = (byte: number): boolean => DIGITS[byte] === 1

/** Whether a byte is a lowercase hexadecimal digit, as strace writes an address. */
const hexDigit = (byte: number): boolean => HEX_DIGITS[byte] === 1

/**
 * Copies `bytes[from, to)` into the memo's scratch at `at` as the call's canonical line, hashing what it copies on
 * from the memo's hash (FNV-1a, one pass for both): outside its quoted strings, an address's
 * digits (`0x…`, a buffer of the process's, which differs each run) and a descriptor's number before its path (`3</…>`,
 * which differs each process) left out, every other byte as it is, quoted strings whole (a path's bytes are the
 * call's), and a descriptor's path no reading reads (unread: an answer's, or the directory of an absolute path) left
 * out with it; where the copy ends. The reading of a call (actsOfCalls) reads no address, no descriptor's number and
 * no such path, so calls alike but for them have one canonical line and one set of acts.
 */
const canonicalInto = (
	bytes: Uint8Array,
	from: number,
	to: number,
	memo: Memo,
	at: number
): number => {
	const into = memo.scratch
	let out = at
	let hash = memo.hash
	for (let one = from; one < to; one += 1) {
		const byte = bytes[one] ?? 0
		if (byte === BYTE.quote) {
			const close = quotedEnd(bytes, one + 1, to)
			into.set(bytes.subarray(one, close), out)
			for (let copied = one; copied < close; copied += 1) {
				hash = Math.imul(hash ^ (bytes[copied] ?? 0), FNV.prime)
			}
			out += close - one
			one = close - 1
			continue
		}
		if (byte === BYTE.less) {
			const close = bytes.indexOf(BYTE.greater, one + 1)
			if (close > one && close < to && unread(bytes, close + 1, to)) {
				one = close
				continue
			}
		}
		if (digit(byte)) {
			let end = one
			while (end + 1 < to && digit(bytes[end + 1] ?? 0)) {
				end += 1
			}
			const next = bytes[end + 1] ?? 0
			if (next === BYTE.less) {
				one = end
				continue
			}
			if (byte === BYTE.zero && end === one && next === BYTE.x) {
				into[out] = BYTE.zero
				into[out + 1] = BYTE.x
				hash = Math.imul(Math.imul(hash ^ BYTE.zero, FNV.prime) ^ BYTE.x, FNV.prime)
				out += 2
				one += 1
				while (one + 1 < to && hexDigit(bytes[one + 1] ?? 0)) {
					one += 1
				}
				continue
			}
			for (; one <= end; one += 1) {
				into[out] = bytes[one] ?? 0
				hash = Math.imul(hash ^ (bytes[one] ?? 0), FNV.prime)
				out += 1
			}
			one = end
			continue
		}
		into[out] = byte
		hash = Math.imul(hash ^ byte, FNV.prime)
		out += 1
	}
	memo.hash = hash
	return out
}

/**
 * Whether a descriptor's path that ends before `at` is one no reading reads: the line's last (an answer's, `= 3</…>`),
 * or the directory of a path argument that is absolute (`<dir>, "/…"`, which the path does not read from).
 */
const unread = (bytes: Uint8Array, at: number, to: number): boolean =>
	at === to ||
	(bytes[at] === BYTE.comma &&
		bytes[at + 1] === BYTE.space &&
		bytes[at + 2] === BYTE.quote &&
		bytes[at + 3] === BYTE.slash)

/** Where the quoted string whose body begins at `from` ends: past its closing quote (an escaped one skipped), or `to`. */
const quotedEnd = (bytes: Uint8Array, from: number, to: number): number => {
	for (
		let at = bytes.indexOf(BYTE.quote, from);
		at >= 0 && at < to;
		at = bytes.indexOf(BYTE.quote, at + 1)
	) {
		let escapes = 0
		while (bytes[at - 1 - escapes] === BYTE.backslash) {
			escapes += 1
		}
		if (escapes % 2 === 0) {
			return at + 1
		}
	}
	return to
}

/** Whether `bytes[at, at + length)` holds `mark`'s first `length` bytes, compared in place. */
const markedAt = (bytes: Uint8Array, at: number, mark: Uint8Array, length: number): boolean => {
	for (let one = 0; one < length; one += 1) {
		if (bytes[at + one] !== mark[one]) {
			return false
		}
	}
	return true
}

/** The decimal number `bytes[from, to)` writes; NaN where a byte of it is no digit. */
const pidOf = (bytes: Uint8Array, from: number, to: number): number => {
	let pid = 0
	for (let at = from; at < to; at += 1) {
		const byte = bytes[at] ?? 0
		if (!digit(byte)) {
			return Number.NaN
		}
		pid = pid * 10 + byte - BYTE.zero
	}
	return pid
}

/** A call's acts with their keys (KeyedActs), read off its text (`<name>(<args>) = <result>`) by the whole-call pattern. */
const keyedActsOf = (body: string): KeyedActs => {
	const whole = WHOLE.exec(`0 ${body}`)
	if (whole === null) {
		return { reads: [], made: [] }
	}
	const [, , name, args, result] = whole
	const acts = actsOfCalls([{ name, args, result }])
	return {
		reads: Arr.map(acts.reads, (one) => [readKeyOf(one), one] as const),
		made: Arr.map(acts.made, (one) => [madeKeyOf(one), one] as const)
	}
}

/**
 * The acts of the call whose text is `text()` and whose canonical line is `memo.scratch[0, length)`: the memo's, or
 * read now and kept (the memo let go whole first where keeping it would pass its bound).
 */
const memoized = (memo: Memo, length: number, text: () => string): KeyedActs => {
	const hash = memo.hash >>> 0
	const under = memo.calls.get(hash)
	for (const one of under ?? []) {
		if (one.line.length === length && memo.scratch.compare(one.line, 0, length, 0, length) === 0) {
			return one.acts
		}
	}
	const acts = keyedActsOf(text())
	if (memo.kept + length > memo.bound) {
		memo.calls.clear()
		memo.kept = 0
	}
	const kept: Memoized = { line: Buffer.from(memo.scratch.subarray(0, length)), acts }
	memo.calls.set(hash, [...(memo.calls.get(hash) ?? []), kept])
	memo.kept += length
	return acts
}

/**
 * Reads a live child's trace on from where its last reading stopped, as its bytes (`bytes[0, length)`), what it
 * carried there carried in and on (Carried): each call its lines that have ended finish handed to `into` with its acts
 * (as straceActsOf reads a whole trace; strace writes a line out whole once its call has answered or another thread's
 * interrupts it); how many bytes those lines take, where the next reading goes on. A line is read by its bytes: its
 * pid, its tail or its mark, and its call's canonical line (canonicalInto), whose acts the memo has once any child's
 * trace held the call (Memo), so a call made again costs a copy, a hash and a compare of its line, and only a call new
 * to the memo is decoded and parsed: a reading costs O(bytes) of plain array work and O(distinct calls) of parsing.
 */
export const straceBytesRead = (
	bytes: Uint8Array,
	length: number,
	carried: Carried,
	memo: Memo,
	into: (acts: KeyedActs) => void
): number => {
	let at = 0
	for (
		let end = bytes.indexOf(BYTE.newline, at);
		end >= 0 && end < length;
		end = bytes.indexOf(BYTE.newline, at)
	) {
		const space = bytes.indexOf(BYTE.space, at)
		const from = space + 1
		const pid = space > at && space < end ? pidOf(bytes, at, space) : Number.NaN
		at = end + 1
		if (!Number.isInteger(pid)) {
			continue
		}
		if (
			bytes[end - 1] === BYTE.greater &&
			end - from > TAIL_BYTES.length &&
			markedAt(bytes, end - TAIL_BYTES.length, TAIL_BYTES, TAIL_BYTES.length)
		) {
			const begun = end - TAIL_BYTES.length - from
			const known = carried.pending.get(pid)
			const kept: Pending =
				known !== undefined && known.bytes.length >= begun
					? known
					: { bytes: new Uint8Array(Math.max(begun, 2 * (known?.bytes.length ?? 0))), length: 0 }
			kept.bytes.set(bytes.subarray(from, end - TAIL_BYTES.length))
			kept.length = begun
			carried.pending.set(pid, kept)
			continue
		}
		if (bytes[from] !== BYTE.less || !markedAt(bytes, from, MARK_BYTES, MARK_BYTES.length)) {
			memo.hash = FNV.basis
			const canonical = canonicalInto(bytes, from, end, memo, 0)
			into(memoized(memo, canonical, () => UTF8.decode(bytes.subarray(from, end))))
			continue
		}
		const nameAt = from + MARK_BYTES.length
		const nameEnd = bytes.indexOf(BYTE.space, nameAt)
		const pending = carried.pending.get(pid)
		const first =
			pending === undefined || pending.length === 0
				? undefined
				: pending.bytes.subarray(0, pending.length)
		if (
			pending === undefined ||
			first === undefined ||
			nameEnd < 0 ||
			nameEnd >= end ||
			!markedAt(bytes, nameEnd, RESUMED_BYTES, RESUMED_BYTES.length) ||
			first.indexOf(BYTE.open) !== nameEnd - nameAt ||
			!markedAt(bytes, nameAt, first, nameEnd - nameAt)
		) {
			continue
		}
		pending.length = 0
		const restAt = nameEnd + RESUMED_BYTES.length
		memo.hash = FNV.basis
		const begun = canonicalInto(first, 0, first.length, memo, 0)
		const canonical = canonicalInto(bytes, restAt, end, memo, begun)
		into(
			memoized(
				memo,
				canonical,
				() => `${UTF8.decode(first)}${UTF8.decode(bytes.subarray(restAt, end))}`
			)
		)
	}
	return at
}

/** What a live child's trace holds from where its last reading stopped, as text (straceBytesRead of its bytes). */
type TraceSoFar = Readonly<{ acts: TracedActs; taken: number }>

/** A live child's trace from where its last reading stopped, `text`, read with `memo` (TraceSoFar). */
export const straceSoFarOf = (text: string, carried: Carried, memo: Memo): TraceSoFar => {
	const bytes = new TextEncoder().encode(text)
	const reads = new Map<string, TracedFileRead>()
	const made = new Map<string, Made>()
	const taken = straceBytesRead(bytes, bytes.length, carried, memo, (acts) => {
		for (const [key, one] of acts.reads) {
			reads.set(key, one)
		}
		for (const [key, one] of acts.made) {
			made.set(key, one)
		}
	})
	return { acts: { reads: [...reads.values()], made: [...made.values()] }, taken }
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
