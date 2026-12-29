/**
 * A case's evaluation (runner/case.ts), held to what it promises over inner searches run in this process
 * (search.fixtures.ts, case.fixtures.ts), and its guard's reads over inner searches in a process of their own
 * (case.fixtures.ts readsOver):
 *
 * - A hanging case is stopped at the case deadline on the live clock, even when its search runs under a TestClock that
 *   never moves.
 * - A property that uses its case after the case ended (a note, a draw, an observation or a measure), here a later
 *   case of its window using an earlier one's, is reported as a misuse, never passed.
 * - A synchronous case runs inline: a search of twice the cases arms no timer and makes no event-loop hop for each case
 *   it adds (a case forked to a later turn arms its deadline's timer and hops once), for a void, a synchronous and a
 *   stepped property alike. Its wall time is no verdict.
 * - A case's cleanup has run when its search returns: every resource its cases acquired is released, the hung case's
 *   included, however long that cleanup takes, past the hung-cleanup grace too: a cleanup the grace does not wait for is
 *   awaited before the process's next case.
 * - A batch's resources stay held until every case of it has ended: a verdict stopped as hung whose cleanup outruns the
 *   hung-cleanup grace still holds them through that cleanup, and they are released before its search returns.
 * - A property's needs open before its first case on a process, once there, and outside every case's deadline: a need
 *   slower to open than the case deadline hangs no case.
 * - A need that does not open on a process (its open fails, or stalls past the stall window) fails its property once, with
 *   the need and why, and no case of the property runs there.
 * - A need that fails inside a case (a take of a need the property opened, or a need its check opens itself), checked
 *   one case at a time or a batch at a time, fails its property once, unopened, with the need and why: no case is
 *   judged failed, none is shrunk, and no case after it reaches the need.
 * - A need that fails a shrink's candidate stops the shrink there: the failing case is reported shrunk as far as it
 *   went, with the need and why, and no candidate after it reaches the need.
 * - A process holds a need open while a property readied there that uses it has not retired: a retirement releases
 *   exactly the keys no other live property uses, and a released need's scope is closed (what it acquired released)
 *   and opens again when asked.
 * - A choice's member (resources/database.ts Database.oneOf) opens on a process only when a case there takes it, and
 *   once however often its cases take it: a member no case takes never opens.
 * - A case's guard reads no file for a case that runs to its end synchronously, nor for one that yields in a quiet
 *   process and ends within the turns of the scheduler its guard gives it; it reads every other, as many files for
 *   each: a case that outlives those turns, one that started a child, one that spent its deadline's CPU, one beside a
 *   thread of an isolate's or a client no reading has told; and none of its process's descriptors, however many the
 *   process holds, and as many beside a client of no backend it holds as beside nothing.
 *
 * Oracles are stated per property.
 */
import { Array as Arr, Clock, Effect, Option, Order, String as Str } from "effect"
import { TestClock } from "effect/testing"
import { assert } from "#assert.ts"
import { aimed, element, finite, int } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property, ReplayToken } from "#property.ts"
import {
	CASE_NEED_FAILURES,
	caseNeedFailures,
	checkings,
	CHECKINGS,
	CHOICE_MEMBERS,
	choosing,
	cleanups,
	cycledReleases,
	FAILED_CASE,
	FAILED_OPEN,
	FAILING_NEED,
	failingInCases,
	failingMidShrink,
	graceMillis,
	hanging,
	hangingInAStep,
	holdingHistories,
	holdingThroughCleanup,
	HUNG_STEP,
	LATE_USES,
	lateUses,
	lifetimes,
	lifetimesOf,
	needing,
	openEndedEarly,
	openEnds,
	pastTheGrace,
	quietEnds,
	readsOver,
	releasedAt,
	scheduledBy,
	shortReleases,
	slowOpens,
	SYNC_PROPERTIES,
	syncExhaustion,
	syncProperties,
	takenMembers,
	takes,
	takingAs,
	UNOPENED_ENDINGS,
	unopenedEndings,
	unquietMeasureOf,
	unquiets,
	usingLate
} from "#runner/case.fixtures.ts"
import { holdingsOf } from "#runner/case.ts"
import { runnerLimits } from "#runner/limits.ts"
import {
	findingOf,
	fullRun,
	searchedAt,
	searchedInline,
	seeds,
	verdictKind
} from "#runner/search.fixtures.ts"

export const hangsOnTheLiveClock = property.explore(
	(source) => ({ deadline: source.draw(int(1, 20)), seed: source.draw(seeds) }),
	{
		needs: {},
		situations: [],
		check:
			() =>
			({ deadline, seed }) =>
				Effect.gen(function* () {
					const testClock = yield* TestClock.make()
					const verdict = yield* searchedAt(hanging, {
						...fullRun("hangs/inner", seed),
						limits: { ...runnerLimits, deadline }
					}).pipe(Effect.provideService(Clock.Clock, testClock))
					assert.equal(verdictKind(verdict), "hung")
					const finding = yield* Effect.fromOption(findingOf(verdict))
					assert.ok(
						finding.kind === "hung" &&
							(Str.startsWith("its process tree spent ")(finding.leg) ||
								Str.startsWith("the busiest process of its tree moved ")(finding.leg)),
						`the hung finding names the leg its guard read, its CPU spent or its stall: ${finding.kind === "hung" ? finding.leg : finding.kind}`
					)
				}),
		oracle: {
			kind: "specification",
			name: "a case past its deadline on the live clock is hung, whatever clock its search runs under, and its finding names the leg its guard read: its CPU spent, or its stall"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/case.ts",
				original: `leg: \`\${overrunText(settled.overrun)}\${waitedOnText(settled.waitedOn)}\${withinText(settled.within)}\`,`,
				replacement: 'leg: "",',
				why: "A hung case is reported without the leg its guard read, so a hang under load says neither whether the case spent its CPU nor whether it waited on something no one declared (CONFINE's inductive control run, hung at case 0)."
			},
			{
				file: "packages/testing/src/live.ts",
				original: "\t\tliveSleepUntil(readAt).pipe(\n",
				replacement:
					"\t\tEffect.sleep(Duration.millis(readAt - window.last.wall)).pipe(\n\t\t\tEffect.andThen(liveSleepUntil(readAt)),\n",
				why: "The case deadline's timer sleeps on the Effect clock, which a TestClock never moves, so a hanging case under one is never read and never stopped (hang-on-test-clock, re-anchored from guarded's race to live.ts overrun's reading timer); the hanging case property fails, red by its own case deadline."
			}
		]
	}
)

