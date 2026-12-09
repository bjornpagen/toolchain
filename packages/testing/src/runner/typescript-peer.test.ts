/**
 * A module of the library that loads TypeScript's native compiler is loaded once the optional peer resolves
 * (runner/typescript-peer.ts withTypeScript): with the peer installed, as it is here, a module that loads is given, and one whose
 * load fails (its own syntax, an import of it that does not resolve, its evaluation throwing) is a defect carrying that
 * failure, never TypeScriptAbsent, so a broken affected.ts, closure.ts or mutator no longer turns every run unkeyed as
 * though TypeScript were missing. Oracle: the specification.
 */
import { Cause, Effect, Exit, Option, Result } from "effect"
import { assert } from "#assert.ts"
import { boolean, finite } from "#gen.ts"
import { property } from "#property.ts"
import { withTypeScript } from "#runner/typescript-peer.ts"

export const aModuleThatFailsToLoadIsADefectNeverThePeerMissing = property.exhaust(
	finite(boolean),
	{
		box: "a module that loads, and one whose load fails",
		needs: {},
		situations: [],
		check: () => (loads) =>
			Effect.gen(function* () {
				const broken = new SyntaxError("Unexpected token in the module's own source")
				const exit = yield* Effect.exit(
					withTypeScript(() => (loads ? Promise.resolve("loaded") : Promise.reject(broken)))
				)
				if (loads) {
					assert.deepEqual(exit, Exit.succeed("loaded"))
					return
				}
				assert.deepEqual(
					Exit.match(exit, {
						onSuccess: () => Option.none(),
						onFailure: (cause) =>
							Cause.hasFails(cause)
								? Option.none()
								: cause.pipe(Cause.findDefect, Result.getSuccess)
					}),
					Option.some(broken)
				)
			}),
		oracle: {
			kind: "specification",
			name: "with TypeScript installed, a module that loads is given and a load's failure is a defect carrying it"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/typescript-peer.ts",
				original: "\t}).pipe(Effect.andThen(Effect.promise(load)))\n",
				replacement:
					'\t}).pipe(Effect.andThen(Effect.tryPromise({ try: load, catch: () => TypeScriptAbsent.make({ message: "TypeScript 7, an optional peer of the library, is not installed" }) })))\n',
				why: "Every failure to load the module is read as the peer missing, as settle.ts's catch-all did: a broken affected.ts turned every run unkeyed, saying TypeScript must be installed; the property fails."
			}
		]
	}
)
