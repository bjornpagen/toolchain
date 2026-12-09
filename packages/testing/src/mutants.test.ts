/**
 * Source mutation operators (mutants.ts): programs built from statements whose mutants are known yield exactly those,
 * each at its own text, place, id and function; a family's mutants appear at each of its sites, each edit once
 * however many rules propose it; and a kill applies at the one place its original stands, stale wherever it stands
 * otherwise. Oracles are stated per property.
 */
import { Array as Arr, Effect, Option, Result, String as Str } from "effect"
import { assert } from "#assert.ts"
import {
	appliesToSql,
	counted,
	type Counts,
	droppedShape,
	elementMutantsOf,
	expectedOf,
	familyCase,
	HELD_BODY,
	heldGen,
	heldText,
	HOLDERS,
	isMade,
	killCase,
	literalGen,
	literalProgram,
	literalsText,
	literalText,
	placeOf,
	placesIn,
	programFile,
	programGen,
	statementsText,
	renamedOf,
	renamesOf,
	renamingFamily,
	SHAPES,
	unspaced
} from "#mutants.fixtures.ts"
import { applied, killApplied, mutantsOf, noFamilies } from "#mutants.ts"
import { property, ReplayToken } from "#property.ts"

/**
 * The operators against programs built from statements whose mutants are known: each statement shape names exactly the
 * operators it must yield and how many of each, its identifiers distinct so no mutant is the statement unchanged. Every
 * mutant must replace the text it names, sit at the line and column it names, carry an id no other mutant carries, and
 * name the function it sits in; and the program's operators must be exactly the sum of its statements'. A program
 * holding markup is a TSX module (programFile), whose markup only a TSX parse reads.
 */
