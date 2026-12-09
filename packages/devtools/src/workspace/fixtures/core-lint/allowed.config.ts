import { defineConfig } from "oxlint"

/** A configuration that loads the dev tools' plugin by its path, holds two core rules at error, and turns a rule of a
 * built-in plugin it does not load off by oxlint's own word for off, `allow`: no rule is turned on that never runs. */
export default defineConfig({
	jsPlugins: ["../../../oxlint-plugin.ts"],
	plugins: ["typescript"],
	rules: {
		"devtools/no-comment": "error",
		"devtools/no-raw-regexp": "error",
		"jsdoc/check-tag-names": "allow"
	}
})
