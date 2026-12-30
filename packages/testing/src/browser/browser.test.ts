/**
 * The browser layer (browser/browser.ts) on a small page and server of its own (browser.fixtures.ts).
 */
import { Effect } from "effect"
import { assert } from "#assert.ts"
import { faultsOf, LAPTOP, MORNING, NO_TROUBLE, notes } from "#browser/browser.fixtures.ts"
import { browsed, chance, label } from "#browser/browser.ts"
import { property } from "#property.ts"

export const aNoteIsKept = property.explore(chance, {
	needs: { stand: browsed(notes) },
	situations: [],
	check:
		({ stand }) =>
		(drawn) =>
			Effect.gen(function* () {
				const it = yield* (yield* stand).begin({ chance: drawn, start: MORNING })
				const person = yield* it.browser.person(LAPTOP)
				const page = yield* person.tab("/notes")
				yield* page.type(label("Note"), "ab")
				const typed = yield* page.look
				assert.equal(typed.facts["draft"], "ab")
				assert.equal(typed.facts["state"], "unsaved")
				yield* it.clock.advance(2_000)
				const later = yield* page.look
				assert.equal(later.facts["state"], "saved")
				const [saved, trouble] = yield* Effect.all([it.server.saved, person.trouble])
				assert.deepEqual(saved, ["ab"])
				assert.deepEqual(faultsOf(trouble), NO_TROUBLE)
			}),
	oracle: {
		kind: "specification",
		name: "what was typed is on the page, and sent two seconds later"
	},
	kept: [],
	budget: { floor: 1, steered: 0, rotating: 0, shrink: 0, window: 64, series: 1 },
	kills: []
})
