import { array, boolean, element, finite, type Gen, oneOf, weighted } from "@bjornpagen/testing/gen"
import { MODULE_RULES } from "@bjornpagen/testing/oxlint"
import { Array as Arr, Effect, Option, Order, Record, Result, String as Str } from "effect"
import type { LintConfig } from "#shared/config.ts"
import type { TestSystemRule } from "#workspace/rules.ts"
import {
	PLANT_SCRIPT,
	PLANTS_DIRECTORY,
	readFilesOf,
	TEST_PLANTS,
	testSystemFindings,
	WORKER_FLAG_PREFIXES,
	WORKER_FLAGS
} from "#workspace/test-system.ts"

/**
 * The repositories the test system's gates property draws (test-system.test.ts), from a grammar of the gates' contract
 * read over the flags, directories and scripts their module exports: files of every kind a gate reads beside their
 * neighbours the contract leaves alone, each with the findings it draws by line and rule, its oxlint overrides, in a
 * repository that runs the properties pack or not; and what the gate makes of one, read and judged as the workspace
 * gate reads and judges it.
 */

/** Whether a repository runs the properties pack, as both properties name their situations. */
type PackFeature = "a repository with the properties pack" | "a repository without it"

/** What a file or a repository of the gates' grammar is, as repositoryFindings names its situations. */
export type Feature =
	| "a plant"
	| "a shard"
	| "a Vitest configuration by its name"
	| "a Vite configuration Vitest's"
	| "a Vite configuration left alone"
	| "a worker flag"
	| "a kebab-case worker flag"
	| "a flag against punctuation"
	| "a file written with CRLF"
	| "a script named before its manifest's scripts"
	| "a malformed manifest"
	| "an override below error"
	| "an override at error"
	| "a file the gates leave alone"
	| PackFeature

/** What a file or a repository of the runner grammar is, as orphanFindings names its situations. */
export type RunnerFeature =
	| "a test module its runner includes"
	| "a test module its runner's include misses"
	| "a test module under a nested runner"
	| "a test module under no runner"
	| "a test module under node_modules"
	| "a repository with no runner config"
	| "an include read through a name or a spread"
	| "an include stated twice"
	| "an include the gate cannot read"
	| "an include glob the runner refuses"
	| "a file that is no test module"
	| PackFeature

/** The gates of the properties pack; every other gate is the core's. */
const PACKED: ReadonlyArray<TestSystemRule> = ["no-vitest-config", "no-test-shards"]

/** A finding the contract gives a file: its line and its rule. */
type Expected = Readonly<{ line: number; rule: TestSystemRule }>

/** One file: its path (`$` its own suffix), its text, the findings the contract gives it, whether the gate fails on it,
 * and what it is. */
type File<F extends string = Feature> = Readonly<{
	path: string
	text: string
	findings: ReadonlyArray<Expected>
	malformed: boolean
	features: ReadonlyArray<F>
}>

const nonEmpty = <A>(items: ReadonlyArray<A>): Arr.NonEmptyReadonlyArray<A> =>
	Option.getOrThrow(Option.liftPredicate(items, Arr.isReadonlyArrayNonEmpty))

/** A flag in kebab-case: each capital a hyphen and its lower case, `--max-workers` of `--maxWorkers`. */
const kebabOf = (flag: string): string =>
	Arr.join(
		Arr.map(Str.split("")(flag), (character) =>
			character === Str.toLowerCase(character) ? character : `-${Str.toLowerCase(character)}`
		),
		""
	)

/** Each worker flag as a command writes it in the spelling the runner's CLI lists: a whole flag, alone or with its
 * value after `=` or a space, and a word a prefix begins. */
const FLAG_WORDS = nonEmpty([
	...Arr.flatMap(WORKER_FLAGS, (flag) => [flag, `${flag}=1`, `${flag} 1`]),
	...Arr.flatMap(WORKER_FLAG_PREFIXES, (prefix) => [
		prefix,
		`${prefix}=forks`,
		`${prefix}Options.threads.isolate`
	])
])

/** A worker flag as a command writes it, in the spelling the runner's CLI lists or in kebab-case, and whether its
 * kebab-case spelling is another. */
const flagGen: Gen<readonly [word: string, kebab: boolean]> = (source) => {
	const word = source.draw(element(FLAG_WORDS))
	return source.draw(boolean) ? [kebabOf(word), kebabOf(word) !== word] : [word, false]
}

/** Words no gate reads as a worker flag. */
const NEAR_FLAGS = [
	"--maxWorker",
	"--max-worker",
	"--workers",
	"--reporter=dot",
	"--run",
	"x--maxWorkers",
	"--no-file"
] as const

