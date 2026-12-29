import type { ShrinkBudget } from "#shrink.ts"

/**
 * How many cases a search's floor stream runs (runner/limits.ts): the witnesses the suite's identity fixes. The
 * rotating stream states no count: it runs until its bound meets the runner's target (features.ts rotatingRounds).
 *
 * @limitKind provisional
 * @owner the testing library's runner (runner/search.ts)
 * @unit cases per search
 * @scope one property's floor stream, the same on every run seed; every property runs its own
 * @guards a floor stream is a witness set a kill's verdict reads: without a count it has no end, and a count that moved
 *   with anything but the property's identity would move every kill's verdict with it
 * @measure run the suites of grizzle, den, edullm and the toolchain with every kill (property.ts Kill) in, at floors of
 *   10, 20, 38 and 75 cases, and keep the smallest at which every kill fails its property's witnesses
 * @origin a quarter, rounded up, of the 150 rotating cases the runner ran before its rotating stream ran to its bound,
 *   so every suite's floor held the witnesses it held then
 * @recorded 2026-11-30
 */
const floorCases = 38

/**
 * How many cases a search's steered phase may run while a required situation is still unreached (runner/limits.ts):
 * mutants of the floor's finds, aimed at what is pending.
 *
 * @limitKind provisional
 * @owner the testing library's runner (runner/search.ts)
 * @unit cases per search, at most
 * @scope one property's steered phase, which stops as soon as every required situation is reached
 * @guards a required situation no case can reach would keep the steered phase drawing until its test's deadline; the
 *   budget ends it, and the situation is reported unreached
 * @measure record how many steered cases each required situation of the four repositories' suites takes to reach, over
 *   several seeds, and keep the budget above the slowest one reached, its headroom stated
 * @origin the median steered budget the suites stated ({ cases: N, sense }, 2,493 statements; median 200); surveyed
 *   2026-11-16 with grep over the test trees of grizzle, den, edullm and the toolchain, when the runner (TESTSYS,
 *   7a2cb07) replaced every suite's own number with one of its own: the value most of their statements chose, so a
 *   suite's search keeps the size it had. A survey of what authors chose is no measurement of what the number should
 *   be
 * @recorded 2026-11-16
 */
const steeredCases = 200

/**
 * How many cases one steering window holds (runner/limits.ts): the cases drawn under one snapshot of what is pending,
 * which run at once. A constant of the runner, never of the machine, so one seed draws the same cases at any width.
 *
 * @limitKind provisional
 * @owner the testing library's runner (runner/search.ts)
 * @unit cases per window
 * @scope every window of every search
 * @guards with no window, every case of a search is drawn under the first snapshot of what is pending, so steering
 *   never moves; with a window of one, each case waits for the one before it to run and re-reads the snapshot
 * @measure run the four repositories' suites at windows of 4, 8, 16 and 32 and record each required situation's
 *   steered cases to reach and each suite's run time; keep the window past which reaching takes more cases than the
 *   run time saves
 * @origin the steerEvery 2,611 of 3,088 suites stated (8 in 223, 4 in 204, others fewer); surveyed 2026-11-16 with
 *   grep over the test trees of grizzle, den, edullm and the toolchain, when the runner (TESTSYS, 7a2cb07) replaced
 *   every suite's own number with one of its own: the value most of their statements chose, so a suite's search keeps
 *   the size it had. A survey of what authors chose is no measurement of what the number should be
 * @recorded 2026-11-16
 */
const steeringWindow = 16

