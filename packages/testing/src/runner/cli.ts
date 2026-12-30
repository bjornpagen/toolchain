import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import {
	Array as Arr,
	Cause,
	Console,
	Effect,
	Exit,
	Fiber,
	FileSystem,
	Formatter,
	Inspectable,
	Option,
	Path,
	Record as Rec,
	Ref,
	Result,
	Schema,
	Scope
} from "effect"
import type { ChildProcessSpawner } from "effect/process"
import { countLines, countOf, namingIn, tableAt } from "#cells.ts"
import type { PropertyId } from "#property.ts"
import { replayOf, replayTokenOf } from "#replay.ts"
import type { Pending, RunKeying, Seeding } from "#runner/affected.ts"
import { toolchainTestCache } from "#runner/cache-home.ts"
import type { VerdictCacheUnusable } from "#runner/cache.ts"
import { counted } from "#runner/counted.ts"
import { fuzz } from "#runner/fuzz.ts"
import { configOf, keptValuesAt, requiredFlagsAt, routedTo, runnersAt } from "#runner/load.ts"
import type { LoadFailed } from "#runner/load.ts"
import { type LoadKeying, loadCommand } from "#runner/loads.ts"
import type { PoolFailed } from "#runner/pool.ts"
import { failureLines, lineOf } from "#runner/report.ts"
import {
	type Admission,
	emptyOutcome,
	loadPackage,
	outcomesJoined,
	replayToken,
	type RunOutcome,
	runPackage
} from "#runner/run.ts"
import { drawnSeed, givenSeed } from "#runner/seed.ts"
import { affectedModule } from "#runner/settle.ts"
import { labelOf, runOfLabel } from "#runner/stack.ts"
import { withTypeScript } from "#runner/typescript-peer.ts"
import { reportOf, spentOf, type UsageReport, usageJson, usageLines } from "#runner/usage.ts"

/**
 * `toolchain-test`, the runner's command, run from a package's root (its test.config.ts):
 *
 *   toolchain-test run [paths | property ids]   every property (or those named) of the package's runner and of
 *                                               every runner nested in it: a pass its verdict key holds is its
 *                                               answer, every other's search runs at full width and its verdict is
 *                                               kept under its key; exit 1 on any failure. A run judges no kill
 *   toolchain-test replay <token>               the one case a failure printed, as it ran
 *   toolchain-test census [paths | property ids] whether each property caught a bug: a kill or an operator mutant of
 *                                               product source turns it red (mutate/census.ts); exit 1 on any that
 *                                               never did or cannot be judged
 *   toolchain-test kills [paths | property ids] the kill census: every kill of each property turns its witnesses red;
 *                                               exit 1 on any survivor, stale or unjudged kill (mutate/commands.ts)
 *   toolchain-test cells <table> [paths | ids]  how many minutes of what people do the properties prove: each that names
 *                                               a cell of the table runs and has its kills judged (cells.ts)
 *   toolchain-test mutate <file>... [options]  operator mutation of the files, a measurement (mutate/commands.ts)
 *   toolchain-test verified <ref>               the push gate of a repository whose gate runs no property: every
 *                                               property the landing touched carries a green verdict at its closure
 *   toolchain-test fuzz <fuzztime> [paths | ids] the scheduled fuzz budget: fresh seeds round after round
 *   toolchain-test keep <id> <value file>       kept values as replay tokens, to paste into the property's kept
 *
 * A run prints how it seeds first (each property by its verdict key, or TEST_SEED's for all), then each property its
 * cache answers, then one line per property it runs the moment its verdict lands (a failure's case, failure and replay
 * token under it, and what it observed past its key, if anything), then, once every search has ended, each failure
 * again, the run's CPU and its properties' wall time, the longest first, and how many properties were cached and run. A run answers whether the product is right: its searches.
 * Whether each test can still catch the bug it declares is the kill census's (`kills`), a command of its own, so no
 * command does both. Every process of the run, this one
 * and its workers, runs under the hardened flags and the config's export conditions: when this process was started
 * without them it starts itself again with them. A command is an entry of `commands`; a lane adds its own (kills, mutate, fuzz) there,
 * reading runPackage's results.
 */

