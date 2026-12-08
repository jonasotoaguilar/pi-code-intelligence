# Early evidence gate G0 — SPIKE-03 and SPIKE-02

Worktree: pi-code-intelligence-worktrees/foundation, branch feat/foundation. Continues odd/tasks/foundation.md. Gate definition: docs/IMPLEMENTATION_PLAN.md §12.

## Specs

- S6: Plan F04: "SQLite migrations + bounded blob store with access checks, opt-in raw retention, atomic writes and GC primitives. Test crash/expiry/denied access." DATA_CONTRACTS storage section: separate DB from CodeGraph, unique constraints, transactions, bounded busy timeout, atomic temp+rename blobs with verified hash, never delete unrelated files, no secrets by default.
- S7: ADR-0003 decision 3: use built-in `node:sqlite`; verify unflagged on the Node floor (22.19) — Node 22.23.4 is installed via mise for this.

- S1: User guidance: "tenemos un gran abanico de fuentes, plugins, repos, proyectos reales que resuelven parte de lo que queremos o ciertos componentes como para inspirarnos y consultarlos tras ciertas dudas de enfoque, viabilidad o si no sabemos como codificarlo". Consult real precedents when stuck; they are inspiration, never dependencies or citations in project files.
- S2: IMPLEMENTATION_PLAN §12 "SPIKE-03 pass criteria": "on the pinned host, fixtures prove status and completeness for supported commands (exit 0, 1, 127; no output; large output across the display, structured and spill limits; spill failure; timeout; cancellation; multi-command, pipeline, redirect and parallel scripts; Unicode; concurrent calls; Codemode), execution count and side effects match native Pi, and unknown or partial results are labeled as such."
- S3: IMPLEMENTATION_PLAN §2 SPIKE-02: "Compare CodeGraph private MCP vs programmatic API on same fixture, symbol/relations/explore/impact/status/sync, structured data, cancellation, cwd, concurrency and cold/warm latency. Select transport via ADR. Test missing backend." Gate rule: the simplest transport that reliably delivers the needed capabilities wins; a CLI fallback may suffice if it meets measured latency and cancellation needs.
- S4: Methodology §3 / Benchmarks: no paid model runs; "Never require credentials for normal test suite." Real-host probes are credential-free.
- S5: SHELL_EXECUTION §2: execute the script once, unchanged; no marker injection, `set -e`, `pipefail`, traps or extra commands.

## Tasks

- T1 (S2,S4,S5) SPIKE-03 bash capture on installed Pi 1.8.0 → docs/adrs/0004-bash-capture.md + tests/integration/shell. DONE, 22/22 real-host cases, verified by parent. Commit: 345dece
- T2 (S3,S4) SPIKE-02 CodeGraph transport → docs/adrs/0005-codegraph-transport.md + tests/integration/codegraph. DONE, 22/22, CLI chosen, verified by parent. Commit: bf8fdb0
- T3 (S6,S7) F04 — SQLite migrations + bounded blob store (node:sqlite) → lib/storage + tests/unit/storage. DONE, 28 tests, 76/76 unit on Node 26 and 22.23.4, verified by parent. Commit: 5084ceb
- T4 Live pilot (Stage B): blocked until explore + adapters + recall exist and the owner sets a hard budget and attempt cap. Model: opencode-go / deepseek-v4.1-flash, thinking high (from the user's Pi settings).

## Log

- L1: user shared advisory feasibility research and said: "invesrtigacion extra sobre lo quie me comentas haber si te ayudan a decidir o encaminar cierrtas dudas en fases mas temprana"
- L2: agent proposal the user did not contradict: run SPIKE-02 and SPIKE-03 in parallel, then record the go/no-go gate in the plan (done: IMPLEMENTATION_PLAN §12).

- L3: user: "apruevo el gasto de tokens, tengo configurado deepseek como default en pi, es barato. Asi que comienza con la implementacion" (spend approved in principle; hard budget and attempt cap still to be set before Stage B).
- L4: user: "los agentes pase a pararlo, reanudalos" — the first SPIKE-02/03 workers died with 0 tool calls when the parent process terminated; relaunched.
- L5: user: "cuando terminen los subagentes paras, reanudare luego", then "continua". Parent verified all three results (typecheck, 76 unit, 44 integration, 0 boundary violations) and committed them separately; test scripts switched to globs (36c14ba).
