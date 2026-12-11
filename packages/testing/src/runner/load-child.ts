import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Array as Arr, Cause, Effect, Option, type Path, Schema } from "effect"
import { type Ambient, ambientNow, movedBetween } from "#runner/ambient.ts"
import { childReader } from "#runner/child-record.ts"
import { endReportOf, type ModuleVerdict, verdictReportOf } from "#runner/load-report.ts"
import { discover, exhaustibleRefusals } from "#runner/load.ts"
import {
	guardChildren,
	guardChildrenSettled,
	guardDrain,
	guardInstalled,
	guardWindow,
	type Observation
} from "#runner/observe.ts"
import { answeredChunk } from "#runner/resolutions.ts"

/**
 * Test modules loaded one after another in a process of their own (`toolchain-test load`, loads.ts), which its entry
 * (load-entry.ts) runs once it holds the resolutions its parent handed it: each module imported through the runner's
 * own discover, as a worker loads a property's module, so a module that throws as it loads, or exports anything but
 * properties, fails here as it fails a run; and a module one of whose sampled properties an exhaustion states better
 * is reported with its refusals (load.ts exhaustibleRefusals), which `toolchain-test load` fails on. Each module's verdict is its own: a module of the closure that throws as it
 * evaluates is held by Node in its error, which every later import that reaches it is given, so each module that
 * reaches it fails, named, and no failure hides another's.
 *
 * A module loaded after others evaluates as it would alone exactly when nothing it reads at its evaluation was written
 * by another's: its own closure evaluates before it, whatever came before, since its parent gives a shared process
 * only modules whose closures hold no import cycle (loads.ts loadedEach); no module holds mutable state at its top level (the lint's no-module-state); and the
 * process's ambient state (ambient.ts) is read before the first import and after each, and a module whose import moved
 * it ends the process's run: it is reported `ambient`, and its parent judges it and the modules after it in processes
 * of their own. The last module given is never `ambient`, since no module after it could read what it moved, so a
 * process given one module is a module loaded alone.
 *
 * Each module is imported in a window of its own under the process's guard (runner/observe.ts), installed before any
 * test module loads, as a pool's worker installs it: a module that loads is reported with its property identities
 * (load.ts propertiesOf) and what the guard saw: the keyable reads the process made since the module before it ended
 * (outside Node's module loader, whose reads its closure holds; a Node child's under its own recorder, any other's
 * under strace); or, where the process had observed past every key by the end of the module's window (an observation
 * made before any window is the first window's), that observation, after which the process imports nothing more. So
 * the process's reads up to a module's end are every read its identities can depend on that its closure does not
 * hold, and its parent keeps them as the trace of its discovery (loads.ts).
 *
 * Whatever its modules came to, the process writes its compile cache, reports on its descriptor 3 (load-report.ts:
 * each verdict as its import ends, then what Node resolved for it that it was not handed, every specifier of its
 * modules' closures resolved before any module of them ran), closes the descriptor and returns, its effect never
 * failing, so Effect's runMain calls no process.exit; it ends as its event loop drains, or its parent ends its process
 * group, whatever its modules left open.
 *
 *   node runner/load-entry.ts <package root> <module>...
 */

/** The entry was not given one package root and at least one module. */
class LoadUnasked extends Schema.TaggedError<LoadUnasked, { readonly brand: unique symbol }>()(
	"LoadUnasked",
	{ message: Schema.String }
) {}

/** The descriptor a load's process reports on: the parent's pipe beside the standard streams. */
const REPORT = 3

/** Writes report frames whole on the report's descriptor. */
const written = (parts: ReadonlyArray<Uint8Array>): void => {
	const fs = process.getBuiltinModule("node:fs")
	for (const part of parts) {
		for (let at = 0; at < part.length;) {
			at += fs.writeSync(REPORT, part, at, part.length - at)
		}
	}
}

