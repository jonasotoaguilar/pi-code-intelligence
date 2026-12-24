---
title: Technical specification
owner: jonasotoaguilar
sources:
  - package.json
  - extensions/index.ts
  - lib/**
  - contracts/*.ts
  - assets/prompts/**
verified: 01ed682
status: draft
---

# Technical specification

This document specifies the runtime behavior an implementer must build or preserve: the Pi integration surface, the provider ports, the retrieval pipeline, the output and context rules, and the storage, configuration and failure semantics. It is written for implementers and reviewers who must judge whether a change keeps a stated invariant. What is built and what is still pending is tracked in [Plan §11](IMPLEMENTATION_PLAN.md#11-progress-and-review-corrections); the accepted decisions are recorded in [`adrs/`](adrs/).

Normative proposed implementation. Read [PRD](../PRD.md), [Architecture](ARCHITECTURE.md), [Tool contracts](../contracts/TOOL_CONTRACTS.md), [Data contracts](../contracts/DATA_CONTRACTS.md). Public API names below are candidates checked against upstream documentation, not an assertion that every installed Pi version supports them. SPIKE-01 recorded the compatibility matrix for the pinned host, Pi 1.10.0 (first recorded on 1.8.0 and re-verified on 1.10.0, see the ADR's amendment), in [ADR-0003](adrs/0003-pi-1-8-host-contract.md), including that all four candidate APIs named in this section exist there; verify package versions, source commits and actual signatures against the pinned package before relying on them. All implementation is TypeScript.

Terms used below: **documentation and configuration retrieval** is the capability, its module is the **knowledge provider** (`lib/providers/knowledge/**`), and its flag is `features.knowledgeRetrieval`; the **structural provider** is the port in `contracts/ports.ts`; P0, P1 and EXP are the release priorities defined in [PRD §4](../PRD.md#4-release-policy).

## Where to look

| If you need to… | Read |
|---|---|
| know which Pi mechanism to use and what it may not do | [§1](#1-pi-integration-surface) |
| choose or extend a provider | [§2](#2-provider-integration-and-selection) |
| follow a query from intent to rendered evidence | [§3](#3-retrieval-pipeline) |
| shape, compare or store a tool result | [§4](#4-output-result-state-and-context) |
| keep workspace identity and persistence correct | [§5](#5-workspace-and-persistence) |
| set a config default or read telemetry | [§6](#6-configuration-observability-resilience) |

## 1. Pi integration surface

| Mechanism | Responsibility | Constraints / fallback |
|---|---|---|
| Extension factory / `registerTool` | Register `explore`, `recall`, opt-in replacements | Decide ownership before registration; no persistent processes in factory. |
| `prepareLoadout` | Change descriptions and declared exposure where supported | Does not change native parameter schemas or execute functions. It is tied to the active tool/loadout; test when `explore` is hidden/absent. No unsafe permission escalation. |
| `getAllTools`, `getActiveTools`, `setActiveTools` | Inspect tool origin and current visibility | Late inspection cannot prevent earlier duplicate registrations. Never activate denied tools. |
| `tool_call` | Classify operations and assign fingerprints, observe allowed parameters | May modify arguments or block when authorized; cannot generally return arbitrary substituted execution output. Do not block simply to force graph use. |
| `tool_result` | Normalize, augment, compare, render, attach metadata | Chain with other extensions; preserve `isError`, content, schema and status. Test structuredContent invalidation when content changes. May already be truncated. |
| `tool_execution_end` | Execution metrics, invalidation if event provides actual changes | Never confuse UI rendering with model content. Deduplicate events by call ID. |
| `ctx.executeTool` | Compose host tools through normal policy path | Check active/exposure and permission semantics; use recursion guard and avoid calling replaced tool by its own name. |
| `before_agent_start` | Optional system sections and bounded task prefetch | Stable instructions only in system section, evidence in task message. No duplicate injection. Test forced prompt path. |
| `context`, `context_with_system` | Observe message history and visibility | Other hooks may run later. No aggressive historical mutation. If final visibility cannot be proven, send full result. |
| `before_provider_request` | Diagnostic payload inspection (if supported) | Provider payload shapes vary; hash/count metadata rather than log secrets. Never alter provider protocol. |
| `session_start`, session/branch/model change events, `session_compact`, `session_shutdown` | Initialize/rebind/release resources; invalidate visibility | Confirm exact event names and payloads in pinned version. Handle RPC, no-session, reload and headless mode. |
| `registerToolRenderer` | Optional separate presentation | Do not assume it preserves another extension's renderer or composes all renderers. |
| `registerCommand`, `registerFlag`, `ctx.ui` | Admin controls | Noninteractive sessions use config and flags; no user dialog from background child. |

API documentation: [Pi extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md) and [Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md). Compile examples in actual checkout; no reliance on private host internals without an approved ADR.

### 1.1 Registration and replacement

Core tools (`read`, `grep`, `bash`, `find`, `ls`, `edit`, `write`) can be overridden by a same-name extension registration in supporting Pi versions. Reuse Pi's public native factories where available and compatible; keep their schemas, output behavior, cancellation and update callbacks. A replacement schema has a plain-object root (`type`, `properties`, `required`): composition keywords at the root are prohibited because provider conversions drop or reject them, form rules are enforced in the handler, and no `~`-prefixed optional marker is serialized onto the wire; native valid calls follow native semantics. Do not look up and execute your own override by name. Use captured original/native factory implementation or a documented delegated mechanism. `prepareLoadout` handles metadata only.

Built-in extensions such as Codemode have distinct replaceable resource behavior; `-builtin:codemode` in Pi settings is an exclusion mechanism, not necessary for core tools. Do not disable Codemode in this project. See the official [Pi settings documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md).

Integration modes: additive (new tools + services, optional guidance), augmented (additive + metadata/result hooks), replacement (explicit per-tool registration + augmented for other tools). Default initially augmented.

A per-tool override list is explicit user intent, not permission to override another extension silently. Before starting registration, use pinned package/config knowledge or explicit preflight to require conflicting registration disabled. No reliance on order. If no reliable preflight is possible, require documented manual configuration and restart. `doctor` diagnoses the effective runtime but cannot repair a boot-time collision. Replacement is a first-class supported mode, not a second-class workaround. Compare augmented vs replacement during benchmarks.

**Replacement surface, payload budgets and text bounds.** Owned replacements spread the host factory and keep the host's execution, result bytes, `details`, `structuredContent`, `isError` and error strings; additions are confined to prompt metadata and additive forms. `read` `reads` accepts 1–10 items under a 51,200-byte batch budget (the host's own per-read bound; the first item may still push the rendered result past it); `edit` `files` accepts at most 8 files and 65,536 bytes of `oldText` plus `newText` per call, refused before any file is touched and non-atomic; `bash` adds optional `workdir`. Shipped prompt text is capped at 1,600 bytes for the `explore` description, 160 for its snippet, 512 for joined guidelines, 512 for joined parameter descriptions and 2,400 for all four together; as shipped with the content selector off these are 785, 122, 273 and 259 bytes (1,439 total), and 1,698 total with it on. The loadout seam adds at most 512 bytes across the three host-tool description lines (222 shipped). The declared and prompt overhead measured +767 bytes over native in run 14.

**Enrichment limits.** `grep` structural enrichment fires only for an identifier-shaped pattern with at most 20 verified matches and at most 3 matched symbols; it shows at most 2 callers and 1 test reference per symbol, and beyond any bound returns the host's exact matches plus one line naming `explore`; it never creates an index. The `bash` annotation block is at most 3 lines and 768 bytes under a 2,000 ms deadline, and any added block is appended after the host's exact output prefix without rewriting the host's bytes.

Documentation and configuration selectors follow the same ownership rule. A `read` `section`/`key` selector is a schema change, so it exists only in the owned replacement, reusing the extraction units and provenance of §3.2; in augmented mode the ordinary read is untouched and an enriched result may only point at a precise location. `grep` annotations are metadata added to an explicit enhanced view inside the replacement and never change native matching, ordering of exact hits or exhaustiveness. Neither capability is advertised while its owning mode or flag is inactive.

Gentle Shell compatibility: validate the installed host's native tool registrations, renderer behavior, role overlays and child launcher. Confirm its supported configuration for disabling conflicting registrations before recommending it. The pinned-host probe found a same-name `read`/`grep` replacement unsafe on Gentle Shell today, because the load-time collision is fatal ([ADR-0009](adrs/0009-gentle-shell-compatibility.md)); the full extension stack, the TUI and a model-driven child spawn were not observed.

The adapter may supply tool overlays and role/task/worktree events when explicitly enabled; keep user project/global overlay precedence. Do not modify managed agent markdown or disable their permission gates. Codemode remains the host's implementation. Validate whether children inherit the installed extension in RPC and whether required tools are present; a missing tool is a diagnosed degraded state, not a reason to force activation. Unknown harnesses use generic roles and explicit launcher hints.

### 1.2 Permissions and programmatic execution

A visible tool is not authority for every internal filesystem or shell operation. Construct an authorized request scope for each call (workspace root, permitted read surfaces, relevant tool permissions, actor/session, origin, deadline). Resolve and verify real paths, reject escapes/symlink traversal across denied roots; do not treat edit allowlists as read grants. Unknown private provider access is denied or falls back to host-authorized operations.

No automatic writes except owned cache/index state; no internal test executions or command side effects, except the explicit authorized exception in §4.3. That exception is gated behind `features.autoTest` (default off, trusted-workspace only): the owned `edit` replacement and the `write` result observer may execute the affected tests through runner adapters with argv arrays and sanitized environments. Selection is fail-open, execution is fail-closed, and no untrusted repository code or configuration is imported or executed while indexing. Direct and Codemode calls must honor the same policy. Hidden/deferred exposure is not security. `ctx.executeTool` must not bypass the outer caller's authorization. Do not expose backend admin operations. Fail closed authorization; fail safe optimizer.

### 1.3 System composition and context

Use a uniquely namespaced section (`pi_code_intelligence`) in structured system prompt options if supported. Compose global + optional role + optional model adjustment from private assets, conditional on available tools and features; stable ordering, idempotent, bounded text. Never assign a complete forced system prompt just to append guidance. If another plugin uses an opaque forced prompt, skip injection by default and report; a safe explicit host adapter is optional. Inspect final effective instructions where possible; do not regex-edit third-party prompts.

A task-specific custom message from `before_agent_start` holds evidence, is tagged with workspace and source provenance, and is not persistent global guidance. Inspect actual event return types, message semantics and context after hooks. Inject once per task/revision, not each internal model turn. No change to core compaction.

## 2. Provider integration and selection

`StructuralProvider` is an internal port, not a model tool. The contract is in [Data contracts](../contracts/DATA_CONTRACTS.md). The first-party CIE provider serves this port in-process: no external binary, daemon or CLI transport. Confirm Node runtime, `explore` behavior vs lower-level query results, root selection, process concurrency, timeout/cancel, returned data shapes, readiness and freshness.

If MCP returns prose without evidence, do not fabricate structured edges; parse only stable contracts or use verified lower-level API. Never couple to the internal SQLite schema unless supported. No auto-download or install without user opt-in. Missing provider gracefully returns text/filesystem evidence and a limitation. Do not run two structural providers in every request.

The textual, Git and filesystem providers:

- Ripgrep: exact literal/regex, scope and ignore semantics matching the request, machine-readable output where available, handle no-match vs error distinctly.
- Git: parse machine-readable status/log/diff with correct quoting/NUL framing; use explicit cwd, no implicit fetch, no hooks or writes for retrieval.
- Filesystem: authoritative current bytes with native read limits, binary/image preservation, line and hash verification.
- LSP: optional after precision-escalation benchmarks.

Alternative retrieval and structural providers remain optional experiments, subject to the provider contracts and benchmark gates.

Knowledge provider (documentation and configuration, E-12): one internal provider behind the same port style, composed of bounded discovery (ripgrep and the filesystem adapter, existing ignore policy), on-demand extraction and a small set of parsers. It never starts a daemon, fetches a URL or executes repository content, and it does not duplicate a structural provider: code that CIE already handles structurally is not re-parsed as documentation.

CIE's coverage of non-code files is measured in SPIKE-07 rather than assumed, so the provider answers regardless of what the graph indexes and reports the coverage it actually has.

## 3. Retrieval pipeline

Input is an explicit query or an observed event (task, error, diff, search), with authorized scope and optional intent hints. Intent resolver is deterministic: exact symbol/qualified identifier, file/path/glob, protocol string, stack trace, task mode, Git diff target, named feature or plain text. Ambiguous intent falls back to hybrid lexical/structural lookup, not a speculative classification. Keep task role separate from intent. Use literal evidence for strings, configs, generated or unindexed files.

```mermaid
flowchart TD
    Q[Authorized request] --> I[Resolve intent, resource kinds and scope]
    I --> P[Select available providers]
    P --> C[Retrieve candidate evidence per content kind]
    C --> R[Rank and deduplicate]
    R --> G{Observable evidence gap?}
    G -- yes and within budget --> X[Expand relations / textual fallback]
    X --> R
    G -- no or budget reached --> V[Read exact source / verify freshness]
    V --> F[Compose evidence with coverage and unresolved flags]
```

Initial ranking: exact match first, lexical match, scope/path affinity, structural adjacency and relation provenance, role/intent-specific production/test/contract relevance, optional historical signal. Prefer rank fusion (reciprocal rank fusion, RRF, with tunable constant) over combining incomparable raw scores; avoid arbitrary confidence percentages. Candidate roles: primary implementation, contract/interface, caller, dependency, test, example, configuration.

Reserve primary slots for the intent; never let test matches displace production matches by accident. When a query explicitly asks for tests, test candidates follow primary definitions ahead of other context inside the same retrieval budget, so that budget cannot discard the requested evidence; they remain static candidates and do not prove coverage. Exact text results retain all requested matches/limits; ranking is an explicit enhanced view. Do not claim complete graph impact. Verify source bytes and ranges at retrieval time. A stale symbol location is re-resolved or marked stale. No unsupported statement that a test covers behavior.

Proposed starting budgets (experiment, not guarantees):

| Budget | Proposed value |
|---|---|
| Model-visible tokens per targeted `explore` | 2,000 |
| Orientation | 500–1,000 |
| Worker prefetch | 1,000–2,000 |
| Initial candidates | 50 |
| Expansion depth | 1, then 2 if gaps |
| Extra retrieval deadline | 1–2s |

Use model tokenizer where available; estimate and label otherwise. Budget is soft for exact explicit reads (native limits apply). Return explicit coverage/truncation and stable references when cut. Stop on cancellation, no progress, caps or enough observable evidence. Never launch an unbounded graph walk.

Adaptive expansion checks unresolved identifiers, missing implementations, ambiguous edges and weak lexical results; it cannot prove all necessary context was retrieved. If no relevant evidence, abstain.

### 3.1 Event-driven retrieval

- Auto-augmentation: after supported search/read/find results, extract validated symbol/path candidates, select high-value related evidence, append distinct section. Do not repeat already visible source; do not rewrite exact lines. Unknown pipelines get no structural augmentation. Recursion guard per call and parent call ID; avoid double augmentation when own tool and hook both process result.
- Scoped prefetch: parse explicitly provided task metadata first, then conservative path/symbol extraction from prompt. Use authorized scope and role strategy; if absent/trivial/already enough, skip. Do not scan arbitrary prompts for secrets or execute embedded commands. Delay is included in benchmark.
- Failure context: parse compiler/test diagnostics with stable identifiers and locations. Prioritize changed/new failures; current errors and counts always preserved. Retrieve current source if paths can be authorized and verified; no fabricated stack causes. Never run a second test/build automatically.
- Change intelligence (P1): compute actual diff against explicit baseline (default HEAD only if appropriate and disclosed), staged/unstaged/untracked separately, map changed line ranges to before/after symbols and current/previous relationships. Deleted symbols require old snapshot evidence; avoid checking out files or mutating workspace. Use a temporary immutable snapshot only with explicit bounded ownership and cleanup. Report unresolvable cases. Rename detection is heuristic unless confirmed.
- Architecture guidance (P1): map modules/manifests, entry points, related examples and approved patterns. Separate observed facts, inferred architecture and declared rules. Git co-change counts are historical, not CALLS edges. Use explicit configuration or human-confirmed patterns; no automatic promotion of agent guesses. Keep bounded history and skip bulk commits. Diff guard reports potential deviations with evidence only; never certifies correctness.

### 3.2 Non-code resources: classification, discovery and extraction

Classification is by content, not by extension alone. One resource carries one `contentKind` (`code`, `docs`, `config`, `unknown`, `mixed`); a `.json` file under a source tree is still configuration data, an extensionless `Makefile`-like or `Dockerfile`-like file can be configuration, and an unknown or mixed resource stays labelled as such instead of being forced into a kind.

Classification never replaces parsing support: a YAML OpenAPI document is configuration/contract data even when no OpenAPI-specific parser exists, and SQL or another language CIE already handles is not re-extracted as documentation merely because it also describes a contract.

Discovery reuses the existing policy: authorized read roots, canonical paths, traversal and symlink guards, and the ignore rules for ignored, generated, vendored, binary, oversized and sensitive files. An explicitly authorized read of an ignored file follows the ordinary read policy, not automatic discovery. Markdown links are never followed outside the workspace and never fetched.

Extraction units and the first increment of format support:

| Format | Unit | Exactness rule |
|---|---|---|
| Markdown (`docs`), first increment | Heading section: ATX and Setext headings per the [CommonMark specification](https://spec.commonmark.org/current/) with [GFM](https://github.github.com/gfm/) extensions, following nested sections, fenced and indented code kept with their section, YAML frontmatter as a leading non-section unit | Section start/end lines come from the real bytes; duplicate headings are disambiguated by heading ancestry plus line range; heading-free documents return the whole file labelled unstructured; oversized sections carry an explicit partial marker |
| JSON (`config`), first increment | Property, object and array element addressed by JSON Pointer ([RFC 6901](https://www.rfc-editor.org/info/rfc6901/)) | The returned span is sliced from the source text, so comments/formatting stay as written; `~0`/`~1` escapes and array indices are accepted; a duplicate key or an instance path that resolves ambiguously is reported, never chosen silently |
| YAML and TOML (`config`), first increment | Property or block with its key path and source range | Ranges come from slicing the real source, not from re-serializing parsed data; anchors/aliases are bounded, tags are not evaluated as constructors, duplicate keys and unsafe tags are rejected or reported; a parser that cannot supply verified positions degrades to exact text |
| Other eligible text (`.mdx`, `.txt`, `.ini`, extensionless technical files), fallback | Exact matched lines with bounded context | Labelled an unstructured fallback; no heading or property claim is made |

On-demand parsing means a candidate file is parsed only after discovery selected it for the request; there is no repository-wide parse pass in the first increment and no general parser framework for formats no requirement reaches. A parser failure, invalid syntax, oversized input, unsupported format or elapsed parser budget returns exact text or a typed `unsupported`/`partial` state with the reason. No MDX or JavaScript is evaluated, no configuration is executed, no include is resolved and no remote document is fetched.

### 3.3 Four-step routing and multilingual handling

Routing selects evidence kinds; it does not interpret the request semantically. The four steps are ordered and each one can end the decision:

1. **Explicit selection.** `explore.content` (`auto`, `code`, `docs`, `config`, `all`) and the equivalent internal hint override every automatic choice. An explicit kind narrows primary evidence and provider calls; a cross-kind relationship may be shown as a reference, never as a silently retrieved body.
2. **Deterministic analysis.** Identifiers and qualified names, paths and globs, known extensions, file names, configuration property names, document references (a section title, a requirement or decision ID), diagnostic text and structural operations are extracted with the existing resolver plus resource signals. These are language-neutral shapes: an identifier, a path, an extension, a JSON Pointer or a configuration key looks the same in every natural language.
3. **Evidence-based selection.** When step 2 leaves the query ambiguous (a plain sentence whose best kind is undecided), the pipeline runs bounded preliminary searches — a capped candidate count per provider inside a short deadline — and chooses providers from the candidates actually retrieved, recording that choice and its evidence in the answer. This is a retrieval decision, not a semantic one, and it never justifies reading a whole document set.
4. **Adaptive expansion.** Non-code retrieval extends only on an observable signal: code candidates are missing or weak but a documented constraint names the queried identifier; a configuration key is mentioned but has no code definition; a retrieved document references a contract the code query did not return; the selected kind answered `no-matches` while an eligible resource exists. Expansion stays inside the shared candidate/output budget and the extra-time window, and every skipped expansion is reported as a limit.

Ambiguity is recorded (`intent.ambiguous`, preliminary-search evidence) and never resolved into a speculative single mode. The system does not assume that a deterministic component understands arbitrary natural language: weak classification is answered with a bounded search and an explicit coverage statement, or with an abstention.

Multilingual requirement and its current gap. Queries must work in languages other than English and must not depend on English keywords (E-13), and no second model may classify them. Status after the E01b term-extraction fix: `lib/intelligence/intent/resolve.ts` now tokenizes on Unicode boundaries, ranks identifier-, path-, extension- and key-shaped terms ahead of prose words in every script so the two-term budget keeps the real key, applies its English stopword and question-word tables only to whole Latin words, and recognizes `?`, `？` and `؟` as the question signal; no model, dictionary or locale API is involved. The evidence-based selection step is now implemented in `lib/intelligence/retrieval/selection.ts` and consumed by `lib/intelligence/retrieval/retrieve.ts`: the resolver's shape hint stays the seed, each backend's observed answer is evidence, exactly one answering backend is authoritative, a no-match from one backend never discards positive evidence from the other, both-or-neither keeps the hint so a published result is unchanged when no evidence exists, and the decision is published in `intent.mode` without changing `shape`. Selection adds no provider call, no second ranker and no new coverage field: it decides from the single retrieval pass the pipeline already performs.

What remains open is deliberately unclaimed:

- extract script-agnostic signals first — identifiers, qualified names, paths, extensions, file names, configuration keys, quoted strings and diagnostic codes are Unicode-aware and language-independent (implemented);
- treat the English stopword and question-word tables as an optional refinement applied only to Latin-script prose, never as the switch that decides whether a query is a question (implemented);
- keep language detection, if any, as a classification hint for reporting, never as a filter on evidence (no language detection is used);
- a preliminary capped search round before the final retrieval (§3.3 step 3) is implemented as at most one extra round, planned only when the leading side answered nothing and the `auto` decision was already ambiguous, counted inside the existing call budget and deadline and reported in the routing decision; a round the budget cannot cover is reported as a skipped limit rather than silently dropped.

Non-English behaviour is now pinned by fixtures rather than claimed: `benchmarks/fixtures/multilingual-repo` with 17 assertions over English, Spanish, Portuguese and Japanese queries in identifier-, key-, path- and prose-question shapes, including an honest no-match. What those fixtures do not pin: CJK word segmentation (a space-free Japanese run is one literal term), transliteration, semantic understanding of prose, or retrieval quality, which stays unmeasured until the B-07 fixtures run. A pinned residual imperfection: Spanish function words absent from the English stopword table (for example `una`) are searched as terms and can add a second hit on the same document.

Fusion. Provider raw scores are never compared across providers. Code, documentation and configuration candidates are fused by rank only, through the existing reciprocal rank fusion with separate candidate pools per content kind, so a pool with many candidates cannot outvote a pool with few. Reserved slots are per kind and per role (primary implementation, contract/interface, documented constraint, configuration setting, test, reference); an explicit kind request reserves its items first, and deterministic tie-breaking keeps identical provider answers identical.

### 3.4 Novelty, visibility and conflicts

Non-code evidence is added only when it carries something the code evidence does not: a documented contract, constraint, requirement, default value or compatibility note. Signals are conservative and observable: matching an explicit symbol or path, a distinct configuration value, a document that names the queried identifier or decision, exact source identity differing from what was already delivered, and bounded relevance from the fused rank.

A weak signal yields a location only, not a whole section; no signal yields nothing. Documentation is never attached to a code query as a default appendix, and a Markdown file is never treated as authoritative because of its file name.

Repetition is decided by identity, not similarity: (workspace, resource hash, span) plus the heading ancestry or property path. Re-sending the same excerpt is avoided only when the existing context registry reports that the earlier evidence is current and actually model-visible; if visibility cannot be established (no registry entry, compaction, branch switch, parallel pending call, transformed payload), the evidence is delivered again. Nothing already delivered is rewritten, and no result is rewritten to save tokens; cache compatibility is preserved by optimizing new results only.

A configuration value or document statement that contradicts the retrieved code is reported as evidence: both locations, their exact text and a `conflict` label, with no resolution and no claim about which one is current. Absence of a documented constraint is not proof that no constraint exists; coverage stays explicit.

### 3.5 Budgets, fallbacks and isolation

Budgets extend the existing `explore` bounds instead of adding a second budget system: a per-provider candidate cap, the shared model-visible token ceiling and item cap, one section or one property block with its own line/byte bound per excerpt, a bounded number of extracted units per call, a parser time/size/nesting/alias bound, and the same extra-time window for expansion. Every cut is reported (`token-budget`, `item-budget`, `section-truncated`, `parser-timeout`, `resource-too-large`, `preliminary-search-budget`).

The fallback ladder is ordered and lossless in one direction only: a verified structured span, otherwise exact matched lines with bounded context, otherwise a location with its kind, otherwise a typed `unsupported`/`partial`/`no-matches`/`denied`/`timeout` state. Structured evidence is never fabricated from a failed parse, and an empty answer keeps the existing abstention sentence.

Isolation reuses the workspace identity: extraction and any future index are per canonical checkout, verified against current bytes before delivery, and invalidated by edits, deletes, renames and checkouts. A mutable index is never shared across worktrees. Content hashes travel with every span, so a stored or indexed candidate is a hint until the bytes verify.

### 3.6 Feature-gated index (EXP, pending validation)

On-demand extraction is the baseline. A persistent index ([SQLite FTS5](https://www.sqlite.org/fts5.html) with BM25 over the existing local store, E-11) is added only after profiling shows a material discovery or quality gap, and only after its availability is verified in the actual runtime.

SPIKE-07 created an FTS5 table, queried it with `bm25()` and recorded the compile options: FTS5 and `bm25()` work unflagged on Node 22.23.4 and on 26.8.1, and the declared floor, 22.19, is **not yet verified**. Availability on 22.19 is the open part of that probe, and the feature stays unimplemented where the module is absent ([ADR-0011](adrs/0011-knowledge-retrieval-feasibility.md), plan §11).

If it is built: one database per checkout inside the existing intelligence storage, separate from the structural index storage; parameterized queries and validated FTS expressions only; transactional removal of stale or deleted rows; index hits are candidates whose source is verified before rendering; index generation participates in freshness and is discarded on schema or config change; no cross-worktree sharing and no external transmission.

## 4. Output, result state and context

Pipeline: capture available raw data -> parse/normalize -> integrity validation -> optional evidence augmentation -> compare previous normalized record -> check visibility -> render -> final integrity check -> persist delivery metadata. Original output is not necessarily complete. Track raw capture vs received host output vs normalized vs actual model-visible text.

Prefer native structured output and a validated host spill file; the capture hierarchy for anything else is owned by [Shell execution §3.2](SHELL_EXECUTION.md#32-capture-hierarchy), which also records that P0 needs no owned wrapper ([ADR-0004](adrs/0004-bash-capture.md)). Retain exit, signal, timeout, cancellation, ordering when observable, native streaming callbacks and environment. If the native tool does not expose exit code, report unknown rather than infer exit=0.

Never intercept compound pipelines by naively splitting on whitespace or `&&`; honor quoting, substitutions, redirects, env, shell state and cwd. Classify only safe recognized shapes using a parser; execute unknown commands unchanged once. No extra commands for an optimizer unless an authorized read-only lookup is required and within scope. External command-output optimizers may be evaluated independently; none is a required runtime dependency. Avoid double filtering. The normative [Shell execution specification](SHELL_EXECUTION.md) defines compound script analysis, independent batches, mixed/interleaved output attribution, status separation, capture hierarchy and SH-01..13 tests.

Adapters convert output to typed records and render compact text. Git log stable commit identity with positional order; status path plus staged/unstaged state; diff preserves exact hunks for explicit reads/verification; search file/range/content; test identity suite/file/name/parameter plus status and diagnostic signature; compiler path/rule/severity/code/span; logs order-sensitive and duplicate counts only when safe. Preserve failed tests, warning/error counts, exact source, anchors, diagnostics, non-zero exit and partial flags.

Unknown output falls back to exact comparison only when safe; never assume whitespace/timing differences are semantically irrelevant. Raw/safe/adaptive policies; aggressive disabled. `recall` returns bounded exact captured data with stream, range and truncation flags, no re-execution.

### 4.1 Delta algorithm

1. Create conservative operation key from workspace/actor session branch, actual cwd, tool/command args, scope, environment relevant to semantics (hash, not values), adapter version. Different Git log windows, filters, test targets and worktrees are different operations.
2. Normalize typed snapshot and content hash. Separate execution status and content equivalence. Compare with latest compatible **committed visible** baseline; order-sensitive operations retain order and window changes. If parser cannot safely identify records, fall back to exact byte identity or full result.
3. Determine full/unchanged/changed. Never use `REUSED` for re-executed results. `REUSED` is reserved for later proven immutable read execution only. Always include current total and execution outcome, even when no changed items exist.
4. Check that the baseline is still reconstructible by this model: same session/branch/scope, delivered before current call, no missing delta chain, no compaction/pruning or later mutation of context. Pending sibling results in parallel are not visible. If uncertain, full snapshot. Use a bounded chain (proposed max 3 deltas) and periodic full refresh when necessary. Include current summary, not just delta count. Preserve order in output where relevant.
5. Store baseline and delta with actual delivery references. Don't make a prospective result visible until observed in model context. After compaction/session switch/unknown provider truncation mark references uncertain. A context hook alone may not prove final provider context; validate with end-to-end tests and disable delta if no reliable signal. Never assume shared SQLite implies shared model context.
6. Avoid cost-negative transformations: if rendered delta is larger than original, choose original. Explicit full source and `recall` bypass dedup; if no stable baseline, full. Preserve exact source after modifications; don't repeat historical evidence as current.

```mermaid
stateDiagram-v2
    [*] --> FULL
    FULL --> UNCHANGED: executed / equal visible baseline
    FULL --> CHANGED: executed / different visible baseline
    UNCHANGED --> CHANGED: next execution differs
    CHANGED --> UNCHANGED: next execution equal
    CHANGED --> FULL: baseline lost or refresh
    UNCHANGED --> FULL: baseline lost or refresh
    FULL --> REUSED: experimental immutable proof only
    REUSED --> FULL: invalidation or explicit recheck
```

These are content presentation states, not execution outcomes. `FULL` may itself contain a partial capture; distinguish `completeness` and `captureLevel`. Example: 8 commits remain, 0 new; not 0 current results. Test failures remain failures across deltas. A status output unchanged does not prove file contents unchanged. Repetition hints are optional factual statements with counters, never pressure to skip requested verification. No mutable execution reuse (tests/builds/status/network/effects) in initial implementation.

### 4.2 Context registry and handoff

Keep evidence cache separate from context visibility. Key source by workspace, path, revision/hash, ranges, provider and authorization; compare source with current bytes before reuse. Handoff transfers exact source references and validated evidence, not conclusions/hidden reasoning.

Cross-agent visibility starts false until injected and observed. Verify role must independently validate relevant current code and actual checks. Across worktrees share only immutable content under same permission boundary, never assume relations identical. No aggressive context pruning or rewriting history; preserve cache prefix as much as possible. Metrics track actual provider usage separately from estimates.

Handoff consumption (slice 7) is behind `features.handoffContext` (default off, tighten-only in project layers): the host supplies the bundle via `RegisterOptions.handoffBundle`, keyed by worktree identity + revision (HEAD + bounded dirty-content fingerprint: porcelain status plus a content hash of dirty/untracked files, with untracked directories expanded to individual files under the same caps — truncated, malformed or over-cap probes are incomplete and uncacheable). JS build/test/lint detection requires the matching script in `package.json` plus a lockfile naming the package manager; a lockfile alone never implies a runnable command. Production execution of a detected/configured lint command additionally requires host workspace trust: in an untrusted workspace no project-config command is executed. Binding is per-manifest: the detected command carries the `cwd` of the manifest that actually declares the script (absent for a root manifest, whose script never inherits another manifest's directory; production invokes a nested script in its package directory, e.g. `packages/ui`, never at the root), and the package manager is the nearest lockfile at or above that manifest's directory — the manifest's own lockfile wins over an ancestor/root one, and a lockfile in an unrelated sibling directory never determines another manifest's manager (a root `package-lock.json` therefore keeps the root command on npm despite a nested `pnpm-lock.yaml`). A Gradle `./gradlew` command is detected only when `gradlew` exists in the same directory as the `build.gradle` it serves (root wrapper ⇒ root build with no `cwd` override); a nested `build.gradle` without its own wrapper keeps the system `gradle` command bound to its own directory, and a root wrapper is never bound to it; the bounded clean-checkout walk returns a `gradlew` beside its build manifest, so `a/build.gradle` + `a/gradlew` detects `./gradlew build`/`test` bound to `a` (root wrapper alone never binds to `a`). Production reads `package.json` scripts for at most 8 manifests (`max-package-script-manifests:8`): manifests beyond the cap are uninspected, the prompt names the package-script discovery incomplete with that limit, and no `no <kind> script in package.json` claim is made for uninspected manifests; likewise, whenever the nested-manifest walk is incomplete (named depth/scan/count caps), a missing script is unknown-incomplete with those limits named and absence is never claimed; the root directory listing is capped at 500 entries and names `max-root-entries:500` when exceeded. Committed nested manifests are discovered even in clean checkouts (no changed files) by `discoverNestedManifestPaths`: a bounded deterministic walk over sorted entries (default depth 6, 2,000 scan entries, 64 manifest/lockfile paths; hard caps 8/10,000/256) that never descends hidden/ignored or sensitive directories or symlinks (skips named) and names a violated cap as `max-nested-manifest-depth:<n>`, `max-manifest-scan-entries:<n>` or `max-nested-manifests:<n>`, surfaced in the production prompt as incomplete manifest discovery; generic nested manifests (e.g. `crates/app/Cargo.toml`) bind detected commands to their manifest directory identically. A root lockfile alone still detects no command. Rule discovery additionally finds nested `AGENTS.md`/`CLAUDE.md` files in a bounded walk (shared scan budget, default max nested depth 4 named as `max-nested-rule-depth:<n>`, ignored/dot/sensitive/symlinked entries skipped; any bounded stop is `partial` with its named limits (e.g. `max-scan-entries:<n>`) surfaced in the production prompt, and an empty bounded walk is likewise `partial` with empty items, never a clean no-matches that drops the limit). Porcelain status records are shape-validated (XY codes, paired `??`/`!!`, non-empty path) and `-z`-framed: every record must be NUL-terminated (empty output excepted), so an unterminated trailing record counts malformed; malformed records yield `malformed-records:<n>` and an uncacheable fingerprint. Truncated recognized captures — including native Bash captures whose `structuredContent.truncated` or `details.truncation.truncated` flag the hook forwards to the captured producer — are `partial` with a named truncation limit and incomplete counts, never a clean complete zero, static vs executed-test labels preserved. The receiver re-verifies identity, revision and per-span content hashes before trusting any span — a span without a content hash cannot be verified, is withheld as stale (honest `partial` beside verified spans, otherwise re-retrieve via the injected/built-in retriever), and is never accepted as verified; on a same-worktree mismatch it re-retrieves fresh spans (host-injected `RegisterOptions.handoffRetriever` — its fresh spans are used as supplied — else the built-in reread, which resolves each referenced file's realpath, withholds and never reads any span resolving (via symlink) outside the workspace root (a realpath staying inside the root may be read), re-reads the referenced files in this worktree and verifies each span against current bytes: range still in bounds and, when recorded, symbol still present inside that range at an ECMAScript identifier boundary — Unicode `ID_Continue` (plus `$`, ZWNJ and ZWJ) continues the name, e.g. `é` in `oldGoé` and U+203F in `oldGo‿`, so the old ASCII-prefix name no longer matches and a renamed symbol is withheld exactly like a deleted one, while an exact complete symbol still matches; only then is a fresh span emitted, with the current content hash) and delivers only those, with sender spans withheld and labelled re-retrieved; a deleted, renamed or out-of-range symbol is withheld by the built-in reread and resolves to an honest re-retrieve with nothing delivered for it, never re-emitted as verified; cross-worktree bundles are rejected outright without consulting the retriever; producer language/tier labels travel verbatim and are never upgraded. Memory (slice 6) is behind `features.memoryContext` (default off, tighten-only): advisory reads only through `RegisterOptions.memoryClient`, a client the host injects at registration — no client is shipped or loaded, writes stay off unconditionally, reads are labelled advisory/never-code-truth and secret-redacted at the boundary, and gate-off/no-client answers `off`/`unavailable` honestly.

### 4.3 Auto-test hook and stored evidence (`features.autoTest`)

Behind `features.autoTest` (default off; project layers may only turn it off) and only in a trusted workspace, a successful owned `edit` call (single or `files` batch) and a successful native `write` observed through `tool_result` run the affected tests in the same tool turn. Selection uses the precomputed test map and measured adapter inventory, never a CLI: an edited test file runs its changed/created tests themselves; a code file runs its transitive tests. A missing/incomplete map triggers a bounded `ensureTestMap` update and falls back to conservative T3 widening; map failure never blocks the edit. When `features.autoTest` is off, no hook or retrieval tool is registered for the feature and every edit/write result is byte-identical to the host's.

A completed run appends exactly one deterministic line after the host's content bytes, preserving content structure, `details`, `structuredContent` and `isError`:

- code edits: `Transitive tests <passed>/<total> PASSED, detail in AT-<runId>` or `Transitive tests <passed>/<total> FAILED (<failed> failed), detail in AT-<runId>`;
- test-file edits/writes: `Test changed <passed>/<total> PASSED, detail in AT-<runId>` or `Test changed <passed>/<total> FAILED (<failed> failed), detail in AT-<runId>`.

When recycled stored passes contribute to a summary, `<passed>/<total>` includes them and the counts are extended deterministically before `, detail in`:
- passed: `Transitive tests 13/13 PASSED (12 recycled), detail in AT-<runId>` or `Test changed 5/8 PASSED (3 recycled), detail in AT-<runId>`;
- failed: `Transitive tests 12/14 FAILED (2 failed, 12 recycled), detail in AT-<runId>` or `Test changed 5/8 FAILED (3 failed, 3 recycled), detail in AT-<runId>`.

A complete native bash test command observed through `tool_result` never rewrites the bash result: a single hermetic unfiltered command records recyclable PASS state only when its report parses completely and matches the complete test map, while filtered, partial, unparseable or unknown commands record at most non-recyclable observations so an older PASS cannot be recycled over a newer failure.

The ref is deterministic per durable run id (`AT-<positive integer>`). `test_evidence` (registered only while auto-test is on and its store is open) reads that run's stored output by ref with bounded line paging and workspace ownership checks; it never re-executes a test. Full output is stored once in the auto-test SQLite WAL store's `run_details` table (bounded to 1 MiB with an explicit truncation marker) and does not depend on `features.recall` or `output.retainRaw`. Every hook run is recorded with `complete = false` and `filtered = true` whenever a selection/filter was applied, so a hook pass can never seed recyclable PASS state.

Fail-open matrix: runner timeout/cancellation, spawn/exit failure, output cap, unrecognized or incomplete report, build-only failure, no-tests report, unmatched filters, no adapter, untrusted workspace, missing workspace or unavailable store leave the host result unchanged (no PASS line) and, when a command ran, store the partial run/detail with its reason. Tests that fail with a complete parseable report do append the `FAILED` summary and store the failure. Execution has an injectable clock/runner and an internal overall deadline (default 30 s; selection budget 500 ms; map build bound 5 s) that kills the child through the shared command runner; concurrent hooks are serialized per session. The Node built-in TAP adapter attributes location-less results to a file only when the statically inventoried test name maps to exactly one selected/enumerated file (unique names); duplicate names, dynamic or unsupported name construction, out-of-selection locations and location-vs-name conflicts remain unmatched-filter parse gaps and fail open unchanged.

#### Cost-aware hook policy (T12)

`autotest` keeps every pre-T12 behavior as the default. Project layers may only tighten these settings (less execution or guidance), never widen them; `schemaVersion` stays `1`.

| Key | Values (default first) | Semantics |
|---|---|---|
| `autotest.trigger` | `all-edits`, `code-and-tests-only`, `edit-only`, `off` | `all-edits`: owned edit and observed write, never skip by file type (historical). `code-and-tests-only`: classify each changed path by source/test extension and drop docs/config/assets/lockfiles before analysis; a batch runs only when at least one file is eligible (filtered to eligible files). `edit-only`: same as `all-edits` for owned edits, skips observed writes. `off`: skip the hook entirely (no analysis, run, detail or summary). A skipped trigger records no run/detail; the outcome reason is `trigger-skipped`. |
| `autotest.scope` | `transitive`, `direct`, `depth1`, `depth2` | `transitive` keeps the historical full closure (map default depth 4). Narrowed scopes bound the reverse dependency-edge distance from changed file to test file: `direct` 1 edge (test imports changed), `depth1` <=2 edges, `depth2` <=3 edges. Uncertain closures are always kept, and e2e/unknown/config/lockfile/manifest/global-setup/generated/global-gap widening rules are unchanged, so a whole-suite widening still runs the full suite. A narrowed selection drops clean matched tests beyond the bound, records `scope` on `SelectionResult`, and adds a `scope-filtered` reason with its detail; if edge reads fail it keeps the transitive selection and records `scope-degraded`. |
| `autotest.skipWhenAllRecyclable` | `false`, `true` | Default `false` keeps the historical path: recycled passes still create a new filtered run/detail with the `(N recycled)` summary and never seed a new recyclable pass. When `true`, if every selected target is recyclable from complete unfiltered hermetic runs (no uncertain, failure, mixed or widened target), the hook returns unchanged with reason `all-recyclable` and creates no new run, result rows, detail or summary; the complete stored PASS stays reusable for later identical edits. Any mixed, changed-input, failure, uncertain or widened selection executes the non-recyclable remainder and records the run as before. |
| `autotest.maxHookMs` | `30000` (1..300000) | Overall hook execution deadline; runtime clamps to a positive integer <=300000 ms. Exceeding it aborts the child and fails open unchanged with reason `timeout` and the partial run/detail recorded; selection (500 ms) and map (5 s) budgets stay separate. |
| `autotest.noRerunGuidance` | `false`, `true` | Default `false` emits nothing. When `true` and `features.autoTest` is on, the session registers one `before_agent_start` handler that sets the fixed <=200-byte section `pi_code_intelligence_autotest` via `systemPromptOptions.sections` (never overwriting other sections, skipping forced prompts, idempotent/stable bytes, no new prompt file). Feature off or flag false leaves prompt bytes and the event untouched. |

The default summary format is byte-identical to the pre-T12 contract. Non-default policy/scope selections keep the same summary line and record `Auto-test policy: trigger=... scope=...` (plus `skipWhenAllRecyclable=true` or `Scope: ...` when applicable) only in stored run detail; default runs add no line. `all-recyclable` and `trigger-skipped` never produce a summary line. **Warning:** non-default `autotest.trigger` and `autotest.scope` values trade cost against coverage and can miss tests that the default transitive/all-edits policy would run; they are opt-in policy experiments and must be measured with the mutation oracle and session/benchmark data (owner T10) before any adoption. `triggerThrottleMs`/`maxHooksPerTurn` are intentionally omitted until measurements justify them.

#### Scoped map gaps and incremental map rules (T8b)

Map gaps are classified in `lib/autotest/graph/gaps.ts`: global workspace gaps widen selection to the whole suite, local file gaps are scoped to the tests whose dependency closure includes the gapped file. Unknown gap codes and file-less gaps are treated as global conservatively.

| Gap class | Codes | Selection/recycling effect |
|---|---|---|
| Global workspace/build/config | `file-walk-limit`, `adapter-enumeration-incomplete`, `go-mod-missing`, `tsconfig-unparseable`, file-less/unknown codes | `metadata.complete=false`; whole-suite widening with `map-incomplete`; no recycling |
| Local extraction/parse | `unsupported-language`, `read-error`, `oversized-file`, `dynamic-import`, `dynamic-require`, `unresolved-import`, `unresolved-path-alias`, `dynamic-python-import`, `unresolved-module`, `unresolved-local-package`, `dynamic-subtest`, `parse-error`, `rust-module-unresolved`, `rust-include-unresolved`, `missing-dependency` | Scoped to the changed file and tests whose closure includes it; tests with that file in their closure are marked `uncertain` and are always selected but never force unrelated tests to widen |
| Local closure uncertainty | `test-file-missing`, `max-depth-exceeded`, `max-dependencies-exceeded` | Mark only the affected test `uncertain`; always selected; never recycled |

Rules: a changed file unrelated to any local gap keeps clean-closure tests filtered and recyclable; a test with any local gap or exceeded closure bound is always included in every selection query and is rejected by the recycle query with `uncertain-closure` (a complete bash run never seeds a recyclable PASS for it); editing the gap file or a dependent test selects that closure without widening to the whole suite; global gaps, config/lockfile/manifest/global-setup/snapshot changes, generated files, e2e/unknown test kinds and no-match changes still widen conservatively. Changing or adding an `unsupported-language` file always widens the whole suite explicitly with the `unsupported-language` reason (S7), even when tests depend on it; `unsupported-language` remains a file-local gap for dependency closures, not a workspace build gap. Go dynamic `t.Run` names are recorded as file-local `dynamic-subtest` gaps scoped to the tests whose closure includes that test file (`uncertain`, always selected, never recycled) instead of widening unrelated changes; a change with no matched tests still widens through `no-matched-tests`. Rust enumeration finds nested `tests/<target>/...` integration tests and line-doc-comment doctests (doctests run as a separate `cargo test --doc` plan); string/comment literals are ignored, real `include!` macro expansion remains a global `adapter-enumeration-incomplete` gap, and mixed unit+integration selections include unit targets (`--lib`/`--bins`) alongside `--test <target>` so unit tests are never dropped. Nested Go modules resolve the nearest ancestor `go.mod`, so only a truly missing module directive is `go-mod-missing`.

`ensureTestMap` updates incrementally whenever the map fingerprint (adapter set, graph version, env, config/input hashes) is unchanged and `changedFiles` are provided. Incremental updates read only changed file/gap/edge rows plus reverse dependency queries (`map_test_dependencies.file_path`), re-extract only changed or gap-resolution files, re-enumerate tests only when a test file, added/deleted file or Rust source may change the inventory, recompute closures only for affected tests, and apply targeted SQLite upserts/deletes in one transaction (`applyTestMapChanges`); file additions also reconcile deleted map paths for rename detection. Deleted/renamed files, new/deleted tests, changed gap status and local uncertainty are handled without a full rebuild; config/env/fingerprint changes, adapter/graph-version changes, invalid paths or forced rebuilds still rebuild fully. Schema v4 adds per-test `uncertain`/`uncertainty` columns (schema mismatch rebuilds). Incremental results are covered by a differential test against a fresh full rebuild.

Hook execution analyzes the workspace once per edit and passes the detected adapters, enumeration and hashed fingerprint inputs into `ensureTestMap` and `selectTests`. A bounded per-workspace cache reuses that analysis across edits only while adapter identity, directory-walk version, config-like changed paths, fingerprint file mtime+size/ctime stamps, env fingerprint and test-file content invalidation all match; test/config/add/delete changes invalidate eagerly. File hashing uses an in-memory mtime+size+ctime+inode stamp cache (unchanged files are not re-read). Recycling reads map metadata and only the selected tests' map records through a targeted bounded query, never a full snapshot reload.

## 5. Workspace and persistence

Git commands: `rev-parse --show-toplevel`, `--git-common-dir`, `--git-dir`, `worktree list --porcelain` (validate exact flags/support and parse paths safely). Workspace identity = canonical checkout root + common dir identity (non-Git canonical root); branch is metadata only (`lib/workspace/identity.ts`). Index identity also includes provider/version/schema/config and graph scope.

Revision identity includes current HEAD plus dirty/staged/untracked inventory or provider generation and content hashes; HEAD alone is not freshness. Use stat/hash reconciliation with bounded watcher/debounce; mark dirty after edits, writes, Bash mutation, external changes, checkout, delete and rename. Watchers are hints, not correctness proof. Revalidate relevant files before delivery (`lib/workspace/source.ts`); if freshness can't be established, synchronize within deadline or degrade. Respect ignore policy and report unindexed paths.

Index lifecycle states: `missing`, `preparing`, `ready`, `dirty`, `syncing`, `degraded`, `failed`, `closed`. Acquire per-workspace leases/locks, prevent simultaneous init, cancel waiters, handle stale locks with validated ownership. Reuse safe provider daemon for same checkout. Start lazily or selectively warm active worktree, not every listed checkout.

Safe seeding P1: use documented consistent snapshot/backup or provider export, lock/reconcile target, confirm identity/schema/version/config; never raw-copy live WAL DB, never share mutable DB between worktrees. If unsupported, full rebuild. Garbage collect only owned unleased artifacts after grace and verification. Limit memory/disk/concurrency and shut down owned resources only.

**CIE worktree indexes.** CIE resolves each worktree to its exact canonical root, keeps a per-worktree manifest over content-addressed facts shared across the repository's worktrees, and never spawns an external index binary. A terminal CIE outcome is reported honestly; textual fallback remains available. Request-local status reuse, CLI version gates and managed external-index stores do not apply. Multi-language syntax facts persist in the same `blob_facts` store (slice 4; keyed by content hash + parser `cie-multilang-syntax`/`v1` + kind `multilang:<grammar>:<tier>`; JS/TS fact keys untouched): a validated hit is served by the provider's `attachMultilang` without loading the backend or reparsing; parser failures persist honestly as failures, `grammar-unavailable`/textual-candidate fallbacks are never persisted, and corrupt or over-large (`payload-too-large`, 8 MiB default) payloads surface as named gaps with an honest reparse fallback.



SQLite schema/migrations defined in [Data contracts](../contracts/DATA_CONTRACTS.md). Use transactions, parameterized queries, WAL on suitable local FS, bounded busy timeout, unique keys, monotonic schema version and recoverable migrations. Detect unsupported FS and fall back to supported local location or disabled persistence; don't assume network FS locks. Blob store for large outputs using content hash and atomic writes, scoped ownership and retention. Protect permissions; no raw output storage by default outside bounded opt-in retention; redact or omit secrets if policy disallows retention.

Do not promise full recall for uncaptured/expired/redacted content. Store operation identity hashes and metrics without raw prompts/code. No secrets in telemetry. A documentation index, if it ever exists, is a separate table set in the same per-checkout database, owned by the knowledge provider and gated by its own feature flag; it never stores document text for a different checkout and never participates in `recall` identity.

## 6. Configuration, observability, resilience

Configuration layers, highest precedence first:

| Layer | Location | Rule |
|---|---|---|
| Session override / flag | session | Highest. |
| Project | `.pi/code-intelligence.json` | Trusted according to host. |
| Global | effective Pi agent home (`getAgentDir()`), see [ADR-0006](adrs/0006-session-recall-store.md) | Base layer. |

Validate unknown keys and version; reject invalid rather than guessing. User commands in [Tool contracts](../contracts/TOOL_CONTRACTS.md). Role identity explicit flag/launcher env/adapter then config mapping/default; never infer arbitrary identity from prompt text. Profile policies independent from prompt text. Model mapping exact provider/model IDs, default universal; do not assign based on parameter count. Hard safety policies cannot be relaxed by repository config.

Tool ownership settings apply at boot/reload and may require restart. Feature flags allow independently disabling graph, output, prefetch, prompts, deltas, etc. Defaults: safe output, universal profile, no execution reuse, no aggressive transformations, no experimental provider, optional prompt sections. Enable adaptive policies after gates. Non-code retrieval follows the same rule: its own flag is off by default, and while it is off the `explore` schema, its description and every native tool contract are byte-identical to the current release.

Observability: record per call, parent call, session, workspace, role/model identifiers (local), provider latency, normalization time, bytes/token estimates, visibility decision reason, fallback/error code, cache hits, result state, actual execution count, index generation. Avoid duplicate counting nested calls; separate model calls/backend calls/CLI execution. `doctor` shows effective loadout, tools origin, compatibility caps, prompts, storage/index state, config source and active optimizations. Never display secrets.

Token ledger (slice 5, additive, telemetry-only): an event may carry `tokenLedger` entries `{kind: section|provider|tool, name, deliveredBytes, estimatedTokens, cacheReadTokens?, cacheWriteTokens?}` (max 8 per event, sanitized at the recorder edge; absent on pre-existing events). Aggregation (`aggregate.ledger`, `lib/telemetry/ledger.ts`) totals delivered bytes and labelled bytes/4 estimates plus reported-only cache totals per kind/name, caps distinct keys at 64 with overflow counted in `omittedKeys`, and is reported by `doctor` when entries exist — never enforced as a cutoff. The remaining Context Engine gates (`features.plannerBudgets`, `features.projectContext`, `features.staticAnalysis`; slices 1–3) all default off and are tighten-only in project layers: while off, shipped budgets, prompt bytes and the structural verification wrapper are unchanged exactly; `projectContext` adds language-neutral project/git discovery to the stable prefix (rules, detected ecosystem commands, and changed files labelled `textual-fallback` in the prompt path — no CIE facts are built for a prompt turn, so no symbol identity is claimed there; semantic diffs exist only in the API with CIE facts plus a non-textual tier) and a fingerprint-keyed session cache (HEAD + status + bounded dirty-content hash + workspace root; truncated/over-cap fingerprints are incomplete and uncached); `staticAnalysis` adds honestly-labelled normalized diagnostics from captured output — and, with `projectContext` also on, from the detected lint command only (bounded, no shell; build/test never auto-run) — and widens verification to labelled claims. Slices 0–7 are implemented; slice 8 is deferred.

Provider-response observability (harness-insights T2, local only): when `telemetry.enabled` is on, composition observes the pinned Pi 1.10 assistant stream and records exactly one bounded `provider-response` telemetry event per completed response — real provider token usage (`input`, `output`, `cacheRead`, `cacheWrite`, `cacheWrite1h`, `reasoning`, `totalTokens` from `AssistantMessage.usage`, each only when the host reported a finite non-negative value), TTFT from turn/request start to the first actual content on `message_update` (a non-empty text/thinking/toolcall delta or a completed non-empty block/tool call; an empty block start or an aborted empty block is not a token and leaves TTFT unreported), and turn duration when a `turn_start` was observed. Cost source is honest by construction from pinned fields and describes the total only: `provider-reported` only when `usage.cost.totalFromProvider` is true with a usable total, `catalog-estimated` for Pi's catalog-derived total, `unknown` whenever there is no usable total (including component-only costs); the tool-side `bytes/4` estimate remains labeled `not-billing` and is never merged into provider numbers. No content, prompts, tool arguments, provider/model names or error text are read; aborted/error/length responses record their outcome with a reason code, and a response whose `message_start` was never observed records nothing rather than a fabricated duration. Persisted rows are integer counts/durations plus a cost-source presence row (see [Data contracts](../contracts/DATA_CONTRACTS.md)); exact cost totals are session-local for `doctor`, which prints compact provider response/token/cost/TTFT lines and unreported counts only when responses were recorded. With telemetry on but no emitting tool arm, the recorder is memory-only and opens no store; there are no exporters, network calls or global-state changes, and disabled telemetry is a complete no-op.

All async paths support AbortSignal and bounded deadline; cancel subprocesses owned by plugin and clean temporary files. On optimization failure return available original host result; on denied operation do not bypass. Unit and integration fixtures verify this behavior before paid benchmarks.

## 7. Open questions

- **`before_provider_request`.** §1 lists this event as "if supported"; the event list [ADR-0003](adrs/0003-pi-1-8-host-contract.md) observed on the pinned host does not include it, so the row stays a hypothesis until a probe records it, and no behavior depends on it yet. TBD (owner: jonasotoaguilar).
- **Node floor for `node:sqlite`.** §3.6 records FTS5 as unverified on the declared floor, 22.19, because that runtime was never observed (plan §11, F04); plan correction 3 keeps raising the floor as the fallback. Which way to resolve it is the owner's call when the index is ever built. TBD (owner: jonasotoaguilar).
