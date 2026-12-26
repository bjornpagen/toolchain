import {
	Array as Arr,
	Config,
	ConfigProvider,
	Effect,
	FileSystem,
	Option,
	Order,
	Schema,
	Stream,
	String as Str
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { boolean, element, finite } from "#gen.ts"
import { UNRUN_BUDGET } from "#runner/budgets.fixtures.ts"
import { compileCacheOf } from "#runner/compile-cache.ts"
import { HARDENED_FLAGS } from "#runner/config.ts"
import {
	type ConsumerFiles,
	consumerIn,
	type Layout,
	manifestOf,
	ran
} from "#runner/consumer.fixtures.ts"

/**
 * What the load-check property (loads.test.ts) draws, and the consumer package its check runs `toolchain-test load` in
 * twice: a package holding the library as a workspace link, in a git repository with its lockfile, its runner config
 * including test/*.test.ts, with a module that loads, a module that loads through a fixture module (test/shared.ts,
 * which the include leaves out), and the fault's modules: one that throws as it loads, two that import one fixture that
 * throws, or one that sets a global as it loads beside one that throws where none set it; between the two runs the
 * fixture may be changed to throw.
 */

/**
 * How a module can fail to load, or none; or how it loads with a handle left open, which holds no process of the load,
 * since its parent ends each process once it reported. Two faults are of two modules, which the load loads in one
 * process (loadRun): a fixture that throws imported by both, each failing and named, so no failure hides another's; and a module
 * that sets a global as it loads, sorted before one that throws where no module set it, which fails, as it fails alone
 * (load-child.ts: the global moved the process's ambient state, so the one after it is judged alone).
 */
type Fault =
	| "none"
	| "a temporal dead zone"
	| "a throwing initializer"
	| "an export that is no property"
	| "an exit as it loads"
	| "a handle left open"
	| "a sample of a space an exhaustion states"
	| "a throw two modules import"
	| "a global one module sets and another reads"

/** A case: the module that fails to load, if any, and whether the fixture is changed to throw before the second run. */
type Package = Readonly<{ fault: Fault; fixtureThrows: boolean }>

/** Every case: each fault and none, the fixture changed or not. */
export const packages = finite((source): Package => ({
	fault: source.draw(
		element([
			"none",
			"a temporal dead zone",
			"a throwing initializer",
			"an export that is no property",
			"an exit as it loads",
			"a handle left open",
			"a sample of a space an exhaustion states",
			"a throw two modules import",
			"a global one module sets and another reads"
		] as const)
	),
	fixtureThrows: source.draw(boolean)
}))

/** The consumer's layout: the library linked, in git, with its lockfile and TypeScript, so its loads are keyed. */
const layout: Layout = { library: "link", git: true, lockfile: true, typescript: true }

/**
 * A property module's imports and the spec every property of these modules shares; the properties never run. Each
 * samples a space of more than 2^20 cases, more than any run's fewest, so the load refuses none of them as one an
 * exhaustion states (load.ts exhaustibleRefusals), but the fault's sample of 100.
 */
const PROLOGUE = Arr.join(
	[
		'import { Effect } from "effect"',
		'import { int } from "@bjornpagen/testing/gen"',
		'import { property } from "@bjornpagen/testing/property"',
		'const spec = { needs: {}, situations: [], check: () => () => Effect.void, oracle: { kind: "specification", name: "never run" }, kept: [], kills: [] } as const',
		""
	],
	"\n"
)

/** The fault's module that fails, or loads, as `fault` says: test/fault.test.ts. */
const FAULT = "test/fault.test.ts"

/** The module beside it for a fault of two, which sorts before it: test/fault-too.test.ts. */
const FAULT_TOO = "test/fault-too.test.ts"

/** The files of the modules that fail to load as `fault` says, with the fixtures they import; none for no fault. */
const faultFiles = (fault: Fault): ConsumerFiles => {
	switch (fault) {
		case "none":
			return []
		case "a temporal dead zone":
			return [
				[
					FAULT,
					`${PROLOGUE}export const read = property.explore(int(0, 2 ** 20 + size), spec)\nconst size = 9\n`
				]
			]
		case "a throwing initializer":
			return [
				[
					FAULT,
					`${PROLOGUE}const size: number = (() => {\n\tthrow new Error("an initializer throws")\n})()\nexport const thrown = property.explore(int(0, 2 ** 20 + size), spec)\n`
				]
			]
		case "an export that is no property":
			return [[FAULT, `${PROLOGUE}export const helper = 9\n`]]
		case "an exit as it loads":
			return [
				[
					FAULT,
					`${PROLOGUE}process.exit(0)\nexport const exited = property.explore(int(0, 2 ** 20 + 9), spec)\n`
				]
			]
		case "a handle left open":
			return [
				[
					FAULT,
					`${PROLOGUE}setInterval(() => undefined, 1000)\nexport const held = property.explore(int(0, 2 ** 20 + 9), spec)\n`
				]
			]
		case "a sample of a space an exhaustion states":
			return [[FAULT, `${PROLOGUE}export const small = property.explore(int(0, 99), spec)\n`]]
		case "a throw two modules import":
			return [
				[
					"test/throws.ts",
					'throw new Error("the imported fixture throws")\nexport const thrown = 9\n'
				],
				[
					FAULT_TOO,
					`${PROLOGUE}import { thrown } from "./throws.ts"\nexport const first = property.explore(int(0, 2 ** 20 + thrown), spec)\n`
				],
				[
					FAULT,
					`${PROLOGUE}import { thrown } from "./throws.ts"\nexport const second = property.explore(int(0, 2 ** 20 + thrown), spec)\n`
				]
			]
		case "a global one module sets and another reads":
			return [
				[
					FAULT_TOO,
					`${PROLOGUE}Reflect.set(globalThis, "loadsFixtureGlobal", 9)\nexport const sets = property.explore(int(0, 2 ** 20 + 9), spec)\n`
				],
				[
					FAULT,
					`${PROLOGUE}if (!("loadsFixtureGlobal" in globalThis)) {\n\tthrow new Error("no module set the global")\n}\nexport const reads = property.explore(int(0, 2 ** 20 + 9), spec)\n`
				]
			]
	}
}

/** The failing modules of `drawn`'s package, each with what its failure says, in path order: none for no fault. */
const faultsOf = (drawn: Package): ReadonlyArray<readonly [module: string, says: string]> => {
	switch (drawn.fault) {
		case "none":
		case "a handle left open":
			return []
		case "a temporal dead zone":
			return [[FAULT, "Cannot access 'size' before initialization"]]
		case "a throwing initializer":
			return [[FAULT, "an initializer throws"]]
		case "an export that is no property":
			return [[FAULT, "test/fault.test.ts#helper is neither a Property nor a Family"]]
		case "an exit as it loads":
			return [[FAULT, "its process ended before it reported"]]
		case "a sample of a space an exhaustion states":
			return [[FAULT, "test/fault.test.ts#small samples a space of 100 cases, no more than the "]]
		case "a throw two modules import":
			return [
				[FAULT_TOO, "the imported fixture throws"],
				[FAULT, "the imported fixture throws"]
			]
		case "a global one module sets and another reads":
			return [[FAULT, "no module set the global"]]
	}
}

/** How many test modules the fault adds to the package. */
const faultModules = (fault: Fault): number =>
	Arr.filter(faultFiles(fault), ([path]) => Str.endsWith(".test.ts")(path)).length

/** The module the changed fixture fails, and what its failure says. */
const FIXTURED: readonly [module: string, says: string] = [
	"test/fixtured.test.ts",
	"the fixture throws"
]

/** The fixture as the first run sees it, and as a changed one throws. */
const FIXTURE = "export const shared = 9\n"

const THROWING_FIXTURE = 'throw new Error("the fixture throws")\nexport const shared = 9\n'

/** The consumer's own files for `drawn`, the fixture as the first run sees it. */
const filesOf = (drawn: Package): ConsumerFiles => [
	["package.json", manifestOf(layout)],
	[
		"test.config.ts",
		`import { defineRunner, noMutation } from "@bjornpagen/testing/runner"\nimport { Layer } from "effect"\n\nexport default defineRunner({ budget: { run: ${String(UNRUN_BUDGET)}, modules: ${String(UNRUN_BUDGET)} }, include: ["test/*.test.ts"], smallStack: [], conditions: [], environment: [], layer: Layer.empty, mutation: noMutation })\n`
	],
	[
		"test/plain.test.ts",
		`${PROLOGUE}export const plain = property.explore(int(0, 2 ** 20 + 9), spec)\n`
	],
	["test/shared.ts", FIXTURE],
	[
		"test/fixtured.test.ts",
		`${PROLOGUE}import { shared } from "./shared.ts"\nexport const fixtured = property.explore(int(0, 2 ** 20 + shared), spec)\n`
	],
	...faultFiles(drawn.fault)
]

/** What one `toolchain-test load` run said: its exit code, the modules it failed with their messages, and its counts. */
type LoadRun = Readonly<{
	exitCode: number
	failed: ReadonlyArray<readonly [module: string, message: string]>
	summary: string
}>

/** The line a run's failure is printed on: `<module>: FAILED TO LOAD: <message>`. */
const FAILED = ": FAILED TO LOAD: "

/** A load command: by closure (`toolchain-test load`), or by text (`toolchain-test load-edited`). */
type LoadCommand = "load" | "load-edited"

/**
 * `toolchain-test <command>` run in the consumer at `directory`, its cache under `cache`, git looking no higher, at an
 * allowance of two CPUs (workers.ts allowanceVariable), so loadWorkers is 1 and the modules whose closures hold no cycle
 * share one process, in path order, whatever allowance the worker running the check was given: a fault of two modules
 * is then one a shared process meets, where a load at an allowance of eight CPUs or more loads each of the package's
 * four modules alone (loads.ts loadedEach: a share is the modules over the load's width), and neither a process that
 * vouched for a module after one that set a global nor a load that judged again only the first module a shared process
 * failed was seen (both kills survived alone on a quiet machine of 64 CPUs, 2026-12-26).
 */
const loadRun = (directory: string, cache: string, command: LoadCommand) =>
	Effect.map(
		ran(
			directory,
			process.execPath,
			["--disable-warning=ExperimentalWarning", "vendor/testing/src/runner/cli-entry.ts", command],
			{
				XDG_CACHE_HOME: cache,
				GIT_CEILING_DIRECTORIES: Arr.join(Arr.initNonEmpty(Str.split("/")(directory)), "/"),
				TOOLCHAIN_CPU_ALLOWANCE: "2"
			}
		),
		([exitCode, stdout, stderr]): LoadRun => {
			const lines = Arr.filter(Str.split("\n")(`${stdout}${stderr}`), Str.isNonEmpty)
			return {
				exitCode,
				failed: Arr.flatMap(lines, (line) =>
					Option.match(Str.indexOf(FAILED)(line), {
						onNone: () => [],
						onSome: (at) => [[Str.slice(0, at)(line), Str.slice(at + FAILED.length)(line)] as const]
					})
				),
				summary: Option.getOrElse(Arr.last(lines), () => "")
			}
		}
	)

/**
 * Writes the consumer for `drawn` into `directory` from the checkout whose testing package is at `library`, runs
 * `toolchain-test load` there, changes the fixture to throw when `drawn` says so, and runs it again.
 */
export const loadedTwice = (directory: string, library: string, drawn: Package) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const consumer = `${directory}/consumer`
		yield* consumerIn(consumer, layout, library, filesOf(drawn))
		const first = yield* loadRun(consumer, `${directory}/cache`, "load")
		if (drawn.fixtureThrows) {
			yield* fs.writeFileString(`${consumer}/test/shared.ts`, THROWING_FIXTURE)
		}
		const second = yield* loadRun(consumer, `${directory}/cache`, "load")
		return { first, second }
	})

