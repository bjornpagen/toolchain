import { Array as Arr, Effect, Number as Num, String as Str } from "effect"
import { type Between, type Cell, countOf, namingIn, type Table } from "#cells.ts"
import { array, boolean, element, finite, type Gen, int } from "#gen.ts"
import {
	consumerIn,
	type ConsumerFiles,
	KEYED_LINK,
	manifestOf,
	runnerConfigOf
} from "#runner/consumer.fixtures.ts"
import { unitIn } from "#runner/reuse.fixtures.ts"

/** Few minutes, one by one: the kind of each, how many of them may hold each act, and the cells that are proven. */
type People = Readonly<{
	kinds: ReadonlyArray<number>
	acts: Arr.NonEmptyReadonlyArray<Between>
	screens: number
	unknown: number
	proven: ReadonlyArray<boolean>
}>

const KINDS = ["choice", "essay", "drill"] as const
const ACTS = ["answers", "leaves", "submits"] as const
const SCREENS = ["laptop", "phone"] as const

/**
 * Shares are of 1, 2 or 4 minutes, so each is exact; the minutes of no known kind are none, or as many as the others, so
 * an act's share of all is a whole number of minutes too.
 */
export const peoples: Gen<People> = (source) => {
	const minutes = source.draw(element([1, 2, 4] as const))
	const unknown = minutes === 4 ? 0 : source.draw(element([0, minutes] as const))
	const acts = source.draw(int(1, minutes + unknown === 4 ? 2 : 3))
	const screens = source.draw(int(1, unknown === 2 ? 1 : 2))
	const act: Gen<Between> = (from) => {
		const least = from.draw(int(0, minutes))
		return { least, most: from.draw(int(least, minutes)) }
	}
	const cells = KINDS.length * acts * screens
	return {
		kinds: source.draw(array(int(0, 2), { min: minutes, max: minutes })),
		acts: [source.draw(act), ...source.draw(array(act, { min: acts - 1, max: acts - 1 }))],
		screens,
		unknown,
		proven: source.draw(array(boolean, { min: cells, max: cells }))
	}
}

const kindAt = (at: number): string => KINDS[at] ?? KINDS[0]
const actAt = (at: number): string => ACTS[at] ?? ACTS[0]
const screenAt = (at: number): string => SCREENS[at] ?? SCREENS[0]

/** A kind the table does not name: its place is past every cell's, so none of its cells is proven. */
const STRANGE = KINDS.length

/** Where a cell stands among those a drawn population says are proven or not. */
const placeOf = (people: People, kind: number, act: number, screen: number): number =>
	(kind * people.acts.length + act) * people.screens + screen

/** The places of the screens those people have. */
export const screensOf = (people: People): ReadonlyArray<number> =>
	people.screens === 1 ? [0] : [0, 1]

/** The table that says of those people what a product's records would. */
const tableOf = (people: People): Table => ({
	minutes: people.kinds.length + people.unknown,
	kinds: Arr.map(KINDS, (name, kind) => ({
		name,
		minutes: Arr.filter(people.kinds, (one) => one === kind).length
	})),
	acts: Arr.map(people.acts, (act, at) => ({
		name: actAt(at),
		least: act.least / people.kinds.length,
		most: act.most / people.kinds.length
	})),
	screens: people.screens === 1 ? [SCREENS[0]] : SCREENS
})

/** The count of those people's minutes, a property that passed and was seen to fail for each proven cell. */
export const countedOf = (people: People) => {
	const cells = Arr.flatMap(KINDS, (_kind, kind) =>
		Arr.flatMap(people.acts, (_act, act) =>
			Arr.flatMap(screensOf(people), (screen): ReadonlyArray<Cell> =>
				people.proven[placeOf(people, kind, act, screen)] === true
					? [{ kind: kindAt(kind), act: actAt(act), screen: screenAt(screen) }]
					: []
			)
		)
	)
	return countOf(
		tableOf(people),
		Arr.map(cells, (cell) => ({ id: "a walk", cells: [cell], kills: 1 })),
		{ failing: [], alive: [] }
	)
}

/** Every way one minute can be spent: at a kind, on a screen, and which acts it holds. */
type Spent = Readonly<{ kind: number; screen: number; acts: ReadonlyArray<boolean> }>

