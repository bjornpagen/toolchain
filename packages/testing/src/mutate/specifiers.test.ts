import { Array as Arr, Effect, FileSystem, Option, Schema } from "effect"
import { Digest } from "effect/crypto"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { imagesOf } from "#mutate/image.ts"
import { realPathOf } from "#mutate/mutated.ts"
import {
	expectedOf,
	leftBy,
	plantedKey,
	READ_FILE,
	ReadJson,
	readCase,
	runPairs,
	type Seen,
	situationOf
} from "#mutate/specifiers.fixtures.ts"
import { mutantText } from "#mutate/templates.fixtures.ts"
import { treesOf } from "#mutate/tree.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { digests } from "#runner/cache.fixtures.ts"
/**
 * A mutant's image reads and writes a specifier store of its own (mutate/pool.ts Specifiers, mutate/image.ts,
 * runner/lease.ts): two runs one after another, their images open at once, each a lease of the mutator's pool
 * (runner/lease.ts mutantPoolOf) from an image of the checkout, unmutated or serving a mutant through its workers'
 * module hook, as an in-process kill trial does, whose forker's environment names a store of the case's own as the one
 * it reads (specifier-store.ts specifiersVariable). Each run's worker reads one text's specifiers as its process reads
 * every module's (specifiers.fixtures.ts readsSpecifiers), and the property then leaves a reading naming the run in the
 * store the run used. An unmutated run reads what the latest unmutated run before it left in the forker's store, or
 * the text's parse, which it keeps there; a mutant's run reads the text's parse whatever any store holds, keeps it in
 * its image's own store and leaves the forker's as it was; and a mutant's store is gone once its image closes. The
 * store keys a reading by its text and parser, never by the code that reads the parse: where a mutant's processes
 * shared their forker's store, a mutant of that code kept its reading for every later run of the unmutated code, and
 * took the unmutated code's readings in place of its own. The check starts pools from the checkout, so the property
 * needs Checkout.dir: its kills run in a worker tree. Oracle: the specification, stated in the check from the drawn
 * runs (specifiers.fixtures.ts expectedOf).
 */
import { workerEnvironmentOf } from "#runner/environment.ts"
import { mutantPoolOf } from "#runner/lease.ts"
import { runnerLimits } from "#runner/limits.ts"
import { specifiersVariable, storedSpecifiers, storeSpecifiers } from "#runner/specifier-store.ts"
import { widthOf } from "#workers.ts"

