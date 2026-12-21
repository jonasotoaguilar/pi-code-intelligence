# CIE vs Bash-equivalent vs CodeGraph — offline comparison

Generated 2026-12-21T04:58:33.412Z by `node benchmarks/cie/compare.ts` on Node v22.23.3.
Offline/local only: no network, no installs, no paid/model runs, no private material.
Token figures are the bytes/4 proxy. Latencies are single-run (n=1, non-statistical); cold
CIE build time is reported separately from warm query time where applicable. CodeGraph runs
only on disposable temp copies; large caches are skipped with a recorded reason.

## Tools

- rg: available (ripgrep 14.1.1)
- grep: available (grep (GNU grep) 3.11)
- codegraph: available (1.6.7)
- repos present: express=yes, fastify=yes, hono=yes, nest=yes, vitest=yes
- serena fixtures present: yes
- bounds: maxFiles=6000 maxBytes=134217728 langMaxFiles=60 codegraph=auto

## Per-case metrics

| Case | Lang/Project | Files | CIE status · ms · bytes (~tok) | Bash status · ms · bytes (~tok) | CodeGraph | Gold/CIE recall |
|---|---|---:|---|---|---|---|
| gold-vitest-stringify-callers | typescript / vitest | 2689 | partial · 393ms · 861 (~216) | ok · 12.1s · 23892 (~5973) | skipped | 1.00 |
| gold-nest-execution-context | typescript / nest | 2545 | partial · 2.1s · 1432 (~358) | ok · 13.7s · 18133 (~4534) | skipped | 1.00 |
| gold-nest-helpers-impact | typescript / nest | 2545 | partial-or-complete · 108ms · 574 (~144) | ok · 11.6s · 6302 (~1576) | skipped | 1.00 |
| gold-vitest-start-flow | typescript / vitest | 2689 | partial · 246ms · 297 (~75) | ok · 7.8s · 9252 (~2313) | skipped | 1.00 |
| gold-fastify-request-flow | javascript / fastify | 306 | partial · 29ms · 396 (~99) | ok · 3.5s · 2580 (~645) | skipped | 1.00 |
| gold-hono-middleware-reexports | typescript / hono | 452 | partial · 4ms · 140 (~35) | ok · 4.3s · 703 (~176) | skipped | 1.00 |
| real-hono-class | javascript / hono | 452 | partial · 286ms · 196 (~49) | ok · 4.3s · 101010 (~25253) | skipped | — |
| real-express-createApplication | javascript / express | 143 | partial · 84ms · 25538 (~6385) | ok · 1.3s · 164 (~41) | ok · 2.0s · 152696 B | — |
| multilang-python | python / serena/python | 18 | ok · 455ms · 1252 (~313) | ok · 354ms · 3101 (~776) | skipped | — |
| multilang-rust | rust / serena/rust | 3 | ok · 11ms · 36 (~9) | ok · 321ms · 205 (~52) | skipped | — |
| multilang-go | go / serena/go | 6 | ok · 25ms · 66 (~17) | ok · 310ms · 182 (~46) | skipped | — |
| multilang-java | java / serena/java | 10 | ok · 41ms · 119 (~30) | ok · 334ms · 687 (~172) | skipped | — |
| multilang-cpp | cpp / serena/cpp | 6 | ok · 14ms · 69 (~18) | ok · 313ms · 675 (~169) | skipped | — |
| multilang-csharp | csharp / serena/csharp | 5 | ok · 36ms · 96 (~24) | ok · 311ms · 230 (~58) | skipped | — |
| multilang-ruby | ruby / serena/ruby | 7 | ok · 122ms · 446 (~112) | ok · 311ms · 578 (~145) | skipped | — |
| multilang-lua | lua / serena/lua | 5 | ok · 159ms · 120 (~30) | ok · 310ms · 5057 (~1265) | skipped | — |
| multilang-bash | bash / serena/bash | 4 | ok · 97ms · 75 (~19) | ok · 332ms · 307 (~77) | skipped | — |
| multilang-json | json / serena/json | 3 | ok · 20ms · 22 (~6) | ok · 327ms · 75 (~19) | skipped | — |
| multilang-yaml | yaml / serena/yaml | 4 | ok · 35ms · 22 (~6) | ok · 310ms · 62 (~16) | skipped | — |
| multilang-typescript | typescript / serena/typescript | 7 | ok · 97ms · 65 (~17) | ok · 311ms · 84 (~21) | skipped | — |
| fallback-synthetic-js-ts | typescript / embedded-fallback | 8 | complete-within-scope · 1ms · 191 (~48) | ok · 307ms · 687 (~172) | ok · 1.9s · 26786 B | 1.00 |

## Case details

### gold-vitest-stringify-callers — typescript / vitest

