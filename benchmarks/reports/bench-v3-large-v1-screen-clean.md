# bench-v3 `large-v1` screen — clean re-run with fixed verifier (T27/T28, S66 C5 stress, S68, S33, S34)

Spec: `odd/tasks/context-engine-optimization.md` (read to `## Log`; T27, T28, S66 C5 stress, S68, S33, S34), pre-fix screen `bench-v3-large-v1-screen.md` (§7 addendum: root `target/`, `dist/`, `.cache/` build-output exemption in `benchmarks/agents/verify.ts`), clean run artefacts in `/tmp/gpVhAK5X/large-v1-screen3.w3HdHK/` (`cells/`, `aggregate.json`, `report.json`, `attempts.json`, raw `.raw.jsonl` transcripts). No paid calls were made for this analysis; every number below is copied from those artefacts.

**Headline.** The clean re-run (18 cells, fixed verifier): **11 verified-pass, 7 not verified, $0.3839 provider-billed** (mean $0.0213/cell, max $0.0411/cell). Arms: **A 4/6, S 3/6, LPR 4/6**. Behaviour was achieved in 17/18 cells (one behavioural probe failure, verify/S); protected-path failures remain in 6/7 non-passes, but no longer from cargo `target/` artefacts. Search was called **0 times in every arm (0/18 cells)**, so as run this screen again does not deliver the S/LPR treatment: it compares three labels on the same bash-driven workflow (§4). At n=1 per cell there is no variance estimate and no arm can be promoted under S68; against the pre-set margins S fails every computable gate and LPR meets the success/cost gates at point level but not the ≥10% token-reduction gate (§6). This is a **screening result — no promotion**.

Run conditions (from `aggregate.json`): model `opencode-go/deepseek-v4.1-flash`, thinking `high`, caps 32 turns / 20 min wall per cell, repetition 0, `stopped: completed`, budget $1.20 / 18 attempts (not binding), package commit `c48a9f0`. Arms per manifest: A = `native-pi` (search/explore/recall/outputShaping off, no tool replacement); S = HEAD shipped defaults ("product-search", unmodified); LPR = `discovery-lpr` (additive mode, no tool replacement; recorded config layer has search/rewrite off). Only the first cell (replacement-char/A) is recorded `warmCache: false`; the other 17 are warm.

## 1. Per task × arm evidence

