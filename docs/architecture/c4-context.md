---
title: System context (C4 level 1)
owner: TBD
sources:
  - extensions/index.ts
  - lib/pi/index.ts
  - lib/pi/tools/search.ts
  - lib/intelligence/context/engine.ts
  - lib/code-intelligence/manifest.ts
verified: 1e67133
status: current
---

# System context

`pi-code-intelligence` is a Pi extension that gives the coding agent verified structural, textual, project and session evidence about one repository at a time. The agent user asks questions through the Pi host (chat and tool calls); the extension answers from the repository filesystem, a content-addressed index store, local tools, and injected-only external context. It never writes to the external memory service and never treats repository text as instructions.

```mermaid
flowchart TB
    agent["Agent user<br/>developer driving the Pi host"]
    host["Pi host<br/>session, transcript, tool runtime"]
    system["<b>pi-code-intelligence extension</b><br/>search, read, recall, context delivery"]
    repo[("Repository filesystem and git<br/>worktree, HEAD, dirty state")]
    cie[("CIE store<br/>content-addressed facts and manifests")]
    runner["Local tools and command runner<br/>literal search backend, git, tests, lint"]
    memory["External memory service<br/>injected-only, advisory, read-only boundary"]
    bench["Evaluation harness<br/>offline and live benchmark arms"]
    future["Future: repository activity and external documents<br/>proposed, not shipped"]
    agent -->|"asks, edits, reviews"| host
    host -->|"tool calls and hooks"| system
    system -->|"reads, writes via host tools"| repo
    system -->|"facts, manifests, revisions"| cie
    system -->|"bounded literal search, git probes, diagnostics"| runner
    system -->|"advisory read only, when injected"| memory
    bench -->|"gold corpora, arms, reports"| system
    system -.->|"proposed experiment only"| future
```

| Actor or system | Role | Integration | Owner |
|---|---|---|---|
| Agent user | Developer or agent driving the host; asks discovery questions, applies edits | Pi chat and tool calls | — |
| Pi host | Owns session, transcript, compaction, tool execution and trust prompts | Extension API via `extensions/index.ts`; see [ADR-0003](../adrs/0003-pi-1-8-host-contract.md) | host project |
| This extension (system) | Structural navigation, search, session evidence stores, gated context delivery | Composition root `lib/pi/index.ts` (`registerCodeIntelligence`) | TBD |
| Repository filesystem + git | The evidence being indexed and verified; HEAD and dirty state define freshness | Scoped file reads, `verifyFreshness` in `lib/code-intelligence/manifest.ts`, git probes in `lib/intelligence/context/project.ts` | user repository |
| CIE store | Content-addressed parsed facts shared across worktrees, plus per-workspace manifests | Single local SQLite file (`node:sqlite`); schema in `lib/code-intelligence/manifest.ts` | this package |
| Command runner / literal search backend | Executes bounded local commands and literal text search; results are captured, never blindly trusted | `lib/providers/exec.ts`, `lib/pi/hooks/bash-result.ts`, textual provider behind `contracts/ports.ts` | this package / host |
| External memory service | Optional advisory context supplied by the host composition; this package writes none of it | Injected client port only: `lib/intelligence/context/memory-boundary.ts`; no shipped client | host composition |
| Evaluation harness | Measures retrieval, adoption and cost offline and live; decides gate promotion | `benchmarks/` arms and reports; see [BENCHMARKS.md](../BENCHMARKS.md) | TBD |
| Repository activity / external documents | Proposed local commit index, then optionally issue/change hosted elsewhere | **Proposed / deferred** — no shipped consumer; see [ADR-0019](../adrs/0019-repository-activity-and-project-change-context.md) | TBD |

> Inferred: the host user and the agent user are the same person in most sessions; the extension addresses the model-facing tool surface, not a human UI.

## Trust boundaries

- **Fail-closed authorization, fail-open optimization.** Scope checks deny outside-workspace access (`lib/workspace/scope.ts`); shaping failures fall back to the original result. See [ARCHITECTURE.md](../ARCHITECTURE.md) §6.
- **Repository content is untrusted.** File contents, comments and command output are evidence, never instructions; byte verification is per returned range.
- **External memory is advisory.** Injected text is labelled unverified, trails the stable prefix, and is never code truth (`MEMORY_ADVISORY_HEADER` in `lib/intelligence/context/memory-boundary.ts`).

## Open questions

- Should repository activity (commits first, hosted change items later) be searchable from `search`, gated experiment only, or stay internal? `TBD (owner: TBD)` — see [ADR-0019](../adrs/0019-repository-activity-and-project-change-context.md).
- Which live benchmark arms may run, at what spend cap, before any gate default changes? Owner decision pending in [CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md](../CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md) §16.

## See also

[Containers](c4-containers.md) · [Context Engine feature](../features/context-engine/README.md) · [Glossary](../glossary.md)
