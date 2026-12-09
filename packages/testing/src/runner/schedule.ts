import { Array as Arr, Number as Num, Option, Order, String as Str } from "effect"
import { runOfLabel } from "#runner/stack.ts"
import { widthOf } from "#workers.ts"

/**
 * What the pool's scheduling knows and chooses: the queue, which modules each worker holds (it was sent a unit of a
 * property declared there, so it imported that module and readied that property), and what the workers measured: each
 * property's mean case time (what a message is sized by), its mean occupancy a case (how long a unit held its worker,
 * as the pool saw it, round trip included: what a unit's work is reckoned by), and what readying costs, in two parts a
 * worker measures apart: each module's import, the least any worker took to import it, and each property's opening of
 * its needs (a template's plan, a pool's clones), the least any worker took to open them. The least, since it is what a
 * further worker pays once whatever the needs share is in place (a template built once on the cluster, which only the
 * first worker waits for). Among the queued units a worker may take, it takes the most critical first: the unit whose
 * property's search has the longest remaining chain behind it (its unit and the dependent rounds its plan still holds
 * after it, each reckoned at the unit's work; Scheduled.ahead), the classic list-scheduling priority, so a long
 * sequential search is never starved behind short independent units that could run beside it at any time; units of
 * equal chains go oldest first. A worker that ran the last unit of a search's round, with rounds ahead in its plan,
 * keeps to that search while the search's chain outranks what it could take: it takes nothing until the search queues
 * its next round, which it then takes first, or ends (Scheduler.ran, ended). A unit queued before its search ended keeps
 * no worker: a search a failure stops ends with the units of its round it sent still running, and once it has ended no
 * round or end of it would release the worker its last one kept. A search reads its round only once the pool has
 * settled what the round's last unit changed, the worker's choice among it (pool.ts answer), and queues its next round
 * after that, so a worker given other work then would leave the round to wait for whichever worker frees first, every
 * round of the chain.
 *
 * An idle worker takes queued units of a module it holds first; else of a module it would start sooner than every
 * worker that holds it, by one rule: a module no worker holds, which some worker must ready, or one whose queued cases
 * its holders would not all have started by the time the idle worker, readied (the module's import, and the opening of
 * its most critical queued property once some worker measured it), could start one. Each holder starts the module's
 * queued cases in turn, one every mean case's work of them, once it has run the units it was sent, the rounds of a
 * search's chain it leads with that outrank them, and the queued work of its other modules that outranks them (shared
 * with their other holders), and readied what it lacks (unstartedBy). So no worker idles while a queued case waits that
 * it would start sooner than every holder, and a module whose holders start every queued case before a further worker
 * could is readied by no further worker, whatever the rest of the run holds: a run ends at about the longer of its work
 * over its workers, its readying included, and its longest chain. A pool sized to its work forks a worker for each
 * queued case its holders would not have started once a new worker is started and readied (Scheduler.wanted). Work is
 * reckoned as measured: a property no worker ran warm yet (a worker's first unit of a property runs cold and measures
 * nothing, Scheduler.occupied) counts no work, and a module with a readying no worker measured spreads to no further
 * worker until it is measured. Stealing keeps the same order: half a busy worker's unstarted units of a module the
 * thief holds; else, of another module, the share that balances the victim's end against the thief's, its readying
 * included, when the thief would end before the victim alone. Every number a choice reads is a measurement or a count;
 * which worker runs a case never reaches its result.
 *
 * A choice reads the pool's workers on demand (View), and an event re-decides only what it can change: a finished
 * unit gives its own worker its next units unless it keeps to its search, spreads its module to idle workers that
 * would start it sooner than its holders, and lets the module's idle holders steal from the worker it fed; units queued
 * or put back, a worker ready, a revocation answered or a search ended re-decide every idle worker (feedAll,
 * afterFinished). An idle worker that keeps to its search is given nothing (Scheduler.takes).
 */

/**
 * How much work the runner's pool puts in one message to a worker: it fills each message with cases until their
 * expected run time reaches this, so the round trip that carries them stays a small part of the work they do. Below it,
 * the pool spends its time messaging; far above it, one slow message leaves the other workers idle at a run's end.
 *
 * @limitKind measured
 * @owner the choice-stream testing library's runner (its worker pool, the work per message)
 * @unit milliseconds of expected case run time
 * @scope one message the runner's pool sends one worker
 * @evidence packages/testing/out/message-target/rtt-20261116.txt in grizzle's TESTSYS lane CORE's toolchain clone, the
 *   uncommitted record of its round-trip probe: a one-case message from the pool to a worker and the worker's answer,
 *   timed on the pool's side
 * @observed 2026-11-16 07:32 UTC
 * @environment cassowary, Ubuntu 26.04.1 (Linux 7.0.0-1016-aws) on an AWS Graviton3 (Neoverse-V1, arm64) instance with
 *   64 logical CPUs and 247 GiB, Node 26.13.1; load average 22 to 49 from other sessions
 * @workload one-case messages round-tripped between the runner's pool and one worker, the runner at toolchain 995e385
 * @result every round trip took 0.41 to 0.55 ms
 * @decision the round trip stays under 5% of a message's work when the work is at least 20 times the slowest round
 *   trip: 0.55 ms / 0.05 is 11 ms, and 12 ms, the next whole millisecond, leaves 4.6%. Until this limit existed the
 *   pool sent each property a fair share of the queue per message, with no number
 * @revalidate a Node upgrade; a different machine; a change to the message's format or the worker transport; a run
 *   whose workers sit idle at its end while one message's cases finish
 */
