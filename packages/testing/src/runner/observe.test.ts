/**
 * The guard (runner/observe.ts) sorts each act of a property's code made in a unit's window as its verdict depends on
 * it: a connection to the run's own server (one it was told of) is a keyable read of the PostgreSQL that serves it, one
 * to a socket under a directory the process made nothing (the server there its own child), and a connection to any
 * other an observation past every key; a file's bytes, an absent path's probe, a path's resolution
 * (realpath's own walk of it none of the property's) and a link's text are keyable reads of what they read; a file's
 * status is an observation, which no key holds; what the process made itself is nothing;
 * and a child process runs under strace, its reads keyable reads of the process (the file it reads among them); a child
 * still running as its unit ends, Node or traced, has its reads so far read off its record or its trace at the unit's
 * drain, and its end after tells nothing, so a worker may keep a compiler's server, native or Node, across its units. Each
 * case makes one act in a fresh Node process that installs the checkout's guard as a worker does (Checkout.dir, so a
 * kill's mutant is what it loads). Oracle: the specification, stated per act (observe.fixtures.ts expectedOf).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"
import { acts, expectedOf, madeOf, targets } from "#runner/observe.fixtures.ts"
import { observationText } from "#runner/observe.ts"

/**
 * A report's line of a connection a property made names its target in text a person and grep both read: a socket's
 * path and a host with its port as the connection gave them, and a name in Linux's abstract socket namespace (an
 * address that begins with a NUL byte) with `@` for that byte, so no line of a run's report holds a NUL. Oracle: the
 * specification, the way ss(8) and /proc/net/unix show an abstract name.
 */
export const aConnectionsLineHoldsNoNul = property.exhaust(targets, {
	box: "a connection observed past a property's key, to a socket's path, a host and its port or a name in the abstract namespace, each under three names",
	needs: {},
	situations: [],
	check: () => (target) =>
		Effect.sync(() => {
			assert.deepEqual(
				observationText({ kind: "network", call: "connect", target: target.given }),
				`it opened a connection to ${target.shown} (connect)`
			)
		}),
	oracle: {
		kind: "specification",
		name: "a connection's line names its target as given, an abstract socket's name with @ for its NUL byte as ss(8) shows it"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "return name === undefined ? target : `@${name}`",
			replacement: "return name === undefined ? target : target",
			why: "An abstract socket's name is printed with its NUL byte, so the log of a run that holds the line is a binary file to grep, which prints none of its lines: a gate's log read as holding no FAILED (lane STARTER, 2026-12-26); the abstract names fail."
		}
	]
})