/** A run as the check compares it: its exit code, each failed module and whether it said what it threw, its count. */
type Compared = Readonly<{
	exitCode: number
	failed: ReadonlyArray<readonly [module: string, said: boolean]>
	summary: string
}>

/**
 * Of the failing modules `failing` of a package whose fault is `fault`, those that threw as they loaded: all but the
 * fault's module where it samples a space an exhaustion states, which loads and whose discovery keeps its refusal.
 */
const thrownOf = <A extends readonly [module: string, says: string]>(
	fault: Fault,
	failing: ReadonlyArray<A>
): ReadonlyArray<A> =>
	fault === "a sample of a space an exhaustion states"
		? Arr.filter(failing, ([module]) => module !== FAULT)
		: failing

/**
 * What `toolchain-test load` must say of `drawn`'s package, by the specification: its first run loads every module, none
 * cached, and fails each faulty one, in path order, naming it with what it threw; its second loads only what has no
 * cached discovery, the modules that threw again (a failure records nothing) and the fixtured module when its fixture
 * now throws, failing each, and takes every other as cached, a module sampling a space an exhaustion states among them,
 * whose discovery holds its refusal, so it fails again unloaded. Each fails the run, exit 1.
 */
export const expectedOf = (drawn: Package, run: "first" | "second"): Compared => {
	const modules = 2 + faultModules(drawn.fault)
	const failing = [
		...faultsOf(drawn),
		...(run === "second" && drawn.fixtureThrows ? [FIXTURED] : [])
	]
	const loaded = run === "first" ? modules : thrownOf(drawn.fault, failing).length
	return {
		exitCode: failing.length > 0 ? 1 : 0,
		failed: Arr.map(failing, ([module]) => [module, true] as const),
		summary: `${modules} modules: ${loaded} loaded, ${modules - loaded} cached, ${failing.length} failed`
	}
}

