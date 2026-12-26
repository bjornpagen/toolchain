import { Array as Arr, Effect, FileSystem, Option, type Scope } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { familiesCollected, settleNameOf } from "#pg/collect.ts"
import { step } from "#pg/family.fixtures.ts"
import { type CheckoutFamily, type Homes, stateOf, stateWidth } from "#pg/family.ts"
import { familyHeld, holderEnded, pipeHeld } from "#pg/hold.ts"
import type { UnitName } from "#pg/spec.ts"

/**
 * What the collection properties (collect.test.ts) plant and watch: claims as an older pin wrote them and as a family
 * whose state is gone left them; a family in use, as each of the units that use one; and a collection watched at the
 * two places another process's act comes between its steps.
 */

/** Where the claims a property plants are: ports no family's claim starts from (a spec's first port is past them). */
const PLANTED_FROM = 1

/** What is left of a family kept whole (family.fixtures.ts leftOf): its state, its data and its one claim. */
export const WHOLE = { state: true, data: true, claims: 1 } as const

/** What is left of a family removed (family.fixtures.ts leftOf): nothing. */
export const REMOVED = { state: false, data: false, claims: 0 } as const

/**
 * Claims planted in `homes`, one holding each of `texts`, at ports of their own (from PLANTED_FROM): the port of
 * each, in the order of `texts`.
 */
export const claimsPlanted = (homes: Homes, texts: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* Effect.orDie(fs.makeDirectory(`${homes.states}/ports`, { recursive: true }))
		return yield* Effect.forEach(texts, (text, at) => {
			const port = PLANTED_FROM + at
			return fs
				.writeFileString(`${homes.states}/ports/${port}`, `${text}\n`)
				.pipe(Effect.orDie, Effect.as(port))
		})
	})

/** Whether the claim at each of `ports` in `homes` is there still. */
export const claimsThere = (homes: Homes, ports: ReadonlyArray<number>) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		Effect.forEach(ports, (port) =>
			Effect.orElseSucceed(fs.exists(`${homes.states}/ports/${port}`), () => false)
		)
	)

/**
 * What uses a family as it is collected: `a hold`, a process that holds it (hold.ts familyHeld); `its settle`, the unit
 * a settle of it runs as, running; `a member's settle`, the unit a settle of its first member runs as, running; `its
 * folder made again`, its checkout's folder there again once collection has listed it, as its owner back in it leaves
 * it; and `nothing`.
 */
export const uses = [
	"a hold",
	"its settle",
	"a member's settle",
	"its folder made again",
	"nothing"
] as const

/** One of them (uses). */
export type Use = (typeof uses)[number]

/** What a unit that stands for a settle runs: a line that says it is made, then its input read to its end. */
const SETTLING = "echo settling; while read -r _; do :; done"

/** The unit a settle of `named` runs as (collect.ts settleNameOf), running for the enclosing scope, settling nothing. */
const settleRunning = (family: CheckoutFamily, named: string) =>
	Effect.acquireRelease(
		Effect.orDie(
			pipeHeld(step(family), settleNameOf(named), ["--pipe", "-p", "Type=oneshot"], SETTLING)
		),
		holderEnded
	)

/** `family` used as `use` says by a unit of the account's manager, for the enclosing scope; no unit for the last two. */
export const usedAs = (
	family: CheckoutFamily,
	use: Use
): Effect.Effect<void, never, Scope.Scope | ChildProcessSpawner.ChildProcessSpawner> => {
	switch (use) {
		case "a hold":
			return familyHeld(family).pipe(Effect.orDie, Effect.asVoid)
		case "its settle":
			return Effect.asVoid(settleRunning(family, family.name))
		case "a member's settle":
			return Effect.asVoid(settleRunning(family, `${family.name}-0`))
		case "its folder made again":
		case "nothing":
			return Effect.void
	}
}

/**
 * The families a settle of the cluster `unit` collects in `family`'s homes (collect.ts familiesCollected), watched at
 * the two places another process's act comes between a collection's steps: whether `family`'s state records a width
 * as each list of a family's units is asked of systemd (`systemctl list-units`), which is what a process that reaches
 * the family while collection reads its units finds; and, where `returning`, `family`'s checkout's folder made again
 * as its state is looked for the second time, which collection does once it has taken the family's settle, the first
 * being as it lists what to collect.
 */
export const collectedWatched = (family: CheckoutFamily, unit: UnitName, returning: boolean) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const widthAsListed: Array<boolean> = []
		let looks = 0
		const watchedFiles: FileSystem.FileSystem = {
			...fs,
			exists: (path) => {
				if (path !== stateOf(family)) {
					return fs.exists(path)
				}
				looks += 1
				return returning && looks === 2
					? Effect.andThen(Effect.orDie(fs.makeDirectory(family.checkout)), fs.exists(path))
					: fs.exists(path)
			}
		}
		const watchedSpawner = ChildProcessSpawner.make((command) =>
			Effect.andThen(
				command._tag === "StandardCommand" && Arr.contains(command.args, "list-units")
					? stateWidth(family).pipe(
							Effect.provideService(FileSystem.FileSystem, fs),
							Effect.map((width) => {
								widthAsListed.push(Option.isSome(width))
							})
						)
					: Effect.void,
				spawner.spawn(command)
			)
		)
		const removed = yield* familiesCollected(family.homes, unit).pipe(
			Effect.provideService(FileSystem.FileSystem, watchedFiles),
			Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, watchedSpawner)
		)
		return { removed, widthAsListed }
	})
