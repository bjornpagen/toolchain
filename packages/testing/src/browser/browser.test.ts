/**
 * The browser layer (browser/browser.ts) on a small page and server of its own (browser.fixtures.ts), in a real Chrome:
 * every clock of a case is the case's own, its network and its chance come from its seed, what a page does wrong is a
 * fact a law reads, and nothing one case does to its tab, its server or its network reaches another's.
 */
import { Array as Arr, Deferred, Effect, Option, Schema } from "effect"
import { assert } from "#assert.ts"
import {
	ADDRESSED,
	BRANCH_NAMES,
	BRANCH_SCRIPT,
	DEEDS,
	DEED_NAMES,
	EMPTY,
	LAPTOP,
	LEFT_AT,
	MORNING,
	NO_TROUBLE,
	PHONE,
	TABLET,
	WALK_BUDGET,
	chanceWalk,
	desks,
	endings,
	faultsOf,
	hung,
	leftBy,
	reloadedBefore,
	screensTold,
	tracksAfter,
	words,
	answeredBeside,
	lenses,
	noteWalk,
	notes,
	ownChrome,
	passedBy,
	plainNetworks,
	recorded,
	recordings,
	secondsPassed,
	sentUnder,
	soundedAfter,
	stayed,
	stays,
	takenBy,
	toldOf,
	turns,
	walks,
	wild
} from "#browser/browser.fixtures.ts"
import { browsed, button, chance, label } from "#browser/browser.ts"
import { array, boolean, element, finite, int } from "#gen.ts"
import { property, ReplayToken } from "#property.ts"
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
								faded: facts["faded"],
								dimmed: facts["dimmed"]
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
				file: "packages/testing/src/browser/realm.js",
				original: "\t\t\t\tanimation.finish()\n",
				replacement: "",
				why: "A CSS animation the case's clock has come to the end of is not told to end, so its page never hears that it did; the property fails."
			},
			{
				file: "packages/testing/src/browser/clock.ts",
				original: "Math.ceil(to)",
				replacement: "to",
				why: "The end of an animation, or a long wait, leaves the clock between two milliseconds, where a page that asks the time reads a fraction no device gives and its calls go wrong; the property fails."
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
				const run = Effect.all([
					Effect.scoped(noteWalk(begun, walk)),
					Effect.scoped(chanceWalk(begun, walk.chance))
				])
				const first = yield* run
				const again = yield* run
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
			original: "wiring.latency(order).below(to - from + 1)",
			replacement: 'process.getBuiltinModule("node:crypto").randomInt(to - from + 1)',
			why: "A slow answer's latency is the machine's chance and not the case's, so a walk run again saves at another instant; the property fails."
		},
		{
			file: "packages/testing/src/browser/clock.ts",
			original: "one.order.below(held.length)",
			replacement: 'process.getBuiltinModule("node:crypto").randomInt(held.length)',
			why: "Of several answers under way the machine's chance says which comes first, so a walk run again meets another order; the property fails."
		},
		{
			file: "packages/testing/src/browser/person.ts",
			original: '(Str.startsWith("blob:")(url) ? "blob:" : bare(url))',
			replacement: "bare(url)",
			why: "A worker made of a text has its chance by an address Chrome draws anew each time; the property fails."
		}
	]
})

export const aTabStandsAsItIsPut = property.explore(
	(source) => ({ chance: source.draw(chance), steps: source.draw(stays) }),
	{
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			({ chance: drawn, steps }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: drawn, start: MORNING })
					const person = yield* it.browser.person(LAPTOP)
					const page = yield* person.tab("/standing")
					for (const step of steps) {
						yield* step.kind === "wait" ? it.clock.advance(step.by) : page.stand(step.where)
					}
					const focus = yield* page.read("String(document.hasFocus())", Schema.String)
					const { facts } = yield* page.look
					assert.deepEqual(
						{ heard: facts["heard"], beats: facts["beats"], worked: facts["worked"], focus },
						stayed(steps)
					)
				}),
		oracle: {
			kind: "specification",
			name: "a page hears of each coming and going in Chrome's order, and its timers wait as Chrome's do for a page hidden or stopped"
		},
		kept: [],
		budget: WALK_BUDGET,
		kills: [
			{
				file: "packages/testing/src/browser/realm.js",
				original: "due: timer.due + (missed + 1) * timer.every",
				replacement: "due: timer.due + timer.every",
				why: "A timer that comes late makes up for every beat it missed, so a page back from a closed lid does an hour's work at once, as none does in Chrome; the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original: 'realm.kind !== "worker" || !isStopped(realm)',
				replacement: 'realm.kind !== "service_worker"',
				why: "A worker of a page its system stopped is waited for though it answers nothing before the page goes on, so the walk never comes to its end; the property fails."
			}
		]
	}
)

