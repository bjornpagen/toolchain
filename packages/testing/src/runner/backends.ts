import { regex } from "arkregex"
import { Array as Arr, Effect, Option, Record as Rec, Result, String as Str } from "effect"
import { observedRead } from "#cpu.ts"
import { guardSockets, type OwnSockets, unwatched } from "#runner/observe.ts"

/**
 * The PostgreSQL backends a process tree is the client of, found by construction from the tree's own sockets, never by a
 * database's name: a backend is the tree's when the socket it serves is the peer of a socket a process of the tree holds
 * (/proc/<pid>/fd), so sibling cases on one database lend each other nothing, and a database the toolchain never opened
 * (a consumer's own pool, a copy made by CREATE DATABASE, a migration's connection) is found like any other.
 *
 * Each socket the tree holds is classified once for its life, by its inode, which sockfs never gives another socket while
 * one holds it (BackendLedger `clients`): a client of a backend, by the peer socket the backend holds, or foreign. A
 * reading lists the tree's sockets (its fd links) and reads the kernel's socket tables only when the tree holds a socket
 * not classified yet, so a case whose connections a pool opened before it reads no table at all (edullm's HANGFREE,
 * 2026-11-26: `ss -x` 14 ms and /proc/net/tcp 16 ms at load 400, ~11 min of CPU over a 40,960-case search if read at
 * each case):
 *
 * - A Unix-domain socket's peer is read off the kernel's socket table (`ss -x`, sock_diag, never `-p`), which a helper
 *   process reads for the process, started once and never reaped, so neither its CPU nor `ss`'s is any work's
 *   (observerPids). The kernel states a Unix socket's peer to sock_diag alone (not /proc/net/unix, not fdinfo), and
 *   Node opens no netlink socket, so a process of its own reads it; one that is the process's child and reaped (an
 *   `ss` spawned per reading) would put its CPU in the process's waited-for children (/proc/self/stat), which a worker
 *   counts as its case's (runner/usage.ts childrenCpuNow). The helper sleeps in read(2) between readings, and each
 *   reading is one walk of the table (`state connected state listening`), never one per state. A socket whose peer is bound to a PostgreSQL socket (`.s.PGSQL.<port>`, the path an accepted socket
 *   holds as its own address) is a server's client, held by its backend once the postmaster forks it; every other
 *   (a worker's channel to its pool, a listener, an unconnected socket) is foreign. A connected socket whose peer no
 *   process has accepted yet states its peer's inode as 0 (sock_diag reads a peer with no file yet, the connect's own
 *   socket waiting in the listener's queue, as none), so it is classified at a later reading, as a TCP peer not
 *   accepted yet is: classified then as foreign for its life, a session whose connect a reading met before the
 *   postmaster's accept had its backend read as no work of its tree's at all. A peer the postmaster itself holds,
 *   between its accept and its fork, is classified at a later reading too. A reading the helper could not make (the
 *   helper gone) classifies nothing, since a table it never read holds no socket.
 * - A TCP socket is a server's client where its remote port is one a postmaster listens on, and its peer is the socket
 *   of this process's network whose ends are its own swapped (/proc/net/tcp, tcp6, read by the helper beside the Unix
 *   table, less every connection that waits out its close, which no process holds: a machine whose tests each open a
 *   server of their own closes thousands a minute, 15,496 of 16,922 rows at 20 browser walks a second, 2026-12-28). A peer not accepted yet (inode
 *   0), or held by a postmaster itself between its accept and its fork, or a connect not established yet, is classified
 *   at a later reading; every socket to another port, or to a remote host, is foreign.
 * - A peer socket's owner is a child of a postmaster, its fds read once for each backend and kept while it lives, and
 *   found once, at the reading that tells the socket (servedFound). The postmasters read are the servers the tree's
 *   sockets reach, never the machine's: a Unix peer's by the lock file its listener's path holds
 *   (`<address>.lock`, the postmaster's pid its first line, PostgreSQL's), so a reading reads its own cluster's
 *   children and no other's; a TCP socket's by the machine's processes (postmastersOf), since a port names no file, and
 *   those once for each listener (BackendLedger `listeners`), never for one a process of the tree itself holds that is no
 *   PostgreSQL's: a case's own HTTP server, new at each case, is told by the tree. A
 *   client whose peer no backend this process can read holds (another user's server, a listener of another kind at a
 *   PostgreSQL socket's path), or whose backend has ended since, is foreign from then on, so no later reading reads the
 *   servers' children for it. Each reading of a tree holding one read the servers' children again and, its peer no
 *   backend's, every process of the machine, so a worker one of whose earlier properties left such a client open read
 *   hundreds of files at each yielding case (lane N-TC-RUNNER's run of the package, 2026-12-09: 14,935 over 16 cases in
 *   runner/case.test.ts aCaseReadsNoneOfItsDescriptors, the count following the machine). A Unix client's first
 *   reading read every process of the machine too (~7,300 files and ~105 ms of CPU at 6,173 processes, load 800,
 *   2026-12-11), and kept every postmaster it found, ~100, whose children every later reading of a served client then
 *   read (lane CONTENTION).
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
 * runner/case.test.ts holds to none for a case that runs to its end synchronously, to none for one that yields in a
 * quiet process and ends within its guard's turns (live.ts guardedSince), and to the same number for every case its
 * guard reads, its first refresh's walk of the process's descriptors (heldBy) among them, a read each.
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
 * no process accepted yet). PostgreSQL's Unix socket is `<dir>/.s.PGSQL.<port>`, the postmaster's pid the first line
 * of the lock file beside it (`<dir>/.s.PGSQL.<port>.lock`), and its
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
	return Result.try(() => readdirSync(path)).pipe(
		Result.getSuccess,
		Option.getOrElse(() => [])
	)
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
		linkOf(`${root}/${pid}/fd/${fd}`).pipe(Option.flatMap(socketOf), Option.toArray)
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
type TcpSocket = Readonly<{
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
	Arr.flatMap(Arr.drop(Str.split("\n")(text), 1), (line) => Option.toArray(tcpLineOf(line)))

/** A line of /proc/net/tcp's form as a TCP socket, none for a line of fewer fields. */
const tcpLineOf = (line: string): Option.Option<TcpSocket> => {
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
		? Option.some({ inode, state, local, remote, uid })
		: Option.none()
}

