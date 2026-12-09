import { defineConfig } from "oxlint"

/** A configuration that loads the dev tools' plugin by its path, holds two core rules at error, and turns on a vitest
 * rule at its top, which loads no vitest, beside an override that loads vitest and turns the same rule on: the rule
 * runs on the override's files alone and never on any other. */
export default defineConfig({
	jsPlugins: ["../../../oxlint-plugin.ts"],
	plugins: ["typescript"],
	rules: {
		"devtools/no-comment": "error",
		"devtools/no-raw-regexp": "error",
		"vitest/no-focused-tests": "error"
	},
	overrides: [
		{
			files: ["**/*.test.ts"],
			plugins: ["vitest"],
			rules: { "vitest/no-focused-tests": "error" }
		}
	]
})
