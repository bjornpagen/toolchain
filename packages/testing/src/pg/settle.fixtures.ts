import { connect } from "node:tls"
import { regex } from "arkregex"
import {
	Array as Arr,
	ConfigProvider,
	Effect,
	Exit,
	FileSystem,
	Option,
	Record as Rec,
	Result,
	Schema,
	Scope,
	String as Str
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { boolean, element, finite, type Gen } from "#gen.ts"
import {
	type CheckoutFamily,
	checkoutAt,
	familyOf,
	homesHere,
	imagesHomeOf,
	imagesOf,
	memberNames,
	portsHeld,
	unitOf
} from "#pg/family.ts"
import { familyHeld, leaseOf } from "#pg/hold.ts"
import { failed, succeeded } from "#pg/server.ts"
import { membersOf } from "#pg/settings.ts"
import {
	familySettled,
	memberSettled,
	processSettler,
	type PgMember,
	type Settler,
	settleArgv,
	settled,
	settleEnvironment
} from "#pg/settle.ts"
import {
	type Family,
	type LocalCluster,
	localCluster,
	type PredicateRoom,
	type PreloadedLibrary,
	type SessionsSizing,
	type WorkerSizing
} from "#pg/spec.ts"
import { allowanceVariable, testWorkers } from "#workers.ts"

/**
 * What the settle properties (settle.test.ts, family.test.ts) draw and run: a cluster of a unit name of its own (a
 * case's, so no case reaches another's members), held by the case's process while it lives, reached over its socket or
 * over TLS at ports its families claim from one the machine has free, of one member or two, its predicate lock table
 * production's for each backend or a room for its workers; its family at a checkout of the case's own and with a
 * states home of its own, both in a scratch directory, so no case reads or writes the account's families' state or
 * port claims, its members' data in the workbench's data home, where their units keep it; the members' units, stopped
 * by name and their data removed as the case's scope closes; and every case cluster a process ended with its scope open
 * left, removed as the next case of any process draws its own, a cluster's name carrying the process that drew it, so
 * a draw reaches no cluster of another process that lives.
 */

/** The account's homes, which only the workbench's units' data of a case's members is kept in. */
const machineHomes = Effect.orDie(homesHere)

/**
 * A drawn cluster's shape: TLS or its socket alone, one member or two, and its predicate lock room, a room for its
 * workers (`room`) or production's for each backend.
 */
export type Shape = Readonly<{ tls: boolean; spread: boolean; room: boolean }>

/**
 * What a TLS client offers a member's server: its key exchange groups and its TLS 1.3 ciphersuites, each as OpenSSL
 * spells a list.
 */
type TlsOffer = Readonly<{ groups: string; ciphers: string }>

/**
 * The offers a member's TLS handshake is judged by: grizzle's one policy (packages/grizzle/src/adapter/connection/
 * tls-policy.ts tlsPolicy), which a member meets; PostgreSQL 19's default groups alone, X25519 and prime256v1, which
 * share no group with the member's; and TLS_AES_128_GCM_SHA256 alone, a TLS 1.3 ciphersuite outside the policy.
 */
export const tlsOffers = {
	policy: {
		groups: "X25519MLKEM768",
		ciphers: "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256"
	},
	classicalGroups: {
		groups: "X25519:prime256v1",
		ciphers: "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256"
	},
	outsideCipher: { groups: "X25519MLKEM768", ciphers: "TLS_AES_128_GCM_SHA256" }
} as const satisfies Readonly<Record<string, TlsOffer>>

/**
 * Whether a TLS 1.3 handshake offering `offer` completes with `member`'s server, as grizzle's connection opens one:
 * direct TLS at localhost from the first byte, ALPN postgresql, the server verified against the member's CA. The
 * socket is closed once the handshake is judged.
 */
export const handshakes = (member: PgMember, offer: TlsOffer) =>
	Effect.callback<boolean>((resume) => {
		const socket = connect({
			host: "localhost",
			port: member.port,
			servername: "localhost",
			ca: member.tls.kind === "tls" ? member.tls.ca : [],
			ALPNProtocols: ["postgresql"],
			minVersion: "TLSv1.3",
			maxVersion: "TLSv1.3",
			ecdhCurve: offer.groups,
			ciphers: offer.ciphers
		})
		socket.once("secureConnect", () => {
			socket.destroy()
			resume(Effect.succeed(true))
		})
		socket.once("error", () => {
			socket.destroy()
			resume(Effect.succeed(false))
		})
		return Effect.sync(() => socket.destroy())
	})

/** Every shape, one case each. */

/**
 * The pid of the postmaster serving `member`, the first line of its socket's lock file (PostgreSQL's
 * `<socket>/.s.PGSQL.<port>.lock`): another pid after a read means the member's server was restarted between them.
 */
export const postmasterOf = (member: Readonly<{ socket: string; port: number }>) =>
	FileSystem.FileSystem.pipe(
		Effect.flatMap((fs) =>
			fs.readFileString(`${member.socket}/.s.PGSQL.${String(member.port)}.lock`)
		),
		Effect.orDie,
		Effect.map((text) => Option.getOrElse(Arr.head(Str.split("\n")(text)), () => ""))
	)

export const shapes: Gen<Shape> = (source) => ({
	tls: source.draw(boolean),
	spread: source.draw(boolean),
	room: source.draw(boolean)
})

/**
 * The room a case cluster's workers take a worker, when its shape draws a room: small enough that the member's table is
 * PostgreSQL's least a backend (settings.ts minimumPredicateLocks), as grizzle's measured rooms make it.
 */
const caseRoomTargets = 64

/** Node's sockets, as the process holds them. */
const net = process.getBuiltinModule("node:net")

/** A listener's server, as node:net makes it. */
type Listener = ReturnType<typeof net.createServer>

/** The addresses a member's TLS listener binds where it listens at localhost: IPv4's and IPv6's loopback. */
const LOOPBACKS = ["127.0.0.1", "::1"] as const

/** A listener at `at` now, a port of a host's or a socket's path, or none where another socket holds it. */
const listenerAt = (at: Readonly<{ port: number; host: string }> | Readonly<{ path: string }>) =>
	Effect.callback<Option.Option<Listener>>((resume) => {
		const server = net.createServer()
		server.once("error", (error: NodeJS.ErrnoException) => {
			resume(error.code === "EADDRINUSE" ? Effect.succeedNone : Effect.die(error))
		})
		server.listen(at, () => resume(Effect.succeedSome(server)))
	})

/** These listeners closed. */
const closedAll = (listeners: ReadonlyArray<Listener>) =>
	Effect.forEach(
		listeners,
		(listener) =>
			Effect.callback<void>((resume) => {
				listener.close(() => resume(Effect.void))
			}),
		{ discard: true }
	)

/**
 * @formatConstant Linux's /proc/sys/net/ipv4/ip_local_port_range (ip-sysctl.rst): two numbers on a line, the first and
 * last port the kernel hands a socket that binds none of its own (an outgoing connection's local port, a listener on
 * port 0); and the lowest port an unprivileged process may listen on, net.ipv4.ip_unprivileged_port_start's default.
 */
const PORT_RANGE = { file: "/proc/sys/net/ipv4/ip_local_port_range", unprivileged: 1024 } as const

/** The first port of the kernel's ephemeral range (PORT_RANGE), read from /proc: the text before its first blank. */
const ephemeralFloor = Effect.flatMap(FileSystem.FileSystem, (fs) =>
	fs.readFileString(PORT_RANGE.file).pipe(
		Effect.orDie,
		Effect.map((text) => Number.parseInt(Str.trim(text), 10))
	)
)

/**
 * The first of `count` consecutive TCP ports free at localhost now, on both loopbacks, as a spread family's members take
 * them (member i at the port and i past it), drawn below the kernel's ephemeral range: a port of that range is any
 * outgoing connection's local port at any moment, so one free when drawn is taken by the time a member binds it
 * (trunk@toolchain's run at 37b414b1: a member's restart at 34562, "could not bind IPv4 address \"127.0.0.1\": Address
 * already in use", the machine's thousands of database clients holding ephemeral ports), where below it no port is
 * handed out unasked. A drawn port another listener holds is drawn again.
 */
export const freePorts = (count: number): Effect.Effect<number, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const floor = yield* ephemeralFloor
		const port =
			PORT_RANGE.unprivileged +
			process.getBuiltinModule("node:crypto").randomInt(floor - PORT_RANGE.unprivileged - count)
		const listeners = yield* Effect.forEach(
			Arr.flatMap(
				Array.from({ length: count }, (_, offset) => port + offset),
				(at) => Arr.map(LOOPBACKS, (host) => ({ port: at, host }))
			),
			listenerAt
		)
		yield* closedAll(Arr.getSomes(listeners))
		return Arr.every(listeners, Option.isSome)
			? port
			: yield* Effect.suspend(() => freePorts(count))
	})

