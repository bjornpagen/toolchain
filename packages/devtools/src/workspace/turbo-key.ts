import { Array as Arr, Effect, Option, Schema, String as Str } from "effect"
import { DevtoolFailure } from "#shared/devtool.ts"
import type { Submodule } from "#shared/git.ts"
import { SUBMODULE_KEY } from "#shared/submodule-key.ts"
import { TURBO_CONFIG } from "#workspace/root-tasks.ts"
import type { WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The submodules' key in turbo's hash (turbo-submodule-key): a repository whose index records a submodule, and that
 * runs turbo (it holds a turbo.json), lists TOOLCHAIN_SUBMODULES in turbo.json's globalEnv, the variables turbo hashes
 * into every task and hands it. toolchain-turbo sets it to the submodules' key (shared/submodule-key.ts: each
 * submodule's checkout and its files' changes), so a task whose tool or configuration lives in a submodule (each
 * package's typecheck runs toolchain-typecheck from vendor/toolchain over a tsconfig extending the toolchain's base)
 * runs again when that submodule's checkout or files change; unlisted, turbo's strict environment drops the variable,
 * and a run after a bump replays the pass the toolchain of the commit before gave. A repository with no turbo.json, or
 * whose index records no submodule, is left alone.
 */

/** turbo.json's key for the variables turbo hashes into every task and hands it. */
const GLOBAL_ENV = "globalEnv"

/** What the rule reads of turbo.json: the variables turbo hashes into every task. */
const Turbo = Schema.fromJsonString(
	Schema.Struct({ globalEnv: Schema.String.pipe(Schema.Array, Schema.optionalKey) })
)

/** The 1-based line of turbo.json that holds the globalEnv key, else the first. */
const globalEnvLine = (text: string): number =>
	Option.match(Arr.findFirstIndex(Str.split("\n")(text), Str.includes(`"${GLOBAL_ENV}":`)), {
		onNone: () => 1,
		onSome: (at) => at + 1
	})

/**
 * The finding of a turbo.json whose globalEnv lists no TOOLCHAIN_SUBMODULES, at that key (or the file's first line,
 * where it has none), in a repository whose index records a submodule (`submodules`, git.ts submodulesUnder); none
 * where it lists it, where the index records no submodule, or where the repository has no turbo.json. A text that is
 * not the JSON the gate reads fails the gate.
 */
export const turboKeyFindings = (
	input: Readonly<{
		root: string
		turbo: Option.Option<string>
		submodules: ReadonlyArray<Submodule>
	}>
): Effect.Effect<ReadonlyArray<WorkspaceFinding<"turbo-submodule-key">>, DevtoolFailure> =>
	Option.match(input.turbo, {
		onNone: () => Effect.succeed([]),
		onSome: (text) =>
			Schema.decodeEffect(Turbo)(text).pipe(
				Effect.mapBoth({
					onSuccess: (config): ReadonlyArray<WorkspaceFinding<"turbo-submodule-key">> =>
						!Arr.isReadonlyArrayNonEmpty(input.submodules) ||
						Arr.contains(config.globalEnv ?? [], SUBMODULE_KEY)
							? []
							: [
									{
										file: `${input.root}/${TURBO_CONFIG}`,
										line: globalEnvLine(text),
										column: 1,
										rule: "turbo-submodule-key",
										message: `turbo.json's ${GLOBAL_ENV} lists no ${SUBMODULE_KEY}, so turbo hashes no submodule's checkout into a task: a task whose tool or configuration lives in a submodule replays the pass another commit of it gave, where toolchain-turbo hands every task the submodules' key.`,
										suggestion: `Add "${SUBMODULE_KEY}" to ${TURBO_CONFIG}'s ${GLOBAL_ENV}.`
									}
								],
					onFailure: (cause) =>
						DevtoolFailure.make({
							detail: `${TURBO_CONFIG} is not a turbo configuration the gate reads`,
							cause
						})
				})
			)
	})
