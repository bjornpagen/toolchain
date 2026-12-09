import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Order,
	Path,
	type PlatformError,
	Result,
	type Scope
} from "effect"
import { killApplied, killMissing, type KillStale } from "#mutants.ts"
import type { Loading } from "#mutate/checkout.ts"
import type { Images } from "#mutate/image.ts"
import { type MutatedFile, type RealPath, realPathOf } from "#mutate/mutated.ts"
import type { MutantPool } from "#mutate/pool.ts"
import {
	type Judging,
	judgingsOn,
	type Red,
	type Stage,
	type Staged,
	type Subject,
	type Trial,
	type TrialVerdict,
	trialsOn,
	type WitnessRun
} from "#mutate/schedule.ts"
import type { TreeFailed } from "#mutate/tree.ts"
import { type RedVerdict, verdictOfRed } from "#mutate/verdict.ts"
import type { Kill, PropertyId } from "#property.ts"
import { findingLines, headlineOf } from "#runner/report.ts"

/**
 * What a kill's trial decided. Killed: the property's witnesses went red with the kill applied, its workers loading the
 * code as the property's needs say (its Loading), and the gate passes it. Survived: every witness passed with it
 * applied, and with it written on disk too where the workers load the code in-process, so no check of the property
 * reaches the bug, which fails the gate. Outside: every witness passed with it applied in-process and went red with it
 * written on disk (`red`, that red): the check runs the file in a process its workers start, which their module hook
 * never reaches, so the property needs Checkout.dir, which fails the gate. Stale: the kill's original no longer stands
 * once in its file, which fails the gate. Unjudged: the property goes red with no mutant at all, on the same image and
 * workers (`red`, its baseline's, and `why`, Unjudged), so its witnesses going red with the kill applied says nothing
 * about the kill, which fails the gate. Killed and unjudged are a red trial's verdicts (mutate/verdict.ts RedVerdict),
 * as every runner of kill trials states them.
 */
type KillVerdict =
	| RedVerdict<Red>
	| Readonly<{ kind: "survived" }>
	| Readonly<{ kind: "outside"; red: Red }>
	| Readonly<{ kind: "stale"; stale: KillStale }>

/** One kill of one property, judged. */
export type Judged = Readonly<{ property: PropertyId; kill: Kill; verdict: KillVerdict }>

/**
 * The stages of a kill's judging: its property's baseline, with no mutant; the kill applied; then, when the pool ended
 * the kill's worker past its bound, the baseline again; or, when the kill survives on workers that load the code
 * in-process, the kill written on disk, and, when that goes red, the baseline on disk.
 */
type KillStage = "baseline" | "kill" | "on disk"

/** The mutant a kill makes of its file in the checkout, with the file's own text; a file not there is stale. */
const appliedIn = (checkout: RealPath, kill: Kill) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		const target = yield* realPathOf(path.join(checkout, kill.file))
		const own = yield* fs.readFileString(target)
		return { target, own }
	}).pipe(
		Effect.option,
		Effect.map((read): Result.Result<MutatedFile, KillStale> =>
			Option.match(read, {
				onNone: () => Result.fail(killMissing(kill)),
				onSome: ({ target, own }) =>
					Result.map(killApplied(kill, own), (text) => ({ target, text }))
			})
		)
	)

/**
 * Whether a red is the pool's ending its worker past its bound (protocol.ts LostBy), which the machine's load can bring
 * about as well as a mutant, and no other red.
 */
const overran = (red: Red): boolean =>
	red.kind === "found" && red.finding.kind === "lost" && red.finding.by.kind === "bound"

/** A trial's red, none when it passed. */
const redOfTrial = (verdict: TrialVerdict<KillStage>): Option.Option<Red> =>
	verdict.kind === "red" ? Option.some(verdict.red) : Option.none()

/**
 * What turned a property red, on one line: the runner's own report of its witnesses' finding (runner/report.ts), its
 * headline and each line below it, so an unopened need names the need and why it failed and a hung case its token.
 */
export const redText = (red: Red): string =>
	red.kind === "unstarted"
		? `its workers would not start: ${red.message}`
		: Arr.join([headlineOf(red.finding), ...findingLines(red.finding)], "; ")

/**
 * The kill gate: every kill of every subject applied to its file in the checkout (killApplied), and the subject's
 * witnesses run with it on workers that serve that mutant alone, every kill at once across the pool (trialsOn). A kill
 * passes when the witnesses go red; a surviving, outside or stale kill fails. A survivor on workers that load the code
 * in-process is tried again with the kill written on disk, on fresh workers of its tree, to say whether a check that
 * runs the file in a process its workers start would catch it (survivedOf). First, each subject's baseline runs
 * its witnesses on its image with no mutant: a subject red there has every kill unjudged, and none of its kills is
 * tried. A kill whose witnesses go red only because the pool ended their worker past its bound (protocol.ts LostBy) has
 * its subject's baseline run again at once, on a lease as wide under the same bound (the mutator's leases bound each
 * case by its own deadline, runner/pool.ts Bounding): red there too, the overrun is the machine's load and the kill is
 * unjudged; green, it is the mutant's, and the kill is killed. The verdicts are in the subjects' and their kills'
 * order, and the same on every run seed: only witnesses run.
 */
export const killsOf = <E>(
	pool: MutantPool<E>,
	run: WitnessRun,
	checkout: RealPath,
	images: Images,
	subjects: ReadonlyArray<Subject>
): Effect.Effect<
	ReadonlyArray<Judged>,
	E | TreeFailed | PlatformError.PlatformError,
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
		 * when they go red there and pass on disk with no mutant, and unjudged when they go red on disk with no mutant
		 * too, the tree missing what the check reads.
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
							properties: [subject],
							label: "on disk"
						}),
						(onDisk) =>
							onDisk.kind === "green"
								? Effect.succeed<KillVerdict>({ kind: "survived" })
								: Effect.map(staged(baselineOf(subject, "tree")), (baseline): KillVerdict =>
										baseline.kind === "green"
											? { kind: "outside", red: onDisk.red }
											: { kind: "unjudged", red: baseline.red, why: "red on disk with no mutant" }
									)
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
								properties: [subject],
								label: "kill"
							}),
							(killed) =>
								killed.kind === "red"
									? verdictOfRed(
											killed.red,
											overran(killed.red),
											Effect.map(staged(baselineOf(subject, subject.loading)), redOfTrial)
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
		const stale = Arr.flatMap(applied, ({ at, subject, kill, mutant }) =>
			Result.isFailure(mutant)
				? [
						[
							at,
							{ property: subject.id, kill, verdict: { kind: "stale", stale: mutant.failure } }
						] as const
					]
				: []
		)
		return Arr.map(
			Arr.sort(
				[...tried, ...stale],
				Order.mapInput(Order.Number, ([at]: readonly [number, Judged]) => at)
			),
			([, judged]) => judged
		)
	})
