/**
 * What backends.test.ts reads: a /proc made to stand for the machine's (a temporary directory a ledger reads as its
 * root, runner/backends.ts ledgerAt), holding a postmaster, its children (a backend, its parallel workers, another
 * leader's worker) and the case's own process, each with its stat, its title and the sockets it holds, the case's
 * backend forked or ended between two readings (forks, ends); and the kernel's Unix socket table those sockets stand
 * in. Beside them, the scripts a socket table's readings are driven by (ReadingStep), and
 * a program of its own, run as a child, whose guards are cut short while their reading is out (cutShortAsProgram).
 */
import { Array as Arr, Effect, Fiber, Option, Order, type Scope } from "effect"
import { array, boolean, element, type Gen, int } from "#gen.ts"
import { overrun, ownWorkNow } from "#live.ts"
import type { CheckoutDir } from "#mutate/checkout.ts"
import {
	type BackendLedger,
	backendsIn,
	type Carriers,
	guardReads,
	type SocketTables,
	scanned,
	tcpLookupOf,
	unixTableOf
} from "#runner/backends.ts"
import { HARDENED_FLAGS } from "#runner/config.ts"
import { unwatched } from "#runner/observe.ts"
import { deadlineBound } from "#runner/work.ts"

const fs = process.getBuiltinModule("node:fs")
const os = process.getBuiltinModule("node:os")
const path = process.getBuiltinModule("node:path")

/** A process of the synthetic /proc: its pid, command, parent, start, title, the sockets it holds and its children. */
type SyntheticProcess = Readonly<{
	pid: string
	command: string
	parent: string
	started: string
	title: string
	sockets: ReadonlyArray<string>
	children: ReadonlyArray<string>
}>

/**
 * @formatConstant proc(5): the fields /proc/<pid>/stat holds after the parent's pid (the 4th) and before the start time
 * (the 22nd), the 5th through the 21st, each 0 here.
 */
const BETWEEN_PARENT_AND_START = Arr.join(
	Arr.makeBy(17, () => "0"),
	" "
)

/** The children of the process `pid` under `root` written as its one thread's children file holds them. */
const childrenWritten = (root: string, pid: string, children: ReadonlyArray<string>): void => {
	fs.writeFileSync(
		path.join(root, pid, "task", pid, "children"),
		Arr.join(
			Arr.map(children, (c) => `${c} `),
			""
		)
	)
}

/** `p` written under `root` as /proc holds a process: its stat, its title, its one thread's children, its fds. */
const writeProcess = (root: string, p: SyntheticProcess): void => {
	const at = path.join(root, p.pid)
	fs.mkdirSync(path.join(at, "fd"), { recursive: true })
	fs.mkdirSync(path.join(at, "task", p.pid), { recursive: true })
	fs.writeFileSync(
		path.join(at, "stat"),
		`${p.pid} (${p.command}) S ${p.parent} ${BETWEEN_PARENT_AND_START} ${p.started} 0\n`
	)
	fs.writeFileSync(path.join(at, "cmdline"), `${p.title}\0`)
	childrenWritten(root, p.pid, p.children)
	Arr.forEach(p.sockets, (inode, fd) => {
		fs.symlinkSync(`socket:[${inode}]`, path.join(at, "fd", String(fd)))
	})
}

/**
 * The synthetic machine's server's socket, its path read under the synthetic /proc's root (runner/backends.ts ledgerAt
 * `files`), and the lock file beside it naming its postmaster.
 *
 * @formatConstant PostgreSQL's socket lock file `<dir>/.s.PGSQL.<port>.lock`, the postmaster's pid its first line
 */
const SERVER_SOCKET = "/run/postgresql/.s.PGSQL.5432"

/**
 * A synthetic /proc holding `processes` and an empty TCP table, and under it the lock file of the server's socket
 * (SERVER_SOCKET) naming the postmaster, removed with the scope.
 */
