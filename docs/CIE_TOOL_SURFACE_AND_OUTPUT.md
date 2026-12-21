# CIE tool surface and LLM-efficient output design

Status: design decision proposal; companion to `CODE_INTELLIGENCE_ENGINE_ARCHITECTURE.md` and
`BASH_EXPLORATION_PATTERNS.md`. Date: 2026-12-20.

## 1. Decision: one `search` front end, keep the tool list stable

**Keep a single model-facing exploration query tool, `search` (query-primary), and expand its
intents/options/output using CIE internally. Do not add new advertised tools for impact,
callers, tests, statements, glob, grep or graph navigation now.** Keep `read` for authoritative
bodies/ranges/outline, existing `edit`/`write`/`bash` for mutation/execution, and leave the
background indexer/internal typed API out of the model-facing tool list.

Why:

1. **Tool proliferation has not produced adoption in our evidence.** In the 48-cell arch
   benchmark, native Pi used Bash/search sparsely; S/SI/SX often made zero `search` calls. A
   separate `search_intents` tool got **0/8 calls**; the `bash_exploring` alias got 3 calls/2
   cells; distinct `impact`/`tests`/`explore` tools would repeat the same selection problem. The
   strict rule (`SB`) changed adoption (105 search calls/8 cells) but still needed better output
   and cost guidance.
2. **Every extra tool costs schema/prompt tokens and cache stability.** Tool schemas are
   re-sent/anchored at turn 0; adding optional tools increases prompt budget and decision space.
   Existing research/local studies show prompt-cache economics dominate long sessions and that
   freezing tool list/schema is safer than mid-session churn. The current package already has
   base tools (read/write/edit/bash/search/grep/find/ls/codemode) plus optional features; adding
   many code-intelligence tools would saturate rather than help.
3. **The missing capability is evidence, not verb names.** CIE's new operations (import/export
   statements, origin-resolved importers, callers, tests, flow/impact, paths) fit naturally as
   **intents/options and output sections under query**; the model already asks “who calls X?”,
   “which tests cover X?”, “what breaks if I change X?”, or uses `output_mode`/scope/include/
   exclude/context/limit/offset. Split tools would fragment these related facts and multiply
   prompts, not solve origin/statement completeness.
4. **Keep optional surfaces optional.** batching is parallel independent `search` calls in one turn (Codemode too) and same-anchor multi-intent in one query — the former Codemode-only batch companion was removed as redundant; `explore`/
   `recall` remain optional; CIE background indexing/status is internal (surfaced via existing
   coverage/status/doctor), not a new tool. No rename/`command` enum promotion without a measured
   benchmark win.

### When a new tool could be justified later

Only if a repeated, distinct job cannot be expressed by `search` auto-routing/options and a
benchmark arm demonstrates selection/accuracy/token benefit without cost regression. Candidate
experiments only (not shipped): a structured evidence operation for
subagents/Codemode tools, or a separate symbol-graph tool if query ambiguity cannot be resolved
by intents. Keep them benchmark-only first; do not pre-emptively add names.

## 2. Mapping Bash exploration to `search` intents (no new tools)

