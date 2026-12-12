/**
 * A cluster's families at checkouts (pg/family.ts), in homes of the case's own (a scratch directory: never the
 * account's families' state, data or port claims, which a mutant of collection would otherwise remove), with no server
 * started: checkouts apart are families apart, which claim ports apart even when they claim at once, each family's own
 * ports read back as it claimed them and claimed again as they are; and the collection of families removes every family
 * whose checkout is gone, its folder deleted or a workspace forgotten whose folder lingers (a `.git` file naming a git
 * directory that is gone), its data, port claims and state with it, and keeps every family of a checkout that is one (a
 * clone's `.git` directory, a worktree's `.git` file naming its git directory, a folder under no `.git`) and every
 * family that records no checkout whole, every state of another cluster's family whole whatever it records, and every
 * family in homes it was not given whole (a second scratch home standing in for the account's). Each case's families
 * are of a case cluster's unit. Oracle: the specification, stated in the checks.
 */
import { Array as Arr, Effect, Option, Order } from "effect"
import { assert } from "#assert.ts"
import { element, finite, int } from "#gen.ts"
import {
	checkoutLayout,
	checkoutPlaces,
	type CheckoutKind,
	countingReader,
	FOREIGN_LISTENER,
	familyOfKind,
	kinds,
	leftOf,
	MACHINE_PORT,
	OWN_LISTENER,
	portMachineAt,
	portMachines,
	scratchCheckout,
	scratchHomes,
	step,
	UNIT_CGROUP
} from "#pg/family.fixtures.ts"
import {
	checkoutAt,
	checkoutOfPath,
	checkoutRecorded,
	familiesCollected,
	familyOf,
	listenersIn,
	portsClaimed,
	portsHeld,
	unitSocketsIn
} from "#pg/family.ts"
import { clusterOf, removedAtEnd } from "#pg/settle.fixtures.ts"
import { property } from "#property.ts"
import { testWorkers } from "#workers.ts"

/** How many families claim at once, and how many members' ports each claims. */
type Claiming = Readonly<{ families: number; members: number }>

export const familiesClaimApart = property.exhaust(
	finite((source): Claiming => ({
		families: source.draw(int(1, 4)),
		members: source.draw(int(1, 3))
	})),
	{
		box: "one to four families claiming at once, each claiming one to three members' ports",
		needs: {},
		situations: ["several families claiming at once", "a family of several members"],
		check:
			(_resources, c) =>
			({ families, members }) =>
				Effect.scoped(
					Effect.gen(function* () {
						if (families > 1) {
							c.note("several families claiming at once")
						}
						if (members > 1) {
							c.note("a family of several members")
						}
						const cluster = yield* clusterOf({ tls: true, spread: false, room: true })
						yield* removedAtEnd(cluster)
						const from = cluster.network.kind === "tls" ? cluster.network.from : 0
						const homes = yield* scratchHomes
						const checkouts = yield* Effect.forEach(
							Array.from({ length: families }),
							() => scratchCheckout
						)
						const drawn = Arr.map(checkouts, (checkout) =>
							familyOf(cluster, checkout, homes, testWorkers)
						)
						const again = Arr.map(checkouts, (checkout) =>
							familyOf(cluster, checkout, homes, testWorkers)
						)
						yield* Effect.forEach(drawn, (family) => checkoutRecorded(family, step(family)), {
							discard: true
						})
						const claimed = yield* Effect.forEach(
							drawn,
							(family) => portsClaimed(family, members, from, step(family)),
							{ concurrency: "unbounded" }
						)
						const held = yield* Effect.forEach(drawn, portsHeld)
						const reclaimed = yield* Effect.forEach(drawn, (family) =>
							portsClaimed(family, members, from, step(family))
						)
						const all = Arr.flatten(claimed)
						assert.deepEqual(
							{
								names: new Set(Arr.map(drawn, (family) => family.name)).size,
								sameCheckoutSameName: Arr.map(again, (family) => family.name),
								distinctPorts: new Set(all).size,
								fromTheFirst: Arr.every(all, (port) => port >= from),
								held,
								reclaimed
							},
							{
								names: families,
								sameCheckoutSameName: Arr.map(drawn, (family) => family.name),
								distinctPorts: families * members,
								fromTheFirst: true,
								held: Arr.map(claimed, (ports, at) =>
									Arr.sort(
										Arr.map(ports, (port, index): readonly [string, number] => [
											`${Arr.getUnsafe(drawn, at).name}-${index}`,
											port
										]),
										Order.mapInput(Order.Number, ([, port]: readonly [string, number]) => port)
									)
								),
								reclaimed: claimed
							}
						)
					})
				),
		oracle: {
			kind: "specification",
			name: "two checkouts of one cluster are two families, one checkout one; families claiming at once hold distinct ports, each from the spec's first; a family reads back the ports its members claimed, each by its member's name, and claims the same again"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/pg/family.ts",
				original: `\t\t\t\tfs.writeFileString(\`\${directory}/\${port}\`, \`\${name}\\n\`, { flag: "wx" })\n`,
				replacement: `\t\t\t\tfs.writeFileString(\`\${directory}/\${port}\`, \`\${name}\\n\`, { flag: "w" })\n`,
				why: "A claim overwrites one another family made between its look and its write, so two families claiming at once take one port, and the second member's server cannot bind it; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\t\t\t\t\t\tOption.liftPredicate(Str.trim(text), memberOf(family)),\n",
				replacement: "\t\t\t\t\t\t\tOption.some(Str.trim(text)),\n",
				why: "A family reads every family's claims as its own, so its members take another family's ports and two families' members bind one; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: `\treturn UnitName(\`\${cluster.unit}-\${Str.slice(0, keyDigits)(digest)}\`)\n`,
				replacement: `\treturn UnitName(\`\${cluster.unit}-\${Str.slice(0, 0)(digest)}\`)\n`,
				why: "A family is named by its cluster alone, so every checkout reaches one family, trunk's and every lane's runs on one cluster's SSI LWLocks (2026-11-22: 54 to 75% of its busy backends waiting on them); the property fails."
			}
		]
	}
)