export const aSoundPlaysByTheCasesClock = property.explore(
	(source) => ({ chance: source.draw(chance), steps: source.draw(turns) }),
	{
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			({ chance: drawn, steps }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: drawn, start: MORNING })
					const person = yield* it.browser.person(LAPTOP)
					const page = yield* person.tab("/sound")
					for (const step of steps) {
						yield* typeof step === "number" ? it.clock.advance(step) : page.click(button(step))
					}
					const playing = yield* page.read(
						"({ at: Math.round(tone.currentTime * 1000), paused: tone.paused })",
						Schema.Struct({ at: Schema.Finite, paused: Schema.Boolean })
					)
					const { facts } = yield* page.look
					assert.deepEqual(
						{ ...playing, ended: facts["ended"], unasked: facts["unasked"] },
						{ ...soundedAfter(steps), unasked: "NotAllowedError" }
					)
				}),
		oracle: {
			kind: "specification",
			name: "a sound of two seconds is as far as the case's clock went while it played, ends when it comes to its end, and plays for no page nobody touched"
		},
		kept: [],
		budget: WALK_BUDGET,
		kills: [
			{
				file: "packages/testing/src/browser/media.js",
				original: '\t\t\t\t\tsay(one, "pause", "ended")\n',
				replacement: "",
				why: "A sound that has come to its end never says so, so an app that waits for it waits for good; the property fails."
			}
		]
	}
)

export const aDeviceIsAsTheCaseHasIt = property.exhaust(desks, {
	box: "each device, each answer of its person and each way it does",
	needs: { stand: browsed(notes) },
	situations: [],
	check:
		({ stand }) =>
		({ kind, answer, gear }) =>
			Effect.gen(function* () {
				const begun = yield* stand
				const it = yield* begun.begin({ chance: 0, start: MORNING })
				const person = yield* it.browser.person(LAPTOP)
				const page = yield* person.tab("/desk")
				yield* person.equip(gear)
				yield* page.click(button(kind))
				yield* person.permission(gear.kind, answer)
				const { facts } = yield* page.look
				assert.equal(facts["state"], toldOf(kind, answer, gear.state))
			}),
	oracle: {
		kind: "specification",
		name: "the words Chrome gives a page that asks for a camera, a microphone or the screen, and the track it gives"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/browser/realm.js",
			original: "\t\t\tchange()\n\t\t}\n\t\tagain()\n",
			replacement: "\t\t\tchange()\n\t\t}\n",
			why: "A page that asked before its person answered never hears the answer; the property fails."
		},
		{
			file: "packages/testing/src/browser/media.js",
			original: '"Permission denied by user"',
			replacement: '"Permission denied"',
			why: "A screen refused by hand reads like one refused by its system's own list, so an app that tells its person what to do tells the wrong thing; the property fails."
		}
	]
})

