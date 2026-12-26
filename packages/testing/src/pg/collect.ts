import { Array as Arr, Effect, type FileSystem, Option, String as Str } from "effect"
import { ChildProcess, type ChildProcessSpawner } from "effect/process"
import { darwinStopFamily, isDarwin } from "#pg/darwin.ts"
import {
	claimants,
	familiesImaged,
	familyOfUnit,
	familyRemoved,
	familyStates,
	type Homes,
	imagedIn,
	leftoversRemoved,
	type Recorded,
	recordedNow,
	widthGiven,
	widthTaken
} from "#pg/family.ts"
import { holderEnded, pipeHeld } from "#pg/hold.ts"
import { succeeded } from "#pg/server.ts"
import type { UnitName } from "#pg/spec.ts"

/**
 * Collection: what every family's settle does first (settle.ts familySettled), for every repository on the account.
 * A family's state, its members' data, its images and its port claims go once its checkout is gone, whichever
 * repository's settle finds them: a repository's own settle reaches only while it has a checkout to settle from, so a
 * family of a repository settled once from a folder since deleted (a trial's clone, a one-off spec) stayed for good
 * where each settle read its own cluster's families alone, and so did every claim of a family removed by an older
 * pin, which named its family where a claim now names its member (2026-12-26, this account: 13 families of deleted
 * checkouts, of 12 clusters none of which had a family at a live checkout, and 2,342 of the 4,062 port claims naming a
 * family with no state; the first settle on this module removed them all in 9.0 s, where the settle before it took
 * 1.8 s and the one after it 1.4 s).
 *
 * What a family with no state left goes too: its claims, the images its state settled, and its throwaway members'
 * entries in the data home (that first settle left two such families their images, 783 MB, and a link each to a
 * member's freed data, which no claim named). A states home is a process's own and the data home the account's
 * (family.ts homesHere), and every test's family has its state in a scratch home and its images in the account's, so
 * a family with no state here is collected only by what says its state was here: a claim, which is in the states
 * home, or an image whose settings name the state (family.ts imagedIn). An image's folder alone names every idle
 * family of every other states home.
 *
 * A family is removed only by the process that holds its settle (settleTaken), and only where nothing uses it:
 *
 * - Its settle taken: the one unit a settle of the family runs as, made by the collecting process, so no settle of it
 *   runs while it is collected, two collections never remove one family, and a family whose settle runs is left to it.
 * - Read again under it (family.ts recordedNow): a checkout made again since the states were listed is a checkout.
 * - Unsettled (family.ts widthTaken) before its units are read: a process that reaches the family after that finds a
 *   state never settled and asks for the family's settle, which waits on the taken unit, where one that found its
 *   state whole would start a member from files being removed under it.
 * - Its units read (inUse): a hold, a lease, a member, a member's settle, in any state but stopped, is a process that
 *   uses the family now (one still running from a folder since deleted, or back in a folder made again), and the
 *   family is left whole, its width given back.
 *
 * What is left to chance: a process that reaches a family in the milliseconds between that read and the removal's end
 * finds it unsettled, waits for the collection and is refused its member once, told to settle the family; nothing of
 * a family is removed under a holder the read saw.
 */

/** The name of the unit a settle of `named` runs as, a family's or a member's: `<named>-settle` (settle.ts settleUnit). */
export const settleNameOf = (named: string): string => `${named}-settle`

/**
 * What the unit that takes a family's settle runs (settleTaken): a line that says the unit is made, then its standard
 * input read to its end, as a hold's shell reads its own (hold.ts HOLDER).
 */
const TAKEN = "echo taken; while read -r _; do :; done"

/**
 * The settle of the family `name` taken by this process for the enclosing scope: the unit its settle runs as
 * (settleNameOf) made by this process (hold.ts pipeHeld), a oneshot whose shell reads a pipe only this process writes,
 * so it lasts as the scope does and ends as this process does, however it ends. systemd makes one unit of a name: while
 * this one lasts no settle of the family starts, its `systemd-run` refused, and a process that asks for one waits on
 * this unit (settle.ts unitSettled joins it). Fails where a unit of that name is loaded already: a settle of the family
 * runs, or another process collects it.
 */
const settleTaken = (name: string) =>
	Effect.acquireRelease(
		pipeHeld(
			{ cluster: name, doing: `taking its settle, ${settleNameOf(name)}, to collect it` },
			settleNameOf(name),
			["--pipe", "-p", "Type=oneshot"],
			TAKEN
		),
		holderEnded
	)

/** What `systemctl list-units` gives as ACTIVE for a unit that neither runs nor is about to: stopped, or failed. */
const STOPPED: ReadonlyArray<string> = ["inactive", "failed"]

/**
 * Whether a unit of the family `name` is in use: one of the account's units named for the family or a member of it
 * (`<name>-*`: its holds, its members' leases, settles, starts and restarts; `postgres@<name>-*`: its members) is in any
 * state but stopped (STOPPED), the unit that takes its settle aside (settleTaken). Read off systemd (`systemctl --user
 * list-units --all`, a line a unit: its name, whether it is loaded, and its state); a family whose units cannot be
 * read counts as in use.
 */
