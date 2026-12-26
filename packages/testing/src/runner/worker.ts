import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import {
	Array as Arr,
	Context,
	Duration,
	Effect,
	Inspectable,
	Latch,
	Option,
	Queue,
	Record as Rec,
	Result,
	Schema,
	Scope
} from "effect"
import { CallCounter, processCalls } from "#calls.ts"
import { cpuOf } from "#cpu.ts"
import { runsInChildren } from "#mutate/checkout.ts"
import { serves } from "#mutate/hook.ts"
import type { Needs } from "#property.ts"
import {
	holdingsOf,
	LateUses,
	NeedCache,
	needCacheOf,
	needKeysOf,
	type Readied,
	readiedOf,
	doneOf,
	Stopped,
	stoppedOf
} from "#runner/case.ts"
import { childReader } from "#runner/child-record.ts"
import { askedClosuresOf } from "#runner/closure-requests.ts"
import { collectingNow, openingNow } from "#runner/collected.ts"
import { asInfrastructure, inInfrastructure } from "#runner/infrastructure.ts"
import { needStallMillis } from "#runner/limits.ts"
import { configOf, pointedOf, propertyAt } from "#runner/load.ts"
import {
	guardChildren,
	guardCollecting,
	guardDrain,
	guardImporting,
	guardOpening,
	guardRunnerOwn,
	guardWindow
} from "#runner/observe.ts"
import { Perception, perceptionOf } from "#runner/perceive.ts"
import {
	type Done,
	type DrainedWire,
	type FirstNoted,
	type FromWorker,
	firstCaseCpuOf,
	firstEvaluationOf,
	lostResult,
	type Printed,
	ranOf,
	type Rerun,
	RunsOrder,
	sampledWork,
	ToWorker,
	type Work,
	workOf
} from "#runner/protocol.ts"
import { modulesLoadedBy } from "#runner/resolutions.ts"
import { runValuesOf } from "#runner/runs.ts"
import { uncut } from "#runner/series.ts"
import { providedOf, RunValues } from "#runner/services.ts"
import { runOfLabel } from "#runner/stack.ts"
import { toParent } from "#runner/to-parent.ts"
import { childrenCpuNow, childrenSince } from "#runner/usage.ts"
import { helpersStated, ownCpu, reportTo, sessionsSpent } from "#runner/work.ts"

/**
 * A worker of the pool: a child process the parent forks, one for every two CPUs of the run's allowance (testWorkers), warm across properties. It loads the package's
 * runner config, then evaluates the units the parent sends, one at a time, in the order sent: it tells the parent when
 * it starts each, so the parent knows which are unstarted, and gives back the unstarted ones the parent revokes to
 * hand to an idle worker. The first unit of a property here readies it first, a phase of its own that it tells the
 * parent of: its module is imported (once, and it stays loaded), then the needs of it not yet open here are opened at
 * once, under their budgets summed, which it tells the parent (each once per key, staying open in the worker's scope
 * until the parent disconnects), before any case of it starts and outside every case's deadline. Its needs read its
 * run's run need values from the parent's first message (runs), which the runner opened once before it forked any
 * worker. A property that could not be readied (its module did not load, a
 * need did not open) gives every case of it here that one outcome. A unit is answered as its last case ends, and the
 * cleanups of the cases it stopped as hung (case.ts Stopped) are drained after its answer, before the worker's next
 * unit: the answer says the worker drains them still, and the worker tells the parent once they have ended
 * (protocol.ts `draining`, `drained`), so a cleanup that never ends costs the worker, which the parent ends, and never
 * the verdict of the case it followed; and the worker drains them as its parent disconnects, before its needs close
 * under them. Between a drain and the next unit the worker holds nothing: every unit it has not started is one it can
 * give back. When the parent retires a property (its search ended), after the units of it
 * sent before, the worker runs the first evaluation of it here that ran a case again, warm, drains its stopped cases,
 * tells the parent what that first case spent cold beyond what it spends warm (protocol.ts Rerun), and then releases
 * the needs no other property readied here uses; a property whose cases run the repository's code in child processes
 * (it needs Checkout.dir) has no evaluation run again (Again). Its first message from the parent is its run's run need values
 * (protocol.ts RunsOrder), which it holds before it says it is ready; a message that does not decode as the protocol
 * says fails the worker, saying so, as only the channel's end ends it cleanly. Its coverage started in the mode it was forked for, before it loaded any module
 * (runner/coverage-entry.ts), and every check it runs counts calls under its counter (calls.ts CallCounter).
 *
 *   node runner/worker-entry.ts <package root> <index> <workers> <none | calls | blocks>
 */

