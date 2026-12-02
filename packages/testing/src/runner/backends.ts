import { regex } from "arkregex"
import { Array as Arr, Effect, Option, Record as Rec, Result, String as Str } from "effect"
import { type Cpu, cpuMinus, cpuPlus, noCpu, threadUsageNow } from "#cpu.ts"
import { guardSockets, type OwnSockets, unwatched } from "#runner/observe.ts"

/**
 * The PostgreSQL backends a process tree is the client of, found by construction from the tree's own sockets, never by a
 * database's name: a backend is the tree's when the socket it serves is the peer of a socket a process of the tree holds
 * (/proc/<pid>/fd), so sibling cases on one database lend each other nothing, and a database the toolchain never opened
 * (a consumer's own pool, a copy made by CREATE DATABASE, a migration's connection) is found like any other.
 *
 * Each socket the tree holds is classified once for its life, by its inode, which sockfs never gives another socket while
 * one holds it (BackendLedger `clients`): a client of a server, by the peer socket the server holds, or foreign. A
 * reading lists the tree's sockets (its fd links) and reads the kernel's socket tables only when the tree holds a socket
 * not classified yet, so a case whose connections a pool opened before it reads no table at all (edullm's HANGFREE,
 * 2026-11-26: `ss -x` 14 ms and /proc/net/tcp 16 ms at load 400, ~11 min of CPU over a 40,960-case search if read at
 * each case):
 *
 * - A Unix-domain socket's peer is read off the kernel's socket table (`ss -x`, sock_diag, never `-p`), which a helper
 *   process reads for the process, started once and never reaped, so neither its CPU nor `ss`'s is any work's
 *   (observerPids). A socket whose peer is bound to a PostgreSQL socket (`.s.PGSQL.<port>`, the path an accepted socket
 *   holds as its own address) is a server's client, held by its backend once the postmaster forks it; every other
 *   (a worker's channel to its pool, a listener, an unconnected socket) is foreign. A connected socket whose peer no
 *   process has accepted yet states its peer's inode as 0 (sock_diag reads a peer with no file yet, the connect's own
 *   socket waiting in the listener's queue, as none), so it is classified at a later reading, as a TCP peer not
 *   accepted yet is: classified then as foreign for its life, a session whose connect a reading met before the
 *   postmaster's accept had its backend read as no work of its tree's at all. A reading the helper could not make (the
 *   helper gone) classifies nothing, since a table it never read holds no socket.
 * - A TCP socket is a server's client where its remote port is one a postmaster listens on, and its peer is the socket
 *   of this process's network whose ends are its own swapped (/proc/self/net/tcp, tcp6). A peer not accepted yet (inode
 *   0), or held by a postmaster itself between its accept and its fork, or a connect not established yet, is classified
 *   at a later reading; every socket to another port, or to a remote host, is foreign.
 * - A peer socket's owner is a child of a postmaster (a process named postgres whose parent is not), its fds read once
 *   for each backend and kept while it lives.
 * - A backend's parallel workers are the postmaster's children titled `parallel worker for PID <leader>`, the title
 *   init_ps_display sets at a worker's start whatever update_process_title says, read once for each child: their work
 *   is the leader's, so the tree's, from their start. A worker that starts and ends between two readings goes unseen; its
 *   leader, which runs its share of the plan beside them, moves the tree's work all the same.
 *
 * What a backend waits on is asked of its server, when the process holds a monitor of it (registerServerAt: a worker's
 * cluster registers each member it brings up, pg/session.ts memberRegistered, whatever client reaches it): a backend behind a heavyweight lock is carried by the holders that work (active
 * and behind no lock) or sit between statements, at any remove (pg_blocking_pids), and by none where every holder is
 * idle in a transaction or the holders wait on each other; a backend waiting on a checkpoint (CREATE DATABASE's
 * FILE_COPY) is carried by the checkpointer, and one waiting on I/O by the server's I/O workers (io_method=worker),
 * which every backend of the server shares, so they are no tree's own work. A carrier's CPU moves the work its wait is
 * part of and spends none of its budget (runner/work.ts Effort carried). A server no monitor of the process asks
 * carries nothing: a window its backend spends wholly waiting on I/O there reads as a stall.
 */

const { readFileSync, readdirSync, readlinkSync, spawn } = unwatched

const { Socket } = process.getBuiltinModule("node:net")

/**
 * How many files, directories and links the guards' readings of their works have read in this process so far, this
 * module's and runner/work.ts's (guardReadCounted): what a case's guard costs the process it observes, which
 * runner/case.test.ts holds to none for a case that runs to its end synchronously and to the same number for every case
 * that yields, its first refresh's walk of the process's descriptors (heldBy) among them, a read each.
 */
const readCount = (() => {
	let reads = 0
	return {
		read: () => {
			reads += 1
		},
		now: () => reads
	}
})()

/** One read of a guard's counted (readCount). */
export const guardReadCounted = (): void => {
	readCount.read()
}

/** How many reads the guards of this process have made so far (readCount). */
export const guardReads = (): number => readCount.now()

/**
 * @formatConstant proc(5): a socket's fd links to `socket:[<inode>]`; /proc/<pid>/stat holds the command in
 * parentheses, then, from the third field, the state, the parent's pid (the 4th) and the start time (the 22nd);
 * /proc/<pid>/cmdline holds the title a process set over its arguments, NUL-padded; /proc/net/tcp and tcp6 hold one
 * socket a line after a header, its local and remote `<hex address>:<hex port>` the 2nd and 3rd fields, its state the
 * 4th (`01` established, `0A` listening, `02` a connect sent), its owner's uid the 8th and its inode the 10th (0 for a
 * connection no process accepted yet). ss(8) -x -H -n prints a Unix socket a line: its kind, its state (`ESTAB` for a
 * connected one), its queues, then its address and inode, and its peer's address and inode (0 for none, or for a peer
 * no process accepted yet). PostgreSQL's Unix socket is `<dir>/.s.PGSQL.<port>`, and its
 * parallel worker's title ends `parallel worker for PID <leader>` (access/transam/parallel.c).
 */
