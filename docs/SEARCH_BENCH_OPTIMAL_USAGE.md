# Search optimal-use review: software-development context vs Bash

Read-only review for branch `feat/search-adoption-arms`, benchmark run `2ff00a4` (output
`/tmp/gpHphEHw/bench-arch-2ff00a4.iqTpAC`), tasks/corpus under `benchmarks/agents/corpus/arch`.
All 8 tasks × 6 arms were verified (8/8 each, 48/48 cells, 1 repetition at ceiling); **no cost,
turn or token difference here is statistical evidence**. The run predates `cd9ce64` (explicit
`limit` up to 500 honored, structural `context` excerpts) and `c28f3d5` (cost/turn guidance in the
benchmark-only strict rule SB): those are hypotheses still to be measured.

## Method and conclusions in one paragraph

For each task we first asked what a software engineer would need to know and which facts the
verifier/gold actually requires, then reconstructed the smallest `search` plan that would deliver
those facts and nothing unrelated, and compared it with the real trajectories of A (native Pi),
S (production search), SB (strict adoption rule), SI (`command` multi-value experiment) and SX
(`bash_exploring` alias). **Measured verdict:** every arm is 8/8, and native A is usually as cheap
or cheaper; no search arm has yet been shown to beat native Pi on turns/cost. **Manual verdict:**
for flow explanation, middleware/export inventory, direct callers and refactor-impact partitions a
search-only path of 2–3 turns with much less context than A does exist—but only when the model
uses `files_with_matches`/`exclude`/regex/`context` and does not split per anchor; for
re-export-resolved callers/relations (`vitest-stringify-callers`, `vitest-stringify-relations`)
current `search` cannot resolve import origins itself (direct-callers-only closure is a named gap)
and only approximates grep triangulation. That is a **capability defect**, not merely prompt or
formatting.

## 1. Software-development task types and the context each actually needs

The unit of context is not “more code around a hit”. It is the minimal verified facts needed to
answer a development question, plus coverage/limits honest enough to stop exploring.

| Development task type | Question the developer asks | Required context (no more, no less) | Noise to keep out | Ideal search result |
|---|---|---|---|---|
| Explain flow / how a system works | “How does request X reach Y?” | Entry/declaration lines, call/hand-off edges in order, file:line:name chain | Full bodies, unrelated callers, tests | Ordered evidence edges + declaration lines; bodies only on `context` |
| Architecture / structure inventory | “Which middleware dirs re-export a factory?” | Export statements grouped per file, specifier (`./x` vs `../..`), target binding kind (factory/const/import) | Sibling bodies, import-only siblings, unrelated files | One statement-aware match per multi-line export + target-kind proof |
| Direct callers / rename impact | “Which files construct `new X()`?” | Exact path set or call-site lines, excluding specs/types/declarations when asked | Import lines, type-only uses, bodies, spec files | `files_with_matches` (or `count`) with scope/include/exclude and a trusted limit/total |
| Refactor impact / partition | “What breaks if I remove this barrel export? Via route vs direct?” | Complete import statements with specifier, grouped by resolved origin (barrel vs relative), test consumers | Usage/comments/declarations, bodies, specs mixed into source results | Import-statement completion + specifier/origin labels (verified vs textual) |
| Callers across re-exports | “Who imports and calls the original `stringify`?” | Export map/package exports, every re-export chain, importer specifiers of the binding, call proof (`\bstringify(` not type/re-export) | All other `stringify` mentions, `JSON.stringify`, tests | Binding/origin resolution across package exports + re-export chains, labelled method |
| Composite relations / flow + tests | “Definition, callers, flow, tests and aliases for X” | Per-sub-question declaration/edge/test-import facts for *distinct* anchors (X and intermediate functions/tests) | Whole body dumps, unrelated occurrences | A small-set bundle of sections with per-section budgets, or clean parallel single calls |
| Implement a new function (general) | “Where do similar functions live, what imports/types/tests do they use?” | Existing declarations/signatures, imports/usage patterns, test conventions, exported types | Whole neighboring files, unrelated tests | Symbol/declaration matches with tiny context, `files_with_matches` for tests, snippets opt-in |
| Modify/debug a function (general) | “What depends on this line and why does it fail?” | Definition + direct callers + failing trace/flow edges + covering tests | Broad repo sweep, bodies of unrelated callers | Compact edge/caller/test sections; expand one named gap only |

