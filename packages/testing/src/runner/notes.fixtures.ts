import { Array as Arr, Effect, FileSystem, Option, String as Str } from "effect"
import { Digest } from "effect/crypto"
import { element, finite } from "#gen.ts"
import { PropertyId } from "#property.ts"
import type { ReadBy } from "#runner/observe.ts"
import type { Observed } from "#runner/pool.ts"
import type { Conduct } from "#runner/run.ts"

/**
 * What the notes property (notes.test.ts) draws and writes: two runs of one property, each seeing it do one of the four
 * conducts in windows of its own, kept in turn; or a note file whose first line names no conduct.
 */

/** The property every case notes. */
export const NOTED_ID = PropertyId("src/noted.test.ts#noted")

/** The conducts a run can see, the narrowest first. */
const CONDUCTS = ["clean", "reading", "spawning", "observing"] as const

/** A case: two runs' conducts kept in turn, or a note naming no conduct. */
type NoteCase =
	| Readonly<{ kind: "kept"; first: Conduct; second: Conduct }>
	| Readonly<{ kind: "unreadable" }>

/** Every pair of conducts, then the unreadable note, each drawn once. */
export const noteCases = finite((source): NoteCase =>
	source.draw(
		element([
			...Arr.flatMap(CONDUCTS, (first) =>
				Arr.map(CONDUCTS, (second): NoteCase => ({ kind: "kept", first, second }))
			),
			{ kind: "unreadable" }
		])
	)
)

/** The widest reader each conduct short of observing has its windows' keyable reads made by. */
const READ_BY: Readonly<Record<Exclude<Conduct, "observing">, ReadBy>> = {
	clean: "none",
	reading: "process",
	spawning: "children"
}

/** What a run's pools saw a property do when it did `conduct` in windows of its own (runner/pool.ts Observed). */
export const observedOf = (conduct: Conduct): Observed =>
	conduct === "observing"
		? {
				unclean: Option.none(),
				traces: [],
				own: Option.some({ kind: "read", call: "stat", path: "/etc/hostname" }),
				readBy: "none"
			}
		: { unclean: Option.none(), traces: [], own: Option.none(), readBy: READ_BY[conduct] }

/** Writes a note naming no conduct where the notes under `home` keep NOTED_ID's. */
export const unreadableNoteIn = (home: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const digest = yield* Digest.Digest
		const hash = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(NOTED_ID))
		yield* fs.makeDirectory(`${home}/conduct`, { recursive: true })
		const file = `${home}/conduct/${hash}`
		yield* fs.writeFileString(file, "nothing\n")
		return file
	})

/** Every file under `home`, its path from `home`, each with its first line. */
export const filesUnder = (home: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const paths = yield* fs.readDirectory(home, { recursive: true })
		const files = yield* Effect.filter(paths, (path) =>
			Effect.map(fs.stat(`${home}/${path}`), (info) => info.type === "File")
		)
		return yield* Effect.forEach(files, (path) =>
			Effect.map(fs.readFileString(`${home}/${path}`), (text) => ({
				path,
				first: Arr.headNonEmpty(Str.split("\n")(text))
			}))
		)
	})