/** What a run said of `drawn`'s package, as compared: each failure's module, and whether it says what that module threw. */
export const comparedOf = (drawn: Package, run: LoadRun): Compared => ({
	exitCode: run.exitCode,
	failed: Arr.map(run.failed, ([module, message]) => [
		module,
		Arr.some(
			[...faultsOf(drawn), FIXTURED],
			([failing, says]) => failing === module && Str.includes(says)(message)
		)
	]),
	summary: run.summary
})

/**
 * What the load-by-text property (loads.test.ts loadsByText) draws: the package with no fault or with a module sampling
 * a space an exhaustion states (100 cases); how its texts are first kept: by a load by text, or by a load by closure
 * run twice with the cache of loads by text removed between, so the second takes every passing module from the load
 * cache and keeps it by text all the same; what changes then: nothing, the fixture (to throw, which leaves every test
 * module's text as it was), the plain module's text (to sample a space of 100 cases), or the runner config's text (a
 * comment appended); and whether a load by closure runs after the change, before the closing load by text.
 */
type Edited = Readonly<{
	fault: "none" | "a sample of a space an exhaustion states"
	first: LoadCommand
	between: "nothing" | "the fixture throws" | "a module samples" | "the config changes"
	gate: boolean
}>

/** Every case of loadsByText. */
export const edits = finite((source): Edited => ({
	fault: source.draw(element(["none", "a sample of a space an exhaustion states"] as const)),
	first: source.draw(element(["load", "load-edited"] as const)),
	between: source.draw(
		element(["nothing", "the fixture throws", "a module samples", "the config changes"] as const)
	),
	gate: source.draw(boolean)
}))