export const messageWorkMillis = 12

/**
 * A unit as scheduling sees it: its id (a unit queued earlier has a smaller id, a unit put back keeps its id), its
 * property (a run label), the module that property is declared in, how many cases it holds, and `ahead`: how many
 * dependent rounds its property's search still runs after the round this unit belongs to, as the search's plan bounds
 * them (protocol.ts Evaluator), none for a search's last round. Its chain is its own work and as much again for each
 * round ahead (chainOf): what is left of the search's critical path once the unit is taken, which orders the queue,
 * longest first, ties by id.
 */
export type Scheduled = Readonly<{
	id: number
	property: string
	module: string
	cases: number
	ahead: number
}>

/** What starting a worker takes, as the workers measured it: milliseconds of wall time. */
export type Start = Readonly<{ millis: number }>

/** The test module a run label's property is declared in: its identity before the `#`. */
export const moduleOfLabel = (label: string): string =>
	Arr.headNonEmpty(Str.split(runOfLabel(label).id, "#"))

/**
 * The pool's workers as a choice reads them, on demand: how many there are; the units each was sent and has not
 * finished (the one it runs among them); those it has not started; whether they may be stolen now (it is ready and no
 * revocation of them is under way); and whether it is idle (ready, sent nothing, waiting for no revocation).
 */
export type View<U> = Readonly<{
	workers: number
	sentOf: (worker: number) => ReadonlyArray<U>
	unstartedOf: (worker: number) => ReadonlyArray<U>
	stealable: (worker: number) => boolean
	idle: (worker: number) => boolean
}>

/**
 * What an idle worker is given: queued units of one property; the unstarted tail of a busy worker's units, which the
 * pool revokes from it and hands to this worker; or nothing yet.
 */
export type Choice<U> =
	| Readonly<{ kind: "take"; units: Arr.NonEmptyReadonlyArray<U> }>
	| Readonly<{ kind: "steal"; victim: number; units: Arr.NonEmptyReadonlyArray<U> }>
	| Readonly<{ kind: "wait" }>

/** What the pool does with a choice for a worker: sends the units, or revokes the tail for it. */
export type Apply<U> = (worker: number, choice: Choice<U>) => void

/** The pool's scheduling state and its choices, for a pool of `workers` workers. */
type Scheduler<U extends Scheduled> = Readonly<{
	/** Queues a new unit, at its place in its property's queue (its round, then its id). */
	enqueue: (unit: U) => void
	/** Puts units back in the queue, each at its place in its property's queue (its round, then its id). */
	requeue: (units: ReadonlyArray<U>) => void
	/** Takes these units out of the queue, unrun: their search no longer reads them. */
	drop: (ids: ReadonlySet<number>) => void
	/** How many units are queued. */
	queued: () => number
	/** Every queued unit, oldest first, taken out of the queue: what a pool that can run nothing gives back lost. */
	drain: () => ReadonlyArray<U>
	/**
	 * What idle worker `worker` is given: a take is out of the queue and its module held by the worker from now on; a
	 * steal names its victim, and the pool hands the worker the units it gets back (`hand`).
	 */
	choose: (worker: number, view: View<U>) => Choice<U>
	/**
	 * Whether worker `worker` takes work now: idle, and not keeping to a search it ran the last unit of a round of (ran),
	 * whose next round it waits for.
	 */
	takes: (worker: number, view: View<U>) => boolean
	/**
	 * Whether idle worker `worker` takes queued work of `module` it does not hold: it would start one of the module's
	 * queued cases sooner than every holder (a module no worker holds, or one whose queued cases its holders would not all
	 * have started once this worker is readied for it).
	 */
	spreads: (worker: number, module: string, view: View<U>) => boolean
	/**
	 * How many workers that hold nothing the queue would give work to now: one for each queued module no worker holds,
	 * and for each module its holders hold, as many as its queued cases they would not yet have started once a new worker
	 * (`starting`, its measured milliseconds; none before one started) is started and readied for it, each a case such a
	 * worker would start sooner than every holder. A pool sized to its work forks no more.
	 */
	wanted: (view: View<U>, starting: Option.Option<Start>) => number
	/**
	 * One message of the module's most critical queued property for `worker` (its longest chain, Scheduled), out of the
	 * queue, its module held from now on.
	 */
	take: (worker: number, module: string) => Option.Option<Arr.NonEmptyReadonlyArray<U>>
	/** The steal of idle worker `thief` from `victim` alone: its unstarted tail, as far as the thief may take it. */
	stealFrom: (thief: number, victim: number, view: View<U>) => Choice<U>
	/** Worker `worker` was handed these units (a steal's), and holds their module from now on. */
	hand: (worker: number, units: ReadonlyArray<U>) => void
	/** Whether worker `worker` holds `module`. */
	holds: (worker: number, module: string) => boolean
	/**
	 * Worker `worker` ran `unit` (its answer read, the unit no longer among its sent): when no other unit of its property
	 * is queued or sent, it ran its search's round to its end, and with rounds ahead in the search's plan (Scheduled.ahead)
	 * the worker keeps to the search, taking nothing (takes), while those rounds' chain outranks every unit it could
	 * take now, until a unit of the property is queued (the next round, which it then takes first) or the search ends. A
	 * unit queued before its property's search ended (ended) keeps no worker: its search, which a failure stopped with
	 * it sent, reads it no longer, and nothing of that search is left to come.
	 */
	ran: (worker: number, unit: U, view: View<U>) => void
	/**
	 * A property's search ended: it queues no further round, so no worker keeps to it, and no unit of it queued until
	 * now that a worker still runs makes one keep to it (ran).
	 */
	ended: (property: string) => void
	/** A property's cases finished: how many, and their milliseconds; a unit that ran none (a count) measures nothing. */
	finished: (property: string, cases: number, millis: number) => void
	/**
	 * How long a unit of a property held its worker, as the pool saw it: from when it was sent (or the worker's last unit
	 * finished, if later) to its answer, its readying taken out; with how many cases it held. A unit's work is reckoned
	 * by this, a case's round trip and the worker's turn included, not by its cases' own time alone. A worker's first
	 * unit of a property (`worker` is its index) runs cold, its code not yet compiled, and measures nothing: judged by
	 * it, a cheap module looks dear and spreads to workers whose start and readying cost more than its whole work
	 * (SYNC-SS: superstarter's action-wire on four workers for under a second of cases). A unit that ran no case (a
	 * count) measures nothing either.
	 */
	occupied: (worker: number, property: string, cases: number, millis: number) => void
	/**
	 * Worker `worker` readied `property` of `module`: it took `importing` milliseconds to import the module (none when it
	 * had imported it before) and `opening` to open the property's needs.
	 */
	readied: (
		worker: number,
		module: string,
		property: string,
		readying: Readonly<{ importing: number; opening: number }>
	) => void
	/** Worker `worker` was replaced by a fresh process: it holds nothing and has readied nothing. */
	forget: (worker: number) => void
	/** How many modules each worker holds, by index. */
	held: () => ReadonlyArray<number>
}>

