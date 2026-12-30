/**
 * The browser layer (browser/browser.ts) on a small page and server of its own (browser.fixtures.ts), in a real Chrome:
 * every clock of a case is the case's own, its network and its chance come from its seed, what a page does wrong is a
 * fact a law reads, and nothing one case does to its tab, its server or its network reaches another's.
 */
import { Array as Arr, Effect } from "effect"
import { assert } from "#assert.ts"
import {
	BRANCH_NAMES,
	BRANCH_SCRIPT,
	DEED_NAMES,
	DEEDS,
	EMPTY,
	endings,
	faultsOf,
	hung,
	LAPTOP,
	MORNING,
	NO_TROUBLE,
	noteWalk,
	notes,
	ownChrome,
	passedBy,
	PHONE,
	plainNetworks,
	REFUSED,
	refusals,
	secondsPassed,
	sentUnder,
	WALK_BUDGET,
	walks,
	wild
} from "#browser/browser.fixtures.ts"
import { browsed, button, chance, label } from "#browser/browser.ts"
import { array, boolean, element, int } from "#gen.ts"
import { property } from "#property.ts"
import { perceptionOf } from "#runner/perceive.ts"

export const everyClockIsTheCases = property.explore(
	(source) => ({
		chance: source.draw(chance),
		steps: source.draw(array(int(1, 2_500), { min: 1, max: 5 }))
	}),
	{
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			(walk) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: walk.chance, start: MORNING })
					const person = yield* it.browser.person(LAPTOP)
					const page = yield* person.tab("/clocks")
					let passed = 0
					for (const step of walk.steps) {
						yield* it.clock.advance(step)
						passed += step
						const { facts } = yield* page.look
						assert.deepEqual(
							{
								page: facts["page"],
								worker: facts["worker"],
								service: facts["service"],
								faded: facts["faded"]
							},
							secondsPassed(passed)
						)
					}
					const trouble = yield* person.trouble
					assert.deepEqual(faultsOf(trouble), NO_TROUBLE)
				}),
		oracle: {
			kind: "specification",
			name: "a page, its worker, its service worker and its animation each say the second the case's clock came to"
		},
		kept: [],
		budget: WALK_BUDGET,
		kills: [
			{
				file: "packages/testing/src/browser/person.ts",
				original: '\t\t\t\ttell("Animation.setPlaybackRate", { playbackRate: 0 })\n',
				replacement: "",
				why: "A CSS animation runs by the machine's clock, so the page hears its end when the machine comes to it; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: '\tput(globalThis, "Date", DateOf)\n',
				replacement: "",
				why: "A page, its worker and its service worker read the machine's time; the property fails."
			}
		]
	}
)

export const theSameChanceIsTheSameRun = property.explore(walks, {
	needs: { stand: browsed(notes) },
	situations: [],
	check:
		({ stand }) =>
		(walk) =>
			Effect.gen(function* () {
				const begun = yield* stand
				const [first, again] = yield* Effect.all([
					Effect.scoped(noteWalk(begun, walk)),
					Effect.scoped(noteWalk(begun, walk))
				])
				assert.deepEqual(again, first)
			}),
	oracle: {
		kind: "universal",
		name: "a walk run again from its chance shows, sends and fails the same, to the byte"
	},
	kept: [],
	budget: WALK_BUDGET,
	kills: [
		{
			file: "packages/testing/src/browser/proxy.ts",
			original: "wiring.draw.below(state.to - state.from + 1)",
			replacement: "Math.floor(Math.random() * (state.to - state.from + 1))",
			why: "A slow answer's latency is the machine's chance and not the case's, so a walk run again saves at another instant; the property fails."
		}
	]
})

export const theScreensRefusalIsChromes = property.exhaust(refusals, {
	box: "each way a request to share the screen is refused, alone and after the other",
	needs: { stand: browsed(notes) },
	situations: [],
	check:
		({ stand }) =>
		(answers) =>
			Effect.gen(function* () {
				const begun = yield* stand
				const it = yield* begun.begin({ chance: 0, start: MORNING })
				const person = yield* it.browser.person(LAPTOP)
				const page = yield* person.tab("/share")
				for (const answer of answers) {
					yield* person.permission("screen", answer)
					yield* page.click(button("Share"))
					const look = yield* page.look
					assert.equal(look.facts["state"], REFUSED[answer])
				}
			}),
	oracle: {
		kind: "specification",
		name: "the words Chrome 156, Chrome 159 and Edge gave a page whose share was refused by its person or by the system"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/browser/realm.js",
			original: 'denied: "Permission denied by user"',
			replacement: 'denied: "Permission denied"',
			why: "A closed share window says what the browser's own refusal says, so an app that tells the two apart is tested against words no Chrome gives; the property fails."
		}
	]
})

