import { regex } from "arkregex"
import { Array as Arr, ConfigProvider, Effect, Record as Rec, Schema, String as Str } from "effect"
import { element, finite } from "#gen.ts"
import { waitingOn } from "#live.ts"
import type { CheckoutDir } from "#mutate/checkout.ts"
import {
	cacheEnvironment,
	cacheNamedFor,
	cacheVariable,
	toolchainTestCache
} from "#runner/cache-home.ts"
import { ran } from "#runner/consumer.fixtures.ts"
import { traceHeldBytes, traceReadChunkBytes } from "#runner/limits.ts"
import { unwatched } from "#runner/observe.ts"
import { PUNCH_BYTES } from "#runner/trace-reading.ts"
import {
	EXECUTES,
	LINK_READS,
	LISTS,
	MAKE_DIRECTORY,
	MAKE_SECOND,
	OPENS,
	PROBES
} from "#runner/traced-calls.ts"

/**
 * What the trace reader's properties (trace-reader.test.ts) run: a child under the checkout's strace prefix doing one
 * call its trace is not read for; and, in a fresh Node process that installs the checkout's guard as a worker does,
 * a traced child that writes its trace at strace's own pace for minutes' worth of bytes, and one that writes bytes no
 * reader can read into its own record directory.
 */

/**
 * One call of a child's that names a path and that no reading of its trace reads (runner/strace.ts): `trace=%file`
 * traced every one.
 */
const UNREAD_CALLS = ["chmod", "utime", "unlink", "rmdir", "truncate", "chdir", "chown"] as const

type UnreadCall = (typeof UNREAD_CALLS)[number]

/** Every case: each call. */
export const unreadCalls = finite((source): UnreadCall => source.draw(element(UNREAD_CALLS)))

/** The path every probe of these programs stats, which is never there. */
const PROBED = "/nonexistent-trace-reader-probe"

/** perl's statement making `call` on a path that is not there. */
const perlOf = (call: UnreadCall): string => {
	switch (call) {
		case "chmod":
			return 'chmod 0644, "/nonexistent-x"'
		case "utime":
			return 'utime undef, undef, "/nonexistent-x"'
		case "unlink":
			return 'unlink "/nonexistent-x"'
		case "rmdir":
			return 'rmdir "/nonexistent-x"'
		case "truncate":
			return 'truncate "/nonexistent-x", 0'
		case "chdir":
			return 'chdir "/nonexistent-x"'
		case "chown":
			return 'chown 0, 0, "/nonexistent-x"'
	}
}

/** Every call a trace is read for (runner/traced-calls.ts). */
const READ_CALLS: ReadonlySet<string> = new Set([
	...OPENS,
	...EXECUTES,
	...LISTS,
	...PROBES,
	...LINK_READS,
	...MAKE_DIRECTORY,
	...MAKE_SECOND
])

/** A trace line's call: `<pid> <name>(` or `<pid> <... <name> resumed>`. */
const CALL = regex("^[0-9]+ (?:<\\.\\.\\. )?([a-z0-9_]+)")

/**
 * The program that runs perl under strace with the checkout's prefix (`checkout`'s runner/intercept.ts STRACE_PREFIX),
 * its trace written to its first argument, perl's program its second.
 */
const filterProgramOf = (checkout: CheckoutDir): string =>
	Arr.join(
		[
			`import { STRACE, STRACE_PREFIX } from "${process.getBuiltinModule("node:url").pathToFileURL(`${checkout}/src/runner/intercept.ts`).href}"`,
			'const child = await import("node:child_process")',
			'child.spawnSync(STRACE, [...STRACE_PREFIX, process.argv[2], "--", "perl", "-e", process.argv[3]], { cwd: "/", stdio: "ignore" })',
			""
		],
		"\n"
	)

/**
 * What a trace under the checkout's prefix holds of perl making `call` and then statting a path that is not there, in
 * `directory` (filterProgramOf, run by Node's spawn as it was before the guard wrapped it, so the worker's guard traces
 * nothing of it): the calls it names that no reading reads, and whether it holds the stat.
 */
