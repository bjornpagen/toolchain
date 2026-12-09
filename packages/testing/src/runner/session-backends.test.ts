import { Array as Arr, Effect } from "effect"
import { assert } from "#assert.ts"
import { finite, int } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { overLinesOf } from "#runner/budget.fixtures.ts"
import { runsAtOnce, shortBackendsRun } from "#runner/session-backends.fixtures.ts"

/**
 * A run counts every backend its sessions opened, however briefly it lived (runner/work.ts sessionsSpent): a consumer whose
 * one to three cases each open a backend of their own, spend a second or two of its CPU and close it, all inside one
 * window of the budget meter's, so no reading of the meter's sees it, runs `toolchain-test run` under budget parts of
 * 0 ms, and its JSON record's backends hold at least what each backend read of itself just before it closed, the
 * backend of the first case a worker runs again at the property's retire among them (runner/protocol.ts Rerun), and the
 * part of its run part its cases spent at least what each case's first run's did, and the lines it fails on name what it recorded. Each case writes the consumer from
 * the checkout's own library (Checkout.dir, so a kill's mutant is in it), with a cluster of its own, and runs it in a
 * unit of systemd's. Oracle: each backend's own user-mode CPU (what a budget counts, cpu.ts work), read off /proc/<pid>/stat by the case that opened it.
 */
export const shortBackendsAreCounted = property.exhaust(
	finite((source) => source.draw(int(1, 3))),
	{
		box: "a consumer with a cluster of its own whose one to three cases each spend a second or two in a backend of their own and close it",
		needs: { directory: Scratch.dir, checkout: Checkout.dir },
		situations: [],
		check:
			({ directory, checkout }) =>
			(cases) =>
				Effect.gen(function* () {
					const scratch = yield* directory
					const library = yield* checkout
					const { backends, casesPart, recorded, budgetLines, spent } = yield* shortBackendsRun(
						scratch,
						library,
						cases
					)
					const all = Arr.reduce(spent, 0, (sum, [, one]) => sum + one)
					const searched = Arr.dedupeWith(spent, ([one], [other]) => one === other)
					const own = Arr.reduce(searched, 0, (sum, [, one]) => sum + one)
					assert.deepEqual(
						{
							cases: searched.length,
							counted: backends >= all ? "every backend's CPU" : `${String(backends)} ms`,
							casesPart: casesPart >= own ? "every backend's CPU" : `${String(casesPart)} ms`,
							budgetLines
						},
						{
							cases,
							counted: "every backend's CPU",
							casesPart: "every backend's CPU",
							budgetLines: overLinesOf(recorded, { run: 0, modules: 0 })
						},
						`the run counted ${String(backends)} ms of its backends' CPU, its cases' backends ${String(own)} ms, run again ${String(all - own)} ms more`
					)
				}),
		oracle: {
			kind: "specification",
			name: "a run's backends' CPU holds every backend it was served, each as it read its own user-mode CPU off /proc before it closed"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/work.ts",
				original: "\tledger.closed += backendCpu(pid, counted) - counted\n",
				replacement: "",
				why: "A session's backend is counted only while it is open at a count, so one that came and went inside a unit spends nothing of the run's budget; the property fails."
			},
			{
				file: "packages/testing/src/runner/usage.ts",
				original:
					"\t\t(sum, one) => sum + one.casesCpu + one.casesChildrenCpu + one.casesBackends\n",
				replacement: "\t\t(sum, one) => sum + one.casesCpu + one.casesChildrenCpu\n",
				why: "The run part leaves out the backends its cases' sessions were served, so it understates what a database suite spent; the property fails."
			}
		]
	}
)

/**
 * Two runs on one member at once each count their own backends and none of the other's: a consumer's heavy run opens a
 * backend and, once its light run at once on the family's one member holds a backend of its own open, counts forty
 * million rows on it, so the light one is open through the whole count however the runs' starts fall; each run's JSON
 * record's backends hold at least its own backend's CPU, and the light run's hold less than what the heavy backend
 * spent while the light one was open, which a run counting its member's backends whole would hold. Oracle: each backend's own user-mode CPU (what a budget counts, cpu.ts work), read off /proc/<pid>/stat by the cases.
 */
export const runsAtOnceCountTheirOwn = property.exhaust(
	finite((source) => source.draw(int(1, 1))),
	{
		box: "a consumer's heavy run and light run at once on its cluster's one member, the light run's backend open while the heavy one works",
		needs: { directory: Scratch.dir, checkout: Checkout.dir },
		situations: [],
		check:
			({ directory, checkout }) =>
			() =>
				Effect.gen(function* () {
					const scratch = yield* directory
					const library = yield* checkout
					const { heavy, light, wrote } = yield* runsAtOnce(scratch, library)
					assert.deepEqual(
						{
							heavy: heavy >= wrote.heavy ? "its own backend's CPU" : `${String(heavy)} ms`,
							light: light >= wrote.light ? "its own backend's CPU" : `${String(light)} ms`,
							otherRun: light < wrote.overlapped ? "none of it" : `${String(light)} ms`
						},
						{
							heavy: "its own backend's CPU",
							light: "its own backend's CPU",
							otherRun: "none of it"
						},
						`the heavy run counted ${String(heavy)} ms (its backend ${String(wrote.heavy)}), the light run ${String(light)} ms (its backend ${String(wrote.light)}, the heavy backend's while it was open ${String(wrote.overlapped)})`
					)
				}),
		oracle: {
			kind: "specification",
			name: "runs at once on one member each count the backends their own sessions opened, each as it read its own CPU off /proc"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/pg/session.ts",
				original: '\t\t\t\t\t\t\t\t\ttext: "SELECT pg_catalog.pg_backend_pid()::text",\n',
				replacement:
					"\t\t\t\t\t\t\t\t\ttext: \"SELECT pid::text FROM pg_catalog.pg_stat_activity WHERE backend_type = 'client backend'\",\n",
				why: "A session counts every client backend of its member, as a run counting its member's backends whole would, so the light run counts the heavy run's backend; the property fails."
			}
		]
	}
)
