import { Array as Arr, Effect, Option } from "effect"
import type { Gen } from "#gen.ts"
import { floorSeed } from "#random.ts"
import type { Sense } from "#sense.ts"
import { sample } from "#source.ts"

/** A situation a suite must reach: one feature, or an ordered pair of features noted by one case. */
export type Reached<F extends string> = F | readonly [first: F, second: F]

/**
 * A suite's vocabulary of situations, as a closed union of literals: each member a literal, a plain `string` and a
 * pattern (`size ${number}`, `${string} read`) dropped, so naming one is a type error, a misspelt feature never a
 * requirement nothing can meet, and the keys a property notes are a finite set, which ends its rotating stream
 * (rotatingRounds). A record keyed by a literal needs that key, which an object of no keys lacks; one keyed by `string`
 * or a pattern is an index signature, which such an object fills.
 */
export type ClosedVocabulary<F extends string> = F extends string
	? Readonly<Record<string, never>> extends Record<F, true>
		? never
		: F
	: never

/**
 * What a property that samples (explore, batched, interleave, stateful) states beside its spec: nothing when every
 * feature it notes is a literal, and an unsatisfiable `features` field naming the fault when one is a `string` or a
 * pattern, which could note a new key at every case and so never let its rotating stream's bound fall.
 */
export type FiniteVocabulary<F extends string> = [F] extends [ClosedVocabulary<F>]
	? unknown
	: Readonly<{
			features: "a sampled property's features are a closed union of literals, never a string or a pattern"
		}>

/**
 * A search's required situations: one or more, each a feature or an ordered pair. Features are the suite's own model of
 * what matters, so they steer and count, but never constrain what is generated: a feature is a fact about a case worth
 * noticing, never noise such as an id, a count or a piece of SQL text, which would make every case look new.
 */
export type Situations<F extends string> = Arr.NonEmptyReadonlyArray<Reached<F>>

/**
 * The steered phase of an exploration that requires situations: up to `cases` cases grown from the floor's finds by
 * `sense`, on a stream the suite's label fixes, run only while a required situation is unreached. A budget of zero is
 * the floor stream alone.
 */
export type SteeredPhase = Readonly<{ cases: number; sense: Sense }>

/**
 * What an exploration must reach: nothing, or situations together with the steered phase that reaches what the floor
 * stream misses. Only the floor's and the steered phase's cases count, and the suite's label fixes both, so a
 * requirement is met on every run seed or on none. The rotating stream is the run's sample: it finds failures and
 * feeds the residual, and never meets or misses a requirement. A kept case never counts either. A required coverage
 * also names the features whose rate among the independent cases the residual reports (`rated`), none unless a suite
 * rates some (rating).
 */
export type Coverage<F extends string> = Readonly<{ kind: "none" }> | RequiredCoverage<F>

/** A coverage that requires situations, and the features whose rate it reports. */
export type RequiredCoverage<F extends string> = Readonly<{
	kind: "required"
	situations: Situations<F>
	steered: SteeredPhase
	rated: ReadonlyArray<F>
}>

/** What an exhaustion must reach: every case of its space is a witness, so it has no steered phase. */
export type SpaceCoverage<F extends string> =
	| Readonly<{ kind: "none" }>
	| Readonly<{ kind: "required"; situations: Situations<F> }>

/** An exploration's required situations, and the steered phase that reaches what its floor stream misses. */
export const required = <F extends string>(
	situations: Arr.NonEmptyReadonlyArray<Reached<ClosedVocabulary<F>>>,
	steered: SteeredPhase
): RequiredCoverage<F> => ({ kind: "required", situations, steered, rated: [] })

/**
 * A required coverage that also reports, beside the residual, how many independent cases reached each of `features`:
 * what a suite whose oracle may decline to judge a case counts, so a class of cases it stops judging is a rate on
 * screen, never silence.
 */
export const rating = <F extends string>(
	coverage: RequiredCoverage<F>,
	features: Arr.NonEmptyReadonlyArray<ClosedVocabulary<F>>
): RequiredCoverage<F> => ({ ...coverage, rated: features })

