import type { ChildOutcome, RecordSoFar } from "#runner/child-record.ts"
import { RECORD_FILE } from "#runner/intercept.ts"
import type { Observation } from "#runner/observe.ts"
import {
	type ChildActs,
	type KeyedRead,
	type Made,
	readKeyOf,
	type TraceSoFar,
	type Unfinished
} from "#runner/strace.ts"

/**
 * A watched child's record directory read as it grows (runner/observe.ts): each file of it, its record (a Node child's
 * recorders', runner/recorder.ts) and each strace trace (runner/strace.ts), read on from the byte its last reading
 * stopped at, in pieces no longer than the buffer the reading is handed, every byte of it read once over the child's
 * life, by the readings while it runs and by its last as it ends alike; the bytes past a file's last ended line (a
 * record's NUL-ended fields, a trace's newline-ended lines) carried to the next reading, and a trace's calls another
 * thread interrupted carried as unfinished to the reading where they resume. What the readings found is kept, each
 * read and each making once, until the guard takes it (readingTaken, at each drain) or the child ends (readingEnded).
 * So a child that runs for as long as its unit, writing gigabytes of trace (metis's syzkaller-callers
 * readers/api-2-reversal's sandboxed server, 2.5 to 4 MB a second for minutes, lane ISEE-PARTS 2026-12-05), costs a
 * reading at most its buffer and a line, never its trace as one string, which passed V8's longest (0x1fffffe8
 * characters) and killed its worker with ERR_STRING_TOO_LONG where its end read every trace whole from its first byte.
 * This module loads only Node's own and the guard's modules, which load nothing else, as the guard must
 * (runner/observe.ts).
 */

/**
 * What reads a watched child's record directory (runner/child-record.ts childReader), handed the guard once a worker's
 * own modules have loaded: the lines of a record (`recordSoFar`) and of a trace (`traceSoFar`) from where the last
 * reading's lines ended, each handed text that ends where a line may (a NUL, a newline); and what an ended child did
 * (`ended`), from what its directory held since the guard last took it.
 */
export type ChildReader = Readonly<{
	recordSoFar: (text: string) => RecordSoFar
	traceSoFar: (text: string, unfinished: Unfinished) => TraceSoFar
	ended: (record: EndedRecord) => ChildOutcome
}>

/**
 * What an ended child's record directory held since the guard last took what it read (readingEnded): whether the child
 * is Node, the reads and makings of its lines read since (ChildActs), each once, its own data still among them, their
 * first observation, whether any recorder of the child started over its whole life, and the names of its traces.
 */
export type EndedRecord = Readonly<{
	node: boolean
	acts: ChildActs
	observation: Observation | undefined
	started: boolean
	traces: ReadonlyArray<string>
}>

/** How far a file of a record directory is read: its bytes read, those past its last ended line, a trace's unfinished calls. */
type FileReading = { at: number; carried: Uint8Array; unfinished: Unfinished }

/**
 * A record directory read so far: each file's reading, by its name; the reads and makings its lines held since the guard
 * last took them, each once (by readKeyOf, and by its path and kind); their first observation; and whether any recorder
 * of the child started, over its whole life.
 */
export type DirectoryReading = {
	readonly files: Map<string, FileReading>
	readonly reads: Map<string, KeyedRead>
	readonly made: Map<string, Made>
	observation: Observation | undefined
	started: boolean
}

/** A record directory not read yet. */
export const directoryReading = (): DirectoryReading => ({
	files: new Map(),
	reads: new Map(),
	made: new Map(),
	observation: undefined,
	started: false
})

/** A file of a record directory, open: its size as it was opened, and its bytes from `at` read into `into`, how many. */
export type RecordFile = Readonly<{ size: number; readAt: (into: Uint8Array, at: number) => number }>

/** A record directory as a reading reads it: its files' names, and a file opened for `use`, closed after. */
export type RecordFiles = Readonly<{
	names: () => ReadonlyArray<string>
	opened: (name: string, use: (file: RecordFile) => void) => void
}>

/** A record's field's end, and a trace's line's: where a reading may stop. */
const NUL = 0
const NEWLINE = 10

const decoder = new TextDecoder()

/** No bytes: a file's carry with nothing past its last ended line. */
const NOTHING = new Uint8Array(0)