export const tracedOf = (directory: string, checkout: CheckoutDir, call: UnreadCall) =>
	Effect.gen(function* () {
		const fs = process.getBuiltinModule("node:fs")
		const trace = `${directory}/perl.trace`
		fs.writeFileSync(`${directory}/filter.mjs`, filterProgramOf(checkout))
		yield* Effect.callback<void>((resume) => {
			const started = unwatched.spawn(
				process.execPath,
				[
					"--disable-warning=ExperimentalWarning",
					`${directory}/filter.mjs`,
					trace,
					`${perlOf(call)}; -e "${PROBED}"`
				],
				{ cwd: directory, stdio: "ignore" }
			)
			started.once("error", (cause) => {
				resume(Effect.die(cause))
			})
			started.once("close", () => {
				resume(Effect.void)
			})
		})
		const lines = Str.split("\n")(fs.readFileSync(trace, "utf8"))
		const unread = new Set<string>()
		for (const line of lines) {
			const found = CALL.exec(line)
			if (found !== null && !READ_CALLS.has(found[1])) {
				unread.add(found[1])
			}
		}
		return {
			unread: [...unread],
			probed: Arr.some(lines, (line) => Str.includes(`"${PROBED}"`)(line))
		}
	})

/**
 * The apparent bytes the chatty child's trace reaches before the program ends it: past V8's longest string,
 * 2^29 - 24 characters (536,870,888), so a whole read of it, as the guard read an ended child's before, fails
 * (ERR_STRING_TOO_LONG, ISEE-PARTS 2026-12-05).
 */
const VOLUME_BYTES = 600_000_000

/**
 * How the chatty child's path stands, as its stat sees it every link followed (traces.ts Presence): not there, or a
 * directory a kilobyte deep under the case's own.
 */
const STANDINGS = ["absent", "directory"] as const

type Standing = (typeof STANDINGS)[number]

/** Every case: each standing of the chatty child's path. */
export const standings = finite((source): Standing => source.draw(element(STANDINGS)))

/** The tail of the path the chatty child stats, about a kilobyte long, so its trace's lines are long ones. */
const CHATTY_TAIL = Str.repeat(100)("/abcdefghi")

/**
 * What outruns the reader: junk no reader can read past, written into a file of the child's record directory by the
 * traced child itself or by a process it forked, or appended by the child to its own trace, the file its strace
 * writes. That third writer was four tracees statting distinct paths of 4 KB, whose one strace was to write its trace
 * faster than the reader parsed it; at a load of about 300 the reader kept up with it for the program's two minutes and
 * no bound was passed (2026-12-09), so a case passed only where the reader was the slower. Junk in the trace outruns
 * any reader, at any pace.
 */
const WRITERS = ["the child", "a grandchild", "the child, into its trace"] as const

type Writer = (typeof WRITERS)[number]

/** Every case: each writer. */
export const writers = finite((source): Writer => source.draw(element(WRITERS)))

/** The program's preamble: the checkout's guard installed, its reader given it, its modules and Node's imported. */
const preambleOf = (checkout: CheckoutDir): ReadonlyArray<string> => {
	const url = (module: string) =>
		process.getBuiltinModule("node:url").pathToFileURL(`${checkout}/src/runner/${module}`).href
	return [
		`import { guardInstalled, guardWindow, guardDrain, guardChildren } from "${url("observe.ts")}"`,
		"guardInstalled(() => undefined)",
		`const { childReader } = await import("${url("child-record.ts")}")`,
		`const { childRecordRoot } = await import("${url("trace-reading.ts")}")`,
		"guardChildren(childReader)",
		'const fs = await import("node:fs")',
		'const child = await import("node:child_process")',
		"const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))",
		"let failure = null",
		"process.on('uncaughtException', (error) => { failure = failure ?? String(error && error.message) })",
		"const root = childRecordRoot()",
		"fs.mkdirSync(root, { recursive: true })",
		"const own = (kid) => { try { const words = fs.readFileSync('/proc/' + kid.pid + '/cmdline', 'utf8').split('\\0'); const trace = words.find((word) => word.startsWith(root + '/')); return trace === undefined ? undefined : trace.slice(root.length + 1).split('/')[0] } catch { return undefined } }",
		"const filesOf = (dir) => { let held = 0; let apparent = 0; try { for (const name of fs.readdirSync(dir)) { try { const stat = fs.statSync(dir + '/' + name); held += stat.blocks * 512; apparent += stat.size } catch {} } } catch {} return { held, apparent } }"
	]
}

