import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Order,
	Path,
	type PlatformError,
	Result,
	type Scope,
	String as Str
} from "effect"
import { killApplied, killMissing, type KillStale } from "#mutants.ts"
import type { Loading } from "#mutate/checkout.ts"
import type { Images } from "#mutate/image.ts"
import { type MutatedFile, type RealPath, realPathOf } from "#mutate/mutated.ts"
import type { MutantPool } from "#mutate/pool.ts"
import {
	type Checked,
	type Judging,
	judgingsOn,
	type Red,
	type Stage,
	type Staged,
	type Subject,
	type Trial,
	trialsOn,
	type WitnessRun
} from "#mutate/schedule.ts"
import type { TreeFailed } from "#mutate/tree.ts"
import type { RedVerdict } from "#mutate/verdict.ts"
import type { Kill, PropertyId } from "#property.ts"
import { type SyntaxDiagnostic, syntaxDiagnosticsOf, type SyntaxUnread } from "#syntax.ts"

/**
 * What a kill's trial decided. Killed: the property's checks went red with the kill applied (Checked), its workers
 * loading the code as the property's needs say (its Loading), and the gate passes it. Survived: every witness passed
 * with it applied, and with it written on disk too where the workers load the code in-process, so no check of the
 * property reaches the bug, which fails the gate. Outside: every witness passed with it applied in-process and its
 * checks went red with it written on disk (`red`, that red): the check runs the file in a process its workers start,
 * which their module hook never reaches, so the property needs Checkout.dir, which fails the gate. Stale: the kill's
 * original no longer stands once in its file, which fails the gate. Unparsed (`errors`, TypeScript's, in its order):
 * the kill's mutant of a module brings syntax errors its file's own text does not (unparsedOf), so no process loads it
 * and it is no defect anyone could commit; it is never tried, which fails the gate. Unjudged (`red` and `why`, Unjudged): the property
 * goes red with no mutant at all, on the same image and workers (its baseline's red), or its trial went red by its run
 * and not its checks (its own red), so its witnesses going red says nothing about the kill, which fails the gate.
 * Killed and unjudged are a red trial's verdicts (mutate/verdict.ts RedVerdict), as every runner of kill trials states
 * them.
 */
type KillVerdict =
	| RedVerdict<Checked, Red>
	| Readonly<{ kind: "survived" }>
	| Readonly<{ kind: "outside"; red: Checked }>
	| Readonly<{ kind: "stale"; stale: KillStale }>
	| Readonly<{ kind: "unparsed"; errors: Arr.NonEmptyReadonlyArray<SyntaxDiagnostic> }>

/** The verdict of a kill no trial tries: stale, or unparsed. */
type Untried = Extract<KillVerdict, Readonly<{ kind: "stale" | "unparsed" }>>

/** One kill of one property, judged. */
export type Judged = Readonly<{ property: PropertyId; kill: Kill; verdict: KillVerdict }>

/**
 * The stages of a kill's judging: its property's baseline, with no mutant; the kill applied; then, when the kill
 * survives on workers that load the code in-process, the kill written on disk, and, when its checks go red there, the
 * baseline on disk.
 */
type KillStage = "baseline" | "kill" | "on disk"

/** The extensions of a module: a file Node loads as JavaScript or TypeScript, and a .d.ts, which TypeScript reads as one. */
const MODULE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const

/**
 * The syntax errors TypeScript's parser finds in `text`, the mutant of `target` whose own text is `own`, that make it a
 * module no process loads: every one, where `target` is a module and the parser finds none in `own`; none where it
 * finds one in `own` too (a module the repository reads as text and loads nowhere, whose mutant its trial judges), or
 * where `target` is no module (a script, a query, a document, which the parser does not read). A trial of a mutant that
 * does not parse goes red wherever it loads it, and where the load is a check's own (a child process the check starts,
 * a check of the whole run, a need whose open imports it, a dynamic import) its failing is the check's red, which read
 * as killed (N-CLIGEN-EMIT and N-THEORY, 2026-12-09); a worker's own load failing is a red by its run, unjudged.
 */
