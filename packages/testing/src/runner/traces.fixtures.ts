import {
	Array as Arr,
	ConfigProvider,
	type Context,
	Effect,
	FileSystem,
	Option,
	Sink,
	Stream
} from "effect"
import { Digest } from "effect/crypto"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { element, finite } from "#gen.ts"
import type { KeyedRead } from "#runner/strace.ts"
import { tracesWritten } from "#runner/traces.ts"

/**
 * What the not-kept property (runner/traces.test.ts) weighs: a run's passes over one worker's reads, in a layout
 * written in a case's scratch directory, files of which a case edits once the run began, and what tracesWritten names
 * of each pass it does not keep.
 *
 * The layout: a repository of the files `first` and `second`, and no `missing`; a PostgreSQL installation of
 * `bin/postgres` and `lib/library.so`, the directory above the one `pg_config --bindir` prints; and a home holding the
 * cluster script `cluster` and its configuration `settings.conf`, which the unit template `systemctl --user cat
 * postgres@.service` prints names. A spawner of the case's own prints both, so the PostgreSQL read weighs the layout's
 * (grounds.ts postgresStanding). Every file is dated 2000-01-01, long before the run began; the PostgreSQL's files stand
 * by their modification times, but a file read changes with its status-change time too (traces.ts standingOf), which
 * the writing set and no utimes moves back, so a case reads a file of the repository only to edit it, and a read that
 * stands is the absent path's presence.
 */

/** A read of a case: a file of the repository, the presence of the path the repository lacks, or the PostgreSQL. */
type Read = "first" | "second" | "missing" | "postgres"

/** A file a case edits once the run began: a file of the repository, the installation's library, the cluster's configuration. */
type Edit = "first" | "second" | "library" | "settings"

/**
 * One case: the worker's reads in the order it made them, how many of them from its first each pass's trace takes, and
 * the files edited once the run began, in that order.
 */
type NotKept = Readonly<{
	reads: ReadonlyArray<Read>
	passes: ReadonlyArray<number>
	edited: ReadonlyArray<Edit>
}>

/** Every case: one pass and two, the changed read first and last, a pass whose trace stops short of it, the PostgreSQL. */
const NOT_KEPT: ReadonlyArray<NotKept> & Readonly<{ 0: NotKept }> = [
	{ reads: ["first"], passes: [1], edited: ["first"] },
	{ reads: ["first", "second"], passes: [2], edited: ["second", "first"] },
	{ reads: ["missing", "first"], passes: [1, 2], edited: ["first"] },
	{ reads: ["missing"], passes: [1], edited: [] },
	{ reads: ["postgres"], passes: [1], edited: ["settings"] },
	{ reads: ["postgres"], passes: [1], edited: ["library"] },
	{ reads: ["postgres"], passes: [1], edited: [] }
]

export const notKept = finite((source): NotKept => source.draw(element(NOT_KEPT)))

/** Each file of the layout, from the case's directory, with its text. */
const LAYOUT: ReadonlyArray<readonly [string, string]> = [
	["repository/first", "first\n"],
	["repository/second", "second\n"],
	["installation/bin/postgres", "postgres\n"],
	["installation/lib/library.so", "library\n"],
	["home/cluster", "cluster\n"],
	["home/settings.conf", "settings\n"]
]

/** The file each edit writes, from the case's directory. */
const EDITED: Readonly<Record<Edit, string>> = {
	first: "repository/first",
	second: "repository/second",
	library: "installation/lib/library.so",
	settings: "home/settings.conf"
}

/** The date every file of the layout is given, long before any run began: 2000-01-01, in seconds since the epoch. */
const AGED = 946_684_800

/** Each read of a case as the worker made it, in the case's directory `at`. */
const readOf =
	(at: string) =>
	(read: Read): KeyedRead => {
		switch (read) {
			case "first":
			case "second":
				return { kind: "file", path: `${at}/repository/${read}`, outcome: "present" }
			case "missing":
				return { kind: "presence", path: `${at}/repository/missing`, outcome: "absent" }
			case "postgres":
				return { kind: "postgres", path: "", outcome: "present" }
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
 * A case run: the layout written afresh in `scratch`, every file of it aged, the run's start marked by the file
 * system's clock, the case's files edited, and what tracesWritten names of each pass, in their order (`kept` for one it
 * keeps), with the case's directory.
 */
export const notKeptOf = (
	scratch: string,
	digest: Context.Service.Shape<typeof Digest.Digest>,
	gate: NotKept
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
			yield* fs.utimes(`${at}/${file}`, AGED, AGED)
		}
		yield* fs.makeDirectory(`${at}/verdicts`, { recursive: true })
		yield* fs.writeFileString(`${at}/verdicts/mark`, "")
		const marked = yield* fs.stat(`${at}/verdicts/mark`)
		const began = marked.mtime.pipe(
			Option.map((mark) => mark.getTime()),
			Option.getOrElse(() => 0)
		)
		for (const edit of gate.edited) {
			yield* fs.writeFileString(`${at}/${EDITED[edit]}`, "edited\n")
		}
		const made = Arr.map(gate.reads, readOf(at))
		const passes = Arr.map(gate.passes, (upTo, index) => ({
			record: `${at}/verdicts/pass-${String(index)}`,
			traces: [{ reads: made, upTo }]
		}))
		const changed = yield* tracesWritten(`${at}/repository`, `${at}/verdicts`, began, passes).pipe(
			Effect.provideService(Digest.Digest, digest),
			Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawnerAt(at)),
			Effect.provideService(
				ConfigProvider.ConfigProvider,
				ConfigProvider.fromEnvRecord({ HOME: `${at}/home` })
			)
		)
		return {
			at,
			named: Arr.map(passes, (pass) =>
				Option.getOrElse(Option.fromUndefinedOr(changed.get(pass.record)), () => "kept")
			)
		}
	})

/**
 * What a read of a case in `at` names where it no longer stands, none where it stands: a file of the repository its
 * path, where the case edits it; the presence of the missing path nothing, since it stays absent; the PostgreSQL, where
 * the case edits a file of it, the PostgreSQL and that file.
 */
const changedOf =
	(at: string, gate: NotKept) =>
	(read: Read): Option.Option<string> => {
		switch (read) {
			case "first":
			case "second":
				return Option.map(
					Arr.findFirst(gate.edited, (edit) => edit === read),
					(edit) => `${at}/${EDITED[edit]}`
				)
			case "missing":
				return Option.none()
			case "postgres":
				return Option.map(
					Arr.findFirst(gate.edited, (edit) => edit === "library" || edit === "settings"),
					(edit) => `the PostgreSQL serving the run's clusters (${at}/${EDITED[edit]})`
				)
		}
	}

/**
 * What tracesWritten must name of each pass of a case in `at`: what the first read of its trace that no longer stands
 * names, the first the worker made of those its trace takes, or `kept` where every read it takes stands.
 */
export const expectedOf = (at: string, gate: NotKept) =>
	Arr.map(gate.passes, (upTo) =>
		Option.getOrElse(Arr.findFirst(Arr.take(gate.reads, upTo), changedOf(at, gate)), () => "kept")
	)