/** A reading's acts kept: each read once by its key, each making once by its path and kind. */
const kept = (reading: DirectoryReading, acts: ChildActs): void => {
	for (const read of acts.reads) {
		reading.reads.set(readKeyOf(read), read)
	}
	for (const one of acts.made) {
		reading.made.set(`${one.directory ? "directory" : "file"}\u0000${one.path}`, one)
	}
}

/**
 * `bytes`, the file `name`'s next bytes past its reading, read: the lines that end in its carry and them handed the
 * reader, their acts kept, the rest carried. `bytes` may be the reading's own buffer, which the next piece overwrites,
 * so nothing keeps it.
 */
const takenIn = (
	reading: DirectoryReading,
	name: string,
	bytes: Uint8Array,
	reader: ChildReader
): void => {
	const file = reading.files.get(name) ?? { at: 0, carried: NOTHING, unfinished: new Map() }
	reading.files.set(name, file)
	file.at += bytes.length
	const joined =
		file.carried.length === 0 ? bytes : new Uint8Array(file.carried.length + bytes.length)
	if (joined !== bytes) {
		joined.set(file.carried, 0)
		joined.set(bytes, file.carried.length)
	}
	if (name === RECORD_FILE) {
		const end = joined.lastIndexOf(NUL) + 1
		if (end === 0) {
			file.carried = joined.slice()
			return
		}
		const soFar = reader.recordSoFar(decoder.decode(joined.subarray(0, end)))
		file.carried = joined.slice(soFar.taken)
		kept(reading, soFar.acts)
		reading.observation = reading.observation ?? soFar.observation
		reading.started = reading.started || soFar.started
		return
	}
	const end = joined.lastIndexOf(NEWLINE) + 1
	if (end > 0) {
		const soFar = reader.traceSoFar(decoder.decode(joined.subarray(0, end)), file.unfinished)
		file.unfinished = soFar.unfinished
		kept(reading, soFar.acts)
	}
	file.carried = joined.slice(end)
}

/**
 * Every file of a record directory read on from where its last reading stopped to its size as it is opened now, in
 * pieces of at most `buffer`'s length read into it (takenIn): each byte of each file read once over every reading.
 */
export const readOn = (
	files: RecordFiles,
	reading: DirectoryReading,
	buffer: Uint8Array,
	reader: ChildReader
): void => {
	for (const name of files.names()) {
		files.opened(name, (file) => {
			for (let at = reading.files.get(name)?.at ?? 0; at < file.size; ) {
				const read = file.readAt(buffer.subarray(0, Math.min(buffer.length, file.size - at)), at)
				if (read === 0) {
					return
				}
				takenIn(reading, name, buffer.subarray(0, read), reader)
				at += read
			}
		})
	}
}

/** How far each file of a record directory has been read, by its name: its bytes read. */
export const readTo = (reading: DirectoryReading): ReadonlyMap<string, number> =>
	new Map([...reading.files].map(([name, file]) => [name, file.at]))

/**
 * What a record directory's lines held since the guard last took them (a drain's): its reads and makings, each once,
 * and their first observation, taken from the reading.
 */
export const readingTaken = (
	reading: DirectoryReading
): Readonly<{ acts: ChildActs; observation: Observation | undefined }> => {
	const taken = {
		acts: { reads: [...reading.reads.values()], made: [...reading.made.values()] },
		observation: reading.observation
	}
	reading.reads.clear()
	reading.made.clear()
	reading.observation = undefined
	return taken
}

/**
 * What an ended child did since the guard last took what its directory held (ChildReader ended): read to its end, each
 * trace's line strace left unended (a child killed as it wrote) read as a line, as a trace read whole reads its last
 * (runner/strace.ts straceActsOf); a record's unended line is none, as a record read whole drops it
 * (runner/child-record.ts linesOf).
 */
export const readingEnded = (
	reading: DirectoryReading,
	node: boolean,
	reader: ChildReader
): ChildOutcome => {
	const traces: Array<string> = []
	for (const [name, file] of reading.files) {
		if (name === RECORD_FILE) {
			continue
		}
		traces.push(name)
		if (file.carried.length > 0) {
			kept(reading, reader.traceSoFar(`${decoder.decode(file.carried)}\n`, file.unfinished).acts)
			file.carried = NOTHING
		}
	}
	const taken = readingTaken(reading)
	return reader.ended({ node, ...taken, started: reading.started, traces })
}