export const procOf = (
	processes: ReadonlyArray<SyntheticProcess>
): Effect.Effect<string, never, Scope.Scope> =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), "toolchain-proc-"))
			for (const p of processes) {
				writeProcess(root, p)
			}
			fs.mkdirSync(path.join(root, "self", "net"), { recursive: true })
			const header =
				"  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n"
			fs.writeFileSync(path.join(root, "self", "net", "tcp"), header)
			fs.writeFileSync(path.join(root, "self", "net", "tcp6"), header)
			fs.mkdirSync(path.join(root, path.dirname(SERVER_SOCKET)), { recursive: true })
			fs.writeFileSync(path.join(root, `${SERVER_SOCKET}.lock`), `${POSTMASTER}\n/run/postgresql\n`)
			return root
		}),
		(root) => Effect.sync(() => fs.rmSync(root, { recursive: true, force: true }))
	)

/** The process `pid` of the synthetic /proc at `root` holding the socket `inode` too, as an fd it opened since. */
export const opens = (root: string, pid: string, inode: string): void => {
	const fds = path.join(root, pid, "fd")
	fs.symlinkSync(`socket:[${inode}]`, path.join(fds, String(fs.readdirSync(fds).length)))
}

/** A process of the synthetic /proc of no title, no socket and no child. */
const plain = (pid: string, command: string, parent: string): SyntheticProcess => ({
	pid,
	command,
	parent,
	started: "100",
	title: command,
	sockets: [],
	children: []
})

/** The case's own process. */
export const CASE = "900"
/** The postmaster, a child of init. */
const POSTMASTER = "500"
/** The case's backend, the postmaster's child serving the case's socket. */
export const LEADER = "501"
/** Another case's backend, serving no socket of the case's. */
const OTHER_LEADER = "777"

/** The case's socket to its backend, and the backend's end of it. */
const CLIENT = { socket: "100", peer: "200" } as const

/** The case's backend, serving the case's socket. */
const LEADER_PROCESS: SyntheticProcess = {
	...plain(LEADER, "postgres", POSTMASTER),
	title: "postgres: bench bench [local] SELECT",
	sockets: [CLIENT.peer]
}

/** The postmaster's children but the case's backend, the parallel workers `workers` among them. */
const othersOf = (workers: ReadonlyArray<SyntheticProcess>): ReadonlyArray<string> => [
	OTHER_LEADER,
	...Arr.map(workers, (w) => w.pid)
]

/**
 * A drawn machine's parallel workers, none to two, each working for the case's backend (`true`) or for another backend
 * (`false`), so a case meets a worker of its own, another's, both or neither.
 */
export const workersGen: Gen<ReadonlyArray<boolean>> = array(boolean, { min: 0, max: 2 })

/** The pid of the drawn machine's `n`th parallel worker. */
export const workerPid = (n: number): string => String(502 + n)

/** The synthetic machine of a case whose backend `LEADER` serves its socket, beside the parallel workers `workers`. */
export const machineOf = (workers: ReadonlyArray<boolean>): ReadonlyArray<SyntheticProcess> => {
	const drawn = Arr.map(workers, (forTheCase, n): SyntheticProcess => ({
		...plain(workerPid(n), "postgres", POSTMASTER),
		started: "300",
		title: `postgres: parallel worker for PID ${forTheCase ? LEADER : OTHER_LEADER}`
	}))
	return [
		plain("1", "systemd", "0"),
		{ ...plain(POSTMASTER, "postgres", "1"), children: [LEADER, ...othersOf(drawn)] },
		LEADER_PROCESS,
		{
			...plain(OTHER_LEADER, "postgres", POSTMASTER),
			title: "postgres: bench bench [local] SELECT"
		},
		...drawn,
		{ ...plain(CASE, "node", "1"), sockets: [CLIENT.socket] }
	]
}

/** The pids of the backends `pids` are clients of by `ledger`, in code point order. */
export const backendPids = (
	ledger: BackendLedger,
	pids: ReadonlyArray<string>
): ReadonlyArray<string> =>
	Arr.sort(
		Arr.map(backendsIn(ledger, pids), (backend) => backend.pid),
		Order.String
	)

