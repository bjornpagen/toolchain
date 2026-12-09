import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import {
	Array as Arr,
	Context,
	Duration,
	Effect,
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
import { collectingNow } from "#runner/collected.ts"
import { asInfrastructure, inInfrastructure } from "#runner/infrastructure.ts"
import { needStallMillis } from "#runner/limits.ts"
import { configOf, pointedOf, propertyAt } from "#runner/load.ts"
import {
	guardChildren,
	guardCollecting,
	guardDrain,
	guardRunnerOwn,
	guardWindow
} from "#runner/observe.ts"
import { Perception, perceptionOf } from "#runner/perceive.ts"
import {
	type Done,
	FromWorker,
	firstCaseCpuOf,
	firstEvaluationOf,
	lostOtherwise,
	lostResult,
	type Printed,
	type Rerun,
	sampledWork,
	ToWorker,
	unsampled,
	type Work,
	workOf
} from "#runner/protocol.ts"
import { modulesLoadedBy } from "#runner/resolutions.ts"
import { runValuesOf } from "#runner/runs.ts"
import { uncut } from "#runner/series.ts"
import { providedOf, RunValues } from "#runner/services.ts"
import { runOfLabel } from "#runner/stack.ts"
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
 * need did not open) gives every case of it here that one outcome. When the parent retires a property (its search
 * ended), after the units of it sent before, the worker runs the first evaluation it ran of it again, warm, and tells
 * the parent what its first case spent cold beyond what it spends warm (protocol.ts Rerun), then releases the needs no
 * other property readied here uses. Its coverage started in the mode it was forked for, before it loaded any module
 * (runner/coverage-entry.ts), and every check it runs counts calls under its counter (calls.ts CallCounter).
 *
 *   node runner/worker-entry.ts <package root> <index> <workers> <none | calls | blocks>
 */

/** One unit the parent sent: its id, and the batch it evaluates. */
type Unit = Readonly<{ unit: number; work: Work }>

/**
 * A property's first evaluation here, as its retire runs it again (protocol.ts firstEvaluationOf): the unit it was of,
 * its work, the property as readied here, and the CPU its first case spent then, cold (protocol.ts firstCaseCpuOf).
 */
type First = Readonly<{ unit: number; work: Work; readied: Readied; cold: number }>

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

/** Sends a message to the parent over the IPC channel the worker was forked with, now. */
const sendNow = (message: FromWorker): void => {
	process.send?.(message)
}

