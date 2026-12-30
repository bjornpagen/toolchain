import { Array as Arr, Number as Num, Option, String as Str } from "effect"
import { array, boolean, element, finite, type Gen, int } from "#gen.ts"
import {
	afterFinished,
	afterQueued,
	type Apply,
	feedAll,
	type Placing,
	type PlaceState,
	placingOf,
	type Scheduled,
	schedulerOf,
	type Start,
	type View
} from "#runner/schedule.ts"

/**
 * What the meta-tests of the pool's scheduling (runner/schedule.ts) share: a drawn workload of modules, each with what
 * a worker spends readying it and its properties, each with its case time and its searches' windows; and a run of it
 * in virtual time, the pool's loop over the scheduler as runner/pool.ts drives it, with what the run did.
 */

/**
 * A property of a drawn workload: its case time, its search's windows, each its count of cases, run in turn, what a
 * worker spends opening its needs, once, before its first case there, and the rounds its search's plan holds past its
 * last window that it never runs (`unrun`: a shrink that reaches its minimum within its budget, a search a failure
 * stops), which every window's `ahead` counts, so the search ends (Scheduler.ended) with them still ahead. A search a
 * failure stops (`stops`) stops in its window `window` (from 0) once `after` of the window's cases have finished, as
 * the pool's does (pool.ts ranInOrder): its queued units of the window are dropped (Scheduler.drop) and it ends at once,
 * while those already sent to a worker run on, read by no search; none for a search that runs every window. A search
 * that counts its space first (`counted`, an exhaustion's) queues one unit of no case before its first window.
 */
type DrawnProperty = Readonly<{
	caseMillis: number
	windows: ReadonlyArray<number>
	opening: number
	coldMillis: number
	unrun: number
	counted: boolean
	stops: Option.Option<Readonly<{ window: number; after: number }>>
}>

/**
 * A module of a drawn workload: the kind of worker that runs it (runner/pool.ts WorkerKind), what a worker spends
 * importing it, once, and its properties.
 */
type DrawnModule = Readonly<{
	kind: string
	importing: number
	properties: ReadonlyArray<DrawnProperty>
}>

/**
 * A drawn workload: the pool's places, how long a worker takes to start, how long each unit holds its worker beyond its
 * case (its round trip), how long a worker the placing ends takes to exit, and its modules.
 */
type Workload = Readonly<{
	workers: number
	starting: number
	trip: number
	ending: number
	modules: ReadonlyArray<DrawnModule>
}>

const properties: Gen<DrawnProperty> = (source) => ({
	caseMillis: source.draw(int(1, 20)),
	windows: source.draw(array(int(1, 16), { min: 1, max: 6 })),
	opening: source.draw(int(0, 30)),
	coldMillis: source.draw(int(0, 30)),
	unrun: source.draw(int(0, 2)),
	counted: source.draw(boolean),
	stops: Option.none()
})

const modules: Gen<DrawnModule> = (source) => ({
	kind: "k",
	importing: source.draw(int(1, 60)),
	properties: source.draw(array(properties, { min: 1, max: 3 }))
})

/** Workloads of one to eight workers and one to five modules. */
export const workloads: Gen<Workload> = (source) => ({
	workers: source.draw(int(1, 8)),
	starting: source.draw(int(1, 30)),
	trip: source.draw(int(0, 5)),
	ending: 0,
	modules: source.draw(array(modules, { min: 1, max: 5 }))
})

/**
 * Workloads of one to four kinds of worker (runner/pool.ts WorkerKind) sharing one to eight places, each module of a
 * kind drawn among them, a worker the placing ends exiting within nothing to twenty.
 */
export const kindedWorkloads: Gen<Workload> = (source) => {
	const kinds = source.draw(int(1, 4))
	return {
		workers: source.draw(int(1, 8)),
		starting: source.draw(int(1, 30)),
		trip: source.draw(int(0, 5)),
		ending: source.draw(int(0, 20)),
		modules: source.draw(
			array((inner) => ({ ...inner.draw(modules), kind: `k${inner.draw(int(0, kinds - 1))}` }), {
				min: 1,
				max: 6
			})
		)
	}
}

/** How many kinds of worker a workload's modules are of. */
export const kindsIn = (workload: Workload): number =>
	new Set(Arr.map(workload.modules, (module) => module.kind)).size

/** A drawn property's work: every case of every window of it at its case time. */
const workOfProperty = (drawn: DrawnProperty): number =>
	Arr.reduce(drawn.windows, 0, (sum, cases) => sum + cases * drawn.caseMillis)

/** A drawn module's work: every case of every window of its properties at its property's case time. */
const workOfModule = (module: DrawnModule): number =>
	Arr.reduce(module.properties, 0, (sum, drawn) => sum + workOfProperty(drawn))

/** Workloads of one module whose import takes at least as long as its every case together: a cheap module. */
export const cheap: Gen<Workload> = (source) => {
	const module = source.draw(modules)
	return {
		workers: source.draw(int(1, 8)),
		starting: source.draw(int(1, 30)),
		trip: 0,
		ending: 0,
		modules: [{ ...module, importing: workOfModule(module) + source.draw(int(0, 60)) }]
	}
}

/**
 * Workloads of one module of one property whose cheap cases together take no longer than a further worker's start and
 * import, four of them at least, so that its holder, judged warm, starts every one before a further worker could; and
 * whose first unit on a worker runs cold by far longer than its cases do (superstarter's action-wire: six properties of
 * a few hundred sub-millisecond cases on four workers): no further worker would start a case sooner, judged warm.
 */