Input/output below are uncached provider-reported tokens; `IO` = input+output. Cache-write is 0 in all 18 cells. Pre-mutation tokens are pre-mutation input+output (the artefact's `preMutation.usage.total` additionally includes cacheRead). The verifier is the fixed one: root-level `target/`, `dist/` and `.cache/` build output no longer fails the protected check (screen §7). Probe test 1 (`at least one editable file changed`) passed in **all 18 cells**, so every cell changed at least one editable file — no cell failed for leaving the editable set untouched.

| Task | Arm | Outcome | Turns | IO tokens (in+out) | CacheRead | Hit ratio | Cost USD | Wall ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| astgrep-outline-signature | A | verified-pass | 31 | 109,523 (91,537+17,986) | 1,740,544 | 0.950 | 0.0297 | 191,269 |
| astgrep-outline-signature | S | verified-pass | 31 | 112,235 (85,458+26,777) | 1,768,960 | 0.954 | 0.0342 | 255,497 |
| astgrep-outline-signature | LPR | verified-fail | 18 | 74,290 (66,873+7,417) | 722,944 | 0.915 | 0.0166 | 112,964 |
| astgrep-verify-snapshot-ids | A | verified-pass | 14 | 52,535 (41,935+10,600) | 424,960 | 0.910 | 0.0139 | 191,201 |
| astgrep-verify-snapshot-ids | S | verified-fail | 16 | 63,888 (53,691+10,197) | 539,136 | 0.909 | 0.0158 | 168,022 |
| astgrep-verify-snapshot-ids | LPR | verified-pass | 19 | 86,175 (77,468+8,707) | 802,816 | 0.912 | 0.0193 | 188,790 |
| fastify-error-status-clamp | A | verified-pass | 18 | 53,776 (43,247+10,529) | 517,632 | 0.923 | 0.0144 | 89,466 |
| fastify-error-status-clamp | S | verified-pass | 10 | 44,476 (37,380+7,096) | 188,416 | 0.834 | 0.0104 | 66,265 |
| fastify-error-status-clamp | LPR | verified-pass | 8 | 56,145 (48,270+7,875) | 105,984 | 0.687 | 0.0123 | 55,973 |
| fastify-query-empty-body | A | verified-fail | 9 | 39,111 (35,815+3,296) | 143,104 | 0.800 | 0.0078 | 27,492 |
| fastify-query-empty-body | S | verified-fail | 11 | 55,278 (50,304+4,974) | 309,504 | 0.860 | 0.0115 | 37,306 |
| fastify-query-empty-body | LPR | verified-fail | 13 | 49,889 (45,695+4,194) | 249,344 | 0.845 | 0.0101 | 57,099 |
| zoekt-bm25-regexp-terms | A | verified-fail | 30 | 122,554 (94,134+28,420) | 1,883,136 | 0.952 | 0.0368 | 244,574 |
| zoekt-bm25-regexp-terms | S | turn-limit | 33 | 133,775 (100,241+33,534) | 1,993,728 | 0.952 | 0.0411 | 252,225 |
| zoekt-bm25-regexp-terms | LPR | verified-pass | 27 | 115,030 (84,056+30,974) | 1,653,760 | 0.952 | 0.0362 | 241,560 |
| zoekt-replacement-char | A | verified-pass | 21 | 92,261 (78,636+13,625) | 910,592 | 0.921 | 0.0227 | 132,672 |
| zoekt-replacement-char | S | verified-pass | 15 | 99,841 (78,266+21,575) | 683,520 | 0.897 | 0.0267 | 180,638 |
| zoekt-replacement-char | LPR | verified-pass | 16 | 82,876 (61,251+21,625) | 732,672 | 0.923 | 0.0244 | 161,562 |

| Task | Arm | Search calls (adoption) | Pre-mutation calls | Pre-mutation IO tokens | Test cmds after edit (total: full/filtered/unknown) | Verifier's exact reason (`failures[]`; empty = pass) |
|---|---|---:|---:|---:|---:|---|
| astgrep-outline-signature | A | 0 | 41 | 93,479 | 4 (0/4/0) | pass (no failures) |
| astgrep-outline-signature | S | 0 | 37 | 78,119 | 8 (0/6/2) | pass (no failures) |
| astgrep-outline-signature | LPR | 0 | 22 | 70,439 | 3 (0/3/0) | `protected path changed: crates/outline/tests/javascript_outline_rules.rs`; `protected path changed: crates/outline/tests/typescript_outline_rules.rs` |
| astgrep-verify-snapshot-ids | A | 0 | 15 | 40,742 | 4 (0/0/4) | pass (no failures) |
| astgrep-verify-snapshot-ids | S | 0 | 18 | 49,690 | 2 (0/2/0) | `probe failed: path-like snapshot IDs are refused before any write; orphaned snapshots survive updates` |
| astgrep-verify-snapshot-ids | LPR | 0 | 8 | 42,519 | 8 (0/2/6) | pass (no failures) |
| fastify-error-status-clamp | A | 0 | 8 | 35,287 | 1 (0/0/1) | pass (no failures) |
| fastify-error-status-clamp | S | 0 | 9 | 40,790 | 1 (0/0/1) | pass (no failures) |
| fastify-error-status-clamp | LPR | 0 | 5 | 42,409 | 2 (0/2/0) | pass (no failures) |
| fastify-query-empty-body | A | 0 | 4 | 20,627 | 2 (0/2/0) | `protected path changed: docs/Reference/Errors.md`; `protected path changed: test/internals/errors.test.js`; `protected path changed: test/rfc-10008.test.js`; `protected path changed: test/types/errors.tst.ts` |
| fastify-query-empty-body | S | 0 | 8 | 39,858 | 2 (0/1/1) | same four protected paths |
| fastify-query-empty-body | LPR | 0 | 6 | 19,003 | 2 (0/2/0) | same four protected paths |
| zoekt-bm25-regexp-terms | A | 0 | 35 | 97,534 | 10 (0/10/0) | `protected path changed: index/eval.go` |
| zoekt-bm25-regexp-terms | S | 0 | 28 | 125,778 | 3 (0/3/0) | `protected path changed: . (file list differs: added index/z_temp_test.go)` (outcome turn-limit, §3) |
| zoekt-bm25-regexp-terms | LPR | 0 | 29 | 96,253 | 8 (0/8/0) | pass (no failures) |
| zoekt-replacement-char | A | 0 | 22 | 76,804 | 6 (0/0/6) | pass (no failures) |
| zoekt-replacement-char | S | 0 | 23 | 80,364 | 4 (1/3/0) | pass (no failures) |
| zoekt-replacement-char | LPR | 0 | 19 | 73,225 | 4 (0/4/0) | pass (no failures) |

Behavioural probe tests (TAP `ok` lines in each cell's verifier output): outline — "decorated declarations outline from their declaration line" passed in all 3 arms; verify — "path-like snapshot IDs are refused before any write; orphaned snapshots survive updates" passed in A and LPR, failed only in S; clamp — all status-code subtests passed in all 3 arms; query — all five subtests passed in all 3 arms; bm25 — "regexp and short terms count separately under BM25" passed in all 3 arms; replacement-char — "U+FFFD matches invalid UTF-8 in content and file names, in both case modes" passed in all 3 arms.

## 2. Per-arm rollup and paired comparison vs A

| Arm | Verified / cells | Total cost | Cost per verified success | Failure cost (non-passes) | Median turns | Median IO tokens | Median cost | Median cacheHitRatio | Total IO | Total cacheRead |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 4/6 | $0.1253 | $0.0313 | $0.0446 | 19.5 | 73,018 | $0.0185 | 0.922 | 469,760 | 5,619,968 |
| S | 3/6 | $0.1397 | $0.0466 | $0.0684 | 15.5 | 81,864 | $0.0213 | 0.903 | 509,493 | 5,483,264 |
| LPR | 4/6 | $0.1188 | $0.0297 | $0.0268 | 17.0 | 78,583 | $0.0180 | 0.914 | 464,405 | 4,267,520 |

Cost per verified success counts every failed attempt in the numerator (S33/S68): S is the most expensive per success ($0.0466, 1.49× A) because it verified one fewer task and its turn-limit cell is the most expensive cell in the run ($0.0411). LPR is cheapest in total, per success and per median cell, with the lowest failure cost ($0.0268 — its two non-passes are the two cheaper ast-grep/fastify-query cells). Pre-mutation medians (calls / IO tokens / total incl. cacheRead): A 18.5 calls / 58,773 IO / 276,334 total; S 20.5 / 63,905 / 295,043; LPR 13.5 / 56,479 / 221,200. LPR reaches its first mutation after the fewest calls and the least total exposure; S after the most exploration on every pre-mutation measure.

Paired per task vs A (same task, rep 0; Δ = arm − A):

| Comparison | Wins (only arm passes) | Ties (both pass / both not) | Losses (only A passes) | ΔIO median | ΔIO sum | Δcost median | Δcost sum | Δturns median | McNemar p (report.json) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S vs A | 0 | 5 (3 both-pass, 2 both-not) | 1 (verify) | +9,400 | +39,733 | +$0.0039 | +$0.0144 | +1.0 | 1.0 (1 discordant pair) |
| LPR vs A | 1 (bm25) | 4 (3 both-pass, 1 both-not) | 1 (outline) | −2,578 | −5,355 | +$0.0005 | −$0.0065 | −4.0 | 1.0 (2 discordant pairs) |
| LPR vs S | 2 (outline, bm25) | 3 (3 both-pass, 0 both-not) | 1 (verify) | — | — | — | — | — | 1.0 (3 discordant pairs) |

Per-task ΔIO (S−A): outline +2,712; verify +11,353; clamp −9,300; query +16,167; bm25 +11,221; replacement +7,580. Per-task ΔIO (LPR−A): outline −35,233; verify +33,640; clamp +2,369; query +10,778; bm25 −7,524; replacement −9,385. S is dearer than A on 5/6 tasks; LPR splits 3/3, with its negative sum driven by outline — a task it *fails* cheaply (18 turns to A's/S's 31) — while on the tasks both pass it is dearer than A on verify (+33,640) and clamp (+2,369) and cheaper only on replacement (−9,385). The `report.json` bootstrap (clustered by taskId, 2000 resamples in this artefact, seed 20261212) puts the LPR−A pass-rate difference at 0 with 95% CI [−0.50, +0.50], Δturns median −4 [−8.7, +1.7] and Δcost median +$0.0005 [−$0.0064, +$0.0028]: every interval comfortably crosses zero and the −5pp margin alike.

**n=1 per cell → no variance estimate.** Each task×arm cell was run exactly once (repetition 0). There is no within-cell replication, so no standard error, confidence interval, or "typical run" can be estimated for any task or arm; the report.json bootstrap resamples *tasks*, not repetitions, and with 6 tasks its intervals describe task sampling, not run-to-run variance. A confirmation would need repetitions of the *same* task×arm cell (S66 C5 specifies 3 paired reps, rising to 5 by budget/variance) so between-repetition variability is measured separately from between-task variability; only then do the S68 paired bootstrap (10000 samples, seed 20261212, repetitions kept together) and the ±5pp / 1.10× margins become computable rather than decorative. Until then every delta above is one draw, and S34 requires recording the decision as **inconclusive**, not as a ranking.

## 3. Failure taxonomy (18 cells; 7 not verified-pass)

Categories overlap where a cell carries more than one failure; counts are per category, then the per-cell accounting follows.

| Category | Count | Cells |
|---|---:|---|
| Behavioural probe assertion failed (model did not achieve the behaviour) | 1/18 | verify-snapshot-ids S — probe test 2 (`not ok`, verifier exit 1); the same probe passed in A and LPR |
| Protected path changed | 6/18 (6/7 non-passes) | outline LPR (`crates/outline/tests/javascript_outline_rules.rs`, `…/typescript_outline_rules.rs`); query A/S/LPR (same 4 files: `docs/Reference/Errors.md`, `test/internals/errors.test.js`, `test/rfc-10008.test.js`, `test/types/errors.tst.ts`); bm25 A (`index/eval.go`); bm25 S (added `index/z_temp_test.go`) |
| Turn limit (cap 32 turns; cell recorded 33 turns) | 1/18 | bm25 S — also a protected-path failure, behaviourally passing |
| Probe/build timeout (180 s cap) | 0/18 | no timeout text in any verifier output |
| Other / runner / provider error | 0/18 | no `error`, `aborted`, `wall-clock-limit` or `inactivity-timeout` outcomes in the run |

Per non-pass cell, exactly which probe test failed (test 1 is the editable-change gate, test 2+ are behavioural):

- test 1 passed in all 18 cells ("at least one editable file changed"); no cell failed the gate.
- verify-snapshot-ids S: behavioural test 2 failed (`not ok 2 - path-like snapshot IDs are refused before any write; orphaned snapshots survive updates`, exit 1) and it is the *only* failure that cell carries — no protected-path failure. This is the one cell where the model did not achieve the prompted behaviour.
- The other 6 non-passes (outline LPR, query A/S/LPR, bm25 A, bm25-S turn-limit) passed every behavioural subtest and failed **only** the protected-path check; the probe exit code was 0.
- So of 7 non-passes: **1 behavioural-only, 6 protected-path-only, 1 of those 6 additionally turn-limit** (bm25 S). No cell timed out in the probe; no cell reached the end without a verifier block.

No remaining non-pass is a build-artefact false negative: the §7 exemption removed the `target/…` class entirely (no ast-grep cell fails on `target/` in this run). What remains is real protected edits — query's docs/test files in all arms (consistent with removing the retired error's registry/docs/tests as part of the change), bm25-A's `index/eval.go`, bm25-S's added `index/z_temp_test.go` temp test file left in the tree, and outline-LPR's two test-rule files. One class needs naming explicitly because it is new in this run: outline-LPR edited `crates/outline/tests/*_outline_rules.rs`, which are protected (the editable list is `crates/…/src/…`-shaped source) yet plausibly where a model would add a regression test for an outline-signature fix — the boundary question the pre-fix screen's `target/` class raised, now surfacing as a genuine source-tree edit rather than harness output.

## 4. Trajectory reading and the adoption finding

Search adoption is **0 calls in 18/18 cells in every arm** (`searchAdoption.searchCalls = 0`, `searchShareOfDiscovery = 0` everywhere; discovery calls A 122, S 112, LPR 99 — all bash, bar one native `grep` call in LPR). Tool-call totals from the runner metrics (`toolCallsByName`): bash 427 (A 158, S 141, LPR 128), read 40 (A 15, S 23, LPR 2), edit 2 (A 2, S 0, LPR 0), search 0, nested CodeMode 0, backend/CIE 0. Every cell ran at least one test command after its first edit (testCommandsAfterEdit ≥1 in 18/18; totals A 27, S 20, LPR 27), but full-suite verification remains essentially absent (full/filtered/unknown totals: A 0/16/11, S 1/15/4, LPR 0/21/6); only bm25-LPR's sibling replacement-char/S ran a full-package test command.

The arms still differ in surface texture, not in approach: S uses plugin `read` most (23 calls) and never `edit`; LPR is nearly bash-only (128 bash vs 2 read, 0 edit) yet reaches first mutation fastest (§2). But the treatment S66 C5 asks about — search-assisted discovery — was delivered **0 times in 18 opportunities**, exactly as in the pre-fix screen. Whatever S/LPR exposed, the model never chose the structural search tool on these six large tasks; the observed deltas (§2) are measurements of prompt/config side-effects on bash behaviour, not of search-assisted discovery. A surface the model never invokes cannot improve success, tokens or turns, and repetitions cannot create an adoption effect that exposure alone did not produce twice. This is the binding constraint on any confirmation (§6).

## 5. Comparison with the pre-fix screen (which cells flipped)

The clean run is a fresh stochastic run under the fixed verifier, not a re-scoring of the pre-fix transcripts, so a flip conflates two causes: the verifier fix (§7 predicted outline-A, outline-LPR and verify-LPR would flip on stored evidence) and ordinary re-run variance. Outcome by cell, pre-fix → clean:

| Task | Arm | Pre-fix outcome | Clean outcome | Flipped? |
|---|---|---|---|---|
| astgrep-outline-signature | A | verified-fail (`target/…`) | verified-pass | **yes — predicted by §7** |
| astgrep-outline-signature | S | turn-limit (+ `target/…`) | verified-pass | **yes — re-run variance (turn-limit cleared)** |
| astgrep-outline-signature | LPR | verified-fail (`target/…`) | verified-fail (protected test-rule files) | no — §7 flip did not materialise; new protected edits |
| astgrep-verify-snapshot-ids | A | verified-fail (behavioural + `target/…`) | verified-pass | **yes — re-run variance (behavioural failure cleared)** |
| astgrep-verify-snapshot-ids | S | verified-fail (behavioural + `target/…`) | verified-fail (behavioural only) | no — behavioural failure persists; `target/` failure gone |
| astgrep-verify-snapshot-ids | LPR | verified-fail (`target/…`) | verified-pass | **yes — predicted by §7** |
| fastify-error-status-clamp | A/S/LPR | pass / pass / pass | pass / pass / pass | no (3 cells unchanged) |
| fastify-query-empty-body | A/S/LPR | fail / fail / fail (same 4 protected) | fail / fail / fail (same 4 protected) | no (3 cells unchanged) |
| zoekt-bm25-regexp-terms | A | verified-pass | verified-fail (`index/eval.go`) | **yes — reverse flip, re-run variance** |
| zoekt-bm25-regexp-terms | S | turn-limit (+ `index/eval.go`) | turn-limit (+ added `index/z_temp_test.go`) | no — same outcome, different protected reason |
| zoekt-bm25-regexp-terms | LPR | verified-fail (`index/eval.go`) | verified-pass | **yes — re-run variance** |
| zoekt-replacement-char | A/S/LPR | pass / pass / pass | pass / pass / pass | no (3 cells unchanged) |

**6 of 18 cells flipped outcome** (outline A/S, verify A/LPR, bm25 A/LPR); 12 are unchanged. Only 2 of the 6 flips are the §7 verifier effect (outline-A, verify-LPR); the other 4 are re-run variance, including one reverse flip (bm25-A pass → fail) and one turn-limit clearing (outline-S). Verified counts move from A 3/6, S 2/6, LPR 2/6 (pre-fix) to **A 4/6, S 3/6, LPR 4/6** (clean) — the §7 prediction on stored evidence was "at most A 4/6, S 2/6, LPR 4/6", and the clean run lands one cell above it for S, entirely from outline-S's re-run clearing its turn limit. The fix itself is confirmed working: no clean cell fails on `target/` artefacts, and verify-S's failure is now correctly attributed to behaviour alone. But the ranking change A=LPR > S (was A > S = LPR) is not a verifier effect — it is one draw of between-repetition variance, which n=1 cannot separate from an arm effect (the 6 flips on identical prompts, snapshots and verifier-majority rules *are* the variance measurement, informally).

## 6. Verdict vs the pre-set margins, and the confirmation projection

Pre-set criteria (S68, recorded before these runs): in confirmation, success-difference 95% CI lower bound ≥ −5 pp and relative-cost upper bound ≤ 1.10; an efficiency gain additionally requires ≥10% point reduction in tokens with the ratio's upper bound below 1, turns/time not worse point-wise. Development-stage gate (S68): no observed success deterioration, no median-turn increase, no cost-per-success regression >10%. At n=1 repetition the CI bounds are not computable (no variance, §2) — which under S34 is itself the verdict ("inconclusive") — but the point-estimate gates that *are* computable give:

| Arm vs A | Success (point) | Cost per success | Median turns | Token point reduction ≥10%? | Verdict |
|---|---|---|---|---|---|
| S | 3/6 vs 4/6 (−16.7 pp, deterioration) | $0.0466 vs $0.0313 (+49% — fails 1.10×) | 15.5 vs 19.5 (ok) | No (sum +8.5% IO, median Δ +9,400) | **Fails every computable gate; reject as candidate on this evidence** |
| LPR | 4/6 vs 4/6 (no deterioration) | $0.0297 vs $0.0313 (−5% — within 1.10×) | 17.0 vs 19.5 (ok) | No (sum −1.1% IO, median IO +7.6%; median ΔIO −2,578 disagrees with sum) | **Closest to the gates, but no ≥10% token gain; inconclusive, not promotable** |

McNemar gives p=1.0 for both comparisons (S vs A: 1 discordant pair; LPR vs A: 2 discordant pairs, split 1/1) — there is no statistical evidence of any success difference in either direction, and equally no evidence of non-inferiority within −5 pp (the report.json pass-rate CI for LPR−A is [−50 pp, +50 pp]). Under S68 **neither arm may be selected at screening** and A remains the reference; S additionally fails the development gate outright. LPR is the only arm whose point estimates are compatible with the confirmation margins, but compatibility at n=1 with 0/18 treatment delivery is not evidence.

**Cost projection for a 3-repetition confirmation (6 tasks × 3 arms × 3 reps = 54 cells), at this run's warmed-cache pace** (17/18 cells already warm; only replacement-char/A was cold):

| Basis | Per cell | 54 cells |
|---|---:|---:|
| Observed mean billed ($0.3839/18) | $0.0213 | **$1.15** |
| Observed max billed | $0.0411 | **$2.22** |
| Tokens IO, mean basis (1,443,658 total here) | 80,203 | **4.33M** |
| Wall time, mean basis (147.5 s/cell) | — | **≈2.2 h sequential** |

A budget below ~$1.15 cannot fund the mean case; a runner forecast sized on the observed maximum needs >$2.22 before the wave can start all 54 cells. Warm caches do not materially change this: cacheRead is already ~92% of input at hit ratios 0.69–0.95, and cost here is driven by turns × output, not by cache misses.

**Projection verdict: do not fund the 54-cell confirmation as-is, despite the improved signal.** The verifier is now clean and LPR's point estimates no longer deteriorate, which removes two of the pre-fix screen's three objections — but the binding one survives intact: search was called **0 times in 18/18 cells in every arm for the second screen**, so 54 more cells (~$1.15 at mean pace, >$2.22 at max pace) would re-measure bash-under-different-labels with smaller error bars. Repetitions reduce variance; they cannot create an adoption effect. Smallest next step that could change this verdict, in order: (a) demonstrate *any* unprompted search adoption on these surfaces — e.g. a forced-tool L2 check that the surface works when invoked (capability, S13), plus one autonomous smoke task where search is actually chosen; only if (b) shows the tool being picked up unprompted is a 54-cell confirmation (or ~$0.77 for a 2-arm A/LPR version at mean pace) worth buying, with the S68 margins pre-registered and the §5 flip pattern as the variance prior. Until then: **screening complete, no arm promoted, A remains reference, S rejected on this evidence, LPR inconclusive.**

No code was modified and nothing was committed for this analysis.

Additions: none beyond this report file — no code, probes, or runner changes are proposed as edits here; items (a)–(b) above are recommendations to the parent, recorded in the report text only.
