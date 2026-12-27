# Bench v3 — GXP cycle 3: workflow + tooling (screening, n=1)

Spec: `odd/tasks/context-engine-optimization.md` T36 / S80; design
`docs/research/PI_GREP_EXPERIMENTS_V1.md` §§9–10 (cycle 3 = full trajectories).

## Provenance

- Workflow (4 tasks) + tooling (3 tasks) × arms A, GR0, GR1, GR2, GR3, GR3N, GR4, GR4N × 1 rep = 56 cells. **56/56 verified-pass**, $0.1337 total (workflow $0.1070 + tooling $0.0267).
- Model: opencode-go/deepseek-v4.1-flash, thinking high. Host Pi 1.10.0. Package commit `8359324164b1071f7d4d147899262353e33d21b1f8e8d9794f456fc60005e302`. Seed 20261212.
- Sources: `/tmp/gpVhAK5X/gxp-cycle3/{workflow,tooling}/{aggregate.json,report.json,attempts.json,cells/}` (cell JSON + raw JSONL transcripts). No paid calls for this report; figures recomputed from those files.
- `tokensIO = input + output` (excludes cacheRead/cacheWrite/reasoning). `cacheHitRatio = cacheRead/(cacheRead+input+cacheWrite)` on sums. Wall = `wallTimeMs`.
- Structural usage ratio = direct grep calls with structural field (`mode`∈{definition,callers,tests,impact} or non-empty `relations`) **and** valid exact identifier (`^[A-Za-z_$][A-Za-z0-9_$]*$`) ÷ all direct grep calls (raw `tool_execution_start`; CodeMode bodies also scanned — no inner grep calls).

## Caveats governing every reading

1. **n=1 per (task, arm): screening only.** No CI/significance/promotion claim is possible; S80's 95%-CI criterion needs confirmation reps.
2. **Zero structural adoption:** 0 `mode`/`relations` calls and only 11 direct grep calls in 56 cells. GR3/GR4 deltas therefore cannot be effects of the structural contract being exercised — at most surface/trajectory variance.
3. **GR2 always skips `no_snapshot` on this host** (no hot snapshot): GR2 ≈ GR0 by construction; its deltas are not an enrichment effect.
4. Each GR transcript has one non-fatal `extension_error` (grep-v1 catalog-order assertion) pre-prompt; all cells still verified. Instrumentation noise to fix before confirmation.
5. `cacheWrite` = 0 in every cell, so its medians/sums are 0 throughout.
6. Paired tables in §2 describe these exact single-repetition trajectories, not an estimated population effect.

## 1. Per-arm results

### 1a. Workflow (4 tasks/arm, all verified)

| Arm | ver | tokIO med | tokIO sum | cacheRead med | cacheRead sum | cacheWrite sum | cacheHit | cost $ sum | turns med | wall med s | grep | structural | backendCalls* |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 4/4 | 15,172 | 64,891 | 44,032 | 213,248 | 0 | 0.788 | 0.013685 | 5.5 | 15.5 | 0 | — | 0 |
| GR0 | 4/4 | 13,450 | 72,888 | 33,536 | 131,584 | 0 | 0.663 | 0.014031 | 5.5 | 17.2 | 0 | — | 0 |
| GR1 | 4/4 | 17,732 | 70,088 | 34,304 | 216,576 | 0 | 0.776 | 0.014533 | 6.0 | 17.6 | 1 | 0/1 | 0 |
| GR2 | 4/4 | 12,810 | 74,575 | 52,608 | 389,376 | 0 | 0.863 | 0.018002 | 7.0 | 21.0 | 3 | 0/3 | 0 |
| GR3 | 4/4 | 9,520 | 40,504 | 29,824 | 124,416 | 0 | 0.783 | 0.009165 | 5.5 | 15.0 | 0 | — | 0 |
| GR3N | 4/4 | 12,949 | 47,053 | 49,664 | 199,936 | 0 | 0.832 | 0.010680 | 6.5 | 20.2 | 3 | 0/3 | 0 |
| GR4 | 4/4 | 15,688 | 61,293 | 62,208 | 240,640 | 0 | 0.815 | 0.012996 | 6.5 | 18.3 | 1 | 0/1 | 0 |
| GR4N | 4/4 | 15,111 | 66,138 | 44,672 | 196,864 | 0 | 0.771 | 0.013889 | 6.0 | 16.0 | 1 | 0/1 | 0 |