/**
 * How much work one case may do before it is hung (runner/limits.ts): the runner-wide case deadline, a budget of the
 * case's own work (runner/work.ts). The worker's guard stops a case whose process tree has spent it in CPU, or whose
 * CPU has not moved over a whole deadline of wall time; its watchdog ends a worker whose case holds the event loop past
 * it; and the parent kills a worker silent past it and its grace.
 *
 * @limitKind provisional
 * @owner the testing library's runner (runner/case.ts, runner/pool.ts)
 * @unit milliseconds per case
 * @scope every case of every property, on every worker
 * @guards a case that hangs would hold its worker, and its test, until someone stopped the run
 * @measure record every case's run time across the four repositories' suites on cassowary over several runs, and keep
 *   the deadline above the slowest case that passed, its headroom stated; grizzle's whole-cluster lifecycles, the
 *   slowest known, may need a deadline of their own as a property's input
 * @origin the caseHang 356 of 549 statements chose, one minute (69 chose 10 s, 63 chose 30 s, 31 chose 5 min, those
 *   grizzle's whole-cluster lifecycles); surveyed 2026-11-16 with grep over the test trees of grizzle, den, edullm and
 *   the toolchain, when the runner (TESTSYS, 7a2cb07) replaced every suite's own number with one of its own: the value
 *   most of their statements chose, so a suite's search keeps the size it had. A survey of what authors chose is no
 *   measurement of what the number should be
 * @recorded 2026-11-16
 */
const caseDeadlineMillis = 60_000

/**
 * The stall window of a need's open (runner/case.ts NeedCache, runner/runs.ts): the wall time, outside declared waits
 * on work, over which the open's process tree must spend some CPU (stalledShareOfCpu of it) or be stalled, blocked on
 * something that will not come. It is the stall leg alone: the CPU an open may spend is its owner's budget, stated at
 * each need (property.ts Need, RunNeed; resources/template.ts Template), with the evidence for that need. An open waits
 * on another process's work only through a declared wait (live.ts waitingOn: every statement the library sends, a
 * session's connect, the bootstrap superuser's psql), whose wall time this window counts none of (2026-11-18: ten
 * properties' opens waited past five minutes of wall time on lease slots MANIFEST's and SETSREAD's runs held, and
 * failed as unopened). An open stalled for it fails its property on that process, once, as unopened; the pool watches a
 * readying worker's opens under it too (runner/pool.ts), with its silence grace.
 *
 * @limitKind measured
 * @owner the testing library's runner (runner/case.ts NeedCache, runner/runs.ts, runner/pool.ts)
 * @unit milliseconds of wall time outside declared waits
 * @scope each group of needs a process opens at once (a property's needs at its readying, a choice's member at its
 *   first take, a run's run needs in the runner's process), judged over the process's work
 * @evidence packages/testing/out/need-open/ in TESTSYS lane CORE-2's toolchain clone
 *   (~/.cache/grizzle-release/TESTSYS/CORE-2/toolchain), the uncommitted record of `GRIZZLE_PG_CLUSTER=5967 sh
 *   forms.sh forms-cold-1` and `... forms-warm-2`: forms.sh, instrument.patch (each worker appends one JSON line per
 *   property it readies, the readying's wall and CPU milliseconds), forms-uncited.patch (no property cites a case
 *   deadline of its own), and per run <name>.readying.jsonl, .json, .time and .load. Beside it, lane GZ-FOUNDATION's
 *   ~/.cache/grizzle-release/TESTSYS/GZ-FOUNDATION/measure/overhead1.jsonl (a worker's first take of a built template,
 *   its open included, at 64 workers) and out/forms3.log (the forms at load 616 to 1,127, templates unbuilt, under a
 *   cited 240 s first-case deadline)
 * @observed 2026-11-16 10:30:19 to 10:32:41 UTC
 * @environment cassowary, Ubuntu 26.04.1 (Linux 7.0.0-1016-aws) on an AWS Graviton3 (arm64) instance with 64 logical
 *   CPUs and 247 GiB, Node 26.13.1; a private family of four PostgreSQL 19rc2 members (grizzle's scripts/pg/init.sh,
 *   fsync off, on GRIZZLE_PG_CLUSTER=5967) made just before; grizzle 0baff5d6, toolchain 88d76b7 (this lane's
 *   need-open phase); load average 391 to 468 from other sessions
 * @workload grizzle's template forms, test/pg/substrate/forms.test.ts (freshBase, freshInstalled, seated, rolledBack,
 *   oneOfTemplates, served), 150 cases each at full width (64 workers), every case under the runner's 60 s case
 *   deadline: first on the new family, every template unbuilt (each member's first worker builds it under its build
 *   lock while the others wait), then again with them built. A worker's readying is timed from before its first
 *   property of the module is imported to its needs open (each module's import, its import closure hashed for the
 *   template's name, the install's plan, the template's build or the wait on it, the clone pool started), so it bounds
 *   from above both the opens' work and any stretch of them in which their CPU did not move
 * @result unbuilt: 323 readyings, p50 0.6 s, p90 19.2 s, p99 32.2 s, slowest 34.7 s (oneOfTemplates; freshInstalled
 *   33.7 s, rolledBack 32.4 s, seated 28.3 s, freshBase 13.3 s, served 4.6 s); built: 295 readyings, p50 1.0 s, p90
 *   15.6 s, p99 20.7 s, slowest 22.9 s. No open failed; every property passed both runs (0 of 6 failed, 63 s each),
 *   where before this phase every first case of these forms was cut at 60 s at load 400 to 600. GZ-FOUNDATION's
 *   built-template first takes at load 300 to 350 reached 18.5 s; its unbuilt run at load 616 to 1,127 ended every
 *   first case within the 240 s it cited. Not measured: opens with fsync on, where a member's DROP DATABASE waits on
 *   the checkpoints it forces (RESOURCES saw clone waits to 84 s there); the longest stretch of an open with no CPU
 *   moved, apart from its whole readying
 * @decision 300 s: no open measured here took more than 34.7 s of wall time whole (at load 391 to 468), so no stretch
 *   of one without its CPU moving outlasted 34.7 s, under an eighth of the window; 3.3 times that whole open scaled to the worst load seen today (1,127,
 *   2.6 times as loaded: about 91 s), and above the 240 s within which every first case of the unbuilt forms ended at
 *   that load. The costs are lopsided: a window too short fails a property whose open was only slow, one too long only
 *   delays the report of an open that hangs, so the headroom is wide. This record bounded each open's CPU too, as one
 *   runner-wide open bound, until 2026-11-21 (lane NEEDBUDGET), when each need came to state its own budget. Unmeasured
 *   gap: opens at loads past 1,127, and with fsync on
 * @revalidate a family with fsync on, a run whose readyings come near a minute, a property reported unopened for a
 *   stall, a wait on another process's work found undeclared, another machine or a PostgreSQL repin
 */