/** A TCP socket's state as /proc/net/tcp states a listener's. */
export const LISTENING = FORMAT.listening

/**
 * The TCP sockets of the helper's table a reading answers (TCP_TABLE): each by inode and each by its two ends, none for
 * one it does not hold; and the listeners at a port (hex, as portOf gives it).
 */
type TcpLookup = Readonly<{
	get: (inode: string) => Option.Option<TcpSocket>
	between: (local: string, remote: string) => Option.Option<TcpSocket>
	listeningAt: (port: string) => ReadonlyArray<TcpSocket>
}>

/** The TCP sockets of `table`'s lines that hold `word`, each found by its text (linesHolding). */
const tcpHolding = (table: string, word: string): ReadonlyArray<TcpSocket> =>
	Arr.flatMap(linesHolding(table, word), (line) => Option.toArray(tcpLineOf(line)))

/**
 * The TCP sockets of the lines of /proc/net/tcp's form `table` holds, read for the sockets a scan asks of it alone, as
 * the Unix table's are (unixLookupOf): every guard a reading answers asks its own few of the thousands, where each
 * parsed the whole table for itself, 9.7 s of a pool's main thread over 500 browser walks (2026-12-28).
 */
export const tcpLookupOf = (table: string): TcpLookup => ({
	get: (inode) =>
		Arr.findFirst(tcpHolding(table, ` ${inode} `), (socket) => socket.inode === inode),
	between: (local, remote) =>
		Arr.findFirst(
			tcpHolding(table, ` ${local} ${remote} `),
			(socket) => socket.local === local && socket.remote === remote
		),
	listeningAt: (port) =>
		Arr.filter(
			tcpHolding(table, `:${port} `),
			(socket) => socket.state === FORMAT.listening && portOf(socket.local) === port
		)
})

/**
 * A Unix socket of the kernel's table: whether it is connected, its own address and its peer's inode (FORMAT.noPeer for
 * none, or for a peer no process accepted yet).
 */
