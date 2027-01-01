/**
 * The contract of the browser layer (browser/browser.ts), as the walks of an app see it.
 *
 * One case = one `Case`: its own browser contexts, origin, proxy, clock, seed, server state. Nothing here can name a
 * thing another case can change: what is shared crosses as JSON from a `RunNeed` (once per run, read-only), and
 * everything else is made by `Stand.begin` in the case's scope and dies with it.
 */
import type { NodeServices } from "@effect/platform-node/NodeServices"
import { type Array as Arr, type Effect, type Option, Schema, type Scope } from "effect"
import type { CdpFailed } from "#browser/cdp.ts"
import type { NeedFailed, RunNeed } from "#property.ts"

/**
 * Something that lives by the case's clock: a page, a worker, a service worker, the app's server, the database clone,
 * a pretend outside service. The layer joins its own realms by itself; a `Server` gives its own (`Served.parties`).
 */
export type Party = Readonly<{
	name: string
	/** Move to `now` (never backwards) and start everything due by then. */
	set: (now: number) => Effect.Effect<void, PartyFailed>
	/** When its next timer is due; none when it holds no timer. A database clock holds none. */
	next: Effect.Effect<Option.Option<number>, PartyFailed>
	/**
	 * Wait until nothing it started is still running, then answer how many pieces of work it has done since it began
	 * (a counter that only grows). The case is settled when one whole round over all parties changes no counter. It
	 * waits on completion, never on a duration. A party that runs nothing by itself answers 0. A server with sockets
	 * first lets its event loop turn, so that it has read what came to them, and counts that.
	 */
	settle: Effect.Effect<number, PartyFailed>
}>

/** The case's one clock. It stands still; only the case moves it. All parties see the same instant. */
export type Clock = Readonly<{
	/** The instant every case starts at, unless its `Beginning` says another. */
	now: Effect.Effect<number>
	/** Let time pass: visits every instant at which any party has a timer due, in order, and settles at each. */
	advance: (by: number) => Effect.Effect<void, PartyFailed>
	/** A closed lid: jump, and only then fire what fell due meanwhile, once, late. */
	leap: (by: number) => Effect.Effect<void, PartyFailed>
	/**
	 * Lets `by` go by while nobody does anything at a page. What the network holds and what a party waits for comes at its
	 * moment; a page's own timers run late, as on a busy device, by a sixtieth of `by` and never by more than five seconds,
	 * and together; in the last half second they run to the moment. For the long waits of a visit, whose every tick would be
	 * a round over the whole case.
	 */
	passes: (by: number) => Effect.Effect<void, PartyFailed>
	/** Let all that is due now finish. Every action of a `Page` ends with this by itself. */
	settle: Effect.Effect<void, PartyFailed>
}>

/**
 * What decides everything the walk's drawn steps do not: order of answers, latencies, faults, ids. Drawn with the case
 * (`chance`), so the replay token alone brings back the whole run. One named stream per user of it, so a new user
 * shifts nobody else's numbers.
 */
export type Seed = Readonly<{
	stream: (name: string) => Stream
	/** 128 deterministic bits as a UUID, for what must be unique inside the case. */
	uuid: (name: string) => string
}>

/** A stream's next number, whole, from 0 up to but not including `bound`. */
export type Stream = Readonly<{ below: (bound: number) => number }>

/** The origin of every case's page: a secure context, and an address only the case's own network knows. */
export const ORIGIN = "http://case.localhost"

/** What the layer gives a server that begins a case. */
export type Own = Readonly<{
	/** Unique in the run, `[a-z0-9-]`. Every request carries `x-case: <id>`; nothing the page shows holds it. */
	id: string
	seed: Seed
	/** The case's first instant: start your database clock and fakes at it. */
	start: number
	/** The case's own empty directory. */
	directory: string
	/**
	 * Say that a child process of yours listens at a loopback port, before you connect to it: a connection to a port the
	 * worker was not told of keeps the property's verdict out of the cache. A server inside the worker's own process, and
	 * the ports of `Served`, need nothing.
	 */
	serves: (port: number) => Effect.Effect<void, never, Scope.Scope>
	/**
	 * The address the page shows, the same for every case, so a run and its replay read alike to the byte. Only the
	 * case's own browser finds it: at `Served.port`.
	 */
	origin: string
}>

