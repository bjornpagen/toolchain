import { Array as Arr, Effect, Fiber, Option, Schema, String as Str } from "effect"
import { type Cdp, type CdpFailed, jsonOf, nothing } from "#browser/cdp.ts"
import type { Moving } from "#browser/clock.ts"
import { type Browsing, PLANTED, type Realm } from "#browser/person.ts"
import type { Signal } from "#browser/signal.ts"
import {
	BrowserFailed,
	CannotAct,
	Look,
	NotReached,
	ORIGIN,
	type Page,
	PageGone,
	type PartyFailed,
	type Point,
	ReadFailed,
	type Standing,
	type Target
} from "#browser/types.ts"

/**
 * A tab, in a person's hands: every act is the browser's own input event at the place the page itself says the target
 * is, after a hit test there, and comes to rest before and after at one instant of the case.
 */

export type Sitting = Readonly<{
	cdp: Cdp
	clock: Moving
	person: Browsing
	signal: Signal
}>

/** Where one is in its realm's window and where the finger goes on it, or why it cannot (realm.js reach). */
const Place = Schema.Struct({
	box: Schema.Struct({
		x: Schema.Finite,
		y: Schema.Finite,
		width: Schema.Finite,
		height: Schema.Finite
	}),
	point: Schema.Struct({ x: Schema.Finite, y: Schema.Finite }),
	scrolled: Schema.Boolean
})
type Place = typeof Place.Type
const Reached = Schema.fromJsonString(
	Schema.Union([
		Place,
		Schema.Struct({ why: Schema.Literals(["hidden", "covered", "disabled", "outside"]) })
	])
)
/** What a simple target names in one realm, and the realm's frames among them, in document order (realm.js find). */
const Finds = Schema.fromJsonString(
	Schema.Struct({
		at: Schema.Finite,
		frame: Schema.NullOr(Schema.String),
		seen: Schema.Boolean
	}).pipe(Schema.Array)
)
/** An element of one of the tab's realms, by its place among all that one shows. */
type Found = Readonly<{ realm: Realm; at: number; seen: boolean }>
const Shown = Schema.fromJsonString(Look)

const History = Schema.Struct({
	currentIndex: Schema.Finite,
	entries: Schema.Array(Schema.Struct({ id: Schema.Finite, url: Schema.String }))
})

type Simple = Exclude<Target, Readonly<{ kind: "within" | "nth" }>>

/** A target in words, as a report names it. */
const named = (target: Target): string => {
	switch (target.kind) {
		case "role":
			return `${target.role} "${target.name}"`
		case "label":
			return `field "${target.label}"`
		case "text":
			return `text "${target.text}"`
		case "css":
			return target.selector
		case "within":
			return `${named(target.inner)} in ${named(target.outer)}`
		case "nth":
			return `${named(target.of)}, number ${String(target.at)}`
	}
}

/** Where every tab begins, which its person never saw. */
const BLANK = "about:blank"

const MODIFIERS: ReadonlyMap<string, number> = new Map([
	["Alt", 1],
	["Control", 2],
	["Meta", 4],
	["Shift", 8]
])

/** The keys that are no letter: what each types, if anything, and its Windows key code, which pages still read. */
const KEYS: ReadonlyMap<string, Readonly<{ code: number; text: string }>> = new Map([
	["Enter", { code: 13, text: "\r" }],
	["Tab", { code: 9, text: "" }],
	["Backspace", { code: 8, text: "" }],
	["Delete", { code: 46, text: "" }],
	["Escape", { code: 27, text: "" }],
	["ArrowLeft", { code: 37, text: "" }],
	["ArrowUp", { code: 38, text: "" }],
	["ArrowRight", { code: 39, text: "" }],
	["ArrowDown", { code: 40, text: "" }],
	["Home", { code: 36, text: "" }],
	["End", { code: 35, text: "" }],
	["PageUp", { code: 33, text: "" }],
	["PageDown", { code: 34, text: "" }],
	["Shift", { code: 16, text: "" }]
])

