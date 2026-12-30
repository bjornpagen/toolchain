import { Effect, FileSystem } from "effect"
import { element, finite } from "#gen.ts"
import {
	consumerIn,
	type ConsumerFiles,
	KEYED_LINK,
	manifestOf,
	runnerConfigOf
} from "#runner/consumer.fixtures.ts"
import { runIn } from "#runner/reuse.fixtures.ts"

/**
 * What the kept verdict's property (kept.test.ts) runs: a consumer package whose one property walks a browser, with a
 * server in its worker's own process that answers with a file beside the property, run twice by `toolchain-test run`.
 */

/**
 * What changes between the two runs: nothing, or the page's file or one more beside it, which no module loads and
 * whose directory the server names in its `reads`.
 */
const CHANGES = ["nothing", "the page", "a file more"] as const

/** Every case: each change. */
export const pageChanges = finite((source) => source.draw(element(CHANGES)))

/**
 * What the consumer's run may spend.
 *
 * @limitKind measured
 * @owner the testing library's fixtures
 * @unit milliseconds of CPU (runner/usage.ts UsageReport run), and modules of one import on a worker
 * @scope each `toolchain-test run` of the kept verdict's consumer
 * @evidence the run's own usage line of `toolchain-test run` in the consumer this module writes
 * @observed 2026-12-30
 * @environment metis-box, AWS Graviton (Neoverse-V3), 64 arm64 CPUs; Node 26.15.1; Chrome 159; load average 30
 * @workload the consumer's one property, its walks on one worker, its Chrome the run need's child
 * @result under 4,000 ms and 400 modules
 * @decision 20,000 ms and 1,000 modules: a loaded machine's caches included
 * @revalidate a change to the consumer's property, or to what the browser's entry imports
 */
const BUDGET = { run: 20_000, modules: 1_000 } as const

const PAGE = `<!doctype html><title>Kept</title><p data-fact="state">here</p>\n`

const WALK = `import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { Effect, Option, Schema } from "effect"
import { browsed, chance, type Server } from "@bjornpagen/testing/browser"
import { property } from "@bjornpagen/testing/property"

const pages = new URL("./pages", import.meta.url).pathname

const app: Server<number, undefined> = {
	key: "kept",
	budget: 2_000,
	shared: { key: "kept page", budget: 1_000, value: Schema.Finite, open: () => {
		const text = readFileSync(pages + "/index.html", "utf8")
		const server = createServer((_, response) => { response.setHeader("content-type", "text/html"); response.end(text) })
		return Effect.acquireRelease(
			Effect.callback<number>((resume) => { server.listen(0, "127.0.0.1", () => resume(Effect.succeed((server.address() as { port: number }).port))) }),
			() => Effect.sync(() => { server.close(); server.closeAllConnections() })
		)
	} },
	reads: () => [pages],
	open: (port) => Effect.succeed(() => Effect.succeed({
		port, routes: new Map(), waiting: Effect.succeed(0), handle: undefined,
		parties: [{ name: "kept", set: () => Effect.void, next: Effect.succeed(Option.none()), settle: Effect.succeed(0) }]
	}))
}

export const walked = property.explore(chance, {
	needs: { stand: browsed(app) },
	situations: [],
	check: ({ stand }) => (drawn) => Effect.gen(function* () {
		const it = yield* (yield* stand).begin({ chance: drawn, start: Date.UTC(2027, 0, 4) })
		const person = yield* it.browser.person({ width: 1280, height: 800, scale: 1, hands: "mouse", timezone: "America/Chicago", language: "en-US", ahead: 0, app: "chrome" })
		const tab = yield* person.tab("/")
		const { facts } = yield* tab.look
		return facts["state"] === "here" ? undefined : yield* Effect.die("not here")
	}),
	oracle: { kind: "specification", name: "the page is here" },
	kept: [],
	budget: { floor: 2, steered: 0, rotating: 0, shrink: 2, window: 64, series: 1 },
	kills: []
})
`

const files: ConsumerFiles = [
	["package.json", manifestOf(KEYED_LINK)],
	["test.config.ts", runnerConfigOf(BUDGET)],
	["test/pages/index.html", PAGE],
	["test/walk.test.ts", WALK]
]

/** The consumer run twice in `directory`, with the library of the checkout at `library`, `change` made in between. */
export const keptOver = (directory: string, library: string, change: (typeof CHANGES)[number]) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const consumer = `${directory}/consumer`
		const homes = { XDG_CACHE_HOME: `${directory}/cache`, XDG_STATE_HOME: `${directory}/state` }
		yield* consumerIn(consumer, KEYED_LINK, library, files)
		const first = yield* runIn(consumer, homes)
		if (change !== "nothing") {
			const file = change === "the page" ? "index" : "more"
			yield* fs.writeFileString(`${consumer}/test/pages/${file}.html`, `${PAGE}<p>More</p>\n`)
		}
		const second = yield* runIn(consumer, homes)
		return { first, second }
	})