/** What one case talks to. */
export type Served<H> = Readonly<{
	/** Loopback port the page's own origin is answered from: the case's own server, or a shared stateless one. */
	port: number
	/**
	 * Outside origins the app names in the page (`https://api.clever.com`) → the loopback port of this case's pretend
	 * service. Any other address is refused and becomes an `Egress` fact.
	 */
	routes: ReadonlyMap<string, number>
	/**
	 * How many of the case's requests stand unanswered now because they wait for the case's clock (a long poll): the
	 * layer waits for every other. It is asked again for as long as one is neither answered nor
	 * said to wait, so a server may take its time to find that one does. A server that never does
	 * so says `Effect.succeed(0)`.
	 */
	waiting: Effect.Effect<number, PartyFailed>
	parties: ReadonlyArray<Party>
	/** What the walk may ask: a client of the case's database clone, the fakes' journals. */
	handle: H
}>

/**
 * A server, as a value. `shared` is made ONCE per run in the runner's process (a production build, a stateless server
 * process, a sealed template database, a cluster) and reaches the cases as JSON only, so no live object is shared.
 * `begin` makes, per case and in its scope, everything the case can change. Rule for a shared process: it keeps no
 * state of its own between requests and finds the case's state by `x-case`.
 */
export interface Server<S, H> {
	readonly key: string
	/** CPU milliseconds the worker's own opening may take, with evidence, as for every `Need`. */
	readonly budget: number
	readonly shared: RunNeed<S>
	/**
	 * Files and directories, absolute, the verdicts rest on beside the property's own imports: the build's, a fake's
	 * data. A verdict kept in the cache falls when one of them changes.
	 */
	readonly reads: (shared: S) => ReadonlyArray<string>
	/** Once per worker: warm things (a pool of clones). Its effect runs once per case. */
	readonly open: (
		shared: S
	) => Effect.Effect<
		(own: Own) => Effect.Effect<Served<H>, NeedFailed, Scope.Scope>,
		NeedFailed,
		Scope.Scope | NodeServices
	>
}

export type Stand<H> = Readonly<{
	/** Begin the case. Called once, in the walk's `real`, with the drawn chance. */
	begin: (beginning: Beginning) => Effect.Effect<Case<H>, NeedFailed, Scope.Scope>
}>

export type Beginning = Readonly<{ chance: number; start: number }>

export type Case<H> = Readonly<{
	id: string
	origin: string
	seed: Seed
	clock: Clock
	browser: Browser
	server: H
}>

/** The case's browser: people, each with an empty profile of their own. A walk of teacher and student takes two. */
export type Browser = Readonly<{
	person: (device: Device) => Effect.Effect<Person, BrowserFailed, Scope.Scope>
}>

/**
 * What a person sits at, and what they hold: `hands: "touch"` makes every act a finger's, real touch events, and
 * `pointer: coarse` true; `"pen"` makes every pointer a pen's, with its pressure, on a screen that takes fingers too.
 */
export type Device = Readonly<{
	width: number
	height: number
	scale: number
	hands: "mouse" | "touch" | "pen"
	timezone: string
	language: string
	/** How far its own clock is ahead of the case's, in milliseconds, behind where negative: what a page reads as the time of day. */
	ahead: number
	/**
	 * What shows the page: Chrome, or the TimeBack desktop app, as the page can tell it (browser/desktop.js): its user
	 * agent, everything permitted unasked, the screen shared without a picker, no full screen, no `prompt`, and a page
	 * that asks before it is left keeps its person there. The engine under both is the Chrome the walk runs in.
	 */
	app: App
}>

export type App = "chrome" | "timeback"