/** How a command places a word: among other words, or against a shell's or YAML's punctuation, which ends it. */
const PLACINGS = [
	[(word: string) => `vitest run ${word} src`, false],
	[(word: string) => `vitest run ${word}`, false],
	[(word: string) => `(vitest run ${word})`, true],
	[(word: string) => `vitest run ${word};echo done`, true],
	[(word: string) => `vitest run ${word}&&echo done`, true],
	[(word: string) => `vitest run ${word}|tee log`, true],
	[(word: string) => `vitest run ${word}>log`, true],
	[(word: string) => `[vitest,${word}]`, true]
] as const

/** A command, whether it carries a worker flag, and what it is. */
type Drawn = Readonly<{ command: string; flagged: boolean; features: ReadonlyArray<Feature> }>

const commandGen: Gen<Drawn> = (source) => {
	const [place, punctuated] = source.draw(element(PLACINGS))
	if (source.draw(boolean)) {
		const [word, kebab] = source.draw(flagGen)
		return {
			command: place(word),
			flagged: true,
			features: [
				"a worker flag",
				...(kebab ? (["a kebab-case worker flag"] as const) : []),
				...(punctuated ? (["a flag against punctuation"] as const) : [])
			]
		}
	}
	return { command: place(source.draw(element(NEAR_FLAGS))), flagged: false, features: [] }
}

/** The lines a file is written with, joined by LF or by CRLF. */
const written = (crlf: boolean, lines: ReadonlyArray<string>): string =>
	Arr.join(lines, crlf ? "\r\n" : "\n")

const plants: Gen<File> = (source) => ({
	path: source.draw(
		element([
			`${PLANTS_DIRECTORY}/testing/x$.patch`,
			`packages/a/${PLANTS_DIRECTORY}/x$.patch`,
			`${TEST_PLANTS}pg/x$.patch`,
			`${TEST_PLANTS}unit/notes$.txt`,
			`packages/a/${TEST_PLANTS}x$.patch`
		])
	),
	text: "",
	findings: [{ line: 1, rule: "no-plants" }],
	malformed: false,
	features: ["a plant"]
})

const shards: Gen<File> = (source) => ({
	path: `test/oracle$-${source.draw(element(["0", "1", "15"] as const))}.test.${source.draw(element(["ts", "tsx"] as const))}`,
	text: "",
	findings: [{ line: 1, rule: "no-test-shards" }],
	malformed: false,
	features: ["a shard"]
})

/** Vitest's configurations by their names, whatever they hold. */
const vitestNamed: Gen<File> = (source) => ({
	path: `packages/a$/${source.draw(
		element([
			"vitest.config.ts",
			"vitest.config.mts",
			"vitest.workspace.ts",
			"vitest.unit.config.ts",
			"quarantine.vitest.config.ts"
		] as const)
	)}`,
	text: "export default {}",
	findings: [{ line: 1, rule: "no-vitest-config" }],
	malformed: false,
	features: ["a Vitest configuration by its name"]
})

/** Vite configurations that are Vitest's, each with the line of its first mark. */
const VITEST_VITE = [
	['import { defineConfig } from "vitest/config"\nexport default defineConfig({})', 1],
	[
		'/// <reference types="vitest" />\nimport { defineConfig } from "vite"\nexport default defineConfig({})',
		1
	],
	['import type { UserConfig } from "vitest/node"\nexport default {} satisfies UserConfig', 1],
	['export { defineConfig } from "vitest/config"', 1],
	[
		'import { defineConfig } from "vitest/config"\nexport default defineConfig({\n\ttest: {}\n})',
		1
	],
	["export default {\n\tplugins: [],\n\ttest: { include: [] }\n}", 3],
	[
		'import { defineConfig } from "vite"\nexport default defineConfig({ plugins: [], test: { globals: true } })',
		2
	],
	['export default {\n\t"test": {}\n}', 2],
	["export default {\n\t'test': {}\n}", 2],
	["const test = { globals: true }\nexport default defineConfig({ test })", 2],
	[
		"export default defineConfig(({ mode }) => {\n\tconst base = { plugins: [] }\n\treturn {\n\t\t...base,\n\t\ttest: {}\n\t}\n})",
		5
	],
	["export default defineConfig(() => ({\n\ttest: {}\n}))", 2],
	["export default defineConfig(function () {\n\treturn { test: {} }\n})", 2],
	["function config() {\n\treturn { test: {} }\n}\nexport default defineConfig(config)", 2],
	["const config = {\n\ttest: {}\n}\nexport default config", 2],
	["const shared = { test: {} }\nexport default { ...shared, plugins: [] }", 1],
	["export default {\n\ttest: {}\n} satisfies object", 2],
	["export default mergeConfig(base, {\n\ttest: {}\n})", 2],
	["export default (process.env.CI ? {} : { test: {} }) as object", 1],
	["// é ünïcødé 🎉 configuration\nexport default { plugins: [],\n\ttest: {} }", 3],
	["export default {\r\n\tplugins: [],\r\n\ttest: {}\r\n}", 3],
	["const a = { ...b }\nconst b = { ...a }\nexport default { ...a,\n\ttest: {} }", 4]
] as const

