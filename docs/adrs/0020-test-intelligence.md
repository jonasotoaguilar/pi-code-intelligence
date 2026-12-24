---
title: 0020 — Test intelligence
owner: TBD
sources:
  - docs/features/context-engine/data.md
  - lib/code-intelligence/test-intelligence.ts
  - lib/intelligence/retrieval/test-intelligence.ts
verified: f5d4e9b
status: current
---

# 0020. Test intelligence

- **Status:** accepted — implemented behind a default-off gate
- **Date:** 2026-12-24
- **Deciders:** TBD
- **Affects:** module 5 (selection/routing evidence enrichment); CIE fact reuse for roles
  and impact candidates; benchmarks (bench-only CF arm)

## Context

Search results routinely include tests, fixtures, helpers and setup code, but the shipped
pipeline labels them only by path and kind. Agents cannot tell a test case from production
code that happens to live under a test-looking path, cannot see which tests a change
touches, and cannot distinguish "a test exists" (static) from "a test was observed running"
(executed). The existing auto-test arm shows the cost of the opposite extreme: executing
tests from a hook was kept default-off and tightly gated (ADR for the auto-test module).
Test Intelligence answers the labelling and impact questions without executing anything.

## Decision

1. **Roles are layered metadata, not a second graph.** Semantic test roles
   (`test_case`/`test_suite`/`test_fixture`/`test_helper`/`test_setup`/
   `test_teardown`/`test_mock`/`production`/`unknown`) and framework classification are
   derived from existing CIE declarations/relations/imports plus path/name signals, with
   confidence and provenance on every label. Nothing is persisted in a new store.
2. **Relations stay labelled and additive.** Specialized relations (contains-test,
   uses-fixture/mocking/setup, parameterized-by) are additive labels; a "covers" edge is
   emitted only from observed coverage supplied by a caller — static candidates are never
   relabelled as coverage.
3. **Impact is a candidate computation, not an execution plan.** Direct/transitive
   candidates, contract-change and dependency-path signals, cycles, unresolved/dynamic/
   re-export/fixture/config limits are reported with caps; the package never orders,
   runs, or skips a test because of them.
4. **No execution path ships.** No auto-test reactivation, no runner invocation, no new
   tool. The only production consumer is the gated retrieval enrichment below.
5. **Gate:** `features.testIntelligence`, default off, tighten-only in project layers.
   Gate off: shipped retrieval behaviour is byte-identical.

## Alternatives considered

| Option | Why not |
|---|---|
| Reactivate auto-test to learn roles from runs | Execution-coupled; already rejected as a default; labels must exist before any run decision |
| A dedicated test-discovery tool | One more tool for a labelling question the existing `search` tool already answers structurally |
| Persist a test graph in the CIE store | Duplicates graph responsibilities; labels are cheap to recompute from facts |
| Claim coverage from static reachability | Fabricates executed evidence; only observed coverage may carry that label |

## Consequences

- **Good:** test-shaped results become recognizable and impact candidates name their own
  limits; zero execution surface is added.
- **Bad / risks:** signal-only labels are partial by construction (no CIE facts in the
  retrieval path today, so production labels come from path/name signals); framework
  detection is marker-based and can miss unconventional layouts — both are labelled, not hidden.
- **Follow-ups:** live CF-arm measurement before any promotion discussion; a facts-fed
  model path only if the seam proves insufficient.

## Features affected

Module 5 evidence enrichment; CIE fact reuse (read-only); benchmarks (CF layer only).

## Implementation notes (2026-12-24)

Landed in `f5d4e9b` (model, classification, relations, impact in
`lib/code-intelligence/test-intelligence.ts`; retrieval adapter in
`lib/intelligence/retrieval/test-intelligence.ts`) and wired in T4: the composition
(`lib/pi/index.ts`) reads `features.testIntelligence` and carries it on the structural
provider seam into retrieval, which appends bounded signal-based labels for shown items
to the provider report detail only. Evidence items, selection, completeness and limits
are unchanged gate-on; gate-off is byte-identical. Tests:
`tests/unit/intelligence/retrieval/test-intelligence.test.ts`,
`intelligence-gates.test.ts`, `tests/unit/pi/intelligence-gates-wiring.test.ts`.

## Open questions

- Does the signal-only path earn a facts-fed variant, or is labelling enough? CF-arm data first.
- Promotion criteria (label accuracy on held-out fixtures, token cost of the detail line).
