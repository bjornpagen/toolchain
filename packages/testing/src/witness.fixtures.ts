import { Array as Arr, Duration, Effect, Formatter } from "effect"
import { drawn, type Exhaustion, type Exploration } from "#explore.ts"
import {
	type Coverage,
	noCoverage,
	required,
	requiredInSpace,
	residualOf,
	tallyOf,
	unreachedOf
} from "#features.ts"
import { aimed, finite, type Gen, int, recorded } from "#gen.ts"
import { agree, exact } from "#oracle.ts"
import { property } from "#property.ts"
import { caseSeed, floorSeed, fuzzSeed, rotatingSeed, steeredSeed } from "#random.ts"
import { type BootMillis, type Helper, Overrun, overrunText } from "#runner/work.ts"
import { notesOnly } from "#sense.ts"
import { boundedShrink } from "#shrink.ts"
import { sample } from "#source.ts"
import type { RunWire } from "#vitest/run.ts"

/**
 * The type tier of the witness verdict, checked by the package's typecheck: each `accepted` entry compiles, and each
 * `refused` entry is a type error its directive names, so a change that lets a case the run's seed drew decide a
 * verdict, or a witness phase draw from the run's seed, fails here before any test runs; and a hang or a loss spelled by
 * anything but a judge of the work (runner/work.ts Overrun), so a race against the live clock cannot be reported as one,
 * or a stall that measured progress, a window that showed it being no stall; a bare number taken for a moment on the
 * boot clock (runner/work.ts BootMillis), and a helper whose start is no instant on the boot clock (runner/work.ts
 * Helper), so a pid reused cannot read as the helper; an oracle of one side (oracle.ts Sides), which compares
 * nothing and so could never fail; and a space declared finite (gen.ts FiniteSpace) taken by a sampled search or as a
 * generator, an exhaustion's space sampled where its every case runs once.
 */
const floor = floorSeed("witness types")

const rotating = rotatingSeed(0, floor)

const exploration = (coverage: Coverage<"a">): Exploration<number, number, "a"> => ({
	suite: "witness types",
	oracle: { kind: "specification", name: "a type-level fixture: the property never runs" },
	draw: drawn(int(0, 9)),
	literal: Formatter.format,
	coverage,
	kept: [],
	floor: 1,
	shrink: boundedShrink(0),
	steerEvery: 4,
	caseHang: Duration.seconds(1)
})

const exhaustion = (coverage: Exhaustion<number, "a">["coverage"]): Exhaustion<number, "a"> => ({
	suite: "witness types",
	oracle: { kind: "specification", name: "a type-level fixture: the property never runs" },
	box: "every value of 0..9",
	generator: int(0, 9),
	literal: Formatter.format,
	coverage,
	caseHang: Duration.seconds(1)
})

/** What every property below states beside its space, its box and its check. */
const stated = {
	needs: {},
	situations: [],
	oracle: { kind: "specification", name: "a type-level fixture: the property never runs" },
	kept: [],
	kills: []
} as const

/** An exhaustion's check, of one case. */
const checkOne = () => () => Effect.void

/** A batched exhaustion's check, of a batch of cases. */
const checkBatch = () => (cases: ReadonlyArray<unknown>) =>
	Effect.succeed(Arr.map(cases, () => Effect.void))

export const accepted = Object.freeze([
	sample(int(0, 9), floor, 1),
	sample(int(0, 9), rotating, 1),
	caseSeed(steeredSeed(floor), 0),
	caseSeed(fuzzSeed(rotating), 0),
	unreachedOf<"a">(
		["a"],
		[tallyOf("floor").tally(), tallyOf("steered").tally(), tallyOf("exhaustive").tally()]
	),
	residualOf(tallyOf("independent").tally()),
	exploration(required<"a">(["a"], { cases: 0, sense: notesOnly })),
	exploration(noCoverage),
	exhaustion(requiredInSpace<"a">(["a"])),
	exhaustion(noCoverage),
	agree(
		[
			["first", 0],
			["second", 0]
		],
		exact
	),
	property.exhaust(finite(int(0, 9)), { ...stated, box: "every value of 0..9", check: checkOne }),
	property.exhaustBatched(finite(int(0, 9)), {
		...stated,
		box: "every value of 0..9",
		batchSize: 5,
		checkAll: checkBatch
	}),
	property.explore(int(0, 2 ** 20), { ...stated, check: checkOne }),
	property.batched(int(0, 2 ** 20), { ...stated, window: 10, batches: 2, checkAll: checkBatch })
])