const FORMAT = {
	socketPrefix: "socket:[",
	socketSuffix: "]",
	postgres: "postgres",
	established: "01",
	connecting: "02",
	listening: "0A",
	unaccepted: "0",
	tcpLocal: 1,
	tcpRemote: 2,
	tcpState: 3,
	tcpUid: 7,
	tcpInode: 9,
	ssState: 1,
	ssQueued: 2,
	ssConnected: "ESTAB",
	ssListening: "LISTEN",
	ssAddress: 4,
	ssInode: 5,
	ssPeerInode: 7,
	noPeer: "0",
	pgSocket: regex("/\\.s\\.PGSQL\\.[0-9]+$"),
	parallelWorker: regex("parallel worker for PID ([0-9]+)$")
} as const

/** A file's text, none when it cannot be read. */
const textOf = (path: string): Option.Option<string> => {
	guardReadCounted()
	return Result.getSuccess(Result.try(() => readFileSync(path, "utf8")))
}

/** A directory's entries, none when it cannot be read. */
const entriesOf = (path: string): ReadonlyArray<string> => {
	guardReadCounted()
	return Option.getOrElse(Result.getSuccess(Result.try(() => readdirSync(path))), () => [])
}

/** The link a path names, none when it cannot be read. */
const linkOf = (path: string): Option.Option<string> => {
	guardReadCounted()
	return Result.getSuccess(Result.try(() => readlinkSync(path)))
}

/** The inode of the socket an fd's link names (`socket:[<inode>]`), none for an fd of anything else. */
export const socketOf = (link: string): Option.Option<string> =>
	Str.startsWith(FORMAT.socketPrefix)(link) && Str.endsWith(FORMAT.socketSuffix)(link)
		? Option.some(Str.slice(FORMAT.socketPrefix.length, -FORMAT.socketSuffix.length)(link))
		: Option.none()

/** The inodes of the sockets a process holds. */
const socketsAt = (root: string, pid: string): ReadonlyArray<string> =>
	Arr.flatMap(entriesOf(`${root}/${pid}/fd`), (fd) =>
		Option.toArray(Option.flatMap(linkOf(`${root}/${pid}/fd/${fd}`), socketOf))
	)

/** A process's command, parent and start, none for a process gone. */
const commandAt = (
	root: string,
	pid: string
): Option.Option<Readonly<{ command: string; parent: string; started: string }>> =>
	Option.flatMap(textOf(`${root}/${pid}/stat`), (stat) =>
		Option.map(
			Option.all([Str.indexOf("(")(stat), Str.lastIndexOf(")")(stat)]),
			([opening, closing]) => {
				const fields = Str.split(" ")(Str.trim(Str.slice(closing + 1)(stat)))
				return {
					command: Str.slice(opening + 1, closing)(stat),
					parent: fields[1] ?? "",
					started: fields[19] ?? ""
				}
			}
		)
	)

/** The leader a process's title names it a parallel worker for, none for any other process. */
const leaderAt = (root: string, pid: string): Option.Option<string> =>
	Option.flatMap(textOf(`${root}/${pid}/cmdline`), (cmdline) =>
		Option.flatMap(
			Str.match(FORMAT.parallelWorker)(Str.trim(Str.replaceAll("\0", " ")(cmdline))),
			(match) => Option.fromUndefinedOr(match[1])
		)
	)

/** The children of a process, every thread's. */
const childrenAt = (root: string, pid: string): ReadonlyArray<string> =>
	Arr.flatMap(entriesOf(`${root}/${pid}/task`), (thread) =>
		Option.match(textOf(`${root}/${pid}/task/${thread}/children`), {
			onNone: () => [],
			onSome: (text) => Arr.filter(Str.split(" ")(Str.trim(text)), Str.isNonEmpty)
		})
	)

/** A TCP socket of this process's network: its inode, its state, its two ends and its owner's uid. */
export type TcpSocket = Readonly<{
	inode: string
	state: string
	local: string
	remote: string
	uid: string
}>

/** The files of this process's network's TCP sockets, IPv4's and IPv6's, under the /proc at `root`. */
export const tcpTablesAt = (root: string): ReadonlyArray<string> => [
	`${root}/self/net/tcp`,
	`${root}/self/net/tcp6`
]

/** The TCP sockets a table of /proc/net/tcp's form holds (`text`), every state's. */
export const tcpSocketsOf = (text: string): ReadonlyArray<TcpSocket> =>
	Arr.flatMap(Arr.drop(Str.split("\n")(text), 1), (line) => {
		const fields = Arr.filter(Str.split(" ")(Str.trim(line)), Str.isNonEmpty)
		const inode = fields[FORMAT.tcpInode]
		const state = fields[FORMAT.tcpState]
		const local = fields[FORMAT.tcpLocal]
		const remote = fields[FORMAT.tcpRemote]
		const uid = fields[FORMAT.tcpUid]
		return inode !== undefined &&
			state !== undefined &&
			local !== undefined &&
			remote !== undefined &&
			uid !== undefined
			? [{ inode, state, local, remote, uid }]
			: []
	})

/** A TCP socket's state as /proc/net/tcp states a listener's. */
export const LISTENING = FORMAT.listening

/** The TCP sockets of this process's network, every state's. */
const tcpSocketsAt = (root: string): ReadonlyArray<TcpSocket> =>
	Arr.flatMap(tcpTablesAt(root), (path) =>
		Option.match(textOf(path), { onNone: () => [], onSome: tcpSocketsOf })
	)

/**
 * A Unix socket of the kernel's table: whether it is connected, its own address and its peer's inode (FORMAT.noPeer for
 * none, or for a peer no process accepted yet).
 */
export type UnixSocket = Readonly<{ connected: boolean; address: string; peer: string }>