/** How many of an exploration's independent cases reached a feature its coverage rates. */
export type Rate = Readonly<{ feature: string; cases: number }>

/** The rates an independent tally gives the features a coverage rates, in their order. */
export const ratesOf = <F extends string>(
	coverage: Coverage<F>,
	tally: Tally<"independent">
): ReadonlyArray<Rate> => {
	switch (coverage.kind) {
		case "none":
			return []
		case "required":
			return Arr.map(coverage.rated, (feature) => ({
				feature,
				cases: tally.counts.get(feature) ?? 0
			}))
	}
}

/** An exhaustion's required situations, judged on every case of its space. */
export const requiredInSpace = <F extends string>(
	situations: Arr.NonEmptyReadonlyArray<Reached<ClosedVocabulary<F>>>
): SpaceCoverage<F> => ({ kind: "required", situations })

/** A search that requires no situation, and so runs no steered phase. */
export const noCoverage: Readonly<{ kind: "none" }> = { kind: "none" }

/** The situations a search requires, in declared order: none under `none`. */
export const situationsOf = <F extends string>(
	coverage: Coverage<F> | SpaceCoverage<F>
): ReadonlyArray<Reached<F>> => {
	switch (coverage.kind) {
		case "none":
			return []
		case "required":
			return coverage.situations
	}
}

const PAIR_SEPARATOR = " → "

/** The tally key of a situation. */
export const keyOf = <F extends string>(reached: Reached<F>): string =>
	typeof reached === "string" ? reached : `${reached[0]}${PAIR_SEPARATOR}${reached[1]}`

/**
 * The phases a suite's label fixes: the floor stream, the steered phase grown from it, and an exhaustion's every case.
 * They are the suite's witnesses: a requirement, a stall and a required kill are judged on these alone, so no such
 * verdict moves with TEST_SEED.
 */
export type WitnessPhase = "floor" | "steered" | "exhaustive"

/**
 * Every phase whose cases are tallied: the witnesses; the rotating stream's independent cases, fresh draws from the
 * run's own stream and the only sample of the generator's distribution, so the only estimate of what is still unseen;
 * and a fuzz run's run-seeded cases, which steer that run and decide nothing.
 */
export type Phase = WitnessPhase | "independent" | "fuzzed"

/** The phases whose tallies steer: what a steered case's Pending and a seed's pick read. */
export type SteeringPhase = Exclude<Phase, "independent">

/**
 * How often each situation was reached by the cases of one phase, and how many of its last cases in a row reached no situation an earlier case of it had not (`sinceNew`): all of them when none
 * reached any.
 */
export type Tally<P extends Phase> = Readonly<{
	phase: P
	cases: number
	counts: ReadonlyMap<string, number>
	sinceNew: number
}>

/**
 * A tally being filled: a passing case adds its notes; `addCases` adds `cases` passing cases at once, a series run
 * elsewhere, from each situation they noted with how many noted it and the place among them of the first that did,
 * from 0, just as adding them one by one would; and `has` says whether a case has reached a situation's key.
 */
export type TallyBuilder<P extends Phase> = Readonly<{
	phase: P
	add: (notes: ReadonlySet<string>) => void
	addCases: (
		cases: number,
		noted: ReadonlyArray<readonly [key: string, count: number, first: number]>
	) => void
	has: (key: string) => boolean
	tally: () => Tally<P>
}>

/** Starts a tally of one phase. */
export const tallyOf = <P extends Phase>(phase: P): TallyBuilder<P> => {
	let cases = 0
	let lastNew = 0
	const counts = new Map<string, number>()
	return {
		phase,
		add: (notes) => {
			cases += 1
			for (const key of notes) {
				const count = counts.get(key) ?? 0
				if (count === 0) {
					lastNew = cases
				}
				counts.set(key, count + 1)
			}
		},
		addCases: (added, noted) => {
			for (const [key, count, first] of noted) {
				const before = counts.get(key) ?? 0
				if (before === 0) {
					lastNew = Math.max(lastNew, cases + first + 1)
				}
				counts.set(key, before + count)
			}
			cases += added
		},
		has: (key) => counts.has(key),
		tally: () => ({ phase, cases, counts: new Map(counts), sinceNew: cases - lastNew })
	}
}

