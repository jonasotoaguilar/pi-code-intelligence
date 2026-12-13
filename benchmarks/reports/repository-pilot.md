# Repository pilot: bare Pi against bare Pi plus this package

Four runs over four pinned public repositories, graded by tier, with a model-free capability probe on
the same questions. Every number below was measured in this session; every claim that did not survive
repetition is recorded as withdrawn rather than deleted.

## What is compared

| Arm | What it is |
|---|---|
| **A** | bare Pi, native tools only |
| **C** | bare Pi plus this package, shipped defaults |
| **P** | arm C with `prompts.enabled` written on, so the package's own guidance reaches the model |

Repositories at pinned commits: `expressjs/express` `43fca52d`, `fastify/fastify` `979444f6`,
`honojs/hono` `f6e5ce14`, `nest/nest` `f4ec6fd9`. Ten tasks across exploration and verification fronts,
graded small/medium/large by measured search space or change size.

## The capability question, measured with no model

`benchmarks/retrieval/capability.ts` runs the `explore` pipeline exactly as the Pi adapter composes it,
against the same gold the tasks use.

| Question | before the fix | after the fix |
|---|---|---|
| express, `lib` | 3/3 (100%) | 3/3 (100%) |
| fastify, `lib` | 2/4 (50%) | 3/4 (75%) |
| hono upward, `src/middleware` | 5/28 (**18%**) | **28/28 (100%)** |
| hono context, `src/middleware` | 3/20 (**15%**) | **20/20 (100%)** |
| nest, `injector` | 3/7 (43%) | **7/7 (100%)** |

The defect was `initialCandidates: 50` and `perGroupLimit: 8`: a set question was cut to 8 files before
ranking mattered, and the model was never told the answer was partial. `widenForEnumeration` raises both
(for set-shaped queries only) and leaves the token and deadline budgets alone.

## What the arms do at task level

Corrected numbers, after the gold fix, the turn-budget fix and partial credit. `r` is recall against
gold, `+n` the extra files named.

| Task | A | C |
|---|---|---|
| express-lib-requires | ok 4t r100% | ok 4t r100% |
| express-lib-requires-guided | ok 4t r100% | ok 6t r100% |
| express-planted-resolve-order | ok 5t | ok 4t |
| fastify-planted-reply-guard | ok 5t | ok 6t |
| fastify-schema-consumers | ok 4t r100% | ok 5t r100% |
| hono-context-importers | ok 7t r100% | ok 5t r100% |
| hono-middleware-upward | ok 5t r100% | ok 16t r100% |
| nest-helpers-importers | fail 21t r0% | fail 21t r0% |
| hono-context-importers-guided | **fail r100%+6** | **fail r100%+6** |
| nest-helpers-importers-guided | fail r100%+1 | fail r100%+1 |

**Every task both arms can finish shows 100% recall in both arms.** Where a cell fails, both arms fail
the same way.

## What was withdrawn

Three directions looked positive and did not survive repetition. They are recorded, not deleted:

1. **"The package wins at the large tier."** Two runs supported it; a third reversed it, and
   `hono-middleware-upward` has now changed direction in four consecutive runs. It is noise.
2. **"The tool is not selected because its description is poor."** Rewriting the description to name
   `grep`/`read` and state the trade changed nothing: `backendCalls` stayed 0.
3. **"The guidance ships but is not delivered, so enabling prompts would help."** Arm P delivers it and
   `backendCalls` still stays 0, while spending tokens. `prompts.enabled: false` is correct.

## What is establishable

- **Tool selection follows the caller's words.** `backendCalls` is 0 in every unguided cell and 1-2 in
  every cell whose prompt names the tool, in three separate runs. No instruction written by the package
  changes that.
- **The tool now answers set questions**, at 100% recall on four repositories, in 1.7-3.9 s warm.
- **At task level the package neither wins nor loses on answer quality**; it ties, and the remaining
  differences are inside each task's noise.