/** The package root a command runs in: the directory it was started from. */
const root = process.cwd()

/**
 * Writes a run's CPU and wall-time report as JSON under toolchain-test's cache, beside every repository's verdicts:
 * `${XDG_CACHE_HOME:-~/.cache}/toolchain-test/runs/<seed>-<pid>.json`, and the same as `runs/last.json`, with the
 * package root, the run's seed and its wall time; and gives the run's path.
 */
const usageWritten = (packageRoot: string, seed: number, millis: number, usage: UsageReport) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const cache = yield* toolchainTestCache
		const runs = `${cache}/runs`
		const file = `${runs}/${seed}-${process.pid}.json`
		const json = yield* usageJson({ root: packageRoot, seed, millis, report: usage })
		yield* fs.makeDirectory(runs, { recursive: true })
		yield* fs.writeFileString(file, `${json}\n`)
		yield* fs.writeFileString(`${runs}/last.json`, `${json}\n`)
		return file
	})

/**
 * What a run reads of the verdict cache before it runs (affected.ts RunKeying): keyed, with the properties it answers
 * from the cache, the seed of every other and how it keeps their verdicts; unkeyed, saying why, every property run on
 * the run's one seed and nothing kept.
 */
const keyingOf = (at: string, selected: ReadonlyArray<string>, seeding: Seeding) =>
	affectedModule.pipe(
		Effect.result,
		Effect.flatMap(
			Result.match({
				onSuccess: (module) => module.runKeyingAt(at, selected, seeding),
				onFailure: (unloaded): Effect.Effect<RunKeying> =>
					Effect.succeed({ kind: "unkeyed", why: unloaded.message })
			})
		)
	)

/** A keyed run so far: what its rounds ran, and the properties a concurrent run's verdict answered. */
type Shared = Readonly<{ outcome: RunOutcome; answered: ReadonlyArray<Readonly<{ id: string }>> }>

/** The keyed run `keying` of the runner at `at`, as runnerRun reads it. */
type Keyed = Extract<RunKeying, Readonly<{ kind: "keyed" }>>

/** The identities of the properties a round of a keyed run answered from concurrent runs, and of those it lost. */
type Settled = Readonly<{
	answered: Ref.Ref<ReadonlyArray<Readonly<{ id: string }>>>
	lost: Ref.Ref<ReadonlyArray<string>>
}>

/** What an admission's race of a property's search against its claim gave (admittedBy). */
type Raced<A> =
	| Readonly<{ kind: "done"; ran: A }>
	| Readonly<{ kind: "taken" }>
	| Readonly<{ kind: "stands" }>

/**
 * How a keyed run admits each due property's search (run.ts Admission), shared with the machine's concurrent runs one
 * property at a time (affected.ts Sharing, runner/claims.ts), a claim on a key meaning a run's search of it holds a
 * worker now. Where another run holds the key's claim as the search would start, it says so (`WAITING`), waits for the
 * claim's release and weighs the key again, a pass that now stands answering the property (`CACHED: a concurrent run's
 * verdict`). Else it starts the search, which waits in the run's queue holding no claim, and claims the key once the
 * pool first sends a unit of it to a worker (`begun`): taken, it weighs the key again, a pass a concurrent run kept since
 * answering it (its search stopped, the rest of its units unsent), and else runs the search to its end, keeps its
 * verdict (`keying.record`) and then releases the claim, however the search ends; held by a run whose search began
 * first, it stops its own search, its unsent units dropped, and waits for that run's verdict as above, a verdict that
 * does not answer for this run leaving the property due in the run's next round (`lost`). Each answered property is
 * added to `answered`, each lost one to `lost`. So no run waits on a search queued behind another run's work, only on
 * one that holds a worker (2026-12-12: a run of grizzle's test/unit/dev waited 25 minutes and more on a full suite that
 * claimed every key it was due as its round began and released them only when the round ended).
 */