/**
 * The chance that a residual's bound is wrong, whatever the generator's distribution: the bound holds at 95%, the
 * confidence its line prints.
 */
export const RISK_BOUND_MISS = 0.05

/**
 * What a residual says of the chance that the next independent case reaches a situation no case reached: unknown when
 * no independent case ran, or when none noted a situation (a suite that notes no features measures nothing);
 * otherwise Good–Turing's estimate, the situations seen once over the cases, beside an upper bound that holds at 95%
 * (riskBoundOf). The estimate is 0 whenever every situation was seen twice or more, however few the cases, so the bound
 * is what tells a thorough search from a shallow one.
 */
export type Risk =
	| Readonly<{ kind: "unknown"; why: "no-cases" | "nothing-noted" }>
	| Readonly<{ kind: "estimated"; estimate: number; bound: number }>

/**
 * The upper bound on the chance that the next independent case reaches a situation none reached, after `cases`
 * independent cases whose last `sinceNew` in a row reached none an earlier case had not. It holds with probability at
 * least 1 − RISK_BOUND_MISS whatever the generator's distribution, a case's notes being any set of situations. Were
 * that chance above b, it was above b when the run began, since a case that reaches nothing new leaves it as it was;
 * so each case of the run, drawn independently, missed every new situation with chance below 1 − b, and the whole run
 * did with chance below (1 − b)^sinceNew. Spreading RISK_BOUND_MISS over the `cases` lengths the run can have gives
 * b = 1 − (RISK_BOUND_MISS / cases)^(1 / sinceNew). With no such run the bound is 1: nothing is known.
 */
export const riskBoundOf = (cases: number, sinceNew: number): number =>
	sinceNew === 0 ? 1 : 1 - (RISK_BOUND_MISS / cases) ** (1 / sinceNew)

/**
 * The bound a rotating stream runs to (rotatingRounds): it stops at its first case after which riskBoundOf, the bound
 * its residual line prints, is at most this. A stream whose cases note nothing stops at 451 cases, where
 * 1 − (0.05 / 451)^(1 / 451) ≤ 0.02 first holds: the fewest any stream runs, where a stream of one length fixed in
 * advance would take 149 (the rule of three's 3 / 0.02), since riskBoundOf spreads its miss over every length the
 * stream can stop at. The bound is on a situation no case reached, never on a bug inside one a case did: a stream
 * stopped there runs no case past it, so the target is held to the rotating finds a census made.
 *
 * @limitKind measured
 * @owner the testing library's runner (features.ts rotatingRounds)
 * @unit chance that the next independent case reaches a situation no case reached, at 95%
 * @scope one property's rotating stream in one run; every property's stream runs to it
 * @evidence ~/.cache/grizzle/GATE5-logs/census9-test.log, grizzle census 9's run (its residual line for each of 1,440
 *   properties, and its rotating finds), read by ~/.cache/grizzle/TESTRES-audit/audit.mjs into
 *   ~/.cache/grizzle/TESTRES-audit/runs-before-after.tsv: each property's length at a target, its last new case plus
 *   what the bound then needs, computed from its line without a run
 * @observed 2026-11-30 18:32 to 21:18 UTC (census 9), read 2026-12-01
 * @environment cassowary, Ubuntu 26.04 (Linux 7.0.0-1018-aws) on AWS Graviton3, 64 arm64 CPUs, 247 GiB; grizzle
 *   18c86fb2 with the toolchain at 82e8b751, each rotating stream its stated count or the runner's 150
 * @workload every grizzle property, 457,819 rotating cases; its rotating finds at cases 1 (races), 6 (lock-table,
 *   world-model), 56 (page-keys), 63 (agreement #reordered), 67 (generated-pk), 208 (sql audit, whose stream still
 *   reached new situations at case 300) and 587 (check/roundtrip's generatedQueriesRoundTrip, under its stated 800 runs,
 *   its last new situation at case 208 in a passing run)
 * @result at 0.05, 283,360 cases, 397 properties fewer than before, 176 below half, and the roundtrip find past its
 *   length (about 383); at 0.02, 706,768 cases, 141 fewer, 81 below half, the roundtrip find inside its length
 *   (about 680); at 0.01, 1,474,261 cases, 75 fewer, 27 below half
 * @decision 0.02 (grizzle main's ruling, 2026-12-01): its lengths reach every census 9 rotating find, where 0.05's
 *   miss the roundtrip find, at half the cases of 0.01; its 81 properties below half are findings for their owners
 *   (~/.cache/grizzle-release/status/RUNS-BELOW-HALF.md)
 * @revalidate a later census's rotating find at a case past its property's length under this target
 */
