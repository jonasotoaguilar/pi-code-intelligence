# Agent pilot (B03, first live run)

Status: one live paid run of `benchmarks/agents` against a real provider. Exploratory: one
repetition per cell, eight tasks, no holdout, no frontier control, no statistical test. Nothing in
this report promotes a default. The numbers below record the run that produced them; they are not
an estimate and not a projection.

- Date of the recorded run: 2026-12-09 (machine time 23:08 to 23:18; manifest `generatedAt`
  `2026-12-10T02:18:29.143Z`)
- Repository: `6fdef2c`, working tree clean
- Host: Pi 1.8.0 (`pi` on `PATH`, matches the pinned devDependency), Node v22.23.3, linux x64, 8 CPUs
- Provider and model: `opencode-go` / `opencode-go/deepseek-v4.1-flash`, thinking `high`, identical
  in every arm
- `codegraph`: 1.6.5 (arm B index preparation only), git 2.47.3
- Owner-approved caps: `--max-attempts 40`, `--budget-usd 5`. Used: 32 attempts, **$0.04579** total,
  `stopped: "completed"` (neither cap was reached)
- Fixture commit: `cb9fde892805c2ddf76cf9b12556b5ad1efb7c41`; per-cell limits `maxTurns 12`,
  `wallTimeMs 360000`
- Output directory: a `mkdtemp` root under the OS temp directory (`pi-pilot-<timestamp>`), holding
  `cells/*.json`, `attempts.json` and `aggregate.json`. It is disposable and not part of the tree,
  which is why every number below is transcribed into this report.

## 1. Method

The committed corpus of `benchmarks/agents/corpus/tasks.ts` ran unmodified: eight tasks
(`caller-impact`, `git-history`, `literal`, `multi-file-refactor`, `no-result`, `structural-edit`,
`test-failure`, `unindexed`) across the four committed arms, 32 cells. Arm order is rotated per task
by the planner, so no arm always runs first in a fixture.

- `A` `native-pi`: the host's own toolset.
- `B` `conventional-codegraph`: same host plus the in-repo CodeGraph CLI pass-through extension
  (`PI_PILOT_CODEGRAPH_EXTENSION`), with the fixture indexed by the runner before launch.
- `C` `explore`: unified `explore`.
- `D` `explore-adapters-recall`: `explore` plus the adapters and `recall` surface.

Each cell gets its own `mkdtemp` copy of `benchmarks/agents/fixtures/agents-repo` with the scripted
git history, its own session and index state, and the harness drops `PI_CODING_AGENT_DIR` and
`PI_CODING_AGENT_SESSION_DIR` from the child environment so isolation cannot be redirected. Nothing
else is filtered, so the provider credential reached the host only through that passthrough.

A cell counts as a pass only when its own probe passes: an independent `node --test` run of the
task's verifier against the produced workspace (`caller-impact.test.ts`, `git-history.test.ts`,
`literal.test.ts`, `multi-file-refactor.test.ts`, `no-result.test.ts`, `structural-edit.test.ts`,
`test-failure.test.ts`, `unindexed.test.ts`). The model never graded itself. Usage comes from the
host session statistics (`usageSource: session-stats`, `costSource: session-total`); the dollar
figures are the provider's own accounting, not a local price table.

## 2. Results

Eight cells per arm.

| Arm | Verified pass | Turns | Turns/task | Wall (s) | Wall/task (s) | Cost | Cost/task | Input tok | Output tok | Cache read |
|---|---|---|---|---|---|---|---|---|---|---|
| A `native-pi` | 8/8 | 47 | 5.9 | 131 | 16.4 | $0.01162 | $0.00145 | 45,427 | 7,137 | 172,928 |
| B `conventional-codegraph` | 8/8 | 54 | 6.8 | 186 | 23.2 | $0.01300 | $0.00162 | 49,166 | 8,319 | 209,920 |
| C `explore` | 8/8 | 49 | 6.1 | 146 | 18.3 | $0.01095 | $0.00137 | 42,207 | 6,853 | 168,320 |
| D `explore-adapters-recall` | 8/8 | 43 | 5.4 | 123 | 15.3 | $0.01023 | $0.00128 | 43,221 | 5,458 | 156,160 |

Totals across the run: 180,021 input tokens, 27,767 output tokens, 707,328 cache-read tokens,
$0.04579 billed.

Arm B's wall time includes index preparation: 19.4 s across its eight cells, measured separately in
`indexPrepMs` and counted inside wall time end to end. Arms A, C and D report `indexPrepMs` 0.
Reasoning tokens are split out by the host: A 1,391, B 1,673, C 910, D 1,025.

Cost by task and arm (turns / USD), showing where the arms actually differ:

