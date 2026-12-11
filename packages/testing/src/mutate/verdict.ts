import {
	Array as Arr,
	Brand,
	Effect,
	FileSystem,
	Option,
	Path,
	type PlatformError,
	Result,
	type Scope,
	String as Str
} from "effect"
import { killApplied, killMissing, type KillStale } from "#mutants.ts"
import { type MutatedFile, type RealPath, realPathOf } from "#mutate/mutated.ts"
import {
	type TypeDiagnostic,
	type TypecheckRefused,
	typecheckerOf,
	UNUSED_DIRECTIVE
} from "#mutate/typecheck.ts"
import type { Kill } from "#property.ts"
import { type SyntaxDiagnostic, syntaxDiagnosticsOf, type SyntaxUnread } from "#syntax.ts"

/**
 * How a kill is judged once its trial went red, whoever runs the trial: the kill gate, a property's witnesses on its
 * pool's workers (mutate/kills.ts killsOf), or a consumer's own trials, run under this process's guard on work
 * (live.ts withinBound). A kill is killed only by its property's checks going red under the mutant: a case failing its
 * assertion, or judged hung by its own guard (a consumer's trial, overrun under this process's guard, the same), which
 * counts its waits to run and its declared waits out, or a need not opening under it, which its baseline opened on the
 * run (mutate/schedule.ts Runs); and only once the one checker of mutants (mutantCheckerOf) read its mutant and found
 * nothing that keeps it from loading, for a red of a mutant that loads nowhere is its load's failing, not a check's
 * catch. A kill whose mutant's only type errors are `@ts-expect-error` directives it leaves unused is killed by those
 * type tests, whatever its trial's red: the repository's own typecheck refuses the mutant at every commit, by them
 * alone, so the kill restates them. A red its run brought about, a worker its pool ended for time (protocol.ts LostBy) or
 * that died, is unjudged and reported so: the machine's load brings
 * it about as well as a mutant, and a baseline run again after it says nothing of the mutant, since the load that ended
 * the kill's trial may have passed by then (S-TYPECLI, 2026-12-08: an equivalent kill of grizzle's
 * test/support/agreement/compute.ts, which passed every run, was killed on every gate at load 200, its overrun's
 * baseline passing when run again).
 */

/**
 * Why a kill is unjudged. `red with no mutant`: its property's baseline, its witnesses with no mutant, went red before
 * any of its kills was tried (a need the run's width cannot serve, workers that cannot start). `red by its run`: the
 * kill's trial went red by its run and not its checks (its pool ended its worker for time or the worker died, its
 * workers would not start), which says nothing of the kill. `red at its import`: the property's module, which its
 * baseline loaded, threw as the trial's workers imported it under the mutant (protocol.ts LostBy `import`), naming the
 * module whose top level threw (runner/load.ts thrownAt): work done as a module loads hides the property's cases from
 * every mutant that breaks it, a defect of that module, never the machine's. `red on disk with no mutant`: the kill
 * gate's witnesses passed with the kill applied in-process and went red with it written on disk, and they go red on
 * disk with no mutant too, so the tree their workers start from lacks something the check reads (a file git ignores)
 * and says nothing of the kill.
 */
export type Unjudged =
	| "red with no mutant"
	| "red by its run"
	| "red at its import"
	| "red on disk with no mutant"

/**
 * Why a kill is unjudged, on one line, with `red` as its runner states it on one line (mutate/schedule.ts redText):
 * its baseline's red, or its own trial's when that went red by its run.
 */
export const unjudgedText = (why: Unjudged, red: string): string => {
	switch (why) {
		case "red with no mutant":
			return `the property goes red with no mutant (${red})`
		case "red by its run":
			return `the kill's trial went red by its run, not its checks, as the machine's load can make it with no mutant (${red})`
		case "red at its import":
			return `the property's module did not load under the mutant, though it loads with none, so no case judged the kill: a module that works as it loads (a compile, a digest, a schema built at its top level, or in a module it imports) cannot load under a mutant that breaks that work; make that work lazy, computed where a case first reads it, so the property's cases judge the mutant (${red})`
		case "red on disk with no mutant":
			return `the property passed with the kill applied in its workers and went red with it written on disk, but it goes red on disk with no mutant too, so its checkout's tree lacks something the check reads (${red})`
	}
}