const admittedBy = (
	keying: Keyed,
	settled: Settled
): Admission<
	VerdictCacheUnusable,
	FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> => {
	const pending: ReadonlyMap<string, Pending> = new Map(
		Arr.map(keying.due, (one) => [one.due.id, one] as const)
	)
	/** The property answered from a concurrent run's pass at its key, said, nothing run. */
	const answeredBy = (id: PropertyId) =>
		Effect.gen(function* () {
			yield* Console.log(
				`${id}: CACHED: a concurrent run's verdict at its key holds a pass, which it waited for`
			)
			yield* Ref.update(settled.answered, Arr.append({ id }))
			return { kind: "answered", id } as const
		})
	/** Whether a concurrent run's verdict answers `one`: the wait for the claim another run holds, said, then its key weighed again. */
	const waitedFor = (one: Pending, holder: Effect.Effect<void>) =>
		Effect.gen(function* () {
			yield* Console.log(
				`${one.due.id}: WAITING: a concurrent run holds its key's claim; its verdict is waited for`
			)
			yield* holder
			return yield* keying.sharing.reweighed(one)
		})
	const admitted: Admission<
		VerdictCacheUnusable,
		FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
	> = (id, search, begun) =>
		Option.match(Option.fromUndefinedOr(pending.get(id)), {
			onNone: () => Effect.die(`${id} is no property its run is due to run`),
			onSome: (one) =>
				Effect.gen(function* () {
					const before = yield* keying.sharing.holder(one)
					if (Option.isSome(before) && (yield* waitedFor(one, before.value))) {
						return yield* answeredBy(id)
					}
					const claims = yield* Scope.make()
					return yield* Effect.gen(function* () {
						const searching = yield* Effect.forkChild(search)
						const claim = Effect.gen(function* () {
							yield* begun
							if (!(yield* keying.sharing.claimed(one).pipe(Scope.provide(claims)))) {
								return { kind: "taken" } as const
							}
							if (yield* keying.sharing.reweighed(one)) {
								return { kind: "stands" } as const
							}
							return yield* Effect.never
						})
						const done = Fiber.join(searching).pipe(
							Effect.map((ran) => ({ kind: "done", ran }) as const)
						)
						const raced: Raced<Effect.Success<typeof search>> = yield* done.pipe(
							Effect.raceFirst(claim)
						)
						if (raced.kind === "done") {
							yield* keying.record({ ...emptyOutcome, properties: [raced.ran.run] })
							return { kind: "ran", ran: raced.ran } as const
						}
						yield* Fiber.interrupt(searching)
						if (raced.kind === "stands") {
							return yield* answeredBy(id)
						}
						const holder = yield* keying.sharing.holder(one)
						if (
							yield* waitedFor(
								one,
								Option.getOrElse(holder, () => Effect.void)
							)
						) {
							return yield* answeredBy(id)
						}
						yield* Ref.update(settled.lost, Arr.append(id))
						return { kind: "lost", id } as const
					}).pipe(Effect.ensuring(Scope.close(claims, Exit.void)))
				})
		})
	return admitted
}

/**
 * A keyed run's `pending` properties run in rounds, after what `so` far ran and answered: each round runs every pending
 * property at once (runPackage), each search admitted by admittedBy, so each shares its key with the machine's
 * concurrent runs on its own; a property a round lost (a concurrent run's search of its key began first, and its verdict
 * does not answer for this run) is pending in the next round, so the rounds end once each is run or answered.
 */
const sharedRounds = (
	at: string,
	keying: Keyed,
	pending: ReadonlyArray<Pending>,
	so: Shared
): Effect.Effect<
	Shared,
	LoadFailed | PoolFailed | VerdictCacheUnusable,
	NodeServices.NodeServices
> =>
	Arr.isReadonlyArrayNonEmpty(pending)
		? Effect.gen(function* () {
				const settled: Settled = {
					answered: yield* Ref.make<ReadonlyArray<Readonly<{ id: string }>>>([]),
					lost: yield* Ref.make<ReadonlyArray<string>>([])
				}
				const outcome = yield* runPackage({
					root: at,
					reach: "full",
					properties: {
						kind: "due",
						due: Arr.map(pending, (one) => one.due),
						admitted: admittedBy(keying, settled)
					}
				})
				const answered = yield* Ref.get(settled.answered)
				const lostIds = yield* Ref.get(settled.lost)
				const lost = new Set(lostIds)
				return yield* sharedRounds(
					at,
					keying,
					Arr.filter(pending, (one) => lost.has(one.due.id)),
					{
						outcome: outcomesJoined(so.outcome, outcome),
						answered: [...so.answered, ...answered]
					}
				)
			})
		: Effect.succeed(so)

