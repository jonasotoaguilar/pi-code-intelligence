# CIE vs Bash-equivalent vs CodeGraph — offline comparison

Generated 2026-12-22T01:00:08.406Z by `node benchmarks/cie/compare.ts` on Node v22.23.3.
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
| gold-vitest-stringify-callers | typescript / vitest | 2768 | partial · 183ms · 861 (~216) | ok · 7.0s · 23892 (~5973) | skipped | 1.00 |
| gold-nest-execution-context | typescript / nest | 2657 | partial · 880ms · 1432 (~358) | ok · 7.6s · 18133 (~4534) | skipped | 1.00 |
| gold-nest-helpers-impact | typescript / nest | 2657 | partial-or-complete · 46ms · 574 (~144) | ok · 6.6s · 6302 (~1576) | skipped | 1.00 |
| gold-vitest-start-flow | typescript / vitest | 2768 | partial · 66ms · 297 (~75) | ok · 4.7s · 9252 (~2313) | skipped | 1.00 |
| gold-fastify-request-flow | javascript / fastify | 311 | partial · 13ms · 396 (~99) | ok · 2.0s · 2580 (~645) | skipped | 1.00 |
| gold-hono-middleware-reexports | typescript / hono | 472 | partial · 2ms · 140 (~35) | ok · 2.3s · 703 (~176) | skipped | 1.00 |
| real-hono-class | javascript / hono | 472 | partial · 93ms · 196 (~49) | ok · 2.1s · 101010 (~25253) | skipped | — |
| real-express-createApplication | javascript / express | 144 | partial · 41ms · 25538 (~6385) | ok · 563ms · 164 (~41) | ok · 971ms · 152696 B | — |
| multilang-python | python / serena/python | 18 | ok · 138ms · 1252 (~313) | ok · 162ms · 3101 (~776) | skipped | — |
| multilang-rust | rust / serena/rust | 3 | ok · 7ms · 36 (~9) | ok · 162ms · 205 (~52) | skipped | — |
| multilang-go | go / serena/go | 6 | ok · 9ms · 66 (~17) | ok · 165ms · 182 (~46) | skipped | — |
| multilang-java | java / serena/java | 10 | ok · 13ms · 119 (~30) | ok · 151ms · 687 (~172) | skipped | — |
| multilang-cpp | cpp / serena/cpp | 6 | ok · 6ms · 69 (~18) | ok · 149ms · 675 (~169) | skipped | — |
| multilang-csharp | csharp / serena/csharp | 5 | ok · 10ms · 96 (~24) | ok · 151ms · 230 (~58) | skipped | — |
| multilang-ruby | ruby / serena/ruby | 7 | ok · 32ms · 446 (~112) | ok · 175ms · 578 (~145) | skipped | — |
| multilang-lua | lua / serena/lua | 5 | ok · 33ms · 120 (~30) | ok · 157ms · 5057 (~1265) | skipped | — |
| multilang-bash | bash / serena/bash | 4 | ok · 16ms · 75 (~19) | ok · 157ms · 307 (~77) | skipped | — |
| multilang-json | json / serena/json | 3 | ok · 4ms · 22 (~6) | ok · 150ms · 75 (~19) | skipped | — |
| multilang-yaml | yaml / serena/yaml | 4 | ok · 10ms · 22 (~6) | ok · 162ms · 62 (~16) | skipped | — |
| multilang-php | php / serena/php | 5 | ok · 15ms · 114 (~29) | ok · 157ms · 368 (~92) | skipped | — |
| multilang-typescript | typescript / serena/typescript | 7 | ok · 22ms · 65 (~17) | ok · 161ms · 84 (~21) | skipped | — |
| multilang-vue | vue / serena/vue | 6 | ok · 33ms · 106 (~27) | ok · 161ms · 2555 (~639) | skipped | — |
| multilang-svelte | svelte / serena/svelte | 7 | ok · 13ms · 114 (~29) | ok · 158ms · 614 (~154) | skipped | — |
| multilang-astro | astro / serena/astro | 5 | ok · 5ms · 133 (~34) | ok · 164ms · 145 (~37) | skipped | — |
| multilang-swift | swift / serena/swift | 4 | ok · 39ms · 62 (~16) | ok · 201ms · 74 (~19) | skipped | — |
| multilang-kotlin | kotlin / serena/kotlin | 6 | ok · 13ms · 101 (~26) | ok · 164ms · 532 (~133) | skipped | — |
| multilang-dart | dart / serena/dart | 4 | ok · 27ms · 87 (~22) | ok · 172ms · 817 (~205) | skipped | — |
| multilang-pascal | pascal / serena/pascal | 3 | ok · 16ms · 112 (~28) | ok · 168ms · 343 (~86) | skipped | — |
| multilang-scala | scala / serena/scala | 1 | ok · 3ms · 77 (~20) | ok · 165ms · 82 (~21) | skipped | — |
| multilang-luau | luau / serena/luau | 2 | ok · 5ms · 34 (~9) | ok · 165ms · 239 (~60) | skipped | — |
| multilang-r | r / serena/r | 3 | ok · 10ms · 76 (~19) | ok · 168ms · 490 (~123) | skipped | — |
| multilang-solidity | solidity / serena/solidity | 4 | ok · 16ms · 92 (~23) | ok · 177ms · 1139 (~285) | skipped | — |
| multilang-nix | nix / serena/nix | 8 | ok · 43ms · 666 (~167) | ok · 162ms · 1132 (~283) | skipped | — |
| multilang-vbnet | vbnet / serena/vbnet | 2 | ok · 7ms · 73 (~19) | ok · 181ms · 273 (~69) | skipped | — |
| multilang-erlang | erlang / serena/erlang | 12 | ok · 66ms · 249 (~63) | ok · 233ms · 713 (~179) | skipped | — |
| multilang-terraform | terraform / serena/terraform | 5 | ok · 20ms · 56 (~14) | ok · 162ms · 182 (~46) | skipped | — |
| gold-multilang-python | python / serena/python | 19 | partial · 12ms · 150 (~38) | ok · 181ms · 366 (~92) | ok · 1.0s · 7590 B | 1.00 |
| gold-multilang-rust | rust / serena/rust | 4 | complete-within-scope · 2ms · 76 (~19) | ok · 164ms · 154 (~39) | ok · 1.0s · 6514 B | 1.00 |
| gold-multilang-go | go / serena/go | 7 | complete-within-scope · 3ms · 89 (~23) | ok · 157ms · 169 (~43) | ok · 961ms · 5978 B | 1.00 |
| gold-multilang-java | java / serena/java | 11 | partial · 1ms · 121 (~31) | ok · 153ms · 143 (~36) | ok · 974ms · 4720 B | 1.00 |
| gold-multilang-c | c / serena/cpp | 2 | complete-within-scope · 2ms · 53 (~14) | ok · 173ms · 62 (~16) | ok · 920ms · 57 B | 1.00 |
| gold-multilang-cpp | cpp / serena/cpp | 3 | complete-within-scope · 1ms · 90 (~23) | ok · 152ms · 100 (~25) | ok · 1.0s · 4197 B | 1.00 |
| gold-multilang-csharp | csharp / serena/csharp | 8 | complete-within-scope · 2ms · 121 (~31) | ok · 160ms · 230 (~58) | ok · 1.0s · 8854 B | 1.00 |
| gold-multilang-ruby | ruby / serena/ruby | 8 | complete-within-scope · 3ms · 101 (~26) | ok · 157ms · 568 (~142) | ok · 967ms · 6485 B | 1.00 |
| gold-multilang-lua | lua / serena/lua | 6 | complete-within-scope · 4ms · 359 (~90) | ok · 175ms · 459 (~115) | ok · 990ms · 11649 B | 1.00 |
| gold-multilang-bash | bash / serena/bash | 3 | partial · 1ms · 64 (~16) | ok · 157ms · 85 (~22) | ok · 931ms · 71 B | 1.00 |
| gold-multilang-json | json / serena/json | 2 | complete-within-scope · 1ms · 152 (~38) | ok · 149ms · 75 (~19) | ok · 952ms · 57 B | 1.00 |
| gold-multilang-yaml | yaml / serena/yaml | 3 | complete-within-scope · 0ms · 264 (~66) | ok · 173ms · 62 (~16) | ok · 890ms · 57 B | 1.00 |
| gold-multilang-php | php / serena/php | 4 | complete-within-scope · 2ms · 139 (~35) | ok · 154ms · 119 (~30) | ok · 966ms · 6060 B | 1.00 |
| gold-multilang-vue | vue / serena/vue | 19 | partial · 2ms · 607 (~152) | ok · 161ms · 332 (~83) | ok · 920ms · 1561 B | 1.00 |
| gold-multilang-svelte | svelte / serena/svelte | 20 | partial · 1ms · 132 (~33) | ok · 183ms · 214 (~54) | ok · 901ms · 65 B | 1.00 |
| gold-multilang-astro | astro / serena/astro | 12 | partial · 3ms · 114 (~29) | ok · 157ms · 51 (~13) | ok · 917ms · 65 B | 1.00 |
| gold-multilang-swift | swift / serena/swift | 2 | complete-within-scope · 1ms · 37 (~10) | ok · 146ms · 154 (~39) | ok · 960ms · 5211 B | 0.00 |
| gold-multilang-kotlin | kotlin / serena/kotlin | 4 | complete-within-scope · 0ms · 52 (~13) | ok · 158ms · 127 (~32) | ok · 944ms · 4726 B | 0.00 |
| gold-multilang-dart | dart / serena/dart | 2 | partial · 1ms · 31 (~8) | ok · 157ms · 340 (~85) | ok · 921ms · 8922 B | 0.00 |
| gold-multilang-pascal | pascal / serena/pascal | 2 | complete-within-scope · 1ms · 78 (~20) | ok · 167ms · 110 (~28) | ok · 892ms · 2919 B | 1.00 |
| gold-multilang-scala | scala / serena/scala | 2 | complete-within-scope · 0ms · 27 (~7) | ok · 158ms · 109 (~28) | ok · 932ms · 4430 B | 0.00 |
| gold-multilang-luau | luau / serena/luau | 3 | partial · 1ms · 78 (~20) | ok · 147ms · 195 (~49) | ok · 931ms · 4534 B | 1.00 |
| gold-multilang-r | r / serena/r | 3 | partial · 2ms · 35 (~9) | ok · 168ms · 121 (~31) | ok · 897ms · 4474 B | 0.00 |
| gold-multilang-solidity | solidity / serena/solidity | 5 | complete-within-scope · 2ms · 244 (~61) | ok · 163ms · 2878 (~720) | ok · 916ms · 15104 B | 1.00 |
| gold-multilang-nix | nix / serena/nix | 2 | partial · 2ms · 73 (~19) | ok · 167ms · 134 (~34) | ok · 929ms · 4742 B | 1.00 |
| gold-multilang-vbnet | vbnet / serena/vbnet | 2 | complete-within-scope · 1ms · 22 (~6) | ok · 147ms · 155 (~39) | ok · 925ms · 4378 B | 0.00 |
| gold-multilang-erlang | erlang / serena/erlang | 10 | partial · 2ms · 64 (~16) | ok · 151ms · 476 (~119) | ok · 935ms · 6461 B | 0.00 |
| gold-multilang-terraform | terraform / serena/terraform | 4 | partial · 0ms · 30 (~8) | ok · 158ms · 124 (~31) | ok · 938ms · 5165 B | 0.00 |
| gold-multilang-arkts | arkts / synthetic-embedded/arkts | 2 | partial · 0ms · 28 (~7) | ok · 148ms · 170 (~43) | ok · 967ms · 7005 B | 0.00 |
| gold-multilang-razor | razor / synthetic-embedded/razor | 2 | complete-within-scope · 0ms · 27 (~7) | ok · 147ms · 100 (~25) | ok · 927ms · 648 B | 0.00 |
| gold-multilang-cfml | cfml / synthetic-embedded/cfml | 1 | complete-within-scope · 1ms · 62 (~16) | ok · 177ms · 143 (~36) | ok · 877ms · 4316 B | 1.00 |
| gold-multilang-cfscript | cfscript / synthetic-embedded/cfscript | 1 | partial · 1ms · 60 (~15) | ok · 172ms · 119 (~30) | ok · 927ms · 5908 B | 1.00 |
| gold-multilang-cfquery | cfquery / synthetic-embedded/cfquery | 1 | complete-within-scope · 1ms · 29 (~8) | ok · 168ms · 92 (~23) | ok · 926ms · 67 B | 1.00 |
| gold-multilang-cobol | cobol / synthetic-embedded/cobol | 2 | partial · 0ms · 24 (~6) | ok · 188ms · 81 (~21) | ok · 1.1s · 5831 B | 0.00 |
| gold-multilang-objc | objc / synthetic-embedded/objc | 3 | partial · 0ms · 27 (~7) | ok · 171ms · 170 (~43) | ok · 1.0s · 4387 B | 0.00 |
| fallback-synthetic-js-ts | typescript / embedded-fallback | 22 | complete-within-scope · 2ms · 191 (~48) | ok · 162ms · 687 (~172) | ok · 1.0s · 26794 B | 1.00 |

