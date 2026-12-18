# Optional `explore` and the replacement surface on the architecture suite (A vs C vs R)

Date: 2026-12-18. Model: `opencode-go/deepseek-v4.1-flash`. Package commit: `ffed871`.
Suite: `arch` (8 deterministic discovery tasks). Arms: `A` bare native Pi, `C` package surface
with `features.explore:true` (`explore` declared), `R` replacement surface
(`integration.mode:"replacement"` for `grep`/`read`/`edit`/`bash`). Caps: 24 cells, 24 max
attempts, $10 budget, one repetition, `--keep-raw`. Run directory:
`/tmp/gpvYJ5YP/tmp.sSQrYhCZ4k/pilot` (`report.json`, `aggregate.json`, `attempts.json`,
`cells/*.raw.jsonl`).

## Why this run was needed

The T4–T6 retrieval fixes (`retrieveExploration` consumers: `explore`, replaced `read`/`grep`
and the bash-result hook) had only model-free replay evidence. This run compares the shipped
native-first surface with the optional `explore` tool and the replacement surface against bare
Pi on the same pinned architecture tasks the earlier A-vs-I run used.

## Results

All three arms passed 8/8 verified cells (McNemar p = 1 for every pair).

| Arm | Cells | Verified | Turns | Wall ms | Tokens | Cost USD | Cost / success |
|---|---:|---:|---:|---:|---:|---:|---:|
| A (native) | 8 | 8 | 44 | 259,977 | 693,833 | 0.036259 | 0.004532 |
| C (explore declared) | 8 | 8 | 52 | 267,631 | 819,329 | 0.035290 | 0.004411 |
| R (replacement) | 8 | 8 | 46 | 263,007 | 623,130 | 0.033859 | 0.004232 |

Paired differences (second arm minus first, 8 complete pairs, task-clustered bootstrap 95% CI):

- C − A: turns **+1.0 CI [0.125, 2]**; tokens +15,687 CI [−6,552, 39,244]; cost −$0.000121
  CI [−$0.000582, $0.000349]; wall +957 ms CI [−3,715, 6,119].
- R − A: turns +0.25 CI [−0.625, 1.25]; tokens −8,838 CI [−35,096, 16,344]; cost −$0.000300
  CI [−$0.001006, $0.000428]; wall +379 ms CI [−6,704, 8,780].
- R − C: turns +0.75 CI [0.125, 1.5] (C fewer turns than R); tokens +24,525 CI [−995, 58,058];
  cost +$0.000179 CI [−$0.000488, $0.000881]; wall +578 ms CI [−6,773, 7,355].

## What the treatment exercised

**Nothing in the retrieval path ran.** Raw tool counts across the 8 C cells contain zero
`explore` calls, and every cell in all three arms records `backendCalls: 0`; R's replaced
`read` was called 12 times and `grep` twice, but neither reached `retrieveExploration`. The
model solved every task with `bash`, `read`, `grep` and (in one C cell) `codemode`. So this
run measures the effect of *declaring* the optional surface, not the T4–T6 retrieval fixes.
Index preparation is 0 ms in every cell because no lazy index was ever requested.

## Verdict and limits

Declaring `explore` (arm C) did not reduce turns on the architecture suite: it used one more
turn on average than bare Pi with the difference excluding zero, and no token, cost or wall
difference. The replacement surface (R) was neutral against bare Pi on every metric. This
matches the earlier finding that the model invokes `explore` only when a prompt names it, and
it keeps `features.explore:false` and the augmented default unchanged. The T4–T6 retrieval
fixes remain supported by model-free replay only (3/3 Express anchors in 536 B, no literal
misclassification, bounded explicit-path widening); this run adds no model-level evidence for
or against them, and its 8-task ceiling means pass rate cannot separate the arms.
