import { type Context, Deferred, Effect } from "effect"
import { waitingOn } from "#live.ts"
import type { ClosureAnswer, ClosureHash } from "#runner/closure-hash.ts"
import { ModuleClosure, NeedFailed } from "#runner/services.ts"

/**
 * ModuleClosure in a worker of the pool: the worker asks the parent, which hashes each module once for the whole pool
 * (runner/module-closure.ts, over the pool's root), and keeps each answer for its life. A worker loads no compiler and
 * hashes nothing itself, so a run pays a module's closure once, not once a worker.
 *
 * A wait for the parent's answer is a declared wait on the parent's work (live.ts waitingOn, `walkOf`), every asker's
 * from its ask to its answer: the walk runs in the parent, outside the asking case's tree and its backends, and under a
 * census's load it held a property's first case, the one that resolves its template (resources/template.ts resolved),
 * past a whole stall window with its tree idle, read as hung with "0.0 s in [declared waits]" (FOLDHANG, grizzle's
 * census 6 and 7: 12 of 13 "hung" verdicts a property's first case, 11 of them taking a Substrate.oneOf member). Its
 * wall time counts in no stall leg; the waited leg bounds it, and the pool, told of it, keeps the worker.
 */

/** What a worker's wait for the parent's closure hash of `module` is declared as waiting on. */
export const walkOf = (module: string): string => `the run's closure walk of ${module}`

/** A worker's ModuleClosure, and where the worker's message loop hands it the parent's answers. */
type AskedClosures = Readonly<{
	service: Context.Service.Shape<typeof ModuleClosure>
	answered: (module: string, answer: ClosureAnswer) => Effect.Effect<void>
}>

/**
 * The ModuleClosure of a worker that asks the parent through `ask`: one question a module, every caller its answer.
 * `mutant` is whether the worker serves a mutant (mutate/hook.ts serves), which the parent's answers are then of.
 */
export const askedClosuresOf = (
	root: string,
	mutant: boolean,
	ask: (module: string) => Effect.Effect<void>
): AskedClosures => {
	const asked = new Map<string, Deferred.Deferred<ClosureHash, NeedFailed>>()
	return {
		service: ModuleClosure.of({
			root,
			mutant,
			hashOf: (module) =>
				waitingOn(walkOf(module))(
					Effect.suspend(() => {
						const held = asked.get(module)
						if (held !== undefined) {
							return Deferred.await(held)
						}
						const made = Deferred.makeUnsafe<ClosureHash, NeedFailed>()
						asked.set(module, made)
						return Effect.andThen(ask(module), Deferred.await(made))
					})
				)
		}),
		answered: (module, answer) =>
			Effect.suspend(() => {
				const held = asked.get(module)
				if (held === undefined) {
					return Effect.void
				}
				return Effect.asVoid(
					answer.kind === "hashed"
						? Deferred.succeed(held, answer.hash)
						: Deferred.fail(
								held,
								NeedFailed.make({ need: "ModuleClosure", message: answer.message })
							)
				)
			})
	}
}
