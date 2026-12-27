# bench-v3 C2 factorial — workflow + tooling (screening, n=1)

Spec: `odd/tasks/context-engine-optimization.md` T27, S66 (C2 factorial),
S68; proposal §6 C2 / §7. Arms: A, L1S, LP, LR, LPR on the same seven
tasks as the first C2 wave (`bench-v3-c2-workflow-tooling.md`):
workflow 4 tasks, tooling 3 tasks. 5 arms × 7 tasks × 1 repetition =
35 cells, one attempt per cell, no reruns.

Factorial structure (2×2, literature names kept):
L1S = small search interface, no P text, no compact renderer;
LP = L1S + P text (one guideline), no renderer;
LR = L1S + compact renderer (R), no P text;
LPR = L1S + P text + compact renderer.
A is the contemporary vanilla-Pi control on the same tasks.

## Run configuration

| Item | Value |
|---|---|
| Dry runs | workflow `--arms A,L1S,LP,LR,LPR --repetitions 1`: 4×5 = 20 cells, exit 0; tooling same arms: 3×5 = 15 cells, exit 0. Cell counts confirmed before spending. |
| Workflow live command | `PI_CI_PILOT_APPROVED=1 timeout 1500 node benchmarks/agents/runner.ts --suite workflow --model opencode-go/deepseek-v4.1-flash --provider opencode-go --thinking high --arms A,L1S,LP,LR,LPR --repetitions 1 --budget-usd 0.60 --max-attempts 35 --approve-workspaces --keep-raw --out $TMPDIR/c2fact-workflow-live-20261226T200435Z` |
| Tooling live command | same flags with `--suite tooling --out $TMPDIR/c2fact-tooling-live-20261226T201107Z`, run as its own bash call |
| Model / provider / thinking | `opencode-go/deepseek-v4.1-flash` / `opencode-go` / `high` (per cell: `model`, `provider`, `thinking`) |
| Pi version | CLI `pi --version` = 1.8.0; cell `hostVersion` = 1.10.0; package commit `f57f4a4626f1f222be68db4336583fe085d35d122767c24a83a1efbda3a74fd5` |
| UTC windows | workflow 2026-12-26T20:04:35Z–20:11:05Z (exit 0, `stopped: completed`); tooling 20:11:07Z–20:13:04Z (exit 0, `stopped: completed`) |
| Spend | **$0.078503** total provider-reported (workflow $0.060523 + tooling $0.017981) of the $0.60 cap; quota beyond reported dollars unknown |
| Cells | 35 recorded, 35 `verified-pass`, 0 failures, 0 cells with `errors`. No reruns, no aborts. |
| Raw data | `--out` directories above, inside `$TMPDIR` (`/tmp/gpVhAK5X/gatInJT2/...`), not committed; logs `/tmp/c2fact-workflow-live.log`, `/tmp/c2fact-tooling-live.log`, dry-run logs `/tmp/c2fact-dry-{workflow,tooling}.log` |

Token totals are `usage.total` = input + cacheRead + output + reasoning
as recorded by the runner (reasoning is reported separately and already
included in `total`; do not add it again). Cache write was 0 in all cells.

## Headline result

All five arms verified 7/7 tasks. Overall $/verified: A $0.002999, L1S $0.002147 (−28.4%), LP $0.002166 (−27.8%), LR $0.002099 (−30.0%), LPR $0.001804 (−39.8%). **But `search` was called 0 times in all 35 cells** (see §Search calls), so the compact renderer in LR/LPR never ran on a live result: this wave measures full trajectories of five surfaces, not renderer behaviour. The LR−L1S and LPR−LP differences below are therefore trajectory variance between functionally search-identical surfaces in these cells, not a measured renderer effect, and the factorial interaction is a variance-scale interaction, not evidence that text and renderer synergise or clash. Per paired task the median token delta vs A is positive for L1S, LP and LPR (+394, +2800, +750) and negative only for LR (−3698); the favourable sums are driven by two large workflow tasks (below). n=1 screening: no promotion claim under S68.

