/**
 * The test system's workspace gates (src/workspace/test-system.ts), searched over repositories drawn from a grammar of
 * their contract (test-system.fixtures.ts): files of every kind a gate reads (a plant's patch at any depth, a file
 * under test/plants/, a numbered shard of a test module, a Vitest configuration by any name Vitest's own are given,
 * quarantine.vitest.config.ts among them, a Vite configuration that imports, re-exports or references Vitest or holds a
 * `test` member at the top of the configuration it exports, however the module builds it, a package manifest whose
 * scripts carry a worker flag or run plants, with a script's name written before its scripts, lefthook's configuration
 * and a shell script whose commands carry one, each flag in its CLI spelling or kebab-case and against a shell's or
 * YAML's punctuation, a file written with CRLF) beside their neighbours the contract leaves alone (pnpm's dependency
 * patches, a patch outside a plants directory, a test module whose name ends in a word, a Vite configuration whose
 * comment or plugin options name Vitest or `test`, a near flag, a flag in a comment or a manifest's prose, a script of
 * another name), a manifest Node cannot read or whose scripts are no object of string commands, and oxlint overrides
 * that hold the preset's test-module shape at error, in another spelling, below it, or state another rule, in a
 * repository that runs the properties pack and in one that does not. Each file is read as the workspace gate reads it
 * (readFilesOf, a Vite configuration parsed by the native compiler) and judged (testSystemFindings): a repository with
 * a malformed manifest fails on that manifest, and every other gets exactly the findings its files and overrides draw,
 * each at its line and by its rule, the properties pack's only where the repository runs it (neon tc-gate2.4 #1-#4 and
 * tc-gate1.3 #3, #4 and #7: the quarantine is gone, a manifest is read as Node reads it, a flag is read as a runner's
 * CLI reads it, and a Vite configuration by its syntax).
 *
 * Oracle: the specification, the gates' JSDoc read over the flags, directories and scripts the module exports
 * (WORKER_FLAGS, WORKER_FLAG_PREFIXES, PLANTS_DIRECTORY, TEST_PLANTS, PLANT_SCRIPT) and the preset's MODULE_RULES.
 * Features: a plant, a shard, a Vitest configuration by its name, a Vite configuration Vitest's, a Vite configuration
 * left alone, a worker flag, a kebab-case worker flag, a flag against punctuation, a file written with CRLF, a script
 * named before its manifest's scripts, a malformed manifest, an override below error, an override at error, a file the
 * gates leave alone, a repository with the properties pack, a repository without it.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import {
	expectedOf,
	featuresOf,
	loneRepositories,
	outcomeOf,
	repositories
} from "#workspace/test-system.fixtures.ts"

/** Give each repository exactly the findings its files and overrides draw, or fail it on its malformed manifest. */
export const repositoryFindings = property.explore(repositories, {
	needs: {},
	situations: [
		"a plant",
		"a shard",
		"a Vitest configuration by its name",
		"a Vite configuration Vitest's",
		"a Vite configuration left alone",
		"a worker flag",
		"a kebab-case worker flag",
		"a flag against punctuation",
		"a file written with CRLF",
		"a script named before its manifest's scripts",
		"a malformed manifest",
		"an override below error",
		"an override at error",
		"a file the gates leave alone",
		"a repository with the properties pack",
		"a repository without it"
	],
	check: (_resources, c) => (repository) =>
		Effect.gen(function* () {
			c.noteAll(featuresOf(repository))
			const outcome = yield* outcomeOf(repository)
			assert.deepEqual(outcome, expectedOf(repository))
		}),
	oracle: {
		kind: "specification",
		name: "the gates' stated contract over the flags, directories and scripts their module exports and the preset's module rules"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\tRULES[rule].part === "core" || Arr.contains(packs, RULES[rule].part)\n',
			replacement: '\t\tRULES[rule].part === "core" || RULES[rule].part === "properties"\n',
			why: "The properties pack's rules hold every repository: a shard or a Vitest configuration is a finding where the repository runs no properties pack."
		}
	]
})

/** Give each file form alone, and each override alone, exactly the findings it draws, or fail it as a malformed
 * manifest. */
