/**
 * How a kill is judged once its trial went red, whoever runs the trial: the kill gate, a property's witnesses on its
 * pool's workers (mutate/kills.ts killsOf), or a consumer's own trials, run under this process's guard on work
 * (live.ts withinBound). A kill is killed only by its property's checks going red under the mutant: a case failing its
 * assertion, or judged hung by its own guard (a consumer's trial, overrun under this process's guard, the same), which
 * counts its waits to run and its declared waits out, or a need not opening under it, which its baseline opened on the
 * run (mutate/schedule.ts Runs). A red its run brought about, a worker its pool ended for time (protocol.ts LostBy) or
 * that died, is unjudged and reported so: the machine's load brings
 * it about as well as a mutant, and a baseline run again after it says nothing of the mutant, since the load that ended
 * the kill's trial may have passed by then (S-TYPECLI, 2026-12-08: an equivalent kill of grizzle's
 * test/support/agreement/compute.ts, which passed every run, was killed on every gate at load 200, its overrun's
 * baseline passing when run again).
 */

/**
 * Why a kill is unjudged. `red with no mutant`: its property's baseline, its witnesses with no mutant, went red before
 * any of its kills was tried (a need the run's width cannot serve, workers that cannot start). `red by its run`: the
 * kill's trial went red by its run and not its checks (its pool ended its worker for time or the worker died, its
 * workers would not start), which says nothing of the kill. `red on disk with no mutant`: the kill
 * gate's witnesses passed with the kill applied in-process and went red with it written on disk, and they go red on
 * disk with no mutant too, so the tree their workers start from lacks something the check reads (a file git ignores)
 * and says nothing of the kill.
 */
export type Unjudged = "red with no mutant" | "red by its run" | "red on disk with no mutant"

/**
 * Why a kill is unjudged, on one line, with `red` as its runner states it on one line (mutate/schedule.ts redText):
 * its baseline's red, or its own trial's when that went red by its run.
 */
export const unjudgedText = (why: Unjudged, red: string): string => {
	switch (why) {
		case "red with no mutant":
			return `the property goes red with no mutant (${red})`
		case "red by its run":
			return `the kill's trial went red by its run, not its checks, as the machine's load can make it with no mutant (${red})`
		case "red on disk with no mutant":
			return `the property passed with the kill applied in its workers and went red with it written on disk, but it goes red on disk with no mutant too, so its checkout's tree lacks something the check reads (${red})`
	}
}

/**
 * A red trial's verdict: killed, its red by its property's checks as its runner states it (`K`), or unjudged and why
 * (Unjudged), with the red that leaves it so (`U`).
 */
export type RedVerdict<K, U> =
	| Readonly<{ kind: "killed"; red: K }>
	| Readonly<{ kind: "unjudged"; red: U; why: Unjudged }>