/** A running sum: how many, and their milliseconds. */
type Sum = { count: number; millis: number }

/** Units by id, oldest first. */
const byId = Order.mapInput(Order.Number, (unit: Scheduled) => unit.id)

/**
 * Units of one property as its queue holds them: the most rounds ahead first (an earlier round of its search before a
 * later one), then oldest first.
 */
const byRound = Order.combine(
	Order.mapInput(Order.flip(Order.Number), (unit: Scheduled) => unit.ahead),
	byId
)

/**
 * One module's queue: its units by property, each property's in its round order (byRound), its queued cases by
 * property, and its unit count.
 */
type ModuleQueue<U> = {
	readonly byProperty: Map<string, Array<U>>
	readonly cases: Map<string, number>
	units: number
}

/** Inserts a unit into a property's units, ordered by round (byRound), at its place. */
const insertByRound = <U extends Scheduled>(units: Array<U>, unit: U) => {
	let low = 0
	let high = units.length
	while (low < high) {
		const middle = (low + high) >>> 1
		const other = units[middle]
		if (other !== undefined && byRound(other, unit) < 0) {
			low = middle + 1
		} else {
			high = middle
		}
	}
	units.splice(low, 0, unit)
}

/**
 * A queued unit's rank among those a worker may take: its chain (chainOf), then its id, the oldest first, so a choice
 * between equal chains is the queue's own order.
 */
type Rank = Readonly<{ chain: number; id: number }>

/** Whether rank `a` goes before rank `b`: the longer chain, then the older unit. */
const outranks = (a: Rank, b: Rank): boolean =>
	a.chain > b.chain || (a.chain === b.chain && a.id < b.id)

