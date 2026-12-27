# bench-v3 C2 confirmation — workflow + tooling, 3 repetitions (A, S, L1S, LPR)

Spec: `odd/tasks/context-engine-optimization.md` T27, T28, S66 (C2), S68;
`docs/research/DISCOVERY_EXPERIMENTS_V1.md` §7. Question: do the n=1 C2
waves, in which the L-family (native catalog + only the small `search`;
no replacements, no rewrite) beat native A on tokens and cost per verified
success while `search` was never called, confirm with repetitions — and if
so, is the gain from search or from *not* replacing native tools?
Answer, on the metric below: **not confirmed against A.** L1S is pointwise
worse than A on uncached tokens and cost per success; LPR is pointwise
cheaper per verified success but with no ≥10% uncached-token reduction, a
positive median paired token delta, and worse median wall time. Both
L arms are cheaper than S, and LPR meets the efficiency criteria *vs S*,
but S is not the reference for a gain claim. `search` was called once in
84 cells (S only) and never in any L cell, so neither the renderer nor
search behaviour was exercised.

## Token metric (owner requirement for this report)

Every token figure below labelled **IO** is uncached input + output only:
`IO = tokens.input + tokens.output`. `cacheRead` and `cacheWrite` are
reported separately and never added into IO. Cache hit ratio per cell is
`cacheRead / (input + cacheRead + cacheWrite)`; tables give the median of
the per-cell ratios (and §Cache gives the median per repetition).
Reasoning: in all 84 cells `usage.total = input + cacheRead + cacheWrite
+ output` exactly, and `usage.reasoning < usage.output` with the reasoning
count already inside output — reasoning is a subset of output and is
never added again. Earlier waves (`bench-v3-c2-workflow-tooling.md`,
`bench-v3-c2-factorial.md`) headlined `usage.total` (with cache); §Earlier
waves restates their per-arm sums on the IO basis. Cost is provider-
reported dollars in all waves and is unaffected by the token basis.

## Run configuration

| Item | Value |
|---|---|
| Dry runs | workflow `--arms A,S,L1S,LPR --repetitions 3`: 4 tasks × 4 arms × 3 = 48 cells, exit 0; tooling: 3 × 4 × 3 = 36 cells, exit 0; total 84, confirmed before spending |
| Workflow live command | `PI_CI_PILOT_APPROVED=1 timeout 2400 node benchmarks/agents/runner.ts --suite workflow --model opencode-go/deepseek-v4.1-flash --provider opencode-go --thinking high --arms A,S,L1S,LPR --repetitions 3 --budget-usd 0.70 --max-attempts 48 --approve-workspaces --keep-raw --out $TMPDIR/c2conf-workflow-live-20261226T201448Z` (own bash call, exit 0, `stopped: completed`, 48/48 verified) |
| Tooling live command | same flags with `--suite tooling --max-attempts 36 --out $TMPDIR/c2conf-tooling-live-20261226T203000Z` (own bash call, exit 0, `stopped: completed`, 35/36 verified, 1 verified-fail) |
| Model / provider / thinking | `opencode-go/deepseek-v4.1-flash` / `opencode-go` / `high` (per cell: `model`, `provider`, `thinking`) |
| Pi version | CLI `pi --version` = 1.8.0; cell `hostVersion` = 1.10.0; package commit `2e5ca9057395bbda1d88b1bfc52b1f5bd653878f8dfe0da5392444c3607e48ef` |
| UTC windows | workflow cells 2026-12-26T20:14:52Z–20:31:35Z; tooling cells 20:31:39Z–20:36:45Z (both suites completed) |
| Spend | **$0.228620** total provider-reported (workflow $0.183740 + tooling $0.044880) of the $0.70 total cap; quota beyond reported dollars unknown. One attempt per cell, no reruns, no aborts |
| Cells | 84 recorded, 83 `verified-pass`, 1 `verified-fail` (A, tooling-read-large rep 0; §Failure causes) |
| Raw data | `--out` directories above inside `$TMPDIR`; logs `$TMPDIR/c2conf-{workflow,tooling}-live.log`; not committed |