/**
 * A case's cluster's unit name (`tcs-`, the process that drew it and 8 random hex digits, clusterOf; `tck-` for a kept
 * one, keptCluster; `tcd-` for a throwaway one on disk), a family's of it (`-` and its key's 8 hex digits after it,
 * its images' folder's too) or a member's or its data directory's (the family's name and `-<i>`): `cluster` is the
 * cluster's, `drawer` the process that drew it (drawerOf). A name that carries no drawer is none of these: a checkout
 * from before 2026-12-26 drew it, whose own sweeps know that shape and not this one, so neither's sweep removes what
 * the other's cases run on.
 */
const CASE_NAME = regex(
	"^(?<cluster>tc[skd]-(?<drawer>p[0-9a-f]+)-[0-9a-f]{8})(?:-[0-9a-f]{8})?(?:-[0-9]+)?$"
)

/**
 * The name a case's cluster is held by: an abstract Unix socket's (Linux's unix(7): a name in no directory, its first
 * byte NUL), which the kernel frees with the socket, so with the process that holds it however that process ends, a
 * SIGKILL's and its unit's stop included, where no finalizer of the process's runs and a directory it was to remove
 * stays (resources/scratch.ts processScratch's remover is in the unit's cgroup and is stopped with it).
 */
const holdOf = (unit: string) => `\0toolchain-settle/${unit}`

/**
 * `unit`'s hold taken for the enclosing scope (holdOf), or none where a socket holds it already, this process's own
 * among them. The hold never keeps its process alive (its listener unreferenced).
 */
export const holdTaken = (unit: string) =>
	Effect.acquireRelease(
		Effect.map(
			listenerAt({ path: holdOf(unit) }),
			Option.map((listener) => listener.unref())
		),
		(listener) => listener.pipe(Option.toArray, closedAll)
	)

/**
 * The process of id `pid` as the name of a cluster it drew carries it (CASE_NAME `drawer`): `p` and the id in hex. An
 * id is one process's while it lives; a process the kernel later gives an ended one's id finds what that one left
 * under its own name, and removes it as its own (swept).
 */
const drawerOf = (pid: number) => `p${pid.toString(16)}`