/** The scheduler of a pool of `workers` workers, holding nothing and having measured nothing. */
export const schedulerOf = <U extends Scheduled>(workers: number): Scheduler<U> => {
	const queue = new Map<string, ModuleQueue<U>>()
	const holds: Array<Set<string>> = Array.from({ length: workers }, () => new Set())
	const holders = new Map<string, Set<number>>()
	const importedOn: Array<Set<string>> = Array.from({ length: workers }, () => new Set())
	const warmOn: Array<Set<string>> = Array.from({ length: workers }, () => new Set())
	const openedOn: Array<Set<string>> = Array.from({ length: workers }, () => new Set())
	const cases = new Map<string, Sum>()
	const occupancies = new Map<string, Sum>()
	const imports = new Map<string, number>()
	const openings = new Map<string, number>()
	/** Each search a worker keeps to (ran), by its property: the worker, and the unit it ran the search's round to its end with. */
	const keeping = new Map<string, Readonly<{ worker: number; unit: U }>>()
	/** The newest unit queued (its id; Scheduled ids grow as units are queued), none before one is. */
	let newest = 0
	/**
	 * Each property whose search ended (ended), by the newest unit queued when it did: a unit of the property queued by
	 * then is of a search that ended, one a failure stopped with the unit sent to a worker, and no round or end of that
	 * search will come to release a keep, so the unit makes none (ran); a unit queued since is of a later search.
	 */
	const endedThrough = new Map<string, number>()
	let total = 0
	let measuredCases = 0
	let measuredMillis = 0

	/**
	 * The expected work of `count` cases of a property: how long they hold a worker, at the property's measured mean
	 * occupancy a case (Scheduler.occupied); none counted before it is measured.
	 */
	const workOfCases = (property: string, count: number): number => {
		const sum = occupancies.get(property)
		return sum === undefined ? 0 : (count * sum.millis) / sum.count
	}

	/** The expected work of units. */
	const workOf = (units: ReadonlyArray<U>): number => {
		let work = 0
		for (const unit of units) {
			work += workOfCases(unit.property, unit.cases)
		}
		return work
	}

	const moduleQueueOf = (module: string): ModuleQueue<U> => {
		const known = queue.get(module)
		if (known !== undefined) {
			return known
		}
		const made: ModuleQueue<U> = {
			byProperty: new Map(),
			cases: new Map(),
			units: 0
		}
		queue.set(module, made)
		return made
	}

	const queueIn = (unit: U, place: (units: Array<U>, unit: U) => void) => {
		const queued = moduleQueueOf(unit.module)
		const units = queued.byProperty.get(unit.property) ?? []
		place(units, unit)
		queued.byProperty.set(unit.property, units)
		queued.cases.set(unit.property, (queued.cases.get(unit.property) ?? 0) + unit.cases)
		queued.units += 1
		total += 1
		keeping.delete(unit.property)
	}

	/** Takes a module's queue out of the scheduling once it holds no unit. */
	const settled = (module: string, queued: ModuleQueue<U>) => {
		if (queued.units === 0) {
			queue.delete(module)
		}
	}

	/**
	 * The work a unit's chain is reckoned in: its cases at its property's measured occupancy a case (workOfCases); for a
	 * property not yet measured, at the mean occupancy a case of every property measured so far; and before any is, its
	 * case count alone, every chain then reckoned alike. So every chain compared in one choice is in one unit. A unit
	 * that runs no case (a count of a space, a series listed) holds its worker about as long as one case and is reckoned
	 * as one: an exhaustion's count is the first link of its chain, never free.
	 */
	const chainWorkOf = (unit: Scheduled): number => {
		const counted = Math.max(1, unit.cases)
		const sum = occupancies.get(unit.property)
		if (sum !== undefined) {
			return (counted * sum.millis) / sum.count
		}
		return Num.divide(counted * measuredMillis, measuredCases).pipe(Option.getOrElse(() => counted))
	}

	/**
	 * What is left of a unit's search's critical path once it is taken: the unit's work and as much again for each
	 * dependent round its search's plan still holds after it (Scheduled.ahead), each round reckoned as long as this one.
	 */
	const chainOf = (unit: Scheduled): number => (1 + unit.ahead) * chainWorkOf(unit)

	/**
	 * A module's most critical queued property (its first unit's rank, Rank, the best of every property's), none when
	 * nothing of it is queued.
	 */
	const criticalIn = (
		queued: ModuleQueue<U>
	): Option.Option<readonly [property: string, rank: Rank]> => {
		let best: Option.Option<readonly [string, Rank]> = Option.none()
		for (const [property, units] of queued.byProperty) {
			const first = units[0]
			if (first === undefined) {
				continue
			}
			const rank = { chain: chainOf(first), id: first.id }
			if (
				Option.match(best, { onNone: () => true, onSome: ([, other]) => outranks(rank, other) })
			) {
				best = Option.some([property, rank])
			}
		}
		return best
	}

	const hold = (worker: number, module: string) => {
		holds[worker]?.add(module)
		const holding = holders.get(module) ?? new Set<number>()
		holding.add(worker)
		holders.set(module, holding)
	}

	/**
	 * What a worker spends readying `properties` of `module` before it runs their cases: the module's import unless the
	 * worker (`on`, when one is meant) has imported it, and the opening of each property it has not readied; none while
	 * one of those is unmeasured.
	 */
	const readyingOf = (
		module: string,
		properties: Iterable<string>,
		on: Option.Option<number>
	): Option.Option<number> => {
		const imported = Option.isSome(on) ? importedOn[on.value] : undefined
		const opened = Option.isSome(on) ? openedOn[on.value] : undefined
		let readying = 0
		if (!(imported?.has(module) ?? false)) {
			const importing = imports.get(module)
			if (importing === undefined) {
				return Option.none()
			}
			readying += importing
		}
		for (const property of properties) {
			if (opened?.has(property) ?? false) {
				continue
			}
			const opening = openings.get(property)
			if (opening === undefined) {
				return Option.none()
			}
			readying += opening
		}
		return Option.some(readying)
	}

	/** A module's most critical queued property and its rank (criticalIn), none when nothing of it is queued. */
	const criticalOf = (module: string): Option.Option<readonly [property: string, rank: Rank]> =>
		Option.flatMap(Option.fromUndefinedOr(queue.get(module)), criticalIn)

	/**
	 * The queued module among `candidates` whose most critical queued unit (criticalIn) is the most critical of those
	 * `admits`, asked only of a module that would beat the best so far.
	 */
	const mostCriticalOf = (
		candidates: Iterable<string>,
		admits: (module: string) => boolean
	): Option.Option<string> => {
		let best: Option.Option<readonly [string, Rank]> = Option.none()
		for (const module of candidates) {
			const critical = criticalOf(module)
			if (
				Option.isSome(critical) &&
				Option.match(best, {
					onNone: () => true,
					onSome: ([, rank]) => outranks(critical.value[1], rank)
				}) &&
				admits(module)
			) {
				best = Option.some([module, critical.value[1]])
			}
		}
		return Option.map(best, ([module]) => module)
	}

	/** The unit with which worker `worker` ran the round of a search it keeps to to its end, if it keeps to one. */
	const keptBy = (worker: number): ReadonlyArray<U> =>
		Arr.map(
			Arr.filter(Arr.fromIterable(keeping.values()), (kept) => kept.worker === worker),
			(kept) => kept.unit
		)

	/**
	 * How long `holder` runs a search's chain past the units it was sent before it would take a unit of rank `rank`: the
	 * rounds ahead of a unit it was sent, or of the search it keeps to (its round run), each at that unit's measured work,
	 * when those rounds' chain outranks the unit; the longest such, none of a chain whose work is unmeasured.
	 */
	const leadOf = (holder: number, rank: Rank, view: View<U>): number =>
		Arr.reduce([...view.sentOf(holder), ...keptBy(holder)], 0, (lead, unit) => {
			const work = workOfCases(unit.property, unit.cases)
			return work > 0 && unit.ahead * chainWorkOf(unit) > rank.chain
				? Math.max(lead, unit.ahead * work)
				: lead
		})

	/**
	 * The queued work `holder` takes before a unit of rank `rank` of `module`: each queued property of another module it
	 * holds whose next unit outranks that unit (a holder takes the most critical of its modules first), shared with that
	 * module's other holders.
	 */
	const aheadOf = (holder: number, module: string, rank: Rank): number => {
		let ahead = 0
		for (const other of holds[holder] ?? []) {
			const queued = queue.get(other)
			if (other === module || queued === undefined) {
				continue
			}
			for (const [property, units] of queued.byProperty) {
				const first = units[0]
				if (first !== undefined && outranks({ chain: chainOf(first), id: first.id }, rank)) {
					ahead +=
						workOfCases(property, queued.cases.get(property) ?? 0) / (holders.get(other)?.size ?? 1)
				}
			}
		}
		return ahead
	}

	/**
	 * How many of `module`'s queued cases (each unit one at least) its holders would not yet have started by the time
	 * `ready` gives (milliseconds from now, for the module's most critical queued property's opening when some worker
	 * measured it, `opened`): each holder starts them in turn, one every mean case's work of the module's queue, once it
	 * has run the units it was sent, the chain it leads with (leadOf) and its other modules' outranking queued work
	 * (aheadOf), and readied what it lacks of the module; none while a readying is unmeasured or nothing is queued.
	 */
	const unstartedBy = (
		module: string,
		view: View<U>,
		ready: (opened: ReadonlyArray<string>) => Option.Option<number>
	): Option.Option<number> =>
		Option.flatMap(Option.fromUndefinedOr(queue.get(module)), (queued) =>
			Option.flatMap(criticalIn(queued), ([property, rank]) => {
				const opened = Arr.filter([property], (one) => openings.has(one))
				let count = 0
				let work = 0
				for (const [queuedProperty, units] of queued.byProperty) {
					const slots = Math.max(queued.cases.get(queuedProperty) ?? 0, units.length)
					count += slots
					work += workOfCases(queuedProperty, slots)
				}
				const each = Math.max(Number.MIN_VALUE, work / count)
				return Option.flatMap(ready(opened), (at) =>
					Option.map(
						Option.all(
							Arr.map(Arr.fromIterable(holders.get(module) ?? []), (holder) =>
								Option.map(
									readyingOf(module, opened, Option.some(holder)),
									(readying) =>
										readying +
										workOf(view.sentOf(holder)) +
										leadOf(holder, rank, view) +
										aheadOf(holder, module, rank)
								)
							)
						),
						(frees) =>
							Arr.reduce(frees, count, (left, free) =>
								at < free ? left : Math.max(0, left - Math.floor((at - free) / each) - 1)
							)
					)
				)
			})
		)

	/**
	 * Whether a worker whose readying of `module` is `own` (of its most critical queued property's opening, when some
	 * worker measured it) would start one of the module's queued cases sooner than every worker that holds it: no worker
	 * holds it, or its holders would not all have started them by the time that worker is readied (unstartedBy).
	 */
	const soonerThanHolders = (
		module: string,
		view: View<U>,
		own: (opened: ReadonlyArray<string>) => Option.Option<number>
	): boolean =>
		(holders.get(module)?.size ?? 0) === 0 ||
		Option.exists(unstartedBy(module, view, own), (left) => left > 0)

	/**
	 * The module idle worker `worker` takes its next units of: the most critical of a module it holds; else of a module it
	 * starts a queued case of sooner than every holder (soonerThanHolders).
	 */
	const chosenFor = (worker: number, view: View<U>): Option.Option<string> =>
		Option.orElse(
			mostCriticalOf(holds[worker] ?? [], () => true),
			() =>
				mostCriticalOf(queue.keys(), (candidate) =>
					soonerThanHolders(candidate, view, (opened) =>
						readyingOf(candidate, opened, Option.some(worker))
					)
				)
		)

	/**
	 * How many of a property's queued `units`, from its first (byRound), one message carries: as many as fill the work a message
	 * aims for, each unit's cases at the property's mean case time (a series' or a batch's every case, not one); one
	 * while the property has no mean, and never more than its fair share of what is queued.
	 */
	const perMessage = (property: string, units: ReadonlyArray<U>): number => {
		const sum = cases.get(property)
		if (sum === undefined) {
			return 1
		}
		const mean = sum.millis / sum.count
		const fair = widthOf(Math.ceil(total / workers))
		let count = 0
		let work = 0
		for (const unit of units) {
			const next = work + unit.cases * mean
			if (count >= fair || (count > 0 && next > messageWorkMillis)) {
				break
			}
			work = next
			count += 1
		}
		return widthOf(count)
	}

	const take = (worker: number, module: string): Option.Option<Arr.NonEmptyReadonlyArray<U>> => {
		const queued = queue.get(module)
		if (queued === undefined) {
			return Option.none()
		}
		return Option.flatMap(criticalIn(queued), ([property]) => {
			const units = queued.byProperty.get(property) ?? []
			const taken = units.splice(0, perMessage(property, units))
			for (const unit of taken) {
				queued.cases.set(unit.property, (queued.cases.get(unit.property) ?? 0) - unit.cases)
				queued.units -= 1
				total -= 1
			}
			if (units.length === 0) {
				queued.byProperty.delete(property)
				queued.cases.delete(property)
			}
			settled(module, queued)
			hold(worker, module)
			return Arr.isReadonlyArrayNonEmpty(taken) ? Option.some(taken) : Option.none()
		})
	}

	/**
	 * How many of a busy worker's unstarted units, from its tail, a thief would take. Of a module the thief holds with
	 * every property of them readied, half of them. Otherwise the thief must ready what it lacks first (the module's
	 * import, the opening of each property it has not readied): the victim keeps the oldest units up to half of its
	 * unstarted work and that readying, and the thief takes the rest, when that leaves the victim more than the readying
	 * to do and the thief at least as much work as that readying, so the thief ends before the victim alone would and
	 * pays for its readying; an unmeasured readying admits no such steal.
	 */
	const tailOf = (thief: number, unstarted: ReadonlyArray<U>): number => {
		const first = unstarted[0]
		if (first === undefined) {
			return 0
		}
		const readying = readyingOf(
			first.module,
			new Set(Arr.map(unstarted, (unit) => unit.property)),
			Option.some(thief)
		)
		if (Option.isNone(readying)) {
			return 0
		}
		const within = readying.value
		if (within === 0) {
			return Math.floor(unstarted.length / 2)
		}
		const keep = (workOf(unstarted) + within) / 2
		let kept = 0
		let work = 0
		for (const unit of unstarted) {
			const next = work + workOfCases(unit.property, unit.cases)
			if (next > keep) {
				break
			}
			work = next
			kept += 1
		}
		return work > within && workOf(unstarted) - work >= within ? unstarted.length - kept : 0
	}

	/** The steal for an idle worker: the longest tail of a module it holds, else the longest of another module. */
	const stealFor = (thief: number, view: View<U>): Choice<U> => {
		let best: Option.Option<Readonly<{ victim: number; count: number; held: boolean }>> =
			Option.none()
		for (let victim = 0; victim < view.workers; victim += 1) {
			if (victim === thief || view.sentOf(victim).length === 0 || !view.stealable(victim)) {
				continue
			}
			const unstarted = view.unstartedOf(victim)
			const count = tailOf(thief, unstarted)
			const first = unstarted[0]
			if (count === 0 || first === undefined) {
				continue
			}
			const held = holds[thief]?.has(first.module) ?? false
			if (
				Option.match(best, {
					onNone: () => true,
					onSome: (other) => (held && !other.held) || (held === other.held && count > other.count)
				})
			) {
				best = Option.some({ victim, count, held })
			}
		}
		return Option.match(best, {
			onNone: () => ({ kind: "wait" }),
			onSome: ({ victim, count }) => {
				const unstarted = view.unstartedOf(victim)
				const units = unstarted.slice(unstarted.length - count)
				return Arr.isReadonlyArrayNonEmpty(units)
					? { kind: "steal", victim, units }
					: { kind: "wait" }
			}
		})
	}

	return {
		enqueue: (unit) => {
			newest = Math.max(newest, unit.id)
			queueIn(unit, insertByRound)
		},
		requeue: (units) => {
			for (const unit of units) {
				queueIn(unit, insertByRound)
			}
		},
		drop: (ids) => {
			for (const [module, queued] of queue) {
				for (const [property, units] of queued.byProperty) {
					const kept = Arr.filter(units, (unit) => !ids.has(unit.id))
					for (const unit of units) {
						if (!ids.has(unit.id)) {
							continue
						}
						queued.cases.set(property, (queued.cases.get(property) ?? 0) - unit.cases)
						queued.units -= 1
						total -= 1
					}
					if (kept.length === 0) {
						queued.byProperty.delete(property)
						queued.cases.delete(property)
					} else {
						queued.byProperty.set(property, kept)
					}
				}
				settled(module, queued)
			}
		},
		queued: () => total,
		drain: () => {
			const drained: Array<U> = []
			for (const queued of queue.values()) {
				for (const units of queued.byProperty.values()) {
					for (const unit of units) {
						drained.push(unit)
					}
				}
			}
			queue.clear()
			total = 0
			return Arr.sort(drained, byId)
		},
		choose: (worker, view) =>
			chosenFor(worker, view).pipe(
				Option.flatMap((chosen) => take(worker, chosen)),
				Option.match({
					onNone: () => stealFor(worker, view),
					onSome: (units) => ({ kind: "take", units })
				})
			),
		takes: (worker, view) => view.idle(worker) && keptBy(worker).length === 0,
		spreads: (worker, module, view) =>
			soonerThanHolders(module, view, (opened) => readyingOf(module, opened, Option.some(worker))),
		wanted: (view, starting) => {
			let wanted = 0
			for (const module of queue.keys()) {
				wanted +=
					(holders.get(module)?.size ?? 0) === 0
						? 1
						: starting.pipe(
								Option.flatMap((start) =>
									unstartedBy(module, view, (opened) =>
										Option.map(
											readyingOf(module, opened, Option.none()),
											(readying) => start.millis + readying
										)
									)
								),
								Option.getOrElse(() => 0)
							)
			}
			return wanted
		},
		take,
		stealFrom: (thief, victim, view) => {
			if (thief === victim || view.sentOf(victim).length === 0 || !view.stealable(victim)) {
				return { kind: "wait" }
			}
			const unstarted = view.unstartedOf(victim)
			const units = unstarted.slice(unstarted.length - tailOf(thief, unstarted))
			return Arr.isReadonlyArrayNonEmpty(units)
				? { kind: "steal", victim, units }
				: { kind: "wait" }
		},
		hand: (worker, units) => {
			for (const unit of units) {
				hold(worker, unit.module)
			}
		},
		holds: (worker, module) => holds[worker]?.has(module) ?? false,
		ran: (worker, unit, view) => {
			const rivals = chosenFor(worker, view).pipe(
				Option.flatMap(criticalOf),
				Option.match({
					onNone: () => 0,
					onSome: ([, rank]) => rank.chain
				})
			)
			if (
				unit.id > (endedThrough.get(unit.property) ?? 0) &&
				unit.ahead * chainWorkOf(unit) > rivals &&
				!(queue.get(unit.module)?.byProperty.has(unit.property) ?? false) &&
				!Arr.some(
					Array.from({ length: view.workers }, (_, each) => view.sentOf(each)),
					(sent) => Arr.some(sent, (other) => other.property === unit.property)
				)
			) {
				keeping.set(unit.property, { worker, unit })
			}
		},
		ended: (property) => {
			keeping.delete(property)
			endedThrough.set(property, newest)
		},
		finished: (property, count, millis) => {
			if (count === 0) {
				return
			}
			const sum = cases.get(property) ?? { count: 0, millis: 0 }
			sum.count += count
			sum.millis += millis
			cases.set(property, sum)
		},
		occupied: (worker, property, count, millis) => {
			if (count === 0) {
				return
			}
			const warm = warmOn[worker]
			if (!(warm?.has(property) ?? false)) {
				warm?.add(property)
				return
			}
			const sum = occupancies.get(property) ?? { count: 0, millis: 0 }
			sum.count += count
			sum.millis += millis
			occupancies.set(property, sum)
			measuredCases += count
			measuredMillis += millis
		},
		readied: (worker, module, property, readying) => {
			if (!(importedOn[worker]?.has(module) ?? false)) {
				importedOn[worker]?.add(module)
				imports.set(module, Math.min(imports.get(module) ?? readying.importing, readying.importing))
			}
			if (!(openedOn[worker]?.has(property) ?? false)) {
				openedOn[worker]?.add(property)
				openings.set(
					property,
					Math.min(openings.get(property) ?? readying.opening, readying.opening)
				)
			}
		},
		forget: (worker) => {
			for (const module of holds[worker] ?? []) {
				holders.get(module)?.delete(worker)
			}
			for (const unit of keptBy(worker)) {
				keeping.delete(unit.property)
			}
			holds[worker] = new Set()
			importedOn[worker] = new Set()
			openedOn[worker] = new Set()
			warmOn[worker] = new Set()
		},
		held: () => Arr.map(holds, (modules) => modules.size)
	}
}

