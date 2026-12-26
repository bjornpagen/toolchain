import { Array as Arr, Option, Order, Result, Schema, String as Str } from "effect"
import type { RunBudget } from "#runner/config.ts"
import { counted } from "#runner/counted.ts"
import { unwatched } from "#runner/observe.ts"
import type { ChildrenCpu } from "#runner/protocol.ts"
import { labelOf, type Stack } from "#runner/stack.ts"

/**
 * What a run cost, as `toolchain-test run` reports it after its verdicts: in CPU and in wall time.
 *
 * CPU: every process's work (cpu.ts Cpu: what it ran in user mode, which no load moves by the kernel's work for the
 * machine) as each measured its own (process.cpuUsage), attributed where it was spent. A
 * worker measures each case it runs (the CPU its process took while the case ran), each readying (its property's module
 * imported and needs opened, the module's first property on a worker paying the import), what it took to start, and
 * its CPU so far with each unit it finishes; beside each readying and each unit, the CPU of the children the worker
 * waited for meanwhile (a compiler, a program, git, psql that a case or a need ran), which its own reading leaves out;
 * the parent measures its own (loading, discovery, every search's state machine, scheduling, messaging). So a
 * property's CPU is its cases', its readyings' and their children's, and what is left of a worker's CPU (messaging,
 * collection between cases, its time after its last report) is the workers' own line.
 *
 * Wall time: what a property held the workers, and how its search spent its own time. A case that waits (on a database,
 * a child, a lock) spends wall time its CPU does not show: grizzle's database tier at 5374a0575 ran 343 minutes while
 * its workers' CPU, all of them together, came to 380 minutes, so CPU alone hid which properties the run waited for
 * (~/.cache/trunk-cache/grizzle/xdg/toolchain-test/runs/2219874524-2251814.json). A property's wall time on the
 * workers is its units' (each from the moment its worker started it, given it or done with the unit before, to its
 * answer, or to its worker's end for a unit the worker died in, its readyings in that span taken out, on the parent's
 * clock, the measure the scheduling weighs a unit's work by) and its readyings' (as its workers measured them). Every
 * search of a run starts at once, so the time from a search's start to its verdict is where its last round stood in
 * the run's queue, never what it cost (grizzle's census 9: print-once's verdict at 3,188 s for 3.7 s on the workers);
 * a property's timeline (Timeline) states its own time instead, part by part: each round of its search (Evaluator),
 * its longest unit's span on a worker, its readying included, which summed over its rounds is its chain's critical
 * path, and the rest of the round's wall time, from queued to its last unit read, its time queued.
 */

/**
 * @formatConstant Linux's /proc/<pid>/stat: its fields after the command's closing parenthesis, from the third (the
 * state), the children's user time the 16th; and USER_HZ, the clock ticks a second every time there is counted in,
 * which Linux fixes at 100 for every program whatever the kernel's own tick.
 */
const PROC_STAT = {
	path: "/proc/self/stat",
	firstField: 3,
	user: 16,
	ticksPerSecond: 100
} as const

/** Milliseconds in a second. */
const millisPerSecond = 1000

/** node:fs's read as it was before any guard: the runner's own read of /proc, never a property's (runner/observe.ts). */
const { readFileSync } = unwatched

/**
 * The work (ms, cpu.ts Cpu: their user time) of the children of this process that it has waited for, as Linux states it
 * in /proc/self/stat; none on a system that has no such file.
 */
export const childrenCpuNow = (): Option.Option<number> =>
	Result.try(() => readFileSync(PROC_STAT.path, "utf8")).pipe(
		Result.getSuccess,
		Option.flatMap((stat) =>
			Option.flatMap(Str.lastIndexOf(")")(stat), (closing) => {
				const fields = Str.split(" ")(Str.trim(Str.slice(closing + 1)(stat)))
				const ticks = (field: number) => Number(fields[field - PROC_STAT.firstField])
				const total = ticks(PROC_STAT.user)
				return Number.isFinite(total)
					? Option.some((total * millisPerSecond) / PROC_STAT.ticksPerSecond)
					: Option.none()
			})
		)
	)

/** The CPU the children took between two readings, as a message states it. */
export const childrenSince = (before: Option.Option<number>): ChildrenCpu =>
	childrenCpuNow().pipe(
		Option.zipWith(before, (now, then) => now - then),
		Option.match({
			onNone: () => ({ kind: "unstated" }),
			onSome: (millis) => ({ kind: "stated", millis })
		})
	)

