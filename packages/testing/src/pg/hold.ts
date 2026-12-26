import { regex } from "arkregex"
import { Array as Arr, Brand, Effect, type Scope, String as Str } from "effect"
import { ChildProcess, type ChildProcessSpawner } from "effect/process"
import {
	type DarwinFamily,
	darwinFamilyHeld,
	darwinLeaseRestarted,
	darwinLeaseStarted,
	isDarwin
} from "#pg/darwin.ts"
import { type CheckoutFamily, memberNames, sliceOf, stateOf, unitOf } from "#pg/family.ts"
import { type ClusterFailed, failed, type Step, unitAwaited } from "#pg/server.ts"

/**
 * A family's members run exactly as long as some process that needs them does: a run's worker that reaches the family,
 * a member's settle while it settles, a person's psql. No member is started as a unit of its own, which a run that ended,
 * failed or was killed left running for days (2026-11-24: 379 members of grizzle's families idle in /dev/shm, 88 GB of
 * its 124, and runs refused at CREATE DATABASE for want of space). Each link is an invariant of systemd's or the
 * kernel's, kept with no clock and no reaper:
 *
 * - A member is stopped by its lease (leaseOf), `<member>-lease.service`, a transient unit beside the member's
 *   postgres@ unit, which runs nothing (a oneshot of /bin/true that remains after it exits): PropagatesStopTo= the
 *   member, so its stop stops the member; and StopWhenUnneeded=, so systemd stops it, and with it the member, once no
 *   active unit wants it. The workbench's postgres@ unit, which every repository's members are instances of, takes no
 *   dependency at run time (`systemctl set-property` refuses BindsTo= on a loaded unit), so the dependency lives in the
 *   lease.
 * - A member's start and restart are run by a transient unit of Type=exec (whileLeased: leaseStarted, leaseRestarted),
 *   whose systemctl waits on the member's job in the unit's active phase, never inside its start, so no job of the
 *   manager waits on a running start; the unit requires the lease, unordered (Requisite=), so no hold's end stops the
 *   lease while the member's job runs and the lease is judged again as the unit ends; the member's own unit refuses to
 *   start while its lease is not active
 *   (postgres@'s ExecStartPre=). The lease depends on the member in no way, so a member's restart is one restart, never
 *   a stop and a start that a member in memory loses its data by.
 * - What wants a lease is a hold (familyHeld), `<family>-hold-<random>.scope`, a transient scope that wants every
 *   member's lease, made by each process that needs the family for as long as it needs it, its one process a shell
 *   reading a pipe that only the holding process writes (HOLDER). The kernel closes a process's end of every pipe as
 *   the process ends, however it ends, a SIGKILL's and its unit's stop included, where no finalizer of its runs; the
 *   shell reads the end of its input and exits, and the scope, empty, ends. A hold binds to the process, never to a
 *   unit it runs in: a terminal's scope lives for days, and a unit's service may run many runs.
 *
 * - A hold is handed out (HeldFamily) only once every job of its members that systemd held as the hold was made has
 *   ended (jobsEnded): a hold made as the last hold before it ends, its leases' stops stopping their members, waits for
 *   those stops, so a member is never read mid-stop, whichever process reads it. A member is read only through a held
 *   family (settle.ts memberRead, memberAtPort, membersRunning take HeldFamily): one that runs as it is read runs while
 *   the hold lasts, and one whose stop had begun is stopped, its data gone with it in memory, and is brought up fresh.
 *
 * So a member is started only while its lease is active, stopped as its lease stops, its lease active only while some
 * hold wants it, and a hold only while its process lives; systemd counts the holds, so a run's workers, and two runs of
 * one checkout, share members, and the last hold's end stops them, a member in memory taking its data with its stop
 * (family.ts).
 */

/** A member's lease, the transient unit that alone starts it: `<member>-lease.service`. */
export const leaseOf = (name: string): string => `${name}-lease.service`

/**
 * A family that this process holds for the enclosing scope (familyHeld), no member of it stopping: every job of its
 * members pending as the hold was made has ended (jobsEnded), so a member of it that runs stays up while the scope is
 * open, and none is stopping. The one handle a member is read through (settle.ts memberRead, memberAtPort,
 * membersRunning) and brought up through (memberBroughtUp): a read without a hold, or of a member mid-stop, is no call
 * there is.
 */
export type HeldFamily = CheckoutFamily & Brand.Brand<"HeldFamily">

const heldOf = Brand.nominal<HeldFamily>()

