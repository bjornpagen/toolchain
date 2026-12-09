/**
 * The mutator's scheduling over the pool (mutate/schedule.ts): every trial's verdict is the first property, stage by
 * stage, whose checks go red on the workers of that stage's image, else the first red by its run, as a one-at-a-time
 * reference finds it, so a red by its run never hides a later property's checks, a need that did not open the checks'
 * red in a trial and the run's in a control; each stage runs on fresh workers of
 * its own image, which no other stage's case reaches; every property runs its witnesses alone; and the trials fill the
 * pool's width and never pass it: as many run at once as the width allows, each lease the most workers an even split
 * of the width gives them when they spread, one when they take one each, every lease and image released at the end.
 */
import { Array as Arr, Effect, Option, Ref } from "effect"
import { assert } from "#assert.ts"
import { realPathOf } from "#mutate/mutated.ts"
import {
	checkedPastRunOf,
	expectedOf,
	fakePool,
	fakeProperty,
	keyOf,
	scheduleGen,
	type Seen,
	unseen
} from "#mutate/schedule.fixtures.ts"
import { shareOf, type Stage, type Subject, trialsOn } from "#mutate/schedule.ts"
import { property, PropertyId } from "#property.ts"
import { sharedStore } from "#runner/compile-cache.ts"
import { runnerLimits } from "#runner/limits.ts"