/**
 * How many workers to fork now, for a pool sized to its work: the workers the queue wants (Scheduler.wanted) that no
 * worker that takes work (Scheduler.takes) or is starting will take, never past `most` (testWorkers) in all; a pool
 * already that wide asks the queue nothing, since reckoning what it wants reads every queued module and runs after
 * every unit a worker answers.
 */
export const forksOf = <U extends Scheduled>(
	scheduler: Scheduler<U>,
	view: View<U>,
	pool: Readonly<{ starting: number; most: number; started: Option.Option<Start> }>
): number => {
	const room = pool.most - view.workers
	return room > 0
		? Num.clamp(scheduler.wanted(view, pool.started) - takingOf(scheduler, view) - pool.starting, {
				minimum: 0,
				maximum: room
			})
		: 0
}

/** How many of the pool's workers take work now (Scheduler.takes). */
const takingOf = <U extends Scheduled>(scheduler: Scheduler<U>, view: View<U>): number =>
	Arr.filter(
		Array.from({ length: view.workers }, (_, worker) => worker),
		(worker) => scheduler.takes(worker, view)
	).length

/** Gives every worker that takes work, in index order, what the scheduling chooses for it: after units queued or put
 * back, a worker ready, a revocation answered or a search ended, any worker's choice may have changed. */
