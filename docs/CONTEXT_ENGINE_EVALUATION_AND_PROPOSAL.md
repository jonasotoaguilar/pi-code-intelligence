# Context Engine — evaluation and proposal

Status: **normative proposal for evaluation, not an implementation plan and not a redesign.**
No code, contract, or default changes under this document. It decides, in priority order, what to
keep, what to optimise, and what to add last — each candidate gated on measured evidence (§12,
§15). It builds on the six-module map in [CONTEXT_ENGINE_EVOLUTION_PLAN.md](CONTEXT_ENGINE_EVOLUTION_PLAN.md)
§5.1. Third-party product names and external references live only in the research dossier
(`docs/research/`); this document refers to that dossier and to repository paths generically.
The Context Reuse & Sufficiency front is integrated in §17 (decision: ADR-0016, proposed).

## Deliverables map

| # | Deliverable | § |
|---:|---|---|
| 1 | Diagnosis of current CIE / search / Context Engine | 1 |
| 2 | What to preserve (non-negotiables) | 2 |
| 3 | Deficiencies and opportunities, prioritised | 3 |
| 4 | Search contract evaluation | 4 |
| 5 | Tool surface decision, incl. experimental activity contracts | 5 |
| 6 | Adoption, routing, recovery, sufficiency: measured vs unmeasured | 6 |
| 7 | Final architecture: modules and submodules | 7 |
| 8 | CIE integration, storage, indexing, synchronisation | 8 |
| 9 | Tool contracts in detail | 9 |
| 10 | Hooks, prompting, feedback, interception | 10 |
| 11 | Host, memory, worktree, concurrency compatibility | 11 |
| 12 | Concrete evaluation plan | 12 |
| 13 | Benchmarks and results summary | 13 |
| 14 | Risks, limitations, trade-offs | 14 |
| 15 | Incremental plan P0–P7, stop/rollback | 15 |
| 16 | Open questions, owner decisions, do-not-do list | 16 |
| 17 | Context Reuse & Sufficiency front (A–D, policy, evaluation, phasing) | 17 |

## 1. Diagnosis: current CIE, search, and Context Engine

**Strengths (shipped).** CIE is the default structural provider (`providers.structural: "cie"`):
41 languages in honest tiers (33 verified-syntax / 4 delegated-AST / 4 textual-partial), labelled
per language and never upgraded; grammar-unavailable and textual-candidate outcomes are re-derived
per build, never persisted. One content-addressed global SQLite store holds `blob_facts`
`(content_hash, parser, parser_version, kind)` plus per-workspace manifests
(`lib/code-intelligence/manifest.ts`); linked worktrees get distinct manifests over shared facts,
and since slice 4 multi-language facts persist there too — a warm build reuses them with **0
reparse** ([CIE_WORKSPACE_SCENARIOS.md](CIE_WORKSPACE_SCENARIOS.md)). Indexing is lazy (nothing at
import/session start); freshness layers watcher, mutation notes, on-disk HEAD tokens, cross-process
revision moves, and per-reference byte/hash verification — stale is labelled stale, a newer store
schema is refused, never downgraded.

**One query-first tool.** `search` (`lib/pi/tools/search.ts`) routes by query shape: quoted literal
→ text, path/glob → path, identifier → symbol, relationship question → callers/impact/flow/related,
test question → tests, multi-intent question about one anchor → one grouped union with per-type
coverage; distinct anchors are parallel calls. Routing, union, dedupe, RRF over comparable ranks,
reserved slots, and novelty demotion live in `lib/intelligence/retrieval/`. Results carry coverage,
named limits, unresolved items, and a Stop line (`complete-within-scope` + no limits/unresolved =
stop; partial obeys its named limit once); budgets are byte-exact and test-pinned (prompt total
≤4300 bytes; ceilings 2,000 tokens / 24 items / 50 candidates / 30 s). Empty/partial is never proof
of absence; test candidates are static matches, never coverage proof; direct callers never claim
re-export closure.

**Six modules, slices 0–7 implemented, gates default-off.** Code Intelligence; Knowledge, Memory &
Execution; Static Analysis; Project & Change Context; Selection & Routing; Verification & Agents
(evolution plan §5.1). Slice 0 is the offline `buildContext` arm; slices 1–3, 5–7 wire planner
budgets, project/git context, static analysis, token ledger, injected-only memory boundary, and the
keyed handoff bundle — each behind its own default-off, tighten-only gate. Slice 8 (partial-overlap
delta, dense retrieval, external fetch) remains deferred. An offline arm with a frozen baseline
exists (`benchmarks/context/`, §13).

**Verified deficiencies.**

| # | Gap | Evidence |
|---|---|---|
| G1 | Comments/docstrings not indexed structurally: no comment/doc field, no symbol↔comment association; comment text surfaces only as unassociated lexical lines | Comment handling in `lib/code-intelligence/*` is masking for fact extraction; nothing comment-shaped is stored or queried |
| G2 | No production lexical index: no BM25/FTS5 fielded index, no code-aware tokenisation beyond partial ASCII camel/snake; indirect prose term budget capped at 2 | `DEFAULT_EXPLORE_BUDGETS.maxTerms: 2` (`budgets.ts:57`); FTS5 probed on observed runtimes, unverified on the Node floor, shipped nowhere (TECHNICAL_SPEC §3.6, ADR-0011) |
| G3 | Search contract ambiguities: `limit` max 500 vs path default 1000; `scope`/`workdir`/`include`/`exclude` three overlapping filters; `context` dual-purpose; `limit` units differ per route; no production mode override; internal profiles implicit (route visible only via header/`details.mode`) | `lib/pi/tools/search.ts:165`; TOOL_CONTRACTS §search |
| G4 | Project Context partial: knowledge provider on-demand from Markdown/JSON/YAML/TOML, no index, gated off, reachable via `explore.content`/text route but not structured from `search`; ADR/rule indexing beyond bounded discovery absent; ecosystem discovery prompt-delivered, not searchable | `lib/providers/knowledge/*`; `lib/intelligence/context/project-wiring.ts` |
| G5 | Change Context partial: git parsers exist (log, name-status, numstat, blame, co-change — `project.ts`); prompt path labels changed files `textual-fallback`; blame/co-change/log have no model-facing consumer; semantic diff is library-only | `lib/intelligence/context/project.ts`; `semanticChangeSummary` |
| G6 | Repository Activity entirely absent: no commit/issue/PR search, no activity index, no `activity_search`/`activity_get` anywhere in `lib/`, `contracts/`, benchmarks | Repository-wide search (excluding `docs/research/`) |
| G7 | Memory/handoff gates unmeasurable in the current harness: no injection seam for a host memory client or handoff bundle, so live arms write both off | `benchmarks/reports/context-live-plan.md` blockers 3–4 |
| G8 | Adoption is the measured bottleneck: **4 `search` calls in 3/24 cells vs 172 `bash`** on the architecture suite; verified ranges where called. Offline efficiency shaping (per-item prefixes, T8) also raises per-result bytes | `benchmarks/reports/unified-search-arch.md` |
| G9 | No live Context Engine result: arms `S0`/`S`/`CE` prepared and dry-run clean (exit 0, 12 cells) but not run; no live spend recorded in that preparation | `benchmarks/reports/context-live-plan.md` |
| G10 | Workspace/retrieval limits: one workspace per call; new worktree first search = full walk+hash (facts reused by hash, no manifest cloning, no prewarm); no embedding/dense or NL comment retrieval; no in-process worktree management | `docs/CIE_WORKSPACE_SCENARIOS.md` |

