# Product Requirements Document — Pi Code Intelligence

| Field | Value |
|---|---|
| Product | Pi Code Intelligence (working name: `pi-code-intelligence`) |
| Document version | 2.2 — consolidated design and compound shell support |
| Date | 2026-12-07 |
| Status | Proposed, implementation-ready subject to technical spikes |
| Intended consumers | Coding agents, extension developers and maintainers |
| Related documents | [Technical spec](docs/TECHNICAL_SPEC.md), [Tool contracts](contracts/TOOL_CONTRACTS.md), [Plan](docs/IMPLEMENTATION_PLAN.md), [Benchmarks](docs/BENCHMARKS.md) |

## 1. Executive summary

Build a native extension that turns Pi's agent-computer interface (ACI) into a code-aware, context-aware and model-compatible development environment. Improve how agents select tools, obtain evidence and consume results. The product is not a wrapper that simply exposes CodeGraph tools or a prompt that forces their adoption. It is an independent intelligence and optimization layer that initially uses CodeGraph for structural analysis, ripgrep for exact textual retrieval, Git for revisions/history and the filesystem for authoritative source.

The extension should save expensive model round trips, unnecessary exploration and repeated tool output while preserving correctness. It must benefit agents that continue to use familiar Bash, Grep and Read calls, not just agents that select a new exploration tool. It should serve economical coding subagents as well as capable orchestrators and independent verification agents.

The intended default is a compact and predictable interface, with deterministic behind-the-scenes composition, optional role/model guidance, isolated worktrees and measurable optimization. More graph use, less text, and faster local search are proxies, not product outcomes. Optimize cost and latency per correctly completed task, subject to quality and integrity gates.

## 2. Problem and users

Coding agents frequently issue repeated shell searches, directory listings, reads, Git queries and verification commands. A graph backend may already be indexed and available, yet tools learned during model training dominate behavior. Search results can require follow-up reads, structural information may be missed, and repeated full results increase context. Agents delegated the same codebase often rediscover the same locations. New worktrees can incur redundant indexing and stale or cross-checkout data risks. General-purpose shell output is verbose and optimized for people, not model consumption. A prompt that works for a frontier model may fail for an economical model.

Primary persona: a developer using Pi with external orchestrators, economical coding workers (DeepSeek V4.1 Flash is the initial target), parallel worktrees and explorers/verifiers. Gentle Shell is the developer's current environment; it is neither a required dependency nor a constraint that prevents replacing inferior tools. Secondary personas: users of unmodified Pi, alternative delegation frameworks, local models, and maintainers seeking reproducible ACI evaluations.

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
- A fork of Pi, forced CodeGraph usage, blocking familiar tools solely to increase graph adoption, or mandatory Codemode.
- Building a multilang graph engine, Rust daemon, vector database or neural compressor before evidence warrants it.
- Rewriting the existing compaction algorithm or aggressively pruning previous messages by default.
- Silently skipping tests/builds, changing shell semantics, treating static impact as proof of behavior, or reducing exact-source fidelity.
- An exhaustive adapter catalogue for every CLI in the initial release.

### Architecture decisions

ADR-001: TypeScript extension and host-independent TypeScript core first. All first-party implementation, tests and runners are TypeScript; any future language change is outside this scope and requires explicit approval. ADR-002: CodeGraph initially, provider interface with bounded capability discovery; no required alternate graph engine. ADR-003: use hooks for safe augmentation, explicit registration/replacement for new schemas or execution control. ADR-004: deterministic runtime with no extra model calls. ADR-005: local SQLite and bounded blob storage, independent of CodeGraph's DB. ADR-006: quality-preserving, recoverable output; do not equate compression with savings. ADR-007: prompt-optional and permission-preserving. ADR-008: benchmark-gated defaults.

## 4. Release policy

Priority **P0** is the core usable release; **P1** is the full planned product after the core passes its gates; **EXP** is an experiment that must not become default without comparative evidence. P1 features remain in scope, not discarded. Implement vertical slices rather than all capabilities at once. The technical plan may subdivide P0. A feature can be implemented and still disabled by default. All values, formats and targets marked proposed are initial design settings, not demonstrated outcomes.

