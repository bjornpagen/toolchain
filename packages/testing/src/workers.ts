import { regex } from "arkregex"
import { Array as Arr, Brand, Config, Effect, Option, Schema, String as Str } from "effect"

/**
 * What the system states of the CPUs a process may keep busy at once, each bound only where it is stated: Node's
 * available parallelism (libuv's uv_available_parallelism: the affinity on Linux, the logical CPUs where the system has
 * no affinity to state, as macOS), which every system states; the affinity, the `Cpus_allowed_list` of /proc/self/status
 * (`0-63`, `0-7,16-23`, `5`), where the system has that file; and the cpu.max of each cgroup from its own to the
 * hierarchy's root, the path /proc/self/cgroup names (cgroup v2's one line, `0::<path>`), its own first, where the system
 * has that file: each `<quota> <period>` in microseconds, or `max <period>` where the cgroup sets no quota, and none where
 * the cgroup has no cpu.max at all (its parent enables no cpu controller for it, as at the hierarchy's root). A system
 * without /proc states the parallelism alone, and the allowance is it: no branch reads the system's name.
 */
export type CpuFacts = Readonly<{
	parallelism: number
	affinity: Option.Option<string>
	limits: ReadonlyArray<string>
}>

/** A run of CPUs in an affinity list: one CPU (`5`) or a range (`0-7`), both ends counted. */
const cpuRun = regex("^([0-9]+)(?:-([0-9]+))?$")

/** How many CPUs an affinity list names: the sum of its runs' sizes. */
const affinityCount = (list: string): number =>
	Arr.reduce(Str.split(Str.trim(list), ","), 0, (sum, part) => {
		const run = cpuRun.exec(part)
		if (run === null) {
			throw new Error(`the affinity list ${list} holds ${part}, which is no CPU or range of them`)
		}
		const [, first, last = first] = run
		return sum + Number(last) - Number(first) + 1
	})

/** A cgroup's cpu.max: `max <period>`, no quota, or `<quota> <period>`, both in microseconds. */
const cpuMax = regex("^(max|[0-9]+) ([0-9]+)$")

/**
 * The whole CPUs a cgroup's cpu.max lets its tasks keep busy at once: its quota over its period, rounded down, and no
 * bound where it sets no quota.
 */
const quotaCpus = (limit: string): number => {
	const read = cpuMax.exec(Str.trim(limit))
	if (read === null) {
		throw new Error(`a cgroup's cpu.max reads ${limit}, which is no quota and period`)
	}
	const [, quota, period] = read
	return quota === "max" ? Number.POSITIVE_INFINITY : Math.floor(Number(quota) / Number(period))
}

/**
 * A width: how many of something a run holds or does at once (CPUs, workers, threads, tasks, places, a member's
 * connections, a message's units), a whole number, one at least. A width of zero is no smaller run but none at all: a
 * gate unit pinned to 8 CPUs read nproc 8, its nproc/16 came to 0, VITEST_MAX_WORKERS=0 ran no test, and Vitest exited 0
 * (edullm's gate, 2026-11-24). So every width the toolchain derives is minted by widthOf, its one floor, and whatever
 * takes a width (a pool's places, Vitest's maxWorkers, a tool's threads) takes this type, never a bare number.
 */
export type Width = number & Brand.Brand<"Width">

const Width = Brand.nominal<Width>()

/**
 * The width a derivation comes to (`size`: a share, a quotient, the fewer of two counts), rounded down, and one at
 * least: the one floor of every width (Width). A size that is no finite number is a broken derivation's (a division by
 * zero, a count never read), and fails the process.
 */
export const widthOf = (size: number): Width => {
	if (!Number.isFinite(size)) {
		throw new Error(`a width derived from ${size}, which is no finite number of anything`)
	}
	return Width(Math.max(1, Math.floor(size)))
}

/**
 * A process's CPU allowance from what the kernel states of it (CpuFacts): the CPUs its affinity names, never more than
 * the whole CPUs any cgroup it runs under lets its tasks keep busy (each cpu.max from its own cgroup to the root, the
 * tightest of them binding), and one at least (widthOf), so a quota of part of a CPU is one. A quota throttles every
 * task of its cgroup and of the cgroups below it, so a process under a slice held to 16 CPUs keeps 16 busy whatever its
 * affinity and its own cgroup say. Node's availableParallelism() is no such reading: on Node 26.13.1 a unit with
 * CPUQuota=400% in a slice held to 16 CPUs reads 16, the slice's quota in place of its own (cassowary, 2026-11-24), so
 * a run under a quota sized itself past it.
 */
