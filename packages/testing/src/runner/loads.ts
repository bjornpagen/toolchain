import {
	Array as Arr,
	Console,
	Effect,
	Fiber,
	type FileSystem,
	Option,
	Order,
	type PlatformError,
	Ref,
	Result,
	Stream,
	String as Str
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { type PropertyId, PropertyId as PropertyIdOf } from "#property.ts"
import type {
	DiscoveryCache,
	DiscoveryKey,
	Found,
	PassCache,
	TextLoadCache,
	TextLoadKey,
	VerdictCacheUnusable,
	VerdictCorrupt
} from "#runner/cache.ts"
import { childCompileCacheOf, sharedStore } from "#runner/compile-cache.ts"
import type { RunnerConfig } from "#runner/config.ts"
import { counted } from "#runner/counted.ts"
import { childEnvironmentOf, workerEnvironmentOf } from "#runner/environment.ts"
import { reportedBy, type ModuleVerdict } from "#runner/load-report.ts"
import { configOf, LoadFailed, matchedBy } from "#runner/load.ts"
import type { Observation } from "#runner/observe.ts"
import { freshChunksOf, knownChunk, payloadOf } from "#runner/resolutions.ts"
import type { KeyedRead } from "#runner/strace.ts"
import type { WorkerReads } from "#runner/traces.ts"
import { loadWorkers, nodePoolFlag } from "#workers.ts"

/**
 * `toolchain-test load`, the cheap check that every test module of a package loads, for a repository's `pnpm check`
 * and its push gate: a module that throws as it loads (a const read in its temporal dead zone, an initializer that
 * throws, an export that is no property) fails every full run and every `toolchain-test mutate` before anything runs, and the
 * check names it with what it threw, where only a run that loads every module met it. Whether a module loads is a
 * function of its closure alone and never of which module a process loaded before it: the modules are loaded one after
 * another in a few processes (load-child.ts), each a share of them in their order, as many at once as the run's
 * allowance has pairs of CPUs (workers.ts loadWorkers), and a process vouches for a module exactly where it evaluated
 * as it would alone (its closure holds no import cycle, every module whose closure holds one loaded alone; no module
 * holds mutable state at its top level; and the process's ambient state did not move before it, load-child.ts); every
 * module it cannot vouch for, and every module that failed, is loaded alone in a process of its own (loadedTogether),
 * so a failure is always a module's own. Each module's import is under this process's flags, as a worker loads a
 * property's module first (load-entry.ts, through the runner's own discover). Each process starts as a pool's worker
 * starts: the worker environment and the root's compile cache (environment.ts childEnvironmentOf), and on its standard
 * input every resolution this process holds and every one its earlier processes handed back (resolutions.ts), so only
 * the first process to meet a module compiles it and resolves its specifiers. Each module of the shared closure
 * evaluates once a process, where a process a module evaluated it all afresh (grizzle, 2026-12-10, lane GATE-WASTE: its
 * 1,664 modules loaded apart took 1,050 CPU-s and 1,014 s, loaded together 110 CPU-s and 160 s). A module whose closure
 * (with the config's and the runner's) loaded before is a known answer: the repository's load cache holds its pass
 * (`<toolchain-test cache>/<repository key>/loads`, cache.ts loadCacheAt, keyed by affected.ts loadKeyingAt), and it is
 * not loaded again; a failure records nothing, so a module that failed loads again next time.
 */

/**
 * How a load command keys its modules: by closure (`toolchain-test load`: each module's load key, its joint closure, in
 * the repository's load cache, a module loading again when anything it can load changed; whether its closure is known
 * to hold no import cycle, so a shared process may load it; and its key by text, so every module the load judges is
 * kept, or dropped, by its text too, and a load by text after it loads none it passed); by text (`toolchain-test
 * load-edited`, the check a package's typecheck runs: each module's key by text in the repository's cache of loads by
 * text, a module loading again when its own text, the runner config's or the bound its refusals read changed, every
 * module due loaded in shared processes, since no closure is walked and a load by closure judges every pass again at
 * the gate); or unkeyed, with why no key could be made (no git repository, a closure that will not hash, the closure
 * hasher not loaded), every module then loaded as its command loads one, apart by closure and together by text, and none
 * recorded.
 */
export type LoadKeying =
	| Readonly<{
			kind: "closure"
			cache: DiscoveryCache
			texts: TextLoadCache
			keys: ReadonlyArray<
				Readonly<{ module: string; key: DiscoveryKey; text: TextLoadKey; acyclic: boolean }>
			>
			traces: DiscoveryTraces
	  }>
	| Readonly<{
			kind: "text"
			cache: TextLoadCache
			keys: ReadonlyArray<Readonly<{ module: string; key: TextLoadKey }>>
	  }>
	| Readonly<{ kind: "unkeyed"; by: "closure" | "text"; why: string }>

/** A keying that finds properties' identities: by closure, or unkeyed (a load by text names none). */
export type NamingKeying = Exclude<LoadKeying, Readonly<{ kind: "text" }>>

/**
 * A discovery's traces (runner/traces.ts) as a load reads and keeps them, in the repository's discovery cache: whether
 * some trace of the record at a file reads alike now, each read weighed once a load (traceStands); the traces of the
 * records loads would keep written (tracesWritten, weighed against no PostgreSQL: none serves a load), giving each
 * record one of whose reads no longer stands as its load saw it, with what that read names; and a record's traces
 * removed.
 */
export type DiscoveryTraces = Readonly<{
	stands: (file: string) => Effect.Effect<boolean, never, Spawning>
	written: (
		kept: ReadonlyArray<Readonly<{ record: string; traces: ReadonlyArray<WorkerReads> }>>
	) => Effect.Effect<ReadonlyMap<string, string>, never, Spawning>
	removed: (file: string) => Effect.Effect<void, never, FileSystem.FileSystem>
}>

/** What a discovery's traces are weighed with: the file system, and the child processes a PostgreSQL's weighing starts. */
type Spawning = FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner

/** The module each load's process runs: load-entry.ts, beside this one. */
const LOAD_ENTRY = `${import.meta.dirname}/load-entry.ts`

/**
 * What a module's load saw past its closure (load-child.ts): every read its process made up to the module's end (a
 * worker's reads, runner/traces.ts WorkerReads, its process's reads in order, of which the module's prefix), its
 * identities' trace; or an observation past every key its process had made by then, which no trace holds, so its
 * identities are kept nowhere and it loads again whenever they are asked for.
 */
type Seen =
	| Readonly<{ kind: "traced"; trace: WorkerReads }>
	| Readonly<{ kind: "observed"; observation: Observation }>

/**
 * What loading one module came to: it loaded, giving what it found (cache.ts Found: its property identities in
 * discovery order, and its refusals) and what its load saw past its closure (Seen); or what it threw, with what its
 * process printed before.
 */
type Loaded = Readonly<{ module: string }> &
	(
		| (Found & Readonly<{ kind: "loads"; seen: Seen }>)
		| Readonly<{ kind: "failed"; message: string }>
	)

/**
 * Why a module fails a load check, as what it found or its load came to: what it threw, or its refusals, one a line
 * (load.ts exhaustibleRefusals); none where it loaded with none.
 */
const failureOf = (refusals: ReadonlyArray<string>): Option.Option<string> =>
	Arr.isReadonlyArrayNonEmpty(refusals) ? Option.some(Arr.join(refusals, "\n")) : Option.none()

/** Why a loaded module fails a load check (failureOf), what it threw among it. */
const loadFailureOf = (one: Loaded): Option.Option<string> =>
	one.kind === "failed" ? Option.some(one.message) : failureOf(one.refusals)

/**
 * How a load's processes start: the environment each is given (childEnvironmentOf), and the resolutions each is handed,
 * the bytes of this process's own chunk first, then of each chunk an earlier process handed back, as they came.
 */
type Start = Readonly<{
	env: Readonly<Record<string, string>>
	chunks: Ref.Ref<ReadonlyArray<Uint8Array>>
}>

/** How the load of `config`'s package at `root` starts its processes: the worker environment, the root's compile cache. */
const startOf = (root: string, config: RunnerConfig) =>
	Effect.gen(function* () {
		const cache = yield* childCompileCacheOf(sharedStore, root, false)
		const chunks = yield* Ref.make<ReadonlyArray<Uint8Array>>([knownChunk()])
		return {
			env: childEnvironmentOf(workerEnvironmentOf(config.environment, process.env), cache),
			chunks
		} satisfies Start
	})

/** What one process of a load reported (load-report.ts), with what it printed. */
type Ran = Readonly<{ verdicts: ReadonlyArray<ModuleVerdict>; printed: string }>

/**
 * `modules` of the package at `root` loaded one after another in one process (load-entry.ts, load-child.ts), started
 * as `start` says: handed every resolution `start` holds. Its report is read to the end of its descriptor 3, what its
 * chunk holds that this process did not kept for every process after it (freshChunksOf); then its process group is
 * ended, so a module that left a handle open holds nothing, and no process of a load ever ends by process.exit
 * (nodejs/node#54918).
 */
const ranTogether = (root: string, modules: Arr.NonEmptyReadonlyArray<string>, start: Start) =>
	Effect.scoped(
		Effect.gen(function* () {
			const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
			const handed = yield* Ref.get(start.chunks)
			const handle = yield* spawner.spawn(
				ChildProcess.make(
					process.execPath,
					[...process.execArgv, nodePoolFlag, LOAD_ENTRY, root, ...modules],
					{
						cwd: root,
						env: start.env,
						extendEnv: false,
						stdin: Stream.make(payloadOf(handed)),
						additionalFds: { fd3: { type: "output" } }
					}
				)
			)
			const printing = yield* Effect.forkScoped(
				Effect.all(
					[
						handle.stdout.pipe(Stream.decodeText, Stream.mkString),
						handle.stderr.pipe(Stream.decodeText, Stream.mkString)
					],
					{ concurrency: "unbounded" }
				)
			)
			const parts = yield* Stream.runCollect(handle.getOutputFd(3))
			yield* Effect.ignore(handle.kill({ killSignal: "SIGKILL" }))
			const [stdout, stderr] = yield* Fiber.join(printing)
			const report = reportedBy(parts)
			const fresh = yield* Effect.sync(() => freshChunksOf(report.chunks))
			yield* Ref.update(start.chunks, Arr.appendAll(fresh))
			return { verdicts: report.verdicts, printed: `${stdout}${stderr}` } satisfies Ran
		})
	)

/**
 * A module its process reported loaded (`verdict`), as its load came to: its identities, and what it saw past its
 * closure (Seen): the observation its process had made by its end, or else the trace of `reads`, its process's reads in
 * the order it made them as far as its parent has read them, the module's own the last, of which the module's trace
 * takes every one read so far. So every module of one process shares one list of reads, each taking its prefix.
 */
const loadedOf = (
	module: string,
	verdict: Extract<ModuleVerdict, { kind: "loads" | "observed" }>,
	reads: ReadonlyArray<KeyedRead>
): Loaded => ({
	module,
	kind: "loads",
	ids: Arr.map(verdict.ids, PropertyIdOf),
	refusals: verdict.refusals,
	seen:
		verdict.kind === "observed"
			? { kind: "observed", observation: verdict.observation }
			: { kind: "traced", trace: { reads, upTo: reads.length } }
})

/**
 * `module` loaded alone, in a process of its own: what it threw with what its process printed, or that it loaded, or
 * that its process ended before it reported.
 */
const loadedAlone = (root: string, module: string, start: Start) =>
	Effect.map(ranTogether(root, [module], start), (ran): Loaded =>
		Option.match(Arr.head(ran.verdicts), {
			onNone: () => ({
				module,
				kind: "failed",
				message: Str.trim(`its process ended before it reported, having printed: ${ran.printed}`)
			}),
			onSome: (verdict) =>
				verdict.kind === "loads"
					? loadedOf(module, verdict, verdict.reads)
					: verdict.kind === "observed"
						? loadedOf(module, verdict, [])
						: {
								module,
								kind: "failed",
								message: Str.trim(
									`${ran.printed}${verdict.kind === "failed" ? verdict.message : ""}`
								)
							}
		})
	)

/**
 * `modules` loaded together (ranTogether): a module the process reports loaded has loaded, since it evaluated as it
 * would alone (load-child.ts); every other is judged alone (loadedAlone): one that failed, so its failure is its own and
 * says what its process printed; one whose import moved the process's ambient state, and every module after it, loaded
 * together again in a process of their own; and the module the process ended in before it reported, and the modules
 * after it, likewise. A module by whose end the process had observed past every key (load-child.ts) has loaded, its
 * identities kept nowhere, and the modules after it, which the process never imported, load together in a process of
 * their own, so one observer costs its own load alone. So a pass may come from a shared process, and a failure only
 * from a module's own.
 */
const loadedTogether = (
	root: string,
	modules: ReadonlyArray<string>,
	start: Start
): Effect.Effect<
	ReadonlyArray<Loaded>,
	PlatformError.PlatformError,
	ChildProcessSpawner.ChildProcessSpawner
> => {
	if (!Arr.isReadonlyArrayNonEmpty(modules)) {
		return Effect.succeed([])
	}
	if (modules.length === 1) {
		return Effect.map(loadedAlone(root, modules[0], start), Arr.of)
	}
	return Effect.flatMap(ranTogether(root, modules, start), (ran) => {
		const stopped = Arr.findFirstIndex(ran.verdicts, (verdict) => verdict.kind === "ambient")
		const vouched = Option.getOrElse(stopped, () => ran.verdicts.length)
		const judged = Arr.zip(Arr.take(modules, vouched), ran.verdicts)
		const reads: Array<KeyedRead> = []
		const passed = Arr.filterMap(judged, ([module, verdict]) => {
			switch (verdict.kind) {
				case "loads":
					for (const read of verdict.reads) {
						reads.push(read)
					}
					return Result.succeed(loadedOf(module, verdict, reads))
				case "observed":
					return Result.succeed(loadedOf(module, verdict, reads))
				case "failed":
				case "ambient":
					return Result.failVoid
			}
		})
		const failed = Arr.filterMap(judged, ([module, verdict]) =>
			verdict.kind === "failed" ? Result.succeed(module) : Result.failVoid
		)
		const observed = Arr.some(ran.verdicts, (verdict) => verdict.kind === "observed")
		const unvouched = Arr.drop(modules, vouched)
		return Effect.map(
			Effect.all([
				Effect.forEach(failed, (module) => loadedAlone(root, module, start)),
				observed
					? loadedTogether(root, unvouched, start)
					: Option.match(Arr.head(unvouched), {
							onNone: () => Effect.succeed<ReadonlyArray<Loaded>>([]),
							onSome: (first) =>
								Effect.map(
									Effect.all([
										loadedAlone(root, first, start),
										loadedTogether(root, Arr.drop(unvouched, 1), start)
									]),
									([alone, rest]) => [alone, ...rest]
								)
						})
			]),
			([again, rest]) => [...passed, ...again, ...rest]
		)
	})
}

/**
 * Every module of `modules` loaded, as many processes at once as the load's width (workers.ts loadWorkers): each module
 * whose closure holds an import cycle alone (loadedAlone), since which module of a cycle runs first decides what the
 * others read in their temporal dead zone, so one may load after another and never alone; every other module in a
 * share of them in their order (loadedTogether). A module whose closure is unknown (an unkeyed load) is one that may hold
 * a cycle; a load by text loads every module together (LoadKeying).
 */
const loadedEach = (root: string, modules: ReadonlyArray<Due>, start: Start) => {
	const together = Arr.filter(modules, (due) => due.together)
	const cyclic = Arr.filter(modules, (due) => !due.together)
	const shares = Arr.chunksOf(
		Arr.map(together, (due) => due.module),
		Math.max(1, Math.ceil(together.length / loadWorkers))
	)
	return Effect.map(
		Effect.forEach(
			[
				...Arr.map(shares, (share) => loadedTogether(root, share, start)),
				...Arr.map(cyclic, (due) => Effect.map(loadedAlone(root, due.module, start), Arr.of))
			],
			(loading) => loading,
			{ concurrency: loadWorkers }
		),
		Arr.flatten
	)
}

/** A module a load loads: its path, and whether a shared process may load it (LoadKeying). */
type Due = Readonly<{ module: string; together: boolean }>

/**
 * What a load check found: each module it loaded and how, each module it took as cached with what its cache held for
 * it (`A`: a discovery's identities, a load by text's pass), and what it says beside.
 */
type Checked<A extends Refusing> = Readonly<{
	loaded: ReadonlyArray<Loaded>
	cached: ReadonlyArray<Readonly<{ module: string; held: A }>>
	said: ReadonlyArray<string>
}>

/** What a cache holds for a module that a load check reads: its refusals (cache.ts Found). */
type Refusing = Readonly<{ refusals: ReadonlyArray<string> }>

/** A module's key, `K`, and its path. */
type Keyed<K> = Readonly<{ module: string; key: K }>

/**
 * A cache as a load check reads and keeps it: what a key holds that answers for its module (`A`), none where it holds
 * none; and the outcomes of the modules a check loaded kept, each under its key, with what the keeping says.
 */
type Judging<K, A, R> = Readonly<{
	heldOf: (key: K) => Effect.Effect<Option.Option<A>, VerdictCacheUnusable | VerdictCorrupt, R>
	kept: (
		outcomes: ReadonlyArray<Readonly<{ key: K; loaded: Loaded }>>
	) => Effect.Effect<ReadonlyArray<string>, VerdictCacheUnusable, R>
}>

/**
 * The modules of `keys` whose key holds nothing that answers for them (`judging`), each loaded (together where
 * `together` says so), every outcome kept under its key (`judging`).
 */
const judgedIn = <K, A extends Refusing, R>(
	root: string,
	judging: Judging<K, A, R>,
	keys: ReadonlyArray<Keyed<K>>,
	together: (module: string) => boolean,
	start: Start
) =>
	Effect.gen(function* () {
		const answered = yield* Effect.forEach(keys, (keyed) =>
			judging.heldOf(keyed.key).pipe(
				Effect.map((held) => ({ keyed, held, said: [] })),
				Effect.catchTag("VerdictCorrupt", (corrupt) =>
					Effect.succeed({
						keyed,
						held: Option.none<A>(),
						said: [`${corrupt.path} is no record of its key; ${keyed.module} loads again`]
					})
				)
			)
		)
		const due = Arr.filter(answered, (one) => Option.isNone(one.held))
		const loaded = yield* loadedEach(
			root,
			Arr.map(due, (one) => ({ module: one.keyed.module, together: together(one.keyed.module) })),
			start
		)
		const keyOf = new Map(Arr.map(due, (one) => [one.keyed.module, one.keyed.key] as const))
		const keeping = yield* judging.kept(
			Arr.flatMap(loaded, (outcome) =>
				Option.match(Option.fromUndefinedOr(keyOf.get(outcome.module)), {
					onNone: () => [],
					onSome: (key) => [{ key, loaded: outcome }]
				})
			)
		)
		return {
			loaded,
			cached: Arr.flatMap(answered, ({ keyed, held }) =>
				Option.match(held, {
					onNone: () => [],
					onSome: (value) => [{ module: keyed.module, held: value }]
				})
			),
			said: [...Arr.flatMap(answered, (one) => one.said), ...keeping]
		} satisfies Checked<A>
	})

/**
 * The judging of a cache of passes (a load by text's): a pass answers, a load that refused nothing; a load's pass kept,
 * and a failure's or a refusal's removed.
 */
const passJudging = <K>(cache: PassCache<K>): Judging<K, Refusing, never> => ({
	heldOf: (key) =>
		Effect.map(cache.passed(key), (passed) =>
			passed ? Option.some({ refusals: [] }) : Option.none()
		),
	kept: (outcomes) =>
		Effect.as(
			Effect.forEach(
				outcomes,
				({ key, loaded }) =>
					cache.record(key, Option.isNone(loadFailureOf(loaded)) ? "passed" : "failed"),
				{ discard: true }
			),
			[]
		)
})

/**
 * The judging of the discovery cache (cache.ts DiscoveryCache), its traces `traces`: a record answers with its
 * identities where some trace of it reads alike now (DiscoveryTraces `stands`);
 * a module that loaded and saw nothing past its closure but reads (Seen `traced`) is kept, its trace written before its
 * record, unless a read of its trace no longer stands as its load saw it, which is said and keeps nothing; one whose
 * load observed past every key, or that failed, has its record and traces removed, so it loads again when next asked.
 */
const discoveryJudging = (
	cache: DiscoveryCache,
	traces: DiscoveryTraces
): Judging<DiscoveryKey, Found, Spawning> => ({
	heldOf: (key) =>
		Effect.flatMap(
			cache.held(key),
			Option.match({
				onNone: () => Effect.succeedNone,
				onSome: (held) =>
					Effect.map(traces.stands(held.file), (stands) =>
						stands ? Option.some({ ids: held.ids, refusals: held.refusals }) : Option.none()
					)
			})
		),
	kept: (outcomes) =>
		Effect.gen(function* () {
			const placed = yield* Effect.forEach(outcomes, (outcome) =>
				Effect.map(cache.fileOf(outcome.key), (file) => ({ ...outcome, file }))
			)
			const traced = Arr.flatMap(placed, (one) =>
				one.loaded.kind === "loads" && one.loaded.seen.kind === "traced"
					? [
							{
								one,
								found: { ids: one.loaded.ids, refusals: one.loaded.refusals },
								trace: one.loaded.seen.trace
							}
						]
					: []
			)
			const changed = yield* traces.written(
				Arr.map(traced, ({ one, trace }) => ({ record: one.file, traces: [trace] }))
			)
			yield* Effect.forEach(
				traced,
				({ one, found }) => (changed.has(one.file) ? Effect.void : cache.kept(one.key, found)),
				{ discard: true }
			)
			yield* Effect.forEach(
				Arr.filter(
					placed,
					(one) => one.loaded.kind === "failed" || one.loaded.seen.kind === "observed"
				),
				(one) => Effect.andThen(cache.removed(one.key), traces.removed(one.file)),
				{ discard: true }
			)
			return Arr.flatMap(traced, ({ one }) =>
				Option.match(Option.fromUndefinedOr(changed.get(one.file)), {
					onNone: () => [],
					onSome: (path) => [
						`${one.loaded.module}: its discovery is not kept, since ${path}, which it read as it loaded, changed while it loaded`
					]
				})
			)
		})
})

/**
 * A load keyed by closure, or unkeyed (LoadKeying), of `modules`: each module whose discovery stands answered with its
 * identities, every other loaded and kept (discoveryJudging); unkeyed, every module loaded, each in a process of its
 * own (since no closure is known to hold no cycle), and nothing kept.
 */
const discoveredIn = (
	root: string,
	modules: ReadonlyArray<string>,
	keying: NamingKeying,
	start: Start
) => {
	switch (keying.kind) {
		case "closure": {
			const acyclic = new Map(
				Arr.map(keying.keys, (keyed) => [keyed.module, keyed.acyclic] as const)
			)
			return Effect.tap(
				judgedIn(
					root,
					discoveryJudging(keying.cache, keying.traces),
					keying.keys,
					(module) => acyclic.get(module) === true,
					start
				),
				(checked) => keptByText(keying.texts, keying.keys, checked)
			)
		}
		case "unkeyed":
			return Effect.map(
				loadedEach(
					root,
					Arr.map(modules, (module) => ({ module, together: keying.by === "text" })),
					start
				),
				(loaded): Checked<Found> => ({
					loaded,
					cached: [],
					said: [`loads not recorded: ${keying.why}`]
				})
			)
	}
}

/**
 * The modules a load check fails, each with why (failureOf), in path order: each it loaded that threw or refused, and
 * each it took as cached whose record holds refusals.
 */
const failuresOf = <A extends Refusing>(checked: Checked<A>) =>
	Arr.sort(
		[
			...Arr.flatMap(checked.loaded, (one) =>
				Option.match(loadFailureOf(one), {
					onNone: () => [],
					onSome: (message) => [{ module: one.module, message }]
				})
			),
			...Arr.flatMap(checked.cached, (one) =>
				Option.match(failureOf(one.held.refusals), {
					onNone: () => [],
					onSome: (message) => [{ module: one.module, message }]
				})
			)
		],
		Order.mapInput(Str.Order, (one: Readonly<{ module: string }>) => one.module)
	)

/**
 * Each module a load by closure judged, kept by its text as it came out: a module it took as cached or loaded, a pass
 * where its key by text holds none; a module that failed or refused (failuresOf), its pass by text removed, so a load by
 * text loads it again.
 */
const keptByText = <A extends Refusing>(
	texts: TextLoadCache,
	keys: ReadonlyArray<Readonly<{ module: string; text: TextLoadKey }>>,
	checked: Checked<A>
) => {
	const failures = failuresOf(checked)
	const failed = new Set(Arr.map(failures, (one) => one.module))
	const passed = new Set(
		Arr.filter(
			[
				...Arr.map(checked.cached, (one) => one.module),
				...Arr.map(checked.loaded, (one) => one.module)
			],
			(module) => !failed.has(module)
		)
	)
	return Effect.forEach(
		keys,
		(keyed) =>
			failed.has(keyed.module)
				? texts.record(keyed.text, "failed")
				: passed.has(keyed.module)
					? texts.passed(keyed.text).pipe(
							Effect.catchTag("VerdictCorrupt", () => Effect.succeed(false)),
							Effect.flatMap((held) => (held ? Effect.void : texts.record(keyed.text, "passed")))
						)
					: Effect.void,
		{ discard: true }
	)
}

/** The modules a keying loads: those whose key holds nothing that answers, each loaded, and every outcome kept. */
const checkedBy = (
	root: string,
	modules: ReadonlyArray<string>,
	keying: LoadKeying,
	start: Start
) =>
	keying.kind === "text"
		? judgedIn(root, passJudging(keying.cache), keying.keys, () => true, start)
		: discoveredIn(root, modules, keying, start)

/**
 * The property identities of `modules` (test modules of the package at `root` under `config`, in their order), each
 * module's in discovery order, as a load keyed by `keying` (by closure, or unkeyed) finds them: a module whose
 * discovery stands answered from the discovery cache, every other loaded in a load's processes (loadedEach) and its
 * discovery kept; so no module is imported in this process. A module that fails to load fails it, naming every such
 * module with what it threw, as an import of it here would.
 */
export const discoveredBy = (
	root: string,
	config: RunnerConfig,
	modules: ReadonlyArray<string>,
	keying: NamingKeying
) =>
	Effect.gen(function* () {
		const start = yield* startOf(root, config)
		const checked = yield* discoveredIn(root, modules, keying, start)
		const failed = Arr.sort(
			Arr.flatMap(checked.loaded, (one) => (one.kind === "failed" ? [one] : [])),
			Order.mapInput(Str.Order, (one: Loaded) => one.module)
		)
		if (Arr.isReadonlyArrayNonEmpty(failed)) {
			return yield* LoadFailed.make({
				path: Arr.join(
					Arr.map(failed, (one) => one.module),
					" "
				),
				message: Arr.join(
					Arr.map(failed, (one) => `${one.module} did not load: ${one.message}`),
					"\n"
				)
			})
		}
		const ids = new Map<string, ReadonlyArray<PropertyId>>([
			...Arr.map(checked.cached, (one) => [one.module, one.held.ids] as const),
			...Arr.flatMap(checked.loaded, (one) =>
				one.kind === "loads" ? [[one.module, one.ids] as const] : []
			)
		])
		return Arr.map(modules, (module) => ({ module, ids: ids.get(module) ?? [] }))
	})

/**
 * A load command in the package at `root`: every test module its runner config includes that has no cached load,
 * loaded (loadedEach), keyed as `keyingOf` says (LoadKeying: by closure, by text, or unkeyed); each failure printed with
 * what it threw, in path order, then a count; 1 when any module failed to load.
 */
export const loadCommand = <R>(
	root: string,
	keyingOf: (
		config: RunnerConfig,
		modules: ReadonlyArray<string>
	) => Effect.Effect<LoadKeying, never, R>
) =>
	Effect.gen(function* () {
		const config = yield* configOf(root)
		const modules = yield* matchedBy(root, config.include)
		const keying = yield* keyingOf(config, modules)
		const start = yield* startOf(root, config)
		const checked = yield* checkedBy(root, modules, keying, start)
		const failed = failuresOf(checked)
		yield* Console.log(
			Arr.join(
				[
					...checked.said,
					...Arr.map(failed, (one) => `${one.module}: FAILED TO LOAD: ${one.message}`),
					`${counted(modules.length, "module", "modules")}: ${checked.loaded.length} loaded, ${checked.cached.length} cached, ${failed.length} failed`
				],
				"\n"
			)
		)
		return Arr.isReadonlyArrayNonEmpty(failed) ? 1 : 0
	})