export type Person = Readonly<{
	/** Open a tab at a path of the case's origin (`/exam/1`), or at a whole address of `routes`, and settle. A second tab is
	 * a second call. */
	tab: (path: string) => Effect.Effect<Page, BrowserFailed | PartyFailed>
	/** Set cookies on the case's origin before the first tab: a signed-in start. */
	carry: (cookies: ReadonlyArray<Cookie>) => Effect.Effect<void, BrowserFailed>
	permission: (what: Permission, answer: Answer) => Effect.Effect<void, BrowserFailed>
	network: (state: Network) => Effect.Effect<void, BrowserFailed | PartyFailed>
	/** Change one of the person's devices; what is live shows it at once. At first camera and microphone work. */
	equip: (gear: Gear) => Effect.Effect<void, PartyFailed>
	/** Tabs open now, in order of opening: also those the app itself opened. */
	tabs: Effect.Effect<ReadonlyArray<Page>>
	/** Everything that went wrong so far, in all tabs, workers and service workers of this person. */
	trouble: Effect.Effect<Trouble>
	/** Close the browser and open it again: tabs gone, cookies and storage kept. */
	reopen: Effect.Effect<void, BrowserFailed | PartyFailed>
}>

export type Cookie = Readonly<{ name: string; value: string; httpOnly: boolean }>
export type Permission = "camera" | "microphone" | "screen" | "clipboard" | "notifications"
/**
 * What was granted and is taken back ends what a page has by it, and all it was given in the same answer, as Chrome
 * 159 does; `blocked` leaves that be. `ask` = the question stands unanswered, as every one does until the case answers it. `blocked` = the operating
 * system says no, not the person. For `screen`, `denied` = the person closed the picker; no picker is ever shown: the
 * layer answers in the words Chrome 156, Chrome 159 and Edge gave.
 */
export type Answer = "granted" | "denied" | "blocked" | "ask"

/**
 * What stands at the person's desk, and how it does. `blank`: a covered lens, a silent microphone. `muted`: shut by the
 * computer's own switch, so what a page has of it says it is muted, gives nothing, and lives on. `busy`: another app
 * holds it, so a page that asks is told it cannot start. `absent`: unplugged, which ends what a page has of it. For the
 * screen, which surface the person picks when they share; `stopped` = they end the share by the browser's own button.
 * `screens`: how many stand there, which is one until the case plugs another in.
 */
export type Gear =
	| Readonly<{
			kind: "camera" | "microphone"
			state: "works" | "blank" | "muted" | "busy" | "absent"
	  }>
	| Readonly<{ kind: "screen"; state: "monitor" | "window" | "browser" | "stopped" }>
	| Readonly<{ kind: "screens"; state: "one" | "two" }>

/**
 * Where a tab stands for its person. `active`: seen, with the keyboard. `aside`: seen, while another app has the
 * keyboard. `hidden`: its window is put away, with every tab in it; a page that fills the screen leaves that first. `frozen`: put away for so long that the system
 * stops it: it hears that, and then runs nothing until it is `active` again, when what fell due comes late. A closed lid
 * is a `leap` of the clock; `crash` kills.
 */
export type Standing = "active" | "aside" | "hidden" | "frozen"

/**
 * A person's network. `back`: answers come at once, the order of those in flight together drawn from the seed. `off`:
 * `navigator.onLine` false, open sockets cut, new requests refused. `slow`: each answer to a document, a fetch or a
 * form is held until the case's clock has moved on by a latency drawn from `from`..`to`, in milliseconds, and the
 * request itself by one from `up`, where that is given: so it reaches the server after it was sent. `deaf`:
 * requests reach the server and the answers are lost, the double-submit fault.
 */
export type Network =
	| Readonly<{ kind: "back" }>
	| Readonly<{ kind: "off" }>
	| Readonly<{
			kind: "slow"
			from: number
			to: number
			up?: Readonly<{ from: number; to: number }>
	  }>
	| Readonly<{ kind: "deaf" }>

/**
 * What a person points at: always by what is seen, in the page or in any frame in it. Exactly one visible match, or
 * `CannotAct`; `nth` takes the `at`-th of several, from 0, in document order, a frame's own where the frame stands.
 */
export type Target =
	| Readonly<{ kind: "role"; role: string; name: string }>
	| Readonly<{ kind: "label"; label: string }>
	| Readonly<{ kind: "text"; text: string }>
	| Readonly<{ kind: "css"; selector: string }>
	| Readonly<{ kind: "within"; outer: Target; inner: Target }>
	| Readonly<{ kind: "nth"; at: number; of: Target }>