export const coldCheap: Gen<Workload> = (source) => {
	const starting = source.draw(int(20, 40))
	const importing = source.draw(int(1, 5))
	const within = starting + importing
	return {
		workers: source.draw(int(2, 8)),
		starting,
		trip: 0,
		ending: 0,
		modules: [
			{
				kind: "k",
				importing,
				properties: [
					{
						caseMillis: 1,
						windows: [source.draw(int(4, within))],
						opening: 0,
						coldMillis: source.draw(int(50, 200)),
						unrun: 0,
						counted: false,
						stops: Option.none()
					}
				]
			}
		]
	}
}

/**
 * Workloads of one module whose single property's one window holds at least four cases a worker and whose cases take
 * at least what readying the module takes: a module that outgrows any one worker.
 */
export const outgrowing: Gen<Workload> = (source) => {
	const workers = source.draw(int(2, 8))
	const readying = source.draw(int(1, 20))
	return {
		starting: source.draw(int(1, 10)),
		trip: 0,
		ending: 0,
		workers,
		modules: [
			{
				kind: "k",
				importing: readying,
				properties: [
					{
						caseMillis: source.draw(int(readying, 3 * readying)),
						windows: [source.draw(int(4 * workers, 8 * workers))],
						opening: 0,
						coldMillis: 0,
						unrun: 0,
						counted: false,
						stops: Option.none()
					}
				]
			}
		]
	}
}

/**
 * A module of many properties of one case each (a walk a property, a file of examples): no worker ever runs one of them
 * warm. Four or more a worker, each at least as long as readying the module and starting a worker take, run on a pool
 * forked as its work wants.
 */
export const oneCaseEach: Gen<Workload> = (source) => {
	const workers = source.draw(int(2, 8))
	const importing = source.draw(int(1, 20))
	const starting = source.draw(int(1, 10))
	const caseMillis = source.draw(int(importing + starting, 3 * (importing + starting)))
	const counted = source.draw(boolean)
	return {
		starting,
		trip: 0,
		ending: 0,
		workers,
		modules: [
			{
				kind: "k",
				importing,
				properties: Array.from({ length: source.draw(int(4 * workers, 8 * workers)) }, () => ({
					caseMillis,
					windows: [1],
					opening: 0,
					coldMillis: 0,
					unrun: 0,
					counted,
					stops: Option.none()
				}))
			}
		]
	}
}

/**
 * Workloads of one module whose cases cost almost nothing but whose units each hold their worker for a round trip at
 * least as long as readying the module, four or more cases a worker in one window, together less case time than
 * readying the module takes: a module bound by its round trips, whose queued cases only its units' occupancy, never its
 * cases' time, shows its holder starting after a further worker could.
 */
export const tripBound: Gen<Workload> = (source) => {
	const workers = source.draw(int(2, 8))
	const readying = source.draw(int(4 * workers + 4, 4 * workers + 40))
	return {
		starting: source.draw(int(1, 10)),
		trip: source.draw(int(readying, 3 * readying)),
		ending: 0,
		workers,
		modules: [
			{
				kind: "k",
				importing: readying,
				properties: [
					{
						caseMillis: 1,
						windows: [source.draw(int(4 * workers, readying - 4))],
						opening: 0,
						coldMillis: 0,
						unrun: 0,
						counted: false,
						stops: Option.none()
					}
				]
			}
		]
	}
}

/**
 * A search's chain beside a property of its module, on two workers (grizzle's gatej run: a shrink of inductive.test.ts
 * 409 rounds long beside seventeen properties of its modules, unreported after 25 minutes, two workers busy and three
 * idle; README and types tests queued about 98 s for 0.7 s on the workers): the chain's `rounds` rounds of one case of
 * `roundMillis` each, and the property's one window of `cases` cases of `caseMillis` each, its module imported in
 * `importing`, a forked worker started in `starting`. The chain's rounds left once two of them have run, the first of
 * a property on a worker cold and measuring nothing, outlast a further worker's start and import: a property no worker
 * ran has no measured work, so a chain that outlasts a worker's readying is what tells an idle worker to ready it.
 */
type ChainBeside = Readonly<{
	rounds: number
	roundMillis: number
	cases: number
	caseMillis: number
	importing: number
	starting: number
}>

export const chainsBeside: Gen<ChainBeside> = (source) => {
	const roundMillis = source.draw(int(1, 20))
	const importing = source.draw(int(1, 30))
	const starting = source.draw(int(1, 30))
	return {
		rounds: 3 + Math.ceil((starting + importing) / roundMillis) + source.draw(int(0, 20)),
		roundMillis,
		cases: source.draw(int(1, 60)),
		caseMillis: source.draw(int(1, 20)),
		importing,
		starting
	}
}

/** A chain beside a property of its module as a workload of two workers. */
export const workloadOfChain = (chain: ChainBeside): Workload => ({
	workers: 2,
	starting: chain.starting,
	trip: 0,
	ending: 0,
	modules: [
		{
			kind: "k",
			importing: chain.importing,
			properties: [
				{
					caseMillis: chain.roundMillis,
					windows: Array.from({ length: chain.rounds }, () => 1),
					opening: 0,
					coldMillis: 0,
					unrun: 0,
					counted: false,
					stops: Option.none()
				},
				{
					caseMillis: chain.caseMillis,
					windows: [chain.cases],
					opening: 0,
					coldMillis: 0,
					unrun: 0,
					counted: false,
					stops: Option.none()
				}
			]
		}
	]
})

/** Where the search beside a stopping search is declared: in the stopping search's module, or in a module of its own. */
const BESIDES = ["its module", "another module"] as const

