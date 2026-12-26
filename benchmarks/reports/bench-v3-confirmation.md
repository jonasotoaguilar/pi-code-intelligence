# Bench V3 — standing-prefix diet confirmation (stage C): A vs S

Confirmation of the E16 standing-prefix diet (stage C, S31/S32) against the
pre-set margins in `docs/BENCHMARK_DESIGN_V3.md` §5 (S34): verified success,
reported cost per verified success, wall time, turns and the paired
per-task deltas below. This report does not rewrite the screening reports in
`bench-v3-screening.md`; it is the ≥3-repetition run that screening said was
required before any promotion or non-inferiority claim.

## Run configuration

| Field | Value |
|---|---|
| Date/time (UTC) | 2026-12-26; workflow 14:53:56Z–15:06:29Z, tooling 15:06:40Z–15:09:32Z |
| Model | `opencode-go/deepseek-v4.1-flash` |
| Provider / thinking | `opencode-go` / `high` (historical control, S18) |
| Pi version (`hostVersion`) | 1.10.0 |
| Package commit | `cdc8eae9930985eb817bfaf04fb01ff43aeb034e6994175f5214f31128ba8f9b` |
| Arms | `A` = vanilla Pi (native-pi); `S` = current plugin after the E16 prefix diet (product-search) |
| Repetitions | 3 per task × arm, paired, counterbalanced order, runner seed 20261212 |
| Suites / cells | `workflow` 4 tasks × 2 arms × 3 reps = 24 cells; `tooling` 3 × 2 × 3 = 18 cells; total 42 cells |
| Caps per suite run | `--budget-usd 0.50`; workflow `--max-attempts 24`, tooling `--max-attempts 21` (see note below) |
| Spend (provider-reported `costUsd`, all cells) | **$0.111877** of the $0.60 task cap (workflow $0.089732, tooling $0.022145) |
| Outcome | Both suites `stopped: completed`, exit 0; no budget stop, no provider error |

Attempt-cap note: the originally authorized `--max-attempts 21` cannot cover
the 24-cell workflow plan (the runner refuses a plan needing more attempts
than the cap), so the workflow cap was raised from 21 to 24 — exactly one
attempt per planned cell, no retries. Tooling kept 21 (18 cells).
`--budget-usd 0.50` per run, the $0.60 total task cap, 3 repetitions, arms
A/S, model, provider, thinking, `--keep-raw` and `--approve-workspaces`
were unchanged, and `--out` stayed under `$TMPDIR`. Dry runs confirmed the
cell counts (24 + 18 = 42) before any spend.

## Headline result

| Arm (combined, 21 cells) | Verified | Spend | Cost / verified success |
|---|---:|---:|---:|
| A (vanilla Pi) | 21/21 (100%) | $0.047505 | $0.002262 |
| S (diet plugin) | 20/21 (95.2%) | $0.064372 | $0.003219 |

Cost per verified success is **+42.3%** for S over A combined (+45.9%
workflow, +43.0% tooling) — far outside the +10% regression limit. Success
differs by one cell (an inactivity timeout, below); its interval is wide
and crosses the 5 pp non-inferiority margin. Verdict wording is at the end;
the short form is: **inconclusive on success, worse on cost — not
non-inferior, do not promote on these numbers.**

## Per-suite tables per arm (medians over repetitions; min–max where shown)

### workflow (12 cells per arm, 4 tasks × 3 reps)

| Metric | A median (min–max) | S median (min–max) |
|---|---|---|
| Verified passes | 12/12 | 11/12 |
| Turns | 5.5 (4–10) | 6.5 (2–18) |
| Total tokens | 41,080 (19,816–238,662) | 66,848 (5,960–409,977) |
| Cost USD | 0.002033 (0.001246–0.008267) | 0.003130 (0.000935–0.010865) |
| Wall / active wall ms | 15,257 (7,453–46,128) | 31,917 (9,681–131,621) |
| `contextGrowth` delta tokens | 5,318 (2,250–33,526) | 7,374 (0–30,861) |
| First-prompt tokens | 3,874 (3,836–3,903) | 5,816 (5,788–5,869) |
| `repeatedResultCount` | 0 (0–1) | 0 (0–6) |
| Search calls (sum) / share | 0 / 0 | 1 / 0.016 of discovery |
| Shell segments (sum) | 558 | 537 |

### tooling (9 cells per arm, 3 tasks × 3 reps)

| Metric | A median (min–max) | S median (min–max) |
|---|---|---|
| Verified passes | 9/9 | 9/9 |
| Turns | 4 (3–5) | 4 (3–6) |
| Total tokens | 18,083 (14,613–28,069) | 28,890 (19,468–39,688) |
| Cost USD | 0.000993 (0.000759–0.001384) | 0.001418 (0.001055–0.001904) |
| Wall / active wall ms | 8,505 (6,048–11,085) | 9,073 (7,180–14,663) |
| `contextGrowth` delta tokens | 1,839 (865–3,903) | 1,430 (746–3,954) |
| First-prompt tokens | 3,810 (3,792–3,882) | 5,753 (5,732–5,823) |
| `repeatedResultCount` | 0 (0–0) | 0 (0–0) |
| Search calls (sum) / share | 0 / 0 | 0 / 0 |
| Shell segments (sum) | 61 | 29 |

