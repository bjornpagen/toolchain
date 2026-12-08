/**
 * An isolate's thread's coverage (resources/isolate-thread.ts, its first import), started before any other module of
 * the thread loads (coverage.ts): `calls` where its worker counts calls (workerData.coverage, resources/isolate.ts), so
 * a count the thread runs is exact as its worker's are, and `none` otherwise.
 */
import { startCoverage } from "#coverage.ts"

const given: unknown = process.getBuiltinModule("node:worker_threads").workerData
startCoverage(
	typeof given === "object" && given !== null && "coverage" in given && given.coverage === "calls"
		? "calls"
		: "none"
)