## 2. Task-by-task optimal-use review

Benchmark provenance for numbers below: `cells/*.json` metrics and `cells/*.raw.jsonl`
(`tool_execution_start`/`_end`) from `/tmp/gpHphEHw/bench-arch-2ff00a4.iqTpAC`; task prompts, gold
and probes from `benchmarks/agents/corpus/arch`. Costs/turns are single-rep descriptive.

### 2.1 `arch-fastify-request-flow` — flow / architecture explanation

**Required facts:** 9 declaration positions and the call-order edges from route to
`Reply.prototype.send` (`route.js:468/696`, `handle-request.js:24/89/106/126/149/171`,
`reply.js:157`). **Noise:** hook/diagnostic branches, validation internals, tests, whole file
bodies.

**Actual:** A 7 turns, 9 Bash + 1 read, $0.00358, ~34.9 KB exposed; S/SI/SX made **zero search
calls** (Bash grep+reads, 5–6 turns, $0.00285–0.00331); SB made 3 parallel searches
(`routeHandler`, `runPreParsing`, `handleRequest`) but still needed 2 reads and a `Reply.prototype.send`
Bash grep, 7 turns, $0.00311, ~21.6 KB.

**Ideal search-only plan:** turn 1, one declaration regex over `lib` limited to
`route.js`/`handle-request.js`/`reply.js` (9 declaration lines, <1 KB) in parallel with a batched
`read` of the two narrow callback ranges (~7 KB) or `read outline` (the prompt already names the
anchors). Turn 2 writes the answer. With `cd9ce64` structural `context`, a flow query can show the
callback hand-offs without full reads (unmeasured). **2 turns, ~2–8 KB.**

**Verdict vs A:** search can clearly beat A here, but the observed arms did not because they
either never searched or split per identifier and output locations without an ordered edge chain.
**Defect:** selection/guidance first; missing ordered-edge presentation second.

### 2.2 `arch-hono-middleware-reexports` — architecture inventory / partition

**Required facts:** the 6 middleware dirs whose `index.ts` re-exports a factory from a sibling;
exclude utility constant re-exports and import-only siblings; multiline `export { … } from './language'`
must count. **Noise:** full index files, sibling bodies beyond declaration kind, non-export imports.

**Actual:** A 4 calls / 5 turns, $0.00150, ~11.6 KB (near-optimal grep loop). S 5 turns, $0.00432,
**61.1 KB**—dumped every `index.ts` via `sed`/`cat` with zero search. SB 6 turns, 22 calls,
$0.00373, ~33.4 KB: path listings first, then regex missed multiline `language`, then 8 index
reads + 3 re-searches + sibling reads. SI/SX 5–6 turns, $0.00217/0.00219, zero search.

**Ideal search-only plan:** turn 1 parallel: (a) `search({query:"from ['\"]\\./", regex:true,
scope:"src/middleware", include:["src/middleware/*/index.ts"], context:2, limit:100})` so the
multiline export continuation appears (~1.5 KB), and (b) a factory declaration regex over siblings
(~0.5 KB). Turn 2 writes. **2 turns, ~2 KB.** Current per-line matching needs `context` or
statement grouping to make multiline exports reliable.

**Verdict vs A:** ideal beats A (~$0.0015/11.6 KB/5 turns); actual search arms lost because the
model started with path listings or never searched and could not prove factory-vs-import from one
line. **Defects:** selection/guidance, multiline export statement grouping, factory-binding proof.

### 2.3 `arch-nest-execution-context-callers` — direct callers / rename impact

**Required facts:** 11 non-test files containing `new ExecutionContextHost(...)`, any import
specifier, excluding specs, type-only uses, re-exports and the declaring file. **Noise:** import
lines, bodies, spec files.

