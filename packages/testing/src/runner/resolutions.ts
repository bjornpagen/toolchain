import { subscribe } from "node:diagnostics_channel"
import { registerHooks } from "node:module"

/**
 * What a runner process resolved, and how a worker starts from its parent's: every module specifier a process resolves
 * (an import, a re-export, a dynamic import or a require of each module it loads), from the module that names it under
 * the process's conditions, to the URL and format Node answered. Node's resolver walks the file system for each one
 * (package.json scopes and exports, a stat and a realpath through pnpm's symlinks): 1,953 resolutions, about 40% of
 * the CPU an edullm worker takes to start with a warm compile cache, 4,559 of a grizzle worker's. A run's parent has
 * resolved, before its pool forks a worker, nearly all a worker will (99.2% of an edullm run's: the runner's own
 * modules, the runner config's, and every test module's, which it imports to discover properties). So each runner
 * process answers a resolution from what it was handed when it holds the key, and from Node's resolver otherwise,
 * keeping that answer too; the pool writes what its process holds to each worker's standard input (runner/pool.ts),
 * and a worker's entry installs it before the worker's own modules load (runner/worker-entry.ts). A load's process
 * (runner/load-entry.ts) is handed what its parent holds alike, and hands back what Node answered it (answeredChunk),
 * which its parent hands every later one (runner/loads.ts), since a load's parent imports no test module. An answer is Node's
 * own for that key, given earlier in the same run over the same files: a run never changes the files a resolution
 * reads (a mutant rewrites a module's text, never its path or a package.json), so a handed answer is the one Node
 * would give again. This module loads only Node's own, so its hooks are in place before any other module resolves: what
 * it loaded itself would resolve before them, its resolutions neither kept nor in the graph (named). It loaded arkregex,
 * whose entry names a chunk of its own: every import whose modules reach arkregex counted one module fewer than a fresh
 * process's (the budget consumer's sums module 304 of 305, 2026-12-09). So it reads its texts with a scanner of its own,
 * a character or a byte at a time, as Effect's String is no more its to load than arkregex, and follows the calls
 * that load its process's modules by Node's own channels (callsFollowed).
 */

/** What Node answered for a resolution: the module's URL, and its format, empty when Node named none. */
type Answer = Readonly<{ url: string; format: string }>

/** A resolution's conditions as its key holds them: each followed by a comma. */
const conditionsOf = (conditions: ReadonlyArray<string>): string => {
	let joined = ""
	for (const condition of conditions) {
		joined += `${condition},`
	}
	return joined
}

/**
 * Whether a text cannot stand in a line of resolutionsText, holding a tab or a line break: a specifier holding one (a
 * data: URL written over several lines) is resolved by Node each time, never kept.
 */
const isUnplain = (text: string): boolean => {
	for (let at = 0; at < text.length; at += 1) {
		if (text[at] === "\t" || text[at] === "\n") {
			return true
		}
	}
	return false
}

/** Whether `text` begins with `start`, compared a character at a time. */
const beginsWith = (text: string, start: string): boolean => {
	if (text.length < start.length) {
		return false
	}
	for (let at = 0; at < start.length; at += 1) {
		if (text[at] !== start[at]) {
			return false
		}
	}
	return true
}

/** Every resolution this process holds: those it was handed, and those Node answered here since. */
const known = new Map<string, Answer>()

/** The resolutions Node answered in this process, each in `known` too: what a load's process hands back. */
const answered = new Map<string, Answer>()

/**
 * The calls that load modules and are not yet settled, each the object Node's tracing channels state it with from its
 * start to its end (module.import, module.require): an import() or a require() made by a module that was not loading.
 * The modules a call loads are loading until it settles: an import() once its promise does, a require() once it
 * returns or throws.
 */
const unsettled = new Set<object>()

/** The call each module this process loaded was first loaded in, by the module's URL. */
const loadedIn = new Map<string, object>()

/**
 * Where Node stands in a call, as its tracing channels say: the call just started whose own specifier is not yet
 * resolved (`asked`, none once it is, or once the call's synchronous part ends without resolving one, as a require of a
 * module by its path does); whether an import() is linking, from its start to the end of its synchronous part, in which
 * Node resolves the import's module and then every static import of every module it loads for it, and runs no module;
 * and how many require() calls are under way, one inside another.
 */
const standing: { asked: object | undefined; linking: boolean; requiring: number } = {
	asked: undefined,
	linking: false,
	requiring: 0
}

/**
 * What made a resolution: a call's own specifier (`asked`, its call); a module's link to one it loads (`linked`: a
 * static import as an import() links, or as a require() of an ES module does); or nothing that loads (`bare`: an
 * import.meta.resolve or a require.resolve, and the re-exports Node reads ahead out of a CommonJS module's text).
 */