/**
 * One runner's run, the runner at `at` (the package's own, or a nested one, runnersAt): every property `selected`
 * names, each answered from the verdict cache where its key holds a pass (affected.ts runKeyingAt: its joint closure,
 * the toolchain, its workers' environment and its seeds, each its key's unless TEST_SEED names one for all, and a trace
 * of the pass that reads alike now: every file and PostgreSQL its workers read at run time), every other's search run (runPackage) and its verdict kept under its
 * key, a pass only where no worker that ran it had observed past its key (runner/observe.ts); then the run's JSON
 * record, every failure and the run's usage, and each property said cached or run; 1 when any search failed, or when
 * the run went past either part of its test.config.ts's budget (RunBudget), a line for each part it went past saying
 * by how much; and the identities of the properties that failed. A package with no verdict key runs every property,
 * saying why. It judges no kill: that is the kill census (`kills`).
 */
const runnerRun = (at: string, selected: ReadonlyArray<string>) =>
	Effect.scoped(
		Effect.gen(function* () {
			const given = yield* givenSeed
			const seeding: Seeding = Option.match(given, {
				onNone: () => ({ kind: "derived" }),
				onSome: (seed) => ({ kind: "given", seed })
			})
			const keying = yield* keyingOf(at, selected, seeding)
			const drawn = yield* drawnSeed
			yield* given.pipe(
				Option.match({
					onSome: (seed) => `TEST_SEED=${seed}`,
					onNone: () =>
						keying.kind === "keyed"
							? "each property's rotating stream seeded by its verdict key (TEST_SEED=<n> seeds every property with n)"
							: `TEST_SEED=${drawn} (drawn by this run; set it to reproduce the run)`
				}),
				Console.log
			)
			const cached = keying.kind === "keyed" ? keying.cached : []
			if (keying.kind === "unkeyed") {
				yield* Console.log(`verdicts not read or recorded: ${keying.why}`)
			}
			if (Arr.isReadonlyArrayNonEmpty(cached)) {
				yield* Console.log(
					Arr.join(
						Arr.map(cached, (one) => `${one.id}: CACHED: its verdict key holds a pass`),
						"\n"
					)
				)
			}
			const config = yield* configOf(at)
			const named =
				keying.kind === "keyed"
					? cached.length + keying.due.length
					: (yield* loadPackage(at, selected)).discovered.length
			const { outcome, answered } =
				keying.kind === "unkeyed"
					? {
							outcome: yield* runPackage({
								root: at,
								reach: "full",
								properties: {
									kind: "selected",
									selected,
									seed: Option.getOrElse(given, () => drawn)
								}
							}),
							answered: []
						}
					: yield* sharedRounds(at, keying, keying.due, { outcome: emptyOutcome, answered: [] })
			const usage = reportOf(outcome.usage, outcome.properties)
			const spent = spentOf(usage, config.budget)
			const written = yield* usageWritten(
				at,
				Option.getOrElse(given, () => drawn),
				outcome.millis,
				usage
			)
			const failed = Arr.filter(outcome.properties, (ran) => ran.verdict.kind === "failed")
			const failing = Arr.dedupe(Arr.map(failed, (ran) => ran.id))
			const observed = Arr.dedupe(
				Arr.map(
					Arr.filter(outcome.properties, (ran) => Option.isSome(ran.observed.unclean)),
					(ran) => ran.id
				)
			).length
			const ranCount = Arr.dedupe(Arr.map(outcome.properties, (ran) => ran.id)).length
			yield* Console.log(
				Arr.join(
					[
						...Arr.flatMap(failed, (ran) => [
							"",
							`${labelOf(ran.id, ran.stack)}:`,
							...failureLines(ran.verdict)
						]),
						"",
						...usageLines(usage),
						`its CPU and wall time, every property's, as JSON: ${written}`,
						"",
						`${counted(named, "property", "properties")}: ${cached.length + answered.length} cached, ${ranCount} run (${counted(observed, "observed past its key", "observed past their keys")}, never cached), ${failing.length} failed, in ${Math.round(outcome.millis)} ms on ${counted(outcome.width, "worker", "workers")}`,
						...(spent.kind === "over" ? spent.lines : [])
					],
					"\n"
				)
			)
			return {
				status: Arr.isReadonlyArrayNonEmpty(failing) || spent.kind === "over" ? 1 : 0,
				failing
			}
		})
	)

