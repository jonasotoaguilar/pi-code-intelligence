---
title: Context Engine — evidence and design register
owner: TBD
sources:
  - docs/CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md
  - docs/BENCHMARKS.md
  - docs/CIE_WORKSPACE_SCENARIOS.md
  - lib/intelligence/retrieval/budgets.ts
  - contracts/config.ts
  - lib/context/evidence/registry.ts
  - lib/pi/tools/read.ts
  - lib/code-intelligence/comment-index.ts
  - lib/intelligence/retrieval/fielded-lexical.ts
  - lib/intelligence/context/project-index.ts
  - lib/intelligence/context/change-context.ts
  - lib/intelligence/activity/service.ts
  - lib/pi/tools/activity.ts
  - tests/unit/context/evidence/registry.test.ts
  - tests/unit/pi/tools/read-reuse.test.ts
  - tests/unit/providers/code-intelligence-fielded-lexical.test.ts
  - tests/unit/intelligence/activity/service.test.ts
  - tests/unit/pi/tools/activity.test.ts
verified: 727549a
status: draft
---

# Evidence and design register

Tracked, reusable evidence for Context Engine and Context Reuse & Sufficiency decisions — without third-party names or URLs. Source identities live only in the local research dossiers (`docs/research/CONTEXT_ENGINE_BROAD_RESEARCH.md`, `docs/research/CONTEXT_REUSE_SUFFICIENCY_RESEARCH.md`, `docs/research/CONTEXT_SEMANTIC_TEST_VERIFICATION_RESEARCH.md`); entries below cite dossier sections generically (for example "local research dossier §3"). Numbers from external studies are design inputs, never targets and never presented as local results.

## Current benchmarks (this repository)

| Evidence | Numbers | Caveat |
|---|---|---|
| Offline frozen baseline, slice 0 (`buildContext` arm) | n=38 (33 gold, 5 abstention); micro P/R/F1 0.146/0.714/0.243; abstention 5/5; ≈970 estimated tokens/case; 0 duplicated/stale | Benchmark lexical provider, not production index; most per-language strata unmeasured |
| Multi-language warm reuse | Factual warm build reuses persisted facts with **0 reparse** (content-addressed) | One-fixture comparison at the time recorded; per-language cold/warm still the gate |
| CIE compare (one fixture) | In-process structural queries vs external-process baseline measured on a single fixture | Direction only; no corpus-wide claim |
| Full gates | 4302 unit / 301 integration tests passing at the recorded gate | Test counts prove behaviour, not retrieval quality |
| Search adoption (live architecture suite) | `search` called **4 times in 3/24 cells vs 172 `bash`**; verified ranges where called; A 24/24 vs S 23/24 (ordering failure), differences inside CIs crossing zero | Ceiling-saturated tasks, one model; adoption, not retrieval, is the measured bottleneck |
| Per-result bytes (efficiency shaping, T8) | Per-item prefixes raised per-result bytes while improving skim efficiency offline | Allocation metrics must decide keep/trim; byte caps are pinned |
| Evidence registry + gated read reuse (ADR-0016, commits `006fa60`/`c596bb3`) | Unit behaviour pinned in `tests/unit/context/evidence/registry.test.ts` and `tests/unit/pi/tools/read-reuse.test.ts` (whole-block/hash/observed/stable-class reuse; `session_tree` clearing); prompt clause pinned in `tests/unit/pi/prompts/context-reuse.test.ts` | Behaviour tests prove the rule, not adoption or necessary-call rates; live P1b arms have not run and no default is promoted |
| Comment index + in-memory fielded lexical prototype (ADR-0018, commit `28bbe23`) | Unit behaviour pinned in `tests/unit/code-intelligence/comment-index.test.ts`, `tests/unit/intelligence/retrieval/fielded-lexical.test.ts`, `tests/unit/providers/code-intelligence-fielded-lexical.test.ts` | Prototype only at that commit; retrieval-quality strata and live effect unmeasured |
| Comment-fact persistence in existing `blob_facts` (ADR-0018 decision 3 partial, commit `2b6ed4e`) | Parser `cie-comments`/`v1`, kind `comments:<language>:<lexer|textual-partial>`; validated + rebound to current path, warm reuse without re-extraction, corrupt/wrong-tier/oversize named gaps with re-extraction fallback; pinned in `tests/unit/code-intelligence/comment-facts-persist.test.ts` and `tests/unit/providers/code-intelligence-comment-persist.test.ts` | Fielded index itself stays in-memory; no schema bump/FTS5/embeddings; gate-off parity holds; live retrieval effect still unmeasured and no gate promoted by this alone |
| Benchmark-only `CF` arm + activity adoption counts (commit `727549a`) | `CF` = arm `S` surface on HEAD with `plannerBudgets`/`projectContext`/`staticAnalysis`/`contextReuse`/`fieldedLexical`/`repositoryActivity` on, `memoryContext`/`handoffContext` off, `activity_search`/`activity_get` selected (local-history only); report sums `activitySearchCalls`/`activityGetCalls`; 16-cell `S0,S,CE,CF` plan in `benchmarks/reports/context-live-plan.md` | Prepared/dry-run unit-tested, not run live; workflow-selectable only, in no default plan; live run still needs owner approval/cap, credentials and a real baseline checkout; no promotion follows |
| Project doc index / Rules Resolver / structural change context (ADR-0019 P3/P4, commit `a86e594`) | Unit behaviour pinned in `tests/unit/intelligence/context/project-index.test.ts` and `change-context.test.ts`; prompt wiring in `tests/unit/pi/index.test.ts` | Prompt path is textual-fallback only (no CIE facts per prompt turn); docs/config strata and D7 reach unmeasured |
| Repository activity service + experimental tools (ADR-0019 P5, commits `ca8dc0f`/`c596bb3`) | Unit behaviour pinned in `tests/unit/intelligence/activity/*.test.ts` (incl. real-git), `tests/unit/pi/tools/activity.test.ts`, gate-off absence in `tests/unit/pi/context-engine-wiring.test.ts` | Tools gated, default-off and unmeasured; repeated-unserved-intent evidence and leaks = 0 live proof still pending before promotion |
| Test intelligence + verification context + semantic intelligence (ADR-0020/0021/0022, commits `f5d4e9b`/`8387890`/`4e95439`, wiring in T4) | Unit behaviour pinned: test model/roles/relations/impact and retrieval adapter suites; verification store/freshness/coverage suites; semantic analysis/provider-registry suites; T4 pins gate-off parity (absent ≡ explicit false, byte-identical), gate-on provider-detail-only annotations with groups/completeness/limits unchanged, bash capture into the session store (raw output not retained, clearAll on compact/tree/start/shutdown) in `tests/unit/intelligence/retrieval/intelligence-gates.test.ts` and `tests/unit/pi/intelligence-gates-wiring.test.ts`; defaults audit names all three gates `alive` with `lib/pi/index.ts` readers | Behaviour tests only: no live arm has measured label accuracy, capture hit-rate/false-fresh rate, or hint usefulness; no gate promoted. Production test labels are path/name-signal based (partial), semantic hints syntactic-inferred (never verified), verification records have no model-facing consumer yet |
| Search limit/precedence fix (ADR-0017, commit `7b28bf5`) | Limit 1000 with per-route units and published filter precedence pinned in `tests/unit/pi/tools/search.test.ts` and `tests/unit/contracts/tool-descriptions.test.ts` | Contract correction only; no adoption/effect claim follows |