/** Sends a message to the parent over the IPC channel the worker was forked with. */
const send = (message: FromWorker): Effect.Effect<void> => Effect.sync(() => sendNow(message))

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
	const config = yield* configOf(root)
	const scope = yield* Scope.Scope
	const platform = yield* Effect.context<NodeServices.NodeServices>()
	const closures = askedClosuresOf(root, (module) => send({ kind: "closure", module }))
	reportTo(sendNow)
	const runner = providedOf({ index, workers }, closures.service).pipe(
		Context.merge(platform),
		Context.add(Scope.Scope, scope)
	)
	let runs = runValuesOf([])
	const runValues: Context.Service.Shape<typeof RunValues> = {
		encoded: (key) => Effect.suspend(() => runs.encoded(key))
	}
	const services = yield* config.services.pipe(
		Effect.provideContext(runner),
		Scope.provide(scope),
		asInfrastructure,
		Effect.map((built) => runner.pipe(Context.merge(built), Context.add(RunValues, runValues))),
		Effect.cached
	)
	const cache = needCacheOf(services, needStallMillis)
	const stopped = stoppedOf()
	const perception = yield* perceptionOf
	const pending: Array<Next> = []
	let cut = false
	const holdings = holdingsOf()
	const work = Latch.makeUnsafe(false)
	const inbox = yield* Queue.unbounded<unknown>()
	process.on("message", (message: unknown) => {
		Queue.offerUnsafe(inbox, message)
	})
	process.on("disconnect", () => {
		Queue.offerUnsafe(inbox, { kind: "disconnect" })
	})
	const decode = Schema.decodeUnknownOption(ToWorker)

	const receive = Effect.gen(function* () {
		for (;;) {
			const message = yield* Queue.take(inbox)
			const decoded = decode(message)
			if (Option.isNone(decoded)) {
				return
			}
			const order = decoded.value
			switch (order.kind) {
				case "runs":
					runs = runValuesOf(order.values)
					helpersStated(order.helpers)
					break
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

	const readied = new Map<string, Readied>()
	const firsts = new Map<string, First>()

	/**
	 * A property readied here for `unit`, its module imported (the modules that import loads, `importedModules`, what the
	 * run's import budget bounds, runner/resolutions.ts modulesLoadedBy; and this process's own CPU in it, `importedCpu`,
	 * the observer's left out, information the run prints), then the parent told the budget of the needs it opens now and those needs opened at once,
	 * before any case of it; its needs' keys are held for it until it retires.
	 */
	const ready = (
		label: string,
		unit: number
	): Effect.Effect<
		Readonly<{ readied: Readied; imported: number; importedCpu: number; importedModules: number }>
	> =>
		Effect.gen(function* () {
			const before = ownCpu()
			const id = runOfLabel(label).id
			const [importing, loaded] = yield* propertyAt(root, id).pipe(Effect.result, Effect.timed)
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
				const refused: Readied = {
					kind: "refused",
					result: lostResult(loaded.failure.message, lostOtherwise)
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
			return { readied: opened, imported, importedCpu, importedModules }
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
	 * A property's first evaluation here run again, warm, inside its unit's window (so what it observes is the
	 * property's): what its first case spent cold beyond what it spends now, and the run again's own cost. Its verdict
	 * is no one's (the first run's was its search's), so a late use of its cases goes unreported, and it runs whole
	 * whether or not its run's sample was cut, since what it measures is its case.
	 */
	const rerunOf = (first: First): Effect.Effect<Rerun> =>
		Effect.acquireUseRelease(
			Effect.sync(() => guardWindow({ kind: "open", unit: first.unit })),
			() =>
				Effect.gen(function* () {
					const cpu = process.cpuUsage()
					const children = childrenCpuNow()
					const [took, done] = yield* Effect.timed(
						doneFor(first.readied, first.work, uncut, () => undefined)
					)
					return {
						warmUp: first.cold - firstCaseCpuOf(done),
						millis: Duration.toMillis(took),
						cpu: millisOf(process.cpuUsage(cpu)),
						children: childrenSince(children),
						backends: sessionsSpent(),
						drained: guardDrain()
					}
				}),
			() => Effect.sync(() => guardWindow({ kind: "closed" }))
		)

	/**
	 * Retires a property: no unit of it comes again, so its first evaluation here, where it ran a case of it, is run again
	 * warm and the parent told what it found (protocol.ts Rerun), and the needs only it held here are released.
	 */
	const retire = (label: string) =>
		Effect.gen(function* () {
			yield* Option.match(Option.fromUndefinedOr(firsts.get(label)), {
				onNone: () => Effect.void,
				onSome: (first) =>
					Effect.flatMap(rerunOf(first), (rerun) =>
						send({ kind: "retired", property: label, rerun })
					)
			})
			readied.delete(label)
			firsts.delete(label)
			yield* cache.release(holdings.retired(label))
		})

	/** Notes a unit's work as its property's first evaluation here, when it is the first that ran a case of it. */
	const noteFirst = (unit: Unit, made: Readied, done: Done) => {
		const property = workOf(unit.work).property
		if (!firsts.has(property)) {
			Option.map(firstEvaluationOf(unit.work), (again) =>
				firsts.set(property, {
					unit: unit.unit,
					work: again,
					readied: made,
					cold: firstCaseCpuOf(done)
				})
			)
		}
	}

	/**
	 * The unit's property as this worker readied it, readying it first when it is new here: the parent is told when
	 * the readying starts, and how long it took.
	 */
	const readiedFor = (unit: Unit): Effect.Effect<Readied> => {
		const first = workOf(unit.work)
		return Option.match(Option.fromUndefinedOr(readied.get(first.property)), {
			onSome: Effect.succeed,
			onNone: () =>
				Effect.gen(function* () {
					yield* send({ kind: "readying", unit: unit.unit })
					const cpu = process.cpuUsage()
					const children = childrenCpuNow()
					const [took, made] = yield* Effect.timed(ready(first.property, unit.unit))
					readied.set(first.property, made.readied)
					yield* send({
						kind: "readied",
						unit: unit.unit,
						millis: Duration.toMillis(took),
						imported: made.imported,
						importedCpu: made.importedCpu,
						importedModules: made.importedModules,
						cpu: millisOf(process.cpuUsage(cpu)),
						children: childrenSince(children),
						backends: sessionsSpent(),
						drained: guardDrain()
					})
					return made.readied
				})
		})
	}

	/**
	 * Evaluates a unit inside its property's window (runner/observe.ts Guard), its readying among it: whatever the
	 * property does past the runner's own work, from its module's import to its last case here, is watched.
	 */
	const evaluate = (unit: Unit) =>
		Effect.acquireUseRelease(
			Effect.sync(() => guardWindow({ kind: "open", unit: unit.unit })),
			() => evaluated(unit),
			() => Effect.sync(() => guardWindow({ kind: "closed" }))
		)

	/**
	 * A unit's work done here and given back: a series of its run's sample (protocol.ts sampledWork) that comes after
	 * the sample's cut is answered unstarted (protocol.ts unsampled), its property not readied for it, and one cut while
	 * it runs stops before its next case; every other unit runs as its work says.
	 */
	const evaluated = (unit: Unit) =>
		Effect.gen(function* () {
			if (cut && sampledWork(unit.work)) {
				return yield* send({
					kind: "done",
					unit: unit.unit,
					done: unsampled,
					cpu: millisOf(process.cpuUsage()),
					children: childrenSince(childrenCpuNow()),
					backends: sessionsSpent(),
					drained: guardDrain()
				})
			}
			const made = yield* readiedFor(unit)
			yield* send({ kind: "started", unit: unit.unit })
			const children = childrenCpuNow()
			const done = yield* doneFor(
				made,
				unit.work,
				() => !cut,
				(at, printed) => sendNow({ kind: "misused", unit: unit.unit, at, printed })
			)
			noteFirst(unit, made, done)
			yield* send({
				kind: "done",
				unit: unit.unit,
				done,
				cpu: millisOf(process.cpuUsage()),
				children: childrenSince(children),
				backends: sessionsSpent(),
				drained: guardDrain()
			})
		})

	const evaluating = Effect.gen(function* () {
		for (;;) {
			const next = pending.shift()
			if (next === undefined) {
				work.closeUnsafe()
				yield* work.await
				continue
			}
			yield* stopped.drained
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
})

NodeRuntime.runMain(
	Effect.scoped(main).pipe(
		Effect.catchCause((cause) => send({ kind: "failed", message: String(cause) })),
		Effect.ensuring(Effect.sync(() => process.disconnect?.())),
		Effect.provide(NodeServices.layer)
	)
)
