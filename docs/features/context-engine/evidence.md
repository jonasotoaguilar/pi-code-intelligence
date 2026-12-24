---
title: Context Engine — evidence and design register
owner: TBD
sources:
  - docs/CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md
  - docs/BENCHMARKS.md
  - docs/CIE_WORKSPACE_SCENARIOS.md
  - lib/intelligence/retrieval/budgets.ts
  - contracts/config.ts
verified: 1e67133
status: draft
---

# Evidence and design register

Tracked, reusable evidence for Context Engine and Context Reuse & Sufficiency decisions — without third-party names or URLs. Source identities live only in the local research dossiers (`docs/research/CONTEXT_ENGINE_BROAD_RESEARCH.md`, `docs/research/CONTEXT_REUSE_SUFFICIENCY_RESEARCH.md`); entries below cite dossier sections generically (for example "local research dossier §3"). Numbers from external studies are design inputs, never targets and never presented as local results.

## Current benchmarks (this repository)

| Evidence | Numbers | Caveat |
|---|---|---|
| Offline frozen baseline, slice 0 (`buildContext` arm) | n=38 (33 gold, 5 abstention); micro P/R/F1 0.146/0.714/0.243; abstention 5/5; ≈970 estimated tokens/case; 0 duplicated/stale | Benchmark lexical provider, not production index; most per-language strata unmeasured |
| Multi-language warm reuse | Factual warm build reuses persisted facts with **0 reparse** (content-addressed) | One-fixture comparison at the time recorded; per-language cold/warm still the gate |
| CIE compare (one fixture) | In-process structural queries vs external-process baseline measured on a single fixture | Direction only; no corpus-wide claim |
| Full gates | 4302 unit / 301 integration tests passing at the recorded gate | Test counts prove behaviour, not retrieval quality |
| Search adoption (live architecture suite) | `search` called **4 times in 3/24 cells vs 172 `bash`**; verified ranges where called; A 24/24 vs S 23/24 (ordering failure), differences inside CIs crossing zero | Ceiling-saturated tasks, one model; adoption, not retrieval, is the measured bottleneck |
| Per-result bytes (efficiency shaping, T8) | Per-item prefixes raised per-result bytes while improving skim efficiency offline | Allocation metrics must decide keep/trim; byte caps are pinned |

Prepared live arms (`S0`/`S`/`CE`) dry-ran clean but have not run; memory/handoff gates remain unmeasurable in the live runner until an injection seam exists (see [CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md](../../CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md) §13).

## Study cards (anonymized; identities in the local dossiers)

| Card | Finding (as reported) | Caveat / implication here |
|---|---|---|
| Hidden-state tool-necessity probe (local research dossier, reuse/sufficiency section) | Hiding already-known state from the prompt cut tool calls ≈38% with accuracy −1.7pp; hidden states were **required** input in some cells, so the probe's own ablation shows state is sometimes load-bearing, not decoration | Supports a sufficiency check, but warns: masking state can remove necessary input. Reuse must be fresh + covering, never blind |
| Scope-aware prompting study | Explicit scope wording lifted success 63.5% → 83–93% on one language family | Necessary-call tradeoff: scope guidance also suppresses some calls that were needed. Measure per route, not aggregate |
| Context-graph observed-reuse study | Observed reuse, recency and lexical-cost signals cut redundant retrieval ≈10–32% | Signals are cheap and local (our ledger/visibility data); effect size is study-reported, not ours |
| Observation masking vs summarization study | Masking/suppressing superseded observations cut cost ≈50%; masking matched or beat model-written summaries in 3 of 5 comparisons | Masking + reference ("masked, see handle") is cheaper and more faithful than generating summaries; summaries can silently lose the needed line |
| Tool-failure taxonomy (4-class) | Failures cluster into: wrong-tool choice, wrong-scope, malformed-argument, and premature-stop classes | Maps to our Stop/coverage design: each class has a different fix (guidance, scope precedence, schema, sufficiency) — do not treat "adoption" as one problem |
| Multi-turn follow-up caveat | Follow-up turns reuse prior context implicitly; single-turn measurements overstate per-turn savings | Live arms must report multi-turn residual occupancy, not only first-turn cost |
| Instruction-file cost study | Always-on instruction files cost ≈+20% tokens with no resolution gain in the measured setup | Keep prompt arms bounded and gated; stable-prefix discipline exists precisely because always-on text is not free |
| 2026 preprints (several, flagged in dossier) | Dated future-dated identifiers; findings treated as hypotheses | Re-read before citing externally; never convert into targets (dossier §8 evidence limits) |

> Inferred: the five load-bearing implications for this project are (1) sufficiency must distinguish "already known" from "hidden but required", (2) masking with a recoverable reference beats generated summaries, (3) observed-reuse/recency signals are local and cheap, (4) failure classes need separate fixes, (5) adoption is measured before retrieval features are funded.

## Design ideas and alternatives (proposed, evaluation-gated)

| Idea | Shape | Alternative rejected / deferred |
|---|---|---|
| Evidence registry | Keyed by workspace/branch/revision/range/content hash; unifies delivered blocks, visibility claims, recall handles, diagnostics | Scattered per-tool caches only (status quo) |
| Cross-tool dedup | `search`/`read`/`recall`/prompt arms consult one registry before delivering bytes again | Per-tool novelty demotion only (current) |
| Masking + reference | Superseded evidence is masked with a recoverable handle (recall id / registry key), not summarized away | Model-written summaries (cost + silent-loss risk, above) |
| Context renderer | One rendering path decides full / masked / compact per item from availability state | Each tool formats independently (current, drifting) |
| Sufficiency policy | Question → needs new evidence? → fresh visible reuse → selective retrieve → sufficiency/feedback, with counters | Prompt guidance only (current Stop line) |
| Fielded lexical + comment index | Separate weighted comment/doc field; per-language gated prototype | Schema-first production index before measurement ([ADR-0018](../../adrs/0018-comment-and-fielded-lexical-index.md)) |

## Fractures and risks carried forward

See the fracture table in [README](README.md) (F1–F12). Evidence-specific risks: comment indexes can carry secrets/stale text (selective retrieval + existing sensitive exclusions); field weights can overfit one corpus (per-language strata, aggregate-only wins rejected); always-on prompt text taxes every turn (gates stay default-off); saturated benchmark tasks hide gains (hidden/fresh tasks reported separately).

## Open questions

- What sufficiency accuracy is required before reuse may skip a call: zero wrong-skips, or a bounded rate with feedback? `TBD (owner: TBD)`.
- Which signals (observed reuse, recency, lexical cost) predict a redundant call in *our* traces? Needs the adoption instrumentation first.
- Does masking need host cooperation (transcript editing) or is guidance + registry enough? Host contract question; see [ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md).

## See also

[README](README.md) · [Flows](flows.md) · [CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md](../../CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md) · ADRs [0015](../../adrs/0015-context-engine-six-module-architecture.md) · [0016](../../adrs/0016-context-reuse-and-sufficiency.md) · [0017](../../adrs/0017-search-contract-and-evaluation-surface.md) · [0018](../../adrs/0018-comment-and-fielded-lexical-index.md) · [0019](../../adrs/0019-repository-activity-and-project-change-context.md)
