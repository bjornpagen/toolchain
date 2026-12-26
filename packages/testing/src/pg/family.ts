import { regex } from "arkregex"
import {
	Array as Arr,
	Brand,
	Config,
	Effect,
	FileSystem,
	Formatter,
	Option,
	Order,
	Record as Rec,
	Result,
	String as Str
} from "effect"
import { ChildProcess, type ChildProcessSpawner } from "effect/process"
import { ClusterFailed, failed, ran, type Step, succeeded } from "#pg/server.ts"
import { membersOf, settingLine } from "#pg/settings.ts"
import { type LocalCluster, UnitName } from "#pg/spec.ts"
import { LISTENING, portOf, socketOf, tcpSocketsOf, tcpTablesAt } from "#runner/backends.ts"
import { unwatched } from "#runner/observe.ts"

/**
 * A repository's cluster at one checkout: its family. Every run of a checkout, and every command and script run from
 * it, reaches the checkout's own family, `<unit>-<key>` (familyOf), and no other checkout's: trunk's worktree has one,
 * and each lane's workspace another. So the workers one member serves are its own run's, as its spec sizes them, never
 * those of every run on the machine at once (2026-11-22: trunk's 32-worker pg tier and every lane's run on grizzle's
 * one family, 54 to 75% of its busy backends waiting on SSI's cluster-wide LWLocks). A family's state lives as long as
 * its checkout and goes with it (collect.ts familiesCollected); its members' data lives as long as their units run, its templates
 * kept between the checkout's runs while it does. A member in memory (a pattern of ~/.config/postgres/memory matching
 * its name) runs with its spec or holds no memory: the workbench's postgres@ unit removes its data as it stops, but not
 * as it restarts, and refuses to start it bare, without the spec that went with its files
 * (~/Documents/beefy-workspace/workbench/parts/postgres/files/postgres-cluster); the next settle makes it again in
 * seconds (settle.ts freedForgotten).
 */

/**
 * The real path of the checkout whose family a process reaches (a lane's workspace, trunk's worktree): its workspace's
 * root, which every package of it shares (checkoutOfPath), so a run, a command and a script of any package of one
 * checkout reach one family. Read once at a process's boundary (checkoutHere) and taken by everything after it.
 */
export type Checkout = string & Brand.Brand<"Checkout">

const checkoutOf = Brand.nominal<Checkout>()

/** Node's paths, which a checkout's parents and a `.git` file's relative git directory are resolved by. */
const paths = process.getBuiltinModule("node:path")

/**
 * The variable that names the checkout a process reaches the family of, where its working directory is not that
 * checkout: toolchain-test gives it the workers it forks in a mutant's worker tree (runner/lease.ts), so they reach the
 * family of the checkout the tree was made from.
 */
export const checkoutVariable = "TOOLCHAIN_PG_CHECKOUT"

/** The file that marks a pnpm workspace's root, which every package of the workspace lies under. */
const workspaceMarker = "pnpm-workspace.yaml"

/** The entry that marks a repository's root: git's directory, or the file a worktree's holds in its place. */
const repositoryMarker = ".git"

/** The nearest directory at or above `path` that holds an entry named `marker`, if any. */
const nearestHolding = (
	path: string,
	marker: string
): Effect.Effect<Option.Option<string>, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		let at = path
		for (;;) {
			if (yield* Effect.orElseSucceed(fs.exists(`${at}/${marker}`), () => false)) {
				return Option.some(at)
			}
			const up = paths.dirname(at)
			if (up === at) {
				return Option.none()
			}
			at = up
		}
	})

/**
 * The checkout the real path `path` lies in (Checkout): the nearest directory at or above it that holds
 * pnpm-workspace.yaml, its workspace's root, which every package of the workspace shares; else the nearest that holds
 * .git, its repository's root; else `path` itself. So every package of one checkout reaches one family, where each
 * package root was a checkout of its own (metis, 2026-11-23: its suites, run from packages/database, syscall-handlers
 * and syzkaller-upstream, reached three families, two never settled).
 */
export const checkoutOfPath = (
	path: string
): Effect.Effect<Checkout, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const workspace = yield* nearestHolding(path, workspaceMarker)
		if (Option.isSome(workspace)) {
			return checkoutOf(workspace.value)
		}
		const repository = yield* nearestHolding(path, repositoryMarker)
		return repository.pipe(
			Option.getOrElse(() => path),
			checkoutOf
		)
	})

/**
 * The checkout this process reaches the family of (Checkout): that of the real path `checkoutVariable` names when it is
 * set, and by default that of the working directory, the package root every toolchain command and every run's worker
 * runs from: its workspace's root (checkoutOfPath). Its process's boundary reads it once (toolchain-pg's main, pgClusterLayer).
 */
export const checkoutHere: Effect.Effect<Checkout, ClusterFailed, FileSystem.FileSystem> =
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const named = yield* Config.String(checkoutVariable).pipe(Config.option, Effect.orDie)
		const path = Option.getOrElse(named, () => ".")
		const real = yield* Effect.mapError(fs.realPath(path), (error) =>
			ClusterFailed.make({
				cluster: checkoutVariable,
				message: `the checkout ${path}: ${error.message}`
			})
		)
		return yield* checkoutOfPath(real)
	})

/** A checkout's real path, as a test names one it made. */
export const checkoutAt = (path: string): Checkout => checkoutOf(path)

/**
 * Where families live: `states`, a directory a family (its owner's password, hba file, unrelated CA and the checkout it
 * records) beside the directory of port claims (claimsDirectory); and `data`, the workbench's postgres@ units' data, a
 * directory a member (for a member in memory, a link to its data in /dev/shm, which names nothing once its unit
 * stopped). Read once at a process's boundary (homesHere); a test gives its own.
 */
