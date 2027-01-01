import {
	Array as Arr,
	Cause,
	Effect,
	Exit,
	FileSystem,
	Option,
	Record as Rec,
	Schema,
	type Scope,
	String as Str
} from "effect"
import type { agentsOf } from "#browser/agent.ts"
import {
	type Cdp,
	type CdpEvent,
	CdpFailed,
	jsonOf,
	memberOf,
	nothing,
	textOf
} from "#browser/cdp.ts"
import type { Chromes } from "#browser/chrome.ts"
import { type Proxy, proxied } from "#browser/proxy.ts"
import { type Signal, signalled } from "#browser/signal.ts"
import {
	type Answer,
	BrowserFailed,
	browserFailed,
	type Device,
	type Gear,
	type Network,
	ORIGIN,
	type Permission,
	type Seed,
	type Trouble
} from "#browser/types.ts"
import { fnv1a32 } from "#random.ts"
import type { NeedFailed } from "#runner/services.ts"
import type { ScriptCoverage } from "#sense.ts"

/**
 * One person's browser: a context of Chrome's with an empty profile, its proxy, and every realm that runs in it (a
 * tab, a frame from elsewhere, a worker, a service worker), each readied before its first line runs. It keeps what each
 * realm has under way, by Chrome's own account of its requests, so the clock (browser/clock.ts) can tell a page that
 * waits for the case from one that still runs.
 */

/** What a realm says once it has settled (realm.js settle). */
const Report = Schema.fromJsonString(
	Schema.Struct({
		worked: Schema.Finite,
		next: Schema.OptionFromNullOr(Schema.Finite),
		unsaid: Schema.Finite,
		workers: Schema.Finite,
		extended: Schema.Finite,
		unread: Schema.Array(Schema.String),
		loading: Schema.Array(Schema.String)
	})
)
type Report = typeof Report.Type

const NOT_YET: Report = {
	worked: 0,
	next: Option.none(),
	unsaid: 0,
	workers: 0,
	extended: 0,
	unread: [],
	loading: []
}

const Evaluated = Schema.Struct({
	result: Schema.Struct({ value: Schema.optionalKey(Schema.Unknown) }),
	exceptionDetails: Schema.optionalKey(
		Schema.Struct({
			text: Schema.String,
			exception: Schema.optionalKey(
				Schema.Struct({ description: Schema.optionalKey(Schema.String) })
			)
		})
	)
})

type Asked = {
	url: string
	readonly method: string
	readonly type: string
	readonly frame: string
	readonly loader: string
	readonly lasting: boolean
	way: "whole" | "opening" | "socket"
	/** The page has heard that its answer began. */
	answered: boolean
	up: number
	down: number
}

/** A place where the person's code runs. */
export type Realm = {
	readonly kind: "page" | "iframe" | "worker" | "service_worker"
	readonly session: string
	readonly target: string
	/** The realm whose page a frame stands in, and whether that one knows by now which of its frames this is. */
	readonly parent: Realm | undefined
	/** The realm that made a worker, which stands still with it. */
	readonly maker: Realm | undefined
	named: boolean
	/** Its own process has taken it over from its page's, where every frame begins empty and what is sent it is lost. */
	placed: boolean
	/** What it is to its person: its kind, its script's path, and which of those of the same it is. */
	readonly name: string
	readonly open: Map<string, Asked>
	readonly loading: Set<string>
	/** Workers Chrome gave us of those the realm made. */
	workers: number
	/** Navigations begun, so an act that begins one knows it has. */
	navigations: number
	/** The start script that stands for the realm's next document, and what it was written for. */
	start: string
	started: string
	report: Report
	/**
	 * On its way to another document, from the navigation's start to the new document or its refusal. Chrome lets nobody
	 * into the old document then, whoever began it, so it stands still, and what was asked of it is told at once.
	 */
	leaving: boolean
	readonly left: Signal
	/** Whether its person sees it, by its own last word on it; the window it is in, once Chrome said which. */
	seen: boolean
	window: number | undefined
	/** The system stopped it: it runs nothing, so nothing is asked of it but the time, and nothing is waited for. */
	frozen: boolean
	gone: "closed" | "crashed" | undefined
	/** The walk itself killed it. */
	killed: boolean
	/** Its person closes it, which the TimeBack app asks its page nothing of. */
	closing: boolean
	/** Its document says a last word as it ends (realm.js), and what that will name, by address: Chrome may tell of it too. */
	speaks: boolean
	readonly parting: Map<string, number>
	/** How much was asked of it and not answered: one that hangs answers nothing more, so nothing more is asked. */
	asking: number
	/** The page let a drag begin, of which Chrome then tells what it carries. */
	dragging: boolean
	/** What a pointer that began to drag carries, as Chrome holds it for us. */
	dragged: unknown
}

type Bounds = Readonly<{ left: number; top: number; width: number; height: number }>
export type Browsing = Readonly<{
	context: string
	device: Device
	/** Where a window of theirs opens: over the whole of a screen as large as their device. */
	bounds: Bounds
	proxy: Proxy
	realms: () => ReadonlyArray<Realm>
	/** Why the person's side has not come to rest, or nothing. */
	unrest: () => string | undefined
	evaluate: <A>(
		realm: Realm,
		expression: string,
		as: Schema.Codec<A, unknown>
	) => Effect.Effect<A, CdpFailed>
	/**
	 * Move every realm to `now`, their next documents with them. A realm that ends under a call here is no failure of the
	 * call's: its end is known by its own event.
	 */
	set: (now: number) => Effect.Effect<void>
	settle: (realm: Realm, frame: boolean) => Effect.Effect<void>
	answer: (what: Permission, answer: Answer) => Effect.Effect<void, BrowserFailed>
	equip: (gear: Gear) => Effect.Effect<void>
	/** What a page sends as it hears that the network is back finds it there. */
	network: (state: Network) => Effect.Effect<void>
	/** Put the window of the realm's tab away, or show one put away: a window that stands keeps its full screen. */
	put: (realm: Realm, state: "minimized" | "normal") => Effect.Effect<void>
	/** Take the blocks the realms ran since the last take, before a load drops their count. */
	take: Effect.Effect<void>
	resize: (realm: Realm, width: number, height: number) => Effect.Effect<void>
	trouble: () => Trouble
}>

