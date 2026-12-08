import { type Profiler, Session } from "node:inspector"

/**
 * V8's coverage of a process (or a worker thread, whose isolate is its own), in the one mode it starts in, as its first
 * act, before any code it counts is loaded, and never changes: `calls`, precise coverage at function granularity,
 * which counts every call exactly (inlined ones too) over code compiled under it; `blocks`, block coverage, which a
 * guided search's steering reads and which cannot count calls (a function TurboFan inlined drops out of its reports);
 * or `none`, no session, as Node runs.
 *
 * The mode is fixed because V8 counts one call twice in a function whose tier-up was asked for under another mode
 * (Node 26.13, V8 14.6): a session started after code ran, or one moved from blocks to calls, keeps that request
 * standing, and the call that meets it is counted where it asks for optimized code and again by the code it runs. A
 * count that read its function's warm-up before its session began read one call too many, whenever the JIT timed it
 * so (grizzle's compiler-once, extractNames 1 against 2, red in a long run and green alone). Starting precise coverage
 * again in the mode it runs in is safe: it deoptimizes every function and clears every count, and leaves no request
 * that miscounts (`restart`). So this module imports nothing but node:inspector, and each entry that starts a mode
 * (runner/coverage-entry.ts, resources/isolate-thread.ts, calls-start.ts) imports it before anything else.
 */
export type CoverageMode = "none" | "calls" | "blocks"

/** V8's precise coverage, as one take of it holds it: each script's functions and their ranges' counts. */
export type Coverage = ReadonlyArray<Profiler.ScriptCoverage>

/**
 * The session of a process whose mode counts: its mode, `restart`, precise coverage started again in that mode (every
 * function deoptimized, every count cleared), and `take`, the counts since the last take, which taking resets. Each is
 * answered in the turn that asks it: a session connected on the process's own thread answers each post before it
 * returns (node:inspector Session.connect).
 */
export type Counting = Readonly<{
	mode: "calls" | "blocks"
	restart: () => void
	take: () => Coverage
}>

declare global {
	var bjornpagenTestingProcessCoverage:
		| Readonly<{ mode: CoverageMode; counting: Counting | undefined }>
		| undefined
}

/** What `post` hands its callback, read as the post returns; a reply that comes later, or an error, is thrown. */
const answered = <A>(
	method: string,
	post: (reply: (error: Error | null, value: A) => void) => void
): A => {
	const replies: Array<{ readonly error: Error | null; readonly value: A }> = []
	post((error, value) => {
		replies.push({ error, value })
	})
	const [reply] = replies
	if (reply === undefined) {
		throw new Error(`the inspector answered ${method} after its post returned`)
	}
	if (reply.error !== null) {
		throw new Error(`the inspector refused ${method}: ${reply.error.message}`)
	}
	return reply.value
}

/** A session counting in `mode`, started. */
const countingIn = (mode: "calls" | "blocks"): Counting => {
	const session = new Session()
	session.connect()
	answered<void>("Profiler.enable", (reply) =>
		session.post("Profiler.enable", (error) => reply(error, undefined))
	)
	const restart = (): void =>
		answered<void>("Profiler.startPreciseCoverage", (reply) =>
			session.post(
				"Profiler.startPreciseCoverage",
				{ callCount: true, detailed: mode === "blocks" },
				(error) => reply(error, undefined)
			)
		)
	restart()
	return {
		mode,
		restart,
		take: () =>
			answered<Coverage>("Profiler.takePreciseCoverage", (reply) =>
				session.post("Profiler.takePreciseCoverage", (error, taken) => reply(error, taken.result))
			)
	}
}

/**
 * Starts this process's (or thread's) coverage in `mode`, its first act: the session lives as long as the process,
 * since stopping it would end coverage for the whole isolate. A second start is a defect of its entry, never a change
 * of mode.
 */
export const startCoverage = (mode: CoverageMode): void => {
	const started = globalThis.bjornpagenTestingProcessCoverage
	if (started !== undefined) {
		throw new Error(
			`this process's coverage started as ${started.mode}; it is never started again (asked ${mode})`
		)
	}
	globalThis.bjornpagenTestingProcessCoverage = {
		mode,
		counting: mode === "none" ? undefined : countingIn(mode)
	}
}

/** The mode this process's coverage started in; a process whose entry started none is a defect of its entry. */
export const coverageMode = (): CoverageMode => {
	const started = globalThis.bjornpagenTestingProcessCoverage
	if (started === undefined) {
		throw new Error("this process's entry started no coverage, so it cannot say how it counts")
	}
	return started.mode
}

/** The session of this process's coverage, in the mode it counts in, where its mode counts. */
export const countingOf = (): Counting | undefined =>
	globalThis.bjornpagenTestingProcessCoverage?.counting

/**
 * The mode a pool of workers serving properties of each of `modes` starts its workers in: blocks where one is guided
 * (its steering reads blocks), else calls where one counts calls, else none. A run gives each mode a pool of its own
 * (runner/run.ts), so this joins only the properties of a fuzz round's or a mutant stage's one pool; where a guided
 * property shares one with a property that counts calls, the count is refused (calls.ts processCalls), since block
 * coverage cannot count calls and no process changes its mode.
 */
export const servingOf = (modes: ReadonlyArray<CoverageMode>): CoverageMode =>
	modes.includes("blocks") ? "blocks" : modes.includes("calls") ? "calls" : "none"
