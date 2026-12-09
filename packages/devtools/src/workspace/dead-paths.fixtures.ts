import {
	array,
	boolean,
	constant,
	element,
	type Gen,
	oneOf,
	weighted
} from "@bjornpagen/testing/gen"
import { Array as Arr, Option, Result, String as Str } from "effect"
import { STANDARD_GLOBS } from "#preset.ts"
import { deadPathFindings, LISTING_RULE, listedPathsOf } from "#workspace/dead-paths.ts"

/**
 * The repositories the dead-paths properties draw (dead-paths.test.ts), from a grammar of the gate's contract: a tree
 * of files, and the globs of its oxlint overrides and the files its side-effect-free
 * options list modules at, at the top of its configuration, in an override or both, each built from a file of the tree
 * (live) or from a path no file holds (dead), beside globs the gate cannot read and the preset's own globs; and what
 * the gate finds in one.
 */

/** What a statement of a repository is, as the dead-paths property names its situations. */
type Feature =
	| "a live glob"
	| "a dead glob"
	| "a live glob in a package's configuration"
	| "a root path in a package's configuration"
	| "an unreadable glob"
	| "a standard glob"
	| "a live listing"
	| "a dead listing"
	| "a dead listing in an override"
	| "a dead listing twice"
	| "an entry with further options"

/** The files of a tree: a few directories deep, names of a few letters, each with an extension. */
const segments = element(["src", "test", "lib", "a", "bb"] as const)

const names = element(["index", "main", "x", "reads", "a-b"] as const)

const extensions = element(["ts", "test.ts", "json"] as const)

const fileGen: Gen<string> = (source) =>
	Arr.join(
		[
			...source.draw(array(segments, { min: 0, max: 2 })),
			`${source.draw(names)}.${source.draw(extensions)}`
		],
		"/"
	)

/** How a live glob is built from its file, as the glob property names its situations. */
type Form =
	| "the file itself"
	| "its name under **"
	| "a directory above it"
	| "its extension anywhere"
	| "a star for its name"
	| "a ? for one character"
	| "a choice of names"

/** A glob built from a live file, and how. */
type Built = Readonly<{ glob: string; form: Form }>

/** A glob built from a live file: one that matches it, by every form the gate reads. */
const liveGlobOf =
	(file: string): Gen<Built> =>
	(source) => {
		const parts = Str.split("/")(file)
		const name = Arr.lastNonEmpty(parts)
		const directories = Arr.dropRight(parts, 1)
		const extension = Arr.lastNonEmpty(Str.split(".")(name))
		const beside = (last: string): string => Arr.join([...directories, last], "/")
		return source.draw(
			oneOf<Built>([
				constant({ glob: file, form: "the file itself" }),
				constant({ glob: `**/${name}`, form: "its name under **" }),
				constant(
					Arr.isReadonlyArrayNonEmpty(directories)
						? { glob: `${Arr.headNonEmpty(directories)}/**`, form: "a directory above it" }
						: { glob: `**/*.${extension}`, form: "its extension anywhere" }
				),
				constant({ glob: beside(`*.${extension}`), form: "a star for its name" }),
				constant({ glob: beside(`?${Str.slice(1)(name)}`), form: "a ? for one character" }),
				constant({ glob: beside(`{nothing,${name}}`), form: "a choice of names" })
			])
		)
	}

/** A file of a tree and a glob built from it. */
type Matched = Readonly<{ file: string; built: Built }>

/** A file, and a glob built from it. */
export const matched: Gen<Matched> = (source) => {
	const file = source.draw(fileGen)
	return { file, built: source.draw(liveGlobOf(file)) }
}

/** A path no file of the tree holds: beneath a directory no file is under. */
const DEAD_ROOT = "gone"

const deadGlobGen: Gen<string> = (source) =>
	source.draw(
		element([
			`${DEAD_ROOT}/**`,
			`${DEAD_ROOT}/${source.draw(names)}.ts`,
			`**/${DEAD_ROOT}.ts`,
			`**/*.${DEAD_ROOT}`,
			`{${DEAD_ROOT},${DEAD_ROOT}2}/**`
		])
	)

