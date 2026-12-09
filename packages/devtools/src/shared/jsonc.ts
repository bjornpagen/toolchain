import { Array as Arr, Effect, Option } from "effect"
import { type ParseError, parse, printParseErrorCode } from "jsonc-parser"
import { DevtoolFailure } from "#shared/devtool.ts"

/**
 * The dev tools' one reader of JSON with comments, the JSON TypeScript reads a tsconfig as: a comment and a trailing
 * comma are its own, and whatever else a JSON parser refuses it refuses too, naming the file, the offset and the error,
 * so a text it cannot read whole is never read in part.
 */

/** The value `file`'s text holds, read as JSON with comments, or the failure that names where it is not. */
export const jsoncValueOf = (
	file: string,
	text: string
): Effect.Effect<unknown, DevtoolFailure> => {
	const errors: Array<ParseError> = []
	const value: unknown = parse(text, errors, { allowTrailingComma: true })
	return Option.match(Arr.head(errors), {
		onNone: () => Effect.succeed(value),
		onSome: (error) =>
			Effect.fail(
				DevtoolFailure.make({
					detail: `${file} is not JSON with comments: ${printParseErrorCode(error.error)} at offset ${String(error.offset)}`
				})
			)
	})
}