export const RISK_TARGET = 0.02

/**
 * How many more independent cases a rotating stream runs before it asks again, after `cases` whose last `sinceNew`
 * reached no situation an earlier case had not: 0 when riskBoundOf(cases, sinceNew) is already at most RISK_TARGET,
 * otherwise the fewest m such that m more cases reaching nothing new bring riskBoundOf(cases + m, sinceNew + m) to it.
 * The bound rises with `cases` and falls with `sinceNew`, so a case that reaches something new, which sets `sinceNew` to
 * 0, leaves every later prefix's bound above what it would have been: no prefix inside those m cases but their last can
 * meet the target. Running exactly them and asking again stops a stream at its first case whose bound meets the target,
 * never before it and never past it. The count always exists: riskBoundOf(cases + m, sinceNew + m) is
 * 1 − exp(−ln((cases + m) / RISK_BOUND_MISS) / (sinceNew + m)), which falls to 0 as m grows.
 */
export const casesToTarget = (cases: number, sinceNew: number): number => {
	let more = 0
	while (riskBoundOf(cases + more, sinceNew + more) > RISK_TARGET) {
		more += 1
	}
	return more
}

/**
 * Runs a rotating stream until its bound meets RISK_TARGET: each round asks casesToTarget of the tally how many cases
 * are still needed at least, and `round(from, count)` runs the stream's cases `from` to `from + count`, each adding to
 * the tally as it passes (its notes one by one, or a series' summary at once), or stops at the first that fails with
 * what it found. Its length is a function of the stream's labels alone, whatever runs a round or summarizes its cases:
 * the first case after which riskBoundOf meets RISK_TARGET (casesToTarget). It ends on every stream whose cases note
 * situations of a finite vocabulary of K keys (a property's features are a closed union, FiniteVocabulary): at most K
 * cases reach something new, each round that ends without one is the last, so at most K + 1 rounds run.
 */
export const rotatingRounds = <A, E, R>(
	tally: TallyBuilder<"independent">,
	round: (from: number, count: number) => Effect.Effect<Option.Option<A>, E, R>
): Effect.Effect<Option.Option<A>, E, R> =>
	Effect.gen(function* () {
		for (;;) {
			const { cases, sinceNew } = tally.tally()
			const count = casesToTarget(cases, sinceNew)
			if (count === 0) {
				return Option.none()
			}
			const found = yield* round(cases, count)
			if (Option.isSome(found)) {
				return found
			}
		}
	})

/**
 * What a suite has not yet seen, from independent cases alone: the risk that the next case reaches a situation no case
 * reached (Risk), how many of the last cases in a row reached none an earlier case had not (`sinceNew`), and `unseen`,
 * Chao1's estimate of how many situations no case reached, none when the risk is unknown. They measure the generator
 * and its features, never the program: a bug can hide inside a situation seen a thousand times, so a low risk says no
 * new situation is coming soon, not that no bug remains.
 */