export const hungNamesItsStep = property.explore(
	(source) => ({ deadline: source.draw(int(1, 20)), seed: source.draw(seeds) }),
	{
		needs: {},
		situations: [],
		check:
			() =>
			({ deadline, seed }) =>
				Effect.gen(function* () {
					const verdict = yield* searchedAt(hangingInAStep, {
						...fullRun("hangs in a step/inner", seed),
						limits: { ...runnerLimits, deadline }
					})
					const finding = yield* Effect.fromOption(findingOf(verdict))
					assert.ok(
						finding.kind === "hung" &&
							Str.includes(`; it stood inside "${HUNG_STEP}", opened `)(finding.leg),
						`the hung finding names the innermost span the case stood in: ${finding.kind === "hung" ? finding.leg : finding.kind}`
					)
				}),
		oracle: {
			kind: "specification",
			name: 'a case hung inside a span is reported with the innermost span it stood in, its name and how long before it opened (grizzle, 2026-11-22: a case hung inside step "open /login" is reported with that step)'
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/case.ts",
				original: `leg: \`\${overrunText(settled.overrun)}\${waitedOnText(settled.waitedOn)}\${withinText(settled.within)}\`,`,
				replacement: `leg: \`\${overrunText(settled.overrun)}\${waitedOnText(settled.waitedOn)}\`,`,
				why: "A hung case is reported without the span it stood in, as it was: a browser journey hung on a page that never comes says only that its tree stood still, not which step waited (metis's idle hangs, 2026-11-22: signOutLandsOnSignIn and resultsWithoutAssignmentGoHome hung with no step named); the property fails."
			},
			{
				file: "packages/testing/src/live.ts",
				original: "Option.map(Arr.last(Arr.fromIterable(open.values())), (span) => ({",
				replacement: "Option.map(Arr.head(Arr.fromIterable(open.values())), (span) => ({",
				why: "The outermost open span is named, so a journey hung in a step is reported with the journey around it, never the step that waited; the property fails."
			}
		]
	}
)

export const lateUse = property.explore(
	(source) => ({ use: source.draw(lateUses), seed: source.draw(seeds) }),
	{
		needs: {},
		situations: LATE_USES,
		check:
			(_resources, c) =>
			({ use, seed }) =>
				Effect.gen(function* () {
					c.note(use)
					const verdict = yield* searchedInline(usingLate(use), fullRun("late use/inner", seed))
					assert.equal(verdictKind(verdict), "misused")
				}),
		oracle: {
			kind: "specification",
			name: "a case used after it ended is a misuse, reported as one"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/protocol.ts",
				original:
					'\t\t\tresult.outcome.kind === "passed"\n\t\t\t\t? { ...result, outcome: { kind: "misused", printed } }',
				replacement: '\t\t\tfalse\n\t\t\t\t? { ...result, outcome: { kind: "misused", printed } }',
				why: "A passing case is judged by its outcome alone, never as misused, so a note, an observation or a measure after the case ended goes unreported (misuse-unjudged, re-anchored from explore.ts's judgment to protocol.ts judgedLate, which a batch's cases and a series' share); the late use property fails."
			}
		]
	}
)

export const synchronousCases = property.explore(
	(source) => ({ kind: source.draw(syncProperties), cases: source.draw(int(128, 512)) }),
	{
		needs: {},
		situations: SYNC_PROPERTIES,
		check:
			(_resources, c) =>
			({ kind, cases }) =>
				Effect.gen(function* () {
					c.note(kind)
					const once = yield* scheduledBy(
						searchedAt(syncExhaustion(kind, cases), fullRun("inline/inner", 0))
					)
					const twice = yield* scheduledBy(
						searchedAt(syncExhaustion(kind, 2 * cases), fullRun("inline/inner", 0))
					)
					assert.deepEqual(
						{
							timersPerCase: Math.round(Math.max(0, twice.timers - once.timers) / cases),
							hopsPerCase: Math.round(Math.max(0, twice.hops - once.hops) / cases)
						},
						{ timersPerCase: 0, hopsPerCase: 0 }
					)
				}),
		oracle: {
			kind: "specification",
			name: "a case that runs to its end synchronously forks no fiber the event loop must run and arms no timer"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/case.ts",
				original: "\t\t\t\t{\n\t\t\t\t\tstartImmediately: true\n",
				replacement: "\t\t\t\t{\n\t\t\t\t\tstartImmediately: false\n",
				why: "Every case starts in a forked fiber on a later turn of the scheduler, a hop of the event loop a case, never inline (sync-case-forked, re-anchored from explore.ts to case.ts guarded); the synchronous case property fails."
			}
		]
	}
)

export const caseLifetimes = property.explore(
	aimed(lifetimes(shortReleases), {
		"cases beside the blocking one": lifetimes(shortReleases),
		"a cleanup that takes time": lifetimes(shortReleases),
		"a hung case's cleanup past the grace": lifetimes(pastTheGrace)
	}),
	{
		needs: {},
		check: (_resources, c) => (shape) =>
			Effect.gen(function* () {
				if (shape.cases > 1 && shape.width > 1) {
					c.note("cases beside the blocking one")
				}
				if (shape.releaseMillis > 0) {
					c.note("a cleanup that takes time")
				}
				if (shape.releaseMillis > graceMillis) {
					c.note("a hung case's cleanup past the grace")
				}
				const inner = lifetimesOf(shape)
				const verdict = yield* searchedAt(inner.property, {
					...fullRun("case lifetimes/inner", 0),
					reach: "witnesses",
					limits: {
						...runnerLimits,
						floor: shape.cases + 1,
						steered: 0,
						window: runnerLimits.window,
						deadline: shape.deadline
					},
					width: shape.width
				})
				assert.deepEqual(
					{ verdict: verdictKind(verdict), released: inner.counts.released },
					{ verdict: "hung", released: inner.counts.acquired }
				)
			}),
		oracle: {
			kind: "specification",
			name: "no case's cleanup outlives the search that started it: every acquisition released when it returns"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/case.ts",
				original:
					"\t\t\t\tif (running.pollUnsafe() === undefined) {\n\t\t\t\t\tstopped.keep(running)\n\t\t\t\t}\n",
				replacement: "",
				why: "A hung case whose cleanup outruns the grace is reported and let go, never held for its process to drain, so its finalizers outlive the search that started it (finalizers-unawaited, re-anchored from explore.ts's case keeper to case.ts guarded's keep); the case lifetimes property fails."
			}
		]
	}
)

