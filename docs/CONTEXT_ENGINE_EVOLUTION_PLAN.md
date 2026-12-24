# Context Engine evolution plan

Status: **slices 0–7 implemented** (each behind its own default-off gate where a gate
applies), **slice 8 deferred** pending measured need. The body below remains the
historical proposal/design record and is not rewritten; where it says a module is
"lib-only" or a slice is future work, read it through this status note and §10's
implementation-status paragraph appended after the table. Evidence dossier:
`docs/research/CONTEXT_ENGINE_EVOLUTION_RESEARCH.md` (the only place third-party
names may appear). This plan names no third-party tools or products.

Scope: evolve the package from a code-intelligence/search engine (CIE) into a modular
Context Engine that assembles the smallest high-signal context per task. CIE remains one
provider. No code, tests, or contracts change under this document.

Serious software development is polyglot: the Context Engine is first-class for
repositories in any supported language and for mixed-language repositories, not only for
JavaScript/TypeScript. Language neutrality is a scope condition of every section below,
not a deferred add-on.

## 1. Principles and hard constraints

1. Keep `search` (`lib/pi/tools/search.ts`) focused on repository exploration. It is not a
   universal context mega-tool and gains no provider-per-tool surface.
2. Few tools, clear responsibility. Internal providers/services are never exposed as tools
   by default; a new tool requires adoption evidence (§8).
3. No extra LLM calls where a deterministic path suffices. No new model, dependency, or
   storage item is introduced by this plan; each future candidate must be justified in its
   own slice with measured need (§9).
4. No duplicate persistent memory. The designated external memory backend (§5, Engram
   boundary) is the only cross-session memory; this package adds none.
5. Local-first, low overhead: lazy, per-session, in-process where existing modules already
   are; bounded discovery and caps are preserved.
6. Preserve host compatibility: the host orchestrator keeps orchestration, TDD, and
   verification responsibilities (§7). This package supplies context and evidence only.
7. Do not remove or degrade `bash`; it coexists as the general execution tool (§8).
8. Evaluate full task outcome (pass rate at fixed budget, utilization, rework), not search
   speed or output bytes alone (§9 evaluation).
9. Language neutrality: providers must never assume a JavaScript/TypeScript runtime,
   toolchain, package manager, or project-configuration files. Code evidence uses
   CIE's per-language tiers — verified-syntax, delegated-AST, textual-partial — with
   per-language resolvers and resolvers' real coverage. Unsupported, partial, and
   unresolved outcomes are reported honestly per language; a lower tier is never
   silently upgraded to a higher one, and unsupported or unparseable languages abstain
   rather than fabricate structure.

## 2. Existing architecture: reuse, do not rewrite

### 2.1 Production vs library-only

| Component | Path | State | Disposition |
|---|---|---|---|
| CIE provider + indexer | `lib/providers/code-intelligence.ts`, `lib/code-intelligence/*` | Production, default since T22; 41 languages in tiers (33 verified-syntax, 4 delegated-AST, 4 textual-partial); per-language resolvers of varying coverage | Reuse as Code Intelligence provider; do not rebuild internals; report tier/capability per language (§5) |
| `search` tool + retrieval planner | `lib/pi/tools/search.ts`, `lib/intelligence/retrieval/retrieve.ts` | Production (2,000 tok / 24 items / 50 candidates / 30 s per call) | Reuse; budgets become plan-driven (§6) |
| Knowledge provider | `lib/providers/knowledge/*` | Production, `features.knowledgeRetrieval` default false | Reuse; no persistent index added |
| Execution context (delivered-functions, read-snapshots, recall, visibility) | `lib/context/*` (via tools/hooks) | Production; ADR-0010 forbids silent delta omission | Reuse; delta work only per §6.4 |
| Prompt/lifecycle hooks | `lib/pi/index.ts` (`before_agent_start`, compaction) | Production; stable-sections key, prefetch arm | Reuse; extend ordering (§6.5) |
| Task planner | `lib/intelligence/context/plan.ts` | Lib-only; inert except taskKind telemetry | Wire (§9, slice 1) |
| Project/git context | `lib/intelligence/context/project.ts` | Lib-only; parsers + injected runner, no consumer/cache; rules/docs discovery and git parsers exist, multi-ecosystem manifest/command detection does not yet | Wire behind a session cache (§9, slice 2); language-neutral discovery (§5) |
| Static analysis parsers | `lib/intelligence/context/static-analysis.ts` | Lib-only; no producer; normalized diagnostics exist, including format-specific parsers | Feed from existing captured output or configured commands (§9, slice 3); language-agnostic producer, no mandatory analyzer suite (§5) |
| Claim verification gate | `lib/intelligence/context/verification.ts` | Lib-only except structural wrapper at `lib/pi/index.ts:388-407` | Wire incrementally (§9, slice 3) |
| Memory adapter | `lib/intelligence/context/engram.ts` | Lib-only; injected client, writes off | Inject production client only if host provides one (§9, slice 6) |
| Context engine facade | `lib/intelligence/context/engine.ts` (`buildContext`) | Lib-only | Internal service behind §5 contracts; first consumer is the eval arm (§9, slice 0) |

