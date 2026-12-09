import type { NodeServices } from "@effect/platform-node/NodeServices"
import { regex } from "arkregex"
import {
	Array as Arr,
	Config,
	Console,
	Context,
	Effect,
	type FileSystem,
	Layer,
	Option,
	Order,
	type Path,
	Random,
	Schema,
	SchemaGetter,
	Scope,
	String as Str
} from "effect"
import type { CoverageMode } from "#coverage.ts"
import { cpuOf } from "#cpu.ts"
import type { Oracle } from "#explore.ts"
import { failureText } from "#failure.ts"
import { stopwatch } from "#live.ts"
import { type PropertyId, type PropertyKind, runNeedsOf } from "#property.ts"
import { PgCluster, type PgClusterShape } from "#resources/cluster.ts"
import { collect, declaresTemplate } from "#resources/collect.ts"
import { Resources } from "#resources/layer.ts"
import { searchedAlone } from "#runner/alone.ts"
import { sharedStore } from "#runner/compile-cache.ts"
import { type RunnerConfig, SMALL_STACK } from "#runner/config.ts"
import { workerEnvironmentOf } from "#runner/environment.ts"
import { needStallMillis, runnerLimits } from "#runner/limits.ts"
import {
	configOf,
	type Discovered,
	discover,
	LoadFailed,
	matchedBy,
	type Pointed,
	pointedOf
} from "#runner/load.ts"
import { observationText } from "#runner/observe.ts"
import {
	type Observed,
	type PoolFailed,
	type PoolSpec,
	placesOf,
	placesShared,
	poolOf,
	type WorkerRun
} from "#runner/pool.ts"
import { type Reach, type Verdict, verdictPassed } from "#runner/protocol.ts"
import { bestSoFarLineOf, failureLines, lineOf } from "#runner/report.ts"
import { openedRuns } from "#runner/runs.ts"
import { labelOf, type RunLabel, runOfLabel, type Stack } from "#runner/stack.ts"
import { type RunUsage, type Timeline, timelineText } from "#runner/usage.ts"
import { runWorkers, widthOf } from "#workers.ts"

/**
 * A run of a package's properties on the pool, as every command reads it: which properties, by identity or module, at
 * what reach and on what run seed; and what each property's search concluded. `toolchain-test run` prints it; a
 * command that caches verdicts reads the same results.
 */

/**
 * One property's run: its identity and the stack it ran on (runner/stack.ts labelOf names both, `<id>` or
 * `<id>@small-stack`), its module, its kind, its oracle, its verdict, its timeline (runner/usage.ts Timeline: its time
 * queued, on the workers, its CPU and its chain, its own and never its place in the run), and what it observed past its
 * verdict's key as its pools saw it (runner/pool.ts Observed): whether its verdict depends on something its key does
 * not hold, and what the property itself does.
 */
type PropertyRun = Readonly<{
	id: PropertyId
	stack: Stack
	module: string
	kind: PropertyKind
	oracle: Oracle
	verdict: Verdict
	timeline: Timeline
	observed: Observed
}>

/**
 * A whole run: each property's run in discovery order, the run's wall time, each worker's place's run, every pool's
 * (runner/pool.ts WorkerRun: the cases finished there, the test modules the worker there holds), and what the run cost
 * in CPU, the parent's and each worker process's (runner/usage.ts).
 */
export type RunOutcome = Readonly<{
	properties: ReadonlyArray<PropertyRun>
	millis: number
	workers: ReadonlyArray<WorkerRun>
	usage: RunUsage
}>

/** The outcome of a run of no search: every property it was asked for answered before it (a cached run's). */
export const emptyOutcome: RunOutcome = {
	properties: [],
	millis: 0,
	workers: [],
	usage: { parent: 0, runNeeds: 0, pooled: 0, properties: [], workers: [], children: "stated" }
}

/**
 * Whether a property's run answers for its key and its trace: its search passed (protocol.ts verdictPassed), and no
 * worker that ran it had observed past both by then (runner/observe.ts), so its verdict depends on nothing they do not
 * hold.
 */
