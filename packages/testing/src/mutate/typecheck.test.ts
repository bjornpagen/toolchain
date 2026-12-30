/**
 * A mutant's typecheck (mutate/typecheck.ts): a mutant is invalid exactly when it makes a type error the unmutated
 * package does not have, in its own file or in any file whose types read it, through value imports and `import type`
 * alike and at any depth; a file that reads nothing of it is never checked against it, nor are its readers when it
 * keeps its file's surface; errors the unmutated package already has (a ratchet's) change no verdict; and a mutant
 * leaves nothing behind it, so the user's file checked as it is next is valid. Each file is typed by the tsconfig that
 * holds it: the repository's own wherever it does, a package of its own's beside it where it does not, so a session
 * that types a package's files types the repository's own after them; a file no tsconfig holds is refused. Where the
 * repository's own file reads the package's f0, its use breaks under any mutant of f0's declaration, so the package's
 * own readers decide no verdict and are noted as no situation.
 */
import { Array as Arr, Effect, FileSystem, Path } from "effect"
import { assert } from "#assert.ts"
import { realPathOf } from "#mutate/mutated.ts"
import {
	edgesTo,
	filesOf,
	mutantText,
	ownMutantText,
	packageGen,
	pathOf,
	scripts,
	verdictsOf
} from "#mutate/typecheck.fixtures.ts"
import { typecheckerOf } from "#mutate/typecheck.ts"
import { property } from "#property.ts"