Arms: A = vanilla Pi; S = current product surface (native tools plus
`search` and declared `rewrite`, `replaceTools ["bash"]` in
`benchmarks/agents/arms.ts`); L1S = native A catalog/handlers plus the
small SEARCH_V1 `search`, no rewrite, no replacements; LPR = L1S plus the
P guideline and the compact renderer.

## Workflow suite (48 cells) — per arm, IO basis

IO medians and wall medians are per cell (12 cells per arm = 4 tasks × 3
reps); ranges are min–max over the same cells. cacheW = 0 in every cell
of this wave (all suites), so cacheWrite is omitted from the columns.

| Arm | Verified | $/verified | Cost $ total | Median IO (min–max) | ΣIO | Median cacheHitRatio | ΣcacheRead | Median turns | Median cost $ | Median wall ms (min–max) | Median first-prompt tok |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 12/12 | 0.003615 | 0.043376 | 13446 (5945–56962) | 208090 | 0.782 | 740096 | 6 | 0.002804 | 17030 (6545–29670) | 3880 |
| S | 12/12 | 0.004043 | 0.048515 | 14973 (7786–38767) | 229682 | 0.789 | 822784 | 6 | 0.003208 | 16240 (9817–46075) | 5828 |
| L1S | 12/12 | 0.004045 | 0.048535 | 14493 (7102–41751) | 226768 | 0.784 | 937472 | 6 | 0.003313 | 19841 (8464–46312) | 4145 |
| LPR | 12/12 | 0.003609 | 0.043314 | 11399 (4362–46505) | 200814 | 0.778 | 706560 | 6 | 0.002451 | 14719 (7011–46882) | 4200 |

Tooling suite (36 cells) — per arm, IO basis (9 cells per arm):

| Arm | Verified | $/verified | Cost $ total | Median IO (min–max) | ΣIO | Median cacheHitRatio | ΣcacheRead | Median turns | Median cost $ | Median wall ms (min–max) | Median first-prompt tok |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 8/9 | 0.001420 | 0.011357 | 5795 (3698–13003) | 59066 | 0.750 | 120576 | 4 | 0.001167 | 6998 (5962–10909) | 3812 |
| S | 9/9 | 0.001353 | 0.012176 | 7356 (5314–9517) | 64177 | 0.802 | 223232 | 4 | 0.001340 | 8737 (6451–12990) | 5753 |
| L1S | 9/9 | 0.001197 | 0.010775 | 6186 (4242–9580) | 54719 | 0.775 | 140800 | 4 | 0.001154 | 7548 (6002–11780) | 4081 |
| LPR | 9/9 | 0.001175 | 0.010573 | 5872 (3741–8827) | 53357 | 0.790 | 149248 | 4 | 0.001224 | 7605 (6072–11735) | 4137 |

Overall (both suites, 21 cells per arm; primary basis for §Bootstrap):

| Arm | Verified | $/verified | Cost $ total | Median IO (min–max) | ΣIO | Median cacheHitRatio | ΣcacheRead | Median turns | Median cost $ | Median wall ms (min–max) | Median first-prompt tok |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 20/21 | 0.002737 | 0.054733 | 7829 (3698–56962) | 267156 | 0.765 | 860672 | 4 | 0.001548 | 8765 (5962–29670) | 3871 |
| S | 21/21 | 0.002890 | 0.060691 | 9517 (5314–38767) | 293859 | 0.797 | 1046016 | 5 | 0.001773 | 10095 (6451–46075) | 5822 |
| L1S | 21/21 | 0.002824 | 0.059310 | 7947 (4242–41751) | 281487 | 0.775 | 1078272 | 5 | 0.001630 | 10002 (6002–46312) | 4140 |
| LPR | 21/21 | 0.002566 | 0.053886 | 7591 (3741–46505) | 254171 | 0.780 | 855808 | 5 | 0.001533 | 9450 (6072–46882) | 4195 |

