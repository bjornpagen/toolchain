/**
 * The pool's scheduling (runner/schedule.ts), held to what it promises over drawn workloads run on a simulated pool in
 * virtual time (schedule.fixtures.ts), the pool's own loop over the scheduler:
 *
 * - Every case of every window runs exactly once, and every search ends, at any width: a worker that holds a module,
 *   waits, takes or steals never loses, repeats or starves a unit.
 * - A search a failure stops, with units of its round still on a worker, keeps no worker once it has ended: the units
 *   it sent run once each, read by no search, and the work queued beside it runs, at one worker or two.
 * - A module whose whole work is no more than readying it takes is readied by one worker, at any width: its holder
 *   starts every case before a further worker could be readied.
 * - A module spreads by one rule: an idle worker takes its queued work exactly when its holder would not have started
 *   every queued case by the time that worker is readied for it (the module's import and its most critical queued
 *   property's measured opening), the holder starting them in turn, one every mean case's work, once it has run what it
 *   was sent, the rounds of the chain it leads with that outrank them and its other module's queued work that outranks
 *   them, shared with that module's other holder; and the pool wants a worker for each queued case its holder would not
 *   have started once a new worker is started and readied.
 * - Like modules share the pool whatever their spans: modules alike, of one property each, end within the best their
 *   workers could do (each starts and imports every module, the work splits over them all) plus a further worker's
 *   start and import, two measuring cases and one message.
 * - A module whose warm work is no more than a further worker's start and import stays on one worker, and the pool forks
 *   no further one for it, however cold its first units run.
 * - A module whose queued work outgrows its holder (cases at least as long as readying it, four or more a worker) is
 *   readied by more than one worker: the spread is measured, never refused.
 * - A module of many properties of one case each spreads over every worker, and ends within the best they could do and
 *   what measuring it takes: a property that ends with its first unit is reckoned by the others' first units.
 * - A module whose cases cost nothing but whose units each hold their worker for a round trip as long as readying it,
 *   four or more a worker, spreads too: a unit's work is how long it holds its worker, as the pool saw it.
 * - The pool is as wide as its work: a run of one module whose work is no more than its readying forks one worker, at
 *   any width, where a pool forked whole up front starts every worker it may have.
 * - The queue is a list schedule by remaining critical path: on a pool in counted steps whose every worker holds every
 *   module, chains of one-step rounds end at the bound max(longest chain, ⌈work / workers⌉), which no schedule beats
 *   (Hu's highest-level-first, optimal on chains of unit rounds), and chains of rounds of any length end within
 *   Graham's bound work / workers + (1 − 1 / workers) · longest chain, so a long sequential search starts early and is
 *   never starved behind independent units.
 * - A chain keeps its pace beside a property of its module on two workers, its next round queued only once the worker
 *   that ran the last has chosen, as the pool's are: the run ends within the best two workers could do (each starts and
 *   imports the module; the chain's rounds run in turn; the work splits over two at best) plus one further worker's
 *   start and import, the chain's two rounds that measure it and one message, whenever the chain's rounds outlast a
 *   further worker's start and import.
 *
 * - A pool's places follow its queued work whatever kind of worker it wants: over workloads of one to four kinds on
 *   one to eight places, no worker ever runs or steals a unit of another kind, every case runs once, and no time passes
 *   in which a kind's queue wants a further worker while a place is vacant or holds a live worker that takes work and
 *   whose own kind's queue wants none (runner/schedule.ts placingOf, as runner/pool.ts asks it after every event).
 * - A kind that holds no place takes one from the next worker of a kind holding two or more that answers a unit and is
 *   sent nothing more, unless an idle worker no queue wants gives it one first; a kind's last place is never taken so.
 *
 * Oracles are stated per property.
 */
import { Array as Arr, Effect } from "effect"
import { assert } from "#assert.ts"
import { boolean, element, int } from "#gen.ts"
import { assertThat, setOf } from "#matcher.ts"
import { property, ReplayToken } from "#property.ts"
import {
	chainsBeside,
	cheap,
	coldOccupancy,
	coldCheap,
	crowdedPlacing,
	crowdedPools,
	FORKINGS,
	kindedWorkloads,
	kindsIn,
	likeModules,
	messageStates,
	messageTaken,
	oneCaseEach,
	outgrowing,
	spreadIn,
	simulate,
	spreadStates,
	type SpreadState,
	stepped,
	steppedChains,
	stoppings,
	tripBound,
	unitChains,
	workloadOfChain,
	workloadOfLike,
	workloadOfStopping,
	workloads
} from "#runner/schedule.fixtures.ts"
import { messageWorkMillis } from "#runner/schedule.ts"

