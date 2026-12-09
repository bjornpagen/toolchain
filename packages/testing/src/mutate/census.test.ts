/**
 * The census (mutate/census.ts) end to end on real worker images: each check of a checkout is a property, and the
 * census says whether it caught a bug. A kill of product source the check goes red under shows it, and else an operator
 * mutant of the product at a place the check ran; a kill of test scope (the harness), a kill that edits nothing and a
 * kept case show nothing, so a check that runs the product without asserting it never caught a bug, whatever its other
 * kills and kept cases, and so does one whose run alone a kill or mutant of the product turns red (a case its pool
 * ended), since a red by its run is no check of the code; a check red with no mutant, or one that runs the product
 * where its mutants never reach (a child process of a worker that loads the code in process, whose probe survives it),
 * cannot be judged. The checks start processes that load the hook (hook.ts), so the property needs Checkout.dir.
 */
import { Array as Arr, Effect } from "effect"
import { Digest } from "effect/crypto"
import type { ChildProcessSpawner } from "effect/process"
import { assert } from "#assert.ts"
import { array, element } from "#gen.ts"
import { noFamilies } from "#mutants.ts"
import {
	type Census,
	checkGen,
	checkoutOf,
	expectedForeignOf,
	expectedOf,
	KILLS,
	reportOf,
	IMPORTED,
	SOURCES,
	TRACKED
} from "#mutate/census.fixtures.ts"
import { censusOf } from "#mutate/census.ts"
import { Checkout } from "#mutate/checkout.ts"
import { foreignPool, foreignSubject } from "#mutate/foreign.ts"
import { imagesOf } from "#mutate/image.ts"
import { checkProperty, processPool } from "#mutate/processes.fixtures.ts"
import type { Subject } from "#mutate/schedule.ts"
import { treesOf } from "#mutate/tree.ts"
import { property, PropertyId, ReplayToken } from "#property.ts"
import { noVerdicts } from "#runner/affected.ts"
import { hashing } from "#runner/closure.fixtures.ts"
import { ModuleSyntax } from "#runner/closure.ts"
import { runnerLimits } from "#runner/limits.ts"
import { productOf } from "#scope.ts"

export const censusOfChecks = property.explore(
	(source): Census => ({
		checks: Arr.prepend(source.draw(array(checkGen, { min: 0, max: 1 })), source.draw(checkGen)),
		loading: source.draw(element(["in-process", "tree"] as const))
	}),
	{
		needs: { checkout: Checkout.dir, hashing },
		situations: [
			"catches by kill",
			"catches by mutant",
			"never-caught",
			"unjudged",
			"a harness kill that caught nothing",
			"a kept case that caught nothing",
			"an ended check that caught nothing"
		],
		check:
			({ hashing: services }, c) =>
			(census) =>
				Effect.gen(function* () {
					const { syntax, digest } = yield* services
					const checkout = yield* checkoutOf(census)
					const pool = yield* processPool
					const trees = yield* treesOf(checkout)
					const images = yield* imagesOf(checkout, trees)
					const subjects = Arr.map(census.checks, (check, index): Subject => ({
						id: PropertyId(`check${String(index)}`),
						property: checkProperty(
							Arr.map(check.kills, (name) => KILLS[name]),
							Array.from({ length: check.kept }, () => ({
								token: ReplayToken(`check${String(index)}:kept`),
								reason: "a kept case of the check",
								since: "2026-11-19"
							}))
						),
						loading: census.loading
					}))
					const counted = yield* censusOf(pool, images, {
						witnesses: { seed: 1, limits: runnerLimits },
						checkout,
						pkg: checkout,
						subjects,
						product: productOf(TRACKED),
						sources: SOURCES,
						families: noFamilies,
						equivalent: [],
						kills: noVerdicts.kills,
						edits: noVerdicts.edits,
						reading: { kind: "places" },
						settled: () => Effect.void
					}).pipe(
						Effect.provideService(Digest.Digest, digest),
						Effect.provideService(ModuleSyntax, syntax)
					)
					const reported = Arr.map(counted, reportOf)
					c.noteAll(reported)
					for (const [check, report] of Arr.zip(census.checks, reported)) {
						if (
							report === "never-caught" &&
							Arr.contains(check.kills, "a harness bug") &&
							check.harness
						) {
							c.note("a harness kill that caught nothing")
						}
						if (report === "never-caught" && check.kept > 0) {
							c.note("a kept case that caught nothing")
						}
						if (report === "never-caught" && check.product === "ended") {
							c.note("an ended check that caught nothing")
						}
					}
					assert.deepEqual(
						reported,
						Arr.map(census.checks, (check) => expectedOf(census, check))
					)
				}),
		oracle: {
			kind: "specification",
			name: "unjudged when red with no mutant or run where no mutant reaches; caught by its kill when a product kill turns its checks red; else by a mutant when it pins the product; else never-caught, whatever its harness kills, kept cases and reds by its run"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/scope.ts",
				original: "tracked.has(file) && !isTestScope(file)",
				replacement: "tracked.has(file)",
				why: "A kill of the harness counts as a catch, so a check that pins only its own support code, and runs the product without asserting it, is kept as one that caught a bug."
			},
			{
				file: "packages/testing/src/mutate/census.ts",
				original: 'one.property === id && one.verdict.kind === "killed" ? [one.kill] : []',
				replacement: "one.property === id ? [one.kill] : []",
				why: "A kill counts whatever its verdict, so a check whose one kill of the product survives it, and which catches nothing else, is counted as catching."
			},
			{
				file: "packages/testing/src/mutate/census.ts",
				original:
					"(pursuit) => Option.isNone(pursuit.found) && pursuit.next < pursuit.queue.length",
				replacement: "(pursuit) => false",
				why: "No operator mutant is ever tried, so a check that pins the product with no kill of its own is counted as never having caught a bug."
			},
			{
				file: "packages/testing/src/mutate/census.ts",
				original: 'verdict.kind === "green" ? [probe] : []',
				replacement: "[]",
				why: "The probes are not read, so a check that runs the product in a child process its mutants never reach is counted as never having caught a bug rather than unjudged."
			},
			{
				file: "packages/testing/src/mutate/census.ts",
				original: 'verdict?.kind !== "red" || verdict.red.kind !== "checked"',
				replacement: 'verdict?.kind !== "red"',
				why: "A mutant that turns a check red by its run alone, a case its pool ended, counts as its catch, so a check that ends where the product answers wrong, and never asserts it, is kept as one that caught a bug."
			},
			{
				file: "packages/testing/src/mutate/kills.ts",
				original: '\t\t: { kind: "unjudged", red, why: "red by its run" }',
				replacement: '\t\t: { kind: "killed", red }',
				why: "A kill that turns a check red by its run alone, a case its pool ended, is killed, so a check that ends where the product answers wrong, and never asserts it, is counted as caught by its kill."
			},
			{
				file: "packages/testing/src/mutate/operators.ts",
				original: '\t\t\t\tif (verdict.kind === "red") {',
				replacement: "\t\t\t\tif (false) {",
				why: "A check red with no mutant passes its coverage pass and is pursued with mutants, each of whose trials it fails for reasons of its own, so it is counted as catching."
			}
		]
	}
)

