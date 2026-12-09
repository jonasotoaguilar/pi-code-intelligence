# Stage A rerun after the T9 fixes — retrieval (L2)

Status: offline measurement of the same gate slice. No model call, no network, no paid inference.
Everything was measured on disposable copies of the same committed fixture (`febd016c…`), and the
pinned gold corpus is byte-identical to the one in `stage-a.md` (`621e0471…`), so the before and
after numbers score the same evidence with the same metrics.

- Original report (evidence, unchanged): [stage-a.md](./stage-a.md), recorded 2026-12-08 on the
  same host (Node 26.8.1, `codegraph` 1.6.5, ripgrep 16.0.0, git 2.56.1, Linux x64).
- Rerun: 2026-12-08, same host and tool versions, `--warm 10`, fresh `--out` directories.
- Pinned corpus wall time: 276 s (one `run.ts` invocation for the 20 queries; the original report
  recorded 535 s for the same runner).
- Held-out corpus wall time: 60 s (5 queries), 95 s before the fixes.
- Unit suite after the change: 622 pass (baseline 605); integration 83 pass; boundaries 0
  violations; `npm run typecheck` clean.

## 1. What was measured

Two corpora, never averaged together:

1. **Pinned**: the 20 queries of `benchmarks/retrieval/gold.ts` (`QUERIES`), unchanged. Same arms
   A (oracle-picked textual baseline), B (conventional CodeGraph exposure) and C (`explore`), same
   2,000 estimated-token budget, same cold/warm strata and the same scorer.
2. **Held-out**: 5 queries written after the Stage A report (`HELDOUT_QUERIES` in the same file,
   selected with `--group heldout`), never used to tune a rule. Their gold was verified against the
   fixture bytes before any `lib/` change, and the same gold test validates them. They were scored
   once on the old build (before) and once on the new build (after).

No metric definition, gold range or scoring path changed. `goldDigest()` prints the same
`621e0471a5b8bf236af406573455008b41790eb9cb16bcde33144464a1becad2` in both runs; the held-out
digest is `2bf5e285…`.

## 2. Pinned 20: before/after by arm and metric

Gold-bearing queries only (17 of 20), warm first repetition, mean over warm repetitions where the
baseline order varies. Same columns as the original report.

| Arm | file R@5 | file R@10 | file P@10 | file MRR | range R@5 | range R@10 | range P@10 | range MRR | file R@budget | range R@budget | relation P | relation R | distractor hits | abstained | candidates/call | est. tokens/call | cold p50 ms | warm p50 ms | warm p95 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A before | 0.58 | 0.79 | 0.29 | 0.41 | 0.52 | 0.73 | 0.21 | 0.35 | 0.99 | 0.91 | n/a | 0.00 | 0 | 3/3 | 20.2 | 447 | 0 | 15 | 75 |
| A after | 0.56 | 0.82 | 0.30 | 0.39 | 0.52 | 0.75 | 0.20 | 0.34 | 0.99 | 0.91 | n/a | 0.00 | 0 | 3/3 | 20.2 | 447.70 | 0 | 7 | 19 |
| B before | 0.69 | 0.78 | 0.42 | 0.68 | 0.53 | 0.70 | 0.33 | 0.63 | 0.81 | 0.81 | 0.46 | 0.88 | 1 | 2/3 | 17.1 | 235 | 1070 | 431 | 1305 |
| B after | 0.69 | 0.78 | 0.42 | 0.68 | 0.53 | 0.70 | 0.33 | 0.63 | 0.81 | 0.81 | 0.46 | 0.88 | 1 | 2/3 | 17.1 | 234.95 | 894 | 283 | 384 |
| C before | 0.74 | 0.79 | 0.36 | 0.68 | 0.71 | 0.77 | 0.32 | 0.67 | 0.88 | 0.85 | 1.00 | 0.25 | 1 | 3/3 | 8.1 | 99 | 1786 | 1376 | 3799 |
| C after | 0.86 | 0.91 | 0.42 | 0.86 | 0.86 | 0.91 | 0.37 | 0.86 | 0.94 | 0.94 | 0.88 | 0.88 | 1 | 3/3 | 9.0 | 105.00 | 1240 | 720 | 1352 |

