---
title: Product Requirements Document — Pi Code Intelligence
owner: jonasotoaguilar
sources:
  - contracts/*.ts
verified: 633b2b7
status: draft
---

# Product Requirements Document — Pi Code Intelligence

| Field | Value |
|---|---|
| Product | Pi Code Intelligence (working name: `pi-code-intelligence`) |
| Document version | 2.3 — document and configuration retrieval amendment |
| Date | 2026-12-08 |
| Status | Proposed, implementation-ready subject to technical spikes |
| Intended consumers | Coding agents, extension developers and maintainers |
| Related documents | [Technical spec](docs/TECHNICAL_SPEC.md), [Tool contracts](contracts/TOOL_CONTRACTS.md), [Plan](docs/IMPLEMENTATION_PLAN.md), [Benchmarks](docs/BENCHMARKS.md) |

## 1. Executive summary

Build a native extension that turns Pi's agent-computer interface (ACI) into a code-aware, context-aware and model-compatible development environment. Improve how agents select tools, obtain evidence and consume results. The product is not a wrapper that simply exposes CodeGraph tools or a prompt that forces their adoption. It is an independent intelligence and optimization layer that initially uses CodeGraph for structural analysis, ripgrep for exact textual retrieval, Git for revisions/history and the filesystem for authoritative source.

The extension should save expensive model round trips, unnecessary exploration and repeated tool output while preserving correctness. It must benefit agents that continue to use familiar Bash, Grep and Read calls, not just agents that select a new exploration tool. It should serve economical coding subagents as well as capable orchestrators and independent verification agents.

The intended default is a compact and predictable interface, with deterministic behind-the-scenes composition, optional role/model guidance, isolated worktrees and measurable optimization. More graph use, less text, and faster local search are proxies, not product outcomes. Optimize cost and latency per correctly completed task, subject to quality and integrity gates.

## 2. Problem and users

Coding agents frequently issue repeated shell searches, directory listings, reads, Git queries and verification commands. In practice:

- A graph backend may already be indexed and available, yet tools learned during model training dominate behavior.
- Search results can require follow-up reads, structural information may be missed, and repeated full results increase context.
- Agents delegated the same codebase often rediscover the same locations.
- New worktrees can incur redundant indexing and stale or cross-checkout data risks.
- General-purpose shell output is verbose and optimized for people, not model consumption.
- A prompt that works for a frontier model may fail for an economical model.

**Primary persona:** a developer using Pi with external orchestrators, economical coding workers (DeepSeek V4.1 Flash is the initial target), parallel worktrees and explorers/verifiers. Gentle Shell is the developer's current environment; it is neither a required dependency nor a constraint that prevents replacing inferior tools.

**Secondary personas:** users of unmodified Pi, alternative delegation frameworks, local models, and maintainers seeking reproducible ACI evaluations.

### Jobs to be done

- As an orchestrator, locate implementation boundaries and delegate scoped work without loading every implementation.
- As an explorer, follow flows, definitions, callers, configuration strings and test relationships with fewer manual searches.
- As a worker, receive enough current source and examples to implement quickly, then see actionable test failures rather than pages of terminal noise.
- As a verifier, independently inspect actual before/after changes, consumers and test evidence, with no hidden failures or inherited conclusions.
- As a developer, create and remove worktrees without manually indexing them, configure optional agent/model profiles, inspect compatibility, and recover any omitted output.
- As a maintainer, quantify whether each optimization improves a real task and disable changes that worsen quality or cost.

## 3. Goals, non-goals and decisions

### Goals

G1. Reduce avoidable model turns, redundant retrieval and unnecessary input/output/reasoning tokens.
G2. Increase retrieval relevance, correctness and next-action sufficiency for implementation and verification.
G3. Provide agent-friendly but recoverable tool results and explicit unchanged/changed semantics.
G4. Support independent worktrees, concurrent Pi sessions and child processes automatically.
G5. Support Pi natively, preserve existing permissions and cooperate with other extensions or deliberately replace their tools.
G6. Remain model/provider independent and test model differences rather than assuming capability based on size.
G7. Establish a reproducible feedback loop for tool descriptions, schemas, outputs, prompts and providers.

### Non-goals

- A new agent/orchestrator, task manager, general memory system, automatic reviewer or selective test runner. Integration with such projects may be considered later; do not make them dependencies.
- A second agent-facing tool for documentation or configuration (`search_docs`, `explore_docs`, `read_config`), a parallel retrieval system or a second evidence registry; `explore`, `read` and `grep` are extended instead (E-12..E-15).
- Autonomous memory or decision capture, architectural enforcement, automatic documentation or ADR generation, and a general parser framework for formats that no requirement reaches.
- A fork of Pi, forced CodeGraph usage, blocking familiar tools solely to increase graph adoption, or mandatory Codemode.
- Building a multilang graph engine, Rust daemon, vector database or neural compressor before evidence warrants it. Embeddings and a persistent documentation index stay experimental alternatives, never a mandatory baseline (E-11).
- An external documentation crawler, remote fetching of documentation or links, execution or evaluation of MDX, JavaScript or configuration files, and treating repository prose as authoritative instructions.
- Rewriting the existing compaction algorithm or aggressively pruning previous messages by default.
- Silently skipping tests/builds, changing shell semantics, treating static impact as proof of behavior, or reducing exact-source fidelity.
- An exhaustive adapter catalogue for every CLI in the initial release.

### Architecture decisions

| ID | Decision |
|---|---|
| [ADR-0001](docs/adrs/0001-typescript-modular-extension.md) | TypeScript extension and host-independent TypeScript core first. All first-party implementation, tests and runners are TypeScript; any future language change is outside this scope and requires explicit approval. |
| ADR-002 | CodeGraph initially, provider interface with bounded capability discovery; no required alternate graph engine. |
| ADR-003 | Use hooks for safe augmentation, explicit registration/replacement for new schemas or execution control. |
| ADR-004 | Deterministic runtime with no extra model calls. |
| ADR-005 | Local SQLite and bounded blob storage, independent of CodeGraph's DB. |
| ADR-006 | Quality-preserving, recoverable output; do not equate compression with savings. |
| ADR-007 | Prompt-optional and permission-preserving. |
| ADR-008 | Benchmark-gated defaults. |

## 4. Release policy

Priority **P0** is the core usable release; **P1** is the full planned product after the core passes its gates; **EXP** is an experiment that must not become default without comparative evidence. P1 features remain in scope, not discarded.

- Documentation and configuration retrieval (E-12..E-15, A-01..A-03 extensions, B-07) is a bounded **P1** capability: during P0 only its compatible interfaces are prepared, its implementation follows the core gate decision (plan §12), and it stays disabled by default until B-07 reports a result.
- A persistent documentation index and any semantic retrieval remain **EXP**.
- Implement vertical slices rather than all capabilities at once. The technical plan may subdivide P0.
- A feature can be implemented and still disabled by default.
- All values, formats and targets marked proposed are initial design settings, not demonstrated outcomes.

## 5. Functional requirements

### A. Agent interface

| ID | Priority | Requirement and acceptance |
|---|---|---|
| A-01 | P0 | Register `explore` as the single primary structural discovery tool. A minimal query locates actual implementations/relations and precise references in one call; expose missing/ambiguous evidence. No public index-admin tools. **P1 extension (E-12/E-13):** the same tool gains the optional `content` selector with the values `auto`, `code`, `docs`, `config` and `all`. Explicit selection outranks automatic routing; an omitted selector behaves as `code` until B-07 reports, and existing `{query, scope?}` calls stay valid; while the capability is disabled the parameter is absent from the schema and the description is unchanged. |
| A-02 | P0 | Upgrade `read` with optional symbol, outline and batch targets, while retaining original path/range, image/binary, truncation and error behavior. Explicit exact reads return exact current bytes/lines or a clear native-style error. **P1 extension (E-12):** in the same owned registration, a `section` selector for Markdown and a `key` selector for JSON/YAML/TOML return exact current bytes of the selected unit, with an unambiguous path syntax (RFC 6901 JSON Pointer for structured data), duplicate-heading disambiguation and a corrective error for ambiguous combinations. Replacement mode only: in augmented mode the answer is a precise location for an ordinary read, never an implied parameter. |
| A-03 | P0 | Upgrade `grep` with optional structural context, grouping and batch queries. Preserve original regex/literal semantics, scope, ignore settings and result limits; ranking may reorder only an explicit enhanced view. Exhaustiveness must not silently change. **P1 extension (E-12):** an explicit enhanced view may annotate documentation matches with heading ancestry and configuration matches with verified key paths; annotation never hides a match, never replaces native semantics and is absent when unsupported. |
| A-04 | P0 | Classify Bash operations, optimize supported results and augment relevant searches or failures. Preserve execution count, shell semantics, working directory, authorization, cancellation, timeout, streaming and exit status. Support pipelines, conditional lists, independent multi-command batches and mixed scripts without splitting or rewriting execution. Preserve aggregate shell status separately from attributable report status; unknown subcommand outcomes remain unknown. Prefer native full-output capture, use a validated wrapper only if necessary; ambiguous scripts pass through. See [Shell specification](docs/SHELL_EXECUTION.md). |
| A-05 | P0 | Preserve `edit`/`write` contracts; invalidate affected references and graph state after actual writes. Detect stale/conflicting edits where supported without suppressing host checks. Alternative editing formats are EXP. |
| A-06 | P0 | Retain `find`/`ls`, improve metadata/output only without changing search semantics. Deferred exposure is EXP and must not lead to inaccessible tools or Bash fallback prompts. |
| A-07 | P0 | Retain host Codemode; support direct and programmatic calls with equivalent permissions and truthful structured output. Do not make it compulsory. |
| A-08 | P0 | Add `recall` for bounded retrieval of stored tool outputs, including omitted details, without re-executing. Explicitly report unavailable/expired/partial data. |
| A-09 | P0 | Support additive, augmented and explicit replacement modes, with per-tool ownership. Detect and report incompatible registration before starting replacement; never rely on order or silently disable another plugin. |
| A-10 | P0 | Optimize names, descriptions, parameter schemas, errors and output formats; keep tool identities stable. Use simple JSON Schema and actionable errors. Validate against economical and frontier models. |
| A-11 | P0 | Preserve native/host permissions, including child-role allowlists, for all visible and hidden backend calls. Unknown authorization must not be treated as permission. |

### B. Adaptive evidence

| ID | Priority | Requirement and acceptance |
|---|---|---|
| E-01 | P0 | Introduce a structural provider contract supporting discovery, lookup, relations, impact, status and sync when available. Integrate CodeGraph via one validated transport. If unavailable, degrade honestly to text/filesystem; do not invent graph edges. |
| E-02 | P0 | Hybrid retrieval selects graph, textual, Git or exact source operations based on scope/intent/capabilities/freshness. Preserve literal strings, regex and configuration queries; no universal graph-first mandate. **P1 extension (E-13):** the selection also covers resource kinds (code, documentation, configuration) through four ordered steps — explicit selection, deterministic resource analysis, bounded evidence-based selection for ambiguous queries, and adaptive expansion only on observable signals. Provider raw scores are never compared across providers without fusion; each content kind keeps a separate candidate pool until composition. |
| E-03 | P0 | Rank and shape evidence by match quality, task, scope, relation type and confidence. Preserve production vs test distinctions. Budget outputs and return unresolved/truncated/partial indicators. **P1 extension (E-14):** reserved slots per content kind, so a long README cannot displace an implementation and a code-heavy repository cannot displace a direct documentation answer; every excerpt carries provenance, coverage and extraction state. |
| E-04 | P0 | Bounded adaptive expansion: resolve obvious gaps within one call; stop on time/token/candidate limits; no hidden model calls. Provide evidence or an explicit abstention. |
| E-05 | P0 | Auto-augment existing tools selectively, including grep/read and recognizable Bash search commands. Retain original results and distinguish additional evidence. Avoid redundant enrichment and recursive hook loops. **P1 extension (E-12):** enrichment may annotate document and configuration matches (heading ancestry, verified key paths) and may add a short related constraint from documentation; it never removes a match, never rewrites the script, and reuses the existing conservative command classification instead of adding shell interception. |
| E-06 | P0 | Scoped prefetch for initial tasks using supplied paths/symbols/role/baseline/criteria; no prefetch on trivial or sufficiently contextual tasks. Keep evidence out of stable system prompt. Role profiles influence retrieval independent of prompt settings. |
| E-07 | P0 | Failure-aware retrieval parses supported compiler/test/linter diagnostics and attaches relevant current source or references; prioritize new/changed failures. Never alter error status or automatically run additional checks. |
| E-08 | P1 | Change-aware retrieval maps Git changes including staged, unstaged, untracked and removed/renamed code to before/after symbols, contracts, impact and relevant tests. Distinguish static potential impact from actual test coverage. |
| E-09 | P1 | Architecture intelligence: compact repo map, scoped module guidance, framework/manifests signals and examples of existing patterns. Label explicit decisions vs inferred architecture. |
| E-10 | P1 | Pattern registry for approved/declarative reuse references with source validation and provenance. Historical co-change is a ranking hint, not a structural dependency. Diff guard may emit bounded evidence, not an automatic correctness judgment. |
| E-11 | EXP | Optional LSP precision escalation, ranked or indexed textual retrieval, alternative providers/semantic search; adopt only if measurable improvements justify complexity. A persistent documentation index (SQLite FTS5 with BM25 over the existing local store, one per checkout, never shared across worktrees) is the concrete candidate: it is added only if profiling shows a material discovery or quality gap, its FTS5 availability is verified in the actual runtime first, and it stays disabled until B-07 compares it with on-demand extraction. |
| E-12 | P1 | Retrieve documentation and technical configuration alongside code through one internal knowledge provider, not a new tool or engine: bounded discovery, exact source spans and on-demand TypeScript parsers for Markdown (ATX and Setext headings, fences, frontmatter, CRLF, duplicate headings), JSON, YAML and TOML properties, with an exact-line text fallback for other eligible text files. Classification is by content, not extension only, and unknown or mixed resources stay labelled unknown or mixed. **Acceptance:** a documentation-only and a configuration-only repository return correct evidence with the structural provider unavailable; every returned span matches current bytes or is reported stale; an unsupported or invalid format returns bounded exact text or an explicit partial state, never fabricated structure. |
| E-13 | P1 | Routing is deterministic and four-step: explicit selection wins; deterministic analysis of identifiers, paths, extensions, file names, configuration property names and document references; bounded preliminary searches choose providers by the candidates they return when the query is still ambiguous; adaptive expansion only on observable signals. It does not assume deterministic semantic understanding of natural language, does not depend on English keywords and adds no model call for classification. **Acceptance:** mixed-language queries (including non-Latin scripts) retrieve the same evidence as the equivalent English query when the identifiers, paths or keys are unchanged; a structural-only fixture queries no document provider and attaches no documentation; a documentation-only fixture bypasses the graph; an ambiguous query records its ambiguity and its preliminary-search evidence instead of guessing. |
| E-14 | P1 | Include non-code evidence selectively: never attach documentation indiscriminately to code queries; prioritize documentation when it adds contracts, constraints or requirements not sufficiently represented in the retrieved code; avoid repeating evidence that is current and available in the agent context only when that visibility is actually established, otherwise deliver it again; never rewrite delivered history or invalidate the prompt cache to save tokens; report code-versus-documentation conflicts as evidence and never resolve them. **Acceptance:** a code-only query returns no documentary appendix; a contradictory documentation and code pair is surfaced with both locations and no resolution claim; after compaction or unknown visibility the evidence is delivered again rather than omitted. |
| E-15 | P1 | Non-code resource safety: scope never grants permission; canonical path resolution and traversal/symlink guards apply; ignored, generated, vendored, binary, oversized and sensitive files are excluded by default under the existing policy; no remote fetch and no execution or evaluation of MDX, JavaScript or configuration; parser time, size, nesting and alias expansion are bounded; unsafe YAML tags and duplicate keys are rejected or reported instead of resolved silently; secrets are not surfaced automatically. **Acceptance:** traversal, symlink escape, oversized, binary, unsafe-tag, alias-bomb, duplicate-key and secret fixtures are denied or degraded with a stated reason, no network access is attempted, and no configuration file is executed. |

### C. Output and context

| ID | Priority | Requirement and acceptance |
|---|---|---|
| O-01 | P0 | Classify outputs by command/content; deterministic adapters normalize Git, search, tests, compiler/build and common logs. Preserve exact code, anchors, diagnostics, status, counts and order-sensitive content. Unknown format falls back. |
| O-02 | P0 | Separate execution outcome, content state, completeness and provenance. Never equate `UNCHANGED` with empty results or success. A failed unchanged test remains failed. |
| O-03 | P0 | Operation fingerprint includes session/worktree, tool, actual cwd, args, scope and comparison adapter. Normalize only supported equivalent operations; unknown commands compare exact signatures conservatively. |
| O-04 | P0 | Store result snapshots and compare by stable semantic keys where safe. Report added/removed/modified/unchanged, totals and baseline ID. Preserve ordering/window changes when relevant. |
| O-05 | P0 | Track actual model-visible context and reconstructibility per session/branch. Fall back to full/self-contained results after compaction, pruning, branch switch or uncertain visibility. Parallel calls cannot assume visibility of siblings. |
| O-06 | P0 | Keep bounded local raw/received/normalized/rendered records; recover captured details via Recall with scope checks. Report original truncation accurately. Never promise a full result that was not captured. |
| O-07 | P0 | Render compact structured text for agents and structured records for programmatic clients. Preserve schema contracts and exact source. Use raw/safe/adaptive policies; aggressive is EXP. |
| O-08 | P0 | Detect repeated operations and count redundant tokens; optional concise factual repetition hint. Never block legitimate repeated checks. |
| O-09 | P1 | Share evidence across processes and agents via validated handoff, with scoped revision identity. Receiving context must actually contain evidence before deduplication. Do not share hidden reasoning or verification conclusions by default. |
| O-10 | EXP | Reuse execution only for proven immutable/read-only operations with complete dependency identity. Never skip tests/builds, mutable Git status, network commands or effects in initial releases. |
| O-11 | P0 | Preserve cache-friendly history: optimize new results, do not rewrite already-delivered history by default. Measure cost including cached/uncached tokens and recovery overhead. |
| O-12 | P0 | Validate all transformations; on parser or optimizer failure, return available original data and correct state. Never fail open authorization. |

### D. Profiles and configuration

| ID | Priority | Requirement and acceptance |
|---|---|---|
| P-01 | P0 | Add optional, short global instructions and role-specific guidance to an existing system prompt without replacing other extensions' sections. When impossible safely, disable the addition and report it. |
| P-02 | P0 | Provide default, orchestrator, explorer, worker and verify profiles; configurable agent-name-to-profile mapping with global/project/session resolution. Custom profiles allowed. Explicit role overrides supported. |
| P-03 | P0 | Keep role execution policies independent from prompt text. Separate task intent (locate/debug/implement/refactor/test/verify) and model interface policy. Unrecognized role defaults safely. |
| P-04 | P0 | Universal model interface first; explicit/concise/custom profiles available, model-specific routing only by configuration or validated evidence. No automatic assumptions about small models. |
| P-05 | P0 | Provide JSON config and Pi command/TUI for feature toggles, roles, models, ownership, backend/index state, prompt inspection and metrics. Session/project/global precedence documented; replacement changes may require restart. |

### E. Workspace and infrastructure

| ID | Priority | Requirement and acceptance |
|---|---|---|
| W-01 | P0 | Identify Git repository/common directory and canonical checkout/worktree; support non-Git directories. Indexes are logically separate per checkout, including dirty/detached branches. |
| W-02 | P0 | Automatic index initialization, status, freshness and bounded sync before structural queries. Handle external edits, rename/delete, branch switch, Git checkout and missing provider. No agent index-management calls. |
| W-03 | P0 | Coordinate concurrent sessions using bounded locks/leases; reuse host/provider services when safe. No stale cross-worktree results; shutdown only owned resources. |
| W-04 | P1 | Safe incremental index seeding from compatible checkout snapshot; verify schema/version/identity and reconcile target changes before use. Full rebuild fallback. |
| W-05 | P1 | Content-addressed immutable cache across permitted worktrees, with per-checkout resolution and privacy boundaries. Garbage collect idle/orphaned resources safely. |
| W-06 | P0 | Local SQLite and bounded storage with migrations, retention, recovery, cancellation, and no external telemetry. Separate CodeGraph storage from intelligence storage. |
| W-07 | P0 | Support real Pi versions through capability checks and documented compatibility; Gentle Shell adapter optional. Child RPC sessions must receive actual extension/tool allowlists or report unavailability. |

### F. Evaluation

| ID | Priority | Requirement and acceptance |
|---|---|---|
| B-01 | P0 | Local metrics for tool/backend counts, durations, output size, token estimates/actual usage, fallbacks, redundancy, result recovery, index resources and task quality. Never imply estimates are provider billing. |
| B-02 | P0 | Technical POC and deterministic unit/integration fixtures for each safety invariant. Record host versions and actual pass/fail. |
| B-03 | P0 | Replay recorded queries and outputs without model calls, pinned to original snapshots where available. No replay of unsafe shell commands. Replay does not prove model behavior. |
| B-04 | P0 | Paired end-to-end comparisons via Pi RPC, separate cold/warm indexes and model families, verify task outputs and compute cost per success. Use ablations and holdout tasks. |
| B-05 | P0 | Agent Interface Diet: evaluate tool selection, schema validity, output comprehension, error recovery, prompt changes and model gap. Defaults change only after quality and cost gates. |
| B-06 | P1 | Multi-agent workload benchmark includes parent and all child costs, critical-path latency, worktree concurrency and verifier independence. |
| B-07 | P1 | Evaluate non-code retrieval before any default promotion: offline fixtures (code-only, docs-only, config-only, mixed, ambiguous, contradictory, long and repetitive, adversarially irrelevant README, parser failure, no-match, worktree mutation and multilingual queries), metrics for retrieval recall@k, span accuracy, required-evidence coverage, routing precision, redundancy, provider calls, latency and total tokens/turns/cost, and a paired live pilot with arms K0 (code-only Explore), K1 (explicit selection, default `code`), K2 (adaptive `auto`) and K3 (always `all`). Predefined thresholds, a separate approved budget and attempt cap, and no paid run without that approval. `auto` becomes the default only if the pilot supports it; the feature stays disabled by default otherwise. |

## 6. Key user journeys / acceptance scenarios

The `S1`–`S10` labels here are local to this section. An ADR that cites `S<n>` points at a section of the specification amendment it was written against, not at a scenario below.

**S1 — Locate & implement.** Given a worktree and a session-refresh task, `explore` returns exact candidate locations, source and relevant contracts/tests. A worker can start from scoped context, read targeted symbols and edit using native semantics. If graph unavailable, text/source fallback is explicit. Covers A-01..05, E-01..06, W-01..03.

**S2 — Repeated Git query.** First `git log --oneline -8` shows eight commits; second fresh execution with identical output reports eight current, zero new; after two commits it reports eight current, two added, six unchanged and two outside the window, preserving order. If baseline compacted, full current result is returned. Covers O-02..06.

**S3 — Failed tests.** An initial run reports 100 tests, 95 passed, five failed. Second unchanged run preserves failure exit and counts. After a fix, report 98 passed/two failed, three resolved, no new failures, and current failing diagnostics. A changed stack trace is new evidence. Tests are executed every time. Covers E-07, O-01..08.

**S4 — Worktree concurrency.** Two branches contain different source at the same relative path; simultaneous workers retrieve only their checkout's symbols and current content. External edit, deletion and checkout changes invalidate results. Killing a child does not corrupt index or stop unrelated daemons. Covers W-01..07.

**S5 — Compatibility.** Vanilla Pi and Gentle Shell with existing quiet-tools and Codemode boot in augmented mode without duplicate registrations. Explicit replacement has a preflight and documented opt-in; unsupported conflict fails with a useful diagnostic. Direct/Codemode calls respect allowlists. Covers A-07..11, P-01..05, W-07.

**S6 — Verification.** A verifier receives actual diff-derived evidence, including removed symbols and relevant previous callers, independently checks current code and tests; no assertion that graph proves correctness. Covers E-08, O-09, P-03.

**S7 — Recall.** A large build result is summarized, referenced and available through `recall`; a scoped query returns the original matching diagnostic without re-running build. If host truncated or retention expired, state exactly what can and cannot be recovered. Covers A-08, O-06..07.

**S8 — Prompt compatibility.** Existing base/agent/project sections remain intact when optional role guidance is enabled. With prompts disabled, all deterministic behavior remains. Unknown agent identity uses generic policy. Covers P-01..04.

**S9 — Compound shell.** A worker batches `npm test; git log --oneline -3; git status --short` into one call. A failing test report remains visible even if the final shell exit is zero. Recognizable reports are compacted independently only if attribution is reliable; otherwise preserve the combined output. No invented child exit codes, splitting or reexecution. Conditional, pipeline, redirection and parallel fixtures must retain native semantics. Covers A-04, O-01..08, O-12 and SH-01..13.

**S10 — Contract beyond code.** A worker asks where the retry policy for an outbound call is *required* to be bounded. Code search returns the loop; documentation search returns the section that fixes the limit; configuration search returns the property that sets it. The answer states which item is code, which is a documented constraint and which is configuration, quotes exact current bytes with paths and line ranges, and names a code-versus-documentation disagreement instead of choosing a winner. A second call with `content:"code"` returns code only, and the description of an enabled selector is the published one. When the capability is disabled, `explore` accepts only `{query, scope?}` and behaves exactly as before. Covers A-01..A-03, E-02, E-03, E-05, E-12..E-15, B-07.

## 7. Quality and success measures

Proposed directional targets on an agreed representative benchmark against Pi baseline: 40% fewer exploration tool calls, 25% fewer model turns, 20% fewer input tokens, 20% lower task latency, 50% fewer redundant result tokens; no material degradation in task success, retrieval correctness or edit integrity. These are stretch hypotheses, not release guarantees.

No utility claim exists yet for documentation or configuration retrieval: the only measured evidence is code retrieval on a synthetic fixture ([Stage A report](benchmarks/reports/stage-a.md)), so every expected benefit of the E-12..E-15 requirements and the A-01..A-03 extensions is a hypothesis until B-07 measures it, and external studies of documentation access are author-reported, never project results.

Hard gates: no permission bypass, no hidden failure/false success, no cross-worktree leakage, no silent loss of exact source, no erroneous execution reuse, and truthful completeness. Use cost per correctly solved task and quality as primary comparative outcomes; track cached/uncached tokens separately. See [Benchmarks](docs/BENCHMARKS.md) for explicit decision rules.

## 8. Constraints and risks

- Pi APIs evolve; validate installed runtime and public contracts. A tool hook cannot arbitrarily replace execution or recover bytes already truncated by the host.
- Structural analysis is incomplete for dynamic dispatch, aliases, generated code, unsupported languages and strings; never mislabel inference as fact.
- Multiple plugins can own the same tool or override prompts; coexistence requires explicit integration mode.
- Compression/deltas can hurt weaker models, cache economics and editing precision; use recoverability and measured defaults.
- Worktree seeding and persistent services are not automatically safe; require compatible consistent snapshots and ownership.
- Local results can contain secrets, untrusted instructions or malicious filters; enforce scope, integrity and retention. Documentation and configuration widen that surface: prose can be outdated, contradictory or adversarially written, configuration can carry credentials, and parsers can be fed malformed or hostile input (unsafe YAML tags, alias bombs, duplicate keys, huge files). Reasonable documentation may also be irrelevant to a code query, and a documentation-first route can crowd out the implementation that actually answers it.
- Routing non-code content without semantic understanding can misclassify an ambiguous query or miss a non-English one; term extraction and question detection are now Unicode-safe and the English tables apply only to whole Latin words, but prose-only non-English queries still have no semantic understanding and must be measured on multilingual fixtures (B-07) rather than assumed fixed.
- Broad feature set risks overengineering. Keep modular boundaries and defer lower-confidence features, not the correctness foundation.

## 9. Open decisions (must resolve through technical spikes)

Each item keeps its original question. The spikes have answered some of them; the item now names the record that answers it, and the rest stay open ([plan §11](docs/IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections) lists what has command evidence).

1. Minimum supported Pi and Node versions and actual API shape; Gentle Shell's bundled version and tool ownership.
2. CodeGraph transport (private persistent MCP versus programmatic API); support for exact structured operations, daemon sharing, cancellation and freshness. **Resolved:** the CLI JSON subcommands, not MCP ([ADR-0005 — CodeGraph transport](docs/adrs/0005-codegraph-transport.md)).
3. Whether native Bash supports full raw output access and exit metadata without a wrapper; if not, implement validated explicit replacement. **Resolved:** `exit_code` is present in the native structured output, so P0 needs no owned wrapper ([ADR-0004 — Bash capture through hooks](docs/adrs/0004-bash-capture.md)).
4. Visibility confirmation when other extensions transform context or provider payload; conservative fallback if not observable.
5. Child identity and permission policy from launchers; adapter event availability and actual propagation to RPC sessions.
6. Safe seeding mechanism or rebuild fallback; no commitment to internal DB schema modification.
7. Supported first-wave language/tool adapters based on baseline traces, and actual model/provider identifiers.
8. Dependency licensing and redistribution, runtime platform targets, final package name. Record choices in ADRs.
9. Which non-code formats the installed CodeGraph version already covers, which parsers are feasible on demand, and whether SQLite FTS5 is available in the actual runtime (SPIKE-07, plan §2). No index is built before that answer. **Resolved:** CodeGraph 1.6.5 covers none of Markdown, JSON, TOML, plain text, MDX, INI or extensionless files; Markdown sections and JSON Pointer spans are feasible, YAML and TOML only partially; FTS5 works unflagged on Node 22.23.4 and 26.8.1 and is unverified on 22.19.0 ([ADR-0011 — Knowledge retrieval feasibility](docs/adrs/0011-knowledge-retrieval-feasibility.md)).
10. Whether a script-agnostic resource extraction (identifiers, paths, extensions, keys) is sufficient for non-English queries, or whether the intent resolver needs a different term model. Validated on multilingual fixtures, not assumed.

## 10. Definition of done

A requirement is complete only when its implementation, unit/integration tests, relevant docs/config, failure behavior and traceability evidence are present. Experimental defaults require comparative evidence. Completion of the project requires P0 and planned P1 delivery or an explicit documented scope change; implementation must not silently remove P1 features. No benchmark number or compatibility claim may be marked verified without an actual recorded run.