export const needStallMillis = 300_000

/**
 * The share of one CPU one process of a case's tree must spend over a window of its deadline's wall time for its work to
 * count as moving (runner/work.ts progressOver, busiestBetween): a tree none of whose processes spends it over a whole
 * deadline, none starting, ending or writing, is stalled, blocked on something that will not come, and its case is hung.
 * A process that waits spends almost none, a case the machine slows still spends some, and the share sits between them;
 * a tree's processes are judged each apart, never summed, since forty that wait sum past it.
 *
 * @limitKind measured
 * @owner the testing library's runner (runner/work.ts, runner/case.ts guarded)
 * @unit CPU milliseconds per wall millisecond
 * @scope each process a guard counts over every window of every case's deadline, on every worker
 * @evidence ~/.cache/grizzle-release/CHECK-ROOT/scratch/idle.mjs (a Node process shaped like a worker: an IPC-free
 *   main thread with a pending timer and a worker thread parked on Atomics.waitAsync, as the watchdog's is) and
 *   ~/.cache/grizzle-release/CHECK-ROOT/out/flake/{solo,full-1,full-2,full-3,full-4}.tsv (every case of the
 *   toolchain's gate.test.ts#filledSubmodule, its wall and its own CPU with its waited-for children's, alone and under
 *   the toolchain's whole suite)
 * @observed 2026-11-17 05:15 UTC (idle.mjs); 2026-11-17 04:3x to 04:5x UTC (the gate cases)
 * @environment cassowary, Ubuntu 26.04 (Linux 7.0.0-1016-aws) on an AWS Graviton3 (arm64) instance with 64 logical
 *   CPUs and 247 GiB, Node 26.13.1; load average 220 to 880, 80 GB of swap in use during the suite runs
 * @workload idle.mjs: 60 s of nothing, its CPU read every 10 s. The gate cases: 32 cases alone, then four runs of the
 *   devtools package's whole suite beside the machine's other lanes
 * @result idle: 0.3 to 1.2 ms of CPU per 10 s after start, 0.003 % to 0.012 % of one CPU. The gate cases: the slowest,
 *   92.1 s of wall, spent 0.76 s and more of CPU, 0.83 % of one CPU; none spent less than 0.76 s in any case
 * @decision a thousandth of one CPU, 0.1 %: eight times the idle process's most and eight times under the slowest
 *   working case's least. At the runner's 60 s deadline a case must spend 60 ms in a minute to be moving
 * @revalidate a worker that does more while it waits (a heartbeat, a poll), which raises the idle side; a suite whose
 *   working cases spend less of a CPU than 0.8 % under load; another machine
 */
