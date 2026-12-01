/**
 * The test-no-sql-text-selection rule (src/oxlint/rules/test-no-sql-text-selection.ts), searched over programs of one
 * site or several, drawn from a grammar of its contract under a project's options: a text that is SQL text as they name
 * it (an accessor's call, by its name or a member's, a field, a `const` holding one, a binding destructured from a
 * field) or a neighbour that is none (another field or call, a field of the text, a `let`, a literal), selected by
 * (an equality on either side, a switch, each text predicate as a method of the text or of another, applied or piped,
 * a pattern's predicate, a finder's predicate built from an equality) or run (a query, a method that compares nothing,
 * an ordering). Every site carries the reports the contract gives it, one for a selection by SQL text and none else,
 * and oxlint's RuleTester, run in the case, must find exactly that many.
 *
 * Oracle: the specification, the rule's JSDoc read over the operators and predicates its module exports
 * (EQUALITY_OPERATORS, TEXT_PREDICATES, PATTERN_PREDICATES, PIPES) and the options the programs are linted under.
 * Features: a selection by SQL text, a selection by a text that is no SQL text, SQL text run, several sites.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect, Option } from "effect"
import { featuresOf, judged, programs } from "#oxlint/rules/test-no-sql-text-selection.fixtures.ts"

/** Reports exactly the selections by a statement's SQL text. */
export const sqlTextSelections = property.explore(programs, {
	needs: {},
	situations: [
		"a selection by SQL text",
		"a selection by a text that is no SQL text",
		"SQL text run, not selected",
		"a program of several sites"
	],
	check: (_resources, c) => (program) =>
		Effect.sync(() => {
			c.noteAll(featuresOf(program))
			assert.deepEqual(judged(program), Option.none())
		}),
	oracle: {
		kind: "specification",
		name: "the rule's stated contract over the operators and predicates its module exports and a project's accessors"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original:
				"\t\treturn Option.exists(calledName(plain.callee), (name) => Arr.contains(options.accessors, name))",
			replacement: "\t\treturn false",
			why: "An accessor's call is no SQL text, so `sentSql(statement) === \"LOCK TABLE\"`, the lock table's pick of the statement to refuse, passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original:
				"Option.exists(calledName(plain.callee), (name) => Arr.contains(options.accessors, name))",
			replacement:
				'Option.exists(plain.callee.type === "Identifier" ? Option.some(plain.callee.name) : Option.none(), (name) => Arr.contains(options.accessors, name))',
			why: "An accessor called as a member, `support.sentSql(statement)`, is no SQL text."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: "\t\treturn readsField(plain, options.fields)",
			replacement: "\t\treturn false",
			why: "A field that holds a statement's SQL text, `statement.sql`, is no SQL text."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: '\tconst plain = bare(node)\n\tif (plain.type === "CallExpression") {',
			replacement: '\tconst plain = node\n\tif (plain.type === "CallExpression") {',
			why: "SQL text under an annotation, parentheses or optional chaining, `(statement?.sql as string)`, is no SQL text."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: '\t\t\t\tdeclarator.parent.kind === "const" &&',
			replacement: "\t\t\t\tfalse &&",
			why: "A `const` that holds SQL text is not followed, so `const text = sentSql(statement)` compared by its name passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: '\t\t\t\tdeclarator.parent.kind === "const" &&',
			replacement: "\t\t\t\ttrue &&",
			why: "A `let` that once held SQL text is followed as if it still held it, so a binding the test may reassign is reported."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: "\t\t\t\t\tArr.contains(options.fields, bound.key.name)",
			replacement: "\t\t\t\t\tfalse",
			why: "A binding destructured from a field of SQL text, `({ sql }) => sql.startsWith(...)`, is no SQL text."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: "(sql(node.left) || sql(node.right))",
			replacement: "sql(node.left)",
			why: 'Only an equality\'s left side is read, so `"LOCK TABLE" === sentSql(statement)` passes.'
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: "\t\t\tif (sql(node.discriminant)) {",
			replacement: "\t\t\tif (false) {",
			why: "A switch on SQL text, each case a statement's text, passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: "\t\t\t\t\t(sql(first) ||",
			replacement: "\t\t\t\t\t(false ||",
			why: "A search for SQL text in another text, `log.includes(sentSql(statement))`, `Str.includes(sentSql(statement))(log)`, passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original:
				'\t\t\t\t\t\t(node.callee.type === "MemberExpression" && sql(node.callee.object)) ||',
			replacement: "\t\t\t\t\t\tfalse ||",
			why: 'A text predicate called as a method of SQL text, `sentSql(statement).startsWith("LOCK")`, passes.'
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original:
				"\t\tif (parent.callee === predicate) {\n\t\t\treturn Arr.head(parent.arguments)\n\t\t}",
			replacement: "\t\tif (parent.callee === predicate) {\n\t\t\treturn Option.none()\n\t\t}",
			why: 'Effect\'s String predicate applied to SQL text, `Str.includes("LOCK")(sentSql(statement))`, passes.'
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: "\t\t\tOption.contains(Arr.last(parent.arguments), predicate)",
			replacement: "\t\t\tfalse",
			why: 'Effect\'s String predicate piped from SQL text, `pipe(sentSql(statement), Str.includes("LOCK"))`, passes.'
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original:
				'\t\treturn parent.callee.type === "MemberExpression"\n\t\t\t? Option.some(parent.callee.object)\n\t\t\t: Arr.head(parent.arguments)',
			replacement: "\t\treturn Arr.head(parent.arguments)",
			why: 'A `.pipe` method\'s receiver is not read as what it pipes, so `sentSql(statement).pipe(Str.includes("LOCK"))` passes.'
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: "(isMethodCall(node, PATTERN_PREDICATES) && sql(first))",
			replacement: "false",
			why: "A pattern's predicate of SQL text, `/LOCK/.test(sentSql(statement))`, passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: "\t\t\t\tArr.contains(TEXT_PREDICATES, name)\n",
			replacement: "\t\t\t\ttrue\n",
			why: "Every call over SQL text is read as a predicate, so running it, `client.query(sentSql(statement))`, is reported."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: "\t\treturn readsField(plain, options.fields)",
			replacement:
				'\t\treturn readsField(plain, options.fields) || (plain.type === "MemberExpression" && isSqlText(context, options, plain.object))',
			why: "A field of SQL text, its `length`, is read as SQL text, so a test of its length is reported."
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original: "\t\treturn readsField(plain, options.fields)",
			replacement: '\t\treturn plain.type === "MemberExpression"',
			why: 'Every field is read as SQL text, not the options\' fields alone, so `statement.name === "LOCK TABLE"` is reported.'
		},
		{
			file: "packages/devtools/src/oxlint/rules/test-no-sql-text-selection.ts",
			original:
				"\t\t\tif (Arr.contains(EQUALITY_OPERATORS, node.operator) && (sql(node.left) || sql(node.right))) {",
			replacement: "\t\t\tif (sql(node.left) || sql(node.right)) {",
			why: 'Every binary operator is read as an equality, so an ordering of SQL text, `sentSql(statement) > "LOCK"`, is reported.'
		}
	]
})