| Agent need / Bash pattern | `search` query intent / options (auto-detected) | CIE evidence returned (minimal, exact) | What stays out / elsewhere |
|---|---|---|---|
| Literal/regex grep, filters, counts, context | `query` + `regex`/`ignoreCase`/`context`/`include`/`exclude`/`output_mode` (`content`/`files_with_matches`/`count`)/`limit`/`offset` | Matching lines or statement facts, path set/count, bounded context, exact totals/nextOffset/labels | Full file bodies (`read`/`context` opt-in); arbitrary post-filters/transform scripts remain Bash |
| Complete multiline import/export specifier, factory/const target | `query` with identifier/specifier/module question or `output_mode` filters | Complete statement text, specifier, bindings/aliases, re-export and syntactic targetKind; verified-syntax/resolved-config labels | Unsupported/resolver-missing items explicitly unresolved; no guessed bindings |
| Who calls / who imports X; direct vs via re-export; aliases | `query:"who calls X?"` / `"importers of X"` (+ `callsOnly`/type-only via query wording or existing filters) | Importers/callers sections: direct vs via-reexport, aliases, call sites, test classification, provenance/confidence, unresolved candidates separate | Semantic/dynamic dispatch not proven is labelled; bodies not returned |
| What breaks / impact / change scope | `query:"what breaks if I change X?"` / impact intent | Direct/via-reexport dependents, test consumers, re-export chains; explicit partial/limits when depth/resolver incomplete | No “complete” claim on resolved-unavailable paths |
| Which tests cover/use X | `query:"which tests cover X?"` / tests intent | Test files/imports/alias/calls with direct/via-reexport partition | Test execution remains Bash; static candidates not proof of runtime coverage |
| Definition / symbol / flow / architecture | identifier or question (`"how does X reach Y?"`, flow intent) | Declarations/signatures/ranges, ordered flow edges where supported, bounded context | Full bodies only via `read`/`context` |
| Path/glob inventory, file sets | path/glob query, `output_mode:"files_with_matches"`/`count`, include/exclude/scope | Workspace-relative paths/counts, totals/nextOffset | Directory dumps/bodies |
| Index freshness/status | implicit; coverage/doctor/status surfaces | freshness/limits/provider/fallback labels; `complete-within-scope` only when true | No separate tool; background maintenance is internal |
| Builds/tests/scripts/Git/edits | **not** `search`; keep `bash`/`write`/`edit`/`read` | — | Do not replace arbitrary execution or git history with code-intel tools |

### Schema stance

Prefer **no new mode/operation field** in the first CIE integration: extend `search` behavior
under existing query-first schema and options (`query`, `scope`, `workdir`, `regex`, `ignoreCase`,
`context`, `limit`, `offset`, `output_mode`, `include`, `exclude`) using natural-language intent
detection and CIE evidence. This avoids reviving the old explicit-`mode` failure (models hardcoded
`mode=text`, losing auto-routing) and prevents prompt/schema churn. If later ambiguity remains,
consider a narrow optional evidence selector only after a benchmark arm proves it; never a broad
`mode` enum.

## 3. Output design for LLM token efficiency

Sources: local RTK clone `/home/sv-home/dev/upstream/rtk` and repo studies
(`docs/STUDIES.md §4,§6`, `docs/research/RESEARCH.md`, `IMPLEMENTATION_PRECEDENTS.md`,
`VIABILITY_REVIEW.md`, `TOOL_SURFACE_EVIDENCE.md`), plus CIE/Bash bench evidence.

### Findings to respect

- **Bytes saved ≠ cost saved.** One cited study: −38% result tokens came with +6.8% billed cost
  and exact-patch 27/40→15/40; compacting notation gave −18% tokens but −9 pp accuracy/cascading
  parse failures. Accept output shaping only when gold recall/accuracy is equal or better.
- **Raw appended context backfires.** Injected retrieval added +33–42% cost with no gain. Do not
  enrich every response with neighbourhoods; attach only the required evidence.
- **Spill + recoverable handle beats silent truncation.** Store full output/facts locally
  (SQLite/CIE manifest) and return bounded evidence with exact total/nextOffset or a query/offset
  handle; never silently drop facts or compress exact source bodies in place.
- **Dedup only against proven delivered ranges.** Exact duplicates are a tiny fraction of session
  chars (≈0.3% in mined sessions); dedupe against the delivered-range registry (existing
  `delivered`/fingerprint contract), not guessed semantics.
- **Prompt-cache/tool-list stability matters.** Do not churn tool schemas mid-session; adding tool
  names/descriptions increases fixed prompt overhead. Keep stable, compact tool descriptions and
  avoid per-call new modes.
