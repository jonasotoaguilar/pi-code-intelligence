# bench-v3 C2 first wave — workflow + tooling full tasks (screening, n=1)

Spec: `odd/tasks/context-engine-optimization.md` T27, S66 (C2), S68;
proposal §6 C2 / §7. Arms: A, S, L1S, LP. This is the first C2 wave only:
7 tasks × 4 arms × 1 repetition = 28 cells, one attempt per cell, no reruns.

## Run configuration

| Item | Value |
|---|---|
| Dry runs | workflow 4×4 = 16 cells, tooling 3×4 = 12 cells (both exit 0, counterbalanced rotation) — confirmed before spending |
| Workflow live command | `PI_CI_PILOT_APPROVED=1 timeout 1500 node benchmarks/agents/runner.ts --suite workflow --model opencode-go/deepseek-v4.1-flash --provider opencode-go --thinking high --arms A,S,L1S,LP --repetitions 1 --budget-usd 0.60 --max-attempts 28 --approve-workspaces --keep-raw --out $TMPDIR/c2-workflow-live-20261226T1948Z` |
| Tooling live command | same flags with `--suite tooling --out $TMPDIR/c2-tooling-live-20261226T1958Z`, run as its own bash call |
| Model / provider / thinking | `opencode-go/deepseek-v4.1-flash` / `opencode-go` / `high` (per cell: `model`, `provider`, `thinking`) |
| Pi version | CLI `pi --version` = 1.8.0; cell `hostVersion` = 1.10.0; package commit `7886b9e7e8e45cca3cb9fd1a8307a3526921f478ca1066672d581dbb67f1ea28` |
| UTC windows | workflow 2026-12-26T19:47:33Z–19:58:04Z (exit 0, `stopped: completed`); tooling 19:58:06Z–19:59:48Z (exit 0, `stopped: completed`) |
| Spend | **$0.081188** total provider-reported (workflow $0.066236 + tooling $0.014952) of the $0.60 cap; quota beyond reported dollars unknown |
| Cells | 28 recorded, 26 `verified-pass`, 2 `inactivity-timeout` (both arm S, workflow). No reruns. |
| Raw data | `--out` directories above, inside `$TMPDIR` (`/tmp/gpVhAK5X/gaETq5el/...`), not committed; logs `/tmp/c2-workflow-live.log`, `/tmp/c2-tooling-live.log` |

Token totals below are `usage.total` = input + cacheRead + output + reasoning
as recorded by the runner (reasoning is reported separately by the provider
and included in `total` by the runner; do not add it again).

## Headline result

A, L1S and LP each verified 7/7 tasks. S verified 5/7, failing the two workflow tasks `autotest-tdd-fix-normal` and `repo-express-impl-timeout` by inactivity timeout (§Failure causes). LP is the cheapest arm overall ($0.002272/verified vs A $0.003920, −42.0%); L1S is tied on verified cost (−4.1%). LP's token savings vs A concentrate in the two large workflow tasks; on tooling LP costs more than A. No arm called `search`/`code_search` once (see tables): discovery was Bash/read-based, so this wave measures full trajectories, not search-renderer quality.

## Workflow suite (16 cells) — per arm

| Arm | Verified | Cost $ total | $/verified | Turns (sum/med) | Tokens total | Input | CacheRead | Output | Reasoning |
|---|---|---|---|---|---|---|---|---|---|
| A | 4/4 | 0.024300 | 0.006075 | 32 / 8.0 | 558935 | 92485 | 451328 | 15122 | 9433 |
| S | 2/4 | 0.006467 | 0.003233 | 17 / 4.0 | 119535 | 31914 | 85248 | 2373 | 588 |
| L1S | 4/4 | 0.023179 | 0.005795 | 30 / 7.0 | 540420 | 83535 | 441344 | 15541 | 9537 |
| LP | 4/4 | 0.012290 | 0.003073 | 21 / 5.5 | 229209 | 54147 | 168960 | 6102 | 2969 |

S's low workflow totals are an artefact of two cells killed after 120 s of
RPC inactivity: the spend and tokens stop when the host is killed, so S
looks cheap precisely because it failed. Cost per verified success for S
must not be read as efficiency (S33/S34: failures stay in the numerator of
total spend, but a killed run's truncated trajectory is not a completed
cheaper trajectory).

