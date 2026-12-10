import { array, boolean, element, finite, type Gen, oneOf, weighted } from "@bjornpagen/testing/gen"
import { MODULE_RULES } from "@bjornpagen/testing/oxlint"
import { Array as Arr, Effect, Option, Order, Record, Result, String as Str } from "effect"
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
type Feature =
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
	| "an override in a package's configuration"
	| "a file the gates leave alone"
	| PackFeature

/** What a file or a repository of the runner grammar is, as orphanFindings names its situations. */
type RunnerFeature =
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

/** The finding a test module no runner runs draws: one at its first line. */
const ORPHAN: ReadonlyArray<Expected> = [{ line: 1, rule: "no-orphan-test-modules" }]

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
	findings: [{ line: 1, rule: "no-test-shards" }, ...ORPHAN],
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

/** Files the plant, shard and Vitest gates leave alone, and whether each is a test module, which no runner runs in a
 * repository of this grammar, since it states no runner config and its manifests' Vitest runs stand in packages/a<n>:
 * an orphan. */
const ALONE = nonEmpty<readonly [path: string, module: boolean]>([
	["patches/@scope__package@1.0.0-$.patch", false],
	["scripts/pg/patches/fix$.patch", false],
	[`${PLANTS_DIRECTORY}/notes$.md`, false],
	[`src/${PLANTS_DIRECTORY}$.ts`, false],
	["test/plant/x$.patch", false],
	["test/oracle$-v2.test.ts", true],
	["test/es2015$.test.ts", true],
	["test/oracle$-.test.ts", true],
	["src/vitest$.ts", false],
	["packages/a/vitest.setup$.ts", false],
	["packages/a/vitest-config$.ts", false]
])

const alone: Gen<File> = (source) => {
	const [path, module] = source.draw(element(ALONE))
	return {
		path,
		text: "",
		findings: module ? ORPHAN : [],
		malformed: false,
		features: ["a file the gates leave alone"]
	}
}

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

/** An oxlint override as oxlint resolves it: the files it holds and its rules, each at the level oxlint prints. */
type Override = Readonly<{
	files: ReadonlyArray<string>
	resolved: Readonly<Record<string, unknown>>
}>

/** The oxlint configurations an override may stand in, by their paths from the root: the root's, and a package's own
 * beside it, which the gate reads as it reads the root's. */
const LINT_CONFIGS = ["oxlint.config.ts", "packages/a/oxlint.config.ts"] as const

type LintConfigPath = (typeof LINT_CONFIGS)[number]

/** The rules the preset holds every test module to. */
const MODULE_RULE = Arr.headNonEmpty(nonEmpty(Record.keys({ ...MODULE_RULES })))

/** An override as oxlint's resolution prints it, and whether it holds a test module's shape below error: the preset's
 * own at error, alone and before options, one weakening it, alone and before options, one at warn, one of another
 * rule. */
const OVERRIDES = [
	[{ files: ["**/*.test.ts"], resolved: { [MODULE_RULE]: "deny" } }, false],
	[{ files: ["**/*.test.ts"], resolved: { [MODULE_RULE]: ["deny", {}] } }, false],
	[{ files: ["src/legacy/**"], resolved: { [MODULE_RULE]: "allow" } }, true],
	[{ files: ["src/legacy/**"], resolved: { [MODULE_RULE]: ["allow", {}] } }, true],
	[{ files: ["src/legacy/**"], resolved: { [MODULE_RULE]: "warn" } }, true],
	[{ files: ["src/**"], resolved: { "eslint/no-console": "allow" } }, false]
] as const satisfies ReadonlyArray<readonly [Override, boolean]>

/** An override of a repository's: the configuration it stands in, the override, and whether it holds a test module's
 * shape below error. */
type StatedOverride = readonly [config: LintConfigPath, override: Override, below: boolean]

/** An override drawn into one of the configurations. */
const statedOverrides: Gen<StatedOverride> = (source) => {
	const [override, below] = source.draw(element(OVERRIDES))
	return [source.draw(element(LINT_CONFIGS)), override, below]
}

/** A repository: its files, its oxlint overrides, and whether it runs the properties pack. */
type Repository<F extends string = Feature> = Readonly<{
	files: ReadonlyArray<File<F>>
	overrides: ReadonlyArray<StatedOverride>
	properties: boolean
}>

/** Files with each path's `$` its place among them, so no two share a path. */
const numbered = (drawn: ReadonlyArray<File>): ReadonlyArray<File> =>
	Arr.map(drawn, (file, at) => ({ ...file, path: Str.replaceAll("$", String(at))(file.path) }))

