import { defineConfig } from "oxlint"

/** A configuration that loads the dev tools' plugin by a package's import (the dev tools' own `#oxlint-plugin.ts`), which
 * oxlint resolves from the configuration as Node resolves a package, and holds two core rules at error. */
export default defineConfig({
	jsPlugins: ["#oxlint-plugin.ts"],
	rules: {
		"devtools/no-comment": "error",
		"devtools/no-raw-regexp": "error"
	}
})