/**
 * The Unix sockets of the kernel's table a reading answers: each by inode, none for an inode it does not hold; and
 * whether some PostgreSQL socket listening in it holds a connection no postmaster accepted yet (`accepting`, its Recv-Q,
 * the length of its accept queue, past none), the one way a connected socket's peer is stated as none and is still to
 * come (clientOf).
 */
export type UnixLookup = Readonly<{
	get: (inode: string) => UnixSocket | undefined
	accepting: boolean
}>

/** A Unix table of `sockets` (a synthetic machine's), its PostgreSQL listeners' queues empty or not as `accepting`. */
export const unixTableOf = (
	sockets: ReadonlyArray<readonly [string, UnixSocket]>,
	accepting: boolean
): UnixLookup => {
	const byInode = new Map(sockets)
	return { get: (inode) => byInode.get(inode), accepting }
}

/** A line of the helper's table (`ss -x -H -n`, then `ss -x -l -H -n`) as a Unix socket, and its inode; none for a line of fewer fields. */
const unixLineOf = (line: string): Option.Option<readonly [string, UnixSocket]> => {
	const fields = Arr.filter(Str.split(" ")(Str.trim(line)), Str.isNonEmpty)
	const state = fields[FORMAT.ssState]
	const address = fields[FORMAT.ssAddress]
	const inode = fields[FORMAT.ssInode]
	const peer = fields[FORMAT.ssPeerInode]
	return state !== undefined && address !== undefined && inode !== undefined && peer !== undefined
		? Option.some([inode, { connected: state === FORMAT.ssConnected, address, peer }] as const)
		: Option.none()
}

/**
 * The Unix sockets of the helper's table, the connected ones (`ss -x -H -n`) and the listening ones (`ss -x -l -H -n`,
 * each listener's Recv-Q its accept queue's length), read for the inodes a scan asks of it alone: each found by its text in the
 * table and its line parsed, the table never parsed whole. A reading asks one or two of thousands (the machine's whole
 * table, about 3,000 sockets and 400 KB on cassowary), and a parse of every line made garbage whose collection ran on
 * the main thread outside every observed bracket, read as the case's own CPU: an idle case's guard re-reading the
 * table for a socket whose peer had closed spent about 2.5 ms of the case's a reading (work.test.ts
 * aGuardsReadingsAreNoneOfItsWork, 8.4% of its readings at toolchain 24abe284, TOOLCHAIN2's bisection, 2026-11-30).
 */
/** The text every PostgreSQL socket's address holds (FORMAT.pgSocket). */
const PG_SOCKET_TEXT = "/.s.PGSQL."

/** The lines of `table` that hold `word`, each found by its text, the table never split whole. */
const linesHolding = (table: string, word: string): ReadonlyArray<string> => {
	const lines: Array<string> = []
	let from = 0
	for (;;) {
		const at = Str.indexOf(word)(Str.slice(from)(table))
		if (Option.isNone(at)) {
			return lines
		}
		const middle = from + at.value
		const start = Option.match(Str.lastIndexOf("\n")(Str.slice(0, middle)(table)), {
			onNone: () => 0,
			onSome: (newline) => newline + 1
		})
		const end = Option.match(Str.indexOf("\n")(Str.slice(middle)(table)), {
			onNone: () => table.length,
			onSome: (newline) => middle + newline
		})
		lines.push(Str.slice(start, end)(table))
		from = end
	}
}

const unixLookupOf = (table: string): UnixLookup => ({
	get accepting() {
		return Arr.some(linesHolding(table, PG_SOCKET_TEXT), (line) => {
			const fields = Arr.filter(Str.split(" ")(Str.trim(line)), Str.isNonEmpty)
			return (
				fields[FORMAT.ssState] === FORMAT.ssListening &&
				Option.exists(Option.fromNullishOr(fields[FORMAT.ssQueued]), (queued) => Number(queued) > 0)
			)
		})
	},
	get: (inode) => {
		for (const line of linesHolding(table, ` ${inode} `)) {
			const found = unixLineOf(line)
			if (Option.isSome(found) && found.value[0] === inode) {
				return found.value[1]
			}
		}
		return undefined
	}
})

/**
 * What a socket the tree holds is, for its life: a client of a server, whose `peer` socket a backend holds once the
 * postmaster forks it, or foreign, no server's.
 */
export type Client = Readonly<{ kind: "server"; peer: string }> | Readonly<{ kind: "foreign" }>

/** The kernel's socket tables as one reading read them. */
export type SocketTables = Readonly<{
	unix: UnixLookup
	tcp: ReadonlyArray<TcpSocket>
}>

/** A TCP end's port, `<hex address>:<hex port>`'s last field. */
export const portOf = (end: string): string =>
	Option.getOrElse(Arr.last(Str.split(":")(end)), () => "")

/**
 * The servers as one scan of the tables sees them: the ports a postmaster listens on (`ports`, hex, a LISTEN socket a
 * postmaster holds) and those LISTEN sockets (`listening`, by inode), and whether a postmaster itself holds a socket
 * (`holds`), which it does between its accept and its fork.
 */
type Servers = Readonly<{
	ports: ReadonlySet<string>
	listening: ReadonlyArray<string>
	holds: (inode: string) => boolean
}>

/**
 * Whether the socket `inode` is stated as connected to no peer while no PostgreSQL socket's accept queue holds a
 * connection (UnixLookup accepting): its peer closed, or accepted between the table's two dumps (`ss -x`, then
 * `ss -x -l`), so the next reading states it with its peer. A socket so stated at two readings in a row is foreign
 * (scanned): its peer has closed.
 */
const peerClosedIn = (inode: string, tables: SocketTables): boolean =>
	Option.exists(
		Option.fromNullishOr(tables.unix.get(inode)),
		(unix) => unix.connected && unix.peer === FORMAT.noPeer
	) && !tables.unix.accepting

