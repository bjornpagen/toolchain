/**
 * A process's CPU allowance (workers.ts), the one source of every width a run takes: read from the kernel's files, it
 * is the CPUs the process's affinity names, never more than the whole CPUs the tightest cpu.max of any cgroup from its
 * own to the hierarchy's root lets its tasks keep busy, and one at least, whatever cgroups between them state no quota
 * or no cpu.max at all, a quota of part of a CPU among them, and whatever legacy hierarchy /proc/self/cgroup names
 * beside the unified one; a unit of systemd's, which no process of a run started, reads no more than its own quota
 * and affinity let it keep busy, half a CPU's quota among them; a process of no turbo run holds the share of its
 * allowance the TURBO_CONCURRENCY it is started under names (N%, rounded down and one at least; all of it under a count
 * or none), a task of a turbo run (TURBO_HASH) its run's allowance over the tasks its concurrency counts, and a process
 * given its share that share, each one's test workers half its share and its load's processes half its run's
 * allowance; and every width derived from any allowance and any count beside it (no property, no task, no trial) is a
 * whole number, one at least (widthOf), in a unit as in a drawn tree. Oracle: the specification, stated in the checks
 * (the allowance computed from the drawn numbers, never from the files' text; a placed process's widths from the
 * kernel's allowance of this process, never a count of a machine's), and the unit's own limits as systemd was given them.
 */
