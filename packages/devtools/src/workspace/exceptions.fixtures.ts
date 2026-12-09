import { array, boolean, element, finite, type Gen } from "@bjornpagen/testing/gen"
import { Array as Arr, Exit, Option, Order, Result, Schema, String as Str } from "effect"
import { exceptedFindings } from "#workspace/exceptions.ts"
import { Exceptions, type WorkspaceFinding } from "#workspace/rules.ts"

/**
 * What the exceptions properties (exceptions.test.ts) draw: a repository's findings of two exemptable rules, each at a
 * file of its own, and its exceptions' entries, each built from one finding (live: at its file, or at a directory above
 * it, ending in "/"; unused: at its file but of the other rule, or at its file in another case) or from a file no
 * finding holds (unused); and the exception paths and rules toolchain.config.ts is read with.
 */

/** The rules a case's findings and entries name: two exemptable rules, so an entry of one names no finding of the other. */
const RULES = ["ts-only-extensions", "root-files"] as const

type Rule = (typeof RULES)[number]

/** The root a case's findings are reported under. */
const ROOT = "/repository"

/** The file the exceptions live in. */
const CONFIG = "toolchain.config.ts"

/** The directories a file lies in and the names it takes: a file's directories form its own, so none is another's. */
const segments = element(["src", "lib", "a"] as const)

const names = element(["index.ts", "main.ts", "x.js"] as const)

/** What an entry is, as the property names its situations. */
type Feature =
	| "an entry at its finding's file"
	| "an entry at a directory above its finding"
	| "an entry of the other rule at a finding's file"
	| "an entry at a finding's file in another case"
	| "an entry at a file with no finding"

/** An entry: its rule, its path as written, whether it excuses its finding (live), and what it is. */
type Entry = Readonly<{ rule: Rule; path: string; live: boolean; feature: Feature }>

/** A finding of a case, at a file under the root. */
type Found = Readonly<{ rule: Rule; file: string }>

/** A case: its findings, each at a file of its own and of one rule, and its entries, none two of one rule and path. */
type Case = Readonly<{ found: ReadonlyArray<Found>; entries: ReadonlyArray<Entry> }>

const otherOf = (rule: Rule): Rule => (rule === "root-files" ? "ts-only-extensions" : "root-files")

const entryOf =
	(found: Arr.NonEmptyReadonlyArray<Found>, spare: string): Gen<Entry> =>
	(source) => {
		const one = source.draw(element(found))
		const directories = Arr.dropRight(Str.split("/")(one.file), 1)
		const feature = source.draw(
			element([
				"an entry at its finding's file",
				"an entry at a directory above its finding",
				"an entry of the other rule at a finding's file",
				"an entry at a finding's file in another case",
				"an entry at a file with no finding"
			] as const)
		)
		switch (feature) {
			case "an entry at its finding's file":
				return { rule: one.rule, path: one.file, live: true, feature }
			case "an entry at a directory above its finding":
				return Arr.isReadonlyArrayNonEmpty(directories)
					? { rule: one.rule, path: `${Arr.join(directories, "/")}/`, live: true, feature }
					: {
							rule: one.rule,
							path: one.file,
							live: true,
							feature: "an entry at its finding's file"
						}
			case "an entry of the other rule at a finding's file":
				return { rule: otherOf(one.rule), path: one.file, live: false, feature }
			case "an entry at a finding's file in another case":
				return { rule: one.rule, path: Str.toUpperCase(one.file), live: false, feature }
			case "an entry at a file with no finding":
				return { rule: one.rule, path: spare, live: false, feature }
		}
	}

export const cases: Gen<Case> = (source) => {
	const files = Arr.dedupe(
		source.draw(
			array(
				(inner) =>
					Arr.join([...inner.draw(array(segments, { min: 0, max: 2 })), inner.draw(names)], "/"),
				{ min: 1, max: 4 }
			)
		)
	)
	const found = Arr.map(files, (file): Found => ({ file, rule: source.draw(element(RULES)) }))
	const held = Option.getOrThrow(Option.liftPredicate(found, Arr.isArrayNonEmpty))
	const spare = `spare/${source.draw(boolean) ? "index.ts" : "x.js"}`
	const drawn = source.draw(array(entryOf(held, spare), { min: 1, max: 4 }))
	return {
		found,
		entries: Arr.dedupeWith(drawn, (a, b) => a.rule === b.rule && a.path === b.path)
	}
}

