import type { NodeServices } from "@effect/platform-node/NodeServices"
import { Effect } from "effect"
import type { RealPath } from "#mutate/mutated.ts"
import { type MutantPool, Unstarted } from "#mutate/pool.ts"
import { mutantPoolOf } from "#runner/lease.ts"

/**
 * The runner's pool as the mutator leases it (runner/lease.ts mutantPoolOf): a lease whose pool fails as it starts
 * (runner/pool.ts PoolFailed, the compile cache its workers would read has no directory) is Unstarted, which turns its
 * property red by its run, never its checks, so the trial it ends is unjudged (mutate/verdict.ts). Every caller that
 * judges kills or mutants leases from this pool, so such a lease turns its property red rather than failing the run. A
 * lease whose workers all end before they are ready, as a mutant's or a probe's image that throws while a worker loads
 * its own modules ends them, is no PoolFailed: its pool answers every unit queued at it lost (runner/pool.ts breaks), a
 * red by its run as well.
 */
export const mutatorPool = (
	checkout: RealPath,
	packageRoot: RealPath,
	environment: Readonly<Record<string, string>>
): Effect.Effect<MutantPool<never>, never, NodeServices> =>
	Effect.map(mutantPoolOf(checkout, packageRoot, environment), (pool): MutantPool<never> => ({
		width: pool.width,
		lease: (image, workers, serves) =>
			Effect.catchTag(pool.lease(image, workers, serves), "PoolFailed", (failed) =>
				Effect.fail(Unstarted.make({ message: failed.message }))
			)
	}))