/**
 * Why a mutant loads nowhere, so a red trial of it says nothing of its kill: it brings syntax errors its file's own
 * text does not have (`unparsed`, TypeScript's parser's, in its order), or type errors the unmutated program does not
 * have, in its own file or a file that reads it, a removed export a reader imports among them, one of them more than a
 * `@ts-expect-error` directive it leaves unused (`untyped`, mutate/typecheck.ts typecheckerOf's, such directives among
 * them). Either is no defect anyone could commit: the repository's own gate refuses it.
 */
export type Unloaded =
	| Readonly<{ kind: "unparsed"; errors: Arr.NonEmptyReadonlyArray<SyntaxDiagnostic> }>
	| Readonly<{ kind: "untyped"; errors: Arr.NonEmptyReadonlyArray<TypeDiagnostic> }>

/** Each error that leaves a mutant unloaded, on one line: its code, where it is, and its message. */
export const unloadedErrors = (unloaded: Unloaded): Arr.NonEmptyReadonlyArray<string> => {
	switch (unloaded.kind) {
		case "unparsed":
			return Arr.map(
				unloaded.errors,
				(error) => `TS${String(error.code)} at offset ${String(error.pos)}: ${error.message}`
			)
		case "untyped":
			return Arr.map(
				unloaded.errors,
				(error) =>
					`TS${String(error.code)} in ${error.file} at offset ${String(error.pos)}: ${error.message}`
			)
	}
}

/** Why a mutant is unloaded, on one line, with its first error. */
export const unloadedText = (unloaded: Unloaded): string => {
	const first = Arr.headNonEmpty(unloadedErrors(unloaded))
	switch (unloaded.kind) {
		case "unparsed":
			return `its mutant does not parse, so no process loads it and it is no defect anyone could commit: its kill must replace code with code that parses (${first})`
		case "untyped":
			return `its mutant does not type, so it is no defect anyone could commit and its trial's red may be its load failing: its kill must replace code with code that types (${first})`
	}
}

/**
 * The one checker's word that a kill's mutant loads: the file it mutates, whose mutant it read and found nothing that
 * keeps from loading (Unloaded). Only a MutantChecker mints one, so no verdict is killed that it did not read.
 */
export type Loads = RealPath & Brand.Brand<"Loads">

const loads = Brand.nominal<Loads>()

/**
 * A `@ts-expect-error` directive a mutant leaves unused (UNUSED_DIRECTIVE): the file it stands in, and its line, from 1,
 * in the text the compiler read, the mutant's own in the mutant's file.
 */
type Directive = Readonly<{ file: string; line: number }>

/**
 * The one checker's word that a kill's mutant is caught by type tests alone: each `@ts-expect-error` directive it
 * leaves unused, the only type errors it brings. The repository's own typecheck refuses the mutant at every commit, by
 * those directives alone, so a kill of it restates them. Only a MutantChecker mints one.
 */
type TypeTested = Arr.NonEmptyReadonlyArray<Directive> & Brand.Brand<"TypeTested">

const typeTested = Brand.nominal<TypeTested>()

/** Why a kill is killed by a type test, on one line: each directive its mutant leaves unused, where it stands. */
export const typeTestedText = (tested: TypeTested): string =>
	`its mutant leaves the @ts-expect-error at ${Arr.join(
		Arr.map(tested, (directive) => `${directive.file}:${String(directive.line)}`),
		", "
	)} unused and types otherwise, so the repository's own typecheck refuses it at every commit and the kill restates that type test: delete it`