export const mistypedMutants = property.explore(packageGen, {
	needs: {},
	situations: [
		"the mutant's own file",
		"a broken reader two imports away",
		"a broken reader through a value import",
		"a broken reader through a type import",
		"a stranger",
		"a mutant that keeps its file's surface",
		"a mutant that changes its surface and breaks nothing",
		"a reader its surface reaches held an error unmutated",
		"the mutant's own file held an error unmutated",
		"a package of its own that the repository's tsconfig never includes",
		"a package of its own whose file the repository's own file reads",
		"a file no tsconfig holds"
	],
	check: (_resources, c) => (pkg) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const path = yield* Path.Path
			const made = yield* fs.makeTempDirectoryScoped({ prefix: "toolchain-typecheck-test-" })
			const root = yield* realPathOf(made)
			for (const [file, text] of filesOf(pkg)) {
				yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
				yield* fs.writeFileString(path.join(root, file), text)
			}
			const edges = edgesTo(pkg)
			const surfaced = pkg.mutation === "declaration" || pkg.mutation === "literal"
			if (pkg.placement === "stray") {
				c.note("a file no tsconfig holds")
			} else {
				if (pkg.placement === "package") {
					c.note("a package of its own that the repository's tsconfig never includes")
				}
				if (pkg.user === 0) {
					c.note("the mutant's own file")
				}
				if (!surfaced) {
					c.note("a mutant that keeps its file's surface")
				}
				if (pkg.mutation === "literal") {
					c.note("a mutant that changes its surface and breaks nothing")
				}
				if (pkg.broken && pkg.user === 0) {
					c.note("the mutant's own file held an error unmutated")
				}
			}
			if (pkg.placement === "read") {
				c.note("a package of its own whose file the repository's own file reads")
			} else if (pkg.placement !== "stray") {
				if (pkg.mutation === "declaration" && edges.length >= 2) {
					c.note("a broken reader two imports away")
				}
				for (const edge of pkg.mutation === "declaration" ? edges : []) {
					c.note(
						edge === "value"
							? "a broken reader through a value import"
							: "a broken reader through a type import"
					)
				}
				if (pkg.user === -1) {
					c.note("a stranger")
				}
				if (pkg.broken && surfaced && pkg.user > 0) {
					c.note("a reader its surface reaches held an error unmutated")
				}
			}
			const mistyped = yield* typecheckerOf(root)
			const verdicts = yield* Effect.gen(function* () {
				const target = yield* realPathOf(path.join(root, pathOf(pkg, "f0.ts")))
				const added = yield* mistyped({ target, text: mutantText(pkg) })
				const userFile = pkg.user === -1 ? "stranger.ts" : `f${String(pkg.user)}.ts`
				const user = yield* realPathOf(path.join(root, pathOf(pkg, userFile)))
				const userText = yield* fs.readFileString(user)
				const userAdded = yield* mistyped({ target: user, text: userText })
				const own = yield* realPathOf(path.join(root, "own.ts"))
				const ownAdded = yield* mistyped({ target: own, text: ownMutantText(pkg) })
				return {
					invalid: Arr.isReadonlyArrayNonEmpty(added),
					after: Arr.isReadonlyArrayNonEmpty(userAdded),
					own: Arr.isReadonlyArrayNonEmpty(ownAdded)
				}
			}).pipe(Effect.catchTag("TypecheckRefused", () => Effect.succeed("refused" as const)))
			assert.deepEqual(verdicts, verdictsOf(pkg))
		}),
	oracle: {
		kind: "specification",
		name: "invalid exactly when the mutant breaks its own file, or changes its surface and a file that reads it uses the type as a number, whatever errors the user's file held unmutated, wherever the package stands but in no tsconfig, which is refused"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "pending.push(importer)",
			replacement: "pending.length = 0",
			why: "Only a file's direct importers are its readers, so a mutant that breaks a file two imports away is judged valid."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "const readersErrors = yield* errorsOf(program, file, readers)",
			replacement: "const readersErrors = yield* errorsOf(program, file, [file])",
			why: "Only the mutant's own file is checked, so a mutant whose type error stands in a reader is judged valid."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "Option.isSome(before) && Option.isSome(after) && before.value === after.value",
			replacement: "true",
			why: "Every mutant is taken to keep its file's surface, so one that changes a declaration's type and breaks a reader is judged valid."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "const added = addedTo(unmutated.errors, typeErrorsIn(errors))",
			replacement: "const added = addedTo(unmutated.errors, typeErrorsIn([]))",
			why: "A mutant's own file is never read for its errors, so a mistyped body behind an annotated declaration, its surface kept, is judged valid."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "const added = addedTo(unmutated.errors, typeErrorsIn(errors))",
			replacement: "const added = addedTo(new Map(), typeErrorsIn(errors))",
			why: "The mutant's own file is judged against no errors, so a file that held an error unmutated makes every mutant of it invalid."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "addedTo(countedOf(before), found.errors)",
			replacement: "addedTo(new Map(), found.errors)",
			why: "A reader's errors are judged against no errors, so a reader that held an error unmutated makes a mutant whose surface reaches it invalid."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "if (held) {",
			replacement: "if (true) {",
			why: "Every file is typed by the run's own tsconfig, so a mutant of a package of its own, which that tsconfig never holds, is refused."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "if (held) {",
			replacement: "if (false) {",
			why: "Every file is typed by the tsconfig nearest it, so a file of a package of its own that the repository's own file reads has that reader left unchecked, and a mutant of its declaration that breaks it is judged valid."
		},
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "const restored = yield* succeeded(mutant, mutated.target, unmutated.text)",
			replacement: "const restored = mutant",
			why: "The live snapshot keeps a mutant's text after its check, so the next check of another file reads the mutant's error."
		}
	]
})

export const aScriptHasNoTypesToBreak = property.exhaust(scripts, {
	box: "each extension of JavaScript",
	needs: {},
	situations: [],
	check: () => (extension) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const path = yield* Path.Path
			const made = yield* fs.makeTempDirectoryScoped({ prefix: "toolchain-typecheck-test-" })
			const root = yield* realPathOf(made)
			yield* fs.writeFileString(path.join(root, "tsconfig.json"), `{"files":["own.ts"]}`)
			yield* fs.writeFileString(path.join(root, "own.ts"), "export const own = 1\n")
			yield* fs.writeFileString(path.join(root, `page${extension}`), "globalThis.shown = 1\n")
			const mistyped = yield* typecheckerOf(root)
			const target = yield* realPathOf(path.join(root, `page${extension}`))
			const errors = yield* mistyped({ target, text: "globalThis.shown = 2\n" })
			assert.deepEqual(errors, [])
		}),
	oracle: {
		kind: "specification",
		name: "a mutant of a script no tsconfig holds is typed by nothing and refused by nothing"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/mutate/typecheck.ts",
			original: "? Effect.fail(Untyped.make({ file }))",
			replacement: "? Effect.fail(TypecheckRefused.make({ message: file }))",
			why: "A page's script that the repository serves and types nowhere refuses the whole run of kills, so no property can name a fault of it (2026-12-30, before this property)."
		}
	]
})
