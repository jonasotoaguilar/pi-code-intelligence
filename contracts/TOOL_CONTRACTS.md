---
title: Agent-facing tool and configuration contracts
owner: jonasotoaguilar
sources:
  - contracts/*.ts
  - lib/pi/tools/*.ts
  - lib/pi/commands/*.ts
  - assets/prompts/**
verified: 727549a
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
| search | new | direct; registered by default unless disabled or excluded by the host selection | one bounded query interface: literal text, path/glob listing, definitions and relationship questions in a single call; read-only, no shell |
| recall | new | direct; registered when the session store opens, which needs `features.recall` (default off) | stored result, read-only, no execution |
| read | native-compatible replacement where authorized | direct | exact source, optional `section`/`key`/`symbol`, an explicit `outline` listing and a bounded batch |
| grep | native-compatible replacement where authorized | direct | exact textual search, unchanged, plus a delimited structural block per matched symbol |
| bash | native augmentation; same-name replacement where authorized, prompt metadata only | direct | the host's own command execution, unchanged; annotation behind `features.augmentation` |
| edit | native-compatible replacement where authorized | direct | one file per call, required `path` plus non-empty `edits` of text/lines/symbol items resolved against the original snapshot in one write; multi-file changes belong to `rewrite` |
| rewrite | new | direct; registered by default (`features.rewrite` on; project layers tighten-only) unless disabled or excluded by the host selection | scoped literal multifile rewrite: preview a bounded transformation across an explicitly scoped set, then apply exactly that previewed set by `planRef`; not atomic |
| write | preserve native; observe and invalidate | existing permission | actual mutation only as host authorized |
| find/ls | preserve native; metadata and safe augmentation | direct | native filesystem semantics |
| codemode | preserve existing host | existing exposure | programmatic tools with same policy |

### 1.1 Delivery rules

- **No new admin surface initially.** No public index, daemon, cache admin or pattern-writing tool; admin operations use user commands.
- **Two clients, one contract.** Direct and programmatic outputs must remain compatible.
- **Never advertise what the role cannot call.** The role may not have all tools; do not inject guidance referring to unavailable tools.
- **Augmented mode adds no parameters.** A loadout hook changes descriptions only ([ADR-0003](../docs/adrs/0003-pi-1-8-host-contract.md)), so `read` `section`/`key`/`symbol`/`reads`/`outline` and `edit` `files`/`range`/`symbol` exist only in replacement mode, and guidance must not mention them otherwise. `grep` adds no parameter in any mode.

### 1.2 One selector, no second tool

Documentation and configuration — together, non-code evidence — are reached through `explore.content`, the `read` `section`/`key` selectors and `grep` annotations, never through a new tool name. Every capability in this document that depends on a feature flag is published only while the flag is enabled:

| While the flag is | The published contract is |
|---|---|
| on | the parameter, a description that names it, and matching guidance |
| off | no parameter in the schema, a description byte-identical to the shipped one, and no guidance that mentions it |

Tool metadata is part of the model-visible prompt prefix, so declaring a parameter that is not honoured, or rewording a description for a disabled feature, would invalidate prompt caching and mislead the caller for no benefit.

## 2. Tool schemas, descriptions, examples

### search

Strategy: new tool (`lib/pi/tools/search.ts`, `registerSearchTool(pi, deps)` with the same `ExploreToolDeps` — `resolveWorkspace`, the one-snapshot `authorization` closure and providers — as `explore`). The package registers it by default and does not alter Pi's active tool selection.

**One bounded interface.** `query` (required, 1–500 chars), `scope` (optional, workspace-relative) and `workdir` (optional, 1–500 chars), plus the additive optional granularity controls below. No `mode`, `pattern`, `path`, `glob` or pattern-mode knob is published: the query shape selects the route. When every granularity option is omitted, the shipped route, output and details are byte-identical. Text is literal, not a regex; wrapping a word in matching quotes routes it to literal text matching with the quotes stripped (`"refreshSession"` searches the word literally while `refreshSession` finds its definition). `workdir` is an optional working directory resolved against the call cwd (absolute paths used as given): the workspace containing it is resolved and searched — a linked worktree resolves to its own canonical root and manifest, a plain directory resolves to itself — and `scope` is then validated against that resolved workspace's read root; without `workdir` the session cwd is used exactly as before.

| Query shape | Route | Answer |
|---|---|---|
| quoted literal, stack trace or literal-shaped text | `text` via the host's own grep definition, `literal: true`, limit 100 (with any granularity option present: the composed textual provider instead, never parsed host text) | matching lines with `path:line` |
| path or glob | `path` via the host's own find definition (limit 1000), or its ls definition for a plain directory query (with any granularity option present: a bounded typed walk of the validated anchor) | matching file paths, or directory entries |
| bare identifier, including a routing word used alone (`flow`, `impact`, `pipeline`) | `symbol` via the `explore` retrieval pipeline | the verified definition range |
| relationship question (who calls / what breaks / flow / related triggers) | the same pipeline with the matching relationship route | verified callers, impact, flow or definition-plus-context evidence with source ranges |
| test-evidence question (which tests cover X, tests covering X, test coverage for X) | `tests` over the raw question through the same retrieval pipeline | bounded hybrid evidence with Test candidate items ordered after Primary implementation and before other context when present; static candidates, never proof of test coverage |
| multi-intent question (one anchor, several explicit evidence types: which tests and calls cover X, who calls X and which tests cover it, tests+impact, callers+flow/related, any subset of tests/callers/impact/flow/related) | the precedence-winning single route (`tests` > `flow` > `callers` > `impact` > `related`) with requested evidence detected from the raw query and passed to the same retrieval pipeline | one bounded grouped answer: the union of the requested groups (tests→Test candidate; callers/impact/related→Caller, stated once; flow→Dependency plus Caller), definition delivered once, per-type coverage with any missing requested group named unresolved (partial, never complete); callers are direct edges only and tests are static candidates, not proof of coverage. Split into separate queries when anchors differ (distinct anchors use parallel independent `search` calls in one turn, Codemode batching too), the result guides the next query, or the shared budget would truncate it |
| free-form natural-language question | the `explore` retrieval pipeline over the raw question | bounded hybrid evidence with coverage and limits; the header says `mode=question`, not `symbol` |

**Worked examples, verbatim from the shipped description (the multi-intent example below illustrates the form; it is not part of the description text).**

- `search({query:"application/json"})` — literal text search; never reaches a structural provider.
- `search({query:"src/**/*.ts"})` — path search; lists matching files.
- `search({query:"refreshSession"})` — structural symbol search; returns the verified definition range.
- `search({query:"who calls refreshSession?"})` — structural question; returns the verified caller relationship and ranges.
- `search({query:"which tests cover refreshSession?"})` — test-evidence question; returns static test candidates, not proof of coverage.
- `search({query:"which tests and calls cover refreshSession?"})` — multi-intent question about one anchor; header `[search: mode=tests intents=tests+callers]`, `details.mode` is the precedence winner (`tests`) and `details.intents` is `["tests","callers"]`; returns the grouped union (test candidates and direct callers) with per-type coverage in one bounded call.
- `search({query:"refreshSession",scope:"src"})` — `scope` limits inside the current workspace; `search({query:"refreshSession",workdir:"../wt",scope:"src"})` targets another workspace/worktree and applies `scope` inside it.

