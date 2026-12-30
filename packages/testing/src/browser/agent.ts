import { Array as Arr, Option, Order, String as Str } from "effect"
import type { App } from "#browser/types.ts"

/**
 * What a browser says it is, in its user agent and in its client hints: Chrome as the walk's Chrome would say it with a
 * window, and the TimeBack app of a Mac, Electron 45 on Chromium 156, as its own Electron answered. A Mac's version and
 * make are any one's.
 */

type Brand = Readonly<{ brand: string; version: string }>

/** What `Emulation.setUserAgentOverride` takes. */
type Agent = Readonly<{
	userAgent: string
	platform: string
	userAgentMetadata: Readonly<{
		brands: ReadonlyArray<Brand>
		fullVersionList: ReadonlyArray<Brand>
		platform: string
		platformVersion: string
		architecture: string
		model: string
		mobile: boolean
	}>
}>

const TIMEBACK_CHROMIUM = "156.0.8078.100"

const SIGNS = [" ", "(", ":", "-", ".", "/", ")", ";", "=", "?", "_"] as const
const MADE_UP = ["8", "99", "24"] as const

/** Where the made-up name, Chromium's and the browser's own stand, by the version (Chromium's user_agent_utils.cc). */
const ORDERS: Arr.NonEmptyReadonlyArray<ReadonlyArray<number>> = [
	[0, 1, 2],
	[0, 2, 1],
	[1, 0, 2],
	[1, 2, 0],
	[2, 0, 1],
	[2, 1, 0]
]

const majorOf = (version: string): string =>
	Option.getOrElse(Arr.head(Str.split(version, ".")), () => version)

const turned = <A>(of: Arr.NonEmptyReadonlyArray<A>, by: number): A => of[by % of.length] ?? of[0]

/** The brands of a Chromium: one name is made up, so that no site counts on what they are. */
const brandsOf = (version: string, own: ReadonlyArray<string>): Agent["userAgentMetadata"] => {
	const major = Number(majorOf(version))
	const made: Brand = {
		brand: `Not${turned(SIGNS, major)}A${turned(SIGNS, major + 1)}Brand`,
		version: `${turned(MADE_UP, major)}.0.0.0`
	}
	const names = [
		made,
		{ brand: "Chromium", version },
		...Arr.map(own, (brand) => ({ brand, version }))
	]
	const places: ReadonlyArray<number> =
		own.length === 0 ? [major % 2, (major + 1) % 2] : turned(ORDERS, major)
	const full = Arr.map(
		Arr.sort(
			Arr.zip(names, places),
			Order.mapInput(Order.Number, ([, place]: readonly [Brand, number]) => place)
		),
		([name]) => name
	)
	return {
		brands: Arr.map(full, (one) => ({ ...one, version: majorOf(one.version) })),
		fullVersionList: full,
		platform: "Linux",
		platformVersion: "",
		architecture: "x86",
		model: "",
		mobile: false
	}
}

/** Each app as it says itself, with the walk's own Chrome of `version` under it. */
export const agentsOf = (version: string): Readonly<Record<App, Agent>> => ({
	chrome: {
		userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${majorOf(version)}.0.0.0 Safari/537.36`,
		platform: "Linux x86_64",
		userAgentMetadata: brandsOf(version, ["Google Chrome"])
	},
	timeback: {
		userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) TimeBack/1.31.90 Chrome/${TIMEBACK_CHROMIUM} Electron/45.3.2 Safari/537.36`,
		platform: "MacIntel",
		userAgentMetadata: {
			...brandsOf(TIMEBACK_CHROMIUM, []),
			platform: "macOS",
			platformVersion: "15.7.0",
			architecture: "arm"
		}
	}
})