export const stalledShareOfCpu = 0.001

/**
 * How many turns of Effect's scheduler a case's guard gives a case that yielded in a quiet process (runner/work.ts
 * quietSince: no child of the work's started, no thread of a property's running, no client of a backend) before it
 * reads the case's work: a case found ended at one of them, the process still quiet and its own CPU within the
 * deadline, is cleared on the process's own counters and costs its guard no file (live.ts guardedSince). A count,
 * never a span of time: a turn is one hop of the event loop, a busy one, so the turns are also what a case that
 * outlives them spends before its guard's first reading. The turns judge nothing; a case is first judged when its work
 * is first read, and no later than the reading the guard made before there were turns (guardedSince `readsAt`).
 *
 * @limitKind measured
 * @owner the testing library's runner (live.ts guardedSince, runner/case.ts guarded)
 * @unit turns of Effect's scheduler (Effect.yieldNow), each one hop of the event loop
 * @scope every case of the runner that yields in a quiet process, on every worker and inline
 * @evidence ~/.cache/starter/yield-grace-evidence/ on metis-box: zz-turns.test.ts and zz-guard.test.ts (the planted
 *   cases), instrument-turns.patch (a guard that writes the turn each quiet yielding case ended at or was read at,
 *   its turns set to 256), turns.mjs (their histogram), turns-scratch-1.out and turns-turns-scratch-1/ (the planted
 *   cases, turns unbounded), turns-suite-clean/, turns-suite-clean.out and turns-suite-clean.log (this package's
 *   whole suite under the instrumented guard), before-{1,2,3}.out and bef-out-{1,2}.out (toolchain 499da97),
 *   final-{1,2,3}.out and fin-out-{1,2}.out (this change, final-5.patch over 499da97)
 * @observed 2026-12-26 02:0x to 02:5x UTC
 * @environment metis-box, Ubuntu 26.04.1 (Linux 7.0.0-1021-aws) on an AWS Graviton (arm64) instance with 64 logical
 *   CPUs, Node 26.15.1; load average 27 to 60 from the machine's other lanes; each run a systemd unit of 16 CPUs, 8
 *   workers
 * @workload planted: 5,000 cases of each shape, the turn each ended at. The suite: its 430 properties, 930 s, 37,849
 *   cases that yielded in a quiet process. Cost: 5,000 cases of each shape before and after
 * @result planted: a case awaiting a promise, eight promises in a chain, one yield, one setImmediate, or a fiber it
 *   forked ends at turn 1; one of n yields at turn n; one adjusting a TestClock at turn 3; one sleeping 1 ms on the
 *   live clock at turn 98 to 680. The suite: 24,401 of the 37,849 ended at turn 1 (64.5 %), 25,729 by turn 2,
 *   26,348 by 8, 27,426 by 16 (72.5 %), 28,299 by 32, 29,285 by 64, 29,926 by 128, 30,331 by 256 (80.1 %); past turn
 *   2 no turn holds more than 0.7 %. Cost, CPU of 5,000 cases, before then after: awaiting a promise 3.8 to 4.0 s then
 *   0.2 s; awaiting an immediate 3.6 to 3.8 s then 0.2 s; one yield 3.0 to 3.1 s then 0.1 to 0.2 s; 16 yields 3.7 to
 *   3.8 s then 0.7 s; 32 yields, which outlive the turns, 3.4 s then 3.6 to 3.9 s; a 1 ms sleep 4.5 to 4.6 s then 4.4
 *   to 4.6 s. A reading is 127 files and about 0.7 ms of CPU; a turn about 2 to 6 microseconds
 * @decision 16: every idiomatic short wait (a promise, a yield, an immediate, a fork joined, a clock adjusted) ends
 *   well inside it, and it holds 72.5 % of this suite's quiet yielding cases. Each doubling past it clears 1 to 3 %
 *   more of them and doubles what every case that outlives the turns spins before its reading: at 16 that spin is
 *   about a tenth of the reading it precedes, at 256 it would cost about as much as the reading
 * @revalidate a suite whose yielding cases mostly end between turn 17 and turn 64; an Effect whose scheduler takes
 *   more than one hop for a yield, or whose turn costs more; a guard whose reading costs much less than 127 files
 */
