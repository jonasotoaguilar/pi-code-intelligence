# Context Engine research — CodeRabbit, Greptile, Qodo, Copilot, Cursor, Aider, Cody

Status: research/design note (public docs/blogs reviewed 2026-12-20; no proprietary internals
accessed). Companion to `CODE_INTELLIGENCE_ENGINE_ARCHITECTURE.md` and
`CIE_TOOL_SURFACE_AND_OUTPUT.md`.

## 1. Conclusion in one paragraph

Our native **Code Intelligence Engine (CIE)** should be understood as the **Code Graph / evidence
pillar of a broader Context Engine**, not the whole product. CodeRabbit's own public material makes
this explicit: a code graph alone is only one input; the context engine also pulls knowledge,
static analysis, project/intent/history, then **selects/routes** the right context and runs
**verification** before surfacing findings. Greptile, Qodo, Copilot, Cursor, Aider and Sourcegraph
converge on the same shape: hybrid retrieval over multiple context sources, ranked/selected under a
token budget, with tools/agents allowed to follow evidence in bounded loops and a verifier or
evaluation loop to protect signal/noise. We already have valuable pieces of several pillars in this
package (knowledge/doc retrieval, session recall, autoTest, output shaping, evidence verification,
telemetry, CIE code graph); the smallest high-leverage next steps are connecting them through a
**Context Plan/selection layer**, adding **project/git/knowledge context** and **static-analysis
adapters** behind opt-in gates, and then a **claim-verification stage**—without multiplying tools or
prompt bloat.

## 2. What the industry publicly documents

