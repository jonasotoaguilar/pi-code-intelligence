# CIE vs Bash-equivalent vs CodeGraph — offline comparison

Generated 2026-12-22T19:27:34.327Z by `node benchmarks/cie/compare.ts` on Node v22.23.3.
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
- bounds: maxFiles=6000 maxBytes=134217728 langMaxFiles=60 codegraph=auto realRepos=on (/home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos)

## Per-case metrics

| Case | Lang/Project | Files | CIE status · ms · bytes (~tok) | Bash status · ms · bytes (~tok) | CodeGraph | Gold/CIE recall |
|---|---|---:|---|---|---|---|
| gold-vitest-stringify-callers | typescript / vitest | 2768 | partial · 198ms · 861 (~216) | ok · 6.9s · 23892 (~5973) | skipped | 1.00 |
| gold-nest-execution-context | typescript / nest | 2657 | partial · 862ms · 1432 (~358) | ok · 8.3s · 18133 (~4534) | skipped | 1.00 |
| gold-nest-helpers-impact | typescript / nest | 2657 | partial-or-complete · 35ms · 574 (~144) | ok · 6.4s · 6302 (~1576) | skipped | 1.00 |
| gold-vitest-start-flow | typescript / vitest | 2768 | partial · 65ms · 297 (~75) | ok · 4.2s · 9252 (~2313) | skipped | 1.00 |
| gold-fastify-request-flow | javascript / fastify | 311 | partial · 19ms · 396 (~99) | ok · 2.0s · 2580 (~645) | skipped | 1.00 |
| gold-hono-middleware-reexports | typescript / hono | 472 | partial · 1ms · 140 (~35) | ok · 2.4s · 703 (~176) | skipped | 1.00 |
| real-hono-class | javascript / hono | 472 | partial · 103ms · 196 (~49) | ok · 2.5s · 101010 (~25253) | skipped | — |
| real-express-createApplication | javascript / express | 144 | partial · 43ms · 25538 (~6385) | ok · 725ms · 164 (~41) | ok · 995ms · 152696 B | — |
| multilang-python | python / serena/python | 18 | ok · 126ms · 1252 (~313) | ok · 177ms · 3101 (~776) | skipped | — |
| multilang-rust | rust / serena/rust | 3 | ok · 7ms · 36 (~9) | ok · 166ms · 205 (~52) | skipped | — |
| multilang-go | go / serena/go | 6 | ok · 8ms · 66 (~17) | ok · 171ms · 182 (~46) | skipped | — |
| multilang-java | java / serena/java | 10 | ok · 14ms · 119 (~30) | ok · 169ms · 687 (~172) | skipped | — |
| multilang-cpp | cpp / serena/cpp | 6 | ok · 6ms · 69 (~18) | ok · 173ms · 675 (~169) | skipped | — |
| multilang-csharp | csharp / serena/csharp | 5 | ok · 13ms · 96 (~24) | ok · 179ms · 230 (~58) | skipped | — |
| multilang-ruby | ruby / serena/ruby | 7 | ok · 31ms · 446 (~112) | ok · 201ms · 578 (~145) | skipped | — |
| multilang-lua | lua / serena/lua | 5 | ok · 34ms · 120 (~30) | ok · 171ms · 5057 (~1265) | skipped | — |
| multilang-bash | bash / serena/bash | 4 | ok · 17ms · 75 (~19) | ok · 178ms · 307 (~77) | skipped | — |
| multilang-json | json / serena/json | 3 | ok · 4ms · 22 (~6) | ok · 165ms · 75 (~19) | skipped | — |
| multilang-yaml | yaml / serena/yaml | 4 | ok · 10ms · 22 (~6) | ok · 176ms · 62 (~16) | skipped | — |
| multilang-php | php / serena/php | 5 | ok · 15ms · 114 (~29) | ok · 176ms · 368 (~92) | skipped | — |
| multilang-typescript | typescript / serena/typescript | 7 | ok · 21ms · 65 (~17) | ok · 182ms · 84 (~21) | skipped | — |
| multilang-vue | vue / serena/vue | 6 | ok · 35ms · 106 (~27) | ok · 181ms · 2555 (~639) | skipped | — |
| multilang-svelte | svelte / serena/svelte | 7 | ok · 16ms · 114 (~29) | ok · 171ms · 614 (~154) | skipped | — |
| multilang-astro | astro / serena/astro | 5 | ok · 6ms · 133 (~34) | ok · 169ms · 145 (~37) | skipped | — |
| multilang-swift | swift / serena/swift | 4 | ok · 63ms · 62 (~16) | ok · 242ms · 74 (~19) | skipped | — |
| multilang-kotlin | kotlin / serena/kotlin | 6 | ok · 14ms · 101 (~26) | ok · 193ms · 532 (~133) | skipped | — |
| multilang-dart | dart / serena/dart | 4 | ok · 41ms · 87 (~22) | ok · 199ms · 817 (~205) | skipped | — |
| multilang-pascal | pascal / serena/pascal | 3 | ok · 19ms · 112 (~28) | ok · 190ms · 343 (~86) | skipped | — |
| multilang-scala | scala / serena/scala | 1 | ok · 3ms · 77 (~20) | ok · 182ms · 82 (~21) | skipped | — |
| multilang-luau | luau / serena/luau | 2 | ok · 5ms · 34 (~9) | ok · 187ms · 239 (~60) | skipped | — |
| multilang-r | r / serena/r | 3 | ok · 13ms · 76 (~19) | ok · 183ms · 490 (~123) | skipped | — |
| multilang-solidity | solidity / serena/solidity | 4 | ok · 37ms · 92 (~23) | ok · 186ms · 1139 (~285) | skipped | — |
| multilang-nix | nix / serena/nix | 8 | ok · 46ms · 666 (~167) | ok · 182ms · 1132 (~283) | skipped | — |
| multilang-vbnet | vbnet / serena/vbnet | 2 | ok · 10ms · 73 (~19) | ok · 180ms · 273 (~69) | skipped | — |
| multilang-erlang | erlang / serena/erlang | 12 | ok · 51ms · 249 (~63) | ok · 183ms · 713 (~179) | skipped | — |
| multilang-terraform | terraform / serena/terraform | 5 | ok · 20ms · 56 (~14) | ok · 191ms · 182 (~46) | skipped | — |
| gold-multilang-python | python / serena/python | 19 | partial · 14ms · 150 (~38) | ok · 258ms · 366 (~92) | ok · 1.1s · 7590 B | 1.00 |
| gold-multilang-rust | rust / serena/rust | 4 | complete-within-scope · 3ms · 76 (~19) | ok · 197ms · 154 (~39) | ok · 1.0s · 6514 B | 1.00 |
| gold-multilang-go | go / serena/go | 7 | complete-within-scope · 2ms · 89 (~23) | ok · 195ms · 169 (~43) | ok · 1.1s · 5978 B | 1.00 |
| gold-multilang-java | java / serena/java | 11 | partial · 2ms · 121 (~31) | ok · 181ms · 143 (~36) | ok · 1.0s · 4720 B | 1.00 |
| gold-multilang-c | c / serena/cpp | 2 | complete-within-scope · 2ms · 53 (~14) | ok · 207ms · 62 (~16) | ok · 1.0s · 57 B | 1.00 |
| gold-multilang-cpp | cpp / serena/cpp | 3 | complete-within-scope · 1ms · 90 (~23) | ok · 193ms · 100 (~25) | ok · 991ms · 4197 B | 1.00 |
| gold-multilang-csharp | csharp / serena/csharp | 8 | complete-within-scope · 1ms · 121 (~31) | ok · 171ms · 230 (~58) | ok · 1.1s · 8854 B | 1.00 |
| gold-multilang-ruby | ruby / serena/ruby | 8 | complete-within-scope · 4ms · 101 (~26) | ok · 182ms · 568 (~142) | ok · 1.0s · 6485 B | 1.00 |
| gold-multilang-lua | lua / serena/lua | 6 | complete-within-scope · 18ms · 359 (~90) | ok · 191ms · 459 (~115) | ok · 1.0s · 11649 B | 1.00 |
| gold-multilang-bash | bash / serena/bash | 3 | partial · 2ms · 64 (~16) | ok · 186ms · 85 (~22) | ok · 992ms · 71 B | 1.00 |
| gold-multilang-json | json / serena/json | 2 | complete-within-scope · 0ms · 152 (~38) | ok · 171ms · 75 (~19) | ok · 974ms · 57 B | 1.00 |
| gold-multilang-yaml | yaml / serena/yaml | 3 | complete-within-scope · 0ms · 264 (~66) | ok · 166ms · 62 (~16) | ok · 995ms · 57 B | 1.00 |
| gold-multilang-php | php / serena/php | 4 | complete-within-scope · 2ms · 139 (~35) | ok · 170ms · 119 (~30) | ok · 1.0s · 6060 B | 1.00 |
| gold-multilang-vue | vue / serena/vue | 19 | partial · 2ms · 607 (~152) | ok · 170ms · 332 (~83) | ok · 1.0s · 1561 B | 1.00 |
| gold-multilang-svelte | svelte / serena/svelte | 20 | partial · 1ms · 132 (~33) | ok · 170ms · 214 (~54) | ok · 946ms · 65 B | 1.00 |
| gold-multilang-astro | astro / serena/astro | 12 | partial · 3ms · 114 (~29) | ok · 185ms · 51 (~13) | ok · 980ms · 65 B | 1.00 |
| gold-multilang-swift | swift / serena/swift | 2 | complete-within-scope · 2ms · 91 (~23) | ok · 183ms · 154 (~39) | ok · 1.0s · 5211 B | 1.00 |
| gold-multilang-kotlin | kotlin / serena/kotlin | 4 | complete-within-scope · 1ms · 121 (~31) | ok · 181ms · 127 (~32) | ok · 1.0s · 4726 B | 1.00 |
| gold-multilang-dart | dart / serena/dart | 2 | partial · 4ms · 96 (~24) | ok · 185ms · 340 (~85) | ok · 972ms · 8922 B | 1.00 |
| gold-multilang-pascal | pascal / serena/pascal | 2 | partial · 1ms · 96 (~24) | ok · 170ms · 110 (~28) | ok · 965ms · 2919 B | 1.00 |
| gold-multilang-scala | scala / serena/scala | 2 | complete-within-scope · 2ms · 71 (~18) | ok · 226ms · 109 (~28) | ok · 1.0s · 4430 B | 1.00 |
| gold-multilang-luau | luau / serena/luau | 3 | complete-within-scope · 2ms · 101 (~26) | ok · 188ms · 195 (~49) | ok · 1.2s · 4534 B | 1.00 |
| gold-multilang-r | r / serena/r | 4 | complete-within-scope · 4ms · 91 (~23) | ok · 197ms · 121 (~31) | ok · 1.1s · 4474 B | 1.00 |
| gold-multilang-solidity | solidity / serena/solidity | 5 | complete-within-scope · 4ms · 244 (~61) | ok · 192ms · 2878 (~720) | ok · 1.0s · 15104 B | 1.00 |
| gold-multilang-nix | nix / serena/nix | 2 | partial · 4ms · 73 (~19) | ok · 193ms · 134 (~34) | ok · 1.1s · 4742 B | 1.00 |
| gold-multilang-vbnet | vbnet / serena/vbnet | 2 | complete-within-scope · 0ms · 66 (~17) | ok · 192ms · 155 (~39) | ok · 1.0s · 4378 B | 1.00 |
| gold-multilang-erlang | erlang / serena/erlang | 10 | partial · 8ms · 270 (~68) | ok · 169ms · 476 (~119) | ok · 1.1s · 6461 B | 1.00 |
| gold-multilang-terraform | terraform / serena/terraform | 4 | partial · 2ms · 72 (~18) | ok · 193ms · 124 (~31) | ok · 1.1s · 5165 B | 1.00 |
| gold-multilang-arkts | arkts / synthetic-embedded/arkts | 2 | complete-within-scope · 0ms · 88 (~22) | ok · 184ms · 170 (~43) | ok · 1.2s · 7005 B | 1.00 |
| gold-multilang-razor | razor / synthetic-embedded/razor | 2 | complete-within-scope · 1ms · 72 (~18) | ok · 213ms · 100 (~25) | ok · 1.1s · 648 B | 1.00 |
| gold-multilang-cfml | cfml / synthetic-embedded/cfml | 1 | complete-within-scope · 0ms · 62 (~16) | ok · 193ms · 143 (~36) | ok · 1.1s · 4316 B | 1.00 |
| gold-multilang-cfscript | cfscript / synthetic-embedded/cfscript | 1 | partial · 2ms · 60 (~15) | ok · 208ms · 119 (~30) | ok · 1.1s · 5908 B | 1.00 |
| gold-multilang-cfquery | cfquery / synthetic-embedded/cfquery | 1 | complete-within-scope · 0ms · 29 (~8) | ok · 195ms · 92 (~23) | ok · 1.1s · 67 B | 1.00 |
| gold-multilang-cobol | cobol / synthetic-embedded/cobol | 2 | partial · 1ms · 58 (~15) | ok · 186ms · 81 (~21) | ok · 1.2s · 5831 B | 1.00 |
| gold-multilang-objc | objc / synthetic-embedded/objc | 3 | partial · 2ms · 82 (~21) | ok · 271ms · 170 (~43) | ok · 1.1s · 4387 B | 1.00 |
| real-swift-currentModule | swift / apple/swift-log | 4 | partial · 15ms · 251 (~63) | ok · 207ms · 1945 (~487) | ok · 1.1s · 15410 B | 0.67 |
| real-kotlin-escapeIfNecessary | kotlin / square/kotlinpoet | 4 | partial · 5ms · 92 (~23) | ok · 271ms · 1434 (~359) | ok · 2.0s · 10599 B | 0.00 |
| real-dart-encodingForContentTypeHeader | dart / dart-lang/http | 3 | partial · 3ms · 319 (~80) | ok · 266ms · 316 (~79) | ok · 1.0s · 8918 B | 1.00 |
| real-scala-lineContents | scala / scala/scala-parser-combinators | 2 | partial · 2ms · 88 (~22) | ok · 214ms · 1047 (~262) | ok · 1.1s · 6137 B | 0.00 |
| real-r-pluralize | r / r-lib/cli | 3 | partial · 3ms · 32 (~8) | ok · 192ms · 5404 (~1351) | ok · 1.1s · 21034 B | 0.00 |
| real-erlang-path | erlang / ninenines/cowboy | 3 | complete-within-scope · 17ms · 412 (~103) | ok · 205ms · 6323 (~1581) | ok · 1.1s · 12025 B | 1.00 |
| real-terraform-create_bucket | terraform / terraform-aws-modules/terraform-aws-s3-bucket | 2 | partial · 12ms · 33 (~9) | ok · 190ms · 4513 (~1129) | ok · 1.1s · 114815 B | 0.00 |
| real-solidity-add | solidity / Uniswap/v2-core | 3 | partial · 2ms · 277 (~70) | ok · 201ms · 6147 (~1537) | ok · 1.1s · 17982 B | 0.50 |
| real-nix-buildPackage | nix / nix-community/naersk | 3 | partial · 1ms · 32 (~8) | ok · 206ms · 219 (~55) | ok · 1.1s · 8515 B | 0.00 |
| real-objc-null | objc / jspahrsummers/libextobjc | 4 | partial · 1ms · 30 (~8) | ok · 221ms · 385 (~97) | ok · 1.1s · 9170 B | 0.00 |
| real-luau-concat | luau / Roblox/luau | 1 | complete-within-scope · 17ms · 3273 (~819) | ok · 255ms · 10571 (~2643) | ok · 1.1s · 30581 B | 1.00 |
| real-cobol-average-salary | cobol / openmainframeproject/cobol-programming-course | 2 | complete-within-scope · 3ms · 174 (~44) | ok · 228ms · 186 (~47) | ok · 1.0s · 6693 B | 1.00 |
| real-razor-child | razor / dotnet/blazor-samples | 2 | partial · 1ms · 61 (~16) | ok · 173ms · 480 (~120) | ok · 1.0s · 5038 B | 0.00 |
| fallback-synthetic-js-ts | typescript / embedded-fallback | 22 | complete-within-scope · 1ms · 191 (~48) | ok · 188ms · 687 (~172) | ok · 1.1s · 26794 B | 1.00 |

