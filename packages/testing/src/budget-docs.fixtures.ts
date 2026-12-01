import { Array as Arr, String as Str } from "effect"
import { element, finite } from "#gen.ts"

/** A stale derivation paragraph and what stands around it in its comment, as data. */
export type DocCase = Readonly<{
	count: (typeof COUNTS)[number]
	clause: (typeof CLAUSES)[number]
	rest: (typeof RESTS)[number]
	width: (typeof WIDTHS)[number]
	before: (typeof BEFORE)[number]
	after: (typeof AFTER)[number]
}>

const COUNTS = [1, 4, 5, 300, 1_000] as const
const CLAUSES = [
	"as it ran before",
	"the rotating stream's exploration as it stood, which no claim reads"
] as const
const RESTS = [
	"",
	"steered, one case per situation: each steered case reaches the situation its turn aims at"
] as const
const WIDTHS = [80, 120] as const
const BEFORE = ["nothing", "a plain line", "a line naming runs"] as const
const AFTER = ["a tag", "the comment's end", "a blank line"] as const

export const DOC_SITUATIONS = [
	"a rest after the clause",
	"no rest",
	"a tag after it",
	"the comment's end after it",
	"a blank line after it",
	"a line naming runs before it"
] as const

/** Every case of the box. */
export const docCases = finite((source): DocCase => ({
	count: source.draw(element(COUNTS)),
	clause: source.draw(element(CLAUSES)),
	rest: source.draw(element(RESTS)),
	width: source.draw(element(WIDTHS)),
	before: source.draw(element(BEFORE)),
	after: source.draw(element(AFTER))
}))

/** Words laid out within `width`, the first line after `first`, the others after `rest`, as a person wraps them. */
const laidOut = (
	words: ReadonlyArray<string>,
	first: string,
	rest: string,
	width: number
): Array<string> =>
	Arr.reduce(words, [first], (lines, word) => {
		const last = lines[lines.length - 1] ?? ""
		const open = last === first || last === rest
		return !open && last.length + 1 + word.length > width
			? [...lines, `${rest}${word}`]
			: [...Arr.dropRight(lines, 1), open ? `${last}${word}` : `${last} ${word}`]
	})

/** The plain line a comment may hold before the paragraph, and the line that names a runs count. */
export const PLAIN = "\t * A budget of its own."
export const NAMING = "\t * Its pre-conversion budget: runs 25, coverage cases 200."
export const TAG = "\t * @decision steered 12"

/** A module whose one comment holds the case's paragraph, and the line its comment's text starts on. */
export const moduleOf = (c: DocCase): string => {
	const text = `@derivation runs ${c.count}, ${c.clause}${c.rest === "" ? "" : `; ${c.rest}`}`
	const paragraph = laidOut(Str.split(text, " "), "\t * ", "\t *   ", c.width)
	const before = c.before === "nothing" ? [] : [c.before === "a plain line" ? PLAIN : NAMING]
	const after =
		c.after === "a tag"
			? [TAG, "\t */"]
			: c.after === "a blank line"
				? ["\t *", TAG, "\t */"]
				: ["\t */"]
	return Arr.join(
		[
			"const x = {",
			"\t/**",
			...before,
			...paragraph,
			...after,
			"\tbudget: { floor: 1, steered: 0 }",
			"}"
		],
		"\n"
	)
}
