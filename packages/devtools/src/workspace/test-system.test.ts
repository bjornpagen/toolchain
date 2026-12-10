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
 * another name), a manifest Node cannot read or whose scripts are no object of string commands, and oxlint overrides,
 * as oxlint resolves them, that hold the preset's test-module shape at error, alone or before options, below it, or
 * state another rule, in the root's configuration or a package's own (neon-r2 gate-model#2: the gate read the root's
 * alone), in a repository that runs the properties pack and in one that does not. Each file is read as the workspace gate reads it
 * (readFilesOf, a Vite configuration parsed by the native compiler) and judged (testSystemFindings): a repository with
 * a malformed manifest fails on that manifest, and every other gets exactly the findings its files and overrides draw,
 * each at its line and by its rule, the properties pack's only where the repository runs it (neon tc-gate2.4 #1-#4 and
 * tc-gate1.3 #3, #4 and #7: the quarantine is gone, a manifest is read as Node reads it, a flag is read as a runner's
 * CLI reads it, and a Vite configuration by its syntax). And repositories of runner configs and test modules
 * (runnerRepositories): a runner config at the root or none, one in packages/a or none, each stating its include in a
 * form the gate reads (a literal array, string-keyed, through `satisfies` or `as const`, of template literals, a
 * shorthand, a declared name, a spread, a declared configuration, an include stated twice) or one it fails on (a call,
 * an element that is no string literal, an undeclared or self-naming name, a getter, none, a glob beyond `*` and `**`),
 * beside test modules at the root, under src/ and test/, a `.test.tsx`, two in packages/a, one under node_modules and a
 * fixtures module: each test module no runner config's include reaches, by the runner nearest above it and its path
 * from that runner's directory, is a finding, every one of a repository that states no runner config. And
 * repositories of one Vitest run a package script starts (vitestRepositories), at the root or in packages/a: Vitest by
 * its name, a path to its binary or its entry handed to node, after an environment variable, pnpm's exec or commands
 * before it, two of them Vitest's that start no run and one whose `-r` is rm's; `run`, `watch` or no command, a flag
 * the gate skips, a `--config` after a space, after `=` or as `-c`, and a filter (a directory's name, a name in
 * another case, a path from the root, a name ended by `/`); or a command that starts no run (a benchmark, a listing, a
 * flag that merges reports or clears the cache), or one the gate cannot read (a flag that places what a run reaches
 * elsewhere, in any spelling, a `--config` of no configuration or of none, a root moved by `cd`, `pushd` or a package
 * manager's flag); its configuration none, one Vitest finds in its root by each name it looks for, Vitest's own beside
 * Vite's, one its script names in its root or another directory, or one outside its root, in each shape the gate reads
 * (an include in its test block, beside an exclude, in a declared block, none, the testing library's lists, a Vite
 * configuration with no test block, a block over a spread one, a function's return) or one it fails on (an include
 * that is a call, projects, a root, a test directory, a builder of no name it knows, a conditional, a glob beyond `*`
 * and `**`, a spread of an import, no default export, a function of two returns); beside test modules under src/, at
 * the root, in packages/a and packages/b and one whose path names Vitest's commands that start no run: each module the
 * run reaches not is a finding, each configuration one of no-vitest-config at its name or its first mark, and a script
 * the gate cannot read, or a configuration it cannot read that the run takes, fails the gate on its file. And each of
 * those runs' parts varied alone (loneVitestRepositories), every case a witness of every kill: `vitest run` of an
 * include in its test block that Vitest finds as vitest.config.ts, at the root and in packages/a, its globs three that
 * reach apart, each part of its command varied beside that configuration or none, every command the gate cannot read,
 * every shape, and every layout by every spelling of its `--config`.
 *
 * Oracle: the specification, the gates' JSDoc read over the flags, directories and scripts the module exports
 * (WORKER_FLAGS, WORKER_FLAG_PREFIXES, PLANTS_DIRECTORY, TEST_PLANTS, PLANT_SCRIPT) and the preset's MODULE_RULES; the
 * runner's include grammar and nested runners (runner/include.ts, runner/load.ts globbed), each glob's matches written
 * by hand; and Vitest's own placing of a run (cli-api.js resolveConfig, globTestFiles, filterTestFiles) and its
 * configuration names (constants.js configFiles), each glob's and filter's matches written by hand. Features: a plant,
 * a shard, a Vitest configuration by its name, a Vite configuration Vitest's, a Vite configuration left alone, a worker
 * flag, a kebab-case worker flag, a flag against punctuation, a file written with CRLF, a script named before its
 * manifest's scripts, a malformed manifest, an override below error, an override at error, an override in a package's
 * configuration, a file the gates leave
 * alone, a repository with the properties pack, a repository without it; a test module its runner includes, a test
 * module its runner's include misses, a test module under a nested runner, a test module under no runner, a test
 * module under node_modules, a repository with no runner config, an include read through a name or a spread, an
 * include stated twice, an include the gate cannot read, an include glob the runner refuses, a file that is no test
 * module; a test module a Vitest run reaches, a test module no Vitest run reaches, a run at the repository's root, a
 * run in a package, a run of Vitest's binary by a path or its entry, a run of Vitest's defaults, a configuration Vitest
 * finds in its root, a configuration its script names, a configuration outside the run's root, a run narrowed by a
 * filter, a command that starts no run, a run the gate cannot read, a configuration the gate cannot read, a
 * configuration of the testing library.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import {
	expectedOf,
	featuresOf,
	fileFeaturesOf,
	loneRepositories,
	loneVitestRepositories,
	outcomeOf,
	repositories,
	runnerRepositories,
	vitestRepositories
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
		"an override in a package's configuration",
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
			original: '\treturn part === "" ? parts : [...parts, part]\n',
			replacement: "\treturn parts\n",
			why: "A text's last part is dropped: a flag ending a command is never read."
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
			replacement: `\t\t\t\t\t\t\t\tline: lineAt(text, Option.getOrElse(Str.indexOf(\`"\${name.value}"\`)(text), () => name.offset))\n`,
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
			original: "\t\t(ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === text\n",
			replacement: "\t\tts.isIdentifier(name) && name.text === text\n",
			why: "A member named by a string literal is no `test` member: `\"test\": {}` and `'test': {}` pass."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\tts.isSpreadAssignment(member) ? of(member.expression) : saidMembers([member])\n",
			replacement:
				"\t\t\t\tts.isSpreadAssignment(member) ? saidMembers([]) : saidMembers([member])\n",
			why: "A spread object's members are not read: a configuration that spreads a shared one holding `test` passes."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\tconst read = Arr.map(node.arguments, of)\n",
			replacement: "\t\tconst read = Arr.map(Arr.take(node.arguments, 1), of)\n",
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
				"\t\t\tonSome: (body) => (ts.isBlock(body) ? returnedOf(Arr.map(returnsOf(body), of)) : of(body))\n",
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
			original: "\tts.isIdentifier(node) && !followed.has(node.text)\n",
			replacement: "\tts.isIdentifier(node)\n",
			why: "A name is followed again: two declarations that spread each other recurse until the stack overflows."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\tonSome: ([held, names]) => membersOf(declared, names, held)\n",
			replacement: "\t\tonSome: () => saidMembers([])\n",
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
			original: 'const AtError = Schema.Literal("deny")\n',
			replacement: 'const AtError = Schema.Literals(["deny", "warn"])\n',
			why: "An override holding a test module's shape at warn is at error: an override that warns where the preset refuses passes (neon tc-gate2.4 #1-#4)."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: 'const AtError = Schema.Literal("deny")\n',
			replacement: 'const AtError = Schema.Literal("error")\n',
			why: "Only the configuration's spelling `error` is at error: an override oxlint resolves to the preset's shape at `deny`, as it prints every rule at error, is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\tSchema.Union([AtError, Schema.TupleWithRest(Schema.Tuple([AtError]), [Schema.Unknown])])\n",
			replacement: "\tAtError\n",
			why: 'An entry of `[level, ...options]` holds no level: an override resolved to the preset\'s shape as `["deny", {}]` is a finding.'
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\t\t\t\tRecord.has(override.resolved, rule) && !isAtError(override.resolved[rule])\n",
			replacement: "\t\t\t\t\t\t\t!isAtError(override.resolved[rule])\n",
			why: "An override that states no module rule holds every one below error: an override of another rule is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\t...Arr.flatMap(tree.lint, (configuration) =>\n",
			replacement: "\t\t\t...Arr.flatMap(Arr.take(tree.lint, 1), (configuration) =>\n",
			why: "Only the root's configuration is read, as the gate read its root oxlint.config.ts alone: an override below error in a package's own configuration passes (neon-r2 gate-model#2)."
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

/** Give each repository of runner configs and test modules a finding at each test module that no runner config stands
 * above, every one of a repository that states none, or whose nearest runner config's include holds no glob matching
 * it from the config's directory; or fail it on a runner config whose include the gate cannot read as the runner
 * does. */
export const orphanFindings = property.explore(runnerRepositories, {
	needs: {},
	situations: [
		"a test module its runner includes",
		"a test module its runner's include misses",
		"a test module under a nested runner",
		"a test module under no runner",
		"a test module under node_modules",
		"a repository with no runner config",
		"an include read through a name or a spread",
		"an include stated twice",
		"an include the gate cannot read",
		"an include glob the runner refuses",
		"a file that is no test module",
		"a repository with the properties pack",
		"a repository without it"
	],
	check: (_resources, c) => (repository) =>
		Effect.gen(function* () {
			c.noteAll(fileFeaturesOf(repository))
			const outcome = yield* outcomeOf(repository)
			assert.deepEqual(outcome, expectedOf(repository))
		}),
	oracle: {
		kind: "specification",
		name: "the runner's include grammar and nested runners as runner/include.ts and runner/load.ts state them, each glob's matches written by hand"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\tArr.join(Arr.dropRight(segments, dropped), "/")\n',
			replacement: '\t\tArr.join(Arr.take(segments, dropped), "/")\n',
			why: "A module's directories are read the root's first: the outermost runner config judges every module, so packages/a's include goes unread and the root's misses or reaches its modules."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\treturn Array.from({ length: segments.length + 1 }, (_, dropped) =>\n",
			replacement: "\treturn Array.from({ length: segments.length }, (_, dropped) =>\n",
			why: "The root is no directory a module lies in: a runner config at the root runs nothing, and each module under it alone is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\tconst relative = pathFrom(runner.directory, path)\n",
			replacement: "\t\t\tconst relative = path\n",
			why: "A module is matched by its path from the repository's root, not from its runner config's directory: packages/a's `src/**/*.test.ts` misses packages/a/src/f.test.ts, and its `packages/a/**/*.test.ts` reaches it."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\tconst modules = Arr.filter(tree.files, isTestModule)\n",
			replacement:
				"\t\t\tconst modules = Arr.filter(tree.files, (path) => isTestModule(path) && Option.isSome(runnerOf(runners, path)))\n",
			why: "A test module no runner config stands above is no finding: a module outside packages/a, where only packages/a states a runner, and every module of a repository that states none, pass."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t"no-orphan-test-modules": {\n\t\tpart: "core",\n',
			replacement: '\t"no-orphan-test-modules": {\n\t\tpart: "properties",\n',
			why: "The rule holds only a repository that runs the properties pack: a runner config's orphans go unjudged where it runs none."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t!Arr.contains(Str.split("/")(path), "node_modules")\n',
			replacement: "\ttrue\n",
			why: "A test module under node_modules, which no runner walks, is a finding where no glob of its runner matches it."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\tArr.some(TEST_SUFFIXES, (suffix) => Str.endsWith(suffix)(path)) &&\n",
			replacement: '\tStr.endsWith(".test.ts")(path) &&\n',
			why: "A `.test.tsx` module is no test module: one its runner's include misses is no finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\tArr.findLast(members, (member) => isNamed(name)(member.name))\n",
			replacement: "\tArr.findFirst(members, (member) => isNamed(name)(member.name))\n",
			why: "The first of two includes is read: a configuration that spreads a later include over an earlier is judged by the one it overrides."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t? Result.succeed(member.name)\n",
			replacement: '\t\t? Result.fail("a shorthand")\n',
			why: "A shorthand `include` is no include the gate reads: the gate fails a runner config that declares its globs by that name."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\tonSome: ([held, names]) => globsOf(declared, names, held, name)\n",
			replacement: '\t\tonSome: () => Result.fail("a name")\n',
			why: "What a name declared at the module's top holds is not read: `include: modules` and a declared configuration fail the gate."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\t\t\t\t? of(element.expression)\n",
			replacement: '\t\t\t\t\t\t? Result.fail("a spread")\n',
			why: 'A spread of a declared array is not read: `include: [...shared, "src/**/*.test.ts"]` fails the gate.'
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\tts.isAsExpression(node) ||\n\t\tts.isSatisfiesExpression(node) ||\n\t\tts.isNonNullExpression(node) ||\n\t\tts.isTypeAssertion(node)\n\t) {\n",
			replacement: "\t\tts.isNonNullExpression(node) ||\n\t\tts.isTypeAssertion(node)\n\t) {\n",
			why: "An include through `as` or `satisfies` is not read: `[...] as const` and `([...] satisfies ReadonlyArray<string>)` fail the gate."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\t\tif (ts.isStringLiteral(element) || ts.isNoSubstitutionTemplateLiteral(element)) {\n",
			replacement: "\t\t\t\t\tif (ts.isStringLiteral(element)) {\n",
			why: "A glob written as a template literal without substitutions is no string literal: the gate fails a runner config that states one."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: `\t\t\t\t\t\t: Result.fail(\`an element of its \${name} is no string literal\`)\n`,
			replacement: "\t\t\t\t\t\t: Result.succeed([])\n",
			why: "An element that is no string literal is dropped: an include of a glob and a number, or of a concatenation, reads as its literal globs, where only running the module knows what the runner takes."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\t\t\tonNone: () => Result.fail("its default export\'s configuration holds no include"),\n',
			replacement: "\t\t\tonNone: () => Result.succeed([]),\n",
			why: "A configuration that holds no include reads as one of none: each module under it is a finding where the runner fails its load."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\tOption.match(Arr.findFirst(globs, isUnsupportedGlob), {\n",
			replacement: "\tOption.match(Arr.findFirst(globs, () => false), {\n",
			why: "A glob the runner refuses is read as one: `src/**/*.test.{ts,tsx}` matches no module, and each is a finding where the runner fails its load."
		}
	]
})

/** Give each repository of one Vitest run a package script starts a finding at each test module the run reaches not,
 * as Vitest places it (its manifest's directory its root, the configuration its `--config` names or the first of
 * Vitest's names its root holds, its include and exclude, its filters), and one at each configuration it holds by its
 * name or its first mark; or fail it on the manifest whose script the gate cannot read, or on the configuration the
 * run takes where the gate cannot read what it reaches. */
export const vitestFindings = property.explore(vitestRepositories, {
	needs: {},
	situations: [
		"a test module a Vitest run reaches",
		"a test module no Vitest run reaches",
		"a run at the repository's root",
		"a run in a package",
		"a run of Vitest's binary by a path or its entry",
		"a run of Vitest's defaults",
		"a configuration Vitest finds in its root",
		"a configuration its script names",
		"a configuration outside the run's root",
		"a run narrowed by a filter",
		"a command that starts no run",
		"a run the gate cannot read",
		"a configuration the gate cannot read",
		"a configuration of the testing library",
		"a repository with the properties pack",
		"a repository without it"
	],
	check: (_resources, c) => (repository) =>
		Effect.gen(function* () {
			c.noteAll(fileFeaturesOf(repository))
			const outcome = yield* outcomeOf(repository)
			assert.deepEqual(outcome, expectedOf(repository))
		}),
	oracle: {
		kind: "specification",
		name: "Vitest's own placing of a run (cli-api.js resolveConfig, globTestFiles, filterTestFiles) and its configuration names, each glob's and filter's matches written by hand"
	},
	kept: [],
	kills: []
})

/** Give each Vitest repository of one part varied alone the findings its run draws, or fail it on the file the gate
 * cannot read, as vitestFindings does: every case is a witness of every kill. */
export const loneVitestFindings = property.exhaust(loneVitestRepositories, {
	box: "one Vitest run at the repository's root and one in packages/a, in a repository that runs the properties pack, its configuration's globs three that reach apart: `vitest run` of an include in its test block Vitest finds as vitest.config.ts, each part of its command varied alone (every prefix, binary, flag, command, filter and command that starts no run) beside that configuration or none; every command the gate cannot read; every shape, found so; and every layout, by every spelling of the `--config` its script states",
	needs: {},
	situations: [],
	check: () => (repository) =>
		Effect.gen(function* () {
			const outcome = yield* outcomeOf(repository)
			assert.deepEqual(outcome, expectedOf(repository))
		}),
	oracle: {
		kind: "specification",
		name: "Vitest's own placing of a run (cli-api.js resolveConfig, globTestFiles, filterTestFiles) and its configuration names, each glob's and filter's matches written by hand"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\tword === "vitest" || Str.endsWith("/.bin/vitest")(word) || baseNameOf(word) === "vitest.mjs"\n',
			replacement:
				'\tfalse || Str.endsWith("/.bin/vitest")(word) || baseNameOf(word) === "vitest.mjs"\n',
			why: "A bare `vitest` runs no Vitest: a script's `vitest run` reaches nothing, and each module it reaches is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\tword === "vitest" || Str.endsWith("/.bin/vitest")(word) || baseNameOf(word) === "vitest.mjs"\n',
			replacement: '\tword === "vitest" || false || baseNameOf(word) === "vitest.mjs"\n',
			why: "A path to Vitest's binary runs no Vitest: `node_modules/.bin/vitest run` reaches nothing."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\tword === "vitest" || Str.endsWith("/.bin/vitest")(word) || baseNameOf(word) === "vitest.mjs"\n',
			replacement: '\tword === "vitest" || Str.endsWith("/.bin/vitest")(word) || false\n',
			why: "Vitest's entry handed to node runs no Vitest: `node node_modules/vitest/vitest.mjs run` reaches nothing."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: 'const COMMAND_ENDS: ReadonlySet<string> = new Set([";", "|", "&", "\\n"])\n',
			replacement: 'const COMMAND_ENDS: ReadonlySet<string> = new Set(["\\n"])\n',
			why: "A script's simple commands are one: `vitest list; vitest run` reads as one command that starts no run, and `rm -r w && vitest run` as one whose `-r` moves its root."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: 'const RUN_COMMANDS: ReadonlyArray<string> = ["run", "watch", "dev"]\n',
			replacement: 'const RUN_COMMANDS: ReadonlyArray<string> = ["dev"]\n',
			why: "`run` and `watch` are filters: `vitest run` reaches only the modules whose path holds `run`, none."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'const NO_RUN_COMMANDS: ReadonlyArray<string> = ["bench", "list", "related", "init"]\n',
			replacement: 'const NO_RUN_COMMANDS: ReadonlyArray<string> = ["init"]\n',
			why: "`bench` and `list` start a run: `vitest list` reaches bench/list.test.ts, its filter's match."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'const isNoRunVitestFlag = isFlagOf(["--mergeReports", "--listTags", "--clearCache"])\n',
			replacement: "const isNoRunVitestFlag = isFlagOf([])\n",
			why: "A flag that merges reports or clears the cache starts a run: `vitest --clearCache` reaches every module Vitest's defaults reach."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'const isUnreadVitestFlag = isFlagOf([\n\t"--root",\n\t"-r",\n\t"--dir",\n\t"--project",\n\t"--exclude",\n\t"--shard",\n\t"--changed",\n\t"--sinceLastRun",\n\t"--lastFailed",\n\t"--typecheck.only",\n\t"--standalone"\n])\n',
			replacement: "const isUnreadVitestFlag = isFlagOf([])\n",
			why: "A flag that places what a run reaches elsewhere is skipped as any other: `vitest run --project parallel` and `--shard=1/2` pass, judged by an include the run narrows."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"const flagKeyOf = (word: string): string => Option.getOrElse(flagNameOf(word), () => flagOf(word))\n",
			replacement: "const flagKeyOf = (word: string): string => flagOf(word)\n",
			why: "A flag's kebab-case spelling is another flag: `--last-failed` and `--merge-reports` read as flags the gate skips."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: 'const DIRECTORY_MOVES: ReadonlyArray<string> = ["cd", "pushd"]\n',
			replacement: "const DIRECTORY_MOVES: ReadonlyArray<string> = []\n",
			why: "`cd` and `pushd` move no directory: `cd w && vitest run` is judged from its manifest's directory, which it runs in not."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\t\t\t\tArr.findFirst([...Arr.flatten(Arr.take(commands, at)), ...before], (word) =>\n",
			replacement: "\t\t\t\t\t\t\tArr.findFirst(before, (word) =>\n",
			why: "A command before Vitest's moves no directory: `cd w && vitest run` and `pushd w; vitest run` are judged from their manifest's directory."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\t\t\t\t\t() => Arr.findFirst(before, isElsewhereFlag)\n",
			replacement:
				"\t\t\t\t\t\t\t() => Arr.findFirst([...Arr.flatten(Arr.take(commands, at)), ...before], isElsewhereFlag)\n",
			why: "A flag of a command before Vitest's is a package manager's: `rm -r w && vitest run` fails the gate as one whose root moves."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'const isElsewhereFlag = isFlagOf([\n\t"-C",\n\t"--dir",\n\t"-r",\n\t"--recursive",\n\t"--filter",\n\t"-F",\n\t"-w",\n\t"--workspace-root",\n\t"--prefix",\n\t"--workspace",\n\t"--cwd"\n])\n',
			replacement: "const isElsewhereFlag = isFlagOf([])\n",
			why: "A package manager's flags move no directory: `pnpm -C w exec vitest run` and `yarn --cwd w vitest run` are judged from their manifest's directory."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\t\t: argumentsOf(rest, { ...read, config: Option.some(Str.slice(flag.length + 1)(word)) })\n",
			replacement: "\t\t\t\t\t: argumentsOf(rest, read)\n",
			why: "A `--config=` names no configuration: `vitest run --config=vitest.unit.config.ts` is judged by what its root holds."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\t\t\t\t\targumentsOf(Arr.drop(rest, 1), { ...read, config: Option.some(config) })\n",
			replacement: "\t\t\t\t\t\t\t\targumentsOf(Arr.drop(rest, 1), read)\n",
			why: "A `--config` before its file names no configuration: `vitest run --config vitest.unit.config.ts` is judged by what its root holds."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\t\tif (flag === "--config" || flag === "-c") {\n',
			replacement: '\t\t\tif (flag === "--config") {\n',
			why: "`-c` is no `--config`: `vitest run -c vitest.unit.config.ts` reads its file as a filter."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: `\t\t\t\t\t\t\tonNone: () => Result.fail(\`its \${flag} names no file\`),\n`,
			replacement: "\t\t\t\t\t\t\tonNone: () => Result.succeed(Option.some(read)),\n",
			why: "A `--config` that names no file is read as none: `vitest run --config`, which Vitest refuses, is judged by Vitest's defaults."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: `\t\t\t\t\t\t\t\t\t\tonNone: () =>\n\t\t\t\t\t\t\t\t\t\t\tResult.fail(\n\t\t\t\t\t\t\t\t\t\t\t\t\`its --config \${file} names no Vitest or Vite configuration of the repository\`\n\t\t\t\t\t\t\t\t\t\t\t),\n`,
			replacement: "\t\t\t\t\t\t\t\t\t\tonNone: () => Result.succeed(Option.none()),\n",
			why: "A `--config` of no configuration of the repository is read as none: `vitest run --config missing.config.ts` is judged by Vitest's defaults."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: `\t\t\t\t\t\t\t\t\t\tonSome: ([path, reach]) =>\n\t\t\t\t\t\t\t\t\t\t\tResult.mapError(reach, (why) =>\n\t\t\t\t\t\t\t\t\t\t\t\tDevtoolFailure.make({\n\t\t\t\t\t\t\t\t\t\t\t\t\tdetail: \`\${path} is a Vitest configuration the workspace gate cannot read as Vitest does: \${why}\`\n\t\t\t\t\t\t\t\t\t\t\t\t})\n\t\t\t\t\t\t\t\t\t\t\t)\n`,
			replacement:
				"\t\t\t\t\t\t\t\t\t\tonSome: ([, reach]) => Result.orElse(reach, () => Result.succeed(DEFAULT_REACH))\n",
			why: "A configuration the gate cannot read reaches Vitest's defaults: a run that takes one whose include is a call passes."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\t\t\t\t\t\t\t\tonNone: () => Result.succeed(DEFAULT_REACH),\n",
			replacement:
				"\t\t\t\t\t\t\t\t\t\tonNone: () => Result.succeed({ include: [], exclude: [] }),\n",
			why: "A run that takes no configuration reaches nothing: each module Vitest's defaults reach is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t["vitest.config", "vite.config"],\n',
			replacement: '\t["vite.config", "vitest.config"],\n',
			why: "Vite's configuration is found before Vitest's: a root holding vitest.config.ts and vite.config.ts is judged by the Vite configuration, which states no test block."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: `\t\tArr.map([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"], (extension) => \`\${name}\${extension}\`)\n`,
			replacement: `\t\tArr.map([".ts", ".cts", ".js", ".mjs", ".cjs"], (extension) => \`\${name}\${extension}\`)\n`,
			why: "vitest.config.mts is no configuration Vitest finds: a run beside it is judged by Vitest's defaults."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\tOption.flatMap(joinedOf(root, file), (path) =>\n",
			replacement: '\t\tOption.flatMap(joinedOf("", file), (path) =>\n',
			why: "A run's configuration is looked for from the repository's root, not its own: a package's run finds no vitest.config.ts beside its manifest."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\t\t\t\t\treturn Arr.isReadonlyArrayNonEmpty(held)\n\t\t\t\t\t\t\t? Option.some(Arr.dropRight(held, 1))\n\t\t\t\t\t\t\t: Option.none()\n",
			replacement: "\t\t\t\t\t\treturn Option.some(held)\n",
			why: "A path's `..` is dropped: packages/a's `--config ../../vitest.nested.config.ts` names packages/a/vitest.nested.config.ts, which the repository holds not."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\tconst root = directoryOf(manifest)\n",
			replacement: '\tconst root = ""\n',
			why: "Every run stands at the repository's root: a package's run is judged from there, its globs matching paths from the root."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t["vitest-config", isVitestConfigName],\n',
			replacement: "",
			why: "Vitest's own configurations are not read: a run that finds vitest.config.ts is judged by Vitest's defaults, and one whose --config names vitest.unit.config.ts fails the gate."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\t\t\t\tfile.kind === "vite-config" || file.kind === "vitest-config"\n',
			replacement: '\t\t\t\t\tfile.kind === "vitest-config"\n',
			why: "A Vite configuration is none a run takes: a run that finds vite.config.ts is judged by Vitest's defaults."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: `\tinclude: Arr.map(TEST_SUFFIXES, (suffix) => \`**/*\${suffix}\`),\n`,
			replacement: '\tinclude: ["**/*.test.ts"],\n',
			why: "Vitest's default include reaches no `.test.tsx`: src/e.test.tsx, which a run of Vitest's defaults reaches, is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\t\tlistOf(declared, block, "include", DEFAULT_REACH.include),\n',
			replacement: '\t\t\tlistOf(declared, block, "include", []),\n',
			why: "A test block that states no include reaches nothing: `test: { globals: true }` leaves each module Vitest's defaults reach a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\t\tlistOf(declared, block, "exclude", [])\n',
			replacement: "\t\t\tResult.succeed<ReadonlyArray<string>>([])\n",
			why: 'A test block\'s exclude is not read: `exclude: ["**/deep/**"]` leaves src/deep/b.test.ts reached.'
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t!Arr.some(run.reach.exclude, (glob) => includes(glob, relative)) &&\n",
			replacement: "",
			why: "A run's exclude is not applied: src/deep/b.test.ts, which its configuration excludes, is reached."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\t\tlistOf(declared, top, "guided", []),\n',
			replacement: "\t\t\tResult.succeed<ReadonlyArray<string>>([]),\n",
			why: "The testing library's guided files are not reached: a module only its guided list matches is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\t\tlistOf(declared, top, "smallStack", [])\n',
			replacement: "\t\t\tResult.succeed<ReadonlyArray<string>>([])\n",
			why: "The testing library's small-stack files are not reached: a module only its smallStack list matches is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\t\t\t\t: Result.succeed(DEFAULT_REACH)\n",
			replacement: "\t\t\t\t\t\t: Result.succeed({ include: [], exclude: [] })\n",
			why: "A configuration with no test block reaches nothing: a Vite configuration of plugins alone leaves each module Vitest's defaults reach a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\tResult.flatMap((top) => unplacedOf(top, "at its top")),\n',
			replacement: "",
			why: "A configuration's `root` is not read: one whose root is src is judged by its include from the run's root."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\t\t\t\t\tResult.flatMap((block) => unplacedOf(block, "in its test block")),\n',
			replacement: "",
			why: "A test block's `projects` and `dir` are not read: each is judged by the block's include alone."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				"\t\treturn ts.isIdentifier(node.expression) && Arr.contains(BUILDERS, node.expression.text)\n",
			replacement: "\t\treturn true\n",
			why: "Every call builds a configuration: `wrap({ test })` is read as its argument, where only running it knows what it builds."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\t\treturn unsaidMembers("a conditional chooses it", [of(node.whenTrue), of(node.whenFalse)])\n',
			replacement: "\t\treturn joinedMembers([of(node.whenTrue), of(node.whenFalse)])\n",
			why: "Both branches of a conditional are the configuration: `process.env.CI ? { test } : {}` is read as its test block."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\treturned.length === 1\n",
			replacement: "\treturned.length > 0\n",
			why: "A function of several returns is read as all of them: one returning a test block under a condition is read as its last."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\t\tonNone: () => unsaidMembers("a name the module\'s top declares not holds it", []),\n',
			replacement: "\t\tonNone: () => saidMembers([]),\n",
			why: "A name the module's top declares not holds no members: `{ ...shared }` of an imported configuration is read as Vitest's defaults."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: '\t\tonNone: () => Result.fail("it has no default export"),\n',
			replacement: "\t\tonNone: () => Result.succeed([]),\n",
			why: "A module with no default export is a configuration of no members: `export const config` is read as Vitest's defaults."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t(Arr.isReadonlyArrayEmpty(run.filters) ||\n",
			replacement: "\t\t(false ||\n",
			why: "A run of no filter runs nothing: a script's `vitest run` leaves every module a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t(form) => Str.includes(Str.toLowerCase(form))(Str.toLowerCase(relative))\n",
			replacement: "\t\t(form) => Str.includes(form)(relative)\n",
			why: "A filter is matched in its own case: `Deep` reaches no src/deep/b.test.ts."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: `\t\t\t...joinedOf("", filter).pipe(\n\t\t\t\tOption.map((named) => (Str.endsWith("/")(filter) ? \`\${named}/\` : named)),\n\t\t\t\tOption.toArray\n\t\t\t)\n`,
			replacement: "",
			why: "A filter's path from the root is not read: `./src` reaches nothing."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: `\t\t\t\tOption.map((named) => (Str.endsWith("/")(filter) ? \`\${named}/\` : named)),\n`,
			replacement: "\t\t\t\tOption.map((named) => named),\n",
			why: "A filter's trailing `/` is dropped from the path it names: `a/` reaches every module whose path holds an `a`."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\tif (!Arr.contains(directoriesOf(path), run.root)) {\n",
			replacement: "\tif (false) {\n",
			why: "A run reaches modules outside its root: a package's run matches packages/b/h.test.ts by its path past packages/a's length."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\tconst relative = pathFrom(run.root, path)\n",
			replacement: "\tconst relative = path\n",
			why: "A module is matched by its path from the repository's root, not the run's: a package's `src/**/*.test.ts` misses packages/a/src/f.test.ts."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\tif (Arr.some(runs, (run) => reachedBy(run, path))) {\n",
			replacement: "\tif (false) {\n",
			why: "No Vitest run reaches a module: each module a package script's run reaches is a finding."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\t\t\t\tStr.startsWith("-")(word) ? read : { ...read, positionals: [...read.positionals, word] }\n',
			replacement: "\t\t\t\tfalse ? read : { ...read, positionals: [...read.positionals, word] }\n",
			why: "A flag is a filter: `--reporter=dot` narrows a run to the modules whose path holds it, none."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\t\t\t\t\t\t!element.isTypeOnly && (element.propertyName ?? element.name).text === "configDefaults"\n',
			replacement:
				'\t\t\t\t\t\t!element.isTypeOnly && (element.propertyName ?? element.name).text === "defaults"\n',
			why: 'Vitest\'s default list is no list the gate reads: `exclude: [...configDefaults.exclude, "**/deep/**"]` fails the gate.'
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: 'const DEFAULTS_MODULES: ReadonlyArray<string> = ["vitest/config"]\n',
			replacement:
				'const DEFAULTS_MODULES: ReadonlyArray<string> = ["vitest/config", "./defaults.ts"]\n',
			why: "A `configDefaults` of any module is Vitest's: one imported from ./defaults.ts is read as Vitest's defaults."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original: "\t\t\t\tstatement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword &&\n",
			replacement: "\t\t\t\ttrue &&\n",
			why: "A type-only import is a value: `import type { configDefaults }` is read as Vitest's defaults, which Vite erases."
		},
		{
			file: "packages/devtools/src/workspace/test-system.ts",
			original:
				'\t\t\t\t\t\t!element.isTypeOnly && (element.propertyName ?? element.name).text === "configDefaults"\n',
			replacement: '\t\t\t\t\t\t(element.propertyName ?? element.name).text === "configDefaults"\n',
			why: "A type-only specifier is a value: `import { type configDefaults }` is read as Vitest's defaults, which Vite erases."
		}
	]
})