First-prompt tokens are the runner's `firstPromptTokens` (full first
prompt, cache-inclusive as recorded), shown only as a prefix-size proxy:
S's prefix is ~1950 tokens above A's; L1S ~270 above A; LPR ~325 above A
(L1S/LPR differences include the declared search schema, and for LPR the
P guideline). Cache reads are large in every arm (cacheHitRatio medians
0.75–0.80) and are paid at the cached rate inside the reported cost; they
must not be read off the IO columns.

## Cache

cacheWrite = 0 in all 84 cells. Median per-cell cacheHitRatio per repetition (median across 7 tasks): A 0.777/0.757/0.762; S 0.786/0.812/0.792; L1S 0.775/0.786/0.770; LPR 0.779/0.798/0.775 (reps 0/1/2). No arm is an outlier; the IO basis removes cached-read volume that dominated the n=1 "total" deltas, it does not manufacture the result.

## Paired deltas (candidate − baseline per task×rep pair, 21 pairs)

Negative is better. Token deltas are **IO** deltas; cost deltas are USD.
W/T/L counts pairs where the candidate is lower / equal / higher.

| Comparison | ΔIO median / sum | ΔIO W/T/L | Δcost $ median / sum | Δcost W/T/L | Δturns median / sum | Δturns W/T/L | Δwall ms median / sum | Δwall W/T/L |
|---|---|---|---|---|---|---|---|---|
| S − A | +1552 / +26703 | 5/0/16 | +0.000304 / +0.005959 | 5/0/16 | 0 / +4 | 4/8/9 | +1531 / +42385 | 4/0/17 |
| L1S − A | +658 / +14331 | 8/0/13 | +0.000004 / +0.004578 | 10/0/11 | 0 / +8 | 2/12/7 | +511 / +58620 | 9/0/12 |
| LPR − A | +89 / −12985 | 9/0/12 | +0.00002 / −0.000846 | 10/0/11 | 0 / +1 | 4/12/5 | +1289 / +27880 | 7/0/14 |
| L1S − S | −1024 / −12372 | 14/0/7 | −0.000190 / −0.001381 | 12/0/9 | 0 / +4 | 7/7/7 | −344 / +16240 | 11/0/10 |
| LPR − S | −1626 / −39688 | 14/0/7 | −0.000284 / −0.006805 | 16/0/5 | 0 / −3 | 8/8/5 | −367 / −14500 | 13/0/8 |

Per-task ΣIO over 3 reps (IO basis):

| Task | A | S | L1S | LPR |
|---|---|---|---|---|
| autotest-tdd-fix-normal | 24623 | 34130 | 26048 | 25008 |
| autotest-tdd-refactor-normal | 20008 | 26328 | 27998 | 22154 |
| git-history | 12177 | 18037 | 18258 | 12132 |
| repo-express-impl-timeout | 57660 | 64530 | 63773 | 57840 |
| tooling-read-large | 23762 | 22013 | 19226 | 17499 |
| tooling-rewrite-bulk | 23127 | 24127 | 17235 | 23726 |
| workflow-hono-middleware-split | 105799 | 104694 | 108949 | 95812 |

## Bootstrap (paired by task, reps kept together, 10000 samples, seed 20261212)

Resampling unit is the task (7 tasks; each draw keeps all 3 repetitions
of every arm for that task, both suites combined). "Cost/success ratio"
is (arm total cost ÷ arm verified) ÷ (baseline total cost ÷ baseline
verified) on the resample; "success diff" is the rate difference in
percentage points; "IO ratio" is ΣIO candidate ÷ ΣIO baseline. 95% CI
is the central percentile interval; the middle value is the bootstrap
median, not the point estimate (point estimates are in §Verdict).

