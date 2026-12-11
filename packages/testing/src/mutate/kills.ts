import {
	Array as Arr,
	Effect,
	type FileSystem,
	Option,
	Order,
	type Path,
	type PlatformError,
	Result,
	type Scope
} from "effect"
import type { KillStale } from "#mutants.ts"
import type { Loading } from "#mutate/checkout.ts"
import type { Images } from "#mutate/image.ts"
import type { MutatedFile, RealPath } from "#mutate/mutated.ts"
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
import type { TypecheckRefused } from "#mutate/typecheck.ts"
import { type Loads, type MutantChecker, mutatedBy, type RedVerdict } from "#mutate/verdict.ts"
import type { Kill, PropertyId } from "#property.ts"
import type { SyntaxUnread } from "#syntax.ts"

/**
 * What a kill's trial decided. Killed: the property's checks went red with the kill applied (Checked), its workers
 * loading the code as the property's needs say (its Loading), and the gate passes it. Survived: every witness passed
 * with it applied, and with it written on disk too where the workers load the code in-process, so no check of the
 * property reaches the bug, which fails the gate. Outside: every witness passed with it applied in-process and its
 * checks went red with it written on disk (`red`, that red): the check runs the file in a process its workers start,
 * which their module hook never reaches, so the property needs Checkout.dir, which fails the gate. Stale: the kill's
 * original no longer stands once in its file, which fails the gate. Unjudged (`red` and `why`, Unjudged): the property
 * goes red with no mutant at all, on the same image and workers (its baseline's red), or its trial went red by its run
 * and not its checks (its own red), so its witnesses going red says nothing about the kill, which fails the gate.
 * Killed by a type test (`red` and `tested`, TypeTested): its trial went red, in process or on disk, and its mutant's
 * only type errors are `@ts-expect-error` directives it leaves unused (the run's MutantChecker), so the repository's own
 * typecheck catches it at every commit and the kill restates those type tests, which passes the gate, the gate naming
 * each directive and saying to delete the kill. Unloaded (`red` and `unloaded`, Unloaded): its trial went red, in
 * process or on disk, and its mutant loads nowhere, since it does not parse or does not type (the run's
 * MutantChecker), so the red is its load's and says nothing of the kill, which fails the gate. Killed, unjudged, killed
 * by a type test and unloaded are a red trial's verdicts (mutate/verdict.ts RedVerdict), as every runner of kill trials
 * states them.
 */
type KillVerdict =
	| RedVerdict<Checked, Red>
	| Readonly<{ kind: "survived" }>
	| Readonly<{ kind: "outside"; red: Checked }>
	| Readonly<{ kind: "stale"; stale: KillStale }>

/** The verdict of a kill no trial tries: stale. */
type Untried = Extract<KillVerdict, Readonly<{ kind: "stale" }>>

/**
 * Why a kill gate judges nothing, its pool's failures (`E`) aside: a worker tree not made, a file not read, or the
 * run's one checker of mutants refusing a red trial's mutant (a native compiler that did not start, a file no tsconfig
 * holds, a text the parser could not read).
 */
type Judgeless<E> = E | TreeFailed | PlatformError.PlatformError | SyntaxUnread | TypecheckRefused

/** One kill of one property, judged. */
export type Judged = Readonly<{ property: PropertyId; kill: Kill; verdict: KillVerdict }>

/**
 * The stages of a kill's judging: its property's baseline, with no mutant; the kill applied; then, when the kill
 * survives on workers that load the code in-process, the kill written on disk, and, when its checks go red there, the
 * baseline on disk.
 */
type KillStage = "baseline" | "kill" | "on disk"

/**
 * The mutant a kill makes of its file in the checkout, or why no trial tries it: stale, its file not there or its
 * original not standing once in it (mutate/verdict.ts mutatedBy, a consumer's own trials' door as well).
 */
const appliedIn = (checkout: RealPath, kill: Kill) =>
	Effect.map(
		mutatedBy(checkout, kill),
		Result.mapError((stale): Untried => ({ kind: "stale", stale }))
	)

