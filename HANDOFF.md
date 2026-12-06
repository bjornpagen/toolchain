# HANDOFF: lane ISEE-STRACE (toolchain strace trace bound and reader cost)

## Done (landed on the machine's hub trunk, not yet on origin main)
- `d3bd305c` A watched child's trace never holds the disk; no reading holds a file whole (exact strace syscall set,
  one reader thread a worker streaming record dirs from where it stopped in 1 MiB chunks, punching read bytes out,
  record dirs under `~/.cache/toolchain-test/children`, a 1 GiB per-worker bound that kills the child and throws
  `TraceBound`). Fixes ERR_STRING_TOO_LONG in metis syzkaller-callers readers/api-2-reversal.
- `825b7edf` The reader pays for a call once a worker (canonical line memo; isLive by first component). metis
  syzkaller-callers/readers on ISEE-PARTS' car f7bc104c with this toolchain: 8/8 green, 253.7 s CPU beyond starts vs
  the 342.8 s budget (d3bd305c: 653.5 s; main 9f3b0662: 265 to 300 s).
- Both are gated (toolchain-land thin gate) and their commit messages hold witnesses, kill counts (41 of 41) and
  measurements. This bookmark `wip/isee-strace-reader` is `825b7edf` plus this file only.

## Left, in order
1. Get `825b7edf` (with `d3bd305c` under it) onto origin main: it was waiting for trunk@toolchain's batch push when
   the machine was retired. Next command, from a checkout of this bookmark: drop this HANDOFF commit and fast-forward
   origin main to `825b7edf03b32d6b28b880e90e00a4e2021a63e1` after the toolchain trunk gate (`pnpm trunk`) passes.
2. ISEE-PARTS' metis one-car (tip f7bc104c, pinned toolchain d3bd305c) re-pins vendor/toolchain to `825b7edf`,
   re-gates (gate:lane) and lands.
3. grizzle and other consumers take it at their next toolchain repin (no bump made by this lane).

## Rulings relied on (quoted)
- main, 12-05 ~20:40Z: "The syzkaller-callers readers/ runner must NEVER write an unbounded strace trace to tmpfs."
- ISEE-BUILD 02:35Z: "The budget stays (Bjorn: budgets live in tests; no retuning, and no moving the CPU out of the
  case's accounting to hide it). Fix by construction: the reader's cost is bounded by what the observation needs".
- Bjorn's engineering law (machine notes): "Fix by construction", "Hard cutovers. One code path", "Budgets live in tests."

## Known limits (stated in the commit messages)
- A TraceBound found between drains surfaces through the child's exit listener as a lost worker naming the file.
- A worker whose children write distinct lines faster than the reader parses them fails a child loudly at the bound.
- traced children need /usr/bin/fallocate beside /usr/bin/strace.
