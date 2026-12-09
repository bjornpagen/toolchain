import { withTypeScript } from "#runner/typescript-peer.ts"

/** The verdict cache's module (affected.ts, with closure.ts), which loads TypeScript's native compiler (withTypeScript). */
export const affectedModule = withTypeScript(() => import("#runner/affected.ts"))
