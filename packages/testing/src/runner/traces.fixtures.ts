import {
	Array as Arr,
	ConfigProvider,
	type Context,
	Effect,
	FileSystem,
	Option,
	Sink,
	Stream,
	String as Str
} from "effect"
import { Digest } from "effect/crypto"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { element, finite } from "#gen.ts"
import { postgresSeen } from "#runner/grounds.ts"
import { contentReadOf, NODE_SEEING } from "#runner/intercept.ts"
import type { KeyedRead } from "#runner/strace.ts"
import { traceLookupOf, traceStands, tracesWritten } from "#runner/traces.ts"

/**
 * What the keep property (runner/traces.test.ts) weighs: a run's passes over one worker's reads, in a layout written in
 * a case's scratch directory, each read made as a process makes it (with what stands at its path as its call saw it,
 * intercept.ts contentReadOf), the layout changed as the case says after the reads and again after the keep; what
 * tracesWritten names of each pass it does not keep, and of each it keeps, whether its trace stands (traceStands) once
 * the case ends.
 *
 * The layout: a repository of the files `first` and `second`, and no `missing`; a PostgreSQL installation of
 * `bin/postgres` and `lib/library.so`, the directory above the one `pg_config --bindir` prints; and a home holding the
 * cluster script `cluster` and its configuration `settings.conf`, which the unit template `systemctl --user cat
 * postgres@.service` prints names. A spawner of the case's own prints both, so the PostgreSQL read weighs the layout's
 * (grounds.ts postgresStanding), and what stood of it as the run began is taken before the reads (postgresSeen).
 */

/** A read of a case: a file of the repository, the presence of the path the repository lacks, or the PostgreSQL. */
type Read = "first" | "second" | "missing" | "postgres"

/**
 * A change to the layout: a file of the repository edited, linked from elsewhere (another checkout's install of a
 * shared store's file), its mode changed, or deleted; the missing path made; the installation's library or the
 * cluster's configuration edited.
 */
type Change =
	| Readonly<{
			kind: "edited" | "linked from elsewhere" | "its mode changed" | "deleted"
			file: "first" | "second"
	  }>
	| Readonly<{ kind: "missing made" | "library edited" | "settings edited" }>

/**
 * What tracesWritten and a lookup make of a pass: not kept, naming the read that no longer stands (its path from the
 * case's directory, or the PostgreSQL); or kept, its trace standing once the case ends or not.
 */
type Fate = Readonly<{ kind: "named"; path: string }> | Readonly<{ kind: "kept"; stands: boolean }>

/**
 * One case: the worker's reads in the order it made them, the changes made after them (while the run ran), how many
 * reads from its first each pass's trace takes, the changes made after the keep, and what each pass's fate must be.
 */
type Kept = Readonly<{
	reads: ReadonlyArray<Read>
	running: ReadonlyArray<Change>
	passes: ReadonlyArray<number>
	after: ReadonlyArray<Change>
	fates: ReadonlyArray<Fate>
}>

const KEPT_STANDING: Fate = { kind: "kept", stands: true }

const KEPT_STALE: Fate = { kind: "kept", stands: false }

const POSTGRES: Fate = { kind: "named", path: "the PostgreSQL serving the run's clusters" }

/**
 * Every case, by the specification: a file linked from elsewhere or whose mode changed while the run ran (its
 * status-change time alone moved) is kept and stands; a file edited, or a path made, or a file deleted while it ran is
 * named, the first such its worker read, and a pass whose trace stops short of it is kept; a kept pass whose file is
 * edited after the keep no longer stands; the PostgreSQL is kept while it is as the run began, and named once its
 * library or its cluster's configuration changed while the run ran.
 */
const KEPT: ReadonlyArray<Kept> & Readonly<{ 0: Kept }> = [
	{
		reads: ["first"],
		running: [
			{ kind: "linked from elsewhere", file: "first" },
			{ kind: "its mode changed", file: "first" }
		],
		passes: [1],
		after: [],
		fates: [KEPT_STANDING]
	},
	{
		reads: ["first", "second"],
		running: [{ kind: "edited", file: "second" }],
		passes: [1, 2],
		after: [],
		fates: [KEPT_STANDING, { kind: "named", path: "repository/second" }]
	},
	{
		reads: ["first", "missing"],
		running: [{ kind: "missing made" }],
		passes: [1, 2],
		after: [],
		fates: [KEPT_STANDING, { kind: "named", path: "repository/missing" }]
	},
	{
		reads: ["missing", "first"],
		running: [{ kind: "missing made" }, { kind: "deleted", file: "first" }],
		passes: [2],
		after: [],
		fates: [{ kind: "named", path: "repository/missing" }]
	},
	{
		reads: ["first"],
		running: [],
		passes: [1],
		after: [{ kind: "edited", file: "first" }],
		fates: [KEPT_STALE]
	},
	{ reads: ["postgres"], running: [], passes: [1], after: [], fates: [KEPT_STANDING] },
	{
		reads: ["postgres"],
		running: [{ kind: "settings edited" }],
		passes: [1],
		after: [],
		fates: [POSTGRES]
	},
	{
		reads: ["postgres"],
		running: [{ kind: "library edited" }],
		passes: [1],
		after: [],
		fates: [POSTGRES]
	},
	{
		reads: ["postgres"],
		running: [],
		passes: [1],
		after: [{ kind: "settings edited" }],
		fates: [KEPT_STALE]
	}
]

export const keptCases = finite((source): Kept => source.draw(element(KEPT)))

