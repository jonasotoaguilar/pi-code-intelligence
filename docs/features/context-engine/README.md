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
verified: 727549a
status: current
---

# Context Engine

The Context Engine turns one repository into bounded, verified, honestly-labelled evidence for the agent: it indexes structure, retrieves by query shape, verifies every returned range against current bytes, and reports coverage, limits and a Stop line instead of claiming completeness it cannot prove. It serves the agent user through the single `search` discovery tool (plus `read`/`recall` and gated prompt delivery). Slices 0–7 are implemented behind default-off, tighten-only gates; slice 8 (partial-overlap delta, dense retrieval, external fetch) is deferred.

Three further fronts shipped behind default-off, tighten-only gates in the same posture: **Test Intelligence** (`features.testIntelligence`, [ADR-0020](../../adrs/0020-test-intelligence.md)) labels shown items with semantic test roles/frameworks and impact candidates as static metadata — never executed; **Verification Context** (`features.verificationContext`, [ADR-0021](../../adrs/0021-verification-context.md)) captures already-produced Bash verification results into a session-scoped store with conservative freshness — never produced, skipped or rewritten; **Semantic Intelligence** (`features.semanticIntelligence`, [ADR-0022](../../adrs/0022-semantic-intelligence.md)) adds bounded syntactic-inferred contract hints from existing facts — never a verified type, never a resident server. Gate-off, all three are byte-identical to the shipped pipeline and register no tool.

Cross-cutting it is **Context Reuse & Sufficiency**: the shipped delivered-block reuse in `read`, the bounded visibility claim, and prompt guidance to stop, plus — behind the default-off gate `features.contextReuse` — the session evidence registry, hash-verified cross-tool whole-block `read` reuse, one constant sufficiency prompt clause and deterministic sufficiency feedback answering "do I already have fresh visible evidence for this question?" before spending a new tool call ([ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md), accepted — implemented behind default-off gates; live measurement/promotion pending).

```mermaid
flowchart TB
    subgraph eng["Context Engine"]
        mod1["1 Code Intelligence / CIE<br/>facts, manifests, freshness"]
        mod2["2 Knowledge, Memory and Execution<br/>docs provider, injected memory, runner"]
        mod3["3 Static Analysis<br/>captured diagnostics, lint"]
        mod4["4 Project and Change Context<br/>rules, git, ecosystem, handoff"]
        mod5["5 Selection and Routing<br/>intent, planner budgets, ranking"]
        mod6["6 Verification and Agents<br/>byte verification, coverage, Stop"]
        reuse["Cross-cutting: Context Reuse and Sufficiency<br/>delivered-block reuse; gated evidence registry and policy"]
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
    reuse -.->|"gated: reuse before retrieve"| mod5
    mod6 -->|"verified ranges, coverage, Stop"| user
```

| Module | Responsibility | Code |
|---|---|---|
| 1 Code Intelligence / CIE | Content-addressed facts, per-workspace manifests, freshness, structural queries | `lib/code-intelligence/manifest.ts`, `indexer.ts`, `query.ts` |
| 2 Knowledge, Memory & Execution | Non-code document/config extraction; injected-only advisory memory; bounded command execution | `lib/providers/knowledge/**`, `lib/intelligence/context/memory-boundary.ts`, `lib/providers/exec.ts` |
| 3 Static Analysis | Parse captured diagnostics (type/lint/test/SARIF-shaped), dedupe, range filtering; detected lint only when gated + trusted | `lib/intelligence/context/static-analysis.ts`, `static-wiring.ts` |
| 4 Project & Change Context | Rules/ecosystem discovery, git probes, stable-prefix prompt delivery, keyed handoff verification; in-memory project doc index + deterministic Rules Resolver and structural change context (textual fallback in prompt) behind `features.projectContext`; local commit activity behind `features.repositoryActivity` | `lib/intelligence/context/project.ts`, `project-wiring.ts`, `project-index.ts`, `change-context.ts`, `handoff.ts`, `lib/intelligence/activity/**`, `lib/pi/tools/activity.ts` |
| 5 Selection & Routing | Query-shape intent, planner budgets, provider pools, fusion, reserved slots | `lib/intelligence/intent/resolve.ts`, `lib/intelligence/context/plan.ts`, `lib/intelligence/retrieval/**` |
| 6 Verification & Agents | Per-range byte/hash verification, coverage, limits, unresolved, Stop line; `buildContext` offline arm | `lib/intelligence/context/verification.ts`, `engine.ts`, `lib/intelligence/retrieval/render.ts` |
| Cross-cutting: Reuse & Sufficiency | Delivered-block elision in `read` (shipped); visibility claim; evidence registry + sufficiency policy behind `features.contextReuse` | `lib/context/delivered-functions.ts`, `lib/context/evidence/registry.ts`, `lib/context/visibility/**`, `lib/pi/tools/read.ts` |

