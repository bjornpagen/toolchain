import { regex } from "arkregex"
import { Array as Arr, Effect, Option, Schema, String as Str } from "effect"
import { wordsOf } from "#random.ts"
import {
	type Chooser,
	forcedChooser,
	prefixChooser,
	randomChooser,
	simplestChooser
} from "#source.ts"
import { tokenOf, valuesFromToken } from "#tape.ts"

/**
 * What a case was drawn under: steered by the required situations still pending when its window began, named by
 * their places among the suite's declared requirements in turn order (Turns), the one the case aimed at first and the
 * rest from it, ascending and wrapping; or unsteered, as a rotating case and an exhaustion's are. A steered generator
 * decodes one tape into different cases under different steering, so a replay draws under exactly what its case was
 * drawn under.
 */
const Drawn = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("unsteered") }),
	Schema.Struct({ kind: Schema.Literal("steered"), pending: Schema.Array(Schema.Int) })
])

export type Drawn = typeof Drawn.Type

/**
 * The chooser a case was drawn by, as a token names it when its tape never came back (its worker lost as it ran, or its
 * case used after it ended): a seeded stream's, its seed and how many words it skipped; a prefix of fixed decisions and
 * another chooser after them (an exhaustion's branch, its rest the simplest); or the simplest. A chooser is
 * deterministic, so its case, drawn again by it, draws again everything the first drew, the check's own draws among it.
 */
export type TokenChooser =
	| Readonly<{ kind: "random"; seed: number; skip: number }>
	| Readonly<{ kind: "prefix"; values: ReadonlyArray<number>; rest: TokenChooser }>
	| Readonly<{ kind: "simplest" }>

const TokenChooser: Schema.Codec<TokenChooser> = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("random"), seed: Schema.Int, skip: Schema.Int }),
	Schema.Struct({
		kind: Schema.Literal("prefix"),
		values: Schema.Array(Schema.Int),
		rest: Schema.suspend(() => TokenChooser)
	}),
	Schema.Struct({ kind: Schema.Literal("simplest") })
])

/** A case a replay runs again by every value of its tape, the property's own draws and observations included. */
export const TapeCase = Schema.Struct({
	kind: Schema.Literal("tape"),
	drawn: Drawn,
	values: Schema.Array(Schema.Int)
})

export type TapeCase = typeof TapeCase.Type

/**
 * One case as a replay runs it again, under what it was drawn under: by its tape (TapeCase), or, where its tape never
 * came back, by the chooser that drew it (TokenChooser).
 */
const ReplayCase = Schema.Union([
	TapeCase,
	Schema.Struct({ kind: Schema.Literal("chooser"), drawn: Drawn, chooser: TokenChooser })
])

export type ReplayCase = typeof ReplayCase.Type

/** The chooser a token's chooser names. */
const chooserOfToken = (chooser: TokenChooser): Chooser => {
	switch (chooser.kind) {
		case "random": {
			const words = wordsOf(chooser.seed)
			for (let used = 0; used < chooser.skip; used += 1) {
				words.next()
			}
			return randomChooser(words)
		}
		case "prefix":
			return prefixChooser(
				Float64Array.from(chooser.values),
				chooser.values.length,
				chooserOfToken(chooser.rest)
			)
		case "simplest":
			return simplestChooser
	}
}

/** The chooser that draws a replayed case again: its tape's values forced (and nothing after them), or its chooser. */
export const replayChooserOf = (replayed: ReplayCase): Chooser => {
	switch (replayed.kind) {
		case "tape":
			return forcedChooser(Float64Array.from(replayed.values), replayed.values.length)
		case "chooser":
			return chooserOfToken(replayed.chooser)
	}
}

/** The mark that opens a tape field naming a chooser, where a tape field's values never begin. */
const CHOOSER_MARK = "~"

/** A chooser as a token's last field writes it after CHOOSER_MARK: `r<seed>.<skip>`, `s`, or `p<values>/<rest>`, base 36. */
const chooserText = (chooser: TokenChooser): string => {
	switch (chooser.kind) {
		case "random":
			return `r${chooser.seed.toString(36)}.${chooser.skip.toString(36)}`
		case "prefix":
			return `p${tokenOf(Float64Array.from(chooser.values), chooser.values.length)}/${chooserText(chooser.rest)}`
		case "simplest":
			return "s"
	}
}