export const everyCaseOnce = property.explore(
	(source) => ({ workload: source.draw(workloads), forking: source.draw(element(FORKINGS)) }),
	{
		needs: {},
		situations: [
			"one worker",
			"more workers than modules",
			"more modules than workers",
			"a plan holding rounds its search never runs",
			"lazily",
			"whole"
		],
		check:
			(_resources, c) =>
			({ workload, forking }) =>
				Effect.sync(() => {
					c.note(forking)
					if (workload.workers === 1) {
						c.note("one worker")
					}
					if (workload.workers > workload.modules.length) {
						c.note("more workers than modules")
					}
					if (workload.modules.length > workload.workers) {
						c.note("more modules than workers")
					}
					if (
						Arr.some(workload.modules, (module) =>
							Arr.some(module.properties, (drawn) => drawn.unrun > 0)
						)
					) {
						c.note("a plan holding rounds its search never runs")
					}
					const ran = simulate(workload, forking)
					assert.deepEqual(
						{ finished: ran.finished, units: ran.runs.size },
						{ finished: true, units: ran.units }
					)
					assertThat(
						Arr.dedupe(Arr.fromIterable(ran.runs.values())),
						setOf(ran.units > 0 ? [1] : []),
						"every case ran exactly once"
					)
				}),
		oracle: {
			kind: "universal",
			name: "a scheduled pool runs every case of every window exactly once and ends"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/schedule.ts",
				original:
					"\t\t\treturn Arr.isReadonlyArrayNonEmpty(taken) ? Option.some(taken) : Option.none()",
				replacement:
					"\t\t\treturn Arr.isReadonlyArrayNonEmpty(taken) ? Option.some(Arr.of(Arr.headNonEmpty(taken))) : Option.none()",
				why: "A take gives the worker only the first unit of the message it took out of the queue, so the rest are neither queued nor run and their window never completes; the run stalls and this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\tended: (property) => {\n\t\t\tkeeping.delete(property)\n",
				replacement: "\t\tended: (property) => {\n",
				why: "A search that ends with rounds its plan still held (a shrink that reached its minimum within its budget) keeps its worker to it for good: the worker that ran its last round waits for a round that never comes, and on one worker the run stalls with work queued; this property fails."
			}
		]
	}
)

/**
 * A search a failure stops keeps no worker once it has ended, though units of its stopped round it sent still run:
 * exhaustive over a stopping search's round of two to four cases sent to its worker in one message, stopped after one
 * to all but one of them have finished, one to three rounds still ahead in its plan, on one worker or two forked
 * lazily or whole, beside a search of four queued cases in its module or another (schedule.fixtures.ts stoppings).
 * Grizzle's lower tier at f1887fa4ea1a never ended on fresh caches (2026-12-09, lane S-RUNNER's hang2 and hang3): a
 * callCounting property's round of sixteen units stopped when its first came back unopened, and the last of the
 * fifteen still on its pool's one worker, answered after its search ended, kept that worker to the ended search, so
 * the 170 units queued behind it never ran. Oracle: the specification.
 */
export const aStoppedSearchKeepsNoWorker = property.exhaust(stoppings, {
	box: "a search's round of two to four cases on one worker, stopped after one to all but one have finished, one to three rounds ahead, on one or two workers forked lazily or whole, beside four queued cases of its module or another",
	needs: {},
	situations: [],
	check: () => (stopping) =>
		Effect.sync(() => {
			const ran = simulate(workloadOfStopping(stopping), stopping.forking)
			assert.deepEqual(
				{
					finished: ran.finished,
					ran: ran.runs.size,
					again: Arr.filter(Arr.fromIterable(ran.runs.values()), (runs) => runs !== 1).length
				},
				{ finished: true, ran: ran.units - ran.dropped, again: 0 }
			)
		}),
	oracle: {
		kind: "specification",
		name: "a search stopped with units of its round on a worker keeps no worker once it has ended: every search ends, each unit not dropped runs exactly once, and the work queued beside it runs"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\t\tunit.id > (endedThrough.get(unit.property) ?? 0) &&\n",
			replacement: "",
			why: "A unit its search sent before a failure stopped it, answered after the search ended, keeps its worker to the ended search, as at faf147c: nothing of the search is left to release the keep, so on one worker the four cases queued beside it never run and the run stalls (grizzle's lower tier, which never ended); this property fails."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\tendedThrough.set(property, newest)\n",
			replacement: "",
			why: "A search's end is not recorded, so a unit of it still on a worker, answered after the end, keeps its worker to the ended search for good; on one worker the run stalls with the cases beside it queued; this property fails."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\tnewest = Math.max(newest, unit.id)\n",
			replacement: "",
			why: "A search's end is recorded as covering no unit (the newest queued unit never counted), so its units still on a worker keep it to the ended search as if a later search had queued them; on one worker the run stalls; this property fails."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\t\tunit.id > (endedThrough.get(unit.property) ?? 0) &&\n",
			replacement: "\t\t\t\tunit.id >= (endedThrough.get(unit.property) ?? 0) &&\n",
			why: "A search's end covers every unit queued before its newest one but not that one, the last of the round it sent, which its worker runs last and which then keeps the worker to the ended search; on one worker the run stalls; this property fails."
		}
	]
})