| System | Publicly described context architecture | Practices worth borrowing | Cautions / what not to copy |
|---|---|---|---|
| **CodeRabbit** | Sandboxed repo clone; multi-dimensional analysis with **50+ linters/SAST**; agentic exploration; specialized parallel agents (Review, Verification, Chat, Pre-Merge, Finishing); **living memory** learning from feedback, PRs, issues, guidelines; knowledge base of learnings, code guidelines, multi-repo context, MCP, web search, linked issues. Context engine clones repo, analyzes diff, builds **code graph cross-file/cross-repo**, pulls linked issues, architecture standards, custom instructions, conventions, past PRs, team learnings, MCP docs/systems, linter/SAST signals, web queries, and **filters to what is relevant to the change**. “Right context, right order, right level of detail.” Semantic diff filters noise/moves; verification agent validates suggestions; blended model routing (efficient models for context gathering, frontier for review reasoning, verifier). | Context is filtered for the specific change/task, not dumped; multi-source evidence (graph+knowledge+static+project); verifier stage before output; semantic diff/intent matters; model/task routing by stage; cache-friendly architecture; ephemeral/no-retention sandbox. | Cloud sandbox/clone/50+ scanners/web enrichment/auto team learning are product-specific and heavy; we should keep local-first, opt-in adapters, explicit retention/consent, no automatic cloud/web by default, and avoid noisy findings or “more context = better” (research/studies show raw appended context can backfire). |
| **Greptile** | Codebase graph of functions/classes/files/dirs + file dependencies from commit history; v2 was a rigid flowchart (diff → code context → external context → comments) and could not follow new information discovered during search. **v3 is an agent loop** with codebase search + learned rules/tools, recursively following nested calls/multi-hop; checks git history; high cache hit rates; increased “sureness” threshold to improve precision; benchmarks report higher acceptance/precision with 3× context tokens but ~75% lower inference cost due to caching. | Bounded agentic follow-up when evidence reveals a chain; git/co-change history; learned rules; caching and reuse; precision via challenging own hypotheses; graph links alone are not the whole workflow. | Unbounded loops/large token graphs are expensive; loop depth/tool calls need budgets and coverage/stop criteria; we should not let models enumerate scopes without honest caps/coverage. |
| **Qodo** | Three layers: **ingest agents** (syntactic parse, AST-aware chunking, configs/CI/docs), **rigid knowledge layer** (Graph DB for calls/deps, Vector DB for semantic embeddings, PR/commit history, auto-generated module/API/architecture `.md` summaries), **deep research agents** over knowledge via MCP (`deep-research`, `find-similar`, `deep-issue`); organizational standards/historical review data; improves continuously from PR decisions, agent interactions, `SKILL.md`/guidance. | AST-aware chunks (not arbitrary token windows); combine graph + vector + history + generated summaries; evidence-backed findings; explicit standards/rules sources; MCP exposure for other agents; keep ingest/knowledge/research layers separate. | Persistent graph+vector+generated summaries are a serious storage/ingest system; embeddings/vectors need model/privacy/size tradeoffs; auto-learning organizational rules must not be silent or leak data. |
| **GitHub Copilot** | Repository indexing (semantic code search + tool calling); agentic review moved beyond diff-only to explore the repo: public talk reports average 84 files read outside the diff, Max tier parallel agents read 274; memory/tool calling; continuous evaluation with feedback signals (thumbs, issues resolved); high-signal focus (no comment in ~29% of reviews); reasoning advances trade latency for accuracy. | Explore beyond diff with tools; measure precision/signal and resolved-before-merge, not comment volume; continuous eval; quality/latency tradeoff explicit; memory and team rules. | Parallel agents/expensive reasoning must be budgeted; silence/no-finding is valid when evidence is insufficient; don't force output. |
| **Cursor** | Codebase indexing + custom embedding model for semantic search alongside grep-like tools; report ~12.5% average accuracy improvement (6.5–23.5% by model) in context bench; online A/B retention +0.3% (2.6% on ≥1k-file repos), fewer dissatisfied follow-ups; AST/meaningful chunking; agent traces used to train retrieval ranking; secure large-repo indexing. | Hybrid semantic + lexical/graph tools; evaluate retrieval against answer/outcome and agent traces; privacy/scoped indexing; chunk by semantic units. | Semantic retrieval is a complement, not source of truth for exact bindings/edges; local embedding model/index is future/optional due packaging/privacy; don't replace verified graph/byte evidence. |
| **Aider** | Repository map: tree-sitter extracts definitions/references → dependency/reference graph → rank (PageRank-like) → fit highest-value entries into a configured token budget; structural overview, not full-code dump. | Explicit token budget; rank graph relevance; compact symbol map for overview/context; use definitions/refs graph. | Ranked map alone does not prove current bindings/origins; needs freshness/verification and task-specific queries; don't dump map if a targeted query suffices. |
| **Sourcegraph Cody** | Context engine/retrieval pipeline: code search + semantic embeddings/vector + code graph/SCIP relationships + local IDE/project context; rank and assemble snippets before the model. | Multiple retrieval “lenses” combined; context gathering separated from generation; code graph as one provider among many. | Product EOL notes/roadmap risk; embedding/graph mix needs weighting and cost control; keep provider seams so engines can evolve. |
| **Graphite** | Optional code indexing with Git-like blob/tree objects keyed by commit; search resolves tree snapshot then matches blobs; avoids stale cross-commit mixing; large scale code search. | Content-addressed blob/tree snapshots per commit/worktree; query only visible snapshot; cache reuse. | Search index is not semantic understanding; needs pairing with graph/knowledge/static facts. |

## 3. The Context Engine pattern distilled

Public descriptions consistently separate **six concerns**:

1. **Code graph / code facts** — definitions, references, imports/exports, caller/callee,
   dependencies/impact, tests, architecture; can be syntax-only or compiler-precise; freshness and
   per-worktree/commit snapshots.
2. **Knowledge base / memory** — repo docs, ADRs, conventions, generated module/API summaries,
   historical review decisions/team learnings, issue/PR rationale, external docs/MCP; short-term
   session context vs long-term curated memory.
3. **Static analysis / analyzers** — type errors, lint/SAST findings, test outcomes, build/parser
   diagnostics; can contradict/validate graph/knowledge claims.
4. **Project & change context** — intent (PR/issue/task description), diff/semantic diff,
   commit/git history, co-change, ownership/conventions, repo structure.
5. **Context selection & routing** — task/context classifier, retrieval/ranking across sources,
   deduplication/novelty, relevance filtering, ordering, depth/token budget, progressive expansion,
   model routing/cost profiles, cache-friendly stable context.
