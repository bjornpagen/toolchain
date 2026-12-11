import { Array as Arr, Effect, FileSystem, Option, Schema, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { array, boolean, element, type Gen, int, option, weighted } from "#gen.ts"
import type { CheckoutDir } from "#mutate/checkout.ts"
import { allowanceVariable, runAllowanceVariable } from "#workers.ts"

/**
 * What the allowance properties (workers.test.ts) draw and make: a process's CPUs as the kernel states them, written as
 * the kernel's files in a tree of the case's own; and a unit of systemd's of the case's own limits, which reads its own
 * allowance as every process does.
 */

/**
 * What one cgroup of a process's ancestry states in its cpu.max: nothing, the file absent (its parent enables no cpu
 * controller for it); no quota, `max <period>`; or a quota of `quota` microseconds a `period`.
 */
type Limit =
	| Readonly<{ kind: "none" }>
	| Readonly<{ kind: "unbounded"; period: number }>
	| Readonly<{ kind: "quota"; quota: number; period: number }>

/**
 * A process's CPUs as a case draws them: Node's available parallelism; whether the system states /proc at all (macOS
 * does not); its affinity, runs of CPUs ascending and apart (each its first CPU and how many it holds); the cpu.max of
 * each cgroup of its ancestry, its own first and the hierarchy's root last, so its cgroup lies `levels.length - 1` deep;
 * and whether its /proc/self/cgroup names a cgroup v1 hierarchy before the unified one.
 */
type Tree = Readonly<{
	parallelism: number
	proc: boolean
	runs: Arr.NonEmptyReadonlyArray<readonly [first: number, count: number]>
	levels: Arr.NonEmptyReadonlyArray<Limit>
	legacy: boolean
}>

/** The periods a cpu.max states: systemd's 100 ms, and a shorter and a longer one. */
const periods = [100_000, 50_000, 1_000_000] as const

/**
 * The least quota the kernel takes a period, in microseconds (cgroup-v2.rst, cpu.max: its quota is at least 1 ms).
 *
 * @formatConstant the kernel's least CFS bandwidth quota, 1 ms
 */
const leastQuota = 1000

/** A quota of `period`: whole CPUs past the machine's and a remainder of any part of one, at least the kernel's least. */
const quotaOf =
	(period: number): Gen<Limit> =>
	(source) => {
		const cpus = source.draw(int(0, 80))
		const part = source.draw(element([0, leastQuota, period / 2, period - 1]))
		return { kind: "quota", quota: Math.max(leastQuota, cpus * period + part), period }
	}

/** One cgroup's cpu.max: none, no quota, or a quota, mostly a quota. */
const limit: Gen<Limit> = (source) => {
	const period = source.draw(element(periods))
	return source.draw(
		weighted<Limit>([
			[2, () => ({ kind: "none" })],
			[1, () => ({ kind: "unbounded", period })],
			[4, quotaOf(period)]
		])
	)
}

/** Every tree a case draws: one to three runs of CPUs, an ancestry of one to four cgroups, and a legacy line or none. */
export const trees: Gen<Tree> = (source) => {
	const drawn = source.draw(
		array((inner) => [inner.draw(int(0, 8)), inner.draw(int(1, 40))] as const, { min: 1, max: 3 })
	)
	const runs = Arr.map(drawn, ([gap, count], at) => {
		const before = Arr.reduce(Arr.take(drawn, at), 0, (end, [g, c]) => end + g + c + 1)
		return [before + gap, count] as const
	})
	const levels = source.draw(array(limit, { min: 1, max: 4 }))
	return {
		parallelism: source.draw(int(1, 200)),
		proc: source.draw(
			weighted<boolean>([
				[3, () => true],
				[1, () => false]
			])
		),
		runs: Arr.isReadonlyArrayNonEmpty(runs) ? runs : [[0, 1]],
		levels: Arr.isReadonlyArrayNonEmpty(levels) ? levels : [{ kind: "none" }],
		legacy: source.draw(boolean)
	}
}

/** The whole CPUs a cgroup's limit lets its tasks keep busy, or none where it sets no quota. */
const cpusOf = (level: Limit): Option.Option<number> =>
	level.kind === "quota" ? Option.some(Math.floor(level.quota / level.period)) : Option.none()

/** How many CPUs a tree's affinity names. */
export const affinityOf = (tree: Tree): number =>
	Arr.reduce(tree.runs, 0, (sum, [, count]) => sum + count)

/**
 * The bound a tree states before its quotas: Node's parallelism, never more than the affinity where the tree states /proc,
 * the parallelism alone where it states none.
 */
export const statedOf = (tree: Tree): number =>
	tree.proc ? Math.min(tree.parallelism, affinityOf(tree)) : tree.parallelism

/** The whole CPUs of each cgroup's quota a tree states: none where the tree states no /proc. */
export const quotasOf = (tree: Tree): ReadonlyArray<Option.Option<number>> =>
	tree.proc ? Arr.map(tree.levels, cpusOf) : Arr.map(tree.levels, () => Option.none())

/** A tree's affinity as the kernel lists it: `<first>` or `<first>-<last>` a run, joined by commas. */
const affinityList = (tree: Tree): string =>
	Arr.join(
		Arr.map(tree.runs, ([first, count]) =>
			count === 1 ? `${first}` : `${first}-${first + count - 1}`
		),
		","
	)

/** The cgroup at level `up` of a tree's ancestry (0 its own), as /proc/self/cgroup's path names it: `/` its root. */
const cgroupAt = (tree: Tree, up: number): string => {
	const depth = tree.levels.length - 1
	return Arr.join(
		Array.from({ length: depth - up }, (_, at) => `/level-${at + 1}.slice`),
		""
	)
}

/**
 * `tree` written as the kernel's files in a scratch directory made for the enclosing scope, which is returned: where it
 * states /proc, its proc/self/status (its affinity among the lines beside it, the mask before the list), its
 * proc/self/cgroup (the unified line, a legacy one before it where it draws one), and the cpu.max of each cgroup of its
 * ancestry that has one under sys/fs/cgroup; where it states none, the directory alone, as macOS has neither.
 */
export const treeWritten = (tree: Tree) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const root = yield* Effect.orDie(fs.makeTempDirectoryScoped({ prefix: "toolchain-cpus-" }))
		if (!tree.proc) {
			return root
		}
		const written = (file: string, text: string) =>
			fs
				.makeDirectory(process.getBuiltinModule("node:path").dirname(file), {
					recursive: true
				})
				.pipe(Effect.andThen(fs.writeFileString(file, text)), Effect.orDie)
		yield* written(
			`${root}/proc/self/status`,
			`Name:\tnode\nCpus_allowed:\tffffffff,ffffffff\nCpus_allowed_list:\t${affinityList(tree)}\nMems_allowed_list:\t0\n`
		)
		const own = cgroupAt(tree, 0)
		yield* written(
			`${root}/proc/self/cgroup`,
			`${tree.legacy ? "1:name=systemd:/legacy.slice\n" : ""}0::${Str.isEmpty(own) ? "/" : own}\n`
		)
		yield* Effect.forEach(
			tree.levels,
			(level, up) =>
				level.kind === "none"
					? Effect.void
					: written(
							`${root}/sys/fs/cgroup${cgroupAt(tree, up)}/cpu.max`,
							level.kind === "quota" ? `${level.quota} ${level.period}\n` : `max ${level.period}\n`
						),
			{ discard: true }
		)
		return root
	})