## Case details

### gold-vitest-stringify-callers — typescript / vitest

- Root: pinned-cache (read-only snapshot); files scanned: 2768 (8487364 source bytes); scope truncated: no
- CIE: queryCallers(stringify) direct+via=7 importers; coverage=partial; unresolvedTotal=6339
- Bash: rg search "stringify" in packages; exit=0
- CodeGraph: bounded budget: vitest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)
- CIE vs gold: recall=1.00 precision=1.00 hits=7/7
- Bash vs gold: recall=1.00 precision=0.10 hits=7/7
- Note: CIE snapshot 2768 files/8487364 B in 608 ms; truncated=false

### gold-nest-execution-context — typescript / nest

- Root: pinned-cache (read-only snapshot); files scanned: 2657 (9841667 source bytes); scope truncated: no
- CIE: queryCallers+queryImporters(typeOnly=include) callers=11 directImporters=8 viaReexportImporters=6; coverage=partial
- Bash: rg search "ExecutionContextHost" in packages; exit=0
- CodeGraph: bounded budget: nest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)
- CIE vs gold: recall=1.00 precision=1.00 hits=11/11
- Bash vs gold: recall=1.00 precision=0.30 hits=11/11
- Note: CIE snapshot 2657 files/9841667 B in 534 ms; truncated=false
- Note: import partition vs gold: direct recall=1.00 via recall=1.00