export type Residual = Readonly<{
	cases: number
	observed: number
	singletons: number
	doubletons: number
	sinceNew: number
	risk: Risk
	unseen: Option.Option<number>
}>

/** The residual of an independent tally. Only an independent tally is accepted: witness, fuzzed and kept cases are not
 * a sample of the generator's distribution. */
export const residualOf = (tally: Tally<"independent">): Residual => {
	const counts = Arr.fromIterable(tally.counts.values())
	const singletons = Arr.filter(counts, (count) => count === 1).length
	const doubletons = Arr.filter(counts, (count) => count === 2).length
	const risk: Risk =
		tally.cases === 0
			? { kind: "unknown", why: "no-cases" }
			: counts.length === 0
				? { kind: "unknown", why: "nothing-noted" }
				: {
						kind: "estimated",
						estimate: singletons / tally.cases,
						bound: riskBoundOf(tally.cases, tally.sinceNew)
					}
	return {
		cases: tally.cases,
		observed: counts.length,
		singletons,
		doubletons,
		sinceNew: tally.sinceNew,
		risk,
		unseen:
			risk.kind === "unknown"
				? Option.none()
				: Option.some(
						doubletons > 0
							? (singletons * singletons) / (2 * doubletons)
							: (singletons * (singletons - 1)) / 2
					)
	}
}

/** Whether no case of these tallies reached a situation. */
const unreachedIn = <F extends string>(
	tallies: ReadonlyArray<Tally<Phase>>,
	situation: Reached<F>
): boolean => Arr.every(tallies, (tally) => !tally.counts.has(keyOf(situation)))

/**
 * The places among a search's required situations of those no case of these steering tallies reached, ascending: what
 * a window's Pending snapshots. Kept cases never count: a kept case can hide a generator that stopped drawing a
 * situation, which is exactly what a requirement exists to catch.
 */
export const pendingOf = <F extends string>(
	situations: ReadonlyArray<Reached<F>>,
	steering: ReadonlyArray<Tally<SteeringPhase>>
): ReadonlyArray<number> =>
	Arr.flatMap(situations, (situation, place) => (unreachedIn(steering, situation) ? [place] : []))

/**
 * The places among a search's required situations, given by their keys in the order it declares them (`keysOf`), that
 * no case of the settled tallies nor of a tally still being filled has reached, ascending: what `pendingOf` answers of
 * those tallies, the filling one read in place, so a search that asks before every case neither copies the tally nor
 * spells a situation's key again to ask.
 */
export const pendingIn = (
	requiredKeys: ReadonlyArray<string>,
	settled: ReadonlyArray<Tally<SteeringPhase>>,
	filling: TallyBuilder<SteeringPhase>
): ReadonlyArray<number> =>
	Arr.flatMap(requiredKeys, (key, place) =>
		filling.has(key) || Arr.some(settled, (tally) => tally.counts.has(key)) ? [] : [place]
	)

/** The keys of a search's required situations, in the order it declares them. */
export const keysOf = <F extends string>(
	situations: ReadonlyArray<Reached<F>>
): ReadonlyArray<string> => Arr.map(situations, keyOf)

/**
 * The keys of the required situations no witness reached, in declared order: the coverage verdict. It takes witness
 * tallies alone, so no independent case can enter it, and the verdict is the same on every run seed.
 */
export const unreachedOf = <F extends string>(
	situations: Situations<F>,
	witnessed: ReadonlyArray<Tally<WitnessPhase>>
): ReadonlyArray<string> =>
	Arr.flatMap(situations, (situation) =>
		unreachedIn(witnessed, situation) ? [keyOf(situation)] : []
	)

/**
 * The pending places in turn order of the case `offset` turns after the one that follows `after`, of the required
 * situations pending when its window began (their places ascending, as pendingOf gives them): its aim is the
 * `offset`-th pending place after `after`, wrapping, and the rest follow it, ascending and wrapping. A pure function of
 * its arguments, so a stream that runs cases at once gives each its turn before any runs.
 */
