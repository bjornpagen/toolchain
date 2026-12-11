import {
	Array as Arr,
	Console,
	Effect,
	Fiber,
	Option,
	Order,
	type PlatformError,
	Ref,
	Result,
	Stream,
	String as Str
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type { LoadCache, LoadKey, PassCache, TextLoadCache, TextLoadKey } from "#runner/cache.ts"
import { childCompileCacheOf, sharedStore } from "#runner/compile-cache.ts"
import type { RunnerConfig } from "#runner/config.ts"
import { counted } from "#runner/counted.ts"
import { childEnvironmentOf, workerEnvironmentOf } from "#runner/environment.ts"
import { reportedBy, type ModuleVerdict } from "#runner/load-report.ts"
import { configOf, matchedBy } from "#runner/load.ts"
import { freshChunksOf, knownChunk, payloadOf } from "#runner/resolutions.ts"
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
			cache: LoadCache
			texts: TextLoadCache
			keys: ReadonlyArray<
				Readonly<{ module: string; key: LoadKey; text: TextLoadKey; acyclic: boolean }>
			>
	  }>
	| Readonly<{
			kind: "text"
			cache: TextLoadCache
			keys: ReadonlyArray<Readonly<{ module: string; key: TextLoadKey }>>
	  }>
	| Readonly<{ kind: "unkeyed"; by: "closure" | "text"; why: string }>

/** The module each load's process runs: load-entry.ts, beside this one. */
const LOAD_ENTRY = `${import.meta.dirname}/load-entry.ts`

/** What loading one module came to: it loaded, or what it threw, with what its process printed before. */
type Loaded = Readonly<{ module: string }> &
	(Readonly<{ kind: "loads" }> | Readonly<{ kind: "failed"; message: string }>)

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
					? { module, kind: "loads" }
					: {
							module,
							kind: "failed",
							message: Str.trim(`${ran.printed}${verdict.kind === "failed" ? verdict.message : ""}`)
						}
		})
	)

/**
 * `modules` loaded together (ranTogether): a module the process reports loaded has loaded, since it evaluated as it
 * would alone (load-child.ts); every other is judged alone (loadedAlone): one that failed, so its failure is its own and
 * says what its process printed; one whose import moved the process's ambient state, and every module after it, loaded
 * together again in a process of their own; and the module the process ended in before it reported, and the modules
 * after it, likewise. So a pass may come from a shared process, and a failure only from a module's own.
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
		const passed = Arr.filterMap(judged, ([module, verdict]) =>
			verdict.kind === "loads" ? Result.succeed<Loaded>({ module, kind: "loads" }) : Result.failVoid
		)
		const failed = Arr.filterMap(judged, ([module, verdict]) =>
			verdict.kind === "loads" ? Result.failVoid : Result.succeed(module)
		)
		const unvouched = Arr.drop(modules, vouched)
		return Effect.map(
			Effect.all([
				Effect.forEach(failed, (module) => loadedAlone(root, module, start)),
				Option.match(Arr.head(unvouched), {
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
 * What a load check found: each module it loaded and how, the modules it took as cached, and what it says beside.
 */
type Checked = Readonly<{
	loaded: ReadonlyArray<Loaded>
	cached: ReadonlyArray<string>
	said: ReadonlyArray<string>
}>

/**
 * The modules of `keys` whose key in `cache` holds no pass, each loaded (together where `together` says so), every
 * outcome recorded under its key: a load's pass, or a failure, which removes the pass its key held.
 */
const judgedIn = <K>(
	root: string,
	cache: PassCache<K>,
	keys: ReadonlyArray<Readonly<{ module: string; key: K }>>,
	together: (module: string) => boolean,
	start: Start
) =>
	Effect.gen(function* () {
		const answered = yield* Effect.forEach(keys, (keyed) =>
			cache.passed(keyed.key).pipe(
				Effect.map((cached) => ({ keyed, cached, said: [] })),
				Effect.catchTag("VerdictCorrupt", (corrupt) =>
					Effect.succeed({
						keyed,
						cached: false,
						said: [`${corrupt.path} is no record of its key; ${keyed.module} loads again`]
					})
				)
			)
		)
		const due = Arr.filter(answered, (one) => !one.cached)
		const loaded = yield* loadedEach(
			root,
			Arr.map(due, (one) => ({ module: one.keyed.module, together: together(one.keyed.module) })),
			start
		)
		const keyOf = new Map(Arr.map(due, (one) => [one.keyed.module, one.keyed.key] as const))
		yield* Effect.forEach(
			loaded,
			(outcome) =>
				Option.match(Option.fromUndefinedOr(keyOf.get(outcome.module)), {
					onNone: () => Effect.void,
					onSome: (key) => cache.record(key, outcome.kind === "loads" ? "passed" : "failed")
				}),
			{ discard: true }
		)
		return {
			loaded,
			cached: Arr.map(
				Arr.filter(answered, (one) => one.cached),
				(one) => one.keyed.module
			),
			said: Arr.flatMap(answered, (one) => one.said)
		} satisfies Checked
	})

/**
 * Each module a load by closure judged, kept by its text as it came out: a module it took as cached or loaded, a pass
 * where its key by text holds none; a module that failed, its pass by text removed, so a load by text loads it again.
 */
const keptByText = (
	texts: TextLoadCache,
	keys: ReadonlyArray<Readonly<{ module: string; text: TextLoadKey }>>,
	checked: Checked
) => {
	const passed = new Set([
		...checked.cached,
		...Arr.flatMap(checked.loaded, (one) => (one.kind === "loads" ? [one.module] : []))
	])
	const failed = new Set(
		Arr.flatMap(checked.loaded, (one) => (one.kind === "failed" ? [one.module] : []))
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

/** The modules a keying loads: those whose key holds no pass, each loaded, and every outcome recorded. */
const checkedBy = (
	root: string,
	modules: ReadonlyArray<string>,
	keying: LoadKeying,
	start: Start
) => {
	switch (keying.kind) {
		case "closure": {
			const acyclic = new Map(
				Arr.map(keying.keys, (keyed) => [keyed.module, keyed.acyclic] as const)
			)
			return Effect.tap(
				judgedIn(root, keying.cache, keying.keys, (module) => acyclic.get(module) === true, start),
				(checked) => keptByText(keying.texts, keying.keys, checked)
			)
		}
		case "text":
			return judgedIn(root, keying.cache, keying.keys, () => true, start)
		case "unkeyed":
			return Effect.map(
				loadedEach(
					root,
					Arr.map(modules, (module) => ({ module, together: keying.by === "text" })),
					start
				),
				(loaded): Checked => ({
					loaded,
					cached: [],
					said: [`loads not recorded: ${keying.why}`]
				})
			)
	}
}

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
		const failed = Arr.sort(
			Arr.filter(checked.loaded, (one) => one.kind === "failed"),
			Order.mapInput(Str.Order, (one: Loaded) => one.module)
		)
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
