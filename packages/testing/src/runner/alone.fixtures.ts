import { Array as Arr, Effect, FileSystem, Option } from "effect"
import { boolean, int, map, type Space } from "#gen.ts"
import { replayOf } from "#replay.ts"
import { UNRUN_BUDGET } from "#runner/budgets.fixtures.ts"
import {
	type Finding,
	lostOtherwise,
	type Printed,
	type Replayable,
	type Verdict
} from "#runner/protocol.ts"
import { replayToken } from "#runner/run.ts"
import { labelOf, runOfLabel } from "#runner/stack.ts"

/** How a judgedAlone case's search ended: a failure of each kind a token names, one whose case has none, a stale token, a pass. */
const SEARCHED = [
	"falsified",
	"hung",
	"misused",
	"lost",
	"misused unnamed",
	"lost unnamed",
	"stale",
	"passed"
] as const

/** How a judgedAlone case's search ended (SEARCHED). */
type Searched = (typeof SEARCHED)[number]

/** What a token does judged alone: passes, fails as its finding did, or fails otherwise (a finding of another kind). */
const ALONE = ["passes", "fails so", "fails otherwise"] as const

/** What a token does judged alone (ALONE). */
type Alone = (typeof ALONE)[number]

/**
 * A judgedAlone case: the tokens its shrink held, t0 to t<held - 1> in the order it held them; how its search ended,
 * naming the token at `at`, the last it held or one it never held; and what each of t0 to t<held> does judged alone.
 */
type AloneCase = Readonly<{
	held: number
	searched: Searched
	at: number
	alone: ReadonlyArray<Alone>
}>

/** What each judgedAlone case reaches: no token judged, its token failing so, the closest held token, or none. */
export const ALONE_SITUATIONS = ["judges nothing", "reproduced", "a closest", "no closest"] as const

/** The token at an index of a judgedAlone case. */
const tokenAt = (at: number): string => `t${at}`

/** The case every finding of a judgedAlone case prints. */
const PRINTED: Printed = { kind: "drawn", value: "0", draws: [] }

/** A pass, as a replay gives it. */
const PASSED: Verdict = { kind: "replayed", printed: PRINTED }

/** Every judgedAlone case of zero to three held tokens: each search's end, its token, and what each token does alone. */
export const aloneCases: Space<AloneCase> = (source) => {
	const held = int(0, 3)(source)
	const searched = Arr.getUnsafe(SEARCHED, int(0, SEARCHED.length - 1)(source))
	const last = held > 0 && boolean(source)
	const alone = Array.from({ length: held + 1 }, () =>
		Arr.getUnsafe(ALONE, int(0, ALONE.length - 1)(source))
	)
	return { held, searched, at: last ? held - 1 : held, alone }
}

/** A finding of a kind a replay token names, naming `token`. */
const replayableOf = (kind: Replayable["kind"], token: string): Replayable => {
	switch (kind) {
		case "falsified":
			return {
				kind,
				phase: "independent",
				where: "case 1",
				printed: PRINTED,
				failure: "the check failed",
				shrinking: { kind: "minimal", candidates: 1 },
				token
			}
		case "hung":
			return {
				kind,
				phase: "independent",
				where: "case 1",
				leg: "its CPU",
				printed: PRINTED,
				token
			}
		case "misused":
			return {
				kind,
				phase: "independent",
				where: "case 1",
				printed: PRINTED,
				witness: { kind: "token", token }
			}
		case "lost":
			return {
				kind,
				phase: "independent",
				where: "case 1",
				by: lostOtherwise,
				report: "its worker ended",
				witness: { kind: "token", token }
			}
	}
}

/** The kind of finding a judgedAlone case's search names a token by, none where it names none. */
const replayableKindOf = (searched: Searched): Option.Option<Replayable["kind"]> => {
	switch (searched) {
		case "falsified":
		case "hung":
		case "misused":
		case "lost":
			return Option.some(searched)
		case "misused unnamed":
		case "lost unnamed":
		case "stale":
		case "passed":
			return Option.none()
	}
}

