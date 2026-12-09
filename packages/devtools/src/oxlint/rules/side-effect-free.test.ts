/**
 * The side-effect-free rule (src/oxlint/rules/side-effect-free.ts), searched over programs drawn from a grammar of its
 * own contract: functions marked `@__NO_SIDE_EFFECTS__`, and unmarked ones, whose bodies hold sites the contract proves
 * (their own locals read, assigned and called, the language's constants, proven calls, Math's functions and
 * conversions, `toString` on a primitive, a proven constant of the module or a listed one, a marked or listed proven
 * function by name or through a namespace import, a named function expression calling itself, what a proven factory
 * returns, a parameter's property called as a callback, a call passing a proven callback, each under type assertions)
 * beside sites it refuses (an outer read or write, an unproven constant, a property written, changed or deleted, a
 * parameter or a method of a value called, a global called, Math.random, a value frozen it does not build, a proven
 * constant called, a binding assigned again called, a callback no proof covers, a function that calls callbacks
 * handed on as a value, the forbidden syntax, each under type assertions too), marks on no function or on a `let`, a
 * marked function assigned again, and a proof's own module, each claim of the options kept or broken, under its own
 * name, an alias or the default export. Every site carries the number of reports the contract gives it inside a marked
 * function, and a call passing a callback the number it gives it anywhere, and oxlint's RuleTester, run in the case,
 * must find exactly that many.
 *
 * Oracle: the specification, the rule's JSDoc read over the lists its module exports (MARKS, BUILTIN_CALLS,
 * MATH_FUNCTIONS, CALLABLE_GLOBALS, PURE_GLOBALS, FORBIDDEN), never a list written again here. Features: a proven
 * site in a marked function, each clause of the contract a site breaks in a marked function (the space is aimed at
 * each, so every refusal the rule makes is among the witnesses), a callback no proof covers outside a marked function,
 * an unmarked function, a function marked twice, a misplaced mark, a marked function assigned again, a program of
 * several functions, and a proof's module, each claim kept or broken.
 */
import { assert } from "@bjornpagen/testing/assert"
import { finite } from "@bjornpagen/testing/gen"
import { property } from "@bjornpagen/testing/property"
import { Effect, Option } from "effect"
import {
	featuresOf,
	homes,
	judgedHome,
	judgedProgram,
	programs
} from "#oxlint/rules/side-effect-free.fixtures.ts"