Arms A and B ran the same code before and after; their differences are the textual baseline's
traversal-order variance and run-to-run machine load, not a change in those baselines. The
`explore` deltas are the ones the fixes target: range R@10 0.77 → 0.91, range MRR 0.67 → 0.86,
range R@budget 0.85 → 0.94, relation R 0.25 → 0.88. Relation precision fell 1.00 → 0.88 because C
now returns the real edges it used to drop; that trade is stated in section 5.

Latency and size, before → after (C): warm p50 1376 → 720 ms, warm p95 3799 → 1352 ms, cold p50
1786 → 1240 ms, mean estimated tokens per call 99 → 105 (bytes/4, an estimate). The run is also
about twice as fast wall-clock (535 s → 276 s), which follows from the removed duplicate fan-out
and faster calls, not from a changed measurement.

## 3. Pinned 20: per-query delta (arm C)

Cells are `file recall@10 / range recall@10` over the same gold. Relation cells are
`precision (correct/returned)` where the query has verified relations.

| Query | Group | C before | C after | Δ range | C relation before | C relation after |
| --- | --- | --- | --- | --- | --- | --- |
| q01-locate-refresh-session | locate | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q02-locate-production-vs-test | locate | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q03-locate-deprecated | locate | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q04-literal-protocol | literal | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q05-literal-route | literal | 0.50/0.50 | 1.00/1.00 | +0.50 | — | — |
| q06-literal-header | literal | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q07-string-dispatch | literal | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q08-flow-natural-language | flow | 0.40/0.40 | 0.40/0.40 | 0 | — | — |
| q09-impact-callers-refresh | impact | 1.00/0.75 | 1.00/1.00 | +0.25 | 1.00 (2/2) | 0.75 (3/4) |
| q10-impact-rename-rotate | impact | 0.00/0.00 | 1.00/1.00 | +1.00 | n/a | 1.00 (2/2) |
| q11-code2test-validate | code2test | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q12-code2test-handler | code2test | 0.00/0.00 | 0.50/0.50 | +0.50 | — | — |
| q13-ambiguous-symbol | ambiguous | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q14-config-key | config | 0.50/0.50 | 0.50/0.50 | 0 | — | — |
| q15-stack-trace | stack-trace | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q16-natural-language | natural-language | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q17-locate-dispatch | locate | 1.00/1.00 | 1.00/1.00 | 0 | — | — |
| q18/q19/q20 no-gold | no-gold | abstained | abstained | 0 | — | — |

The two remaining losses against the better baseline are q14 (C 0.50 against A 1.00) and q12 (C
0.50 against A 0.50, tied; B 0.00), plus q08 which stays at 0.40 (section 5).

## 4. Held-out 5: before/after

Pinned gold and metrics are untouched; only the corpus selection is new. Before = the pre-fix
`lib/` build, after = this change.