const vitestVite: Gen<File> = (source) => {
	const [text, line] = source.draw(element(VITEST_VITE))
	return {
		path: "packages/a$/vite.config.ts",
		text,
		findings: [{ line, rule: "no-vitest-config" }],
		malformed: false,
		features: ["a Vite configuration Vitest's"]
	}
}

/** Vite configurations that are no Vitest's: no test member at their top, no reference to Vitest, whatever a comment or
 * a plugin's options say. */
const ALONE_VITE = [
	"export default {\n\tplugins: [],\n\tbuild: {}\n}",
	"// vitest is no longer the runner: the toolchain's is\nexport default { plugins: [] }",
	'import svg from "vite-plugin-svg"\nexport default {\n\tplugins: [svg({\n\t\ttest: /\\.svg$/\n\t})]\n}',
	'import free from "vite-plugin-vitest-free"\nexport default { plugins: [free()] }',
	"export const test = {}\nexport default {}",
	"const test = 1\nexport default defineConfig({ build: { test } })",
	"export default defineConfig(() => {\n\tconst plugin = () => {\n\t\treturn { test: {} }\n\t}\n\treturn { plugins: [plugin()] }\n})"
] as const

const aloneVite: Gen<File> = (source) => ({
	path: "packages/a$/vite.config.ts",
	text: source.draw(element(ALONE_VITE)),
	findings: [],
	malformed: false,
	features: ["a Vite configuration left alone"]
})

/** A manifest's script: its name and its command. */
type Script = readonly [name: string, command: string]

/** How a manifest is written: its test scripts' commands, its last script a plants script or one of another name,
 * whether its name is its first script's, written before its scripts, and whether its lines are joined by CRLF. */
type Manifest = Readonly<{
	commands: ReadonlyArray<Drawn>
	plant: Option.Option<string>
	early: boolean
	crlf: boolean
}>

/** The plants scripts a manifest may hold. */
const PLANT_SCRIPTS = [PLANT_SCRIPT, `${PLANT_SCRIPT}:check`] as const

/** A package manifest as `manifest` writes it, a description naming a flag in prose, and its findings: each flagged
 * script's and the plants script's, at the line its name is written on. */
const manifestFileOf = (manifest: Manifest): File => {
	const tests: ReadonlyArray<Script> = Arr.map(manifest.commands, (drawn, at) => [
		`test${String(at)}`,
		drawn.command
	])
	const last: Script = Option.match(manifest.plant, {
		onNone: () => [`${PLANT_SCRIPT}-free`, "node --maxWorkersless.ts"],
		onSome: (name) => [name, "node plants.ts"]
	})
	const scripts = Arr.append(tests, last)
	const firstLine = 5
	return {
		path: "packages/a$/package.json",
		text: written(manifest.crlf, [
			"{",
			`\t"name": "${manifest.early ? Arr.headNonEmpty(scripts)[0] : "a"}",`,
			'\t"description": "runs with --maxWorkers in prose",',
			'\t"scripts": {',
			...Arr.map(
				scripts,
				([name, command], at) =>
					`\t\t"${name}": "${command}"${at === scripts.length - 1 ? "" : ","}`
			),
			"\t}",
			"}"
		]),
		findings: [
			...Arr.filterMap(manifest.commands, (drawn, at): Result.Result<Expected, void> =>
				drawn.flagged
					? Result.succeed({ line: firstLine + at, rule: "no-worker-flags" })
					: Result.failVoid
			),
			...Option.match(manifest.plant, {
				onNone: () => [],
				onSome: () => [{ line: firstLine + tests.length, rule: "no-plants" } as const]
			})
		],
		malformed: false,
		features: [
			...Arr.flatMap(manifest.commands, (drawn) => drawn.features),
			...(Option.isSome(manifest.plant) ? (["a plant"] as const) : []),
			...(manifest.early ? (["a script named before its manifest's scripts"] as const) : []),
			...(manifest.crlf ? (["a file written with CRLF"] as const) : [])
		]
	}
}