/** The verdict a judgedAlone case's search gave. */
export const searchedOf = (drawn: AloneCase): Verdict => {
	const token = tokenAt(drawn.at)
	switch (drawn.searched) {
		case "falsified":
		case "hung":
		case "misused":
		case "lost":
			return { kind: "failed", finding: replayableOf(drawn.searched, token) }
		case "misused unnamed":
			return {
				kind: "failed",
				finding: {
					kind: "misused",
					phase: "independent",
					where: "case 1",
					printed: PRINTED,
					witness: { kind: "unnamed", why: "its series lost no worker run again" }
				}
			}
		case "lost unnamed":
			return {
				kind: "failed",
				finding: {
					kind: "lost",
					phase: "independent",
					where: "case 1",
					by: lostOtherwise,
					report: "its worker ended",
					witness: { kind: "unnamed", why: "its series lost no worker run again" }
				}
			}
		case "stale":
			return {
				kind: "failed",
				finding: {
					kind: "stale",
					phase: "kept",
					where: "kept token 1",
					why: "it ran otherwise",
					token
				}
			}
		case "passed":
			return PASSED
	}
}

/** What a token judged alone gives, for a finding of kind `kind`: a pass, a failure of its kind, or one of another. */
const aloneVerdictOf = (kind: Replayable["kind"], alone: Alone, token: string): Verdict => {
	switch (alone) {
		case "passes":
			return PASSED
		case "fails so":
			return { kind: "failed", finding: replayableOf(kind, token) }
		case "fails otherwise":
			return {
				kind: "failed",
				finding: replayableOf(kind === "falsified" ? "hung" : "falsified", token)
			}
	}
}

/** How a judgedAlone case judges each of its tokens alone (a pass for any other). */
export const aloneOf = (drawn: AloneCase): ((token: string) => Verdict) => {
	const kind = Option.getOrElse(replayableKindOf(drawn.searched), () => "falsified" as const)
	const verdicts = new Map(
		Arr.map(
			drawn.alone,
			(alone, at) => [tokenAt(at), aloneVerdictOf(kind, alone, tokenAt(at))] as const
		)
	)
	return (token) => verdicts.get(token) ?? PASSED
}

/** The tokens a judgedAlone case's shrink held, in the order it held them. */
export const heldOf = (drawn: AloneCase): ReadonlyArray<string> =>
	Array.from({ length: drawn.held }, (_, at) => tokenAt(at))

/**
 * What a run makes of a judgedAlone case, by the specification: a verdict naming no token stands, judging none; one
 * whose token fails so alone stands, judging that token; any other is unreproduced, its closest the last token its
 * shrink held, its own aside, that fails so alone, having judged its token and then each held token from the last back
 * to that closest, or back to the first where none fails so.
 */
export const expectedOf = (
	drawn: AloneCase
): Readonly<{
	verdict: Verdict
	judged: ReadonlyArray<string>
	situation: (typeof ALONE_SITUATIONS)[number]
}> => {
	const verdict = searchedOf(drawn)
	const kind = replayableKindOf(drawn.searched)
	if (Option.isNone(kind)) {
		return { verdict, judged: [], situation: "judges nothing" }
	}
	const outcomeAt = (at: number): Alone => Arr.getUnsafe(drawn.alone, at)
	if (outcomeAt(drawn.at) === "fails so") {
		return { verdict, judged: [tokenAt(drawn.at)], situation: "reproduced" }
	}
	const earlier = Arr.filter(
		Array.from({ length: drawn.held }, (_, at) => at),
		(at) => at !== drawn.at
	)
	const closest = Arr.findLast(earlier, (at) => outcomeAt(at) === "fails so")
	const walked = Option.match(closest, {
		onNone: () => earlier,
		onSome: (from) => Arr.filter(earlier, (at) => at >= from)
	})
	const token = tokenAt(drawn.at)
	return {
		verdict: {
			kind: "failed",
			finding: {
				kind: "unreproduced",
				finding: replayableOf(kind.value, token),
				token,
				alone: aloneVerdictOf(kind.value, outcomeAt(drawn.at), token),
				closest: Option.map(closest, tokenAt)
			}
		},
		judged: Arr.map([drawn.at, ...Arr.reverse(walked)], tokenAt),
		situation: Option.isSome(closest) ? "a closest" : "no closest"
	}
}

/**
 * How a failure's token judges alone, otherwise than its failure did (its tape does not reproduce it): it passes, is
 * stale, loses its worker, fails, hangs, misuses its case, or its need fails to open.
 */
