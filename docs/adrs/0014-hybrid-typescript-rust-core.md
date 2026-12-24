# ADR-0014 — Hybrid TypeScript + optional measured Rust hot cores

- Status: **accepted direction (owner, 2026-12-20)**; each Rust component still needs its own benchmark/package validation before shipping.
- Date: 2026-12-20
- Amends in part: ADR-0001 (TypeScript modular extension; no Rust initially), ADR-0013 (CIE; Rust was deferred) and `docs/ARCHITECTURE.md` status line.

## Summary

Keep **TypeScript as the default and integration language** for the Pi package, contracts, tools,
prompts, orchestration, telemetry, tests and fallback. Allow **optional Rust hot cores** where a
measured CPU/memory/IO/concurrency/fault-isolation benefit justifies the native artifact. Rust is
not a whole-stack rewrite: it is benchmark-gated, packaged as optional prebuilt platform modules
(NAPI or a managed worker), and always has a TS/text fallback. This applies beyond CIE to future
Context Engine components when their own measurements justify it.

## Context

- ADR-0001 chose one all-TypeScript Pi package and excluded Rust from initial scope; the owner
  approved a hybrid direction on 2026-12-20 after the Context Engine/CIE research.
- `@ast-grep/napi` and optional `@ast-grep/lang-*` already bring native Rust/tree-sitter parsing
  into the TS extension through optional dependencies. CIE's hot-path orchestration (multilang
  extraction, import/re-export resolution, manifests/indexer, query batches, watchers/worktrees)
  is currently TS and works with verified tests, but cold parsing/large-repo indexing/RSS have not
  been optimized or compared head-to-head against a native core yet (e.g. the offline harness saw
  a ~54s cold parse of the Nest cache; warm queries improved to ms/seconds after memoization).
- Rust is strong for CPU-bound parsing/graph work, memory-tight/GC-free workers, file-watching and
  batch indexing/isolated daemons, but it adds per-platform distribution (Linux/macOS/Windows,
  x64/arm64), NAPI/worker boundary design, crash/memory-ownership management, CI matrix and
  fallback obligations. Its benefits are lost if every file crosses a JSON boundary one by one.
- The Context Engine roadmap adds more data-heavy fronts (static-analysis/SARIF parsing,
  git/co-change/semantic-diff scanning, local embeddings/tokenization, large repo-map ranking)
  where the same TS-vs-Rust question applies.

## Decision

1. **TS remains the default** for:
   - Pi extension entry/factory/hooks and host integration;
   - config/schema resolution, tool descriptions/prompts/schemas, output/task shaping;
   - orchestration/context plan/ranking policy, telemetry, privacy/retention/security policy;
   - tests/benchmark runners, small transformations, provider adapters and fallbacks.
2. **Rust hot components are allowed** when they target a bounded, measurable hot path. Candidate
   surfaces (each still requires a spike/benchmark):
   - **CIE:** scan/hash/AST statement extraction for all grammars, import/re-export/binding
     resolution, content-addressed manifest/index storage, batch query execution, incremental
     indexing/watchers/worktree manifests, large-repo repo-map/ranking;
   - **Context Engine new fronts:** static-analysis diagnostics/SARIF parsing, git history/diff/
     blame/co-change scanning, semantic-diff preprocessing, local embedding/tokenizer inference
     (privacy/local-first), large context-selection/ranking batches;
   - **Not first:** rewriting Pi/tool contracts/config/UI/prompt shaping/ordinary glue in Rust.
3. **Mandatory gates for any Rust slice:**
   - **Measured benefit vs TS/current reference:** cold/warm latency (p50/p95), throughput, peak
     RSS/CPU, package/download size, cold start and fault behavior, on pinned real repos and
     multi-language fixtures; record numbers in the feature ledger. No promotion on “Rust is
     usually faster” intuition.
   - **Parity first:** same gold facts/accuracy/coverage/honest labels; no behavior/default change
     without benchmark and tests.
   - **Packaging:** optional prebuilt platform packages (precedent: `@ast-grep/napi` optional deps)
     or a managed optional worker; no mandatory cargo build; no install scripts; source/build
     paths/CI documented; missing/broken artifact falls back to TS/text with named limit.
   - **Boundary discipline:** batch/flat-buffer APIs (not per-file JSON), explicit schema/version
     handshake, cancellation/deadlines, bounded memory/queue and own-child lifecycle; no.
     network/credentials; respect authorized root/scope; do not accept shell/ambient cwd from
     callers; never signal foreign daemons.
   - **Security/legal:** license/provenance review; memory/process isolation; no secrets/private
     data in core dumps/logs; CI per-platform build/test or documented prebuilt pipeline.
4. **Migration/reversibility:** keep CIE TS reference and CodeGraph/ripgrep fallback while a Rust
   module is prototyped; add a provider/config seam behind opt-in benchmark arms; only switch a
   hot path after measured win + parity + package/fallback verifier. Removing/reverting the native
   module must leave contracts and TS fallback intact.
5. **One native shared core where possible, not one binary per feature:** prefer a single optional
   Rust worker/NAPI module exposing bounded hot-path operations for CIE and future Context Engine
   scanners over multiple bespoke daemons; module boundaries still follow provider/ports.
6. **Amendments:** ADR-0001 rule 7 (“No Rust service…”) is amended by this ADR as described above;
   all-TypeScript norm in `ARCHITECTURE.md` becomes “TypeScript default; measured optional Rust
   hot cores under ADR-0014”. Any further exception still needs an ADR/owner approval.

## Candidates / proposed spikes (in order)

1. **CIE hot-core spike:** TS reference vs Rust native implementation of the hottest measured
   operations (likely scan/hash + AST extraction + manifest/index batch; then import resolver/
   query), using existing pinned repos/fixtures and the offline compare harness. Decide NAPI vs
   managed worker/stdio protocol and SQLite access (rusqlite vs existing schema); measure
   cold/warm query p50/p95, indexing throughput, RSS ceiling, package size and fallback.
2. **Context Engine scanners spike:** if CIE proves the shared worker boundary, evaluate Rust for
   static diagnostics/SARIF + git/diff/co-change/ranking batches (same worker) vs TS; keep
   adapters/gates and scopes.
3. **Embeddings/tokenizer spike (optional P6):** only if local semantic retrieval proceeds; compare
   Rust local inference/tokenization vs TS/native alternatives for size/RSS/privacy.
4. **No cargo build required for users:** optional platform artifacts; TS fallback always tested.

## Consequences / trade-offs

- Slight CI/package complexity for platform binaries (only once native modules are shipped);
  source/build cache and reproducible prebuilt release process required.
- Clear performance ceiling improvements possible for CIE/Context Engine hot paths without
  rewriting the Pi integration or prompt/contract layer.
- Risk of TS/native behavior drift → parity vectors/gold tests and TS fallback required per slice;
  Rust work must be benchmarked, not assumed.
- Future Context Engine features get a principled path to Rust where they are CPU/memory-heavy,
  while remaining optional and reversible.

## Not verified yet

No Rust CIE/Context Engine implementation or head-to-head benchmark has been run yet; this ADR
records the owner direction and gates. The first spike must produce numbers before any native
artifact is adopted or any CIE TS code is replaced.
