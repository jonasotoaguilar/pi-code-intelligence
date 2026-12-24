# Context Engine audit findings: correction and improvement plan
Branch `feat/context-engine-audit-fixes` from `27da50b` (main after PR #110). Authorized implementation of audit findings; one PR, merge authorized by standing owner instruction.

## Specs

- S1. "Realiza una auditoria/review del estado actual de la aplicación, cada agente con un frente, legibilidad, mantebililidad/escalabilidad, optimización, seguridad"
- S2. "Si encuentran findings establece un plan de corrección y mejoras y comienza a implementarlo"
- S3. Preserve architecture/gates/default-off behavior and existing honesty contracts while fixing confirmed defects; no new dependencies/models/tools/servers/auto-execution unless strictly required; docs/ADRs kept accurate.

## Plan (prioritized from audit)

- P0/P1 Security/correctness:
  - T1a Require trusted workspace (or clearly untrusted quoted framing) before project-context rules/docs are injected as authoritative prompt sections (`lib/intelligence/context/project-wiring.ts`, `lib/pi/index.ts`); tests.
  - T1b Activity cutoff: use committer timestamp (`timestampMs`) consistently for search/cutoff verification (not author date); forged author-date must not bypass cutoff; tests (`lib/intelligence/activity/service.ts`).
  - T1c `session_tree` must clear pending visibility/context state and refresh scope/branchId so stale visibility cannot be revived; tests (`lib/pi/hooks/visibility.ts`, `lib/pi/index.ts`).
  - T1d Invalid cutoff (`before` unparsable) must fail closed (`cutoff-violation`/unavailable), never mean no cutoff; tests (`service.ts`).
- P2 Correctness/optimization/maintainability:
  - T2a Bound `DeliveredFunctions` cache (FIFO cap) consistent with siblings; tests.
  - T2b Unify render completeness (`stopLine` and footer share same complete predicate requiring no limits/unresolved/truncated); test.
  - T2c Watcher failure/dead must not keep serving held/fresh evidence indefinitely; provider gate/manager freshness reflects watcherError/not-watching; test.
  - T2d Bound provider workspace entry cache (LRU/size cap) and avoid unbounded accumulation across workspaces/worktrees/head revisions; test.
  - T2e Typed gate seam on structural provider contract instead of untyped Object.assign cast; compile-time/test check.
  - T2f Derive `PROJECT_TIGHTEN_ONLY_PATHS` gates from feature keys with explicit allowlist + completeness test.
  - T2g Byte-accurate caps for prompt volatile/project sections (Buffer.byteLength/subarray, not character slice); test multibyte.
  - T2h `CommandRunner`/exec: process-group or descendant termination on timeout/abort where safe; tests; CodeGraph MCP client bounded buffer + minimal env even if runtime disabled; tests.
- P3 remaining (document/queue): extra session caps/optimizations (incremental stat fast-path reconsideration preserving byte honesty, provider/project doc per-query tokenization caching, hook duplication extraction, bash workdir/scope policy and full trust model limitation documentation, flaky-test hardening).

## Tasks

- T1 — S2: P0/P1 security+correctness fixes (project trust framing, activity committer cutoff, session_tree visibility/scope, invalid cutoff fail-closed) with regression tests. Risk item 2/3. **Done — `5dad8e3`.**
- T2a — S2: delivered cache FIFO bound, shared complete predicate in render Stop/footer, UTF-8 byte-safe prompt caps. **Done — `8b5f74b`.**
- T2b — S2: provider cache LRU (4 entries), dead/failed watcher forces rebuild instead of held reuse, typed gate seam on `StructuralProvider`, derived `PROJECT_TIGHTEN_ONLY_PATHS` from feature schema keys with explicit legacy allowlist, `CommandRunner` process-group termination, CodeGraph MCP minimal env + bounded stdout buffer. **Done — `f189d0d`.**
- T3 — S1/S2: docs/audit findings record (`docs/audits/context-engine-audit-2026-12.md`); full gates + independent verification; PR/merge. In progress.

## Log

- L1 — 2026-12-24: Four parallel audits (legibility/maintainability, correctness/tests, scalability/optimization, security/trust) produced findings summarized above; user asked to establish a correction/improvement plan and start implementing.
- L2 — 2026-12-24: T1 implemented and committed `5dad8e3`: project rules/docs inject nothing authoritative in untrusted workspaces (`projectTrusted` required; regression test); activity search/get cutoff uses committer timestamp and invalid cutoff fails closed; `session_tree` clears pending visibility evidence and validates no stale `present`; targeted suites service/visibility/index pass 141/141 + typecheck. T2a committed `8b5f74b`: DeliveredFunctions bounded (512 files/512 blocks FIFO) with test; render Stop/footer share `isCompleteResult`; prompt volatile/project caps use UTF-8 byte-safe truncation; focused 79/79 + typecheck.
- L3 — 2026-12-24: T2b committed `f189d0d`: provider workspace cache LRU bounded to 4 entries; watcher-error limits mark manager moved and disable held reuse; `StructuralProvider` carries typed testIntelligence/semanticIntelligence gate seam (no cast); `PROJECT_TIGHTEN_ONLY_PATHS` derived from feature schema keys minus explicit legacy allowlist; CommandRunner detaches POSIX process group and kills `-pid` with child fallback; CodeGraph proxy uses minimal inherited env and 1 MiB stdout cap. Focused contracts/retrieval/provider/exec suites 426/426 + typecheck 0. P3 items recorded as deferred in audit report; T3 ongoing.