/**
 * A search a failure stops in a round it sent its worker in one message, beside another search's queued window (the
 * lower tier of grizzle f1887fa4ea1a on fresh caches, 2026-12-09: a property whose sixteen units of a round went to its
 * pool's one worker in one message stopped when the first came back unopened, and ended with the fifteen others still on
 * the worker; the last of them, answered after the end, kept the worker to the ended search, so the 170 units queued
 * behind it never ran and the run never ended). On `workers` workers forked as `forking` says: the stopping search's
 * first window of one case, which measures it so that its second goes out in one message, and its second of `cases`
 * cases, stopped once `after` of them have finished, with `unrun` rounds still ahead in its plan; and the other search's
 * one window of four cases, declared where `beside` says.
 */
type Stopping = Readonly<{
	workers: number
	forking: Forking
	cases: number
	after: number
	unrun: number
	beside: (typeof BESIDES)[number]
}>

/**
 * Every stopping search of up to four cases in its stopped window, stopped after one to all but one of them, one to
 * three rounds ahead, on one or two workers forked either way, beside a search of its module or of another.
 */
export const stoppings = finite((source): Stopping => {
	const cases = source.draw(int(2, 4))
	return {
		workers: source.draw(int(1, 2)),
		forking: source.draw(element(FORKINGS)),
		cases,
		after: source.draw(int(1, cases - 1)),
		unrun: source.draw(int(1, 3)),
		beside: source.draw(element(BESIDES))
	}
})

/** A stopping search beside another as a workload, every case 2 ms, every module imported in 5 ms. */
export const workloadOfStopping = (stopping: Stopping): Workload => {
	const stops: DrawnProperty = {
		caseMillis: 2,
		windows: [1, stopping.cases],
		opening: 0,
		coldMillis: 0,
		unrun: stopping.unrun,
		counted: false,
		stops: Option.some({ window: 1, after: stopping.after })
	}
	const beside: DrawnProperty = {
		caseMillis: 2,
		windows: [4],
		opening: 0,
		coldMillis: 0,
		unrun: 0,
		counted: false,
		stops: Option.none()
	}
	return {
		workers: stopping.workers,
		starting: 5,
		trip: 0,
		ending: 0,
		modules:
			stopping.beside === "its module"
				? [{ kind: "k", importing: 5, properties: [stops, beside] }]
				: [
						{ kind: "k", importing: 5, properties: [stops] },
						{ kind: "k", importing: 5, properties: [beside] }
					]
	}
}

/** A unit of the simulated pool: one case of a property of a module. */
type SimUnit = Scheduled &
	Readonly<{ caseMillis: number; importing: number; opening: number; coldMillis: number }>

/**
 * A simulated worker: its place and kind, where it stands (starting, live, or evicting: ended by the placing, not yet
 * exited), what it was sent, which modules it imported and which properties it opened, the readying under way of its
 * running unit, if any, and when its start, its exit, that readying or its running unit ends.
 */
type SimWorker = {
	readonly index: number
	readonly of: string
	stage: "starting" | "live" | "evicting"
	sent: Array<SimUnit>
	imported: Set<string>
	opened: Set<string>
	warm: Set<string>
	cold: boolean
	readying: Option.Option<Readonly<{ importing: number; opening: number }>>
	busyUntil: Option.Option<number>
}

/**
 * What a simulated run did: each module's places whose workers imported it and each property's that opened it, each
 * case's runs by unit id, when each property's last case ended, how many units its searches queued and how many of them
 * a search a failure stopped dropped unrun (`dropped`), how many workers it forked and ended for another kind, whether
 * every search finished, its end; and over its span, the time its places held a busy worker (sent a unit), summed over
 * the places (`busy`), and the time the kinds' queues wanted more further workers than the places already passing to
 * them (evicting) while a place was vacant or held a live worker that took work and whose kind's queue wanted none
 * (`idleBeside`, each such stretch counted once), every worker
 * of every kind of its units, and whether a worker ever ran a unit of another kind.
 */
type Ran = Readonly<{
	readiedBy: ReadonlyMap<string, ReadonlySet<number>>
	openedBy: ReadonlyMap<string, ReadonlySet<number>>
	runs: ReadonlyMap<number, number>
	ended: ReadonlyMap<string, number>
	units: number
	dropped: number
	forked: number
	evicted: number
	finished: boolean
	end: number
	busy: number
	idleBeside: number
	crossed: boolean
}>

/**
 * How a simulated pool gets its workers: lazily, as runner/pool.ts forks them (as the queue wants them, its placing,
 * placingOf), or whole, every place holding a ready worker of the first module's kind at the start, which isolates the
 * scheduler's choices from the forking.
 */
export const FORKINGS = ["lazily", "whole"] as const

type Forking = (typeof FORKINGS)[number]

/**
 * Runs a workload on a simulated pool in virtual time, as runner/pool.ts drives the scheduler and its placing: the pool
 * forks workers as its placing (placingOf) gives vacant places to the kinds its queue wants, each starting for the
 * workload's start time, and ends the idle workers it names, each exiting after the workload's ending time, its place
 * vacant then; every property's search queues its first window at once and each next window when the last's every case
 * has finished, and ends once its last window has (Scheduler.ended, every idle worker fed again, as the pool's evaluator
 * does), or, stopped by a failure (DrawnProperty `stops`), once its window's stopping case has, its queued units of the
 * window dropped and those sent running on, read by no search; an idle worker is given what the scheduler chooses (a
 * steal's tail handed to it at once), as the pool's events decide (feedAll, afterQueued, afterFinished), a finished unit
 * read (Scheduler.ran), the placing asked with its worker finishing, and its worker given its next units before its
 * search queues the next window, as the pool's are (a search reads its round's results after the pool has answered
 * them); a worker runs its units in order, its first unit of a property cold by the property's cold time, every unit's
 * time told as the pool tells it, readying a module the first time it runs a unit of it (the module's import and the
 * property's opening, reported to the scheduler once done, as a worker reports its readying to the pool, and re-decided
 * as the pool's "readied" is), then the case. The run ends when every search has ended and every unit it sent has run,
 * or, with work left and no worker running, stalled.
 */
