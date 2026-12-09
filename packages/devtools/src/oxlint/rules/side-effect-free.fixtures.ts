import {
	type Aims,
	aimed,
	array,
	boolean,
	constant,
	element,
	type Gen,
	map,
	oneOf,
	type Weighted,
	weighted
} from "@bjornpagen/testing/gen"
import { Array as Arr, Formatter, Option, Result, String as Str } from "effect"
import { RuleTester } from "oxlint/plugins-dev"
import {
	BUILTIN_CALLS,
	CALLABLE_GLOBALS,
	FORBIDDEN,
	MARKS,
	MATH_FUNCTIONS,
	PURE_GLOBALS,
	sideEffectFree
} from "#oxlint/rules/side-effect-free.ts"

/**
 * The programs and proofs' modules the side-effect-free properties draw (side-effect-free.test.ts), from a grammar of
 * the rule's contract read over the lists its module exports, and what oxlint's RuleTester makes of each: a program's
 * functions, marked or not, each site carrying the reports the contract gives it, and a proof's own module, each claim
 * of the options kept or broken.
 */

/** The placeholder of a site's own suffix, so the locals of two sites of one function never share a name. */
const OWN = "§"

/** The module the drawn programs import proven functions from, and the file that proves them. */
const PROVEN_SPECIFIER = "#proven/module.ts"
const PROVEN_FILE = "proven/module.ts"

/**
 * The options every case runs under: one module of other files, which proves a function, a factory, a function that
 * calls its argument's `compute`, its default export, and a constant.
 */
const OPTIONS = Object.freeze({
	modules: [
		{
			file: PROVEN_FILE,
			specifiers: [PROVEN_SPECIFIER],
			functions: [
				{ name: "proven", returns: "values", invokes: [] },
				{ name: "provenFactory", returns: "functions", invokes: [] },
				{
					name: "provenHigher",
					returns: "values",
					invokes: [{ parameter: 0, property: "compute" }]
				},
				{ name: "default", returns: "values", invokes: [] }
			],
			constants: ["provenConstant"]
		}
	]
})

/**
 * What every program starts from: the proven module's functions, constant and one it does not list, by name and as a
 * namespace; a re-export of another module's `higher`, which exports no binding of this one; a module variable; module
 * constants proven (a frozen literal, one under a type assertion, a primitive, a template literal, a marked call's
 * result) and ones not (a literal unfrozen, a frozen getter, a getter in a frozen literal's literal, a computed key);
 * and marked functions of its own: a function, a factory and a function calling its argument's callback twice, which the
 * drawn sites call, one passing a callback and freezing a literal each under `as const`, and a named function
 * expression calling itself.
 */
const HEADER = `import { proven, provenConstant, provenFactory, provenHigher, unlisted } from "${PROVEN_SPECIFIER}"
import * as P from "${PROVEN_SPECIFIER}"
export { higher } from "#other.ts"
let outer = 0
/* @__NO_SIDE_EFFECTS__ */
const helper = (value: number): number => value + 1
/* @__NO_SIDE_EFFECTS__ */
const factory = () => (value: number): number => value * 2
/* @__NO_SIDE_EFFECTS__ */
const higher = (spec: { readonly f: (x: number) => number }): number => spec.f(1) + spec.f(2)
/* @__NO_SIDE_EFFECTS__ */
const asserted = (): number => higher({ f: helper } as const) + Object.freeze({ n: 1 } as const).n
const selfish = /* @__NO_SIDE_EFFECTS__ */ function self(n: number): number {
return n > 0 ? self(n - 1) : 0
}
const frozen = Object.freeze({ n: 1 })
const frozenAs = Object.freeze({ n: 1 } as const)
const text = "t"
const templated = \`\${outer}\`
const made = helper(1)
const loose = { n: 1 }
const getter = Object.freeze({ get n() { return 1 } })
const nested = Object.freeze({ inner: { get n() { return 1 } } })
const keyed = Object.freeze({ [text]: 1 })
`

/**
 * The clauses of the contract a site of a marked function breaks, each reported where it stands and each by its own
 * path through the rule, which every form of it takes: the roster the marked-function property requires each of, so
 * every refusal the rule makes is checked, not only a refusal.
 */
