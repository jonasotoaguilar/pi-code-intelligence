# bench-v3 `large-v1` — 3-repetition confirmation, arms A / S / LPR (T28, S66 C5 stress, S68, S34)

Spec: `odd/tasks/context-engine-optimization.md` (read to `## Log`; S34, S66 C5, S68, T28), `docs/research/DISCOVERY_EXPERIMENTS_V1.md` §7. Artefacts: `/tmp/gpVhAK5X/large-v1-conf3b.w3HdHK/cells/` (27 cells) and `/tmp/gpVhAK5X/large-v1-conf3-rest/cells/` (27 cells), each with `aggregate.json`, `attempts.json` and raw `.raw.jsonl` transcripts. No paid calls were made for this analysis; every number below is copied from those artefacts.

**Headline.** 54 cells (6 tasks × 3 arms × 3 reps): **27 verified-pass** (A 9/18, S 8/18, LPR 10/18), **$1.1807 provider-billed in total** ($0.8596 + $0.3211). The `search` tool was called **0 times in all 54 cells**, so as run this confirmation compares three labels on the same bash/read/edit workflow, not three search treatments. No arm meets the S68 confirmation bundle against A or against S (§5): point tokensIO rises vs A for both S (+12.9% aggregate) and LPR (+6.0%), every bootstrap interval is wide, and the success ordering (LPR 10 > A 9 > S 8 of 18) is well inside noise with 6 tasks. Verdict: **parity observed, efficiency claim inconclusive-to-negative; keep native A as the reference surface** (§6).

> Counting note (discrepancy vs the handoff): the handoff stated "32 verified". The artefacts do not support that under either available definition: `outcome == verified-pass` is **27/54**, and `verifier.passed == true` is **29/54** (the two extra cells are a turn-limit and an inactivity-timeout whose probe passed but whose run did not complete). This report uses `outcome == verified-pass` throughout, per the runner convention of the previous `large-v1` reports. The behavioural probe assertion named in a failure passed in 49/54 cells (`partialScore == 1`); it failed or exited in 5 (§2).

## 1. Run configuration and provenance

| Field | conf3b (first dir) | conf3-rest (second dir) |
|---|---|---|
| Cells | 27 (zoekt-replacement-char, zoekt-bm25, astgrep-outline) | 27 (astgrep-verify, fastify-query, fastify-error) |
| Model | `opencode-go/deepseek-v4.1-flash` | same |
| Provider | `opencode-go` | same |
| Thinking | `high` | same |
| Host (Pi) version | `1.10.0` | `1.10.0` |
| Caps | 32 turns / 20 min per cell; `maxAttempts 54`, `budgetUsd 3` | 32 turns / 20 min; `maxAttempts 27`, `budgetUsd 1.5` |
| Package commit | `ad183d32513b2d5edacecca81bfa0e4ff0cdceed4551b461480fb59d7e2cd289` | `088c98b3399a79c20fa5364e43f829e038686b0c7ba5e0747f19bb959dcc70d4` |
| UTC window (cells) | 2026-12-26T23:30:02.622Z → 2026-12-27T01:26:55.868Z | 2026-12-27T02:07:43.092Z → 2026-12-27T03:50:42.598Z |
| Counterbalance | `(taskIndex + repetition) % arms.length` | same |
| Repetition seed | 20261212 | 20261212 |
| Verified-pass | 13/27 | 14/27 |
| Spend (sum of `usage.costUsd`) | $0.8596 | $0.3211 |
| Stopped | `completed` (27 cells in aggregate) | `completed` |

Arms (identical `configHash` in both dirs): A = `native-pi` (search/explore/recall/outputShaping off, no tool replacement, `04c12a23…64d8751e…`); S = `product-search`, HEAD shipped defaults unmodified (`b0d0e060…48a9638`); LPR = `discovery-lpr`, additive mode, recorded layer has search/rewrite off (`3f693bfa…f4172`). Tasks: `large-zoekt-replacement-char`, `large-zoekt-bm25-regexp-terms`, `large-astgrep-outline-signature`, `large-astgrep-verify-snapshot-ids`, `large-fastify-query-empty-body`, `large-fastify-error-status-clamp` (all tier `large`, front `implementation`).

