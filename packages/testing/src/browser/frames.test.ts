import assert from "node:assert/strict"
import { Effect } from "effect"
import { LAPTOP, MORNING, notes, PHONE, TABLET } from "#browser/browser.fixtures.ts"
import { browsed } from "#browser/browser.ts"
import { FRAME_DEEDS, FRAMES, livedIn } from "#browser/frames.fixtures.ts"
import { element, finite } from "#gen.ts"
import { property } from "#property.ts"

export const aFrameIsLivedInAsItsPage = property.exhaust(
	finite((source) => ({
		device: source.draw(element([LAPTOP, PHONE, TABLET])),
		kind: source.draw(element(FRAMES)),
		name: source.draw(element(FRAME_DEEDS))
	})),
	{
		box: "each thing done in a frame, in each kind of frame, on each device",
		needs: { stand: browsed(notes) },
		situations: [],
		check:
			({ stand }) =>
			({ device, kind, name }) =>
				Effect.gen(function* () {
					const begun = yield* stand
					const it = yield* begun.begin({ chance: 0, start: MORNING })
					const person = yield* it.browser.person(device)
					const { seen, shown } = yield* livedIn(it, person, device, kind, name)
					assert.deepEqual({ kind, name, seen }, { kind, name, seen: shown })
				}),
		oracle: {
			kind: "specification",
			name: "what a person does in a frame comes to the same in one its page may read and in one Chrome runs apart"
		},
		kept: [],
		kills: []
	}
)