export const refused = Object.freeze([
	// @ts-expect-error -- a literal is no stream: a stream is minted from a suite's label or from the run's seed
	sample(int(0, 9), 7, 1),
	// @ts-expect-error -- a literal is no stream
	caseSeed(7, 0),
	// @ts-expect-error -- the steered phase grows from the label-fixed floor, never from a run-drawn stream
	steeredSeed(rotating),
	// @ts-expect-error -- a rotating stream is derived from a floor stream, never from another run-drawn one
	rotatingSeed(0, rotating),
	// @ts-expect-error -- a fuzz run's stream is derived from the run's rotating stream, never from a witness's
	fuzzSeed(floor),
	// @ts-expect-error -- an independent case never meets or misses a requirement
	unreachedOf<"a">(["a"], [tallyOf("independent").tally()]),
	// @ts-expect-error -- a fuzz run's case never meets or misses a requirement
	unreachedOf<"a">(["a"], [tallyOf("fuzzed").tally()]),
	// @ts-expect-error -- the residual is the independent sample's alone, never a witness's
	residualOf(tallyOf("floor").tally()),
	// @ts-expect-error -- a requirement names one situation or more; requiring none is noCoverage
	required<"a">([], { cases: 0, sense: notesOnly }),
	// @ts-expect-error -- a requirement steers: it states its steered phase
	required<"a">(["a"]),
	// @ts-expect-error -- a vocabulary is a closed union of literals, never a plain string
	required<string>(["a"], { cases: 0, sense: notesOnly }),
	// @ts-expect-error -- an exploration's requirement states the steered phase that reaches what its floor misses
	exploration(requiredInSpace<"a">(["a"])),
	// @ts-expect-error -- steering exists only inside a requirement, never beside no coverage
	exploration({ kind: "none", steered: { cases: 1, sense: notesOnly } }),
	// @ts-expect-error -- an Overrun is a judge's verdict on the work it read, minted by the judge alone, never written
	overrunText({ kind: "spent", spent: 30_000, budget: 30_000 }),
	{
		kind: "stalled",
		moved: 0,
		queued: 0,
		over: 2_000,
		waited: 0,
		window: 2_000,
		// @ts-expect-error -- a stall is a window that showed no progress, so it carries no measure of progress beside what moved
		progress: 1
	} satisfies typeof Overrun.Encoded,
	// @ts-expect-error -- a moment on the boot clock is read off /proc (BootMillis), never a number written down
	1_000 satisfies BootMillis,
	// @ts-expect-error -- a helper's start is the instant /proc reads since boot (BootMillis), never a bare number
	{ pid: "1", started: 0 } satisfies Helper,
	// @ts-expect-error -- an oracle judges every other side against its first, so one side alone is no check
	agree([["only", 0]], exact),
	// @ts-expect-error -- a test process's fuzz run carries the budget its fuzz time was decoded to, never text to read again
	{ kind: "fuzz", suite: "a", fuzzTime: { kind: "given", text: "10d" } } satisfies RunWire["fuzz"],
	property.exhaust(finite(int(0, 9)), {
		...stated,
		box: "every value of 0..9",
		check: checkOne,
		// @ts-expect-error -- an exhaustion runs its box's every case once, so it has no floor or steered budget to state
		budget: { floor: 1, steered: 0 }
	}),
	property.exhaustBatched(finite(int(0, 9)), {
		...stated,
		box: "every value of 0..9",
		batchSize: 5,
		checkAll: checkBatch,
		// @ts-expect-error -- a batched exhaustion draws no window: it sends its box's every case in batches of its batchSize
		window: 10
	}),
	property.explore(
		// @ts-expect-error -- a space declared finite is an exhaustion's, its every case run once, never a sample of it
		finite(int(0, 9)),
		{ ...stated, check: checkOne }
	),
	property.batched(
		// @ts-expect-error -- nor a batched sample of it
		finite(int(0, 9)),
		{ ...stated, window: 10, batches: 2, checkAll: checkBatch }
	),
	property.explore(
		// @ts-expect-error -- nor an aimed sample of it
		aimed(finite(int(0, 9)), {}),
		{ ...stated, check: checkOne }
	),
	// @ts-expect-error -- nor a generator a sampled space draws, its declaration widened away
	recorded(finite(int(0, 9)), [0]),
	// @ts-expect-error -- nor a generator by its type
	finite(int(0, 9)) satisfies Gen<number>
])
