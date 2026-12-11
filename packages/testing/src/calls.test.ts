/**
 * A count of calls (calls.ts), as a check of a property whose needs hold callCounting counts them: exact, whatever its
 * function ran before the count in the worker, since the worker counts calls from before it loads any module and never
 * changes the mode it counts in (coverage.ts). A call before the count that earns its function's tier-up, which a
 * session started after it counts twice, is counted once. And a run (runner/run.ts runPackage, over a package planted
 * by calls.fixtures.ts routedRunRoot) gives such a property workers that count calls, a guided one workers that count
 * blocks and any other workers that count nothing, so only a property that counts calls pays for counting them; on a
 * fresh worker its callCounting opens within its budget of 1 ms, its worker's trace reader thread booted before any
 * need opens (runner/observe.ts guardChildrenSettled), its group's judge observing in every slice it runs (cpu.ts
 * forkObserved, runner/opening.ts judgedGroup) and each reading's CPU read before the reading's refresh (runner/work.ts
 * Refreshed), where at toolchain cc7ac44 each of 3 replays failed it unopened, judged at 3.3 to 7.7 ms. That the judge's
 * slices are observing is held exactly by cpu.test.ts, since a judge's readings land in a need's open only as the
 * worker's timing lets them.
 * Oracle: specification, stated per property.
 */
import { Array as Arr, Effect } from "effect"
import { assert } from "#assert.ts"
import { countedAfter, routedRunRoot } from "#calls.fixtures.ts"
import { callCounting } from "#calls.ts"
import { coverageMode } from "#coverage.ts"
import { element, finite } from "#gen.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { runPackage } from "#runner/run.ts"
import { Seed } from "#runner/seed.ts"

export const aCountOfCallsIsExactWhateverItsFunctionRanBefore = property.exhaust(
	finite((source) => ({
		warm: source.draw(element([0, 1, 2, 1000])),
		counted: source.draw(element([1, 5, 40]))
	})),
	{
		box: "a function whose one call earns its tier-up, called once as its module loads and 0, 1, 2 or 1000 times more before a count of 1, 5 or 40 calls of it",
		needs: { calls: callCounting },
		situations: ["one call before the count", "a hot function counted"],
		check: (_resources, c) => (drawn) =>
			Effect.gen(function* () {
				if (drawn.warm === 1) {
					c.note("one call before the count")
				}
				if (drawn.warm === 1000) {
					c.note("a hot function counted")
				}
				const counted = yield* countedAfter(drawn.warm, drawn.counted)
				assert.deepEqual(
					{ mode: coverageMode(), counted },
					{ mode: "calls", counted: drawn.counted }
				)
			}),
		oracle: {
			kind: "specification",
			name: "a count of k calls is k, in a worker that counts calls"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/coverage-entry.ts",
				original: "startCoverage(mode)",
				replacement: 'startCoverage("none")',
				why: "Every worker's coverage starts counting nothing, whatever its pool forked it for, so a property whose needs hold callCounting fails unopened."
			},
			{
				file: "packages/testing/src/coverage.ts",
				original: "\trestart()\n\treturn {\n\t\tmode,\n",
				replacement: "\treturn {\n\t\tmode,\n",
				why: "A worker's precise count starts at its first count, as a session a check opened when it first counted did, after this module's load called the counted function: the call that meets its standing tier-up request is counted twice, and the count reads one call too many."
			}
		]
	}
)

export const aPropertyCountsCallsOnWorkersThatCountThem = property.exhaust(
	finite((source) => ({
		plain: source.draw(element([false, true])),
		guided: source.draw(element([false, true]))
	})),
	{
		box: "a package of a property whose needs hold callCounting, alone, beside a property that counts nothing, beside a guided one, or beside both, each its own module, run whole",
		needs: { directory: Scratch.dir },
		situations: [],
		check:
			({ directory }) =>
			(beside) =>
				Effect.gen(function* () {
					const scratch = yield* directory
					const planted = yield* routedRunRoot(scratch, beside)
					const outcome = yield* runPackage({
						root: planted.directory,
						reach: "full",
						properties: { kind: "selected", selected: [], seed: Seed.make(1) }
					})
					assert.deepEqual(
						Arr.map(outcome.properties, (ran) => ran.verdict.kind),
						Array.from({ length: planted.modules }, () => "exhausted" as const)
					)
				}),
		oracle: {
			kind: "specification",
			name: "a property's workers count as its needs and its guide say: calls where its needs count them, blocks where it is guided, nothing otherwise"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/worker.ts",
				original: "\tguardChildrenSettled()\n",
				replacement: "",
				why: "A fresh worker opens its first needs while its trace reader thread still boots, 7 to 10 ms of CPU its judge counts, so callCounting's open (budget 1 ms) fails unopened, as at toolchain cc7ac44; the counting property fails."
			},
			{
				file: "packages/testing/src/runner/run.ts",
				original: "\tfound.property.coverage,",
				replacement: '\t"none",',
				why: "A run pools every property on workers that count nothing, so a property whose needs hold callCounting runs where no call is counted, its need refused, and a guided one where no block is; the counting property fails."
			},
			{
				file: "packages/testing/src/runner/run.ts",
				original: "\t\t\t\t\t\t\tconst evaluator = pool.evaluatorOf(kind)\n",
				replacement:
					"\t\t\t\t\t\t\tconst evaluator = pool.evaluatorOf(labelOfWorkers(Arr.lastNonEmpty(planned).workers))\n",
				why: "Every property's cases go to the run's last kind of workers, not its own kind's, so the counting property, its module discovered first, runs beside a plain or a guided module on workers that count no call, its need refused; the counting property fails."
			},
			{
				file: "packages/testing/src/property.ts",
				original: ': counts ? "calls" : "none"',
				replacement: ': "calls"',
				why: "Every property that is not guided runs on workers that count calls, so one that counts nothing pays for counting them as a property that counts does; the property that counts nothing fails."
			}
		]
	}
)