export const aMutantsImageReadsAndWritesAStoreOfItsOwn = property.exhaust(runPairs, {
	box: "two runs with their images open at once, each unmutated or serving a mutant",
	needs: { checkout: Checkout.dir, directory: Scratch.dir, digest: digests },
	situations: [
		"an unmutated run after a mutant's",
		"a mutant's run after an unmutated one",
		"runs of two mutants' images",
		"two unmutated runs"
	],
	check:
		({ checkout, directory, digest }, c) =>
		(pair) =>
			Effect.gen(function* () {
				c.note(situationOf(pair))
				const root = yield* checkout
				const packageRoot = yield* realPathOf(root)
				const scratch = yield* directory
				const sha = yield* digest
				const fs = yield* FileSystem.FileSystem
				const forkers = `${scratch}/forkers`
				const key = yield* Effect.provideService(plantedKey, Digest.Digest, sha)
				const target = yield* realPathOf(`${packageRoot}/src/mutate/mark.fixtures.ts`)
				const trees = yield* treesOf(packageRoot)
				const pool = yield* mutantPoolOf(
					packageRoot,
					packageRoot,
					workerEnvironmentOf([], { ...process.env, [specifiersVariable]: forkers })
				)
				const images = yield* imagesOf(packageRoot, trees)
				const runs = yield* Effect.scoped(
					Effect.forEach(pair, (loads, run) =>
						Effect.gen(function* () {
							const file = `${scratch}/run-${String(run)}.json`
							const image = yield* images.open(
								"in-process",
								loads === "mutant" ? Option.some({ target, text: mutantText(2) }) : Option.none()
							)
							const results = yield* Effect.scoped(
								Effect.gen(function* () {
									const evaluator = yield* pool.lease(
										{ ...image, env: { [READ_FILE]: file } },
										widthOf(1),
										{ coverage: "none", runs: [] }
									)
									return yield* evaluator.evaluate([readCase(runnerLimits.deadline)], () => true, 0)
								})
							)
							assert.deepEqual(
								Arr.map(Arr.flatten(results), (result) => result.outcome),
								[
									{
										kind: "passed",
										kept: { kind: "nothing" },
										shown: { kind: "unshown" }
									}
								]
							)
							const written = yield* fs.readFileString(file)
							const read = yield* Schema.decodeEffect(ReadJson)(written)
							const own = Option.liftPredicate(
								image.specifiers,
								(specifiers) => specifiers.kind === "own"
							)
							const heldByForkers = yield* storedSpecifiers(forkers, key)
							const heldByOwn = yield* Option.match(own, {
								onNone: () => Effect.succeedNone,
								onSome: (store) => storedSpecifiers(store.directory, key)
							})
							const seen: Seen = { read, forkers: heldByForkers, own: heldByOwn }
							yield* storeSpecifiers(
								Option.match(own, { onNone: () => forkers, onSome: (store) => store.directory }),
								key,
								leftBy(run)
							)
							return { seen, own: Option.map(own, (store) => store.directory) }
						})
					)
				)
				const kept = yield* Effect.forEach(Arr.getSomes(Arr.map(runs, (run) => run.own)), (store) =>
					fs.exists(store)
				)
				const seen: ReadonlyArray<Seen> = Arr.map(runs, (run) => run.seen)
				assert.deepEqual(
					{ seen, kept },
					{
						seen: expectedOf(pair),
						kept: Arr.map(
							Arr.filter(pair, (loads) => loads === "mutant"),
							() => false
						)
					}
				)
			}),
	oracle: {
		kind: "specification",
		name: "an unmutated run reads and writes its forker's store, and a mutant's run reads the text's parse, keeps it in a store of its image's own that goes with the image, and leaves its forker's as it was"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/specifier-store.ts",
			original: "Config.option(Config.String(specifiersVariable))",
			replacement: 'Config.option(Config.String("TOOLCHAIN_TEST_SPECIFIERS_UNREAD"))',
			why: "A process reads toolchain-test's own store whatever its starter named, as every process did before a store could be named: an unmutated run keeps the text's reading there and leaves its forker's store empty, and a mutant's run keeps its reading there too and none in its image's own; this property fails."
		},
		{
			file: "packages/testing/src/mutate/image.ts",
			original: 'const own: Specifiers = { kind: "own", directory }',
			replacement: 'const own: Specifiers = { kind: "forker\'s" }',
			why: "A mutant's image reads its forker's store, as every image did: a mutant's run after an unmutated one reads what that run left there in place of the text's parse, and a mutant's run keeps its reading in the store the next unmutated run reads; this property fails."
		},
		{
			file: "packages/testing/src/runner/lease.ts",
			original: "...specifiersEnvironmentOf(image.specifiers),",
			replacement: '...specifiersEnvironmentOf({ kind: "forker\'s" }),',
			why: "A lease starts its workers without naming their image's own store, so a mutant's workers read their forker's: a mutant's run keeps its reading there and none in its image's own; this property fails."
		},
		{
			file: "packages/testing/src/runner/environment.ts",
			original: "\tspecifiersVariable\n] as const",
			replacement: `\t\`\${specifiersVariable}_UNREAD\`\n] as const`,
			why: "The store a process's starter named is no worker variable, so the pools it starts hand it to no worker and a mutant's worker's own pools read toolchain-test's store: an unmutated run under a forker whose environment names a store keeps the text's reading in toolchain-test's own and leaves its forker's empty; this property fails."
		},
		{
			file: "packages/testing/src/mutate/image.ts",
			original:
				"yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(directory, { recursive: true })))",
			replacement: "yield* Effect.addFinalizer(() => Effect.void)",
			why: "A mutant's store outlives its image, so a census keeps every mutant's readings in its run's directory until the run ends; this property fails where a run's worker served a mutant."
		}
	]
})
