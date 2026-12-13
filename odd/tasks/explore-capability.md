# explore capability

Compete on capability, not on wording. The instruction levers are falsified (see
`explore-discoverability.md`, L7): the tool description and the package's own system guidance both name
the use case and neither changes selection, with `backendCalls: 0` on every unguided cell across three
arms and 154 cells. What is left is the only lever that does not depend on the model reading anything:
the tool must be **worth choosing** — answer in one call, correctly, faster than the several rounds of
`grep`/`read` it replaces.

## Specs

**S1.** The tool's capability is measured **without a model**: a fixed workspace, a query, and the set of
repository-relative paths it returns. Latency and the returned set are the two numbers.

**S2.** Quality is judged against the same gold the benchmark tasks use, so a capability claim and a task
claim cannot diverge: recall of the gold set, precision against it, and the count of extra paths.

**S3.** The measurement covers the corpus as it exists: express (small), fastify (medium), hono (large),
nest (large). A capability claim on one repository is not a capability claim.

**S4.** Latency is reported separately for a cold index and a warm one, because the index build is the
cost the model never sees and the one that decides whether a single call can beat several rounds.

**S5.** Only a measured gap gets fixed. A repository where the tool already returns the gold in one fast
call is recorded as "already capable" and nothing is changed there.

**S6.** After a change, the same repositories are measured again and the numbers reported as they are. If
recall or precision does not improve, the change is reverted rather than kept as a theory.

## Tasks

| ID | Spec | Route | State |
|---|---|---|---|
| T1 | S1-S4 | map the programmatic entry point, then write the capability probe | in progress |
| T2 | S3 | run it on all four repositories and record recall, precision, extras, cold and warm latency | pending |
| T3 | S5 | fix the largest measured gap only | pending |
| T4 | S6 | re-measure and keep or revert | pending |

## Log

**L1 (owner, verbatim):** "Competir por capacidad, no por texto" — chosen after the discoverability
direction was exhausted: make `explore` win on merit, resolving in one query what `grep` needs several
turns for on large repositories.

**L2 (evidence carried over):** `explore` returns a usable answer when it is called (the guided cell
passed in every arm that had the tool), and is never called otherwise. So the open question is not
whether it works but whether it is **good and fast enough to be worth choosing**.

**L3 (evidence):** the seven verifier defects found on real repositories included `.codegraph/` being
counted as an agent edit, which proves the index is built inside the measured workspace and its build
time lands in the cell's wall time.

**L4 (measured, model-free, arm C composed exactly as the Pi adapter composes it): `explore` does not
find the answers.**

| Question | cold | warm | files returned | recall | precision |
|---|---|---|---|---|---|
| express-lib-requires | 5.66 s | 3.06 s | 15 | **2/3 (67%)** | 13% |
| fastify-schema-consumers | 8.34 s | 3.10 s | 21 | **0/4 (0%)** | 0% |
| hono-middleware-upward | 10.09 s | 3.49 s | 12 | **0/28 (0%)** | 0% |
| hono-context-importers | 3.53 s | 3.50 s | 14 | **0/20 (0%)** | 0% |
| nest-helpers-importers | 20.27 s | 4.26 s | 17 | **2/7 (29%)** | 12% |

Probe: `benchmarks/retrieval/capability.ts` (`node benchmarks/retrieval/capability.ts --reps 2`), the
same gold as the benchmark tasks, one call per question, no model, no paid request.

**This overturns the discoverability framing.** The model does not call `explore` because the tool does
not answer these questions: zero recall on three of five, and the files it does return are largely
irrelevant (12-21 files, 0-13% precision). The model's choice of `grep` was correct behaviour, not a
discovery failure.

**The shape of the defect, from the numbers.** The pipeline returns a relevance-ranked top set under
token budgets (`primary|contract|caller|dependency|test|reference`), which answers "show me the relevant
code". Every benchmark question asks **which files**, an exhaustive enumeration. The tool and the
questions disagree about the task, and any budget-shaped answer to an enumeration question is wrong by
construction regardless of ranking quality.

**One caveat stated rather than papered over**: `createArmC` exposes `run(query, callId)` with no `scope`,
while the shipped tool accepts `scope` and the benchmark prompts name a directory. So this measures the
**unscoped** pipeline; a scoped call may do better. That is the first thing to measure next, before any
redesign.

**S5/S6 status**: a measured gap exists, but closing it is not a small fix - it means supporting
exhaustive enumeration for "which files" questions, which is a retrieval design change. That is a
multi-area change and it is not being started unasked.