| Arm | wallTimeMs (sum/med) | activeWallTimeMs (sum) | ctxGrowth first→last (median) | searchCalls / discoveryCalls | by resolved mode | shell segments | repeatedResultCount |
|---|---|---|---|---|---|---|---|
| A | 122903 / 27064 | 122903 | 3882 → 16961 | 0 / 24 | {} (none) | 316 | 0 |
| S | 301943 / 73060 | 301943 | 5838 → 9134 | 0 / 12 | {} (none) | 33 | 0 |
| L1S | 132796 / 29284 | 132796 | 4145 → 14396 | 0 / 30 | {} (none) | 351 | 1 |
| LP | 62906 / 12036 | 62906 | 4515 → 13672 | 0 / 12 | {} (none) | 238 | 0 |

`searchByResolvedMode` is empty in all 28 cells because `search` was never
called; `discoveryCalls` counts discovery-classified calls (mostly Bash),
not search-tool calls. `activeWallTimeMs` equals `wallTimeMs` in every cell
of this wave. S's wall sum is dominated by the two 120 s inactivity kills
(133601 ms and 147381 ms).

Workflow pre-mutation/test metrics (cells with `preMutation` / calls / tokens before mutation / tests total-afterEdit-repeated): A 3/4, 21, 282941, 3/2/0; S 2/4, 7, 57429, 1/1/0; L1S 4/4, 29, 260592, 2/2/0; LP 3/4, 11, 134797, 4/2/0. `preMutation` is null where no successful mutation was recorded (both S timeouts, some single-write cells); sums cover different cell subsets (§Phase split).

## Tooling suite (12 cells) — per arm

| Arm | Verified | Cost $ total | $/verified | Turns (sum/med) | Tokens total | Input | CacheRead | Output | Reasoning |
|---|---|---|---|---|---|---|---|---|---|
| A | 3/3 | 0.003139 | 0.001046 | 11 / 3 | 58238 | 14297 | 42496 | 1445 | 461 |
| S | 3/3 | 0.005068 | 0.001689 | 16 / 5 | 123395 | 24547 | 97024 | 1824 | 366 |
| L1S | 3/3 | 0.003133 | 0.001044 | 11 / 4 | 55924 | 15300 | 39424 | 1200 | 156 |
| LP | 3/3 | 0.003613 | 0.001204 | 10 / 3 | 57159 | 18938 | 37120 | 1101 | 192 |

| Arm | wallTimeMs (sum/med) | activeWallTimeMs (sum) | ctxGrowth first→last (median) | searchCalls / discoveryCalls | by resolved mode | shell segments | repeatedResultCount |
|---|---|---|---|---|---|---|---|
| A | 22537 / 6919 | 22537 | 3811 → 6289 | 0 / 4 | {} (none) | 18 | 0 |
| S | 31550 / 10244 | 31550 | 5753 → 7945 | 0 / 5 | {} (none) | 29 | 0 |
| L1S | 22347 / 7577 | 22347 | 4062 → 5508 | 0 / 5 | {} (none) | 20 | 0 |
| LP | 20059 / 6822 | 20059 | 4463 → 6527 | 0 / 3 | {} (none) | 15 | 0 |

Tooling pre-mutation/test metrics: A 2/3 cells, 7 calls, 30851 tok, tests 0/0/0; S 3/3, 11, 79174, 0/0/0; L1S 2/3, 6, 29710, 0/0/0; LP 2/3, 5, 27375, 0/0/0. No tooling cell ran a recognised test command (verifiers are runner probes).

## Paired deltas per task (candidate − baseline; negative is better)

Tokens below are `usage.total`. Cost deltas are provider-reported dollars.
"Win" = candidate used fewer total tokens on that task.

### Vs A (contemporary vanilla Pi baseline), 7 pairs per arm

| Task | S Δtok | L1S Δtok | LP Δtok | S Δturns | L1S Δturns | LP Δturns | S Δcost $ | L1S Δcost $ | LP Δcost $ |
|---|---|---|---|---|---|---|---|---|---|
| git-history | +18373 | +4648 | +2007 | +2 | +1 | 0 | +0.000504 | +0.000293 | +0.000367 |
| tooling-read-large | +865 | −5879 | −4517 | −1 | −1 | −1 | +0.000181 | −0.000266 | +0.000050 |
| tooling-rewrite-bulk | +45919 | −1083 | +1431 | +4 | 0 | 0 | +0.001244 | −0.000033 | +0.000056 |
| autotest-tdd-fix-normal | −4242* | +4339 | +12272 | −1 | 0 | 0 | +0.000230 | +0.000392 | +0.000520 |
| autotest-tdd-refactor-normal | +8776 | +869 | −3638 | 0 | 0 | −1 | +0.000791 | +0.000234 | −0.000052 |
| repo-express-impl-timeout | −183259* | −59408 | −106447 | −8 | −2 | −4 | −0.010753 | −0.004134 | −0.006249 |
| workflow-hono-middleware-split | −260675 | +35685 | −231913 | −6 | 0 | −6 | −0.008101 | +0.002387 | −0.006228 |