/** A chooser field's random chooser: its seed and skip in base 36. */
const RANDOM_FIELD = regex("^r([0-9a-z]+)[.]([0-9a-z]+)$")

/** A chooser field's prefix: its values in base 36, then a slash and the chooser after them. */
const PREFIX_FIELD = regex("^p(-?[0-9a-z]+(?:[.]-?[0-9a-z]+)*)?/(.+)$")

/** The chooser a chooser field names (chooserText's inverse), none for a field that names none. */
const chooserFromText = (text: string): Option.Option<TokenChooser> => {
	if (text === "s") {
		return Option.some({ kind: "simplest" })
	}
	const random = RANDOM_FIELD.exec(text)
	if (random !== null) {
		return Option.some({
			kind: "random",
			seed: Number.parseInt(random[1], 36),
			skip: Number.parseInt(random[2], 36)
		})
	}
	const prefix = PREFIX_FIELD.exec(text)
	if (prefix !== null) {
		return Option.map(chooserFromText(prefix[2]), (rest) => ({
			kind: "prefix",
			values: Arr.fromIterable(valuesFromToken(prefix[1] ?? "")),
			rest
		}))
	}
	return Option.none()
}

/**
 * A token is `<suite>:<steering>:<tape>`, the tape the values every decision recorded (tape.ts tokenOf), and a kept token
 * is a literal in a consumer's test module, so a change to what a decision records (a decision added, dropped or read
 * otherwise) changes the case every kept token names. Such a change ships with its migration in the same commit: a
 * chooser that reads the old values as they were meant (source.ts translatedChooser, for 71eb30f's weighted decisions),
 * run by `toolchain-test kept migrate` (runner/search.ts translate), and a consumer line saying to run it.
 */

/** A replay request: the suite whose streams give way to one case, and that case. */
export type Replay = Readonly<{ suite: string; replayed: ReplayCase }>

/** A `TEST_REPLAY` value that is no replay token. */
class ReplayTokenUnreadable extends Schema.TaggedError<
	ReplayTokenUnreadable,
	{ readonly brand: unique symbol }
>()("ReplayTokenUnreadable", { token: Schema.String, message: Schema.String }) {}

const NIBBLE = 4

const UNSTEERED = "-"

/** A steering field: `-`, or a hexadecimal mask, and after a dot the hexadecimal place of the aimed requirement. */
const STEERING = regex("^(-|[0-9a-f]+([.][0-9a-f]+)?)$")

/** A tape field: base-36 whole numbers joined by dots, or nothing for an empty tape. */
const VALUES = regex("^(-?[0-9a-z]+([.]-?[0-9a-z]+)*)?$")

/** The hexadecimal mask whose bit `i` is set when requirement `i` is among `pending`, most significant digit first. */
const maskOf = (pending: ReadonlyArray<number>): string => {
	const nibbles = new Uint8Array(
		Arr.reduce(pending, 1, (width, place) => Math.max(width, Math.floor(place / NIBBLE) + 1))
	)
	for (const place of pending) {
		const at = Math.floor(place / NIBBLE)
		nibbles[at] = (nibbles[at] ?? 0) | (1 << (place % NIBBLE))
	}
	return Arr.join(
		Arr.map(Arr.reverse(Arr.fromIterable(nibbles)), (nibble) => nibble.toString(16)),
		""
	)
}

/** The requirements a mask sets, ascending. */
const pendingOfMask = (mask: string): ReadonlyArray<number> =>
	Arr.flatMap(Arr.reverse(Str.split(mask, "")), (digit, at) => {
		const nibble = Number.parseInt(digit, 16)
		return Arr.filter(
			Arr.makeBy(NIBBLE, (bit) => at * NIBBLE + bit),
			(place) => (nibble & (1 << (place % NIBBLE))) !== 0
		)
	})

