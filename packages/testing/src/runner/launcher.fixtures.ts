import { regex } from "arkregex"

/** The launcher's list of hardened flags: its `hardened="..."` assignment. */
const HARDENED_LINE = regex('^hardened="(?<flags>[^"]*)"$', "m")

/** The hardened flags the launcher's script passes, as one space-separated string, or none when it states none. */
export const launcherFlagsOf = (script: string): string =>
	HARDENED_LINE.exec(script)?.groups.flags ?? ""

/** The launchers of the library's commands, each `scripts/<launcher>.sh`. */
export const LAUNCHERS = ["toolchain-test", "toolchain-pg"] as const

/** How a launcher is started, by the environment its starter gives it, and whether pnpm started it as a command and waits for it. */
type Starter = Readonly<{ env: Readonly<Record<string, string>>; waitsOnPnpm: boolean }>

/** pnpm's agent as pnpm 12 states it to what it starts. */
const PNPM = "pnpm/12.28.0 npm/? node/? linux arm64"

/** As itself; by `pnpm exec`; as a bin by `pnpm <command>`; by a package script run by hand; as a turbo run's task. */
export const STARTERS: ReadonlyArray<Starter> = [
	{ env: {}, waitsOnPnpm: false },
	{ env: { npm_config_user_agent: PNPM, npm_command: "exec" }, waitsOnPnpm: true },
	{ env: { npm_config_user_agent: PNPM, npm_command: "run-script" }, waitsOnPnpm: true },
	{
		env: { npm_config_user_agent: PNPM, npm_command: "run-script", npm_lifecycle_event: "formats" },
		waitsOnPnpm: false
	},
	{
		env: {
			npm_config_user_agent: PNPM,
			npm_command: "run-script",
			npm_lifecycle_event: "test",
			TURBO_HASH: "0123456789abcdef"
		},
		waitsOnPnpm: false
	}
]