Input/output sums: A 57,531/7,360; GR0 66,882/6,006; GR1 62,599/7,489; GR2 62,025/12,550; GR3 34,467/6,037; GR3N 40,338/6,715; GR4 54,449/6,844; GR4N 58,633/7,505.

### 1b. Tooling (3 tasks/arm, all verified)

| Arm | ver | tokIO med | tokIO sum | cacheRead med | cacheRead sum | cacheWrite sum | cacheHit | cost $ sum | turns med | wall med s | grep | structural | backendCalls* |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 3/3 | 3,706 | 12,443 | 10,240 | 36,096 | 0 | 0.759 | 0.002422 | 3 | 7.4 | 0 | — | 0 |
| GR0 | 3/3 | 6,668 | 20,042 | 14,848 | 52,736 | 0 | 0.741 | 0.003885 | 4 | 9.3 | 0 | — | 0 |
| GR1 | 3/3 | 5,487 | 16,768 | 12,544 | 37,632 | 0 | 0.709 | 0.003208 | 4 | 8.4 | 1 | 0/1 | 0 |
| GR2 | 3/3 | 4,984 | 15,246 | 11,776 | 43,776 | 0 | 0.759 | 0.003023 | 4 | 7.4 | 0 | — | 0 |
| GR3 | 3/3 | 4,763 | 15,513 | 13,568 | 38,144 | 0 | 0.727 | 0.002971 | 4 | 8.3 | 0 | — | 0 |
| GR3N | 3/3 | 5,284 | 15,576 | 16,896 | 47,872 | 0 | 0.773 | 0.003158 | 4 | 8.8 | 1 | 0/1 | 0 |
| GR4 | 3/3 | 6,321 | 20,544 | 15,616 | 52,736 | 0 | 0.738 | 0.004058 | 4 | 9.2 | 0 | — | 0 |
| GR4N | 3/3 | 6,130 | 20,386 | 14,080 | 53,248 | 0 | 0.740 | 0.003967 | 4 | 9.8 | 0 | — | 0 |

Input/output sums: A 11,449/994; GR0 18,442/1,600; GR1 15,479/1,289; GR2 13,901/1,345; GR3 14,337/1,176; GR3N 14,070/1,506; GR4 18,726/1,818; GR4N 18,721/1,665.

\* Counted delegation (`metrics.backendCalls`, name-derived): **GR0 = 0, GR2 = 0 in both suites**, despite GR2's 3 workflow grep calls. Raw grep counts above are the observed delegation (GR0: 0/0; GR2: 3/0, all plain text to the native backend, none enriched) — confirming GXP §1, the name-derived counter cannot prove CIE delegation.

## 2. Paired per-task deltas (n=1, screening only)

W/T/L = wins/ties/losses for candidate (lower better). Δmed = median per-task delta; Δsum = sum of deltas (% vs base sum).

### 2a. Workflow vs A (tokensIO sum 64,891; cost $0.013685)

| Arm | tok W/T/L | tok Δmed | tok Δsum (%) | cost Δmed $ | cost Δsum $ (%) | turns Δmed/Δsum | wall Δmed/Δsum s |
|---|---|---|---|---|---|---|---|
| GR0 | 2/0/2 | +2,256 | +7,997 (+12.3%) | +0.000300 | +0.000345 (+2.5%) | −0.5/−3 | −2.1/−8.5 |
| GR1 | 2/0/2 | −419 | +5,197 (+8.0%) | +0.000300 | +0.000848 (+6.2%) | 0/+1 | +1.7/+4.9 |
| GR2 | 2/0/2 | −1,202 | +9,684 (+14.9%) | −0.000200 | +0.004316 (+31.5%) | 0/+6 | −1.4/+35.5 |
| GR3 | 3/0/1 | −4,440 | −24,387 (−37.6%) | −0.001200 | −0.004520 (−33.0%) | 0/−3 | −1.2/−12.6 |
| GR3N | 3/0/1 | −4,854 | −17,838 (−27.5%) | −0.001000 | −0.003006 (−22.0%) | −0.5/+2 | −0.6/+1.6 |
| GR4 | 2/0/2 | −1,206 | −3,598 (−5.5%) | −0.000200 | −0.000690 (−5.0%) | 0/+1 | +0.3/+4.7 |
| GR4N | 1/0/3 | +626 | +1,247 (+1.9%) | +0.000100 | +0.000203 (+1.5%) | 0/−1 | −0.8/−1.1 |

