import { Array as Arr, Duration, Effect, Fiber, Option } from "effect"
import { forkCharged, forkObserved, type Ledger, noCpu, observedRead } from "#cpu.ts"
import { chargedWorkNow, overrun, overspentNow } from "#live.ts"
import { NeedFailed } from "#runner/services.ts"
import {
	type Bound,
	boundOver,
	helpersMark,
	helpersSince,
	helpersStated,
	type Overrun,
	overrunText
} from "#runner/work.ts"

/**
 * How a process judges the opens it begins at once (runner/case.ts NeedCache, runner/runs.ts): as one piece of work,
 * since a process states its CPU, not a fiber's, so no open of a group can be told apart from the others it runs beside.
 * The group may spend its members' budgets summed (budgetOf), each its owner's measured choice, and its CPU must move
 * over every stall window of wall time outside declared waits on work; a member still opening when the group is over
 * its bound fails, unopened, its open's end among the moments it is read at. A member that opens alone is judged by its
 * own budget, the sum of one. What its opens wait for first, the build of the services its worker gives them, is a load,
 * judged apart from every group (judgedLoad), so no need's budget covers it.
 */

/**
 * How much work a load may do, under the stall window `stall`: a worker's start (its runner config's load, its services
 * declared), the import of a property's module on it, both as the pool watches them (runner/pool.ts), and the build of
 * its runner config's services, the first time a need opens on it, as the process judges it (judgedLoad, runner/case.ts
 * needCacheOf), none of which a need's budget covers. The stall window on both legs (in production, needStallMillis).
 *
 * @limitKind derived
 * @owner the testing library's runner (runner/pool.ts, runner/case.ts needCacheOf)
 * @unit milliseconds of CPU, and of wall time outside declared waits over which that CPU must move
 * @scope each worker's start and each import of a property's module on a worker, as the pool watches it; each build of
 *   a worker's services, as the worker judges it
 * @derivation a load is the runner's own machinery or the repository's config, whose work no need's owner states, and a
 *   load that spends a whole stall window of CPU, or none over one, never ends (a module's top-level loop, a mutant's).
 *   The open bound that bounded each load with every need's open before (needOpenMillis, 300 s) was the stall window's
 *   record, so a load is held to what it was
 * @from runner/limits.ts needStallMillis
 */
export const loadBoundOf = (stall: number): Bound => boundOver(stall, stall)

/** What a member of a group states for its judging: its key, which a failure names, and its budget (ms of CPU). */
export type Member = Readonly<{ key: string; budget: number }>

/** The CPU (ms) a group of opens begun at once may spend: its members' budgets, summed. */
export const budgetOf = (members: ReadonlyArray<Member>): number =>
	Arr.reduce(members, 0, (total, member) => total + member.budget)

/**
 * A group's judge, begun as its members' opens begin: `within` runs one member's open charged to the group (cpu.ts
 * forkCharged), races it against the group's verdict and reads the group's CPU again as the open ends, so a member still open when the group overruns, or ending as it has
 * spent its budget, fails with NeedFailed naming the bound and what the guard measured; `ended` stops the judging once
 * every member's open has ended.
 */
export type Judged = Readonly<{
	within: <A, R>(
		key: string,
		open: Effect.Effect<A, NeedFailed, R>
	) => Effect.Effect<A, NeedFailed, R>
	ended: Effect.Effect<void>
}>

/** Milliseconds as a report states them. */
const formatted = (millis: number): string => Duration.format(Duration.millis(millis))

/** Why a member of `members` failed when the group, judged under `bound`, overran (`ran`). */
const overranText = (
	members: Arr.NonEmptyReadonlyArray<Member>,
	key: string,
	bound: Bound,
	ran: Overrun
): string => {
	const others = Arr.filter(members, (member) => member.key !== key)
	const window = `the stall window of ${formatted(bound.stall)} (needStallMillis)`
	return Arr.isReadonlyArrayNonEmpty(others)
		? `its open ran past the bound of the ${members.length} opened at once with it (${Arr.join(
				Arr.map(others, (member) => member.key),
				", "
			)}): their budgets summed, ${formatted(bound.cpu)} of CPU, and ${window}: ${overrunText(ran)}`
		: `its open ran past its budget of ${formatted(bound.cpu)} of CPU or ${window}: ${overrunText(ran)}`
}

/**
 * `effect` run on a fiber of its own charged to `ledger` (cpu.ts forkCharged), every fiber it forks with it, and joined:
 * its fiber interrupted, and waited for, when its joiner is.
 */