export const answersForItsKey = (ran: PropertyRun): boolean =>
	verdictPassed(ran.verdict) && Option.isNone(ran.observed.unclean)

/**
 * What a property is known to do past its key (runner/observe.ts), as its last run did in windows of its own: nothing
 * (`clean`); keyable reads of its process alone (`reading`: a fixture, a prelude, a catalog), or through a child it
 * starts too (`spawning`: a compiler's sources and libraries, thousands of files), each of which every later trace of
 * its worker takes; or an act no key holds (`observing`), which leaves its worker unclean. Each takes workers of its own
 * kind (Workers), so a reader's reads reach no clean property's trace, a child's sources no mere reader's, and an
 * observer leaves no reader's worker unclean.
 */
export type Conduct = "clean" | "reading" | "spawning" | "observing"

/**
 * A property a keyed run runs (runner/affected.ts runKeyingAt), as its key's weighing gives it: its identity, the seed
 * of its rotating stream, derived from its verdict key or TEST_SEED's, and what it is known to do past its key
 * (Conduct: its workers are its conduct's kind).
 */
export type Due = Readonly<{ id: PropertyId; seed: Seed; conduct: Conduct }>

/**
 * Which properties a run runs, each with its seed and conduct: those the arguments `selected` name (every one when
 * they name none; each a module path or a directory of them, a prefix of a module's path, or a property identity,
 * `<module>#<export>`, which names a family's every member too), each on the run's one `seed` and clean, as an unkeyed
 * run runs them; or a keyed run's `due`, each on its own.
 */
type RunProperties =
	| Readonly<{ kind: "selected"; selected: ReadonlyArray<string>; seed: Seed }>
	| Readonly<{ kind: "due"; due: Arr.NonEmptyReadonlyArray<Due> }>

/** What to run: the package root, the reach (every phase, or the witnesses alone), its properties (RunProperties). */
type RunRequest = Readonly<{ root: string; reach: Reach; properties: RunProperties }>

/** A discovered property as a run runs it: on its seed, in workers of its conduct's kind. */
type Ran = Readonly<{ found: Discovered; seed: Seed; conduct: Conduct }>

/** The arguments that load `properties` (loadPackage): the selected, or each due property's identity. */
const argumentsOf = (properties: RunProperties): ReadonlyArray<string> =>
	properties.kind === "selected" ? properties.selected : Arr.map(properties.due, (one) => one.id)

/**
 * The `discovered` properties `properties` loaded, each as it runs (Ran): a selected one on the run's seed, clean; a
 * due one on its own seed and conduct, found by its identity once; one the due no longer names runs nowhere.
 */
const ransOf = (
	properties: RunProperties,
	discovered: ReadonlyArray<Discovered>
): ReadonlyArray<Ran> => {
	if (properties.kind === "selected") {
		return Arr.map(discovered, (found): Ran => ({ found, seed: properties.seed, conduct: "clean" }))
	}
	const due = new Map(Arr.map(properties.due, (one) => [one.id, one] as const))
	return Arr.getSomes(
		Arr.map(discovered, (found) =>
			Option.map(Option.fromUndefinedOr(due.get(found.id)), (one): Ran => ({
				found,
				seed: one.seed,
				conduct: one.conduct
			}))
		)
	)
}

/** The worker's entry module, beside this one (runner/worker-entry.ts, which runs runner/worker.ts). */
export const WORKER_ENTRY = `${import.meta.dirname}/worker-entry.ts`

/**
 * Which workers a run's cases go to: its stack, the mode their coverage starts in before they load any module (its
 * property's, coverage.ts CoverageMode), so only a guided property's workers pay for counting blocks and only a
 * property that counts calls runs where they are counted, and what its properties are known to
 * do past their keys (Conduct), so a worker an observer makes unclean runs no property whose verdict could be kept, and
 * a reader's reads join no clean property's trace.
 */
type Workers = readonly [stack: Stack, coverage: CoverageMode, conduct: Conduct]

/** The workers a property's run on `stack` takes its cases to, `conduct` what it is known to do past its key. */
const workersOf = (stack: Stack, found: Discovered, conduct: Conduct): Workers => [
	stack,
	found.property.coverage,
	conduct
]