/**
 * What the socket `inode` is (Client), by the tables and the servers: none where it cannot be told yet (a connect to a
 * server's port not established, a server's peer no process accepted yet, a Unix or TCP one, or one a postmaster holds
 * between its accept and its fork, or a connected Unix one whose peer is stated as none), so a later reading classifies
 * it; a Unix one whose peer has closed is stated so too, and is foreign once two readings in a row state it so with no
 * PostgreSQL accept queue holding a connection (peerClosedIn, scanned): a worker's standard input, whose pool wrote it
 * its resolutions and closed it, read again at every reading of every guard of the worker's life, the machine's whole
 * table each time (work.test.ts aGuardsReadingsAreNoneOfItsWork, about 2.5 ms
 * of a case's CPU a reading at toolchain 24abe284, TOOLCHAIN2's bisection, 2026-11-30). A TCP socket to no server's port is foreign whatever holds its
 * peer, so a connection to another kind of server (a test's own HTTP server, a cache) is classified once and never
 * reads the tables again.
 */
const clientOf = (inode: string, tables: SocketTables, servers: Servers): Option.Option<Client> => {
	const foreign: Option.Option<Client> = Option.some({ kind: "foreign" })
	const unix = tables.unix.get(inode)
	if (unix !== undefined) {
		if (unix.connected && unix.peer === FORMAT.noPeer) {
			return Option.none()
		}
		const peer = unix.peer === FORMAT.noPeer ? undefined : tables.unix.get(unix.peer)
		return peer !== undefined && FORMAT.pgSocket.test(peer.address)
			? Option.some({ kind: "server", peer: unix.peer })
			: foreign
	}
	const tcp = Arr.findFirst(tables.tcp, (socket) => socket.inode === inode)
	if (Option.isNone(tcp) || !servers.ports.has(portOf(tcp.value.remote))) {
		return foreign
	}
	const own = tcp.value
	if (own.state === FORMAT.connecting) {
		return Option.none()
	}
	if (own.state !== FORMAT.established) {
		return foreign
	}
	return Option.match(
		Arr.findFirst(
			tables.tcp,
			(socket) =>
				socket.state === FORMAT.established &&
				socket.local === own.remote &&
				socket.remote === own.local
		),
		{
			onNone: () => foreign,
			onSome: (peer): Option.Option<Client> =>
				peer.inode === FORMAT.unaccepted || servers.holds(peer.inode)
					? Option.none()
					: Option.some({ kind: "server", peer: peer.inode })
		}
	)
}

/** The servers as `ledger`'s postmasters and `tables` show them (Servers). */
const serversOf = (ledger: BackendLedger, tables: SocketTables): Servers => {
	const held = new Set(
		Arr.flatMap(ledger.postmasters, (postmaster) => socketsAt(ledger.root, postmaster))
	)
	return {
		ports: new Set(
			Arr.flatMap(tables.tcp, (socket) =>
				socket.state === FORMAT.listening && held.has(socket.inode) ? [portOf(socket.local)] : []
			)
		),
		listening: Arr.flatMap(tables.tcp, (socket) =>
			socket.state === FORMAT.listening && held.has(socket.inode) ? [socket.inode] : []
		),
		holds: (peer) => held.has(peer)
	}
}

/**
 * The listening TCP sockets of `tables` that the TCP sockets `inodes` among them connect to, by port: the servers a
 * scan must tell apart, postmasters' or another server's.
 */
const listenersOf = (
	tables: SocketTables,
	inodes: ReadonlyArray<string>
): ReadonlyArray<string> => {
	const ports = new Set(
		Arr.flatMap(tables.tcp, (socket) =>
			Arr.contains(inodes, socket.inode) ? [portOf(socket.remote)] : []
		)
	)
	return Arr.flatMap(tables.tcp, (socket) =>
		socket.state === FORMAT.listening && ports.has(portOf(socket.local)) ? [socket.inode] : []
	)
}

/**
 * The servers a scan classifies `unclassified` by (serversOf), the machine's postmasters walked again (postmastersAt)
 * only where one of their TCP sockets connects to a listener no postmaster the ledger knows holds and no walk found
 * another server's (BackendLedger foreignListeners), so a new cluster is found at the first connection to it and a
 * connection to a known one, or to another kind of server already walked for, walks nothing: a walk reads every
 * process's stat, 66 ms of CPU over cassowary's 2,558 processes, and the pool's parent walked the machine at each scan
 * that met a TCP socket, every connection a case opened to its cluster (lane T-PARENT, 2026-12-01). The listeners no
 * longer listening are let go.
 */
const serversAfter = (
	ledger: BackendLedger,
	tables: SocketTables,
	unclassified: ReadonlyArray<string>
): Servers => {
	const listeners = listenersOf(tables, unclassified)
	const known = serversOf(ledger, tables)
	const unknown = Arr.filter(
		listeners,
		(listener) => !Arr.contains(known.listening, listener) && !ledger.foreignListeners.has(listener)
	)
	if (!Arr.isReadonlyArrayNonEmpty(unknown)) {
		return known
	}
	ledger.postmasters = postmastersAt(ledger.root)
	const servers = serversOf(ledger, tables)
	const listening = new Set(
		Arr.flatMap(tables.tcp, (socket) => (socket.state === FORMAT.listening ? [socket.inode] : []))
	)
	for (const listener of ledger.foreignListeners) {
		if (!listening.has(listener)) {
			ledger.foreignListeners.delete(listener)
		}
	}
	for (const listener of unknown) {
		if (!Arr.contains(servers.listening, listener)) {
			ledger.foreignListeners.add(listener)
		}
	}
	return servers
}

/**
 * `read`'s value, the CPU the main thread spent on it counted as the process's observing (observedCpu), which no
 * case spends: the socket tables' parse and a walk of the servers' children read no case's work, and counted as a
 * case's they read as its progress (a stall never whole) and spent its budget. Kept by the process itself, whether or
 * not a watchdog runs in it, so a guard outside a watched case subtracts it too.
 */
const observed = <A>(ledger: BackendLedger, read: () => A): A => {
	const before = threadUsageNow()
	const value = read()
	ledger.observed = cpuPlus(ledger.observed, cpuMinus(threadUsageNow(), before))
	return value
}

