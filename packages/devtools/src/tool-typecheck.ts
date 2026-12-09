#!/usr/bin/env -S node

import { processors, widthOf } from "@bjornpagen/testing/workers"
import { Array as Arr, Console, Effect, FileSystem, Option, Stdio, String as Str } from "effect"
import { DevtoolFailure } from "#shared/devtool.ts"
import { runDevtool } from "#shared/run.ts"
import { TOOLS, toolOutput } from "#shared/threads.ts"

/**
 * The arguments that name a project to check, each followed by its tsconfig (TypeScript's `-p`), as tsrs reads them:
 * case-insensitively, so `-P` and `--Project` name a project as `-p` does.
 */
const PROJECT_FLAGS: ReadonlySet<string> = new Set(["-p", "--project"])

/**
 * The flags toolchain-typecheck hands each check beside its project, every one leaving the check whole: `--noEmit`,
 * which a package that emits nothing states, and `--extendedDiagnostics`, which prints the check's counts after it.
 * Each is keyed by its lowercase spelling, as tsrs reads a flag case-insensitively, and handed on as written here.
 */
const CHECK_FLAGS: ReadonlyMap<string, string> = new Map(
	Arr.map(["--noEmit", "--extendedDiagnostics"], (flag) => [Str.toLowerCase(flag), flag] as const)
)

/** The project a run checks where no `-p` names one: the tsconfig.json of the directory it runs in, named as `-p`
 * names a project, so a directory that holds none fails its check, where tsrs alone would walk up to another's. */
const DIRECTORY_PROJECT = "tsconfig.json"

/** What a run is handed: the tsconfigs it checks, in the order given, and the flags each check takes. */
type Invocation = Readonly<{
	projects: Arr.NonEmptyReadonlyArray<string>
	flags: ReadonlyArray<string>
}>

/**
 * The refusal of an argument no Invocation holds: anything but a project and a check flag would change what a check
 * reads or whether it checks at all, as build mode (`-b`, `--build`) reads build info to skip what it judges up to date,
 * `--noCheck` passes a type error, `--listFilesOnly`, `--version` and `--help` answer without a check, a file named
 * alone replaces the tsconfig's own, and `--checkers` builds each type a program reads across a module boundary once in
 * every checker (shared/threads.ts ONE_CHECKER).
 */
const refusal = (arg: string): DevtoolFailure =>
	DevtoolFailure.make({
		detail: `toolchain-typecheck refuses ${arg}: it checks each project named by -p <tsconfig> from scratch, with one checker, and hands each check only ${Arr.join([...CHECK_FLAGS.values()], " and ")} beside it, which leave the check whole. Build mode, a count of checkers, a file named alone, --noCheck and the flags that answer without a check (--listFilesOnly, --version, --help) are each refused: check each project with -p, a composite one too`
	})

/** The Invocation `args` state, after what `read` holds: a project flag takes the tsconfig after it, a check flag is
 * itself, and any other argument is refused (refusal). */
const invocationOf = (
	args: ReadonlyArray<string>,
	read: Readonly<{ projects: ReadonlyArray<string>; flags: ReadonlyArray<string> }>
): Effect.Effect<Invocation, DevtoolFailure> => {
	if (!Arr.isReadonlyArrayNonEmpty(args)) {
		return Effect.succeed({
			projects: Arr.isReadonlyArrayNonEmpty(read.projects) ? read.projects : [DIRECTORY_PROJECT],
			flags: read.flags
		})
	}
	const [arg, ...rest] = args
	const key = Str.toLowerCase(arg)
	const flag = Option.fromUndefinedOr(CHECK_FLAGS.get(key))
	if (Option.isSome(flag)) {
		return invocationOf(rest, { ...read, flags: [...read.flags, flag.value] })
	}
	if (!PROJECT_FLAGS.has(key)) {
		return Effect.fail(refusal(arg))
	}
	if (!Arr.isReadonlyArrayNonEmpty(rest)) {
		return Effect.fail(
			DevtoolFailure.make({
				detail: `toolchain-typecheck was handed ${arg} with no tsconfig after it: each project is named by ${arg} <tsconfig>`
			})
		)
	}
	const [tsconfig, ...after] = rest
	return invocationOf(after, { ...read, projects: [...read.projects, tsconfig] })
}