/** A simulated module's name, `m<i>`, from its key in the scheduling, which names its kind first. */
const moduleNamed = (key: string): string => Arr.lastNonEmpty(Str.split(key, "\u0000"))

export const simulate = (workload: Workload, forking: Forking): Ran => {
	const scheduler = schedulerOf<SimUnit>(workload.workers)
	const places: Array<Option.Option<SimWorker>> = Array.from({ length: workload.workers }, () =>
		Option.none()
	)
	const workerAt = (index: number): Option.Option<SimWorker> => places[index] ?? Option.none()
	const workers = (): ReadonlyArray<SimWorker> => Arr.getSomes(places)
	const startedKinds = new Set<string>()
	const readiedBy = new Map<string, Set<number>>()
	const openedBy = new Map<string, Set<number>>()
	const runs = new Map<number, number>()
	const ended = new Map<string, number>()
	const searches = Arr.flatMap(workload.modules, (module, moduleAt) =>
		Arr.map(module.properties, (drawn, propertyAt) => ({
			kind: module.kind,
			module: `${module.kind}\u0000m${moduleAt}`,
			property: `m${moduleAt}#p${propertyAt}`,
			importing: module.importing,
			opening: drawn.opening,
			coldMillis: drawn.coldMillis,
			caseMillis: drawn.caseMillis,
			windows: drawn.windows,
			unrun: drawn.unrun,
			toCount: drawn.counted,
			counted: false,
			stops: drawn.stops,
			next: 0,
			outstanding: 0,
			window: new Set<number>(),
			read: 0,
			stopped: false
		}))
	)
	let ids = 0
	let now = 0
	let units = 0
	let dropped = 0
	let forked = 0
	let evicted = 0
	let busy = 0
	let idleBeside = 0
	let crossed = false
	let measuredTo = 0

	const queueNext = (search: (typeof searches)[number]) => {
		if (search.toCount) {
			search.toCount = false
			search.outstanding = 1
			ids += 1
			units += 1
			scheduler.enqueue({
				id: ids,
				kind: search.kind,
				property: search.property,
				module: search.module,
				cases: 0,
				ahead: search.windows.length + search.unrun,
				caseMillis: 0,
				importing: search.importing,
				opening: search.opening,
				coldMillis: 0
			})
			return
		}
		Option.map(Arr.get(search.windows, search.next), (cases) => {
			search.next += 1
			search.outstanding = cases
			search.window = new Set()
			search.read = 0
			for (let at = 0; at < cases; at += 1) {
				ids += 1
				units += 1
				search.window.add(ids)
				scheduler.enqueue({
					id: ids,
					kind: search.kind,
					property: search.property,
					module: search.module,
					cases: 1,
					ahead: search.windows.length - search.next + search.unrun,
					caseMillis: search.caseMillis,
					importing: search.importing,
					opening: search.opening,
					coldMillis: search.coldMillis
				})
			}
		})
	}

	const view: View<SimUnit> = {
		workers: workload.workers,
		sentOf: (index) =>
			Option.match(workerAt(index), { onNone: () => [], onSome: (one) => one.sent }),
		unstartedOf: (index) =>
			Option.match(workerAt(index), { onNone: () => [], onSome: (one) => Arr.drop(one.sent, 1) }),
		stealable: (index) => Option.exists(workerAt(index), (one) => one.stage === "live"),
		idle: (index) =>
			Option.exists(workerAt(index), (one) => one.stage === "live" && one.sent.length === 0),
		kindOf: (index) => Option.map(workerAt(index), (one) => one.of)
	}

	const start = (worker: SimWorker) => {
		Option.map(Arr.head(worker.sent), (unit) => {
			crossed = crossed || unit.kind !== worker.of
			worker.cold = !worker.warm.has(unit.property)
			const cold = worker.cold ? unit.coldMillis : 0
			if (worker.opened.has(unit.property)) {
				worker.busyUntil = Option.some(now + cold + unit.caseMillis + workload.trip)
				return
			}
			const importing = worker.imported.has(unit.module) ? 0 : unit.importing
			worker.readying = Option.some({ importing, opening: unit.opening })
			worker.busyUntil = Option.some(now + importing + unit.opening)
			worker.imported.add(unit.module)
			worker.opened.add(unit.property)
			const named = moduleNamed(unit.module)
			readiedBy.set(named, (readiedBy.get(named) ?? new Set()).add(worker.index))
			openedBy.set(unit.property, (openedBy.get(unit.property) ?? new Set()).add(worker.index))
		})
	}

	const apply: Apply<SimUnit> = (index, choice) => {
		Option.map(workerAt(index), (worker) => {
			switch (choice.kind) {
				case "wait":
					return
				case "take":
					worker.sent = [...choice.units]
					start(worker)
					return
				case "steal": {
					const taken = new Set(Arr.map(choice.units, (unit) => unit.id))
					Option.map(workerAt(choice.victim), (victim) => {
						victim.sent = Arr.filter(victim.sent, (unit) => !taken.has(unit.id))
					})
					scheduler.hand(worker.index, choice.units)
					worker.sent = [...choice.units]
					start(worker)
					return
				}
			}
		})
	}

	/** A worker of kind `of` at place `index`, ready now when `ready`, else starting for the workload's start time. */
	const fresh = (index: number, of: string, ready: boolean): SimWorker => ({
		index,
		of,
		stage: ready ? "live" : "starting",
		sent: [],
		imported: new Set(),
		opened: new Set(),
		warm: new Set(),
		cold: false,
		readying: Option.none(),
		busyUntil: ready ? Option.none() : Option.some(now + workload.starting)
	})

	/** Each place as the placing reads it. */
	const states = (): ReadonlyArray<PlaceState> =>
		Arr.map(places, (held, index): PlaceState =>
			Option.match(held, {
				onNone: (): PlaceState => ({ kind: "vacant" }),
				onSome: (worker): PlaceState => {
					switch (worker.stage) {
						case "starting":
							return { kind: "starting", of: worker.of }
						case "evicting":
							return { kind: "evicting", of: worker.of }
						case "live":
							return { kind: "live", of: worker.of, taking: scheduler.takes(index, view) }
					}
				}
			})
		)

	/** Places the workers as the pool does (placingOf): forks the vacant places it gives, ends the workers it names. */
	const place = (finishing: Option.Option<number>) => {
		const placing = placingOf(scheduler, view, {
			places: states(),
			started: (kind) =>
				startedKinds.has(kind) ? Option.some({ millis: workload.starting }) : Option.none(),
			unstartable: new Set(),
			finishing
		})
		for (const index of placing.evictions) {
			Option.map(workerAt(index), (worker) => {
				worker.stage = "evicting"
				worker.busyUntil = Option.some(now + workload.ending)
				scheduler.forget(index)
				evicted += 1
			})
		}
		for (const fork of placing.forks) {
			places[fork.place] = Option.some(fresh(fork.place, fork.of, false))
			forked += 1
		}
	}

	/** Feeds every idle worker and places what the queue still wants. */
	const feedEvery = () => {
		feedAll(scheduler, view, apply)
		place(Option.none())
	}

	/**
	 * Counts the span from the last event to `until` (busy, idleBeside), as the places stood over it: at the end of an
	 * event's handling, every decision of it made.
	 */
	const measure = (until: number) => {
		const span = until - measuredTo
		measuredTo = until
		if (span <= 0) {
			return
		}
		busy +=
			span *
			Arr.filter(workers(), (worker) => worker.stage === "live" && worker.sent.length > 0).length
		const deficits = Arr.map(
			Arr.fromIterable(
				scheduler.wanted(view, (kind) =>
					startedKinds.has(kind) ? Option.some({ millis: workload.starting }) : Option.none()
				)
			),
			([kind, wanted]) =>
				[
					kind,
					Math.max(
						0,
						wanted.workers -
							Arr.filter(
								workers(),
								(worker) =>
									worker.of === kind &&
									(worker.stage === "starting" ||
										(worker.stage === "live" && scheduler.takes(worker.index, view)))
							).length
					)
				] as const
		)
		const wanting = new Set(
			Arr.map(
				Arr.filter(deficits, ([, deficit]) => deficit > 0),
				([kind]) => kind
			)
		)
		const inTransit = Arr.filter(workers(), (worker) => worker.stage === "evicting").length
		const idlePlace = Arr.some(places, (held, index) =>
			Option.match(held, {
				onNone: () => true,
				onSome: (worker) =>
					worker.stage === "live" && scheduler.takes(index, view) && !wanting.has(worker.of)
			})
		)
		if (Num.sumAll(Arr.map(deficits, ([, deficit]) => deficit)) > inTransit && idlePlace) {
			idleBeside += span
		}
	}

	for (const search of searches) {
		queueNext(search)
	}
	if (forking === "whole") {
		const kind = Arr.head(workload.modules).pipe(
			Option.map((module) => module.kind),
			Option.getOrElse(() => "k")
		)
		for (let index = 0; index < workload.workers; index += 1) {
			places[index] = Option.some(fresh(index, kind, true))
		}
		startedKinds.add(kind)
	}
	feedEvery()
	for (;;) {
		const next = Arr.reduce(workers(), Option.none<SimWorker>(), (soonest, worker) =>
			Option.isSome(worker.busyUntil) &&
			Option.match(soonest, {
				onNone: () => true,
				onSome: (other) =>
					Option.getOrElse(worker.busyUntil, () => 0) < Option.getOrElse(other.busyUntil, () => 0)
			})
				? Option.some(worker)
				: soonest
		)
		if (Option.isNone(next)) {
			break
		}
		const worker = next.value
		const at = worker.busyUntil.pipe(Option.getOrElse(() => now))
		measure(at)
		now = at
		worker.busyUntil = Option.none()
		if (worker.stage === "evicting") {
			places[worker.index] = Option.none()
			feedEvery()
			continue
		}
		if (worker.stage === "starting") {
			worker.stage = "live"
			startedKinds.add(worker.of)
			feedEvery()
			continue
		}
		const readied = Option.flatMap(worker.readying, (readying) =>
			Option.map(Arr.head(worker.sent), (unit) => [unit, readying] as const)
		)
		if (Option.isSome(readied)) {
			const [unit, readying] = readied.value
			worker.readying = Option.none()
			scheduler.readied(worker.index, unit.module, unit.property, readying)
			start(worker)
			afterFinished(scheduler, view, apply, worker.index, unit.module)
			place(Option.none())
			continue
		}
		Option.map(Arr.head(worker.sent), (unit) => {
			worker.sent = Arr.drop(worker.sent, 1)
			runs.set(unit.id, (runs.get(unit.id) ?? 0) + 1)
			scheduler.finished(unit.property, unit.cases, unit.caseMillis)
			scheduler.occupied(
				worker.index,
				unit,
				unit.cases,
				unit.caseMillis + (worker.cold ? unit.coldMillis : 0) + workload.trip
			)
			if (unit.cases > 0) {
				worker.warm.add(unit.property)
			}
			ended.set(unit.property, now)
			scheduler.ran(worker.index, unit, view)
			if (worker.sent.length === 0) {
				place(Option.some(worker.index))
			}
			start(worker)
			afterFinished(scheduler, view, apply, worker.index, unit.module)
			place(Option.none())
			Option.map(
				Arr.findFirst(searches, (search) => search.property === unit.property),
				(search) => {
					if (search.stopped) {
						return
					}
					search.outstanding -= 1
					search.read += 1
					if (
						Option.exists(
							search.stops,
							(stop) => stop.window === search.next - 1 && stop.after === search.read
						)
					) {
						search.stopped = true
						const sent = new Set(
							Arr.flatMap(workers(), (each) => Arr.map(each.sent, (one) => one.id))
						)
						dropped += Arr.filter(
							Arr.fromIterable(search.window),
							(id) => !runs.has(id) && !sent.has(id)
						).length
						scheduler.drop(search.window)
						scheduler.ended(search.property)
						feedEvery()
						return
					}
					if (search.outstanding > 0) {
						return
					}
					if (search.next === search.windows.length) {
						scheduler.ended(search.property)
						feedEvery()
						return
					}
					queueNext(search)
					afterQueued(scheduler, view, apply, search.module)
					place(Option.none())
				}
			)
		})
	}
	return {
		readiedBy,
		openedBy,
		runs,
		ended,
		units,
		dropped,
		forked,
		evicted,
		finished: Arr.every(
			searches,
			(search) =>
				search.stopped || (search.next === search.windows.length && search.outstanding === 0)
		),
		end: now,
		busy,
		idleBeside,
		crossed
	}
}