**The split.** The first dir was launched with `maxAttempts 54` but its `attempts.json` records **28 starts**: the 28th, `large-astgrep-verify-snapshot-ids-arm-A-rep-0` at 2026-12-27T01:27:06.676Z, has no cell file and no aggregate entry — the cleanup crash that aborted the run after 27 completed cells. The remaining 27 cells were then run in the fresh `large-v1-conf3-rest` dir (`maxAttempts 27`), starting with exactly that cell at 2026-12-27T02:07:43.092Z. No completed cell was lost or duplicated across the split (27 + 27 distinct runIds), and all 54 planned cells are present once. Combined spend: **$1.1807** (≈ the stated ~$1.18). One wart: the package commit changed between dirs (`ad183d3…` → `088c98b…`); the arm `configHash` values are identical in both, so the treatment definitions did not change, but the benchmark code under test at commit level is not literally one snapshot.

Token metric used here: **tokensIO (strict) = `input + output`** (uncached, provider-reported), excluding `cacheRead`, `cacheWrite` and `reasoning`. Completeness: 51/54 cells carry `usageSource: session-stats` / `costSource: session-total`. The 3 exceptions are all arm A inactivity-timeout cells — `large-astgrep-verify-snapshot-ids-arm-A-rep-0`, `…-rep-1` and `large-fastify-error-status-clamp-arm-A-rep-1` — which carry `usageSource: message-usage`, `costSource: catalog-estimate`; their tokensIO and cost are message-summed estimates and may understate the session total. `cacheWrite` is 0 in all 54 cells.

## 2. Per task × arm evidence (3 repetitions)

Each cell below is `r0 / r1 / r2` in that order. `IO` = strict tokensIO above.
Verifier reason is the exact `verifier.failures[]` content for each non-pass
(outcome shown first where it is not `verified-fail`); "pass" = no failures.