type Setting = Readonly<{
	cdp: Cdp
	doorman: Doorman
	chromes: Chromes
	/** The page code every realm is given, and what each app says it is. */
	planted: string
	agents: ReturnType<typeof agentsOf>
	id: string
	/** The person's name inside the case, `person 0`, which its streams are named by. */
	name: string
	origins: ReadonlyMap<string, number>
	seed: Seed
	signal: Signal
	now: () => number
	/** Where the blocks the person's realms run are counted; nothing counts them without it (runner/perceive.ts Beside). */
	blocks: Array<ScriptCoverage> | undefined
}>

/**
 * Who is told of a Chrome's new targets: the person whose context a target is in. Chrome holds each target until it is
 * let run, so one in nobody's context (Chrome's own first tab; a service worker that began as its person's context
 * ended) is let run and let go: Chrome keeps a target for as long as anyone is attached to it.
 */
export type Doorman = Readonly<{
	claim: (context: string, attached: (event: CdpEvent) => void) => () => void
}>

/** The doorman of a Chrome, from which on every target it makes waits for whoever claimed its context. */
export const doorman = (cdp: Cdp): Effect.Effect<Doorman, CdpFailed> =>
	Effect.gen(function* () {
		const claims = new Map<string, (event: CdpEvent) => void>()
		cdp.hear((event) => {
			if (event.method !== "Target.attachedToTarget" || event.session !== undefined) {
				return
			}
			const claim = claims.get(textOf(memberOf(event.params, "targetInfo"), "browserContextId"))
			if (claim !== undefined) {
				claim(event)
				return
			}
			const session = textOf(event.params, "sessionId")
			cdp.tell(session, "Runtime.runIfWaitingForDebugger", {})
			cdp.tell(undefined, "Target.detachFromTarget", { sessionId: session })
		})
		yield* cdp.send(
			undefined,
			"Target.setAutoAttach",
			{ autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
			nothing
		)
		return {
			claim: (context, attached) => {
				claims.set(context, attached)
				return () => {
					claims.delete(context)
				}
			}
		}
	})

/** One process of a person's keeps one locale, of the tab that set it first: a second there is refused, and sets it when that one ends. */
const LOCALE = "Emulation.setLocaleOverride"

export const PLANTED = `globalThis[Symbol.for("@bjornpagen/testing/browser")]`

const KEPT_AT_MOST = 1000

/** What Chrome calls the types of request a document's load does not wait for. */
const LOOSE: ReadonlySet<string> = new Set(["Fetch", "XHR", "Ping", "EventSource", "WebSocket"])

/** A sound or a film, read piece by piece as Chrome pleases: its element says when it has enough (media.js). */
const PIECEWISE = "Media"

/** Chrome's own calls home, by the end of their host, where no page of the case asked for the address itself. */
const CHROMES_OWN = [".google.com", ".googleapis.com", ".gvt1.com", ".gstatic.com"] as const

/** What the TimeBack app permits beside what a person here is asked for: Electron grants all a page asks. */
const TIMEBACK_ALSO = [
	"persistent-storage",
	"geolocation",
	"midi",
	"window-management",
	"local-fonts",
	"captured-surface-control"
] as const

const PERMISSIONS: Readonly<Record<Permission, string>> = {
	camera: "camera",
	microphone: "microphone",
	screen: "display-capture",
	clipboard: "clipboard-read",
	notifications: "notifications"
}
const SETTINGS: Readonly<Record<Answer, string>> = {
	granted: "granted",
	denied: "denied",
	blocked: "granted",
	ask: "prompt"
}

const Told = Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String, Schema.String]))
const readLast = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)))
const readBoard = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))
)
const readTold = Schema.decodeUnknownOption(Told)
const Added = Schema.Struct({ identifier: Schema.String })
const Taken = Schema.Struct({
	result: Schema.Array(
		Schema.Struct({
			url: Schema.String,
			functions: Schema.Array(
				Schema.Struct({
					ranges: Schema.Array(
						Schema.Struct({
							startOffset: Schema.Finite,
							endOffset: Schema.Finite,
							count: Schema.Finite
						})
					)
				})
			)
		})
	)
})
const Cookies = Schema.Struct({
	cookies: Schema.Array(
		Schema.Struct({
			name: Schema.String,
			value: Schema.String,
			domain: Schema.String,
			path: Schema.String,
			expires: Schema.Finite,
			httpOnly: Schema.Boolean,
			secure: Schema.Boolean,
			sameSite: Schema.optionalKey(Schema.String)
		})
	)
})
const Owner = Schema.Struct({ backendNodeId: Schema.Finite })
const Resolved = Schema.Struct({ object: Schema.Struct({ objectId: Schema.String }) })
const Context = Schema.Struct({ browserContextId: Schema.String })
const Screened = Schema.Struct({ screenInfo: Schema.Struct({ id: Schema.String }) })
/** How far apart screens of two sizes stand, in their own widths and heights. */
const APART = 20
const Windowed = Schema.Struct({ windowId: Schema.Finite })
const Versions = Schema.Array(
	Schema.Struct({
		versionId: Schema.String,
		registrationId: Schema.String,
		status: Schema.String,
		targetId: Schema.optionalKey(Schema.String)
	})
)
const readVersions = Schema.decodeUnknownOption(Versions)

const KINDS: ReadonlyMap<string, Realm["kind"]> = new Map([
	["page", "page"],
	["iframe", "iframe"],
	["worker", "worker"],
	["shared_worker", "worker"],
	["service_worker", "service_worker"]
])

/** The system stopped it, or the page it works for: a worker so stopped answers nothing before its page goes on. */
const isStopped = (realm: Realm): boolean =>
	realm.frozen || (realm.maker !== undefined && isStopped(realm.maker))
/** The tab a realm is in. */
const tabOf = (realm: Realm): Realm => (realm.parent === undefined ? realm : tabOf(realm.parent))

/** A request just asked for. */
const askedFor = (
	one: Pick<Asked, "url" | "method" | "type" | "frame" | "loader" | "lasting" | "way">
): Asked => ({
	...one,
	answered: false,
	up: 0,
	down: 0
})

const counted = (into: Map<string, number>, key: string, by: number): void => {
	into.set(key, (into.get(key) ?? 0) + by)
}