/** A manifest's last script: a plants script, or none. */
const plantGen: Gen<Option.Option<string>> = (source) =>
	source.draw(boolean) ? Option.some(source.draw(element(PLANT_SCRIPTS))) : Option.none()

/** A package manifest whose scripts are drawn commands. */
const manifests: Gen<File> = (source) =>
	manifestFileOf({
		commands: source.draw(array(commandGen, { min: 1, max: 3 })),
		plant: source.draw(plantGen),
		early: source.draw(boolean),
		crlf: source.draw(boolean)
	})

/** Manifests Node does not read, or whose scripts are no object of string commands: the gate fails on each. */
const MALFORMED = [
	'{\n\t"scripts": {\n\t\t"test": "vitest run --maxWorkers=1",\n\t}\n}',
	'{\n\t// the tests\n\t"scripts": {}\n}',
	'{\n\t"scripts": {\n\t\t"test": 1\n\t}\n}',
	'{\n\t"scripts": ["vitest run --maxWorkers=1"]\n}',
	'["vitest run --maxWorkers=1"]',
	""
] as const

const malformed: Gen<File> = (source) => ({
	path: "packages/a$/package.json",
	text: source.draw(element(MALFORMED)),
	findings: [],
	malformed: true,
	features: ["a malformed manifest"]
})

/** How lefthook's configuration or a shell script is written: its path, the flag its comment names, its commands, and
 * whether its lines are ended by CRLF. */
type CommandFile = Readonly<{
	path: string
	comment: string
	commands: ReadonlyArray<Drawn>
	crlf: boolean
}>

/** The paths of lefthook's configuration and of shell scripts. */
const COMMAND_PATHS = nonEmpty([
	"packages/a$/lefthook.yml",
	"scripts/run$.sh",
	"packages/a$/bin/test.sh"
])

/** A command file as `file` writes it, a comment first and each line ended by LF or CRLF, the last among them, and its
 * findings: each flagged command's, at its line. */
const commandFileOf = (file: CommandFile): File => ({
	path: file.path,
	text: written(file.crlf, [
		`# ${file.comment} is never written here`,
		...Arr.map(file.commands, (drawn) => `\t${drawn.command}`),
		""
	]),
	findings: Arr.filterMap(file.commands, (drawn, at): Result.Result<Expected, void> =>
		drawn.flagged ? Result.succeed({ line: 2 + at, rule: "no-worker-flags" }) : Result.failVoid
	),
	malformed: false,
	features: [
		...Arr.flatMap(file.commands, (drawn) => drawn.features),
		...(file.crlf ? (["a file written with CRLF"] as const) : [])
	]
})

/** lefthook's configuration or a shell script of drawn commands. */
const commandFiles: Gen<File> = (source) =>
	commandFileOf({
		path: source.draw(element(COMMAND_PATHS)),
		comment: source.draw(flagGen)[0],
		commands: source.draw(array(commandGen, { min: 1, max: 3 })),
		crlf: source.draw(boolean)
	})

/** Files the gates leave alone. */
const alone: Gen<File> = (source) => ({
	path: source.draw(
		element([
			"patches/@scope__package@1.0.0-$.patch",
			"scripts/pg/patches/fix$.patch",
			`${PLANTS_DIRECTORY}/notes$.md`,
			`src/${PLANTS_DIRECTORY}$.ts`,
			"test/plant/x$.patch",
			"test/oracle$-v2.test.ts",
			"test/es2015$.test.ts",
			"test/oracle$-.test.ts",
			"src/vitest$.ts",
			"packages/a/vitest.setup$.ts",
			"packages/a/vitest-config$.ts"
		])
	),
	text: "",
	findings: [],
	malformed: false,
	features: ["a file the gates leave alone"]
})

const files: Gen<File> = weighted([
	[2, plants],
	[2, shards],
	[2, vitestNamed],
	[3, vitestVite],
	[2, aloneVite],
	[3, manifests],
	[1, malformed],
	[3, commandFiles],
	[3, alone]
])

/** An oxlint override: the rules it states. */
type Override = LintConfig["overrides"][number]

/** The rules the preset holds every test module to. */
const MODULE_RULE = Arr.headNonEmpty(nonEmpty(Record.keys({ ...MODULE_RULES })))

/** An override as a configuration may state it, and whether it holds a test module's shape below error: the preset's
 * own at error, one restating it at error in another spelling, one weakening it, one of another rule. */