6. **Agents and verification** — explorer/reviewer agents that can investigate beyond the initial
   diff/query in bounded loops; verifier agent/checker discards false positives/unsupported claims;
   confidence/evidence labels; continuous evaluation with outcome metrics.

**Key quote-worthy theme:** *the hard part is giving the model the right context, in the right
order, at the right level of detail* (CodeRabbit). That matches our own bench finding: gold facts
are tiny (~0.15–1.6 KB) while native Bash exposes 11–99 KB, and earlier output/schema work only
matters when verified evidence and coverage are trustworthy.

## 4. Our current pieces and gaps (local audit)

| Context pillar | Already in this package | Gaps / constraints |
|---|---|---|
| Code graph / evidence | CIE: syntax/statements/multilang (15 grammars), content-addressed manifest/indexer, JS/TS resolver (CJS/reexports/aliases/tests), query layer, provider adapter, shipped-default config `providers.structural:"cie"` since T22 (41/41 languages by registry, real/delegated AST), lazy per-session index manager, CodeGraph fallback on terminal CIE outcomes, verified byte/hash refs; offline compare report with CIE fewer bytes on 21/21 cases. | Multilang relationships unsupported for some constructs (fallback-only); dynamic `import()`/some CJS/`tsconfig extends` limits; semantic-depth for more languages pending. |
| Knowledge base / memory | Knowledge provider for md/json/yaml/toml/text docs/config (authorized roots, bounded discovery, policy/sensitive exclusions, no symlinks), session-scoped **recall store** (raw/normalized/rendered, hash-verified, retention/byte caps), package prompts/roles/models, prefetch/failure retrieval/augmentation annotations. | No persistent cross-session repo/team knowledge base in-package by itself (recall is session-scoped); **Engram is the designated Knowledge Base/memory backend** (external prerequisite; installed/verified in our environment; setup in `docs/ENGRAM_KNOWLEDGE_BASE.md`), but package adapter/context-plan wiring is still pending; no AGENTS.md/CLAUDE/skills project-rules loader found; `features.knowledgeIndex` referenced in contracts/ADR but absent from config/code; no FTS5 index verified on Node 22.19 floor; dotfiles ignored (e.g. `.github` docs excluded); no generated module/API summaries. |
| Static analysis | `tsc`/vitest/jest bash-output adapters; AutoTest adapters/graph/store/oracles (vitest/jest/node/pytest/go/rust/junit), verification-nudge command classifier (`eslint/biome/ruff/mypy/tsc/...` recognized, not run internally), AST parser ERROR/MISSING detection. | No structured lint/SAST/SARIF/type-check provider; no diagnostic facts attached to CIE symbols/impact; no cached diagnostics; no internal rule engine; heavy scanners must stay opt-in/no new default deps. |
| Project & change context | Workspace identity (root/gitCommonDir/head/branch), git log/status output adapters, CIE snapshot content-addressed per root; prefetch task-path/symbol extraction. | No native read-only git history/diff/blame/co-change provider; no PR/issue/description/intent ingestion; no semantic diff; no cross-repo query except scope/roots; no ownership/convention facts. |
| Selection & routing | Intent resolver + multi-intent detection/requested groups; budgets (`DEFAULT_EXPLORE_BUDGETS`), RRF/ranking, reserved slots, novelty/restatement demotion, verification/budget/coverage shaping; RequestContext roles/modelProfile + policy resolvers; telemetry tokens/cost/TTFT. | Budgets static per-call; modelProfile/role not used to adapt context depth/verbosity; no task-profile/context planner (architecture vs bugfix vs refactor/review); no progressive plan beyond one preliminary+one expansion; no model routing in package (host model selection; only policy identity). |
| Verification / agents | Per-candidate byte/hash range verification (stale/missing/denied), verified/textual/unresolved labels, CIE import-origin vs textual candidates; AutoTest oracle/test selection; verification nudge; coverage partial/complete/unknown honesty. | No independent claim-level verifier (that cited evidence actually supports claim), no confidence recalibration/refutation pass, no cross-source contradiction resolution beyond labels, no verifier agent/second model stage; AutoTest is post-mutation, not candidate verification. |

