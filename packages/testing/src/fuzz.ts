import { regex } from "arkregex"
import { Array as Arr, Duration, Effect, Option, Schema, SchemaGetter, SchemaIssue } from "effect"

/** A budget a fuzz time states: a span of the run's CPU, in milliseconds, or a number of cases. */
const Stated = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("cpu"), millis: Schema.Int }),
	Schema.Struct({ kind: Schema.Literal("cases"), cases: Schema.Int })
])

/**
 * How long a fuzz run searches: until it finds a failure, as `go test -fuzz` does with no `-fuzztime`; for a span of
 * the CPU its process tree spends, in milliseconds (its own, its workers' and their children's: live.ts cpuMeter); or
 * for a number of cases. A budget bounds a fuzz run's search, never a verdict: a fuzz run fails only on a failing case.
 * A span is of CPU, never of wall time, so the cases a budget reaches are the same however loaded the machine is. It is
 * plain data, so a run hands it to each test process as it was decoded (vitest/run.ts RunWire), never as text.
 */
export type FuzzBudget = Readonly<{ kind: "until-failure" }> | typeof Stated.Type

/**
 * The cases a fuzz run keeps between runs, as tapes: every case that found something new, and every failure, shrunk.
 * It is a cache, read only by fuzz runs, never by `pnpm test`, whose regressions are kept cases in code. `load` reads
 * every case, shortest first; a fuzz run replays them in that order and `drop`s each that adds nothing the cases before
 * it did not, so the corpus never grows past what its finds need.
 */
export type Corpus = Readonly<{
	load: Effect.Effect<ReadonlyArray<Float64Array>>
	save: (values: Float64Array, length: number) => Effect.Effect<void>
	drop: (values: Float64Array, length: number) => Effect.Effect<void>
}>

/** A fuzz run of one suite: its budget and its corpus. */
export type Fuzz = Readonly<{ suite: string; budget: FuzzBudget; corpus: Corpus }>

/** Go's -fuzztime units of time, each as the milliseconds one of it spans. */
const SPANS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const

/** The units of time a span is written in before its milliseconds, the largest first. */
const LARGEST_FIRST = ["h", "m", "s"] as const

/** A fuzz time as Go's `-fuzztime` writes it: a whole count of 1 to 9 digits, and `x` (cases) or a unit of SPANS. */
const FUZZ_TIME = regex("^([0-9]{1,9})(x|ms|s|m|h)$")

/** The fuzz time that states a budget: its cases' count with `x`, or its span in the largest unit that divides it. */
const fuzzTimeOf = (budget: typeof Stated.Type): string =>
	budget.kind === "cases"
		? `${budget.cases}x`
		: Option.match(
				Arr.findFirst(LARGEST_FIRST, (unit) => budget.millis % SPANS[unit] === 0),
				{
					onNone: () => `${budget.millis}ms`,
					onSome: (unit) => `${budget.millis / SPANS[unit]}${unit}`
				}
			)

/**
 * A fuzz time as Go's `-fuzztime` writes it, decoded into the budget it states where it is read: `1000x` is a thousand
 * cases, `30s` thirty seconds of the run's CPU. A text outside the grammar is refused, never read as a budget of some
 * other unit. A budget encodes as the fuzz time of its largest whole unit (`120s` as `2m`), which decodes to it again.
 */
export const FuzzTime = Schema.String.pipe(
	Schema.decodeTo(Stated, {
		decode: SchemaGetter.transformEffect((text: string) =>
			Option.match(Option.fromNullishOr(FUZZ_TIME.exec(text)), {
				onNone: () =>
					Effect.fail(
						new SchemaIssue.InvalidValue(
							{
								message: `${text} is no fuzz time: Go's -fuzztime writes a whole count of 1 to 9 digits and x, ms, s, m or h`
							},
							text
						)
					),
				onSome: ([, count, unit]): Effect.Effect<typeof Stated.Type> =>
					Effect.succeed(
						unit === "x"
							? { kind: "cases", cases: Number(count) }
							: { kind: "cpu", millis: Number(count) * SPANS[unit] }
					)
			})
		),
		encode: SchemaGetter.transform(fuzzTimeOf)
	})
)

/** Whether a fuzz run has spent its budget, after `cases` cases and `cpu` milliseconds of its process tree's CPU. */
export const spent = (budget: FuzzBudget, cases: number, cpu: number): boolean => {
	switch (budget.kind) {
		case "until-failure":
			return false
		case "cases":
			return cases >= budget.cases
		case "cpu":
			return cpu >= budget.millis
	}
}

/** A fuzz run's budget as its report names it. */
export const describeBudget = (budget: FuzzBudget): string => {
	switch (budget.kind) {
		case "until-failure":
			return "until a case fails"
		case "cases":
			return `for ${budget.cases} cases`
		case "cpu":
			return `for ${Duration.format(Duration.millis(budget.millis))} of CPU`
	}
}
