import { regex } from "arkregex"
import { Config, Effect, FileSystem, Path, Schema, type Scope, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { type Cdp, type CdpFailed, connected } from "#browser/cdp.ts"
import type { RunNeed } from "#property.ts"
import { processScratch } from "#resources/scratch.ts"
import { contentReadOf, NODE_SEEING } from "#runner/intercept.ts"
import { guardOwnPort, guardRecorded, unwatched } from "#runner/observe.ts"
import { NeedFailed } from "#runner/services.ts"
import { servantStarted } from "#runner/work.ts"

/**
 * Chrome for a run. The runner's own process starts it, outside every worker's guard and tracer, one for each worker
 * that asks: a Chrome makes 8 to 9 fresh contexts a second however many ask at once (its browser process is one
 * thread), so one for all workers would be the run's width. The run need is a door on a loopback port: a worker
 * connects, its Chrome starts, and its Chrome lives exactly as long as that connection, so a worker that dies however
 * it dies leaves none; and the runner's death ends every Chrome's debugging pipe, which ends the Chrome.
 */

const net = process.getBuiltinModule("node:net")
const crypto = process.getBuiltinModule("node:crypto")
const { StringDecoder } = process.getBuiltinModule("node:string_decoder")

/** What a worker needs to reach a Chrome of its own, and the certificate its case's proxies answer `https` with. */
const Chromes = Schema.Struct({
	port: Schema.Finite,
	/** A file each build of Chrome writes anew, small beside it: the verdicts rest on it. */
	build: Schema.String,
	key: Schema.String,
	certificate: Schema.String
})
export type Chromes = typeof Chromes.Type

const KEY = "@bjornpagen/testing/browser chromes"

const flagsOf = (profile: string, trusted: string, scale: string): ReadonlyArray<string> => [
	"--headless=new",
	`--force-device-scale-factor=${scale}`,
	"--remote-debugging-port=0",
	"--remote-debugging-pipe",
	`--user-data-dir=${profile}`,
	`--ignore-certificate-errors-spki-list=${trusted}`,
	"--enable-blink-features=ComputedAccessibilityInfo",
	"--disable-blink-features=AutomationControlled",
	"--webrtc-ip-handling-policy=disable_non_proxied_udp",
	"--no-first-run",
	"--no-default-browser-check",
	"--password-store=basic",
	"--disable-gpu",
	"--disable-auto-reload",
	"--disable-dinosaur-easter-egg",
	"--disable-background-networking",
	"--disable-background-timer-throttling",
	"--disable-backgrounding-occluded-windows",
	"--disable-renderer-backgrounding",
	"--disable-component-update",
	"--disable-component-extensions-with-background-pages",
	"--disable-client-side-phishing-detection",
	"--disable-default-apps",
	"--disable-extensions",
	"--disable-smooth-scrolling",
	"--disable-sync",
	"--disable-features=OptimizationHints,MediaRouter,Translate,NetworkTimeServiceQuerying,HttpsUpgrades,AimEnabled,GlicActorUi,BackForwardCache,OverscrollHistoryNavigation",
	"about:blank"
]

/** Where a Chrome says it listens, on its standard error. */
const ADDRESS = regex("ws://\\S+\n")

const failed = (message: string): NeedFailed => NeedFailed.make({ need: KEY, message })

/** A Chrome started for the worker at the other end of `door`, ended with it. */
const startedFor = (
	door: import("node:net").Socket,
	binary: string,
	flags: ReadonlyArray<string>
): void => {
	const child = unwatched.spawn(binary, flags, {
		detached: true,
		stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"]
	})
	servantStarted(child)
	const end = (): void => {
		if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
			process.kill(-child.pid, "SIGKILL")
		}
	}
	const decoder = new StringDecoder("utf8")
	let said = ""
	child.stderr?.on("data", (bytes: Buffer) => {
		if (said === "answered") {
			return
		}
		said += decoder.write(bytes)
		const found = ADDRESS.exec(said)
		if (found !== null) {
			said = "answered"
			door.write(found[0])
		}
	})
	child.on("error", () => door.destroy())
	child.on("exit", () => door.destroy())
	door.on("error", () => door.destroy())
	door.on("close", end)
}

/** A key and a certificate of the run's own, and the pin by which its Chromes trust that certificate and no other. */
const certified = (
	directory: string
): Effect.Effect<
	Readonly<{ key: string; certificate: string; pin: string }>,
	NeedFailed,
	FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const [keyFile, certificateFile] = [`${directory}/key`, `${directory}/certificate`]
		const code = yield* spawner.exitCode(
			ChildProcess.make(
				"openssl",
				[
					...Str.split(
						"req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650",
						" "
					),
					"-subj",
					"/CN=case",
					"-keyout",
					keyFile,
					"-out",
					certificateFile
				],
				{ stdout: "ignore", stderr: "ignore" }
			)
		)
		if (code !== 0) {
			return yield* failed(`openssl made no certificate: exit ${String(code)}`)
		}
		const [key, certificate] = yield* Effect.all([
			fs.readFileString(keyFile),
			fs.readFileString(certificateFile)
		])
		const spki = new crypto.X509Certificate(certificate).publicKey.export({
			type: "spki",
			format: "der"
		})
		return { key, certificate, pin: crypto.createHash("sha256").update(spki).digest("base64") }
	}).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error.message))))

