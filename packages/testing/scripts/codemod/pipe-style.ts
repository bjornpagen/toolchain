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
	type PlatformError,
	identity,
	Queue,
	Record as Rec,
	Ref,
	Result,
	Schema,
	Stream,
	String as Str
} from "effect"
import { Command, Flag } from "effect/cli"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as ts from "typescript/ast"
import { stringValueOf } from "#codemod/syntax.ts"
import { killApplied } from "#mutants.ts"
import type { Kill } from "#property.ts"
import { type SyntaxUnread, syntaxOf } from "#syntax.ts"

/**
 * `node packages/testing/scripts/codemod/pipe-style.ts --tsc <tsc> --project <dir> [--servers <n>]`: rewrites, in place,
 * every nested call that @effect/tsgo's missedPipeableOpportunity reports in the project of `<dir>` (its tsconfig.json)
 * into the pipe form, with the fix the Effect language server offers for it ("Convert to pipe style"), wherever the
 * pipe leaves its module as the checker, its comments and its kills read it. `<tsc>` is the Effect-patched tsc the
 * project installs (its node_modules/.bin/tsc, patched by `effect-tsgo patch`): the project is checked with it once to
 * find the modules holding a report, and they are shared out over `<n>` language servers (`tsc --lsp --stdio`; one
 * unless given), each server opening its modules one after another. Round after round, each fix of a module's reports
 * is applied alone, from the module's end, and the module read again. The fix is kept where the module holds:
 * - no diagnostic it did not, the reports this rewrites aside;
 * - every type the checker infers in it outside the fix's own text as it did: each inlay hint's there, a variable's, a
 *   parameter's, a return's, a class property's. The fix writes a sole parameter without parentheses, which the server
 *   hints no type for, so its own text is not compared;
 * - every comment it did, as TypeScript's parser reads them: a `//` in a string, a template or a regular expression is
 *   none;
 * - every kill of it it did: each a module of the checkout (the nearest directory at or above `<dir>` holding `.git`,
 *   as the kill census finds it) states as an object literal whose file, original, replacement and why are string
 *   literals, its file read from the checkout the stating module lies in, and that finds its original in the module
 *   once.
 * Otherwise it is undone. The rounds end when one keeps no fix, and the reports that round leaves, with their module,
 * line and why (the diagnostics each pipe adds, the types it infers otherwise, the comments it drops, the kills it
 * disarms), are listed for a person, as is a report with no fix. A pipe's `this` is its receiver's type wherever the
 * check adds no TS2684: the checker reports exactly the `this` its receiver is not assignable to. The fix writes its
 * pipe on one line: format the modules it wrote with the repository's formatter afterwards, check the project again,
 * since a type nested past the depth an inlay hint prints may still change in a module that reads it, and run the kill
 * census, since a kill its module builds otherwise is not read.
 */

/** The diagnostic this rewrites, as the language server's messages end with its name. */
const DIAGNOSTIC = "effect(missedPipeableOpportunity)"

/** The title of the language server's fix for it. */
const FIX_TITLE = "Convert to pipe style"

/** The line of a check's output that opens a diagnostic: its module, relative to the project, then its position. */
const diagnosticHead = regex("^(.+)\\(\\d+,\\d+\\): error TS\\d+: ")

/** A comment of TypeScript's text between its literal tokens, where nothing else opens with `//` or `/*`. */
const comment = regex("//[^\\n]*|/\\*[\\s\\S]*?\\*/", "g")

/** The tokens whose text is no code, so that a `//` or `/*` in it opens no comment: a string's, a template's parts',
 * a regular expression's and JSX text's. */
const LITERALS: ReadonlySet<ts.SyntaxKind> = new Set([
	ts.SyntaxKind.StringLiteral,
	ts.SyntaxKind.NoSubstitutionTemplateLiteral,
	ts.SyntaxKind.TemplateHead,
	ts.SyntaxKind.TemplateMiddle,
	ts.SyntaxKind.TemplateTail,
	ts.SyntaxKind.RegularExpressionLiteral,
	ts.SyntaxKind.JsxText
])