| Arm | file R@5 | file R@10 | file P@10 | file MRR | range R@5 | range R@10 | range P@10 | range MRR | file R@budget | range R@budget | relation P | relation R | abstained | est. tokens/call | cold p50 | warm p50 | warm p95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A before | 0.29 | 0.36 | 0.21 | 0.20 | 0.26 | 0.31 | 0.15 | 0.18 | 0.47 | 0.47 | n/a | 0.00 | 1/1 | 488.60 | 0 | 11 | 32 |
| A after | 0.28 | 0.36 | 0.20 | 0.17 | 0.26 | 0.31 | 0.15 | 0.16 | 0.47 | 0.47 | n/a | 0.00 | 1/1 | 488.60 | 0 | 10 | 19 |
| B before | 0.56 | 0.63 | 0.52 | 0.58 | 0.38 | 0.44 | 0.40 | 0.54 | 0.63 | 0.63 | 0.43 | 0.75 | 0/1 | 251 | 1115 | 390 | 712 |
| B after | 0.56 | 0.63 | 0.52 | 0.58 | 0.38 | 0.44 | 0.40 | 0.54 | 0.63 | 0.63 | 0.43 | 0.75 | 0/1 | 251 | 981 | 368 | 388 |
| C before | 0.50 | 0.50 | 0.47 | 0.46 | 0.44 | 0.50 | 0.47 | 0.46 | 0.63 | 0.50 | n/a | 0.00 | 1/1 | 96.80 | 2008 | 864 | 2218 |
| C after | 0.83 | 0.88 | 0.61 | 1.00 | 0.83 | 0.88 | 0.58 | 1.00 | 0.88 | 0.88 | 0.75 | 0.75 | 1/1 | 66.80 | 1245 | 700 | 730 |

Per-query, C only (file/range recall@10):

| Query | Shape | C before | C after | Relation before | Relation after |
| --- | --- | --- | --- | --- | --- |
| h01-qualified-method | qualified `TokenStore.put` | 0.50/0.50 | 0.50/0.50 | — | — |
| h02-identifier-in-question | stopword-heavy question naming `rotateToken` | 0.00/0.00 | 1.00/1.00 | — | — |
| h03-literal-audit-tag | quoted literal with slash/hyphen | 1.00/1.00 | 1.00/1.00 | — | — |
| h04-caller-question-aliased | caller question, aliased import in a test | 0.50/0.50 | 1.00/1.00 | n/a (0 returned) | 0.75 (3/4) |
| h05-no-gold-oauth | no-gold | abstained | abstained | — | — |

The held-out result is not a re-fit of the pinned 20: the two gains (h02, h04) come from the
general term-ranking and caller-edge rules, and the unchanged cases (h01, h03) are unchanged for
the right reason (the graph does not index the object-literal `put` implementation; the text path
already found the audit tag).

## 5. Findings: fixed, partial, not fixed

| Finding | Status | Evidence |
| --- | --- | --- |
| F1 primary slots go to near-miss definitions | **Fixed** | q01 now lists `refreshSession` first and `refreshSessionLegacy` only as a later reference; unit tests in `tests/unit/intelligence/ranking/select.test.ts` cover exact vs containing, case-insensitive exact, and the `(inexact match)` label when no exact exists. |
| F2 literal/path intent displaced by structural fuzz | **Fixed** | q05 range R@10 0.50 → 1.00; the answer lists `config/gateway.json:3` then `src/routes/register.ts:6`, then structural context. Unit test asserts the text hits lead a path query. |
| F3 no forward-path expansion | **Partial** | A flow question now asks for callees of the primary definitions (forward path first) and takes one more hop on an observable gap; `expansion-depth:2` is observed on q08. The mean q08 recall is still 0.40: the five-hop chain is cut by the existing 1.5 s expansion window and the 24-location budget, and some warm repetitions reach the callee edge while others do not. |
| F4 natural-language terms prefer generic words | **Fixed** | q10 range R@10 0.00 → 1.00 and relation P 1.00 (2/2); held-out h02 0.00 → 1.00. Unit tests assert identifier-first ordering, dropped question phrasing, `structuralLookupTerms`, and unchanged behavior for questions without identifiers. |
| F5 import nodes served as symbol evidence | **Fixed for `query` nodes** | Import and file nodes are now reference locations with no `symbol`, and are never primary (q01 shows path-only items instead of module paths as symbols). Residual: a file-level *relation* entry (an aliased call attributed to the test file) still shows the file name as the caller symbol because the relation payload carries no node kind. |
| F6 dedupe hides a real caller edge | **Fixed** | q09 range R@10 0.75 → 1.00; the `src/legacy/compat.ts:5-7` caller edge and its definition are both present. Unit test asserts a relation overlapping a definition survives dedup while a text hit overlapping a relation does not duplicate it. |
| F7 warm repetitions not item-identical | **Partial** | Selection/order now has an explicit total order (depth, fused position, path, line, id) and the expansion target list uses the fused order, not provider insertion order; a unit test reproduces a window cut and asserts it is reported as `expansion-window:<ms>`. Warm repetition sets still differ for 9 of 20 queries (before: 7 of 20). The remaining cause is provider answer order/latency — ripgrep's parallel traversal and CodeGraph's answer order under load — plus the time window; ADR-0007 §6 now claims only what is guaranteed. |
| F8 output shaping only wins on large reports | Unchanged (accepted) | Playback corpus and shaping rules untouched by this task. |

