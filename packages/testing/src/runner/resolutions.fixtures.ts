import { registerHooks } from "node:module"
import * as NodeServices from "@effect/platform-node/NodeServices"
import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Path,
	Record as Rec,
	Schema,
	String as Str
} from "effect"
import { ChildProcess } from "effect/process"
import { followed, type Gen, shuffled, subset } from "#gen.ts"
import type { CheckoutDir } from "#mutate/checkout.ts"
import { HARDENED_FLAGS } from "#runner/config.ts"
import {
	framesOf,
	freshChunksOf,
	handedFrom,
	resolutionsPayload,
	resolveKnown
} from "#runner/resolutions.ts"

/**
 * The resolutions property (resolutions.test.ts) runs a program of its own twice over a module graph it writes: once
 * handed nothing, as a run's parent starts, and once handed what the first run resolved, as a pool's worker starts. This
 * module is that program when run, and the support of the property that runs it.
 */

/**
 * The kinds of specifier the graph's entry module names, each a way Node's resolver reaches a module: a relative path
 * (to a module that names another in turn), the package's own imports map, a dependency's main export and a subpath of
 * its exports (the dependency reached through a symlink, as pnpm links one), and a builtin.
 */
type Kind = "relative" | "imports" | "main" | "subpath" | "builtin"

const KINDS: ReadonlyArray<Kind> = ["relative", "imports", "main", "subpath", "builtin"]

/** Every non-empty set of the kinds the entry names. */
export const kindSets: Gen<ReadonlyArray<Kind>> = subset(KINDS, { min: 1, max: KINDS.length })

/** The specifier the entry names for a kind, and the name the module it reaches exports. */
const named: Readonly<Record<Kind, readonly [specifier: string, name: string]>> = {
	relative: ["./sibling.js", "sibling+leaf"],
	imports: ["#own/inner.js", "inner"],
	main: ["dep", "dep"],
	subpath: ["dep/sub", "dep/sub"],
	builtin: ["node:path", "path"]
}

/**
 * Writes the graph of `kinds` into `directory`: a package of its own (an imports map, a dependency linked from its
 * node_modules to a store, as pnpm links one) whose entry, entry.js, names one specifier of each kind and exports what
 * those modules export, joined in the kinds' order.
 */
export const graphIn = (directory: string, kinds: ReadonlyArray<Kind>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const write = (path: string, text: string) => fs.writeFileString(`${directory}/${path}`, text)
		yield* fs.makeDirectory(`${directory}/own`, { recursive: true })
		yield* fs.makeDirectory(`${directory}/store/dep`, { recursive: true })
		yield* fs.makeDirectory(`${directory}/node_modules`, { recursive: true })
		yield* fs.symlink(`${directory}/store/dep`, `${directory}/node_modules/dep`)
		yield* write(
			"package.json",
			'{ "name": "graph", "type": "module", "imports": { "#own/*": "./own/*" } }\n'
		)
		yield* write(
			"store/dep/package.json",
			'{ "name": "dep", "type": "module", "exports": { ".": "./index.js", "./sub": "./sub.js" } }\n'
		)
		yield* write("store/dep/index.js", 'export const name = "dep"\n')
		yield* write("store/dep/sub.js", 'export const name = "dep/sub"\n')
		yield* write("leaf.js", 'export const name = "leaf"\n')
		yield* write(
			"sibling.js",
			'import { name as leaf } from "./leaf.js"\nexport const name = "sibling+" + leaf\n'
		)
		yield* write("own/inner.js", 'export const name = "inner"\n')
		const imports = Arr.map(kinds, (kind, at) =>
			kind === "builtin"
				? `import { basename as m${at} } from "${named[kind][0]}"`
				: `import { name as m${at} } from "${named[kind][0]}"`
		)
		const names = Arr.map(kinds, (kind, at) =>
			kind === "builtin" ? `m${at}("/x/path")` : `m${at}`
		)
		yield* write(
			"entry.js",
			`${Arr.join(imports, "\n")}\nexport const names = [${Arr.join(names, ", ")}]\n`
		)
	})