/**
 * The name a drawer is held by while its process lives (drawerOf): an abstract Unix socket's, as a cluster's is
 * (holdOf), so the kernel frees it as the process ends, however it ends.
 */
const drawerHoldOf = (drawer: string) => `\0toolchain-settle-drawer/${drawer}`

/**
 * A listener at `drawer`'s name (drawerHoldOf), which ends whatever connects to it (a sweep's question, drawerLives,
 * asks nothing more) and never keeps its process alive; or none where a socket holds the name already.
 */
const drawerListening = (drawer: string) =>
	Effect.map(
		listenerAt({ path: drawerHoldOf(drawer) }),
		Option.map((listener) =>
			listener.unref().on("connection", (socket) => {
				socket.destroy()
			})
		)
	)

/**
 * This process held as a drawer from now until it ends (drawerListening, its listener never closed): taken before it
 * draws a name, so a cluster under its name is never there while no socket holds the name unless the process has
 * ended. Where a socket holds the name already it is this process's own, from an earlier draw: no other process has
 * its id while it lives, and a sweep asks whether a drawer lives by connecting to its name, never by taking it.
 */
const drawerHeld = Effect.asVoid(Effect.suspend(() => drawerListening(drawerOf(process.pid))))

/**
 * `drawer` held for the enclosing scope as its process holds it while it lives (drawerHeld), by this process in its
 * place: what a case that leaves a cluster under another process's name states of that process, that it lives until
 * the scope closes.
 */
const drawerHeldHere = (drawer: string) =>
	Effect.acquireRelease(drawerListening(drawer), (listener) =>
		listener.pipe(Option.toArray, closedAll)
	)

/**
 * Whether `drawer`'s process lives (drawerHeld): whether a socket listens at its name, asked by a connection that is
 * ended as soon as it is made, or refused where none listens.
 */
const drawerLives = (drawer: string) =>
	Effect.callback<boolean>((resume) => {
		const socket = net.connect({ path: drawerHoldOf(drawer) })
		socket.once("error", (error: NodeJS.ErrnoException) => {
			resume(error.code === "ECONNREFUSED" ? Effect.succeed(false) : Effect.die(error))
		})
		socket.once("connect", () => {
			socket.destroy()
			resume(Effect.succeed(true))
		})
	})

/**
 * What case cluster `unit`'s families keep in the account's states home: each state directory named after it, none
 * where every settle of them kept its family's state in the family's own states home (settle.ts settleEnvironment).
 */
export const accountStatesOf = (unit: string) =>
	Effect.flatMap(machineHomes, (homes) =>
		Effect.map(namesIn(homes.states), Arr.filter(Str.startsWith(`${unit}-`)))
	)

/** A member's data directory, the workbench's postgres@ unit's: `<data>/<name>`. */
export const dataOf = (name: string) => Effect.map(machineHomes, (homes) => `${homes.data}/${name}`)

/** The names in `directory`, or none where there is no directory. */
const namesIn = (directory: string) =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		Effect.orElseSucceed(fs.readDirectory(directory), (): ReadonlyArray<string> => [])
	)

/**
 * Case cluster `unit` gone, whatever is left of it: every unit named after it stopped (`<unit>-*`: its families' holds,
 * leases and settles, a hold property's runs, which a kill trial's mutant may leave running) together with its members'
 * own (`postgres@<unit>-*`, family.ts unitOf), in one call that waits for every one of their stop jobs, a member's last
 * step (its ExecStopPost) among them, and their failures forgotten, then every member's data directory
 * (`<data>/<unit>-*`, the workbench's) removed, and its families' images (family.ts imagesOf): a member in memory (the
 * workbench's memory list names `tcs-*`) has its files in memory removed by its own unit's last step, which finds them by
 * that directory, a link into memory; a throwaway one on disk (`tcd-*`) leaves a link naming nothing and its images; and a
 * kept one's (`tck-*`, on disk) is removed here. A member's unit owns its data, so nothing of it is touched before that
 * unit has stopped: the stop of the leases alone returned as each lease stopped, its member's stop still running
 * (PropagatesStopTo=, as memberStopped states), so the link was removed under the member's last step, which then found
 * no link and left its files in memory for good (267 members' folders in /dev/shm/postgres, 19 GB, their units stopped,
 * 2026-11-30, lane TOOLCHAIN2). Its families' state and claims are in the case's scratch directory, gone with it; a
 * state directory of its families' in the account's states home, which only a settle that kept its state there leaves
 * (a kill trial's mutant's, runner/reuse.fixtures.ts), is removed here as well, since it names the cluster to every
 * later sweep (seven were there, 2026-12-09 to 12-25, named by every sweep since and removed by none).
 */
const clusterRemoved = (unit: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		yield* Effect.forEach(
			["stop", "reset-failed"],
			(verb) =>
				Effect.ignore(
					spawner.exitCode(
						ChildProcess.make("systemctl", ["--user", verb, `${unit}-*`, unitOf(`${unit}-*`)])
					)
				),
			{ discard: true }
		)
		const homes = yield* machineHomes
		const names = yield* namesIn(homes.data)
		yield* Effect.forEach(
			Arr.filter(names, Str.startsWith(`${unit}-`)),
			(member) => Effect.ignore(fs.remove(`${homes.data}/${member}`, { recursive: true })),
			{ discard: true }
		)
		const states = yield* namesIn(homes.states)
		yield* Effect.forEach(
			Arr.filter(states, Str.startsWith(`${unit}-`)),
			(state) => Effect.ignore(fs.remove(`${homes.states}/${state}`, { recursive: true })),
			{ discard: true }
		)
		const families = yield* namesIn(imagesHomeOf(homes.data))
		yield* Effect.forEach(
			Arr.filter(families, Str.startsWith(`${unit}-`)),
			(family) => Effect.ignore(fs.remove(imagesOf(homes.data, family), { recursive: true })),
			{ discard: true }
		)
	})

