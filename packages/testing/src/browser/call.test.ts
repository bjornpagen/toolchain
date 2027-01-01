/** The far side of a Daily call (call.ts), spoken to by a page in a real Chrome, on the case's clock. */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { browsed } from "#browser/browser.ts"
import { called, calls, TURN_NAMES } from "#browser/call.fixtures.ts"
import { element, finite } from "#gen.ts"
import { property } from "#property.ts"

export const aCallsFarSideIsTheCases = property.exhaust(
	finite((source) => source.draw(element(TURN_NAMES))),
	{
		box: "each thing that happens to a call",
		needs: { stand: browsed(calls) },
		situations: [],
		check:
			({ stand }) =>
			(name) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const { is, shall } = yield* called(begun, name)
					assert.deepEqual({ name, ...is }, { name, ...shall })
				}),
		oracle: {
			kind: "specification",
			name: "a page's call goes as the case says, at the case's instants, and the case is told what it was"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/browser/clock.ts",
				original: "\t\t\t\tconst done = yield* doneBy\n\t\t\t\tif (done",
				replacement: "\t\t\t\tconst done = yield* Effect.succeed(doneAtRest)\n\t\t\t\tif (done",
				why: "What a party does unasked by any page, as when it ends a call, is not waited for, so the page is looked at before it heard; the property fails."
			},
			{
				file: "packages/testing/src/browser/socket.ts",
				original: "byte ^ (mask[at % 4] ?? 0)",
				replacement: "byte ^ (mask[at % 3] ?? 0)",
				why: "What a page says is unmasked wrongly and read as nothing; the property fails."
			},
			{
				file: "packages/testing/src/browser/socket.ts",
				original: "const more = short === 126 ? 2 : short === 127 ? 8 : 0",
				replacement: "const more = short === 126 ? 2 : short === 127 ? 2 : 0",
				why: "A long message of a page's is read at the wrong length; the property fails."
			},
			{
				file: "packages/testing/src/browser/socket.ts",
				original: "\t\t\tif (come.length < next.from + next.length) {\n\t\t\t\treturn\n\t\t\t}\n",
				replacement: "\t\t\tif (come.length < next.from) {\n\t\t\t\treturn\n\t\t\t}\n",
				why: "A message is taken for whole while part of it is on its way; the property fails."
			},
			{
				file: "packages/testing/src/browser/socket.ts",
				original: "\tif (length < 126) {",
				replacement: "\tif (length < 256) {",
				why: "The length of a message of 126 bytes and more is written as if it were a short one's; the property fails."
			},
			{
				file: "packages/testing/src/browser/socket.ts",
				original: "said.writeBigUInt64BE(BigInt(length), 1)",
				replacement: "said.writeBigUInt64BE(BigInt(length - 1), 1)",
				why: "A message of 64 KiB and more is said to be shorter than it is; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: "\t\t\t\tdue: now + how.by,\n",
				replacement: "\t\t\t\tdue: now + 0 * how.by,\n",
				why: "A slow lookup is answered at the clock's next move; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: "\t\t\t\t\t\tnow = to\n",
				replacement: "\t\t\t\t\t\tnow = Math.min(now, to)\n",
				why: "The far side stands at the case's first instant, so a slow lookup is never answered; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: "\t\t\t\t\t\t\tdeleted.add(room)\n",
				replacement: "",
				why: "A deleted room can be joined again; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: "deleted.has(room)",
				replacement: "deleted.size > 0",
				why: "One room deleted is every room deleted, so an app that makes a new one for its person never gets them back in; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: "\t\t\t\t\t\tcut()\n",
				replacement: "\t\t\t\t\t\tworked += 1\n",
				why: "Daily goes away and its lines stay; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: "\t\t\t\tlookup.cut()\n",
				replacement: "\t\t\t\tlookup.answer()\n",
				why: "A lookup that stands is answered though Daily is away; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: "if (said !== line.shows) {",
				replacement: 'if (said !== "") {',
				why: "What the client says again is told as a change; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: 'return muted !== "" ? muted : memberOf',
				replacement: 'return muted === "never" ? muted : memberOf',
				why: "A muted track is told to be on; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: 'if (told === "sig-disconnect") {',
				replacement: 'if (told === "") {',
				why: "A person who leaves is told to be lost; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: 'if (word === "join-for-sig" || word === "sig-ack") {',
				replacement: 'if (word === "join-for-sig") {',
				why: "No beat of the client's is answered, after which Daily's own gives the call up; the property fails."
			},
			{
				file: "packages/testing/src/browser/call.ts",
				original: 'how.kind === "refuse" ? how.why : undefined',
				replacement: 'how.kind === "refuse" ? undefined : undefined',
				why: "No room is ever refused; the property fails."
			}
		]
	}
)
