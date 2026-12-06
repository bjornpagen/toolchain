import { Array as Arr } from "effect"
import { element, finite } from "#gen.ts"

/**
 * What the live trace property (strace.test.ts) reads: a trace strace(1) wrote of a Node process whose thread pool
 * opened eight files at once (`strace -f -qq -y -e trace=%file,getdents64`, its paths moved under /w), so calls of two
 * threads interrupt each other's (`<unfinished ...>`, then `<... resumed>`); it lists a directory, makes one, writes a
 * file there, renames it and probes an absent path.
 */
export const LIVE_TRACE: string = Arr.join(
	[
		'604124 openat(AT_FDCWD</w>, "/w/src/f1.ts", O_RDONLY|O_CLOEXEC <unfinished ...>',
		'604121 openat(AT_FDCWD</w>, "/w/src/f2.ts", O_RDONLY|O_CLOEXEC <unfinished ...>',
		"604124 <... openat resumed>)            = 20</w/src/f1.ts>",
		'604124 statx(20</w/src/f1.ts>, "", AT_STATX_SYNC_AS_STAT|AT_EMPTY_PATH, STATX_ALL, {stx_mask=STATX_ALL|STATX_MNT_ID, stx_attributes=0, stx_mode=S_IFREG|0664, stx_size=2, ...}) = 0',
		'604124 openat(AT_FDCWD</w>, "/w/src/f4.ts", O_RDONLY|O_CLOEXEC) = 20</w/src/f4.ts>',
		'604124 statx(20</w/src/f4.ts>, "", AT_STATX_SYNC_AS_STAT|AT_EMPTY_PATH, STATX_ALL, {stx_mask=STATX_ALL|STATX_MNT_ID, stx_attributes=0, stx_mode=S_IFREG|0664, stx_size=2, ...}) = 0',
		'604124 openat(AT_FDCWD</w>, "/w/src/f5.ts", O_RDONLY|O_CLOEXEC) = 20</w/src/f5.ts>',
		'604124 statx(20</w/src/f5.ts>, "", AT_STATX_SYNC_AS_STAT|AT_EMPTY_PATH, STATX_ALL, {stx_mask=STATX_ALL|STATX_MNT_ID, stx_attributes=0, stx_mode=S_IFREG|0664, stx_size=2, ...}) = 0',
		'604124 openat(AT_FDCWD</w>, "/w/src/f6.ts", O_RDONLY|O_CLOEXEC) = 20</w/src/f6.ts>',
		'604124 statx(20</w/src/f6.ts>, "", AT_STATX_SYNC_AS_STAT|AT_EMPTY_PATH, STATX_ALL, {stx_mask=STATX_ALL|STATX_MNT_ID, stx_attributes=0, stx_mode=S_IFREG|0664, stx_size=2, ...}) = 0',
		"604121 <... openat resumed>)            = 21</w/src/f2.ts>",
		'604124 openat(AT_FDCWD</w>, "/w/src/f7.ts", O_RDONLY|O_CLOEXEC <unfinished ...>',
		'604121 statx(21</w/src/f2.ts>, "", AT_STATX_SYNC_AS_STAT|AT_EMPTY_PATH, STATX_ALL <unfinished ...>',
		"604124 <... openat resumed>)            = 20</w/src/f7.ts>",
		'604124 statx(20</w/src/f7.ts>, "", AT_STATX_SYNC_AS_STAT|AT_EMPTY_PATH, STATX_ALL, {stx_mask=STATX_ALL|STATX_MNT_ID, stx_attributes=0, stx_mode=S_IFREG|0664, stx_size=2, ...}) = 0',
		'604124 openat(AT_FDCWD</w>, "/w/src/f8.ts", O_RDONLY|O_CLOEXEC <unfinished ...>',
		"604121 <... statx resumed>, {stx_mask=STATX_ALL|STATX_MNT_ID, stx_attributes=0, stx_mode=S_IFREG|0664, stx_size=2, ...}) = 0",
		"604124 <... openat resumed>)            = 20</w/src/f8.ts>",
		'604124 statx(20</w/src/f8.ts>, "", AT_STATX_SYNC_AS_STAT|AT_EMPTY_PATH, STATX_ALL, {stx_mask=STATX_ALL|STATX_MNT_ID, stx_attributes=0, stx_mode=S_IFREG|0664, stx_size=2, ...}) = 0',
		'604123 openat(AT_FDCWD</w>, "/w/src/f3.ts", O_RDONLY|O_CLOEXEC) = 20</w/src/f3.ts>',
		'604123 statx(20</w/src/f3.ts>, "", AT_STATX_SYNC_AS_STAT|AT_EMPTY_PATH, STATX_ALL, {stx_mask=STATX_ALL|STATX_MNT_ID, stx_attributes=0, stx_mode=S_IFREG|0664, stx_size=2, ...}) = 0',
		'604121 openat(AT_FDCWD</w>, "/w/src", O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_DIRECTORY) = 20</w/src>',
		"604121 getdents64(20</w/src>, 0xf986a80008d0 /* 10 entries */, 32768) = 304",
		"604121 getdents64(20</w/src>, 0xf986a80008d0 /* 0 entries */, 32768) = 0",
		'604124 mkdirat(AT_FDCWD</w>, "/w/out", 0777) = 0',
		'604122 openat(AT_FDCWD</w>, "/w/out/x.tmp", O_WRONLY|O_CREAT|O_TRUNC|O_CLOEXEC, 0666) = 20</w/out/x.tmp>',
		'604123 renameat(AT_FDCWD</w>, "/w/out/x.tmp", AT_FDCWD</w>, "/w/out/x") = 0',
		'604121 statx(AT_FDCWD</w>, "/w/absent", AT_STATX_SYNC_AS_STAT, STATX_ALL, 0xf98745e3c570) = -1 ENOENT (No such file or directory)',
		""
	],
	"\n"
)

