import { regex } from "arkregex"
import { Array as Arr, Option, String as Str } from "effect"

/**
 * The budget docs a module's comments still state after its budgets went off `runs` (budgets.ts): every JSDoc
 * paragraph tagged `@derivation runs <count>, <why>; <the rest>` states a count the budget no longer has, so it becomes
 * `@derivation floor <⌈count / 4⌉>, the floor stream it ran, and the rotating stream runs to its bound
 * (RISK_TARGET); <the rest>`, rewrapped at the paragraph's own width; and every other comment line that still names a
 * `runs` count is left as it is and listed, for a person to reword, since its prose is its own.
 */

/** A comment line left naming a `runs` count: its 1-based line and its text. */
export type LeftLine = Readonly<{ line: number; text: string }>

/** A module's text with its `@derivation runs` paragraphs restated, how many it restated, and the lines left. */
export type DocsRewritten = Readonly<{
	text: string
	restated: number
	left: ReadonlyArray<LeftLine>
}>

/** A JSDoc line: its indentation and the text after `* `, or none for any other line. */
export const docLine = (
	line: string
): Option.Option<Readonly<{ indent: string; body: string }>> => {
	const trimmed = Str.trimStart(line)
	if (!Str.startsWith("* ")(trimmed) && trimmed !== "*") {
		return Option.none()
	}
	return Option.some({
		indent: Str.slice(0, line.length - trimmed.length)(line),
		body: trimmed === "*" ? "" : Str.slice(2)(trimmed)
	})
}

/** Whether a doc line opens a tag or closes its comment, ending the paragraph before it. */
export const endsParagraph = (body: string, line: string): boolean =>
	Str.startsWith("@")(body) || Str.endsWith("*/")(Str.trim(line))

/** Words laid out on lines of at most `width` characters, the first after `first`, the rest after `rest`. */
export const wrapped = (
	words: ReadonlyArray<string>,
	first: string,
	rest: string,
	width: number
): Array<string> => {
	const lines: Array<string> = []
	let current = first
	let empty = true
	for (const word of words) {
		if (!empty && current.length + 1 + word.length > width) {
			lines.push(current)
			current = `${rest}${word}`
		} else {
			current = empty ? `${current}${word}` : `${current} ${word}`
		}
		empty = false
	}
	lines.push(current)
	return lines
}

/** The pattern of a stale derivation: its count, the clause that justified it, and the rest of the paragraph. */
const staleDerivation = regex("^@derivation runs ([0-9_]+),?\\s*([^;]*)(?:;\\s*(.*))?$", "su")

/** A line that still names a `runs` count. */
const namesRuns = regex("\\bruns:? [0-9]", "u")

/** `text`'s `@derivation runs` paragraphs restated, and the comment lines left naming a `runs` count. */
export const docsRewritten = (text: string): DocsRewritten => {
	const lines = Str.split(text, "\n")
	const out: Array<string> = []
	const left: Array<LeftLine> = []
	let restated = 0
	let i = 0
	while (i < lines.length) {
		const line = lines[i] ?? ""
		const doc = docLine(line)
		if (Option.isNone(doc) || !Str.startsWith("@derivation runs ")(doc.value.body)) {
			if (Option.isSome(doc) && namesRuns.test(doc.value.body)) {
				left.push({ line: i + 1, text: Str.trim(line) })
			}
			out.push(line)
			i += 1
			continue
		}
		const paragraph: Array<string> = [doc.value.body]
		let j = i + 1
		for (; j < lines.length; j += 1) {
			const next = lines[j] ?? ""
			const more = docLine(next)
			if (Option.isNone(more) || endsParagraph(more.value.body, next) || more.value.body === "") {
				break
			}
			paragraph.push(Str.trim(more.value.body))
		}
		const width = Arr.reduce(Arr.take(Arr.drop(lines, i), j - i), 0, (most, l) =>
			Math.max(most, l.length)
		)
		const joined = Arr.join(paragraph, " ")
		const match = staleDerivation.exec(joined)
		if (match === null) {
			for (const [k, l] of Arr.take(Arr.drop(lines, i), j - i).entries()) {
				left.push({ line: i + k + 1, text: Str.trim(l) })
			}
			for (const l of Arr.take(Arr.drop(lines, i), j - i)) {
				out.push(l)
			}
			i = j
			continue
		}
		const floor = Math.ceil(Number(Str.replaceAll("_", "")(match[1])) / 4)
		const rest =
			match[3] === undefined || Str.trim(match[3]) === "" ? "" : `; ${Str.trim(match[3])}`
		const restatedText = `@derivation floor ${floor}, the floor stream it ran, and the rotating stream runs to its bound (RISK_TARGET)${rest}`
		const prefix = `${doc.value.indent}* `
		for (const l of wrapped(
			Str.split(restatedText, " "),
			prefix,
			`${prefix}  `,
			Math.max(width, 80)
		)) {
			out.push(l)
		}
		restated += 1
		i = j
	}
	return { text: Arr.join(out, "\n"), restated, left }
}
