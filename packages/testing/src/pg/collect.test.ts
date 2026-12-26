/**
 * The collection of families (pg/collect.ts), in homes of the case's own (a scratch directory: never the account's
 * families' state, data or port claims, which a mutant of collection would otherwise remove), with no server started,
 * every family of a case cluster's unit, so each unit a case makes or reads at the account's manager is named for the
 * case alone. A settle's collection removes every family whose checkout is gone, its folder deleted or a workspace
 * forgotten whose folder lingers (a `.git` file naming a git directory that is gone), whichever cluster's, its data,
 * port claims and state with it, and the settling cluster's own family made at a package inside a workspace; removes
 * every claim of a family with no state, a member's or one an older pin wrote; and keeps whole every family of a
 * checkout that is one (a clone's `.git` directory, a worktree's `.git` file naming its git directory, a folder under
 * no `.git`), another cluster's family at a package, every family that records no checkout, every claim of a family
 * that is kept and every claim that names no family, and every family in homes it was not given (a second scratch home
 * standing in for the account's). And a family whose checkout is gone is left whole, settled as it was, while a
 * process holds it, while its settle or a member's runs, and where its folder is made again once collection has
 * listed it; one nothing uses is unsettled before its units are read, then removed. Oracle: the specification, stated
 * in the checks.
 */
