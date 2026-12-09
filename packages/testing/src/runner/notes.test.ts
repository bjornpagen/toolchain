/**
 * The notes of what a property does past its key (runner/affected.ts notesAt): of two runs of one property kept in
 * turn, each seeing it do one of the four conducts, the notes answer the later run's conduct, held as one file under
 * `conduct/` whose first line names it, or no file where the later run did nothing past its key, whatever the earlier
 * left; and a note there whose first line names no conduct is the cache's refusal, never read as clean. Each case keeps
 * its notes in a scratch directory of its own (notes.fixtures.ts). Oracle: the specification, stated per case.
 */
import { Array as Arr, Effect, String as Str } from "effect"
import { Digest } from "effect/crypto"
import { assert, failureOf } from "#assert.ts"
import { property } from "#property.ts"
import { notesAt } from "#runner/affected.ts"
import { digests, scratch } from "#runner/cache.fixtures.ts"
import {
	filesUnder,
	NOTED_ID,
	noteCases,
	observedOf,
	unreadableNoteIn
} from "#runner/notes.fixtures.ts"

export const aNoteIsOneFileNamingTheLastConduct = property.exhaust(noteCases, {
	box: "two runs of one property kept in turn, each seeing it clean, reading, spawning or observing, and a note whose first line names no conduct",
	needs: { digest: digests, directory: scratch },
	situations: [],
	check:
		({ digest, directory }) =>
		(drawn) =>
			Effect.gen(function* () {
				const sha = yield* digest
				const home = yield* directory
				const notes = yield* notesAt(home).pipe(Effect.provideService(Digest.Digest, sha))
				if (drawn.kind === "unreadable") {
					const file = yield* unreadableNoteIn(home).pipe(Effect.provideService(Digest.Digest, sha))
					const refused = yield* failureOf(notes.conductOf(NOTED_ID))
					assert.deepEqual([refused._tag, refused.path], ["VerdictCacheUnusable", file])
					return
				}
				yield* notes.kept(NOTED_ID, [observedOf(drawn.first)])
				yield* notes.kept(NOTED_ID, [observedOf(drawn.second)])
				const conduct = yield* notes.conductOf(NOTED_ID)
				const files = yield* filesUnder(home)
				assert.deepEqual(
					{
						conduct,
						files: Arr.map(files, (file) => ({
							directory: Arr.headNonEmpty(Str.split("/")(file.path)),
							first: file.first
						}))
					},
					{
						conduct: drawn.second,
						files: drawn.second === "clean" ? [] : [{ directory: "conduct", first: drawn.second }]
					}
				)
			}),
	oracle: {
		kind: "specification",
		name: "a property's note is one file under conduct/ naming its last run's conduct, none when it was clean, and a note naming no conduct is refused"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original:
				"\t\t\t\t\t\t\t\tonNone: () => Effect.mapError(fs.remove(file, { force: true }), unusable(file)),\n",
			replacement: "\t\t\t\t\t\t\t\tonNone: () => Effect.void,\n",
			why: "A run that saw its property do nothing past its key leaves the earlier run's note, so the property keeps taking workers of a kind it no longer needs; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original: '\tprocess: Option.some({\n\t\tconduct: "reading",\n',
			replacement: '\tprocess: Option.some({\n\t\tconduct: "spawning",\n',
			why: "A property whose own process made its keyable reads is noted as one whose child did, so its next run takes a spawner's workers; the property fails."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original:
				'\t\t\t\t\t\t\t\tSchema.decodeUnknownEffect(Noted)(Arr.headNonEmpty(Str.split("\\n")(note))),\n\t\t\t\t\t\t\t\tunusable(file)\n',
			replacement:
				'\t\t\t\t\t\t\t\tEffect.succeed<Conduct>("clean"),\n\t\t\t\t\t\t\t\tunusable(file)\n',
			why: "A note whose first line names no conduct is read as clean, the cache's refusal dropped; the property fails."
		}
	]
})
