---
name: indefensible-numbers
description: Use when adding, reviewing or removing a number that bounds concurrency, retries, timeouts, intervals, batch or page size, a pool, a budget, a depth, hop or visit count, or a capacity, and first to decide whether that cap should exist at all; when a bound's JSDoc lacks its @limitKind evidence; when a library would choose a number for its caller; when the user says magic number, indefensible number, limit, throttling, empirical cap or measure it.
---

# Indefensible numbers

A number that bounds something is a limit, and a limit needs evidence. A name and a rationale do not defend it, and
neither does a JSDoc that says "reasonable" or "tuned". Every bound is **published**, **measured** or **derived**, or
it is a **provisional** debt that says so; anything else is an indefensible number, and it goes. And before any of
that, a cap must earn its existence: most caps that lack evidence guard nothing, and are deleted rather than defended.

A limit is a plain constant next to the code it bounds, its evidence in its JSDoc. There is no limits package, no
`Limit` type and no lint rule: review holds the policy.

## Should this limit exist at all?

Ask this first, before you classify or document anything. Writing evidence for a cap keeps revealing caps that should
never have existed, and a cap that guards nothing is not made safe by documenting it: it is deleted. In order:

1. **Is it a fact of something outside our code**, a vendor quota, a protocol constant, a platform maximum? Keep it,
   as `published`.
2. **Does it protect a shared resource from untrusted input**, a public endpoint's body size, a multi-tenant queue's
   depth? Keep it, `measured` or `published`, and name the threat in its `@scope`.