/** The CPU (ms, both ways: cpu.ts Cpu) this process has spent reading the backends around it (observed): no case's. */
export const observedCpu = (): Cpu => ledgerOf().observed

/** A backend: its pid, its start (so a pid used again is another), and its postmaster. */
export type Backend = Readonly<{ pid: string; started: string; postmaster: string }>

/** What a backend's server says its wait is carried by: the pids whose CPU moves it. */
export type Carriers = (
	backends: ReadonlyArray<string>
) => Promise<ReadonlyMap<string, ReadonlyArray<string>>>

/**
 * A process's view of the backends around it, kept between readings: the /proc it reads, the helper that reads the Unix
 * socket table, the postmasters found, each socket a tree held classified (Client, by inode), the sockets each tree
 * held at its last scan (by its root), the TCP listeners a walk of the machine found no postmaster holds, each backend's socket
 * by inode, each parallel worker by its leader, the servers' children read, the servers it may ask (by postmaster pid,
 * each one's registrations stacked), and the carriers each backend's server last named.
 */
export type BackendLedger = {
	readonly root: string
	helper: Option.Option<Helper>
	postmasters: ReadonlyArray<string>
	clients: Map<string, Client>
	peerless: Set<string>
	holding: Map<string, ReadonlySet<string>>
	foreignListeners: Set<string>
	served: Map<string, Backend>
	workers: Map<string, Readonly<{ worker: Backend; leader: string }>>
	known: Map<string, string>
	servers: Map<string, ReadonlyArray<Carriers>>
	carried: ReadonlyMap<string, ReadonlyArray<string>>
	observers: Set<string>
	observed: Cpu
	scans: number
}

/** A ledger of nothing yet over the /proc at `root`. */
export const ledgerAt = (root: string): BackendLedger => ({
	root,
	helper: Option.none(),
	postmasters: [],
	clients: new Map(),
	peerless: new Set(),
	holding: new Map(),
	foreignListeners: new Set(),
	served: new Map(),
	workers: new Map(),
	known: new Map(),
	servers: new Map(),
	carried: new Map(),
	observers: new Set(),
	observed: noCpu,
	scans: 0
})

declare global {
	var bjornpagenTestingBackends: BackendLedger | undefined
}

/** The process's own ledger, over the machine's /proc. */
const ledgerOf = (): BackendLedger => {
	globalThis.bjornpagenTestingBackends ??= ledgerAt("/proc")
	return globalThis.bjornpagenTestingBackends
}

/** The processes no work counts: the helper that reads the socket table for this process. */
export const observerPids = (): ReadonlySet<string> =>
	new Set(Option.toArray(Option.map(ledgerOf().helper, (helper) => helper.pid)))

/**
 * A server this process may ask what its backends wait on, by the socket it listens on: its postmaster's pid is the
 * first line of the socket's lock file (`<dir>/.s.PGSQL.<port>.lock`, PostgreSQL's), none where it cannot be read. One
 * server's registrations stack, each its registrant's until it lets it go (serverLetGo), and a guard asks the newest
 * still held: a case's own cluster layer registers the member its worker's layer registered too, and its close leaves
 * the worker's registration standing. Gives the postmaster it registered.
 */
export const registerServerAt = (
	socket: string,
	port: number,
	carriers: Carriers
): Option.Option<string> =>
	Option.map(
		Option.flatMap(textOf(`${socket}/.s.PGSQL.${String(port)}.lock`), (text) =>
			Arr.head(Str.split("\n")(Str.trim(text)))
		),
		(line) => {
			const postmaster = Str.trim(line)
			const servers = ledgerOf().servers
			servers.set(postmaster, [...(servers.get(postmaster) ?? []), carriers])
			return postmaster
		}
	)

/** What a guard asks `postmaster`'s server through: its newest registration `ledger` still holds, none where none is. */
const newestOf = (ledger: BackendLedger, postmaster: string): Option.Option<Carriers> =>
	Option.flatMap(Option.fromUndefinedOr(ledger.servers.get(postmaster)), Arr.last)

/** What a guard of this process asks `postmaster`'s server through (newestOf). */
export const carriersAt = (postmaster: string): Option.Option<Carriers> =>
	newestOf(ledgerOf(), postmaster)

/** The registration of `postmaster` with `carriers` let go (registerServerAt), every other registration of it left. */
export const serverLetGo = (postmaster: Option.Option<string>, carriers: Carriers): void => {
	Option.map(postmaster, (registered) => {
		const servers = ledgerOf().servers
		const left = Arr.filter(servers.get(registered) ?? [], (held) => held !== carriers)
		if (Arr.isReadonlyArrayNonEmpty(left)) {
			servers.set(registered, left)
		} else {
			servers.delete(registered)
		}
	})
}

/** A backend no work counts: the one a monitor of this process asks its server through (pg/session.ts monitorOf). */
export const observeBackend = (pid: string): void => {
	ledgerOf().observers.add(pid)
}

/** The postmasters of the machine: the processes named postgres whose parent is not. */
const postmastersAt = (root: string): ReadonlyArray<string> =>
	Arr.filter(
		Arr.filter(
			entriesOf(root),
			(entry) => Str.isNonEmpty(entry) && Number.isInteger(Number(entry))
		),
		(pid) =>
			Option.exists(
				commandAt(root, pid),
				(process) =>
					process.command === FORMAT.postgres &&
					!Option.exists(
						commandAt(root, process.parent),
						(parent) => parent.command === FORMAT.postgres
					)
			)
	)

/**
 * The children of `postmasters` not read yet, each read once: its sockets into the ledger's backends, its title into
 * its parallel workers; their children gone are let go, and every other postmaster's left as the ledger holds them. A
 * reading asks only the postmasters serving its tree (scanned), so a guard reads the children of the servers its work
 * is a client of, not of every server on the machine: the pool's watch of a worker read every postmaster the machine
 * ran at each phase of each unit, each child's stat, which held the parent at about 1.65 ms of CPU a case over
 * grizzle's suite (lane T-PARENT, 2026-12-01, census/perf.md T4).
 */
