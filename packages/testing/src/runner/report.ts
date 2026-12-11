import { Array as Arr, Duration, Option } from "effect"
import type { Oracle } from "#explore.ts"
import { RISK_BOUND_MISS, type Residual } from "#features.ts"
import type {
	Finding,
	Measures,
	Printed,
	Replayable,
	Shrinking,
	Verdict,
	Witness
} from "#runner/protocol.ts"

/**
 * What a run prints: one line per property, its residual risk or its proof, and for each failure exactly the case it
 * ran, the failure and its replay token, a token the run judged alone in a fresh process to fail so (runner/alone.ts
 * judgedAlone), or that its tape does not reproduce it, what its token did there, and the smallest case its shrink held
 * that does; and, while a failing case shrinks, a line for each failing case the shrink holds as the smallest so far,
 * with its replay token, as it holds it (bestSoFarLineOf). Nothing else.
 */

/** How many decimals a risk prints with. */
const RISK_DIGITS = 4

/** How many decimals Chao1's estimate of the unseen situations prints with. */
const UNSEEN_DIGITS = 1

/** A property's oracle as its report line prints it, and its absence named, so a property that states none shows. */
const oracleText = (oracle: Oracle): string => {
	switch (oracle.kind) {
		case "unstated":
			return "oracle not stated"
		case "second-implementation":
		case "specification":
		case "universal":
		case "postgresql":
			return `oracle: ${oracle.kind}, ${oracle.name}`
	}
}

/** The run of cases a residual's bound rests on, as its line prints it. */
const runText = (sinceNew: number): string =>
	sinceNew === 0
		? "its last case reached a new situation"
		: sinceNew === 1
			? "none new in its last case"
			: `none new in its last ${sinceNew} cases`

/**
 * A residual's risk as its line prints it: unknown, and why, or Good–Turing's estimate beside its bound, the confidence
 * the bound holds at, and the run of cases it rests on.
 */
const riskText = (residual: Residual): string => {
	switch (residual.risk.kind) {
		case "unknown":
			return residual.risk.why === "no-cases"
				? "risk unknown: no independent case ran"
				: "risk unknown: no case noted a situation"
		case "estimated":
			return `risk ${residual.risk.estimate.toFixed(RISK_DIGITS)}, at most ${residual.risk.bound.toFixed(RISK_DIGITS)} at ${Math.round((1 - RISK_BOUND_MISS) * 100)}% (${runText(residual.sinceNew)}), unseen ${Option.match(residual.unseen, { onNone: () => "unknown", onSome: (unseen) => `about ${unseen.toFixed(UNSEEN_DIGITS)}` })}`
	}
}

/** What a property's cases measured, after a semicolon, each name with its sum. */
const measuresText = (measures: Measures): string =>
	Arr.isReadonlyArrayNonEmpty(measures)
		? `; ${Arr.join(
				Arr.map(measures, ([name, sum]) => `${name} ${sum}`),
				", "
			)}`
		: ""

/** A case as a report prints it: its value, then what its property drew, when it drew anything. */
const printedText = (printed: Printed): ReadonlyArray<string> => {
	switch (printed.kind) {
		case "undrawn":
			return [`case: none, ${printed.why}`]
		case "drawn":
			return [
				`case: ${printed.value}`,
				...(Arr.isReadonlyArrayNonEmpty(printed.draws)
					? [`the property drew: ${Arr.join(printed.draws, ", ")}`]
					: [])
			]
	}
}

/** How far a failing case was shrunk, as its report prints it. */
const shrinkingText = (shrinking: Shrinking): string => {
	switch (shrinking.kind) {
		case "minimal":
			return `shrunk in ${shrinking.candidates} candidates`
		case "budget":
			return `shrunk in ${shrinking.candidates} candidates, cut short by its budget`
		case "unopened":
			return `shrunk in ${shrinking.candidates} candidates, then stopped: its need ${shrinking.need} failed a candidate, so no later one could be judged: ${shrinking.message}`
		case "unshrunk":
			return "not shrunk"
	}
}

/** The command that replays a token. */
const replayText = (token: string): string => `replay: ${replayCommandOf(token)}`

/** The command that replays the case `token` names alone. */
const replayCommandOf = (token: string): string => `toolchain-test replay '${token}'`

/**
 * The line a search prints as its shrink holds a failing case as the smallest so far (protocol.ts SearchRun bestSoFar):
 * a run stopped before the shrink ends has the token of the smallest failure it reached.
 */
export const bestSoFarLineOf = (id: string, token: string): string =>
	`${id}: shrinking, the smallest failing case so far: ${replayText(token)}`

/** How a case that gave back no tape is named, as its finding prints it: its token's replay, or why it has none. */
const witnessText = (witness: Witness): string => {
	switch (witness.kind) {
		case "token":
			return replayText(witness.token)
		case "unnamed":
			return `no replay token: ${witness.why}`
	}
}

/** A finding's headline: what failed, and where. */
export const headlineOf = (finding: Finding): string => {
	switch (finding.kind) {
		case "falsified":
			return `falsified on ${finding.where}`
		case "hung":
			return `hung on ${finding.where}: ${finding.leg}`
		case "misused":
			return `used its case after the case ended, on ${finding.where}`
		case "lost":
			return `lost its worker on ${finding.where}`
		case "rejected":
			return `red by its check run whole, on ${finding.where}`
		case "unopened":
			return `its need ${finding.need} failed on a worker (its open, or a case's take of it), so no case of it was judged`
		case "stale":
			return `${finding.where} is stale`
		case "unreached":
			return `no witness reached ${Arr.join(finding.missing, ", ")}`
		case "uncountable":
			return `its space could not be counted within the case deadline of ${Duration.format(Duration.millis(finding.deadline))} of CPU`
		case "unreproduced":
			return `${headlineOf(finding.finding)}, and its tape does not reproduce it: judged alone in a fresh worker, its case ${aloneText(finding.alone)}`
	}
}