3. **Is it a genuine operating point that changes behaviour**, a batch size, a pool's size against a remote server, a
   timeout on something that can really hang, that a measurement supports? Keep it, `measured`, or the data's own bound.
   A tool's default is no evidence for a choice of ours: a client library's default pool size, batch size or width is
   never `published`, whether copied into our code or left to apply by omitting the option (omitting it deletes nothing:
   the library's default is still the bound). Where it guards something real it is passed explicitly, `provisional`
   until measured (question 5); where it guards nothing, the bound goes (question 4); and in a library of ours it is the
   caller's required input (below). `published` `configurable default` is only for a setting of another system the code
   runs under and must respect. A width over CPUs is read, never written: see "Concurrency limits" below.
4. **Otherwise, delete it.** A defensive cap on our own data or on trusted input protects nothing. Where the code
   genuinely cannot handle a size, fix the representation, not the number: cycle detection instead of hop and visit
   caps, an iterative walk instead of a depth cap, streaming instead of a buffer cap. Truncating text loses
   information: delete the truncation.
5. **Only a cap that guards something real but has no evidence yet is `provisional`**, and it must name what it guards,
   in `@guards`. "Just in case" names nothing.

Worked examples, one of each outcome:

- **Deleted.** effect-openapi-cli-generator resolved an OpenAPI document under `maxNodes: 10_000_000`, a cap on the
  nodes of a document its own user chose to generate from. Its user is the only one who could feed it a huge document,
  and the cap only turns their large document into an error. Trusted input, our own data: the cap goes, with no
  replacement.
- **Replaced by the representation.** The same resolver followed `$ref` chains under `maxHops: 64`, which stops a cycle
  by counting instead of seeing it, and refuses a legitimate chain of 65. It already tracks the chain it is on
  (`onChain`), so a cycle is detected exactly when a reference repeats; the hop cap goes, and the cycle is a typed
  error naming the reference that closes it.
- **Published.** A Vercel Function on the Pro plan runs at most 800 s (`https://vercel.com/docs/functions/limitations`,
  "Pro and Enterprise: 300s default, 800s maximum"): a fact of the platform, `published` with `@constraint hard quota`.
  A route's own `maxDuration` is the application's choice under that maximum, checked against it.
- **Measured.** A bulk loader's batch of 500 rows per INSERT is an operating point between one round trip per row and a
  statement too large for the server: measure rows per second at 50, 200, 500, 2,000 and 5,000 on the real table and
  machine, keep the smallest batch past which throughput stops rising, and record the run in `measured`'s seven tags.
- **Provisional.** The gate polls a snapshot's lock once a second: without a wait between looks, a waiting run spins a
  CPU for a whole `pnpm check`. That names what it guards, and nobody has measured the delay yet, so it is
  `provisional` with the measurement planned in `@measure`.

## What a limit is, and what it is not

A **limit** is a number the code bounds something by that someone could have chosen differently: how many at once,
how many times, how long, how often, how big, how much. `concurrency: 4`, `retries: 3`, `timeoutMs: 5000`,
`Schedule.spaced("1 second")`, `{ max: 10 }` on a pool, a page size, a batch size, a TTL, a deadline, a buffer's first
capacity.

**Not a limit**, needing no evidence:

- `0` anywhere;
- `1` anywhere but a time: one item, one attempt and one step are identities, while one second, one minute or one day
  is a choice;
- `-1` in a comparison or counting from the end;
- a data length and index arithmetic against it (`xs.length`, `text.slice(i + 2, i + 6)`, `items.length - 1`);
- a factor that scales, shifts, masks or reduces data (`ms * 1000`, `b & 0x3f`, `n % 2`, `2 ** k`, `x << 10`);
- an exact unit conversion named for its two units (`millisPerSecond = 1000`, `daySeconds = 86_400`; `dayMs = 86_400`
  is wrong);
- a code unit or a bit pattern, written in hexadecimal, binary or octal (`c >= 0x30`, `0b1010`);
- a member of a closed vocabulary (a binding typed `0 | 1 | 2`);
- a format's defining width or layout, a declaration whose JSDoc names the format with `@formatConstant`
  (`@formatConstant a SQLSTATE: five characters`, a shared-memory layout's slots);
- a test's own times, widths and sizes: a test's inputs are its own. `bench/` is no test: a benchmark's time limits,
  sample counts and workload sizes are limits; only a measurement probe's design (its candidate values, blocks and
  trials) is judged by whether its result separates the candidates ("How to measure"), not by evidence of its own. A
  test runner's width is not a test's input either: over CPUs it is a machine report (below), and where its workers hold
  sessions on a shared server, the sessions, roles and slots they draw on are limits.

**A number the machine reports is read where it is needed, never written down**: `availableParallelism()`, a cgroup's
quota, the process's memory. It is a fact of the run, not a choice. Only the report itself, or an exact partition of it
over the units that run on it (one worker a CPU, a main thread and one worker for each other CPU, items over workers),
is exempt. A factor, offset or reserve combined with it (`/ 2`, `- 1` that holds a CPU idle, `* 2`) is a limit with its
own evidence, whatever the "not a limit" list above says of its digits, and one that only shares a busy machine with
other jobs is deleted, since the scheduler already divides it; a per-unit cost (bytes a worker) is a limit with its own
evidence. Read the report of the resource that binds:

- `availableParallelism()` counts CPUs (on Linux the affinity mask, clamped by a cgroup's `cpu.max` quota, as libuv's
  `uv_available_parallelism` reads them; never a `CPUWeight` share, which needs no reading: weights divide CPUs fairly
  whatever the width). It is no bound for I/O, a pool or a remote server.
- The process's memory is `process.constrainedMemory()` where it reports a positive value below `os.totalmem()`, the
  cgroup's `MemoryMax`, and `os.totalmem()`, the host's, otherwise: with no constraint, Node 26 on Linux reports 2^64,
  and a platform without cgroups may report 0. Never `os.totalmem()` alone, which ignores `MemoryMax`. Work on the
  JavaScript heap is bound too by its own isolate's `heap_size_limit` (`v8.getHeapStatistics()`), which each isolate
  holds alone and no sibling shares: the smaller of that and its memory share binds.
- When a runner runs workers or jobs at once, over the report or over a task list, it divides the memory among the
  children that run at once and hands each its share; where each child would fan out over CPUs itself, it hands each its
  share of the CPUs too (at least one, the remainder given out), or better, flattens the work into its one pool of
  `availableParallelism()`. The inner work reads its share from the runner, never the machine's shared reports again
  (`availableParallelism()`, `constrainedMemory()`, `totalmem()`; an isolate's own heap limit is its own).

**A choice is its owner's input.** Before you defend a number, ask whose choice it is. A library takes a pool's size, a
timeout, a page size or a concurrency from its caller, **required and with no default**: never `options.max ?? 10`,
never `(ms = 250) =>`, never a constant the library picks on the caller's behalf. Delete the default rather than
document it. Check the input against the published limit that bounds it (a timer's delay from 1 to `timerMaxMillis`)
and name that range in the refusal. A library keeps only the limits of its own machinery, numbers no caller could
sensibly choose (grizzle's LATERAL threshold, the testing library's watchdog grace), and the application that calls it
keeps the rest beside its own code.

## Where a limit lives, and how its evidence is written

A limit is a `const` in the module that uses it; when several modules of a package read it, in the one that reads it
most, and the others import it; when several packages read it, in the lowest package the others depend on. A module of
constants gathered from elsewhere (a `limits.ts`) is no home: the reader of a bound should find its evidence where the
bound acts. A function that decides by a threshold takes the threshold as a parameter where a test drives that
decision with a smaller value; production passes the constant.

The JSDoc above the constant says what it bounds, where it is refused and why that is the place, then its evidence as
tags. Every kind starts with four:

- `@limitKind published`, `measured`, `derived` or `provisional`;
- `@owner` who sets it: another system by its pinned version ("PostgreSQL 19.0", "Node 26.13.1's timers"), or the
  code's own unit by file and function ("the testing library (live.ts's watchdog)");
- `@unit` what it counts, plural: "milliseconds", "bound parents", "steps of a decision's range";
- `@scope` exactly what one instance of the bound covers: "each case a search runs on a process's main thread", not
  "cases". A per-instance pool or semaphore is not an account-wide cap: every serverless instance and every worker
  holds its own.

Then its kind's tags. The tags are prose: review opens each.

### published

A number another system states.

```ts
/**
 * The longest counted repetition PostgreSQL's regex compiler accepts: str.regex refuses a pattern past it.
 *
 * @limitKind published
 * @owner PostgreSQL 19.0's regex compiler
 * @unit repetitions
 * @scope each bound of a counted repetition in one str.regex pattern
 * @constraint compile-time constant
 * @source https://github.com/postgres/postgres/blob/REL_19_0/src/include/regex/regguts.h#L95
 * @quote #define _POSIX2_RE_DUP_MAX 255
 * @verified 2026-11-27
 */
export const regexMaxRepeat = 255
```

- `@source`: an `https://` URL pinned to the exact release the code runs (a tag, a versioned docs path), anchored to
  the line that states the number. A moving branch is no source.
- `@quote`: that line, verbatim and short.
- The value is written as the source spells it (`2 ** 29 - 24` for `(1 << 29) - 24`), so the two compare at a glance.
- `@constraint`, one of five, naming what the number really is: `hard quota`, `protocol constant`,
  `compile-time constant` (a define of the build), `configurable default` (a setting's default the code runs under:
  say "default" in the scope) and `advisory threshold`. A vendor default is not a maximum, and an example or an
  advisory in a vendor's guide is an advisory threshold, not a quota.
- `@verified`: the day you opened the source and checked the number, `YYYY-MM-DD`. A repin re-verifies and re-dates it.

When a source states the number only as a formula over another, write the other `published` and this one `derived`,
quoting the formula with its URL and date in `@derivation`.

### measured

An operating value a measurement supports. All seven tags, each a sentence or more:

- `@evidence`: a resolvable record of the measurement, not a claim of success: the probe and the command that runs it,
  committed in the owning package's `bench/`, and the run's raw files in its uncommitted run output (`out/`,
  `bench/results/`), or authorized provider telemetry by its query. No credentials, personal data or raw sensitive
  errors.
- `@observed`: the actual interval, with its timezone.
- `@environment`: the machine (name, instance class, CPUs, memory), its load, the runtime and library versions, the
  provider, region, plan or account scope, the revision, and what makes a result transfer: the round trip to the
  server, its tier, vCPUs and storage. A pool or batch measured against loopback PostgreSQL does not transfer to a
  remote server.
- `@workload`: the operation, its input size and population (for a database, the table and index sizes and the
  item-size distribution), batching and aggregate concurrency, and every coupled bound held during the run
  (processes, width, pool, batch).
- `@result`: the sample size or duration, throughput, latency, throttles and errors, resource pressure, and which
  metrics are missing. Distinguish unique operations from duplicated log lines and retries.
- `@decision`: how the value follows from the result, and the unmeasured gap between the chosen point and the next
  measured one. Headroom follows from a stated mechanism (a wait or refusal target under a queueing model, a measured
  tail, a deploy's overlap, a reserve with its own evidence, a trade-off the owner states: what a larger value costs and
  what a smaller one risks), never a bare multiple.
- `@revalidate`: what invalidates it: an upgrade, another machine, another region or plan, a workload or concurrency
  change, newly observed throttling, and a change to any coupled bound `@workload` names.

A guess, an experiment's starting width or its planned candidates, and "seemed fast" are not measurements. An observed
failure threshold is not an operating point. A measured value cannot override a lower published quota.

A pool sized from measured traffic is `measured`, its model stated in `@decision` and its inputs in `@result`. Little's
law `L = λ·E[S]` takes the **mean** time a unit holds the resource (a session from checkout to return, not a request's
latency, not its p99, not its backend CPU alone), and gives the offered load, not a size. A pool that queues is sized
above it to a stated wait target: Erlang C for Poisson arrivals and exponential holds; Allen-Cunneen for general ones,
which gives the mean wait alone and needs the measured variability of arrivals and holds in `@result` (a tail target
under such traffic is measured, by replaying it). A pool that refuses is sized to a stated refusal probability by Erlang
B, which assumes Poisson arrivals and no queue. Size each process's pool for the most traffic one process carries (a
fixed fleet's peak over its fewest healthy processes; an autoscaled or serverless fleet's peak per instance, failover
before scale-out included), then check the sum at the most processes that may hold pools at once, peak scale and a
deploy's overlap included. These models hold only while `E[S]` does not grow with the pool; where the server's CPU,
locks or WAL make it grow, the pool is bounded by throughput and latency measured across widths. A closed-loop loader's
writers follow from throughput measured at several widths, never from one width's average divided out.

### derived

Arithmetic over other limits.

```ts
/**
 * The largest message the frontend/backend protocol carries.
 *
 * @limitKind derived
 * @owner PostgreSQL 19.0's frontend/backend protocol
 * @unit bytes
 * @scope one message from client to server, as its Int32 length counts it
 * @derivation PQ_LARGE_MESSAGE_LIMIT, which libpq.h defines as MaxAllocSize - 1 (<pinned URL>, verified 2026-11-14)
 * @from {@link maxAllocSize}
 */
export const messageMaxBytes = maxAllocSize - 1
```

- The initializer reads the limits `@from` names, and every other number in it is an identity, a unit conversion or a
  data length. Do not hide an invented factor or reserve inside an otherwise sourced formula; a derived constant that
  reads no limit is a number with evidence of its own: write it as that kind. A literal computed by hand in prose is
  not derived.
- **A derivation is no stronger than its weakest input.** If any input is provisional, a measured record whose
  `@revalidate` has fired, or an unmeasured fact (an assumed rate, window or latency, a guess, an estimate), the result
  is `provisional`: `@guards` names the work it bounds, `@origin` the formula and its weak inputs, and `@measure` what
  discharges them. Once they are discharged the result is `derived` where it is arithmetic over limits, and `measured`
  where it is a model over measured facts (a pool sized from traffic). An assumption stays one until it is measured: no
  ruling makes it a fact. Arithmetic does not raise the certainty of its inputs.
- `@derivation`: why this arithmetic bounds this resource.
- Arithmetic on a limit elsewhere that makes a new bound (`limit * 2` as a timeout) is a new derived limit: write it as
  one.
- When an input is re-verified or remeasured, read what derives from it.

### provisional

A protective cap no evidence defends yet. It exists so that work stays bounded while the evidence is found; it is a
debt, never an authority.

```ts
/**
 * How many decisions one mutation of a case edits in place, at most, before its one structural edit (mutate.ts).
 *
 * @limitKind provisional
 * @owner the choice-stream testing library (mutate.ts, a case's mutation)
 * @unit point edits
 * @scope one mutation of one case's tape
 * @guards without a most, a mutation's run of point edits, which halves in likelihood with each, could edit a tape all
 *   over, so a mutant would keep nothing of the seed it came from
 * @measure fuzz the library's plants for a fixed budget with at most 1, 2, 4 and 8 point edits a mutation, several
 *   seeds each, and keep the most that turns the most plants red soonest
 * @origin written with no evidence before the testing library came into this repository as one package in 20b4112
 *   (2026-11-13), from grizzle's, superstarter's and edullm's copies
 * @recorded 2026-11-16
 */
const pointEditsMax = 4
```

- `@guards`: what the cap guards, the unbounded work, wait or growth it stops. If it names nothing, or only "just in
  case", the number is no protective cap: delete it, or make it the caller's input.
- `@measure`: how the number will be defended: the measurement to run (on which machine, at which candidate values,
  deciding by what), or the source to find.
- `@origin`: where the number came from as it stands: the commit that wrote it, an old record whose revalidation fired.
- `@recorded`: the day the debt was written down.

Write `provisional` only for a cap that passed the five questions above: it guards something real, which it names, and
nothing published, measured or derived states its number yet. Never rename a guess into one of the other kinds. A
measured record whose `@revalidate` has fired (another machine, an upgrade) is no longer measured: measure it again if
that takes minutes, or demote it to provisional and cite the old record in `@origin`; never call stale evidence
`measured`.

Provisional debt is paid down, not carried: when you touch a provisional limit's owner, run its `@measure` if you can,
and write the result as `measured` (or the source as `published`). `rg '@limitKind provisional'` lists the debt.

## Concurrency limits

Bjorn (2026-12-11): "We want to fully parallelize everything." So a concurrency limit exists only where a resource
binds, and the width is that resource's, at its owner: read from the machine, derived from the owner's bound, a
`published` or `measured` constant the owner keeps, or `provisional` while its measurement waits; never a core count
written down, never a width chosen to share a busy machine:

- **CPU-bound work on worker threads or processes**: width = `availableParallelism()`, read by the outermost runner
  alone (machine reports above), unless each worker's memory binds first: then the memory share over the measured bytes
  a worker. CPU-bound work inside one Node process runs on one thread: `concurrency: n` over synchronous work
  interleaves, it does not parallelize. Parallel CPU needs workers.
- **Database or remote I/O**: the owner's bound, the pool (its share of the login's limit) or a published concurrency
  quota, and the producer pulls at that width. A published rate quota is enforced by rate-aware admission (see
  "Backpressure"); behind it, Little's law gives the offered load, and the in-flight width is sized above it as a pool
  is ("measured"), so it never starves the admitted rate and never stands in for the limiter.