export type Homes = Readonly<{ states: string; data: string }>

/**
 * The homes of this account (Homes): states `${XDG_STATE_HOME:-~/.local/state}/toolchain-pg`, and data
 * `~/.local/var/postgres`, where the workbench's postgres@ template keeps each member's.
 */
export const homesHere: Effect.Effect<Homes, ClusterFailed> = Effect.mapError(
	Effect.gen(function* () {
		const home = yield* Config.String("HOME")
		const base = yield* Config.withDefault(Config.String("XDG_STATE_HOME"), `${home}/.local/state`)
		return { states: `${base}/toolchain-pg`, data: `${home}/.local/var/postgres` }
	}),
	() =>
		ClusterFailed.make({
			cluster: "HOME",
			message: "HOME is unset: every family's state and data are under it"
		})
)

/**
 * A checkout's family of a cluster as a process of a run of `width` workers reaches it: the cluster's spec, the
 * checkout, its name (familyOf) and its homes, and the width its state and its members are sized for, the run's
 * testWorkers (workers.ts), which its members' count and each member's share of the workers derive from (settings.ts
 * membersOf, shareOf). Its name is as its cluster's durability names it (Naming): a kept family's by its checkout
 * alone, a throwaway family's by everything its members' settings are a function of.
 */
export type CheckoutFamily = Readonly<{
	cluster: LocalCluster
	checkout: Checkout
	name: UnitName
	homes: Homes
	width: number
}>

/**
 * The digits of a checkout's key: the first of its path's SHA-256, as hexadecimal.
 *
 * @formatConstant a family's key: 8 hexadecimal digits, 32 bits, so two checkouts of one repository share a family
 * only by a collision of their paths' digests; with the spec's unit (spec.ts specUnitPattern, 36 characters at most)
 * and a member's `-<index>`, a member's unit name stays a UnitName
 */
const keyDigits = 8

/** A family's name after its cluster's unit and a hyphen: its key's 8 hexadecimal digits (keyDigits). */
const familyKey = regex("^[0-9a-f]{8}$")

/** Whether `name` names a family of the cluster `unit`: `<unit>-<key>` (familyNameOf). */
export const familyOfUnit =
	(unit: string) =>
	(name: string): boolean =>
		Str.startsWith(`${unit}-`)(name) && familyKey.test(Str.slice(unit.length + 1)(name))

/**
 * A family's name, whatever its cluster: a spec's unit name (spec.ts specUnitPattern), a hyphen and its key (familyKey).
 * What collection reads the states home and the port claims by, where the families of every repository on the account
 * are (collect.ts familiesCollected).
 */
const familyName = regex("^[a-z][a-z0-9-]{0,35}-[0-9a-f]{8}$")

/** A member's name, whatever its cluster: its family's name (familyName), a hyphen and its index in decimal. */
const memberName = regex("^(?<family>[a-z][a-z0-9-]{0,35}-[0-9a-f]{8})-[0-9]+$")

/**
 * What a family is named by, by what its cluster's data is worth (spec.ts Durability). A kept family, a person's own data,
 * by its checkout alone, the name every family had before a family was named by its settings: so a change of its
 * spec, its lock table, its sessions or its port, reaches the same member and its data, and is applied by a restart
 * (settle.ts memberSettled), where a name that held the spec opened an empty cluster at every change of a setting, its
 * data left under the old name (METIS-DBOPT, 2026-11-26: metis's development family's name, computed for its spec at
 * 4096 locks and at 4097, was two names). A kept cluster has no workers (spec.ts SessionsSizing), so no run's width moves
 * it. A throwaway family by everything its members' settings are a function of (settings.ts: max_connections,
 * max_wal_senders and the lock table sized by the width; the rest by the spec), so two holders of one member never
 * want it settled differently, and no settle restarts a member under another holder for its own settings: two runs of
 * one checkout at different widths shared one family, and each run's settle sized its members for its own width and
 * restarted them under the other's connections, which the server ended (57P01, STOREDERIVE4's soundness gate,
 * 2026-11-25: member 0 of STOREDERIVE4-fix's family restarted at 21:16:05 and 21:16:11Z, its connections terminated by
 * administrator command at those instants).
 */
type Naming =
	| Readonly<{ kind: "kept"; checkout: Checkout }>
	| Readonly<{ kind: "throwaway"; checkout: Checkout; width: number; cluster: LocalCluster }>

/** `cluster`'s naming at `checkout` for a run of `width` workers (Naming), by its durability. */
const namingOf = (cluster: LocalCluster, checkout: Checkout, width: number): Naming =>
	cluster.durability === "kept"
		? { kind: "kept", checkout }
		: { kind: "throwaway", checkout, width, cluster }

/** The text a family's name hashes (Naming): a kept family's checkout; a throwaway family's checkout, width and spec. */
const namedBy = (naming: Naming): string => {
	switch (naming.kind) {
		case "kept":
			return naming.checkout
		case "throwaway":
			return `${naming.checkout}\n${String(naming.width)}\n${Formatter.format(naming.cluster)}`
	}
}

/**
 * `cluster`'s family's name at `checkout` for a run of `width` workers: `<unit>-<the first 8 hex digits of the SHA-256 of
 * what it is named by (Naming)>`.
 */
const familyNameOf = (cluster: LocalCluster, checkout: Checkout, width: number): UnitName => {
	const digest = process
		.getBuiltinModule("node:crypto")
		.createHash("sha256")
		.update(namedBy(namingOf(cluster, checkout, width)))
		.digest("hex")
	return UnitName(`${cluster.unit}-${Str.slice(0, keyDigits)(digest)}`)
}