/**
 * Every name the account's homes hold now, which a case cluster leaves there: its members' data directories, its
 * families' state directories and its images' folders.
 */
const namesLeft = Effect.gen(function* () {
	const homes = yield* machineHomes
	const names = yield* Effect.forEach([homes.data, homes.states, imagesHomeOf(homes.data)], namesIn)
	return Arr.flatten(names)
})

/**
 * The case clusters a sweep of this process's reaches among `names` read from the account's homes (namesLeft), each
 * by its cluster's name: those whose drawer is this process or a process that has ended (drawerLives, asked once the
 * names are read, so a name read is of a drawer held before it). One a process that lives drew is its own to remove,
 * held or not, and no other's: a sweep that reached every cluster on the account and spared those held reached,
 * under the kill that removes the held ones too (settle.test.ts leftClustersSwept), every live case of every run of
 * the account, a kills census's other trials and another checkout's gate among them (37 holds stopped in one minute
 * across a dozen clusters, one a gate's case, which failed, 2026-12-26, lane STARTER).
 */
const reachedAmong = (names: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const found = Arr.filterMap(names, (name) =>
			Result.fromNullishOr(CASE_NAME.exec(name)?.groups, () => name)
		)
		const here = drawerOf(process.pid)
		const others = new Set(
			Arr.filter(
				Arr.map(found, (name) => name.drawer),
				(drawer) => drawer !== here
			)
		)
		const living = yield* Effect.filter(others, drawerLives)
		return new Set<string>(
			Arr.map(
				Arr.filter(found, (name) => !Arr.contains(living, name.drawer)),
				(name) => name.cluster
			)
		)
	})

/**
 * Every case cluster this process's sweep reaches (reachedAmong, of the names the account's homes hold now) that no
 * process holds (holdOf) removed (clusterRemoved): one a case's process left as it ended with its scope open, a worker
 * the pool ended mid-case or a run's unit stopped (lane TOOLCHAIN6's stopped runs left four, 2026-11-21, their servers
 * running until a person stopped them), or one this process's own earlier case left. Each is held while it is
 * removed, so a cluster a live case of this process holds is never touched and two sweeps never remove one at once.
 */
const swept = Effect.gen(function* () {
	const clusters = yield* Effect.flatMap(namesLeft, reachedAmong)
	yield* Effect.forEach(
		clusters,
		(unit) =>
			holdTaken(unit).pipe(
				Effect.flatMap((hold) =>
					Effect.when(clusterRemoved(unit), Effect.succeed(Option.isSome(hold)))
				),
				Effect.scoped
			),
		{ discard: true }
	)
})

/**
 * A case cluster's unit name of its own: `prefix` (`tcs`, a throwaway case's, in memory; `tck`, a kept case's; `tcd`,
 * a throwaway case's on disk, whose members' folders the workbench's postgres@ unit takes as they stop), this process
 * as its drawer (drawerOf, held from its first draw until it ends, drawerHeld) and 8 random hex digits, held by this
 * process for the enclosing scope (holdTaken). Drawing it first removes every case cluster no process holds that this
 * process's sweep reaches (swept): the cluster of a case here (clusterSized, keptCluster), or of a consumer whose runs
 * make it in processes of their own (runner/reuse.fixtures.ts), which the case removes at its end (unitRemovedAtEnd).
 */
export const caseUnit = (prefix: "tcs" | "tck" | "tcd") =>
	Effect.gen(function* () {
		yield* drawerHeld
		const random = process.getBuiltinModule("node:crypto").randomBytes(4).toString("hex")
		const unit = `${prefix}-${drawerOf(process.pid)}-${random}`
		const hold = yield* holdTaken(unit)
		if (Option.isNone(hold)) {
			return yield* Effect.die(`a case's cluster's name, ${unit}, is held by another process`)
		}
		yield* swept
		return unit
	})

/**
 * What a case cluster states of its members beside its unit name and ports: whether its clients reach them over TLS,
 * its family (one member, or a spread of members each serving `workersPerMember` of a run's workers), its predicate
 * lock room and the libraries every member preloads.
 */
type Sized = Readonly<{
	tls: boolean
	family: Family
	room: PredicateRoom
	preload: ReadonlyArray<PreloadedLibrary>
}>

/**
 * A case's cluster `sized` so: a unit name of its own (caseUnit, `tcs-`), its workers' capacity sized by a busy
 * backend of the package's own (pg.config.ts's), and over TLS its families' ports claimed from one that as many
 * consecutive ports are free from (freePorts) as its family has members at `width`, the widest run its case settles
 * it for (settings.ts membersOf, from the family's shape).
 */
const clusterSized = (
	sized: Sized,
	width: number
): Effect.Effect<
	LocalCluster<WorkerSizing>,
	never,
	FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> =>
	Effect.gen(function* () {
		const unit = yield* caseUnit("tcs")
		const sizing: WorkerSizing = {
			kind: "workers",
			family: sized.family,
			connections: { kind: "capacity", backendBytes: 37_301_248 },
			replication: { kind: "default" },
			sharedBuffers: { kind: "default" },
			locks: { kind: "perTransaction", locks: 256 },
			predicateLocks: sized.room
		}
		const port = sized.tls ? yield* freePorts(membersOf(sizing, width)) : 0
		return localCluster({
			unit,
			network: sized.tls ? { kind: "tls", from: port } : { kind: "socket" },
			owner: "toolchain_settle",
			template: "toolchain_settle_template",
			extensions: [],
			preload: sized.preload,
			ownerParameters: [],
			durability: "throwaway",
			sizing
		})
	})