/** Reports exactly what its contract refuses in a marked function, and nothing else. */
export const markedFunctionRefusals = property.explore(programs, {
	needs: {},
	check: (_resources, c) => (program) =>
		Effect.sync(() => {
			c.noteAll(featuresOf(program))
			assert.deepEqual(judgedProgram(program), Option.none())
		}),
	oracle: {
		kind: "specification",
		name: "the rule's stated contract over the lists its module exports"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: '\tif (pattern.type === "MemberExpression") {\n\t\treturn [pattern]\n\t}\n',
			replacement: "",
			why: "A property assigned is read as no write; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: '\t\t\t\t\t\tdef.type === "FunctionName" ||',
			replacement:
				'\t\t\t\t\t\tdef.type === "FunctionName" ||\n\t\t\t\t\t\tdef.type === "Parameter" ||',
			why: "A parameter called is read as a function literal it declares; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original:
				'\t\t\t\t\t\t} else if (\n\t\t\t\t\t\t\tkind.rule.value === "freezeLiteral" &&\n\t\t\t\t\t\t\tOption.isNone(frozenLiteralOf(context, call))\n\t\t\t\t\t\t) {\n\t\t\t\t\t\t\treportAt(\n\t\t\t\t\t\t\t\tat,\n\t\t\t\t\t\t\t\t"Freezes a value it may not own: it freezes only a literal the call builds."\n\t\t\t\t\t\t\t)\n',
			replacement: "",
			why: "Object.freeze of a value it does not build is admitted; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: `\t\t\t\t\t\t\treportAt(at, \`Calls the global \${kind.name}, which no proof covers.\`)\n`,
			replacement: "",
			why: "Any global called, and any global's method no proof covers, is admitted; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "\t\tisPrimitiveExpression(context, callee.object) &&\n",
			replacement: "",
			why: "`toString` of any value is admitted, not of a primitive alone; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original:
				"\t\t\t\t\t\tdef.node.init !== null &&\n\t\t\t\t\t\tisProvenInitializer(def.node.init)",
			replacement: "\t\t\t\t\t\tdef.node.init !== null",
			why: "A module const is read as proven whatever its value; the marked-function property fails, and the proof's-module property with it."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original:
				"\t\t\t\t\t\tif (!insideMarked(call)) {\n\t\t\t\t\t\t\tprove(value, false)\n\t\t\t\t\t\t}",
			replacement: "\t\t\t\t\t\t// A function literal is its own proof.",
			why: "A call site's callback is left unproven outside a marked function; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: '\t"TSEmptyBodyFunctionExpression"\n]',
			replacement: '\t"TSEmptyBodyFunctionExpression",\n\t"TSTypeAssertion"\n]',
			why: "A `<T>x` assertion is read as a type alone, as the walk once read every TypeScript node it did not list, so the read it wraps goes unchecked; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: `\t\t\t\t\t\tif (Option.isNone(kind.proof) && kind.constant) {\n\t\t\t\t\t\t\treportAt(\n\t\t\t\t\t\t\t\tat,\n\t\t\t\t\t\t\t\t\`Calls \${kind.name}, a proven constant and no proven function: it calls only a marked or listed function.\`\n\t\t\t\t\t\t\t)\n\t\t\t\t\t\t}\n`,
			replacement: "",
			why: "A proven constant called is admitted as a proven function; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: `\t\t\t\t} else {\n\t\t\t\t\treportAt(\n\t\t\t\t\t\tuse,\n\t\t\t\t\t\t\`Hands on \${name}, which calls callbacks, as a value: no call of it there is held to pass a proven callback.\`\n\t\t\t\t\t)\n\t\t\t\t}\n`,
			replacement: "\t\t\t\t}\n",
			why: "A function that calls callbacks, handed on as a value, is admitted, so a call of it elsewhere passes any callback; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "\t\t\t\t\t\t(a, b) => a.parameter === b.parameter && a.property === b.property\n",
			replacement: "\t\t\t\t\t\t() => false\n",
			why: "A callback its function calls twice is held twice, so a call passing one no proof covers is reported twice; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "\t\t\t\tisWithin(variable.scope, root) &&\n\t\t\t\t!isReassigned(variable) &&\n",
			replacement: "\t\t\t\tisWithin(variable.scope, root) &&\n",
			why: "A local function assigned again is called as the literal it declares; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original:
				"\t\t\t\tisReassigned(variable)\n\t\t\t\t\t? Option.none()\n\t\t\t\t\t: Arr.findFirstIndex(",
			replacement: "\t\t\t\tArr.findFirstIndex(",
			why: "A parameter assigned again is read as its callers' value, its property called as a callback; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: `\t\t\t\t\tfor (const write of writesOf(variable)) {\n\t\t\t\t\t\treportAt(\n\t\t\t\t\t\t\twrite.identifier,\n\t\t\t\t\t\t\t\`Assigns \${variable.name}, a marked function, so a call of it may call another: a marked function's binding is never assigned again.\`\n\t\t\t\t\t\t)\n\t\t\t\t\t}\n`,
			replacement: "",
			why: "A marked function's binding assigned again is admitted, so a call of it may call any function; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: '\t\tif (entry.type === "SpreadElement" || entry.computed) {',
			replacement: '\t\tif (entry.type === "SpreadElement") {',
			why: "A computed key beside the callback is admitted, though it may replace it; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: '\tif (Arr.isArrayNonEmpty(rest)) {\n\t\treturn Result.fail("duplicate")\n\t}\n',
			replacement: "",
			why: "A property named twice, the later by a string, is read at its first, though the later replaces it; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original:
				'\treturn only.kind === "init" && !only.method\n\t\t? Result.succeed(unwrapped(only.value))\n\t\t: Result.fail("notInitProperty")',
			replacement: "\treturn Result.succeed(unwrapped(only.value))",
			why: "A setter of the callback's name is read as the callback; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "\tconst value = argument === undefined ? argument : unwrapped(argument)",
			replacement: "\tconst value = argument",
			why: "An object literal under `as const` is refused as no literal; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original:
				'\tif (node.type === "ForOfStatement" && node.await) {\n\t\treturn Option.some(\n\t\t\t"iterates with `for await`, which runs whatever its iterator\'s promises schedule"\n\t\t)\n\t}\n',
			replacement: "",
			why: "A `for await` is admitted, though it runs whatever its iterator's promises schedule; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: '\t\t(node.kind === "using" || node.kind === "await using")',
			replacement: '\t\tnode.kind === "await using"',
			why: "A `using` declaration is admitted, though its disposal runs the value's own code; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "\tconst pattern = unwrapped(target)\n",
			replacement: "\tconst pattern = target\n",
			why: "A property assigned under a type assertion (`p.n! = 1`) is read as no write; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: 'unwrapped(node.argument).type === "MemberExpression"',
			replacement: 'node.argument.type === "MemberExpression"',
			why: "A property changed under a type assertion (`p.n!++`) is read as no change; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "Option.map(Option.fromUndefinedOr(call.arguments[0]), unwrapped),",
			replacement: "Option.fromUndefinedOr(call.arguments[0]),",
			why: "A literal frozen under `as const` is read as a value the call does not build; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: '\t\t\t\tentry.kind === "init" &&\n',
			replacement: "",
			why: "A frozen literal's getter is read as data, though each read runs it; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "\t\t\t\tholdsDataAlone(context, entry.value)\n",
			replacement: "\t\t\t\ttrue\n",
			why: "A frozen literal's nested literal is read as data whatever it holds, a getter included; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: '\t\tnode.kind !== "const" ||\n',
			replacement: "",
			why: "A mark on a `let` of a function is read as one on a const, though the binding may be assigned any function; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "\t\t\t\treturn statement.source === null\n",
			replacement: "\t\t\t\treturn true\n",
			why: "A re-export of another module's name is read as an export of this module's binding of that name; the marked-function property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "\t\tif (current.block === root) {",
			replacement:
				'\t\tif (current.block === root && current.type !== "function-expression-name") {',
			why: "A function expression's own name, read inside it, is read as an outer binding no proof covers; the marked-function property fails."
		}
	]
})

