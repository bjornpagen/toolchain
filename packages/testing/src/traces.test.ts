/**
 * A read reads of its path what the specification says, as a cache records and verifies it (traces.ts standingOf): a
 * file's bytes' SHA-256, a directory's entry names sorted and NUL-joined (a name may hold a newline), a path's kind, a
 * resolution's place from the repository's root (the root itself its empty path, a path outside it the machine's), a
 * link's text, and `absent` or the failure's errno where nothing answers; and every path's place returns to the path
 * (placeOf, absoluteOf). Each case writes a small repository in its scratch directory and makes one read of it.
 * Oracle: the specification, stated per read, its digests node:crypto's (traces.fixtures.ts expectedOf). And a file
 * changed after a mark of the file system's clock reads as changed since it, an edit reverted with an older
 * modification time (cp -p) among them; and a read stands at keep exactly while what it found when it was made stands
 * (standsSince): a path found present then edited or deleted does not, a path found absent does while it is absent,
 * whatever changed beside it, and does not once made.
 */
import { Effect, FileSystem, Option } from "effect"
import { Digest } from "effect/crypto"
import { assert } from "#assert.ts"
import { element, finite } from "#gen.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { digests } from "#runner/cache.fixtures.ts"
import {
	AFTER_A_MARK,
	expectedOf,
	KEPT_KINDS,
	KEPT_SINCE,
	keptOf,
	PRESENCE_SINCE,
	presenceKeptOf,
	readOf,
	reads
} from "#traces.fixtures.ts"
import { standingOf, standsSince } from "#traces.ts"

export const eachReadReadsWhatItsKindSays = property.exhaust(reads, {
	box: "one read of each kind of a small repository: a file, a directory of names one holding a newline, a path's presence, a link's resolution and its text, the repository's root and a file outside it, and absent paths",
	needs: { directory: Scratch.dir, digest: digests },
	situations: [],
	check:
		({ directory, digest }) =>
		(read) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const sha256 = yield* digest
				const { repository, stood } = yield* readOf(scratch, sha256, read)
				assert.deepEqual(stood, expectedOf(repository, read))
			}),
	oracle: {
		kind: "specification",
		name: "a file's SHA-256, a directory's names sorted and NUL-joined, a kind, a resolution's place, a link's text, absent or the errno; a place returns to its path"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/traces.ts",
			original: '(Arr.join(Arr.sort(names, Order.String), "\\u0000"))',
			replacement: '(Arr.join(Arr.sort(names, Order.String), "\\n"))',
			why: "A directory's names are joined by a newline, which a name may hold, so two listings read alike where they differ; the directory read of a name holding a newline fails."
		},
		{
			file: "packages/testing/src/traces.ts",
			original:
				'\tpath === repository\n\t\t? { kind: "repository", path: "" }\n\t\t: Str.startsWith',
			replacement: "\tStr.startsWith",
			why: "The repository's root is placed as the machine's, by its checkout's own path, so another checkout of the repository never reads alike; the root's resolution fails."
		},
		{
			file: "packages/testing/src/traces.ts",
			original: `\`to \${answer.success}\``,
			replacement: '"a link"',
			why: "A link's read keeps that a link is there, not its text, so a link pointed elsewhere reads alike; the link's read fails."
		},
		{
			file: "packages/testing/src/traces.ts",
			original: `return yield* present(\`\${place.kind} \${place.path}\`, true)`,
			replacement: 'return yield* present("resolved", true)',
			why: "A resolution keeps that a path resolved, not where to, so a link pointed elsewhere reads alike; the link's resolution fails."
		},
		{
			file: "packages/testing/src/traces.ts",
			original: "\t\t? cause.code\n",
			replacement: "\t\t? reason._tag\n",
			why: "A failure is kept by its platform's kind, which folds errnos together (an absent path and a path through a file), so the reads that fail read alike where they differ; the dangling resolution fails."
		}
	]
})

export const aChangeAfterAMarkReadsAsChanged = property.exhaust(
	finite((source) => source.draw(element(AFTER_A_MARK))),
	{
		box: "a file read after a mark of the file system's clock, edited in place since it, or edited and restored with its first bytes and an older modification time",
		needs: { directory: Scratch.dir, digest: digests },
		situations: [],
		check:
			({ directory, digest }) =>
			(change) =>
				Effect.gen(function* () {
					const scratch = yield* directory
					const sha256 = yield* digest
					const fs = yield* FileSystem.FileSystem
					const file = `${scratch}/read.txt`
					yield* fs.writeFileString(file, "first\n")
					yield* fs.writeFileString(`${scratch}/mark`, "")
					const marked = yield* fs.stat(`${scratch}/mark`)
					const began = marked.mtime.pipe(
						Option.map((at) => at.getTime()),
						Option.getOrElse(() => 0)
					)
					yield* fs.writeFileString(file, "second\n")
					if (change === "edited, then restored with an older modification time") {
						yield* fs.writeFileString(file, "first\n")
						const backupSeconds = (began - 60_000) / 1000
						yield* fs.utimes(file, backupSeconds, backupSeconds)
					}
					const standing = yield* Effect.provideService(
						standingOf(scratch, "file", file),
						Digest.Digest,
						sha256
					)
					assert.ok(!standsSince("present", standing, began))
				}),
		oracle: {
			kind: "specification",
			name: "a file changed after a mark reads as changed since it, whatever modification time it was given back"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/traces.ts",
				original: "Option.map((info) => Math.max(info.mtimeMs, info.ctimeMs))",
				replacement: "Option.map((info) => info.mtimeMs)",
				why: "A read's change is its modification time alone, which cp -p, rsync -a or a backup moved back set to an older one, so an edit reverted so after a run began reads as unchanged since, and a pass keeps a trace of what the run may not have read; the restored file fails."
			}
		]
	}
)