/** What the entry of a graph of `kinds` exports: each kind's module's name, in the kinds' order. */
export const namesOf = (kinds: ReadonlyArray<Kind>): ReadonlyArray<string> =>
	Arr.map(kinds, (kind) => named[kind][1])

/**
 * What a run of the program gives back: how many resolutions it made after it installed what it was handed, how many of
 * them reached Node's resolver, and what the graph's entry exports.
 */
const Ran = Schema.Struct({
	resolved: Schema.Finite,
	byNode: Schema.Finite,
	names: Schema.Array(Schema.String)
})

/**
 * The program's role: a run's parent, handed nothing; a pool's worker, handed what the parent run resolved; or a load's
 * parent, which takes what two of its processes started together hand back, each the parent run's payload whole.
 */
type Role = "parent" | "worker" | "merger"

/**
 * What a load's parent took of two processes' chunks, each the same resolutions (the merger's run): the resolutions the
 * chunks it would hand later processes hold, those of them that are distinct, and those it would hand again when a
 * third process handed the same back.
 */
const Merged = Schema.Struct({
	handed: Schema.Finite,
	distinct: Schema.Finite,
	again: Schema.Finite
})

/** The resolutions the chunks of `chunks` hold, a line each, and their distinct keys (resolutions.ts resolutionsText). */
const linesOf = (chunks: ReadonlyArray<Uint8Array>): readonly [lines: number, distinct: number] => {
	const zlib = process.getBuiltinModule("node:zlib")
	const lines = Arr.flatMap(framesOf(chunks), (deflated) =>
		Arr.filter(Str.split("\n")(zlib.inflateRawSync(deflated).toString("utf8")), Str.isNonEmpty)
	)
	const keys = new Set(Arr.map(lines, (line) => Arr.join(Arr.take(Str.split("\t")(line), 3), "\t")))
	return [lines.length, keys.size]
}

/**
 * The merger's run over the payload a parent's run wrote in `directory`: its chunks taken twice at once, as from two
 * processes started together, then once more, as from a third; what the load's parent would hand on, written down.
 */
export const mergedAs = (program: string, directory: string) =>
	Effect.scoped(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const mergedFile = `${directory}/merged.json`
			yield* Effect.ignore(fs.remove(mergedFile))
			const handle = yield* ChildProcess.make(
				process.execPath,
				[...HARDENED_FLAGS, program, directory, "merger"],
				{ stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: false }
			)
			yield* handle.exitCode
			const written = yield* Effect.orElseSucceed(fs.readFileString(mergedFile), () => "")
			return Option.getSuccess(Schema.decodeResult(Schema.fromJsonString(Merged))(written))
		})
	)

/** The program's path in a checkout of the testing package. */
export const resolutionsProgram = (checkout: CheckoutDir): string =>
	`${checkout}/src/runner/resolutions.fixtures.ts`

/**
 * The program run over the graph in `directory` as `role`: what it gave back, read from the file it wrote, or none when
 * it wrote nothing. A parent's run writes the payload (resolutions.ts resolutionsPayload) a worker's run is handed.
 */
export const ranAs = (program: string, directory: string, role: Role) =>
	Effect.scoped(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const ranFile = `${directory}/ran.json`
			yield* Effect.ignore(fs.remove(ranFile))
			const handle = yield* ChildProcess.make(
				process.execPath,
				[...HARDENED_FLAGS, program, directory, role],
				{ stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: false }
			)
			yield* handle.exitCode
			const written = yield* Effect.orElseSucceed(fs.readFileString(ranFile), () => "")
			return Option.getSuccess(Schema.decodeResult(Schema.fromJsonString(Ran))(written))
		})
	)

/** What a graph's entry exports: what its modules export, in the kinds' order. */
const Entry = Schema.Struct({ names: Schema.Array(Schema.String) })

/**
 * The program: it counts the resolutions that reach Node's resolver (a hook installed first, so it is the last a
 * resolution reaches), installs what it was handed as a worker (the payload a parent's run wrote) and then counts
 * every resolution (a hook installed last, the first a resolution reaches), imports the graph's entry, and writes what
 * it ran, and as a parent the payload of what it resolved.
 */