- **Memory-bound work of varying size**: a byte-weighted admission at the owner, its capacity the process's share of
  memory (the runner's division, machine reports above) less its own measured baseline, and for objects on the
  JavaScript heap no more than its isolate's `heap_size_limit` less that baseline and the collector's measured headroom,
  with every per-byte cost measured. A single item larger than the capacity is refused with a typed error or streamed,
  never admitted past the bound.
- **A finite, materialized collection** whose items hold no OS resource, reach no narrower pool or limiter and amplify
  no memory: `"unbounded"`. Items that reach a pool or a limiter are pulled at its width (the bullet above).
- **Independent I/O, or work dispatched to workers, run one after another** (`Effect.forEach` without `concurrency`, or
  `1`) is a serialization to review, whatever the "not a limit" list says of `1`: there `1` is an identity only for
  mutual exclusion or causal order. Synchronous work in one process gains nothing from more, nor does an inner loop
  whose outer runner already saturates the same resource.
- **A measured knee** of a system's throughput is recorded at the owner of the resource that binds (a loader's pool, a
  login dedicated to it), against that resource's first-principles bound (its CPUs, IOPS, WAL, round trips), stated
  before the run. A knee in our own system below that bound is a bug to find, not a limit to keep; a knee at it, or in a
  system we cannot change, is kept `measured` at the owner's pool.

