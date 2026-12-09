import { Array as Arr, Option, String as Str } from "effect"

/**
 * A runner config's include as the runner reads it (load.ts matchedBy): the file a runner config is in, the globs an
 * include may state, and whether one matches a module's path from the runner config's directory. A glob is
 * `/`-separated segments, each literal but for `*`, which stands for any run of characters within it, or `**`, which
 * stands for any number of segments, none included; any other glob syntax the runner refuses rather than match
 * something else. The workspace gate reads every runner config's include with this grammar (the dev tools'
 * workspace/test-system.ts, no-orphan-test-modules), so a test module it calls one no runner runs is one the runner
 * never runs.
 */

/** The file a package's runner config is in, at its root; a directory below the root holding one is a nested runner's. */
export const CONFIG_FILE = "test.config.ts"

/** The glob syntax beyond `*` and `**`, which no include may use. */
const UNSUPPORTED = ["?", "[", "]", "{", "}", "!"] as const

/** Whether a glob uses syntax beyond `*` and `**`, which the runner refuses. */
export const isUnsupportedGlob = (glob: string): boolean =>
	Arr.some(UNSUPPORTED, (sign) => Str.includes(sign)(glob))

/** Whether one path segment matches one glob segment, whose `*` stands for any run of characters. */
const segmentMatches = (pattern: string, segment: string): boolean => {
	const pieces = Str.split(pattern, "*")
	const first = Arr.headNonEmpty(pieces)
	const last = Arr.lastNonEmpty(pieces)
	if (pieces.length === 1) {
		return pattern === segment
	}
	if (
		!Str.startsWith(first)(segment) ||
		!Str.endsWith(last)(segment) ||
		first.length + last.length > segment.length
	) {
		return false
	}
	let rest = Str.slice(first.length, segment.length - last.length)(segment)
	for (const piece of Arr.drop(Arr.dropRight(pieces, 1), 1)) {
		const found = Str.indexOf(piece)(rest)
		if (Option.isNone(found)) {
			return false
		}
		rest = Str.slice(found.value + piece.length)(rest)
	}
	return true
}

/** Whether path segments match glob segments, `**` standing for any number of segments, none included. */
export const globMatches = (pattern: ReadonlyArray<string>, path: ReadonlyArray<string>): boolean =>
	Option.match(Arr.head(pattern), {
		onNone: () => path.length === 0,
		onSome: (first) =>
			first === "**"
				? globMatches(Arr.drop(pattern, 1), path) ||
					(path.length > 0 && globMatches(pattern, Arr.drop(path, 1)))
				: Option.match(Arr.head(path), {
						onNone: () => false,
						onSome: (segment) =>
							segmentMatches(first, segment) && globMatches(Arr.drop(pattern, 1), Arr.drop(path, 1))
					})
	})

/** Whether a glob matches a module's path from its runner config's directory, each split at `/`. */
export const includes = (glob: string, path: string): boolean =>
	globMatches(Str.split(glob, "/"), Str.split(path, "/"))