### 2b. Workflow vs GR0 (tokensIO sum 72,888; cost $0.014031)

| Arm | tok W/T/L | tok Δmed | tok Δsum (%) | cost Δmed $ | cost Δsum $ (%) | turns Δmed/Δsum | wall Δmed/Δsum s |
|---|---|---|---|---|---|---|---|
| GR1 | 1/0/3 | +2,814 | −2,800 (−3.8%) | +0.000700 | +0.000502 (+3.6%) | +0.5/+4 | +3.9/+13.4 |
| GR2 | 2/0/2 | +1,483 | +1,687 (+2.3%) | +0.000600 | +0.003971 (+28.3%) | +1/+9 | +3.0/+44.0 |
| GR3 | 2/0/2 | −2,676 | −32,384 (−44.4%) | −0.000600 | −0.004865 (−34.7%) | 0/0 | −2.9/−4.1 |
| GR3N | 3/0/1 | −3,926 | −25,835 (−35.4%) | −0.000600 | −0.003351 (−23.9%) | +0.5/+5 | +2.0/+10.1 |
| GR4 | 3/0/1 | −3,462 | −11,595 (−15.9%) | −0.000600 | −0.001035 (−7.4%) | +1/+4 | +4.1/+13.2 |
| GR4N | 2/0/2 | −1,363 | −6,750 (−9.3%) | 0.000000 | −0.000142 (−1.0%) | +0.5/+2 | +0.9/+7.4 |

### 2c. Tooling vs A (tokensIO sum 12,443; cost $0.002422)

| Arm | tok W/T/L | tok Δmed | tok Δsum (%) | cost Δmed $ | cost Δsum $ (%) | turns Δmed/Δsum | wall Δmed/Δsum s |
|---|---|---|---|---|---|---|---|
| GR0 | 0/0/3 | +2,129 | +7,599 (+61.1%) | +0.000400 | +0.001462 (+60.4%) | +1/+3 | +1.4/+5.4 |
| GR1 | 0/0/3 | +1,998 | +4,325 (+34.8%) | +0.000400 | +0.000786 (+32.5%) | 0/+1 | 0.0/+0.5 |
| GR2 | 0/0/3 | +875 | +2,803 (+22.5%) | +0.000200 | +0.000601 (+24.8%) | +1/+2 | +0.6/+1.4 |
| GR3 | 0/0/3 | +1,057 | +3,070 (+24.7%) | +0.000200 | +0.000549 (+22.7%) | 0/+1 | +0.3/+0.6 |
| GR3N | 0/0/3 | +684 | +3,133 (+25.2%) | +0.000200 | +0.000736 (+30.4%) | +1/+2 | +1.4/+3.7 |
| GR4 | 0/0/3 | +1,057 | +8,101 (+65.1%) | +0.000200 | +0.001636 (+67.5%) | +1/+3 | +0.2/+4.0 |
| GR4N | 0/0/3 | +882 | +7,943 (+63.8%) | +0.000200 | +0.001545 (+63.8%) | +1/+4 | +1.9/+5.3 |

### 2d. Tooling vs GR0 (tokensIO sum 20,042; cost $0.003885)