/** A path a listing names that no file of the tree is: beneath a directory no file is under, a file's directory, or
 * a file's path from somewhere other than the root. */
const deadListingGen =
	(files: Arr.NonEmptyReadonlyArray<string>): Gen<string> =>
	(source) => {
		const file = source.draw(element(files))
		const directories = Arr.dropRight(Str.split("/")(file), 1)
		return source.draw(
			element([
				`${DEAD_ROOT}/${source.draw(names)}.ts`,
				Arr.isReadonlyArrayNonEmpty(directories) ? Arr.join(directories, "/") : `${DEAD_ROOT}/x.ts`,
				`./${file}`
			])
		)
	}

/** Where an oxlint configuration sets side-effect-free's options: at its top, in an override, or in both. */
type Place = "top" | "override"

/** The oxlint configurations a glob may stand in: the root's, and a package's own, which reads its globs from its
 * directory, packages/a. */
const PACKAGE = "packages/a"

type Configuration = "oxlint.config.ts" | `${typeof PACKAGE}/oxlint.config.ts`

/** One statement of a repository about its files, the findings the contract gives it, and what it is. */
type Stated =
	| Readonly<{
			kind: "glob"
			configuration: Configuration
			glob: string
			findings: number
			feature: Feature
	  }>
	| Readonly<{
			kind: "listing"
			path: string
			places: ReadonlyArray<Place>
			findings: number
			feature: Feature
	  }>

const statedOf = (
	files: Arr.NonEmptyReadonlyArray<string>,
	packageFiles: Arr.NonEmptyReadonlyArray<string>
): Gen<Stated> =>
	weighted([
		[
			3,
			(source): Stated => ({
				kind: "glob",
				configuration: "oxlint.config.ts",
				glob: source.draw(liveGlobOf(source.draw(element(files)))).glob,
				findings: 0,
				feature: "a live glob"
			})
		],
		[
			2,
			(source): Stated => ({
				kind: "glob",
				configuration: "oxlint.config.ts",
				glob: source.draw(deadGlobGen),
				findings: 1,
				feature: "a dead glob"
			})
		],
		[
			2,
			(source): Stated => ({
				kind: "glob",
				configuration: `${PACKAGE}/oxlint.config.ts`,
				glob: source.draw(liveGlobOf(source.draw(element(packageFiles)))).glob,
				findings: 0,
				feature: "a live glob in a package's configuration"
			})
		],
		[
			1,
			(source): Stated => ({
				kind: "glob",
				configuration: `${PACKAGE}/oxlint.config.ts`,
				glob: `${PACKAGE}/${source.draw(element(packageFiles))}`,
				findings: 1,
				feature: "a root path in a package's configuration"
			})
		],
		[
			1,
			(source): Stated => ({
				kind: "glob",
				configuration: "oxlint.config.ts",
				glob: source.draw(
					element(["src/[ab].ts", "!src/**", `${source.draw(element(files))}[0]`] as const)
				),
				findings: 1,
				feature: "an unreadable glob"
			})
		],
		[
			1,
			(source): Stated => ({
				kind: "glob",
				configuration: "oxlint.config.ts",
				glob: source.draw(
					Option.liftPredicate(STANDARD_GLOBS, Arr.isReadonlyArrayNonEmpty).pipe(
						Option.getOrThrow,
						element
					)
				),
				findings: 0,
				feature: "a standard glob"
			})
		],
		[
			2,
			(source): Stated => ({
				kind: "listing",
				path: source.draw(element(files)),
				places: source.draw(
					element<ReadonlyArray<Place>>([["top"], ["override"], ["top", "override"]])
				),
				findings: 0,
				feature: "a live listing"
			})
		],
		[
			2,
			(source): Stated => ({
				kind: "listing",
				path: source.draw(deadListingGen(files)),
				places: ["top"],
				findings: 1,
				feature: "a dead listing"
			})
		],
		[
			1,
			(source): Stated => ({
				kind: "listing",
				path: source.draw(deadListingGen(files)),
				places: ["override"],
				findings: 1,
				feature: "a dead listing in an override"
			})
		],
		[
			1,
			(source): Stated => ({
				kind: "listing",
				path: source.draw(deadListingGen(files)),
				places: ["top", "override"],
				findings: 1,
				feature: "a dead listing twice"
			})
		]
	])