/** The cache of loads by text of every repository under the toolchain-test cache at `cache`, removed. */
const textsRemoved = (cache: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const homes = yield* fs.readDirectory(`${cache}/toolchain-test`)
		yield* Effect.forEach(
			homes,
			(home) =>
				fs.remove(`${cache}/toolchain-test/${home}/loads-by-text`, {
					recursive: true,
					force: true
				}),
			{ discard: true }
		)
	})

/** The plain module's refusal once it samples a space of 100 cases. */
const PLAIN_SAMPLES: readonly [module: string, says: string] = [
	"test/plain.test.ts",
	"test/plain.test.ts#plain samples a space of 100 cases, no more than the "
]

/**
 * Writes the consumer for `drawn` into `directory` from the checkout whose testing package is at `library`, keeps its
 * texts as `drawn.first` says, makes its change, runs a load by closure where `drawn.gate` says so, and runs
 * `toolchain-test load-edited`; the first run compared is the last of the keeping runs.
 */
export const loadedByText = (directory: string, library: string, drawn: Edited) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const consumer = `${directory}/consumer`
		const cache = `${directory}/cache`
		yield* consumerIn(
			consumer,
			layout,
			library,
			filesOf({ fault: drawn.fault, fixtureThrows: false })
		)
		const first =
			drawn.first === "load"
				? yield* loadRun(consumer, cache, "load").pipe(
						Effect.andThen(textsRemoved(cache)),
						Effect.andThen(loadRun(consumer, cache, "load"))
					)
				: yield* loadRun(consumer, cache, "load-edited")
		switch (drawn.between) {
			case "nothing":
				break
			case "the fixture throws":
				yield* fs.writeFileString(`${consumer}/test/shared.ts`, THROWING_FIXTURE)
				break
			case "a module samples":
				yield* fs.writeFileString(
					`${consumer}/test/plain.test.ts`,
					`${PROLOGUE}export const plain = property.explore(int(0, 99), spec)\n`
				)
				break
			case "the config changes":
				yield* fs.writeFileString(
					`${consumer}/test.config.ts`,
					`${yield* fs.readFileString(`${consumer}/test.config.ts`)}// a comment\n`
				)
				break
		}
		if (drawn.gate) {
			yield* loadRun(consumer, cache, "load")
		}
		const second = yield* loadRun(consumer, cache, "load-edited")
		return { first, second }
	})

/**
 * What the compared runs of loadsByText must say of `drawn`, by the specification. The first: a load by text loads
 * every module; a load by closure run again with the cache of loads by text removed loads only a module that threw (a
 * failure records nothing) and takes every other as cached, a sampling module's refusal standing in its discovery. Each fails a module sampling a space an exhaustion states.
 * The second, a load by text, loads the modules whose key by text holds no pass, every pass the first kept standing
 * whichever command kept it: the failing module again; the plain module once it samples, which it refuses; every module
 * once the config changed, unless a load by closure kept them by the new text first; and the module whose fixture
 * throws only where a load by closure failed it first, removing its pass by text, since its own text did not change.
 */