## 2. What to preserve (non-negotiables)

1. Honesty machinery: coverage, named limits, unresolved items, Stop line, abstention first-class,
   verified/textual/unresolved and per-language tier labels never upgraded.
2. Byte-exact verification of every returned range against current bytes (content hash).
3. Single discovery surface: `search` is the one model-facing exploration tool; internal modules
   are never exposed as tools by default.
4. CIE store/freshness semantics: content-addressed shared facts, per-workspace manifests,
   revision-as-signal, schema refusal instead of downgrade.
5. Memory boundary: external, injected-only, advisory, read-only; this package writes none (§7.6).
6. `bash` coexistence: guidance prefers structured search for discovery; nothing blocks/rewrites
   shell by default.
7. No new tool, dependency, storage, or LLM call without measured need; gates stay default-off
   until their arm wins (evolution plan §1/§4/§8).
8. Six-module map and provider/port boundaries (`docs/ARCHITECTURE.md` §3); fail-open optimisation,
   fail-closed authorisation; shipped defaults byte-identical while gates are off.

## 3. Deficiencies and opportunities, prioritised

Priority = expected outcome impact ÷ (effort × risk), on repo evidence only. Adoption (G8) outranks
every retrieval feature: a better index that is never called changes nothing.

| Pri | Opportunity | Addresses | Impact / effort / risk | Decision |
|---|---|---|---|---|
| P1 | Adoption/presentation optimisation of `search` (guidance, Stop discipline, duplicate-read elimination) measured live | G8, G9 | High / low / low | **First** (§12 arms C/F, §15 P1) |
| P1b | Reuse & sufficiency prompt + instrumentation: candidate awareness clause (§17) in bench arms, delivery/reuse counters, sufficiency-bucket labelling — before/during P2 | G8 + §17 audit | Medium / low / medium (under-use trade-off) | **With P1, gated** (§17, §15 P1b) |
| P2 | Fix `limit` contradiction; one published precedence for `workdir`→`scope`→`include`/`exclude`; document `context` roles + per-route units | G3 | Medium / low / low | **With P1** (§4, §9) |
| P3 | Comment/documentation index + fielded lexical index (BM25/FTS5 prototype; code-aware tokenisation; prose term budget >2 only inside the arm) | G1, G2 | High for NL/comment queries, unproven for code-shaped / medium / medium | **Gated prototype, per-stratum** (§7.1, §8, §15 P2) |
| P4 | Project Context index + deterministic Rules Resolver (docs/ADR/config searchable from `search`; precedence resolved deterministically, not BM25-only) | G4 | Medium / medium / medium | After P3 evidence (§7.2, §15 P3) |
| P5 | Change Context delivery (structural diff + impact candidates model-facing; textual diff stays authoritative) | G5 | Medium / medium / low–med | After P3 (§7.3, §15 P4) |
| P6 | Repository Activity (local commit index, then optional issue/PR adapter; experimental tools only) | G6 | Unknown / high / high | **Last; gated experiment** (§5, §7.4, §15 P5) |
| P7 | Selective hooks (fail-open enrichment/counters, only if P1 shows persistent repeated shell discovery) | G8 | Unknown / low–med / medium | Evidence-triggered (§10, §15 P6) |

Not opportunities now: dense/embedding retrieval, a unified context-bundle tool, delegated
sub-agents, external web fetch, in-package memory, worktree prewarm, multi-root search. Each needs
a named measured gap first (§16).

## 4. Search contract evaluation

The query-first bet — familiar parameters, query shape selects the route — is sound for
code-shaped queries. The audit findings (G3) concern three parameters whose meaning shifts by
route; fix the shifts, do not abandon the hypothesis.

| # | Decision | Rationale / test |
|---|---|---|
| D1 | Keep `search` single and query-first; **do not make `mode` mandatory** | Mandatory mode forces solving routing before asking; auto-routing is the product claim |
| D2 | Test optional `mode?: "auto"\|"text"\|"paths"\|"structural"` in a **benchmark arm only**; production only if it beats auto-routing without raising argument errors. No relation-specific modes — intents already compose in one query | Separates "routing is wrong" from "routing is right but unused" (G8) |
| D3 | **Raise schema `limit` maximum 500 → 1000**; state units per route in the description (text: matches, default 100; path: files/entries, default 1000; structural: presentation items). Hard byte/item ceilings unchanged, truncation still named | Today an explicit path limit above 500 is unreachable — a caller cannot ask for the default. Contract tests at 500/501/1000/>1000 per route |
| D4 | Publish one precedence: `workdir` resolves workspace (vs call cwd) → `scope` restricts inside it → `include`/`exclude` intersect. No renames (breaking); descriptions carry the stack + one example each | Overlapping filters are a defect only while their composition is folklore |
| D5 | Keep dual-role `context` (text: lines around matches; structural: bounded excerpts around non-primary items; omitted/`0` byte-identical); name both roles in its description; evaluate wording as arm C before any semantic change | Removing a role breaks shipped behaviour for symmetry |
| D6 | Keep multi-intent union + reserved-group honesty byte-for-byte (per-type coverage, `direct-callers-only`, static-test caveats); no new intent types without a gold stratum | Already the strongest part of the contract |
| D7 | Evaluate a docs/config `content` selector on `search` as a bench arm (`"code"\|"docs"\|"config"\|"all"`, honouring `features.knowledgeRetrieval` + byte-identical-off), vs today's text-route/`explore.content` reach; promote only if docs/config routing errors dominate misses | Smallest testable fix for G4 reach; a second tool is not |
| D8 | Keep `output_mode` defaults and named-error conflicts; no new output modes | Already mirrors familiar shell vocabulary |
| D9 | No profile parameters on `search`: planner narrowing stays internal/config (`features.plannerBudgets`); resolved route stays observable via header + `details.mode`/`intents`. Add `details` visibility before any knob | Implicit opacity is a diagnostics problem first |

