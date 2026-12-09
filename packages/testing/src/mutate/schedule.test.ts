/**
 * The mutator's scheduling over the pool (mutate/schedule.ts): every trial's verdict is the first property, stage by
 * stage, whose witnesses go red on the workers of that stage's image, as a one-at-a-time reference finds it; each stage
 * runs on fresh workers of its own image, which no other stage's case reaches; every property runs its witnesses
 * alone; and the trials fill the pool's width and never pass it: as many run at once as the width allows, each lease
 * the most workers an even split of the width gives them when they spread, one when they take one each, every lease
 * and image released at the end.
 */
import { Array as Arr, Effect, Option, Ref } from "effect"
import { assert } from "#assert.ts"
import { realPathOf } from "#mutate/mutated.ts"
import {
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