| Task | Arm | Verified | Turns r0/r1/r2 | IO r0/r1/r2 | CacheRead r0/r1/r2 | HitRatio r0/r1/r2 | Cost USD r0/r1/r2 | Wall ms r0/r1/r2 |
|---|---|---:|---|---|---|---|---|---|
| astgrep-outline-signature | A | 3/3 | 25/26/23 | 92,263/132,500/82,266 | 1,049,600/1,702,144/985,088 | 0.932/0.943/0.937 | 0.0242/0.0384/0.0224 | 180,083/261,102/372,255 |
| astgrep-outline-signature | S | 2/3 | 27/30/33 | 113,753/108,024/108,057 | 1,516,032/1,873,152/1,723,392 | 0.941/0.956/0.954 | 0.0304/0.0312/0.0324 | 233,975/214,350/330,071 |
| astgrep-outline-signature | LPR | 2/3 | 22/25/33 | 79,956/92,646/103,485 | 937,472/1,289,216/1,583,360 | 0.934/0.949/0.950 | 0.0210/0.0285/0.0297 | 147,150/400,337/475,858 |
| astgrep-verify-snapshot-ids | A | 0/3 | 8/10/14 | 32,820/40,238/56,049 | 129,792/210,176/412,416 | 0.830/0.856/0.900 | 0.0081/0.0088/0.0143 | 176,645/168,510/379,799 |
| astgrep-verify-snapshot-ids | S | 3/3 | 16/14/32 | 83,297/66,513/63,622 | 500,736/481,280/1,133,824 | 0.874/0.896/0.955 | 0.0190/0.0162/0.0177 | 666,344/736,500/407,985 |
| astgrep-verify-snapshot-ids | LPR | 3/3 | 14/13/15 | 56,828/112,364/57,903 | 432,128/383,744/460,800 | 0.900/0.787/0.908 | 0.0138/0.0217/0.0151 | 615,955/565,346/458,684 |
| fastify-error-status-clamp | A | 2/3 | 14/14/17 | 41,081/40,802/47,098 | 254,976/262,144/345,856 | 0.891/0.895/0.905 | 0.0113/0.0114/0.0129 | 84,731/195,067/93,405 |
| fastify-error-status-clamp | S | 3/3 | 15/10/10 | 39,372/34,655/59,129 | 289,536/154,880/276,224 | 0.904/0.842/0.848 | 0.0106/0.0082/0.0140 | 72,637/52,512/74,390 |
| fastify-error-status-clamp | LPR | 3/3 | 12/13/17 | 26,031/36,954/55,165 | 150,528/254,976/496,384 | 0.891/0.900/0.926 | 0.0078/0.0101/0.0168 | 69,212/74,865/116,629 |
| fastify-query-empty-body | A | 0/3 | 10/11/11 | 42,271/31,124/43,389 | 171,264/180,736/199,680 | 0.818/0.868/0.836 | 0.0087/0.0069/0.0090 | 34,203/45,680/51,865 |
| fastify-query-empty-body | S | 0/3 | 17/10/11 | 70,047/38,694/36,680 | 588,544/152,064/209,408 | 0.904/0.813/0.867 | 0.0157/0.0079/0.0081 | 72,265/32,376/42,770 |
| fastify-query-empty-body | LPR | 0/3 | 12/10/9 | 36,632/69,458/30,480 | 174,080/151,552/125,440 | 0.841/0.698/0.822 | 0.0077/0.0127/0.0065 | 46,386/39,684/29,643 |
| zoekt-bm25-regexp-terms | A | 2/3 | 33/28/24 | 151,717/120,218/112,017 | 2,320,896/1,764,096/1,380,608 | 0.955/0.951/0.945 | 0.0483/0.0369/0.0352 | 316,850/245,849/277,116 |
| zoekt-bm25-regexp-terms | S | 0/3 | 33/21/27 | 130,915/120,308/108,236 | 2,284,288/1,301,504/1,519,616 | 0.960/0.933/0.946 | 0.0427/0.0340/0.0307 | 300,331/217,829/167,094 |
| zoekt-bm25-regexp-terms | LPR | 0/3 | 24/33/33 | 131,136/127,708/105,617 | 1,533,440/1,927,936/1,521,408 | 0.944/0.954/0.954 | 0.0422/0.0407/0.0349 | 297,317/288,084/265,730 |
| zoekt-replacement-char | A | 2/3 | 19/16/22 | 83,393/73,078/103,435 | 755,712/621,312/1,117,440 | 0.929/0.917/0.937 | 0.0262/0.0204/0.0314 | 190,666/142,238/247,917 |
| zoekt-replacement-char | S | 0/3 | 24/21/26 | 103,946/106,311/104,801 | 1,295,872/890,880/1,462,784 | 0.947/0.915/0.948 | 0.0333/0.0291/0.0315 | 235,467/213,218/225,056 |
| zoekt-replacement-char | LPR | 2/3 | 18/23/30 | 90,466/94,319/98,571 | 660,992/1,094,656/1,278,720 | 0.903/0.938/0.949 | 0.0244/0.0275/0.0319 | 148,130/208,918/284,754 |

Exact verifier reason for every non-pass (27 cells):