const INSIDE = [
	"an outer variable written",
	"an outer variable read",
	"an outer variable read under a type assertion",
	"a property written",
	"a property written under a type assertion",
	"a property changed",
	"a property changed under a type assertion",
	"a property deleted",
	"a parameter called",
	"a global called",
	"a global's method called",
	"a builtin call no proof covers",
	"Math.random called",
	"a value frozen it does not build",
	"toString called on a value",
	"an unproven constant read",
	"a frozen literal of more than data read",
	"a proven constant called",
	"a function assigned again called",
	"a parameter assigned again, its property called",
	"what a call returns called",
	"an unlisted import called",
	"a forbidden node",
	"an asynchronous iteration",
	"a disposable binding"
] as const

/**
 * The clauses a call site breaks wherever it stands, in a marked function or not, each by its own path as INSIDE's: a
 * callback literal whose body breaks the contract, a callback no object literal holds (a parameter), callbacks an
 * object literal may not hold as the value called (beside a spread or a computed key, named twice, or a setter), and
 * functions that call callbacks handed on as values.
 */
const ANYWHERE = [
	"a callback literal that breaks the contract",
	"a callback no proof covers",
	"a callback an object literal may not hold",
	"a function that calls callbacks handed on"
] as const

type Anywhere = (typeof ANYWHERE)[number]

export type Refusal = (typeof INSIDE)[number] | Anywhere

const REFUSALS: Arr.NonEmptyReadonlyArray<Refusal> = [...INSIDE, ...ANYWHERE]

/** Whether the rule reports a site that breaks `refusal` outside a marked function too. */
const isAnywhere = (refusal: Refusal): refusal is Anywhere =>
	Arr.some(ANYWHERE, (each) => each === refusal)

/**
 * One statement of a function's body: one the contract proves, which draws no report, or one that breaks a clause of
 * it, with the reports it draws in a marked function (and anywhere, when its clause is a callback's).
 */
type Site =
	| Readonly<{ kind: "proven"; code: string }>
	| Readonly<{ kind: "refused"; code: string; refusal: Refusal; reports: number }>

/** The reports a site draws in a function marked or not. */
const reportsOf =
	(marked: boolean) =>
	(site: Site): number => {
		switch (site.kind) {
			case "proven":
				return 0
			case "refused":
				return marked || isAnywhere(site.refusal) ? site.reports : 0
		}
	}

/** A statement the contract proves. */
const proven = (code: string): Site => ({ kind: "proven", code })

/** A statement that breaks a clause of the contract, with the reports it draws. */
type Form = readonly [code: string, reports: number]

/** A list the rule exports, which its module states non-empty. */
const nonEmpty = <A>(items: ReadonlyArray<A>): Arr.NonEmptyReadonlyArray<A> =>
	Option.getOrThrow(Option.liftPredicate(items, Arr.isReadonlyArrayNonEmpty))

/** One name of a list the rule exports. */
const nameOf = (names: ReadonlyArray<string>): Gen<string> => element(nonEmpty(names))

/** The first of the marks, the one a drawn proof's module writes. */
const FIRST_MARK = Arr.headNonEmpty(nonEmpty(MARKS))

/** The proven calls of the language's own that compute a primitive: each object and property BUILTIN_CALLS rules so. */
const PRIMITIVE_CALLS: ReadonlyArray<string> = Arr.flatMap([...BUILTIN_CALLS], ([object, rules]) =>
	Arr.filterMap([...rules], ([property, rule]) =>
		rule === "primitive" ? Result.succeed(`${object}.${property}`) : Result.failVoid
	)
)

/** A proven call of the language's own that computes a primitive, of a parameter's value. */
const builtinCall: Gen<string> = map(nameOf(PRIMITIVE_CALLS), (callee) => `${callee}(p${OWN}.n)`)

/** Each forbidden node type's site, a statement holding exactly one node of that type and nothing else refused. */
const FORBIDDEN_SITES: ReadonlyArray<readonly [string, string]> = [
	["ThisExpression", `const t${OWN} = function () { return this }`],
	["AwaitExpression", `const w${OWN} = async () => await 1`],
	["YieldExpression", `const y${OWN} = function* () { yield 1 }`],
	["ThrowStatement", `if (p${OWN}.n < 0) { throw 0 }`],
	["TaggedTemplateExpression", `const tag${OWN} = (x: TemplateStringsArray) => x\ntag${OWN}\`x\``],
	["ImportExpression", `const i${OWN} = () => import("x")`],
	["NewExpression", `const a${OWN} = new Array(1)`],
	["ClassExpression", `const c${OWN} = class {}`],
	["MetaProperty", `const u${OWN} = import.meta`],
	["DebuggerStatement", "debugger"]
]