const inUse = (name: string) =>
	Effect.match(
		succeeded(
			{ cluster: name, doing: "listing its units to collect it" },
			ChildProcess.make("systemctl", [
				"--user",
				"list-units",
				"--all",
				"--plain",
				"--no-legend",
				`${name}-*`,
				`postgres@${name}-*`
			])
		),
		{
			onFailure: () => true,
			onSuccess: (listed) =>
				Arr.some(Arr.filter(Str.split("\n")(listed), Str.isNonEmpty), (line) => {
					const [unit = "", , active = "unread"] = Arr.filter(Str.split(" ")(line), Str.isNonEmpty)
					return unit !== `${settleNameOf(name)}.service` && !Arr.contains(STOPPED, active)
				})
		}
	)

/**
 * Whether a family whose state records `now` (family.ts Recorded) is collected: one with no state, what it left being
 * no family's; one whose checkout is gone, whichever cluster's; and one made at a place inside a checkout only where it
 * is of the settling cluster (`own`), whose pin this is: another repository's pin may reach its families there still.
 */
const collectible = (now: Recorded, own: boolean): boolean => {
	switch (now) {
		case "absent":
		case "gone":
			return true
		case "within":
			return own
		case "unrecorded":
		case "live":
			return false
	}
}

/**
 * The family `name` in `homes` collected, if it is to be (collectible) and nothing uses it: its settle taken
 * (settleTaken), its state read again under it, unsettled (family.ts widthTaken), its units read (inUse), and then
 * everything of it removed (family.ts familyRemoved), or, where it has no state, what it left (family.ts
 * leftoversRemoved: its claims at `ports`, the images its state settled, and its members' entries that are a
 * throwaway's; the data home is the workbench's, and a folder there that is no throwaway's is its owner's data, which
 * no state says is unreached).
 * Whether it was removed: not where its settle is taken already, it is a checkout's again, or a unit of it is in use,
 * its width then given back.
 */
const collected = (homes: Homes, name: string, own: boolean, ports: ReadonlyArray<number>) =>
	Effect.gen(function* () {
		yield* settleTaken(name)
		const now = yield* recordedNow(homes, name)
		if (!collectible(now, own)) {
			return false
		}
		const width = yield* widthTaken(homes, name)
		if (yield* inUse(name)) {
			yield* Option.match(width, {
				onNone: () => Effect.void,
				onSome: (text) => widthGiven(homes, name, text)
			})
			return false
		}
		yield* now === "absent" ? leftoversRemoved(homes, name, ports) : familyRemoved(homes, name)
		return true
	}).pipe(
		Effect.scoped,
		Effect.orElseSucceed(() => false)
	)

/**
 * Every family in `homes` that no checkout reaches removed, as the settle of a family of the cluster `unit` finds them:
 * each state named as a family whose recorded checkout is gone, whichever cluster's, or, of `unit`'s own families, a
 * place inside a checkout (collectible), and each family with no state that a claim names or whose state settled an
 * image that is there still (family.ts claimants, imagedIn), what it left; each one by one, under its own settle and
 * only where nothing uses it (collected). A state that records no checkout (a cluster of before families) is never
 * touched; neither is an image another states home's family settled, nor a folder of the data home that neither a
 * state, a claim nor such an image names a family for: its name alone does not say it is a member's. Returns the
 * names removed.
 *
 * On macOS, where no systemd names a family's settle or lists its units, collection is what it was: the families of
 * `unit` alone whose checkout is gone or a place inside one, each stopped (darwin.ts darwinStopFamily) and removed,
 * nothing a family with no state left read. No property runs there.
 */
export const familiesCollected = (
	homes: Homes,
	unit: UnitName
): Effect.Effect<
	ReadonlyArray<string>,
	never,
	FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const own = familyOfUnit(unit)
		const states = yield* familyStates(homes)
		if (isDarwin) {
			const gone = yield* Effect.filter(Arr.filter(states, own), (name) =>
				Effect.map(recordedNow(homes, name), (now) => now === "gone" || now === "within")
			)
			yield* Effect.forEach(gone, (name) => darwinStopFamily(homes.data, name), { discard: true })
			yield* Effect.forEach(gone, (name) => familyRemoved(homes, name), { discard: true })
			return gone
		}
		const claimed = yield* claimants(homes)
		const ports = new Map(claimed)
		const imaged = yield* familiesImaged(homes.data)
		const recorded = yield* Effect.filter(states, (name) =>
			Effect.map(recordedNow(homes, name), (now) => collectible(now, own(name)))
		)
		const stateless = Arr.filter(
			Arr.dedupe([...Arr.map(claimed, ([family]) => family), ...imaged]),
			(family) => !Arr.contains(states, family)
		)
		const left = yield* Effect.filter(stateless, (family) =>
			ports.has(family) ? Effect.succeed(true) : imagedIn(homes, family)
		)
		const removed = yield* Effect.forEach([...recorded, ...left], (name) =>
			Effect.map(
				collected(
					homes,
					name,
					own(name),
					Option.getOrElse(Option.fromUndefinedOr(ports.get(name)), () => [])
				),
				(was) => Option.liftPredicate(name, () => was)
			)
		)
		return Arr.getSomes(removed)
	})