/** A kind of workers as a key. */
const labelOfWorkers = ([stack, coverage, conduct]: Workers): string =>
	`${stack}/${coverage}/${conduct}`

/**
 * A property's run as runPackage plans it: its place in discovery order, the property, the stack it runs on, and the
 * workers its cases go to (Workers), its conduct asked once.
 */
type Planned = Readonly<{
	index: number
	found: Discovered
	seed: Seed
	stack: Stack
	workers: Workers
}>

/** A kind of workers and the runs whose cases go to it, in discovery order: one pool's runs. */
type Kind = Readonly<{ workers: Workers; runs: Arr.NonEmptyReadonlyArray<Planned> }>

/**
 * The planned runs by the workers they take, in one pass: each kind's runs in discovery order, the kinds in the order
 * their first runs are discovered.
 */
const kindsOf = (planned: Arr.NonEmptyReadonlyArray<Planned>): Arr.NonEmptyReadonlyArray<Kind> => {
	const [first, ...rest] = planned
	const firstRuns: Arr.NonEmptyArray<Planned> = [first]
	const kinds: Arr.NonEmptyArray<Kind> = [{ workers: first.workers, runs: firstRuns }]
	const runsBy = new Map([[labelOfWorkers(first.workers), firstRuns]])
	for (const run of rest) {
		const key = labelOfWorkers(run.workers)
		const runs = runsBy.get(key)
		if (runs === undefined) {
			const opened: Arr.NonEmptyArray<Planned> = [run]
			runsBy.set(key, opened)
			kinds.push({ workers: run.workers, runs: opened })
		} else {
			runs.push(run)
		}
	}
	return kinds
}

/**
 * A pool's spec but its places, in the package at `root` under its config: workers on `stack` serving `coverage`,
 * given the run needs' values `runs`, under the stack's flags; a run's pool of each kind of workers (runPackage) and a
 * token's pool of one worker (replayToken) alike.
 */
const poolSpecOf = (
	root: string,
	config: RunnerConfig,
	runs: PoolSpec["runs"],
	stack: Stack,
	coverage: CoverageMode
): Omit<PoolSpec, "places"> => ({
	entry: WORKER_ENTRY,
	root,
	cwd: root,
	env: workerEnvironmentOf(config.environment, process.env),
	compile: sharedStore,
	execArgv: flagsOf(stack),
	served: Option.none(),
	coverage,
	runs,
	stall: needStallMillis,
	bounding: "summed"
})

/** The flags a stack's workers run under: this process's, and the small stack's on top for the small stack. */
const flagsOf = (stack: Stack): ReadonlyArray<string> => {
	switch (stack) {
		case "default":
			return process.execArgv
		case "small":
			return [...process.execArgv, SMALL_STACK]
	}
}

/**
 * An argument of a command, as it names properties: a module path or a directory of them, naming every property of
 * each module whose path it begins (`modules`); or a property identity (`<module>#<export>`, load.ts pointedOf), naming
 * its export's property and a family's every member (`identity`).
 */
type Argument =
	| Readonly<{ kind: "modules"; text: string }>
	| Readonly<{ kind: "identity"; text: string; pointed: Pointed }>

/** An argument as it names properties: an identity when it is one, else a module or a directory of them. */
const argumentOf = (text: string): Argument =>
	Option.match(pointedOf(text), {
		onNone: (): Argument => ({ kind: "modules", text }),
		onSome: (pointed): Argument => ({ kind: "identity", text, pointed })
	})

/** Whether an argument reaches a module: a module or directory each module its path begins, an identity its module. */
const reaches = (argument: Argument, module: string): boolean =>
	argument.kind === "modules"
		? Str.startsWith(argument.text)(module)
		: module === argument.pointed.module

/** Whether an argument names a property: every property of a module it reaches, or the one its identity names. */
const names = (argument: Argument, found: Discovered): boolean =>
	argument.kind === "modules"
		? reaches(argument, found.module)
		: found.id === argument.text || Str.startsWith(`${argument.text}/`)(found.id)

