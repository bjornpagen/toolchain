import { Array as Arr, Effect, FileSystem, type Scope } from "effect"
import { boolean, type Gen } from "#gen.ts"
import {
	type CheckoutFamily,
	checkoutAt,
	checkoutRecorded,
	familyOf,
	type Homes,
	machineReader,
	type ProcReader,
	type ProcRoots,
	portsClaimed,
	portsHeld,
	stateOf
} from "#pg/family.ts"
import { testWorkers } from "#workers.ts"

/**
 * What the family properties (family.test.ts) draw and make: homes and checkouts of a case's own, in scratch
 * directories for the case's scope, never the account's; a family of each kind of checkout, made as settle leaves one
 * with no server; and what is left of a family after a collection.
 */

/** A step's name for the properties' own reads. */
export const step = (family: CheckoutFamily) => ({ cluster: family.name, doing: "the property" })

/** A scratch directory for the enclosing scope, at its real path. */
const scratch = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const made = yield* Effect.orDie(fs.makeTempDirectoryScoped({ prefix: "toolchain-family-" }))
	return yield* Effect.orDie(fs.realPath(made))
})

/** A checkout of the case's own, a scratch directory, at its real path. */
export const scratchCheckout = Effect.map(scratch, checkoutAt)

/** Homes of the case's own: a states and a data directory in a scratch directory. */
export const scratchHomes = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const root = yield* scratch
	const homes: Homes = { states: `${root}/state`, data: `${root}/data` }
	yield* Effect.forEach([homes.states, homes.data], (home) => Effect.orDie(fs.makeDirectory(home)))
	return homes
})

/**
 * What a family's checkout is: `deleted`, its folder gone; `forgotten`, a folder whose `.git` file names a git
 * directory that is gone (`jj workspace forget`, `git worktree prune`); `worktree`, a `.git` file naming a git directory
 * there; `package`, a package of a pnpm workspace, inside its checkout (a family made at a package root before checkouts
 * were workspaces); `clone`, a `.git` directory; `plain`, a folder under no `.git`; and `unrecorded`, a family whose
 * state records no checkout (a cluster of before families).
 */
export type CheckoutKind =
	| "deleted"
	| "forgotten"
	| "package"
	| "worktree"
	| "clone"
	| "plain"
	| "unrecorded"

export const kinds: ReadonlyArray<CheckoutKind> & Readonly<{ 0: CheckoutKind }> = [
	"deleted",
	"forgotten",
	"package",
	"worktree",
	"clone",
	"plain",
	"unrecorded"
]

/**
 * A family of `cluster` at a checkout of `kind` in `homes`, made as settle leaves one, with no server: its state's
 * checkout record (but an unrecorded one's), a member's data directory, as the workbench keeps a stopped member's on
 * disk, and a port claim from `from`.
 */
export const familyOfKind = (
	cluster: Parameters<typeof familyOf>[0],
	homes: Homes,
	kind: CheckoutKind,
	from: number
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const folder = yield* scratchCheckout
		if (kind === "package") {
			yield* Effect.orDie(fs.makeDirectory(`${folder}/packages/p`, { recursive: true }))
			yield* Effect.orDie(
				fs.writeFileString(`${folder}/pnpm-workspace.yaml`, "packages:\n  - packages/*\n")
			)
		}
		const checkout = kind === "package" ? checkoutAt(`${folder}/packages/p`) : folder
		const family = familyOf(cluster, checkout, homes, testWorkers)
		yield* Effect.orDie(fs.makeDirectory(stateOf(family), { recursive: true }))
		if (kind !== "unrecorded") {
			yield* checkoutRecorded(family, step(family))
		}
		yield* Effect.orDie(fs.makeDirectory(`${homes.data}/${family.name}-0`))
		yield* portsClaimed(family, 1, from, step(family))
		const gitdir = `${checkout}.gitdir`
		switch (kind) {
			case "deleted":
				yield* Effect.orDie(fs.remove(checkout, { recursive: true }))
				break
			case "forgotten":
				yield* Effect.orDie(fs.writeFileString(`${checkout}/.git`, `gitdir: ${gitdir}\n`))
				break
			case "worktree":
				yield* Effect.orDie(fs.makeDirectory(gitdir))
				yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(gitdir, { recursive: true })))
				yield* Effect.orDie(fs.writeFileString(`${checkout}/.git`, `gitdir: ${gitdir}\n`))
				break
			case "clone":
				yield* Effect.orDie(fs.makeDirectory(`${checkout}/.git`))
				break
			case "package":
			case "plain":
			case "unrecorded":
				break
		}
		return family
	})

/** What is left of `family`: its state, its member's data directory, and its claims. */
export const leftOf = (family: CheckoutFamily) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const exists = (path: string) => Effect.orElseSucceed(fs.exists(path), () => false)
		const state = yield* exists(stateOf(family))
		const data = yield* exists(`${family.homes.data}/${family.name}-0`)
		const claims = yield* portsHeld(family)
		return { state, data, claims: claims.length }
	})

/**
 * The layout of checkouts the checkout property (family.test.ts checkoutsAreWorkspaces) resolves, in a scratch
 * directory for the enclosing scope, at its real path: two pnpm workspaces of packages (one nested a level deeper), a
 * repository with no workspace file, and a plain folder.
 */
