/**
 * The verdicts a kill command reads (runner/affected.ts verdictsAt) of a package with no verdict key, here one in a
 * scratch directory outside any git repository: none answered and none kept (noVerdicts), and one line saying why, as
 * `toolchain-test run` says it of a run (cli.ts runnerRun), so a census or kill run that judges every kill afresh says
 * so. Oracle: the specification.
 */
import { Array as Arr, Effect, String as Str } from "effect"
import { assert } from "#assert.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { noVerdicts, verdictsAt } from "#runner/affected.ts"
import { bareRunner, shownBy, unkeyedPlaces } from "#runner/unkeyed.fixtures.ts"

export const verdictsWithNoKeySayWhy = property.exhaust(unkeyedPlaces, {
	box: "a package in a scratch directory outside any git repository, of no property, under a runner of no module",
	needs: { directory: Scratch.dir },
	situations: [],
	check:
		({ directory }) =>
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const root = yield* directory
					const { value, lines } = yield* shownBy(verdictsAt(root, bareRunner, [], []))
					assert.ok(
						value === noVerdicts,
						"a package with no verdict key answers verdicts of its own"
					)
					assert.deepEqual(lines.length, 1, `lines: ${Arr.join(lines, " | ")}`)
					assert.ok(
						Str.startsWith("verdicts not read or recorded: ")(lines[0] ?? "") &&
							Str.includes(`${root} lies in no git repository`)(lines[0] ?? ""),
						`lines: ${Arr.join(lines, " | ")}`
					)
				})
			),
	oracle: {
		kind: "specification",
		name: "a kill command's verdicts of a package with no verdict key are none, said once with why"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original: `\t\tif (Result.isFailure(weighing)) {\n\t\t\tyield* Console.log(\n\t\t\t\t\`verdicts not read or recorded: \${Inspectable.toStringUnknown(weighing.failure, 0)}\`\n`,
			replacement: `\t\tif (Result.isFailure(weighing)) {\n\t\t\tyield* Effect.succeed(\n\t\t\t\t\`verdicts not read or recorded: \${Inspectable.toStringUnknown(weighing.failure, 0)}\`\n`,
			why: "A kill command's verdicts of a package with no verdict key are none with nothing said, so a census judges every kill afresh and never says why; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original: `\t\t\t\t\`verdicts not read or recorded: \${Inspectable.toStringUnknown(weighing.failure, 0)}\`\n`,
			replacement: '\t\t\t\t"verdicts not read or recorded"\n',
			why: "The line says the verdicts are not read but not why (the package lies in no git repository); the property fails."
		}
	]
})
