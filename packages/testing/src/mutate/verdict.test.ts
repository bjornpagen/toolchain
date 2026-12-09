/**
 * A red trial's verdict through the one checker of mutants (mutate/verdict.ts redVerdictOf, mutantCheckerOf), the
 * kill gate's and a consumer's own trials' alike, in a package typed by its tsconfig: a kill whose mutant loads is
 * killed; one whose mutant of a module does not parse is unloaded, unparsed; one whose mutant does not type in its own
 * file, or breaks a module that imports it, the export it reads gone, is unloaded, untyped, its errors where they stand;
 * one of a file that is no module, or of a module whose own text does not parse, which no process loads, is killed
 * whatever its mutant's syntax or types. Each case is one kill, its checker one native compiler session.
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { finite } from "#gen.ts"
import { expectedOf, killOf, packageOf, redKillGen, verdictText } from "#mutate/verdict.fixtures.ts"
import { mutantCheckerOf, redVerdictOf } from "#mutate/verdict.ts"
import { property } from "#property.ts"

export const redVerdicts = property.exhaust(finite(redKillGen), {
	box: "each change a kill whose trial went red makes (a bug, a syntax error, a type error, a removed export) of each kind of file (a module, a module whose own text does not parse, a file that is no module), one kill a case",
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
		name: "killed when its mutant loads; unloaded, unparsed when its mutant of a module whose own text parses does not; unloaded, untyped, in the files its errors stand in, when its mutant does not type in its own file or a module that imports it; killed whatever it changes of a file that is no module or a module whose own text does not parse"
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
		}
	]
})
