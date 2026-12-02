/**
 * How a process tree's backends are found (runner/backends.ts), over a /proc made to stand for the machine's
 * (backends.fixtures.ts procOf): a backend's parallel workers are the case's work, another backend's are not; and the
 * kernel's socket tables are read only at a reading that meets a socket the tree opened since its last, each socket
 * classified once for its life. The Unix socket table's readings (TableReader) are shared by every guard waiting on
 * them, one out at once, and hold the process open only while a guard waits: a process whose guards were cut short
 * while their reading was out ends with its own work (backends.fixtures.ts cutShortAsProgram).
 *
 * Oracles are stated per property.
 */
import { Array as Arr, Config, Effect, Option, Order, String as Str } from "effect"
import { assert } from "#assert.ts"
import { finite, int } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	backendPids,
	CASE,
	CLOSED,
	closedTablesOf,
	closes,
	cutShortProgram,
	FOREIGN,
	firstReadings,
	firstTablesOf,
	guardsGen,
	LATER_BACKEND,
	LATER_POSTMASTER,
	LEADER,
	lockedServer,
	machineOf,
	neverAnsweringSs,
	opens,
	otherServerForks,
	procOf,
	programEnded,
	readingsGen,
	registrationsGen,
	SIBLING,
	scriptsGen,
	tablesOf,
	tcpConnectionsGen,
	tcpMachine,
	tcpMachineAt,
	treesGen,
	twoTreesMachine,
	workerPid,
	workersGen
} from "#runner/backends.fixtures.ts"
import {
	type Carriers,
	carriersAt,
	ledgerAt,
	registerServerAt,
	scanned,
	serverLetGo,
	tableReaderOver
} from "#runner/backends.ts"

export const aParallelWorkerIsItsLeadersWork = property.exhaust(finite(workersGen), {
	box: "a case's backend beside none to two parallel workers under its postmaster, each the case's backend's or another backend's",
	needs: {},
	situations: ["a worker of the case's backend", "a worker of another backend"],
	check: (_, c) => (workers) =>
		Effect.scoped(
			Effect.gen(function* () {
				const root = yield* procOf(machineOf(workers))
				const ledger = ledgerAt(root)
				yield* scanned(ledger, CASE, [CASE], Effect.succeedSome(tablesOf(FOREIGN)))
				if (Arr.some(workers, (forTheCase) => forTheCase)) {
					c.note("a worker of the case's backend")
				}
				if (Arr.some(workers, (forTheCase) => !forTheCase)) {
					c.note("a worker of another backend")
				}
				assert.deepEqual(
					backendPids(ledger, [CASE]),
					[LEADER, ...Arr.flatMap(workers, (forTheCase, n) => (forTheCase ? [workerPid(n)] : []))],
					"the case's backends: its backend, and each parallel worker that backend leads"
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "a parallel worker is the case's work exactly when the backend its title names, `parallel worker for PID <leader>`, serves a socket of the case's tree"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/backends.ts",
			original:
				"\treturn Arr.filter([...leaders, ...workers], (backend) => !ledger.observers.has(backend.pid))\n",
			replacement:
				"\treturn Arr.filter(leaders, (backend) => !ledger.observers.has(backend.pid))\n",
			why: "A parallel worker's CPU is left out of its leader's case, so a parallel plan's workers spend nothing of its budget and a leader that waits on them reads as stalled; the worker of the case's backend goes uncounted."
		},
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\tleading.has(leaderKey(worker.postmaster, leader)) ? [worker] : []\n",
			replacement: "\t\t[worker]\n",
			why: "Every parallel worker of the server is counted, whoever leads it: a sibling case's parallel plan moves a hung case, so it is never judged."
		}
	]
})

export const aReadingReadsTheSocketTablesOnlyForASocketNotClassifiedYet = property.exhaust(
	finite(readingsGen),
	{
		box: "one to three readings of a case holding one server's socket, then one to three after it opens a socket to no server",
		needs: {},
		situations: [],
		check: () => (counts) =>
			Effect.scoped(
				Effect.gen(function* () {
					const root = yield* procOf(machineOf([]))
					const ledger = ledgerAt(root)
					const tables = Effect.succeedSome(tablesOf(FOREIGN))
					yield* Effect.forEach(
						Array.from({ length: counts.before }),
						() => scanned(ledger, CASE, [CASE], tables),
						{
							discard: true
						}
					)
					assert.equal(
						ledger.scans,
						1,
						"the tables read once, at the reading that met the server's socket"
					)
					opens(root, CASE, FOREIGN.socket)
					yield* Effect.forEach(
						Array.from({ length: counts.after }),
						() => scanned(ledger, CASE, [CASE], tables),
						{
							discard: true
						}
					)
					assert.equal(
						ledger.scans,
						2,
						"the tables read once more, at the reading that met the new socket"
					)
					assert.deepEqual(
						backendPids(ledger, [CASE]),
						[LEADER],
						"the case's backend, found throughout"
					)
				})
			),
		oracle: {
			kind: "specification",
			name: "the socket tables are read at a reading exactly when the tree holds a socket no reading classified yet: once for the server's socket, once for the socket opened since, never for a socket classified"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/backends.ts",
				original:
					"\t\tconst unclassified = Arr.filter(Arr.fromIterable(held), (inode) => !ledger.clients.has(inode))\n",
				replacement: "\t\tconst unclassified = Arr.fromIterable(held)\n",
				why: "Every reading reads the socket tables, `ss -x` and /proc/net/tcp, ~30 ms at load 400: a 40,960-case search spends ~11 minutes of CPU reading them (edullm's HANGFREE)."
			}
		]
	}
)