**Composition on a shared server.** PostgreSQL's roles are the cluster's, so a login's connection limit counts its
sessions in every process and every database, a database copied from a template included. The server's owner keeps, in a
test, two sums. First, over every login that is no superuser and not the provider's own: `Σ limits ≤ max_connections −
superuser_reserved_connections − reserved_connections − the provider's own sessions − our peak superuser sessions`;
superusers draw on the same slots and no role limit counts them, and a login of limit -1 has no limit to sum, so the
test also refuses any such login it does not expect. Second, `Σ limit × that login's measured peak session memory + the
superuser and provider sessions' memory + shared buffers + background and parallel workers' memory + the operating
system's page cache and baseline, each with its evidence ≤ RAM`. PostgreSQL's settings are read from the server, or from
a tier-pinned record a check compares with `SHOW`; the RAM and the provider's sessions come from the provider's
published record. Each login's owner keeps its pools' sum within its own limit. Overlapping workloads sum at their
deploy peak, and separate logins always sum: `max` replaces `sum` only where exclusion is enforced between them (one
pool whose size caps their union, or the retiring role's LOGIN revoked and its sessions ended before the other role is
granted LOGIN), never by a comment.

A role's limit is checked after the connecting backend takes its slot, and refuses only past the limit (`miscinit.c`
`InitializeSessionUserId`, "the connection limit is approximate"), so a login refuses spuriously when two sessions start
for its last slot, or a session replaces one whose backend has not yet exited. The server's reserved slots are checked
the same way (`postinit.c` `HaveNFreeProcs`), so at an exact fit of the first sum, another role's exiting or refused
backend can turn away a login well under its own limit. A connect-time 53300 ran nothing: retry it with jittered
backoff, a bounded number of tries with its own evidence, within any deadline the caller has, holding no other checkout
while it waits, and report a 53300 that persists as the error it is, to a caller with no deadline too. A test suite's
width is never written into a production login's limit, and a production limit never caps a test suite's width.

