/**
 * What test-no-sql-text-selection.test.ts reads: programs drawn from a grammar of the rule's contract, over the options
 * a project states (its accessors of SQL text and the fields that hold it), and what oxlint's RuleTester makes of one.
 * Each site writes a text, SQL text as the options name it (an accessor's call, by its name or a member's, a field, a
 * `const` holding one, a binding destructured from a field) or a neighbour that is none (another field, another call,
 * a field of the text, a `let`, a literal), and either selects by it (an equality, a switch, a text predicate as a
 * method, applied or piped, a pattern's predicate, a finder's predicate built from an equality) or runs it (a query, a
 * method of the text that compares nothing).
 */
import { array, element, type Gen, weighted } from "@bjornpagen/testing/gen"
import { Array as Arr, Formatter, Option, Result, String as Str } from "effect"
import { RuleTester } from "oxlint/plugins-dev"
import {
	EQUALITY_OPERATORS,
	PATTERN_PREDICATES,
	PIPES,
	TEXT_PREDICATES,
	testNoSqlTextSelection
} from "#oxlint/rules/test-no-sql-text-selection.ts"

/** The options every program is linted under: a project's accessors of a statement's SQL text and its fields. */
const OPTIONS: Readonly<{ accessors: Array<string>; fields: Array<string> }> = {
	accessors: ["sentSql", "textOf"],
	fields: ["sql", "text"]
}

/** What a site is, as the property names its situations. */
export type Feature =
	| "a selection by SQL text"
	| "a selection by a text that is no SQL text"
	| "SQL text run, not selected"
	| "a program of several sites"

/** The placeholder of a site's own suffix, so the locals of two sites of one program never share a name. */
const OWN = "§"

const oneOf = (names: ReadonlyArray<string>): Gen<string> =>
	element(Option.getOrThrow(Option.liftPredicate(names, Arr.isReadonlyArrayNonEmpty)))

/**
 * A text as a site writes it: what it declares first, the expression, whether it is SQL text as the options name it,
 * and the code around a use of it: a statement of the test, or the body of a function whose parameter it is.
 */
type Text = Readonly<{
	declared: string
	written: string
	sql: boolean
	around: (code: string) => string
}>

const atTop = (code: string): string => code

const text = (declared: string, written: string, sql: boolean): Text => ({
	declared,
	written,
	sql,
	around: atTop
})

const texts: Gen<Text> = weighted<Text>([
	[2, (s) => text("", `${s.draw(oneOf(OPTIONS.accessors))}(statement)`, true)],
	[1, (s) => text("", `support.${s.draw(oneOf(OPTIONS.accessors))}(statement)`, true)],
	[2, (s) => text("", `statement.${s.draw(oneOf(OPTIONS.fields))}`, true)],
	[1, (s) => text("", `(statement?.${s.draw(oneOf(OPTIONS.fields))} as string)`, true)],
	[
		1,
		(s) => text(`const t${OWN} = ${s.draw(oneOf(OPTIONS.accessors))}(statement)\n`, `t${OWN}`, true)
	],
	[
		1,
		(s) =>
			text(`const { ${s.draw(oneOf(OPTIONS.fields))}: t${OWN} } = statement\n`, `t${OWN}`, true)
	],
	[
		1,
		(s) => {
			const field = s.draw(oneOf(OPTIONS.fields))
			return {
				declared: "",
				written: field,
				sql: true,
				around: (code) => `const f${OWN} = ({ ${field} }: Statement) => {\n\t${code}\n}`
			}
		}
	],
	[1, () => text("", "statement.name", false)],
	[1, () => text("", "render(statement)", false)],
	[1, (s) => text("", `${s.draw(oneOf(OPTIONS.accessors))}(statement).length`, false)],
	[
		1,
		(s) => text(`let t${OWN} = ${s.draw(oneOf(OPTIONS.accessors))}(statement)\n`, `t${OWN}`, false)
	],
	[1, () => text("", '"LOCK TABLE t"', false)]
])

const PART = '"LOCK TABLE"'