export const expectedByText = (drawn: Edited, run: "first" | "second"): Compared => {
	const faults = faultsOf({ fault: drawn.fault, fixtureThrows: false })
	const modules = 2 + faultModules(drawn.fault)
	if (run === "first") {
		const loaded = drawn.first === "load" ? thrownOf(drawn.fault, faults).length : modules
		return {
			exitCode: faults.length > 0 ? 1 : 0,
			failed: Arr.map(faults, ([module]) => [module, true] as const),
			summary: `${modules} modules: ${loaded} loaded, ${modules - loaded} cached, ${faults.length} failed`
		}
	}
	const fixtured = drawn.between === "the fixture throws" && drawn.gate ? [FIXTURED] : []
	const plain = drawn.between === "a module samples" ? [PLAIN_SAMPLES] : []
	const failing = Arr.sort(
		[...faults, ...fixtured, ...plain],
		Order.mapInput(Str.Order, (one: readonly [module: string, says: string]) => one[0])
	)
	const loaded = drawn.between === "the config changes" && !drawn.gate ? modules : failing.length
	return {
		exitCode: failing.length > 0 ? 1 : 0,
		failed: Arr.map(failing, ([module]) => [module, true] as const),
		summary: `${modules} modules: ${loaded} loaded, ${modules - loaded} cached, ${failing.length} failed`
	}
}

/** What a run of loadsByText said of `drawn`'s package, as compared: each failure's module and whether it says its own. */
export const comparedByText = (drawn: Edited, run: LoadRun): Compared => ({
	exitCode: run.exitCode,
	failed: Arr.map(run.failed, ([module, message]) => [
		module,
		Arr.some(
			[...faultsOf({ fault: drawn.fault, fixtureThrows: false }), FIXTURED, PLAIN_SAMPLES],
			([failing, says]) => failing === module && Str.includes(says)(message)
		)
	]),
	summary: run.summary
})

/**
 * What the bound property (loads.test.ts loadsAtItsBound) draws, and the consumer its one load runs in, one process at
 * a time (TOOLCHAIN_CPU_ALLOWANCE=2, so loadWorkers is 1: the modules whose closures hold no cycle share one process, in
 * path order, then each module whose closure holds one has a process of its own, in path order): a.test.ts
 * importing the shared fixture, b.test.ts the shared fixture and the pair, c.test.ts the fixtures the case draws, each
 * fixture importing a deeper one; and two modules entering one import cycle (cycle-x.ts and cycle-y.ts, each importing
 * the other) from its two sides, the one entering at x reading x in its temporal dead zone (cycle-y.ts runs first and
 * reads x), the one entering at y loading, the reading one sorted first or second. An observer every process of the load
 * imports (the parent's --import, which each process it starts inherits with its flags) writes down, as each process
 * exits, its role, its first module, how many resolutions of a specifier named by a module of the consumer's test/ reached
 * Node's resolver (a hook installed first, so the last a resolution reaches, as resolutions.fixtures.ts counts), its
 * compile cache's directory and whether Node's switch reached it. The load's parent is started as an account's unit
 * starts it: the switch set (NODE_DISABLE_COMPILE_CACHE=1), no compile cache directory, the hardened flags given.
 */

/** A fixture a test module of the bound load may import. */
type Fixture = "shared" | "pair"

/** A case: whether the module reading the cycle's const in its temporal dead zone sorts first, and c.test.ts's fixtures. */
type Bound = Readonly<{ readingFirst: boolean; third: ReadonlyArray<Fixture> }>

/** Every case: either side of the cycle first, and c.test.ts importing no fixture, either one, or both. */
export const bounds = finite((source): Bound => ({
	readingFirst: source.draw(boolean),
	third: source.draw(
		element<ReadonlyArray<Fixture>>([[], ["shared"], ["pair"], ["shared", "pair"]])
	)
}))

/** A module of the consumer's: its path, what it imports (the names, then the specifier), in order, and its body. */
type Module = Readonly<{
	path: string
	imports: ReadonlyArray<readonly [names: string, specifier: string]>
	body: string
}>

/** What every test module of the bound load imports first, and the spec every property of it shares. */
const PROPERTY_IMPORTS: ReadonlyArray<readonly [string, string]> = [
	["Effect", "effect"],
	["int", "@bjornpagen/testing/gen"],
	["property", "@bjornpagen/testing/property"]
]

const SPEC =
	'const spec = { needs: {}, situations: [], check: () => () => Effect.void, oracle: { kind: "specification", name: "never run" }, kept: [], kills: [] } as const\n'

/** A test module of the bound load: the property imports, its own, and one property bounded by `bound`. */
const testModule = (
	path: string,
	own: ReadonlyArray<readonly [string, string]>,
	name: string,
	bound: string
): Module => ({
	path,
	imports: [...PROPERTY_IMPORTS, ...own],
	body: `${SPEC}export const ${name} = property.explore(int(0, 2 ** 20 + ${bound}), spec)\n`
})

/** The fixtures, by what imports them: each imports Effect and the deeper fixture. */
const FIXTURES: Readonly<Record<Fixture, Module>> = {
	shared: {
		path: "test/shared.ts",
		imports: [
			["Effect", "effect"],
			["deep", "./deeper.ts"]
		],
		body: "export const shared = deep + 1\n"
	},
	pair: {
		path: "test/pair.ts",
		imports: [
			["Effect", "effect"],
			["deep", "./deeper.ts"]
		],
		body: "export const pair = deep + 2\n"
	}
}