## 5. Tool surface decision

**`search` remains the sole public discovery tool. No activity tools ship.** The measured problem
is adoption of the tool that exists (G8), not a missing tool; the evolution-plan §8 candidate gate
(one responsibility, minimal schema, ablation gain over wiring-only delivery, owner approval) is
not met by evidence today.

Experimental contracts, defined now so §12 arms can measure the intent (shipped never-by-default):

```text
activity_search { query, types?: ("commit"|"issue"|"pull-request")[], state?,
                  include?, exclude?, workdir?, limit, offset }
  → compact grouped results; per item: ref (hash/id), subject/title, state, date, paths touched,
    provenance (local-history | host-adapter), freshness, recoverable handle for activity_get.
    An open proposal is never presented as an approved decision; inferred co-change is never
    presented as stated intent.
activity_get { ref, view: "summary"|"patch"|"compare"|"worktree", workdir?, limit }
  → bounded view: summary (message/body/trailers + changed paths/symbols), patch (bounded,
    Git-authoritative textual diff), compare (ref vs base/HEAD), worktree (paths/symbols at ref).
```

Rules: grouped/compact/budget-bounded; no silent truncation (named limits + `total`/`nextOffset`);
recoverable handles; read-only; local-first (commits from local history; issue/PR only via an
optional structured host adapter, §7.4); pre-task cutoff guard (§12).

Alternatives rejected for now: split text+structural tools (test as arm E, §12); one unified
context tool (schema bloat, duplicates `search`); shipping `activity_*` behind a default-off gate
(a gate nobody can measure is still surface — promotion needs repeated unserved intents, §15 P5).

## 6. Adoption, routing, recovery, sufficiency — measured vs unmeasured

**Measured.** Architecture suite, live, shipped defaults: arm A (native) 24/24 verified, arm S
(this package) 23/24 — the single failure was answer ordering, not retrieval; McNemar p = 1; turns/
tokens/cost/wall differences all inside CIs crossing zero. Tool calls in S: `bash` 172, `read` 31,
`write` 23, `grep` 12, `find` 2, codemode 5, **`search` 4 calls in 3/24 cells**; where called it
returned complete verified ranges. Observed fixable defects: duplicate `read`s of ranges `search`
had shown in full, one malformed scope call. Model-free probe on pinned clones: one structural
question returned primary + direct callers in ~8.8 KB vs 65 KB shell output over 16 `bash` calls —
but coverage partial (named limits), direct callers only, and a free-form "which …" question routed
to `symbol` with only static matches: prose-enumeration routing is a real gap, completeness honesty
works. Offline frozen baseline (§13): P/R/F1 micro 0.146/0.714/0.243, abstention 5/5 — lexical
provider only, not CIE/live. Live arms `S0`/`S`/`CE`: adoption diagnostics defined
(`searchShareOfDiscovery`, resolved modes, multi-intent, pre-mutation spend), **not run** (G9).

**Unmeasured — evaluation must produce:** adoption share and causes (never called / called then
re-grepped / wrong arguments); redundant shell discovery; sufficiency buckets (read-returned =
allocation miss, read-not-returned = recall miss, explore-again = sufficiency miss, fell back to
shell = adoption miss); repeated queries; argument/routing errors per parameter (esp. `scope`/
`workdir`/`include`, §4); fallback causes; trajectory from first evidence to first correct edit;
cold/warm and per-language live strata; memory/handoff effects (needs the P0 seam, G7); Code Mode
nested-call attribution. Until these exist no adoption policy can be chosen honestly — P1 (§15)
exists to produce them. The reuse/sufficiency half of this gap set (duplicate fetch of
already-visible current evidence; no sufficiency policy across tools) is specified as a
front in §17 / ADR-0016, with its own audit and metrics.

## 7. Final architecture: modules and submodules

The six-module map stands. Project/Change and Repository Activity are **categories with
submodules** behind existing ports — internal organisation, not new tools (§5).

**7.1 Code Intelligence (CIE), module 1.** Structural Index — *exists* (symbols/statements/
imports/exports, 41 languages tiered). Relationship Index — *exists, coverage varies* (callers/
callees/importers/flow/impact/tests per resolver, honest terminal outcomes). Impact Analysis —
*exists*. Lexical Index (fielded BM25) — *proposed, P2 prototype*: identifier/code tokens + prose
fields, code-aware tokenisation, FTS5 only if §8 gates pass. Comment/Documentation Index —
*proposed, P2*: doc-comments associated to the following declaration, inline comments to the
enclosing symbol, file headers unattached, inline tags (TODO/FIXME-class) as labelled items,
never code facts; indexed broadly, retrieved selectively (§8.2).

**7.2 Project Context (category), module 4a.** Documentation Index — *partial*: on-demand
extraction exists (Markdown/JSON/YAML/TOML, gated); persistent searchable index proposed (P3)
covering Markdown/MDX, reStructuredText, AsciiDoc as heading/paragraph/table/code-block units with
hashes + dedupe. ADR Index — *partial*: ADRs discoverable as documents; dedicated decision/status
units proposed (P3), status-labelled, never upgraded to code fact. Rules Resolver — *partial →
proposed*: bounded discovery exists (slice 2); deterministic precedence (nearest scope wins,
explicit tie-breaks) applied before ranking — rules constrain, they are not BM25 candidates.
Ecosystem Detector — *exists* (manifest/lockfile/command detection, named incomplete limits).
Command Catalog — *partial* (per-manifest build/test/lint detection exists; retrievable catalog
is P3). Configuration Index — *partial* (on-demand extraction exists; indexed key retrieval P3;
configurable exclusions preserved: ignored/dot/sensitive, no symlink descent).

**7.3 Change Context (category), module 4b.** Workspace State — *exists* (identity, HEAD/status
fingerprint, session cache). Change Snapshot — *partial* (changed files prompt-delivered textually;
structured staged/unstaged/untracked snapshot proposed P4). Structural Diff — *library-only →
proposed P4*: reuses CIE facts (added/removed/modified symbols, dependency/test candidates);
**structural ≠ semantic** — moves/renames labelled structural, behaviour equivalence never claimed;
Git textual diff remains authoritative. Change Impact — *partial* (symbol impact exists; joining to
a snapshot is P4). Comparison Engine — *library-only* (ref-vs-ref/worktree, bounded, proposed
P4/P5).

