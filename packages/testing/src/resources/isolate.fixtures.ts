import { Array as Arr, Cause, Effect, Exit, Fiber, Option, Schema, String as Str } from "effect"
import { element, finite } from "#gen.ts"
import type { CheckoutDir } from "#mutate/checkout.ts"
import {
	answers,
	countsItsProbes,
	Probe,
	probes,
	readsAFile,
	spins,
	statsAFile,
	throws
} from "#resources/isolate-entries.fixtures.ts"
import {
	type Isolate,
	type IsolateFailed,
	isolateOpened,
	type Isolated
} from "#resources/isolate.ts"
import { ran } from "#runner/consumer.fixtures.ts"
import { guardWindow } from "#runner/observe.ts"

/**
 * What the isolate property (isolate.test.ts) runs: one act of an entry in its isolate, made in a unit's window of a
 * fresh Node process that installs the checkout's guard as a worker does and opens the probes' isolate
 * (isolate-entries.fixtures.ts), and what came of it.
 */

/**
 * One act: an entry reading a file's bytes, or its status, or its status once in each of two units' windows, one
 * thread serving both; an entry counting the probes its isolate holds, run twice, while the process holds many of its
 * own; an entry throwing; an entry interrupted as it runs, then another run.
 */
const ACTS = [
	"an entry reads a file's bytes",
	"an entry reads a file's status",
	"an entry reads a file's status in each of two units",
	"an entry counts its probes beside its worker's",
	"an entry throws",
	"an entry is interrupted, then another runs"
] as const

export type Act = (typeof ACTS)[number]

/** Every case: each act. */
export const acts = finite((source): Act => source.draw(element(ACTS)))

/** The property whose window the program opens for an act, and the one whose window an act of two units opens next. */
const UNIT = "planted"
const NEXT_UNIT = "planted next"

/**
 * What came of an act: the keyable reads the process's guard drained of the case's own directory, by kind; every
 * observation it told, by its kind, in order; and each run's outcome, in order (`returned <answer>`, `threw <its
 * first line>`, `ended`, `interrupted`).
 */
type Made = Readonly<{
	reads: ReadonlyArray<string>
	observed: ReadonlyArray<string>
	outcomes: ReadonlyArray<string>
}>

/** What the program prints (Made). */
const Printed = Schema.fromJsonString(
	Schema.Struct({
		reads: Schema.Array(Schema.String),
		observed: Schema.Array(Schema.String),
		outcomes: Schema.Array(Schema.String)
	})
)

/** How many probes the process holds in its own isolate while an entry counts its isolate's. */
const workersProbes = 1000

/** A run's outcome as Made states it. */
const outcomeOf = <B>(exit: Exit.Exit<B, IsolateFailed>): string =>
	Exit.match(exit, {
		onSuccess: (value) => `returned ${String(value)}`,
		onFailure: (cause) =>
			cause.pipe(
				Cause.findErrorOption,
				Option.match({
					onNone: () => "interrupted",
					onSome: (error) =>
						error.kind === "ended" ? "ended" : `threw ${Str.split(error.message, "\n")[0]}`
				})
			)
	})

/** One run of `entry` with `value` in `isolate`, its outcome (outcomeOf). */
const runOf = <A, B>(isolate: Isolate, entry: Isolated<A, B>, value: A) =>
	isolate.run(entry, value).pipe(Effect.exit, Effect.map(outcomeOf))

/**
 * What the program does for `act`, in its unit's window, with the probes' isolate opened in a scope of its own (closed
 * before it returns), `here` the case's directory: each run's outcome. An act of two units closes the window its first
 * run was made in and opens the next unit's for its second, as a worker does between two properties that hold one
 * isolate.
 */
export const driven = (act: Act, here: string): Promise<ReadonlyArray<string>> =>
	Effect.gen(function* () {
		const isolate = yield* isolateOpened(probes.module, "node")
		switch (act) {
			case "an entry reads a file's bytes":
				return [yield* runOf(isolate, readsAFile, `${here}/data.txt`)]
			case "an entry reads a file's status":
				return [yield* runOf(isolate, statsAFile, `${here}/data.txt`)]
			case "an entry reads a file's status in each of two units": {
				const first = yield* runOf(isolate, statsAFile, `${here}/data.txt`)
				guardWindow({ kind: "closed" })
				guardWindow({ kind: "open", property: NEXT_UNIT })
				return [first, yield* runOf(isolate, statsAFile, `${here}/data.txt`)]
			}
			case "an entry counts its probes beside its worker's": {
				const own = Array.from({ length: workersProbes }, () => new Probe())
				const outcomes = [
					yield* runOf(isolate, countsItsProbes, 3),
					yield* runOf(isolate, countsItsProbes, 3)
				]
				return own.length === workersProbes ? outcomes : []
			}
			case "an entry throws":
				return [yield* runOf(isolate, throws, "boom")]
			case "an entry is interrupted, then another runs": {
				const running = yield* Effect.forkChild(runOf(isolate, spins, null))
				yield* Effect.yieldNow
				const interrupted = yield* Fiber.interrupt(running).pipe(Effect.as("interrupted"))
				return [interrupted, yield* runOf(isolate, answers, 1)]
			}
		}
	}).pipe(Effect.scoped, Effect.runPromise)