const unparsedOf = (target: RealPath, own: string, text: string) =>
	Arr.some(MODULE_EXTENSIONS, (extension) => Str.endsWith(extension)(target))
		? Effect.flatMap(syntaxDiagnosticsOf(target, text), (errors) =>
				Arr.isReadonlyArrayNonEmpty(errors)
					? Effect.map(syntaxDiagnosticsOf(target, own), (owned) =>
							Arr.isReadonlyArrayNonEmpty(owned) ? Option.none() : Option.some(errors)
						)
					: Effect.succeedNone
			)
		: Effect.succeedNone

/**
 * The mutant a kill makes of its file in the checkout, with the file's own text, or why no trial tries it: stale, its
 * file not there or its original not standing once in it, or unparsed (unparsedOf).
 */
const appliedIn = (checkout: RealPath, kill: Kill) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		const target = yield* realPathOf(path.join(checkout, kill.file))
		const own = yield* fs.readFileString(target)
		return { target, own }
	}).pipe(
		Effect.option,
		Effect.flatMap((read): Effect.Effect<Result.Result<MutatedFile, Untried>, SyntaxUnread> =>
			Option.match(read, {
				onNone: () => Effect.succeed(Result.fail({ kind: "stale", stale: killMissing(kill) })),
				onSome: ({ target, own }) =>
					Result.match(killApplied(kill, own), {
						onFailure: (stale) => Effect.succeed(Result.fail({ kind: "stale", stale })),
						onSuccess: (text) =>
							Effect.map(
								unparsedOf(target, own, text),
								Option.match({
									onNone: () => Result.succeed({ target, text }),
									onSome: (errors) => Result.fail({ kind: "unparsed", errors })
								})
							)
					})
			})
		)
	)

/**
 * A kill's verdict once its trial went red (`red`): killed when its property's checks went red, and else unjudged, red
 * by its run, for a red its bound, its workers or the machine's load brought about says nothing of the kill.
 */
const judgedRed = (red: Red): KillVerdict =>
	red.kind === "checked"
		? { kind: "killed", red }
		: { kind: "unjudged", red, why: "red by its run" }

/**
 * The kill gate: every kill of every subject applied to its file in the checkout (killApplied), and the subject's
 * witnesses run with it on workers that serve that mutant alone, every kill at once across the pool (trialsOn). A kill
 * passes when the witnesses' checks go red (Checked); a surviving, outside, stale, unparsed or unjudged kill fails. A kill
 * whose mutant of a module does not parse (unparsedOf) is never tried: whatever red its trial showed would be its
 * module's load failing, not a check catching a bug anyone could commit. A survivor on
 * workers that load the code in-process is tried again with the kill written on disk, on fresh workers of its tree, to
 * say whether a check that runs the file in a process its workers start would catch it (survivedOf). First, each
 * subject's baseline runs its witnesses on its image with no mutant: a subject red there has every kill unjudged, and
 * none of its kills is tried. A kill whose witnesses go red by their run and not their checks (the pool ended their
 * worker past its bound, protocol.ts LostBy, or it died) is unjudged, red by its run, and reported so: the machine's
 * load ends a trial as well as a mutant, and no baseline run after it tells the two apart. A need that does not open
 * under a kill is its checks' red: the baseline opened it on the run (mutate/schedule.ts Runs).
 * The verdicts are in the subjects' and their kills' order, and the same on every run seed: only witnesses run.
 */
export const killsOf = <E>(
	pool: MutantPool<E>,
	run: WitnessRun,
	checkout: RealPath,
	images: Images,
	subjects: ReadonlyArray<Subject>
): Effect.Effect<
	ReadonlyArray<Judged>,
	E | TreeFailed | PlatformError.PlatformError | SyntaxUnread,
	FileSystem.FileSystem | Path.Path | Scope.Scope