## 5. Functional requirements

### A. Agent interface

| ID | Priority | Requirement and acceptance |
|---|---|---|
| A-01 | P0 | Register `explore` as the single primary structural discovery tool. A minimal query locates actual implementations/relations and precise references in one call; expose missing/ambiguous evidence. No public index-admin tools. |
| A-02 | P0 | Upgrade `read` with optional symbol, outline and batch targets, while retaining original path/range, image/binary, truncation and error behavior. Explicit exact reads return exact current bytes/lines or a clear native-style error. |
| A-03 | P0 | Upgrade `grep` with optional structural context, grouping and batch queries. Preserve original regex/literal semantics, scope, ignore settings and result limits; ranking may reorder only an explicit enhanced view. Exhaustiveness must not silently change. |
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
| E-02 | P0 | Hybrid retrieval selects graph, textual, Git or exact source operations based on scope/intent/capabilities/freshness. Preserve literal strings, regex and configuration queries; no universal graph-first mandate. |
| E-03 | P0 | Rank and shape evidence by match quality, task, scope, relation type and confidence. Preserve production vs test distinctions. Budget outputs and return unresolved/truncated/partial indicators. |
| E-04 | P0 | Bounded adaptive expansion: resolve obvious gaps within one call; stop on time/token/candidate limits; no hidden model calls. Provide evidence or an explicit abstention. |
| E-05 | P0 | Auto-augment existing tools selectively, including grep/read and recognizable Bash search commands. Retain original results and distinguish additional evidence. Avoid redundant enrichment and recursive hook loops. |
| E-06 | P0 | Scoped prefetch for initial tasks using supplied paths/symbols/role/baseline/criteria; no prefetch on trivial or sufficiently contextual tasks. Keep evidence out of stable system prompt. Role profiles influence retrieval independent of prompt settings. |
| E-07 | P0 | Failure-aware retrieval parses supported compiler/test/linter diagnostics and attaches relevant current source or references; prioritize new/changed failures. Never alter error status or automatically run additional checks. |
| E-08 | P1 | Change-aware retrieval maps Git changes including staged, unstaged, untracked and removed/renamed code to before/after symbols, contracts, impact and relevant tests. Distinguish static potential impact from actual test coverage. |
| E-09 | P1 | Architecture intelligence: compact repo map, scoped module guidance, framework/manifests signals and examples of existing patterns. Label explicit decisions vs inferred architecture. |
| E-10 | P1 | Pattern registry for approved/declarative reuse references with source validation and provenance. Historical co-change is a ranking hint, not a structural dependency. Diff guard may emit bounded evidence, not an automatic correctness judgment. |
| E-11 | EXP | Optional LSP precision escalation, ranked or indexed textual retrieval, alternative providers/semantic search; adopt only if measurable improvements justify complexity. |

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

## 6. Key user journeys / acceptance scenarios

**S1 — Locate & implement.** Given a worktree and a session-refresh task, `explore` returns exact candidate locations, source and relevant contracts/tests. A worker can start from scoped context, read targeted symbols and edit using native semantics. If graph unavailable, text/source fallback is explicit. Covers A-01..05, E-01..06, W-01..03.

**S2 — Repeated Git query.** First `git log --oneline -8` shows eight commits; second fresh execution with identical output reports eight current, zero new; after two commits it reports eight current, two added, six unchanged and two outside the window, preserving order. If baseline compacted, full current result is returned. Covers O-02..06.

**S3 — Failed tests.** An initial run reports 100 tests, 95 passed, five failed. Second unchanged run preserves failure exit and counts. After a fix, report 98 passed/two failed, three resolved, no new failures, and current failing diagnostics. A changed stack trace is new evidence. Tests are executed every time. Covers E-07, O-01..08.

**S4 — Worktree concurrency.** Two branches contain different source at the same relative path; simultaneous workers retrieve only their checkout's symbols and current content. External edit, deletion and checkout changes invalidate results. Killing a child does not corrupt index or stop unrelated daemons. Covers W-01..07.

