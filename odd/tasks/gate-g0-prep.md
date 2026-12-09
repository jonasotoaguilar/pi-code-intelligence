# Gate G0 preparation — pilot runner, task corpus and Gentle Shell compatibility probe

Worktree: pi-code-intelligence-worktrees/foundation, branch feat/foundation. Continues odd/tasks/gate-g0.md. No paid inference in this task.

## Specs

- S1: IMPLEMENTATION_PLAN §12 Stage B: "Same model, provider and reasoning setting in every arm; fresh worktree and session per run; identical prompts, limits and independent verifier." Arms A native Pi, B +conventional CodeGraph tools, C +`explore`, D +adapters and `recall`. "First screen: 8 tasks x 4 arms = 32 runs, one per cell." Report "success, turns, direct/nested/backend calls, command executions, time to first edit, wall time including index preparation, cache read/write and uncached input, output and reasoning tokens, and cost or a labeled usage proxy."
- S2: gate-g0.md S4: "no paid model runs; never require credentials for normal test suite." Owner has NOT set a hard budget or attempt cap, so no live run may be executed or enabled by default.
- S3: IMPLEMENTATION_PLAN SPIKE-05: "Gentle Shell pinned config, quiet-tools collision, approved disable/replace procedure, overlay precedence, child RPC propagation, role identity/task metadata. Test allowed vs denied tools including internal backend." A04: "Compatibility adapter optional, overlay/child metadata and role mapping. Run native and Gentle Shell augmented and authorized replacement fixtures."
- S4: Section 11 note 1: same-name replacement of `read`/`grep` is a bounded compatibility probe adopted only if it proves safe; native read/grep stay untouched through the gate.
- S5: Reference repos under ~/dev/upstream are read-only; never edit them, never run their tooling against user data; never touch the user's real ~/.pi agent directory (use an isolated directory) and never read credential files.
- S6: Owner answers, quoted: "1, apagdo por ahora. 2 que sea valoy tunos 40 o maximos 5 dolares. 3 sk es ese, me parece lo 4". Read as: (1) paid pilot OFF for now (no live run); (2) caps for the future pilot: about 40 attempts or at most 5 USD, whichever is hit first; (3) model confirmed as opencode-go/deepseek-v4.1-flash with thinking high. Answer 4 (source of the arm B CodeGraph tool extension) is unclear and must be confirmed. The readings of 1 and 4 are unconfirmed.
- S7: Offline real-host validation of the runner with a scripted faux provider and no credentials, to close the only unverified part of T10.
- S8: Owner: "si, asi me parece tu recomendacion. Puedes tomar decision tu, no pares". Decision: arm B uses a minimal in-repo extension for the benchmark only (option A) exposing `codegraph_query`, `codegraph_callers`, `codegraph_impact` over the CodeGraph CLI. It is the "conventional CodeGraph tools" baseline, so it must be a thin pass-through (CLI output text, bounded), NOT our explore pipeline, ranking or verification. The paid pilot stays off.
- S9: IMPLEMENTATION_PLAN SPIKE-04: "Prove additive system sections with other extensions, forced prompt fallback, task custom message, context visibility after compaction/branch changes/pruning/parallel calls. Inspect provider payload using fake model; if uncertain disable deltas." (P-01..04, E-06, O-05, O-11). Bounded compatibility probe allowed before the gate (section 12); deltas and the visibility engine stay deferred.

## Tasks

- T10 (S1,S2,S5) Pilot runner `benchmarks/agents` + 8-task corpus with independent verifiers. DONE, verified by parent (700 unit, 106 integration, dry-run exit 0, live refusals exit 2). Commit: 510c27a
- T11 (S3,S4,S5) SPIKE-05 Gentle Shell compatibility probe, ADR-0009, integration fixtures. DONE, verified by parent (23 compat pass, 23 skip cleanly without checkout). Verdict: same-name read/grep replacement UNSAFE on Gentle Shell today. Commit: 7eff289
- T12 (S2,S5,S7) Validate runner against a real `pi --mode rpc` host with a faux provider; check arm B tool-name behavior. DONE, verified by parent (704 unit, 117 integration, live refusals exit 2). Commit: 80be3d7
- T13 (S8,S2,S5) Arm B benchmark extension over the CodeGraph CLI. DONE, verified by parent (711 unit, 17 benchmarks-agents integration, no lib imports, no auto-init). Gap found: runner does not index arm B cell worktrees (see T15). Commit: e72f3ba
- T14 (S9,S2,S5) SPIKE-04 context visibility probe and ADR-0010. DONE, verified by parent (11 visibility cases, skip-clean; verdict: bounded registry safe, delta omission unsafe). Commit: 5e95c9e
- T15 (S1,S8) Runner prepares the CodeGraph index for arm B cells and counts it in wall time. DONE, verified by parent (726 unit, 20 benchmarks-agents integration, boundaries 0, dry-run 0, unapproved 2); two T13 assertions updated by the parent for the new behavior. Commit: 0b0f5dc

## Log

- L1: user: "con el plan actualizado, continua con la implementacion del proyecto"
- L2: owner answers recorded as S6; the paid pilot is NOT started. Caps are 40 attempts max or 5 USD max; the plan needs 32 attempts, leaving 8 spare, and the USD cap is unenforceable when a provider reports no cost.
- L3: owner confirmed option A for arm B and delegated ordering ("puedes tomar decision tu, no pares"); T13 and T14 launched in parallel with disjoint surfaces; paid pilot still off.
- L4: T13 review found the runner never indexes a cell worktree, so arm B would answer 'not initialized' and measure nothing; T15 fixes it (S1 requires wall time including index preparation).
- L5: parent verification of the stabilization: 3 consecutive full integration runs green (137/137), 726 unit, boundaries 0; committed.
- L6: SPIKE-07 verified by parent (42 spike cases, 179 integration x2 green, FTS5 confirmed on Node 22.23.4, scan of new files clean); committed e2bb291.
