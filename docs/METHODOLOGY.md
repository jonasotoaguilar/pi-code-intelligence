---
title: Engineering methodology
owner: jonasotoaguilar
sources:
  - package.json
  - tsconfig.json
  - scripts/*.ts
  - tests/**
  - benchmarks/**
verified: 633b2b7
status: current
---

# Engineering methodology

This document defines the project's engineering process for maintainers and contributors: how an observation becomes a shipped default, which artifact owns which truth, and what evidence a finished task needs. The project uses specification-driven, benchmark-driven harness engineering, so product requirements, technical design, implementation tasks and validation evidence stay separate. Product requirements are stable; technical design and rollout are living decisions backed by tests.

## Quick path

| If you are | Read |
|---|---|
| Starting a change | [§1 Work cycle](#1-work-cycle), then [§3 Development discipline](#3-development-discipline) |
| Changing a contract or a requirement | [§2 Specification workflow](#2-specification-workflow) |
| Designing tool names, schemas, results or errors | [§4 Agent Interface Diet](#4-agent-interface-diet-development-practice) and its review checklist |
| Reviewing or closing work | [§5 Scope, review and completion](#5-scope-review-and-completion) |
| Testing documentation or configuration retrieval | [§6 Non-code retrieval validation](#6-non-code-retrieval-validation) |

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

What a document change must carry:

- A behavior change updates the PRD or contract and its tests.
- A technical deviation updates an ADR and the relevant docs.
- An empirical decision links an actual benchmark report.
- Requirements stay linked by ID and remain pending until verified.

Do not duplicate large sections across documentation or prompts. For a large slice, add a focused spec under `docs/` only when necessary; avoid duplicate conflicting documents. Never treat a planned test, mocked pass or author-reported benchmark as a local result.

## 3. Development discipline

Rules for the code itself:

- All first-party code, test and benchmark runners are TypeScript. Prefer native ESM and strict typing.
- Use one package and a single explicit extension entry point (`extensions/index.ts`).
- Keep pure algorithms deterministic (inject clock, filesystem, process and provider ports).
- Favor small, meaningful modules; avoid framework-style layers without a need.
- Test native contract compatibility and package contents.
- Do not create speculative folders or implement all experimental providers in advance.

Use test-first for bug fixes, invariants and transformations when practical: reproduce failure, implement minimal change, verify, refactor while green. The test layers are:

- unit tests for parsers, rankings, delta computation, state transitions and authorization;
- contract tests that compare adapters against fixtures;
- integration tests against actual Git/worktrees, SQLite, the native CIE provider and Pi;
- end-to-end RPC for real declarations, context delivery, cancellations and permission behavior.

Use fake provider/recorded responses for deterministic tests. Paid live benchmarks are separate opt-in runs. Never require credentials for the normal test suite.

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

Work items should be small enough to review and independently test; avoid arbitrary line limits unless project evidence warrants one. Separate changes to public contracts, implementation and benchmark fixtures when useful. Use Git worktrees for independent work, not concurrent edits to the same files. Parallel tasks have explicit allowed edit surfaces and interfaces; revalidate after integration.

Review every change for correctness, security/privacy, resilience, maintainability and test quality. Verify independent evidence; do not trust agent conclusions. The plugin is not a new automatic reviewer or test selection engine.

A task is done when all of these hold:

- [ ] Requirement IDs are addressed.
- [ ] Relevant tests actually pass.
- [ ] Safety invariants hold.
- [ ] Docs and contracts are updated.
- [ ] Measurements are attached if required and deviations are documented.
- [ ] No unsupported claims remain.

Report commands, test outcomes, known issues and the next unblocked item. If a gate fails, fix it or leave the feature disabled; do not skip quality checks. Keep local telemetry opt-out and bounded; external data disclosure requires explicit permission.

## 6. Non-code retrieval validation

Documentation and configuration retrieval (E-12..E-15) follows the same cycle with one extra rule: the capability is a hypothesis until a local experiment measures it. Published studies that report effects of documentation access on coding tasks are author-reported, were not reproduced here, and are never presented as this project's results, KPIs or evidence that a default is correct. No external number is quoted without its dataset version and scoring path being pinned first.

| Stage | What it can establish | What it cannot |
|---|---|---|
| SPIKE-07 capability probe | Installed structural-provider coverage of non-code files, parser feasibility and verified ranges, FTS5 availability in the actual Node runtime, current multilingual routing behavior | Any utility, any default, any claim about model behavior |
| Offline fixtures and replay | Span accuracy against real bytes, classification and routing precision on pinned snapshots, fallbacks, budgets, isolation, redundancy, provider calls and latency | Whether a model chooses or understands the evidence differently |
| Interface microtasks | Whether a description, selector or excerpt is understood, including a non-English query and a duplicate-heading selector | End-task value |
| Paired live pilot (`B03a`, requirement B-07) | Cost per verified success, turns, tokens, latency and correctness with and without non-code evidence, per task class | Proof for an arm the pilot did not test, or a default for another model family |

Discipline specific to this capability:

- Fixtures are committed and pinned, and gold annotations are verified against the fixture bytes before any rule is tuned on them. Held-out fixtures are written after the first report and scored once.
- Every returned span is asserted byte-exact, not merely present; a section or property that cannot be located in the source is a failure, not a partial pass.
- Routing is measured in both directions: evidence retrieved when the task needed it, and evidence withheld when the task was code-only. An arm that attaches documentation to every code query fails the crowding fixture even if recall is high.
- Conflicts are asserted as evidence: a contradictory documentation/code pair must surface both locations and must not assert a resolution.
- Multilingual fixtures use non-English prompts with unchanged identifiers, paths and keys, and assert the same evidence as the English equivalent. Until `E01b` is implemented the expected result is a documented limitation, and a test that encodes the limitation is honest; a test that claims support is not.
- Capability and hypothesis are labelled separately in every report: verified means observed on the pinned host with a command and a result, hypothesis means an expected benefit, experimental means implemented but not enabled.
- A negative SPIKE-07 answer removes a design option (for example no FTS5, or no reliable YAML ranges) and is reported as a limitation, not worked around with a fabricated parser.