const readServed = (ledger: BackendLedger, postmasters: ReadonlySet<string>): void => {
	const live = new Set<string>()
	for (const postmaster of postmasters) {
		for (const child of childrenAt(ledger.root, postmaster)) {
			Option.map(commandAt(ledger.root, child), (process) => {
				const key = `${child}@${process.started}`
				live.add(key)
				if (ledger.known.has(key)) {
					return
				}
				ledger.known.set(key, postmaster)
				const backend = { pid: child, started: process.started, postmaster }
				for (const inode of socketsAt(ledger.root, child)) {
					ledger.served.set(inode, backend)
				}
				Option.map(leaderAt(ledger.root, child), (leader) =>
					ledger.workers.set(key, { worker: backend, leader })
				)
			})
		}
	}
	for (const [key, postmaster] of ledger.known) {
		if (postmasters.has(postmaster) && !live.has(key)) {
			ledger.known.delete(key)
			ledger.workers.delete(key)
		}
	}
	for (const [inode, backend] of ledger.served) {
		if (postmasters.has(backend.postmaster) && !live.has(`${backend.pid}@${backend.started}`)) {
			ledger.served.delete(inode)
		}
	}
}

/**
 * The sockets `pid`'s process holds, in the ledger's /proc: this process's own, where the ledger reads the machine's and
 * the guard knows every socket it connected (runner/observe.ts guardSockets), as the guard registered them, work bounded
 * by its open connections; any other process's, and this one's where the guard does not know them all, by its
 * descriptors (socketsAt), a link read a descriptor.
 */
const socketsOf = (ledger: BackendLedger, pid: string): ReadonlyArray<string> => {
	const own: OwnSockets =
		pid === "self" && ledger.root === "/proc" ? guardSockets() : { kind: "unregistered" }
	return own.kind === "registered" ? Arr.fromIterable(own.inodes) : socketsAt(ledger.root, pid)
}

/** The sockets the processes of `pids` hold (socketsOf). */
const heldBy = (ledger: BackendLedger, pids: ReadonlyArray<string>): ReadonlySet<string> =>
	new Set(Arr.flatMap(pids, (pid) => socketsOf(ledger, pid)))

/**
 * The ledger brought up to the sockets the tree `owner` roots holds, its processes `pids`: a socket the tree held at its
 * last scan and holds no longer let go; the socket tables read, by `tables`, only where a
 * held socket is not classified yet, each such socket classified (clientOf), none where the tables could not be read;
 * and where a held socket is a server's client, the children of the servers its clients' backends serve from read
 * again (readServed), the machine's postmasters too where its peer is no backend's yet, so a backend forked since and a
 * parallel worker started since are found. One ledger serves every tree a process watches (the pool's, a tree a
 * worker), so a socket is let go by the tree that held it: a scan that let go every socket its own tree did not hold
 * let go the other workers' sockets, and each worker's next scan read the machine's socket tables again to classify
 * its own, its standard input's closed peer never two readings in a row its own (lane T-PARENT, 2026-12-01: on 16
 * workers the pool's parent spent about a third of its CPU in the tables).
 */
export const scanned = (
	ledger: BackendLedger,
	owner: string,
	pids: ReadonlyArray<string>,
	tables: Effect.Effect<Option.Option<SocketTables>>
): Effect.Effect<void> =>
	Effect.gen(function* () {
		const held = observed(ledger, () => heldBy(ledger, pids))
		const before = ledger.holding.get(owner) ?? new Set<string>()
		ledger.holding.set(owner, held)
		for (const inode of before) {
			if (!held.has(inode)) {
				ledger.clients.delete(inode)
				ledger.peerless.delete(inode)
			}
		}
		const unclassified = Arr.filter(Arr.fromIterable(held), (inode) => !ledger.clients.has(inode))
		if (Arr.isReadonlyArrayNonEmpty(unclassified)) {
			ledger.scans += 1
			const reading = yield* tables

			observed(ledger, () =>
				Option.map(reading, (read) => {
					const servers = serversAfter(ledger, read, unclassified)
					for (const inode of unclassified) {
						Option.match(clientOf(inode, read, servers), {
							onSome: (client) => {
								ledger.clients.set(inode, client)
								ledger.peerless.delete(inode)
							},
							onNone: () => {
								if (!peerClosedIn(inode, read)) {
									ledger.peerless.delete(inode)
								} else if (ledger.peerless.has(inode)) {
									ledger.clients.set(inode, { kind: "foreign" })
									ledger.peerless.delete(inode)
								} else {
									ledger.peerless.add(inode)
								}
							}
						})
					}
				})
			)
		}
		observed(ledger, () => {
			const peers = Arr.flatMap(Arr.fromIterable(held), (inode) => {
				const client = ledger.clients.get(inode)
				return client?.kind === "server" ? [client.peer] : []
			})
			if (Arr.isReadonlyArrayNonEmpty(peers)) {
				readServed(ledger, servingOf(ledger, peers))
				if (Arr.some(peers, (peer) => !ledger.served.has(peer))) {
					readServed(ledger, new Set(ledger.postmasters))
				}
				if (Arr.some(peers, (peer) => !ledger.served.has(peer))) {
					ledger.postmasters = postmastersAt(ledger.root)
					readServed(ledger, new Set(ledger.postmasters))
				}
			}
		})
	})

/** The postmasters whose backends hold `peers`, as the ledger last read their children: the servers a tree is a client of. */
const servingOf = (ledger: BackendLedger, peers: ReadonlyArray<string>): ReadonlySet<string> =>
	new Set(
		Arr.flatMap(peers, (peer) =>
			Option.toArray(
				Option.map(Option.fromUndefinedOr(ledger.served.get(peer)), (backend) => backend.postmaster)
			)
		)
	)