\* S cell timed out (killed); its "saving" is truncation, not efficiency.

Summary vs A: S wins/ties/losses on tokens 3/0/4, median Δtok +865, sum
−374243 (driven by the killed/timeout-truncated and short Hono cells),
median Δcost +$0.000230, sum Δcost −$0.015905. L1S 3/0/4, median Δtok
+869, sum −20829, median Δcost +$0.000234, sum −$0.001127. LP 4/0/3,
median Δtok −3638, sum −330805, median Δcost +$0.000050, sum −$0.011536.
Wall time: LP median Δwall −1260 ms / sum −62475 ms vs A; L1S median
+658 ms / sum +9703 ms.

### Vs S (current product baseline), 7 pairs per arm

| Task | L1S Δtok | LP Δtok | L1S Δturns | LP Δturns | L1S Δcost $ | LP Δcost $ |
|---|---|---|---|---|---|---|
| git-history | −13725 | −16366 | −1 | −2 | −0.000211 | −0.000137 |
| tooling-read-large | −6744 | −5382 | 0 | 0 | −0.000447 | −0.000130 |
| tooling-rewrite-bulk | −47002 | −44488 | −4 | −4 | −0.001277 | −0.001188 |
| autotest-tdd-fix-normal | +8581* | +16514* | +1 | +1 | +0.000163 | +0.000290 |
| autotest-tdd-refactor-normal | −7907 | −12414 | 0 | −1 | −0.000557 | −0.000843 |
| repo-express-impl-timeout | +123851* | +76812* | +6 | +4 | +0.006619 | +0.004504 |
| workflow-hono-middleware-split | +296360 | +28762 | +6 | 0 | +0.010487 | +0.001873 |

\* S cell timed out; L1S/LP spent more because they completed the task.

Summary vs S: L1S wins/ties/losses 4/0/3, median Δtok −6744, sum +353414.
LP 4/0/3, median Δtok −5382, sum +43438. Both sums vs S are positive only
because the two S timeout cells truncate S's spend; on the five
both-completed tasks L1S and LP are cheaper than S on every task except
Hono (L1S +296360 tok, LP +28762 tok).

## Failure causes (2 of 28 cells; no other failures)

- S / `repo-express-impl-timeout`: `inactivity-timeout` — "no RPC record for
  120000 ms; the host was killed as stalled". Tool sequence before the kill:
  bash, grep, read×3, bash. No mutation recorded; verifier probe fails all
  four assertions (no timeout validation implemented). Cause class:
  provider/host stall (inactivity), with incomplete implementation. Not a
  tool error, not a turn-limit exit (3 turns recorded).
- S / `autotest-tdd-fix-normal`: `inactivity-timeout`, same 120 s kill after 4 turns. Verifier: discount/tax fix absent (`orderTotal` 1225, expected 1215). Cause: provider/host stall during implementation, incomplete patch.

No other cell carries `errors`. Repeated-result count is 0 except L1S on Hono (1); repeated test commands 0 in all 28 cells. Both S timeouts reproduce the historical bench-v3-confirmation pattern (S 20/21, one inactivity timeout there); counted at face value, n=1.


## Phase split (exploration / implementation / verification)

Exploration = `preMutation` usage (tokens and calls recorded up to the
first successful mutation). Implementation+verification residual = cell
`usage.total` − pre-mutation total, same cells only. Verification inside
the residual is proxied by recognised test commands
(`testCommandWallMs`, counts in the per-suite tables above); the runner
does not split implementation from post-edit verification tokens.