/**
 * The volume program: a traced perl that, as fast as strace lets it, makes two calls no reading reads (chmod, utime)
 * and stats a long path that is not there, as a sandboxed server's statx loop did; the program samples what the
 * child's record directory holds on the disk every 100 ms until its trace's apparent bytes pass VOLUME_BYTES (or five
 * minutes pass), drains once while the child runs, what the directory holds sampled just before and just after that
 * drain, ends it, drains again, and prints what it saw.
 */
const volumeProgramOf = (checkout: CheckoutDir, probe: string): string =>
	Arr.join(
		[
			...preambleOf(checkout),
			`const probe = "${probe}"`,
			"guardWindow({ kind: 'open', property: 'planted' })",
			"const kid = child.spawn('perl', ['-e', 'my $p = shift; while (1) { chmod 0644, \"/nonexistent-x\"; utime undef, undef, \"/nonexistent-x\"; -e $p }', probe], { cwd: '/', stdio: 'ignore' })",
			"const isExited = () => kid.exitCode !== null || kid.signalCode !== null",
			"let dir = undefined",
			"let held = 0",
			"let apparent = 0",
			"const began = Date.now()",
			"const until = began + 300_000",
			`while (apparent < ${String(VOLUME_BYTES)} && !isExited() && failure === null && Date.now() < until) { await sleep(100); dir = dir ?? own(kid); if (dir === undefined) continue; const now = filesOf(root + '/' + dir); held = Math.max(held, now.held); apparent = now.apparent }`,
			"const around = () => (dir === undefined ? { held: 0, apparent: 0 } : filesOf(root + '/' + dir))",
			"const before = around()",
			"const reads = []",
			"try { reads.push(...guardDrain().reads) } catch (error) { failure = failure ?? String(error.message) }",
			"const after = around()",
			"if (!isExited()) { kid.kill(); while (!isExited()) await sleep(50) }",
			"await sleep(10)",
			"try { reads.push(...guardDrain().reads) } catch (error) { failure = failure ?? String(error.message) }",
			"guardWindow({ kind: 'closed' })",
			"const probed = [...new Set(reads.filter((read) => read.path === probe).map((read) => read.kind + ' ' + read.outcome))]",
			"console.log(JSON.stringify({ held, apparent, before, after, probed, directory: dir === undefined ? '' : root + '/' + dir, gone: dir !== undefined && !fs.existsSync(root + '/' + dir), failure }))",
			"process.exit(0)",
			""
		],
		"\n"
	)

/** The shell loop that writes the junk: 8 MiB of zeros into the record directory `$d` each 50 ms. */
const JUNK_LOOP = 'while :; do head -c 8388608 /dev/zero; sleep 0.05; done > "$d/junk"'

/**
 * perl's program for a child that appends 8 MiB of zeros to its own trace each 50 ms: the file its parent strace
 * writes, the word after `-o` in /proc/<ppid>/cmdline. Its write and its select are calls strace does not trace
 * (runner/traced-calls.ts), so no line of strace's ends past the zeros.
 */
const INTO_ITS_TRACE =
	'open(my $c, "<", "/proc/" . getppid() . "/cmdline") or die; my @w = split chr(0), do { local $/; <$c> }; my $f; for my $i (0 .. $#w - 1) { if ($w[$i] eq "-o") { $f = $w[$i + 1]; last } } open(my $o, ">>", $f) or die; my $z = chr(0) x 8388608; while (1) { syswrite($o, $z); select(undef, undef, undef, 0.05) }'

