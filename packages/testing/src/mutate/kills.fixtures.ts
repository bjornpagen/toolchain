import {
	Array as Arr,
	Effect,
	FileSystem,
	Number as Num,
	Option,
	Path,
	Ref,
	String as Str
} from "effect"
import type { Loading } from "#mutate/checkout.ts"
import type { Judged } from "#mutate/kills.ts"
import { type RealPath, realPathOf } from "#mutate/mutated.ts"
import { LOAD_FILE, OVERRUN_FILE, type Whose } from "#mutate/overrun.fixtures.ts"
import type { MutantPool } from "#mutate/pool.ts"
import { shell } from "#mutate/processes.fixtures.ts"
import { type Red, redText } from "#mutate/schedule.ts"
import type { Unloaded } from "#mutate/verdict.ts"
import type { Kill } from "#property.ts"
import { SILENCE_GRACE_MILLIS } from "#runner/pool.ts"

/** The file the kills mutate. */
const TARGET = "src/f.ts"

const TARGET_TEXT = "export const f = (x: number): number => x + 1\n"

/** The kills a case draws from, by what each is. */
export const KILL_NAMES = [
	"a bug",
	"no bug",
	"an original standing twice",
	"an original standing nowhere",
	"a file not in the checkout",
	"a replacement that does not parse",
	"a replacement that does not type",
	"a replacement that does not link",
	"a replacement a type test catches"
] as const

/**
 * The kills whose mutant loads nowhere, by why (mutate/verdict.ts Unloaded): one that does not parse, one whose own file
 * does not type, and one whose reader, src/run-f.ts, does not link, the export it imports gone.
 */
const UNLOADED: Readonly<Partial<Record<KillName, Unloaded["kind"]>>> = {
	"a replacement that does not parse": "unparsed",
	"a replacement that does not type": "untyped",
	"a replacement that does not link": "untyped"
}

type KillName = (typeof KILL_NAMES)[number]

/** Each kill a case draws from. */
export const KILLS: Readonly<Record<KillName, Kill>> = {
	"a bug": { file: TARGET, original: "x + 1", replacement: "x + 2", why: "a bug" },
	"no bug": { file: TARGET, original: "x + 1", replacement: "1 + x", why: "no bug" },
	"an original standing twice": { file: TARGET, original: "x", replacement: "y", why: "twice" },
	"an original standing nowhere": {
		file: TARGET,
		original: "x * 9",
		replacement: "x",
		why: "nowhere"
	},
	"a file not in the checkout": {
		file: "src/missing.ts",
		original: "x + 1",
		replacement: "x + 2",
		why: "missing"
	},
	"a replacement that does not parse": {
		file: TARGET,
		original: "x + 1",
		replacement: "x +",
		why: "unparsed"
	},
	"a replacement that does not type": {
		file: TARGET,
		original: "x + 1",
		replacement: "String(x + 2)",
		why: "untyped"
	},
	"a replacement that does not link": {
		file: TARGET,
		original: "export const f =",
		replacement: "export const h =",
		why: "unlinked"
	},
	"a replacement a type test catches": {
		file: TARGET,
		original: "(x: number): number => x + 1",
		replacement: "(x: number | string): number => Number(x) + 2",
		why: "type-tested"
	}
}

/**
 * How a property's check runs the file: in its own process; in a child process it starts; in its own process for what
 * it shows and in a child for what it asserts, so its workers load the file and its assertion never sees what they
 * load; the same with the child's red ending its case, as its pool ends one for time, a red by its run and not its
 * checks; or in a child, reading a file git ignores, which a worker tree lacks. Or a check that goes red with no mutant
 * at all (a property the run cannot judge, as one whose need the run's width cannot serve).
 */
export const CHECKS = ["direct", "child", "both", "ended", "ignored", "broken"] as const

type CheckKind = (typeof CHECKS)[number]

/** How a case's workers load the code: in-process, or from a tree. */
export const LOADINGS = ["in-process", "tree"] as const satisfies ReadonlyArray<Loading>

