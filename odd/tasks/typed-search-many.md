# Typed Codemode search batch
Branch: `fix/evidence-driven-tooling`; baseline `517e6b0`. Local commits; no benchmarks/publication.
Verification: deterministic offline tests and pinned Pi 1.10.0 scripts.

## Specs

- S1. “Es de variante tipada para search esta bueno, o nose si la search que usa codemode puede tener ligeras variaciones u opciones extra que use en el script de codemodd solo, nose son ideas, como tipo los bash combinados que hacia, aquí un search combinado para sacar toda la exploración de una”
- S2. “igual si esta en codemode debe descubirla, pues no la conoce por defecto, ahi nose si la search normal debe mencionarla para redirigir cuando corresponda”
- S3. “por el momento no hagas mas bench”

## Tasks

- T1 — S1–S3. Done (`0967fe0` + blocker fix `bce9aa5`). Typed Codemode-only `search_many` verified independently after blocker recheck: 125 unit tests, 7 pinned-host integration tests (0 skips), 5/5 tool probes, 3/3 host probes; unavailable structural fallback discarded and inactive-direct-search advertisement suppressed (withdrawal to `hidden` and restore unit-verified; pinned loader source cited for replacement). Route: bounded writers + independent verifier. Risk: items 2–3.

## Log

L1 — Owner direction:

> Es de variante tipada para search esta bueno, o nose si la search que usa codemode puede tener ligeras variaciones u opciones extra que use en el script de codemodd solo, nose son ideas, como tipo los bash combinados que hacia, aquí un search combinado para sacar toda la exploración de una

L2 — Owner clarification:

> igual si esta en codemode debe descubirla, pues no la conoce por defecto, ahi nose si la search normal debe mencionarla para redirigir cuando corresponda

L3 — Pinned Pi 1.10.0 source: `exposure: "codemode"` tools are not direct declarations but are named in the `codemode` prompt section with declaration and guidelines (`dist/extensions/codemode/tool.js:76–94`); `deferred` tools are not named. Do not add cross-tool mention in direct `search` description: when Codemode is unavailable that reference would be stale, the T1/L7 failure mode. Register the companion only when `features.search` is on; never change direct `search` parameters or structured/string behavior.

L4 — Contract for first slice: a new tool `search_many` with `exposure: "codemode"`, input `{queries: [{query, scope?}, ...]}` bounded (start with max 4; no workdir, no mode knob), same active-`search`/workspace/read-root authorization and fresh resolution as `search`, and no writes/index maintenance. Each query uses the existing auto route; structural routes (`symbol`, callers, impact, flow, related, tests, question) return a compact typed item with `outcome`, `mode`, `query`, `scope?`, flattened evidence `path/startLine/endLine/group/kind/symbol?/relatedSymbol?/signature?/provenance/confidence/freshness`, `coverage` (completeness, truncated, limits, unresolved, providers), and optional message. Omit snippets so scripts call `read` for necessary lines. Explicit text/path routes are `unsupported` (use `search`/`read`, never parse host grep/find text); unavailable structural fallback is `unavailable`, not empty-as-proof. Projection may cap hits per query but must report omitted count and mark coverage truncated. Never record delivered blocks from this nested typed batch. No direct model declaration; pinned host test must assert direct request omits it, codemode section names it, script receives typed results, and direct `search` still yields its prior string/ties.

L5 — Candidate `0967fe0` (1,025 insertions, 10 deletions): new `lib/pi/tools/search-many.ts` with `exposure: "codemode"` and output schema; registered beside `search` only when `features.search` is on and host `getAllTools()` reports an `exposure` field; flat `{queries:[{query,scope?}]}` 1–4, no workdir/mode; structural routes reuse search runner, literal/path/glob per-query `unsupported`, unavailable per-query `unavailable`, no snippets and 24-hit cap with omitted count/truncation; scope denial per-query; admission uses active search; no delivered-block recording; non-nested calls refused. Worker focused 13/13, combined `search-many`/`search`/`index` 120/120, pinned integration 5/5 including search-baseline, typecheck and boundaries 516/0. Independent verifier started; open review question is whether a host selection that hides direct `search` can still list registered codemode-only `search_many` in its codemode section.

L6 — Independent verdict on `0967fe0`: S1/S2/risk2/risk3 unmet on two blockers. (1) Unindexed workspace returned `found` from textual fallback hits instead of `unavailable` (unit structural-unavailable + textual match reproduced; pinned no-index probe). (2) With direct `search` excluded (`--tools +codemode --exclude-tools search` or `codemode,search_many`), registered codemode-exposure `search_many` appeared in Codemode section/`describeTool` while execution returned `tool-inactive`. Authorized checks otherwise: 120 unit/all 5 integration passed, typecheck/boundaries clean, 11/11 tool probes; no model/benchmark. Worker fix `bce9aa5`: structuralUnavailable checked independent of hit count, fallback hits discarded; registration requires known active set containing `search`, withdrawal re-registers `exposure:"hidden"`, re-enable restores codemode; added unit/integration regressions. Worker validation: search-many/search/index unit 125/125, pinned search-many + search-baseline integration 7/7, typecheck 0, boundaries 521/0. Blocker-only independent recheck started; remaining limitation: reload-to-hidden/re-enable unit + pinned loader source, not real-host reloaded probe.

L7 — Recheck on `bce9aa5` met both blockers, no new defect. Scratch clean; diff range includes intermediate commits; fix itself 5 files +213/-34. Exact commands: search-many/search/index unit 125/125; pinned search-many + search-baseline integration 7/7, 0 skipped; typecheck and boundaries 521/0. Independent tool probe 5/5 (unavailable discards fallback; timeout/cancelled/error/denied retained; registration fail-closed; reload transition codemode→hidden→codemode; feature off withdrawal; no duplicate), host probe 3/3 (unindexed symbol/callers unavailable with hits [] and no .codegraph; excluded direct search cases omit search_many from inventory/Codemode/describeTool and script call errors). Limitation: in-process real-host reload not exercised by one-shot harness; loader source replacement and unit transition verified. No benchmark/model calls. Scratch `/tmp/gpqJ8ZNA/gaMLsQVd/tmp.J6BbfZxhXs`.

L8 — Final package gates job-17 on `507f248` passed: typecheck 0, boundaries 524/0, unit 3176/3176, integration 278/278, zero skips, `smoke:pack: ok`. No benchmarks/model calls/publication.