const JUDGED_ALONE = [
	"passes",
	"is stale",
	"loses its worker",
	"fails",
	"hangs",
	"misuses its case",
	"fails its need"
] as const

/** How a failure's token judges alone (JUDGED_ALONE). */
type JudgedAlone = (typeof JUDGED_ALONE)[number]

/** Each way a failure's token judges alone otherwise than its failure did (JUDGED_ALONE). */
export const judgedAloneSpace: Space<JudgedAlone> = map(int(0, JUDGED_ALONE.length - 1), (at) =>
	Arr.getUnsafe(JUDGED_ALONE, at)
)

/**
 * The report of a worker lost judging a token alone, as the pool writes it for one whose launch found no Node (the
 * full suite at grizzle 65cbe672, its Node install replaced while it ran, 2026-12-09).
 */
const LOST_ALONE =
	"a worker ended (exit 127) before it was ready, so it is not forked again; what it last wrote:\nsh: 1: exec: /opt/node/26.13.1-2e24dd789f24/bin/node: not found"

/** The failure of a token's case judged alone that fails otherwise than its hung failure did. */
const FAILED_ALONE = "the check failed alone"

/** The message of a need that failed to open as a token was judged alone. */
const UNOPENED_ALONE = "the server would not start"

/**
 * A failure its token, `t0`, does not reproduce, judged alone as `alone` says: a hung case's where the token fails
 * alone (a falsified one's would reproduce it), a falsified case's otherwise; its shrink held no case that fails so.
 */
export const unreproducedOf = (alone: JudgedAlone): Finding => {
	const token = tokenAt(0)
	const failed = (finding: Finding): Verdict => ({ kind: "failed", finding })
	const verdictOf = (): Verdict => {
		switch (alone) {
			case "passes":
				return PASSED
			case "is stale":
				return failed({
					kind: "stale",
					phase: "replayed",
					where: "the token",
					why: "it ran otherwise",
					token
				})
			case "loses its worker":
				return failed({
					kind: "lost",
					phase: "replayed",
					where: "the replayed case",
					by: lostOtherwise,
					report: LOST_ALONE,
					witness: { kind: "token", token }
				})
			case "fails":
				return failed({
					kind: "falsified",
					phase: "independent",
					where: "case 1",
					printed: PRINTED,
					failure: FAILED_ALONE,
					shrinking: { kind: "minimal", candidates: 1 },
					token
				})
			case "hangs":
				return failed(replayableOf("hung", token))
			case "misuses its case":
				return failed(replayableOf("misused", token))
			case "fails its need":
				return failed({ kind: "unopened", need: "server", message: UNOPENED_ALONE })
		}
	}
	return {
		kind: "unreproduced",
		finding: replayableOf(alone === "fails" ? "hung" : "falsified", token),
		token,
		alone: verdictOf(),
		closest: Option.none()
	}
}

/**
 * What a failure's lines state of its token judged alone, below the token's line and above the closest's (runner/
 * report.ts findingLines), by the specification: the report of the worker it lost, its other failure, its need's
 * failure; nothing past the headline where it passed, was stale (the headline's why), hung (its leg) or misused its
 * case.
 */
export const aloneStatedOf = (alone: JudgedAlone): ReadonlyArray<string> => {
	switch (alone) {
		case "loses its worker":
			return [`judged alone: ${LOST_ALONE}`]
		case "fails":
			return [`judged alone: ${FAILED_ALONE}`]
		case "fails its need":
			return [`judged alone: ${UNOPENED_ALONE}`]
		case "passes":
		case "is stale":
		case "hangs":
		case "misuses its case":
			return []
	}
}

/**
 * The planted properties a run judges alone: `carried` fails where its value is at least 500 and wherever a case
 * failed before it in its worker, so its shrink, run in that worker, reaches 0, which passes alone, and every case it
 * held at 500 or more fails alone; `alone` fails where its value is at least 500, whatever ran before it.
 */
type Planted = "carried" | "alone"

/** Each planted property, `alone` the simpler. */
export const plantedSpace: Space<Planted> = map(boolean, (carried): Planted =>
	carried ? "carried" : "alone"
)