export const cheapReadiedOnce = property.explore(cheap, {
	needs: {},
	situations: ["one worker", "several workers"],
	check: (_resources, c) => (workload) =>
		Effect.sync(() => {
			c.note(workload.workers === 1 ? "one worker" : "several workers")
			assert.equal(simulate(workload, "whole").readiedBy.get("m0")?.size ?? 0, 1)
		}),
	oracle: {
		kind: "specification",
		name: "a module whose work is no more than its readying is readied by one worker at any width"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original:
				"\t\t\t\t\t\tfits(worker, candidate, view) &&\n\t\t\t\t\t\tsoonerThanHolders(candidate, view, (opened) =>\n\t\t\t\t\t\t\treadyingOf(candidate, opened, Option.some(worker))\n\t\t\t\t\t\t)\n",
			replacement: "\t\t\t\t\t\tfits(worker, candidate, view)\n",
			why: "An idle worker takes the most critical queued unit whoever holds its module, as the pool did before it kept to its modules: every idle worker imports and readies a module whose work it cannot pay for (GZ-UNIT-A's runner at about twice Vitest's CPU); a cheap module is readied by more than one worker, and this property fails."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\tif (within === 0) {",
			replacement: "\t\tif (true) {",
			why: "A steal halves a busy worker's unstarted units whatever the thief must ready to run them, so an idle worker readies a module only to take a tail shorter than readying it; a cheap module is stolen into a second worker, and this property fails."
		}
	]
})

