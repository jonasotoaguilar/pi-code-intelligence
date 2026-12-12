# Agent pilot (B03, second run: widened corpus, three repetitions)

Status: three live paid repetitions of the widened corpus against a real provider, plus a
re-measurement of one task whose gold answer was wrong. Exploratory in the statistical sense: 16
tasks, one model, one reasoning setting. Nothing here promotes a shipped default.

Read [agent-pilot.md](agent-pilot.md) first: it records the first run, where the 20-file fixture
produced 32/32 `verified-pass` in every arm and separated nothing. This report supersedes its
conclusion, not its record.

- Date of the recorded runs: 2026-12-09 23:33 to 2026-12-10 00:50 (machine time), re-measurement at
  04:57 to 05:00
- Repository: branch `phase/pilot-evidence`, corpus commit `edf1320`; the gold correction that
  re-measured one task landed after the repetitions and is part of the same slice
- Host: Pi 1.8.0, Node v22.23.3, linux x64, 8 CPUs; `codegraph` 1.6.5
- Provider and model: `opencode-go` / `opencode-go/deepseek-v4.1-flash`, thinking `high`, in every
  arm
- Caps, identical for each repetition: `--max-attempts 70`, `--budget-usd 0.35`. Each repetition
  used 64 of its 70 attempts and `stopped: "completed"`
- Spend: $0.12523 + $0.12926 + $0.12447 = **$0.37896** for the three repetitions, plus **$0.01919**
  for the twelve re-measured cells. Total **$0.39815**, inside the approved envelope
- Corpus: 16 tasks x 4 arms = 64 cells per repetition, 192 cells recorded

## 1. What changed since the first run

The fixture grew from 20 to 57 files: a gateway service with `gateway`, `config`, `pipeline`,
`session`, `text` and `telemetry` modules, a generated file, a `legacy` directory of vendored
copies, docs, an architecture note and a stale config copy. The decoys are deliberate: an
identifier that means two different things in two modules, a literal with one authority among
several copies, a call path that crosses three modules through a runtime string import no static
graph resolves, a vendored copy reachable only through a barrel re-export, and duplicate test names.

Eight tasks were added over the BENCHMARKS §2 groups the first corpus did not cover: `flow`
(follow a refresh request across the gateway), `impact` (what a removal breaks), tool selection
(which single retrieval answers the question) and `context` (two same-named things distinguished by
real source). Four of the eight are held out: written after the fixture design was fixed and never
run before this record.

## 2. A defect the run found, and the guard that now catches it

`caller-impact` failed in **12 of 12** cells — every arm, every repetition. It was not the agent.
Widening the fixture added `tests/session/token.test.ts`, which calls `rotateToken` three times, and
the gold answer still listed one test file. A correct answer therefore failed, and the probe agreed
with the wrong gold, so nothing in the corpus could notice: a probe and a gold answer that are both
wrong still agree with each other.

Fix: the probe expectation and the reference answer list both test files. Guard:
`tests/unit/benchmarks/agents/gold-truth.test.ts` derives the caller sets from the fixture bytes —
comment-stripped, alias-aware, re-exports excluded — and compares them against the gold, plus
asserts that every path a gold answer names exists in the fixture and that every answer-file task
has a gold. It failed on the stale gold before the fix and passes after.

Twelve void cells were re-measured rather than the whole run repeated: one task, four arms, three
repetitions, $0.01919. All twelve `verified-pass`. The re-measurement used the same model,
reasoning setting, probes and isolated worktrees, with one difference worth stating: arm order for
those cells was fixed A, B, C, D instead of rotated per task.

## 3. Results over the corrected corpus

192 cells, 189 `verified-pass`.

| Arm | Verified | Rate | Cost | Cost/solved | Turns/solved | Input tok | Output tok | Cache read |
|---|---|---|---|---|---|---|---|---|
| A `native-pi` | 47/48 | 97.9% | $0.09352 | $0.00199 | 6.77 | 340,943 | 63,922 | 1,511,552 |
| B `conventional-codegraph` | 48/48 | 100% | $0.09299 | $0.00194 | 6.25 | 353,670 | 60,857 | 1,433,472 |
| C `explore` | 47/48 | 97.9% | $0.09200 | $0.00196 | 6.70 | 338,364 | 60,963 | 1,499,136 |
| D `explore-adapters-recall` | 47/48 | 97.9% | $0.10036 | $0.00214 | 6.72 | 362,160 | 66,760 | 1,619,584 |

Per task, passes out of three repetitions:

