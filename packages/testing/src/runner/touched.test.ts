import { Array as Arr, Effect } from "effect"
/**
 * `toolchain-test verified <ref>` (runner/affected.ts landingOf) refuses exactly the properties a landing touched that
 * carry no green verdict at what it lands: a landing touches a property when it changes a file of the property's
 * closure (or the submodule whose gitlink holds the file) or the lockfile where its closure holds a package; a touched
 * property a pass stands for (its key holds one whose trace reads alike) carries its verdict, and an untouched one is
 * never weighed: its pass and trace are never read. A verdict is its search's: a file only a kill of the property edits
 * is no part of it. Oracle: the specification, stated in touched.fixtures.ts refusedOf and askedOf.
 */
import { assert } from "#assert.ts"
import { type PropertyId, property } from "#property.ts"
import { landingOf } from "#runner/affected.ts"
import { askedOf, landingGen, landingSituationsOf, refusedOf } from "#runner/touched.fixtures.ts"

export const landingsCarryTheirVerdicts = property.explore(landingGen, {
	needs: {},
	situations: [
		"a touched property refused",
		"a touched property carrying its verdict",
		"touched through the lockfile alone",
		"touched below a gitlink",
		"an untouched property"
	],
	check: (_resources, c) => (landing) =>
		Effect.gen(function* () {
			c.noteAll(landingSituationsOf(landing))
			const asked: Array<PropertyId> = []
			const landed = yield* landingOf(new Set(landing.changed), landing.properties, (one) =>
				Effect.sync(() => {
					asked.push(one.id)
					return one.passed
				})
			)
			assert.deepEqual(
				Arr.map(landed.unverified, (one) => one.id),
				[...refusedOf(landing)]
			)
			assert.deepEqual(asked, [...askedOf(landing)])
		}),
	oracle: {
		kind: "specification",
		name: "a property is refused exactly when the landing changed a file of its closure or the lockfile its closure reads and no pass stands for it, and only such a touched property's pass is read"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/runner/affected.ts",
			original: '\t(one.packages && changed.has("pnpm-lock.yaml"))\n',
			replacement: "\tfalse\n",
			why: "A lockfile change is taken as touching nothing, so a package a property loads moves with no verdict at its new version."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "Effect.map(stands(one), (passed) => !passed)",
			replacement: "Effect.map(stands(one), () => true)",
			why: "A touched property is refused though its pass stands, so no landing that touches a property can ever land."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "const unverified = yield* Effect.filter(touched, (one) =>",
			replacement: "const unverified = yield* Effect.filter(properties, (one) =>",
			why: "Every property's pass and trace are read, the untouched ones too, so a gate over a repository's thousand properties weighs every trace of every one and refuses one the landing never touched."
		},
		{
			file: "packages/testing/src/runner/affected.ts",
			original: "return { prefix, found: state.found || changed.has(prefix) }",
			replacement: "return { prefix, found: changed.has(file) }",
			why: "A file inside a submodule is taken as unchanged when its gitlink moves, so a toolchain bump lands with every property it touches unverified."
		}
	]
})