| Arm | tok W/T/L | tok Δmed | tok Δsum (%) | cost Δmed $ | cost Δsum $ (%) | turns Δmed/Δsum | wall Δmed/Δsum s |
|---|---|---|---|---|---|---|---|
| GR1 | 3/0/0 | −1,223 | −3,274 (−16.3%) | −0.000200 | −0.000676 (−17.4%) | 0/−2 | +0.1/−4.9 |
| GR2 | 3/0/0 | −987 | −4,796 (−23.9%) | −0.000100 | −0.000861 (−22.2%) | 0/−1 | −0.8/−4.0 |
| GR3 | 3/0/0 | −1,533 | −4,529 (−22.6%) | −0.000200 | −0.000914 (−23.5%) | 0/−2 | +0.1/−4.8 |
| GR3N | 3/0/0 | −1,445 | −4,466 (−22.3%) | −0.000200 | −0.000727 (−18.7%) | 0/−1 | −1.1/−1.7 |
| GR4 | 2/0/1 | −347 | +502 (+2.5%) | 0.000000 | +0.000173 (+4.5%) | 0/0 | −0.2/−1.4 |
| GR4N | 2/0/1 | −538 | +344 (+1.7%) | 0.000000 | +0.000082 (+2.1%) | +1/+1 | −0.5/−0.1 |

Tooling pattern: every wrapper arm loses to A on all 3 tasks (0/0/3) — a wrapper/surface/trajectory effect on short tasks, not a structural one (structural calls: 0).

## 3. GXP-specific readings

- **GR0 vs A (wrapping cost?):** Workflow mixed (+12.3% tokens sum, 2W/2L; cost +2.5%; turns −3; wall −8.5s; hono task dominates). Tooling uniformly worse (+61.1% tokens, +60.4% cost, +3 turns, +5.4s, 0W/3L). But GR0 made 0 grep calls on both suites, so this cannot be grep-path cost — it is catalog/prompt-surface change plus variance. Screening signal only: wrapping is not demonstrably free here.
- **GR1 vs GR0 (existing enriched grep?):** Workflow tokens −3.8% sum but 1W/3L (median +2,814), cost +3.6%, turns +4, wall +13.4s — hurts on medians. Tooling helps (−16.3%, 3W; cost −17.4%). One grep call per suite; inconsistent at n=1, no reproducible benefit.
- **GR2 vs GR0:** GR2 always skips `no_snapshot` on this host, so treat GR2 ≈ GR0 — no hot-index enrichment exists to evaluate. Deltas read as variance around GR0 (workflow +2.3% tokens but +28.3% cost/+9 turns/+44.0s from one hono cell; tooling −23.9%). Its 3 grep results have no enrichment trailer (§4).
- **GR3/GR4 vs GR0 (explicit contract):** Point estimates favor GR3/GR4 in workflow (−44.4%/−15.9% tokens) and GR3 in tooling (−22.6%), with **0 structural calls** (GR3: 0 grep; GR4: 1 plain grep). The `mode`/`relations` contract effect is therefore **unmeasured** — adoption, not efficacy, is the blocker (the GXP §10 "correct in replay, never chosen" case).
- **GR3N vs GR3 / GR4N vs GR4 (neutral guidance):** Workflow worse with guide (tokens +6,549/+4,845 sums, 1W/3L each; GR3N turns +5, wall +14.2s vs GR3). Tooling ≈ neutral (+63/−158 sums). Structural calls stay 0 in both N arms. The neutral line neither unlocks the fields nor reliably helps tokens; mildly negative in workflow.

## 4. Intervention check (raw transcripts)

All 56 raw transcripts searched (tool executions, assistant toolCall args, CodeMode bodies) for a grep call with `mode`∈kinds or non-empty `relations` and a valid exact identifier: **0 found. No rendered relation header lines and no delivered structural byte counts exist to quote; in no cell did a structural call produce the needed evidence in fewer rounds than the text path, because the fields were never invoked.**

All 11 direct grep calls actually made (delivered text bytes from `tool_execution_end`):

