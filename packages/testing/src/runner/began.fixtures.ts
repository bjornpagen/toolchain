import { Array as Arr, Effect, FileSystem, String as Str } from "effect"
import { element, finite } from "#gen.ts"

/**
 * What the run-began property (began.test.ts) draws and writes: the cache's verdicts directory a run marks its
 * beginning in, a directory it may make and write, or a path under a regular file, which no directory can be made at.
 */

/** Where a drawn verdicts directory lies. */
type Place = "writable" | "under a file"

/** Every place of a verdicts directory, each drawn once. */
export const places = finite((source) =>
	source.draw(element(["writable", "under a file"] as const))
)

/** The verdicts directory at `place` under `root`: `root/verdicts`, or `root/file/verdicts`, `root/file` a file. */
export const verdictsDirectoryAt = (root: string, place: Place) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		if (place === "writable") {
			return `${root}/verdicts`
		}
		yield* fs.writeFileString(`${root}/file`, "")
		return `${root}/file/verdicts`
	})

/** The marks a run left in the verdicts directory `verdicts`: its entries named `.run-…`. */
export const marksIn = (verdicts: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const names = yield* fs.readDirectory(verdicts)
		return Arr.filter(names, Str.startsWith(".run-"))
	})