const steeringOf = (drawn: Drawn): string => {
	switch (drawn.kind) {
		case "unsteered":
			return UNSTEERED
		case "steered":
			return Option.match(Arr.head(drawn.pending), {
				onNone: () => maskOf(drawn.pending),
				onSome: (aim) => `${maskOf(drawn.pending)}.${aim.toString(16)}`
			})
	}
}

/**
 * What a steering field says a case was drawn under: none when it names an aim among nothing pending, no aim among
 * something pending, or an aim that is not pending.
 */
const drawnOf = (steering: string): Option.Option<Drawn> => {
	if (steering === UNSTEERED) {
		return Option.some({ kind: "unsteered" })
	}
	const fields = Str.split(steering, ".")
	const pending = pendingOfMask(Arr.headNonEmpty(fields))
	return Option.match(Arr.get(fields, 1), {
		onNone: () =>
			Arr.isReadonlyArrayNonEmpty(pending)
				? Option.none()
				: Option.some({ kind: "steered", pending }),
		onSome: (aimed) => {
			const aim = Number.parseInt(aimed, 16)
			return Option.map(
				Arr.findFirstIndex(pending, (place) => place === aim),
				(first) => ({
					kind: "steered",
					pending: Arr.map(pending, (_, i) => Arr.getUnsafe(pending, (first + i) % pending.length))
				})
			)
		}
	})
}

/**
 * A case's replay token, as `TEST_REPLAY` takes it: `<suite>:<steering>:<tape>`. The steering is `-` for an unsteered
 * case, and otherwise a hexadecimal mask whose bit `i` is set when the suite's requirement `i` was still pending ("0"
 * when none was), followed, when one was, by a dot and the hexadecimal place of the requirement the case aimed at; the
 * tape is its values in base 36, joined by dots, or, for a case named by its chooser, `~` and the chooser (chooserText).
 */
export const replayTokenOf = (suite: string, replayed: ReplayCase): string =>
	`${suite}:${steeringOf(replayed.drawn)}:${tapeField(replayed)}`

/** A token's last field: a tape's values, or a chooser's mark and text. */
const tapeField = (replayed: ReplayCase): string => {
	switch (replayed.kind) {
		case "tape":
			return tokenOf(Float64Array.from(replayed.values), replayed.values.length)
		case "chooser":
			return `${CHOOSER_MARK}${chooserText(replayed.chooser)}`
	}
}

/** The case a token's last field names under `drawn`: its tape's values, or its chooser; none for a field naming neither. */
const replayedOf = (field: string, drawn: Drawn): Option.Option<ReplayCase> =>
	Str.startsWith(CHOOSER_MARK)(field)
		? Option.map(chooserFromText(Str.slice(CHOOSER_MARK.length)(field)), (chooser) => ({
				kind: "chooser",
				drawn,
				chooser
			}))
		: VALUES.test(field)
			? Option.some({ kind: "tape", drawn, values: Arr.fromIterable(valuesFromToken(field)) })
			: Option.none()

/** The replay a token names. A suite's label may hold colons; the token's last two fields never do. */
export const replayOf = (token: string): Effect.Effect<Replay, ReplayTokenUnreadable> => {
	const unreadable = ReplayTokenUnreadable.make({
		token,
		message: `TEST_REPLAY='${token}' is no replay token: a token is <suite>:<steering>:<tape or ~chooser>, as a failure prints it`
	})
	const tapeAt = Str.lastIndexOf(":")(token)
	const steeringAt = Option.flatMap(tapeAt, (at) => Str.lastIndexOf(":")(Str.slice(0, at)(token)))
	return Option.match(Option.all([steeringAt, tapeAt]), {
		onNone: () => Effect.fail(unreadable),
		onSome: ([steeringStart, tapeStart]) => {
			const suite = Str.slice(0, steeringStart)(token)
			const steering = Str.slice(steeringStart + 1, tapeStart)(token)
			const tape = Str.slice(tapeStart + 1)(token)
			const replayed =
				Str.isNonEmpty(suite) && STEERING.test(steering)
					? Option.flatMap(drawnOf(steering), (under) => replayedOf(tape, under))
					: Option.none()
			return Option.match(replayed, {
				onNone: () => Effect.fail(unreadable),
				onSome: (named) => Effect.succeed({ suite, replayed: named })
			})
		}
	})
}
