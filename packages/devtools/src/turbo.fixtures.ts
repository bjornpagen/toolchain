import { element, finite } from "@bjornpagen/testing/gen"
import { Array as Arr, Effect, FileSystem, Option, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

/**
 * What the arguments property (turbo.test.ts) runs: toolchain-turbo from the checkout, given a case's arguments, in a
 * repository of one package, turbo a stub in its root's node_modules/.bin that answers its configuration and its dry
 * run as a run of one task and writes down the arguments of each run it is started for.
 */

/** What turbo's own arguments hold beside `run`: nothing, or a task and a flag of turbo's own. */
const BESIDES = ["nothing", "task"] as const

/** The flags of turbo run's that state what toolchain-turbo decides: its width, its configuration and its directory. */
const OWNED = ["--concurrency", "--root-turbo-json", "--cwd"] as const

/** How a flag is spelled: `--flag=value`, or `--flag value`. */
const SPELLINGS = ["equals", "apart"] as const

/**
 * A case: what turbo's own arguments hold beside `run`; a flag among them that states what toolchain-turbo decides,
 * spelled either way, or none; and whether the tasks are passed arguments after `--`, every owned flag among them.
 */
type Given = Readonly<{
	beside: (typeof BESIDES)[number]
	owned: Option.Option<
		Readonly<{ flag: (typeof OWNED)[number]; spelling: (typeof SPELLINGS)[number] }>
	>
	passed: boolean
}>

/** Every case: each of what `run` has beside it, each owned flag in each spelling or none, the tasks passed arguments or not. */
export const givens = finite((source): Given => ({
	beside: source.draw(element(BESIDES)),
	owned: source.draw(element([false, true] as const))
		? Option.some({ flag: source.draw(element(OWNED)), spelling: source.draw(element(SPELLINGS)) })
		: Option.none(),
	passed: source.draw(element([false, true] as const))
}))

/** turbo's own arguments of a case: `run`, what it has beside it, and the owned flag after them, when it has one. */
export const ownOf = (given: Given): ReadonlyArray<string> => [
	"run",
	...(given.beside === "task" ? ["task", "--continue"] : []),
	...Option.match(given.owned, {
		onNone: () => [],
		onSome: ({ flag, spelling }) => (spelling === "equals" ? [`${flag}=2`] : [flag, "2"])
	})
]

/** The arguments toolchain-turbo is given in a case: turbo's own, and the tasks' after `--`, when they are passed any. */
export const argumentsOf = (given: Given): ReadonlyArray<string> => [
	...ownOf(given),
	...(given.passed
		? ["--", "--concurrency=2", "--root-turbo-json=elsewhere.json", "--cwd=elsewhere"]
		: [])
]

/** The variables naming the files the stub writes: every invocation's arguments, its dry run's, and its run's. */
const CALLS = "TOOLCHAIN_TURBO_CALLS"
const PLANNED = "TOOLCHAIN_TURBO_PLANNED"
const RAN = "TOOLCHAIN_TURBO_RAN"

/**
 * A stub turbo: it writes down every invocation, answers its configuration and its dry run as a run of one task (the
 * dry run's arguments written down, a line each), and runs nothing but writes down the run's arguments, a line each.
 */
const STUB_TURBO = Arr.join(
	[
		"#!/bin/sh",
		`printf '%s\\n' "$*" >> "$${CALLS}"`,
		'case " $* " in',
		`*" --dry=json "*) printf '%s\\n' "$@" > "$${PLANNED}"; printf '%s\\n' '{"tasks":[{"command":"node script.ts"}]}' ;;`,
		`" config ") printf '%s\\n' '{"concurrency":"1"}' ;;`,
		`*) printf '%s\\n' "$@" > "$${RAN}" ;;`,
		"esac",
		""
	],
	"\n"
)

/** The files of a repository a case's run starts in: a workspace of one package, `packages/a`. */
const REPOSITORY: ReadonlyArray<readonly [string, string]> = [
	["pnpm-workspace.yaml", "packages:\n  - packages/*\n"],
	["package.json", '{ "name": "root", "private": true }\n'],
	["packages/a/package.json", '{ "name": "a" }\n']
]

/** A repository of one package, `packages/a`, written at `repository`; its root's real path, which a run reads. */
export const repositoryAt = (repository: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* fs.makeDirectory(`${repository}/packages/a`, { recursive: true })
		yield* Effect.forEach(
			REPOSITORY,
			([file, text]) => fs.writeFileString(`${repository}/${file}`, text),
			{ discard: true }
		)
		return yield* fs.realPath(repository)
	})

/** The lines of a file the stub wrote, when it wrote it. */
const linesOf = (file: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		if (!(yield* fs.exists(file))) {
			return Option.none<ReadonlyArray<string>>()
		}
		const text = yield* fs.readFileString(file)
		return Option.some(Arr.filter(Str.split("\n")(text), Str.isNonEmpty))
	})

/**
 * Runs toolchain-turbo of the dev tools in the checkout, `packageRoot` (Checkout.dir, so a mutant of the dev tools is
 * what the case runs), with the case's arguments, at the root of a repository under `directory` whose root's
 * node_modules/.bin holds turbo, the stub (threads.ts rootCommand), with only PATH (holding no turbo), HOME and
 * XDG_CACHE_HOME in its environment; and reads its exit status, whether turbo was
 * started at all, and the arguments of turbo's dry run and of its run, when each was started.
 */
export const turboGiven = (packageRoot: string, directory: string, given: Given) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const repository = yield* repositoryAt(`${directory}/repo`)
		yield* fs.makeDirectory(`${repository}/node_modules/.bin`, { recursive: true })
		yield* fs.writeFileString(`${repository}/node_modules/.bin/turbo`, STUB_TURBO)
		yield* fs.chmod(`${repository}/node_modules/.bin/turbo`, 0o755)
		const files = {
			calls: `${directory}/calls.txt`,
			planned: `${directory}/planned.txt`,
			ran: `${directory}/ran.txt`
		}
		const status = yield* spawner.exitCode(
			ChildProcess.make(process.execPath, [`${packageRoot}/src/turbo.ts`, ...argumentsOf(given)], {
				cwd: repository,
				env: {
					PATH: "/usr/bin:/bin",
					HOME: directory,
					XDG_CACHE_HOME: `${directory}/cache`,
					[CALLS]: files.calls,
					[PLANNED]: files.planned,
					[RAN]: files.ran
				},
				extendEnv: false,
				stdin: "ignore",
				stdout: "ignore",
				stderr: "ignore"
			})
		)
		const calls = yield* linesOf(files.calls)
		return {
			status: Number(status),
			started: Option.isSome(calls),
			planned: yield* linesOf(files.planned),
			ran: yield* linesOf(files.ran)
		}
	})