## Case details

### gold-vitest-stringify-callers — typescript / vitest

- Root: pinned-cache (read-only snapshot); files scanned: 2768 (8487364 source bytes); scope truncated: no
- CIE: queryCallers(stringify) direct+via=7 importers; coverage=partial; unresolvedTotal=6339
- Bash: rg search "stringify" in packages; exit=0
- CodeGraph: bounded budget: vitest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)
- CIE vs gold: recall=1.00 precision=1.00 hits=7/7
- Bash vs gold: recall=1.00 precision=0.10 hits=7/7
- Note: CIE snapshot 2768 files/8487364 B in 656 ms; truncated=false

### gold-nest-execution-context — typescript / nest

- Root: pinned-cache (read-only snapshot); files scanned: 2657 (9841667 source bytes); scope truncated: no
- CIE: queryCallers+queryImporters(typeOnly=include) callers=11 directImporters=8 viaReexportImporters=6; coverage=partial
- Bash: rg search "ExecutionContextHost" in packages; exit=0
- CodeGraph: bounded budget: nest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)
- CIE vs gold: recall=1.00 precision=1.00 hits=11/11
- Bash vs gold: recall=1.00 precision=0.30 hits=11/11
- Note: CIE snapshot 2657 files/9841667 B in 566 ms; truncated=false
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
- Note: CIE snapshot 2768 files/8487364 B in 1038 ms; truncated=false

### gold-fastify-request-flow — javascript / fastify

- Root: pinned-cache (read-only snapshot); files scanned: 311 (2394545 source bytes); scope truncated: no
- CIE: declaration lookup hits=9/9 exact file:line:name; statement coverage=partial
- Bash: rg search "routeHandler|runPreParsing|handleRequest|preValidationCallback|validationCompleted|preHandlerCallback|Reply\\.prototype\\.send" in lib; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Note: CIE snapshot 311 files/2394545 B in 58 ms; truncated=false

### gold-hono-middleware-reexports — typescript / hono

- Root: pinned-cache (read-only snapshot); files scanned: 472 (3476518 source bytes); scope truncated: no
- CIE: re-export statements resolved over src/middleware; coverage=partial
- Bash: rg search "export\\s+\\{" in src/middleware; exit=0
- CodeGraph: bounded budget: temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=6/6
- Bash vs gold: recall=1.00 precision=0.86 hits=6/6
- Note: CIE snapshot 472 files/3476518 B in 99 ms; truncated=false

### real-hono-class — javascript / hono

- Root: pinned-cache (read-only snapshot; CodeGraph on temp copy when run); files scanned: 472 (3476518 source bytes); scope truncated: no
- CIE: declarations=5 verifiedCallers=0 unverified=61; coverage=partial
- Bash: rg search "Hono" in src; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped in this harness run
- Note: CIE snapshot 472 files/3476518 B in 109 ms; truncated=false
- Note: no full gold for this repo: sets compare CIE vs Bash agreement (Jaccard), not recall
- Note: CIE found declarations of Hono but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)
- Note: CIE-declaration files vs Bash match files Jaccard=0.03 (CIE 5 files, Bash 134 files)

### real-express-createApplication — javascript / express