import { Array as Arr, Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { finite } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { shareOf } from "#mutate/schedule.ts"
import { property } from "#property.ts"
import { lanesOf } from "#runner/pool.ts"
import {
	affinityOf,
	placedWidths,
	placings,
	quotasOf,
	statedOf,
	statedWidths,
	treeWritten,
	trees,
	unitLimits,
	unitWidths,
	widthCounts
} from "#workers.fixtures.ts"
import {
	allowanceOf,
	cpuFactsAt,
	cpuFactsHere,
	runWorkers,
	threadsPerTask,
	widthOf,
	workersOf
} from "#workers.ts"

export const anAllowanceIsTheTightestBoundAboveIt = property.explore(trees, {
	needs: {},
	situations: [
		"a quota binds below the affinity",
		"a cgroup's own quota binds below an ancestor's",
		"an ancestor's quota binds below one under it",
		"a cgroup with no cpu.max between two that have one",
		"a quota of less than one CPU",
		"an affinity of several runs",
		"a system that states no /proc",
		"Node's parallelism binds below the affinity"
	],
	check: (_resources, c) => (tree) =>
		Effect.scoped(
			Effect.gen(function* () {
				const quotas = quotasOf(tree)
				const bound = Arr.reduce(Arr.getSomes(quotas), statedOf(tree), (least, cpus) =>
					Math.min(least, cpus)
				)
				if (!tree.proc) {
					c.note("a system that states no /proc")
				}
				if (tree.proc && tree.parallelism < affinityOf(tree)) {
					c.note("Node's parallelism binds below the affinity")
				}
				if (bound < statedOf(tree)) {
					c.note("a quota binds below the affinity")
				}
				const binding = Arr.findFirstIndex(quotas, (cpus) => Option.contains(cpus, bound))
				if (
					Option.exists(binding, (at) =>
						Arr.some(Arr.drop(quotas, at + 1), (cpus) =>
							Option.exists(cpus, (above) => above > bound)
						)
					)
				) {
					c.note("a cgroup's own quota binds below an ancestor's")
				}
				if (
					Option.exists(binding, (at) =>
						Arr.some(Arr.take(quotas, at), (cpus) => Option.exists(cpus, (below) => below > bound))
					)
				) {
					c.note("an ancestor's quota binds below one under it")
				}
				const stated = Arr.map(tree.levels, (level) => level.kind !== "none")
				if (
					Arr.some(
						tree.levels,
						(level, at) =>
							level.kind === "none" &&
							Arr.some(Arr.take(stated, at), Boolean) &&
							Arr.some(Arr.drop(stated, at + 1), Boolean)
					)
				) {
					c.note("a cgroup with no cpu.max between two that have one")
				}
				if (
					Arr.some(tree.levels, (level) => level.kind === "quota" && level.quota < level.period)
				) {
					c.note("a quota of less than one CPU")
				}
				if (tree.runs.length > 1) {
					c.note("an affinity of several runs")
				}
				const root = yield* treeWritten(tree)
				assert.deepEqual<number>(
					allowanceOf(cpuFactsAt(root, tree.parallelism)),
					Math.max(1, bound)
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "the allowance is Node's available parallelism, never more than the CPUs the affinity names where /proc states one, never more than the whole CPUs (quota over period, rounded down) of any cpu.max from the process's own cgroup to the hierarchy's root, and one at least; a cgroup with no cpu.max, or one stating no quota, bounds nothing"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/workers.ts",
			original: "\t\tArr.reduce(\n\t\t\tfacts.limits,\n",
			replacement: "\t\tArr.reduce(\n\t\t\tArr.empty<string>(),\n",
			why: "The allowance ignores every cpu.max, its affinity alone, so a run under a slice held to 16 CPUs on a machine of 64 sizes itself for 32 workers and is throttled, its clusters' connections and its tests' databases exhausted (grizzle's DECIDE5 broad gate under grizzle.slice's quota, 2026-11-24: 5 infrastructure reds); the property fails."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "\t\t\t\tonSome: (list) => Math.min(facts.parallelism, affinityCount(list))\n",
			replacement: "\t\t\t\tonSome: () => facts.parallelism\n",
			why: "The allowance ignores the affinity /proc states, so a process pinned to 2 CPUs of 64 sizes itself for 32 workers; the property fails."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "\t\t\t\tonNone: () => facts.parallelism,\n",
			replacement: "\t\t\t\tonNone: () => Number.POSITIVE_INFINITY,\n",
			why: "A system that states no /proc is bounded by nothing, its width no finite number; the property fails on a tree without /proc."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "\t\t\tconst cgroups = Array.from({ length: parts.length + 1 }, (_, up) =>\n",
			replacement: "\t\t\tconst cgroups = Array.from({ length: 1 }, (_, up) =>\n",
			why: "The allowance reads its own cgroup's cpu.max alone, never its ancestors', so a unit in a slice held to 16 CPUs, which states no quota of its own, sizes itself for the whole machine; the property fails."
		}
	]
})

export const aUnitsOwnLimitsBoundItsAllowance = property.exhaust(finite(unitLimits), {
	box: "a transient unit of systemd's with a CPU quota of half a CPU, one or two, or none, and an affinity of one or two CPUs or none",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(limits) =>
			Effect.gen(function* () {
				const dir = yield* checkout
				const widths = yield* unitWidths(dir, limits)
				const bound = Math.max(
					1,
					Arr.reduce(
						Arr.getSomes([
							Option.map(limits.quota, (percent) => Math.floor(percent / 100)),
							limits.affinity
						]),
						Number.POSITIVE_INFINITY,
						(least, cpus) => Math.min(least, cpus)
					)
				)
				assert.deepEqual(
					{
						withinItsLimits: widths.processors <= bound,
						zeroWidths: Arr.filter(
							[
								["processors", widths.processors],
								["testWorkers", widths.testWorkers],
								["runWorkers(0)", widths.runOfNone],
								["threadsPerTask(processors, processors + 1)", widths.threadsAmongMore]
							] as const,
							([, width]) => !(Number.isInteger(width) && width >= 1)
						)
					},
					{ withinItsLimits: true, zeroWidths: [] }
				)
			}),
	oracle: {
		kind: "specification",
		name: "a unit that no process of a run started reads an allowance never more than its own quota (CPUQuota, in whole CPUs) or its affinity's CPUs allow, one at least, and derives every width of it, its test workers, a run's workers and a task's threads, a whole number, one at least"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/workers.ts",
			original: "\t\tArr.reduce(\n\t\t\tfacts.limits,\n",
			replacement: "\t\tArr.reduce(\n\t\t\tArr.empty<string>(),\n",
			why: "The allowance ignores every cpu.max, so a unit held to 2 CPUs by its quota reads the machine's whole affinity; the property fails."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "\treturn Width(Math.max(1, Math.floor(size)))\n",
			replacement: "\treturn Width(Math.floor(size))\n",
			why: "A width is not floored at one, so a unit whose quota is half a CPU reads an allowance of 0 and derives 0 test workers, the VITEST_MAX_WORKERS=0 of edullm's gate, which ran no test and passed; the property fails."
		}
	]
})

export const aConcurrencyIsReadAsItsPlaceMeansIt = property.exhaust(finite(placings), {
	box: "a process of no turbo run under no TURBO_CONCURRENCY, a count of 1 or 4, or a share of 1%, 4%, 12.5%, 25% or 100%; a task of a turbo run (TURBO_HASH) under each count and share, its run's allowance of 4 handed it or none; and a process given its share of 3 under each and none",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(placed) =>
			Effect.gen(function* () {
				const dir = yield* checkout
				const widths = yield* placedWidths(dir, placed)
				assert.deepEqual(widths, statedWidths(placed, allowanceOf(cpuFactsHere())))
			}),
	oracle: {
		kind: "specification",
		name: "a process of no turbo run started under TURBO_CONCURRENCY=N% holds N% of the CPUs the kernel states of it, rounded down and one at least, and under a count or none all of them, as its run's whole; a task of a turbo run holds its run's allowance (the one its starter handed it, else the kernel's) over the tasks its concurrency counts (a count, or that share of the allowance); a process given its share holds it; each one's test workers are half its share and its load's processes half its run's allowance, one at least"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/workers.ts",
			original: "onSome: (share) => tasksOn(share, kernel)",
			replacement: "onSome: () => kernel",
			why: "A share a process of no turbo run is started under bounds nothing, so a unit started at 4% on 64 CPUs holds all 64 and 32 test workers; the property fails for every share below the whole outside a turbo run."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: '\t\tOption.filter((concurrency) => concurrency.kind === "share"),\n',
			replacement: "",
			why: "A count is read as a share of CPUs, so `TURBO_CONCURRENCY=1 toolchain-turbo run test` (metis's watch) runs its one task at a time on one CPU, and toolchain-turbo started at 4 hands its four tasks one CPU each; the property fails for every count outside a turbo run."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "\tif (!inTurboRun()) {\n",
			replacement: "\tif (!inTurboRun() && allowance < 0) {\n",
			why: "A process of no turbo run divides its share by the tasks its concurrency counts, as it did: toolchain-turbo started at 4 holds a quarter of its CPUs before turbo divides that among its tasks again, and a unit at 25% holds 4 CPUs of the 16 it names; the property fails outside a turbo run."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: "\t\t\treturn inTurboRun() ? kernel : startedAllowance(kernel)\n",
			replacement: "\t\t\treturn startedAllowance(kernel)\n",
			why: "A task of a turbo run that handed it no allowance takes the share its run's concurrency names before dividing it among the tasks that concurrency counts, so each of the two tasks of a run at 4% on 64 CPUs holds 2 CPUs where it holds 32; the property fails for such a task."
		},
		{
			file: "packages/testing/src/workers.ts",
			original: 'const inTurboRun = (): boolean => Option.isSome(variable("TURBO_HASH"))\n',
			replacement: "const inTurboRun = (): boolean => false\n",
			why: "No task reads itself as a task of a turbo run, so each task of a run toolchain-turbo starts holds its run's whole allowance, as many times over as the run executes tasks at once; the property fails for every task."
		}
	]
})

export const everyWidthIsOneAtLeast = property.explore(
	(source) => ({ tree: source.draw(trees), counts: source.draw(widthCounts) }),
	{
		needs: {},
		situations: [
			"a quota of less than one CPU",
			"an affinity of one CPU",
			"a run of no property",
			"no task at once",
			"more tasks at once than CPUs",
			"more kinds of workers than workers"
		],
		check:
			(_resources, c) =>
			({ tree, counts }) =>
				Effect.scoped(
					Effect.gen(function* () {
						if (
							Arr.some(tree.levels, (level) => level.kind === "quota" && level.quota < level.period)
						) {
							c.note("a quota of less than one CPU")
						}
						if (affinityOf(tree) === 1) {
							c.note("an affinity of one CPU")
						}
						if (counts.properties === 0) {
							c.note("a run of no property")
						}
						const root = yield* treeWritten(tree)
						const allowance = allowanceOf(cpuFactsAt(root, tree.parallelism))
						const workers = workersOf(allowance)
						if (counts.tasks === 0) {
							c.note("no task at once")
						}
						if (counts.tasks > allowance) {
							c.note("more tasks at once than CPUs")
						}
						if (counts.weights.length > workers) {
							c.note("more kinds of workers than workers")
						}
						const lanes = lanesOf(workers, counts.weights, (weight) => weight)
						const widths = [
							["the allowance", allowance],
							["its test workers", workers],
							["a run's workers", runWorkers(counts.properties)],
							["a task's threads", threadsPerTask(allowance, widthOf(counts.tasks))],
							["a trial's share", shareOf(workers, counts.trials)],
							...Arr.map(
								lanes,
								(one, lane) => [`lane ${lane}'s places`, one.places.at.length] as const
							),
							...Arr.map(lanes, (one, lane) => [`lane ${lane}'s width`, one.places.of] as const)
						] as const
						assert.deepEqual(
							Arr.filter(widths, ([, width]) => !(Number.isInteger(width) && width >= 1)),
							[]
						)
					})
				),
		oracle: {
			kind: "specification",
			name: "every width derived from any CPU allowance (any affinity, any cpu.max of any cgroup of the ancestry, a quota of part of a CPU among them) and any count beside it (no property, no task, no trial among them) is a whole number, one at least"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/workers.ts",
				original: "\treturn Width(Math.max(1, Math.floor(size)))\n",
				replacement: "\treturn Width(Math.floor(size))\n",
				why: "A width is not floored at one, so a quota of part of a CPU is an allowance of 0, a run of no property holds 0 workers and a task among more tasks than CPUs takes 0 threads; the property fails."
			}
		]
	}
)
