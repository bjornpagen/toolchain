/**
 * What backends.test.ts reads: a /proc made to stand for the machine's (a temporary directory a ledger reads as its
 * root, runner/backends.ts ledgerAt), holding a postmaster, its children (a backend, its parallel workers, another
 * leader's worker) and the case's own process, each with its stat, its title and the sockets it holds; and the kernel's
 * Unix socket table those sockets stand in. Beside them, the scripts a socket table's readings are driven by (ReadingStep), and
 * a program of its own, run as a child, whose guards are cut short while their reading is out (cutShortAsProgram).
 */
import {
	Array as Arr,
	Effect,
	Fiber,
	Option,
	Order,
	Record as Rec,
	type Scope,
	String as Str
} from "effect"
import { array, boolean, element, type Gen, int } from "#gen.ts"
import { overrun, ownWorkNow } from "#live.ts"
import type { CheckoutDir } from "#mutate/checkout.ts"
import { type BackendLedger, backendsIn, type SocketTables, unixTableOf } from "#runner/backends.ts"
import { HARDENED_FLAGS } from "#runner/config.ts"
import { unwatched } from "#runner/observe.ts"
import { deadlineBound } from "#runner/work.ts"

const fs = process.getBuiltinModule("node:fs")
const os = process.getBuiltinModule("node:os")
const path = process.getBuiltinModule("node:path")

/** A process of the synthetic /proc: its pid, command, parent, start, title, the sockets it holds and its children. */
export type SyntheticProcess = Readonly<{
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
	fs.writeFileSync(
		path.join(at, "task", p.pid, "children"),
		Arr.join(
			Arr.map(p.children, (c) => `${c} `),
			""
		)
	)
	Arr.forEach(p.sockets, (inode, fd) => {
		fs.symlinkSync(`socket:[${inode}]`, path.join(at, "fd", String(fd)))
	})
}

/** A synthetic /proc holding `processes` and an empty TCP table, removed with the scope. */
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
		{
			...plain(POSTMASTER, "postgres", "1"),
			children: [LEADER, OTHER_LEADER, ...Arr.map(drawn, (w) => w.pid)]
		},
		{
			...plain(LEADER, "postgres", POSTMASTER),
			title: "postgres: bench bench [local] SELECT",
			sockets: [CLIENT.peer]
		},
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
			[
				CLIENT.peer,
				{ connected: true, address: "/run/postgresql/.s.PGSQL.5432", peer: CLIENT.socket }
			],
			[foreign.socket, { connected: true, address: "*", peer: foreign.peer }],
			[foreign.peer, { connected: true, address: "/run/pool/channel", peer: foreign.socket }]
		],
		false
	),
	tcp: []
})

/**
 * What a reading of the synthetic machine's tables gives before the one that classifies the case's socket: no reading
 * at all, its helper gone; or a table in which the case's socket is connected and its peer is not accepted yet, which
 * sock_diag states as a peer of inode 0 (runner/backends.ts FORMAT), its server's accept queue holding it; or one whose
 * connected dump met it before its accept and whose listening dump after, no accept queue holding it.
 */
export type FirstReading =
	| "no reading"
	| "its peer not accepted yet"
	| "its peer accepted between the table's two dumps"

/** Each first reading (FirstReading). */
export const firstReadings: Gen<FirstReading> = element([
	"no reading",
	"its peer not accepted yet",
	"its peer accepted between the table's two dumps"
] as const)

/** The tables a first reading gives (FirstReading): none, or the case's socket connected to a peer not accepted yet. */
export const firstTablesOf = (first: FirstReading): Option.Option<SocketTables> =>
	first === "no reading"
		? Option.none()
		: Option.some({
				unix: unixTableOf(
					[[CLIENT.socket, { connected: true, address: "*", peer: "0" }]],
					first === "its peer not accepted yet"
				),
				tcp: []
			})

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
			[
				CLIENT.peer,
				{ connected: true, address: "/run/postgresql/.s.PGSQL.5432", peer: CLIENT.socket }
			],
			[closed.socket, { connected: true, address: "*", peer: "0" }]
		],
		false
	),
	tcp: []
})

/** A socket the case opens later to no server, and its peer. */
export const FOREIGN = { socket: "101", peer: "300" } as const

