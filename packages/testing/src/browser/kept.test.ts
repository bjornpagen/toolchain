/**
 * A walk's verdict is kept like any other: its Chrome is no child of the worker's that its tracer would follow, and
 * the loopback connections to that Chrome, to the case's proxy and to its server are no observation past the
 * property's key; and the files its server names are part of what the verdict rests on.
 */
import { Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { keptOver, pageChanges } from "#browser/kept.fixtures.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"

export const aWalksVerdictIsKept = property.exhaust(pageChanges, {
	box: "a consumer's browser walk run twice, nothing changed between, or its page's file, or one more beside it",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(change) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const runs = yield* keptOver(scratch, library, change)
				const ran = { passed: true, cached: 0, ran: 1 }
				assert.deepEqual(runs, {
					first: Option.some(ran),
					second: Option.some(change === "nothing" ? { passed: true, cached: 1, ran: 0 } : ran)
				})
			}),
	oracle: {
		kind: "specification",
		name: "a browser walk that passed is answered from the cache until a file its server names changes"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/browser/browser.ts",
			original: "\t\t\tEffect.sync(() => guardOwnPort(port)),\n",
			replacement: "\t\t\tEffect.sync(() => () => undefined),\n",
			why: "The guard is not told of a case's own server, so a walk's connections to it, all over loopback, are an observation past every key and no walk is ever answered from the cache; the property fails."
		},
		{
			file: "packages/testing/src/browser/chrome.ts",
			original: "\t\t\t\tEffect.sync(() => guardOwnPort(port)),\n",
			replacement: "\t\t\t\tEffect.sync(() => () => undefined),\n",
			why: "The guard is not told of the run's Chrome, so a walk's connection to it is an observation past every key; the property fails."
		},
		{
			file: "packages/testing/src/browser/chrome.ts",
			original: "\t\tyield* told(value.port)\n",
			replacement:
				'\t\tyield* told(value.port)\n\t\tprocess.getBuiltinModule("node:child_process").spawn("/opt/google/chrome/chrome", ["--headless=new", "--user-data-dir=/tmp/toolchain-chrome-followed", "--dump-dom", "about:blank"])\n',
			why: "A Chrome is a child of the worker's own, so its tracer follows every process of it, slows each of its calls and finds reads no key holds; the property fails."
		},
		{
			file: "packages/testing/src/browser/browser.ts",
			original: '\t\t\tcontentReadOf(NODE_SEEING, "directory", path, "present"),\n',
			replacement: "",
			why: "A directory the server names is kept as the files it had, so a walk is answered from the cache after its app got one more; the property fails."
		},
		{
			file: "packages/testing/src/browser/browser.ts",
			original: "Arr.flatMap(server.reads(shared), readsOf)",
			replacement: "Arr.flatMap([] as ReadonlyArray<string>, readsOf)",
			why: "What the server says it rests on is not kept with the verdict, so a walk is answered from the cache after its page changed; the property fails."
		}
	]
})