/** Holds a proof's own module to the claims the options make of it. */
export const proofModuleClaims = property.exhaust(finite(homes), {
	box: "a proof's own module of its five parts (a function, a factory, a higher-order function, its default export and a constant), every part kept or broken in its first form, or one part in any of its forms",
	needs: {},
	situations: ["a claim kept", "a claim broken"],
	check: (_resources, c) => (home) =>
		Effect.sync(() => {
			c.note(home.broken ? "a claim broken" : "a claim kept")
			assert.deepEqual(judgedHome(home), Option.none())
		}),
	oracle: {
		kind: "specification",
		name: "the rule's stated contract: a listed function is marked, a listed factory returns function literals"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "(target) => [exportNameOf(specifier.exported), target] as const",
			replacement: "(target) => [exportNameOf(specifier.local), target] as const",
			why: "A specifier's export is read under its local name, so a listed name an alias exports is never found; the proof's-module property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: 'onNone: () => [["default", { kind: "value", node: declaration }] as const],',
			replacement: "onNone: () => [],",
			why: "An anonymous default export is read as no export, so a listed default is never found; the proof's-module property fails."
		},
		{
			file: "packages/devtools/src/oxlint/rules/side-effect-free.ts",
			original: "\t\talwaysReturns(context, body) &&\n",
			replacement: "",
			why: "A factory whose block may fall off its end, returning undefined, is read as returning function literals alone; the proof's-module property fails."
		}
	]
})