const OVERRIDES = [
	[{ files: ["**/*.test.ts"], excludeFiles: [], rules: { [MODULE_RULE]: "error" } }, false],
	[{ files: ["**/*.test.ts"], excludeFiles: [], rules: { [MODULE_RULE]: 2 } }, false],
	[{ files: ["**/*.test.ts"], excludeFiles: [], rules: { [MODULE_RULE]: ["deny"] } }, false],
	[{ files: ["src/legacy/**"], excludeFiles: [], rules: { [MODULE_RULE]: "off" } }, true],
	[{ files: ["src/legacy/**"], excludeFiles: [], rules: { [MODULE_RULE]: 0 } }, true],
	[{ files: ["src/legacy/**"], excludeFiles: [], rules: { [MODULE_RULE]: "warn" } }, true],
	[{ files: ["src/legacy/**"], excludeFiles: [], rules: { [MODULE_RULE]: ["allow", {}] } }, true],
	[{ files: ["src/**"], excludeFiles: [], rules: { "eslint/no-console": "off" } }, false]
] as const satisfies ReadonlyArray<readonly [Override, boolean]>

/** A repository: its files, its oxlint overrides, and whether it runs the properties pack. */
export type Repository<F extends string = Feature> = Readonly<{
	files: ReadonlyArray<File<F>>
	overrides: ReadonlyArray<readonly [override: Override, below: boolean]>
	properties: boolean
}>

/** Files with each path's `$` its place among them, so no two share a path. */
const numbered = (drawn: ReadonlyArray<File>): ReadonlyArray<File> =>
	Arr.map(drawn, (file, at) => ({ ...file, path: Str.replaceAll("$", String(at))(file.path) }))

export const repositories: Gen<Repository> = (source) => ({
	files: numbered(source.draw(array(files, { min: 1, max: 6 }))),
	overrides: source.draw(array(element(OVERRIDES), { min: 0, max: 2 })),
	properties: source.draw(boolean)
})

/** A manifest's commands where it stands alone: a flagged one and a near one. */
const LONE_COMMANDS: ReadonlyArray<Drawn> = [
	{ command: "vitest run --maxWorkers=1", flagged: true, features: ["a worker flag"] },
	{ command: "vitest run --reporter=dot", flagged: false, features: [] }
]

/** One file alone, in a repository that runs the properties pack: a command file with one command, of every word and
 * placing commandGen draws, by LF and by CRLF; a manifest of every plants script, early name and line ending; and every
 * plant, shard, Vitest configuration by name, Vite configuration, malformed manifest and file the gates leave alone. */
const loneFiles: Gen<File> = oneOf([
	(source) =>
		commandFileOf({
			path: "scripts/run$.sh",
			comment: Arr.headNonEmpty(FLAG_WORDS),
			commands: [source.draw(commandGen)],
			crlf: source.draw(boolean)
		}),
	(source) =>
		manifestFileOf({
			commands: LONE_COMMANDS,
			plant: source.draw(plantGen),
			early: source.draw(boolean),
			crlf: source.draw(boolean)
		}),
	plants,
	shards,
	vitestNamed,
	vitestVite,
	aloneVite,
	malformed,
	alone
])

/** Every file form the grammar draws alone (loneFiles), and every override alone, each in a repository that runs the
 * properties pack, so every form is a witness of every kill. */
export const loneRepositories = finite(
	oneOf<Repository>([
		(source) => ({ files: numbered([source.draw(loneFiles)]), overrides: [], properties: true }),
		(source) => ({ files: [], overrides: [source.draw(element(OVERRIDES))], properties: true })
	])
)

/** The files the runner grammar places, by name: test modules at the root, under src/ and test/, a `.test.tsx`, two in
 * packages/a, where a nested runner may stand, one under node_modules, which no runner walks, and a fixtures module,
 * which is no test module. */
const PLACED = {
	a: "src/a.test.ts",
	b: "src/deep/b.test.ts",
	c: "test/c.test.ts",
	d: "d.test.ts",
	e: "src/e.test.tsx",
	f: "packages/a/src/f.test.ts",
	g: "packages/a/g.test.ts",
	h: "node_modules/x/h.test.ts",
	i: "src/a.fixtures.ts"
} as const

type Placed = keyof typeof PLACED

/** The placed test modules a runner may run: all but the one under node_modules and the fixtures module. */
const RUN: ReadonlyArray<Placed> = ["a", "b", "c", "d", "e", "f", "g"]

/** The placed test modules in packages/a, the nested runner's directory. */
const NESTED: ReadonlyArray<Placed> = ["f", "g"]

/** A glob an include may state, and the test modules it matches from its runner's directory, matched by hand. */
type Glob = readonly [glob: string, matches: ReadonlyArray<Placed>]

/** Globs a runner config at the root may state: a `**` at the start, the middle or alone, a `*` in a segment or two, a
 * literal path, the nested runner's directory, which the root's runner never reaches into, and one matching none. */