## Workflow suite (20 cells) — per arm

| Arm | Verified | Cost $ total | $/verified | Turns (sum/med) | Tokens total | Input | CacheRead | Output | Reasoning |
|---|---|---|---|---|---|---|---|---|---|
| A | 4/4 | 0.017671 | 0.004418 | 28 / 7.0 | 394951 | 64498 | 318720 | 11733 | 6669 |
| L1S | 4/4 | 0.010829 | 0.002707 | 24 / 5.5 | 188158 | 41377 | 139776 | 7005 | 3067 |
| LP | 4/4 | 0.011158 | 0.002790 | 24 / 5.5 | 219599 | 41811 | 170496 | 7292 | 2225 |
| LR | 4/4 | 0.011271 | 0.002818 | 22 / 5.5 | 187365 | 46129 | 134656 | 6580 | 2095 |
| LPR | 4/4 | 0.009593 | 0.002398 | 24 / 5.5 | 183671 | 38819 | 139264 | 5588 | 2053 |

| Arm | wallTimeMs (sum/med) | activeWallTimeMs (sum) | ctxGrowth first→last (median) | searchCalls / discoveryCalls | by resolved mode | shell segments | repeatedResultCount |
|---|---|---|---|---|---|---|---|
| A | 99431 / 18948 | 99431 | 3889 → 16741 | 0 / 27 | {} (none) | 336 | 2 |
| L1S | 80723 / 13124 | 80723 | 4129 → 9117 | 0 / 14 | {} (none) | 176 | 0 |
| LP | 68397 / 17365 | 68397 | 4504 → 10546 | 0 / 15 | {} (none) | 253 | 0 |
| LR | 66248 / 14911 | 66248 | 4143 → 10723 | 0 / 20 | {} (none) | 237 | 0 |
| LPR | 61771 / 11893 | 61771 | 4207 → 9009 | 0 / 15 | {} (none) | 131 | 0 |

`activeWallTimeMs` equals `wallTimeMs` in every workflow cell.
`searchByResolvedMode` is `{}` everywhere because `search` was never
called; `discoveryCalls` counts discovery-classified calls (mostly
Bash), not search-tool calls.

Workflow pre-mutation/test metrics (cells with `preMutation` / calls
before mutation / tokens before mutation / tests total-afterEdit-repeated):
A 4/4, 33, 207910, 3/2/1; L1S 4/4, 15, 107651, 2/2/0; LP 4/4, 27, 144355,
3/3/0; LR 4/4, 18, 104731, 2/2/0; LPR 2/4, 8, 62663, 2/0/0.
`preMutation` sums cover different cell subsets where null (LPR 2/4).

## Tooling suite (15 cells) — per arm

| Arm | Verified | Cost $ total | $/verified | Turns (sum/med) | Tokens total | Input | CacheRead | Output | Reasoning |
|---|---|---|---|---|---|---|---|---|---|
| A | 3/3 | 0.003322 | 0.001107 | 11 / 4 | 54363 | 16196 | 36864 | 1303 | 301 |
| L1S | 3/3 | 0.004200 | 0.001400 | 12 / 4 | 64438 | 21224 | 41728 | 1486 | 365 |
| LP | 3/3 | 0.004003 | 0.001334 | 12 / 4 | 69795 | 20654 | 47872 | 1269 | 209 |
| LR | 3/3 | 0.003420 | 0.001140 | 11 / 4 | 58394 | 17616 | 39680 | 1098 | 146 |
| LPR | 3/3 | 0.003035 | 0.001012 | 11 / 4 | 57610 | 14030 | 42240 | 1340 | 251 |