export const spreadStartsSooner = property.explore(
	(source) => ({ state: source.draw(spreadStates), starting: { millis: source.draw(int(0, 60)) } }),
	{
		needs: {},
		situations: [
			"several properties queued",
			"one property queued",
			"nothing queued",
			"the holder starts every queued case before the idle worker is readied",
			"a queued case waits past the idle worker's readying",
			"the most critical queued property unmeasured",
			"the holder leads with a chain that outranks the module's work",
			"the holder leads with a chain the module's work outranks, busy past the idle worker's readying",
			"the holder's other module outranks the module's work",
			"the other module shared with a second holder"
		],
		check:
			(_resources, c) =>
			({ state, starting }) =>
				Effect.sync(() => {
					type Drawn = SpreadState["properties"][number]
					const queued = Arr.filter(state.properties, (drawn) => drawn.queued > 0)
					c.note(
						queued.length > 1
							? "several properties queued"
							: queued.length === 1
								? "one property queued"
								: "nothing queued"
					)
					const occupancy = (drawn: Drawn) => drawn.caseMillis + drawn.tripMillis
					const work = (drawn: Drawn) => (drawn.measured ? occupancy(drawn) : 0)
					const measured = Arr.filter(state.properties, (drawn) => drawn.measured)
					const firsts = Arr.map(Arr.drop(measured, 1), (drawn) => coldOccupancy(occupancy(drawn)))
					const firstWork = Arr.reduce(firsts, 0, (sum, millis) => sum + millis / firsts.length)
					const firstSent = (drawn: Drawn) => (!drawn.measured && drawn.sent > 0 ? firstWork : 0)
					const firstQueued = (drawn: Drawn) =>
						!drawn.measured && drawn.sent === 0 ? firstWork : 0
					const runMean =
						Arr.reduce(measured, state.other.caseMillis, (sum, drawn) => sum + occupancy(drawn)) /
						(measured.length + 1)
					const chainOf = (drawn: Drawn) => (drawn.measured ? occupancy(drawn) : runMean)
					const critical = Arr.reduce(queued, Arr.take(queued, 1), (best, drawn) =>
						Arr.every(best, (other) => chainOf(drawn) > chainOf(other)) ? [drawn] : best
					)
					const expected = Arr.match(critical, {
						onEmpty: () => ({ spreads: false, wantedAt: (_millis: number) => 0, freed: 0 }),
						onNonEmpty: ([most]) => {
							if (!most.measured) {
								c.note("the most critical queued property unmeasured")
							}
							const chained =
								state.rounds *
								Arr.reduce(Arr.take(state.properties, 1), 0, (_, first) => occupancy(first))
							const lead = chained > chainOf(most) ? chained : 0
							const ahead =
								state.other.queued > 0 &&
								(1 + state.other.ahead) * state.other.caseMillis > chainOf(most)
									? (state.other.queued * state.other.caseMillis) / (state.other.shared ? 2 : 1)
									: 0
							if (lead > 0) {
								c.note("the holder leads with a chain that outranks the module's work")
							}
							if (ahead > 0) {
								c.note("the holder's other module outranks the module's work")
							}
							if (ahead > 0 && state.other.shared) {
								c.note("the other module shared with a second holder")
							}
							const free =
								Arr.reduce(
									state.properties,
									0,
									(sum, drawn) => sum + drawn.sent * work(drawn) + firstSent(drawn)
								) +
								lead +
								ahead
							const count = Arr.reduce(queued, 0, (sum, drawn) => sum + drawn.queued)
							const each = Math.max(
								Number.MIN_VALUE,
								Arr.reduce(
									queued,
									0,
									(sum, drawn) => sum + drawn.queued * work(drawn) + firstQueued(drawn)
								) / count
							)
							const unstartedAt = (at: number) =>
								at < free ? count : Math.max(0, count - Math.floor((at - free) / each) - 1)
							const own = state.importing + (most.measured ? most.opening : 0)
							c.note(
								unstartedAt(own) > 0
									? "a queued case waits past the idle worker's readying"
									: "the holder starts every queued case before the idle worker is readied"
							)
							if (chained > 0 && lead === 0 && free >= own) {
								c.note(
									"the holder leads with a chain the module's work outranks, busy past the idle worker's readying"
								)
							}
							return {
								spreads: unstartedAt(own) > 0,
								wantedAt: (millis: number) => unstartedAt(millis + own),
								freed: Math.max(0, free - own)
							}
						}
					})
					const startings = [starting.millis, expected.freed]
					assert.deepEqual(
						Arr.map(startings, (millis) => spreadIn(state, { millis })),
						Arr.map(startings, (millis) => ({
							spreads: expected.spreads,
							wanted: expected.wantedAt(millis)
						}))
					)
				}),
		oracle: {
			kind: "specification",
			name: "an idle worker takes a module's queued work exactly when its holder would not have started every queued case by the time that worker is readied for it (its import and its most critical queued property's measured opening), the holder starting them in turn, one every mean case's work (a property never measured its first unit's alone, at the mean of the measured ones' first units), once it has run what it was sent, the rounds of the chain it leads with that outrank them and its other module's outranking queued work, shared with that module's other holder; and the pool wants a worker for each queued case the holder would not have started once a new worker is started and readied, a new worker drawn to start at once or later, or to be readied as the holder frees"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/schedule.ts",
				original:
					"\t\t\t\t\t\t\t\tat < free ? left : Math.max(0, left - Math.floor((at - free) / each) - 1)\n",
				replacement: "\t\t\t\t\t\t\t\tleft\n",
				why: "A holder is judged never to start a queued case of its module before an idle worker could, however soon it frees, as when a module spread whenever its holders left any work undrained: a further worker spends its import and opening on cases its holder starts first (education at 959 CPU-s against Vitest's 450); this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original:
					"\t\t\t\t\t\tqueuedWorkOf(other, property, queued.cases.get(property) ?? 0) /\n\t\t\t\t\t\t(holders.get(other)?.size ?? 1)\n",
				replacement: "\t\t\t\t\t\tqueuedWorkOf(other, property, queued.cases.get(property) ?? 0)\n",
				why: "A holder's other module is reckoned as its alone, its other holders forgotten: the holder looks busier with it than it is, so an idle worker readies the module for cases its holder starts first; this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "(firstGiven.has(property) ? 0 : firstWorkOf(module, property))",
				replacement: "0",
				why: "A queued property's first unit counts no work: a module's holder looks about to start every unmeasured property's cases at once, so no further worker is readied for them however long their first units take; this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "first !== undefined && outranks({ chain: chainOf(first), id: first.id }, rank)",
				replacement: "first !== undefined",
				why: "A holder is reckoned to run all its other modules' queued work first, whether or not it outranks the module's (a holder takes the most critical of its modules first): the holder looks busier than it is, so an idle worker readies the module for cases its holder starts first; this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "const opened = Arr.filter([property], (one) => openings.has(one))",
				replacement: "const opened: ReadonlyArray<string> = []",
				why: "A worker's readying of a module is reckoned as its import alone, the opening of the property it would run forgotten, as a module's first readying measured it before: a module of properties costly to open (grizzle's education, a template plan a property and a worker) spreads to workers whose opening outlasts what its holder has left to start; this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "work > 0 && unit.ahead * chainWorkOf(unit) > rank.chain",
				replacement: "work > 0",
				why: "A holder is reckoned to run a search's chain it leads with before a module's queued work even when that work outranks the chain, so the holder looks busier than it is and an idle worker readies the module for cases its holder starts first; this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\t\t\t\t\t\t\t\t\tworkOf(view.sentOf(holder)) +\n",
				replacement: "",
				why: "A holder is reckoned free as soon as it is readied, the units it was sent forgotten: a module whose holder is busy with a long message of it waits for the holder while a worker idles; this property fails."
			}
		]
	}
)