/**
 * A foreign test command's modules (mutate/foreign.ts: a Vitest file judged where it is, its run whole its witness, red
 * on a non-zero exit) stand in the census as properties do: a module that runs the product strictly is caught by a
 * mutant, one red with no mutant is unjudged, and one that runs the product without asserting it, or not at all,
 * never caught a bug. Each check runs as `node check<n>.ts` in a fresh image's root.
 */
export const censusOfForeignModules = property.explore(
	(source): Census => ({
		checks: Arr.prepend(source.draw(array(checkGen, { min: 0, max: 1 })), source.draw(checkGen)),
		loading: "tree"
	}),
	{
		needs: { checkout: Checkout.dir, hashing },
		situations: ["catches by mutant", "never-caught", "unjudged"],
		check:
			({ hashing: services }, c) =>
			(census) =>
				Effect.gen(function* () {
					const { syntax, digest } = yield* services
					const checkout = yield* checkoutOf(census)
					const trees = yield* treesOf(checkout)
					const images = yield* imagesOf(checkout, trees)
					const spawning = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>()
					const counted = yield* censusOf(
						foreignPool({ argv: ["node"], directory: "" }, spawning),
						images,
						{
							witnesses: { seed: 1, limits: runnerLimits },
							checkout,
							pkg: checkout,
							subjects: Arr.map(census.checks, (_, index) =>
								foreignSubject(`check${String(index)}.ts`)
							),
							product: productOf(TRACKED),
							sources: SOURCES,
							families: noFamilies,
							equivalent: [],
							kills: noVerdicts.kills,
							edits: noVerdicts.edits,
							reading: { kind: "files", importClosure: () => IMPORTED },
							settled: () => Effect.void
						}
					).pipe(
						Effect.provideService(Digest.Digest, digest),
						Effect.provideService(ModuleSyntax, syntax)
					)
					const reported = Arr.map(counted, reportOf)
					for (const report of reported) {
						if (report !== "catches by kill") {
							c.note(report)
						}
					}
					assert.deepEqual(reported, Arr.map(census.checks, expectedForeignOf))
				}),
		oracle: {
			kind: "specification",
			name: "a foreign module is unjudged when red with no mutant, caught by a mutant when it pins the product, else never-caught"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/mutate/foreign.ts",
				original: "code === 0 ? passedWhole : failedWhole(Str.slice(-2000)(printed))",
				replacement: "passedWhole",
				why: "A foreign module's exit code is not read, so every run of it is green: one that pins the product survives every mutant and one red with no mutant is judged, both read as never having caught a bug."
			},
			{
				file: "packages/testing/src/mutate/census.ts",
				original: "imported.has(source.file)",
				replacement: "false",
				why: "A foreign module's import closure is not read, so the product files it runs, which no coverage of another runner's transformed modules names, face it with no mutant, and one that pins the product is counted as never having caught a bug."
			}
		]
	}
)
