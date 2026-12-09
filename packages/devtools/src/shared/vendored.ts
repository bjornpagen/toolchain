import { Array as Arr, Effect, FileSystem, Option, Schema, String as Str } from "effect"
import { DevtoolFailure, failureFrom } from "#shared/devtool.ts"

/**
 * A repository that vendors by snapshot holds vendor/VENDORED.json, the list of the trees it vendors: each another
 * repository's files at a commit, copied in as plain files of this one's at a directory of their own (the entry's
 * dest), with the git tree SHA they were copied as (its treeSha), where a repository that vendors by submodule names
 * each in .gitmodules. What copies the trees (metis's vendor-sync) writes the file and owns every other key of an
 * entry (its upstream commits, and what it takes of each): the dev tools read an entry's name, dest and treeSha alone.
 * Every dev tool takes a dest as it takes a submodule's directory, another repository's files that no check of this
 * one's judges (git.ts), and the workspace gate holds each dest to its treeSha (workspace/vendoring.ts).
 */

/** The manifest, from the repository root. */
export const VENDORED_MANIFEST = "vendor/VENDORED.json"

/** Whether a path is repository-relative and plain: one segment or more, none empty, `.` or `..`, so it has no
 * leading, trailing or doubled "/", and no backslash. */
export const isPlainPath = (path: string): boolean =>
	!Str.includes("\\")(path) &&
	Arr.every(
		Str.split("/")(path),
		(segment) => segment !== "" && segment !== "." && segment !== ".."
	)

/** The directory a vendored tree is copied to, repository-relative and plain, as vendor/grizzle. */
const Dest = Schema.String.check(
	Schema.makeFilter(isPlainPath, {
		expected: "a plain repository-relative directory, as vendor/grizzle"
	})
)

/** The digits a git object id is written in. */
const HEX_DIGITS = "0123456789abcdef"

/** A git tree SHA as git writes one: 40 lower-case hexadecimal digits. */
const TreeSha = Schema.String.check(
	Schema.makeFilter(
		(text: string) =>
			text.length === 40 &&
			Arr.every(Str.split("")(text), (digit) => Str.includes(digit)(HEX_DIGITS)),
		{ expected: "a git tree SHA, 40 lower-case hexadecimal digits" }
	)
)

/** vendor/VENDORED.json as the dev tools read it: its format's version, 1, and one entry per vendored tree. */
const Manifest = Schema.fromJsonString(
	Schema.Struct({
		version: Schema.Literal(1),
		entries: Schema.Array(
			Schema.Struct({ name: Schema.NonEmptyString, dest: Dest, treeSha: TreeSha })
		)
	})
)

/** One vendored tree: its name, the directory it is copied to and the git tree SHA it was copied as. */
export type VendoredEntry = (typeof Manifest.Type)["entries"][number]

/** A repository's manifest: its text, which a finding points into, and its entries. */
export type VendoredManifest = Readonly<{ text: string; entries: ReadonlyArray<VendoredEntry> }>

/**
 * The manifest of the repository at `directory`, none where it holds no vendor/VENDORED.json: one the dev tools cannot
 * read fails, every tool alike, since each reads its dests.
 */
export const vendoredManifestUnder = Effect.fn("vendoredManifestUnder")(function* (
	directory: string
) {
	const fs = yield* FileSystem.FileSystem
	const file = `${directory}/${VENDORED_MANIFEST}`
	const present = yield* fs
		.exists(file)
		.pipe(Effect.mapError(failureFrom(`${file} could not be read`)))
	if (!present) {
		return Option.none<VendoredManifest>()
	}
	const text = yield* fs
		.readFileString(file)
		.pipe(Effect.mapError(failureFrom(`${file} could not be read`)))
	const manifest = yield* Schema.decodeEffect(Manifest)(text).pipe(
		Effect.mapError((cause) =>
			DevtoolFailure.make({
				detail: `${file} is not the manifest of vendored trees the dev tools read: { "version": 1, "entries": [{ "name", "dest", "treeSha" }, ...] }, each dest a plain repository-relative directory and each treeSha a git tree SHA`,
				cause
			})
		)
	)
	return Option.some<VendoredManifest>({ text, entries: manifest.entries })
})

/** The directories the repository at `directory` vendors by snapshot, as absolute paths in the manifest's order: none
 * where it holds no manifest. */
export const vendoredDestsUnder = (directory: string) =>
	Effect.map(vendoredManifestUnder(directory), (manifest) =>
		Option.match(manifest, {
			onNone: () => [],
			onSome: ({ entries }) => Arr.map(entries, (entry) => `${directory}/${entry.dest}`)
		})
	)
