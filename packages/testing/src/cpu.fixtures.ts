import { Deferred, Effect, Fiber } from "effect"
import { forkObserved, observingCpu, threadCpuNow } from "#cpu.ts"
import { element, type Gen } from "#gen.ts"

/**
 * How a fiber run observed (cpu.ts forkObserved) goes on: at once, as it is forked; by a Deferred another fiber
 * completes, which resumes it inline on that fiber's stack; or by a callback's answer from the event loop, as a timer's
 * or a socket's answers it.
 */
const RESUMPTIONS = [
	"at once",
	"a Deferred another fiber completes",
	"a callback's answer"
] as const

/** How a fiber run observed is resumed (RESUMPTIONS). */
type Resumption = (typeof RESUMPTIONS)[number]

/** Every Resumption, one case each. */
export const resumptions: Gen<Resumption> = (source) => source.draw(element(RESUMPTIONS))

/**
 * The CPU (ms of this thread's work) each slice of the cases spends: the observed fiber's once it is resumed, and its
 * joiner's once the observed fiber's end resumes it. Some milliseconds, so a ledger's reading of it stands far above the
 * microseconds of a resumption's own plumbing either way.
 */
export const SLICE_MILLIS = 5

/** Spends `millis` of this thread's work, on this thread, now. */
const spent = (millis: number): void => {
	const until = threadCpuNow() + millis
	let now = threadCpuNow()
	while (now < until) {
		now = threadCpuNow()
	}
}

/**
 * What the observing ledger (cpu.ts Observing) grew by, in ms of work, over a fiber run observed that waits for
 * `resumption`, then spends SLICE_MILLIS, then ends, its end resuming a joiner that spends SLICE_MILLIS of its own.
 */
export const observedGrowthOf = (resumption: Resumption): Effect.Effect<number> =>
	Effect.gen(function* () {
		const ready = yield* Deferred.make<void>()
		const waits: Readonly<Record<Resumption, Effect.Effect<void>>> = {
			"at once": Effect.void,
			"a Deferred another fiber completes": Deferred.await(ready),
			"a callback's answer": Effect.callback<void>((resume) => {
				setImmediate(() => resume(Effect.void))
			})
		}
		const before = observingCpu().work
		const observed = yield* waits[resumption].pipe(
			Effect.andThen(Effect.sync(() => spent(SLICE_MILLIS))),
			forkObserved
		)
		const joined = yield* observed.pipe(
			Fiber.join,
			Effect.andThen(Effect.sync(() => spent(SLICE_MILLIS))),
			Effect.forkDetach({ startImmediately: true })
		)
		yield* Deferred.succeed(ready, undefined)
		yield* Fiber.join(joined)
		return observingCpu().work - before
	})