/** How many readings a case makes before it opens a socket to no server, one to three, and how many after. */
export const readingsGen: Gen<Readonly<{ before: number; after: number }>> = (source) => ({
	before: source.draw(int(1, 3)),
	after: source.draw(int(1, 3))
})

/** The kernel's tables of the synthetic machine: the case's socket to its backend's, and `foreign`, a pair of no server's. */
export const tablesOf = (foreign: Readonly<{ socket: string; peer: string }>): SocketTables => ({
	unix: unixTableOf(
		[
			[CLIENT.socket, { connected: true, address: "*", peer: CLIENT.peer }],
			[CLIENT.peer, { connected: true, address: SERVER_SOCKET, peer: CLIENT.socket }],
			[foreign.socket, { connected: true, address: "*", peer: foreign.peer }],
			[foreign.peer, { connected: true, address: "/run/pool/channel", peer: foreign.socket }]
		],
		false
	),
	tcp: tcpLookupOf("")
})

/**
 * What a reading of the synthetic machine gives before the one that classifies the case's socket: no reading at all,
 * its helper gone; or a table in which the case's socket is connected and its peer is not accepted yet, which sock_diag
 * states as a peer of inode 0 (runner/backends.ts FORMAT), its server's accept queue holding it; or one whose connected
 * dump met it before its accept and whose listening dump after, no accept queue holding it; or the whole table, its
 * peer accepted and held by the postmaster itself, which has not forked its backend yet (beforeTheFork).
 */
type FirstReading =
	| "no reading"
	| "its peer not accepted yet"
	| "its peer accepted between the table's two dumps"
	| "its peer held by its postmaster, its backend not forked yet"

/** Each first reading (FirstReading). */
export const firstReadings: Gen<FirstReading> = element([
	"no reading",
	"its peer not accepted yet",
	"its peer accepted between the table's two dumps",
	"its peer held by its postmaster, its backend not forked yet"
] as const)

/**
 * The tables a first reading gives (FirstReading): none; the case's socket connected to a peer not accepted yet; or the
 * whole table.
 */
export const firstTablesOf = (first: FirstReading): Option.Option<SocketTables> => {
	if (first === "its peer held by its postmaster, its backend not forked yet") {
		return Option.some(tablesOf(FOREIGN))
	}
	return first === "no reading"
		? Option.none()
		: Option.some({
				unix: unixTableOf(
					[[CLIENT.socket, { connected: true, address: "*", peer: "0" }]],
					first === "its peer not accepted yet"
				),
				tcp: tcpLookupOf("")
			})
}

/**
 * The synthetic machine between the postmaster's accept of the case's session and its fork of the session's backend:
 * the postmaster holding the case's peer, and no backend of the case's.
 */
const beforeTheFork = (): ReadonlyArray<SyntheticProcess> =>
	Arr.map(
		Arr.filter(machineOf([]), (p) => p.pid !== LEADER),
		(p) => (p.pid === POSTMASTER ? { ...p, sockets: [CLIENT.peer], children: othersOf([]) } : p)
	)

/** The synthetic machine a first reading meets (FirstReading): machineOf's, or the one before its backend's fork. */
export const firstMachineOf = (first: FirstReading): ReadonlyArray<SyntheticProcess> =>
	first === "its peer held by its postmaster, its backend not forked yet"
		? beforeTheFork()
		: machineOf([])

/** The case's backend forked in the synthetic /proc at `root`: written holding the case's peer, its postmaster's child. */
const forks = (root: string): void => {
	writeProcess(root, LEADER_PROCESS)
	childrenWritten(root, POSTMASTER, [LEADER, ...othersOf([])])
}

/**
 * What the synthetic machine at `root` does between a first reading and the next (FirstReading): the case's backend
 * forks where the first met it not forked yet; nothing otherwise.
 */
export const untilTheNextReading = (root: string, first: FirstReading): void => {
	if (first === "its peer held by its postmaster, its backend not forked yet") {
		forks(root)
	}
}

/** A socket the case holds whose peer has closed. */
export const CLOSED = { socket: "103" } as const