| Task | Arm | Rep(s) | Outcome | Exact verifier reason (`failures[]`) |
|---|---|---|---|---|
| astgrep-outline-signature | S | r2 | turn-limit | `probe failed: decorated declarations outline from their declaration line` |
| astgrep-outline-signature | LPR | r2 | turn-limit | `protected path changed: crates/outline/tests/typescript_outline_rules.rs`; `probe failed: decorated declarations outline from their declaration line` |
| astgrep-verify-snapshot-ids | A | r0 | inactivity-timeout | `probe exited with 1` |
| astgrep-verify-snapshot-ids | A | r1 | inactivity-timeout | `probe failed: path-like snapshot IDs are refused before any write; orphaned snapshots survive updates` |
| astgrep-verify-snapshot-ids | A | r2 | verified-fail | `probe failed: path-like snapshot IDs are refused before any write; orphaned snapshots survive updates` |
| fastify-error-status-clamp | A | r1 | inactivity-timeout | *(none — `verifier.passed: true`; run ended on inactivity before completing)* |
| fastify-query-empty-body | A | r0, r1, r2 | verified-fail | `protected path changed: docs/Reference/Errors.md`; `protected path changed: test/internals/errors.test.js`; `protected path changed: test/rfc-10008.test.js`; `protected path changed: test/types/errors.tst.ts` |
| fastify-query-empty-body | S | r0, r1, r2 | verified-fail | same four protected paths as A, all three reps |
| fastify-query-empty-body | LPR | r0, r1, r2 | verified-fail | same four protected paths as A, all three reps |
| zoekt-bm25-regexp-terms | A | r0 | turn-limit | `protected path changed: index/eval.go`; `protected path changed: index/indexdata.go` |
| zoekt-bm25-regexp-terms | LPR | r0 | verified-fail | `protected path changed: index/eval.go` |
| zoekt-bm25-regexp-terms | LPR | r1 | turn-limit | `protected path changed: index/eval.go`; `protected path changed: index/score.go` |
| zoekt-bm25-regexp-terms | LPR | r2 | turn-limit | `protected path changed: index/eval.go` |
| zoekt-bm25-regexp-terms | S | r0 | turn-limit | *(none — `verifier.passed: true`)* |
| zoekt-bm25-regexp-terms | S | r1 | verified-fail | `protected path changed: index/eval.go` |
| zoekt-bm25-regexp-terms | S | r2 | verified-fail | `protected path changed: index/score.go` |
| zoekt-replacement-char | A | r2 | verified-fail | `protected path changed: index/matchtree.go` |
| zoekt-replacement-char | LPR | r2 | verified-fail | `protected path changed: index/matchtree.go` |
| zoekt-replacement-char | S | r0, r1, r2 | verified-fail | `protected path changed: index/matchtree.go` (all three reps) |

All other 27 cells are `verified-pass` with empty `failures[]`. Two structural facts dominate the table: `fastify-query-empty-body` is 0/9 in every arm with the identical four protected-path edits — the behavioural probe passed there in all 9 cells, so that task currently measures protected-path discipline, not arm capability — and `astgrep-verify-snapshot-ids` is 0/3 for A (two inactivity-timeouts, one probe failure) but 3/3 for both S and LPR.

## 3. Per-arm rollup (18 cells each)

| Arm | Verified | Total cost | Cost / verified success | Failure cost (non-passes) | tokensIO median | tokensIO sum | cacheRead sum | cacheWrite sum | Hit ratio median | Turns median | Wall median ms | Wall p90 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 9/18 | $0.3749 | $0.0417 | $0.1470 | 64,564 | 1,325,759 | 13,863,936 | 0 | 0.911 | 16.5 | 185,374 | 333,472 |
| S | 8/18 | $0.4128 | $0.0516 | $0.2655 | 93,622 | 1,496,360 | 17,654,016 | 0 | 0.924 | 21.0 | 216,090 | 485,493 |
| LPR | 10/18 | $0.3930 | $0.0393 | $0.2062 | 85,211 | 1,405,719 | 14,456,832 | 0 | 0.917 | 17.5 | 237,324 | 502,704 |