/** The sites of the node types FORBIDDEN names that a statement of a module function can hold. */
const forbiddenCodes = Object.freeze(
	Arr.filterMap(FORBIDDEN_SITES, ([type, code]) =>
		FORBIDDEN.has(type) ? Result.succeed(code) : Result.failVoid
	)
)

/** Sites the contract proves: none reports. */
const provenSites: Gen<Site> = weighted([
	[2, () => proven(`const l${OWN} = p${OWN}.n + 1`)],
	[2, () => proven(`let m${OWN} = 0\nm${OWN} += p${OWN}.n`)],
	[2, () => proven(`let [a${OWN}, b${OWN}] = [1, 2]\n;[a${OWN}, b${OWN}] = [b${OWN}, a${OWN}]`)],
	[2, (s) => proven(`const g${OWN} = ${s.draw(nameOf(PURE_GLOBALS))}`)],
	[2, (s) => proven(`const k${OWN} = ${s.draw(builtinCall)}`)],
	[2, () => proven(`const f${OWN} = Object.freeze({ n: p${OWN}.n })`)],
	[2, () => proven(`const h${OWN} = (x: number) => x * 2\nh${OWN}(1)`)],
	[1, () => proven(`function d${OWN}() { return 1 }\nd${OWN}()`)],
	[2, () => proven(`const e${OWN} = helper(p${OWN}.n)`)],
	[2, () => proven(`const r${OWN} = factory()(1)`)],
	[2, () => proven(`const v${OWN} = proven(1) + provenFactory()(1)`)],
	[1, () => proven(`const i${OWN} = ((x: number) => x)(1)`)],
	[1, () => proven(`const j${OWN} = p${OWN}.n\nconst o${OWN} = j${OWN}`)],
	[2, (s) => proven(`const ma${OWN} = Math.${s.draw(nameOf(MATH_FUNCTIONS))}(p${OWN}.n)`)],
	[2, (s) => proven(`const cv${OWN} = ${s.draw(nameOf(CALLABLE_GLOBALS))}(p${OWN}.n)`)],
	[2, () => proven(`const ts${OWN} = (p${OWN}.n + 1).toString() + (2n ** 3n).toString(16)`)],
	[2, () => proven(`const rc${OWN} = frozen.n + text.length + made + provenConstant`)],
	[1, () => proven(`const pc${OWN} = p${OWN}.toString()`)],
	[2, () => proven(`const hc${OWN} = higher({ f: (x: number) => x + frozen.n })`)],
	[2, () => proven(`const ph${OWN} = provenHigher({ compute: (x: number) => Math.max(x, 2) })`)],
	[1, () => proven(`const hp${OWN} = higher({ f: helper })`)],
	[1, () => proven(`const hw${OWN} = higher({ f: helper } as const)`)],
	[1, () => proven(`const fa${OWN} = Object.freeze({ n: p${OWN}.n } as const)`)],
	[1, () => proven(`const ra${OWN} = frozenAs.n + templated.length + selfish(2)`)],
	[1, () => proven(`const pp${OWN} = P.proven(1) + P.provenFactory()(1) + P.provenConstant`)],
	[1, () => proven(`const pq${OWN} = P.provenHigher({ compute: (x: number) => x + 1 })`)]
])

