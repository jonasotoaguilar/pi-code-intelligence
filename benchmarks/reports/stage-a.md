# Stage A evidence — retrieval (L2) and output replay

Status: offline measurement of the G0 gate slice. No model call, no network, no paid inference.
Everything below was measured on disposable copies of a committed synthetic fixture; the runners
remove every copy they create.

- Date of the recorded run: 2026-12-08
- Host: Node v26.8.1, Linux x64 (12 CPUs), `codegraph` CLI 1.6.5, ripgrep 16.0.0, git 2.56.1
- Retrieval runner wall time: 535 s (`node benchmarks/retrieval/run.ts --warm 10`)
- Replay runner wall time: 0.7 s (`node benchmarks/replay/run.ts`)
- Unit suite: 605 tests pass on Node 26.8.1 and on Node 22.23.4 (`PATH=~/.local/share/mise/installs/node/22.23.4/bin:$PATH npm test`)

## 1. Method

Two separate measurements, both reproducible from the committed files:

1. **Retrieval.** 20 pinned queries with manually verified gold evidence through three arms, with
   the same queries and the same 2,000 estimated-token budget. The fixture is
   `benchmarks/fixtures/retrieval-repo` (35 `.ts` files plus config/JSON/Markdown): real call
   chains, alias imports, string-dispatched handlers, a protocol literal and a header that are not
   symbols, a generated file excluded from the graph, an ambiguous symbol in two modules, duplicate
   test names, a deprecated duplicate, and lexical false positives in docs/comments. Gold,
   per-query rationale and the metric definitions live in `benchmarks/retrieval/{gold,metrics}.ts`;
   the arms are documented in `benchmarks/retrieval/README.md`.
2. **Replay.** 38 saved outputs through `shapeBashResult` and through the real `tool_result` hook
   plus a session recall store in a temp agent directory. Captured Git output comes from throwaway
   repositories, Vitest output is reused read-only from `tests/fixtures/outputs/vitest`, the rest
   is hand-made. No archived script is executed. See `benchmarks/replay/README.md`.

Hashes of the exact inputs (printed by both runners):

- fixture sha256: `febd016cc32ac0362d283d74be0f2fc7c0f099c8ac5ae196e2706ceb77fe6ba9`
- gold corpus sha256: `621e0471a5b8bf236af406573455008b41790eb9cb16bcde33144464a1becad2`

Arms: **A** = native-style textual baseline (ripgrep over the query terms, ranked by term matches;
reported as the better of two documented extractions, so it is an oracle-selected upper bound,
with both extractions also shown); **B** = conventional CodeGraph exposure (`query` per term, then
`callers` of the first symbol, no fusion/ranking/budget shaping); **C** = the `explore` pipeline
composed exactly as `lib/pi/index.ts` composes it, with the production default budgets.

An item matches a gold range when it is in the same file and the two inclusive line ranges
overlap. File level and range level are reported separately, and similarity is never averaged
across them. Latency is per call on one host with warm filesystem caches.

## 2. Retrieval: file level and range level

Gold-bearing queries only (17 of 20). "R@k" = recall at k, "P@10" = precision at 10, MRR = mean
reciprocal rank of the first gold hit. `R@budget` uses the shared 2,000-token prefix. Relation
P/R cover the two impact queries with verified caller/callee pairs. Latency in ms.

| Arm | file R@5 | file R@10 | file P@10 | file MRR | range R@5 | range R@10 | range P@10 | range MRR | file R@budget | range R@budget | relation P | relation R | distractor hits | abstained | candidates/call | est. tokens/call | cold p50 | warm p50 | warm p95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A (best of two, oracle-picked) | 0.58 | 0.79 | 0.29 | 0.41 | 0.52 | 0.73 | 0.21 | 0.35 | 0.99 | 0.91 | n/a | 0.00 | 0 | 3/3 | 20.2 | 447 | 0 | 15 | 75 |
| B (CodeGraph only) | 0.69 | 0.78 | 0.42 | 0.68 | 0.53 | 0.70 | 0.33 | 0.63 | 0.81 | 0.81 | 0.46 | 0.88 | 1 | 2/3 | 17.1 | 235 | 1070 | 431 | 1305 |
| C (`explore`) | 0.74 | 0.79 | 0.36 | 0.68 | 0.71 | 0.77 | 0.32 | 0.67 | 0.88 | 0.85 | 1.00 | 0.25 | 1 | 3/3 | 8.1 | 99 | 1786 | 1376 | 3799 |