export const allowanceOf = (facts: CpuFacts): Width =>
	widthOf(
		Arr.reduce(
			facts.limits,
			Option.match(facts.affinity, {
				onNone: () => facts.parallelism,
				onSome: (list) => Math.min(facts.parallelism, affinityCount(list))
			}),
			(least, limit) => Math.min(least, quotaCpus(limit))
		)
	)

/** What precedes the affinity list in /proc/<pid>/status. */
const affinityLine = regex("^Cpus_allowed_list:\\s*(.*)$", "m")

/** What precedes a process's cgroup path in /proc/<pid>/cgroup: cgroup v2's hierarchy 0, with no controllers. */
const unifiedLine = regex("^0::(.*)$", "m")

/**
 * A file's text, or none where nothing stands at its path (ENOENT): the system states no such fact. Any other failure
 * (a file that stands but cannot be read) is no absence and fails the process, so an unreadable fact is never taken
 * for an unstated one.
 */
const statedText = (file: string): Option.Option<string> => {
	const fs = process.getBuiltinModule("node:fs")
	return fs.statSync(file, { throwIfNoEntry: false }) === undefined
		? Option.none()
		: Option.some(fs.readFileSync(file, "utf8"))
}

/**
 * What the system states of this process's CPUs (CpuFacts), `parallelism` as given (Node's available parallelism for
 * the machine's own; a test gives one of its own) and the rest read from the files under `root`, a directory every path
 * read is prefixed with (the empty text for the machine's own; a test gives a tree of its own): /proc/self/status's
 * affinity and /proc/self/cgroup's path where those files stand, and the cpu.max under /sys/fs/cgroup of that cgroup and
 * of each of its ancestors, its own first and the hierarchy's root last, each cgroup that has none passed over. A
 * status that stands but states no affinity, or a membership that names no unified cgroup, fails the process.
 */
export const cpuFactsAt = (root: string, parallelism: number): CpuFacts => {
	const affinity = Option.map(statedText(`${root}/proc/self/status`), (status) => {
		const list = affinityLine.exec(status)?.[1]
		if (list === undefined) {
			throw new Error(`${root}/proc/self/status states no Cpus_allowed_list`)
		}
		return list
	})
	const limits = Option.match(statedText(`${root}/proc/self/cgroup`), {
		onNone: () => Arr.empty<string>(),
		onSome: (membership) => {
			const path = unifiedLine.exec(membership)?.[1]
			if (path === undefined) {
				throw new Error(
					`${root}/proc/self/cgroup names no cgroup of the unified hierarchy (0::<path>)`
				)
			}
			const parts = Arr.filter(Str.split(path, "/"), Str.isNonEmpty)
			const cgroups = Array.from({ length: parts.length + 1 }, (_, up) =>
				Arr.join(
					Arr.map(Arr.take(parts, parts.length - up), (part) => `/${part}`),
					""
				)
			)
			return Arr.getSomes(
				Arr.map(cgroups, (cgroup) => statedText(`${root}/sys/fs/cgroup${cgroup}/cpu.max`))
			)
		}
	})
	return { parallelism, affinity, limits }
}

/** What the system states of this process's CPUs now: cpuFactsAt of the machine's own files and Node's parallelism. */
export const cpuFactsHere = (): CpuFacts =>
	cpuFactsAt("", process.getBuiltinModule("node:os").availableParallelism())

/** A variable of this process's environment, if it is set. */
const variable = (name: string): Option.Option<string> =>
	Config.String(name).pipe(Config.option, Effect.orDie, Effect.runSync)

/**
 * The tasks turbo executes at once when its configuration names no concurrency: turbo's default.
 *
 * @limitKind published
 * @owner turbo 2.11.14 (the lockfile's)
 * @unit tasks at once
 * @scope a turbo run whose turbo.json, environment and command line name no concurrency, as `turbo config` reports it
 *   (`"concurrency": null`)
 * @constraint configurable default
 * @source https://github.com/vercel/turborepo/blob/v2.11.14/apps/docs/content/docs/reference/configuration.mdx#concurrency
 * @quote Default: `"10"`
 * @verified 2026-12-09
 */
