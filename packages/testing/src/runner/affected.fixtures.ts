import { Array as Arr, Effect, FileSystem, String as Str } from "effect"
import { element, type FiniteSpace, finite } from "#gen.ts"
import { ran } from "#runner/consumer.fixtures.ts"

/**
 * The names a repository's tracked files are drawn from: one whose name begins with a space, one beginning with a tab,
 * one ending with a space, and a plain one. git lists paths in byte order, so a tab's and a space's come first.
 */
const NAMES = ["plain.ts", " leading-space.ts", "\tleading-tab.ts", "trailing-space.ts "] as const

/** Every non-empty set of NAMES a repository tracks, as each draws them in NAMES' order. */
export const trackedNames: FiniteSpace<ReadonlyArray<string>> = finite((source) => {
	const kept = Arr.filter(NAMES, () => source.draw(element([false, true])))
	return Arr.isReadonlyArrayNonEmpty(kept) ? kept : [NAMES[0]]
})

/** What each set of names reaches: its first path in git's order beginning with white space, or not. */
export const TRACKED_SITUATIONS = [
	"its first path begins with white space",
	"it begins plainly"
] as const

/** The situation a set of names reaches (TRACKED_SITUATIONS). */
export const trackedSituationOf = (
	names: ReadonlyArray<string>
): (typeof TRACKED_SITUATIONS)[number] =>
	Arr.some(names, (name) => name !== Str.trimStart(name))
		? "its first path begins with white space"
		: "it begins plainly"

/** Writes each of `names` into `directory`, a git repository made there, and adds them all to its index. */
export const repositoryTracking = (directory: string, names: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* ran(directory, "git", ["init", "-q"], {})
		yield* Effect.forEach(names, (name) => fs.writeFileString(`${directory}/${name}`, ""), {
			discard: true
		})
		yield* ran(directory, "git", ["add", "--", ...names], {})
		return directory
	})