/** The module the bound load's case enters its cycle at x by, and the one at y, by where each sorts. */
const cycleModules = (drawn: Bound): readonly [readingAtX: string, loadingAtY: string] =>
	drawn.readingFirst
		? ["test/k-enters-x.test.ts", "test/m-enters-y.test.ts"]
		: ["test/m-enters-x.test.ts", "test/k-enters-y.test.ts"]

/** Every module of the bound load's consumer for `drawn`, its test modules in path order after the rest. */
const boundModules = (drawn: Bound): ReadonlyArray<Module> => {
	const [atX, atY] = cycleModules(drawn)
	const cycle = Arr.sort(
		[
			testModule(atX, [["x", "./cycle-x.ts"]], "enteredAtX", "x"),
			testModule(atY, [["y", "./cycle-y.ts"]], "enteredAtY", "y")
		],
		Order.mapInput(Str.Order, (module: Module) => module.path)
	)
	return [
		FIXTURES.shared,
		FIXTURES.pair,
		{
			path: "test/deeper.ts",
			imports: [["int", "@bjornpagen/testing/gen"]],
			body: "export const deep = 3\n"
		},
		{
			path: "test/cycle-x.ts",
			imports: [["y", "./cycle-y.ts"]],
			body: "export const x = 4\nexport const viaY = () => y\n"
		},
		{ path: "test/cycle-y.ts", imports: [["x", "./cycle-x.ts"]], body: "export const y = x + 1\n" },
		testModule("test/a.test.ts", [["shared", "./shared.ts"]], "a", "shared"),
		testModule(
			"test/b.test.ts",
			[
				["shared", "./shared.ts"],
				["pair", "./pair.ts"]
			],
			"b",
			"shared + pair"
		),
		testModule(
			"test/c.test.ts",
			Arr.map(drawn.third, (fixture) => [fixture, `./${fixture}.ts`] as const),
			"c",
			Arr.join(["9", ...drawn.third], " + ")
		),
		...cycle
	]
}

/** A module's text: its imports, a line each, then its body. */
const textOf = (module: Module): string =>
	Arr.join(
		[
			...Arr.map(module.imports, ([names, specifier]) => `import { ${names} } from "${specifier}"`),
			module.body
		],
		"\n"
	)

/** The test modules of `modules`, in path order. */
const testModulesOf = (modules: ReadonlyArray<Module>): ReadonlyArray<string> =>
	Arr.sort(
		Arr.filter(
			Arr.map(modules, (module) => module.path),
			Str.endsWith(".test.ts")
		),
		Str.Order
	)

/**
 * The resolutions each process of `processes` (each the test modules it loads, in order) sends to Node's resolver from
 * the consumer's test/ modules, by its first module, by the specification: its modules' closures' every (module,
 * specifier), but those it met before or an earlier process of the load resolved, which it is handed; so each process
 * after the first resolves only what no process before it met. A relative specifier names a module of test/; any other
 * a package's, outside test/.
 */
const byNodeOf = (
	modules: ReadonlyArray<Module>,
	processes: ReadonlyArray<Arr.NonEmptyReadonlyArray<string>>
): ReadonlyArray<readonly [string, number]> => {
	const byPath = new Map(Arr.map(modules, (module) => [module.path, module] as const))
	const closureKeys = (entry: string): ReadonlySet<string> => {
		const keys = new Set<string>()
		const seen = new Set<string>()
		const visit = (path: string): void => {
			if (seen.has(path)) {
				return
			}
			seen.add(path)
			for (const [, specifier] of byPath.get(path)?.imports ?? []) {
				keys.add(`${path}\t${specifier}`)
				if (Str.startsWith("./")(specifier)) {
					visit(`test/${Str.slice(2)(specifier)}`)
				}
			}
		}
		visit(entry)
		return keys
	}
	const resolved = new Set<string>()
	return Arr.map(processes, (loaded) => {
		const keys = new Set(Arr.flatMap(loaded, (module) => [...closureKeys(module)]))
		const fresh = Arr.filter([...keys], (key) => !resolved.has(key)).length
		for (const key of keys) {
			resolved.add(key)
		}
		return [loaded[0], fresh] as const
	})
}

/**
 * The observer the bound load's processes import, which writes a line of JSON (Observed) for each event: a load's
 * process as it starts (its first module, its compile cache's directory, whether Node's switch reached it), each resolution of
 * a specifier named by a module of the consumer's test/ that reaches Node's resolver in one, and each call of
 * process.exit by one; and the load's parent as it exits (its compile cache's directory, the switch). A load's process
 * keeps its descriptor 3 open until it ends (its close does nothing), so its parent reads the report's end only once the
 * process ended on its own, and a call of process.exit on its way out is seen whatever the machine's load.
 */