/**
 * A tab. Actions are the browser's own input events at the target's centre, after a hit test: what a person could not
 * hit fails with `CannotAct`, at once, with no waiting for it to appear, and so does an act in a tab that is not seen. Each action settles before and after, at the
 * same instant: no time passes unless the case's clock is moved.
 */
export type Page = Readonly<{
	click: (at: Target) => Act
	/** Two clicks with nothing settled between them. */
	doubleClick: (at: Target) => Act
	/** A finger, on a `touch` device. */
	tap: (at: Target) => Act
	/** Focus the field by a click, then one key event per character. Adds to what stands there. */
	type: (into: Target, text: string) => Act
	/** Mouse or finger down on `from`, moves in `steps`, up on `to`. A finger begins no HTML drag: that takes a long press. */
	drag: (from: Target, to: Target, steps: number) => Act
	/** One stroke of the pointer over the element, drawn or written: down at the first point, up at the last. */
	stroke: (on: Target, path: Arr.NonEmptyReadonlyArray<Spot>) => Act
	/** One key or chord on the focused element: `"Enter"`, `"Tab"`, `"Control+z"`. */
	key: (chord: string) => Act
	scroll: (at: Target, by: Readonly<{ x: number; y: number }>) => Act
	/** Type an address: a path of the case's origin, or a whole one. */
	go: (path: string) => Act
	back: Act
	reload: Act
	/** Bring this tab to the front; the person's other tabs become hidden. */
	front: Act
	/** Leave the tab, come back to it, or let the system stop it. */
	stand: (where: Standing) => Act
	/** Close the tab, unload handlers and beacons included. */
	close: Act
	/** The fault: kill the tab's process. `reload` brings it back, as for a person. */
	crash: Act
	resize: (width: number, height: number) => Act

	/** All the page shows now, settled. */
	look: Effect.Effect<Look, PageGone | PartyFailed>
	/**
	 * The one way to wait: settle, test, else advance the CASE's clock to the next due timer, up to `within`. Past it,
	 * or once no timer is left, `NotReached` with the last look. A wall-clock wait cannot be written.
	 */
	until: (
		what: string,
		holds: (look: Look) => boolean,
		within: number
	) => Effect.Effect<Look, NotReached | PageGone | PartyFailed>
	/**
	 * For a law only: an expression read in the page, decoded. Not a way to act. A promise it gives is waited for, with
	 * what that asks of the network; nothing moves the clock for it.
	 */
	read: <A>(
		expression: string,
		as: Schema.Codec<A, Schema.Json>
	) => Effect.Effect<A, PageGone | PartyFailed | ReadFailed>
	/**
	 * For a film only: what the tab shows now, settled, as Chrome draws it. Nothing is judged by it and it moves nothing.
	 * A tab nobody sees is not drawn: `CannotAct`.
	 */
	picture: Effect.Effect<Picture, CannotAct | PageGone | PartyFailed>
}>

/** One picture of a tab, and where the person last pointed in it, which Chrome does not draw. Pixels of the page. */
type Picture = Readonly<{ jpeg: Uint8Array; pointed: Option.Option<Point> }>

/** A place in the tab's window, in its pixels from the upper left corner. */
export type Point = Readonly<{ x: number; y: number }>

/** A place in an element, as shares of its width and height from its upper left corner. */
export type Spot = Readonly<{ x: number; y: number }>

export type Act = Effect.Effect<void, CannotAct | PageGone | PartyFailed>

const Seen = Schema.Struct({
	role: Schema.String,
	name: Schema.String,
	/** What a field holds, the number a slider or a meter of the page's own says it stands at, or the words of a drop-down of its own. */
	value: Schema.OptionFromNullOr(Schema.String),
	/** Whether it stands chosen: a box or a radio checked, a button pressed, a tab or a cell selected; none where it says neither. */
	checked: Schema.OptionFromNullOr(Schema.Boolean),
	disabled: Schema.Boolean,
	focused: Schema.Boolean,
	/** Whether a click at its centre would reach it with the page as it stands: an act on one out of the screen, or under a bar that stays, scrolls to it first. */
	reachable: Schema.Boolean,
	box: Schema.Struct({
		x: Schema.Finite,
		y: Schema.Finite,
		width: Schema.Finite,
		height: Schema.Finite
	})
})
export type Seen = typeof Seen.Type