const ROOT_GLOBS = nonEmpty<Glob>([
	["src/**/*.test.ts", ["a", "b"]],
	["src/*.test.ts", ["a"]],
	["**/*.test.ts", ["a", "b", "c", "d", "f", "g"]],
	["*.test.ts", ["d"]],
	["test/**/*.test.ts", ["c"]],
	["src/**/*.test.tsx", ["e"]],
	["**/*.test.tsx", ["e"]],
	["src/a.test.ts", ["a"]],
	["packages/a/**/*.test.ts", ["f", "g"]],
	["packages/*/src/**/*.test.ts", ["f"]],
	["**/deep/*.test.ts", ["b"]],
	["*/*.test.ts", ["a", "c"]],
	["src/*.test.*", ["a", "e"]],
	["**", ["a", "b", "c", "d", "e", "f", "g"]],
	["lib/**/*.test.ts", []]
])

/** Globs packages/a's runner config may state, matched from packages/a: a glob written from the root matches none. */
const NESTED_GLOBS = nonEmpty<Glob>([
	["src/**/*.test.ts", ["f"]],
	["*.test.ts", ["g"]],
	["**/*.test.ts", ["f", "g"]],
	["g.test.ts", ["g"]],
	["src/f.test.ts", ["f"]],
	["test/**/*.test.ts", []],
	["packages/a/**/*.test.ts", []]
])

/** Globs, each a string literal. */
const quoted = (globs: ReadonlyArray<string>): string =>
	Arr.join(
		Arr.map(globs, (glob) => `"${glob}"`),
		", "
	)

/** The forms a runner config may state its include's globs in that the gate reads, and what each form is: in the
 * configuration its default export builds, the include an array of string literals, written on one line or one glob a
 * line among comments, string-keyed, through parentheses and `satisfies`, of template literals; a shorthand or a name
 * declared at the module's top, one of them typed and one `as const`; a spread of a declared array; a configuration
 * declared by name; and an include stated twice, the later the configuration's. */
const STATED = nonEmpty<
	readonly [state: (globs: ReadonlyArray<string>) => string, features: ReadonlyArray<RunnerFeature>]