type Made =
	| Readonly<{ kind: "asked"; call: object }>
	| Readonly<{ kind: "linked" }>
	| Readonly<{ kind: "bare" }>

/** Whether `conditions` are a require()'s. */
const isRequired = (conditions: ReadonlyArray<string>): boolean => {
	for (const condition of conditions) {
		if (condition === "require") {
			return true
		}
	}
	return false
}

/** What made the resolution Node asks for now under `conditions` (Made), the call just started taken as resolved. */
const madeNow = (conditions: ReadonlyArray<string>): Made => {
	const call = standing.asked
	standing.asked = undefined
	if (call !== undefined) {
		return { kind: "asked", call }
	}
	return !isRequired(conditions) && (standing.linking || standing.requiring > 0)
		? { kind: "linked" }
		: { kind: "bare" }
}

/**
 * Follows Node's calls that load modules (standing, unsettled), by its tracing channels: an import()'s synchronous part
 * from `start` to `end` and its promise's settling (`asyncStart`, after `error` where it rejects), a require()'s whole
 * from `start` to `end`. A require() Node makes of a module by its path (a CommonJS module an ES module imports, run as
 * the import evaluates) resolves no specifier, and states no parent.
 */
const callsFollowed = (): void => {
	subscribe("tracing:module.import:start", (call) => {
		if (typeof call === "object" && call !== null) {
			standing.asked = call
			standing.linking = true
		}
	})
	subscribe("tracing:module.import:end", (call) => {
		if (standing.asked === call) {
			standing.asked = undefined
		}
		standing.linking = false
	})
	const settled = (call: unknown): void => {
		if (typeof call === "object" && call !== null) {
			unsettled.delete(call)
		}
	}
	subscribe("tracing:module.import:error", settled)
	subscribe("tracing:module.import:asyncStart", settled)
	subscribe("tracing:module.require:start", (call) => {
		standing.requiring += 1
		standing.asked =
			typeof call === "object" &&
			call !== null &&
			"parentFilename" in call &&
			typeof call.parentFilename === "string"
				? call
				: undefined
	})
	subscribe("tracing:module.require:end", (call) => {
		standing.requiring -= 1
		if (standing.asked === call) {
			standing.asked = undefined
		}
		settled(call)
	})
}

/**
 * The modules each module this process loaded names as it loads, by its URL: every URL a specifier of it resolved to
 * for Node to load (Made's `asked` and `linked`) while the call that first loaded it was unsettled (its static imports,
 * which Node resolves once, as it first loads the module, and what it requires or imports as its top level runs),
 * Node's builtins (`node:`) left out. What a module resolves once loaded is no part of it: an import() or a require()
 * it makes as a case runs, whose module Node loads in a call of its own, and a specifier it only resolves then. So a
 * module's names are a fact of its text and of what its top level does, the same in every process that loads it,
 * whatever that process loaded before and whatever its cases imported since.
 */
const named = new Map<string, Set<string>>()

/**
 * The modules each module this process loaded only resolves as it loads, by its URL: every URL a specifier of it
 * resolved to in that time for nothing to load (Made's `bare`), Node's builtins left out. An import counts each, as a
 * process that loaded nothing counts every URL its import resolves (budget.fixtures.ts COUNT_PROGRAM), and reaches
 * nothing through one: what such a module names it names in a load another module asked for, so an import that
 * followed it would count what its process had loaded before.
 */
const onlyResolved = new Map<string, Set<string>>()

/** The URL each `file:` specifier this process resolved resolved to: where an import by URL lands in `named`. */
const landed = new Map<string, string>()

/** `url` kept among `parent`'s in `graph`. */
const kept = (graph: Map<string, Set<string>>, parent: string, url: string): void => {
	const urls = graph.get(parent)
	if (urls === undefined) {
		graph.set(parent, new Set([url]))
	} else {
		urls.add(url)
	}
}

/**
 * A resolution of `specifier` from `parent` to `url`, made as `made` says, kept in the graph (named, onlyResolved,
 * landed). Where `parent` is loading, `url` is one it only resolves, or a name of its, then loaded in the call `parent`
 * is. Else, where it is a call's own specifier, that call is unsettled from here and `url` loaded in it, and no name
 * of `parent`'s, which only asked.
 */
const noted = (parent: string, specifier: string, url: string, made: Made): void => {
	if (beginsWith(url, "node:")) {
		return
	}
	if (beginsWith(specifier, "file:")) {
		landed.set(specifier, url)
	}
	const loading = loadedIn.get(parent)
	if (loading !== undefined && unsettled.has(loading)) {
		if (made.kind === "bare") {
			kept(onlyResolved, parent, url)
			return
		}
		if (!loadedIn.has(url)) {
			loadedIn.set(url, loading)
		}
		kept(named, parent, url)
		return
	}
	if (made.kind === "asked") {
		unsettled.add(made.call)
		if (!loadedIn.has(url)) {
			loadedIn.set(url, made.call)
		}
	}
}