## 5. Proposed Context Engine architecture (CIE as component)

```
User/agent task (coding, review, refactor, debug, question, change intent)
        │
        ▼
Context Planner / Router  ── classify task/change; choose sources, depth, budgets, ordering;
        │                   reuse cache; model/role profile (host-compatible)
        ├───────────────────────────────────────────────┐
        ▼                                               ▼
Code Graph / Evidence (CIE)                 Knowledge Base + Project/Change Context
  syntax/statements/imports/exports           docs/ADRs/rules/AGENTS/skills, generated module
  resolver/import origins/tests/impact/flow   summaries, session recall + opt-in persistent memory,
  multilang syntax, content-addressed indexer  git history/diff/blame/co-change, PR/issue intent
  verified byte/hash refs, fallback CodeGraph  (local read-only; optional MCP/issue adapters)
        │                                               │
        └───────────────┬───────────────────────────────┘
                        ▼
          Static Analysis / Diagnostics  ─ type/lint/test/build/parser facts, optional SARIF
                        │                   (opt-in adapters; cached by blob/run)
                        ▼
          Context Selector / Renderer  ─ rank/dedupe/novelty; task-shaped compact evidence;
                        │                coverage/total/nextOffset/stop; cache-stable order;
                        │                minimal context per token
                        ▼
          Verification Gate  ─ verify claims/ranges/origins/current bytes; cross-check static/
                        │       tests/docs conflicts; label verified/textual/unresolved/partial;
                        │       discard false positives; optional verifier model/agent under budget
                        ▼
          Answer / Edit / Review / Next-step Context  (+ recoverable handles, telemetry/eval)
```

**Naming/positioning:** package/branch remains `pi-code-intelligence`; **CIE = Code Intelligence
Engine / native Code Graph-evidence provider**; the broader architecture is the **Context Engine**
above it. `search` remains the single model-facing evidence tool: same-anchor multi-intent asks
stay in one `search` query and distinct anchors use parallel independent `search` calls
in one turn (Codemode batching too), with no separate batch companion tool;
planner/verification/knowledge are internal providers/operations, not new tool names
unless benchmark proves otherwise.

### Pillar design details

- **Code Graph (CIE, already built):** keep verified syntax/statement/origin evidence, content-
  addressed worktree cache/indexer, multilang syntax, JS/TS resolver first, CodeGraph/ripgrep
  fallback; add more language resolvers only with gold tests.
- **Knowledge Base / Memory:**
  - Repo rules/docs: load `AGENTS.md`/`CLAUDE.md`/README/ADRs/docs/skills (within authorized read
    roots, policy/sensitive exclusions, no symlink escapes); tag source/revision/freshness; respect
    trust/retention.
  - Session recall stays session/workspace-scoped; do not silently promote to long-term memory.
  - Optional **persistent repo knowledge** provider (gated, local-first) **uses Engram** as the designated Knowledge Base/memory backend (see `docs/ENGRAM_KNOWLEDGE_BASE.md`): decisions/conventions/
    generated module summaries/history linked to commit/blob; redact secrets; TTL/opt-in deletion;
    integrate through Pi `mem_*`/MCP/CLI provider boundary, not a hidden dependency; no automatic
    cloud/team learning without consent.
  - Generated summaries (Qodo-like) only from verified graph/syntax facts with provenance; never
    treat summary as source of truth over code.
- **Static Analysis:**
  - Adapter contract normalized diagnostics `{file,range,severity,code,message,source,toolVersion,
    runHash}`; start by reusing existing bash-output adapters (tsc, vitest/jest, etc.) and
    AutoTest results; optional opt-in adapters for SARIF/eslint/mypy/go vet/cargo clippy—no
    scanners by default, no new heavy runtime deps.
  - Link diagnostics to CIE symbols/impact/tests; cache by content/run hash; stale/partial labels.
  - Use as evidence and verifier input, not extra noisy output; severity/threshold gating.