/** Node's child processes: a hold's shell is started with a pipe the holding process alone writes. */
const childProcesses = process.getBuiltinModule("node:child_process")

/**
 * What a hold's scope runs: a line that says the scope is made, written once systemd-run has made it and runs the
 * shell in it, then its standard input read to its end, which comes when the process that holds the pipe's other end
 * closes it or ends however it ends.
 */
const HOLDER = "echo held; while read -r _; do :; done"

/** systemd-run started with `args`, a pipe to each of its standard streams, in a session of its own. */
const spawned = (args: ReadonlyArray<string>) =>
	childProcesses.spawn("systemd-run", args, { detached: true, stdio: ["pipe", "pipe", "pipe"] })

/** A shell that reads a pipe of this process's, as Node holds its systemd-run, and the name of the unit it runs in. */
type Holder = Readonly<{ unit: string; child: ReturnType<typeof spawned> }>

/**
 * The unit `unit` made by systemd-run, given `args`, to run the shell line `script`, for `step`: handed out once the
 * script's first line is read, which says systemd-run made the unit and runs the shell in it. The shell leads a session
 * of its own, so a signal to this process's group (the pool ending a worker's group) never ends it first: it ends as
 * its input does, the pipe this process alone writes. Fails where systemd-run ends before that line, with what it said:
 * a unit of that name is loaded already, or the manager refused it.
 */
export const pipeHeld = (
	step: Step,
	unit: string,
	args: ReadonlyArray<string>,
	script: string
): Effect.Effect<Holder, ClusterFailed> =>
	Effect.callback<Holder, ClusterFailed>((resume) => {
		const child = spawned([
			"--user",
			"--quiet",
			"--collect",
			`--unit=${unit}`,
			...args,
			"--",
			"/bin/sh",
			"-c",
			script
		])
		let said = ""
		let complained = ""
		const unmade = (code: number | null, signal: string | null) =>
			resume(
				Effect.fail(
					failed(
						step,
						`systemd-run exited ${code ?? signal}: ${Str.trim(`${complained}\n${said}`)}`
					)
				)
			)
		child.stderr.setEncoding("utf8").on("data", (text: string) => {
			complained += text
		})
		child.stdout.setEncoding("utf8").on("data", (text: string) => {
			said += text
			if (!Str.includes("\n")(said)) {
				return
			}
			child.stdout.removeAllListeners("data")
			child.removeListener("close", unmade)
			resume(Effect.succeed({ unit, child }))
		})
		child.once("error", (error) => resume(Effect.fail(failed(step, error.message))))
		child.once("close", unmade)
	})

/**
 * `family`'s hold made (pipeHeld): the scope `<family>-hold-<8 random hex digits>.scope` in the family's repository's
 * slice, wanting every member's lease, running HOLDER, whose first line says it is made.
 */
const holderMade = (family: CheckoutFamily): Effect.Effect<Holder, ClusterFailed> =>
	Effect.suspend(() => {
		const unit = `${family.name}-hold-${process.getBuiltinModule("node:crypto").randomBytes(4).toString("hex")}.scope`
		return pipeHeld(
			{ cluster: family.name, doing: `holding it as ${unit}` },
			unit,
			[
				"--scope",
				`--slice=${sliceOf(family.cluster)}`,
				...Arr.flatMap(memberNames(family), (name) => ["-p", `Wants=${leaseOf(name)}`])
			],
			HOLDER
		)
	})

/** A held shell let go (pipeHeld): its input ended, and its exit, with which its unit ends, waited on. */
export const holderEnded = (holder: Holder): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		const { child } = holder
		if (child.exitCode !== null || child.signalCode !== null) {
			resume(Effect.void)
			return
		}
		child.once("exit", () => resume(Effect.void))
		child.stdin.end()
	})

/** The `.scope` ending a hold's unit name, which the name of its jobs unit has as `-jobs.service` (jobsEnded). */
const SCOPE_SUFFIX = regex("\\.scope$")

/**
 * Every job of `family`'s members that systemd holds once `holder`'s hold is made, run to its end: a transient unit of
 * the family's repository's slice, `<hold>-jobs.service`, ordered after every member's unit (After=) and running
 * /bin/true, made and waited on by `systemd-run --wait`. systemd starts a unit only once every job of each unit it is
 * ordered after has ended, a stop's whatever the order, so the unit runs once each member's start, restart or stop
 * pending then has ended: a member whose last hold ended just before, its lease's stop stopping it, is stopped, its
 * data gone with it in memory, before the hold is handed out. No unit is ordered after it, so no job waits on it.
 */