/**
 * The junk program: a traced bash that finds its own record directory (its parent strace's `-o`) and writes 8 MiB of
 * zeros into a file there each 50 ms, or a traced perl that appends them to that `-o` file itself (INTO_ITS_TRACE),
 * bytes no reader can read past (no line ends); the program drains every 100 ms
 * until a reading fails (or the file passes three bounds, or two minutes pass), then waits up to 10 s for the child to
 * end of itself, ends it if it has not, and prints the failure, with the directory's path taken out, and whether the
 * child was killed before the program ended it.
 */
const junkProgramOf = (checkout: CheckoutDir, writer: Writer): string =>
	Arr.join(
		[
			...preambleOf(checkout),
			"guardWindow({ kind: 'open', property: 'planted' })",
			writer === "the child, into its trace"
				? `const kid = child.spawn('perl', ['-e', '${INTO_ITS_TRACE}'], { cwd: '/', stdio: 'ignore' })`
				: `const kid = child.spawn('bash', ['-c', 'd=$(dirname "$(tr "\\\\0" "\\\\n" < /proc/$PPID/cmdline | grep -m1 /strace-)"); ${writer === "the child" ? JUNK_LOOP : `(${JUNK_LOOP}) & wait`}'], { cwd: '/', stdio: 'ignore' })`,
			"const isExited = () => kid.exitCode !== null || kid.signalCode !== null",
			"let dir = undefined",
			"const until = Date.now() + 120_000",
			`while (failure === null && Date.now() < until) { await sleep(100); dir = dir ?? own(kid); try { guardDrain() } catch (error) { failure = failure ?? String(error.message) } if (dir !== undefined && filesOf(root + '/' + dir).apparent > ${String(3 * traceHeldBytes)}) break }`,
			"const ending = Date.now() + 10_000",
			"while (!isExited() && Date.now() < ending) await sleep(50)",
			"const killed = isExited()",
			"if (!isExited()) { kid.kill('SIGKILL'); while (!isExited()) await sleep(50) }",
			"await sleep(10)",
			"guardWindow({ kind: 'closed' })",
			"console.log(JSON.stringify({ failure: failure === null || dir === undefined ? failure : failure.replaceAll(root + '/' + dir, '<dir>'), killed }))",
			"process.exit(0)",
			""
		],
		"\n"
	)

/** Whether a failure is the TraceBound of junk in the child's record directory. */
const junkBound = (failure: string): boolean =>
	Str.startsWith("TraceBound: <dir>/junk, of the watched child `spawn bash`, held ")(failure)

/** Whether a failure is the TraceBound of the child's own trace, the zeros appended to it. */
const straceBound = (failure: string): boolean =>
	Str.startsWith("TraceBound: <dir>/strace-")(failure) &&
	Str.includes(", of the watched child `spawn perl`, held ")(failure)

/** The bytes a TraceBound names its worker's traces held together (runner/trace-reading.ts traceBoundText). */
const HELD = regex("traces ([0-9]+) together")

/**
 * What storms under one strace: one process statting one path, whose lines are whole; four, whose lines interleave as
 * strace's beginnings and resumptions; or a shell running a new stat(1) each turn, each process its own addresses and
 * descriptors (ASLR), so its calls are alike only canonically.
 */
const STORMS = ["one process", "four processes", "a process a turn"] as const

type Storm = (typeof STORMS)[number]

/** Every case: each storm. */
export const storms = finite((source): Storm => source.draw(element(STORMS)))

/**
 * The storm program: a traced storm (Storm) as fast as strace lets it (a server's statx loop, a thread pool's, a
 * script's processes), for ten seconds; the program's own CPU over them (its reader thread's, nearly all) and
 * strace's user CPU over the same (/proc/<pid>/stat, its 14th field, in clock ticks of 10 ms), with the trace's bytes.
 */