- **Project & Change Context:**
  - Local read-only git provider through existing `CommandRunner` (explicit args, timeout,
    `GIT_OPTIONAL_LOCKS=0`): recent commits/log, diff/semantic diff, blame, co-change/rename hints;
    bounded output and scope; cache by commit/tree hash; never fetch network by default.
  - Intent: task text/PR/issue/commit message; optional MCP/external issue adapters off by default;
    attach rationale to evidence, not trust blindly.
  - Semantic diff: changed declarations/imports/tests via CIE syntax, not line-only; good for
    review/refactor context.
- **Selection & Routing (Context Plan):**
  - Derive a **ContextPlan** from task type (explain/flow, bugfix/debug, implement feature,
    refactor/impact, review, test, config/docs), changed paths/anchors, model/role profile:
    sources to query, depth, limits, output mode/verbosity, order, stop/pagination rules.
  - Thread `RequestContext.role/modelProfile` into budget/verbosity profiles (already present as
    identity/policy; currently unused for budgets)—no package-level provider switching unless host
    supports; keep model routing host-owned/opt-in.
  - Progressive expansion: start minimal high-signal evidence; expand only on named gaps; bounded
    loops (Greptile v3 lesson) with strict coverage/stop and cache-friendly stable order. Use
    existing RRF/novelty/reserved slots; penalize restatements/noise; avoid raw neighbourhood dumps
    (RTK/context-engineering studies).
  - Expose internal context plan/coverage to hooks/telemetry; single `search` tool stays.
- **Verification Gate:**
  - Two-stage candidate→verification: candidates from CIE/knowledge/static/project sources are
    verified for (a) current bytes/ranges (already), (b) origin/binding confidence (CIE labels),
    (c) cross-check against tests/static diagnostics/docs conflicts, (d) claim entailment when a
    finding/answer is synthesized (lightweight deterministic checks first; optional verifier
    model/agent only behind measured gate/budget).
  - Output only supported evidence; list unresolved/contradictory items explicitly; suppress false
    positives like CodeRabbit/Copilot verifier; track precision/actionability metrics.
- **Observability / Evaluation:**
  - Telemetry already records usage/cost/TTFT; add local context metrics (facts requested/returned,
    bytes/tokens, source/waste ratio, stop reason, verifier rejects, stale/fallback counts).
  - Build Cursor-like trace-based evaluation offline: replay agent traces, label what context was
    actually needed at each step, compare retrieval/config variants; benchmark with gold facts
    and model runs only under explicit caps.

## 6. Prioritized ideas for us (smallest-first, evidence-gated)

| Priority | Idea | Why / public precedent | Local fit & first slice | Main risks / gate |
|---|---|---|---|---|
| **P1** | **Context Plan/profiles over existing retrieval** | CodeRabbit context selection/model routing; Qodo deep-research; Greptile bounded loops; our budgets are static. | Extend internal `ExploreRequest`/planner with task class (architecture/bugfix/refactor/review/test/impl) + role/modelProfile-aware limits/order/stop; no new tool/default change; benchmark turns/tokens/gold recall. | Risk of overfitting prompts/plan; must keep defaults byte parity until arm proves win. |
| **P2** | **Project context: rules/docs + read-only git history/diff/blame** | CodeRabbit linked issues/standards/past PRs; Greptile git history/co-change; Qodo PR/commit history; Copilot repo conventions. | Load AGENTS/README/ADRs/skills through scoped knowledge; add read-only `git log/diff/blame/co-change` provider cached per commit/tree; semantic diff via CIE; no network/issue fetch by default. | Scope/privacy, dotfile rule, stale refs; output size; tests on synthetic/temp git repos, never private repos. |
| **P3** | **Static-analysis adapter layer** | CodeRabbit 50+ tools; Qodo static signals; AutoTest already has parsers. | Normalize existing tsc/vitest/jest outputs + optional SARIF/eslint/mypy adapters into diagnostics keyed by blob/run; link to symbols/impact; opt-in gates; no default deps. | Tool install/version/latency/noise; cache/invalidation; parser limits; opt-in adapter tests. |
| **P4** | **Engram Knowledge Base/memory integration** | CodeRabbit/Qodo living memory/team learnings; our recall is session-only; owner decision: use Engram for KB/memory. | **Use Engram** (already installed here; setup documented for new environments) for durable decisions/conventions/module summaries/learnings; integrate through Pi `mem_*`/MCP/CLI boundary with scoped reads, search-first/read-full, explicit curated writes/update-topic, retention/redaction/consent, never secrets/auto-cloud; CIE verifies code claims. | Privacy/retention/poisoning/stale knowledge vs code; Engram unavailable → named fallback, no invented memory; do not duplicate the KB inside the package. |
| **P5** | **Claim-level verification stage** | CodeRabbit verification agent; Copilot high-signal/threshold; Greptile sureness. | Deterministic verifier over candidate claims: current bytes/hash, origin verified/textual, tests/static conflicts, unresolved/contradictions; optional model verifier only if measured; measure false-positive/suppression. | Extra latency/cost; avoid hiding uncertainty; prompt/model gate; test precision/recall of supported claims. |
| **P6** | **Optional semantic/embedding retrieval** | Cursor semantic search +12.5% accuracy/large repos; Qodo vector DB; Cody multiple lenses. | Provider/tool-opt-in local embeddings/vector index; hybrid with graph/text/RRF; only for fuzzy concept queries, never for exact binding verification; benchmark on repos with explicit cap/privacy. | Model/download/size/privacy/staleness; don't make primary; local-only first. |
| **P7** | **Co-change/semantic-diff ranking** | Greptile file co-change; Aider PageRank repo map; Graphite commit snapshots. | Add co-change history signal to ranking/context map; semantic diff for changed symbols/deps/tests; use in review/refactor plan; measure precision/tokens. | History noise/merge commits; repo-scale; keep bounded and opt-in weights. |

