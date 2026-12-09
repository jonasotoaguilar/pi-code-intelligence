# Agent-facing tool and configuration contracts

Proposed normative behavior; actual Pi native schema fields, descriptions, factories and result types must be copied from the pinned public host version in SPIKE-01, not guessed. Types below specify our additions. All names and messages are English. Maintain one schema source in `contracts/tools.ts` and derive TypeScript types from validated schemas. No alternative function-call serialization.

## 1. Tool inventory

| Name | Strategy | Default exposure | Semantics |
|---|---|---|---|
| explore | new | direct | structural/hybrid evidence; read-only. With the content selector enabled: code, documentation and configuration |
| recall | new | direct initially; deferred candidate | stored result, read-only, no execution |
| read | native-compatible replacement where authorized | direct | exact source, optional symbol/outline/batch |
| grep | native-compatible replacement where authorized | direct | exact textual search, optional grouped/structural view |
| bash | native augmentation, owned wrapper if required | direct | original command executed once, capture/normalize |
| edit/write | preserve native; observe and invalidate | existing permission | actual mutation only as host authorized |
| find/ls | preserve native; metadata and safe augmentation | direct | native filesystem semantics |
| codemode | preserve existing host | existing exposure | programmatic tools with same policy |

No public index, daemon, cache admin or pattern-writing tool initially. Admin operations use user commands. Direct and programmatic outputs must remain compatible. In augmented mode, original tools do not support added parameters (a loadout hook changes descriptions only, see ADR-0003): `read` symbol/outline/batch and `grep` `contextMode` exist only in replacement mode, and guidance must not mention them otherwise. The role may not have all tools. Do not inject guidance referring to unavailable tools.

One selector, no second tool. Documentation and configuration are reached through `explore.content`, the `read` `section`/`key` selectors and `grep` annotations, never through a new tool name. Every capability in this document that depends on a feature flag is published only while the flag is enabled: while it is disabled the parameter is absent from the schema, the description is byte-identical to the shipped one, and no guidance mentions it. Tool metadata is part of the model-visible prompt prefix, so declaring a parameter that is not honoured, or rewording a description for a disabled feature, would invalidate prompt caching and mislead the caller for no benefit.

## 2. Tool schemas, descriptions, examples

### explore

Description (shipped, selector disabled): Find code implementations, callers, dependencies, execution flows, and affected files. Returns relevant source code and precise locations. Use to understand how code works or where to implement a change.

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

Explicit selection outranks automatic routing and narrows provider calls; a cross-kind relationship may appear as a reference with its kind, but an unselected body is never retrieved silently. `scope` still restricts retrieval and still grants no permission. `content` with an unknown value is rejected by schema validation, not coerced. Before B-07 reports, an omitted `content` behaves as `code`; `auto` becomes the default only when the pilot supports it, and it is the only value whose default is provisional. Every result item carries its content kind and extraction provenance, so a documented constraint is distinguishable from code. Unsupported, unindexed, no-match and provider-failure states stay distinct.

Examples: `explore({query:"How does session refresh work?"})`, `explore({query:"Where is get_subscription_usage handled?",scope:"lib"})`, `explore({query:"retry limits",content:"docs"})`, `explore({query:"workers.permissions",content:"config"})`. Query may be a protocol string or literal not a symbol; text fallback is essential. An optional small intent enum (`locate`, `flow`, `impact`, `guide`) is experimental, not initially public. Internal modes: locate, inspect, flow, impact, guide, examples, tests, changes, diagnose, overview. Bound depth, time, candidate and token budgets internally; do not expose ten knobs. Return primary implementation/contract/caller/test groups as relevant, exact snippets when required and limits/provenance. Empty means no matching evidence within scope/coverage, not proof of absence. When non-code evidence is included, its group label states the kind (for example `Documented constraint`, `Configuration`) and the result text separates code facts from documented claims.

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

Use native offset/limit semantics (including 1-based convention if applicable). Validate mutually exclusive combinations; `symbol` and range on a single target must not be interpreted ambiguously. Batch count/size limits with per-target status, do not abort successful reads because another target failed. Return exact current code, never summaries as edit anchors. Outline labels inferred/partial; `read({path})` stays exact even if previously seen. If symbol ambiguous return candidates with qualified names/ranges. If index unavailable and symbol cannot be reliably resolved, give explicit fallback, never fabricate source location.

### grep

Description: Find exact text or regex matches in files. Optionally group matches by symbol or return related source context. Use explore for structural relationships and flows.

