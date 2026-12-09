import { regex } from "arkregex"
import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Path,
	Result,
	Stream,
	String as Str
} from "effect"
import { ChildProcess } from "effect/process"
import { element, finite } from "#gen.ts"

/** A call the rewrite must leave: the module's lines that hold it, the line of its report among them, the lines of the
 * kills of it src/kills.ts states, and why. */
type Unsafe = Readonly<{
	situation: string
	lines: ReadonlyArray<string>
	reported: number
	kills: ReadonlyArray<string>
	why: string
}>

const UNSAFE: ReadonlyArray<Unsafe> & Readonly<{ 0: Unsafe }> = [
	{
		situation: "a receiver Option.none() widens to a union its pipe's this refuses",
		lines: [
			"type Point = readonly [number, number]",
			"",
			"export const firstOrOrigin = (points: ReadonlyArray<Point>): Point =>",
			"\tOption.getOrElse(",
			"\t\tOption.map(Arr.match(points, { onEmpty: () => Option.none(), onNonEmpty: Option.some }), (all) => all[0]),",
			"\t\t(): Point => [0, 0]",
			"\t)"
		],
		reported: 4,
		kills: [],
		why: "its pipe adds The 'this' context of type 'Option<never> | Option<readonly [Point, ...Point[]]>' is not assignable to method's 'this' of type 'Option<never>'."
	},
	{
		situation: "an empty array fixes the element type of a Ref.set its pipe's this refuses",
		lines: [
			"export const cleared = (faults: Ref.Ref<ReadonlyArray<string>>) => Effect.andThen(Ref.set(faults, []), Effect.void)"
		],
		reported: 1,
		kills: [],
		why: "its pipe adds The 'this' context of type 'Ref<readonly string[]>' is not assignable to method's 'this' of type 'Ref<never[]>'.; its pipe infers [: (faults: Ref<readonlystring[]>) => never, : never] where the nested calls inferred [: (faults: Ref<readonlystring[]>) => Effect<void,never,never>, : Effect<void,never,never>]"
	},
	{
		situation: "a service's implementation loses the contextual type of its parameter",
		lines: [
			'class Host extends Context.Service<Host, { readonly urlOf: (digest: string) => string }>()("Host") {}',
			"",
			'const origin = Effect.succeed("https://origin")',
			"",
			"export const hosted = Layer.effect(",
			"\tHost,",
			'\tEffect.map(origin, (at) => ({ urlOf: (digest) => at.concat("/", digest) }))',
			")"
		],
		reported: 5,
		kills: [],
		why: "its pipe adds Parameter 'digest' implicitly has an 'any' type."
	},
	{
		situation:
			"a kill another module of the checkout states finds its original nowhere once the call is piped",
		lines: [
			"export const quadrupled = (n: Option.Option<number>) => Option.getOrElse(Option.map(n, (x) => x * 4), () => 0)"
		],
		reported: 1,
		kills: [
			'\t{ file: "pkg/src/sites.ts", original: "(x) => x * 4", replacement: "(x) => x * 5", why: "quadrupling is quintupling" }'
		],
		why: 'its pipe disarms the kill "quadrupling is quintupling" that pkg/src/kills.ts states'
	}
]

/** What each case reaches: its unsafe call. */
export const UNSAFE_SITUATIONS = Arr.map(UNSAFE, (unsafe) => unsafe.situation)

/** Each unsafe call, once. */
export const unsafeCases = finite((source) => source.draw(element(UNSAFE)))

const IMPORTS = 'import { Array as Arr, Context, Effect, Layer, Option, Ref } from "effect"'

const moduleOf = (lines: ReadonlyArray<string>) => `${Arr.join(lines, "\n")}\n`

/** The safe calls after the unsafe one in its module, nested and as the rewrite writes them: the last two hold a `//`
 * in a template and in a regular expression, which open no comment. */
const SAFE: ReadonlyArray<string> = [
	"export const lengths = (named: Option.Option<ReadonlyArray<string>>) =>",
	"\tArr.map(Arr.fromIterable(Option.getOrElse(named, () => [])), (name) => name.length)",
	"",
	"export const doubled = (n: Option.Option<number>) => Option.getOrElse(Option.map(n, (x) => x * 2), () => 0)",
	"",
	`export const hostOf = (port: Option.Option<number>) => Option.getOrElse(Option.map(port, (p) => \`http://localhost:\${p}/write\`), () => "none")`,
	"",
	'export const unslashed = (path: Option.Option<string>) => Option.getOrElse(Option.map(path, (s) => s.replace(/\\/\\//g, "/")), () => "/")'
]

const SAFE_PIPED: ReadonlyArray<string> = [
	"export const lengths = (named: Option.Option<ReadonlyArray<string>>) =>",
	"\tnamed.pipe(Option.getOrElse(() => []), Arr.fromIterable, Arr.map(name => name.length))",
	"",
	"export const doubled = (n: Option.Option<number>) => n.pipe(Option.map(x => x * 2), Option.getOrElse(() => 0))",
	"",
	`export const hostOf = (port: Option.Option<number>) => port.pipe(Option.map(p => \`http://localhost:\${p}/write\`), Option.getOrElse(() => "none"))`,
	"",
	'export const unslashed = (path: Option.Option<string>) => path.pipe(Option.map(s => s.replace(/\\/\\//g, "/")), Option.getOrElse(() => "/"))'
]

/** The kills of src/sites.ts, in a module of the project's own: one doubled's pipe keeps armed, then the unsafe
 * call's. */