export const likeModulesShareTheWorkers = property.explore(
	(source) => ({ like: source.draw(likeModules), forking: source.draw(element(FORKINGS)) }),
	{
		needs: {},
		situations: ["lazily", "whole", "one module", "several modules"],
		check:
			(_resources, c) =>
			({ like, forking }) =>
				Effect.sync(() => {
					c.note(forking)
					c.note(like.modules === 1 ? "one module" : "several modules")
					const started = forking === "lazily" ? like.starting : 0
					const work = like.modules * like.cases * like.caseMillis
					const best =
						started + like.modules * like.importing + Math.max(like.caseMillis, work / like.workers)
					const slack =
						started +
						like.importing +
						2 * like.caseMillis +
						Math.max(like.caseMillis, messageWorkMillis)
					const ran = simulate(workloadOfLike(like), forking)
					assert.ok(ran.finished, "every case of every module ran")
					assert.ok(
						ran.end <= best + slack,
						`the run ended at ${ran.end}, past the best its workers could do (${best}) and a further worker's start and import, two measuring cases and one message (${slack}) more`
					)
				}),
		oracle: {
			kind: "specification",
			name: "like modules, of one property each, on two to eight workers end within the best the workers could do (each starts and imports every module, the work splits over them all) plus a further worker's start and import, two measuring cases and one message"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "Option.exists(unstartedBy(module, view, own), (left) => left > 0)",
				replacement: "false",
				why: "An idle worker readies a module only when no worker holds it, as before a module could spread: every module stays on the worker that first took it, so like modules on more workers than modules leave the rest idle (12 of 20 workers idle in a live run of the unit tier); this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "(readying) => start.millis + readying",
				replacement: "() => Number.POSITIVE_INFINITY",
				why: "The pool wants no worker for a module that some worker holds, as if its holders always started every queued case before a new worker could: a pool forked as its work wants stops at one worker a module, however much work each queues; this property fails."
			}
		]
	}
)

export const messageFillsItsWork = property.explore(messageStates, {
	needs: {},
	situations: ["single cases", "units of several cases", "capped by the fair share"],
	check: (_resources, c) => (state) =>
		Effect.sync(() => {
			c.note(
				Arr.every(state.units, (cases) => cases === 1) ? "single cases" : "units of several cases"
			)
			const fair = Math.max(1, Math.ceil(state.units.length / state.workers))
			let expected = 0
			let work = 0
			for (const cases of state.units) {
				const next = work + cases * state.meanMillis
				if (expected >= fair || (expected > 0 && next > messageWorkMillis)) {
					break
				}
				work = next
				expected += 1
			}
			if (expected === fair && fair < state.units.length) {
				c.note("capped by the fair share")
			}
			assert.equal(messageTaken(state), Math.max(1, expected))
		}),
	oracle: {
		kind: "specification",
		name: "a message carries the oldest units whose every case, at the mean case time, fills the work a message aims for, one at least, never past the fair share"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\tconst next = work + unit.cases * mean\n",
			replacement: "\t\t\tconst next = work + mean\n",
			why: "A message is filled at one case a unit, as before series: a series of sixteen cheap cases counts as one case, so one worker takes a whole round of a property's series while the others idle, and the property's rounds run one worker at a time (the unit tier's quarter at 420 s against 262); this property fails."
		}
	]
})

export const coldStaysPut = property.explore(coldCheap, {
	needs: {},
	situations: [],
	check: () => (workload) =>
		Effect.sync(() => {
			const ran = simulate(workload, "lazily")
			assert.deepEqual(
				{ readied: ran.readiedBy.get("m0")?.size ?? 0, forked: ran.forked },
				{ readied: 1, forked: 1 }
			)
		}),
	oracle: {
		kind: "specification",
		name: "on a pool forked as its work wants, a module whose warm work is no more than a further worker's start and import stays on one worker, and the pool forks no further one for it, however cold its first units run"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\tif (!(warm?.has(property) ?? false)) {",
			replacement: "\t\t\tif (false) {",
			why: "A worker's cold first unit of a property counts in its occupancy, as before: a cheap module looks dear, and the pool forks further workers for it whose start costs more than its whole work (SYNC-SS: action-wire on four workers); this property fails."
		}
	]
})