/**
 * A module's state as a spread decision reads it: what importing it took; for each of its properties what opening its
 * needs took, its case time and its round trip (together its occupancy a case), how many of its units are queued and
 * how many its one holder (worker 0) was sent, and whether some worker measured it (opened it, and ran it warm); how
 * many rounds ahead the holder's sent units of the first property are (a search's chain it leads with, none for 0); and
 * another module `o` the holder holds too, measured, whose queued units are of a search `ahead` rounds from its end,
 * held by a second worker too when `shared`.
 */
export type SpreadState = Readonly<{
	importing: number
	rounds: number
	other: Readonly<{ queued: number; caseMillis: number; ahead: number; shared: boolean }>
	properties: ReadonlyArray<
		Readonly<{
			opening: number
			caseMillis: number
			tripMillis: number
			queued: number
			sent: number
			measured: boolean
		}>
	>
}>

/** Whether a property of a spread state was measured: opened somewhere and its occupancy known, or not yet. */
const measuredness: Gen<boolean> = (source) => source.draw(int(0, 2)) > 0

/** None of a property's units sent to the holder half the time, so its first unit is still queued, and up to six. */
const sentOrNone: Gen<number> = (source) => (source.draw(boolean) ? 0 : source.draw(int(1, 6)))

/**
 * A property of a spread state, with up to twenty units queued and `sent` sent to the holder, mostly measured: each unit
 * one case of `caseMillis` that holds its worker `tripMillis` longer (its round trip), none half the time, its opening
 * taking `opening` milliseconds.
 */
