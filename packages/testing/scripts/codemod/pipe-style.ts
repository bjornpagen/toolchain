import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { regex } from "arkregex"
import {
	Array as Arr,
	Console,
	Deferred,
	Effect,
	FileSystem,
	Number as Num,
	Option,
	Order,
	Path,
	Queue,
	Ref,
	Result,
	Schema,
	Stream,
	String as Str
} from "effect"
import { Command, Flag } from "effect/cli"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

/**
 * `node packages/testing/scripts/codemod/pipe-style.ts --tsc <tsc> --project <dir>`: rewrites, in place, every nested
 * call that @effect/tsgo's missedPipeableOpportunity reports in the project of `<dir>` (its tsconfig.json) into the
 * pipe form, with the fix the Effect language server offers for it ("Convert to pipe style"). `<tsc>` is the
 * Effect-patched tsc the project installs (its node_modules/.bin/tsc, patched by `effect-tsgo patch`): the project is
 * checked with it once to find the modules holding a report, and each such module is opened in its language server
 * (`tsc --lsp --stdio`), every fix that overlaps no other applied, and the module read again, until it holds no report
 * or no report of it has a fix this applies. A fix whose replaced text holds a comment its new text drops is not
 * applied: it is listed, with its module and line, for a person. The fix writes its pipe on one line: format the modules
 * it wrote with the repository's formatter afterwards, and check the project again, since a pipe may infer less than the
 * nested calls did (an empty array's element type, say), which the check names.
 */

/** The diagnostic this rewrites, as the language server's messages end with its name. */
const DIAGNOSTIC = "effect(missedPipeableOpportunity)"

/** The title of the language server's fix for it. */
const FIX_TITLE = "Convert to pipe style"

/** The line of a check's output that opens a diagnostic: its module, relative to the project, then its position. */
const diagnosticHead = regex("^(.+)\\(\\d+,\\d+\\): error TS\\d+: ")

/** A comment of a span of TypeScript, as the fix's comment guard reads it. */
const comment = regex("//[^\\n]*|/\\*[\\s\\S]*?\\*/", "g")

/** What ends a message's header in the language server protocol's framing. */
const HEADER_END = "\r\n\r\n"

const contentLength = regex("Content-Length: (\\d+)")

/** A position of the language server protocol: a line and a UTF-16 column, both from 0. */
const Position = Schema.Struct({ line: Schema.Int, character: Schema.Int })

const Range = Schema.Struct({ start: Position, end: Position })

const TextEdit = Schema.Struct({ range: Range, newText: Schema.String })

/** A diagnostic as the server reports it: what this reads of it, beside the whole report it is sent back as. */
const Diagnostic = Schema.Struct({ range: Range, message: Schema.String })

const DiagnosticReport = Schema.Struct({ items: Schema.Array(Schema.Unknown) })

const CodeActions = Schema.Struct({
	title: Schema.String,
	edit: Schema.Struct({
		changes: Schema.Record(Schema.String, Schema.Array(TextEdit)).pipe(Schema.optionalKey)
	}).pipe(Schema.optionalKey)
}).pipe(Schema.Array, Schema.NullOr)

/** A message the server sends: a reply to a request of this client, a request of its own, or a notification. */
const Incoming = Schema.fromJsonString(
	Schema.Union([
		Schema.Struct({ id: Schema.Union([Schema.Int, Schema.String]), method: Schema.String }),
		Schema.Struct({ method: Schema.String }),
		Schema.Struct({ id: Schema.Int, result: Schema.Unknown }),
		Schema.Struct({ id: Schema.Int, error: Schema.Struct({ message: Schema.String }) })
	])
)

const Outgoing = Schema.fromJsonString(Schema.Unknown)

/** The language server refused a request, or answered one in a form this does not read. */
class ServerFailure extends Schema.TaggedError<ServerFailure, { readonly brand: unique symbol }>()(
	"ServerFailure",
	{ detail: Schema.String }
) {}

/** A fix as it is applied: the span of the module's text it replaces and its text. */
type Fix = Readonly<{ start: number; end: number; text: string }>

/** What the server offers for a report: a fix this applies, or why none applies. */
type Offered = Readonly<{ kind: "fix"; fix: Fix } | { kind: "left"; why: string }>

/** A report no fix of this applies to: its module, its 1-based line, and why. */
type Left = Readonly<{ file: string; line: number; why: string }>

