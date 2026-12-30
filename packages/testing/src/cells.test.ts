/**
 * The count of the minutes a package's walks prove (cells.ts, `toolchain-test cells`): never more, at least, than every
 * way the people of its table can have spent their minutes leaves proven, and never less at most; and what a property
 * proves: its one cell, once it passed and every kill of it was seen to turn it red.
 */
import { Array as Arr, Effect } from "effect"
import { assert } from "#assert.ts"
import {
	countedAs,
	countedIn,
	countedOf,
	countedOnce,
	expectedAs,
	openIn,
	peoples,
	screensOf,
	standings
} from "#cells.fixtures.ts"
import { Checkout } from "#mutate/checkout.ts"
import { property } from "#property.ts"
import { Scratch } from "#resources/scratch.ts"

export const theCountHoldsHoweverMinutesWereSpent = property.explore(peoples, {
	needs: {},
	situations: ["some proven", "all proven", "none proven"],
	check: (_resources, c) => (people) =>
		Effect.gen(function* () {
			const count = countedOf(people)
			const minutes = people.kinds.length
			const everywhere = screensOf(people)
			const spans = [
				{ said: count.known, minutes, open: openIn(people, everywhere, 0) },
				{
					said: count.all,
					minutes: minutes + people.unknown,
					open: openIn(people, everywhere, people.unknown)
				},
				...Arr.map(Arr.zip(count.screens, everywhere), ([said, screen]) => ({
					said,
					minutes,
					open: openIn(people, [screen], 0)
				}))
			]
			yield* Effect.forEach(
				spans,
				({ said, minutes: all, open }) =>
					Effect.sync(() => {
						const worst = Arr.reduce(open, 0, (most, one) => Math.max(most, one))
						const best = Arr.reduce(open, all, (least, one) => Math.min(least, one))
						assert.equal(said.least, (all - worst) / all)
						assert.equal(Math.max(said.most, (all - best) / all), said.most)
						if (people.acts.length === 1) {
							assert.equal(said.most, (all - best) / all)
						}
						c.note(
							said.least === 1 ? "all proven" : said.most === 0 ? "none proven" : "some proven"
						)
					}),
				{ discard: true }
			)
		}),
	oracle: {
		kind: "second-implementation",
		name: "every way the table allows its people to have spent each minute, one by one: at worst exactly the least the count says is proven, and at best no more than its most"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/cells.ts",
			original: "(act) => act.most * all",
			replacement: "(act) => act.least * all",
			why: "an act is taken to hold no more than its least share, so what nobody measured is called proven; the property fails."
		},
		{
			file: "packages/testing/src/cells.ts",
			original: "act.least * minutesOf(parts) -",
			replacement: "act.most * minutesOf(parts) -",
			why: "an act is taken to hold its most share where the most proven is asked, so less is called provable than is; the property fails."
		},
		{
			file: "packages/testing/src/cells.ts",
			original: "{ length: 2 ** acts.length }",
			replacement: "{ length: 1 }",
			why: "only the set of no act is weighed, so every open kind's minutes count whole though its act is rare; the property fails."
		},
		{
			file: "packages/testing/src/cells.ts",
			original: "Arr.some(screens, (screen) => openAt(name, act, screen))",
			replacement: "Arr.every(screens, (screen) => openAt(name, act, screen))",
			why: "a cell proven on one screen is taken as proven on every screen; the property fails."
		},
		{
			file: "packages/testing/src/cells.ts",
			original: "Arr.every(screens, (screen) => openAt(name, act, screen))",
			replacement: "Arr.some(screens, (screen) => openAt(name, act, screen))",
			why: "a cell open on one screen is taken as open on every screen where the most proven is asked; the property fails."
		},
		{
			file: "packages/testing/src/cells.ts",
			original: "everywhere: (act) => Arr.every(parts, (part) => part.everywhere(act))",
			replacement: "everywhere: () => true",
			why: "minutes of no known kind are taken as surely unproven where the most proven is asked; the property fails."
		}
	]
})

export const aCellIsProvenByOnePropertySeenToFail = property.exhaust(standings, {
	box: "a property that names one cell, two, none or a word the table has not, passed or failed, with no kill, every kill killed or one alive",
	needs: {},
	situations: [],
	check: () => (standing) =>
		Effect.map(countedAs(standing), (counted) => assert.equal(counted, expectedAs(standing))),
	oracle: {
		kind: "specification",
		name: "a cell is proven by a property that names it alone, passes, and has kills, each killed; a name the table has not is refused"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/cells.ts",
			original: "if (Arr.contains(tried.failing, id)) {",
			replacement: "if (Arr.contains(tried.failing, `${id} `)) {",
			why: "a property that fails proves its cell; the property fails."
		},
		{
			file: "packages/testing/src/cells.ts",
			original: "if (cells.length > 1) {",
			replacement: "if (cells.length > 2) {",
			why: "a property of two cells proves the first of them; the property fails."
		},
		{
			file: "packages/testing/src/cells.ts",
			original: "if (kills === 0) {",
			replacement: "if (kills < 0) {",
			why: "a property nobody saw fail proves its cell; the property fails."
		},
		{
			file: "packages/testing/src/cells.ts",
			original: "return Arr.contains(tried.alive, id)",
			replacement: "return Arr.contains(tried.alive, `${id} `)",
			why: "a property that a planted fault left green proves its cell; the property fails."
		},
		{
			file: "packages/testing/src/cells.ts",
			original: "!Arr.some(cells, (cell) => named(cell) === each)",
			replacement: '!Arr.isReadonlyArrayNonEmpty(cells) && each !== ""',
			why: "a misspelt cell beside a good one is passed over; the property fails."
		}
	]
})

export const theCommandCountsWhatItRan = property.exhaust(countedOnce, {
	box: "a consumer with a walk that proves its cell, one whose kill survives, one that fails and one that names no cell, counted twice",
	needs: { directory: Scratch.dir, checkout: Checkout.dir },
	situations: [],
	check:
		({ directory, checkout }) =>
		(counted) =>
			Effect.gen(function* () {
				const scratch = yield* directory
				const library = yield* checkout
				const [first, second] = yield* countedIn(scratch, library)
				assert.deepEqual(first, counted)
				assert.deepEqual(second, counted)
			}),
	oracle: {
		kind: "specification",
		name: "the command runs the walks that name a cell and judges their kills, and prints each one's proof, the minutes and what is left out"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/cli.ts",
			original: "			alive: judged.alive\n",
			replacement: "			alive: Arr.empty<string>()\n",
			why: "what the kills said never reaches the count; the property fails."
		},
		{
			file: "packages/testing/src/runner/cli.ts",
			original: "countOf(table, naming, { failing: tried.failing, alive: tried.alive })",
			replacement: "countOf(table, naming, { failing: [], alive: tried.alive })",
			why: "what the run said never reaches the count; the property fails."
		}
	]
})