const spreadProperty =
	(sent: Gen<number>): Gen<SpreadState["properties"][number]> =>
	(source) => ({
		opening: source.draw(int(0, 40)),
		caseMillis: source.draw(int(1, 40)),
		tripMillis: source.draw(boolean) ? 0 : source.draw(int(1, 40)),
		queued: source.draw(int(0, 20)),
		sent: source.draw(sent),
		measured: source.draw(measuredness)
	})

/**
 * Modules of one to four properties, the first measured, with up to twenty units of each queued and up to six sent to
 * the holder, one at least of the first (the holder is busy with it), as a holder is that a spread is decided beside;
 * importing them up to 80 ms half the time, and up to 1.6 s (past what the holder has to start, often); the holder's
 * sent units of the first property no rounds ahead half the time, and up to six; and the holder's other module with up
 * to twenty units queued, up to six rounds from its search's end, shared half the time.
 */
export const spreadStates: Gen<SpreadState> = (source) => ({
	importing: source.draw(boolean) ? source.draw(int(0, 80)) : source.draw(int(80, 1600)),
	rounds: source.draw(boolean) ? 0 : source.draw(int(1, 6)),
	other: {
		queued: source.draw(int(0, 20)),
		caseMillis: source.draw(int(1, 40)),
		ahead: source.draw(int(0, 6)),
		shared: source.draw(boolean)
	},
	properties: [
		{ ...source.draw(spreadProperty(int(1, 6))), measured: true },
		...source.draw(array(spreadProperty(sentOrNone), { min: 0, max: 3 }))
	]
})

/** How long a worker's cold first unit of a property holds it in a spread state, when its warm ones hold it `warm`. */
export const coldOccupancy = (warm: number): number => 10 * warm + 100

/**
 * What the scheduler judges of the module `m` of `state`: whether a second worker, idle and holding nothing of it,
 * takes its queued work (Scheduler.spreads), and how many new workers the queue wants when a worker takes `starting` to
 * start; beside its one holder, worker 0, which readied every measured property of it, ran a cold first unit of each
 * that took far longer than the rest, was sent its units, and holds `o` too, which a third worker ran (cold, then warm)
 * and holds when `shared`, and which no worker readied; the scheduler as the pool feeds it.
 */