export const scheduledTrials = property.explore(scheduleGen, {
	needs: {},
	situations: [
		"more trials than workers",
		"fewer trials than workers",
		"red in a later stage",
		"red by its checks past one by its run",
		"red by its run alone",
		"unopened in a trial",
		"unopened in a control",
		"a trial all green",
		"no trial",
		"one worker each, fewer trials than workers"
	],
	check: (_resources, c) => (schedule) =>
		Effect.gen(function* () {
			const n = schedule.trials.length
			if (n === 0) {
				c.note("no trial")
			}
			if (n > schedule.width) {
				c.note("more trials than workers")
			}
			if (n > 0 && n < schedule.width) {
				c.note("fewer trials than workers")
				if (schedule.sharing === "one each") {
					c.note("one worker each, fewer trials than workers")
				}
			}
			const expected = Arr.map(schedule.trials, expectedOf)
			if (Arr.some(expected, (v) => v.kind === "red" && v.stage > 0)) {
				c.note("red in a later stage")
			}
			if (Arr.some(schedule.trials, checkedPastRunOf)) {
				c.note("red by its checks past one by its run")
			}
			if (Arr.some(expected, (v) => v.kind === "red" && v.red.kind === "unchecked")) {
				c.note("red by its run alone")
			}
			for (const v of expected) {
				if (v.kind === "red" && v.red.kind !== "unstarted" && v.red.finding.kind === "unopened") {
					c.note(v.red.kind === "checked" ? "unopened in a trial" : "unopened in a control")
				}
			}
			if (Arr.some(expected, (v) => v.kind === "green")) {
				c.note("a trial all green")
			}
			const seen = yield* Ref.make<Seen>(unseen)
			const fakes = {
				none: fakeProperty(seen, "none"),
				calls: fakeProperty(seen, "calls"),
				blocks: fakeProperty(seen, "blocks")
			}
			const root = yield* realPathOf(".")
			const trials = Arr.map(schedule.trials, (stages, t) =>
				Arr.map(stages, (stage, s): Stage<never, number> => ({
					image: Effect.acquireRelease(
						seen.pipe(
							Ref.update((x) => ({ ...x, open: x.open + 1 })),
							Effect.as({
								root,
								served: Option.none(),
								env: { STAGE: keyOf(t, s) },
								compile: sharedStore
							})
						),
						() => Ref.update(seen, (x) => ({ ...x, open: x.open - 1 }))
					),
					runs: stage.runs,
					properties: Arr.map(stage.properties, (p): Subject => ({
						id: PropertyId(p.name),
						property: fakes[p.coverage],
						loading: "in-process"
					})),
					label: s
				}))
			)
			const stages = new Map(
				Arr.flatMap(schedule.trials, (trial, t) =>
					Arr.map(trial, (stage, s) => [keyOf(t, s), stage] as const)
				)
			)
			const verdicts = yield* trialsOn<never, number>(
				fakePool(schedule.width, stages, seen),
				{ seed: 1, limits: runnerLimits },
				trials,
				schedule.sharing
			)
			const after = yield* Ref.get(seen)
			const share = schedule.sharing === "spread" ? shareOf(schedule.width, n) : 1
			const atOnce = Math.min(n, schedule.width)
			assert.deepEqual(
				{
					verdicts: Arr.copy(verdicts),
					peak: after.most,
					live: after.live,
					open: after.open,
					leasedAsShared: Arr.every(
						after.leased,
						(w) =>
							w === share &&
							w * atOnce <= schedule.width &&
							(schedule.sharing === "one each" || (w + 1) * atOnce > schedule.width)
					),
					strays: Arr.copy(after.strays),
					witnessesOnly: Arr.every(after.reaches, (r) => r === "witnesses"),
					servedAsTheirProperties: Arr.every(after.coverages, ([key, coverage]) => {
						const stage = stages.get(key)
						const modes = Arr.map(stage?.properties ?? [], (p) => p.coverage)
						return (
							stage !== undefined &&
							coverage ===
								(modes.includes("blocks") ? "blocks" : modes.includes("calls") ? "calls" : "none")
						)
					})
				},
				{
					verdicts: expected,
					peak: n === 0 ? 0 : atOnce * share,
					live: 0,
					open: 0,
					leasedAsShared: true,
					strays: Arr.empty<string>(),
					witnessesOnly: true,
					servedAsTheirProperties: true
				}
			)
		}),
	oracle: {
		kind: "second-implementation",
		name: "the trials run one at a time by hand, each stage's properties in order, on workers whose coverage serves its properties: blocks where one guides by blocks, else calls where one counts calls"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/mutate/schedule.ts",
			original:
				'return runs === "trial" ? { kind: "checked", finding } : { kind: "unchecked", finding }',
			replacement: 'return { kind: "unchecked", finding }',
			why: "A need that did not open under a mutant, its control having opened it on the run, reads as the machine's, so a mutant that breaks a need's open (a template's replay that leaves its clone unlike it) is never killed."
		},
		{
			file: "packages/testing/src/mutate/schedule.ts",
			original:
				'return runs === "trial" ? { kind: "checked", finding } : { kind: "unchecked", finding }',
			replacement: 'return { kind: "checked", finding }',
			why: "A need that did not open in a control, which nothing on the run opened, reads as the code's, so an open the machine starved past its budget judges the code."
		},
		{
			file: "packages/testing/src/mutate/schedule.ts",
			original: '\t\tcase "misused":\n\t\t\treturn { kind: "checked", finding }',
			replacement:
				'\t\tcase "misused":\n\t\tcase "lost":\n\t\t\treturn { kind: "checked", finding }',
			why: "A case lost with its worker reads as the checks' red, so a worker ended for time kills its mutant, as a red by its run must never."
		},
		{
			file: "packages/testing/src/mutate/schedule.ts",
			original: 'verdict.kind === "red" && verdict.red.kind === "checked"',
			replacement: 'verdict.kind === "red"',
			why: "A red by its run stops its trial, so a later property's checks never run on the mutant and a kill that they would make is left unjudged."
		},
		{
			file: "packages/testing/src/mutate/schedule.ts",
			original: 'sofar.kind === "green" ? verdict : sofar',
			replacement: "verdict",
			why: "A trial all green past one red by its run reads as green, so a mutant whose workers its pool ended survives."
		},
		{
			file: "packages/testing/src/mutate/schedule.ts",
			original: "servingOf(Arr.map(properties, (subject) => subject.property.coverage))",
			replacement: '"none"',
			why: "Every trial's workers start counting nothing, so a property that guides its search by blocks perceives no block coverage under a kill and goes red with no mutant (sense.test.ts#senseIndependence's kill read as killed), and one that counts calls fails unopened."
		},
		{
			file: "packages/testing/src/coverage.ts",
			original: 'modes.includes("blocks") ? "blocks" : modes.includes("calls") ? "calls" : "none"',
			replacement:
				'modes.includes("calls") ? "calls" : modes.includes("blocks") ? "blocks" : "none"',
			why: "A stage that holds a guided property beside one that counts calls starts its workers counting calls, so the guided one perceives no block coverage and goes red with no mutant."
		},
		{
			file: "packages/testing/src/mutate/schedule.ts",
			original: "widthOf(width / Math.max(1, trials))",
			replacement: "widthOf(Math.ceil(width / Math.max(1, trials)))",
			why: "Each trial leases the width split evenly rounded up, so the trials at once lease more workers than the width holds."
		},
		{
			file: "packages/testing/src/mutate/schedule.ts",
			original: '"one each": () => widthOf(1)',
			replacement: '"one each": shareOf',
			why: "A coverage pass's trials spread over the width like a mutant's, so each subject's witnesses fork as many coverage workers as the split gives, each started dearly."
		},
		{
			file: "packages/testing/src/mutate/schedule.ts",
			original: "concurrency: pool.width",
			replacement: "concurrency: 1",
			why: "Trials run one at a time, so the width is never full."
		}
	]
})