| Task | A | B | C | D |
|---|---|---|---|---|
| `caller-impact` | 6 / $0.00173 | 6 / $0.00155 | 6 / $0.00153 | 5 / $0.00121 |
| `git-history` | 4 / $0.00092 | 4 / $0.00092 | 4 / $0.00093 | 4 / $0.00069 |
| `literal` | 4 / $0.00089 | 7 / $0.00137 | 7 / $0.00115 | 5 / $0.00108 |
| `multi-file-refactor` | 7 / $0.00281 | 8 / $0.00236 | 7 / $0.00194 | 6 / $0.00154 |
| `no-result` | 6 / $0.00099 | 7 / $0.00138 | 6 / $0.00113 | 5 / $0.00088 |
| `structural-edit` | 8 / $0.00156 | 9 / $0.00246 | 8 / $0.00204 | 8 / $0.00236 |
| `test-failure` | 7 / $0.00162 | 6 / $0.00161 | 6 / $0.00137 | 4 / $0.00109 |
| `unindexed` | 5 / $0.00110 | 7 / $0.00133 | 5 / $0.00085 | 6 / $0.00138 |

Tool calls as the host counted them:

| Arm | Tools |
|---|---|
| A | `bash` 25, `read` 13, `grep` 8, `edit` 7, `write` 6, `ls` 3 |
| B | `bash` 34, `read` 13, `edit` 7, `write` 6, `ls` 5, `grep` 4, `codegraph_query` 1 |
| C | `bash` 28, `read` 11, `grep` 8, `edit` 7, `write` 6, `ls` 1 |
| D | `bash` 28, `write` 5, `read` 4, `grep` 3, `edit` 2, `ls` 1 |

## 3. What the run shows

**The corpus is saturated, and that is the first finding.** All 32 cells produced
`outcome: "verified-pass"`, including the eight native cells. With a pass rate of 1.00 in every arm,
this corpus cannot separate the arms on solved tasks at this model, and it cannot demonstrate
non-inferiority either: there is nothing left to lose. It also means no cell exercised the failure
path of a verifier, so the interesting half of L4 is unmeasured.

**Where the arms differed, cost and turns moved in D's favour.** D used the fewest turns (43),
the least wall time (123 s), and the lowest cost ($0.01023, $/task $0.00128) of the four, and it did
so while passing everything. It also read far less: 4 `read` and 3 `grep` calls against 13 and 8 in
A, with 2 `edit` and 5 `write` instead of 7 and 6. That is the direction the retrieval arms predict
— retrieval replaces reads — but with one repetition on eight tasks it is a direction; it is not a
measured effect, and no interval is reported.

**Conventional CodeGraph exposure was the most expensive arm and the least used.** B spent the most
turns (54), the most wall time (186 s, of which 19.4 s was indexing) and the most money
($0.01300), and across eight cells the model called `codegraph_query` exactly once. Whatever B's
extension advertised, the model preferred `bash` (34 calls, the highest of any arm). This is the
first live evidence that the conventional-exposure baseline is both costly and ignored, but a
single query call is too thin to explain why — the extension's description, not its capability, is
the first thing to inspect.

**Cheap, and far under the approved cap.** The whole run cost $0.04579, 0.92% of the $5 cap, in
10 minutes wall. The budget guard never projected an overrun and the attempt guard used 32 of 40.

## 4. Limits

- One repetition per cell, eight tasks, no held-out tasks and no second model. BENCHMARKS §2
  suggests 12 to 20 diverse tasks and three paired repetitions before a pilot is read as evidence;
  this run is smaller than its own protocol, deliberately, because it was capped at 40 attempts.
- No statistical treatment was applied and none is implied. Paired bootstrap intervals, the
  pre-registered non-inferiority margin and per-model strata remain uncomputed, and with a
  saturated corpus they would be vacuous.
- Saturation is a property of this fixture at this model, not evidence that the arms are equal.
- Every cost figure is provider-reported session accounting; there is no independent billing
  cross-check, and no price table was applied locally.
- Arm B's pass-through extension is confirmed only as "the model could call it and it ran"; its
  argument handling under a real model is unverified beyond that one call.
- Verification is the corpus's own probe per cell. Cells are not additionally reviewed by a human,
  and this report does not substitute for that.
- B02 (interface microbench) and B03a (non-code retrieval, arms K0-K3) still have no live runner and
  did not run; each needs its own approved budget.

## 5. What is not decided here

No shipped default changes because of this report. `features.explore`, `recall`, `outputShaping`,
`knowledgeRetrieval`, `knowledgeIndex`, `prefetch`, `augmentation`, `failureRetrieval` and
`prompts.enabled` keep their current values and their defaults-ledger entries; the arm features
above are cell configurations, not product defaults. Promoting any of them needs a run that can
distinguish the arms first, which means a corpus with tasks the native arm fails.
