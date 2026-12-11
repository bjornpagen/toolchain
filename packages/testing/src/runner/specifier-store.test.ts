/**
 * The specifier store (runner/specifier-store.ts, closure.ts specifiersRead): a text's runtime specifiers are parsed
 * once a kind of file for every process that reads the store, never once a process, so a run whose every text is
 * stored starts no parser; and every read answers its text's parse. Oracle: stated in the property, from the drawn
 * reads (specifier-store.fixtures.ts expectedOf).
 */
import { Effect, FileSystem } from "effect"
import { Digest } from "effect/crypto"
import { assert } from "#assert.ts"
import { property } from "#property.ts"
import { digests } from "#runner/cache.fixtures.ts"
import { expectedOf, reads, readTwice } from "#runner/specifier-store.fixtures.ts"

export const aStoredTextIsParsedOnceForEveryProcess = property.explore(reads, {
	needs: { digest: digests },
	situations: [],
	check:
		({ digest }) =>
		(drawn) =>
			Effect.scoped(
				Effect.gen(function* () {
					const sha = yield* digest
					const fs = yield* FileSystem.FileSystem
					const store = yield* fs.makeTempDirectoryScoped({ prefix: "toolchain-specifiers-test-" })
					const read = yield* Effect.provideService(readTwice(store, drawn), Digest.Digest, sha)
					assert.deepEqual(read, expectedOf(drawn))
				})
			),
	oracle: {
		kind: "specification",
		name: "the first reader parses each text once a kind, the second none, and both answer every read with its text's parse"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/specifier-store.ts",
			original: "fs.renameSync(beside, entry)",
			replacement: "fs.rmSync(beside)",
			why: "Nothing is stored: every process parses every text again and starts its parser, as before; the second reader parses."
		},
		{
			file: "packages/testing/src/runner/specifier-store.ts",
			original: "onSome: (dot) => Str.slice(dot)(name)",
			replacement: 'onSome: () => ""',
			why: "A text's kind is left out of its key, so a .ts text's specifiers answer the same text read as .tsx or .js; the first reader parses fewer."
		}
	]
})