/**
 * One property's run on a pool as the report counts it: its label, its cases, their CPU, its readyings' CPU, the CPU of
 * the children its cases and readyings ran, the wall time its units and its readyings held the pool's workers (ms), the
 * CPU of each of its imports (a worker's own CPU in importing its module as it readied it, printed and never judged:
 * it moves with the machine's load) and the modules each loads (runner/resolutions.ts modulesLoadedBy, what the run's
 * import budget bounds), and the CPU of the backends its worker's
 * sessions opened, as the worker counted them (runner/work.ts sessionsSpent); and of its cases alone, their children's
 * and their backends' as the worker counted them as each unit ended, what the run part holds beside its cases' CPU
 * (ms); and its search's rounds (each a call of the evaluator), their longest units' spans on the workers summed (its
 * chain's critical path), and the rest of their wall time, queued (ms).
 */
export type PropertyUsage = Readonly<{
	label: string
	cases: number
	casesCpu: number
	readyingCpu: number
	childrenCpu: number
	casesWall: number
	readyingWall: number
	imports: ReadonlyArray<number>
	modules: ReadonlyArray<number>
	backends: number
	casesChildrenCpu: number
	casesBackends: number
	rounds: number
	chainWall: number
	queuedWall: number
}>

/** A property's usage of no case, no readying and no time, which every cost it spent adds to. */
export const unused = (label: string): PropertyUsage => ({
	label,
	cases: 0,
	casesCpu: 0,
	readyingCpu: 0,
	childrenCpu: 0,
	casesWall: 0,
	readyingWall: 0,
	imports: [],
	modules: [],
	backends: 0,
	casesChildrenCpu: 0,
	casesBackends: 0,
	rounds: 0,
	chainWall: 0,
	queuedWall: 0
})

/** Two usages of one property, summed. */
export const summed = (before: PropertyUsage, cost: PropertyUsage): PropertyUsage => ({
	label: before.label,
	cases: before.cases + cost.cases,
	casesCpu: before.casesCpu + cost.casesCpu,
	readyingCpu: before.readyingCpu + cost.readyingCpu,
	childrenCpu: before.childrenCpu + cost.childrenCpu,
	casesWall: before.casesWall + cost.casesWall,
	readyingWall: before.readyingWall + cost.readyingWall,
	imports: [...before.imports, ...cost.imports],
	modules: [...before.modules, ...cost.modules],
	backends: before.backends + cost.backends,
	casesChildrenCpu: before.casesChildrenCpu + cost.casesChildrenCpu,
	casesBackends: before.casesBackends + cost.casesBackends,
	rounds: before.rounds + cost.rounds,
	chainWall: before.chainWall + cost.chainWall,
	queuedWall: before.queuedWall + cost.queuedWall
})

/**
 * A property's timeline in a run, every time in ms, its own and never its place in the run (usage.ts's head): its time
 * queued (each round's wall time but its longest unit's span on a worker, summed over its rounds), its wall time on the
 * workers (its units' and its readyings'), its CPU (its cases', its readyings' and their children's), and its chain:
 * how many rounds its search ran, one after another, and their critical path, each round's longest unit's span on a
 * worker summed. Rounds out at once (an exploration's floor beside its rotating stream's opening) are one round of its
 * chain, their longest unit's span its length (runner/pool.ts stages), so its time queued and its chain together are
 * its search's time in the pool, and what is left of its time to its verdict is its own steering between rounds.
 */
export type Timeline = Readonly<{
	queued: number
	onWorker: number
	cpu: number
	rounds: number
	chain: number
}>

/** A property's timeline (Timeline), from what its pools measured of it. */
export const timelineOf = (usage: PropertyUsage): Timeline => ({
	queued: usage.queuedWall,
	onWorker: usage.casesWall + usage.readyingWall,
	cpu: usage.casesCpu + usage.readyingCpu + usage.childrenCpu,
	rounds: usage.rounds,
	chain: usage.chainWall
})

/**
 * A property's run as the report reads it beside its usage: its identity and its stack, which its label names
 * (runner/stack.ts labelOf, `<id>` or `<id>@small-stack`).
 */
type Landed = Readonly<{ id: string; stack: Stack }>

