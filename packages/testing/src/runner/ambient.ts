import { Array as Arr, Order } from "effect"

/**
 * A process's ambient state, as a load's process (load-child.ts) reads it between two modules' imports: every own
 * property of the global object, of each function it holds (Object, Array, Promise … and any a module installed) and
 * that one's `prototype`, of each namespace it holds (JSON, Reflect, Math, console …) and of `process.env`, and the
 * count of each event's listeners on `process`, each by its path, as what stands there: a data
 * property's value (by identity) and flags, an accessor's getter and setter. A module whose import moves any of it (a
 * global set or replaced, a prototype patched, an environment variable set, a listener added) changed state that a
 * module loaded after it in the same process could read, which it would not read alone, so the process vouches for no
 * module after it (load-child.ts).
 */
export type Ambient = ReadonlyMap<string, AmbientEntry>

/** What stands at one path of the ambient state: a data property's value and flags, or an accessor's pair. */
type AmbientEntry =
	| Readonly<{
			kind: "data"
			value: unknown
			writable: boolean
			enumerable: boolean
			configurable: boolean
	  }>
	| Readonly<{
			kind: "accessor"
			get: unknown
			set: unknown
			enumerable: boolean
			configurable: boolean
	  }>
	| Readonly<{ kind: "listeners"; count: number }>

/** The entry a property descriptor states; an accessor's pair is read as values, compared by identity, never called. */
const entryOf = (descriptor: PropertyDescriptor): AmbientEntry =>
	"value" in descriptor || "writable" in descriptor
		? {
				kind: "data",
				value: descriptor.value,
				writable: descriptor.writable === true,
				enumerable: descriptor.enumerable === true,
				configurable: descriptor.configurable === true
			}
		: {
				kind: "accessor",
				get: Reflect.get(descriptor, "get"),
				set: Reflect.get(descriptor, "set"),
				enumerable: descriptor.enumerable === true,
				configurable: descriptor.configurable === true
			}

/** A property key as a path segment: a string as itself, a symbol by its description. */
const keyText = (key: string | symbol): string =>
	typeof key === "string" ? key : `[${String(key)}]`

/** Each own property of `target`, under `path`. */
const ownEntriesOf = (
	path: string,
	target: object
): ReadonlyArray<readonly [string, AmbientEntry]> =>
	Arr.flatMap(Reflect.ownKeys(target), (key) => {
		const descriptor = Reflect.getOwnPropertyDescriptor(target, key)
		return descriptor === undefined
			? []
			: [[`${path}.${keyText(key)}`, entryOf(descriptor)] as const]
	})

/** Whether a value is an object or a function: what holds properties of its own. */
const holdsProperties = (value: unknown): value is object =>
	(typeof value === "object" && value !== null) || typeof value === "function"

/** Whether a value is an object of no class: a namespace such as Math, JSON, Reflect or console. */
const isNamespace = (value: object): boolean => {
	const prototype: unknown = Reflect.getPrototypeOf(value)
	return prototype === Object.prototype || prototype === null
}

/**
 * The objects whose own properties the ambient state reads, by path: the global object; each function it holds (a
 * constructor or a global function) and that one's `prototype`; each namespace it holds; and `process.env`. An instance
 * of a class the global object holds (an HTTP dispatcher, `performance`, `navigator`) is read by identity alone, as the
 * global object's property: its own fields are its working state, which moves as it works, and no module replaces what
 * a class's methods do without replacing a function or a prototype's property, which is read.
 */
const targetsOf = (): ReadonlyArray<readonly [string, object]> => {
	const held = Arr.flatMap(Reflect.ownKeys(globalThis), (key) => {
		const value: unknown = Reflect.getOwnPropertyDescriptor(globalThis, key)?.value
		const path = `globalThis.${keyText(key)}`
		if (typeof value === "function") {
			const prototype: unknown = Reflect.getOwnPropertyDescriptor(value, "prototype")?.value
			return holdsProperties(prototype)
				? [[path, value] as const, [`${path}.prototype`, prototype] as const]
				: [[path, value] as const]
		}
		return holdsProperties(value) && value !== globalThis && isNamespace(value)
			? [[path, value] as const]
			: []
	})
	return [["globalThis", globalThis], ...held, ["process.env", process.env]]
}

/** The listeners of each event `process` emits, by count. */
const listenerEntriesOf = (): ReadonlyArray<readonly [string, AmbientEntry]> =>
	Arr.map(
		process.eventNames(),
		(event) =>
			[
				`process.listeners(${keyText(event)})`,
				{ kind: "listeners", count: process.listenerCount(event) }
			] as const
	)

/** The process's ambient state now (Ambient). */
export const ambientNow = (): Ambient =>
	new Map([
		...Arr.flatMap(targetsOf(), ([path, target]) => ownEntriesOf(path, target)),
		...listenerEntriesOf()
	])

/** Whether two entries state the same: values by identity (Object.is), flags and counts as they are. */
const sameEntry = (one: AmbientEntry, other: AmbientEntry): boolean => {
	switch (one.kind) {
		case "data":
			return (
				other.kind === "data" &&
				Object.is(one.value, other.value) &&
				one.writable === other.writable &&
				one.enumerable === other.enumerable &&
				one.configurable === other.configurable
			)
		case "accessor":
			return (
				other.kind === "accessor" &&
				Object.is(one.get, other.get) &&
				Object.is(one.set, other.set) &&
				one.enumerable === other.enumerable &&
				one.configurable === other.configurable
			)
		case "listeners":
			return other.kind === "listeners" && one.count === other.count
	}
}

/** The paths at which `after` states something other than `before`: added, removed or changed, in path order. */
export const movedBetween = (before: Ambient, after: Ambient): ReadonlyArray<string> =>
	Arr.sort(
		Arr.filter(Arr.dedupe([...before.keys(), ...after.keys()]), (path) => {
			const one = before.get(path)
			const other = after.get(path)
			return one === undefined || other === undefined || !sameEntry(one, other)
		}),
		Order.String
	)
