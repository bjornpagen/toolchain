import { Array as Arr, Option, Result, Schema, String as Str } from "effect"
import plugin from "#oxlint-plugin.ts"
import { listedFilesOf, sideEffectFree } from "#oxlint/rules/side-effect-free.ts"
import type { WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The dead-paths gate: every path a repository states about its files names one. An oxlint override whose globs match
 * no file lints nothing and says nothing true, and a module
 * side-effect-free's options list at a path that is none of the repository's own files (gitFilesUnder's: a submodule's
 * and a vendored tree's are another repository's, linted by its own gate and never under this listing) is checked
 * nowhere, while every file importing it reads its claims as proven; all outlive the files they were written for. The
 * globs the preset scopes its own blocks by (test modules, test scope) are the standard's definitions, which a
 * repository's files need not all match, and are left alone. An exception is judged by use, not by its path
 * (workspace/exceptions.ts): one that excuses no finding is a dead-paths finding too.
 */

/** The rule whose options list modules at files of the repository, as a configuration names it. */
export const LISTING_RULE = `${plugin.meta.name}/${"side-effect-free" satisfies keyof typeof plugin.rules}`

/** A rule's entry that carries options, `[level, options, ...]`, its first options decoded as side-effect-free reads
 * them; else none. */
const decodeListing = Schema.decodeUnknownOption(
	Schema.TupleWithRest(Schema.Tuple([Schema.Unknown, sideEffectFree.options]), [Schema.Unknown])
)

/**
 * Every path an oxlint configuration's scopes, the rules of its top and of each override, list a side-effect-free
 * module at, once each. An entry whose options do not decode lists none: the rule itself reports that in every file.
 */
export const listedPathsOf = (
	scopes: ReadonlyArray<Readonly<Record<string, unknown>>>
): ReadonlyArray<string> =>
	Arr.dedupe(
		Arr.flatMap(scopes, (rules) =>
			Option.match(decodeListing(rules[LISTING_RULE]), {
				onNone: () => [],
				onSome: ([, options]) => listedFilesOf(options)
			})
		)
	)

/** A glob as the gate reads it: segments of literal text, `*` within a segment, `?` for one character, `**` for any
 * number of segments, and `{a,b}` alternatives. A character class or a negation is a glob it cannot read. */
const UNREAD = ["[", "]", "!"] as const

/** A glob's alternatives: its first `{a,b}` group expanded, then the rest of each, left to right. */
const expanded = (glob: string): ReadonlyArray<string> =>
	Str.indexOf("{")(glob).pipe(
		Option.flatMap((open) =>
			Option.map(
				Str.indexOf("}")(Str.slice(open)(glob)),
				(length) => [open, open + length] as const
			)
		),
		Option.match({
			onNone: () => [glob],
			onSome: ([open, close]) =>
				Arr.flatMap(Str.split(",")(Str.slice(open + 1, close)(glob)), (choice) =>
					expanded(`${Str.slice(0, open)(glob)}${choice}${Str.slice(close + 1)(glob)}`)
				)
		})
	)

/** The counts a wildcard may consume of `available` items: none up to all of them. */
export const takings = (available: number): ReadonlyArray<number> =>
	Array.from({ length: available + 1 }, (_, taken) => taken)

/** Whether a segment matches a glob segment of literal characters, `*` and `?`. */
export const segmentMatches = (
	pattern: ReadonlyArray<string>,
	text: ReadonlyArray<string>
): boolean => {
	const [first, ...rest] = pattern
	if (first === undefined) {
		return text.length === 0
	}
	if (first === "*") {
		return Arr.some(takings(text.length), (taken) => segmentMatches(rest, Arr.drop(text, taken)))
	}
	const [character, ...others] = text
	return (
		character !== undefined &&
		(first === "?" || first === character) &&
		segmentMatches(rest, others)
	)
}

/** Whether a path's segments match a glob's: `**` consumes any number of segments, none included. */
const segmentsMatch = (glob: ReadonlyArray<string>, path: ReadonlyArray<string>): boolean => {
	const [first, ...rest] = glob
	if (first === undefined) {
		return path.length === 0
	}
	if (first === "**") {
		return Arr.some(takings(path.length), (taken) => segmentsMatch(rest, Arr.drop(path, taken)))
	}
	const [segment, ...others] = path
	return (
		segment !== undefined &&
		segmentMatches(Str.split("")(first), Str.split("")(segment)) &&
		segmentsMatch(rest, others)
	)
}

/** Whether a repository-relative path matches a glob. */
export const globMatches = (glob: string, path: string): boolean =>
	Arr.some(expanded(glob), (alternative) =>
		segmentsMatch(Str.split("/")(alternative), Str.split("/")(path))
	)

/** The 1-based line of a text that first holds `needle` in quotes, else the first. */
const lineOf = (text: string, needle: string): number =>
	Option.getOrElse(
		Arr.findFirstIndex(Str.split("\n")(text), (line) => Str.includes(`"${needle}"`)(line)),
		() => 0
	) + 1

/** An oxlint configuration of the repository's own as the dead-paths gate reads it, as oxlint resolves it (core-lint.ts
 * JudgedConfiguration): its path from the root and its text, which a finding points into, the globs its overrides
 * hold and leave out, each read from the configuration's directory as oxlint reads it, and the paths its
 * side-effect-free options list modules at (listedPathsOf). */
type StatedLint = Readonly<{
	path: string
	text: string
	globs: ReadonlyArray<string>
	listed: ReadonlyArray<string>
}>

/** What the dead-paths gate reads: the repository's root and files (by their path from the root), every oxlint
 * configuration of its own (StatedLint), and the preset's own globs. */
type Stated = Readonly<{
	root: string
	files: ReadonlyArray<string>
	lint: ReadonlyArray<StatedLint>
	standard: ReadonlyArray<string>
}>

/** The files of the repository beneath a configuration's directory, each by its path from there, as the configuration's
 * globs name them: every file for the root's. */
const filesFrom = (files: ReadonlyArray<string>, configuration: string): ReadonlyArray<string> => {
	const directory = Arr.join(Arr.dropRight(Str.split("/")(configuration), 1), "/")
	return Str.isEmpty(directory)
		? files
		: Arr.filterMap(files, (file) =>
				Str.startsWith(`${directory}/`)(file)
					? Result.succeed(Str.slice(directory.length + 1)(file))
					: Result.failVoid
			)
}

/** Every glob of an override and every side-effect-free listing that names no file. */
export const deadPathFindings = (stated: Stated): ReadonlyArray<WorkspaceFinding<"dead-paths">> => {
	const deadGlobs = Arr.flatMap(stated.lint, (lint) => {
		const files = filesFrom(stated.files, lint.path)
		return Arr.filterMap(
			Arr.dedupe(Arr.filter(lint.globs, (glob) => !Arr.contains(stated.standard, glob))),
			(glob): Result.Result<WorkspaceFinding<"dead-paths">, void> => {
				if (Arr.some(UNREAD, (mark) => Str.includes(mark)(glob))) {
					return Result.succeed({
						file: `${stated.root}/${lint.path}`,
						line: lineOf(lint.text, glob),
						column: 1,
						rule: "dead-paths",
						message: `The override glob ${glob} holds a character class or a negation, which the gate cannot read: name the files with *, ** and {a,b}.`
					})
				}
				return Arr.some(files, (file) => globMatches(glob, file))
					? Result.failVoid
					: Result.succeed({
							file: `${stated.root}/${lint.path}`,
							line: lineOf(lint.text, glob),
							column: 1,
							rule: "dead-paths",
							message: `The override glob ${glob} names no file of the repository beneath its configuration's directory, which oxlint reads it from: it lints nothing. Delete it, or name the files it was written for.`
						})
			}
		)
	})
	const deadListings = Arr.flatMap(stated.lint, (lint) =>
		Arr.map(
			Arr.filter(lint.listed, (path) => !Arr.contains(stated.files, path)),
			(path): WorkspaceFinding<"dead-paths"> => ({
				file: `${stated.root}/${lint.path}`,
				line: lineOf(lint.text, path),
				column: 1,
				rule: "dead-paths",
				message: `side-effect-free lists a module at ${path}, which names no file of the repository's own (a submodule's or a vendored tree's files are another repository's, which this configuration never lints): no claim listed for it is checked, and every file importing it reads them as proven. Delete the listing, or list the module at its file's path from the root.`
			})
		)
	)
	return [...deadGlobs, ...deadListings]
}