export const statementMutants = property.explore(programGen, {
	needs: {},
	situations: [...SHAPES],
	check: (_resources, c) => (statements) =>
		Effect.gen(function* () {
			c.noteAll(Arr.map(statements, (statement) => statement.shape))
			const text = statementsText(statements)
			const file = programFile(statements)
			const mutants = yield* mutantsOf([{ file, text }], noFamilies)
			for (const mutant of mutants) {
				assert.equal(mutant.source, text)
				assert.equal(mutant.file, file)
				assert.equal(mutant.fn, "run")
				assert.equal(Str.slice(mutant.start, mutant.end)(text), mutant.original)
				assert.equal(
					applied(mutant),
					`${Str.slice(0, mutant.start)(text)}${mutant.replacement}${Str.slice(mutant.end)(text)}`
				)
				assert.deepEqual({ line: mutant.line, column: mutant.column }, placeOf(text, mutant.start))
			}
			assert.equal(
				Arr.dedupe(Arr.map(mutants, (mutant) => mutant.id)).length,
				mutants.length,
				"every mutant's id is its own"
			)
			assert.deepEqual(
				counted(Arr.map(mutants, (mutant): Counts => [[mutant.operator, 1]])),
				counted(Arr.map(statements, (statement) => expectedOf(statement.shape))),
				"the program's operators are its statements'"
			)
		}),
	oracle: {
		kind: "specification",
		name: "a table of the mutants each statement shape must yield"
	},
	kept: [
		{
			token: ReplayToken("src/mutants.test.ts#statementMutants:-:1.f.0.0.0.0.0.0"),
			reason:
				'a traced Effect.fn("span")(body, b, c), whose two pipeables yielded no pipe-stage mutant (lane N-TC-TESTING, tc-mut.1 finding 2)',
			since: "2026-12-08"
		},
		{
			token: ReplayToken("src/mutants.test.ts#statementMutants:-:1.g.0.0.0.0.0.0"),
			reason:
				'a traced Effect.fn("span", { kind: a })(body, b, c), whose span options were dropped as a pipeable and whose two pipeables yielded none (lane N-TC-TESTING, tc-mut.1 finding 2)',
			since: "2026-12-08"
		},
		{
			token: ReplayToken("src/mutants.test.ts#statementMutants:-:1.h.0.0.0.0.0.0"),
			reason:
				"a(() => false), whose one edit, false made true, was a boolean-return mutant and a boolean mutant both (lane N-TC-TESTING, tc-mut.1 finding 5)",
			since: "2026-12-08"
		},
		{
			token: ReplayToken("src/mutants.test.ts#statementMutants:-:1.i.0.0.0.0.0.0"),
			reason:
				"a(() => { return false }), whose body made { return true } and whose false made true make one text, two mutants (lane N-TC-TESTING, tc-mut.1 finding 5)",
			since: "2026-12-08"
		}
	],
	kills: [
		{
			file: "packages/testing/src/mutants.ts",
			original: "\tconst made = method(ts.isCallExpression(head) ? head : node)",
			replacement: "\tconst made = method(node)",
			why: 'A traced Effect.fn("span")(body, ...pipeables) is no making, so its pipeables yield no mutant; the property fails.'
		},
		{
			file: "packages/testing/src/mutants.ts",
			original:
				"\t\t!ts.isCallExpression(node) ||\n\t\t(ts.isCallExpression(node.parent) && node.parent.expression === node)\n",
			replacement: "\t\t!ts.isCallExpression(node)\n",
			why: "A traced Effect.fn's head is read as a making of its own, the span's name its body and its options a pipeable dropped; the property fails."
		},
		{
			file: "packages/testing/src/mutants.ts",
			original: "\t\t\tconst change = changeOf(text, { start, end }, replacement)",
			replacement:
				'\t\t\tconst change = Arr.join([operator, changeOf(text, { start, end }, replacement)], "\\u0000")',
			why: "An edit is recorded once per operator, so a(() => false)'s false made true is a boolean-return and a boolean mutant; the property fails."
		},
		{
			file: "packages/testing/src/mutants.ts",
			original: "\twhile (first < shorter && text[first] === after(first - start)) {",
			replacement: "\twhile (false) {",
			why: "A change starts where its edit's span does, so { return false } made { return true } and its false made true are two changes of one text; the property fails."
		},
		{
			file: "packages/testing/src/mutants.ts",
			original:
				'const CHAINS = [\n\t[ts.SyntaxKind.AmpersandAmpersandToken, "conjunct", " && "],\n\t[ts.SyntaxKind.BarBarToken, "disjunct", " || "]\n] as const',
			replacement: 'const CHAINS = [[ts.SyntaxKind.BarBarToken, "disjunct", " || "]] as const',
			why: "An && chain yields no conjunct mutant; the property fails."
		},
		{
			file: "packages/testing/src/mutants.ts",
			original: `syntaxOf(\`/\${source.file}\`, `,
			replacement: `syntaxOf(\`/\${source.file}.ts\`, `,
			why: "Every source is parsed as a TypeScript module, so a TSX module's markup is read as type assertions and comparisons and its mutants are not its code's, as every .tsx file given to `mutate` was; the property fails."
		}
	]
})

/**
 * A function's mutants carry the name it is known by wherever it is held: declared, a method of a class or of an object
 * literal, the value of a variable, of a property or of a class field, or the body of an Effect function's making, the
 * traced, curried `Effect.fn("span")(body, ...pipeables)` among them; and a making's mutants drop each of its
 * pipeables, never a traced span's options, each named by the function the making stands in.
 */
