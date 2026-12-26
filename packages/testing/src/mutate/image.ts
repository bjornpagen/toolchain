import { Effect, FileSystem, Number as Num, Option, Path, Ref, type Scope } from "effect"
import type { Loading } from "#mutate/checkout.ts"
import type { MutatedFile, RealPath } from "#mutate/mutated.ts"
import type { Specifiers, WorkerImage } from "#mutate/pool.ts"
import { mutantIn, type TreeFailed, type Trees } from "#mutate/tree.ts"
import { processScratch } from "#resources/scratch.ts"
import { sharedStore } from "#runner/compile-cache.ts"

/** A string as a JavaScript string literal that decodes to it: its URI encoding holds no quote and no backslash. */
const literal = (text: string) => `decodeURIComponent("${encodeURIComponent(text)}")`

/** The name of the file that marks a process a coverage pass forked: `started-<pid>`. */
export const STARTED = "started-"

/**
 * The `--import` that marks each worker a coverage pass forks: a data: URL whose module writes an empty file named
 * `started-<pid>` into the pass's dump directory (NODE_V8_COVERAGE) as the process starts, when it is a child of
 * `parent`, the process that forks the pass's workers. A worker's dump is written only as it exits, so a worker ended
 * before it exits on its own (as the pool ends one past its grace) leaves its mark and no dump, and the pass reads that
 * as coverage lost, never as less coverage. A process a check starts has another parent and is not marked.
 */
export const startedMark = (parent: number): ReadonlyArray<string> => [
	"--import",
	`data:text/javascript,${encodeURIComponent(
		`import { mkdirSync, writeFileSync } from "node:fs"; import { join } from "node:path"; const dumps = process.env.NODE_V8_COVERAGE; if (process.ppid === ${String(parent)} && dumps !== undefined) { mkdirSync(dumps, { recursive: true }); writeFileSync(join(dumps, ${literal(STARTED)} + String(process.pid)), "") }`
	)}`
]

/**
 * What a run's workers start from: images of its checkout, as it is or with one mutant loaded, in process or in a
 * worker tree (open), and a coverage pass's (covered).
 */
export type Images = Readonly<{
	open: (
		loading: Loading,
		mutant: Option.Option<MutatedFile>
	) => Effect.Effect<WorkerImage, TreeFailed, Scope.Scope>
	covered: (dumps: string) => WorkerImage
}>

/**
 * The images of a run over the checkout at `checkout`, whose worker trees are `trees`. A mutant loaded in process is
 * served by the module hook (pool.ts Served), its text in a file of the run's directory for the enclosing scope; in a
 * tree, it is written into a tree lent for the enclosing scope (Trees.take), and the tree's own text is back when the
 * scope closes, before the tree is lent again: the image provides the file system and paths alone to what it holds,
 * never a context taken before its scope, whose Scope would hold the mutant to the run's end. An image that holds a
 * mutant, however it is loaded, reads and writes a specifier store of its own (pool.ts Specifiers), a directory of the
 * run's that goes when the enclosing scope closes; an image of the checkout as it is reads its forker's. A coverage
 * pass's image is the checkout as it is, with NODE_V8_COVERAGE naming the directory its dumps
 * go to, which every child process a check starts inherits, and each worker marked as it starts
 * (startedMark).
 */
export const imagesOf = Effect.fn("testing.mutate.imagesOf")(function* (
	checkout: RealPath,
	trees: Trees
) {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const texts = yield* processScratch({ prefix: "toolchain-mutants-" })
	const written = yield* Ref.make(0)
	const textFile = (text: string) =>
		Effect.gen(function* () {
			const index = yield* Ref.getAndUpdate(written, Num.increment)
			const file = path.join(texts, `${String(index)}.txt`)
			yield* Effect.acquireRelease(fs.writeFileString(file, text), () =>
				Effect.ignore(fs.remove(file))
			)
			return file
		}).pipe(Effect.orDie)
	const plain: WorkerImage = {
		root: checkout,
		served: Option.none(),
		env: {},
		compile: sharedStore,
		specifiers: { kind: "forker's" }
	}
	const ownStore = Effect.gen(function* () {
		const index = yield* Ref.getAndUpdate(written, Num.increment)
		const directory = path.join(texts, `specifiers-${String(index)}`)
		yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(directory, { recursive: true })))
		const own: Specifiers = { kind: "own", directory }
		return own
	})
	const loaded = (
		loading: Loading,
		mutant: Option.Option<MutatedFile>
	): Effect.Effect<WorkerImage, TreeFailed, Scope.Scope> => {
		switch (loading) {
			case "in-process":
				return Option.match(mutant, {
					onNone: () => Effect.succeed(plain),
					onSome: (served) =>
						Effect.map(textFile(served.text), (file): WorkerImage => ({
							...plain,
							served: Option.some({ mutant: served, textFile: file })
						}))
				})
			case "tree":
				return Effect.gen(function* () {
					const tree = yield* trees.take
					if (Option.isSome(mutant)) {
						yield* mutantIn(tree, mutant.value).pipe(
							Effect.provideService(FileSystem.FileSystem, fs),
							Effect.provideService(Path.Path, path)
						)
					}
					const image: WorkerImage = {
						...plain,
						root: tree.root,
						compile: { kind: "run", directory: tree.compile }
					}
					return image
				})
		}
	}
	const open = (
		loading: Loading,
		mutant: Option.Option<MutatedFile>
	): Effect.Effect<WorkerImage, TreeFailed, Scope.Scope> =>
		Effect.gen(function* () {
			const image = yield* loaded(loading, mutant)
			const specifiers = yield* Option.match(mutant, {
				onNone: () => Effect.succeed(plain.specifiers),
				onSome: () => ownStore
			})
			return { ...image, specifiers }
		})
	const images: Images = {
		open,
		covered: (dumps) => ({
			...plain,
			execArgv: startedMark(process.pid),
			env: { NODE_V8_COVERAGE: dumps }
		})
	}
	return images
})