/**
 * The synthetic machine's tables with `closed` beside the case's socket: connected, its peer stated as none, and no
 * PostgreSQL socket's accept queue holding a connection.
 */
export const closedTablesOf = (closed: Readonly<{ socket: string }>): SocketTables => ({
	unix: unixTableOf(
		[
			[CLIENT.socket, { connected: true, address: "*", peer: CLIENT.peer }],
			[CLIENT.peer, { connected: true, address: SERVER_SOCKET, peer: CLIENT.socket }],
			[closed.socket, { connected: true, address: "*", peer: "0" }]
		],
		false
	),
	tcp: tcpLookupOf("")
})

/** A socket the case opens later to no server, and its peer. */
export const FOREIGN = { socket: "101", peer: "300" } as const

/**
 * How the case's client comes to be of no backend: its backend ended after the reading that found it, or no backend
 * holds its peer at all (another user's server, whose backends' fds this process cannot read, or a listener of
 * another kind at a PostgreSQL socket's path).
 */
type Stale = "its backend ended" | "its peer held by no backend"

/** Each way the case's client comes to be of no backend (Stale), and one to three readings after the one that finds so. */
export const staleClientsGen: Gen<Readonly<{ stale: Stale; later: number }>> = (source) => ({
	stale: source.draw(element(["its backend ended", "its peer held by no backend"] as const)),
	later: source.draw(int(1, 3))
})

/** The synthetic machine of a stale client (Stale): machineOf's, its backend holding no socket where none holds its peer. */
export const staleMachineOf = (stale: Stale): ReadonlyArray<SyntheticProcess> =>
	Arr.map(machineOf([]), (p) =>
		stale === "its peer held by no backend" && p.pid === LEADER ? { ...p, sockets: [] } : p
	)

/** The case's backend ended in the synthetic /proc at `root`: gone from it and from its postmaster's children. */
const ends = (root: string): void => {
	childrenWritten(root, POSTMASTER, othersOf([]))
	fs.rmSync(path.join(root, LEADER), { recursive: true, force: true })
}

/**
 * What the synthetic machine at `root` does once the first reading of a stale client has (Stale): its backend ends
 * where it does; nothing otherwise.
 */
export const sinceTheFirstReading = (root: string, stale: Stale): void => {
	if (stale === "its backend ended") {
		ends(root)
	}
}

/** The synthetic machine (machineOf, no parallel worker) of a case holding FOREIGN in place of its socket to its backend. */
export const foreignCaseMachine = (): ReadonlyArray<SyntheticProcess> =>
	Arr.map(machineOf([]), (p) => (p.pid === CASE ? { ...p, sockets: [FOREIGN.socket] } : p))

/**
 * The files, directories and links one scan of `ledger` over `pids` reads (runner/backends.ts guardReads), its tables
 * `tables`: run to its end at once (Effect.runSync), so no other guard of this process reads between its count's two
 * ends.
 */
export const readsOfScan = (
	ledger: BackendLedger,
	pids: ReadonlyArray<string>,
	tables: SocketTables
): number => {
	const before = guardReads()
	Effect.runSync(scanned(ledger, pids, Effect.succeedSome(tables)))
	return guardReads() - before
}

/**
 * How crowded the machine around the case is: zero to two other servers, each a postmaster of three backends each
 * holding a socket, and zero, ten or twenty processes of no server's.
 */
export const crowdsGen: Gen<Readonly<{ servers: number; idle: number }>> = (source) => ({
	servers: source.draw(int(0, 2)),
	idle: source.draw(element([0, 10, 20] as const))
})