/** A module as the rewrite leaves it: its text, the fixes applied, and the reports left for a person. */
type Rewritten = Readonly<{ text: string; fixed: number; left: ReadonlyArray<Left> }>

/** The framed messages a buffer of the server's output completes, and what is left of it. */
const framed = (buffer: string): Readonly<{ rest: string; messages: ReadonlyArray<string> }> => {
	const end = Str.indexOf(HEADER_END)(buffer)
	if (Option.isNone(end)) {
		return { rest: buffer, messages: [] }
	}
	const length = contentLength.exec(Str.slice(0, end.value)(buffer))
	const encoder = new TextEncoder()
	const body = encoder.encode(Str.slice(end.value + HEADER_END.length)(buffer))
	if (length === null || body.length < Number(length[1])) {
		return { rest: buffer, messages: [] }
	}
	const decoder = new TextDecoder()
	const next = framed(decoder.decode(body.subarray(Number(length[1]))))
	return {
		rest: next.rest,
		messages: [decoder.decode(body.subarray(0, Number(length[1]))), ...next.messages]
	}
}

/** The offset in `text` of each line's start. */
const lineStartsOf = (text: string): ReadonlyArray<number> =>
	Arr.scan(Str.split("\n")(text), 0, (start, line) => start + line.length + 1)

const offsetOf = (lineStarts: ReadonlyArray<number>, position: typeof Position.Type): number =>
	Option.getOrElse(Arr.get(lineStarts, position.line), () => 0) + position.character

/** The comments of `text`, trimmed. */
const commentsOf = (text: string): ReadonlyArray<string> =>
	Arr.map(Arr.fromIterable(Str.matchAll(comment)(text)), (match) => Str.trim(match[0]))

/** The fixes of `fixes` that overlap no other taken before them, from the module's end. */
const disjoint = (fixes: ReadonlyArray<Fix>): ReadonlyArray<Fix> =>
	Arr.reduce(
		Arr.sort(
			fixes,
			Order.combine(
				Order.mapInput(Order.flip(Order.Number), (fix: Fix) => fix.start),
				Order.mapInput(Order.Number, (fix: Fix) => fix.end)
			)
		),
		Arr.empty<Fix>(),
		(taken, fix) =>
			Arr.every(taken, (other) => fix.end <= other.start || fix.start >= other.end)
				? [...taken, fix]
				: taken
	)

/** `text` with each of `fixes` applied, none overlapping another and ordered from the module's end. */
const applied = (text: string, fixes: ReadonlyArray<Fix>): string =>
	Arr.reduce(
		fixes,
		text,
		(written, fix) => `${Str.slice(0, fix.start)(written)}${fix.text}${Str.slice(fix.end)(written)}`
	)

/** The language server of the Effect-patched tsc at `tsc`, started in `project`, initialized, for as long as the
 * scope lasts. */
const serverOf = Effect.fn("serverOf")(function* (tsc: string, project: string) {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const path = yield* Path.Path
	const outbox = yield* Queue.unbounded<Uint8Array>()
	const pending = yield* Ref.make(new Map<number, Deferred.Deferred<unknown, ServerFailure>>())
	const ids = yield* Ref.make(0)
	const handle = yield* spawner.spawn(
		ChildProcess.make(tsc, ["--lsp", "--stdio"], {
			cwd: project,
			stdin: Stream.fromQueue(outbox),
			stderr: "ignore"
		})
	)
	const send = (message: unknown) =>
		Schema.encodeEffect(Outgoing)(message).pipe(
			Effect.flatMap((text) =>
				Queue.offer(
					outbox,
					new TextEncoder().encode(
						`Content-Length: ${new TextEncoder().encode(text).length}${HEADER_END}${text}`
					)
				)
			),
			Effect.orDie
		)
	const answer = (id: number, outcome: Effect.Effect<unknown, ServerFailure>) =>
		Ref.get(pending).pipe(
			Effect.flatMap((waiting) =>
				Option.match(Option.fromUndefinedOr(waiting.get(id)), {
					onNone: () => Effect.void,
					onSome: (deferred) => Deferred.completeWith(deferred, outcome)
				})
			)
		)
	const dispatch = (text: string) =>
		Schema.decodeEffect(Incoming)(text).pipe(
			Effect.flatMap((message) => {
				if ("method" in message) {
					return "id" in message
						? send({
								jsonrpc: "2.0",
								id: message.id,
								result: message.method === "workspace/configuration" ? [] : null
							})
						: Effect.void
				}
				return "result" in message
					? answer(message.id, Effect.succeed(message.result))
					: answer(message.id, Effect.fail(ServerFailure.make({ detail: message.error.message })))
			}),
			Effect.orDie
		)
	yield* handle.stdout.pipe(
		Stream.decodeText,
		Stream.mapAccum(
			() => "",
			(buffer, chunk) => {
				const { rest, messages } = framed(`${buffer}${chunk}`)
				return [rest, messages]
			}
		),
		Stream.runForEach(dispatch),
		Effect.forkScoped
	)
	const request = (method: string, params: unknown) =>
		Effect.gen(function* () {
			const id = yield* Ref.updateAndGet(ids, Num.increment)
			const deferred = yield* Deferred.make<unknown, ServerFailure>()
			yield* Ref.update(pending, (waiting) => waiting.set(id, deferred))
			yield* send({ jsonrpc: "2.0", id, method, params })
			return yield* Deferred.await(deferred)
		})
	const notify = (method: string, params: unknown) => send({ jsonrpc: "2.0", method, params })
	const root = yield* path.toFileUrl(project).pipe(Effect.orDie)
	yield* request("initialize", {
		processId: null,
		rootUri: root.href,
		capabilities: {
			textDocument: {
				diagnostic: { dynamicRegistration: false },
				publishDiagnostics: {},
				codeAction: {
					codeActionLiteralSupport: {
						codeActionKind: { valueSet: ["", "quickfix", "refactor", "source"] }
					},
					dataSupport: true
				}
			},
			workspace: { workspaceEdit: { documentChanges: false }, configuration: true }
		}
	})
	yield* notify("initialized", {})
	return { request, notify }
})