| Arm | wallTimeMs (sum/med) | activeWallTimeMs (sum) | ctxGrowth first→last (median) | searchCalls / discoveryCalls | by resolved mode | shell segments | repeatedResultCount |
|---|---|---|---|---|---|---|---|
| A | 21298 / 6925 | 21298 | 3810 → 5479 | 0 / 5 | {} (none) | 15 | 0 |
| L1S | 22612 / 6665 | 22612 | 4080 → 5546 | 0 / 5 | {} (none) | 20 | 0 |
| LP | 22270 / 7699 | 22270 | 4440 → 6677 | 0 / 5 | {} (none) | 16 | 0 |
| LR | 21682 / 7378 | 21682 | 4099 → 6312 | 0 / 5 | {} (none) | 27 | 0 |
| LPR | 22444 / 7726 | 22444 | 4136 → 5687 | 0 / 5 | {} (none) | 19 | 0 |

Tooling pre-mutation/test metrics: A 2/3 cells, 5 calls, 22439 tok,
tests 0/0/0; L1S 2/3, 5, 24255, 0/0/0; LP 2/3, 7, 39377, 0/0/0;
LR 2/3, 3, 24432, 0/0/0; LPR 2/3, 6, 30408, 0/0/0. No tooling cell ran
a recognised test command (verifiers are runner probes).

## Factorial 2×2 and interaction

Sign convention: for each task and metric,
interaction = `(LPR − LR) − (LP − L1S)`
= renderer effect with P text minus renderer effect without P text
= P-text effect with renderer minus P-text effect without renderer.
Negative = the combined arm is better (for tokens/cost/turns/wall)
than the sum of the two single-factor effects predicts; positive =
worse than additive. Summed and median over the 7 tasks.

| Metric | L1S (base) | LP (text) | LR (renderer*) | LPR (both) | Text effect LP−L1S (sum/med) | Text effect LPR−LR (sum/med) | Renderer* effect LR−L1S (sum/med) | Renderer* effect LPR−LP (sum/med) | **Interaction (sum/med)** |
|---|---|---|---|---|---|---|---|---|---|
| Tokens (7-task sum) | 252596 | 289394 | 245759 | 241281 | +36798 / +2269 | −4478 / −229 | −6837 / +77 | −48113 / −7089 | **−41276 / −7365** |
| Cost $ (7-task sum) | 0.015029 | 0.015161 | 0.014692 | 0.012629 | +0.000132 / −0.000246 | −0.002063 / −0.000118 | −0.000338 / −0.000089 | −0.002533 / −0.000316 | **−0.002195 / −0.000211** |
| Turns (7-task sum) | 36 | 36 | 33 | 35 | 0 / 0 | +2 / 0 | −3 / 0 | −1 / 0 | **+2 / 0** |
| Wall ms (7-task sum) | 103335 | 90667 | 87930 | 84215 | −12668 / −971 | −3715 / −771 | −15405 / −43 | −6452 / +27 | **+8953 / +200** |

\* "Renderer" columns are arithmetic differences between arms that differ by the renderer flag; because `search` was never called, the renderer produced no output in any cell, so these differences cannot be attributed to rendering (see §Search calls). Likewise the P-text columns are the only factor that could act on every cell (a guideline in the prefix), but at n=1 they cannot be separated from sampling and cache variance. Do not attribute a text effect to the renderer or a renderer-shaped difference to the text.

Per-task interaction `(LPR−LR)−(LP−L1S)`:

| Task | Δ tokens | Δ cost $ | Δ turns | Δ wall ms |
|---|---|---|---|---|
| tooling/git-history | −2498 | −0.000494 | 0 | −2426 |
| tooling/tooling-read-large | +5329 | +0.000517 | +1 | +3330 |
| tooling/tooling-rewrite-bulk | −8972 | −0.000211 | −1 | +200 |
| workflow/autotest-tdd-fix-normal | −7365 | +0.000360 | −1 | +883 |
| workflow/autotest-tdd-refactor-normal | −8248 | −0.000225 | 0 | −4809 |
| workflow/repo-express-impl-timeout | +46374 | +0.000969 | +5 | +21483 |
| workflow/workflow-hono-middleware-split | −65896 | −0.003112 | −2 | −9708 |

