# Stage A polish after T9 — q14 config-key recall and F7 repetition stability

Status: offline measurement of the same gate slice. No model call, no network, no paid inference.
The fixture (`febd016c…`), the pinned gold (`621e0471…`) and the held-out gold (`2bf5e285…`) are
byte-identical to `stage-a.md` and `stage-a-rerun.md`; no gold range, metric or runner changed.

- Host: Node v26.8.1, Linux x64 (12 CPUs), `codegraph` 1.6.5, ripgrep 16.0.0, git 2.56.1.
- This report is the delta of the two defects left open by T9: q14 (`retryBudget` recall 0.50) and
  F7 (warm repetitions not item-identical). Earlier reports are unchanged and remain the evidence
  for every other finding.

## 1. What was measured

| Step | Command | Exit | Wall time | Result |
| --- | --- | --- | --- | --- |
| Before | `node benchmarks/retrieval/run.ts --group pinned --warm 10 --out <tmp>` | 0 | 489 s | q14 range R@10 0.50; 8 of 20 queries not item-identical across warm repetitions |
| After | `node benchmarks/retrieval/run.ts --group pinned --warm 10 --out <tmp>` | 0 | 551 s | q14 range R@10 1.00; 0 of 20 queries not item-identical |
| Confirmation | `node benchmarks/retrieval/run.ts --group all --warm 10 --out <tmp>` | 0 | 536 s | 0 of 25 queries not item-identical; held-out per-query recall unchanged |
| Replay | `node benchmarks/replay/run.ts --out <tmp>` | 0 | <1 s | 38/38 cases, 0 violations, 78,751 → 76,474 bytes (unchanged) |

The retrieval runner was invoked three times in total (before, after, one confirmation), each on
fresh disposable copies it removes itself. The replay runner does not touch this change
(`lib/output` and `lib/intelligence` are separate), and its numbers are identical to the recorded
Stage A replay.

## 2. Defect 1 — q14: a configuration key was never searched textually

### Root cause

`retrieveExploration` skipped the textual provider whenever the query mode was `structural` and
the structural provider had returned *any* candidate:

```
const wantsText = intent.mode !== "structural" || !structuralUsable || state.candidates.size === 0;
```

For `retryBudget` (a bare identifier, mode `structural`) CodeGraph returns
`src/config/types.ts:5 name=retryBudget kind=property` and `src/gateway/limits.ts:2-4
name=attemptsFor kind=function`. That is a non-empty answer, so the text path never ran, and the
two sites the graph does not model — the configuration value in `config/gateway.json` and the
validation read in `src/config/load.ts` — were unreachable. The measured answer before the change
was exactly the two graph items (`src/config/types.ts:5`, `src/gateway/limits.ts:2-4`), range
recall@10 0.50.

### Rule added

The graph answers *definitions*. A property, field or parameter declaration is not a definition of
every site a token occurs at: a configuration key, a member, a string or a path can also live in
files and forms the graph does not index. `definesQueriedTerm()` in
`lib/intelligence/ranking/select.ts` reuses the existing `matchQuality` exactness rule and counts
a candidate only when an exact (case-sensitive or case-insensitive) name match is a code-entity
definition kind. `retrieveExploration` now runs the text path when that is not true:

```
const wantsText =
  intent.mode !== "structural" ||
  !structuralUsable ||
  !definesQueriedTerm([...state.candidates.values()], structuralLookupTerms(intent));
```

No query id, fixture path or gold entry is named anywhere in the rule. A symbol the graph really
defines (for example `refreshSession`, kind `function`) still answers structurally without a text
fan-out, so the change is limited to names the graph does not define.

### Before/after, q14 (config class)

| Metric | Before | After |
| --- | --- | --- |
| range recall@10 | 0.50 | **1.00** |
| file recall@10 | 0.50 | **1.00** |
| range precision@10 | 1.00 | 0.63 |
| returned items | 2 | 8 |
| estimated tokens | 16 | 64 |

The answer now contains all four gold sites (`config/gateway.json:4`, `src/config/types.ts:5`,
`src/config/load.ts:7-8`, `src/gateway/limits.ts:2`). The precision drop is the honest cost: the
same text search also returns `docs/architecture.md:6` (prose), `src/gateway/limits.ts:1` and
`src/index.ts:11` (wiring). They are reference evidence, not new gold.

## 3. Defect 2 — F7: warm repetitions changed their item set

### Root cause

Two pipeline rules let something other than the evidence decide the answer:

1. **A wall-clock expansion window.** `expand()` stopped collecting relationship edges once
   `now() + budgets.extraRetrievalMs` (1,500 ms) had elapsed. Whether a `callers`/`callees` call
   finished inside that window depended on machine load, so the same query produced edges in one
   warm run and none in the next. `q08` showed ten different item sets in ten repetitions, and the
   window cut is what the T9 report recorded as still open.
2. **Provider traversal order used as relevance.** Ripgrep returns matches in filesystem traversal
   order, and the pipeline passed that order straight into rank fusion. RRF positions therefore
   moved between runs; where the per-group limit (8) or the item budget (24) cut, a different subset
   survived. This produced the order-only and set differences in q06, q07, q10, q11, q12 and q16.
   The pipeline also asked the provider for at most 50 matches, so a term with more matches let the
   provider's traversal order choose which 50 (q12's `session`, 55 matches in the fixture).

### Rules added

1. **Elapsed time is a budget, never a selection rule.** The expansion plan is a deterministic
   count of calls (targets × directions, plus one depth-two hop on an observable gap). The soft
   1,500 ms window is gone (`extraRetrievalMs` removed from `ExploreBudgets`). Only the call
   deadline can stop the plan, and that cut is reported as `time-budget:exhausted` with partial
   completeness — it never silently returns a smaller answer.
2. **The pipeline orders text evidence itself.** `orderTextMatches()` sorts text matches by path,
   line, end line and id, and applies the pipeline's `initialCandidates` bound *after* ordering
   (reporting `match-limit:<n>` when it cuts). The provider is no longer asked for a 50-match
   window; its own bounded default pool applies, and the pipeline's candidate budget is applied
   deterministically. A provider's arrival order can no longer decide which evidence survives.

### Before/after, warm determinism (pinned 20, 10 repetitions each)

| Metric | Before | After |
| --- | --- | --- |
| queries whose graph-arm items changed across repetitions | 8 (q06, q07, q08, q10, q11, q12, q15, q16) | **0** |
| cold vs warm evidence differences | 4 (q07, q08, q11, q12) | **0** |
| confirmation run (`--group all`, 25 queries) | — | **0** |

The T9 report recorded 9 of 20 for the same metric; the exact count varies with machine load on
the old build. The after build is stable in both the pinned rerun and the 25-query confirmation.

## 4. Pinned 20, arm C, before → after

Gold-bearing queries only (17 of 20), same arms and scorer as the earlier reports.

| Metric | Before | After |
| --- | --- | --- |
| file R@5 | 0.86 | 0.89 |
| file R@10 | 0.91 | 0.94 |
| file P@10 | 0.42 | 0.39 |
| file MRR | 0.86 | 0.86 |
| range R@5 | 0.86 | 0.89 |
| range R@10 | 0.91 | 0.94 |
| range P@10 | 0.37 | 0.35 |
| range MRR | 0.86 | 0.86 |
| file R@budget | 0.94 | 0.98 |
| range R@budget | 0.94 | 0.98 |
| relation precision / recall | 0.88 / 0.88 | 0.88 / 0.88 |
| distractor hits | 1 | 1 |
| abstained (no-gold) | 3/3 | 3/3 |
| candidates per call | 9.0 | 9.3 |
| estimated tokens per call | 105.00 | 107.40 |
| cold p50 | 2,193 ms | 1,347 ms |
| warm p50 | 1,295 ms | 1,321 ms |
| warm p95 | 2,817 ms | 5,356 ms |

Per query, no recall regressed: every C cell is equal or better, and the only former loss
(q14, 0.50) now ties the textual baseline (1.00). `q08` stays at 0.40 (F3, not this task) and
`q12` stays at 0.50. All other per-query cells are unchanged.

Held-out confirmation (`--group all`): h01 0.50, h02 1.00, h03 1.00, h04 1.00 with relation
precision 0.75, h05 abstained — identical to the T9 rerun. No held-out query regressed.

## 5. Regressions and costs, stated plainly

- **Range precision@10 fell 0.37 → 0.35** (file 0.42 → 0.39), entirely inside q14's newly returned
  reference items (q14 precision 1.00 → 0.63). The trade is 0.50 → 1.00 recall on a configuration
  key; the extra prose/wiring lines are reference evidence, not primary slots.
- **Estimated tokens per call rose 105.0 → 107.4** (bytes/4 estimate) because q14 returns 16 → 64
  estimated tokens inside the same 2,000-token budget.