/**
 * A unit's own limits in a live case: its quota as systemd's CPUQuota states it, a percent of one CPU, and the CPUs of
 * its affinity (CPUAffinity, from CPU 0), each where it states one.
 */
type UnitLimits = Readonly<{ quota: Option.Option<number>; affinity: Option.Option<number> }>

/**
 * Every live case: a quota of half a CPU, one or two, or none, and an affinity of one or two CPUs or none, each a bound
 * well below any machine's that runs the toolchain's tests, so its affinity is smaller than the machine's CPUs.
 */
export const unitLimits: Gen<UnitLimits> = (source) => ({
	quota: source.draw(option(element([50, 100, 200]))),
	affinity: source.draw(option(int(1, 2)))
})

/**
 * The widths a process derives of itself (workers.ts), as a unit prints them, as JSON: its CPU allowance, its test
 * workers, the workers of a run of no property, and the threads of one task among more tasks than it has CPUs.
 */
const UnitWidthsJson = Schema.fromJsonString(
	Schema.Struct({
		processors: Schema.Finite,
		testWorkers: Schema.Finite,
		runOfNone: Schema.Finite,
		threadsAmongMore: Schema.Finite
	})
)

/**
 * The widths a transient unit of systemd's with `limits` derives of itself (UnitWidthsJson): workers.ts of the testing
 * package at `checkout` (Checkout.dir, so a kill's mutant on disk is what it loads) loaded in a Node process the unit
 * runs (`systemd-run --user --wait --pipe`), which no process of a run started, so no allowance is given it and it
 * reads its own (its affinity and every cpu.max of its ancestry), printed and read back here.
 */