- Root: pinned-cache (read-only snapshot; CodeGraph on temp copy when run); files scanned: 144 (567630 source bytes); scope truncated: no
- CIE: declarations=1 verifiedCallers=678 unverified=0; coverage=partial
- Bash: rg search "createApplication" in lib; exit=0
- CodeGraph: temp-copy index (init 2575 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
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
- CIE: MultilangFacts ok=2; declarations=19 statements=2 calls=4 topLevelKeys=0; target=calculator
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
- CIE: MultilangFacts ok=4 parser-failure=1; declarations=29 statements=0 calls=48 topLevelKeys=0; target=current
- Bash: rg search "current" in .; exit=0
- CodeGraph: CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope
- Note: no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence
- Note: parser-failure on 1 file(s)
- Note: target=current (2 declarations); CIE decl files=1 Bash files(in scanned scope)=1/1 total Jaccard=1.00

### gold-multilang-python — python / serena/python

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 19 (44246 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=1 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=test_repo/models.py#create_user_object
- Bash: rg search "create_user_object" in .; exit=0
- CodeGraph: temp-copy index (init 1278 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=1342 ms=351 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=3018 ms=362 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=3230 ms=385
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 19 files/44246 B in 109 ms (ok=17); truncated=false
- Note: gold scope excludes gitignored duplicate tree(s): ignore_this_dir_with_postfix/
- Note: Bash/CodeGraph measured on scoped temp copy of the same 19 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; python: relative imports resolve through package (__init__.py) chains; dynamic imports (__import__/importlib) are not resolved)

### gold-multilang-rust — rust / serena/rust

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (950 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/lib.rs#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1146 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=1183 ms=335 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=2773 ms=339 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2558 ms=355
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 4 files/950 B in 13 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): Cargo.lock
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)

### gold-multilang-go — go / serena/go

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 7 (1938 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=main.go#Helper
- Bash: rg search "Helper" in .; exit=0
- CodeGraph: temp-copy index (init 1121 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=533 ms=326 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=2828 ms=367 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=1 bytes=2617 ms=366
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 7 files/1938 B in 9 ms (ok=6); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 7 files (removed after run)

### gold-multilang-java — java / serena/java

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 11 (4743 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=9 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=src/main/java/test_repo/Utils.java#printHello
- Bash: rg search "printHello" in .; exit=0
- CodeGraph: temp-copy index (init 1054 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=591 ms=346 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=2016 ms=351 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2113 ms=349
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 11 files/4743 B in 15 ms (ok=11); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 11 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; xml: file-level facts only (element id/name/namespace declarations and include refid/href edges); no code relationships beyond includes; java: wildcard and static imports are heuristic (textual-candidate); package visibility is approximated by package declarations and directory layout)

### gold-multilang-c — c / serena/cpp

- Root: upstream serena fixture/C (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (105 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=b.h#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1132 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=0 bytes=3 ms=328 recall=0.00 precision=1.00 hits=0/1
- CodeGraph callers: status=ok files=0 bytes=27 ms=341 recall=0.00 precision=1.00 hits=0/1
- CodeGraph impact: status=ok files=0 bytes=27 ms=340
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/105 B in 4 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CodeGraph missed gold callers: a.c (caller files from its callers command; see bytes/status)

### gold-multilang-cpp — cpp / serena/cpp

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (169 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 2/2; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=2; exportChain origin=b.hpp#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1107 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=2/2; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=2/2; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=500 ms=315 recall=0.50 precision=1.00 hits=1/2
- CodeGraph callers: status=ok files=1 bytes=1833 ms=342 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=1864 ms=334
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 3 files/169 B in 4 ms (ok=3); truncated=false
- Note: gold scope whitelist: a.cpp, b.cpp, b.hpp
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)

### gold-multilang-csharp — csharp / serena/csharp

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 8 (5155 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=Services/ConsoleGreeter.cs#FormatGreeting
- Bash: rg search "FormatGreeting" in .; exit=0
- CodeGraph: temp-copy index (init 1104 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=0.50 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=0.50 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=2 bytes=1154 ms=346 recall=1.00 precision=0.50 hits=1/1
- CodeGraph callers: status=ok files=2 bytes=3831 ms=372 recall=1.00 precision=0.50 hits=1/1
- CodeGraph impact: status=ok files=3 bytes=3869 ms=379
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 8 files/5155 B in 12 ms (ok=5); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 8 files (removed after run)
- Note: CodeGraph extra caller files vs gold: Services/IGreeter.cs

### gold-multilang-ruby — ruby / serena/ruby

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 8 (9577 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=2; exportChain origin=lib.rb#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1134 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.20 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=2/2; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=4 bytes=2660 ms=323 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1900 ms=354 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=1925 ms=361
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 8 files/9577 B in 55 ms (ok=8); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 8 files (removed after run)

### gold-multilang-lua — lua / serena/lua

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 6 (12094 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=2 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=1 (gold recall=1.00); impact importers=2; exportChain origin=src/calculator.lua#calculator.add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1042 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=2/2
- Bash vs gold: recall=1.00 precision=0.67 hits=2/2
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=2/2 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=0.00 precision=1.00 hits=0/1; callers recall=1.00 precision=1.00 hits=2/2; importers recall=1.00 precision=0.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=1/1
- CodeGraph query: status=ok files=1 bytes=600 ms=335 recall=0.00 precision=0.00 hits=0/1
- CodeGraph callers: status=ok files=2 bytes=4825 ms=334 recall=1.00 precision=1.00 hits=2/2
- CodeGraph impact: status=ok files=3 bytes=6224 ms=331
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 6 files/12094 B in 61 ms (ok=5); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 6 files (removed after run)
- Note: CIE extra importer files vs gold: main.lua, tests/test_calculator.lua

### gold-multilang-bash — bash / serena/bash

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (5381 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=5 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=main.sh#greet_user
- Bash: rg search "greet_user" in .; exit=0
- CodeGraph: temp-copy index (init 915 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=0 bytes=3 ms=329 recall=0.00 precision=1.00 hits=0/1
- CodeGraph callers: status=ok files=0 bytes=34 ms=333 recall=0.00 precision=1.00 hits=0/1
- CodeGraph impact: status=ok files=0 bytes=34 ms=330
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 3 files/5381 B in 31 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.sh
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; bash: only literal source/. script paths are resolved; dynamic sourcing and PATH command lookup are not resolved)
- Note: CodeGraph missed gold callers: main.sh (caller files from its callers command; see bytes/status)

### gold-multilang-json — json / serena/json

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (915 source bytes); scope truncated: no
- CIE: structural keys definitions hits=6/6 exact file:line:name (actual=6); exportChain(app)=resolved coverage=complete-within-scope
- Bash: rg search "app" in .; exit=0
- CodeGraph: temp-copy index (init 913 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=6/6
- Bash vs gold: recall=0.50 precision=1.00 hits=1/2
- CodeGraph query: status=ok files=0 bytes=3 ms=330 recall=0.00 precision=1.00 hits=0/6
- CodeGraph callers: status=ok files=0 bytes=27 ms=326
- CodeGraph impact: status=ok files=0 bytes=27 ms=318
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/915 B in 3 ms (ok=2); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.json
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)
- Note: Bash baseline is one bounded rg search for "app" (a single key), not a per-key sweep of all gold structural files

### gold-multilang-yaml — yaml / serena/yaml

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (1797 source bytes); scope truncated: no
- CIE: structural keys definitions hits=10/10 exact file:line:name (actual=10); exportChain(app)=resolved coverage=complete-within-scope
- Bash: rg search "app" in .; exit=0
- CodeGraph: temp-copy index (init 952 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=10/10
- Bash vs gold: recall=0.33 precision=1.00 hits=1/3
- CodeGraph query: status=ok files=0 bytes=3 ms=331 recall=0.00 precision=1.00 hits=0/10
- CodeGraph callers: status=ok files=0 bytes=27 ms=344
- CodeGraph impact: status=ok files=0 bytes=27 ms=320
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 3 files/1797 B in 7 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.yaml
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)
- Note: Bash baseline is one bounded rg search for "app" (a single key), not a per-key sweep of all gold structural files

### gold-multilang-php — php / serena/php

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (2895 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=helper.php#helperFunction
- Bash: rg search "helperFunction" in .; exit=0
- CodeGraph: temp-copy index (init 962 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=531 ms=318 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=2861 ms=342 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2668 ms=342
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 4 files/2895 B in 12 ms (ok=4); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.php, drupal_module.module
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)

### gold-multilang-vue — vue / serena/vue

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 19 (35842 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=8 unverified=1; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/components/CalculatorButton.vue#CalculatorButton
- Bash: rg search "default" in .; exit=0
- CodeGraph: temp-copy index (init 1230 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=0.00 precision=0.00 hits=0/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=0.00 precision=1.00 hits=0/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=2 bytes=1405 ms=338 recall=0.00 precision=1.00 hits=0/1
- CodeGraph callers: status=ok files=0 bytes=78 ms=325 recall=0.00 precision=1.00 hits=0/1
- CodeGraph impact: status=ok files=0 bytes=78 ms=341
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 19 files/35842 B in 95 ms (ok=8); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): src/DiagnosticsSample.vue
- Note: Bash/CodeGraph measured on scoped temp copy of the same 19 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; tsconfig/jsconfig: only simple paths/baseUrl from the nearest applicable config are honoured; extends is not followed; json/yaml: no code relationships; only top-level keys are exposed as structural declarations; vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC)
- Note: CodeGraph missed gold callers: src/components/CalculatorInput.vue (caller files from its callers command; see bytes/status)

### gold-multilang-svelte — svelte / serena/svelte

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 20 (66936 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=4 unverified=1; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/lib/components/Header.svelte#Header
- Bash: rg search "default" in .; exit=0
- CodeGraph: temp-copy index (init 1200 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=0.00 precision=0.00 hits=0/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=0.00 precision=1.00 hits=0/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=0 bytes=3 ms=332 recall=0.00 precision=1.00 hits=0/1
- CodeGraph callers: status=ok files=0 bytes=31 ms=313 recall=0.00 precision=1.00 hits=0/1
- CodeGraph impact: status=ok files=0 bytes=31 ms=301
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 20 files/66936 B in 101 ms (ok=9); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): src/lib/diagnostics_sample.svelte
- Note: Bash/CodeGraph measured on scoped temp copy of the same 20 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; tsconfig/jsconfig: only simple paths/baseUrl from the nearest applicable config are honoured; extends is not followed; json/yaml: no code relationships; only top-level keys are exposed as structural declarations; vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC)
- Note: CodeGraph missed gold callers: src/routes/+layout.svelte (caller files from its callers command; see bytes/status)

### gold-multilang-astro — astro / serena/astro

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 12 (2610 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=2 unverified=0; importers direct=1 viaReexport=2 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=3; exportChain origin=src/components/Card.astro#Card
- Bash: rg search "default" in .; exit=0
- CodeGraph: temp-copy index (init 1152 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=0.00 precision=0.00 hits=0/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=0.00 precision=1.00 hits=0/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=0 bytes=3 ms=338 recall=0.00 precision=1.00 hits=0/1
- CodeGraph callers: status=ok files=0 bytes=31 ms=309 recall=0.00 precision=1.00 hits=0/1
- CodeGraph impact: status=ok files=0 bytes=31 ms=333
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 12 files/2610 B in 16 ms (ok=7); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 12 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; tsconfig/jsconfig: only simple paths/baseUrl from the nearest applicable config are honoured; extends is not followed; json/yaml: no code relationships; only top-level keys are exposed as structural declarations; vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC)
- Note: CodeGraph missed gold callers: src/pages/index.astro (caller files from its callers command; see bytes/status)

### gold-multilang-swift — swift / serena/swift

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (1611 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=src/utils.swift#calculateArea
- Bash: rg search "calculateArea" in .; exit=0
- CodeGraph: temp-copy index (init 1468 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=570 ms=349 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1952 ms=338 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2689 ms=343
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/1611 B in 3 ms (ok=2); truncated=false
- Note: gold scope whitelist: src/utils.swift, src/main.swift
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)

### gold-multilang-kotlin — kotlin / serena/kotlin

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (611 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=src/main/kotlin/test_repo/Utils.kt#printHello
- Bash: rg search "printHello" in .; exit=0
- CodeGraph: temp-copy index (init 1048 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=589 ms=337 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=2020 ms=344 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2117 ms=349
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 4 files/611 B in 2 ms (ok=4); truncated=false
- Note: gold scope whitelist: src/main/kotlin/test_repo/Utils.kt, src/main/kotlin/test_repo/Main.kt, src/main/kotlin/test_repo/Model.kt, src/main/kotlin/test_repo/ModelUser.kt
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)

### gold-multilang-dart — dart / serena/dart

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (5085 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=1 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=lib/helper.dart#subtract
- Bash: rg search "subtract" in .; exit=0
- CodeGraph: temp-copy index (init 1043 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=0.50 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=2 bytes=2498 ms=297 recall=1.00 precision=0.50 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=2661 ms=354 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=3763 ms=321
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/5085 B in 3 ms (ok=2); truncated=false
- Note: gold scope whitelist: lib/helper.dart, lib/main.dart
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; dart: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))

### gold-multilang-pascal — pascal / serena/pascal

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (3338 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 2/2; callers=0 coverage=partial unresolved=1 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=lib/helper.pas#GetHelperMessage
- Bash: rg search "GetHelperMessage" in .; exit=0
- CodeGraph: temp-copy index (init 1112 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=0/0
- Bash vs gold: recall=1.00 precision=0.00 hits=0/0
- CodeGraph vs gold: recall=1.00 precision=0.00 hits=0/0 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=2/2; callers recall=1.00 precision=1.00 hits=0/0; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=652 ms=323 recall=0.50 precision=1.00 hits=1/2
- CodeGraph callers: status=ok files=1 bytes=965 ms=328 recall=1.00 precision=0.00 hits=0/0
- CodeGraph impact: status=ok files=1 bytes=1302 ms=314
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/3338 B in 1 ms (ok=2); truncated=false
- Note: gold scope whitelist: lib/helper.pas, main.pas
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; pascal: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))
- Note: CodeGraph extra caller files vs gold: lib/helper.pas

### gold-multilang-scala — scala / serena/scala

- Root: upstream serena fixture/src/main/scala/com/example (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (717 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=Utils.scala#multiply
- Bash: rg search "multiply" in .; exit=0
- CodeGraph: temp-copy index (init 1079 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=597 ms=367 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1893 ms=316 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=1940 ms=336
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/717 B in 7 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)

### gold-multilang-luau — luau / serena/luau

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (859 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/module.luau#process
- Bash: rg search "process" in .; exit=0
- CodeGraph: temp-copy index (init 1011 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=0.00 hits=0/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=589 ms=427 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1949 ms=439 recall=0.00 precision=0.00 hits=0/1
- CodeGraph impact: status=ok files=1 bytes=1996 ms=365
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 3 files/859 B in 4 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CodeGraph missed gold callers: src/init.luau (caller files from its callers command; see bytes/status)
- Note: CodeGraph extra caller files vs gold: src/module.luau

### gold-multilang-r — r / serena/r

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (3387 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=R/utils.R#create_data_frame
- Bash: rg search "create_data_frame" in .; exit=0
- CodeGraph: temp-copy index (init 989 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=563 ms=385 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1921 ms=361 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=1990 ms=313
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 4 files/3387 B in 4 ms (ok=3); truncated=false
- Note: gold scope whitelist: DESCRIPTION, R/utils.R, R/models.R, examples/analysis.R
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)

### gold-multilang-solidity — solidity / serena/solidity

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 5 (7182 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=contracts/lib/SafeMath.sol#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1043 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=3 bytes=6855 ms=332 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=3343 ms=341 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=4906 ms=362
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 5 files/7182 B in 3 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): contracts/DiagnosticsSample.sol
- Note: Bash/CodeGraph measured on scoped temp copy of the same 5 files (removed after run)

### gold-multilang-nix — nix / serena/nix

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (7907 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "factorial" in .; exit=0
- CodeGraph: temp-copy index (init 1027 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=1188 ms=355 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1912 ms=325 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=1 bytes=1642 ms=405
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/7907 B in 5 ms (ok=2); truncated=false
- Note: gold scope whitelist: lib/utils.nix, default.nix
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; nix: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); binding "factorial" in lib/utils.nix traces as unresolved (export-not-found); relational evidence for it is incomplete)

### gold-multilang-vbnet — vbnet / serena/vbnet

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (1768 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=Module1.vb#Add
- Bash: rg search "Add" in .; exit=0
- CodeGraph: temp-copy index (init 1040 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=533 ms=347 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1904 ms=331 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=1 bytes=1941 ms=333
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/1768 B in 1 ms (ok=2); truncated=false
- Note: gold scope whitelist: Module1.vb, Models/Person.vb
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)

### gold-multilang-erlang — erlang / serena/erlang

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 10 (22464 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 2/2; callers=1 coverage=partial unresolved=3 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=1 (gold recall=1.00); impact importers=0; exportChain origin=src/utils.erl#capitalize
- Bash: rg search "capitalize" in .; exit=0
- CodeGraph: temp-copy index (init 1243 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=2/2; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=1/1
- CodeGraph query: status=ok files=2 bytes=1552 ms=370 recall=0.50 precision=1.00 hits=1/2
- CodeGraph callers: status=ok files=1 bytes=2863 ms=374 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2046 ms=380
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 10 files/22464 B in 3 ms (ok=9); truncated=false
- Note: gold scope excludes gitignored duplicate tree(s): ignored_dir/
- Note: gold scope excludes intentionally broken/lock fixture(s): src/diagnostics_sample.erl, include/types.hrl
- Note: Bash/CodeGraph measured on scoped temp copy of the same 10 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; erlang: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))

### gold-multilang-terraform — terraform / serena/terraform

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (5890 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "aws_region" in .; exit=0
- CodeGraph: temp-copy index (init 1218 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=0.50 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=2 bytes=1166 ms=389 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=2 bytes=1976 ms=346 recall=1.00 precision=0.50 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2023 ms=367
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 4 files/5890 B in 2 ms (ok=4); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.tf
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; terraform: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); binding "aws_region" in variables.tf traces as unresolved (export-not-found); relational evidence for it is incomplete)
- Note: CodeGraph extra caller files vs gold: variables.tf

### gold-multilang-arkts — arkts / synthetic-embedded/arkts

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 2 (117 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/helper.ets#helper
- Bash: rg search "helper" in .; exit=0
- CodeGraph: temp-copy index (init 1192 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=1614 ms=385 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=2796 ms=367 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2595 ms=405
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: synthetic embedded fixture for arkts (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 2 files/117 B in 5 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)

### gold-multilang-razor — razor / synthetic-embedded/razor

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 2 (85 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=Greeter.cshtml#Greet
- Bash: rg search "Greet" in .; exit=0
- CodeGraph: temp-copy index (init 1123 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=536 ms=373 recall=0.00 precision=1.00 hits=0/1
- CodeGraph callers: status=ok files=0 bytes=56 ms=345 recall=0.00 precision=1.00 hits=0/1
- CodeGraph impact: status=ok files=0 bytes=56 ms=398
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: synthetic embedded fixture for razor (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 2 files/85 B in 5 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CodeGraph missed gold callers: Index.cshtml (caller files from its callers command; see bytes/status)

### gold-multilang-cfml — cfml / synthetic-embedded/cfml

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 1 (155 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=Greeter.cfm#helper
- Bash: rg search "helper" in .; exit=0
- CodeGraph: temp-copy index (init 1205 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=519 ms=348 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1877 ms=372 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=1 bytes=1920 ms=375
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: synthetic embedded fixture for cfml (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 1 files/155 B in 7 ms (ok=1); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 1 files (removed after run)

### gold-multilang-cfscript — cfscript / synthetic-embedded/cfscript

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 1 (110 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "helper" in .; exit=0
- CodeGraph: temp-copy index (init 1126 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=2109 ms=370 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1879 ms=352 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=1 bytes=1920 ms=356
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: synthetic embedded fixture for cfscript (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 1 files/110 B in 10 ms (ok=1); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 1 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; cfscript: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); binding "helper" in Helper.cfs traces as unresolved (export-not-found); relational evidence for it is incomplete)

### gold-multilang-cfquery — cfquery / synthetic-embedded/cfquery

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 1 (74 source bytes); scope truncated: no
- CIE: structural keys definitions hits=1/1 exact file:line:name (actual=1); exportChain(getUsers)=unresolved coverage=partial
- Bash: rg search "getUsers" in .; exit=0
- CodeGraph: temp-copy index (init 1027 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph query: status=ok files=0 bytes=3 ms=358 recall=0.00 precision=1.00 hits=0/1
- CodeGraph callers: status=ok files=0 bytes=32 ms=362
- CodeGraph impact: status=ok files=0 bytes=32 ms=338
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: synthetic embedded fixture for cfquery (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 1 files/74 B in 18 ms (parser-failure=1); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 1 files (removed after run)
- Note: structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)
- Note: Bash baseline is one bounded rg search for "getUsers" (a single key), not a per-key sweep of all gold structural files

### gold-multilang-cobol — cobol / synthetic-embedded/cobol

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 2 (259 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "HELPER" in .; exit=0
- CodeGraph: temp-copy index (init 1287 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=1523 ms=376 recall=0.00 precision=0.00 hits=0/1
- CodeGraph callers: status=ok files=1 bytes=1869 ms=379 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2439 ms=397
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: synthetic embedded fixture for cobol (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 2 files/259 B in 52 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; cobol: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); binding "HELPER" in HELPER.cbl traces as unresolved (export-not-found); relational evidence for it is incomplete)

### gold-multilang-objc — objc / synthetic-embedded/objc

- Root: synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph); files scanned: 3 (293 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=Helper.m#greetHelper
- Bash: rg search "greetHelper" in .; exit=0
- CodeGraph: temp-copy index (init 1376 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=1/1; impact=n/a; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=558 ms=378 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1891 ms=382 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=1938 ms=370
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: synthetic embedded fixture for objc (no Serena fixture; temp root removed after run)
- Note: CIE multilang workspace 3 files/293 B in 16 ms (parser-failure=1 ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; c/cpp: macro includes, conditional compilation, overloads, and header search beyond the snapshot (includer dir, workspace root, include dirs) are partial; syntax facts for Helper.h are parser-failure; its statements may be partial; objc: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))

### real-swift-currentModule — swift / apple/swift-log

- Root: real repo swift under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 4 (127363 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 0/2; callers=2 coverage=partial unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=0.00); impact importers=0; exportChain origin=Sources/Logging/Logger.swift#currentModule
- Bash: rg search "currentModule" in .; exit=0
- CodeGraph: temp-copy index (init 1862 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=0.67 precision=1.00 hits=2/3
- Bash vs gold: recall=1.00 precision=0.75 hits=3/3
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=3/3 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=0.00 precision=0.00 hits=0/2; callers recall=0.67 precision=1.00 hits=2/3; importers recall=1.00 precision=1.00 hits=0/0; impact recall=0.67 precision=0.67 hits=2/3; tests recall=0.00 precision=1.00 hits=0/1
- CodeGraph query: status=ok files=2 bytes=1773 ms=375 recall=0.00 precision=0.00 hits=0/2
- CodeGraph callers: status=ok files=3 bytes=8861 ms=377 recall=1.00 precision=1.00 hits=3/3
- CodeGraph impact: status=ok files=4 bytes=4776 ms=381 recall=1.00 precision=0.75 hits=3/3
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 4 files/127363 B in 523 ms (ok=2 parser-failure=2); truncated=false
- Note: gold scope whitelist: Sources/Logging/Logger.swift, Sources/Logging/LogEvent.swift, Sources/Logging/LogHandler.swift, Tests/LoggingTests/LoggingTest.swift
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)
- Note: CIE missed gold impact files: Tests/LoggingTests/LoggingTest.swift
- Note: CIE extra impact files vs gold: Sources/Logging/Logger.swift
- Note: CIE missed gold definitions: Sources/Logging/Logger.swift:1384:currentModule, Sources/Logging/Logger.swift:1396:currentModule
- Note: CIE missed gold callers: Tests/LoggingTests/LoggingTest.swift
- Note: CIE missed gold test importers: Tests/LoggingTests/LoggingTest.swift
- Note: known limit: same-module swift: Logger.currentModule call sites in LogEvent/LogHandler/LoggingTest verified in source; test file imports the Logging module but there is no per-symbol import edge, so importer gold is empty. Logger.swift is a CIE parser-failure file with recovered declarations.
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; swift: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); syntax facts for Sources/Logging/Logger.swift are parser-failure; its statements may be partial; syntax facts for Tests/LoggingTests/LoggingTest.swift are parser-failure; its statements may be partial)
- Note: real repo provenance: apple/swift-log at benchmarks/.real-repos/swift commit=acdb8eccda14 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-kotlin-escapeIfNecessary — kotlin / square/kotlinpoet

- Root: real repo kotlin under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 4 (62752 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 0/1; callers=0 coverage=partial unresolved=25 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=0.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "escapeIfNecessary" in .; exit=0
- CodeGraph: temp-copy index (init 1748 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=0.00 precision=1.00 hits=0/3
- Bash vs gold: recall=1.00 precision=0.75 hits=3/3
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=3/3 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=0.00 precision=1.00 hits=0/1; callers recall=0.00 precision=1.00 hits=0/3; importers recall=1.00 precision=1.00 hits=0/0; impact recall=0.00 precision=1.00 hits=0/4; tests recall=0.00 precision=1.00 hits=0/1
- CodeGraph query: status=ok files=1 bytes=693 ms=690 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=3 bytes=4469 ms=515 recall=1.00 precision=1.00 hits=3/3
- CodeGraph impact: status=ok files=3 bytes=5437 ms=830 recall=0.75 precision=1.00 hits=3/4
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 4 files/62752 B in 123 ms (parser-failure=2 ok=2); truncated=false
- Note: gold scope whitelist: kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Util.kt, kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Import.kt, kotlinpoet/src/jvmMain/kotlin/com/squareup/kotlinpoet/TypeSpec.kt, kotlinpoet/src/jvmTest/kotlin/com/squareup/kotlinpoet/UtilTest.kt
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)
- Note: CIE missed gold impact files: kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Import.kt, kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Util.kt, kotlinpoet/src/jvmMain/kotlin/com/squareup/kotlinpoet/TypeSpec.kt, kotlinpoet/src/jvmTest/kotlin/com/squareup/kotlinpoet/UtilTest.kt
- Note: CIE missed gold definitions: kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Util.kt:308:escapeIfNecessary
- Note: CIE missed gold callers: kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Import.kt, kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Util.kt, kotlinpoet/src/jvmMain/kotlin/com/squareup/kotlinpoet/TypeSpec.kt
- Note: CIE missed gold test importers: kotlinpoet/src/jvmTest/kotlin/com/squareup/kotlinpoet/UtilTest.kt
- Note: known limit: String.escapeIfNecessary extension calls verified at Import.kt:25, Util.kt:383 (escapeSegmentsIfNecessary) and TypeSpec.kt:434; same-package calls have no import edge so importer gold is empty. Scope is whitelisted to those four files.
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; kotlin: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); syntax facts for kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Import.kt are parser-failure; its statements may be partial; syntax facts for kotlinpoet/src/jvmMain/kotlin/com/squareup/kotlinpoet/TypeSpec.kt are parser-failure; its statements may be partial; binding "escapeIfNecessary" in kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Util.kt traces as unresolved (export-not-found); relational evidence for it is incomplete)
- Note: real repo provenance: square/kotlinpoet at benchmarks/.real-repos/kotlin commit=17d9d39a4699 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-dart-encodingForContentTypeHeader — dart / dart-lang/http

- Root: real repo dart under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 3 (10759 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=2 coverage=partial unresolved=12 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=2; exportChain origin=pkgs/http/lib/src/utils.dart#encodingForContentTypeHeader
- Bash: rg search "encodingForContentTypeHeader" in .; exit=0
- CodeGraph: temp-copy index (init 1204 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=2/2
- Bash vs gold: recall=1.00 precision=0.67 hits=2/2
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=2/2 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=2/2; importers recall=1.00 precision=1.00 hits=2/2; impact recall=1.00 precision=0.67 hits=2/2; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=1130 ms=357 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=2 bytes=3163 ms=343 recall=1.00 precision=1.00 hits=2/2
- CodeGraph impact: status=ok files=3 bytes=4625 ms=339 recall=1.00 precision=0.67 hits=2/2
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 3 files/10759 B in 102 ms (ok=3); truncated=false
- Note: gold scope whitelist: pkgs/http/lib/src/utils.dart, pkgs/http/lib/src/response.dart, pkgs/http/lib/src/multipart_file.dart
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE extra impact files vs gold: pkgs/http/lib/src/utils.dart
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; dart: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))
- Note: real repo provenance: dart-lang/http at benchmarks/.real-repos/dart commit=3dff6d3baae0 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-scala-lineContents — scala / scala/scala-parser-combinators

- Root: real repo scala under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 2 (5389 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=partial unresolved=3 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=0.00); impact importers=0; exportChain origin=shared/src/main/scala/scala/util/parsing/input/OffsetPosition.scala#lineContents
- Bash: rg search "lineContents" in .; exit=0
- CodeGraph: temp-copy index (init 1174 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=0.00 hits=0/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=0.00 precision=1.00 hits=0/1; importers recall=1.00 precision=1.00 hits=0/0; impact recall=0.00 precision=0.00 hits=0/1; tests recall=0.00 precision=1.00 hits=0/1
- CodeGraph query: status=ok files=2 bytes=3566 ms=362 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1071 ms=352 recall=0.00 precision=0.00 hits=0/1
- CodeGraph impact: status=ok files=1 bytes=1500 ms=373 recall=0.00 precision=0.00 hits=0/1
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/5389 B in 19 ms (parser-failure=1 ok=1); truncated=false
- Note: gold scope whitelist: shared/src/main/scala/scala/util/parsing/input/OffsetPosition.scala, shared/src/test/scala/scala/util/parsing/input/OffsetPositionTest.scala
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold impact files: shared/src/test/scala/scala/util/parsing/input/OffsetPositionTest.scala
- Note: CIE extra impact files vs gold: shared/src/main/scala/scala/util/parsing/input/OffsetPosition.scala
- Note: CIE missed gold callers: shared/src/test/scala/scala/util/parsing/input/OffsetPositionTest.scala
- Note: CIE missed gold test importers: shared/src/test/scala/scala/util/parsing/input/OffsetPositionTest.scala
- Note: known limit: op.lineContents member calls in OffsetPositionTest verified in source (same package, no import edge). OffsetPosition.scala is a CIE parser-failure file with recovered declarations; Position.scala trait/longString callers are outside the whitelist scope.
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; scala: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); syntax facts for shared/src/main/scala/scala/util/parsing/input/OffsetPosition.scala are parser-failure; its statements may be partial)
- Note: CodeGraph missed gold callers: shared/src/test/scala/scala/util/parsing/input/OffsetPositionTest.scala (caller files from its callers command; see bytes/status)
- Note: CodeGraph extra caller files vs gold: shared/src/main/scala/scala/util/parsing/input/OffsetPosition.scala
- Note: real repo provenance: scala/scala-parser-combinators at benchmarks/.real-repos/scala commit=c76c27e9578f (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-r-pluralize — r / r-lib/cli

- Root: real repo r under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 3 (12142 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=partial unresolved=0 unverified=37; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=0.00); impact importers=0; exportChain origin=R/pluralize.R#pluralize
- Bash: rg search "pluralize" in .; exit=0
- CodeGraph: temp-copy index (init 1150 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=0.00 precision=1.00 hits=0/1; importers recall=1.00 precision=1.00 hits=0/0; impact recall=0.00 precision=0.00 hits=0/1; tests recall=0.00 precision=1.00 hits=0/1
- CodeGraph query: status=ok files=1 bytes=1680 ms=353 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=17322 ms=369 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2032 ms=358 recall=1.00 precision=0.50 hits=1/1
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 3 files/12142 B in 22 ms (ok=2); truncated=false
- Note: gold scope whitelist: DESCRIPTION, R/pluralize.R, tests/testthat/test-pluralization.R
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE missed gold impact files: tests/testthat/test-pluralization.R
- Note: CIE extra impact files vs gold: R/pluralize.R
- Note: CIE missed gold callers: tests/testthat/test-pluralization.R
- Note: CIE missed gold test importers: tests/testthat/test-pluralization.R
- Note: known limit: pluralize() calls in test-pluralization.R verified in source; the test file has no source()/library() edge to R/pluralize.R inside the whitelist, so importer gold is empty and CIE R binding depends on the DESCRIPTION package link.
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; r: WASM AST facts (verified-syntax); calls to a uniquely-declared snapshot function bind (textual candidate) only when the file loads the target function's owning workspace package (nearest-ancestor DESCRIPTION Package, respecting character.only) or has a resolved source()/import edge to the target — loading any other package is not proof, and pkg::fn binds only when pkg is the target's owning package; dynamic dispatch/constructs the grammar cannot represent may be missed (partial))
- Note: real repo provenance: r-lib/cli at benchmarks/.real-repos/r commit=de03c6ce8b34 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-erlang-path — erlang / ninenines/cowboy

- Root: real repo erlang under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 3 (65205 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 0/1; callers=2 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=2 (gold recall=1.00); impact importers=0; exportChain origin=src/cowboy_req.erl#path
- Bash: rg search "path" in .; exit=0
- CodeGraph: temp-copy index (init 1404 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=2/2
- Bash vs gold: recall=1.00 precision=0.67 hits=2/2
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=2/2 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=0.00 precision=0.00 hits=0/1; callers recall=1.00 precision=1.00 hits=2/2; importers recall=1.00 precision=1.00 hits=0/0; impact recall=1.00 precision=0.67 hits=2/2; tests recall=1.00 precision=1.00 hits=2/2
- CodeGraph query: status=ok files=1 bytes=3496 ms=346 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=2 bytes=4284 ms=349 recall=1.00 precision=1.00 hits=2/2
- CodeGraph impact: status=ok files=3 bytes=4245 ms=395 recall=1.00 precision=0.67 hits=2/2
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 3 files/65205 B in 115 ms (ok=3); truncated=false
- Note: gold scope whitelist: src/cowboy_req.erl, test/handlers/echo_h.erl, test/handlers/resp_h.erl
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE extra impact files vs gold: src/cowboy_req.erl
- Note: CIE missed gold definitions: src/cowboy_req.erl:220:path
- Note: real repo provenance: ninenines/cowboy at benchmarks/.real-repos/erlang commit=58363252df39 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-terraform-create_bucket — terraform / terraform-aws-modules/terraform-aws-s3-bucket

- Root: real repo terraform under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 2 (91955 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=partial unresolved=1 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "create_bucket" in .; exit=0
- CodeGraph: temp-copy index (init 1269 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=0.50 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=0.00 precision=1.00 hits=0/1; importers recall=1.00 precision=1.00 hits=0/0; impact recall=0.00 precision=1.00 hits=0/1; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=2 bytes=1747 ms=341 recall=1.00 precision=0.50 hits=1/1
- CodeGraph callers: status=ok files=2 bytes=24239 ms=375 recall=1.00 precision=0.50 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=88829 ms=406 recall=1.00 precision=0.50 hits=1/1
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/91955 B in 196 ms (ok=2); truncated=false
- Note: gold scope whitelist: variables.tf, main.tf
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold impact files: main.tf
- Note: CIE missed gold callers: main.tf
- Note: known limit: var.create_bucket traversal verified at main.tf:26 (root module); terraform has no import/test relationship for variables, so importer/test gold are empty.
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; terraform: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); binding "create_bucket" in variables.tf traces as unresolved (export-not-found); relational evidence for it is incomplete)
- Note: CodeGraph extra caller files vs gold: variables.tf
- Note: real repo provenance: terraform-aws-modules/terraform-aws-s3-bucket at benchmarks/.real-repos/terraform commit=65413ddedcd5 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-solidity-add — solidity / Uniswap/v2-core

- Root: real repo solidity under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 3 (13786 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=7 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=contracts/libraries/SafeMath.sol#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1134 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=0.50 precision=1.00 hits=1/2
- Bash vs gold: recall=1.00 precision=0.67 hits=2/2
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=2/2 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=0.50 precision=1.00 hits=1/2; importers recall=1.00 precision=1.00 hits=1/1; impact recall=0.50 precision=0.50 hits=1/2; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=3 bytes=6353 ms=340 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=2 bytes=4369 ms=363 recall=1.00 precision=1.00 hits=2/2
- CodeGraph impact: status=ok files=3 bytes=7260 ms=373 recall=1.00 precision=0.67 hits=2/2
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 3 files/13786 B in 23 ms (ok=3); truncated=false
- Note: gold scope whitelist: contracts/libraries/SafeMath.sol, contracts/UniswapV2ERC20.sol, contracts/UniswapV2Pair.sol
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE missed gold impact files: contracts/UniswapV2Pair.sol
- Note: CIE extra impact files vs gold: contracts/libraries/SafeMath.sol
- Note: CIE missed gold callers: contracts/UniswapV2Pair.sol
- Note: known limit: SafeMath.add via `using SafeMath for uint` verified in UniswapV2ERC20.sol (totalSupply.add/balanceOf.add) and UniswapV2Pair.sol (rootK.mul(5).add). Only UniswapV2ERC20.sol directly imports SafeMath.sol (line 4); UniswapV2Pair.sol has no direct SafeMath import in source, so it is caller-only gold.
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; solidity: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial))
- Note: real repo provenance: Uniswap/v2-core at benchmarks/.real-repos/solidity commit=6a9e7c978606 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-nix-buildPackage — nix / nix-community/naersk

- Root: real repo nix under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 3 (3816 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=partial unresolved=4 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "buildPackage" in .; exit=0
- CodeGraph: temp-copy index (init 1110 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=0.00 precision=1.00 hits=0/2
- Bash vs gold: recall=1.00 precision=0.67 hits=2/2
- CodeGraph vs gold: recall=0.00 precision=0.00 hits=0/2 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=0.00 precision=1.00 hits=0/2; importers recall=1.00 precision=1.00 hits=0/0; impact recall=0.00 precision=1.00 hits=0/2; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=5397 ms=334 recall=1.00 precision=0.50 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=1231 ms=367 recall=0.00 precision=0.00 hits=0/2
- CodeGraph impact: status=ok files=1 bytes=1887 ms=385 recall=0.00 precision=0.00 hits=0/2
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 3 files/3816 B in 17 ms (ok=3); truncated=false
- Note: gold scope whitelist: default.nix, examples/hello-world/flake.nix, readme.nix
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE missed gold impact files: examples/hello-world/flake.nix, readme.nix
- Note: CIE missed gold callers: examples/hello-world/flake.nix, readme.nix
- Note: known limit: naersk(.').buildPackage attribute accesses verified at examples/hello-world/flake.nix:22 and readme.nix:10; CIE nix cross-file attribute access is a known relationship gap, so caller recall may be <1 and is recorded, not hidden.
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; nix: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); binding "buildPackage" in default.nix traces as unresolved (export-not-found); relational evidence for it is incomplete)
- Note: CodeGraph missed gold callers: examples/hello-world/flake.nix, readme.nix (caller files from its callers command; see bytes/status)
- Note: CodeGraph extra caller files vs gold: default.nix
- Note: real repo provenance: nix-community/naersk at benchmarks/.real-repos/nix commit=16019d3366f6 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-objc-null — objc / jspahrsummers/libextobjc

- Root: real repo objc under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 4 (5381 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 0/1; callers=0 coverage=partial unresolved=2 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=0.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "null" in .; exit=0
- CodeGraph: temp-copy index (init 1232 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=0.00 precision=0.00 hits=0/1; callers recall=0.00 precision=1.00 hits=0/1; importers recall=1.00 precision=1.00 hits=0/0; impact recall=0.00 precision=1.00 hits=0/1; tests recall=0.00 precision=1.00 hits=0/1
- CodeGraph query: status=ok files=2 bytes=1775 ms=344 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=3927 ms=343 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=3468 ms=370 recall=1.00 precision=0.50 hits=1/1
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 4 files/5381 B in 11 ms (parser-failure=2 ok=2); truncated=false
- Note: gold scope whitelist: extobjc/EXTNil.m, extobjc/EXTNil.h, Tests/EXTNilTest.m, Tests/EXTNilTest.h
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)
- Note: CIE missed gold impact files: Tests/EXTNilTest.m
- Note: CIE missed gold definitions: extobjc/EXTNil.m:23:null
- Note: CIE missed gold callers: Tests/EXTNilTest.m
- Note: CIE missed gold test importers: Tests/EXTNilTest.m
- Note: known limit: [EXTNil null] sends verified at EXTNilTest.m:16/37/48. The import edge is header-mediated (EXTNilTest.m -> EXTNilTest.h -> EXTNil.h), not a direct .m -> EXTNil.m import, so importer gold is empty. CIE objc fact name for this method may differ from the source selector `null`.
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; c/cpp: macro includes, conditional compilation, overloads, and header search beyond the snapshot (includer dir, workspace root, include dirs) are partial; syntax facts for Tests/EXTNilTest.h are parser-failure; its statements may be partial; objc: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial); syntax facts for extobjc/EXTNil.h are parser-failure; its statements may be partial; binding "null" in extobjc/EXTNil.m traces as unresolved (export-not-found); relational evidence for it is incomplete)
- Note: real repo provenance: jspahrsummers/libextobjc at benchmarks/.real-repos/objc commit=bdec77056a38 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-luau-concat — luau / Roblox/luau

- Root: real repo luau under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 1 (44890 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=1 (gold recall=1.00); impact importers=0; exportChain origin=tests/conformance/basic.luau#concat
- Bash: rg search "concat" in .; exit=0
- CodeGraph: temp-copy index (init 1247 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact recall=1.00 precision=1.00 hits=1/1; tests recall=1.00 precision=1.00 hits=1/1
- CodeGraph query: status=ok files=1 bytes=565 ms=339 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=26457 ms=362 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=1 bytes=3559 ms=389 recall=1.00 precision=1.00 hits=1/1
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 1 files/44890 B in 146 ms (ok=1); truncated=false
- Note: gold scope whitelist: tests/conformance/basic.luau
- Note: Bash/CodeGraph measured on scoped temp copy of the same 1 files (removed after run)
- Note: real repo provenance: Roblox/luau at benchmarks/.real-repos/luau commit=658989e5a686 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-cobol-average-salary — cobol / openmainframeproject/cobol-programming-course

- Root: real repo cobol under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 2 (3420 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=COBOL Programming Course #4 - Testing/Labs/cbl/DEPTPAY.CBL#AVERAGE-SALARY
- Bash: rg search "AVERAGE-SALARY" in .; exit=0
- CodeGraph: temp-copy index (init 1162 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=1.00 precision=1.00 hits=1/1; callers recall=1.00 precision=1.00 hits=1/1; importers recall=1.00 precision=1.00 hits=0/0; impact recall=1.00 precision=1.00 hits=1/1; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=589 ms=342 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=1 bytes=2136 ms=334 recall=1.00 precision=1.00 hits=1/1
- CodeGraph impact: status=ok files=1 bytes=3968 ms=352 recall=1.00 precision=1.00 hits=1/1
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/3420 B in 10 ms (ok=2); truncated=false
- Note: gold scope whitelist: COBOL Programming Course #4 - Testing/Labs/cbl/DEPTPAY.CBL, COBOL Programming Course #4 - Testing/Labs/cbl/EMPPAY.CBL
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: real repo provenance: openmainframeproject/cobol-programming-course at benchmarks/.real-repos/cobol commit=780b1c9624e0 (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### real-razor-child — razor / dotnet/blazor-samples

- Root: real repo razor under /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place); files scanned: 2 (760 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 0/1; callers=0 coverage=partial unresolved=0 unverified=1; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=unresolved
- Bash: rg search "Child" in .; exit=0
- CodeGraph: temp-copy index (init 1065 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=0.50 hits=1/1 (caller files from the callers command)
- CIE per-relation vs gold: definitions recall=0.00 precision=1.00 hits=0/1; callers recall=0.00 precision=1.00 hits=0/1; importers recall=1.00 precision=1.00 hits=0/0; impact recall=0.00 precision=1.00 hits=0/1; tests recall=1.00 precision=1.00 hits=0/0
- CodeGraph query: status=ok files=1 bytes=600 ms=336 recall=1.00 precision=1.00 hits=1/1
- CodeGraph callers: status=ok files=2 bytes=2163 ms=344 recall=1.00 precision=0.50 hits=1/1
- CodeGraph impact: status=ok files=2 bytes=2275 ms=333 recall=1.00 precision=0.50 hits=1/1
- CodeGraph importers: status=not-available files=0 bytes=0 ms=0 (codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only)
- Note: CIE multilang workspace 2 files/760 B in 106 ms (ok=2); truncated=false
- Note: gold scope whitelist: 8.0/BlazorSample_WebAssembly/Shared/Child.razor, 8.0/BlazorSample_WebAssembly/Pages/ParentChild.razor
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CIE missed gold impact files: 8.0/BlazorSample_WebAssembly/Pages/ParentChild.razor
- Note: CIE missed gold definitions: 8.0/BlazorSample_WebAssembly/Shared/Child.razor:1:Child
- Note: CIE missed gold callers: 8.0/BlazorSample_WebAssembly/Pages/ParentChild.razor
- Note: known limit: Blazor component usage <Child> verified at ParentChild.razor:7; the component is defined by the Child.razor file stem (line 1) with @code properties only, so CIE razor facts emit no file-stem declaration for it today — definition recall <1 is an expected recorded gap, not weakened gold.
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; razor: @code/@functions/@{} blocks delegate to the C# grammar and <script> blocks to TS/JS (partial); markup expressions, tag helpers, and @identifier references beyond @expr() calls are not evaluated; binding "Child" in 8.0/BlazorSample_WebAssembly/Shared/Child.razor traces as unresolved (export-not-found); relational evidence for it is incomplete)
- Note: CodeGraph extra caller files vs gold: 8.0/BlazorSample_WebAssembly/Shared/Child.razor
- Note: real repo provenance: dotnet/blazor-samples at benchmarks/.real-repos/razor commit=f87aba2acfdc (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)
- Note: CodeGraph importers: codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only; importer gold is CIE-only evidence

### fallback-synthetic-js-ts — typescript / embedded-fallback

- Root: self-contained temp fixture (embedded in compare.ts); files scanned: 22 (2133 source bytes); scope truncated: no
- CIE: queryCallers(stringify) caller files=3; test importers=1 (gold 1, recall=1.00)
- Bash: rg search "stringify" in .; exit=0
- CodeGraph: temp-copy index (init 1257 ms); query:ok, callers:ok, impact:ok, importers:not-available; importers not-available (no CLI command)
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Bash vs gold: recall=1.00 precision=0.43 hits=3/3
- Note: temp fixture at /tmp/gpvmTGoQ/gaEJi4Bb/cie-compare-fallback-KXQldm (removed after run)

## Real-repo parity matrix (T22)

Real repos are read-only copies under `benchmarks/.real-repos` (gitignored, never staged/committed, never indexed in place; CodeGraph runs only on scoped temp copies). CodeGraph importers are not-available on every row (the CLI has no importers command, checked against `codegraph --help`); importer gold is CIE-only evidence. Tests are likewise CIE-only (no CodeGraph tests command is probed).

| Case | Lang/Repo | Commit | CIE def/caller/importer/impact/test recall | CodeGraph def/caller/impact recall · importers | CG status · bytes · ms | CIE bytes · ms | Bash bytes · ms |
|---|---|---|---|---|---|---|---|
| real-swift-currentModule | swift / apple/swift-log | acdb8eccda14 | 0.00/0.67/1.00/0.67/0.00 | ok 0.00/ok 1.00/ok 1.00 · not-available | ok · 15410 B · 1.1s | 251 B · 15ms | 1945 B · 207ms |
| real-kotlin-escapeIfNecessary | kotlin / square/kotlinpoet | 17d9d39a4699 | 0.00/0.00/1.00/0.00/0.00 | ok 1.00/ok 1.00/ok 0.75 · not-available | ok · 10599 B · 2.0s | 92 B · 5ms | 1434 B · 271ms |
| real-dart-encodingForContentTypeHeader | dart / dart-lang/http | 3dff6d3baae0 | 1.00/1.00/1.00/1.00/1.00 | ok 1.00/ok 1.00/ok 1.00 · not-available | ok · 8918 B · 1.0s | 319 B · 3ms | 316 B · 266ms |
| real-scala-lineContents | scala / scala/scala-parser-combinators | c76c27e9578f | 1.00/0.00/1.00/0.00/0.00 | ok 1.00/ok 0.00/ok 0.00 · not-available | ok · 6137 B · 1.1s | 88 B · 2ms | 1047 B · 214ms |
| real-r-pluralize | r / r-lib/cli | de03c6ce8b34 | 1.00/0.00/1.00/0.00/0.00 | ok 1.00/ok 1.00/ok 1.00 · not-available | ok · 21034 B · 1.1s | 32 B · 3ms | 5404 B · 192ms |
| real-erlang-path | erlang / ninenines/cowboy | 58363252df39 | 0.00/1.00/1.00/1.00/1.00 | ok 1.00/ok 1.00/ok 1.00 · not-available | ok · 12025 B · 1.1s | 412 B · 17ms | 6323 B · 205ms |
| real-terraform-create_bucket | terraform / terraform-aws-modules/terraform-aws-s3-bucket | 65413ddedcd5 | 1.00/0.00/1.00/0.00/1.00 | ok 1.00/ok 1.00/ok 1.00 · not-available | ok · 114815 B · 1.1s | 33 B · 12ms | 4513 B · 190ms |
| real-solidity-add | solidity / Uniswap/v2-core | 6a9e7c978606 | 1.00/0.50/1.00/0.50/1.00 | ok 1.00/ok 1.00/ok 1.00 · not-available | ok · 17982 B · 1.1s | 277 B · 2ms | 6147 B · 201ms |
| real-nix-buildPackage | nix / nix-community/naersk | 16019d3366f6 | 1.00/0.00/1.00/0.00/1.00 | ok 1.00/ok 0.00/ok 0.00 · not-available | ok · 8515 B · 1.1s | 32 B · 1ms | 219 B · 206ms |
| real-objc-null | objc / jspahrsummers/libextobjc | bdec77056a38 | 0.00/0.00/1.00/0.00/0.00 | ok 1.00/ok 1.00/ok 1.00 · not-available | ok · 9170 B · 1.1s | 30 B · 1ms | 385 B · 221ms |
| real-luau-concat | luau / Roblox/luau | 658989e5a686 | 1.00/1.00/1.00/1.00/1.00 | ok 1.00/ok 1.00/ok 1.00 · not-available | ok · 30581 B · 1.1s | 3273 B · 17ms | 10571 B · 255ms |
| real-cobol-average-salary | cobol / openmainframeproject/cobol-programming-course | 780b1c9624e0 | 1.00/1.00/1.00/1.00/1.00 | ok 1.00/ok 1.00/ok 1.00 · not-available | ok · 6693 B · 1.0s | 174 B · 3ms | 186 B · 228ms |
| real-razor-child | razor / dotnet/blazor-samples | f87aba2acfdc | 0.00/0.00/1.00/0.00/1.00 | ok 1.00/ok 1.00/ok 1.00 · not-available | ok · 5038 B · 1.0s | 61 B · 1ms | 480 B · 173ms |

Real-repo gold cases: 13. Gaps (recorded, never silent):
  - cfml (cfml (clone failed: private/unavailable)): CFML real-repo clone failed (private/unavailable) and no network fetch is allowed in this harness; the existing synthetic embedded cfml gold case remains the CFML coverage. Recorded as a gap, not a silent skip.
  - vbnet (dotnet/vblang): dotnet/vblang as copied contains only spec/proposal markdown (0 .vb source files in the tree), so no source-derived VB.NET definition/call gold can be built from this repo without fabricating code; the existing Serena-fixture vbnet gold case remains the VB.NET coverage.

## Summary

- Cases: 85 (55 with exact gold)
- CodeGraph parity attempts: 49/55 gold cases attempted on temp copies (available=true; skips carry an exact recorded reason, never a silent pass).
- CodeGraph vs CIE caller recall on gold: gold-multilang-python: CG recall=1.00 vs CIE recall=1.00; gold-multilang-rust: CG recall=1.00 vs CIE recall=1.00; gold-multilang-go: CG recall=1.00 vs CIE recall=1.00; gold-multilang-java: CG recall=1.00 vs CIE recall=1.00; gold-multilang-c: CG recall=0.00 vs CIE recall=1.00; gold-multilang-cpp: CG recall=1.00 vs CIE recall=1.00; gold-multilang-csharp: CG recall=1.00 vs CIE recall=1.00; gold-multilang-ruby: CG recall=1.00 vs CIE recall=1.00; gold-multilang-lua: CG recall=1.00 vs CIE recall=1.00; gold-multilang-bash: CG recall=0.00 vs CIE recall=1.00; gold-multilang-php: CG recall=1.00 vs CIE recall=1.00; gold-multilang-vue: CG recall=0.00 vs CIE recall=1.00; gold-multilang-svelte: CG recall=0.00 vs CIE recall=1.00; gold-multilang-astro: CG recall=0.00 vs CIE recall=1.00; gold-multilang-swift: CG recall=1.00 vs CIE recall=1.00; gold-multilang-kotlin: CG recall=1.00 vs CIE recall=1.00; gold-multilang-dart: CG recall=1.00 vs CIE recall=1.00; gold-multilang-pascal: CG recall=1.00 vs CIE recall=1.00; gold-multilang-scala: CG recall=1.00 vs CIE recall=1.00; gold-multilang-luau: CG recall=0.00 vs CIE recall=1.00; gold-multilang-r: CG recall=1.00 vs CIE recall=1.00; gold-multilang-solidity: CG recall=1.00 vs CIE recall=1.00; gold-multilang-nix: CG recall=1.00 vs CIE recall=1.00; gold-multilang-vbnet: CG recall=1.00 vs CIE recall=1.00; gold-multilang-erlang: CG recall=1.00 vs CIE recall=1.00; gold-multilang-terraform: CG recall=1.00 vs CIE recall=1.00; gold-multilang-arkts: CG recall=1.00 vs CIE recall=1.00; gold-multilang-razor: CG recall=0.00 vs CIE recall=1.00; gold-multilang-cfml: CG recall=1.00 vs CIE recall=1.00; gold-multilang-cfscript: CG recall=1.00 vs CIE recall=1.00; gold-multilang-cobol: CG recall=1.00 vs CIE recall=1.00; gold-multilang-objc: CG recall=1.00 vs CIE recall=1.00; real-swift-currentModule: CG recall=1.00 vs CIE recall=0.67; real-kotlin-escapeIfNecessary: CG recall=1.00 vs CIE recall=0.00; real-dart-encodingForContentTypeHeader: CG recall=1.00 vs CIE recall=1.00; real-scala-lineContents: CG recall=0.00 vs CIE recall=0.00; real-r-pluralize: CG recall=1.00 vs CIE recall=0.00; real-erlang-path: CG recall=1.00 vs CIE recall=1.00; real-terraform-create_bucket: CG recall=1.00 vs CIE recall=0.00; real-solidity-add: CG recall=1.00 vs CIE recall=0.50; real-nix-buildPackage: CG recall=0.00 vs CIE recall=0.00; real-objc-null: CG recall=1.00 vs CIE recall=0.00; real-luau-concat: CG recall=1.00 vs CIE recall=1.00; real-cobol-average-salary: CG recall=1.00 vs CIE recall=1.00; real-razor-child: CG recall=1.00 vs CIE recall=0.00.
- CIE delivered fewer output bytes than Bash in 78 case(s); Bash fewer in 7 case(s).
- Attempts/calls per answer: CIE 1 query (plus a separately timed cold snapshot/build), Bash 1 search command, CodeGraph 3 commands after a separately timed temp-copy init. These are call counts, not measured model turns.
- Defects/limitations surfaced:
  - multilang-bash: parser-failure on 1 file(s)
  - multilang-erlang: parser-failure on 1 file(s)
  - multilang-pascal: parser-failure on 1 file(s)
  - multilang-terraform: parser-failure on 1 file(s)
  - multilang-vue: parser-failure on 1 file(s)
  - multilang-yaml: parser-failure on 1 file(s)
  - real-erlang-path: CIE missed gold definitions: src/cowboy_req.erl:220:path
  - real-hono-class: CIE found declarations of Hono but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)
  - real-kotlin-escapeIfNecessary: CIE gold recall 0.00 (missed: kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Import.kt, kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Util.kt, kotlinpoet/src/jvmMain/kotlin/com/squareup/kotlinpoet/TypeSpec.kt)
  - real-kotlin-escapeIfNecessary: CIE missed gold callers: kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Import.kt, kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Util.kt, kotlinpoet/src/jvmMain/kotlin/com/squareup/kotlinpoet/TypeSpec.kt
  - real-kotlin-escapeIfNecessary: CIE missed gold definitions: kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Util.kt:308:escapeIfNecessary
  - real-kotlin-escapeIfNecessary: CIE missed gold impact files: kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Import.kt, kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet/Util.kt, kotlinpoet/src/jvmMain/kotlin/com/squareup/kotlinpoet/TypeSpec.kt, kotlinpoet/src/jvmTest/kotlin/com/squareup/kotlinpoet/UtilTest.kt
  - real-kotlin-escapeIfNecessary: CIE missed gold test importers: kotlinpoet/src/jvmTest/kotlin/com/squareup/kotlinpoet/UtilTest.kt
  - real-nix-buildPackage: CIE gold recall 0.00 (missed: examples/hello-world/flake.nix, readme.nix)
  - real-nix-buildPackage: CIE missed gold callers: examples/hello-world/flake.nix, readme.nix
  - real-nix-buildPackage: CIE missed gold impact files: examples/hello-world/flake.nix, readme.nix
  - real-objc-null: CIE gold recall 0.00 (missed: Tests/EXTNilTest.m)
  - real-objc-null: CIE missed gold callers: Tests/EXTNilTest.m
  - real-objc-null: CIE missed gold definitions: extobjc/EXTNil.m:23:null
  - real-objc-null: CIE missed gold impact files: Tests/EXTNilTest.m
  - real-objc-null: CIE missed gold test importers: Tests/EXTNilTest.m
  - real-r-pluralize: CIE gold recall 0.00 (missed: tests/testthat/test-pluralization.R)
  - real-r-pluralize: CIE missed gold callers: tests/testthat/test-pluralization.R
  - real-r-pluralize: CIE missed gold impact files: tests/testthat/test-pluralization.R
  - real-r-pluralize: CIE missed gold test importers: tests/testthat/test-pluralization.R
  - real-razor-child: CIE gold recall 0.00 (missed: 8.0/BlazorSample_WebAssembly/Pages/ParentChild.razor)
  - real-razor-child: CIE missed gold callers: 8.0/BlazorSample_WebAssembly/Pages/ParentChild.razor
  - real-razor-child: CIE missed gold definitions: 8.0/BlazorSample_WebAssembly/Shared/Child.razor:1:Child
  - real-razor-child: CIE missed gold impact files: 8.0/BlazorSample_WebAssembly/Pages/ParentChild.razor
  - real-scala-lineContents: CIE gold recall 0.00 (missed: shared/src/test/scala/scala/util/parsing/input/OffsetPositionTest.scala)
  - real-scala-lineContents: CIE missed gold callers: shared/src/test/scala/scala/util/parsing/input/OffsetPositionTest.scala
  - real-scala-lineContents: CIE missed gold impact files: shared/src/test/scala/scala/util/parsing/input/OffsetPositionTest.scala
  - real-scala-lineContents: CIE missed gold test importers: shared/src/test/scala/scala/util/parsing/input/OffsetPositionTest.scala
  - real-solidity-add: CIE gold recall 0.50 (missed: contracts/UniswapV2Pair.sol)
  - real-solidity-add: CIE missed gold callers: contracts/UniswapV2Pair.sol
  - real-solidity-add: CIE missed gold impact files: contracts/UniswapV2Pair.sol
  - real-swift-currentModule: CIE gold recall 0.67 (missed: Tests/LoggingTests/LoggingTest.swift)
  - real-swift-currentModule: CIE missed gold callers: Tests/LoggingTests/LoggingTest.swift
  - real-swift-currentModule: CIE missed gold definitions: Sources/Logging/Logger.swift:1384:currentModule, Sources/Logging/Logger.swift:1396:currentModule
  - real-swift-currentModule: CIE missed gold impact files: Tests/LoggingTests/LoggingTest.swift
  - real-swift-currentModule: CIE missed gold test importers: Tests/LoggingTests/LoggingTest.swift
  - real-terraform-create_bucket: CIE gold recall 0.00 (missed: main.tf)
  - real-terraform-create_bucket: CIE missed gold callers: main.tf
  - real-terraform-create_bucket: CIE missed gold impact files: main.tf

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
- WASM runtime (measured this run): loaded grammars=arkts, cfml, cfquery, cfscript, cobol, dart, erlang, kotlin, luau, nix, objc, pascal, r, scala, solidity, swift, terraform, vbnet; RSS=4166056 KiB; scopes: /tmp/gpvmTGoQ/gaEJi4Bb/cie-compare-gold-fixture-hlMidw: parses=1 cacheHits=0 parseMs=9 entries=1; /tmp/gpvmTGoQ/gaEJi4Bb/cie-compare-gold-fixture-8GkYSH: parses=1 cacheHits=0 parseMs=15 entries=1; /tmp/gpvmTGoQ/gaEJi4Bb/cie-compare-gold-fixture-7P7OWR: parses=2 cacheHits=0 parseMs=51 entries=2; /tmp/gpvmTGoQ/gaEJi4Bb/cie-compare-gold-fixture-OPpK8M: parses=2 cacheHits=0 parseMs=13 entries=2; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/swift: parses=4 cacheHits=0 parseMs=508 entries=4; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/kotlin: parses=4 cacheHits=0 parseMs=102 entries=4; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/dart: parses=3 cacheHits=0 parseMs=17 entries=3; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/scala: parses=2 cacheHits=0 parseMs=15 entries=2; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/r: parses=2 cacheHits=0 parseMs=16 entries=2; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/erlang: parses=3 cacheHits=0 parseMs=106 entries=3; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/terraform: parses=2 cacheHits=0 parseMs=190 entries=2; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/solidity: parses=3 cacheHits=0 parseMs=21 entries=3; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/nix: parses=3 cacheHits=0 parseMs=8 entries=3; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/objc: parses=2 cacheHits=0 parseMs=7 entries=2; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/luau: parses=1 cacheHits=0 parseMs=111 entries=1; /home/sv-home/dev/projects/pi-code-intelligence/benchmarks/.real-repos/cobol: parses=2 cacheHits=0 parseMs=6 entries=2. Grammars lazy-load once per process and parse results are cached per worktree scope (max scopes=16, oldest-first eviction).
- WASM cold-start (measured once before per-case warm timers, never billed inside a case ms): cold-start=731ms; preload=731ms; init=27ms; grammarLoad=130ms.

Machine-readable twin: `benchmarks/cie/cie-offline-compare.json` (same run).