| Comparison | Cost/success ratio: median [95% CI] | Success diff (pp): median [95% CI] | IO ratio: median [95% CI] |
|---|---|---|---|
| L1S vs A | 1.039 [0.863, 1.171] | +4.8 [0.0, +14.3] | 1.054 [0.939, 1.187] |
| LPR vs A | 0.945 [0.792, 1.056] | +4.8 [0.0, +14.3] | 0.952 [0.890, 1.032] |
| S vs A | 1.063 [0.900, 1.209] | +4.8 [0.0, +14.3] | 1.102 [1.016, 1.272] |
| L1S vs S | 0.977 [0.857, 1.048] | 0.0 [0.0, 0.0] | 0.958 [0.837, 1.023] |
| LPR vs S | 0.886 [0.819, 0.943] | 0.0 [0.0, 0.0] | 0.864 [0.780, 0.909] |

Notes: the success-diff CI vs A is degenerate at the lower end because A's single failure sits in one task; resamples excluding it give diff 0. Per-suite CIs (4 and 3 tasks) are wider and unused for verdicts. Seven tasks is a small resampling unit — CIs are as pre-registered, fragility stated, not smoothed.

## Search calls

`searchAdoption.searchCalls`: A 0 (no such tool), L1S 0 in 21 cells,
LPR 0 in 21 cells, S **1** in 21 cells (one tooling cell; the only
`search` call in `toolCallsByName` across all 84 cells). The compact
renderer in LPR therefore produced no output in this wave either, and
the single S call cannot support any search/renderer claim. Tool mix was
Bash/edit/read/write-dominated in every arm (e.g. bash calls: A 92, S 88,
L1S 103, LPR 101); S additionally called `rewrite` 10 times. The L-vs-S
difference is thus a whole-surface trajectory difference, not measured
search behaviour.

## Failure causes (1 of 84 cells)

- A / `tooling-read-large` rep 0: `verified-fail`, verifier exit 1.
  The answer's `computeInvoiceTotal` range was 67–74 vs expected 67–73
  (off by one end line); the other three assertions passed. Cause class:
  answer-precision error in a read/answer task, not a harness, timeout,
  or tool error (`errors` empty, 4 turns). Its cost ($0.001010) stays in
  A's numerator for cost per verified success (S33/S34).
- No inactivity timeouts, turn-limit exits, or runner errors in either
  suite; both suites ended `stopped: completed`. S's two inactivity
  timeouts from the first n=1 wave did not reproduce at 3 reps (12/12
  workflow here), which is itself a variance warning for n=1 screening.

## Earlier waves, restated on the IO basis

The n=1 reports headlined `usage.total` (= IO + cacheRead, cacheWrite 0). Their Input+Output sums (workflow / tooling ΣIO): first wave A 106607/15742, S 34287*/26371, L1S 99076/16500, LP 60249/20039; factorial A 76231/17499, L1S 48382/22710, LP 49103/21923, LR 52709/18714, LPR 44407/15370. (*S first-wave workflow is truncated by two inactivity kills.) On IO, factorial tooling L1S/LP were already above A — the n=1 "total" advantage was partly cacheRead volume. Earlier deltas must not be quoted as IO deltas; their cost-per-success figures are unchanged.

## Verdict per arm vs the pre-set criteria (S68)

Criteria: success non-inferiority — bootstrap 95% CI lower bound of the
success difference ≥ −5 pp; cost — CI upper bound of the relative
cost-per-success ratio ≤ 1.10; efficiency claim — point IO reduction
≥ 10% with the IO-ratio CI upper bound < 1, and no pointwise turn/wall
worsening. Point IO ratios (ΣIO): vs A — S 1.100, L1S 1.054, LPR 0.951;
vs S — L1S 0.958, LPR 0.865. Point cost/success ratios: vs A — S 1.056,
L1S 1.032, LPR 0.938; vs S — L1S 0.977, LPR 0.888.