>([
	[
		(globs) =>
			`import { defineRunner } from "@bjornpagen/testing/runner"\nexport default defineRunner({\n\tinclude: [${quoted(globs)}],\n\tsmallStack: []\n})`,
		[]
	],
	[
		(globs) =>
			`export default defineRunner({\n\t// the property modules\n\tinclude: [\n${Arr.join(
				Arr.map(globs, (glob) => `\t\t/* a module */ "${glob}",\n`),
				""
			)}\t]\n})`,
		[]
	],
	[(globs) => `export default defineRunner({ "include": [${quoted(globs)}] })`, []],
	[
		(globs) =>
			`export default defineRunner({ include: ([${quoted(globs)}] satisfies ReadonlyArray<string>) })`,
		[]
	],
	[
		(globs) =>
			`export default defineRunner({ include: [${Arr.join(
				Arr.map(globs, (glob) => `\`${glob}\``),
				", "
			)}] })`,
		[]
	],
	[
		(globs) =>
			`const include = [${quoted(globs)}] as const\nexport default defineRunner({ include, smallStack: [] })`,
		["an include read through a name or a spread"]
	],
	[
		(globs) =>
			`const modules: ReadonlyArray<string> = [${quoted(globs)}]\nexport default defineRunner({ include: modules })`,
		["an include read through a name or a spread"]
	],
	[
		(globs) =>
			`const shared = [${quoted(Arr.take(globs, 1))}]\nexport default defineRunner({ include: [...shared, ${quoted(Arr.drop(globs, 1))}] })`,
		["an include read through a name or a spread"]
	],
	[
		(globs) =>
			`const config = { include: [${quoted(globs)}] }\nexport default defineRunner(config)`,
		["an include read through a name or a spread"]
	],
	[
		(globs) =>
			`export default defineRunner({\n\tinclude: ["lib/**/*.test.ts"],\n\t...{ include: [${quoted(globs)}] }\n})`,
		["an include stated twice"]
	]
])

/** Runner configs the gate fails on, and what each is: an include its syntax states not (a call, an element that is no
 * string literal, a name the module's top declares not, a name that names itself through another, a getter, none at
 * all), and an include holding a glob of syntax beyond `*` and `**`, which the runner refuses. */
const UNREADABLE = nonEmpty<readonly [text: string, feature: RunnerFeature]>([
	["export default defineRunner({ include: globs() })", "an include the gate cannot read"],
	[
		'export default defineRunner({ include: ["src/**/*.test.ts", 1] })',
		"an include the gate cannot read"
	],
	[
		'const directory = "src"\nexport default defineRunner({ include: [directory + "/*.test.ts"] })',
		"an include the gate cannot read"
	],
	[
		'import { modules } from "./modules.ts"\nexport default defineRunner({ include: modules })',
		"an include the gate cannot read"
	],
	[
		"const a = b\nconst b = a\nexport default defineRunner({ include: a })",
		"an include the gate cannot read"
	],
	[
		'export default defineRunner({\n\tget include() {\n\t\treturn ["src/**/*.test.ts"]\n\t}\n})',
		"an include the gate cannot read"
	],
	["export default defineRunner({ smallStack: [] })", "an include the gate cannot read"],
	[
		'export default defineRunner({ include: ["src/**/*.test.{ts,tsx}"] })',
		"an include glob the runner refuses"
	],
	[
		'export default defineRunner({ include: ["src/?.test.ts"] })',
		"an include glob the runner refuses"
	],
	[
		'export default defineRunner({ include: ["!src/a.test.ts", "src/**/*.test.ts"] })',
		"an include glob the runner refuses"
	],
	[
		'const shared = ["src/[ab].test.ts"]\nexport default defineRunner({ include: [...shared] })',
		"an include glob the runner refuses"
	]
])

/** A runner config the grammar writes: its file, and the test modules its include matches, none where the gate fails on
 * it. */
type Config = Readonly<{ file: File<RunnerFeature>; matches: ReadonlyArray<Placed> }>

/** A runner config in a directory (`` for the root, else ending in `/`), its include drawn from `globs` and stated in a
 * form the gate reads, or one the gate fails on. */
const configGen = (directory: string, globs: Arr.NonEmptyReadonlyArray<Glob>): Gen<Config> =>
	weighted<Config>([
		[
			4,
			(source) => {
				const drawn = source.draw(array(element(globs), { min: 0, max: 3 }))
				const [state, features] = source.draw(element(STATED))
				return {
					file: {
						path: `${directory}test.config.ts`,
						text: state(Arr.map(drawn, ([glob]) => glob)),
						findings: [],
						malformed: false,
						features
					},
					matches: Arr.flatMap(drawn, ([, matches]) => matches)
				}
			}
		],
		[
			1,
			(source) => {
				const [text, feature] = source.draw(element(UNREADABLE))
				return {
					file: {
						path: `${directory}test.config.ts`,
						text,
						findings: [],
						malformed: true,
						features: [feature]
					},
					matches: []
				}
			}
		]
	])

/** A runner config, or none. */
const someConfig = (
	directory: string,
	globs: Arr.NonEmptyReadonlyArray<Glob>
): Gen<Option.Option<Config>> => {
	const config = configGen(directory, globs)
	return (source) => (source.draw(boolean) ? Option.some(source.draw(config)) : Option.none())
}

/** A placed file as the contract judges it: a test module no runner walks, or no test module, alone; in a repository
 * that states no runner config, alone; else a finding where the runner nearest above it (packages/a's for a module
 * there, where one stands, else the root's) includes it not, or where none stands above it. */
const placedFileOf = (
	name: Placed,
	root: Option.Option<Config>,
	nested: Option.Option<Config>
): File<RunnerFeature> => {
	const path = PLACED[name]
	const judged = (
		findings: ReadonlyArray<Expected>,
		features: ReadonlyArray<RunnerFeature>
	): File<RunnerFeature> => ({
		path,
		text: "",
		findings,
		malformed: false,
		features
	})
	const orphan: ReadonlyArray<Expected> = [{ line: 1, rule: "no-orphan-test-modules" }]
	if (!Arr.contains(RUN, name)) {
		return judged(
			[],
			[name === "h" ? "a test module under node_modules" : "a file that is no test module"]
		)
	}
	if (Option.isNone(root) && Option.isNone(nested)) {
		return judged([], ["a repository with no runner config"])
	}
	const underNested = Arr.contains(NESTED, name) && Option.isSome(nested)
	return Option.match(underNested ? nested : root, {
		onNone: () => judged(orphan, ["a test module under no runner"]),
		onSome: (config) => {
			const where: ReadonlyArray<RunnerFeature> = underNested
				? ["a test module under a nested runner"]
				: []
			return Arr.contains(config.matches, name)
				? judged([], [...where, "a test module its runner includes"])
				: judged(orphan, [...where, "a test module its runner's include misses"])
		}
	})
}

/** A repository of runner configs and test modules: a runner config at the root or none, one in packages/a or none,
 * and some of the placed files, each judged by the runner nearest above it; whether it runs the properties pack, which
 * no-orphan-test-modules, a core rule, holds alike. */
export const runnerRepositories: Gen<Repository<RunnerFeature>> = (source) => {
	const root = source.draw(someConfig("", ROOT_GLOBS))
	const nested = source.draw(someConfig("packages/a/", NESTED_GLOBS))
	const placed = Arr.flatMap(Record.keys(PLACED), (name): ReadonlyArray<Placed> =>
		source.draw(boolean) ? [name] : []
	)
	return {
		files: [
			...Arr.map([...Option.toArray(root), ...Option.toArray(nested)], (config) => config.file),
			...Arr.map(placed, (name) => placedFileOf(name, root, nested))
		],
		overrides: [],
		properties: source.draw(boolean)
	}
}

/** The repository's root, a directory that exists, where the gate's compiler session starts. */
const ROOT = import.meta.dirname

/** The oxlint configuration the overrides are stated in. */
const LINT_CONFIG = "oxlint.config.ts"

/** What the gate makes of a repository: the findings, each its path, line and rule, in order; or the file it fails on. */
export type Outcome = Result.Result<ReadonlyArray<string>, string>

const located = (path: string, line: number, rule: string): string =>
	`${path}:${String(line)} ${rule}`

/** What the gate makes of a repository, reading its files and judging them as the workspace gate does: the first word
 * of its failure's detail is the file it fails on. */
export const outcomeOf = <F extends string>(repository: Repository<F>): Effect.Effect<Outcome> => {
	const texts = new Map(Arr.map(repository.files, (file) => [file.path, file.text] as const))
	const paths = Arr.map(repository.files, (file) => file.path)
	return Effect.result(
		readFilesOf({
			root: ROOT,
			files: paths,
			read: (path) =>
				Option.fromUndefinedOr(texts.get(path)).pipe(
					Option.getOrElse(() => ""),
					Effect.succeed
				)
		})
	).pipe(
		Effect.map(
			Result.match({
				onFailure: (failure) => Result.fail(Arr.headNonEmpty(Str.split(" ")(failure.detail))),
				onSuccess: (read) =>
					Result.succeed(
						Arr.sort(
							Arr.map(
								testSystemFindings(
									{
										root: ROOT,
										files: paths,
										read,
										lint: {
											path: LINT_CONFIG,
											overrides: Arr.map(repository.overrides, ([override]) => override)
										}
									},
									repository.properties ? ["properties"] : []
								),
								(finding) =>
									located(Str.slice(ROOT.length + 1)(finding.file), finding.line, finding.rule)
							),
							Order.String
						)
					)
			})
		)
	)
}

/** What the contract gives a repository: the file the gate fails on, its first malformed manifest; else each file's
 * findings and one at the configuration for each override below error, the properties pack's only where it runs. */
export const expectedOf = <F extends string>(repository: Repository<F>): Outcome =>
	Option.match(
		Arr.findFirst(repository.files, (file) => file.malformed),
		{
			onSome: (file) => Result.fail(file.path),
			onNone: () =>
				Result.succeed(
					Arr.sort(
						Arr.filterMap(
							[
								...Arr.flatMap(repository.files, (file) =>
									Arr.map(file.findings, (finding) => [file.path, finding] as const)
								),
								...Arr.filterMap(
									repository.overrides,
									([, below]): Result.Result<readonly [string, Expected], void> =>
										below
											? Result.succeed([LINT_CONFIG, { line: 1, rule: "no-vitest-config" }])
											: Result.failVoid
								)
							],
							([path, finding]): Result.Result<string, void> =>
								repository.properties || !Arr.contains(PACKED, finding.rule)
									? Result.succeed(located(path, finding.line, finding.rule))
									: Result.failVoid
						),
						Order.String
					)
				)
		}
	)

/** Whether a repository runs the properties pack, as a situation. */
const packOf = <F extends string>(repository: Repository<F>): PackFeature =>
	repository.properties ? "a repository with the properties pack" : "a repository without it"

/** The situations a repository reaches: each file's, its overrides', and whether it runs the properties pack. */
export const featuresOf = (repository: Repository): ReadonlyArray<Feature> => [
	...Arr.flatMap(repository.files, (file) => file.features),
	...Arr.map(repository.overrides, ([, below]): Feature =>
		below ? "an override below error" : "an override at error"
	),
	packOf(repository)
]

/** The situations a repository of the runner grammar reaches: each file's, and whether it runs the properties pack. */
export const runnerFeaturesOf = (
	repository: Repository<RunnerFeature>
): ReadonlyArray<RunnerFeature> => [
	...Arr.flatMap(repository.files, (file) => file.features),
	packOf(repository)
]