export const aReadStandsWhileWhatItFoundStands = property.exhaust(
	finite((source) => ({
		kind: source.draw(element(KEPT_KINDS)),
		change: source.draw(element(KEPT_SINCE))
	})),
	{
		box: "a read of a file's bytes, a directory's entries or a link's text, its path found present then edited or deleted, or found absent then left, a sibling made beside it, or made, after a mark of the file system's clock",
		needs: { directory: Scratch.dir, digest: digests },
		situations: [],
		check:
			({ directory, digest }) =>
			(one) =>
				Effect.gen(function* () {
					const scratch = yield* directory
					const sha256 = yield* digest
					const stands = yield* Effect.provideService(keptOf(scratch, one), Digest.Digest, sha256)
					assert.equal(stands, one.change.stands)
				}),
		oracle: {
			kind: "specification",
			name: "a read stands while what it found stands: found present, unchanged since; found absent, absent still"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/traces.ts",
				original: '\t\tcase "absent":\n\t\t\treturn outcome === "absent"\n',
				replacement: '\t\tcase "absent":\n\t\t\treturn true\n',
				why: "A path absent now stands whatever its read found, so a file read while present and deleted before keep is kept as absent, a trace of what the run never read; the deleted file fails."
			},
			{
				file: "packages/testing/src/traces.ts",
				original: '\t\tcase "absent":\n\t\t\treturn outcome === "absent"\n',
				replacement: '\t\tcase "absent":\n\t\t\treturn false\n',
				why: "A path found absent never stands, so a probe of a path under a directory that changes all the time ($HOME) never keeps its pass; the absent paths fail."
			}
		]
	}
)

export const aPresenceStandsWhileItsLensSeesWhatItSaw = property.exhaust(
	finite((source) => source.draw(element(PRESENCE_SINCE))),
	{
		box: "a presence read of a file, a directory or an absent path, through the lens of an existence probe, a stat or an lstat, its path then given an entry inside, a sibling beside, a link to a directory like it, a directory in a file's place, deleted, made or left, after a mark of the file system's clock",
		needs: { directory: Scratch.dir, digest: digests },
		situations: [],
		check:
			({ directory, digest }) =>
			(one) =>
				Effect.gen(function* () {
					const scratch = yield* directory
					const sha256 = yield* digest
					const stands = yield* Effect.provideService(
						presenceKeptOf(scratch, one),
						Digest.Digest,
						sha256
					)
					assert.equal(stands, one.stands)
				}),
		oracle: {
			kind: "specification",
			name: "a presence read stands exactly while its lens sees what it saw: whether something stands there, its kind every link followed, or its own kind; never by time"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/traces.ts",
				original: '\t\tcase "seen":\n\t\t\treturn LENSES[outcome](standing) === outcome\n',
				replacement: '\t\tcase "seen":\n\t\t\treturn false\n',
				why: "A presence read never stands, as a read weighed by its directory's own time never did once an entry was made inside it, so a property whose children resolve paths under $HOME never keeps its pass; the entry made inside the directory fails."
			},
			{
				file: "packages/testing/src/traces.ts",
				original: `\t"own directory": (seen) => \`own \${seen.own}\`,\n`,
				replacement: `\t"own directory": (seen) => \`own \${seen.followed}\`,\n`,
				why: "A path's own kind is read every link followed, so a real-path walk's component replaced by a link to a directory like it stands, where the walk now goes elsewhere; the link in a directory's place fails."
			},
			{
				file: "packages/testing/src/traces.ts",
				original: '\tpresent: (seen) => (seen.followed === "absent" ? "absent" : "present"),\n',
				replacement: "\tpresent: (seen) => seen.followed,\n",
				why: "An existence probe is read by the kind it never saw, so a file found present and replaced by a directory does not stand where the probe answers alike; the directory in the file's place fails."
			},
			{
				file: "packages/testing/src/traces.ts",
				original:
					'\t\tconst followed: FollowedKind = own === "link" ? yield* followedBy(path) : own\n',
				replacement: '\t\tconst followed: FollowedKind = own === "link" ? "other" : own\n',
				why: "A link is never followed, so a stat of a directory replaced by a link to a directory like it reads other, and a read through a link never stands; the link in a directory's place fails."
			}
		]
	}
)
