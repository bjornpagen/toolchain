import { defineConfig } from "oxlint"

/**
 * A configuration that loads the dev tools' plugin by its path, holds two core rules at error, and turns on a rule of
 * jsx-a11y, a built-in plugin it loads and whose rules oxlint's resolution spells under jsx_a11y: the rule runs.
 */
export default defineConfig({
	jsPlugins: ["../../../oxlint-plugin.ts"],
	plugins: ["typescript", "jsx-a11y"],
	rules: {
		"devtools/no-comment": "error",
		"devtools/no-raw-regexp": "error",
		"jsx-a11y/anchor-ambiguous-text": "error"
	}
})