Per-suite interaction sums: tokens workflow −35135 (median −7807), tooling −6141 (median −2498); cost workflow −0.002007, tooling −0.000188; turns workflow +2, tooling 0; wall workflow +7849 ms, tooling +1104 ms. The token/cost interaction is dominated by Hono (−65896 tok) against Express-timeout (+46374 tok): opposite signs on the two large tasks, median −7365 tok, so even arithmetic interaction is inconclusive at n=1. Turns (+2 sum, 0 median) and wall (+8953 ms sum, +200 ms median) show no combined-arm advantage.

## Paired deltas vs A per task (candidate − A; negative is better)

Tokens = `usage.total`; cost = provider-reported dollars; wall in ms.
Task order: git-history, tooling-read-large, tooling-rewrite-bulk,
autotest-tdd-fix-normal, autotest-tdd-refactor-normal,
repo-express-impl-timeout, workflow-hono-middleware-split.

| Arm | Δtok per task | Δtok W/T/L | Δtok median / sum | Δcost $ median / sum | Δturns W/T/L, sum | Δwall ms median / sum |
|---|---|---|---|---|---|---|
| L1S | +1570, +8111, +394, −2437, +4017, −76087, −132286 | 3/0/4 | +394 / −196718 | −0.000092 / −0.005963 | 2/4/1, −3 | +781 / −17394 |
| LP | +3839, +8793, +2800, −2043, +15099, −107035, −81373 | 3/0/4 | +2800 / −159920 | +0.000143 / −0.005831 | 2/3/2, −3 | −190 / −30062 |
| LR | +1647, −4932, +7316, −3698, +5176, −94415, −114649 | 4/0/3 | −3698 / −203555 | −0.000194 / −0.006301 | 3/3/1, −6 | +448 / −32799 |
| LPR | +1418, +1079, +750, −10669, +8010, −78989, −129632 | 3/0/4 | +750 / −208033 | −0.000172 / −0.008364 | 3/3/1, −4 | −249 / −36514 |

Every L arm loses on tokens on 3–4 of 7 tasks and wins almost entirely on Express-timeout and Hono, where A took long Bash explorations in this wave (A: 164523 and 175894 tok). On tooling, every L arm costs more per verified success than A except LPR workflow-driven overall (overall LPR −39.8% is a workflow effect; tooling slice: L1S +26.5%, LP +20.5%, LR +3.0%, LPR −8.6% $/verified vs A).

## Search calls and rendered output (per-cell check)

`searchAdoption.searchCalls` is 0 in all 35 cells,
`searchByResolvedMode` is `{}` in all 35 cells, and no cell's
`toolCallsByName` contains `search` or `code_search`. Raw-transcript
scan: the string `"search"` appears only inside tool definitions
(system-prompt tool catalogue) in the L-arm cells — never as a called
tool and never as a tool result. Therefore no compact header line was
ever rendered and no renderer bytes were ever delivered:

workflow: A×{repo-express-impl-timeout, autotest-tdd-refactor-normal,
autotest-tdd-fix-normal, workflow-hono-middleware-split} — no search
call (A has no search tool); L1S/LP/LR/LPR × same 4 tasks — no search
call in all 16 cells.
tooling: A and L1S/LP/LR/LPR × {git-history, tooling-rewrite-bulk,
tooling-read-large} — no search call in all 15 cells.

Discovery in this wave was Bash/read/grep/codemode-based
(tooling+workflow calls: bash 137, edit 32, read 27, write 21,
codemode 4, grep 5, ls 2; `discoveryCalls` total 84 across L arms).
Whether the renderer reduces tokens or latency **at all** cannot be
answered from this wave: the renderer was never exercised live. That
needs a search-forcing or replay measurement (§Next step), not more
full-task waves in which the model may again never call search.