const jobsEnded = (family: CheckoutFamily, holder: Holder) => {
	const unit = `${Str.replace(SCOPE_SUFFIX, "")(holder.unit)}-jobs.service`
	return unitAwaited(
		{
			cluster: family.name,
			doing: `waiting for its members' jobs as ${holder.unit} holds it: ${unit}`
		},
		unit,
		ChildProcess.make("systemd-run", [
			"--user",
			"--quiet",
			"--collect",
			"--wait",
			`--unit=${unit}`,
			`--slice=${sliceOf(family.cluster)}`,
			...Arr.flatMap(memberNames(family), (name) => ["-p", `After=${unitOf(name)}`]),
			"--",
			"/bin/true"
		])
	)
}

/** Projects a CheckoutFamily to the minimal shape the macOS backend expects. */
const darwinOf = (family: CheckoutFamily): DarwinFamily => ({
	name: family.name,
	stateDir: stateOf(family),
	dataHome: family.homes.data,
	statesHome: family.homes.states,
	tls: family.cluster.network.kind === "tls",
	members: memberNames(family)
})

/**
 * `family` held by this process for the enclosing scope (HeldFamily): a hold of its own (holderMade), wanting every
 * member's lease, which ends as the scope closes or as this process ends, however it ends, handed out once every job of
 * its members pending as it was made has ended (jobsEnded). While it lasts, every member of the family that a lease
 * started stays up; once the last hold of the family ends, systemd stops every lease no hold wants, and each lease its
 * member.
 */
export const familyHeld = (
	family: CheckoutFamily
): Effect.Effect<
	HeldFamily,
	ClusterFailed,
	Scope.Scope | ChildProcessSpawner.ChildProcessSpawner
> =>
	isDarwin
		? Effect.as(darwinFamilyHeld(darwinOf(family)), heldOf(family))
		: Effect.acquireRelease(holderMade(family), holderEnded).pipe(
				Effect.tap((holder) => jobsEnded(family, holder)),
				Effect.as(heldOf(family))
			)

/**
 * What systemd-run is given to make member `name`'s lease (leaseOf) of `family` and start it: a transient unit in the
 * family's repository's slice that runs /bin/true and remains (Type=oneshot, RemainAfterExit=), stopped by systemd once
 * no active unit wants it (StopWhenUnneeded=) and stopping the member as it stops (PropagatesStopTo=); collected once
 * stopped and wanted by no hold. It starts nothing: a hold made while it is loaded and stopped starts it alone.
 */
const leaseArgv = (family: CheckoutFamily, name: string): ReadonlyArray<string> =>
	Arr.flatten([
		[
			"--user",
			"--quiet",
			"--collect",
			`--unit=${leaseOf(name)}`,
			`--slice=${sliceOf(family.cluster)}`
		],
		Arr.flatMap(
			[
				"Type=oneshot",
				"RemainAfterExit=yes",
				"StopWhenUnneeded=yes",
				`PropagatesStopTo=${unitOf(name)}`
			],
			(property) => ["-p", property]
		),
		["--", "/bin/true"]
	])

/**
 * Member `name`'s lease of `family` made and started (leaseArgv), or, where it is loaded already (a hold made it start,
 * or another settle made it), started (`systemctl --user start`), for `step`. Started where no hold wants it, systemd
 * stops it at once.
 */
const leaseMade = (family: CheckoutFamily, name: string, step: Step) => {
	const lease = leaseOf(name)
	return Effect.catch(
		unitAwaited(step, lease, ChildProcess.make("systemd-run", leaseArgv(family, name))),
		(unmade) =>
			Effect.mapError(
				unitAwaited(step, lease, ChildProcess.make("systemctl", ["--user", "start", lease])),
				(unstarted) => failed(step, `${unmade.message}; started as loaded: ${unstarted.message}`)
			)
	)
}