## Existing vs proposed

| Aspect | Implemented (shipped, mostly gated) | Still proposed / open |
|---|---|---|
| Reuse | `read` skips re-delivering a whole block `search` already showed in full, only when current bytes still hash to the recorded fingerprint (`lib/context/delivered-functions.ts`). Behind `features.contextReuse`: session evidence registry + conservative hash-verified cross-tool whole-block `read` reuse (`lib/context/evidence/registry.ts`) | Wider omission/dedup beyond the hash-verified whole-block path; live measurement before promotion |
| Visibility | Registry proves presence in the pre-request transcript at one request; never used to omit ([ADR-0010](../../adrs/0010-context-visibility.md)); the evidence registry records the same bounded claim and clears it on `session_tree` | Visibility-aware sufficiency at scale (fresh + visible + covering) beyond the gated whole-block rule |
| Sufficiency | Stop line + prompt guidance ("complete = stop; partial = obey named limit once"); behind `features.contextReuse`, one constant sufficiency clause + deterministic sufficiency feedback | Per-model over-use vs necessary-call measurement before any default (P1b live arms not run) |
| Lexical retrieval | Behind `features.fieldedLexical`: in-memory fielded lexical index (name/signature/path/docs/comments/code) + tier-honest comment extraction for explanatory queries ([ADR-0018](../../adrs/0018-comment-and-fielded-lexical-index.md)); comment/documentation facts persist in the existing `blob_facts` store (parser `cie-comments`/`v1`, kind `comments:<language>:<lexer|textual-partial>`, validated/rebound to current path, warm-reused without re-extraction; corrupt/wrong-tier/oversize named gaps with re-extraction fallback) while the fielded index stays in-memory rebuilt from them; shipped literal backend unchanged while off | Full-text/FTS persistence (+ Node-floor gate; no schema bump for comment facts), per-language parity strata, live measurement before promotion |
| Activity | Behind `features.repositoryActivity`: local commit index + optional host structured adapter, experimental `activity_search`/`activity_get` registered only gate-on ([ADR-0019](../../adrs/0019-repository-activity-and-project-change-context.md)) | Repeated-unserved-intent evidence and leaks = 0 in live arms before promotion; tools stay experimental/unmeasured |
| Test / verification / semantic | Behind `features.testIntelligence` / `features.verificationContext` / `features.semanticIntelligence` (all default-off, tighten-only): signal-based test-role labels and syntactic-inferred semantic hints in the provider detail (evidence/selection/completeness untouched), plus a session-scoped store capturing existing Bash results with conservative freshness ([ADR-0020](../../adrs/0020-test-intelligence.md), [ADR-0021](../../adrs/0021-verification-context.md), [ADR-0022](../../adrs/0022-semantic-intelligence.md)). No execution, no new tool, no resident server | CF-arm live measurement (label accuracy, capture hit-rate/false-fresh rate, hint usefulness) before any promotion; facts-fed test model and injected semantic providers remain seams, not shipped paths |

## Depends on / used by