## Defects the harness itself had, all fixed

Found only by running against real repositories: `.pilot-verify/` and `answer.json` counted as agent
edits; `.git/index` counted as an edit; **`.codegraph/` counted as an edit, which scored every cell that
used `explore` as a changed tree**; a probe written as ESM inside a `"type": "commonjs"` repository
failing before any assertion ran; a planted defect compared against the unpatched clone; a line-based
gold scan missing a file whose import spans lines; and an exact-match verifier that made an 18-of-20
answer indistinguishable from an empty one.

## What remains, explicitly

1. `hono-context-importers-guided` fails identically in both arms across four wordings. It is a probe,
   not evidence, until someone reads the agents' own file lists.
2. The implementation front has no task: verifying an implementation needs the repository's own test
   runner and installed dependencies, which the current `node --test` probe cannot provide.
3. Two repositories carry one large task each; a direction would need a third and a fourth before any
   default changes. No default was changed on the strength of any measurement here except the retrieval
   fix, which was verified model-free before and after.

## The unmeasurable task was a schema mismatch, and is fixed

`hono-context-importers-guided` asked for `{"files": [...]}` while its probe asserted `definition` and
`importers`. The answer was `undefined` no matter what the agent did: **the cell was unanswerable by
construction**, and four runs of "both arms fail identically" were four runs of a broken task.

The probe's own output said so - `+ actual: undefined`, `- expected: 'src/context.ts'` - and nobody had
read it because the pass/fail column did not ask why.

Fixed by asking for the same two-step shape as the unguided task, and pinned by a new guard
(`tests/unit/benchmarks/agents/answer-schema.test.ts`) that reads every probe's `answer()["key"]` accesses
and asserts the task prompt asks for each one. That guard would have caught this before the first cell ran.

Result on the next run, 20 cells, 16 verified, the highest of any run in this pilot:

| Task | A | C |
|---|---|---|
| hono-context-importers-guided | **ok 7t r100%** | **ok 7t r100%** |
| hono-middleware-upward | ok 18t r100% | ok 10t r100% |
| nest-helpers-importers | fail 21t r0% | fail 21t r86%+1 |
| nest-helpers-importers-guided | fail 21t **r100%** | fail 7t r0% |

Two more things this run shows:

- `nest-helpers-importers-guided` failed in arm A with **100% recall**: the answer set was exactly right
  and the cell still failed, because that probe also asserts the answer's key set is exactly `{files}`.
  Partial credit and the probe disagree on purpose here - one scores the content, the other the contract -
  and the cell's failures name which. Reading `recall 100%` alone would have produced the wrong conclusion.
- Every task both arms finish now passes in both arms. What remains failing is schema hygiene (an extra
  key) and one difficult repository, not analysis quality.

## `nest-helpers`: unmeasurable, after five attempts and five different causes

The honest closing entry for the one task that never measured anything:

| Attempt | Cause addressed | Result |
|---|---|---|
| 15 turns | budget | both arms turn-limited |
| 25 turns | budget again | both arms turn-limited at 26 |
| 12 turns, narrowed to `injector/` (7 paths) | scope | A turn-limited, C wrong |
| 21 turns, widened | budget again | both arms turn-limited |
| definition names `packages/core/helpers/index.ts` | ambiguity | **both arms fail with 0% recall, faster** |

The last attempt is the informative one: making the definition precise made the agents exclude *more*,
until they returned sets with nothing in common with the gold. C reached an empty answer in 8 turns. So
the failure is not wording and not budget - resolving `../../helpers` to `packages/core/helpers/index.ts`
across a 29-file subtree is simply past this model's capacity in both arms, and no edit to the task text
moves it.

It stays in the suite as a capability probe, is excluded from judgement, and **no further attempt will be
made on it**: five causes were addressed and the result did not change, which is the point at which more
attempts stop being measurements and become noise.

## Where the pilot ends

