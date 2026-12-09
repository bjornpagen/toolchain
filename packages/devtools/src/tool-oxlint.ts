#!/usr/bin/env -S node

import { Effect, Option, Stdio } from "effect"
import { runDevtool } from "#shared/run.ts"
import { TOOLS, toolRun } from "#shared/threads.ts"

/**
 * toolchain-oxlint: oxlint with every argument it is given, handed its task's threads (shared/threads.ts). Type-aware
 * rules run in `tsrs --lint`, the `tsrs-lint` of the tsrs package the repository's root lists, which the wrapper names
 * to oxlint by its path (threads.ts typeAwareLinter: OXLINT_TSGOLINT_PATH), never left to oxlint's search, which takes
 * the nearest node_modules/.bin holding a `tsrs-lint` or a `tsgolint`, then the PATH's, so the lint reads the
 * TypeScript the typecheck reads, tsrs's port of TypeScript 7.1.0-beta, from whichever directory it runs in; tsgolint
 * 7.0.2007 vendors typescript-go 7.0.2, whose checker took 1,451 s to lint edullm's qti-database, where tsrs takes 8
 * to 11 s and finds the same diagnostics. It answers oxlint's exit status.
 */
const main = Stdio.Stdio.pipe(
	Effect.flatMap((stdio) => stdio.args),
	Effect.flatMap((args) => toolRun(TOOLS.oxlint, args, Option.none()))
)

runDevtool(main)