## 6. Regressions and places where `explore` still loses

- q14 (`retryBudget`) still loses to the textual baseline: 0.50 against A 1.00. An identifier-shaped
  query stays structural, and the structural provider has no node named `retryBudget`, so the
  configuration key is never searched textually. This is outside F1–F7 and was not changed.
- q08 (flow) stays at 0.40 against baselines 0.20 (B) and 0.04 (A), so it still leads, but it does
  not reach the full five-hop chain (section 5, F3).
- Relation precision for C fell 1.00 → 0.88 while recall rose 0.25 → 0.88. The old 1.00 was two
  correct edges out of two returned; C now returns the real caller edges it used to drop, plus one
  file-level entry that is not a gold caller symbol. This is an honest precision/recall trade, not
  a metric change.
- `distractor hits` is unchanged at 1 for C: `refreshSessionLegacy` no longer takes a primary slot
  but is still returned as a related definition, which is the intended F1 behavior.
- Mean estimated tokens per call rose 99 → 105 (bytes/4 estimate); more real evidence is shaped
  within the same 2,000-token budget. Held-out tokens fell 96.8 → 66.8.
- Warm item-set instability rose from 7 to 9 of 20 queries. The ordering logic is deterministic
  for identical provider answers (unit test), so this is a provider-answer effect, but it is a
  real measurement and is stated rather than hidden.

## 7. Determinism details

- Identical provider answers and a fixed clock produce the same result (unit test).
- The expansion target list is now read from the fused order, not from `Map` insertion order; this
  removed one source of order dependence between the answer and the expansion.
- A window cut is reported: `expansion-window:<ms>` appears instead of a silently smaller set. The
  cold q08 stratum reports `expansion-depth:2` and the 1.5 s window behavior is covered by a unit
  test with fake providers.
- Remaining nondeterminism is in the providers: ripgrep emits hits in traversal order (the original
  report already scored arm A as a mean for this reason), and CodeGraph answers vary in order under
  load. The observed provider limitations in the pinned run were `structural-relations` (2),
  `expansion-depth` (6), `match-limit` (4), `stale` (2), `item-budget` (2).

## 8. What the numbers do not say

No model was involved. Nothing here claims which arm an agent would use, that an agent would act
on the evidence, that an answer is better for a real task, or that any token, cost or end-to-end
saving results. Tokens are `bytes/4`, an estimate, not a tokenizer count, and no prompt or tool
overhead is included. The fixture is one synthetic TypeScript repository; provider behavior on
other languages, sizes and platforms is unmeasured. Latency is one host with warm caches and
sequential calls. The held-out corpus is five queries chosen to cover shapes, not a sample of real
tasks, and a five-query mean is coarse.

## 9. How to reproduce

```bash
node benchmarks/retrieval/run.ts --group pinned  --warm 10 --out "$(mktemp -d)/pinned"
node benchmarks/retrieval/run.ts --group heldout --warm 10 --out "$(mktemp -d)/heldout"
node --test tests/unit/intelligence/ tests/unit/benchmarks/
```

Both runners write `results.jsonl`, `report.md` and `manifest.json` to the `--out` directory,
print the same report, and remove every fixture copy they create. The gold test validates both
corpora against the fixture bytes.
