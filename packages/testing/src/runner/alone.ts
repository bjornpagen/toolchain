import { Array as Arr, Console, Effect, Option, Ref } from "effect"
import type { Property } from "#property.ts"
import { runnerLimits } from "#runner/limits.ts"
import { type PoolFailed, type PoolSpec, placesOf, poolOf } from "#runner/pool.ts"
import {
	type Finding,
	type Replayable,
	type SearchRun,
	unwritten,
	type Verdict
} from "#runner/protocol.ts"
import { bestSoFarLineOf } from "#runner/report.ts"
import { widthOf } from "#workers.ts"

/**
 * A failure's replay token, judged alone before a run prints it: a run names a token as a failure's replay only once the
 * case it names, run alone in a fresh process, fails as the failure did, which is what a person who replays it sees. A
 * case whose actions follow anything besides its tape (what an earlier case left in its worker, a clock, the timing of a
 * world it drives) can fail in a run and pass replayed, and a shrink takes each smaller failing case it meets, so the
 * token it reaches may name a case that never fails alone. The run prints that as the failure's verdict (protocol.ts
 * Finding unreproduced), with the smallest case its shrink held that does fail alone, never a token that replays as a
 * pass.
 */

/** The token a finding names as its replay: a failed or hung case's, and a misused or lost one's where its Witness is one. */
const replayOf = (
	finding: Finding
): Option.Option<Readonly<{ finding: Replayable; token: string }>> => {
	switch (finding.kind) {
		case "falsified":
		case "hung":
			return Option.some({ finding, token: finding.token })
		case "misused":
		case "lost":
			return finding.witness.kind === "token"
				? Option.some({ finding, token: finding.witness.token })
				: Option.none()
		case "rejected":
		case "unopened":
		case "unreached":
		case "stale":
		case "uncountable":
		case "unreproduced":
			return Option.none()
	}
}

/** Whether a token's replay alone failed as its finding did: a finding of its kind, a failed case failing, a hung one hanging. */
const failsSo = (finding: Replayable, alone: Verdict): boolean =>
	alone.kind === "failed" && alone.finding.kind === finding.kind

/**
 * A search's verdict as a run prints it. A finding whose replay token, judged alone (`alone`), fails as the finding did
 * stands as its search reported it; one whose token does not is unreproduced: its token, what the token did alone, and
 * the closest case its shrink held (`held`, the tokens it wrote as it held them, protocol.ts SearchRun bestSoFar, its
 * finding's own last) that fails so alone, each judged alone from the last before the finding's back to the case as
 * drawn, the first that fails so; none when none does. Every other verdict is as it was, and judges nothing.
 */
export const judgedAlone = <E, R>(
	verdict: Verdict,
	held: ReadonlyArray<string>,
	alone: (token: string) => Effect.Effect<Verdict, E, R>
): Effect.Effect<Verdict, E, R> =>
	Effect.gen(function* () {
		const named = verdict.kind === "failed" ? replayOf(verdict.finding) : Option.none()
		if (Option.isNone(named)) {
			return verdict
		}
		const { finding, token } = named.value
		const judged = yield* alone(token)
		if (failsSo(finding, judged)) {
			return verdict
		}
		const closest = yield* Effect.findFirst(
			Arr.reverse(Arr.filter(held, (earlier) => earlier !== token)),
			(earlier) => Effect.map(alone(earlier), (again) => failsSo(finding, again))
		)
		return {
			kind: "failed",
			finding: { kind: "unreproduced", finding, token, alone: judged, closest }
		} as const
	})

/**
 * How a run judges a token alone in a fresh process: the case it names, run on a pool of one worker forked for it beside
 * the run's own, from the run's spec (its kind `kind` of worker, environment and run needs' values), as `toolchain-test
 * replay` runs it
 * (runner/run.ts replayToken), the pool closed once it answers.
 */
const aloneOn =
	<K extends string>(spec: Omit<PoolSpec<K>, "places">, kind: K, property: Property, id: string) =>
	(token: string): Effect.Effect<Verdict, PoolFailed> =>
		poolOf({ ...spec, places: placesOf(widthOf(1)) }).pipe(
			Effect.flatMap((pool) =>
				property.replay(
					{
						id,
						seed: 0,
						limits: runnerLimits,
						evaluator: pool.evaluatorOf(kind),
						reach: "full",
						bestSoFar: unwritten
					},
					token
				)
			),
			Effect.scoped
		)

/**
 * A property's search as a run reports it, a run's (runner/run.ts runPackage) and a fuzz round's (runner/fuzz.ts) alike:
 * run as `run` says, printing each case its shrink holds as the smallest so far as it holds it (report.ts
 * bestSoFarLineOf) and holding its token, then `ended` (a run's pool told the search ended, runner/pool.ts Pool
 * retire), then its verdict judged alone (judgedAlone) over the tokens it held, each on a worker of kind `kind`
 * forked from `spec` (aloneOn): the verdict and what `ended` gave.
 */
export const searchedAlone = <A, E, R, K extends string>(
	property: Property,
	run: Omit<SearchRun, "bestSoFar">,
	spec: Omit<PoolSpec<K>, "places">,
	kind: K,
	ended: Effect.Effect<A, E, R>
): Effect.Effect<readonly [verdict: Verdict, ended: A], E | PoolFailed, R> =>
	Effect.gen(function* () {
		const held = yield* Ref.make<ReadonlyArray<string>>([])
		const searched = yield* property.search({
			...run,
			bestSoFar: (token) =>
				held.pipe(
					Ref.update(Arr.append(token)),
					Effect.andThen(Console.log(bestSoFarLineOf(run.id, token)))
				)
		})
		const after = yield* ended
		const tokens = yield* Ref.get(held)
		const verdict = yield* judgedAlone(searched, tokens, aloneOn(spec, kind, property, run.id))
		return [verdict, after] as const
	})