/** The modules of a checkout a kill may be stated in: every TypeScript module, as the kill linter lints them. */
const MODULES = "**/*.{ts,tsx}"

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

/** An inlay hint as the server sends it: what this reads of it, where it stands and its label, whole or in the parts
 * it is joined from. */
const InlayHint = Schema.Struct({
	position: Position,
	label: Schema.Union([Schema.String, Schema.Array(Schema.Struct({ value: Schema.String }))])
})

const InlayHints = InlayHint.pipe(Schema.Array, Schema.NullOr)

/** The server's ask for its settings: the section of each. */
const ConfigurationParams = Schema.Struct({
	items: Schema.Array(Schema.Struct({ section: Schema.String.pipe(Schema.optionalKey) }))
})

/** The inlay hints this asks of the server, in the TypeScript settings' terms: every type it infers, and nothing else. */
const INFERRED_TYPES = {
	inlayHints: {
		variableTypes: { enabled: true, suppressWhenTypeMatchesName: false },
		parameterTypes: { enabled: true },
		functionLikeReturnTypes: { enabled: true },
		propertyDeclarationTypes: { enabled: true },
		enumMemberValues: { enabled: false },
		parameterNames: { enabled: "none" }
	}
} as const

/** The settings this answers the server with, by section: the TypeScript ones its inlay hints read. */
const SETTINGS: Readonly<Record<string, unknown>> = {
	"js/ts": INFERRED_TYPES,
	typescript: INFERRED_TYPES
}

const CodeActions = Schema.Struct({
	title: Schema.String,
	edit: Schema.Struct({
		changes: Schema.Record(Schema.String, Schema.Array(TextEdit)).pipe(Schema.optionalKey)
	}).pipe(Schema.optionalKey)
}).pipe(Schema.Array, Schema.NullOr)