type Server = Effect.Success<ReturnType<typeof serverOf>>

/** The reports of `uri` as the server reads its text now, each beside the whole report it is sent back as. */
const reportsOf = (server: Server, uri: string) =>
	server.request("textDocument/diagnostic", { textDocument: { uri } }).pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(DiagnosticReport)),
		Effect.flatMap((report) =>
			Effect.forEach(report.items, (item) =>
				Effect.map(Schema.decodeUnknownEffect(Diagnostic)(item), (read) => ({ read, item }))
			)
		),
		Effect.mapBoth({
			onSuccess: Arr.filter(({ read }) => Str.includes(DIAGNOSTIC)(read.message)),
			onFailure: (cause) => ServerFailure.make({ detail: `${uri}'s reports: ${String(cause)}` })
		})
	)

/** The fix the server offers for `report` of `uri`, as `text` holds it, or why none applies. */
const fixOf = (
	server: Server,
	uri: string,
	text: string,
	report: Readonly<{ read: typeof Diagnostic.Type; item: unknown }>
) =>
	server
		.request("textDocument/codeAction", {
			textDocument: { uri },
			range: report.read.range,
			context: { diagnostics: [report.item], only: ["quickfix"] }
		})
		.pipe(
			Effect.flatMap(Schema.decodeUnknownEffect(CodeActions)),
			Effect.mapBoth({
				onFailure: (cause) => ServerFailure.make({ detail: `${uri}'s fixes: ${String(cause)}` }),
				onSuccess: (actions): Offered => {
					const edits = Option.fromNullOr(actions).pipe(
						Option.flatMap(Arr.findFirst((action) => action.title === FIX_TITLE)),
						Option.flatMap((action) => Option.fromUndefinedOr(action.edit?.changes?.[uri]))
					)
					if (Option.isNone(edits)) {
						return { kind: "left", why: `no "${FIX_TITLE}" fix is offered` }
					}
					const [edit, ...more] = edits.value
					if (edit === undefined || Arr.isReadonlyArrayNonEmpty(more)) {
						return { kind: "left", why: `its fix holds ${edits.value.length} edits` }
					}
					const lineStarts = lineStartsOf(text)
					const start = offsetOf(lineStarts, edit.range.start)
					const end = offsetOf(lineStarts, edit.range.end)
					const kept = commentsOf(edit.newText)
					const dropped = Arr.filter(
						commentsOf(Str.slice(start, end)(text)),
						(c) => !Arr.contains(kept, c)
					)
					return Arr.isReadonlyArrayNonEmpty(dropped)
						? { kind: "left", why: `its fix drops the comments ${Arr.join(dropped, " ")}` }
						: { kind: "fix", fix: { start, end, text: edit.newText } }
				}
			})
		)