## 7. What not to copy blindly

- Cloud sandbox/permanent team learning/external web/50+ scanners by default: keep local-first,
  opt-in, scoped, consent/retention explicit; never leak source/secrets.
- Unbounded agent loops or “pack 1:1 code-to-context”: Greptile/Copilot show bounded exploration
  and caching help precision, but our bench shows context bloat/cost can rise; expand only on
  explicit gaps and measure cost/tokens.
- More tools/modes: our evidence tool surface should stay `search` + `read`/base tools; planner,
  knowledge, static, verifier stay internal operations/providers unless benchmark proves a
  separate tool helps adoption. Strict rule remains adoption path, not a substitute for facts.
- Treating graph/AST summaries as truth: Qodo/CodeRabbit pair with verification; our CIE already
  requires byte/hash/origin verification and honest `partial/unknown`.
- Ignoring signal/noise: Copilot reports silence is better than noise (~29% no comment); our
  verifier/planner must suppress low-confidence/unnecessary output and report unresolved honestly.

## 8. Roadmap (context-engine phase; after current CIE close)

- **Phase 0 (done/current):** CIE code graph/syntax/multilang, resolver/import origins, manifests,
  indexer, provider, opt-in config, strict+CIE arm, offline comparison and defect fixes.
- **Phase 1:** Context Plan/selection profiles + trace/clone-based offline eval; measure with
  existing strict/CIE arms and non-ceiling tasks.
- **Phase 2:** Project rules/docs + read-only git history/diff/semantic-diff provider; add tests
  with temp git/worktree repos; extend knowledge provider safely.
- **Phase 3:** Static-analysis normalized diagnostics adapter (existing outputs first, optional
  SARIF/eslint) tied to CIE symbols/impact and verifier; opt-in.
- **Phase 4:** Claim-level verification gate; measure false positives/answer correctness/turns/
  tokens; optional verifier model only after explicit cost cap.
- **Phase 5 (optional):** opt-in persistent knowledge/learnings, local embeddings/vector hybrid,
  co-change/PageRank ranking; promote only with measured accuracy/cost evidence and privacy gates.

## 9. Sources (public, reviewed 2026-12-20)

- CodeRabbit — **The System Behind Every Review Comment**:
  <https://docs.coderabbit.ai/overview/architecture> (sandbox clone, 50+ analyzers/SAST, agentic
  exploration, Review/Verification/Chat/Pre-Merge/Finishing agents, living memory, integrations).
