import { Array as Arr, Option, String as Str } from "effect"
import type { Observation } from "#runner/observe.ts"
import type { EndedRecord } from "#runner/record-reading.ts"
import type { RecordedLine } from "#runner/recorder.ts"
import {
	type ChildActs,
	type KeyedRead,
	type Made,
	ownedOut,
	straceActsOf,
	straceSoFarOf
} from "#runner/strace.ts"

/**
 * What a child the guard watched did (runner/observe.ts), read off its record directory once it has exited: the record
 * its Node processes' recorders appended (runner/recorder.ts), where the child is Node, and the trace of each process of
 * its tree strace traced (runner/strace.ts); its acts are their reads and makings joined, its own data taken out
 * (ownedOut), and its first observation past every key, if any: one a recorder told, or a Node child whose recorder
 * never started (a child whose reads are then not known).
 */

/** A child's record directory as the guard read it: whether the child is Node, its record file's text, its traces' texts. */
export type ChildRecord = Readonly<{
	node: boolean
	record: string | undefined
	traces: ReadonlyArray<string>
}>

/** What a child did, by its record directory (ChildRecord): its acts, and its first observation past every key. */
export type ChildOutcome = Readonly<{ acts: ChildActs; observation: Observation | undefined }>

/**
 * A recorded line of a kind and its fields, as the recorder wrote it (runner/recorder.ts RecordedLine), with how many
 * fields it took; none where the text there is no line of a record's (a recorder of another toolchain's, or a write
 * cut short).
 */
const lineAt = (
	fields: ReadonlyArray<string>,
	at: number
): Option.Option<Readonly<{ line: RecordedLine; taken: number }>> => {
	const kind = fields[at] ?? ""
	const first = fields[at + 1] ?? ""
	const second = fields[at + 2] ?? ""
	const third = fields[at + 3] ?? ""
	if (kind === "installed" && (first === "first" || first === "late")) {
		return Option.some({ line: [kind, first], taken: 2 })
	}
	if (
		(kind === "file" || kind === "directory" || kind === "presence" || kind === "link") &&
		(first === "absent" || first === "present")
	) {
		return Option.some({ line: [kind, first, second], taken: 3 })
	}
	if (kind === "made" && (second === "file" || second === "directory")) {
		return Option.some({ line: [kind, first, second], taken: 3 })
	}
	if (kind === "observed" && (first === "read" || first === "child")) {
		return Option.some({ line: [kind, first, second, third], taken: 4 })
	}
	return Option.none()
}

/**
 * The lines of a record, each as its recorder wrote it, its fields NUL-separated and NUL-ended: each line all of whose
 * fields ended, in order, up to the first that did not (a child killed mid-write, or one still writing) or is no line;
 * and how many of the text's characters those lines take (`taken`), where a reading of a live child's record goes on.
 */
export const linesOf = (
	text: string
): Readonly<{ lines: ReadonlyArray<RecordedLine>; taken: number }> => {
	const fields = Str.split("\u0000")(text)
	const ended = fields.length - 1
	const lines: Array<RecordedLine> = []
	let taken = 0
	for (let at = 0; at < ended;) {
		const found = lineAt(fields, at)
		if (Option.isNone(found) || at + found.value.taken > ended) {
			return { lines, taken }
		}
		lines.push(found.value.line)
		for (const end = at + found.value.taken; at < end; at += 1) {
			taken += (fields[at] ?? "").length + 1
		}
	}
	return { lines, taken }
}

/** The acts and observation of a record's lines, and whether any recorder of it started. */
const recordedOf = (
	lines: ReadonlyArray<RecordedLine>
): Readonly<{ acts: ChildActs; observation: Observation | undefined; started: boolean }> => {
	const reads: Array<KeyedRead> = []
	const made: Array<Made> = []
	let observation: Observation | undefined
	let started = false
	for (const line of lines) {
		switch (line[0]) {
			case "installed":
				started = true
				break
			case "made":
				made.push({ path: line[1], directory: line[2] === "directory" })
				break
			case "observed":
				observation =
					observation ??
					(line[1] === "read"
						? { kind: "read", call: line[2], path: line[3] }
						: { kind: "child", call: line[2], command: line[3] })
				break
			case "file":
			case "directory":
			case "presence":
			case "link":
				reads.push({ kind: line[0], path: line[2], outcome: line[1] })
				break
		}
	}
	return { acts: { reads, made }, observation, started }
}

/** A Node child's first observation where no recorder of it started (its record empty or gone): its reads are not known. */
const unstartedOf = (node: boolean, started: boolean): Observation | undefined =>
	node && !started
		? { kind: "child", call: "a Node child whose recorder never started", command: "node" }
		: undefined

/**
 * What a child did, read off its record directory read whole (ChildRecord): its Node processes' records' acts and each
 * trace's, joined, its own data taken out; its first observation, a Node child with no recorder started (its record
 * empty or gone) among them. The guard reads a directory as it grows (runner/record-reading.ts), never whole, and ends
 * with endedOutcomeOf; a trace read whole is a test's oracle of that reading.
 */
export const childOutcomeOf = (record: ChildRecord): ChildOutcome => {
	const recorded = recordedOf(record.record === undefined ? [] : linesOf(record.record).lines)
	const traced = Arr.map(record.traces, straceActsOf)
	const acts = ownedOut({
		reads: Arr.flatMap([recorded.acts, ...traced], (one) => one.reads),
		made: Arr.flatMap([recorded.acts, ...traced], (one) => one.made)
	})
	return { acts, observation: recorded.observation ?? unstartedOf(record.node, recorded.started) }
}

/**
 * What a live child's record holds from where its last reading stopped (`text`, its record past that point): the acts
 * and first observation of its lines that have ended, whether any of them is a recorder's start, and how many bytes of
 * the text, encoded as the record holds it (UTF-8), they take, where the next reading goes on. The guard reads a
 * child's record directory so as it grows (runner/record-reading.ts readOn), each trace in it as far as it goes
 * (runner/strace.ts TraceSoFar), so the reads a child that outlives a unit made up to the unit's drain are the unit's,
 * keyed, and once it exits reads the rest (endedOutcomeOf).
 */
export type RecordSoFar = Readonly<{
	acts: ChildActs
	observation: Observation | undefined
	started: boolean
	taken: number
}>

/** A live Node child's record from where its last reading stopped (RecordSoFar). */
const recordSoFarOf = (text: string): RecordSoFar => {
	const { lines, taken } = linesOf(text)
	const recorded = recordedOf(lines)
	return {
		acts: recorded.acts,
		observation: recorded.observation,
		started: recorded.started,
		taken: new TextEncoder().encode(Str.slice(0, taken)(text)).length
	}
}

/**
 * What an ended child did, by what its record directory held since the guard last took its acts (EndedRecord): those
 * acts, its own data taken out (ownedOut), and their first observation, or, for a Node child no recorder of which ever
 * started, that its reads are not known.
 */
export const endedOutcomeOf = (record: EndedRecord): ChildOutcome => ({
	acts: ownedOut(record.acts),
	observation: record.observation ?? unstartedOf(record.node, record.started)
})

/**
 * The reader of a watched child's record directory the guard is given (runner/observe.ts guardChildren,
 * runner/record-reading.ts ChildReader): a live child's record so far (recordSoFarOf) and each of its traces so far
 * (runner/strace.ts straceSoFarOf), and what an ended child did (endedOutcomeOf).
 */
export const childReader = {
	recordSoFar: recordSoFarOf,
	traceSoFar: straceSoFarOf,
	ended: endedOutcomeOf
} as const