const stormProgramOf = (checkout: CheckoutDir, tracees: Storm): string =>
	Arr.join(
		[
			...preambleOf(checkout),
			"guardWindow({ kind: 'open', property: 'planted' })",
			tracees === "a process a turn"
				? "const kid = child.spawn('bash', ['-c', 'while :; do /usr/bin/stat -c %s /etc/hostname; done'], { cwd: '/', stdio: 'ignore' })"
				: `const kid = child.spawn('perl', ['-e', 'for (2 .. ${tracees === "one process" ? "1" : "4"}) { last unless fork } while (1) { -e "/nonexistent-storm" }'], { cwd: '/', stdio: 'ignore' })`,
			"const straceUser = () => { try { return Number(fs.readFileSync('/proc/' + kid.pid + '/stat', 'utf8').split(') ')[1].split(' ')[11]) * 10 } catch { return Number.NaN } }",
			"await sleep(1000)",
			"const cpu = process.cpuUsage()",
			"const strace = straceUser()",
			"let dir = undefined",
			"let apparent = 0",
			"for (let at = 0; at < 20 && failure === null; at += 1) { await sleep(500); dir = dir ?? own(kid); if (dir !== undefined) apparent = filesOf(root + '/' + dir).apparent }",
			"const spent = process.cpuUsage(cpu)",
			"const wrote = straceUser() - strace",
			"try { guardDrain() } catch (error) { failure = failure ?? String(error.message) }",
			"kid.kill()",
			"while (kid.exitCode === null && kid.signalCode === null) await sleep(50)",
			"guardWindow({ kind: 'closed' })",
			"console.log(JSON.stringify({ reader: (spent.user + spent.system) / 1000, strace: wrote, apparent, failure }))",
			"process.exit(0)",
			""
		],
		"\n"
	)

/** What the storm program printed (stormProgramOf): CPU milliseconds of its reader and of strace, and the trace's bytes. */
const Stormed = Schema.fromJsonString(
	Schema.Struct({
		reader: Schema.Finite,
		strace: Schema.Finite,
		apparent: Schema.Finite,
		failure: Schema.NullOr(Schema.String)
	})
)

/**
 * What the storm program (stormProgramOf) saw with the checkout's guard, against its bound: the reader's CPU over the
 * storm at most strace's own user CPU writing it (the check reads each line for no more than its writer spent writing
 * it: a line read again costs a key and a compare), the storm past a megabyte, and no failure.
 */
export const stormOf = (directory: string, checkout: CheckoutDir, tracees: Storm) =>
	Effect.gen(function* () {
		const printed = yield* printedOf(
			directory,
			"storm",
			stormProgramOf(checkout, tracees),
			"a traced statx storm"
		)
		const storm = yield* Effect.mapError(
			Schema.decodeEffect(Stormed)(printed.stdout),
			(error) =>
				`the program printed no report (${error.message}): ${printed.stdout} ${printed.stderr}`
		)
		return {
			saw: {
				withinWriter: storm.reader <= storm.strace,
				stormed: storm.apparent > 1_000_000,
				failure: storm.failure
			},
			detail: `reader ${String(storm.reader)} ms, strace ${String(storm.strace)} ms, over ${String(storm.apparent)} bytes`,
			expected: { withinWriter: true, stormed: true, failure: null }
		}
	}).pipe(Effect.orDie)

/** What a record directory held on the disk, and its files' apparent bytes, at one sample. */
const Held = Schema.Struct({ held: Schema.Finite, apparent: Schema.Finite })

/** What the volume program printed (volumeProgramOf). */
const Volume = Schema.fromJsonString(
	Schema.Struct({
		held: Schema.Finite,
		apparent: Schema.Finite,
		before: Held,
		after: Held,
		probed: Schema.Array(Schema.String),
		directory: Schema.String,
		gone: Schema.Boolean,
		failure: Schema.NullOr(Schema.String)
	})
)

/** What the junk program printed (junkProgramOf). */
const Junk = Schema.fromJsonString(
	Schema.Struct({ failure: Schema.NullOr(Schema.String), killed: Schema.Boolean })
)

/**
 * Runs `program` in `directory` as a transient unit of systemd's, no descendant of the worker that runs the case, whose
 * own guard would trace it (a process has one tracer), its wait declared (live.ts waitingOn: the case's own tree does
 * nothing while it waits), the unit stopped as the case ends; what it printed. A unit holds nothing of its starter's
 * environment, so the program is given the cache the case's own process reads (cache-home.ts cacheEnvironment): the
 * record directories its children's traces are written to are the ones the case looks for, whichever cache the run
 * that holds the case was given.
 */