**Actual:** A 5 turns, 2 greps + per-file loop, $0.00238 (grep included specs then re-scanned).
S 5 turns, **$0.00160** (best): one search `new ExecutionContextHost(` limit 200 → 2.7 KB, then
Bash grep excluding tests and a per-file loop. SB 4 turns, $0.00194: search limit 100 plus a
duplicate 9.6 KB grep. SI 4 turns, $0.00233, `command:"grep"` output 10.2 KB (3.7× S for the same
fact). SX 6 turns, $0.00235, Bash only.

**Ideal search-only plan:** turn 1 `search({query:"new ExecutionContextHost(",
scope:"packages", include:["packages/**/*.ts"], exclude:["**/*.spec.ts","**/test/**"],
output_mode:"files_with_matches", limit:100})` → 11 paths (~0.6 KB); turn 2 writes. **2 turns.**

**Verdict vs A:** search already matches/beats A (S is the cheapest cell), but the margin is
wasted on Bash verification loops. **Defects:** nobody used scope/exclude/output_mode; coverage
tooltip did not stop re-verification; `command:"grep"` shaped verbose content for a set question.

### 2.4 `arch-nest-execution-context-relations` — composite relations + tests impact

**Required facts:** definition line, 11 constructor caller files, direct-vs-via-re-export partition
of 14 non-test importers (multiline imports hide specifier on a different line), 19 spec test
consumers, re-export proof in `core/internal.ts`. **Noise:** 141 mention lines' bodies,
calculator/test assertions, unrelated exports.

**Actual:** A 7 turns, 15 Bash/Python calls, $0.00710, ~91 KB—wrote Python extractors to group
imports. S 7 turns, $0.00651, Bash only (~81 KB). SB 6 turns, $0.00780, ~83.4 KB: 2 searches then
grep limit 500 (17 KB result returned twice), spec/import greps, reads of internal + 6 importers.
SI 7 turns, $0.00406, 30.1 KB (Bash-only targeted greps); SX 6 turns, $0.00438, 37.1 KB.
The pre-`cd9ce64` broad `limit` was clamped at 200 (`Execution ContextHost` had 141 matches) and
the 19s search result did not earn trust, so the model re-grepped.

**Ideal search-only plan:** turn 1 parallel: (a) `search({query:"ExecutionContextHost",
scope:"packages", include:["packages/**/*.ts"], exclude:["**/*.spec.ts","**/test/**"], context:2,
limit:500})`—the explicit 500 limit (now honored in `cd9ce64`) and context bridge multiline import
lines to their `from` specifier (~12–18 KB), (b) `search({query:"from ['\"]@nestjs/core/internal['\"]",
regex:true, scope:"packages", output_mode:"files_with_matches", limit:50})` (~0.4 KB) +
`read({path:"packages/core/internal.ts"})`, and (c) the same `ExecutionContextHost` query with
`include:["**/*.spec.ts"], output_mode:"files_with_matches"` (~1 KB). Turn 2 writes. **2–3 turns,
~15 KB.** Even better: import-statement grouping so each importer is one statement with its
specifier instead of ±context lines.

**Verdict vs A:** ideal beats A's Python loops; at `2ff00a4` search could not because limit
truncation and missing multiline-import grouping caused fallback. **Defects:** cap/truncation
distrust, multiline import statement grouping, no resolved specifier grouping, and selection.

### 2.5 `arch-nest-helpers-impact` — refactor impact / import-specifier partition

**Required facts:** nine non-test import statements using `ContextIdFactory|HttpAdapterHost`,
partitioned by specifier (via `@nestjs/core` barrel vs relative direct), excluding the helpers
re-export declaration and tests. **Noise:** usages/comments/declarations, bodies, spec files.

**Actual:** A 5 turns, 4 Bash, $0.002075, ~16.4 KB—near-optimal (cat helper barrel + filtered
greps + sed of affected files). S 5 turns, $0.00355, 8 calls (grep + reads; no search). SB 5
turns, 5 search + 2 read, $0.003815, ~22.9 KB: one regex search returned 6.2 KB including specs,
usages and multi-line import fragments (`ContextIdFactory,` without the `from` line), forcing
reads of both controllers + re-searches. SI 6 turns, $0.00354, Bash; SX 4 turns, $0.00240, Bash.