### 2.2 Why wiring beats rewriting

The lib-only modules already define tested contracts (task kinds, caps, parsers, claim
statuses, redaction, `allowWrites:false`), and the multi-language CIE modules already
define per-language tiers and resolvers with honest failure labels. Rewriting them would discard that validation and
re-litigate settled decisions. The missing pieces are consumers, caches, invalidation rules,
and evaluation arms — smaller, reversible changes gated by existing config/feature patterns
in `contracts/config.ts`.

## 3. Limitations to close (in priority order)

1. Planner inert in production: task kind, role, and model factors do not adapt budgets.
2. Project/git context has no consumer, cache, or freshness rule.
3. Static-analysis parsers have no producer; the full claim gate is unwired.
4. Memory adapter has no production client; knowledge retrieval is default-off and unindexed.
5. Execution-context dedup is whole-block only (ADR-0010); no partial-overlap delta.
6. No session token-budget ledger; prompt-cache-aware ordering is limited to the
   stable-sections key; compaction clears caches wholesale.
7. No cross-agent handoff artifact keyed to worktree revision.
8. Evaluation cannot attribute gains: no arm drives `buildContext`; no cache arm;
   explored-vs-utilized and abstention are unmeasured.
9. Multi-language fact persistence gap: only JavaScript/TypeScript syntax facts are
   persisted in the content-addressed fact store; facts for other languages are
   re-parsed on every provider build (per-process/root parse cache only). For large
   polyglot repositories this reparse cost is a scale/performance gap, not a cosmetic one.
10. Per-language parity gaps: resolver coverage, grammar-tier support, and parser-failure
    behaviour vary by language (terminal-unsupported relationships, dynamic/macro/generic
    limits). Any context that averages across languages hides which languages actually
    received structural evidence.
11. Per-language project/test evidence gaps: project-config, build/test/lint command
    discovery, and test discovery/coverage are not yet language-neutral, so evidence
    quality currently depends on ecosystem in ways the bundle does not disclose.

## 4. Design alternatives and recommendation

| Alternative | Tradeoff | Decision |
|---|---|---|
| Wire existing modules behind feature gates | Lowest cost/risk; reuses tests; reversible; multilingual producers wire existing tiered parsers rather than adding per-language engines | **Adopt** |
| Automatic injection only (hooks + existing tools, no new tool) | Zero schema growth; needs doctor/telemetry visibility to stay debuggable | **Adopt as default delivery** |
| One unified context tool over all providers | Simple entry point; bloats schema, duplicates `search`, weakens tool clarity | Reject now; revisit only with adoption data |
| Dense/vector retrieval layer | May help natural-language queries; new index storage, model packaging, latency and privacy costs; deterministic paths win for code-shaped queries; tokenization/NL-field evidence is often single-language, so per-language gains are unproven | Defer; modality-gated, per-language experiment only after wired slices are measured, with its own justification |
| Delegated exploratory subagents | Parallel coverage; handoff losses dominate; duplicates host orchestration | Reject; host owns delegation |
| In-package persistent memory store | Self-contained; duplicates the designated backend and its retention/security duties | Reject (§11) |
| External fetch provider (web/docs) | Fresh external facts; network, trust, provenance burden | Deferred and default-off; requires explicit owner decision (§12) |

## 5. Modular architecture

### 5.1 Six-module map

The Context Engine has **six modules** (design-level modules, not files or tools). Providers are
internal; tools/hooks are the only model-facing surface. External Context (web/MCP fetch) is not
a module yet — it is deferred (slice 8).