- **Warm p95 latency rose 2,817 → 5,356 ms.** Part of this is the change: expansion now completes
  its deterministic plan instead of being cut, and a text term can return up to the provider's own
  200-match pool instead of 50 before the pipeline cuts it. Part is run-level load: the same host
  recorded 720 ms warm p50 for identical code in the T9 rerun, and this run's own values swing by
  query (q13 2,193 → 4,632 ms, q16 1,303 → 3,237 ms, q08 2,527 → 2,276 ms). The 25-query
  confirmation run recorded warm p95 3,476 ms, so the tail is not a fixed cost of the new rules.
  Warm p50 (1,295 → 1,321 ms) and the mean over warm calls (1,450 → 1,574 ms) move much less. No
  query's recall depends on latency any more.
- **Runner wall time rose 489 → 551 s** for the same reason (more expansion calls complete, larger
  text pools are verified). The confirmation run over 25 queries took 536 s.
- Recalling the removed behavior: one existing unit test asserted the 1,500 ms window cut. It was
  replaced by tests that pin the new rule (same provider answers give the same answer at any
  elapsed time; only the call deadline cuts, and it is reported) so the suite cannot regress to
  the timing-dependent behavior.

## 6. Tests added (RED before the change, GREEN after)

`tests/unit/intelligence/retrieval/retrieve.test.ts`

- `a property or configuration key is still searched textually` — RED (text provider never called,
  config item absent); GREEN now returns `config/gateway.json`.
- `a name the graph defines as a symbol is answered without a text fan-out` — preserves the
  structural-only path for a real definition (passes before and after).
- `the same provider answers give the same answer no matter how long the providers take` — RED
  (slow fake provider was cut by the window, fast one was not); GREEN both runs do the same five
  relationship calls and are deep-equal.
- `an expansion cut by the call deadline is reported, never a silent smaller answer` — RED (the old
  code reported `expansion-window`); GREEN reports `time-budget:exhausted` with partial
  completeness and keeps the caller found before the cut.
- `text matches are ordered and cut by the pipeline, not by provider traversal order` — RED (the
  same match set in reverse arrival order produced a different answer); GREEN both orders are
  deep-equal, the retained two matches are path-ordered, and `match-limit:2` is reported.

`tests/unit/intelligence/ranking/select.test.ts`

- `definesQueriedTerm`: function/constant definitions are authoritative; property, import, file and
  containing-name matches are not; a case-insensitive exact match still counts.

`tests/unit/intelligence/support.ts` gained a `config/gateway.json` fixture file and a
`retryBudget` interface member so the property/config shape is real source, not a mock.

Evidence: the focused files failed first (`does not provide an export named
'definesQueriedTerm'`, text provider not called, reversed text order not deep-equal,
`expansion-window` instead of `time-budget:exhausted`) and pass after the change. Full unit suite
735 pass (baseline 622 in the T9 report).

## 7. What is still unexplained or open

- **F3 / q08** remains 0.40: the five-hop chain is no longer cut by a window, but the 24-location
  budget still ends the answer before the last hop (`item-budget:24`). That is a budget question,
  not this defect.
- **q12** stays 0.50: the graph has no node for the object-literal handler wiring and the textual
  evidence is a test file plus call sites, so the missing gold range is a coverage limit, not an
  ordering one.
- **Provider-side order and caps.** The pipeline no longer lets traversal order decide selection,
  but a term with more matches than the provider's own hard pool (200) would still be truncated in
  the provider's traversal order before the pipeline sees it; the fixture's largest term has 55
  matches. CodeGraph's answer order under load is also outside `lib/intelligence`. With the
  pipeline's own time and order rules fixed, no pinned query changed its set in either run.
- **Documentation is stale.** `docs/adrs/0007-explore-retrieval.md` §6 still claims expansion is
  bounded by a 1,500 ms window. `docs/` is outside this task's edit surfaces, so the ADR needs a
  follow-up edit by the parent (this report is the measured replacement for that paragraph).

## 8. How to reproduce

```bash
node benchmarks/retrieval/run.ts --group pinned --warm 10 --out "$(mktemp -d)"
node benchmarks/retrieval/run.ts --group all    --warm 10 --out "$(mktemp -d)"
node benchmarks/replay/run.ts --out "$(mktemp -d)"
node --test tests/unit/intelligence/
```

All runners write only to the `--out` directory they are given (under the OS temp directory),
print the same report, and remove every fixture copy they create.
