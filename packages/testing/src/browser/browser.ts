import {
	Array as Arr,
	Effect,
	FileSystem,
	Option,
	Schema,
	Scope,
	Semaphore,
	String as Str
} from "effect"
import { agentsOf } from "#browser/agent.ts"
import { type Cdp, nothing } from "#browser/cdp.ts"
import { chromeOf, type Chromes, chromes } from "#browser/chrome.ts"
import { clockOf } from "#browser/clock.ts"
import { opened, pageOf, type Sitting } from "#browser/page.ts"
import {
	type Browsing,
	browsing,
	type Doorman,
	doorman,
	plantedCode,
	type Realm
} from "#browser/person.ts"
import { signalled } from "#browser/signal.ts"
import {
	type Beginning,
	BrowserFailed,
	browserFailed,
	type Case,
	type Device,
	ORIGIN,
	type Own,
	type Page,
	type Person,
	type Seed,
	type Server,
	type Stand,
	type Stream,
	type Target
} from "#browser/types.ts"
import { type Gen, int } from "#gen.ts"
import { Need, NeedFailed, WorkerIndex } from "#property.ts"
import { between, fnv1a32, wordsOf } from "#random.ts"
import { Scratch } from "#resources/scratch.ts"
import { contentReadOf, NODE_SEEING } from "#runner/intercept.ts"
import { guardOwnPort, guardRecorded, unwatched } from "#runner/observe.ts"
import { Beside } from "#runner/perceive.ts"

const { randomUUID } = process.getBuiltinModule("node:crypto")

/**
 * The browser layer: a property's case with a browser of its own, whose every clock, request and chance is the case's
 * (browser/types.ts for the contract). A walk states `needs: { stand: browsed(server) }` and begins its case with
 * `stand.begin`.
 */

export type {
	Act,
	Answer,
	Beginning,
	Browser,
	Case,
	Clock,
	Cookie,
	Device,
	Gear,
	Look,
	Network,
	Own,
	Page,
	Party,
	Permission,
	Person,
	Seed,
	Seen,
	Served,
	Server,
	Spot,
	Stand,
	Standing,
	Stream,
	Target,
	Trouble,
	WalkFailed
} from "#browser/types.ts"
export {
	BrowserFailed,
	CannotAct,
	NotReached,
	PageGone,
	PartyFailed,
	ReadFailed
} from "#browser/types.ts"

/** A case's chance: put it in the walk's mix beside its swarm. It shrinks to 0, where the first in order always goes. */
export const chance: Gen<number> = int(0, 2 ** 32 - 1)

/** Someone the reader finds by role and name, as a screen reader says them. */
export const role = (of: string, name: string): Target => ({ kind: "role", role: of, name })
/** The button of this name. */
export const button = (name: string): Target => role("button", name)
/** The link of this name. */
export const link = (name: string): Target => role("link", name)
/** The field this label names. */
export const label = (of: string): Target => ({ kind: "label", label: of })
/** The innermost element whose whole visible text this is. */
export const text = (of: string): Target => ({ kind: "text", text: of })
/** What a CSS selector finds, where nothing a person perceives names it. */
export const css = (selector: string): Target => ({ kind: "css", selector })
/** `inner` inside `outer`. */
export const within = (outer: Target, inner: Target): Target => ({ kind: "within", outer, inner })
/** The `at`-th of several, from 0. */
export const nth = (at: number, of: Target): Target => ({ kind: "nth", at, of })

/** A case's streams, each its own words of the one chance, begun once and drawn on from there. */
const seedOf = (drawn: number): Seed => {
	const streams = new Map<string, Stream>()
	return {
		stream: (name) => {
			const known = streams.get(name)
			if (known !== undefined) {
				return known
			}
			const words = wordsOf(drawn ^ fnv1a32(name))
			const stream: Stream = {
				below: (bound) => (drawn === 0 || bound <= 1 ? 0 : between(words, 0, bound - 1))
			}
			streams.set(name, stream)
			return stream
		},
		uuid: (name) => {
			const words = wordsOf(drawn ^ fnv1a32(`uuid ${name}`))
			const digits = Arr.join(
				Arr.makeBy(4, () => Str.padStart(8, "0")(words.next().toString(16))),
				""
			)
			const part = (from: number, to: number) => Str.slice(from, to)(digits)
			return `${part(0, 8)}-${part(8, 12)}-4${part(13, 16)}-a${part(17, 20)}-${part(20, 32)}`
		}
	}
}

/** Guard the case's own ports while it lives (runner/observe.ts guardOwnPort). */
const owned = (port: number): Effect.Effect<void, never, Scope.Scope> =>
	Effect.asVoid(
		Effect.acquireRelease(
			Effect.sync(() => guardOwnPort(port)),
			(back) => Effect.sync(back)
		)
	)

const failed = (error: Readonly<{ message: string }>): NeedFailed =>
	NeedFailed.make({ need: "@bjornpagen/testing/browser", message: error.message })

/** All that stands at a path a server names: a file's bytes, or a directory's names and all below it. */
const readsOf = (path: string): ReadonlyArray<ReturnType<typeof contentReadOf>> =>
	Option.match(Option.liftThrowable(() => unwatched.readdirSync(path))(), {
		onNone: () => [contentReadOf(NODE_SEEING, "file", path, "present")],
		onSome: (names) => [
			contentReadOf(NODE_SEEING, "directory", path, "present"),
			...Arr.flatMap(names, (name) => readsOf(`${path}/${name}`))
		]
	})

/** A worker's Chrome, and what every case on it needs of it once. */
type Warm = Readonly<{
	cdp: Cdp
	doorman: Doorman
	agents: ReturnType<typeof agentsOf>
	planted: string
}>