export const goneFamiliesCollected = property.exhaust(
	finite((source): CheckoutKind => source.draw(element(kinds))),
	{
		box: "a family of each kind of checkout: deleted, forgotten, a package inside a workspace, a worktree, a clone, a plain folder, unrecorded",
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
					const another = yield* familyOfKind(other, homes, "deleted", from)
					const account = yield* scratchHomes
					const elsewhere = yield* familyOfKind(cluster, account, "deleted", from)
					const collected = yield* familiesCollected(homes, cluster.unit)
					const left = yield* leftOf(family)
					const liveLeft = yield* leftOf(live)
					const anotherLeft = yield* leftOf(another)
					const elsewhereLeft = yield* leftOf(elsewhere)
					const gone = kind === "deleted" || kind === "forgotten" || kind === "package"
					assert.deepEqual(
						{
							collected: Arr.contains(collected, family.name),
							left,
							liveCollected: Arr.contains(collected, live.name),
							liveLeft,
							anotherLeft,
							elsewhereLeft
						},
						{
							collected: gone,
							left: gone
								? { state: false, data: false, claims: 0 }
								: { state: true, data: true, claims: 1 },
							liveCollected: false,
							liveLeft: { state: true, data: true, claims: 1 },
							anotherLeft: { state: true, data: true, claims: 1 },
							elsewhereLeft: { state: true, data: true, claims: 1 }
						}
					)
				})
			),
		oracle: {
			kind: "specification",
			name: "a family whose checkout's folder is deleted, or whose .git file names a git directory that is gone, is removed whole, state, data and claims; a family of a clone, a live worktree, a plain folder or of no recorded checkout is kept whole, and so is another live family's every claim, and another cluster's family whatever its checkout, and a family of its own cluster whose checkout is gone in homes it was not given (the account's, in production) whole"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/pg/family.ts",
				original:
					"\t\t\t\treturn Str.isNonEmpty(named) && (yield* exists(paths.resolve(at, named)))\n",
				replacement: "\t\t\t\treturn true\n",
				why: "A checkout with a .git file is live whatever its git directory, so a forgotten workspace whose folder lingers keeps its family's members running, their shared memory held, until a person deletes the folder; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original:
					"\t\tyield* Effect.forEach(gone, (name) => familyRemoved(homes, name), { discard: true })\n",
				replacement: "",
				why: "Collection removes nothing, so every lane's family outlives its workspace with its members running; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\t\t\t\tonNone: () => Effect.succeed(false),\n",
				replacement: "\t\t\t\t\tonNone: () => Effect.succeed(true),\n",
				why: "A family that records no checkout, a cluster of before families still in use, is removed by any settle; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\tconst ports = yield* claimsOf(homes, name)\n",
				replacement: "\t\tconst ports: ReadonlyArray<readonly [string, number]> = []\n",
				why: "A removed family's port claims are left, so its ports stay claimed by no family forever; the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\t\t\t\t\t\t([live, root]) => !live || root !== checkout\n",
				replacement: "\t\t\t\t\t\t\t([live]) => !live\n",
				why: "A family made at a package root, before checkouts were workspaces, is kept while the package's folder exists, its members running for good though no process reaches them again (metis, 2026-11-23: three families of one checkout); the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: `\t\t\t(name) => Str.startsWith(\`\${unit}-\`)(name) && familyKey.test(Str.slice(unit.length + 1)(name))\n`,
				replacement: "\t\t\t(name) => name !== claimsDirectory\n",
				why: "A settle collects every cluster's families, so one repository's settle stops and removes another's (PGFAMILY's own kill trial, 2026-11-22, run against the account's homes, removed den's, five lanes' and trunk's clusters); the property fails."
			}
		]
	}
)

