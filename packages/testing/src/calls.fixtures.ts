import { Array as Arr, Effect, FileSystem, String as Str } from "effect"
import { CallCounter, type Coverage } from "#calls.ts"
import { UNRUN_BUDGET } from "#runner/budgets.fixtures.ts"

/**
 * What a count of calls (calls.ts) counts: a function whose loop earns V8's tier-up as it runs, so a call of it before
 * a count may leave a request for optimized code standing, and the count of its calls in one synchronous block; and a
 * package a run routes by the coverage its properties' workers start in (routedRunRoot).
 */

/** This module, as a count names the file of the function it counts. */
const COUNTED_FILE = "/calls.fixtures.ts"

/** The function a case calls and counts: a loop long enough that one call of it earns its tier-up. */
const stepped = (n: number): number => {
	let a = n
	for (let i = 0; i < 1000; i += 1) {
		a = (a * 31 + i) % 1_000_003
	}
	return a
}

/** `times` calls of `stepped`, the first fed `from` and each later one the last's result. */
const stepping = (times: number, from: number): number => {
	let a = from
	for (let i = 0; i < times; i += 1) {
		a = stepped(a)
	}
	return a
}

/**
 * What one call of `stepped` gives as this module loads, before any case counts it, and every count's calls are fed
 * first: the call is what a worker's earlier work leaves a function a later count reads, its tier-up asked for before
 * that count. In a worker that counts calls from its start it is counted under the one mode the worker counts in; a
 * count started only at the first count (calls.test.ts's kill) meets its standing request and counts one call twice.
 */
const LOADED = stepping(1, 0)

/** `stepped`'s calls in a take of the counts: its count in each script of this module. */
const steppedIn = (scripts: Coverage): number =>
	Arr.reduce(
		Arr.filter(scripts, (script) =>
			Str.endsWith(COUNTED_FILE)(Arr.headNonEmpty(Str.split(script.url, "?")))
		),
		0,
		(n: number, script) =>
			Arr.reduce(
				Arr.filter(script.functions, (f) => f.functionName === "stepped"),
				n,
				(m: number, f) => m + Arr.reduce(Arr.take(f.ranges, 1), 0, (c: number, r) => c + r.count)
			)
	)

/**
 * The count of `counted` calls of `stepped` after `warm` calls of it outside the count, under the check's counter
 * (CallCounter): restarted, taken, the calls, taken, in one synchronous block.
 */
export const countedAfter = (
	warm: number,
	counted: number
): Effect.Effect<number, never, CallCounter> =>
	CallCounter.use((calls) =>
		Effect.sync(() => {
			stepping(warm, LOADED)
			calls.restart()
			calls.take()
			stepping(counted, LOADED)
			return steppedIn(calls.take())
		})
	)

/** What each module of a routed package (routedRunRoot) is named for: the mode its property's workers must count in. */
type Routed = "counting" | "plain" | "guided"

/**
 * The module `routed`.test.ts of a routed package: one property over two values whose every case fails unless its
 * worker's coverage started as its kind says, `calls` for the one whose needs hold callCounting (and its count of 5
 * calls after 0 or 1000 more reads 5), `blocks` for the one guided by its own file's blocks, `none` for the one that
 * counts nothing.
 */
const routedModule = (routed: Routed): string => {
	const mode = routed === "counting" ? "calls" : routed === "guided" ? "blocks" : "none"
	return Arr.join(
		[
			`import { Effect } from "${import.meta.resolve("effect")}"`,
			`import { countedAfter } from "${import.meta.resolve("#calls.fixtures.ts")}"`,
			`import { callCounting } from "${import.meta.resolve("#calls.ts")}"`,
			`import { coverageMode } from "${import.meta.resolve("#coverage.ts")}"`,
			`import { finite, int } from "${import.meta.resolve("#gen.ts")}"`,
			`import { property } from "${import.meta.resolve("#property.ts")}"`,
			`export const ${routed} = property.exhaust(finite(int(0, 1)), {`,
			'\tbox: "two values",',
			routed === "counting" ? "\tneeds: { calls: callCounting }," : "\tneeds: {},",
			...(routed === "guided" ? ['\tguide: { blocks: ["/guided.test.ts"] },'] : []),
			"\tsituations: [],",
			"\tcheck: () => (warm) =>",
			"\t\tEffect.gen(function* () {",
			routed === "counting"
				? "\t\t\tconst counted = yield* countedAfter(warm * 1000, 5)"
				: "\t\t\tconst counted = 5",
			`\t\t\tif (coverageMode() !== "${mode}" || counted !== 5) {`,
			`\t\t\t\treturn yield* Effect.fail(\`a ${routed} property's worker counts \${coverageMode()}, its count of 5 calls \${counted}\`)`,
			"\t\t\t}",
			"\t\t}),",
			`\toracle: { kind: "specification", name: "a property planted to run where its worker counts ${mode}" },`,
			"\tkept: [],",
			"\tkills: []",
			"})",
			""
		],
		"\n"
	)
}

/**
 * Writes into `directory` a package a run can load and gives the directory: a runner config with no services (as
 * runner/runs.fixtures.ts countedRunRoot's), `counting.test.ts`, a property whose needs hold callCounting, and, as
 * `beside` says, `plain.test.ts`, one that counts nothing, and `guided.test.ts`, one guided by its own file's blocks,
 * each failing unless its worker counts as it must (routedModule). Each import is the file URL this module resolves,
 * as countedRunRoot's are; it is written where a case runs, never kept in the checkout.
 */
export const routedRunRoot = (
	directory: string,
	beside: Readonly<{ plain: boolean; guided: boolean }>
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const routed: ReadonlyArray<Routed> = [
			"counting",
			...(beside.plain ? ["plain" as const] : []),
			...(beside.guided ? ["guided" as const] : [])
		]
		yield* fs.writeFileString(
			`${directory}/test.config.ts`,
			Arr.join(
				[
					`import { Layer } from "${import.meta.resolve("effect")}"`,
					`import { defineRunner, noMutation } from "${import.meta.resolve("#runner/config.ts")}"`,
					"export default defineRunner({",
					`\tbudget: { run: ${String(UNRUN_BUDGET)}, modules: ${String(UNRUN_BUDGET)} },`,
					`\tinclude: [${Arr.join(
						Arr.map(routed, (module) => `"${module}.test.ts"`),
						", "
					)}],`,
					"\tsmallStack: [],",
					"\tconditions: [],",
					"\tenvironment: [],",
					"\tlayer: Layer.empty,",
					"\tmutation: noMutation",
					"})",
					""
				],
				"\n"
			)
		)
		yield* Effect.forEach(
			routed,
			(module) => fs.writeFileString(`${directory}/${module}.test.ts`, routedModule(module)),
			{ discard: true }
		)
		return { directory, modules: routed.length }
	})