export const checkoutLayout = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const root = yield* scratch
	const directories = [
		"ws1/packages/a/deep",
		"ws1/packages/b",
		"ws2/packages/a",
		"repo/.git",
		"repo/packages/x",
		"plain/pkg"
	]
	yield* Effect.forEach(
		directories,
		(directory) => Effect.orDie(fs.makeDirectory(`${root}/${directory}`, { recursive: true })),
		{ discard: true }
	)
	yield* Effect.forEach(
		["ws1", "ws2"],
		(workspace) =>
			Effect.orDie(
				fs.writeFileString(
					`${root}/${workspace}/pnpm-workspace.yaml`,
					"packages:\n  - packages/*\n"
				)
			),
		{ discard: true }
	)
	return root
})

/** Each place the checkout property resolves from, and the checkout it is in, both relative to the layout's root. */
export const checkoutPlaces = [
	["ws1/packages/a", "ws1"],
	["ws1/packages/a/deep", "ws1"],
	["ws1/packages/b", "ws1"],
	["ws1", "ws1"],
	["ws2/packages/a", "ws2"],
	["repo/packages/x", "repo"],
	["plain/pkg", "plain/pkg"]
] as const

/** A machine a port's check reads: whether a listener foreign to the member's unit holds the port, whether its unit runs. */
export type PortMachine = Readonly<{ foreignListens: boolean; unitRuns: boolean }>

/** Every port machine, one case each. */
export const portMachines: Gen<PortMachine> = (source) => ({
	foreignListens: source.draw(boolean),
	unitRuns: source.draw(boolean)
})

/** The port a synthetic machine's listeners are at, and its four hex digits as /proc/net/tcp writes a local port. */
export const MACHINE_PORT = 6987
const MACHINE_PORT_HEX = "1B4B"

/** The inode of the member's own listener at the port, and of a foreign one. */
export const OWN_LISTENER = "111"
export const FOREIGN_LISTENER = "222"

/** The cgroup path of the synthetic member's unit, and the pids of its processes: its postmaster and one child. */
export const UNIT_CGROUP = "/user.slice/postgres@member-0.service"
const UNIT_PIDS = ["10", "11"] as const

/**
 * A synthetic machine under a directory of its own, removed with the scope: /proc/self/net/tcp holding the member's
 * listener at MACHINE_PORT (and a foreign one where `foreignListens`) beside a socket of each foreign process at another
 * port; the member's unit's processes (UNIT_PIDS, the postmaster holding OWN_LISTENER) and `foreign` processes of the
 * machine, each holding three sockets (the first foreign one FOREIGN_LISTENER); and the unit's cgroup.procs. Gives its
 * roots.
 */
export const portMachineAt = (
	machine: PortMachine,
	foreign: number
): Effect.Effect<ProcRoots, never, Scope.Scope> =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const fs = process.getBuiltinModule("node:fs")
			const os = process.getBuiltinModule("node:os")
			const path = process.getBuiltinModule("node:path")
			const root = fs.mkdtempSync(path.join(os.tmpdir(), "toolchain-port-"))
			const proc = path.join(root, "proc")
			const cgroups = path.join(root, "cgroup")
			const header =
				"  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n"
			const listener = (inode: string, uid: string) =>
				`   0: 0100007F:${MACHINE_PORT_HEX} 00000000:0000 0A 00000000:00000000 00:00000000 00000000  ${uid}        0 ${inode}\n`
			const foreignPids = Array.from({ length: foreign }, (_, at) => String(1000 + at))
			const connected = Arr.map(
				foreignPids,
				(pid) =>
					`   1: 0100007F:2710 0100007F:2711 01 00000000:00000000 00:00000000 00000000  1001        0 ${pid}0\n`
			)
			fs.mkdirSync(path.join(proc, "self", "net"), { recursive: true })
			fs.writeFileSync(
				path.join(proc, "self", "net", "tcp"),
				header +
					listener(OWN_LISTENER, "1000") +
					(machine.foreignListens ? listener(FOREIGN_LISTENER, "1001") : "") +
					Arr.join(connected, "")
			)
			fs.writeFileSync(path.join(proc, "self", "net", "tcp6"), header)
			const holds = (pid: string, inodes: ReadonlyArray<string>) => {
				fs.mkdirSync(path.join(proc, pid, "fd"), { recursive: true })
				Arr.forEach(inodes, (inode, fd) => {
					fs.symlinkSync(`socket:[${inode}]`, path.join(proc, pid, "fd", String(fd)))
				})
			}
			holds("10", [OWN_LISTENER, "500"])
			holds("11", ["501"])
			Arr.forEach(foreignPids, (pid, at) =>
				holds(pid, [at === 0 ? FOREIGN_LISTENER : `${pid}0`, `${pid}1`, `${pid}2`])
			)
			if (machine.unitRuns) {
				fs.mkdirSync(path.join(cgroups, UNIT_CGROUP), { recursive: true })
				fs.writeFileSync(
					path.join(cgroups, UNIT_CGROUP, "cgroup.procs"),
					`${Arr.join(UNIT_PIDS, "\n")}\n`
				)
			}
			return { root, roots: { proc, cgroups } }
		}),
		({ root }) =>
			Effect.sync(() =>
				process.getBuiltinModule("node:fs").rmSync(root, { recursive: true, force: true })
			)
	).pipe(Effect.map(({ roots }) => roots))

/** A ProcReader over the machine that counts every read it makes: the reader, and how many reads it has made. */
export const countingReader = (): Readonly<{ read: ProcReader; reads: () => number }> => {
	let reads = 0
	return {
		read: {
			text: (path) => {
				reads += 1
				return machineReader.text(path)
			},
			entries: (path) => {
				reads += 1
				return machineReader.entries(path)
			},
			link: (path) => {
				reads += 1
				return machineReader.link(path)
			}
		},
		reads: () => reads
	}
}