/**
 * A kept case cluster (caseUnit, `tck-`), whose members' data is on disk, since the workbench's memory list names no
 * `tck-*`, so a member's data outlives its unit's stop as a person's development cluster's does; sized by its sessions,
 * over TLS from a free port or over its socket. What it answers states the cluster with its lock table holding `locks`
 * at once, one unit and network for every `locks`, so two of its specs differ in their lock table alone.
 */
export const keptCluster = (tls: boolean) =>
	Effect.gen(function* () {
		const unit = yield* caseUnit("tck")
		const port = tls ? yield* freePorts(1) : 0
		return (locks: number): LocalCluster<SessionsSizing> =>
			localCluster({
				unit,
				network: tls ? { kind: "tls", from: port } : { kind: "socket" },
				owner: "toolchain_settle",
				template: "toolchain_settle_template",
				extensions: [],
				preload: [],
				ownerParameters: [],
				durability: "kept",
				sizing: { kind: "sessions", sessions: 4, locks: { kind: "held", locks } }
			})
	})

/**
 * The lock tables a kept case's two specs hold, each past PostgreSQL's default per transaction on a member of a kept
 * case cluster's few sessions, so a move between them changes max_locks_per_transaction, a setting only a restart
 * applies.
 */
export const keptLocks = { few: 10_000, many: 20_000 } as const

/**
 * How a kept case moves its cluster's spec: its lock table grown (`more`) or shrunk (`fewer`), over TLS or over its
 * socket.
 */
type KeptCase = Readonly<{ move: "more" | "fewer"; tls: boolean }>

/** Every kept case, one each. */
export const keptCases: Gen<KeptCase> = (source) => ({
	move: source.draw(element(["more", "fewer"])),
	tls: source.draw(boolean)
})

/**
 * The widths the width properties settle a family at, a run's workers: a run of one worker, and one of two, so a family
 * spread a member a worker (widthCluster) has one member at the first and two at the second; and the wide one the width
 * a case's cluster's family is reached at (clusterOf), so its members' count is the case's own, whatever this run's
 * width.
 */
export const widths = { narrow: 1, wide: 2 } as const

/**
 * A case's cluster of `shape` (clusterSized), its family reached at the wide width (widths.wide), whatever this run's:
 * when `spread`, a member a worker, so two members; one member otherwise; its predicate lock room a room of its
 * workers' when `room` and production's a backend otherwise.
 */
export const clusterOf = (shape: Shape) =>
	clusterSized(
		{
			tls: shape.tls,
			family: shape.spread ? { kind: "spread", workersPerMember: 1 } : { kind: "one" },
			room: shape.room ? { kind: "perWorker", targets: caseRoomTargets } : { kind: "perBackend" },
			preload: []
		},
		widths.wide
	)

/**
 * A case's cluster over its socket with a room for its workers, its family the one a run of this process's width
 * (testWorkers) reaches, as a run's cluster layer reaches its own (resources/cluster.ts): when `spread`, members that
 * serve half the run's workers each, so two on a run of two workers or more and one on a run of one; one member
 * otherwise.
 */
export const runClusterOf = (spread: boolean) =>
	clusterSized(
		{
			tls: false,
			family: spread
				? { kind: "spread", workersPerMember: Math.max(1, Math.ceil(testWorkers / 2)) }
				: { kind: "one" },
			room: { kind: "perWorker", targets: caseRoomTargets },
			preload: []
		},
		testWorkers
	)

/**
 * What tells that a session loaded each library a cluster may preload: an expression its session reads as NULL where
 * the library is not loaded, and as `value` where it is. A library that defines a setting is read by it, at its inert
 * value (settings.ts preloadSettings); one that defines none, by its module's name among those the session loaded
 * (pg_get_loaded_modules, the module's PG_MODULE_MAGIC_EXT name). Total over the roster, so a library added to it
 * states how a session shows it.
 */
export const loadedProbes = {
	pg_stat_statements: {
		read: "pg_catalog.current_setting('pg_stat_statements.track', true)",
		value: "none"
	},
	pg_plan_advice: {
		read: "pg_catalog.current_setting('pg_plan_advice.feedback_warnings', true)",
		value: "off"
	},
	pg_overexplain: {
		read: "(SELECT m.module_name FROM pg_catalog.pg_get_loaded_modules() AS m WHERE m.module_name = 'pg_overexplain')",
		value: "pg_overexplain"
	}
} as const satisfies Readonly<Record<PreloadedLibrary, Readonly<{ read: string; value: string }>>>

/** Every subset of the libraries a cluster may preload, in the roster's order, one case each. */
export const preloads: Gen<ReadonlyArray<PreloadedLibrary>> = (source) =>
	Arr.filter(Rec.keys(loadedProbes), () => source.draw(boolean))

/** A case's cluster of one member over its socket that preloads `preload`, a room for its workers. */
export const preloadCluster = (preload: ReadonlyArray<PreloadedLibrary>) =>
	clusterSized(
		{
			tls: false,
			family: { kind: "one" },
			room: { kind: "perWorker", targets: caseRoomTargets },
			preload
		},
		testWorkers
	)

/**
 * How a family's width moves in a width case: a family settled for the narrow width reached by a run of the wide
 * (`wider`), or the other way (`narrower`); over a family spread a member a worker over TLS, whose members' count and
 * capacity follow the width, or of one member over its socket, whose every setting is the same at both widths.
 */
