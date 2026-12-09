import { Array as Arr, Duration } from "effect"
import { dictionary, word } from "#dictionary.ts"
import { type Gen, int } from "#gen.ts"

/** What the -fuzztime grammar's properties (fuzz.ts FuzzTime) share: Go's units, and the duration each measures. */

/** Go's -fuzztime units: a count of cases (`x`), milliseconds, seconds, minutes or hours, the grammar's own words. */
const UNITS = dictionary(["x", "ms", "s", "m", "h"])

type Unit = (typeof UNITS)[number]

/** What a round trip's fuzz time was drawn in, by its unit, a situation each. */
export const DRAWN = {
	x: "a count of cases",
	ms: "a span of milliseconds",
	s: "a span of seconds",
	m: "a span of minutes",
	h: "a span of hours"
} as const satisfies Record<Unit, string>

/** A count of 1 to 3 in a unit. */
export const fuzzTimes: Gen<readonly [count: number, unit: Unit]> = (source) => [
	source.draw(int(1, 3)),
	source.draw(word(UNITS))
]

/** A count of any 1 to 9 digits the grammar allows, in a unit. */
export const wholeFuzzTimes: Gen<readonly [count: number, unit: Unit]> = (source) => [
	source.draw(int(1, 999_999_999)),
	source.draw(word(UNITS))
]

/**
 * The words a text's unit is drawn from to try the grammar's edge: Go's own, and those it refuses, a day, a
 * microsecond, a unit followed by another, and none.
 */
const NEAR_UNITS = dictionary(["x", "ms", "s", "m", "h", "d", "us", "xs", "sm", ""])

/** Whether a unit of NEAR_UNITS is Go's own. */
export const isUnit = (unit: string): boolean => Arr.some(UNITS, (own) => own === unit)

/** A text of 0 to 10 digits and a unit of NEAR_UNITS: the grammar's, and the texts just outside it. */
export const nearFuzzTimes: Gen<readonly [digits: number, unit: (typeof NEAR_UNITS)[number]]> = (
	source
) => [source.draw(int(0, 10)), source.draw(word(NEAR_UNITS))]

/** Each unit of time, as the duration it measures. */
export const DURATIONS = {
	ms: Duration.millis,
	s: Duration.seconds,
	m: Duration.minutes,
	h: Duration.hours
} as const