> =>
	Effect.gen(function* () {
		const kills = Arr.flatMap(subjects, (subject) =>
			Arr.map(subject.property.kills, (kill) => ({ subject, kill }))
		)
		const applied = yield* Effect.forEach(
			kills,
			({ subject, kill }, at) =>
				Effect.map(appliedIn(checkout, kill), (mutant) => ({ at, subject, kill, mutant })),
			{ concurrency: "unbounded" }
		)
		const live = Arr.flatMap(applied, ({ at, subject, kill, mutant }) =>
			Result.isSuccess(mutant) ? [{ at, subject, kill, mutated: mutant.success }] : []
		)
		const judging: ReadonlyArray<Subject> = [
			...new Map(Arr.map(live, ({ subject }) => [subject.id, subject] as const)).values()
		]
		const baselineOf = (subject: Subject, loading: Loading): Stage<TreeFailed, KillStage> => ({
			image: images.open(loading, Option.none()),
			runs: "control",
			properties: [subject],
			label: "baseline"
		})
		const baselines = yield* trialsOn<E | TreeFailed, KillStage>(
			pool,
			run,
			Arr.map(judging, (subject): Trial<TreeFailed, KillStage> => [
				baselineOf(subject, subject.loading)
			]),
			"spread"
		)
		const baselineRed: ReadonlyMap<PropertyId, Red> = new Map(
			Arr.flatMap(baselines, (baseline) =>
				baseline.kind === "red" ? [[baseline.property, baseline.red] as const] : []
			)
		)
		const [tryable, unjudged] = Arr.partition(live, (one) => {
			const red = baselineRed.get(one.subject.id)
			return red === undefined ? Result.succeed(one) : Result.fail({ ...one, red })
		})
		/**
		 * A kill its witnesses survived as its workers load the code: survived where they load it from a tree, the
		 * mutant written on disk; where they load it in-process, the kill written on disk too, so a check that runs
		 * the file in a process the workers start sees it: survived when the witnesses pass there as well, outside
		 * when their checks go red there and they pass on disk with no mutant, unjudged when they go red on disk with
		 * no mutant too, the tree missing what the check reads, and unjudged when they go red there by their run.
		 */
		const survivedOf = (
			staged: Staged<E | TreeFailed, KillStage>,
			subject: Subject,
			mutated: MutatedFile
		) => {
			switch (subject.loading) {
				case "tree":
					return Effect.succeed<KillVerdict>({ kind: "survived" })
				case "in-process":
					return Effect.flatMap(
						staged({
							image: images.open("tree", Option.some(mutated)),
							runs: "trial",
							properties: [subject],
							label: "on disk"
						}),
						(onDisk) => {
							if (onDisk.kind === "green") {
								return Effect.succeed<KillVerdict>({ kind: "survived" })
							}
							const { red } = onDisk
							return red.kind === "checked"
								? Effect.map(staged(baselineOf(subject, "tree")), (baseline): KillVerdict =>
										baseline.kind === "green"
											? { kind: "outside", red }
											: { kind: "unjudged", red: baseline.red, why: "red on disk with no mutant" }
									)
								: Effect.succeed<KillVerdict>({ kind: "unjudged", red, why: "red by its run" })
						}
					)
			}
		}
		const verdicts = yield* judgingsOn<E | TreeFailed, KillStage, KillVerdict>(
			pool,
			run,
			Arr.map(
				tryable,
				({ subject, mutated }): Judging<E | TreeFailed, KillStage, KillVerdict> =>
					(staged) =>
						Effect.flatMap(
							staged({
								image: images.open(subject.loading, Option.some(mutated)),
								runs: "trial",
								properties: [subject],
								label: "kill"
							}),
							(killed) =>
								killed.kind === "red"
									? Effect.succeed(judgedRed(killed.red))
									: survivedOf(staged, subject, mutated)
						)
			),
			"spread"
		)
		const tried = [
			...Arr.map(
				Arr.zip(tryable, verdicts),
				([{ at, subject, kill }, verdict]) => [at, { property: subject.id, kill, verdict }] as const
			),
			...Arr.map(
				unjudged,
				({ at, subject, kill, red }) =>
					[
						at,
						{
							property: subject.id,
							kill,
							verdict: { kind: "unjudged", red, why: "red with no mutant" }
						}
					] as const
			)
		]
		const untried = Arr.flatMap(applied, ({ at, subject, kill, mutant }) =>
			Result.isFailure(mutant)
				? [[at, { property: subject.id, kill, verdict: mutant.failure }] as const]
				: []
		)
		return Arr.map(
			Arr.sort(
				[...tried, ...untried],
				Order.mapInput(Order.Number, ([at]: readonly [number, Judged]) => at)
			),
			([, judged]) => judged
		)
	})
