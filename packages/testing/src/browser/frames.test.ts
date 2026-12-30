/** Everything a person does inside a frame (frames.fixtures.ts), in a real Chrome: a frame is lived in as its page is. */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { LAPTOP, MORNING, notes, PHONE, TABLET } from "#browser/browser.fixtures.ts"
import { browsed } from "#browser/browser.ts"
import { FRAME_DEEDS, FRAMES, livedIn } from "#browser/frames.fixtures.ts"
import { element, finite } from "#gen.ts"
import { property } from "#property.ts"

export const aFrameIsLivedInAsItsPage = property.exhaust(
	finite((source) => ({
		device: source.draw(element([LAPTOP, PHONE, TABLET])),
		kind: source.draw(element(FRAMES)),
		fills: source.draw(element([false, true])),
		name: source.draw(element(FRAME_DEEDS))
	})),
	{
		box: "each thing done in a frame, in each kind of frame, on a page that fills its screen or not, on each device",
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			({ device, kind, fills, name }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: 0, start: MORNING })
					const person = yield* it.browser.person(device)
					const { seen, shown } = yield* livedIn(it, person, device, kind, fills, name)
					assert.deepEqual({ kind, fills, name, seen }, { kind, fills, name, seen: shown })
				}),
		oracle: {
			kind: "specification",
			name: "what a person does in a frame comes to the same in one its page may read and in one Chrome runs apart"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/browser/person.ts",
				original: '\t\t\t\ttell("Emulation.setScrollbarsHidden", bars)\n',
				replacement: "",
				why: "A frame on a phone has the bar of a desk's window, which takes room from what it scrolls; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: '\t\t\t\tevent.source.postMessage([PING, name, true], "*")\n',
				replacement: "\t\t\t\tunheard(name)\n",
				why: "A frame answers nobody, so its page waits for it for ever; the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original: '\t\t\t\tplaced: kind !== "iframe",\n',
				replacement: "\t\t\t\tplaced: true,\n",
				why: "A frame is spoken to while its process has not yet taken it over, and what is said is lost; the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original:
					"\t\t\t\t: Effect.andThen(\n\t\t\t\t\t\tunlessLeft(parent, named(realm, parent), Effect.void),\n",
				replacement: "\t\t\t\t: Effect.andThen(\n\t\t\t\t\t\tEffect.void,\n",
				why: "No page knows which of its frames a realm is; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original:
					"\tconst drawn = () => new Promise((resolve) => native.frame(() => native.frame(() => resolve())))\n",
				replacement: "\tconst drawn = () => undefined\n",
				why: "A pointer goes to a frame where Chrome drew it before it was scrolled to; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original:
					"\t\treturn one.getRootNode().activeElement === one && (frame === null || focusedOn(frame))\n",
				replacement: "\t\treturn one.getRootNode().activeElement === one && frame === null\n",
				why: "Nothing in a frame its page may read is ever told to have the keyboard; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "\t\t\tfocused: node.focused && focusedOn(frame),\n",
				replacement: "\t\t\tfocused: false,\n",
				why: "Nothing in a frame Chrome runs apart is ever told to have the keyboard; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "\t\t\treachable: node.reachable && why === undefined,\n",
				replacement: "\t\t\treachable: node.reachable,\n",
				why: "What is in a frame that is covered, or out of view, is told to be reachable; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "\t\t\t;({ box, point } = framed(frame, { box, point }))\n",
				replacement: "\t\t\t;({ box, point } = { box, point })\n",
				why: "What is in a frame is looked for at its place in the frame's own window; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original:
					"\t\tconst [wide, high] = [width / frame.offsetWidth, height / frame.offsetHeight]\n",
				replacement: "\t\tconst [wide, high] = [1 + 0 * width, 1 + 0 * height]\n",
				why: "A frame drawn larger is measured as if it were not; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original:
					"\t\tconst left = x + (frame.clientLeft + Number.parseFloat(style.paddingLeft)) * wide\n",
				replacement:
					"\t\tconst left = x + (frame.clientLeft + 0 * Number.parseFloat(style.paddingLeft)) * wide\n",
				why: "What is in a frame is looked for as if the frame had no padding; the property fails."
			},
			{
				file: "packages/testing/src/browser/page.ts",
				original: "\t\t\t\tyield* acting(one.realm)\n",
				replacement: "\t\t\t\tyield* Effect.void\n",
				why: "What a person does in a frame counts for no act on the page that holds it; the property fails."
			},
			{
				file: "packages/testing/src/browser/page.ts",
				original: "\t\t\tif (framesOf(realm).length > 0) {\n",
				replacement: "\t\t\tif (one.realm !== realm) {\n",
				why: "A button brought up to where a frame stood is pressed before Chrome drew it there, and the frame has the press; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "\t\t(globalThis.top === globalThis || native.focused.call(document))\n",
				replacement: "\t\t(globalThis.top === globalThis || document.hidden === false)\n",
				why: "Every frame of a tab hears that the keyboard is back with it, whichever has it; the property fails."
			},
			{
				file: "packages/testing/src/browser/page.ts",
				original: "passing(() => Arr.every(family(realm), (one) => one.frozen))",
				replacement: "passing(() => realm.frozen)",
				why: "A frame is asked for its rest while its tab is being stopped, and never answers; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "\t\t\t\t\tclock.drawn &&\n\t\t\t\t\t(clock.telling",
				replacement: "\t\t\t\t\t(clock.telling",
				why: "A frame Chrome draws no more is waited for until it is drawn; the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original: "\t\t\t\t\twidth: device.width * device.scale,\n",
				replacement: "\t\t\t\t\twidth: device.width,\n",
				why: "A page fills a screen narrower than its device, and what is pressed in its frame past that is never told; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: ".then(() => laidOut(filling() !== null))",
				replacement: ".then(() => undefined)",
				why: "A frame is scrolled back under the finger once its page fills the screen; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "void (filled === clock.filled ? Promise.resolve() : laidOut(filled)).then(() =>",
				replacement: "void Promise.resolve().then(() =>",
				why: "A frame Chrome runs apart is scrolled back under the finger once its page fills the screen; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "\t\t\t\teach.documentElement?.getBoundingClientRect()\n",
				replacement: "\t\t\t\teach.documentElement.getBoundingClientRect()\n",
				why: "A frame with nothing in its document yet never answers once its page fills the screen; the property fails."
			}
		]
	}
)
