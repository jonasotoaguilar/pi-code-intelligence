---
title: 0015 — Context Engine six-module architecture
owner: TBD
sources:
  - docs/CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md
  - docs/CONTEXT_ENGINE_EVOLUTION_PLAN.md
  - lib/code-intelligence/**
  - lib/intelligence/context/**
  - lib/intelligence/retrieval/**
verified: 1e67133
status: current
---

# 0015. Context Engine six-module architecture

- **Status:** accepted
- **Date:** 2026-12-24
- **Deciders:** project owner (recorded decision; this ADR documents the agreed map)
- **Affects:** Code Intelligence, Knowledge/Memory/Execution, Static Analysis, Project & Change
  Context, Selection & Routing, Verification & Agents; feature documentation under
  `docs/features/context-engine/` (planned path, owned by the feature-docs worker)

## Context

The Context Engine grew by slices behind default-off gates on top of the shipped discovery
tools. Without a recorded architecture decision, later fronts (lexical/comment indexing,
repository activity, reuse & sufficiency — ADR-0016…0019) risk being added as new modules,
tools, or parallel stacks instead of being wired into the existing composition. The agreed
map already exists in normative form: evolution plan §5.1 ("Six-module map") and the
evaluation proposal §7. This ADR accepts that map as the architecture decision and records
only the decision, boundaries, and consequences; module detail lives in the plan and in the
feature documents, linked rather than duplicated here.

The six modules (design-level modules, not files or tools; providers are internal, tools and
hooks are the only model-facing surface):

| # | Module | Responsibility (one line; detail in plan §5.1) |
|---|---|---|
| 1 | Code Intelligence (CIE) | Code facts/graph/evidence: symbols, imports/exports, relations, tests, impact, flow, multi-language tiers, freshness/store |
| 2 | Knowledge, Memory & Execution | Documentation/configuration knowledge, injected persistent memory (external, read-only, advisory), session execution context (read snapshots, recall, delivered-block reuse, token ledger) |
| 3 | Static Analysis | Normalized diagnostics (compiler/linter/structured test failures), static-vs-executed labels, feeds claim verification |
| 4 | Project & Change Context | Project rules/docs/decisions, manifest/ecosystem/command discovery, version-control status/diff/log/blame/co-change, structural changed-symbol diff with textual fallback |
| 5 | Selection & Routing | Task/intent classification, routing, retrieval/ranking/dedupe, tier-aware expansion, budgets, assembly/render |
| 6 | Verification & Agents | Claim verification against current bytes/diagnostics, coverage honesty, cross-agent handoff keyed by worktree+revision, provenance/tier labels |

## Decision

We will keep the six-module architecture as the single Context Engine map:

1. **Preserve the six modules and their boundaries.** New capability lands as a submodule or
   provider inside an existing module (proposal §7 shows the current/submodule split for
   Project, Change, and Activity categories under module 4), never as a seventh module,
   without a superseding ADR.
2. **Providers internal, surface minimal.** No module is exposed as a model-facing tool by
   default; `search` remains the single discovery tool and hooks the single delivery
   refinement surface (proposal §5, §9, §10).
3. **One fact, one place.** This ADR links the evolution plan §5.1 and the feature documents
   (`docs/features/context-engine/`, planned) instead of restating module internals; when
   detail changes, the plan/feature doc changes and this ADR is unaffected unless a boundary
   moves.
4. **Fail-open optimisation, fail-closed authorisation** (proposal §2.8) stays the cross-module
   rule: optimisation layers degrade to shipped behaviour; authorisation (scope, trust,
   memory writes) never widens silently.
5. **External context is not a module.** Web/external fetch remains deferred (evolution plan
   §5.1, slice 8) and enters only by an explicit later decision.

## Alternatives considered

| Option | Why not |
|---|---|
| One unified context-bundle tool over all modules | Schema bloat; duplicates `search`; weakens per-module honesty labels (evolution plan §4) |
| Split tools per module (one per provider) | Surface proliferation; adoption already bottlenecked on the one existing tool (proposal §6) |
| Add modules per front (lexical index, activity, reuse as modules 7–9) | Fragments budgets, ranking, freshness, and verification that modules 1/5/6 already own; rejected in favour of submodules behind existing ports (proposal §7) |
| Document the map only in the plan, no ADR | The map constrains ADR-0016…0019 and future fronts; it needs the durability and status marker of an accepted decision |

## Consequences

- **Good:** every new front has an assigned home before it is designed; budgets, ranking,
  dedupe, freshness, and verification stay single-owned (modules 5/6, CIE store); promotion
  of any front is a gate decision inside a module, not a topology change.
- **Bad:** module 4 accumulates three categories (Project, Change, Activity) whose boundaries
  must be policed in review; module 2 mixes knowledge, memory boundary, and execution
  context, so its three provenances must stay labelled and separate.
- **Follow-ups:** feature documents under `docs/features/context-engine/` (other worker)
  carry per-module components/data/flows; ADR-0016…0019 place their fronts inside modules
  2/4/5 as submodules/cross-cutting policy, consistent with this decision.

## Features affected

All six modules; most concretely module 4 submodules (proposal §7.2–7.4), module 5 shared
retrieval (§7.5), and the module 2 execution-context stores that ADR-0016 extends.

## Open questions

- Does Repository Activity stay a submodule of module 4 indefinitely, or earn module status
  if P5 evidence promotes it (proposal §15)? Decide on P5 data, not now.
- Module 2's internal split (knowledge vs memory boundary vs execution) — keep one module
  with labelled provenances (current), or split when a second consumer appears? Revisit only
  on a consumer, not on tidiness.
