/** What a page is told of its person's device (types.ts Device), in a real Chrome: whose clock, and who shows it. */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { browsed } from "#browser/browser.ts"
import { AHEADS, DEVICE_DEEDS, pages, shownBy } from "#browser/device.fixtures.ts"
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
		kills: []
	}
)
