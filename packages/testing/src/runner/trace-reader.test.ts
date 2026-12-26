/**
 * The guard's traced children (runner/observe.ts) never hold the disk: strace traces exactly the calls a trace is read
 * for (runner/traced-calls.ts), so a child's other calls cost its trace nothing; the reader thread (runner/trace-reader.ts)
 * reads every live trace on from where it stopped, a chunk at a time, every period and at each drain, and punches what
 * it read out of the file, so a child writing its trace at strace's own pace for minutes holds a trace within its bound
 * on the disk (runner/limits.ts traceHeldBytes) under toolchain-test's cache, never the temporary directory, and its end
 * is read on from where the last reading stopped, never whole (a 3.45 GB trace read whole passed V8's longest string,
 * ISEE-PARTS 2026-12-05; three gates' traces of 26 to 31 GB filled /tmp the same day); and a file past its bound fails
 * its child loudly: its tree killed, the reading throwing TraceBound with the file, its bytes and the child. The programs
 * these properties run are units of systemd's, which hold nothing of their starter's environment: each is given the
 * cache its starter reads, so a case finds its child's records whichever cache its run was given. Oracle: the
 * specification, stated per property.
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	caches,
	junkOf,
	rootOf,
	standings,
	stormOf,
	storms,
	tracedOf,
	unreadCalls,
	volumeOf,
	writers
} from "#runner/trace-reader.fixtures.ts"

export const straceTracesOnlyTheCallsItsTraceIsReadFor = property.exhaust(unreadCalls, {
	box: "perl making each call that names a path and that no reading reads (chmod, utime, unlink, rmdir, truncate, chdir, chown), then a stat",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(call) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const traced = yield* tracedOf(scratch, library, call)
				assert.deepEqual(traced, { unread: [], probed: true })
			}),
	oracle: {
		kind: "specification",
		name: "a trace under the guard's prefix names no call its reading does not read, and holds the stat it does"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/intercept.ts",
			original: `\t\`trace=\${TRACED_CALLS}\`,\n`,
			replacement: '\t"trace=%file,getdents64",\n',
			why: "strace traces every call that names a path, as it did when a sandboxed server's trace filled /tmp: each call the reader reads none of costs the trace a line; every case fails, its call in the trace."
		}
	]
})

export const aChattyTracedChildHoldsItsTraceWithinItsBound = property.exhaust(standings, {
	box: "one traced child statting a kilobyte-long path, there or not, with two calls no reading reads beside, at strace's own pace until its trace passes V8's longest string",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(standing) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const volume = yield* volumeOf(scratch, library, standing)
				assert.deepEqual(volume.saw, volume.expected, volume.detail)
			}),
	oracle: {
		kind: "specification",
		name: "the trace held within traceHeldBytes on the disk, read and punched while its child runs, a reading keeping at most PUNCH_BYTES of what it read, under toolchain-test's cache, read on (never whole) at its end, its read kept, its directory gone"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/trace-reader-thread.ts",
			original: "\t\treadOn(name, ending)\n",
			replacement:
				'\t\tif (ending) {\n\t\t\tfor (const entry of fs.readdirSync(name)) {\n\t\t\t\tfs.readFileSync(path.join(name, entry), "utf8")\n\t\t\t}\n\t\t}\n\t\treadOn(name, ending)\n',
			why: "An ended child's record directory is read whole again, as the guard read it before (T-LIVETRACE's ended()): a trace past V8's longest string throws ERR_STRING_TOO_LONG at the child's exit, and the worker is lost (ISEE-PARTS, api-2's 3.45 GB trace); the program fails before it reports."
		},
		{
			file: "packages/testing/src/runner/trace-reader-thread.ts",
			original: "\t\t\t\tif (file.read - file.punched >= PUNCH_BYTES && !punched(at, file)) {\n",
			replacement:
				"\t\t\t\tif (file.read - file.punched >= Number.POSITIVE_INFINITY && !punched(at, file)) {\n",
			why: "What the reader read stays in the file: the trace holds every byte its child wrote, until the bound fails the child (or, as on /tmp, the disk fills); the property fails, nothing punched before its first drain and every byte that drain read kept."
		},
		{
			file: "packages/testing/src/runner/trace-reader-thread.ts",
			original:
				"\t\tconst waited = Atomics.waitAsync(signal, SIGNAL.clock, 0, traceReadPeriodMillis)\n\t\tvoid (waited.async ? waited.value : Promise.resolve()).then(period)\n",
			replacement: "",
			why: "A trace is read only at a drain or at its child's exit, so a unit that runs long (a sandboxed server's statx loop) holds every byte its child wrote until then; the property fails, nothing read or punched before its first drain."
		},
		{
			file: "packages/testing/src/runner/trace-reading.ts",
			original: `export const childRecordRoot = (): string => \`\${Effect.runSync(toolchainTestCache)}/children\`\n`,
			replacement: `export const childRecordRoot = (): string => \`\${process.getBuiltinModule("node:os").tmpdir()}/children\`\n`,
			why: "A child's record directory is made in the temporary directory, a tmpfs here, where three gates' traces filled /tmp; the property fails, its directory not under toolchain-test's cache."
		}
	]
})

export const aProgramsUnitKeepsItsRecordsInItsStartersCache = property.exhaust(caches, {
	box: "a program these fixtures run as a unit of systemd's, printing where the checkout's guard keeps its children's record directories, its starter reading its run's cache, one under a cache home of the case's own, or one named for that home",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(cache) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const root = yield* rootOf(scratch, library, cache)
				assert.deepEqual(root.saw, root.expected, root.detail)
			}),
	oracle: {
		kind: "specification",
		name: "the unit's record root is the children directory of the cache its starter reads"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/trace-reader.fixtures.ts",
			original:
				"\t\t\t\t\t...Arr.map(\n\t\t\t\t\t\tRec.toEntries(environment),\n\t\t\t\t\t\t([variable, value]) => `--setenv=${variable}=${value}`\n\t\t\t\t\t),\n",
			replacement: "",
			why: "A program's unit is given nothing of its starter's environment, as before: its children's records go to the account's cache, where a case whose run was given another (a kills trial under a cache of its own) never finds them, and aChattyTracedChildHoldsItsTraceWithinItsBound went red with no mutant; the cases under a cache home of their own fail."
		},
		{
			file: "packages/testing/src/runner/cache-home.ts",
			original: "\treturn { XDG_CACHE_HOME: home, ...named }\n",
			replacement: "\treturn { XDG_CACHE_HOME: `${home}/other`, ...named }\n",
			why: "The variables a unit is given name a cache home its starter does not read; every case fails, the unit's record root under another directory."
		},
		{
			file: "packages/testing/src/runner/cache-home.ts",
			original: "\treturn { XDG_CACHE_HOME: home, ...named }\n",
			replacement: "\treturn { XDG_CACHE_HOME: home }\n",
			why: "A unit is given its starter's cache home and not the cache its starter was given for it, so under a mutant's image, whose workers keep a cache of the image's own, a unit keeps its children's records under the home, where no case of the image looks; the case naming a cache for its home fails."
		}
	]
})

export const aTraceNoReaderCanReadFailsItsChildLoudly = property.exhaust(writers, {
	box: "one traced child, or a process it forked, writing 8 MiB of zeros every 50 ms into its record directory, or the child into its own trace",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(writer) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const junk = yield* junkOf(scratch, library, writer)
				assert.deepEqual(junk.saw, junk.expected, junk.detail)
			}),
	oracle: {
		kind: "specification",
		name: "a reading throws TraceBound naming the file, the child and bytes past traceHeldBytes, and the child's tree is killed"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/trace-reader-thread.ts",
			original: "\t\tif (total <= traceHeldBytes || most === undefined) {\n",
			replacement: "\t\tif (total <= 2 ** 53 || most === undefined) {\n",
			why: "No trace is held to a bound: a child writing into its record directory fills the disk, as three gates' traces filled /tmp; the property fails, nothing thrown and the child running on."
		},
		{
			file: "packages/testing/src/runner/trace-reader-thread.ts",
			original: "\t\ttreeKilled(name, directory.ended)\n",
			replacement: "",
			why: "A trace past its bound is reported but its child runs on, writing; the property fails, the child not killed."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "\t\t\t\tthrow new Error(traceBoundText(now.bound))\n",
			replacement: "",
			why: "A child failed by its bound fails nothing: the property that started it passes on a child killed under it, silently; the property fails, no reading thrown."
		}
	]
})

export const aStormCostsItsReaderNoMoreThanItsWriter = property.exhaust(storms, {
	box: "one or four traced processes statting one path, or a shell running a new stat(1) each turn, as fast as strace lets them, for ten seconds",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(tracees) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const storm = yield* stormOf(scratch, library, tracees)
				assert.deepEqual(storm.saw, storm.expected, storm.detail)
			}),
	oracle: {
		kind: "specification",
		name: "the reader's CPU over a storm at most strace's own user CPU writing it, the storm past a megabyte"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/strace.ts",
			original:
				"\t\tif (one.line.length === length && memo.scratch.compare(one.line, 0, length, 0, length) === 0) {\n",
			replacement: "\t\tif (false) {\n",
			why: "A call read again is decoded and parsed again, as every line was before: a storm costs its reader more than strace spent writing it; every case fails."
		}
	]
})
