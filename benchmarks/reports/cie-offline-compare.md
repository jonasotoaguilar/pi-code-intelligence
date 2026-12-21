# CIE vs Bash-equivalent vs CodeGraph — offline comparison

Generated 2026-12-21T22:51:15.345Z by `node benchmarks/cie/compare.ts` on Node v22.23.3.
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
| gold-vitest-stringify-callers | typescript / vitest | 2768 | partial · 194ms · 861 (~216) | ok · 7.1s · 23892 (~5973) | skipped | 1.00 |
| gold-nest-execution-context | typescript / nest | 2657 | partial · 872ms · 1432 (~358) | ok · 7.5s · 18133 (~4534) | skipped | 1.00 |
| gold-nest-helpers-impact | typescript / nest | 2657 | partial-or-complete · 50ms · 574 (~144) | ok · 6.3s · 6302 (~1576) | skipped | 1.00 |
| gold-vitest-start-flow | typescript / vitest | 2768 | partial · 62ms · 297 (~75) | ok · 4.7s · 9252 (~2313) | skipped | 1.00 |
| gold-fastify-request-flow | javascript / fastify | 311 | partial · 14ms · 396 (~99) | ok · 1.9s · 2580 (~645) | skipped | 1.00 |
| gold-hono-middleware-reexports | typescript / hono | 472 | partial · 2ms · 140 (~35) | ok · 2.5s · 703 (~176) | skipped | 1.00 |
| real-hono-class | javascript / hono | 472 | partial · 94ms · 196 (~49) | ok · 3.1s · 101010 (~25253) | skipped | — |
| real-express-createApplication | javascript / express | 144 | partial · 35ms · 25538 (~6385) | ok · 617ms · 164 (~41) | ok · 969ms · 152696 B | — |
| multilang-python | python / serena/python | 18 | ok · 144ms · 1252 (~313) | ok · 153ms · 3101 (~776) | skipped | — |
| multilang-rust | rust / serena/rust | 3 | ok · 7ms · 36 (~9) | ok · 147ms · 205 (~52) | skipped | — |
| multilang-go | go / serena/go | 6 | ok · 8ms · 66 (~17) | ok · 151ms · 182 (~46) | skipped | — |
| multilang-java | java / serena/java | 10 | ok · 14ms · 119 (~30) | ok · 151ms · 687 (~172) | skipped | — |
| multilang-cpp | cpp / serena/cpp | 6 | ok · 38ms · 69 (~18) | ok · 154ms · 675 (~169) | skipped | — |
| multilang-csharp | csharp / serena/csharp | 5 | ok · 15ms · 96 (~24) | ok · 151ms · 230 (~58) | skipped | — |
| multilang-ruby | ruby / serena/ruby | 7 | ok · 36ms · 446 (~112) | ok · 154ms · 578 (~145) | skipped | — |
| multilang-lua | lua / serena/lua | 5 | ok · 38ms · 120 (~30) | ok · 145ms · 5057 (~1265) | skipped | — |
| multilang-bash | bash / serena/bash | 4 | ok · 16ms · 75 (~19) | ok · 151ms · 307 (~77) | skipped | — |
| multilang-json | json / serena/json | 3 | ok · 4ms · 22 (~6) | ok · 148ms · 75 (~19) | skipped | — |
| multilang-yaml | yaml / serena/yaml | 4 | ok · 10ms · 22 (~6) | ok · 145ms · 62 (~16) | skipped | — |
| multilang-php | php / serena/php | 5 | ok · 15ms · 114 (~29) | ok · 155ms · 368 (~92) | skipped | — |
| multilang-typescript | typescript / serena/typescript | 7 | ok · 18ms · 65 (~17) | ok · 153ms · 84 (~21) | skipped | — |
| multilang-vue | vue / serena/vue | 6 | ok · 30ms · 106 (~27) | ok · 150ms · 2555 (~639) | skipped | — |
| multilang-svelte | svelte / serena/svelte | 7 | ok · 60ms · 114 (~29) | ok · 155ms · 614 (~154) | skipped | — |
| multilang-astro | astro / serena/astro | 5 | ok · 7ms · 133 (~34) | ok · 147ms · 145 (~37) | skipped | — |
| gold-multilang-python | python / serena/python | 19 | partial · 10ms · 150 (~38) | ok · 148ms · 366 (~92) | ok · 932ms · 7590 B | 1.00 |
| gold-multilang-rust | rust / serena/rust | 4 | complete-within-scope · 1ms · 76 (~19) | ok · 140ms · 154 (~39) | ok · 934ms · 6514 B | 1.00 |
| gold-multilang-go | go / serena/go | 7 | complete-within-scope · 5ms · 89 (~23) | ok · 157ms · 169 (~43) | ok · 950ms · 5978 B | 1.00 |
| gold-multilang-java | java / serena/java | 11 | partial · 2ms · 121 (~31) | ok · 175ms · 143 (~36) | ok · 952ms · 4720 B | 1.00 |
| gold-multilang-c | c / serena/cpp | 2 | complete-within-scope · 1ms · 53 (~14) | ok · 138ms · 62 (~16) | ok · 897ms · 57 B | 1.00 |
| gold-multilang-cpp | cpp / serena/cpp | 3 | complete-within-scope · 2ms · 90 (~23) | ok · 160ms · 100 (~25) | ok · 934ms · 4197 B | 1.00 |
| gold-multilang-csharp | csharp / serena/csharp | 8 | complete-within-scope · 3ms · 121 (~31) | ok · 152ms · 230 (~58) | ok · 922ms · 8854 B | 1.00 |
| gold-multilang-ruby | ruby / serena/ruby | 8 | complete-within-scope · 3ms · 101 (~26) | ok · 152ms · 568 (~142) | ok · 884ms · 6485 B | 1.00 |
| gold-multilang-lua | lua / serena/lua | 6 | complete-within-scope · 4ms · 359 (~90) | ok · 146ms · 459 (~115) | ok · 968ms · 11649 B | 1.00 |
| gold-multilang-bash | bash / serena/bash | 3 | partial · 2ms · 64 (~16) | ok · 155ms · 85 (~22) | ok · 950ms · 71 B | 1.00 |
| gold-multilang-json | json / serena/json | 2 | complete-within-scope · 0ms · 152 (~38) | ok · 147ms · 75 (~19) | ok · 911ms · 57 B | 1.00 |
| gold-multilang-yaml | yaml / serena/yaml | 3 | complete-within-scope · 0ms · 264 (~66) | ok · 157ms · 62 (~16) | ok · 910ms · 57 B | 1.00 |
| gold-multilang-php | php / serena/php | 4 | complete-within-scope · 3ms · 139 (~35) | ok · 153ms · 119 (~30) | ok · 960ms · 6060 B | 1.00 |
| gold-multilang-vue | vue / serena/vue | 19 | partial · 1ms · 607 (~152) | ok · 149ms · 332 (~83) | ok · 928ms · 1561 B | 1.00 |
| gold-multilang-svelte | svelte / serena/svelte | 20 | partial · 19ms · 132 (~33) | ok · 182ms · 214 (~54) | ok · 879ms · 65 B | 1.00 |
| gold-multilang-astro | astro / serena/astro | 12 | partial · 1ms · 114 (~29) | ok · 146ms · 51 (~13) | ok · 936ms · 65 B | 1.00 |
| fallback-synthetic-js-ts | typescript / embedded-fallback | 19 | complete-within-scope · 1ms · 191 (~48) | ok · 149ms · 687 (~172) | ok · 934ms · 26786 B | 1.00 |