type WidthCase = Readonly<{ move: "wider" | "narrower"; family: "spread" | "one" }>

/** Every width case, one each. */
export const widthCases: Gen<WidthCase> = (source) => ({
	move: source.draw(element(["wider", "narrower"])),
	family: source.draw(element(["spread", "one"]))
})

/**
 * A case's cluster whose sizing follows a run's width as `kind` states (WidthCase's family): spread a member a worker
 * over TLS, with a room for its workers, so its members' count is the width and each member's capacity the machine's
 * over them; or one member over its socket at production's room, whose settings no width moves.
 */
export const widthCluster = (kind: WidthCase["family"]) =>
	clusterSized(
		kind === "spread"
			? {
					tls: true,
					family: { kind: "spread", workersPerMember: 1 },
					room: { kind: "perWorker", targets: caseRoomTargets },
					preload: []
				}
			: { tls: false, family: { kind: "one" }, room: { kind: "perBackend" }, preload: [] },
		widths.wide
	)

/**
 * A family's settles run in this process as a worker that finds its family's settle unit running runs them
 * (settle.ts unitSettler): the family's state settled, as the first asker's unit settles it, and then refused, as
 * systemd refuses to start that unit again while it runs and the joiner's wait answers nothing of how it ended; and the
 * member settled here (memberSettled).
 */
export const joinedSettler: Settler = {
	family: (family) =>
		Effect.andThen(
			familySettled(family),
			Effect.fail(
				failed(
					{ cluster: family.name, doing: `settling it as ${family.name}-settle` },
					`Unit ${family.name}-settle.service was already loaded or has a fragment file`
				)
			)
		),
	member: memberSettled
}

/**
 * `family`'s cluster stated as a package's pg.config.ts states it, in its checkout, `<checkout>/pg.config.ts`: its spec
 * as its default export (localCluster of its fields, @bjornpagen/testing/pg by this module's file), so `toolchain-pg`
 * run in the checkout reads the case's cluster.
 */
export const specWritten = (family: CheckoutFamily) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const json = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))
		const library = yield* Effect.orDie(json(new URL("./pg.ts", import.meta.url).href))
		const fields = yield* Effect.orDie(json(family.cluster))
		yield* Effect.orDie(
			fs.writeFileString(
				`${family.checkout}/pg.config.ts`,
				`import { localCluster } from ${library}\nexport default localCluster(${fields})\n`
			)
		)
	})

/**
 * Member `index` of `family` settled by exactly what its settle unit runs (settle.ts settleArgv) with exactly what the
 * unit is given (settleEnvironment, its states home the family's among it), in the checkout, whose pg.config.ts states
 * the case's cluster (specWritten), as a child of this process rather than a unit of systemd's, with its own CPU
 * allowance `own` (workers.ts allowanceVariable), standing in for the slice a unit runs in,
 * whose run's width is not the family's. Its stdout, or its failure with what it printed. The command is the one the
 * loaded settle.ts names, so a property that runs it needs Checkout.dir: its kills then run in a worker tree, whose
 * command on disk holds the kill's edit, where the module hook would serve it to the worker alone.
 */
export const settledAsItsUnit = (family: CheckoutFamily, index: number, own: number) =>
	Effect.gen(function* () {
		yield* specWritten(family)
		const [program, ...args] = settleArgv({ kind: "member", index })
		return yield* succeeded(
			{ cluster: family.name, doing: `settling its member ${index} as its unit would` },
			ChildProcess.make(program, args, {
				cwd: family.checkout,
				env: { ...settleEnvironment(family), [allowanceVariable]: `${own}` },
				extendEnv: true
			})
		)
	})

/**
 * `cluster`'s family at a checkout of the case's own, as a run of `width` workers reaches it, with a states home of its
 * own, both in a scratch directory made for the enclosing scope (the checkout under no `.git`, so a checkout while it
 * exists, family.ts checkoutLive), the states home where a process whose XDG_STATE_HOME is the scratch's `state` keeps
 * its families' (family.ts homesHere, stateHomeOf), and the workbench's data home, where its members' units keep their
 * data.
 */
export const familyIn = (cluster: LocalCluster, width: number) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const made = yield* Effect.orDie(fs.makeTempDirectoryScoped({ prefix: "toolchain-family-" }))
		const real = yield* Effect.orDie(fs.realPath(made))
		yield* Effect.orDie(fs.makeDirectory(`${real}/checkout`))
		const homes = yield* machineHomes
		return familyOf(
			cluster,
			checkoutAt(`${real}/checkout`),
			{ states: `${real}/state/toolchain-pg`, data: homes.data },
			width
		)
	})

/**
 * The environment a process of `family`'s run reads to reach it (family.ts checkoutHere, homesHere): its checkout and
 * its states home as a settle unit of it is given them (settle.ts settleEnvironment), and the process's own beside them.
 */
export const reaching = (family: CheckoutFamily) =>
	ConfigProvider.orElse(
		ConfigProvider.fromEnvRecord(settleEnvironment(family)),
		ConfigProvider.fromEnv()
	)

/**
 * `family` settled whole in this process and held by it for the enclosing scope (hold.ts familyHeld), as a run's
 * workers hold what they reach: its state and its first member (settled, the member settled here as its unit would,
 * processSettler), then every other member, in member order (memberSettled); each as a run reads it.
 */
export const settledWhole = (family: CheckoutFamily) =>
	Effect.gen(function* () {
		yield* familyHeld(family)
		const first = yield* settled(family, processSettler)
		const rest = yield* Effect.forEach(Arr.drop(memberNames(family), 1), (_, at) =>
			memberSettled(family, at + 1)
		)
		return Arr.prepend(rest, first)
	})

