# Engineering methodology

This project uses specification-driven, benchmark-driven harness engineering. Separate product requirements, technical design, implementation tasks and validation evidence. Product requirements are stable; technical design and rollout are living decisions backed by tests. This document defines the project's engineering process.

## 1. Work cycle

```mermaid
flowchart TD
    A[Observe actual agent behavior] --> B[State a falsifiable hypothesis]
    B --> C[Choose requirement and minimal change]
    C --> D[Design contract and failing fixture]
    D --> E[Implement vertical slice]
    E --> F[Typecheck and deterministic tests]
    F --> G{Safety and fidelity gates pass?}
    G -- no --> E
    G -- yes --> H[Replay and retrieval tests]
    H --> I[Paired live model evaluation when needed]
    I --> J{Quality and cost gate pass?}
    J -- yes --> K[Enable validated default and document]
    J -- uncertain --> L[Keep opt-in / collect more evidence]
    J -- no --> M[Revise or revert optimization]
    K --> A
    L --> A
    M --> B
```

Start with an observation (e.g. repeated `git status` outputs), not a solution seeking a problem. Specify expected effect, baseline, safety constraints and measurement. Prefer the smallest deterministic improvement. Build an end-to-end slice with real contracts, a fixture, failure behavior and documentation. Avoid parallel rewrites of unrelated tools. Do not optimize one metric at the expense of correctness. Benchmarks are development tools, not extra model invocations in production.

## 2. Specification workflow

| Artifact | Owner of truth |
|---|---|
| PRD | Requirements, intended behavior, scope and acceptance |
| Architecture | Module boundaries, package layout and dependency rules |
| Technical spec | Runtime and algorithmic behavior |
| Contracts | Model-facing and internal data semantics |
| Implementation plan | Dependency-ordered tasks, status and release gates |
| Benchmarks | Experimental design, metrics and decision rules |

| ADRs | Accepted decisions, alternatives and deviations |

A change to behavior updates the PRD/contract and its tests; a technical deviation updates ADR and relevant docs; an empirical decision links an actual benchmark report. Do not duplicate large sections across documentation or prompts. Link requirements by ID. For a large slice, add a focused spec under `docs/` only when necessary; avoid duplicate conflicting documents. Requirements remain pending until verified. Never treat a planned test, mocked pass or author-reported benchmark as a local result.

## 3. Development discipline

All first-party code, test and benchmark runners are TypeScript. Prefer native ESM and strict typing. Use one package and a single explicit extension entry point. Keep pure algorithms deterministic (inject clock, filesystem, process and provider ports). Favor small, meaningful modules; avoid framework-style layers without a need. Test native contract compatibility and package contents. Do not create speculative folders or implement all experimental providers in advance.

Use test-first for bug fixes, invariants and transformations when practical: reproduce failure, implement minimal change, verify, refactor while green. Unit tests exercise parsers, rankings, delta computation, state transitions and authorization; contract tests compare adapters against fixtures; integration tests exercise actual Git/worktrees, SQLite, pinned CodeGraph and Pi; end-to-end RPC verifies real declarations, context delivery, cancellations and permission behavior. Use fake provider/recorded responses for deterministic tests. Paid live benchmarks are separate opt-in runs. Never require credentials for normal test suite.

```mermaid
flowchart LR
    U[Unit: pure logic] --> C[Contract: schemas and adapters]
    C --> I[Integration: real hosts and stores]
    I --> E[RPC / package smoke]
    E --> R[Replay and retrieval]
    R --> L[Live agent benchmarks]
```

Use temporary directories/worktrees and test fixtures with known evidence. No tests should depend on global user configuration, running personal daemons, network access, time-sensitive external services or a shared writable checkout. Cleanup on abort/failure. Verify concurrent operations and negative paths, not just happy cases. Test with synthetic secret strings to ensure telemetry/retention does not leak them. Benchmark scripts require explicit paid-run consent; do not commit credentials or private transcripts.

## 4. Agent Interface Diet (development practice)

Optimize the interface systematically rather than writing longer instructions. Place guidance at the narrowest layer that needs it.

| Layer | Put here |
|---|---|
| Code | Deterministic work, validation, constraints, composition |
| Tool name/description | Distinct purpose, use cases, important boundaries |
| Parameter schema | Simple valid states, minimal required input, explicit alternatives |
| Tool result | Current status, evidence, limitations, recovery instructions at need |
| Tool error | Exact failure and next corrective action |
| Global guidance | Only indispensable cross-tool guidance |
| Role guidance | Role-specific retrieval strategy; no workflow replacement |
| Model adjustment | Reproducible model-specific gap only |

For each change capture examples of ignored tools, invalid parameters, misunderstood outputs, failed edits or redundant calls. Define microtasks with expected next action and semantic correctness. Change one factor at a time; compare original against candidate across model families and holdout examples. Use native JSON Schema for arguments, exact source for edits, compact structured text for results, structured records for programmatic calls. Compare JSON/TOON/Markdown only for relevant data, not by character count alone. A more explicit response may outperform a shorter one. Keep a universal profile first; add an exception only when measured. Remove redundant guidance. Don't hide tools purely to force adoption. Avoid instruction stacking; inspect effective prompt and active tool metadata. Maintain stable definitions to preserve cache.

### Interface review checklist

- Does this tool overlap another? Can one tool internally compose common operations?
- Can a model understand the purpose without learning our architecture?
- Are required arguments few, enum choices meaningful, invalid combinations prevented?
- Are execution success, content change, completeness and evidence provenance distinct?
- Does the output provide enough context to take the next action, without losing exact anchors?
- Can omitted information be recovered without rerunning a command? Is the reference actually available?
- Would a less capable model misinterpret `0 new`, `partial`, `unchanged`, a missing field or a static relationship?
- Is the proposed change tested across both economical and frontier models? Are cache and recovery overhead measured?

## 5. Scope, review and completion

Work items should be small enough to review and independently test; avoid arbitrary line limits unless project evidence warrants one. Separate changes to public contracts, implementation and benchmark fixtures when useful. Use Git worktrees for independent work, not concurrent edits to the same files. Parallel tasks have explicit allowed edit surfaces and interfaces; revalidate after integration. Review changes for correctness, security/privacy, resilience, maintainability and test quality. Verify independent evidence; do not trust agent conclusions. The plugin is not a new automatic reviewer or test selection engine.

A task is done when requirement IDs are addressed, relevant tests actually pass, safety invariants hold, docs/contracts are updated, measurements are attached if required, deviations documented, and no unsupported claims remain. Report commands, test outcomes, known issues and next unblocked item. If a gate fails, fix or leave feature disabled; do not skip quality checks. Keep local telemetry opt-out and bounded; external data disclosure requires explicit permission.