/** The export an identity names, and a family's key after it: the identity past its module. */
const exportOf = (pointed: Pointed): string =>
	Option.match(pointed.key, {
		onNone: () => pointed.name,
		onSome: (key) => `${pointed.name}/${key}`
	})

/**
 * Why `argument` names none of the `discovered` properties of the modules it reaches among the `included`: no included
 * module is one it reaches, or the modules it reaches export none it names; none when it names one.
 */
const unnamedOf = (
	argument: Argument,
	included: ReadonlyArray<string>,
	discovered: ReadonlyArray<Discovered>
): Option.Option<string> =>
	Arr.some(discovered, (found) => names(argument, found))
		? Option.none()
		: Option.some(
				!Arr.some(included, (module) => reaches(argument, module))
					? `${argument.text} is not in the runner config's include`
					: argument.kind === "modules"
						? `${argument.text} exports no property`
						: `${argument.pointed.module} exports no property ${exportOf(argument.pointed)}`
			)

/**
 * The properties `named` names among the `included` test modules under `root`, in discovery order: only the modules an
 * argument reaches are imported. An argument that names none fails the load, naming it and why, so a run of a module
 * left out of the include, or of a property its module does not export, is refused, never a pass of no property.
 */
const namedIn = (
	root: string,
	included: ReadonlyArray<string>,
	named: Arr.NonEmptyReadonlyArray<Argument>
): Effect.Effect<ReadonlyArray<Discovered>, LoadFailed, Path.Path> =>
	Effect.gen(function* () {
		const loaded = yield* discover(
			root,
			Arr.filter(included, (module) => Arr.some(named, (argument) => reaches(argument, module)))
		)
		const unnamed = Arr.flatMap(named, (argument) =>
			unnamedOf(argument, included, loaded).pipe(
				Option.map((why) => ({ argument, why })),
				Option.toArray
			)
		)
		if (Arr.isReadonlyArrayNonEmpty(unnamed)) {
			return yield* LoadFailed.make({
				path: Arr.join(
					Arr.map(unnamed, ({ argument }) => argument.text),
					" "
				),
				message: `no property is named by ${Arr.join(
					Arr.map(unnamed, ({ why }) => why),
					"; "
				)}`
			})
		}
		return Arr.filter(loaded, (found) => Arr.some(named, (argument) => names(argument, found)))
	})

/**
 * A package as a command loads it: its runner config, the properties the arguments name, in discovery order, one at
 * least, and the one stack each runs on: the small stack for a module its config's smallStack names, the default for
 * every other.
 */
type Loaded = Readonly<{
	config: RunnerConfig
	discovered: Arr.NonEmptyReadonlyArray<Discovered>
	stackOf: (found: Discovered) => Stack
}>

/**
 * Loads a package's runner config and the properties `selected` names (every property when it names none): only the
 * test modules an argument reaches are imported, and an argument that names no property fails the load (namedIn). A
 * load of no property fails too, whatever the config includes: every command answers for the properties it loads, so a
 * run, a gate or a census of none would verify nothing and exit as if it had (the false green of edullm's gate,
 * 2026-11-24, whose run executed no test and passed).
 */
export const loadPackage = (
	root: string,
	selected: ReadonlyArray<string>
): Effect.Effect<Loaded, LoadFailed, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const config = yield* configOf(root)
		const modules = yield* matchedBy(root, config.include)
		const smallModules = yield* matchedBy(root, config.smallStack)
		const small = new Set(smallModules)
		const named = Arr.map(selected, argumentOf)
		const discovered = yield* Arr.isReadonlyArrayNonEmpty(named)
			? namedIn(root, modules, named)
			: discover(root, modules)
		if (!Arr.isReadonlyArrayNonEmpty(discovered)) {
			return yield* LoadFailed.make({
				path: `${root}/test.config.ts`,
				message:
					"the runner config's include holds no property, so a run of it would verify nothing: a load of no property is refused"
			})
		}
		return {
			config,
			stackOf: (found) => (small.has(found.module) ? "small" : "default"),
			discovered
		}
	})

