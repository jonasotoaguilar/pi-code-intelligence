# Bench V3 — declared-surface variants: does removing unused tools pay?

Test of the hypothesis left by the stage-C confirmation
(`bench-v3-confirmation.md`): arm S costs +42.3% per verified success over
native A because its first prompt is ~5,811 tok vs A's ~3,868, and it declares
`search` (~1,831 B of metadata, ~0 adoption) and `rewrite` (~1,088 B, barely
used). If a declared-but-unused tool surface is pure repeated-prefix cost,
suppressing it should cut cost per verified success without hurting success.
Margins are the pre-set ones from `docs/BENCHMARK_DESIGN_V3.md` §5 (S34):
success non-inferiority within 5 pp, cost-per-verified-success regression
limit +10%. Two new selectable-only arms were added for this run (no default
plan changed):

- `SNORW` — arm S with `features.rewrite: false`, `rewrite` not selected.
- `SMIN` — arm S with `features.search: false` + `features.rewrite: false`,
  neither selected, no bench search extension.

## SI confound (read before comparing arms)

`SI` is **not** a search-off arm and was not run here. It suppresses the
package's production `search` registration only so a benchmark extension
(`search-intents.ts`) can re-register the real tool name `search` with an
extra `command` field (`arms.ts`, `PRODUCT_SEARCH_INTENTS`). Its prompt still
declares a `search` tool. `SMIN` is the true both-off arm: no extension
re-registers either name. Any earlier reading of `SI` as "search suppressed"
overstates what it suppresses.

## Run configuration
| Field | Value |
|---|---|
| Date/time (UTC) | 2026-12-26; workflow 15:38:42Z–16:00:28Z, tooling 16:00:32Z–16:06:15Z |
| Model | `opencode-go/deepseek-v4.1-flash` |
| Provider / thinking | `opencode-go` / `high` (historical control, S18) |
| Pi version (`hostVersion`) | 1.10.0 |
| Package commit | `bd8f5988f2866eb08bd36cd9df88e042c8dc96e1278c8d6e26f2e1e6afc94582` (arm additions uncommitted in the working tree) |
| Arms | `A` native-pi; `S` product-search (shipped); `SNORW` S minus rewrite; `SMIN` S minus search+rewrite |
| Repetitions | 3 per task × arm, paired, counterbalanced, runner seed 20261212 |
| Suites / cells | `workflow` 4×4×3 = 48; `tooling` 3×4×3 = 36; total 84 cells |
| Caps | `--max-attempts` 48 / 36 (one attempt per planned cell, no retries); `--budget-usd 0.80` per suite run |
| Spend (provider-reported `costUsd`) | **$0.218119** total of the $1.20 task cap (workflow $0.171273, tooling $0.046846) |
| Outcome | Both suites `stopped: completed`, exit 0; no budget stop, no provider error, no reruns |

Dry runs confirmed 48 + 36 cells before any spend. `--keep-raw` and
`--approve-workspaces` were used; `--out` stayed under `$TMPDIR`. Every
cell's `quota` is `{provenance: "reported", field: "cost", quotaUsd = costUsd}`
(S19): dollar figures are cost-equivalent, not subscription quota.

## Per-arm results (medians over repetitions)

Active wall equals wall in every cell (reported), so one column serves both.
### workflow (12 cells per arm)
| Metric | A | S | SNORW | SMIN |
|---|---|---|---|---|
| Verified | 12/12 | 11/12 | 11/12 | 12/12 |
| Spend | $0.044035 | $0.040453 | $0.051167 | $0.035619 |
| Cost / verified | $0.003670 | $0.003678 | $0.004652 | $0.002968 |
| Turns (median) | 5.5 | 6.5 | 6.0 | 6.0 |
| Tokens (median; range) | 55,539 (20,677–211,179) | 62,143 (12,515–202,660) | 46,462 (28,355–452,351) | 60,694 (22,561–131,034) |
| Cost/cell (median) | $0.002969 | $0.002309 | $0.002722 | $0.002470 |
| Wall ms (median) | 19,159 | 16,534 | 16,356 | 18,180 |
| First-prompt tok (median) | 3,874 | 5,816 | 5,368 | 4,446 |
| Search calls / discovery | 0/57 | 0/38 | 0/45 | 0/44 |
| Shell segments (sum) | 683 | 501 | 298 | 505 |
### tooling (9 cells per arm)
| Metric | A | S | SNORW | SMIN |
|---|---|---|---|---|
| Verified | 9/9 | 9/9 | 9/9 | 9/9 |
| Spend | $0.008760 | $0.012723 | $0.013906 | $0.011458 |
| Cost / verified | $0.000973 | $0.001414 | $0.001545 | $0.001273 |
| Turns (median) | 3 | 4 | 4 | 4 |
| Tokens (median; range) | 16,150 (13,336–21,945) | 28,657 (18,763–46,194) | 27,115 (18,357–48,921) | 20,377 (14,961–42,333) |
| Cost/cell (median) | $0.000921 | $0.001400 | $0.001615 | $0.001143 |
| Wall ms (median) | 6,942 | 9,310 | 8,919 | 8,845 |
| First-prompt tok (median) | 3,828 | 5,752 | 5,296 | 4,378 |
| Search calls / discovery | 0/11 | 1/11 | 0/15 | 0/15 |
| Shell segments (sum) | 60 | 52 | 72 | 34 |
### combined (21 cells per arm)
| Arm | Verified | Spend | Cost / verified | vs A | vs S |
|---|---:|---:|---:|---:|---:|
| A | 21/21 | $0.052794 | $0.002514 | — | −5.5% |
| S | 20/21 | $0.053175 | $0.002659 | +5.8% | — |
| SNORW | 20/21 | $0.065073 | $0.003254 | **+29.4%** | **+22.4%** |
| SMIN | 21/21 | $0.047076 | $0.002242 | −10.8% | −15.7% |