export const aBatchHoldsItsResourcesThroughAHungCleanup = property.exhaust(finite(cleanups), {
	box: "a batch whose first case's verdict hangs, its cleanup within the hung-cleanup grace or past it",
	needs: {},
	situations: [],
	check: () => (cleanup) =>
		Effect.gen(function* () {
			const inner = holdingThroughCleanup(cleanup)
			const verdict = yield* searchedAt(inner.property, {
				...fullRun("a batch holds its resources through a hung cleanup/inner", 0),
				reach: "witnesses",
				limits: { ...runnerLimits, floor: 5, steered: 0, window: runnerLimits.window, deadline: 50 }
			})
			assert.deepEqual(
				{
					verdict: verdictKind(verdict),
					cleaned: inner.counts.cleanups > 0,
					held: inner.counts.heldThroughCleanup,
					released: inner.counts.released
				},
				{
					verdict: "hung",
					cleaned: true,
					held: inner.counts.cleanups,
					released: inner.counts.acquired
				}
			)
		}),
	oracle: {
		kind: "specification",
		name: "a batch's resources stay held until every case of it has ended, a hung case's cleanup past the grace among them, and are released before its search returns"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/case.ts",
			original:
				"\t\t\tFiber.awaitAll(fibers).pipe(\n\t\t\t\tEffect.andThen(Scope.close(scope, exit)),\n",
			replacement:
				"\t\t\tScope.close(scope, exit).pipe(\n\t\t\t\tEffect.andThen(Fiber.awaitAll(fibers)),\n",
			why: "A batch holding a stopped case closes its scope before that case's cleanup ends, so the cleanup runs with the batch's resources released under it; the batch-holding property fails past the grace."
		},
		{
			file: "packages/testing/src/runner/case.ts",
			original:
				"\t\t\tEffect.provideService(Stopped, {\n\t\t\t\tkeep: (fiber) => {\n\t\t\t\t\theld.push(fiber)\n\t\t\t\t},\n\t\t\t\tdrained: stopped.drained\n\t\t\t}),\n",
			replacement: "",
			why: "A batch's stopped cases are kept by the process, not the batch, so the batch holds none and closes its scope at once, under a hung verdict's cleanup still running (the batch scope closed beneath a kept fiber, as Effect.scoped did); the batch-holding property fails past the grace."
		},
		{
			file: "packages/testing/src/runner/case.ts",
			original: "\t\t\tEffect.onExit((exit) => closedAfter(scope, exit, held, stopped))\n",
			replacement:
				"\t\t\tEffect.onExit((exit) => closedAfter(scope, exit, held, { ...stopped, keep: () => undefined }))\n",
			why: "A batch's close after its stopped cases is let go, never kept for the process to drain, so its search returns before the hung verdict's cleanup and the batch's release have run; the batch-holding property fails past the grace."
		}
	]
})

export const opensOutsideTheCase = property.explore(slowOpens, {
	needs: {},
	situations: [],
	check:
		() =>
		({ deadline, openMillis }) =>
			Effect.gen(function* () {
				const inner = needing(openMillis, "opens", 0)
				const verdict = yield* searchedAt(inner.property, {
					...fullRun("opens outside the case/inner", 0),
					limits: { ...runnerLimits, deadline }
				})
				assert.deepEqual(
					{ verdict: verdictKind(verdict), opens: inner.counts.opens },
					{ verdict: "explored", opens: 1 }
				)
			}),
	oracle: {
		kind: "specification",
		name: "a need opens once a process, before the property's first case there and outside every case's deadline"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/case.ts",
			original: "\t\topenAll(needs),",
			replacement: "\t\tEffect.void,",
			why: "A property's needs are no longer opened when it is readied, so the first case that takes one opens it inside its own deadline (need-open-in-case, GZ-FOUNDATION's template forms killed at 60 s on their first cases); a need slower to open than the case deadline hangs that case, and the property fails."
		}
	]
})

/**
 * A need that does not open fails its property once, naming it and why, and no case of it runs. A stalling open sleeps
 * twenty stall windows, spending nothing. A worker runs its units one at a time and a search its cases one at a time
 * (runner/worker.ts evaluating, explore.ts windowOf), so the process's CPU, the observer's left out (work.ts ownCpu:
 * its watchdog thread, and every reading's own walk of /proc), is the open's own; but each window counts only the time
 * the open could have run, the process's waits to run taken out, so under load a window comes whole later than its
 * wall time. At e8b7ecec, with the observer and the readings still counted, an open of four 448 ms windows ended
 * unjudged under trunk@toolchain's load and its cases ran (rotating seed 0x499a838c, case 115, 2026-11-22), which a
 * replay alone never repeats. A judged open is interrupted at its first stalled window, so the windows it is given cost
 * nothing: a test's own time, no limit.
 */