const warmed = (
	value: Chromes,
	scale: number
): Effect.Effect<Warm, NeedFailed, Scope.Scope | FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const planted = yield* Effect.flatMap(FileSystem.FileSystem, plantedCode)
		const cdp = yield* chromeOf(value, scale)
		const { product } = yield* cdp.send(
			undefined,
			"Browser.getVersion",
			{},
			Schema.Struct({ product: Schema.String })
		)
		return {
			cdp,
			planted,
			doorman: yield* doorman(cdp),
			agents: agentsOf(Arr.lastNonEmpty(Str.split(product, "/")))
		}
	}).pipe(Effect.mapError((error) => (error._tag === "NeedFailed" ? error : failed(error))))

/** A person of the case, in their own scope inside the case's. */
const personOf = (sitting: Sitting, person: Browsing): Person => {
	const { cdp, clock } = sitting
	const pages = new Map<Realm, Page>()
	const pageAt = (realm: Realm): Page => {
		const page = pages.get(realm) ?? pageOf(sitting, realm)
		pages.set(realm, page)
		return page
	}
	const tabs = () =>
		Arr.map(
			Arr.filter(person.realms(), (realm) => realm.kind === "page"),
			pageAt
		)
	return {
		tab: (path) => opened(sitting, path),
		carry: (cookies) =>
			cdp
				.send(
					undefined,
					"Storage.setCookies",
					{
						browserContextId: person.context,
						cookies: Arr.map(cookies, (cookie) => ({ ...cookie, url: ORIGIN, path: "/" }))
					},
					nothing
				)
				.pipe(Effect.mapError(browserFailed), Effect.asVoid),
		permission: person.answer,
		network: (state) =>
			clock.settle.pipe(Effect.andThen(person.network(state)), Effect.andThen(clock.settle)),
		equip: (gear) =>
			clock.settle.pipe(Effect.andThen(person.equip(gear)), Effect.andThen(clock.settle)),
		tabs: Effect.sync(tabs),
		trouble: Effect.sync(person.trouble),
		reopen: Effect.gen(function* () {
			yield* clock.settle
			yield* Effect.forEach(tabs(), (page) => Effect.ignore(page.close), { discard: true })
			yield* clock.settle
		})
	}
}

/**
 * The need of a walk in `server`'s app: a Chrome for the worker, outside its guard and its tracer, and for each case a
 * stand to begin it on (browser/types.ts Stand).
 */
export const browsed = <S, H>(server: Server<S, H>): Need<Stand<H>> => {
	const key = `@bjornpagen/testing/browser ${server.key}`
	const over = Need.overRun(chromes, {
		key,
		budget: server.budget,
		open: (value) =>
			Need.overRun(server.shared, {
				key,
				budget: server.budget,
				open: (shared) =>
					Effect.gen(function* () {
						const scope = yield* Effect.scope
						const fs = yield* FileSystem.FileSystem
						const worker = yield* WorkerIndex
						const [scratch, make] = yield* Effect.all([Scratch.dir.open, server.open(shared)], {
							concurrency: "unbounded"
						})
						guardRecorded(Arr.flatMap(server.reads(shared), readsOf), undefined, server.key)
						const warm = new Map<number, Warm>()
						const turn = yield* Semaphore.make(1)
						/** The worker's Chrome of a scale; one that died is followed by one other, however many cases ask at once. */
						const living = (scale: number) =>
							turn.withPermit(
								Effect.gen(function* () {
									const known = warm.get(scale)
									if (known !== undefined && known.cdp.ended() === undefined) {
										return known
									}
									const next = yield* warmed(value, scale).pipe(
										Effect.provideService(Scope.Scope, scope),
										Effect.provideService(FileSystem.FileSystem, fs)
									)
									warm.set(scale, next)
									return next
								})
							)
						const begin = (beginning: Beginning) =>
							Effect.gen(function* () {
								const blocks = yield* Beside
								const id = `w${String(worker.index)}-${randomUUID()}`
								const seed = seedOf(beginning.chance)
								const own: Own = {
									id,
									seed,
									start: beginning.start,
									directory: yield* scratch,
									serves: owned,
									origin: ORIGIN
								}
								const served = yield* make(own)
								yield* Effect.forEach([served.port, ...served.routes.values()], owned)
								const people: Array<Browsing> = []
								const at = { now: beginning.start }
								const signal = signalled()
								const clock = clockOf({
									people: () => people,
									parties: served.parties,
									waiting: served.waiting,
									signal,
									order: seed.stream("order"),
									at
								})
								let met = 0
								const person = (device: Device) =>
									Effect.gen(function* () {
										const name = `person ${String(met)}`
										met += 1
										const {
											cdp,
											agents,
											planted,
											doorman: door
										} = yield* living(device.scale).pipe(
											Effect.mapError(({ message }) => BrowserFailed.make({ message }))
										)
										const browser = yield* browsing(
											{
												cdp,
												doorman: door,
												chromes: value,
												planted,
												agents,
												id,
												name,
												origins: new Map([...served.routes, [ORIGIN, served.port]]),
												seed,
												signal,
												now: () => at.now,
												blocks
											},
											device
										).pipe(
											Effect.mapError((failure) => BrowserFailed.make({ message: failure.message }))
										)
										yield* Effect.acquireRelease(
											Effect.sync(() => people.push(browser)),
											() => Effect.sync(() => people.splice(people.indexOf(browser), 1))
										)
										return personOf({ cdp, clock, person: browser, signal }, browser)
									})
								const one: Case<H> = {
									id,
									origin: ORIGIN,
									seed,
									clock,
									browser: { person },
									server: served.handle
								}
								return one
							})
						return { begin }
					}).pipe(Effect.map(Effect.succeed))
			}).open
	})
	return { ...over, runNeeds: [chromes, server.shared] }
}
