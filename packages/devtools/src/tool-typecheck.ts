#!/usr/bin/env -S node

import { processors, widthOf } from "@bjornpagen/testing/workers"
import { Array as Arr, Console, Effect, FileSystem, Option, Stdio, String as Str } from "effect"
import { DevtoolFailure } from "#shared/devtool.ts"
import { runDevtool } from "#shared/run.ts"
import { TOOLS, toolOutput } from "#shared/threads.ts"

/** Build mode's refusal: a build reads each project's build info to skip the projects it judges up to date. */
const buildMode =
	"toolchain-typecheck checks a project from scratch and reads no build info, so it refuses build mode (-b): check each project with -p, a composite one too"

/**
 * The arguments toolchain-typecheck refuses, each with why: build mode (`-b`, `--build`), which reads build info and
 * takes no build info file of a run's own (TS5094); and `--checkers`, since a program is checked by one checker
 * (shared/threads.ts ONE_CHECKER), each type it needs built once, and tsrs takes the last `--checkers` it is given.
 */
const REFUSED: ReadonlyMap<string, string> = new Map([
	["-b", buildMode],
	["--build", buildMode],
	[
		"--checkers",
		"toolchain-typecheck checks a program with one checker, so each type it needs is built once, and refuses --checkers: a checker is no thread, and every other checker builds again each type its files read across a module boundary"
	]
])

/** The arguments that name a project to check, each followed by its tsconfig (TypeScript's `-p`). */
const PROJECT_FLAGS: ReadonlySet<string> = new Set(["-p", "--project"])

/**
 * A project a run checks: how its verdict names it, and the arguments that hand it to tsrs, none for the tsconfig.json
 * tsrs finds from the directory it runs in.
 */
type Project = Readonly<{ name: string; args: ReadonlyArray<string> }>

/** The project tsrs finds from the directory it runs in, checked where no `-p` names one. */
const DIRECTORY_PROJECT: Project = { name: "tsconfig.json", args: [] }

/** What a run is handed: the projects it checks, in the order given, and every other argument, which each check takes. */
type Invocation = Readonly<{
	projects: Arr.NonEmptyReadonlyArray<Project>
	shared: ReadonlyArray<string>
}>

/** The projects and the other arguments of `args`, after those of `read`; a project flag with no tsconfig after it is
 * refused. */
const invocationOf = (
	args: ReadonlyArray<string>,
	read: Readonly<{ projects: ReadonlyArray<Project>; shared: ReadonlyArray<string> }>
): Effect.Effect<Invocation, DevtoolFailure> => {
	if (!Arr.isReadonlyArrayNonEmpty(args)) {
		return Effect.succeed({
			projects: Arr.isReadonlyArrayNonEmpty(read.projects) ? read.projects : [DIRECTORY_PROJECT],
			shared: read.shared
		})
	}
	const [arg, ...rest] = args
	if (!PROJECT_FLAGS.has(arg)) {
		return invocationOf(rest, { ...read, shared: [...read.shared, arg] })
	}
	if (!Arr.isReadonlyArrayNonEmpty(rest)) {
		return Effect.fail(
			DevtoolFailure.make({
				detail: `toolchain-typecheck was handed ${arg} with no tsconfig after it: each project is named by ${arg} <tsconfig>`
			})
		)
	}
	const [tsconfig, ...after] = rest
	return invocationOf(after, {
		...read,
		projects: [...read.projects, { name: tsconfig, args: ["-p", tsconfig] }]
	})
}

/** A project's verdict, the line printed after its output. */
const verdictOf = (project: Project, status: number): string =>
	status === 0
		? `toolchain-typecheck: ${project.name} passed`
		: `toolchain-typecheck: ${project.name} failed with exit status ${status}`

/**
 * toolchain-typecheck: a package's typecheck, tsrs, Effect-patched by @effect/tsgo, over each project `-p` names, or
 * the tsconfig.json of the directory it runs in where none is named, each checked from scratch: it reads no build info,
 * so its verdict is a function of the files it checks, never of what a directory checked before. TypeScript
 * 7.1.0-beta's incremental check, tsgo's and tsrs's alike, passes code a check from scratch refuses: once build info
 * holds a file that uses an imported type, the file's next version, whose last use of the type moved into the inferred
 * type of an export, passes with the import unused (TS6196 missed), and the gate's snapshots, which every clone shares,
 * kept build info another tree wrote (METIS-BOOT, 2026-11-20: an unused `import type` passed metis's commit and push
 * gates). So whatever a project's tsconfig says, a composite project's included (TypeScript keeps one incremental
 * whatever it is told, TS6379), its build info is a file in a directory of this run's own (`--tsBuildInfoFile` after
 * every argument it is given, the last of which tsrs takes), removed when the run ends: no run reads another's. Build
 * mode is refused, a composite project checked with `-p` as any other, and so is a count of checkers (REFUSED).
 *
 * A package of several programs (a browser program, an effect-free one and its tests, as qti-pie's packages hold)
 * names each by its own `-p`: tsrs takes only the last `-p` it is given, and TypeScript's own form of several projects,
 * `references`, checks a project against the declarations its references' builds wrote, which a check from scratch
 * reads none of. So each project is checked by a tsrs of its own, all at once, each with its own build info and its part
 * of the task's threads (the share over the projects, one at least), each project's output printed whole, in the order
 * the projects were named, then its verdict. Every other argument goes to each check. Every check runs to its end, and
 * the run answers the first project's status that is no pass, 0 when all pass.
 */
const main = Effect.scoped(
	Effect.gen(function* () {
		const stdio = yield* Stdio.Stdio
		const args = yield* stdio.args
		const refused = Arr.findFirst(args, (arg) => Option.fromUndefinedOr(REFUSED.get(arg)))
		if (Option.isSome(refused)) {
			return yield* DevtoolFailure.make({ detail: refused.value })
		}
		const invocation = yield* invocationOf(args, { projects: [], shared: [] })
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
							...invocation.shared,
							...project.args,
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
