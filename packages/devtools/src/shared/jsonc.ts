import { Array as Arr, Effect, Option } from "effect"
import {
	findNodeAtLocation,
	type Node,
	type ParseError,
	parse,
	parseTree,
	printParseErrorCode
} from "jsonc-parser"
import { DevtoolFailure } from "#shared/devtool.ts"

/**
 * The dev tools' one reader of JSON: JSON with comments, the JSON TypeScript reads a tsconfig as, whose comments and
 * trailing commas are its own, and JSON as Node reads a package.json, which admits neither. Whatever else a JSON parser
 * refuses each refuses too, naming the file, the offset and the error, so a text it cannot read whole is never read in
 * part.
 */

/** The failure that names where `file`'s text is not the JSON it is read as. */
const unreadAt = (file: string, json: string, error: ParseError): DevtoolFailure =>
	DevtoolFailure.make({
		detail: `${file} is not ${json}: ${printParseErrorCode(error.error)} at offset ${String(error.offset)}`
	})

/** The value `file`'s text holds, read as JSON with comments, or the failure that names where it is not. */
export const jsoncValueOf = (
	file: string,
	text: string
): Effect.Effect<unknown, DevtoolFailure> => {
	const errors: Array<ParseError> = []
	const value: unknown = parse(text, errors, { allowTrailingComma: true })
	return Option.match(Arr.head(errors), {
		onNone: () => Effect.succeed(value),
		onSome: (error) => Effect.fail(unreadAt(file, "JSON with comments", error))
	})
}

/** The syntax tree of `file`'s text read as JSON as Node reads it, no comment and no trailing comma, so a check names
 * the line a value is written on: each node's type, its offset in the text, its value where it is a literal, and its
 * children where it is an object (its properties, each its key and its value) or an array; a text that is not one JSON
 * value fails. */
export const jsonTreeOf = (file: string, text: string): Effect.Effect<Node, DevtoolFailure> => {
	const errors: Array<ParseError> = []
	const tree = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false })
	return Option.match(Arr.head(errors), {
		onNone: () =>
			Effect.fromOption(Option.fromUndefinedOr(tree)).pipe(
				Effect.mapError(() => DevtoolFailure.make({ detail: `${file} holds no JSON value` }))
			),
		onSome: (error) => Effect.fail(unreadAt(file, "JSON", error))
	})
}

/** The tree of an object's member by its key; none where the tree is no object or holds no such member. */
export const memberOf = (tree: Node, key: string): Option.Option<Node> =>
	Option.fromUndefinedOr(findNodeAtLocation(tree, [key]))
