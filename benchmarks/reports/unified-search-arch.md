# Shipped default search surface on the architecture suite (A vs S)

Date: 2026-12-18. Model: `opencode-go/deepseek-v4.1-flash`. Package commit: `427a54f`.
Suite: `arch` (8 deterministic discovery tasks). Arms: `A` bare native Pi; `S` this package's
shipped defaults (default config untouched, package extension loaded, `search` added to the
selected tools, `bash` supplied by the package with `workdir` and ownership recorded). Caps:
48 cells, 48 max attempts, $5 budget, three repetitions, `--keep-raw`. Run directory:
`/tmp/gpvYJ5YP/tmp.zPpWWB80VO/pilot`.

## Results

`A` passed 24/24 cells; `S` passed 23/24. The single `S` failure was
`arch-vitest-stringify-relations` repetition 2: the answer's caller list contained the same
seven files as the expected set, but `jest-extend.ts` was ordered before `jest-expect.ts`
while the verifier compares the ordered array (sorted gold). It is an answer-format/ordering
failure, not a missing caller or a retrieval failure. McNemar p = 1.

| Arm | Cells | Verified | Turns | Wall ms | Tokens | Cost USD | Cost / success |
|---|---:|---:|---:|---:|---:|---:|---:|
| A (native) | 24 | 24 | 139 | 710,309 | 2,318,097 | 0.112670 | 0.004695 |
| S (defaults) | 24 | 23 | 147 | 844,431 | 2,428,384 | 0.116541 | 0.005067 |

Paired differences (S minus A, 24 complete pairs, task-clustered bootstrap 95% CI):

- Turns: +0.333, CI [−0.333, 0.875].
- Wall time: +5,588 ms, CI [−2,612, 12,294].
- Tokens: +4,595, CI [−10,613, 18,113].
- Cost: +$0.000161, CI [−$0.000378, $0.000776].
- Verified pass: 0 difference in 24 pairs, one discordant pair, McNemar p = 1.

## What the treatment actually did

Tool calls across the 24 `S` cells: `bash` 172, `read` 31, `write` 23, `grep` 12, `find` 2,
`codemode` 5, `search` **4** (all `mode=symbol` structural calls, backend calls 4, index
preparation 0 ms). The four `search` calls occurred in three cells across two tasks
(`arch-vitest-start-flow` repetitions 0 and 2, `arch-nest-execution-context-callers`
repetition 2). The other 21 `S` cells never called `search`; the model solved the tasks with
native `grep`, `read` and `bash` as in `A`. The majority of steps were still shell discovery and
editing commands.

When used, `search` returned complete verified primary ranges in two cases (`deepMerge`
lines 364–393 with source snippet; `startVitest` primary implementation 104–186; a class
definition 9–64 class `ExecutionContextHost`) and one call on `packages/utils/package.json`
returned only references with `index-degraded` limits. The tool worked as designed where it
was called; adoption was the bottleneck, not the evidence returned.

## Verdict and limits

This run does not show a turn, wall-time, token or cost improvement from the shipped default
surface on the 8-task `arch` suite, where the task set is at ceiling (A 24/24). The direction
is neutral-to-worse within confidence intervals, and `search` was declared and visible but
selected in only 3 of 24 `S` cells. The earlier positive directional result for unified search
(`U`, explicit modes, `grep`/`find` hidden) came from different surfaces and did not replicate
here under the product defaults with `grep`/`find` still available. Next experiments must
change one thing at a time: hiding native discovery tools from the selected set for `S`, or
isolating a single tool-local guidance change, and tasks whose prompts do not pre-name every
intermediate step. The default stays shipped because the product owner chose it as the base
surface; this report records that it has no measured efficiency claim yet.