export const theNetworkIsAsSet = property.explore(
	(source) => ({
		chance: source.draw(chance),
		state: source.draw(plainNetworks),
		passed: source.draw(int(1, 6_000))
	}),
	{
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			({ chance: drawn, state, passed }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: drawn, start: MORNING })
					const person = yield* it.browser.person(LAPTOP)
					const page = yield* person.tab("/notes")
					yield* person.network(state)
					yield* page.type(label("Note"), "a")
					yield* it.clock.advance(passed)
					const saved = yield* it.server.saved
					const { facts } = yield* page.look
					assert.deepEqual(
						{ saved: Arr.length(saved), state: facts["state"] },
						sentUnder(state, passed)
					)
					yield* person.network({ kind: "back" })
					const last = yield* page.until("saved", (look) => look.facts["state"] === "saved", 6_000)
					assert.equal(last.facts["draft"], "a")
				}),
		oracle: {
			kind: "specification",
			name: "a note sent under each network reaches its server and its page as that network says, and is kept once the network is back"
		},
		kept: [],
		budget: WALK_BUDGET,
		kills: [
			{
				file: "packages/testing/src/browser/proxy.ts",
				original: '\t\t\t\tif (state.kind === "deaf") {\n',
				replacement: '\t\t\t\tif (state.kind === "off") {\n',
				why: "A deaf network gives the page its answers, so no walk ever meets the double send; the property fails."
			}
		]
	}
)

export const everyWayInIsSeen = property.explore(
	(source) => ({
		chance: source.draw(chance),
		device: source.draw(element([LAPTOP, PHONE])),
		deeds: source.draw(array(element(DEED_NAMES), { min: 1, max: 5 }))
	}),
	{
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			({ chance: drawn, device, deeds }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: drawn, start: MORNING })
					const person = yield* it.browser.person(device)
					for (const name of deeds) {
						const page = yield* person.tab("/reached")
						const deed = DEEDS.get(name)
						const seen = yield* Effect.suspend(
							() => deed?.does(person, page, it.server) ?? Effect.succeed("no such deed")
						)
						assert.deepEqual({ name, seen }, { name, seen: deed?.shows(device) })
					}
					const trouble = yield* person.trouble
					assert.deepEqual(faultsOf(trouble), NO_TROUBLE)
				}),
		oracle: {
			kind: "specification",
			name: "a touch, a drag, a stream, a socket, an outside service, a cookie, a second tab, a beacon and a browser opened again each reach the page or its server"
		},
		kept: [],
		budget: WALK_BUDGET,
		kills: [
			{
				file: "packages/testing/src/browser/proxy.ts",
				original: 'new URL(`http://${request.url ?? ""}`).origin !== ORIGIN',
				replacement: '`http://${request.url ?? ""}` !== ORIGIN',
				why: "A socket to the case's own server is refused, since Chrome names its port (2026-12-30, before this property); the property fails."
			},
			{
				file: "packages/testing/src/browser/proxy.ts",
				original: ": { date: DateTime.toDateUtc(DateTime.makeUnsafe(now)).toUTCString() })",
				replacement: ": {})",
				why: "An answer carries the machine's date, so a page that reads it, and Chrome, which counts a cookie's end from it, see another time than the case's; the property fails."
			}
		]
	}
)

export const aFaultIsAFact = property.explore(chance, {
	needs: { stand: browsed(notes) },
	situations: [],
	check:
		({ stand }) =>
		(drawn) =>
			Effect.gen(function* () {
				const begun = yield* stand
				const it = yield* begun.begin({ chance: drawn, start: MORNING })
				const person = yield* it.browser.person(LAPTOP)
				const page = yield* person.tab("/faults")
				yield* page.click(button("Throw"))
				yield* page.click(button("Reach"))
				yield* page.click(button("Flood"))
				const look = yield* page.look
				assert.equal(look.facts["state"], "refused")
				const trouble = yield* person.trouble
				assert.deepEqual(
					{ ...faultsOf(trouble), console: Arr.length(trouble.console) },
					{
						...NO_TROUBLE,
						console: 1_000,
						dropped: 19_001,
						uncaught: [{ text: "Uncaught Error: thrown", where: "/faults:8:27" }],
						egress: ["https://elsewhere.example/beacon"]
					}
				)
			}),
	oracle: {
		kind: "specification",
		name: "an uncaught error, a request to an address outside the case and a flood of errors are each in the person's trouble"
	},
	kept: [],
	budget: WALK_BUDGET,
	kills: [
		{
			file: "packages/testing/src/browser/person.ts",
			original: "\t\t\t\t\t\tdropped += report.value.unsaid\n",
			replacement: "",
			why: "What a flood said past what is told is counted nowhere, so a law that reads the count misses it; the property fails."
		},
		{
			file: "packages/testing/src/browser/person.ts",
			original: "\t\t\t\t\t\t...Arr.filter([...asked], outside),\n",
			replacement: "",
			why: "An address outside the case that a page asked for is no fact, so an app that calls out passes; the property fails."
		}
	]
})

