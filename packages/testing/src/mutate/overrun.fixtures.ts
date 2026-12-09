import { Config, Effect, FileSystem } from "effect"
import { boolean, finite, int } from "#gen.ts"
import { property } from "#property.ts"

/**
 * The kill gate's overrun property (kills.test.ts killOverran) judges kills of a planted subject on leases of the
 * mutator's own pool (runner/lease.ts): this module is that subject, which the leases' workers load, and the target its
 * kills mutate.
 */

/** The variable of a worker's environment naming the file whose being there says the machine is loaded. */
export const LOAD_FILE = "TOOLCHAIN_TEST_LOAD_FILE"

/** The planted subject's identity, as a lease's workers load it from the testing package's root. */
export const OVERRUNS = "src/mutate/overrun.fixtures.ts#overruns"

/** This module, as a kill names its file: from the testing package's root, the overrun property's checkout. */
export const OVERRUN_FILE = "src/mutate/overrun.fixtures.ts"

/**
 * Whose a frozen case's overrun is: its own, a kill that freezes its subject's case, run alone too; or the machine's,
 * an equivalent kill whose trial meets a machine loaded for the lease of the kill applied alone (the load file there
 * from that lease's start) until the subject's first case there meets it and lifts it (starved), so that case freezes
 * its unit and every case passes run again alone, as a starved pool holds one unit past its bound and lets the next
 * pass: the machine's overrun is its unit's, its own its case's alone (runner/search.ts isolated).
 */
export type Whose = "its own" | "the machine's"

/** Both overruns, the kill's own and the machine's. */
export const overrunSpace = finite((source): Whose =>
	source.draw(boolean) ? "the machine's" : "its own"
)

/**
 * A case frozen for ever: it sends its process SIGSTOP, which no handler catches, so every thread of the process stops,
 * the case's own guard and the watchdog with the case, and only its pool can end it.
 */
const frozen = Effect.sync(() => {
	process.kill(process.pid, "SIGSTOP")
})

/** Whether the machine is loaded: the load file is there. */
const loaded = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const load = yield* Config.String(LOAD_FILE)
	return yield* fs.exists(load)
})

/** The machine's load lifting: the load file removed. */
const lifted = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const load = yield* Config.String(LOAD_FILE)
	yield* fs.remove(load)
})

/** A case the machine's load starves: it lifts the load, then is frozen, so it holds its own unit past its bound alone. */
const starved = Effect.andThen(lifted, frozen)

/**
 * The planted subject: its case passes at once while the machine is not loaded and is starved while it is; a kill of it
 * freezes its case outright, or changes nothing (OVERRUN_KILLS, kills.fixtures.ts).
 */
export const overruns = property.exhaust(finite(int(0, 1)), {
	box: "two values",
	needs: {},
	situations: [],
	check: () => () => Effect.flatMap(loaded, (load) => (load ? starved : Effect.void)),
	oracle: {
		kind: "specification",
		name: "a subject planted to freeze its case while the machine is loaded, and under its kills"
	},
	kept: [],
	kills: []
})