| # | Module | Responsibility | Shipped state |
|---|---|---|---|
| 1 | **Code Intelligence (CIE)** | Code facts/graph/evidence: symbols, imports/exports, relations, tests, impact, flow, multi-language tiers, freshness/store. | **On by default** (`providers.structural: "cie"`) |
| 2 | **Knowledge, Memory & Execution** | Documentation/configuration knowledge, injected persistent memory (Engram boundary, read-only advisory), and session execution context (read snapshots, recall, delivered-block reuse, token ledger). | Knowledge gate off; memory gate off (injected-client only); execution context on; ledger additive |
| 3 | **Static Analysis** | Normalized diagnostics (compiler/linter/SARIF/test failures), captured or configured producer, static-vs-executed labels, feeds claim verification. | Gate `features.staticAnalysis` off |
| 4 | **Project & Change Context** | Project rules/docs/ADRs, language-neutral manifest/ecosystem command discovery, Git status/diff/log/blame/co-change, semantic changed-symbol diff with textual fallback. | Gate `features.projectContext` off |
| 5 | **Selection & Routing** | Task/intent classification, routing, retrieval/ranking/dedupe, tier-aware expansion, budgets, assembly/render (`search`/`explore`). | Routing/retrieval/render on; planner-budget narrowing gate `features.plannerBudgets` off |
| 6 | **Verification & Agents** | Claim verification against current bytes/diagnostics, coverage honesty, cross-agent handoff keyed by worktree+revision, provenance/tier labels. | Structural verification wrapper on; widened claim gate requires `staticAnalysis`; `features.handoffContext` off |

These six map the research concerns (code graph, knowledge/memory, static analysis, project/
change, selection/routing, agents/verification) to one composition behind existing tools and
hooks; no Context Engine module is exposed as a new model-facing tool in phase 1.

Providers are internal services behind narrow contracts. Services (planner, ranking,
assembly, verification) sit above providers. Tools/hooks are the only model-facing surface.

```
Task signal (prompt, task kind, role, tool calls)
        │
        ▼
Task Context service ── plan.ts: classifyTask, profiles, decideExpansion
        │  budget/section plan (per task · role · model-profile)
        ▼
Context Engine facade ── engine.ts: buildContext (internal; no tool)
   ├─ Code Intelligence provider ── CIE facts, verified byte/hash refs; per-language tier/capability (existing)
   ├─ Project Context provider ─── multi-ecosystem docs/rules/manifest/config discovery (project.ts parsers)
   ├─ Git Context provider ─────── language-agnostic status/diff/log/blame/co-change + semantic changed-symbol diff where tier supports it (project.ts parsers)
   ├─ Static Analysis provider ─── generic normalized diagnostics over captured output / configured commands (static-analysis.ts parsers)
   ├─ Knowledge provider ───────── lib/providers/knowledge/* (existing, gated)
   ├─ Execution Context ────────── delivered/read-snapshot/recall stores; framework-agnostic test evidence (existing)
   ├─ External Context ─────────── OPTIONAL, deferred; injected fetcher seam only (§12)
   └─ Memory boundary ──────────── engram.ts adapter; advisory reads; writes off
        │
        ▼
Ranking/selection (retrieve.ts) ──► Assembly ──► Verification gate ──► Delivery
        (hooks + existing tools)        (provenance · coverage · abstention labels)
```

Internal contracts (all already exist in the modules above; this plan adds consumers, not
new shapes):

- `ContextTaskInput → TaskClassification + ContextPlan` (`plan.ts`): task kind, sources,
  operations, verbosity, budgets, role/model factors, expansion rules.
- `CodeEvidenceRequest/Result`, `StaticDiagnosticsRequest/Provider` (`engine.ts`): provider
  seams with typed outcomes (complete/partial/unavailable), never silent emptiness.
  Code and diagnostic items are language-tagged (language, tier, producer) so a
  textual-partial hit is never presented as verified syntax.
- `ContextBundle`: ordered sections, per-section status, coverage, stop reason
  (complete/budget-exhausted/cancelled/deadline), budget usage.
- Verification contract (`verification.ts`): claim kinds, statuses
  supported/contradicted/partial/unresolved, origin labels and tiers, caps and timeouts.
- Memory contract (`engram.ts`): search/get/context operations, secret redaction at the
  boundary, `allowWrites:false` until a separate decision; advisory items are labelled as
  such and never presented as verified code facts.

Provider rules: read-only by default; every item carries provenance (source, path/range or
revision, freshness, language and tier where applicable); unavailable providers report
honestly and degrade the bundle's coverage instead of failing the task; no provider may
call an LLM.

- *Code Intelligence*: reports, per language, its tier (verified-syntax / delegated-AST /
  textual-partial), resolver capability, and parse outcome (including honest
  parser-failure). Provenance is language-tagged; symbol/AST units are offered only where
  the language's tier supports them.
