import { Effect } from "effect"

/** A count of what happened to a case from outside its fiber (a request, a page's event), and the wait for more of it. */
export type Signal = Readonly<{
	count: () => number
	bump: () => void
	/** Wait until the count is past `seen`; at once where it is. It waits on what happens, never on a duration. */
	past: (seen: number) => Effect.Effect<void>
}>

/** A signal at zero. */
export const signalled = (): Signal => {
	let count = 0
	const waiting = new Set<() => void>()
	return {
		count: () => count,
		bump: () => {
			count += 1
			const woken = [...waiting]
			waiting.clear()
			for (const wake of woken) {
				wake()
			}
		},
		past: (seen) =>
			Effect.callback<void>((resume) => {
				const wake = () => resume(Effect.void)
				if (count > seen) {
					wake()
					return
				}
				waiting.add(wake)
				return Effect.sync(() => waiting.delete(wake))
			})
	}
}
