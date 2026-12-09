/**
 * The flags toolchain-typecheck (tool-typecheck.ts) hands each check beside its project, every one leaving the check
 * whole: `--noEmit`, which a package that emits nothing states, and `--extendedDiagnostics`, which prints the check's
 * counts after it. Every other argument but a project is refused. A module of its own, so a test that hands the
 * wrapper an argument it accepts reads it here, where tool-typecheck.ts runs as it loads.
 */
export const CHECK_FLAGS = ["--noEmit", "--extendedDiagnostics"] as const