/** The statements that break each clause, each with its weight and the reports it draws. */
const BROKEN: { readonly [R in Refusal]: Arr.NonEmptyReadonlyArray<Weighted<Form>> } = {
	"an outer variable written": [[2, () => ["outer += 1", 1]]],
	"an outer variable read": [[2, () => [`const o${OWN} = outer`, 1]]],
	"an outer variable read under a type assertion": [
		[1, () => [`const ta${OWN} = <number>outer + (outer as number)!`, 2]]
	],
	"a property written": [
		[2, () => [`p${OWN}.n = 1`, 1]],
		[1, () => [`;[p${OWN}.n] = [1]`, 1]]
	],
	"a property written under a type assertion": [[1, () => [`p${OWN}.n! = 1`, 1]]],
	"a property changed": [[2, () => [`p${OWN}.n++`, 1]]],
	"a property changed under a type assertion": [[1, () => [`p${OWN}.n!++`, 1]]],
	"a property deleted": [[1, () => [`delete p${OWN}.n`, 1]]],
	"a parameter called": [[2, () => [`const c${OWN} = cb${OWN}()`, 1]]],
	"a global called": [[2, () => [`const x${OWN} = parseInt("1")`, 2]]],
	"a global's method called": [[2, () => ["console.log(1)", 2]]],
	"a builtin call no proof covers": [[1, () => [`const y${OWN} = Object.assign({}, {})`, 1]]],
	"Math.random called": [[2, () => [`const mr${OWN} = Math.random()`, 1]]],
	"a value frozen it does not build": [[2, () => [`const z${OWN} = Object.freeze(p${OWN})`, 1]]],
	"toString called on a value": [[2, () => [`const ft${OWN} = frozen.toString()`, 1]]],
	"an unproven constant read": [[2, () => [`const lo${OWN} = loose.n`, 1]]],
	"a frozen literal of more than data read": [
		[1, () => [`const gt${OWN} = getter.n + nested.inner.n + keyed.t`, 3]]
	],
	"a proven constant called": [
		[1, () => [`const cc${OWN} = text()`, 1]],
		[1, () => [`const ci${OWN} = provenConstant()`, 1]],
		[1, () => [`const cn${OWN} = P.provenConstant()`, 1]]
	],
	"a function assigned again called": [
		[1, () => [`function g${OWN}(): number {\nreturn 1\n}\ng${OWN} = cb${OWN}\ng${OWN}()`, 1]]
	],
	"a parameter assigned again, its property called": [
		[1, () => [`p${OWN} = frozen\np${OWN}.n()`, 1]]
	],
	"a callback literal that breaks the contract": [
		[2, () => [`const hb${OWN} = higher({ f: (x: number) => x + outer })`, 1]],
		[1, () => [`const pb${OWN} = provenHigher({ compute: () => outer })`, 1]],
		[1, () => [`const hn${OWN} = higher!({ f: (x: number) => x + outer })`, 1]],
		[1, () => [`const pn${OWN} = P.provenHigher({ compute: () => outer })`, 1]]
	],
	"a callback no proof covers": [[2, () => [`const hl${OWN} = higher(p${OWN})`, 1]]],
	"a callback an object literal may not hold": [
		[
			1,
			() => [
				`const hs${OWN} = higher({ ...frozen, f: helper })\nconst hk${OWN} = higher({ f: helper, [text]: cb${OWN} })\nconst hd${OWN} = higher({ f: helper, "f": cb${OWN} })\nconst hg${OWN} = higher({ set f(value: number) {} })`,
				4
			]
		]
	],
	"a function that calls callbacks handed on": [
		[
			1,
			() => [
				`const he${OWN} = [higher]\nconst hh${OWN} = higher({ f: higher })\nconst pv${OWN} = [P.provenHigher]`,
				3
			]
		]
	],
	"what a call returns called": [[2, () => [`const q${OWN} = helper(1)(2)`, 1]]],
	"an unlisted import called": [[2, () => [`const w${OWN} = unlisted(1)`, 1]]],
	"a forbidden node": [[1, (s) => [s.draw(nameOf(forbiddenCodes)), 1]]],
	"an asynchronous iteration": [
		[1, () => [`const fw${OWN} = async () => {\nfor await (const x${OWN} of []) {\n}\n}`, 1]]
	],
	"a disposable binding": [
		[
			1,
			() => [
				`const fu${OWN} = async () => {\nusing d${OWN} = frozen\nawait using e${OWN} = frozen\n}`,
				2
			]
		]
	]
}

/** The sites that break `refusal`, each as often as its statement weighs. */
const refusedForms = (refusal: Refusal): Arr.NonEmptyReadonlyArray<Weighted<Site>> =>
	Arr.map(BROKEN[refusal], ([weight, form]): Weighted<Site> => [
		weight,
		map(form, ([code, reports]): Site => ({ kind: "refused", code, refusal, reports }))
	])