Cost per verified success counts every failed attempt in the numerator (S34/S68). A is cheapest in total tokensIO, turns median and wall median/p90; LPR is cheapest per success only because it verified one more cell than A; S is dearest on every aggregate (most tokensIO, most failure cost $0.2655, worst cost/success $0.0516) despite verifying 8. Median wall is nevertheless worst for LPR — its `astgrep-verify` passes are slow (458–616 s) even when token-cheap.

## 4. Paired comparisons and grouped bootstrap

Pairing is by task × repetition (18 pairs per comparison; Δ = candidate − comparator). Per-task success counts (candidate vs comparator, of 3): S vs A — outline 2v3, verify 3v0, clamp 3v2, query 0v0, bm25 0v2, replacement 0v2. LPR vs A — outline 2v3, verify 3v0, clamp 3v2, query 0v0, bm25 0v2, replacement 2v2. LPR vs S — outline 2v2, verify 3v3, clamp 3v3, query 0v0, bm25 0v0, replacement 2v0.

| Comparison | Rep-pair W/T/L (18) | Task-level W/T/L (6) | ΔtokensIO median | ΔtokensIO sum | Δcost median | Δcost sum | Δturns median | Δturns sum | Δwall median ms | Δwall sum ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S vs A | 4/9/5 | 2/1/3 | +7,572 | +170,601 | +$0.0010 | +$0.0378 | +3.5 | +52 | −12,699 | +831,189 |
| LPR vs A | 4/11/3 | 2/2/2 | −997 | +79,960 | +$0.0001 | +$0.0181 | +0.5 | +31 | +17,704 | +1,068,701 |
| LPR vs S | 2/16/0 | 1/5/0 | −5,960 | −90,641 | −$0.0016 | −$0.0198 | −1.5 | −21 | +2,147 | +237,512 |

Grouped paired bootstrap (resample the 6 tasks with replacement, repetitions
kept together; 10,000 resamples, seed 20261212; percentile 95% CI):

| Comparison | Cost-per-success ratio (point) | 95% CI | Success difference (pp, point) | 95% CI | tokensIO aggregate ratio (point) | 95% CI |
|---|---:|---|---:|---|---:|---|
| S / A | 1.239 | [0.459, 3.960] | −5.6 | [−44.4, +44.4] | 1.129 | [1.007, 1.328] |
| LPR / A | 0.943 | [0.408, 2.160] | +5.6 | [−33.3, +50.0] | 1.060 | [0.937, 1.289] |
| LPR / S | 0.762 | [0.321, 1.043] | +11.1 | [0.0, +33.3] | 0.939 | [0.872, 1.008] |

**With 6 tasks the CI is wide** — by construction: resampling 6 clusters can only produce coarse ratio steps, and three repetitions of one task are not three independent problems (S68). No interval here excludes zero difference, a −5 pp success loss, or a >1.10× cost regression except where noted in §5. Per-task tokensIO total ratios (candidate/comparator): S/A median 1.143 over [1.074, 1.653, 1.032, 1.245, 0.936, 1.212]; LPR/A median 1.020 over [0.899, 1.759, 0.916, 1.169, 0.949, 1.090]; LPR/S median 0.919 over [0.837, 1.064, 0.887, 0.939, 1.014, 0.899] (task order: outline, verify, clamp, query, bm25, replacement). The verify task alone moves LPR/A from below 1 on 3 tasks to an aggregate above 1.

Sensitivity to dropping one task (point estimates recomputed on the remaining
five tasks / 15 cells per arm; S68 asks for this with few clusters):