| Cell | Arm | Pattern (path) | Bytes | Trailer |
|---|---|---|---|---|
| workflow autotest-tdd-refactor-normal | GR1 | `formatCents` | 1,358 | yes (below) |
| workflow autotest-tdd-refactor-normal | GR2 | `formatCents` (.) | 1,097 | none |
| workflow autotest-tdd-refactor-normal | GR2 | `formatCents` (.) | 16 | none ("No matches found") |
| workflow autotest-tdd-refactor-normal | GR2 | `formatMoney` (.) | 1,097 | none |
| workflow autotest-tdd-refactor-normal | GR4 | `formatCents` (.) | 1,097 | none (plain text) |
| workflow autotest-tdd-refactor-normal | GR4N | `formatCents` literal | 1,097 | none (plain text) |
| workflow repo-express-impl-timeout | GR3N | `timeout` (lib/response.js, ctx5) | 16 | none ("No matches found") |
| workflow repo-express-impl-timeout | GR3N | `timeout\|set\(\|defaultConfiguration` (lib/application.js, ctx5) | 5,705 | none |
| workflow repo-express-impl-timeout | GR3N | `^res\.\|^exports\.\|module\.exports` | 1,281 | none |
| tooling tooling-read-large | GR1 | `computeInvoiceTotal\|^}` (src/ledger.ts) | 828 | skipped note |
| tooling tooling-rewrite-bulk | GR3N | `legacyFee` (src, limit 200) | 2,656 | none |

\Only rendered structural header in the cycle — GR1 automatic trailer, workflow autotest-tdd-refactor-normal, inside its 1,358 delivered bytes (1,099 text + 259 trailer):

```text
[Structural context — delimited: definition, callers and tests per matched symbol]
Symbol: formatCents
  definition: src/money.mjs:7-9
  caller: src/discount.mjs:13-13
  caller: src/catalog.mjs:17-17
  test: tests/money.test.mjs:3-3
[End structural context]
```

Its text portion already showed `src/money.mjs:7: export function formatCents` and every caller/test line (same lines as GR2/GR4 plain results), so the trailer re-stated delivered evidence and did not shorten rounds (GR1 cell 4 turns, same as text-only siblings). The other GR1 call ended: `[grep enrichment skipped: the pattern is not one identifier; use `explore` for the definition, callers and tests of one symbol]`.

## 5. Verdict vs pre-set criteria (S80 / GXP §10)

Promotion requires ALL: (i) ≥10% point tokensIO saving with 95% CI upper bound of ratio <1; (ii) success-diff lower bound ≥ −5pp; (iii) cost-per-success upper ≤1.10×; (iv) no turns/wall-p50 increase; no integrity/evidence loss.

| Criterion | Workflow GR3 | Tooling GR3 | Verdict |
|---|---|---|---|
| Success non-inferior | 4/4 vs A 4/4 | 3/3 vs A 3/3 | point OK; bound not estimable at n=1 |
| tokensIO ≥10% + CI<1 | −37.6% vs A (40,504 vs 64,891); −44.4% vs GR0 | **+24.7% vs A**; −22.6% vs GR0 | **FAIL** (tooling reverses; no CI) |
| Cost ratio ≤1.10 | 0.67 vs A | 1.23 vs A | **FAIL** in tooling vs A |
| Turns/wall p50 | med 5.5=5.5; 15.0s<15.5s | med 4>3; 8.3s>7.4s | **FAIL** in tooling (point) |
| Integrity/evidence | none lost (56/56) | none lost | OK at screening level |

**Decision: no promotion, no default change.** Workflow GR3's point estimate (tokensIO sum 40.5k vs A 64.9k, −38%) is arithmetically real but evidentially empty for the structural contract: GR3 made zero grep and zero structural calls there, tooling goes the other way on every task, and n=1 admits no CI. Cycle 3's finding is the adoption failure: offered the fields, the model explores via Bash/text anyway, with or without neutral guidance.

## 6. Next step

1. **Cycle 3 on large-v1/arch** — larger, relation-heavy tasks where definition+callers+tests beats a text scan. Adoption is the gate: if structural usage is still ~0, stop and fix authoring/guidance before spending confirmation budget.
2. Fix host/instrument defects first: catalog-order `extension_error` in every GR transcript; GR2's permanent `no_snapshot` (else GR2 stays uninterpretable ≈ GR0).
3. Only with replicated non-zero structural adoption, run confirmation (S80 cycle 5): A vs one frozen finalist, unseen full repos, 3–5 reps — where the CI criteria above can be evaluated. GR3/GR4 stay experimental; product defaults unchanged.

Additions: none (report only, no code changed).