/**
 * One ledger serves every tree its process watches (the pool's parent watches each of its workers), so a scan lets go
 * only the sockets its own tree let go: whichever order the case's tree and a sibling's are scanned in, the tables are
 * read once a tree, at its first scan, and the case's backend is found throughout. A scan that let go every socket its
 * tree did not hold let the sibling's go, and each worker's next scan read the machine's tables again (lane T-PARENT,
 * 2026-12-01: on 16 workers about a third of the parent's CPU).
 */
export const aScanLetsGoOnlyItsOwnTreesSockets = property.exhaust(finite(treesGen), {
	box: "one to five scans of one ledger, each of the case's tree (holding its server's socket) or of a sibling's (holding a socket to no server), in every order",
	needs: {},
	situations: ["the trees interleaved"],
	check: (_, c) => (trees) =>
		Effect.scoped(
			Effect.gen(function* () {
				const root = yield* procOf(twoTreesMachine())
				const ledger = ledgerAt(root)
				const tables = Effect.succeedSome(tablesOf(FOREIGN))
				yield* Effect.forEach(
					trees,
					(ofTheCase) =>
						ofTheCase
							? scanned(ledger, CASE, [CASE], tables)
							: scanned(ledger, SIBLING, [SIBLING], tables),
					{ discard: true }
				)
				if (Arr.some(Arr.zip(trees, Arr.drop(trees, 1)), ([one, next]) => one !== next)) {
					c.note("the trees interleaved")
				}
				assert.deepEqual(
					{ scans: ledger.scans, backends: backendPids(ledger, [CASE]) },
					{
						scans: Arr.dedupe(trees).length,
						backends: Arr.contains(trees, true) ? [LEADER] : []
					},
					"the tables read once a tree, the case's backend found once its tree was scanned"
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "a socket is let go only by the tree that held it: each tree's sockets are classified at its first scan and never again, whatever the other tree's scans did"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\tfor (const inode of before) {\n",
			replacement: "\t\tfor (const inode of [...ledger.clients.keys(), ...ledger.peerless]) {\n",
			why: "A scan lets go every socket its own tree does not hold, the sibling's among them, so a sibling scanned after the case's tree reads the tables again: on a pool's 16 workers each worker's scans read the machine's whole socket table, about a third of the parent's CPU."
		}
	]
})

/**
 * A socket its tree no longer holds is let go, and classified again should the tree hold it again: the case's tree
 * holding a socket to no server beside its server's, then closing and opening it one to three times, scanned after
 * each, reads the tables once more at each opening. Oracle: the specification, over the ledger's count of its reads of
 * the tables.
 */
export const aSocketItsTreeLetGoIsClassifiedAgain = property.exhaust(finite(int(1, 3)), {
	box: "one to three closings and openings again of a socket to no server the case's tree holds beside its server's, scanned after each",
	needs: {},
	situations: [],
	check: () => (cycles) =>
		Effect.scoped(
			Effect.gen(function* () {
				const root = yield* procOf(machineOf([]))
				const ledger = ledgerAt(root)
				const tables = Effect.succeedSome(tablesOf(FOREIGN))
				opens(root, CASE, FOREIGN.socket)
				yield* scanned(ledger, CASE, [CASE], tables)
				yield* Effect.forEach(
					Array.from({ length: cycles }),
					() =>
						Effect.gen(function* () {
							closes(root, CASE, FOREIGN.socket)
							yield* scanned(ledger, CASE, [CASE], tables)
							opens(root, CASE, FOREIGN.socket)
							yield* scanned(ledger, CASE, [CASE], tables)
						}),
					{ discard: true }
				)
				assert.deepEqual(
					{ scans: ledger.scans, backends: backendPids(ledger, [CASE]) },
					{ scans: 1 + cycles, backends: [LEADER] }
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "a socket its tree let go is no longer classified: the tables are read again at each scan that meets it held again"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\t\t\tledger.clients.delete(inode)\n\t\t\t\tledger.peerless.delete(inode)\n",
			replacement: "",
			why: "A socket is never let go, so one its tree closed and whose inode a later socket takes is the old socket's class for good: a session opened on a reused inode is never its tree's, its backend's work no case's."
		}
	]
})

/**
 * A scan reads the children of the servers its tree is a client of, no other server's: on a machine of two
 * postmasters, the case's tree a client of one, a backend the other forks after the first scan is read by none of the
 * scans after it, while the case's backend is found at each. The pool's parent read every postmaster the machine ran,
 * each child's stat, at each phase of each unit of each worker. Oracle: the specification, over the backends the
 * ledger has read (BackendLedger known).
 */
export const aScanReadsOnlyTheServersItsTreeIsAClientOf = property.exhaust(finite(int(1, 3)), {
	box: "a first scan of the case's tree on a machine of two postmasters, then one to three after the server the case is no client of forks a backend",
	needs: {},
	situations: [],
	check: () => (scans) =>
		Effect.scoped(
			Effect.gen(function* () {
				const root = yield* procOf(twoTreesMachine())
				const ledger = ledgerAt(root)
				const tables = Effect.succeedSome(tablesOf(FOREIGN))
				yield* scanned(ledger, CASE, [CASE], tables)
				otherServerForks(root)
				yield* Effect.forEach(
					Array.from({ length: scans }),
					() => scanned(ledger, CASE, [CASE], tables),
					{ discard: true }
				)
				assert.deepEqual(
					{
						read: Arr.some(
							Arr.fromIterable(ledger.known.keys()),
							Str.startsWith(`${LATER_BACKEND}@`)
						),
						backends: backendPids(ledger, [CASE])
					},
					{ read: false, backends: [LEADER] }
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "the servers' children read again at a scan are those of the servers whose backends hold the tree's clients' peers, every postmaster's only when a peer is no backend's yet"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\t\t\treadServed(ledger, servingOf(ledger, peers))\n",
			replacement: "\t\t\t\treadServed(ledger, new Set(ledger.postmasters))\n",
			why: "Every scan reads the children of every postmaster the machine runs, each child's stat: the pool's parent read the machine's dozens of servers at each phase of each unit of each worker."
		}
	]
})

/**
 * A scan walks the machine for its postmasters only where a connection of its tree may go to one no walk found: the
 * case's tree, its first scan having walked the machine, then opening one to three TCP connections to its own server,
 * to the machine's other server or to the cache it already holds a connection to, scanned after each, never walks it
 * again (a postmaster started since is found by no scan), and each new backend is the case's. The pool's parent walked
 * every process's stat at each scan that met a TCP socket, 66 ms on cassowary, every connection a case opened. Oracle:
 * the specification, over the postmasters the ledger has found (BackendLedger postmasters).
 */
export const aScanWalksTheMachineOnlyForAServerNoWalkFound = property.exhaust(
	finite(tcpConnectionsGen),
	{
		box: "a case's tree holding its server's Unix socket and a TCP connection to a cache, then opening one to three TCP connections to its own server, the machine's other server or the cache, on a machine of two clusters and a cache, a third cluster started after its first scan",
		needs: {},
		situations: [],
		check: () => (connections) =>
			Effect.scoped(
				Effect.gen(function* () {
					const root = yield* procOf(tcpMachine())
					const machine = tcpMachineAt(root)
					const ledger = ledgerAt(root)
					const tables = Effect.sync(() => Option.some(machine.tables()))
					yield* scanned(ledger, CASE, [CASE], tables)
					machine.laterPostmaster()
					const forked = yield* Effect.forEach(Arr.range(1, connections.count), (n) =>
						Effect.gen(function* () {
							const backend = machine.opened(connections.target, n)
							yield* scanned(ledger, CASE, [CASE], tables)
							return backend
						})
					)
					assert.deepEqual(
						{
							walkedAgain: Arr.contains(ledger.postmasters, LATER_POSTMASTER),
							backends: backendPids(ledger, [CASE])
						},
						{
							walkedAgain: false,
							backends: Arr.sort([LEADER, ...Arr.getSomes(forked)], Order.String)
						}
					)
				})
			),
		oracle: {
			kind: "specification",
			name: "the machine's processes are walked for postmasters only for a TCP listener no walk found, a postmaster's or another server's, and for a server's peer no known postmaster's backend holds"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/backends.ts",
				original: "\tif (!Arr.isReadonlyArrayNonEmpty(unknown)) {\n",
				replacement: "\tif (false) {\n",
				why: "Every scan that meets a TCP socket walks the machine's processes, 66 ms of CPU on cassowary: the pool's parent walked it for every connection a case opened."
			},
			{
				file: "packages/testing/src/runner/backends.ts",
				original: "\t\t\tledger.foreignListeners.add(listener)\n",
				replacement: "",
				why: "A listener no postmaster holds is walked for again at every connection to it: a case's every connection to its cache walks the machine."
			},
			{
				file: "packages/testing/src/runner/backends.ts",
				original:
					"\t\t\t\tif (Arr.some(peers, (peer) => !ledger.served.has(peer))) {\n\t\t\t\t\treadServed(ledger, new Set(ledger.postmasters))\n\t\t\t\t}\n",
				replacement: "",
				why: "A new backend of a known server the tree held no session of yet is looked for by a walk of the machine before the known servers' children are read: each first connection to the other cluster walks every process."
			}
		]
	}
)

/** A guard of a script (backends.fixtures.ts ReadingStep): what had happened when it asked, its withdrawal, and where it is. */
type Asked = {
	readonly requestsBefore: number
	readonly answersBefore: number
	readonly withdraw: () => void
	state: "waiting" | "withdrawn" | Readonly<{ reading: number }>
}

/**
 * A socket a reading cannot tell yet is told by a later one: a case's session whose connect a reading met before the
 * postmaster accepted it, its peer's inode stated as 0, or met by a reading its helper could not make, is classified at
 * the next reading that holds its peer, and its backend is the case's from then on.
 */
export const aSocketNoReadingCouldTellIsToldByTheNext = property.exhaust(finite(firstReadings), {
	box: "a case holding one server's socket, read first by no reading (its helper gone), by one in which its peer is not accepted yet, or by one whose dumps met it before and after its accept, then by a reading of the whole table",
	needs: {},
	situations: [],
	check: () => (first) =>
		Effect.scoped(
			Effect.gen(function* () {
				const root = yield* procOf(machineOf([]))
				const ledger = ledgerAt(root)
				yield* scanned(ledger, CASE, [CASE], Effect.succeed(firstTablesOf(first)))
				assert.deepEqual(
					backendPids(ledger, [CASE]),
					[],
					"no backend found before its peer is told"
				)
				yield* scanned(ledger, CASE, [CASE], Effect.succeedSome(tablesOf(FOREIGN)))
				assert.deepEqual(
					backendPids(ledger, [CASE]),
					[LEADER],
					"the case's backend, found by the reading that holds its peer"
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "a socket is classified once a reading holds what tells it, its peer accepted and the table read, never by a reading that holds neither"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\t\t\t\t\t\t\t} else if (ledger.peerless.has(inode)) {\n",
			replacement: "\t\t\t\t\t\t\t\t} else if (true) {\n",
			why: "A socket stated as connected to no peer with no accept queue holding a connection is foreign at once, though its peer was accepted between the table's two dumps: the case's session is never its tree's; the property fails on that first reading, no backend found."
		},
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\tif (unix.connected && unix.peer === FORMAT.noPeer) {\n",
			replacement: "\t\tif (false) {\n",
			why: "A connected socket whose peer is not accepted yet is foreign for its life, as it was: a session whose connect a reading met before the postmaster's accept is never its tree's, its backend's work no case's; the property fails, no backend found."
		},
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\t\t\tOption.map(reading, (read) => {\n",
			replacement:
				"\t\t\t\tOption.map(Option.some(Option.getOrElse(reading, () => ({ unix: unixTableOf([], false), tcp: [] }))), (read) => {\n",
			why: "A reading the helper could not make is a table of no socket, as its ended helper's empty answer was: every socket it was asked for is foreign for its life, so a case's sessions met then are never its tree's; the property fails on no reading, no backend found."
		}
	]
})

/**
 * A socket whose peer has closed is foreign once two readings in a row meet it so, and no reading reads the tables for
 * it again: a case holding the server's socket and a connected socket whose peer is stated as none, with no PostgreSQL
 * socket's accept queue holding a connection, read one to three times, reads the tables at its first two readings
 * alone, its backend found throughout. A
 * worker's standard input is such a socket (its pool writes it its resolutions and closes it), and read again at every
 * reading, it had every guard of the worker's life read the machine's whole Unix table each time (work.test.ts
 * aGuardsReadingsAreNoneOfItsWork, about 2.5 ms of a case's CPU a reading, TOOLCHAIN2's bisection, 2026-11-30).
 * Oracle: the specification, over the ledger's count of its reads of the tables.
 */
export const aSocketWhosePeerClosedIsReadTwice = property.exhaust(finite(int(1, 3)), {
	box: "one to three readings of a case holding one server's socket and a socket whose peer has closed",
	needs: {},
	situations: [],
	check: () => (readings) =>
		Effect.scoped(
			Effect.gen(function* () {
				const root = yield* procOf(machineOf([]))
				const ledger = ledgerAt(root)
				opens(root, CASE, CLOSED.socket)
				const tables = Effect.succeedSome(closedTablesOf(CLOSED))
				yield* Effect.forEach(
					Array.from({ length: readings }),
					() => scanned(ledger, CASE, [CASE], tables),
					{ discard: true }
				)
				assert.deepEqual(
					{ scans: ledger.scans, backends: backendPids(ledger, [CASE]) },
					{ scans: Math.min(readings, 2), backends: [LEADER] }
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "a connected socket whose peer is stated as none, with no PostgreSQL accept queue holding a connection, is foreign at its second such reading, the tables never read for it again"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\t\t\t\t\t\t\t} else if (ledger.peerless.has(inode)) {\n",
			replacement: "\t\t\t\t\t\t\t\t} else if (false) {\n",
			why: "A socket whose peer closed is read again at every reading as one not accepted yet, as it was: a worker's standard input had every guard read the machine's whole Unix table at every reading; the property fails, the tables read at each."
		}
	]
})

export const everyGuardIsAnsweredByTheNextReadingOfTheSocketTableWhichHoldsTheProcessOnlyWhileAGuardWaits =
	property.exhaust(finite(scriptsGen), {
		box: "every script of one to five steps, each a guard's ask of the Unix socket table, the helper's answer to the reading out, or the oldest or the newest guard still waiting interrupted",
		needs: {},
		situations: [
			"a guard asked while a reading was out",
			"a guard withdrawn from the reading out",
			"a guard withdrawn from the next reading",
			"a reading answered no guard"
		],
		check: (_, c) => (script) =>
			Effect.sync(() => {
				let requests = 0
				let answers = 0
				let held = false
				const reader = tableReaderOver<number>(
					{
						request: () => {
							requests += 1
						},
						hold: (holding) => {
							held = holding
						}
					},
					0
				)
				const guards: Array<Asked> = []
				const waiting = () => Arr.filter(guards, (guard) => guard.state === "waiting")
				for (const [index, step] of script.entries()) {
					switch (step) {
						case "ask": {
							if (requests > answers) {
								c.note("a guard asked while a reading was out")
							}
							const before = { requestsBefore: requests, answersBefore: answers }
							const guard: Asked = {
								...before,
								withdraw: reader.enter((reading) => {
									guard.state = { reading }
								}),
								state: "waiting"
							}
							if (typeof guard.state !== "string") {
								assert.fail(`step ${index + 1}: an ask was answered as it asked, by no reading`)
							}
							guards.push(guard)
							break
						}
						case "answer": {
							if (requests > answers) {
								const before = waiting().length
								answers += 1
								reader.answered(() => answers)
								if (waiting().length === before) {
									c.note("a reading answered no guard")
								}
							}
							break
						}
						case "withdraw the oldest":
						case "withdraw the newest": {
							const still = waiting()
							const guard = step === "withdraw the oldest" ? Arr.head(still) : Arr.last(still)
							if (guard._tag === "Some") {
								c.note(
									guard.value.requestsBefore < requests
										? "a guard withdrawn from the reading out"
										: "a guard withdrawn from the next reading"
								)
								guard.value.state = "withdrawn"
								guard.value.withdraw()
							}
							break
						}
					}
					const at = `after step ${index + 1} of ${Arr.join(script, ", ")}`
					assert.ok(
						requests - answers <= 1,
						`${at}: at most one reading is out, where ${requests - answers} are: the helper reads the table once for each`
					)
					assert.equal(
						held,
						waiting().length > 0,
						`${at}: the process is held exactly while a guard waits (${waiting().length} waiting)`
					)
					if (waiting().length > 0) {
						assert.equal(
							requests - answers,
							1,
							`${at}: a guard waits only on a reading that is out or comes next`
						)
					}
					for (const guard of guards) {
						if (typeof guard.state === "string") {
							if (guard.state === "waiting") {
								assert.ok(
									answers - guard.answersBefore <= 1,
									`${at}: a guard still waits through ${answers - guard.answersBefore} answers since its ask, where the second reading answered after it is its own`
								)
							}
						} else {
							assert.ok(
								guard.state.reading > guard.requestsBefore,
								`${at}: a guard was answered by reading ${guard.state.reading}, requested before its ask (after ${guard.requestsBefore})`
							)
						}
					}
				}
			}),
		oracle: {
			kind: "specification",
			name: "at most one reading of the table is out; a guard is answered by the first reading requested after its ask, the reading out when it asked or the one after it, so it waits through at most one answer; a reading is out whenever a guard waits; and the process is held exactly while a guard waits"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/backends.ts",
				original: "\t\t\t\tonSome: () => {\n\t\t\t\t\tnext.add(asker)\n\t\t\t\t}\n",
				replacement:
					"\t\t\t\tonSome: (askers) => {\n\t\t\t\t\taskers.add(asker)\n\t\t\t\t\tport.request()\n\t\t\t\t}\n",
				why: "Each ask is a reading of its own, a line to the helper, as before lane TEARDOWN: the helper's queue grows with every guard that asks while one is out, faster than `ss -x` answers under load, so a guard waits behind every stale reading (grizzle's pool: 1,193 asks, 1,103 waiting at its summary, no watch past its first refresh); at most one reading out fails."
			},
			{
				file: "packages/testing/src/runner/backends.ts",
				original:
					"\t\t\treturn () => {\n\t\t\t\tOption.map(out, (askers) => askers.delete(asker))\n\t\t\t\tnext.delete(asker)\n\t\t\t\theld()\n\t\t\t}\n",
				replacement: "\t\t\treturn () => undefined\n",
				why: "A withdrawn ask stays on its reading: the process stays held for a guard that is gone, and a next reading is requested for no one; the process held exactly while a guard waits fails."
			}
		]
	})

export const aProcessWhoseGuardsWereCutShortWhileTheirReadingWasOutEndsWithItsWork =
	property.exhaust(finite(guardsGen), {
		box: "a program of one to three guards of its own work, each asking for the Unix socket table, all interrupted while the helper's reading is out, its `ss` never answering",
		needs: { checkout: Checkout.dir, directory: Scratch.dir },
		situations: [],
		check:
			({ checkout, directory }) =>
			(guards) =>
				Effect.scoped(
					Effect.gen(function* () {
						const dir = yield* checkout
						const scratch = yield* directory
						const started = `${scratch}/started`
						const searchPath = yield* Effect.orDie(Config.String("PATH"))
						const ended = yield* programEnded(
							[cutShortProgram(dir), String(guards), started],
							neverAnsweringSs(scratch, started, searchPath),
							`${scratch}/report`
						)
						assert.deepEqual(
							ended,
							{ code: 0, signal: null, said: "" },
							"the program ends on its own with its work, nothing holding it open, its status 0"
						)
					})
				),
		oracle: {
			kind: "specification",
			name: "a process ends once its own work has, whatever reading of the socket table its interrupted guards asked for is still out: once its work has returned and its closes have run, no referenced handle holds it open (its end, waited on, never timed)"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/backends.ts",
				original:
					"\t\tconst withdraw = reader.enter((table) => resume(Effect.succeed(table)))\n\t\treturn Effect.sync(withdraw)\n",
				replacement: "\t\treader.enter((table) => resume(Effect.succeed(table)))\n",
				why: "An ask whose guard is interrupted is never withdrawn, as before lane TEARDOWN: its reading holds the process open until the helper answers it, so a run's process outlives its summary for as long as the helper takes over the stale asks (grizzle main, test/unit/lower/shapes: 240 s; REDS4's tests21 stopped by hand past 8 minutes), and here, with an `ss` that never answers, for ever; the program is held open past its work by the helper's pipe (PipeWrap), which it names."
			}
		]
	})

export const aServersRegistrationsStackSoLettingOneGoLeavesTheOthersStanding = property.exhaust(
	finite(registrationsGen),
	{
		box: "every script of one to five steps over one server, each a registrant registering it, or the oldest or the newest registrant still holding it letting it go",
		needs: {},
		situations: [
			"a registration let go under a newer one",
			"the newest registration let go over an older one"
		],
		check: (_, c) => (script) =>
			Effect.scoped(
				Effect.gen(function* () {
					const server = yield* lockedServer
					const held: Array<
						Readonly<{ carriers: Carriers; postmaster: ReturnType<typeof registerServerAt> }>
					> = []
					yield* Effect.addFinalizer(() =>
						Effect.sync(() => {
							for (const one of held) {
								serverLetGo(one.postmaster, one.carriers)
							}
						})
					)
					for (const [index, step] of script.entries()) {
						switch (step) {
							case "register": {
								const carriers: Carriers = () => Promise.resolve(new Map())
								held.push({
									carriers,
									postmaster: registerServerAt(server.socket, server.port, carriers)
								})
								break
							}
							case "let the oldest go":
							case "let the newest go": {
								const at = step === "let the oldest go" ? 0 : held.length - 1
								const going = held[at]
								if (going !== undefined) {
									if (held.length > 1) {
										c.note(
											at === 0
												? "a registration let go under a newer one"
												: "the newest registration let go over an older one"
										)
									}
									held.splice(at, 1)
									serverLetGo(going.postmaster, going.carriers)
								}
								break
							}
						}
						const newest = held[held.length - 1]
						const asked = carriersAt(server.postmaster)
						assert.ok(
							newest === undefined
								? Option.isNone(asked)
								: Option.exists(asked, (carriers) => carriers === newest.carriers),
							`after step ${index + 1} of ${Arr.join(script, ", ")}: a guard asks the newest registration still held (${held.length} held), none where none is`
						)
					}
				})
			),
		oracle: {
			kind: "specification",
			name: "a server's registrations stack: a guard asks the newest one still held, so letting one go, whichever, leaves every other standing, and none is asked once all are let go"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/backends.ts",
				original: "\t\t\tservers.set(postmaster, [...(servers.get(postmaster) ?? []), carriers])\n",
				replacement: "\t\t\tservers.set(postmaster, [carriers])\n",
				why: "A server's registration replaces its others, as one did in this lane's first scoped monitors: a property's own cluster layer, registering the member its worker's layer registered, lets the server go as it closes, and every property after it on that worker asks no carrier (resources.test.ts carriedFromItsNaming read 0 ms carried in a whole run of the module); letting the newest go leaves none asked."
			},
			{
				file: "packages/testing/src/runner/backends.ts",
				original:
					"\t\tconst left = Arr.filter(servers.get(registered) ?? [], (held) => held !== carriers)\n",
				replacement: "\t\tconst left: ReadonlyArray<Carriers> = []\n",
				why: "Letting one registration go lets every registration of the server go: a property's own layer, closing, takes the worker's registration with it; letting the oldest go under a newer one leaves none asked."
			}
		]
	}
)
