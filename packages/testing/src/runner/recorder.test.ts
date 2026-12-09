/**
 * A Node child's recorder (runner/recorder.ts) reads what strace(1) read of it, at no stop. The guard (runner/observe.ts)
 * keys a property's verdict by every read its children made; it read a Node child's off strace's trace until the
 * recorder, whose stops cost a traced child of grizzle's four times its plain run at load 500 (lane TRACE, 2026-11-26).
 * Each case writes a tree of its own and runs one program of the roster in it, each run by Node's spawn as it was before
 * the worker's guard (recorder.fixtures.ts). The first property runs it alone under strace, the reference, and as a
 * property starts it, through the checkout's guard (Checkout.dir, so a kill's mutant is what it loads): the keyed reads
 * of each past the runtime's own start are the same, as are how each ended and what it said, and the guard observes
 * nothing past its key. The second runs it plain and through the guard, beside the empty program: each recorder writes
 * one line a distinct read of its own, the guard traces none of the child's Node processes, another program alone and
 * each once (a traced child stops at every file call it makes, its cause stated, where a count of its context switches
 * moved with the machine's load), and the
 * child's CPU stays within twice its plain value past the recorder's own load (recorder.fixtures.ts exceededOf).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { finite } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	comparedOf,
	exceededOf,
	launches,
	otherProgramsOf,
	plainLaunch,
	programs,
	spentOf
} from "#runner/recorder.fixtures.ts"

export const aNodeChildRecordsWhatStraceReads = property.exhaust(programs, {
	box: "one Node child program in a tree of its own: a relative import, its package's imports, a package's exports, a package's legacy main, a package behind a link, a CommonJS require, a JSON module, a dynamic import, the testing library's own modules, a file's bytes, an absent file, a directory's entries, a path's status, a link's text, a real path, its own files, a Node child, another program, a worker thread, a pool's worker",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(program) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const compared = yield* comparedOf(scratch, library, program, plainLaunch)
				assert.deepEqual(compared.recorded.said, compared.traced.said)
				assert.deepEqual(compared.recorded.reads, compared.traced.reads)
				assert.equal(compared.observed, false)
			}),
	oracle: {
		kind: "second-implementation",
		name: "strace(1)'s trace of the same program run alone, read as the guard read a traced child's (runner/strace.ts)"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/observe.ts",
			original:
				"					...recorderArguments(directory, { fd: streamed.at, file: recordFileOf(sink) }),\n",
			replacement: "",
			why: "The guard starts a Node child without its recorder: nothing records what it reads, and its verdict is never kept; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original: '		"--expose-internals",\n',
			replacement: "",
			why: "A Node child's recorder cannot reach the module loader's internals: no read the loader makes outside node:fs (a module's status, a package.json's) is recorded; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original:
				'			case "internalModuleStat":\n				read(\n					"presence",\n					pathOf(args[0]),\n					answer.kind === "answered" && typeof value === "number" && STAT_ABSENCES.has(value)\n						? "absent"\n						: "present"\n				)\n',
			replacement: '			case "internalModuleStat":\n',
			why: "The loader's status reads go unrecorded: a module's presence and a package's place among the node_modules directories are no key's, so a package placed nearer the importer would not end the pass; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original: `\t\tif (!firstWalk(\`scoped\\u0000\${start}\\u0000\${found ?? ""}\`)) {\n`,
			replacement: "\t\tif (start.length >= 0) {\n",
			why: "A module's package scope lookup goes unrecorded: the package.json that decides its format, and each absent one below it, are no key's; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original: '\t\t\t\t\tread("presence", candidate, foundBy(statusOf(candidate)))\n',
			replacement: "",
			why: "A package's legacy main candidates go unrecorded: a file placed where the loader looked before the one it runs would not end the pass; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original: '					return answered("directory", name, args)\n',
			replacement: "					return undefined\n",
			why: "A directory listed goes unrecorded: its entries are no key's; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original: '			read("link", at, "present")\n			links += 1\n',
			replacement: "			links += 1\n",
			why: "realpath's walk reads a link's text unrecorded: a link pointed elsewhere would not end the pass; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original: "					args: [...recorderArguments(to, given), ...recording.rest]\n",
			replacement: "					args: recording.rest\n",
			why: "A Node child's own Node child runs unrecorded: what it reads goes unkeyed; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original: "		const trace = traceFile(call, start.command)\n",
			replacement: "		const trace = undefined\n",
			why: "A Node child's other programs run untraced: what they read goes unkeyed; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original:
				'\t\t\treturn recording.by === "another"\n\t\t\t\t? new Original(filename, options)\n',
			replacement:
				'\t\t\treturn recording.by === "another" || execArgv.length >= 0\n\t\t\t\t? new Original(filename, options)\n',
			why: "A worker thread started with arguments of its own runs unrecorded: what it reads goes unkeyed; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original: "				if (file === null || !own.has(file)) {\n",
			replacement: "				if (file !== undefined) {\n",
			why: "A child handed this thread's own recorder arguments as they are (fork's child of its parent's execArgv) is taken as another recorder's: it runs naming a descriptor it holds at no number of its own, and what it reads goes unkeyed; the property fails."
		}
	]
})

/**
 * A Node child records what strace reads of it however a property starts it: through execFile, which gives a child its
 * three standard streams alone, and under Node's permission model, which refuses a child every path it was granted no
 * write of. Its record reaches it as a descriptor its guard opened (runner/intercept.ts RecordStream), never a path it
 * opens: packages/cli-generator's validate, a child of the permission model granted no write, failed census 3 with
 * ERR_ACCESS_DENIED on its record file (2026-11-29), and its grizzle test granted the guard's directories a write.
 */
