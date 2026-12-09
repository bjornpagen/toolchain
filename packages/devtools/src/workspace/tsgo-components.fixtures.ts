import { constant, element, type Gen, option, subset, weighted } from "@bjornpagen/testing/gen"
import { Array as Arr, Option, Order } from "effect"
import {
	type Components,
	type InstalledComponent,
	tsgoComponentFindings
} from "#workspace/tsgo-components.ts"

/**
 * The installs the components-law property draws (tsgo-components.test.ts): an @effect/tsgo whose table ships some of a
 * pool of versions of each of three components, or names a component not at all, and a repository that installs each
 * component at one of its pool's versions or not at all; and @effect/tsgo 0.74.1, whose table ships tsrs2, tsrs4 and
 * tsrs5, over the toolchain's tsrs3, the case the law was made for (INV8, 2026-12-01).
 */

/** Each component's pool of versions, a table shipping some of them and an install picking one. */
const POOLS = [
	{ name: "typescript", versions: ["7.0.2", "7.1.0-beta", "7.1.0-dev.20261118.1"] },
	{ name: "tsrs", versions: ["7.1.0-beta.tsrs2", "7.1.0-beta.tsrs3", "7.1.0-beta.tsrs4"] },
	{ name: "oxlint", versions: ["1.93.0", "1.94.0", "1.95.0"] }
] as const

/** The table of the draw and its file. */
const TABLE = "/repository/node_modules/@effect/tsgo-linux-arm64/lib/upstream.json"

/** The manifest a component is installed by. */
const manifestOf = (name: string): string => `/repository/node_modules/${name}/package.json`

/** What one component of a draw is: the versions the table ships of it, none where it names it not, and the install. */
type Drawn = Readonly<{
	name: string
	shipped: Option.Option<ReadonlyArray<string>>
	installed: Option.Option<string>
}>

/** An install the property judges: its tsgo's version and each component as drawn. */
type Install = Readonly<{ tsgo: string; components: ReadonlyArray<Drawn> }>

/** A component of a pool: shipped or not, installed or not, from its versions. */
const drawnOf =
	(pool: (typeof POOLS)[number]): Gen<Drawn> =>
	(source) => ({
		name: pool.name,
		shipped: option(subset(pool.versions, { min: 1, max: pool.versions.length }))(source),
		installed: option(element(pool.versions))(source)
	})

/** @effect/tsgo 0.74.1 over the toolchain's install: tsrs3, which it no longer ships. */
const AT_0_74_1: Install = {
	tsgo: "0.74.1",
	components: [
		{
			name: "tsrs",
			shipped: Option.some(["7.1.0-beta.tsrs2", "7.1.0-beta.tsrs4", "7.1.0-beta.tsrs5"]),
			installed: Option.some("7.1.0-beta.tsrs3")
		},
		{ name: "typescript", shipped: Option.none(), installed: Option.some("7.1.0-beta") }
	]
}

/** The drawn installs, and the 0.74.1 one. */
export const installs = weighted<Install>([
	[1, constant(AT_0_74_1)],
	[
		8,
		(source) => ({
			tsgo: "0.73.2",
			components: Arr.map(POOLS, (pool) => drawnOf(pool)(source))
		})
	]
])

/** The components the law reads of an install. */
const componentsOf = (install: Install): Components => ({
	tsgo: install.tsgo,
	table: TABLE,
	supported: new Map(
		Arr.flatMap(install.components, (component) =>
			Option.match(component.shipped, {
				onNone: () => [],
				onSome: (shipped) => [[component.name, shipped] as const]
			})
		)
	),
	installed: Arr.flatMap(install.components, (component): ReadonlyArray<InstalledComponent> =>
		Option.match(component.installed, {
			onNone: () => [],
			onSome: (version) => [{ name: component.name, version, file: manifestOf(component.name) }]
		})
	)
})

/**
 * Where the law must report, by the specification, in file order (the contract names a set of findings, not their
 * order): each shipped component installed at a version not shipped, and tsrs shipped but not installed.
 */
export const expectedAt = (install: Install): ReadonlyArray<string> =>
	Arr.sort(
		Arr.flatMap(install.components, (component) =>
			Option.match(component.shipped, {
				onNone: () => [],
				onSome: (shipped) =>
					Option.match(component.installed, {
						onNone: () => (component.name === "tsrs" ? [TABLE] : []),
						onSome: (version) =>
							Arr.contains(shipped, version) ? [] : [manifestOf(component.name)]
					})
			})
		),
		Order.String
	)

/** Where the law reports over an install, in file order. */
export const reportedAt = (install: Install): ReadonlyArray<string> =>
	Arr.sort(
		Arr.map(tsgoComponentFindings(componentsOf(install)), (finding) => finding.file),
		Order.String
	)

/** What an install reaches, as the property names its situations. */
type Feature =
	| "a component installed at a version shipped"
	| "a component installed at a version not shipped"
	| "a component the table names not"
	| "a shipped component not installed"
	| "tsrs not installed"
	| "tsrs3 against @effect/tsgo 0.74.1"

/** The situations an install reaches. */
export const featuresOf = (install: Install): ReadonlyArray<Feature> =>
	Arr.dedupe([
		...(install.tsgo === AT_0_74_1.tsgo ? ["tsrs3 against @effect/tsgo 0.74.1" as const] : []),
		...Arr.flatMap(install.components, (component): ReadonlyArray<Feature> =>
			Option.match(component.shipped, {
				onNone: () => ["a component the table names not"],
				onSome: (shipped) =>
					Option.match(component.installed, {
						onNone: () =>
							component.name === "tsrs"
								? ["a shipped component not installed", "tsrs not installed"]
								: ["a shipped component not installed"],
						onSome: (version) =>
							Arr.contains(shipped, version)
								? ["a component installed at a version shipped"]
								: ["a component installed at a version not shipped"]
					})
			})
		)
	])