const killsModuleOf = (unsafe: Unsafe) =>
	moduleOf([
		"export const kills = [",
		'\t{ file: "pkg/src/sites.ts", original: "x * 2", replacement: "x * 3", why: "doubling is tripling" },',
		...unsafe.kills,
		"]"
	])

/** A test module of a checkout nested in the project's, at vendor: a kill of that checkout's own pkg/src/sites.ts,
 * whose original doubled's pipe would rewrite in the project's. */
const VENDORED_KILLS = moduleOf([
	"export const kills = [",
	'\t{ file: "pkg/src/sites.ts", original: "(x) => x * 2", replacement: "(x) => x * 0", why: "doubling is nothing" }',
	"]"
])

/** The module another language server reads: one safe call, nested and piped. */
const MORE: ReadonlyArray<string> = [
	'import { Option } from "effect"',
	"",
	"export const tripled = (n: Option.Option<number>) => Option.getOrElse(Option.map(n, (x) => x * 3), () => 0)"
]

const MORE_PIPED: ReadonlyArray<string> = [
	'import { Option } from "effect"',
	"",
	"export const tripled = (n: Option.Option<number>) => n.pipe(Option.map(x => x * 3), Option.getOrElse(() => 0))"
]

/** The project's tsconfig: strict, its modules under src, missedPipeableOpportunity reported at error. */
const TSCONFIG = `{
	"compilerOptions": {
		"target": "esnext",
		"module": "nodenext",
		"moduleResolution": "nodenext",
		"strict": true,
		"noEmit": true,
		"exactOptionalPropertyTypes": true,
		"skipLibCheck": true,
		"types": [],
		"plugins": [
			{
				"name": "@effect/language-service",
				"ignoreEffectErrorsInTscExitCode": false,
				"diagnosticSeverity": { "missedPipeableOpportunity": "error" }
			}
		]
	},
	"include": ["src"]
}
`

/**
 * A project, pkg, in a checkout in a scoped temporary directory, holding `unsafe` before the safe calls in src/sites.ts,
 * the kills of it in src/kills.ts and one more safe call in src/more.ts, its node_modules the testing package's own,
 * beside a checkout nested at vendor whose test module states a kill of its own: the project's root, the
 * Effect-patched tsc it checks with, and what the rewrite must leave of it (the left report, at its line, and each
 * module's text).
 */
export const projectWith = Effect.fn("projectWith")(function* (unsafe: Unsafe) {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "toolchain-pipe-style-test-" })
	yield* fs.writeFileString(path.join(checkout, ".git"), "")
	const root = path.join(checkout, "pkg")
	yield* fs.makeDirectory(root)
	const effect = yield* path.fromFileUrl(new URL(import.meta.resolve("effect/package.json")))
	const typescript = yield* path.fromFileUrl(
		new URL(import.meta.resolve("typescript/package.json"))
	)
	yield* fs.symlink(path.dirname(path.dirname(effect)), path.join(root, "node_modules"))
	yield* fs.writeFileString(path.join(root, "package.json"), `{"type":"module"}`)
	yield* fs.writeFileString(path.join(root, "tsconfig.json"), TSCONFIG)
	yield* fs.makeDirectory(path.join(root, "src"))
	const sites = path.join(root, "src", "sites.ts")
	const more = path.join(root, "src", "more.ts")
	yield* fs.writeFileString(sites, moduleOf([IMPORTS, "", ...unsafe.lines, "", ...SAFE]))
	yield* fs.writeFileString(more, moduleOf(MORE))
	yield* fs.writeFileString(path.join(root, "src", "kills.ts"), killsModuleOf(unsafe))
	yield* fs.makeDirectory(path.join(checkout, "vendor"))
	yield* fs.writeFileString(path.join(checkout, "vendor", ".git"), "")
	yield* fs.writeFileString(path.join(checkout, "vendor", "kills.test.ts"), VENDORED_KILLS)
	const line = unsafe.reported + 2
	return {
		root,
		tsc: path.join(path.dirname(typescript), "bin", "tsc"),
		left: [{ file: sites, line, why: unsafe.why }],
		line,
		texts: {
			[sites]: moduleOf([IMPORTS, "", ...unsafe.lines, "", ...SAFE_PIPED]),
			[more]: moduleOf(MORE_PIPED)
		}
	}
})

/** The line of a check's output that opens an error: its module, its line, and its position on it. */
const errorHead = regex("^(?<module>.+)\\((?<line>\\d+),\\d+\\): error TS\\d+: ")

/** The errors the check of the project at `root` with `tsc` reports: each one's module and line, and whether it is a
 * missedPipeableOpportunity report. */
export const errorsOf = Effect.fn("errorsOf")(function* (tsc: string, root: string) {
	const check = yield* ChildProcess.make(
		tsc,
		["--noEmit", "--pretty", "false", "-p", "tsconfig.json"],
		{
			cwd: root,
			stdin: "ignore"
		}
	)
	const output = yield* check.stdout.pipe(Stream.decodeText, Stream.mkString)
	yield* check.exitCode
	return Arr.filterMap(Str.split(output, "\n"), (error) =>
		Option.match(Option.fromNullishOr(errorHead.exec(error)), {
			onNone: () => Result.failVoid,
			onSome: (head) =>
				Result.succeed({
					module: head.groups.module,
					line: Number(head.groups.line),
					report: Str.endsWith("effect(missedPipeableOpportunity)")(error)
				})
		})
	)
}, Effect.scoped)