/** `cluster`'s family at `checkout` in `homes` (familyNameOf), as a run of `width` workers reaches it (CheckoutFamily). */
export const familyOf = (
	cluster: LocalCluster,
	checkout: Checkout,
	homes: Homes,
	width: number
): CheckoutFamily => ({
	cluster,
	checkout,
	name: familyNameOf(cluster, checkout, width),
	homes,
	width
})

/**
 * The names of `family`'s members, its members' unit instance names, `<family>-<i>` for each of the members its sizing
 * gives a run of its width (settings.ts membersOf).
 */
export const memberNames = (family: CheckoutFamily): Arr.NonEmptyReadonlyArray<string> => {
	const count = membersOf(family.cluster.sizing, family.width)
	return Arr.prepend(
		Array.from({ length: Math.max(0, count - 1) }, (_, at) => `${family.name}-${at + 1}`),
		`${family.name}-0`
	)
}

/** A member's unit, as systemctl names it. */
export const unitOf = (name: string): string => `postgres@${name}.service`

/**
 * The slice every unit the toolchain starts for `cluster` runs in, its repository's: the first word of its unit name
 * (`grizzle-test` in grizzle.slice), so a family's settles, holds and leases are weighed with the rest of its
 * repository's work.
 */
export const sliceOf = (cluster: LocalCluster): string =>
	`${Option.getOrElse(Arr.head(Str.split(cluster.unit, "-")), () => cluster.unit)}.slice`

/**
 * The name of the directory of port claims in the states home: a file a claimed port, `<port>`, holding the member that
 * claimed it (`<family>-<i>`), so each member's port is its own claim and one member's moves alone (portMoved). No
 * family's name is it (UnitName: a family's has a hyphen).
 */
const claimsDirectory = "ports"

/** The file in a family's state that names its checkout, read by collection. */
const checkoutFile = "checkout"

/** The file in a family's state that names the width its state was settled for (widthRecorded). */
const widthFile = "width"

/** A family's state directory: `<states>/<family>`. */
export const stateOf = (family: CheckoutFamily): string => `${family.homes.states}/${family.name}`

/**
 * The hba file of the family state at `state`, which the settle of each of its members sets the member's hba_file to
 * (settle.ts stateFiles, expectedSettings): so a member's settings, and an image kept of its folder, name the state
 * that settled it (settledWith).
 */
export const hbaFileOf = (state: string): string => `${state}/pg_hba.conf`

/**
 * The checkout `family` records, in its state directory (made if absent), written by settle so collection can tell when
 * it is gone (recordedNow).
 */
export const checkoutRecorded = (family: CheckoutFamily, step: Step) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const state = stateOf(family)
		yield* fs.makeDirectory(state, { recursive: true }).pipe(
			Effect.andThen(fs.writeFileString(`${state}/${checkoutFile}`, `${family.checkout}\n`)),
			Effect.mapError((error) => failed(step, `${state}/${checkoutFile}: ${error.message}`))
		)
	})

/**
 * The width `family`'s state was settled for, recorded in its state directory by settle once the ports of the members
 * that width gives are claimed (settle.ts familySettled): what a run of another width finds, and settles its own width's
 * state over (settle.ts memberBroughtUp), and what a command of no width of its own reads the family at (settle.ts
 * familyAsSettled).
 */
export const widthRecorded = (family: CheckoutFamily, step: Step) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		Effect.mapError(
			fs.writeFileString(`${stateOf(family)}/${widthFile}`, `${family.width}\n`),
			(error) => failed(step, `${stateOf(family)}/${widthFile}: ${error.message}`)
		)
	)

/** A width as a family's state records it: a whole number of workers, one at least, in decimal. */
const widthText = regex("^[1-9][0-9]*$")

/** The width `family`'s state records (widthRecorded), or none where its state records none: a family never settled. */
export const stateWidth = (family: CheckoutFamily) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.readFileString(`${stateOf(family)}/${widthFile}`).pipe(
			Effect.map((text) =>
				Option.map(
					Option.liftPredicate(Str.trim(text), (trimmed) => widthText.test(trimmed)),
					Number
				)
			),
			Effect.orElseSucceed(() => Option.none<number>())
		)
	)

/**
 * The width the family `name`'s state in `homes` records (widthRecorded) taken from it: its file's text, the file
 * removed, or none where its state records none. Without it the state is one never settled: every read of the family
 * and every member's settle refuses it (settle.ts familyState), and a worker's first need asks for the family's settle
 * before its member's (settle.ts memberBroughtUp), so a process that reaches the family after this starts no member of
 * it from the state as it was. What collection does to a family before it reads what uses it (collect.ts).
 */
export const widthTaken = (homes: Homes, name: string) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) => {
		const file = `${homes.states}/${name}/${widthFile}`
		return fs.readFileString(file).pipe(
			Effect.tap(() => fs.remove(file)),
			Effect.option
		)
	})

/** The width `text` given back to the family `name`'s state in `homes`, as widthTaken took it. */
export const widthGiven = (homes: Homes, name: string, text: string) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		Effect.ignore(fs.writeFileString(`${homes.states}/${name}/${widthFile}`, text))
	)

/**
 * The families of `cluster` at `checkout` in `homes`, one for each width a run of the checkout settled one for: each
 * state whose recorded checkout is `checkout`, at the width it records, whose name is that width's under the cluster's
 * spec now (familyNameOf), in their states' order.
 */