/** The process `pid` of the synthetic /proc at `root` no longer holding the socket `inode` (opens' inverse). */
export const closes = (root: string, pid: string, inode: string): void => {
	const fds = path.join(root, pid, "fd")
	for (const fd of fs.readdirSync(fds)) {
		if (fs.readlinkSync(path.join(fds, fd)) === `socket:[${inode}]`) {
			fs.unlinkSync(path.join(fds, fd))
		}
	}
}

/** Another tree one ledger watches beside the case's: a sibling worker of a pool, holding a socket to no server. */
export const SIBLING = "901"

/** A second postmaster on the machine, serving no socket of either tree, and the backend it serves. */
const OTHER_POSTMASTER = "600"
const OTHER_BACKEND = "601"

/** A backend the second postmaster forks once the trees' first readings are made. */
export const LATER_BACKEND = "602"

/**
 * The synthetic machine (machineOf, no parallel worker) beside a sibling tree holding FOREIGN's socket, and a second
 * postmaster with one backend of its own: what the pool's one ledger reads as it watches two workers on a machine of
 * two servers, one of them the case's.
 */
export const twoTreesMachine = (): ReadonlyArray<SyntheticProcess> => [
	...machineOf([]),
	{ ...plain(SIBLING, "node", "1"), sockets: [FOREIGN.socket] },
	{ ...plain(OTHER_POSTMASTER, "postgres", "1"), children: [OTHER_BACKEND] },
	{
		...plain(OTHER_BACKEND, "postgres", OTHER_POSTMASTER),
		title: "postgres: other other [local] idle"
	}
]

/** The second postmaster of `twoTreesMachine` at `root` forking LATER_BACKEND. */
export const otherServerForks = (root: string): void => {
	writeProcess(root, {
		...plain(LATER_BACKEND, "postgres", OTHER_POSTMASTER),
		title: "postgres: other other [local] idle"
	})
	fs.writeFileSync(
		path.join(root, OTHER_POSTMASTER, "task", OTHER_POSTMASTER, "children"),
		`${OTHER_BACKEND} ${LATER_BACKEND} `
	)
}

/**
 * Where a connection the case opens over TCP goes: to the server of its first session, to the machine's other server,
 * each to a backend its postmaster forks for it, or to a server of another kind, the one the case's tree already holds
 * a connection to.
 */
export type TcpTarget = "its own server" | "the other server" | "another kind of server"

/** One of the targets a case's later TCP connections go to, and how many it opens, one to three. */
export const tcpConnectionsGen: Gen<Readonly<{ target: TcpTarget; count: number }>> = (source) => ({
	target: source.draw(
		element<TcpTarget>(["its own server", "the other server", "another kind of server"])
	),
	count: source.draw(int(1, 3))
})

/** A server of another kind than PostgreSQL's (a cache), listening over TCP; and a postmaster started later. */
const CACHE_SERVER = "700"
export const LATER_POSTMASTER = "650"

/**
 * @formatConstant /proc/net/tcp (proc(5)): an end is `<address>:<port>`, both in hex, the address of 127.0.0.1 as the
 * kernel stores it, 0100007F; a state is two hex digits, `01` established and `0A` listening.
 */
const TCP = { loopback: "0100007F", established: "01", listening: "0A" } as const

/** The loopback end at `port`, as /proc/net/tcp states it. */
const loopbackAt = (port: number): string => `${TCP.loopback}:${hexPort(port)}`

/** A port in hex, as /proc/net/tcp states it. */
const hexPort = (port: number): string => Str.toUpperCase(port.toString(16))

/** Each server's port and the inode of its LISTEN socket: the case's postmaster's, the other's, and the cache's. */
const LISTENERS = {
	[POSTMASTER]: { port: 5432, inode: "410" },
	[OTHER_POSTMASTER]: { port: 5433, inode: "411" },
	[CACHE_SERVER]: { port: 6379, inode: "412" }
} as const

/** A TCP connection of the synthetic machine: its client's end and inode, and its server's end, inode and holder. */
type TcpConnection = Readonly<{
	client: string
	port: number
	server: string
	holder: string
	local: number
}>

/** The connection the case's tree holds to the cache from the start. */
const CACHE_CONNECTION: TcpConnection = {
	client: "420",
	port: LISTENERS[CACHE_SERVER].port,
	server: "421",
	holder: CACHE_SERVER,
	local: 40_000
}