const program = (directory: string, role: Role) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const payloadFile = `${directory}/payload`
		if (role === "merger") {
			const payload = yield* fs.readFile(payloadFile)
			const chunks = payload.subarray(4)
			const [handed, distinct] = linesOf(freshChunksOf([chunks, chunks]))
			const [again] = linesOf(freshChunksOf([chunks]))
			const merged = yield* Schema.encodeEffect(Schema.fromJsonString(Merged))({
				handed,
				distinct,
				again
			})
			return yield* fs.writeFileString(`${directory}/merged.json`, merged)
		}
		const counts = { resolved: 0, byNode: 0 }
		registerHooks({
			resolve: (specifier, context, nextResolve) => {
				counts.byNode += 1
				return nextResolve(specifier, context)
			}
		})
		if (role === "worker") {
			const nodeFs = process.getBuiltinModule("node:fs")
			const fd = nodeFs.openSync(payloadFile, "r")
			handedFrom(fd)
			nodeFs.closeSync(fd)
		}
		resolveKnown()
		registerHooks({
			resolve: (specifier, context, nextResolve) => {
				counts.resolved += 1
				return nextResolve(specifier, context)
			}
		})
		const entry = yield* Effect.promise((): Promise<unknown> => import(`${directory}/entry.js`))
		const exported = yield* Schema.decodeUnknownEffect(Entry)(entry)
		if (role === "parent") {
			yield* fs.writeFile(payloadFile, resolutionsPayload())
		}
		const ran = yield* Schema.encodeEffect(Schema.fromJsonString(Ran))({
			...counts,
			names: exported.names
		})
		yield* fs.writeFileString(`${directory}/ran.json`, ran)
	})

/**
 * The test modules of the counted graph (countedGraphIn), by what an import of each loads in a process that loaded
 * nothing: itself, the loader each names, what it names as it loads and what it only resolves then, counted and never
 * followed, never what its `act` loads or resolves later.
 */
const COUNTED: Readonly<Record<"leafed" | "required" | "awaited", number>> = {
	leafed: 3,
	required: 4,
	awaited: 6
}

type Counted = keyof typeof COUNTED

const COUNTED_MODULES: ReadonlyArray<Counted> = ["leafed", "required", "awaited"]

/**
 * A worker's life over the counted graph: one to three of its test modules in the order the worker imports them, and
 * those of them whose `act` it runs once imported, as a case of the module's property runs.
 */
export const countedLives: Gen<
	readonly [order: ReadonlyArray<Counted>, acted: ReadonlyArray<Counted>]
> = followed(shuffled(COUNTED_MODULES, { min: 1, max: COUNTED_MODULES.length }), (order) =>
	subset(order, { min: 0, max: order.length })
)

/** What an import of each module of `order` loads in a process that loaded nothing, by its name. */
export const countedAlone = (order: ReadonlyArray<Counted>): Readonly<Record<string, number>> =>
	Rec.fromEntries(Arr.map(order, (name) => [name, COUNTED[name]] as const))

/**
 * The counting program (count.mjs of the counted graph): it installs the resolutions of the checkout whose
 * resolutions.ts its first argument names, then lives a worker's life over the graph beside it: it imports each module
 * its second argument names, in order, through the graph's loader, as a worker imports each test module through
 * runner/load.ts; counts the modules that import loads as it settles, as a worker does as it readies a property
 * (`readied`); runs the module's `act` where its third argument names it; and counts every module's again once all
 * are done (`ended`). It writes both beside it.
 */
const COUNTING_PROGRAM = `import { writeFileSync } from "node:fs"
const { modulesLoadedBy, resolveKnown } = await import(process.argv[2])
resolveKnown()
const { imported } = await import("./loader.js")
const order = process.argv[3].split(",")
const acted = process.argv[4].split(",")
const href = (name) => new URL("./" + name + ".js", import.meta.url).href
const readied = {}
for (const name of order) {
	const module = await imported(href(name))
	readied[name] = modulesLoadedBy(href(name))
	if (acted.includes(name)) {
		await module.act()
	}
}
const ended = Object.fromEntries(order.map((name) => [name, modulesLoadedBy(href(name))]))
writeFileSync(new URL("./counted.json", import.meta.url), JSON.stringify({ readied, ended }))
`