- *Project Context*: discovers documentation, rules, manifests, lockfiles, and
  build/test/lint configuration across ecosystems (examples, not an exhaustive hardcoded
  list: `Cargo.toml`, `go.mod`, `pyproject.toml`/`setup.cfg`/requirements files,
  `pom.xml`/build-gradle files, `CMakeLists.txt`/`Makefile`, `Gemfile`, `composer.json`,
  `.csproj`/`.sln`, `mix.exs`, and peers), and detects build/test/lint commands per
  language/ecosystem from those files and repo conventions. Absence of a known manifest
  is `unknown`, never an assumed toolchain.
- *Git Intelligence*: status/diff/log/blame/co-change are language-agnostic. The semantic
  changed-symbol diff uses per-language AST facts where the tier supports them and falls
  back honestly to textual hunks (labelled as such) where it does not; changed-symbol
  mentions never claim symbol identity for textual-partial languages.
- *Static Analysis*: emits generic normalized diagnostics (language-agnostic producer,
  reusing captured output or repo-configured commands; no mandatory analyzer suite is
  required to produce context). Static diagnostics are distinguished from executed-test
  evidence; a missing/unrun analyzer is `unavailable`/`unknown`, not clean.
- *Task/Execution context and test evidence*: delivered/read/recall and test evidence are
  not tied to any test framework; test discovery/coverage labels are per language and
  abstain (`unknown`) where the ecosystem's runner was not detected or not run.

## 6. Retrieval, ranking, assembly, delivery, lifecycle

### 6.1 Budgets (adaptive, still bounded)

- Per-call caps stay hard ceilings (current 2,000 tok / 24 items / 50 candidates / 30 s).
- The planner may only *narrow* within ceilings per task kind, role, and model profile
  (e.g. worker/verify narrower; explorer/architecture-question wider; orchestrator
  summary-shaped). Role policy remains intersection-only with host policy.
- Session-level spending is a ledger for telemetry and advice (§6.5), not a silent cutoff.

### 6.2 Retrieval and ranking

- Route by query modality first (existing `search` shapes + `retrieve.ts` routing):
  code-shaped queries take deterministic lexical/structural paths; any future
  natural-language-only path must clear the evaluation bar in §9 before existing.
- Progressive disclosure: symbol/file-level first, spans on demand (existing knowledge and
  CIE span verification). Expansion follows `decideExpansion` signals (coverage gaps,
  zero-results, high-value next anchors), each expansion re-entering the same budgets.
- Cross-language identifier/NL handling: identifier tokenization splits the case
  conventions actually present in a repo (camelCase, snake_case, PascalCase, kebab-case,
  and peers) rather than assuming one convention; natural-language fields (docstrings,
  comments, commit messages, test names) are indexed per language where the tier/parser
  exposes them. No field weighting assumes a JavaScript/TypeScript (or any single-
  language) documentation-comment convention.
- AST/symbol units are used only where the language's grammar tier supports them
  (verified-syntax, or delegated-AST blocks); textual-partial languages retrieve by text
  and labelled partial structure. Unsupported/unparseable languages abstain honestly
  instead of returning pseudo-structural results.
- Selection keeps reserved slots per intent group and novelty demotion (existing); the
  planner adds *which intents are worth reserving* per task kind.

### 6.3 Assembly and delivery

- Sections are ordered stably: durable project rules and identity first, task context next,
  volatile evidence last (§6.5). Every section is labelled with provenance, freshness,
  language + grammar tier, and verified/textual/unresolved status where applicable.
- Abstention is a first-class outcome: when evidence is absent, contradictory, or the
  language is unsupported/unparseable for the requested unit, delivery says so
  (coverage: partial/complete/unknown; stop reason stated) instead of padding.
- Delivery surfaces are existing ones only in phase 1: `search`/explore results, the
  stable prompt sections in `before_agent_start`, and doctor-visible diagnostics.

### 6.4 Dedup, freshness, invalidation

- Keep exact whole-block dedup with fingerprint guard; read-snapshot stale-edit guard
  (SHA-256, 256-entry FIFO) unchanged.
- Partial-overlap/delta delivery is **not** assumed: any future delta must be explicit
  (visible omission marker + recoverable handle) to honour ADR-0010. Gated by §12 decision.
- Invalidation keys: file content fingerprint (edits), CIE manifest revision, git
  HEAD/index fingerprint for project/git sections, session boundary for recall. A section
  whose key mismatches is dropped or re-verified, never served stale silently. Persisted
  multi-language facts (slice 4) use these same fingerprint/manifest semantics as the
  existing store; until a language's facts are persisted, its reparse cost is reported
  by per-language cold/warm metrics (§9), not hidden.