export const spreadIn = (
	state: SpreadState,
	starting: Start
): Readonly<{ spreads: boolean; wanted: number }> => {
	const scheduler = schedulerOf<Scheduled>(3)
	let ids = 0
	const sent: Array<Scheduled> = []
	const other = {
		id: 0,
		kind: "k",
		property: "o#p",
		module: "o",
		cases: 1,
		ahead: state.other.ahead
	}
	scheduler.occupied(2, other, 1, coldOccupancy(state.other.caseMillis))
	scheduler.occupied(2, other, 1, state.other.caseMillis)
	scheduler.finished("o#p", 1, state.other.caseMillis)
	scheduler.hand(0, [other])
	if (state.other.shared) {
		scheduler.hand(2, [other])
	}
	for (const [at, drawn] of state.properties.entries()) {
		const property = `m#p${at}`
		if (drawn.measured) {
			scheduler.readied(0, "m", property, {
				importing: at === 0 ? state.importing : 0,
				opening: drawn.opening
			})
			scheduler.occupied(
				0,
				{ property, module: "m" },
				1,
				coldOccupancy(drawn.caseMillis + drawn.tripMillis)
			)
			scheduler.occupied(0, { property, module: "m" }, 1, drawn.caseMillis + drawn.tripMillis)
			scheduler.finished(property, 1, drawn.caseMillis)
		}
		for (let unit = 0; unit < drawn.sent; unit += 1) {
			ids += 1
			sent.push({
				id: ids,
				kind: "k",
				property,
				module: "m",
				cases: 1,
				ahead: at === 0 ? state.rounds : 0
			})
		}
		for (let unit = 0; unit < drawn.queued; unit += 1) {
			ids += 1
			scheduler.enqueue({ id: ids, kind: "k", property, module: "m", cases: 1, ahead: 0 })
		}
	}
	scheduler.hand(0, sent)
	for (let unit = 0; unit < state.other.queued; unit += 1) {
		ids += 1
		scheduler.enqueue({ ...other, id: ids })
	}
	const view: View<Scheduled> = {
		workers: 3,
		sentOf: (worker) => (worker === 0 ? sent : []),
		unstartedOf: (worker) => (worker === 0 ? Arr.drop(sent, 1) : []),
		stealable: () => true,
		idle: (worker) => worker === 1,
		kindOf: () => Option.some("k")
	}
	return {
		spreads: scheduler.spreads(1, "m", view),
		wanted: scheduler.wanted(view, () => Option.some(starting)).get("k")?.workers ?? 0
	}
}

/**
 * Like modules on a pool (grizzle's full suite under the reckoning before one rule: twelve of twenty workers idle for
 * hours while modules of like spans each kept the others from spreading): `modules` modules, each one property of one
 * window of `cases` cases of `caseMillis`, imported in `importing`, on up to `workers` workers that start in
 * `starting`.
 */
type LikeModules = Readonly<{
	modules: number
	workers: number
	cases: number
	caseMillis: number
	importing: number
	starting: number
}>

/** One to four like modules of one to two hundred cases of 1 to 40 ms, on two to eight workers. */
export const likeModules: Gen<LikeModules> = (source) => ({
	modules: source.draw(int(1, 4)),
	workers: source.draw(int(2, 8)),
	cases: source.draw(int(1, 200)),
	caseMillis: source.draw(int(1, 40)),
	importing: source.draw(int(1, 60)),
	starting: source.draw(int(1, 30))
})

/** Like modules as a workload. */
export const workloadOfLike = (like: LikeModules): Workload => ({
	workers: like.workers,
	starting: like.starting,
	trip: 0,
	ending: 0,
	modules: Array.from({ length: like.modules }, () => ({
		kind: "k",
		importing: like.importing,
		properties: [
			{
				caseMillis: like.caseMillis,
				windows: [like.cases],
				opening: 0,
				coldMillis: 0,
				unrun: 0,
				counted: false,
				stops: Option.none()
			}
		]
	}))
})

/**
 * A queue as one message reads it: a property's measured mean case time, the pool's width, and the cases of each of
 * its queued units, oldest first (one, a case alone; more, a series' or a batch's).
 */
type MessageState = Readonly<{
	meanMillis: number
	workers: number
	units: ReadonlyArray<number>
}>

/** Means of 0.05 to 20 ms a case, one to eight workers, and one to forty units of one to thirty-two cases each. */
export const messageStates: Gen<MessageState> = (source) => ({
	meanMillis: source.draw(int(1, 400)) / 20,
	workers: source.draw(int(1, 8)),
	units: source.draw(array(int(1, 32), { min: 1, max: 40 }))
})

/** How many of `state`'s queued units the scheduler gives one idle worker in one message. */
export const messageTaken = (state: MessageState): number => {
	const scheduler = schedulerOf<Scheduled>(state.workers)
	scheduler.finished("m#p", 20, 20 * state.meanMillis)
	for (const [at, cases] of state.units.entries()) {
		scheduler.enqueue({ id: at + 1, kind: "k", property: "m#p", module: "m", cases, ahead: 0 })
	}
	return Option.match(scheduler.take(0, "m"), { onNone: () => 0, onSome: (units) => units.length })
}

/**
 * A pool in counted steps, the list-scheduling model (Graham): `workers` workers, every one holding every module and
 * having readied every property, so the scheduler's choice is its priority alone; and chains, each a property's search
 * of dependent rounds of one unit, each unit its count of steps. Every step, each idle worker is given what the
 * scheduler chooses (feedAll), each busy worker runs one step of its unit, and a chain's next unit is queued the step
 * its last ends, before any worker chooses again.
 */
type Chains = Readonly<{ workers: number; chains: ReadonlyArray<ReadonlyArray<number>> }>

/** Chains of unit steps: one to six workers, one to twelve chains of one to eight units of one step each. */
export const unitChains: Gen<Chains> = (source) => ({
	workers: source.draw(int(1, 6)),
	chains: source.draw(
		array((inner) => Array.from({ length: inner.draw(int(1, 8)) }, () => 1), { min: 1, max: 12 })
	)
})

/** Chains of one to six workers, one to ten chains of one to six units of one to five steps each. */
export const steppedChains: Gen<Chains> = (source) => ({
	workers: source.draw(int(1, 6)),
	chains: source.draw(array(array(int(1, 5), { min: 1, max: 6 }), { min: 1, max: 10 }))
})

