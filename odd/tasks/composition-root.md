# Composition root closure (F03)

Worktree: pi-code-intelligence-worktrees/composition-root, branch feat/composition-root, STACKED on feat/prompts-roles (PR #9) because both edit lib/pi/index.ts; retarget to main once #9 merges. Offline only.

## Specs

- S1: Plan item F03, quoted from docs/IMPLEMENTATION_PLAN.md: "Composition root + injected host/provider/storage ports, lifecycle, cancellation/deadlines, policy guard. No services in factory, reload/shutdown tests." Requirements A-11 ("Preserve native/host permissions, including child-role allowlists, for all visible and hidden backend calls. Unknown authorization must not be treated as permission."), W-03 ("... shutdown only owned resources.") and W-07 (capability checks; child RPC sessions must receive actual allowlists or report unavailability).
- S2: Step 1 is an AUDIT, not code: lib/pi/index.ts already composes the gate slice. Read docs/ARCHITECTURE.md (composition root, lifetime, trust boundaries), docs/TECHNICAL_SPEC.md (lifecycle, cancellation, failure semantics), docs/adrs/0003, 0006, 0009 and the current lib/pi/**. Write into this file's Log a table: each F03 clause (factory without services; injected host, provider and storage ports; lifecycle start, reload, shutdown; cancellation and deadlines; policy guard) against what exists today, with file:symbol evidence, and mark each: satisfied (cite the test), gap, or out of scope with reason. Do not invent requirements.
- S3: Step 2: close the gaps that are inside the allowed surfaces, test-first, smallest change. Likely candidates (confirm in the audit): the extension factory must construct no service, open no store and spawn nothing at load time; all external effects (host calls, providers, storage, clock, process) reach the composition through injected ports so tests substitute them; session_start / reload / session_shutdown tests prove that only resources this session opened are closed, that a second start does not duplicate registrations or handlers, and that a failed open leaves tools working; every provider or storage call that can block takes a deadline and an abort signal from the composition and reports partial or timeout instead of hanging; a policy guard refuses a backend call whose authorization is unknown (unknown means denied) and records the reason, covering hidden calls made by explore.
- S4: Behavior must stay byte-identical for tool output and published schemas with every feature flag off and in the existing flag combinations; the 867-test suite passes unchanged except for tests this task adds.
- S5: Project rules: English only; never name the private research folder or any inspiration repository; ground statements in files and ADRs; no invented numbers (deadlines come from existing config or are documented as TBD in the Log).

## Tasks

- T1 (S1-S5) Audit, then close the gaps test-first. Commit: pending

## Log

- L1: created after P01/P02; F03 is the next P0 foundation item in plan order.