/** Writes this process's compile cache and the report's end, then closes the descriptor the report is on. */
const ended = (): void => {
	process.getBuiltinModule("node:module").flushCompileCache()
	written(endReportOf(answeredChunk()))
	process.getBuiltinModule("node:fs").closeSync(REPORT)
}

/**
 * What importing `module` of the package at `root` came to, in its window: it loaded, with its identities and the
 * reads the guard drained once the window closed; it loaded, and the process had observed by then (`told`, every
 * observation its guard told, in order, not empty); or what it threw.
 */
const loadedHere = (
	root: string,
	module: string,
	told: ReadonlyArray<Observation>
): Effect.Effect<ModuleVerdict, never, Path.Path> =>
	Effect.acquireUseRelease(
		Effect.sync(() => guardWindow({ kind: "open", property: module })),
		() => discover(root, [module]),
		() => Effect.sync(() => guardWindow({ kind: "closed" }))
	).pipe(
		Effect.matchCause({
			onSuccess: (discovered): ModuleVerdict => {
				const ids = Arr.map(discovered, (found) => found.id)
				const refusals = exhaustibleRefusals(discovered)
				const { reads } = guardDrain()
				return Option.match(Arr.head(told), {
					onNone: (): ModuleVerdict => ({ kind: "loads", ids, refusals, reads }),
					onSome: (observation): ModuleVerdict => ({ kind: "observed", ids, refusals, observation })
				})
			},
			onFailure: (cause): ModuleVerdict => ({
				kind: "failed",
				message: cause.pipe(
					Cause.findErrorOption,
					Option.match({
						onNone: () => Cause.pretty(cause),
						onSome: (error) => error.message
					})
				)
			})
		})
	)

/**
 * `modules` loaded in turn, `before` the ambient state as the previous import left it: each one's verdict reported as
 * its import ends; a module whose import moved the ambient state, with modules after it, reported `ambient`, and none
 * after it imported here; and none imported after a module by whose end the process had observed past every key
 * (`told` not empty), since a module after it may read what the observation left in a module they share.
 */
const loadedInTurn = (
	root: string,
	modules: ReadonlyArray<string>,
	before: Ambient,
	told: ReadonlyArray<Observation>
): Effect.Effect<void, never, Path.Path> => {
	if (!Arr.isReadonlyArrayNonEmpty(modules)) {
		return Effect.void
	}
	const [module, ...after] = modules
	return Effect.flatMap(loadedHere(root, module, told), (verdict) => {
		const now = ambientNow()
		const moved = movedBetween(before, now)
		const reported: ModuleVerdict =
			Arr.isReadonlyArrayNonEmpty(after) && Arr.isReadonlyArrayNonEmpty(moved)
				? { kind: "ambient", moved: Arr.join(moved, ", ") }
				: verdict
		return verdictReportOf(reported).pipe(
			Effect.map(written),
			Effect.andThen(
				reported.kind === "ambient" || Arr.isReadonlyArrayNonEmpty(told)
					? Effect.void
					: loadedInTurn(root, after, now, told)
			)
		)
	})
}

const main = Effect.gen(function* () {
	const told: Array<Observation> = []
	guardInstalled((observation) => {
		told.push(observation)
	})
	guardChildren(childReader)
	guardChildrenSettled()
	const [root, ...modules] = Arr.drop(process.argv, 2)
	if (root === undefined || !Arr.isReadonlyArrayNonEmpty(modules)) {
		return yield* LoadUnasked.make({
			message: "load-entry.ts takes a package root and its modules"
		})
	}
	yield* loadedInTurn(root, modules, ambientNow(), told)
})

NodeRuntime.runMain(
	main.pipe(
		Effect.catchCause((cause) =>
			Effect.map(verdictReportOf({ kind: "failed", message: Cause.pretty(cause) }), written)
		),
		Effect.ensuring(Effect.sync(ended)),
		Effect.provide(NodeServices.layer)
	)
)
