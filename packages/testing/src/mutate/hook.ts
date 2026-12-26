import { registerHooks } from "node:module"
import { pathToFileURL } from "node:url"

declare global {
	var bjornpagenTestingServes: boolean | undefined
}

/**
 * The module hook of a worker started for one mutant, which the worker runs before anything else it loads (an
 * `--import` of the data: URL hookedImage gives it, image.ts): from then on every import and require of the mutant's
 * file `target` in the worker loads the mutated text, read once from `textFile`, in the format Node gives the file
 * itself, so the worker's own modules and the cases' see one mutant alike; every other module loads as it is. It
 * imports nothing but Node's own modules, so no module of the repository loads before the hook is in place. The
 * process is marked as serving a mutant (serves), on the process's globals, so every instance of this module in it
 * reads the one mark.
 */
export const serve = (target: string, textFile: string): void => {
	const url = pathToFileURL(target).href
	const text = process.getBuiltinModule("node:fs").readFileSync(textFile, "utf8")
	globalThis.bjornpagenTestingServes = true
	registerHooks({
		load: (loaded, context, nextLoad) => {
			const unmutated = nextLoad(loaded, context)
			return loaded === url
				? { format: unmutated.format, source: text, shortCircuit: true }
				: unmutated
		}
	})
}

/**
 * Whether this process serves a mutant (serve): a kill trial's worker, whose modules are the mutant's wherever they
 * load the mutant's file, so what it hashes and builds is the mutant's code, never the checkout's own.
 */
export const serves = (): boolean => globalThis.bjornpagenTestingServes === true