export const aWordTakenBackEndsWhatItGave = property.exhaust(words, {
	box: "a camera, a microphone or both given in one answer, and each other word for either of them",
	needs: { stand: browsed(notes) },
	situations: [],
	check:
		({ stand }) =>
		(said) =>
			Effect.gen(function* () {
				const begun = yield* stand
				const it = yield* begun.begin({ chance: 0, start: MORNING })
				const ends =
					Arr.contains<string>(said.asked, said.over) &&
					Arr.contains<string>(["denied", "ask"], said.answer)
				const after = yield* tracksAfter(it, said)
				assert.deepEqual(
					after,
					Arr.map(said.asked, () => (ends ? "ended 1" : "live 0"))
				)
			}),
	oracle: {
		kind: "specification",
		name: "Chrome 159 ends all a page was given in one answer when its person takes back their word for any of it, and nothing it was given in another"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/browser/media.js",
			original: '["denied", "ask"].includes(answerTo(each))',
			replacement: "false",
			why: "A camera taken back in the middle of a test goes on filming, so no walk finds an app that misses it; the property fails."
		}
	]
})

export const aSecondScreenIsToldOf = property.exhaust(
	finite((source) => source.draw(array(element(["one", "two"] as const), { min: 0, max: 3 }))),
	{
		box: "up to three times one screen or two, one after another",
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			(ways) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: 0, start: MORNING })
					const changes = Arr.filter(
						ways,
						(state, at) => state !== Option.getOrElse(Arr.get(ways, at - 1), () => "one")
					)
					const last = Option.contains(Arr.last(ways), "two")
					const told = yield* screensTold(it, ways)
					assert.deepEqual(told, [last, ...Arr.map(changes, (state) => state === "two")])
				}),
		oracle: {
			kind: "specification",
			name: "a page knows whether its person has another screen, and hears each time that changes"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/browser/realm.js",
				original: 'get: () => clock.gear.screens === "two"',
				replacement: "get: () => false",
				why: "A second screen stands beside a test and the page says there is one; the property fails."
			}
		]
	}
)

export const aCameraShowsWhatItIsTold = property.explore(
	(source) => ({ chance: source.draw(chance), states: source.draw(lenses) }),
	{
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			({ chance: drawn, states }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: drawn, start: MORNING })
					const person = yield* it.browser.person(LAPTOP)
					const page = yield* person.tab("/desk")
					yield* person.permission("camera", "granted")
					yield* page.click(button("Camera"))
					yield* Effect.forEach(states, (state) => person.equip({ kind: "camera", state }), {
						discard: true
					})
					yield* it.clock.advance(3_500)
					const picture = yield* page.read("picture()", Schema.String)
					const moving = yield* page.read("moving()", Schema.String)
					const { facts } = yield* page.look
					assert.deepEqual(
						{ ended: facts["ended"], moving, muted: facts["muted"], picture },
						takenBy(states)
					)
				}),
		oracle: {
			kind: "specification",
			name: "a page that shows a camera shows it light or covered as it is, and hears that it was shut, opened again or unplugged"
		},
		kept: [],
		budget: WALK_BUDGET,
		kills: [
			{
				file: "packages/testing/src/browser/media.js",
				original: "\t\t\ttrack.requestFrame()\n",
				replacement: "",
				why: "A covered lens goes on showing its last picture, so no walk finds an app that misses a dark camera; the property fails."
			},
			{
				file: "packages/testing/src/browser/media.js",
				original: "\t\t\t\t\tbeats(one)\n",
				replacement: "",
				why: "A camera gives one picture and then no more, so a page that watches it for life calls it broken; the property fails."
			},
			{
				file: "packages/testing/src/browser/media.js",
				original: "\t\t\tsoon(() => track.dispatchEvent(new Event(said)))\n",
				replacement: "",
				why: "A camera its computer has shut says nothing of it, so no walk finds an app that goes on without it; the property fails."
			}
		]
	}
)

