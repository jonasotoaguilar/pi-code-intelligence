# F05 — local telemetry for the gate slice

Worktree: pi-code-intelligence-worktrees/telemetry, branch feat/local-telemetry, based on main (8da94a9). No paid inference, no network.

## Specs

- S1: IMPLEMENTATION_PLAN F05, quoted: "Telemetry schema and local metrics, correlation IDs, nested call accounting, opt-out and redaction tests. Capture baseline operation counts and output bytes without optimizing. When non-code retrieval runs, the same events also count calls and extracted units per provider and content kind, structured-versus-fallback extraction, annotation and omission decisions with their reason, conflicts reported and (if it exists) index hits and misses; these counters are added to the existing schema, not to a second metrics path." (B-01, O-08, E-12; depends on F03, which is only partly built: use an injected sink port, do not build the composition root.)
- S2: PRD B-01, quoted: "Local metrics for tool/backend counts, durations, output size, token estimates/actual usage, fallbacks, redundancy, result recovery, index resources and task quality. Never imply estimates are provider billing." PRD W-06: "no external telemetry".
- S3: IMPLEMENTATION_PLAN section 12 gate slice: "Config and doctor (done), local telemetry"; Stage B reports "direct/nested/backend calls, command executions ... cache read/write and uncached input, output and reasoning tokens, and cost or a labeled usage proxy". Estimates must be labeled as estimates (bytes/4).
- S4: Existing pieces to reuse, not duplicate: contracts/config.ts `telemetry` ({enabled, includeSource, includePrompts}; defaults enabled true, includeSource false, includePrompts false; restart/trust rules already there), the `telemetry_events` table and lib/storage/repositories/telemetry.ts with contracts/ports.ts, and the tool/hook code in lib/pi (explore, recall, bash hook). DATA_CONTRACTS: "telemetry_events | time, run/session/call | local measurements".

## Tasks

- T1 (S1,S2,S3,S4) Telemetry recorder + wiring into explore, recall and the bash hook. DONE with one known gap (T2): verified by parent (780 unit on Node 26; on Node 22 the 12 failures are runner.test.ts, fixed in PR #2; integration 179 x2; boundaries 0; smoke:pack ok). Commit: 2c63e1a
- T2 (S1,S3) Telemetry must not depend on the recall feature: when explore or bash shaping is on and telemetry.enabled, open a telemetry-only session store without registering recall or storing tool results. Commit: pending

## Log

- L1: owner: "continuas con roadmap, no pares hasta terminar o que realmente me necesites"; F05 chosen because the gate slice lists local telemetry and the Stage B metrics need per-call records.
- L2: parent review found lib/pi/index.ts opens the store only when features.recall is on, so an explore-only session (pilot arm C) records nothing although telemetry.enabled defaults to true; T2 fixes it.