const TURBO_DEFAULT_CONCURRENCY = 10

/** A count of tasks as turbo reads one: a whole number of at least one, or a share of the processors, `N%`. */
const tasksText = regex("^(?:([1-9][0-9]*)|([0-9]+(?:\\.[0-9]+)?)%)$")

/**
 * A concurrency as turbo reads one (its --concurrency, TURBO_CONCURRENCY or turbo.json's `concurrency`), read once: a
 * count of tasks, `N`, or a share of the processors, `N%`, more than none of them.
 */
type Concurrency =
	| Readonly<{ kind: "tasks"; tasks: Width }>
	| Readonly<{ kind: "share"; percent: number }>

/** The concurrency `text` states, or none for any other text, which turbo refuses too. */
const concurrencyOf = (text: string): Option.Option<Concurrency> => {
	const read = tasksText.exec(text)
	if (read === null) {
		return Option.none()
	}
	const [, count, share] = read
	return count === undefined
		? Number(share) > 0
			? Option.some({ kind: "share", percent: Number(share) })
			: Option.none()
		: Option.some({ kind: "tasks", tasks: widthOf(Number(count)) })
}

/**
 * The concurrency `text` states; a text that is no count is turbo's own refusal, and fails the process.
 */
const concurrencyUnder = (text: string): Concurrency =>
	Option.getOrThrowWith(
		concurrencyOf(text),
		() =>
			new Error(
				`turbo's concurrency ${text} is no count of tasks: a whole number of at least 1 or a share of the processors, N%`
			)
	)

/**
 * How many tasks a run executes at once on `processors` logical CPUs under `concurrency`, as turbo reads it: `N%`, that
 * share of the processors rounded down, one at least; or `N`, its count.
 */
const tasksOn = (concurrency: Concurrency, processors: Width): Width => {
	switch (concurrency.kind) {
		case "tasks":
			return concurrency.tasks
		case "share":
			return widthOf((processors * concurrency.percent) / 100)
	}
}

/** A command an install links, by its path (installedCommand): the one form a toolchain process starts such a tool by. */
export type InstalledCommand = string & Brand.Brand<"InstalledCommand">

const InstalledCommand = Brand.nominal<InstalledCommand>()

/**
 * The command `program` an install links for `directory`: the nearest node_modules/.bin at or above it that holds one,
 * the order of the directories a package manager puts on a script's PATH, read by its path, never by a search of the
 * caller's PATH, so a process started as itself (`node_modules/.bin/toolchain-test`, with no package manager to put
 * node_modules/.bin on its PATH) runs the tool a package script runs. Where none holds it, it throws, naming the
 * command, the directory and the fix, before anything starts.
 */
export const installedCommand = (directory: string, program: string): InstalledCommand => {
	const fs = process.getBuiltinModule("node:fs")
	const path = process.getBuiltinModule("node:path")
	const above = (at: string): Option.Option<InstalledCommand> => {
		const command = path.join(at, "node_modules", ".bin", program)
		if (fs.statSync(command, { throwIfNoEntry: false }) !== undefined) {
			return Option.some(InstalledCommand(command))
		}
		const parent = path.dirname(at)
		return parent === at ? Option.none() : above(parent)
	}
	return Option.getOrThrowWith(
		above(path.resolve(directory)),
		() =>
			new Error(
				`no node_modules/.bin/${program} at or above ${directory}: the toolchain runs ${program} as the repository's install links it. List the package that provides it in the root's package.json and install.`
			)
	)
}

/** What `turbo config` reports that a width reads: the concurrency its configuration resolves to, null for none. */
const TurboConfig = Schema.fromJsonString(
	Schema.Struct({ concurrency: Schema.NullOr(Schema.String) })
)

/**
 * The concurrency turbo's configuration (turbo.json's `concurrency`) resolves to in this process's directory, as `turbo
 * config` reports it, turbo the one installed for the directory (installedCommand), run without the TURBO_CONCURRENCY
 * this process holds, which turbo would report over its configuration's: its concurrency, or turbo's default where it
 * names none.
 */