/**
 * How many modules an import of the URL `href` loads, by the graph of what this process's modules name as they load
 * (named): the module itself and every module it reaches, and every module one of them only resolves as it loads
 * (onlyResolved), each once, Node's builtins left out: every URL a process that loaded nothing resolves as it imports
 * `href`. A count of the code alone: Node loads a module once, and its names are those it resolved in that load, so the
 * same import counts the same in a process that loaded nothing before it and in one that loaded most of it, on
 * whichever worker and after whatever cases (on 2026-12-25 a worker's count of one module ran from 528 to 1,285 by what
 * it had run before: every resolution of a module's was a name of it for the process's life, so runner/load.ts named
 * every test module its worker had imported, and each module that reaches it counted them all), where the process
 * installed its hooks before any module of the import's graph resolved (runner/worker-entry.ts, runner/cli-entry.ts).
 * None for a URL this process never resolved.
 */
export const modulesLoadedBy = (href: string): number => {
	const root = landed.get(href)
	if (root === undefined) {
		return 0
	}
	const counted = new Set([root])
	const reached = new Set([root])
	const pending = [root]
	for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
		for (const url of onlyResolved.get(next) ?? []) {
			counted.add(url)
		}
		for (const url of named.get(next) ?? []) {
			counted.add(url)
			if (!reached.has(url)) {
				reached.add(url)
				pending.push(url)
			}
		}
	}
	return counted.size
}

/**
 * Answers each resolution of this process from what it holds, and keeps each answer Node gives it, following the calls
 * that load its modules (callsFollowed). Installed once, as a process's first act (runner/cli-entry.ts,
 * runner/worker-entry.ts), so every module it loads after is resolved so.
 */
export const resolveKnown = (): void => {
	callsFollowed()
	registerHooks({
		resolve: (specifier, context, nextResolve) => {
			const parent = context.parentURL ?? ""
			const conditions = conditionsOf(context.conditions)
			const key = `${parent}\t${specifier}\t${conditions}`
			const made = madeNow(context.conditions)
			const held = known.get(key)
			if (held !== undefined) {
				noted(parent, specifier, held.url, made)
				return {
					url: held.url,
					format: held.format === "" ? undefined : held.format,
					shortCircuit: true
				}
			}
			const resolved = nextResolve(specifier, context)
			const answer: Answer = { url: resolved.url, format: resolved.format ?? "" }
			noted(parent, specifier, resolved.url, made)
			const fields = `${parent}${specifier}${conditions}${answer.url}${answer.format}`
			if (!isUnplain(fields)) {
				known.set(key, answer)
				answered.set(key, answer)
			}
			return resolved
		}
	})
}

/** Resolutions as text: a line each, the key's three fields, then the URL and the format. */
const resolutionsText = (resolutions: ReadonlyMap<string, Answer>): string => {
	let text = ""
	for (const [key, answer] of resolutions) {
		text += `${key}\t${answer.url}\t${answer.format}\n`
	}
	return text
}

/** The bytes resolutionsText ends a field and a line with: a tab, a line break. */
const TAB = 9
const LINE_BREAK = 10

/** Where the first tab of `bytes` at or after `from` and before `stop` stands; -1 where none does. */
const tabAt = (bytes: Uint8Array, from: number, stop: number): number => {
	const at = bytes.indexOf(TAB, from)
	return at === -1 || at >= stop ? -1 : at
}

/**
 * Takes the resolutions of a chunk's deflated text (resolutionsText) for this process to answer from, a line each of
 * exactly five fields, and answers those it did not hold before.
 */
const handed = (deflated: Uint8Array): ReadonlyMap<string, Answer> => {
	const bytes = process.getBuiltinModule("node:zlib").inflateRawSync(deflated)
	const fresh = new Map<string, Answer>()
	let start = 0
	while (start < bytes.length) {
		const ended = bytes.indexOf(LINE_BREAK, start)
		const stop = ended === -1 ? bytes.length : ended
		const first = tabAt(bytes, start, stop)
		const second = first === -1 ? -1 : tabAt(bytes, first + 1, stop)
		const third = second === -1 ? -1 : tabAt(bytes, second + 1, stop)
		const fourth = third === -1 ? -1 : tabAt(bytes, third + 1, stop)
		if (fourth !== -1 && tabAt(bytes, fourth + 1, stop) === -1) {
			const key = bytes.toString("utf8", start, third)
			if (!known.has(key)) {
				const answer = {
					url: bytes.toString("utf8", third + 1, fourth),
					format: bytes.toString("utf8", fourth + 1, stop)
				}
				known.set(key, answer)
				fresh.set(key, answer)
			}
		}
		start = stop + 1
	}
	return fresh
}