- **Only safe deterministic filtering is acceptable.** Never rewrite arbitrary source text or
  hide failures to “save tokens”; ANSI-stripping is the only safe generic shell filter. Exact
  identifiers, specifiers, statements, paths, line ranges, and labels remain verbatim.

### Concrete CIE output rules

1. **Minimal evidence units, not file dumps.**
   - Declarations/symbols: `path:line-range:kind name` + bounded signature (no body).
   - Imports/exports: complete statement (multiline preserved) + specifier/bindings/labels; no
     surrounding file body unless `context`.
   - Callers/importers/tests/impact: one row per fact with `path:line-range`, alias/specifier,
     direct/via-reexport label, `verified`/`inferred`/`textual-candidate`; test file classification.
   - Flow: ordered `path:line:name → path:line:name` edge facts, not bodies.
2. **Stable compact format with a line budget and explicit totals.** Fixed section headers; no
   repeated long disclaimers; report `Coverage`, `Limits`, `Unresolved`, `total`, `nextOffset`
   only when needed; exact pagination/stop signal (`complete-within-scope` with no limits/
   unresolved means stop). Abbreviate only headers/boilerplate, never code identifiers/text.
3. **Deduplicate proven-visible ranges** against the delivered-range registry; do not re-send
   identical blocks/lines; preserve missing gaps for recovery.
4. **Bodies/context opt-in.** `context`/`read` returns bounded excerpts/ranges; full outputs stay
   recoverable by offset/read/tool handle; cap bodies and use `snippetTruncated`/limits when
   capped.
5. **Provenance/freshness compact labels** (`verified-syntax`, `resolved-config`, `textual-
   candidate`, `stale/partial/unknown`) at row/section level, with a short legend only when first
   needed; never claim complete when unresolved.
6. **Test output changes against token/accuracy metrics, not intuition.** For each output format
   candidate measure gold facts recall/precision, bytes/tokens (bytes/4 proxy + actual tokenizer
   where available), turns/reads-after-search, duplicate output bytes, and cost if paid run is
   approved. Reject format changes that improve bytes but lower gold accuracy.

## 4. Benchmark/metrics for tool/output decisions

- **Tool surface:** compare (a) search-only + CIE intents, (b) candidate extra tool/alias in a
  benchmark arm only, (c) SB strict-rule adoption; primary: verified/gold correctness, tool calls
  per task, turns, tokens/cost, adoption/abandonment, shell fallback. n≥2–3 or non-ceiling tasks
  where possible; one rep ceiling is descriptive only.
- **Output formats:** same CIE facts rendered in 2–3 candidate shapes (compact default vs
  detailed/verbose vs body-inclusive) on the same snapshot; compare bytes/tokens and gold
  coverage/accuracy; keep the winner only at equal accuracy. Use offline/no-paid checks first
  (bytes/4 proxy, gold recall, wall/RSS), paid model runs only with explicit cap.
- **Multi-language smoke:** use upstream `serena/test/resources/repos/*` fixtures and pinned real
  repos (`vitest`, `nest`, `hono`, `fastify`, `express`, plus Python/Rust/Go/Java/C/C++/C#/Ruby/
  Lua/Bash) to test grammar/statement coverage and fallback honesty; compare CodeGraph/Bash.
- **Real-project check:** read-only snapshots/temp copies only; never index private repos in
  place; verify outputs against gold facts/source bytes.

## 5. What to build next (T6+)

1. CIE `StructuralProvider` adapter + optional provider/config switch (`providers.structural`
   new value + opt-in flag, project tighten-only; CodeGraph/ripgrep fallback), returning the
   evidence above with plans to surface provenance correctly (retrieval currently hardcodes
   `codegraph` name/ops).
2. Background/lazy indexer + watcher/backstop + worktree/multi-session manifest reuse, with
   generated/ignored/binary/size limits and own-child lifecycle; no new model-facing tool.
3. Tool surface experiments only as benchmark arms after CIE is wired; no default change until
   measured.