export const theGuardSortsEachAct = property.exhaust(acts, {
	box: "one act in a unit's window: a connection to the run's own server, another's or one under its own directory, to a loopback port its own, told so, no longer so or another's, a fetch from its own, a file's bytes, an absent path's probe, a path's resolution, a link's text, a file's status, the process's own file, a child that reads a file, a Node child or a traced one that reads a file and outlives its unit",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(act) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const made = yield* madeOf(scratch, library, act)
				assert.deepEqual(made, expectedOf(act))
			}),
	oracle: {
		kind: "specification",
		name: "a connection to the run's own server is a read of its PostgreSQL, one under the process's own directory or to a loopback port of its own nothing, and any other an observation; bytes, an absent probe, a resolution, a link and a child's reads are keyable reads, a live child's as far as its record or its trace goes; a status is an observation; the process's own data is nothing"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "if (isOwn(target) || isOwnPort(target)) {",
			replacement: "if (isOwnPort(target)) {",
			why: "A connection to a socket under the process's own directory is an observation, so a worker that keeps a compiler's API server listening where it told it (grizzle's warm type checker) is unclean for life; the connection under its own directory fails."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: '\t\t\t\t\tserver.once("close", guardOwnPort(address.port))\n',
			replacement: "",
			why: "A connection to the process's own server over loopback is an observation, as before, so no property that starts a server of its own (every browser walk) is ever cached; the connection to its own port fails."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "\t\t\tif (!isOwnPort(fetchedFrom(args[0]))) {\n",
			replacement: "\t\t\tif (true) {\n",
			why: "A fetch from the process's own server is an observation, as before, so a property that asks its own server is never cached; the fetch fails."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "\t\t\tguard.ports.delete(port)\n",
			replacement: "",
			why: "A port once its own stays its own, so a connection to whatever listens there after a case ends is taken for its own and a verdict resting on another's server is cached; the port no longer its own fails."
		},
		{
			file: "packages/testing/src/runner/intercept.ts",
			original: '\t"--interruptible=waiting",\n',
			replacement: "",
			why: "strace ignores every fatal signal, as its default with a command and -o is, so a caller's kill of a traced child reaches only strace and the child runs on: the traced child that outlives its unit is never ended and its program waits for its exit for ever (toolchain census 8); the property fails."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "\t\tguard.servers.add(address)\n",
			replacement: "\t\tguard.servers.delete(address)\n",
			why: "The guard is never told the run's own servers, so a property's connection to its cluster's member is an observation and no property of the cluster is ever cached; the property fails."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original:
				'\t\t\t\ttraced({ kind: "postgres", path: "", outcome: "present" }, guard.collecting(), ownerNow())\n',
			replacement: "",
			why: "A connection to the run's own server keeps no read of the PostgreSQL that serves it, so a pass is kept across a rebuild of the server; the property fails."
		},
		{
			file: "packages/testing/src/runner/intercept.ts",
			original: '\t["stat", "inspects"],\n',
			replacement: '\t["stat", "probes"],\n',
			why: "A file's status is taken for its presence, so a property that reads a file's times is answered from the cache; the property fails."
		},
		{
			file: "packages/testing/src/runner/intercept.ts",
			original: '\t["realpath", "resolves"],\n',
			replacement: '\t["realpath", "inspects"],\n',
			why: "A path's resolution is taken for an act no key holds, so a property that resolves a path (a checkout's root, a module's real path) is never answered from the cache; the property fails."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: '\t\tconst runs = act === "resolves" ? inside : asIs\n',
			replacement: "\t\tconst runs = asIs\n",
			why: "realpath's own walk of its path (lstat on each component) counts as the property's, a status no key holds, so a property that resolves a path is never answered from the cache; the property fails."
		},
		{
			file: "packages/testing/src/runner/intercept.ts",
			original: '\t["readlink", "readsLink"],\n',
			replacement: '\t["readlink", "inspects"],\n',
			why: "A link's text is taken for an act no key holds, so a property that reads a link is never answered from the cache; the property fails."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: '\t\tif (isOwn(file)) {\n\t\t\treturn "none"\n\t\t}\n',
			replacement: "",
			why: "What the process made itself is traced, so a pass keeps a read of a scratch file that is gone by the next run, and never answers; the property fails."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "\t\tdrainedSoFar()\n",
			replacement: "",
			why: "A live child's record directory is read only once it exits, so what a child a worker keeps across its units read is no unit's that ran while it read; both children that outlive their unit fail, their reads of the file undrained."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "\t\t\t\tapplied(now.acts, now.observation)\n",
			replacement: "\t\t\t\tapplied({ reads: [], made: now.acts.made }, now.observation)\n",
			why: "A live child's record directory keeps none of its reads as the reader reads it so far, so what a traced child read is known only once it exits, as the guard read a traced child before (P-TSGO, 2026-12-01: a kept tsgo server made its worker unclean for life); the traced child that outlives its unit fails, its read of the file undrained."
		},
		{
			file: "packages/testing/src/runner/observe.ts",
			original: "\t\t\tguard.live.delete(pid)\n\t\t\twatch.ended()\n",
			replacement:
				'\t\t\tguard.live.delete(pid)\n\t\t\tif (guard.window.kind === "closed") {\n\t\t\t\twatch.dropped()\n\t\t\t\tobserved({ kind: "child", call: "outlived", command: "?" }, { kind: "property", property: "?" }, "?")\n\t\t\t\treturn\n\t\t\t}\n\t\t\twatch.ended()\n',
			why: "A child that ends after its unit's window is an observation of that unit, though every read it made was drained, so a property whose worker keeps a child is never cached; both children that outlive their unit fail."
		}
	]
})