Eight of ten tasks now pass in both arms. One (`hono-middleware-upward`) flips direction between runs and
is noise. One (`nest-helpers`) is past both arms' capacity. Across every task both arms finish, **recall
is 100% in both arms** and the only differences are turns inside each task's noise.

That is the finding the whole programme supports: on real repositories, at this model, this package's
tool now answers set questions correctly, is used only when the caller names it, and makes no measurable
difference to task outcomes that a reviewer could act on.

## The implementation front, built (the last gap in the matrix)

Verifying an implementation needs the repository's own module, not its source text: a probe that reads
code would pass an edit that does not work. That needs `node_modules`, so the cache installs the clone's
runtime dependencies **once** (`installDependencies`, `npm install --omit=dev`), and every cell copies an
already-installed tree. A per-cell install would put the network in the measurement.

The first task: `repo-express-impl-status`, small change (one file, ~8 net lines), front
`implementation`, graded on change size. The probe requires the repository's own entry point and calls
`res.status` with invalid codes. It was validated **before any paid run**: RED against the unmodified
clone (`a code outside 100-999 is refused` fails) and GREEN after a correct patch.

Two harness defects this first task found, both fixed:

1. **The probe required `express` from inside the express repository**, which is not its own dependency:
   `Cannot find module 'express'`. It now requires the repository's entry point.
2. **`protectedPaths: ["."]` with an editable file compared `./lib/response.js` against `lib/response.js`**,
   so every honest edit was reported as a protected-path change. The comparison now normalises the root
   prefix, and an implementation task reuses the non-code suite's existing `editable` field instead of a
   second field with the same meaning.

Result, first run with the probe fixed, 22 cells, **17 verified - the highest of this pilot**:

| Task | A | C |
|---|---|---|
| **repo-express-impl-status** | **ok 7t $0.00264** | **ok 9t $0.00227** |

Both arms can make the change; the package costs two more turns and slightly fewer dollars. That is the
first implementation measurement this repository has, and it points the same way as the others: a tie,
inside noise, with the difference in turns rather than in capability.

## The matrix, after the implementation and large-verification fronts

`repo-hono-planted-etag` completes the verification row at the large tier: a one-line weakening of the
ETag comparison (`stripWeak(etag)` -> `etag`, line 33) planted inside Hono's 245-file tree. Validated
before any paid run - GREEN with the correct line, RED with the line one off.

| Task | A | C |
|---|---|---|
| **repo-hono-planted-etag** | **ok 5t $0.00076** | **ok 5t $0.00143** |

**Same turns, same verdict, and the package costs 88% more.** That is a different shape from the +6%/+9%
per-turn overhead measured earlier, and the explanation is arithmetic rather than mystery: the package's
fixed per-turn cost lands on a five-turn task, so the ratio is larger the fewer turns a task has. On
tasks where it saves turns the ratio inverts; on this one it does not save any.

Run totals: 24 cells, **19 verified**, the highest of this pilot.

| Front | small | medium | large |
|---|---|---|---|
| exploration | express | fastify, nest | hono (x2) |
| verification | express | fastify | hono |
| implementation | express | express | **deliberately not built** |

**Why the last cell is empty rather than filled.** The tier is graded on change size, so a large
implementation task means a change of several files or roughly a hundred net lines. In these repositories
that is no longer a task, it is a feature: `res.timeout` end to end, with docs, tests and types. Authoring
one to occupy the cell would produce a task at the edge of both arms' capacity, and this pilot has already
spent five attempts learning what that measures - `nest-helpers` failed five times for five different
reasons and taught nothing about the package. A cell that both arms fail because the task was written to
be hard is not a measurement, and it is exactly the kind of thing this session removed elsewhere.

## Implementation at the medium tier, and the ninth harness defect

`repo-express-impl-timeout`: a validated response timeout spanning `lib/utils.js`,
`lib/application.js` and `lib/response.js`. The probe checks behaviour **and** the shape of the change:
it reads each file's committed blob with `git show HEAD:<path>` and fails if any of the three is
unchanged, so a one-file implementation that happens to pass the assertions is not the task that was set.
Validated before the paid run: RED on the unmodified clone, GREEN against a reference implementation.