**Ideal search-only plan:** one call `search({query:"ContextIdFactory|HttpAdapterHost",
regex:true, scope:"packages", include:["packages/**/*.ts"],
exclude:["packages/**/*.spec.ts","packages/**/test/**","packages/**/helpers/context-id-factory.ts",
"packages/**/helpers/http-adapter-host.ts","packages/**/helpers/index.ts"], context:5, limit:500})`
so the closing `} from '@nestjs/core'` line comes with each multi-line import (~3 KB), plus at most
one `read` of the helpers barrel if the prompt did not already establish it. Turn 2 writes.
**2 turns.** Statement-level import grouping is the exact fix; ±5 context is a workaround.

**Verdict vs A:** ideal wins turns/context, actual SB lost because a line match hid the specifier
being graded. **Defects:** output insufficiency (statement/specifier missing), noise from spec
files/usages, per-symbol rescans; `context:5` and exclude existed but were unused.

### 2.6 `arch-vitest-start-flow` — declaration-line flow chain

**Required facts:** five implementation declaration lines (`startVitest`, `prepareVitest`,
`createVitest`, `resolveConfig`, `deepMerge`) and four call edges, including resolving
`@vitest/utils/helpers` through package `__vitest_source__`; ignore overload headers and other
callers. **Noise:** function bodies beyond call sites, other callers, full config files.

**Actual:** A 5 turns, 10 Bash (`grep -n` + `sed` ranges), $0.00354, ~25.9 KB—surgical.
S 5 turns, Bash-only, $0.00382. SB 6 turns, 6 search + 8 reads, $0.00499, overworst ~113.6 KB:
`read outline` found cli-api declarations, but a space-joined query routed to expensive question
mode (20.5 s, bodies truncated, `relations-truncated:10`, denied paths footer); `search "./helpers"`
routed to path mode and was empty; it then read whole `create.ts`/`resolveConfig.ts` and Bash-grepped
`deepMerge`. SI 6 turns, $0.00376 (read helpers/package.json); SX 7 turns, $0.00351.

**Ideal search-only plan:** turn 1 parallel five identifier searches with `context:2` (or one
regex per multiple declarations in a file) plus a `search({query:"deepMerge(", scope:"packages/vitest/src/node/config/resolveConfig.ts",
regex:true, context:2})` for the edge/import specifier; ~2–4 KB total. Turn 2 writes.
**2 turns.** Routing fixes needed: `./helpers` without an existent path should fall back to
literal text instead of path-empty; space-joined identifier lists should not become question mode.
Structural `context` excerpts (`cd9ce64`) are the right shape for declaration bodies.

**Verdict vs A:** ideal beats A (10 Bash / 26 KB / 5 turns → 6 parallel searches / ~3 KB / 2
turns); observed SB lost due routing and body/truncation noise. **Defects:** routing, output
insufficiency for declaration-of-interest, overlong question bodies/footer noise, index-degradation
footers not trusted.

### 2.7 `arch-vitest-stringify-callers` — callers across re-export chains

**Required facts:** the `display.ts` `stringify` declaration + package export map; the 7 files
that import and call the binding through several specifier shapes; re-export chain proof
(`jest-matcher-utils.ts`, `public/browser.ts`); call proof vs `JSON.stringify`/type/re-export.
**Noise:** ~65 other files mentioning `stringify`, tests, `JSON.stringify` lines.

**Actual:** A 7 turns, 14 Bash, $0.00688, ~63 KB (broad grep 23 KB then ~10 narrowing greps/seds).
S/SI/SX all Bash/grep-only, 7 turns, $0.0066/0.0075/0.0081, 41–76 KB. **SB 11 turns, 65 searches
(57 nested in 5 Codemode calls), 370k tokens, $0.01512, ~175 KB**: the broad first search hit the
200 cap, then per-package/per-scope Codemode loops re-ran files_with_matches 14×/26×, repeated
specifier query sets, and quote queries returned 15–18 KB of `JSON.stringify` noise.