/** Whether `name`'s member unit is active now, as systemctl says (`systemctl --user is-active`, which exits 0 when it is). */
export const unitActive = (name: string) =>
	Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, (spawner) =>
		spawner
			.exitCode(ChildProcess.make("systemctl", ["--user", "is-active", "--quiet", unitOf(name)]))
			.pipe(
				Effect.map(Number),
				Effect.orElseSucceed(() => 1),
				Effect.map((code) => code === 0)
			)
	)

/** Case cluster `unit` gone as the enclosing scope closes, however it ends (clusterRemoved), while the scope still holds it. */
export const unitRemovedAtEnd = (unit: string) => Effect.addFinalizer(() => clusterRemoved(unit))

/** `cluster` gone as the enclosing scope closes (unitRemovedAtEnd). */
export const removedAtEnd = (cluster: LocalCluster) => unitRemovedAtEnd(cluster.unit)

/**
 * `name`'s member stopped by its lease's stop (pg/hold.ts leaseOf), the one way a member stops, and the member's own stop
 * job, which the lease's stop brings about (PropagatesStopTo=), waited for in the same call: `systemctl stop` of the
 * lease alone waits for the lease's job, which ends at once, so the member still listened at its port as it returned
 * (the held-port property under the toolchain merge's gate at load 700, 2026-11-26: "port 28844 is held already"). A
 * case cluster's member is in memory (`tcs-*`), so its data goes with the stop and the next settle makes it again.
 */
export const memberStopped = (name: string) =>
	Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, (spawner) =>
		Effect.orDie(
			spawner.exitCode(
				ChildProcess.make("systemctl", ["--user", "stop", leaseOf(name), unitOf(name)])
			)
		)
	)

/**
 * `port` held at both loopbacks by listeners of this process for the enclosing scope, where a member listening at
 * localhost binds it: another listener at a family's port, as another repository's server outside the claims holds
 * one, so a member started there binds neither. A port it cannot take ends the case: the member it was stopped from
 * holds it still.
 */
export const portHeldHere = (port: number) =>
	Effect.gen(function* () {
		const listeners = yield* Effect.forEach(LOOPBACKS, (host) => listenerAt({ port, host }))
		const held = Arr.getSomes(listeners)
		yield* Effect.addFinalizer(() => closedAll(held))
		if (held.length < listeners.length) {
			return yield* Effect.die(`port ${port} is held already: its member still listens there`)
		}
	})

/** Member `name` of `family`'s port claims removed, as a family whose claims an older pin wrote holds none of its members'. */
export const claimsRemoved = (family: CheckoutFamily, name: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const claims = yield* portsHeld(family)
		yield* Effect.forEach(
			Arr.filter(claims, ([member]) => member === name),
			([, port]) => Effect.orDie(fs.remove(`${family.homes.states}/ports/${port}`)),
			{ discard: true }
		)
	})

/** A held port's case: a throwaway case cluster of one member or two (clusterOf), or a kept one's member on disk (keptCluster). */
export const heldPortCases = finite((source) =>
	source.draw(element(["throwaway, one member", "throwaway, two members", "kept"] as const))
)

/** Whose name a case cluster no process holds is left under: this process's, another's that lives, or one's that has ended. */
const LEFT_UNDER = [
	"this process",
	"another process that lives",
	"a process that has ended"
] as const

/** One of them (LEFT_UNDER). */
type LeftUnder = (typeof LEFT_UNDER)[number]

/** Every drawer's case, one each. */
export const leftUnders = finite((source): LeftUnder => source.draw(element(LEFT_UNDER)))

/** Eight random hex digits, as a cluster's name and a family's key end. */
const randomHex = () => process.getBuiltinModule("node:crypto").randomBytes(4).toString("hex")

/**
 * A drawer no process of this machine is or will be: an id past the kernel's largest (2^22, proc(5)'s pid_max on a
 * 64-bit machine), by 31 random bits, so no two cases name one.
 */
const noProcess = () =>
	drawerOf(
		2 ** 22 + 1 + (process.getBuiltinModule("node:crypto").randomBytes(4).readUInt32BE(0) >>> 1)
	)

/**
 * What this process's sweep makes of a case cluster left under `under`'s name as what a cluster leaves in the
 * account's homes, a member's data directory and a family's state directory (empty ones, of no unit): whether the
 * sweep reaches it (`reached`, reachedAmong of the two names), whether each directory is still there, the data
 * directory then the state directory, once this process has drawn a cluster's name of its own, which sweeps
 * (`kept`, caseUnit), and whether this process is held as a drawer by then (`held`, drawerLives). Under this process
 * and under one that has ended, an id no process has (noProcess) held by none, no process holds the cluster. Another
 * process that lives is held here in its place while the enclosing scope is open (drawerHeldHere), under such an id,
 * and its cluster is held as its live case would hold it, so no sweep of any process removes it, one that takes
 * every process for ended (a kill of this property, in a census's other trial) among them. Each directory is removed
 * as the scope closes, where it is there.
 */