/**
 * One worker process: the CPU it took to start (ms), and its CPU when it last reported (ms), which every message that
 * told its pool a part of it told (protocol.ts FromWorker), so it holds every part its pool holds of it: its start's,
 * its properties' readying there, their cases' and their runs again. What a report states as the workers' rest
 * (workersOther), the workers' CPU less those parts, is therefore none or more, where a worker whose last message was a
 * retire's answer once left its run again in the parts and out of the whole (a run of resources.test.ts
 * pollLoopIsHung alone, 2026-12-26: workers 513.3 ms, starting 170.5 ms, readying 197.5 ms, cases 172.5 ms, the rest
 * stated as -27.2 ms; the same run since: 502.7 ms, 186.6 ms, 192.7 ms, 91.2 ms, the rest 32.3 ms).
 */
type WorkerUsage = Readonly<{ started: number; reported: number }>

/**
 * Whether the workers' systems stated their children's CPU: every reading did, or one did not (a system with no
 * /proc), and the children's CPU the report states is then a part of it at most.
 */
export type ChildrenStated = "stated" | "unstated"

/**
 * What a pool's workers measured: each property's run, each worker process the pool forked, and whether every reading
 * of their children's CPU was stated.
 */
export type PoolUsage = Readonly<{
	properties: ReadonlyArray<PropertyUsage>
	workers: ReadonlyArray<WorkerUsage>
	children: ChildrenStated
}>

/**
 * What a run measured: the parent's CPU, and of it what it spent opening the run's run needs (runner/runs.ts
 * openedRuns), which their own budgets bound, and what it spent while its pools ran (`pooled`, from the first pool's
 * fork to the last property's end: forking, feeding and watching each worker, and steering each search, whose cases
 * the workers run), which grows with the workers the run forks and is none of its work (ms); and every pool's.
 */
export type RunUsage = Readonly<{ parent: number; runNeeds: number; pooled: number } & PoolUsage>

/**
 * One line of the report, every time in ms: a property's label and cases; its CPU (its cases', its readyings' and
 * their children's) and its cases' CPU per case; its imports' CPU and the modules each loads; its session backends' CPU (runner/work.ts sessionsSpent); its wall time on the workers (its units' and its readyings'), its
 * units' wall time per case, its share of every property's wall time on the workers and the share of every line before
 * it too; and the rest of its timeline (Timeline): its time queued, its rounds and its chain's critical path.
 */
const UsageRow = Schema.Struct({
	label: Schema.String,
	cases: Schema.Finite,
	cpu: Schema.Finite,
	casesCpu: Schema.Finite,
	readyingCpu: Schema.Finite,
	childrenCpu: Schema.Finite,
	cpuPerCase: Schema.Finite,
	imports: Schema.Array(Schema.Finite),
	modules: Schema.Array(Schema.Finite),
	backends: Schema.Finite,
	casesChildrenCpu: Schema.Finite,
	casesBackends: Schema.Finite,
	wall: Schema.Finite,
	casesWall: Schema.Finite,
	readyingWall: Schema.Finite,
	wallPerCase: Schema.Finite,
	wallShare: Schema.Finite,
	wallCumulative: Schema.Finite,
	queued: Schema.Finite,
	rounds: Schema.Finite,
	chain: Schema.Finite
})

/**
 * The report a run's usage gives: its CPU in all (ms), by where it was spent (the parent, and of it its run needs'
 * opens and its pools' span; the workers', in starting (and each worker's start, what the toolchain's own suite holds to
 * its budget), readying, cases and the rest; the children the workers waited for, and whether
 * every reading of them was stated); the CPU of the PostgreSQL backends its workers' sessions opened (`backends`), each
 * read off its process by the worker that holds it, which no process of the run holds; its CPU with theirs
 * (`metered`); the part of it no width of the run changes (`run`, what its run budget bounds): the parent's outside its
 * run needs' opens and its pools' span, and the cases', their children's and their backends' as the workers counted
 * them, each worker's first case of each property at what it spends warm (protocol.ts Rerun); every
 * property's wall time on the workers, summed (ms); and each property's row, the longest on the workers first.
 */
const UsageReport = Schema.Struct({
	total: Schema.Finite,
	metered: Schema.Finite,
	run: Schema.Finite,
	backends: Schema.Finite,
	parent: Schema.Finite,
	runNeeds: Schema.Finite,
	pooled: Schema.Finite,
	workers: Schema.Finite,
	workersStarted: Schema.Finite,
	workerStarts: Schema.Array(Schema.Finite),
	readying: Schema.Finite,
	cases: Schema.Finite,
	workersOther: Schema.Finite,
	children: Schema.Finite,
	childrenStated: Schema.Literals(["stated", "unstated"]),
	wall: Schema.Finite,
	rows: Schema.Array(UsageRow)
})