/** The text of the page code every realm is given (realm.js, then the others), read once a worker. */
export const plantedCode = (fs: FileSystem.FileSystem): Effect.Effect<string, BrowserFailed> =>
	Effect.forEach(["realm.js", "media.js", "desktop.js"], (file) =>
		fs.readFileString(new URL(file, import.meta.url).pathname)
	).pipe(
		Effect.mapBoth({
			onSuccess: Arr.join("\n;"),
			onFailure: (error) => BrowserFailed.make({ message: error.message })
		})
	)

/** A person at `device`, with an empty profile, until the scope closes; nothing of theirs outlives it. */
export const browsing = (
	setting: Setting,
	device: Device
): Effect.Effect<Browsing, BrowserFailed | NeedFailed, Scope.Scope> =>
	Effect.gen(function* () {
		const { cdp, signal } = setting
		const realms = new Map<string, Realm>()
		const byTarget = new Map<string, Realm>()
		const holding = new Map<string, number>()
		const sent = new Map<string, number>()
		const lasting = new Map<string, number>()
		const toLast = new Map<string, number>()
		const versions = new Map<string, (typeof Versions.Type)[number]>()
		const asked = new Set<string>()
		const console: Array<Trouble["console"][number]> = []
		const uncaught: Array<Trouble["uncaught"][number]> = []
		const crashes: Array<string> = []
		const made = new Map<string, number>()
		/** What Chrome refused of what was asked of it unawaited: the layer's own fault, so the case ends at its next rest. */
		let refusal: string | undefined
		let dropped = 0
		let answers: Readonly<Partial<Record<Permission, Answer>>> = {}
		let gear: Readonly<Record<Gear["kind"], string>> = {
			camera: "works",
			microphone: "works",
			screen: "monitor",
			screens: "one"
		}
		/** What they last copied, by type: Chrome without a screen has one clipboard for everyone on it. */
		let board: Readonly<Record<string, string>> = {}
		let online = true
		/** Whether a cookie here ends by the clock, and the instant all such were last moved to. */
		let aging = false
		let aged = setting.now()
		/** Requests to outlive their page that failed, whose page says it next, by address. */
		const lost = new Map<string, number>()
		/** The windows put away. */
		const away = new Set<number>()
		/** Last words of documents that ended, still to come. */
		let awaited = 0
		let metrics = { width: device.width, height: device.height }
		const words = setting.seed.stream(setting.name)
		const base = words.below(2 ** 32)
		/** A document's last word: what it sent as it left. Told by a service worker, what it names is the worker's to send. */
		const parting = (word: string): void => {
			awaited -= 1
			for (const url of Option.getOrElse(readLast(word), () => [])) {
				asked.add(url)
				counted(sent, url, 1)
				counted(lasting, url, 1)
			}
		}
		const proxy = yield* proxied({
			id: setting.id,
			origins: setting.origins,
			key: setting.chromes.key,
			certificate: setting.chromes.certificate,
			signal,
			now: setting.now,
			latency: (order) => setting.seed.stream(`${setting.name} latency ${order}`),
			last: (word) => {
				parting(word)
				signal.bump()
			},
			aged: () => {
				aging = true
			}
		})
		const startOf = (realm: Realm): string =>
			`${PLANTED}.begin(${jsonOf(setting.now())}, ${jsonOf((base ^ fnv1a32(realm.name)) >>> 0)}, ${jsonOf({ ahead: device.ahead, app: device.app })}, ${jsonOf(answers)}, ${jsonOf(gear)}, ${jsonOf(board)})`
		const ready = (realm: Realm, paused: boolean): void => {
			const tell = (method: string, params: Readonly<Record<string, unknown>>) => {
				cdp.tell(realm.session, method, params)
			}
			tell("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0 })
			tell("Runtime.enable", {})
			tell("Runtime.addBinding", { name: "__caseTold" })
			if (setting.blocks !== undefined) {
				tell("Profiler.enable", {})
				tell("Profiler.startPreciseCoverage", { callCount: true, detailed: true })
			}
			if (realm.kind === "page" || realm.kind === "iframe") {
				/** A worker has the word of its page's process, and no setting of its own. */
				if (!online) {
					tell("Network.overrideNetworkState", conditionsOf(false))
				}
				tell("Page.enable", {})
				tell("Inspector.enable", {})
				tell("Log.enable", {})
				tell("Accessibility.enable", {})
				tell("ServiceWorker.enable", {})
				tell("Animation.enable", {})
				tell("Animation.setPlaybackRate", { playbackRate: 0 })
				tell("Emulation.setTimezoneOverride", { timezoneId: device.timezone })
				tell(LOCALE, { locale: device.language })
				tell("Emulation.setUserAgentOverride", {
					...setting.agents[device.app],
					acceptLanguage: device.language
				})
				tell("Emulation.setTouchEmulationEnabled", { enabled: device.hands !== "mouse" })
				tell("Emulation.setScrollbarsHidden", bars)
				if (realm.kind === "page") {
					tell("Emulation.setDeviceMetricsOverride", metricsOf())
				}
				tell("Page.addScriptToEvaluateOnNewDocument", {
					source: `${setting.planted}\n;${startOf(realm)}`,
					runImmediately: true
				})
			} else {
				tell("Runtime.evaluate", { expression: `${setting.planted}\n;${startOf(realm)}` })
			}
			tell("Target.setAutoAttach", {
				autoAttach: true,
				waitForDebuggerOnStart: true,
				flatten: true,
				filter: [{ type: "service_worker", exclude: true }, {}]
			})
			if (paused) {
				tell("Runtime.runIfWaitingForDebugger", {})
			}
		}
		/** A touch screen's scroll bar lies over what it scrolls, in the page's frames as in the page. */
		const bars = { hidden: device.hands === "touch" }
		/** The scale is their Chrome's own (browser/chrome.ts): one set here Chrome keeps from the frames of the page. */
		const metricsOf = () => ({
			...metrics,
			screenWidth: device.width,
			screenHeight: device.height,
			positionX: 0,
			positionY: 0,
			deviceScaleFactor: 0,
			mobile: device.hands === "touch"
		})
		const conditionsOf = (now: boolean) => ({
			offline: !now,
			latency: 0,
			downloadThroughput: -1,
			uploadThroughput: -1
		})
		/** The realm's requests that its end, or its document's, ended with it; one sent to outlive it goes on. */
		const forget = (realm: Realm, of: (one: Asked) => boolean): void => {
			for (const [id, one] of realm.open) {
				if (of(one)) {
					realm.open.delete(id)
					if (one.lasting) {
						counted(lasting, one.url, 1)
					}
				}
			}
		}
		/** A frame that leaves its document answers its page no more. */
		const unheard = (realm: Realm): void => {
			if (realm.parent !== undefined && realm.parent.gone === undefined) {
				cdp.tell(realm.parent.session, "Runtime.evaluate", {
					expression: `${PLANTED}?.unheard(${jsonOf(realm.target)})`
				})
			}
		}
		const parted = (realm: Realm): void => {
			awaited += realm.speaks ? 1 : 0
		}
		const end = (realm: Realm, why: "closed" | "crashed"): void => {
			realm.gone = why
			if (why === "closed") {
				parted(realm)
			}
			realm.speaks = false
			forget(realm, () => true)
			realm.loading.clear()
			unheard(realm)
			if (why === "crashed" && !realm.killed) {
				crashes.push(realm.kind)
			}
		}

		/** Whether an address is nobody's here: what is sent there is refused before anyone can say it arrived. */
		const outside = (url: string): boolean => {
			const { origin } = new URL(Str.startsWith("ws")(url) ? `http${Str.slice(2)(url)}` : url)
			return !setting.origins.has(origin)
		}
		const bare = (text: string): string => Str.replaceAll(ORIGIN, "")(text)
		/** What a script's address says of it on every run: Chrome names what a page made itself by chance of its own. */
		const scriptOf = (url: string): string => (Str.startsWith("blob:")(url) ? "blob:" : bare(url))
		const attached = (event: CdpEvent): void => {
			const session = textOf(event.params, "sessionId")
			const info = memberOf(event.params, "targetInfo")
			const target = textOf(info, "targetId")
			const kind = KINDS.get(textOf(info, "type"))
			const parent = realms.get(event.session ?? "")
			const paused = memberOf(event.params, "waitingForDebugger") === true
			if (kind === undefined || byTarget.has(target)) {
				cdp.tell(session, "Runtime.runIfWaitingForDebugger", {})
				cdp.tell(event.session, "Target.detachFromTarget", { sessionId: session })
				return
			}
			const named = `${kind} ${scriptOf(textOf(info, "url"))}`
			const realm: Realm = {
				kind,
				session,
				target,
				parent: kind === "iframe" ? parent : undefined,
				maker: kind === "worker" ? parent : undefined,
				named: false,
				placed: kind !== "iframe",
				name: `${named} ${String(made.get(named) ?? 0)}`,
				open: new Map(),
				loading: new Set(),
				workers: 0,
				navigations: 0,
				start: "1",
				started: "",
				report: NOT_YET,
				parting: new Map(),
				leaving: false,
				left: signalled(),
				seen: true,
				window: undefined,
				frozen: false,
				gone: undefined,
				killed: false,
				closing: false,
				speaks: false,
				asking: 0,
				dragging: false,
				dragged: undefined
			}
			counted(made, named, 1)
			realm.started = startOf(realm)
			realms.set(session, realm)
			byTarget.set(target, realm)
			if (parent !== undefined && kind === "worker") {
				parent.workers += 1
			}
			ready(realm, paused)
			signal.bump()
		}

		const requested = (realm: Realm, params: CdpEvent["params"]): void => {
			const request = memberOf(params, "request")
			const url = textOf(request, "url")
			const type = textOf(params, "type")
			/** Chrome's own question before a request to another origin; under a service worker it goes by "Other". */
			const preflight =
				type === "Preflight" || (type === "Other" && textOf(request, "method") === "OPTIONS")
			if (preflight || !Str.startsWith("http")(url)) {
				return
			}
			asked.add(url)
			if (type === PIECEWISE) {
				return
			}
			const whole = Str.split(url, "#")[0]
			if ((realm.parting.get(whole) ?? 0) > 0) {
				counted(realm.parting, whole, -1)
				return
			}
			const kept = toLast.get(whole) ?? 0
			if (kept > 0) {
				counted(toLast, whole, -1)
			}
			counted(sent, whole, 1)
			realm.open.set(
				textOf(params, "requestId"),
				askedFor({
					url: whole,
					method: textOf(request, "method"),
					type,
					frame: textOf(params, "frameId"),
					loader: textOf(params, "loaderId"),
					lasting: kept > 0 || type === "Ping",
					way: "whole"
				})
			)
		}
		const told = (realm: Realm, payload: string): void => {
			const [kind, text, where] = Option.getOrElse(readTold(payload), () => ["", "", ""] as const)
			switch (kind) {
				case "held":
					counted(holding, text, 1)
					return
				case "let":
					counted(holding, text, -1)
					return
				case "answers":
					counted(sent, text, -1)
					return
				case "last":
					awaited -= 1
					return
				case "word":
					parting(text)
					return
				case "copied":
					board = Option.getOrElse(readBoard(text), () => ({}))
					for (const other of living()) {
						cdp.tell(other.session, "Runtime.evaluate", {
							expression: `${PLANTED}?.copied(${jsonOf(board)})`
						})
					}
					return
				case "aged":
					aging = true
					return
				case "unsent":
					unsent(realm, text)
					return
				case "dragging":
					tabOf(realm).dragging = true
					return
				case "seen":
					realm.seen = text === "visible"
					return
				case "frozen":
				case "resumed":
					realm.frozen = kind === "frozen"
					return
				case "parting":
					counted(realm.parting, text, 1)
					return
				case "lasting":
					counted(toLast, text, 1)
					return
				case "uncaught":
					uncaught.push({ text: bare(text), where })
					return
				case "error":
				case "warning":
					said({ level: kind, text: bare(text), where })
					return
			}
		}
		const said = (fact: Trouble["console"][number]): void => {
			if (console.length < KEPT_AT_MOST) {
				console.push(fact)
			} else {
				dropped += 1
			}
		}

		/** Chrome's page refused what was to outlive it, and says so nowhere else; or it failed, and that was told. */
		const unsent = (realm: Realm, url: string): void => {
			const mine = Arr.findLast([...realm.open], ([, one]) => one.lasting && one.url === url)
			if ((lost.get(url) ?? 0) > 0) {
				counted(lost, url, -1)
			} else if (Option.isSome(mine)) {
				realm.open.delete(mine.value[0])
				counted(sent, url, -1)
			} else if ((toLast.get(url) ?? 0) > 0) {
				counted(toLast, url, -1)
			}
		}
		/** A worker's script is asked for by its page and named by the worker, and which of the two hears its end varies. */
		const finished = (id: string): void => {
			for (const realm of realms.values()) {
				realm.open.delete(id)
			}
		}

		const heard = (event: CdpEvent): void => {
			if (event.method === "Target.attachedToTarget") {
				if (realms.has(event.session ?? "")) {
					attached(event)
				}
				return
			}
			if (event.method === "Target.detachedFromTarget") {
				const realm = realms.get(textOf(event.params, "sessionId"))
				if (realm !== undefined) {
					end(realm, "closed")
					realms.delete(realm.session)
					byTarget.delete(realm.target)
					for (const other of living()) {
						if (other.kind === "page") {
							cdp.tell(other.session, LOCALE, { locale: device.language })
						}
					}
					signal.bump()
				}
				return
			}
			if (event.method === "Connection.ended") {
				for (const realm of realms.values()) {
					end(realm, "crashed")
				}
				signal.bump()
				return
			}
			const realm = realms.get(event.session ?? "")
			if (realm === undefined) {
				return
			}
			const { params } = event
			const request = realm.open.get(textOf(params, "requestId"))
			switch (event.method) {
				case "Command.refused":
					refusal ??= textOf(params, "method") === LOCALE ? undefined : textOf(params, "why")
					break
				case "Network.requestWillBeSent":
					requested(realm, params)
					break
				case "Network.webSocketCreated": {
					const url = textOf(params, "url")
					asked.add(url)
					realm.open.set(
						textOf(params, "requestId"),
						askedFor({
							url,
							method: "GET",
							type: "WebSocket",
							frame: "",
							loader: "",
							lasting: false,
							way: "opening"
						})
					)
					break
				}
				case "Network.webSocketHandshakeResponseReceived":
					if (request !== undefined) {
						request.way = "socket"
						request.answered = true
					}
					break
				case "Network.responseReceived":
					if (request !== undefined) {
						request.answered = true
					}
					break
				case "Network.webSocketFrameSent":
					if (request !== undefined) {
						request.up += 1
					}
					break
				case "Network.webSocketFrameReceived":
					if (request !== undefined) {
						request.down += 1
					}
					break
				case "Network.dataReceived":
					if (request !== undefined) {
						request.down += Number(memberOf(params, "dataLength"))
					}
					break
				case "Network.loadingFailed":
					if (request?.lasting === true) {
						counted(lost, request.url, 1)
					}
					finished(textOf(params, "requestId"))
					break
				case "Network.loadingFinished":
				case "Network.webSocketClosed":
					finished(textOf(params, "requestId"))
					break
				case "Inspector.workerScriptLoaded":
					finished(realm.target)
					break
				case "Page.frameStartedNavigating":
					if (
						textOf(params, "frameId") === realm.target &&
						!Str.includes("ameDocument")(textOf(params, "navigationType"))
					) {
						realm.leaving = true
						realm.left.bump()
						unheard(realm)
					}
					break
				case "Page.frameStartedLoading":
					realm.loading.add(textOf(params, "frameId"))
					realm.navigations += 1
					break
				case "Page.navigatedWithinDocument":
					realm.navigations += 1
					break
				case "Page.frameStoppedLoading":
					realm.loading.delete(textOf(params, "frameId"))
					realm.leaving &&= textOf(params, "frameId") !== realm.target
					break
				case "Page.frameNavigated": {
					const frame = memberOf(params, "frame")
					const [id, loader] = [textOf(frame, "id"), textOf(frame, "loaderId")]
					const top = id === realm.target
					if (top) {
						parted(realm)
						unheard(realm)
						realm.speaks =
							realm.kind === "page" &&
							memberOf(frame, "unreachableUrl") === undefined &&
							URL.canParse(textOf(frame, "url")) &&
							!outside(textOf(frame, "url"))
						realm.parting.clear()
						realm.asking = 0
						realm.leaving = false
						realm.workers = 0
					}
					forget(realm, (one) => one.loader !== loader && (top || one.frame === id))
					break
				}
				case "Page.frameDetached": {
					const id = textOf(params, "frameId")
					realm.loading.delete(id)
					if (textOf(params, "reason") === "swap") {
						for (const inner of realms.values()) {
							inner.placed ||= inner.parent === realm && inner.target === id
						}
					} else {
						forget(realm, (one) => one.frame === id)
					}
					break
				}
				case "Page.javascriptDialogOpening":
					cdp.tell(realm.session, "Page.handleJavaScriptDialog", {
						accept:
							device.app === "chrome" || realm.closing || textOf(params, "type") !== "beforeunload"
					})
					break
				case "Input.dragIntercepted":
					realm.dragged = memberOf(params, "data")
					break
				case "Inspector.targetCrashed":
					end(realm, "crashed")
					break
				case "ServiceWorker.workerVersionUpdated":
					for (const version of Option.getOrElse(
						readVersions(memberOf(params, "versions")),
						() => []
					)) {
						versions.set(version.versionId, version)
					}
					break
				case "Runtime.bindingCalled":
					told(realm, textOf(params, "payload"))
					break
				case "Log.entryAdded": {
					const entry = memberOf(params, "entry")
					const level = textOf(entry, "level")
					if (level === "error" || level === "warning") {
						said({ level, text: bare(textOf(entry, "text")), where: bare(textOf(entry, "url")) })
					}
					break
				}
				default:
					return
			}
			signal.bump()
		}
		/** Every tab is closed for whoever still holds one: a load begun while its context ends would keep both for good. */
		const shut = Effect.sync(() => {
			for (const realm of realms.values()) {
				end(realm, "closed")
			}
			signal.bump()
		})
		/** A service worker that was starting while its context ended lives for as long as someone is attached to it. */
		const letGo = (realm: Realm) =>
			Effect.ignore(
				cdp.send(undefined, "Target.detachFromTarget", { sessionId: realm.session }, nothing)
			)
		const living = (): ReadonlyArray<Realm> =>
			Arr.filter([...realms.values()], (realm) => realm.gone === undefined)
		/** The same of every living realm, one that ends or leaves under it being no failure. */
		const everywhere = <A, E>(of: (realm: Realm) => Effect.Effect<A, E>): Effect.Effect<void> =>
			Effect.forEach(living(), (realm) => Effect.exit(of(realm)), {
				concurrency: "unbounded",
				discard: true
			})
		/** What comes of it, or `otherwise` once the realm is on its way to another document. */
		const unlessLeft = <A, E, B, F>(
			realm: Realm,
			asking: Effect.Effect<A, E>,
			otherwise: Effect.Effect<B, F>
		): Effect.Effect<A | B, E | F> =>
			Effect.suspend(() =>
				Effect.raceFirst(asking, Effect.andThen(realm.left.past(realm.left.count()), otherwise))
			)
		const answered = <A>(
			realm: Realm,
			method: string,
			params: Readonly<Record<string, unknown>>,
			as: Schema.Codec<A, unknown>
		): Effect.Effect<A, CdpFailed> =>
			Effect.suspend(() => {
				realm.asking += 1
				return cdp.send(realm.session, method, params, as).pipe(
					Effect.onExit((exit) =>
						Effect.sync(() => {
							realm.asking -= Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause) ? 0 : 1
						})
					)
				)
			})
		const take = Effect.suspend(() => {
			const { blocks } = setting
			return blocks === undefined
				? Effect.void
				: everywhere((realm) =>
						realm.asking > 0 || realm.leaving || (realm.kind === "worker" && isStopped(realm))
							? Effect.void
							: unlessLeft(
									realm,
									answered(realm, "Profiler.takePreciseCoverage", {}, Taken).pipe(
										Effect.map(({ result }) => Arr.forEach(result, (script) => blocks.push(script)))
									),
									Effect.void
								)
					)
		})
		const { browserContextId: context } = yield* Effect.acquireRelease(
			cdp.send(
				undefined,
				"Target.createBrowserContext",
				{
					proxyServer: `http://127.0.0.1:${String(proxy.port)}`,
					proxyBypassList: "<-loopback>",
					disposeOnDetach: true
				},
				Context
			),
			({ browserContextId }) =>
				take.pipe(
					Effect.andThen(shut),
					Effect.andThen(
						cdp.send(undefined, "Target.disposeBrowserContext", { browserContextId }, nothing)
					),
					Effect.andThen(
						Effect.suspend(() =>
							Effect.forEach([...realms.values()], letGo, {
								concurrency: "unbounded",
								discard: true
							})
						)
					),
					Effect.ignore
				)
		).pipe(Effect.mapError(browserFailed))
		/**
		 * A page that fills its screen fills the screen's own size, whatever size the tab is told to have, and Chrome gives
		 * the frames of the page nothing beyond it. Screens of one size stand in one place; those of two never hold each
		 * other whole, and a window is on the one that holds most of it.
		 */
		const bounds = {
			left: APART * device.width,
			top: APART * device.height,
			width: device.width,
			height: device.height
		}
		yield* Effect.acquireRelease(
			cdp.send(
				undefined,
				"Emulation.addScreen",
				{
					...bounds,
					width: device.width * device.scale,
					height: device.height * device.scale,
					devicePixelRatio: device.scale
				},
				Screened
			),
			({ screenInfo: { id } }) =>
				Effect.ignore(cdp.send(undefined, "Emulation.removeScreen", { screenId: id }, nothing))
		).pipe(Effect.mapError(browserFailed))
		yield* cdp
			.send(
				undefined,
				"Browser.setDownloadBehavior",
				{ behavior: "deny", browserContextId: context },
				nothing
			)
			.pipe(Effect.mapError(browserFailed))
		yield* Effect.acquireRelease(
			Effect.sync(() => [cdp.hear(heard), setting.doorman.claim(context, attached)]),
			(offs) => Effect.sync(() => Arr.forEach(offs, (off) => off()))
		)
		const permitted = (name: string, state: string) =>
			cdp
				.send(
					undefined,
					"Browser.setPermission",
					{ permission: { name }, setting: state, browserContextId: context },
					nothing
				)
				.pipe(Effect.mapError(browserFailed))
		const allowed = (what: Permission, answer: Answer) =>
			Effect.suspend(() => {
				answers = { ...answers, [what]: answer }
				return permitted(PERMISSIONS[what], SETTINGS[answer])
			})
		if (device.app === "timeback") {
			yield* Effect.forEach(Rec.keys(PERMISSIONS), (what) => allowed(what, "granted"), {
				discard: true
			})
			yield* Effect.forEach(TIMEBACK_ALSO, (name) => permitted(name, "granted"), {
				discard: true
			})
		}

		const evaluate = <A>(realm: Realm, expression: string, as: Schema.Codec<A, unknown>) =>
			Effect.gen(function* () {
				const failed = (message: string) =>
					CdpFailed.make({ method: "Runtime.evaluate", ended: false, message })
				const left = failed("the page is on its way to another document")
				if (realm.leaving) {
					return yield* left
				}
				const reply = yield* unlessLeft(
					realm,
					answered(
						realm,
						"Runtime.evaluate",
						{ expression, awaitPromise: true, returnByValue: true },
						Evaluated
					),
					left
				)
				if (reply.exceptionDetails !== undefined) {
					const { exception, text } = reply.exceptionDetails
					return yield* failed(exception?.description ?? text)
				}
				return yield* Effect.mapError(Schema.decodeUnknownEffect(as)(reply.result.value), (error) =>
					failed(error.message)
				)
			})
		/** A setting for the realm, seen taken: at once, or by the document it is on its way to, before that one runs. */
		const posted = (realm: Realm, method: string, params: Readonly<Record<string, unknown>>) =>
			Effect.suspend(() => {
				if (realm.leaving || (realm.kind === "worker" && isStopped(realm))) {
					cdp.tell(realm.session, method, params)
					return Effect.void
				}
				const sending = Effect.exit(cdp.send(realm.session, method, params, nothing))
				return Effect.asVoid(unlessLeft(realm, sending, Effect.void))
			})
		/** Chrome counts a cookie's end by the machine's clock, so each ends as much sooner as the case's went on. */
		const older = (now: number) =>
			Effect.gen(function* () {
				const by = now - aged
				aged = now
				if (!aging || by <= 0) {
					return
				}
				const { cookies } = yield* cdp.send(
					undefined,
					"Storage.getCookies",
					{ browserContextId: context },
					Cookies
				)
				yield* cdp.send(
					undefined,
					"Storage.setCookies",
					{
						browserContextId: context,
						cookies: Arr.map(
							Arr.filter(cookies, ({ expires }) => expires > 0),
							({ domain, expires, ...cookie }) => ({
								...cookie,
								...(Str.startsWith(".")(domain) ? { domain } : { url: `http://${domain}` }),
								expires: expires - by / 1_000
							})
						)
					},
					nothing
				)
			}).pipe(Effect.ignore)
		/** The realm's next document begins at the case's instant, with chance of its own. */
		const renewed = (realm: Realm): Effect.Effect<void, CdpFailed> =>
			Effect.gen(function* () {
				const source = startOf(realm)
				if (
					realm.leaving ||
					realm.started === source ||
					(realm.kind !== "page" && realm.kind !== "iframe")
				) {
					return
				}
				const old = realm.start
				realm.started = source
				const method = "Page.addScriptToEvaluateOnNewDocument"
				const { identifier } = yield* unlessLeft(
					realm,
					cdp.send(realm.session, method, { source: `${setting.planted}\n;${source}` }, Added),
					CdpFailed.make({ method, ended: false, message: "left" })
				)
				realm.start = identifier
				cdp.tell(realm.session, "Page.removeScriptToEvaluateOnNewDocument", { identifier: old })
			})

		/** Tell a realm what it has nothing to say to; a stopped worker hears it all, in order, as its page goes on. */
		const hears = (realm: Realm, expression: string): Effect.Effect<void, CdpFailed> =>
			Effect.suspend(() => {
				if (realm.kind !== "worker" || !isStopped(realm)) {
					return Effect.asVoid(evaluate(realm, expression, nothing))
				}
				cdp.tell(realm.session, "Runtime.evaluate", { expression })
				return Effect.void
			})

		/** Chrome's word on which of its page's frames a realm is, for that page to know it by. */
		const named = (realm: Realm, parent: Realm): Effect.Effect<void, CdpFailed> =>
			Effect.gen(function* () {
				if (realm.named) {
					return
				}
				const { backendNodeId } = yield* cdp.send(
					parent.session,
					"DOM.getFrameOwner",
					{ frameId: realm.target },
					Owner
				)
				const { object } = yield* cdp.send(
					parent.session,
					"DOM.resolveNode",
					{ backendNodeId },
					Resolved
				)
				yield* cdp.send(
					parent.session,
					"Runtime.callFunctionOn",
					{
						objectId: object.objectId,
						functionDeclaration: `function () { ${PLANTED}.names(this, ${jsonOf(realm.target)}) }`
					},
					nothing
				)
				realm.named = true
			})
		/** Whether anyone sees a realm drawn, once a frame has heard its page and its page the frame. */
		const drawn = (realm: Realm): Effect.Effect<boolean> => {
			const { parent } = realm
			return parent === undefined
				? Effect.succeed(true)
				: Effect.andThen(
						unlessLeft(parent, named(realm, parent), Effect.void),
						Effect.suspend(() =>
							realm.leaving || !realm.placed || realm.gone !== undefined
								? Effect.succeed(false)
								: evaluate(parent, `${PLANTED}.flushed(${jsonOf(realm.target)})`, Schema.Boolean)
						)
					).pipe(Effect.orElseSucceed(() => false))
		}

		const unrest = (): string | undefined => {
			const all = living()
			const still = new Set(
				Arr.flatMap(all, (realm) =>
					isStopped(realm) ? Arr.map([...realm.open.values()], (one) => one.url) : []
				)
			)
			const lines = Arr.filter(proxy.lines(), (line) => !still.has(line.url))
			const open = Arr.filter(
				Arr.flatMap(all, (realm) => [...realm.open.values()]),
				(one) => !still.has(one.url)
			)
			const unread = Arr.flatMap(all, (realm) => (realm.leaving ? [] : realm.report.unread))
			/** The answers that reached a page on its way to another document, which Chrome lets nobody ask any more what it reads. */
			const parting = Arr.flatMap(all, (realm) =>
				realm.leaving
					? Arr.filter([...realm.open.values()], (one) => one.answered && one.type !== "Document")
					: []
			)
			if (awaited > 0) {
				return "the last word of a document that ended is on its way"
			}
			/** How many of an address's answers its page has and leaves unread: they come no further before it reads on. */
			const kept = (url: string): number =>
				Math.min(
					Arr.filter(unread, (one) => one === url).length,
					Arr.filter(open, (one) => one.url === url && one.answered && !Arr.contains(parting, one))
						.length
				) + Arr.filter(parting, (one) => one.url === url).length
			const passing = proxy.passing()
			if (
				Arr.some(passing, (url) => Arr.filter(passing, (one) => one === url).length > kept(url))
			) {
				return "an answer is on its way"
			}
			const urls = new Set([
				...Arr.map(open, (one) => one.url),
				...Arr.map(lines, (line) => line.url)
			])
			for (const url of urls) {
				const here = Arr.filter(lines, (line) => line.url === url)
				const there = Arr.filter(open, (one) => one.url === url)
				const missing = there.length - here.length
				if (missing > 0) {
					const held = (holding.get(url) ?? 0) + kept(url) >= missing
					const cached =
						here.length > 0 &&
						Arr.every(there, (one) => one.method === "GET" && one.way === "whole")
					if (!held && !cached && !proxy.crowded(url)) {
						return `a request for ${url} is on its way`
					}
				}
				if (missing < 0 && !lasting.has(url)) {
					return `a request for ${url} is ending`
				}
				const sums = (of: (line: Readonly<{ up: number; down: number }>) => number) =>
					Arr.reduce(here, 0, (sum, one) => sum + of(one)) -
					Arr.reduce(there, 0, (sum, one) => sum + of(one))
				if (
					Arr.some(here, (line) => line.way !== "whole") &&
					(Arr.filter(here, (line) => line.way !== "whole").length >
						Arr.filter(there, (one) => one.answered).length ||
						sums((one) => one.down) !== 0 ||
						(Arr.some(here, (line) => line.way === "socket") && sums((one) => one.up) !== 0))
				) {
					return `what ${url} streams is on its way`
				}
			}
			for (const url of lasting.keys()) {
				if (
					!outside(url) &&
					(sent.get(url) ?? 0) > proxy.arrived(url) &&
					!Arr.some(lines, (line) => line.url === url) &&
					!proxy.crowded(url)
				) {
					return `a request for ${url} outlives its page and is on its way`
				}
			}
			const blocked = Arr.some(open, (one) => !LOOSE.has(one.type))
			for (const realm of all) {
				if (!realm.placed) {
					return "a frame is on its way into its page"
				}
				if (realm.loading.size > 0 && !blocked) {
					return "a page is loading"
				}
				if (realm.report.workers > realm.workers) {
					return "a worker is starting"
				}
				if (
					Arr.some(
						realm.report.loading,
						(url) => (holding.get(url) ?? 0) === 0 && (url === "" || !proxy.crowded(url))
					)
				) {
					return "a sound or a picture is loading"
				}
			}
			const tabs = Arr.filter([...realms.values()], (realm) => realm.kind === "page")
			for (const tab of tabs) {
				const beside = Arr.filter(tabs, (other) => other.window === tab.window)
				const seen = Arr.filter(beside, (other) => other.seen).length
				if (
					tab.window === undefined ||
					(!Arr.some(beside, (other) => other.leaving || other.frozen) &&
						seen !== (away.has(tab.window) ? 0 : 1))
				) {
					return "a tab is coming to the front or leaving it"
				}
			}
			if (Arr.some(all, (realm) => realm.kind === "page")) {
				for (const version of versions.values()) {
					const realm = byTarget.get(version.targetId ?? "")
					const alone = !Arr.some(
						[...versions.values()],
						(other) =>
							other.registrationId === version.registrationId &&
							(other.status === "activated" || other.status === "activating")
					)
					const moving =
						version.status === "new" ||
						version.status === "installing" ||
						version.status === "activating" ||
						(version.status === "installed" && alone)
					if (moving && (realm === undefined || realm.report.extended === 0)) {
						return `a service worker is ${version.status}`
					}
				}
			}
			return undefined
		}

		return {
			context,
			bounds,
			device,
			proxy,
			realms: living,
			unrest,
			evaluate,
			take,
			set: (now) =>
				Effect.andThen(
					older(now),
					everywhere((realm) =>
						Effect.andThen(renewed(realm), hears(realm, `${PLANTED}?.set(${jsonOf(now)})`))
					)
				),
			settle: (realm, frame) =>
				Effect.gen(function* () {
					if (refusal !== undefined) {
						return yield* Effect.die(new Error(refusal))
					}
					if (isStopped(realm)) {
						realm.report = { ...realm.report, next: Option.none(), loading: [] }
						return
					}
					if (realm.kind === "page" && realm.window === undefined) {
						realm.window = yield* cdp
							.send(undefined, "Browser.getWindowForTarget", { targetId: realm.target }, Windowed)
							.pipe(
								Effect.map(({ windowId }) => windowId),
								Effect.orElseSucceed(() => -1)
							)
					}
					const report = yield* renewed(realm).pipe(
						Effect.andThen(drawn(realm)),
						Effect.flatMap((seen) =>
							evaluate(
								realm,
								`${PLANTED}?.settle(${jsonOf(frame)}, ${jsonOf(seen)}) ?? ${jsonOf(jsonOf({ ...NOT_YET, next: null }))}`,
								Report
							)
						),
						Effect.exit
					)
					if (Exit.isSuccess(report)) {
						realm.report = report.value
						dropped += report.value.unsaid
					} else {
						realm.report = { ...realm.report, next: Option.none() }
					}
				}),
			answer: (what, answer) =>
				Effect.gen(function* () {
					yield* allowed(what, answer)
					yield* everywhere((realm) => hears(realm, `${PLANTED}?.answer(${jsonOf(answers)})`))
					signal.bump()
				}),
			equip: (one) =>
				Effect.suspend(() => {
					gear = one.state === "stopped" ? gear : { ...gear, [one.kind]: one.state }
					const ended = one.state === "stopped" ? one.kind : ""
					return everywhere((realm) =>
						hears(realm, `${PLANTED}?.equip(${jsonOf(gear)}, ${jsonOf(ended)})`)
					).pipe(Effect.andThen(Effect.sync(() => signal.bump())))
				}),
			put: (realm, state) =>
				Effect.suspend(() => {
					const { window } = realm
					if (window === undefined || (state === "normal" && !away.has(window))) {
						return Effect.void
					}
					if (state === "minimized") {
						away.add(window)
					} else {
						away.delete(window)
					}
					return Effect.ignore(
						cdp.send(
							undefined,
							"Browser.setWindowBounds",
							{ windowId: window, bounds: { windowState: state } },
							nothing
						)
					)
				}),
			network: (state) =>
				Effect.suspend(() => {
					online = state.kind !== "off"
					const saying = everywhere((realm) =>
						posted(realm, "Network.overrideNetworkState", conditionsOf(online))
					)
					const set = Effect.sync(() => proxy.network(state))
					return online ? Effect.andThen(set, saying) : Effect.andThen(saying, set)
				}),
			resize: (realm, width, height) =>
				Effect.suspend(() => {
					metrics = { width, height }
					return posted(realm, "Emulation.setDeviceMetricsOverride", metricsOf())
				}),
			trouble: () => {
				const unnamed = Arr.filter(
					proxy.refused(),
					(address) => !Arr.some([...asked], (url) => Str.startsWith(address)(url))
				)
				const home = (address: string): boolean =>
					Arr.some(CHROMES_OWN, (own) => Str.endsWith(own)(new URL(address).hostname))
				return {
					console,
					dropped,
					uncaught,
					crashes,
					egress: Arr.dedupe([
						...Arr.filter([...asked], outside),
						...Arr.filter(unnamed, (address) => !home(address))
					]),
					sealed: Arr.filter(unnamed, home).length,
					failed: proxy.failed()
				}
			}
		}
	})