- CodeRabbit — **Knowledge Base overview**: <https://docs.coderabbit.ai/knowledge-base>
  (learnings, code guidelines, multi-repo, MCP, web search, linked issues).
- CodeRabbit — **Explainable reviews: context engine**:
  <https://www.coderabbit.ai/blog/explainable-reviews-coderabbit-review-context-engine> (clone/diff/
  code graph cross-file/cross-repo; linked issues, standards, conventions, past PRs, learnings,
  MCP docs/systems, 40+ linters/SAST, web queries, filtering relevance, semantic diff, right
  context/order/detail).
- CodeRabbit — **Context engineering / art & science**:
  <https://www.coderabbit.ai/blog/context-engineering-ai-code-reviews>,
  <https://www.coderabbit.ai/blog/the-art-and-science-of-context-engineering>;
  massive-codebase co-change/graph: <https://www.coderabbit.ai/blog/how-coderabbit-delivers-accurate-ai-code-reviews-on-massive-codebases>;
  model routing: <https://www.coderabbit.ai/blog/behind-the-curtain-what-it-really-takes-to-bring-a-new-model-online-at-coderabbit>.
- Greptile — **Graph-based codebase context**:
  <https://www.greptile.com/docs/how-greptile-works/graph-based-codebase-context>;
  **Greptile v3 agentic code review**: <https://www.greptile.com/blog/greptile-v3-agentic-code-review>;
  self-hosted architecture: <https://www.greptile.com/docs/self-hosting/system-architecture>.
- Qodo — **Understanding the Context Engine**:
  <https://docs.qodo.ai/core-concepts/context-engine>; **Platform architecture**:
  <https://docs.qodo.ai/core-concepts/qodo-platform-architecture> (ingest/AST chunking, Graph DB,
  Vector DB, PR/commit history, generated docs, deep-research/find-similar/deep-issue, MCP).
- GitHub Copilot — **60 million Copilot code reviews and counting**:
  <https://blog.github.com/ai-and-ml/github-copilot/60-million-copilot-code-reviews-and-counting/>
  (agentic architecture, memory/tools, signal vs noise, continuous eval); repository indexing:
  <https://docs.github.com/en/copilot/concepts/prompting-and-context/repository-indexing>.
- Cursor — **Improving agent with semantic search** (12.5% accuracy, A/B retention/follow-ups,
  trace-based training): <https://cursor.com/blog/semsearch>; secure large-repo indexing:
  <https://cursor.com/blog/secure-codebase-indexing>.
- Aider — **Building a better repository map with tree sitter**:
  <https://aider.chat/2023/10/22/repomap.html> (definitions/refs graph + ranking + token budget).
- Sourcegraph Cody — <https://sourcegraph.com/blog/cody-is-generally-available>,
  <https://sourcegraph.com/blog/rag-to-riches>,
  <https://sourcegraph.com/blog/cheating-is-all-you-need>; code graph concept:
  <https://github.com/supreme-core/sourcegraph/blob/main/doc/cody/core-concepts/code-graph.md>.
- Graphite — **Code indexing** <https://graphite.com/docs/code-indexing> and Git-like blob/tree
  search discussion <https://daily.dev/posts/how-we-sped-up-code-search-for-graphite-chat-4rp5jogpc>.
- Local audit/companion docs: `docs/CODE_INTELLIGENCE_ENGINE_ARCHITECTURE.md`,
  `docs/CIE_TOOL_SURFACE_AND_OUTPUT.md`, `docs/BASH_EXPLORATION_PATTERNS.md`,
  `docs/ENGRAM_KNOWLEDGE_BASE.md`, `odd/tasks/code-intelligence-engine.md`, ADR-0008/0011/0013
  and local `docs/research/*` notes.
- Engram Knowledge Base/memory backend (owner decision/setup):
  <https://github.com/Gentleman-Programming/engram>,
  <https://github.com/Gentleman-Programming/engram/blob/main/docs/INSTALLATION.md>,
  <https://github.com/Gentleman-Programming/engram/blob/main/docs/AGENT-SETUP.md>,
  <https://pi.dev/packages/gentle-engram>.
