import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Path,
	Schema,
	Scope,
	String as Str,
	SynchronizedRef
} from "effect"
import * as ts from "typescript/ast"
import { createFileSystemLayer, type FileSystemCallbacks, serverFS } from "typescript/fs"
import {
	API,
	type Diagnostic,
	DiagnosticCategory,
	type Program,
	type Snapshot
} from "typescript/sync"
import type { MutatedFile, RealPath } from "#mutate/mutated.ts"

/**
 * The native compiler refused to type a package: it did not start or open the package's project, or no tsconfig holds
 * a file a mutant replaces (typingOf), so no mutant of it can be told valid.
 */
export class TypecheckRefused extends Schema.TaggedError<
	TypecheckRefused,
	{ readonly brand: unique symbol }
>()("TypecheckRefused", { message: Schema.String }) {}

/** A JavaScript file no tsconfig holds: a repository that types no JavaScript gives its mutants no types to break. */
class Untyped extends Schema.TaggedError<Untyped, { readonly brand: unique symbol }>()("Untyped", {
	file: Schema.String
}) {}

/** The extensions of JavaScript. */
export const JAVASCRIPT = [".js", ".jsx", ".mjs", ".cjs"] as const

const refused = (message: string) => (cause: unknown) =>
	TypecheckRefused.make({ message: `${message}: ${String(cause)}` })

/** Diagnostics a mutant raises only by leaving code unused or unreachable: no type error. */
const UNUSED: ReadonlySet<number> = new Set([6133, 6138, 6192, 6196, 6198, 6199, 6205, 7027])

/**
 * The error TypeScript raises at a `@ts-expect-error` directive whose next line raises none (TS2578): a type test that
 * expects an error, failing under a mutant that no longer makes it. Every other error of a mutant's is one it raises
 * itself.
 */
export const UNUSED_DIRECTIVE = 2578

/**
 * A type error a mutant brings that the unmutated program does not have: the file the compiler finds it in (the
 * mutant's own, or a file that reads it), its offset in that file, its code and its message.
 */
export type TypeDiagnostic = Readonly<{ file: string; pos: number; code: number; message: string }>

/** The compiler reads the package from disk and writes nothing. */
const readOnlyHost: FileSystemCallbacks = {
	directoryExists: serverFS.useOS,
	fileExists: serverFS.useOS,
	getAccessibleEntries: serverFS.useOS,
	readFile: serverFS.useOS,
	realpath: serverFS.useOS,
	stat: serverFS.useOS,
	writeFile: serverFS.noop,
	removeFile: serverFS.noop
}

/** A snapshot's program of the project whose tsconfig is `config`; a snapshot that holds no such program refuses. */
const programOf = (snapshot: Snapshot, config: string) =>
	Effect.flatMap(
		Effect.try({
			try: () => snapshot.getConfiguredProject(config),
			catch: refused("the native compiler failed")
		}),
		(project) =>
			project === undefined
				? Effect.fail(
						TypecheckRefused.make({
							message: `the native compiler opened no project for ${config}`
						})
					)
				: Effect.succeed(project.program)
	)

/**
 * The tsconfig whose program types a file's mutants, and the live snapshot that holds its project: the run's own
 * (`config`) when its program holds the file, as a repository's root program holds its tests beside its packages, so a
 * reader anywhere in it is checked; else the tsconfig nearest the file that holds it, as an editor opens the file (a
 * package of its own that the run's tsconfig never includes, as grizzle's CLI generator is), the file opened in the live
 * snapshot to load that project, and the snapshot it came from disposed. A file no tsconfig holds, which the compiler
 * reads into its inferred project alone, under none of the repository's options, refuses, but a JavaScript one, whose
 * mutants have no types to break (Untyped): a page's script the repository serves is one.
 */
