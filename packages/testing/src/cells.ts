import {
	Array as Arr,
	Effect,
	FileSystem,
	Number as Num,
	Option,
	Order,
	Result,
	Schema,
	String as Str
} from "effect"

/**
 * How many minutes of what people do a package's walks prove (`toolchain-test cells`, runner/cli.ts), counted by cell: a
 * kind of question, what the person does at it, and the screen they do it on. A walk's property names its cell as its
 * one required situation, `<kind> / <act> / <screen>`, in the words of a table of minutes the product's own records
 * give. The table states what those records say and no more: minutes by kind, each act's share of all minutes between two
 * bounds (0 and 1 where nobody measured it), and the screens, whose shares nobody knows. So the count is two numbers,
 * what is proven at least and at most whatever the unmeasured is, and never an average over a guess.
 *
 * A minute is proven when every act of its sitting is proven at its kind on its screen. The count cannot see how far a
 * walk goes: that it starts at the sign-in and reads the last record written is its property's to state.
 */

/** What stands between a cell's three names. */
const BETWEEN = " / "

const Name = Schema.NonEmptyString.check(
	Schema.makeFilter((name: string) => !Str.includes(BETWEEN)(name), {
		expected: `a name without "${BETWEEN}", which stands between a cell's names`
	})
)

const Minutes = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))

const Share = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))

/** The most acts a table may name: the count weighs every set of them. */
const MOST_ACTS = 16

/** The minutes people spend: in all, of each kind where it is known, and how much of them holds each act. */
const Table = Schema.Struct({
	minutes: Minutes,
	kinds: Schema.NonEmptyArray(Schema.Struct({ name: Name, minutes: Minutes })),
	acts: Schema.NonEmptyArray(Schema.Struct({ name: Name, least: Share, most: Share })).check(
		Schema.isMaxLength(MOST_ACTS)
	),
	screens: Schema.NonEmptyArray(Name)
}).check(
	Schema.makeFilter(
		(table: Readonly<{ minutes: number; kinds: ReadonlyArray<Readonly<{ minutes: number }>> }>) =>
			Num.sumAll(Arr.map(table.kinds, (kind) => kind.minutes)) <= table.minutes,
		{ expected: "a table whose kinds hold no more minutes than there are" }
	)
)

export type Table = typeof Table.Type

/** One cell: a kind of question, an act, a screen. */
export type Cell = Readonly<{ kind: string; act: string; screen: string }>

/** A property as it states itself: the situations it requires, and how many kills it has. */
type Stated = Readonly<{ id: string; situations: ReadonlyArray<string>; kills: number }>

/** A property that names cells: those, and how many kills it has. */
type Naming = Readonly<{
	id: string
	cells: Arr.NonEmptyReadonlyArray<Cell>
	kills: number
}>

/** What became of the properties that name cells: those that failed, and those a kill of which is alive. */
type Tried = Readonly<{ failing: ReadonlyArray<string>; alive: ReadonlyArray<string> }>

/** The table could not be read, or a property names a cell it has no word for. */
class Uncountable extends Schema.TaggedError<Uncountable, { readonly brand: unique symbol }>()(
	"Uncountable",
	{ message: Schema.String }
) {}

const decode = Schema.decodeEffect(Schema.fromJsonString(Table))

/** The table the JSON file at `path` holds. */
export const tableAt = (path: string): Effect.Effect<Table, Uncountable, FileSystem.FileSystem> =>
	FileSystem.FileSystem.pipe(
		Effect.flatMap((fs) => fs.readFileString(path)),
		Effect.flatMap(decode),
		Effect.mapError((error) => Uncountable.make({ message: `${path}: ${error.message}` }))
	)

const named = (cell: Cell): string => Arr.join([cell.kind, cell.act, cell.screen], BETWEEN)

/**
 * The cells a property's situations name, or the situation that is written as one and names a kind, an act or a screen
 * the table has no word for.
 */
const cellsOf = (
	table: Table,
	situations: ReadonlyArray<string>
): Result.Result<ReadonlyArray<Cell>, string> => {
	const written = Arr.filter(situations, (each) => Str.split(BETWEEN)(each).length === 3)
	const cells = Arr.flatMap(written, (each): ReadonlyArray<Cell> => {
		const [kind, act, screen] = Str.split(BETWEEN)(each)
		return act !== undefined &&
			screen !== undefined &&
			Arr.some(table.kinds, (one) => one.name === kind) &&
			Arr.some(table.acts, (one) => one.name === act) &&
			Arr.contains(table.screens, screen)
			? [{ kind, act, screen }]
			: []
	})
	return Option.match(
		Arr.findFirst(written, (each) => !Arr.some(cells, (cell) => named(cell) === each)),
		{ onNone: () => Result.succeed(cells), onSome: Result.fail }
	)
}

