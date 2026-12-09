import { defineConfig } from "oxlint"

/** A configuration that loads the dev tools' plugin by its path, holds two core rules at error, and extends one that
 * turns on a rule of a built-in plugin it does not load, which it turns off itself: oxlint merges the one it extends
 * first, so no rule is turned on that never runs. */
export default defineConfig({
	extends: [{ rules: { "jsdoc/check-tag-names": "error" } }],
	jsPlugins: ["../../../oxlint-plugin.ts"],
	plugins: ["typescript"],
	rules: {
		"devtools/no-comment": "error",
		"devtools/no-raw-regexp": "error",
		"jsdoc/check-tag-names": "off"
	}
})