## A limit outside TypeScript

A shell script, a SQL migration or a config in another language keeps its limit where it takes effect, with the same
tags in that language's comments: a script's own number is a `readonly` at its top, its evidence above it. A settings file a deployment installs holds the literal; where a comment there would change what is
installed, the code that installs it carries the evidence. A number TypeScript also reads keeps its evidence in the
TypeScript that defines it, and the other copies point there.

## How to measure: a worked example

The testing library's watchdog grace (`watchdogGraceMillis`) is how long the main thread may go unanswered past a
case's hang moment before the watchdog ends the process. Its old record was taken on a retired macOS VM, so its
revalidation ("a different machine") had fired. It was measured again on cassowary in about a minute:

1. **Name what the number decides.** The grace separates a live case that is merely slow (it answers a ping when its
   synchronous segment yields) from one that never yields. So the quantity to observe is the latency of a live main
   thread's answer under realistic synchronous work.
2. **State the bound first principles give, before any run**: here, a ping waits for the synchronous segment in flight,
   so the slowest answer comes within the longest segment plus the machine's scheduling delay. For a throughput or
   capacity bound: the round trip, server and client CPU per item, WAL and IOPS, bytes held per item. In our own code, a
   result worse than the bound is a bug to fix, never a number to record; in a system we cannot change, it is measured
   and kept at our client's pool (see "Concurrency limits"). A result past a floor the bound sets (latency below the
   round trip, throughput above the server's CPUs) means the model or the probe is wrong.