/**
 * The program a case runs: the checkout's guard installed first, told every observation it tells; then one unit's
 * window, `act` driven in it (driven, from the checkout), the reads drained, and what came of it printed as JSON.
 */
const programOf = (checkout: CheckoutDir, act: Act): string => {
	const url = process.getBuiltinModule("node:url")
	const observe = url.pathToFileURL(`${checkout}/src/runner/observe.ts`).href
	const fixtures = url.pathToFileURL(`${checkout}/src/resources/isolate.fixtures.ts`).href
	return Arr.join(
		[
			`import { guardInstalled, guardWindow, guardDrain } from "${observe}"`,
			"const observed = []",
			"guardInstalled((observation) => { observed.push(observation.kind) })",
			"const here = process.argv[2]",
			`const { driven } = await import("${fixtures}")`,
			`guardWindow({ kind: 'open', property: '${UNIT}' })`,
			`const outcomes = await driven(\`${act}\`, here)`,
			"const reads = guardDrain().reads.filter((read) => read.path.startsWith(here)).map((read) => read.kind + ' ' + read.path.replace(here, '<here>'))",
			"guardWindow({ kind: 'closed' })",
			"console.log(JSON.stringify({ reads, observed, outcomes }))",
			""
		],
		"\n"
	)
}

/** The program's unit stopped, should it still run (its exit not judged: a unit that ended is collected already). */
const unitStopped = (directory: string, unit: string) =>
	Effect.ignore(ran(directory, "systemctl", ["--user", "stop", unit], {}))

/**
 * What came of `act` in a fresh process (programOf), in the case's own directory (`directory`, its data file written
 * there first), the checkout's library at `checkout` (Checkout.dir, so a kill's mutant is what it loads). The process
 * runs as a transient unit of systemd's, no descendant of the worker that runs the case, whose own guard would trace it,
 * as observe.fixtures.ts's does.
 */
export const madeOf = (directory: string, checkout: CheckoutDir, act: Act) =>
	Effect.gen(function* () {
		const fs = process.getBuiltinModule("node:fs")
		fs.writeFileSync(`${directory}/data.txt`, "data\n")
		fs.writeFileSync(`${directory}/program.mjs`, programOf(checkout, act))
		const unit = `isolate-fixtures-${process.getBuiltinModule("node:crypto").randomBytes(4).toString("hex")}.service`
		const [, stdout, stderr] = yield* ran(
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
				"--",
				process.execPath,
				"--disable-warning=ExperimentalWarning",
				`${directory}/program.mjs`,
				directory
			],
			{}
		).pipe(Effect.ensuring(unitStopped(directory, unit)))
		const printed: Made = yield* Effect.mapError(
			Schema.decodeEffect(Printed)(Str.trim(stdout)),
			(error) => `the program printed no report (${error.message}): ${stdout} ${stderr}`
		)
		return printed
	}).pipe(Effect.orDie)

/**
 * What must come of `act`, by the specification: a file's bytes read in the isolate a keyable read of the process, as
 * its own would be; its status an observation, and one of each unit in whose window it is read, the thread that
 * served the first serving the next; the probes counted in the isolate those its entry made, none of the process's
 * thousand, each time; a throw the run's failure, by its error's text; an interrupted run's thread ended and the next
 * run answered by a thread started afresh.
 */
export const expectedOf = (act: Act): Made => {
	switch (act) {
		case "an entry reads a file's bytes":
			return { reads: ["file <here>/data.txt"], observed: [], outcomes: ["returned null"] }
		case "an entry reads a file's status":
			return { reads: [], observed: ["read"], outcomes: ["returned null"] }
		case "an entry reads a file's status in each of two units":
			return {
				reads: [],
				observed: ["read", "read"],
				outcomes: ["returned null", "returned null"]
			}
		case "an entry counts its probes beside its worker's":
			return { reads: [], observed: [], outcomes: ["returned 3", "returned 3"] }
		case "an entry throws":
			return { reads: [], observed: [], outcomes: ["threw Error: boom"] }
		case "an entry is interrupted, then another runs":
			return { reads: [], observed: [], outcomes: ["interrupted", "returned 2"] }
	}
}