export const feedAll = <U extends Scheduled>(
	scheduler: Scheduler<U>,
	view: View<U>,
	apply: Apply<U>
) => {
	for (let worker = 0; worker < view.workers; worker += 1) {
		if (scheduler.takes(worker, view)) {
			const choice = scheduler.choose(worker, view)
			if (choice.kind !== "wait") {
				apply(worker, choice)
			}
		}
	}
}

/**
 * What a finished unit of `module` on `worker` changes, and only that: the worker, idle now, is given its next units
 * unless it keeps to its search (Scheduler.ran, called first); the module, its measured case time moved, spreads to
 * idle workers, one message each, that would start one of its queued cases sooner than its holders; and the module's
 * idle holders may steal from the worker it fed.
 */
export const afterFinished = <U extends Scheduled>(
	scheduler: Scheduler<U>,
	view: View<U>,
	apply: Apply<U>,
	worker: number,
	module: string
) => {
	const fed = fedBy(apply)
	if (scheduler.takes(worker, view)) {
		const choice = scheduler.choose(worker, view)
		if (choice.kind !== "wait") {
			fed.give(worker, choice)
		}
	}
	spreadOf(scheduler, view, fed, module)
	for (let other = 0; other < view.workers; other += 1) {
		if (other !== worker && scheduler.takes(other, view) && scheduler.holds(other, module)) {
			const choice = scheduler.choose(other, view)
			if (choice.kind !== "wait") {
				fed.give(other, choice)
			}
		}
	}
	offerSteals(scheduler, view, apply, fed.taken)
}

