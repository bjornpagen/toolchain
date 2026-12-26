/**
 * The carrier asks' monitor connection (pg/session.ts monitorOf), against a member that takes every connection and
 * never answers (monitor.fixtures.ts silentMember): an ask ends within its bound, answering as a member that cannot be
 * asked does, carrying nothing, and the monitor is dropped, so a dead member wedges neither the ask nor the ones after
 * it. And a process that registered a member and asked its carriers, its registration's scope closed, ends with its
 * work (monitor.fixtures.ts askedAsProgram), so a worker ends on its own once its services close. Oracles: stated per
 * property.
 */
import { Config, Effect } from "effect"
import { assert } from "#assert.ts"
import { boolean, finite, int } from "#gen.ts"
import { Checkout } from "#mutate/checkout.ts"
import { askingProgram, silentMember } from "#pg/monitor.fixtures.ts"
import { carriersWithin, monitorOf } from "#pg/session.ts"
import { property } from "#property.ts"
import { PgCluster } from "#resources/cluster.ts"
import { services } from "#resources/resources.fixtures.ts"
import { Scratch } from "#resources/scratch.ts"
import { programEnded } from "#runner/backends.fixtures.ts"

export const deadMemberWedgesNoCheck = property.exhaust(finite(boolean), {
	box: "one ask of a member that never answers, and one ask after it",
	needs: {},
	situations: [],
	check: () => (again) =>
		Effect.scoped(
			Effect.gen(function* () {
				const member = yield* silentMember
				const monitor = yield* monitorOf(member, 200)
				const ask = Effect.map(carriersWithin(monitor, ["1"]), (carried) => ({
					carried: carried.size,
					monitored: monitor.held()
				}))
				const asked = again ? Effect.andThen(ask, ask) : ask
				const answered = yield* asked
				assert.deepEqual(answered, { carried: 0, monitored: false })
			})
		),
	oracle: {
		kind: "specification",
		name: "an ask of a member that takes the connection and never answers ends within its bound as one that cannot be asked (nothing carried) and drops the monitor, and so does an ask after it (grizzle, 2026-11-22)"
	},
	kept: [],
	kills: [
		{
			file: "packages/testing/src/pg/session.ts",
			original: "\t\t\tconnectionTimeoutMillis: bound,\n",
			replacement: "",
			why: "The monitor's open is unbounded, as the claim check's connect was: a member that takes the connection and never answers holds the ask, and every ask after it, for good (a kill trial's guard waited 69 minutes so at e8b7ecec, 2026-11-22); the property fails, the ask never ending, its case judged hung by its guard, which the case's cleanup must end for: the monitor's close destroys its own socket (pg/session.ts closed), where node-postgres's end waited on the silent member for good and the trial lost its worker, unjudged."
		},
		{
			file: "packages/testing/src/pg/session.ts",
			original: "\t\t\topen = Option.none()\n\t\t\tvoid closed(failed)\n",
			replacement: "\t\t\tvoid closed(failed)\n",
			why: "A failed monitor is kept, so every ask after a dead member's first asks the same dead connection; the property fails, the monitor still held."
		}
	]
})

export const aProcessThatAskedAMembersCarriersEndsWithItsWorkOnceItsRegistrationHasClosed =
	property.exhaust(finite(int(1, 2)), {
		box: "a program that registers the testing cluster's first member, asks its carriers once, or twice on the one monitor, and lets the member go",
		needs: { services, checkout: Checkout.dir, directory: Scratch.dir },
		situations: [],
		check:
			({ services: context, checkout, directory }) =>
			(asks) =>
				Effect.scoped(
					Effect.gen(function* () {
						const ctx = yield* context
						const member = yield* PgCluster.pipe(
							Effect.flatMap((cluster) => cluster.memberAt(0)),
							Effect.provideContext(ctx)
						)
						const dir = yield* checkout
						const searchPath = yield* Effect.orDie(Config.String("PATH"))
						const scratch = yield* directory
						const ended = yield* programEnded(
							[askingProgram(dir), member.socket, String(member.port), String(asks)],
							{ PATH: searchPath },
							`${scratch}/report`
						)
						assert.deepEqual(
							ended,
							{ code: 0, signal: null, said: "" },
							"the program's monitor answered, and it ends on its own with its work, nothing holding it open, its status 0"
						)
					})
				),
		oracle: {
			kind: "specification",
			name: "a process holds no monitor connection to a member past the scope it registered the member in: once that scope has closed and its closes have run, no referenced handle holds it open, so it ends with its own work, as a worker ends on its own after its disconnect, never at its pool's grace by a SIGKILL (its end, waited on, never timed)"
		},
		kept: [],
		kills: [
			{
				file: "packages/testing/src/pg/session.ts",
				original: "\t\t\t(made) => Effect.promise(made.end)\n",
				replacement: "\t\t\t() => Effect.void\n",
				why: "The monitor is held for the process's life, as before lane TEARDOWN: a worker whose guards ever asked a carrier stays open past its disconnect, so every pool close waits out its grace (SILENCE_GRACE_MILLIS) and kills it; here the program is held open past its work by the monitor's socket, which it names."
			}
		]
	})
