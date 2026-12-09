import { Array as Arr, Effect, FileSystem, Path, String as Str } from "effect"
import type { Loading } from "#mutate/checkout.ts"
import { type Judged, redText } from "#mutate/kills.ts"
import { type RealPath, realPathOf } from "#mutate/mutated.ts"
import { OVERRUN_FILE, type Whose } from "#mutate/overrun.fixtures.ts"
import type { MutantPool } from "#mutate/pool.ts"
import { shell } from "#mutate/processes.fixtures.ts"
import type { Red } from "#mutate/schedule.ts"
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
	"a file not in the checkout"
] as const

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
	}
}

/**
 * How a property's check runs the file: in its own process; in a child process it starts; in its own process for what
 * it shows and in a child for what it asserts, so its workers load the file and its assertion never sees what they
 * load; or in a child, reading a file git ignores, which a worker tree lacks. Or a check that goes red with no mutant
 * at all (a property the run cannot judge, as one whose need the run's width cannot serve).
 */
export const CHECKS = ["direct", "child", "both", "ignored", "broken"] as const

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
 * Where a bug meets a check: each check under each loading, a situation of the gate's property, reached by a case with
 * a bug among its kills, so each verdict expectedOf gives a kill that applies and changes what f returns is a witness's.
 */
export const PLACES = Arr.flatMap(CHECKS, (check) =>
	Arr.map(LOADINGS, (loading) => `a bug, ${check}, ${loading}` as const)
)

/** The place a case's bug meets its check, when a bug is among its kills (PLACES). */
export const placesMet = (gate: Gate) =>
	Arr.contains(gate.kills, "a bug") ? [`a bug, ${gate.check}, ${gate.loading}` as const] : []

/** A check's lines that run the file in a child process and print green when it printed f(1). */
const CHILD = `import { spawnSync } from "node:child_process"\nconst ran = spawnSync(process.execPath, ["src/run-f.ts"], { encoding: "utf8" })\nconsole.log(ran.status === 0 && ran.stdout.trim() === "2" ? "green" : "red")\n`

/**
 * The checkout: the target, a check of each kind (CHECKS), and a file git ignores (local.txt), which its committed
 * checkout holds and a worker tree, every file git shows, lacks.
 */
const CHECKOUT: ReadonlyArray<readonly [string, string]> = [
	["package.json", `{"type":"module"}`],
	[".gitignore", "local.txt\n"],
	["local.txt", "local\n"],
	[TARGET, TARGET_TEXT],
	["src/run-f.ts", `import { f } from "./f.ts"\nconsole.log(f(1))\n`],
	["direct.ts", `import { f } from "./src/f.ts"\nconsole.log(f(1) === 2 ? "green" : "red")\n`],
	["broken.ts", `import { f } from "./src/f.ts"\nconsole.log(f(1) === 3 ? "green" : "red")\n`],
	["child.ts", CHILD],
	["both.ts", `import { f } from "./src/f.ts"\nconsole.error(f(1))\n${CHILD}`],
	["ignored.ts", `import { readFileSync } from "node:fs"\nreadFileSync("local.txt")\n${CHILD}`]
]

/** A judged kill, as the gate reports it. */
export const reportOf = (judged: Judged) => {
	switch (judged.verdict.kind) {
		case "killed":
			return `${judged.kill.why}: killed`
		case "survived":
			return `${judged.kill.why}: survived`
		case "outside":
			return `${judged.kill.why}: outside`
		case "stale":
			return `${judged.kill.why}: stale, found ${String(judged.verdict.stale.found)}`
		case "unjudged":
			return `${judged.kill.why}: unjudged, ${judged.verdict.why}`
	}
}

/**
 * What the gate must say of a kill: by the count of its original in its file, whether the check passes with no mutant
 * where it runs, and where it runs the file. A check that reads the ignored file passes in its checkout and fails in a
 * tree, so with workers in process its kills pass and go red written on disk, as its baseline does there.
 */
export const expectedOf = (gate: Gate, name: KillName) => {
	const kill = KILLS[name]
	const found = kill.file === TARGET ? Str.split(kill.original)(TARGET_TEXT).length - 1 : 0
	if (found !== 1) {
		return `${kill.why}: stale, found ${String(found)}`
	}
	if (gate.check === "broken" || (gate.check === "ignored" && gate.loading === "tree")) {
		return `${kill.why}: unjudged, red with no mutant`
	}
	if (gate.check === "ignored") {
		return `${kill.why}: unjudged, red on disk with no mutant`
	}
	if (name !== "a bug") {
		return `${kill.why}: survived`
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
const OVERRUN_ORIGINAL = 'load ? frozen("its own") : Effect.void'

/**
 * The kills of the overrun property's subject (overrun.fixtures.ts), by whose overrun each makes: each freezes the
 * subject's case for ever, the machine's loading the machine first.
 */
export const OVERRUN_KILLS: Readonly<Record<Whose, Kill>> = {
	"its own": {
		file: OVERRUN_FILE,
		original: OVERRUN_ORIGINAL,
		replacement: 'frozen("its own")',
		why: "its own overrun"
	},
	"the machine's": {
		file: OVERRUN_FILE,
		original: OVERRUN_ORIGINAL,
		replacement: 'frozen("the machine\'s")',
		why: "the machine's overrun"
	}
}

/** A mutant pool whose leases' workers find `env` in their environment beside their image's. */
export const withEnv = <E>(
	pool: MutantPool<E>,
	env: Readonly<Record<string, string>>
): MutantPool<E> => ({
	width: pool.width,
	lease: (image, workers, serves) =>
		pool.lease({ ...image, env: { ...image.env, ...env } }, workers, serves)
})

/**
 * How a red's worker ended, as the overrun property reads it: by its pool past its bound, with the leg of its watch
 * that fired and, a stall, its stall window; or how else the property went red.
 */
const endedOf = (red: Red): string => {
	if (red.kind === "unstarted" || red.finding.kind !== "lost") {
		return redText(red)
	}
	const by = red.finding.by
	switch (by.kind) {
		case "other":
			return `lost otherwise: ${red.finding.report}`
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
		case "survived":
			return `${judged.kill.why}: survived`
		case "outside":
			return `${judged.kill.why}: outside, ${endedOf(verdict.red)}`
		case "stale":
			return `${judged.kill.why}: stale, found ${String(verdict.stale.found)}`
		case "unjudged":
			return `${judged.kill.why}: unjudged, ${verdict.why}, ${endedOf(verdict.red)}`
	}
}

/**
 * What the overrun property must find of the kill making `whose` overrun: its worker ended by the pool past one case's
 * deadline and the grace, a stall, and killed when the overrun is its own, unjudged when the machine's.
 */
export const overranExpected = (whose: Whose): string => {
	const ended = `ended by its pool, stalled over a window of ${String(OVERRUN_DEADLINE + SILENCE_GRACE_MILLIS)} ms`
	const why = OVERRUN_KILLS[whose].why
	switch (whose) {
		case "its own":
			return `${why}: killed, ${ended}`
		case "the machine's":
			return `${why}: unjudged, the baseline overran too, ${ended}`
	}
}