/**
 * What a failure's token did judged alone in a fresh process (protocol.ts Finding unreproduced), by its replay's
 * verdict: passed, or failed otherwise than the failure did.
 */
const aloneText = (alone: Verdict): string => {
	switch (alone.kind) {
		case "explored":
		case "exhausted":
		case "replayed":
			return "passed"
		case "failed":
			return alone.finding.kind === "stale"
				? `was stale: ${alone.finding.why}`
				: headlineOf(alone.finding)
	}
}

/**
 * What a failure's token did judged alone past what its headline says of it (aloneText): the report of the worker it
 * lost (how the worker ended, by whom, what it last wrote), its failure where it failed otherwise, its need's failure;
 * nothing where it passed, was stale (the headline's why) or hung or misused its case (the headline's leg and case).
 */
const aloneLines = (alone: Verdict): ReadonlyArray<string> => {
	if (alone.kind !== "failed") {
		return []
	}
	const finding = alone.finding
	switch (finding.kind) {
		case "lost":
		case "rejected":
			return [`judged alone: ${finding.report}`]
		case "falsified":
			return [`judged alone: ${finding.failure}`]
		case "unopened":
			return [`judged alone: ${finding.message}`]
		case "hung":
		case "misused":
		case "stale":
		case "unreached":
		case "uncountable":
		case "unreproduced":
			return []
	}
}

/** A replayable finding's lines above its replay: the case as it ran and the failure and its shrink, or its report. */
const caseLines = (finding: Replayable): ReadonlyArray<string> => {
	switch (finding.kind) {
		case "falsified":
			return [...printedText(finding.printed), finding.failure, shrinkingText(finding.shrinking)]
		case "hung":
		case "misused":
			return printedText(finding.printed)
		case "lost":
			return [finding.report]
	}
}

/** A replayable finding's replay: its token's, or why its case has none. */
const replayLineOf = (finding: Replayable): string => {
	switch (finding.kind) {
		case "falsified":
		case "hung":
			return replayText(finding.token)
		case "misused":
		case "lost":
			return witnessText(finding.witness)
	}
}

/**
 * A finding's lines below its headline: the case as it ran, the failure, the shrink and the replay token; for one its
 * tape does not reproduce, its token's replay and whether it passes alone (a failure the machine's load or the run's
 * earlier cases brought about, which the token replays to a pass), what the token did alone otherwise (aloneLines), and
 * the smallest case its shrink held that fails so alone, where one does. Where none does, nothing more: the token's
 * replay is the case, stated, where a line that the failure "has no replay token" read as though no case could be
 * replayed (metis's mastery-qti hang under load, its token printed and passing alone, lane HANG-JUDGE, 2026-12-11).
 */
export const findingLines = (finding: Finding): ReadonlyArray<string> => {
	switch (finding.kind) {
		case "falsified":
		case "hung":
		case "misused":
		case "lost":
			return [...caseLines(finding), replayLineOf(finding)]
		case "unreproduced":
			return [
				...caseLines(finding.finding),
				`its token ${finding.alone.kind === "failed" ? "does not reproduce it alone" : "passes alone"}: ${replayCommandOf(finding.token)}`,
				...aloneLines(finding.alone),
				...Option.match(finding.closest, {
					onNone: () => [],
					onSome: (token) => [
						`the smallest case its shrink held that fails so alone: ${replayText(token)}`
					]
				})
			]
		case "rejected":
			return [
				finding.report,
				"no replay token: its check runs whole, as one process, and draws no case a token could name"
			]
		case "unopened":
			return [finding.message]
		case "stale":
			return [finding.why, `the token: '${finding.token}'`]
		case "unreached":
			return [
				finding.witnessed.kind === "streams"
					? `its witnesses, ${finding.witnessed.floor} floor cases and ${finding.witnessed.steered} steered cases, are fixed by its identity, so every run seed fails alike: give its space an arm that reaches them, aim its space at what is pending, or guide it`
					: `none of its space's ${finding.witnessed.cases} cases reached them`
			]
		case "uncountable":
			return [
				`a space too large to count is too large to exhaust (${finding.box}): exhaust a smaller one, or explore it`
			]
	}
}

/** The one line a property's verdict prints: its residual or its proof, its oracle, or that it failed. */
export const lineOf = (id: string, oracle: Oracle, verdict: Verdict): string => {
	switch (verdict.kind) {
		case "explored":
			return `${id}: ${verdict.residual.cases} independent cases, ${verdict.residual.observed} situations, ${verdict.residual.singletons} seen once, ${riskText(verdict.residual)}, ${verdict.steered} steered${measuresText(verdict.measures)}; ${oracleText(oracle)}`
		case "exhausted":
			return `${id}: a proof inside ${verdict.box}, ${verdict.cases} cases${measuresText(verdict.measures)}; ${oracleText(oracle)}`
		case "replayed":
			return `${id}: the replayed case passed`
		case "failed":
			return `${id}: FAILED, ${headlineOf(verdict.finding)}`
	}
}

/** The lines a failing verdict prints under its line: the case as it ran, the failure and its token. */
export const failureLines = (verdict: Verdict): ReadonlyArray<string> => {
	switch (verdict.kind) {
		case "explored":
		case "exhausted":
			return []
		case "replayed":
			return printedText(verdict.printed)
		case "failed":
			return Arr.map(findingLines(verdict.finding), (line) => `  ${line}`)
	}
}