| Suite / arm | cells with preMutation | exploration tokens (sum) | exploration calls (sum) | impl.+verif. residual tokens (sum) | testCommandWallMs (sum, those cells) |
|---|---|---|---|---|---|
| workflow A | 3/4 | 282941 | 21 | 255912 | 756 |
| workflow S | 2/4 | 57429 | 7 | 28574 | 457 |
| workflow L1S | 4/4 | 260592 | 29 | 279828 | 882 |
| workflow LP | 3/4 | 134797 | 11 | 77968 | 1072 |
| tooling A | 2/3 | 30851 | 7 | 11098 | 0 |
| tooling S | 3/3 | 79174 | 11 | 44221 | 0 |
| tooling L1S | 2/3 | 29710 | 6 | 11008 | 0 |
| tooling LP | 2/3 | 27375 | 5 | 12064 | 0 |

Reading: LP's workflow advantage is mostly smaller exploration (134797 vs A 282941 tokens, 11 vs 21 calls, cells-with-preMutation only) plus a smaller residual. L1S explores like A (260592 vs 282941 tok, 29 vs 21 calls); its Hono cell is the wave's most expensive (162381 exploration tok, 16 calls, 18 discovery). S workflow sums are not comparable: two cells never recorded a mutation.

## Verdict per arm vs pre-set margins (5 pp success, +10% cost)

Margins applied as screening gates (S68): success-rate difference vs A
within −5 percentage points, and cost per verified success no more than
+10% vs A. "Cost per verified success" here is total arm spend ÷ verified
cells in that suite/overall, failures included in spend.

| Arm | Success vs A (pp, overall) | $/verified vs A (overall) | workflow slice | tooling slice | Screening verdict |
|---|---|---|---|---|---|
| A | reference 7/7 | $0.003920 (ref) | $0.006075 | $0.001046 | Reference |
| S | 5/7 → −28.6 pp ✗ (breach) | $0.002307 (−41.1%, artefact of kills) | $0.003233 on 2/4 (artefact) | $0.001689 (+61.5% ✗) | **Regression signal**: fails success margin in workflow, fails cost margin in tooling; cheap-looking totals are timeout truncation |
| L1S | 7/7 → 0 pp ✓ | $0.003759 (−4.1% ✓) | $0.005795 (−4.6% ✓) | $0.001044 (−0.2% ✓) | **Passes screening gates, no gain shown**: median Δtok vs A is +869 (4 losses / 3 wins); no ≥10% token reduction |
| LP | 7/7 → 0 pp ✓ | $0.002272 (−42.0% ✓) | $0.003073 (−49.4% ✓) | $0.001204 (+15.1% ✗ slice) | **Strongest screening signal, not promotion**: passes overall gates; tooling slice breaches +10% by a small absolute amount (+$0.000158/success); savings concentrated in 2 of 7 tasks |

No arm is promoted. LP's overall cost advantage is real in this wave's
numbers but rests on two large workflow tasks (Hono and Express-timeout)
where A happened to take long Bash explorations; at n=1 per task the
between-repetition variance of exactly those tasks is known from prior
waves to be large (Hono token deltas previously ranged over ±360k).

## What this wave can and cannot establish

Can establish (screening, this wave only): all four arms ran 28 cells without harness aborts (C0 carrier fix held, LP trajectories produced); S reproduced its inactivity-timeout mode twice (−28.6 pp vs A, breaching 5 pp); L1S/LP completed every A task within the overall +10% cost gate (LP cheaper, L1S neutral); `search` was never called, so nothing here measures search quality, ranking, or the compact renderer.

Cannot establish: any confirmation-grade efficiency gain (S68: ≥10% token reduction with ratio upper bound <1 plus CI) — n=1 per (task, arm) gives no variance estimate, LP's median paired saving (−3638 tok) is <3% of median cell size and its sum is dominated by two tasks; whether LP's edge is P text, sampling luck, or cache warmth (rotation, not replication); other-model/thinking/unseen-task behaviour (C5's job); renderer effects (no search calls).

## Next step

Proceed to the C2 factorial (S66): L1S, LP, LR, LPR with contemporary A on the same seven tasks (35 cells, 1 repetition), computing (LPR−LR)−(LP−L1S) per task. Neither L1S nor LP shows a success regression vs A, so no trigger to skip directly to C3; S's regression is the frozen baseline's known property (keep S only as historical comparator if budget allows). If the LP−L1S text step does not reproduce, drop the text line and take the renderer result to C3; if LP's advantage reproduces only without the renderer, do not credit the text with a renderer effect. This wave spent $0.081188; a 35-cell factorial at similar cost is ≈$0.10, inside a fresh $0.60 cap if re-authorised (S67).

Raw per-cell JSON/JSONL and trajectories are in the `--out` directories
named in §Run configuration ($TMPDIR, not committed).
