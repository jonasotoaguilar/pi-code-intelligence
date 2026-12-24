---
title: 0018 — Comment/documentation index and fielded lexical index
owner: TBD
sources:
  - docs/CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md
  - lib/code-intelligence/**
  - lib/intelligence/retrieval/budgets.ts
verified: 727549a
status: current
---

# 0018. Comment and fielded lexical index

- **Status:** accepted — implemented behind default-off gates
- **Date:** 2026-12-24
- **Deciders:** TBD (owner decision needed on the Node floor question, Open questions)
- **Affects:** CIE (module 1) indexing/storage; module 5 retrieval/ranking; CIE store schema

## Context

Two measured gaps (proposal G1/G2): comments and docstrings have no stored,
symbol-associated representation — comment text surfaces only as unassociated lexical
lines, so "which symbol is documented to do X", TODO/issue-reference, and explanatory
prose queries have no honest structural answer. And there is no production lexical index:
no fielded BM25, tokenisation beyond partial ASCII camel/snake splitting, and the indirect
prose term budget is capped at 2 terms (`budgets.ts` `maxTerms: 2`). A full-text index was
probed on observed runtimes but is **unverified on the declared Node floor** and shipped
nowhere (proposal §8.1). The CIE store today is one content-addressed SQLite store
(`blob_facts` keyed by content hash + parser + parser version + kind; per-workspace
manifests; `user_version` 1; refuse-newer-never-downgrade). Any new index must inherit
that freshness discipline rather than start a second stack. Research in the local dossier
(`docs/research/CONTEXT_REUSE_SUFFICIENCY_RESEARCH.md` §5–§6) adds the cost shapes:
lexical methods need no model calls; embedding/LLM classification variants add packaging,
privacy, and drift costs with no local evidence of need.

## Decision

1. **Comment/Documentation Index, attached where the grammar tier supports it.** Per-language
   conventions, tier-honest: docstrings, doc-comments (including JSDoc/TSDoc-style and
   Rustdoc-style blocks where the parser exposes them), leading comments → following
   declaration, inline comments → enclosing symbol, file headers → file (unattached),
   inline tags (TODO/FIXME-class and issue references) as labelled items. Textual-partial
   languages get labelled text units, never fabricated associations. Comment/documentation
   items carry that provenance + tier and **never satisfy structural coverage**.
2. **Fielded lexical index over the same snapshot.** Fields: name, signature, path,
   documentation, comments, code — weighted per arm, weights frozen per arm, ablated
   per-field. Code-aware tokenisation: camelCase/snake_case/kebab splitting plus identifier
   and prose token streams. **Index broadly, retrieve selectively:** comment/documentation
   fields join ranking only for explanatory/prose intent, comment/tag queries, or
   symbol+documentation patterns; code-shaped queries pay no comment noise.
3. **Storage: measure in memory first; persist only into the existing store.** (1) Prototype
   over the loaded snapshot in memory; measure quality, index size, build cost offline.
   (2) Only on a pass, extend the existing SQLite store with a schema version bump
   (1 → 2): comment-fact kinds beside `blob_facts`, and a full-text virtual table for
   lexical fields if the floor gate passes — carrying over refuse-newer, named
   corrupt/over-large fallback, and parser-version invalidation by key. No second index
   stack, no new dependency without its own gate (proposal §8.1).
4. **Floor gate:** the full-text engine must be observed working on the declared Node floor,
   or the floor is raised by explicit owner decision, before persistence ships. Until then
   the in-memory prototype is the deliverable.
5. **No models:** no LLM classification of comments, no embeddings in this front. Per-language
   conventions are parser facts; where a parser exposes nothing, the tier says so.
6. **Privacy/exclusions inherited:** existing sensitive/ignored/dotfile exclusions and
   no-symlink-descent rules apply to comment text exactly as to code; comments may carry
   secrets or stale TODOs, which is why provenance labelling and selective retrieval are
   part of the decision, not follow-ups.
7. **Evaluation gates (proposal §12/§15 P2):** comment/documentation and NL strata improve
   at bounded index size/latency/memory/disk and result payload; code-shaped strata
   unchanged; per-language × tier reported separately. The prose term budget above 2 is
   raised only inside the arm.

## Alternatives considered

| Option | Why not |
|---|---|
| LLM classification/summarisation of comments at index time | Cost, drift, and a model call on the indexing path; parser-exposed conventions cover the association cases honestly |
| Embeddings/dense retrieval as the comment solution | New model packaging + privacy surface; unproven on per-language strata; evaluation-only on a named gap (proposal §7.5) |
| Separate comment-only tool | Surface growth; comments belong in `search` ranking as labelled fields (ADR-0017) |
| Second standalone index store/daemon | Duplicates freshness, worktree manifests, and invalidation that the CIE store already owns |
| Persist first, measure later | Schema bumps are one-way for shipped stores; in-memory-first keeps the discard path free (proposal §15 P2) |

## Consequences

- **Good:** explanatory queries gain associated, tier-honest evidence; NL/prose routing
  stops depending on a 2-term budget; one store keeps one freshness story across structural,
  comment, and lexical facts.
- **Bad / costs to measure, not assume:** index memory/disk growth; result payload growth
  if comment fields leak into code-shaped answers; a schema v1→v2 migration with
  refuse-newer behaviour for older builds; parser-version bumps invalidating comment
  facts exactly like code facts.
- **Follow-ups:** P0 comment/documentation gold corpus; P2 in-memory prototype with
  per-field ablation; owner decision on the Node floor (Open questions).

## Features affected

CIE fact extraction and store (module 1); retrieval fields/ranking (module 5), gated;
benchmarks (comment/NL strata, per-language reporting).

## Implementation notes (2026-12-24)

The in-memory prototype (decision 3 step 1) landed behind the default-off,
tighten-only gate `features.fieldedLexical`. Commit `2b6ed4e` then landed
decision 3's comment-fact persistence into the **existing** `blob_facts` store
(no schema bump): parser `cie-comments`, version `v1`, kind
`comments:<language>:<lexer|textual-partial>`; payloads validate against
language, byte/UTF-16 length and declarations key and restore onto the
current path, so warm builds reuse them without re-extraction across
sessions/worktrees (gate-off performs no lookup or write). Corrupt,
wrong-language/tier, mismatched-declaration or oversize payloads surface as
named `comment-fact-unusable:<path>` / `comment-fact-not-cached:<path>:<reason>`
gaps with honest re-extraction fallback, never fabricated facts. This is a
**partial** fulfilment of decision 3: comment facts persist without the
schema v1→v2 bump, but the full-text virtual table and the decision 4
Node-floor gate remain open, and the fielded lexical index itself still
remains in-memory, rebuilt from persisted comment facts + declarations.
Commit `28bbe23` (prototype): tier-honest comment extraction (`lib/code-intelligence/comment-index.ts`:
doc-comments/docstrings, leading/inline comments, file headers and TODO-class
tags, associated only where the grammar tier supports it, never satisfying
structural coverage) and the in-memory fielded lexical index
(`lib/intelligence/retrieval/fielded-lexical.ts`: name/signature/path/docs/
comments/code fields, frozen default weights with per-field ablation, named
caps), wired into the CIE provider as the `fieldedLexical` option and the
provider explanatory search branch (with the `searchLexical` seam for callers) consulted only for explanatory queries (commit `c596bb3`
wires `features.fieldedLexical` to that option). No CIE schema bump, no
FTS5/full-text persistence, no new dependency and no embeddings/model calls.
Tests: `tests/unit/code-intelligence/comment-index.test.ts`,
`tests/unit/intelligence/retrieval/fielded-lexical.test.ts`,
`tests/unit/providers/code-intelligence-fielded-lexical.test.ts`, plus
`tests/unit/code-intelligence/comment-facts-persist.test.ts` and
`tests/unit/providers/code-intelligence-comment-persist.test.ts` for the
`2b6ed4e` persistence. Still open: decision 3 step 2's full-text virtual
table (and any schema v1 → v2 migration it would need) and the decision 4
Node-floor gate — the Node-floor question blocks full-text persistence, not
comment-fact persistence (landed above) or this prototype — plus
per-language parity order and comment payload caps under the P2 strata.

## Open questions

- Node floor: observe the declared floor for the full-text engine, or raise the floor?
  Owner decision (proposal §16.2); blocks full-text persistence, not comment-fact
  persistence in `blob_facts` (commit `2b6ed4e`) or the prototype.
- Per-language parity order for comment conventions and tokenisation (which languages'
  doc-comment styles first), judged by P0 strata (proposal §16.8).
- Comment payload caps inside existing byte budgets: how much comment text may ride along
  on a symbol result before it becomes allocation noise? Measured in P2, not set here.
- Issue-reference tags: labelled items only, or also resolvable handles into module 4
  activity context (ADR-0019)? TBD; no resolver without the activity front.