const OBSERVER = Arr.join(
	[
		'import { appendFileSync } from "node:fs"',
		'import { getCompileCacheDir, registerHooks } from "node:module"',
		"const asked = new URL(import.meta.url).searchParams",
		'const out = asked.get("out")',
		'const tree = asked.get("tree")',
		'const entry = process.argv[1] ?? ""',
		'const role = entry.endsWith("/runner/load-entry.ts") ? "child" : entry.endsWith("/runner/cli-entry.ts") ? "parent" : "other"',
		'const module = role === "child" ? process.argv[3] : ""',
		'const record = (event) => appendFileSync(out, JSON.stringify({ module, ...event }) + "\\n")',
		'const cache = () => ({ compileCache: getCompileCacheDir() ?? "", switched: process.env.NODE_DISABLE_COMPILE_CACHE !== undefined })',
		'if (role === "child") {',
		'\trecord({ role: "child", ...cache() })',
		'\tregisterHooks({ resolve: (specifier, context, nextResolve) => { if ((context.parentURL ?? "").startsWith(tree)) { record({ role: "resolution" }) } return nextResolve(specifier, context) } })',
		"\tconst exit = process.exit",
		'\tprocess.exit = (code) => { record({ role: "exit" }); return exit(code) }',
		'\tconst fs = process.getBuiltinModule("node:fs")',
		"\tconst close = fs.closeSync",
		"\tfs.closeSync = (fd) => (fd === 3 ? undefined : close(fd))",
		"}",
		'if (role === "parent") {',
		'\tprocess.on("exit", () => record({ role: "parent", ...cache() }))',
		"}",
		""
	],
	"\n"
)

/** What the observer wrote of one event of the load: a process's start or the parent's exit, a resolution, an exit call. */
const Observed = Schema.Union([
	Schema.Struct({
		role: Schema.Literals(["parent", "child"]),
		module: Schema.String,
		compileCache: Schema.String,
		switched: Schema.Boolean
	}),
	Schema.Struct({ role: Schema.Literals(["resolution", "exit"]), module: Schema.String })
])

const decodeObserved = Schema.decodeUnknownEffect(Schema.fromJsonString(Observed))

/** What the bound load came to: its exit code, its failures, its summary, each event the observer saw, in order. */
type BoundRun = Readonly<{
	exitCode: number
	failed: ReadonlyArray<readonly [module: string, message: string]>
	summary: string
	events: ReadonlyArray<typeof Observed.Type>
	cacheDirectory: string
}>

/**
 * Writes the bound load's consumer for `drawn` into `directory` from the checkout whose testing package is at `library`,
 * with its observer, and runs `toolchain-test load` in it once, one module at a time, as an account's unit starts it.
 */
export const loadedOnce = (directory: string, library: string, drawn: Bound) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const consumer = `${directory}/consumer`
		const cache = `${directory}/cache`
		const observed = `${directory}/observed.jsonl`
		const modules = boundModules(drawn)
		yield* consumerIn(consumer, layout, library, [
			["package.json", manifestOf(layout)],
			[
				"test.config.ts",
				`import { defineRunner, noMutation } from "@bjornpagen/testing/runner"\nimport { Layer } from "effect"\n\nexport default defineRunner({ budget: { run: ${String(UNRUN_BUDGET)}, modules: ${String(UNRUN_BUDGET)} }, include: ["test/*.test.ts"], smallStack: [], conditions: [], environment: [], layer: Layer.empty, mutation: noMutation })\n`
			],
			...Arr.map(modules, (module) => [module.path, textOf(module)] as const)
		])
		yield* fs.writeFileString(`${directory}/observer.mjs`, OBSERVER)
		yield* fs.writeFileString(observed, "")
		const observer = new URL(`file://${directory}/observer.mjs`)
		observer.searchParams.set("out", observed)
		observer.searchParams.set("tree", `file://${consumer}/test/`)
		const path = yield* Config.String("PATH")
		const [exitCode, stdout, stderr] = yield* spawner
			.spawn(
				ChildProcess.make(
					process.execPath,
					[
						`--import=${observer.href}`,
						"--disable-warning=ExperimentalWarning",
						...HARDENED_FLAGS,
						"vendor/testing/src/runner/cli-entry.ts",
						"load"
					],
					{
						cwd: consumer,
						env: {
							PATH: path,
							HOME: directory,
							TMPDIR: directory,
							XDG_CACHE_HOME: cache,
							GIT_CEILING_DIRECTORIES: Arr.join(Arr.initNonEmpty(Str.split("/")(directory)), "/"),
							TOOLCHAIN_CPU_ALLOWANCE: "2",
							NODE_DISABLE_COMPILE_CACHE: "1"
						},
						extendEnv: false,
						stdin: "ignore"
					}
				)
			)
			.pipe(
				Effect.flatMap((handle) =>
					Effect.all(
						[
							handle.exitCode,
							handle.stdout.pipe(Stream.decodeText, Stream.mkString),
							handle.stderr.pipe(Stream.decodeText, Stream.mkString)
						],
						{ concurrency: "unbounded" }
					)
				),
				Effect.scoped
			)
		const written = yield* fs.readFileString(observed)
		const lines = Arr.filter(Str.split("\n")(written), Str.isNonEmpty)
		const events = yield* Effect.forEach(lines, (line) => decodeObserved(line))
		const cacheDirectory = yield* compileCacheOf(consumer).pipe(
			Effect.provideService(
				ConfigProvider.ConfigProvider,
				ConfigProvider.fromEnvRecord({ HOME: directory, XDG_CACHE_HOME: cache })
			)
		)
		const said = Arr.filter(Str.split("\n")(`${stdout}${stderr}`), Str.isNonEmpty)
		return {
			exitCode: Number(exitCode),
			failed: Arr.flatMap(said, (line) =>
				Option.match(Str.indexOf(FAILED)(line), {
					onNone: () => [],
					onSome: (at) => [[Str.slice(0, at)(line), Str.slice(at + FAILED.length)(line)] as const]
				})
			),
			summary: Option.getOrElse(Arr.last(said), () => ""),
			events,
			cacheDirectory
		} satisfies BoundRun
	})