/** A message the server sends: a reply to a request of this client, a request of its own, or a notification. */
const Incoming = Schema.fromJsonString(
	Schema.Union([
		Schema.Struct({
			id: Schema.Union([Schema.Int, Schema.String]),
			method: Schema.String,
			params: Schema.Unknown.pipe(Schema.optionalKey)
		}),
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

/** A fix the server offers, beside the 1-based line of its report. */
type Offer = Readonly<{ line: number; fix: Fix }>

/** A module as the rewrite leaves it: its text, the fixes applied, and the reports left for a person. */
type Rewritten = Readonly<{ text: string; fixed: number; left: ReadonlyArray<Left> }>

/** A type the checker infers in a module, an inlay hint's, at the offset of the module's text the hint stands at. */
type Inferred = Readonly<{ at: number; type: string }>

/** A kill a module of the checkout states: that module's path from the checkout, the path of the module the kill
 * mutates, and the kill. */
type Stated = Readonly<{ module: string; target: string; kill: Kill }>

/** What a module holds that a fix must keep: the messages of its diagnostics but the reports this rewrites, the types
 * of its inlay hints, its comments, trimmed, and the kills of it that find their original in it once. */
type Checked = Readonly<{
	diagnostics: ReadonlyArray<string>
	types: ReadonlyArray<Inferred>
	comments: ReadonlyArray<string>
	armed: ReadonlyArray<Stated>
}>

/** A round's rewrite of a module so far: its text, which the server holds at `version`, what the server reads of it,
 * the fixes the round kept, and the reports it leaves for a person. */
type Round = Readonly<{
	text: string
	version: number
	checked: Checked
	kept: ReadonlyArray<Fix>
	left: ReadonlyArray<Left>
}>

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

/** The comments of `tree`'s text, trimmed: what the comment pattern reads between its literal tokens. */
const commentsOf = (tree: ts.SourceFile): ReadonlyArray<string> => {
	const literals: Array<Readonly<{ start: number; end: number }>> = []
	const visit = (node: ts.Node): undefined => {
		if (LITERALS.has(node.kind)) {
			literals.push({ start: node.getStart(tree), end: node.end })
		}
		node.forEachChild(visit)
		return undefined
	}
	tree.forEachChild(visit)
	const gaps = Arr.zipWith(
		[{ start: 0, end: 0 }, ...literals],
		[...literals, { start: tree.text.length, end: tree.text.length }],
		(before, after) => Str.slice(before.end, after.start)(tree.text)
	)
	return Arr.flatMap(gaps, (gap) =>
		Arr.map(Arr.fromIterable(Str.matchAll(comment)(gap)), (match) => Str.trim(match[0]))
	)
}

/** The string literal the property of `object` named `name` is written as; none where it is no such literal. */
const literalOf = (object: ts.ObjectLiteralExpression, name: string): Option.Option<string> =>
	Arr.findFirst(object.properties, (property) =>
		ts.isPropertyAssignment(property) &&
		ts.isIdentifier(property.name) &&
		property.name.text === name
			? stringValueOf(property.initializer)
			: Option.none()
	)

/** The kills `tree` states: each object literal whose file, original, replacement and why are string literals. */
const killsIn = (tree: ts.SourceFile): ReadonlyArray<Kill> => {
	let kills: ReadonlyArray<Kill> = []
	const visit = (node: ts.Node): undefined => {
		if (ts.isObjectLiteralExpression(node)) {
			kills = Arr.appendAll(
				kills,
				Option.toArray(
					Option.all({
						file: literalOf(node, "file"),
						original: literalOf(node, "original"),
						replacement: literalOf(node, "replacement"),
						why: literalOf(node, "why")
					})
				)
			)
		}
		node.forEachChild(visit)
		return undefined
	}
	tree.forEachChild(visit)
	return kills
}

/** Offers from the module's end: a later start first, and of one start, the shorter fix. */
const fromTheEnd = Order.combine(
	Order.mapInput(Order.flip(Order.Number), (offer: Offer) => offer.fix.start),
	Order.mapInput(Order.Number, (offer: Offer) => offer.fix.end)
)

/** `text` with `fix` applied. */
const appliedTo = (text: string, fix: Fix): string =>
	`${Str.slice(0, fix.start)(text)}${fix.text}${Str.slice(fix.end)(text)}`

/** What `after` holds more of than `before`, each as many times more as it holds it. */
const gained = (
	before: ReadonlyArray<string>,
	after: ReadonlyArray<string>
): ReadonlyArray<string> => {
	const had = Arr.groupBy(before, identity)
	return Arr.flatMap(Rec.toEntries(Arr.groupBy(after, identity)), ([item, held]) =>
		Arr.drop(
			held,
			Option.match(Rec.get(had, item), { onNone: () => 0, onSome: (was) => was.length })
		)
	)
}

/** The types of `types` that stand outside the span from `start` to `end`. */
const typesOutside = (
	types: ReadonlyArray<Inferred>,
	start: number,
	end: number
): ReadonlyArray<string> =>
	Arr.map(
		Arr.filter(types, ({ at }) => at < start || at >= end),
		({ type }) => type
	)

/** Why `fix` is refused, its module read `before` and `after` it: each diagnostic it adds, then the types it infers
 * otherwise outside its own text (whose sole parameters it writes without parentheses, where the server gives no
 * hint), the comments it drops and each kill it disarms; none where the module reads as it did. */
const refusals = (before: Checked, after: Checked, fix: Fix): ReadonlyArray<string> => {
	const was = typesOutside(before.types, fix.start, fix.end)
	const is = typesOutside(after.types, fix.start, fix.start + fix.text.length)
	const inferred = gained(was, is)
	const lost = gained(is, was)
	const dropped = gained(after.comments, before.comments)
	return [
		...Arr.map(
			gained(before.diagnostics, after.diagnostics),
			(message) => `its pipe adds ${Arr.headNonEmpty(Str.split(message, "\n"))}`
		),
		...(Arr.isReadonlyArrayNonEmpty([...inferred, ...lost])
			? [
					`its pipe infers [${Arr.join(inferred, ", ")}] where the nested calls inferred [${Arr.join(lost, ", ")}]`
				]
			: []),
		...(Arr.isReadonlyArrayNonEmpty(dropped)
			? [`its fix drops the comments ${Arr.join(dropped, " ")}`]
			: []),
		...Arr.map(
			Arr.difference(before.armed, after.armed),
			({ module, kill }) => `its pipe disarms the kill "${kill.why}" that ${module} states`
		)
	]
}

/** The settings the server asks for in `params`, a workspace/configuration request's: each section's, or none. */
const settingsOf = (params: unknown) =>
	Effect.map(Schema.decodeUnknownEffect(ConfigurationParams)(params), ({ items }) =>
		Arr.map(items, ({ section }) => Option.getOrNull(Rec.get(SETTINGS, section ?? "")))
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
						? Effect.flatMap(
								message.method === "workspace/configuration"
									? settingsOf(message.params)
									: Effect.succeed(null),
								(result) => send({ jsonrpc: "2.0", id: message.id, result })
							)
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
				inlayHint: { dynamicRegistration: false },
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

/** A report as the server sends it: what this reads of it, beside the whole report it is sent back as. */
type Report = Readonly<{ read: typeof Diagnostic.Type; item: unknown }>

/** A module as the rewrite holds it open: the server it is open in, its path and URI, and the kills of it that the
 * checkout's modules state. */
type Opened = Readonly<{ server: Server; file: string; uri: string; kills: ReadonlyArray<Stated> }>

/** `opened` as `text` holds it, read now: its reports, as the server reads them, and what of it a fix must keep. */
const readOf = (opened: Opened, text: string) =>
	Effect.all({
		report: opened.server
			.request("textDocument/diagnostic", { textDocument: { uri: opened.uri } })
			.pipe(Effect.flatMap(Schema.decodeUnknownEffect(DiagnosticReport))),
		hints: opened.server
			.request("textDocument/inlayHint", {
				textDocument: { uri: opened.uri },
				range: {
					start: { line: 0, character: 0 },
					end: { line: lineStartsOf(text).length, character: 0 }
				}
			})
			.pipe(Effect.flatMap(Schema.decodeUnknownEffect(InlayHints)))
	}).pipe(
		Effect.flatMap(({ report, hints }) =>
			Effect.map(
				Effect.forEach(report.items, (item) =>
					Effect.map(Schema.decodeUnknownEffect(Diagnostic)(item), (read): Report => ({
						read,
						item
					}))
				),
				(items) => ({ items, hints })
			)
		),
		Effect.mapError((cause) =>
			ServerFailure.make({
				detail: `${opened.uri}'s diagnostics and inferred types: ${String(cause)}`
			})
		),
		Effect.flatMap(({ items, hints }) =>
			Effect.map(syntaxOf(opened.file, text, commentsOf), (comments) => {
				const [reports, diagnostics] = Arr.partition(items, (item) =>
					Str.includes(DIAGNOSTIC)(item.read.message)
						? Result.succeed(item)
						: Result.fail(item.read.message)
				)
				const lineStarts = lineStartsOf(text)
				const types = Arr.map(hints ?? [], (hint) => ({
					at: offsetOf(lineStarts, hint.position),
					type:
						typeof hint.label === "string"
							? hint.label
							: Arr.join(
									Arr.map(hint.label, (part) => part.value),
									""
								)
				}))
				const armed = Arr.filter(opened.kills, ({ kill }) =>
					Result.isSuccess(killApplied(kill, text))
				)
				return { reports, checked: { diagnostics, types, comments, armed } }
			})
		)
	)

/** The fix the server offers for `report` of `opened`, as `text` holds it, or why none applies. */
const fixOf = (opened: Opened, text: string, report: Report) =>
	opened.server
		.request("textDocument/codeAction", {
			textDocument: { uri: opened.uri },
			range: report.read.range,
			context: { diagnostics: [report.item], only: ["quickfix"] }
		})
		.pipe(
			Effect.flatMap(Schema.decodeUnknownEffect(CodeActions)),
			Effect.mapBoth({
				onFailure: (cause) =>
					ServerFailure.make({ detail: `${opened.uri}'s fixes: ${String(cause)}` }),
				onSuccess: (actions): Offered => {
					const edits = Option.fromNullOr(actions).pipe(
						Option.flatMap(Arr.findFirst((action) => action.title === FIX_TITLE)),
						Option.flatMap((action) => Option.fromUndefinedOr(action.edit?.changes?.[opened.uri]))
					)
					if (Option.isNone(edits)) {
						return { kind: "left", why: `no "${FIX_TITLE}" fix is offered` }
					}
					const [edit, ...more] = edits.value
					if (edit === undefined || Arr.isReadonlyArrayNonEmpty(more)) {
						return { kind: "left", why: `its fix holds ${edits.value.length} edits` }
					}
					const lineStarts = lineStartsOf(text)
					return {
						kind: "fix",
						fix: {
							start: offsetOf(lineStarts, edit.range.start),
							end: offsetOf(lineStarts, edit.range.end),
							text: edit.newText
						}
					}
				}
			})
		)

/** Tells the server `opened` holds `text` now, at `version`. */
const changed = (opened: Opened, text: string, version: number) =>
	opened.server.notify("textDocument/didChange", {
		textDocument: { uri: opened.uri, version },
		contentChanges: [{ text }]
	})

/** `round` with `offer` tried: kept where the module, read with its fix applied, holds what the round's text does; undone
 * and left for a person, with why, where it does not; and skipped for the next round where it overlaps a fix the round
 * kept, whose text its span no longer reads. */
const triedIn =
	(opened: Opened) =>
	(round: Round, offer: Offer): Effect.Effect<Round, ServerFailure | SyntaxUnread> =>
		Arr.some(round.kept, (other) => offer.fix.start < other.end && other.start < offer.fix.end)
			? Effect.succeed(round)
			: Effect.gen(function* () {
					const text = appliedTo(round.text, offer.fix)
					yield* changed(opened, text, round.version + 1)
					const { checked } = yield* readOf(opened, text)
					const whys = refusals(round.checked, checked, offer.fix)
					if (!Arr.isReadonlyArrayNonEmpty(whys)) {
						return {
							...round,
							text,
							version: round.version + 1,
							checked,
							kept: [...round.kept, offer.fix]
						}
					}
					yield* changed(opened, round.text, round.version + 2)
					return {
						...round,
						version: round.version + 2,
						left: [
							...round.left,
							{ file: opened.file, line: offer.line, why: Arr.join(whys, "; ") }
						]
					}
				})

/** `text`, `opened` at `version` in its server, with each fix of its reports tried, round after round, until a round
 * keeps none: the reports that round leaves are the module's left. */
const rewrittenFrom = (
	opened: Opened,
	text: string,
	version: number,
	fixed: number
): Effect.Effect<Rewritten, ServerFailure | SyntaxUnread> =>
	Effect.gen(function* () {
		const { reports, checked } = yield* readOf(opened, text)
		const offers = yield* Effect.forEach(reports, (report) =>
			Effect.map(fixOf(opened, text, report), (offered) => ({
				line: report.read.range.start.line + 1,
				offered
			}))
		)
		const [fixes, left] = Arr.partition(offers, ({ line, offered }) =>
			offered.kind === "fix"
				? Result.succeed({ line, fix: offered.fix })
				: Result.fail({ file: opened.file, line, why: offered.why })
		)
		const round = yield* Effect.reduce(
			Arr.sort(fixes, fromTheEnd),
			(): Round => ({ text, version, checked, kept: [], left }),
			triedIn(opened)
		)
		return Arr.isReadonlyArrayNonEmpty(round.kept)
			? yield* rewrittenFrom(opened, round.text, round.version, fixed + round.kept.length)
			: { text, fixed, left: round.left }
	})

/** The checkout the directory `at` lies in, as the kill census finds it: the nearest directory at or above it that
 * holds `.git`; none outside a checkout. */
const checkoutOf = (
	at: string
): Effect.Effect<
	Option.Option<string>,
	PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = yield* Path.Path
		if (yield* fs.exists(path.join(at, ".git"))) {
			return Option.some(at)
		}
		return path.dirname(at) === at ? Option.none() : yield* checkoutOf(path.dirname(at))
	})

/** The kills the modules of the checkout at `checkout` state, past every node_modules, each of the module its file
 * names from the checkout its stating module lies in (a checkout nested in this one, such as a vendored submodule,
 * holds its own). A module whose text holds no `original` states none, so it is not parsed. */
const killsUnder = Effect.fn("killsUnder")(function* (checkout: string) {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const modules = yield* fs.glob(MODULES, { root: checkout, exclude: ["**/node_modules"] })
	const texts = yield* Effect.forEach(modules, (module) =>
		Effect.map(fs.readFileString(path.join(checkout, module)), (text) => ({ module, text }))
	)
	const stated = yield* Effect.forEach(
		Arr.filter(texts, ({ text }) => Str.includes("original")(text)),
		({ module, text }) =>
			Effect.gen(function* () {
				const file = path.join(checkout, module)
				const kills = yield* syntaxOf(file, text, killsIn)
				const found = yield* checkoutOf(path.dirname(file))
				const own = Option.getOrElse(found, () => checkout)
				return Arr.map(kills, (kill): Stated => ({
					module,
					target: path.resolve(own, kill.file),
					kill
				}))
			})
	)
	return Arr.flatten(stated)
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

/** The project at `project` rewritten in place with the Effect-patched tsc at `tsc`, its modules holding a report
 * shared out over `servers` language servers: each such module, as the rewrite leaves it. */
export const pipeStyle = Effect.fn("pipeStyle")(function* (
	input: Readonly<{ tsc: string; project: string; servers: number }>
) {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const tsc = path.resolve(input.tsc)
	const project = path.resolve(input.project)
	const modules = yield* reportedModules(tsc, project)
	const checkout = yield* checkoutOf(project)
	const kills = yield* Option.match(checkout, {
		onNone: () => Effect.succeed([]),
		onSome: killsUnder
	})
	const shares = Array.from({ length: input.servers }, (_slot, server) =>
		Arr.filter(modules, (_, index) => index % input.servers === server)
	)
	const shared = yield* Effect.forEach(
		Arr.filter(shares, Arr.isReadonlyArrayNonEmpty),
		(share) =>
			Effect.gen(function* () {
				const server = yield* serverOf(tsc, project)
				return yield* Effect.forEach(share, (file) =>
					Effect.gen(function* () {
						const uri = (yield* path.toFileUrl(file).pipe(Effect.orDie)).href
						const text = yield* fs.readFileString(file)
						yield* server.notify("textDocument/didOpen", {
							textDocument: { uri, languageId: "typescript", version: 1, text }
						})
						const opened: Opened = {
							server,
							file,
							uri,
							kills: Arr.filter(kills, ({ target }) => target === file)
						}
						const module = yield* rewrittenFrom(opened, text, 1, 0)
						yield* server.notify("textDocument/didClose", { textDocument: { uri } })
						if (module.text !== text) {
							yield* fs.writeFileString(file, module.text)
						}
						yield* Console.log(`${module.fixed}\t${path.relative(project, file)}`)
						return { file, ...module }
					})
				)
			}).pipe(Effect.scoped),
		{ concurrency: "unbounded" }
	)
	const rewritten = Arr.flatten(shared)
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
	return rewritten
}, Effect.scoped)

const pipeStyleCommand = Command.make(
	"pipe-style",
	{
		tsc: Flag.String("tsc"),
		project: Flag.String("project"),
		servers: Flag.Int("servers").pipe(
			Flag.filter(
				(servers) => servers >= 1,
				(servers) => `--servers ${servers} starts no language server`
			),
			Flag.withDefault(1)
		)
	},
	(input) => Effect.asVoid(pipeStyle(input))
)

if (import.meta.main) {
	NodeRuntime.runMain(
		Command.run(pipeStyleCommand, { version: "source" }).pipe(Effect.provide(NodeServices.layer))
	)
}