const typingOf = (live: Snapshot, config: string, file: RealPath) =>
	Effect.gen(function* () {
		const own = yield* programOf(live, config)
		const held = yield* Effect.try({
			try: () => own.getSourceFile(file) !== undefined,
			catch: refused("the native compiler failed")
		})
		if (held) {
			return { live, config }
		}
		const opened = yield* Effect.try({
			try: () => live.update({ openFiles: [file] }),
			catch: refused(`the native compiler did not open ${file}`)
		})
		const nearest = yield* Effect.try({
			try: () => Option.fromUndefinedOr(opened.getDefaultProjectForFile(file)?.configFileName),
			catch: refused("the native compiler failed")
		})
		return yield* Option.match(nearest, {
			onNone: () =>
				Effect.flatMap(
					Effect.sync(() => {
						opened[Symbol.dispose]()
					}),
					(): Effect.Effect<never, TypecheckRefused | Untyped> =>
						Arr.some(JAVASCRIPT, (extension) => Str.endsWith(extension)(file))
							? Effect.fail(Untyped.make({ file }))
							: Effect.fail(
									TypecheckRefused.make({
										message: `no tsconfig holds ${file}, neither ${config} nor one nearer it, so no mutant of it can be typed`
									})
								)
				),
			onSome: (nearer) =>
				Effect.sync(() => {
					live[Symbol.dispose]()
					return { live: opened, config: String(nearer) }
				})
		})
	})

/** The errors among diagnostics. */
const errorsIn = (diagnostics: ReadonlyArray<Diagnostic>) =>
	Arr.filter(diagnostics, (diagnostic) => diagnostic.category === DiagnosticCategory.Error)

/** The errors a program finds in `file`'s syntax and in the types of `files` (`file` among them). */
const errorsOf = (program: Program, file: RealPath, files: ReadonlyArray<string>) =>
	Effect.try({
		try: () =>
			errorsIn([
				...program.getSyntacticDiagnostics(file),
				...program.getSemanticDiagnostics(files)
			]),
		catch: refused("the native compiler failed")
	})

/** The type errors among a mutant's errors: those it raises by more than leaving code unused or unreachable. */
const typeErrorsIn = (errors: ReadonlyArray<Diagnostic>) =>
	Arr.filter(errors, (error) => !UNUSED.has(error.code))

/**
 * Errors as a program finds them, counted by what each says: its file, its code and its text, never its place, which a
 * mutant's edit moves in its own file.
 */
type Counted = ReadonlyMap<string, number>

/** What an error says, as Counted counts it. */
const saidBy = (error: Diagnostic) =>
	Arr.join([error.fileName ?? "", String(error.code), error.text], "\u0000")

const countedOf = (errors: ReadonlyArray<Diagnostic>): Counted => {
	const counts = new Map<string, number>()
	for (const error of errors) {
		const key = saidBy(error)
		counts.set(key, (counts.get(key) ?? 0) + 1)
	}
	return counts
}

/**
 * The errors of `errors` the unmutated program's `before` does not hold: each that says what is said more often than
 * before, every one of its saying. A repository whose unmutated program carries errors (a ratchet of known findings)
 * has each mutant judged by what it adds; a clean one by whether it has any.
 */
const addedTo = (before: Counted, errors: ReadonlyArray<Diagnostic>) => {
	const after = countedOf(errors)
	return Arr.filter(
		errors,
		(error) => (after.get(saidBy(error)) ?? 0) > (before.get(saidBy(error)) ?? 0)
	)
}

/** Whether a file is the repository's own, not an installed package's: only the repository's files are mutated. */
const isOwn = (file: string) => !Str.includes("/node_modules/")(file)

/**
 * What a file's readers can see of it: its declarations as the program emits them (the `.d.ts` text, maps left out),
 * which the native compiler gives for any file whatever the package's emit settings. It is the signature TypeScript's
 * own incremental build compares to decide whether a file's importers need checking again: a reader types the file only
 * through its declarations, so a mutant that leaves them as they were changes no reader's types. None when the emit
 * cannot stand for the file's types: skipped, empty, or with a diagnostic, as when an inferred type cannot be named and
 * is printed some other way.
 */
type Surface = Option.Option<string>

/** `file`'s surface in a program. */
const surfaceOf = (program: Program, file: RealPath) =>
	Effect.try({
		try: (): Surface => {
			const emitted = program.getDeclarationEmit([file])
			const texts = Arr.flatMap(Arr.fromIterable(emitted.outputFiles), ([name, output]) =>
				Str.endsWith(".map")(name) ? [] : [output.text]
			)
			return emitted.emitSkipped ||
				Arr.isReadonlyArrayNonEmpty(emitted.diagnostics) ||
				!Arr.isReadonlyArrayNonEmpty(texts)
				? Option.none()
				: Option.some(Arr.join(texts, "\n"))
		},
		catch: refused("the native compiler did not emit the file's declarations")
	})