/** Every list of one of each of `choices`, in their order. */
const listsOf = <A>(choices: ReadonlyArray<ReadonlyArray<A>>): ReadonlyArray<ReadonlyArray<A>> =>
	Arr.reduce(choices, [[]], (lists: ReadonlyArray<ReadonlyArray<A>>, each) =>
		Arr.flatMap(lists, (list) => Arr.map(each, (one) => [...list, one]))
	)

/**
 * How many minutes are without proof in each way those people can have spent them that the table allows, on `screens`,
 * the `unknown` last of any kind or of one the table does not name: the second implementation, which spends every
 * minute in every way and counts.
 */
export const openIn = (
	people: People,
	screens: ReadonlyArray<number>,
	unknown: number
): Arr.NonEmptyReadonlyArray<number> => {
	const waysOf = (kinds: ReadonlyArray<number>): ReadonlyArray<Spent> =>
		Arr.flatMap(kinds, (kind) =>
			Arr.flatMap(screens, (screen) =>
				Arr.map(listsOf(Arr.map(people.acts, () => [false, true])), (acts): Spent => ({
					kind,
					screen,
					acts
				}))
			)
		)
	const ways = [
		...Arr.map(people.kinds, (kind) => waysOf([kind])),
		...Array.from({ length: unknown }, () => waysOf([0, 1, 2, STRANGE]))
	]
	const scale = ways.length / people.kinds.length
	const spent = Arr.filter(listsOf(ways), (minutes) =>
		Arr.every(people.acts, ({ least, most }, act) =>
			Num.between(Arr.filter(minutes, (minute) => minute.acts[act] === true).length, {
				minimum: least * scale,
				maximum: most * scale
			})
		)
	)
	const open = Arr.map(
		spent,
		(minutes) =>
			Arr.filter(minutes, (minute) =>
				Arr.some(
					minute.acts,
					(held, act) =>
						held && people.proven[placeOf(people, minute.kind, act, minute.screen)] !== true
				)
			).length
	)
	return Arr.isReadonlyArrayNonEmpty(open) ? open : [0]
}

/** A property as it may stand before a count: what it names, whether it passes, and what became of its kills. */
export const standings = finite((source) => ({
	names: source.draw(element(["one cell", "two cells", "none", "a word unknown"] as const)),
	passes: source.draw(boolean),
	kills: source.draw(element(["none", "killed", "alive"] as const))
}))

type Standing = Readonly<{
	names: "one cell" | "two cells" | "none" | "a word unknown"
	passes: boolean
	kills: "none" | "killed" | "alive"
}>

const NAMES = {
	"one cell": ["choice / answers / laptop", "seen"],
	"two cells": ["choice / answers / laptop", "choice / leaves / laptop"],
	none: ["seen"],
	"a word unknown": ["choice / answers / laptop", "choice / answrs / laptop"]
} as const

/** What such a property is counted as: refused, passed over, or a proof of its cell or of none. */
export const countedAs = ({ names, passes, kills }: Standing): Effect.Effect<string> => {
	const table = tableOf({
		kinds: [0],
		acts: [
			{ least: 1, most: 1 },
			{ least: 0, most: 1 }
		],
		screens: 1,
		unknown: 0,
		proven: []
	})
	return namingIn(table, [
		{ id: "a walk", situations: NAMES[names], kills: kills === "none" ? 0 : 1 }
	]).pipe(
		Effect.map((naming) => {
			const { proofs, proven } = countOf(table, naming, {
				failing: passes ? [] : ["a walk"],
				alive: kills === "alive" ? ["a walk"] : []
			})
			return Arr.join([...Arr.map(proofs, (proof) => proof.kind), String(proven)], " ")
		}),
		Effect.catchTag("Uncountable", () => Effect.succeed("refused"))
	)
}

export const expectedAs = ({ names, passes, kills }: Standing): string => {
	switch (names) {
		case "a word unknown":
			return "refused"
		case "none":
			return "0"
		case "two cells":
			return "proves nothing 0"
		case "one cell":
			return passes && kills === "killed" ? "proves 1" : "proves nothing 0"
	}
}