/** Those of `properties` that name a cell of the table; Uncountable when one names a cell it has no words for. */
export const namingIn = (
	table: Table,
	properties: ReadonlyArray<Stated>
): Effect.Effect<ReadonlyArray<Naming>, Uncountable> =>
	Effect.map(
		Effect.forEach(properties, ({ id, situations, kills }) =>
			Result.match(cellsOf(table, situations), {
				onFailure: (word) =>
					Uncountable.make({
						message: `${id} names the cell ${word}, which the table of minutes has no words for`
					}),
				onSuccess: (cells) =>
					Effect.succeed(
						Arr.isReadonlyArrayNonEmpty(cells) ? Option.some({ id, cells, kills }) : Option.none()
					)
			})
		),
		Arr.getSomes
	)

/** What a property proves: its one cell, or why it proves none. */
type Proof =
	| Readonly<{ kind: "proves"; id: string; cell: Cell }>
	| Readonly<{ kind: "proves nothing"; id: string; why: string }>

/**
 * What a property that names `cells` proves. Two cells in one property prove neither: a kill turns the property red, and
 * nothing says at which of them; a family (property.ts family) states one walk for many cells, a property for each.
 */
const proofOf = ({ id, cells, kills }: Naming, tried: Tried): Proof => {
	const nothing = (why: string): Proof => ({ kind: "proves nothing", id, why })
	if (Arr.contains(tried.failing, id)) {
		return nothing("it fails")
	}
	if (cells.length > 1) {
		return nothing(
			`it names ${String(cells.length)} cells, and no kill says at which of them it turned red`
		)
	}
	if (kills === 0) {
		return nothing("it has no kill, so nobody saw it fail")
	}
	return Arr.contains(tried.alive, id)
		? nothing("a kill of it is alive")
		: { kind: "proves", id, cell: Arr.headNonEmpty(cells) }
}

/** Between which two shares of the minutes something lies. */
export type Between = Readonly<{ least: number; most: number }>

/**
 * The minutes of one kind, and whether one of them that holds an act may be without proof: on some screen of those they
 * may lie on, and on every one.
 */
type Part = Readonly<{
	minutes: number
	somewhere: (act: string) => boolean
	everywhere: (act: string) => boolean
}>

const minutesOf = (parts: ReadonlyArray<Readonly<{ minutes: number }>>): number =>
	Num.sumAll(Arr.map(parts, (part) => part.minutes))

/**
 * The most minutes that may be without proof. A minute is, by an act that is open at its kind; each act holds at most its
 * share of all, each kind its own minutes. So it is a flow from acts to kinds, and its most is its least cut: over every
 * set of acts, their shares and the minutes of the kinds an act outside the set is open at.
 */
const mostOpen = (acts: Table["acts"], parts: ReadonlyArray<Part>): number => {
	const all = minutesOf(parts)
	return Arr.reduce(
		Array.from({ length: 2 ** acts.length }, (_, set) => set),
		all,
		(least, set) => {
			const [outside, cut] = Arr.partition(acts, (act, at) =>
				Math.floor(set / 2 ** at) % 2 === 1 ? Result.succeed(act) : Result.fail(act)
			)
			const shares = Num.sumAll(Arr.map(cut, (act) => act.most * all))
			const kinds = minutesOf(
				Arr.filter(parts, (part) => Arr.some(outside, (act) => part.somewhere(act.name)))
			)
			return Math.min(least, shares + kinds)
		}
	)
}

/** Fewer minutes than this are not without proof: the least an act holds, less the minutes of every kind it is proven at. */
const leastOpen = (acts: Table["acts"], parts: ReadonlyArray<Part>): number =>
	Arr.reduce(acts, 0, (most, act) =>
		Math.max(
			most,
			act.least * minutesOf(parts) -
				minutesOf(Arr.filter(parts, (part) => !part.everywhere(act.name)))
		)
	)

/** The share `part` is of `whole`; of nothing, none. */
const shareOf = (part: number, whole: number): number =>
	Num.divide(part, whole).pipe(Option.getOrElse(() => 0))

/** Between which shares of the minutes of `parts` proof lies. */
const provenOf = (acts: Table["acts"], parts: ReadonlyArray<Part>): Between => {
	const all = minutesOf(parts)
	return {
		least: shareOf(all - mostOpen(acts, parts), all),
		most: shareOf(all - leastOpen(acts, parts), all)
	}
}