- Root: pinned-cache (read-only snapshot); files scanned: 2689 (7664959 source bytes); scope truncated: no
- CIE: queryCallers(stringify) direct+via=7 importers; coverage=partial; unresolvedTotal=6342
- Bash: rg search "stringify" in packages; exit=0
- CodeGraph: bounded budget: vitest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)
- CIE vs gold: recall=1.00 precision=1.00 hits=7/7
- Bash vs gold: recall=1.00 precision=0.10 hits=7/7
- Note: CIE snapshot 2689 files/7664959 B in 1151 ms; truncated=false

### gold-nest-execution-context — typescript / nest

- Root: pinned-cache (read-only snapshot); files scanned: 2545 (8786240 source bytes); scope truncated: no
- CIE: queryCallers+queryImporters(typeOnly=include) callers=11 directImporters=8 viaReexportImporters=6; coverage=partial
- Bash: rg search "ExecutionContextHost" in packages; exit=0
- CodeGraph: bounded budget: nest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)
- CIE vs gold: recall=1.00 precision=1.00 hits=11/11
- Bash vs gold: recall=1.00 precision=0.30 hits=11/11
- Note: CIE snapshot 2545 files/8786240 B in 960 ms; truncated=false
- Note: import partition vs gold: direct recall=1.00 via recall=1.00

### gold-nest-helpers-impact — typescript / nest

- Root: pinned-cache (read-only snapshot); files scanned: 2545 (8786240 source bytes); scope truncated: no
- CIE: helpers impact: affected=3 unaffected=6 (gold affected=3 unaffected=6)
- Bash: rg search "ContextIdFactory|HttpAdapterHost" in packages; exit=0
- CodeGraph: bounded budget: same large-cache reason as gold-nest-execution-context
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Bash vs gold: recall=1.00 precision=0.14 hits=3/3
- Note: CIE snapshot 2545 files/8786240 B in 921 ms; truncated=false
- Note: unaffected partition recall=1.00

### gold-vitest-start-flow — typescript / vitest

- Root: pinned-cache (read-only snapshot); files scanned: 2689 (7664959 source bytes); scope truncated: no
- CIE: declaration lookup hits=5/5 exact file:line:name; statement coverage=partial
- Bash: rg search "startVitest|prepareVitest|createVitest|resolveConfig|deepMerge" in packages; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=4/4
- Note: CIE snapshot 2689 files/7664959 B in 1432 ms; truncated=false

### gold-fastify-request-flow — javascript / fastify

- Root: pinned-cache (read-only snapshot); files scanned: 306 (2392994 source bytes); scope truncated: no
- CIE: declaration lookup hits=9/9 exact file:line:name; statement coverage=partial
- Bash: rg search "routeHandler|runPreParsing|handleRequest|preValidationCallback|validationCompleted|preHandlerCallback|Reply\\.prototype\\.send" in lib; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Note: CIE snapshot 306 files/2392994 B in 123 ms; truncated=false

### gold-hono-middleware-reexports — typescript / hono

- Root: pinned-cache (read-only snapshot); files scanned: 452 (3103991 source bytes); scope truncated: no
- CIE: re-export statements resolved over src/middleware; coverage=partial
- Bash: rg search "export\\s+\\{" in src/middleware; exit=0
- CodeGraph: bounded budget: temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=6/6
- Bash vs gold: recall=1.00 precision=0.86 hits=6/6
- Note: CIE snapshot 452 files/3103991 B in 161 ms; truncated=false

### real-hono-class — javascript / hono

- Root: pinned-cache (read-only snapshot; CodeGraph on temp copy when run); files scanned: 452 (3103991 source bytes); scope truncated: no
- CIE: declarations=5 verifiedCallers=0 unverified=61; coverage=partial
- Bash: rg search "Hono" in src; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped in this harness run
- Note: CIE snapshot 452 files/3103991 B in 179 ms; truncated=false
- Note: no full gold for this repo: sets compare CIE vs Bash agreement (Jaccard), not recall
- Note: CIE found declarations of Hono but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)
- Note: CIE-declaration files vs Bash match files Jaccard=0.03 (CIE 5 files, Bash 134 files)

### real-express-createApplication — javascript / express

- Root: pinned-cache (read-only snapshot; CodeGraph on temp copy when run); files scanned: 143 (567215 source bytes); scope truncated: no
- CIE: declarations=1 verifiedCallers=678 unverified=0; coverage=partial
- Bash: rg search "createApplication" in lib; exit=0
- CodeGraph: temp-copy index (init 6299 ms); query:ok, callers:ok, impact:ok
- Note: CIE snapshot 143 files/567215 B in 55 ms; truncated=false
- Note: no full gold for this repo: sets compare CIE vs Bash agreement (Jaccard), not recall
- Note: CIE-declaration files vs Bash match files Jaccard=1.00 (CIE 1 files, Bash 1 files)