const printedOf = (directory: string, name: string, program: string, on: string) =>
	Effect.gen(function* () {
		process.getBuiltinModule("node:fs").writeFileSync(`${directory}/${name}.mjs`, program)
		const unit = `trace-reader-fixtures-${process.getBuiltinModule("node:crypto").randomBytes(4).toString("hex")}.service`
		const environment = yield* cacheEnvironment
		const [, stdout, stderr] = yield* waitingOn(on)(
			ran(
				directory,
				"systemd-run",
				[
					"--user",
					"--quiet",
					"--wait",
					"--pipe",
					"--collect",
					`--unit=${unit}`,
					`--working-directory=${directory}`,
					...Arr.map(
						Rec.toEntries(environment),
						([variable, value]) => `--setenv=${variable}=${value}`
					),
					"--",
					process.execPath,
					"--disable-warning=ExperimentalWarning",
					`${directory}/${name}.mjs`
				],
				{}
			)
		).pipe(
			Effect.ensuring(Effect.ignore(ran(directory, "systemctl", ["--user", "stop", unit], {})))
		)
		return { stdout: Str.trim(stdout), stderr }
	})

/**
 * What the volume program (volumeProgramOf) saw with the checkout's guard, against what it must see, counted in the
 * trace's own bytes and never in its child's pace: what strace writes between two of the reader's passes swings with
 * the machine's load (1 to 60 MB a second within one run at load 235, 2026-12-09), so a bound of PUNCH_BYTES and two
 * periods of the run's average writes failed a reader that kept up. The most its child's record directory held on the
 * disk within traceHeldBytes; after the drain, whose reading reads every line the trace held as it began, what the
 * directory held past what the child wrote during it (what the reader read and kept unpunched) within PUNCH_BYTES and a
 * chunk (a line the reading's end cut, the blocks a punch keeps); at least PUNCH_BYTES, less that chunk, punched out
 * before that drain, so a period read the trace while the child ran; its trace's apparent bytes past VOLUME_BYTES, the
 * long path's absence read, the directory under toolchain-test's cache and not the temporary directory, gone once the
 * child ended, and no failure.
 */
export const volumeOf = (directory: string, checkout: CheckoutDir, standing: Standing) =>
	Effect.gen(function* () {
		const probe =
			standing === "absent" ? `${PROBED}${CHATTY_TAIL}` : `${directory}/deep${CHATTY_TAIL}`
		if (standing === "directory") {
			process.getBuiltinModule("node:fs").mkdirSync(probe, { recursive: true })
		}
		const printed = yield* printedOf(
			directory,
			"volume",
			volumeProgramOf(checkout, probe),
			"a traced child writing minutes' worth of trace"
		)
		const volume = yield* Effect.mapError(
			Schema.decodeEffect(Volume)(printed.stdout),
			(error) =>
				`the program printed no report (${error.message}): ${printed.stdout} ${printed.stderr}`
		)
		const cache = yield* toolchainTestCache
		const kept = volume.after.held - (volume.after.apparent - volume.before.apparent)
		const punched = volume.before.apparent - volume.before.held
		const temporary = process.getBuiltinModule("node:os").tmpdir()
		return {
			saw: {
				heldWithin: volume.held <= traceHeldBytes,
				keptByReading: kept <= PUNCH_BYTES + traceReadChunkBytes,
				readWhileRunning: punched >= PUNCH_BYTES - traceReadChunkBytes,
				pastVolume: volume.apparent >= VOLUME_BYTES,
				probed: volume.probed,
				underCache:
					Str.startsWith(`${cache}/children/`)(volume.directory) &&
					!Str.startsWith(`${temporary}/`)(volume.directory),
				gone: volume.gone,
				failure: volume.failure
			},
			detail: `held ${String(volume.held)} at most, ${String(kept)} after the drain past what was written during it, ${String(punched)} punched before it, apparent ${String(volume.apparent)}, in ${volume.directory}`,
			expected: {
				heldWithin: true,
				keptByReading: true,
				readWhileRunning: true,
				pastVolume: true,
				probed: [`presence ${standing}`],
				underCache: true,
				gone: true,
				failure: null
			}
		}
	}).pipe(Effect.orDie)