**S5 — Compatibility.** Vanilla Pi and Gentle Shell with existing quiet-tools and Codemode boot in augmented mode without duplicate registrations. Explicit replacement has a preflight and documented opt-in; unsupported conflict fails with a useful diagnostic. Direct/Codemode calls respect allowlists. Covers A-07..11, P-01..05, W-07.

**S6 — Verification.** A verifier receives actual diff-derived evidence, including removed symbols and relevant previous callers, independently checks current code and tests; no assertion that graph proves correctness. Covers E-08, O-09, P-03.

**S7 — Recall.** A large build result is summarized, referenced and available through `recall`; a scoped query returns the original matching diagnostic without re-running build. If host truncated or retention expired, state exactly what can and cannot be recovered. Covers A-08, O-06..07.

**S8 — Prompt compatibility.** Existing base/agent/project sections remain intact when optional role guidance is enabled. With prompts disabled, all deterministic behavior remains. Unknown agent identity uses generic policy. Covers P-01..04.

**S9 — Compound shell.** A worker batches `npm test; git log --oneline -3; git status --short` into one call. A failing test report remains visible even if the final shell exit is zero. Recognizable reports are compacted independently only if attribution is reliable; otherwise preserve the combined output. No invented child exit codes, splitting or reexecution. Conditional, pipeline, redirection and parallel fixtures must retain native semantics. Covers A-04, O-01..08, O-12 and SH-01..13.

## 7. Quality and success measures

Proposed directional targets on an agreed representative benchmark against Pi baseline: 40% fewer exploration tool calls, 25% fewer model turns, 20% fewer input tokens, 20% lower task latency, 50% fewer redundant result tokens; no material degradation in task success, retrieval correctness or edit integrity. These are stretch hypotheses, not release guarantees. Hard gates: no permission bypass, no hidden failure/false success, no cross-worktree leakage, no silent loss of exact source, no erroneous execution reuse, and truthful completeness. Use cost per correctly solved task and quality as primary comparative outcomes; track cached/uncached tokens separately. See [Benchmarks](docs/BENCHMARKS.md) for explicit decision rules.

## 8. Constraints and risks

- Pi APIs evolve; validate installed runtime and public contracts. A tool hook cannot arbitrarily replace execution or recover bytes already truncated by the host.
- Structural analysis is incomplete for dynamic dispatch, aliases, generated code, unsupported languages and strings; never mislabel inference as fact.
- Multiple plugins can own the same tool or override prompts; coexistence requires explicit integration mode.
- Compression/deltas can hurt weaker models, cache economics and editing precision; use recoverability and measured defaults.
- Worktree seeding and persistent services are not automatically safe; require compatible consistent snapshots and ownership.
- Local results can contain secrets, untrusted instructions or malicious filters; enforce scope, integrity and retention.
- Broad feature set risks overengineering. Keep modular boundaries and defer lower-confidence features, not the correctness foundation.

## 9. Open decisions (must resolve through technical spikes)

1. Minimum supported Pi and Node versions and actual API shape; Gentle Shell's bundled version and tool ownership.
2. CodeGraph transport (private persistent MCP versus programmatic API); support for exact structured operations, daemon sharing, cancellation and freshness.
3. Whether native Bash supports full raw output access and exit metadata without a wrapper; if not, implement validated explicit replacement.
4. Visibility confirmation when other extensions transform context or provider payload; conservative fallback if not observable.
5. Child identity and permission policy from launchers; adapter event availability and actual propagation to RPC sessions.
6. Safe seeding mechanism or rebuild fallback; no commitment to internal DB schema modification.
7. Supported first-wave language/tool adapters based on baseline traces, and actual model/provider identifiers.
8. Dependency licensing and redistribution, runtime platform targets, final package name. Record choices in ADRs.

## 10. Definition of done

A requirement is complete only when its implementation, unit/integration tests, relevant docs/config, failure behavior and traceability evidence are present. Experimental defaults require comparative evidence. Completion of the project requires P0 and planned P1 delivery or an explicit documented scope change; implementation must not silently remove P1 features. No benchmark number or compatibility claim may be marked verified without an actual recorded run.
