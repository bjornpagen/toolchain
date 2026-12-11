#!/bin/sh
# toolchain-pg, the local cluster's command for a package that has @bjornpagen/testing in its node_modules: it runs
# src/pg/cli.ts with every argument it is given, over the cluster the pg.config.ts of the directory it was started in
# states. Node strips no types from a file under node_modules, and the library ships TypeScript source, so Node first
# imports a load hook, from a data: URL, that strips the types of every TypeScript module under node_modules as Node
# would anywhere else (as toolchain-test does).
set -eu
# pnpm waits for every command it starts, a process of 64 runtime threads and ~100 MB doing nothing for the command's
# whole life (120 `pnpm exec toolchain-test` waiting on runs of hours held ~10,000 idle threads on a 64-core machine,
# 2026-12-10), and gives the command nothing it lacks run as itself. So toolchain-pg started by pnpm as a command
# (`pnpm exec toolchain-pg`, `pnpm toolchain-pg`: no package script's lifecycle event) is refused, naming the command to run. A
# package's script (a gate task such as `pnpm formats`, a turbo task) is the package's own door, and runs.
case "${npm_config_user_agent-}" in
pnpm/*)
	if [ "${npm_command-}" = exec ] || [ -z "${npm_lifecycle_event-}" ]; then
		printf 'toolchain-pg: started by pnpm as a command, which would wait idle for the whole run; run it as itself: node_modules/.bin/toolchain-pg %s\n' "$*" >&2
		exit 2
	fi
	;;
esac
here=$(dirname -- "$(realpath -- "$0")")
strip='import { readFileSync } from "node:fs"; import { registerHooks, stripTypeScriptTypes } from "node:module"; registerHooks({ load: (url, context, nextLoad) => url.includes("/node_modules/") && url.endsWith(".ts") ? { format: "module", source: stripTypeScriptTypes(readFileSync(new URL(url), "utf8")), shortCircuit: true } : nextLoad(url, context) });'
exec node --disable-warning=ExperimentalWarning --import "data:text/javascript,$strip" "$here/../src/pg/cli.ts" "$@"