const configuredConcurrency = (): Concurrency => {
	const { TURBO_CONCURRENCY: _held, ...environment } = process.env
	const reported = process
		.getBuiltinModule("node:child_process")
		.execFileSync(installedCommand(process.cwd(), "turbo"), ["config"], {
			encoding: "utf8",
			env: environment,
			stdio: ["ignore", "pipe", "ignore"]
		})
	return Option.fromNullishOr(
		Schema.decodeEffect(TurboConfig)(reported).pipe(Effect.orDie, Effect.runSync).concurrency
	).pipe(
		Option.getOrElse(() => `${TURBO_DEFAULT_CONCURRENCY}`),
		concurrencyUnder
	)
}

/** The concurrency this process is started under (TURBO_CONCURRENCY), read once where it is read; none where unset. */
const startedConcurrency = (): Option.Option<Concurrency> =>
	Option.map(variable("TURBO_CONCURRENCY"), concurrencyUnder)

/**
 * Whether this process is a task of a turbo run, or a process one starts: turbo sets TURBO_HASH, the task's hash, for
 * every task it runs, and a task's processes inherit it. A process of no turbo run has none, the toolchain-turbo that
 * starts a run among them, and a unit or shell given TURBO_CONCURRENCY to narrow what it runs.
 */
const inTurboRun = (): boolean => Option.isSome(variable("TURBO_HASH"))

/**
 * How many tasks the run this process is a task of executes at once on `allowance` CPUs, from where it runs: a task of a
 * run whose width toolchain-turbo told it (its TURBO_CONCURRENCY, the fewer of turbo's concurrency and the tasks the
 * run plans, devtools' runWidth), or one of a turbo run that names it so; a task of a turbo run started without it,
 * whose width is turbo's configuration's; or a process of no turbo run (inTurboRun), a run of one task, whatever
 * TURBO_CONCURRENCY it is started under, since it is no task of the tasks that concurrency counts (runAllowanceHere
 * reads its share of the CPUs from it). Turbo passes every TURBO_ variable to its tasks and strips every other in its
 * strict environment mode, so a task reads these and no allowance its run's starter read.
 */
const tasksAtOnceHere = (allowance: Width): Width => {
	if (!inTurboRun()) {
		return widthOf(1)
	}
	return tasksOn(Option.getOrElse(startedConcurrency(), configuredConcurrency), allowance)
}

/**
 * How many threads one task of a run takes when the run executes `tasksAtOnce` tasks at once on `cpus` logical
 * CPUs: the CPUs over the tasks, rounded down, and one at least (GATETHREADS, 2026-11-20: each gate task's oxlint sized
 * its pool to the whole machine, 64 threads a task under a turbo of 32, and one live gate's oxlint ran at about 5,400%
 * CPU). A run of at most `cpus` tasks at once so hands out at most `cpus` threads in all; a run of more
 * hands each task its one.
 */
export const threadsPerTask = (cpus: Width, tasksAtOnce: Width): Width =>
	widthOf(cpus / tasksAtOnce)

/**
 * The variable a process is given its run's CPU share in: the share the run's first process derived of itself
 * (shareHere), which every process it starts takes as its own, so one run is one width however its processes are
 * placed, and whenever they start. The runner's pool gives it every worker it forks (runner/pool.ts), and a Vitest
 * config every test process (vitest/config.ts). It is the toolchain's plumbing between its own processes, never a
 * width a person chooses: a process started by no process of a run derives its own.
 */
export const allowanceVariable = "TOOLCHAIN_CPU_ALLOWANCE"

/**
 * The variable a turbo run's tasks are given the run's CPU allowance in: the allowance of the process that started the
 * run (devtools' toolchain-turbo sets it to its own processors), carried under turbo's prefix, since turbo passes every
 * TURBO_ variable to its tasks and strips every other in its strict environment mode, allowanceVariable among them. A
 * task divides it among the tasks the run executes at once (shareHere), so a run given 4 CPUs hands each of four tasks
 * one, where each task read the kernel's 64 and took 16 (PRINTONCE3's gate at an allowance of 4: 13 to 16 cores).
 */
export const runAllowanceVariable = "TURBO_TOOLCHAIN_CPU_ALLOWANCE"

/** An allowance as allowanceVariable or runAllowanceVariable carries it: a whole number of CPUs, one at least, in decimal. */
const allowanceText = regex("^[1-9][0-9]*$")

/** An allowance a variable carries, or the failure of a broken parent that set one that is none. */
const allowanceGiven = (name: string, given: string): Width => {
	if (!allowanceText.test(given)) {
		throw new Error(`${name}=${given} is no CPU allowance: a whole number of CPUs it must be`)
	}
	return widthOf(Number(given))
}

