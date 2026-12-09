/**
 * The pipe-style codemod (scripts/codemod/pipe-style.ts): a nested call is rewritten in the pipe form only where the
 * pipe leaves its module as the checker reads it, so the project it rewrites checks with no diagnostic it did not hold
 * but the reports it leaves; a call whose pipe's `this` refuses its receiver (an `Option.none()` the receiver's union
 * widens, an empty array a `Ref.set` fixes its element type from), or whose pipe loses the contextual type a service's
 * implementation gave a parameter, is left as it stood and listed with its line and the diagnostics and types its pipe
 * would change, while the safe calls around it, and in a module another language server reads, are rewritten.
 * Oracle: the specification, over every unsafe call of the three, beside two safe calls in its module and one in
 * another, the project checked again afterwards with its own tsc.
 */
import { Array as Arr, Effect, FileSystem, Record as Rec } from "effect"
import { assert } from "#assert.ts"
import { pipeStyle } from "#codemod/pipe-style.ts"
import { errorsOf, projectWith, UNSAFE_SITUATIONS, unsafeCases } from "#pipe-style.fixtures.ts"
import { property } from "#property.ts"

export const aPipeIsWrittenOnlyWhereTheCheckerReadsItsModuleAsItDid = property.exhaust(
	unsafeCases,
	{
		box: "each of the three unsafe calls, before two safe calls in its module and beside one in another, over two language servers",
		needs: {},
		situations: UNSAFE_SITUATIONS,
		check: (_resources, c) => (unsafe) =>
			Effect.gen(function* () {
				c.note(unsafe.situation)
				const fs = yield* FileSystem.FileSystem
				const project = yield* projectWith(unsafe)
				const rewritten = yield* pipeStyle({ tsc: project.tsc, project: project.root, servers: 2 })
				assert.deepEqual(
					Arr.flatMap(rewritten, (module) => module.left),
					project.left,
					"the unsafe call is left, at its line, with the diagnostics and types its pipe would change"
				)
				for (const [file, text] of Rec.toEntries(project.texts)) {
					const written = yield* fs.readFileString(file)
					assert.equal(
						written,
						text,
						`${file}: the unsafe call stands as it did and every safe call is piped`
					)
				}
				const errors = yield* errorsOf(project.tsc, project.root)
				assert.deepEqual(
					errors,
					[{ module: "src/sites.ts", line: project.line, report: true }],
					"the project checks with no error but the unsafe call's report"
				)
			}),
		oracle: {
			kind: "specification",
			name: "the unsafe call left at its line with why, the safe calls piped in both modules, and the project's check holding nothing else"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/scripts/codemod/pipe-style.ts",
				original: "gained(before.diagnostics, after.diagnostics),",
				replacement: "gained(after.diagnostics, after.diagnostics),",
				why: "A pipe that adds a type error is kept wherever it changes no inferred type outside its text, so the project checks with the error."
			},
			{
				file: "packages/testing/scripts/codemod/pipe-style.ts",
				original: "...(Arr.isReadonlyArrayNonEmpty([...inferred, ...lost])",
				replacement: "...(false",
				why: "A pipe that changes the type a declaration infers is refused only for the diagnostics it adds, the types it changes unsaid."
			},
			{
				file: "packages/testing/scripts/codemod/pipe-style.ts",
				original: "Arr.filter(types, ({ at }) => at < start || at >= end),",
				replacement: "types,",
				why: "The types inside the fix's own text are compared, where the fix's unparenthesized parameters hold no hint, so every safe call with a callback is refused."
			},
			{
				file: "packages/testing/scripts/codemod/pipe-style.ts",
				original: "\t\t\t\t\tyield* changed(server, uri, round.text, round.version + 2)\n",
				replacement: "",
				why: "A refused fix is never undone in the server, so the next round reads the module with it applied and lists no report of it."
			},
			{
				file: "packages/testing/scripts/codemod/pipe-style.ts",
				original: 'Option.getOrNull(Rec.get(SETTINGS, section ?? ""))',
				replacement: "null",
				why: "The server is asked for no inlay hints, so a pipe that changes an inferred type is refused only for its diagnostics."
			}
		]
	}
)
