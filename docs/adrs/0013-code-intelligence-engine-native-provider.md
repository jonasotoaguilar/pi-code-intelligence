# ADR-0013: Native Code Intelligence Engine (CIE) evidence provider alongside CodeGraph fallback

- Status: **proposed** (requires owner approval; does not change language/implementation rules by itself)
- Date: 2026-12-20
- Related: ADR-0001 (TypeScript/all-TS constraint), ADR-0005 (CodeGraph transport),
  `docs/CODE_INTELLIGENCE_ENGINE_ARCHITECTURE.md`, `docs/BASH_EXPLORATION_PATTERNS.md`,
  `docs/SEARCH_BENCH_OPTIMAL_USAGE.md`.

## Summary

Build a first-party, incrementally indexed evidence layer ("Code Intelligence Engine (CIE)") behind the existing
`StructuralProvider` seam, while keeping official CodeGraph as optional fallback. MVP is
TypeScript using existing optional AST grammars and SQLite (`node:sqlite` + WAL/FTS5) with
content-addressed parsed facts and per-worktree manifests; JS/TS semantic resolution
(import/export statements, package exports, re-export/binding origins) is the first precision
tier. A Rust/native core is a later measured option requiring its own language ADR/approval.

## Context

Measured benchmark/review evidence:

- All 8 arch tasks are 8/8 at ceiling (48/48 cells, n=1). Gold facts are ~0.15–1.6 KB while native
  Bash exposures are 11–99 KB (SB up to 175–232 KB), mostly irrelevant context.
- Adoption alone is not efficiency: SB strict rule moved search usage (105 calls/8 cells) but
  increased turns/cost ($0.0496/8, 54 turns vs A $0.0359, 49 turns); cause was fragmented
  per-anchor/per-package queries, cap distrust (`limit:500` clamped to 200), reference-only results
  forcing 49 reads/122 KB, and Codemode loops (65 search calls/57 nested in one cell).
- Current tools cannot deliver several graded facts: complete multi-line import/export statements
  with specifier; binding origin across package exports/re-export chains (contract explicitly
  says direct callers only); ordered flow/edge evidence; exact path/test/alias partitions; trusted
  coverage/totals. CodeGraph also showed lock/degraded-index cases and is an external optional
  binary; its database/daemon remains useful fallback, not the only architecture.
- Market/studies converge on hybrid tiers: syntax/tree-sitter tier everywhere + compiler/SCIP/LSP
  precision where available + text/trigram search; vector/RAG is a complement, not source of truth
  for bindings/freshness. Storage: SQLite fits local MVP; DoltLite (beta, own no-WAL format,
  branch/merge/vector, native binding) and Offshoot (pre-1.0 Go copy-on-write forks of stock SQLite
  for eval attempts, no merge) do not match worktree-derived index needs; Dolt is a heavy MySQL
  server; libSQL/DuckDB/RocksDB/LMDB/redb/SlateDB each fit narrower roles.

## Candidates

| Option | Decision |
|---|---|
| A. Keep CodeGraph-only, keep improving prompt/output | **Rejected:** cannot close statement/origin/flow-fact capability gaps; prompt loops add cost/turns. |
| B. **First-party syntax + semantic evidence provider, SQLite content-addressed facts/manifests, TS-first, background indexer, CodeGraph fallback, optional Rust later** | **Proposed.** Directly targets measured missing facts, shares worktree/branch parsed facts by blob hash, keeps fallback and packaging honest, avoids premature multi-language semantic rewrite. |
| C. DoltLite/Dolt/Offshoot as primary store | **Rejected for MVP:** adds engine/native/daemon/beta complexity; Git already versions source; our needs are blob-fact reuse + worktree manifests, implementable on SQLite. Revisit with spike only for specific audit/branch-sync/vector needs. |
| D. Pure embeddings/vector/GraphRAG retrieval | **Rejected as primary:** not exact/freshness/verified-origin; add later as optional ranking/complement. |
| E. Replace CodeGraph immediately and delete integration | **Rejected:** CodeGraph remains broad-language fallback while Code Intelligence Engine (CIE) proves coverage. |

## Measured evidence

- Docs research: `docs/SEARCH_BENCH_OPTIMAL_USAGE.md`, `docs/BASH_EXPLORATION_PATTERNS.md`,
  `benchmarks/reports/unified-search-arch.md`, `benchmarks/sessions/reports/session-test-behavior.md`.
- Local constraints: ADR-0001/ARCHITECTURE line 30 all-TS/no-Rust without ADR+approval; existing
  optional native grammar packages; `node:sqlite` opener; `StructuralProvider` seam;
  keeper/worktree managed-store identity and lifecycle.
- External docs retrieved 2026-12-20: SCIP/LSIF, Zoekt, Sourcegraph, Infigraph/Travsr/Loom,
  rust-analyzer/Salsa, CodeRAG/CAST/CodexGraph/RepoGraph, SQLite WAL/FTS5, DoltLite, Offshoot,
  Dolt, libSQL/Turso, DuckDB/LMDB/RocksDB/redb/SlateDB (full links in architecture doc §12).

## Proposed decision

1. Keep `StructuralProvider` contract; introduce Code Intelligence Engine (CIE) provider behind a feature/benchmark
   arm with explicit provenance/coverage; CodeGraph and ripgrep/textual remain fallback.
2. Implement TS-first syntax tier (existing `@ast-grep/napi` grammars) for declarations, complete
   import/export statements/specifiers/bindings, calls/refs/tests; JS/TS resolver for package
   exports/re-export chains/binding origin with `verified-origin` vs `textual-candidate` labels.
3. Store parsed facts keyed by content blob hash + parser version; store per-worktree/HEAD/dirty
   manifests; SQLite WAL/FTS5; verify emitted ranges/bytes against disk; register touched roots/
   worktrees cross-cwd lazily with scope isolation.
4. Background lazy indexer/watcher per root (own children only; inotify caps/WSL fallback/backstop;
   no import-time process; cancellable; bounded RSS/queue); SQLite WAL + leases/epochs for
   multi-session; no mandatory shared daemon initially.
5. Keep one `search` tool surface with query-primary evidence operations (text, paths, symbols,
   imports/exports, callers/importers, tests, flow/impact, context/read, status); keep SB strict
   rule as adoption mechanism; do not proliferate tools/modes or promote `command`/rename without
   measured evidence.
6. Do not change implementation language to Rust now. Measure TS MVP latency/RSS/indexing first;
   if budgets fail, propose a separate language ADR for an optional prebuilt Rust/NAPI worker
   (packaging precedent: optional native deps) with TS/text fallback.

## Rejected / consequences

- Rejected: Dolt/DoltLite/Offshoot as initial store; pure vector; monolithic full-language graph
  from day one; dumping bodies/verbose footers; blocking cold queries on full indexing.
- Consequences: new provider/store/watcher code and tests; multi-session/worktree stress testing;
  JS/TS-first means other languages stay syntax/text-tier with explicit confidence; must keep
  byte-parity/default contracts and benchmark gates; some parser cold-load/TS compiler memory
  needs measurement; future Rust adds cross-platform distribution work.

## Not verified / open

No Code Intelligence Engine (CIE) code or runtime measurements yet. Spikes must prove statement extraction and
TS origin resolution on gold facts, worktree sharing/freshness/multi-session behavior, and
latency/RSS/packaging budgets before promotion or changing defaults. Storage alternatives and
vector/native options remain evaluated candidates, not adopted dependencies. Web research for
some DB queries was provider-rate-limited; facts were verified by direct fetch of official pages.