export const familiesAt = (
	cluster: LocalCluster,
	checkout: Checkout,
	homes: Homes
): Effect.Effect<ReadonlyArray<CheckoutFamily>, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const entries = yield* Effect.orElseSucceed(
			fs.readDirectory(homes.states),
			(): ReadonlyArray<string> => []
		)
		const named = Arr.filter(Arr.sort(entries, Order.String), familyOfUnit(cluster.unit))
		const found = yield* Effect.forEach(named, (name) =>
			Effect.gen(function* () {
				const recorded = yield* recordedCheckout(`${homes.states}/${name}`)
				if (!Option.contains(recorded, checkout)) {
					return Option.none<CheckoutFamily>()
				}
				const text = yield* Effect.orElseSucceed(
					fs.readFileString(`${homes.states}/${name}/${widthFile}`),
					() => ""
				)
				return Option.liftPredicate(Str.trim(text), (trimmed) => widthText.test(trimmed)).pipe(
					Option.map((width) => familyOf(cluster, checkout, homes, Number(width))),
					Option.filter((family) => family.name === name)
				)
			})
		)
		return Arr.getSomes(found)
	})

/** A port claim's file name: the port, in decimal. */
const claimName = regex("^[0-9]{1,5}$")

/** A member's index after its family's name and a hyphen, in decimal. */
const memberIndex = regex("^[0-9]+$")

/** Whether `text` names a member of the family `family`: `<family>-<i>`. */
const memberOf = (family: string) => (text: string) =>
	Str.startsWith(`${family}-`)(text) && memberIndex.test(Str.slice(family.length + 1)(text))

/** Every claim in `homes`: the text its file holds, trimmed, and its port. */
const claimsIn = (homes: Homes) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const directory = `${homes.states}/${claimsDirectory}`
		const files = yield* Effect.orElseSucceed(
			fs.readDirectory(directory),
			(): ReadonlyArray<string> => []
		)
		return yield* Effect.forEach(
			Arr.filter(files, (file) => claimName.test(file)),
			(file) =>
				fs.readFileString(`${directory}/${file}`).pipe(
					Effect.orElseSucceed(() => ""),
					Effect.map((text): readonly [text: string, port: number] => [
						Str.trim(text),
						Number(file)
					])
				)
		)
	})

/**
 * The claims of the family `family`'s members in `homes`, ascending by port: each claim file holding the name of one of
 * its members (memberOf), as that member's name and its port.
 */
const claimsOf = (homes: Homes, family: string) =>
	Effect.map(claimsIn(homes), (claims) =>
		Arr.sort(
			Arr.filter(claims, ([text]) => memberOf(family)(text)),
			Order.mapInput(Order.Number, ([, port]: readonly [string, number]) => port)
		)
	)

/**
 * The family a claim's text names: the text itself where it is a family's name (familyName: a claim an older pin wrote,
 * which held its family's name), else the family of the member it names (memberName), and none where it names neither.
 * A family's name is read first: a member's index is never a key's 8 digits.
 */
const claimantOf = (text: string): Option.Option<string> =>
	familyName.test(text)
		? Option.some(text)
		: Option.fromNullishOr(memberName.exec(text)?.groups.family)

/** The families the claims in `homes` name (claimantOf), each once, with the ports its claims are at. */
export const claimants = (
	homes: Homes
): Effect.Effect<
	ReadonlyArray<readonly [family: string, ports: ReadonlyArray<number>]>,
	never,
	FileSystem.FileSystem
> =>
	Effect.map(claimsIn(homes), (claims) =>
		Arr.map(
			Rec.toEntries(
				Arr.groupBy(
					Arr.flatMap(claims, ([text, port]) =>
						Option.match(claimantOf(text), {
							onNone: () => [],
							onSome: (family) => [{ family, port }]
						})
					),
					(claim) => claim.family
				)
			),
			([family, held]): readonly [family: string, ports: ReadonlyArray<number>] => [
				family,
				Arr.map(held, (claim) => claim.port)
			]
		)
	)

/**
 * The claims at `ports` in `homes` that name the family `name` (claimantOf) removed: each read again as it is removed,
 * so a port another family claimed since `ports` was read stays that family's.
 */
export const claimsFreed = (homes: Homes, name: string, ports: ReadonlyArray<number>) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		Effect.forEach(
			ports,
			(port) => {
				const file = `${homes.states}/${claimsDirectory}/${port}`
				return fs.readFileString(file).pipe(
					Effect.flatMap((text) =>
						Option.contains(claimantOf(Str.trim(text)), name) ? fs.remove(file) : Effect.void
					),
					Effect.ignore
				)
			},
			{ discard: true }
		)
	)

/** Node's sockets. */
const net = process.getBuiltinModule("node:net")

/** The addresses a member's TLS listener binds when it listens at localhost: IPv4's and IPv6's loopback. */
const loopbacks = ["127.0.0.1", "::1"] as const

/** Whether nothing listens at `port` on `host` now: a listener of ours binds it, and is closed. */
const freeAt = (port: number, host: string) =>
	Effect.callback<boolean>((resume) => {
		const server = net.createServer()
		server.once("error", () => resume(Effect.succeed(false)))
		server.listen({ port, host, exclusive: true }, () => {
			server.close(() => resume(Effect.succeed(true)))
		})
	})

/**
 * The most a TCP port can be.
 *
 * @formatConstant a TCP port: 16 bits, 1 to 65,535
 */
const portMax = 65_535

/**
 * A port member `name` claims in `homes`, the lowest from `from` that no member claims and nothing listens at on either
 * loopback: its claim file (`<states>/ports/<port>`, holding the member's name) created only where none is (O_EXCL,
 * flag `wx`), so of two members claiming at once one takes each port and the other goes on to the next. A claim is no
 * lock: nothing waits on one, and it is removed with its family (familyRemoved), as its member moves (portMoved), or by
 * collection where its family has no state (collect.ts familiesCollected).
 */