/** Each entry's feature, as the property notes them. */
export const featuresOf = (one: Case): ReadonlyArray<Feature> =>
	Arr.map(one.entries, (entry) => entry.feature)

/** The toolchain configuration's text: each entry's path on a line of its own, so its finding's line is its own. */
const textOf = (one: Case): string =>
	Arr.join(
		Arr.map(one.entries, (entry) => `"${entry.path}"`),
		"\n"
	)

/** A finding as a case compares it: its rule, file and line. */
type Placed = Readonly<{ file: string; line: number; rule: string }>

/** Findings in one order, by their text, so the gate's order and the contract's need not agree. */
const sorted = (findings: ReadonlyArray<Placed>): ReadonlyArray<Placed> =>
	Arr.sort(
		findings,
		Order.mapInput(
			Order.String,
			(finding: Placed) => `${finding.file}:${finding.line}:${finding.rule}`
		)
	)

/** What the gate leaves of a case: each finding kept and each dead-paths finding, by its rule, file and line. */
export const outcomeOf = (one: Case): ReadonlyArray<Placed> =>
	sorted(
		Arr.map(
			exceptedFindings({
				root: ROOT,
				toolchain: {
					path: CONFIG,
					text: textOf(one),
					exceptions: Arr.map(RULES, (rule) => ({
						rule,
						files: Arr.filterMap(one.entries, (entry) =>
							entry.rule === rule ? Result.succeed(entry.path) : Result.failVoid
						)
					}))
				},
				findings: Arr.map(one.found, (found): WorkspaceFinding => ({
					file: `${ROOT}/${found.file}`,
					line: 1,
					column: 1,
					rule: found.rule,
					message: "found"
				}))
			}),
			({ file, line, rule }) => ({ file, line, rule })
		)
	)

/** Whether a live entry names a finding: its rule, and its path the finding's file or a directory above it. */
const excuses = (entry: Entry, found: Found): boolean =>
	entry.live &&
	entry.rule === found.rule &&
	(Str.endsWith("/")(entry.path)
		? Str.startsWith(entry.path)(found.file)
		: entry.path === found.file)

/** What the contract leaves of a case: each finding no live entry names, and a dead-paths finding at the first line
 * holding each unused entry's path. */
export const expectedOf = (one: Case): ReadonlyArray<Placed> =>
	sorted([
		...Arr.filterMap(one.found, (found) =>
			Arr.some(one.entries, (entry) => excuses(entry, found))
				? Result.failVoid
				: Result.succeed({ file: `${ROOT}/${found.file}`, line: 1, rule: found.rule })
		),
		...Arr.filterMap(one.entries, (entry) =>
			entry.live
				? Result.failVoid
				: Result.succeed({
						file: `${ROOT}/${CONFIG}`,
						line:
							Option.getOrThrow(
								Arr.findFirstIndex(one.entries, (other) => other.path === entry.path)
							) + 1,
						rule: "dead-paths"
					})
		)
	])

/** A path toolchain.config.ts states an exception at, and whether the gate reads it. */
type Stated = Readonly<{ rule: string; path: string; read: boolean }>

/**
 * The exceptions toolchain.config.ts is read with: plain paths and directories, read; a path with a `.`, `..` or empty
 * segment, a leading "/" or a backslash, and the root "./" whose dots dropped would prefix every file, refused; and an
 * exception of dead-paths, which judges the exceptions, refused whatever its path.
 */
export const statedPaths = finite((source): Stated =>
	source.draw(
		element([
			{ rule: "root-files", path: "a.ts", read: true },
			{ rule: "root-files", path: "src/a.ts", read: true },
			{ rule: "root-files", path: "src/", read: true },
			{ rule: "root-files", path: "./", read: false },
			{ rule: "root-files", path: "./a.ts", read: false },
			{ rule: "root-files", path: "src/../a.ts", read: false },
			{ rule: "root-files", path: "/a.ts", read: false },
			{ rule: "root-files", path: "src//a.ts", read: false },
			{ rule: "root-files", path: "src\\a.ts", read: false },
			{ rule: "root-files", path: "", read: false },
			{ rule: "root-files", path: "/", read: false },
			{ rule: "dead-paths", path: CONFIG, read: false }
		] as const)
	)
)

/** Whether toolchain.config.ts's exceptions decode with one exception at `stated`. */
export const readOf = (stated: Stated): boolean =>
	Exit.isSuccess(
		Schema.decodeUnknownExit(Exceptions)([{ rule: stated.rule, files: [stated.path] }])
	)