**Ideal search-only plan:** turn 1 parallel: specifier-bound regex
`(import|export)[^;]*\\bstringify\\b` with source excludes, `context:3`, `limit:500`, plus
files_with_matches/content for `@vitest/utils/display`, `jest-matcher-utils`,
`vitest/internal/browser`; turn 2 `read` heads of the two re-export chain files and
`packages/utils/package.json` export map; turn 3 writes. **3 turns, ~10 KB.** This is still
model-side textual triangulation: current search has no `importers of symbol X with resolved
origin/specifier` operation and callers are direct-only.

**Verdict vs A:** an ideal grep-like search plan would reduce turns/context, but it does not beat
grep by a search capability; for this task the **missing re-export closure is a clear capability
defect**—search cannot prove import origins, only return text candidates. Observed SB was a
behavior failure amplified by Codemode loops.

### 2.8 `arch-vitest-stringify-relations` — composite relations/flow/tests

**Required facts:** definition `display.ts:31`; 7 callers; flow declaration/call edges
`processError → printDiffOrStringify → printReceived → stringify`; 2 test files importing the
binding, including alias `prettyInspect`. **Noise:** all other `stringify` mentions and broad
package bodies.

**Actual:** A 8 turns, 14 Bash, $0.00885, ~99 KB. S 12 turns, 26 searches + 9 Codemode (31
nested), $0.00985, 373k tokens/~187 KB (near-duplicate specifier and export probes). SB 9 turns,
16 searches + 9 reads + 3 Bash, $0.00909, ~232k tokens; SB had the right shape early
(outline+files_with_matches, import/export regex) but still needed flow/test reads and Bash grep.
SI 10 turns, $0.01238, Bash; SX 7 turns, $0.00961, Bash.

**Ideal search-only plan:** turn 1 parallel: (a) specifier regex with excludes/context:3,
(b) flow declaration query `processError|printDiffOrStringify|printReceived` scope
`packages/utils/src` `output_mode:"content"` `context:1` limit 100, (c) test query
`@vitest/utils/display` scope `test/unit/test` `output_mode:"content"` limit 100; turn 2 reads
of chain heads and 2 test files for alias; turn 3 writes. **3 turns, ~12 KB.** Same-anchor
multi-intent exists, but these are four *distinct anchors*; the model either split sequentially or
variants-spammed instead of batching the three precise queries.

**Verdict vs A:** ideal wins turns/context, observed S loses on 12 turns and SB ties cost with more
reads. **Defects:** composite distinct-anchor queries not packaged (same-anchor multi-intent is
insufficient), re-export closure gap, specifier/export variant spam, footer verbosity per call.

## 3. Cross-task matrix

