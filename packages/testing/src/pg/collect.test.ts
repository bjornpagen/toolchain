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
 * listed it; one nothing uses is unsettled before its units are read, then removed. And what a family with no state
 * left in the data home goes where a claim names the family or its state settled an image that is there, and nothing
 * uses it: its claims, the images its state settled (their folder too, once it holds none), and its members' entries
 * that are a throwaway's (a link to freed data, a folder marked a throwaway's); never a kept member's folder, a link to
 * data that is there, an image the family's state in another states home settled, nor one no settle wrote settings
 * for; a family that only its members' entries and such images name is left, and so is a folder of the images' home
 * that is no family's. Oracle: the specification, stated in the checks.
 */
import { Array as Arr, Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { boolean, element, finite } from "#gen.ts"
import { assertThat, multisetOf } from "#matcher.ts"
import {
	claimsPlanted,
	claimsThere,
	collectedWatched,
	entriesThere,
	imagePlanted,
	memberSettling,
	membersPlanted,
	type Naming,
	namings,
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
import { claimsFreed, imagesOf, portsHeld, stateWidth, widthRecorded } from "#pg/family.ts"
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
					'\t\tyield* now === "absent" ? leftoversRemoved(homes, name, ports) : familyRemoved(homes, name)\n',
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

export const whatAFamilyWithNoStateLeftGoes = property.exhaust(
	finite((source): { named: Naming; beside: boolean; used: boolean } => ({
		named: source.draw(element(namings)),
		beside: source.draw(boolean),
		used: source.draw(boolean)
	})),
	{
		box: "another cluster's family with no state that left four members' entries in the data home (a link to freed data, a folder marked a throwaway's, a kept member's folder, a link to data that is there), named by a claim, by an image its state settled, by both or by neither; beside two more images of its name or none (one its state in another states home settled, one no settle wrote settings for); a member's settle of it running or nothing using it; beside a folder of the images' home that is no family's, holding an image settled as a family's is",
		needs: {},
		situations: [],
		check:
			() =>
			({ named, beside, used }) =>
				Effect.scoped(
					Effect.gen(function* () {
						const cluster = yield* clusterOf({ tls: true, spread: false, room: true })
						yield* removedAtEnd(cluster)
						const other = yield* clusterOf({ tls: true, spread: false, room: true })
						yield* removedAtEnd(other)
						const homes = yield* scratchHomes
						const account = yield* scratchHomes
						const name = `${other.unit}-0123abcd`
						const claimed = named === "a claim" || named === "both"
						const imaged = named === "its images" || named === "both"
						const members = yield* membersPlanted(homes, name)
						const ports = yield* claimsPlanted(homes, claimed ? [`${name}-0`] : [])
						const images = imagesOf(homes.data, name)
						if (imaged) {
							yield* imagePlanted(homes, name, "own", Option.some(homes.states))
						}
						if (beside) {
							yield* imagePlanted(homes, name, "another", Option.some(account.states))
							yield* imagePlanted(homes, name, "unsettled", Option.none())
						}
						const stray = yield* imagePlanted(
							homes,
							`${other.unit}-stray`,
							"own",
							Option.some(homes.states)
						)
						if (used) {
							yield* memberSettling(name)
						}
						const collected = yield* familiesCollected(homes, cluster.unit)
						const entries = yield* entriesThere([
							...members,
							`${images}/own`,
							`${images}/another`,
							`${images}/unsettled`,
							images,
							stray
						])
						const claims = yield* claimsThere(homes, ports)
						const goes = named !== "neither" && !used
						const own = imaged && !goes
						assert.deepEqual(
							{ collected, entries, claims },
							{
								collected: goes ? [name] : [],
								entries: [!goes, !goes, true, true, own, beside, beside, own || beside, true],
								claims: claimed ? [!goes] : []
							}
						)
					})
				),
		oracle: {
			kind: "specification",
			name: "what a family with no state left is removed where a claim names the family or its state settled an image that is there, and nothing uses it: its claim, the images its state settled and their folder once it holds none, its link to freed data and its folder marked a throwaway's; its kept member's folder and its link to data that is there are left, and so are an image its state in another states home settled and one no settle wrote settings for; a family that only its members' entries and such images name, and one a member's settle of which runs, are left with everything they left, and so is a folder of the images' home that is no family's"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/pg/collect.ts",
				original: "\t\t\tArr.dedupe([...Arr.map(claimed, ([family]) => family), ...imaged]),\n",
				replacement: "\t\t\tArr.map(claimed, ([family]) => family),\n",
				why: "A family with no state is read by its claims alone, so one whose claims are gone keeps its images for good (2026-12-26: two families' on this account, 783 MB); the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\tyield* entriesRemoved(disposed)\n",
				replacement: "",
				why: "No member's entry of a family with no state is removed, so each link to a member's freed data stays in the data home under a name no family has; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\tconst disposed = yield* Effect.filter(members, disposable)\n",
				replacement: "\t\tconst disposed = members\n",
				why: "Every member's entry of a family with no state is removed, so a kept member's data goes, a development database's, though no state says its checkout is gone; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\t\treturn !(yield* exists(entry))\n",
				replacement: "\t\t\treturn true\n",
				why: "A link to data that is there is removed, so a member in memory loses its link while its data stays in memory, which nothing then frees; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\treturn yield* exists(`${entry}/${throwawayFile}`)\n",
				replacement: "\t\treturn false\n",
				why: "A folder marked a throwaway's is left, so the files of a throwaway member whose unit ended without removing them stay for good once its family's state is gone; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\tyield* entriesRemoved(images)\n",
				replacement: "",
				why: "The images of a family with no state are left, so a cluster's worth of templates stays in the data home for each family whose state is gone; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original:
					'\t\t\tEffect.map((text) =>\n\t\t\t\tArr.contains(Str.split(text, "\\n"), settingLine(["hba_file", hbaFileOf(state)]))\n\t\t\t),\n',
				replacement: '\t\t\tEffect.map((text) => Str.includes("hba_file = ")(text)),\n',
				why: "An image any state settled reads as this state's, so a settle whose states home is not the account's, as every test's is, removes the images of every idle family on the account, each of which has no state in that home; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original:
					'\t\t\t\tArr.contains(Str.split(text, "\\n"), settingLine(["hba_file", hbaFileOf(state)]))\n\t\t\t),\n\t\t\tEffect.orElseSucceed(() => false)\n',
				replacement:
					'\t\t\t\tArr.contains(Str.split(text, "\\n"), settingLine(["hba_file", hbaFileOf(state)]))\n\t\t\t),\n\t\t\tEffect.orElseSucceed(() => true)\n',
				why: "An image with no settings file, which no state says it settled, reads as this state's and is removed with the family's entries; the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original: "\t\t\tports.has(family) ? Effect.succeed(true) : imagedIn(homes, family)\n",
				replacement: "\t\t\tEffect.succeed(true)\n",
				why: "A family with no state is collected for its images' folder alone, whichever states home settled them, so a settle whose states home is not the account's removes the throwaway members' entries of every idle family on the account; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\tif (emptied) {\n",
				replacement: "\t\tif (false) {\n",
				why: "The folder of a family's images stays once every image in it is removed, an empty folder for each family whose state is gone, which every later settle reads; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\tif (emptied) {\n",
				replacement: "\t\tif (true) {\n",
				why: "The folder of a family's images is removed with whatever it holds, so an image the family's state in another states home settled goes with those this state settled; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original:
					"\t\t\tEffect.map((entries) => Arr.filter(entries, (name) => familyName.test(name)))\n",
				replacement: "\t\t\tEffect.map((entries) => entries)\n",
				why: "Every folder of the images' home is read as a family's, so one that is no family's is removed as a family with no state left it; the property fails."
			},
			{
				file: "packages/testing/src/pg/collect.ts",
				original: "\t\tif (yield* inUse(name)) {\n",
				replacement: "\t\tif (false) {\n",
				why: "What a family left is removed whatever uses the family, so the images of a family whose state is gone are removed under the units of its members that still run, which keep an image as they stop; the property fails."
			}
		]
	}
)
