/**
 * A red trial's verdict through the one checker of mutants (mutate/verdict.ts redVerdictOf, mutantCheckerOf), the
 * kill gate's and a consumer's own trials' alike, in a package typed by its tsconfig: a kill whose mutant loads is
 * killed; one whose mutant of a module does not parse is unloaded, unparsed; one whose mutant does not type in its own
 * file, or breaks a module that imports it, the export it reads gone, is unloaded, untyped, its errors where they stand;
 * one whose mutant's only type errors are `@ts-expect-error` directives it leaves unused, in its own file or a module
 * that imports it, is killed by a type test, each directive's file and line in the text the compiler read; one whose
 * mutant leaves a directive unused and brings another error is unloaded, untyped; one of a file that is no module, or of
 * a module whose own text does not parse, which no process loads, is killed whatever its mutant's syntax or types. Each
 * case is one kill, its checker one native compiler session.
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { finite } from "#gen.ts"
import { expectedOf, killOf, packageOf, redKillGen, verdictText } from "#mutate/verdict.fixtures.ts"
import { mutantCheckerOf, redVerdictOf } from "#mutate/verdict.ts"
import { property } from "#property.ts"

export const redVerdicts = property.exhaust(finite(redKillGen), {
	box: "each change a kill whose trial went red makes (a bug, a syntax error, a type error, a removed export, a relaxed refusal, a relaxed refusal and a type error, a refused call fixed) of each kind of file (a module, a module whose own text does not parse, a file that is no module), one kill a case",
	needs: {},
	situations: [],
	check: () => (red) =>
		Effect.gen(function* () {
			const root = yield* packageOf
			const checker = yield* mutantCheckerOf(root)
			const verdict = yield* redVerdictOf(checker, root, killOf(red), "red")
			const said = yield* verdictText(root, verdict)
			assert.equal(said, expectedOf(red))
		}),
	oracle: {
		kind: "specification",
		name: "killed when its mutant loads; unloaded, unparsed when its mutant of a module whose own text parses does not; killed by a type test, at each directive's file and line, when its mutant's only type errors are directives it leaves unused; unloaded, untyped, in the files its errors stand in, when its mutant does not type otherwise in its own file or a module that imports it; killed whatever it changes of a file that is no module or a module whose own text does not parse"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/mutate/verdict.ts",
			original:
				"Arr.some(MODULE_EXTENSIONS, (extension) => Str.endsWith(extension)(mutated.target))",
			replacement: "true",
			why: "A kill of a file that is no module (a script, a query, a document) is read as TypeScript, so one whose mutant does not parse as TypeScript is unloaded though no process loads it; the no-module case fails."
		},
		{
			file: "packages/testing/src/mutate/verdict.ts",
			original: "(yield* parsesOf(mutated.target))",
			replacement: "true",
			why: "A kill of a module whose own text does not parse, one the repository reads as text and loads nowhere, is unloaded whenever its mutant does not parse either, so a check that reads it as text never kills it; the unparsed-already case fails."
		},
		{
			file: "packages/testing/src/mutate/verdict.ts",
			original: "const unparsed = yield* syntaxDiagnosticsOf(mutated.target, mutated.text)",
			replacement: "const unparsed: ReadonlyArray<SyntaxDiagnostic> = []",
			why: "A mutant's syntax is never read, so one that does not parse is judged by its types alone, as N-CLIGEN-EMIT's and N-THEORY's syntax-error kills, which every check that loaded them went red on, would have been; the unparsed case fails."
		},
		{
			file: "packages/testing/src/mutate/verdict.ts",
			original: "const untyped = yield* typed(mutated)",
			replacement: "const untyped: ReadonlyArray<TypeDiagnostic> = []",
			why: "A mutant's types are never read, so a kill whose mutant does not type, or removes an export a module imports, which fails to link wherever it is loaded, is killed by the red its load makes; the untyped and unlinked cases fail."
		},
		{
			file: "packages/testing/src/mutate/verdict.ts",
			original: "(text): MutatedFile => ({ target, text })",
			replacement: "(): MutatedFile => ({ target, text: own })",
			why: "The checker reads the kill's file as it stands, not the kill's mutant of it, so every kill that applies is killed; the unparsed, untyped and unlinked cases fail."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "file: error.fileName ?? mutated.target,",
			replacement: "file: mutated.target,",
			why: "Every type error a mutant brings is said to stand in its own file, so one that breaks the module importing it names the wrong file; the unlinked case fails."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "!Arr.every(added, (error) => error.code === UNUSED_DIRECTIVE)",
			replacement: "true",
			why: "A directive its own file leaves unused settles a mutant as an error of its own does, so its readers are never read: a relaxed refusal names g's directive alone, and a relaxed refusal with a type error, the error in src/r.ts, is killed by a type test; both cases fail."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "return Effect.succeed(found.own)",
			replacement: "return Effect.succeed([])",
			why: "A mutant whose surface is its file's own drops the directives its own file leaves unused, so a refused call fixed, g's directive unused, loads and is killed; that case fails."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "...found.own,",
			replacement: "",
			why: "A mutant whose surface changes drops the directives its own file leaves unused once its readers are read, so a relaxed refusal names src/t.ts's directive alone; that case fails."
		},
		{
			file: "packages/testing/src/mutate/verdict.ts",
			original: "!Arr.every(untyped, (error) => error.code === UNUSED_DIRECTIVE)",
			replacement: "!Arr.every(untyped, () => true)",
			why: "Every mutant that does not type is killed by a type test, so a type error or a removed export, which no directive is all of, reads as one the repository's type tests catch and its kill passes the gate; those cases fail."
		},
		{
			file: "packages/testing/src/mutate/verdict.ts",
			original: "!Arr.every(untyped, (error) => error.code === UNUSED_DIRECTIVE)",
			replacement: "!Arr.every(untyped, () => false)",
			why: "Every mutant that does not type is unloaded, one whose only errors are directives it leaves unused too, as at faf147ca, so a kill the repository's own type tests catch fails the gate as unloaded; the relaxed refusal and refused call fixed cases fail."
		},
		{
			file: "packages/testing/src/mutate/verdict.ts",
			original: ": fs.readFileString(error.file),",
			replacement: ": Effect.succeed(mutated.text),",
			why: "A directive in a reader has its line read in the mutant's text, not its own file's, so src/t.ts's directive is named on the wrong line; the relaxed refusal case fails."
		},
		{
			file: "packages/testing/src/mutate/verdict.ts",
			original: "? Effect.succeed(mutated.text)",
			replacement: "? fs.readFileString(error.file)",
			why: "A directive in the mutant's own file has its offset, the mutant's, read in the file as it stands, so g's directive, which the relaxed refusal moves a line down, is named on the line it stood on before; that case fails."
		},
		{
			file: "packages/testing/src/mutate/verdict.ts",
			original: 'line: Str.split(Str.slice(0, error.pos)(text), "\\n").length',
			replacement: 'line: Str.split(text, "\\n").length',
			why: "A directive's line counts its file's every line, not those up to its offset, so each directive is named past its file's end; the type-tested cases fail."
		}
	]
})
