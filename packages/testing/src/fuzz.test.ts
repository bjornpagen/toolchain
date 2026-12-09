/**
 * A fuzz time (fuzz.ts FuzzTime) decodes as Go's -fuzztime reads: a whole count of cases, milliseconds, seconds,
 * minutes or hours, each span of the run's CPU, every count of 1 to 3 in each unit; a text outside the grammar is
 * refused; and a budget it decodes to encodes as a fuzz time that decodes to it again, whatever its count. Oracle: the
 * specification, Go's grammar, each unit's span as Effect's Duration measures it.
 */
import { Duration, Effect, Exit, Number as Num, Schema, String as Str } from "effect"
import { assert } from "#assert.ts"
import type { Reached } from "#features.ts"
import {
	DRAWN,
	DURATIONS,
	fuzzTimes,
	isUnit,
	nearFuzzTimes,
	wholeFuzzTimes
} from "#fuzz.fixtures.ts"
import { FuzzTime } from "#fuzz.ts"
import { finite } from "#gen.ts"
import { property } from "#property.ts"

export const goFuzzTime = property.exhaust(finite(fuzzTimes), {
	box: "every count of 1 to 3 in each unit",
	needs: {},
	situations: [],
	check:
		() =>
		([count, unit]) =>
			Effect.map(Schema.decodeEffect(FuzzTime)(`${count}${unit}`), (budget) =>
				assert.deepEqual(
					budget,
					unit === "x"
						? { kind: "cases", cases: count }
						: { kind: "cpu", millis: Duration.toMillis(DURATIONS[unit](count)) }
				)
			),
	oracle: {
		kind: "specification",
		name: "Go's -fuzztime grammar: a whole count of cases, milliseconds, seconds, minutes or hours"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/fuzz.ts",
			original: "const SPANS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const",
			replacement: "const SPANS = { ms: 1, s: 1000, m: 60_000, h: 60_000 } as const",
			why: "An hour of a fuzz time is read as a minute; the property fails at 1h."
		}
	]
})

/**
 * A text decodes to a budget exactly when the grammar admits it, 1 to 9 digits and one of Go's units: a day, a
 * microsecond, a unit followed by another, no unit, no digit or ten of them are refused, never read as a budget of some
 * other unit, as a fuzz time read again past its decoding was (its hours its catch-all).
 */
export const fuzzTimeRefused = property.exhaust(finite(nearFuzzTimes), {
	box: "every count of 0 to 10 digits in each of Go's units and each near one",
	needs: {},
	situations: [],
	check:
		() =>
		([digits, unit]) =>
			Schema.decodeEffect(FuzzTime)(`${Str.repeat(digits)("7")}${unit}`).pipe(
				Effect.exit,
				Effect.map((exit) =>
					assert.equal(
						Exit.isSuccess(exit),
						Num.between(digits, { minimum: 1, maximum: 9 }) && isUnit(unit)
					)
				)
			),
	oracle: {
		kind: "specification",
		name: "Go's -fuzztime grammar, with the toolchain's 9 digits at most: decoded exactly when it admits the text"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/fuzz.ts",
			original: 'const FUZZ_TIME = regex("^([0-9]{1,9})(x|ms|s|m|h)$")',
			replacement: 'const FUZZ_TIME = regex("^([0-9]{1,9})(x|ms|s|m|h)")',
			why: "A unit followed by another is read as the first; the property fails at 7xs."
		},
		{
			file: "packages/testing/src/fuzz.ts",
			original: 'const FUZZ_TIME = regex("^([0-9]{1,9})(x|ms|s|m|h)$")',
			replacement: 'const FUZZ_TIME = regex("([0-9]{1,9})(x|ms|s|m|h)$")',
			why: "A count of ten digits is read as its last nine; the property fails."
		}
	]
})

/**
 * A budget a fuzz time decodes to encodes as a fuzz time (the script's TEST_FUZZTIME, scripts/fuzz.ts) that decodes to
 * it again, its count whatever its 9 digits allow: a span written in a smaller unit than its largest would pass 9
 * digits and be refused.
 */
export const fuzzTimeRoundTrip = property.explore(wholeFuzzTimes, {
	needs: {},
	situations: [
		"a count of cases",
		"a span of milliseconds",
		"a span of seconds",
		"a span of minutes",
		"a span of hours"
	] satisfies ReadonlyArray<Reached<(typeof DRAWN)[keyof typeof DRAWN]>>,
	check:
		(_, c) =>
		([count, unit]) =>
			Effect.gen(function* () {
				c.note(DRAWN[unit])
				const budget = yield* Schema.decodeEffect(FuzzTime)(`${count}${unit}`)
				const written = yield* Schema.encodeEffect(FuzzTime)(budget)
				const again = yield* Schema.decodeEffect(FuzzTime)(written)
				assert.deepEqual(again, budget)
			}),
	oracle: {
		kind: "specification",
		name: "decoding a budget's encoding is the budget"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/fuzz.ts",
			original: 'const LARGEST_FIRST = ["h", "m", "s"] as const',
			replacement: 'const LARGEST_FIRST = ["s"] as const',
			why: "A span of whole hours or minutes is written in seconds, past 9 digits for a large count, and refused; the property fails."
		},
		{
			file: "packages/testing/src/fuzz.ts",
			original: `\t\t? \`\${budget.cases}x\``,
			replacement: `\t\t? \`\${budget.cases}ms\``,
			why: "A count of cases is written as milliseconds and decodes to a span; the property fails."
		}
	]
})