/** What a count found. */
type Count = Readonly<{
	proofs: ReadonlyArray<Proof>
	proven: number
	cells: number
	/** The share of the minutes whose kind is known, were every one of them on that screen. */
	screens: ReadonlyArray<Readonly<{ screen: string }> & Between>
	/** The same, however they lie over the screens; an act's share of them taken as its share of all. */
	known: Between
	/** The share of all minutes, those of no known kind unproven at least and of whatever kind proves most at most. */
	all: Between
	/** What is left out: each kind and act, the screens it is unproven on, and the most minutes it may hold. */
	left: ReadonlyArray<
		Readonly<{ kind: string; act: string; screens: ReadonlyArray<string>; minutes: number }>
	>
}>

/** The minutes `naming` proves in the words of `table`, given what became of each. */
export const countOf = (table: Table, naming: ReadonlyArray<Naming>, tried: Tried): Count => {
	const proofs = Arr.map(naming, (one) => proofOf(one, tried))
	const proven = new Set(
		Arr.flatMap(proofs, (proof) => (proof.kind === "proves" ? [named(proof.cell)] : []))
	)
	const openAt = (kind: string, act: string, screen: string): boolean =>
		!proven.has(named({ kind, act, screen }))
	const partsOn = (screens: ReadonlyArray<string>): ReadonlyArray<Part> =>
		Arr.map(table.kinds, ({ name, minutes }) => ({
			minutes,
			somewhere: (act) => Arr.some(screens, (screen) => openAt(name, act, screen)),
			everywhere: (act) => Arr.every(screens, (screen) => openAt(name, act, screen))
		}))
	const parts = partsOn(table.screens)
	const known = minutesOf(table.kinds)
	const unknown: Part = {
		minutes: table.minutes - known,
		somewhere: () => true,
		everywhere: (act) => Arr.every(parts, (part) => part.everywhere(act))
	}
	const left = Arr.flatMap(table.kinds, (kind) =>
		Arr.map(table.acts, (act) => ({
			kind: kind.name,
			act: act.name,
			screens: Arr.filter(table.screens, (screen) => openAt(kind.name, act.name, screen)),
			minutes: Math.min(kind.minutes, act.most * table.minutes)
		}))
	)
	return {
		proofs,
		proven: proven.size,
		cells: table.kinds.length * table.acts.length * table.screens.length,
		screens: Arr.map(table.screens, (screen) => ({
			screen,
			...provenOf(table.acts, partsOn([screen]))
		})),
		known: provenOf(table.acts, parts),
		all: provenOf(table.acts, [...parts, unknown]),
		left: Arr.sort(
			Arr.filter(left, (one) => Arr.isReadonlyArrayNonEmpty(one.screens)),
			Order.flip(Order.mapInput(Order.Number, (one: Readonly<{ minutes: number }>) => one.minutes))
		)
	}
}

/** A share in hundredths of a percent, never said better than it is: the least rounded down, the most rounded up. */
const betweenText = ({ least, most }: Between): string =>
	`at least ${(Math.floor(least * 10_000) / 100).toFixed(2)} % and at most ${(Math.ceil(most * 10_000) / 100).toFixed(2)} %`

/** A count as the command prints it: what each property proves, the minutes, and the list of what is left out. */
export const countLines = (table: Table, count: Count): ReadonlyArray<string> => [
	"THE COUNT",
	...Arr.map(count.proofs, (proof) =>
		proof.kind === "proves"
			? `${proof.id}: proves ${named(proof.cell)}`
			: `${proof.id}: PROVES NOTHING: ${proof.why}`
	),
	"",
	`left out, ${String(count.left.length)} kinds and acts, each with the most minutes it may hold:`,
	...Arr.map(
		count.left,
		(one) =>
			`  ${String(Math.round(one.minutes))}: ${one.kind}${BETWEEN}${one.act}: ${Arr.join(one.screens, ", ")}`
	),
	"",
	`${String(count.proven)} of ${String(count.cells)} cells proven`,
	...Arr.map(
		count.screens,
		(one) =>
			`were every minute on ${one.screen}: ${betweenText(one)} of the minutes of a known kind`
	),
	`of the ${String(Math.round(minutesOf(table.kinds)))} minutes of a known kind, on whatever screens, each act's share of them as of all: ${betweenText(count.known)} proven`,
	`of all ${String(Math.round(table.minutes))} minutes: ${betweenText(count.all)} proven`
]