const chargedJoin = <A, E, R>(
	ledger: Ledger,
	effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
	Effect.uninterruptibleMask((restore) =>
		Effect.flatMap(forkCharged(ledger, effect), (fiber) =>
			Effect.onInterrupt(restore(Fiber.join(fiber)), () => Fiber.interrupt(fiber))
		)
	)

/**
 * `open`, whatever it leaves running once it has opened stated as its need's helpers (runner/work.ts helpersStated: this
 * process's live descendants started since it began), so the work of every case that may wait on them moves while they
 * work for it (runner/work.ts keptHelpers): a stage's server, its browser, a fake's process.
 */
const helpersNamed = <A, R>(
	open: Effect.Effect<A, NeedFailed, R>
): Effect.Effect<A, NeedFailed, R> =>
	Effect.suspend(() => {
		const mark = helpersMark()
		return Effect.tap(open, () =>
			Effect.sync(() => observedRead(() => mark.pipe(helpersSince, helpersStated)))
		)
	})

/**
 * Begins judging `members`, opened at once on this process, under their budgets summed (budgetOf) and `stall`, the stall
 * window (runner/limits.ts needStallMillis, or a test's own): over the group's own work (live.ts chargedWorkNow), the
 * CPU of every slice of its opens' fibers and of the fibers they fork, each open run charged to the group (`within`,
 * cpu.ts forkCharged), and of the threads and children they start, with nothing a declared wait waits on, read on its
 * judge's timer and again as each member's open ends (live.ts overspentNow). None of the runner's own work is the
 * group's, by construction: its plumbing around each open (its scope, its slot, its race), its judge, which runs on a
 * fiber every slice of which is observing (cpu.ts forkObserved), every other fiber the process runs and its other
 * threads charge nothing to the group, however their slices fall among the opens'. Counted as the process's CPU less
 * its observers' and its runtime's threads', a fresh worker's group of @bjornpagen/testing/calls callCounting (budget
 * 1 ms), whose open ran 0.04 ms, read 0.4 to 0.9 ms with the machine idle, the runner's plumbing and its runtime's
 * threads' CPU short of a clock tick, and past its budget under the cache contention of load 300 to 550, failing every
 * property of the worker that counts calls (lane CALLCOUNT, 2026-12-10). The timer reads the group first at its
 * beginning plus the least of its budget and its stall window of wall time, so a group whose opens spent its budget on
 * more CPUs than one, or on a main thread they held, and ended before then opened however far over its budget it was
 * (lane S-TYPECLI, 2026-12-09).
 */
export const judgedGroup = (
	members: Arr.NonEmptyReadonlyArray<Member>,
	stall: number
): Effect.Effect<Judged> =>
	Effect.gen(function* () {
		const bound = boundOver(budgetOf(members), stall)
		const ledger: Ledger = { spent: noCpu }
		const work = yield* chargedWorkNow(ledger)
		const judge = yield* overrun(work, bound).pipe(forkObserved)
		const failed = (key: string) => (ran: Overrun) =>
			Effect.fail(NeedFailed.make({ need: key, message: overranText(members, key, bound, ran) }))
		return {
			within: (key, open) =>
				Effect.tap(chargedJoin(ledger, open), () =>
					Effect.flatMap(
						overspentNow(work, bound),
						Option.match({ onNone: () => Effect.void, onSome: failed(key) })
					)
				).pipe(helpersNamed, Effect.raceFirst(judge.pipe(Fiber.join, Effect.flatMap(failed(key))))),
			ended: Fiber.interrupt(judge)
		}
	})

/**
 * `load`, the work a process does once before the opens that wait for it (a worker's services' build, runner/case.ts
 * needCacheOf), judged as a group of one of key `key` whose budget is a load's bound (loadBoundOf `stall`), apart from
 * every group of needs, so no need's budget counts it: past the bound it fails as that member's open would
 * (judgedGroup), its failure naming the bound and what the guard measured, and what it leaves running is its process's
 * needs' helpers.
 */
export const judgedLoad = <A, R>(
	key: string,
	load: Effect.Effect<A, NeedFailed, R>,
	stall: number
): Effect.Effect<A, NeedFailed, R> =>
	Effect.flatMap(judgedGroup([{ key, budget: loadBoundOf(stall).cpu }], stall), (judged) =>
		Effect.ensuring(judged.within(key, load), judged.ended)
	)
