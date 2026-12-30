import { Array as Arr, Effect, Schema, String as Str } from "effect"
import { element, finite } from "#gen.ts"
import type { CheckoutDir } from "#mutate/checkout.ts"
import { ran } from "#runner/consumer.fixtures.ts"

/**
 * What the guard property (observe.test.ts) runs: one act of a property's code, made in a unit's window of a fresh
 * Node process that installs the checkout's guard (runner/observe.ts) as a worker does, and what the guard made of it.
 */

/**
 * One act: connecting to a socket the run's own server listens at (one the guard was told of), to another's, or to one
 * the process listens at under a directory it made (as a compiler's API server it started listens); connecting to a
 * loopback port, or fetching from one, the process's own server listens at, or the guard was told is its own and may be
 * told is no longer; reading
 * a file's bytes; probing a path that is not there; resolving a path through realpath's callback form, which walks it
 * with lstat, stat and readlink; reading a symbolic link's text; reading a file's status; reading what the process made
 * itself; starting a child process that reads a file (cat, which the guard traces under strace once given its reader);
 * or starting one that reads a file and is still running as the unit ends, a Node child (which records its own reads)
 * or cat (traced), as a worker keeps a child of its own across its units (a compiler's server, native or Node).
 */
const ACTS = [
	"a connection to the run's own server",
	"a connection to another server",
	"a connection to a socket under its own directory",
	"a connection to a port its own server listens at",
	"a fetch from its own server",
	"a connection to a port it was told is its own",
	"a connection to a port no longer its own",
	"a connection to a port that is not its own",
	"a file's bytes read",
	"a path probed and absent",
	"a path resolved",
	"a link read",
	"a file's status read",
	"its own file read",
	"a child that reads a file",
	"a Node child that reads a file and outlives its unit",
	"a traced child that reads a file and outlives its unit"
] as const

type Act = (typeof ACTS)[number]

/** Every case: each act. */
export const acts = finite((source): Act => source.draw(element(ACTS)))

/**
 * Where a connection goes, by the kind of address a property's code names: a socket's path on disk, a host and its
 * port, or a name in Linux's abstract socket namespace, whose address begins with a NUL byte (unix(7)).
 */
const ADDRESSES = [
	"a socket's path",
	"a host and its port",
	"a name in the abstract namespace"
] as const

/** What an address is named after: one word, a name with a directory's separator in it, one with a space. */
const ADDRESS_NAMES = ["api", "toolchain-settle-drawer/p1f", "a server"] as const

/**
 * Every connection's target: each kind of address under each name, as the connection gives it (`given`) and as a
 * report's line must show it (`shown`): an abstract name with `@` for its NUL, as ss(8) shows one, any other as given.
 */
export const targets = finite((source): Readonly<{ given: string; shown: string }> => {
	const address = source.draw(element(ADDRESSES))
	const name = source.draw(element(ADDRESS_NAMES))
	switch (address) {
		case "a socket's path":
			return { given: `/run/${name}.sock`, shown: `/run/${name}.sock` }
		case "a host and its port":
			return { given: `${name}:5432`, shown: `${name}:5432` }
		case "a name in the abstract namespace":
			return { given: `\0${name}`, shown: `@${name}` }
	}
})

/**
 * What the guard made of an act: the keyable reads it drained of the case's own directory and of the run's PostgreSQL
 * (a child's reads of the machine's programs and libraries left out), by kind, and the observation it told, if any: a
 * child's by the command it names, any other by its kind (runner/observe.ts Observation).
 */
type Made = Readonly<{ reads: ReadonlyArray<string>; observed: string | null }>

/** What the program prints: the drained reads (`<kind> <path>`) and the observation told (Made), null where none was. */
const Printed = Schema.fromJsonString(
	Schema.Struct({ reads: Schema.Array(Schema.String), observed: Schema.NullOr(Schema.String) })
)