## Case details

### gold-vitest-stringify-callers — typescript / vitest

- Root: pinned-cache (read-only snapshot); files scanned: 2768 (8487364 source bytes); scope truncated: no
- CIE: queryCallers(stringify) direct+via=7 importers; coverage=partial; unresolvedTotal=6339
- Bash: rg search "stringify" in packages; exit=0
- CodeGraph: bounded budget: vitest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)
- CIE vs gold: recall=1.00 precision=1.00 hits=7/7
- Bash vs gold: recall=1.00 precision=0.10 hits=7/7
- Note: CIE snapshot 2768 files/8487364 B in 633 ms; truncated=false

### gold-nest-execution-context — typescript / nest

- Root: pinned-cache (read-only snapshot); files scanned: 2657 (9841667 source bytes); scope truncated: no
- CIE: queryCallers+queryImporters(typeOnly=include) callers=11 directImporters=8 viaReexportImporters=6; coverage=partial
- Bash: rg search "ExecutionContextHost" in packages; exit=0
- CodeGraph: bounded budget: nest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)
- CIE vs gold: recall=1.00 precision=1.00 hits=11/11
- Bash vs gold: recall=1.00 precision=0.30 hits=11/11
- Note: CIE snapshot 2657 files/9841667 B in 548 ms; truncated=false
- Note: import partition vs gold: direct recall=1.00 via recall=1.00