**Granularity options (additive; T3 option precedence).** `regex` (boolean, default literal), `ignoreCase` (boolean, default case-sensitive), `context` (integer 0–5, default 0; text `content` output: lines around matches; on a structural route, bounded excerpts around non-primary items instead of selecting text — see option precedence), `limit` (integer 1–1000; units are per route — text matches (default 100), path files/entries (default 1000), structural presentation items — a provider-side cap may still be lower, with that lower cap named as a stated limit), `offset` (integer 0–10000, default 0; pair with `limit` to paginate matches, files or structural items), `output_mode` (`"content"` default = grep -n matching lines, `"files_with_matches"` = grep -rl deduped sorted paths, `"count"` = grep -c per-file `path: count` lines for text and a single `count: <n>` total file count for path), and `include`/`exclude` (arrays of 1–8 workspace-relative path/glob patterns each; a slash-less pattern matches the basename at any depth, `**` spans segments; `..`, absolute and backslash patterns are refused, and a pattern whose literal prefix escapes the authorized roots — including through a symlink — is refused by name before searching; filters intersect the validated `scope`). Filter precedence (ADR-0017): `workdir` resolves the workspace (default call cwd) → `scope` restricts inside it → `include`/`exclude` intersect; the filters never widen `scope`. Pagination slices the sorted entries of the active `output_mode` (text `count` paginates per-file entries; path `count` reports the total). An `offset` at or past the end is not an empty result: it returns `[search: offset=<n> is past the end (<total> matches|files|entries); no entries at this offset]` under the usual route header (a structural slice keeps its coverage lines under the notice). Exception: a structural fallback answered by a capped host body (host limit/truncation footer) cannot prove an exact total, so an offset beyond the delivered entries surfaces the cap footer plus an unresolved-total notice instead of a past-end claim. Text routes with any option present run through the composed textual provider (regex/case/limit natively, include/exclude filtered on verified workspace-relative hits, context lines read back through the scope guard); a missing or unavailable provider is a named error (`textual provider unavailable (…); retry without text options…`), never empty proof, and omitting the options keeps the host route. A literal text result that is empty and whose query contains regex syntax (backslash escapes, `|`, groups/classes) appends one short hint naming `regex:true`; matching stays literal and the hint never appears when results exist or `regex:true` was set. Path routes with any option present run a bounded typed walk (10,000 scanned entries, symlinks and `.git`/`node_modules` never descended). Neutral values never select a route (T1): `regex:false`, `ignoreCase:false`, `context:0` and `output_mode:"content"` are the shipped defaults, so supplying any of them alone or together keeps the auto-resolved route — a structural query keeps its route, requested intents and structured content, and a path query keeps the path route — identical to omitting them. This filter owns route selection only: on an already-effective text route an explicit neutral value still reaches the textual provider as that value (literal, case-sensitive); `context:0` on a path query keeps the path route, answered by the bounded walker as for `output_mode:"content"`; and a neutral value beside an active sibling never neutralizes the sibling. Option precedence (T3) is deterministic and never refuses merely for the auto-resolved route: `regex`/`ignoreCase` select the text route on a structural-looking query, and `output_mode`/`include`/`exclude` do the same there while keeping the path route on a path query (the options the path walk honours); `context` alone keeps the auto structural route (symbol/callers/impact/flow/related/tests/question) and expands structural excerpts instead (below), while on text and path-like queries it keeps its shipped text selection, as does any text-only option on a path-like query instead of a refusal; `limit`/`offset` alone paginate any route, structural included, slicing presentation-ordered groups/items deterministically with coverage kept; omitting every option keeps the shipped auto-routing byte-identical, including the providers' workspace-relative path basis on the option routes. `context > 0` with a non-`content` `output_mode`, invalid bounds/globs and an unavailable textual provider remain named errors. Structural shaping with `context > 0`: primary items keep their shipped bounded snippets; non-primary code items (callers, tests, dependencies, contracts, references) carry a bounded excerpt expanded ±`context` lines around the item range, clamped at the file start/EOF and at the per-item snippet line budget — a budget-capped excerpt sets `snippetTruncated` and pushes a `context-snippet-truncated:<path>:<line>` limit, so coverage reads partial instead of claiming completeness — read through the same scope-guarded, hash-checked reader and priced into the token budget; `snippetStartLine` records the excerpt's first line only when it precedes the item range, and the rendered gutter follows it. Omitted `context`/`context: 0` shapes exactly as shipped (location-only non-primary items). Per-variable Bash equivalents live in each parameter description (`grep -E`/`-i`/`-C`/`-A`/`-B`, `--include`/`--exclude`, `head`/`-m`, paging/skip, `cd` base/workdir, `grep -n`/`-rl`/`-c` for `output_mode`; multi-range `sed`/`cat` exploration becomes `read` with `outline` plus bounded `reads` ranges after the hits.

**Result route is observable without telemetry.** The first line is `[search: mode=<mode>]` (plus `intents=<a+b+…>` only when the query explicitly requested more than one evidence intent, in canonical order `tests+callers+impact+flow+related`, plus `scope=<path>` when scoped, and `fallback=text|path` when a structural call fell back), and `details` is `{ mode, fallback?, intents? }` with `intents` present only for a multi-intent query. A single-intent header and details are byte-identical to the shipped form. Adoption (the tool was called) must not be read as relationship evidence: only a structural route carries verified ranges and `Caller:`/`Primary implementation:` lines. Structural results also carry the `explore` result as `structuredContent`.

**Authorization and scope.** The plan is resolved exactly once per call, before the workspace; a denial reaches no provider and no host tool. `search` never rebuilds an index (no `reindex`). Under the default CIE provider (`providers.structural: "cie"`, T22) workspace resolution touches no structural keeper and spawns no proxy or external index process; CIE indexing is lazy through its own manager. A terminal CIE outcome is reported honestly and the textual fallback below answers from there. `explore` retains bounded lazy initialization and maintenance. `scope`, an absolute path query and a glob's literal directory prefix are validated against the canonical authorized read roots: `..`, absolute escapes and symlink escapes are refused (`Denied:`) before anything is searched. Host text/path calls run with the resolved workspace root as cwd, an explicitly validated relative `path` and the limits above; their matching, truncation and notices remain the host's. No shell is used.

**Fallback and empty.** When structural retrieval is unavailable and supplies no evidence, `search` can try one exact, named code anchor (e.g. `stringify` from `who calls stringify?`). The result labels those matches lexical-only, not verified caller or definition evidence, and sets `details.fallback` only when a fallback ran. For a generic question with no usable code anchor it does not grep the sentence or an incidental filename; it returns the limitation and suggests narrowing to an exact identifier or a bounded path glob. A timeout, cancellation or scope denial is not silently retried as text. An empty text/path answer states that it is empty within scope/coverage; structural empties carry the pipeline's coverage statement. Neither claims exhaustiveness or proof of absence.

**Caller coverage.** Verified direct callers do not prove the set of transitive callers through re-exports. When a retrieval request explicitly asks for that set, otherwise-complete direct evidence carries a `direct-callers-only` limitation and partial coverage. Inspect the re-exported bindings for the remaining evidence; this is not an automatic transitive graph walk. For a multi-intent request the caller-group intents (callers, impact, related, and flow's caller direction) merge into the one Caller group and its coverage is stated once; a test-path relation stays a Test candidate and never satisfies caller coverage. Each requested group with no evidence is named `requested <intents> evidence unresolved: no <group> evidence found within scope/coverage`, keeping completeness `partial`.

**Test evidence.** An explicit tests request is a routing and ordering hint, not proof. Within the one retrieval call, primary definitions keep the lead and test candidates follow before other context so a tight item budget does not discard the requested evidence; test candidates remain static matches, not verified behavior coverage, and no extra provider round is made for them. When other evidence is present but no test candidate is found, coverage is `partial` with `requested tests evidence unresolved: no test evidence found within scope/coverage` named — never `complete-within-scope` or a complete Stop (in a multi-intent request the same per-group honesty applies to every requested group; with no evidence at all the result stays honest `empty`). The rendered test group states the static-match/no-coverage caveat once per group, not per item. In a multi-intent request every requested group keeps reserved item/token slots (two per present group) so no explicitly requested type starves behind primary definitions or an earlier group, and flow callees are fetched only when flow was requested.

**Prompt metadata.** Snippet: `Search with search: task evidence — definitions, callers, tests, impact, paths`. The description is task-first training: start from the task and name the evidence it needs (explain/flow: definition+chain; bugfix/debug: failing path, callers, tests; refactor/impact: callers/importers, re-export origin, what breaks; implement/review: definitions, statements, tests, related; tests/docs/config: text, paths, counts), then pick the best `search` call/sequence for it; Bash stays for builds/tests/git/scripts/running. It shows the routing and scope/workdir examples, states the quoted-literal rule, teaches the structural phrasing (who calls/imports X with direct vs via re-export and direct-edges-only callers, what breaks if I change X, how does X reach Y, related context), states that tests are static candidates not proof of coverage, and teaches same-anchor combined asks in ONE query (`who calls X, which tests cover X, what breaks if I change X, related context?` — callers+importers+tests+impact+related/flow with per-type coverage) and distinct anchors as parallel independent `search` calls in one turn (split when anchors differ or budget truncates; the guidelines carry the Codemode batching form). It teaches combinations/workflows, not the per-variable flag list: N Bash turns (grep chains, find+cat/sed, pipelines, per-package loops) become ONE scoped/combined `search`; beyond Bash it names re-export origin, direct-vs-via-re-export importers, verified vs textual-candidate labels, static tests, impact/flow/related and coverage/`total`/`nextOffset`. The per-variable Bash equivalents (`cd` base, `grep -E`/`-i`/`-C`/`-A`/`-B`, `head`, paging, `grep -n`/`-rl`/`-c`, `--include`/`--exclude`) live in each parameter description. `context` 0..5 has two documented roles: text lines around matches, and structural bounded excerpts around non-primary items, with omitted/`0` unchanged; `output_mode` conflicts (context>0 needs content) are named errors. Stop rule, taught once and carried decisively by the result tail: structural results end with a Stop line (denial/error/fallback branches end with their decisive denied/error/partial Stop; plain text/path host results keep their shipped tails) \u2014 `complete-within-scope` with no limits/unresolved = stop; partial obeys its named limit once (narrow scope/`include`/`exclude`, `offset` by `total`/`nextOffset`), queries gaps first, never re-greps; empty/partial is not proof of absence, tests are static candidates, and verified evidence outranks textual fallback. `read` (`outline:true`/`reads`, authoritative) is only for lines search did not show. The one guideline carries the task-first framing, same-anchor combined query, the text/path/count/files/context-to-focused-read bridge and the Stop semantics (complete-within-scope = stop; partial = named limit once, never re-grep; empty/partial is not proof of absence); the description does not repeat the Stop rule or the combine bridge. No additional global playbook is injected. Guideline (shipped): "search task-first: task -> evidence -> exact search call(s); same-anchor = ONE combined query; Bash stays for builds, tests, git, scripts. Combine text/path/count/files/context hits with reads:[{outline:true}]/ranges only for missing bodies. On structural results follow the Stop line: complete-within-scope = stop; partial = named limit once, never re-grep; empty/partial is not proof of absence." **Prompt budgets (exact, UTF-8 bytes):** description 1442 (cap 2300), snippet 80 (cap 160), guidelines joined by a newline 397 (cap 900), parameter descriptions joined by a newline 939 (cap 1200), total 2858 (cap 4300).

### search_many (removed)

The former Codemode-only batch companion was removed as redundant: same-anchor multi-intent evidence stays in one `search` query, and distinct anchors use parallel independent `search` calls in one turn (Codemode batching too). No replacement tool is registered, and `search` behavior, routing and defaults are unchanged.
### explore

Description (shipped, selector disabled):

```text
Find code implementations, callers, dependencies, execution flows, and affected files. Returns verified source ranges (path:start-end), call paths, the blast radius of a change, and complete sets of callers, implementations and tests; source snippets appear only when needed. Prefer explore over grep or read when one pattern cannot express the question — who calls X, what breaks if I change X, how a request reaches Y, list every X — or before grepping and reading several files to rebuild the chain. It takes no pattern: pass the question, symbol name or literal in query. Results state coverage and limits; an empty result is not proof of absence.

Example: explore({query:"who calls refreshSession"}) returns
Caller: src/middleware.ts:3-5 — requireSession → refreshSession
```

Description (only when the content selector is enabled, one short sentence added): the same text plus "Documentation and configuration are searched when specified or when they carry relevant constraints; use `content` to restrict the search." Do not publish the second wording while the selector is disabled.

Prompt snippet (shipped, unchanged by the content selector): `Use explore for callers, impact of a change, how a request flows and complete sets — one call before grepping or reading`. The `<tools>` section of the system prompt is built from this field alone and a tool without it is dropped from that section, so it is required, not optional.

Prompt guidelines (shipped, at most three, each naming the tool; the triggers are the user's own wording and the last bullet replaces grepping several files to rebuild the chain):

- Use explore for "who calls X?" and "what breaks if I change X?" — callers, blast radius and affected tests.
- Use explore for "how does a request reach Y?" and "list every X" — complete sets in one call.
- Use explore instead of grepping several files to rebuild the chain.

Worked example: the description carries exactly one call/result pair, taken from a real output of this tool. `explore({query:"who calls refreshSession"})` returns the line `Caller: src/middleware.ts:3-5 — requireSession → refreshSession`. A test asserts the description contains the call, the result line and the parameter descriptions below.

A test asserts the registration carries a non-empty snippet naming `explore` and guidelines that name it, because the metadata is not inherited and its absence removes the tool from the prompt without any runtime error.

**Text budget:** a test enforces these UTF-8 byte caps on the shipped text — description at most 1600 bytes, prompt snippet at most 160, prompt guidelines at most 512 when joined by a newline, parameter descriptions at most 512 when joined by a newline, and the four fields together at most 2400. As shipped with the selector disabled the description is 785 bytes, the snippet 122, the guidelines 273 and the parameter descriptions 259 (total 1439); with the selector enabled the description is 924 bytes and the parameter descriptions 379 (total 1698). The content-selector sentence and the gated `content` description stay under the same per-field caps.

```ts
interface ExploreInput {
  query: string; // required; description: Question, symbol, path or literal to find; name the relation or job, e.g. "who calls refreshSession" or "what breaks if I change parseConfig".
  scope?: string; // description: Workspace-relative file or directory that limits the search, e.g. "src" or "lib/auth"; omit for the whole workspace.
  content?: "auto" | "code" | "docs" | "config" | "all"; // P1, declared only when enabled; description: Restrict evidence: auto, code, docs, config or all; use docs for docs and config for manifests/settings, omit for code.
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

**Status of this text.** The sentences in this section describe the behaviour shipped by this commit; they are documentation, not guarantees. The authority is the tests under `tests/unit/pi/tools/` and the real-host cases under `tests/integration/compat/`. Only text quoted verbatim from the code (the snippet, the guidelines, the refusal messages) is compared mechanically by the contract tests, and a sentence that no test asserts can be wrong: when a sentence and a test disagree, the test is right and the sentence is the defect.

Strategy: native-compatible **replacement** (same name, same contract), registered only in `integration.mode: "replacement"` with `read` in `integration.replaceTools` (it is in the shipped default list), and only when the pre-registration gate of [ADR-0012](../docs/adrs/0012-same-name-replacement.md) allows it.

**A call that names only `path` is the host's own read.** The replacement delegates to the host's own `createReadToolDefinition` and returns that result object as it is, so text, images, binary handling, `offset`/`limit` semantics, truncation and paging notices, `details`, `structuredContent`, the output schema and every error string are the host's (A-02). Additions can change the model-facing text only: with `features.augmentation` on, the text may gain one delimited annotation block after the host's bytes; whole complete blocks already delivered in full by `search` and still byte-identical are replaced by one marker line (delivered-block reuse, S9–S10); and a direct plain full-file read of a supported multi-language extension (builtin JS/TS/TSX plus Python, Rust, Go, Java, C, C++, C#, Ruby, Lua, Bash, JSON and YAML via lazy optional `@ast-grep/lang-*`; PHP and Vue get no map) that the host actually truncated may gain a bounded outline footer of symbols in the omitted tail, computed from the exact stream bytes the host read through a tee (never a second disk read). The footer is at most 12 symbols/2048 UTF-8 bytes, only when the capture is complete within 1 MiB, valid UTF-8, and parses without ERROR nodes; it follows the host notice and elision, before any annotation. Filters for offset/limit/selector/batch/nested reads, unsupported extensions, over-cap captures and parser failures return the host result byte-for-byte. `details` and native `structuredContent` stay the host's in all cases.

**Internal session read snapshots (silent, internal only).** Only a successful direct top-level plain full-file read — no `offset`/`limit`, selector, nested or batch form — silently records a raw-byte hash of the exact bytes read (at most 256 entries, FIFO eviction, files over 2 MiB skipped, no second disk read). The hash never appears in parameters, output text, `details` or `structuredContent`. Lines shown in full by `search` do not arm this guard; only the direct plain read above does. An explicit `outline: true` listing shows no body bytes, so it neither records nor refreshes a snapshot.

Parameters: one plain object schema whose root is `type: "object"` with `properties` `path` and `reads` and `required: ["path"]`; `path` is the host's object with one sentence added to its description ("Path to the file to read (relative or absolute) The one file this call reads; use `reads` for several operations on it, or omit `reads` for the whole file."). There are no top-level `offset`, `limit`, `section`, `key`, `symbol` or `outline` properties — those forms live only inside `reads` items, and there is no top-level `symbols` array. `reads` is optional (omitted = the native whole-file read) and, when present, a compact array of items with `minItems: 1`, `maxItems: 10`; item validation is the handler's: each item must be a non-empty object naming exactly one operation — a range `{offset?, limit?}` (at least one of them; native 1-based semantics, `limit` a line count), an outline `{outline: true}` optionally beside `offset`/`limit` (symbols intersecting that window, no source text), `{symbol}` or `{section}` (non-empty strings) or `{key}` (a string, may be `""`); unknown and mixed fields are refused by name, and a per-item `path` (the retired cross-file batch) is refused by name. A malformed item refuses the call before anything is read: `read: "reads" item 2 must be an object naming one operation.` or `read: "reads" item 2: "section" must be a non-empty string.` Legacy top-level forms (`{path, offset, limit}`, `{path, section}`, `{path, outline: true}`, …) are normalized into `reads: [one item]` in `prepareArguments` (and by the handler for direct calls); pure `{path}` is unchanged, and mixed legacy selector groups are refused by name instead of being silently dropped. **Nothing is composed at the root — no `oneOf`, `anyOf`, `allOf`, `not` or `enum`** — the conversion behaviour below is a source-cited description of the pinned host, not a pinned claim: Anthropic's non-strict rebuild keeps only `type`, `properties`, `required`, `additionalProperties`, `$schema`, `$defs` and `definitions` (`packages/ai/src/api/anthropic-messages.ts:1833-1842`), the OpenAI transports send `parameters` as given in non-strict mode (`api/openai-responses-shared.ts:510`), while with strict sampling set to `require` the host refuses locally instead (`Tool "read" requires JSON-schema constrained sampling, but oneOf schemas are unsupported`, `api/constrained-sampling.ts:60-64`), and the Google routes keep `oneOf`/`anyOf`/`not` (`api/google-shared.ts:461-481`). A root union is therefore not portable, so the form rule lives in the handler.

**A copy of a host property stays a schema object.** `read`'s `path` — and `edit`'s `path` and `edits` — are re-issued with one sentence added to the description, and the code builds each copy with `Type.Unsafe` before the optional modifier so the builder's marker is not serialised. No serialised key of the shipped schemas starts with `~`.

The form rule is the handler's and is enforced: `path` is required, `reads` is optional and non-empty when present (declared `minItems: 1`/`maxItems: 10`; direct handler calls with an empty list are refused by name with `read: "reads" is empty; omit "reads" to read the whole file, or name at least one operation.`, and an empty item `{}` is refused with `read: "reads" item 1 is empty; name one operation (offset/limit range, outline:true, symbol, key or section) — omit "reads" entirely to read the whole file.`), and an item that carries two selectors, a selector with paging, or a selector with `outline` is refused by name before anything is read. A call carrying no `path` at all (`{}`) is refused with `read: pass "path" naming the one file to read; omit "reads" to read the whole file.`; a call carrying an operation without `path` (for example `{offset:1}`, normalized to `reads:[{offset:1}]` first) gets the host's validation text: `Validation failed for tool "read":` followed by `  - path: missing` and the received arguments (`lib/pi/tools/read.ts:2163`). **A legacy top-level field beside an explicit `reads` list is refused by name** — `offset`, `limit`, `section`, `key`, `symbol` and `outline` — before anything is opened. A caller that passed one of them beside `reads` now gets an error instead of a multi-operation call with the field ignored. Top-level `outline` beside `reads` is refused by name: `read: top-level "outline" cannot be combined with "reads"; put "outline": true inside a "reads" item (legacy top-level forms are normalized only when "reads" is absent).` The same shape names every other legacy field, for example `read: top-level "section" cannot be combined with "reads"; put "section" inside a "reads" item (legacy top-level forms are normalized only when "reads" is absent).`

```ts
type ReadCall = {
  path: string;
  reads?: Array<
    | { offset?: number; limit?: number }
    | { offset?: number; limit?: number; outline: true }
    | { symbol: string }
    | { key: string }
    | { section: string }
  >;
};
```

Omitted `reads` is the native whole-file read. A range item needs at least `offset` or `limit` (native semantics: `offset` is the 1-based start line, `limit` a count of lines, so `offset: 20, limit: 101` covers lines 20–120); an outline item needs `outline: true` (with `offset`/`limit` it outlines only the symbols intersecting that window). Legacy top-level `{path, offset, limit}` / selector / `outline` calls are compatibility forms normalized into this shape in `prepareArguments`, never exposed in the schema.

Description (shipped): the host's own description, byte for byte — no sentence is appended; the additions are advertised by the prompt metadata below.

Prompt metadata (shipped, S11): both fields are declared here. Snippet: "Read with read: `reads` (range, `outline`, `symbol`, `key` or `section` per item)". Guidelines, short bullets naming `read` with the host's own rule restated:

- Use read instead of cat or sed.
- Read only missing ranges; shown lines count as read. Whole file: `read({path})`; big/unknown file: `read({path:"big.ts",reads:[{outline:true}]})` first; several parts of one file: `read({path,reads:[{offset:10,limit:20},{offset:40,limit:5}]})` (max 10 items / 51200 bytes); one form per item: `section` (heading), `key` (JSON Pointer), `symbol` (definition, needs the structural graph); repeat items for several selectors. Different files: parallel separate `read({path,...})` calls (one per file) or one Codemode script; never cross-file `reads[]`.

The second bullet is backed by whole-block reuse (S9–S10): when a complete symbol/function block was delivered in full by `search`, the file lines are unchanged (sha256 fingerprint), the read is a plain direct single-file `path` read whose delivered window wholly contains the block, and the session has not compacted or restarted, `read` replaces that block with one marker line `[lines N-M: <symbol> unchanged since delivered by search]`; partial blocks, changed files, cleared sessions and non-plain reads return the host result byte-identically. A test asserts the snippet exists, names `read`, and that every guideline names it, and the contract quotes the snippet and the bullets.

#### `section` and `key` (documentation and configuration)

- `section` selects one Markdown section by heading text, qualified by its heading ancestry when the title is duplicated (`"Provider boundaries"` under `"3. Runtime"`), and returns the section's current bytes including its heading line. Setext headings, fences, frontmatter and CRLF are handled as source text. A heading that matches nothing is refused with the label the provider could not resolve (`read: section "x" was not found in <path> (section-not-found:x)`), and a duplicated title is refused with the ancestry-qualified paths the provider reported, and the refusal names the ambiguity without resolving it.
- `key` accepts a JSON Pointer ([RFC 6901](https://www.rfc-editor.org/info/rfc6901/)) for JSON — `/scripts/test`, `/items/0/name`, with `~0`/`~1` escapes — and a top-level literal key is the same syntax expressed as `/key`. YAML and TOML accept their own documented key path, and a key that cannot be stated unambiguously is refused with the supported form spelled out (`"service/name" is not an RFC 6901 JSON Pointer (it must be "" or start with "/", with ~0/~1 escapes)`).
- The returned text is the bytes of the selected unit, not re-serialized configuration. A duplicate key, a missing path, an ambiguous heading, a binary or oversized target and an unsupported format are refusals, so they return an error instead of a range.
- In one `reads` item, `section` with `key`, `symbol`, `offset`/`limit` or `outline` is refused by the handler. A `section` on a path that is not Markdown is refused by the provider with a format error instead of bytes: for a text or structured format such as `.txt` or `.json` the provider reads the file before refusing it, and for a recognised foreign path such as an image or a code file it refuses before reading (`lib/providers/knowledge/extract.ts:844-852`, `:928-932`). <!-- source-scoped: no test asserts the access order; the observation is the verifier's real-host run and the provider's own early-exit branches --> In augmented mode these parameters do not exist: a hook may report the precise location of a section or property so that an ordinary `read({path, offset, limit})` fetches it, and must not imply that the parameter is available.

#### `symbol` (one verified definition range)

`symbol` resolves through the structural port and the retrieval pipeline `explore` uses, scoped to the requested file. That pre-host-read half is the shared `resolveSymbolRange` (`lib/pi/tools/read.ts`), which also backs `edit`'s `symbol` form; `read` keeps its first-definition answer, while `edit` refuses duplicate primary definitions as ambiguous. Only the primary group's `symbol` item whose path is the requested one is a definition; its range is then read by the host's own read, so the bytes and the paging notice are the native ones. The result begins with `[read: <path>:<start>-<end> (symbol "<name>")]`, and `details` is `{ selector: "symbol", symbol, relativePath, startLine, endLine }`.

Every state is one entry and no state fabricates a range:

- the graph answered and reported no definition for that path: ``read: symbol "x" was not found in <path>; use `read` with offset/limit or `search` for the identifier``;
- the index is missing, the provider is unavailable, skipped or failed: ``read: symbol "x" cannot be resolved from <path>: the structural provider <status>[: <detail>]; use `read` with offset/limit or `search` for the identifier``;
- no structural provider is composed in this session: ``read: symbol "x" cannot be resolved from <path>: no structural provider is composed; use `read` with offset/limit or `search` for the identifier``;
- the call is denied: ``read: symbol "x" cannot be resolved from <path>: <denial reason>; use `read` with offset/limit or `search` for the identifier``.

`symbol` cannot be combined with `offset`/`limit` or with `section`/`key`.

#### `outline` (one whole-file symbol listing, no contents)

`read({path:"big.ts",reads:[{outline:true}]})` is the strong first step for a large file: it returns a bounded listing of the file's symbols — start-end lines, kind, name and signature where the grammar probed one (nested function/lambda/default bodies omitted) — and no file body bytes at all. It is derived from one captured, bounded current byte buffer (the 1 MiB capture cap above, valid UTF-8 required) through the same multi-language ast-grep registry and extraction the automatic footer uses: no temp disk copy, no second disk read, no stale or parser race. Exact-duplicate symbols collapse; the listing is capped at 100 symbols and 8192 UTF-8 bytes, with the exact omitted count stated (`… and N more symbols omitted`) when clipped, and `(no symbols)` when the file maps none. The text begins `[read outline: <path>]`; the details are `{ selector: "outline", path, symbols: [{ kind, name, signature, startLine, endLine }], omitted }` with no content and no digest, and `structuredContent` is the listing text. With `offset`/`limit` beside `outline: true` (either may be omitted: `offset` defaults to line 1, `limit` counts lines from `offset`, so `offset: 20, limit: 101` covers lines 20–120), only the symbols whose definition span intersects that window are listed — still entries only, no source text — and a window intersecting none answers `(no symbols)`. The intended workflow is outline first, then one `reads` call for the ranges it names (outline-derived `offset`/`limit` works graph-free; `symbol` requires the structural graph); see `reads` below. Function-valued bindings in every supported grammar are listed as `function` (or `class`) symbols with their ranges and bounded signatures where the grammar probes one: JS/TS assignments, class fields/public fields and object literal arrow properties; Python/Ruby/Lua lambda/function assignments and table fields; Go `var`/`:=` func literals; Java/C# field and local lambda bindings; C/C++ function-pointer declarations, C++ `auto`/field lambdas; Rust `const`/`static`/`let` closure bindings. The full dotted left-hand name and the declaration/assignment statement range are used, so CommonJS/prototype-style and modern class-field files do not produce a near-empty outline. Generic signatures stop before language body terminators (`end`/`do` as well as `{`/`;`/`=`), so an empty Lua function reports `()` rather than leaking `end`. The automatic tail footer for a truncated plain read is unchanged beside it.

`outline` lives only inside `reads` items and is a boolean flag on a range item, not a selector: beside `symbol`, `key` or `section` in the same item it is refused by name before anything is opened (`read: "reads" item 1: "outline" cannot be combined with "section"; an outline item is a range {offset?,limit?,outline:true} with no selector.`). A legacy top-level `outline: true` beside a selector keeps its older named refusal (`read: "outline" cannot be combined with "<field>"; outline lists a whole file's symbols without reading its contents.`), and a top-level `outline` beside an explicit `reads` list is refused with the top-level-`outline` message quoted above. Every state that cannot produce an exact listing is a named refusal: an extension with no registered grammar (PHP and Vue included) is `read: outline is not supported for <path> (unsupported-language: no registered grammar for this extension); use a plain read with offset/limit or search for the identifier.`, undecodable bytes are `read: outline for <path> was refused: the captured bytes are not valid UTF-8.`, an unparseable file is `read: outline for <path> was refused: parser failure (the file does not parse under its registered grammar).`, an optional grammar/backend that cannot be loaded is `read: outline for <path> was refused: grammar unavailable (grammar-unavailable: the optional parser grammar/backend for this extension could not be loaded); use a plain read with offset/limit or search for the identifier.` (distinct from parser failure), an abort during grammar resolution is `Operation aborted`, and a file past the 1 MiB capture cap is refused before its listing is attempted. `outline: false` follows the normal read byte for byte, in every form.

#### `reads` (several operations on the one file in one call)

- `reads` accepts 1 to 10 operations on the file `path` names, and more items are refused by name. Each item is validated by the handler before anything is read: exactly one non-empty form (range, outline, symbol, key or section) with correctly typed fields and no unknown fields, refused by name with the messages quoted above; a per-item `path` is the retired cross-file batch and is refused as `read: "reads" item 1: "path" is not allowed inside "reads"; one call reads one file — make a separate read call (or Code Mode call) per file.` Multiple files therefore use separate `read` calls (or Code Mode), never one cross-file `reads`.
- One operation behaves exactly like the corresponding single read (a native range is the host result byte for byte; one symbol/key/section keeps its header and details; one outline keeps the outline details). With several operations, each is returned as its own delimited block `[read i/n: <targetLabel>]`, in the requested order, where a plain range item's label is its path. A range keeps the native paging notice inside its block.
- The call is bounded by `READ_BATCH_MAX_BYTES` (51 200 bytes, the host's own per-read bound). An item past the bound is not returned, the omitted items are reported `not-read`, and the result ends with the shipped notice `[read: the batch budget of 51200 bytes was reached after N of M items; the rest was not returned. Call read again for the omitted operations.]`. The first item is returned even when its own block crosses the bound. One large item measured 51 283 bytes of result text with its header and the host's own paging notice, so the constant does not bound the result's text. Observed on the real host: with three items the second was read before being dropped and the third was not read.
- An item that cannot be read at runtime (a missing file, an unresolved selector) is one entry, `[read i/n: <path> — not read: <message>]`, and the remaining items are still returned: one item never fails the call. Shape, mixed-form and cross-file refusals are whole-call refusals before any read (above).
- `details` for a multi-operation call is `{ items: [{ path, status: "read" | "not-read" | "error", selector?, value?, startLine?, endLine?, bytes?, error? }], omitted }`, one entry per requested operation in order. A single-operation, whole-file or selector call keeps the host's `ReadToolDetails` or the selector's own details; an outline call keeps the outline details above.
- Several symbols, keys, sections or ranges of the same file ride one call: up to 10 items / 51200 bytes, one form per item, repeated items for several selectors (no comma parsing) — e.g. ranges `{offset:10,limit:3}` and `{offset:20,limit:13}`, or `offset`/`limit` ranges taken from an outline listing. There is no top-level `symbols` array; the repeated items are the multi-symbol form.
- Annotation, delivered-block elision and evidence recording stay active per operation for single-file reads; read snapshots still arm only on a direct whole-file read with `reads` omitted.

Rules for a read:

- Use native `offset`/`limit` semantics, including the 1-based convention.
- Validate mutually exclusive combinations before reading.
- Report a per-item status and never abort the successful items because another target failed.
- Return exact current code, never summaries as edit anchors.

### grep

Strategy: native-compatible **replacement** (same name, same contract), registered only under `integration.mode: "replacement"` with `grep` in `integration.replaceTools` and only when the pre-registration environment gate of [ADR-0012](../docs/adrs/0012-same-name-replacement.md) allows it; `grep` is not in the shipped default `replaceTools`, so the native `grep` stays untouched by default.

**Matching is immutable; only the model-facing text grows.** The replacement does not reproduce the host's grep: it delegates to the host's own `createGrepToolDefinition` and returns that result object as it is. The ripgrep stream, the exact-hit order, the exhaustiveness, the `ignoreCase`/`literal`/`context`/`glob`/`limit` semantics, the match-limit notice, the truncation notice and every error message are therefore the host's, and `details` is literally the host's `GrepToolDetails` (`truncation?`, `matchLimitReached?`, `linesTruncated?`) because the renderer and the session state read it. `grep` declares no `outputSchema`, as the host does not. Enrichment travels in `content` only, after the unchanged matches, so dropping it leaves today's answer readable byte for byte.

Parameters: the host's own objects, re-declared from its definition so names, descriptions and defaults cannot drift — `pattern` (required), `path`, `glob`, `ignoreCase`, `literal`, `context`, `limit`. The replacement adds none.

Description (shipped): the host's own description, byte for byte. The bound and the alternative are advertised by the prompt metadata: Snippet: "Search with grep; identifiers add definition, callers, tests". Guideline, one naming `grep`:

- Use grep for patterns, not impact or caller sets.

Structural block, delimited by `[Structural context — delimited: definition, callers and tests per matched symbol]` and `[End structural context]`: per matched symbol, its definition site, at most 2 callers and at most 1 test reference, each as `path:startLine-endLine`. At most 3 symbols are enriched. A test reference is a static match in a test path, not coverage.

Enrichment happens only for an identifier-shaped `pattern` with at most 20 verified matches (one past the bound is requested, so "more" is provable). Otherwise the plain matches are returned plus exactly one line naming the alternative `explore`, and no provider is reached when the bound itself excludes the call. The same single line is printed when `glob` is set (the textual provider honours `path`, not a glob, so symbols from outside the caller's filter would be a wrong answer), when no structural or text provider is composed, when the scope is denied, when the text search times out, and when no index answers — `grep` never creates one. If the graph cannot resolve a relationship, the symbol keeps its exact matches and no caller or definition is claimed.

Annotation policy for non-code matches (P1, A-03 extension): an explicit enhanced view may add, beside an unchanged match line, the heading ancestry of a Markdown match or the verified key path of a configuration match (for example `docs/ARCHITECTURE.md:120 — under "3. Runtime component model"` or `package.json:18 — /scripts/test`). Annotations are metadata derived from the same bytes. They:

- never replace, reorder away or hide a match;
- never change the requested limit;
- never turn an exhaustive search into a ranked subset;
- never claim a document is authoritative.

When the annotation cannot be verified (fallback text format, stale file, parser failure, ambiguous heading), the match is returned without annotation. Native `grep` in augmented mode is not changed; under replacement the structural block is an additional labelled section after the matches, never an annotation inside a match line.

### bash

Strategy: native-compatible **replacement** under `integration.mode: "replacement"`, registered only with `bash` in `integration.replaceTools` and only when the pre-registration environment gate of [ADR-0012](../docs/adrs/0012-same-name-replacement.md) allows it; the shipped default includes `bash` in `replaceTools`, and an allowlist or declined gate leaves the native `bash` untouched.

**Owning the name reaches the `<tools>` line (T18, S12).** Pi builds that section from `definition.promptSnippet` alone, and `prepareLoadout` reaches a tool's `description` only, so while `bash` stayed native the host's own line — "Execute bash commands (ls, grep, find, etc.)" — kept instructing the habit and no loadout could rewrite it. The replacement therefore spreads the host's own `createBashToolDefinition`: `outputSchema`, `constrainedSampling`, `label`, `prepareArguments` and the renderers are the host's own objects and functions, the parameter schema is a plain-object root that keeps the host's `command` and `timeout` properties by reference and adds one optional non-empty string `workdir` (required stays `["command"]`, with no composition keyword and no serialised `~` key), and this package supplies `promptSnippet`, `promptGuidelines` and a delegating `execute`.

**The shipped guidelines name the file tools, deliberately.** The guidelines name `read`, `search` and `edit` and the shell commands those tools replace (`cat`, `sed`, `rg`, python one-liners). This reverses L53 in `odd/tasks/tool-surface.md` for measurement: under the single base-surface design base tools are always declared, so the guidelines name them directly. Measured on real repositories, the class-only wording did not move model behaviour — most tool calls stayed on `bash` — so naming the tools directly is the shipped wording. The snippet stays tool-free (`Run shell commands with bash`).

**`execute` is a delegating wrapper.** It builds the host definition per call with the session's live shell settings — `shellPath` normalized as described below and `shellCommandPrefix` verbatim, both read on every call so a reloaded setting is obeyed — and forwards all five arguments (`toolCallId`, `params`, `signal`, `onUpdate`, `ctx`) unchanged, returning the host's result unchanged. When `workdir` is absent it passes today's exact params and ctx through; when it is present the wrapper resolves a relative path against the call's cwd (`ctx.cwd` when present, else `process.cwd()`), passes an absolute path as given, calls the host with `{...ctx, cwd: resolvedWorkdir}`, and strips `workdir` from the params passed down. The host still validates that the directory exists, so no second refusal is added and the workspace is not restricted (native `bash` can already `cd` anywhere). What it adds is exactly those settings: the host's own factory is never handed a session `shellPath` by an extension. It is not the host's function object, and a probe that compares function identity reports `false`, correctly. Everything the model and the caller receive is produced by the host's code: the command is spawned, streamed, truncated, saved and reported there, and `details` (`BashToolDetails | undefined`), `structuredContent` (`BashToolOutput`), `isError` and every error string are the host's.

**Execution results are byte-identical with two exemptions.** A call reaches the host's own `execute`, so its text and status are the host's. Two values in the result are not comparable across two runs and the differential suite therefore exempts them, comparing what can be compared instead: the **spill path** — the temp file the host writes when a capture is truncated — differs per run by construction, so the suite compares the two files' *contents*; and **`wall_time_seconds`**, which differs by timing, so the suite requires the two runs to agree within one second. Everything else is compared exactly: the text, the error state, `details` keys and values, and `structuredContent` keys and values, across five cases (a successful command with stdout, a non-zero exit code, output on stderr, output large enough to truncate, and a timeout).

**`shellPath` is normalized the way the host normalizes it before it is used.** The host never hands the raw setting to `createBashToolDefinition` — `SettingsManager.getShellPath()` returns `shellPath ? normalizePath(shellPath) : shellPath` (`dist/core/settings-manager.js:784-786`) and only that value reaches the definition the host builds (`dist/core/agent-session.js:3126-3135`). The normalized value is not on the extension surface (`getSettings()` returns the raw merged settings), so this package replicates the host's own normalization exactly — `~` and `~/<rest>` expansion against the home directory, a Windows drive path, a `file://` URL, and nothing else, because the host resolves nothing else — and a real-host matrix pins the agreement for a tilde, an absolute path and an unset value in both configurations.

Prompt snippet (shipped): `Run shell commands with bash` — one line, under 80 bytes, naming `bash` and no other tool.

Prompt guidelines (shipped, three short bullets, each naming `bash`):

- For files use read, search, edit — not bash cat, sed, rg, python.
- Use bash to inspect PI_* variables.
- Each bash call is a fresh shell: never use `cd`; pass `workdir` — `bash({command:"npm test",workdir:"app"})`.

A test asserts the snippet exists, names `bash`, stays under 80 bytes, that every guideline names `bash`, and — mechanically — that the guidelines and the description sentence name exactly `read`, `search` and `edit` as whole words in any letter case while the snippet names only `bash`. The names that may not appear anywhere are `find`, `ls`, `write`, `explore`, `recall`, `grep` and the phrase "search tool"; plain English verbs and the shell commands the guidance replaces are allowed. The real-host suite covers four sessions: the full native surface, an allowlist narrowed at `session_start` by another extension, one narrowed inside another extension's own `before_agent_start`, and one whose loadout hides a declaration. In all four, the `<tools>` row is this package's snippet while the guidelines and the description sentence name `read`, `search` and `edit`.

**Owned description.** The host's exact text is the prefix, followed by `BASH_PURPOSE_CLAUSE`: "Use bash for builds, tests, Git, programs; use `read`, `search` and `edit` for files." Under the single base-surface design the clause names those base tools unconditionally. It is part of the owned definition, so direct declarations and Codemode introspection can retain it even when a later hook rebuilds a description from the registered definition. It does not block, rewrite or annotate any command or change what a script receives. The older `BASH_DESCRIPTION_LINE` ("Use read, search or edit for files, not cat, sed, rg.") remains a separate, augmentation-gated loadout line, added whenever `bash` is declared and the arm is on; the host's Codemode rewrite can supersede that optional line.

**A native `bash` — the fallback when the shipped replacement or its gate declines — keeps the host's own description, plus one line while the arm is on and a carrier is admitted** (in `augmented` mode with the arm on but no admitted carrier the seam does not run and the declaration stays the host's), added through the loadout seam: see [the loadout seam's four lines](#the-loadout-seams-four-lines-t4-s2s10s12-write-line-t2). Its schema, execution and result are the host's, as they always were.

**Preserved:** native schema unchanged initially; command bytes, cwd, env, timeout, signals, stream updates, exit/error and side effects preserved. All scripts, including independent batches, conditional lists, pipelines and unknown constructs, execute unchanged once.

**`workdir` (owned replacement only).** Optional non-empty string; description: "Working directory for this command. Defaults to the session working directory; a relative path is resolved against it." A call without it keeps the host's exact params and ctx; a call with it delegates to the host with the resolved directory in `ctx.cwd` and `workdir` stripped from the params, so the host's own execution, bytes, truncation, spill and existence check are unchanged.

**Normalization:** recognized standalone commands and reliably attributable mixed reports may be normalized after execution; no silent external optimizer substitution or command rewrite, and equivalence-proven routing stays experimental. If an owned wrapper is required for pre-truncation capture, test native equivalence.

**Status reporting:** preserve aggregate exit status and label per-operation status as reported or unknown unless host-verified. A result with nonzero exit, unknown exit, cancelled or timed out must say so. Return actual current totals and a recall reference only when stored and authorized, and do not claim to have full stdout/stderr when native truncation has occurred. See [Shell specification](../docs/SHELL_EXECUTION.md).

**Non-code enrichment:** document and configuration search output is enriched through the existing conservative command classification after execution only: a recognizable documentation or configuration search may gain a short labeled note (heading ancestry or key path for the paths it matched), and no part of the script is intercepted, split or re-executed.

**Structural annotation of a literal search or read (T10, S2/S10):** behind `features.augmentation` (default `false`), a capture may gain **one** delimited block, appended after the host's bytes. Nothing native is reordered, truncated or reformatted: every added byte is after an exact prefix, and the block is marked as an addition by its own delimiters. Its job is the answer to "bash for everything": it names the tool that does the same job with structure, and gives the structural facts only when they are cheap.

- **What earns one.** Exactly three shapes, each recognized from the existing conservative classifier's own verdict and never from a second parse of the command: a text search (`grep`, `rg`), a path search (`find`, `fd`), a plain read (`cat` with path arguments only, `sed -n <start>[,<end>]p <path>`). A text search that is one identifier also earns the one graph query; anything else gets the naming line and nothing invented.
- **What never earns one.** A pipeline, a list, a redirection, a background job, a subshell, a glob, an expansion, a command substitution, an unknown wrapper or alias (`xargs`, `env`, `timeout`, …), a `find -exec`, a shell invocation, and any capture the classifier cannot bound. A nested codemode call is never annotated, and a result the hook cannot read passes through untouched.
- **The one graph query.** At most one, only for a text search whose pattern is exactly one identifier, bounded by `BASH_ANNOTATION_DEADLINE_MS` (2 000 ms), with no source text, no expansion and at most three candidates. It passes **`lazyIndex: false`**, exactly as `grep` does: a `bash` call reads an index that already exists or reports it missing, and never pays a hidden index build. Only a range the graph marked current against the authoring bytes is printed. When the output pipeline already classified the same capture, its verdict is reused and no pattern is read a second time, so that path prints the naming line and the pipeline's own statement and asks the graph nothing.
- **A graph that cannot answer.** One line stating the provider's state and that no range was guessed, naming no optional tool, for every state: not initialized, unavailable, denied, timed out, failed, or authorized without a structural backend. A missing index is never reported as an empty answer and never as a definition.
- **Bounds.** At most `BASH_ANNOTATION_MAX_LINES` (3) lines and `BASH_ANNOTATION_MAX_BYTES` (768) bytes, under the generic annotation bounds; a line is printed whole or dropped whole, so no claim is ever cut mid-sentence. A block that does not fit is dropped from the end, so the naming line is the last thing to go.
- **The result keeps its shape.** The hook rewrites text content only. `details`, `isError` and `structuredContent` are returned exactly as the host produced them; a hook that replaced content without them would drop `structuredContent` for every downstream reader, which is a regression, not a feature.
- **One-shot with rearm.** A lane (`search`, `path-search`, `read`, `ranged-read`) is annotated once per task/session slice; the latch is acquired only when the block is actually appended. A successful direct (non-nested) `search`/`grep` result rearms search, `find`/`ls` rearms path-search, and `read` rearms read/ranged-read; failed/cancelled/nested/unrelated results and repeated Bash captures do not rearm. The composition clears all lanes from its existing `session_start`; a single `before_agent_start` reset handler is registered lazily only when `features.augmentation` is on, preserving the host handler inventory with the arm off. The naming line is the published alternative for the lane, unconditional under the single base-surface design; no active-set stripping is applied.
- **Off by default.** With `features.augmentation: false` the command is not even classified: the result is byte-identical to the host's.
- **Bounded verification nudge (T2).** With `features.augmentation` on and registered lazily at the first `session_start` that enables it (nothing at load; arm-off hook counts unchanged), a successful direct non-nested `edit`/`write`/`rewrite` mutation (including edited entries of a partial batch) opens one episode. A direct plain Bash project check/test/build/lint/typecheck command with a reported numeric exit status closes it — pass or fail; project script names with `test|build|lint|typecheck|check|verify` tokens count, common runner flags before the subcommand are skipped, and `node --test` counts only when no positional script precedes `--test`. Git/status/other shell, wrappers, nested or exit-status-less results do not clear it. On a completed `turn_end` with zero tool results and an unverified pending episode, the hook appends exactly one hidden `custom_message` (display false, tool-agnostic text asking for project verification or an explicit unavailable/skipped statement) and returns `continue: true`, preserving prior entries and never duplicating the custom type; repeat finishes do not nudge again, and `before_agent_start`, `agent_start` and `session_start` reset it. Tool results are never modified and no tool is blocked or named.

### edit

The status note of the `read` section applies here too: documentation, not guarantees; the tests are the authority.

Strategy: native-compatible **replacement** (same name, same contract), registered only in `integration.mode: "replacement"` with `edit` in `integration.replaceTools`, and only when the pre-registration gate of [ADR-0012](../docs/adrs/0012-same-name-replacement.md) allows it.

**One file per call: required `path` plus required non-empty `edits[]`.** The exposed schema is one plain object with exactly the properties `path` and `edits`, both required (`required: ["edits", "path"]`), `path` a non-empty string and `edits` an array with `minItems: 1` of flat item objects. There is no top-level `files`, `replace_all`, `range`, `symbol`, `newText` or `oldText` in the exposed schema, and no provider root union is composed: each item schema is one flat object carrying every field any kind uses (`oldText`, `newText`, `replace_all`, `range`, `content`, `symbol`, `part`), and the handler enforces exactly one kind per item. Multi-file work is not `edit`'s role: use `rewrite` for a scoped multi-file change, and one `edit` call per known file otherwise.

```ts
type EditItem =
  | { oldText: string; newText: string; replace_all?: boolean }
  | { range: { startLine: number; endLine: number }; content: string }
  | { symbol: string; part: "definition" | "before" | "after"; content: string };
type EditCall = { path: string; edits: EditItem[] };
```

**All items resolve against the ORIGINAL file snapshot; one atomic write.** Array order is irrelevant to the outcome: every item is matched/computed against the bytes as read, then all spans are applied in one write inside the host's per-file mutation queue. Any overlap between replacement spans (literal matches, line ranges, symbol definitions, symbol insertion boundaries) refuses the whole call with nothing changed: `edit: edits[<i>] overlaps another edit in <path>; nothing was changed.` Adjacent replacement spans are allowed. Conservatively, an insertion point that coincides with a replacement span's start or end, lies strictly inside a replacement span, or coincides with another insertion point is also an overlap (the order at a shared boundary is ambiguous); refuse and split the call. A later item that matches only text an earlier item created is a zero-match against the original, not a success.

**Pure text delegates to the host; everything else uses the owned engine.** When ALL items are text without `replace_all: true`, the call is delegated verbatim to the host's own edit definition (exact/fuzzy parity, host diff, `details` and error strings). Mixed calls and any `replace_all: true` item use the owned engine (exact literal matching there, LF-normalized with original byte/EOL preservation), inside the same host per-file queue — never a second queue for the same path, which would deadlock the per-path chain.

**Text items** `{oldText, newText, replace_all?}`: `newText` is reserved for `oldText`/`newText` pairs. Normally exactly one exact match is required: 0 matches refuses with `edit: edits[<i>] matched 0 times in <path>; nothing was changed.`, more than one refuses with `edit: edits[<i>] matched <n> times in <path>; expected exactly one match (set "replace_all":true on the item to replace every occurrence); nothing was changed.`, an empty `oldText` with `edit: edits[<i>].oldText must not be empty in <path>; nothing was changed.`, and identical `oldText`/`newText` with `edit: edits[<i>] in <path> has identical oldText and newText; nothing was changed.` `replace_all: true` (per text item only) replaces every occurrence in the original snapshot. Single-item owned success text is `Successfully replaced <n> occurrence(s) in <path>.`

**Lines items** `{range:{startLine,endLine}, content}`: 1-based inclusive like `read`; `content` replaces the complete selected lines. `\n` separates content lines; one optional trailing `\n` is the final line terminator and does NOT create an extra blank line (content `"b1\nb2\n"` on line 2 yields lines `b1`, `b2`); an extra trailing newline means an extra blank line (content `"c1\n\n"` yields `c1` then a blank line); `content: ""` deletes the selected lines and their terminators. Examples: `{range:{startLine:2,endLine:2},content:"beta"}` rewrites line 2; `{range:{startLine:2,endLine:3},content:""}` deletes lines 2-3. Separators take the target range's EOL style (CRLF when the last selected line ends CRLF, otherwise LF); untouched bytes and any BOM are preserved exactly; a range ending on an unterminated EOF line adds no terminator. Out-of-range refuses with ``edit: edits[<i>] range <start>-<end> is out of range for <path> (<n> line(s)); use `read` to re-read the file and retry within 1..<n>; nothing was changed.``, and identical content refuses with `edit: edits[<i>] produced no change in <path>; nothing was changed.` Single-item success text is `Successfully edited lines <start>-<end> in <path>.`

**Symbol items** `{symbol, part, content}`: `part` is REQUIRED (symbol+content without `part` is refused: `edit: edits[<i>] symbol edit requires a non-empty string "symbol", a required "part" of "definition", "before" or "after", and a string "content"; nothing was changed.`). Resolution runs against the original snapshot inside the per-file mutation queue through the same pre-host-read half `read` uses (`resolveSymbolRange` in `lib/pi/tools/read.ts`: structural port, `lazyIndex: false`, never a text-search guess). `part: "definition"` replaces the whole definition lines (signature + body) with `content` under the same line/EOL rules as a lines item (empty content deletes the definition); success text is `Successfully edited symbol "<name>" lines <start>-<end> in <path>.` `part: "before"` inserts `content` immediately before the definition and `part: "after"` immediately after it (the way to add a sibling member or variable), ensuring newline separation in the definition's ending style — content lines are joined with that ending and terminated, except that `after` a definition ending at an unterminated EOF adds a separating newline before the inserted text and no final terminator after it; e.g. `{symbol:"other",part:"before",content:"export const middle = 15;"}` inserts that line directly above `other`'s definition. Empty `before`/`after` content refuses with `edit: edits[<i>] symbol "<name>" part "<part>" requires non-empty "content" to insert; nothing was changed.` Every resolution refusal mirrors `read`'s with an `edit:` prefix and writes nothing, including not found and no-provider forms (``edit: symbol "x" was not found in <path>; use `read` with offset/limit or `search` for the identifier`` and ``edit: symbol "x" cannot be resolved from <path>: no structural provider is composed; use `read` with offset/limit or `search` for the identifier``). Two primary definitions of the same name refuse as ambiguous — `edit: symbol "x" is ambiguous in <path>: <n> primary definitions (lines <ranges>); pass a lines {range,content} edit with explicit lines instead; nothing was changed.`

**Validation refusals (handler, before any IO for shape errors).** Missing/empty `path`: `edit: "path" must be a non-empty string; nothing was changed.` Missing/non-array/empty `edits`: `edit: "edits" must be a non-empty array; nothing was changed.` The retired batch form: `edit: "files" is not supported by "edit"; use "rewrite" for multi-file changes or one "edit" call per file; nothing was changed.` Unknown top-level field: `edit: unknown field "<field>"; pass only "path" and "edits"; nothing was changed.` Item not an object, an unknown item field, mixed kinds, an ambiguous bare `content`, and each kind's missing/wrong-typed fields refuse with their `edit: edits[<i>] ...; nothing was changed.` messages (quoted in the tests), as do non-integer/out-of-bounds line ranges and unpaired-surrogate `content`. Nothing is written on any refusal.

**Legacy compatibility lives in `prepareArguments`, not the schema.** A legacy `{path, oldText, newText}` call maps to one text item; top-level `range`+`newText` maps to one lines item with `content: newText`; top-level `symbol`+`newText` maps to one symbol item with `part: "definition"`; a singleton `edits` object (or its JSON string) maps to a one-item array. Top-level `replace_all` is consumed only when every item is text and each item's own flag is absent or agrees with it; a mixed text+range call or a conflicting per-item flag keeps the top-level field and is refused by name (never silently dropped). A JSON-string `edits` array still parses. Mixed legacy selectors (e.g. `range` and `oldText` together) are never silently picked between: they are left for validation to refuse with nothing changed.

**Owned-engine safety.** Inside the queue the file is read fresh, strict UTF-8 is required (`edit: file is not valid UTF-8 in <path>; nothing was changed.`), a stale snapshot refuses before computing, and bytes are re-read and compared immediately before the single write (``edit: file changed after it was read in <path>; use `read` to re-read the file and retry fresh; nothing was changed.``). The owned engine writes atomically: it resolves symlinks to the referent so the symlink itself stays in place, writes the complete final bytes to an exclusive temp file in the referent's directory, preserves the target mode, then renames it over the referent (cleaning up the temp file on recoverable failure); a file-size-limit signal during the temp write is converted to an EFBIG refusal so the temp file is removed and the original bytes stay intact, while an uncatchable process kill can still leave that temp file behind. It then refreshes the snapshot from the final bytes. Pure-text calls delegated to the host keep the host's own write behavior. The pre-write comparison narrows but cannot eliminate an external writer racing after it.

**Stale-read guard.** Before mutating, when a session snapshot exists and the current raw bytes hash differs, `edit` refuses with `edit: file changed on disk since it was read in <path>; nothing was changed.` — for delegated pure-text calls before the host runs, and for owned calls inside the queue on the bytes just read. A successful edit refreshes that file's snapshot from the final bytes (over the 2 MiB snapshot cap the snapshot is forgotten); with no snapshot the edit fails open to native behaviour. Snapshots clear on session start, compaction and shutdown.

**Results and invalidation.** Owned details are `{path, changed: true, edits: [{kind:"text",occurrences} | {kind:"lines",range,replacedLines} | {kind:"symbol",symbol,part,relativePath,range,replacedLines}]}` (single-item calls also carry the item's `range`/`replacedLines`, `symbol`, or `replaceAll`/`replacements`/`occurrences` fields). Multi-item success text is `Successfully edited <path> with <n> edits (edits[0] <what>; ...).` No digest is exposed. The mutating-tool observer (`lib/pi/hooks/mutation-result.ts`) reads `details.path`/`changed` for this single-file tool, so a proven owned or delegated change invalidates once for the session; the per-file `files` reading there now serves only `rewrite` applies, where only `edited` entries invalidate. A refused edit changes no byte and invalidates nothing; a failure during the host's own in-place write is not a refusal and is not made atomic by this package.

**Concurrency.** Every file mutation goes through the host's `withFileMutationQueue`, keyed on the resolved absolute path, so concurrent calls naming the same file serialise instead of both reading the original bytes, while disjoint files proceed independently.

Description append (shipped, after the host's exact text): "One file per call (path + edits[]); use rewrite for multi-file changes." Item forms remain in the guideline and schema, not repeated in the append. Prompt metadata (shipped): both fields are declared here. Snippet: "Edit with edit: `edits` applies typed items to one file". Guideline (shipped): "Use `write` for a new whole file or full replacement; use `edit` for targeted changes in one file: `edit({path,edits:[{oldText,newText}]})`, lines `{range:{startLine,endLine},content}`, symbol `{symbol,part,content}`; combine items in one call (all resolve against the original file, overlaps refused). Literal repeats: per-text-item `replace_all:true` inside `edits[]`. Several/unknown files: use `rewrite`. Stale refusal (changed since read): use `read` to re-read the file and retry fresh." The host's matcher also accepts a unique fuzzy match on the delegated pure-text path, so uniqueness wording there is guidance and not a condition the tool enforces.

Rules for an edit:

- Resolve every item against the original file; refuse the whole call on any overlap; write once.
- Report the outcome by name and item; never claim a refused call changed anything.
- Invalidate after a proven change (`details.path` with `changed` not false); a refusal invalidates nothing.

### rewrite (scoped multifile literal and syntax-aware rewrite, T2–T3)

Strategy: new tool (`lib/pi/tools/rewrite-tool.ts`, `createRewriteTool({ activeWorkspace })` → `{ definition, clearPendingPlan }`), registered by the composition whenever `features.rewrite` is on (the default) and the host's active tool set is readable (`readActiveTools` known). A project configuration layer may only tighten `features.rewrite` off, never turn it on. There is no project-trust condition: Pi trust gates loading project-local settings and extensions, never tool access. Every execute re-checks the flag and the host active set — known **and containing `rewrite`** — and resolves the current canonical workspace fresh through the existing workspace resolver: a call cwd that resolves to a different workspace than the session's, or no live session, is denied before any file is touched. Registration deliberately requires only a readable active set, never the membership: a host can only list a tool after it is registered, so requiring the listing first would make the tool unregistrable. The captured session state (identity, flag, release, active membership) is rechecked after the resolver returns, so a session that ends or reloads while resolution is in flight cannot authorize the call it captured. There is no caller-named workdir and no `process.cwd()` fallback. Registration never alters the host's own `edit`/`search` exposure, and no `tool_call` blocker or `setActiveTools` call is involved.

**Forms (mutually exclusive, flat root).** The shipped description carries one example per form — literal `rewrite({scope:"src",oldText:"foo",newText:"bar"})`, syntax-aware `rewrite({scope:"src",pattern:"console.log($A)",replacement:"logger.log($A)"})` with a capture, and apply-only `rewrite({planRef})` — and states PHP/Vue syntax-aware is unsupported. It also states the adoption bridge: use `rewrite` for a multi-file rename/AST rewrite across unknown or many files (what a python/sed loop would do), preview then apply `{planRef}`; for one or a few known files use `edit({path, edits:[...]})`. The declaration ships `promptSnippet` and the `promptGuidelines` entry (shipped): "One/few known files: use edit({path,edits:[...]}); many/unknown files: rewrite." — the edit bridge only; the multi-file trigger stays in the description. Literal preview: `{scope, oldText, newText}` — `scope` names a workspace-relative directory or file (no default whole-workspace search), `oldText`/`newText` are literal, case-sensitive strings. Syntax-aware preview: `{scope, pattern, replacement}` — `pattern` matches one AST node with `$NAME`/`$$NAME`/`$$$NAME` captures and `replacement` is the template (empty replacement deletes the matched node; identical pair refused); the multi-language grammars shipped in `lib/pi/tools/ast-languages.ts`: builtin JS/TS/TSX plus Python, Rust, Go, Java, C, C++, C#, Ruby, Lua, Bash, JSON and YAML via lazy optional `@ast-grep/lang-*` (loaded lazily); PHP and Vue are deliberately unsupported with an honest `unsupported-language` refusal, with no literal fallback — an absent/broken optional backend, unsupported language, parse ERROR, malformed, unbound-capture or multi-statement pattern also refuses honestly, never literal fallback. Nested matches are skipped outermost-wins and counted (`skippedNestedMatches`). Apply: `{planRef}` alone, using the opaque `planRef` a preview returned; a caller never supplies the frozen plan, and preview fields beside `planRef` (or any unknown field) are a typed error that changes nothing. One pending plan exists per session: a matching `planRef` is consumed before any awaited apply, a new preview replaces it, and the composition clears it on session start, session shutdown and session-tree navigation.

**Scope refusals name the next step.** A scope that is not an existing workspace-relative path refuses with `rewrite: scope "<scope>" was not found in the workspace; check that scope is an existing workspace-relative path; nothing was previewed.`, and a scope outside the workspace or through a symlink refuses with `rewrite: scope "<scope>" is outside the workspace or resolves through a symlink; pass a workspace-relative path inside the workspace that is not a symlink; nothing was previewed.`

**Preview writes nothing.** Its typed result (`details` and `structuredContent`) is `{ outcome: "preview", mode?, scope, complete, capped, capReason?, coverageIncomplete, incompleteReason?, targets, ineligible, omittedIneligible, scannedFiles, scannedBytes, planRef? }`, where each target is `{ path, occurrences, beforePreview, afterPreview, previewTruncated, omittedBeforeChars, omittedOriginalAfterChars, omittedAfterChars, transformedLengthChars, outputExceedsBound, skippedNestedMatches? }` and each ineligible entry is `{ path, reason }` (including `unsupported-language` for syntax-aware preview on unsupported extensions). A `planRef` is issued only for complete coverage with at least one target and no target past the output bound; otherwise the preview still reports honestly and issues none. AST preview samples anchor the exact first changed span and preserve BOM/CRLF mapping. The model-visible preview text is a compact target/occurrence/scope summary (plus `planRef` and a bounded per-path count list); the full bounded `beforePreview`/`afterPreview` samples stay in `details`/`structuredContent`.

**Apply is exact and not atomic.** `{planRef}` revalidates eligibility and the previewed bytes (for AST, re-parses the same snapshot and requires identical occurrence count and span signature), then applies exactly the previewed file/replacement set — it discovers no new matches. Success is `{ outcome: "applied", files, edited, failed, notAttempted }`; a partial apply is an `error` outcome (`isError: true`) whose `files` say `edited`/`failed`/`notAttempted` per file, edited files stay edited, and there is no rollback claim. Each file entry is `{ path, status, occurrences?, error? }`. Admission and form failures are `denied`/`error` outcomes with a `message`. No snapshot hash, frozen plan or absolute workspace root is published; outputs stay bounded; AST backend reparse applies one target at a time and never stores all transformed outputs; applying runs no tests automatically (the auto-test hook is a separate opt-in that does not observe `rewrite` results).

**Invalidation.** `rewrite` results pass through the one existing mutating-tool observer (`lib/pi/hooks/mutation-result.ts`): `edited` entries in `details.files` invalidate cached evidence even when the aggregate result is an error; `failed`/`notAttempted` entries, previews and denials never do. An `apply` also refreshes the session read snapshot per edited file; the stale refusal on apply uses the existing frozen preview hash, not the read snapshot.

### The loadout seam's four lines (T4, S2/S10/S12; write line T2)

`bash`, `find`, `ls` and `write` keep the host's schema, execution and result. What the model reads about them gains **one line each**, delivered through `prepareLoadout` as a `descriptions` change ([ADR-0003](../docs/adrs/0003-pi-1-8-host-contract.md), [ADR-0012](../docs/adrs/0012-same-name-replacement.md) §4): descriptions only, no parameter, no execution change, nothing native rewritten. The seam can replace a description but not append to one, so the text below is appended to **the host's own description, read from the loadout at call time** — the host's bytes stay an exact prefix and this package never copies them.

Shipped text, verbatim:

| Tool | The added line |
|---|---|
| `bash` | Use read, search or edit for files, not cat, sed, rg. |
| `find` | Use it for files by name; use `grep` for content with file paths and line numbers. |
| `ls` | Use it for directory entries; use `grep` for content with file paths and line numbers. |
| `write` | Use write to create a new file or replace the whole file; use edit for targeted changes. |

**Byte budget: 512 bytes at most across all four descriptions together** (`LOADOUT_DESCRIPTION_MAX_ADDED_BYTES`), counted as each line plus the one space that joins it to the host's words. As shipped the four add **313**: 54 for `bash`, 83 for `find`, 87 for `ls`, 89 for `write`. The number is a contract, not a note: a test recomputes it from the strings and fails when the total exceeds 512. Arm P measured a global prompt block as zero `explore` calls plus the only lost cell, so the addition is the part that has to be justified and counted — four lines is the ceiling, not a target.

**Gate: `features.augmentation`** (default `false`). The arm already means "this package annotates the host's own tools for the model" — the delimited block on a `read` result and on a `bash` capture are the shipped half, these four lines the declaration half — so it is the same owner, the same measurement and the same switch, and it does not add a flag nobody can close. With the flag off the arm registers no carrier of its own and every hook it does reach returns no rewrite, so **the declaration of every tool this package does not own** is byte-identical to the host's and a default install gains no byte from the seam. An *owned* definition keeps its `prepareLoadout` hook in either arm (it is the hook that carries the seam when the arm is on), and with the arm off that hook answers with no `descriptions` map at all.

**What byte-identity does and does not cover.** The guarantee is about the seam, not about the session: it holds for the descriptions this seam rewrites, and it cannot hold for a tool this package owns, whose declaration carries its own `<tools>` metadata and its own words in either arm. The seam's added line is not always-there metadata: it appears only while `features.augmentation` is on. The arm gates that line and the registration of the fallback carrier; it does not gate a same-name registration. So in `integration.mode: "replacement"` turning the arm off removes only the seam's line on `find`, `ls`, `bash` and `write`; the owned Bash purpose clause and `<tools>` metadata remain in place. `tests/integration/compat/descriptions-request.test.ts` measures exactly that split on the first request.

**The carrier is a tool the session already declares.** A `prepareLoadout` hook runs only for an *admitted* tool, and admitting one means being named by the host's own tool selection, so the cheapest carrier is a tool the user already asked for. In `integration.mode: "replacement"` this package registers `read`, `grep`, `edit` and `bash` itself, so each of those definitions carries the hook through `withDescriptionLoadout` and nothing extra is declared — the common configuration needs no name of ours in `--tools`. Those carriers hide nothing: an owned tool is a real declaration, and the rule "the model sees the native set with different words and no extra tool" applies to a carrier that exists for the hook alone. When this package owns no declared tool — the default `augmented` mode — the session-start registration falls back to `surface_descriptions`, which owns no native name, declares no `promptSnippet` and is added to `hiddenDeclarations` in the same call: it stays active so the hook runs and is absent from every request. The interface probe verified that shape on the real host (`tests/integration/visibility/loadout-metadata.test.ts`), and `tests/integration/compat/descriptions-request.test.ts` verifies both shapes at request level.

**The host filters what it does not admit, so the seam can be inert. Measured, with a cause.** A registered tool that the host's tool selection (`--tools`/`--exclude-tools`) does not name is filtered out of the definition registry *before* any loadout is computed (`_isAllowedTool` in `dist/core/agent-session.js` 1.10.0), and hooks are collected from the declared set only. No carrier in that set means no hook, no error and no line: the arm is on and every declaration stays the host's own. Two invocations were measured on 1.10.0 with `features.augmentation: true` and the same configuration — `--tools "read, grep, edit, bash, find, ls, surface_descriptions"` carries the lines in the first request, and `--tools "read, grep, edit, bash, find, ls"` carries none. The remedies are to admit the carrier (`--tools "…,surface_descriptions"`) or to add it to the defaults instead of the allowlist (`-t "+surface_descriptions"`, which is the documented meaning of a `+name` entry). Ownership removes the question: with `read`, `grep`, `edit` or `bash` replaced there is no name to admit, because the user already named it. Silently running an arm that cannot apply is the defect this section exists to stop, so `doctor` reports the seam in one line, in one of five states: **on** (naming the carriers this session declares), **off** (the flag is off), **unknown** (the host did not report its inventory, or did not report its active tool set — either is enough — so reachability cannot be checked), **inert** (the selection admits no carrier; the line names both remedies above), and **inactive** (the carrier is registered and admitted and this session does not declare it, because it was deactivated through the API or the `/tools` switch after admission — no `prepareLoadout` hook runs for a tool in no request, so reporting `on` there would describe a line the model never receives).

**Registration timing.** The fallback carrier is registered from `session_start`, when the effective configuration — and so the arm — is known; the owned carriers are registered at load because a same-name replacement has to be. Both are early enough for the first request: measured on 1.10.0, a `session_start` registration is in place before the host computes the loadout of the first run, in both `--mode rpc` and print mode. What must not move is the decision: the hook reads `features.augmentation` on every call, so a configuration reloaded mid-session stops or starts the rewrite without re-registering anything.

**Delivery depends only on the declared target.** The description map is deterministic for the same `loadout.declared` and does not append a line already present. Under the single base-surface design a line is added whenever its target tool is declared and the augmentation arm is on; no line waits for any other tool. The `write` line names `edit` explicitly for targeted changes. A real first-request test pins that the published write line is unchanged by a loadout hide of `edit` in its probe; neither Codemode visibility nor any provider-specific payload is changed. **Pi 1.10 dynamic-lifecycle ceiling (measured limit, recorded T2):** this seam can change only `description` and `hiddenDeclarations`. It cannot reach `promptSnippet`, parameters, execution, or hook ordering relative to another extension's hides — all loadout hooks run against the same snapshot before hides are projected — so no deeper native-`write` guidance lifecycle is reachable through the host API today. Native `write` execution is already covered by shipped runtime pieces (the mutation observer's bounded snapshot refresh for proven native writes in `lib/pi/hooks/mutation-result.ts` and the opt-in write auto-test hook), so no other `write` runtime change is safe or needed without a host API for it; the description line above is the whole of this change to `write`.

**What the host actually does with the rewrite** (observed in `@earendil-works/pi-coding-agent` 1.10.0, `dist/core/agent-session.js`): `_applyToolLoadout` spreads the map onto each declared tool (`{...tool, description}`) and that object list is what the request carries, so the added line reaches the model in the tool declaration; a `parameters` change is never read, which is what keeps this metadata-only. `promptSnippet` is **not** reachable: the `<tools>` section is built from `_toolPromptSnippets`, so the host's own `bash` line — "Execute bash commands (ls, grep, find, etc.)" — is still in the system prompt. The seam rewrites the declaration beside that line, not the line itself; this package rewrites the snippet only by owning `bash` (same-name replacement, different execution), which an augmentation may not do; the seam never does, although any other extension can change the row through its own `before_agent_start` handler without registering a tool, and this package does not defend against that because its text is static and does not follow the session's declared set. Prompt caching is unaffected in the ordinary case: the map is deterministic per session, so the rewrite is identical on every request and does not move a cached prefix mid-session.

**Effect on selection: unmeasured.** No cell has run with this text. That the model's first tool changes because the declaration says what each tool is for is a hypothesis derived from the training prior and from arm P, not an observed result; the model-free probe (T1) and the paid run (T7) are what would judge it. Until one of them reports, this ships behind its gate with the byte count above, and nothing here is reported as a saving.

**Not rewritten:** `read`, `grep` and `edit` already carry their own description and prompt metadata, and their own tests pin it; rewriting them here would contradict what they ship. `write` gains only the one description line above; its schema, execution and result stay the host's.

### write, find, ls

No schema change. Use exact native write behavior, no implicit source mutation or retry. The `write` description gains the one loadout line naming `edit` for targeted changes while `features.augmentation` is on and `write` is declared (see the loadout seam above); arm-off declarations stay byte-identical. Invalidate affected caches after actual changes; uncertain partial writes mark dirty. `find`/`ls` retain exact scopes, ordering/limits as requested. Optional structured hints must be separated from native results. Line-anchored reference and semantic edit are gated experiments.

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

### activity_search / activity_get (experimental, gated by `features.repositoryActivity`)

Both tools are registered at `session_start` only while `features.repositoryActivity` is on (factories: `lib/pi/tools/activity.ts`, `registerActivityTools`/`createActivitySearchTool`/`createActivityGetTool`); while the gate is off they are absent — no registration, no index, no external call. A reload that turns the gate off leaves any already-registered tool answering `unavailable` with no service construction. Sources are local commits from local git history through the injected runner, plus issues/pull requests only when the host injects a structured provider (`RegisterOptions.activityStructuredProvider`); the shipped default constructs no network/credentialed adapter, so structured kinds answer `unavailable` honestly. An optional host-injected pre-task cutoff (`RegisterOptions.activityCutoff`) filters/refuses post-cutoff items (structured items that cannot prove a pre-cutoff timestamp are refused; a surviving violation refuses the whole answer as `cutoff-violation`). Workdir resolution is guarded (realpath/scope) at the composition root. An open issue/PR is a proposal, never an approved decision; inferred co-change is never stated intent. Both tools are read-only: no mutation path exists, and execution never throws into the host loop (missing/throwing service, denied workdir, or service failure renders `unavailable`/`invalid`/`not-found`/`denied` with `isError: true`). `activity_search` ships a compact `promptSnippet` and guideline: use it first when the task is a bug fix/triage, a new feature or change with possible prior work, or a history/ownership/why question (task keywords + paths/symbols; fix/triage: types issue/pull-request + state open + include paths; feature: open issues/PRs + commits; follow refs with `activity_get`); skip it for direct known-file reads/edits or simple mechanical changes unless history/related work matters. Empty/unavailable is cheap; its description carries the same conditional trigger.

```ts
interface ActivitySearchInput { // additionalProperties: false
  query?: string;              // 1–500 chars; message/subject, paths, changed symbols, structured title/body
  types?: Array<"commit" | "issue" | "pull-request">;
  state?: "open" | "closed" | "merged" | "committed" | "draft" | "unknown";
  include?: string[];          // 1–500 chars each; repo-relative path prefixes an item must touch
  exclude?: string[];          // 1–500 chars each; repo-relative path prefixes an item must not touch
  workdir?: string;            // 1–4096 chars; defaults to the session workspace
  limit?: number;              // integer 1–50, default 10
  offset?: number;             // integer 0–10000, default 0
}
interface ActivityGetInput {    // additionalProperties: false
  ref: string;                 // 1–300 chars; recoverable handle, e.g. commit:<sha>, a short sha, issue:42, pull-request:7
  view: "summary" | "patch" | "compare" | "worktree"; // required
  workdir?: string;            // 1–4096 chars; defaults to the session workspace
  limit?: number;              // integer 1–262144; bound for patch bytes / listed paths (service caps apply)
}
```

**Output (compact, bounded, named limits — never silent truncation).** `activity_search` renders `Activity search: <status> — <total> item(s), showing <n> (offset …, limit …)`, a `Sources: commits=<n>, structured=<n>` line, then items grouped by type; each item line carries its recoverable `ref`, `[type/state/provenance/freshness]`, title, and where present date/author, touched paths, changed symbols, explicit refs and score, followed by `Next offset:` and named `Limits:` when present. `activity_get` renders `Activity get: <status> — <ref> [view <view>]` with, per view: `summary` (message body bounded, trailers, changed symbols, co-change labelled inferred-only), `patch` (bounded git-authoritative diff, truncation named), `compare` (file paths/statuses changed vs HEAD) or `worktree` (paths at the ref). `details`/`structuredContent` carry the service outcome (`status`, `ref`/`view`, `limits`, item/group data). Low-history, adapter-unavailable and cutoff-filtered states are named outcomes (`unknown`/`partial`/`unavailable`/`cutoff-violation` with reasons), never fabricated items.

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
- Structural `search`/`explore` results keep one greppable line per item (`Label: path:start-end \u2014 symbol \u2192 related \u2014 signature`), state the test static-match caveat once per test group, deliver overlapping excerpt lines of one file once, and declare per-group shown counts in the footer. The decisive `Stop:` line is last: `complete-within-scope` with no limits/unresolved = stop; partial = act on the named limit/unresolved once (narrow or query the gap, page by offset); empty is not proof of absence. A complete-within-scope footer is one compact `Coverage:` line (shown counts, providers, budget); partial/unknown results keep separate `Unresolved:`/`Limitations:` lines, providers and the budget. The budget number prices the complete visible response (the `search` route header and any past-end notice plus labels, gutters, group headers and footers, bytes/4) and equals `ceil(utf8 bytes/4)` of that full text; any overage past the token bound is named as a `token-budget:<max> exceeded-by:<n>` limit computed from the page shown, never from an unpaginated full result behind a page. An offset page (leading entries skipped, or an offset past the end) is partial behind a named `search-pagination:` limit and never claims `complete-within-scope`.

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
- **Tighten-only set.** A project layer may only turn these off, never on: `output.retainRaw`, `telemetry.includeSource`, `telemetry.includePrompts`, `features.explore`, `features.search`, `features.recall`, `features.outputShaping`, `features.knowledgeRetrieval`, `features.autoTest`, `features.rewrite`, `features.plannerBudgets`, `features.projectContext`, `features.staticAnalysis`, `features.memoryContext`, `features.handoffContext`, `features.contextReuse`, `features.fieldedLexical`, `features.repositoryActivity`, `features.testIntelligence`, `features.verificationContext` and `features.semanticIntelligence` (`PROJECT_TIGHTEN_ONLY_PATHS` in `contracts/config.ts`; the removed keys `features.executionReuse`/`features.changeRetrieval`/`features.deduplication`/`features.handoff`/`features.indexSeeding`/`features.knowledgeIndex` are rejected as unknown, never silently accepted).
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
  "providers": { "structural": "cie", "textual": "ripgrep" },
  "features": {
    "augmentation": false, "prefetch": false, "failureRetrieval": false,
    "incrementalResults": false, "explore": false, "search": true,
    "recall": false, "outputShaping": false, "knowledgeRetrieval": false,
    "autoTest": false, "rewrite": true,
    "plannerBudgets": false, "projectContext": false, "staticAnalysis": false,
    "memoryContext": false, "handoffContext": false,
    "contextReuse": false, "fieldedLexical": false, "repositoryActivity": false,
    "testIntelligence": false, "verificationContext": false, "semanticIntelligence": false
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

`features.explore`, `features.recall` and `features.outputShaping` are the gate flags, all `false` by default; `features.incrementalResults` gates the incremental output form and is also `false` by default; `features.knowledgeRetrieval` exists in `contracts/config.ts` since `37afcef`, is validated, defaults `false` and is tighten-only (`PROJECT_TIGHTEN_ONLY_PATHS`); the former `features.knowledgeIndex` was removed from the contract and a layer setting it is rejected as an unknown key (see README "Removed keys").

**Context Engine gates (slices 1–3, 6–7; all `false` by default, tighten-only in project layers, never inherited from another feature).** `features.plannerBudgets` applies the `plan.ts` task-kind + role/model narrowing for `search`/`explore` inside the shipped hard ceilings with grammar-tier-aware expansion (textual-partial and unsupported grammar tiers never expand, whatever the evidence confidence; explicitly named paths are preserved under narrowing or named as a `planner-budget-dropped-explicit-path:<name>` limit; off = shipped budgets byte-identical). `features.projectContext` wires language-neutral project rule/instruction discovery into the stable prompt prefix (generic README/docs stay discoverable only through the bounded task-text docs search below, never the per-turn stable prefix), plus git status/diff/log/blame/co-change and semantic changed-symbol diff (honest textual fallback) via an in-memory fingerprint-keyed session cache (off = no discovery, no git calls, no prompt change). `features.staticAnalysis` runs the normalized-diagnostics producer (captured Bash output, repo-configured commands; static vs executed-test labelled) and widens the verification gate to labelled claims with those diagnostics/test outcomes (off = no producer, shipped structural wrapper exactly). `features.memoryContext` enables advisory memory reads only through `RegisterOptions.memoryClient`, a client the host injects at registration — no client is shipped or loaded, writes stay off unconditionally (`allowWrites:false` forced at the boundary), and gate-off or no-client answers honestly `off`/`unavailable` without consulting anyone. `features.handoffContext` enables consumption of `RegisterOptions.handoffBundle`, keyed by worktree identity + revision (HEAD + dirty fingerprint); the receiver re-verifies identity/revision and per-span content hashes before trusting any span, re-retrieves on mismatch, rejects cross-worktree bundles outright, and preserves language/tier labels verbatim (never upgraded). Slice 0 (offline `buildContext` benchmark) and slice 5 (token ledger, below) have no gate; slice 8 is deferred. Three further default-off, tighten-only gates (never inherited) follow: `features.contextReuse` ([ADR-0016](../docs/adrs/0016-context-reuse-and-sufficiency.md)) enables the session evidence registry (bounded, ≤512 entries, keyed by workspace/session/branch/path/range/content hash), conservative hash-verified cross-tool whole-block `read` reuse, deterministic sufficiency feedback, and one constant cache-stable sufficiency prompt clause; the registry clears on compaction, session start/shutdown and `session_tree`, `unknown` is never upgraded, shell output is never durable evidence, and gate-off shipped reuse/prompt/result behaviour is byte-identical. `features.fieldedLexical` ([ADR-0018](../docs/adrs/0018-comment-and-fielded-lexical-index.md)) wires the provider `fieldedLexical` option to an in-memory fielded lexical index (name/signature/path/docs/comments/code, frozen default weights, named caps) plus tier-honest comment extraction, consulted only for explanatory queries through the provider's explanatory search branch (with the `searchLexical` seam exposed for callers/tests). Gate-on with an index manager present, comment/documentation facts persist in the existing content-addressed `blob_facts` store (parser `cie-comments`, version `v1`, kind `comments:<language>:<lexer|textual-partial>`; validated against language, byte/UTF-16 length and declarations key and restored onto the current path, so warm builds reuse them without re-extraction across sessions/worktrees; corrupt, wrong-language/tier or oversize payloads surface as named `comment-fact-unusable:<path>` / `comment-fact-not-cached:<path>:<reason>` gaps with honest re-extraction fallback, never fabricated facts), while the fielded lexical index itself remains in-memory, rebuilt from persisted comment facts + declarations — no schema bump, no FTS5/full-text table, no new dependency, no embeddings/models — and comment/documentation facts never satisfy structural coverage; gate-off no index is built or consulted, no comment-fact lookup or write happens, and behaviour is byte-identical. `features.repositoryActivity` ([ADR-0019](../docs/adrs/0019-repository-activity-and-project-change-context.md)) enables the local commit index and optional structured issue/PR adapter seam and registers the experimental `activity_search`/`activity_get` tools (below) at `session_start` only while the gate is on; gate-off there is no index, no tools and no external call, and shipped behaviour is byte-identical. `features.testIntelligence` ([ADR-0020](../docs/adrs/0020-test-intelligence.md)), `features.verificationContext` ([ADR-0021](../docs/adrs/0021-verification-context.md)) and `features.semanticIntelligence` ([ADR-0022](../docs/adrs/0022-semantic-intelligence.md)) are three further default-off, tighten-only gates (never inherited, no new tool): test intelligence appends bounded signal-based test-role labels for shown items to the provider report detail (static impact candidates only; observed coverage never inferred; nothing executed); verification context captures already-produced Bash results into a session-scoped in-memory store (raw output never retained; cleared on compaction/`session_tree`/start/shutdown; executes/skips/rewrites nothing and never substitutes for a required verification); semantic intelligence appends bounded syntactic-inferred contract hints for shown signatures (never `verified-type` except injected verified facts; no server/process/dependency started). Gate-off for all three: nothing is computed or recorded and shipped behaviour is byte-identical. With `features.projectContext` on, prompt delivery additionally searches the in-memory project documentation index with the turn's task text (never a fabricated query), applies the deterministic nearest-scope-first Rules Resolver, and renders structural change context as a textual fallback (no CIE facts are built per prompt turn, so no symbol identity is claimed there).

**Token ledger telemetry (slice 5, additive).** A telemetry event may carry an optional `tokenLedger` array (max 8 entries; absent on pre-existing events): each entry is `{ kind: "section"|"provider"|"tool", name, deliveredBytes, estimatedTokens, cacheReadTokens?, cacheWriteTokens? }` (strict schema in `contracts/telemetry.ts`; caller entries are sanitized/bounded at the recorder edge). `lib/telemetry/ledger.ts` aggregates explicit entries (which win for that event) or derives them from fields the event already carries; cache fields are present only when a provider reported them. `summarizeTelemetry().ledger` (`aggregate.ledger`) totals delivered bytes and labelled bytes/4 estimated tokens plus reported cache totals per kind/name, caps distinct keys at 64 with `omittedKeys` counted, and is telemetry-only — totals are reported, never enforced as a cutoff. When ledger entries exist, `doctor` prints the totals line, any cache line, per-kind/name breakdown lines, and an omitted-keys line if the cap overflowed.

**`read` `section` and `key` (opt-in replacement only).** These selectors exist only when the host runs with `integration.mode: "replacement"`, the name `read` is listed in `integration.replaceTools`, and the pre-registration environment gate of [ADR-0012](../docs/adrs/0012-same-name-replacement.md) allows it; when `read` is not in `replaceTools` or the gate declines, the native `read` is untouched and the selectors are not declared. With the selector present, `path`/`offset`/`limit` keep exactly the host's semantics and the host's own result shape, `section` addresses a Markdown section (duplicate headings by ancestry) and `key` addresses a JSON Pointer or a documented YAML/TOML key path, and both return exact current bytes or a refusal that names the conflict or the stale span. `offset`/`limit` together with a selector, both selectors at once, a `section` on a non-Markdown file and a `key` on code are rejected. `grep` is a replacement of its own (see §2 `grep`), independent of this selector.

`features.knowledgeRetrieval` (P1) enables the `explore.content` selector, the `read` section/key selectors and Bash annotation. It follows the existing conventions in `contracts/config.ts`: boolean under `features`, default `false`, unknown keys rejected, mapping objects merge by key and arrays replace, and a project layer may only turn it **off** — it joins the tighten-only set above. It is not restart-only; the selector is part of `explore`'s own registration, so a change takes effect on the next registration without changing another extension's metadata. There is no per-checkout documentation-index flag: the former `features.knowledgeIndex` was removed from the contract (a persistent index would additionally require the FTS5 probe from SPIKE-07 ([ADR-0011](../docs/adrs/0011-knowledge-retrieval-feasibility.md) observed it on Node 22.23.4 and 26.8.1; 22.19.0 remains unverified) and a passed B-07 result), and a layer still setting it fails validation as an unknown key.

When enabled and validated, replacement examples use `replaceTools:["read","grep","bash"]` with explicit ownership preparation. Do not assume augmented mode means schemas changed: `additive` adds tools with no modifications, `augmented` adds hooks and `replacement` is explicit per-tool opt-in; conflicting mode/list combinations are rejected or a precise migration is documented, and the mode definitions are owned by [Technical spec §1.1](../docs/TECHNICAL_SPEC.md#11-registration-and-replacement). Raw capture retention is off by default; a bounded ephemeral session store may support recall during the session subject to policy, otherwise report unavailable. Adaptive output/deltas are enabled only for validated adapters. CLI tools and backend setup remain user-owned.

## 6. Commands and diagnostics

`doctor` is registered today; the remaining subcommands are proposed. Implement them as one registered command with subcommands: `/code-intelligence`, `doctor`, `tools`, `profiles`, `prompt`, `indexes`, `metrics`, `cache`.

- The TUI shows the effective config source, active role/model, ownership, index status, feature flags and restart requirements.
- `doctor` is read-only by default. When telemetry holds token-ledger entries it also prints the ledger totals (delivered bytes, bytes/4 estimated tokens, telemetry-only — no cutoff), a reported-cache line when any provider reported cache read/write tokens, bounded per-kind/name breakdown lines, and a counted omitted-keys line past the 64-key cap; with no entries it prints no ledger lines.
- Destructive cache/index cleanup or configuration changes need explicit confirmation.
- Headless RPC never opens a UI automatically.
