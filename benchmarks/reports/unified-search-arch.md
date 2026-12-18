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

## Diagnosis: what the model did instead of `search`

`codemode` was declared in both arms (`<tools>` section of `agent_end`, Pi 1.10.0):
A called it 0 times; S called it 5 times, all in one cell
(`arch-vitest-stringify-callers` S rep2), where its scripts wrapped `tools.bash` with
`grep -rn`, `cat ... | head`, `sed -n` and `tools.read` (with `offset:null, limit:null`) rather
than file tools or `search`. Availability was not the missing piece.

In 21 of 24 S cells `search` was never called. Tool counts in S: bash 172, read 31, write 23,
grep 12, find 2, codemode 5, search 4. The shell replaced discovery:

| Cell (S) | Calls (no `search`) | Result bytes | Example commands |
|---|---:|---:|---|
| arch-vitest-stringify-callers rep0 | 16 bash, 1 write | 65,485 | `sed -n '1,200p' packages/utils/src/display.ts`; `grep -rn "stringify" packages --include=*.ts ... | head -n 200`; loops `for f in ...; do grep -n ...` |
| arch-vitest-stringify-callers rep1 | 9 bash, 2 grep, 3 read, 1 write | 60,264 | `grep -rn --include=*.ts --include=*.tsx -E "(import|export).*\bstringify\b" packages` |
| arch-nest-execution-context-relations rep1 | 13 bash, 1 write | 73,711 | `for f in $(grep -rl "ExecutionContextHost" ...); do ... grep -n -B12 -A3 ...` |
| arch-hono-middleware-reexports rep0 | 7 bash, 1 write | 60,162 | `for f in src/middleware/*/index.ts; do cat "$f"; done`; `grep -nE "^\s*(export|import).*from ['\"]\./"` |
| arch-vitest-start-flow rep1 | 5 bash, 1 write | 15,302 | `sed -n '80,290p' .../cli-api.ts; echo ====; grep -n ...`; `sed -n '1,70p' .../create.ts; ... sed -n '355,370p' .../helpers.ts` |

Where `search` was used, it returned verified complete ranges (`deepMerge`
packages/utils/src/helpers.ts:364-393 with source; `startVitest` cli-api.ts:104-186) but the
model then re-read lines it already had: `read helpers.ts {offset:355,limit:15}` (rep0) and
`read cli-api.ts {offset:1,limit:120}` (rep2). One query was malformed by scope
(`query:"helpers", scope:"packages/utils/package.json"` -> references only, `index-degraded`).

### Model-free probe of the alternative on the pinned clones (2026-12-18)

Production `search` was run against copies of the pinned vitest (`25fee54`) and hono
(`f6e5ce14`) clones, no model and no paid calls:

| Query | Route | Output | Result |
|---|---|---:|---|
| `who calls stringify?` (vitest) | `callers` | 8,834 B (~2,209 est. tokens), 1.6 s warm | `Primary implementation: display.ts:31-81` plus direct callers in `jest-asymmetric-matchers.ts`, `jest-expect.ts`, `jest-matcher-utils.ts`, `utils/diff/index.ts`, `browser/.../context.ts`; coverage partial (`match-limit:200`, `relations-truncated:10`); direct callers only, not the transitive re-export set; many `Test candidate` static matches |
| `stringify`, scope `packages/utils/src/display.ts` | `symbol` | 5,789 B (~1,447 tokens) | definition 31-81 plus local callers; 12 `Unresolved: outside-scope` items |
| `how does startVitest reach deepMerge?` (vitest) | `flow` | 5,920 B (~1,480 tokens) | both primary implementations plus chain pieces (`prepareVitest → startVitest` dependency, `resolveConfig → deepMerge` caller); partial, `expansion-depth:2`, `match-limit:50`, `item-budget:24`; not an ordered verified chain |
| `which middleware index.ts re-export a factory from a sibling ts file?` (hono) | `symbol` (auto) | 6,990 B (~1,748 tokens) | answered by static text matches (`Test candidate` lines over unrelated test files); no structural primary; one run's copied index hit `reindex-failed: CodeGraph not initialized` after `reindex-recommended`; the natural-language "which ..." question was routed to `symbol`, not to a hybrid/related query |

The alternative is therefore a starting point, not a one-shot answer for complete-set and
free-form enumeration tasks: `search` gives the primary range and first-hop evidence in one
call (8.8 KB vs 65 KB of shell output over 16 Bash calls in that cell), but completeness is
partial and the question-driven route needs work; the model's duplicate reads after a
successful structural answer are a separate, fixable defect.