/** Every byte the trace is cut at between two readings, its start and its end among them. */
export const cuts = finite((source): number =>
	source.pick(0, new TextEncoder().encode(LIVE_TRACE).length)
)

/**
 * Calls whose lines differ only by what a reading never reads, each a pair of lines from two processes: a buffer's
 * address, an answer's descriptor and its path, a descriptor's number before the path of the directory it lists, and
 * the directory of an absolute path; a call begun and resumed among them.
 */
const ALIKE = [
	[
		'101 statx(AT_FDCWD</w>, "/w/a", AT_STATX_SYNC_AS_STAT, STATX_ALL, 0xf98745e3c570) = -1 ENOENT (No such file or directory)\n',
		'202 statx(AT_FDCWD</x/y>, "/w/a", AT_STATX_SYNC_AS_STAT, STATX_ALL, 0xaa0012e3c590) = -1 ENOENT (No such file or directory)\n'
	],
	[
		'101 openat(AT_FDCWD</w>, "/w/src/f1.ts", O_RDONLY|O_CLOEXEC) = 20</w/src/f1.ts>\n',
		'202 openat(AT_FDCWD</v>, "/w/src/f1.ts", O_RDONLY|O_CLOEXEC) = 7</w/src/f1.ts>\n'
	],
	[
		"101 getdents64(20</w/src>, 0xf986a80008d0 /* 10 entries */, 32768) = 304\n",
		"202 getdents64(9</w/src>, 0xab86a80018d0 /* 10 entries */, 32768) = 304\n"
	],
	[
		'101 statx(AT_FDCWD</w>, "/w/b", AT_STATX_SYNC_AS_STAT, STATX_ALL <unfinished ...>\n101 <... statx resumed>, 0xf98745e3c570) = 0\n',
		'202 statx(AT_FDCWD</w>, "/w/b", AT_STATX_SYNC_AS_STAT, STATX_ALL <unfinished ...>\n202 <... statx resumed>, 0xbb8745e3c111) = 0\n'
	]
] as const

/** Every case: each pair of lines alike but for what a reading never reads. */
export const alike = finite((source): readonly [string, string] => source.draw(element(ALIKE)))
