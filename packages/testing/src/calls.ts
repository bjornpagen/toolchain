import { Context, Effect } from "effect"
import { type Coverage, coverageMode, countingOf } from "#coverage.ts"
import type { Need } from "#property.ts"
import { NeedFailed } from "#runner/services.ts"

export type { Coverage } from "#coverage.ts"

/** What marks a value as a process's call counter, which only this module makes. */
const CALLS: unique symbol = Symbol.for("@bjornpagen/testing/calls Calls")

/**
 * V8's exact count of every function's calls in this process (or isolate thread), which a process whose coverage
 * started in `calls` mode holds (coverage.ts): `restart`, the counting started again in its own mode, every function
 * deoptimized and every count cleared, so a count that follows runs over code compiled under it; and `take`, the counts
 * since the last take, which taking resets. Both answer in the turn that asks them.
 */
export type Calls = Readonly<{ [CALLS]: "calls"; restart: () => void; take: () => Coverage }>

/** This process's calls coverage, for a step that counts; in a process whose mode counts no calls, its defect. */
const counting = () => {
	const started = countingOf()
	if (started?.mode !== "calls") {
		throw new Error(
			`this process counts no calls (its coverage started as ${coverageMode()}): only a property whose needs hold callCounting runs on a worker that counts them, and a guided search's workers count blocks`
		)
	}
	return started
}

/** This process's call counter: its calls coverage, read when it is used. */
export const processCalls: Calls = {
	[CALLS]: "calls",
	restart: () => counting().restart(),
	take: () => counting().take()
}

/**
 * The call counter a check counts under: a check of a property whose needs hold `callCounting` may require it, and the
 * runner gives it the counter of the worker that runs it, which counts calls from its start.
 */
export class CallCounter extends Context.Service<CallCounter, Calls>()(
	"@bjornpagen/testing/calls/CallCounter"
) {}

/** The key of `callCounting`: by it the runner knows a property whose workers must count calls. */
export const CALL_COUNTING_KEY = "@bjornpagen/testing/calls callCounting"

/**
 * The CPU callCounting's open may spend (property.ts Need budget): it reads the mode its worker's coverage started in,
 * a global's field.
 *
 * @limitKind derived
 * @owner the testing library (calls.ts callCounting)
 * @unit milliseconds of CPU
 * @scope each open of callCounting on a process, alone or in the group of needs it opens at once with
 * @decision 1 ms, the least whole budget: the open reads one field and allocates two closures, microseconds of work
 * @revalidate a change to what the open does
 */
const callCountingBudgetMillis = 1

/**
 * The need of a property that counts calls (its check requires CallCounter): its workers' coverage starts in `calls`
 * mode as each worker's first act (runner/run.ts coverageOf), so every count is exact, and a guided property, whose
 * workers count blocks, cannot state it (property.ts Guided). Its resource is the counter the check counts under.
 */
export const callCounting: Need<Calls> = {
	key: CALL_COUNTING_KEY,
	budget: callCountingBudgetMillis,
	runNeeds: [],
	open: Effect.suspend(() =>
		coverageMode() === "calls"
			? Effect.succeed(Effect.succeed(processCalls))
			: Effect.fail(
					NeedFailed.make({
						need: CALL_COUNTING_KEY,
						message: `its worker's coverage started as ${coverageMode()}, so it counts no calls exactly`
					})
				)
	)
}