/** What a statement states: a glob or a listing's path, which the gate holds apart. */
const statedKey = (one: Stated): string =>
	one.kind === "glob" ? `glob ${one.configuration} ${one.glob}` : `${one.kind} ${one.path}`

/** A repository: the files of its tree, what it states about them, and whether side-effect-free's entries carry
 * options beside the first, which oxlint passes the rule and the rule does not read. */
type Repository = Readonly<{
	files: ReadonlyArray<string>
	stated: ReadonlyArray<Stated>
	furtherOptions: boolean
}>

export const repositories: Gen<Repository> = (source) => {
	const nonEmptyOf = (drawn: ReadonlyArray<string>) =>
		Option.getOrThrow(Option.liftPredicate(Arr.dedupe(drawn), Arr.isArrayNonEmpty))
	const own = nonEmptyOf(source.draw(array(fileGen, { min: 1, max: 6 })))
	const packageFiles = nonEmptyOf(source.draw(array(fileGen, { min: 1, max: 3 })))
	const files = nonEmptyOf([...own, ...Arr.map(packageFiles, (file) => `${PACKAGE}/${file}`)])
	const stated = source.draw(array(statedOf(files, packageFiles), { min: 1, max: 5 }))
	return {
		files,
		stated: Arr.dedupeWith(stated, (a, b) => statedKey(a) === statedKey(b)),
		furtherOptions: source.draw(boolean)
	}
}

/** What a repository is, as the dead-paths property names its situations: each statement's feature, and its entries'
 * further options. */
export const featuresOf = (repository: Repository): ReadonlyArray<Feature> => [
	...Arr.map(repository.stated, (one) => one.feature),
	...(repository.furtherOptions ? ["an entry with further options" as const] : [])
]

/** The rules of a scope of the configuration at `place`: side-effect-free at error with a module at each path listed
 * there, and further options when the repository's entries carry them, beside a rule that lists none. */
const rulesAt = (repository: Repository, place: Place): Readonly<Record<string, unknown>> => ({
	"eslint/no-console": "error",
	[LISTING_RULE]: [
		"error",
		{
			modules: Arr.filterMap(repository.stated, (one) =>
				one.kind === "listing" && Arr.contains(one.places, place)
					? Result.succeed({ file: one.path, specifiers: [], functions: [], constants: [] })
					: Result.failVoid
			)
		},
		...(repository.furtherOptions ? [{ modules: [] }] : [])
	]
})

/** The dead-paths findings the gate gives a repository. */
export const findingsOf = (repository: Repository): number =>
	deadPathFindings({
		root: "/repository",
		files: repository.files,
		lint: Arr.map(
			[
				"oxlint.config.ts",
				`${PACKAGE}/oxlint.config.ts`
			] as const satisfies ReadonlyArray<Configuration>,
			(configuration) => ({
				path: configuration,
				text: "",
				globs: Arr.filterMap(repository.stated, (one) =>
					one.kind === "glob" && one.configuration === configuration
						? Result.succeed(one.glob)
						: Result.failVoid
				),
				listed:
					configuration === "oxlint.config.ts"
						? listedPathsOf([rulesAt(repository, "top"), rulesAt(repository, "override")])
						: []
			})
		),
		standard: STANDARD_GLOBS
	}).length

/** The findings the contract gives a repository: each statement's own. */
export const expectedOf = (repository: Repository): number =>
	Arr.reduce(repository.stated, 0, (sum, one) => sum + one.findings)