/** A case: the property's check, how its workers load the code, and its kills. */
export type Gate = Readonly<{
	check: CheckKind
	loading: Loading
	kills: readonly [KillName, ...ReadonlyArray<KillName>]
}>

/**
 * Where a bug meets a check: each check under each loading, a situation of the gate's property, reached by a case
 * with a bug among its kills, so each verdict expectedOf gives a kill that applies and changes what f returns is a
 * witness's.
 */
export const PLACES = Arr.flatMap(CHECKS, (check) =>
	Arr.map(LOADINGS, (loading) => `a bug, ${check}, ${loading}` as const)
)

/** The place a case's bug meets its check, when a bug is among its kills (PLACES). */
export const placesMet = (gate: Gate) =>
	Arr.contains(gate.kills, "a bug") ? [`a bug, ${gate.check}, ${gate.loading}` as const] : []

/**
 * A check's lines that run the file in a child process and print green when it printed f(1), else `red`: red, a check
 * that fails, or ended, a case its pool ends (processes.fixtures.ts processPool).
 */
const childOf = (red: "red" | "ended") =>
	`import { spawnSync } from "node:child_process"\nconst ran = spawnSync(process.execPath, ["src/run-f.ts"], { encoding: "utf8" })\nconsole.log(ran.status === 0 && ran.stdout.trim() === "2" ? "green" : "${red}")\n`

const CHILD = childOf("red")

/**
 * The checkout: the target, a check of each kind (CHECKS), a file git ignores (local.txt), which its committed checkout
 * holds and a worker tree, every file git shows, lacks, and a tsconfig typing the target and its readers, src/run-f.ts
 * and a type test of f's, src/types.ts, its `@ts-expect-error` claiming f refuses a string, which the checker of a red
 * trial's mutant reads them by.
 */
const CHECKOUT: ReadonlyArray<readonly [string, string]> = [
	["package.json", `{"type":"module"}`],
	[
		"tsconfig.json",
		`{"compilerOptions":{"strict":true,"noEmit":true,"target":"esnext","module":"nodenext","allowImportingTsExtensions":true,"types":[],"lib":["esnext","dom"]},"include":["src/*.ts"]}`
	],
	[".gitignore", "local.txt\n"],
	["local.txt", "local\n"],
	[TARGET, TARGET_TEXT],
	["src/run-f.ts", `import { f } from "./f.ts"\nconsole.log(f(1))\n`],
	[
		"src/types.ts",
		`import { f } from "./f.ts"\n// @ts-expect-error f takes a number, never a string\nexport const t = f("1")\n`
	],
	["direct.ts", `import { f } from "./src/f.ts"\nconsole.log(f(1) === 2 ? "green" : "red")\n`],
	["broken.ts", `import { f } from "./src/f.ts"\nconsole.log(f(1) === 3 ? "green" : "red")\n`],
	["child.ts", CHILD],
	["both.ts", `import { f } from "./src/f.ts"\nconsole.error(f(1))\n${CHILD}`],
	["ended.ts", `import { f } from "./src/f.ts"\nconsole.error(f(1))\n${childOf("ended")}`],
	["ignored.ts", `import { readFileSync } from "node:fs"\nreadFileSync("local.txt")\n${CHILD}`]
]

/** A judged kill, as the gate reports it. */
export const reportOf = (judged: Judged) => {
	switch (judged.verdict.kind) {
		case "killed":
			return `${judged.kill.why}: killed`
		case "type-tested":
			return `${judged.kill.why}: killed by a type test`
		case "survived":
			return `${judged.kill.why}: survived`
		case "outside":
			return `${judged.kill.why}: outside`
		case "stale":
			return `${judged.kill.why}: stale, found ${String(judged.verdict.stale.found)}`
		case "unloaded":
			return `${judged.kill.why}: unloaded, ${judged.verdict.unloaded.kind}`
		case "unjudged":
			return `${judged.kill.why}: unjudged, ${judged.verdict.why}`
	}
}