### gold-nest-helpers-impact — typescript / nest

- Root: pinned-cache (read-only snapshot); files scanned: 2657 (9841667 source bytes); scope truncated: no
- CIE: helpers impact: affected=3 unaffected=6 (gold affected=3 unaffected=6)
- Bash: rg search "ContextIdFactory|HttpAdapterHost" in packages; exit=0
- CodeGraph: bounded budget: same large-cache reason as gold-nest-execution-context
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Bash vs gold: recall=1.00 precision=0.14 hits=3/3
- Note: CIE snapshot 2657 files/9841667 B in 487 ms; truncated=false
- Note: unaffected partition recall=1.00

### gold-vitest-start-flow — typescript / vitest

- Root: pinned-cache (read-only snapshot); files scanned: 2768 (8487364 source bytes); scope truncated: no
- CIE: declaration lookup hits=5/5 exact file:line:name; statement coverage=partial
- Bash: rg search "startVitest|prepareVitest|createVitest|resolveConfig|deepMerge" in packages; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=4/4
- Note: CIE snapshot 2768 files/8487364 B in 516 ms; truncated=false

### gold-fastify-request-flow — javascript / fastify

- Root: pinned-cache (read-only snapshot); files scanned: 311 (2394545 source bytes); scope truncated: no
- CIE: declaration lookup hits=9/9 exact file:line:name; statement coverage=partial
- Bash: rg search "routeHandler|runPreParsing|handleRequest|preValidationCallback|validationCompleted|preHandlerCallback|Reply\\.prototype\\.send" in lib; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Note: CIE snapshot 311 files/2394545 B in 143 ms; truncated=false

### gold-hono-middleware-reexports — typescript / hono

- Root: pinned-cache (read-only snapshot); files scanned: 472 (3476518 source bytes); scope truncated: no
- CIE: re-export statements resolved over src/middleware; coverage=partial
- Bash: rg search "export\\s+\\{" in src/middleware; exit=0
- CodeGraph: bounded budget: temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=6/6
- Bash vs gold: recall=1.00 precision=0.86 hits=6/6
- Note: CIE snapshot 472 files/3476518 B in 703 ms; truncated=false

### real-hono-class — javascript / hono

- Root: pinned-cache (read-only snapshot; CodeGraph on temp copy when run); files scanned: 472 (3476518 source bytes); scope truncated: no
- CIE: declarations=5 verifiedCallers=0 unverified=61; coverage=partial
- Bash: rg search "Hono" in src; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped in this harness run
- Note: CIE snapshot 472 files/3476518 B in 91 ms; truncated=false
- Note: no full gold for this repo: sets compare CIE vs Bash agreement (Jaccard), not recall
- Note: CIE found declarations of Hono but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)
- Note: CIE-declaration files vs Bash match files Jaccard=0.03 (CIE 5 files, Bash 134 files)

### real-express-createApplication — javascript / express

- Root: pinned-cache (read-only snapshot; CodeGraph on temp copy when run); files scanned: 144 (567630 source bytes); scope truncated: no
- CIE: declarations=1 verifiedCallers=678 unverified=0; coverage=partial
- Bash: rg search "createApplication" in lib; exit=0
- CodeGraph: temp-copy index (init 2411 ms); query:ok, callers:ok, impact:ok
- Note: CIE snapshot 144 files/567630 B in 27 ms; truncated=false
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

### multilang-swift — swift / serena/swift