/**
 * `run [paths | ids]`: the package's runner and every nested one (load.ts runnersAt), each run by runnerRun in turn
 * at its own directory, under a line naming it where the package has nested runners; every property each is given of
 * `selected` (load.ts routedTo: a path or identity under a nested runner's directory is that runner's, from it), every
 * runner when nothing is selected, so every gate that runs the package runs every runner it holds. 1 when any runner's
 * run did.
 */
const run = (selected: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const nested = yield* runnersAt(root)
		const statuses = yield* Effect.forEach(routedTo(nested, selected), (routed) =>
			Effect.andThen(
				Arr.isReadonlyArrayNonEmpty(nested)
					? Console.log(
							routed.runner === ""
								? "the package's own runner:"
								: `the nested runner in ${routed.runner}/ (replay its failures there):`
						)
					: Effect.void,
				runnerRun(routed.runner === "" ? root : `${root}/${routed.runner}`, routed.selected)
			)
		)
		return Arr.reduce(statuses, 0, (most, { status }) => Math.max(most, status))
	})

/** `replay <token>`: the one case the token names, printed as it ran; 1 unless it passed as its token says. */
const replay = (args: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const token = yield* Arr.head(args).pipe(
			Effect.fromOption,
			Effect.mapError(
				() => "replay takes the token a failure printed: toolchain-test replay '<token>'"
			)
		)
		const named = yield* Effect.mapError(replayOf(token), (unreadable) => unreadable.message)
		const { id, stack } = runOfLabel(named.suite)
		const replayed = yield* replayToken(root, labelOf(id, stack), token)
		yield* Console.log(
			Arr.join(
				[
					lineOf(replayed.label, replayed.oracle, replayed.verdict),
					...failureLines(replayed.verdict)
				],
				"\n"
			)
		)
		return replayed.verdict.kind === "replayed" ? 0 : 1
	})

/** The commands, by name: each takes its arguments and answers its exit status. */
/**
 * A command: its arguments in, its exit status out (0 passed, 1 found something), every failure of its own a
 * CommandFailed, which prints and exits 2. It runs in the package root with the platform's services.
 */
type Command = (
	args: ReadonlyArray<string>
) => Effect.Effect<number, CommandFailed, NodeServices.NodeServices>

/** A command failed in itself (a config or module that would not load, a pool that would not start): its report. */
export class CommandFailed extends Schema.TaggedError<
	CommandFailed,
	{ readonly brand: unique symbol }
>()("CommandFailed", { message: Schema.String }) {}

/**
/** A command's own failures, of any kind, as CommandFailed with their report. */
const failing = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	Effect.catchCause(effect, (cause) =>
		Effect.fail(
			CommandFailed.make({
				message: cause.pipe(
					Cause.findErrorOption,
					Option.match({
						onNone: () => Cause.pretty(cause),
						onSome: (error) =>
							Schema.is(CommandFailed)(error) ? error.message : Inspectable.toStringUnknown(error)
					})
				)
			})
		)
	)

/**
 * The mutator's module (mutate/commands.ts, with mutants.ts), which loads TypeScript's native compiler, an optional peer
 * of the library, as the verdict cache's does (settle.ts affectedModule): only the commands that use them load them, so
 * `run`, `replay`, `fuzz` and `keep` start without TypeScript installed.
 */
const mutateModule = withTypeScript(() => import("#mutate/commands.ts")).pipe(
	Effect.mapError((absent) =>
		CommandFailed.make({ message: `the mutator did not load: ${absent.message}` })
	)
)