### multilang-python — python / serena/python

- Root: upstream serena fixture (read-only); files scanned: 18 (49053 source bytes); scope truncated: no
- CIE: MultilangFacts ok=18; declarations=405 statements=45 calls=320 topLevelKeys=0; target=__init__
- Bash: rg search "__init__" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=__init__ (28 declarations); CIE decl files=7 Bash files(in scanned scope)=6/6 total Jaccard=0.86

### multilang-rust — rust / serena/rust

- Root: upstream serena fixture (read-only); files scanned: 3 (871 source bytes); scope truncated: no
- CIE: MultilangFacts ok=3; declarations=12 statements=2 calls=9 topLevelKeys=0; target=ConsoleGreeter
- Bash: rg search "ConsoleGreeter" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=ConsoleGreeter (1 declarations); CIE decl files=1 Bash files(in scanned scope)=2/2 total Jaccard=0.50

### multilang-go — go / serena/go

- Root: upstream serena fixture (read-only); files scanned: 6 (1912 source bytes); scope truncated: no
- CIE: MultilangFacts ok=6; declarations=28 statements=7 calls=7 topLevelKeys=0; target=FormatGreeting
- Bash: rg search "FormatGreeting" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=FormatGreeting (2 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### multilang-java — java / serena/java

- Root: upstream serena fixture (read-only); files scanned: 10 (2968 source bytes); scope truncated: no
- CIE: MultilangFacts ok=10; declarations=32 statements=19 calls=18 topLevelKeys=0; target=Greeter
- Bash: rg search "Greeter" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=Greeter (2 declarations); CIE decl files=2 Bash files(in scanned scope)=5/5 total Jaccard=0.40

### multilang-cpp — cpp / serena/cpp

- Root: upstream serena fixture (read-only); files scanned: 6 (582 source bytes); scope truncated: no
- CIE: MultilangFacts ok=6; declarations=12 statements=4 calls=3 topLevelKeys=0; target=add
- Bash: rg search "add" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=add (3 declarations); CIE decl files=3 Bash files(in scanned scope)=4/9 total Jaccard=0.75

### multilang-csharp — csharp / serena/csharp

- Root: upstream serena fixture (read-only); files scanned: 5 (2508 source bytes); scope truncated: no
- CIE: MultilangFacts ok=5; declarations=32 statements=4 calls=13 topLevelKeys=0; target=FormatGreeting
- Bash: rg search "FormatGreeting" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=FormatGreeting (2 declarations); CIE decl files=2 Bash files(in scanned scope)=3/3 total Jaccard=0.67

### multilang-ruby — ruby / serena/ruby

- Root: upstream serena fixture (read-only); files scanned: 7 (9537 source bytes); scope truncated: no
- CIE: MultilangFacts ok=7; declarations=112 statements=7 calls=112 topLevelKeys=0; target=initialize
- Bash: rg search "initialize" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=initialize (13 declarations); CIE decl files=6 Bash files(in scanned scope)=6/6 total Jaccard=1.00

### multilang-lua — lua / serena/lua

- Root: upstream serena fixture (read-only); files scanned: 5 (11984 source bytes); scope truncated: no
- CIE: MultilangFacts ok=5; declarations=76 statements=4 calls=183 topLevelKeys=0; target=calculator
- Bash: rg search "calculator" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=calculator (3 declarations); CIE decl files=3 Bash files(in scanned scope)=3/3 total Jaccard=1.00

### multilang-bash — bash / serena/bash

- Root: upstream serena fixture (read-only); files scanned: 4 (5438 source bytes); scope truncated: no
- CIE: MultilangFacts ok=3 parser-failure=1; declarations=46 statements=5 calls=54 topLevelKeys=0; target=var
- Bash: rg search "var" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: parser-failure on 1 file(s)
- Note: target=var (3 declarations); CIE decl files=1 Bash files(in scanned scope)=3/3 total Jaccard=0.33

### multilang-json — json / serena/json

- Root: upstream serena fixture (read-only); files scanned: 3 (956 source bytes); scope truncated: no
- CIE: MultilangFacts ok=3; declarations=0 statements=0 calls=0 topLevelKeys=8; target=app
- Bash: rg search "app" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=app (1 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### multilang-yaml — yaml / serena/yaml

- Root: upstream serena fixture (read-only); files scanned: 4 (1849 source bytes); scope truncated: no
- CIE: MultilangFacts ok=3 parser-failure=1; declarations=0 statements=0 calls=0 topLevelKeys=11; target=app
- Bash: rg search "app" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: parser-failure on 1 file(s)
- Note: target=app (1 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### multilang-typescript — typescript / serena/typescript

- Root: upstream serena fixture (read-only); files scanned: 7 (5232 source bytes); scope truncated: no
- CIE: MultilangFacts ok=7; declarations=35 statements=17 calls=33 topLevelKeys=0; target=constructor
- Bash: rg search "constructor" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=constructor (2 declarations); CIE decl files=2 Bash files(in scanned scope)=2/2 total Jaccard=1.00

### fallback-synthetic-js-ts — typescript / embedded-fallback

- Root: self-contained temp fixture (embedded in compare.ts); files scanned: 8 (760 source bytes); scope truncated: no
- CIE: queryCallers(stringify) caller files=3; test importers=1 (gold 1, recall=1.00)
- Bash: rg search "stringify" in .; exit=0
- CodeGraph: temp-copy index (init 2616 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Bash vs gold: recall=1.00 precision=0.43 hits=3/3
- Note: temp fixture at /tmp/gpxXuh7B/gaVBqRVF/cie-compare-fallback-azNNsm (removed after run)

## Summary

- Cases: 21 (7 with exact gold)
- CIE delivered fewer output bytes than Bash in 20 case(s); Bash fewer in 1 case(s).
- Attempts/calls per answer: CIE 1 query (plus a separately timed cold snapshot/build), Bash 1 search command, CodeGraph 3 commands after a separately timed temp-copy init. These are call counts, not measured model turns.
- Defects/limitations surfaced:
  - multilang-bash: parser-failure on 1 file(s)
  - multilang-yaml: parser-failure on 1 file(s)
  - real-hono-class: CIE found declarations of Hono but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)

## T7 remediation notes (2026-12-21 rerun, same harness/machine class)

Defects fixed after the previous run; this rerun is the evidence above (n=1):

- gold-vitest-stringify-callers: recall 0.43 → 1.00 (7/7 files). Root causes: local
  re-exports of imported bindings (`export { stringify }` in jest-matcher-utils)
  were traced as declarations instead of following the import, and duplicate
  package names (a fake `vitest` test fixture) made `vitest/internal/browser`
  ambiguous. Both now resolve; JSON.stringify/type-only decoys stay excluded.
- gold-fastify-request-flow: declaration hits 8/9 → 9/9. `Reply.prototype.send =
  function (payload) {…}` (and arrow/static variants) now surfaces as a method
  declaration named `Reply.prototype.send` at the assignment line/signature.
- gold-nest-*: relational query time 20.9s → 2.1s and 17.8s → 0.11s (query-only;
  cold snapshot/build timed separately and unchanged in kind). Module resolution,
  binding traces, import sites, callers and export lists are memoized per graph,
  and importer queries trace only re-export ancestors of the target instead of
  every import in the workspace.
- real-express-createApplication: verified callers 0 → 678, unverified 0. CommonJS
  shapes (`exports = module.exports = createApplication`, `exports.x = …`,
  `module.exports = require(…)`, `const x = require(…)`) are now facts. Output
  bytes rose 48 → 25,538 because every verified call site is enumerated; the Bash
  figure (164 B) is a declaration-only text search, not caller evidence.
- real-hono-class: declarations 8 → 5 (export-statement/declaration duplicates
  removed) and unverified textual candidates 923 → 61 (calls whose import is proven
  to resolve to a different origin are no longer candidates). Residual: the harness
  queries target `src/hono-base.ts` + `Hono`, but that file exports the class as
  `HonoBase`; real callers import `Hono` from `src/hono.ts` (854 verified call
  sites measured out-of-harness), so verifiedCallers=0 for this exact query is
  honest, not a resolution miss. Fixing the harness target is outside this task's
  allowed surfaces.

Remaining known limits: multilang-bash/yaml parser-failures (other worker's
surface), dynamic import() targets unresolved, CJS `Object.defineProperty`
exports and array-pattern `require` destructuring unsupported.

## Caveats

- n=1 per measurement: latencies are descriptive, not statistical; re-run for variance.
- CIE cold snapshot/build cost is amortizable by a background indexer (not measured here); warm query ms is the marginal cost.
- Bash rows measure one bounded search command, not a full multi-turn agent exploration (which historically needs grep+read+classify loops).
- CIE bytes are rendered minimal-evidence lines; Bash/CodeGraph bytes are raw stdout. The contrast measures delivered evidence volume per question (the S2 question), not rendering-equivalent output.
- CodeGraph was not indexed on large caches in place; temp-copy/skip reasons are recorded per case.
- Real-repo rows without gold measure CIE-vs-Bash agreement and absolute bytes/latency, not correctness recall.

Machine-readable twin: `benchmarks/cie/cie-offline-compare.json` (same run).
