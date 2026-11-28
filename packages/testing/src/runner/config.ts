import type { NodeServices } from "@effect/platform-node/NodeServices"
import { type Cause, type Context, Effect, Layer, Schema, type Scope } from "effect"
import { failureText } from "#failure.ts"
import type { Equivalent, Family as OperatorFamily } from "#mutants.ts"
import type { RunnerServices } from "#property.ts"
import type { ModuleClosure, RunValues, WorkerIndex } from "#runner/services.ts"

/**
 * The flags every process of a run runs under, the parent and each worker: no `__proto__` accessor and no inspector
 * opened on SIGUSR1; a deprecated Node API, a pending deprecation included, throws instead of warning; only
 * context-aware native addons load; no module resolves from the global folders; and an unhandled rejection is an
 * uncaught exception. V8's JIT and code generation from strings stay on.
 */
export const HARDENED_FLAGS: ReadonlyArray<string> = [
	"--disable-proto=delete",
	"--disable-sigusr1",
	"--throw-deprecation",
	"--pending-deprecation",
	"--force-context-aware",
	"--no-global-search-paths",
	"--unhandled-rejections=strict"
]

/**
 * The stack the small-stack workers run under (Vitest's small-stack project, while it lasts): 160 KB, about a sixth of Node's default 984 KB, so a per-element use of
 * the stack (a spread argument, a recursion over a list) fails at the widths ordinary generators reach. A measured
 * limit: on Node 26.13.0 (V8 14.6.202.34), a small-stack worker boots and runs every one of grizzle's 52 small-stack
 * files at 107 KB and no lower (at 106 KB its bootstrap overflows compiling Node's own internals, before any test), and
 * 160 KB is that floor with half again as headroom for the runtime's own growth. At 160 KB a recursion over a list of
 * 1,000 elements and a spread of 16,000 arguments overflow, where the regular project runs both.
 */
export const SMALL_STACK = "--stack-size=160"

/**
 * What the runner provides a repository's layer and every need itself: the platform, the worker's index and closures.
 * Every need is given its run's run need values too (RunValues), which no layer reads.
 */
export type RunnerProvided = NodeServices | WorkerIndex | ModuleClosure

/** The services a repository's runner config provides through its layer: every RunnerServices entry it declares. */
export type RepositoryServices = Exclude<
	RunnerServices[keyof RunnerServices],
	RunnerProvided | RunValues
>

/** A repository's runner services failed to build: every need that would have used them fails with this. */
export class RunnerServicesFailed extends Schema.TaggedError<
	RunnerServicesFailed,
	{ readonly brand: unique symbol }
>()("RunnerServicesFailed", { message: Schema.String }) {}

/**
 * A package's runner config, `test.config.ts`'s default export: the CPU a run of it may spend (RunBudget), which files
 * are its test modules (globs from the
 * package root), which of them run on workers with a small stack instead of the default (SMALL_STACK, so a per-element
 * use of the stack fails at the widths generators reach; a case runs alike on either stack but for that, so a run on
 * both would be the same cases twice), each such property's run reported and replayed as `<id>@small-stack`, the export
 * conditions its code resolves with (on every process of the run), the variables of the runner's environment its workers
 * are given beyond the toolchain's own (runner/environment.ts WORKER_VARIABLES; every other variable is kept from them,
 * and the verdict key holds them all), its services, built
 * from its layer in a worker the first time a case there opens a need, so a run whose needs use no service (unit
 * properties) never builds them, and what its mutation runs add to the library's operators, loaded by
 * `toolchain-test mutate` alone (Mutation). Its class is how the runner tells it from any other default export.
 */
export class RunnerConfig {
	readonly budget: RunBudget
	readonly include: ReadonlyArray<string>
	readonly smallStack: ReadonlyArray<string>
	readonly conditions: ReadonlyArray<string>
	readonly environment: ReadonlyArray<string>
	readonly mutation: MutationLoad
	readonly services: Effect.Effect<
		Context.Context<RepositoryServices>,
		RunnerServicesFailed,
		Scope.Scope | RunnerProvided
	>

	constructor(
		budget: RunBudget,
		include: ReadonlyArray<string>,
		smallStack: ReadonlyArray<string>,
		conditions: ReadonlyArray<string>,
		environment: ReadonlyArray<string>,
		mutation: MutationLoad,
		services: RunnerConfig["services"]
	) {
		this.budget = budget
		this.include = include
		this.smallStack = smallStack
		this.conditions = conditions
		this.environment = environment
		this.mutation = mutation
		this.services = services
	}
}

/**
 * What a repository's mutation runs add to the library's operators: its operator families (mutants.ts Family: a
 * domain's slips, such as the SQL a compiler prints), and the mutants it judged equivalent, each with its argument
 * (mutants.ts Equivalent). A module exporting `families` and `equivalent` is one.
 */