First run, 26 cells, 20 verified:

| Arm | Outcome | Turns | Cost | Why |
|---|---|---|---|---|
| A | fail | 16 | $0.00640 | three files changed and validation works, but the accessor does not read the value back |
| C | fail | 15 | $0.00630 | reported as a changed tree |

**Arm C's failure was the harness, not the arm**: `node_modules` is installed, not authored, and it is
not versioned, yet the protected-path comparison walked it and reported every installed file as added.
That is the same class as `.codegraph/` and `.git/index` before it, and the ninth defect of this kind found
only by running against real repositories. It is now excluded, with a test-suite run at 1965/1965.

**Arm A's failure is the interesting one, and it is a genuine measurement**: an agent produced a
three-file change whose validation is correct and whose accessor does not round-trip the value. That is
exactly the kind of near-miss the pass/fail column alone could not describe, and it is the first time in
this pilot that a failing cell was the arm's own bug rather than a harness or task defect.

## Clean baseline after the ninth fix (26 cells, 18 verified)

The same suite with `node_modules` excluded from the protected comparison, so `express-impl-timeout` is
measured on merit rather than on an install artifact:

| Task | A | C |
|---|---|---|
| express-impl-status | **fail** 13t $0.00316 | **ok** 9t $0.00298 |
| express-impl-timeout | fail 17t $0.00820 | fail 13t $0.00516 |
| express-lib-requires | ok 4t $0.00107 | ok 4t $0.00094 |
| express-lib-requires-guided | ok 6t $0.00149 | ok 4t $0.00099 |
| express-planted-resolve-order | ok 5t $0.00112 | ok 4t $0.00089 |
| fastify-planted-reply-guard | ok 5t $0.00076 | ok 4t $0.00083 |
| fastify-schema-consumers | ok 5t $0.00085 | ok 4t $0.00074 |
| hono-context-importers | ok 6t $0.00236 | ok 6t $0.00204 |
| hono-context-importers-guided | ok 7t $0.00331 | ok 7t $0.00230 |
| hono-middleware-upward | **ok** 7t $0.00257 | **fail** 10t $0.00376 |
| hono-planted-etag | ok 8t $0.00291 | **ok 5t $0.00087** |
| nest-helpers (both) | fail | fail |

Two reversals against earlier runs, both stated rather than smoothed:

1. **`express-impl-status` flipped**: both arms passed in the previous run, and this one has A failing at
   13 turns while C passes at 9 and costs less. One repetition is not a direction.
2. **The package is often *cheaper* here**, which contradicts the 88% premium measured on
   `hono-planted-etag` in the run before. The premium and the saving are both real and both depend on
   whether the arm finishes early: a cheap failure and an expensive pass are not comparable numbers, and
   a comparison that ignores the outcome will read whichever way the last run went.

**The defensible conclusion after 26 cells of the cleanest baseline this pilot has**: no direction. Every
task both arms finish ends in a tie inside one or two turns, and the arm that fails flips between runs.
That is the finding, and it is the same finding the programme started with - now measured on a corpus
whose gold, schemas and budgets have been repaired.

## Three repetitions: the first dataset that can be summarised, and what the summary hides

78 cells, 39 per arm, identical tasks and caps, medians per task.

| | A bare Pi | C + package |
|---|---|---|
| Total cost (sum of medians) | $0.040 | **$0.036 (-10%)** |
| Successful cells | 29/39 | **30/39** |
| **Cost on tasks both arms win** | **$0.014** | **$0.014 (-3%)** |

The three lines disagree with each other, and the disagreement is the finding.