/**
 * What the one checker reads of a mutant: it loads (Loads); its type tests alone catch it (TypeTested); or it loads
 * nowhere, and why (Unloaded).
 */
type MutantRead =
	| Readonly<{ kind: "loads"; loads: Loads }>
	| Readonly<{ kind: "type-tested"; tested: TypeTested }>
	| Readonly<{ kind: "unloaded"; unloaded: Unloaded }>

/** The checker's word that the mutant of `target` loads. */
const loadsOf = (target: RealPath): MutantRead => ({ kind: "loads", loads: loads(target) })

/** The checker's word that a mutant loads nowhere, and why. */
const unloadedOf = (unloaded: Unloaded): MutantRead => ({ kind: "unloaded", unloaded })

/**
 * The one checker of mutants: whether a mutant loads, its type tests alone catch it, or why it loads nowhere
 * (MutantRead). It reads the package as it stands on disk, the mutant only in its own reading, so a trial that writes
 * the mutant into the package must restore the file before its red is judged.
 */
export type MutantChecker = (
	mutated: MutatedFile
) => Effect.Effect<MutantRead, TypecheckRefused | SyntaxUnread | PlatformError.PlatformError>

/** The extensions of a module: a file Node loads as JavaScript or TypeScript, and a .d.ts, which TypeScript reads as one. */
const MODULE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const

/**
 * The one checker of mutants of the package at `pkg` (MutantChecker), for the enclosing scope: a mutant of a module
 * whose own text parses must parse (syntax.ts syntaxDiagnosticsOf, the one parser door) and must type as its file's own
 * text does (mutate/typecheck.ts typecheckerOf, the one native compiler session, which starts at the first mutant it
 * types). A mutant of a file that is no module (a script, a query, a document, which neither reads), or of a module
 * whose own text does not parse (one the repository reads as text and loads nowhere), loads as far as it can tell. A
 * mutant that does not parse goes red wherever it is loaded, and where the load is a check's own (a child process the
 * check starts, a check of the whole run, a need whose open imports it, a dynamic import) its failing is the check's
 * red, which read as killed (N-CLIGEN-EMIT and N-THEORY, 2026-12-09); a mutant that types nowhere is one the
 * repository's gate refuses, its export a reader imports gone among them, which fails to link wherever it is loaded; and
 * a mutant whose only type errors are directives it leaves unused is one the repository's type tests refuse, each
 * directive's line read in the mutant's own text, or its reader's as it stands. Each module's own text is parsed once.
 */
export const mutantCheckerOf = (
	pkg: string
): Effect.Effect<
	MutantChecker,
	PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path | Scope.Scope
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const root = yield* realPathOf(pkg)
		const typed = yield* typecheckerOf(root)
		const ownParses = new Map<RealPath, boolean>()
		/** Whether the own text of the module at `target` parses, read once. */
		const parsesOf = (target: RealPath) => {
			const known = ownParses.get(target)
			return known === undefined
				? fs.readFileString(target).pipe(
						Effect.flatMap((own) => syntaxDiagnosticsOf(target, own)),
						Effect.map((errors) => !Arr.isReadonlyArrayNonEmpty(errors)),
						Effect.tap((parses) =>
							Effect.sync(() => {
								ownParses.set(target, parses)
							})
						)
					)
				: Effect.succeed(known)
		}
		/**
		 * The directive a mutant's unused-directive error stands at: its file, and its line, the count of lines its file's
		 * text holds up to the error's offset.
		 */
		const directiveOf = (mutated: MutatedFile, error: TypeDiagnostic) =>
			Effect.map(
				error.file === mutated.target
					? Effect.succeed(mutated.text)
					: fs.readFileString(error.file),
				(text): Directive => ({
					file: error.file,
					line: Str.split(Str.slice(0, error.pos)(text), "\n").length
				})
			)
		return (mutated) =>
			Effect.gen(function* () {
				const read =
					Arr.some(MODULE_EXTENSIONS, (extension) => Str.endsWith(extension)(mutated.target)) &&
					(yield* parsesOf(mutated.target))
				if (!read) {
					return loadsOf(mutated.target)
				}
				const unparsed = yield* syntaxDiagnosticsOf(mutated.target, mutated.text)
				if (Arr.isReadonlyArrayNonEmpty(unparsed)) {
					return unloadedOf({ kind: "unparsed", errors: unparsed })
				}
				const untyped = yield* typed(mutated)
				if (!Arr.isReadonlyArrayNonEmpty(untyped)) {
					return loadsOf(mutated.target)
				}
				if (!Arr.every(untyped, (error) => error.code === UNUSED_DIRECTIVE)) {
					return unloadedOf({ kind: "untyped", errors: untyped })
				}
				const directives = yield* Effect.forEach(untyped, (error) => directiveOf(mutated, error))
				const tested: MutantRead = { kind: "type-tested", tested: typeTested(directives) }
				return tested
			})
	})