export const heldMutants = property.explore(heldGen, {
	needs: {},
	situations: [...HOLDERS, "a pipeable dropped"],
	check: (_resources, c) => (held) =>
		Effect.gen(function* () {
			c.note(held.holder)
			const text = heldText(held, held.pipeables)
			const mutants = yield* mutantsOf([{ file: "held.ts", text }], noFamilies)
			assert.deepEqual(
				Arr.map(
					Arr.filter(mutants, (mutant) => mutant.operator !== "pipe-stage"),
					({ operator, fn, original }) => ({ operator, fn, original })
				),
				[{ operator: "statement", fn: held.name, original: HELD_BODY }],
				"the body's one mutant, named by the function"
			)
			const dropped = isMade(held)
				? Arr.map(held.pipeables, (_, at) => heldText(held, Arr.remove(held.pipeables, at)))
				: []
			if (Arr.isReadonlyArrayNonEmpty(dropped)) {
				c.note("a pipeable dropped")
			}
			assert.deepEqual(
				Arr.map(
					Arr.filter(mutants, (mutant) => mutant.operator === "pipe-stage"),
					(mutant) => [mutant.fn, applied(mutant)]
				),
				Arr.map(dropped, (made) => ["<module>", made]),
				"each pipeable dropped, and nothing else"
			)
		}),
	oracle: {
		kind: "specification",
		name: "the function's own name on its body's one mutant, and the making with each pipeable dropped"
	},
	kept: [
		{
			token: ReplayToken("src/mutants.test.ts#heldMutants:-:1.0.0"),
			reason:
				"a class's method alpha, whose body's mutant was named <module> (lane N-TC-TESTING, tc-mut.1 finding 2)",
			since: "2026-12-08"
		},
		{
			token: ReplayToken("src/mutants.test.ts#heldMutants:-:5.0.0"),
			reason:
				"an object literal's property alpha holding an arrow, whose body's mutant was named <module> (lane N-TC-TESTING, tc-mut.1 finding 2)",
			since: "2026-12-08"
		},
		{
			token: ReplayToken("src/mutants.test.ts#heldMutants:-:a.0.1.0"),
			reason:
				'alpha = Effect.fn("span", { kind: "internal" })(body, a pipeable), whose body\'s mutant was named <module> (lane N-TC-TESTING, tc-mut.1 finding 2)',
			since: "2026-12-08"
		}
	],
	kills: [
		{
			file: "packages/testing/src/mutants.ts",
			original: "\t\tts.isPropertyAssignment(node) ||\n",
			replacement: "",
			why: "An arrow an object literal's property holds is named by nothing, so its body's mutant is named <module>; the property fails."
		},
		{
			file: "packages/testing/src/mutants.ts",
			original: "\t\t: ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)",
			replacement: "\t\t: ts.isFunctionDeclaration(node)",
			why: "A method is named by nothing, so its body's mutant is named <module>; the property fails."
		},
		{
			file: "packages/testing/src/mutants.ts",
			original:
				"\t\t? declaredName(effectFnOf(node.parent)?.body === node ? node.parent.parent : node.parent)",
			replacement: "\t\t? declaredName(node.parent)",
			why: "An Effect function's body is named by the call that makes it, which names nothing, so its mutants are named <module>; the property fails."
		}
	]
})

/**
 * A family's mutants are added at each of its sites in the files it applies to, each edit once however many rules
 * propose it.
 */
export const familyMutants = property.explore(familyCase, {
	needs: {},
	situations: [
		"a file the family skips",
		"a site in a file it applies to",
		"several sites in one file",
		"a rule proposed twice"
	],
	check:
		(_resources, c) =>
		({ files, rules }) =>
			Effect.gen(function* () {
				const expected = renamedOf(files)
				if (Arr.some(files, (file) => !appliesToSql(file.name))) {
					c.note("a file the family skips")
				}
				if (Arr.isReadonlyArrayNonEmpty(expected)) {
					c.note("a site in a file it applies to")
				}
				if (
					Arr.some(
						files,
						(file) =>
							appliesToSql(file.name) && Arr.filter(file.literals, (l) => l === "a").length > 1
					)
				) {
					c.note("several sites in one file")
				}
				if (rules > 1) {
					c.note("a rule proposed twice")
				}
				const mutants = yield* mutantsOf(
					Arr.map(files, (file) => ({ file: file.name, text: literalsText(file.literals) })),
					[renamingFamily(appliesToSql, rules)]
				)
				assert.deepEqual(renamesOf(mutants), expected)
			}),
	oracle: {
		kind: "second-implementation",
		name: 'each "a" literal of each file the family applies to, replaced by "b" alone'
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/mutants.ts",
			original: "\t\t\tif (!made.has(change)) {",
			replacement:
				'\t\t\tif (change !== changeOf(text, { start: text.length, end: text.length }, "")) {',
			why: "An edit proposed twice, by two rules or by two visits, is a mutant each time; the property fails."
		}
	]
})