- **Uses:** Pi host hooks and tools; repository filesystem + git; CIE store; literal search backend and command runner; host-injected memory client and handoff bundle (optional ports, no shipped clients); evaluation harness for gate decisions.
- **Used by:** the agent through `search`, `read`, `recall`; prompt delivery (`before_agent_start`) for project/memory/handoff arms; `doctor` for ledger/handoff reporting.

## Fractures / gaps / risks

| # | Fracture | Evidence |
|---|---|---|
| F1 | Comments/docstrings now have a tier-honest comment index behind `features.fieldedLexical` (associated only where the grammar tier supports it; never satisfies structural coverage); comment-fact persistence in the existing `blob_facts` store is done (commit `2b6ed4e`; parser `cie-comments`/`v1`, kind carries language/tier, validation + path rebinding invalidate on content-hash/parser-version/wrong-tier mismatch); the Node-floor gate remains open for full-text persistence | `lib/code-intelligence/comment-index.ts` (`CommentTier`, `commentFactsKind`, restore/validation), `lib/code-intelligence/indexer.ts` (`getStoredCommentFacts`/`storeCommentFacts`); [ADR-0018](../../adrs/0018-comment-and-fielded-lexical-index.md) |
| F2 | Fielded lexical prototype implemented in-memory behind `features.fieldedLexical` (weighted fields, frozen defaults, named caps), built from persisted comment facts + declarations; no FTS/full-text persistence or schema bump (comment facts ride the existing `blob_facts` store); indirect prose term budget unchanged in the shipped path | `lib/intelligence/retrieval/fielded-lexical.ts`, `lib/providers/code-intelligence.ts` (`searchLexical`); [ADR-0011](../../adrs/0011-knowledge-retrieval-feasibility.md), [ADR-0018](../../adrs/0018-comment-and-fielded-lexical-index.md) |
| F3 | **Fixed:** `search` limit maximum is 1000 with per-route units published (text matches default 100, path files/entries default 1000, structural presentation items); hard byte/item ceilings unchanged | `lib/pi/tools/search.ts` (`SEARCH_MAX_LIMIT`), `contracts/TOOL_CONTRACTS.md` §2; [ADR-0017](../../adrs/0017-search-contract-and-evaluation-surface.md) |
| F4 | Filter precedence now published (`workdir` → `scope` → `include`/`exclude` intersect, never widening `scope`); `context` remains dual-purpose by documented design (text lines vs structural excerpts) | `contracts/TOOL_CONTRACTS.md` §2 (`search`); [ADR-0017](../../adrs/0017-search-contract-and-evaluation-surface.md) |
| F5 | Knowledge provider is reachable via `explore.content`/text route but not structured from `search` unless gate/content selection applies | `lib/providers/knowledge/*`, `lib/intelligence/retrieval/knowledge.ts` |
| F6 | Repository activity implemented behind `features.repositoryActivity`: local commit index + optional host structured adapter + experimental gated `activity_search`/`activity_get`; promotion pending repeated-unserved-intent evidence and live measurement | `lib/intelligence/activity/**`, `lib/pi/tools/activity.ts`; [ADR-0019](../../adrs/0019-repository-activity-and-project-change-context.md) |
| F7 | Semantic diff is library-only for symbol claims (CIE facts + non-textual tier required); under `features.projectContext` the prompt path now renders structural change context as honest `textual-fallback` (no CIE facts built per prompt turn, no symbol identity claimed there) | `lib/intelligence/context/change-context.ts`, `lib/pi/index.ts` (`renderProjectAndChangeAdditions` via task text) |
| F8 | Adoption bottleneck: measured live run called `search` 4 times in 3/24 cells vs 172 `bash` calls | [BENCHMARKS.md](../../BENCHMARKS.md) (unified-search run); see [evidence.md](evidence.md) |
| F9 | Memory/handoff gates unmeasurable in the live runner: no injection seam for a host memory client or handoff bundle | [CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md](../../CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md) §13 |
| F10 | Reuse/sufficiency policy implemented behind `features.contextReuse` (evidence registry + hash-verified whole-block cross-tool `read` reuse + constant clause + deterministic feedback); existing shipped reuse unchanged, visibility registry still never omits, and live measurement/promotion pending | `lib/context/evidence/registry.ts`, `lib/pi/tools/read.ts`; [ADR-0010](../../adrs/0010-context-visibility.md), [ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md) |
| F11 | **Fixed:** `session_tree` navigation now clears delivered-function/read-snapshot caches and the evidence registry, and invalidates visibility claims (`branch-switch`), matching compaction/session-start clearing | `lib/pi/index.ts` (`session_tree` handler); [ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md) |
| F12 | New worktree first search is a full walk+hash: facts are reused by content hash, but there is no manifest clone or prewarm | [CIE_WORKSPACE_SCENARIOS.md](../../CIE_WORKSPACE_SCENARIOS.md) |
| F14 | Test/semantic production labels are signals/signature-derived only: the tool provider bundle type has no field for the two gates yet, so the composition carries them on the structural provider object (the seam retrieval reads); a facts-fed test model would need that bundle field or a provider-side path. Verification records have no model-facing consumer yet (session store + exported helpers only; no doctor surface without a command seam) | `lib/pi/index.ts` (structural seam, `verificationStoreFor`/`recordBashVerification`), `lib/intelligence/retrieval/retrieve.ts` (`intelligenceDetailSuffix`); [ADR-0020](../../adrs/0020-test-intelligence.md), [ADR-0021](../../adrs/0021-verification-context.md), [ADR-0022](../../adrs/0022-semantic-intelligence.md) |
| F13 | Remaining gaps after the gated implementations: live evaluation evidence for the new gates is missing (prepared benchmark-only `S0`/`S`/`CE`/`CF` 16-cell screen, commit `727549a`, not run; no gate promoted); memory/handoff injection harness in the live runner still absent; CIE facts are not built per prompt turn (prompt change context is textual fallback); no persistent FTS5/schema-v2 lexical store; activity tools gated and unmeasured | [evidence.md](evidence.md), [ADR-0018](../../adrs/0018-comment-and-fielded-lexical-index.md), [ADR-0019](../../adrs/0019-repository-activity-and-project-change-context.md) |

