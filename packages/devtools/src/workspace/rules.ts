import { Schema, String as Str } from "effect"
import type { Finding } from "#shared/finding.ts"
import { isPlainPath } from "#shared/vendored.ts"

/**
 * The test system's gates (workspace/test-system.ts): another runner's configuration or an override that holds a test
 * module to less than its shape, a plant, a numbered shard of a test module, a worker flag in a script, a test module
 * neither a runner config's include nor a Vitest run a package script starts reaches.
 */
export const TEST_SYSTEM_RULES = [
	"no-vitest-config",
	"no-plants",
	"no-test-shards",
	"no-worker-flags",
	"no-orphan-test-modules"
] as const

export type TestSystemRule = (typeof TEST_SYSTEM_RULES)[number]

/** The tsconfig gate's rules (workspace/tsconfigs.ts): the Effect diagnostics every tsconfig sets, the shared base's
 * roster, the one plugin block, the Effect-free packages' tsconfigs and manifests, and the files each project roots. */
const TSCONFIG_RULES = [
	"rejected-diagnostics",
	"diagnostic-roster",
	"effect-plugin-block",
	"effect-free-packages",
	"project-roots"
] as const

export type TsconfigRule = (typeof TSCONFIG_RULES)[number]

/** turbo.json's pass-through rules (workspace/pass-through.ts): the compile cache and pnpm's verified install, each a
 * variable every task gets as it is. */
const PASS_THROUGH_RULES = ["turbo-compile-cache", "turbo-pnpm-workspace"] as const

export type PassThroughRule = (typeof PASS_THROUGH_RULES)[number]

/**
 * The workspace gate rules an exception may excuse: the tsconfig gate's, the TypeScript-only extensions, the test
 * system's gates, the root's tasks (a root script turbo would pass over), turbo's
 * pass-through of the compile cache and of pnpm's verified install into its tasks, and the root's files (each named by
 * the root tsconfig's include, which the root's typecheck and lint both read). They are the only rules
 * toolchain.config.ts's exceptions name: a lint rule's exception is an override block in oxlint.config.ts, and a style
 * rule's is the web pack app's.
 */
const EXEMPTABLE_WORKSPACE_RULES = [
	...TSCONFIG_RULES,
	"ts-only-extensions",
	"root-tasks",
	"root-files",
	...PASS_THROUGH_RULES,
	...TEST_SYSTEM_RULES
] as const

type ExemptableWorkspaceRule = (typeof EXEMPTABLE_WORKSPACE_RULES)[number]

/**
 * The workspace gate rules no exception excuses: the dead paths (an oxlint override's glob or a side-effect-free
 * listing's file that names no file of the repository's own, and an exception that excuses no finding:
 * workspace/dead-paths.ts, workspace/exceptions.ts), which judge the exceptions themselves, the core lint set
 * (workspace/core-lint.ts), the banned-packages law
 * (workspace/banned-packages.ts), the catalog agreement (workspace/catalog-agreement.ts), the components law
 * (workspace/tsgo-components.ts), the vendoring rule (workspace/vendoring.ts), turbo's one configuration, turbo.json at
 * the root, the file the root-tasks and pass-through rules read (workspace/root-tasks.ts turboConfigFindings), the
 * submodule checkouts (workspace/submodules.ts) and the submodules' key in turbo's hash (workspace/turbo-key.ts). No
 * exception names one, since Exceptions reads EXEMPTABLE_WORKSPACE_RULES alone.
 */
const MANDATORY_WORKSPACE_RULES = [
	"dead-paths",
	"core-lint",
	"banned-packages",
	"catalog-agreement",
	"tsgo-components",
	"vendoring",
	"turbo-config",
	"submodule-checkout",
	"turbo-submodule-key"
] as const

type MandatoryWorkspaceRule = (typeof MANDATORY_WORKSPACE_RULES)[number]

/** Every rule the workspace gate runs, each on one of the two rosters. */
type WorkspaceRule = ExemptableWorkspaceRule | MandatoryWorkspaceRule

/** A finding of the workspace gate: its rule is one of the rosters', so a check that names a rule by an id neither
 * roster holds fails the typecheck where it names it. */
export type WorkspaceFinding<Rule extends WorkspaceRule = WorkspaceRule> = Finding<Rule>

/**
 * An exception's path, repository-relative and plain, as the gate's findings name their files: one ending in "/" names a
 * directory and every file beneath it, any other one file, each compared as written. A path with a `.`, `..` or empty
 * segment, or a leading "/", is refused when the toolchain is read, since it would name no file as written ("./" a
 * prefix of every file once its dots were dropped).
 */
const ExceptionPath = Schema.String.check(
	Schema.makeFilter(
		(path: string) => isPlainPath(Str.endsWith("/")(path) ? Str.slice(0, -1)(path) : path),
		{
			expected:
				'a plain repository-relative path, as packages/a/src/b.ts, or a directory ending in "/", as packages/a/'
		}
	)
)

/** Exception paths, each an ExceptionPath. */
const Paths = Schema.Array(ExceptionPath)

/** The repository's exceptions: files a workspace gate rule does not hold, by its id. Exceptions live in the
 * repository's toolchain.config.ts, never inline, and naming a rule the gate does not run, or one no exception
 * excuses, is refused, by type and when the toolchain is read. */
export const Exceptions = Schema.Array(
	Schema.Struct({ rule: Schema.Literals(EXEMPTABLE_WORKSPACE_RULES), files: Paths })
)

export type Exceptions = typeof Exceptions.Type

/** Packages a repository bans beside the standard's (the preset's BANNED_PACKAGES), each by its name on npm and why,
 * which every refusal quotes: a repository adds to the standard's and never lifts one. */
export const BannedPackages = Schema.Array(
	Schema.Struct({ name: Schema.NonEmptyString, message: Schema.NonEmptyString })
)

export type BannedPackages = typeof BannedPackages.Type

/** The workspace packages that use no Effect, by repository-relative directory without a trailing "/": each runs
 * the Effect-free lint rules, its tsconfig extends the dev tools' Effect-free base, and it depends on no `effect`. */
export const EffectFree = Schema.Array(Schema.String)
