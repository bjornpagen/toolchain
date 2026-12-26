import "#runner/coverage-entry.ts"
import { handedFrom, resolveKnown } from "#runner/resolutions.ts"
import { toParent } from "#runner/to-parent.ts"

/**
 * The worker (runner/worker.ts), which a pool's worker's entry runs (runner/pool.ts forks this module) once it holds
 * the resolutions its parent wrote to its standard input, installed before anything but its coverage loads
 * (runner/resolutions.ts): its own modules, Effect's, the runner config's and each test module's resolve from its
 * parent's answers where the parent resolved them, and every module's resolutions are kept, so the modules an import
 * loads are counted whole (modulesLoadedBy). The guard (runner/observe.ts) is imported after the resolutions are in
 * place, never statically: a static import's whole graph resolves before any module's body runs, and the guard's holds
 * 271 modules, 259 of them Effect's. Its coverage starts before all of it (runner/coverage-entry.ts, its first import,
 * of Node's own alone). It reads exactly the payload its parent wrote, and its parent then closes the stream, so a
 * process it starts on its standard input reads its end, as on /dev/null.
 *
 *   node runner/worker-entry.ts <package root> <index> <workers> <none | calls | blocks>
 */
const worker = (): Promise<unknown> => import("#runner/worker.ts")

handedFrom(0)
resolveKnown()
const { guardInstalled } = await import("#runner/observe.ts")
guardInstalled((observation, owner, made) => {
	toParent({ kind: "observed", owner, made: made ?? null, observation })
})
await worker()