export const oneCaseEachSpreads = property.explore(oneCaseEach, {
	needs: {},
	situations: [],
	check: () => (workload) =>
		Effect.sync(() => {
			const ran = simulate(workload, "lazily")
			const [module] = workload.modules
			const importing = module?.importing ?? 0
			const properties = module?.properties ?? []
			const longest = properties[0]?.caseMillis ?? 0
			const best =
				workload.starting + importing + Math.ceil(properties.length / workload.workers) * longest
			const measuring = workload.starting + importing + 3 * longest
			assert.equal(ran.forked, workload.workers)
			assert.ok(
				ran.end <= best + measuring,
				`the run ended at ${ran.end}, past the best its workers could do (${best}) and what measuring its properties' first units takes (${measuring})`
			)
		}),
	oracle: {
		kind: "specification",
		name: "a module of many properties of one case each, each at least as long as a further worker's start and import, forks every worker it may have and ends within the best they could do (the start, the import, the work split over them all) plus a further worker's start and import and three cases"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "if (unit.cases > 0 && !firstGiven.has(unit.property)) {",
			replacement: "if (!firstGiven.has(unit.property)) {",
			why: "The count of an exhaustion's space, which runs no case, is taken for its first unit, so the one case that follows counts no work and the module stays on the workers it has; the property fails."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original:
				"\t\treturn sum === undefined || occupancies.has(property) ? 0 : sum.millis / sum.count",
			replacement: "\t\treturn sum === undefined || occupancies.has(property) ? 0 : 0",
			why: "A property no worker ran warm counts no work, as before: a module of properties of one case each is never measured, so its holders look about to start every case at once and the pool forks no further worker (273 walks of a browser on two of eight workers, 2.6 CPUs of 16); the property fails."
		}
	]
})

export const outgrowingSpreads = property.explore(outgrowing, {
	needs: {},
	situations: [],
	check: () => (workload) =>
		Effect.sync(() => {
			const ran = simulate(workload, "whole")
			assert.equal((ran.readiedBy.get("m0")?.size ?? 0) > 1, true)
		}),
	oracle: {
		kind: "specification",
		name: "a module whose queued cases its holder would not all start within a further worker's readying is readied by a further worker"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original:
				"\t\t\t\timports.set(module, Math.min(imports.get(module) ?? readying.importing, readying.importing))",
			replacement: "\t\t\t\timports.delete(module)",
			why: "A module's readying is never measured, so no further worker is ever judged to find work left once ready, and a module stays on the one worker that first took it however much work it queues; this property fails."
		}
	]
})

export const sizedToWork = property.explore(cheap, {
	needs: {},
	situations: ["one worker", "several workers"],
	check: (_resources, c) => (workload) =>
		Effect.sync(() => {
			c.note(workload.workers === 1 ? "one worker" : "several workers")
			assert.equal(simulate(workload, "lazily").forked, 1)
		}),
	oracle: {
		kind: "specification",
		name: "a pool forks the workers its queue wants: one for a module whose holder starts every case before a second worker could be started and readied"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\tdeficit: Math.max(0, wanted.workers - (own.get(kind) ?? 0)),\n",
			replacement: "\t\t\tdeficit: pool.places.length,\n",
			why: "The pool forks every worker it may have as soon as it can, whatever its queue wants, so a run of one small module starts one worker a core (PERF: a one-kill run spent 139 of its 180 CPU-s booting workers); this property fails."
		}
	]
})

export const tripsSpread = property.explore(tripBound, {
	needs: {},
	situations: [],
	check: () => (workload) =>
		Effect.sync(() => {
			const ran = simulate(workload, "whole")
			assert.equal((ran.readiedBy.get("m0")?.size ?? 0) > 1, true)
		}),
	oracle: {
		kind: "specification",
		name: "a module whose units hold their workers past their cases (a round trip) spreads by how long they hold them"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\tconst sum = occupancies.get(property)\n\t\treturn sum === undefined",
			replacement: "\t\tconst sum = cases.get(property)\n\t\treturn sum === undefined",
			why: "A unit's work is its cases' own time, so a module whose units are bound by their round trips (grizzle's template forms under load: 33 ms of CPU a case, about a second a unit) never outgrows the worker that holds it, and its cases queue for that one worker; this property fails."
		}
	]
})

export const longestChainFirst = property.explore(
	(source) =>
		source.draw(boolean)
			? { kind: "unit" as const, chains: source.draw(unitChains) }
			: { kind: "stepped" as const, chains: source.draw(steppedChains) },
	{
		needs: {},
		situations: [
			"unit rounds",
			"rounds of several steps",
			"one worker",
			"more chains than workers",
			"a chain longer than the work's share"
		],
		check:
			(_resources, c) =>
			({ kind, chains }) =>
				Effect.sync(() => {
					c.note(kind === "unit" ? "unit rounds" : "rounds of several steps")
					if (chains.workers === 1) {
						c.note("one worker")
					}
					if (chains.chains.length > chains.workers) {
						c.note("more chains than workers")
					}
					const ran = stepped(chains)
					if (ran.longest > Math.ceil(ran.work / chains.workers)) {
						c.note("a chain longer than the work's share")
					}
					assert.equal(
						ran.ran,
						Arr.reduce(chains.chains, 0, (sum, units) => sum + units.length),
						"every round of every chain ran"
					)
					const bound = Math.max(ran.longest, Math.ceil(ran.work / chains.workers))
					if (kind === "unit") {
						assert.equal(ran.makespan, bound, "chains of unit rounds end at the bound")
					} else {
						assert.ok(
							ran.makespan <= ran.work / chains.workers + (1 - 1 / chains.workers) * ran.longest,
							`chains end within Graham's bound: ${ran.makespan} steps against ${bound} at best`
						)
					}
				}),
		oracle: {
			kind: "specification",
			name: "the queue is a list schedule by remaining critical path: unit chains end at max(longest chain, ⌈work / workers⌉), any chains within Graham's bound"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/schedule.ts",
				original:
					"\tconst chainOf = (unit: Scheduled): number => (1 + unit.ahead) * chainWorkOf(unit)",
				replacement: "\tconst chainOf = (unit: Scheduled): number => -unit.id",
				why: "The queue goes oldest first, as it did before it read a unit's chain: a long sequential search's next round queues behind every independent unit queued before it (grizzle's census 9: chains of rounds waiting on their module's one worker straggled to the run's end), so two workers given a chain of three unit rounds and three single rounds take four steps where three suffice; this property fails."
			}
		]
	}
)