export const aChildRecordsHoweverItStarts = property.exhaust(finite(launches), {
	box: "a Node child reading a file's bytes, started through execFile, and by spawnSync or execFile under Node's permission model granted every read and no write",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(launch) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const compared = yield* comparedOf(scratch, library, "a file's bytes", launch)
				assert.deepEqual(compared.recorded.said, compared.traced.said)
				assert.deepEqual(compared.recorded.reads, compared.traced.reads)
				assert.equal(compared.observed, false)
			}),
	oracle: {
		kind: "second-implementation",
		name: "strace(1)'s trace of the same program run alone with the same options of Node's, read as the guard read a traced child's (runner/strace.ts)"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "\t\t\targs[2] = streamed.options\n",
			replacement: "\t\t\targs[2] = start.options\n",
			why: "The guard names the child a record stream it never gives it: the child's recorder finds no record file at that number and installs nothing, so what a child started by spawnSync reads is never recorded; the property fails, the child observed."
		},
		{
			file: "packages/testing/src/runner/intercept.ts",
			original: `const RECORD_LAUNCH = \`r=$1; shift; exec "$@" \${String(LAUNCHED_RECORD)}>>"$r"\`\n`,
			replacement: `const RECORD_LAUNCH = \`r=$1; shift; exec "$@"\`\n`,
			why: "A child started through execFile is given no record, as execFile gives a child no stream of its caller's: what it reads is never recorded; the property fails, the child observed."
		}
	]
})

export const aRecordedChildRunsUnstopped = property.exhaust(programs, {
	box: "each program of the recorder's roster beside the empty program, plain and as a property starts it",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(program) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const spent = yield* spentOf(scratch, library, program)
				assert.deepEqual(
					{ observed: spent.observed, traced: spent.traced, exceeded: exceededOf(spent) },
					{ observed: false, traced: otherProgramsOf(program), exceeded: [] }
				)
			}),
	oracle: {
		kind: "specification",
		name: "one line a distinct read a recorder, no Node child of a recorded run traced (another program alone, each once), and its CPU within twice a plain run's past the recorder's own load"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/observe.ts",
			original:
				'		const isNode =\n			runs !== undefined &&\n			node !== "failed" &&\n			failing(() => original.realpathNative(runs)) === node\n',
			replacement: "		const isNode = false\n",
			why: "The guard starts a Node child under strace again, as any other: it stops at every file call it makes; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original:
				"		if (seen.has(text)) {\n			return\n		}\n		seen.add(text)\n		if (!isLive(file)) {\n",
			replacement: "		seen.add(text)\n		if (!isLive(file)) {\n",
			why: "The recorder writes every read it sees, each time: its writes grow with the child's calls, not its reads; the property fails."
		},
		{
			file: "packages/testing/src/runner/recorder.ts",
			original: "\t\tconst worker = launchedWorkerOf(start)\n",
			replacement:
				"\t\tconst worker = start.command.length < 0 ? launchedWorkerOf(start) : undefined\n",
			why: "A pool's worker through its launch runs under strace with its shell, as any other program: stopped at every file call it makes, each case of a consumer's run a case starts many times slower, and its pool's wait for its end held by strace's for the pool's parent's life; the property fails on the pool's worker."
		}
	]
})