export type Mutation = Readonly<{
	families: ReadonlyArray<OperatorFamily<string>>
	equivalent: ReadonlyArray<Equivalent>
}>

/**
 * How a runner config reaches its Mutation: a load that only `toolchain-test mutate` calls, so the launcher, a run's
 * parent and its workers, which import test.config.ts, never import what the families read (a syntax tree library,
 * say). A repository writes `() => import("./mutation.ts")`.
 */
export type MutationLoad = () => Promise<Mutation>

/** Nothing added: the library's operators alone, and no mutant judged equivalent. */
export const noMutation: MutationLoad = () => Promise.resolve({ families: [], equivalent: [] })

/**
 * What a run of the package may spend, in ms of CPU, in two parts no width of the run changes, past either of which
 * `toolchain-test run` fails, naming it: `run`, the CPU of the run's parent outside its run needs' opens and of its
 * cases, their children's and the PostgreSQL backends' their sessions served among it (usage.ts UsageReport run); and
 * `import`, the most one worker may spend importing one property's module (usage.ts PropertyUsage imports). Each worker
 * readies every property it runs, importing its module and opening its needs, so a run on more workers readies more:
 * each open is held by its need's budget and each import by `import`, and neither part grows with the run's width, as
 * one number over the whole run's CPU did. A worker's start is the toolchain's own work, which its own suite holds. A
 * package states both as measured limits (the indefensible-numbers skill): twice what a whole run's report states,
 * every property run and none answered from the verdict cache, so a change that makes its suite spend more fails the
 * run that pays for it. The margin holds what the run part still moves with the width, none of it the runner's: the
 * parent's CPU while its pools run is outside it by construction, and each worker's first case of each property counts
 * at what it costs warm (runner/protocol.ts Rerun), but a property's cases spread over more workers warm the library's
 * code over fewer cases each and contend for the machine. Measured by lane TEARDOWN's probe of budget.test.ts's
 * consumers at one, two and four workers (Node 26.13.1, cassowary's 64 arm64 CPUs): four modules of 188 cases of about
 * 5 ms each, a run part of 5.1 s on one worker, 4% more on two and 24% more on four (load 400, 2026-11-29); four modules
 * of three cases of about 200 ms each, 3.66 s on one worker, 2% and 1% less (load 150, 2026-11-30); a module's
 * properties kept on one worker however wide the run, so a one-module suite's run part moved by none of it. Each is
 * well inside the twice. A runner no gate runs states `by hand` and why instead: a package's nested runner (a directory
 * of its own with no package.json, which only `cd <dir> && toolchain-test run` reaches, as a differential suite that
 * opens sandboxes or stages no gate stands up), whose run reports its CPU and judges none of it. A package's own runner,
 * beside its package.json, which every gate runs (`pnpm test`, `toolchain-test affected`), may not state it
 * (load.ts configOf), so `by hand` never stands where a gated runner's measured budget belongs.
 */
export type RunBudget = CpuBudget | Readonly<{ kind: "by hand"; why: string }>

/** A measured RunBudget: its run part and its import part, in ms of CPU. */
export type CpuBudget = Readonly<{ kind: "cpu"; run: number; import: number }>

/**
 * What a package states in its test.config.ts: its run's CPU budget, its test modules, those that run on a small stack instead, its export
 * conditions, the variables of the runner's environment its workers are given beyond the toolchain's own, its services'
 * layer, and how its mutation runs load what they add to the library's operators (`noMutation` for nothing).
 */
export type RunnerSpec<E> = Readonly<{
	budget: RunBudget
	include: ReadonlyArray<string>
	smallStack: ReadonlyArray<string>
	conditions: ReadonlyArray<string>
	environment: ReadonlyArray<string>
	layer: Layer.Layer<RepositoryServices, E, RunnerProvided>
	mutation: MutationLoad
}>

/** The failure of a layer that would not build, as its message states it. */
const servicesFailed = <E>(cause: Cause.Cause<E>) =>
	RunnerServicesFailed.make({ message: failureText(cause) })

/**
 * A package's runner config: `export default defineRunner({ budget: { kind: "cpu", run, import }, include:
 * ["src/**\/*.test.ts"], smallStack: [], conditions: [], environment: [], layer, mutation: noMutation })`, where `layer` provides the RunnerServices the repository declares
 * (Layer.empty when it declares none). There is no worker, width or timeout option: a run is testWorkers wide, a worker for every two CPUs of its allowance, a
 * case's budgets are the runner's Limits, and the run's is its CPU budget.
 */
export const defineRunner = <E>(spec: RunnerSpec<E>): RunnerConfig =>
	new RunnerConfig(
		spec.budget,
		spec.include,
		spec.smallStack,
		spec.conditions,
		spec.environment,
		spec.mutation,
		Effect.catchCause(Layer.build(spec.layer), (cause) => Effect.fail(servicesFailed(cause)))
	)
