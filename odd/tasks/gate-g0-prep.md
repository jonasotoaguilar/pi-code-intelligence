# Gate G0 preparation — pilot runner, task corpus and Gentle Shell compatibility probe

Worktree: pi-code-intelligence-worktrees/foundation, branch feat/foundation. Continues odd/tasks/gate-g0.md. No paid inference in this task.

## Specs

- S1: IMPLEMENTATION_PLAN §12 Stage B: "Same model, provider and reasoning setting in every arm; fresh worktree and session per run; identical prompts, limits and independent verifier." Arms A native Pi, B +conventional CodeGraph tools, C +`explore`, D +adapters and `recall`. "First screen: 8 tasks x 4 arms = 32 runs, one per cell." Report "success, turns, direct/nested/backend calls, command executions, time to first edit, wall time including index preparation, cache read/write and uncached input, output and reasoning tokens, and cost or a labeled usage proxy."
- S2: gate-g0.md S4: "no paid model runs; never require credentials for normal test suite." Owner has NOT set a hard budget or attempt cap, so no live run may be executed or enabled by default.
- S3: IMPLEMENTATION_PLAN SPIKE-05: "Gentle Shell pinned config, quiet-tools collision, approved disable/replace procedure, overlay precedence, child RPC propagation, role identity/task metadata. Test allowed vs denied tools including internal backend." A04: "Compatibility adapter optional, overlay/child metadata and role mapping. Run native and Gentle Shell augmented and authorized replacement fixtures."
- S4: Section 11 note 1: same-name replacement of `read`/`grep` is a bounded compatibility probe adopted only if it proves safe; native read/grep stay untouched through the gate.
- S5: Reference repos under ~/dev/upstream are read-only; never edit them, never run their tooling against user data; never touch the user's real ~/.pi agent directory (use an isolated directory) and never read credential files.

## Tasks

- T10 (S1,S2,S5) Pilot runner `benchmarks/agents` + 8-task corpus with independent verifiers. DONE, verified by parent (700 unit, 106 integration, dry-run exit 0, live refusals exit 2). Commit: 510c27a
- T11 (S3,S4,S5) SPIKE-05 Gentle Shell compatibility probe, ADR-0009, integration fixtures. DONE, verified by parent (23 compat pass, 23 skip cleanly without checkout). Verdict: same-name read/grep replacement UNSAFE on Gentle Shell today. Commit: 7eff289

## Log

- L1: user: "con el plan actualizado, continua con la implementacion del proyecto"
