import type { NodeServices } from "@effect/platform-node/NodeServices"
import { Array as Arr, Effect, Semaphore } from "effect"
import {
	cacheEnvironmentOf,
	type MutantPool,
	rebasedTo,
	type Serves,
	type WorkerImage
} from "#mutate/pool.ts"
import { checkoutHere, checkoutVariable } from "#pg/family.ts"
import { needStallMillis } from "#runner/limits.ts"
import { type PoolFailed, poolOf } from "#runner/pool.ts"
import { WORKER_ENTRY } from "#runner/run.ts"
import { openedRuns } from "#runner/runs.ts"
import { testWorkers, type Width, widthOf } from "#workers.ts"

/**
 * The places of a pool `width` wide that leases take: `placesFor(workers)` takes that many places no other open lease
 * holds, in the caller's scope, waiting while too few are free, and gives them back as the scope closes, so the places
 * held at once are distinct and never more than the width.
 */
export const placesLeased = (width: Width) => {
	const leasing = Semaphore.makeUnsafe(width)
	const free: Array<number> = Array.from({ length: width }, (_, place) => place)
	return {
		placesFor: (workers: Width) =>
			Effect.acquireRelease(
				Effect.andThen(leasing.take(workers), () =>
					Effect.filterOrElse(
						Effect.sync(() => free.splice(0, workers)),
						Arr.isArrayNonEmpty,
						() => Effect.die("a lease took its permits with no place free")
					)
				),
				(taken) =>
					Effect.andThen(
						Effect.sync(() => {
							for (const place of taken) {
								free.push(place)
							}
						}),
						leasing.release(taken.length)
					)
			)
	}
}

/**
 * The runner's pool as the mutator leases it (mutate/pool.ts MutantPool): its width, one worker a core, and a lease, a
 * pool of its own over `workers` workers started fresh from an image, which no other lease's batch reaches (each lease
 * steals only among its own workers). A path the runner knows in `checkout` (the worker's entry, the package root, which
 * is the checkout itself in a repository whose package is its root) is taken in the image's root instead (rebasedTo),
 * so a worker tree's workers load the tree's modules and its test.config.ts, and run in the tree's package directory;
 * its workers take this process's flags and serve the image's mutant (PoolSpec served), and its environment adds to
 * this process's, naming the image's own toolchain-test cache where it has one, for the cache home its workers are
 * given (mutate/pool.ts Cache, cacheEnvironmentOf; an image without
 * one leaves the variable as `environment` holds it, its forker's), and naming this process's own checkout as theirs
 * (pg/family.ts checkoutHere, read once as the pool is
 * made: the workspace root of the package it runs from, or the checkout it was itself given in a tree), so a worker in
 * a tree, and a
 * worker of a lease made inside a tree, reaches that checkout's cluster family, never one of a tree's own; the run
 * needs its properties read (`runs`) open here once, in the image's package directory, before its workers start
 * (runner/runs.ts), so a mutant reaches them on disk. Its pool bounds each unit per case (runner/pool.ts Bounding): a
 * mutant may disable the guard that would end its case, so the parent ends a worker silent past that case's own
 * deadline and the grace, never past every case's of its unit. A worker killed past its case deadline is forked again
 * from the same image; closing the lease's
 * scope disconnects every worker and waits for it to exit on its own, so a coverage pass's dumps are written before the
 * scope closes.
 *
 * Every lease's workers take places among the pool's width that no other lease open at once holds (runner/pool.ts
 * Places), each taken as the lease opens and given back once its pool has closed, a lease waiting while too few are
 * free: so the workers of every lease open at once are never more than the width, and they report distinct places, as
 * one run's workers do. Leases of one worker each all at place 0 sent every kill trial's worker to one member when a
 * worker's member was fixed by its place, 64 workers for its 16 leases, the others idle (GZ-NETWORK: the kills of 32
 * network modules waited 300 s at substrate_lease_gate); a cluster's lease now puts each worker on the member where its
 * run holds fewest (pg/lease.ts).
 */
export const mutantPoolOf = (
	checkout: string,
	packageRoot: string,
	environment: Readonly<Record<string, string>>
): Effect.Effect<MutantPool<PoolFailed>, never, NodeServices> =>
	Effect.gen(function* () {
		const platform = yield* Effect.context<NodeServices>()
		const origin = yield* Effect.orDie(checkoutHere)
		const { placesFor } = placesLeased(testWorkers)
		return {
			width: testWorkers,
			lease: (image: WorkerImage, workers: number, serves: Serves) =>
				Effect.gen(function* () {
					const rebased = rebasedTo(checkout, image.root)
					const root = rebased(packageRoot)
					const taken = yield* placesFor(widthOf(Math.min(workers, testWorkers)))
					const runs = yield* Effect.provideContext(
						openedRuns(serves.runs, root, needStallMillis),
						platform
					)
					const given = { ...environment, ...image.env }
					const named = yield* cacheEnvironmentOf(image.cache, given)
					const pool = yield* poolOf({
						entry: rebased(WORKER_ENTRY),
						root,
						cwd: root,
						env: {
							...given,
							...named,
							[checkoutVariable]: origin
						},
						compile: image.compile,
						places: { at: taken, of: testWorkers },
						kinds: { leased: { execArgv: process.execArgv, coverage: serves.coverage } },
						served: image.served,
						runs,
						stall: needStallMillis,
						bounding: "per case"
					})
					return pool.evaluatorOf("leased")
				})
		}
	})