/**
 * A red trial's verdict (`red`, in process or on disk) of the mutant `mutated`: killed by a type test when the checker
 * finds its type tests alone catch it, and unloaded when it finds it loads nowhere, whatever the red, which is then
 * those type tests' or its load's; else what `loaded` makes of it, with the checker's word.
 */
const whenLoads = <X>(
	checker: MutantChecker,
	mutated: MutatedFile,
	red: Red,
	loaded: (loads: Loads) => Effect.Effect<KillVerdict, X>
) =>
	Effect.flatMap(checker(mutated), (read) => {
		switch (read.kind) {
			case "loads":
				return loaded(read.loads)
			case "type-tested":
				return Effect.succeed<KillVerdict>({ kind: "type-tested", red, tested: read.tested })
			case "unloaded":
				return Effect.succeed<KillVerdict>({ kind: "unloaded", red, unloaded: read.unloaded })
		}
	})

/**
 * A kill's verdict once its trial went red (`red`) and its mutant loads: killed when its property's checks went red;
 * unjudged, red at its import, when its property's module threw as its workers imported it, whose baseline imported it,
 * so the mutant breaks the work that module does as it loads and no case judged it; and else unjudged, red by its run,
 * for a red its bound, its workers or the machine's load brought about says nothing of the kill.
 */
const judgedRed = (red: Red, loads: Loads): KillVerdict =>
	red.kind === "checked"
		? { kind: "killed", red, loads }
		: { kind: "unjudged", red, why: atImport(red) ? "red at its import" : "red by its run" }

/** Whether a trial went red as its property's module threw while its workers imported it (protocol.ts LostBy `import`). */
const atImport = (red: Red): boolean =>
	red.kind === "unchecked" && red.finding.kind === "lost" && red.finding.by.kind === "import"

/**
 * The kill gate: every kill of every subject applied to its file in the checkout (killApplied), and the subject's
 * witnesses run with it on workers that serve that mutant alone, every kill at once across the pool (trialsOn). A kill
 * passes when the witnesses' checks go red (Checked) and `checker`, the run's one checker of mutants, finds its mutant
 * loads, or when they go red and it finds its mutant's type tests alone catch it, killed by a type test; a surviving,
 * outside, stale, unloaded or unjudged kill fails. A kill whose trial went red, in process or on disk, of a mutant that
 * does not parse or does not type is unloaded: whatever red its trial showed may be its load failing, not a check
 * catching a bug anyone could commit. Only a red trial's mutant is checked, since a survivor fails
 * either way, which keeps the checker's one session off the trials' path. A survivor on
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
	checker: MutantChecker,
	subjects: ReadonlyArray<Subject>
): Effect.Effect<
	ReadonlyArray<Judged>,
	Judgeless<E>,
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
		 * the file in a process the workers start sees it: survived when the witnesses pass there as well, unloaded
		 * when they go red there and its mutant loads nowhere, killed by a type test when they go red there and its
		 * mutant's type tests alone catch it, outside when their checks go red there and they pass on disk with no
		 * mutant, unjudged when they go red on disk with no mutant too, the tree missing what the check reads, and
		 * unjudged when they go red there by their run.
		 */
		const survivedOf = (
			staged: Staged<Judgeless<E>, KillStage>,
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
							return whenLoads(checker, mutated, red, () =>
								red.kind === "checked"
									? Effect.map(staged(baselineOf(subject, "tree")), (baseline): KillVerdict =>
											baseline.kind === "green"
												? { kind: "outside", red }
												: { kind: "unjudged", red: baseline.red, why: "red on disk with no mutant" }
										)
									: Effect.succeed<KillVerdict>({ kind: "unjudged", red, why: "red by its run" })
							)
						}
					)
			}
		}
		const verdicts = yield* judgingsOn<Judgeless<E>, KillStage, KillVerdict>(
			pool,
			run,
			Arr.map(
				tryable,
				({ subject, mutated }): Judging<Judgeless<E>, KillStage, KillVerdict> =>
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
									? whenLoads(checker, mutated, killed.red, (loads) =>
											Effect.succeed(judgedRed(killed.red, loads))
										)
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