export const unitWidths = (checkout: CheckoutDir, limits: UnitLimits) =>
	Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const workers = process
			.getBuiltinModule("node:url")
			.pathToFileURL(`${checkout}/src/workers.ts`).href
		const properties = [
			...Option.match(limits.quota, {
				onNone: () => [],
				onSome: (percent) => ["-p", `CPUQuota=${percent}%`]
			}),
			...Option.match(limits.affinity, {
				onNone: () => [],
				onSome: (cpus) => ["-p", `CPUAffinity=0-${cpus - 1}`]
			})
		]
		const printed = yield* Effect.orDie(
			spawner.string(
				ChildProcess.make("systemd-run", [
					"--user",
					"--quiet",
					"--wait",
					"--pipe",
					"--collect",
					...properties,
					"--",
					process.execPath,
					"--disable-warning=ExperimentalWarning",
					"--input-type=module",
					"--eval",
					`import { processors, runWorkers, testWorkers, threadsPerTask, widthOf } from "${workers}"\nconsole.log(JSON.stringify({ processors, testWorkers, runOfNone: runWorkers(0), threadsAmongMore: threadsPerTask(processors, widthOf(processors + 1)) }))`
				])
			)
		)
		return yield* Effect.orDie(Schema.decodeEffect(UnitWidthsJson)(Str.trim(printed)))
	})

/**
 * A count a run's widths are derived beside: the properties a run holds, the tasks a turbo run executes at once, the
 * trials of a mutation run, and the weights (properties) of a run's kinds of workers, none of them bounded below.
 */
type Counts = Readonly<{
	properties: number
	tasks: number
	trials: number
	weights: Arr.NonEmptyReadonlyArray<number>
}>

/** Every count a case draws beside its tree: each from none to past any allowance the trees state. */
export const widthCounts: Gen<Counts> = (source) => {
	const weights = source.draw(array(int(0, 12), { min: 1, max: 4 }))
	return {
		properties: source.draw(int(0, 40)),
		tasks: source.draw(int(0, 400)),
		trials: source.draw(int(0, 40)),
		weights: Arr.isReadonlyArrayNonEmpty(weights) ? weights : [0]
	}
}

/** A concurrency as turbo reads one (TURBO_CONCURRENCY): a count of tasks, or a share of the processors in percent. */
type Concurrency =
	| Readonly<{ kind: "count"; tasks: number }>
	| Readonly<{ kind: "share"; percent: number }>

/**
 * Where a process derives its widths of itself (workers.ts processors), and the TURBO_CONCURRENCY it is started under: a
 * process of no turbo run, as a unit or a shell starts one, toolchain-turbo among them, under a concurrency or none; a
 * task of a turbo run (TURBO_HASH, which turbo sets for every task), handed its run's allowance by the run's starter
 * (TURBO_TOOLCHAIN_CPU_ALLOWANCE) or none, under a concurrency always, since a task under none reads turbo's
 * configuration in its directory (`turbo config`), which no case's holds; or a process a run's process started, given
 * its share (TOOLCHAIN_CPU_ALLOWANCE), under a concurrency or none.
 */
type Placed =
	| Readonly<{ kind: "outside"; concurrency: Option.Option<Concurrency> }>
	| Readonly<{ kind: "task"; handed: Option.Option<number>; concurrency: Concurrency }>
	| Readonly<{ kind: "given"; share: number; concurrency: Option.Option<Concurrency> }>

/**
 * Every concurrency a case starts a process under: one task at a time and four, and a share of the processors past
 * each bound a share meets: one percent, less than one CPU on any machine of fewer than a hundred; four; an eighth, a
 * fraction of a percent in its text; a quarter; and all.
 */
const concurrencies = element<Concurrency>([
	{ kind: "count", tasks: 1 },
	{ kind: "count", tasks: 4 },
	{ kind: "share", percent: 1 },
	{ kind: "share", percent: 4 },
	{ kind: "share", percent: 12.5 },
	{ kind: "share", percent: 25 },
	{ kind: "share", percent: 100 }
])

/**
 * Every setting a case runs: a process of no turbo run, a task of a turbo run handed an allowance of 4 or none, and a
 * process given a share of 3, each under every concurrency, and the process of no run and the given one under none.
 */
export const placings: Gen<Placed> = (source) => {
	const kind = source.draw(element(["outside", "task", "given"] as const))
	switch (kind) {
		case "outside":
			return { kind, concurrency: source.draw(option(concurrencies)) }
		case "task":
			return {
				kind,
				handed: source.draw(element([Option.none(), Option.some(4)] as const)),
				concurrency: source.draw(concurrencies)
			}
		case "given":
			return { kind, share: 3, concurrency: source.draw(option(concurrencies)) }
	}
}

