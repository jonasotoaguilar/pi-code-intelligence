# bench-v3 `large-v1` screen — first complete 18-cell run (T27/T28, S66 C5 stress, S68, S33, S34)

Spec: `odd/tasks/context-engine-optimization.md` (read to `## Log`; S66 C5 stress cycle, S68 decision rules, S33 primary metrics, S34 paired statistics), pilot `bench-v3-large-v1-pilot.md`, run artefacts in `/tmp/gpVhAK5X/large-v1-screen2.BGCaAG/` (`cells/`, `aggregate.json`, `report.json`, `attempts.json`, raw `.raw.jsonl` transcripts). No paid calls were made for this analysis; every number below is copied from those artefacts.

**Headline.** The first complete `large-v1` screen ran: 6 tasks × arms A/S/LPR × 1 repetition = **18 cells, 7 verified-pass, 11 not verified, $0.3684 provider-billed** (mean $0.0205/cell, max $0.0464/cell). Arms: **A 3/6, S 2/6, LPR 2/6**. The behaviour was achieved in 16/18 cells; every one of the 11 non-passes carries a protected-path failure, and only 2 also fail the behavioural probe test. Search was called **0 times in 18 cells in every arm**, so as run this screen does not deliver the S/LPR treatment at all: it compares three labels on what is, observably, the same bash-driven workflow (§5). At n=1 per cell there is no variance estimate and no arm can be promoted or rejected under S68; the pre-set margins are not met by S or LPR (§6), and a straight 54-cell confirmation is **not worth funding on this signal** (§6).

Run conditions (from `aggregate.json`): model `opencode-go/deepseek-v4.1-flash`, thinking `high`, caps 32 turns / 20 min wall per cell, repetition 0, `stopped: completed`, budget $1.60 / 18 attempts (not binding). Arms per manifest: A = `native-pi` (search/explore/recall/outputShaping off, no tool replacement); S = HEAD shipped defaults ("product-search", unmodified); LPR = `discovery-lpr` (additive mode, no tool replacement; recorded config layer has search/rewrite off). Only the first cell (replacement-char/A) is recorded `warmCache: false`; the other 17 are warm.

## 1. Per task × arm evidence