export const yieldGraceTurns = 16

/**
 * How many stall windows of wall time a piece of work may spend in declared waits on work, in all (runner/work.ts
 * boundOver): past it, it is over its bound however its waits are answered. A declared wait's wall time counts none of
 * the stall window, so a loop of waits one after another, each answered (a poll of a statement with nothing between,
 * the server active on each), never makes a window whole, and its CPU, the server's, never reaches its budget: such a
 * case was never judged (trunk@grizzle's pg tier at f1bf91a2f, 2026-11-22: three hours in
 * test/pg/substrate/budget.test.ts, its barrier polling pg_stat_activity with nothing between its statements, 6 s of
 * CPU on its worker, until a person ended it).
 *
 * @limitKind measured
 * @owner the testing library's runner (runner/work.ts boundOver, standingOf)
 * @unit stall windows of wall time spent in declared waits on work
 * @scope every case of every property, each need's open and each worker phase the pool watches, on every process
 * @evidence ~/Documents/toolchain/packages/testing/out/waited-measure/20261122T095912/ (lane TOOLCHAIN6), the
 *   uncommitted record: instrument.patch (each case's guard appends its wall, declared-wait and CPU milliseconds, its
 *   deadline, its outcome and its worker's directory to cases.jsonl as it ends), run.sh (the commands), run-*.log,
 *   cases.jsonl, summary.txt, environment.txt
 * @observed 2026-11-22 09:29:24 to 09:59:04 UTC
 * @environment cassowary, Ubuntu 26.04 (Linux 7.0.0-1018-aws) on an AWS Graviton3 (arm64) instance with 64 logical
 *   CPUs and 247 GiB, Node 26.13.1, PostgreSQL 19 on the workbench's grizzle-test and metis-test members; load average
 *   450 to 600 from the pin batch's other runs; toolchain b15c24f2 vendored by grizzle (hub main, 2026-11-22 ~03:20 CST)
 *   and metis (hub main 64ae5dd3)
 * @workload grizzle's heaviest pg modules by path, three runs at once (test/pg/write/compound-key and
 *   laws/rule-commit; laws/rule-whole and write/replace-cost; migrate/generated-fill-memory, closed/migrations and
 *   substrate/budget), and metis's packages/database integration/installation.test.ts (its whole installation),
 *   every case under the runner's 60 s deadline
 * @result 440 cases of the checkouts (kill trials' cases in worker trees left out), 438 passed and 2 failed: declared
 *   waits per case p50 21.9 s, p90 72.5 s, p99 271.3 s, slowest 439.3 s (444.2 s of wall, 4.7 s of CPU). Not measured:
 *   den's suites (its hub's vendored toolchain predates statements as declared waits), the grizzle runs' kill phases
 *   (stopped once their properties' cases were in), loads past 600
 * @decision 30 windows, 30 minutes at the 60 s deadline: 4.1 times the slowest case measured, and 2.7 times
 *   compound-key's 676 s of wall in all, waits and the rest, the slowest legitimate case known; at the worst load seen
 *   (1,127, about twice this run's) the slowest would wait about 880 s, half the bound. A bound too short fails a slow
 *   legitimate case; one too long only delays the verdict on a loop that never ends, so the headroom is wide. A
 *   property whose cases wait longer cites a deadline of its own, which scales the bound with it
 * @revalidate a case reported over its waited bound that was only slow, a suite whose cases wait past a quarter of the
 *   bound under ordinary load, another machine, a PostgreSQL repin
 */