export type UsageReport = typeof UsageReport.Type

/** A run's report as its JSON file holds it: the package root, the run's seed and its wall time (ms) beside it. */
const UsageRecord = Schema.Struct({
	root: Schema.String,
	seed: Schema.Finite,
	millis: Schema.Finite,
	report: UsageReport
})

/** A run's report as JSON text. */
export const usageJson = Schema.encodeEffect(Schema.fromJsonString(UsageRecord))

/**
 * Each property run's usage: what every pool spent on its label (a property on one stack) summed, as pools report each
 * its own, none for a run of no case.
 */
const usageOf = (
	landed: ReadonlyArray<Landed>,
	pooled: ReadonlyArray<PropertyUsage>
): ReadonlyArray<PropertyUsage> => {
	const byLabel = new Map<string, PropertyUsage>()
	for (const one of pooled) {
		byLabel.set(one.label, summed(byLabel.get(one.label) ?? unused(one.label), one))
	}
	return Arr.map(landed, (ran) => {
		const label = labelOf(ran.id, ran.stack)
		return byLabel.get(label) ?? unused(label)
	})
}

/** A property's wall time on the workers beside its label, as the report sorts them. */
type Held = Readonly<{ label: string; wall: number }>

/** By wall time on the workers, longest first, then by label. */
const longestFirst = Order.combine(
	Order.mapInput(Order.flip(Order.Number), (row: Held) => row.wall),
	Order.mapInput(Order.String, (row: Held) => row.label)
)

/** A part of a whole, none of none. */
const per = (part: number, whole: number) => (whole > 0 ? part / whole : 0)

/** A run's usage as its report states it, a row for every property run that `landed`. */
export const reportOf = (usage: RunUsage, landed: ReadonlyArray<Landed>): UsageReport => {
	const properties = usageOf(landed, usage.properties)
	const workers = Arr.reduce(usage.workers, 0, (sum, worker) => sum + worker.reported)
	const workersStarted = Arr.reduce(usage.workers, 0, (sum, worker) => sum + worker.started)
	const cases = Arr.reduce(properties, 0, (sum, one) => sum + one.casesCpu)
	const readying = Arr.reduce(properties, 0, (sum, one) => sum + one.readyingCpu)
	const children = Arr.reduce(properties, 0, (sum, one) => sum + one.childrenCpu)
	const backends = Arr.reduce(properties, 0, (sum, one) => sum + one.backends)
	const wall = Arr.reduce(properties, 0, (sum, one) => sum + one.casesWall + one.readyingWall)
	const sorted = Arr.sort(
		Arr.map(properties, (one) => ({ ...one, wall: one.casesWall + one.readyingWall })),
		longestFirst
	)
	const [, rows] = Arr.mapAccum(sorted, 0, (before, one) => {
		const share = per(one.wall, wall)
		return [
			before + share,
			{
				label: one.label,
				cases: one.cases,
				cpu: one.casesCpu + one.readyingCpu + one.childrenCpu,
				casesCpu: one.casesCpu,
				readyingCpu: one.readyingCpu,
				childrenCpu: one.childrenCpu,
				cpuPerCase: per(one.casesCpu, one.cases),
				imports: one.imports,
				modules: one.modules,
				backends: one.backends,
				casesChildrenCpu: one.casesChildrenCpu,
				casesBackends: one.casesBackends,
				wall: one.wall,
				casesWall: one.casesWall,
				readyingWall: one.readyingWall,
				wallPerCase: per(one.casesWall, one.cases),
				wallShare: share,
				wallCumulative: before + share,
				queued: one.queuedWall,
				rounds: one.rounds,
				chain: one.chainWall
			}
		] as const
	})
	const casesSpent = Arr.reduce(
		properties,
		0,
		(sum, one) => sum + one.casesCpu + one.casesChildrenCpu + one.casesBackends
	)
	return {
		total: usage.parent + workers + children,
		metered: usage.parent + workers + children + backends,
		run: usage.parent - usage.runNeeds - usage.pooled + casesSpent,
		backends,
		parent: usage.parent,
		runNeeds: usage.runNeeds,
		pooled: usage.pooled,
		workersStarted,
		workerStarts: Arr.map(usage.workers, (worker) => worker.started),
		readying,
		cases,
		workersOther: workers - workersStarted - readying - cases,
		workers,
		children,
		childrenStated: usage.children,
		wall,
		rows
	}
}