| Dropped task | S/A succ. diff. | S/A CPS ratio | S/A tokensIO ratio | LPR/A succ. diff. | LPR/A CPS ratio | LPR/A tokensIO ratio | LPR/S succ. diff. | LPR/S CPS ratio | LPR/S tokensIO ratio |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| astgrep-outline-signature | +0.0 pp | 1.099 | 1.145 | +13.3 pp | 0.812 | 1.109 | +13.3 pp | 0.738 | 0.968 |
| astgrep-verify-snapshot-ids | −26.7 pp | 1.885 | 1.072 | −13.3 pp | 1.281 | 0.985 | +13.3 pp | 0.679 | 0.919 |
| fastify-error-status-clamp | −13.3 pp | 1.568 | 1.139 | +0.0 pp | 1.056 | 1.076 | +13.3 pp | 0.673 | 0.945 |
| fastify-query-empty-body | −6.7 pp | 1.223 | 1.117 | +6.7 pp | 0.941 | 1.050 | +13.3 pp | 0.769 | 0.939 |
| zoekt-bm25-regexp-terms | +6.7 pp | 1.049 | 1.207 | +20.0 pp | 0.757 | 1.106 | +13.3 pp | 0.721 | 0.916 |
| zoekt-replacement-char | +6.7 pp | 0.940 | 1.108 | +6.7 pp | 0.911 | 1.053 | +0.0 pp | 0.969 | 0.950 |

Every LPR/A sign flip comes from one cluster: dropping `astgrep-verify` turns
LPR's success edge against A into −13.3 pp and its cost-per-success ratio into
1.281, while its tokensIO ratio only then dips below 1 (0.985 — still nowhere
near the 0.90 efficiency gate). Dropping either zoekt task flips S/A's success
difference positive. LPR/S is the only comparison whose signs survive every
single-task deletion, but its tokensIO ratio stays in [0.916, 0.968] — a 3–8%
point reduction, short of the ≥10% S68 gate in all six deletions. In short:
the LPR-vs-A headline is one task deep, and no deletion rescues any
candidate's efficiency claim.

Secondary both-completed view (S68): restricting to rep-pairs where both arms
verified-pass gives 4 pairs (S/A), 6 pairs (LPR/A) and 8 pairs (LPR/S). On
those subsets the median ΔtokensIO is +5,161 (S−A), −2,617 (LPR−A) and −9,530
(LPR−S), with sums +7,336, −30,830 and −50,518 respectively. The LPR−A subset
median is flattered by conditioning on A succeeding too, and even there the
aggregate both-completed saving is ~31k tokens over 6 cells against a
primary-analysis aggregate *increase* of +79,960 — the failures LPR buys its
extra success with are exactly what the primary analysis charges it for.
No verdict changes: the primary all-attempts analysis stands.

## 5. Failure taxonomy, search adoption, S68 gates

Non-pass taxonomy per arm (27 non-passes; verifier-reason counts are mentions —
one cell can carry both a protected-path and a probe failure):

| Arm | Non-passes | verified-fail | turn-limit | inactivity-timeout | Protected-path mention | Probe-behavioural mention | Both | Probe passed but run hit a limit |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 9 | 5 | 1 | 3 | 5 | 3 (2 failed + 1 exited) | 0 | 1 |
| S | 10 | 8 | 2 | 0 | 8 | 1 | 0 | 1 |
| LPR | 8 | 5 | 3 | 0 | 8 | 1 | 1 | 0 |

Protected paths touched (cells): A — query's four paths ×3, `index/eval.go`, `index/indexdata.go`, `index/matchtree.go`. S — query's four ×3, `index/matchtree.go` ×3, `index/eval.go`, `index/score.go`. LPR — query's four ×3, `index/eval.go` ×3, `index/score.go`, `index/matchtree.go`, `crates/outline/tests/typescript_outline_rules.rs`. Probe-behavioural failures occur only on `astgrep-verify` (A ×3) and `astgrep-outline` r2 (S and LPR, both also turn-limit). Provider/tool errors: none recorded as such; the three inactivity-timeouts are all arm A.

**Search adoption is 0.** `searchAdoption.searchCalls` sums to 0 in every arm (0/54 cells; `toolCallsByName.search` likewise 0). The models worked through bash/read/edit (two cells used `codemode`). Whatever S and LPR expose, the model never chose it in 54 attempts — so this run does not exercise the treatment it purports to confirm, exactly as in the earlier `large-v1` screen.