The textual baseline without the oracle pick, so a reader can see how much the "best of two"
flatters arm A:

| Arm | file R@10 | range R@10 | range P@10 | range MRR | abstained | est. tokens/call | warm p50 | warm p95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A / identifier extraction | 0.69 | 0.62 | 0.18 | 0.36 | 3/3 | 488 | 13 | 70 |
| A / literal extraction | 0.77 | 0.70 | 0.30 | 0.40 | 2/3 | 498 | 15 | 80 |

### Per-query appendix

Cells are `file recall@10 / range recall@10`; `A` is the oracle-picked best of the two textual
extractions. Relation cells are `precision (correct/returned)`.

| Query | Group | Gold ranges | A | B | C | rel P B | rel P C | abstain B | abstain C |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| q01-locate-refresh-session | locate | 1 | 0.20/0.20 | 1.00/1.00 | 1.00/1.00 | — | — | — | — |
| q02-locate-production-vs-test | locate | 1 | 0.40/0.40 | 1.00/1.00 | 1.00/1.00 | — | — | — | — |
| q03-locate-deprecated | locate | 1 | 1.00/1.00 | 1.00/1.00 | 1.00/1.00 | — | — | — | — |
| q04-literal-protocol | literal | 2 | 1.00/1.00 | 0.00/0.00 | 1.00/1.00 | — | — | — | — |
| q05-literal-route | literal | 2 | 1.00/1.00 | 0.50/0.50 | 0.50/0.50 | — | — | — | — |
| q06-literal-header | literal | 1 | 1.00/1.00 | 1.00/1.00 | 1.00/1.00 | — | — | — | — |
| q07-string-dispatch | literal | 2 | 1.00/1.00 | 1.00/1.00 | 1.00/1.00 | — | — | — | — |
| q08-flow-natural-language | flow | 5 | 0.06/0.04 | 0.20/0.20 | 0.40/0.40 | — | — | — | — |
| q09-impact-callers-refresh | impact | 4 | 0.33/0.30 | 1.00/0.25 | 1.00/0.75 | 0.43 (3/7) | 1.00 (2/2) | — | — |
| q10-impact-rename-rotate | impact | 2 | 1.00/1.00 | 1.00/0.50 | 0.00/0.00 | 0.50 (2/4) | n/a | — | — |
| q11-code2test-validate | code2test | 2 | 1.00/1.00 | 1.00/1.00 | 1.00/1.00 | — | — | — | — |
| q12-code2test-handler | code2test | 2 | 0.40/0.40 | 0.00/0.00 | 0.00/0.00 | — | — | — | — |
| q13-ambiguous-symbol | ambiguous | 2 | 1.00/1.00 | 1.00/1.00 | 1.00/1.00 | — | — | — | — |
| q14-config-key | config | 4 | 1.00/1.00 | 0.50/0.50 | 0.50/0.50 | — | — | — | — |
| q15-stack-trace | stack-trace | 2 | 1.00/1.00 | 1.00/1.00 | 1.00/1.00 | — | — | — | — |
| q16-natural-language | natural-language | 2 | 1.00/0.00 | 1.00/1.00 | 1.00/1.00 | — | — | — | — |
| q17-locate-dispatch | locate | 1 | 1.00/1.00 | 1.00/1.00 | 1.00/1.00 | — | — | — | — |
| q18-no-gold-refund | no-gold | 0 | — | — | — | — | — | no (21 items) | yes |
| q19-no-gold-kafka | no-gold | 0 | — | — | — | — | — | yes | yes |
| q20-no-gold-saml | no-gold | 0 | — | — | — | — | — | yes | yes |

## 3. Where `explore` loses or ties (stated plainly)

Ties with the better baseline on range recall@10: q01, q02, q03, q04, q06, q07, q11, q13, q15,
q16, q17 (11 of 17 gold queries; on most of them every arm reaches 1.00).

`explore` loses on:

| Query | Group | A range R@10 | B range R@10 | C range R@10 | C precision@10 |
| --- | --- | --- | --- | --- | --- |
| q05-literal-route | literal | 1.00 | 0.50 | 0.50 | 0.10 |
| q10-impact-rename-rotate | impact | 1.00 | 0.50 | 0.00 | 0.00 |
| q12-code2test-handler | code2test | 0.40 | 0.00 | 0.00 | 0.00 |
| q14-config-key | config | 1.00 | 0.50 | 0.50 | 1.00 |

