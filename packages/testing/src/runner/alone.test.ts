/**
 * A run names a token as a failure's replay only once the case it names, judged alone in a fresh process, fails as the
 * failure did (runner/alone.ts): judgedAlone over every way a search ends and every way each token judges alone, by the
 * specification; and a run of a planted package whose property fails after a failure in its worker, whose shrink so
 * reaches a case that passes alone, against one whose every failure fails alone, each token the run names replayed as
 * `toolchain-test replay` replays it; and what a failure its token does not reproduce states of the token judged alone
 * (runner/report.ts), by the specification. Oracles are stated per property.
 */
import { Array as Arr, Effect, Ref } from "effect"
import { assert } from "#assert.ts"
import { finite } from "#gen.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	ALONE_SITUATIONS,
	aloneCases,
	aloneOf,
	aloneStatedOf,
	expectedOf,
	heldOf,
	judgedAloneSpace,
	judgedRunOf,
	plantedAloneRoot,
	plantedSpace,
	searchedOf,
	unreproducedOf
} from "#runner/alone.fixtures.ts"
import { judgedAlone } from "#runner/alone.ts"
import { findingLines } from "#runner/report.ts"
import { runPackage } from "#runner/run.ts"
import { Seed } from "#runner/seed.ts"

export const aFailureNamesOnlyATokenThatFailsSoAlone = property.exhaust(finite(aloneCases), {
	box: "zero to three held tokens, each way a search ends, its token the last held or one never held, and each token passing, failing so or failing otherwise alone",
	needs: {},
	situations: ALONE_SITUATIONS,
	check: (_resources, c) => (drawn) =>
		Effect.gen(function* () {
			const judged = yield* Ref.make<ReadonlyArray<string>>([])
			const alone = aloneOf(drawn)
			const verdict = yield* judgedAlone(searchedOf(drawn), heldOf(drawn), (token) =>
				judged.pipe(Ref.update(Arr.append(token)), Effect.as(alone(token)))
			)
			const expected = expectedOf(drawn)
			c.note(expected.situation)
			assert.deepEqual(
				{ verdict, judged: yield* Ref.get(judged) },
				{ verdict: expected.verdict, judged: expected.judged }
			)
		}),
	oracle: {
		kind: "specification",
		name: "a verdict naming no token stands, judging none; one whose token fails so alone stands; any other is unreproduced, its closest the last held token that fails so alone, judged from the last held back to it"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/alone.ts",
			original: '\talone.kind === "failed" && alone.finding.kind === finding.kind\n',
			replacement: '\talone.kind === "failed"\n',
			why: "A token that fails alone otherwise than its finding did, hanging where it failed, counts as reproducing it, so the run names it as the failure's replay; the property fails."
		},
		{
			file: "packages/testing/src/runner/alone.ts",
			original: "\t\t\tArr.reverse(Arr.filter(held, (earlier) => earlier !== token)),\n",
			replacement: "\t\t\tArr.filter(held, (earlier) => earlier !== token),\n",
			why: "The held tokens are judged from the case as drawn forward, so the closest is the first held that fails alone, not the smallest; the property fails."
		},
		{
			file: "packages/testing/src/runner/alone.ts",
			original:
				'\t\t\treturn finding.witness.kind === "token"\n\t\t\t\t? Option.some({ finding, token: finding.witness.token })\n\t\t\t\t: Option.none()\n',
			replacement: "\t\t\treturn Option.none()\n",
			why: "A misused or lost case's token is never judged alone, so a run names it as the failure's replay whatever it does replayed; the property fails."
		}
	]
})

export const aRunNamesNoReplayThatPassesAlone = property.exhaust(finite(plantedSpace), {
	box: "a planted property that fails after a failure in its worker, and one that fails alone",
	needs: { directory: Scratch.dir },
	situations: [],
	check:
		({ directory }) =>
		(planted) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const root = yield* plantedAloneRoot(scratch, planted)
				const outcome = yield* runPackage({
					root,
					reach: "full",
					properties: { kind: "selected", selected: [], seed: Seed.make(1) }
				})
				const judged = yield* Effect.forEach(outcome.properties, (ran) =>
					judgedRunOf(root, ran.verdict)
				)
				assert.deepEqual(
					judged,
					planted === "carried"
						? [
								{
									kind: "unreproduced",
									finding: "falsified",
									alone: "replayed",
									replayed: "replayed",
									closest: "falsified"
								}
							]
						: [{ kind: "falsified", replayed: "falsified" }]
				)
			}),
	oracle: {
		kind: "specification",
		name: "toolchain-test replay of a failure's replay token fails as the failure did; a failure whose token passes alone names it as no replay, with the closest case its shrink held that fails alone"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/alone.ts",
			original:
				"\t\tconst verdict = yield* judgedAlone(searched, tokens, aloneOn(spec, kind, property, run.id))\n",
			replacement: "\t\tconst verdict = searched\n",
			why: "A run prints its search's verdict unjudged: the carried property's failure names its shrunk token as its replay, which passes replayed; the property fails."
		},
		{
			file: "packages/testing/src/runner/alone.ts",
			original:
				"\t\t\t\theld.pipe(\n\t\t\t\t\tRef.update(Arr.append(token)),\n\t\t\t\t\tEffect.andThen(Console.log(bestSoFarLineOf(run.id, token)))\n\t\t\t\t)\n",
			replacement: "\t\t\t\tConsole.log(bestSoFarLineOf(run.id, token))\n",
			why: "A run holds none of the cases its shrink printed, so an unreproduced failure never finds the closest held case that fails alone; the carried property's has none; the property fails."
		}
	]
})

export const anUnreproducedFailureStatesWhatItsTokenDidAlone = property.exhaust(
	finite(judgedAloneSpace),
	{
		box: "a failure whose token passes alone, is stale, loses its worker, fails, hangs, misuses its case or fails to open its need",
		needs: {},
		situations: [],
		check: () => (alone) =>
			Effect.sync(() => {
				const lines = findingLines(unreproducedOf(alone))
				const at = lines.indexOf("its token, which does not reproduce it: 't0'")
				assert.deepEqual(at === -1 ? lines : lines.slice(at + 1, -1), aloneStatedOf(alone))
			}),
		oracle: {
			kind: "specification",
			name: "below its token's line, an unreproduced failure states what the token did alone past its headline: the report of the worker it lost, its other failure, its need's failure"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/report.ts",
				original: "\t\t\t\t...aloneLines(finding.alone),\n",
				replacement: "",
				why: "A failure whose token lost its worker alone states only that it did (the full suite at grizzle 65cbe672: the worker's launch found no Node, exit 127, and the run said only `lost its worker on the replayed case`); the property fails."
			},
			{
				file: "packages/testing/src/runner/report.ts",
				original: `\t\t\treturn [\`judged alone: \${finding.failure}\`]\n`,
				replacement: "\t\t\treturn []\n",
				why: "A hung failure whose token fails alone otherwise states no word of how it failed; the property fails."
			}
		]
	}
)
