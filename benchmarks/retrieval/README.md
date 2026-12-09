# Stage A retrieval benchmark (L2)

Pinned queries with manually verified gold evidence, run through three retrieval arms with the
same queries and the same token budget. This is offline, credential-free evidence: no model call,
no network, no paid inference.

## Run

```bash
node benchmarks/retrieval/run.ts --warm 10 --out "$(mktemp -d)/retrieval"
```

`--out` defaults to a fresh temp directory; the runner writes `results.jsonl`, `report.md` and
`manifest.json` there and prints the report. `--only <substring>` narrows the run to matching
query ids, `--warm <n>` sets the warm repetitions per query (default 10), and `--group` selects
one corpus: `pinned` (the twenty Stage A queries, the default), `heldout` (the five queries
written after the Stage A report) or `all`. Corpora are always scored separately.

```bash
node benchmarks/retrieval/run.ts --group heldout --warm 10 --out "$(mktemp -d)/heldout"
```

The runner only ever measures disposable copies of `benchmarks/fixtures/retrieval-repo` created
with `mkdtemp` under the OS temp directory, behind `assertTempPath`. It never reads, indexes or
writes a real checkout's `.codegraph` directory, and it removes every copy it creates.

## Fixture

`benchmarks/fixtures/retrieval-repo` is a synthetic TypeScript project (35 `.ts` files plus
config, JSON and Markdown) built for this measurement, per BENCHMARKS §2:

- a real multi-hop call chain: `handleRequest` → `requireSession` → `refreshSession` →
  `rotateToken` → `TokenStore.put`;
- alias imports (`import { refreshSession as refresh }`) and a deprecated duplicate
  (`refreshSessionLegacy`);
- string-dispatched handlers (`handlers["session.refresh"] = refreshHandler`) and a route table;
- a protocol literal (`x-gw/2.3`) and a header name (`x-gw-session`) that are not symbols;
- `codegraph.json` `exclude: ["src/generated/"]`, so `src/generated/protocol.generated.ts` stays
  in the checkout but out of the graph; `ignore.txt` states the same list for a human reader and
  the unit test asserts they agree. No `.gitignore` hides the file from ripgrep;
- an ambiguous symbol (`normalize` in two modules), duplicate test names in two files
  (`rejects expired sessions`), the same symbol in production and test (`createSession`), and
  lexical false positives in comments, docs and an error string.

## Gold

`gold.ts` holds the pinned 20 queries plus a separate `HELDOUT_QUERIES` group of five written
after the Stage A report and never used to tune a rule. The pinned queries cover the BENCHMARKS §2 groups (locate, literal, flow, impact,
code2test, ambiguous symbol, config/protocol string, stack trace, natural language, no-gold) and
each query states why its evidence is the answer. Every range is a file plus inclusive lines and
an anchor string. `tests/unit/benchmarks/gold.test.ts` re-reads the fixture bytes and fails if a
range leaves its file, loses its anchor, or if a no-gold query gains evidence. Three queries have
no gold at all: the correct answer there is an abstention.

## Arms

An arm sees only the query string. The gold corpus is used by the scorer after the call.

| Arm | What it is |
|---|---|
| A | Native-style textual baseline: ripgrep over the query's terms, as an agent would triage grep output. Reported as the better of **two** extractions (see below), which makes it an oracle-selected upper bound; both extractions are also reported separately. |
| B | Conventional CodeGraph exposure: `codegraph query` per term (limit 20), then `codegraph callers` for the first symbol returned. No fusion, no ranking, no budget-aware shaping beyond cutting the rendered list at the shared budget. |
| C | The `explore` pipeline from `lib/intelligence`, composed exactly as `lib/pi/index.ts` composes it: same providers (`createCodegraphProvider({allowLazyIndex: true, syncTimeoutMs: 20000, statusTimeoutMs: 5000, queryTimeoutMs: 10000})`, `createRipgrepProvider()`), same default budgets, same lazy-index policy, `retrieveExploration` + `formatExploreResult`. |

Textual extractions for arm A:

- `identifier` (extraction 1): split the query on whitespace and shell punctuation, keep
  identifier-like tokens (dotted names whole, path tokens also split into segments), drop
  stopwords and 1-character pieces, at most 4 terms.
- `literal` (extraction 2): a quoted value or a single token is searched literally, a pasted stack
  trace contributes its frame symbols and paths, and free text becomes its keywords, at most 4
  terms.

Arm A ranks the union of hits by the number of query terms matched on that line (descending),
then by discovery order (the order ripgrep printed them). Each hit line is rendered as
`path:line: text`.

## Metrics and scoring

Per BENCHMARKS §5, computed separately at **file level** and **range level**:

- `recall@k` = gold items found in the first `k` items / total gold items.
- `precision@k` = relevant retrieved items in the first `k` / items retrieved in the first `k`.
  At file level each distinct file counts once.
- `MRR` = mean reciprocal rank of the first item matching any gold evidence.
- `token-budgeted recall` = the same recall over the prefix whose cumulative estimated cost stays
  inside the shared budget (2,000 estimated tokens, `bytes/4`, labeled an estimate).
- relation precision/recall for impact queries, over verified caller/callee pairs.
- abstention for no-gold queries: `correct` only when the arm returned nothing.
- distractor hits: returned items naming a declared near-miss symbol (for example the deprecated
  duplicate).

An item matches a gold range when it is in the same file and the two inclusive line ranges
overlap. A one-line grep hit inside a function body therefore matches that function's range.

Reported `k` values are 5, 10 and the budget prefix; `@24` is an extra diagnostic. File and range
levels are never averaged together.

## Strata

- **Cold**: a fresh copy of the fixture per query. Arm C measures one call on a copy with no
  index (its lazy `codegraph init` runs inside the timed call); arm B measures `codegraph init`
  plus its first query on its own unindexed copy, so neither arm borrows the other's index.
  Arm A measures the same fresh copy with no index at all.
- **Warm**: one indexed copy, and both arms run `--warm` repetitions per query. Warm latency is
  reported as pooled p50/p95 over those runs; the first warm run supplies the items that metrics
  score. Repetitions are compared for item-identical output and the result is printed.

## Not measured

No model is involved: nothing here says which arm an agent would use, whether it would act on the
evidence, or what it would cost. Tokens are estimated as `bytes/4`, not tokenized. One synthetic
repository is used, so provider behaviour on other languages and layouts is unmeasured. Latency is
one host with warm filesystem caches; it is not a throughput benchmark.