/** Whether a mutant's surface is its file's own: both stand for their types, and they are the same text. */
const sameSurface = (before: Surface, after: Surface) =>
	Option.isSome(before) && Option.isSome(after) && before.value === after.value

/**
 * The repository's own files that `file` reads in a program, by any import, export or import type it holds, `import
 * type` included, as the compiler resolves it.
 */
const importsOf = (program: Program, file: ts.RootedFilePath): ReadonlyArray<string> =>
	Option.match(Option.fromUndefinedOr(program.getSourceFile(file)), {
		onNone: () => [],
		onSome: (source) =>
			Arr.flatMap(source.imports, (specifier) =>
				ts.isStringLiteral(specifier) || ts.isNoSubstitutionTemplateLiteral(specifier)
					? Option.match(
							Option.fromUndefinedOr(program.getResolvedModuleFromModuleSpecifier(specifier, file)),
							{
								onNone: () => [],
								onSome: (resolved) =>
									isOwn(resolved.resolvedFileName) ? [resolved.resolvedFileName] : []
							}
						)
					: []
			)
	})

/** Each own file's own imports, as read so far: each read in a program where that file held its own text. */
type Imports = ReadonlyMap<string, ReadonlyArray<string>>

/**
 * The files other than `file` whose types read it in `program`, a program that holds a mutant of `file`: those that
 * import it, directly or through others. A file's readers never go through its own imports, so they are the same in a
 * program that holds its mutant as in the unmutated one; every other file holds its own text there, so its imports
 * are read there once and kept (`imports`), and `file`'s are read later, in a program that holds its own text.
 */
const readersIn = (program: Program, file: RealPath, known: Imports) =>
	Effect.try({
		try: () => {
			const imports = new Map(known)
			for (const own of Arr.filter(program.getSourceFileNames(), isOwn)) {
				if (String(own) !== file && !imports.has(own)) {
					imports.set(own, importsOf(program, own))
				}
			}
			const importers = new Map<string, Array<string>>()
			for (const [importer, imported] of imports) {
				for (const one of imported) {
					const already = importers.get(one)
					if (already === undefined) {
						importers.set(one, [importer])
					} else {
						already.push(importer)
					}
				}
			}
			const reached = new Set<string>([file])
			const pending: Array<string> = [file]
			for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
				for (const importer of importers.get(next) ?? []) {
					if (!reached.has(importer)) {
						reached.add(importer)
						pending.push(importer)
					}
				}
			}
			reached.delete(file)
			return { readers: Arr.fromIterable(reached), imports }
		},
		catch: refused("the native compiler did not resolve the program's imports")
	})

/**
 * What the unmutated program says of a file a run mutates: the tsconfig whose program types its mutants (typingOf), its
 * text, its surface and its own errors.
 */
type Unmutated = Readonly<{ config: string; text: string; surface: Surface; errors: Counted }>

/**
 * A session's state: the live snapshot, the package as it is; what the unmutated program said of each file a mutant
 * replaced so far; and each own file's imports read so far, by the tsconfig whose program read them, so a file's
 * readers are those of the program that types it alone.
 */
type Session = Readonly<{
	live: Snapshot
	files: ReadonlyMap<RealPath, Unmutated>
	imports: ReadonlyMap<string, Imports>
}>

/**
 * What a mutant's program finds: type errors in the mutant's own file that the unmutated file does not have, one of them
 * more than a directive left unused (UNUSED_DIRECTIVE), so the mutant is untyped whatever its readers raise (`own`); or
 * the directives its own file leaves unused, none or more (the others' `own`), with type errors in readers its changed
 * surface reaches, which only the unmutated program can tell the mutant's or the package's (`readers`), or with none in
 * its readers (`none`).
 */
type Found =
	| Readonly<{ kind: "own"; errors: Arr.NonEmptyReadonlyArray<Diagnostic> }>
	| Readonly<{
			kind: "readers"
			own: ReadonlyArray<Diagnostic>
			errors: Arr.NonEmptyReadonlyArray<Diagnostic>
	  }>
	| Readonly<{ kind: "none"; own: ReadonlyArray<Diagnostic> }>