export const turnOf = (
	pending: ReadonlyArray<number>,
	after: number,
	offset: number
): ReadonlyArray<number> => {
	const first = Option.getOrElse(
		Arr.findFirstIndex(pending, (place) => place > after),
		() => 0
	)
	return Arr.map(pending, (_, i) => Arr.getUnsafe(pending, (first + offset + i) % pending.length))
}

/**
 * Whose turn each case of a stream's steering windows is (turnOf): the window's i-th case aims at the i-th pending place
 * after the one the stream last aimed at, wrapping, so a window's cases aim at distinct pending requirements while it
 * holds no more cases than there are, and a requirement still pending gets a turn within ⌈pending / window⌉ windows of
 * its stream, whatever the window's size. A stream's turns begin before its first requirement, so its first window's
 * i-th case aims at the i-th pending one.
 */
export type Turns = Readonly<{
	window: (
		pending: ReadonlyArray<number>,
		cases: number
	) => (offset: number) => ReadonlyArray<number>
}>

/** The turns of one stream, none taken yet. */
export const turnsOf = (): Turns => {
	let last = -1
	return {
		window: (pending, cases) => {
			const after = last
			if (cases > 0) {
				last = Option.getOrElse(Arr.head(turnOf(pending, after, cases - 1)), () => after)
			}
			return (offset) => turnOf(pending, after, offset)
		}
	}
}

/**
 * What a steered case's generator may read (explore.ts Steered), of the required situations no case of the steering
 * tallies had reached when its window began: whether a situation is among them; whether a feature is named by one of
 * them, alone or in a pair; and whether a situation is the one this case's turn aims at (Turns), true of exactly one
 * pending situation while any is pending. A suite that aims a case at what is pending aims it at its turn's situation
 * (`aimed`, as explore.ts `aimed` does), so the cases of one window aim at distinct requirements and none waits behind
 * another the suite cannot reach. Each takes a situation
 * and answers, so a case of a suite's features is a case of any narrower feature set, as `note` and `pair` already make
 * it. A situation the suite does not require is never pending. A replay token records exactly this, by the places of
 * the pending requirements in turn order, so a replayed case steers as its case did.
 */
export type Pending<F extends string> = Readonly<{
	has: (situation: Reached<F>) => boolean
	names: (feature: F) => boolean
	aimed: (situation: Reached<F>) => boolean
}>

/** The pending requirements at these places among a search's required situations, in turn order, the first aimed. */
export const pendingAt = <F extends string>(
	situations: ReadonlyArray<Reached<F>>,
	places: ReadonlyArray<number>
): Pending<F> => {
	const pending = Arr.map(places, (place) => Arr.getUnsafe(situations, place))
	const keys = new Set(Arr.map(pending, keyOf))
	const named = new Set(
		Arr.flatMap(pending, (situation): ReadonlyArray<F> =>
			typeof situation === "string" ? [situation] : situation
		)
	)
	const aim = Option.map(Arr.head(pending), keyOf)
	return {
		has: (situation) => keys.has(keyOf(situation)),
		names: (feature) => named.has(feature),
		aimed: (situation) => Option.contains(aim, keyOf(situation))
	}
}

/**
 * A population a suite draws ahead of time on its label's floor stream, and the tally of what it reached: the witness
 * an ahead-of-time suite (a type batch) judges its requirements on with `unreachedOf`. The label fixes the population,
 * so its verdict is the same on every run seed.
 */
export const floorPopulation = <A, F extends string>(
	label: string,
	generator: Gen<A>,
	count: number,
	reached: (value: A) => Iterable<Reached<F>>
): Readonly<{ values: ReadonlyArray<A>; tally: Tally<"floor"> }> => {
	const values = sample(generator, floorSeed(label), count)
	const tally = tallyOf("floor")
	for (const value of values) {
		const keys = new Set<string>()
		for (const situation of reached(value)) {
			keys.add(keyOf(situation))
		}
		tally.add(keys)
	}
	return { values, tally: tally.tally() }
}