export const waitedWindows = 30

/**
 * The most a strace(1) of the guard's writes to its trace a second (runner/intercept.ts STRACE_PREFIX): one strace
 * serves every stop of the tree it traces, so its own work bounds its trace, whatever the child does, at its fastest
 * calls naming its longest paths.
 *
 * @limitKind measured
 * @owner the testing library's runner (runner/trace-reader-thread.ts)
 * @unit bytes of trace a second of wall time, per strace
 * @scope every trace a guard's or a recorder's strace writes, on every process
 * @evidence ~/.cache/toolchain/isee-strace-evidence/ceiling.sh, ceiling-rename.sh and out/result.txt (lane
 *   ISEE-STRACE): one, four and sixteen perl tracees under one strace with the toolchain's prefix, each looping for 5 s:
 *   `stat` of a short path and of a 4,095-byte path of bytes strace escapes, and `rename` of such a path from a working
 *   directory 4,000 bytes deep (renameat names two paths and two descriptors' paths, the longest line a traced call
 *   writes); and the lane's RED review's renameat loop (its ceiling.sh, four tracees)
 * @observed 2026-12-05 15:14:19 to 15:14:49 and 16:03:00 to 16:03:23 machine time (this lane); the RED review's the same
 *   afternoon
 * @environment cassowary, Ubuntu 26.04 (Linux 7.0.0-1018-aws) on an AWS Graviton3 (arm64) instance with 64 logical
 *   CPUs and 247 GiB, strace 6.19, perl 5.40; load average 81 to 88, 207 to 210 (rename), about 120 (the review's)
 * @workload each call on a path that is not there, as fast as perl makes it, one to sixteen processes, the trace on ext4
 * @result short stat: 31,127 lines a second from one tracee (4.1 MB), 136,860 at most from four or sixteen (12.4 MB);
 *   the 4,095-byte stat: 20,320 lines (168.6 MB) from one, 221.4 MB a second at most (four tracees), strace saturated
 *   past four; rename: lines of 24,586 bytes, 161 to 186 MB a second at load 207; the review's renameat lines of about
 *   62 KB, 389 MB a second from four tracees at load 120. A sandboxed server's statx loop under the guard wrote 2.5 to
 *   4 MB a second (ISEE-PARTS, 2026-12-05), the one-tracee short-path ceiling
 * @decision 512 MiB a second (536,870,912 bytes): the most measured, 389 MB, rounded up to the next power of two. A
 *   ceiling too low fails a worker whose reader keeps up; one too high lets its traces hold more of the disk before a
 *   child fails, so the headroom is on the high side
 * @revalidate another machine, a strace or kernel upgrade, a new call in runner/traced-calls.ts, a TraceBound on a
 *   child that was only fast
 */
export const straceWriteCeiling = 536_870_912

/**
 * How often the reader thread reads every live child's record directory on from where it stopped (runner/trace-reader-thread.ts),
 * beside each drain's and each exit's reading: what a trace holds unread waits at most a period, and the
 * bytes it has read go from the disk at most a period after.
 *
 * @limitKind provisional
 * @owner the testing library's runner (runner/trace-reader-thread.ts)
 * @unit milliseconds of wall time
 * @scope every worker with a watched child alive, one reader thread a process
 * @guards without a period a trace is read only at a drain, and a unit that runs long (a sandboxed server's statx loop,
 *   3.45 GB over its unit, ISEE-PARTS 2026-12-05) holds every byte its child wrote until then
 * @measure the reader thread's CPU and its punches' over a gate's run with traced children, at periods of 0.25, 1 and
 *   4 s, against the peak bytes the traces held
 * @origin one second: a reading of an idle directory is a listing and a stat a file, so a period costs nothing a person
 *   sees, and the next period begins a period after the last pass ended, however long it read
 * @recorded 2026-12-05
 */