/** The keys of a US keyboard that type a sign, with the one each types under Shift, by name and Windows key code. */
const SIGNS: ReadonlyArray<readonly [signs: string, name: string, code: number]> = [
	[" ", "Space", 32],
	["0)", "Digit0", 48],
	["1!", "Digit1", 49],
	["2@", "Digit2", 50],
	["3#", "Digit3", 51],
	["4$", "Digit4", 52],
	["5%", "Digit5", 53],
	["6^", "Digit6", 54],
	["7&", "Digit7", 55],
	["8*", "Digit8", 56],
	["9(", "Digit9", 57],
	[";:", "Semicolon", 186],
	["=+", "Equal", 187],
	[",<", "Comma", 188],
	["-_", "Minus", 189],
	[".>", "Period", 190],
	["/?", "Slash", 191],
	["`~", "Backquote", 192],
	["[{", "BracketLeft", 219],
	["\\|", "Backslash", 220],
	["]}", "BracketRight", 221],
	["'\"", "Quote", 222],
	...Arr.map(
		Str.split("ABCDEFGHIJKLMNOPQRSTUVWXYZ", ""),
		(letter, at) => [`${Str.toLowerCase(letter)}${letter}`, `Key${letter}`, 65 + at] as const
	)
]
const SHIFT = 8

/** One key's press as Chrome takes it, with the modifiers held; a sign no US key types comes as an input method's does. */
const keyed = (name: string, held: number): Readonly<Record<string, unknown>> => {
	const special = KEYS.get(name)
	if (special !== undefined) {
		return {
			modifiers: held,
			key: name,
			code: name,
			windowsVirtualKeyCode: special.code,
			...(special.text === "" ? {} : { text: special.text })
		}
	}
	const key = name === "Space" ? " " : name
	const at = Arr.findFirst(SIGNS, ([signs]) => Str.includes(key)(signs))
	const [signs, code, number] = Option.getOrElse(at, () => [key, "", 0] as const)
	return {
		modifiers: held | (Str.startsWith(key)(signs) ? 0 : SHIFT),
		key,
		code,
		windowsVirtualKeyCode: number,
		...((held & ~SHIFT) === 0 ? { text: key } : {})
	}
}

/** @limitKind quality of a film's pictures: writing stays sharp in them, at a fifth of what a lossless one weighs. */
const DRAWN = { format: "jpeg", quality: 92, optimizeForSpeed: true } as const
const Drawn = Schema.Struct({ data: Schema.Uint8ArrayFromBase64 })