/**
 * The CPU allowance of a process of no turbo run (inTurboRun), of `kernel`, the CPUs the kernel states of it, by the
 * TURBO_CONCURRENCY it is started under, as a unit or a shell narrows what it runs: `N%`, that share of them, rounded
 * down and one at least, the same N% of the same CPUs turbo reads it as (tasksOn), so a unit started at 4% on 64 CPUs
 * holds 2 and one at 25% holds 16; a count of tasks, which a process of no turbo run is no task of, or none, leaves it
 * them whole, so `TURBO_CONCURRENCY=1 toolchain-turbo run test` runs one task at a time on every CPU (metis's `watch`)
 * and toolchain-turbo started at 4 hands each of its four tasks a quarter of them. A concurrency turbo would refuse
 * fails the process (concurrencyUnder). Such a process read `N%` as its tasks at once and took its CPUs over them, so on
 * 64 CPUs 4% held 32, 2% all 64 and 100% one, a narrower percent a wider run, and toolchain-turbo started at 4 divided
 * itself by 4 before turbo divided its tasks' share again, holding 16 CPUs in all (S-RUNNER's probe, 2026-12-09).
 */
const startedAllowance = (kernel: Width): Width =>
	startedConcurrency().pipe(
		Option.filter((concurrency) => concurrency.kind === "share"),
		Option.match({ onNone: () => kernel, onSome: (share) => tasksOn(share, kernel) })
	)

/**
 * How many tasks a turbo run this process starts executes at once (devtools' runWidth, for toolchain-turbo, a process of
 * no turbo run), on `allowance`, its own CPUs (processors): the count of tasks the TURBO_CONCURRENCY it is started under
 * names; else turbo's configured concurrency (configuredConcurrency) on that allowance, under no TURBO_CONCURRENCY and
 * under a share alike, since a share names the run's allowance (startedAllowance), which it is spent on once. So a
 * unit started at 6.25% on 64 CPUs, in a repository configured at 100%, holds 4 CPUs and runs 4 independent tasks at
 * once on one each, where it read 6.25% again as its tasks, 6.25% of its 4 CPUs, one task at a time on all four, and a
 * gate of 26 independent tasks waited out their sum where its longest chain bounds it (GATE-PARALLEL, 2026-12-10:
 * grizzle's cold `pnpm check` at 6.25%, 368 CPU-s in 986 s).
 */
export const startedTasksAtOnce = (allowance: Width): Width =>
	tasksOn(
		startedConcurrency().pipe(
			Option.filter((concurrency) => concurrency.kind === "tasks"),
			Option.getOrElse(configuredConcurrency)
		),
		allowance
	)

/**
 * The CPU allowance of the run this process is of, undivided by its tasks: the allowance its turbo run's starter handed
 * its tasks (runAllowanceVariable); else what the kernel states of this process now (allowanceOf over cpuFactsAt the
 * machine's root), all of it for a task of a turbo run that handed none, and its share by the concurrency it is started
 * under for a process of no turbo run (startedAllowance), toolchain-turbo starting one among them.
 */
const runAllowanceHere = (): Width =>
	Option.match(variable(runAllowanceVariable), {
		onNone: () => {
			const kernel = allowanceOf(cpuFactsHere())
			return inTurboRun() ? kernel : startedAllowance(kernel)
		},
		onSome: (given) => allowanceGiven(runAllowanceVariable, given)
	})

/**
 * This process's CPU share: its run's, where the process that started it gave it one (allowanceVariable); else its
 * task's share of its run's allowance (runAllowanceHere) over the tasks its enclosing turbo run executes at once
 * (threadsPerTask, tasksAtOnceHere), so a test task beside three others of a `TURBO_CONCURRENCY=4 pnpm check` at an
 * allowance of 4 holds one CPU, never all four, and a process of no turbo run holds its run's whole allowance. A
 * variable that is no allowance is a broken parent's, and fails the process.
 */
const shareHere = (): Width =>
	Option.match(variable(allowanceVariable), {
		onNone: () => {
			const allowance = runAllowanceHere()
			return threadsPerTask(allowance, tasksAtOnceHere(allowance))
		},
		onSome: (given) => allowanceGiven(allowanceVariable, given)
	})

