---
title: Context Engine — feature overview
owner: TBD
sources:
  - lib/intelligence/context/**
  - lib/intelligence/retrieval/**
  - lib/intelligence/intent/**
  - lib/code-intelligence/**
  - lib/context/**
  - lib/pi/tools/search.ts
  - lib/pi/tools/read.ts
  - lib/pi/index.ts
  - contracts/config.ts
  - contracts/evidence.ts
verified: 1e67133
status: current
---

# Context Engine

The Context Engine turns one repository into bounded, verified, honestly-labelled evidence for the agent: it indexes structure, retrieves by query shape, verifies every returned range against current bytes, and reports coverage, limits and a Stop line instead of claiming completeness it cannot prove. It serves the agent user through the single `search` discovery tool (plus `read`/`recall` and gated prompt delivery). Slices 0–7 are implemented behind default-off, tighten-only gates; slice 8 (partial-overlap delta, dense retrieval, external fetch) is deferred.

Cross-cutting it is **Context Reuse & Sufficiency**: today that means the delivered-block reuse in `read`, the bounded visibility claim, and prompt guidance to stop. Proposed — not shipped — are evidence awareness, an evidence registry, cross-tool deduplication, and a sufficiency policy that answers "do I already have fresh visible evidence for this question?" before spending a new tool call. See [ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md).

```mermaid
flowchart TB
    subgraph eng["Context Engine"]
        mod1["1 Code Intelligence / CIE<br/>facts, manifests, freshness"]
        mod2["2 Knowledge, Memory and Execution<br/>docs provider, injected memory, runner"]
        mod3["3 Static Analysis<br/>captured diagnostics, lint"]
        mod4["4 Project and Change Context<br/>rules, git, ecosystem, handoff"]
        mod5["5 Selection and Routing<br/>intent, planner budgets, ranking"]
        mod6["6 Verification and Agents<br/>byte verification, coverage, Stop"]
        reuse["Cross-cutting: Context Reuse and Sufficiency<br/>current delivered-block reuse; proposed registry and policy"]
    end
    user["Agent via search/read/recall"] --> mod5
    mod5 --> mod1
    mod5 --> mod2
    mod5 --> mod3
    mod5 --> mod4
    mod1 --> mod6
    mod2 --> mod6
    mod3 --> mod6
    mod4 --> mod6
    reuse -.->|"proposed: reuse before retrieve"| mod5
    mod6 -->|"verified ranges, coverage, Stop"| user
```

| Module | Responsibility | Code |
|---|---|---|
| 1 Code Intelligence / CIE | Content-addressed facts, per-workspace manifests, freshness, structural queries | `lib/code-intelligence/manifest.ts`, `indexer.ts`, `query.ts` |
| 2 Knowledge, Memory & Execution | Non-code document/config extraction; injected-only advisory memory; bounded command execution | `lib/providers/knowledge/**`, `lib/intelligence/context/memory-boundary.ts`, `lib/providers/exec.ts` |
| 3 Static Analysis | Parse captured diagnostics (type/lint/test/SARIF-shaped), dedupe, range filtering; detected lint only when gated + trusted | `lib/intelligence/context/static-analysis.ts`, `static-wiring.ts` |
| 4 Project & Change Context | Rules/ecosystem discovery, git probes, stable-prefix prompt delivery, keyed handoff verification | `lib/intelligence/context/project.ts`, `project-wiring.ts`, `handoff.ts` |
| 5 Selection & Routing | Query-shape intent, planner budgets, provider pools, fusion, reserved slots | `lib/intelligence/intent/resolve.ts`, `lib/intelligence/context/plan.ts`, `lib/intelligence/retrieval/**` |
| 6 Verification & Agents | Per-range byte/hash verification, coverage, limits, unresolved, Stop line; `buildContext` offline arm | `lib/intelligence/context/verification.ts`, `engine.ts`, `lib/intelligence/retrieval/render.ts` |
| Cross-cutting: Reuse & Sufficiency | Delivered-block elision in `read`; visibility claim; proposed evidence registry + sufficiency policy | `lib/context/delivered-functions.ts`, `lib/context/visibility/**`; proposed |

## Existing vs proposed

| Aspect | Existing (shipped, mostly gated) | Proposed (not shipped) |
|---|---|---|
| Reuse | `read` skips re-delivering a whole block `search` already showed in full, only when current bytes still hash to the recorded fingerprint (`lib/context/delivered-functions.ts`) | Evidence registry + cross-tool dedup across `search`/`read`/`recall`/prompt arms |
| Visibility | Registry proves presence in the pre-request transcript at one request; never used to omit ([ADR-0010](../../adrs/0010-context-visibility.md)) | Visibility-aware sufficiency: fresh + visible + covering evidence satisfies a question |
| Sufficiency | Stop line + prompt guidance ("complete = stop; partial = obey named limit once") | Sufficiency policy with feedback counters; measured before any default |
| Lexical retrieval | Literal backend; no fielded index; indirect prose term budget capped at 2 | Comment/doc field + fielded lexical prototype, gated per language ([ADR-0018](../../adrs/0018-comment-and-fielded-lexical-index.md)) |
| Activity | Git parsers exist; blame/co-change/log have no model-facing consumer | Local commit index, then optional hosted items, experimental tools only ([ADR-0019](../../adrs/0019-repository-activity-and-project-change-context.md)) |

## Depends on / used by

- **Uses:** Pi host hooks and tools; repository filesystem + git; CIE store; literal search backend and command runner; host-injected memory client and handoff bundle (optional ports, no shipped clients); evaluation harness for gate decisions.
- **Used by:** the agent through `search`, `read`, `recall`; prompt delivery (`before_agent_start`) for project/memory/handoff arms; `doctor` for ledger/handoff reporting.

## Fractures / gaps / risks

| # | Fracture | Evidence |
|---|---|---|
| F1 | Comments/docstrings are not structurally indexed: no comment/doc field, no symbol↔comment association; comment text surfaces only as unassociated lexical lines | `lib/code-intelligence/*` comment handling is masking; [ADR-0018](../../adrs/0018-comment-and-fielded-lexical-index.md) |
| F2 | No fielded lexical index (no weighted BM25/FTS in production); indirect prose term budget capped at 2 | `DEFAULT_EXPLORE_BUDGETS.maxTerms: 2` (`lib/intelligence/retrieval/budgets.ts`); [ADR-0011](../../adrs/0011-knowledge-retrieval-feasibility.md) |
| F3 | Search limit contradiction: schema max 500 vs path default 1000; per-route units differ | `lib/pi/tools/search.ts` (`SEARCH_MAX_LIMIT`, path default text) |
| F4 | `scope`/`workdir`/`include`/`exclude` overlapping filters with unpublished precedence; `context` is dual-purpose (text lines vs structural excerpts) | `lib/pi/tools/search.ts` route precedence notes |
| F5 | Knowledge provider is reachable via `explore.content`/text route but not structured from `search` unless gate/content selection applies | `lib/providers/knowledge/*`, `lib/intelligence/retrieval/knowledge.ts` |
| F6 | Repository activity absent: no commit/issue/change-item search anywhere in `lib/`, `contracts/`, benchmarks | repository-wide search; [ADR-0019](../../adrs/0019-repository-activity-and-project-change-context.md) |
| F7 | Semantic diff is library-only; prompt path labels changed files `textual-fallback` | `lib/intelligence/context/project.ts` (`semanticChangeSummary`) |
| F8 | Adoption bottleneck: measured live run called `search` 4 times in 3/24 cells vs 172 `bash` calls | [BENCHMARKS.md](../../BENCHMARKS.md) (unified-search run); see [evidence.md](evidence.md) |
| F9 | Memory/handoff gates unmeasurable in the live runner: no injection seam for a host memory client or handoff bundle | [CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md](../../CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md) §13 |
| F10 | No reuse/sufficiency policy beyond read delivered-block elision + prompt guidance; visibility registry never used to omit | `lib/context/visibility/registry.ts`; [ADR-0010](../../adrs/0010-context-visibility.md), [ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md) |
| F11 | `session_tree` navigation clears pending rewrite plans but does **not** clear delivered-function/read-snapshot caches (compaction and session start do) | `lib/pi/index.ts` (`session_compact` vs `session_tree` handlers) |
| F12 | New worktree first search is a full walk+hash: facts are reused by content hash, but there is no manifest clone or prewarm | [CIE_WORKSPACE_SCENARIOS.md](../../CIE_WORKSPACE_SCENARIOS.md) |

## Open questions

- Publish one `workdir → scope → include/exclude` precedence and fix the `limit` contradiction (500 vs 1000) in contract tests? Proposed in [ADR-0017](../../adrs/0017-search-contract-and-evaluation-surface.md); owner: TBD.
- Is sufficiency advisory (guidance + counters) or enforced (skip the call)? Must be measured first — [ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md); owner: TBD.
- Does the evidence registry live in the CIE store or a session store, and who owns expiry/masking? `TBD (owner: TBD)`.
- Which live arms run next, at what cap, to measure adoption and reuse before any index spend? [Evidence](evidence.md).

## See also

[Data](data.md) · [States](states.md) · [Flows](flows.md) · [Evidence](evidence.md) · [Evaluation proposal](../../CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md) · ADRs: [0013](../../adrs/0013-code-intelligence-engine-native-provider.md) · [0014](../../adrs/0014-hybrid-typescript-rust-core.md) · [0015](../../adrs/0015-context-engine-six-module-architecture.md) · [0016](../../adrs/0016-context-reuse-and-sufficiency.md) · [0017](../../adrs/0017-search-contract-and-evaluation-surface.md) · [0018](../../adrs/0018-comment-and-fielded-lexical-index.md) · [0019](../../adrs/0019-repository-activity-and-project-change-context.md)