3. **Build the smallest faithful probe**, with the command that reproduces it: its `probe.mjs` has a worker ping the
   main thread exactly as the watchdog does (postMessage, the answer through shared memory) while the main thread runs
   synchronous segments of 1 to 200 ms that allocate, between yields; `run.sh` runs it three times alone and four times
   at once, and records `uname`, `node --version`, `nproc` and `uptime` before and after.
4. **Run it on the machine the limit runs on, under its real load**, and keep every sample: 1,436 pings, each latency
   in the run's JSON files.
5. **Read the result honestly**: p50 46 to 49 ms, p99 197 to 200 ms, slowest 201 ms, every answer within the longest
   segment plus scheduling delay; and say what was not measured (the watchdog's own cost per case, and each trial's
   pressure: `run.sh` recorded `uptime` alone).
6. **Decide, stating the headroom's trade-off**: the grace must pass the slowest live answer, 201 ms, and past that it
   only decides whose report a hang gets, the guard's typed one or the watchdog's, at the cost of each real hang holding
   its worker that much longer. 5 s keeps alive a live case whose synchronous segment runs to seconds, and costs 5 s a
   hang, which are rare. Keep 5000.
7. **State what invalidates it**: a Node or V8 upgrade, another machine, a property that holds the thread for seconds,
   a watchdog report naming a case that yields.
8. **Write it** `measured` with all seven tags, and keep the suite that re-verifies its use (`blocking.test.ts`) green.

Commit the probe and its command in the owning package's `bench/`; only bulky raw samples stay in uncommitted `out/`. On
a shared machine, a throughput result is the neighbours' as much as the code's. Run every candidate in randomized order
within repeated blocks, compare candidates within each block (paired differences or ratios), and record each trial's
pressure as deltas of the `total=` counters of its cgroup's `cpu.pressure` and `memory.pressure` (and `io.pressure` for
disk or WAL work), never their moving averages. Reject a run where the spread of the paired differences across blocks
cannot separate the chosen point from the slower candidates, or cannot rule out a gain past the plateau that would
matter. Measure a scheduling-latency bound under the load it meets, and a throughput or batch operating point on the
target's topology.