export const unopenedOnce = property.explore(
	(source) => ({
		ending: source.draw(unopenedEndings),
		bound: source.draw(int(200, 500)),
		others: source.draw(int(0, 2))
	}),
	{
		needs: {},
		situations: UNOPENED_ENDINGS,
		check:
			(_resources, c) =>
			({ ending, bound, others }) =>
				Effect.gen(function* () {
					c.note(ending)
					const inner = needing(ending === "fails" ? 0 : 20 * bound, ending, others)
					const verdict = yield* searchedAt(inner.property, {
						...fullRun("unopened once/inner", 0),
						stall: bound
					})
					const found = findingOf(verdict)
					assert.deepEqual(
						{
							finding: Option.map(found, (finding) =>
								finding.kind === "unopened"
									? {
											kind: finding.kind,
											need: finding.need,
											failed: finding.message === FAILED_OPEN
										}
									: { kind: finding.kind, need: "", failed: false }
							),
							checks: inner.counts.checks
						},
						{
							finding: Option.some({
								kind: "unopened" as const,
								need: "drawn",
								failed: ending === "fails"
							}),
							checks: 0
						}
					)
				}),
		oracle: {
			kind: "specification",
			name: "a need that does not open fails its property once, naming it and why, and no case of it runs"
		},
		kept: [
			{
				token: ReplayToken("src/runner/case.test.ts#unopenedOnce:-:1.6w.1"),
				reason:
					"an open that stalls past a 448 ms stall window beside one other need, which trunk@toolchain at e8b7ecec judged too late (its four windows of sleep ended unjudged under load, the watchdog's and the readings' own CPU still counted; rotating seed 0x499a838c, case 115, 2026-11-22)",
				since: "2026-11-22"
			}
		],
		kills: [
			{
				file: "packages/testing/src/runner/case.ts",
				original:
					"\tEffect.as(\n\t\topenAll(needs),\n\t\tevaluationOf(drawing, (batch) => Effect.forEach(batch, evaluateCase(drawing, needs, check)))\n\t)\n",
				replacement:
					"\topenAll(needs).pipe(\n\t\tEffect.ignore,\n\t\tEffect.as(evaluationOf(drawing, (batch) => Effect.forEach(batch, evaluateCase(drawing, needs, check))))\n\t)\n",
				why: "A need that did not open is left to the cases, as 3714090 left it: each case takes it and fails on its failure, so the property is falsified case by case instead of failing once as unopened, and its cases run; the property fails."
			},
			{
				file: "packages/testing/src/runner/opening.ts",
				original: "\t\tconst judge = yield* overrun(work, bound).pipe(forkObserved)\n",
				replacement: "\t\tconst judge = yield* Effect.never.pipe(forkObserved)\n",
				why: "A need's open is judged only as it ends, on its CPU: one that never ends holds its process forever, and one that stalls past its stall window and then ends opens instead of failing its property; the stalling need's property passes, and this property fails."
			}
		]
	}
)

export const heldUntilRetired = property.explore(holdingHistories, {
	needs: {},
	situations: ["a key another live property shares", "a key its last user releases"],
	check: (_resources, c) => (history) =>
		Effect.sync(() => {
			const holdings = holdingsOf()
			const released = Arr.map(history, (step) => {
				switch (step.kind) {
					case "readied":
						holdings.readied(step.property, step.keys)
						return []
					case "retired":
						return holdings.retired(step.property)
				}
			})
			const expected = Arr.map(history, (_, at) => releasedAt(history, at))
			for (const [at, step] of history.entries()) {
				if (step.kind === "retired") {
					c.note(
						(expected[at]?.length ?? 0) > 0
							? "a key its last user releases"
							: "a key another live property shares"
					)
				}
			}
			assert.deepEqual(
				Arr.map(released, (keys) => Arr.sort(keys, Order.String)),
				Arr.map(expected, (keys) => Arr.sort(keys, Order.String))
			)
		}),
	oracle: {
		kind: "second-implementation",
		name: "a retirement releases the keys no property readied before it and not retired still uses, recounted from the history"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/case.ts",
			original: "\t\t\t\tif (using.size > 0) {",
			replacement: "\t\t\t\tif (false) {",
			why: "A retirement releases every key of the retired property, whatever other property readied on the worker still uses it, so a need another property's next case takes is closed under it; this property fails."
		}
	]
})

export const releasedNeedsClose = property.exhaust(
	finite((source) => ({ cycles: source.draw(int(1, 4)), kept: source.draw(int(0, 2)) })),
	{
		box: "a need opened and released one to four times, beside none to two other needs held open",
		needs: {},
		situations: [],
		check: () => (shape) =>
			Effect.gen(function* () {
				const cycled = yield* cycledReleases(shape.cycles, shape.kept)
				assert.deepEqual(cycled, {
					after: Array.from({ length: shape.cycles }, (_, at) => ({
						opens: at + 1,
						releases: at + 1,
						others: 0
					})),
					kept: Option.some(shape.kept)
				})
			}),
		oracle: {
			kind: "specification",
			name: "a released need's scope is closed, what its open acquired released, and it opens again when asked; other needs are untouched"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/case.ts",
				original: "\t\t\t\t\t\t\t\treturn Scope.close(entry.held, Exit.void)",
				replacement: "\t\t\t\t\t\t\t\treturn Effect.void",
				why: "A released need is forgotten but its hold is never closed, so the clones, sessions and lease permits its open acquired stay held for the worker's life (GZ-FOUNDATION: LeaseBudgetExhausted over a full run); this property fails."
			},
			{
				file: "packages/testing/src/runner/case.ts",
				original:
					"\t\t\t\t\t\t\t\t\tScope.addFinalizer(entry.held, Scope.close(scope, Exit.void)).pipe(",
				replacement: "\t\t\t\t\t\t\t\t\tEffect.void.pipe(",
				why: "An open's scope is no part of its entry's hold, so a release ends nothing an open that opened acquired (the side table of scopes the hold replaced, neon tc-runner2.1 #1, lost its entry the same way); this property fails."
			}
		]
	}
)

export const anOpenEndedEarlyHoldsNothing = property.exhaust(finite(openEnds), {
	box: "a need's open its release overtakes while its process's services build, or inside its open past its first acquire, its property's ask given up; one that fails there; and one that opens, every acquire made, having spent twice its budget on its main thread, which it holds",
	needs: {},
	situations: [],
	check: () => (end) =>
		Effect.gen(function* () {
			const left = yield* openEndedEarly(end)
			assert.deepEqual(left, { acquiredAfter: 0, held: 0 })
		}),
	oracle: {
		kind: "specification",
		name: "a release stops the open it overtakes, which acquires nothing after it, and nothing an open that ended before it opened acquired stays held, an open its judge fails as it ends among them"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/case.ts",
			original: "\t\t\t\t\t\t\t\tEffect.forkIn(entry.held)\n",
			replacement: "\t\t\t\t\t\t\t\tEffect.forkDetach\n",
			why: "An open runs on a fiber no hold owns, so a release that overtakes it leaves it running: it builds its process's services, opens and acquires after the release returned, as a refused property's second need did on begin's detached fiber (neon tc-runner2.1 #1); this property fails."
		},
		{
			file: "packages/testing/src/runner/case.ts",
			original: "\t\t\t\t\t\t\t\t\t\t\t\t(cause) => Scope.close(scope, Exit.failCause(cause))",
			replacement: "\t\t\t\t\t\t\t\t\t\t\t\t() => Effect.void",
			why: "An open that fails, or that its judge fails as it ends over its budget, keeps what it acquired before it failed until a release, and forever when no property retires to release it (neon tc-runner2.1 #1); this property fails."
		}
	]
})