| Task | Context class | Best observed arm (turns / cost / exposure) | Ideal search plan (turns / exposure) | Measured search vs A | Primary defect |
|---|---|---|---|---|---|
| fastify-request-flow | flow edges + declarations | SB 7 / $0.00311 / 21.6 KB (A 7/$0.00358/34.9 KB) | 2 turns / ~2–8 KB | Not proven; S/SI/SX made 0 search calls | Selection + no ordered edges |
| hono-middleware-reexports | export statement inventory | A 5 / $0.00150 / 11.6 KB; SB 6/$0.00373/33.4 KB | 2 turns / ~2 KB | Search lost 2.5× cost | Multiline export grouping + factory proof |
| nest-execution-context-callers | direct caller path set | S 5 / $0.00160 / 6.3 KB | 2 turns / ~0.6 KB | Search matches/beats A | Unused `files_with_matches`/scope/exclude + re-verification |
| nest-execution-context-relations | composite specifier partition | SI 7 / $0.00406 / 30.1 KB; A 7/$0.00710/91 KB; SB 6/$0.00780/83.4 KB | 2–3 turns / ~15 KB | Ideal beats A; actual search truncated at 200 | Cap/limit + multiline import grouping + specifier resolution |
| nest-helpers-impact | import-specifier partition | A 5 / $0.002075 / 16.4 KB; SX 4/$0.00240; SB 5/$0.00382/22.9 KB | 2 turns / ~3 KB | Ideal wins turns; actual SB lost | Import statement/specifier hidden by line match + noise |
| vitest-start-flow | declaration chain flow | A 5 / $0.00354 / 25.9 KB; SB 6/$0.00499/113.6 KB | 2 turns / ~2–4 KB | Ideal beats A; observed search lost | Routing (`./helpers`, space query) + body/truncation noise |
| vitest-stringify-callers | callers across re-exports | A/S 7 / ~$0.0066–0.0069 / ~63 KB; SB 11/$0.01512/175 KB | 3 turns / ~10 KB (grep-style triangulation) | **No search capability win**; re-export closure missing | No origin/specifier resolution + Codemode loop amplification |
| vitest-stringify-relations | composite distinct-anchor evidence | A 8 / $0.00885 / 99 KB; SB 9/$0.00909/232k tok | 3 turns / ~12 KB | Ideal wins turns; observed S 12 turns loses | Distinct-anchor batching + re-export closure + variant spam |

## 4. What search over-delivers, under-delivers and lacks

### Under-delivers (missing precise facts → forced reads/greps)

1. **Import/export statement completion and grouping.** Line matches hide the `from '…'` specifier
   on multi-line imports/exports (hono, nest helpers/relations, stringify callers/relations).
   `context` ±5 is a workaround; the needed unit is the whole import/export statement with
   specifier and resolved origin.
2. **Binding/origin resolution across re-exports.** `callers` is direct edges only; package
   exports/re-export chains (`__vitest_source__`, internal barrels) are not resolved. Search cannot
   answer “who imports the original binding and calls it?” without textual triangulation—a clear
   capability defect for caller/refactor tasks.
3. **Task-shaped minimal facts.** Flow queries return locations/questions rather than an ordered
   declaration+edge chain; structural reference items omit bodies unless `context` is set; direct
   caller set questions lack a compact `files_with_matches` default.
4. **Routing for specifier/identifier queries.** `"./helpers"` became path-empty; space-joined
   identifiers became question mode with 20.5 s latency and body dumps; broad bare identifiers hit
   truncation without a clear path to pagination/next offset.
5. **Coverage trust.** Empty/partial footers (`match-limit`, `relations-truncated`, denied paths,
   provider unavailable, “not proof of absence”) are repeated without a decisive “scope-complete,
   stop” or exact total/nextOffset, so the model re-enumerates or falls back to Bash. The
   post-bench `cd9ce64` limit/context fixes need measurement before claiming this is solved.

### Over-delivers (irrelevant context → tokens and turns)

1. **Question/body dumps** (Vitest start flow 113 KB SB, whole-file reads after reference-only
   results) include bodies and diagnostics unrelated to the graded facts.
2. **Unfiltered result sets**: spec files and usages mixed into source partitions; broad
   `files_with_matches` listing 72 files is a starting inventory, not an answer; quote/regex probes
   return `JSON.stringify` noise.
3. **Repetitive footers/notices**: denied paths, budget estimates that understate actual bytes,
   per-call empty disclaimers and variants inflate 26-call paths (`stringify-relations` 187 KB).
4. **Codemode loop amplification**: because `search` is cheap to call and returns “empty is not
   proof”, SB issues 57 nested per-package/specifier searches in one cell, multiplying context and
   turns.

### Selection/guidance defect (separate from capability)

S/SI/SX made zero search calls on many tasks (fastify, hono, relations, callers); SB adopted search
but split per anchor and used path listings/read-everything. The strict rule raises adoption, its
prompt overhead is negligible (~821 chars; cost impact ~$0.00003), but it did not yet teach the
cost-efficient patterns. `cd9ce64` (limit 500 + structural excerpts) and `c28f3d5` (SB combined
regex/files_with_matches/context/coverage guidance) are committed but **not yet benchmarked**.