/**
 * A synthetic machine of TCP servers and the connections the case opens to them: twoTreesMachine's servers each
 * listening over TCP beside a cache, the case's tree holding its server's Unix socket and a connection to the cache;
 * `tables` gives the kernel's tables as they stand, `opens(target, n)` the case's `n`th later connection, a new backend
 * of its postmaster's serving it where it goes to PostgreSQL, and `laterPostmaster` starts LATER_POSTMASTER, a cluster
 * of a port no connection goes to.
 */
export const tcpMachineAt = (root: string) => {
	const connections: Array<TcpConnection> = [CACHE_CONNECTION]
	const children = new Map<string, Array<string>>([
		[POSTMASTER, [LEADER, OTHER_LEADER]],
		[OTHER_POSTMASTER, [OTHER_BACKEND]]
	])
	for (const [holder, listener] of Rec.toEntries(LISTENERS)) {
		opens(root, holder, listener.inode)
	}
	opens(root, CASE, CACHE_CONNECTION.client)
	opens(root, CACHE_SERVER, CACHE_CONNECTION.server)
	const tables = (): SocketTables => ({
		unix: tablesOf(FOREIGN).unix,
		tcp: [
			...Arr.map(Rec.values(LISTENERS), (listener) => ({
				inode: listener.inode,
				state: TCP.listening,
				local: `00000000:${hexPort(listener.port)}`,
				remote: "00000000:0",
				uid: "1000"
			})),
			...Arr.flatMap(connections, (connection) => [
				{
					inode: connection.client,
					state: TCP.established,
					local: loopbackAt(connection.local),
					remote: loopbackAt(connection.port),
					uid: "1000"
				},
				{
					inode: connection.server,
					state: TCP.established,
					local: loopbackAt(connection.port),
					remote: loopbackAt(connection.local),
					uid: "1000"
				}
			])
		]
	})
	const opened = (target: TcpTarget, n: number): Option.Option<string> => {
		const server =
			target === "its own server"
				? POSTMASTER
				: target === "the other server"
					? OTHER_POSTMASTER
					: CACHE_SERVER
		const connection: TcpConnection = {
			client: String(430 + n),
			port: LISTENERS[server].port,
			server: String(440 + n),
			holder: target === "another kind of server" ? CACHE_SERVER : String(510 + 100 * n),
			local: 40_001 + n
		}
		connections.push(connection)
		opens(root, CASE, connection.client)
		if (target === "another kind of server") {
			opens(root, CACHE_SERVER, connection.server)
			return Option.none()
		}
		writeProcess(root, {
			...plain(connection.holder, "postgres", server),
			title: "postgres: bench bench 127.0.0.1(40001) idle",
			sockets: [connection.server]
		})
		const forked = [...(children.get(server) ?? []), connection.holder]
		children.set(server, forked)
		fs.writeFileSync(
			path.join(root, server, "task", server, "children"),
			Arr.join(
				Arr.map(forked, (c) => `${c} `),
				""
			)
		)
		return Option.some(connection.holder)
	}
	const laterPostmaster = (): void => {
		writeProcess(root, plain(LATER_POSTMASTER, "postgres", "1"))
	}
	return { tables, opened, laterPostmaster }
}

/** The processes of tcpMachineAt's machine: twoTreesMachine's beside the cache server. */
export const tcpMachine = (): ReadonlyArray<SyntheticProcess> => [
	...twoTreesMachine(),
	plain(CACHE_SERVER, "valkey-server", "1")
]

/** Which tree each of a sequence of one ledger's scans is of, the case's (`true`) or the sibling's, one to five. */
export const treesGen: Gen<ReadonlyArray<boolean>> = array(boolean, { min: 1, max: 5 })

/**
 * One step of a script a socket table's readings are driven by (runner/backends.ts TableReader): a guard asks; the
 * oldest or the newest guard still waiting is interrupted, its ask withdrawn; or the helper answers the reading out, a
 * step that does nothing when none is out.
 */
export type ReadingStep = "ask" | "answer" | "withdraw the oldest" | "withdraw the newest"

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
export type Ended = Readonly<{ code: number | null; signal: string | null; said: string }>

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
export type Registration = "register" | "let the oldest go" | "let the newest go"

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