export const aCaseHoldsWhatItTakes = property.exhaust(
	finite((source) => ({ take: source.draw(takes), checking: source.draw(checkings) })),
	{
		box: "a need's resource a case takes twice, first inside a scope of its own or on two fibers at once, the first interrupted mid-take, its property checked one case at a time and a batch at a time",
		needs: {},
		situations: [],
		check:
			() =>
			({ take, checking }) =>
				Effect.gen(function* () {
					const inner = takingAs(take, checking)
					const verdict = yield* searchedAt(
						inner.property,
						fullRun("a case holds what it takes/inner", 0)
					)
					assert.deepEqual(
						{
							verdict: verdictKind(verdict),
							held: inner.counts.held,
							acquired: inner.counts.acquired,
							released: inner.counts.released
						},
						{
							verdict: "explored",
							held: inner.counts.checks,
							acquired: inner.counts.checks,
							released: inner.counts.checks
						}
					)
				}),
		oracle: {
			kind: "specification",
			name: "a case takes each need's resource once, in its own scope (a batch's, batched), whatever scope its check yields it in and whichever of the fibers taking it is interrupted, and holds it until the case ends"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/case.ts",
				original: "\t\t\tScope.provide(scope),\n\t\t\tDeferred.into(taken),\n",
				replacement: "\t\t\tEffect.scoped,\n\t\t\tDeferred.into(taken),\n",
				why: "A take runs in a scope of its own, closed as the take returns, as a take `once` ran inside a check's own scope was (neon tc-runner2.1 #3), so the check goes on with a released resource; this property fails."
			},
			{
				file: "packages/testing/src/runner/case.ts",
				original: "\t\t\tEffect.forkIn(scope, {\n\t\t\t\tstartImmediately: true\n\t\t\t}),",
				replacement: "\t\t\trestore,",
				why: "A take runs on the fiber of its first yield, as `once` ran it (neon tc-runner2.1 #3), so interrupting that fiber mid-take settles the take interrupted for every other fiber taking it, and the case fails though nothing of it was interrupted; this property fails."
			},
			{
				file: "packages/testing/src/runner/case.ts",
				original: "Effect.when(Deferred.succeed(begun, undefined))",
				replacement: "Effect.when(Effect.succeed(true))",
				why: "Every yield of a resource takes it again, so a case that yields it twice holds two (two clones, two lease permits); this property fails."
			}
		]
	}
)

export const needFailsInCase = property.explore(
	(source) => ({
		failure: source.draw(caseNeedFailures),
		checking: source.draw(checkings),
		seed: source.draw(seeds)
	}),
	{
		needs: {},
		situations: [...CASE_NEED_FAILURES, ...CHECKINGS],
		check:
			(_resources, c) =>
			({ failure, checking, seed }) =>
				Effect.gen(function* () {
					c.note(failure)
					c.note(checking)
					const inner = failingInCases(failure, checking)
					const verdict = yield* searchedAt(inner.property, {
						...fullRun("need fails in case/inner", seed),
						reach: "rotating"
					})
					assert.deepEqual(
						{ finding: findingOf(verdict), reached: inner.counts.reached },
						{
							finding: Option.some({
								kind: "unopened" as const,
								need: FAILING_NEED,
								message: FAILED_CASE
							}),
							reached: 1
						}
					)
				}),
		oracle: {
			kind: "specification",
			name: "a need that fails a case fails its property once, naming it and why; no case is judged failed or shrunk"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/case.ts",
				original: '\t\t\tonSome: (unopened): Settled => ({ kind: "unopened", unopened })',
				replacement: '\t\t\tonSome: (): Settled => ({ kind: "failed", cause })',
				why: "A need that fails inside a case falsifies the case, as before NEED-SHRINK: the search shrinks it, and every candidate takes the need again (CALLERROR's write oracle: 749 candidates, 1,043 CPU-s, no case judged); this property fails."
			}
		]
	}
)

export const shrinkStopsAtNeed = property.explore(
	(source) => ({
		threshold: source.draw(int(1, 1000)),
		good: source.draw(int(1, 4)),
		seed: source.draw(seeds)
	}),
	{
		needs: {},
		situations: ["the need met mid-shrink"],
		check:
			(_resources, c) =>
			({ threshold, good, seed }) =>
				Effect.gen(function* () {
					const inner = failingMidShrink(threshold, good)
					const verdict = yield* searchedAt(inner.property, {
						...fullRun("shrink stops at need/inner", seed),
						reach: "rotating"
					})
					if (inner.failures() <= good) {
						return assert.deepEqual(
							{
								shrinking: Option.map(findingOf(verdict), (finding) =>
									finding.kind === "falsified" ? finding.shrinking.kind : finding.kind
								),
								reached: inner.counts.reached
							},
							{ shrinking: Option.some("minimal" as const), reached: 0 }
						)
					}
					c.note("the need met mid-shrink")
					assert.deepEqual(
						{
							stopped: Option.flatMap(findingOf(verdict), (finding) =>
								finding.kind === "falsified" && finding.shrinking.kind === "unopened"
									? Option.some({
											failed: Str.includes("drew too much")(finding.failure),
											need: finding.shrinking.need,
											message: finding.shrinking.message
										})
									: Option.none()
							),
							reached: inner.counts.reached
						},
						{
							stopped: Option.some({ failed: true, need: FAILING_NEED, message: FAILED_CASE }),
							reached: 1
						}
					)
				}),
		oracle: {
			kind: "specification",
			name: "a shrink stops at the first candidate a need fails, reporting the failure as far as it shrank, with the need and why"
		},
		kept: [
			{
				token: ReplayToken("src/runner/case.test.ts#shrinkStopsAtNeed:-:0.2.1ju6vpw"),
				reason:
					"a shrink minimal before the need: its first failing case already at the threshold, 1, so it runs no failing candidate past the first and never reaches the need its fourth failing case would take (the push gate at 76aae86, case 123 of seed 0x831cc189)",
				since: "2026-11-19"
			}
		],
		kills: [
			{
				file: "packages/testing/src/runner/search.ts",
				original: '\t\t\treturn { kind: "unjudged", why: outcome }',
				replacement: '\t\t\treturn { kind: "holds" }',
				why: "A candidate a need failed is read as one that holds, so the shrink goes on, and every later candidate that reaches the need takes it again; this property fails."
			}
		]
	}
)