export const repositories: Gen<Repository> = (source) => ({
	files: numbered(source.draw(array(files, { min: 1, max: 6 }))),
	overrides: source.draw(array(statedOverrides, { min: 0, max: 2 })),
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
		(source) => ({ files: [], overrides: [source.draw(statedOverrides)], properties: true })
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

/** A placed file as the contract judges it: a test module no runner walks, or no test module, alone; else a finding
 * where the runner nearest above it (packages/a's for a module there, where one stands, else the root's) includes it
 * not, or where none stands above it, a repository that states no runner config among them. */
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
	if (!Arr.contains(RUN, name)) {
		return judged(
			[],
			[name === "h" ? "a test module under node_modules" : "a file that is no test module"]
		)
	}
	const underNested = Arr.contains(NESTED, name) && Option.isSome(nested)
	return Option.match(underNested ? nested : root, {
		onNone: () =>
			judged(ORPHAN, [
				"a test module under no runner",
				...(Option.isNone(nested) ? (["a repository with no runner config"] as const) : [])
			]),
		onSome: (config) => {
			const where: ReadonlyArray<RunnerFeature> = underNested
				? ["a test module under a nested runner"]
				: []
			return Arr.contains(config.matches, name)
				? judged([], [...where, "a test module its runner includes"])
				: judged(ORPHAN, [...where, "a test module its runner's include misses"])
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

/** What a file or a repository of the Vitest grammar is, as vitestFindings names its situations. */
type VitestFeature =
	| "a test module a Vitest run reaches"
	| "a test module no Vitest run reaches"
	| "a run at the repository's root"
	| "a run in a package"
	| "a run of Vitest's binary by a path or its entry"
	| "a run of Vitest's defaults"
	| "a configuration Vitest finds in its root"
	| "a configuration its script names"
	| "a configuration outside the run's root"
	| "a run narrowed by a filter"
	| "a command that starts no run"
	| "a run the gate cannot read"
	| "a configuration the gate cannot read"
	| "a configuration of the testing library"
	| PackFeature

/** The test modules the Vitest grammar places, by name: three under src/, one of them deeper and one a `.test.tsx`, one
 * at the root, two in packages/a, where a package's run stands, one in packages/b beside it, and one whose path names
 * the commands that start no run. */
const VITEST_PLACED = {
	a: "src/a.test.ts",
	b: "src/deep/b.test.ts",
	d: "d.test.ts",
	e: "src/e.test.tsx",
	f: "packages/a/src/f.test.ts",
	g: "packages/a/g.test.ts",
	h: "packages/b/h.test.ts",
	j: "bench/list.test.ts"
} as const

type VitestPlaced = keyof typeof VITEST_PLACED

/** A glob a Vitest configuration may state, and the placed modules it matches from its run's root, matched by hand. */
type VitestGlob = readonly [glob: string, matches: ReadonlyArray<VitestPlaced>]

/** The filters a run may be narrowed by: none, a directory's name, a name in another case, a path from the root, and a
 * directory's name ended by `/`. */
const FILTERS = ["", "src", "Deep", "./src", "a/"] as const

type Filter = (typeof FILTERS)[number]

/**
 * Where a Vitest run stands, and what it reaches from there, by hand: its root, its manifest and what it is; the globs
 * a configuration may state; the globs a lone repository's configuration states (loneVitestRepositories), three that
 * each reach apart and together less than Vitest's defaults; what Vitest's defaults reach; what each filter reaches,
 * as filterTestFiles matches one (lowercased, or the path it names from the root, within the module's path from the
 * root); a configuration a script names in another directory, as its argument and its path; and a configuration
 * outside the root, which Vitest finds not.
 */
type Place = Readonly<{
	root: string
	manifest: string
	feature: VitestFeature
	globs: Arr.NonEmptyReadonlyArray<VitestGlob>
	lone: Arr.NonEmptyReadonlyArray<VitestGlob>
	defaults: ReadonlyArray<VitestPlaced>
	filters: { readonly [F in Filter]: ReadonlyArray<VitestPlaced> }
	elsewhere: readonly [argument: string, path: string]
	outside: string
}>

const PLACES = nonEmpty<Place>([
	{
		root: "",
		manifest: "package.json",
		feature: "a run at the repository's root",
		globs: nonEmpty<VitestGlob>([
			["src/**/*.test.ts", ["a", "b"]],
			["**/*.test.ts", ["a", "b", "d", "f", "g", "h", "j"]],
			["*.test.ts", ["d"]],
			["**/*.test.tsx", ["e"]],
			["packages/a/**/*.test.ts", ["f", "g"]],
			["bench/*.test.ts", ["j"]],
			["lib/**/*.test.ts", []]
		]),
		lone: nonEmpty<VitestGlob>([
			["src/**/*.test.ts", ["a", "b"]],
			["*.test.ts", ["d"]],
			["bench/*.test.ts", ["j"]]
		]),
		defaults: ["a", "b", "d", "e", "f", "g", "h", "j"],
		filters: {
			"": ["a", "b", "d", "e", "f", "g", "h", "j"],
			src: ["a", "b", "e", "f"],
			Deep: ["b"],
			"./src": ["a", "b", "e", "f"],
			"a/": ["f", "g"]
		},
		elsewhere: ["test/vitest.config.ts", "test/vitest.config.ts"],
		outside: "packages/a/vitest.config.cts"
	},
	{
		root: "packages/a",
		manifest: "packages/a/package.json",
		feature: "a run in a package",
		globs: nonEmpty<VitestGlob>([
			["src/**/*.test.ts", ["f"]],
			["**/*.test.ts", ["f", "g"]],
			["*.test.ts", ["g"]],
			["**/*.test.tsx", []],
			["packages/a/**/*.test.ts", []],
			["lib/**/*.test.ts", []]
		]),
		lone: nonEmpty<VitestGlob>([
			["src/**/*.test.ts", ["f"]],
			["**/*.test.tsx", []],
			["lib/**/*.test.ts", []]
		]),
		defaults: ["f", "g"],
		filters: { "": ["f", "g"], src: ["f"], Deep: [], "./src": ["f"], "a/": [] },
		elsewhere: ["../../vitest.nested.config.ts", "vitest.nested.config.ts"],
		outside: "vitest.config.cts"
	}
])

/** What a run that takes a configuration reaches: the matches of the globs it states, those less the module under a
 * deep/ directory where it excludes them, or Vitest's defaults; or nothing the gate reads, which fails the gate. */
type ShapeReach = "globs" | "excluded" | "defaults" | "unreadable"

/** A Vitest configuration's shape: its text over the globs drawn, the line of the first mark that makes a Vite
 * configuration of it Vitest's, none where nothing does, what a run that takes it reaches, and whether it is the
 * testing library's. */
type Shape = Readonly<{
	text: (globs: ReadonlyArray<string>) => string
	mark: Option.Option<number>
	reach: ShapeReach
	library: boolean
}>

/** Configurations the gate cannot read as Vitest does, each with its first mark's line: an include that is a call, a
 * test block with projects, a root at its top, a test directory, a builder of no name the gate knows, a conditional, a
 * glob beyond `*` and `**`, a spread of an imported configuration, a `configDefaults` imported from no module of
 * Vitest's, from the runner's entry, by a type-only import and by a type-only specifier, a small-stack glob the runner's grammar refuses, no default export, and a function of two returns. */
const UNREADABLE_VITEST = nonEmpty<readonly [text: string, mark: Option.Option<number>]>([
	["export default defineConfig({ test: { include: globs() } })", Option.some(1)],
	['export default defineConfig({ test: { projects: ["packages/*"] } })', Option.some(1)],
	[
		'export default defineConfig({ root: "src", test: { include: ["**/*.test.ts"] } })',
		Option.some(1)
	],
	[
		'export default defineConfig({ test: { dir: "src", include: ["**/*.test.ts"] } })',
		Option.some(1)
	],
	['export default wrap({ test: { include: ["**/*.test.ts"] } })', Option.some(1)],
	[
		'export default process.env.CI ? { test: { include: ["src/**/*.test.ts"] } } : {}',
		Option.some(1)
	],
	[
		'export default defineConfig({ test: { include: ["src/**/*.test.{ts,tsx}"] } })',
		Option.some(1)
	],
	[
		'import { shared } from "./shared.ts"\nexport default defineConfig({ ...shared })',
		Option.none()
	],
	[
		'import { configDefaults } from "./defaults.ts"\nexport default defineConfig({ test: { exclude: [...configDefaults.exclude] } })',
		Option.some(2)
	],
	[
		'import { configDefaults } from "vitest"\nexport default defineConfig({ test: { exclude: [...configDefaults.exclude] } })',
		Option.some(1)
	],
	[
		'import type { configDefaults } from "vitest/config"\nexport default defineConfig({ test: { exclude: [...configDefaults.exclude] } })',
		Option.some(1)
	],
	[
		'import { type configDefaults } from "vitest/config"\nexport default defineConfig({ test: { exclude: [...configDefaults.exclude] } })',
		Option.some(1)
	],
	[
		'export default defineTestConfig({ include: ["src/**/*.test.ts"], smallStack: ["!src/a.test.ts"] })',
		Option.none()
	],
	["export const config = defineConfig({ test: {} })", Option.none()],
	[
		'export default defineConfig(() => {\n\tif (process.env.CI) {\n\t\treturn { test: { include: ["src/**/*.test.ts"] } }\n\t}\n\treturn { test: {} }\n})',
		Option.some(3)
	]
])

/** A configuration of an include in its test block, which reaches its globs' matches: the shape every lone repository
 * but one of a shape varied states. */
const INCLUDED: Shape = {
	text: (globs) =>
		`import { defineConfig } from "vitest/config"\nexport default defineConfig({ test: { include: [${quoted(globs)}] } })`,
	mark: Option.some(1),
	reach: "globs",
	library: false
}

/** The shapes a Vitest configuration takes: its include in its test block (INCLUDED), beside an exclude, beside an
 * exclude that spreads Vitest's default one (`configDefaults.exclude`), in a declared test block, none, Vitest's
 * default include spread from its `configDefaults` imported under another name, the testing library's lists, a Vite
 * configuration with no test block, a test block stated over a spread one, and a function's return; and every
 * configuration the gate cannot read. */
const SHAPES = nonEmpty<Shape>([
	INCLUDED,
	{
		text: (globs) =>
			`import { defineConfig } from "vite"\nexport default defineConfig({\n\tplugins: [],\n\ttest: {\n\t\tinclude: [${quoted(globs)}],\n\t\texclude: ["**/deep/**"]\n\t}\n})`,
		mark: Option.some(4),
		reach: "excluded",
		library: false
	},
	{
		text: (globs) =>
			`import { configDefaults, defineConfig } from "vitest/config"\nexport default defineConfig({\n\ttest: {\n\t\tinclude: [${quoted(globs)}],\n\t\texclude: [...configDefaults.exclude, "**/deep/**"]\n\t}\n})`,
		mark: Option.some(1),
		reach: "excluded",
		library: false
	},
	{
		text: (globs) =>
			`const test = { include: [${quoted(globs)}] }\nexport default defineConfig({ test })`,
		mark: Option.some(2),
		reach: "globs",
		library: false
	},
	{
		text: () => "export default defineConfig({ test: { globals: true } })",
		mark: Option.some(1),
		reach: "defaults",
		library: false
	},
	{
		text: () =>
			'import { configDefaults as vitestDefaults, defineConfig } from "vitest/config"\nexport default defineConfig({ test: { include: [...vitestDefaults.include] } })',
		mark: Option.some(1),
		reach: "defaults",
		library: false
	},
	{
		text: (globs) =>
			`import { defineTestConfig } from "@bjornpagen/testing/vitest/config"\nexport default defineTestConfig({\n\tinclude: [${quoted(Arr.take(globs, 1))}],\n\tguided: [${quoted(Arr.take(Arr.drop(globs, 1), 1))}],\n\tsmallStack: [${quoted(Arr.drop(globs, 2))}]\n})`,
		mark: Option.none(),
		reach: "globs",
		library: true
	},
	{
		text: () => 'import { defineConfig } from "vite"\nexport default defineConfig({ plugins: [] })',
		mark: Option.none(),
		reach: "defaults",
		library: false
	},
	{
		text: (globs) =>
			`import { defineConfig } from "vitest/config"\nconst shared = { test: { include: ["lib/**/*.test.ts"] } }\nexport default defineConfig({ ...shared, test: { include: [${quoted(globs)}] } })`,
		mark: Option.some(1),
		reach: "globs",
		library: false
	},
	{
		text: (globs) =>
			`export default defineConfig(() => {\n\treturn { test: { include: [${quoted(globs)}] } }\n})`,
		mark: Option.some(2),
		reach: "globs",
		library: false
	},
	...Arr.map(UNREADABLE_VITEST, ([text, mark]): Shape => ({
		text: () => text,
		mark,
		reach: "unreadable",
		library: false
	}))
])

/** A Vite configuration that is no Vitest's, beside Vitest's own in a run's root. */
const VITE_ONLY =
	'import { defineConfig } from "vite"\nexport default defineConfig({ plugins: [] })'

/** A configuration outside a run's root, whose include matches none of the placed modules. */
const OUTSIDE = 'export default defineConfig({ test: { include: ["lib/**/*.test.ts"] } })'

/** A configuration file the grammar writes: its path from the repository's root, its text, the line of its first mark
 * where it is a Vite configuration Vitest's, and whether it is the configuration a run takes. */
type ConfigFile = Readonly<{
	path: string
	text: string
	mark: Option.Option<number>
	taken: boolean
}>

/** How a run's configuration stands: its files, the path its script's `--config` names, if any, and what it is. */
type Layout = Readonly<{
	files: ReadonlyArray<ConfigFile>
	argument: Option.Option<string>
	features: ReadonlyArray<VitestFeature>
}>

/** The names Vitest looks for a configuration by in its root that the grammar writes: its own, by two extensions, and
 * Vite's. */
const FOUND_NAMES = ["vitest.config.ts", "vitest.config.mts", "vite.config.ts"] as const

/** A file of a place's root, by its name. */
const inRootOf = (place: Place, name: string): string =>
	place.root === "" ? name : `${place.root}/${name}`

/** A run's configuration standing nowhere: a run of Vitest's defaults. */
const DEFAULTS_LAYOUT: Layout = {
	files: [],
	argument: Option.none(),
	features: ["a run of Vitest's defaults"]
}

/** No configuration for a script whose run the gate cannot read, which takes none. */
const NO_LAYOUT: Layout = { files: [], argument: Option.none(), features: [] }

/** A configuration of the text and mark given that Vitest finds in a place's root by the name given. */
const foundLayout = (
	place: Place,
	name: string,
	text: string,
	mark: Option.Option<number>
): Layout => ({
	files: [{ path: inRootOf(place, name), text, mark, taken: true }],
	argument: Option.none(),
	features: ["a configuration Vitest finds in its root"]
})

/** Each way a run's configuration stands, over a place, the drawn configuration's text and mark: none
 * (DEFAULTS_LAYOUT); one Vitest finds in its root by each name it looks for (foundLayout); Vitest's own before a Vite
 * configuration of no test block beside it; one its script names, in its root or in another directory; and one
 * outside its root, which Vitest finds not. */
const layoutGen = (place: Place, text: string, mark: Option.Option<number>): Gen<Layout> => {
	const drawn = (path: string): ConfigFile => ({ path, text, mark, taken: true })
	return oneOf<Layout>([
		() => DEFAULTS_LAYOUT,
		(source) => foundLayout(place, source.draw(element(FOUND_NAMES)), text, mark),
		() => ({
			files: [
				drawn(inRootOf(place, "vitest.config.ts")),
				{
					path: inRootOf(place, "vite.config.ts"),
					text: VITE_ONLY,
					mark: Option.none(),
					taken: false
				}
			],
			argument: Option.none(),
			features: ["a configuration Vitest finds in its root"]
		}),
		() => ({
			files: [drawn(inRootOf(place, "vitest.unit.config.ts"))],
			argument: Option.some("vitest.unit.config.ts"),
			features: ["a configuration its script names"]
		}),
		() => ({
			files: [drawn(place.elsewhere[1])],
			argument: Option.some(place.elsewhere[0]),
			features: ["a configuration its script names"]
		}),
		() => ({
			files: [{ path: place.outside, text: OUTSIDE, mark: Option.some(1), taken: false }],
			argument: Option.none(),
			features: ["a configuration outside the run's root"]
		})
	])
}

/** The words a script writes before its Vitest command: none, an environment variable, pnpm's exec, and commands before
 * it, one of them a flag that moves no directory and two of them Vitest's commands that start no run. */
const PREFIXES = [
	"",
	"TMPDIR=$PWD/w ",
	"pnpm exec ",
	"mkdir -p w && ",
	"rm -r w && ",
	"vitest bench --run && ",
	"vitest list; ",
	"vitest list | tee w && "
] as const

/** Vitest's binary as a script runs it: by its name, by a path to it, and its entry module handed to node, and whether
 * it is no bare name. */
const BINS = [
	["vitest", false],
	["node_modules/.bin/vitest", true],
	["node node_modules/vitest/vitest.mjs", true]
] as const

/** How a script's `--config` names a file: after a space, after `=`, and by `-c`. */
const CONFIG_ARGUMENTS = [
	(path: string) => `--config ${path} `,
	(path: string) => `--config=${path} `,
	(path: string) => `-c ${path} `
] as const

/** The flags a run's command writes that the gate skips: none, and a reporter's. */
const FLAGS = ["", "--reporter=dot "] as const

/** The commands a run's command names: `run`, `watch`, and none. */
const SUBS = ["run ", "watch ", ""] as const

/** A Vitest command that starts no run: a benchmark's, a listing's, and a flag's that merges reports or clears the
 * cache, one in kebab-case. */
const NO_RUN = ["bench --run", "list", "--clearCache", "--merge-reports"] as const

/** Vitest commands a script may hold that the gate cannot read, which fail it on their manifest: a flag that places what
 * the run reaches elsewhere, one in kebab-case; a configuration that is no file of the repository, or none; and a root
 * moved by a command before or by a package manager's flag. */
const REFUSED = nonEmpty([
	"vitest run --project parallel",
	"vitest run --root src",
	"vitest run -r src",
	"vitest run --shard=1/2",
	"vitest run --dir src",
	"vitest run --exclude src",
	"vitest run --changed",
	"vitest run --last-failed",
	"vitest run --typecheck.only",
	"vitest --standalone",
	"vitest run --config missing.config.ts",
	"vitest run --config",
	"cd w && vitest run",
	"pushd w; vitest run",
	"pnpm -C w exec vitest run",
	"pnpm --dir w exec vitest run",
	"pnpm -r exec vitest run",
	"pnpm --filter=a exec vitest run",
	"npm --prefix w exec vitest run",
	"yarn --cwd w vitest run"
])

/** What a Vitest command runs: a command that starts no run, or a run of `run`, `watch` or no command, narrowed by its
 * filter. */
type Runs =
	| Readonly<{ kind: "none"; command: (typeof NO_RUN)[number] }>
	| Readonly<{ kind: "run"; sub: (typeof SUBS)[number]; filter: Filter }>

/** A Vitest command's parts as a script writes them: the words before it, Vitest's binary, how its `--config` names
 * the configuration its layout's script names, a flag the gate skips, and what it runs. */
type CommandParts = Readonly<{
	prefix: (typeof PREFIXES)[number]
	bin: (typeof BINS)[number]
	spelling: (typeof CONFIG_ARGUMENTS)[number]
	flag: (typeof FLAGS)[number]
	runs: Runs
}>

/** What a run reaches: the modules its configuration reaches from its root, narrowed by its filter, none where it
 * starts no run; or the file the gate fails on, the configuration it takes or its manifest. */
type Ran =
	| Readonly<{ kind: "reaches"; reached: ReadonlyArray<VitestPlaced> }>
	| Readonly<{ kind: "fails"; on: string }>

/** A test command a manifest's script runs: its text, what it reaches, and what it is. */
type VitestCommand = Readonly<{ command: string; ran: Ran; features: ReadonlyArray<VitestFeature> }>

/** What a readable configuration's shape reaches from a place, over the globs it states. */
const shapeReachOf = (
	place: Place,
	shape: Shape,
	globs: ReadonlyArray<VitestGlob>
): ReadonlyArray<VitestPlaced> => {
	const matched = Arr.dedupe(Arr.flatMap(globs, ([, matches]) => matches))
	switch (shape.reach) {
		case "globs":
			return matched
		case "excluded":
			return Arr.filter(matched, (name) => name !== "b")
		case "defaults":
			return place.defaults
		case "unreadable":
			return []
	}
}

/** A configuration's text, of its shape over the globs it states. */
const textOf = (shape: Shape, globs: ReadonlyArray<VitestGlob>): string =>
	shape.text(Arr.map(globs, ([glob]) => glob))

/** A test command over a place, a configuration's shape and the globs it states, as its layout places it, of the parts
 * given: one that starts no run, reaching nothing; or a run, reaching what its configuration reaches (shapeReachOf),
 * Vitest's defaults where it takes none, narrowed by its filter, or failing on the configuration it takes where the
 * gate cannot read it. */
const vitestCommandOf = (
	place: Place,
	shape: Shape,
	globs: ReadonlyArray<VitestGlob>,
	layout: Layout,
	parts: CommandParts
): VitestCommand => {
	const [bin, pathed] = parts.bin
	const argument = Option.match(layout.argument, { onNone: () => "", onSome: parts.spelling })
	const binned: ReadonlyArray<VitestFeature> = pathed
		? ["a run of Vitest's binary by a path or its entry"]
		: []
	const runs = parts.runs
	if (runs.kind === "none") {
		return {
			command: `${parts.prefix}${bin} ${runs.command} ${parts.flag}${argument}`,
			ran: { kind: "reaches", reached: [] },
			features: [...binned, "a command that starts no run"]
		}
	}
	const taken = Arr.findFirst(layout.files, (file) => file.taken)
	const failing = Option.filter(taken, () => shape.reach === "unreadable")
	return {
		command: `${parts.prefix}${bin} ${runs.sub}${parts.flag}${argument}${runs.filter}`,
		ran: Option.match(failing, {
			onSome: (file): Ran => ({ kind: "fails", on: file.path }),
			onNone: (): Ran => ({
				kind: "reaches",
				reached: taken.pipe(
					Option.match({
						onNone: () => place.defaults,
						onSome: () => shapeReachOf(place, shape, globs)
					}),
					Arr.intersection(place.filters[runs.filter])
				)
			})
		}),
		features: [
			...binned,
			...(runs.filter === "" ? [] : (["a run narrowed by a filter"] as const)),
			...(Option.isSome(failing) ? (["a configuration the gate cannot read"] as const) : []),
			...(Option.isSome(taken) && shape.library
				? (["a configuration of the testing library"] as const)
				: [])
		]
	}
}

/** How a command's `--config` names its layout's configuration: drawn of each spelling where its script names one,
 * the first where it names none, which the command writes not. */
const spellingGen =
	(layout: Layout): Gen<(typeof CONFIG_ARGUMENTS)[number]> =>
	(source) =>
		Option.match(layout.argument, {
			onNone: () => CONFIG_ARGUMENTS[0],
			onSome: () => source.draw(element(CONFIG_ARGUMENTS))
		})

/** What a drawn command runs: one in six a command that starts no run, else a run of each command and filter. */
const runsGen: Gen<Runs> = weighted<Runs>([
	[1, (source) => ({ kind: "none", command: source.draw(element(NO_RUN)) })],
	[
		5,
		(source) => ({
			kind: "run",
			sub: source.draw(element(SUBS)),
			filter: source.draw(element(FILTERS))
		})
	]
])

/** A test command over a place, a configuration's shape and the globs it states, as its layout places it, of every
 * prefix, binary, `--config` spelling, flag and what it runs (vitestCommandOf). */
const vitestCommandGen =
	(
		place: Place,
		shape: Shape,
		globs: ReadonlyArray<VitestGlob>,
		layout: Layout
	): Gen<VitestCommand> =>
	(source) =>
		vitestCommandOf(place, shape, globs, layout, {
			prefix: source.draw(element(PREFIXES)),
			bin: source.draw(element(BINS)),
			spelling: source.draw(spellingGen(layout)),
			flag: source.draw(element(FLAGS)),
			runs: source.draw(runsGen)
		})

/** A command of a place's manifest the gate cannot read (REFUSED), which fails it on the manifest. */
const refusedOf = (place: Place, command: string): VitestCommand => ({
	command,
	ran: { kind: "fails", on: place.manifest },
	features: ["a run the gate cannot read"]
})

/** A Vite configuration's name. */
const isViteName = (path: string): boolean =>
	Str.startsWith("vite.config.")(Arr.lastNonEmpty(Str.split("/")(path)))

/** A repository of one Vitest run a manifest's test script starts, at a place, of a layout and a command: the manifest
 * whose test script holds the command, beside every configuration its layout writes and every placed module, each a
 * finding where the run reaches it not, and each configuration a no-vitest-config finding at its first mark, by its
 * name or its syntax; whether it runs the properties pack. */
const vitestRepositoryOf = (
	place: Place,
	layout: Layout,
	drawn: VitestCommand,
	properties: boolean
): Repository<VitestFeature> => {
	const failsOn = (path: string): boolean => drawn.ran.kind === "fails" && drawn.ran.on === path
	const reached = drawn.ran.kind === "reaches" ? drawn.ran.reached : []
	return {
		files: [
			{
				path: place.manifest,
				text: `{\n\t"name": "a",\n\t"scripts": {\n\t\t"test": "${drawn.command}"\n\t}\n}`,
				findings: [],
				malformed: failsOn(place.manifest),
				features: [place.feature, ...layout.features, ...drawn.features]
			},
			...Arr.map(layout.files, (file): File<VitestFeature> => ({
				path: file.path,
				text: file.text,
				findings: isViteName(file.path)
					? file.mark.pipe(
							Option.toArray,
							Arr.map((line) => ({ line, rule: "no-vitest-config" }))
						)
					: [{ line: 1, rule: "no-vitest-config" }],
				malformed: failsOn(file.path),
				features: []
			})),
			...Arr.map(Record.keys(VITEST_PLACED), (name): File<VitestFeature> => {
				const hit = Arr.contains(reached, name)
				return {
					path: VITEST_PLACED[name],
					text: "",
					findings: hit ? [] : ORPHAN,
					malformed: false,
					features: [
						hit ? "a test module a Vitest run reaches" : "a test module no Vitest run reaches"
					]
				}
			})
		],
		overrides: [],
		properties
	}
}

/** A repository of one Vitest run a manifest's test script starts (vitestRepositoryOf): at the root or in packages/a;
 * its configuration drawn of every shape, standing where Vitest finds it, where its script names it, or nowhere it
 * looks; its command drawn by vitestCommandGen, or one the gate cannot read (REFUSED); whether it runs the properties
 * pack. */
export const vitestRepositories: Gen<Repository<VitestFeature>> = (source) => {
	const place = source.draw(element(PLACES))
	const shape = source.draw(element(SHAPES))
	const globs = source.draw(array(element(place.globs), { min: 1, max: 3 }))
	const refused = source.draw(
		weighted<boolean>([
			[1, () => true],
			[8, () => false]
		])
	)
	const layout = refused
		? NO_LAYOUT
		: source.draw(layoutGen(place, textOf(shape, globs), shape.mark))
	const drawn = refused
		? refusedOf(place, source.draw(element(REFUSED)))
		: source.draw(vitestCommandGen(place, shape, globs, layout))
	return vitestRepositoryOf(place, layout, drawn, source.draw(boolean))
}

/** The command a lone repository's script holds where no part of its command varies: `vitest run` by Vitest's name, of
 * no prefix, flag or filter, its `--config` spelled after a space. */
const BASE_PARTS: CommandParts = {
	prefix: "",
	bin: BINS[0],
	spelling: CONFIG_ARGUMENTS[0],
	flag: "",
	runs: { kind: "run", sub: "run ", filter: "" }
}

/** Each command of one part varied from BASE_PARTS: of every prefix, binary and flag, `run`, `watch` or no command,
 * every filter, and every command that starts no run. */
const lonePartsGen = oneOf<CommandParts>([
	(source) => ({ ...BASE_PARTS, prefix: source.draw(element(PREFIXES)) }),
	(source) => ({ ...BASE_PARTS, bin: source.draw(element(BINS)) }),
	(source) => ({ ...BASE_PARTS, flag: source.draw(element(FLAGS)) }),
	(source) => ({
		...BASE_PARTS,
		runs: { kind: "run", sub: source.draw(element(SUBS)), filter: "" }
	}),
	(source) => ({
		...BASE_PARTS,
		runs: { kind: "run", sub: "run ", filter: source.draw(element(FILTERS)) }
	}),
	(source) => ({ ...BASE_PARTS, runs: { kind: "none", command: source.draw(element(NO_RUN)) } })
])

/**
 * Each Vitest repository of one part varied alone, at each place, in a repository that runs the properties pack, its
 * configuration's globs the place's lone ones, so every case is a witness of every kill: each command of one part
 * varied (lonePartsGen), its configuration an include in its test block (INCLUDED) Vitest finds as vitest.config.ts in
 * its root, or none; each command the gate cannot read (REFUSED); each shape, found so, under `vitest run`; and each
 * layout of INCLUDED, by each spelling of the `--config` its script states, under `vitest run`.
 */
export const loneVitestRepositories = finite<Repository<VitestFeature>>((source) => {
	const place = source.draw(element(PLACES))
	const found = (shape: Shape): Layout =>
		foundLayout(place, "vitest.config.ts", textOf(shape, place.lone), shape.mark)
	const ran = (shape: Shape, layout: Layout, parts: CommandParts): Repository<VitestFeature> =>
		vitestRepositoryOf(
			place,
			layout,
			vitestCommandOf(place, shape, place.lone, layout, parts),
			true
		)
	return source.draw(
		oneOf<Repository<VitestFeature>>([
			(inner) =>
				ran(
					INCLUDED,
					inner.draw(element([found(INCLUDED), DEFAULTS_LAYOUT])),
					inner.draw(lonePartsGen)
				),
			(inner) =>
				vitestRepositoryOf(place, NO_LAYOUT, refusedOf(place, inner.draw(element(REFUSED))), true),
			(inner) => {
				const shape = inner.draw(element(SHAPES))
				return ran(shape, found(shape), BASE_PARTS)
			},
			(inner) => {
				const layout = inner.draw(layoutGen(place, textOf(INCLUDED, place.lone), INCLUDED.mark))
				return ran(INCLUDED, layout, { ...BASE_PARTS, spelling: inner.draw(spellingGen(layout)) })
			}
		])
	)
})

/** The repository's root, a directory that exists, where the gate's compiler session starts. */
const ROOT = import.meta.dirname

/** What the gate makes of a repository: the findings, each its path, line and rule, in order; or the file it fails on. */
type Outcome = Result.Result<ReadonlyArray<string>, string>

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
				onSuccess: ({ read, runs }) =>
					Result.succeed(
						Arr.sort(
							Arr.map(
								testSystemFindings(
									{
										root: ROOT,
										files: paths,
										read,
										runs,
										lint: Arr.map(LINT_CONFIGS, (config) => ({
											file: `${ROOT}/${config}`,
											overrides: Arr.filterMap(repository.overrides, ([at, override]) =>
												at === config ? Result.succeed(override) : Result.failVoid
											)
										}))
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
									([config, , below]): Result.Result<readonly [string, Expected], void> =>
										below
											? Result.succeed([config, { line: 1, rule: "no-vitest-config" }])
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
	...Arr.flatMap(repository.overrides, ([config, , below]): ReadonlyArray<Feature> => [
		below ? "an override below error" : "an override at error",
		...(config === "oxlint.config.ts" ? [] : ["an override in a package's configuration" as const])
	]),
	packOf(repository)
]

/** The situations a repository of the runner or the Vitest grammar reaches: each file's, and whether it runs the
 * properties pack. */
export const fileFeaturesOf = <F extends string>(
	repository: Repository<F>
): ReadonlyArray<F | PackFeature> => [
	...Arr.flatMap(repository.files, (file) => file.features),
	packOf(repository)
]
