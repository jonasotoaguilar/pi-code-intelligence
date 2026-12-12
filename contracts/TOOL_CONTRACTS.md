---
title: Agent-facing tool and configuration contracts
owner: jonasotoaguilar
sources:
  - contracts/*.ts
  - lib/pi/tools/*.ts
  - lib/pi/commands/*.ts
  - assets/prompts/**
verified: 633b2b7
status: draft
---

# Agent-facing tool and configuration contracts

Proposed normative behavior. This document is the contract this package wants the agent to see; a field marked P1 or EXP ships only behind its flag, and nothing here is evidence that the pinned host supports it until it is copied from the host rather than guessed.

Rules that apply to every contract below:

- **Host fields are copied, never guessed.** Pi native schema fields, descriptions, factories and result types must be copied from the pinned public host version in SPIKE-01 ([plan section 2](../docs/IMPLEMENTATION_PLAN.md#2-technical-spikes--executable-proofs-before-feature-development)).
- **Proposed versus shipped.** Types below specify our additions; the shipped `explore` description lives in `contracts/tools.ts` and the shipped config schema in `contracts/config.ts`.
- **English only.** All names and messages are English.
- **One schema source.** Maintain the schemas in `contracts/tools.ts` and derive TypeScript types from them.
- **No alternative function-call serialization.**
- **Requirement IDs.** `A-02`, `A-03` and `B-07` are defined in [PRD section 5](../PRD.md#5-functional-requirements); P1 and EXP follow the [PRD release policy](../PRD.md#4-release-policy).

## Contents

| Section | Answers |
|---|---|
| 1 | Which tools exist and how each one is delivered |
| 2 | Input schema, description and examples per tool |
| 3 | What a result must look like to the model |
| 4 | Prompts, profiles and role policies |
| 5 | Configuration schema and precedence |
| 6 | Commands and diagnostics |

## 1. Tool inventory

| Name | Strategy | Default exposure | Semantics |
|---|---|---|---|
| explore | new | direct; registered only when `features.explore` is on (default off) | structural/hybrid evidence; read-only. With the content selector enabled: code, documentation and configuration |
| recall | new | direct; registered when the session store opens, which needs `features.recall` (default off) | stored result, read-only, no execution |
| read | native-compatible replacement where authorized | direct | exact source, optional symbol/outline/batch |
| grep | native-compatible replacement where authorized | direct | exact textual search, optional grouped/structural view |
| bash | native augmentation, owned wrapper if required | direct | original command executed once, capture/normalize |
| edit/write | preserve native; observe and invalidate | existing permission | actual mutation only as host authorized |
| find/ls | preserve native; metadata and safe augmentation | direct | native filesystem semantics |
| codemode | preserve existing host | existing exposure | programmatic tools with same policy |

### 1.1 Delivery rules

- **No new admin surface initially.** No public index, daemon, cache admin or pattern-writing tool; admin operations use user commands.
- **Two clients, one contract.** Direct and programmatic outputs must remain compatible.
- **Never advertise what the role cannot call.** The role may not have all tools; do not inject guidance referring to unavailable tools.
- **Augmented mode adds no parameters.** A loadout hook changes descriptions only ([ADR-0003](../docs/adrs/0003-pi-1-8-host-contract.md)), so `read` symbol/outline/batch and `grep` `contextMode` exist only in replacement mode, and guidance must not mention them otherwise.

### 1.2 One selector, no second tool

Documentation and configuration — together, non-code evidence — are reached through `explore.content`, the `read` `section`/`key` selectors and `grep` annotations, never through a new tool name. Every capability in this document that depends on a feature flag is published only while the flag is enabled:

| While the flag is | The published contract is |
|---|---|
| on | the parameter, a description that names it, and matching guidance |
| off | no parameter in the schema, a description byte-identical to the shipped one, and no guidance that mentions it |

Tool metadata is part of the model-visible prompt prefix, so declaring a parameter that is not honoured, or rewording a description for a disabled feature, would invalidate prompt caching and mislead the caller for no benefit.

## 2. Tool schemas, descriptions, examples

### explore

Description (shipped, selector disabled): Find code implementations, callers, dependencies, execution flows, and affected files. Returns relevant source code and precise locations. Use to understand how code works or where to implement a change. Prefer it over grep and read for who calls something, what a change breaks, or how a request flows across files: one structural query replaces several text searches.

Description (only when the content selector is enabled, one short sentence added): the same text plus "Documentation and configuration are searched when specified or when they carry relevant constraints; use `content` to restrict the search." Do not publish the second wording while the selector is disabled.

```ts
interface ExploreInput {
  query: string; // required; nonempty natural language, name or literal
  scope?: string; // workspace-relative path or directory; restricts retrieval
  content?: "auto" | "code" | "docs" | "config" | "all"; // P1, declared only when enabled
}
```

| Value | Selection contract |
|---|---|
| `auto` | Candidate default, subject to evaluation (B-07): deterministic selection from the four-step routing; code-first for structural questions; a documentation-only or configuration-only request may bypass the structural provider |
| `code` | Primary evidence restricted to source code; structural provider when the index is usable, textual fallback otherwise |
| `docs` | Primary evidence restricted to documentation and written specifications; no graph query just to fill the answer |
| `config` | Primary evidence restricted to configuration, manifests and structured technical settings |
| `all` | All eligible kinds inside the same candidate, item and token budgets; not an exhaustive dump and never an excuse to attach irrelevant prose |

Rules for the selector:

- Explicit selection outranks automatic routing and narrows provider calls; a cross-kind relationship may appear as a reference with its kind, but an unselected body is never retrieved silently.
- `scope` still restricts retrieval and still grants no permission.
- `content` with an unknown value is rejected by schema validation, not coerced.
- Before B-07 reports, an omitted `content` behaves as `code`; `auto` becomes the default only when the pilot supports it, and it is the only value whose default is provisional.
- Every result item carries its content kind and extraction provenance, so a documented constraint is distinguishable from code.
- Unsupported, unindexed, no-match and provider-failure states stay distinct.

Examples: `explore({query:"How does session refresh work?"})`, `explore({query:"Where is get_subscription_usage handled?",scope:"lib"})`, `explore({query:"retry limits",content:"docs"})`, `explore({query:"workers.permissions",content:"config"})`. Query may be a protocol string or literal not a symbol; text fallback is essential.

**Query shape:** an optional small intent enum (`locate`, `flow`, `impact`, `guide`) is experimental, not initially public.

**Internal modes:** locate, inspect, flow, impact, guide, examples, tests, changes, diagnose, overview. Bound depth, time, candidate and token budgets internally; do not expose ten knobs.

**Result shape:** return primary implementation/contract/caller/test groups as relevant, exact snippets when required and limits/provenance.

**Empty result:** no matching evidence within scope or coverage; it is not proof of absence.

**Non-code results:** when non-code evidence is included, its group label states the kind (for example `Documented constraint`, `Configuration`) and the result text separates code facts from documented claims.

```text
Primary implementation: src/auth/session.ts:42-68 — validateSession
[exact source when needed]
Caller: src/api/middleware.ts:88-104 — requireSession
Contract: src/auth/types.ts:12-25 — SessionResult
Test candidate: tests/auth/session.test.ts:120-154
Unresolved: dynamic middleware registration; static analysis incomplete.
```

### read

Description: Read exact file contents. Read a known file, line range, named symbol, outline, or multiple targets when supported. Use explore to discover code relationships.

Preserve host path/range/image/binary/truncation/error behavior for all existing valid inputs. Add a discriminated extension only when the plugin owns registration. Candidate additions:

```ts
type ReadExtension =
  | { path: string; symbol: string }
  | { path: string; mode: "outline" }
  | { path: string; section: string } // Markdown heading selector, replacement only
  | { path: string; key: string } // JSON Pointer for JSON; key path for YAML/TOML, replacement only
  | { targets: Array<{ path: string; symbol?: string; offset?: number; limit?: number }> };
```

Section and key selectors (P1, A-02 extension) are additive and replacement-only:

- `section` selects one Markdown section by heading text, qualified by its heading ancestry when the title is duplicated (`"Provider boundaries"` under `"3. Runtime"`), and returns the exact current bytes of that section including its heading line. Setext headings, fences, frontmatter and CRLF are handled as source text; a heading that matches nothing returns the available candidates rather than the whole file.
- `key` accepts a JSON Pointer ([RFC 6901](https://www.rfc-editor.org/info/rfc6901/)) for JSON so nested selection has one documented meaning: `/scripts/test`, `/items/0/name`, with `~0`/`~1` escapes. A top-level literal key is the same syntax expressed as `/key`; the selector never silently accepts two interpretations of one string. YAML and TOML accept their own documented key path (dotted map keys, array indices); a rule that cannot be stated unambiguously is rejected with a correction and the exact supported form.
- The returned text is the original bytes of the selected unit, never re-serialized configuration, a generated summary or a normalized object. Duplicate keys, a missing path, an ambiguous heading, a binary or oversized target and an unsupported format return a native-style error with the actionable correction; they never fall back to returning an unrelated range.
- `section` with `key`, `symbol`, `mode`, `offset`/`limit`, `targets`, or an image path is an invalid combination and is rejected before reading. In augmented mode these parameters do not exist: a hook may report the precise location of a section or property so that an ordinary `read({path, offset, limit})` fetches it, and must not imply that the parameter is available.

Rules for a read:

- Use native offset/limit semantics, including the 1-based convention if it applies.
- Validate mutually exclusive combinations; `symbol` and range on a single target must not be interpreted ambiguously.
- Batch count/size limits with per-target status; do not abort successful reads because another target failed.
- Return exact current code, never summaries as edit anchors.
- Outline labels are inferred or partial; `read({path})` stays exact even if previously seen.
- If the symbol is ambiguous, return candidates with qualified names and ranges.
- If the index is unavailable and the symbol cannot be reliably resolved, give an explicit fallback, never a fabricated source location.

### grep

Description: Find exact text or regex matches in files. Optionally group matches by symbol or return related source context. Use explore for structural relationships and flows.

Keep native parameters, regex dialect, ignore/filter/glob/context/limit semantics. Candidate extension: `contextMode?: "symbol"` (not `context` if the host already uses a numeric context field), and `patterns?: string[]` in an explicit batch form. Resolve names against actual native schema; do not shadow existing fields. Exact search remains default. For enhanced mode, preserve all native match evidence within requested limit; report original count/limit and explicit ranking/omissions, no false exhaustiveness. Example `grep({pattern:"validateSession",path:"src",contextMode:"symbol"})`. If graph cannot resolve relationship, report exact match without claimed caller/definition. Machine-readable records retain source locations.

Annotation policy for non-code matches (P1, A-03 extension): an explicit enhanced view may add, beside an unchanged match line, the heading ancestry of a Markdown match or the verified key path of a configuration match (for example `docs/ARCHITECTURE.md:120 — under "3. Runtime component model"` or `package.json:18 — /scripts/test`). Annotations are metadata derived from the same bytes. They:

- never replace, reorder away or hide a match;
- never change the requested limit;
- never turn an exhaustive search into a ranked subset;
- never claim a document is authoritative.

When the annotation cannot be verified (fallback text format, stale file, parser failure, ambiguous heading), the match is returned without annotation. Native `grep` in augmented mode is not changed; any enrichment there is an additional labeled section, not an annotation inside the native result.

### bash

Description: Execute shell commands, tests, builds, Git operations and scripts. Use explore to understand code relationships, grep for text search and read for exact source when those tools suffice.

**Preserved:** native schema unchanged initially; command bytes, cwd, env, timeout, signals, stream updates, exit/error and side effects preserved. All scripts, including independent batches, conditional lists, pipelines and unknown constructs, execute unchanged once.

**Normalization:** recognized standalone commands and reliably attributable mixed reports may be normalized after execution; no silent external optimizer substitution or command rewrite, and equivalence-proven routing stays experimental. If an owned wrapper is required for pre-truncation capture, test native equivalence.

**Status reporting:** preserve aggregate exit status and label per-operation status as reported or unknown unless host-verified. A result with nonzero exit, unknown exit, cancelled or timed out must say so. Return actual current totals and a recall reference only when stored and authorized, and do not claim to have full stdout/stderr when native truncation has occurred. See [Shell specification](../docs/SHELL_EXECUTION.md).

**Non-code enrichment:** document and configuration search output is enriched through the existing conservative command classification after execution only: a recognizable documentation or configuration search may gain a short labeled note (heading ancestry or key path for the paths it matched), and no part of the script is intercepted, split or re-executed.

### edit, write, find, ls

No schema change initially. Use exact native matching/edit/write behavior, no implicit source mutation or retry. Invalidate affected caches after actual changes; uncertain partial writes mark dirty. `find`/`ls` retain exact scopes, ordering/limits as requested. Optional structured hints must be separated from native results. Line-anchored reference and semantic edit are gated experiments.

### recall

Description: Retrieve previous tool output by result ID without rerunning the command. Use to inspect omitted details or recover a full captured result.

```ts
interface RecallInput {
  id: string;
  query?: string; // optional literal or supported indexed query; label semantics
  offset?: number; // 1-based line offset, if textual
  limit?: number; // bounded lines/bytes according to configured cap
}
```

Default retrieves a bounded first page of stored available content, not an unbounded log. If query present, return exact matching lines with offsets and context; do not summarize as original.

Every page returns:

- record timestamp, original operation label and exit state
- capture level, pagination and omitted ranges

Rules: no cross-session or cross-workspace access without explicit handoff and policy; never rerun; missing, expired, denied and partial result states are explicit. A recall read is not evidence that current filesystem or tests are unchanged.

## 3. Model-visible result semantics

Compact structured text is default, not a proprietary grammar. Internal data is typed; `content` is model text, `details` metadata, `structuredContent` only if host and schema support. Do not alter programmatic data semantics via a hook; update output schema-consistent structure or skip optimization. No unverified `exit 0`. Use predictable labels: Execution, Result, Current total, Changes, Evidence, Limitations, Recall. Raw identifiers/paths/diagnostics exact. Include provenance for added graph evidence.

```text
Execution: SUCCESS (exit 0)
Result: UNCHANGED — the command ran again.
Current: 8 commits; new: 0.
Same result as R7k3m9-001.
```

```text
Execution: SUCCESS (exit 0)
Result: CHANGED compared with R7k3m9-002.
Current: 8 commits; 2 new, 6 unchanged; 2 left the requested window.
New (newest first):
  c92a31b Fix expired tokens
  d82b17c Add regression tests
```

```text
Execution: FAILED (exit 1)
Result: CHANGED compared with R7k3m9-010.
Tests: 100 total, 98 passed, 2 failed.
Resolved: 3; new failures: 0.
Current failures:
  tests/session.test.ts:128 — logoutSession — [exact diagnostic]
  tests/token.test.ts:91 — invalidToken — [exact diagnostic]
Recall R7k3m9-011 for captured details.
```

Rules for result state and labels:

- Keep current failures visible when necessary even if already seen; a changed diagnostic is modified evidence.
- No implication that missing detail is a success.
- A partial result uses explicit `Partial: ...` and no definitive total if unknown.
- `FULL` refers to presentation baseline, not capture completeness.
- `REUSED` (experimental) explicitly states the command was **not executed**, and its proof/revision.
- In explicit profile use full sentences; concise profile still preserves execution and totals.
- Non-code evidence carries its kind and extraction state in the label: `Documented constraint`, `Configuration`, `Reference`, or `Unstructured text`, with `Partial:` inside a section that was cut and `Conflict:` when a document and the code disagree (both locations, no resolution).

Incremental form (`features.incrementalResults`, off by default). When this session has already
rendered the same operation fingerprint, a capture may be presented against that baseline:

```text
Execution: SUCCESS (exit 0)
Result: CHANGED compared with R7k3m9-001 (capture complete; new failures: 2, fixed failures: 0, modified failures: 1, unchanged failures: 1).
Current: tests 6 total, 2 passed, 4 failed, 0 skipped, 0 todo; test files 2 total, 0 passed, 2 failed.
New failures (2):
…
Not omitted: 1 item is unchanged and not repeated above; nothing here claims that unlisted content is absent, and the complete captured form is one recall call away (R7k3m9-011).
Recovery: the complete captured form is available for this session only (raw retention is off).
Recall: R7k3m9-011 for the exact captured output.
```

Rules for the incremental form:

- **Three separate axes.** `Execution:` states the call, the result line states `capture <completeness>`, and `Result: UNCHANGED|CHANGED compared with <recall id>` states the comparison. A partial or unknown capture is never rendered as complete.
- **What changed is named; what did not is stated.** `Current:` always states the current totals, every added or modified item is named with its exact content, and `Not omitted:` says that unlisted items are unchanged — never absent. A departure from the capture is stated as absent from *this capture*, with why it is gone left unobserved.
- **`Repetition:`** states a previous render of the same operation only when this session recorded one, once per result.
- **No comparison, no delta.** A different operation, record kind or format, a partial or unknown capture, or a delta that is not cheaper than the full form renders the full result instead.
- **Not a visibility claim.** The delta compares two stored captures of one operation; it never asks what the model received, and omission of delivered evidence stays disabled ([ADR-0010](../docs/adrs/0010-context-visibility.md)).
- **One recovery path.** `recall` with the id the result names returns the complete stored form, whatever the flags, the visibility registry or the comparison says.
- **Output profile.** `output.mode: raw` emits no delta, `output.maxDeltaChain` bounds consecutive deltas before a full refresh, and `output.retainRaw`/`retentionDays` decide what `Recovery:` may claim.


Error example: `Symbol "validate" is ambiguous. Matches: src/auth.ts:42 validateSession; src/token.ts:18 validateToken. Supply a qualified symbol or path.` Do not require extra tool calls for a simple actionable correction.

## 4. Prompts and profiles

Rules for prompts and profiles:

- **Assets.** Private draft assets in [assets/prompts](../assets/prompts/); they are not automatically exposed as Pi prompt templates.
- **Composition.** Global instructions only include active features; role guidance is independent of execution policy; the system section identifier is stable, with no append-to-full-prompt replacement.
- **Profiles.** `universal` uses no extra model-specific text; `explicit` and `concise` are optional output policies, and model instructions are added only when needed.
- **Budget.** Measure token/behavior impact.
- **No duplication.** Avoid duplicate guidance between descriptions, role prompts, parameter docs and results.
- **Recovery.** Put recovery instructions beside the omitted data.

Role policies:

| Role | Retrieval | Prompt purpose |
|---|---|---|
| default | selective, query-based | no assumed role |
| orchestrator | compact architecture, impact and scope | delegate focused tasks |
| explorer | structural flows and ambiguity resolution | evidence not conclusions without basis |
| worker | scoped source, interfaces, tests, errors | implement without unnecessary exploration |
| verify | actual changes, old/new relations and independent tests | never treat previous conclusions/static graph as proof |

Task intent independent of role; no permission grants. Agent mapping exact names; unknown defaults. Explicit launcher flag `--code-intelligence-profile worker` or `PI_CODE_INTELLIGENCE_ROLE` may select a role if validated; identity from adapter is optional. Model profiles exact provider/model IDs, no size-based assignment.

## 5. Configuration schema and precedence

Precedence, lowest first:

| Layer | Location |
|---|---|
| default | built-in safe values in `contracts/config.ts` |
| global | effective Pi agent home `/code-intelligence/config.json` |
| project | `.pi/code-intelligence.json` |
| session | session override or flag (highest) |

Rules, implemented in `contracts/config.ts` except where a bullet says it is still a requirement:

- **Project config must be trusted.** An untrusted project layer is ignored, and project config cannot weaken security or change ownership silently: it cannot set `integration.mode` or `integration.replaceTools`.
- **Tighten-only set.** A project layer may only turn these off, never on: `output.retainRaw`, `telemetry.includeSource`, `telemetry.includePrompts`, `features.executionReuse`, `features.explore`, `features.recall` and `features.outputShaping`.
- **Whole-layer rejection.** A layer that is invalid, or that leaves `integration` inconsistent, is discarded whole with a diagnostic while lower layers stay.
- **Session ownership.** The session layer may change ownership, flagged as restart-required by `restartRequired()`.
- **Arrays replace** rather than implicitly union, except explicit documented mapping merges; unknown keys and invalid combinations are diagnosed.
- **Persisted state (requirement).** Store `schemaVersion`, atomic updates, migrations and config source.
- **Restart.** Startup-only replacement settings require restart.

The example below represents an initial safe baseline, not all features activated.

```json
{
  "schemaVersion": 1,
  "integration": { "mode": "augmented", "replaceTools": [] },
  "providers": { "structural": "codegraph", "textual": "ripgrep" },
  "features": {
    "augmentation": false, "prefetch": false, "failureRetrieval": false,
    "changeRetrieval": false, "incrementalResults": false,
    "deduplication": false, "handoff": false, "indexSeeding": false,
    "executionReuse": false, "explore": false, "recall": false,
    "outputShaping": false, "knowledgeRetrieval": false, "knowledgeIndex": false
  },
  "output": { "mode": "safe", "maxDeltaChain": 3, "retainRaw": false, "retentionDays": 7, "maxStoreMiB": 128 },
  "prompts": { "enabled": false, "globalGuidelines": true, "roleGuidelines": true },
  "roles": { "default": "default", "routing": {} },
  "modelProfiles": { "default": "universal", "routing": {} },
  "telemetry": { "enabled": true, "includeSource": false, "includePrompts": false }
}
```

**`features.augmentation` (E02, distinct from the integration mode named "augmented").** It gates one additive annotation block per result and ships `false`: nothing has measured its effect, so it may not be promoted on trust. While it is on:

| Surface | The block states |
|---|---|
| `read`, plain | `Document <path>: section "<ancestry>"` or `Configuration <path>: key path "<path>"`, with the verified line range, the parser and the hash prefix — only when the returned range begins exactly at a unit the knowledge provider verifies |
| `read`, `section`/`key` selector | the same verified unit line for the span the selector resolved, plus at most one `Related constraint <path> line <n>: "<sentence>"` when a discovered document states a requirement the returned bytes do not carry |
| Bash | `Search:` for a capture the existing conservative classifier reads as one plain command and the existing adapter selection calls a literal search; the pipeline's own counts when it reported them, and never a second parse of the captured bytes |

Rules, implemented in `lib/intelligence/augmentation/**` and applied where this package owns the result:

- The block is delimited by `[pi-code-intelligence annotation]` … `[/pi-code-intelligence annotation]`, is bounded in lines and characters, and is appended after the native bytes, which stay an exact prefix; no match is hidden, reordered or rewritten.
- The programmatic surface is unchanged: a plain `read` keeps its native `structuredContent` and `details`, and an annotated selector result keeps the verified bytes there.
- At most one related constraint is added, it always names the file, the line and the hash it was verified against, and a requirement the returned bytes already carry is not repeated.
- `grep` is **not** annotated in `augmented` mode, and that is a limitation rather than a gap: the only additive result surface there is `details` (display-only) and every model-facing rewrite replaces `content` and drops `structuredContent` ([ADR-0012](../docs/adrs/0012-same-name-replacement.md)). Annotating `grep` would require replacing it, which `augmented` mode does not allow.

`features.explore`, `features.recall` and `features.outputShaping` are the gate flags, all `false` by default; `features.incrementalResults` gates the incremental output form and is also `false` by default; the two `knowledge*` keys exist in `contracts/config.ts` since `37afcef`, are validated, default `false` and are tighten-only (`PROJECT_TIGHTEN_ONLY_PATHS`).

**`read` `section` and `key` (opt-in replacement only).** These selectors exist only when the host runs with `integration.mode: "replacement"`, the name `read` is listed in `integration.replaceTools`, and the pre-registration environment gate of [ADR-0012](../docs/adrs/0012-same-name-replacement.md) allows it; under the default `augmented` mode the native `read` is untouched and the selectors are not declared. With the selector present, `path`/`offset`/`limit` keep exactly the host's semantics and the host's own result shape, `section` addresses a Markdown section (duplicate headings by ancestry) and `key` addresses a JSON Pointer or a documented YAML/TOML key path, and both return exact current bytes or a refusal that names the conflict or the stale span. `offset`/`limit` together with a selector, both selectors at once, a `section` on a non-Markdown file and a `key` on code are rejected. `grep` is not replaced.

`features.knowledgeRetrieval` (P1) enables the `explore.content` selector, the `read` section/key selectors and `grep`/Bash annotation; `features.knowledgeIndex` (EXP) enables the per-checkout documentation index and requires `knowledgeRetrieval`. Both follow the existing conventions in `contracts/config.ts`: booleans under `features`, default `false`, unknown keys rejected, mapping objects merge by key and arrays replace, and a project layer may only turn them **off** — they join the tighten-only set above. Neither flag is restart-only; the selector is part of `explore`'s own registration, so a change takes effect on the next registration without changing another extension's metadata. The index flag additionally requires the FTS5 probe from SPIKE-07 ([ADR-0011](../docs/adrs/0011-knowledge-retrieval-feasibility.md) observed it on Node 22.23.4 and 26.8.1; 22.19.0 remains unverified) and a passed B-07 result; enabling it without both is diagnosed as unsupported rather than silently ignored.

When enabled and validated, replacement examples use `replaceTools:["read","grep","bash"]` with explicit ownership preparation. Do not assume augmented mode means schemas changed: `additive` adds tools with no modifications, `augmented` adds hooks and `replacement` is explicit per-tool opt-in; conflicting mode/list combinations are rejected or a precise migration is documented, and the mode definitions are owned by [Technical spec §1.1](../docs/TECHNICAL_SPEC.md#11-registration-and-replacement). Raw capture retention is off by default; a bounded ephemeral session store may support recall during the session subject to policy, otherwise report unavailable. Adaptive output/deltas are enabled only for validated adapters. CLI tools and backend setup remain user-owned.

## 6. Commands and diagnostics

`doctor` is registered today; the remaining subcommands are proposed. Implement them as one registered command with subcommands: `/code-intelligence`, `doctor`, `tools`, `profiles`, `prompt`, `indexes`, `metrics`, `cache`.

- The TUI shows the effective config source, active role/model, ownership, index status, feature flags and restart requirements.
- `doctor` is read-only by default.
- Destructive cache/index cleanup or configuration changes need explicit confirmation.
- Headless RPC never opens a UI automatically.