The mechanical premise holds exactly: removing `rewrite` cuts the first
prompt by ~450 tok, removing both cuts ~1,370 tok. SMIN still starts ~570 tok
above A — the remaining prefix is not search/rewrite metadata. But the
prefix cut is not where SNORW's money went, as the paired table shows.

## Paired per-task deltas (median of 3 reps, variant − reference)
### SNORW − A
| Task | Δcost USD | Δturns | Δtokens |
|---|---:|---:|---:|
| autotest-tdd-fix-normal | +0.000782 | +1 | +12,498 |
| autotest-tdd-refactor-normal | +0.000128 | 0 | +6,492 |
| git-history | +0.000194 | +1 | +9,364 |
| repo-express-impl-timeout | +0.001293 | 0 | +39,759 |
| tooling-read-large | +0.000522 | 0 | +5,655 |
| tooling-rewrite-bulk | +0.000889 | +3 | +27,476 |
| workflow-hono-middleware-split | +0.000704 | 0 | +25,347 |
### SNORW − S
| Task | Δcost USD | Δturns | Δtokens |
|---|---:|---:|---:|
| autotest-tdd-fix-normal | +0.000061 | −2 | −22,679 |
| autotest-tdd-refactor-normal | +0.000468 | 0 | +768 |
| git-history | −0.000141 | 0 | −2,085 |
| repo-express-impl-timeout | +0.000466 | −2 | +32,765 |
| tooling-read-large | +0.000248 | 0 | −1,542 |
| tooling-rewrite-bulk | +0.000411 | 0 | +2,727 |
| workflow-hono-middleware-split | +0.004024 | +2 | +99,784 |
### SMIN − A
| Task | Δcost USD | Δturns | Δtokens |
|---|---:|---:|---:|
| autotest-tdd-fix-normal | +0.000767 | +2 | +27,246 |
| autotest-tdd-refactor-normal | −0.000161 | −1 | −6,086 |
| git-history | +0.000231 | 0 | +3,775 |
| repo-express-impl-timeout | +0.001099 | −2 | −5,550 |
| tooling-read-large | +0.000023 | 0 | +1,123 |
| tooling-rewrite-bulk | +0.000261 | +1 | +8,499 |
| workflow-hono-middleware-split | −0.002593 | −2 | −91,952 |
### SMIN − S

| Task | Δcost USD | Δturns | Δtokens |
|---|---:|---:|---:|
| autotest-tdd-fix-normal | −0.000087 | 0 | −7,931 |
| autotest-tdd-refactor-normal | −0.000077 | −1 | −10,476 |
| git-history | −0.000008 | 0 | −5,236 |
| repo-express-impl-timeout | −0.001585 | −2 | −53,153 |
| tooling-read-large | −0.000175 | 0 | −8,642 |
| tooling-rewrite-bulk | −0.000218 | −1 | −13,772 |
| workflow-hono-middleware-split | +0.000452 | 0 | +5,032 |

Paired cost signs (21 pairs): SNORW−A positive in 18, SNORW−S in 15;
SMIN−A positive in 13, SMIN−S in 8. Runner bootstrap (2,000 resamples,
mulberry32 seed 20261212, task-clustered): workflow SNORW−A cost CI95
[+$0.000383, +$0.000805] lies entirely above zero; tooling SNORW−A
[+$0.000220, +$0.000907] likewise. SMIN−A cost CIs cross zero in both suites
(workflow [−$0.002740, +$0.000454]; tooling [−$0.000051, +$0.000512]);
SMIN−S crosses zero in workflow and is entirely below zero in tooling
([−$0.000188, −$0.000095]). Pass-rate CIs are degenerate where no pair is
discordant (tooling, all arms 9/9) and rest on one discordant pair elsewhere.