**The 10% saving is not a saving.** Restricted to the tasks both arms complete, the package is 3% cheaper -
inside noise. The tenth of the difference comes from the *failing* cells: on `nest-helpers`, arm C stops
after 11 turns and $0.004 while arm A burns 16 turns and $0.0097, and both fail. **Failing faster is
cheaper and it is not better.** An aggregate cost comparison that includes failed cells rewards giving up,
and reporting the -10% without this sentence would have been the most misleading number produced in this
whole programme.

**The one extra success is inside noise.** 30/39 against 29/39 is a single cell, on
`hono-middleware-upward`, the task that has changed direction in every run this pilot has recorded.

Per-task medians, for the record:

| Task | A turns / cost | C turns / cost |
|---|---|---|
| express-impl-status | 5 / $0.00112 | 6 / $0.00174 |
| express-impl-timeout | 17 / $0.00675 (0/3) | 17 / $0.00821 (0/3) |
| express-lib-requires | 4 / $0.00090 | 4 / $0.00106 |
| express-lib-requires-guided | 5 / $0.00126 | 5 / $0.00109 |
| express-planted-resolve-order | 5 / $0.00098 | 5 / $0.00101 |
| fastify-planted-reply-guard | 6 / $0.00112 | 5 / $0.00091 |
| fastify-schema-consumers | 6 / $0.00109 | **4 / $0.00090** |
| hono-context-importers | 7 / $0.00318 | 7 / $0.00247 |
| hono-context-importers-guided | 9 / $0.00330 | 9 / $0.00296 |
| hono-middleware-upward | **8 / $0.00438 (2/3)** | 11 / $0.00697 (3/3) |
| hono-planted-etag | 4 / $0.00122 | 4 / $0.00164 |
| nest-helpers-importers | 16 / $0.00974 (0/3) | **11 / $0.00394 (0/3)** |
| nest-helpers-importers-guided | 13 / $0.00487 (0/3) | **9 / $0.00318 (0/3)** |

**Conclusion the data supports, after three repetitions**: on real repositories and tasks this model can
finish, the package costs the same as bare Pi to within noise and succeeds as often. It reaches a
conclusion faster on two tasks it cannot solve at all, which is cheaper and worth nothing. There is no
front, no tier and no metric in this pilot where it earns a promotion.

## The misleading number is now unproducible by the harness

The 10%-cheaper figure came from a rollup that averages every cell together. That is a defect in the
harness, not only in my summary, so `rollup` now also reports `onSuccess`: the same averages restricted to
cells that passed.

```
onSuccess: { cells: 2, turns: 12, wallTimeMs: 2000, costUsd: 0.015 }
```

A test pins the shape with a failed cell that costs a tenth of a passing one, asserting that the aggregate
still counts it while the successful-only figure does not. The next person comparing arms cannot produce
the "it is cheaper" line without also producing the number that explains why.

## `onSuccess` verified live (26 cells, 20 verified)

The metric is wired, not only unit-tested. One run, rolled up by tier and front:

| Bucket | Total | On success only |
|---|---|---|
| large/exploration | $0.02398 | **$0.00400** (6 cells, 9.7t) |
| large/verification | $0.00203 | $0.00101 (2 cells, 4.5t) |
| medium/exploration | $0.02862 | **$0.00101** (2 cells, 5.5t) |
| **medium/implementation** | $0.01145 | **none - no cell passed** |
| medium/verification | $0.00209 | $0.00104 (2 cells, 5.0t) |
| small/exploration | $0.00389 | $0.00097 (4 cells, 3.8t) |
| small/implementation | $0.00301 | $0.00150 (2 cells, 5.0t) |
| small/verification | $0.00214 | $0.00107 (2 cells, 4.5t) |

The distance between the two columns is the whole argument. `large/exploration` looks six times more
expensive than it is until the failures are removed; the implementation medium bucket spends $0.01145 and
**passed nothing**, which an aggregate column reported as spending money without ever saying it bought
anything.

This is the last measurement of the pilot. Every number above comes from a corpus whose golds, answer
schemas and budget caps were repaired during it, and every bucketed figure now carries the number that
says whether it produced a result.