/** The synthetic machine (machineOf, no parallel worker) beside `crowd`'s other servers and idle processes (crowdsGen). */
export const crowdedMachineOf = (
	crowd: Readonly<{ servers: number; idle: number }>
): ReadonlyArray<SyntheticProcess> => [
	...machineOf([]),
	...Arr.flatMap(
		Array.from({ length: crowd.servers }, (_, server) => server),
		(server): ReadonlyArray<SyntheticProcess> => {
			const postmaster = String(600 + 10 * server)
			const backends = Arr.makeBy(3, (n) => String(600 + 10 * server + n + 1))
			return [
				{ ...plain(postmaster, "postgres", "1"), children: backends },
				...Arr.map(backends, (pid) => ({
					...plain(pid, "postgres", postmaster),
					sockets: [`7${pid}`]
				}))
			]
		}
	),
	...Array.from({ length: crowd.idle }, (_, n) => plain(String(1001 + n), "node", "1"))
]

/** What the case's TCP sockets are connected to (tcpMachineOf). */
type Reached = "servers of its own" | "another process's server" | "a PostgreSQL server"

/** Each thing a case's TCP sockets reach (Reached), beside each crowd (crowdsGen). */
export const reachedGen: Gen<
	Readonly<{ reached: Reached; crowd: Readonly<{ servers: number; idle: number }> }>
> = (source) => ({
	reached: source.draw(
		element(["servers of its own", "another process's server", "a PostgreSQL server"] as const)
	),
	crowd: source.draw(crowdsGen)
})

/** A TCP listener, and a connection to it: its client's end and its accepted end; each by inode, beside its ports. */
type TcpServer = Readonly<{ listener: string; port: string; clients: ReadonlyArray<TcpClient> }>
type TcpClient = Readonly<{ socket: string; peer: string; port: string }>

/** The one listener two connections reach, and the two listeners of one connection each. */
const ONE_SERVER: ReadonlyArray<TcpServer> = [
	{
		listener: "400",
		port: "1538",
		clients: [
			{ socket: "401", peer: "402", port: "C001" },
			{ socket: "403", peer: "404", port: "C002" }
		]
	}
]
const TWO_SERVERS: ReadonlyArray<TcpServer> = [
	{ listener: "400", port: "1538", clients: [{ socket: "401", peer: "402", port: "C001" }] },
	{ listener: "405", port: "1539", clients: [{ socket: "403", peer: "404", port: "C002" }] }
]

/**
 * A row of /proc/net/tcp.
 *
 * @formatConstant proc(5): the row's number, its two ends, its state, its queues, its timers, its retransmits, its
 * owner's uid, its timeout and its inode
 */
const tcpRow = (local: string, remote: string, state: string, inode: string): string =>
	`   0: ${local} ${remote} ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0 20 4 30 10 -1`

/** The kernel's tables of a machine whose case reaches `reached` over TCP (tcpMachineOf). */
export const tcpTablesOf = (reached: Reached): SocketTables => ({
	unix: unixTableOf([], false),
	tcp: tcpLookupOf(
		Arr.join(
			Arr.flatMap(reached === "servers of its own" ? TWO_SERVERS : ONE_SERVER, (server) => [
				tcpRow(`0100007F:${server.port}`, "00000000:0000", "0A", server.listener),
				...Arr.flatMap(server.clients, (client) => [
					tcpRow(`0100007F:${client.port}`, `0100007F:${server.port}`, "01", client.socket),
					tcpRow(`0100007F:${server.port}`, `0100007F:${client.port}`, "01", client.peer)
				])
			]),
			"\n"
		)
	)
})

/** Another process's server on the synthetic machine: its pid. */
const OUTSIDE = "950"

/**
 * The synthetic machine beside `crowd` (crowdedMachineOf) whose case reaches `reached` over TCP and holds its first
 * connection; the second it opens later (secondOf). A PostgreSQL server's two connections are served by its two
 * backends.
 */
export const tcpMachineOf = (
	reached: Reached,
	crowd: Readonly<{ servers: number; idle: number }>
): ReadonlyArray<SyntheticProcess> => [
	...Arr.map(crowdedMachineOf(crowd), (p) => {
		if (p.pid === CASE) {
			return { ...p, sockets: reached === "servers of its own" ? ["400", "401", "402"] : ["401"] }
		}
		if (reached !== "a PostgreSQL server") {
			return p
		}
		switch (p.pid) {
			case POSTMASTER:
				return { ...p, sockets: ["400"] }
			case LEADER:
				return { ...p, sockets: ["402"] }
			case OTHER_LEADER:
				return { ...p, sockets: ["404"] }
			default:
				return p
		}
	}),
	{
		...plain(OUTSIDE, "node", "1"),
		sockets: reached === "another process's server" ? ["400", "402", "404"] : []
	}
]

