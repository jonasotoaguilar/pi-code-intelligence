# bench-v3 `large-v1` pilot — first 6 cells of `large-v1-live-1` (T27/T28, S66 C5, S68, S33)

Spec: `odd/tasks/context-engine-optimization.md` (read to `## Log`), task selection in `bench-v3-large-task-selection.md`, pilot artefacts in `/tmp/gpVhAK5X/large-v1-live-1.RKRiHL/` (`cells/`, `aggregate.json`, `report.json`, raw transcripts kept with `--keep-raw`). No paid calls were made for this analysis; every number below is copied from those artefacts.

**Headline.** 6 of 24 planned cells ran; 0 verified. The wave stopped on the
$0.80 budget cap — but the provider-billed cost actually spent was **$0.168**, not
$0.80 (see §4: the stop is the runner's predictive check, not money spent).
More importantly, in **all 6 cells the behavioural Go test passed** (`ok 2` in the probe TAP) and the cell still failed: the probe's first assertion — *every* reference-change file must differ from HEAD — is what failed. The pilot therefore measures a probe-design defect and a budget-forecast stop at least as much as it measures the model. Under S68 the result is inconclusive: no verified success in any arm, so no success difference, cost-per-success ratio, or bootstrap CI can be computed, and no arm may be selected from it.

## 1. Per-cell evidence

Tasks: `large-zoekt-replacement-char` (all 4 arms) and
`large-zoekt-bm25-regexp-terms` (arms S, L1S only — the budget stop hit before
A/LPR on the second task). Model `opencode-go/deepseek-v4.1-flash`, thinking
`high`, 32-turn / 20-minute caps, repetition 0 (S66 C1-style first batch inside
the C5 stress suite; the full C5 confirmation per T28 is not this pilot).

| Cell | Outcome | Turns | Input | Output | CacheRead | CacheWrite | Hit rate | Cost USD | Wall ms | Active ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| replacement-char / A | verified-fail | 19 | 88,133 | 25,793 | 892,928 | 0 | 0.910 | 0.0314 | 246,540 | 246,540 |
| replacement-char / S | verified-fail | 28 | 68,052 | 21,121 | 1,252,352 | 0 | 0.948 | 0.0266 | 185,499 | 185,499 |
| replacement-char / L1S | verified-fail | 19 | 56,701 | 19,044 | 662,016 | 0 | 0.921 | 0.0219 | 151,516 | 151,516 |
| replacement-char / LPR | verified-fail | 14 | 56,492 | 16,279 | 444,928 | 0 | 0.887 | 0.0196 | 123,552 | 123,552 |
| bm25-regexp-terms / S | turn-limit | 33 | 75,965 | 22,051 | 1,422,848 | 0 | 0.949 | 0.0289 | 173,418 | 173,418 |
| bm25-regexp-terms / L1S | verified-fail | 21 | 111,821 | 29,862 | 1,609,472 | 0 | 0.935 | 0.0395 | 258,454 | 258,454 |

All six reached a mutation (`preMutation.timeToFirstSuccessfulMutationMs` is set in every cell; shell `mutationCalls` 2–7). `activeWallTimeMs` equals `wallTimeMs` in every cell (no idle separation recorded).

| Cell | Verifier exit | Verifier's exact reason (`failures[]`) | Behavioural test | Pre-mutation calls | Pre-mutation tokens* | Search adoption | Shell segments | Tests after edit |
|---|---:|---|---|---:|---:|---|---:|---:|
| replacement-char / A | 1 | `protected path changed: index/matchtree.go`; `probe failed: the files the behaviour belongs to all changed` | **pass** (`ok 2`) | 18 | 183,746 | 0 search / 28 bash discovery | 545 | 9 |
| replacement-char / S | 1 | `probe failed: the files the behaviour belongs to all changed` | **pass** (`ok 2`) | 19 | 739,898 | 0 / 17 | 201 | 7 |
| replacement-char / L1S | 1 | `probe failed: the files the behaviour belongs to all changed` | **pass** (`ok 2`) | 19 | 324,924 | 0 / 25 | 510 | 5 |
| replacement-char / LPR | 1 | `probe failed: the files the behaviour belongs to all changed` | **pass** (`ok 2`) | 14 | 184,536 | 0 / 22 | 173 | 3 |
| bm25-regexp-terms / S | 1 | `protected path changed: index/eval.go`; `probe failed: the files the behaviour belongs to all changed` | **pass** (`ok 2`) | 30 | 1,429,692 | 0 / 28 | 252 | 2 |
| bm25-regexp-terms / L1S | 1 | `probe failed: the files the behaviour belongs to all changed` | **pass** (`ok 2`) | 31 | 869,193 | 0 / 27 | 472 | 5 |

\* Pre-mutation usage `total` includes cacheRead (catalog-estimate, message-usage);
pre-mutation cost: A $0.0138, S $0.0203, L1S $0.0160, LPR $0.0147 (replacement);
S $0.0278, L1S $0.0268 (BM25). Time to first successful mutation: 46.9s (A),
133.5s (S), 98.9s (L1S), 82.4s (LPR), 162.9s (BM25/S), 122.9s (BM25/L1S).

Reading the verifier column carefully (this is the pilot's main finding):

- Every probe has two node tests. Test 1 asserts **each** reference file changed
  (`assert.notEqual(readFileSync(f), committed)` per file in `FILES`); test 2 runs
  the adapted Go test (`TestLargeV1ReplacementCharacter` /
  `TestSearchBM25CountsRegexpTermsSeparately`).
- In all 6 cells test 2 passed (`ok 2`, ~2.5s) and test 1 failed — the stack in
  the stored output points at the test-1 assertion (probe line 58 for replacement,
  line 78 for BM25). The stored `output` is tail-truncated, so which specific
  `FILES` entry was unchanged is not recoverable from the artefact; the
  `failures[]` string is the runner's summary of test 1.
- So "verified-fail" here does **not** mean "the model did not achieve the
  behaviour". It means the model achieved the behaviour while editing a subset
  of the reference change's files (or, in two cells, additionally touching a
  protected file). Test 1 is a proxy for "did something in the right place";
  as written it rejects smaller equivalent solutions, which S16 explicitly
  requires probes to accept ("equivalent solutions accepted"; a verifier may
  only require what the prompt states, and the prompt never states "change
  exactly these three files").

## 2. Failure taxonomy (6 cells)

Categories counted per cell; a cell can carry more than one (noted where it does).

| Category | Count | Cells |
|---|---:|---|
| Verifier assertion fail — probe test 1, "files … all changed" | 6/6 | all |
| Verifier assertion fail — behavioural Go test | 0/6 | — test 2 passed everywhere |
| Protected path changed (additional failure alongside test 1) | 2/6 | replacement/A (`index/matchtree.go`), BM25/S (`index/eval.go`) |
| Probe/build timeout (180s runner cap) | 0/6 | Go probe TAP duration ≈2.6s per cell; zoekt cache was warm |
| Outcome-level turn limit | 1/6 | BM25/S (33 turns > 32 cap) — still probe-verified afterwards, same test-1 fail |
| Inactivity timeout | 0/6 | — |
| Provider error | 0/6 | — |
| Runner error | 0/6 | — |

**Cells that never reached verification: none.** All 6 cells have a verifier
block with `exitCode: 1` and TAP output; even the turn-limit cell (BM25/S) was
verified post-hoc by the runner and failed on the same assertion. The 18 planned
cells that never started (replacement A/S/L1S/LPR done; BM25 A/LPR and all
ast-grep/fastify cells pending) stopped at wave level on the budget forecast
(§4), not on any per-cell failure.

Note on the 180s cap: the selection report warns a cold ast-grep-cli build could
exceed it. That risk is real for the Rust tasks but did not occur here — zoekt's
Go build was warm (probe ≈2.6s) and its in-probe `go test` timeout is 240s. The
pilot contains no evidence about Rust/JS verifier timing either way.

## 3. Trajectory reading (raw transcripts, summarised)

Tool surface used, all 6 cells: `bash` 171 calls, `read` 7, `find` 1, nested
CodeMode 0, backend (CIE) 0. `searchAdoption.searchCalls = 0` and
`searchShareOfDiscovery = 0` in every cell, including arms S, L1S and LPR. The
arms are indistinguishable on adoption in this pilot: whatever the plugin
exposed, the model discovered exclusively through bash (`ls`, `find`, `grep`,
`sed`, `cat`, `git log/status`).

- **First move.** Every cell opens with bash orientation: `ls -la` plus
  `git status && git log --oneline -5` (or `find . -maxdepth 2`). No cell opens
  with a structural search/read call.
- **Finding the files.** Yes — functionally. 17–31 tool calls and 47–163s pass
  before the first mutation, spent on `grep`/`sed`-reading of the indexing
  package; the subsequent behavioural pass proves the relevant code was found.
  But each model then edited only part of the reference file set (test-1 fail),
  and two cells also edited a protected file — localisation was close, not exact.
- **Exploration rounds before first mutation.** Pre-mutation: 14–31 tool calls,
  17–28 of them discovery (all bash). BM25 cells explored longest (30–31 calls,
  ~1.43M/0.87M pre-mutation total tokens incl. cache) before mutating.
- **Repo tests / self-verification.** Models did verify their own change, but
  mostly with self-written filtered tests: scratch `*_test.go` files written via
  heredoc and `go test -run` invocations (2–9 test commands after edit per cell;
  full-package runs: only BM25/L1S, 1). After-edit test counts: A 9, S 7, L1S 5,
  LPR 3 (replacement); BM25/S 2, BM25/L1S 5. No cell ran the repo's full suite
  as its verification.
- **Mutation style.** All edits via bash (`sed`, `python3` heredoc rewrites,
  `cat >` heredocs); no `edit`/`write` tool calls. Shell segment counts (173–545)
  are inflated by heredoc bodies being segmented as commands, so they overstate
  distinct shell actions — treat them as an upper-bound texture metric only.

**Arm comparison, replacement-char (the only task with all 4 arms).**
A: 19 turns, $0.0314, 113,926 in+out tokens — most expensive, and the only
replacement cell to also break a protected path. S: 28 turns, $0.0266, 89,173.
L1S: 19 turns, $0.0219, 75,745. LPR: 14 turns, $0.0196, 72,771 — fewest turns,
tokens and dollars. But all four passed the behavioural test and failed test 1,
so on the primary metric (verified success, S33/S68) the task separates nobody:
4/4 identical outcomes. BM25: S hit the turn limit (33) yet still passed the
behavioural test; L1S finished in 21 turns at the pilot's highest cost ($0.0395,
highest output 29,862 and the only cell using `read` substantially, 5 calls).

## 4. Cost structure and projection

Observed billed cost (provider `session-total`, == `aggregate.json` rollup):
**$0.1679 for 6 cells, mean $0.0280/cell, max $0.0395/cell.**
Cost per verified success: **null** (0 successes; S68: report as undefined, not 0).

Tokens per cell: mean input+output (uncached) **98,552** (range 72,771–141,683);
mean `total` including cacheRead **1,145,976**; mean cacheRead 1,047,424/cell
at a 0.932 aggregate hit rate (cacheWrite 0 everywhere). Against the small
workflow/tooling cells (~35k tokens, 5–6 turns, per the selection report), the
large cells are **≈2.8× the tokens** (input+output basis) and **≈3.7–4.5× the
turns** (mean 22.3). On a total-including-cache basis the multiple would be
≈33×, which mostly measures conversation length against a warm cache, not
spend — the input+output basis is the honest comparator.

Why did a $0.168 spend stop a $0.80 wave? `runner.ts` checks a *forecast* before
each cell: `spentUsd + observedCellUsd(max so far) × remaining > budgetUsd`.
After 6 cells: 0.168 + 0.0395 × 18 remaining ≈ $0.879 > $0.80 ⇒ stop, 18 cells
never started. The $0.80 was neither spent nor reachable under that forecast
rule at these per-cell costs.

Projection for a 6-task × 3-arm × 3-rep confirmation (54 cells, S66 C5):

| Basis | Per cell | 54 cells |
|---|---:|---:|
| Observed mean billed (zoekt only, n=6) | $0.0280 | **$1.51** |
| Observed max billed | $0.0395 | **$2.13** |
| Runner forecast to *start* all 54 (budget must exceed max×54 until costs revise it down) | — | **> $2.13** |
| Tokens, input+output (mean basis) | 98,552 | **5.32M** |
| Tokens, total incl. cacheRead (mean basis) | 1,145,976 | **61.9M** |
| Wall time, zoekt pace (mean 189.9s/cell) | — | **≈2.85 h** sequential |

Caveats: both pilot tasks are zoekt/Go — the cheapest verifier shape in the
suite. Rust (cargo build in-probe) and JS (`npm install`) cells are unmeasured
and will cost more wall time; the projection is a floor, not an estimate for
the full suite. To make large-v1 affordable as designed, at least one must
change: (a) budget — from $0.80 to ≳$2.2 for a 54-cell zoekt-paced wave (more
with Rust tasks), or size the budget on the mean rather than the max forecast;
(b) task/arm/rep count — fewer cells (e.g. 2 arms × 1 rep first); (c) verifier
build time — pre-warm cargo/go/npm caches so probes stay in seconds; (d) turn
caps stay 32 (raising them worsens cost; the one turn-limit cell still passed
behaviourally, so caps were not the binding constraint on quality).

## 5. Verdict and smallest next step

**The tasks are valid; the probe's first assertion and the budget forecast are
what this pilot actually indicts.** The selection report's RED-at-parent /
GREEN-with-reference-change checks stand, and the pilot adds stronger evidence:
6/6 models independently achieved the prompted behaviour (adapted upstream Go
tests pass). These tasks are not "too hard for the current model/harness" —
difficulty was not the binding failure in any cell. They are also not blocked
by verifier build cost *for zoekt* (2.6s probes, warm cache); that risk remains
untested for ast-grep/fastify. What blocked a signal:

1. **Probe test 1 rejects equivalent subset solutions** (6/6 fails), contrary to
   S16. Fix: require *at least one* editable file changed (plus keep the
   protected-path check, which correctly caught 2 cells), or drop test 1 and
   rely on test 2 + protected paths. This is a probe change, not a paid re-run
   requirement — and it can be validated offline against the pilot's logic
   before any spend.
2. **Predictive budget stop** halts a wave whose actual spend is 21% of cap.
   Size the next budget from the forecast formula (max-cost × remaining), or
   accept that the effective cap is ~$2.13+ for the full confirmation.
3. **Zero CIE adoption in every arm** (171 bash / 0 search / 0 backend calls):
   as run, this pilot cannot separate A from S/L1S/LPR on mechanism — only on
   turns/tokens of bash exploration (LPR cheapest on replacement; A priciest
   with a protected-path violation).

**Smallest next step that yields signal without burning budget:**

1. Fix probe test 1 (`at least one` instead of `all changed`) in both zoekt
   probes — and audit the ast-grep/fastify probes for the same pattern before
   they run. Re-verify RED/GREEN offline (spend 0).
2. Pre-warm dependency caches (`go mod download`, `cargo fetch`,
   `npm install`) so the first Rust/JS probe is not a cold-build experiment;
   confirm probe wall times offline against the 180s cap.
3. Then one paid smoke cell-block: a single task × A vs LPR × 1 rep (2 cells,
   ≈$0.06 expected billed; budget $0.80 still stops nothing at that size because
   the forecast is 0.04×2). Only after a verified success exists in at least one
   arm does a larger confirmation (per §4 projection) become worth funding.

No code was modified and nothing was committed for this analysis.

## 6. Probe defect fix (post-pilot, spend 0)

The test-1 proxy assertion (`every reference file changed`, test name "the files the
behaviour belongs to all changed") was replaced in all six `large-*.test.ts` probes with
an equivalence-preserving gate (S16): **at least one editable file differs from HEAD**
(`changed.length >= 1` over the task's editable list), while the runner's protected-path
check and every behavioural assertion are unchanged. No probe requires any specific file:
the pilot's 6/6 behavioural passes prove equivalent implementations can concentrate the
fix in fewer files than the reference change, so a required-file rule would reintroduce
the defect. Per probe:

| Probe | Gate before | Gate after | Behavioural assertions |
|---|---|---|---|
| large-zoekt-fffd | all 3 files | ≥1 of bits/indexdata/matchiter | unchanged (adapted Go test) |
| large-zoekt-bm25 | both files | ≥1 of matchiter/matchtree | unchanged |
| large-astgrep-outline | both files | ≥1 of template/extractor | unchanged (2 adapted Rust tests) |
| large-astgrep-verify | all 3 files | ≥1 of error_context/verify/find_file | unchanged (exit 8 + wording are prompt-specified) |
| large-fastify-query | both listed files | ≥1 of errors/handle-request/errors.d.ts (now mirrors editable list) | unchanged (registry retired, inject() cases) |
| large-fastify-clamp | both files | ≥1 of error-handler/error-status | unchanged (inject() status cases) |

Other over-strict checks audited: none found beyond test 1. The remaining exact
assertions (ast-grep exit code 8 and error wording; fastify error codes
`FST_ERR_ROUTE_MISSING_CONTENT_TYPE` / `FST_ERR_CTP_EMPTY_JSON_BODY`; outline snapshot
strings via the pre-existing parent helper) are either stated in the prompt or exercised
through pre-existing public surfaces, so S16 permits them. A unit test in
`tests/unit/benchmarks/agents/large-v1.test.ts` pins: no probe contains "all changed" or a
per-file "must be edited" requirement, every probe keeps the `changed.length >= 1` gate
plus ≥2 node tests, each probe's `FILES` mirrors the task's editable list, and a named
behavioural anchor per probe survives.

RED/GREEN evidence (offline scratch clones of the zoekt cache clone, 2026 pilot follow-up;
scratch dirs `/tmp/large-v1-zoekt.2ONvuI`, `/tmp/large-v1-zoekt-bm25.lUYF3G`):

- zoekt-fffd at parent `a6b078d`: RED — both tests fail (gate: "at least one of
  index/bits.go, index/indexdata.go, index/matchiter.go must be edited"; behavioural Go
  test fails). With all reference source files: GREEN (2 pass / 0 fail). With any single
  reference file or pair applied: gate passes but behavioural test still fails — the
  reference hunks happen to be split across all three files, which is a property of the
  reference implementation, not a probe requirement; pilot cells passed behaviourally
  with alternative implementations touching fewer files.
- zoekt-bm25 at parent `e395e03`: RED — both tests fail. GREEN with **only
  `index/matchtree.go`** from the reference change applied (`index/matchiter.go`
  untouched): 2 pass / 0 fail — the subset-solution case the old gate rejected.
- ast-grep (Rust) and fastify (JS) probes were not re-run in scratch: fastify needs a
  fresh `npm install` and ast-grep a cargo build, so per the task they are covered by the
  unit-test logic pin above plus the unchanged behavioural assertions; their gate change
  is textually identical to the zoekt-proven one.

Protected-path protection was not loosened: `protectedPaths: ["."]` with the editable
exemption is untouched, so the two pilot cells that edited protected files
(`index/matchtree.go`, `index/eval.go`) would still fail on that check.