export const chainKeepsPace = property.explore(
	(source) => ({ chain: source.draw(chainsBeside), forking: source.draw(element(FORKINGS)) }),
	{
		needs: {},
		situations: [
			"lazily",
			"whole",
			"the chain outlasts the property beside it",
			"the property beside it outlasts the chain"
		],
		check:
			(_resources, c) =>
			({ chain, forking }) =>
				Effect.sync(() => {
					c.note(forking)
					const chained = chain.rounds * chain.roundMillis
					const beside = chain.cases * chain.caseMillis
					c.note(
						beside <= chained
							? "the chain outlasts the property beside it"
							: "the property beside it outlasts the chain"
					)
					const started = forking === "lazily" ? chain.starting : 0
					const best =
						started + chain.importing + Math.max(chained, Math.ceil((chained + beside) / 2))
					const slack =
						started +
						chain.importing +
						2 * chain.roundMillis +
						Math.max(chain.roundMillis, chain.caseMillis, messageWorkMillis)
					const ran = simulate(workloadOfChain(chain), forking)
					assert.ok(ran.finished, "every round of the chain and every case beside it ran")
					assert.ok(
						ran.end <= best + slack,
						`the run ended at ${ran.end}, past the best two workers could do (${best}) and a further worker's start and import, the chain's two measuring rounds and one message (${slack}) more`
					)
				}),
		oracle: {
			kind: "specification",
			name: "on two workers, a search's chain whose rounds outlast a further worker's start and import, beside a property of its module, ends with it within start + import + max(chain, ⌈(chain + beside) / 2⌉), plus a further worker's start and import, the chain's two measuring rounds and one message"
		},
		kept: [
			{
				token: ReplayToken("src/runner/schedule.test.ts#chainKeepsPace:-:9.7.n.j.h.j.1"),
				reason:
					"a chain of 26 rounds of 10 ms beside 18 cases of 20 ms, the module imported in 8 ms, whole: with the worker that ran a round free to take the next message beside it, the run ends at 428 ms against the bound's 366 (at 336 as the worker keeps to the search), which the floor and steered cases of 2026-12-08 never drew, leaving that kill surviving",
				since: "2026-12-08"
			}
		],
		kills: [
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\t\t\tkeeping.set(unit.property, { worker, unit })\n",
				replacement: "",
				why: "A worker that ran a chain's round to its end takes other work before the chain's next round is queued (a search reads its round only once the pool has settled the worker's choice, pool.ts answer): every round of the chain waits for whichever worker frees first, behind a message of the property beside it; the run ends past the bound and this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\t\t\t? Math.max(lead, unit.ahead * work)\n",
				replacement: "\t\t\t\t? lead\n",
				why: "A holder is reckoned free of the search's chain it leads with, as when a module spread only by its measured queued work: a property beside the chain that no worker ran has no measured work, so it waits for the chain's worker to end the chain, as gatej's seventeen properties waited on two busy workers with three idle; the run ends past the bound and this property fails."
			}
		]
	}
)