/** The program's body for `act`, which runs in the open window; `data` a file it reads, `here` a directory of its own. */
const actText = (act: Act): string => {
	switch (act) {
		case "a connection to the run's own server":
			return "await connected(ownSocket)"
		case "a connection to another server":
			return "await connected(otherSocket)"
		case "a connection to a socket under its own directory":
			return "fs.mkdirSync(here + '/served'); const own = await listening(here + '/served/api.sock'); await connected(here + '/served/api.sock'); own.close()"
		case "a connection to a port its own server listens at":
			return "const own = await listening(0); await connected(own.address().port); own.close()"
		case "a fetch from its own server":
			return "const own = http.createServer((_, answer) => answer.end('x')); await new Promise((resolve) => own.listen(0, '127.0.0.1', resolve)); await (await fetch('http://c1.localhost:' + own.address().port + '/')).text(); own.closeAllConnections(); own.close()"
		case "a connection to a port it was told is its own":
			return "guardOwnPort(1); await refused(1)"
		case "a connection to a port no longer its own":
			return "guardOwnPort(1)(); await refused(1)"
		case "a connection to a port that is not its own":
			return "await refused(1)"
		case "a file's bytes read":
			return "fs.readFileSync(data)"
		case "a path probed and absent":
			return "fs.existsSync(data + '.absent')"
		case "a path resolved":
			return "await new Promise((resolve) => fs.realpath(data, () => resolve()))"
		case "a link read":
			return "fs.readlinkSync(pointer)"
		case "a file's status read":
			return "fs.statSync(data)"
		case "its own file read":
			return "fs.mkdirSync(here + '/made'); fs.writeFileSync(here + '/made/file', 'x'); fs.readFileSync(here + '/made/file')"
		case "a child that reads a file":
			return "child.spawnSync('cat', [data], { cwd: '/' })"
		case "a Node child that reads a file and outlives its unit":
			return "const kid = child.spawn(process.execPath, ['-e', \"require('node:fs').readFileSync(process.argv[1]); process.stdout.write('read\\\\n'); setInterval(() => {}, 1000)\", data], { cwd: '/', stdio: ['ignore', 'pipe', 'inherit'] }); await new Promise((resolve) => kid.stdout.once('data', resolve))"
		case "a traced child that reads a file and outlives its unit":
			return "const kid = child.spawn('cat', [data, '-'], { cwd: '/', stdio: ['pipe', 'pipe', 'inherit'] }); await new Promise((resolve) => kid.stdout.once('data', resolve))"
	}
}

/**
 * What the program does for `act` once the unit's reads are drained and its window closed: a child still running is
 * ended, and waited for, so what the guard makes of its end is told before the program prints.
 */
const afterText = (act: Act): string => {
	switch (act) {
		case "a Node child that reads a file and outlives its unit":
		case "a traced child that reads a file and outlives its unit":
			return "kid.kill(); await new Promise((resolve) => kid.once('exit', resolve))"
		case "a connection to the run's own server":
		case "a connection to another server":
		case "a connection to a socket under its own directory":
		case "a connection to a port its own server listens at":
		case "a fetch from its own server":
		case "a connection to a port it was told is its own":
		case "a connection to a port no longer its own":
		case "a connection to a port that is not its own":
		case "a file's bytes read":
		case "a path probed and absent":
		case "a path resolved":
		case "a link read":
		case "a file's status read":
		case "its own file read":
		case "a child that reads a file":
			return ""
	}
}

/**
 * The program a case runs: the guard installed first (its own module, from the checkout), its children's reader given
 * it, two socket servers listening outside any window, the run's own one told the guard; then one unit's window, `act`
 * made in it, the reads drained, and what it saw printed as JSON.
 */
const programOf = (checkout: CheckoutDir, act: Act): string => {
	const observe = process
		.getBuiltinModule("node:url")
		.pathToFileURL(`${checkout}/src/runner/observe.ts`).href
	const recorded = process
		.getBuiltinModule("node:url")
		.pathToFileURL(`${checkout}/src/runner/child-record.ts`).href
	return Arr.join(
		[
			`import { guardInstalled, guardWindow, guardDrain, guardServers, guardOwnPort, guardChildren } from "${observe}"`,
			"let observed = null",
			"guardInstalled((observation) => { observed = observed ?? (observation.kind === 'child' ? observation.command : observation.kind) })",
			`const { childReader } = await import("${recorded}")`,
			"guardChildren(childReader)",
			'const fs = await import("node:fs")',
			'const net = await import("node:net")',
			'const http = await import("node:http")',
			'const child = await import("node:child_process")',
			"const here = process.argv[2]",
			"const data = here + '/data.txt'",
			"const pointer = here + '/pointer'",
			"const ownSocket = here + '/own.sock'",
			"const otherSocket = here + '/other.sock'",
			"const listening = (path) => new Promise((resolve) => { const server = net.createServer((socket) => socket.end()); server.listen(path, () => resolve(server)) })",
			"const servers = [await listening(ownSocket), await listening(otherSocket)]",
			"guardServers({ addresses: [ownSocket], holds: [] })",
			"const connected = (path) => new Promise((resolve) => { const socket = net.connect(path, () => { socket.destroy(); resolve() }) })",
			"const refused = (port) => new Promise((resolve) => net.connect(port, '127.0.0.1').on('error', () => resolve()))",
			"guardWindow({ kind: 'open', property: 'planted' })",
			actText(act),
			"const reads = guardDrain().reads.filter((read) => read.kind === 'postgres' || read.path.startsWith(here)).map((read) => read.kind + ' ' + read.path.replace(here, '<here>'))",
			"guardWindow({ kind: 'closed' })",
			afterText(act),
			"for (const server of servers) server.close()",
			"console.log(JSON.stringify({ reads, observed }))",
			""
		],
		"\n"
	)
}