## Failure causes

None. 35/35 cells `verified-pass`, `errors` empty in all cells,
`stopped: completed` in both suites, no inactivity timeouts, no
turn-limit exits. Repeated results: A workflow 2, all other cells 0.
Repeated test commands: A workflow 1 (on `autotest-tdd-fix-normal`), all other cells 0. No cell needed a rerun; keep-raw partials
were not needed because neither suite aborted.

## Verdict per arm vs pre-set margins (5 pp success, +10% cost)

Margins as screening gates (S68): success vs A within −5 pp; cost per
verified success ≤ +10% vs A (overall and per suite).

| Arm | Success vs A | $/verified overall vs A | Workflow slice | Tooling slice | Screening verdict |
|---|---|---|---|---|---|
| A | reference 7/7 | $0.002999 (ref) | $0.004418 | $0.001107 | Reference |
| L1S | 7/7, 0 pp ✓ | $0.002147 (−28.4% ✓) | $0.002707 (−38.7% ✓) | $0.001400 (+26.5% ✗) | Passes overall, fails tooling cost margin; median Δtok vs A +394 (no ≥10% token gain) |
| LP | 7/7, 0 pp ✓ | $0.002166 (−27.8% ✓) | $0.002790 (−36.8% ✓) | $0.001334 (+20.5% ✗) | Passes overall, fails tooling cost margin; the first-wave LP advantage does not reproduce as a median |
| LR | 7/7, 0 pp ✓ | $0.002099 (−30.0% ✓) | $0.002818 (−36.2% ✓) | $0.001140 (+3.0% ✓) | Best median Δtok vs A (−3698) but renderer never ran — variance, not a renderer result |
| LPR | 7/7, 0 pp ✓ | $0.001804 (−39.8% ✓) | $0.002398 (−45.7% ✓) | $0.001012 (−8.6% ✓) | Cheapest sums; median Δtok +750, savings concentrated in 2 tasks |

No arm is promoted, and no renderer claim survives: LR/LPR differ from L1S/LP only by a code path that produced zero outputs in 35 cells. What this wave can establish (screening): all five arms complete all seven tasks; every L arm is cheaper than A in overall sums, driven by the two large workflow tasks; tooling alone regresses for L1S/LP past the +10% margin. What it cannot establish: any S68 efficiency gain (≥10% median token reduction with ratio upper bound <1 — no arm has a negative median except the variance-only LR, and n=1 gives no CI); whether P text helps (LP−L1S median +2269 tok, i.e. pointwise worse); whether the renderer helps at all (never invoked); other-model, thinking-level or unseen-task behaviour (C5's job).

## Next step

Per S66: C3 on `arch` with A, S, the C2 winner, CO, COG (40 cells,
1 repetition) — **or stop if no arm shows any gain**. Nominal winner
by overall sums is LPR, with LR the only arm with a negative median
token delta; but neither carries renderer evidence, and no arm meets
the S68 median-token criterion, so promotion of the renderer line
stops here. Recommended order: (1) first exercise the renderer where
search is actually called — a replay/forced-search measurement in the
C3 wave design (or the §5 reference routes) — before spending C3 quota
on arms whose distinguishing code path may again never run; (2) if C3
proceeds, carry LPR as the nominal combined candidate labelled
"renderer unexercised in C2", plus LP as the text-only comparator, so
arch can still separate text from renderer if search is called there;
(3) if no search call occurs on arch either, stop the renderer line
and record it as never-measured in full tasks, keeping A as reference.
This wave spent $0.078503 of the $0.60 cap; cumulative C2 spend
(first wave $0.081188 + factorial $0.078503) = $0.159691.

Raw per-cell JSON/JSONL and trajectories are in the `--out` directories
named in §Run configuration ($TMPDIR, not committed).