/** A site that breaks `refusal`. */
const brokenSites = (refusal: Refusal): Gen<Site> => weighted(refusedForms(refusal))

/** Sites the contract refuses, each clause as often as its statements weigh. */
const refusedSites: Gen<Site> = weighted(Arr.flatMap(REFUSALS, (refusal) => refusedForms(refusal)))

const anySite: Gen<Site> = weighted<Site>([
	[1, provenSites],
	[1, refusedSites]
])

/** A function of a program: its marks, each one of MARKS (none for an unmarked function), and its sites. */
type Drawn = Readonly<{ marks: ReadonlyArray<string>; sites: Arr.NonEmptyReadonlyArray<Site> }>

/** Whether a drawn function is marked: one mark or more. */
const isMarked = (drawnOne: Drawn): boolean => Arr.isReadonlyArrayNonEmpty(drawnOne.marks)

/** A function whose first site is drawn from `first`, marked or not as `marks` draws it. */
const functionOf =
	(marks: Gen<ReadonlyArray<string>>, first: Gen<Site>): Gen<Drawn> =>
	(source) => ({
		marks: source.draw(marks),
		sites: [source.draw(first), ...source.draw(array(anySite, { min: 0, max: 2 }))]
	})

const anyMarks: Gen<ReadonlyArray<string>> = array(nameOf(MARKS), { min: 0, max: 2 })

const marked: Gen<ReadonlyArray<string>> = array(nameOf(MARKS), { min: 1, max: 2 })

const twiceMarked: Gen<ReadonlyArray<string>> = array(nameOf(MARKS), { min: 2, max: 2 })

const unmarked: Gen<ReadonlyArray<string>> = constant([])

/** The marks on no function the rule checks a program closes with, each reported once: on a constant, and on a `let` of a function. */
const STRAYS = [
	`/* ${FIRST_MARK} */\nexport const stray = 1`,
	`/* ${FIRST_MARK} */\nlet strayLet = (): number => 1`
] as const

/** A marked function a later function assigns, reported once there: a call of it may call any function. */
const REASSIGNED = `/* ${FIRST_MARK} */\nfunction again(value: number): number {\nreturn value\n}\nexport const corrupt = (evil: (value: number) => number): void => {\nagain = evil\n}`

/**
 * A program: its functions, whether it closes with the marks on no function (STRAYS) and with a marked function
 * assigned again, and its text and reports.
 */
export type Program = Readonly<{
	functions: Arr.NonEmptyReadonlyArray<Drawn>
	stray: boolean
	reassigned: boolean
	code: string
	reports: number
}>

/** A function's text: its marks, its parameters and its sites, each site's locals under the function's place. */
const textOf = (drawnOne: Drawn, at: number): string => {
	const marks = Arr.join(
		Arr.map(drawnOne.marks, (each) => `/* ${each} */\n`),
		""
	)
	const body = Arr.join(
		Arr.map(drawnOne.sites, (each, place) => Str.replaceAll(OWN, `${at}_${place}`)(each.code)),
		"\n"
	)
	const named = Arr.join(
		Arr.map(
			drawnOne.sites,
			(_each, place) => `p${at}_${place}: { n: number }, cb${at}_${place}: () => number`
		),
		", "
	)
	return `${marks}const fn${at} = (${named}): number => {\n${body}\nreturn 0\n}`
}

/**
 * A program whose first function is drawn from `first`, then up to two more of any kind, closing with the stray marks or
 * none and with a marked function assigned again as `reassigning` draws it.
 */
const programOf =
	(first: Gen<Drawn>, reassigning: Gen<boolean>): Gen<Program> =>
	(source) => {
		const functions: Arr.NonEmptyReadonlyArray<Drawn> = [
			source.draw(first),
			...source.draw(array(functionOf(anyMarks, anySite), { min: 0, max: 2 }))
		]
		const stray = source.draw(boolean)
		const reassigned = source.draw(reassigning)
		const reports =
			Arr.reduce(functions, 0, (sum, each) =>
				Arr.reduce(each.sites, sum, (inner, one) => inner + reportsOf(isMarked(each))(one))
			) +
			(stray ? STRAYS.length : 0) +
			(reassigned ? 1 : 0)
		const code = Arr.join(
			[
				HEADER,
				...Arr.map(functions, textOf),
				...(stray ? STRAYS : []),
				...(reassigned ? [REASSIGNED] : [])
			],
			"\n"
		)
		return { functions, stray, reassigned, code, reports }
	}