/** Seconds from milliseconds, as the report prints them. */
const seconds = (millis: number) => `${(millis / 1000).toFixed(1)} s`

/** A share as a percentage. */
const percent = (share: number) => `${(share * 100).toFixed(1)}%`

/** What the report says of the workers' children: their CPU, or that their systems did not state it all. */
const childrenText = (report: UsageReport): string => {
	switch (report.childrenStated) {
		case "stated":
			return `their children ${seconds(report.children)}`
		case "unstated":
			return `their children ${seconds(report.children)} where stated (this system does not state every child's CPU)`
	}
}

/**
 * How many properties the report prints, the longest on the workers first: a run's tail is a few properties, and the
 * run's JSON holds every one.
 */
const PRINTED_LONGEST = 20

/**
 * The report's lines: the run's CPU and where it went; every property's wall time on the workers; then the longest
 * properties on the workers, one line each, with its share of every property's wall time and the share of every line
 * above it too, its cases and its units' wall time per case, its CPU, its time queued and its chain.
 */
export const usageLines = (report: UsageReport): ReadonlyArray<string> => [
	`CPU ${seconds(report.total)}: parent ${seconds(report.parent)}, workers ${seconds(report.workers)} (starting ${seconds(report.workersStarted)}, readying ${seconds(report.readying)}, cases ${seconds(report.cases)}, the rest ${seconds(report.workersOther)}), ${childrenText(report)}; its backends ${seconds(report.backends)}, ${seconds(report.metered)} with them, ${seconds(report.run)} of it beyond the workers' starts and readyings, the run needs' opens and the pools' span, what its run budget bounds`,
	`wall time on the workers ${seconds(report.wall)}, the ${Math.min(PRINTED_LONGEST, report.rows.length)} longest of ${counted(report.rows.length, "property", "properties")}:`,
	...Arr.map(
		Arr.take(report.rows, PRINTED_LONGEST),
		(row) =>
			`  ${percent(row.wallShare)} (${percent(row.wallCumulative)}) ${seconds(row.wall)}: ${counted(row.cases, "case", "cases")} at ${row.wallPerCase.toFixed(1)} ms, readying ${seconds(row.readyingWall)}; CPU ${seconds(row.cpu)}; queued ${seconds(row.queued)}; its chain ${counted(row.rounds, "round", "rounds")}, ${seconds(row.chain)}; ${row.label}`
	)
]

/**
 * A run's CPU against its budget: within both parts, or over one or both, with a line for each part it went past
 * saying by how much.
 */
type Spent =
	| Readonly<{ kind: "within" }>
	| Readonly<{ kind: "over"; lines: Arr.NonEmptyReadonlyArray<string> }>

/**
 * Whether the run stays within both parts of `budget`, its test.config.ts's: its CPU beyond its workers' starts and
 * readyings and its run needs' opens (`run`) within the run part, and every import of every property's module within
 * the import part, the modules it loads counted (structural, so the same import is judged alike whatever the machine's
 * load); a line for the run part past it and one for each property whose largest import went past, its CPU stated beside.
 */
export const spentOf = (report: UsageReport, budget: RunBudget): Spent => {
	const lines = [
		...(report.run > budget.run
			? [
					`over its run budget: the run spent ${seconds(report.run)} of CPU beyond its workers' starts and readyings, its run needs' opens and its pools' span (its parent's and its cases', their children's and backends' among it), its test.config.ts's run budget ${seconds(budget.run)}`
				]
			: []),
		...Arr.flatMap(report.rows, (row) => {
			const most = Arr.reduce(row.modules, 0, (larger, one) => Math.max(larger, one))
			const cpu = Arr.reduce(row.imports, 0, (larger, one) => Math.max(larger, one))
			return most > budget.modules
				? [
						`over its import budget: ${row.label}'s module loads ${counted(most, "module", "modules")} as a worker imports it, its test.config.ts's import budget ${String(budget.modules)} (its import took ${seconds(cpu)} of CPU)`
					]
				: []
		})
	]
	return Arr.isReadonlyArrayNonEmpty(lines) ? { kind: "over", lines } : { kind: "within" }
}

/** What a property's verdict line adds as it lands: its timeline (Timeline), part by part. */
export const timelineText = (timeline: Timeline): string =>
	`queued ${seconds(timeline.queued)}, ${seconds(timeline.onWorker)} on the workers, CPU ${seconds(timeline.cpu)}; its chain ${counted(timeline.rounds, "round", "rounds")}, ${seconds(timeline.chain)}`