- The project/git session cache (slice 2) is in-memory only, keyed by the fingerprints
  above; no new on-disk storage.

### 6.5 Prompt-cache stability, token ledger, compaction

- Preserve the stable-sections key in `before_agent_start`; new sections must slot into the
  stable prefix or be explicitly volatile. Never reorder earlier sections mid-session.
- Clearing/replacing delivered context invalidates cached prefixes downstream; therefore
  compaction and dedup changes happen at existing hooks (`lib/pi/index.ts`) in batches,
  never opportunistically inside a tool result.
- A session token ledger records delivered tokens per section/provider/tool (telemetry
  first; hard budgets only by later decision). It reuses existing token/cost telemetry
  fields rather than adding a parallel accounting system.
- Compaction continues to clear caches; invalidation keys (§6.4) make post-compaction
  re-delivery safe without transcript archaeology.

## 7. Host integration (Pi + Gentle-Shell/Gentle-Pi)

- Hooks: `before_agent_start` (stable sections + prefetch arm, existing), tool-result hooks
  for capture feeding static analysis and framework-agnostic test evidence (existing
  bash/output adapters), compaction hook (existing cache clear). No new hook *kinds* are
  required by this plan. Captured diagnostic/test output is normalized generically; a
  producer never requires one ecosystem's analyzer or test framework to run.
- Roles (context shaping only; host keeps authority):
  - *explorer*: wider retrieval budgets, project/git sections on, expansion allowed.
  - *worker*: narrow, edit-ready spans; minimal project history.
  - *verify*: diagnostics + claim-gate emphasis; abstention preferred over padding.
  - *orchestrator*: provenance/coverage summaries; no raw evidence hoarding.
  - *default*: balanced profile from the planner.
  Effective role context is the intersection with host policy, as today.
- Cross-agent handoff: the bundle is keyed by worktree identity + revision (HEAD plus
  dirty-content fingerprint, matching CIE manifest identity). A receiving agent re-verifies
  fingerprints before trusting spans; mismatch ⇒ re-retrieve, not reuse. Built-in re-retrieval
  resolves realpaths and withholds/never reads spans resolving via symlink outside the
  workspace root. Language and tier
  labels travel with the bundle and are never upgraded on receipt (a textual-partial span
  stays textual). The host creates
  and routes delegations; this package only produces/consumes the keyed bundle (session
  context surface) and labels delegated-child provenance in doctor output, as today.
- Non-goals: no replacement of orchestration, task decomposition, TDD workflow, or the
  host's verification duties. The claim gate *supports* verification with evidence labels;
  it does not approve or merge anything.

## 8. Tool adoption strategy (ACI)

Phase 1: **no new tools.** `search` stays the exploration tool; explore/recall/
test_evidence/rewrite stay config-gated as today. The planner and providers act through
existing tools and hooks (automatic delivery with doctor/telemetry visibility).
`test_evidence` remains framework-agnostic: any candidate tool surface must work across
languages/ecosystems or abstain per language, never encode one framework's runner.

- `bash` coexistence: retained unchanged for execution and diagnostics capture; exploration
  guidance continues to prefer structured search. Redundant `bash` grep rate is an adoption
  metric (§9), not a removal argument.
- Candidate tools must clear the per-language evaluation bar (§9): a candidate that only
  helps one language family is not adopted as a general tool.
- Candidate tools are considered only when evaluation shows a repeated, unserved intent
  that hooks/`search` cannot express. Any candidate must pass: (a) one clear responsibility,
  (b) minimal schema, (c) ablation showing gain over wiring-only delivery, (d) owner
  approval. Candidate order if ever needed: (1) read-only context-bundle inspector for
  debugging delivery (doctor-adjacent), (2) explicit expansion request — each justified at
  introduction time, none pre-committed.

## 9. Evaluation design (gate for every slice)

Arms (all reuse `benchmarks/agents`, `benchmarks/retrieval`, gold corpora):

1. `baseline`: production today (CIE/search, planner inert).
2. `wired`: same tasks with the slice under test enabled (one factor at a time).
3. `buildContext` (slice 0+): lib-only facade driven offline over gold corpora before any
   production wiring is judged.

Metrics — quality (file/symbol/span recall+precision+F1 vs gold edits; utilization =
delivered∩actually-used; abstention correctness; stale/duplicated delivery rate),
adoption (search→open→edit conversion; redundant `bash` exploration; failed/repeated
calls; expansions after first delivery), efficiency (tokens; cached-vs-billed cost —
tokens are not cost under prefix caching; p50/p95 latency; cold/warm index time; CPU/RAM),
outcome (task pass/solve rate at fixed token budget; edit-retry/rework rate).