When a measurement would take hours, touch a shared database or a provider, or spend money, do not run it to defend a
number: write it `provisional` with the plan in `@measure`. This skill never authorizes a load test, spend, or a write
to a shared database or a source system. Measure only inside authorized traffic, stop increasing load when throttling,
latency collapse or failures appear, and never amplify an outage to find a ceiling.

## Backpressure, not dropped work

Bound in-flight work with Effect's scoped concurrency, `Semaphore`, `Pool` or rate-limiting primitives at the resource
owner. A concurrency bound controls in-flight work, not requests per second; a rate quota needs rate-aware admission or
a finite event budget that provably fits it, retries and lifecycle events included. Work a bound cannot admit is refused
with a typed error that names the bound, before the work is sent, never clipped or skipped. A caller with a deadline
waits for a pool within its remaining deadline, and its expiry is a typed error naming the bound, never a library's
default acquire timeout; a worker that pulls with no deadline waits under backpressure until its scope ends. A checkout
is never held across a retry's backoff, unrelated I/O, another checkout or a wait for memory. Acquire resources in one
order, memory before the session: a read of unknown size reserves a real bound of it, or a streaming chunk, before it
checks out, releases what it did not use, and streams rather than asking for more memory while it holds the session; a
stream holds its session only while each chunk is consumed without such a wait, and otherwise reads in pages, releasing
the session between them. Queue overflow for later; never truncate the population; batching preserves every admitted
item. Retry only what a typed error says may succeed when run again, and never an ambiguous write or a COMMIT whose
outcome is unknown.

Do not delete an existing protective cap merely because its documentation is missing and thereby unleash unbounded
work: resolve its evidence, or write it provisional and report the missing authority.

## Review checklist

For every diff that touches a bound:

1. **Should it exist at all?** Run the five questions above on every number the diff adds, keeps or documents. A cap
   on our own data or trusted input, a hop, visit or depth cap where a representation would do, a truncation, a
   provisional limit whose `@guards` names nothing: delete it, or fix the representation.
2. **Classify each number** that stays: no limit (the list above), a machine report (read it), a choice (the caller's
   required input), or a limit. Hunt inline bounds, not only named constants:

   ```sh
   rg -n --glob '*.ts' --glob '*.tsx' --glob '!**/node_modules/**' --glob '!**/fixtures/**' \
     'concurrency:|times:|[Rr]etr(y|ies)|[Tt]imeout|[Bb]ackoff|millis|seconds|minutes|Schedule\.|max:|maxSockets' .
   ```

3. **No bare bound**: every limit is a named constant with its `@limitKind` JSDoc, including those in a comparison or a
   clamp (`depth > 8`, `Math.min(n, 100)`, `Date.now() - started > 5000`), in SQL or other text, or passed through a
   function.
4. **No default for a choice** (`?? 10`, `= 250`): a library takes it from its caller, required.
5. **Inside each JSDoc**: open a published source at its anchor and match quote and value; resolve a measured record or
   the command that reproduces it and check that `@decision` follows from `@result`; audit a derivation's inputs and
   factors; for a provisional limit, check that `@guards` names real unbounded work and `@measure` is a plan someone
   could run.
6. **Kind is honest**: no stale record called `measured`, no guess called anything but `provisional`, no published
   default called a maximum.
7. **The bound acts where it claims**: the resource it protects, its aggregation across instances and workers; and it
   lives beside that code, not in a module of constants.

A clean typecheck proves nothing about any limit's truth.

## Revalidation

A limit is as good as its evidence today. Revalidate:

- a **published** limit when its source is repinned (a new PostgreSQL, Node or provider version): re-open, re-quote,
  re-date `@verified`;
- a **measured** limit when any trigger in its `@revalidate` fires (an upgrade, another machine, a workload change,
  newly observed throttling): measure again, or demote it to provisional with the old record in `@origin`;
- a **derived** limit whenever an input changes: read everything that derives from it;
- a **provisional** limit whenever you touch its owner: run its `@measure` if it takes minutes, and write the result.

Report what you could not defend by path, limit, number and missing evidence. Never present a clean typecheck as proof
of a remote capacity.