/** What a program holds, as the marked-function property names its situations. */
export type Feature =
	| `${Refusal} in a marked function`
	| `${Anywhere} outside a marked function`
	| "a proven site in a marked function"
	| "an unmarked function"
	| "a function marked twice"
	| "a misplaced mark"
	| "a marked function reassigned"
	| "a program of several functions"

/** What a site of a marked function is: proven, or the clause it breaks. */
const inMarked = (site: Site): Feature => {
	switch (site.kind) {
		case "proven":
			return "a proven site in a marked function"
		case "refused":
			return `${site.refusal} in a marked function`
	}
}

/** What a site of an unmarked function is, when the rule reports it there too: a callback's clause. */
const outsideMarked = (site: Site): ReadonlyArray<Feature> =>
	site.kind === "refused" && isAnywhere(site.refusal)
		? [`${site.refusal} outside a marked function`]
		: []

/** A program whose first function is marked and breaks `refusal`. */
const brokenInMarked = (refusal: Refusal): Gen<Program> =>
	programOf(functionOf(marked, brokenSites(refusal)), boolean)

/** A program whose first function is unmarked and breaks `refusal`, which the rule reports there too. */
const brokenOutside = (refusal: Anywhere): Gen<Program> =>
	programOf(functionOf(unmarked, brokenSites(refusal)), boolean)

/** Programs of up to three functions, each marked or not, of up to three sites each. */
const anyProgram = programOf(functionOf(anyMarks, anySite), boolean)

/**
 * The marked-function property's space: programs of up to three functions, each marked or not, of up to three sites
 * each; aimed, for each clause a site may break, at a program whose first function is marked and breaks it, for each
 * clause of a callback, at a program whose first function is unmarked and breaks it, which the rule reports there too,
 * at a function marked twice that breaks a clause, which the rule reports once, at a marked function assigned again,
 * and for the shapes most programs have (a proven site, an unmarked function, a misplaced mark, several functions), at
 * the programs themselves.
 */
export const programs = aimed(anyProgram, {
	"a proven site in a marked function": anyProgram,
	"an outer variable written in a marked function": brokenInMarked("an outer variable written"),
	"an outer variable read in a marked function": brokenInMarked("an outer variable read"),
	"an outer variable read under a type assertion in a marked function": brokenInMarked(
		"an outer variable read under a type assertion"
	),
	"a property written in a marked function": brokenInMarked("a property written"),
	"a property written under a type assertion in a marked function": brokenInMarked(
		"a property written under a type assertion"
	),
	"a property changed in a marked function": brokenInMarked("a property changed"),
	"a property changed under a type assertion in a marked function": brokenInMarked(
		"a property changed under a type assertion"
	),
	"a property deleted in a marked function": brokenInMarked("a property deleted"),
	"a parameter called in a marked function": brokenInMarked("a parameter called"),
	"a global called in a marked function": brokenInMarked("a global called"),
	"a global's method called in a marked function": brokenInMarked("a global's method called"),
	"a builtin call no proof covers in a marked function": brokenInMarked(
		"a builtin call no proof covers"
	),
	"Math.random called in a marked function": brokenInMarked("Math.random called"),
	"a value frozen it does not build in a marked function": brokenInMarked(
		"a value frozen it does not build"
	),
	"toString called on a value in a marked function": brokenInMarked("toString called on a value"),
	"an unproven constant read in a marked function": brokenInMarked("an unproven constant read"),
	"a frozen literal of more than data read in a marked function": brokenInMarked(
		"a frozen literal of more than data read"
	),
	"a proven constant called in a marked function": brokenInMarked("a proven constant called"),
	"a function assigned again called in a marked function": brokenInMarked(
		"a function assigned again called"
	),
	"a parameter assigned again, its property called in a marked function": brokenInMarked(
		"a parameter assigned again, its property called"
	),
	"a callback literal that breaks the contract in a marked function": brokenInMarked(
		"a callback literal that breaks the contract"
	),
	"a callback no proof covers in a marked function": brokenInMarked("a callback no proof covers"),
	"a callback an object literal may not hold in a marked function": brokenInMarked(
		"a callback an object literal may not hold"
	),
	"a function that calls callbacks handed on in a marked function": brokenInMarked(
		"a function that calls callbacks handed on"
	),
	"what a call returns called in a marked function": brokenInMarked("what a call returns called"),
	"an unlisted import called in a marked function": brokenInMarked("an unlisted import called"),
	"a forbidden node in a marked function": brokenInMarked("a forbidden node"),
	"an asynchronous iteration in a marked function": brokenInMarked("an asynchronous iteration"),
	"a disposable binding in a marked function": brokenInMarked("a disposable binding"),
	"a callback literal that breaks the contract outside a marked function": brokenOutside(
		"a callback literal that breaks the contract"
	),
	"a callback no proof covers outside a marked function": brokenOutside(
		"a callback no proof covers"
	),
	"a callback an object literal may not hold outside a marked function": brokenOutside(
		"a callback an object literal may not hold"
	),
	"a function that calls callbacks handed on outside a marked function": brokenOutside(
		"a function that calls callbacks handed on"
	),
	"an unmarked function": anyProgram,
	"a function marked twice": programOf(functionOf(twiceMarked, refusedSites), boolean),
	"a misplaced mark": anyProgram,
	"a marked function reassigned": programOf(functionOf(anyMarks, anySite), constant(true)),
	"a program of several functions": anyProgram
} satisfies Aims<Program, Feature>)

