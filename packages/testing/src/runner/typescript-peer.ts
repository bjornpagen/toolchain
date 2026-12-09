import { Effect, Inspectable, Predicate, Schema } from "effect"

/** TypeScript 7 (`typescript/ast`), an optional peer of the library, does not resolve from it: it is not installed. */
class TypeScriptAbsent extends Schema.TaggedError<
	TypeScriptAbsent,
	{ readonly brand: unique symbol }
>()("TypeScriptAbsent", { message: Schema.String }) {}

/**
 * A module of the library that loads TypeScript's native compiler (`typescript/ast`, an optional peer), loaded by `load`
 * once the peer resolves from here: the peer's absence, and nothing else, is TypeScriptAbsent, so `run` starts without
 * TypeScript installed; any other failure to load the module (its own syntax, an import of it that does not resolve,
 * its evaluation throwing) is a defect, never read as the peer missing.
 */
export const withTypeScript = <A>(load: () => Promise<A>): Effect.Effect<A, TypeScriptAbsent> =>
	Effect.try({
		try: () => import.meta.resolve("typescript/ast"),
		catch: (cause) =>
			TypeScriptAbsent.make({
				message: `TypeScript 7, an optional peer of the library, is not installed: ${Predicate.isError(cause) ? cause.message : Inspectable.toStringUnknown(cause)}`
			})
	}).pipe(Effect.andThen(Effect.promise(load)))