/** A kill applies at the one place its original stands, and is stale wherever it stands otherwise. */
export const killAppliedOnce = property.explore(killCase, {
	needs: {},
	situations: ["applied", "nowhere", "repeated"],
	check:
		(_resources, c) =>
		({ parts, original }) =>
			Effect.sync(() => {
				const text = Arr.join(parts, "")
				const places = placesIn(text, original)
				const result = killApplied(
					{ file: "a.ts", original, replacement: "<reverted>", why: "the fix reverted" },
					text
				)
				if (places.length === 1) {
					c.note("applied")
					const [at = 0] = places
					assert.deepEqual(
						result,
						Result.succeed(
							`${Str.slice(0, at)(text)}<reverted>${Str.slice(at + original.length)(text)}`
						)
					)
				} else {
					c.note(places.length === 0 ? "nowhere" : "repeated")
					assert.deepEqual(
						Result.isFailure(result) ? Option.some(result.failure.found) : Option.none(),
						Option.some(places.length)
					)
				}
			}),
	oracle: {
		kind: "second-implementation",
		name: "the text split at every place the original stands"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/mutants.ts",
			original: "\treturn places.length === 1 && at !== undefined",
			replacement: "\treturn places.length >= 1 && at !== undefined",
			why: "A kill whose original stands in several places applies at the first of them, never stale; the property fails."
		}
	]
})

/**
 * An array literal's element mutants: one an element, each dropping that element with the separator that joins it to
 * its neighbour, so the literal that is left holds the other elements in order with no hole; each as long as its
 * element and separator, never the literal; and each beginning outside every element, the place a coverage map reads.
 * Two drops that leave one literal (two equal neighbours joined alike) are one mutant, the first.
 */
export const elementMutants = property.explore(literalGen, {
	needs: {},
	situations: [
		"the first element",
		"a later element",
		"an element a function",
		"a trailing comma",
		"a separator over lines",
		"two drops that leave one literal"
	],
	check: (_resources, c) => (literal) =>
		Effect.gen(function* () {
			c.note("the first element")
			c.note("a later element")
			if (Arr.contains(literal.items, "() => a")) {
				c.note("an element a function")
			}
			if (literal.trailing) {
				c.note("a trailing comma")
			}
			if (Arr.some(literal.joins, (join) => Str.includes("\n")(join))) {
				c.note("a separator over lines")
			}
			const { text, at } = literalProgram(literal)
			const expected = elementMutantsOf(literal, at)
			if (expected.length < literal.items.length) {
				c.note("two drops that leave one literal")
			}
			const mutants = yield* mutantsOf([{ file: "program.ts", text }], noFamilies)
			const edits = Arr.map(mutants, ({ operator, start, original, replacement }) => ({
				operator,
				start,
				original,
				replacement
			}))
			assert.deepEqual(
				edits,
				Arr.map(expected, ({ edit }) => ({ operator: "element", ...edit }))
			)
			const literalEnd = at + literalText(literal).length
			assert.deepEqual(
				Arr.map(mutants, (mutant) =>
					unspaced(
						Str.slice(
							at,
							literalEnd - mutant.original.length + mutant.replacement.length
						)(applied(mutant))
					)
				),
				Arr.map(expected, ({ dropped }) => droppedShape(literal, dropped))
			)
		}),
	oracle: {
		kind: "specification",
		name: "each element dropped with the separator next to it, the bracket kept: the others in order, no hole"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/mutants.ts",
			original: '\t\t\tadd("element", { start: left.end, end: right.end }, "")',
			replacement:
				'\t\t\tadd("element", { start: node.getStart(source), end: node.end }, "[" + Arr.join(Arr.remove(Arr.map(node.elements, (e) => Str.slice(e.getStart(source), e.end)(source.text)), index + 1), ", ") + "]")',
			why: "A later element's mutant replaces the whole literal, so a literal of n elements yields n copies of itself and a table of thousands exhausts the heap."
		},
		{
			file: "packages/testing/src/mutants.ts",
			original:
				'\t\t\t\tadd("element", { start: node.getStart(source), end: right.getStart(source) }, "[")',
			replacement:
				'\t\t\t\tadd("element", { start: left.getStart(source), end: right.getStart(source) }, "")',
			why: "The first element's mutant begins at the element, so a coverage map reads it inside the element: an unrun function there makes it uncovered."
		},
		{
			file: "packages/testing/src/mutants.ts",
			original: '\t\t\tadd("element", { start: left.end, end: right.end }, "")',
			replacement: '\t\t\tadd("element", { start: right.getStart(source), end: right.end }, "")',
			why: "A later element is dropped without its separator, leaving a hole in the literal or a comma of its own."
		}
	]
})