All metrics are stratified by language family and grammar tier (verified-syntax /
delegated-AST / textual-partial), with per-language precision, recall, abstention,
utilization, and task outcome. Aggregate numbers may be reported only alongside the
per-language breakdown; aggregates must never mask a language that regressed or abstained.
Efficiency is likewise per language (cold/warm index and reparse cost expose the §3.9
gap until slice 4 closes it).

Corpus/task categories: architecture Q&A, feature implementation, debugging, verification,
refactor; small and large (>=1k files) repos; cold and warm index; each role profile;
monolingual corpora per major language family **and polyglot repositories** mixing
families/tiers. Multilingual benchmark corpora already in evidence (multi-language
studies and the internal CIE per-language parity matrix over the 41 supported languages)
seed the strata; a stratum with no corpus is reported as `unmeasured`, not as a win.

Pitfalls enforced: ceiling effects (report tasks saturated by baseline separately),
explored≠utilized (measure both), vendor-number bias (no external number is a target),
cache-blind token comparisons (report cacheRead/cacheWrite alongside tokens). Treating a
JavaScript/TypeScript-only win as a general win is explicitly forbidden: a slice may
claim a general improvement only if the strata it names improve (or hold, with abstention
correctness accounted) per language. A slice ships only if its arm improves outcome or
utilization at equal-or-lower billed cost — in each named language stratum, not only in
aggregate — or equal outcome at materially lower cost.

## 10. Incremental implementation plan

Each slice: wire → eval arm → gate default-off → enable on evidence. No slice adds a
dependency, model, LLM call, or new store. Multilingual capability is interleaved in
slices 2–4, not postponed to the deferred tier, and every slice's gate is per-language
(§9).

| Slice | Change | Justification / reuse | Main risk |
|---|---|---|---|
| 0 | Offline `buildContext` eval arm over existing gold corpora, stratified by language family/tier incl. polyglot repos; per-language baseline numbers frozen | Makes lib-only value measurable before wiring; harness and CIE parity matrix exist | Corpus gaps per stratum → report `unmeasured`, don't invent tasks or claim wins |
| 1 | Planner-driven budgets for `search`/explore: apply `plan.ts` task-kind + role/model narrowing within existing ceilings, tier-aware expansion (no AST-unit expansion where the tier is textual); feature gate in `contracts/config.ts` following existing `features.*` pattern | Reuses `decideExpansion`/`planToExploreBudgets`; zero new surface | Over-narrowing hurts recall → slice-0 arm decides per task kind **and per language** |
| 2 | Project/Git provider: consume `project.ts` via injected runner with in-memory session cache keyed per §6.4; **language-neutral** discovery of docs/rules/manifests/lockfiles/build/test/lint configs across ecosystems (examples §5, detected not hardcoded exhaustively) and per-language command detection; rules sections join the stable prefix; git status/diff/log/blame/co-change plus semantic changed-symbol diff with honest textual fallback | Parsers/caps exist; no new storage or native git dependency; closes §3.11 discovery gap | Stale rules/history → fingerprint invalidation + coverage labels; wrong-ecosystem assumptions → `unknown` when no manifest is detected |
| 3 | Static-analysis producer from existing captured output or repo-configured commands, generic normalized diagnostics with static-vs-executed distinction, no mandatory analyzer suite; framework-agnostic test evidence; widen `goVerify` toward the full claim gate for labelled claims only | Parsers/normalizers exist; producer reuses current output adapters | False contradiction labels → abstain-by-default statuses, caps/timeouts already defined; unrun analyzer → `unavailable`, never clean |
| 4 | Persist multi-language syntax facts in the **existing** content-addressed store under the same fingerprint/manifest freshness semantics (§6.4); per-language benchmarks/evals gate each language's persistence | Extends the existing store — no new storage, dependency, or model; closes the §3.9 reparse gap measured since slice 0 | Stale/wrong-tier facts → same manifest identity + tier labels; per-language cold/warm cost decides order, not a JS/TS-only shortcut |
| 5 | Token ledger (telemetry-only) + ordering audit of stable prefix | Reuses existing telemetry fields | Ledger overhead → sampled/aggregate counters only |
| 6 | Memory boundary: inject a production client **iff** the host supplies one; advisory reads only, writes stay off | `engram.ts` seam, redaction, and `allowWrites:false` exist | Untrusted memory content → advisory labelling, never verified-fact status |
| 7 | Handoff bundle keyed by worktree+revision (§7), consumed via existing session-context surface; language/tier labels preserved, never upgraded | CIE identity/manifest already compute the keys | Cross-worktree leakage → fingerprint re-verification on receipt |
| 8+ | Only on measured need: partial-overlap delta (explicit, ADR-0010-safe), dense NL-query experiment (per-language gated), external fetch — each as its own justified proposal | §4/§8 gates | Scope creep → separate owner decisions (§12) |

