---
title: 0021 — Verification context
owner: TBD
sources:
  - docs/features/context-engine/states.md
  - lib/context/evidence/verification-context.ts
  - lib/pi/hooks/bash-result.ts
verified: 8387890
status: current
---

# 0021. Verification context

- **Status:** accepted — implemented behind a default-off gate
- **Date:** 2026-12-24
- **Deciders:** TBD
- **Affects:** module 6 (verification evidence states); bash-result hook observation;
  benchmarks (bench-only CF arm)

## Context

Agents re-run the same checks repeatedly because nothing remembers which verifications
already ran, on which code state, with what outcome. The package already captures tool
results, but verification-shaped evidence (exit codes, kinds, freshness) had no model:
records could not express completed/failed/pending/stale, could not say whether a result
was executed or merely inferred, and could not be invalidated conservatively when
dependencies, config, fixtures, lockfiles or other agents changed underneath them.

## Decision

1. **Capture, never produce.** Verification Context normalizes evidence that already
   exists (Bash results via the existing hook, captured/static outputs, observed test
   outcomes) into records. It executes nothing, skips nothing, and rewrites no command;
   a record is never a substitute for a verification the caller actually requires.
2. **Honest states and provenance.** Records carry kind, command/provider/run id,
   workspace/session/agent/worktree, code state, scope, exit/result, timing,
   diagnostics pointers, limits, availability, and state
   (completed/failed/pending/omitted/partial/timeout/cancelled/stale/unknown) with
   observed-vs-inferred provenance. Raw output is not retained — only bounded summaries.
3. **Conservative freshness.** Validity expires on more than file hashes: dependencies,
   config, fixtures/data, lockfiles, tool versions, environment, external state and
   other-agent changes all have named invalidation paths; freshness evaluates to
   fresh/stale/unknown and required-coverage checks answer proven/not-proven/unknown —
   unknown is a first-class answer, never upgraded.
4. **Session-scoped and in memory.** The production store lives for one session, is
   bounded (FIFO caps), and is cleared on compaction, tree navigation, session start
   and shutdown. Nothing persists across sessions in this slice.
5. **Fail-open capture.** Hook capture is selective and cache-safe: a capture failure
   never changes the result the host already has, and every result still passes
   through the existing pipeline untouched.
6. **Gate:** `features.verificationContext`, default off, tighten-only in project
   layers. Gate off: zero records, no store constructed, behaviour identical.

## Alternatives considered

| Option | Why not |
|---|---|
| Execute checks to fill gaps | Production of evidence is the auto-test/hook arms' gated business, not capture's; re-running defeats the purpose |
| Skip a command because a fresh record exists | Dynamic evidence reuse as a substitute for required verification was explicitly out of scope |
| Persist records across sessions | Freshness across sessions/worktrees needs the conservative invalidation data first; session scope is the honest v1 |
| Trust file-hash freshness alone | Misses config/dependency/tool-version drift — the named failure mode freshness exists to catch |

## Consequences

- **Good:** "already verified, on this code state" becomes a checkable claim with named
  staleness instead of transcript archaeology; capture costs nothing gate-off.
- **Bad / risks:** records are only as good as the observed inputs (commands the host
  never ran produce no records — coverage answers `not-proven`, honestly); freshness
  inputs not supplied by callers evaluate `unknown`, which is safe but often unhelpful.
- **Follow-ups:** CF-arm measurement of capture hit-rate and false-fresh rate before any
  consumer beyond the session store is considered; doctor surfacing when a seam exists.

## Features affected

Module 6 verification states; bash-result hook (observer dependency only); benchmarks
(CF layer only).

## Implementation notes (2026-12-24)

Landed in `8387890` (record model, Bash-result normalization, freshness/coverage
evaluation and the bounded store in `lib/context/evidence/verification-context.ts`) and
wired in T4: `lib/pi/hooks/bash-result.ts` gained an `onBashResult` observer dependency
(infallible, result-preserving); the composition records through
`recordBashVerification` in `lib/pi/index.ts` only while
`features.verificationContext` is on, into a lazily created session store cleared on
`session_compact`/`session_tree`/`session_start`/`session_shutdown`. Tests:
`tests/unit/pi/intelligence-gates-wiring.test.ts` plus the T2 store suites.

## Open questions

- Which consumer (prompt guidance, doctor, reuse licensing) earns the first model-facing
  use of records, and under what freshness bar? Measurement first.
- Cross-session persistence: explicitly deferred until freshness inputs are supplied by
  a real producer.