/** The properties `ids` run and their kills judged: the worse of both statuses, those that failed, those with a kill alive. */
const triedOf = (ids: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const ran = yield* runnerRun(root, ids)
		const module = yield* mutateModule
		const judged = yield* module.killsJudged(root, ids)
		return {
			status: Math.max(ran.status, judged.status),
			failing: ran.failing,
			alive: judged.alive
		}
	})

/**
 * `cells <table> [paths | ids]`: the count of the minutes the package's own runner's properties prove, in the words of
 * the table of minutes the JSON file `table` holds (cells.ts). Of the properties named, or every one, those whose
 * situations name a cell are run and have their kills judged, each as its own command does, and the count is printed
 * after both; 1 when either answers 1. A property that names a cell the table has no words for is the command's failure,
 * before any runs.
 */
const cells = (args: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const path = yield* Path.Path
		const [file, ...selected] = args
		if (file === undefined) {
			return yield* CommandFailed.make({
				message: "cells takes a table of minutes: toolchain-test cells <table> [paths | ids]"
			})
		}
		const table = yield* tableAt(path.resolve(root, file))
		const { discovered } = yield* loadPackage(root, selected)
		const naming = yield* namingIn(
			table,
			Arr.map(discovered, ({ id, property }) => ({
				id,
				situations: property.situations,
				kills: property.kills.length
			}))
		)
		const ids = Arr.map(naming, (one) => one.id)
		const tried = Arr.isReadonlyArrayNonEmpty(ids)
			? yield* triedOf(ids)
			: { status: 0, failing: [], alive: [] }
		const lines = countLines(
			table,
			countOf(table, naming, { failing: tried.failing, alive: tried.alive })
		)
		yield* Console.log(Arr.join(["", ...lines], "\n"))
		return tried.status
	})

/**
 * `keep <id> <value file>`: each value the file keeps (its default export, an array of { value, reason, since }) as the
 * replay token of the case the property's space draws it from (keep.ts), printed as a kept entry to paste into the
 * property's `kept`; a value no tape draws is reported with why. 1 when any value has no token.
 */
const keep = (args: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const [id, file] = args
		if (id === undefined || file === undefined) {
			return yield* CommandFailed.make({
				message: "keep takes a property and a value file: toolchain-test keep <id> <value file>"
			})
		}
		const { discovered } = yield* loadPackage(root, [id])
		const found = yield* Arr.findFirst(discovered, (one) => one.id === id).pipe(
			Effect.fromOption,
			Effect.mapError(() =>
				CommandFailed.make({ message: `${id} names no property of this package` })
			)
		)
		const values = yield* keptValuesAt(root, file)
		const tokens = Arr.map(values, (value) => ({
			kept: value,
			keeping: found.property.keep(value.value)
		}))
		yield* Console.log(
			Arr.join(
				Arr.map(tokens, ({ kept, keeping }) => {
					switch (keeping.kind) {
						case "found":
							return `{ token: ReplayToken(${Formatter.format(replayTokenOf(id, keeping.replayed))}), reason: ${Formatter.format(kept.reason)}, since: ${Formatter.format(kept.since)} },`
						case "unfound":
							return `UNFOUND ${Formatter.format(kept.reason)}: ${keeping.why}`
					}
				}),
				"\n"
			)
		)
		return Arr.some(tokens, ({ keeping }) => keeping.kind === "unfound") ? 1 : 0
	})

/**
 * The keying a load command takes (loads.ts LoadKeying), made by `made` of the verdict cache's module (affected.ts), or,
 * where that module does not load, unkeyed by the command's own keys (`by`), saying why.
 */
const keyingWith = <R>(
	by: "closure" | "text",
	made: (module: Effect.Success<typeof affectedModule>) => Effect.Effect<LoadKeying, never, R>
) =>
	affectedModule.pipe(
		Effect.result,
		Effect.flatMap(
			Result.match({
				onSuccess: made,
				onFailure: (unloaded) =>
					Effect.succeed({ kind: "unkeyed", by, why: unloaded.message } satisfies LoadKeying)
			})
		)
	)