/**
 * A red trial's verdict: killed, its red by its property's checks as its runner states it (`K`) and its mutant one the
 * checker found loads (Loads); unjudged and why (Unjudged), with the red that leaves it so (`U`); killed by a type test,
 * its mutant one the checker found its type tests alone catch (TypeTested), whatever its trial's red (`K` or `U`), which
 * the kill restates; or unloaded, its mutant one that loads nowhere (Unloaded), whatever its trial's red, which is never
 * killed and is unjudged as surely: its red says nothing of its kill.
 */
export type RedVerdict<K, U> =
	| Readonly<{ kind: "killed"; red: K; loads: Loads }>
	| Readonly<{ kind: "unjudged"; red: U; why: Unjudged }>
	| Readonly<{ kind: "type-tested"; red: K | U; tested: TypeTested }>
	| Readonly<{ kind: "unloaded"; red: K | U; unloaded: Unloaded }>

/**
 * The mutant `kill` makes of its file in the package at `root`, or why it makes none: stale, its file not there or its
 * original not standing once in it (mutants.ts killApplied).
 */
export const mutatedBy = (root: string, kill: Kill) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		const target = yield* realPathOf(path.join(root, kill.file))
		const own = yield* fs.readFileString(target)
		return { target, own }
	}).pipe(
		Effect.option,
		Effect.map((read): Result.Result<MutatedFile, KillStale> =>
			Option.match(read, {
				onNone: () => Result.fail(killMissing(kill)),
				onSome: ({ target, own }) =>
					Result.map(killApplied(kill, own), (text): MutatedFile => ({ target, text }))
			})
		)
	)

/**
 * The verdict of a consumer's own trial of `kill` in the package at `root`, which went red by its checks (`red`): killed
 * when `checker` finds the kill's mutant of its file as it stands there (mutatedBy) loads, killed by a type test when it
 * finds its type tests alone catch it, else unloaded; a kill that no longer applies there is stale, an error, since its
 * trial applied it. A trial that wrote the mutant into the package restores its file first (MutantChecker). The kill
 * gate judges its own trials' reds through the same checker (mutate/kills.ts), and no verdict is killed without its word
 * (Loads).
 */
export const redVerdictOf = <K>(checker: MutantChecker, root: string, kill: Kill, red: K) =>
	Effect.gen(function* () {
		const mutated = yield* mutatedBy(root, kill)
		if (Result.isFailure(mutated)) {
			return yield* mutated.failure
		}
		const checked = yield* checker(mutated.success)
		switch (checked.kind) {
			case "loads": {
				const killed: RedVerdict<K, never> = { kind: "killed", red, loads: checked.loads }
				return killed
			}
			case "type-tested": {
				const tested: RedVerdict<K, never> = { kind: "type-tested", red, tested: checked.tested }
				return tested
			}
			case "unloaded": {
				const unloaded: RedVerdict<K, never> = { kind: "unloaded", red, unloaded: checked.unloaded }
				return unloaded
			}
		}
	})