/** A backend's key as a leader of parallel workers: its server's postmaster and its pid. */
const leaderKey = (postmaster: string, pid: string): string => `${postmaster}:${pid}`

/**
 * The backends `pids` are clients of, as the ledger last classified their sockets and read the servers' children: each
 * backend holding the peer of a socket a process of the tree holds, and each parallel worker such a backend leads.
 */
export const backendsIn = (
	ledger: BackendLedger,
	pids: ReadonlyArray<string>
): ReadonlyArray<Backend> => {
	const leaders = Arr.dedupeWith(
		Arr.flatMap(Arr.fromIterable(heldBy(ledger, pids)), (inode): ReadonlyArray<Backend> => {
			const client = ledger.clients.get(inode)
			return client?.kind === "server"
				? Option.toArray(Option.fromUndefinedOr(ledger.served.get(client.peer)))
				: []
		}),
		(one: Backend, other: Backend) => one.pid === other.pid && one.started === other.started
	)
	const leading = new Set(Arr.map(leaders, (backend) => leaderKey(backend.postmaster, backend.pid)))
	const workers = Arr.flatMap(Arr.fromIterable(ledger.workers.values()), ({ worker, leader }) =>
		leading.has(leaderKey(worker.postmaster, leader)) ? [worker] : []
	)
	return Arr.filter([...leaders, ...workers], (backend) => !ledger.observers.has(backend.pid))
}

/** The backends `pids` are clients of (backendsIn), by the process's own ledger. */
export const backendsOf = (pids: ReadonlyArray<string>): ReadonlyArray<Backend> =>
	backendsIn(ledgerOf(), pids)

/** The pids whose CPU carries `backend`'s wait, as its server last said; none where it waits on nothing or was not asked. */
export const carriersOf = (backend: Backend): ReadonlyArray<string> =>
	ledgerOf().carried.get(backend.pid) ?? []

/**
 * The readings of the Unix socket table one helper serves, as the guards of a process wait on them (askOf): a guard's
 * refresh asks for a table read after its ask, so a socket it holds is in it. At most one reading is out at once: an ask
 * with none out requests one; an ask while one is out waits on the next, which is requested as that one answers, for
 * every ask that came meanwhile at once. An ask cut short (its guard interrupted) is withdrawn, from the reading out or
 * the next, and a next no ask waits on any longer is never requested. So the helper reads the table only for an ask
 * that still waits, a guard is answered by the first reading requested after its ask or the one after it however many
 * guards came and went, and the process is held open (`hold`) exactly while an ask waits.
 *
 * Every ask was a reading of its own, a line written to the helper and an answer queued for it, and an interrupted ask
 * stayed queued: grizzle's pool interrupts a worker's watch at each phase, each watch having asked once as it began, so
 * the helper's queue grew faster than `ss -x` answered under load, no watch got past its first refresh, and the queue
 * held the process open past its summary until the helper had read the table once for every stale ask (lane TEARDOWN,
 * 2026-11-28: test/unit/lower/shapes, 30 properties on 15 workers, 1,193 asks, 1,103 of them waiting at the summary, the
 * process ending 240 s after it; REDS4's tests21, 241 properties, stopped by hand 8 minutes past its summary).
 */
export type TableReader<A> = Readonly<{
	/** Waits `asker` on the first reading requested after now, or the next once one is out; gives its withdrawal. */
	enter: (asker: (table: A) => void) => () => void
	/** The reading out answered, its table read by `read` only where some ask waits on it. */
	answered: (read: () => A) => void
	/** The helper gone: every ask answered with `none`, and every ask after it at once. */
	ended: () => void
}>

/**
 * What a TableReader drives, the helper's side: `request` asks it for one reading (a line on its standard input), and
 * `hold` keeps this process open while an ask waits (its standard output referenced) or lets it go.
 */
export type TablePort = Readonly<{ request: () => void; hold: (held: boolean) => void }>

/** The readings over `port` (TableReader), `none` the table an ask is answered with once the helper has ended. */
export const tableReaderOver = <A>(port: TablePort, none: A): TableReader<A> => {
	let out: Option.Option<Set<(table: A) => void>> = Option.none()
	let next = new Set<(table: A) => void>()
	let over = false
	const held = () => {
		port.hold(Option.exists(out, (askers) => askers.size > 0) || next.size > 0)
	}
	const requested = (askers: Set<(table: A) => void>) => {
		out = Option.some(askers)
		port.request()
	}
	return {
		enter: (asker) => {
			if (over) {
				asker(none)
				return () => undefined
			}
			Option.match(out, {
				onNone: () => requested(new Set([asker])),
				onSome: () => {
					next.add(asker)
				}
			})
			held()
			return () => {
				Option.map(out, (askers) => askers.delete(asker))
				next.delete(asker)
				held()
			}
		},
		answered: (read) => {
			const answering = Option.getOrElse(out, () => new Set<(table: A) => void>())
			out = Option.none()
			if (next.size > 0) {
				requested(next)
				next = new Set()
			}
			held()
			if (answering.size > 0) {
				const table = read()
				for (const asker of answering) {
					asker(table)
				}
			}
		},
		ended: () => {
			over = true
			const answering = [...Option.getOrElse(out, () => new Set<(table: A) => void>()), ...next]
			out = Option.none()
			next = new Set()
			held()
			for (const asker of answering) {
				asker(none)
			}
		}
	}
}

/** An ask of `reader` as a guard's refresh makes it: the table, its ask withdrawn if the guard is interrupted first. */
const askOf = <A>(reader: TableReader<A>): Effect.Effect<A> =>
	Effect.callback<A>((resume) => {
		const withdraw = reader.enter((table) => resume(Effect.succeed(table)))
		return Effect.sync(withdraw)
	})

/** The line the helper writes after each table it prints, its end. */
const END_OF_TABLE = "\n.\n"

/** The helper of a process (helperOf): its pid, and an ask of its readings, none where the helper could not read one. */
type Helper = Readonly<{ pid: string; ask: Effect.Effect<Option.Option<UnixLookup>> }>