/**
 * What a mutant of `file` finds in `program`, the program that holds it: its own file's type errors first, which settle
 * it when one is more than an unused directive; then, when its surface is the unmutated file's, nothing more, since no
 * reader can see it; else its readers' type errors. With them, each own file's imports as read so far.
 */
const foundIn = (program: Program, file: RealPath, unmutated: Unmutated, known: Imports) =>
	Effect.gen(function* () {
		const errors = yield* errorsOf(program, file, [file])
		const added = addedTo(unmutated.errors, typeErrorsIn(errors))
		if (
			Arr.isReadonlyArrayNonEmpty(added) &&
			!Arr.every(added, (error) => error.code === UNUSED_DIRECTIVE)
		) {
			const own: Found = { kind: "own", errors: added }
			return { found: own, imports: known }
		}
		const surface = yield* surfaceOf(program, file)
		if (sameSurface(unmutated.surface, surface)) {
			const none: Found = { kind: "none", own: added }
			return { found: none, imports: known }
		}
		const { readers, imports } = yield* readersIn(program, file, known)
		const readersErrors = yield* errorsOf(program, file, readers)
		const typeErrors = typeErrorsIn(readersErrors)
		const found: Found = Arr.isReadonlyArrayNonEmpty(typeErrors)
			? { kind: "readers", own: added, errors: typeErrors }
			: { kind: "none", own: added }
		return { found, imports }
	})

/**
 * A session over the package whose tsconfig is `config`: the native compiler started for the enclosing scope, the
 * package opened in it, and the session's state, its live snapshot that package as it is.
 */
const sessionOf = (pkg: RealPath, config: string) =>
	Effect.gen(function* () {
		const api = yield* Effect.acquireRelease(
			Effect.try({
				try: () => new API({ cwd: pkg, fs: readOnlyHost }),
				catch: refused("the native compiler did not start")
			}),
			(started) =>
				Effect.sync(() => {
					started.close()
				})
		)
		const live = yield* Effect.try({
			try: () => api.createSnapshot({ openProjects: [config] }),
			catch: refused("the native compiler did not open the package")
		})
		return yield* Effect.acquireRelease(
			SynchronizedRef.make<Session>({ live, files: new Map(), imports: new Map() }),
			(state) =>
				state.pipe(
					SynchronizedRef.get,
					Effect.flatMap((last) =>
						Effect.sync(() => {
							last.live[Symbol.dispose]()
						})
					)
				)
		)
	})

/**
 * The package at `pkg` typed in one native compiler session for the enclosing scope, and the type errors a mutant's
 * program has that the unmutated program does not (TypeDiagnostic), none for a mutant that types as its file's own
 * text does. A mutant with a type error is invalid: no one could commit it, so no property need kill it, and a red trial
 * of it says nothing; one whose only errors are directives it leaves unused is caught by those type tests
 * (mutate/verdict.ts mutantCheckerOf, which reads it through this alone). Each file's mutants are typed in the program
 * that holds it (typingOf): the package's own tsconfig's, else the nearest one's that does, as a package of its own
 * beside the repository's is typed.
 *
 * A mutant is checked in its own file, and in the files whose types read it (readersIn) only when it changes what they
 * read, its file's surface, and its own file raises no error but directives it leaves unused (UNUSED_DIRECTIVE), since
 * a reader's error makes such a mutant untyped as well: a mutant of a function's body that leaves every declaration's
 * type as it was (most of them) costs the check of one file. Nothing is checked that no verdict reads: the first mutant
 * of a file reads the file's errors and surface in the unmutated program, which must find no error in it, and readers'
 * errors under a mutant are read again in the unmutated program, which must find none there either; either finding
 * refuses the run.
 *
 * The compiler starts when the first mutant is checked, so a run that types no mutant never starts it, and it ends
 * with the enclosing scope. The session holds one live snapshot, the package as it is, with every project a file was
 * typed in open. A mutant's check updates it with the mutant's text (an incremental update of that one file), reads
 * what it needs, and updates that back to the file's own text, each snapshot disposed as soon as its successor exists,
 * so the session never holds more than two snapshots however many mutants it checks. A snapshot derived from one
 * unmutated snapshot kept for the session's life instead holds every derivation's program state: a session over
 * grizzle's engine grew its compiler past 19 GB in a few hundred checks.
 */