const claimed = (
	homes: Homes,
	name: string,
	from: number,
	step: Step
): Effect.Effect<number, ClusterFailed, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const directory = `${homes.states}/${claimsDirectory}`
		yield* Effect.mapError(fs.makeDirectory(directory, { recursive: true }), (error) =>
			failed(step, `${directory}: ${error.message}`)
		)
		for (let port = from; port <= portMax; port++) {
			const claimedBefore = yield* Effect.orElseSucceed(
				fs.exists(`${directory}/${port}`),
				() => true
			)
			if (claimedBefore) {
				continue
			}
			const free = yield* Effect.forEach(loopbacks, (host) => freeAt(port, host))
			if (!Arr.every(free, Boolean)) {
				continue
			}
			const took = yield* Effect.isSuccess(
				fs.writeFileString(`${directory}/${port}`, `${name}\n`, { flag: "wx" })
			)
			if (took) {
				return port
			}
		}
		return yield* failed(step, `no port from ${from} to ${portMax} is free to claim`)
	})

/** The names of `family`'s first `count` members, `<family>-<i>`, as memberNames names them. */
const membersCounted = (family: CheckoutFamily, count: number): ReadonlyArray<string> =>
	Array.from({ length: count }, (_, index) => `${family.name}-${index}`)

/**
 * Member `name` of `family`'s port: the port its claim holds (claimsOf), or one claimed for it (claimed) from `from`, the
 * spec's first port, where it holds none: a member its family's state was settled without (a family whose claims an
 * older pin wrote, holding the family's name) claims its own as it settles.
 */
export const portClaimed = (family: CheckoutFamily, name: string, from: number, step: Step) =>
	Effect.gen(function* () {
		const claims = yield* claimsOf(family.homes, family.name)
		return yield* Option.match(
			Arr.findFirst(claims, ([member]) => member === name),
			{
				onSome: ([, port]) => Effect.succeed(port),
				onNone: () => claimed(family.homes, name, from, step)
			}
		)
	})

/** The ports of `family`'s first `count` members, member i's the i-th, each its own claim (portClaimed). */
export const portsClaimed = (family: CheckoutFamily, count: number, from: number, step: Step) =>
	Effect.forEach(
		membersCounted(family, count),
		(member) => portClaimed(family, member, from, step),
		{
			concurrency: 1
		}
	)

/** The claims of `family`'s members now, each member's name and its port, ascending by port: what a run reads, claiming nothing. */
export const portsHeld = (family: CheckoutFamily) => claimsOf(family.homes, family.name)

/**
 * Member `name` of `family` at a fresh port: its claims removed and a port claimed for it again (claimed), from `from`,
 * the spec's first port, the lowest no member claims and nothing listens at. What a member's settle does where a
 * listener outside the member's unit took its port (settle.ts memberSettled): nothing outside the harness owns a
 * member's port for it, so the member moves to a free one and its family's other members keep theirs.
 */
export const portMoved = (family: CheckoutFamily, name: string, from: number, step: Step) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const claims = yield* claimsOf(family.homes, family.name)
		yield* Effect.forEach(
			Arr.filter(claims, ([member]) => member === name),
			([, port]) =>
				Effect.mapError(fs.remove(`${family.homes.states}/${claimsDirectory}/${port}`), (error) =>
					failed(step, `${family.homes.states}/${claimsDirectory}/${port}: ${error.message}`)
				),
			{ discard: true }
		)
		return yield* claimed(family.homes, name, from, step)
	})

/** A listener at a port that no process of a member's unit holds: its socket's inode and its owner's uid. */
type ForeignListener = Readonly<{ inode: string; uid: string }>

/**
 * What a check of a port reads of the machine, so a test counts it: a file's text, a directory's entries and a link's
 * text, each none where it cannot be read.
 */
export type ProcReader = Readonly<{
	text: (path: string) => Option.Option<string>
	entries: (path: string) => ReadonlyArray<string>
	link: (path: string) => Option.Option<string>
}>

/** The machine as a ProcReader reads it: node:fs's reads as they were before any guard (runner/observe.ts). */
export const machineReader: ProcReader = {
	text: (path) => Result.getSuccess(Result.try(() => unwatched.readFileSync(path, "utf8"))),
	entries: (path) =>
		Result.try(() => unwatched.readdirSync(path)).pipe(
			Result.getSuccess,
			Option.getOrElse(() => [])
		),
	link: (path) => Result.getSuccess(Result.try(() => unwatched.readlinkSync(path)))
}

/** Where a check of a port reads: the /proc of this process's network, and the cgroup tree a unit's processes are in. */
export type ProcRoots = Readonly<{ proc: string; cgroups: string }>

/** The machine's roots: /proc and cgroup v2's /sys/fs/cgroup. */
const machineRoots: ProcRoots = { proc: "/proc", cgroups: "/sys/fs/cgroup" }

/**
 * @formatConstant /proc/net/tcp's local address `<hex address>:<hex port>`, the port four uppercase hex digits, and
 * cgroup v2's cgroup.procs, a pid a line
 */
const PORT_FORMAT = { radix: 16, digits: 4 } as const

