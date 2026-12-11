/**
 * The launchers (scripts/toolchain-test.sh, scripts/toolchain-pg.sh) run their command as itself or as a package's
 * script, and refuse one pnpm starts as a command, naming the command to run, so no pnpm waits idle through a run.
 *
 * The launcher (scripts/toolchain-test.sh) starts the runner's command under every hardened flag the runner requires
 * (runner/config.ts HARDENED_FLAGS), so cli.ts never starts a second node to add them (main's measure: about 1.2 CPU-s
 * and 0.85 s of wall an invocation). The script lists them in shell, so this property holds the list to the runner's.
 * Oracle: stated in the property.
 */
import { Array as Arr, Effect, FileSystem, Path, Stream, String as Str } from "effect"
import { ChildProcess } from "effect/process"
import { assert } from "#assert.ts"
import { finite, int } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { HARDENED_FLAGS } from "#runner/config.ts"
import { LAUNCHERS, launcherFlagsOf, STARTERS } from "#runner/launcher.fixtures.ts"

export const launcherHardened = property.exhaust(finite(int(0, HARDENED_FLAGS.length - 1)), {
	box: "every hardened flag the runner requires",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(at) =>
			Effect.gen(function* () {
				const flag = Arr.getUnsafe(HARDENED_FLAGS, at)
				const fs = yield* FileSystem.FileSystem
				const script = yield* fs.readFileString(`${yield* checkout}/scripts/toolchain-test.sh`)
				assert.equal(Str.includes(` ${flag} `)(` ${launcherFlagsOf(script)} `), true)
			}),
	oracle: {
		kind: "specification",
		name: "the launcher passes every hardened flag the runner requires"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/scripts/toolchain-test.sh",
			original: ' --unhandled-rejections=strict"',
			replacement: '"',
			why: "The launcher leaves a hardened flag out, so cli.ts starts a second node to add it on every invocation, as before; this property fails."
		}
	]
})

export const launcherRefusesAWaitingPnpm = property.exhaust(
	finite(int(0, LAUNCHERS.length * STARTERS.length - 1)),
	{
		box: "each launcher started as itself, by `pnpm exec`, as a bin by `pnpm <command>`, by a package script run by hand, or as a turbo run's task",
		needs: { checkout: Checkout.dir },
		situations: [],
		check:
			({ checkout }) =>
			(at) =>
				Effect.scoped(
					Effect.gen(function* () {
						const launcher = Arr.getUnsafe(LAUNCHERS, at % LAUNCHERS.length)
						const starter = Arr.getUnsafe(STARTERS, Math.floor(at / LAUNCHERS.length))
						const fs = yield* FileSystem.FileSystem
						const path = yield* Path.Path
						const bin = yield* fs.makeTempDirectoryScoped({ prefix: "toolchain-launcher-test-" })
						yield* fs.writeFileString(path.join(bin, "node"), "#!/bin/sh\necho started\n")
						yield* fs.chmod(path.join(bin, "node"), 0o755)
						const handle = yield* ChildProcess.make(
							"sh",
							[`${yield* checkout}/scripts/${launcher}.sh`, "run", "a.test.ts"],
							{
								env: { PATH: `${bin}:/usr/bin:/bin`, ...starter.env },
								extendEnv: false,
								stdin: "ignore"
							}
						)
						const [printed, failure, code] = yield* Effect.all(
							[
								handle.stdout.pipe(Stream.decodeText, Stream.mkString),
								handle.stderr.pipe(Stream.decodeText, Stream.mkString),
								handle.exitCode
							],
							{ concurrency: "unbounded" }
						)
						assert.deepEqual(
							{
								code: Number(code),
								started: Str.trim(printed) === "started",
								named: Str.includes(
									`run it as itself: node_modules/.bin/${launcher} run a.test.ts`
								)(failure)
							},
							starter.waitsOnPnpm
								? { code: 2, started: false, named: true }
								: { code: 0, started: true, named: false }
						)
					})
				),
		oracle: {
			kind: "specification",
			name: "a launcher pnpm starts as a command is refused, naming its command; as itself or a package's script it runs"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/scripts/toolchain-test.sh",
				original: "]; then\n\t\tprintf",
				replacement: "] && false; then\n\t\tprintf",
				why: "toolchain-test runs under `pnpm exec`, as before, its pnpm waiting idle through the run; this property fails."
			},
			{
				file: "packages/testing/scripts/toolchain-pg.sh",
				original: "]; then\n\t\tprintf",
				replacement: "] && false; then\n\t\tprintf",
				why: "toolchain-pg runs under `pnpm exec`, as before, its pnpm waiting idle through the run; this property fails."
			},
			{
				file: "packages/testing/scripts/toolchain-test.sh",
				original: 'if [ "$',
				replacement: 'if true || [ "$',
				why: "toolchain-test refuses a package's script, so `pnpm check`'s tasks and `pnpm formats` fail; this property fails."
			}
		]
	}
)