/** The check each planted property's module states. */
const checkOf = (planted: Planted): ReadonlyArray<string> => {
	switch (planted) {
		case "carried":
			return [
				"let failedBefore = false",
				"const check = (n: number) =>",
				"\tEffect.suspend(() => {",
				"\t\tif (failedBefore) {",
				'\t\t\treturn Effect.fail("a case failed before it in this worker")',
				"\t\t}",
				"\t\tif (n >= 500) {",
				"\t\t\tfailedBefore = true",
				`\t\t\treturn Effect.fail(\`\${n} is at least 500\`)`,
				"\t\t}",
				"\t\treturn Effect.void",
				"\t})"
			]
		case "alone":
			return [
				`const check = (n: number) => (n >= 500 ? Effect.fail(\`\${n} is at least 500\`) : Effect.void)`
			]
	}
}

/**
 * Writes into `directory` a package a run can load and gives the directory: a runner config with no services and one
 * test module, `planted.test.ts`, whose one property explores 0 to 1000 under the planted check (Planted). The run
 * forks one worker, for its one property, so its every case and its shrink run in that worker. Each import is the file
 * URL this module resolves, as runs.fixtures.ts's planted packages' are; it is written where a case runs, never kept in
 * the checkout.
 */
export const plantedAloneRoot = (directory: string, planted: Planted) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const effect = import.meta.resolve("effect")
		yield* fs.writeFileString(
			`${directory}/test.config.ts`,
			Arr.join(
				[
					`import { Layer } from "${effect}"`,
					`import { defineRunner, noMutation } from "${import.meta.resolve("#runner/config.ts")}"`,
					"export default defineRunner({",
					`\tbudget: { run: ${String(UNRUN_BUDGET)}, modules: ${String(UNRUN_BUDGET)} },`,
					'\tinclude: ["planted.test.ts"],',
					"\tsmallStack: [],",
					"\tconditions: [],",
					"\tenvironment: [],",
					"\tlayer: Layer.empty,",
					"\tmutation: noMutation",
					"})",
					""
				],
				"\n"
			)
		)
		yield* fs.writeFileString(
			`${directory}/planted.test.ts`,
			Arr.join(
				[
					`import { Effect } from "${effect}"`,
					`import { int } from "${import.meta.resolve("#gen.ts")}"`,
					`import { property } from "${import.meta.resolve("#property.ts")}"`,
					...checkOf(planted),
					"export const planted = property.explore(int(0, 1000), {",
					"\tneeds: {},",
					"\tsituations: [],",
					"\tcheck: () => check,",
					`\toracle: { kind: "specification", name: "a property planted to fail ${planted === "carried" ? "after a failure in its worker" : "alone"}" },`,
					"\tkept: [],",
					"\tkills: []",
					"})",
					""
				],
				"\n"
			)
		)
		return directory
	})

/** What a token's replay (`toolchain-test replay`, runner/run.ts replayToken) gave in the package at `root`: its verdict's kind, or its finding's. */
const replayedOf = (root: string, token: string) =>
	replayOf(token).pipe(
		Effect.orDie,
		Effect.flatMap((named) => {
			const { id, stack } = runOfLabel(named.suite)
			return Effect.map(replayToken(root, labelOf(id, stack), token), ({ verdict }) =>
				verdict.kind === "failed" ? verdict.finding.kind : verdict.kind
			)
		})
	)

/**
 * A run's verdict on a planted property as the property judges it: its kind, its finding's, and each token it names
 * replayed: a failure's token, and an unreproduced one's, with what that token did alone in the run and its closest
 * held case's (`none` where it has none).
 */
export const judgedRunOf = (root: string, verdict: Verdict) =>
	Effect.gen(function* () {
		if (verdict.kind !== "failed") {
			return { kind: verdict.kind }
		}
		const finding = verdict.finding
		switch (finding.kind) {
			case "falsified":
				return { kind: finding.kind, replayed: yield* replayedOf(root, finding.token) }
			case "unreproduced":
				return {
					kind: finding.kind,
					finding: finding.finding.kind,
					alone: finding.alone.kind,
					replayed: yield* replayedOf(root, finding.token),
					closest: Option.isSome(finding.closest)
						? yield* replayedOf(root, finding.closest.value)
						: "none"
				}
			case "hung":
			case "misused":
			case "lost":
			case "unopened":
			case "unreached":
			case "stale":
			case "uncountable":
			case "rejected":
				return { kind: finding.kind }
		}
	})