/** The TCP listeners at `port` in this process's network (/proc/net/tcp, tcp6, through `read`): each its inode and uid. */
export const listenersIn = (
	read: ProcReader,
	roots: ProcRoots,
	port: number
): ReadonlyArray<ForeignListener> => {
	const hex = Str.padStart(
		PORT_FORMAT.digits,
		"0"
	)(Str.toUpperCase(port.toString(PORT_FORMAT.radix)))
	return Arr.dedupeWith(
		Arr.flatMap(tcpTablesAt(roots.proc), (path) =>
			read.text(path).pipe(
				Option.match({ onNone: () => [], onSome: tcpSocketsOf }),
				Arr.flatMap((socket) =>
					socket.state === LISTENING && portOf(socket.local) === hex
						? [{ inode: socket.inode, uid: socket.uid }]
						: []
				)
			)
		),
		(one, other) => one.inode === other.inode
	)
}

/**
 * The sockets the processes of the unit whose cgroup is `cgroup` hold (its cgroup.procs, then each process's fds,
 * through `read`), so what a check reads grows with the unit's processes, never the machine's; none for a unit not
 * running (no cgroup).
 */
export const unitSocketsIn = (
	read: ProcReader,
	roots: ProcRoots,
	cgroup: Option.Option<string>
): ReadonlySet<string> => {
	const pids = Option.match(cgroup, {
		onNone: (): ReadonlyArray<string> => [],
		onSome: (path) =>
			Option.match(read.text(`${roots.cgroups}${path}/cgroup.procs`), {
				onNone: () => [],
				onSome: (text) => Arr.filter(Str.split("\n")(Str.trim(text)), Str.isNonEmpty)
			})
	})
	return new Set(
		Arr.flatMap(pids, (pid) =>
			Arr.flatMap(read.entries(`${roots.proc}/${pid}/fd`), (fd) =>
				read.link(`${roots.proc}/${pid}/fd/${fd}`).pipe(Option.flatMap(socketOf), Option.toArray)
			)
		)
	)
}

/**
 * The listeners at TCP `port` that no process of `unit` holds (ForeignListener): the network's listeners at the port
 * (listenersIn) and, only where one is there, the unit's sockets (unitSocketsIn), its cgroup read off systemd
 * (`systemctl --user show --property=ControlGroup`), so a member's settle reads its own unit's processes and nothing of
 * the machine's: `ss -Hltnp`, which this read replaced, walked every process's fds on the machine to name a holder,
 * and under a worker's strace of its children one call of it sat over twelve minutes in uninterruptible sleep (settle
 * properties of the toolchain's gate at 85d1c95b, 2026-11-29). A listener none of them holds is named by its socket and
 * its owner's uid. None where nothing listens there.
 */
/** Probes whether TCP `port` can be bound on loopback `host` (true = free, false = occupied by a listener). */
const isLoopbackPortFree = (port: number, host: string): Effect.Effect<boolean> =>
	Effect.callback<boolean>((resume) => {
		const server = net.createServer()
		server.unref()
		let settled = false
		const done = (free: boolean) => {
			if (settled) {
				return
			}
			settled = true
			server.close()
			resume(Effect.succeed(free))
		}
		server.once("error", (error: NodeJS.ErrnoException) => {
			done(error.code !== "EADDRINUSE")
		})
		server.listen({ port, host, exclusive: true }, () => done(true))
		return Effect.sync(() => server.close())
	})

/** Extracts the member name from a systemd unit name (`postgres@<name>.service` -> `<name>`). */
const memberNameOfUnit = (unit: string): string => {
	const withoutPrefix = Str.startsWith("postgres@")(unit) ? Str.slice(9)(unit) : unit
	return Str.endsWith(".service")(withoutPrefix)
		? Str.slice(0, withoutPrefix.length - 8)(withoutPrefix)
		: withoutPrefix
}

/**
 * Checks whether any process outside `unit` holds TCP `port` on macOS (where `/proc/net/tcp` and systemd do not exist):
 * fast-exits with zero subprocesses when both IPv4 and IPv6 loopback are free, and inspects `lsof` only on collision.
 */
const darwinForeignListeners = (
	unit: string,
	port: number,
	step: Step
): Effect.Effect<
	ReadonlyArray<ForeignListener>,
	ClusterFailed,
	ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const ipv4Free = yield* isLoopbackPortFree(port, "127.0.0.1")
		const ipv6Free = yield* isLoopbackPortFree(port, "::1")
		if (ipv4Free && ipv6Free) {
			return []
		}
		const name = memberNameOfUnit(unit)
		const lsof = yield* ran(
			{ ...step, doing: `${step.doing}: inspecting macOS listener on port ${String(port)}` },
			ChildProcess.make("/usr/sbin/lsof", [
				"-nP",
				`-iTCP:${String(port)}`,
				"-sTCP:LISTEN",
				"-F",
				"pcu"
			])
		)
		if (lsof.code !== 0) {
			return [{ inode: `darwin-port-${String(port)}`, uid: "-1" }]
		}
		const found: Array<ForeignListener> = []
		let currentPid = ""
		let currentCmd = ""
		let currentUid = "-1"
		const flush = () => {
			if (!Str.isNonEmpty(currentPid)) {
				return
			}
			const isOwnPostgres =
				Str.startsWith("postgres")(currentCmd) &&
				Str.isNonEmpty(name) &&
				unwatched.existsSync(`/private/tmp/tc-pg-${currentUid}/${name}/.s.PGSQL.${String(port)}`)
			if (!isOwnPostgres) {
				found.push({ inode: `pid:${currentPid}`, uid: currentUid })
			}
			currentPid = ""
			currentCmd = ""
			currentUid = "-1"
		}
		for (const line of Str.split("\n")(lsof.stdout)) {
			if (Str.startsWith("p")(line)) {
				flush()
				currentPid = Str.slice(1)(line)
			} else if (Str.startsWith("c")(line)) {
				currentCmd = Str.slice(1)(line)
			} else if (Str.startsWith("u")(line)) {
				const uidText = Str.trim(Str.slice(1)(line))
				currentUid = Str.isNonEmpty(uidText) ? uidText : "-1"
			}
		}
		flush()
		return found
	})

