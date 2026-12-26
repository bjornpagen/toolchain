import { Effect, Option, Schema, type Scope, String as Str } from "effect"
import type { CoverageMode } from "#coverage.ts"
import type { MutatedFile, RealPath } from "#mutate/mutated.ts"
import type { RunNeed } from "#property.ts"
import { cacheNamedFor, cacheVariable } from "#runner/cache-home.ts"
import type { CompileStore } from "#runner/compile-cache.ts"
import type { Evaluator } from "#runner/protocol.ts"
import type { Width } from "#workers.ts"

/**
 * What the mutator needs of the runner's pool (lane CORE's runner/pool.ts), and nothing more: an evaluator over workers
 * started fresh from an image it gives, and the pool's width. A mutant is a worker image, never a message, so a worker
 * that loaded one mutant never evaluates an unmutated case or another mutant's.
 */

/**
 * A mutant a worker's module hook serves in place of its file (hook.ts): the mutant, and the file of the run's directory
 * holding its text, which the hook reads. The pool both starts its workers with the hook (servedArgv) and hashes the
 * closures it answers them with over the files as they load them, the mutant's text in place of its file's
 * (runner/module-closure.ts), from this one value: so a template a worker builds under a mutant is named by the code
 * that built it (resources/template.ts identify), never by the checkout's.
 */
export type Served = Readonly<{ mutant: MutatedFile; textFile: string }>

/** A string as a JavaScript string literal that decodes to it: its URI encoding holds no quote and no backslash. */
const literal = (text: string) => `decodeURIComponent("${encodeURIComponent(text)}")`

/**
 * What Node runs before a worker's entry to serve `served`: an `--import` of a data: URL whose module calls the hook
 * (hook.ts) with the mutant's file and the file holding its text, so the worker reads them from its own command line and
 * nothing else; nothing for a worker that serves none.
 */
export const servedArgv = (served: Option.Option<Served>): ReadonlyArray<string> =>
	Option.match(served, {
		onNone: () => [],
		onSome: ({ mutant, textFile }) => [
			"--import",
			`data:text/javascript,${encodeURIComponent(
				`const { serve } = await import(${literal(import.meta.resolve("#mutate/hook.ts"))}); serve(${literal(mutant.target)}, ${literal(textFile)})`
			)}`
		]
	})

/**
 * The toolchain-test cache (runner/cache-home.ts) an image's workers read and write, and every process they start:
 * the one the process that forks them reads ("forker's"), for an image that holds the checkout as it is; or one of the
 * image's own, empty as the image opens and gone with it ("own"), for an image that holds a mutant. What the cache
 * holds is keyed by what was run, never by the code that ran it (a verdict, a module's specifiers, a run's report), so
 * a mutant of the code that writes an entry, served to a worker or written into its tree, would keep its entry where
 * the next run of the unmutated code takes it; and a mutant would take from the cache what the unmutated code kept,
 * never doing the work itself. An image is made with its cache stated, so no mutant's image shares one.
 */
export type Cache = Readonly<{ kind: "forker's" }> | Readonly<{ kind: "own"; directory: string }>

/**
 * What an image's cache adds to the environment its workers are started with, `environment`: the variable naming its
 * own cache for the cache home that environment gives them (runner/cache-home.ts cacheNamedFor), or nothing for the
 * forker's, which the workers then read as their forker does (a worker variable, runner/environment.ts).
 */
export const cacheEnvironmentOf = (
	cache: Cache,
	environment: Readonly<Record<string, string>>
): Effect.Effect<Readonly<Record<string, string>>> =>
	cache.kind === "own"
		? cacheNamedFor(environment, cache.directory).pipe(
				Effect.map((named) => ({ [cacheVariable]: named })),
				Effect.orDie
			)
		: Effect.succeed({})

/**
 * How a fresh worker starts. `root` is the repository root its modules load from: the checkout's, or a worker tree's
 * (tree.ts). A module the runner knows at `<checkout>/<path>`, the worker's own entry included, loads from
 * `<root>/<path>`, and the worker runs in `<root>/<the package's path>`, so a check that runs the repository's code in a
 * child process runs the tree's. `served` is the mutant its module hook serves (Served), or none: a worker tree holds
 * its mutant on disk. `env` is what the worker's environment adds to the runner's: NODE_V8_COVERAGE for a coverage
 * pass, whose dump the worker writes as it exits, so a lease ends its workers by letting them exit, never by a signal.
 * `compile` is the store its workers keep Node's compile cache in (runner/compile-cache.ts): toolchain-test's for the
 * checkout, whose later runs reuse it, and the run's own for a worker tree, whose path no later run has: the process
 * that leases the image names it, and Node, which checks each entry against its module's source, writes it. `cache`
 * is the toolchain-test cache its workers read and write (Cache).
 */
export type WorkerImage = Readonly<{
	root: RealPath
	served: Option.Option<Served>
	env: Readonly<Record<string, string>>
	compile: CompileStore
	cache: Cache
}>

/**
 * Where a file the runner knows in the checkout stands for a worker whose image's root is `root`: `<root>/<path>` for
 * the file at `<checkout>/<path>`, the root itself for the checkout (a package whose root is the repository's), and the
 * file as it is when it lies outside the checkout (an installed package, Node's own).
 */
export const rebasedTo =
	(checkout: string, root: string) =>
	(file: string): string => {
		if (file === checkout) {
			return root
		}
		return Str.startsWith(`${checkout}/`)(file)
			? `${root}/${Str.slice(checkout.length + 1)(file)}`
			: file
	}

/**
 * No worker of a lease could start from its image, since its pool failed as it started (runner/pool.ts PoolFailed: the
 * compile cache its workers would read has no directory). It turns the property red by its run, never its checks
 * (schedule.ts Red), so a trial it ends is unjudged (verdict.ts); it is never the run's failure. Workers that start
 * and end before they are ready, as a mutant's (or a probe's) image that throws while a worker loads its own modules
 * ends them, are no Unstarted: the pool answers their units lost.
 */
export class Unstarted extends Schema.TaggedError<Unstarted, { readonly brand: unique symbol }>()(
	"Unstarted",
	{ message: Schema.String }
) {}

/**
 * The runner's pool as the mutator schedules it: its width (one worker a core, the Limit the runner reads), and a
 * lease: an evaluator over `workers` workers started fresh from `image` for the enclosing scope, which every batch it is
 * given runs on and no other lease's batch ever does (no stealing across leases); a worker the case deadline ends is
 * started again from the same image, and closing the scope ends them all; or Unstarted, when its pool cannot start.
 * What it serves (Serves) says how its workers start and what opens before them. The mutator never leases more workers
 * at once than the width (schedule.ts).
 */
export type MutantPool<E> = Readonly<{
	width: Width
	lease: (
		image: WorkerImage,
		workers: Width,
		serves: Serves
	) => Effect.Effect<Evaluator, E | Unstarted, Scope.Scope>
}>

/**
 * What a lease's properties need of its workers: `coverage`, the mode its workers' coverage starts in before they load
 * a module, the one that serves them all (coverage.ts servingOf); and `runs`,
 * the run needs their needs read (property.ts runNeedsOf), which the lease opens once in its image before its workers
 * start, as a run does.
 */
export type Serves = Readonly<{ coverage: CoverageMode; runs: ReadonlyArray<RunNeed<unknown>> }>