Suggested first slice: **0 then 1** — cheapest, purely reuses tested modules, and produces
the numbers every later slice is judged by. Slices 2–4 (language-neutral project/static/
test producers and multi-language fact persistence) follow immediately as the
multilingual core: measured per language from slice 0, they are prerequisites for any
general claim, not a later phase.

**Implementation status.** Slice 0 (offline `buildContext` benchmark arm) is implemented.
Slice 1 shipped behind `features.plannerBudgets`; slices 2–3 behind
`features.projectContext` / `features.staticAnalysis` (`project-wiring.ts` +
`static-wiring.ts`, stable-prefix delivery, `widenedClaimGate`); slice 4 persists
multi-language facts in the existing `blob_facts` store (JS/TS untouched, §3.9's
reparse gap closed subject to the honesty/cap rules in
[CIE_WORKSPACE_SCENARIOS](CIE_WORKSPACE_SCENARIOS.md)); slice 5 ships as additive
telemetry-only `tokenLedger` entries with `aggregate.ledger` + `doctor` lines and
the stable-prefix audit (`lib/intelligence/context/stable-prefix.ts`); slice 6
ships behind `features.memoryContext` with an injected-only client
(`RegisterOptions.memoryClient`), advisory reads and writes off unconditionally;
slice 7 ships behind `features.handoffContext` via `RegisterOptions.handoffBundle`,
keyed by worktree identity + HEAD/dirty fingerprint, receiver re-verifying
per-span content hashes (a hashless span is never accepted as verified —
withheld into `partial` beside verified spans or full re-retrieve via the
injected/built-in retriever) and re-retrieving on mismatch, cross-worktree
bundles rejected. Production-boundary
corrections after independent verification: the slice-2 fingerprint hashes actual
dirty/untracked file content (bounded; truncated/over-cap probes are incomplete
and uncacheable) and includes the workspace root; untracked directories are
expanded to individual files (`--untracked-files=all`, with a bounded
collapsed-directory expansion as fallback) so edits under a collapsed
`?? dir/` entry move the fingerprint and invalidate cached rules; the prompt path delivers
ecosystem detection and changed files as labelled `textual-fallback` (semantic
symbol identity only via the API with CIE facts + non-textual tier); slice 3
production execution is the detected lint command only (bounded injected runner,
no shell) when both slice gates are on and the workspace is host-trusted — never in an untrusted workspace, and build/test are never auto-run; a JS
lint command is detected only when a `lint` script is present in
`package.json` and a lockfile names the package manager (a lockfile alone
never implies a runnable command). JS binding is per-manifest: a script
runs in its own manifest's directory (relative `cwd` on the detected
command; a root script has no `cwd` and never inherits another manifest's
directory, a nested script never runs at the root), and its manager is the
nearest lockfile at or above that manifest's directory (own directory wins
over an ancestor/root lockfile; an unrelated sibling lockfile never leaks
into another manifest's command). Gradle `./gradlew` binds only when the
wrapper is in the same directory as its `build.gradle` (root wrapper ⇒ root
build; a nested build without its own wrapper keeps system `gradle` in its
directory; the clean-checkout walk returns a nested `gradlew` beside its
build manifest, so `a/build.gradle` + `a/gradlew` detects `./gradlew`
bound to `a`, while a root wrapper alone never binds to `a`). Production script reads are capped at 8 `package.json`
manifests (`max-package-script-manifests:8`): uninspected manifests make
package-script discovery incomplete in the prompt and are never reported
as script-absent; likewise an incomplete nested-manifest walk (named
depth/scan/count caps) makes a missing script unknown-incomplete with
those limits — never `no <kind> script in package.json`, because an
incomplete walk cannot establish absence; the root listing cap (500, `max-root-entries:500`) is
likewise named when exceeded; committed nested manifests are discovered even when clean by a
bounded deterministic walk (`discoverNestedManifestPaths`: sorted entries,
default depth 6 / 2,000 scan entries / 64 manifest-or-lockfile paths, hard caps
8 / 10,000 / 256, ignored/hidden/sensitive/symlink-skipping, violated caps
named `max-nested-manifest-depth:<n>` / `max-manifest-scan-entries:<n>` /
`max-nested-manifests:<n>` and surfaced in the prompt as incomplete discovery),
generically across ecosystems with detected commands bound to their manifest
directory, nested `AGENTS.md`/`CLAUDE.md` rules are discovered by a bounded
walk (shared scan budget, default depth cap 4 named
`max-nested-rule-depth:<n>`, ignored/dot/sensitive/symlink-skipping;
bounded-discovery limits are surfaced in the production prompt whenever
discovery is `partial`, and an empty bounded walk is `partial` with empty
items and its named limits, never a limit-dropping no-matches),
porcelain XY shapes are validated and `-z` framing enforced (every record
NUL-terminated unless output is empty; an unterminated trailing record
counts `malformed-records:1`, as do `ZZ`-style records, and stays
uncacheable), the native Bash truncation
flag (`structuredContent.truncated` / `details.truncation.truncated`) reaches
the captured producer, and truncated recognized captures are
`partial` with a named truncation limit and incomplete counts, never a clean
complete zero (static vs executed-test labels preserved); slice 7
same-worktree mismatch re-retrieves fresh spans (injected retriever, used as
supplied, or the built-in reread, which verifies range and recorded symbol
against current bytes at an ECMAScript identifier boundary — Unicode
`ID_Continue` plus `$`, ZWNJ and ZWJ (so `oldGo` → `oldGoé` and
`oldGo` → `oldGo‿` (U+203F) renames are withheld under the old name,
exact complete symbols still match) — and withholds
deleted/renamed symbols — an honest re-retrieve
with nothing delivered for them, never re-emitted as verified) with sender
spans withheld, cross-worktree rejected without consulting the retriever. Slice 8 (partial-overlap
delta, dense NL-query experiment, external fetch) remains deferred, each item still
requiring its own measured-need proposal. All five gates default off and are
tighten-only in project layers. Decisions applied from §12: Q2 — the host injects
the memory client; no client is shipped. Q5 — the token ledger remains
telemetry-only (reported, never a cutoff).