/**
 * Member `name`'s unit `<verb>`ed (`start` or `try-restart`), for `step`, to the end of the member's job: a transient
 * unit of the family's repository's slice, `<member>-<verb>-<8 random hex digits>.service`, of Type=exec, running
 * `systemctl --user <verb> <member>`, made, started and waited on by `systemd-run --wait`, whose exit is the
 * systemctl's. Its start job ends as its command is executed, never as the command ends: the systemctl waits on the
 * member's job in the unit's active phase, so no job of the account's manager is ever ordered behind a start that
 * waits on a member's job. The lease is the member's own guard, kept by the workbench's postgres@ unit and by the lease:
 * a member starts only while its lease is active (its ExecStartPre= refuses it otherwise), so a start or restart whose
 * lease has stopped, its last hold ended, is refused; and a lease stops its member as it stops (PropagatesStopTo=).
 *
 * The unit requires its lease (Requisite=, never ordered After= it), so the lease is released by the unit's end, an event
 * of systemd's, never by a race with the member's job: while the unit runs, its lease is needed (a requisite's holder
 * pins StopWhenUnneeded=) and a last hold's end stops nothing, and as the unit ends, its systemctl returned and the
 * member's job with it, systemd judges the lease again (a requisite's holder's stop queues it for StopWhenUnneeded=),
 * before it answers any question after that end (its manager's loop runs that queue before its bus), so the lease's
 * stop, the member's with it, is begun by the time `systemd-run --wait` returns. Without it, a last hold's end while
 * the member's job ran asked systemd to stop the lease in the one mode StopWhenUnneeded= stops in, which refuses a
 * transaction that would replace a pending job: "Transaction for <member>-lease.service/stop is destructive
 * (postgres@<member>.service has 'restart' job queued)", "Failed to enqueue stop job, ignoring", and nothing asked
 * again, so the lease stayed active and its member running for good (the account's journal: nine such leases
 * 2026-12-12 to 12-14, grizzle-test-* and toolchain-test's tcs-* families among them; pg/hold.test.ts
 * aRestartUnderItsRunsEndEndsCleanly red at 11:07Z on 12-14, its first member left running beside the refusal of
 * tcs-e39c79f7-220f607b-0-lease.service's stop, lane N-FLAKE). Requisite= without After= orders nothing, so no job of
 * the lease waits on the unit's or the member's: it was a oneshot running the same systemctl under Requisite= and After=
 * the lease, whose start job waited for the member's job, and when a run's teardown stopped the lease under it, the
 * lease's stop waited for that start job and the member's job for the lease's stop, and the account's manager ran none
 * of its jobs (2026-11-26, 06:20–06:28Z: 147 jobs waiting, every repository's runs with them, until the 14 restart jobs
 * of VALUECELL's family 03d935aa were cancelled by hand).
 */
const whileLeased = (
	family: CheckoutFamily,
	name: string,
	verb: "start" | "try-restart",
	step: Step
) => {
	const member = unitOf(name)
	const unit = `${name}-${verb}-${process.getBuiltinModule("node:crypto").randomBytes(4).toString("hex")}.service`
	return Effect.asVoid(
		unitAwaited(
			{ ...step, doing: `${step.doing}: ${unit}` },
			unit,
			ChildProcess.make("systemd-run", [
				"--user",
				"--quiet",
				"--collect",
				"--wait",
				`--unit=${unit}`,
				`--slice=${sliceOf(family.cluster)}`,
				"-p",
				"Type=exec",
				"-p",
				`Requisite=${leaseOf(name)}`,
				"--",
				"systemctl",
				"--user",
				verb,
				member
			])
		)
	)
}

/**
 * Member `name` of `family` started by its lease for `step`, to its start, its server ready: its lease made or started
 * (leaseMade), then the member started while the lease is active and kept so (whileLeased). A start where no hold wants
 * the lease is refused, the lease stopped at once: a settle whose asker has ended starts nothing.
 */
export const leaseStarted = (
	family: CheckoutFamily,
	name: string,
	step: Step
): Effect.Effect<void, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> => {
	if (isDarwin) {
		return darwinLeaseStarted(darwinOf(family), name, step)
	}
	const at: Step = { ...step, doing: `${step.doing}: starting it by its lease ${leaseOf(name)}` }
	return Effect.andThen(leaseMade(family, name, at), whileLeased(family, name, "start", at))
}

/**
 * Member `name` of `family` restarted where it runs, for `step`, while its lease is active and kept so (whileLeased,
 * `try-restart`): systemd starts it again once it is ready (Type=notify), as one restart, so a member in memory keeps
 * its data; a member stopped meanwhile stays stopped.
 */
export const leaseRestarted = (
	family: CheckoutFamily,
	name: string,
	step: Step
): Effect.Effect<void, ClusterFailed, ChildProcessSpawner.ChildProcessSpawner> =>
	isDarwin
		? darwinLeaseRestarted(darwinOf(family), name, step)
		: whileLeased(family, name, "try-restart", step)
