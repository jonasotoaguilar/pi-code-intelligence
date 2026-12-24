# ADR-0013: Native Code Intelligence Engine (CIE) evidence provider alongside CodeGraph fallback

- Status: **proposed** (requires owner approval; does not change language/implementation rules by itself)
  — *annotated after implementation; see “Current status” at the end, which supersedes the proposed-state claims below where they conflict. The original text is preserved as history.*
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

## Current status (annotation, added after implementation)

What **shipped** (and is the default):

- CIE is implemented in TypeScript per the proposed decision and is the only
  active structural provider (`providers.structural: "cie"` is the default;
  `"none"` composes no structural provider). There is no fallback structural
  provider in production composition.
- Statement/origin resolution shipped beyond the TS-first MVP: a pure JS/TS
  resolver plus a multilang resolver graph and syntax tier for the languages
  listed in `docs/CODE_INTELLIGENCE_ENGINE_ARCHITECTURE.md` §6; JSON/YAML
  relationship queries remain honest typed `unsupported`.
- Storage shipped as designed: one default global SQLite store (`node:sqlite`,
  path configurable via `PI_CIE_INDEX_STORE` or a manager `storePath`) with
  content-addressed `blob_facts` shared across worktrees (committed facts are
  reused on later loads; concurrent cold worktrees may both parse the same blob
  once before dedupe to one fact row at commit — and the persisted facts embed
  source-derived statement/declaration/call text slices, signatures, identifiers
  and paths, so the store is not hashes-only and must be treated as holding
  source-derived text) and per-workspace
  manifests with monotonic revisions; an identical-entry manifest replace is a
  no-op that keeps the stored revision. Multi-language facts are **not**
  persisted in the store (reparsed per build, per-process cache).
- Freshness shipped further than proposed: production composition enables
  manager `fs.watch` watching (an explicit `start()` watches all
  then-registered workspaces, and a workspace newly registered after the
  manager has started is watched on registration; but an implicit start
  via a first refresh watches only the refreshed workspace — a previously
  registered other workspace stays unwatched until its own successful
  refresh, an explicit `watch()`, or a later explicit `start()`;
  recursive preferred with non-recursive fallback; the watcher ignores
  the manager's own store DB/sidecars even inside the watched root),
  proven edit/write/rewrite results and possible-mutation successful
  bash results (resolved target workdir; provably read-only single
  commands skipped — for Git the allowlist is deliberately minimal: only safe non-verbose `git status` in recognised forms and the exact `git branch --show-current` are provably read-only (verbose `-v`/`--verbose` status, which can emit patch output, counts as a possible mutation), and every other git command (`git diff`/`git show`/`git log` in every form, with or without `--no-ext-diff`/`--no-textconv`, `--check`, pickaxe `-S`/`-G`, line-history `-L`, `--binary`, `--output` tricks, …) counts as a possible mutation, since repo config (`diff.external`, `diff.<driver>.textconv`) or gitattributes can make the diff machinery execute a configured external diff/textconv driver and Git's option surface is too large to prove safe forms soundly; a debounced false-positive freshness note is accepted by design — never a missed write) note the primed workspace,
  and the provider warm cache is gated by the on-disk HEAD token **and**
  by manager pending/refreshing/stale state plus store manifest revision
  — a manager-driven miss reuses the manager's held fresh snapshot
  instead of a second scan only on an exact-key hit whose recorded disk
  HEAD token still equals the token read at build attempt 1 (plus a
  fresh held snapshot at the current store revision), while a cold/key/
  HEAD-token miss, any HEAD-change retry, and `synchronize` always force
  a scan. See `docs/CIE_WORKSPACE_SCENARIOS.md` for the scenario matrix.

What remains **not implemented** (proposed-decision items that did not ship):

- **SQLite WAL + leases/epochs for multi-session** (decision 4): no leases,
  epochs, lock files, or shared daemon exist. Coordination is WAL requested
  at open + `busy_timeout` + `BEGIN IMMEDIATE` transactions + manifest
  revision detection. Cross-process contention beyond the busy timeout is
  bounded by typed failures and is not spawned-process stress-proven.
- **Poll backstop in production:** the manager supports `pollIntervalMs`, but
  production composition does not configure it; watcher + mutation notes +
  per-ref byte verification carry freshness, with the documented gap that a
  watcher-missed external edit may delay discovery of brand-new symbols.
- **Rust/native core** (decision 6): not implemented under this ADR; it
  remains gated by ADR-0014's measured benchmark/security criteria.
- **Automatic fact garbage collection:** superseded blob facts are removed
  only by an explicit prune store call, which production never runs.

The “Not verified / open” section above is retained verbatim as the record of
what was unproven at proposal time; the shipped behavior and its tests are
documented in the architecture doc and the scenario matrix instead.