export const aPlaceIdlesOnlyWhileNoKindWantsIt = property.explore(kindedWorkloads, {
	needs: {},
	situations: [
		"one kind",
		"kinds fewer than the places",
		"kinds as many as the places or more",
		"a worker ended for another kind"
	],
	check: (_resources, c) => (workload) =>
		Effect.sync(() => {
			const kinds = kindsIn(workload)
			c.note(
				kinds === 1
					? "one kind"
					: kinds < workload.workers
						? "kinds fewer than the places"
						: "kinds as many as the places or more"
			)
			const ran = simulate(workload, "lazily")
			if (ran.evicted > 0) {
				c.note("a worker ended for another kind")
			}
			assert.deepEqual(
				{
					finished: ran.finished,
					units: ran.runs.size,
					crossed: ran.crossed,
					idleBeside: ran.idleBeside
				},
				{ finished: true, units: ran.units, crossed: false, idleBeside: 0 }
			)
			assertThat(
				Arr.dedupe(Arr.fromIterable(ran.runs.values())),
				setOf(ran.units > 0 ? [1] : []),
				"every case ran exactly once"
			)
		}),
	oracle: {
		kind: "specification",
		name: "a pool of mixed kinds runs every case once on a worker of its own kind, and never leaves a place vacant or holding an idle worker no queue wants while some kind's queue wants a further worker"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original:
				"\tfor (const { place } of idle) {\n\t\tif (left <= 0) {\n\t\t\tbreak\n\t\t}\n\t\tevictions.push(place)\n",
			replacement:
				"\tfor (const { place } of idle) {\n\t\tif (left <= 0 || place >= 0) {\n\t\t\tbreak\n\t\t}\n\t\tevictions.push(place)\n",
			why: "No idle worker is ended for another kind, as each kind's pool kept its fixed places before: a kind whose queue drained holds its places while another kind's units wait (the F-SLICE run: 60 pg properties on one place for 3.9 h while three small-stack workers idled); the property fails."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\tconst next = firstWaiting(waiting)\n\t\tif (Option.isNone(next)) {\n",
			replacement:
				"\t\tconst next = firstWaiting(waiting)\n\t\tif (Option.isNone(next) || forks.length > 0) {\n",
			why: "The placing forks one worker at a time however many places are vacant and wanted, as a pool held to fewer workers than its places (runWorkers: one worker for a run of one property); a vacant place stands beside queued work and the property fails."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\t\t\t\tfits(worker, candidate, view) &&\n",
			replacement: "",
			why: "An idle worker takes queued work of another kind's module, which its process cannot run (another stack, another coverage mode, another conduct); the property fails."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original:
				"\t\tif (first === undefined || !Option.contains(view.kindOf(thief), first.kind)) {",
			replacement: "\t\tif (first === undefined) {",
			why: "An idle worker steals another kind's unstarted units; the property fails."
		}
	]
})

export const anUnservedKindTakesThePlaceOfAFinishingWorker = property.explore(crowdedPools, {
	needs: {},
	situations: [
		"one place",
		"an idle worker no queue wants beside the finishing one",
		"every other worker busy",
		"its own kind's queue holds a unit",
		"its own kind can start no further worker"
	],
	check: (_resources, c) => (crowded) =>
		Effect.sync(() => {
			const others = Arr.filter(
				Array.from({ length: crowded.places }, (_, place) => place),
				(place) => place !== crowded.finishing && !crowded.aQueued && (crowded.idle[place] ?? false)
			)
			if (crowded.places === 1) {
				c.note("one place")
			} else if (Arr.isReadonlyArrayNonEmpty(others)) {
				c.note("an idle worker no queue wants beside the finishing one")
			} else {
				c.note("every other worker busy")
			}
			if (crowded.aQueued) {
				c.note("its own kind's queue holds a unit")
			}
			if (crowded.aUnstartable) {
				c.note("its own kind can start no further worker")
			}
			const placing = crowdedPlacing(crowded)
			assert.deepEqual(placing, {
				forks: [],
				evictions: crowded.aUnstartable
					? []
					: Arr.isReadonlyArrayNonEmpty(others)
						? [Arr.headNonEmpty(others)]
						: crowded.places >= 2
							? [crowded.finishing]
							: []
			})
		}),
	oracle: {
		kind: "specification",
		name: "a kind holding no place, its unit queued, takes the place of the first idle worker no queue wants, else of the worker of a kind holding two or more that has just answered its unit and is sent nothing more, else none: a kind's last place is never taken so, and no place of a kind that can start no further worker is ever taken"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\tconst replaceable = (kind: string) => !pool.unstartable.has(kind)\n",
			replacement: "\tconst replaceable = (kind: string) => kind.length >= 0\n",
			why: "An idle worker of a kind that can start no further worker is ended for another kind: its kind's units, queued later, are given back lost though a worker of it ran them (one of its workers failed before it was ready, the others alive); the property fails."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\t(held.get(state.of) ?? 0) >= 2 &&\n",
			replacement: "",
			why: "A finishing worker gives its place to a kind holding none even when it is its own kind's last, so two kinds take one place from each other in turn; the property fails at one place."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\tunserved > evicting + evictions.length\n",
			replacement: "\t\t\tfalse\n",
			why: "No finishing worker gives its place to a kind holding none: a kind that holds every place keeps it while its queue lasts, and another kind's units wait on it whole (a run's rotating stream past its plan, whose worker no search keeps); the property fails."
		},
		{
			file: "packages/testing/src/runner/schedule.ts",
			original: "\t\t\tunserved > evicting + evictions.length\n",
			replacement: "\t\t\tunserved > evicting\n",
			why: "A finishing worker is ended too when an idle worker's place already serves the waiting kind, so two places pass for one; the property fails."
		}
	]
})
