import { Array as Arr, Effect, FileSystem, Option, String as Str } from "effect"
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

/** The repository runner entries are placed against (runnerEntries). */
export const REPOSITORY = "/checkout/repo"

/**
 * A runner's one entry as a path names it: a file of the repository written plainly, through `..` that stays in it,
 * through `..` that leaves it and comes back, through a doubled slash, under its node_modules (an installed runner),
 * through `..` that leaves it, elsewhere, and its root.
 */
const ENTRIES = [
	"/checkout/repo/runner/cli-entry.ts",
	"/checkout/repo/runner/search/../cli-entry.ts",
	"/checkout/repo/../repo/runner/cli-entry.ts",
	"/checkout/repo//runner/cli-entry.ts",
	"/checkout/repo/node_modules/@bjornpagen/testing/src/runner/cli-entry.ts",
	"/checkout/repo/../other/runner/cli-entry.ts",
	"/elsewhere/runner/cli-entry.ts",
	"/checkout/repo/."
] as const

/** An entry of ENTRIES. */
export type Entry = (typeof ENTRIES)[number]

/** Every entry of ENTRIES. */
export const runnerEntries: FiniteSpace<Entry> = finite((source) => source.draw(element(ENTRIES)))

/**
 * Where an entry places a runner, by the specification: its roots, the entry's file as its path from the repository's
 * root, or none for an installed runner (its closure held by the lockfile); or the refusal of an entry that lies
 * outside the repository, or is its root.
 */
export type Placed =
	| Readonly<{ kind: "roots"; roots: ReadonlyArray<string> }>
	| Readonly<{ kind: "refused"; because: Because }>

/** What a refusal of a runner says of its entry against the repository. */
const REFUSALS = ["lies outside", "is the root of"] as const

/** What a refusal says (REFUSALS), or that it says neither. */
type Because = (typeof REFUSALS)[number] | "says neither"

/** What a refusal's message says of its entry against the repository (Because). */
export const becauseOf = (message: string): Because =>
	Option.getOrElse(
		Arr.findFirst(REFUSALS, (reason) => Str.includes(` ${reason} `)(message)),
		(): Because => "says neither"
	)

/** Where each entry places its runner (Placed): as the path resolves, `.`, `..` and empty segments resolved. */
export const PLACED: Readonly<Record<Entry, Placed>> = {
	"/checkout/repo/runner/cli-entry.ts": { kind: "roots", roots: ["runner/cli-entry.ts"] },
	"/checkout/repo/runner/search/../cli-entry.ts": { kind: "roots", roots: ["runner/cli-entry.ts"] },
	"/checkout/repo/../repo/runner/cli-entry.ts": { kind: "roots", roots: ["runner/cli-entry.ts"] },
	"/checkout/repo//runner/cli-entry.ts": { kind: "roots", roots: ["runner/cli-entry.ts"] },
	"/checkout/repo/node_modules/@bjornpagen/testing/src/runner/cli-entry.ts": {
		kind: "roots",
		roots: []
	},
	"/checkout/repo/../other/runner/cli-entry.ts": { kind: "refused", because: "lies outside" },
	"/elsewhere/runner/cli-entry.ts": { kind: "refused", because: "lies outside" },
	"/checkout/repo/.": { kind: "refused", because: "is the root of" }
}

/** What each entry reaches: a file of the repository, an installed runner, or a refusal. */
export const ENTRY_SITUATIONS = [
	"a file of the repository",
	"an installed runner",
	"refused"
] as const

/** The situation an entry reaches (ENTRY_SITUATIONS), by where it places its runner (PLACED). */
export const entrySituationOf = (entry: Entry): (typeof ENTRY_SITUATIONS)[number] => {
	const placed = PLACED[entry]
	if (placed.kind === "refused") {
		return "refused"
	}
	return Arr.isReadonlyArrayNonEmpty(placed.roots)
		? "a file of the repository"
		: "an installed runner"
}