It also loses narrowly on q08 (flow: 0.40 against 0.20/0.04) only because the bar is low: the
chain has five hops and `explore` returns two of them. On q01 and q02 the textual baseline is
badly hurt by prose/comment matches (0.20 and 0.40), which is the noise `explore` removes.

What the numbers do **not** support: no claim that `explore` answers a real task better, that an
agent would act differently, or that any token or cost saving results. The metrics measure ranked
evidence against manually verified ranges; they say nothing about model behaviour.

## 4. Determinism and strata

- **Cold**, arm C (first call on an unindexed copy, lazy `codegraph init` inside the call): recall
  was identical to warm for 16 of 17 gold queries. Cold p50 1786 ms against warm p50 1376 ms, so
  index creation plus first-query cost is about 0.4 s on this fixture (34 files in the index).
- The one cold/warm recall difference was q10 (0.50 cold, 0.00 warm); that query's intent is
  misresolved (see F4) and the arm's answer there is provider fuzz, so the difference is not about
  the index.
- Warm repetitions: the graph arms produced non-item-identical sets for 7 of 20 queries during the
  sustained run (q06, q08, q09, q11, q12, q15, q16). Idle spot checks with five repetitions on the
  same query were stable, so this is load- or timing-dependent, not a different index. It is
  recorded as finding F7.
- Textual baseline repetitions differed in item order for 18 of 20 queries (largest range recall@10
  spread 1.0): ripgrep's parallel traversal order decides which hits fill the first ten slots. Arm
  A is therefore scored as the **mean over its 10 repetitions**, not one ordering.
- Provider limitations observed by arm C across the run: `expansion-depth:2` (6), truncated or
  failed relation calls (`structural-relations`, 4), `match-limit:50` (4). No provider crash, no
  timeout of the whole call.

## 5. Replay results

38 cases, 78,751 → 76,474 model-visible bytes and 19,702 → 19,132 estimated tokens overall.

| Strategy | Cases |
| --- | --- |
| original (bytes kept) | 32 |
| rendered | 6 |

Fallback reasons: `not-smaller-than-original` 12, `command-not-adapted` 4,
`adapter-not-recognized` 9 (long-format log, empty repository, ANSI, an unexpected FAIL line in two
hand-made layouts, no test files, and the timeout, abort and 127 texts), `shape:opaque` 3,
`empty-output` 2, `shape:list` 1, `shape:pipeline` 1.

Hard invariants, all **zero violations** across the 38 cases:

`expected-rendering-missing`, `unexpected-rendering`, `lost-exit-state`,
`unknown-exit-turned-success`, `lost-failure`, `lost-diagnostic`, `lost-suite-failure`,
`wrong-counts`, `claimed-exhaustive-totals`, `altered-opaque-output`, `phantom-recall-reference`,
`recall-reference-missing`, `display-omission-missing`, `recall-bytes-mismatch`.

Display truncation and recovery (the two cases past the 2000-line display limit):

| Case | Stored bytes equal the captured bytes | Final line recovered through recall with exact number and bytes |
| --- | --- | --- |
| `git-status-2400-entries-display-cut` | yes | yes |
| `seq-3000-display-cut` | yes | yes |

Notable per-case facts: a failed Vitest report behind exit 0 keeps its failure (`vitest-failed-report-exit-zero`);
a list ending in `echo done` keeps both the failure and the zero the host reported
(`list-semicolon-exit-zero`); a partial capture keeps the failure and claims no totals; every
compound, pipeline, redirect, background and unknown output stayed byte-identical; a timeout and
an abort capture never became a success.

## 6. Findings about current `lib/` behaviour

