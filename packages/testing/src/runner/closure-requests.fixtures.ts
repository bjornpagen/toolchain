import { Array as Arr, Effect, Fiber, Result, Schema, String as Str } from "effect"
import { boolean, finite, int } from "#gen.ts"
import { ClosureAnswer } from "#runner/closure-hash.ts"
import { askedClosuresOf, walkOf } from "#runner/closure-requests.ts"
import { waitedOnNow } from "#runner/work.ts"

/**
 * What closure-requests.test.ts drives: a worker's ModuleClosure (askedClosuresOf) asked by several fibers for one
 * module's hash, its parent's answer given only once every asker has asked, and what the process's declared waits said
 * before and after it.
 */

/** How many fibers ask for one module's closure hash at once, and whether the parent hashes it or answers why not. */
export type Asks = Readonly<{ askers: number; hashed: boolean }>

/** One to three askers, the module hashed or not. */
export const asks = finite((source): Asks => ({
	askers: source.draw(int(1, 3)),
	hashed: source.draw(boolean)
}))

/** The module the askers ask about. */
const MODULE = "file:///closure-requests.fixtures.ts/asked.ts"

/** The parent's answer: a hash of 64 hex digits, or why it could not hash the module. */
const answerOf = (hashed: boolean) =>
	Schema.decodeUnknownEffect(ClosureAnswer)(
		hashed
			? { kind: "hashed", hash: Str.repeat(64)("0") }
			: { kind: "unhashed", message: "unwalked" }
	)

/** How many of this process's open declared waits wait on the parent's walk of MODULE. */
const waitingOnTheWalk = (): number =>
	Arr.filter(waitedOnNow(), (on) => on === walkOf(MODULE)).length

/**
 * `drawn`'s askers each asking at once, every one forked and run until it waits; then the parent's answer handed in as
 * the worker's message loop hands it (AskedClosures answered): the modules the parent was asked for, the askers' waits
 * on its walk open before the answer and after every asker has it, and whether each asker got a hash.
 */
export const askedAtOnce = (drawn: Asks) =>
	Effect.gen(function* () {
		const asked: Array<string> = []
		const closures = askedClosuresOf("/", (module) =>
			Effect.sync(() => {
				asked.push(module)
			})
		)
		const askers = yield* Effect.forEach(
			Array.from({ length: drawn.askers }, () => MODULE),
			(module) => closures.service.hashOf(module).pipe(Effect.result, Effect.forkChild)
		)
		yield* Effect.yieldNow
		const before = waitingOnTheWalk()
		const answer = yield* answerOf(drawn.hashed)
		yield* closures.answered(MODULE, answer)
		const answers = yield* Fiber.joinAll(askers)
		return {
			asked,
			before,
			after: waitingOnTheWalk(),
			hashed: Arr.map(answers, Result.isSuccess)
		}
	})

/** What askedAtOnce must read of `drawn`: the parent asked once, every asker waiting before, none after, each answered. */
export const expectedOf = (drawn: Asks) => ({
	asked: [MODULE],
	before: drawn.askers,
	after: 0,
	hashed: Array.from({ length: drawn.askers }, () => drawn.hashed)
})