/**
 * The helper that prints the Unix socket table when asked, started once for the process and never reaped (observerPids),
 * its readings a TableReader: a helper that ended (no `ss` on the machine, killed) answers every ask with no reading,
 * never a table of no socket, which would classify every socket it was asked for as foreign for its life, and the next
 * ask starts another, so no reading waits on a helper that is gone. The child, its standard input and its
 * standard output are unreferenced, the output referenced only while an ask waits (TablePort hold), so a process that
 * read its backends ends when its own work does, where the helper's pipes held every `toolchain-test run` and replay
 * open after its last verdict (the toolchain merge's gate, 2026-11-26: runner/reuse.test.ts aRunAnswersFromItsKeyAlone's
 * consumer runs held 90 minutes past their reports). Each table is parsed once, for every ask it answers. It ends as its
 * process does, its standard input closed.
 */
const helperOf = (ledger: BackendLedger): Helper =>
	Option.getOrElse(ledger.helper, () => {
		const child = spawn(
			"sh",
			["-c", "while read -r _; do ss -x -H -n; ss -x -l -H -n; echo .; done"],
			{
				stdio: ["pipe", "pipe", "ignore"]
			}
		)
		child.unref()
		unreferenced(child.stdin)
		unreferenced(child.stdout)
		const reader = tableReaderOver<Option.Option<UnixLookup>>(
			{
				request: () => {
					observed(ledger, () => child.stdin.write("\n"))
				},
				hold: (held) => (held ? referenced(child.stdout) : unreferenced(child.stdout))
			},
			Option.none()
		)
		const helper: Helper = { pid: String(child.pid ?? ""), ask: askOf(reader) }
		let chunks: Array<string> = []
		const ended = () => {
			if (Option.exists(ledger.helper, (current) => current === helper)) {
				ledger.helper = Option.none()
			}
			reader.ended()
		}
		child.on("exit", ended)
		child.on("error", ended)
		child.stdin.on("error", ended)
		const decoder = new (process.getBuiltinModule("node:string_decoder").StringDecoder)("utf8")
		child.stdout.on("data", (chunk: Buffer) => {
			const tables = observed(ledger, () => {
				const text = decoder.write(chunk)
				const tail = Str.slice(-(END_OF_TABLE.length - 1))(Arr.join(Arr.takeRight(chunks, 1), ""))
				chunks.push(text)
				if (!Str.includes(END_OF_TABLE)(`${tail}${text}`)) {
					return []
				}
				const parts = Str.split(END_OF_TABLE)(Arr.join(chunks, ""))
				chunks = [Arr.lastNonEmpty(parts)]
				return Arr.initNonEmpty(parts)
			})
			for (const table of tables) {
				reader.answered(() => Option.some(unixLookupOf(table)))
			}
		})
		ledger.helper = Option.some(helper)
		return helper
	})

/** A pipe of the helper's no longer holding this process open (net.Socket unref): every pipe of a child's stdio is one. */
const unreferenced = (pipe: unknown): void => {
	if (pipe instanceof Socket) {
		pipe.unref()
	}
}

/** A pipe of the helper's holding this process open again (net.Socket ref), while an ask waits on it. */
const referenced = (pipe: unknown): void => {
	if (pipe instanceof Socket) {
		pipe.ref()
	}
}

/**
 * The machine's socket tables, read for `ledger` once a reading needs them: the Unix table its helper prints, and this
 * network's TCP sockets; none where the helper read no table.
 */
const tablesOf = (ledger: BackendLedger): Effect.Effect<Option.Option<SocketTables>> =>
	Effect.suspend(() =>
		Effect.map(
			helperOf(ledger).ask,
			Option.map((unix) => observed(ledger, () => ({ unix, tcp: tcpSocketsAt(ledger.root) })))
		)
	)

/**
 * The ledger brought up to the sockets `pids` hold, the tree `owner` roots (scanned), and each of their backends asked
 * of its server (Carriers).
 */
const refreshed = (
	ledger: BackendLedger,
	owner: string,
	pids: () => ReadonlyArray<string>
): Effect.Effect<void> =>
	Effect.gen(function* () {
		const tree = observed(ledger, pids)
		yield* scanned(ledger, owner, tree, tablesOf(ledger))
		const backends = observed(ledger, () => backendsIn(ledger, tree))
		const answers = yield* Effect.forEach(
			Rec.toEntries(Arr.groupBy(backends, (backend) => backend.postmaster)),
			([postmaster, served]) =>
				Option.match(newestOf(ledger, postmaster), {
					onNone: () => Effect.succeed(new Map<string, ReadonlyArray<string>>()),
					onSome: (ask) =>
						Effect.orElseSucceed(
							Effect.tryPromise({
								try: () => ask(Arr.map(served, (backend) => backend.pid)),
								catch: () => "unasked" as const
							}),
							(): ReadonlyMap<string, ReadonlyArray<string>> => new Map()
						)
				})
		)
		ledger.carried = new Map(Arr.flatMap(answers, (answer) => Arr.fromIterable(answer)))
	})

/**
 * The work's backends found again and each asked of its server, before a guard's reading, so the reading judges what
 * its tree's backends did up to it: the socket tables are read only for a socket the tree opened since (scanned), the
 * Unix table by the helper's next reading, shared with every guard waiting then (TableReader), or, the helper gone, with
 * nothing; each server is asked on its bounded monitor
 * (pg/session.ts monitorBoundMillis), and one that does not answer within its bound carries nothing, so no guard waits on
 * a server past that bound (trunk@toolchain at e8b7ecec, 2026-11-22: a guard waited 69 minutes on an unbounded connect
 * a busy member never answered, and judged nothing).
 */
export const refreshBackends = (
	owner: string,
	pids: () => ReadonlyArray<string>
): Effect.Effect<void> => Effect.suspend(() => refreshed(ledgerOf(), owner, pids))