/** The uses that select by a text: an equality on either side, a switch, each text predicate's spelling, a pattern's. */
const selections = (t: string): Gen<string> =>
	weighted<string>([
		[
			3,
			(s) => {
				const operator = s.draw(oneOf(EQUALITY_OPERATORS))
				return s.draw(element(["text first", "part first"] as const)) === "text first"
					? `const r${OWN} = ${t} ${operator} ${PART}`
					: `const r${OWN} = ${PART} ${operator} ${t}`
			}
		],
		[1, () => `switch (${t}) {\n\tcase ${PART}:\n\t\tbreak\n}`],
		[2, (s) => `const r${OWN} = ${t}.${s.draw(oneOf(TEXT_PREDICATES))}(${PART})`],
		[1, (s) => `const r${OWN} = log.${s.draw(oneOf(TEXT_PREDICATES))}(${t})`],
		[1, (s) => `const r${OWN} = Str.${s.draw(oneOf(TEXT_PREDICATES))}(${PART})(${t})`],
		[1, (s) => `const r${OWN} = Str.${s.draw(oneOf(TEXT_PREDICATES))}(${t})(log)`],
		[
			1,
			(s) =>
				`const r${OWN} = ${s.draw(oneOf(PIPES))}(${t}, Str.${s.draw(oneOf(TEXT_PREDICATES))}(${PART}))`
		],
		[
			1,
			(s) =>
				`const r${OWN} = (${t}).${s.draw(oneOf(PIPES))}(Str.${s.draw(oneOf(TEXT_PREDICATES))}(${PART}))`
		],
		[1, (s) => `const r${OWN} = /LOCK/.${s.draw(oneOf(PATTERN_PREDICATES))}(${t})`]
	])

/** The uses that run a text and compare nothing: a query, a method that is no predicate, an ordering's comparison. */
const runs = (t: string): Gen<string> =>
	element([
		`const r${OWN} = client.query(${t})`,
		`const r${OWN} = (${t}).trim()`,
		`const r${OWN} = ${t} > ${PART}`
	] as const)

/** One site: a text and its use, the use wrapped as the text's binding needs, with the reports the contract gives it. */
type Site = Readonly<{ code: string; reports: number; feature: Feature }>

const sites: Gen<Site> = weighted<Site>([
	[
		4,
		(s) => {
			const t = s.draw(texts)
			const use = s.draw(selections(t.written))
			return {
				code: `${t.declared}${t.around(use)}`,
				reports: t.sql ? 1 : 0,
				feature: t.sql ? "a selection by SQL text" : "a selection by a text that is no SQL text"
			}
		}
	],
	[
		1,
		(s) => {
			const t = s.draw(texts)
			return {
				code: `${t.declared}${t.around(s.draw(runs(t.written)))}`,
				reports: 0,
				feature: "SQL text run, not selected"
			}
		}
	],
	[
		1,
		(s) => ({
			code: `const r${OWN} = Arr.findFirst(statements, (s) => ${s.draw(oneOf(OPTIONS.accessors))}(s) === ${PART})`,
			reports: 1,
			feature: "a selection by SQL text"
		})
	]
])

/** A program: its text, the reports the contract gives it, and its sites. */
export type Program = Readonly<{ code: string; reports: number; sites: ReadonlyArray<Site> }>

export const programs: Gen<Program> = (source) => {
	const drawn = source.draw(array(sites, { min: 1, max: 3 }))
	return {
		code: Arr.join(
			Arr.map(drawn, (one, at) => Str.replaceAll(OWN, String(at))(one.code)),
			"\n"
		),
		reports: Arr.reduce(drawn, 0, (sum, one) => sum + one.reports),
		sites: drawn
	}
}

/** The situations a program reaches: each site's kind, and several sites. */
export const featuresOf = (program: Program): ReadonlyArray<Feature> => [
	...Arr.map(program.sites, (one) => one.feature),
	...(program.sites.length > 1 ? (["a program of several sites"] as const) : [])
]

const HEADER = Arr.join(
	[
		'import { Array as Arr, pipe, String as Str } from "effect"',
		"type Statement = { readonly sql: string; readonly text: string; readonly name: string }",
		"declare const statement: Statement",
		"declare const statements: ReadonlyArray<Statement>",
		"declare const support: { readonly sentSql: (s: Statement) => string; readonly textOf: (s: Statement) => string }",
		"declare const sentSql: (s: Statement) => string",
		"declare const textOf: (s: Statement) => string",
		"declare const render: (s: Statement) => string",
		"declare const client: { readonly query: (text: string) => void }",
		"declare const log: string",
		""
	],
	"\n"
)

const LANGUAGE = { sourceType: "module", parserOptions: { lang: "ts" } } as const

/** What RuleTester makes of a program under OPTIONS: none when it reports exactly as often as the contract says, else
 * RuleTester's failure. */
export const judged = (program: Program): Option.Option<string> => {
	const code = `${HEADER}${program.code}\n`
	const options = [OPTIONS]
	const ran = Result.try(() =>
		new RuleTester({ languageOptions: LANGUAGE }).run(
			"test-no-sql-text-selection",
			testNoSqlTextSelection,
			program.reports === 0
				? { valid: [{ code, options }], invalid: [] }
				: { valid: [], invalid: [{ code, options, errors: program.reports }] }
		)
	)
	return Result.match(ran, {
		onSuccess: () => Option.none(),
		onFailure: (failure) => Option.some(Formatter.format(failure))
	})
}