export const loneFileFindings = property.exhaust(loneRepositories, {
	box: "one file alone in a repository that runs the properties pack, a command file of one command of every word and placing the grammar draws by LF and by CRLF, a manifest of every plants script, early name and line ending, and every plant, shard, Vitest configuration by name, Vite configuration, malformed manifest and file the gates leave alone; or one override alone, of every override the grammar draws",
	needs: {},
	situations: [],
	check: () => (repository) =>
		Effect.gen(function* () {
			const outcome = yield* outcomeOf(repository)
			assert.deepEqual(outcome, expectedOf(repository))
		}),
	oracle: {
		kind: "specification",
		name: "the gates' stated contract over the flags, directories and scripts their module exports and the preset's module rules"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\t\t? Option.some(Str.toLowerCase(Str.replaceAll("-", "")(Str.slice(2)(flagOf(word)))))\n',
			replacement: "\t\t? Option.some(Str.toLowerCase(Str.slice(2)(flagOf(word))))\n",
			why: "A flag's hyphens are kept: `--max-workers` and `--pool-options.threads` read as no worker flag, as the old token match read them (neon tc-gate1.3 #4)."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\t";",\n\t"|",\n\t"&",\n\t"(",\n\t")",\n\t"[",\n\t"]",\n\t"{",\n\t"}",\n\t",",\n\t"<",\n\t">"\n',
			replacement: '\t"`"\n',
			why: "A shell's and YAML's punctuation is part of a word: `(vitest run --maxWorkers)`, `--maxWorkers;echo` and `[vitest,--maxWorkers]` hide their flag (neon tc-gate1.3 #4)."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t"\\r",\n',
			replacement: "",
			why: "A line's carriage return is part of its last word: a flag ending a line of a file written with CRLF reads as `--maxWorkers\\r`, no worker flag (neon tc-gate1.3 #4)."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\treturn word === "" ? words : [...words, word]\n',
			replacement: "\treturn words\n",
			why: "A command's last word is dropped: a flag ending a command is never read."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\tStr.startsWith("#")(Str.trim(command))\n',
			replacement: '\t\tStr.startsWith("//")(Str.trim(command))\n',
			why: "A comment line is read as a command: the flag the comment of every lefthook configuration and shell script names is found at line 1."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\t\t\t\t\t\tline: lineAt(text, name.offset)\n",
			replacement: `\t\t\t\t\t\t\t\tline: lineAt(text, text.indexOf(\`"\${name.value}"\`))\n`,
			why: "A script's line is the first line naming it, as the old lineHolding read it: a manifest named after its first script reports that script's finding at the name's line (neon tc-gate1.3 #3)."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: `\t\tyield* Schema.decodeUnknownEffect(ObjectNode)(tree).pipe(\n\t\t\tEffect.mapError(failureFrom(\`\${path} is no JSON object\`))\n\t\t)\n`,
			replacement: "",
			why: "A manifest that is a JSON array is read as one without scripts: its scripts go unread and the gate passes it (neon tc-gate1.3 #3)."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\treturn manifestOf(file.path, file.text)\n",
			replacement:
				'\t\t\treturn Effect.orElseSucceed(manifestOf(file.path, file.text), (): ReadFile => ({ kind: "manifest", path: file.path, scripts: [] }))\n',
			why: "A manifest the gate cannot read is read as one without scripts, as the old decodeManifest's none read it: a trailing comma, a comment or a scripts member of numbers passes every flag it holds (neon tc-gate1.3 #3)."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\tspecifier === "vitest" || Str.startsWith("vitest/")(specifier)\n',
			replacement: '\tspecifier === "vitest"\n',
			why: "An import from one of Vitest's entries is no mark: `vitest/config` and `vitest/node` configurations pass (neon tc-gate1.3 #7)."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t...Arr.filterMap(tree.typeReferenceDirectives, (reference): Result.Result<number, void> =>\n\t\t\tisVitestModule(reference.fileName) ? Result.succeed(reference.pos) : Result.failVoid\n\t\t),\n",
			replacement: "",
			why: "A reference to Vitest's types is no mark: a configuration that reads Vitest's types and imports Vite alone passes."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\t(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&\n",
			replacement: "\t\t\t\tts.isImportDeclaration(statement) &&\n",
			why: 'A re-export from Vitest is no mark: `export { defineConfig } from "vitest/config"` passes.'
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\t\t\t\tisTestName(member.name) ? Result.succeed(member.name.getStart(tree)) : Result.failVoid\n",
			replacement: "\t\t\t\t\t\t\tResult.failVoid\n",
			why: "A `test` member is no mark: a configuration that holds a test block and never imports Vitest passes."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\t\t\t\tisTestName(member.name) ? Result.succeed(member.name.getStart(tree)) : Result.failVoid\n",
			replacement:
				"\t\t\t\t\t\t\tisTestName(member.name) ? Result.succeed(member.name.pos) : Result.failVoid\n",
			why: "A member's position is read with its leading trivia: a `test` member on a line of its own is reported at the line before it."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t(ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === "test"\n',
			replacement: '\tts.isIdentifier(name) && name.text === "test"\n',
			why: "A member named by a string literal is no `test` member: `\"test\": {}` and `'test': {}` pass."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\tts.isSpreadAssignment(member) ? of(member.expression) : [member]\n",
			replacement: "\t\t\tts.isSpreadAssignment(member) ? [] : [member]\n",
			why: "A spread object's members are not read: a configuration that spreads a shared one holding `test` passes."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\treturn Arr.flatMap(node.arguments, of)\n",
			replacement: "\t\treturn Arr.flatMap(Arr.take(node.arguments, 1), of)\n",
			why: "Only a call's first argument is read: `mergeConfig(base, { test })` passes."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\tif (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) {\n",
			replacement: "\tif (ts.isArrowFunction(node)) {\n",
			why: "What a function expression or a function declaration returns is not read: `defineConfig(function () { return { test } })` and `defineConfig(config)` of a declared function pass."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\tonSome: (body) => (ts.isBlock(body) ? Arr.flatMap(returnsOf(body), of) : of(body))\n",
			replacement: "\t\t\tonSome: (body) => of(body)\n",
			why: "A function's block body is read as an expression: what its `return` statements return is never read."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\treturn ts.isFunctionLikeDeclaration(node)\n\t\t? []\n\t\t: Arr.flatMap(Arr.fromIterable(node.childrenIter()), returnsOf)\n",
			replacement: "\treturn Arr.flatMap(Arr.fromIterable(node.childrenIter()), returnsOf)\n",
			why: "A nested function's returns are read as the configuration's: a plugin factory returning `{ test }` inside the configuration's function is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\treturn ts.isIdentifier(node) && !followed.has(node.text)\n",
			replacement: "\treturn ts.isIdentifier(node)\n",
			why: "A name is followed again: two declarations that spread each other recurse until the stack overflows."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\tonSome: (held) => membersOf(declared, new Set([...followed, node.text]), held)\n",
			replacement: "\t\t\t\tonSome: () => []\n",
			why: "What a declared name holds is not read: `export default config` and `defineConfig({ test })` of a declared `test` pass."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\tArr.head(Arr.sort(vitestMarksOf(tree), Order.Number)),\n",
			replacement: "\t\tArr.last(Arr.sort(vitestMarksOf(tree), Order.Number)),\n",
			why: "The last mark is reported: a configuration that imports Vitest and holds a test block is reported at its test block."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\tArr.findFirstIndex(words, (word) => word === "vitest"),\n',
			replacement: '\t\tArr.findFirstIndex(Arr.take(words, 1), (word) => word === "vitest"),\n',
			why: "Only a name beginning `vitest.` is Vitest's configuration: quarantine.vitest.config.ts passes (neon tc-gate2.4 #1-#4)."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t(at) => Arr.some(Arr.drop(words, at + 1), (word) => Arr.contains(VITEST_CONFIG_WORDS, word))\n",
			replacement: "\t\t() => true\n",
			why: "Every name with a `vitest` word is Vitest's configuration: vitest.setup.ts is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: 'const AtError = Schema.Literals(["error", "deny", 2])\n',
			replacement: 'const AtError = Schema.Literals(["error", "deny", 2, "warn", 1])\n',
			why: "An override holding a test module's shape at warn is at error: an override that warns where the preset refuses passes (neon tc-gate2.4 #1-#4)."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: 'const AtError = Schema.Literals(["error", "deny", 2])\n',
			replacement: 'const AtError = Schema.Literals(["error"])\n',
			why: 'Only `error` is at error: an override restating the preset\'s shape as `2` or `["deny"]` is a finding.'
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\tSchema.Union([AtError, Schema.TupleWithRest(Schema.Tuple([AtError]), [Schema.Unknown])])\n",
			replacement: "\tAtError\n",
			why: 'An entry of `[level, ...options]` holds no level: an override restating the preset\'s shape as `["deny"]` is a finding.'
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\t\t\tRecord.has(override.rules, rule) && !isAtError(override.rules[rule])\n",
			replacement: "\t\t\t\t\t!isAtError(override.rules[rule])\n",
			why: "An override that states no module rule holds every one below error: an override of another rule is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\tcase "manifest":\n\t\t\treturn file.scripts\n',
			replacement: '\t\tcase "manifest":\n\t\t\treturn []\n',
			why: "A manifest's scripts are no commands: a worker flag in a script passes."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\t\t\t\t\t\t\t\t\tscript.line,\n",
			replacement: "\t\t\t\t\t\t\t\t\t\t\t1,\n",
			why: "A plants script is reported at its manifest's first line, not its own."
		}
	]
})