export const typecheckerOf = Effect.fn("testing.mutate.typecheckerOf")(function* (pkg: RealPath) {
	const path = yield* Path.Path
	const fs = yield* FileSystem.FileSystem
	const config = path.join(pkg, "tsconfig.json")
	const scope = yield* Scope.Scope
	const opened = yield* sessionOf(pkg, config).pipe(Scope.provide(scope), Effect.cached)
	/** The live snapshot updated with `file` holding `text`, and the snapshot it came from disposed. */
	const succeeded = (snapshot: Snapshot, file: RealPath, text: string) =>
		Effect.try({
			try: () => {
				const next = snapshot.update({
					fileSystem: createFileSystemLayer([[file, text]]),
					ensurePrograms: true
				})
				snapshot[Symbol.dispose]()
				return next
			},
			catch: refused("the native compiler did not update the package")
		})
	/**
	 * The type errors what the program of a mutant of `file` found make it bring: its own, or the directives its own
	 * file leaves unused with readers' errors the unmutated program of the tsconfig that types it (`restored`'s,
	 * `typing`) does not have in the same files.
	 */
	const addedOf = (
		found: Found,
		restored: Snapshot,
		file: RealPath,
		typing: string
	): Effect.Effect<ReadonlyArray<Diagnostic>, TypecheckRefused> => {
		switch (found.kind) {
			case "own":
				return Effect.succeed(found.errors)
			case "none":
				return Effect.succeed(found.own)
			case "readers": {
				const files = Arr.dedupe(
					Arr.flatMap(found.errors, (error) =>
						Option.toArray(Option.fromUndefinedOr(error.fileName))
					)
				)
				return Effect.flatMap(programOf(restored, typing), (program) =>
					Effect.map(errorsOf(program, file, files), (before) => [
						...found.own,
						...addedTo(countedOf(before), found.errors)
					])
				)
			}
		}
	}
	/**
	 * What the unmutated program says of `file`, read once in the program that types it (typingOf), with the live
	 * snapshot that holds that program.
	 */
	const unmutatedOf = (
		state: Session,
		file: RealPath
	): Effect.Effect<readonly [Unmutated, Snapshot], TypecheckRefused | Untyped> =>
		Option.match(Option.fromUndefinedOr(state.files.get(file)), {
			onSome: (unmutated) => Effect.succeed([unmutated, state.live] as const),
			onNone: () =>
				Effect.gen(function* () {
					const typing = yield* typingOf(state.live, config, file)
					const program = yield* programOf(typing.live, typing.config)
					const errors = yield* errorsOf(program, file, [file])
					const text = yield* fs
						.readFileString(file)
						.pipe(Effect.mapError(refused(`reading ${file}`)))
					const surface = yield* surfaceOf(program, file)
					const unmutated: Unmutated = {
						config: typing.config,
						text,
						surface,
						errors: countedOf(errors)
					}
					return [unmutated, typing.live] as const
				})
		})
	return (mutated: MutatedFile): Effect.Effect<ReadonlyArray<TypeDiagnostic>, TypecheckRefused> =>
		Effect.flatMap(opened, (session) =>
			SynchronizedRef.modifyEffect(session, (state) =>
				Effect.gen(function* () {
					const [unmutated, live] = yield* unmutatedOf(state, mutated.target)
					const mutant = yield* succeeded(live, mutated.target, mutated.text)
					const typed = yield* programOf(mutant, unmutated.config)
					const { found, imports } = yield* foundIn(
						typed,
						mutated.target,
						unmutated,
						state.imports.get(unmutated.config) ?? new Map()
					)
					const restored = yield* succeeded(mutant, mutated.target, unmutated.text)
					const added = yield* addedOf(found, restored, mutated.target, unmutated.config)
					const next: Session = {
						live: restored,
						files: new Map([...state.files, [mutated.target, unmutated]]),
						imports: new Map([...state.imports, [unmutated.config, imports]])
					}
					return [
						Arr.map(added, (error): TypeDiagnostic => ({
							file: error.fileName ?? mutated.target,
							pos: error.pos,
							code: error.code,
							message: error.text
						})),
						next
					] as const
				})
			).pipe(Effect.catchTag("Untyped", () => Effect.succeed([])))
		)
})