/** Each file of the layout, from the case's directory, with its text. */
const LAYOUT: ReadonlyArray<readonly [string, string]> = [
	["repository/first", "first\n"],
	["repository/second", "second\n"],
	["installation/bin/postgres", "postgres\n"],
	["installation/lib/library.so", "library\n"],
	["home/cluster", "cluster\n"],
	["home/settings.conf", "settings\n"]
]

/** Each read of a case as the worker makes it, in the case's directory `at`, now. */
const readOf =
	(at: string) =>
	(read: Read): KeyedRead => {
		switch (read) {
			case "first":
			case "second":
				return contentReadOf(NODE_SEEING, "file", `${at}/repository/${read}`, "present")
			case "missing":
				return { kind: "presence", path: `${at}/repository/missing`, outcome: "absent" }
			case "postgres":
				return { kind: "postgres", path: "", outcome: "present" }
		}
	}

/** A change made to the layout in the case's directory `at` (Change). */
const changed = (at: string, change: Change): void => {
	const fs = process.getBuiltinModule("node:fs")
	switch (change.kind) {
		case "edited":
			fs.writeFileSync(`${at}/repository/${change.file}`, "edited and longer\n")
			return
		case "linked from elsewhere":
			fs.linkSync(`${at}/repository/${change.file}`, `${at}/elsewhere`)
			return
		case "its mode changed":
			fs.chmodSync(`${at}/repository/${change.file}`, 0o600)
			return
		case "deleted":
			fs.rmSync(`${at}/repository/${change.file}`)
			return
		case "missing made":
			fs.writeFileSync(`${at}/repository/missing`, "made\n")
			return
		case "library edited":
			fs.writeFileSync(`${at}/installation/lib/library.so`, "edited\n")
			return
		case "settings edited":
			fs.writeFileSync(`${at}/home/settings.conf`, "edited\n")
			return
	}
}

/**
 * A spawner whose every program exits 0 at once, printing what the layout in `at` has it print: `pg_config` the
 * installation's bin directory, `systemctl` a unit template whose ExecStartPre names the cluster script and its
 * configuration under the home, and any other program nothing.
 */
const spawnerAt = (at: string) => {
	const printed: ReadonlyMap<string, string> = new Map([
		["pg_config", `${at}/installation/bin\n`],
		["systemctl", "[Service]\nExecStartPre=%h/cluster %h/settings.conf\n"]
	])
	return ChildProcessSpawner.make((command) => {
		const stdout = Stream.make(
			new TextEncoder().encode(
				ChildProcess.isStandardCommand(command)
					? Option.getOrElse(Option.fromUndefinedOr(printed.get(command.command)), () => "")
					: ""
			)
		)
		return Effect.succeed(
			ChildProcessSpawner.makeHandle({
				pid: ChildProcessSpawner.ProcessId(0),
				exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
				exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
				isRunning: Effect.succeed(false),
				kill: () => Effect.void,
				stdin: Sink.drain,
				stdout,
				stderr: Stream.empty,
				all: stdout,
				getInputFd: () => Sink.drain,
				getOutputFd: () => Stream.empty,
				unref: Effect.succeed(Effect.void)
			})
		)
	})
}

/**
 * A case run: the layout written afresh in `scratch`, what stood of the PostgreSQL taken as the run began
 * (postgresSeen), the worker's reads made, the changes made while it ran, tracesWritten over its passes, the changes
 * made after the keep, and each pass's fate (Fate): what it names where it is not kept, else whether its trace stands.
 */
export const keptCaseOf = (
	scratch: string,
	digest: Context.Service.Shape<typeof Digest.Digest>,
	gate: Kept
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const at = `${scratch}/case`
		yield* fs.remove(at, { recursive: true, force: true })
		for (const [file, text] of LAYOUT) {
			yield* fs.makeDirectory(process.getBuiltinModule("node:path").dirname(`${at}/${file}`), {
				recursive: true
			})
			yield* fs.writeFileString(`${at}/${file}`, text)
		}
		yield* fs.makeDirectory(`${at}/verdicts`, { recursive: true })
		const repository = `${at}/repository`
		const postgres = yield* postgresSeen
		const made = Arr.map(gate.reads, readOf(at))
		for (const change of gate.running) {
			changed(at, change)
		}
		const passes = Arr.map(gate.passes, (upTo, index) => ({
			record: `${at}/verdicts/pass-${String(index)}`,
			traces: [{ reads: made, upTo }]
		}))
		const named = yield* tracesWritten(repository, `${at}/verdicts`, postgres, passes)
		for (const change of gate.after) {
			changed(at, change)
		}
		const lookup = traceLookupOf(repository, `${at}/verdicts`)
		return yield* Effect.forEach(passes, (pass) =>
			Option.match(Option.fromUndefinedOr(named.get(pass.record)), {
				onSome: (path): Effect.Effect<Fate> =>
					Effect.succeed({
						kind: "named",
						path: Str.startsWith(`${at}/`)(path) ? Str.slice(at.length + 1)(path) : path
					}),
				onNone: () =>
					Effect.map(traceStands(lookup, pass.record), (stands): Fate => ({ kind: "kept", stands }))
			})
		)
	}).pipe(
		Effect.provideService(Digest.Digest, digest),
		Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawnerAt(`${scratch}/case`)),
		Effect.provideService(
			ConfigProvider.ConfigProvider,
			ConfigProvider.fromEnvRecord({ HOME: `${scratch}/case/home` })
		)
	)