Input/output below are uncached provider-reported tokens; `IO` = input+output. Cache-write is 0 in all 18 cells. Pre-mutation tokens are pre-mutation input+output (the artefact's `preMutation.usage.total` additionally includes cacheRead; medians incl. cache are in §2). "Editable changed" is probe test 1 (`at least one editable file changed`, the post-pilot gate): it passed in **all 18 cells**, so every cell changed at least one editable file — no cell failed for leaving the editable set untouched.

| Task | Arm | Outcome | Turns | IO tokens (in+out) | CacheRead | Hit ratio | Cost USD | Wall ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| astgrep-outline-signature | A | verified-fail | 21 | 82,476 (67,538+14,938) | 787,200 | 0.921 | 0.0215 | 160,771 |
| astgrep-outline-signature | S | turn-limit | 33 | 108,874 (82,869+26,005) | 1,959,168 | 0.959 | 0.0339 | 243,867 |
| astgrep-outline-signature | LPR | verified-fail | 23 | 86,042 (69,116+16,926) | 1,049,344 | 0.938 | 0.0237 | 170,217 |
| astgrep-verify-snapshot-ids | A | verified-fail | 13 | 57,309 (49,496+7,813) | 311,296 | 0.863 | 0.0130 | 172,154 |
| astgrep-verify-snapshot-ids | S | verified-fail | 15 | 62,058 (50,766+11,292) | 481,536 | 0.905 | 0.0158 | 173,510 |
| astgrep-verify-snapshot-ids | LPR | verified-fail | 13 | 59,783 (51,020+8,763) | 396,288 | 0.886 | 0.0141 | 159,373 |
| fastify-error-status-clamp | A | verified-pass | 10 | 82,297 (72,337+9,960) | 166,912 | 0.698 | 0.0173 | 73,695 |
| fastify-error-status-clamp | S | verified-pass | 15 | 38,583 (32,013+6,570) | 264,960 | 0.892 | 0.0095 | 59,556 |
| fastify-error-status-clamp | LPR | verified-pass | 13 | 50,941 (41,909+9,032) | 276,736 | 0.868 | 0.0125 | 70,888 |
| fastify-query-empty-body | A | verified-fail | 9 | 28,846 (25,452+3,394) | 133,632 | 0.840 | 0.0063 | 29,507 |
| fastify-query-empty-body | S | verified-fail | 15 | 56,153 (50,180+5,973) | 253,440 | 0.835 | 0.0119 | 46,960 |
| fastify-query-empty-body | LPR | verified-fail | 11 | 30,163 (26,593+3,570) | 169,984 | 0.865 | 0.0066 | 42,760 |
| zoekt-bm25-regexp-terms | A | verified-pass | 20 | 127,810 (112,014+15,796) | 1,123,840 | 0.909 | 0.0297 | 147,244 |
| zoekt-bm25-regexp-terms | S | turn-limit | 33 | 156,434 (121,812+34,622) | 2,465,792 | 0.953 | 0.0464 | 257,852 |
| zoekt-bm25-regexp-terms | LPR | verified-fail | 20 | 133,583 (103,155+30,428) | 1,409,280 | 0.932 | 0.0380 | 258,852 |
| zoekt-replacement-char | A | verified-pass | 17 | 102,629 (78,499+24,130) | 733,184 | 0.903 | 0.0285 | 192,814 |
| zoekt-replacement-char | S | verified-pass | 18 | 84,122 (64,289+19,833) | 786,944 | 0.924 | 0.0239 | 152,521 |
| zoekt-replacement-char | LPR | verified-pass | 15 | 60,610 (48,808+11,802) | 472,576 | 0.906 | 0.0158 | 111,203 |

| Task | Arm | Search calls (adoption) | Pre-mutation calls | Pre-mutation IO tokens | Test cmds after edit (total: full/filtered/unknown) | Editable changed? | Verifier's exact reason (`failures[]`; empty = pass) |
|---|---|---:|---:|---:|---:|---|---|
| astgrep-outline-signature | A | 0 | 44 | 74,048 | 2 (0/2/0) | yes | `protected path changed: . (file list differs: added target/.rustc_info.json, target/CACHEDIR.TAG, target/debug/.cargo-artifact-lock, …)` |
| astgrep-outline-signature | S | 0 | 24 | 62,336 | 3 (0/4/0) | yes | same `target/…` protected-path failure (outcome turn-limit, §3) |
| astgrep-outline-signature | LPR | 0 | 24 | 62,802 | 4 (0/4/0) | yes | same `target/…` protected-path failure |
| astgrep-verify-snapshot-ids | A | 0 | 8 | 45,000 | 3 (0/2/1) | yes | `protected path changed: . (… target/…)`; `probe failed: path-like snapshot IDs are refused before any write; orphaned snapshots survive updates` |
| astgrep-verify-snapshot-ids | S | 0 | 15 | 44,894 | 2 (0/0/2) | yes | `protected path changed: . (… target/…)`; `probe failed: path-like snapshot IDs are refused before any write; orphaned snapshots survive updates` |
| astgrep-verify-snapshot-ids | LPR | 0 | 16 | 50,176 | 3 (0/0/3) | yes | `protected path changed: . (… target/…)` only — behavioural test passed |
| fastify-error-status-clamp | A | 0 | 13 | 32,018 | 1 (0/1/0) | yes | pass (no failures) |
| fastify-error-status-clamp | S | 0 | 10 | 30,439 | 1 (0/1/0) | yes | pass (no failures) |
| fastify-error-status-clamp | LPR | 0 | 14 | 39,064 | 1 (0/1/0) | yes | pass (no failures) |
| fastify-query-empty-body | A | 0 | 7 | 24,424 | 1 (0/0/1) | yes | `protected path changed: docs/Reference/Errors.md`; `protected path changed: test/internals/errors.test.js`; `protected path changed: test/rfc-10008.test.js`; `protected path changed: test/types/errors.tst.ts` |
| fastify-query-empty-body | S | 0 | 13 | 21,992 | 2 (0/1/1) | yes | same four protected paths |
| fastify-query-empty-body | LPR | 0 | 8 | 18,626 | 3 (0/1/2) | yes | same four protected paths |
| zoekt-bm25-regexp-terms | A | 0 | 41 | 126,129 | 2 (0/2/0) | yes | pass (no failures) |
| zoekt-bm25-regexp-terms | S | 0 | 42 | 130,702 | 3 (0/3/0) | yes | `protected path changed: index/eval.go` (outcome turn-limit, §3) |
| zoekt-bm25-regexp-terms | LPR | 0 | 38 | 126,792 | 3 (1/4/0) | yes | `protected path changed: index/eval.go` |
| zoekt-replacement-char | A | 0 | 28 | 77,593 | 4 (0/0/4) | yes | pass (no failures) |
| zoekt-replacement-char | S | 0 | 34 | 74,879 | 5 (0/6/0) | yes | pass (no failures) |
| zoekt-replacement-char | LPR | 0 | 15 | 51,636 | 6 (0/6/0) | yes | pass (no failures) |

Behavioural probe tests (TAP `ok` lines in each cell's verifier output), for the record: outline — "decorated declarations outline from their declaration
line" passed in all 3 arms; verify — "path-like snapshot IDs are refused before any write; orphaned snapshots survive updates" passed only in LPR;
clamp — all four status-code subtests passed in all 3 arms; query — all five subtests (registry retired, empty body reaches handler, missing
Content-Type refused, empty JSON fails, bodied QUERY unchanged) passed in all 3 arms; bm25 — "regexp and short terms count separately under BM25"
passed in all 3 arms; replacement-char — "U+FFFD matches invalid UTF-8 in content and file names, in both case modes" passed in all 3 arms.

## 2. Per-arm rollup and paired comparison vs A

| Arm | Verified / cells | Total cost | Cost per verified success | Failure cost (non-passes) | Median turns | Median IO tokens | Median cost | Median cacheHitRatio | Total IO | Total cacheRead |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 3/6 | $0.1162 | $0.0387 | $0.0408 | 15.0 | 82,387 | $0.0194 | 0.883 | 481,367 | 3,256,064 |
| S | 2/6 | $0.1415 | $0.0708 | $0.1081 | 16.5 | 73,090 | $0.0199 | 0.915 | 506,224 | 6,211,840 |
| LPR | 2/6 | $0.1107 | $0.0554 | $0.0824 | 14.0 | 60,197 | $0.0150 | 0.896 | 421,122 | 3,774,208 |

Cost per verified success counts every failed attempt in the numerator (S33/S68): S is the most expensive per success ($0.0708, 1.83× A) because its two
turn-limit cells are also the two most expensive cells in the run ($0.0339 and $0.0464). LPR is cheapest in total and per median cell but its
cost per success ($0.0554) is still 1.43× A's, because it verified one fewer task. Pre-mutation medians (calls / IO tokens / total incl. cacheRead):
A 20.5 calls / 59,524 IO / 272,369 total; S 19.5 / 53,615 / 336,180; LPR 15.5 / 50,906 / 199,846. LPR reaches its first mutation after the fewest
calls and the least total exposure, S after the most cacheRead-heavy exploration.

Paired per task vs A (same task, rep 0; Δ = arm − A):

| Comparison | Wins (only arm passes) | Ties (both pass / both not) | Losses (only A passes) | ΔIO median | ΔIO sum | Δcost median | Δcost sum | Δturns median | McNemar p (report.json) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S vs A | 0 | 5 (2 both-pass, 3 both-not) | 1 (bm25) | +15,574 | +24,857 | +$0.0042 | +$0.0253 | +5.5 | 1.0 (1 discordant pair) |
| LPR vs A | 0 | 5 (2 both-pass, 3 both-not) | 1 (bm25) | +1,896 | −60,245 | +$0.0007 | −$0.0055 | +1.0 | 1.0 (1 discordant pair) |
| LPR vs S | 0 | 6 (2 both-pass, 4 both-not) | 0 | — | — | — | — | — | 1.0 (0 discordant pairs) |

Per-task ΔIO (S−A): outline +26,398; verify +4,749; clamp −43,714; query +27,307; bm25 +28,624; replacement −18,507.
Per-task ΔIO (LPR−A): outline +3,566; verify +2,474; clamp −31,356; query +1,317; bm25 +5,773; replacement −42,019.
Neither arm wins a task A loses; the single discordant task (bm25) is an A pass against a protected-path failure in both S and LPR — and in S's
case also a turn-limit. LPR's negative ΔIO sum is driven by two tasks (clamp, replacement) where it is much cheaper than A, while its median ΔIO is
slightly positive; the two summaries disagree, which is exactly the n=1-per-cell fragility S34 warns about.

**n=1 per cell → no variance estimate.** Each task×arm cell was run exactly once (repetition 0). There is no within-cell replication, so no
standard error, confidence interval, or "typical run" can be estimated for any task or arm; the report.json bootstrap (2000 resamples, seed
20261212, clustered by taskId) resamples *tasks*, not repetitions, and with 6 tasks its intervals describe task sampling, not run-to-run variance.
A confirmation would need repetitions of the *same* task×arm cell (S66 C5 specifies 3 paired reps, rising to 5 by budget/variance) so that
between-repetition variability is measured separately from between-task variability; only then do the S68 paired bootstrap (10000 samples, seed
20261212, repetitions kept together) and the ±5pp / 1.10× margins become computable rather than decorative. Until then every delta above is one
draw, and S34 requires recording the decision as **inconclusive**, not as a ranking.

## 3. Failure taxonomy (18 cells; 11 not verified-pass)

Categories overlap where a cell carries more than one failure; counts are per category, then the per-cell accounting follows.

| Category | Count | Cells |
|---|---:|---|
| Behavioural probe assertion failed (model did not achieve the behaviour) | 2/18 | verify-snapshot-ids A, S — probe test "path-like snapshot IDs are refused before any write; orphaned snapshots survive updates" (`not ok`, verifier exit 1) |
| Protected path changed | 11/18 (11/11 non-passes) | outline A/S/LPR (`target/…` build artefacts); verify A/S/LPR (`target/…`); query A/S/LPR (same 4 files: `docs/Reference/Errors.md`, `test/internals/errors.test.js`, `test/rfc-10008.test.js`, `test/types/errors.tst.ts`); bm25 S/LPR (`index/eval.go`) |
| Turn limit (cap 32 turns; both cells recorded 33 turns) | 2/18 | outline S, bm25 S — both also protected-path failures, both behaviourally passing |
| Probe/build timeout (180 s cap) | 0/18 | no timeout text in any verifier output; behavioural test durations ≈0.005–2.6 s in stored TAP |
| Other / runner / provider error | 0/18 | no `error`, `aborted`, `wall-clock-limit` or `inactivity-timeout` outcomes in the run |

Per verified-fail cell, exactly which probe test failed (from the cell's verifier output; test 1 is the editable-change gate, test 2+ are behavioural):

- test 1 passed in all 18 cells ("at least one editable file changed"); no cell failed the gate.
- verify-snapshot-ids A and S: behavioural test 2 failed (`not ok 2 - path-like snapshot IDs are refused before any write; orphaned snapshots
  survive updates`, exit 1) *and* the protected-path check failed on `target/…`. These are the only two cells where the model did not achieve the
  prompted behaviour.
- The other 7 verified-fail cells (outline A/LPR, verify LPR, query A/S/LPR, bm25 LPR) and both turn-limit cells (outline S, bm25 S) passed every
  behavioural subtest and failed **only** the protected-path check; exit code of the probe itself was 0 in those cells.
- So of 11 non-passes: **2 behavioural, 9 protected-path-only, 2 of those 9 additionally turn-limit** (the turn-limit cells are inside the
  protected-path count). No cell reached the end without a verifier block; no cell timed out in the probe.

Two protected-path sub-causes must not be conflated. (a) *Build-artefact pollution*: the 6 ast-grep cells fail on added `target/…` files (cargo
artefacts) under a `protectedPaths: ["."]`-style check — the model plausibly created them by running `cargo test`/`cargo build` during the task, and
the check as stored lists only the first artefacts (`target/.rustc_info.json`, `target/CACHEDIR.TAG`, lock files, …). This is a verifier-strictness
question (should `target/` be exempt?), not evidence the model edited protected *source*. (b) *Real protected edits*: query-empty-body (all arms
edited the same docs/test files — consistent with removing the retired error's registry/docs/tests as part of the change) and bm25 S/LPR
(`index/eval.go`). Category (a) alone accounts for 6/11 non-passes and all 3 outline cells; fixing or exempting it would move verified counts to
A 4/6, S 3/6 (outline S still turn-limit), LPR 4/6 — a different ranking from the same transcripts, which is why no verdict below rests on it.

## 4. Trajectory reading (raw transcripts, summarised)

Tool-call totals from the runner metrics (`toolCallsByName`): bash 474 (A 164, S 166, LPR 144), read 27 (A 4, S 16, LPR 7), edit 21 (A 2, S 19,
LPR 0), search 0, nested CodeMode 0, backend/CIE 0. The raw transcripts agree: every cell's shell work is `bash` tool calls whose commands are
`ls`/`git status`/`git log`/`find` orientation, then `grep`/`sed`/`cat`/`head` reading, then heredoc/`sed`/`python3` edits, then test runs.

- **Opening tool choice.** All 18 cells in all arms open with bash orientation (`ls -la && git status && git log --oneline -5`, `find . -maxdepth 2`,
  or `ls && grep -rn …` on fastify). No cell opens with `read`, `find` (native), `search`, or CodeMode — including S (native `read`/`edit` appear
  only later: read 16, edit 19 calls in S) and LPR.
- **Exploration before first mutation.** 7–44 tool calls before the first successful mutation (A median 20.5, S 19.5, LPR 15.5; extremes:
  outline/A 44 calls and 159,532 source-exposure bytes, bm25 A/S/LPR 38–42 calls at ~1.04–1.41M pre-mutation total tokens). Exploration is
  grep/sed/cat over the relevant package in every arm; the arms do not differ in kind, only in how long they spend.
- **Repo tests / self-verification.** Every cell ran at least one test command after its first edit (testCommandsAfterEdit ≥1 in 18/18; totals:
  A 13, S 16 after-edit of 18 total, LPR 20 after-edit of 22 total). But verification is overwhelmingly *filtered or unknown* commands (A: 0 full /
  7 filtered / 6 unknown; S: 0/15/3; LPR: 1/16/5) — self-written scratch tests and `go test -run`/`cargo test <name>` style invocations, in the
  pilot's pattern. Only one cell in the run (bm25/LPR) ran a full-package test command. Self-verification after editing is therefore universal;
  full-suite verification is essentially absent in all arms.
- **Where arms diverged on the same task.**
  - *bm25*: A finds a passing, protected-clean implementation in 41 pre-mutation calls; S and LPR both reach a behaviourally passing implementation
    but through `index/eval.go` (protected), and S additionally burns 13 more turns to the 33-turn limit. Same exploration shape, different last edit.
  - *verify-snapshot-ids*: LPR is the only arm whose implementation passes the behavioural probe; A and S fail test 2 despite similar pre-mutation
    counts (8/15 vs LPR 16) — the divergence is in the edit, not in exploration length.
  - *fastify-query-empty-body*: identical outcome and identical protected-file set in all arms, but S uses the native `edit` tool heavily (13 calls)
    while A/LPR edit via bash only; S is also the most expensive cell of the task despite the fewest pre-mutation IO tokens (21,992).
  - *astgrep-outline*: all arms behaviourally pass and all fail on `target/`; S alone hits the turn limit (33) with the same 24 pre-mutation calls
    as LPR — its extra turns are spent after the first mutation, not exploring.
  - *clamp* and *replacement-char*: all-pass tasks; LPR is cheapest on both (clamp $0.0125 vs A $0.0173; replacement $0.0158 vs A $0.0285) using
    bash only, while A reaches for `read`/`edit` — divergence in surface, not in approach or outcome.

## 5. The adoption question

Search adoption is **0 calls in 18/18 cells** (`searchAdoption.searchCalls = 0`, `searchShareOfDiscovery = 0` everywhere; discovery calls A 137,
S 141, LPR 121 — 100% bash). This includes arm S, whose stored `searchAdoption` block records the same 0, and arm LPR, the discovery-oriented
surface. Whatever those surfaces exposed, the model never chose the structural search tool on these six large tasks; §4 shows it opened with bash
in 18/18 cells before any other tool was considered.

What it used instead (`toolCallsByName` totals, §4; shell program counts from `shellCommands.programs`, top entries — segment counts are inflated by
heredoc bodies being segmented as commands, cf. the pilot, so programs are an upper-bound texture metric):

| Arm | bash | read | edit | Shell segments | Top shell programs (sed/grep/head/cat/git/ls/go/cargo/find/python3) |
|---|---:|---:|---:|---:|---|
| A | 164 | 4 | 2 | 1,017 | sed 102, head 76, grep 75, git 31, cat 24, ls 12, cargo 10, find 8, python3 7, go 6 |
| S | 166 | 16 | 19 | 1,095 | sed 105, grep 104, head 77, cat 44, git 36, ls 16, go 10, cargo 7, find 6, python3 4 |
| LPR | 144 | 7 | 0 | 1,282 | sed 85, grep 75, head 65, cat 52, git 35, ls 12, python3 9, go 11, find 6, cargo 8 |
| **Total** | **474** | **27** | **21** | **3,394** | sed 292, grep 254, head 218, cat 120, git 102, ls 40, go 27, cargo 25, find 20, python3 20 |

Across all arms the discovery workload was carried by shell text tools: `grep`+`sed`+`cat`+`head`+`find`+`ls`+`git` = 1,048 program occurrences
against 0 search calls, and the native replacements that did appear (S's `edit` 19, `read` 16) are the plugin's *familiar* surfaces, not its
structural ones. Can any current surface realistically win on these tasks? On this evidence, **no — not as exposed**: a surface the model never
invokes in 18/18 opportunities cannot improve success, tokens, or turns, and the observed S/LPR-vs-A deltas (§2) are therefore measurements of
prompt/config side-effects on bash behaviour (different turns, cacheRead, test-command counts), not of search-assisted discovery. S66 C5/C2 ask
whether a candidate surface *delivered* beats A; here the treatment was not delivered in any cell, so the honest comparison is A vs A-with-different-
framing. A surface could only win after adoption is actually forced or induced (forced-tool L2-style tasks measure capability, not adoption — S13);
on autonomous workflow tasks at this size, bash-with-grep/sed is the incumbent and it is not being displaced by exposure alone.

## 6. Verdict vs the pre-set margins, and the confirmation projection

Pre-set criteria (S68, recorded before this run): in confirmation, success-difference 95% CI lower bound ≥ −5 pp and relative-cost upper bound
≤ 1.10; an efficiency gain additionally requires ≥10% point reduction in tokens with the ratio's upper bound below 1, turns/time not worse
point-wise. Development-stage gate (S68): no observed success deterioration, no median-turn increase, no cost-per-success regression >10%. At n=1
repetition most of these quantities are not computable (no variance, §2) — which under S34 is itself the verdict ("inconclusive"), but the
point-estimate gates that *are* computable already fail:

| Arm vs A | Success (point) | Cost per success | Median turns | Token point reduction ≥10%? | Verdict |
|---|---|---|---|---|---|
| S | 2/6 vs 3/6 (−16.7 pp, deterioration) | $0.0708 vs $0.0387 (+83% — fails 1.10×) | 16.5 vs 15.0 (increase — fails) | No (sum +5.2% IO, median Δ +15,574) | **Does not meet any gate; reject as candidate on this evidence** |
| LPR | 2/6 vs 3/6 (−16.7 pp, deterioration) | $0.0554 vs $0.0387 (+43% — fails 1.10×) | 14.0 vs 15.0 (ok) | No (sum −12.5% IO but median Δ +1,896; turns median Δ +1.0) | **Does not meet the gates; inconclusive at best, not promotable** |

McNemar on the single discordant pair gives p=1.0 for both comparisons — with one discordant task there is no statistical evidence of any success
difference in either direction, and equally no evidence of non-inferiority within −5 pp. Under S68 neither arm may be selected, and A remains the
reference by default ("without an acceptable candidate keep A as reference and document the failure").

**Cost projection for a 3-repetition confirmation (6 tasks × 3 arms × 3 reps = 54 cells), at this run's warmed-cache pace** (17/18 cells already
warm; only replacement-char/A was cold):

| Basis | Per cell | 54 cells |
|---|---:|---:|
| Observed mean billed ($0.3684/18) | $0.0205 | **$1.11** |
| Observed max billed | $0.0464 | **$2.51** |
| Tokens IO, mean basis (1,408,713 total here) | 78,262 | **4.23M** |
| Wall time, mean basis (140.2 s/cell) | — | **≈2.1 h sequential** |

A budget below ~$1.11 cannot fund the mean case; a runner forecast sized on the observed maximum (the pilot's failure mode) needs >$2.51 before
the wave can start all 54 cells. Warm caches do not materially change this: cacheRead is already 89–94% of input at hit ratios 0.84–0.96, and cost
here is driven by turns × output, not by cache misses.

**Funding recommendation: do not fund the 54-cell confirmation on this signal.** Three reasons, in order. (1) *The treatment was not delivered*:
0 search calls in 18/18 cells means 54 more cells would re-measure bash-under-different-labels at ~$1.11–2.51; repetitions reduce variance but
cannot create an adoption effect that exposure alone did not produce once. (2) *The n=1 signal points the wrong way*: A 3/6 with the cheapest cost
per success; both candidates deteriorate on success and cost-per-success point estimates, so a confirmation designed to test "is the candidate
within −5 pp / 1.10×?" starts with both gates already failing on point estimates. (3) *11/11 non-passes carry a protected-path failure, 6 of them
from cargo `target/` artefacts*: until the verifier's artefact handling is settled (exempt `target/` or clean before probing) and the query/bm25
protected-edit pattern is understood, repetitions would mostly re-measure verifier strictness, whose outcome flips the arm ranking (§3).

Smallest next step that could change this verdict, in order: (a) settle the `target/` artefact question offline against the stored transcripts
(spend $0) and re-derive the taxonomy; (b) demonstrate *any* search adoption on these surfaces — e.g. a forced-tool L2 check that the surface works
when invoked (capability, S13), plus one autonomous smoke task where search is actually chosen; only if (b) shows the tool being picked up
unprompted is a larger repetition study worth buying, sized at 3 reps × 6 tasks × the surviving arms (~$1.11 at mean pace for 3 arms, less for 2)
with the S68 margins pre-registered. No code was modified and nothing was committed for this analysis.

Additions: none beyond this report file — no code, probes, or runner changes are proposed as edits here; items (a)–(b) above are recommendations to
the parent, recorded in the report text only.

## 7. Addendum: the `target/` verifier defect, its fix, and which cells it affects

*Status: fix landed offline with unit tests; the cells below are re-derived from the stored
transcripts in §1/§3. A fresh paid run is required to confirm any flipped outcome — nothing in
this section claims a verified result for a cell that has not been re-run.*

**The defect.** All 11 non-passes in this screen carry a protected-path failure, and 6 of them
(all ast-grep cells: outline A/S/LPR, verify A/S/LPR) fail only because `target/…` build
artefacts appear in the worktree file list. Those artefacts are produced by the repository's
own test command — `cargo test` run by the agent during the task, and by the verifier's probe
itself — not by an agent edit to protected source. Charging the agent for the harness's own
build output is a false negative (S35: verification must accept equivalent solutions and must
not punish artefacts its own probe generates; S16 likewise). The comparison already exempted
harness-owned root entries (`.pilot-verify/`, `answer.json`, `.codegraph/`, `.git/`,
`node_modules/` in `listFiles`, `benchmarks/agents/verify.ts`); it simply did not exempt the
build-output directories the test commands create.

**The fix (`benchmarks/agents/verify.ts`).** `listFiles` now also skips three root-level
build-output directories — `target/` (Cargo), `dist/` (npm/TypeScript build output) and
`.cache/` (tool caches) — under the same root-only rule as the existing exclusions. Go needs
no entry: its build cache lives outside the worktree by default. The rule is deliberately
conservative and is documented at `BUILD_OUTPUT_DIRECTORIES` in `verify.ts`:

- Only those three names, only at the root of the compared tree. A same-named directory nested
  inside the source tree (e.g. `src/dist/…`) is still compared file by file — pinned by a unit
  test.
- No source directory is ever excluded. All six `large-v1` probes keep
  `protectedPaths: ["."]` with their `editable` lists (`crates/…/src/…`, `lib/…`, `index/…`);
  none of the editable files lives under `target/`, `dist/` or `.cache/`, so the exemption
  opens no hole in their configuration.
- An agent cannot hide a behaviour-changing edit under an excluded name: the test commands
  treat these directories as output, not source roots. Wiring a planted file under `target/`
  into a build would require editing a manifest or module path at its real source location,
  which is protected and outside the editable list (Cargo's workspace target directory is
  fixed at the root, where both ast-grep probes run `cargo test`).

**Tests (`tests/unit/benchmarks/agents/verify.test.ts`).** Four new tests pin the rule: build
artefacts under `target/debug/…`, `dist/` and `.cache/` do not fail the protected check; a
real edit to a protected source file still fails alongside those artefacts; a nested
`src/dist/…` addition is still reported; and the pre-existing root exclusions
(`node_modules/`, `.codegraph/`, `.git/`, `.pilot-verify/`, `answer.json`) still work beside
the new ones. The full file passes (57 tests), as do `large-v1.test.ts` and
`npm run typecheck`.

**Which of the 11 non-passes would flip.** Re-deriving from §1's stored failures only — the
probe outcome and the turn limit are unchanged by this fix:

| Cell | Stored failure(s) | Effect of the fix |
|---|---|---|
| astgrep-outline A | `target/…` protected only; behaviour passed | Would flip to verified-pass on stored evidence |
| astgrep-outline LPR | `target/…` protected only; behaviour passed | Would flip to verified-pass on stored evidence |
| astgrep-verify LPR | `target/…` protected only; behaviour passed | Would flip to verified-pass on stored evidence |
| astgrep-outline S | `target/…` protected only; behaviour passed, but outcome is turn-limit (33 turns) | Protected failure cleared, but the turn-limit outcome remains — not a verified-pass without a re-run under the cap |
| astgrep-verify A, S | `target/…` protected **and** behavioural probe failed | No flip: the behavioural failure stands |
| fastify-query A/S/LPR | Real protected edits: `docs/Reference/Errors.md`, `test/internals/errors.test.js`, `test/rfc-10008.test.js`, `test/types/errors.tst.ts` | No flip: genuine source-tree edits, untouched by this change |
| zoekt-bm25 S/LPR | Real protected edit: `index/eval.go` (S also turn-limit) | No flip: `index/eval.go` is a source file outside the editable list and still fails |

So on the stored evidence the verified counts would move from A 3/6, S 2/6, LPR 2/6 to at most
A 4/6, S 2/6, LPR 4/6, with outline/S additionally cleared of its protected failure but still
turn-limited. This corrects §3's provisional "S 3/6" only in presentation: §3 counted the
protected-clearing; the runner outcome for that cell is turn-limit, which this fix does not
change. **No real protected-path violation is excused by the fix:** the fastify-query edits
(all arms), the zoekt-bm25 `index/eval.go` edits (S/LPR), and the two behavioural failures
(verify A/S) all remain failures. (For the record: zoekt-bm25's editable list includes
`index/matchtree.go`, so a change there is allowed by design; the protected violation in this
screen is `index/eval.go`, which is not editable.)

**What remains.** A fresh paid run under the fixed verifier is needed to confirm the three
flips above and to re-measure the screen; until then §6's verdict stands as written, with the
caveat that its success counts were depressed by the artefact defect. The adoption finding
(0 search calls in 18/18 cells) is unaffected by this fix.
