import { Context, Effect, Fiber } from "effect"
import { type CollectedActs, type OpeningNow, openBegun } from "#runner/observe.ts"

/**
 * The collection the running fiber's acts go to beside its window (runner/observe.ts CollectedActs): a database template's
 * build's (resources/template.ts), none outside one. The guard reads it of the fiber running at each act
 * (collectingNow), so what a build reads is the build's whatever module reads it, as the runner's own work is told from
 * a property's (runner/infrastructure.ts).
 */
const Collecting = Context.Reference<CollectedActs | undefined>(
	"@bjornpagen/testing/runner/collected/Collecting",
	{ defaultValue: () => undefined }
)

/**
 * `effect`'s value with what it read and observed (CollectedActs), every fiber it forks included. A collection inside
 * another is the other's too: what the inner work read, the outer work read through it, so its reads join the outer
 * collection, and its observation is the outer one's where that has none.
 */
export const collectedOf = <A, E, R>(
	effect: Effect.Effect<A, E, R>
): Effect.Effect<readonly [A, CollectedActs], E, R> =>
	Effect.gen(function* () {
		const outer = yield* Collecting
		const collected: CollectedActs = { reads: [], observed: undefined }
		const value = yield* Effect.provideService(effect, Collecting, collected)
		if (outer !== undefined) {
			for (const read of collected.reads) {
				outer.reads.push(read)
			}
			outer.observed = outer.observed ?? collected.observed
		}
		return [value, collected] as const
	})

/** The collection of the fiber running now (Collecting): what the guard asks of each act (runner/observe.ts guardCollecting). */
export const collectingNow = (): CollectedActs | undefined => {
	const fiber = Fiber.getCurrent()
	return fiber === undefined ? undefined : Context.get(fiber.context, Collecting)
}

/**
 * The need whose open the running fiber is in, by its key (runner/observe.ts ActOwner): none outside one. A fiber the
 * open forks carries it too, for as long as it runs, so what a need's open leaves running (a watcher, a server's
 * reader) acts as the need.
 */
const Opening = Context.Reference<string | undefined>(
	"@bjornpagen/testing/runner/collected/Opening",
	{ defaultValue: () => undefined }
)

/**
 * `effect` as the work of the need of key `key` (Opening), and every fiber it forks: what a need does for every
 * property that holds it once it is open, on a fiber no open forked (a pool's slot a case's take adds,
 * resources/database.ts fresh), whichever property's case began it.
 */
export const needOwned =
	(key: string) =>
	<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
		Effect.provideService(effect, Opening, key)

/**
 * `open`, a need's open by the need's `key`, as the guard is to see it: every act of its fiber and of those it forks
 * the need's own (needOwned), and the guard told an open is in flight until it ends (runner/observe.ts openBegun), so
 * an act no fiber makes meanwhile is no property's alone.
 */
export const openingOf =
	(key: string) =>
	<A, E, R>(open: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
		Effect.acquireUseRelease(
			Effect.sync(openBegun),
			() => needOwned(key)(open),
			(ended) => Effect.sync(ended)
		)

/** What runs now (runner/observe.ts OpeningNow): what the guard asks of each act (runner/observe.ts guardOpening). */
export const openingNow = (): OpeningNow => {
	const fiber = Fiber.getCurrent()
	if (fiber === undefined) {
		return "outside"
	}
	const need = Context.get(fiber.context, Opening)
	return need === undefined ? "none" : { need }
}
