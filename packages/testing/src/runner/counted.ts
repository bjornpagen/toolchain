/**
 * `count` things, named `one` where the count is 1 and `many` for every other count, 0 among them: `1 property`, `0
 * properties`, `2 workers`. Every summary the runner's commands print states its counts through it: the run's
 * (runner/cli.ts) and its report's lines (runner/usage.ts), the fuzz run's (runner/fuzz.ts), the landing's
 * (runner/affected.ts), the apart load's (runner/loads.ts), and the kill gate's, the census's and the mutation run's
 * (mutate/commands.ts). A word that agrees with its count is a noun's or a verb's alike: `1 catches`, `2 catch`.
 */
export const counted = (count: number, one: string, many: string): string =>
	`${String(count)} ${count === 1 ? one : many}`
