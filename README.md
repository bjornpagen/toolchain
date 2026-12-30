# toolchain

Shared verification, linting, and property-testing toolchain for strict TypeScript and Effect repositories.

Consumed as a pinned git submodule (`vendor/toolchain`) with zero build step — both workspace packages run directly from source under Node 26 type stripping, while each repository declares its own policy and pack choices in `toolchain.config.ts`.

## Packages

| Package                    | Path                | Responsibility                                                                                                                                                                                                                   |
| -------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`@bjornpagen/testing`**  | `packages/testing`  | Choice-stream property testing, exhaustive enumeration, deterministic concurrency, mutation & kill testing, closure-keyed verdict caching, OS-level read tracing, and leased local PostgreSQL clusters                           |
| **`@bjornpagen/devtools`** | `packages/devtools` | Shared `oxlint` preset and custom AST/scope plugin, `superstyle` Tailwind stylesheet checker, `workspace-gate` repository-wide invariants, `@effect/tsgo` incremental typechecking, and snapshot-isolated commit/push/land gates |

---

## `@bjornpagen/testing`

Tests are declarative values, not callbacks: a test module exports properties (`property.explore`, `property.exhaust`, `property.batched`, `property.stateful`, `property.interleave`) and nothing else. The runner (`toolchain-test`) schedules individual cases across a worker pool sized to the host's CPU budget.

- **Choice-stream generators (`@bjornpagen/testing/gen`, `/tape`, `/shrink`):** every test case is backed by a tape of bounded integer choices. One generator drives random exploration, exhaustive enumeration (`finite`), coverage/situation steering (`aimed`, `steered`), deterministic shrinking (streaming the smallest failing replay token as shrinking progresses), and single-token replay (`toolchain-test replay '<token>'`).
- **Deterministic concurrency & stateful machines (`/interleave`, `/commands`):** explores thread/fiber interleavings (including PCT scheduling) and reactive state-machine command sequences against an explicit oracle, shrinking and replaying schedules from the same choice tape.
- **Built-in bug kills & mutation testing (`/mutate`, `/mutants`):** every property can declare `kills` — explicit source mutations that must turn its witness cases red — alongside repository-wide mutation scoring (`toolchain-test mutate`). `toolchain-test load` refuses sampled properties whose space is small enough to exhaust completely, and a package's typecheck refuses them as their test module's text is written (`toolchain-test load-edited`).
- **Closure-keyed verdict cache (`toolchain-test affected`):** computes the SHA-256 of each test module's full Node ESM runtime import closure (static imports, re-exports, literal dynamic imports, workspace packages, lockfile entries, Node version, and kill targets). Passes are cached content-addressed across clones and gate snapshots; untouched closures do not re-run.
- **OS-level determinism & resource guards (`/isolate`, `/runner`):** watches child processes with streaming, hole-punched `strace` trace readers (`fallocate --punch-hole`) and canonical call memoization so undeclared runtime reads invalidate caches; runs heap-retention checks (`node:v8` `queryObjects`) inside clean worker-thread isolates (`@bjornpagen/testing/isolate`); renders components in such an isolate against a jsdom page of each step's own, on a virtual clock the step runs to its end (`@bjornpagen/testing/dom`); meters CPU budgets per run rather than wall-clock deadlines.
- **Leased local PostgreSQL test clusters (`@bjornpagen/testing/pg`, `toolchain-pg`):** provisions and manages per-repository TLS 1.3 + SCRAM PostgreSQL clusters with `flock(2)`-leased worker connection budgets, template database cloning, and zero background daemons left running after exit.

```ts
import { assert } from "@bjornpagen/testing/assert"
import { type Gen, int } from "@bjornpagen/testing/gen"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"

const pairs: Gen<Readonly<{ a: number; b: number }>> = (source) => ({
	a: source.draw(int(-1000, 1000)),
	b: source.draw(int(-1000, 1000))
})

export const additionCommutes = property.explore(pairs, {
	needs: {},
	situations: [],
	oracle: { kind: "specification", name: "commutativity of integer addition" },
	check: () => ({ a, b }) =>
		Effect.sync(() => {
			assert.equal(add(a, b), add(b, a))
		}),
	show: ({ a, b }) => `${a}, ${b}`,
	kept: [],
	kills: [
		{
			file: "src/math.ts",
			original: "return a + b",
			replacement: "return a - b",
			why: "Subtraction is not commutative."
		}
	]
})
```

---

## `@bjornpagen/devtools`

Enforces repository-wide TypeScript, Effect, SQL, and stylesheet rules with **no extra TypeScript compiler program** beyond the single typecheck:

- **Shared `oxlint` preset & custom plugin (`@bjornpagen/devtools/preset`, `/oxlint/rule`):** ~50 custom AST/scope rules across modular packs (`core`, `grizzle`, `drizzle`, `properties`, `web`), banning module-level mutable state, implicit casts, raw SQL string casts, untyped `Error` throws, `null | undefined` unions, unchecked variadic spreads, test case lists, and inline suppressions. Every rule is backed by clean/violating fixture proofs (`fixtures:oxlint`).
- **Two-tier linting:** `oxlint.ast.config.ts` (`astOnly(config)`) runs syntax and scope checks in seconds on staged files at commit time; full type-aware rules run in `tsrs --lint` (TypeScript 7.1 beta) during `pnpm check` and push gates.
- **Stylesheet & web contracts (`superstyle`):** validates Tailwind CSS layer contracts, design token ownership, library themes, and class rules (via `eslint-plugin-better-tailwindcss` and `oxlint`'s React Compiler rules) without opening a TypeScript program.
- **Workspace invariants (`workspace-gate`):** verifies Effect diagnostic rosters across every `tsconfig.json`, rejected-rule justifications, `effectFree` package boundaries, one declared assertion module per package (`assertionModules`), `pnpm` catalog agreement, root task registration in `turbo.json`, and dead exception paths.
- **Snapshot-isolated gates (`toolchain-land`, `bin/gate.sh`):** runs commit, push, and fast-forward landing gates on `flock(2)`-claimed snapshot worktrees backed by shared warm `pnpm` and `turbo` caches, so concurrent lanes never block or corrupt each other's working trees.

---

## Commands

| Command                                  | Package                | Purpose                                                                                             |
| ---------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------- |
| `toolchain-test run [paths]`             | `@bjornpagen/testing`  | Run properties and verify declared kills across the worker pool                                     |
| `toolchain-test affected <ref>`          | `@bjornpagen/testing`  | Run only properties whose closure or kill targets lack a cached pass                                |
| `toolchain-test load`                    | `@bjornpagen/testing`  | Verify every test module loads cleanly and reject oversampled finite spaces                         |
| `toolchain-test load-edited`             | `@bjornpagen/testing`  | Load only the test modules whose text changed; the check `toolchain-typecheck` runs after it passes |
| `toolchain-test replay '<token>'`        | `@bjornpagen/testing`  | Deterministically replay a single failing case from its tape token                                  |
| `toolchain-test mutate`                  | `@bjornpagen/testing`  | Run mutation testing over changed or targeted source files                                          |
| `toolchain-test cells <table> [paths]`   | `@bjornpagen/testing`  | Count the minutes of what people do that properties prove, by kind, act and screen                  |
| `toolchain-test fuzz <budget>`           | `@bjornpagen/testing`  | Run continuous rotating-seed fuzzing within a CPU/time budget                                       |
| `toolchain-pg <cmd>`                     | `@bjornpagen/testing`  | Manage a repository's local TLS 1.3 PostgreSQL cluster (`settle`, `check`, `psql`, `admin`, `run`)  |
| `toolchain-typecheck`                    | `@bjornpagen/devtools` | Incremental `@effect/tsgo` typecheck wrapper (`--incremental false` for full check)                 |
| `toolchain-oxlint` / `-root`             | `@bjornpagen/devtools` | Package and root-tsconfig `oxlint` runners                                                          |
| `workspace-gate`                         | `@bjornpagen/devtools` | Repository-wide `tsconfig`, manifest, catalog, and file-structure gate                              |
| `superstyle`                             | `@bjornpagen/devtools` | Stylesheet layer and token contract verifier                                                        |
| `toolchain-turbo` / `-oxfmt` / `-fallow` | `@bjornpagen/devtools` | Standardized wrappers for Turborepo, formatting, and dead-code analysis                             |

`toolchain-test` and `toolchain-pg` run as themselves (`node_modules/.bin/toolchain-test run ...`) or as a package's
script: pnpm would wait idle for the whole run, so started by pnpm as a command (`pnpm exec toolchain-test`, `pnpm
toolchain-test`) each is refused, naming the command to run.

---

## Using in a repository

Add `toolchain` as a git submodule at `vendor/toolchain` and include both packages in `pnpm-workspace.yaml`:

```yaml
packages:
  - "packages/*"
  - "vendor/toolchain/packages/devtools"
  - "vendor/toolchain/packages/testing"
```

Declare repository-level pack selection, rejected rules/diagnostics (with explicit reasons), and exceptions in `toolchain.config.ts`, then wire `oxlint.config.ts` and `oxlint.ast.config.ts` through `standard` and `astOnly` from `@bjornpagen/devtools/preset`.

### Requirements

- **Node.js 26+** (native TypeScript type stripping) and **pnpm 12**
- **Linux** for `toolchain-test` process/trace guards (`strace`, `fallocate --punch-hole`, `flock(2)`) and local PostgreSQL clusters

---

## Documentation

- [`CONTRIBUTING.md`](CONTRIBUTING.md) — check tiers, incremental typecheck, `oxlint` configuration, snapshot cache layout, closure-keyed verdict caching, and limits policy.
- [`docs/migrations.md`](docs/migrations.md) — chronological consumer migration notes when bumping a `vendor/toolchain` submodule pin.
- [`TODO.md`](TODO.md) — open engineering items.