- Root: upstream serena fixture (read-only); files scanned: 4 (1994 source bytes); scope truncated: no
- CIE: MultilangFacts ok=4; declarations=27 statements=3 calls=17 topLevelKeys=0; target=draw
- Bash: rg search "draw" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=draw (2 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### multilang-kotlin — kotlin / serena/kotlin

- Root: upstream serena fixture (read-only); files scanned: 6 (947 source bytes); scope truncated: no
- CIE: MultilangFacts ok=6; declarations=13 statements=5 calls=14 topLevelKeys=0; target=main
- Bash: rg search "main" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=main (2 declarations); CIE decl files=2 Bash files(in scanned scope)=2/4 total Jaccard=1.00

### multilang-dart — dart / serena/dart

- Root: upstream serena fixture (read-only); files scanned: 4 (9068 source bytes); scope truncated: no
- CIE: MultilangFacts ok=4; declarations=66 statements=1 calls=43 topLevelKeys=0; target=add
- Bash: rg search "add" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=add (3 declarations); CIE decl files=2 Bash files(in scanned scope)=3/3 total Jaccard=0.67

### multilang-pascal — pascal / serena/pascal

- Root: upstream serena fixture (read-only); files scanned: 3 (3387 source bytes); scope truncated: no
- CIE: MultilangFacts parser-failure=1 ok=2; declarations=44 statements=7 calls=9 topLevelKeys=0; target=Create
- Bash: rg search "Create" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: parser-failure on 1 file(s)
- Note: target=Create (4 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### multilang-scala — scala / serena/scala

- Root: upstream serena fixture (read-only); files scanned: 1 (198 source bytes); scope truncated: no
- CIE: MultilangFacts ok=1; declarations=3 statements=1 calls=3 topLevelKeys=0; target=DiagnosticsSample
- Bash: rg search "DiagnosticsSample" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=DiagnosticsSample (1 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### multilang-luau — luau / serena/luau

- Root: upstream serena fixture (read-only); files scanned: 2 (732 source bytes); scope truncated: no
- CIE: MultilangFacts ok=2; declarations=8 statements=1 calls=4 topLevelKeys=0; target=Config
- Bash: rg search "Config" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=Config (1 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### multilang-r — r / serena/r

- Root: upstream serena fixture (read-only); files scanned: 3 (2946 source bytes); scope truncated: no
- CIE: MultilangFacts ok=3; declarations=16 statements=1 calls=42 topLevelKeys=0; target=clean_data
- Bash: rg search "clean_data" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=clean_data (2 declarations); CIE decl files=2 Bash files(in scanned scope)=2/2 total Jaccard=1.00

### multilang-solidity — solidity / serena/solidity

- Root: upstream serena fixture (read-only); files scanned: 4 (7218 source bytes); scope truncated: no
- CIE: MultilangFacts ok=4; declarations=32 statements=2 calls=12 topLevelKeys=0; target=allowance
- Bash: rg search "allowance" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=allowance (2 declarations); CIE decl files=2 Bash files(in scanned scope)=2/2 total Jaccard=1.00

### multilang-nix — nix / serena/nix

- Root: upstream serena fixture (read-only); files scanned: 8 (16492 source bytes); scope truncated: no
- CIE: MultilangFacts ok=8; declarations=277 statements=3 calls=153 topLevelKeys=0; target=description
- Bash: rg search "description" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=description (16 declarations); CIE decl files=2 Bash files(in scanned scope)=2/2 total Jaccard=1.00

### multilang-vbnet — vbnet / serena/vbnet

- Root: upstream serena fixture (read-only); files scanned: 2 (1768 source bytes); scope truncated: no
- CIE: MultilangFacts ok=2; declarations=19 statements=2 calls=3 topLevelKeys=0; target=calculator
- Bash: rg search "calculator" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: target=calculator (2 declarations); CIE decl files=2 Bash files(in scanned scope)=2/2 total Jaccard=1.00

### multilang-erlang — erlang / serena/erlang

- Root: upstream serena fixture (read-only); files scanned: 12 (22900 source bytes); scope truncated: no
- CIE: MultilangFacts ok=11 parser-failure=1; declarations=107 statements=17 calls=262 topLevelKeys=0; target=handle_call
- Bash: rg search "handle_call" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: parser-failure on 1 file(s)
- Note: target=handle_call (6 declarations); CIE decl files=1 Bash files(in scanned scope)=2/2 total Jaccard=0.50

### multilang-terraform — terraform / serena/terraform

- Root: upstream serena fixture (read-only); files scanned: 5 (5975 source bytes); scope truncated: no
- CIE: MultilangFacts ok=4 parser-failure=1; declarations=29 statements=0 calls=6 topLevelKeys=0; target=current
- Bash: rg search "current" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: parser-failure on 1 file(s)
- Note: target=current (2 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### gold-multilang-python — python / serena/python

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 19 (44246 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=1 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=test_repo/models.py#create_user_object
- Bash: rg search "create_user_object" in .; exit=0
- CodeGraph: temp-copy index (init 1219 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 19 files/44246 B in 105 ms (ok=17); truncated=false
- Note: gold scope excludes gitignored duplicate tree(s): ignore_this_dir_with_postfix/
- Note: Bash/CodeGraph measured on scoped temp copy of the same 19 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; python: relative imports resolve through package (__init__.py) chains; dynamic imports (__import__/importlib) are not resolved)

### gold-multilang-rust — rust / serena/rust

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (950 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/lib.rs#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1088 ms); query:ok, callers:ok, impact:ok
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
- CodeGraph: temp-copy index (init 1103 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 7 files/1938 B in 24 ms (ok=6); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 7 files (removed after run)

### gold-multilang-java — java / serena/java

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 11 (4743 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=9 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=src/main/java/test_repo/Utils.java#printHello
- Bash: rg search "printHello" in .; exit=0
- CodeGraph: temp-copy index (init 1063 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 11 files/4743 B in 15 ms (ok=11); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 11 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; xml: file-level facts only (element id/name/namespace declarations and include refid/href edges); no code relationships beyond includes; java: wildcard and static imports are heuristic (textual-candidate); package visibility is approximated by package declarations and directory layout)

### gold-multilang-c — c / serena/cpp

- Root: upstream serena fixture/C (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (105 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=b.h#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1080 ms); query:ok, callers:ok, impact:ok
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
- CodeGraph: temp-copy index (init 1043 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 3 files/169 B in 2 ms (ok=3); truncated=false
- Note: gold scope whitelist: a.cpp, b.cpp, b.hpp
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)

### gold-multilang-csharp — csharp / serena/csharp

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 8 (5155 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=Services/ConsoleGreeter.cs#FormatGreeting
- Bash: rg search "FormatGreeting" in .; exit=0
- CodeGraph: temp-copy index (init 1073 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=0.50 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 8 files/5155 B in 10 ms (ok=5); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 8 files (removed after run)
- Note: CodeGraph extra caller files vs gold: Services/IGreeter.cs

### gold-multilang-ruby — ruby / serena/ruby

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 8 (9577 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=2; exportChain origin=lib.rb#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1062 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.20 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 8 files/9577 B in 53 ms (ok=8); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 8 files (removed after run)

### gold-multilang-lua — lua / serena/lua

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 6 (12094 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=2 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=1 (gold recall=1.00); impact importers=2; exportChain origin=src/calculator.lua#calculator.add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1091 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=2/2
- Bash vs gold: recall=1.00 precision=0.67 hits=2/2
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=2/2 (caller files from the callers command)
- Note: CIE multilang workspace 6 files/12094 B in 61 ms (ok=5); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 6 files (removed after run)
- Note: CIE extra importer files vs gold: main.lua, tests/test_calculator.lua

### gold-multilang-bash — bash / serena/bash

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (5381 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=5 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=main.sh#greet_user
- Bash: rg search "greet_user" in .; exit=0
- CodeGraph: temp-copy index (init 959 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 3 files/5381 B in 14 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.sh
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; bash: only literal source/. script paths are resolved; dynamic sourcing and PATH command lookup are not resolved)
- Note: CodeGraph missed gold callers: main.sh (caller files from its callers command; see bytes/status)

### gold-multilang-json — json / serena/json

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (915 source bytes); scope truncated: no
- CIE: structural keys definitions hits=6/6 exact file:line:name (actual=6); exportChain(app)=resolved coverage=complete-within-scope
- Bash: rg search "app" in .; exit=0
- CodeGraph: temp-copy index (init 899 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=6/6
- Bash vs gold: recall=0.50 precision=1.00 hits=1/2
- Note: CIE multilang workspace 2 files/915 B in 3 ms (ok=2); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.json
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)
- Note: Bash baseline is one bounded rg search for "app" (a single key), not a per-key sweep of all gold structural files

### gold-multilang-yaml — yaml / serena/yaml

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (1797 source bytes); scope truncated: no
- CIE: structural keys definitions hits=10/10 exact file:line:name (actual=10); exportChain(app)=resolved coverage=complete-within-scope
- Bash: rg search "app" in .; exit=0
- CodeGraph: temp-copy index (init 1311 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=10/10
- Bash vs gold: recall=0.33 precision=1.00 hits=1/3
- Note: CIE multilang workspace 3 files/1797 B in 14 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.yaml
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)
- Note: Bash baseline is one bounded rg search for "app" (a single key), not a per-key sweep of all gold structural files

### gold-multilang-php — php / serena/php

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (2895 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=helper.php#helperFunction
- Bash: rg search "helperFunction" in .; exit=0
- CodeGraph: temp-copy index (init 944 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 4 files/2895 B in 11 ms (ok=4); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.php, drupal_module.module
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)

### gold-multilang-vue — vue / serena/vue

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 19 (35842 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=8 unverified=1; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/components/CalculatorButton.vue#CalculatorButton
- Bash: rg search "default" in .; exit=0
- CodeGraph: temp-copy index (init 1208 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=0.00 precision=0.00 hits=0/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 19 files/35842 B in 66 ms (ok=8); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): src/DiagnosticsSample.vue
- Note: Bash/CodeGraph measured on scoped temp copy of the same 19 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; tsconfig/jsconfig: only simple paths/baseUrl from the nearest applicable config are honoured; extends is not followed; json/yaml: no code relationships; only top-level keys are exposed as structural declarations; vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC)
- Note: CodeGraph missed gold callers: src/components/CalculatorInput.vue (caller files from its callers command; see bytes/status)

### gold-multilang-svelte — svelte / serena/svelte

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 20 (66936 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=4 unverified=1; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/lib/components/Header.svelte#Header
- Bash: rg search "default" in .; exit=0
- CodeGraph: temp-copy index (init 1123 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=0.00 precision=0.00 hits=0/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 20 files/66936 B in 112 ms (ok=9); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): src/lib/diagnostics_sample.svelte
- Note: Bash/CodeGraph measured on scoped temp copy of the same 20 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; tsconfig/jsconfig: only simple paths/baseUrl from the nearest applicable config are honoured; extends is not followed; json/yaml: no code relationships; only top-level keys are exposed as structural declarations; vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC)
- Note: CodeGraph missed gold callers: src/routes/+layout.svelte (caller files from its callers command; see bytes/status)

### gold-multilang-astro — astro / serena/astro

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 12 (2610 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=2 unverified=0; importers direct=1 viaReexport=2 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=3; exportChain origin=src/components/Card.astro#Card
- Bash: rg search "default" in .; exit=0
- CodeGraph: temp-copy index (init 1042 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=0.00 precision=0.00 hits=0/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 12 files/2610 B in 23 ms (ok=7); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 12 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; tsconfig/jsconfig: only simple paths/baseUrl from the nearest applicable config are honoured; extends is not followed; json/yaml: no code relationships; only top-level keys are exposed as structural declarations; vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC)
- Note: CodeGraph missed gold callers: src/pages/index.astro (caller files from its callers command; see bytes/status)

### gold-multilang-swift — swift / serena/swift

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (1611 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=src/utils.swift#calculateArea
- Bash: rg search "calculateArea" in .; exit=0
- CodeGraph: temp-copy index (init 1316 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 2 files/1611 B in 1 ms (ok=2); truncated=false
- Note: gold scope whitelist: src/utils.swift, src/main.swift
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold callers: src/main.swift
- Note: known limit: CIE swift relationship resolution is file/name-based within the snapshot (same-module Utils.calculateArea member call in main.swift may not resolve); definitions are exact and CodeGraph parity is measured on the identical scoped copy

### gold-multilang-kotlin — kotlin / serena/kotlin

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (611 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=src/main/kotlin/test_repo/Utils.kt#printHello
- Bash: rg search "printHello" in .; exit=0
- CodeGraph: temp-copy index (init 983 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 4 files/611 B in 2 ms (ok=4); truncated=false
- Note: gold scope whitelist: src/main/kotlin/test_repo/Utils.kt, src/main/kotlin/test_repo/Main.kt, src/main/kotlin/test_repo/Model.kt, src/main/kotlin/test_repo/ModelUser.kt
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)
- Note: CIE missed gold callers: src/main/kotlin/test_repo/Main.kt
- Note: known limit: CIE kotlin relationship resolution is file/name-based (same-package Utils.printHello member call may not resolve); definitions are exact

### gold-multilang-dart — dart / serena/dart

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (5085 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=partial unresolved=1 unverified=0; importers direct=0 viaReexport=0 (gold recall=0.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=lib/helper.dart#subtract
- Bash: rg search "subtract" in .; exit=0
- CodeGraph: temp-copy index (init 987 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 2 files/5085 B in 1 ms (ok=2); truncated=false
- Note: gold scope whitelist: lib/helper.dart, lib/main.dart
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold callers: lib/main.dart
- Note: CIE missed gold importers: lib/main.dart
- Note: known limit: CIE dart plain-call resolution after a library import is partial (subtract() in main.dart may stay unverified); definitions/import statement are exact
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; dart: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))

### gold-multilang-pascal — pascal / serena/pascal

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (3338 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 2/2; callers=0 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=0.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=lib/helper.pas#GetHelperMessage
- Bash: rg search "GetHelperMessage" in .; exit=0
- CodeGraph: temp-copy index (init 997 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=0/0
- Bash vs gold: recall=1.00 precision=0.00 hits=0/0
- CodeGraph vs gold: recall=1.00 precision=0.00 hits=0/0 (caller files from the callers command)
- Note: CIE multilang workspace 2 files/3338 B in 2 ms (ok=2); truncated=false
- Note: gold scope whitelist: lib/helper.pas, main.pas
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold importers: main.pas
- Note: known limit: the fixture's main.pas `uses Helper` (importer gold above) but contains no call site for GetHelperMessage, so caller gold is empty where applicable; interface+implementation definitions are exact
- Note: CodeGraph extra caller files vs gold: lib/helper.pas

### gold-multilang-scala — scala / serena/scala

- Root: upstream serena fixture/src/main/scala/com/example (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (717 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=Utils.scala#multiply
- Bash: rg search "multiply" in .; exit=0
- CodeGraph: temp-copy index (init 951 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 2 files/717 B in 2 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold callers: Main.scala
- Note: known limit: CIE scala relationship resolution is file/name-based (same-package Utils.multiply member call may not resolve); definitions are exact

### gold-multilang-luau — luau / serena/luau

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (859 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=1 unverified=0; importers direct=0 viaReexport=0 (gold recall=0.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=src/module.luau#process
- Bash: rg search "process" in .; exit=0
- CodeGraph: temp-copy index (init 963 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=0.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 3 files/859 B in 1 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE missed gold importers: src/init.luau
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; luau: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))
- Note: CodeGraph missed gold callers: src/init.luau (caller files from its callers command; see bytes/status)
- Note: CodeGraph extra caller files vs gold: src/module.luau

### gold-multilang-r — r / serena/r

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (2946 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=partial unresolved=0 unverified=1; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=R/utils.R#create_data_frame
- Bash: rg search "create_data_frame" in .; exit=0
- CodeGraph: temp-copy index (init 949 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 3 files/2946 B in 2 ms (ok=3); truncated=false
- Note: gold scope whitelist: R/utils.R, R/models.R, examples/analysis.R
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE missed gold callers: examples/analysis.R
- Note: known limit: the fixture script calls package functions with no source() edge, so CIE R callers stay unverified/textual candidates; definitions are exact WASM facts
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; r: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))

### gold-multilang-solidity — solidity / serena/solidity

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 5 (7182 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=contracts/lib/SafeMath.sol#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1000 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 5 files/7182 B in 2 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): contracts/DiagnosticsSample.sol
- Note: Bash/CodeGraph measured on scoped temp copy of the same 5 files (removed after run)

### gold-multilang-nix — nix / serena/nix

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (7907 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "factorial" in .; exit=0
- CodeGraph: temp-copy index (init 1022 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 2 files/7907 B in 3 ms (ok=2); truncated=false
- Note: gold scope whitelist: lib/utils.nix, default.nix
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; nix: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); binding "factorial" in lib/utils.nix traces as unresolved (export-not-found); relational evidence for it is incomplete)

### gold-multilang-vbnet — vbnet / serena/vbnet

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (1768 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=Module1.vb#Add
- Bash: rg search "Add" in .; exit=0
- CodeGraph: temp-copy index (init 1038 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 2 files/1768 B in 1 ms (ok=2); truncated=false
- Note: gold scope whitelist: Module1.vb, Models/Person.vb
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold callers: Module1.vb
- Note: known limit: CIE vbnet member-call resolution (calculator.Add in the same file) is measured as-is; definitions are exact WASM facts

### gold-multilang-erlang — erlang / serena/erlang

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 10 (22464 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 2/2; callers=0 coverage=partial unresolved=3 unverified=3; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=0.00); impact importers=0; exportChain origin=src/utils.erl#capitalize
- Bash: rg search "capitalize" in .; exit=0
- CodeGraph: temp-copy index (init 979 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 10 files/22464 B in 3 ms (ok=9); truncated=false
- Note: gold scope excludes gitignored duplicate tree(s): ignored_dir/
- Note: gold scope excludes intentionally broken/lock fixture(s): src/diagnostics_sample.erl, include/types.hrl
- Note: Bash/CodeGraph measured on scoped temp copy of the same 10 files (removed after run)
- Note: CIE missed gold callers: test/utils_tests.erl
- Note: CIE missed gold test importers: test/utils_tests.erl
- Note: known limit: CIE erlang remote-call resolution (utils:capitalize) may stay unverified; definitions are exact per clause
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; erlang: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))

### gold-multilang-terraform — terraform / serena/terraform

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (5890 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=partial unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "aws_region" in .; exit=0
- CodeGraph: temp-copy index (init 1014 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=0.50 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 4 files/5890 B in 1 ms (ok=4); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.tf
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)
- Note: CIE missed gold callers: main.tf
- Note: known limit: terraform references (var.aws_region in main.tf) are not calls; CIE terraform relationship resolution for references is a recorded gap, definitions are exact
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; terraform: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); binding "aws_region" in variables.tf traces as unresolved (export-not-found); relational evidence for it is incomplete)
- Note: CodeGraph extra caller files vs gold: variables.tf

### gold-multilang-arkts — arkts / synthetic-embedded/arkts

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 2 (117 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=partial unresolved=1 unverified=1; importers direct=0 viaReexport=0 (gold recall=0.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=src/helper.ets#helper
- Bash: rg search "helper" in .; exit=0
- CodeGraph: temp-copy index (init 988 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: synthetic embedded fixture for arkts (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 2 files/117 B in 4 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold callers: src/main.ets
- Note: CIE missed gold importers: src/main.ets
- Note: known limit: no Serena arkts fixture exists; synthetic embedded fixture. CIE arkts cross-file call resolution is measured as-is
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; arkts: WASM AST facts (verified-syntax); ArkTS-only declarative syntax beyond the grammar may parser-fail honestly, and cross-file traces run through the multilang graph (partial))

### gold-multilang-razor — razor / synthetic-embedded/razor

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 2 (85 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=Greeter.cshtml#Greet
- Bash: rg search "Greet" in .; exit=0
- CodeGraph: temp-copy index (init 966 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: synthetic embedded fixture for razor (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 2 files/85 B in 2 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold callers: Index.cshtml
- Note: known limit: no Serena razor fixture exists; synthetic embedded fixture. CIE razor delegates @code blocks to C# but does not parse markup expressions as code, so the template call is a recorded CIE gap; CodeGraph parity is attempted on the same copy
- Note: CodeGraph missed gold callers: Index.cshtml (caller files from its callers command; see bytes/status)

### gold-multilang-cfml — cfml / synthetic-embedded/cfml

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 1 (155 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=Greeter.cfm#helper
- Bash: rg search "helper" in .; exit=0
- CodeGraph: temp-copy index (init 1046 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: synthetic embedded fixture for cfml (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 1 files/155 B in 14 ms (ok=1); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 1 files (removed after run)

### gold-multilang-cfscript — cfscript / synthetic-embedded/cfscript

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 1 (110 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "helper" in .; exit=0
- CodeGraph: temp-copy index (init 937 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: synthetic embedded fixture for cfscript (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 1 files/110 B in 10 ms (ok=1); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 1 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; cfscript: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); binding "helper" in Helper.cfs traces as unresolved (export-not-found); relational evidence for it is incomplete)

### gold-multilang-cfquery — cfquery / synthetic-embedded/cfquery

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 1 (74 source bytes); scope truncated: no
- CIE: structural keys definitions hits=1/1 exact file:line:name (actual=1); exportChain(getUsers)=unresolved coverage=partial
- Bash: rg search "getUsers" in .; exit=0
- CodeGraph: temp-copy index (init 903 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- Note: synthetic embedded fixture for cfquery (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 1 files/74 B in 19 ms (parser-failure=1); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 1 files (removed after run)
- Note: structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)
- Note: Bash baseline is one bounded rg search for "getUsers" (a single key), not a per-key sweep of all gold structural files

### gold-multilang-cobol — cobol / synthetic-embedded/cobol

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 2 (259 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=partial unresolved=0 unverified=1; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "HELPER" in .; exit=0
- CodeGraph: temp-copy index (init 1159 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: synthetic embedded fixture for cobol (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 2 files/259 B in 31 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold callers: MAIN.cbl
- Note: known limit: no Serena cobol fixture exists; synthetic embedded fixed-format fixture. CIE cobol CALL resolution may stay unverified
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; cobol: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); binding "HELPER" in HELPER.cbl traces as unresolved (export-not-found); relational evidence for it is incomplete)

### gold-multilang-objc — objc / synthetic-embedded/objc

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 3 (293 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=partial unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=0.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=Helper.m#greetHelper
- Bash: rg search "greetHelper" in .; exit=0
- CodeGraph: temp-copy index (init 1198 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: synthetic embedded fixture for objc (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 3 files/293 B in 11 ms (parser-failure=1 ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE missed gold callers: Main.m
- Note: CIE missed gold importers: Main.m
- Note: known limit: no Serena objc fixture exists; synthetic embedded fixture. CIE objc message-send resolution ([h greetHelper]) is measured as-is
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; c/cpp: macro includes, conditional compilation, overloads, and header search beyond the snapshot (includer dir, workspace root, include dirs) are partial; syntax facts for Helper.h are parser-failure; its statements may be partial; objc: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))

### fallback-synthetic-js-ts — typescript / embedded-fallback

- Root: self-contained temp fixture (embedded in compare.ts); files scanned: 22 (2133 source bytes); scope truncated: no
- CIE: queryCallers(stringify) caller files=3; test importers=1 (gold 1, recall=1.00)
- Bash: rg search "stringify" in .; exit=0
- CodeGraph: temp-copy index (init 1304 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Bash vs gold: recall=1.00 precision=0.43 hits=3/3
- Note: temp fixture at /tmp/gpduQk9T/gaYWxd4g/cie-compare-fallback-wyOL3v (removed after run)

## Summary

- Cases: 72 (42 with exact gold)
- CodeGraph parity attempts: 36/42 gold cases attempted on temp copies (available=true; skips carry an exact recorded reason, never a silent pass).
- CodeGraph vs CIE caller recall on gold: gold-multilang-python: CG recall=1.00 vs CIE recall=1.00; gold-multilang-rust: CG recall=1.00 vs CIE recall=1.00; gold-multilang-go: CG recall=1.00 vs CIE recall=1.00; gold-multilang-java: CG recall=1.00 vs CIE recall=1.00; gold-multilang-c: CG recall=0.00 vs CIE recall=1.00; gold-multilang-cpp: CG recall=1.00 vs CIE recall=1.00; gold-multilang-csharp: CG recall=1.00 vs CIE recall=1.00; gold-multilang-ruby: CG recall=1.00 vs CIE recall=1.00; gold-multilang-lua: CG recall=1.00 vs CIE recall=1.00; gold-multilang-bash: CG recall=0.00 vs CIE recall=1.00; gold-multilang-php: CG recall=1.00 vs CIE recall=1.00; gold-multilang-vue: CG recall=0.00 vs CIE recall=1.00; gold-multilang-svelte: CG recall=0.00 vs CIE recall=1.00; gold-multilang-astro: CG recall=0.00 vs CIE recall=1.00; gold-multilang-swift: CG recall=1.00 vs CIE recall=0.00; gold-multilang-kotlin: CG recall=1.00 vs CIE recall=0.00; gold-multilang-dart: CG recall=1.00 vs CIE recall=0.00; gold-multilang-pascal: CG recall=1.00 vs CIE recall=1.00; gold-multilang-scala: CG recall=1.00 vs CIE recall=0.00; gold-multilang-luau: CG recall=0.00 vs CIE recall=1.00; gold-multilang-r: CG recall=1.00 vs CIE recall=0.00; gold-multilang-solidity: CG recall=1.00 vs CIE recall=1.00; gold-multilang-nix: CG recall=1.00 vs CIE recall=1.00; gold-multilang-vbnet: CG recall=1.00 vs CIE recall=0.00; gold-multilang-erlang: CG recall=1.00 vs CIE recall=0.00; gold-multilang-terraform: CG recall=1.00 vs CIE recall=0.00; gold-multilang-arkts: CG recall=1.00 vs CIE recall=0.00; gold-multilang-razor: CG recall=0.00 vs CIE recall=0.00; gold-multilang-cfml: CG recall=1.00 vs CIE recall=1.00; gold-multilang-cfscript: CG recall=1.00 vs CIE recall=1.00; gold-multilang-cobol: CG recall=1.00 vs CIE recall=0.00; gold-multilang-objc: CG recall=1.00 vs CIE recall=0.00.
- CIE delivered fewer output bytes than Bash in 66 case(s); Bash fewer in 6 case(s).
- Attempts/calls per answer: CIE 1 query (plus a separately timed cold snapshot/build), Bash 1 search command, CodeGraph 3 commands after a separately timed temp-copy init. These are call counts, not measured model turns.
- Defects/limitations surfaced:
  - gold-multilang-arkts: CIE gold recall 0.00 (missed: src/main.ets)
  - gold-multilang-arkts: CIE missed gold callers: src/main.ets
  - gold-multilang-arkts: CIE missed gold importers: src/main.ets
  - gold-multilang-cobol: CIE gold recall 0.00 (missed: MAIN.cbl)
  - gold-multilang-cobol: CIE missed gold callers: MAIN.cbl
  - gold-multilang-dart: CIE gold recall 0.00 (missed: lib/main.dart)
  - gold-multilang-dart: CIE missed gold callers: lib/main.dart
  - gold-multilang-dart: CIE missed gold importers: lib/main.dart
  - gold-multilang-erlang: CIE gold recall 0.00 (missed: test/utils_tests.erl)
  - gold-multilang-erlang: CIE missed gold callers: test/utils_tests.erl
  - gold-multilang-erlang: CIE missed gold test importers: test/utils_tests.erl
  - gold-multilang-kotlin: CIE gold recall 0.00 (missed: src/main/kotlin/test_repo/Main.kt)
  - gold-multilang-kotlin: CIE missed gold callers: src/main/kotlin/test_repo/Main.kt
  - gold-multilang-luau: CIE missed gold importers: src/init.luau
  - gold-multilang-objc: CIE gold recall 0.00 (missed: Main.m)
  - gold-multilang-objc: CIE missed gold callers: Main.m
  - gold-multilang-objc: CIE missed gold importers: Main.m
  - gold-multilang-pascal: CIE missed gold importers: main.pas
  - gold-multilang-r: CIE gold recall 0.00 (missed: examples/analysis.R)
  - gold-multilang-r: CIE missed gold callers: examples/analysis.R
  - gold-multilang-razor: CIE gold recall 0.00 (missed: Index.cshtml)
  - gold-multilang-razor: CIE missed gold callers: Index.cshtml
  - gold-multilang-scala: CIE gold recall 0.00 (missed: Main.scala)
  - gold-multilang-scala: CIE missed gold callers: Main.scala
  - gold-multilang-swift: CIE gold recall 0.00 (missed: src/main.swift)
  - gold-multilang-swift: CIE missed gold callers: src/main.swift
  - gold-multilang-terraform: CIE gold recall 0.00 (missed: main.tf)
  - gold-multilang-terraform: CIE missed gold callers: main.tf
  - gold-multilang-vbnet: CIE gold recall 0.00 (missed: Module1.vb)
  - gold-multilang-vbnet: CIE missed gold callers: Module1.vb
  - multilang-bash: parser-failure on 1 file(s)
  - multilang-erlang: parser-failure on 1 file(s)
  - multilang-pascal: parser-failure on 1 file(s)
  - multilang-terraform: parser-failure on 1 file(s)
  - multilang-vue: parser-failure on 1 file(s)
  - multilang-yaml: parser-failure on 1 file(s)
  - real-hono-class: CIE found declarations of Hono but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)

## CodeGraph language gap matrix (T22)

Upstream CodeGraph declares 42 languages incl. the `unknown` sentinel (41 real, below); 31 ship a dedicated extractor. CIE covers 41 of 41 (builtin JS/TS grammars and 13 optional `@ast-grep/lang-*` grammars incl. php = verified-syntax for 15 CodeGraph languages; the 18 tree-sitter WASM grammars arkts/swift/kotlin/dart/pascal/scala/luau/objc/r/solidity/nix/cfml/cfscript/cfquery/cobol/vbnet/erlang/terraform also = verified-syntax, for 33 verified total; SFC vue/svelte/astro and Razor (C#/JS blocks) = delegated-ast (4); xml/properties/liquid/twig custom scans = textual-partial (4)); 0 are missing from CIE: none. CIE-only grammars with no CodeGraph counterpart: bash, json (upstream list has no bash/json language). Grammar-format limits stay honest: cfquery's grammar cannot represent the <cfquery> tag wrapper (parser-failure + lexical recovery on those files), COBOL requires fixed format, VBNet declarations expect colon termination in places — affected files report parser-failure/partial, never a fabricated ok.

| CodeGraph language | CodeGraph extractor | CIE grammar | CIE confidence tier | Installed optional package |
|---|---|---|---|---|
| typescript | yes | typescript | verified-syntax | builtin / TS-JS delegation / custom-lexical (no package) |
| javascript | yes | javascript | verified-syntax | builtin / TS-JS delegation / custom-lexical (no package) |
| tsx | yes | tsx | verified-syntax | builtin / TS-JS delegation / custom-lexical (no package) |
| jsx | yes | javascript | verified-syntax | builtin / TS-JS delegation / custom-lexical (no package) |
| arkts | yes | arkts | verified-syntax | web-tree-sitter WASM |
| python | yes | python | verified-syntax | @ast-grep/lang-python |
| go | yes | go | verified-syntax | @ast-grep/lang-go |
| rust | yes | rust | verified-syntax | @ast-grep/lang-rust |
| java | yes | java | verified-syntax | @ast-grep/lang-java |
| c | yes | c | verified-syntax | @ast-grep/lang-c |
| cpp | yes | cpp | verified-syntax | @ast-grep/lang-cpp |
| csharp | yes | csharp | verified-syntax | @ast-grep/lang-csharp |
| razor | no (listed only) | razor | delegated-ast | builtin / TS-JS delegation / custom-lexical (no package) |
| php | yes | php | verified-syntax | @ast-grep/lang-php |
| ruby | yes | ruby | verified-syntax | @ast-grep/lang-ruby |
| swift | yes | swift | verified-syntax | web-tree-sitter WASM |
| kotlin | yes | kotlin | verified-syntax | web-tree-sitter WASM |
| dart | yes | dart | verified-syntax | web-tree-sitter WASM |
| svelte | no (listed only) | svelte | delegated-ast | builtin / TS-JS delegation / custom-lexical (no package) |
| vue | no (listed only) | vue | delegated-ast | builtin / TS-JS delegation / custom-lexical (no package) |
| astro | no (listed only) | astro | delegated-ast | builtin / TS-JS delegation / custom-lexical (no package) |
| liquid | no (listed only) | liquid | textual-partial | builtin / TS-JS delegation / custom-lexical (no package) |
| pascal | yes | pascal | verified-syntax | web-tree-sitter WASM |
| scala | yes | scala | verified-syntax | web-tree-sitter WASM |
| lua | yes | lua | verified-syntax | @ast-grep/lang-lua |
| luau | yes | luau | verified-syntax | web-tree-sitter WASM |
| objc | yes | objc | verified-syntax | web-tree-sitter WASM |
| r | yes | r | verified-syntax | web-tree-sitter WASM |
| solidity | yes | solidity | verified-syntax | web-tree-sitter WASM |
| nix | yes | nix | verified-syntax | web-tree-sitter WASM |
| yaml | no (listed only) | yaml | verified-syntax | @ast-grep/lang-yaml |
| twig | no (listed only) | twig | textual-partial | builtin / TS-JS delegation / custom-lexical (no package) |
| xml | no (listed only) | xml | textual-partial | builtin / TS-JS delegation / custom-lexical (no package) |
| properties | no (listed only) | properties | textual-partial | builtin / TS-JS delegation / custom-lexical (no package) |
| cfml | no (listed only) | cfml | verified-syntax | web-tree-sitter WASM |
| cfscript | yes | cfscript | verified-syntax | web-tree-sitter WASM |
| cfquery | yes | cfquery | verified-syntax | web-tree-sitter WASM |
| cobol | yes | cobol | verified-syntax | web-tree-sitter WASM |
| vbnet | yes | vbnet | verified-syntax | web-tree-sitter WASM |
| erlang | yes | erlang | verified-syntax | web-tree-sitter WASM |
| terraform | yes | terraform | verified-syntax | web-tree-sitter WASM |

## Caveats

- n=1 per measurement: latencies are descriptive, not statistical; re-run for variance.
- CIE cold snapshot/build cost is amortizable by a background indexer (not measured here); warm query ms is the marginal cost.
- Bash rows measure one bounded search command, not a full multi-turn agent exploration (which historically needs grep+read+classify loops).
- CIE bytes are rendered minimal-evidence lines; Bash/CodeGraph bytes are raw stdout. The contrast measures delivered evidence volume per question (the S2 question), not rendering-equivalent output.
- CodeGraph was not indexed on large caches in place; temp-copy/skip reasons are recorded per case.
- Real-repo rows without gold measure CIE-vs-Bash agreement and absolute bytes/latency, not correctness recall.
- Per-language gold rows (gold-multilang-*) measure exact definition/caller/importer/test files on bounded Serena scopes; JSON/YAML rows are structural top-level keys (relationships are fallback-only in CIE).
- Coverage is now 41/41 by registry, with tiers: verified-syntax (33 = JS/TS/tsx/jsx + 11 @ast-grep-backed CodeGraph languages + 18 tree-sitter WASM grammars), delegated-ast (vue/svelte/astro/razor blocks, 4), textual-partial (xml/properties/liquid/twig custom scans, 4). Delegated/textual rows are NOT parity evidence at verified-syntax strength. The default switch has LANDED (T22): `providers.structural` now defaults to `cie`, with explicit `codegraph` retained as the fallback/opt-in provider.
- WASM runtime (measured this run): loaded grammars=arkts, cfml, cfquery, cfscript, cobol, dart, erlang, kotlin, luau, nix, objc, pascal, r, scala, solidity, swift, terraform, vbnet; RSS=4072492 KiB; scopes: /home/sv-home/dev/upstream/serena/test/resources/repos/dart/test_repo: parses=4 cacheHits=2 parseMs=24 entries=4; /home/sv-home/dev/upstream/serena/test/resources/repos/pascal/test_repo: parses=3 cacheHits=2 parseMs=9 entries=3; /home/sv-home/dev/upstream/serena/test/resources/repos/scala/src/main/scala/com/example: parses=2 cacheHits=0 parseMs=1 entries=2; /home/sv-home/dev/upstream/serena/test/resources/repos/luau/test_repo: parses=2 cacheHits=2 parseMs=4 entries=2; /home/sv-home/dev/upstream/serena/test/resources/repos/r/test_repo: parses=3 cacheHits=3 parseMs=7 entries=3; /home/sv-home/dev/upstream/serena/test/resources/repos/solidity/test_repo: parses=4 cacheHits=3 parseMs=9 entries=4; /home/sv-home/dev/upstream/serena/test/resources/repos/nix/test_repo: parses=8 cacheHits=2 parseMs=36 entries=8; /home/sv-home/dev/upstream/serena/test/resources/repos/vbnet/test_repo: parses=2 cacheHits=2 parseMs=7 entries=2; /home/sv-home/dev/upstream/serena/test/resources/repos/erlang/test_repo: parses=12 cacheHits=9 parseMs=57 entries=12; /home/sv-home/dev/upstream/serena/test/resources/repos/terraform/test_repo: parses=5 cacheHits=4 parseMs=15 entries=5; /tmp/gpduQk9T/gaYWxd4g/cie-compare-gold-fixture-rc2eVR: parses=2 cacheHits=0 parseMs=3 entries=2; /tmp/gpduQk9T/gaYWxd4g/cie-compare-gold-fixture-ePrb7H: parses=1 cacheHits=0 parseMs=12 entries=1; /tmp/gpduQk9T/gaYWxd4g/cie-compare-gold-fixture-KvJ7Ak: parses=1 cacheHits=0 parseMs=8 entries=1; /tmp/gpduQk9T/gaYWxd4g/cie-compare-gold-fixture-jPOlRY: parses=1 cacheHits=0 parseMs=16 entries=1; /tmp/gpduQk9T/gaYWxd4g/cie-compare-gold-fixture-MlWsvq: parses=2 cacheHits=0 parseMs=30 entries=2; /tmp/gpduQk9T/gaYWxd4g/cie-compare-gold-fixture-ZUXhGJ: parses=2 cacheHits=0 parseMs=9 entries=2. Grammars lazy-load once per process and parse results are cached per worktree scope (max scopes=16, oldest-first eviction).
- WASM cold-start (measured once before per-case warm timers, never billed inside a case ms): cold-start=291ms; preload=291ms; init=36ms; grammarLoad=121ms.

Machine-readable twin: `benchmarks/cie/cie-offline-compare.json` (same run).