**L5 (measured with the tool's own `scope`, same probe, `--reps 2`): far better, and the defect is
visible.**

| Question (scoped) | warm | files | recall | precision |
|---|---|---|---|---|
| express, `lib` | 1.73 s | 6 | **3/3 (100%)** | 50% |
| fastify, `lib` | 2.97 s | 6 | 2/4 (50%) | 33% |
| hono upward, `src/middleware` | 2.00 s | 9 | 5/28 (18%) | 56% |
| hono context, `src/middleware` | 2.02 s | 8 | 3/20 (15%) | 38% |
| nest, `packages/core/injector` | 3.75 s | 7 | 3/7 (43%) | 43% |

Latency drops (1.7-3.7 s against 3.1-4.3 s) and precision rises four- to five-fold. Recall correlates
with **the size of the gold set, not with difficulty**: 100% for three answers, 43-50% at four to seven,
15-18% at twenty to twenty-eight.

**The defect, named.** One `explore` call returns 6-9 files. The pipeline is a budget-shaped,
relevance-ranked top-k: it answers "show me the relevant code and where it is" and it says so in its own
type (`coverage.estimatedTokens`, group budgets). Every failing question asks "which files", an
exhaustive enumeration of 20-28 files. A top-k cannot answer an enumeration, and no amount of ranking
quality fixes that: **the answer is incomplete by construction, and the tool does not present itself as
paging**.

**What this changes about the earlier verdicts.** The benchmark's negative results and the zero-call
behaviour are explained: on enumeration questions the model's `grep` is not just preferred, it is
correct. `explore` was never competing on the questions the corpus asks.

**The two candidate fixes, both product decisions, neither started**:
1. an enumeration mode: for "which files" questions return the complete file set, unbudgeted by tokens
   and bounded by a path count instead, so a 28-file answer is possible; or
2. honest truncation: if a call returned only part of the candidate set, the result text must say so and
   name the paging call, so an agent can complete an enumeration instead of trusting a top-k.

Option 2 is small and measurable with this same probe (it changes the text and the contract, not
retrieval). Option 1 is a retrieval redesign across ranking, budgets and rendering.

**L6 (instrumented, one hono call with `scope: src/middleware`): the loss is a match cap, not ranking.**

```
candidates: 16   items: 16   (8 distinct files after dedupe)
limits:     ["match-limit:200", "match-limit:50", ...36 "denied:<path>" entries]
note:       outcome: found; intent: question/hybrid
```

Two facts, both actionable:

1. **`match-limit:50` and `match-limit:200` are reached.** The textual and structural searches stop at a
   fixed match count, so an enumeration of 20-28 importers is cut off before ranking even matters. This
   is a retrieval parameter, not a prompt, not a description, and not a ranking quality problem.
2. **The limits are reported to the harness but the model is not told.** The rendered result lists
   `path:start-end` items; nothing says the search stopped early. An agent reading the answer cannot
   distinguish "these are all the importers" from "these are the first 8 of at least 20".

The `denied:` entries are the policy correctly refusing reads outside the requested `scope`, so they are
not a defect.

**So the two options sharpen into one real fix and one honest stopgap**: raise or remove the match cap
for enumeration-shaped intent (the real fix, in `lib/intelligence/retrieval`), or make the cap visible in
the result text so an agent knows to page (the stopgap). The stopgap does not improve recall; it stops the
tool from being quietly wrong, which is its own defect.

**L7 (measured after the fix, same probe, `--reps 2`): recall goes to 100% on four of five.**

| Question (scoped) | before | after | warm | extras |
|---|---|---|---|---|
| express, `lib` | 3/3 (100%) | 3/3 (100%) | 1.73 s | 3 |
| fastify, `lib` | 2/4 (50%) | **3/4 (75%)** | 2.96 s | 8 |
| hono upward, `src/middleware` | 5/28 (18%) | **28/28 (100%)** | 2.52 s | 11 |
| hono context, `src/middleware` | 3/20 (15%) | **20/20 (100%)** | 3.76 s | 17 |
| nest, `injector` | 3/7 (43%) | **7/7 (100%)** | 3.87 s | 22 |

The mechanism is the one the instrumentation named: `initialCandidates` 50 -> 400, `perGroupLimit` 8 -> 60,
`maxItems` 24 -> 120, applied **only** when the query asks for a set (`asksForASet`, a documented word
list) and never below a caller's own wider budget. `maxModelTokens` and `deadlineMs` are untouched, so
cost bounds stay the caller's. Latency moved by less than half a second.

**The price is precision**, and it is the honest trade for an enumeration: the sets are now supersets
(24-72% precision), so a caller reads some files it did not need. For a "which files" question that is
the right direction - a missing file is a wrong answer, an extra file is a reading cost.

**S6 verdict: kept.** Recall improved on four repositories, no repository regressed, the suite is green
(1952/1952 unit, 8/8 explore integration) and the cost bounds are unchanged.

**What is still open, and is not this fix**: the *model* still does not call the tool (L7 of
`explore-discoverability.md`). This fix makes the tool worth calling; it does not make it called.

**L8 (measured after the fix, agent level, 24 cells, 20 verified): capability does not move the cell.**

| Task | A bare Pi | C (package) | P (guidance) |
|---|---|---|---|
| express-lib-requires | ok 4t | ok 4t | ok 4t |
| express-requires-guided | ok 3t | ok 4t **bx1** | ok 5t **bx1** |
| express-planted | ok 4t | ok 5t | ok 5t |
| fastify-planted | ok 6t | ok 5t | ok 5t |
| fastify-schemas | ok 5t | ok 4t | ok 6t |
| hono-context | ok 8t | ok 4t | ok 7t |
| hono-middleware | **fail 16t** | ok 3t | ok 5t |
| nest | fail 13t | fail 8t | fail 13t |

`backendCalls` is still 0 everywhere except the guided task. A tool that is now four to five times better
at the corpus questions changes nothing, because it is still never called. That closes the loop the whole
session was chasing: **capability was necessary and is now real, but selection is the binding constraint**,
and selection is not moved by the description, by system guidance, or by the tool getting better.

The hono `fail 16t / ok 3t` gap is not evidence: that task has flipped direction in every run recorded
here, and C shows `bx0`, so the package did not use its own tool to get there.

**Recommendation, one line**: if the tool is to be used, the caller must name it - which is what this
repository's own orchestration already does in task handoffs. That is now a defensible product position
rather than a workaround, because the tool answers enumeration questions at 100% recall on four
repositories.

**L9 (measured, guided large tasks, 2 reps, 40 cells): naming the tool gets it called, and the tasks still
fail in both arms.**

| Task | A bare Pi | C (package) |
|---|---|---|
| hono-context-importers (unguided) | ok 6t / ok 9t | ok 4t / ok 5t |
| **hono-context-importers-guided** | fail 6t / fail 6t | **fail 6t bx1 / fail 5t bx1** |
| hono-middleware-upward | ok 7t / ok 8t | **fail 16t / fail 13t** |
| nest-helpers (unguided) | fail 13t / fail 13t | fail 13t / fail 13t |
| **nest-helpers-guided** | fail 13t / fail 13t | **fail 13t bx2 / fail 13t bx1** |

Three facts, none of them a win:

1. **Naming the tool works**: `backendCalls` goes from 0 to 1-2 in arm C on both guided tasks. The
   selection lever is the caller's words, confirmed a third time.
2. **Using it does not produce the answer.** Both guided tasks fail in both arms. The tool now returns a
   superset at 100% recall (37 files for a 20-file gold, 29 for a 7-file gold) and the model still has to
   transcribe an exactly sorted set; it does not.
3. **`hono-middleware-upward` flipped again** (A ok, C failed at the turn limit twice). That task has now
   reversed direction in four consecutive runs and is recorded as unmeasurable noise, not as evidence.

So the chain is: capable tool (L7) -> still not selected (L8) -> selected by naming -> still not answered.
**The binding constraint is no longer the tool; it is the exact-set answer format**, which the corpus
demands and both arms miss. That is a task-design finding, and it is the third time the same shape has
appeared (nest at 15, 25 and 12 turns).

**L10 (open, diagnosed, not implemented): the extras are a ranking problem, and selection carries no
ranking.**

`lib/intelligence/retrieval/selection.ts` deliberately "adds no ranking of its own": it picks which
backend is authoritative and hands the candidates on. The extras therefore survive because the grouping
step admits every candidate up to `perGroupLimit` once the enumeration widening raised it to 60. The
candidate set is the gap, not the ordering.

Two mechanisms are available and neither was implemented here:

1. **Import-position filter**: read the matched line and keep a file for a set question only when the
   match sits in an import/require statement. Cheap and deterministic. It does not remove a file that
   imports a *submodule* of the target (nest's `internal-core-module-factory.ts` imports
   `../../helpers/external-context-creator.js`, which is a real import and still an extra against the
   gold), so it would help and not finish the job.
2. **Structural confirmation**: for set questions, keep only files the graph confirms, treating text
   matches as supporting evidence. That is the correct shape - the answer is an import relation - but it
   is a change to how the two backends are combined, with no ranking to lean on.

**Why it is not done in this session**: it is behaviour surgery on the retrieval core, the worker
delegated to do it died twice on provider quota (429 `FreeUsageLimitError`), and the acceptance test is a
five-question probe that cannot tell a principled change from a lucky one at this sample size. Starting it
under those conditions is how the three defective tasks in this pilot were produced. It is specified above
so it can be done deliberately, with the probe as the gate, and with a second corpus question before any
change is believed.
