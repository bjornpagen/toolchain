/**
 * A read reads of its path what the specification says, as a cache records and verifies it (traces.ts standingOf): a
 * file's bytes' SHA-256, a directory's entry names sorted and NUL-joined (a name may hold a newline), a path's kind, a
 * resolution's place from the repository's root (the root itself its empty path, a path outside it the machine's), a
 * link's text, and `absent` or the failure's errno where nothing answers; and every path's place returns to the path
 * (placeOf, absoluteOf). Each case writes a small repository in its scratch directory and makes one read of it.
 * Oracle: the specification, stated per read, its digests node:crypto's (traces.fixtures.ts expectedOf). And a read
 * stands at keep exactly while what stands at its path is what its call saw (stands, runner/intercept.ts seenOf), with
 * no clock: a path found present then edited, deleted, touched or restored with its bytes and an older modification
 * time does not; one linked from elsewhere (another checkout's install of a shared store's file) or whose mode changed,
 * its status-change time alone moved, does, as a link whose own times were set does; a path found absent does while it
 * is absent, whatever changed beside it, and does not once made.
 */
import { Effect } from "effect"
import { Digest } from "effect/crypto"
import { assert } from "#assert.ts"
import { element, finite } from "#gen.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { digests } from "#runner/cache.fixtures.ts"
import {
	expectedOf,
	KEPT_SINCE,
	type KeptCase,
	keptOf,
	PRESENCE_SINCE,
	presenceKeptOf,
	readOf,
	reads
} from "#traces.fixtures.ts"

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
			original: `return present(\`\${place.kind} \${place.path}\`)`,
			replacement: 'return present("resolved")',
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

export const aReadStandsWhileWhatItFoundStands = property.exhaust(
	finite((source): KeptCase => {
		const change = source.draw(element(KEPT_SINCE))
		return { kind: source.draw(element(change.kinds)), change }
	}),
	{
		box: "a read of a file's bytes, a directory's entries or a link's text, its path found present then edited, deleted, restored with its bytes and an older modification time, its times set, linked from elsewhere or its mode changed, or found absent then left, a sibling made beside it, or made",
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
			name: "a read stands exactly while what stands at its path is what its call saw: the same file and version, link text or resolution, or nothing; never by a clock, so a status change alone moves nothing"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/traces.ts",
				original: '\t\tcase "absent":\n\t\t\treturn read.outcome === "absent"\n',
				replacement: '\t\tcase "absent":\n\t\t\treturn true\n',
				why: "A path absent at keep stands whatever its read found, so a file read while present and deleted before keep is kept as absent, a trace of what the run never read; the deleted file fails."
			},
			{
				file: "packages/testing/src/traces.ts",
				original: '\t\tcase "absent":\n\t\t\treturn read.outcome === "absent"\n',
				replacement: '\t\tcase "absent":\n\t\t\treturn false\n',
				why: "A path found absent never stands, so a probe of a path under a directory that changes all the time ($HOME) never keeps its pass; the absent paths fail."
			},
			{
				file: "packages/testing/src/traces.ts",
				original: 'read.outcome === "present" && read.seen === standing.seen',
				replacement: 'read.outcome === "present"',
				why: "A read stands wherever something stands at its path, whatever stands there, so a file edited or replaced after its read is kept with the digest of what the run never read; the edited cases fail."
			},
			{
				file: "packages/testing/src/runner/intercept.ts",
				original: `:\${String(status.mtimeNs)}\``,
				replacement: `:\${String(status.mtimeNs)}:\${String(status.ctimeNs)}\``,
				why: "What a file read saw holds its status-change time, so a link made to it from elsewhere (another checkout's install of a shared store's file) reads as another version and the pass is never kept; the file linked from elsewhere and the mode changed fail."
			},
			{
				file: "packages/testing/src/runner/intercept.ts",
				original: `:\${String(status.size)}:\${String(status.mtimeNs)}\``,
				replacement: `:\${String(status.size)}\``,
				why: "What a file read saw holds no modification time, so an edit that keeps its length and its inode (a revert by cp -p) reads as the version the read saw, and a pass is kept with the digest of what the run never read; the restored file fails."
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
				original:
					'\t\tcase "seen":\n\t\t\treturn read.kind === "presence" && LENSES[read.outcome](standing) === read.outcome\n',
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