Prepared live arms (`S0`/`S`/`CE`/`CF`, 16 cells) dry-ran clean but have not run; memory/handoff gates remain unmeasurable in the live runner until an injection seam exists (see [CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md](../../CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md) §13).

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
| Evidence registry | Implemented behind `features.contextReuse`: keyed by workspace/session/branch/worktree/revision/path/range/content hash, ≤512 session-scoped entries; unifies delivered-block keys with visibility claims | Scattered per-tool caches only (status quo ante) |
| Cross-tool dedup | Implemented narrowly: gated `read` consults the registry for hash-verified whole-block reuse across tools | Wider dedup/omission beyond the whole-block path (still rejected/deferred pending measurement) |
| Masking + reference | Superseded evidence is masked with a recoverable handle (recall id / registry key), not summarized away | Model-written summaries (cost + silent-loss risk, above) |
| Context renderer | One rendering path decides full / masked / compact per item from availability state | Each tool formats independently (current, drifting) |
| Sufficiency policy | Implemented behind `features.contextReuse`: constant clause + deterministic reuse/selective-retrieve rule + feedback in gated `read` | Enforced skipping or wider omission (blocked on live over-use vs necessary-call measurement) |
| Test selection / verification capture / resident-server studies (local research dossier) | Dependency-graph test selection, capture-don't-execute verification filtering, and resident language-server cost studies jointly support: static impact labels (never execution orders), captured-result records with conservative freshness, and facts-derived semantics with an opt-in provider seam instead of a daemon | Study-reported mechanisms, not local results; identifiers in the dossier are as supplied and not re-verified |
| Fielded lexical + comment index | Implemented behind `features.fieldedLexical`: gated in-memory fielded index (weighted comment/doc field, explanatory queries only) built from comment facts that persist in the existing `blob_facts` store (commit `2b6ed4e`) | Full-text/FTS persistent production index before measurement and the Node-floor gate ([ADR-0018](../../adrs/0018-comment-and-fielded-lexical-index.md)) |

## Fractures and risks carried forward

See the fracture table in [README](README.md) (F1–F12). Evidence-specific risks: comment indexes can carry secrets/stale text (selective retrieval + existing sensitive exclusions); field weights can overfit one corpus (per-language strata, aggregate-only wins rejected); always-on prompt text taxes every turn (gates stay default-off); saturated benchmark tasks hide gains (hidden/fresh tasks reported separately).

## Open questions

- What sufficiency accuracy is required before reuse may skip a call beyond the shipped hash-verified whole-block path: zero wrong-skips, or a bounded rate with feedback? Gated implementation exists; the live threshold measurement does not. `TBD (owner: TBD)`.
- Which signals (observed reuse, recency, lexical cost) predict a redundant call in *our* traces? Needs the adoption instrumentation first.
- Does masking need host cooperation (transcript editing) or is guidance + registry enough? Host contract question; see [ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md).

## See also

[README](README.md) · [Flows](flows.md) · [CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md](../../CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md) · ADRs [0015](../../adrs/0015-context-engine-six-module-architecture.md) · [0016](../../adrs/0016-context-reuse-and-sufficiency.md) · [0017](../../adrs/0017-search-contract-and-evaluation-surface.md) · [0018](../../adrs/0018-comment-and-fielded-lexical-index.md) · [0019](../../adrs/0019-repository-activity-and-project-change-context.md)