/**
 * The logical CPUs this process may keep busy at once, its task's share of its CPU allowance (shareHere), read once as
 * the module loads: the one source of every width a run takes, each tool's threads (devtools' toolRun), each test
 * pool's workers (testWorkers), and the V8 platform pool of each Node process the toolchain starts (nodePoolFlag).
 */
export const processors: Width = shareHere()

/** Node's flag that sizes a process's V8 platform pool, its background threads of garbage collection and compilation. */
const poolFlagOf = (pool: Width): string => `--v8-pool-size=${pool}`

/**
 * The flag that holds a Node process's V8 platform pool to this process's share (processors), where Node sizes it to the
 * machine's CPUs: on each Node process the toolchain starts, on its own command line, since NODE_OPTIONS does nothing in
 * this Node.
 */
export const nodePoolFlag = poolFlagOf(processors)

/**
 * The flag that holds the V8 platform pool of one of a run's `width` test workers to its share of this process's
 * processors, processors ÷ width (one at least), so a run holds as many background threads as it holds processors.
 * Each worker held a pool of every processor of its task, width times as many in all, and a case's guard reads each
 * one's CPU at its work's beginning (runner/work.ts ownRuntime): a worker of a run at 64 processors held about 48, and
 * their reads were two fifths of an inline case's CPU once its runtime's threads were named once (lane TOOLCHAIN2's
 * profiles of one steered climb, 2026-11-30).
 */
export const workerPoolFlag = (width: Width): string => poolFlagOf(widthOf(processors / width))

/**
 * How many test workers a run of `allowance` CPUs holds: half of them, and one at least (Bjorn, 2026-11-20: "they must
 * cut their cpu usage in half"). The machine is shared: many agents' suites run on it at once, now that the database
 * lock that ran one at a time is retired, and a run that took every CPU left each of them a share of a machine at a load
 * of hundreds. Each test file runs in a forked Node process of its own, one JavaScript thread, so a run of this many
 * processes holds half its CPUs at most.
 */
export const workersOf = (allowance: Width): Width => widthOf(allowance / 2)

/**
 * How many test workers a run holds: workersOf this process's CPU allowance (processors). Vitest's maxWorkers is this
 * number, and a suite tier that gives each worker a resource of its own (a cloned database, a claimed slot) creates and
 * claims this many, so one constant states the width everywhere: a mutation's pool, the width a cluster family's
 * members are sized for (pg/family.ts CheckoutFamily's width); a load alone takes its run's (loadWorkers). It lives in a
 * module of its own, which loads no Vitest, so a script that sizes such a resource reads it without installing Vitest.
 */
export const testWorkers: Width = workersOf(processors)

/**
 * The CPU allowance of the run this process is of, undivided by its tasks: the share a run's process gave it, which it
 * takes as its whole (allowanceVariable), else its turbo run's allowance, the kernel's, or its share of the kernel's by
 * the concurrency it is started under (runAllowanceHere).
 */
const runAllowance: Width = Option.match(variable(allowanceVariable), {
	onNone: runAllowanceHere,
	onSome: (share) => allowanceGiven(allowanceVariable, share)
})

/**
 * How many modules a load (`toolchain-test load`, runner/loads.ts) loads at once, each in a process of its own:
 * workersOf its run's allowance (runAllowance), never of its task's share (main's ruling, 2026-11-26, lane LOADFAST). A
 * load is its check's long tail: grizzle's is 1,135 processes of about a CPU-second each, and the check's other tasks
 * end within minutes, so a load held to its share of a check of 24 tasks at an allowance of 32, one CPU and one process,
 * kept every landing waiting 1h50m while the CPUs its siblings had left stood idle. So while its siblings run, a run
 * holds its tasks' shares, its allowance at most (threadsPerTask), and its load's processes beside them, half its
 * allowance: one and a half times its allowance at most (devtools' threads.test.ts); once only the load runs, half.
 */
export const loadWorkers: Width = workersOf(runAllowance)

/**
 * How many workers a run of `properties` properties holds: testWorkers, or fewer when it has fewer properties, one at
 * least, since a run never holds more workers than it has work (main's ruling, 2026-11-20): every worker a run holds
 * leases a slot of each cluster its needs reach for the run's life, so a lane's run of four properties that held
 * testWorkers leased 32 slots of a shared family where it needed 4, and twelve such runs queued two at a time on 5491.
 */
export const runWorkers = (properties: number): Width => widthOf(Math.min(testWorkers, properties))
