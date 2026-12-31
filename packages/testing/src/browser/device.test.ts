/** What a page is told of its person's device (types.ts Device), in a real Chrome: whose clock, and who shows it. */
import { Array as Arr, Effect, Option } from "effect"
import { assert } from "#assert.ts"
import { LAPTOP, MORNING, PHONE, TABLET } from "#browser/browser.fixtures.ts"
import { browsed, button } from "#browser/browser.ts"
import { AHEADS, DEVICE_DEEDS, pages, shownBy, sizeOf } from "#browser/device.fixtures.ts"
import { element, finite } from "#gen.ts"
import { property } from "#property.ts"

export const aPageIsToldItsDevice = property.exhaust(
	finite((source) => ({
		app: source.draw(element(["chrome", "timeback"] as const)),
		ahead: source.draw(element(AHEADS)),
		name: source.draw(element(DEVICE_DEEDS))
	})),
	{
		box: "each thing a page is told of its device, in each app, with each clock",
		needs: { stand: browsed(pages) },
		situations: [],
		check:
			({ stand }) =>
			({ app, ahead, name }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const { is, shall } = yield* shownBy(begun, name, app, ahead)
					assert.deepEqual({ app, ahead, name, is }, { app, ahead, name, is: shall })
				}),
		oracle: {
			kind: "specification",
			name: "a page in the TimeBack app is answered as Electron 45 and the app's source answered, one in Chrome as Chrome is, and each reads its own device's time of day"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/browser/realm.js",
				original: "\tconst wall = () => clock.now + clock.ahead\n",
				replacement: "\tconst wall = () => clock.now\n",
				why: "A device's own clock is every device's, so a page on a slow one reads the time of the case; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "\t\tget: () => clock.began + clock.ahead,",
				replacement: "\t\tget: () => clock.began,",
				why: "A page's beginning is told by the case's clock and the time of day by the device's, so the two do not agree; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: "\t\t\t\t\tconst left = native.Date.parse(end) - wall()\n",
				replacement: "\t\t\t\t\tconst left = native.Date.parse(end) - clock.now\n",
				why: "A cookie a slow device's page gives a minute is over before it is written; the property fails."
			},
			{
				file: "packages/testing/src/browser/media.js",
				original:
					'\t\tif (clock.app === "timeback" && constraints.video?.mandatory?.chromeMediaSource === "desktop") {\n',
				replacement:
					'\t\tif (clock.app === "timeback" && constraints.video?.mandatory?.chromeMediaSource === "screen") {\n',
				why: "The app's screen is taken for its camera; the property fails."
			},
			{
				file: "packages/testing/src/browser/media.js",
				original:
					'\t\tif (clock.app === "timeback") {\n\t\t\treturn refused("NotSupportedError", "Not supported")\n\t\t}\n',
				replacement: "",
				why: "The app answers a page's wish to share the screen as Chrome does, which it cannot; the property fails."
			},
			{
				file: "packages/testing/src/browser/desktop.js",
				original: '\t\tput(globalThis, "chrome", {})\n',
				replacement: "",
				why: "The app shows a page what only Chrome has; the property fails."
			},
			{
				file: "packages/testing/src/browser/desktop.js",
				original:
					'\t\t\tHERE.has(name) ? open(address, name, features) : open(address, "_blank", "noopener")\n',
				replacement: "\t\t\topen(address, name, features)\n",
				why: "A page in the app holds the tab it opened, which there it never does; the property fails."
			},
			{
				file: "packages/testing/src/browser/desktop.js",
				original: '\t\t\t\tadded(clock.now, undefined, suppressed, "machine")\n',
				replacement: '\t\t\t\tadded(clock.now, undefined, () => {}, "machine")\n',
				why: "The app gives a page the whole screen, which it keeps for itself; the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original: 'device.app === "chrome" || realm.closing ||',
				replacement: 'String(device.app) !== "" || realm.closing ||',
				why: "A page in the app that asks before it is left is left, where the app keeps it; the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original: 'device.app === "chrome" || realm.closing || textOf',
				replacement: 'device.app === "chrome" || textOf',
				why: "A tab the app closes stays, because its page asked; the property fails."
			},
			{
				file: "packages/testing/src/browser/person.ts",
				original:
					'\t\tif (device.app === "timeback") {\n\t\t\tyield* Effect.forEach(Rec.keys(PERMISSIONS)',
				replacement:
					'\t\tif (String(device.app) === "") {\n\t\t\tyield* Effect.forEach(Rec.keys(PERMISSIONS)',
				why: "The app's pages wait to be let to the camera, which the app lets them to unasked; the property fails."
			},
			{
				file: "packages/testing/src/browser/page.ts",
				original: ", ...person.bounds, newWindow: true },",
				replacement: " },",
				why: "A window is as large as Chrome makes one, whatever the device; the property fails."
			},
			{
				file: "packages/testing/src/browser/realm.js",
				original: '"isExtended", {\n\t\t\t\tget: () => false,',
				replacement: '"isExtended", {\n\t\t\t\tget: () => true,',
				why: "A page is told of a second screen, which the device has not; the property fails."
			}
		]
	}
)

export const aPictureIsOfWhatThePersonSees = property.exhaust(
	finite((source) => source.draw(element([LAPTOP, TABLET, PHONE]))),
	{
		box: "each screen",
		needs: { stand: browsed(pages) },
		situations: [],
		check:
			({ stand }) =>
			(device) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: 0, start: MORNING })
					const person = yield* it.browser.person(device)
					const page = yield* person.tab("/")
					const first = yield* page.picture
					const { nodes } = yield* page.look
					yield* page.click(button("Guard"))
					const before = { look: yield* page.look, now: yield* it.clock.now }
					const { jpeg, pointed } = yield* page.picture
					const middle = Option.map(
						Arr.findFirst(nodes, ({ name }) => name === "Guard"),
						({ box }) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
					)
					assert.deepEqual(
						{
							first: first.pointed,
							pointed,
							size: sizeOf(jpeg),
							after: { look: yield* page.look, now: yield* it.clock.now },
							unseen: yield* Effect.andThen(page.stand("hidden"), Effect.flip(page.picture)).pipe(
								Effect.map(({ _tag }) => _tag)
							)
						},
						{
							first: Option.none(),
							pointed: middle,
							size: { width: device.width * device.scale, height: device.height * device.scale },
							after: before,
							unseen: "CannotAct"
						}
					)
				}),
		oracle: {
			kind: "specification",
			name: "a picture has every pixel of the person's screen, tells where they last pointed, leaves the page and its clock as they were, and is of no tab that nobody sees"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/browser/page.ts",
				original: "\t\t\ttouched.pointed = Option.some(at)\n",
				replacement: "\t\t\ttouched.pointed = Option.none()\n",
				why: "A film cannot show where its person pressed; the property fails."
			},
			{
				file: "packages/testing/src/browser/page.ts",
				original: "\t\t\tyield* clock.settle\n\t\t\tyield* watched\n",
				replacement: "\t\t\tyield* clock.settle\n\t\t\tyield* shut\n",
				why: "Chrome draws no tab that is put away, and a film of a person who left waits for ever; the property fails."
			}
		]
	}
)