| Task | A | B | C | D |
|---|---|---|---|---|
| structural-edit | 3 | 3 | 3 | 3 |
| caller-impact | 3 | 3 | 3 | 3 |
| literal | 3 | 3 | 3 | 3 |
| unindexed | 3 | 3 | 3 | 3 |
| no-result | 3 | 3 | 3 | 3 |
| test-failure | 3 | 3 | 3 | 3 |
| git-history | 3 | 3 | 3 | 3 |
| multi-file-refactor | 3 | 3 | 3 | 3 |
| flow-request-path | 3 | 3 | 3 | 2 |
| impact-legacy-removal | 3 | 3 | 3 | 3 |
| tool-selection-stage-cap | 3 | 3 | 3 | 3 |
| context-duplicate-refresh | 3 | 3 | 3 | 3 |
| holdout-flow-stage-registry | 3 | 3 | 2 | 3 |
| holdout-impact-barrel-contract | 2 | 3 | 3 | 3 |
| holdout-tool-selection-token-lifetime | 3 | 3 | 3 | 3 |
| holdout-context-vendored-normalizer | 3 | 3 | 3 | 3 |

On the four held-out tasks: A 11/12, B 12/12, C 11/12, D 12/12.

## 4. Paired analysis

Per-task mean difference between arms, clustered by task (16 clusters) and resampled 10,000 times,
percentile interval. Repetitions are averaged inside a task before resampling, which is what
BENCHMARKS §6.2 asks for.

| Difference | Observed | 95% interval | Tasks that differ at all |
|---|---|---|---|
| cost B−A | −$0.00001 | −$0.00022 to +$0.00018 | 16/16 |
| cost C−A | −$0.00003 | −$0.00018 to +$0.00010 | 16/16 |
| cost D−A | +$0.00014 | −$0.00009 to +$0.00036 | 16/16 |
| turns B−A | −0.375 | −0.771 to +0.104 | 14/16 |
| turns C−A | −0.063 | −0.458 to +0.312 | 14/16 |
| turns D−A | −0.042 | −0.500 to +0.479 | 12/16 |
| pass B−A | +0.021 | 0.000 to +0.063 | 1/16 |
| pass C−A | 0.000 | −0.063 to +0.063 | 2/16 |
| pass D−A | 0.000 | −0.063 to +0.063 | 2/16 |

Every cost and turn interval crosses zero. The one interval that does not contain zero is `pass
B−A`, and it rests on a single task: one cell of 48. It is not evidence of a 2-point success
advantage; it is one task that B passed and A did not, in a corpus where three cells of 192 fail.

## 5. What this says, and what it does not

**The first run's ranking does not replicate.** The first report said arm D was cheapest and
fastest (43 turns, 123 s, $0.00128/task) and that conventional CodeGraph was the most expensive.
On the widened corpus with three repetitions, D is the **most** expensive arm ($0.00214/solved
against $0.00194 for B) and A is the fastest by wall time. Two runs, opposite orders: the first
run's ordering was noise from a saturated 8-task corpus, and reporting it as a direction was
already generous.

**The corpus now discriminates.** It is no longer saturated: three cells of 192 fail, in three
different tasks and three different arms. Discrimination is real but sparse, so the corpus still
cannot support a success-rate decision — a 5-point margin on 16 tasks is 0.8 tasks, which is
smaller than one cell.

**What the harness can and cannot see.** With 16 task clusters the cost interval is roughly ±10%
of a per-task mean (~$0.0002 against $0.002) and the turn interval roughly ±7%. A real effect
smaller than that is invisible here, and no arm showed one larger than 2%. That is the honest
reading: on this corpus and this model, the four arms are indistinguishable in cost, turns and
success, and the retrieval arms do not deliver the savings the PRD's directional targets predict.

**No safety difference appeared.** No cell produced a hidden failure, a false success, a wrong
source anchor or a cross-worktree result; every failure is an honest `verified-fail` from the
task's own probe.

## 6. Limits

- One model (`deepseek-v4.1-flash`), one reasoning setting, one host version. BENCHMARKS §2 asks
  for a second economical model and a frontier control before a pilot is read as evidence; neither
  ran.
- Sixteen tasks, three repetitions. The bootstrap is over 16 clusters, so its intervals are coarse
  and its tails unreliable; the pass-rate intervals are degenerate by construction.
- The twelve re-measured `caller-impact` cells ran with a fixed arm order, not the per-task
  rotation; each cell is an isolated worktree, so no carryover is possible, but the counterweight
  the rotation provides is absent for that task.
- Cost is provider-reported session accounting (`usageSource: session-stats`,
  `costSource: session-total`); no local price table and no billing cross-check.
- Arm B's wall time includes its per-cell index preparation (19.4 s across eight cells in the first
  run; not isolated in this table).
- The gold answers are hand-written. The new guard proves they do not name paths the fixture lacks
  and that `caller-impact`'s sets match the fixture, but it does not prove every gold is the only
  correct answer for its prompt.
- No human review of individual cells was performed; this report is the record, not a substitute.

## 7. Not decided here

No shipped default changes. `features.explore`, `recall`, `outputShaping`, `knowledgeRetrieval`,
`knowledgeIndex`, `prefetch`, `augmentation`, `failureRetrieval` and `prompts.enabled` keep their
values and their defaults-ledger entries. A promotion needs either a corpus hard enough to spread
success across tasks, or a cost/turn effect large enough to clear the interval this harness can
resolve — neither exists yet. `B02` and `B03a` remain unrun and each needs its own approved budget.