## Open questions

- ~~Publish one `workdir → scope → include/exclude` precedence and fix the `limit` contradiction (500 vs 1000)~~ — implemented and published ([ADR-0017](../../adrs/0017-search-contract-and-evaluation-surface.md) implementation notes); owner: TBD for live-arm follow-up.
- Sufficiency shipped advisory-deterministic behind `features.contextReuse` (guidance + feedback; reuse only via the hash-verified whole-block path). Enforced skipping/wider omission must be measured first — [ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md); owner: TBD.
- Evidence registry lives in a session-scoped in-memory store (dies with the session; clears on compaction/session start/`session_tree`). Expiry beyond byte-hash/TTL and masking ownership remain `TBD (owner: TBD)`.
- Which live arms run next, at what cap, to measure adoption and reuse before any index spend? [Evidence](evidence.md).

## See also

[Data](data.md) · [States](states.md) · [Flows](flows.md) · [Evidence](evidence.md) · [Evaluation proposal](../../CONTEXT_ENGINE_EVALUATION_AND_PROPOSAL.md) · ADRs: [0013](../../adrs/0013-code-intelligence-engine-native-provider.md) · [0014](../../adrs/0014-hybrid-typescript-rust-core.md) · [0015](../../adrs/0015-context-engine-six-module-architecture.md) · [0016](../../adrs/0016-context-reuse-and-sufficiency.md) · [0017](../../adrs/0017-search-contract-and-evaluation-surface.md) · [0018](../../adrs/0018-comment-and-fielded-lexical-index.md) · [0019](../../adrs/0019-repository-activity-and-project-change-context.md) · [0020](../../adrs/0020-test-intelligence.md) · [0021](../../adrs/0021-verification-context.md) · [0022](../../adrs/0022-semantic-intelligence.md)
