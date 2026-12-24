# Context Engine slice-0 offline evaluation arm

Drives the lib-only `buildContext` facade (`lib/intelligence/context/engine.ts`)
offline over existing committed gold corpora, stratified by language,
family and grammar tier (plan §9/§10 slice 0). No production code or config
changes; no network, model, CIE index, or live agent.

## Run

```sh
node benchmarks/context/run.ts --report benchmarks/reports/context-buildcontext-baseline.md
node --test tests/unit/benchmarks/context/
```

`run.ts` always writes `benchmarks/context/baseline-results.json` next to
itself (override with `--json`), prints the headline, and writes the frozen
markdown baseline when `--report` is given. The provider is deterministic:
every precision/recall/F1/abstention/token figure reproduces exactly on the
same commit; only latency varies.

## What is measured

- **Corpora (committed gold only):** Stage-A retrieval gold (20 pinned + 5
  held-out queries over `benchmarks/fixtures/retrieval-repo`), CIE embedded
  gold cases (`arkts`, `razor`, `cfml`, `cfscript`, `cfquery`, `cobol`,
  `objc` — locate the exported definition), and six anchor-verified cases
  over the polyglot `benchmarks/fixtures/multilingual-repo` fixture
  (TypeScript + JSON + es/pt/ja Markdown).
- **Provider:** a benchmark-only lexical text-match provider
  (`provider.ts`). It emits `inferred` evidence regardless of language tier;
  tier labels describe the corpus language's CIE tier and never upgrade
  lexical hits to verified syntax.
- **Metrics (`metrics.ts`):** range-level precision/recall/F1 (micro pooled
  and macro per-query) vs gold, file-level precision/recall, a
  delivered∩goldUsed utilization proxy, abstention correctness, estimated
  tokens (bytes/4, labelled), wall-clock latency per case, and
  duplicated/stale delivery counts.

## What is deliberately unmeasured

Any stratum without a committed corpus — most of the 41 CIE languages, the
external Serena fixtures, the gitignored real-repo matrix, large repos,
cold/warm index strata, role profiles — plus every live-agent metric (task
outcome, adoption, billed cost, observed utilization). These are listed as
`unmeasured` in the frozen baseline; nothing here claims a win for them.

Scope: S1–S3 slice 0 only. Results: `benchmarks/reports/context-buildcontext-baseline.md`.