import { Array as Arr, Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { element, finite } from "#gen.ts"
import { assertThat, multisetOf } from "#matcher.ts"
import {
	claimsPlanted,
	claimsThere,
	collectedWatched,
	REMOVED,
	type Use,
	usedAs,
	uses,
	WHOLE
} from "#pg/collect.fixtures.ts"
import { familiesCollected } from "#pg/collect.ts"
import {
	type CheckoutKind,
	familyOfKind,
	kinds,
	leftOf,
	scratchHomes,
	step
} from "#pg/family.fixtures.ts"
import { claimsFreed, portsHeld, stateWidth, widthRecorded } from "#pg/family.ts"
import { clusterOf, removedAtEnd } from "#pg/settle.fixtures.ts"
import { property } from "#property.ts"

export const goneFamiliesCollected = property.exhaust(
	finite((source): CheckoutKind => source.draw(element(kinds))),
	{
		box: "a family of the settling cluster and one of another cluster, each at a checkout of one kind: deleted, forgotten, a package inside a workspace, a worktree, a clone, a plain folder, unrecorded; beside a live family, and claims as an older pin wrote them and as a family whose state is gone left them",
		needs: {},
		situations: [],
		check: () => (kind) =>
			Effect.scoped(
				Effect.gen(function* () {
					const cluster = yield* clusterOf({ tls: true, spread: false, room: true })
					yield* removedAtEnd(cluster)
					const from = cluster.network.kind === "tls" ? cluster.network.from : 0
					const homes = yield* scratchHomes
					const live = yield* familyOfKind(cluster, homes, "worktree", from)
					const family = yield* familyOfKind(cluster, homes, kind, from)
					const other = yield* clusterOf({ tls: true, spread: false, room: true })
					yield* removedAtEnd(other)
					const another = yield* familyOfKind(other, homes, kind, from)
					const account = yield* scratchHomes
					const elsewhere = yield* familyOfKind(cluster, account, "deleted", from)
					const stateless = [`${other.unit}-0123abcd`, `${other.unit}-4567cdef`] as const
					const planted = yield* claimsPlanted(homes, [
						live.name,
						family.name,
						another.name,
						stateless[0],
						`${stateless[1]}-3`,
						"postgres"
					])
					const collected = yield* familiesCollected(homes, cluster.unit)
					const liveClaims = yield* portsHeld(live)
					yield* claimsFreed(
						homes,
						stateless[0],
						Arr.map(liveClaims, ([, port]) => port)
					)
					const left = yield* leftOf(family)
					const liveLeft = yield* leftOf(live)
					const anotherLeft = yield* leftOf(another)
					const elsewhereLeft = yield* leftOf(elsewhere)
					const claims = yield* claimsThere(homes, planted)
					const gone = kind === "deleted" || kind === "forgotten"
					const ownGone = gone || kind === "package"
					assertThat(
						collected,
						multisetOf<string>([
							...(ownGone ? [family.name] : []),
							...(gone ? [another.name] : []),
							...stateless
						])
					)
					assert.deepEqual(
						{ left, anotherLeft, liveLeft, elsewhereLeft, claims },
						{
							left: ownGone ? REMOVED : WHOLE,
							anotherLeft: gone ? REMOVED : WHOLE,
							liveLeft: WHOLE,
							elsewhereLeft: WHOLE,
							claims: [true, !ownGone, !gone, false, false, true]
						}
					)
				})
			),
		oracle: {
			kind: "specification",
			name: "a family whose checkout's folder is deleted, or whose .git file names a git directory that is gone, is removed whole, state, data and claims, its own and the one an older pin wrote in its name, whichever cluster's it is, and so is the settling cluster's family at a package inside a workspace; a claim of a family with no state, a member's or an older pin's, is removed; a family of a clone, a live worktree, a plain folder or of no recorded checkout is kept whole, and so are another cluster's family at a package, every claim of a family that is kept, a claim that names no family, a claim read again as it is removed and found another family's, and a family of the settling cluster whose checkout is gone in homes it was not given (the account's, in production)"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/pg/family.ts",
				original:
					"\t\t\t\treturn Str.isNonEmpty(named) && (yield* exists(paths.resolve(at, named)))\n",
				replacement: "\t\t\t\treturn true\n",
				why: "A checkout with a .git file is live whatever its git directory, so a forgotten workspace whose folder lingers keeps its family, its images and its claims until a person deletes the folder; the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original:
					'\t\tyield* now === "absent" ? claimsFreed(homes, name, ports) : familyRemoved(homes, name)\n',
				replacement: "",
				why: "Collection removes nothing, so every lane's family outlives its workspace and every claim its family; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: '\t\t\tonNone: () => Effect.succeed<Recorded>("unrecorded"),\n',
				replacement: '\t\t\tonNone: () => Effect.succeed<Recorded>("gone"),\n',
				why: "A family that records no checkout, a cluster of before families still in use, is removed by any settle; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original:
					"\t\t\tArr.flatMap(claims, ([text, port]) => (Option.contains(claimantOf(text), name) ? [port] : []))\n",
				replacement: "\t\t\t[]\n",
				why: "A removed family's port claims are left, so its ports stay claimed by no family until a later settle collects them one family at a time; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original:
					'\t\t\t\t\t([live, root]): Recorded => (live ? (root === checkout ? "live" : "within") : "gone")\n',
				replacement: '\t\t\t\t\t([live]): Recorded => (live ? "live" : "gone")\n',
				why: "A family made at a package root, before checkouts were workspaces, is kept while the package's folder exists, though no process of its repository reaches it again (metis, 2026-11-23: three families of one checkout); the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original:
					"\t\t\tEffect.map(recordedNow(homes, name), (now) => collectible(now, own(name)))\n",
				replacement:
					"\t\t\tEffect.map(recordedNow(homes, name), (now) => own(name) && collectible(now, true))\n",
				why: "A settle collects its own cluster's families alone, as it did, so a family of a cluster settled from a folder since deleted, which no settle of that cluster runs for again, stays for good (2026-12-26: thirteen on this account, of twelve clusters with no family at a live checkout); the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original: "\t\t\treturn own\n",
				replacement: "\t\t\treturn true\n",
				why: "Another repository's family at a package inside a workspace is removed by this pin's reading of a checkout, though its own pin may reach it there still; the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original: '\t\tcase "unrecorded":\n\t\tcase "live":\n\t\t\treturn false\n',
				replacement: '\t\tcase "unrecorded":\n\t\tcase "live":\n\t\t\treturn true\n',
				why: "Every family nothing uses at that moment is collected, whatever its checkout, so one repository's settle removes every other's idle families and its own (PGFAMILY's own kill trial, 2026-11-22, run against the account's homes, removed den's, five lanes' and trunk's clusters); the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\tfamilyName.test(text)\n",
				replacement: "\tfalse\n",
				why: "A claim an older pin wrote, which holds its family's name, names no family, so it outlives its family and its port stays claimed for good (2026-12-26: 2,245 such claims on this account, of families with no state); the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original: "\t\t\t(family) => !Arr.contains(states, family)\n",
				replacement: "\t\t\t() => false\n",
				why: "A claim of a family with no state is never read, so a member's claim whose family's state is gone holds its port for good (2026-12-26: 97 such claims on this account); the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original:
					"\t\t\t\t\t\tOption.contains(claimantOf(Str.trim(text)), name) ? fs.remove(file) : Effect.void\n",
				replacement: "\t\t\t\t\t\tStr.isNonEmpty(text) ? fs.remove(file) : Effect.void\n",
				why: "A claim is removed by its port alone, so a port another family claimed after the claims were read is taken from it, and two members later bind one port; the property fails."
			}
		]
	}
)