export const choiceOpensWhenTaken = property.exhaust(finite(takenMembers), {
	box: "every set of a choice's members its cases take: none, each one, each two and all three",
	needs: {},
	situations: ["a member no case takes", "a member every case takes"],
	check: (_resources, c) => (taken) =>
		Effect.gen(function* () {
			if (taken.length < CHOICE_MEMBERS.length) {
				c.note("a member no case takes")
			}
			if (taken.length > 0) {
				c.note("a member every case takes")
			}
			const inner = choosing(taken)
			yield* searchedAt(inner.property, fullRun("choice opens when taken/inner", 0))
			assert.deepEqual(inner.opens, {
				first: taken.includes("first") ? 1 : 0,
				second: taken.includes("second") ? 1 : 0,
				third: taken.includes("third") ? 1 : 0
			})
		}),
	oracle: {
		kind: "specification",
		name: "a choice's member opens once on a process where a case takes it, and never where none does"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/resources/database.ts",
			original:
				"): Readonly<Record<K, DatabaseNeed<A>>> => Rec.map(templates, (template) => chosen(form(template)))",
			replacement: "): Readonly<Record<K, DatabaseNeed<A>>> => Rec.map(templates, form)",
			why: "A choice's members open all at once when their property is readied, a member no case takes among them, so grizzle's nine-template choice (test/pg/fin/capacity-table.test.ts) builds every template on one lease before any case and dies LeaseBudgetExhausted; the members no case takes open, and this property fails."
		},
		{
			file: "packages/testing/src/resources/database.ts",
			original: "\t\t\tif (started) {\n\t\t\t\treturn awaited\n\t\t\t}\n",
			replacement: "",
			why: "Every take of a choice's member opens it again, so a member a case takes twice holds two clones and builds its template twice; the member's opens count past one, and this property fails."
		}
	]
})

/**
 * A case's guard reads none of its process's descriptors, however many the process holds: the process's own sockets
 * are those its guard saw connect and not close (runner/observe.ts guardSockets, runner/backends.ts socketsOf), read in
 * work bounded by its open connections, where each read case's first refresh walked /proc/self/fd, a link read a
 * descriptor. Inline searches of 16 cases their guard reads, each yielding once more than its guard waits (live.ts
 * guardedSince), read as many files with 16 or 48 descriptors more open as with none, in a process of their own
 * (case.fixtures.ts readsOver), which holds what it opened alone and where nothing else guards. In the worker every
 * guard's reads were counted, its own case's among them, over whatever the worker's earlier properties left open: a
 * client of a PostgreSQL server one left open made every yielding case's refresh read the servers' children again, and
 * the machine's processes where its peer was no backend's (runner/backends.ts scanned), so the count followed the
 * machine (lane N-TC-RUNNER's run of the package, 2026-12-09: 14935 files with no descriptor more open, 11905 with 16).
 * A count, never a clock.
 */
export const aCaseReadsNoneOfItsDescriptors = property.exhaust(
	finite((source) => source.draw(element([16, 48] as const))),
	{
		box: "searches of 16 planted cases that each yield once more than their guard waits, in a process of their own, with no descriptor more open there and with 16 or 48 more, after two searches of 8 that name the runtime's threads and read what a process reads once",
		needs: { checkout: Checkout.dir },
		situations: [],
		check:
			({ checkout }) =>
			(held) =>
				Effect.gen(function* () {
					const dir = yield* checkout
					const [none, more] = yield* readsOver(
						dir,
						{
							cases: 16,
							end: "after one yield more than its guard waits",
							holding: { kind: "nothing more" }
						},
						{
							cases: 16,
							end: "after one yield more than its guard waits",
							holding: { kind: "descriptors", count: held }
						}
					)
					assert.deepEqual(
						{ read: none > 0, more },
						{ read: true, more: none },
						`16 cases their guard reads read ${String(none)} files with no descriptor more open, ${String(more)} with ${String(held)}`
					)
				}),
		oracle: {
			kind: "specification",
			name: "the bound: a case's guard reads its process's own sockets off what it saw connect, so the descriptors the process holds cost no case a read"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/backends.ts",
				original:
					'\treturn own.kind === "registered" ? Arr.fromIterable(own.inodes) : socketsAt(ledger.root, pid)\n',
				replacement:
					'\treturn own.kind === "registered" && own.inodes.size < 0 ? Arr.fromIterable(own.inodes) : socketsAt(ledger.root, pid)\n',
				why: "A guard reads this process's sockets off its descriptors, a link read a descriptor at each read case's first refresh, so a worker holding many descriptors pays each such case a read of every one; the cases with more descriptors open read more files, and the property fails."
			}
		]
	}
)

/**
 * A case's guard costs a quiet case no file within the turns it gives it: the bound of a case of a few draws and a
 * check is microseconds of work, and a guard that read /proc as each case began cost an inline case of
 * steer.test.ts#climbs's lock 4.1 ms of its 4.1 (lane TOOLCHAIN2's profile, 2026-11-30: 62.5% of the worker's CPU
 * reading the runtime's threads at each work's beginning, two works a case), as one that read it as each case first
 * yielded cost a case that awaits a settled promise 127 files (lane CANON-CLEAN's guard.out, 2026-12-26: 5,000 such
 * cases 7.2 s of CPU where 5,000 that run through took 0.4 s). A case that runs to its end synchronously reads none
 * (runner/case.ts guarded makes no work for it, and its watchdog judges the main thread's own CPU, live.ts
 * watchedCase); one that yields in a process that stays quiet (runner/work.ts quietSince) and ends within the turns of
 * the scheduler its guard gives it reads none either (live.ts guardedSince, runner/limits.ts yieldGraceTurns), at one
 * yield and at as many as those turns; one that yields once more is read, as many files as every other read case, so
 * twice the cases read twice the files. Counted in a process of their own, as aCaseReadsNoneOfItsDescriptors's are. A
 * count, never a clock.
 */