**7.4 Repository Activity (proposed, optional, local-first).** Candidate submodule of module 4,
promoted only on P5 evidence — not a seventh module today. Commit Index — *parsers exist, index
proposed (P5a)*: subject/body/trailers, touched paths, changed symbols where cheap at HEAD;
blame/co-change from existing parsers; temporal symbol index deferred until a stratum demands it.
Issue/PR Index — *absent; optional adapter proposed (P5b)*: structured host adapter only (existing
host CLI/API structured output), never mandatory/scraped; guards: pre-task cutoff (post-base items
are contamination, §12), state/trust labelled (open ≠ approved), freshness named, adapter failure =
`unavailable`, never fabricated items. Relationships — explicit (refs stated in messages/trailers)
vs inferred (co-change) kept as separate labelled kinds. Degradation: low-history/shallow repos
abstain (`unknown`/`partial` with reason), mirroring CIE tier honesty.

**7.5 Shared Context Retrieval, module 5.** Existing pipeline, extended in place — no second
ranking stack. Order of evidence strength: exact/structural (verified) → fielded lexical (P2) →
structural expansion on named gaps. RRF only across comparable ranks (per-kind pools by rank
position, as shipped); raw scores never cross kinds. Dedupe/filtering/budgets/pagination/
freshness/provenance/abstention as shipped (§2), ledger (slice 5) as accounting. **No embeddings,
dense translation, or reranking by default** — evaluation only on a concrete measured gap (§12).

**7.6 External memory boundary, module 2.** Injected-only, advisory-labelled, read-only (slice 6):
host supplies any client; none injected ⇒ `unavailable`. No writes, no second store, memory never
presented as verified code evidence. Repository-derived context (§7.2–7.4) and memory are separate
provenances; neither writes the other.

## 8. CIE integration: storage, indexing, synchronisation

**8.1 Lexical/comment indexes: measure in memory first, persist only on evidence.** (1) Prototype
over the loaded snapshot in memory; measure quality, index size, build cost offline before any
schema exists. (2) If it wins, extend the **existing** SQLite store with a version bump
(`user_version` 1→2): comment-fact tables (`comments:<grammar>:<tier>` kind beside `blob_facts`)
and FTS5 virtual tables for lexical fields; refuse-newer-never-downgrade, named corrupt/over-large
fallback, parser-version invalidation by key — all carried over. (3) FTS5 gate: verified on
observed runtimes (22.23.x/26.x), **unverified on the declared 22.19 floor** — shipping needs the
floor observed or the floor raised by owner decision; tokeniser choice (incl. CJK) is evaluated in
the prototype. No second index stack: same store, same manifest/revision freshness.

**8.2 Comments: indexed broadly, retrieved selectively.** Per-language conventions (docstring,
doc-comment, inline) where the parser exposes them; textual-partial languages get labelled text
units, never fabricated associations; no LLM classification. Stored associations: doc-comment →
following declaration, inline → enclosing symbol, header → file; items carry `comment`/
`documentation` provenance + tier and never satisfy structural coverage. Comment fields join
ranking only for explanatory/prose intent, comment/tag queries, or symbol+documentation patterns;
code-shaped queries pay no comment noise. Existing sensitive/ignored exclusions apply (§14).

**8.3 Worktrees, concurrency, multi-root.** Shared facts/per-worktree manifests as shipped: a new
worktree's first search = full walk+hash with 0-reparse fact reuse. Optional **prewarm behind a
gate** (clone sibling manifest entries, verify by hash) is a P6 candidate only if cold-first-search
measures as a real failure — not default. No git hooks, daemon, or lease; Git authoritative for
textual diff, structural diff enriches it; HEAD-token + revision + per-ref verification remain the
freshness pipeline and lexical/comment facts inherit the same invalidation keys. Multi-root stays
**one workspace per call** (distinct roots = parallel calls; monorepo = one workspace + `scope`);
revisit only on a measured multi-root stratum.

## 9. Tool contracts

| Surface | Keep | Adjust (gated/evaluated) | Never |
|---|---|---|---|
| `search` | Query-first routing, multi-intent union, reserved groups, Stop/coverage/`total`/`nextOffset`, pinned budgets, byte-identical-off | `limit` max→1000 + units (D3); precedence/`context` wording (D4/D5); bench-only `mode`/`content` (D2/D7) | Mandatory/relation modes; silent truncation; unhonoured parameters |
| `activity_search`/`activity_get` | — not shipped | §5.1 experimental contracts, bench arms only; promotion needs repeated unserved intents | Default-on; mandatory adapter; unbounded patch dumps |
| `explore`/`recall`/`test_evidence`/`rewrite` | Unchanged gated status/semantics | None under this proposal | New defaults without their own gates |
| `read`/`edit`/`bash` | Host-delegation, delivered-block reuse, `workdir` | None | Rewriting host results beyond documented additive forms |

All surfaces: descriptions teach task → needed evidence → exact call; errors named and recoverable
(named limits, denial reasons, `total`/`nextOffset`); incompatible parameters refused by name, never
silently dropped (the shipped `read` batch discipline is the model); a parameter published while
its gate is off must not exist in schema or prompt text (TOOL_CONTRACTS §1.2).

## 10. Hooks, prompting, feedback, interception

Existing hooks reused (`before_agent_start`, `tool_result`, `tool_execution_end`, `session_start`,
compaction); no new hook kinds. All additions **fail-open**: timeout/failure returns the original
result unchanged.

- `before_agent_start`: stable, cache-safe sections only (pinned small search guidance; resolved
  rules, never all-index dumps); never reorder earlier sections mid-session; byte-identical while
  gates off.
- `tool_result`: append-only enrichment in the shipped annotation pattern (original preserved
  verbatim — never replace content or drop structured fields); a bounded structured-search hint on
  timeout/fallback. Worst case is the original result.
- `tool_call`: **no blocking by default.** A narrow *suggestion* guard after repeated shell
  discovery only if §12 shows the pattern persists after P1 (P6). Never block `read`, rewrite
  commands, or force a system prompt.
- `tool_execution_end` / agent-settled points: adoption counters only (search share, redundant
  discovery, fallback causes) feeding §12; local telemetry, no behaviour change.
- `session_start` (fork/resume): re-resolve workspace + freshness keys, drop caches wholesale at
  boundaries as today; never serve pre-fork delivered-block assumptions.
- Code Mode nested calls respect the same `runToolCall`/hook semantics as direct calls (nested
  attribution is a §12 harness requirement, not a bypass). Reuse/sufficiency hooks (delivery
  recording, counters, append-only annotation) follow §17: feasible set vs rejected set there. Issue/PR context injected only on
  explicit reference in task text, never polled. Role priorities (explorer wider, worker narrower,
  verify abstention-preferring) stay intersection-only with host policy; handoff-compiled sections
  stay keyed/verified per slice 7.

