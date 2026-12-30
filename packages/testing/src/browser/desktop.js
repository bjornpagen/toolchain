/**
 * What is another's in a page when the TimeBack app shows it (browser/types.ts Device), planted after realm.js and
 * media.js and put on as the page begins, where the device says so: as the app's own Electron (45, Chromium 156) and
 * its source answered. Its screen is in media.js; its user agent, its permissions, which are all given, and a page's
 * question before it is left, which nobody is shown and which keeps them there, are person.ts's.
 *
 * It does not hold: what the app itself does around the page (its own tabs' order, the keys it takes while it guards a
 * test, the sign-in and PDF addresses it opens in windows of its own), and Chromium 156's own engine, which stays
 * the Chrome the walk runs in.
 */
;(() => {
	const planted = globalThis[Symbol.for("@bjornpagen/testing/browser")]
	if (globalThis.document === undefined || planted.on.desktop !== undefined) {
		return
	}
	const {
		clock,
		on: { put, added }
	} = planted
	const open = globalThis.open.bind(globalThis)
	const HERE = new Set(["_self", "_parent", "_top"])
	/** Once the document is there, the app takes the full screen from it: what is asked is granted, and nothing comes of it. */
	const suppressed = () => {
		let filled = null
		const given = (name, get) => {
			Object.defineProperty(document, name, { get, configurable: true })
		}
		const fill = function () {
			filled = this
			globalThis.console.log("[fullscreen-suppression] requestFullscreen suppressed")
			return Promise.resolve()
		}
		const leave = () => {
			filled = null
			return Promise.resolve()
		}
		for (const name of [
			"requestFullscreen",
			"webkitRequestFullscreen",
			"webkitRequestFullScreen"
		]) {
			put(Element.prototype, name, fill)
		}
		for (const name of ["exitFullscreen", "webkitExitFullscreen", "webkitCancelFullScreen"]) {
			put(document, name, leave)
		}
		given("fullscreenElement", () => filled)
		given("webkitFullscreenElement", () => filled)
		given("fullscreenEnabled", () => true)
	}
	planted.on.desktop = () => {
		put(globalThis, "chrome", {})
		put(globalThis, "prompt", () => {
			throw new Error("prompt() is not supported.")
		})
		put(globalThis, "open", (address, name, features) =>
			HERE.has(name) ? open(address, name, features) : open(address, "_blank", "noopener")
		)
		if (globalThis.top === globalThis) {
			document.addEventListener("DOMContentLoaded", () => {
				added(clock.now, undefined, suppressed, "machine")
			})
		}
	}
})()