/**
 * The cluster a run's collections read (collectedAround), built once in this process for the enclosing scope, with the
 * repository's services built here as worker 0 of 1 (resources/layer.ts Resources.layer: its PgCluster): none where the
 * repository provides no cluster, or where its services fail to build, which it says on stderr. Its first read of the
 * members that run holds the family (resources/cluster.ts PgClusterShape running), so the family stays held by this
 * process from the collection before the run to the end of the collection after it.
 */
const collectorOf = (
	config: RunnerConfig,
	root: string
): Effect.Effect<Option.Option<PgClusterShape>, never, NodeServices | Scope.Scope> =>
	Resources.layer({ config, root, worker: { index: 0, workers: 1 } }).pipe(
		Layer.build,
		Effect.map((built) => Context.getOption(built, PgCluster)),
		Effect.catchCause((cause) =>
			Effect.as(
				Console.error(
					`toolchain-test: the cluster's services did not build, so it is collected neither before the run nor after it (its stale clones and templates stay): ${failureText(cause)}`
				),
				Option.none()
			)
		)
	)

/**
 * One collection of `cluster` `when` the run (`before` it or `after` it): every clone of an ended worker and every
 * template no existing checkout claims is dropped (resources/collect.ts collect), so what killed runs and removed
 * checkouts left on the cluster is gone before the run clones again, and a clone whose drop the server refused when
 * its case ended (a session still in it past the drop's wait, an autovacuum worker's under load) goes with the run that
 * made it, never left to the next. A collection that fails says so on stderr and the run goes on: its properties'
 * needs open, or fail, as they would.
 */
const collectedBy = (
	cluster: PgClusterShape,
	when: "before" | "after"
): Effect.Effect<void, never, NodeServices> =>
	collect.pipe(
		Effect.provideService(PgCluster, cluster),
		Effect.asVoid,
		Effect.catchCause((cause) =>
			Console.error(
				`toolchain-test: the cluster was not collected ${when} the run (its stale clones and templates stay): ${failureText(cause)}`
			)
		)
	)

/**
 * `effect`, a run whose properties declare database templates, between two collections of the cluster (collectedBy):
 * one before it, and one once it has ended, however it ends, its pools closed and every worker gone; both of one
 * cluster (collectorOf), whose hold of the family, taken by the first, lasts until the second has ended, so the end of
 * the run's last worker, whose hold was the last other, stops no member under the collection after it (21 gate runs
 * of grizzle's, 2026-12: "the cluster was not collected", its member 0 gone mid-read, "server closed the connection
 * unexpectedly"). A run that declares no template (`declares` false: resources/collect.ts declaresTemplate) builds no
 * service and collects nothing, nor does one whose repository provides no cluster.
 */
export const collectedAround =
	(config: RunnerConfig, root: string, declares: boolean) =>
	<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R | NodeServices> =>
		declares
			? Effect.scopedWith((scope) =>
					collectorOf(config, root).pipe(
						Scope.provide(scope),
						Effect.flatMap(
							Option.match({
								onNone: () => effect,
								onSome: (cluster) =>
									Effect.andThen(
										collectedBy(cluster, "before"),
										Effect.ensuring(effect, collectedBy(cluster, "after"))
									)
							})
						)
					)
				)
			: effect

/** A run seed: a 32-bit word, the seed space a search's rotating stream is drawn from (random.ts rotatingSeed). */
export const Seed = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0xffff_ffff })).pipe(
	Schema.brand("Seed")
)

export type Seed = typeof Seed.Type

/**
 * A run seed as a person writes it, decimal or hexadecimal after `0x`, decoded into the seed it names; a decimal past
 * 32 bits (4294967296 to 9999999999) is refused, as a text outside the grammar is, never read as another seed.
 */
const SeedText = Schema.String.check(
	Schema.isPattern(regex("^(0x[0-9a-fA-F]{1,8}|[0-9]{1,10})$"))
).pipe(
	Schema.decodeTo(Seed, { decode: SchemaGetter.transform(Number), encode: SchemaGetter.String() })
)

/** TEST_SEED's seed, which reproduces a run, when it names one. */
export const givenSeed: Effect.Effect<
	Option.Option<Seed>,
	Config.ConfigError | Schema.SchemaError
