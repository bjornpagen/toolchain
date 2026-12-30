import { Array as Arr, Context, Effect, String as Str } from "effect"
import { countingOf } from "#coverage.ts"
import type { Sense, Trace } from "#runner/protocol.ts"
import { classOf, type ScriptCoverage } from "#sense.ts"

/**
 * What a process perceives of a case beyond its notes, as its order's sense asks: nothing, or V8's block coverage of
 * the files the sense names, as a trace keyed by script URL and range (protocol.ts Trace), so traces from every
 * process merge in the parent.
 */
export class Perception extends Context.Service<
	Perception,
	Readonly<{
		perceive: <A, E, R>(
			sense: Sense,
			effect: Effect.Effect<A, E, R>
		) => Effect.Effect<readonly [A, Trace], E, R>
	}>
>()("@bjornpagen/testing/runner/perceive/Perception") {}

/**
 * Where a case's other processes put the blocks they counted for it, their scripts' URLs ending as the sense's files
 * do: a browser's pages (browser/person.ts), merged into the case's trace; none where the case is not perceived by
 * blocks, so nothing counts them.
 */
export const Beside = Context.Reference<Array<ScriptCoverage> | undefined>(
	"@bjornpagen/testing/runner/perceive/Beside",
	{ defaultValue: () => undefined }
)

/**
 * The trace of the coverage V8 took, of the scripts whose URL (without its query) ends with one of `files`: each range
 * with the class of its count, the larger class where two copies of one file report one range.
 */
const traceOf = (scripts: ReadonlyArray<ScriptCoverage>, files: ReadonlyArray<string>): Trace => {
	const classes = new Map<string, number>()
	for (const script of scripts) {
		const url = Arr.headNonEmpty(Str.split(script.url, "?"))
		if (!Arr.some(files, (file) => Str.endsWith(file)(url))) {
			continue
		}
		for (const covered of script.functions) {
			for (const range of covered.ranges) {
				const key = `${url}:${range.startOffset}:${range.endOffset}`
				classes.set(key, Math.max(classes.get(key) ?? 0, classOf(range.count)))
			}
		}
	}
	return Arr.fromIterable(classes.entries())
}

/**
 * The block coverage this process counts, its counts reset by the taking: its coverage started in `blocks` mode, as a
 * guided search's workers start it before they load any test module (runner/coverage-entry.ts), or the case is
 * perceived in a process that counts no blocks, a defect of its pool.
 */
const blocksTaken = (): ReadonlyArray<ScriptCoverage> => {
	const counting = countingOf()
	if (counting?.mode !== "blocks") {
		throw new Error(
			"a case perceived by blocks runs on a worker whose coverage counts blocks, and this one's does not"
		)
	}
	return counting.take()
}

/**
 * This process's perception: a `notes` case runs as it is, with an empty trace; a `blocks` case reads V8's block
 * coverage before and after it, which a guided search's workers count from before they load any module
 * (runner/coverage-entry.ts). Taking the counts resets them, and a process runs one case at a time, so each trace is
 * its case's alone.
 */
export const perceptionOf: Effect.Effect<Context.Service.Shape<typeof Perception>> = Effect.sync(
	() => ({
		perceive: <A, E, R>(sense: Sense, effect: Effect.Effect<A, E, R>) => {
			switch (sense.kind) {
				case "notes":
					return Effect.map(effect, (value) => [value, []] as const)
				case "blocks":
					return Effect.gen(function* () {
						yield* Effect.sync(blocksTaken)
						const beside: Array<ScriptCoverage> = []
						const value = yield* Effect.provideService(effect, Beside, beside)
						const after = yield* Effect.sync(blocksTaken)
						return [value, traceOf(Arr.appendAll(after, beside), sense.files)] as const
					})
			}
		}
	})
)
