import { Array as Arr, Effect, FileSystem, Path } from "effect"
import { element, type Gen } from "#gen.ts"
import { realPathOf } from "#mutate/mutated.ts"
import type { RedVerdict } from "#mutate/verdict.ts"
import type { Kill } from "#property.ts"

/** The text a red trial's kill changes, in each file it may change: f, a function of a number. */
const TEXT = "export const f = (x: number): number => x + 1\n"

/**
 * What a red trial's kill changes: a module (src/f.ts), which a module of the package imports (src/r.ts); a module whose
 * own text does not parse (src/g.ts, f with a stray parenthesis), which nothing loads; or a file that is no module
 * (notes.txt, f's text as a document).
 */
const TARGETS = [
	"a module",
	"a module whose own text does not parse",
	"a file that is no module"
] as const

type Target = (typeof TARGETS)[number]

/**
 * How a red trial's kill changes f: a bug, its answer another number; a syntax error; a type error in f's own file, its
 * answer a string; or f's export gone, which the module that imports it reads.
 */
const CHANGES = ["a bug", "a syntax error", "a type error", "a removed export"] as const

type Change = (typeof CHANGES)[number]

/** Each target's file, from the package's root. */
const FILES: Readonly<Record<Target, string>> = {
	"a module": "src/f.ts",
	"a module whose own text does not parse": "src/g.ts",
	"a file that is no module": "notes.txt"
}

/** Each change, as a kill's original and replacement of f's text. */
const CHANGED: Readonly<Record<Change, Readonly<{ original: string; replacement: string }>>> = {
	"a bug": { original: "x + 1", replacement: "x + 2" },
	"a syntax error": { original: "x + 1", replacement: "x +" },
	"a type error": { original: "x + 1", replacement: "String(x + 2)" },
	"a removed export": { original: "export const f =", replacement: "export const h =" }
}

/** A kill whose trial went red: what it changes, and how. */
type RedKill = Readonly<{ target: Target; change: Change }>

export const redKillGen: Gen<RedKill> = (source) => ({
	target: source.draw(element(TARGETS)),
	change: source.draw(element(CHANGES))
})

/** A red trial's kill, as its property states it. */
export const killOf = (red: RedKill): Kill => ({
	file: FILES[red.target],
	...CHANGED[red.change],
	why: `${red.change} in ${red.target}`
})

/**
 * The package a red trial's verdict is read in: f in each target's file, a module that imports f from src/f.ts, and a
 * tsconfig typing the modules.
 */
const PACKAGE: ReadonlyArray<readonly [string, string]> = [
	["package.json", `{"type":"module"}`],
	[
		"tsconfig.json",
		`{"compilerOptions":{"strict":true,"noEmit":true,"target":"esnext","module":"nodenext","allowImportingTsExtensions":true,"types":[],"lib":["esnext"]},"include":["src/*.ts"]}`
	],
	[FILES["a module"], TEXT],
	["src/r.ts", `import { f } from "./f.ts"\nexport const r = f(1)\n`],
	[FILES["a module whose own text does not parse"], `${TEXT})\n`],
	[FILES["a file that is no module"], TEXT]
]

/**
 * What a red trial's verdict must say of its kill: of a module, killed for a bug, unloaded, unparsed for a syntax error,
 * and unloaded, untyped for a type error, in f's own file, or a removed export, in the module that imports it; killed
 * for any change of a module whose own text does not parse or of a file that is no module, which no process loads.
 */
export const expectedOf = (red: RedKill) => {
	if (red.target !== "a module") {
		return "killed"
	}
	switch (red.change) {
		case "a bug":
			return "killed"
		case "a syntax error":
			return "unloaded, unparsed"
		case "a type error":
			return "unloaded, untyped in src/f.ts"
		case "a removed export":
			return "unloaded, untyped in src/r.ts"
	}
}

/** The package (PACKAGE), written in a directory of the scope's, by its canonical path. */
export const packageOf = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const made = yield* fs.makeTempDirectoryScoped({ prefix: "toolchain-verdict-test-" })
	const root = yield* realPathOf(made)
	for (const [file, text] of PACKAGE) {
		yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
		yield* fs.writeFileString(path.join(root, file), text)
	}
	return root
})

/**
 * A red trial's verdict in the package at `root`, as expectedOf states it: killed, or unloaded and why, an untyped
 * mutant's with the files its errors stand in, from the package's root.
 */
export const verdictText = (root: string, verdict: RedVerdict<string, never>) =>
	Effect.map(Path.Path, (path) => {
		switch (verdict.kind) {
			case "killed":
				return "killed"
			case "unjudged":
				return `unjudged, ${verdict.why}`
			case "unloaded":
				switch (verdict.unloaded.kind) {
					case "unparsed":
						return "unloaded, unparsed"
					case "untyped":
						return `unloaded, untyped in ${Arr.join(
							Arr.dedupe(
								Arr.map(verdict.unloaded.errors, (error) => path.relative(root, error.file))
							),
							", "
						)}`
				}
		}
	})