/**
 * What the consumer's run may spend.
 *
 * @limitKind measured
 * @owner the testing library's fixtures
 * @unit milliseconds of CPU (runner/usage.ts UsageReport run), and modules of one import on a worker
 * @scope the run `toolchain-test cells` makes in the consumer this module writes
 * @evidence the run's own usage line of that command
 * @observed 2026-12-30
 * @environment metis-box, AWS Graviton (Neoverse-V3), 64 arm64 CPUs; Node 26.15.1; load average 30
 * @workload the consumer's three walks that name a cell, on two workers
 * @result under 3,000 ms and 400 modules
 * @decision 20,000 ms and 1,000 modules: a loaded machine's caches included
 * @revalidate a change to the consumer's properties, or to what the library's entries they import import
 */
const BUDGET = { run: 20_000, modules: 1_000 } as const

const walk = (name: string, situation: string, check: string, kills: string): string =>
	`export const ${name} = property.explore(int(0, 9), {
	needs: {},
	situations: ["${situation}"],
	check: (_, c) => (a) => { c.note("${situation}"); return ${check} ? Effect.void : Effect.die("not so") },
	oracle: { kind: "specification", name: "${name}" },
	kept: [],
	kills: [${kills}]
})
`

const files: ConsumerFiles = [
	["package.json", manifestOf(KEYED_LINK)],
	["test.config.ts", runnerConfigOf(BUDGET)],
	[
		"tsconfig.json",
		`{ "compilerOptions": { "strict": true, "module": "nodenext", "target": "esnext", "allowImportingTsExtensions": true, "noEmit": true, "skipLibCheck": true, "types": [] }, "include": ["src", "test"] }`
	],
	[".gitignore", "node_modules/\n"],
	["src/twice.ts", "export const twice = (a: number): number => a + a\n"],
	[
		"minutes.json",
		`{ "minutes": 20, "kinds": [{ "name": "choice", "minutes": 9 }, { "name": "essay", "minutes": 1 }], "acts": [{ "name": "answers", "least": 1, "most": 1 }], "screens": ["laptop"] }`
	],
	[
		"test/walks.test.ts",
		`import { Effect } from "effect"
import { int } from "@bjornpagen/testing/gen"
import { property } from "@bjornpagen/testing/property"
import { twice } from "../src/twice.ts"

${walk("proven", "choice / answers / laptop", "twice(a) === 2 * a", `{ file: "src/twice.ts", original: "a + a", replacement: "a + a + 1", why: "a number is doubled and one more; the property fails." }`)}
${walk("unseen", "essay / answers / laptop", "twice(a) >= a", `{ file: "src/twice.ts", original: "a + a", replacement: "a + a + 1", why: "a number is doubled and one more; the property fails." }`)}
${walk("broken", "essay / answers / laptop", "twice(a) < a", "")}
${walk("other", "seen", "true", "")}
`
	]
]

/** The one count of that consumer, and what it says: nine minutes of its twenty proven, ten of no known kind. */
export const countedOnce = finite(() => ({
	exitCode: 1,
	said: [
		"test/walks.test.ts#broken: PROVES NOTHING: it fails",
		"test/walks.test.ts#proven: proves choice / answers / laptop",
		"test/walks.test.ts#unseen: PROVES NOTHING: a kill of it is alive",
		"",
		"left out, 1 kinds and acts, each with the most minutes it may hold:",
		"  1: essay / answers: laptop",
		"",
		"1 of 2 cells proven",
		"were every minute on laptop: at least 90.00 % and at most 90.00 % of the minutes of a known kind",
		"of the 10 minutes of a known kind, on whatever screens, each act's share of them as of all: at least 90.00 % and at most 90.00 % proven",
		"of all 20 minutes: at least 45.00 % and at most 95.00 % proven",
		""
	]
}))

/** `toolchain-test cells` in that consumer, written in `directory` from the checkout at `library`: what it printed of the count, twice, the second from its caches. */
export const countedIn = (directory: string, library: string) =>
	Effect.gen(function* () {
		const consumer = `${directory}/consumer`
		const homes = { XDG_CACHE_HOME: `${directory}/cache`, XDG_STATE_HOME: `${directory}/state` }
		yield* consumerIn(consumer, KEYED_LINK, library, files)
		const counting = Effect.map(
			unitIn(consumer, homes, "runner/cli-entry.ts", ["cells", "minutes.json"]),
			([exitCode, stdout]) => ({
				exitCode: Number(exitCode),
				said: Arr.drop(
					Arr.dropWhile(Str.split("\n")(stdout), (line) => line !== "THE COUNT"),
					1
				)
			})
		)
		return [yield* counting, yield* counting] as const
	})