export const traceReadPeriodMillis = 1000

/**
 * The most bytes the reader reads of a file at once (runner/trace-reader-thread.ts): every reading of a record or a trace
 * goes on from where the last stopped, a chunk at a time, so no reading holds more of a file than this, however large
 * the file (a whole read of a 3.45 GB trace passed V8's longest string and lost its worker, ISEE-PARTS 2026-12-05).
 *
 * @limitKind derived
 * @owner the testing library's runner (runner/trace-reader-thread.ts)
 * @unit bytes
 * @scope each reading of a watched child's record or trace
 * @derivation sixteen times the longest line strace writes for a traced call (runner/traced-calls.ts): a rename or a
 *   link names two paths and two descriptors' paths, each at most PATH_MAX bytes escaped in at most four characters a
 *   byte, about 64 KiB with the call's other arguments (the longest measured, 24,586 bytes; the RED review's, about
 *   62 KB); a recorder's line is at most four fields of a path or a call's name. A chunk
 *   holds whole lines, so a reading moves past at least one, and the rest of a cut line waits for the next chunk
 * @from PATH_MAX (4,096, linux/limits.h); strace(1)'s escape of a byte, `\xHH`
 */
export const traceReadChunkBytes = 1_048_576

/**
 * The most bytes a worker's watched children's traces and records may hold on the disk together, past what its reader
 * read and punched out, before the reader fails the child whose file holds the most (runner/trace-reader-thread.ts,
 * TraceBound): the reader reads every live file each period and at each drain, a chunk at a time, and punches out what
 * it read, so files it keeps up with hold a period's writes and an eighth of the bound at most, however many there are.
 *
 * @limitKind derived
 * @owner the testing library's runner (runner/trace-reader-thread.ts)
 * @unit bytes
 * @scope every file of every watched child's record directory of one worker, held together
 * @derivation the write ceiling a second times two reader periods: two periods of the fastest strace's writes, one
 *   written and one more while the reader reads it. The reader is slower than the ceiling: it parses 11 to 41 MB of
 *   distinct lines a second (the RED review, one thread for every file), a repeated line costing it a lookup, so a
 *   worker whose children write distinct lines faster than that, for as long as the excess takes to reach the bound,
 *   fails a child loudly, as one whose punch failed or whose file is no trace (a line past traceReadChunkBytes, bytes a
 *   child wrote there) does, and the disk never holds more than the bound for it
 * @from straceWriteCeiling, traceReadPeriodMillis
 */
export const traceHeldBytes = (2 * straceWriteCeiling * traceReadPeriodMillis) / 1000

/**
 * The budgets one search runs under, and the bound its cases' orders carry: a case's deadline. `rotating` is how long
 * its rotating stream runs, to the runner's target (features.ts rotatingRounds) or a count of cases its property
 * states; `series` how many of a stream's cases one process is sent at once, an even share of the stream and a window
 * at least, or the count its property states; `shrink` how many candidates a failing case's shrink may run. Each is a
 * count of cases, never of time, so the same seed gives the same search on every machine.
 */
export type Limits = Readonly<{
	floor: number
	steered: number
	window: number
	rotating: Rotating
	series: Series
	shrink: ShrinkBudget
	deadline: number
}>

/** How long a rotating stream runs: until its bound meets the runner's target, or exactly `cases` cases. */
export type Rotating =
	| Readonly<{ kind: "to its target" }>
	| Readonly<{ kind: "counted"; cases: number }>

/** How a stream is cut into the series its processes are sent: into even shares, or `cases` cases to each. */
export type Series =
	| Readonly<{ kind: "even shares" }>
	| Readonly<{ kind: "counted"; cases: number }>

/** The runner's own budgets. */
export const runnerLimits: Limits = {
	floor: floorCases,
	steered: steeredCases,
	window: steeringWindow,
	rotating: { kind: "to its target" },
	series: { kind: "even shares" },
	shrink: { kind: "complete" },
	deadline: caseDeadlineMillis
}