/** One unit the parent sent: its id, and the batch it evaluates. */
type Unit = Readonly<{ unit: number; work: Work }>

/**
 * A property's first evaluation here that ran a case of it, as its retire runs it again (protocol.ts firstEvaluationOf):
 * its work, and the CPU its first case spent then, cold (protocol.ts firstCaseCpuOf).
 */
type First = Readonly<{ work: Work; cold: number }>

/**
 * What a ready property's retire runs again here: its first evaluation here that ran a case, awaited until one has; or
 * never one, for a property whose cases run the repository's code in child processes (mutate/checkout.ts
 * runsInChildren). The run again measures what this process spent cold on the first case beyond what it spends warm,
 * and such a case spends its CPU in processes it starts anew, as cold on its last case as on its first, so running it
 * again starts them all once more to learn nothing: superstarter's worker boot, one case that builds a worker and
 * boots it in workerd, took 6.7 s and 8.4 s of its children's CPU, and its readying, the run again but for an import
 * of 2 ms, 6.3 s and 7.8 s more (/nvme/var/tmp/ws9-successor/starter/budgets/web-run-1617086145.json, 2026-12-25).
 */
type Again =
	| Readonly<{ kind: "awaited" }>
	| Readonly<{ kind: "first"; first: First }>
	| Readonly<{ kind: "never" }>

/**
 * A property as this worker readied it, until it retires: refused, every case of it here given that one result; or
 * ready, with what its retire runs again (Again). A refused property has no first, so its retire runs nothing again.
 */
type Here =
	| Extract<Readied, { kind: "refused" }>
	| (Extract<Readied, { kind: "ready" }> & Readonly<{ again: Again }>)

/**
 * A property just readied here with `needs`, as Here holds it: no first evaluation of it yet, and never one where its
 * cases run in child processes.
 */
const hereOf = (readied: Readied, needs: Needs): Here => {
	switch (readied.kind) {
		case "refused":
			return readied
		case "ready":
			return { ...readied, again: runsInChildren(needs) ? { kind: "never" } : { kind: "awaited" } }
	}
}

/**
 * What reaches the worker over the channel it was forked with: a message from its parent, to decode as the protocol
 * says, or the channel's end, its parent gone.
 */
type Inbound = Readonly<{ kind: "message"; payload: unknown }> | Readonly<{ kind: "disconnect" }>

/**
 * A message from its parent the worker's protocol does not read (protocol.ts ToWorker, RunsOrder first): the worker
 * fails with it, sending the parent why, where it once read it as its parent gone and ended clean, saying nothing.
 */
class UnreadOrder extends Schema.TaggedError<UnreadOrder, { readonly brand: unique symbol }>()(
	"UnreadOrder",
	{ message: Schema.String }
) {}

/**
 * What the worker does next, in the order the parent sent it: evaluate a unit, or retire a property whose search ended
 * (after every unit of it sent before), releasing the needs no other property readied here still uses.
 */
type Next = Readonly<{ kind: "unit"; unit: Unit }> | Readonly<{ kind: "retire"; property: string }>

/** What the worker was forked with, from its arguments. */
const Arguments = Schema.Tuple([
	Schema.String,
	Schema.FiniteFromString,
	Schema.FiniteFromString,
	Schema.Literals(["none", "calls", "blocks"])
])

/** Sends a message to the parent over the IPC channel the worker was forked with (runner/to-parent.ts). */
const send = (message: FromWorker): Effect.Effect<void> => Effect.sync(() => toParent(message))

