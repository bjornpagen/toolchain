/**
 * How a process tree's backends are found (runner/backends.ts), over a /proc made to stand for the machine's
 * (backends.fixtures.ts procOf): a backend's parallel workers are the case's work, another backend's are not; the
 * kernel's socket tables are read only at a reading that meets a socket the tree opened since its last, each socket
 * classified once for its life; and a client of no backend costs no later reading a read. The Unix socket table's
 * readings (TableReader) are shared by every guard waiting on
 * them, one out at once, and hold the process open only while a guard waits: a process whose guards were cut short
 * while their reading was out ends with its own work (backends.fixtures.ts cutShortAsProgram).
 *
 * Oracles are stated per property.
 */
import { Array as Arr, Config, Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { finite, int } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import {
	backendPids,
	CASE,
	CASE_POSTMASTER,
	CLOSED,
	carrierOf,
	closedTablesOf,
	crowdedMachineOf,
	crowdsGen,
	cutShortProgram,
	eachItsCarrier,
	FOREIGN,
	firstMachineOf,
	firstReadings,
	firstTablesOf,
	foreignCaseMachine,
	guardsGen,
	LEADER,
	lockedServer,
	machineOf,
	neverAnsweringSs,
	opens,
	opensItsSecond,
	procOf,
	programEnded,
	reachedGen,
	readingsGen,
	readsOfScan,
	registrationsGen,
	SIBLING,
	SIBLING_BACKEND,
	scriptsGen,
	sinceTheFirstReading,
	staleClientsGen,
	staleMachineOf,
	tablesOf,
	tcpBackendsOf,
	tcpMachineOf,
	tcpTablesOf,
	treesGen,
	twoClientsMachine,
	twoClientsTables,
	untilTheNextReading,
	workerPid,
	workersGen
} from "#runner/backends.fixtures.ts"
import {
	type Carriers,
	carriersAt,
	carriersIn,
	ledgerAt,
	refreshed,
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
				const ledger = ledgerAt(root, root)
				yield* scanned(ledger, [CASE], Effect.succeedSome(tablesOf(FOREIGN)))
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
					const ledger = ledgerAt(root, root)
					const tables = Effect.succeedSome(tablesOf(FOREIGN))
					yield* Effect.forEach(
						Array.from({ length: counts.before }),
						() => scanned(ledger, [CASE], tables),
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
						() => scanned(ledger, [CASE], tables),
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
 * The carriers a server names for a tree's backends are that tree's, beside every other tree's one ledger watches:
 * whichever order the case's tree and a sibling's, each a client of one server, are refreshed in, each refreshed
 * tree's backend is carried by what the server named for it, the other tree's refresh after it notwithstanding. Each
 * refresh replaced every tree's carriers with its own, so in the pool's parent one worker's refresh left another
 * worker's case waiting behind a working holder carried by nothing (lane T-PARENT, 2026-12-01). Oracle: the
 * specification, over the ledger's carriers (carriersIn).
 */
export const eachTreesCarriersStandBesideTheOthers = property.exhaust(finite(treesGen), {
	box: "one to five refreshes of one ledger, each of the case's tree or of a sibling's, each tree a client of one server that names a carrier of its own for each backend, in every order",
	needs: {},
	situations: ["the trees interleaved"],
	check: (_, c) => (trees) =>
		Effect.scoped(
			Effect.gen(function* () {
				const root = yield* procOf(twoClientsMachine())
				const ledger = ledgerAt(root, root)
				ledger.servers.set(CASE_POSTMASTER, [eachItsCarrier])
				const tables = Effect.succeedSome(twoClientsTables())
				yield* Effect.forEach(
					trees,
					(ofTheCase) =>
						ofTheCase
							? refreshed(ledger, CASE, () => [CASE], tables)
							: refreshed(ledger, SIBLING, () => [SIBLING], tables),
					{ discard: true }
				)
				if (Arr.some(Arr.zip(trees, Arr.drop(trees, 1)), ([one, next]) => one !== next)) {
					c.note("the trees interleaved")
				}
				const carried = (refreshedOnce: boolean, backend: string) =>
					refreshedOnce ? [carrierOf(backend)] : []
				assert.deepEqual(
					{
						case: carriersIn(ledger, LEADER),
						sibling: carriersIn(ledger, SIBLING_BACKEND)
					},
					{
						case: carried(Arr.contains(trees, true), LEADER),
						sibling: carried(Arr.contains(trees, false), SIBLING_BACKEND)
					},
					"each refreshed tree's backend carried by what its server named for it"
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "a backend's carriers are those its server named at the last refresh of the tree it serves, whatever other trees' refreshes came after"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/backends.ts",
			original:
				"\t\tledger.carried.set(owner, new Map(Arr.flatMap(answers, (answer) => Arr.fromIterable(answer))))\n",
			replacement:
				"\t\tledger.carried.clear()\n\t\tledger.carried.set(owner, new Map(Arr.flatMap(answers, (answer) => Arr.fromIterable(answer))))\n",
			why: "Each refresh replaces every tree's carriers with its own, as it did: a sibling worker's refresh leaves the case's backend carried by nothing, and a case waiting behind a working holder reads no progress; the property fails once the trees interleave."
		}
	]
})

/** A guard of a script (backends.fixtures.ts ReadingStep): what had happened when it asked, its withdrawal, and where it is. */
type Asked = {
	readonly requestsBefore: number
	readonly answersBefore: number
	readonly withdraw: () => void
	state: "waiting" | "withdrawn" | Readonly<{ reading: number }>
}

/**
 * A socket a reading cannot tell yet is told by a later one: a case's session whose connect a reading met before the
 * postmaster accepted it, its peer's inode stated as 0, or met by a reading its helper could not make, or whose peer
 * the postmaster itself held, between its accept and its fork, is classified at the next reading that holds its peer
 * and its backend, and its backend is the case's from then on.
 */
export const aSocketNoReadingCouldTellIsToldByTheNext = property.exhaust(finite(firstReadings), {
	box: "a case holding one server's socket, read first by no reading (its helper gone), by one in which its peer is not accepted yet, by one whose dumps met it before and after its accept, or by one in which its postmaster holds its peer, its backend not forked yet, then by a reading of the whole table",
	needs: {},
	situations: [],
	check: () => (first) =>
		Effect.scoped(
			Effect.gen(function* () {
				const root = yield* procOf(firstMachineOf(first))
				const ledger = ledgerAt(root, root)
				yield* scanned(ledger, [CASE], Effect.succeed(firstTablesOf(first)))
				assert.deepEqual(
					backendPids(ledger, [CASE]),
					[],
					"no backend found before its peer and its backend are"
				)
				untilTheNextReading(root, first)
				yield* scanned(ledger, [CASE], Effect.succeedSome(tablesOf(FOREIGN)))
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
			original: "\t\t\tconst reading = yield* tables\n",
			replacement:
				'\t\t\tconst tabled = yield* tables\n\t\t\tconst reading = Option.orElseSome(tabled, () => tablesIn(""))\n',
			why: "A reading the helper could not make is a table of no socket, as its ended helper's empty answer was: every socket it was asked for is foreign for its life, so a case's sessions met then are never its tree's; the property fails on no reading, no backend found."
		},
		{
			file: "packages/testing/src/runner/backends.ts",
			original:
				'\treturn servers.holds(told.peer) ? Option.none() : Option.some({ kind: "foreign" })\n',
			replacement: '\treturn Option.some({ kind: "foreign" })\n',
			why: "A client whose peer the postmaster itself holds, between its accept and its fork, is foreign for its life: a session a reading met before its backend was forked is never its tree's, its backend's work no case's; the property fails on that first reading, no backend found."
		}
	]
})

/**
 * A client of no backend costs no later reading a read: a case holding a server's socket whose backend ended after the
 * reading that found it, or whose peer no backend holds (another user's server, a listener of another kind at a
 * PostgreSQL socket's path), reads at each of one to three readings after the one that finds so as many files as a
 * case holding a socket to no server, and no backend is its. Every reading of such a client read the servers' children
 * again and, its peer no backend's, every process of the machine, so a worker one of whose earlier properties left one
 * open read hundreds of files at each yielding case (lane N-TC-RUNNER's run of the package, 2026-12-09: 14,935 over 16
 * cases in case.test.ts aCaseReadsNoneOfItsDescriptors). Oracle: the specification, over the process's count of the
 * guards' reads (runner/backends.ts guardReads), each scan's counted run to its end at once (backends.fixtures.ts
 * readsOfScan).
 */
export const aClientOfNoBackendCostsALaterReadingNoRead = property.exhaust(
	finite(staleClientsGen),
	{
		box: "a case holding one server's socket whose backend ended after the reading that found it, or whose peer no backend holds, read one to three times after the reading that finds so, beside a case holding a socket to no server",
		needs: {},
		situations: [],
		check:
			() =>
			({ stale, later }) =>
				Effect.scoped(
					Effect.gen(function* () {
						const root = yield* procOf(staleMachineOf(stale))
						const ledger = ledgerAt(root, root)
						const foreignRoot = yield* procOf(foreignCaseMachine())
						const foreign = ledgerAt(foreignRoot, foreignRoot)
						const tables = tablesOf(FOREIGN)
						yield* scanned(ledger, [CASE], Effect.succeedSome(tables))
						yield* scanned(foreign, [CASE], Effect.succeedSome(tables))
						sinceTheFirstReading(root, stale)
						yield* scanned(ledger, [CASE], Effect.succeedSome(tables))
						yield* scanned(foreign, [CASE], Effect.succeedSome(tables))
						const reads = Array.from({ length: later }, () => ({
							client: readsOfScan(ledger, [CASE], tables),
							foreign: readsOfScan(foreign, [CASE], tables)
						}))
						assert.deepEqual(
							{
								reads: Arr.map(reads, (read) => read.client),
								backends: backendPids(ledger, [CASE])
							},
							{ reads: Arr.map(reads, (read) => read.foreign), backends: [] },
							`a client whose ${stale === "its backend ended" ? "backend ended" : "peer no backend holds"}: each later reading reads as many files as one of a socket to no server, and no backend is the case's`
						)
					})
				),
		oracle: {
			kind: "specification",
			name: "a client of no backend is foreign once a reading finds so: no later reading reads the servers' children or the machine's processes for it"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/runner/backends.ts",
				original:
					'\t\t\t\t\tif (client.kind === "served" && !ledger.known.has(backendKey(client.backend))) {\n',
				replacement: "\t\t\t\t\tif (false) {\n",
				why: "A client whose backend has ended stays its backend's: every later reading reads the servers' children again for it, as every reading read them and the machine's processes for a client of no backend; the property fails once its backend ended, each later reading reading more than one of a socket to no server."
			},
			{
				file: "packages/testing/src/runner/backends.ts",
				original:
					'\treturn servers.holds(told.peer) ? Option.none() : Option.some({ kind: "foreign" })\n',
				replacement: "\treturn Option.none()\n",
				why: "A client whose peer no backend holds is never told: every later reading reads the tables, the servers' children and the machine's processes for it again; the property fails where no backend holds its peer."
			}
		]
	}
)

/**
 * A reading that meets a client of a server reads that server's postmaster and children alone, its postmaster named by
 * the lock file beside its listener's socket, whatever else the machine runs: the first reading of a case holding one
 * server's socket reads as many files beside zero to two other servers of three backends each and zero to twenty
 * processes of no server's as on a machine of the case's server alone, and finds its backend. It read every process of
 * the machine to find the postmasters (~7,300 files and ~105 ms of CPU at 6,173 processes, load 800, 2026-12-11), and
 * kept every one it found, whose children each later reading of a served client then read (lane CONTENTION). Oracle:
 * the specification, over the process's count of the guards' reads (backends.fixtures.ts readsOfScan).
 */
export const aReadingReadsTheServersItsTreeReachesAlone = property.exhaust(finite(crowdsGen), {
	box: "the first reading of a case holding one server's socket, beside zero to two other servers of three backends each and zero, ten or twenty processes of no server's",
	needs: {},
	situations: [],
	check: () => (crowd) =>
		Effect.scoped(
			Effect.gen(function* () {
				const alone = yield* procOf(machineOf([]))
				const crowded = yield* procOf(crowdedMachineOf(crowd))
				const ledger = ledgerAt(crowded, crowded)
				const tables = tablesOf(FOREIGN)
				assert.deepEqual(
					{
						reads: readsOfScan(ledger, [CASE], tables),
						backends: backendPids(ledger, [CASE])
					},
					{ reads: readsOfScan(ledgerAt(alone, alone), [CASE], tables), backends: [LEADER] },
					"the reading reads the case's server alone, and finds its backend"
				)
			})
		),
	oracle: {
		kind: "specification",
		name: "a reading reads the postmasters its tree's sockets reach, named by their sockets' lock files, and their children, never the machine's other processes"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/backends.ts",
			original:
				"\tconst joined = Arr.filter(\n\t\tArr.dedupe(named),\n\t\t(postmaster) => !ledger.postmasters.includes(postmaster)\n\t)\n",
			replacement: "\tconst joined = postmastersAt(ledger.root)\n",
			why: "The postmasters are the machine's, every process read to find them, as they were: a reading beside other servers or idle processes reads each of them, and every later reading of a served client every server's children; the property fails on any crowd."
		}
	]
})

/**
 * A case's TCP sockets have the machine's processes read for no server of its tree's own, and once, never again, for
 * another's: a case that reaches servers of its own (each connection to a new one), another process's one server, or a
 * PostgreSQL server reads, as it opens its second connection, as many files beside zero to two other servers and zero to
 * twenty idle processes as beside none, and at its first connection too where the server is its own; its backends are a
 * PostgreSQL server's two and no other server's any. Each reading that met a new TCP socket read every process of the
 * machine, so a pool of browser walks, each opening a server of its own, stood at 15 walks a second at 16 workers and at
 * 32, its one main thread reading them (2026-12-28). Oracle: the specification, over the process's count of the guards'
 * reads (backends.fixtures.ts readsOfScan).
 */
export const aListenersHolderIsLookedForOnce = property.exhaust(finite(reachedGen), {
	box: "a case's first and second TCP connection, to servers of its own, one of another process's or one PostgreSQL server, beside zero to two other servers of three backends each and zero, ten or twenty processes of no server's",
	needs: {},
	situations: [],
	check:
		() =>
		({ reached, crowd }) =>
			Effect.scoped(
				Effect.gen(function* () {
					const tables = tcpTablesOf(reached)
					const readsOn = (beside: typeof crowd) =>
						Effect.map(procOf(tcpMachineOf(reached, beside)), (root) => {
							const ledger = ledgerAt(root, root)
							const first = readsOfScan(ledger, [CASE], tables)
							opensItsSecond(root, reached)
							const second = readsOfScan(ledger, [CASE], tables)
							return {
								first: reached === "servers of its own" ? first : "read for its listener",
								second,
								backends: backendPids(ledger, [CASE])
							}
						})
					const alone = yield* readsOn({ servers: 0, idle: 0 })
					const crowded = yield* readsOn(crowd)
					assert.deepEqual(
						crowded,
						{ ...alone, backends: tcpBackendsOf(reached) },
						`a case that reaches ${reached} reads as many files in a crowd as alone, and finds its backends`
					)
				})
			),
	oracle: {
		kind: "specification",
		name: "the machine's processes are read for a TCP listener once in its life, and never for one a process of the tree itself holds"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\t\t\t\t\t(process) => process.command !== FORMAT.postgres\n",
			replacement: '\t\t\t\t\t\t(process) => process.command === ""\n',
			why: "A listener of the tree's own is looked for in the machine's processes, so a case with a server of its own reads every one of them; the property fails."
		},
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\t\t!ledger.listeners.has(inode) &&\n",
			replacement: '\t\t\t!ledger.listeners.has("") &&\n',
			why: "A listener's holder is looked for at each connection to it, as it was: a case's second connection to another process's server reads every process of the machine; the property fails."
		},
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\tArr.some(socketsAt(root, pid), (inode) => listeners.includes(inode))\n",
			replacement: "\t\tArr.some([pid], (postmaster) => !listeners.includes(postmaster))\n",
			why: "Every postmaster of the machine is kept for one listener's sake, as it was, its descriptors read at every scan after; the property fails beside other servers."
		},
		{
			file: "packages/testing/src/runner/backends.ts",
			original: "\t\t.between(own.remote, own.local)",
			replacement: "\t\t.between(own.local, own.remote)",
			why: "A client's own socket is read as its peer, which no backend holds, so a session over TCP is no backend's; the property fails, the PostgreSQL server's backends not found."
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
				const ledger = ledgerAt(root, root)
				opens(root, CASE, CLOSED.socket)
				const tables = Effect.succeedSome(closedTablesOf(CLOSED))
				yield* Effect.forEach(
					Array.from({ length: readings }),
					() => scanned(ledger, [CASE], tables),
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