/** The page a realm is, as its person's walk holds it. */
export const pageOf = (sitting: Sitting, realm: Realm): Page => {
	const { cdp, clock, person, signal } = sitting
	const gone = Effect.suspend(() =>
		realm.gone === undefined
			? Effect.void
			: PageGone.make({ why: realm.gone, message: `the tab ${realm.gone}` })
	)
	const shut = Effect.andThen(
		gone,
		Effect.suspend(() =>
			realm.leaving
				? PageGone.make({ why: "leaving", message: "the tab is on its way to another document" })
				: Effect.void
		)
	)
	/** The frames of a realm that are realms of their own and hold a document now. */
	const framesOf = (one: Realm): ReadonlyArray<Realm> =>
		Arr.filter(person.realms(), (each) => each.parent === one && each.named && !each.leaving)
	const family = (one: Realm): ReadonlyArray<Realm> => [one, ...Arr.flatMap(framesOf(one), family)]
	const aside = (away: boolean) =>
		Effect.forEach(
			family(realm),
			(one) => Effect.ignore(person.evaluate(one, `${PLANTED}.aside(${jsonOf(away)})`, nothing)),
			{ concurrency: "unbounded", discard: true }
		)
	const watched = Effect.andThen(
		shut,
		Effect.suspend(() =>
			realm.seen && !realm.frozen
				? Effect.void
				: CannotAct.make({
						target: "the tab",
						why: "hidden",
						message: "nobody sees the tab: bring it to the front first"
					})
		)
	)
	/** Nobody touches what they do not see, and a touch brings the keyboard back to the tab. */
	const reached = Effect.andThen(
		watched,
		Effect.suspend(() => aside(false))
	)
	/** Send an input or a command whose effect the case shows: a page that ends under it is what the page did. */
	const send = (method: string, params: Readonly<Record<string, unknown>>) =>
		cdp.send(realm.session, method, params, nothing).pipe(
			Effect.catch((failure) => (failure.ended ? Effect.void : Effect.die(failure))),
			Effect.asVoid
		)
	const rested = <E, F>(unless: Effect.Effect<void, F>, body: Effect.Effect<void, E>) =>
		Effect.gen(function* () {
			yield* clock.settle
			yield* unless
			yield* body
			signal.bump()
			yield* clock.settle
		})
	/** An act on what the page shows. */
	const act = <E>(body: Effect.Effect<void, E>) => rested(reached, body)
	/** An act on the tab itself, whatever it is on its way to. */
	const over = <E>(body: Effect.Effect<void, E>) => rested(gone, body)
	/** What the realm answers, or that the tab is gone; anything else is the layer's own fault. */
	const askedOf = <A>(one: Realm, expression: string, as: Schema.Codec<A, unknown>) =>
		Effect.catch(person.evaluate(one, `${PLANTED}.${expression}`, as), (failure) =>
			Effect.andThen(shut, Effect.die(failure))
		)
	/** Whether the page filled the screen, which it now leaves: the key for that is its browser's, and it hears of none. */
	const unfilled = askedOf(realm, "unfill()", Schema.Boolean)
	/** What the target names in a realm and the frames in it, or under one element of it, in document order. */
	const simple = (
		target: Simple,
		one: Realm,
		under: number | null
	): Effect.Effect<ReadonlyArray<Found>, PageGone> =>
		Effect.gen(function* () {
			const finds = yield* askedOf(one, `find(${jsonOf(target)}, ${jsonOf(under)})`, Finds)
			const found = yield* Effect.forEach(finds, ({ at, frame, seen }) =>
				frame === null
					? Effect.succeed([{ realm: one, at, seen }])
					: Option.match(
							Arr.findFirst(framesOf(one), (each) => each.target === frame),
							{
								onNone: () => Effect.succeed([]),
								onSome: (inner) =>
									Effect.map(simple(target, inner, null), (all) =>
										Arr.map(all, (each) => ({ ...each, seen: each.seen && seen }))
									)
							}
						)
			)
			return Arr.flatten(found)
		})
	const matching = (
		target: Target,
		under: Found | undefined
	): Effect.Effect<ReadonlyArray<Found>, PageGone> => {
		switch (target.kind) {
			case "within":
				return matching(target.outer, under).pipe(
					Effect.flatMap((all) =>
						Effect.forEach(
							Arr.filter(all, (outer) => outer.seen),
							(outer) => matching(target.inner, outer)
						)
					),
					Effect.map(Arr.flatten)
				)
			case "nth":
				return Effect.map(matching(target.of, under), (all) =>
					Arr.take(
						Arr.drop(
							Arr.filter(all, (one) => one.seen),
							target.at
						),
						1
					)
				)
			case "role":
			case "label":
			case "text":
			case "css":
				return simple(target, under?.realm ?? realm, under?.at ?? null)
		}
	}
	const cannot = (target: Target, why: CannotAct["why"]) =>
		CannotAct.make({ target: named(target), why, message: `${named(target)} is ${why}` })
	/**
	 * Where a person reaches the one visible match, brought on screen in every window it is in. Chrome gives a press to the
	 * frame it last drew there, so a page that holds one is drawn anew first.
	 */
	const placed = (target: Target) =>
		Effect.gen(function* () {
			const all = yield* matching(target, undefined)
			const visible = Arr.filter(all, (one) => one.seen)
			const [one] = visible
			if (one === undefined || visible.length > 1) {
				return yield* cannot(
					target,
					all.length === 0 ? "absent" : one === undefined ? "hidden" : "several"
				)
			}
			const out = (from: Realm, place: Place): Effect.Effect<Place, CannotAct | PageGone> =>
				from.parent === undefined
					? Effect.succeed(place)
					: reaching(from.parent, `through(${jsonOf(from.target)}, ${jsonOf(place)})`)
			const reaching = (
				at: Realm,
				expression: string
			): Effect.Effect<Place, CannotAct | PageGone> =>
				Effect.flatMap(askedOf(at, expression, Reached), (place) =>
					"why" in place
						? cannot(target, place.why)
						: Effect.map(out(at, place), (whole) => ({
								...whole,
								scrolled: place.scrolled || whole.scrolled
							}))
				)
			const found = yield* reaching(one.realm, `reach(${jsonOf(one.at)})`)
			if (framesOf(realm).length > 0) {
				yield* askedOf(realm, "drawn()", nothing)
			}
			if (one.realm !== realm) {
				yield* acting(one.realm)
			}
			return found
		})
	/** What a person does in a frame they do in each page that holds it. */
	const acting = (one: Realm): Effect.Effect<void, PageGone> =>
		one.parent === undefined
			? Effect.void
			: Effect.andThen(askedOf(one.parent, "acted()", nothing), acting(one.parent))
	/**
	 * The same of all of these at once. A page may answer a scroll by moving what is on it, and a person presses where a
	 * thing stands when they press: so whatever was scrolled to is looked for again once the page is at rest, until it is
	 * found without. What a page moves away each time nobody reaches.
	 */
	const aimed = (
		targets: Arr.NonEmptyReadonlyArray<Target>,
		before: ReadonlyArray<string>
	): Effect.Effect<Arr.NonEmptyReadonlyArray<Place>, CannotAct | PageGone | PartyFailed> =>
		Effect.gen(function* () {
			const places = yield* Effect.forEach(targets, placed)
			if (!Arr.some(places, ({ scrolled }) => scrolled)) {
				return places
			}
			const stood = jsonOf(places)
			if (Arr.contains(before, stood)) {
				return yield* cannot(Arr.lastNonEmpty(targets), "outside")
			}
			signal.bump()
			yield* clock.framed
			return yield* aimed(targets, [...before, stood])
		})
	const pointed = (target: Target) =>
		Effect.map(aimed([target], []), (places) => Arr.headNonEmpty(places).point)
	/** The keyboard's realm, which a key goes to. */
	const typing = (one: Realm): Effect.Effect<Realm, PageGone> =>
		Effect.gen(function* () {
			for (const inner of framesOf(one)) {
				if (yield* askedOf(one, `holds(${jsonOf(inner.target)})`, Schema.Boolean)) {
					return yield* typing(inner)
				}
			}
			return one
		})
	/** Where the person last pointed, for a picture. */
	const touched = { pointed: Option.none<Point>() }
	const pointing = (at: Point) =>
		Effect.sync(() => {
			touched.pointed = Option.some(at)
		})
	const mouse = (type: string, at: Point, more: Readonly<Record<string, unknown>>) =>
		Effect.andThen(
			pointing(at),
			send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...held, ...more })
		)
	const pen = person.device.hands === "pen"
	const held = pen ? { pointerType: "pen" } : {}
	/** What presses presses half as hard as it could, as a mouse does by its specification. */
	const down = { button: "left", buttons: 1, force: 0.5 }
	const clicks = (at: Readonly<{ x: number; y: number }>, times: ReadonlyArray<number>) =>
		inOrder([
			mouse("mouseMoved", at, {}),
			...Arr.flatMap(times, (clickCount) => [
				mouse("mousePressed", at, { ...down, clickCount }),
				mouse("mouseReleased", at, { button: "left", clickCount })
			])
		])
	const inOrder = (sends: ReadonlyArray<Effect.Effect<void>>) =>
		Effect.all(sends, { discard: true })
	const touch = (type: string, touchPoints: ReadonlyArray<Point>) =>
		Effect.andThen(
			Effect.forEach(touchPoints, pointing, { discard: true }),
			send("Input.dispatchTouchEvent", { type, touchPoints })
		)
	/**
	 * A finger put down at the first point, moved over the rest and lifted there. Each move waits for the last to be
	 * taken: Chrome makes one move of those that come while the page is at work, as many as the machine's load says.
	 */
	const stroked = (points: Arr.NonEmptyReadonlyArray<Point>) =>
		inOrder([
			touch("touchStart", [Arr.headNonEmpty(points)]),
			...Arr.map(Arr.tailNonEmpty(points), (point) => touch("touchMove", [point])),
			touch("touchEnd", [])
		])
	/** A finger is wide: Chrome gives what lands within ten pixels of a button to the button, as on a phone. */
	const finger = (at: Point) => stroked([at])
	/** The same of a mouse or a pen. */
	const ruled = (points: Arr.NonEmptyReadonlyArray<Point>) => {
		const first = Arr.headNonEmpty(points)
		return inOrder([
			mouse("mouseMoved", first, {}),
			mouse("mousePressed", first, { ...down, clickCount: 1 }),
			...Arr.map(Arr.tailNonEmpty(points), (point) => mouse("mouseMoved", point, down)),
			mouse("mouseReleased", Arr.lastNonEmpty(points), {
				button: "left",
				clickCount: 1
			})
		])
	}
	const press = person.device.hands === "touch" ? finger : (at: Point) => clicks(at, [1])
	const stroke = (key: Readonly<Record<string, unknown>>) => {
		const { text: _, ...released } = key
		return [
			send("Input.dispatchKeyEvent", { type: "text" in key ? "keyDown" : "rawKeyDown", ...key }),
			send("Input.dispatchKeyEvent", { type: "keyUp", ...released })
		]
	}
	/** Begin a navigation and see it begun, or refused: its command answers only once the network let the page go. */
	const navigating = (method: string, params: Readonly<Record<string, unknown>>) =>
		Effect.scoped(
			Effect.gen(function* () {
				yield* person.take
				const before = realm.navigations
				const answer = { given: false }
				const sending = yield* send(method, params).pipe(
					Effect.andThen(
						Effect.sync(() => {
							answer.given = true
							signal.bump()
						})
					),
					Effect.forkScoped
				)
				for (
					let seen = signal.count();
					realm.navigations === before && !answer.given && realm.gone === undefined;
					seen = signal.count()
				) {
					yield* signal.past(seen)
				}
				yield* Fiber.interrupt(sending)
			})
		)
	/** Wait until this holds, or the tab is gone. */
	const passing = (holds: () => boolean) =>
		Effect.gen(function* () {
			for (let seen = signal.count(); realm.gone === undefined && !holds(); seen = signal.count()) {
				yield* signal.past(seen)
			}
		})
	const ended = passing(() => false)
	/** A process that died answers nothing, so the tab is on its way to its next document from the first. */
	const revived = Effect.suspend(() => {
		const before = realm.navigations
		realm.gone = undefined
		realm.killed = false
		realm.leaving = true
		cdp.tell(realm.session, "Page.reload", {})
		return passing(() => realm.navigations !== before)
	})
	/** Another app is over a window before it is seen again, or its page would hear of a focus it never had. */
	const standing = (where: Standing) =>
		Effect.gen(function* () {
			if (realm.frozen && where !== "frozen") {
				yield* send("Page.setWebLifecycleState", { state: "active" })
				yield* passing(() => !Arr.some(family(realm), (one) => one.frozen))
			}
			if (where === "active" || where === "aside") {
				yield* where === "aside" ? aside(true) : Effect.void
				yield* person.put(realm, "normal")
				yield* send("Page.bringToFront", {})
				yield* passing(() => realm.seen)
				yield* where === "aside" ? Effect.void : aside(false)
				return
			}
			if (realm.seen && (yield* unfilled)) {
				signal.bump()
				yield* clock.settle
			}
			yield* person.put(realm, "minimized")
			yield* passing(() => !realm.seen)
			if (where === "frozen" && !realm.frozen) {
				signal.bump()
				yield* clock.settle
				yield* send("Page.setWebLifecycleState", { state: "frozen" })
				yield* passing(() => Arr.every(family(realm), (one) => one.frozen))
			}
		})
	/** What a realm shows, with what its frames do, in its own words. */
	const shownBy = (one: Realm): Effect.Effect<string, CdpFailed> =>
		Effect.gen(function* () {
			const inner = yield* Effect.forEach(framesOf(one), (each) =>
				shownBy(each).pipe(
					Effect.map((shown) => `${jsonOf(each.target)}: ${shown}`),
					Effect.option
				)
			)
			const given = Arr.join(Arr.getSomes(inner), ", ")
			return yield* person.evaluate(one, `${PLANTED}.look({${given}})`, Schema.String)
		})
	const look = Effect.gen(function* () {
		yield* clock.settle
		yield* shut
		return yield* shownBy(realm).pipe(
			Effect.catch((failure) => Effect.andThen(shut, Effect.die(failure))),
			Effect.flatMap((shown) => Effect.orDie(Schema.decodeEffect(Shown)(shown)))
		)
	})
	const page: Page = {
		click: (at) => act(pointed(at).pipe(Effect.flatMap(press))),
		doubleClick: (at) => act(pointed(at).pipe(Effect.flatMap((point) => clicks(point, [1, 2])))),
		tap: (at) => act(pointed(at).pipe(Effect.flatMap(finger))),
		type: (into, text) =>
			act(
				Effect.gen(function* () {
					const field = yield* pointed(into)
					yield* press(field)
					yield* inOrder(
						Arr.flatMap(Arr.fromIterable(text), (letter) =>
							stroke(keyed(letter === "\n" ? "Enter" : letter, 0))
						)
					)
				})
			),
		drag: (from, to, steps) =>
			act(
				Effect.gen(function* () {
					const places = yield* aimed([from, to], [])
					const [start, end] = [Arr.headNonEmpty(places).point, Arr.lastNonEmpty(places).point]
					const way = Array.from({ length: steps }, (_, step) => ({
						x: start.x + ((end.x - start.x) * (step + 1)) / steps,
						y: start.y + ((end.y - start.y) * (step + 1)) / steps
					}))
					if (person.device.hands === "touch") {
						return yield* stroked([start, ...way])
					}
					realm.dragging = false
					realm.dragged = undefined
					yield* send("Input.setInterceptDrags", { enabled: true })
					yield* inOrder([
						mouse("mouseMoved", start, {}),
						mouse("mousePressed", start, { ...down, clickCount: 1 }),
						...Arr.map(way, (point) => mouse("mouseMoved", point, down))
					])
					signal.bump()
					yield* clock.settle
					yield* passing(() => !realm.dragging || realm.dragged !== undefined)
					const data = realm.dragged
					if (data !== undefined) {
						yield* inOrder(
							Arr.map(["dragEnter", "dragOver", "drop"], (type) =>
								send("Input.dispatchDragEvent", { type, x: end.x, y: end.y, data })
							)
						)
					}
					yield* mouse("mouseReleased", end, { button: "left", clickCount: 1 })
				})
			),
		stroke: (on, path) =>
			act(
				Effect.gen(function* () {
					const places = yield* aimed([on], [])
					const { box } = Arr.headNonEmpty(places)
					const points = Arr.map(path, (spot) => ({
						x: box.x + spot.x * box.width,
						y: box.y + spot.y * box.height
					}))
					yield* person.device.hands === "touch" ? stroked(points) : ruled(points)
				})
			),
		key: (chord) =>
			act(
				Effect.suspend(() => {
					const parts = Str.split(chord === "+" ? "Plus" : chord, "+")
					const name = Arr.lastNonEmpty(parts)
					const struck = inOrder(
						stroke(
							keyed(
								name === "Plus" ? "+" : name,
								Arr.reduce(parts, 0, (bits, part) => bits | (MODIFIERS.get(part) ?? 0))
							)
						)
					)
					const typed = typing(realm).pipe(Effect.flatMap(acting), Effect.andThen(struck))
					return name === "Escape"
						? Effect.flatMap(unfilled, (left) => (left ? Effect.void : typed))
						: typed
				})
			),
		scroll: (at, by) =>
			act(
				pointed(at).pipe(
					Effect.flatMap((point) => mouse("mouseWheel", point, { deltaX: by.x, deltaY: by.y }))
				)
			).pipe(Effect.andThen(clock.framed)),
		go: (path) => over(navigating("Page.navigate", { url: new URL(path, ORIGIN).href })),
		back: over(
			Effect.gen(function* () {
				const { currentIndex, entries } = yield* Effect.orDie(
					cdp.send(realm.session, "Page.getNavigationHistory", {}, History)
				)
				const entry = entries[currentIndex - 1]
				if (entry !== undefined && entry.url !== BLANK) {
					yield* navigating("Page.navigateToHistoryEntry", { entryId: entry.id })
				}
			})
		),
		reload: rested(
			Effect.suspend(() => (realm.gone === "crashed" ? Effect.void : gone)),
			Effect.suspend(() => (realm.gone === "crashed" ? revived : navigating("Page.reload", {})))
		),
		front: over(send("Page.bringToFront", {}).pipe(Effect.andThen(passing(() => realm.seen)))),
		stand: (where) => over(standing(where)),
		close: over(
			Effect.gen(function* () {
				yield* person.take
				realm.closing = true
				yield* send("Page.close", {})
				yield* ended
			})
		),
		crash: over(
			Effect.suspend(() => {
				realm.killed = true
				cdp.tell(realm.session, "Page.crash", {})
				return ended
			})
		),
		resize: (width, height) => over(person.resize(realm, width, height)),
		look,
		until: (what, holds, within) =>
			Effect.gen(function* () {
				const end = (yield* clock.now) + within
				for (;;) {
					const last = yield* look.pipe(
						Effect.asSome,
						Effect.catchIf(
							(failure) => failure._tag === "PageGone" && failure.why === "leaving",
							() => Effect.succeedNone
						)
					)
					if (Option.isSome(last) && holds(last.value)) {
						return last.value
					}
					const now = yield* clock.now
					const due = yield* clock.next
					if (Option.isNone(due) || due.value > end) {
						return yield* NotReached.make({
							what,
							last,
							message: `${what}: not within ${String(within)} ms of the case, ${
								Option.isNone(due) ? "nothing waits for its clock" : "though its clock went on"
							}; the page shows "${Option.match(last, { onNone: () => "nothing, on its way to another document", onSome: (seen) => seen.text })}"`
						})
					}
					yield* clock.advance(due.value - now)
				}
			}),
		read: (expression, as) =>
			Effect.gen(function* () {
				yield* clock.settle
				yield* shut
				const reading = yield* Effect.forkChild(person.evaluate(realm, expression, as), {
					startImmediately: true
				})
				signal.bump()
				for (let told = signal.count(); reading.pollUnsafe() === undefined; told = signal.count()) {
					yield* clock.settle
					yield* Effect.raceFirst(signal.past(told), Fiber.await(reading))
				}
				return yield* Fiber.join(reading).pipe(
					Effect.catch((failure: CdpFailed) =>
						Effect.andThen(shut, ReadFailed.make({ message: `${expression}: ${failure.message}` }))
					)
				)
			}),
		picture: Effect.gen(function* () {
			yield* clock.settle
			yield* watched
			const { data } = yield* Effect.catch(
				cdp.send(realm.session, "Page.captureScreenshot", DRAWN, Drawn),
				(failure) => Effect.andThen(shut, Effect.die(failure))
			)
			return { jpeg: data, pointed: touched.pointed }
		})
	}
	return page
}

