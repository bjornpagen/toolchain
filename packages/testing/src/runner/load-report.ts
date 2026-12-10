import { Array as Arr, Option, Result } from "effect"
import { framesOf, payloadOf } from "#runner/resolutions.ts"

/**
 * What a load's process (load-child.ts) reports to its parent (loads.ts) on its descriptor 3: for each module it
 * imports, in the order it was given them, the module's verdict's kind and message, each framed (resolutions.ts
 * payloadOf, the one framing) and written as the module's import ends, so a process that ends early has reported every
 * module before the one it ended in; then `end` and the chunk of what Node resolved for it (resolutions.ts
 * answeredChunk), after which it closes the descriptor, and its parent ends its process group. It never calls
 * process.exit, whose join of V8's platform threads can wait forever on a background compile parked for a garbage
 * collection only the exiting thread would run (nodejs/node#54918, Node 26.13.1: a grizzle load's process held 20
 * minutes after its module loaded, lane LOADFAST), and its parent never reads its exit status: a module the process
 * reported no verdict for (it exited as it loaded, or the process was ended) is judged again in a process of its own.
 */

/**
 * What one module's import came to in a load's process: it loaded; what it threw as it loaded (the runner's LoadFailed
 * message); or it loaded and the process's ambient state (ambient.ts) moved while it did, which names what moved: a
 * process vouches for no module after such a one, and its own verdict is judged in a process of its own.
 */
export type ModuleVerdict =
	| Readonly<{ kind: "loads" }>
	| Readonly<{ kind: "failed"; message: string }>
	| Readonly<{ kind: "ambient"; moved: string }>

/** The text of `text`, as a frame holds it. */
const framed = (text: string): Uint8Array => payloadOf([new TextEncoder().encode(text)])

/** The frames of one module's verdict: its kind, then its message (what it threw, what moved, empty where it loaded). */
export const verdictReportOf = (verdict: ModuleVerdict): ReadonlyArray<Uint8Array> => {
	switch (verdict.kind) {
		case "loads":
			return [framed("loads"), framed("")]
		case "failed":
			return [framed("failed"), framed(verdict.message)]
		case "ambient":
			return [framed("ambient"), framed(verdict.moved)]
	}
}

/** The frames that end a report: `end`, an empty message, then the chunk of the process's resolutions. */
export const endReportOf = (chunk: Uint8Array): ReadonlyArray<Uint8Array> => [
	framed("end"),
	framed(""),
	chunk
]

/** A report as its parent reads it: each module's verdict as far as the process reported, and its chunk, if whole. */
type Reported = Readonly<{
	verdicts: ReadonlyArray<ModuleVerdict>
	chunks: ReadonlyArray<Uint8Array>
}>

/** The verdict a frame pair states, none for `end` or a pair cut short. */
const verdictOf = (kind: string, message: string): Option.Option<ModuleVerdict> => {
	switch (kind) {
		case "loads":
			return Option.some({ kind: "loads" })
		case "failed":
			return Option.some({ kind: "failed", message })
		case "ambient":
			return Option.some({ kind: "ambient", moved: message })
		default:
			return Option.none()
	}
}

/** What the bytes a process wrote on its descriptor 3 report, in the parts its pipe delivered them in. */
export const reportedBy = (parts: ReadonlyArray<Uint8Array>): Reported => {
	const frames = framesOf(parts)
	const text = new TextDecoder()
	const pairs = Arr.chunksOf(frames, 2)
	const ended = Arr.findFirstIndex(
		frames,
		(frame, at) => at % 2 === 0 && text.decode(frame) === "end"
	)
	const stated = Option.match(ended, {
		onNone: () => pairs,
		onSome: (at) => Arr.take(pairs, at / 2)
	})
	return {
		verdicts: Arr.filterMap(stated, ([kind, message]) =>
			message === undefined
				? Result.failVoid
				: Option.match(verdictOf(text.decode(kind), text.decode(message)), {
						onNone: () => Result.failVoid,
						onSome: Result.succeed
					})
		),
		chunks: Option.match(ended, {
			onNone: () => [],
			onSome: (at) => Arr.map(Arr.drop(frames, at + 2), (chunk) => payloadOf([chunk]))
		})
	}
}