/**
 * What a run of chains in counted steps came to: its makespan in steps, its work (every unit's steps), its longest
 * chain (its units' steps), and how many units ran.
 */
type Stepped = Readonly<{ makespan: number; work: number; longest: number; ran: number }>

/** Runs `chains` on a pool in counted steps (Chains), every module held by every worker from the first step. */
export const stepped = ({ workers, chains }: Chains): Stepped => {
	const scheduler = schedulerOf<Scheduled>(workers)
	let ids = 0
	const next = Arr.map(chains, () => 0)
	const chainOfModule = new Map<string, number>(
		Arr.map(chains, (_, chain) => [`m${chain}`, chain] as const)
	)
	const queueNext = (chain: number) => {
		const units = chains[chain] ?? []
		const at = next[chain] ?? 0
		Option.map(Arr.get(units, at), (steps) => {
			next[chain] = at + 1
			ids += 1
			scheduler.enqueue({
				id: ids,
				kind: "k",
				property: `m${chain}#p`,
				module: `m${chain}`,
				cases: steps,
				ahead: units.length - at - 1
			})
		})
	}
	for (let worker = 0; worker < workers; worker += 1) {
		scheduler.hand(
			worker,
			Arr.map(chains, (_, chain) => ({
				id: 0,
				kind: "k",
				property: `m${chain}#p`,
				module: `m${chain}`,
				cases: 0,
				ahead: 0
			}))
		)
	}
	const running: Array<Option.Option<Readonly<{ unit: Scheduled; left: number }>>> = Array.from(
		{ length: workers },
		() => Option.none()
	)
	const view: View<Scheduled> = {
		workers,
		sentOf: (worker) =>
			Option.match(running[worker] ?? Option.none(), {
				onNone: () => [],
				onSome: ({ unit }) => [unit]
			}),
		unstartedOf: () => [],
		stealable: () => false,
		idle: (worker) => Option.isNone(running[worker] ?? Option.none()),
		kindOf: () => Option.some("k")
	}
	const apply: Apply<Scheduled> = (worker, choice) => {
		if (choice.kind === "take") {
			running[worker] = Option.some({
				unit: Arr.headNonEmpty(choice.units),
				left: Arr.headNonEmpty(choice.units).cases
			})
		}
	}
	for (const [chain] of chains.entries()) {
		queueNext(chain)
	}
	let step = 0
	let ran = 0
	while (scheduler.queued() > 0 || Arr.some(running, Option.isSome)) {
		feedAll(scheduler, view, apply)
		step += 1
		for (let worker = 0; worker < workers; worker += 1) {
			Option.map(running[worker] ?? Option.none(), ({ unit, left }) => {
				if (left > 1) {
					running[worker] = Option.some({ unit, left: left - 1 })
					return
				}
				running[worker] = Option.none()
				ran += 1
				queueNext(chainOfModule.get(unit.module) ?? -1)
			})
		}
	}
	return {
		makespan: step,
		work: Arr.reduce(chains, 0, (sum, units) => sum + Num.sumAll(units)),
		longest: Arr.reduce(chains, 0, (most, units) => Math.max(most, Num.sumAll(units))),
		ran
	}
}

/**
 * A pool whose every place a live worker of kind `a` holds, fed (runner/pool.ts: the placing runs after its idle
 * workers are given what they can take): `places` places, the worker at `finishing` having just answered a unit and sent
 * nothing more; kind `a` with a unit queued or not, and when it has none, the other workers that take work (`idle`, by
 * place), the rest busy; kind `a` able to start further workers or not (`aUnstartable`: one of its workers failed
 * before it was ready); and kind `b` with a unit queued and no place.
 */
type Crowded = Readonly<{
	places: number
	finishing: number
	aQueued: boolean
	aUnstartable: boolean
	idle: ReadonlyArray<boolean>
}>

/** Crowded pools of one to eight places. */
export const crowdedPools: Gen<Crowded> = (source) => {
	const places = source.draw(int(1, 8))
	return {
		places,
		finishing: source.draw(int(0, places - 1)),
		aQueued: source.draw(boolean),
		aUnstartable: source.draw(boolean),
		idle: Array.from({ length: places }, () => source.draw(boolean))
	}
}

/** What the placing does with a crowded pool (Crowded), asked with its finishing worker (placingOf). */
export const crowdedPlacing = (crowded: Crowded): Placing => {
	const scheduler = schedulerOf<Scheduled>(crowded.places)
	scheduler.enqueue({ id: 1, kind: "b", property: "b#p", module: "b\u0000m", cases: 1, ahead: 0 })
	if (crowded.aQueued) {
		scheduler.enqueue({ id: 2, kind: "a", property: "a#p", module: "a\u0000m", cases: 1, ahead: 0 })
	}
	const busy = { id: 0, kind: "a", property: "a#q", module: "a\u0000n", cases: 1, ahead: 0 }
	const taking = (place: number) =>
		place === crowded.finishing || (!crowded.aQueued && (crowded.idle[place] ?? false))
	const view: View<Scheduled> = {
		workers: crowded.places,
		sentOf: (place) => (taking(place) ? [] : [busy]),
		unstartedOf: () => [],
		stealable: () => true,
		idle: taking,
		kindOf: () => Option.some("a")
	}
	return placingOf(scheduler, view, {
		places: Array.from({ length: crowded.places }, (_, place) => ({
			kind: "live" as const,
			of: "a",
			taking: taking(place)
		})),
		started: () => Option.none(),
		unstartable: new Set(crowded.aUnstartable ? ["a"] : []),
		finishing: Option.some(crowded.finishing)
	})
}