Combined medians (21 cells/arm): turns A 5 / S 6; total tokens 27,623 /
39,688; cost 0.001373 / 0.001800; wall 10,215 / 13,681 ms; first-prompt
3,868 / 5,811. Active wall equals wall in every cell (reported), so the
two are not listed separately in the paired table.

The standing-prefix gap is mechanical and consistent: S starts every cell
1,940–1,976 prompt tokens above A (medians above), matching the post-diet
prefix measured in screening (~1.9k after the −2,639-byte cut). The diet
shrank the prefix; it did not close it, and on this run the remaining gap
plus trajectory variance left S more expensive on median in both suites.

## Paired per-task table (S − A, each of the 3 repetitions)

Pass = verified-pass. Δtokens is total (input+cacheR+cacheW+output).
Δshell is shell-command segments; `—` means the field was absent in a cell
(not zero). Δsearch is search calls.

| Task | Rep | Pass A/S | Δturns | Δtokens | Δcost USD | Δwall ms | ΔcontextGrowth | Δrepeated | Δsearch | Δshell |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| repo-express-impl-timeout | 0 | pass/pass | +1 | +20,317 | +0.000440 | +7,314 | −2,562 | +1 | 0 | −50 |
| repo-express-impl-timeout | 1 | pass/pass | 0 | +12,694 | +0.001532 | +8,177 | +546 | 0 | 0 | −8 |
| repo-express-impl-timeout | 2 | pass/pass | +2 | +116,260 | +0.001552 | +6,009 | +7,524 | +1 | 0 | −45 |
| autotest-tdd-refactor-normal | 0 | pass/pass | +2 | +23,656 | +0.000554 | +4,234 | +617 | 0 | +1 | −2 |
| autotest-tdd-refactor-normal | 1 | pass/pass | +1 | +11,315 | −0.000652 | −1,661 | −1,532 | 0 | 0 | +1 |
| autotest-tdd-refactor-normal | 2 | pass/pass | +3 | +33,954 | +0.000907 | +5,880 | +1,128 | +6 | 0 | +6 |
| autotest-tdd-fix-normal | 0 | pass/pass | +1 | +19,951 | +0.000782 | +3,655 | +336 | 0 | 0 | 0 |
| autotest-tdd-fix-normal | 1 | pass/**timeout** | −3 | −23,733 | −0.000634 | +121,536 | −3,804 | 0 | 0 | −6 |
| autotest-tdd-fix-normal | 2 | pass/pass | +1 | +21,956 | +0.000888 | +3,516 | +1,000 | 0 | 0 | −1 |
| workflow-hono-middleware-split | 0 | pass/pass | +11 | +359,145 | +0.008667 | +70,690 | +24,547 | 0 | 0 | +55 |
| workflow-hono-middleware-split | 1 | pass/pass | +6 | +202,319 | +0.003327 | +29,697 | +4,454 | 0 | 0 | +54 |
| workflow-hono-middleware-split | 2 | pass/pass | 0 | −125,667 | −0.004415 | −6,754 | −23,461 | 0 | 0 | −25 |
| git-history | 0 | pass/pass | −1 | +1,675 | +0.000476 | −1,091 | +23 | 0 | 0 | +2 |
| git-history | 1 | pass/pass | 0 | +6,976 | +0.000249 | −257 | −440 | 0 | 0 | +1 |
| git-history | 2 | pass/pass | 0 | +9,377 | +0.000580 | +962 | +565 | 0 | 0 | +2 |
| tooling-rewrite-bulk | 0 | pass/pass | +1 | +18,070 | +0.000911 | +2,470 | +2,115 | 0 | 0 | −4 |
| tooling-rewrite-bulk | 1 | pass/pass | +1 | +12,653 | +0.000466 | +2,338 | −683 | 0 | 0 | −15 |
| tooling-rewrite-bulk | 2 | pass/pass | +2 | +21,736 | +0.000277 | +4,819 | +664 | 0 | 0 | −6 |
| tooling-read-large | 0 | pass/pass | −1 | −1,820 | +0.000287 | −1,142 | −1,138 | 0 | 0 | — |
| tooling-read-large | 1 | pass/pass | +1 | +12,857 | +0.000640 | +2,695 | −253 | 0 | 0 | −4 |
| tooling-read-large | 2 | pass/pass | +1 | +12,065 | +0.000034 | +3,578 | −950 | 0 | 0 | — |

Median paired deltas per task (3 reps): cost is positive in 6 of 7 tasks
(the exception is `autotest-tdd-fix-normal`, whose median is pulled by the
rep-1 timeout cell that stopped early on cost but burned 121.5 s of wall).
`workflow-hono-middleware-split` dominates every mean: two S cells needed
+11/+6 turns and +$0.008667/+$0.003327 more than their A twins, while rep 2
went the other way (−$0.004415). That single task is why token/wall means
must not be read without the medians and the spread below.

## Between-repetition spread (variability, S34)

- Total tokens per cell span more than an order of magnitude within an arm:
  A workflow 19,816–238,662; S workflow 5,960–409,977. Tooling is tighter
  (A 14,613–28,069; S 19,468–39,688) but S's floor sits above A's median.
- Cost per cell: A 0.000759–0.008267, S 0.000935–0.010865 — the ranges
  overlap, but the paired-by-task×rep deltas are positive in 18 of 21 pairs.
- Wall: S workflow ranges to 131,621 ms (the inactivity-timeout cell,
  120 s of no RPC record); excluding that cell S still reaches 70 s+ on
  `workflow-hono-middleware-split` rep 0. A workflow max is 46,128 ms.
- Turns: S ranges 2–18 per cell vs A 3–10; the +18 is the hono rep-0 tail.
- `repeatedResultCount` is 0 on median for both arms, but S has one cell
  at 6 (`autotest-tdd-refactor-normal` rep 2) — recorded, not smoothed away.
- Search adoption is near-zero in both arms at confirmation scale: A makes
  0 search calls in 42 cells; S makes 1 in 21 (share 0.048 → 0.016 of
  discovery in workflow, 0 in tooling). The diet changed descriptions, not
  adoption; these suites still verify final artefacts, not retrieval.

Runner bootstrap (2,000 resamples, mulberry32 seed 20261212, task-clustered,
from each suite's `report.json`): workflow paired cost CI95
[+$0.000307, +$0.001981], tokens [+14,517, +114,693], turns [+0.25, +4.75] —
all entirely above zero; pass-rate CI95 [−0.25, 0] (McNemar exact p = 1.0 on
one discordant pair). Tooling cost CI95 [+$0.000320, +$0.000551], tokens
[+6,009, +17,486] — also entirely above zero; pass-rate identical (9/9/9/9).

## Failure causes (every non-pass cell classified)

| Cause | A cells | S cells |
|---|---:|---:|
| verifier fail | 0 | 0 |
| turn limit | 0 | 0 |
| inactivity timeout | 0 | 1 |
| provider error | 0 | 0 |
| runner error | 0 | 0 |
| verified-pass | 21 | 20 |

The single failure is `autotest-tdd-fix-normal` arm S rep 1:
`inactivity-timeout` — "no RPC record for 120000 ms; the host was killed as
stalled". It is kept in its own bucket (never relabelled a verifier failure
of the variant) and its cost stays in the numerator of cost per verified
success (S34). Pairs are complete: 12/12 workflow and 9/9 tooling, 0
incomplete, so no pair was dropped.

## Verdict (S34, pre-set margins of design §5)

- **Success — inconclusive.** Combined point estimate is −4.76 pp
  (20/21 vs 21/21), inside the 5 pp margin as a point value, but the
  workflow pass-rate CI95 [−25 pp, 0] crosses the −5 pp unacceptable-loss
  bound and rests on a single discordant pair (McNemar p = 1.0). Per §5,
  inconclusive is mandatory here; non-inferiority on success is **not**
  established.
- **Cost — worse; non-inferiority fails.** Cost per verified success
  regresses +42.3% combined, breaching the +10% limit, and the paired
  cost CIs lie entirely above zero in both suites. This is not a mean-only
  artefact: median paired cost is positive on 6 of 7 tasks and median
  per-cell cost is higher for S in both suites.
- **Overall: inconclusive on success, worse on cost. Do not promote the
  diet as non-inferior on this evidence.** The mechanical premise holds
  (first-prompt gap ~1.94k tokens after the byte cut, vs ~2.5k before), but
  at confirmation scale the remaining prefix plus S's heavier trajectories
  (more turns, more tokens, one stall) outweigh it. This run compares
  A vs S-after-diet only; it does not isolate the diet's own effect from
  the pre-diet S baseline beyond the screening comparison already recorded.

**What remains unknown:** true OpenCode Go quota consumption remains
unknown — every cell's `quota` is `{provenance: "reported", field: "cost",
quotaUsd = costUsd}`; no `opencode.allowance`, `opencode.tokens` or
`list_cost` fields appear, so all dollar figures are cost-equivalent, not
subscription quota (S19). Retrieval quality (P/R/MRR, evidence-before-edit),
TTFT/model-generation decomposition and CPU/RAM were not produced by these
suites. Whether the single stall is a diet effect or provider/host noise
cannot be told from n=1. Cache state was not controlled cold/warm (S20).

## Next experiment

E16 follow-up needs a discriminating corpus, not more repetitions of a
ceiling-limited one: run the same A-vs-S comparison on tasks where success
and search adoption actually vary (design §3 rows #16/#20/#28–#36), and
investigate the `workflow-hono-middleware-split` S tail (rep 0/1: +11/+6
turns) and the rep-1 inactivity stall before any re-confirmation spend.