Keep native parameters, regex dialect, ignore/filter/glob/context/limit semantics. Candidate extension: `contextMode?: "symbol"` (not `context` if the host already uses a numeric context field), and `patterns?: string[]` in an explicit batch form. Resolve names against actual native schema; do not shadow existing fields. Exact search remains default. For enhanced mode, preserve all native match evidence within requested limit; report original count/limit and explicit ranking/omissions, no false exhaustiveness. Example `grep({pattern:"validateSession",path:"src",contextMode:"symbol"})`. If graph cannot resolve relationship, report exact match without claimed caller/definition. Machine-readable records retain source locations.

Annotation policy for non-code matches (P1, A-03 extension): an explicit enhanced view may add, beside an unchanged match line, the heading ancestry of a Markdown match or the verified key path of a configuration match (for example `docs/ARCHITECTURE.md:120 — under "3. Runtime component model"` or `package.json:18 — /scripts/test`). Annotations are metadata derived from the same bytes; they never replace, reorder away or hide a match, never change the requested limit, never turn an exhaustive search into a ranked subset, and never claim a document is authoritative. When the annotation cannot be verified (fallback text format, stale file, parser failure, ambiguous heading), the match is returned without annotation. Native `grep` in augmented mode is not changed; any enrichment there is an additional labeled section, not an annotation inside the native result.

### bash

Description: Execute shell commands, tests, builds, Git operations and scripts. Use explore to understand code relationships, grep for text search and read for exact source when those tools suffice.

Native schema unchanged initially. Command bytes, cwd, env, timeout, signals, stream updates, exit/error and side effects preserved. Recognized standalone commands and reliably attributable mixed reports may be normalized after execution. All scripts, including independent batches, conditional lists, pipelines and unknown constructs, execute unchanged once. Preserve aggregate exit status and label per-operation status as reported or unknown unless host-verified. See [Shell specification](../docs/SHELL_EXECUTION.md). No silent external optimizer substitution or command rewrite; equivalence-proven routing only experimental. If owned wrapper required for pre-truncation capture, test native equivalence. A result with nonzero exit, unknown exit, cancelled or timed out must say so. Return actual current totals and a recall reference only when stored and authorized. Do not claim to have full stdout/stderr when native truncation has occurred. Document and configuration search output is enriched through the existing conservative command classification after execution only: a recognizable documentation or configuration search may gain a short labeled note (heading ancestry or key path for the paths it matched), and no part of the script is intercepted, split or re-executed.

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

Default retrieves a bounded first page of stored available content, not an unbounded log. If query present, return exact matching lines with offsets and context; do not summarize as original. Return record timestamp, original operation label, exit state, capture level, pagination and omitted ranges. No cross-session/workspace access without explicit handoff and policy. Never rerun. Missing/expired/denied/partial result states explicit. A recall read is not evidence that current filesystem or tests are unchanged.

## 3. Model-visible result semantics

Compact structured text is default, not a proprietary grammar. Internal data is typed; `content` is model text, `details` metadata, `structuredContent` only if host and schema support. Do not alter programmatic data semantics via a hook; update output schema-consistent structure or skip optimization. No unverified `exit 0`. Use predictable labels: Execution, Result, Current total, Changes, Evidence, Limitations, Recall. Raw identifiers/paths/diagnostics exact. Include provenance for added graph evidence.

```text
Execution: SUCCESS (exit 0)
Result: UNCHANGED — the command ran again.
Current: 8 commits; new: 0.
Same result as R001.
```

```text
Execution: SUCCESS (exit 0)
Result: CHANGED compared with R002.
Current: 8 commits; 2 new, 6 unchanged; 2 left the requested window.
New (newest first):
  c92a31b Fix expired tokens
  d82b17c Add regression tests
```

```text
Execution: FAILED (exit 1)
Result: CHANGED compared with R010.
Tests: 100 total, 98 passed, 2 failed.
Resolved: 3; new failures: 0.
Current failures:
  tests/session.test.ts:128 — logoutSession — [exact diagnostic]
  tests/token.test.ts:91 — invalidToken — [exact diagnostic]
Recall R011 for captured details.
```

Keep current failures visible when necessary even if already seen; changed diagnostic is modified evidence. No implication that missing detail is a success. A partial result uses explicit `Partial: ...` and no definitive total if unknown. `FULL` refers to presentation baseline, not capture completeness. `REUSED` (experimental) explicitly states command was **not executed** and proof/revision. In explicit profile use full sentences; concise profile still preserves execution and totals. Non-code evidence carries its kind and extraction state in the label: `Documented constraint`, `Configuration`, `Reference`, or `Unstructured text`, with `Partial:` inside a section that was cut and `Conflict:` when a document and the code disagree (both locations, no resolution). Error example: `Symbol "validate" is ambiguous. Matches: src/auth.ts:42 validateSession; src/token.ts:18 validateToken. Supply a qualified symbol or path.` Do not require extra tool calls for a simple actionable correction.

## 4. Prompts and profiles

