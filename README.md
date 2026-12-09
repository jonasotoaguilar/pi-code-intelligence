# Pi Code Intelligence

This repository holds the specification and the TypeScript package for a native Pi extension that makes an agent's own tool calls cheaper and its evidence better: one `explore` query returns verified source instead of a chain of blind searches, `recall` recovers output the display dropped without re-running anything, and Bash, Git and test results arrive shaped for a model instead of a terminal. Read the PRD when you need to know what is required, the design documents when you need to know how it is meant to work, the implementation plan when you need to know what exists today, and the benchmarks when you need to know what evidence a default requires.

**Status:** proposed specification with an implementation in progress; the gate slice is implemented behind flags and [plan §11](docs/IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections) records the command evidence for it. **Date:** 2026-12-07. All documents are in English. No paid benchmark has been run.

## Start here

Not sure which one to open? [docs/README.md](docs/README.md) maps each question to its document.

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
| [docs/adrs/](docs/adrs/) | Accepted decisions, the alternatives each one rejected and its consequences. |

Two names recur below. *Documentation and configuration retrieval* (E-12..E-15) is also called *non-code retrieval* or *knowledge retrieval*, and its flag is `features.knowledgeRetrieval`. The *gate slice* is the subset that the early evidence gate G0 in [plan §12](docs/IMPLEMENTATION_PLAN.md#12-early-evidence-gate-g0) must prove before the rest of the core work starts.

## Quick path

1. Read [PRD.md](PRD.md) for what the product must do, then the capability status below for what exists today.
2. Check which plan items have command evidence in [plan §11](docs/IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections); an item not listed there is pending.
3. Verify the package locally with `npm run typecheck`, `npm test` and `npm run check:boundaries`; `npm run test:integration` adds the real-host cases and skips the ones whose host is absent.
4. Continue with the next unblocked plan item. Paid benchmarks stay opt-in.

## How this package is documented

This package follows specification-driven development: product requirements (what/why), technical design (how), executable work plan (what to implement and verify), evidence (why a decision is plausible). Requirement IDs link artifacts. The plan is intentionally not a claim that the proposed APIs work on the user's installed version.

## Capability status

The documents describe the full proposed product; not every requirement is shipped. [Plan §11](docs/IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections) records the evidence for what is implemented, and [plan §12](docs/IMPLEMENTATION_PLAN.md#12-early-evidence-gate-g0) defines the early gate that the rest of the core work waits on.

| Capability | Status |
|---|---|
| `explore` with `{query, scope?}`, deterministic intent, rank fusion, verified ranges, scope denial | implemented, disabled by default (`features.explore`), measured offline |
| `recall`, local SQLite/blob store, config and `doctor`, Bash capture and Git/test adapters | implemented for the gate slice |
| `read`/`grep` enhanced parameters, result deltas and visibility, prefetch, handoff, P1 intelligence | planned; replacement-only where a schema changes |
| Documentation and configuration retrieval (`explore.content`, `read` `section`/`key`, `grep` annotation) | planned P1, disabled by default, behind the core gate; not implemented and not claimed to work |
| Persistent documentation index (SQLite FTS5) and semantic retrieval | experimental (EXP); the runtime probe found FTS5 available on Node 22.23.4 and 26.8.1 and unverified on the 22.19.0 floor, and a measured benefit is still required ([ADR-0011](docs/adrs/0011-knowledge-retrieval-feasibility.md)) |

No document in this package reports a document- or configuration-retrieval result: the only measured retrieval evidence is code retrieval on a synthetic fixture ([Stage A](benchmarks/reports/stage-a.md)).

## How to hand this to an agent

Place these files at the root of a new project, retaining the `docs/`, `contracts/`, and `assets/` directories. Give the agent the following task:

> Read PRD.md, docs/ARCHITECTURE.md, docs/TECHNICAL_SPEC.md, docs/SHELL_EXECUTION.md, docs/METHODOLOGY.md, contracts/TOOL_CONTRACTS.md, contracts/DATA_CONTRACTS.md, docs/IMPLEMENTATION_PLAN.md, and docs/BENCHMARKS.md. Inspect the actual repository and installed Pi/CodeGraph versions first. Begin with the technical foundation and baseline instrumentation in the implementation plan. Validate every claimed integration using the pinned public APIs and executable tests. Implement in dependency order, update the requirement traceability and status, and record ADRs for deviations. Keep experimental capabilities disabled until their gates pass. Do not invent benchmark results or silently reduce scope.

## Reading order and conflict resolution

1. Safety and the host's existing authorization constraints take precedence.
2. PRD defines scope and behavior; the technical spec and tool contracts define proposed implementation details; the plan defines sequencing; benchmarks define evidence needed for activation.
3. If two normative documents conflict, record the issue and resolve it explicitly; do not silently choose the easier implementation. Update affected documents together.
4. Use requirement IDs rather than copying long instructions into prompts.

## Key decisions at a glance

| Area | Decision |
|---|---|
| Shape | One native Pi extension written initially in TypeScript, with a host-independent intelligence core. CodeGraph is the initial structural provider, not a public tool contract. |
| Tool surface | Two new tools: `explore` and `recall`. Targeted upgrades to familiar native tools; non-invasive hooks as the compatibility baseline. Explicit replacement only as an opt-in with a preflight; on Gentle Shell it first requires disabling quiet-tools, because a load-time same-name registration aborts the host ([ADR-0009](docs/adrs/0009-gentle-shell-compatibility.md)). |
| Engines | Three main engines: Agent Interface, Adaptive Evidence, Output & Context. Shared workspace, persistence and evaluation services. |
| Runtime cost | Local, deterministic routing, ranking, output transformation and result comparison. No extra LLM call required for runtime optimization. |
| Non-code content | Code, documentation and configuration are retrieved through one tool and one evidence pipeline: an internal knowledge provider behind the existing provider ports, on-demand extraction from Markdown/JSON/YAML/TOML, and routing that never assumes semantic understanding of natural language. Disabled by default; see [ADR-0008](docs/adrs/0008-document-and-configuration-retrieval.md). |
| Profiles | Role and model profiles are configurable; prompt additions are optional and additive. Preserve permissions and exact source. Never treat omitted output as a successful execution. |
| Workspaces | Worktree-aware isolation, freshness, bounded indexing, optional safe seeding, and cross-process coordination. |
| Scope | Full scope remains in the PRD; milestones and evidence gates determine implementation/activation order. All first-party implementation is TypeScript; any future language change is outside the scope and requires explicit approval. |

**Next step:** read [PRD.md](PRD.md), then confirm current status in [plan §11](docs/IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections) before starting any item.