/** The visible facts of a page and of the frames in it, as plain data. A gone page has none: it is `PageGone`. */
export const Look = Schema.Struct({
	/** Path and query, without the origin. */
	path: Schema.String,
	title: Schema.String,
	/** Visible text as a person reads it, white space collapsed. */
	text: Schema.String,
	/** Everything with a role a person can see, in document order. */
	nodes: Schema.Array(Seen),
	/** The text of every `data-fact="name"` element that is not hidden, by name: what an app states for its laws. */
	facts: Schema.Record(Schema.String, Schema.String),
	/** Visible elements whose content is cut off, or that stick out of the screen. */
	overflows: Schema.Array(
		Schema.Struct({
			element: Schema.String,
			axis: Schema.Literals(["x", "y"]),
			by: Schema.Finite
		})
	),
	visibility: Schema.Literals(["visible", "hidden"])
})
export type Look = typeof Look.Type

/** Facts a law can judge. Never raised by the layer itself: `trouble` is empty is the walk's law to state. */
export type Trouble = Readonly<{
	/** `console.error`, `console.warn` and the browser's own complaints. At most 1,000 kept; `dropped` counts the rest. */
	console: ReadonlyArray<Readonly<{ level: "error" | "warning"; text: string; where: string }>>
	dropped: number
	/** Uncaught exceptions and unhandled rejections. */
	uncaught: ReadonlyArray<Readonly<{ text: string; where: string }>>
	/** Tabs whose process died without `Page.crash`. */
	crashes: ReadonlyArray<string>
	/** Addresses outside the case that a page, a worker or a service worker asked for, and was refused. */
	egress: ReadonlyArray<string>
	/** Chrome's own calls home, refused the same way: a count, no fault of the app's. */
	sealed: number
	/** Answers of 400 and above. */
	failed: ReadonlyArray<Readonly<{ method: string; path: string; status: number }>>
}>

/** A person could not do that. */
export class CannotAct extends Schema.TaggedError<CannotAct, { readonly brand: unique symbol }>()(
	"CannotAct",
	{
		target: Schema.String,
		why: Schema.Literals(["absent", "several", "hidden", "covered", "disabled", "outside"]),
		message: Schema.String
	}
) {}
/**
 * The tab is closed, its process died, or it is on its way to another document that the network still holds: Chrome
 * lets nobody into the old one then. `until` waits such a way out.
 */
export class PageGone extends Schema.TaggedError<PageGone, { readonly brand: unique symbol }>()(
	"PageGone",
	{ why: Schema.Literals(["closed", "crashed", "leaving"]), message: Schema.String }
) {}
/** What a walk waited for did not come within the time of the case it gave. */
export class NotReached extends Schema.TaggedError<NotReached, { readonly brand: unique symbol }>()(
	"NotReached",
	{ what: Schema.String, last: Schema.Option(Look), message: Schema.String }
) {}
/** Something that lives by the case's clock could not follow it. */
export class PartyFailed extends Schema.TaggedError<
	PartyFailed,
	{ readonly brand: unique symbol }
>()("PartyFailed", { party: Schema.String, message: Schema.String }) {}
/** An expression a law reads in the page threw, or gave what its schema does not read. */
export class ReadFailed extends Schema.TaggedError<ReadFailed, { readonly brand: unique symbol }>()(
	"ReadFailed",
	{ message: Schema.String }
) {}
/** Chrome itself, not the page: fails the case. */
export class BrowserFailed extends Schema.TaggedError<
	BrowserFailed,
	{ readonly brand: unique symbol }
>()("BrowserFailed", { message: Schema.String }) {}

/** Chrome's refusal, or its end, as the failure of the case it is. */
export const browserFailed = (failure: CdpFailed): BrowserFailed =>
	BrowserFailed.make({ message: `${failure.method}: ${failure.message}` })

/** What `real` of a walk may fail with, in one name. */
export type WalkFailed =
	| CannotAct
	| PageGone
	| NotReached
	| PartyFailed
	| ReadFailed
	| BrowserFailed
	| NeedFailed