/** The case's second connection opened in the synthetic /proc at `root`: with the server it reaches, where that is its own. */
export const opensItsSecond = (root: string, reached: Reached): void => {
	for (const inode of reached === "servers of its own" ? ["405", "403", "404"] : ["403"]) {
		opens(root, CASE, inode)
	}
}

/** The backends of a case that holds both its connections: a PostgreSQL server's two, none of any other's. */
export const tcpBackendsOf = (reached: Reached): ReadonlyArray<string> =>
	reached === "a PostgreSQL server" ? [LEADER, OTHER_LEADER] : []

/** Another tree one ledger watches beside the case's: a sibling worker of a pool, holding a socket to no server. */
export const SIBLING = "901"

/** The sibling's session to the case's server, served by OTHER_LEADER: its socket, and the backend's end of it. */
const SIBLING_CLIENT = { socket: "102", peer: "202" } as const

/** The backend serving the sibling's session (OTHER_LEADER, the case's postmaster's other child). */
export const SIBLING_BACKEND = OTHER_LEADER

/**
 * The synthetic machine (machineOf, no parallel worker) beside a sibling tree holding a session of its own to the
 * case's server, OTHER_LEADER its backend: two workers of a pool, each a client of one cluster.
 */
export const twoClientsMachine = (): ReadonlyArray<SyntheticProcess> =>
	Arr.map(
		[...machineOf([]), { ...plain(SIBLING, "node", "1"), sockets: [SIBLING_CLIENT.socket] }],
		(p) => (p.pid === OTHER_LEADER ? { ...p, sockets: [SIBLING_CLIENT.peer] } : p)
	)

/** The kernel's tables of twoClientsMachine: each tree's session to its backend. */
export const twoClientsTables = (): SocketTables => ({
	unix: unixTableOf(
		[
			[CLIENT.socket, { connected: true, address: "*", peer: CLIENT.peer }],
			[CLIENT.peer, { connected: true, address: SERVER_SOCKET, peer: CLIENT.socket }],
			[SIBLING_CLIENT.socket, { connected: true, address: "*", peer: SIBLING_CLIENT.peer }],
			[
				SIBLING_CLIENT.peer,
				{ connected: true, address: SERVER_SOCKET, peer: SIBLING_CLIENT.socket }
			]
		],
		false
	),
	tcp: tcpLookupOf("")
})

/** The carrier the case's server names for a backend's wait: a pid of its own for each backend. */
export const carrierOf = (backend: string): string => `${backend}0`

/** The case's server's answer to what carries its backends' waits (Carriers): each backend, its own carrier. */
export const eachItsCarrier: Carriers = (backends) =>
	Promise.resolve(new Map(Arr.map(backends, (backend) => [backend, [carrierOf(backend)]] as const)))

/** The case's server's postmaster, as a ledger's registrations name it. */
export const CASE_POSTMASTER = POSTMASTER

/** Which tree each of a sequence of one ledger's scans is of, the case's (`true`) or the sibling's, one to five. */
export const treesGen: Gen<ReadonlyArray<boolean>> = array(boolean, { min: 1, max: 5 })

/**
 * One step of a script a socket table's readings are driven by (runner/backends.ts TableReader): a guard asks; the
 * oldest or the newest guard still waiting is interrupted, its ask withdrawn; or the helper answers the reading out, a
 * step that does nothing when none is out.
 */
type ReadingStep = "ask" | "answer" | "withdraw the oldest" | "withdraw the newest"

/** A script of one to five steps, every step any of the four (ReadingStep). */
export const scriptsGen: Gen<ReadonlyArray<ReadingStep>> = array(
	element(["ask", "answer", "withdraw the oldest", "withdraw the newest"]),
	{ min: 1, max: 5 }
)

