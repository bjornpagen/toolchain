/**
 * The no-case-list rule (src/oxlint/rules/no-case-list.ts), searched over test modules and source modules of one
 * property or several, drawn from a grammar of the spaces its contract reads in a property's spec (the testing
 * library's searches as its oxlint module states them: `property.explore(space, spec)`, through a namespace import
 * too, the space aimed, beside recorded values or neither; the old `explore`'s spec field, written in place or spread
 * into it): a list written in the module, held by a constant, through an object literal's spread or by the place a
 * destructuring constant binds, or handed in place; a list imported, by name, by default or through a namespace, from a
 * module of the tests (a subpath import, a relative path, the directory beside, a package's test directory) or a file
 * the options name as cases, or from a roster or a dictionary door; its members through a method, a spread copy or a
 * constant holding `element`; one value (`constant`, a range of one value, its bounds equal integers or one
 * expression); the index of a list (`int(0, xs.length - 1)`, through a constant, and mapped back to the list); a list
 * handed to the dictionary's mint; a choice whose options are all case lists or not (one value each, or one shared
 * generator), an option spread into it, its weights held or computed; a cycle of constants; and a range its bounds define. Every property
 * carries the reports the contract gives it in the module it is drawn in, each by what it says its space is (one
 * value, a choice, the members of a list of cases, the index of one), and oxlint's RuleTester, run in the case, must
 * find exactly those, in order.
 *
 * Oracle: the specification, the rule's JSDoc over the testing library's case lists (CASE_LISTS) and test scope.
 * Features: a written list, an imported list, one value, a choice, an index of a list, a space that is no case list,
 * a module of test scope, a source module, a program of several properties.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect, Option } from "effect"
import { featuresOf, judged, programs } from "#oxlint/rules/no-case-list.fixtures.ts"

/** Reports exactly the spaces that are case lists in the module they are drawn in, each as what it is. */
export const caseListSpaces = property.explore(programs, {
	needs: {},
	situations: [
		"a written list",
		"an imported list",
		"one value",
		"a choice",
		"an index of a list",
		"a space that is no case list",
		"a module of test scope",
		"a source module",
		"a program of several properties"
	],
	check: (_resources, c) => (program) =>
		Effect.sync(() => {
			c.noteAll(featuresOf(program))
			assert.deepEqual(judged(program), Option.none())
		}),
	oracle: {
		kind: "specification",
		name: "the rule's stated contract over the testing library's case lists and test scope"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/oxlint/plugin.ts",
			original: '\t\t\tnames: ["map", "span", "aimed", "finite", "recorded"],',
			replacement: '\t\t\tnames: ["map", "span", "aimed", "finite"],',
			why: "A case list beside recorded values (gen.ts recorded) is no case list the rule reads, so a property over recorded(element(list), values) is never reported."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: '\t\t\treturn entry.kind === "visiting" ? onCycle : entry.value\n',
			replacement: "\t\t\treturn onCycle\n",
			why: "A node read once answers as a cycle does when read again, the shared seen set's poisoning: the second option of a choice over one shared generator reads nothing, and the choice escapes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: '\t\tcache.set(node, { kind: "visiting" })\n',
			replacement: "\t\tcache.delete(node)\n",
			why: "Without the mark of an analysis in progress a cycle of constants (`const a = b; const b = a`) recurses without bound, and the rule throws."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: "\t\t\t\t\t? boundBy(declarator.id, declarator.init, definition.name)\n",
			replacement: "\t\t\t\t\t? Option.some(declarator.init)\n",
			why: "A destructuring constant holds its declaration's whole value: `const { xs } = { xs: rows }` is an object and no list, and `const [xs] = [roster]` in test scope a list written there."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original:
				'\t\t\t\t\t\tspread.kind === "expression" ? lookupOf(name)(spread.node) : { kind: "unknown" }\n',
			replacement: '\t\t\t\t\t\t({ kind: "unknown" })\n',
			why: "An object literal's spread tells nothing: a list held through `{ ...base }`, and a spec's field spread into it, are never read."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: '\t\t\treturn Option.some({ kind: "default", module })\n',
			replacement: "\t\t\treturn Option.none()\n",
			why: 'A default import names nothing: `import cases from "#test/cases.ts"; element(cases)` passes.'
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original:
				'\t\t\t\t? Option.some({ module: imported.module, name: Arr.join(members, ".") })\n',
			replacement:
				'\t\t\t\t? Option.some({ module: imported.module, name: Arr.join(Arr.take(members, 1), ".") })\n',
			why: "A namespace import is read one member deep: `testing.property.explore` names `property`, which is no search."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: "\t\t\t!dictionaries.has(module) && isCaseFile(locatedOf(file, module))\n",
			replacement:
				"\t\t\t!dictionaries.has(module) && isTestScope(locatedOf(file, module).relative)\n",
			why: "An imported module is judged by test scope alone: a list imported from a file the options name as cases passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: '\tspecifier === "." ||\n',
			replacement: "",
			why: "The specifier `.` is read as a package's, naming no file: a list imported from the directory beside a test passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: "\t\t\t\t\t\t? [callee.object]\n",
			replacement: "\t\t\t\t\t\t? []\n",
			why: "A method call's receiver is not read: `element(cases.slice(0))` passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: "\t\t\t\t\treturn ownListsAreCases && written\n",
			replacement:
				"\t\t\t\t\treturn written && !ownListsAreCases\n\t\t\t\t\t\t? Option.none()\n\t\t\t\t\t\t: written\n",
			why: 'A source module\'s array literal that writes an item of its own holds no list: `element([...cases, "extra"])` over imported cases passes there.'
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original:
				'\t\t\t\t\toriginOf(argument.type === "SpreadElement" ? argument.argument : argument)\n',
			replacement: "\t\t\t\t\toriginOf(argument)\n",
			why: "A call's spread argument is not read: `element(Array.of(...cases))` passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original:
				"\t\t\t\t\t\treturn isPrimitiveLiteral(held) || Option.isSome(integerOf(held)) ? [] : [held]\n",
			replacement: "\t\t\t\t\t\treturn isPrimitiveLiteral(held) ? [] : [held]\n",
			why: "A weight computed (`1 + 1`) is taken for an option, which is no case list, so the choice passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original:
				'\t\t\t\tconst option = expression.type === "SpreadElement" ? expression.argument : expression\n',
			replacement: "\t\t\t\tconst option = expression\n",
			why: "A choice's spread option is taken for an option itself, which is no case list: `oneOf([constant(1), ...[constant(2)]])` passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: "\t\t\t\tonSome: ([low, high]) => low === high,\n",
			replacement:
				"\t\t\t\tonSome: () => context.sourceCode.getText(lo) === context.sourceCode.getText(hi),\n",
			why: "A range's integer bounds are compared as text: `int(1_000, 1000)`, `int(1 + 2, 3)` and `int(lo, 0)` for `const lo = 0` pass."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: "\t\t\t\tOption.flatMap(targetOf(node), (target): Option.Option<Origin> => {\n",
			replacement:
				'\t\t\t\tOption.flatMap(Option.some<Target>({ kind: "expression", node }), (target): Option.Option<Origin> => {\n',
			why: "A range's bound is read as written, not through constants: `const n = cases.length; int(0, n - 1)` passes."
		},
		{
			file: "packages/devtools/src/oxlint/rules/no-case-list.ts",
			original: '\t\t\t\t\t\t\t\t\t? Option.some({ kind: "choice", arms: lists })\n',
			replacement: "\t\t\t\t\t\t\t\t\t? Option.some(Arr.headNonEmpty(lists))\n",
			why: "A choice of two or more options is said to be its first: `oneOf([constant(1), constant(2)])` is reported as one value."
		}
	]
})
