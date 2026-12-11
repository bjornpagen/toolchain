import { Array as Arr, Effect, Option, Schema } from "effect"
import { ObservationWire, TraceWire } from "#runner/protocol.ts"
import { framesOf, payloadOf } from "#runner/resolutions.ts"

/**
 * What a load's process (load-child.ts) reports to its parent (loads.ts) on its descriptor 3: for each module it
 * imports, in the order it was given them, the module's verdict (ModuleVerdict), one frame of JSON (resolutions.ts
 * payloadOf, the one framing) written as the module's import ends, so a process that ends early has reported every
 * module before the one it ended in; then the frame `end` and the chunk of what Node resolved for it (resolutions.ts
 * answeredChunk), after which it closes the descriptor, and its parent ends its process group. It never calls
 * process.exit, whose join of V8's platform threads can wait forever on a background compile parked for a garbage
 * collection only the exiting thread would run (nodejs/node#54918, Node 26.13.1: a grizzle load's process held 20
 * minutes after its module loaded, lane LOADFAST), and its parent never reads its exit status: a module the process
 * reported no verdict for (it exited as it loaded, or the process was ended) is judged again in a process of its own.
 */

/**
 * What one module's import came to in a load's process, with what the process's guard (runner/observe.ts) saw while it
 * imported: it loaded, giving its property identities in discovery order (load.ts propertiesOf), its load's refusals
 * of its sampled searches an exhaustion states better (load.ts exhaustibleRefusals), and the keyable reads
 * the process made since the module before it ended (the guard's drain, each read once over the process's life, so a
 * module's reads are the process's from its first up to its own); it loaded, giving its identities, and the process
 * had observed past every key by the end of its window (the guard's first observation), giving its identities and
 * refusals, so no trace holds what its
 * identities rest on and the process vouches for no module after it; what it threw as it loaded (the runner's
 * LoadFailed message); or it loaded and the process's ambient state (ambient.ts) moved while it did, which names what
 * moved: a process vouches for no module after such a one, and its own verdict is judged in a process of its own.
 */
const ModuleVerdictWire = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("loads"),
		ids: Schema.Array(Schema.String),
		refusals: Schema.Array(Schema.String),
		reads: Schema.Array(TraceWire)
	}),
	Schema.Struct({
		kind: Schema.Literal("observed"),
		ids: Schema.Array(Schema.String),
		refusals: Schema.Array(Schema.String),
		observation: ObservationWire
	}),
	Schema.Struct({ kind: Schema.Literal("failed"), message: Schema.String }),
	Schema.Struct({ kind: Schema.Literal("ambient"), moved: Schema.String })
])

export type ModuleVerdict = typeof ModuleVerdictWire.Type

const ModuleVerdictJson = Schema.fromJsonString(ModuleVerdictWire)

const encodeVerdict = Schema.encodeEffect(ModuleVerdictJson)

const decodeVerdict = Schema.decodeUnknownOption(ModuleVerdictJson)

/** The frame that ends a report's verdicts: no verdict's JSON is this text. */
const END = "end"

/** The text of `text`, as a frame holds it. */
const framed = (text: string): Uint8Array => payloadOf([new TextEncoder().encode(text)])

/** The frame of one module's verdict: its JSON. */
export const verdictReportOf = (verdict: ModuleVerdict) =>
	encodeVerdict(verdict).pipe(
		Effect.orDie,
		Effect.map((json): ReadonlyArray<Uint8Array> => [framed(json)])
	)

/** The frames that end a report: `end`, then the chunk of the process's resolutions. */
export const endReportOf = (chunk: Uint8Array): ReadonlyArray<Uint8Array> => [framed(END), chunk]

/** A report as its parent reads it: each module's verdict as far as the process reported, and its chunk, if whole. */
type Reported = Readonly<{
	verdicts: ReadonlyArray<ModuleVerdict>
	chunks: ReadonlyArray<Uint8Array>
}>

/** What the bytes a process wrote on its descriptor 3 report, in the parts its pipe delivered them in. */
export const reportedBy = (parts: ReadonlyArray<Uint8Array>): Reported => {
	const frames = framesOf(parts)
	const text = new TextDecoder()
	const ended = Arr.findFirstIndex(frames, (frame) => text.decode(frame) === END)
	const stated = Option.match(ended, {
		onNone: () => frames,
		onSome: (at) => Arr.take(frames, at)
	})
	return {
		verdicts: Arr.getSomes(
			Arr.takeWhile(
				Arr.map(stated, (frame) => decodeVerdict(text.decode(frame))),
				Option.isSome
			)
		),
		chunks: Option.match(ended, {
			onNone: () => [],
			onSome: (at) => Arr.map(Arr.drop(frames, at + 1), (chunk) => payloadOf([chunk]))
		})
	}
}