## 11. Host, memory, worktree, and concurrency compatibility

- **Optional/additive everywhere:** each capability is a default-off gate or bench-only arm;
  enabling one never changes another surface's shipped behaviour.
- **No duplicate memory:** §7.2–7.4 context and the §7.6 boundary are separate provenances; host
  orchestration, TDD loop, and verification duties stay host-owned — this package supplies context
  and evidence labels only.
- **Worktree identity:** workspace key = canonical root + common-dir identity; handoff keyed by it
  + HEAD/dirty fingerprint; cross-worktree bundles rejected without consulting a retriever,
  same-worktree mismatch re-retrieves (slice 7, unchanged).
- **Concurrency:** SQLite transactions serialise commits; last commit wins; content-addressed facts
  cannot interleave-corrupt; revision moves are the cross-writer signal. No lease/epoch/daemon.
- **No cross-worktree leakage:** per-worktree manifests, scope/realpath guards, and symlink
  withholding (slice 7) apply identically to lexical/comment/activity facts. Configured-command
  execution only in host-trusted workspaces (slice 3), unchanged.
- **Host shell overlay:** beside the host quiet-tools stack the same-name replacement gate declines
  and host tools stay (ADR-0009/0012); guidance/counters here degrade gracefully on decline.

## 12. Evaluation plan (concrete)

**12.1 Arms.** Interface arms, same backend, one variable at a time: **A** native host tools only;
**B** current CIE/`search` defaults; **C** B + optimised presentation/guidance (D4/D5 wording,
duplicate-read elimination); **D** C + optional `mode` exposed (tests D2); **E** split
text+structural vs combined `search` (tests §5); **F** best-of-B–E + adoption policies
(guidance-only → selective hooks, factorial). Context Engine arms, single-factor ablation over the
A–F winner: CIE-only → +lexical/comment (P2) → +Project (P3) → +Change (P4) → +Activity (P5) →
+selective hooks (P6). Existing `S0`/`S`/`CE` arms and the offline `buildContext` arm remain the
regression spine/pre-wiring screen. P0 bench-only harness gaps to close: arm E; cold/warm live
strata; memory/handoff injection seam (G7); activity stub with cutoff guard; ≥1k-file and
multilingual live suites; multi-agent attribution; Code Mode nested attribution; sufficiency
labelling (§12.3); reuse/sufficiency variants (§17.4: prompt-policy arms on the A–F winner,
per-model necessity reporting, duplicate-fetch counters).