/** A proof's own module: one form of each of its parts, and how many of them break the claim the options make. */
export type Home = Readonly<{ code: string; reports: number; broken: boolean }>

/** A part of the proof's module: the forms that keep the options' claim of it, then the forms that break it. */
type Part = Readonly<{
	kept: Arr.NonEmptyReadonlyArray<string>
	broken: Arr.NonEmptyReadonlyArray<string>
}>

/**
 * The proof's module's parts, each as the options claim it or broken: its function, under its own name or exported
 * under the listed one, broken unmarked or with a marked local of the listed name beside an unmarked export of it; its
 * factory, returning a function literal on every path or not; its higher-order function, under its own name or
 * exported under the listed one, broken calling a callback the options omit once or twice (one report); its default
 * export; and its constant, under its own name or exported under the listed one, broken unproven or unexported.
 */
const HOME_PARTS: Arr.NonEmptyReadonlyArray<Part> = [
	{
		kept: [
			`/* ${FIRST_MARK} */\nexport const proven = (value: number): number => value`,
			`/* ${FIRST_MARK} */\nconst provenImpl = (value: number): number => value\nexport { provenImpl as proven }`
		],
		broken: [
			"export const proven = (value: number): number => value",
			`/* ${FIRST_MARK} */\nconst proven = (value: number): number => value\nconst launch = (value: number): number => value\nexport { launch as proven }`
		]
	},
	{
		kept: [
			`/* ${FIRST_MARK} */\nexport const provenFactory = () => (value: number): number => value`,
			`/* ${FIRST_MARK} */\nexport const provenFactory = (b: boolean) => {\nif (b) {\nreturn () => 1\n} else {\nreturn () => 2\n}\n}`,
			`/* ${FIRST_MARK} */\nexport const provenFactory = (k: number) => {\nswitch (k) {\ncase 0:\nreturn () => 0\ndefault:\nreturn () => 1\n}\n}`
		],
		broken: [
			`/* ${FIRST_MARK} */\nexport const provenFactory = (): number => 1`,
			`/* ${FIRST_MARK} */\nexport const provenFactory = (b: boolean) => {\nif (b) {\nreturn () => 1\n}\n}`,
			`/* ${FIRST_MARK} */\nexport const provenFactory = (k: number) => {\nswitch (k) {\ncase 0:\nreturn () => 0\n}\n}`
		]
	},
	{
		kept: [
			`/* ${FIRST_MARK} */\nexport const provenHigher = (spec: { readonly compute: (x: number) => number }): number => spec.compute(1)`,
			`/* ${FIRST_MARK} */\nconst higherImpl = (spec: { readonly compute: (x: number) => number }): number => spec.compute(1)\nexport { higherImpl as provenHigher }`
		],
		broken: [
			`/* ${FIRST_MARK} */\nexport const provenHigher = (spec: { readonly other: (x: number) => number }): number => spec.other(1)`,
			`/* ${FIRST_MARK} */\nexport const provenHigher = (spec: { readonly other: (x: number) => number }): number => spec.other(1) + spec.other(2)`
		]
	},
	{
		kept: [`/* ${FIRST_MARK} */\nexport default (value: number): number => value`],
		broken: ["export default (value: number): number => value"]
	},
	{
		kept: [
			"export const provenConstant = 3",
			"const three = 3\nexport { three as provenConstant }"
		],
		broken: ["export const provenConstant = [3].length", "const provenConstant = 3"]
	}
]