Private draft assets in [assets/prompts](../assets/prompts/). They are not automatically exposed as Pi prompt templates. Global instructions only include active features; role guidance independent of execution policy. System section identifier stable; no append-to-full-prompt replacement. `universal` uses no extra model-specific text. `explicit` and `concise` are optional output policies; only add model instructions when needed. Measure token/behavior impact. Avoid duplicate guidance between descriptions, role prompts, parameter docs and results. Put recovery instructions beside omitted data.

Role policies:

| Role | Retrieval | Prompt purpose |
|---|---|---|
| default | selective, query-based | no assumed role |
| orchestrator | compact architecture, impact and scope | delegate focused tasks |
| explorer | structural flows and ambiguity resolution | evidence not conclusions without basis |
| worker | scoped source, interfaces, tests, errors | implement without unnecessary exploration |
| verify | actual changes, old/new relations and independent tests | never treat previous conclusions/static graph as proof |

Task intent independent of role; no permission grants. Agent mapping exact names; unknown defaults. Explicit launcher flag `--code-intelligence-profile worker` or `PI_CODE_INTELLIGENCE_ROLE` may select a role if validated; identity from adapter is optional. Model profiles exact provider/model IDs, no size-based assignment.

## 5. Config schema (proposed)

Global config under effective Pi agent home `/code-intelligence/config.json`, project `.pi/code-intelligence.json`, session override highest. Project config must be trusted and cannot weaken security or change ownership silently. Implemented in `contracts/config.ts`: an untrusted project layer is ignored; a project layer cannot set `integration.mode` or `integration.replaceTools`, and may only turn `output.retainRaw`, `telemetry.includeSource`, `telemetry.includePrompts` and `features.executionReuse` off; a layer that is invalid or leaves `integration` inconsistent is discarded whole with a diagnostic while lower layers stay; the session layer may change ownership, flagged as restart-required by `restartRequired()`. Arrays replace rather than implicitly union, except explicit documented mapping merges; unknown keys and invalid combinations diagnosed. Store schemaVersion, atomic updates, migrations and config source. Startup-only replacement settings require restart. The example below represents an initial safe baseline, not all features activated.

```json
{
  "schemaVersion": 1,
  "integration": { "mode": "augmented", "replaceTools": [] },
  "providers": { "structural": "codegraph", "textual": "ripgrep" },
  "features": {
    "augmentation": true, "prefetch": false, "failureRetrieval": false,
    "changeRetrieval": false, "incrementalResults": false,
    "deduplication": false, "handoff": false, "indexSeeding": false,
    "executionReuse": false, "knowledgeRetrieval": false, "knowledgeIndex": false
  },
  "output": { "mode": "safe", "maxDeltaChain": 3, "retainRaw": false, "retentionDays": 7, "maxStoreMiB": 128 },
  "prompts": { "enabled": false, "globalGuidelines": true, "roleGuidelines": true },
  "roles": { "default": "default", "routing": {} },
  "modelProfiles": { "default": "universal", "routing": {} },
  "telemetry": { "enabled": true, "includeSource": false, "includePrompts": false }
}
```

`features.knowledgeRetrieval` (P1) enables the `explore.content` selector, the `read` section/key selectors and `grep`/Bash annotation; `features.knowledgeIndex` (EXP) enables the per-checkout documentation index and requires `knowledgeRetrieval`. Both follow the existing conventions in `contracts/config.ts`: booleans under `features`, default `false`, unknown keys rejected, mapping objects merge by key and arrays replace, and a project layer may only turn them **off** — they belong to the tighten-only set together with `features.executionReuse`, `features.explore` and `features.recall`. Neither flag is restart-only; the selector is part of `explore`'s own registration, so a change takes effect on the next registration without changing another extension's metadata. The index flag additionally requires a completed SPIKE-07 FTS5 probe and a passed B-07 result; enabling it without both is diagnosed as unsupported rather than silently ignored.

When enabled and validated, replacement examples use `replaceTools:["read","grep","bash"]` with explicit ownership preparation. Do not assume augmented mode means schemas changed. Define `additive` with no modifications, `augmented` with hooks, `replacement` with per-tool opt-ins; reject conflicting mode/list combinations or document a precise migration. Raw capture retention off by default; bounded ephemeral session store may support recall during session subject to policy, otherwise report unavailable. Adaptive output/deltas enabled only for validated adapters. CLI tools and backend setup remain user-owned.

Commands (implement as registered command/subcommand parser): `/code-intelligence`, `doctor`, `tools`, `profiles`, `prompt`, `indexes`, `metrics`, `cache` subcommands. TUI shows effective config source, active role/model, ownership, index status, feature flags and restart requirements. `doctor` read-only by default. Explicit confirmation for destructive cache/index cleanup or configuration changes. Headless RPC never opens UI automatically.