**12.2 Tasks/corpora.** Literal/file/symbol location; callers/callees/importers; flow; impact;
architecture Q&A; implementation; debugging; refactor; verification; review; historical ("why/when
did X change"). Strata: ambiguous names, filter-heavy, monorepo, multi-worktree, comment-only and
documentation-only queries (new gold, G1), hidden/fresh tasks whose prompts do not pre-name
intermediate steps (ceiling guard from `unified-search-arch.md`), per-language × tier reported
separately (aggregates never mask a regressed language), polyglot repos, cold/warm. Contamination
guard: activity items created after the task base revision are excluded; any leak = arm failure.

**12.3 Metrics.** Quality: verifier-scored success; recall/precision/F1 by file/block/line vs gold;
abstention correctness; stale-delivery rate. Sufficiency: next-action buckets — moved-on /
explore-again / read-returned (allocation miss) / read-not-returned (recall miss) / shell-grep
fallback (adoption miss). Allocation: bytes cited ÷ returned, residual occupancy, explored-vs-
utilised, duplicate reads/queries. Adoption: search share of discovery (existing `searchAdoption`
record), argument/routing errors, fallback causes, trajectory to first correct evidence. Cost:
turns; input/output/cacheRead/cacheWrite separately (cache-blind comparisons invalid); billed cost;
p50/p95 latency; cold/warm indexing; CPU/RAM/store size. Outcome: pass at fixed budget, rework rate.
Statistics: **n ≥ 3 repetitions/live cell**, paired bootstrap CIs + McNemar, per-language/tier
stratification mandatory, no external number as result or target. Live runs need an explicit
owner-approved cap (attempts + USD); the prepared run (12 / $0.25) has not executed (G9).

**12.4 Acceptance criteria — all must hold to promote any default:** (1) no quality/recall/coverage
regression in any named stratum vs arm B; (2) improvement measured in the strata claimed, not
aggregate-only; (3) adoption gain real without forcing (tool-hiding arms reported separately,
never used to claim guidance gains); (4) cost/latency within pre-registered thresholds, cache
effects reported; (5) safety: fail-open preservation, no scope/trust widening, contamination
leaks = 0; (6) ships off, byte-identical-off re-verified by contract tests.

## 13. Benchmarks and results summary

- **Offline frozen baseline** (`context-buildcontext-baseline.md`, slice 0): n=38 (33 gold, 5
  abstention); P/R/F1 micro 0.146/0.714/0.243, macro 0.274/0.788/0.379; utilisation proxy 0.711;
  abstention 5/5; ≈970 est. tokens/case; 0 duplicated/stale. Limits: benchmark lexical provider,
  not production CIE; no live adoption/cost; most per-language strata honestly `unmeasured`.
- **Live architecture suite** (`unified-search-arch.md`): A 24/24 vs S 23/24 (ordering failure),
  p = 1, CIs cross zero; `search` 4 calls in 3/24 S cells vs 172 `bash`. Limits: ceiling-saturated
  tasks, one model; earlier explicit-mode gains did not replicate under product defaults.
- **Prepared live Context Engine run** (`context-live-plan.md`): `S0`/`S`/`CE` dry-run exit 0,
  adoption record defined — **not run**; blockers: owner cap, baseline checkout, missing
  memory/handoff seams. One repetition would be a screening read, not a verdict.
- **Slices 0–7:** implemented behind default-off gates with unit/integration evidence (README,
  plan §11); gates unmeasured live, memory/handoff unmeasurable until P0.
- **New offline work needed (P0/P2):** comment/doc gold corpus; fielded-lexical arm with per-field
  ablation; docs/config routing-error corpus (D7); cold/warm strata on ≥1k-file corpora;
  sufficiency-bucket labelling in the agent harness.

## 14. Risks, limitations, trade-offs

| Risk | Mitigation / honest limit |
|---|---|
| Comment index size/noise; comments may carry secrets, stale TODOs, sensitive docs | Selective retrieval only; existing sensitive/ignored exclusions; `comment` provenance never satisfies coverage; size measured in P2 prototype before persistence |
| BM25 field weighting overfits one language/corpus | Per-language strata; weights frozen per arm; aggregate-only wins rejected (§12.4) |
| FTS5 unavailable on the Node floor; schema migration defects | Floor observed or floor raised (owner) before shipping; refuse-newer kept; in-memory fallback retained |
| Activity cost, contamination, trust (open proposal read as decision), sparse history | Local commits first; cutoff guard, leak = fail; explicit-vs-inferred provenance; abstain on low history |
| Host-adapter rate limits / credential coupling | Structured adapter only; failure = `unavailable`; never mandatory, never scraped |
| Adoption bottleneck persists regardless of index quality | P1 measures adoption before P2–P5 spend; forced-adoption cannot promote defaults (§12.4.3) |
| Prewarm I/O and scope creep | Gate + measurement first; hash verification unchanged; not default |
| Per-item efficiency shaping raises per-result bytes | Allocation metrics (§12.3) decide keep/trim; byte caps already pinned |
| Saturated tasks hide gains (test ceiling) | Hidden/fresh non-step-naming tasks; saturated cells reported separately |
| Prompt/cache regressions from new sections | Stable-prefix discipline; byte-identical-off; caps tested |
| External numbers misread as local results | No external number is a target; only repo evidence cited here |

Accepted trade-offs: one workspace per call; comments indexed broadly but surfaced selectively;
activity last (evidence over surface).

## 15. Incremental plan (P0–P7)

No big-bang: deliverable → eval gate → default decision, one phase at a time. Failing a gate stops
or rolls back to the previous surface; gates stay off, behaviour byte-identical.

| Phase | Deliverable | Gate | Stop / rollback |
|---|---|---|---|
| P0 Freeze & harness | Freeze arm-B baselines; D3/D4 contract tests; comment/doc gold; bench arms C/D/E + injection seam + sufficiency labelling | Reproduces §13 numbers; dry-runs clean | Cannot reproduce → fix harness only |
| P1 Search contract & adoption | `limit`→1000 + units; precedence/`context` wording; duplicate-read elimination; arms C/D live under approved cap | Adoption/sufficiency improve; no stratum regression | No movement → wording reverts; hooks decision deferred to data |
| P1b Reuse & sufficiency (prompt + instrumentation) | Candidate awareness clause (§17.3) as bench arms only; delivery/reuse counters; sufficiency labelling; `session_tree` registry-clearing fix scoped with the evidence-registry design (§17.2) | Duplicate-fetch ↓ with necessary-call rate held, per model; no stratum regression; cache-split reporting | Prompt clause suppresses necessary calls or moves nothing → clause dropped, counters retained; no default changes |
| P2 Lexical + comment prototype | In-memory fielded BM25 + comment index; term budget raised inside arm only; per-field ablation | Comment/NL strata ↑ at bounded size/latency; code-shaped strata unchanged | Loses/bloats → discard (no schema was touched) |
| P3 Project Context | Docs/ADR/Config index + Rules Resolver; `search` reach test (D7) | Docs/config strata ↑; precedence correct; stale-rate named | Unsafe → keep slice-2 prompt delivery only |
| P4 Change Context | Structural diff + change-impact delivery; comparison views | Review/refactor strata ↑; textual/structural disagreement labelled correctly | Label discipline fails → stays library-only |
| P5 Repository Activity | Commit index → optional issue/PR adapter → experimental `activity_*` arms vs `search`+`bash` | Repeated unserved intents; leaks = 0; cost in cap | No unserved intent → no tools ship; index internal or dropped |
| P6 Selective hooks & prewarm | Fail-open enrichment/counters; `tool_call` suggestion only on persistent-discovery evidence; optional prewarm gate | Adoption ↑, no quality/cache regression, originals preserved | Any original alteration → hooks removed, guidance-only retained |
| P7 Productionise winners | Promote passed variants one at a time, contract tests + ADR each | §12.4 re-verified on promotion commit | Regression → gate back off, surface returns to arm B |

Sequencing: P2–P5 follow evidence maturity, not enthusiasm. P1 first because the only measured
live failure is adoption (G8) — building indexes before proving anyone calls the tool repeats
§6.1 at higher cost.

## 16. Open questions, owner decisions, explicit do-not-do list

**Owner decisions needed:** (1) approve the prepared `S0`/`S`/`CE` live run (12 attempts, $0.25)
and a ≥3-repetition confirmation budget on its screening read? (2) Node floor: observe 22.19 for
FTS5, or raise the floor (§8.1)? (3) Bench-only exposure of `mode` (D2) and `content` (D7)?
(4) Activity adapter (P5b) in scope at all, under what trust/credential rules — or local commits
only? (5) Which task kinds/roles earn planner narrowing first (P0/P1 data)? (6) Explicit-delta
delivery acceptable under no-silent-omission, and what marker/handle shape? (7) Token ledger
telemetry-only forever, or a future hard session budget? (8) Per-language parity order for P2
tokenisation/comment conventions, judged by P0 strata. (9) Reuse/sufficiency (§17): candidate
clause wording/placement inside the pinned prompt budget, and per-model promotion ownership.

**Explicit do-not-do list:**

- No new public tool by default — no shipped `activity_search`/`activity_get`, no context-bundle
  tool, no split search tools — without §5/§12 evidence.
- No new dependency, storage system, or index stack; extend the existing store or stay in-memory.
- No embeddings/dense retrieval, reranking, or LLM classification by default; evaluation only on a
  named measured gap with single-factor ablation.
- No duplicate persistent memory; the external injected-only boundary is the only cross-session memory.
- No shell replacement, command rewriting, blocking guards, or forced prompts by default.
- No git hooks, daemon, lease, or in-process worktree management.
- No mandatory external/host adapter for any context kind; absence = named `unavailable`.
- No silent omission, truncation, parameter dropping, or tier/provenance upgrading.
- No treating research-dossier or vendor numbers as local results or targets.
- No redesign of the six-module architecture, CIE store, or freshness pipeline — wire, measure,
  then extend.

**Additions beyond reuse:** none in code under this document. Future additions are limited to the
gated phases above — contract clarifications (D3–D5), an in-memory-then-maybe-persistent
lexical/comment index in the existing store (P2), project/change delivery over existing parsers
and CIE facts (P3–P4), a local commit index with optional structured adapter (P5), and fail-open
counters/enrichment (P6) — each justified by its §12.4 gate before any default changes.
The reuse/sufficiency additions (P1b, then evidence registry/dedup after measurement) are
specified in §17 below; nothing there ships by default.

## 17. Context Reuse & Sufficiency front

Decision record: [ADR-0016](adrs/0016-context-reuse-and-sufficiency.md) (proposed). Evidence
base, sources, and numbers live in the local research dossier
(`docs/research/CONTEXT_REUSE_SUFFICIENCY_RESEARCH.md`), referenced by path only per the
header rule. Module placement (ADR-0015): execution-context stores in module 2, render-side
annotation in module 5, verification interaction in module 6; feature-level detail under the
planned `docs/features/context-engine/` documents (other worker). Terms used here (evidence
registry, reuse, sufficiency buckets) are defined in this section and proposed for the
glossary by the docs worker — not edited here.

**Audit summary (HEAD evidence, §1/§6).** Shipped: delivered-block registry and read
snapshots (hash-checked whole-block elision, search→read single-file path only),
visibility registry (bounded ADR-0010 claims, never omits), recall (recover without
re-running), incremental results, CIE manifest/handoff/ledger. Gaps: no cross-tool evidence
registry (four stores, different keys/invalidation); elision covers one narrow path; no
reuse/sufficiency metrics or live arms; prompt policy is one reuse sentence with no
sufficiency or shell-discovery clause inside the pinned budget; `session_tree` branch
navigation does **not** clear delivered/read/visibility registries (composition clears only
rewrite-plan + probe there) — byte-hash safety holds, visibility claims can be wrong.

### 17.1 Capabilities A–D

- **A Awareness** — constant, cache-stable prompt clause (§17.3), experimental, measured
  per model/role/task with necessary-call rate co-reported.
- **B Evidence tracking** — one session-scoped evidence registry extending the existing
  delivered/read/visibility/recall keys (workspace/session/branch/worktree/revision/range/
  hash); no parallel store, no persistence, dies with the session.
- **C Cross-tool dedup** — conservative deterministic whole-range only, via the shipped
  append-only/hash-verified path during the measured phase; shell/dynamic output is never
  rewritten (guidance + counters only).
- **D Sufficiency/retrieval policy** — deterministic rules over B's claims: reuse when
  complete + byte-current + transcript-observed + stable class; otherwise retrieve
  selectively (missing ranges/delta/re-verify). Required verification still runs; reuse
  never satisfies a verification claim.

### 17.2 Evidence availability / freshness (summary of ADR-0016)

| Source | Reusable when | Invalidated by |
|---|---|---|
| Verified complete file range | Re-hash equal; transcript-observed; branch/session current | File change, compaction, branch navigation, restart |
| Cropped/partial result | Shown sub-range only, same checks | Same; remainder never implied |
| Textual/lexical match | Locator only until re-verified as fact | Same + tier rules |
| Recall-restored output | Carries original keys + freshness class | Original class; not proof of freshness |
| Shell/dynamic output | Same-turn narration only | Possible mutation, time, turn boundary — stale by default |
| Handoff evidence | Same-worktree, revision-matched, re-verified | Worktree/revision mismatch |

`unknown` is first-class and never upgraded. B must close the `session_tree` clearing hole
before any C behaviour ships.

### 17.3 Candidate prompt policy (experimental)

Candidate clause (bench arms only; placement in a stable section or tool descriptions,
inside the pinned prompt budget, byte-identical when its gate is off):

> Tools are optional: answer from evidence already visible in this conversation when it is
> current and sufficient; call a tool only for a specific missing, stale, or unverified
> fact. Prefer one scoped `search` over shell discovery (grep/find/cat chains) for locating
> code; use `bash` to execute, build, test, and inspect dynamic state — not to re-derive
> facts already returned. If a needed fact is already shown in full and unchanged,
> reuse it instead of re-reading or re-searching.

Caveats: constant text only (per-turn-varying sections break prompt-cache prefix stability
and drift); a later host handler can erase injected sections — detect, never fight;
constant clauses trade over-use for under-use in some models (dossier §1), so promotion
needs per-model paired reporting (duplicate-fetch ↓ **and** necessary-call rate held).
Existing one-line reuse guidance in global prompt assets is the starting point, not a
precedent for growth.

### 17.4 Hooks: feasible vs rejected; evaluation additions

Feasible (fail-open, original preserved, counters first): `before_agent_start` stable
section (A); `tool_result` delivery recording into B + append-only annotation (C);
`tool_execution_end`/`turn_end` adoption/reuse counters; `session_compact`/`session_start`/
`session_tree` invalidation of B. Rejected: blocking `tool_call` guards by default
(suggestion-only, P6-evidence-triggered, §10), per-turn dynamic evidence sections,
history rewriting/masking by this package (ADR-0010), hidden-state probes (no host API),
Code Mode nested-call assumptions (verify attribution in P0, §10). Evaluation additions to
§12: prompt-policy variants on the A–F winner (clause on/off × guidance-only vs
counters+annotation), scenarios dominated by duplicate fetch (shown-range re-reads,
shell re-derivation, compaction/branch-navigation invalidation, multi-turn follow-ups with
full prior evidence shown), metrics: duplicate read/search/shell-re-derivation rates,
sufficiency buckets by rule classifier first, counterfactual necessity labels on a gold
subsample, cache-read/write split per arm, per-model reporting (§12.3/§12.4 unchanged).

### 17.5 Phasing additions (into §15)

**P1b** (with P1, before/during P2): prompt + instrumentation only — bench-arm clause,
counters, sufficiency labelling, `session_tree` fix design. **Evidence registry + dedup
(P2b candidate):** after P1b measurement, B then C inside modules 2/5 behind gates.
**Activity (P5)** stays last; reuse counters are part of its unserved-intent evidence, not
a shortcut around it. Stop/rollback per §15 table row P1b; no default changes in P1b.

## Implementation status (2026-12-24)

Append-only status record at `c596bb3` on branch `feat/context-reuse-and-indexes`.
The proposal above is unchanged; this section maps its phases to what actually
landed. Every item below shipped behind a default-off, tighten-only gate (or,
for P1's contract fix, unconditionally as a published correction) with
gate-off behaviour byte-identical, and none was promoted by measurement —
live evaluation remains blocked/pending, so no phase below may be read as a
measured win.

| Phase | Landed | Gate / surface | Still missing |
|---|---|---|---|
| P1 Search contract | `limit` maximum 500 → 1000 with per-route units published; `workdir` → `scope` → `include`/`exclude` precedence and both `context` roles published (commit `7b28bf5`; `contracts/TOOL_CONTRACTS.md` §2 `search`, [ADR-0017](adrs/0017-search-contract-and-evaluation-surface.md)) | Unconditional contract correction; `mode`/`content` selectors remain bench-only/unimplemented | Live adoption arms (C/D) under an approved cap |
| P1b Reuse & sufficiency (+ P2b registry) | Session evidence registry (≤512 entries, freshness classes), conservative hash-verified cross-tool whole-block `read` reuse, constant sufficiency prompt clause, deterministic sufficiency feedback, `session_tree` registry clearing (commits `006fa60`, `c596bb3`; [ADR-0016](adrs/0016-context-reuse-and-sufficiency.md)) | `features.contextReuse` (off; shipped search→read reuse unchanged while off) | Per-model over-use vs necessary-call measurement before any promotion/wider omission; sufficiency counters are implemented, live arms are not run |
| P2 Lexical + comment prototype | Tier-honest comment index and in-memory fielded lexical index over name/signature/path/docs/comments/code, consulted for explanatory queries only (commit `28bbe23`; [ADR-0018](adrs/0018-comment-and-fielded-lexical-index.md)); comment-fact persistence in the existing `blob_facts` store landed separately (commit `2b6ed4e`, see below) | `features.fieldedLexical` (off) → CIE provider `fieldedLexical` option (explanatory search branch / `searchLexical` seam) | Full-text/FTS persistence (still no schema bump and no FTS table; comment facts ride existing `blob_facts`), Node-floor gate, per-language strata measurement |
| P3 Project Context | Project documentation index searched with the turn's task text (no fabricated query), deterministic nearest-scope-first Rules Resolver, delivered in prompt additions (commit `a86e594`, wired `c596bb3`) | `features.projectContext` (off) | `search` reach test (D7) and docs/config strata measurement |
| P4 Change Context | Structural change-context APIs over the git-authoritative textual diff (structural-vs-textual labelled, textual fallback where facts/tier do not support symbols); prompt delivery wires it as textual-fallback only via `renderProjectAndChangeAdditions` (no CIE facts built per prompt turn) | `features.projectContext` (off) | Prompt-turn structural delivery with facts; review/refactor strata measurement |
| P5 Repository Activity | Local commit index, optional host-injected structured issue/PR adapter seam with pre-task cutoff, service, and experimental `activity_search`/`activity_get` tools registered at `session_start` only gate-on (commits `ca8dc0f`, `c596bb3`; [ADR-0019](adrs/0019-repository-activity-and-project-change-context.md)) | `features.repositoryActivity` (off); `RegisterOptions.activityStructuredProvider` / `activityCutoff` | Repeated-unserved-intent evidence, leaks = 0 in live arms, cost in cap — tools stay experimental/unpromoted |
| P8 Test / verification / semantic fronts | Test Intelligence model + retrieval adapter (roles/frameworks/relations/impact as static labelled metadata, commit `f5d4e9b`; [ADR-0020](adrs/0020-test-intelligence.md)); Verification Context record model, Bash-result normalization, conservative freshness/coverage and bounded session store (commit `8387890`; [ADR-0021](adrs/0021-verification-context.md)); Semantic Intelligence contract/resolution/flow analysis over CIE fact adapters plus provider registry seam (commit `4e95439`; [ADR-0022](adrs/0022-semantic-intelligence.md)); T4 composition wiring (provider-seam flags in `lib/pi/index.ts`, bash-result observer capture, provider-detail-only annotations) | `features.testIntelligence` / `features.verificationContext` / `features.semanticIntelligence` (all off, tighten-only, no new tool) | Live CF-arm measurement (label accuracy, capture/freshness rates, hint usefulness, token cost) before any promotion; facts-fed test model, injected semantic providers and model-facing verification consumers remain seams |

P0 (harness/baselines), P6 (selective hooks/prewarm) and P7 (productionise
winners) gained no new shipped surface in this branch. Remaining evaluation
gaps (unchanged by implementation): the prepared live arms have not run under
an approved budget; memory/handoff injection in the live runner and the
CIE-facts-per-prompt-turn harness gap are still open; and no result here
supports a default change, a tier upgrade, or an efficiency claim.

**Comment-fact persistence (landed, commit `2b6ed4e`).** Behind
`features.fieldedLexical`, comment/documentation facts now persist in the
existing content-addressed `blob_facts` store — parser `cie-comments`,
version `v1`, kind `comments:<language>:<lexer|textual-partial>` — validated
against language, byte/UTF-16 length and declarations key and restored
onto the current path, so warm builds reuse them without re-extraction
across sessions/worktrees; corrupt, wrong-language/tier, mismatched or
oversize payloads surface as named `comment-fact-unusable:<path>` /
`comment-fact-not-cached:<path>:<reason>` gaps with honest re-extraction
fallback. The fielded lexical index itself remains in-memory, rebuilt from
persisted comment facts + declarations; there is no schema bump, no
FTS5/full-text table and no embeddings/models, and gate-off performs no
comment-fact lookup or write (byte-identical). This partially fulfils
decision 3 of ADR-0018 (comments persisted without a schema bump); the
full-text virtual table and Node-floor gate remain open.

**Benchmark harness for the promotion screen (prepared, not run; commit
`727549a`).** A
benchmark-only `CF` arm ("Context Engine full") now sits beside `CE` in
`CONTEXT_ENGINE_ARMS`/`CONTEXT_COMPARISON_ARMS`: arm `S`'s surface on HEAD
with `plannerBudgets`, `projectContext`, `staticAnalysis`, `contextReuse`,
`fieldedLexical`, `repositoryActivity`, `testIntelligence`,
`verificationContext` and `semanticIntelligence` on in its isolated layer and
`memoryContext`/`handoffContext` explicitly off (no runner injection seam
for either), plus the experimental `activity_search`/`activity_get` in its
`--tools` allowlist (registered gate-on at `session_start`; no structured
issue/PR provider is injected, so activity is local-history only with no
network). `CF` is workflow-selectable only and in no default/recorded list;
existing arm definitions, layers and default suite plans are unchanged.
Metrics status: activity calls are counted from the transcript in
`toolCallsByName`/`backendCalls` and summed as `activitySearchCalls`/
`activityGetCalls` in the report's per-arm adoption summary, deliberately
outside the search-discovery denominator; turns/tokens/cache/cost,
verified pass, `searchAdoption` and read counts cover the screen
indirectly, while dedicated reuse-counter/sufficiency-bucket metrics
remain unimplemented (no read-reuse marker is invented). The dry-run
screen (`--arms S0,S,CE,CF --suite workflow`, 16 cells) is unit-tested with
a fake host and runs clean without launching anything; a live run still
needs owner approval and cap, model credentials, and a real baseline
checkout at `4f48aec` (`benchmarks/reports/context-live-plan.md`). No
gate is promoted by this preparation.