export const aCrashedTabComesBack = property.explore(chance, {
	needs: { stand: browsed(notes) },
	situations: [],
	check:
		({ stand }) =>
		(drawn) =>
			Effect.gen(function* () {
				const begun = yield* stand
				const it = yield* begun.begin({ chance: drawn, start: MORNING })
				const person = yield* it.browser.person(LAPTOP)
				const page = yield* person.tab("/notes")
				yield* page.type(label("Note"), "kept")
				yield* it.clock.advance(3_000)
				yield* page.crash
				const gone = yield* Effect.flip(page.look)
				assert.equal(gone._tag, "PageGone")
				yield* page.reload
				const look = yield* page.look
				assert.equal(look.facts["draft"], "kept")
				const trouble = yield* person.trouble
				assert.deepEqual(faultsOf(trouble), NO_TROUBLE)
			}),
	oracle: {
		kind: "specification",
		name: "a tab whose process the case killed is gone until it is loaded again, and then shows what its server kept"
	},
	kept: [],
	budget: WALK_BUDGET,
	kills: [
		{
			file: "packages/testing/src/browser/page.ts",
			original: "\t\t\t\trealm.killed = true\n",
			replacement: "",
			why: "A tab the case killed counts as a crash of the app's own; the property fails."
		}
	]
})

export const aBadWalkHurtsNoOther = property.explore(array(walks, { min: 1, max: 4 }), {
	needs: { stand: browsed(notes) },
	situations: [],
	check:
		({ stand }) =>
		(drawn) =>
			Effect.gen(function* () {
				const begun = yield* stand
				const each = (concurrency: 1 | "unbounded") =>
					Effect.forEach(drawn, (walk) => Effect.scoped(noteWalk(begun, walk)), { concurrency })
				const alone = yield* each(1)
				const beside = yield* Effect.scoped(
					Effect.gen(function* () {
						yield* Effect.forkScoped(hung(begun))
						yield* Effect.forkScoped(wild(begun))
						return yield* each("unbounded")
					})
				)
				assert.deepEqual(beside, alone)
			}),
	oracle: {
		kind: "universal",
		name: "walks beside one whose page hangs and one whose page crashes and floods its console, all in one Chrome, are each what they are alone"
	},
	kept: [],
	budget: WALK_BUDGET,
	kills: [
		{
			file: "packages/testing/src/browser/person.ts",
			original:
				'\t\t\tconst claim = claims.get(textOf(memberOf(event.params, "targetInfo"), "browserContextId"))\n',
			replacement: "\t\t\tconst [claim] = claims.values()\n",
			why: "A tab is given to whichever case came first and not to the one whose context it is in, so walks beside one another take each other's tabs; the property fails."
		}
	]
})

export const nothingOutlivesItsCase = property.explore(array(endings, { min: 1, max: 3 }), {
	needs: { chrome: ownChrome },
	situations: [],
	check:
		({ chrome }) =>
		(drawn) =>
			Effect.gen(function* () {
				const { remains, cut } = yield* chrome
				yield* Effect.forEach(drawn, cut, { concurrency: "unbounded", discard: true })
				const left = yield* remains
				assert.deepEqual(left, EMPTY)
			}),
	oracle: {
		kind: "specification",
		name: "a person whose walk ends, fails or is interrupted, at whatever its tab does, leaves no target and no context in Chrome"
	},
	kept: [],
	budget: WALK_BUDGET,
	kills: [
		{
			file: "packages/testing/src/browser/person.ts",
			original: '"Target.disposeBrowserContext"',
			replacement: '"Target.getBrowserContexts"',
			why: "A case's context stays in its worker's Chrome, with every tab of it; the property fails."
		}
	]
})

export const aPagesBlocksAreItsCases = property.explore(
	(source) => ({
		pressed: source.draw(array(element(BRANCH_NAMES), { min: 1, max: 4 })),
		loadedAgain: source.draw(boolean)
	}),
	{
		needs: { stand: browsed(notes) },
		situations: [],
		guide: { blocks: [BRANCH_SCRIPT] },
		check:
			({ stand }) =>
			({ pressed, loadedAgain }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const perception = yield* perceptionOf
					const walk = Effect.gen(function* () {
						const it = yield* begun.begin({ chance: 0, start: MORNING })
						const person = yield* it.browser.person(LAPTOP)
						const page = yield* person.tab("/branches")
						yield* Effect.forEach(pressed, (name) => page.click(button(name)), { discard: true })
						if (loadedAgain) {
							yield* page.reload
						}
					})
					const [, trace] = yield* perception.perceive(
						{ kind: "blocks", files: [BRANCH_SCRIPT] },
						Effect.scoped(walk)
					)
					assert.deepEqual(
						passedBy(trace),
						Arr.filter(BRANCH_NAMES, (name) => !Arr.contains(pressed, name))
					)
				}),
		oracle: {
			kind: "specification",
			name: "a case perceived by blocks says of each branch of its page's script whether the case ran it, whether or not the page was loaded again since"
		},
		kept: [],
		budget: WALK_BUDGET,
		kills: [
			{
				file: "packages/testing/src/browser/page.ts",
				original: "\t\t\t\tyield* person.take\n",
				replacement: "",
				why: "The blocks a page ran are lost when it is loaded again, so the seeds that reached them look like any other; the property fails."
			}
		]
	}
)
