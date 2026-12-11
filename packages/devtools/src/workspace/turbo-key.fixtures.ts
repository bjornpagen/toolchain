import { boolean, finite, type FiniteSpace, subset } from "@bjornpagen/testing/gen"
import { Array as Arr, Option } from "effect"
import type { Submodule } from "#shared/git.ts"
import { SUBMODULE_KEY } from "#shared/submodule-key.ts"

/**
 * What the turbo-submodule-key property (turbo-key.test.ts) draws: a repository's turbo.json, or none; whether it has a
 * globalEnv; which of NODE_ENV and TOOLCHAIN_SUBMODULES its globalEnv lists, in that order; and whether the repository's
 * index records a submodule. And the findings the rule's contract gives one.
 */

/** The variables a globalEnv may list: one of a consumer's own, and the submodules' key. */
const LISTED = ["NODE_ENV", SUBMODULE_KEY] as const

/** A repository as the rule reads it: its turbo.json, none or one with or without a globalEnv of names, and whether
 * its index records a submodule. */
type Keyed = Readonly<{
	turbo: Option.Option<Readonly<{ globalEnv: Option.Option<ReadonlyArray<string>> }>>
	submodule: boolean
}>

/** Every repository shape: no turbo.json, one with no globalEnv, one listing each subset of LISTED; with a submodule
 * or without. */
export const keyedRepositories = finite((source): Keyed => ({
	turbo: source.draw(boolean)
		? Option.some({
				globalEnv: source.draw(boolean)
					? Option.some(source.draw(subset(LISTED, { min: 0, max: LISTED.length })))
					: Option.none()
			})
		: Option.none(),
	submodule: source.draw(boolean)
})) satisfies FiniteSpace<Keyed>

/** The submodules the index of a repository records, as git.ts submodulesUnder reads them: the toolchain, or none. */
export const submodulesOf = (keyed: Keyed): ReadonlyArray<Submodule> =>
	keyed.submodule
		? [
				{
					path: "vendor/toolchain",
					gitlink: "436562a000000000000000000000000000000000",
					checkout: { kind: "missing" }
				}
			]
		: []

/** The text of a turbo.json, its globalEnv key on its third line where it has one. */
export const textOf = (keyed: Keyed): Option.Option<string> =>
	Option.map(keyed.turbo, ({ globalEnv }) =>
		Arr.join(
			[
				"{",
				'\t"$schema": "https://turbo.build/schema.json",',
				...Option.match(globalEnv, {
					onNone: () => [],
					onSome: (names) => [
						`\t"globalEnv": [${Arr.join(
							Arr.map(names, (name) => `"${name}"`),
							", "
						)}],`
					]
				}),
				'\t"tasks": {}',
				"}",
				""
			],
			"\n"
		)
	)

/**
 * The findings the contract gives `keyed` under `/repo`, as file, line and rule: one where its turbo.json's globalEnv
 * lists no TOOLCHAIN_SUBMODULES and its index records a submodule, at its globalEnv key, or its first line where it has
 * none; none where it lists it, where the index records no submodule, or where it has no turbo.json.
 */
export const expectedOf = (
	keyed: Keyed
): ReadonlyArray<Readonly<{ file: string; line: number; rule: string }>> =>
	Option.match(keyed.turbo, {
		onNone: () => [],
		onSome: ({ globalEnv }) =>
			!keyed.submodule || Option.exists(globalEnv, Arr.contains<string>(SUBMODULE_KEY))
				? []
				: [
						{
							file: "/repo/turbo.json",
							line: Option.isSome(globalEnv) ? 3 : 1,
							rule: "turbo-submodule-key"
						}
					]
	})

/** What a repository holds, as the property names its situations. */
type KeyedFeature =
	| "no turbo.json"
	| "a turbo.json with no globalEnv"
	| "a globalEnv listing the key"
	| "a globalEnv listing others alone"
	| "a submodule"
	| "no submodule"

export const keyedFeaturesOf = (keyed: Keyed): ReadonlyArray<KeyedFeature> => [
	...Option.match(keyed.turbo, {
		onNone: (): ReadonlyArray<KeyedFeature> => ["no turbo.json"],
		onSome: ({ globalEnv }): ReadonlyArray<KeyedFeature> =>
			Option.match(globalEnv, {
				onNone: () => ["a turbo.json with no globalEnv"],
				onSome: (names) =>
					Arr.contains(names, SUBMODULE_KEY)
						? ["a globalEnv listing the key"]
						: ["a globalEnv listing others alone"]
			})
	}),
	keyed.submodule ? "a submodule" : "no submodule"
]
