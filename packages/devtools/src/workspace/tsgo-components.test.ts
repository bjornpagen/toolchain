/**
 * The workspace gate's components law (src/workspace/tsgo-components.ts), searched over installs drawn from a grammar
 * of its contract (tsgo-components.fixtures.ts): an @effect/tsgo whose table ships some versions of typescript, tsrs and
 * oxlint, or names one not at all, and a repository installing each at one of a pool's versions or not at all; and
 * @effect/tsgo 0.74.1 over the toolchain's tsrs3, which it no longer ships (INV8, 2026-12-01: its `effect-tsgo tsrs`
 * would check every program with another tsrs, silently). The law must report exactly each component installed at a
 * version the table does not ship, at its manifest, and tsrs where the table ships it and none is installed, at the
 * table; nothing for a component the table names not.
 *
 * Oracle: the specification, the law's JSDoc read over the names its module exports.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import {
	expectedAt,
	featuresOf,
	installs,
	reportedAt
} from "#workspace/tsgo-components.fixtures.ts"

/** Report each component the repository installs at a version the installed @effect/tsgo does not ship. */
export const tsgoComponentsOf = property.explore(installs, {
	needs: {},
	situations: [
		"a component installed at a version shipped",
		"a component installed at a version not shipped",
		"a component the table names not",
		"a shipped component not installed",
		"tsrs not installed",
		"tsrs3 against @effect/tsgo 0.74.1"
	],
	check: (_resources, c) => (install) =>
		Effect.sync(() => {
			c.noteAll(featuresOf(install))
			assert.deepEqual(reportedAt(install), expectedAt(install))
		}),
	oracle: {
		kind: "specification",
		name: "the law's stated contract over the names its module exports"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/tsgo-components.ts",
			original: "\t\t\t\tArr.contains(supported, component.version)\n",
			replacement: "\t\t\t\ttrue\n",
			why: "No installed version is judged: the toolchain's tsrs3 under @effect/tsgo 0.74.1, which ships tsrs2, tsrs4 and tsrs5, passes, and every program is checked by another tsrs; the 0.74.1 case and every unshipped install fail."
		},
		{
			file: "packages/devtools/src/workspace/tsgo-components.ts",
			original: '\t\t\t\t: [{ kind: "absent", name: TYPECHECKER, supported }]\n',
			replacement: "\t\t\t\t: []\n",
			why: "A repository that installs no tsrs passes, though its typecheck then runs whatever build @effect/tsgo ships last; the installs with no tsrs fail."
		}
	]
})