/**
 * What the gate must say of a kill: by the count of its original in its file, whether the check passes with no mutant
 * where it runs, whether its mutant loads, and where it runs the file. A kill of a check that goes red with no mutant
 * where its workers load the code is unjudged, never tried. A mutant that does not parse, does not type or does not
 * link goes red under every other check and loading, by its checks, as a check's own process or a child it starts fails
 * to load it, or by its run, as a check that ends where it sees f answer wrong does, and is unloaded whatever its red,
 * never killed, outside or unjudged. A mutant whose only type error is src/types.ts's directive left unused, f taking a
 * string too, goes red the same ways, f answering wrong, and is killed by a type test whatever its red. A check that
 * reads the ignored file passes in its checkout and fails in a tree, so with workers in process its kills pass and go
 * red written on disk, as its baseline does there. A check whose child's red ends its case goes red by its run wherever
 * it sees the bug, in process only written on disk, so its kill is unjudged, never outside.
 */
export const expectedOf = (gate: Gate, name: KillName) => {
	const kill = KILLS[name]
	const found = Option.match(Option.fromUndefinedOr(new Map(CHECKOUT).get(kill.file)), {
		onNone: () => 0,
		onSome: (text) => Str.split(kill.original)(text).length - 1
	})
	if (found !== 1) {
		return `${kill.why}: stale, found ${String(found)}`
	}
	if (gate.check === "broken" || (gate.check === "ignored" && gate.loading === "tree")) {
		return `${kill.why}: unjudged, red with no mutant`
	}
	const unloaded = UNLOADED[name]
	if (unloaded !== undefined) {
		return `${kill.why}: unloaded, ${unloaded}`
	}
	if (name === "a replacement a type test catches") {
		return `${kill.why}: killed by a type test`
	}
	if (gate.check === "ignored") {
		return `${kill.why}: unjudged, red on disk with no mutant`
	}
	if (name !== "a bug") {
		return `${kill.why}: survived`
	}
	if (gate.check === "ended") {
		return `${kill.why}: unjudged, red by its run`
	}
	return gate.check === "direct" || gate.loading === "tree"
		? `${kill.why}: killed`
		: `${kill.why}: outside`
}

/** A checkout of CHECKOUT, committed, in a directory of the scope's. */
export const checkoutOf = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const made = yield* fs.makeTempDirectoryScoped({ prefix: "toolchain-kills-test-" })
	const directory: RealPath = yield* realPathOf(made)
	for (const [file, text] of CHECKOUT) {
		yield* fs.makeDirectory(path.dirname(path.join(directory, file)), { recursive: true })
		yield* fs.writeFileString(path.join(directory, file), text)
	}
	yield* shell(
		directory,
		"git init -q && git add . && git -c user.name=t -c user.email=t@t commit -qm checkout"
	)
	return directory
})

/**
 * The case deadline the overrun property's subject runs under, in milliseconds: short, so a frozen case's worker is
 * ended within it and the pool's silence grace.
 */
export const OVERRUN_DEADLINE = 2000

/** The original each kill of the overrun property's subject replaces: the subject's case, run while not loaded. */
const OVERRUN_ORIGINAL = "load ? starved : Effect.void"

/** A kill of the overrun property's subject that changes nothing it does, an equivalent mutant. */
const EQUIVALENT = "!load ? Effect.void : starved"

/**
 * The kills of the overrun property's subject (overrun.fixtures.ts), by whose overrun each meets: its own freezes the
 * subject's case for ever, run alone too; the machine's changes nothing, and meets a machine loaded for its lease until
 * the subject's first case there lifts the load (LOADED).
 */
export const OVERRUN_KILLS: Readonly<Record<Whose, Kill>> = {
	"its own": {
		file: OVERRUN_FILE,
		original: OVERRUN_ORIGINAL,
		replacement: "frozen",
		why: "its own overrun"
	},
	"the machine's": {
		file: OVERRUN_FILE,
		original: OVERRUN_ORIGINAL,
		replacement: EQUIVALENT,
		why: "the machine's overrun"
	}
}

