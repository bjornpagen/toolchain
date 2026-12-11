import { element, finite } from "@bjornpagen/testing/gen"
import { Array as Arr, Effect, FileSystem, Path, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { repositoryAt } from "#turbo.fixtures.ts"

/**
 * What the linter property (tool-oxlint.test.ts) runs: toolchain-oxlint from the checkout over a file of a package of a
 * repository, with type-aware rules on, oxlint the checkout's, and each type-aware linter oxlint could take a stub that
 * writes down its name: the root's `node_modules/.bin/tsrs-lint`, the one toolchain-oxlint names, when the root holds
 * one, beside another where oxlint would find it or be told it.
 */

/**
 * Where a linter other than the root's lies: named by the variable oxlint reads (OXLINT_TSGOLINT_PATH), left in the
 * caller's environment; the package's own node_modules/.bin, as a package listing oxlint-tsgolint holds it; the PATH;
 * or nowhere.
 */
const ELSEWHERE = ["variable", "package", "path", "nowhere"] as const

/** A case: whether the repository's root holds oxlint and tsrs-lint, and where another linter lies. */
type Linted = Readonly<{
	rootOxlint: boolean
	rootHolds: boolean
	elsewhere: (typeof ELSEWHERE)[number]
}>

/**
 * Every case: a root holding oxlint or none, and tsrs-lint or none, each beside a linter in every other place or none.
 */
export const lintings = finite((source): Linted => ({
	rootOxlint: source.draw(element([false, true] as const)),
	rootHolds: source.draw(element([false, true] as const)),
	elsewhere: source.draw(element(ELSEWHERE))
}))

/** The variable a stub linter writes its name to the file it names. */
const RAN = "TOOLCHAIN_LINTER_RAN"

/** A stub linter: it writes down its name and fails, as a linter that ran and found the run broken. */
const stubLinter = (name: string): string =>
	`#!/bin/sh\nprintf '%s\\n' '${name}' >> "$${RAN}"\nexit 3\n`

/** The package's file, a floating promise, and the configuration that holds it to a type-aware rule. */
const LINTED: ReadonlyArray<readonly [string, string]> = [
	["a.ts", "export const f = async () => 1\nf()\n"],
	[
		"oxlint.json",
		'{ "plugins": ["typescript"], "rules": { "typescript/no-floating-promises": "error" } }\n'
	]
]

/** A stub linter named `name`, written executable at `file`. */
const stubAt = (file: string, name: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		yield* fs.makeDirectory(path.dirname(file), { recursive: true })
		yield* fs.writeFileString(file, stubLinter(name))
		yield* fs.chmod(file, 0o755)
	})

/**
 * Runs toolchain-oxlint of the dev tools in the checkout, `packageRoot` (Checkout.dir, so a mutant of the dev tools is
 * what the case runs), with `--type-aware` over the package's file of a repository under `directory`, in the package's
 * directory, the checkout's oxlint in the root's node_modules/.bin when the case holds it there, as an install links
 * it, a stub oxlint and tsrs-lint in the package's own node_modules/.bin beside its tsgolint, with only PATH (first a
 * stub oxlint that writes down its name, so a wrapper that searched the PATH for oxlint runs it, then the PATH's linter
 * when the case puts one there, then node's directory), HOME and XDG_CACHE_HOME in its environment, and the variable
 * naming a linter when the case leaves one there; and reads its exit status and the names of the linters that ran.
 */
export const linterRun = (packageRoot: string, directory: string, linted: Linted) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const root = yield* repositoryAt(`${directory}/repo`)
		const linting = `${root}/packages/a`
		yield* Effect.forEach(
			LINTED,
			([file, text]) => fs.writeFileString(`${linting}/${file}`, text),
			{ discard: true }
		)
		if (linted.rootHolds) {
			yield* stubAt(`${root}/node_modules/.bin/tsrs-lint`, "root")
		}
		const elsewhere = {
			variable: `${directory}/variable/tsgolint`,
			package: `${linting}/node_modules/.bin/tsgolint`,
			path: `${directory}/path/tsgolint`
		} as const
		if (linted.elsewhere !== "nowhere") {
			yield* stubAt(elsewhere[linted.elsewhere], linted.elsewhere)
		}
		if (linted.elsewhere === "package") {
			yield* stubAt(`${linting}/node_modules/.bin/oxlint`, "package-oxlint")
			yield* stubAt(`${linting}/node_modules/.bin/tsrs-lint`, "package-tsrs-lint")
		}
		yield* fs.makeDirectory(`${root}/node_modules/.bin`, { recursive: true })
		if (linted.rootOxlint) {
			yield* fs.symlink(
				`${packageRoot}/../../node_modules/.bin/oxlint`,
				`${root}/node_modules/.bin/oxlint`
			)
		}
		yield* stubAt(`${directory}/bin/oxlint`, "path-oxlint")
		const ran = `${directory}/ran.txt`
		const status = yield* spawner.exitCode(
			ChildProcess.make(
				process.execPath,
				[`${packageRoot}/src/tool-oxlint.ts`, "--type-aware", "-c", "oxlint.json", "a.ts"],
				{
					cwd: linting,
					env: {
						PATH: Arr.join(
							[
								`${directory}/bin`,
								...(linted.elsewhere === "path" ? [`${directory}/path`] : []),
								path.dirname(process.execPath),
								"/usr/bin",
								"/bin"
							],
							":"
						),
						HOME: directory,
						XDG_CACHE_HOME: `${directory}/cache`,
						[RAN]: ran,
						...(linted.elsewhere === "variable" ? { OXLINT_TSGOLINT_PATH: elsewhere.variable } : {})
					},
					extendEnv: false,
					stdin: "ignore",
					stdout: "ignore",
					stderr: "ignore"
				}
			)
		)
		const written = (yield* fs.exists(ran)) ? yield* fs.readFileString(ran) : ""
		return { status: Number(status), ran: Arr.filter(Str.split("\n")(written), Str.isNonEmpty) }
	})