| Arm (vs A) | Success ≥ −5 pp (CI low) | Cost/success ≤ 1.10 (CI high) | ≥10% IO reduction, IO CI high < 1, no turn/wall worsening | Verdict |
|---|---|---|---|---|
| A | reference (20/21) | reference $0.002737 | reference | Reference |
| S | +4.8 pp point, CI low 0.0 ✓ | 1.209 ✗ | IO +10.0% point ✗; median turns 5 vs 4, wall worse ✗ | **Reject** as an improvement over A (pointwise cost/IO regressions; CI excludes neither harm nor the 1.10 margin) |
| L1S | CI low 0.0 ✓ | 1.171 ✗ | IO +5.4% point ✗; median paired ΔIO +658, turns/wall worse ✗ | **Inconclusive, leaning reject**: the n=1 advantage over A does not confirm at 3 reps; no efficiency claim |
| LPR | CI low 0.0 ✓ | 1.056 ✓ | IO −4.9% point (< 10%) ✗; IO CI high 1.032 ✗; median paired ΔIO +89, median wall +1289 ms ✗ | **Inconclusive**: passes success/cost gates vs A, fails every efficiency sub-criterion; no efficiency gain claimed |

Vs S (secondary baseline): LPR passes all gates (success diff CI [0, 0],
cost/success CI high 0.943 ≤ 1.10, IO point −13.5% with CI high 0.909 < 1,
paired Δturns sum −3 and Δwall median −367 ms — no worsening), so **LPR
is acceptable relative to S**; L1S vs S fails the efficiency sub-criteria
(IO point −4.2%, CI high 1.023; Δturns sum +4). An LPR gain over the
current product surface is supported; a gain over vanilla Pi is not.
That asymmetry is the headline: at 3 reps the L-family does not beat A.

## Single-factor explanation and the isolating experiment

Given the data available, the factor that can explain an L-family
difference *vs A* is the **declared tool count** (plus, for LPR, one
guideline string): L1S/LPR declare exactly one tool A does not — the
small `search` — and LPR's renderer never ran (0 search calls), so the
only channels left are prefix/schema overhead (~+270/+325 first-prompt
tokens, paid every turn) and P-text steering. Neither replacements nor
rewrite can explain an L-vs-A difference, because A has neither either.
Consistently, the observed L-vs-A difference is small, sign-unstable
across tasks/reps, and pointwise unfavourable for L1S — i.e. compatible
with "one extra declaration costs a little prefix and changes some
trajectories by sampling", and with no search-mediated gain at all.
The L-vs-S gap is a different comparison: S additionally declares
`rewrite` (called 10 times), replaces the bash handler, and carries a
~1950-token larger first prompt than A (≈1640 above L1S/LPR); *those*
absent-in-L factors — removed rewrite declaration, absent bash
replacement, smaller prefix — are the plausible drivers of LPR < S, but
this design cannot separate them from each other either.

Isolating experiment: arm **E0 = A with zero extra tools** (the discovery
extension/services loaded, nothing declared — the S64 control for
extension load cost), run paired with L1S on the same tasks/reps.
E0 ≈ L1S would convict extension load; E0 ≈ A < L1S would convict the
declared search schema itself; a declared-but-disabled dummy tool with
the SEARCH_V1 schema would separate "declared" from "callable". To
separate the L-vs-S factors, add SNORW (S without rewrite) and SMIN
(S without search+rewrite) on the same cells: SNORW ≈ LPR convicts the
rewrite declaration; SNORW ≈ S convicts the bash replacement/prefix.

## Next step

Do not promote L1S/LPR over A, and do not spend further full-task waves on arms whose distinguishing path may again go uncalled. Order: (1) E0 wave (A, E0, L1S, LPR; 7 tasks × 3 reps = 84 cells ≈ $0.23) to isolate the declared-tool/extension factor; (2) exercise search/renderer where search is actually called (forced-search replay) before any renderer claim; (3) only if E0 separates from A, carry the winner into C3/C5 on the same IO basis. Cumulative C2 spend: $0.159691 + $0.228620 = $0.388311.

Raw per-cell JSON/JSONL and trajectories are in the `--out` directories
named in §Run configuration ($TMPDIR, not committed).
