# Native interception on the architecture suite (A vs I)

Date: 2026-12-18. Model: `opencode-go/deepseek-v4.1-flash`. Package commit: `8b3a9e5`.
Suite: `arch` (8 deterministic discovery tasks). Arms: `A` bare native Pi, `I` transparent
`tool_result` interception. Caps: 16 cells, 16 max attempts, $10 budget, `--keep-raw`.
Run directory: `/tmp/gp974yJv/tmp.5ORof4vN5Q/run` (`report.json`, `aggregate.json`,
`attempts.json`, `cells/*.raw.jsonl`).

## Why this run was needed

Earlier `I` runs delivered zero blocks: the interception timeout was fixed at 2 s and no
CodeGraph index was prepared before the cell, so retrieval never finished. Arm `I` now
declares `requiresCodegraphIndex`, prepares the index, and uses one candidate with an 8 s
timeout (`PI_BENCH_INTERCEPT_SYMBOLS=1`, `PI_BENCH_INTERCEPT_TIMEOUT_MS=8000`) so delivery is
observable. Production defaults stay two candidates and 2 s.

## Results

Both arms passed 8/8 verified cells.

| Arm | Cells | Verified | Turns | Wall ms | Tokens | Cost USD | Cost / success |
|---|---:|---:|---:|---:|---:|---:|---:|
| A (native) | 8 | 8 | 52 | 330,942 | 1,013,018 | 0.043871 | 0.005484 |
| I (interception) | 8 | 8 | 51 | 690,506 | 769,536 | 0.039483 | 0.004935 |

Arm I wall includes 192,852 ms of `indexPrepMs`. Paired differences (I minus A, 8 complete
pairs, task-clustered bootstrap 95% CI):

- Turns: mean -0.125, CI [-1.875, 1.75].
- Tokens: mean -30,435, CI [-88,503, 17,806].
- Cost: mean -$0.000548, CI [-$0.001788, $0.000573].
- Wall time: mean +44,946 ms, CI [27,656, 65,148].
- Verified pass rate: mean 0, CI [0, 0], McNemar p = 1.

## Verification that the mechanism fired

Raw arm I transcripts contain 275 occurrences of `[structural context for ` (one delimited
block per delivered augmentation). The original native result remains an exact prefix; the
appended block is bounded and additive.

## Verdict and limits

`I` is rejected as a default strategy: verified parity, no turn reduction, and significantly
worse real wall time, including index preparation. The result covers the 8-task `arch` suite
and one model; it does not establish universal failure of interception, but it removes the
prior excuse that the mechanism never fired.