### gold-nest-helpers-impact — typescript / nest

- Root: pinned-cache (read-only snapshot); files scanned: 2657 (9841667 source bytes); scope truncated: no
- CIE: helpers impact: affected=3 unaffected=6 (gold affected=3 unaffected=6)
- Bash: rg search "ContextIdFactory|HttpAdapterHost" in packages; exit=0
- CodeGraph: bounded budget: same large-cache reason as gold-nest-execution-context
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Bash vs gold: recall=1.00 precision=0.14 hits=3/3
- Note: CIE snapshot 2657 files/9841667 B in 536 ms; truncated=false
- Note: unaffected partition recall=1.00

### gold-vitest-start-flow — typescript / vitest

- Root: pinned-cache (read-only snapshot); files scanned: 2768 (8487364 source bytes); scope truncated: no
- CIE: declaration lookup hits=5/5 exact file:line:name; statement coverage=partial
- Bash: rg search "startVitest|prepareVitest|createVitest|resolveConfig|deepMerge" in packages; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=4/4
- Note: CIE snapshot 2768 files/8487364 B in 514 ms; truncated=false

### gold-fastify-request-flow — javascript / fastify

- Root: pinned-cache (read-only snapshot); files scanned: 311 (2394545 source bytes); scope truncated: no
- CIE: declaration lookup hits=9/9 exact file:line:name; statement coverage=partial
- Bash: rg search "routeHandler|runPreParsing|handleRequest|preValidationCallback|validationCompleted|preHandlerCallback|Reply\\.prototype\\.send" in lib; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Note: CIE snapshot 311 files/2394545 B in 149 ms; truncated=false

### gold-hono-middleware-reexports — typescript / hono

- Root: pinned-cache (read-only snapshot); files scanned: 472 (3476518 source bytes); scope truncated: no
- CIE: re-export statements resolved over src/middleware; coverage=partial
- Bash: rg search "export\\s+\\{" in src/middleware; exit=0
- CodeGraph: bounded budget: temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=6/6
- Bash vs gold: recall=1.00 precision=0.86 hits=6/6
- Note: CIE snapshot 472 files/3476518 B in 93 ms; truncated=false

### real-hono-class — javascript / hono

- Root: pinned-cache (read-only snapshot; CodeGraph on temp copy when run); files scanned: 472 (3476518 source bytes); scope truncated: no
- CIE: declarations=5 verifiedCallers=0 unverified=61; coverage=partial
- Bash: rg search "Hono" in src; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped in this harness run
- Note: CIE snapshot 472 files/3476518 B in 106 ms; truncated=false
- Note: no full gold for this repo: sets compare CIE vs Bash agreement (Jaccard), not recall
- Note: CIE found declarations of Hono but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)
- Note: CIE-declaration files vs Bash match files Jaccard=0.03 (CIE 5 files, Bash 134 files)

### real-express-createApplication — javascript / express