/**
 * The lease of a kill's judging the machine is loaded from the start of, until the subject's first case there lifts
 * the load (overrun.fixtures.ts starved), by whose overrun the kill meets, counted from the first, its subject's
 * baseline: the second, the kill applied. None for its own.
 */
export const LOADED: Readonly<Record<Whose, Option.Option<number>>> = {
	"its own": Option.none(),
	"the machine's": Option.some(2)
}

/**
 * A mutant pool whose leases' workers find `load`, the load file, named in their environment (LOAD_FILE), and whose
 * lease `loaded` (the first is 1) has the load file written as it starts and gone by its end, the subject's starved
 * case lifting it first (overrun.fixtures.ts): the machine loaded for that lease's first unit alone, as a starved pool
 * holds one unit past its bound and lets the next pass.
 */
export const loadedFor = <E>(pool: MutantPool<E>, load: string, loaded: Option.Option<number>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const leases = yield* Ref.make(0)
		const starved: MutantPool<E> = {
			width: pool.width,
			lease: (image, workers, serves) =>
				Ref.updateAndGet(leases, Num.increment).pipe(
					Effect.flatMap((count) =>
						Effect.andThen(
							Option.contains(loaded, count)
								? Effect.acquireRelease(Effect.orDie(fs.writeFileString(load, "")), () =>
										Effect.orDie(fs.remove(load, { force: true }))
									)
								: Effect.void,
							pool.lease({ ...image, env: { ...image.env, [LOAD_FILE]: load } }, workers, serves)
						)
					)
				)
		}
		return starved
	})

/**
 * How a red's worker ended, as the overrun property reads it: by its pool past its bound, with the leg of its watch
 * that fired and, a stall, its stall window; or how else the property went red.
 */
const endedOf = (red: Red): string => {
	if (red.kind !== "unchecked" || red.finding.kind !== "lost") {
		return redText(red)
	}
	const by = red.finding.by
	switch (by.kind) {
		case "other":
			return `lost otherwise: ${red.finding.report}`
		case "import":
			return `lost at its import of ${by.module}: ${red.finding.report}`
		case "bound":
			return by.overrun.kind === "stalled"
				? `ended by its pool, stalled over a window of ${String(by.overrun.window)} ms`
				: `ended by its pool, its ${by.overrun.kind} leg`
	}
}

/** A judged kill of the overrun property's subject: its verdict, why it is unjudged, and how its red's worker ended. */
export const overranOf = (judged: Judged): string => {
	const verdict = judged.verdict
	switch (verdict.kind) {
		case "killed":
			return `${judged.kill.why}: killed, ${endedOf(verdict.red)}`
		case "type-tested":
			return `${judged.kill.why}: killed by a type test`
		case "survived":
			return `${judged.kill.why}: survived`
		case "outside":
			return `${judged.kill.why}: outside, ${endedOf(verdict.red)}`
		case "stale":
			return `${judged.kill.why}: stale, found ${String(verdict.stale.found)}`
		case "unloaded":
			return `${judged.kill.why}: unloaded, ${verdict.unloaded.kind}`
		case "unjudged":
			return `${judged.kill.why}: unjudged, ${verdict.why}, ${endedOf(verdict.red)}`
	}
}

/**
 * What the overrun property must find of the kill meeting `whose` overrun: its worker ended by the pool past one case's
 * deadline and the grace, a stall, the machine's in its unit of both cases and its own in its case run alone (runner/
 * search.ts isolated), and the kill unjudged, red by its run, whoever's the overrun is, since the gate cannot tell a
 * mutant that freezes its case from a machine that starves it.
 */
export const overranExpected = (whose: Whose): string =>
	`${OVERRUN_KILLS[whose].why}: unjudged, red by its run, ended by its pool, stalled over a window of ${String(OVERRUN_DEADLINE + SILENCE_GRACE_MILLIS)} ms`
