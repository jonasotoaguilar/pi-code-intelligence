# Knowledge-retrieval interface preparation (E-12, interfaces only)

Worktree: pi-code-intelligence-worktrees/knowledge-interfaces, branch feat/knowledge-interfaces from main (8da94a9). No implementation of retrieval, no extraction, no index, no `explore` behavior change.

## Specs

- S1: Add the two config flags `features.knowledgeRetrieval` and `features.knowledgeIndex` to `contracts/config.ts`, both default `false`, with the same schema, merge and tighten-only rules as the existing gate flags (read the existing `features.explore`, `features.recall`, `features.outputShaping` handling and the tests in tests/unit/contracts/config.test.ts). Setting them changes nothing observable yet.
- S2: Add the `content` selector type to `contracts/tools.ts` as specified in contracts/TOOL_CONTRACTS.md and docs/TECHNICAL_SPEC.md (values auto|code|docs|config|all) ONLY if the contract documents define it precisely; if the explore input schema would change what the model sees, keep the schema unchanged while the flag is off (the published schema must stay byte-identical with the flags off; add a test that proves it).
- S3: Add the internal knowledge-provider port types (evidence kinds, unit/range shapes, extraction status, routing decision with reason, conflict record, counters) to `contracts/evidence.ts` / `contracts/ports.ts`, exactly following contracts/DATA_CONTRACTS.md section 3.3 and ADR-0008. Types and pure helpers only; no provider module, no I/O.
- S4: Reconcile the F05 non-code counter fields already present in the telemetry contract (on branch feat/local-telemetry, not merged: DO NOT depend on or edit it). Only note in the Log which names you used so they can be aligned later.
- S5: Tests: config defaults/merge/tighten-only for both flags; schema byte-identity with flags off; type-level tests (compile-time) for the new port types where the repository already does that; `npm run check:boundaries` stays 0 violations.
- S6: Project rules: English only; never name the private research folder or any inspiration repository; ground statements in files/ADRs; no invented numbers.

## Tasks

- T1 (S1-S6) Implement S1-S5 test-first. DONE, verified by parent (758 unit; integration 179 x2; boundaries 0; smoke:pack ok; published explore schema/description byte-identical to main with flags off). Commit: 37afcef

## Log

- L1: created as the safe slice of E-12; implementation stays behind the early gate (plan section 12).
- L2: counter names chosen for later alignment with the F05 telemetry non-code counters (branch feat/local-telemetry, not merged): KnowledgeCounters {candidateResources, structuredUnits, lineFallbackUnits, unsupportedUnits, conflicts, skippedExpansions}; routing record {kinds, step, reason, ambiguous, signals}; conflict record {documentedKind, documented, code, detail}.
- L3: open questions for the lib slice: `text` on document/config evidence mirrors source evidence (needed for conflict sides); provider signatures follow the repo's Outcome<EvidenceResult<...>> convention; knowledgeIndex without knowledgeRetrieval is a runtime unsupported report, not a config conflict; per-item content-kind provenance on explore OUTPUT is deferred to the registration slice because it would change the published output schema.