export const aQuietCaseReadsNoFileWithinItsGuardsTurns = property.exhaust(finite(quietEnds), {
	box: "searches of 16 and 24 planted cases, in a process of their own that stays quiet, each ending synchronously, after one yield, after as many yields as its guard gives a quiet case turns, or after one yield more, after two searches of 8 that name the runtime's threads and read what a process reads once",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(end) =>
			Effect.gen(function* () {
				const dir = yield* checkout
				const [sixteen, twentyFour] = yield* readsOver(
					dir,
					{ cases: 16, end, holding: { kind: "nothing more" } },
					{ cases: 24, end, holding: { kind: "nothing more" } }
				)
				assert.deepEqual(
					end === "after one yield more than its guard waits"
						? { read: sixteen > 0, perCase: sixteen * 3 === twentyFour * 2 }
						: { sixteen, twentyFour },
					end === "after one yield more than its guard waits"
						? { read: true, perCase: true }
						: { sixteen: 0, twentyFour: 0 },
					end === "after one yield more than its guard waits"
						? `each case that outlives its guard's turns is read, as many files as every other: ${String(sixteen)} over 16 cases, ${String(twentyFour)} over 24`
						: `a quiet case that ends ${end} reads no file`
				)
			}),
	oracle: {
		kind: "specification",
		name: "the bound: a guard reads nothing for a case that never yields, nor for one that yields in a quiet process and ends within its guard's turns, and the same for every case that outlives them"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/live.ts",
			original:
				"export const begunNow: Effect.Effect<Begun> = Effect.map(liveMillis, (wall) => ({\n\twall,\n\tcpu: ownUsage(),\n\tmark: reapedMark()\n}))\n",
			replacement:
				"export const begunNow: Effect.Effect<Begun> = Effect.map(liveMillis, (wall) => {\n\townWork(wall, ownUsage(), wall, reapedMark())\n\treturn { wall, cpu: ownUsage(), mark: reapedMark() }\n})\n",
			why: "The guard makes the case's work as the case begins, as it did, so every case reads /proc before it runs, a synchronous one among them; the property fails, the synchronous cases' reads more than none."
		},
		{
			file: "packages/testing/src/live.ts",
			original:
				"\t\t\t\tconst judge = judgeOf(mainThreadWork(now, liveMillisNow), deadlineBound(hangMillis))\n",
			replacement:
				"\t\t\t\tconst judge = judgeOf(ownWork(now, ownUsage(), now, reapedMark()), deadlineBound(hangMillis))\n",
			why: "The watchdog judges the process's whole work, made as each case begins, as it did: every case reads /proc twice over before it runs; the property fails, the synchronous cases' reads more than none."
		},
		{
			file: "packages/testing/src/live.ts",
			original: "\t\treturn Option.match(quietSince(begun.mark), {\n",
			replacement:
				"\t\treturn Option.match(quietSince(begun.mark).pipe(Option.filter(() => false)), {\n",
			why: "The guard reads every case's work as the case first yields, as it did, however quiet its process: a case that awaits a turn of the scheduler or a settled promise pays 127 files (lane CANON-CLEAN, 2026-12-26: 7.2 s of CPU over 5,000 such cases); the cases that end after a yield read files, and the property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original: "\t\t\t\treturn turned(yieldGraceTurns)\n",
			replacement: "\t\t\t\treturn turned(yieldGraceTurns - 1)\n",
			why: "The guard gives a quiet case one turn fewer than its limit states, so a case that ends at its last turn is read; the cases that yield as many times as their guard waits read files, and the property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original: "\t\t\t\treturn turned(yieldGraceTurns)\n",
			replacement: "\t\t\t\treturn turned(yieldGraceTurns + 1)\n",
			why: "The guard gives a quiet case one turn more than its limit states, spinning the scheduler past its bound for a case that only waits; the cases that yield once more than their guard waits read no file, and the property fails."
		}
	]
})

/**
 * A case its guard cannot clear on its process's own counters is read, however soon it ends: a guard clears a case
 * unread only where a reading would count nothing but the process's own CPU, all of it under the case's budget
 * (live.ts guardedSince, runner/work.ts quietSince). So a case that yields once and ends is read where it started a
 * child, before its yield or after it, whose CPU and whose waits a reading counts; where it spent its deadline's CPU,
 * which a reading judges; where it held its thread past the moment its guard first reads on its timer, so no turn
 * delays that reading; where a thread of a property's ran, or started and ended, beside it, whose children this
 * thread's ledger never hears of; and where the process holds a client no reading has told, a backend's perhaps.
 * Inline searches of 16 such cases read files, where 16 that yield once in a quiet process read none, in a process of
 * their own (case.fixtures.ts readsOver). A count, never a clock.
 */