export const aRecordingIsAsLongAsItsCase = property.explore(
	(source) => ({ chance: source.draw(chance), whiles: source.draw(recordings) }),
	{
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			({ chance: drawn, whiles }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: drawn, start: MORNING })
					const person = yield* it.browser.person(LAPTOP)
					const page = yield* person.tab("/desk")
					yield* person.permission("microphone", "granted")
					yield* page.click(button("Record"))
					for (const one of whiles) {
						if ("lid" in one) {
							yield* it.clock.leap(one.lid)
						} else {
							yield* person.equip({ kind: "microphone", state: one.ear })
							yield* it.clock.advance(one.by)
						}
					}
					yield* page.click(button("Stop"))
					const { facts } = yield* page.look
					assert.equal(facts["heard"], recorded(whiles))
				}),
		oracle: {
			kind: "specification",
			name: "what a page recorded decodes to as long as the case's clock ran with the lid open, a voice where the microphone had one"
		},
		kept: [],
		budget: WALK_BUDGET,
		kills: [
			{
				file: "packages/testing/src/browser/media.js",
				original: "const passed = one.due - one.since",
				replacement: "const passed = clock.now - one.since",
				why: "A recording counts the hours of a closed lid as recorded, so a speech is graded as if its writer had kept silent for them; the property fails."
			}
		]
	}
)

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
			},
			{
				file: "packages/testing/src/browser/proxy.ts",
				original: "dueOf(exchange, state.up)",
				replacement: "0",
				why: "What a page sends is at the server at the instant it was sent, so no walk ever meets a page that is gone before its save is there; the property fails."
			}
		]
	}
)

export const aPageIsLeftUnderEachNetwork = property.exhaust(
	finite((source) => ({
		site: source.draw(element(LEFT_AT)),
		address: source.draw(element(ADDRESSED)),
		served: source.draw(boolean),
		shut: source.draw(boolean),
		network: source.draw(element([{ kind: "off" }, { kind: "back" }] as const))
	})),
	{
		box: "each way a page is left with its last notes on their way",
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			(way) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: 0, start: MORNING })
					const left = yield* leftBy(it, way)
					assert.equal(
						left,
						way.network.kind === "off" || way.address === "http://elsewhere.test/note" ? 0 : 2
					)
				}),
		oracle: {
			kind: "specification",
			name: "what a page sends as it is left reaches its server where there is a network, is lost where there is none, however soon that comes back, and nobody waits for it after"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/browser/person.ts",
				original: "\t\t\t\t\t!outside(url) &&\n",
				replacement: "",
				why: "A note to an address that is nobody's is waited for once its page is gone; the property fails."
			},
			{
				file: "packages/testing/src/browser/proxy.ts",
				original: 'if (!kept && request.method !== "OPTIONS") {',
				replacement: 'if (!kept && request.method !== "OPTIONS" && state.kind !== "off") {',
				why: "What was sent without a network is waited for though it is lost; the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original: '\t\t\t\tcase "answers":\n\t\t\t\t\tcounted(sent, text, -1)\n',
				replacement: '\t\t\t\tcase "answers":\n',
				why: "A request its service worker answered is waited for at the server too; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: 'globalThis.location.protocol.startsWith("http")',
				replacement: 'globalThis.location.protocol === "http:"',
				why: "A page with a certificate says nothing of what it sent as it ended; the property fails."
			}
		]
	}
)

export const aPageLeftIsAskedNothing = property.exhaust(
	finite((source) => source.draw(boolean)),
	{
		box: "an answer its page reads and one it leaves unread",
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			(reads) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: 0, start: MORNING })
					const state = yield* reloadedBefore(it, reads)
					assert.equal(state, "saved")
				}),
		oracle: {
			kind: "specification",
			name: "an answer that reaches a page on its way to another document holds the case up in nothing"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/browser/person.ts",
				original: 'one.answered && one.type !== "Document"',
				replacement: "false",
				why: "An answer that reaches a page after it was loaded again, and is not read, is waited for, while the new document waits for the clock (2026-12-31, seven recorded visits that never ended); the property fails."
			}
		]
	}
)

export const aFullHostHoldsNothingUp = property.exhaust(
	finite((source) => source.draw(element([1, 5, 6, 7]))),
	{
		box: "a request more beside fewer, as many and more than Chrome opens to one host",
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			(asks) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: 0, start: MORNING })
					const had = yield* answeredBeside(it, asks)
					assert.equal(had, asks + 1)
				}),
		oracle: {
			kind: "specification",
			name: "what Chrome keeps back until one of a host's connections is free waits for the clock, as the answers in front of it do"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/browser/person.ts",
				original: " &&\n\t\t\t\t\t!proxy.crowded(url)\n",
				replacement: "\n",
				why: "A request behind six slow answers is waited for where one before it was sent to outlive its page, while the six wait for the clock (2027-01-01, a test opened again after its tab was closed); the property fails."
			}
		]
	}
)

