import { Array as Arr, Option, Result, String as Str } from "effect"
import type { Exceptions, WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The repository's exceptions, judged by use: an exception's path, as written (rules.ts ExceptionPath, a plain path
 * compared exactly, a directory by a trailing "/"), excuses the findings of its rule at the file it names or beneath
 * the directory it names, and an entry, one path of one exception, that excuses no finding is itself a finding
 * (dead-paths, which no exception excuses), at that path's line in toolchain.config.ts. So a stale exception, whose
 * finding is fixed, never outlives it to excuse the next finding at its path, and no exception excuses the check of the
 * exceptions.
 */

/** One path of one exception: the rule it names and the path, as written. */
type Entry = Readonly<{ rule: Exceptions[number]["rule"]; path: string }>

/** Whether an entry names a finding: its rule, and its path the finding's file from the root, or a directory above it. */
const names =
	(root: string, finding: WorkspaceFinding) =>
	(entry: Entry): boolean =>
		entry.rule === finding.rule &&
		(Str.endsWith("/")(entry.path)
			? Str.startsWith(`${root}/${entry.path}`)(finding.file)
			: finding.file === `${root}/${entry.path}`)

/** The 1-based line of a text that first holds `needle` in quotes, else the first. */
const lineOf = (text: string, needle: string): number =>
	Option.getOrElse(
		Arr.findFirstIndex(Str.split("\n")(text), (line) => Str.includes(`"${needle}"`)(line)),
		() => 0
	) + 1

/**
 * The findings left once the exceptions excuse theirs, and a dead-paths finding for each entry that excused none, at
 * its line of the toolchain configuration (its text and its path from the root).
 */
export const exceptedFindings = (
	input: Readonly<{
		root: string
		toolchain: Readonly<{ path: string; text: string; exceptions: Exceptions }>
		findings: ReadonlyArray<WorkspaceFinding>
	}>
): ReadonlyArray<WorkspaceFinding> => {
	const entries = Arr.flatMap(input.toolchain.exceptions, (exception) =>
		Arr.map(exception.files, (path): Entry => ({ rule: exception.rule, path }))
	)
	const [kept, excused] = Arr.partition(input.findings, (finding) =>
		Arr.some(entries, names(input.root, finding)) ? Result.fail(finding) : Result.succeed(finding)
	)
	const unused = Arr.filter(
		entries,
		(entry) => !Arr.some(excused, (finding) => names(input.root, finding)(entry))
	)
	return [
		...kept,
		...Arr.map(unused, (entry): WorkspaceFinding<"dead-paths"> => ({
			file: `${input.root}/${input.toolchain.path}`,
			line: lineOf(input.toolchain.text, entry.path),
			column: 1,
			rule: "dead-paths",
			message: `The ${entry.rule} exception's path ${entry.path} excuses no finding of the repository: it would excuse the next one at its path unseen. Delete it.`
		}))
	]
}