export const foreignListeners = (
	unit: string,
	port: number,
	step: Step
): Effect.Effect<
	ReadonlyArray<ForeignListener>,
	ClusterFailed,
	ChildProcessSpawner.ChildProcessSpawner
> =>
	process.platform === "darwin"
		? darwinForeignListeners(unit, port, step)
		: Effect.gen(function* () {
				const listening = listenersIn(machineReader, machineRoots, port)
				if (!Arr.isReadonlyArrayNonEmpty(listening)) {
					return []
				}
				const shown = yield* succeeded(
					{ ...step, doing: `${step.doing}: reading ${unit}'s cgroup` },
					ChildProcess.make("systemctl", [
						"--user",
						"show",
						"--property=ControlGroup",
						"--value",
						unit
					])
				)
				const held = unitSocketsIn(
					machineReader,
					machineRoots,
					Option.filter(Option.some(Str.trim(shown)), Str.isNonEmpty)
				)
				return Arr.filter(listening, (listener) => !held.has(listener.inode))
			})

/** A `.git` file's line naming its git directory: `gitdir: <path>`, the path relative to the file's folder or absolute. */
const gitdirLine = regex("^gitdir:\\s*")

/**
 * Whether `checkout` is a checkout still: its directory exists and, where the nearest `.git` at or above it is a file (a
 * git worktree's, as jj's colocated workspaces and trunk's worktrees are), the git directory it names exists. `jj
 * workspace forget` and `git worktree prune` remove that directory and leave the folder, so a forgotten workspace whose
 * folder lingers is no checkout, without running jj or git. A checkout under no `.git` is one while it exists.
 */
const checkoutLive = (checkout: string): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const exists = (path: string) => Effect.orElseSucceed(fs.exists(path), () => false)
		if (!(yield* exists(checkout))) {
			return false
		}
		let at = checkout
		for (;;) {
			const dotGit = `${at}/.git`
			const stat = yield* Effect.option(fs.stat(dotGit))
			if (Option.isSome(stat)) {
				if (stat.value.type !== "File") {
					return true
				}
				const text = yield* Effect.orElseSucceed(fs.readFileString(dotGit), () => "")
				const named = Str.trim(Str.replace(gitdirLine, "")(Str.trim(text)))
				return Str.isNonEmpty(named) && (yield* exists(paths.resolve(at, named)))
			}
			const up = paths.dirname(at)
			if (up === at) {
				return true
			}
			at = up
		}
	})

/** The checkout a family's state records, if it records one (a state of a family this module made). */
const recordedCheckout = (state: string) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.readFileString(`${state}/${checkoutFile}`).pipe(
			Effect.map((text) => Option.some(Str.trim(text))),
			Effect.orElseSucceed(() => Option.none<string>())
		)
	)

/** The member entries of the family `name` in `home` (`<home>/<name>-<i>`), each as its path. */
const membersIn = (home: string, name: string) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.readDirectory(home).pipe(
			Effect.orElseSucceed((): ReadonlyArray<string> => []),
			Effect.map((entries) =>
				Arr.map(Arr.filter(entries, memberOf(name)), (member) => `${home}/${member}`)
			)
		)
	)

/** Each of `entries` removed, a link as itself, a folder with what it holds; one already gone is no error. */
const entriesRemoved = (entries: ReadonlyArray<string>) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		Effect.forEach(entries, (entry) => Effect.ignore(fs.remove(entry, { recursive: true })), {
			discard: true
		})
	)

/**
 * The file a throwaway member's folder holds once its settle started it (settle.ts markedThrowaway), which the
 * workbench's postgres@ unit reads as the member stops: its files go with its unit, and where its folder holds its list
 * of templates (cluster.ts templatesListed) they are kept as an image of its family's (imagesOf)
 * (~/Documents/beefy-workspace/workbench/parts/postgres/files/postgres-cluster).
 */
export const throwawayFile = "throwaway"

/**
 * Whether a member's entry in a data home is the harness's to remove with no state to say whose family it is of: a link
 * whose target is gone, what is left of a member whose data its unit freed (settle.ts freedForgotten), or a folder
 * marked a throwaway member's (throwawayFile), whose files go with its unit. A kept member's folder is neither: its
 * data is its owner's, and without a state nothing says its checkout is gone.
 */
const disposable = (entry: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const exists = (path: string) => Effect.orElseSucceed(fs.exists(path), () => false)
		if (yield* Effect.isSuccess(fs.readLink(entry))) {
			return !(yield* exists(entry))
		}
		return yield* exists(`${entry}/${throwawayFile}`)
	})

/** Where every family's images are, beside the members' data directories in `data`: `<data>/.templates`. */
export const imagesHomeOf = (data: string): string => `${data}/.templates`

/**
 * Where a family's images are (`<data>/.templates/<family>`, imagesHomeOf): what the workbench's postgres@ unit keeps of
 * a throwaway member's folder as it stops, which a member of the family is made from again (settle.ts seededFromImage).
 */
export const imagesOf = (data: string, family: string): string => `${imagesHomeOf(data)}/${family}`

/**
 * Everything of the family `name` in `homes` gone: each member's data directory (`<data>/<name>-<i>`), its images
 * (imagesOf), its port claims (the files that name it, claimantOf: its members' and its own, as an older pin wrote one)
 * and its state directory removed. No member of it runs: a member runs only while a
 * process holds its family (pg/hold.ts), and the workbench's postgres@ unit starts no member unheld (beefy da1e9fc), so
 * nothing is stopped here. What is already gone is no error.
 */