type UnixSocket = Readonly<{ connected: boolean; address: string; peer: string }>

/**
 * The Unix sockets of the kernel's table a reading answers: each by inode, none for an inode it does not hold; and
 * whether some PostgreSQL socket listening in it holds a connection no postmaster accepted yet (`accepting`, its Recv-Q,
 * the length of its accept queue, past none), the one way a connected socket's peer is stated as none and is still to
 * come (toldOf).
 */
type UnixLookup = Readonly<{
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

/** A line of the helper's table (`ss -x -H -n state connected state listening`) as a Unix socket, and its inode; none for a line of fewer fields. */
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
 * The Unix sockets of the helper's table, the connected ones and the listening ones (each listener's Recv-Q its accept
 * queue's length), read for the inodes a scan asks of it alone: each found by its text in the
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
 * What the tables tell of a socket the tree holds (toldOf): a client of a server, whose `peer` socket a backend holds
 * once the postmaster forks it, or foreign, no server's.
 */
type Told = Readonly<{ kind: "server"; peer: string }> | Readonly<{ kind: "foreign" }>

/**
 * What a socket the tree holds is, for its life (clientOf): a client of `backend`, the postmaster's child that holds
 * its peer; or foreign, no backend's this process can read: no server's, a server's whose peer no backend it can read
 * holds (another user's server, a listener of another kind at a PostgreSQL socket's path), or one whose backend has
 * ended (scanned).
 */
type Client = Readonly<{ kind: "served"; backend: Backend }> | Readonly<{ kind: "foreign" }>

/** The kernel's socket tables as one reading read them. */
export type SocketTables = Readonly<{
	unix: UnixLookup
	tcp: TcpLookup
}>

/** A TCP end's port, `<hex address>:<hex port>`'s last field. */
export const portOf = (end: string): string =>
	Option.getOrElse(Arr.last(Str.split(":")(end)), () => "")

/**
 * The servers as one scan of the tables sees them: whether a postmaster listens on a port (`listensAt`, hex, a LISTEN
 * socket a postmaster holds), and whether a postmaster itself holds a socket (`holds`), which it does between its accept
 * and its fork.
 */
type Servers = Readonly<{
	listensAt: (port: string) => boolean
	holds: (inode: string) => boolean
}>

/**
 * Whether the socket `inode` is stated as connected to no peer while no PostgreSQL socket's accept queue holds a
 * connection (UnixLookup accepting): its peer closed, or accepted while the table was walked (sock_diag's dump is no
 * snapshot: it met the socket before its accept and the listener after), so the next reading states it with its peer. A socket so stated at two readings in a row is foreign
 * (scanned): its peer has closed.
 */
const peerClosedIn = (inode: string, tables: SocketTables): boolean =>
	Option.exists(
		Option.fromNullishOr(tables.unix.get(inode)),
		(unix) => unix.connected && unix.peer === FORMAT.noPeer
	) && !tables.unix.accepting

/**
 * What the tables tell of the socket `inode` (Told), by whether a postmaster listens on a port (Servers `listensAt`): none where
 * it cannot be told yet (a connect to a server's port not established, a server's peer no process accepted yet, a Unix
 * or TCP one, or a connected Unix one whose peer is stated as none), so a later reading tells it; a Unix one whose peer
 * has closed is stated so too, and is foreign once two readings in a row state it so with no PostgreSQL accept queue
 * holding a connection (peerClosedIn, scanned): a worker's standard input, whose pool wrote it its resolutions and
 * closed it, read again at every reading of every guard of the worker's life, the machine's whole table each time
 * (work.test.ts aGuardsReadingsAreNoneOfItsWork, about 2.5 ms of a case's CPU a reading at toolchain 24abe284,
 * TOOLCHAIN2's bisection, 2026-11-30). A TCP socket to no server's port is foreign whatever holds its peer, so a
 * connection to another kind of server (a test's own HTTP server, a cache) is classified once and never reads the
 * tables again.
 */
const toldOf = (
	inode: string,
	tables: SocketTables,
	listensAt: Servers["listensAt"]
): Option.Option<Told> => {
	const foreign: Option.Option<Told> = Option.some({ kind: "foreign" })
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
	const tcp = tables.tcp.get(inode)
	if (Option.isNone(tcp) || !listensAt(portOf(tcp.value.remote))) {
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
		tables.tcp
			.between(own.remote, own.local)
			.pipe(Option.filter((socket) => socket.state === FORMAT.established)),
		{
			onNone: () => foreign,
			onSome: (peer): Option.Option<Told> =>
				peer.inode === FORMAT.unaccepted
					? Option.none()
					: Option.some({ kind: "server", peer: peer.inode })
		}
	)
}

/**
 * What a socket the tables told (Told) is (Client), by the backends `ledger` has found (servedFound) and the servers:
 * a server's client whose peer a backend holds is that backend's; one whose peer a postmaster itself holds, between its
 * accept and its fork, is told again at a later reading (none); every other is foreign, so no later reading reads the
 * machine's processes for it.
 */
const clientOf = (told: Told, ledger: BackendLedger, servers: Servers): Option.Option<Client> => {
	if (told.kind === "foreign") {
		return Option.some(told)
	}
	const backend = ledger.served.get(told.peer)
	if (backend !== undefined) {
		return Option.some({ kind: "served", backend })
	}
	return servers.holds(told.peer) ? Option.none() : Option.some({ kind: "foreign" })
}

/** The servers as `ledger`'s postmasters and `tables` show them (Servers). */
const serversOf = (ledger: BackendLedger, tables: SocketTables): Servers => {
	const held = new Set(
		Arr.flatMap(ledger.postmasters, (postmaster) => socketsAt(ledger.root, postmaster))
	)
	return {
		listensAt: (port) =>
			held.size > 0 && Arr.some(tables.tcp.listeningAt(port), (socket) => held.has(socket.inode)),
		holds: (peer) => held.has(peer)
	}
}

/** A backend: its pid, its start (so a pid used again is another), and its postmaster. */
type Backend = Readonly<{ pid: string; started: string; postmaster: string }>

/** What a backend's server says its wait is carried by: the pids whose CPU moves it. */
export type Carriers = (
	backends: ReadonlyArray<string>
) => Promise<ReadonlyMap<string, ReadonlyArray<string>>>

/**
 * A process's view of the backends around it, kept between readings: the /proc it reads, the helper that reads the Unix
 * socket table, the postmasters found, each TCP listener whose holder the machine's processes were read for, by inode
 * (`listeners`, postmastersReached), each socket the tree held classified (Client, by inode: a backend's client by
 * the backend found as the reading that told it read, every other foreign), each backend's socket by inode, each
 * parallel worker by its leader, the servers' children read (by backendKey), the servers it may ask (by postmaster
 * pid, each one's registrations stacked), and the carriers each backend's server last named, by the tree whose refresh
 * asked it.
 */
export type BackendLedger = {
	readonly root: string
	readonly files: string
	helper: Option.Option<Helper>
	postmasters: ReadonlyArray<string>
	listeners: Set<string>
	clients: Map<string, Client>
	peerless: Set<string>
	served: Map<string, Backend>
	workers: Map<string, Readonly<{ worker: Backend; leader: string }>>
	known: Set<string>
	servers: Map<string, ReadonlyArray<Carriers>>
	carried: Map<string, ReadonlyMap<string, ReadonlyArray<string>>>
	observers: Set<string>
	scans: number
}

/**
 * A ledger of nothing yet over the /proc at `root`, the files a socket's path names read under `files` (a prefix of
 * every path: "" for the machine's own).
 */
export const ledgerAt = (root: string, files: string): BackendLedger => ({
	root,
	files,
	helper: Option.none(),
	postmasters: [],
	listeners: new Set(),
	clients: new Map(),
	peerless: new Set(),
	served: new Map(),
	workers: new Map(),
	known: new Set(),
	servers: new Map(),
	carried: new Map(),
	observers: new Set(),
	scans: 0
})

declare global {
	var bjornpagenTestingBackends: BackendLedger | undefined
}

/** The process's own ledger, over the machine's /proc. */
const ledgerOf = (): BackendLedger => {
	globalThis.bjornpagenTestingBackends ??= ledgerAt("/proc", "")
	return globalThis.bjornpagenTestingBackends
}

/** The processes no work counts: the helper that reads the socket table for this process. */
export const observerPids = (): ReadonlySet<string> =>
	new Set(
		ledgerOf().helper.pipe(
			Option.map((helper) => helper.pid),
			Option.toArray
		)
	)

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
	textOf(`${socket}/.s.PGSQL.${String(port)}.lock`).pipe(
		Option.flatMap((text) => Arr.head(Str.split("\n")(Str.trim(text)))),
		Option.map((line) => {
			const postmaster = Str.trim(line)
			const servers = ledgerOf().servers
			servers.set(postmaster, [...(servers.get(postmaster) ?? []), carriers])
			return postmaster
		})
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

/** A process of a tree and the sockets it holds, as a scan read them. */
type Holder = Readonly<{ pid: string; sockets: ReadonlyArray<string> }>

/** The postmasters of the machine that hold one of `listeners`. */
const postmastersOf = (root: string, listeners: ReadonlyArray<string>): ReadonlyArray<string> =>
	Arr.filter(postmastersAt(root), (pid) =>
		Arr.some(socketsAt(root, pid), (inode) => listeners.includes(inode))
	)

/**
 * The listeners of this machine the TCP sockets `inodes` are connected to whose holder no scan has looked for and no
 * process of the `tree` that is no PostgreSQL's holds: those a postmaster may hold still. An accepted socket's
 * remote port is its client's own, which nothing listens on, and a connection to a server of the tree's own is told by
 * the tree, so neither is among them.
 */
const listenersUntold = (
	ledger: BackendLedger,
	tables: SocketTables,
	tree: ReadonlyArray<Holder>,
	inodes: ReadonlyArray<string>
): ReadonlyArray<string> => {
	const reached = Arr.dedupe(
		Arr.flatMap(inodes, (inode) =>
			Option.match(tables.tcp.get(inode), {
				onNone: () => [],
				onSome: (socket) =>
					Arr.map(tables.tcp.listeningAt(portOf(socket.remote)), (listener) => listener.inode)
			})
		)
	)
	return Arr.filter(
		reached,
		(inode) =>
			!ledger.listeners.has(inode) &&
			!Arr.some(
				tree,
				(holder) =>
					holder.sockets.includes(inode) &&
					Option.exists(
						commandAt(ledger.root, holder.pid),
						(process) => process.command !== FORMAT.postgres
					)
			)
	)
}

/**
 * The postmasters `named` joined to the ledger's, those of its own that have ended let go, so a pid used again is never
 * read as one.
 */
const postmastersJoined = (ledger: BackendLedger, named: ReadonlyArray<string>): void => {
	ledger.postmasters = [
		...Arr.filter(ledger.postmasters, (postmaster) =>
			Option.exists(
				commandAt(ledger.root, postmaster),
				(process) => process.command === FORMAT.postgres
			)
		),
		...named
	]
}

/**
 * The postmasters the TCP sockets `inodes` of the `tree` reach joined to the ledger's: the machine's processes read
 * where one is connected to a listener not told yet (listenersUntold), once for each listener's life, never at each
 * connection, where every new TCP socket of a tree had every process of the machine read, whatever it was connected to
 * (8.4 s of a pool's main thread over 500 browser walks, each opening a server of its own, 2026-12-28).
 */
const postmastersReached = (
	ledger: BackendLedger,
	tables: SocketTables,
	tree: ReadonlyArray<Holder>,
	inodes: ReadonlyArray<string>
): void => {
	const untold = listenersUntold(ledger, tables, tree, inodes)
	if (!Arr.isReadonlyArrayNonEmpty(untold)) {
		return
	}
	for (const inode of ledger.listeners) {
		if (Option.isNone(tables.tcp.get(inode))) {
			ledger.listeners.delete(inode)
		}
	}
	for (const inode of untold) {
		ledger.listeners.add(inode)
	}
	postmastersJoined(
		ledger,
		Arr.filter(
			postmastersOf(ledger.root, untold),
			(postmaster) => !ledger.postmasters.includes(postmaster)
		)
	)
}

/** A backend's key among the servers' children read (BackendLedger `known`): its pid and its start. */
const backendKey = (backend: Backend): string => `${backend.pid}@${backend.started}`

/**
 * Each postmaster's children not read yet, each read once: its sockets into the ledger's backends, its title into its
 * parallel workers; children gone are let go.
 */
const readServed = (ledger: BackendLedger): void => {
	const live = new Set<string>()
	for (const postmaster of ledger.postmasters) {
		for (const child of childrenAt(ledger.root, postmaster)) {
			Option.map(commandAt(ledger.root, child), (process) => {
				const backend = { pid: child, started: process.started, postmaster }
				const key = backendKey(backend)
				live.add(key)
				if (ledger.known.has(key)) {
					return
				}
				ledger.known.add(key)
				for (const inode of socketsAt(ledger.root, child)) {
					ledger.served.set(inode, backend)
				}
				Option.map(leaderAt(ledger.root, child), (leader) =>
					ledger.workers.set(key, { worker: backend, leader })
				)
			})
		}
	}
	for (const key of ledger.known) {
		if (!live.has(key)) {
			ledger.known.delete(key)
			ledger.workers.delete(key)
		}
	}
	for (const [inode, backend] of ledger.served) {
		if (!live.has(backendKey(backend))) {
			ledger.served.delete(inode)
		}
	}
}

/**
 * The postmaster of the server a Unix peer `peer` is an end of: the pid its listener's lock file names
 * (`<address>.lock`, read under the ledger's `files`), where `tables` state the peer at a PostgreSQL socket's path;
 * none for a TCP peer, or a lock file this process cannot read (another user's server, whose backends' fds it could not
 * read either).
 */
const postmasterOfPeer = (
	ledger: BackendLedger,
	tables: SocketTables,
	peer: string
): Option.Option<string> =>
	Option.fromUndefinedOr(tables.unix.get(peer)).pipe(
		Option.filter((socket) => FORMAT.pgSocket.test(socket.address)),
		Option.flatMap((socket) => textOf(`${ledger.files}${socket.address}.lock`)),
		Option.flatMap((text) => Arr.head(Str.split("\n")(text))),
		Option.map(Str.trim),
		Option.filter(Str.isNonEmpty)
	)

/**
 * The backends holding `peers` found, where the ledger holds none for some: the servers' children read again
 * (readServed), and, where a peer is still no backend's, the postmasters its listener's lock file names
 * (postmasterOfPeer) joined to the ledger's (those of its postmasters that have ended let go, so a pid used again is
 * never read as one), so a backend forked since and a server started since are found, and no process of the machine
 * but the servers the tree reaches is read. Read for the sockets a reading tells, once each, never
 * for a socket classified. Gives the servers as `tables` show them once the postmasters stand so (Servers): `servers`,
 * or, where postmasters were joined, those the postmasters read show, so a peer a server started since holds is held.
 */
const servedFound = (
	ledger: BackendLedger,
	tables: SocketTables,
	servers: Servers,
	peers: ReadonlyArray<string>
): Servers => {
	const unserved = () => Arr.filter(peers, (peer) => !ledger.served.has(peer))
	if (!Arr.isReadonlyArrayNonEmpty(unserved())) {
		return servers
	}
	readServed(ledger)
	const named = Arr.flatMap(unserved(), (peer) =>
		Option.toArray(postmasterOfPeer(ledger, tables, peer))
	)
	const joined = Arr.filter(
		Arr.dedupe(named),
		(postmaster) => !ledger.postmasters.includes(postmaster)
	)
	if (!Arr.isReadonlyArrayNonEmpty(joined)) {
		return servers
	}
	postmastersJoined(ledger, joined)
	readServed(ledger)
	return serversOf(ledger, tables)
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
 * The ledger brought up to the sockets `pids` hold: a socket no longer held let go; the socket tables read, by `tables`,
 * only where a held socket is not classified yet, each such socket told (toldOf) and classified (clientOf), the backends
 * holding the peers they tell found once (servedFound), none where the tables could not be read; and where a held
 * socket is a backend's client, the servers' children read again (readServed), so a parallel worker started since is
 * found, and a client whose backend has ended since is foreign from then on.
 */
export const scanned = (
	ledger: BackendLedger,
	pids: ReadonlyArray<string>,
	tables: Effect.Effect<Option.Option<SocketTables>>
): Effect.Effect<void> =>
	Effect.gen(function* () {
		const tree = observedRead(() =>
			Arr.map(pids, (pid): Holder => ({ pid, sockets: socketsOf(ledger, pid) }))
		)
		const held = new Set(Arr.flatMap(tree, (holder) => holder.sockets))
		for (const inode of ledger.clients.keys()) {
			if (!held.has(inode)) {
				ledger.clients.delete(inode)
			}
		}
		for (const inode of ledger.peerless) {
			if (!held.has(inode)) {
				ledger.peerless.delete(inode)
			}
		}
		const unclassified = Arr.filter(Arr.fromIterable(held), (inode) => !ledger.clients.has(inode))
		if (Arr.isReadonlyArrayNonEmpty(unclassified)) {
			ledger.scans += 1
			const reading = yield* tables

			observedRead(() =>
				Option.map(reading, (read) => {
					postmastersReached(ledger, read, tree, unclassified)
					const servers = serversOf(ledger, read)
					const told = Arr.map(
						unclassified,
						(inode) => [inode, toldOf(inode, read, servers.listensAt)] as const
					)
					const peers = Arr.flatMap(told, ([, tells]) =>
						Option.match(tells, {
							onNone: () => [],
							onSome: (one) => (one.kind === "server" ? [one.peer] : [])
						})
					)
					const standing = servedFound(ledger, read, servers, peers)
					for (const [inode, tells] of told) {
						Option.match(tells, {
							onSome: (one) => {
								ledger.peerless.delete(inode)
								Option.map(clientOf(one, ledger, standing), (client) =>
									ledger.clients.set(inode, client)
								)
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
		observedRead(() => {
			if (
				Arr.some(Arr.fromIterable(ledger.clients.values()), (client) => client.kind === "served")
			) {
				readServed(ledger)
				for (const [inode, client] of ledger.clients) {
					if (client.kind === "served" && !ledger.known.has(backendKey(client.backend))) {
						ledger.clients.set(inode, { kind: "foreign" })
					}
				}
			}
		})
	})

/** A backend's key as a leader of parallel workers: its server's postmaster and its pid. */
const leaderKey = (postmaster: string, pid: string): string => `${postmaster}:${pid}`

/**
 * The backends `pids` are clients of, as the ledger last classified their sockets and read the servers' children: each
 * backend a socket a process of the tree holds is a client of (Client `served`), and each parallel worker such a
 * backend leads.
 */
export const backendsIn = (
	ledger: BackendLedger,
	pids: ReadonlyArray<string>
): ReadonlyArray<Backend> => {
	const leaders = Arr.dedupeWith(
		Arr.flatMap(Arr.fromIterable(heldBy(ledger, pids)), (inode): ReadonlyArray<Backend> => {
			const client = ledger.clients.get(inode)
			return client?.kind === "served" ? [client.backend] : []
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

/**
 * Whether this process is a client of no backend by what its guard and its ledger hold already, no file read: the guard
 * knows every socket the process connected (runner/observe.ts guardSockets, the sockets a reading of it reads,
 * socketsOf), and a reading's scan has classified each one that has its descriptor foreign for its life (Client), so a
 * reading made now would count no backend for it. False wherever a socket of it is not classified yet or is a
 * backend's client, or the guard does not know them all: a reading tells then. What lets a guard clear a case that
 * ends as soon as it has yielded without reading its work (runner/work.ts quietSince).
 */
export const clientOfNone = (): boolean => {
	const own = guardSockets()
	if (own.kind !== "registered") {
		return false
	}
	const { clients } = ledgerOf()
	return Arr.every(Arr.fromIterable(own.inodes), (inode) => clients.get(inode)?.kind === "foreign")
}

/** The pids whose CPU carries `backend`'s wait, as its server last said; none where it waits on nothing or was not asked. */
export const carriersOf = (backend: Backend): ReadonlyArray<string> =>
	carriersIn(ledgerOf(), backend.pid)

/**
 * The pids whose CPU carries the wait of the backend `pid` as `ledger` last read its tree's (BackendLedger carried): a
 * backend serves one tree's socket, so one tree's carriers name it.
 */
export const carriersIn = (ledger: BackendLedger, pid: string): ReadonlyArray<string> =>
	Arr.flatMap(Arr.fromIterable(ledger.carried.values()), (carried) => carried.get(pid) ?? [])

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
type TableReader<A> = Readonly<{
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
type TablePort = Readonly<{ request: () => void; hold: (held: boolean) => void }>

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
type Helper = Readonly<{ pid: string; ask: Effect.Effect<Option.Option<SocketTables>> }>

/** The line the helper writes between the Unix sockets it prints and the TCP ones. */
const TCP_TABLE = "\n-\n"

/**
 * What the helper runs at each reading: the Unix sockets, then this network's TCP ones less those that wait out their
 * close (state 06), which no process holds and no scan asks for.
 *
 * @formatConstant proc(5): /proc/net/tcp's fields are each one space apart from its local end through its queues
 */
const HELPER_READING =
	"ss -x -H -n state connected state listening; echo; echo -; grep -hv ' 06 [0-9A-F]*:' /proc/net/tcp /proc/net/tcp6; echo ."

/** The tables of one of the helper's readings (HELPER_READING), neither parsed whole. */
const tablesIn = (reading: string): SocketTables => {
	const [unix, tcp] = Str.split(TCP_TABLE)(reading)
	return { unix: unixLookupOf(unix), tcp: tcpLookupOf(tcp ?? "") }
}

/**
 * The helper that prints the socket tables when asked, started once for the process and never reaped (observerPids),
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
	Option.getOrElse(ledger.helper, () =>
		observedRead(() => {
			const child = spawn("sh", ["-c", `while read -r _; do ${HELPER_READING}; done`], {
				stdio: ["pipe", "pipe", "ignore"]
			})
			child.unref()
			unreferenced(child.stdin)
			unreferenced(child.stdout)
			const reader = tableReaderOver<Option.Option<SocketTables>>(
				{
					request: () => {
						observedRead(() => child.stdin.write("\n"))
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
				const tables = observedRead(() => {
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
					reader.answered(() => Option.some(tablesIn(table)))
				}
			})
			ledger.helper = Option.some(helper)
			return helper
		})
	)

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
 * The machine's socket tables, read for `ledger` once a reading needs them, both by its helper, one reading of them for
 * every ask that waits on it; none where the helper read no table.
 */
const tablesOf = (ledger: BackendLedger): Effect.Effect<Option.Option<SocketTables>> =>
	process.platform !== "linux" ? Effect.succeedNone : Effect.suspend(() => helperOf(ledger).ask)

/**
 * The ledger brought up to the sockets `pids` hold, the tree `owner` roots (scanned, its socket tables read by
 * `tables`), and each of their backends asked of its server (Carriers): the carriers the tree's backends' servers name
 * are the tree's, kept beside every other tree's (BackendLedger carried), so a refresh of one worker's tree in the
 * pool's parent leaves the carriers it last read of another's standing, where each refresh replaced every tree's with
 * its own and a worker whose case waited behind a working holder read no carrier at its next reading.
 */
export const refreshed = (
	ledger: BackendLedger,
	owner: string,
	pids: () => ReadonlyArray<string>,
	tables: Effect.Effect<Option.Option<SocketTables>>
): Effect.Effect<void> =>
	Effect.gen(function* () {
		const tree = observedRead(pids)
		yield* scanned(ledger, tree, tables)
		const backends = observedRead(() => backendsIn(ledger, tree))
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
		ledger.carried.set(owner, new Map(Arr.flatMap(answers, (answer) => Arr.fromIterable(answer))))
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
): Effect.Effect<void> =>
	Effect.suspend(() => {
		const ledger = ledgerOf()
		return refreshed(ledger, owner, pids, tablesOf(ledger))
	})