/**
 * A tab opened on the case's origin, at `path`, in the window of the tabs its person has, or in a new one; one that is
 * gone once it opened says so at its first act.
 */
export const opened = (
	sitting: Sitting,
	path: string
): Effect.Effect<Page, BrowserFailed | PartyFailed> => {
	const { cdp, person, signal } = sitting
	return Effect.gen(function* () {
		const tab = { url: BLANK, browserContextId: person.context }
		const beside = Arr.some(person.realms(), ({ kind }) => kind === "page")
		const { targetId } = yield* Effect.mapError(
			cdp.send(
				undefined,
				"Target.createTarget",
				beside ? tab : { ...tab, ...person.bounds, newWindow: true },
				Schema.Struct({ targetId: Schema.String })
			),
			(failure) => BrowserFailed.make({ message: `no tab: ${failure.message}` })
		)
		const found = () => Arr.findFirst(person.realms(), (realm) => realm.target === targetId)
		for (let seen = signal.count(); Option.isNone(found()); seen = signal.count()) {
			yield* signal.past(seen)
		}
		const page = pageOf(sitting, Option.getOrThrow(found()))
		yield* page.go(path).pipe(
			Effect.catchTags({
				PageGone: () => Effect.void,
				CannotAct: (failure) => Effect.die(failure)
			})
		)
		return page
	})
}