- Root: pinned-cache (read-only snapshot; CodeGraph on temp copy when run); files scanned: 144 (567630 source bytes); scope truncated: no
- CIE: declarations=1 verifiedCallers=678 unverified=0; coverage=partial
- Bash: rg search "createApplication" in lib; exit=0
- CodeGraph: temp-copy index (init 2725 ms); query:ok, callers:ok, impact:ok
- Note: CIE snapshot 144 files/567630 B in 28 ms; truncated=false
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
- CIE: MultilangFacts ok=3; declarations=12 statements=2 calls=11 topLevelKeys=0; target=ConsoleGreeter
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

### multilang-php — php / serena/php

- Root: upstream serena fixture (read-only); files scanned: 5 (3084 source bytes); scope truncated: no
- CIE: MultilangFacts ok=5; declarations=30 statements=2 calls=12 topLevelKeys=0; target=__construct
- Bash: rg search "__construct" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=__construct (3 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### multilang-typescript — typescript / serena/typescript

- Root: upstream serena fixture (read-only); files scanned: 7 (5232 source bytes); scope truncated: no
- CIE: MultilangFacts ok=7; declarations=35 statements=17 calls=33 topLevelKeys=0; target=constructor
- Bash: rg search "constructor" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=constructor (2 declarations); CIE decl files=2 Bash files(in scanned scope)=2/2 total Jaccard=1.00

### multilang-vue — vue / serena/vue

- Root: upstream serena fixture (read-only); files scanned: 6 (21366 source bytes); scope truncated: no
- CIE: MultilangFacts ok=5 parser-failure=1; declarations=60 statements=15 calls=84 topLevelKeys=0; target=store
- Bash: rg search "store" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: parser-failure on 1 file(s)
- Note: target=store (2 declarations); CIE decl files=2 Bash files(in scanned scope)=3/4 total Jaccard=0.67

### multilang-svelte — svelte / serena/svelte

- Root: upstream serena fixture (read-only); files scanned: 7 (15626 source bytes); scope truncated: no
- CIE: MultilangFacts ok=7; declarations=31 statements=13 calls=27 topLevelKeys=0; target=classnames
- Bash: rg search "classnames" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=classnames (2 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### multilang-astro — astro / serena/astro

- Root: upstream serena fixture (read-only); files scanned: 5 (1442 source bytes); scope truncated: no
- CIE: MultilangFacts ok=5; declarations=17 statements=5 calls=7 topLevelKeys=0; target=Props
- Bash: rg search "Props" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=Props (3 declarations); CIE decl files=3 Bash files(in scanned scope)=3/3 total Jaccard=1.00

### gold-multilang-python — python / serena/python

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 19 (44246 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=1 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=test_repo/models.py#create_user_object
- Bash: rg search "create_user_object" in .; exit=0
- CodeGraph: temp-copy index (init 1185 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 19 files/44246 B in 101 ms (ok=17); truncated=false
- Note: gold scope excludes gitignored duplicate tree(s): ignore_this_dir_with_postfix/
- Note: Bash/CodeGraph measured on scoped temp copy of the same 19 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; python: relative imports resolve through package (__init__.py) chains; dynamic imports (__import__/importlib) are not resolved)

### gold-multilang-rust — rust / serena/rust

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (950 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/lib.rs#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1018 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 4 files/950 B in 6 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): Cargo.lock
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)

### gold-multilang-go — go / serena/go

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 7 (1938 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=main.go#Helper
- Bash: rg search "Helper" in .; exit=0
- CodeGraph: temp-copy index (init 1012 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 7 files/1938 B in 15 ms (ok=6); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 7 files (removed after run)

### gold-multilang-java — java / serena/java

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 11 (4743 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=9 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=src/main/java/test_repo/Utils.java#printHello
- Bash: rg search "printHello" in .; exit=0
- CodeGraph: temp-copy index (init 1028 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 11 files/4743 B in 12 ms (ok=11); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 11 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; xml: file-level facts only (element id/name/namespace declarations and include refid/href edges); no code relationships beyond includes; java: wildcard and static imports are heuristic (textual-candidate); package visibility is approximated by package declarations and directory layout)

### gold-multilang-c — c / serena/cpp

- Root: upstream serena fixture/C (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (105 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=b.h#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1007 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 2 files/105 B in 3 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CodeGraph missed gold callers: a.c (caller files from its callers command; see bytes/status)

### gold-multilang-cpp — cpp / serena/cpp

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (169 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 2/2; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=2; exportChain origin=b.hpp#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1040 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 3 files/169 B in 6 ms (ok=3); truncated=false
- Note: gold scope whitelist: a.cpp, b.cpp, b.hpp
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)

### gold-multilang-csharp — csharp / serena/csharp

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 8 (5155 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=Services/ConsoleGreeter.cs#FormatGreeting
- Bash: rg search "FormatGreeting" in .; exit=0
- CodeGraph: temp-copy index (init 979 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=0.50 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 8 files/5155 B in 28 ms (ok=5); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 8 files (removed after run)
- Note: CodeGraph extra caller files vs gold: Services/IGreeter.cs

### gold-multilang-ruby — ruby / serena/ruby

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 8 (9577 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=2; exportChain origin=lib.rb#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1289 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.20 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 8 files/9577 B in 62 ms (ok=8); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 8 files (removed after run)

### gold-multilang-lua — lua / serena/lua

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 6 (12094 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=2 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=1 (gold recall=1.00); impact importers=2; exportChain origin=src/calculator.lua#calculator.add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1025 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=2/2
- Bash vs gold: recall=1.00 precision=0.67 hits=2/2
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=2/2 (caller files from the callers command)
- Note: CIE multilang workspace 6 files/12094 B in 64 ms (ok=5); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 6 files (removed after run)
- Note: CIE extra importer files vs gold: main.lua, tests/test_calculator.lua

### gold-multilang-bash — bash / serena/bash

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (5381 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=5 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=main.sh#greet_user
- Bash: rg search "greet_user" in .; exit=0
- CodeGraph: temp-copy index (init 824 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 3 files/5381 B in 24 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.sh
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; bash: only literal source/. script paths are resolved; dynamic sourcing and PATH command lookup are not resolved)
- Note: CodeGraph missed gold callers: main.sh (caller files from its callers command; see bytes/status)

### gold-multilang-json — json / serena/json

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (915 source bytes); scope truncated: no
- CIE: structural keys definitions hits=6/6 exact file:line:name (actual=6); exportChain(app)=resolved coverage=complete-within-scope
- Bash: rg search "app" in .; exit=0
- CodeGraph: temp-copy index (init 847 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=6/6
- Bash vs gold: recall=0.50 precision=1.00 hits=1/2
- Note: CIE multilang workspace 2 files/915 B in 6 ms (ok=2); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.json
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)
- Note: Bash baseline is one bounded rg search for "app" (a single key), not a per-key sweep of all gold structural files

### gold-multilang-yaml — yaml / serena/yaml

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (1797 source bytes); scope truncated: no
- CIE: structural keys definitions hits=10/10 exact file:line:name (actual=10); exportChain(app)=resolved coverage=complete-within-scope
- Bash: rg search "app" in .; exit=0
- CodeGraph: temp-copy index (init 903 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=10/10
- Bash vs gold: recall=0.33 precision=1.00 hits=1/3
- Note: CIE multilang workspace 3 files/1797 B in 23 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.yaml
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)
- Note: Bash baseline is one bounded rg search for "app" (a single key), not a per-key sweep of all gold structural files

### gold-multilang-php — php / serena/php

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (2895 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=helper.php#helperFunction
- Bash: rg search "helperFunction" in .; exit=0
- CodeGraph: temp-copy index (init 975 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 4 files/2895 B in 31 ms (ok=4); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.php, drupal_module.module
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)

### gold-multilang-vue — vue / serena/vue

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 19 (35842 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=8 unverified=1; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/components/CalculatorButton.vue#CalculatorButton
- Bash: rg search "default" in .; exit=0
- CodeGraph: temp-copy index (init 1181 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=0.00 precision=0.00 hits=0/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 19 files/35842 B in 88 ms (ok=8); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): src/DiagnosticsSample.vue
- Note: Bash/CodeGraph measured on scoped temp copy of the same 19 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; tsconfig/jsconfig: only simple paths/baseUrl from the nearest applicable config are honoured; extends is not followed; json/yaml: no code relationships; only top-level keys are exposed as structural declarations; vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC)
- Note: CodeGraph missed gold callers: src/components/CalculatorInput.vue (caller files from its callers command; see bytes/status)

### gold-multilang-svelte — svelte / serena/svelte

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 20 (66936 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=4 unverified=1; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/lib/components/Header.svelte#Header
- Bash: rg search "default" in .; exit=0
- CodeGraph: temp-copy index (init 1159 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=0.00 precision=0.00 hits=0/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 20 files/66936 B in 96 ms (ok=9); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): src/lib/diagnostics_sample.svelte
- Note: Bash/CodeGraph measured on scoped temp copy of the same 20 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; tsconfig/jsconfig: only simple paths/baseUrl from the nearest applicable config are honoured; extends is not followed; json/yaml: no code relationships; only top-level keys are exposed as structural declarations; vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC)
- Note: CodeGraph missed gold callers: src/routes/+layout.svelte (caller files from its callers command; see bytes/status)

### gold-multilang-astro — astro / serena/astro

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 12 (2610 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=2 unverified=0; importers direct=1 viaReexport=2 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=3; exportChain origin=src/components/Card.astro#Card
- Bash: rg search "default" in .; exit=0
- CodeGraph: temp-copy index (init 1089 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=0.00 precision=0.00 hits=0/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 12 files/2610 B in 12 ms (ok=7); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 12 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; tsconfig/jsconfig: only simple paths/baseUrl from the nearest applicable config are honoured; extends is not followed; json/yaml: no code relationships; only top-level keys are exposed as structural declarations; vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC)
- Note: CodeGraph missed gold callers: src/pages/index.astro (caller files from its callers command; see bytes/status)

### fallback-synthetic-js-ts — typescript / embedded-fallback

- Root: self-contained temp fixture (embedded in compare.ts); files scanned: 19 (1891 source bytes); scope truncated: no
- CIE: queryCallers(stringify) caller files=3; test importers=1 (gold 1, recall=1.00)
- Bash: rg search "stringify" in .; exit=0
- CodeGraph: temp-copy index (init 1141 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Bash vs gold: recall=1.00 precision=0.43 hits=3/3
- Note: temp fixture at /tmp/gp2444VT/gaIz0p12/cie-compare-fallback-2YhUGp (removed after run)

## Summary

- Cases: 41 (23 with exact gold)
- CIE delivered fewer output bytes than Bash in 35 case(s); Bash fewer in 6 case(s).
- Attempts/calls per answer: CIE 1 query (plus a separately timed cold snapshot/build), Bash 1 search command, CodeGraph 3 commands after a separately timed temp-copy init. These are call counts, not measured model turns.
- Defects/limitations surfaced:
  - multilang-bash: parser-failure on 1 file(s)
  - multilang-vue: parser-failure on 1 file(s)
  - multilang-yaml: parser-failure on 1 file(s)
  - real-hono-class: CIE found declarations of Hono but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)

## CodeGraph language gap matrix (T22)

Upstream CodeGraph declares 42 languages incl. the `unknown` sentinel (41 real, below); 31 ship a dedicated extractor. CIE covers 22 of them (builtin JS/TS grammars, 13 optional `@ast-grep/lang-*` grammars incl. php, SFC delegation to TS/JS for vue/svelte/astro, and custom file-level extractors for xml/properties/liquid/twig — all since T22, no new packages); 19 are still missing from CIE and no grammar is installed for them in this slice: arkts, razor, swift, kotlin, dart, pascal, scala, luau, objc, r, solidity, nix, cfml, cfscript, cfquery, cobol, vbnet, erlang, terraform. CIE-only grammars with no CodeGraph counterpart: bash, json (upstream list has no bash/json language).

| CodeGraph language | CodeGraph extractor | CIE grammar | Installed optional package |
|---|---|---|---|
| typescript | yes | typescript | builtin / TS-JS delegation / custom (no package) |
| javascript | yes | javascript | builtin / TS-JS delegation / custom (no package) |
| tsx | yes | tsx | builtin / TS-JS delegation / custom (no package) |
| jsx | yes | javascript | builtin / TS-JS delegation / custom (no package) |
| arkts | yes | missing | none installed |
| python | yes | python | @ast-grep/lang-python |
| go | yes | go | @ast-grep/lang-go |
| rust | yes | rust | @ast-grep/lang-rust |
| java | yes | java | @ast-grep/lang-java |
| c | yes | c | @ast-grep/lang-c |
| cpp | yes | cpp | @ast-grep/lang-cpp |
| csharp | yes | csharp | @ast-grep/lang-csharp |
| razor | no (listed only) | missing | none installed |
| php | yes | php | @ast-grep/lang-php |
| ruby | yes | ruby | @ast-grep/lang-ruby |
| swift | yes | missing | none installed |
| kotlin | yes | missing | none installed |
| dart | yes | missing | none installed |
| svelte | no (listed only) | svelte | builtin / TS-JS delegation / custom (no package) |
| vue | no (listed only) | vue | builtin / TS-JS delegation / custom (no package) |
| astro | no (listed only) | astro | builtin / TS-JS delegation / custom (no package) |
| liquid | no (listed only) | liquid | builtin / TS-JS delegation / custom (no package) |
| pascal | yes | missing | none installed |
| scala | yes | missing | none installed |
| lua | yes | lua | @ast-grep/lang-lua |
| luau | yes | missing | none installed |
| objc | yes | missing | none installed |
| r | yes | missing | none installed |
| solidity | yes | missing | none installed |
| nix | yes | missing | none installed |
| yaml | no (listed only) | yaml | @ast-grep/lang-yaml |
| twig | no (listed only) | twig | builtin / TS-JS delegation / custom (no package) |
| xml | no (listed only) | xml | builtin / TS-JS delegation / custom (no package) |
| properties | no (listed only) | properties | builtin / TS-JS delegation / custom (no package) |
| cfml | no (listed only) | missing | none installed |
| cfscript | yes | missing | none installed |
| cfquery | yes | missing | none installed |
| cobol | yes | missing | none installed |
| vbnet | yes | missing | none installed |
| erlang | yes | missing | none installed |
| terraform | yes | missing | none installed |

## Caveats

- n=1 per measurement: latencies are descriptive, not statistical; re-run for variance.
- CIE cold snapshot/build cost is amortizable by a background indexer (not measured here); warm query ms is the marginal cost.
- Bash rows measure one bounded search command, not a full multi-turn agent exploration (which historically needs grep+read+classify loops).
- CIE bytes are rendered minimal-evidence lines; Bash/CodeGraph bytes are raw stdout. The contrast measures delivered evidence volume per question (the S2 question), not rendering-equivalent output.
- CodeGraph was not indexed on large caches in place; temp-copy/skip reasons are recorded per case.
- Real-repo rows without gold measure CIE-vs-Bash agreement and absolute bytes/latency, not correctness recall.
- Per-language gold rows (gold-multilang-*) measure exact definition/caller/importer/test files on bounded Serena scopes; JSON/YAML rows are structural top-level keys (relationships are fallback-only in CIE).
- Languages CodeGraph supports beyond CIE's grammars are not probed by this harness; absence of a row is not parity evidence (see the CodeGraph language gap matrix above for the exact missing set).

Machine-readable twin: `benchmarks/cie/cie-offline-compare.json` (same run).