/** A project's verdict, the line printed after its output. */
const verdictOf = (project: string, status: number): string =>
	status === 0
		? `toolchain-typecheck: ${project} passed`
		: `toolchain-typecheck: ${project} failed with exit status ${status}`

/**
 * toolchain-typecheck: a package's typecheck, tsrs, Effect-patched by @effect/tsgo, over each project `-p` names, or
 * the tsconfig.json of the directory it runs in where none is named (named by `-p` itself, so tsrs never walks up to a
 * directory above's), each checked from scratch: it reads no build info,
 * so its verdict is a function of the files it checks, never of what a directory checked before. TypeScript
 * 7.1.0-beta's incremental check, tsgo's and tsrs's alike, passes code a check from scratch refuses: once build info
 * holds a file that uses an imported type, the file's next version, whose last use of the type moved into the inferred
 * type of an export, passes with the import unused (TS6196 missed), and the gate's snapshots, which every clone shares,
 * kept build info another tree wrote (METIS-BOOT, 2026-11-20: an unused `import type` passed metis's commit and push
 * gates). So whatever a project's tsconfig says, a composite project's included (TypeScript keeps one incremental
 * whatever it is told, TS6379), its build info is a file in a directory of this run's own (`--tsBuildInfoFile` after
 * every argument it is given, the last of which tsrs takes), removed when the run ends: no run reads another's. Build
 * mode is refused, a composite project checked with `-p` as any other, and so is every argument but a project and the
 * few flags that leave a check whole (Invocation, refusal): its arguments are parsed once, before anything runs, into
 * the projects and those flags, case-insensitively as tsrs reads them.
 *
 * A package of several programs (a browser program, an effect-free one and its tests, as qti-pie's packages hold)
 * names each by its own `-p`: tsrs takes only the last `-p` it is given, and TypeScript's own form of several projects,
 * `references`, checks a project against the declarations its references' builds wrote, which a check from scratch
 * reads none of. So each project is checked by a tsrs of its own, all at once, each with its own build info and its part
 * of the task's threads (the share over the projects, one at least), each project's output printed whole, in the order
 * the projects were named, then its verdict. Each check takes the check flags it was handed. Every check runs to its end, and
 * the run answers the first project's status that is no pass, 0 when all pass.
 */
const main = Effect.scoped(
	Effect.gen(function* () {
		const stdio = yield* Stdio.Stdio
		const args = yield* stdio.args
		const invocation = yield* invocationOf(args, { projects: [], flags: [] })
		const fs = yield* FileSystem.FileSystem
		const directory = yield* fs.makeTempDirectoryScoped({ prefix: "toolchain-typecheck-" })
		const threads = widthOf(processors / invocation.projects.length)
		const runs = yield* Effect.forEach(
			invocation.projects,
			(project, index) =>
				Effect.map(
					toolOutput(
						TOOLS.tsrs,
						[
							...invocation.flags,
							"-p",
							project,
							"--tsBuildInfoFile",
							`${directory}/${index}.tsbuildinfo`
						],
						threads
					),
					(output) => ({ project, output })
				),
			{ concurrency: "unbounded" }
		)
		yield* Effect.forEach(
			runs,
			({ project, output }) =>
				Effect.andThen(
					Str.isNonEmpty(output.stderr) ? Console.error(Str.trimEnd(output.stderr)) : Effect.void,
					Console.log(
						Arr.join(
							[
								...(Str.isNonEmpty(output.stdout) ? [Str.trimEnd(output.stdout)] : []),
								verdictOf(project, output.status)
							],
							"\n"
						)
					)
				),
			{ discard: true }
		)
		return Option.match(
			Arr.findFirst(runs, (run) => run.output.status !== 0),
			{ onNone: () => 0, onSome: (run) => run.output.status }
		)
	})
)

runDevtool(main)
