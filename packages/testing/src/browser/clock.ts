import { Array as Arr, Effect, Number as Num, Option, Order, Schedule } from "effect"
import type { Browsing } from "#browser/person.ts"
import type { Signal } from "#browser/signal.ts"
import type { Clock, Party, PartyFailed, Stream } from "#browser/types.ts"

/**
 * The case's one clock, and what moves it. Time stands still while anything runs. The case is at rest when a whole
 * round over every realm and party, with nothing on its way between them, changes nothing; then one request or answer
 * the network holds is let go, chosen by the seed, and the case comes to rest again, until the network holds none that
 * is due. So two requests in flight together meet the server, and their answers the page, one at a time and in an
 * order the replay token gives back.
 */

export type Moving = Clock &
	Readonly<{
		/** Come to rest, passing a frame of the browser's own first (a wheel's scroll comes with one). */
		framed: Effect.Effect<void, PartyFailed>
		/** When the next timer, latency or animation is due; none when nothing waits for the clock. */
		next: Effect.Effect<Option.Option<number>, PartyFailed>
	}>

type Case = Readonly<{
	people: () => ReadonlyArray<Browsing>
	parties: ReadonlyArray<Party>
	waiting: Effect.Effect<number, PartyFailed>
	signal: Signal
	/** Which of what the network holds goes next. */
	order: Stream
	/** The instant everything of the case reads. */
	at: { now: number }
}>

/** Between two askings of a server that still works at a request: how often it is asked, never what comes of it. */
const BETWEEN_ASKING = "5 millis"

/** How late a page's own timers may run while a case only lets time pass: a sixtieth of that time, as on a busy device. */
const lateIn = (by: number): number => Num.clamp(by / 60, { minimum: 1_000, maximum: 5_000 })
/** What is left of that time when all runs to the moment again, so nothing is late for what a person does next. */
const TO_THE_MOMENT = 500

const all = { concurrency: "unbounded" } as const

const earliest = (instants: ReadonlyArray<Option.Option<number>>): Option.Option<number> =>
	Arr.reduce(Arr.getSomes(instants), Option.none<number>(), (first, instant) =>
		Option.some(
			Math.min(
				Option.getOrElse(first, () => instant),
				instant
			)
		)
	)

/** The clock of a case, standing at its start. */
export const clockOf = (one: Case): Moving => {
	const { signal, at } = one
	const realms = () => Arr.flatMap(one.people(), (person) => person.realms())
	/** The signal's count when the case last came to rest: nothing has happened since while it stands. */
	let rested = -1
	/** What the parties had done by then: one that acted since, unasked by any page, has something on its way to one. */
	let doneAtRest = ""
	const doneBy = Effect.map(
		Effect.forEach(one.parties, (party) => party.settle, all),
		(done) => Arr.join(Arr.map(done, String), " ")
	)
	const unanswered = Effect.suspend(() => {
		const handed = Arr.reduce(one.people(), 0, (sum, person) => sum + person.proxy.handed())
		return handed === 0 ? Effect.succeed(0) : Effect.map(one.waiting, (waiting) => handed - waiting)
	})
	/** A server tells nobody when it lets a request wait: it is asked, until every request is answered or waits. */
	const answered = Effect.repeat(unanswered, {
		schedule: Schedule.spaced(BETWEEN_ASKING),
		while: (left) => left > 0
	})
	const calm = (frame: boolean): Effect.Effect<void, PartyFailed> =>
		Effect.gen(function* () {
			let before = ""
			let framed = !frame
			for (;;) {
				const seen = signal.count()
				yield* Effect.forEach(
					one.people(),
					(person) =>
						Effect.forEach(
							person.realms(),
							(realm) =>
								person.settle(realm, !framed && (realm.kind === "page" || realm.kind === "iframe")),
							{ ...all, discard: true }
						),
					{ ...all, discard: true }
				)
				framed = true
				const done = yield* doneBy
				if ((yield* unanswered) > 0) {
					yield* Effect.raceFirst(signal.past(seen), answered)
					continue
				}
				if (Arr.some(one.people(), (person) => person.unrest() !== undefined)) {
					yield* signal.past(seen)
					continue
				}
				const now = Arr.join(
					[...Arr.map(realms(), (realm) => String(realm.report.worked)), done],
					" "
				)
				if (signal.count() === seen && now === before) {
					rested = seen
					doneAtRest = done
					return
				}
				before = now
			}
		})
	const releasable = () =>
		Arr.sort(
			Arr.flatMap(one.people(), (person, place) =>
				Arr.map(
					Arr.filter(person.proxy.held(), (held) => held.due <= at.now),
					(held) => ({ held, order: `${String(place)} ${held.order}` })
				)
			),
			Order.mapInput(Order.String, (each: Readonly<{ order: string }>) => each.order)
		)
	const rest = (frame: boolean): Effect.Effect<void, PartyFailed> =>
		Effect.gen(function* () {
			if (!frame && rested === signal.count()) {
				const done = yield* doneBy
				if (done === doneAtRest && rested === signal.count()) {
					return
				}
			}
			yield* calm(frame)
			for (let held = releasable(); held.length > 0; held = releasable()) {
				held[one.order.below(held.length)]?.held.release()
				yield* calm(false)
			}
		})
	const settle = rest(false)
	/** When what is no page's own is due next: a party's timer, and what the network holds. */
	const outside = Effect.gen(function* () {
		yield* settle
		const parties = yield* Effect.forEach(one.parties, (party) => party.next, all)
		return earliest([
			...parties,
			...Arr.flatMap(one.people(), (person) =>
				Arr.map(person.proxy.held(), (held) => Option.some(held.due))
			)
		])
	})
	const next = Effect.map(outside, (first) =>
		earliest([first, ...Arr.map(realms(), (realm) => realm.report.next)])
	)
	const moved = (to: number): Effect.Effect<void, PartyFailed> =>
		Effect.gen(function* () {
			/** Whole milliseconds, as every clock a page or a server reads counts them. */
			at.now = Math.max(at.now, Math.ceil(to))
			yield* Effect.forEach(one.parties, (party) => party.set(at.now), { ...all, discard: true })
			yield* Effect.forEach(one.people(), (person) => person.set(at.now), { ...all, discard: true })
			signal.bump()
			yield* settle
		})
	const advance: Clock["advance"] = (by) =>
		Effect.gen(function* () {
			yield* settle
			const end = at.now + by
			for (;;) {
				const due = yield* next
				yield* moved(
					Math.min(
						Option.getOrElse(due, () => end),
						end
					)
				)
				if (at.now >= end) {
					return
				}
			}
		})
	return {
		now: Effect.sync(() => at.now),
		settle,
		framed: rest(true),
		next,
		leap: (by) =>
			Effect.andThen(
				settle,
				Effect.suspend(() => moved(at.now + by))
			),
		advance,
		passes: (by) =>
			Effect.gen(function* () {
				yield* settle
				const end = at.now + by
				const near = end - TO_THE_MOMENT
				while (at.now < near) {
					const from = at.now
					const [others, due] = [yield* outside, yield* next]
					const late = Math.max(
						Option.getOrElse(due, () => near),
						from + lateIn(by)
					)
					yield* moved(
						Math.min(
							late,
							Option.getOrElse(others, () => near),
							near
						)
					)
				}
				yield* advance(end - at.now)
			})
	}
}