/** The load as compared: each failure and whether it says what its module threw, its summary, and its processes. */
type BoundCompared = Readonly<{
	exitCode: number
	failed: ReadonlyArray<readonly [module: string, said: boolean]>
	summary: string
	processes: ReadonlyArray<
		Readonly<{
			role: string
			module: string
			byNode: number
			inRootsDirectory: boolean
			switched: boolean
		}>
	>
	exited: ReadonlyArray<string>
}>

/** What the TDZ read of the module entering the cycle at x says. */
const TDZ = "Cannot access 'x' before initialization"

/** The load as compared, from what it came to: each process with the resolutions it sent to Node's resolver. */
export const comparedAtBound = (drawn: Bound, run: BoundRun): BoundCompared => ({
	exitCode: run.exitCode,
	failed: Arr.map(run.failed, ([module, message]) => [
		module,
		module === cycleModules(drawn)[0] && Str.includes(TDZ)(message)
	]),
	summary: run.summary,
	processes: Arr.flatMap(run.events, (event) =>
		event.role === "child" || event.role === "parent"
			? [
					{
						role: event.role,
						module: event.module,
						byNode: Arr.filter(
							run.events,
							(other) => other.role === "resolution" && other.module === event.module
						).length,
						inRootsDirectory: Str.startsWith(`${run.cacheDirectory}/`)(event.compileCache),
						switched: event.switched
					}
				]
			: []
	),
	exited: Arr.flatMap(run.events, (event) => (event.role === "exit" ? [event.module] : []))
})

/**
 * The processes the load runs, by the specification, each the test modules it loads in order: the modules whose
 * closures hold no import cycle in one, in path order (loadWorkers is 1, so they are one share), then each module whose
 * closure holds one, both sides of the cycle, in a process of its own, in path order.
 */
const processesOf = (drawn: Bound): ReadonlyArray<Arr.NonEmptyReadonlyArray<string>> => {
	const cyclic = Arr.sort(cycleModules(drawn), Str.Order)
	const acyclic = Arr.filter(
		testModulesOf(boundModules(drawn)),
		(module) => !Arr.contains(cyclic, module)
	)
	return [...(Arr.isReadonlyArrayNonEmpty(acyclic) ? [acyclic] : []), ...Arr.map(cyclic, Arr.of)]
}

/**
 * What the load must come to, by the specification: its processes (processesOf, the parent's exit last), each named by
 * its first module, exactly the module entering the cycle at x failing with its temporal dead zone read and the one
 * entering at y loading, whichever sorts first; each process resolving by Node only what no process before it met
 * (byNodeOf); the parent and every process with its compile cache in the root's directory of the store and none
 * reached by the account's switch; and no process calling process.exit.
 */
export const expectedAtBound = (drawn: Bound): BoundCompared => {
	const modules = boundModules(drawn)
	const tested = testModulesOf(modules)
	return {
		exitCode: 1,
		failed: [[cycleModules(drawn)[0], true]],
		summary: `${tested.length} modules: ${tested.length} loaded, 0 cached, 1 failed`,
		processes: [
			...Arr.map(byNodeOf(modules, processesOf(drawn)), ([module, byNode]) => ({
				role: "child",
				module,
				byNode,
				inRootsDirectory: true,
				switched: false
			})),
			{ role: "parent", module: "", byNode: 0, inRootsDirectory: true, switched: false }
		],
		exited: []
	}
}
