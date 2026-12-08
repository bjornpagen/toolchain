/**
 * The pool's scheduling (runner/schedule.ts), held to what it promises over drawn workloads run on a simulated pool in
 * virtual time (schedule.fixtures.ts), the pool's own loop over the scheduler:
 *
 * - Every case of every window runs exactly once, and every search ends, at any width: a worker that holds a module,
 *   waits, takes or steals never loses, repeats or starves a unit.
 * - A module whose whole work is no more than readying it takes is readied by one worker, at any width: a further
 *   worker would spend more readying it than it could take off the holder.
 * - A further worker pays for itself: a module spreads exactly when the queued work its holder leaves undrained while
 *   that worker gets ready (its start, if forked; the module's import and every queued property's opening, measured
 *   apart) covers that time, and the pool wants as many as that work holds the time whole.
 * - A module whose queued work outgrows its holder (cases at least as long as readying it, four or more a worker) is
 *   readied by more than one worker: the spread is measured, never refused.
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
	coldCheap,
	FORKINGS,
	messageStates,
	messageTaken,
	outgrowing,
	spreadIn,
	simulate,
	spreadStates,
	type SpreadState,
	stepped,
	steppedChains,
	tripBound,
	unitChains,
	workloadOfChain,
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
				original: "\t\tended: (property) => {\n\t\t\tkeeping.delete(property)\n\t\t},\n",
				replacement: "\t\tended: () => {},\n",
				why: "A search that ends with rounds its plan still held (a shrink that reached its minimum within its budget) keeps its worker to it for good: the worker that ran its last round waits for a round that never comes, and on one worker the run stalls with work queued; this property fails."
			}
		]
	}
)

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
				"(candidate) =>\n\t\t\t\t\t\tsoonerThanHolders(candidate, view, (opened) =>\n\t\t\t\t\t\t\treadyingOf(candidate, opened, Option.some(worker))\n\t\t\t\t\t\t)\n",
			replacement: "() =>\n\t\t\t\t\t\ttrue\n",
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

export const spreadPaysForItself = property.explore(
	(source) => {
		const starting = source.draw(int(0, 60))
		return {
			state: source.draw(spreadStates),
			starting: { millis: starting, cpu: source.draw(int(0, starting)) }
		}
	},
	{
		needs: {},
		situations: [
			"several properties queued",
			"one property queued",
			"nothing queued",
			"a further worker pays for itself",
			"the cases' CPU pays one worker's readying but not a share beside its holder",
			"the undrained work covers the wait and the cases' CPU does not",
			"the rest of the run outlasts the module",
			"the module leads by its wait and its undrained work falls short of it"
		],
		check:
			(_resources, c) =>
			({ state, starting }) =>
				Effect.sync(() => {
					const queued = Arr.filter(state.properties, (drawn) => drawn.queued > 0)
					c.note(
						queued.length > 1
							? "several properties queued"
							: queued.length === 1
								? "one property queued"
								: "nothing queued"
					)
					const measured = Arr.filter(state.properties, (drawn) => drawn.measured)
					const work = (count: (drawn: SpreadState["properties"][number]) => number) =>
						Arr.reduce(
							measured,
							0,
							(sum, drawn) => sum + count(drawn) * (drawn.caseMillis + drawn.tripMillis)
						)
					const caseCpu = Arr.reduce(
						measured,
						0,
						(sum, drawn) => sum + drawn.queued * drawn.caseMillis
					)
					const readyingCpu = Arr.reduce(
						measured,
						state.importingCpu,
						(sum, drawn) => sum + drawn.openingCpu
					)
					const readying = Arr.reduce(
						Arr.filter(queued, (drawn) => drawn.measured),
						state.importing,
						(sum, drawn) => sum + drawn.opening
					)
					const shortWithin = (within: number) =>
						work((drawn) => drawn.queued) - Math.max(0, within - work((drawn) => drawn.sent))
					const remaining = work((drawn) => drawn.queued) + work((drawn) => drawn.sent)
					const rest = state.other.queued * state.other.caseMillis
					const pays = (within: number, readyCpu: number) =>
						shortWithin(within) > 0 &&
						shortWithin(within) >= within &&
						caseCpu >= 2 * readyCpu &&
						remaining - rest > within
					const leading = (within: number) => {
						let further = 0
						while (remaining / (1 + further) - rest > within && further < 3) {
							further += 1
						}
						return further
					}
					if (pays(readying, readyingCpu)) {
						c.note("a further worker pays for itself")
					}
					if (
						caseCpu >= readyingCpu &&
						caseCpu < 2 * readyingCpu &&
						shortWithin(readying) >= readying
					) {
						c.note("the cases' CPU pays one worker's readying but not a share beside its holder")
					}
					if (shortWithin(readying) >= readying && caseCpu < 2 * readyingCpu) {
						c.note("the undrained work covers the wait and the cases' CPU does not")
					}
					if (
						shortWithin(readying) >= readying &&
						caseCpu >= 2 * readyingCpu &&
						remaining - rest <= readying
					) {
						c.note("the rest of the run outlasts the module")
					}
					if (
						shortWithin(readying) > 0 &&
						shortWithin(readying) < readying &&
						caseCpu >= 2 * readyingCpu &&
						remaining - rest > readying
					) {
						c.note("the module leads by its wait and its undrained work falls short of it")
					}
					const forked = readying + starting.millis
					const forkedCpu = readyingCpu + starting.cpu
					assert.deepEqual(spreadIn(state, starting), {
						outgrows: pays(readying, readyingCpu),
						wanted: pays(forked, forkedCpu)
							? Math.max(
									0,
									Math.min(
										Math.floor(shortWithin(forked) / Math.max(forked, Number.MIN_VALUE)),
										Math.floor(caseCpu / Math.max(forkedCpu, Number.MIN_VALUE)) - 1,
										leading(forked)
									)
								)
							: 0
					})
				}),
		oracle: {
			kind: "specification",
			name: "a module spreads to a further worker exactly when the measured queued work its holder leaves undrained while that worker gets ready (its start, if forked, its import and every measured queued property's opening) covers that time and the queued cases' CPU, shared with its holder, covers each one's start and readying CPU, and wants as many as that work holds the time whole and that CPU pays for"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\t\treadying += opening\n",
				replacement: "\t\t\treturn Option.some(readying + opening)\n",
				why: "A further worker's readying of a module is reckoned as its import and its first queued property's opening alone, as a module's first readying measured it before: a module of several properties costly to open (grizzle's education, a template plan a property and a worker) spreads to workers that each open every property again; this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "(property) => occupancies.has(property) && openings.has(property)",
				replacement: "() => true",
				why: "A queued property no worker has measured holds back its module's spread, as before: with a property's whole streams queued at once, a module stays on its holder until the holder reaches its last property (the unit tier's quarter at 4 busy cores of 64); this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\tshort > 0 &&\n\t\tshort >= within &&\n",
				replacement: "\t\tshort > 0 &&\n",
				why: "A module spreads whenever its holders leave any work undrained, however little, as before main's rule: a further worker spends seconds readying for a case or two (education at 959 CPU-s against Vitest's 450); this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\tcaseCpu >= (holding + 1) * readyCpu &&\n",
				replacement: "",
				why: "A module spreads by how long its units hold their workers alone, as before: a module of cheap cases whose units wait on PostgreSQL spreads to workers whose start and readying cost more CPU than every case it has left (GZ-NETWORK: 30 network modules on all 64 workers, 155 CPU-s of starts, readying and parent); this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original:
					"\t\t\t\t\t\tMath.floor(shortfall.short / Math.max(shortfall.within, Number.MIN_VALUE)),",
				replacement:
					"\t\t\t\t\t\tMath.ceil(shortfall.short / Math.max(shortfall.within, Number.MIN_VALUE)),",
				why: "The pool forks one worker more than the undrained work holds whole, so the last one's share falls short of its start and readying; this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\tcaseCpu >= (holding + 1) * readyCpu &&\n",
				replacement: "\t\tcaseCpu >= readyCpu &&\n",
				why: "A further worker is judged by the whole of the cases' CPU as if it were its alone, its holders forgotten: a module of a few CPU-s of cases spreads to a worker whose start and readying take most of what is left (GZ-NETWORK: the guard alone still forked all 64 workers for 30 network modules); this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\t\t\t\t\t\tshortfall.holding",
				replacement: "\t\t\t\t\t\t\t0",
				why: "The pool forks as many workers as the cases' CPU pays one start and readying each, its holders forgotten, so every share falls short; this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\twork / Math.max(1, holding) - rest > within\n",
				replacement: "\t\ttrue\n",
				why: "A module spreads whatever the rest of the run takes, as before: every module of a small package is spread over idle workers it does not shorten the run on, each paying its start and readying (edullm's sign-in, 3 properties, on 52 workers); this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "work / Math.max(1, holding + further) - rest > within && further < workers",
				replacement: "work / Math.max(1, holding + further) > 0 && further < workers",
				why: "A leading module forks every worker its other bounds allow, past the run's next longest module, as if its lead never ran out; this property fails."
			},
			{
				file: "packages/testing/src/runner/schedule.ts",
				original: "\t\t\tif (!(warm?.has(property) ?? false)) {",
				replacement: "\t\t\tif (false) {",
				why: "A worker's cold first unit of a property counts in its occupancy, as before: a cheap module looks dear and spreads to workers whose start costs more than its whole work (SYNC-SS: action-wire on four workers); this property fails."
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
			assert.equal(simulate(workload, "lazily").readiedBy.get("m0")?.size ?? 0, 1)
		}),
	oracle: {
		kind: "specification",
		name: "on a pool forked as its work wants, a module whose warm work is less than a worker's start stays on one worker, however cold its first units run"
	},
	kept: [],
	kills: []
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
		name: "a module whose queued work outgrows its holder within its readying is readied by a further worker"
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
		name: "a pool forks the workers its queue wants: one for a module that cannot pay for a second"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/schedule.ts",
			original:
				"\t\t\t\tMath.min(\n\t\t\t\t\troom,\n\t\t\t\t\tscheduler.wanted(view, pool.started) - takingOf(scheduler, view) - pool.starting\n\t\t\t\t)",
			replacement: "\t\t\t\tMath.min(room, pool.most)",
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
				original:
					"\t\t\t\t\t([readying, theirs]) => readying < theirs + leadOf(holder, rank, view)\n",
				replacement: "\t\t\t\t\t() => false\n",
				why: "An idle worker readies a module only when no worker holds it, or its measured queued work outgrows its holders, as before: a property beside the chain that no worker ran has no measured work, so it waits for the chain's worker to end the chain, as gatej's seventeen properties waited on two busy workers with three idle; the run ends past the bound and this property fails."
			}
		]
	}
)