`tooling-rewrite-bulk` is kept in the table as required, and it is where the
hypothesis breaks for SNORW: S passes it with 2 `rewrite` calls per cell
(12 `rewrite` calls across its 21 cells overall), while SNORW/SMIN must do
the same rename with `edit` batches/`codemode`/`bash` — SNORW median +3
turns and +$0.000889 vs A there, positive cost delta in all 3 reps vs A.
All arms still verify-pass that task in all reps; the cost is trajectory
work, not failure. SMIN also degrades vs A there (+$0.000261 median) but
less than SNORW, and improves on S (−$0.000218).

## Between-repetition spread (variability, S34)

- Total tokens span an order of magnitude within an arm-task: workflow
  ranges reach 452,351 (SNORW) and 211,179 (A); tooling is tighter
  (13,336–48,921 across arms) but every plugin arm's floor sits above A's
  median there.
- Cost per cell medians and cost-per-verified verdicts disagree in workflow
  for S (cheapest median cell, mid cost/verified) because one cell timed
  out; means are dominated by `workflow-hono-middleware-split`, whose paired
  deltas swing ±$0.005–0.009 between reps.
- First-prompt tokens are the one tight quantity: each arm's range spans
  <100 tok, so the prefix cuts (~450 / ~1,370 tok) are mechanical, not noise.
- Search adoption remains ~0 in every arm (combined: A 0/68, S 1/49,
  SNORW 0/60, SMIN 0/59 discovery calls). SMIN proves search's absence does
  not hurt these suites; it does not prove search is useless elsewhere —
  these tasks never needed it.

## Failure causes (every non-pass cell classified)

| Cause | A | S | SNORW | SMIN |
|---|---:|---:|---:|---:|
| verifier fail | 0 | 0 | 0 | 0 |
| turn limit | 0 | 0 | 0 | 0 |
| inactivity timeout | 0 | 1 | 1 | 0 |
| provider error | 0 | 0 | 0 | 0 |
| runner error | 0 | 0 | 0 | 0 |
| verified-pass | 21 | 20 | 20 | 21 |

The two failures are `autotest-tdd-fix-normal` S rep 0 and
`repo-express-impl-timeout` SNORW rep 2, both `inactivity-timeout`
("no RPC record for 120000 ms"); each keeps its cost in the numerator of
cost per verified success (S34) and its own bucket. Pairs are complete:
12/12 workflow and 9/9 tooling per arm pair, nothing dropped.

## Verdict per variant (pre-set margins: 5 pp success, +10% cost)

- **SNORW — reject. Not non-inferior to either reference.** Success is
  20/21 combined (−4.76 pp vs A, equal to S), but workflow pass-rate CI95
  [−25 pp, 0] crosses the −5 pp bound on a single discordant pair, and cost
  per verified success regresses +29.4% vs A and +22.4% vs S, breaching the
  +10% limit against both, with paired cost CIs entirely above zero vs A in
  both suites. This is not a mean artefact: median paired cost is positive
  on all 7 tasks vs A. The ~450-tok prefix saving is repaid with trajectory
  work, above all where `rewrite` was actually earning its place
  (`tooling-rewrite-bulk`). Removing rewrite alone does not pay.
- **SMIN — non-inferior to S on point estimates; inconclusive vs A; do not
  promote on the mean.** Vs S: success 21/21 vs 20/21 (+4.76 pp) and cost
  per verified −15.7% combined (−19.3% workflow, −10.0% tooling), inside
  both margins as point values, with median paired cost negative on 6 of 7
  tasks. Vs A: success identical (21/21), combined cost −10.8%, but tooling
  cost per verified is **+30.8%** vs A, breaching the +10% limit in that
  suite, and workflow's combined advantage rests on
  `workflow-hono-middleware-split` rep swings (±$0.005–0.009). Paired cost
  CIs vs A cross zero in both suites. At n = 21 cells/arm with these spreads,
  non-inferiority vs A is **not established**; the honest claim is narrower:
  dropping search+rewrite costs nothing detectable vs S on these suites and
  removes ~1,370 tok of repeated prefix.

**Overall: the hypothesis is half right.** Search's declaration is dead
weight on suites like these (SMIN ≈ S on success, cheaper). Rewrite's is
not: it is used exactly where a bulk rename makes preview+apply cheaper
than 19 edits, and suppressing it (SNORW) loses more in turns than the
prefix saves. Neither variant is promoted on this evidence.

## Next hypothesis

The remaining ~570-tok SMIN−A prefix gap and SMIN's tooling regression vs A
(+30.8%) live in the bash-replacement/guideline surface both variants kept,
not in search/rewrite metadata. Next single-variable test (S31): SMIN plus
the bash declaration/guideline diet only, on a discriminating corpus where
success actually varies (this one is at ceiling: 82/84 verified), keeping
`tooling-rewrite-bulk` as the rewrite-value control and adding a
search-demanding task before any search-removal promotion. Quota truth
(S19), retrieval quality and cache state remain unmeasured as before.