/**
 * The CPU the run's opening of its door may take: a certificate and a listening socket; no Chrome is started by it.
 *
 * @limitKind measured
 * @owner the testing library (browser/chrome.ts chromes)
 * @unit milliseconds of CPU
 * @scope each open of the run need, once a run
 * @evidence ~/.cache/test-system/probe/two.mjs, whose openssl start is this open's one child
 * @observed 2026-12-29
 * @environment metis-box, AWS Graviton (Neoverse-V3), 64 arm64 CPUs; Node 26.13.1; Chrome 159; load average 40
 * @workload the probe's one certificate a start
 * @result under 60 ms, openssl's 10 ms among them
 * @decision 1,000 ms: Node's child process and a loaded machine's caches included
 * @revalidate another way to make the certificate
 */
const doorBudgetMillis = 1_000

/** The run's door to Chromes: opened once in the runner's process, its value the same for every worker. */
export const chromes: RunNeed<Chromes> = {
	key: KEY,
	budget: doorBudgetMillis,
	value: Chromes,
	open: () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const stated = yield* Config.String("CHROME_PATH").pipe(
				Config.withDefault("/opt/google/chrome/chrome")
			)
			const binary = yield* fs.realPath(stated)
			const scratch = yield* processScratch({ prefix: "toolchain-chrome-" })
			const { key, certificate, pin } = yield* certified(scratch)
			const doors = new Set<import("node:net").Socket>()
			let last = 0
			const server = net.createServer((door) => {
				last += 1
				doors.add(door)
				const profile = `${scratch}/${String(last)}`
				door.on("close", () => doors.delete(door))
				door.once("data", (scale) =>
					startedFor(door, binary, flagsOf(profile, pin, scale.toString("utf8")))
				)
			})
			const port = yield* Effect.acquireRelease(listening(server), () =>
				Effect.sync(() => {
					for (const door of doors) {
						door.destroy()
					}
					server.close()
				})
			)
			const path = yield* Path.Path
			const build = path.join(path.dirname(binary), "v8_context_snapshot.bin")
			return { port, build, key, certificate }
		}).pipe(
			Effect.mapError((error) =>
				error._tag === "NeedFailed" ? error : failed(`no Chrome: ${error.message}`)
			)
		)
}

/** The loopback port the kernel gives `server`. */
export const listening = (server: import("node:net").Server): Effect.Effect<number, NeedFailed> =>
	Effect.callback((resume) => {
		server.once("error", (error) => resume(Effect.fail(failed(error.message))))
		server.listen(0, "127.0.0.1", () => {
			const address = server.address()
			resume(
				typeof address === "object" && address !== null
					? Effect.succeed(address.port)
					: Effect.fail(failed("a listening socket has no port"))
			)
		})
	})

/**
 * This worker's connection to a Chrome of its own, started for it, which ends with the scope. Every screen of a Chrome
 * draws `scale` pixels to one of the page's: a scale set on a tab alone halves the window of a frame that is a process
 * of its own, so a device of another scale has another Chrome.
 */
export const chromeOf = (
	value: Chromes,
	scale: number
): Effect.Effect<Cdp, CdpFailed | NeedFailed, Scope.Scope> =>
	Effect.gen(function* () {
		guardRecorded(
			[contentReadOf(NODE_SEEING, "file", value.build, "present")],
			undefined,
			"the run's Chrome"
		)
		const told = (port: number) =>
			Effect.acquireRelease(
				Effect.sync(() => guardOwnPort(port)),
				(back) => Effect.sync(back)
			)
		yield* told(value.port)
		const door = yield* Effect.acquireRelease(
			Effect.sync(() => net.connect(value.port, "127.0.0.1")),
			(open) => Effect.sync(() => open.destroy())
		)
		const address = yield* Effect.callback<string, NeedFailed>((resume) => {
			door.setEncoding("utf8")
			door.write(String(scale))
			door.once("data", (line) => resume(Effect.succeed(Str.trim(String(line)))))
			door.once("error", (error) => resume(Effect.fail(failed(error.message))))
			door.once("close", () => resume(Effect.fail(failed("the run's Chrome did not start"))))
		})
		yield* told(Number(new URL(address).port))
		door.unref()
		return yield* connected(address)
	})