> = Config.String("TEST_SEED").pipe(
	Config.option,
	Effect.flatMap((given) =>
		given.pipe(Option.map(Schema.decodeEffect(SeedText)), Effect.transposeOption)
	)
)

/** A run seed drawn fresh, for a run whose seeds no key derives and TEST_SEED names none. */
export const drawnSeed: Effect.Effect<Seed> = Random.nextIntBetween(0, 0xffff_ffff).pipe(
	Effect.map((drawn) => Seed.make(drawn))
)

/**
 * Runs a package's properties on the pool, every property's search at once, its cases spread over every worker, and
 * prints each property's verdict line the moment its search ends (a failure's case, failure and replay token under it,
 * the token judged alone in a fresh process first, runner/alone.ts searchedAlone), with its timeline (runner/usage.ts
 * Timeline), so a run's first failure shows when it lands, never only once the run ends:
 * loads the package's runner config and the test modules the request names, opens once, here, the run needs their
 * needs read (runner/runs.ts), forks the pool (a worker for every two
 * cores, and never more workers than the run has properties, runWorkers, so a run opens no connection it has no work
 * for, under this process's flags, the hardened flags and the config's conditions among them), and gives each
 * property's verdict. The pool is closed before it returns, every worker ended and what its needs held released (a
 * a template's clone, an owner's session), so nothing the caller runs next runs beside idle workers that still hold them.
 */
export const runPackage = (
	request: RunRequest
): Effect.Effect<RunOutcome, LoadFailed | PoolFailed, NodeServices> =>
	Effect.gen(function* () {
		const runTimed = yield* stopwatch
		const { config, discovered, stackOf } = yield* loadPackage(
			request.root,
			argumentsOf(request.properties)
		)
		const rans = ransOf(request.properties, discovered)
		if (!Arr.isReadonlyArrayNonEmpty(rans)) {
			return emptyOutcome
		}
		const declares = Arr.some(rans, ({ found }) => declaresTemplate(found.property.needs))
		return yield* Effect.gen(function* () {
			const opening = yield* Effect.sync(() => process.cpuUsage())
			const values = yield* openedRuns(
				runNeedsOf(Arr.map(rans, ({ found }) => found.property.needs)),
				request.root,
				needStallMillis
			)
			const opened = yield* Effect.sync(() => process.cpuUsage(opening))
			const kinds = kindsOf(
				Arr.map(rans, ({ found, seed, conduct }, index): Planned => {
					const stack = stackOf(found)
					return { index, found, seed, stack, workers: workersOf(stack, found, conduct) }
				})
			)
			const shared = placesShared(
				runWorkers(rans.length),
				Arr.map(kinds, ({ runs }) => runs.length)
			)
			const pooling = yield* Effect.sync(() => process.cpuUsage())
			/** A kind of workers' pool spec but its places: its pool's in the run, and each that judges a token alone. */
			const specOf = ([stack, coverage]: Workers): Omit<PoolSpec, "places"> =>
				poolSpecOf(request.root, config, values, stack, coverage)
			const pools = yield* Effect.forEach(
				Arr.zip(kinds, shared),
				([{ workers, runs }, places]) => {
					const spec = specOf(workers)
					return Effect.map(poolOf({ ...spec, places }), (pool) => ({ runs, spec, pool }))
				},
				{ concurrency: "unbounded" }
			)
			const properties = yield* Effect.forEach(
				Arr.sortWith(
					Arr.flatMap(pools, ({ runs, spec, pool }) =>
						Arr.map(runs, (run) => ({ ...run, spec, pool }))
					),
					({ index }) => index,
					Order.Number
				),
				({ found, seed, stack, spec, pool }) =>
					Effect.gen(function* () {
						const label = labelOf(found.id, stack)
						const [verdict, reruns] = yield* searchedAlone(
							found.property,
							{
								id: label,
								seed,
								limits: runnerLimits,
								evaluator: pool.evaluator,
								reach: request.reach
							},
							spec,
							pool.retire(label)
						)
						const timeline = yield* pool.timeline(label)
						const observed = yield* pool.observed(label)
						yield* Console.log(
							Arr.join(
								[
									`${lineOf(label, found.property.oracle, verdict)}; ${timelineText(timeline)}`,
									...Option.match(observed.unclean, {
										onNone: () => {
											const reads = Arr.reduce(observed.traces, 0, (sum, one) => sum + one.upTo)
											return reads > 0
												? [
														`  its verdict is kept with the trace of ${reads} reads its workers made at run time, and answers while they read alike`
													]
												: []
										},
										onSome: (observation) => [
											`  observed past its key, so its verdict is never cached: ${observationText(observation)}`
										]
									}),
									...failureLines(verdict),
									...Arr.map(reruns, (report) => `  ${report}`)
								],
								"\n"
							)
						)
						return {
							id: found.id,
							stack,
							module: found.module,
							kind: found.property.kind,
							oracle: found.property.oracle,
							verdict,
							timeline,
							observed
						}
					}),
				{ concurrency: "unbounded" }
			)
			const ended = yield* Effect.forEach(pools, ({ pool }) =>
				Effect.all({ workers: pool.workers, usage: pool.usage })
			)
			const pooled = yield* Effect.sync(() => process.cpuUsage(pooling))
			const parent = yield* Effect.sync(() => process.cpuUsage())
			const ran = yield* runTimed.elapsed
			return {
				properties,
				millis: ran,
				workers: Arr.flatMap(ended, (pool) => pool.workers),
				usage: {
					parent: cpuOf(parent).work,
					runNeeds: cpuOf(opened).work,
					pooled: cpuOf(pooled).work,
					properties: Arr.flatMap(ended, (pool) => pool.usage.properties),
					workers: Arr.flatMap(ended, (pool) => pool.usage.workers),
					children: Arr.every(ended, (pool) => pool.usage.children === "stated")
						? ("stated" as const)
						: ("unstated" as const)
				}
			}
		}).pipe(Effect.scoped, collectedAround(config, request.root, declares))
	})