export const eachWayInIsSeen = property.exhaust(
	finite((source) => ({
		device: source.draw(element([LAPTOP, PHONE, TABLET])),
		name: source.draw(element(DEED_NAMES))
	})),
	{
		box: "each way in, on each device",
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			({ device, name }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: 0, start: MORNING })
					const person = yield* it.browser.person(device)
					const page = yield* person.tab("/reached")
					const deed = DEEDS.get(name)
					const seen = yield* Effect.suspend(
						() => deed?.does(person, page, it) ?? Effect.succeed("no such deed")
					)
					assert.deepEqual({ name, seen }, { name, seen: deed?.shows(device) })
				}),
		oracle: {
			kind: "specification",
			name: "what a page does by itself and what reaches it from outside come to what they come to in Chrome, by the instant they were done"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/browser/realm.js",
				original: "if (!isSame(Number(animation.currentTime), clock.now - began)) {",
				replacement: "if (Number(animation.currentTime) !== clock.now - began) {",
				why: "An animation Chrome gives back a last bit off is put in its place again with every frame, so a page that watches its layout never comes to rest (2026-12-30, a drag question's nudge); the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "scrolled ||= x !== 0 || y !== 0",
				replacement: "scrolled = false",
				why: "A press goes where the thing stood before the page answered the scroll that brought it on screen, and lands on its neighbour (2026-12-30, the answer under a hint that goes away); the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "if (scrolls && !(inView(at, point) && hit(at, point))) {",
				replacement: "if (scrolls && !inView(at, point)) {",
				why: "A person does not scroll to what a bar at the foot of the window lies over, and is told it is covered; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "one.ariaChecked ?? one.ariaPressed ?? one.ariaSelected ?? null",
				replacement: "one.ariaChecked ?? null",
				why: "A button that stands pressed looks like one that does not, so a walk takes an answer for shown that is not (2026-12-30, a word chosen in a sentence); the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "(one.ariaValueNow ?? listed(one))",
				replacement: "listed(one)",
				why: "A slider of the page's own does not say where it stands, so a walk takes any place for the one given; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: '(one.computedRole === "combobox" ? spaced(one.innerText) : null)',
				replacement: "null",
				why: "A drop-down of the page's own does not say what is chosen in it, so a walk takes any choice for the one given; the property fails."
			},
			{
				file: "packages/testing/src/browser/page.ts",
				original: '[";:", "Semicolon", 186]',
				replacement: '[";:", "Semicolon", 59]',
				why: "A key says the code of the letter it types and not the one Windows gives the key, so a page that reads it acts on another key; the property fails."
			},
			{
				file: "packages/testing/src/browser/media.js",
				original: '\tconst reads = () => answerTo("clipboard")\n',
				replacement: '\tconst reads = () => "granted"\n',
				why: "A page reads what its person copied though they refused it, so no walk finds an app that has no way round a refusal; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "Temporal.Instant.fromEpochMilliseconds(wall())",
				replacement: "Temporal.Instant.fromEpochMilliseconds(0)",
				why: "A page that asks the newest of a browser's clocks reads another instant than its others say; the property fails."
			},
			{
				file: "packages/testing/src/browser/proxy.ts",
				original: 'new URL(`http://${request.url ?? ""}`).origin !== ORIGIN',
				replacement: '`http://${request.url ?? ""}` !== ORIGIN',
				why: "A socket to the case's own server is refused, since Chrome names its port (2026-12-30, before this property); the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "\t\t\t\t\tunread: unread(),\n",
				replacement: "\t\t\t\t\tunread: [],\n",
				why: "An answer its page was given and never reads is taken for one on its way, so the case never comes to rest (2026-12-30, a page that posts what it saw and looks only at the status); the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original: "Arr.filter(passing, (one) => one === url).length > kept(url)",
				replacement: "Arr.filter(passing, (one) => one === url).length > 0",
				why: "A long answer its page leaves unread is waited for, though it comes no further before the page reads on; the property fails."
			},
			{
				file: "packages/testing/src/browser/clock.ts",
				original: "yield* advance(end - at.now)",
				replacement: "yield* moved(end)",
				why: "A long wait ends in one stride, so what a page does in its last seconds is late when a person acts next; the property fails."
			},
			{
				file: "packages/testing/src/browser/clock.ts",
				original: "from + lateIn(by)",
				replacement: "near",
				why: "A long wait is one leap, so a page that beats every second beats once in an hour; the property fails."
			},
			{
				file: "packages/testing/src/browser/clock.ts",
				original: "Effect.raceFirst(signal.past(seen), answered)",
				replacement: "signal.past(seen)",
				why: "Nobody asks a server again that took its time to find a request waits for the clock, so a case whose page asks for what only a later instant brings stands still for good; the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original: '(type === "Other" && textOf(request, "method") === "OPTIONS")',
				replacement: "false",
				why: "What Chrome asks before a service worker's request to another origin is taken for one more of the page's own; the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original: '(state === "normal" && !away.has(window))',
				replacement: "false",
				why: "Another app over a page that fills the screen takes its full screen from it, which no system does, so a page that watches its full screen asks to leave the test (2026-12-30); the property fails."
			},
			{
				file: "packages/testing/src/browser/page.ts",
				original: "{ url: new URL(path, ORIGIN).href }",
				replacement: "{ url: `${ORIGIN}${path}` }",
				why: "Only the case's own origin can be typed, so no walk begins where a pupil's does, at another's sign-in; the property fails."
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

export const everyWayInIsSeen = property.explore(
	(source) => ({
		chance: source.draw(chance),
		device: source.draw(element([LAPTOP, PHONE, TABLET])),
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
							() => deed?.does(person, page, it) ?? Effect.succeed("no such deed")
						)
						assert.deepEqual({ name, seen }, { name, seen: deed?.shows(device) })
					}
					const trouble = yield* person.trouble
					assert.deepEqual(faultsOf(trouble), NO_TROUBLE)
				}),
		oracle: {
			kind: "specification",
			name: "a touch, a drag, a swipe, a stream, a socket, an outside service, a cookie, a second tab, a beacon and a browser opened again each reach the page or its server"
		},
		kept: [
			{
				token: ReplayToken("src/browser/browser.test.ts#everyWayInIsSeen:-:0.1.1.7"),
				reason:
					"a finger drawn across a page took the tab back to about:blank, Chrome's own gesture, decided by the real speed of the finger",
				since: "2026-12-29"
			}
		],
		budget: WALK_BUDGET,
		kills: []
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
				yield* page.click(button("Miss"))
				yield* page.click(button("Flood"))
				yield* page.click(button("Throw"))
				const look = yield* page.look
				assert.equal(look.facts["state"], "refused")
				const trouble = yield* person.trouble
				assert.deepEqual(
					{ ...faultsOf(trouble), console: Arr.length(trouble.console) },
					{
						...NO_TROUBLE,
						console: 1_000,
						dropped: 19_002,
						uncaught: Arr.replicate({ text: "Uncaught Error: thrown", where: "/faults:9:27" }, 2),
						failed: [{ method: "GET", path: "/nowhere", status: 404 }],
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
						const round = yield* Deferred.make<void>()
						const hanging = yield* Effect.forkScoped(hung(begun))
						yield* Effect.forkScoped(wild(begun, round))
						yield* Deferred.await(round)
						const seen = yield* each("unbounded")
						assert.equal(hanging.pollUnsafe(), undefined)
						return seen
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
				original: "\t\t\t\tyield* person.take\n\t\t\t\tconst before",
				replacement: "\t\t\t\tconst before",
				why: "The blocks a page ran are lost when it is loaded again, so the seeds that reached them look like any other; the property fails."
			}
		]
	}
)