## 11. Do-not-duplicate list

- Persistent cross-session memory — the designated external memory backend owns it;
  this package holds only session-scoped recall/snapshots as today.
- Orchestration, task decomposition, TDD loop, review/merge verification — host-owned.
- General command execution — `bash` and the shell adapters; context providers never execute.
- CIE index internals — facts, manifests, and the content-addressed store stay inside
  `lib/code-intelligence/*`; providers consume query results only. Extending that same
  store to multi-language facts (slice 4) is CIE-internal work, not provider duplication.
- Per-language parsing/resolution in providers — providers consume CIE's tiered,
  per-language facts (verified-syntax / delegated-AST / textual-partial); no provider
  re-parses a language or assumes a toolchain to compensate for a lower tier.
- Language-specific project/static/test producers — discovery and diagnostics are
  generic over ecosystems (§5); no provider is built for one language's manifest,
  analyzer, or test framework as the general path.
- A second retrieval/ranking stack — `retrieve.ts` is the only planner below the facade.
- A second config/feature system — gates follow `contracts/config.ts` patterns only.

## 12. Open questions requiring owner decision or evaluation

1. Which task kinds get planner-narrowed budgets first, based on slice-0/1 results?
2. Does the host inject the memory client, or is shipping one in-scope? (Slice 6 depends.)
3. Is external-context fetch in scope for this evolution at all, and under what trust rules?
4. Is explicit partial-overlap delta delivery acceptable under ADR-0010's no-silent-omission
   rule, and what marker/handle shape is required?
5. Should the token ledger remain telemetry-only, or gain a hard session budget that
   advises forced compaction?
6. Cross-session cache: explicitly out, or revisit after slice 7 handoff data exists?
7. Dense retrieval experiment: which per-language natural-language corpus and latency
   ceiling would justify even prototyping it?
8. Per-language parity order: which language families/tiers get resolver-parity and
   fact-persistence coverage first (slice 4), judged by slice-0 per-language baselines
   rather than by aggregate volume?
9. Test/command discovery: which ecosystems' build/test/lint detection is in the slice-2
   discovery set, and what is the abstention label where detection is absent?

## 13. Summary of additions beyond reuse

Additions: none in code under this plan. Proposed future additions are limited to wiring
(language-neutral producers in slices 2–3 reuse existing parsers), one feature gate
(slice 1), an in-memory cache (slice 2), extension of the existing content-addressed
store to multi-language facts (slice 4 — same store, no new storage), and telemetry
counters (slice 5) — each justified in §10 and gated per-language by the evaluation
in §9. No new tool, dependency, model, LLM call, or storage is pre-committed.