/** A token's replay: the label it names, its property's oracle (none stated for a stale token), and its verdict. */
type Replayed = Readonly<{ label: RunLabel; oracle: Oracle; verdict: Verdict }>

/**
 * Replays one token on a pool of one worker, closed before it answers: the case it names, as it ran, under the run's
 * flags and services, on the stack its label names (runner/stack.ts RunLabel, read off the token where it is given). A
 * token whose label is no property identity (load.ts pointedOf), or names a property its module does not hold, is
 * stale, and loads no module or opens nothing for it.
 */
export const replayToken = (
	root: string,
	label: RunLabel,
	token: string
): Effect.Effect<Replayed, LoadFailed | PoolFailed, NodeServices> =>
	Effect.gen(function* () {
		const named = runOfLabel(label)
		const stale = (why: string): Replayed => ({
			label,
			oracle: { kind: "unstated" },
			verdict: {
				kind: "failed",
				finding: { kind: "stale", phase: "replayed", where: "the token", why, token }
			}
		})
		const pointed = pointedOf(named.id)
		if (Option.isNone(pointed)) {
			return stale(`${label} is no property identity`)
		}
		const loaded = yield* discover(root, [pointed.value.module])
		const found = Arr.findFirst(loaded, (discovered) => discovered.id === named.id)
		if (Option.isNone(found)) {
			return stale(`${label} names no property of ${pointed.value.module}`)
		}
		const { property } = found.value
		const config = yield* configOf(root)
		const verdict = yield* Effect.gen(function* () {
			const values = yield* openedRuns(runNeedsOf([property.needs]), root, needStallMillis)
			const pool = yield* poolOf({
				...poolSpecOf(root, config, values, named.stack, property.coverage),
				places: placesOf(widthOf(1))
			})
			return yield* property.replay(
				{
					id: label,
					seed: 0,
					limits: runnerLimits,
					evaluator: pool.evaluator,
					reach: "full",
					bestSoFar: (best) => Console.log(bestSoFarLineOf(label, best))
				},
				token
			)
		}).pipe(Effect.scoped)
		return { label, oracle: property.oracle, verdict }
	})
