# Early evidence gate G0 — SPIKE-03 and SPIKE-02

Worktree: pi-code-intelligence-worktrees/foundation, branch feat/foundation. Continues odd/tasks/foundation.md. Gate definition: docs/IMPLEMENTATION_PLAN.md §12.

## Specs

- S1: User guidance: "tenemos un gran abanico de fuentes, plugins, repos, proyectos reales que resuelven parte de lo que queremos o ciertos componentes como para inspirarnos y consultarlos tras ciertas dudas de enfoque, viabilidad o si no sabemos como codificarlo". Consult real precedents when stuck; they are inspiration, never dependencies or citations in project files.
- S2: IMPLEMENTATION_PLAN §12 "SPIKE-03 pass criteria": "on the pinned host, fixtures prove status and completeness for supported commands (exit 0, 1, 127; no output; large output across the display, structured and spill limits; spill failure; timeout; cancellation; multi-command, pipeline, redirect and parallel scripts; Unicode; concurrent calls; Codemode), execution count and side effects match native Pi, and unknown or partial results are labeled as such."
- S3: IMPLEMENTATION_PLAN §2 SPIKE-02: "Compare CodeGraph private MCP vs programmatic API on same fixture, symbol/relations/explore/impact/status/sync, structured data, cancellation, cwd, concurrency and cold/warm latency. Select transport via ADR. Test missing backend." Gate rule: the simplest transport that reliably delivers the needed capabilities wins; a CLI fallback may suffice if it meets measured latency and cancellation needs.
- S4: Methodology §3 / Benchmarks: no paid model runs; "Never require credentials for normal test suite." Real-host probes are credential-free.
- S5: SHELL_EXECUTION §2: execute the script once, unchanged; no marker injection, `set -e`, `pipefail`, traps or extra commands.

## Tasks

- T1 (S2,S4,S5) SPIKE-03 bash capture on installed Pi 1.8.0 → docs/adrs/0004-bash-capture.md + tests/integration/shell. Commit: pending
- T2 (S3,S4) SPIKE-02 CodeGraph transport → docs/adrs/0005-codegraph-transport.md + tests/integration/codegraph. Commit: pending

## Log

- L1: user shared advisory feasibility research and said: "invesrtigacion extra sobre lo quie me comentas haber si te ayudan a decidir o encaminar cierrtas dudas en fases mas temprana"
- L2: agent proposal the user did not contradict: run SPIKE-02 and SPIKE-03 in parallel, then record the go/no-go gate in the plan (done: IMPLEMENTATION_PLAN §12).