Measured, not fixed here (lib is out of this task's edit surface):

- **F1 — primary slots go to near-miss definitions.** For `refreshSession`, `explore` lists
  `refreshSessionLegacy` as a *Primary implementation* with full source, above every caller. The
  primary reservation (`lib/intelligence/ranking/select.ts`, `matchesTerm`) accepts a name that
  merely contains the term, so the deprecated duplicate and the compatibility wrapper consume
  primary slots. Recall is unaffected; the reader's first two lines are the wrong two.
- **F2 — a literal/path intent is displaced by structural fuzz.** For `/v2/session/refresh` (a
  file-path intent, mode `textual`) the two authoritative text hits are at ranks 10 and 11, behind
  nine structural items: two loose symbol matches (`refreshSession`, `refreshSessionLegacy`), three
  caller edges and four import nodes. Range recall@10 0.5, precision@10 0.10. `retrieve.ts` runs the structural search whenever the query has terms, and
  RRF gives that list the same weight as the literal text list, so the intent does not reserve the
  top of the answer.
- **F3 — no forward-path expansion.** `expand()` only asks for `callers`, so a flow question is
  cut at the entry it reached. The verified five-hop chain behind q08 (handleRequest →
  requireSession → refreshSession → rotateToken → put) is returned as two items.
- **F4 — natural-language term extraction prefers generic words over the identifier.** For
  "what breaks if I rename rotateToken?" the resolver returns
  `["breaks", "if", "rename", "rotateToken"]`, and with `maxTerms: 2` the structural lookups are
  `breaks` and `if`; `rotateToken` never appears in the answer (recall 0.00 where both baselines
  reach 0.5–1.0). The same query is the only cold/warm
  recall difference and one of the unstable repetitions.
- **F5 — CodeGraph import nodes are served as symbol evidence.** `codegraph query refreshSession`
  returns import nodes whose "name" is `../session/refresh.ts`; `explore` and the conventional arm
  both present them as items (four of them in q01, symbol = module path). They are reference noise
  that looks like a symbol, and they interact with range dedupe.
- **F6 — dedupe can hide a real caller edge.** In q09 the caller relation at
  `src/legacy/compat.ts:6` overlaps the `legacyRefresh` symbol already kept for
  `src/legacy/compat.ts:5-7`, so the dedupe drops the edge: the Caller group reports 2 of the 3
  real production callers, and the aliased call in `tests/session/refresh.test.ts` is unreachable
  for the graph at all (CodeGraph does not resolve the alias).
- **F7 — repeated identical queries are not item-identical under load.** 7 of 20 queries changed
  their item set across 10 warm repetitions (graph arms), which contradicts the claim in
  ADR-0007 §6 that identical input gives an identical answer. Root cause not established here; the
  candidates are the 1.5 s expansion window and provider `status`/`sync` timing.
- **F8 — output shaping only wins on large reports.** 12 of 38 replay cases were refused as
  `not-smaller-than-original`; for `git log --oneline` and short `git status` the labelled form is
  always larger, so those commands always keep their original bytes. This is safe, not a defect,
  but it bounds what the Git adapters can save.

## 7. Limitations

- One synthetic repository, 42 files, TypeScript only. Provider behaviour on large trees, other
  languages, monorepos and generated SDKs is unmeasured.
- Gold ranges were written by reading the fixture, and the fixture was written for this benchmark;
  it is realistic but not a sample of real code. Each gold item is a range, not a symbol identity,
  so "the right file and a plausible line" can match.
- Arm A is an oracle-selected upper bound (best of two extractions per query) and its baseline
  output semantics differ from the graph arms (line hits carry no symbol identity, which is why the
  distractor metric reads 0 for it while B and C read 1).
- The conventional CodeGraph arm is one reasonable scripted agent flow, not the only one; a human
  using the CLI could ask different questions.
- Tokens are `bytes/4`, an estimate, not a tokenizer count. No prompt, schema or tool-list overhead
  is included, and the two rendered answers differ in shape, not only in size.
- Latency is one host with warm caches, sequential calls; it is not a throughput or concurrency
  benchmark. The warm repetition instability above means latency tails include machine load.
- The replay corpus is saved text: it shows that parsers keep the facts, not that a model reads the
  result correctly, and not that a later action changes. No archived command was re-executed.
- Unmeasured in this stage: any model behaviour, cost, end-to-end savings, L3 interface effects,
  L4 agent tasks, Python/Rust/Go fixtures, non-Linux platforms, recall retention across sessions,
  and the interaction between `explore` and native `read`/`grep`.

## 8. How to reproduce

```bash
node benchmarks/retrieval/run.ts --warm 10 --out "$(mktemp -d)/retrieval"   # ~9 min
node benchmarks/replay/run.ts --out "$(mktemp -d)/replay"                   # ~1 s
node --test tests/unit/benchmarks/                                         # metrics, gold, replay
```

Both runners write `results.jsonl` (per-query and per-case records), `report.md` and a manifest to
the `--out` directory, which defaults to a fresh temp directory. Nothing is written to the
repository, and no run indexes a real checkout.