/** A concurrency as TURBO_CONCURRENCY carries it: `N` or `N%`. */
const concurrencyText = (concurrency: Concurrency): string =>
	concurrency.kind === "count" ? `${concurrency.tasks}` : `${concurrency.percent}%`

/** The variables a process of `placed` is started with, and none beside them. */
const placedVariables = (placed: Placed): Readonly<Record<string, string>> => {
	const concurrency = (given: Option.Option<Concurrency>) =>
		Option.match(given, {
			onNone: () => ({}),
			onSome: (named) => ({ TURBO_CONCURRENCY: concurrencyText(named) })
		})
	switch (placed.kind) {
		case "outside":
			return concurrency(placed.concurrency)
		case "task":
			return {
				...concurrency(Option.some(placed.concurrency)),
				TURBO_HASH: "0123456789abcdef",
				...Option.match(placed.handed, {
					onNone: () => ({}),
					onSome: (handed) => ({ [runAllowanceVariable]: `${handed}` })
				})
			}
		case "given":
			return { ...concurrency(placed.concurrency), [allowanceVariable]: `${placed.share}` }
	}
}

/** The CPUs a share of `percent` of `cpus` comes to, as turbo's documentation states a share: rounded down, one at least. */
const shareOfCpus = (percent: number, cpus: number): number =>
	Math.max(1, Math.floor((cpus * percent) / 100))

/**
 * A process's run's allowance and the tasks at once it is one of, as the specification states them on `kernel` CPUs,
 * the kernel's statement of its own: for a process of no turbo run the share its concurrency names of them (all of them
 * under a count or none), and one task; for a task the allowance its run handed it, or the kernel's, and its
 * concurrency's count or its share of that allowance; for a given process its share, and one task.
 */
const runOf = (placed: Placed, kernel: number): readonly [allowance: number, tasks: number] => {
	switch (placed.kind) {
		case "outside":
			return [
				Option.match(placed.concurrency, {
					onNone: () => kernel,
					onSome: (named) => (named.kind === "share" ? shareOfCpus(named.percent, kernel) : kernel)
				}),
				1
			]
		case "task": {
			const handed = Option.getOrElse(placed.handed, () => kernel)
			return [
				handed,
				placed.concurrency.kind === "share"
					? shareOfCpus(placed.concurrency.percent, handed)
					: placed.concurrency.tasks
			]
		}
		case "given":
			return [placed.share, 1]
	}
}

/**
 * The widths the specification states a process of `placed` derives on `kernel` CPUs: its share, its run's allowance
 * (runOf) over the tasks at once it is one of, rounded down and one at least; its test workers, half its share; and its
 * load's processes, half its run's allowance, each one at least.
 */
export const statedWidths = (placed: Placed, kernel: number) => {
	const [run, tasks] = runOf(placed, kernel)
	const share = Math.max(1, Math.floor(run / tasks))
	return {
		processors: share,
		testWorkers: Math.max(1, Math.floor(share / 2)),
		loadWorkers: Math.max(1, Math.floor(run / 2))
	}
}

/** The widths a placed process derives of itself (workers.ts), as it prints them, as JSON. */
const PlacedWidthsJson = Schema.fromJsonString(
	Schema.Struct({
		processors: Schema.Finite,
		testWorkers: Schema.Finite,
		loadWorkers: Schema.Finite
	})
)

/**
 * The widths a process of `placed` derives of itself: workers.ts of the testing package at `checkout` (Checkout.dir,
 * so a kill's mutant on disk is what it loads) loaded in a Node process started with the setting's variables alone
 * (extendEnv false, so none of the run's own, its TURBO_HASH or its share among them, reaches it), its share
 * (processors), its test pool's workers (testWorkers) and its load's processes (loadWorkers), printed and read back
 * here.
 */
export const placedWidths = (checkout: CheckoutDir, placed: Placed) =>
	Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const workers = process
			.getBuiltinModule("node:url")
			.pathToFileURL(`${checkout}/src/workers.ts`).href
		const printed = yield* Effect.orDie(
			spawner.string(
				ChildProcess.make(
					process.execPath,
					[
						"--disable-warning=ExperimentalWarning",
						"--input-type=module",
						"--eval",
						`import { loadWorkers, processors, testWorkers } from "${workers}"\nconsole.log(JSON.stringify({ processors, testWorkers, loadWorkers }))`
					],
					{ env: placedVariables(placed), extendEnv: false }
				)
			)
		)
		return yield* Effect.orDie(Schema.decodeEffect(PlacedWidthsJson)(Str.trim(printed)))
	})