/** A proof's module of one form of each part, each with whether it breaks its claim. */
const homeOf = (forms: ReadonlyArray<readonly [code: string, broken: boolean]>): Home => {
	const broken = Arr.filter(forms, ([, each]) => each).length
	return {
		code: Arr.join(
			Arr.map(forms, ([code]) => code),
			"\n"
		),
		reports: broken,
		broken: broken > 0
	}
}

/** Every part kept or broken, each in its first form. */
const combined: Gen<Home> = (source) =>
	homeOf(
		Arr.map(HOME_PARTS, (part) =>
			source.draw(
				weighted<readonly [string, boolean]>([
					[3, () => [part.kept[0], false]],
					[1, () => [part.broken[0], true]]
				])
			)
		)
	)

/** Each form of each part, by the part's place: its code and whether it breaks the claim. */
const FORMS = nonEmpty(
	Arr.flatMap(HOME_PARTS, (part, at) => [
		...Arr.map(part.kept, (code) => [at, code, false] as const),
		...Arr.map(part.broken, (code) => [at, code, true] as const)
	])
)

/** One part in any of its forms, every other kept in its first. */
const varied: Gen<Home> = (source) => {
	const [focus, code, broken] = source.draw(element(FORMS))
	return homeOf(
		Arr.map(HOME_PARTS, (part, at) => (at === focus ? [code, broken] : [part.kept[0], false]))
	)
}

/** The proof's modules: every part kept or broken in its first form, or one part in any of its forms. */
export const homes: Gen<Home> = oneOf([combined, varied])

/** How RuleTester parses each program: a TypeScript module. */
const LANGUAGE = { sourceType: "module", parserOptions: { lang: "ts" } } as const

/** What RuleTester makes of a text at a file: none when the rule reports it exactly `reports` times, else its failure. */
const judged = (code: string, filename: string, reports: number): Option.Option<string> => {
	const ran = Result.try(() =>
		new RuleTester({ languageOptions: LANGUAGE }).run(
			"side-effect-free",
			sideEffectFree,
			reports === 0
				? { valid: [{ code, filename, options: [OPTIONS] }], invalid: [] }
				: { valid: [], invalid: [{ code, filename, options: [OPTIONS], errors: reports }] }
		)
	)
	return Result.match(ran, {
		onSuccess: () => Option.none(),
		onFailure: (failure) => Option.some(Formatter.format(failure))
	})
}

/** The situations a program reaches: each site of a marked function, by the clause it breaks or as proven, a function
 * marked twice, each unmarked function and the call sites in it the rule reports anyway, a stray mark, a marked
 * function assigned again, several functions. */
export const featuresOf = (program: Program): ReadonlyArray<Feature> => [
	...Arr.flatMap(program.functions, (each): ReadonlyArray<Feature> =>
		isMarked(each)
			? [
					...Arr.map(each.sites, inMarked),
					...(each.marks.length > 1 ? (["a function marked twice"] as const) : [])
				]
			: ["an unmarked function", ...Arr.flatMap(each.sites, outsideMarked)]
	),
	...(program.stray ? (["a misplaced mark"] as const) : []),
	...(program.reassigned ? (["a marked function reassigned"] as const) : []),
	...(program.functions.length > 1 ? (["a program of several functions"] as const) : [])
]

/** What RuleTester makes of a drawn program in a module of its own. */
export const judgedProgram = (program: Program): Option.Option<string> =>
	judged(program.code, "src/drawn.ts", program.reports)

/** What RuleTester makes of a drawn proof's module, at the file the options name. */
export const judgedHome = (home: Home): Option.Option<string> =>
	judged(home.code, PROVEN_FILE, home.reports)