/**
 * `load`: every test module the runner config includes loaded apart, but those whose closure loaded before
 * (loads.ts loadCommand), keyed by the repository's load cache (affected.ts loadKeyingAt) where the closure hasher
 * loads, every module it judged kept by its text too, and with none recorded, saying why, where it does not; 1 when any
 * module failed to load.
 */
const load = (args: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		if (Arr.isReadonlyArrayNonEmpty(args)) {
			return yield* CommandFailed.make({ message: "load takes no argument: toolchain-test load" })
		}
		return yield* loadCommand(root, (config, modules) =>
			keyingWith("closure", (module) => module.loadKeyingAt(root, config, modules))
		)
	})

/**
 * `load-edited`, the check a package's typecheck runs after its programs pass (devtools' toolchain-typecheck): every
 * test module the runner config includes whose own text, with the config's and the runner's least, has not loaded
 * before, loaded (loads.ts loadCommand, keyed by affected.ts textKeyingAt), so a module that samples a space an
 * exhaustion states (load.ts exhaustibleRefusals), or that throws as it loads, fails where it was written, and an edit
 * that leaves every test module's text as it was loads none; 1 when any module failed to load.
 */
const loadEdited = (args: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		if (Arr.isReadonlyArrayNonEmpty(args)) {
			return yield* CommandFailed.make({
				message: "load-edited takes no argument: toolchain-test load-edited"
			})
		}
		return yield* loadCommand(root, (_config, modules) =>
			keyingWith("text", (module) => module.textKeyingAt(root, modules))
		)
	})

/**
 * The commands, by name. A lane's command is an entry here (affected, kills, mutate, fuzz, load), reading the package
 * as loadPackage and runPackage (run.ts) give it.
 */
const commands: Readonly<Record<string, Command>> = {
	run: (args) => failing(run(args)),
	replay: (args) => failing(replay(args)),
	census: (args) =>
		mutateModule.pipe(
			Effect.flatMap((module) => module.censusCommand(root, args)),
			failing
		),
	kills: (args) =>
		mutateModule.pipe(
			Effect.flatMap((module) => module.killsCommand(root, args)),
			failing
		),
	cells: (args) => failing(cells(args)),
	mutate: (args) =>
		mutateModule.pipe(
			Effect.flatMap((module) => module.mutateCommand(root, args)),
			failing
		),
	verified: (args) =>
		affectedModule.pipe(
			Effect.flatMap((module) => module.verified(root, args)),
			failing
		),
	fuzz: (args) => failing(fuzz(root, args)),
	load: (args) => failing(load(args)),
	"load-edited": (args) => failing(loadEdited(args)),
	keep: (args) => failing(keep(args))
}

/**
 * Runs a command under the flags it needs: in this process when it already has them, otherwise in a new process of
 * this script with them added, whose exit status this one answers.
 */
const main = Effect.gen(function* () {
	const [name, ...args] = Arr.drop(process.argv, 2)
	const required = yield* requiredFlagsAt(root)
	const missing = Arr.filter(required, (flag) => !Arr.contains(process.execArgv, flag))
	if (Arr.isReadonlyArrayNonEmpty(missing)) {
		const child = process
			.getBuiltinModule("node:child_process")
			.spawnSync(
				process.execPath,
				[...process.execArgv, ...missing, ...Arr.drop(process.argv, 1)],
				{ stdio: "inherit" }
			)
		return child.status ?? 1
	}
	const command = Option.flatMap(Option.fromUndefinedOr(name), (named) =>
		Option.fromUndefinedOr(commands[named])
	)
	return yield* Option.match(command, {
		onNone: () =>
			Effect.as(
				Console.error(
					`toolchain-test: the commands are ${Arr.join(Rec.keys(commands), ", ")}; ${name ?? "none"} is none of them`
				),
				2
			),
		onSome: (chosen) => chosen(args)
	})
})

NodeRuntime.runMain(
	main.pipe(
		Effect.catchCause((cause) => cause.pipe(Cause.pretty, Console.error, Effect.as(2))),
		Effect.flatMap((status) =>
			Effect.sync(() => {
				process.exitCode = status
			})
		),
		Effect.provide(NodeServices.layer)
	)
)