export const checkoutsAreWorkspaces = property.exhaust(
	finite((source) => source.draw(element(checkoutPlaces))),
	{
		box: "a package of a pnpm workspace, nested or at its root, of a second workspace, of a repository with no workspace file, and a plain folder",
		needs: {},
		situations: [],
		check: () => (place) =>
			Effect.scoped(
				Effect.gen(function* () {
					const [from, expected] = place
					const root = yield* checkoutLayout
					const checkout = yield* checkoutOfPath(`${root}/${from}`)
					const cluster = yield* clusterOf({ tls: false, spread: false, room: true })
					const homes = yield* scratchHomes
					const ofPackages = Arr.map(["ws1/packages/a", "ws1/packages/b", "ws2/packages/a"], (at) =>
						Effect.map(
							checkoutOfPath(`${root}/${at}`),
							(resolved) => familyOf(cluster, resolved, homes, testWorkers).name
						)
					)
					const [a, b, other] = yield* Effect.all(ofPackages)
					assert.deepEqual(
						{ checkout, oneWorkspaceOneFamily: a === b, twoWorkspacesTwo: a !== other },
						{
							checkout: checkoutAt(`${root}/${expected}`),
							oneWorkspaceOneFamily: true,
							twoWorkspacesTwo: true
						}
					)
				})
			),
		oracle: {
			kind: "specification",
			name: "a place's checkout is the nearest directory above it holding pnpm-workspace.yaml, else the nearest holding .git, else the place itself; two packages of one workspace reach one family, two workspaces two"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\tconst workspace = yield* nearestHolding(path, workspaceMarker)\n",
				replacement:
					"\t\tconst workspace = yield* Effect.as(nearestHolding(path, workspaceMarker), Option.some(path))\n",
				why: "A checkout is the package root a process runs from, as it was, so each package of one workspace reaches a family of its own and every suite but the settled package's fails unsettled (metis, 2026-11-23: three families of one checkout); the property fails."
			},
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\t\tconst repository = yield* nearestHolding(path, repositoryMarker)\n",
				replacement: "\t\tconst repository = Option.none<string>()\n",
				why: "A repository with no workspace file is a checkout at each package, so its packages reach families of their own; the property fails."
			}
		]
	}
)

export const aPortsCheckReadsItsUnitsProcessesNeverTheMachines = property.exhaust(
	finite(portMachines),
	{
		box: "a machine of the member's own listener at its port, a foreign listener there or none, its unit running or not, beside ten or two hundred foreign processes of three sockets each",
		needs: {},
		situations: [],
		check: () => (machine) =>
			Effect.scoped(
				Effect.gen(function* () {
					const seen = yield* Effect.forEach([10, 200], (foreign) =>
						Effect.map(portMachineAt(machine, foreign), (roots) => {
							const counted = countingReader()
							const listening = listenersIn(counted.read, roots, MACHINE_PORT)
							const held = unitSocketsIn(
								counted.read,
								roots,
								machine.unitRuns ? Option.some(UNIT_CGROUP) : Option.none()
							)
							return {
								foreign: Arr.map(
									Arr.filter(listening, (listener) => !held.has(listener.inode)),
									(listener) => listener.inode
								),
								reads: counted.reads()
							}
						})
					)
					const [few, many] = seen
					assert.deepEqual(
						{ foreign: few?.foreign, same: few?.foreign, reads: few?.reads },
						{
							foreign: [
								...(machine.unitRuns ? [] : [OWN_LISTENER]),
								...(machine.foreignListens ? [FOREIGN_LISTENER] : [])
							],
							same: many?.foreign,
							reads: many?.reads
						},
						"the listeners outside the unit are the foreign one, and its own where its unit runs not, read in as many reads beside two hundred foreign processes as beside ten"
					)
				})
			),
		oracle: {
			kind: "specification",
			name: "a port's check reads the network's TCP tables, the member's unit's cgroup.procs and its processes' fds: the listeners no process of the unit holds are exactly the foreign ones (and its own where the unit runs not), and its reads grow with the unit's processes, never the machine's"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/pg/family.ts",
				original: "\treturn new Set(\n\t\tArr.flatMap(pids, (pid) =>\n",
				replacement:
					"\treturn new Set(\n\t\tArr.flatMap([...pids, ...read.entries(roots.proc)], (pid) =>\n",
				why: "A port's holder is found by walking every process of the machine, as `ss -Hltnp` did: a settle reads every process's fds (one call sat over twelve minutes under a worker's strace at 85d1c95b) and a foreign holder reads as the unit's; the property fails, the reads growing with the machine."
			}
		]
	}
)
