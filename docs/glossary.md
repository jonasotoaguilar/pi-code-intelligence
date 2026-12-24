---
title: Glossary
owner: TBD
sources:
  - contracts/evidence.ts
  - contracts/config.ts
  - lib/code-intelligence/manifest.ts
  - lib/context/delivered-functions.ts
  - lib/context/visibility/states.ts
  - lib/intelligence/context/engine.ts
verified: 727549a
status: current
---

# Glossary

Canonical terms for this project. One definition lives here; other documents link instead of redefining.

| Term | Meaning | Not to be confused with | In code |
|---|---|---|---|
| Context Engine | The system that turns one repository into bounded, verified, honestly-labelled evidence for the agent, behind default-off gates | The CIE store alone (only module 1) | `lib/intelligence/context/engine.ts` (`buildContext`), [feature overview](features/context-engine/README.md) |
| Code Intelligence / CIE | Module 1: content-addressed parsed facts plus per-workspace manifests, with honesty tiers per language | A code graph database holding source text (it stores no source text) | `lib/code-intelligence/manifest.ts`, [ADR-0013](adrs/0013-code-intelligence-engine-native-provider.md) |
| Knowledge, Memory & Execution | Module 2: non-code document/config extraction, the injected-only memory boundary, bounded command execution | A built-in memory store (none ships; writes are forced off) | `lib/providers/knowledge/**`, `lib/intelligence/context/memory-boundary.ts` |
| Static Analysis | Module 3: parsing captured diagnostics and gated lint detection | Running linters by default (trusted workspaces only, gate on only) | `lib/intelligence/context/static-analysis.ts` |
| Project & Change Context | Module 4: project rules/ecosystem discovery, git probes, semantic change summary, handoff verification | Repository activity search (separate gated front, ADR-0019) | `lib/intelligence/context/project.ts`, `project-wiring.ts`, `project-index.ts`, `change-context.ts` |
| Rules Resolver | Deterministic nearest-scope-first resolution of explicit project instruction files (paths, authority, scope); never lexical ranking | Project documentation search (ranking over the doc index) | `lib/intelligence/context/project-index.ts` (`resolveProjectRules`), [ADR-0019](adrs/0019-repository-activity-and-project-change-context.md) |
| Structural change context | Changed-file/symbol comparison enriching the git-authoritative textual diff; labelled structural vs textual, never claiming behaviour equivalence | The textual diff itself (authoritative; structural view enriches only) | `lib/intelligence/context/change-context.ts` (`compareStructuralChanges`); prompt delivery is textual-fallback only |
| Repository activity | Local-first history front: commit index from local git plus optional host-structured issue/PR items, with provenance/state/freshness and a pre-task cutoff | Project & Change Context (current-worktree state) and advisory memory (different provenance, never conflated) | `lib/intelligence/activity/**`, `lib/pi/tools/activity.ts`, [ADR-0019](adrs/0019-repository-activity-and-project-change-context.md) |
| `activity_search` / `activity_get` | Experimental gated tools (gate `features.repositoryActivity`): paged search over repository activity, and one item by recoverable ref in a bounded summary/patch/compare/worktree view; absent while the gate is off | `search` (code discovery over the current workspace) | `lib/pi/tools/activity.ts`, [TOOL_CONTRACTS](../contracts/TOOL_CONTRACTS.md#activity_search--activity_get-experimental-gated-by-featuresrepositoryactivity) |
| Selection & Routing | Module 5: query-shape intent, planner budgets, provider pools, fusion and reserved slots | A mandatory `mode` parameter (routing stays automatic) | `lib/intelligence/context/plan.ts`, `lib/intelligence/retrieval/**` |
| Verification & Agents | Module 6: per-range byte/hash verification, coverage, limits, Stop line | Post-hoc trust in provider output | `lib/intelligence/context/verification.ts`, `render.ts` |
| Context Reuse & Sufficiency | Cross-cutting concern: reusing fresh, visible evidence instead of re-calling tools, and deciding when evidence suffices | Prompt guidance alone | `lib/context/delivered-functions.ts`, `lib/context/evidence/registry.ts`, [ADR-0016](adrs/0016-context-reuse-and-sufficiency.md) |
| `contextReuse` | Default-off, tighten-only gate (`features.contextReuse`) enabling the evidence registry, hash-verified cross-tool whole-block `read` reuse, the constant sufficiency clause and sufficiency feedback; shipped reuse is unchanged while off | The shipped delivered-block reuse (always on, separate mechanism) | `contracts/config.ts`, `lib/pi/prompts/index.ts` (`CONTEXT_REUSE_PROMPT_CLAUSE`), [ADR-0016](adrs/0016-context-reuse-and-sufficiency.md) |
| Gate | A default-off, tighten-only config flag; shipped behaviour is byte-identical while off | A permission (gates never loosen ceilings or authorization) | `contracts/config.ts` (`features.plannerBudgets`, `projectContext`, `staticAnalysis`, `memoryContext`, `handoffContext`, `contextReuse`, `fieldedLexical`, `repositoryActivity`) |
| Evidence item | One bounded, sourced unit returned to the model (range, section, property, match), with provenance and tier | Raw tool output (items are verified and labelled) | `contracts/evidence.ts` (`SourceEvidence`, `SymbolEvidence`, `Evidence`) |
| Delivered block | A whole `[startLine, endLine]` block `search` already showed uncropped, recorded with a line fingerprint | A read snapshot (hash of raw file bytes for the stale-edit guard) | `lib/context/delivered-functions.ts` (`DeliveredBlock`) |
| Visibility | What the registry can prove about a delivered result: presence in the observed pre-request transcript, bounded by invalidation events | "The model saw it" (unprovable; no `visible` state exists) | `lib/context/visibility/states.ts`, [ADR-0010](adrs/0010-context-visibility.md) |
| Freshness | Whether held index/session state still matches current bytes and store revision; mismatches are labelled `stale` with reasons | `current` in the evidence contract vs CIE manager `fresh` (same idea, two vocabularies) | `lib/code-intelligence/indexer.ts`, `contracts/evidence.ts` (`Freshness`) |
| Revision | Monotonic per-workspace manifest counter; moves only on real content change | Git HEAD (recorded separately in handoff bundles) | `manifests.revision` in `lib/code-intelligence/manifest.ts` |
| Tier | Producer honesty label per language/span: `verified-syntax`, `delegated-AST`, `textual-partial`, `unknown`; never upgraded on receipt | Confidence (`verified/inferred/ambiguous`) in the evidence contract | `lib/intelligence/context/handoff.ts`, CIE query |
| Coverage / Stop | Completeness (`complete-within-scope/partial/unknown`) plus named limits/unresolved, ending in a decisive Stop line | Empty results (empty is never proof of absence) | `lib/intelligence/retrieval/render.ts` (`stopLine`) |
| Sufficiency | The judgement that existing fresh visible evidence covers a question, so a new call is unnecessary (implemented as deterministic rules + feedback behind `features.contextReuse`; measurement/promotion pending) | Completeness of one call's result (a property of the answer, not of the need) | `lib/context/evidence/registry.ts`, [ADR-0016](adrs/0016-context-reuse-and-sufficiency.md) |
| Observed reuse | A recorded instance of evidence being delivered/read again after already being available; the cheap local signal for redundancy | Cache hits in the CIE store (parse reuse, not model-visible reuse) | proposed measurement; nearest existing code: token ledger |
| Evidence registry | Session-scoped keyed store (workspace/session/branch/worktree/revision/path/range/content hash, ≤512 entries FIFO) unifying delivered-block keys with freshness classes and transcript-observed claims; dies with the session and clears on `session_tree` | The visibility registry alone (claims about transcript presence, no content keys); a persistent store (none exists) | `lib/context/evidence/registry.ts`, [data](features/context-engine/data.md), [ADR-0016](adrs/0016-context-reuse-and-sufficiency.md) |
| Comment index | Tier-honest extraction of comment/documentation facts (doc-comments, leading/inline comments, file headers, TODO-class tags) associated where the grammar tier supports it; never satisfies structural coverage. Behind `features.fieldedLexical`, facts persist in the existing `blob_facts` store (parser `cie-comments`/`v1`, kind `comments:<language>:<lexer|textual-partial>`, validated and rebound to the current path; corrupt/wrong-tier/oversize payloads named with re-extraction fallback) | Structural code facts (different tier/provenance, never upgraded) | `lib/code-intelligence/comment-index.ts`, `getStoredCommentFacts`/`storeCommentFacts` in `lib/code-intelligence/indexer.ts`, [ADR-0018](adrs/0018-comment-and-fielded-lexical-index.md) |
| Fielded lexical index | In-memory weighted index over name/signature/path/docs/comments/code fields for explanatory queries; frozen default weights, named caps, per-field ablation; prototype behind `features.fieldedLexical`, rebuilt per build from persisted comment facts + declarations (the index itself is not persisted) | A persistent full-text/FTS index (not built; schema unchanged — comment facts ride the existing `blob_facts` store, no schema bump) and dense/embeddings retrieval (not used) | `lib/intelligence/retrieval/fielded-lexical.ts`, provider explanatory search branch and `searchLexical` seam in `lib/providers/code-intelligence.ts`, [ADR-0018](adrs/0018-comment-and-fielded-lexical-index.md) |
| Handoff | A host-supplied bundle of span references (no source text) keyed by worktree identity + revision, re-verified on receipt | Delegation itself (the host owns routing; the bundle only carries evidence) | `lib/intelligence/context/handoff.ts` |
| Token ledger | Additive usage accounting per section/provider/tool; reported by `doctor`, never enforced | Billing data (estimates are `bytes/4`, labelled `not-billing`) | `contracts/telemetry.ts`, `lib/telemetry/ledger.ts` |
| Planner | Internal budget narrowing inside shipped ceilings (gate `features.plannerBudgets`) | A model-facing profile parameter (none is published on `search`) | `lib/intelligence/context/plan.ts`, [ADR-0017](adrs/0017-search-contract-and-evaluation-surface.md) |
| Recall | Reading back a bounded captured tool result from the per-(workspace, session) store | Re-running the original command (reads stored bytes only) | `lib/context/recall/service.ts`, [ADR-0006](adrs/0006-session-recall-store.md) |
| Stable prefix | The prompt section kept byte-stable across turns so prefix caching works; volatile arms trail it | The whole system prompt (volatile blocks make it not prefix-stable) | `lib/intelligence/context/stable-prefix.ts` |

## See also

[System context](architecture/c4-context.md) · [Context Engine](features/context-engine/README.md) · [ADR list](README.md#decision-records)
