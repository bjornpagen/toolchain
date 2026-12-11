import { Array as Arr, Effect, Option } from "effect"
import { array, element, type Gen, int } from "#gen.ts"
import {
	contentHashOf,
	type ContentHash,
	type RepoPath,
	repoPathOf,
	specifiersRead
} from "#runner/closure.ts"

/** A module a reader reads: its path's index among four, its kind and its text's index among three. */
type Read = Readonly<{ module: number; kind: ".ts" | ".tsx" | ".js"; text: number }>

/** One to eight reads, of four modules of three kinds over three texts, so texts repeat across paths and kinds. */
export const reads: Gen<ReadonlyArray<Read>> = array(
	(source): Read => ({
		module: int(0, 3)(source),
		kind: element([".ts", ".tsx", ".js"])(source),
		text: int(0, 2)(source)
	}),
	{ min: 1, max: 8 }
)

/** A read's text: what its parse answers from, and what its content hashes. */
const textOf = (read: Read): string => `export const t${read.text} = ${read.text}\n`

/** What the stand-in parse reads of a text: one specifier naming the text, in order. */
const parsedOf = (text: string): ReadonlyArray<string> => [`./${text.length}-${text}`]

/** A read's path. */
const pathOf = (read: Read): RepoPath =>
	Option.getOrThrow(repoPathOf(`src/m${read.module}${read.kind}`))

/**
 * Two processes' readers of one store, one after the other, each over the reads: how many parses each made, and what
 * each answered, in order. The parse stands in for the native parser and counts its calls.
 */
export const readTwice = (store: string, drawn: ReadonlyArray<Read>) =>
	Effect.gen(function* () {
		const contents = yield* Effect.forEach(drawn, (read) =>
			contentHashOf(new TextEncoder().encode(textOf(read)))
		)
		const readerAnswers = (parses: { count: number }) => {
			const syntax = specifiersRead(store, "parser@1", (_module, text) =>
				Effect.sync(() => {
					parses.count += 1
					return parsedOf(text)
				})
			)
			return Effect.forEach(
				Arr.zip(drawn, contents),
				([read, content]: readonly [Read, ContentHash]) =>
					syntax.runtimeSpecifiers(pathOf(read), content, textOf(read))
			)
		}
		const first = { count: 0 }
		const firstAnswers = yield* readerAnswers(first)
		const second = { count: 0 }
		const secondAnswers = yield* readerAnswers(second)
		return { parses: [first.count, second.count], answers: [firstAnswers, secondAnswers] }
	})

/**
 * What the two readers must give: the first parses each text once a kind (a text met again, under any path, is the
 * store's), the second parses none; each answers every read with its text's parse.
 */
export const expectedOf = (drawn: ReadonlyArray<Read>) => {
	const answers = Arr.map(drawn, (read) => parsedOf(textOf(read)))
	return {
		parses: [Arr.dedupe(Arr.map(drawn, (read) => `${read.kind} ${read.text}`)).length, 0],
		answers: [answers, answers]
	}
}
