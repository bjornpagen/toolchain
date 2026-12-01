import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Array as Arr, Console, Effect, FileSystem, Option, Path, String as Str } from "effect"
import { Flag, Command } from "effect/cli"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as ts from "typescript/ast"
import { lineOf, type Parsed, openParser, textOf, unparenthesized } from "#codemod/syntax.ts"

/**
 * `node packages/testing/scripts/codemod/budgets.ts --repo <checkout> --report <file.tsv>`: rewrites every property
 * budget of a repository off `runs`, in place, in the checkout named. A budget is an object literal whose properties
 * are `runs` and `steered` and nothing else (property.ts Budget, as `budget:` states it or a constant holds it); its
 * `runs: N` becomes `floor: ⌈N / 4⌉`, the floor stream it ran (the runner's floor was a quarter of the runs, rounded
 * up), so every witness stays as it was and the rotating stream runs to its bound. A count the literal does not spell
 * as a number becomes `floor: Math.ceil(<count> / 4)`. It reads every TypeScript module `git ls-files` lists (a
 * submodule's files are its own repository's), writes each it changes, and lists every rewrite in the report, a TSV of
 * the module, the line, the top-level declaration that holds the budget, the runs it stated and the floor it keeps.
 * Format the modules it wrote with the repository's formatter afterwards.
 */

/** One budget rewritten: where it stands, what holds it, and the runs it stated beside the floor it keeps. */
type Rewrite = Readonly<{ line: number; owner: string; runs: string; floor: string }>

/** A property assignment's name, when it is an identifier. */
const nameOf = (property: ts.ObjectLiteralElementLike): Option.Option<string> =>
	ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)
		? Option.some(property.name.text)
		: Option.none()

/** The `runs` assignment of a budget literal: one whose properties are `runs` and `steered` alone. */
const runsOf = (literal: ts.ObjectLiteralExpression): Option.Option<ts.PropertyAssignment> => {
	const names = Arr.map(literal.properties, nameOf)
	if (
		names.length !== 2 ||
		!Arr.every(names, Option.isSome) ||
		!Arr.contains(Arr.getSomes(names), "runs") ||
		!Arr.contains(Arr.getSomes(names), "steered")
	) {
		return Option.none()
	}
	return Arr.findFirst(
		literal.properties,
		(property): property is ts.PropertyAssignment =>
			ts.isPropertyAssignment(property) &&
			ts.isIdentifier(property.name) &&
			property.name.text === "runs"
	)
}

/** The floor a budget's runs ran: ⌈N / 4⌉ for a numeral, `Math.ceil(<count> / 4)` for any other count. */
const floorOf = (runs: ts.Expression): string => {
	const count = unparenthesized(runs)
	if (ts.isNumericLiteral(count)) {
		return String(Math.ceil(Number(Str.replaceAll("_", "")(count.text)) / 4))
	}
	const text = textOf(count)
	return ts.isIdentifier(count) || ts.isPropertyAccessExpression(count)
		? `Math.ceil(${text} / 4)`
		: `Math.ceil((${text}) / 4)`
}

/** The top-level statement a node stands in, named by what it declares, or by its line. */
const ownerOf = (parsed: Parsed, node: ts.Node): string => {
	let at: ts.Node = node
	while (!ts.isSourceFile(at.parent)) {
		at = at.parent
	}
	if (ts.isVariableStatement(at)) {
		const declared = Arr.head(at.declarationList.declarations)
		if (Option.isSome(declared) && ts.isIdentifier(declared.value.name)) {
			return declared.value.name.text
		}
	}
	return `line ${lineOf(parsed, at)}`
}

/** A module's text with every budget rewritten off `runs`, and the rewrites, in order. */
const rewrittenOf = (
	parsed: Parsed
): Readonly<{ text: string; rewrites: ReadonlyArray<Rewrite> }> => {
	const found: Array<readonly [ts.PropertyAssignment, Rewrite]> = []
	const visit = (node: ts.Node): void => {
		if (ts.isObjectLiteralExpression(node)) {
			for (const runs of Option.toArray(runsOf(node))) {
				found.push([
					runs,
					{
						line: lineOf(parsed, runs),
						owner: ownerOf(parsed, node),
						runs: textOf(runs.initializer),
						floor: floorOf(runs.initializer)
					}
				])
			}
		}
		node.forEachChild(visit)
	}
	parsed.tree.forEachChild(visit)
	const text = Arr.reduceRight(found, parsed.text, (rewritten, [runs, rewrite]) => {
		const start = runs.getStart(parsed.tree)
		return `${Str.slice(0, start)(rewritten)}floor: ${rewrite.floor}${Str.slice(runs.end)(rewritten)}`
	})
	return { text, rewrites: Arr.map(found, ([, rewrite]) => rewrite) }
}

/** A field of the report's TSV: its tabs and line ends spaces. */
const field = (text: string): string => Str.replaceAll("\n", " ")(Str.replaceAll("\t", " ")(text))

const run = Effect.fn("codemod.budgets")(function* (input: {
	readonly repo: string
	readonly report: string
}) {
	const fs = yield* FileSystem.FileSystem
	const path = yield* Path.Path
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const repo = path.resolve(input.repo)
	const listed = yield* spawner.lines(
		ChildProcess.make("git", ["ls-files", "--", "*.ts", "*.tsx", "*.mts"], { cwd: repo })
	)
	const parser = yield* Effect.acquireRelease(
		Effect.sync(() => openParser(repo)),
		(opened) => Effect.sync(() => opened.close())
	)
	const rows = yield* Effect.forEach(Arr.filter(listed, Str.isNonEmpty), (file) =>
		Effect.gen(function* () {
			const text = yield* fs.readFileString(path.join(repo, file))
			if (!Str.includes("runs")(text)) {
				return []
			}
			const rewritten = rewrittenOf(parser.parse(file, text))
			if (Arr.isReadonlyArrayNonEmpty(rewritten.rewrites)) {
				yield* fs.writeFileString(path.join(repo, file), rewritten.text)
			}
			return Arr.map(rewritten.rewrites, (rewrite) =>
				Arr.join(
					Arr.map([file, String(rewrite.line), rewrite.owner, rewrite.runs, rewrite.floor], field),
					"\t"
				)
			)
		})
	)
	const lines = Arr.flatten(rows)
	yield* fs.writeFileString(
		path.resolve(input.report),
		`${Arr.join(["file\tline\towner\truns\tfloor", ...lines], "\n")}\n`
	)
	const modules = Arr.dedupe(Arr.map(lines, (line) => Arr.getUnsafe(Str.split(line, "\t"), 0)))
	yield* Console.log(
		`budgets: ${lines.length} budgets rewritten off runs in ${modules.length} modules; report ${path.resolve(input.report)}`
	)
}, Effect.scoped)

const budgets = Command.make(
	"budgets",
	{ repo: Flag.String("repo"), report: Flag.String("report") },
	run
)

NodeRuntime.runMain(
	Command.run(budgets, { version: "source" }).pipe(Effect.provide(NodeServices.layer))
)
