import { Array as Arr, Effect, FileSystem, Option, Schema } from "effect"
import { Digest } from "effect/crypto"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { imagesOf } from "#mutate/image.ts"
import { realPathOf } from "#mutate/mutated.ts"
import {
	expectedOf,
	givenHomeOf,
	leftBy,
	type Place,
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
/**
 * A mutant's image keeps a toolchain-test cache of its own (mutate/pool.ts Cache, mutate/image.ts, runner/lease.ts,
 * runner/cache-home.ts): two runs one after another, their images open at once, each a lease of the mutator's pool
 * (runner/lease.ts mutantPoolOf) from an image of the checkout, unmutated or serving a mutant through its workers'
 * module hook, as an in-process kill trial does, whose forker's environment gives a cache home of the case's own and
 * names a cache of the case's own as the one it keeps for that home (cache-home.ts cacheVariable), as a forker under a
 * mutant's image is given one. Each run's worker says where its process keeps its cache and its watched children's
 * records, and where a program it starts under a cache home of its own would keep its cache, and reads one text's
 * specifiers as its process reads every module's (specifiers.fixtures.ts readsSpecifiers), and the property then
 * leaves a reading naming the run in the store the run used. An unmutated run keeps both in its forker's cache and
 * reads what the latest unmutated run before it left in the forker's store, or the text's parse, which it keeps there;
 * a mutant's run keeps both in its image's own cache, reads the text's parse whatever any store holds, keeps it in its
 * image's own store and leaves the forker's as it was; either's program under a cache home of its own keeps its cache
 * under that home, as a consumer's run a case starts does; and a mutant's cache is gone once its image closes. What
 * the cache holds is keyed by what was run, never by the code that ran it: where a mutant's processes shared their
 * forker's cache, a mutant of the code that writes an entry kept it for every later run of the unmutated code, and
 * took the unmutated code's entries in place of its own work. The check starts pools from the checkout, so the
 * property needs Checkout.dir: its kills run in a worker tree. Oracle: the specification, stated in the check from the
 * drawn runs (specifiers.fixtures.ts expectedOf).
 */
import { cacheNamedFor, cacheVariable } from "#runner/cache-home.ts"
import { digests } from "#runner/cache.fixtures.ts"
import { workerEnvironmentOf } from "#runner/environment.ts"
import { mutantPoolOf } from "#runner/lease.ts"
import { runnerLimits } from "#runner/limits.ts"
import { specifierStoreIn, storedSpecifiers, storeSpecifiers } from "#runner/specifier-store.ts"
import { widthOf } from "#workers.ts"

export const aMutantsImageKeepsACacheOfItsOwn = property.exhaust(runPairs, {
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
				const home = `${scratch}/home`
				const forkers = `${scratch}/forkers`
				const forkersNaming = yield* Effect.orDie(
					cacheNamedFor({ HOME: scratch, XDG_CACHE_HOME: home }, forkers)
				)
				const key = yield* Effect.provideService(plantedKey, Digest.Digest, sha)
				const target = yield* realPathOf(`${packageRoot}/src/mutate/mark.fixtures.ts`)
				const trees = yield* treesOf(packageRoot)
				const pool = yield* mutantPoolOf(
					packageRoot,
					packageRoot,
					workerEnvironmentOf([], {
						...process.env,
						XDG_CACHE_HOME: home,
						[cacheVariable]: forkersNaming
					})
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
							const wrote = yield* Schema.decodeEffect(ReadJson)(written)
							const own = Option.liftPredicate(image.cache, (cache) => cache.kind === "own")
							const placeOf = (named: string, within: string): Place => {
								if (named === `${forkers}${within}`) {
									return "forker's"
								}
								return Option.exists(own, (cache) => named === `${cache.directory}${within}`)
									? "own"
									: "elsewhere"
							}
							const heldByForkers = yield* storedSpecifiers(specifierStoreIn(forkers), key)
							const heldByOwn = yield* Option.match(own, {
								onNone: () => Effect.succeedNone,
								onSome: (cache) => storedSpecifiers(specifierStoreIn(cache.directory), key)
							})
							const seen: Seen = {
								read: wrote.specifiers,
								places: {
									cache: placeOf(wrote.cache, ""),
									children: placeOf(wrote.children, "/children"),
									given:
										wrote.given === `${givenHomeOf(file)}/toolchain-test`
											? "under its home"
											: "elsewhere"
								},
								forkers: heldByForkers,
								own: heldByOwn
							}
							const used = own.pipe(
								Option.match({ onNone: () => forkers, onSome: (cache) => cache.directory })
							)
							yield* storeSpecifiers(specifierStoreIn(used), key, leftBy(run))
							return { seen, own: Option.map(own, (cache) => cache.directory) }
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
		name: "an unmutated run keeps its caches in its forker's cache and reads and writes its store, and a mutant's run keeps them in a cache of its image's own that goes with the image, reads the text's parse, keeps it there, and leaves its forker's as it was"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/cache-home.ts",
			original:
				"\tconst variable = yield* Config.option(Config.String(cacheVariable))\n\tif (Option.isNone(variable)) {\n",
			replacement:
				'\tconst variable = yield* Config.option(Config.String("TOOLCHAIN_TEST_CACHE_UNREAD"))\n\tif (Option.isNone(variable)) {\n',
			why: "A process keeps its cache under its cache home whatever its starter named, as every process did before a cache could be named: an unmutated run keeps the text's reading there and leaves its forker's store empty, and a mutant's run keeps its reading and its children's records there too and none in its image's own; this property fails."
		},
		{
			file: "packages/testing/src/runner/cache-home.ts",
			original: "\treturn named.home === home ? named.cache : `${home}/toolchain-test`\n",
			replacement: "\treturn named.cache\n",
			why: "The cache a process's starter named is kept whatever cache home the process was given: a consumer's run that a case starts under a cache home of its own keeps its verdicts in its image's cache, where every other case's run reads them and the case that started it finds none; this property fails, a program given a cache home keeping its cache elsewhere."
		},
		{
			file: "packages/testing/src/runner/cache-home.ts",
			original:
				"\t\tEffect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(environment)),\n",
			replacement:
				"\t\tEffect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv()),\n",
			why: "An image's cache is named for the cache home of the process that leases its workers, never the one the workers are given: under a forker given another, a mutant's workers read the naming as one for a home that is not theirs and keep their forker's home's cache; this property fails, a mutant's run keeping nothing in its image's own."
		},
		{
			file: "packages/testing/src/runner/specifier-store.ts",
			original:
				"export const specifierStoreHere = Effect.map(toolchainTestCache, specifierStoreIn)",
			replacement:
				"export const specifierStoreHere = Effect.map(toolchainTestCache, (cache) => specifierStoreIn(`${cache}/apart`))",
			why: "The specifier store is chosen apart from the store of the process's cache: no run keeps its reading in the store of the cache it was given, and an unmutated run reads none the run before it left there; this property fails."
		},
		{
			file: "packages/testing/src/mutate/image.ts",
			original: 'const own: Cache = { kind: "own", directory }',
			replacement: 'const own: Cache = { kind: "forker\'s" }',
			why: "A mutant's image keeps its forker's cache, as every image did: a mutant's run after an unmutated one reads what that run left there in place of the text's parse, and a mutant's run keeps its reading in the store the next unmutated run reads; this property fails."
		},
		{
			file: "packages/testing/src/runner/lease.ts",
			original: "const named = yield* cacheEnvironmentOf(image.cache, given)",
			replacement: 'const named = yield* cacheEnvironmentOf({ kind: "forker\'s" }, given)',
			why: "A lease starts its workers without naming their image's own cache, so a mutant's workers keep their forker's: a mutant's run keeps its reading there and none in its image's own; this property fails."
		},
		{
			file: "packages/testing/src/runner/environment.ts",
			original: "\tcacheVariable\n] as const",
			replacement: `\t\`\${cacheVariable}_UNREAD\`\n] as const`,
			why: "The cache a process's starter named is no worker variable, so the pools it starts hand it to no worker and a mutant's worker's own pools keep the cache under their home: an unmutated run under a forker whose environment names a cache keeps the text's reading under its cache home and leaves its forker's empty; this property fails."
		},
		{
			file: "packages/testing/src/mutate/image.ts",
			original:
				"yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(directory, { recursive: true })))",
			replacement: "yield* Effect.addFinalizer(() => Effect.void)",
			why: "A mutant's cache outlives its image, so a census keeps every mutant's cache in its run's directory until the run ends; this property fails where a run's worker served a mutant."
		}
	]
})