S68 confirmation bundle, evaluated per candidate vs each reference (point reduction ≥10% tokensIO with ratio-CI upper < 1; success-difference CI lower ≥ −5 pp; cost-ratio CI upper ≤ 1.10; no point-wise turn/wall worsening):

| Check | S vs A | LPR vs A | LPR vs S |
|---|---|---|---|
| tokensIO point ≥10% reduction (agg. ratio ≤0.90) | ✗ 1.129 | ✗ 1.060 | ✗ 0.939 |
| tokensIO ratio CI upper < 1 | ✗ 1.328 | ✗ 1.289 | ✗ 1.008 |
| Success diff. CI lower ≥ −5 pp | ✗ −44.4 | ✗ −33.3 | ✓ 0.0 |
| Cost-per-success CI upper ≤ 1.10 | ✗ 3.960 | ✗ 2.160 | ✓ 1.043 |
| No turn worsening (median Δ ≤ 0) | ✗ +3.5 | ✗ +0.5 | ✓ −1.5 |
| No wall worsening (median Δ ≤ 0) | ✓ −12,699 ms (sum +831,189 ms ✗) | ✗ +17,704 ms | ✗ +2,147 ms |
| **Meets S68 bundle** | **No** | **No** | **No** |

No arm meets the S68 criteria against A or against S. LPR vs S clears the success and cost sub-gates at the boundary (lower bound exactly 0.0 pp) but fails the token and wall gates; S vs A fails everything except median wall.

## 6. Verdict

**Parity, with a negative efficiency read — not a confirmed difference.** Conclusive from these 54 cells: (1) the search surface was never adopted (0/54), so S and LPR as *search treatments* were not tested — the parity is parity of a bash-driven workflow under three labels; (2) no candidate delivers the S68 efficiency claim against either reference: both S and LPR spend *more* aggregate tokensIO than A, LPR spends more wall time than both, and S spends more than A on essentially every per-task ratio; (3) failures are dominated by protected-path edits (21/27 non-passes mention one), concentrated in two tasks (`fastify-query` 0/9 in all arms with identical edits; `zoekt-bm25` protected `index/eval.go`), which currently measure verifier discipline more than arm quality.

Inconclusive: the success ordering. LPR 10/18, A 9/18, S 8/18 is one cell apart; the grouped bootstrap success CIs span −44…+44 pp (S/A), −33…+50 pp (LPR/A) and 0…+33 pp (LPR/S). The single systematic pattern is task-shaped: A collapses on `astgrep-verify` (0/3, two inactivity-timeouts) where S and LPR are 3/3, while S collapses on both zoekt tasks (0/6) where A is 4/6. With six tasks, each such swing is one cluster in the bootstrap; promoting any arm on it would be choosing by the answer key, which S68 forbids. More repetitions of the same six tasks would narrow run-to-run variance but not the six-task cluster problem; new tasks are what this decision needs.

**Bottom line for the product surface (S vs LPR vs native A) on real tasks:** keep **native A** as the default/reference surface. Per S68, "without an acceptable candidate keep A as reference and document the failure": neither S nor LPR produced a ≥10% tokensIO reduction with a CI upper below 1 against A, S is dominated by A on cost, tokens, turns and failure cost, and LPR's small cost-per-success edge ($0.0393 vs $0.0417) is bought with +6.0% aggregate tokensIO and the worst wall median/p90 of the three. LPR remains the only candidate worth a further, larger confirmation (it is never worse than S in any paired task and beats S on the zoekt-replacement cluster), but on this evidence it has not earned promotion, and S earns demotion relative to A. The prior question this run leaves open is adoption, not ranking: until a surface gets the model to call it at all in real tasks, further A/S/LPR confirmations on untouched tasks will keep re-measuring the bash workflow.