/** The bytes of a length, which come before what it counts: an unsigned 32-bit big-endian count of the bytes after it. */
const LENGTH_BYTES = 4

/** The length a framed text states at `at` of `bytes`. */
const lengthAt = (bytes: Uint8Array, at: number): number =>
	new DataView(bytes.buffer, bytes.byteOffset + at, LENGTH_BYTES).getUint32(0)

/**
 * A chunk of resolutions: their text (resolutionsText), deflated, after its length (payloadOf, its one framing). A
 * payload holds chunks one after another, and a process takes every one: a pool's payload is the one chunk of everything
 * its process holds, a load's the chunk of what its parent holds and each its earlier processes handed back.
 */
const chunkOf = (resolutions: ReadonlyMap<string, Answer>): Uint8Array =>
	payloadOf([process.getBuiltinModule("node:zlib").deflateRawSync(resolutionsText(resolutions))])

/** The chunk of every resolution this process holds. */
export const knownChunk = (): Uint8Array => chunkOf(known)

/** The chunk of the resolutions Node answered in this process: what a load's process hands back (runner/load-child.ts). */
export const answeredChunk = (): Uint8Array => chunkOf(answered)

/**
 * `parts` after the length of them all: a chunk, its deflated text the one part; or the payload a child of the runner's
 * is handed on its standard input, the bytes of whole chunks in order (a chunk this process made, or one a load's
 * process handed back, in the parts its pipe delivered it in). Deflated, an edullm run's 525 KB of text fits a socket's buffer, so a pool's write of its payload
 * to a new worker completes at once; and with its length first a child reads exactly that much and never waits for its
 * parent to close the stream. A load's process ended as it handed back fails the load by its exit, and its cut chunk
 * every process after it, as they read it.
 */
export const payloadOf = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
	const joined = concatenated(parts)
	const payload = new Uint8Array(LENGTH_BYTES + joined.length)
	new DataView(payload.buffer).setUint32(0, joined.length)
	payload.set(joined, LENGTH_BYTES)
	return payload
}

/** The bytes of `parts`, in order, as one array. */
const concatenated = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
	let length = 0
	for (const part of parts) {
		length += part.length
	}
	const joined = new Uint8Array(length)
	let at = 0
	for (const part of parts) {
		joined.set(part, at)
		at += part.length
	}
	return joined
}

/**
 * What the frames (payloadOf's) that `parts` hold one after another frame, in order: each whole one, and none of a last
 * one cut short, as a process ended while writing it leaves it.
 */
export const framesOf = (parts: ReadonlyArray<Uint8Array>): ReadonlyArray<Uint8Array> => {
	const bytes = concatenated(parts)
	const frames: Array<Uint8Array> = []
	let at = 0
	while (at + LENGTH_BYTES <= bytes.length) {
		const end = at + LENGTH_BYTES + lengthAt(bytes, at)
		if (end > bytes.length) {
			return frames
		}
		frames.push(bytes.subarray(at + LENGTH_BYTES, end))
		at = end
	}
	return frames
}

/** Every resolution this process holds, as the payload a pool hands each of its workers: one chunk. */
export const resolutionsPayload = (): Uint8Array => payloadOf([knownChunk()])

/** Reads exactly `length` bytes from the descriptor `fd`, blocking until they come. */
const readExactly = (fd: number, length: number): Uint8Array => {
	const fs = process.getBuiltinModule("node:fs")
	const bytes = new Uint8Array(length)
	for (let read = 0; read < length;) {
		const got = fs.readSync(fd, bytes, read, length - read, null)
		if (got === 0) {
			throw new Error(`the resolutions payload ended after ${read} of its ${length} bytes`)
		}
		read += got
	}
	return bytes
}

/**
 * Takes the resolutions of a payload (payloadOf) read from the descriptor `fd` for this process to answer from: its
 * length, then exactly that many bytes, each chunk of them inflated in turn.
 */
export const handedFrom = (fd: number): void => {
	for (const deflated of framesOf([readExactly(fd, lengthAt(readExactly(fd, LENGTH_BYTES), 0))])) {
		handed(deflated)
	}
}

/**
 * Takes the chunks a load's process handed back (answeredChunk) into this process's resolutions, and answers the chunk
 * of those this process did not hold, none where it held them all: what a load's parent hands every later process
 * (runner/loads.ts), so a process is handed each resolution once, however many of its earlier processes, started
 * together, each resolved it.
 */
export const freshChunksOf = (chunks: ReadonlyArray<Uint8Array>): ReadonlyArray<Uint8Array> => {
	const fresh = new Map<string, Answer>()
	for (const deflated of framesOf(chunks)) {
		for (const [key, answer] of handed(deflated)) {
			fresh.set(key, answer)
		}
	}
	return fresh.size === 0 ? [] : [chunkOf(fresh)]
}