export const aCaseNotQuietIsRead = property.exhaust(finite(unquiets), {
	box: "searches of 16 planted cases that each yield once or twice and end within their guard's turns, in a process of their own: quiet; and not quiet, by a child the case started before its yield or after it, its deadline's CPU spent, its thread held past its deadline, a thread of a property's started and ended, a client of no backend no reading has told, or an isolate's thread running; after two searches of 8 that name the runtime's threads and read what a process reads once",
	needs: { checkout: Checkout.dir },
	situations: [],
	check:
		({ checkout }) =>
		(unquiet) =>
			Effect.gen(function* () {
				const dir = yield* checkout
				const [quiet, read] = yield* readsOver(
					dir,
					{ cases: 16, end: "after a yield", holding: { kind: "nothing more" } },
					unquietMeasureOf(unquiet)
				)
				assert.deepEqual(
					{ quiet, read: read > 0 },
					{ quiet: 0, read: true },
					`16 cases that yield once read ${String(quiet)} files in a quiet process, ${String(read)} with ${unquiet}`
				)
			}),
	oracle: {
		kind: "specification",
		name: "the bound's other side: a guard reads the work of every case its process's own counters do not hold all of, or that spent its budget, however soon it ended"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/work.ts",
			original:
				"const childlessSince = (mark: number): boolean => reapedLedgerOf().charged.length === mark\n",
			replacement:
				"const childlessSince = (mark: number): boolean => reapedLedgerOf().charged.length >= mark\n",
			why: "A case that started a child is childless all the same, so one that yields and ends is cleared unread: its child's CPU is never counted against its deadline, and a case whose tree spent it passes; the cases that started a child read no file, and the property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original:
				"\t\t\t\t\t\t\treturn quietStill(quiet) && ownUsage().work - begun.cpu.work < bound.cpu\n",
			replacement:
				"\t\t\t\t\t\t\treturn (quietStill(quiet) || true) && ownUsage().work - begun.cpu.work < bound.cpu\n",
			why: "A case quiet as it first yielded is cleared as it ends whatever it did since, so a child it started after its yield, or a property's thread that ran in between, is never read; the cases that start a child after their yield read no file, and the property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original:
				"\t\t\t\t\t\t\treturn quietStill(quiet) && ownUsage().work - begun.cpu.work < bound.cpu\n",
			replacement: "\t\t\t\t\t\t\treturn quietStill(quiet)\n",
			why: "A quiet case that ends within its guard's turns is cleared whatever CPU it spent, so one that spent its deadline before it yielded passes where its end's reading judged it hung (work.test.ts runawayIsHung's fault, 2026-12-14); the cases that spent their deadline's CPU read no file, and the property fails."
		},
		{
			file: "packages/testing/src/live.ts",
			original: "\t\t\t\tconst readsAt = begun.wall + Math.min(bound.cpu, bound.stall)\n",
			replacement: "\t\t\t\tconst readsAt = Number.POSITIVE_INFINITY\n",
			why: "The guard's turns go on past the moment it first reads on its timer, so a case that holds its thread between its yields delays its own first reading by as many of its holds as the guard has turns; the cases that hold their thread past their deadline are cleared unread, and the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\tOption.exists(quietSince(quiet.mark), (now) => now.threads === quiet.threads)\n",
			replacement: "\tOption.isSome(quietSince(quiet.mark))\n",
			why: "A case is quiet still though a thread of a property's started and ended since it yielded, so what that thread's children spent, which this thread's ledger never hears of, is never read; the cases beside such a thread read no file, and the property fails."
		},
		{
			file: "packages/testing/src/runner/backends.ts",
			original:
				'\treturn Arr.every(Arr.fromIterable(own.inodes), (inode) => clients.get(inode)?.kind === "foreign")\n',
			replacement:
				'\treturn Arr.every(Arr.fromIterable(own.inodes), (inode) => clients.get(inode)?.kind !== "served")\n',
			why: "A socket no reading has told counts as no backend's client, so a case that waits on a backend through one is cleared unread, its backend's CPU and its waits never counted; the cases beside a client no reading has told read no file, and the property fails."
		},
		{
			file: "packages/testing/src/runner/work.ts",
			original: "\treturn childlessSince(mark) && threads.running === 0 && clientOfNone()\n",
			replacement: "\treturn childlessSince(mark) && clientOfNone()\n",
			why: "A case is quiet though a thread of a property's runs, so a case an isolate's thread runs, or one beside it, is cleared on the main thread's ledger alone, the children that thread started never read; the cases beside an isolate's thread read no file, and the property fails."
		},
		{
			file: "packages/testing/src/resources/isolate.ts",
			original: '\tworker.once("exit", threadStarted())\n',
			replacement: '\tworker.once("exit", () => threadStarted()())\n',
			why: "An isolate tells the guard of its thread only as the thread ends, so every case beside a running one is quiet by the process's counters and cleared unread; the cases beside an isolate's thread read no file, and the property fails."
		}
	]
})

/**
 * A case reads alike beside a client of no backend: a socket the process holds whose peer is bound to a PostgreSQL
 * socket's path while no postmaster's child holds it (a client of another user's server, of a listener of another kind
 * there, of a server stopped since) is foreign once a reading has told it, its backend looked for once
 * (runner/backends.ts clientOf), so no later case's refresh reads the servers' children or the machine's processes for
 * it, and a process that holds no other client is quiet beside it (runner/backends.ts clientOfNone). Inline searches
 * of 16 or 24 cases, each yielding once, which its guard clears unread in a quiet process, or once more than its guard
 * waits, which it reads, read as many files holding such a client as holding nothing more, in a process of their own
 * (case.fixtures.ts readsOver), the client told before them by a guard's reading awaited to its end, as a guard makes
 * one whose case outlives the socket table's reading. Such a client was told a server's, its backend looked for at
 * every reading after: each yielding case's refresh read the servers' children again for it and, its peer no
 * backend's, every process of the machine (at toolchain ae162102, 64,450 files over 16 cases beside one, 432 beside
 * nothing), so a worker one of whose earlier properties left such a client open read hundreds of files at each
 * yielding case (lane N-TC-RUNNER's run of the package, 2026-12-09: 14,935 over 16 cases in
 * aCaseReadsNoneOfItsDescriptors), the count following the machine. A count, never a clock.
 */
export const aCaseReadsAlikeBesideAClientOfNoBackend = property.exhaust(
	finite((source) => ({
		cases: source.draw(element([16, 24] as const)),
		end: source.draw(
			element(["after a yield", "after one yield more than its guard waits"] as const)
		)
	})),
	{
		box: "searches of 16 or 24 planted cases that each yield once, or once more than their guard waits, in a process of their own, holding nothing more and holding a client of no backend a guard's reading awaited to its end has told, after two searches of 8 that name the runtime's threads and read what a process reads once",
		needs: { checkout: Checkout.dir },
		situations: [],
		check:
			({ checkout }) =>
			({ cases, end }) =>
				Effect.gen(function* () {
					const dir = yield* checkout
					const [nothing, client] = yield* readsOver(
						dir,
						{ cases, end, holding: { kind: "nothing more" } },
						{ cases, end, holding: { kind: "a client of no backend" } }
					)
					assert.equal(
						client,
						nothing,
						`${String(cases)} cases that end ${end} read ${String(nothing)} files holding nothing more, ${String(client)} holding a client of no backend`
					)
				}),
		oracle: {
			kind: "specification",
			name: "the bound: a client whose peer no backend holds is foreign once a reading has told it, so it changes no later case's reads"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/backends.ts",
				original:
					'\treturn servers.holds(told.peer) ? Option.none() : Option.some({ kind: "foreign" })\n',
				replacement: "\treturn Option.none()\n",
				why: "A client whose peer no backend holds is told at no reading: a case beside it is never quiet, so one that yields once is read where beside nothing it reads no file, and every read case's refresh asks the socket table for it again and waits on it past its case's end, its tree's second walk unread; the cases holding it read other than those holding nothing, and the property fails."
			}
		]
	}
)
