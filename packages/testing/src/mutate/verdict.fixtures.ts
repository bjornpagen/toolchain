import { Array as Arr, Effect, FileSystem, Order, Path } from "effect"
import { element, type Gen } from "#gen.ts"
import { realPathOf } from "#mutate/mutated.ts"
import type { RedVerdict } from "#mutate/verdict.ts"
import type { Kill } from "#property.ts"

/** A type test of f, a negative claim: f refuses a string, its `@ts-expect-error` on the line before the call. */
const REFUSED = "// @ts-expect-error f takes a number, never a string\n"

/**
 * The text a red trial's kill changes, in each file it may change: f, a function of a number, and g, a type test of f
 * whose directive stands on line 3.
 */
const TEXT = `export const f = (x: number): number => x + 1\nexport const g = () => {\n\t${REFUSED}\treturn f("1")\n}\n`

/**
 * What a red trial's kill changes: a module (src/f.ts), which modules of the package import (src/r.ts, whose r is a
 * number, and src/t.ts, a type test, its directive on line 2); a module whose own text does not parse (src/g.ts, the
 * text with a stray parenthesis), which nothing loads; or a file that is no module (notes.txt, the text as a document).
 */
const TARGETS = [
	"a module",
	"a module whose own text does not parse",
	"a file that is no module"
] as const

type Target = (typeof TARGETS)[number]

/**
 * How a red trial's kill changes the text: a bug, f's answer another number; a syntax error; a type error in f's own
 * file, its answer a string; f's export gone, which the modules that import it read; f taking a string too, which the
 * type tests of f refuse (a refusal relaxed), and nothing else does, its body moved to a line of its own; that with f's
 * answer a string, which src/r.ts refuses too; or g's call of f made one f takes, which g's own directive refuses, every
 * declaration's type as it was.
 */
const CHANGES = [
	"a bug",
	"a syntax error",
	"a type error",
	"a removed export",
	"a relaxed refusal",
	"a relaxed refusal and a type error",
	"a refused call fixed"
] as const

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
	"a removed export": { original: "export const f =", replacement: "export const h =" },
	"a relaxed refusal": {
		original: "(x: number): number => x + 1",
		replacement: "(x: number | string): number =>\n\tNumber(x) + 1"
	},
	"a relaxed refusal and a type error": {
		original: "(x: number): number => x + 1",
		replacement: "(x: number | string): string => String(x)"
	},
	"a refused call fixed": { original: 'f("1")', replacement: "f(1)" }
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
 * The package a red trial's verdict is read in: the text in each target's file, modules that import f from src/f.ts,
 * and a tsconfig typing the modules.
 */
const PACKAGE: ReadonlyArray<readonly [string, string]> = [
	["package.json", `{"type":"module"}`],
	[
		"tsconfig.json",
		`{"compilerOptions":{"strict":true,"noEmit":true,"target":"esnext","module":"nodenext","allowImportingTsExtensions":true,"types":[],"lib":["esnext"]},"include":["src/*.ts"]}`
	],
	[FILES["a module"], TEXT],
	["src/r.ts", `import { f } from "./f.ts"\nexport const r: number = f(1)\n`],
	["src/t.ts", `import { f } from "./f.ts"\n${REFUSED}export const t = f("1")\n`],
	[FILES["a module whose own text does not parse"], `${TEXT})\n`],
	[FILES["a file that is no module"], TEXT]
]

/**
 * What a red trial's verdict must say of its kill: of a module, killed for a bug; unloaded, unparsed for a syntax error;
 * unloaded, untyped for a type error, in f's own file, or a removed export, in the modules that import it, src/t.ts's
 * directive unused among its errors; killed by a type test for a relaxed refusal, both of f's type tests' directives
 * unused and nothing else wrong, g's on the line the mutant moved it to; unloaded, untyped for a relaxed refusal with a
 * type error, in f's own file, its directive unused, and in the modules that read f, src/r.ts's error no directive; and
 * killed by a type test for a refused call fixed, g's directive unused, which no reader sees. Killed for any change of a
 * module whose own text does not parse or of a file that is no module, which no process loads.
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
			return "unloaded, untyped in src/r.ts, src/t.ts"
		case "a relaxed refusal":
			return "killed by a type test at src/f.ts:4, src/t.ts:2"
		case "a relaxed refusal and a type error":
			return "unloaded, untyped in src/f.ts, src/r.ts, src/t.ts"
		case "a refused call fixed":
			return "killed by a type test at src/f.ts:3"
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
 * A red trial's verdict in the package at `root`, as expectedOf states it: killed; killed by a type test, with where
 * each directive its mutant leaves unused stands; or unloaded and why, an untyped mutant's with the files its errors
 * stand in; each file from the package's root, in order.
 */
export const verdictText = (root: string, verdict: RedVerdict<string, never>) =>
	Effect.map(Path.Path, (path) => {
		const listed = (places: ReadonlyArray<string>) =>
			Arr.join(Arr.sort(Arr.dedupe(places), Order.String), ", ")
		switch (verdict.kind) {
			case "killed":
				return "killed"
			case "type-tested":
				return `killed by a type test at ${listed(
					Arr.map(
						verdict.tested,
						(directive) => `${path.relative(root, directive.file)}:${String(directive.line)}`
					)
				)}`
			case "unjudged":
				return `unjudged, ${verdict.why}`
			case "unloaded":
				switch (verdict.unloaded.kind) {
					case "unparsed":
						return "unloaded, unparsed"
					case "untyped":
						return `unloaded, untyped in ${listed(
							Arr.map(verdict.unloaded.errors, (error) => path.relative(root, error.file))
						)}`
				}
		}
	})
