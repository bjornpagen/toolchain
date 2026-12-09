import { Array as Arr } from "effect"
import type { Submodule } from "#shared/git.ts"
import type { WorkspaceFinding } from "#workspace/rules.ts"

/**
 * The submodule-checkout rule: every submodule a repository records, at any depth, is checked out at the commit its
 * gitlink records, so every tool, gate and test a repository runs from a submodule's files (a vendored toolchain's
 * devtools and runner above all) runs the commit the repository's commit names, and nothing a checkout left behind. jj
 * checks out no submodule, so a jj workspace keeps whatever checkout its last `git submodule update` made, and a bump of
 * the gitlink, a rebase over one or a lane's edit in the submodule leaves it on another commit, which every gate then
 * judged unseen. It reads each submodule as shared/git.ts submodulesUnder does, its gitlink from the index, not HEAD's
 * tree (the index is what `git submodule update` checks out and what the next commit records, so a bump staged with its
 * checkout, `git add` of the submodule, passes, and HEAD's tree is the index's wherever nothing is staged, a jj
 * workspace's among them), and refuses:
 * - a submodule whose directory is gone: nothing of it is there to run;
 * - a submodule whose directory holds no repository of its own: one never initialized or deinitialized, or, beneath
 *   another submodule, initialized without `--recursive`, so nothing says which commit's files, if any, are there;
 * - a submodule checked out at another commit than its gitlink records, naming both.
 * It reads each checked-out submodule's own submodules as it reads the root's, by their paths from the root. No
 * exception excuses any of it.
 */

/** What every finding of the rule asks. */
const SUGGESTION =
	"Check out every submodule at the commit its gitlink records: git submodule update --init --recursive (or, where the checkout is the commit meant, record it as the gitlink)."

/** A finding of the rule at a submodule's path, from the root. */
const findingAt = (
	root: string,
	path: string,
	message: string
): WorkspaceFinding<"submodule-checkout"> => ({
	file: `${root}/${path}`,
	line: 1,
	column: 1,
	rule: "submodule-checkout",
	message,
	suggestion: SUGGESTION
})

/**
 * The submodule-checkout rule's findings over the submodules read at `root` (shared/git.ts submodulesUnder): one for
 * each, at any depth, that is gone, holds no repository of its own, or is checked out at another commit than its
 * gitlink records, in the index's order, each checked-out one's own after it.
 */
export const submoduleFindings = (
	root: string,
	submodules: ReadonlyArray<Submodule>
): ReadonlyArray<WorkspaceFinding<"submodule-checkout">> =>
	Arr.flatMap(submodules, ({ path, gitlink, checkout }) => {
		switch (checkout.kind) {
			case "missing":
				return [
					findingAt(
						root,
						path,
						`${path} is a submodule whose gitlink records ${gitlink}, and its directory is gone: nothing of the commit it records is there to run.`
					)
				]
			case "unchecked":
				return [
					findingAt(
						root,
						path,
						`${path} is a submodule whose gitlink records ${gitlink}, and it is not checked out: its directory holds no repository of its own, so nothing says which commit's files, if any, are there.`
					)
				]
			case "at":
				return [
					...(checkout.head === gitlink
						? []
						: [
								findingAt(
									root,
									path,
									`${path} is checked out at ${checkout.head}, where its gitlink records ${gitlink}: every tool and gate run from it runs another commit's files than the one the repository records.`
								)
							]),
					...submoduleFindings(root, checkout.submodules)
				]
		}
	})