/** Milliseconds in a second. */
const millisPerSecond = 1000

/** Milliseconds of a reading of CPU, its work (cpu.ts Cpu `work`, what a budget counts). */
const millisOf = (spent: NodeJS.CpuUsage): number => cpuOf(spent).work

const main = Effect.gen(function* () {
	const [root, index, workers] = yield* Schema.decodeUnknownEffect(Arguments)(
		Arr.drop(process.argv, 2)
	)
	guardChildren(childReader)
	guardRunnerOwn(inInfrastructure)
	guardCollecting(collectingNow)
	guardOpening(openingNow)
	const inbox = yield* Queue.unbounded<Inbound>()
	process.on("message", (payload: unknown) => {
		Queue.offerUnsafe(inbox, { kind: "message", payload })
	})
	process.on("disconnect", () => {
		Queue.offerUnsafe(inbox, { kind: "disconnect" })
	})
	/** A message from the parent decoded as `schema` says, or the worker's failure to read it (UnreadOrder). */
	const orderOf = <S extends Schema.Codec<unknown>>(
		schema: S,
		payload: unknown
	): Effect.Effect<Option.Option<S["Type"]>, UnreadOrder> =>
		Schema.decodeUnknownEffect(schema)(payload).pipe(
			Effect.mapBoth({
				onSuccess: Option.some,
				onFailure: (wrong) =>
					UnreadOrder.make({
						message: `the worker was sent a message its protocol does not read, ${Inspectable.toStringUnknown(payload, 0)}: ${wrong.message}`
					})
			})
		)
	/** The next message from the parent, decoded as `schema` says, or none once the channel has ended. */
	const nextOrder = <S extends Schema.Codec<unknown>>(
		schema: S
	): Effect.Effect<Option.Option<S["Type"]>, UnreadOrder> =>
		Effect.flatMap(Queue.take(inbox), (inbound) => {
			switch (inbound.kind) {
				case "disconnect":
					return Effect.succeedNone
				case "message":
					return orderOf(schema, inbound.payload)
			}
		})
	const config = yield* configOf(root)
	const scope = yield* Scope.Scope
	const platform = yield* Effect.context<NodeServices.NodeServices>()
	const closures = askedClosuresOf(root, serves(), (module) => send({ kind: "closure", module }))
	reportTo(toParent)
	const told = yield* nextOrder(RunsOrder)
	if (Option.isNone(told)) {
		return
	}
	helpersStated(told.value.helpers)
	const runValues = runValuesOf(told.value.values)
	const runner = providedOf({ index, workers }, closures.service).pipe(
		Context.merge(platform),
		Context.add(Scope.Scope, scope)
	)
	const services = config.services.pipe(
		Effect.provideContext(runner),
		Scope.provide(scope),
		asInfrastructure,
		Effect.map((built) => runner.pipe(Context.merge(built), Context.add(RunValues, runValues)))
	)
	const cache = yield* needCacheOf(services, needStallMillis)
	const stopped = stoppedOf()
	const perception = yield* perceptionOf
	const pending: Array<Next> = []
	let cut = false
	const holdings = holdingsOf()
	/**
	 * What the guard drained (runner/observe.ts guardDrain) as it crosses with an answer of `property`'s: each owner's
	 * reads since the last drain, and the keys of the needs the property holds here, whose reads so far it takes with
	 * its own.
	 */
	const drainedFor = (property: string): DrainedWire => {
		const { owned, by } = guardDrain()
		return { owned, by, holds: holdings.held(property) }
	}
	const work = Latch.makeUnsafe(false)

	const receive = Effect.gen(function* () {
		for (;;) {
			const received = yield* nextOrder(ToWorker)
			if (Option.isNone(received)) {
				return
			}
			const order = received.value
			switch (order.kind) {
				case "evaluate":
					for (const unit of order.units) {
						pending.push({ kind: "unit", unit })
					}
					work.openUnsafe()
					break
				case "revoke": {
					const revoked = new Set(order.units)
					const given = Arr.filter(
						pending,
						(next) => next.kind === "unit" && revoked.has(next.unit.unit)
					)
					const kept = Arr.filter(
						pending,
						(next) => next.kind !== "unit" || !revoked.has(next.unit.unit)
					)
					pending.length = 0
					for (const next of kept) {
						pending.push(next)
					}
					yield* send({
						kind: "revoked",
						units: Arr.flatMap(given, (next) => (next.kind === "unit" ? [next.unit.unit] : []))
					})
					break
				}
				case "closure":
					yield* closures.answered(order.module, order.answer)
					break
				case "retire":
					pending.push({ kind: "retire", property: order.property })
					work.openUnsafe()
					break
				case "cut":
					cut = true
					break
			}
		}
	})

	const here = new Map<string, Here>()

	/**
	 * A property readied here for `unit`, its module imported (the modules that import loads, `importedModules`, what the
	 * run's import budget bounds, runner/resolutions.ts modulesLoadedBy; and this process's own CPU in it, `importedCpu`,
	 * the observer's left out, information the run prints; what the import does past every key is the process's, every
	 * later property's here, never this one's alone, runner/observe.ts guardImporting), then the parent told the budget of
	 * the needs it opens now and those needs opened at once,
	 * before any case of it; its needs' keys are held for it until it retires, and what they say of its retire is held
	 * with it (hereOf).
	 */
	const ready = (
		label: string,
		unit: number
	): Effect.Effect<
		Readonly<{ readied: Here; imported: number; importedCpu: number; importedModules: number }>
	> =>
		Effect.gen(function* () {
			const before = ownCpu()
			const id = runOfLabel(label).id
			const [importing, loaded] = yield* Effect.acquireUseRelease(
				Effect.sync(() => guardImporting(true)),
				() => Effect.result(propertyAt(root, id)),
				() => Effect.sync(() => guardImporting(false))
			).pipe(Effect.timed)
			const imported = Duration.toMillis(importing)
			const importedCpu = ownCpu() - before
			const importedModules = Option.match(pointedOf(id), {
				onNone: () => 0,
				onSome: (pointed) =>
					modulesLoadedBy(
						process
							.getBuiltinModule("node:url")
							.pathToFileURL(process.getBuiltinModule("node:path").join(root, pointed.module)).href
					)
			})
			if (Result.isFailure(loaded)) {
				const refused: Here = {
					kind: "refused",
					result: lostResult(loaded.failure.message, {
						kind: "import",
						module: loaded.failure.path
					})
				}
				return { readied: refused, imported, importedCpu, importedModules }
			}
			holdings.readied(label, needKeysOf(loaded.success.needs))
			yield* send({
				kind: "opening",
				unit,
				budget: cache.budget(Rec.values(loaded.success.needs))
			})
			const opened = yield* readiedOf(loaded.success.ready).pipe(
				Effect.provideService(NeedCache, cache)
			)
			return {
				readied: hereOf(opened, loaded.success.needs),
				imported,
				importedCpu,
				importedModules
			}
		}).pipe(Effect.provideContext(platform))

	/**
	 * `given` run as the property `made` readied it, a series of its run's sample stopping before its next case once
	 * `sampling` says no, a late use of one of its cases reported by `report` (the case's place in the unit's batch).
	 */
	const doneFor = (
		made: Readied,
		given: Work,
		sampling: () => boolean,
		report: (at: number, printed: Printed) => void
	) =>
		doneOf(made, given, sampling).pipe(
			Effect.provideService(NeedCache, cache),
			Effect.provideService(Perception, perception),
			Effect.provideService(CallCounter, processCalls),
			Effect.provideService(Stopped, stopped),
			Effect.provideService(LateUses, {
				report: (order, printed) => {
					Option.map(
						Arr.findFirstIndex(given.kind === "cases" ? given.batch : [], (sent) => sent === order),
						(at) => report(at, printed)
					)
				}
			}),
			Effect.provideContext(platform)
		)

	/**
	 * `effect` inside `property`'s window (runner/observe.ts Guard): whatever the property does in it, past the runner's
	 * own work, is watched as the property's.
	 */
	const windowed = <A, E, R>(property: string, effect: Effect.Effect<A, E, R>) =>
		Effect.acquireUseRelease(
			Effect.sync(() => guardWindow({ kind: "open", property })),
			() => effect,
			() => Effect.sync(() => guardWindow({ kind: "closed" }))
		)

	/**
	 * A property's first evaluation here run again, warm, inside its window (so what it observes is the property's),
	 * its stopped cases drained in it: what its first case spent cold beyond what it spends now, and the run again's own
	 * cost. Its verdict is no one's (the first run's was its search's), so a late use of its cases goes unreported, and
	 * it runs whole whether or not its run's sample was cut, since what it measures is its case.
	 */
	const rerunOf = (property: string, readied: Readied, first: First): Effect.Effect<Rerun> =>
		windowed(
			property,
			Effect.gen(function* () {
				const cpu = process.cpuUsage()
				const children = childrenCpuNow()
				const [took, done] = yield* Effect.timed(
					doneFor(readied, first.work, uncut, () => undefined)
				)
				yield* stopped.drained
				return {
					warmUp: first.cold - firstCaseCpuOf(done),
					millis: Duration.toMillis(took),
					cpu: millisOf(process.cpuUsage(cpu)),
					children: childrenSince(children),
					backends: sessionsSpent(),
					drained: drainedFor(property)
				}
			})
		)

	/**
	 * Retires a property: no unit of it comes again, so its first evaluation here that ran a case, where one did, is run
	 * again warm, its stopped cases drained within it, the parent told what the run again found (protocol.ts Rerun) once
	 * nothing of the property runs here, with this worker's CPU so far, which holds the run again's, and then the needs
	 * only it held here released, which is the worker's own work,
	 * watched by the pool as the next unit it sends (a release that never ends loses that unit, saying the worker's last
	 * message was this retire's answer: pool.test.ts lostNamesItsLeg).
	 */
	const retire = (label: string) =>
		Effect.gen(function* () {
			const retiring = Option.fromUndefinedOr(here.get(label))
			here.delete(label)
			const rerun = yield* retiring.pipe(
				Option.flatMap((readied) =>
					readied.kind === "ready" && readied.again.kind === "first"
						? Option.some(rerunOf(label, readied, readied.again.first))
						: Option.none()
				),
				Effect.transposeOption
			)
			yield* Option.match(rerun, {
				onNone: () => Effect.void,
				onSome: (ran) =>
					send({
						kind: "retired",
						property: label,
						rerun: ran,
						total: millisOf(process.cpuUsage())
					})
			})
			yield* cache.release(holdings.retired(label))
		})

	/**
	 * A unit's work noted as its property's first evaluation here when its property is ready here and awaits one (Again),
	 * and this one ran a case of it: what the parent is told with its answer (FirstNoted), so the parent waits on a
	 * retire's answer exactly where the worker runs one. A property whose cases run in child processes awaits none, so
	 * no unit of it is noted.
	 */
	const noted = (property: string, made: Here, evaluation: Work, done: Done): FirstNoted => {
		if (made.kind === "refused" || made.again.kind !== "awaited" || ranOf(done).cases === 0) {
			return { kind: "unnoted" }
		}
		return Option.match(firstEvaluationOf(evaluation), {
			onNone: (): FirstNoted => ({ kind: "unnoted" }),
			onSome: (again): FirstNoted => {
				here.set(property, {
					...made,
					again: { kind: "first", first: { work: again, cold: firstCaseCpuOf(done) } }
				})
				return { kind: "noted", again }
			}
		})
	}

	/**
	 * The unit's property as this worker readied it, readying it first when it is new here: the parent is told when
	 * the readying starts, and how long it took.
	 */
	const readiedFor = (unit: Unit): Effect.Effect<Here> => {
		const first = workOf(unit.work)
		return Option.match(Option.fromUndefinedOr(here.get(first.property)), {
			onSome: Effect.succeed,
			onNone: () =>
				Effect.gen(function* () {
					yield* send({ kind: "readying", unit: unit.unit })
					const cpu = process.cpuUsage()
					const children = childrenCpuNow()
					const [took, made] = yield* Effect.timed(ready(first.property, unit.unit))
					const readied = made.readied
					here.set(first.property, readied)
					yield* send({
						kind: "readied",
						unit: unit.unit,
						millis: Duration.toMillis(took),
						imported: made.imported,
						importedCpu: made.importedCpu,
						importedModules: made.importedModules,
						cpu: millisOf(process.cpuUsage(cpu)),
						total: millisOf(process.cpuUsage()),
						children: childrenSince(children),
						backends: sessionsSpent(),
						drained: drainedFor(first.property)
					})
					return readied
				})
		})
	}

	/**
	 * A unit's work done here and given back: a series of its run's sample (protocol.ts sampledWork) that comes after
	 * the sample's cut is answered unsampled, outside any window, its property not readied for it and nothing measured
	 * for it; every other unit is evaluated in its property's window (evaluated).
	 */
	const evaluate = (unit: Unit) =>
		cut && sampledWork(unit.work)
			? send({
					kind: "done",
					unit: unit.unit,
					cpu: millisOf(process.cpuUsage()),
					answer: { kind: "unsampled" }
				})
			: windowed(workOf(unit.work).property, evaluated(unit))

	/**
	 * A unit evaluated, inside its property's window, its readying among it: whatever the property does past the
	 * runner's own work, from its readying to its last case here and its stopped cases' cleanups, is watched as the
	 * property's, but what its module's import does, the process's, and what its needs' opens do, each need's
	 * (runner/observe.ts ActOwner); one cut while it runs stops before its next case. The unit is answered before its
	 * stopped cases' cleanups are drained, the answer saying whether one runs still, and the parent is told once they
	 * have ended with what they read: a verdict waits on no cleanup, which may never end (pool.ts Draining).
	 */
	const evaluated = (unit: Unit) =>
		Effect.gen(function* () {
			const property = workOf(unit.work).property
			const made = yield* readiedFor(unit)
			yield* send({ kind: "started", unit: unit.unit })
			const children = childrenCpuNow()
			const done = yield* doneFor(
				made,
				unit.work,
				() => !cut,
				(at, printed) => toParent({ kind: "misused", unit: unit.unit, at, printed })
			)
			const first = noted(property, made, unit.work, done)
			const draining = stopped.holding()
			yield* send({
				kind: "done",
				unit: unit.unit,
				cpu: millisOf(process.cpuUsage()),
				answer: {
					kind: "ran",
					done,
					first,
					draining,
					children: childrenSince(children),
					backends: sessionsSpent(),
					drained: drainedFor(property)
				}
			})
			yield* stopped.drained
			if (draining) {
				yield* send({
					kind: "drained",
					cpu: millisOf(process.cpuUsage()),
					drained: drainedFor(property)
				})
			}
		})

	const evaluating = Effect.gen(function* () {
		for (;;) {
			const next = pending.shift()
			if (next === undefined) {
				work.closeUnsafe()
				yield* work.await
				continue
			}
			switch (next.kind) {
				case "unit":
					yield* evaluate(next.unit)
					break
				case "retire":
					yield* retire(next.property)
					break
			}
		}
	})

	yield* send({
		kind: "ready",
		cpu: millisOf(process.cpuUsage()),
		millis: process.uptime() * millisPerSecond
	})
	yield* Effect.raceFirst(receive, evaluating)
	yield* stopped.drained
})

/**
 * The worker run, its failure told to the parent inside its scope, before any finalizer of it runs (its services
 * released, its needs closed, its helpers ended), so a finalizer that hangs or fails never holds or hides why it failed.
 */
const run = main.pipe(
	Effect.tapCause((cause) => send({ kind: "failed", message: String(cause) })),
	Effect.scoped,
	Effect.ensuring(Effect.sync(() => process.disconnect?.()))
)

NodeRuntime.runMain(run.pipe(Effect.provide(NodeServices.layer)))