export const familyRemoved = (homes: Homes, name: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const members = yield* membersIn(homes.data, name)
		yield* entriesRemoved(members)
		yield* Effect.ignore(fs.remove(imagesOf(homes.data, name), { recursive: true }))
		const claims = yield* claimsIn(homes)
		yield* claimsFreed(
			homes,
			name,
			Arr.flatMap(claims, ([text, port]) => (Option.contains(claimantOf(text), name) ? [port] : []))
		)
		yield* Effect.ignore(fs.remove(`${homes.states}/${name}`, { recursive: true }))
	})

/** The file of a member's folder that holds what its settle set by ALTER SYSTEM, kept with the folder in an image of it. */
const settingsFile = "postgresql.auto.conf"

/**
 * Whether the image at `image` is of a member the state at `state` settled: its postgresql.auto.conf sets hba_file to
 * that state's (hbaFileOf), in the line the server writes for ALTER SYSTEM (settings.ts settingLine). The data home is
 * the account's, and a states home is a process's own (homesHere: XDG_STATE_HOME, and every test's is a scratch one),
 * so a family with no state in one states home may be whole in another, and an image's folder does not say which
 * settled it; this line does. An image with no such file, or one of another state, is not this state's.
 */
const settledWith = (image: string, state: string) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.readFileString(`${image}/${settingsFile}`).pipe(
			Effect.map((text) =>
				Arr.contains(Str.split(text, "\n"), settingLine(["hba_file", hbaFileOf(state)]))
			),
			Effect.orElseSucceed(() => false)
		)
	)

/**
 * The images in `homes`' data that the family `name`'s state in `homes` settled (settledWith), each as its path: what
 * that state left there once it is gone, among the images of the family's folder (imagesOf).
 */
const imagesSettledIn = (homes: Homes, name: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const folder = imagesOf(homes.data, name)
		const images = yield* Effect.orElseSucceed(
			fs.readDirectory(folder),
			(): ReadonlyArray<string> => []
		)
		return yield* Effect.filter(
			Arr.map(images, (image) => `${folder}/${image}`),
			(image) => settledWith(image, `${homes.states}/${name}`)
		)
	})

/** Whether the family `name`'s state in `homes` settled an image that is in `homes`' data (imagesSettledIn). */
export const imagedIn = (homes: Homes, name: string) =>
	Effect.map(imagesSettledIn(homes, name), Arr.isReadonlyArrayNonEmpty)

/**
 * What the family `name`, which has no state in `homes`, left there, removed: each member's entry in the data home
 * that is the harness's to remove (disposable); the images its state settled (imagesSettledIn), and their folder
 * where none is left in it; and its claims at `ports` (claimsFreed). A member's folder that is not a throwaway's is
 * left where it is, and so is an image another states home's family of the name settled.
 */
export const leftoversRemoved = (homes: Homes, name: string, ports: ReadonlyArray<number>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const members = yield* membersIn(homes.data, name)
		const disposed = yield* Effect.filter(members, disposable)
		yield* entriesRemoved(disposed)
		const images = yield* imagesSettledIn(homes, name)
		yield* entriesRemoved(images)
		const folder = imagesOf(homes.data, name)
		const emptied = yield* fs.readDirectory(folder).pipe(
			Effect.map(Arr.isReadonlyArrayEmpty),
			Effect.orElseSucceed(() => false)
		)
		if (emptied) {
			yield* Effect.ignore(fs.remove(folder, { recursive: true }))
		}
		yield* claimsFreed(homes, name, ports)
	})

/** The entries of `directory` named as a family is (familyName), whatever cluster's. */
const familiesNamedIn = (
	directory: string
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem> =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.readDirectory(directory).pipe(
			Effect.orElseSucceed((): ReadonlyArray<string> => []),
			Effect.map((entries) => Arr.filter(entries, (name) => familyName.test(name)))
		)
	)

/** The families with a folder of images in `data` (imagesHomeOf), whatever cluster's and whichever states home's. */
export const familiesImaged = (data: string) => familiesNamedIn(imagesHomeOf(data))

/** The states in `homes` named as a family is (familyName), whatever cluster's: what collection reads. */
export const familyStates = (homes: Homes) => familiesNamedIn(homes.states)

/**
 * What the checkout a family's state records is now: `absent` where the family has no state; `unrecorded` where its
 * state records no checkout (a state of no family this module made: a cluster of before families); `live` where it is a
 * checkout still; `gone` where it is none (checkoutLive: its folder deleted, or a workspace forgotten whose folder
 * lingers); and `within` where it is a place inside a checkout (checkoutOfPath: a package of a workspace, where a family
 * was made at each package root before checkouts were workspaces), which no process of this pin reaches a family at.
 */
export type Recorded = "absent" | "unrecorded" | "live" | "gone" | "within"

/** What the checkout the family `name`'s state in `homes` records is now (Recorded). */
export const recordedNow = (
	homes: Homes,
	name: string
): Effect.Effect<Recorded, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const state = `${homes.states}/${name}`
		if (!(yield* Effect.orElseSucceed(fs.exists(state), () => false))) {
			return "absent"
		}
		const recorded = yield* recordedCheckout(state)
		return yield* Option.match(recorded, {
			onNone: () => Effect.succeed<Recorded>("unrecorded"),
			onSome: (checkout) =>
				Effect.map(
					Effect.all([checkoutLive(checkout), checkoutOfPath(checkout)]),
					([live, root]): Recorded => (live ? (root === checkout ? "live" : "within") : "gone")
				)
		})
	})