/**
 * Writes the counted graph into `directory`: a loader that imports a module by its URL, as runner/load.ts does, which
 * every test module names; and three test modules, each with an `act` that loads more once the module is loaded, as a
 * case does. `leafed` names a leaf, and its act imports a module, `late`, that names a leaf of its own; `required`
 * names a CommonJS package whose entry requires a part of it as it loads, and its act requires another part through
 * the entry; `awaited` names `late`, imports the first leaf at its top level and resolves there the package's entry,
 * which it never loads, and its act resolves the entry's later part. So which modules a process has loaded as it
 * imports one of them, and from which of them each resolution comes, differ with the order and the acts, and what the
 * import loads does not.
 */
export const countedGraphIn = (directory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const write = (path: string, text: string) => fs.writeFileString(`${directory}/${path}`, text)
		yield* fs.makeDirectory(`${directory}/cjs`, { recursive: true })
		yield* write("package.json", '{ "name": "counted", "type": "module" }\n')
		yield* write("cjs/package.json", '{ "name": "cjs", "type": "commonjs" }\n')
		yield* write(
			"cjs/index.js",
			'require("./part.js")\nexports.later = () => require("./later.js")\n'
		)
		yield* write("cjs/part.js", "exports.part = 1\n")
		yield* write("cjs/later.js", "exports.later = 1\n")
		yield* write("loader.js", "export const imported = (href) => import(href)\n")
		yield* write("leaf.js", "export const leaf = 1\n")
		yield* write("late-leaf.js", "export const leaf = 2\n")
		yield* write("late.js", 'import "./late-leaf.js"\nexport const late = 1\n')
		yield* write(
			"leafed.js",
			'import "./loader.js"\nimport "./leaf.js"\nexport const act = () => import("./late.js")\n'
		)
		yield* write(
			"required.js",
			'import "./loader.js"\nimport cjs from "./cjs/index.js"\nexport const act = async () => cjs.later()\n'
		)
		yield* write(
			"awaited.js",
			'import "./loader.js"\nimport "./late.js"\nawait import("./leaf.js")\nimport.meta.resolve("./cjs/index.js")\nexport const act = async () => import.meta.resolve("./cjs/later.js")\n'
		)
		yield* write("count.mjs", COUNTING_PROGRAM)
	})

/** What the counting program wrote: each module's count as its import settled, and once every act was done. */
const Counts = Schema.Struct({
	readied: Schema.Record(Schema.String, Schema.Finite),
	ended: Schema.Record(Schema.String, Schema.Finite)
})

/**
 * The counting program run over the counted graph in `directory` under the resolutions of the checkout `checkout`,
 * living the life `order` and `acted` state: what it counted, or none when it wrote nothing.
 */
export const countedAs = (
	checkout: CheckoutDir,
	directory: string,
	order: ReadonlyArray<Counted>,
	acted: ReadonlyArray<Counted>
) =>
	Effect.scoped(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const paths = yield* Path.Path
			const resolutions = yield* paths.toFileUrl(`${checkout}/src/runner/resolutions.ts`)
			const handle = yield* ChildProcess.make(
				process.execPath,
				[
					...HARDENED_FLAGS,
					`${directory}/count.mjs`,
					resolutions.href,
					Arr.join(order, ","),
					Arr.join(acted, ",")
				],
				{ stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: false }
			)
			yield* handle.exitCode
			const written = yield* Effect.orElseSucceed(
				fs.readFileString(`${directory}/counted.json`),
				() => ""
			)
			return Option.getSuccess(Schema.decodeResult(Schema.fromJsonString(Counts))(written))
		})
	)

if (import.meta.main) {
	const [directory, role] = process.argv.slice(2)
	if (directory !== undefined && (role === "parent" || role === "worker" || role === "merger")) {
		await Effect.runPromise(program(directory, role).pipe(Effect.provide(NodeServices.layer)))
	}
}