/** How many guards a program cuts short while their reading is out, one to three (cutShortAsProgram). */
export const guardsGen: Gen<number> = int(1, 3)

/** The program's path in a checkout of the testing package (this module, run). */
export const cutShortProgram = (checkout: CheckoutDir): string =>
	`${checkout}/src/runner/backends.fixtures.ts`

/**
 * The `ss` a cut-short program's helper runs, in `directory`'s `bin`: it writes `started` and never answers, a reading
 * that is out for good, as one is while the machine is too loaded to answer it before the guards that asked are done.
 * It waits on a FIFO no process ever opens to write, so it spends no CPU and its case's guard sees a program held open
 * as idle (`tail -f /dev/null` polls). Gives the program's environment: this
 * process's, that folder first on its PATH (`searchPath`, this process's own).
 */
export const neverAnsweringSs = (
	directory: string,
	started: string,
	searchPath: string
): NodeJS.ProcessEnv => {
	const bin = path.join(directory, "bin")
	fs.mkdirSync(bin, { recursive: true })
	const never = path.join(directory, "never")
	fs.writeFileSync(
		path.join(bin, "ss"),
		`#!/bin/sh\nmkfifo '${never}'\n: > '${started}'\nexec cat '${never}'\n`,
		{ mode: 0o755 }
	)
	return { ...process.env, PATH: `${bin}:${searchPath}` }
}

/** How a program ended: its exit code, the signal that ended it, and what it reported (endsWithItsWork). */
type Ended = Readonly<{ code: number | null; signal: string | null; said: string }>

/**
 * The program `args` run by Node with the hardened flags, in `env`, with `report` as its last argument, the file it
 * reports to (endsWithItsWork), its standard input a socket it holds (which no reading has classified, so a guard's
 * first refresh asks for a table) and its other standard streams discarded, so neither is a handle of its own: how it
 * ended, once it has ended on its own, its process group ended as the enclosing scope closes (whatever it left, a
 * helper and an `ss` that never answers among them). A program that ends with its work ends; one held open past it
 * names what holds it and kills itself, so no clock decides and no case waits on a program that never ends.
 */
export const programEnded = (
	args: ReadonlyArray<string>,
	env: NodeJS.ProcessEnv,
	report: string
): Effect.Effect<Ended, never, Scope.Scope> =>
	Effect.flatMap(
		Effect.acquireRelease(
			Effect.sync(() =>
				unwatched.spawn(process.execPath, [...HARDENED_FLAGS, ...args, report], {
					stdio: ["pipe", "ignore", "ignore"],
					detached: true,
					env
				})
			),
			(child) =>
				Option.match(Option.fromUndefinedOr(child.pid), {
					onNone: () => Effect.void,
					onSome: (pid) =>
						Effect.ignore(
							Effect.try({
								try: () => process.kill(-pid, "SIGKILL"),
								catch: () => "no process left in the group" as const
							})
						)
				})
		),
		(child) =>
			Effect.callback<Ended>((resume) => {
				const ended = (code: number | null, signal: string | null) =>
					resume(
						Effect.sync(() => ({
							code,
							signal,
							said: fs.existsSync(report) ? fs.readFileSync(report, "utf8") : ""
						}))
					)
				if (child.exitCode !== null || child.signalCode !== null) {
					ended(child.exitCode, child.signalCode)
					return
				}
				child.once("exit", ended)
			})
	)

/**
 * What still holds this process open once its work has returned and the closes its scopes began have run (the turn of
 * the event loop after the one its work returned in, whose close callbacks run last): every referenced handle and timer
 * Node lists, by kind, none where the process ends now. A pending immediate is the check's own turn. Node lists a
 * referenced handle whether or not it is active, so a program run this way has no standard stream that is a handle of
 * its own but its input, which it never reads (programEnded).
 */
const heldOpen: Effect.Effect<ReadonlyArray<string>> = Effect.callback((resume) => {
	setImmediate(() => {
		setImmediate(() => {
			resume(
				Effect.succeed(Arr.filter(process.getActiveResourcesInfo(), (kind) => kind !== "Immediate"))
			)
		})
	})
})