/** `text`, the module of `uri` at `version` in the server, with every fix of its reports applied, round after round. */
const rewrittenFrom = (
	server: Server,
	file: string,
	uri: string,
	text: string,
	version: number,
	fixed: number
): Effect.Effect<Rewritten, ServerFailure> =>
	Effect.gen(function* () {
		const reports = yield* reportsOf(server, uri)
		const offers = yield* Effect.forEach(reports, (report) =>
			Effect.map(fixOf(server, uri, text, report), (offered) => ({ report, offered }))
		)
		const taken = disjoint(
			Arr.filterMap(offers, ({ offered }) =>
				offered.kind === "fix" ? Result.succeed(offered.fix) : Result.failVoid
			)
		)
		if (!Arr.isReadonlyArrayNonEmpty(taken)) {
			return {
				text,
				fixed,
				left: Arr.filterMap(offers, ({ report, offered }) =>
					offered.kind === "left"
						? Result.succeed({ file, line: report.read.range.start.line + 1, why: offered.why })
						: Result.failVoid
				)
			}
		}
		const next = applied(text, taken)
		yield* server.notify("textDocument/didChange", {
			textDocument: { uri, version: version + 1 },
			contentChanges: [{ text: next }]
		})
		return yield* rewrittenFrom(server, file, uri, next, version + 1, fixed + taken.length)
	})

/** The modules of the project at `project` holding a report, as its check with `tsc` names them. */
const reportedModules = Effect.fn("reportedModules")(function* (tsc: string, project: string) {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const path = yield* Path.Path
	const handle = yield* spawner.spawn(
		ChildProcess.make(tsc, ["--noEmit", "--pretty", "false", "-p", "tsconfig.json"], {
			cwd: project,
			stdin: "ignore",
			stderr: "inherit"
		})
	)
	const output = yield* handle.stdout.pipe(Stream.decodeText, Stream.mkString)
	const lines = Str.split("\n")(output)
	const heads = Arr.filterMap(lines, (line, index) =>
		Option.match(Option.fromNullishOr(diagnosticHead.exec(line)), {
			onNone: () => Result.failVoid,
			onSome: (head) => Result.succeed({ index, module: head[1] })
		})
	)
	const reported = Arr.filter(heads, (head, at) => {
		const until = Option.match(Arr.get(heads, at + 1), {
			onNone: () => lines.length,
			onSome: (next) => next.index
		})
		return Arr.some(
			Arr.take(Arr.drop(lines, head.index), until - head.index),
			Str.includes(DIAGNOSTIC)
		)
	})
	return Arr.map(Arr.dedupe(Arr.map(reported, (head) => head.module)), (module) =>
		path.resolve(project, module)
	)
}, Effect.scoped)

const run = Effect.fn("pipeStyle")(function* (input: Readonly<{ tsc: string; project: string }>) {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const tsc = path.resolve(input.tsc)
	const project = path.resolve(input.project)
	const modules = yield* reportedModules(tsc, project)
	const server = yield* serverOf(tsc, project)
	const rewritten = yield* Effect.forEach(modules, (file) =>
		Effect.gen(function* () {
			const uri = (yield* path.toFileUrl(file).pipe(Effect.orDie)).href
			const text = yield* fs.readFileString(file)
			yield* server.notify("textDocument/didOpen", {
				textDocument: { uri, languageId: "typescript", version: 1, text }
			})
			const module = yield* rewrittenFrom(server, file, uri, text, 1, 0)
			yield* server.notify("textDocument/didClose", { textDocument: { uri } })
			if (module.text !== text) {
				yield* fs.writeFileString(file, module.text)
			}
			yield* Console.log(`${module.fixed}\t${path.relative(project, file)}`)
			return module
		})
	)
	const left = Arr.flatMap(rewritten, (module) => module.left)
	yield* Effect.forEach(
		left,
		(report) =>
			Console.log(`left\t${path.relative(project, report.file)}:${report.line}\t${report.why}`),
		{ discard: true }
	)
	yield* Console.log(
		`pipe-style: ${Arr.reduce(rewritten, 0, (sum, module) => sum + module.fixed)} fixes in ${Arr.filter(rewritten, (module) => module.fixed > 0).length} modules; ${left.length} reports left for a person`
	)
}, Effect.scoped)

const pipeStyleCommand = Command.make(
	"pipe-style",
	{ tsc: Flag.String("tsc"), project: Flag.String("project") },
	run
)

NodeRuntime.runMain(
	Command.run(pipeStyleCommand, { version: "source" }).pipe(Effect.provide(NodeServices.layer))
)