## 5. Improvement priorities (hypotheses from the review, not yet implemented)

1. **Statement-aware import/export evidence (highest leverage).** For a match inside an
   import/export statement, return the complete statement (multi-line included), specifier, and
   target declaration kind where cheaply available. Fixes hono, nest helpers/relations and halves
   stringify callers/relations. Keep raw line mode for text queries; make this structural/auto
   behavior opt-in or verified by benchmark.
2. **Re-export/import-origin resolution for callers, tests and impact.** Resolve package exports
   and re-export chains from import specifiers to the defining binding; label each result
   `verified-origin` vs `textual-candidate` and keep direct callers separate. Without this, search
   has no capability advantage over grep on `vitest-stringify-callers/relations`.
3. **Task-shaped compact output, no new mode soup.** For flow queries emit ordered
   declaration/edge evidence; for caller/set queries default to `files_with_matches`/`count` with
   scope/include/exclude when the question asks “which files”; for structural references include
   only bounded statements/context lines; drop repeated denied-paths/budget prose and report
   accurate totals/nextOffset and a decisive scope-complete signal. Body dumps stay opt-in.
4. **Routing and query robustness.** Treat `./foo`/package-specifier strings as literal text when
   no matching path exists; handle multiple bare identifiers without question-mode body dumps;
   support parallel independent searches as first-class guidance (or a small batch query) instead
   of per-package Codemode loops; keep broad-term `files_with_matches`/count guidance.
5. **Composite distinct-anchor queries only if measured.** Same-anchor multi-intent exists; the
   missing case is distinct anchors (definition + flow + tests). Prefer batched parallel `search`
   calls/guidance first; only add a bundle/command option if a measured benchmark shows turn/token
   savings and adoption.
6. **Guidance already changed, verify before more prose.** Run SB with `cd9ce64` + `c28f3d5` on
   the same 8 tasks first. Compare turns, cost, tokens, search calls, Bash count, and inspect
   whether Codemode loops/reference reads disappear. Only after that implement/benchmark
   statement completion and origin resolution. Do not promote `command`, rename or guard.

## 6. Benchmark design caveats and next experiment

- All arms are 8/8 at ceiling on these 8 tasks; correctness cannot differentiate them and n=1
  cost deltas are descriptive. Use these 8 tasks for regression/context-quality diagnosis plus
  non-ceiling repos/workflow/hard tasks for cost/turn claims, with explicit cap/keep-raw.
- Add a task-context quality check to review: required facts present, irrelevant bytes/noise,
  number of search calls per anchor, Codemode nested search count, read-after-search count,
  duplicate grep count, and whether a scope-complete result stopped exploration.
- Next measured arm comparison: A vs S vs SB (with updated `cd9ce64`/`c28f3d5`) on `arch` first
  (same cap), checking whether SB's ideal plan reduces the 65/26 search loops and 49 reads; then
  implement P1 statement/origin fixes and compare on `repos`/`workflow` where multi-file relations
  dominate. No production promotion of `command`/rename/guard from this review.

## 7. Provenance

- Benchmark run: `/tmp/gpHphEHw/bench-arch-2ff00a4.iqTpAC` (`report.json`, `aggregate.json`,
  `cells/*.json`, `cells/*.raw.jsonl`), commit `2ff00a4`, model
  `opencode-go/deepseek-v4.1-flash`, 8 tasks × arms A/S/SB/SG/SX/SI, 1 rep, cap `$5`,
  `--keep-raw`.
- Task prompts/gold/probes: `benchmarks/agents/corpus/arch/{tasks.ts,gold/answers,probes}`.
- Current search contract and code reviewed: `lib/pi/tools/search.ts`,
  `lib/intelligence/retrieval/{retrieve,render}.ts`, `lib/providers/ripgrep.ts`,
  `contracts/tools.ts`, `benchmarks/agents/extensions/search-strict-rule.ts`.
- Follow-up code already committed (unmeasured here): `cd9ce64` (explicit limit up to 500 +
  structural context excerpts), `c28f3d5` (SB cost/turn guidance).
