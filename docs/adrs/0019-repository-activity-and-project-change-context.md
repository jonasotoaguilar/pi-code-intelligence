---
title: 0019 — Repository activity and project/change context
owner: TBD
sources:
  - docs/CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md
  - lib/intelligence/context/project.ts
  - lib/intelligence/context/project-wiring.ts
  - lib/code-intelligence/**
verified: c596bb3
status: current
---

# 0019. Repository activity and project/change context

- **Status:** accepted — implemented behind default-off gates
- **Date:** 2026-12-24
- **Deciders:** TBD (owner approval required for any host-adapter scope; proposal §16.4)
- **Affects:** Project & Change Context (module 4 categories 4a/4b and proposed Repository
  Activity submodule); CIE facts reuse; evaluation harness (contamination guard)

## Context

History-shaped questions ("why/when did X change", who touched this, what changed in this
area) are currently unserved or partially served (proposal G4–G6): version-control parsers
exist (log, name-status, numstat, blame, co-change) but prompt delivery labels changed
files textually and blame/co-change/log have no model-facing consumer; semantic/structural
diff is library-only; Project Context knowledge extraction is on-demand, unindexed, and
gated off; Repository Activity (commit/issue/pull-request search) is entirely absent — no
index, no tools, anywhere in code or contracts. The six-module map (ADR-0015) places these
as categories/submodules of module 4 behind existing ports, not as new modules or tools.

## Decision

1. **Module shape:** module 4 keeps three categories with submodules — Project Context
   (Documentation/ADR indexes, deterministic Rules Resolver, Ecosystem Detector, Command
   Catalog, Configuration Index), Change Context (Workspace State, Change Snapshot,
   Structural Diff, Change Impact, Comparison Engine), and Repository Activity (Commit
   Index, optional Issue/PR adapter, Relationships). Submodule states today/proposed are
   inventoried in proposal §7.2–7.4; this ADR records the decisions, not the inventory.
2. **Git is authoritative for textual diff.** Structural diff **enriches only**: added/
   removed/modified symbols and dependency/test candidates derived from CIE facts at the
   compared revisions, labelled structural-vs-textual on disagreement, moves/renames
   labelled structural, behaviour equivalence never claimed. Where CIE tier or facts do
   not support a structural view, the fallback is the textual diff, named as such.
3. **Commit Index (local-first).** Subject/body/trailers, touched paths, changed symbols
   where cheap at the indexed revision; blame/co-change from existing parsers. Retrieval
   is BM25-style lexical matching over messages/paths/changed symbols (fielded per
   ADR-0018 mechanics where landed). Co-change is a similarity signal, **never** presented
   as dependency or intent. A temporal per-revision symbol index is deferred until a
   measured stratum demands it.
4. **Issue/PR adapter: optional, structured, local-first.** Only via the host's existing
   structured CLI/API output (parsed structured data, never scraped prose, never a
   mandatory service). Guards: pre-task cutoff (items created after the task base revision
   are contamination — any leak fails the arm, proposal §12.2); state and trust labelled
   (an open proposal is **not** an approved decision); freshness named; adapter failure or
   absence = named `unavailable`, never fabricated items; explicit references (stated in
   messages/trailers/task text) kept as a separate provenance kind from inferred links.
5. **Low-history degradation:** shallow/single-commit/imported-history repositories abstain
   (`unknown`/`partial` with reason), mirroring CIE tier honesty. No synthesis from thin
   history.
6. **No mandatory external host, no duplicate memory.** Commits come from local history;
   the adapter is removable without affecting any other front. Repository-derived context
   and the external memory boundary (module 2) stay separate provenances; neither writes
   the other (ADR-0015, proposal §7.6/§11).
7. **Tools gated after measurement.** `activity_search`/`activity_get` remain experimental
   benchmark contracts (ADR-0017, proposal §5) until repeated unserved intents are measured
   in live arms; promotion requires the §12.4 acceptance set plus leaks = 0.

## Alternatives considered

| Option | Why not |
|---|---|
| Mandatory hosted issue/PR integration as the activity source | Credential/rate-limit coupling; excludes local-only and offline workspaces; commits are the local-authoritative core |
| Scraping rendered pages/prose APIs | Brittle, unversioned, trust-unsafe; structured host output only |
| Presenting co-change/blame inference as intent or authorship decisions | Inference mislabelled as fact; explicit-vs-inferred provenance kinds are the honesty mechanism |
| Temporal symbol-history index up front | Cost before demand; HEAD-revision changed symbols cover the measured questions first |
| Routing activity through the persistent-memory backend | Wrong provenance: repository history is verifiable local data, not advisory memory; duplication forbidden (proposal §11) |
| Shipping activity tools behind a default-off gate now | Unmeasurable surface (ADR-0017); contracts first, tools on evidence |

## Consequences

- **Good:** history questions get local, labelled, cutoff-safe answers; structural diff
  finally reaches the model without displacing the authoritative textual diff; project
  rules resolve deterministically instead of ranking as documents.
- **Bad / risks:** commit-index size on long histories (bounded by the P5 prototype
  measurement, proposal §15); adapter trust/credential surface must stay opt-in and
  removable; contamination risk is permanent — the cutoff guard is harness-enforced, and
  a leak is an arm failure, not a warning.
- **Follow-ups:** P3 Project Context index + Rules Resolver and `search` reach test
  (ADR-0017 D7); P4 structural-diff delivery; P5 commit index → optional adapter →
  experimental arms, in that order (proposal §15).

## Features affected

Module 4 (all three categories); CIE fact reuse for structural diff; module 5 only via the
gated `search` reach test; benchmarks (historical strata, contamination guard, activity
stub with cutoff).

## Implementation notes (2026-12-24)

Landed behind the default-off, tighten-only gate `features.repositoryActivity`
(activity) and the existing `features.projectContext` gate (project/change);
no default changed and gate-off behaviour is byte-identical. Commits:
`a86e594` — project documentation index + deterministic Rules Resolver
(nearest-scope-first, never lexical ranking) and structural change context
(git-authoritative textual diff enriched only, structural-vs-textual labelled,
no behaviour-equivalence claim) in `lib/intelligence/context/project-index.ts`
and `change-context.ts`; `ca8dc0f` — local commit index, optional structured
issue/PR adapter seam (host-injected only; the shipped default constructs no
network/credentialed adapter) and service (`lib/intelligence/activity/**`)
plus the experimental `activity_search`/`activity_get` tool factories
(`lib/pi/tools/activity.ts`); `c596bb3` — composition wiring: tools register
at `session_start` only while the gate is on, `RegisterOptions.activityStructuredProvider`
and `activityCutoff` (pre-task cutoff enforced by the service; post-cutoff or
unprovable items filtered/refused, never leaked) are consulted only gate-on,
and project/change prompt additions are delivered under `features.projectContext`
via the turn's task text through `renderProjectAndChangeAdditions` as
textual-fallback only (no CIE facts are built per prompt turn; symbol-claiming
diff APIs remain available with CIE facts plus a non-textual tier). Tests:
`tests/unit/intelligence/context/project-index.test.ts`,
`change-context.test.ts`, `tests/unit/intelligence/activity/*.test.ts`
(including a real-git case), `tests/unit/pi/tools/activity.test.ts`, and
wiring cases in `tests/unit/pi/index.test.ts` /
`context-engine-wiring.test.ts`. Still open: decision 7 promotion — repeated
unserved-intent measurement and leaks = 0 in live arms before the tools earn
anything beyond experimental; commit-index retention/GC and temporal symbol
index questions below remain open.

## Open questions

- Is the issue/PR adapter in scope at all, and under what trust/credential rules, or local
  commits only? Owner decision (proposal §16.4).
- Commit-index retention/GC on very long histories, and when the temporal symbol index
  earns reconsideration. TBD on P5 measurements.
- Changed-symbols-at-revision cost: computed at index time, query time, or cached lazily?
  Decide in the P5 prototype with numbers.
- Explicit-reference linking depth (message trailers only, or also task-text references)?
  Proposal §10 limits injection to explicit task-text references; index-time linking scope
  TBD.
