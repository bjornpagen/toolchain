/**
 * A worker's coverage, started in the mode its pool forked it for (its fifth argument, runner/pool.ts) as the worker
 * entry's first import, before any other module of the worker loads (coverage.ts): `calls` for the properties that
 * count calls, `blocks` for a guided search's, `none` for the rest.
 */
import { type CoverageMode, startCoverage } from "#coverage.ts"

/** Whether a worker's argument names a coverage mode. */
const isMode = (given: string | undefined): given is CoverageMode =>
	given === "none" || given === "calls" || given === "blocks"

const mode = process.argv[5]
if (!isMode(mode)) {
	throw new Error(
		`a worker is forked with its coverage mode (none, calls or blocks), not ${String(mode)}`
	)
}
startCoverage(mode)