/**
 * A program's end: `work` run to its end, then, where anything still holds the process open (heldOpen), its kinds
 * written to `report` and the process killed, so its starter sees it held at once; otherwise the process ends on its own.
 */
export const endsWithItsWork = <E>(
	work: Effect.Effect<void, E>,
	report: string
): Effect.Effect<void, E> =>
	Effect.andThen(
		work,
		Effect.flatMap(heldOpen, (held) =>
			Arr.isReadonlyArrayNonEmpty(held)
				? Effect.sync(() => {
						fs.writeFileSync(report, `held open past its work by ${Arr.join(held, ", ")}\n`)
						process.kill(process.pid, "SIGKILL")
					})
				: Effect.void
		)
	)

/** Once `file` exists: watched for, never polled. */
const createdAt = (file: string): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		const watcher = fs.watch(path.dirname(file), () => {
			if (fs.existsSync(file)) {
				watcher.close()
				resume(Effect.void)
			}
		})
		if (fs.existsSync(file)) {
			watcher.close()
			resume(Effect.void)
		}
		return Effect.sync(() => watcher.close())
	})

/**
 * The program: `guards` guards of its own work begun (live.ts overrun), each asking for the socket table as its first
 * refresh does; once the helper has begun the reading they wait on (its `ss` wrote `started`), every guard interrupted,
 * as the pool interrupts its watches when it closes; then it returns, and its process ends when nothing holds it open.
 */
const cutShortAsProgram = (guards: number, started: string): Effect.Effect<void> =>
	Effect.gen(function* () {
		const begun = yield* Effect.forEach(Array.from({ length: guards }), () =>
			Effect.forkChild(
				Effect.flatMap(ownWorkNow, (work) => overrun(work, deadlineBound(3_600_000))),
				{ startImmediately: true }
			)
		)
		yield* createdAt(started)
		yield* Fiber.interruptAll(begun)
	})

if (import.meta.main) {
	const [guards, started, report] = process.argv.slice(2)
	if (guards !== undefined && started !== undefined && report !== undefined) {
		await Effect.runPromise(endsWithItsWork(cutShortAsProgram(Number(guards), started), report))
	}
}

/**
 * One step of a script a server's registrations are driven by (runner/backends.ts registerServerAt, serverLetGo): a
 * registrant registers it, or the oldest or the newest registrant still holding it lets it go, a step that does nothing
 * when none holds it.
 */
type Registration = "register" | "let the oldest go" | "let the newest go"

/** A script of one to five steps, every step any of the three (Registration). */
export const registrationsGen: Gen<ReadonlyArray<Registration>> = array(
	element(["register", "let the oldest go", "let the newest go"]),
	{ min: 1, max: 5 }
)

/**
 * A server of its own for a registration script: a directory holding the lock file a postmaster writes beside its
 * socket (`.s.PGSQL.<port>.lock`, its pid the first line), a pid no process of the machine has (one past Linux's
 * PID_MAX_LIMIT, 2^22), removed with the scope; gives its socket directory, port and postmaster.
 *
 * @formatConstant PostgreSQL's socket lock file `<dir>/.s.PGSQL.<port>.lock`, the postmaster's pid its first line
 */
export const lockedServer: Effect.Effect<
	Readonly<{ socket: string; port: number; postmaster: string }>,
	never,
	Scope.Scope
> = Effect.acquireRelease(
	Effect.sync(() => {
		const socket = fs.mkdtempSync(path.join(os.tmpdir(), "toolchain-server-"))
		const port = 5999
		const postmaster = String(2 ** 22 + 1)
		fs.writeFileSync(
			path.join(socket, `.s.PGSQL.${String(port)}.lock`),
			`${postmaster}\n${socket}\n`
		)
		return { socket, port, postmaster }
	}),
	(server) => Effect.sync(() => fs.rmSync(server.socket, { recursive: true, force: true }))
)