export const aFamilyInUseIsLeftWhole = property.exhaust(
	finite((source): Use => source.draw(element(uses))),
	{
		box: "another cluster's family whose checkout's folder is deleted, settled for a width, as a settle collects it: held by a process, its settle running, a member's settle running, its folder made again once collection has listed it, or used by nothing",
		needs: {},
		situations: [],
		check: () => (use) =>
			Effect.scoped(
				Effect.gen(function* () {
					const cluster = yield* clusterOf({ tls: true, spread: false, room: true })
					yield* removedAtEnd(cluster)
					const other = yield* clusterOf({ tls: true, spread: false, room: true })
					yield* removedAtEnd(other)
					const from = other.network.kind === "tls" ? other.network.from : 0
					const homes = yield* scratchHomes
					const family = yield* familyOfKind(other, homes, "deleted", from)
					yield* widthRecorded(family, step(family))
					yield* usedAs(family, use)
					const { removed, widthAsListed } = yield* collectedWatched(
						family,
						cluster.unit,
						use === "its folder made again"
					)
					const left = yield* leftOf(family)
					const width = yield* stateWidth(family)
					const unitsRead = use === "a hold" || use === "a member's settle"
					assert.deepEqual(
						{ removed, left, width, widthAsListed },
						use === "nothing"
							? {
									removed: [family.name],
									left: REMOVED,
									width: Option.none(),
									widthAsListed: [false]
								}
							: {
									removed: [],
									left: WHOLE,
									width: Option.some(family.width),
									widthAsListed: unitsRead ? [false] : []
								}
					)
				})
			),
		oracle: {
			kind: "specification",
			name: "a family whose checkout is gone is removed only where nothing uses it: held by a process, or while a member's settle runs, it is left whole and settled for its width as it was, having been unsettled while its units were read; while its own settle runs, or where its folder is there again once its settle is taken, it is left whole and never unsettled; used by nothing, it is unsettled as its units are read and then removed whole"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/pg/collect.ts",
				original: 'const STOPPED: ReadonlyArray<string> = ["inactive", "failed"]\n',
				replacement: 'const STOPPED: ReadonlyArray<string> = ["inactive", "failed", "active"]\n',
				why: "A hold's scope, active, reads as stopped, so a family is removed under the process that holds it, its members' data and its state with it, the moment its checkout's folder is deleted under a run; the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original: 'const STOPPED: ReadonlyArray<string> = ["inactive", "failed"]\n',
				replacement:
					'const STOPPED: ReadonlyArray<string> = ["inactive", "failed", "activating"]\n',
				why: "A unit that is starting reads as stopped, so a family is removed while a member's settle runs, which then starts a member whose state and data are gone; the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original:
					"\t\t\t\t\treturn unit !== `${settleNameOf(name)}.service` && !Arr.contains(STOPPED, active)\n",
				replacement: "\t\t\t\t\treturn !Arr.contains(STOPPED, active)\n",
				why: "The unit that takes a family's settle to collect it reads as a use of the family, so no family is ever collected; the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original: "\t\t\t\tonSome: (text) => widthGiven(homes, name, text)\n",
				replacement: "\t\t\t\tonSome: () => Effect.void\n",
				why: "A family left to the process that uses it stays unsettled, so that process's next read of it is refused until a person settles the family again; the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original: "\t\tyield* settleTaken(name)\n",
				replacement: "\t\tyield* Effect.ignore(settleTaken(name))\n",
				why: "A family is collected whether or not its settle could be taken, so one is removed under its own settle as it runs, and two collections remove one family at once; the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original:
					"\t\tconst width = yield* widthTaken(homes, name)\n\t\tif (yield* inUse(name)) {\n",
				replacement:
					"\t\tconst used = yield* inUse(name)\n\t\tconst width = yield* widthTaken(homes, name)\n\t\tif (used) {\n",
				why: "A family's units are read while its state is whole, so a process that reaches it between that read and the removal finds it settled and starts a member from files being removed under it; the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original: "\t\tif (!collectible(now, own)) {\n",
				replacement: "\t\tif (false) {\n",
				why: "A family is removed by what was read of it before its settle was taken, so one whose folder was made again meanwhile, its owner back in it, loses its state and data; the property fails."
			}
		]
	}
)