/**
 * What units newly queued for `module` change, and only that: the module's idle holders are given work, their own
 * modules first (a worker keeping to the search the units continue among them); and idle workers that would start one
 * of the module's queued cases sooner than its holders (any, of a module no worker holds) take it. A queue changes no
 * steal (a steal takes units already sent), so no other idle worker is re-decided: every idle worker was given what it
 * could take when it last became idle or work was last queued.
 */
export const afterQueued = <U extends Scheduled>(
	scheduler: Scheduler<U>,
	view: View<U>,
	apply: Apply<U>,
	module: string
) => {
	const fed = fedBy(apply)
	for (let worker = 0; worker < view.workers; worker += 1) {
		if (scheduler.takes(worker, view) && scheduler.holds(worker, module)) {
			const choice = scheduler.choose(worker, view)
			if (choice.kind !== "wait") {
				fed.give(worker, choice)
			}
		}
	}
	spreadOf(scheduler, view, fed, module)
	offerSteals(scheduler, view, apply, fed.taken)
}

/** Gives one message of `module` to each worker that takes work and that it spreads to (Scheduler.spreads), in turn. */
const spreadOf = <U extends Scheduled>(
	scheduler: Scheduler<U>,
	view: View<U>,
	fed: Fed<U>,
	module: string
) => {
	for (let worker = 0; worker < view.workers; worker += 1) {
		if (scheduler.takes(worker, view) && scheduler.spreads(worker, module, view)) {
			Option.map(scheduler.take(worker, module), (units) =>
				fed.give(worker, { kind: "take", units })
			)
		}
	}
}

/** `apply`, keeping the workers it gave queued units to (`taken`): the workers whose tails a steal may now take from. */
type Fed<U> = Readonly<{
	taken: ReadonlySet<number>
	give: (worker: number, choice: Choice<U>) => void
}>

const fedBy = <U extends Scheduled>(apply: Apply<U>): Fed<U> => {
	const taken = new Set<number>()
	return {
		taken,
		give: (worker: number, choice: Choice<U>) => {
			if (choice.kind === "take") {
				taken.add(worker)
			}
			apply(worker, choice)
		}
	}
}

/**
 * Offers the tails of workers just given queued units to idle workers, as a steal each may take of them: a take is
 * the one event that gives a worker a tail to steal from, so no other idle worker's steal changed.
 */
const offerSteals = <U extends Scheduled>(
	scheduler: Scheduler<U>,
	view: View<U>,
	apply: Apply<U>,
	victims: ReadonlySet<number>
) => {
	for (const victim of victims) {
		for (let thief = 0; thief < view.workers; thief += 1) {
			if (!scheduler.takes(thief, view)) {
				continue
			}
			const choice = scheduler.stealFrom(thief, victim, view)
			if (choice.kind !== "wait") {
				apply(thief, choice)
			}
		}
	}
}
