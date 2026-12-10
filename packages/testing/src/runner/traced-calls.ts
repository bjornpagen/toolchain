/**
 * The system calls a traced child's trace is read for (runner/strace.ts actsOfCalls), by what each says of a path, and
 * the one list strace is told to trace (runner/intercept.ts STRACE_PREFIX), made of them: strace writes a line for
 * exactly the calls the reader reads, so a child's other calls (a chmod, a utime, an unlink, a statfs, a write) cost
 * its trace nothing, where `trace=%file` wrote every call that names a path. It loads nothing, so a recorder that
 * imports it (through runner/intercept.ts) is in place before any module of its child's loads.
 */

/** The calls that open a path, to read it or to write it. */
export const OPENS: ReadonlySet<string> = new Set(["openat", "open", "creat"])

/** The calls that execute a program at their path. */
export const EXECUTES: ReadonlySet<string> = new Set(["execve", "execveat"])

/** The calls that list a directory, by the descriptor it is open on. */
export const LISTS: ReadonlySet<string> = new Set(["getdents64", "getdents"])

/** The calls that read a path's status, its kind among it: stats, whose structure strace writes (VERBOSE_CALLS). */
export const STATUSES: ReadonlySet<string> = new Set([
	"newfstatat",
	"fstatat64",
	"statx",
	"stat",
	"lstat",
	"stat64",
	"lstat64"
])

/** The calls whose path a child probes for its presence: stats (STATUSES), which see its kind, and accesses. */
export const PROBES: ReadonlySet<string> = new Set([
	...STATUSES,
	"access",
	"faccessat",
	"faccessat2"
])

/** The calls that read a symbolic link's text at their path. */
export const LINK_READS: ReadonlySet<string> = new Set(["readlink", "readlinkat"])

/** The calls that make a directory at their path. */
export const MAKE_DIRECTORY: ReadonlySet<string> = new Set(["mkdir", "mkdirat"])

/** The calls whose second path a child makes: a rename's target, a link's or a symbolic link's name. */
export const MAKE_SECOND: ReadonlySet<string> = new Set([
	"rename",
	"renameat",
	"renameat2",
	"link",
	"linkat",
	"symlink",
	"symlinkat"
])

/**
 * A set of calls as strace's `-e` takes it: each marked `?`, which strace takes for a call this architecture may not
 * have, and traces where it does.
 */
const straceSetOf = (names: Iterable<string>): string => {
	let calls = ""
	for (const name of names) {
		calls = `${calls}${calls === "" ? "" : ","}?${name}`
	}
	return calls
}

/**
 * strace's `-e verbose=` set: the status calls (STATUSES), whose structure's mode states the kind a presence read saw
 * (runner/strace.ts presenceOfStatus); no other call's structure is read.
 */
export const VERBOSE_CALLS: string = straceSetOf(STATUSES)

/**
 * strace's `-e trace=` set: every call above (straceSetOf: arm64 has no open, stat or getdents, x86-64 no fstatat64).
 */
export const TRACED_CALLS: string = straceSetOf([
	...OPENS,
	...EXECUTES,
	...LISTS,
	...PROBES,
	...LINK_READS,
	...MAKE_DIRECTORY,
	...MAKE_SECOND
])