export const leftUnder = (under: LeftUnder) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const drawer = under === "this process" ? drawerOf(process.pid) : noProcess()
		const cluster = `tcd-${drawer}-${randomHex()}`
		if (under === "another process that lives") {
			const lives = yield* drawerHeldHere(drawer)
			const hold = yield* holdTaken(cluster)
			if (Option.isNone(lives) || Option.isNone(hold)) {
				return yield* Effect.die(
					`a drawer no process is, ${drawer}, or its cluster is held already`
				)
			}
		}
		const homes = yield* machineHomes
		const family = `${cluster}-${randomHex()}`
		const left = [`${homes.data}/${family}-0`, `${homes.states}/${family}`]
		yield* Effect.forEach(
			left,
			(directory) =>
				Effect.acquireRelease(Effect.orDie(fs.makeDirectory(directory, { recursive: true })), () =>
					Effect.ignore(fs.remove(directory, { recursive: true, force: true }))
				),
			{ discard: true }
		)
		const reach = yield* reachedAmong([`${family}-0`, family])
		yield* caseUnit("tcd")
		const kept = yield* Effect.forEach(left, (directory) => Effect.orDie(fs.exists(directory)))
		const held = yield* drawerLives(drawerOf(process.pid))
		return { reached: reach.has(cluster), kept, held }
	})

/** A left cluster's case: one member or two, over its socket, and whether the process that drew it is still alive. */
type Left = Readonly<{ spread: boolean; alive: boolean }>

/** Every left cluster's case, one each. */
export const lefts: Gen<Left> = (source) => ({
	spread: source.draw(boolean),
	alive: source.draw(boolean)
})

/**
 * A settled family of a case cluster of `left`'s shape, removed as the enclosing scope closes. Where its process is not
 * `alive` its holds are let go once it is settled, the cluster's name's and the family's (its members stopping with
 * the family's, as with an ended process's), its data and state left as they are, as a process that ended with its
 * scope open leaves them: the kernel frees both either way. Its checkout lives for the enclosing scope.
 */
export const leftCluster = (left: Left) =>
	Effect.gen(function* () {
		const holding = yield* Scope.make()
		yield* Effect.addFinalizer(() => Scope.close(holding, Exit.void))
		const cluster = yield* Scope.provide(holding)(
			clusterOf({ tls: false, spread: left.spread, room: true })
		)
		yield* removedAtEnd(cluster)
		const family = yield* familyIn(cluster, widths.wide)
		yield* Scope.provide(holding)(settledWhole(family))
		if (!left.alive) {
			yield* Scope.close(holding, Exit.void)
		}
		return family
	})

/**
 * What is there of `family` now in the account's homes, which the sweep removes a left cluster from: whether each
 * member's unit is active (unitActive) and its data directory is. Its state is in its case's scratch directory, gone
 * with the case.
 */
export const presenceOf = (family: CheckoutFamily) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const exists = (path: string) => Effect.orElseSucceed(fs.exists(path), () => false)
		const active = yield* Effect.forEach(memberNames(family), unitActive)
		const data = yield* Effect.forEach(memberNames(family), (name) =>
			Effect.flatMap(dataOf(name), exists)
		)
		return [...active, ...data]
	})

/**
 * Where the workbench's postgres@ unit keeps a member in memory: a folder a member, by its name, which the member's data
 * directory links to, its files removed by the unit's last step as the member stops, the link left naming nothing
 * (~/Documents/beefy-workspace/workbench/parts/postgres/files/postgres-cluster, memory_home).
 */
const memoryHome = "/dev/shm/postgres"

/**
 * What a settled family of a case cluster of one member or two leaves once its cluster is removed (clusterRemoved, as
 * the case's inner scope closes): each member's files in memory still there, and each member's data directory still a
 * link. The case places its members in memory itself, one placement, stated: before its first settle each member's
 * data directory is made a link to a folder of its own in the memory home (memoryHome), as the workbench places a member
 * its memory list names, so its members are in memory whatever this machine's list holds, a policy of the machine's
 * the case does not own. Each link is read while its member runs, so a member whose data directory its settle made
 * again, no link, fails the case; and each folder is removed, with whatever is left in it, as the enclosing scope
 * closes, once the case has read what is there.
 */
export const memoryLeftBy = (spread: boolean) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const scope = yield* Effect.scope
		const read = yield* Effect.scoped(
			Effect.gen(function* () {
				const cluster = yield* clusterOf({ tls: false, spread, room: true })
				yield* removedAtEnd(cluster)
				const family = yield* familyIn(cluster, widths.wide)
				const members = yield* Effect.forEach(memberNames(family), (name) =>
					Effect.map(dataOf(name), (data) => ({ data, files: `${memoryHome}/${name}` }))
				)
				yield* Scope.addFinalizer(
					scope,
					Effect.forEach(
						members,
						(member) => Effect.ignore(fs.remove(member.files, { recursive: true, force: true })),
						{ discard: true }
					)
				)
				yield* Effect.forEach(
					members,
					(member) =>
						fs
							.makeDirectory(member.files, { recursive: true, mode: 448 })
							.pipe(Effect.andThen(fs.symlink(member.files, member.data)), Effect.orDie),
					{ discard: true }
				)
				yield* settledWhole(family)
				return yield* Effect.forEach(members, (member) =>
					fs.readLink(member.data).pipe(
						Effect.orDie,
						Effect.map((files) => ({
							data: member.data,
							files
						}))
					)
				)
			})
		)
		const filesLeft = yield* Effect.filter(read, (member) =>
			Effect.orElseSucceed(fs.exists(member.files), () => false)
		)
		const linksLeft = yield* Effect.filter(read, (member) =>
			Effect.isSuccess(fs.readLink(member.data))
		)
		return [
			...Arr.map(filesLeft, (member) => member.files),
			...Arr.map(linksLeft, (member) => member.data)
		]
	})

/** Whether an effect failed: its Result's failure, as a fact. */
export const failedOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	effect.pipe(Effect.result, Effect.map(Result.isFailure))