/**
 * The program's unit `unit` stopped, should it still run (`systemctl --user stop`, its exit not judged: a unit that
 * ended is collected already): a case ended before its program, judged hung or interrupted, ends its client alone,
 * and the unit, no process of the case's, ran on, its program and its children with it (a leaked program of the traced
 * child's case, found running after its case's verdict, 2026-11-30).
 */
const unitStopped = (directory: string, unit: string) =>
	Effect.ignore(ran(directory, "systemctl", ["--user", "stop", unit], {}))

/**
 * What the guard of a fresh process made of `act`, made in a unit's window (programOf), a child's reads as the bytes it
 * read (its probes are its program's own way to read them), in a directory of the case's own
 * (`directory`, its data file written there first), the checkout's guard at `checkout` (Checkout.dir, so a kill's
 * mutant is what it loads). The process runs as a transient unit of systemd's, no descendant of the worker that runs the
 * case, whose own guard would trace it, and a process has one tracer; the unit is stopped as the case ends (unitStopped).
 */
export const madeOf = (directory: string, checkout: CheckoutDir, act: Act) =>
	Effect.gen(function* () {
		const fs = process.getBuiltinModule("node:fs")
		fs.writeFileSync(`${directory}/data.txt`, "data\n")
		fs.rmSync(`${directory}/pointer`, { force: true })
		fs.symlinkSync("data.txt", `${directory}/pointer`)
		fs.writeFileSync(`${directory}/program.mjs`, programOf(checkout, act))
		const unit = `observe-fixtures-${process.getBuiltinModule("node:crypto").randomBytes(4).toString("hex")}.service`
		const [, stdout, stderr] = yield* ran(
			directory,
			"systemd-run",
			[
				"--user",
				"--quiet",
				"--wait",
				"--pipe",
				"--collect",
				`--unit=${unit}`,
				`--working-directory=${directory}`,
				"--",
				process.execPath,
				"--disable-warning=ExperimentalWarning",
				`${directory}/program.mjs`,
				directory
			],
			{}
		).pipe(Effect.ensuring(unitStopped(directory, unit)))
		const printed = yield* Effect.mapError(
			Schema.decodeEffect(Printed)(Str.trim(stdout)),
			(error) => `the program printed no report (${error.message}): ${stdout} ${stderr}`
		)
		return {
			reads:
				act === "a child that reads a file" ||
				act === "a Node child that reads a file and outlives its unit" ||
				act === "a traced child that reads a file and outlives its unit"
					? Arr.filter(printed.reads, Str.startsWith("file "))
					: printed.reads,
			observed: printed.observed
		} satisfies Made
	}).pipe(Effect.orDie)

/**
 * What the guard must make of `act`, by the specification: a connection to the run's own server a read of the
 * PostgreSQL that serves it, to one under the process's own directory nothing, to a loopback port its own server listens
 * at or it was told is its own nothing, for as long as it is, to another an observation; a file's bytes a read of the file, an absent path's probe a read
 * of its presence, a path's resolution a read of where it resolves to and nothing of realpath's own walk of it, a link's
 * text a read of the link; a file's status an observation, which no key holds; what the process made itself nothing at
 * all; a child's reads, under strace, reads of what it read (the file among them); a child still running as its unit
 * ends, Node or traced, its reads so far, read off its record or its trace at the drain, and nothing told as it ends
 * after.
 */
export const expectedOf = (act: Act): Made => {
	switch (act) {
		case "a connection to the run's own server":
			return { reads: ["postgres "], observed: null }
		case "a connection to another server":
			return { reads: [], observed: "network" }
		case "a connection to a socket under its own directory":
			return { reads: [], observed: null }
		case "a connection to a port its own server listens at":
			return { reads: [], observed: null }
		case "a fetch from its own server":
			return { reads: [], observed: null }
		case "a connection to a port it was told is its own":
			return { reads: [], observed: null }
		case "a connection to a port no longer its own":
			return { reads: [], observed: "network" }
		case "a connection to a port that is not its own":
			return { reads: [], observed: "network" }
		case "a file's bytes read":
			return { reads: ["file <here>/data.txt"], observed: null }
		case "a path probed and absent":
			return { reads: ["presence <here>/data.txt.absent"], observed: null }
		case "a path resolved":
			return { reads: ["resolution <here>/data.txt"], observed: null }
		case "a link read":
			return { reads: ["link <here>/pointer"], observed: null }
		case "a file's status read":
			return { reads: [], observed: "read" }
		case "its own file read":
			return { reads: [], observed: null }
		case "a child that reads a file":
		case "a Node child that reads a file and outlives its unit":
		case "a traced child that reads a file and outlives its unit":
			return { reads: ["file <here>/data.txt"], observed: null }
	}
}
