# Pi Code Intelligence — implementation handoff

**Status:** proposed specification, ready for technical validation and incremental implementation. **Date:** 2026-12-07. All documents are in English. No implementation, local installation inspection, or paid benchmark has been performed as part of this handoff.

## Start here

| Document | Purpose |
|---|---|
| [PRD.md](PRD.md) | Authoritative product goals, scope, functional requirements, acceptance criteria and release policy. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Modular TypeScript package layout, dependency boundaries, diagrams and distribution. |
| [docs/METHODOLOGY.md](docs/METHODOLOGY.md) | Engineering and benchmark-driven development workflow. |
| [docs/SHELL_EXECUTION.md](docs/SHELL_EXECUTION.md) | Compound scripts, pipelines, mixed batches, attribution, native execution and safety tests. |
| [contracts/DATA_CONTRACTS.md](contracts/DATA_CONTRACTS.md) | Internal evidence, execution, context and persistence contracts. |
| [docs/TECHNICAL_SPEC.md](docs/TECHNICAL_SPEC.md) | Architecture, Pi integration, providers, algorithms, storage, lifecycle and failure semantics. |
| [contracts/TOOL_CONTRACTS.md](contracts/TOOL_CONTRACTS.md) | Model-facing schemas, descriptions, result examples, prompt profiles and configuration contracts. |
| [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) | Dependency-ordered work items, technical spikes, verification and release gates. |
| [docs/BENCHMARKS.md](docs/BENCHMARKS.md) | Reproducible evaluation methodology, experiment matrix, fixtures and decision rules. |

This package follows specification-driven development: product requirements (what/why), technical design (how), executable work plan (what to implement and verify), evidence (why a decision is plausible). Requirement IDs link artifacts. The plan is intentionally not a claim that the proposed APIs work on the user's installed version.

## Capability status

The documents describe the full proposed product; not every requirement is shipped. [Plan §11](docs/IMPLEMENTATION_PLAN.md) records the evidence for what is implemented, and [plan §12](docs/IMPLEMENTATION_PLAN.md) defines the early gate that the rest of the core work waits on.

| Capability | Status |
|---|---|
| `explore` with `{query, scope?}`, deterministic intent, rank fusion, verified ranges, scope denial | implemented, disabled by default (`features.explore`), measured offline |
| `recall`, local SQLite/blob store, config and `doctor`, Bash capture and Git/test adapters | implemented for the gate slice |
| `read`/`grep` enhanced parameters, result deltas and visibility, prefetch, handoff, P1 intelligence | planned; replacement-only where a schema changes |
| Documentation and configuration retrieval (`explore.content`, `read` `section`/`key`, `grep` annotation) | planned P1, disabled by default, behind the core gate; not implemented and not claimed to work |
| Persistent documentation index (SQLite FTS5) and semantic retrieval | experimental (EXP); needs a runtime probe and a measured benefit first |

No document in this package reports a document- or configuration-retrieval result: the only measured retrieval evidence is code retrieval on a synthetic fixture ([Stage A](benchmarks/reports/stage-a.md)).

## How to hand this to an agent

Place these files at the root of a new project, retaining the `docs/`, `contracts/`, and `assets/` directories. Give the agent the following task:

> Read PRD.md, docs/ARCHITECTURE.md, docs/TECHNICAL_SPEC.md, docs/SHELL_EXECUTION.md, docs/METHODOLOGY.md, contracts/TOOL_CONTRACTS.md, contracts/DATA_CONTRACTS.md, docs/IMPLEMENTATION_PLAN.md, and docs/BENCHMARKS.md. Inspect the actual repository and installed Pi/CodeGraph versions first. Begin with the technical foundation and baseline instrumentation in the implementation plan. Validate every claimed integration using the pinned public APIs and executable tests. Implement in dependency order, update the requirement traceability and status, and record ADRs for deviations. Keep experimental capabilities disabled until their gates pass. Do not invent benchmark results or silently reduce scope.

## Reading order and conflict resolution

Safety and the host's existing authorization constraints take precedence. PRD defines scope and behavior; the technical spec and tool contracts define proposed implementation details; the plan defines sequencing; benchmarks define evidence needed for activation. If two normative documents conflict, record the issue and resolve it explicitly; do not silently choose the easier implementation. Update affected documents together. Use requirement IDs rather than copying long instructions into prompts.

## Key decisions at a glance

- One native Pi extension written initially in TypeScript, with a host-independent intelligence core. CodeGraph is the initial structural provider, not a public tool contract.
- Two new tools: `explore` and `recall`. Targeted upgrades to familiar native tools; non-invasive hooks as the compatibility baseline. Explicit replacement when needed, including in Gentle Shell.
- Three main engines: Agent Interface, Adaptive Evidence, Output & Context. Shared workspace, persistence and evaluation services.
- Local, deterministic routing, ranking, output transformation and result comparison. No extra LLM call required for runtime optimization.
- Code, documentation and configuration are retrieved through one tool and one evidence pipeline: an internal knowledge provider behind the existing provider ports, on-demand extraction from Markdown/JSON/YAML/TOML, and routing that never assumes semantic understanding of natural language. Disabled by default; see [ADR-0008](docs/adrs/0008-document-and-configuration-retrieval.md).
- Role and model profiles are configurable; prompt additions are optional and additive. Preserve permissions and exact source. Never treat omitted output as a successful execution.
- Worktree-aware isolation, freshness, bounded indexing, optional safe seeding, and cross-process coordination.
- Full scope remains in the PRD; milestones and evidence gates determine implementation/activation order. All first-party implementation is TypeScript; any future language change is outside the scope and requires explicit approval.