/**
 * What the junk program (junkProgramOf) saw with the checkout's guard: the failure a reading threw, which must name the
 * file, the child, and bytes past the bound, and whether the child was killed before the program ended it.
 */
export const junkOf = (directory: string, checkout: CheckoutDir, writer: Writer) =>
	Effect.gen(function* () {
		const printed = yield* printedOf(
			directory,
			"junk",
			junkProgramOf(checkout, writer),
			"a traced child writing bytes into its record directory"
		)
		const junk = yield* Effect.mapError(
			Schema.decodeEffect(Junk)(printed.stdout),
			(error) =>
				`the program printed no report (${error.message}): ${printed.stdout} ${printed.stderr}`
		)
		const failure = junk.failure ?? ""
		const held = HELD.exec(failure)
		return {
			saw: {
				named: (writer === "the child, into its trace" ? straceBound : junkBound)(failure),
				pastBound: held !== null && Number(held[1]) > traceHeldBytes,
				killed: junk.killed
			},
			detail: failure,
			expected: { named: true, pastBound: true, killed: true }
		}
	}).pipe(Effect.orDie)

/**
 * The cache the case's own process reads as it starts a program's unit: the one its run was given; one under a cache
 * home of the case's own, as a run started with a cache home of its own reads (a trial's, a consumer's); or one named
 * for such a home (cache-home.ts cacheVariable), as a worker of a mutant's image reads.
 */
const CACHES = [
	"its run's",
	"one under a cache home of the case's own",
	"one named for a cache home of the case's own"
] as const

type Cache = (typeof CACHES)[number]

/** Every case: each cache. */
export const caches = finite((source): Cache => source.draw(element(CACHES)))

/** The root program: prints where the checkout's guard keeps its children's record directories. */
const rootProgramOf = (checkout: CheckoutDir): string =>
	Arr.join(
		[
			`const { childRecordRoot } = await import("${process.getBuiltinModule("node:url").pathToFileURL(`${checkout}/src/runner/trace-reading.ts`).href}")`,
			"process.stdout.write(childRecordRoot())",
			""
		],
		"\n"
	)

/**
 * Where the root program (rootProgramOf), run as these fixtures run every program, keeps its children's record
 * directories, against where the case's own process, reading `cache`, looks for them: the children directory of its
 * run's cache, of the cache under the case's cache home, or of the directory named for that home.
 */
export const rootOf = (directory: string, checkout: CheckoutDir, cache: Cache) =>
	Effect.gen(function* () {
		const homes = { HOME: directory, XDG_CACHE_HOME: `${directory}/cache` }
		const named = yield* cacheNamedFor(homes, `${directory}/named`)
		const printed = printedOf(
			directory,
			"root",
			rootProgramOf(checkout),
			"a unit printing where it keeps its children's records"
		)
		const under = (environment: Readonly<Record<string, string>>) =>
			Effect.provideService(
				printed,
				ConfigProvider.ConfigProvider,
				ConfigProvider.fromEnvRecord(environment)
			)
		switch (cache) {
			case "its run's": {
				const own = yield* toolchainTestCache
				const root = yield* printed
				return { saw: root.stdout, expected: `${own}/children`, detail: root.stderr }
			}
			case "one under a cache home of the case's own": {
				const root = yield* under(homes)
				return {
					saw: root.stdout,
					expected: `${directory}/cache/toolchain-test/children`,
					detail: root.stderr
				}
			}
			case "one named for a cache home of the case's own": {
				const root = yield* under({ ...homes, [cacheVariable]: named })
				return { saw: root.stdout, expected: `${directory}/named/children`, detail: root.stderr }
			}
		}
	}).pipe(Effect.orDie)
