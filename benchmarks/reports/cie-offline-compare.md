# CIE vs Bash-equivalent vs CodeGraph — offline comparison

Generated 2026-12-21T18:34:27.426Z by `node benchmarks/cie/compare.ts` on Node v22.23.3.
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
| gold-vitest-stringify-callers | typescript / vitest | 2713 | partial · 238ms · 861 (~216) | ok · 7.1s · 23892 (~5973) | skipped | 1.00 |
| gold-nest-execution-context | typescript / nest | 2657 | partial · 870ms · 1432 (~358) | ok · 7.6s · 18133 (~4534) | skipped | 1.00 |
| gold-nest-helpers-impact | typescript / nest | 2657 | partial-or-complete · 38ms · 574 (~144) | ok · 6.3s · 6302 (~1576) | skipped | 1.00 |
| gold-vitest-start-flow | typescript / vitest | 2713 | partial · 65ms · 297 (~75) | ok · 4.8s · 9252 (~2313) | skipped | 1.00 |
| gold-fastify-request-flow | javascript / fastify | 311 | partial · 23ms · 396 (~99) | ok · 1.9s · 2580 (~645) | skipped | 1.00 |
| gold-hono-middleware-reexports | typescript / hono | 472 | partial · 1ms · 140 (~35) | ok · 2.4s · 703 (~176) | skipped | 1.00 |
| real-hono-class | javascript / hono | 472 | partial · 84ms · 196 (~49) | ok · 2.4s · 101010 (~25253) | skipped | — |
| real-express-createApplication | javascript / express | 144 | partial · 22ms · 25538 (~6385) | ok · 737ms · 164 (~41) | ok · 965ms · 152696 B | — |
| multilang-python | python / serena/python | 18 | ok · 192ms · 1252 (~313) | ok · 157ms · 3101 (~776) | skipped | — |
| multilang-rust | rust / serena/rust | 3 | ok · 8ms · 36 (~9) | ok · 147ms · 205 (~52) | skipped | — |
| multilang-go | go / serena/go | 6 | ok · 11ms · 66 (~17) | ok · 149ms · 182 (~46) | skipped | — |
| multilang-java | java / serena/java | 10 | ok · 17ms · 119 (~30) | ok · 161ms · 687 (~172) | skipped | — |
| multilang-cpp | cpp / serena/cpp | 6 | ok · 8ms · 69 (~18) | ok · 250ms · 675 (~169) | skipped | — |
| multilang-csharp | csharp / serena/csharp | 5 | ok · 18ms · 96 (~24) | ok · 159ms · 230 (~58) | skipped | — |
| multilang-ruby | ruby / serena/ruby | 7 | ok · 56ms · 446 (~112) | ok · 152ms · 578 (~145) | skipped | — |
| multilang-lua | lua / serena/lua | 5 | ok · 63ms · 120 (~30) | ok · 1.1s · 5057 (~1265) | skipped | — |
| multilang-bash | bash / serena/bash | 4 | ok · 18ms · 75 (~19) | ok · 156ms · 307 (~77) | skipped | — |
| multilang-json | json / serena/json | 3 | ok · 8ms · 22 (~6) | ok · 147ms · 75 (~19) | skipped | — |
| multilang-yaml | yaml / serena/yaml | 4 | ok · 13ms · 22 (~6) | ok · 153ms · 62 (~16) | skipped | — |
| multilang-typescript | typescript / serena/typescript | 7 | ok · 56ms · 65 (~17) | ok · 152ms · 84 (~21) | skipped | — |
| gold-multilang-python | python / serena/python | 19 | partial · 13ms · 150 (~38) | ok · 174ms · 366 (~92) | ok · 950ms · 7590 B | 1.00 |
| gold-multilang-rust | rust / serena/rust | 4 | complete-within-scope · 1ms · 42 (~11) | ok · 149ms · 154 (~39) | ok · 907ms · 6514 B | 0.00 |
| gold-multilang-go | go / serena/go | 7 | complete-within-scope · 10ms · 89 (~23) | ok · 149ms · 169 (~43) | ok · 947ms · 5978 B | 1.00 |
| gold-multilang-java | java / serena/java | 11 | partial · 4ms · 121 (~31) | ok · 140ms · 143 (~36) | ok · 932ms · 4720 B | 1.00 |
| gold-multilang-c | c / serena/cpp | 2 | complete-within-scope · 2ms · 53 (~14) | ok · 166ms · 62 (~16) | ok · 932ms · 57 B | 1.00 |
| gold-multilang-cpp | cpp / serena/cpp | 3 | complete-within-scope · 1ms · 90 (~23) | ok · 147ms · 100 (~25) | ok · 939ms · 4197 B | 1.00 |
| gold-multilang-csharp | csharp / serena/csharp | 8 | complete-within-scope · 3ms · 121 (~31) | ok · 148ms · 230 (~58) | ok · 898ms · 8854 B | 1.00 |
| gold-multilang-ruby | ruby / serena/ruby | 8 | complete-within-scope · 4ms · 101 (~26) | ok · 157ms · 568 (~142) | ok · 973ms · 6485 B | 1.00 |
| gold-multilang-lua | lua / serena/lua | 6 | complete-within-scope · 4ms · 306 (~77) | ok · 152ms · 459 (~115) | ok · 948ms · 11649 B | 1.00 |
| gold-multilang-bash | bash / serena/bash | 3 | partial · 5ms · 64 (~16) | ok · 156ms · 85 (~22) | ok · 875ms · 71 B | 1.00 |
| gold-multilang-json | json / serena/json | 2 | complete-within-scope · 0ms · 152 (~38) | ok · 166ms · 75 (~19) | ok · 927ms · 57 B | 1.00 |
| gold-multilang-yaml | yaml / serena/yaml | 3 | complete-within-scope · 0ms · 264 (~66) | ok · 162ms · 62 (~16) | ok · 885ms · 57 B | 1.00 |
| fallback-synthetic-js-ts | typescript / embedded-fallback | 19 | complete-within-scope · 0ms · 191 (~48) | ok · 147ms · 687 (~172) | ok · 955ms · 26786 B | 1.00 |

## Case details

### gold-vitest-stringify-callers — typescript / vitest

- Root: pinned-cache (read-only snapshot); files scanned: 2713 (8325421 source bytes); scope truncated: no
- CIE: queryCallers(stringify) direct+via=7 importers; coverage=partial; unresolvedTotal=6339
- Bash: rg search "stringify" in packages; exit=0
- CodeGraph: bounded budget: vitest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)
- CIE vs gold: recall=1.00 precision=1.00 hits=7/7
- Bash vs gold: recall=1.00 precision=0.10 hits=7/7
- Note: CIE snapshot 2713 files/8325421 B in 603 ms; truncated=false

### gold-nest-execution-context — typescript / nest

- Root: pinned-cache (read-only snapshot); files scanned: 2657 (9841667 source bytes); scope truncated: no
- CIE: queryCallers+queryImporters(typeOnly=include) callers=11 directImporters=8 viaReexportImporters=6; coverage=partial
- Bash: rg search "ExecutionContextHost" in packages; exit=0
- CodeGraph: bounded budget: nest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)
- CIE vs gold: recall=1.00 precision=1.00 hits=11/11
- Bash vs gold: recall=1.00 precision=0.30 hits=11/11
- Note: CIE snapshot 2657 files/9841667 B in 511 ms; truncated=false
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

- Root: pinned-cache (read-only snapshot); files scanned: 2713 (8325421 source bytes); scope truncated: no
- CIE: declaration lookup hits=5/5 exact file:line:name; statement coverage=partial
- Bash: rg search "startVitest|prepareVitest|createVitest|resolveConfig|deepMerge" in packages; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=4/4
- Note: CIE snapshot 2713 files/8325421 B in 544 ms; truncated=false

### gold-fastify-request-flow — javascript / fastify

- Root: pinned-cache (read-only snapshot); files scanned: 311 (2394545 source bytes); scope truncated: no
- CIE: declaration lookup hits=9/9 exact file:line:name; statement coverage=partial
- Bash: rg search "routeHandler|runPreParsing|handleRequest|preValidationCallback|validationCompleted|preHandlerCallback|Reply\\.prototype\\.send" in lib; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Note: CIE snapshot 311 files/2394545 B in 136 ms; truncated=false

### gold-hono-middleware-reexports — typescript / hono

- Root: pinned-cache (read-only snapshot); files scanned: 472 (3476518 source bytes); scope truncated: no
- CIE: re-export statements resolved over src/middleware; coverage=partial
- Bash: rg search "export\\s+\\{" in src/middleware; exit=0
- CodeGraph: bounded budget: temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies
- CIE vs gold: recall=1.00 precision=1.00 hits=6/6
- Bash vs gold: recall=1.00 precision=0.86 hits=6/6
- Note: CIE snapshot 472 files/3476518 B in 100 ms; truncated=false

### real-hono-class — javascript / hono

- Root: pinned-cache (read-only snapshot; CodeGraph on temp copy when run); files scanned: 472 (3476518 source bytes); scope truncated: no
- CIE: declarations=5 verifiedCallers=0 unverified=61; coverage=partial
- Bash: rg search "Hono" in src; exit=0
- CodeGraph: bounded budget: large-cache temp-copy indexing skipped in this harness run
- Note: CIE snapshot 472 files/3476518 B in 105 ms; truncated=false
- Note: no full gold for this repo: sets compare CIE vs Bash agreement (Jaccard), not recall
- Note: CIE found declarations of Hono but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)
- Note: CIE-declaration files vs Bash match files Jaccard=0.03 (CIE 5 files, Bash 134 files)

### real-express-createApplication — javascript / express

- Root: pinned-cache (read-only snapshot; CodeGraph on temp copy when run); files scanned: 144 (567630 source bytes); scope truncated: no
- CIE: declarations=1 verifiedCallers=678 unverified=0; coverage=partial
- Bash: rg search "createApplication" in lib; exit=0
- CodeGraph: temp-copy index (init 2793 ms); query:ok, callers:ok, impact:ok
- Note: CIE snapshot 144 files/567630 B in 59 ms; truncated=false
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

### gold-multilang-python — python / serena/python

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 19 (44246 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=1 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=test_repo/models.py#create_user_object
- Bash: rg search "create_user_object" in .; exit=0
- CodeGraph: temp-copy index (init 1170 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 19 files/44246 B in 116 ms (ok=17); truncated=false
- Note: gold scope excludes gitignored duplicate tree(s): ignore_this_dir_with_postfix/
- Note: Bash/CodeGraph measured on scoped temp copy of the same 19 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; python: relative imports resolve through package (__init__.py) chains; dynamic imports (__import__/importlib) are not resolved)

### gold-multilang-rust — rust / serena/rust

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 4 (950 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=0 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=src/lib.rs#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1038 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=0.00 precision=1.00 hits=0/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 4 files/950 B in 9 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): Cargo.lock
- Note: Bash/CodeGraph measured on scoped temp copy of the same 4 files (removed after run)
- Note: CIE missed gold callers: src/main.rs
- Note: known limit: CIE callers miss calls nested inside macro invocations (println!(... add() ...)): syntax-multilang does not extract calls from macro arguments; importers/definitions are measured separately

### gold-multilang-go — go / serena/go

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 7 (1938 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=main.go#Helper
- Bash: rg search "Helper" in .; exit=0
- CodeGraph: temp-copy index (init 1023 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 7 files/1938 B in 19 ms (ok=6); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 7 files (removed after run)

### gold-multilang-java — java / serena/java

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 11 (4743 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=9 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=src/main/java/test_repo/Utils.java#printHello
- Bash: rg search "printHello" in .; exit=0
- CodeGraph: temp-copy index (init 977 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 11 files/4743 B in 40 ms (ok=10); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 11 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; java: wildcard and static imports are heuristic (textual-candidate); package visibility is approximated by package declarations and directory layout)

### gold-multilang-c — c / serena/cpp

- Root: upstream serena fixture/C (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (105 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=b.h#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1243 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.50 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 2 files/105 B in 5 ms (ok=2); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: CodeGraph missed gold callers: a.c (caller files from its callers command; see bytes/status)

### gold-multilang-cpp — cpp / serena/cpp

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (169 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 2/2; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=2; exportChain origin=b.hpp#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 972 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 3 files/169 B in 3 ms (ok=3); truncated=false
- Note: gold scope whitelist: a.cpp, b.cpp, b.hpp
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)

### gold-multilang-csharp — csharp / serena/csharp

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 8 (5155 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=1 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=1; exportChain origin=Services/ConsoleGreeter.cs#FormatGreeting
- Bash: rg search "FormatGreeting" in .; exit=0
- CodeGraph: temp-copy index (init 1009 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.33 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=0.50 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 8 files/5155 B in 12 ms (ok=5); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 8 files (removed after run)
- Note: CodeGraph extra caller files vs gold: Services/IGreeter.cs

### gold-multilang-ruby — ruby / serena/ruby

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 8 (9577 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=2 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=2; exportChain origin=lib.rb#add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1023 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=0.20 hits=1/1
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=1/1 (caller files from the callers command)
- Note: CIE multilang workspace 8 files/9577 B in 36 ms (ok=8); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 8 files (removed after run)

### gold-multilang-lua — lua / serena/lua

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 6 (12094 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=2 coverage=complete-within-scope unresolved=0 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=0.00); impact importers=0; exportChain origin=src/calculator.lua#calculator.add
- Bash: rg search "add" in .; exit=0
- CodeGraph: temp-copy index (init 1017 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=2/2
- Bash vs gold: recall=1.00 precision=0.67 hits=2/2
- CodeGraph vs gold: recall=1.00 precision=1.00 hits=2/2 (caller files from the callers command)
- Note: CIE multilang workspace 6 files/12094 B in 71 ms (ok=5); truncated=false
- Note: Bash/CodeGraph measured on scoped temp copy of the same 6 files (removed after run)
- Note: CIE missed gold test importers: tests/test_calculator.lua
- Note: known limit: CIE queryTests does not surface Lua require-based test importers for member exports (calculator.add); the test file is still a gold caller

### gold-multilang-bash — bash / serena/bash

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (5381 source bytes); scope truncated: no
- CIE: queryCallers/importers/tests/impact on multilang resolver: definitions 1/1; callers=1 coverage=partial unresolved=5 unverified=0; importers direct=0 viaReexport=0 (gold recall=1.00); tests=0 (gold recall=1.00); impact importers=0; exportChain origin=main.sh#greet_user
- Bash: rg search "greet_user" in .; exit=0
- CodeGraph: temp-copy index (init 823 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=1/1
- Bash vs gold: recall=1.00 precision=1.00 hits=1/1
- CodeGraph vs gold: recall=0.00 precision=1.00 hits=0/1 (caller files from the callers command)
- Note: CIE multilang workspace 3 files/5381 B in 16 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.sh
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: CIE callers coverage=partial (limits: dynamic import() specifiers are not resolved in this slice; bash: only literal source/. script paths are resolved; dynamic sourcing and PATH command lookup are not resolved)
- Note: CodeGraph missed gold callers: main.sh (caller files from its callers command; see bytes/status)

### gold-multilang-json — json / serena/json

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 2 (915 source bytes); scope truncated: no
- CIE: structural keys definitions hits=6/6 exact file:line:name (actual=6); exportChain(app)=resolved coverage=complete-within-scope
- Bash: rg search "app" in .; exit=0
- CodeGraph: temp-copy index (init 817 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=6/6
- Bash vs gold: recall=0.50 precision=1.00 hits=1/2
- Note: CIE multilang workspace 2 files/915 B in 7 ms (ok=2); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.json
- Note: Bash/CodeGraph measured on scoped temp copy of the same 2 files (removed after run)
- Note: structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)
- Note: Bash baseline is one bounded rg search for "app" (a single key), not a per-key sweep of all gold structural files

### gold-multilang-yaml — yaml / serena/yaml

- Root: upstream serena fixture (read-only CIE; scoped temp copy for Bash/CodeGraph); files scanned: 3 (1797 source bytes); scope truncated: no
- CIE: structural keys definitions hits=10/10 exact file:line:name (actual=10); exportChain(app)=resolved coverage=complete-within-scope
- Bash: rg search "app" in .; exit=0
- CodeGraph: temp-copy index (init 925 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=10/10
- Bash vs gold: recall=0.33 precision=1.00 hits=1/3
- Note: CIE multilang workspace 3 files/1797 B in 14 ms (ok=3); truncated=false
- Note: gold scope excludes intentionally broken/lock fixture(s): diagnostics_sample.yaml
- Note: Bash/CodeGraph measured on scoped temp copy of the same 3 files (removed after run)
- Note: structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)
- Note: Bash baseline is one bounded rg search for "app" (a single key), not a per-key sweep of all gold structural files

### fallback-synthetic-js-ts — typescript / embedded-fallback

- Root: self-contained temp fixture (embedded in compare.ts); files scanned: 19 (1891 source bytes); scope truncated: no
- CIE: queryCallers(stringify) caller files=3; test importers=1 (gold 1, recall=1.00)
- Bash: rg search "stringify" in .; exit=0
- CodeGraph: temp-copy index (init 1159 ms); query:ok, callers:ok, impact:ok
- CIE vs gold: recall=1.00 precision=1.00 hits=3/3
- Bash vs gold: recall=1.00 precision=0.43 hits=3/3
- Note: temp fixture at /tmp/gphkbGdT/gaBdeZyl/cie-compare-fallback-RAlOYl (removed after run)

## Summary

- Cases: 33 (19 with exact gold)
- CIE delivered fewer output bytes than Bash in 30 case(s); Bash fewer in 3 case(s).
- Attempts/calls per answer: CIE 1 query (plus a separately timed cold snapshot/build), Bash 1 search command, CodeGraph 3 commands after a separately timed temp-copy init. These are call counts, not measured model turns.
- Defects/limitations surfaced:
  - gold-multilang-lua: CIE missed gold test importers: tests/test_calculator.lua
  - gold-multilang-rust: CIE gold recall 0.00 (missed: src/main.rs)
  - gold-multilang-rust: CIE missed gold callers: src/main.rs
  - multilang-bash: parser-failure on 1 file(s)
  - multilang-yaml: parser-failure on 1 file(s)
  - real-hono-class: CIE found declarations of Hono but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)

## Caveats

- n=1 per measurement: latencies are descriptive, not statistical; re-run for variance.
- CIE cold snapshot/build cost is amortizable by a background indexer (not measured here); warm query ms is the marginal cost.
- Bash rows measure one bounded search command, not a full multi-turn agent exploration (which historically needs grep+read+classify loops).
- CIE bytes are rendered minimal-evidence lines; Bash/CodeGraph bytes are raw stdout. The contrast measures delivered evidence volume per question (the S2 question), not rendering-equivalent output.
- CodeGraph was not indexed on large caches in place; temp-copy/skip reasons are recorded per case.
- Real-repo rows without gold measure CIE-vs-Bash agreement and absolute bytes/latency, not correctness recall.
- Per-language gold rows (gold-multilang-*) measure exact definition/caller/importer/test files on bounded Serena scopes; JSON/YAML rows are structural top-level keys (relationships are fallback-only in CIE).
- Languages CodeGraph supports beyond CIE's 15 grammars (~42 extractors mapped in T23) are not probed by this harness; absence of a row is not parity evidence.

Machine-readable twin: `benchmarks/cie/cie-offline-compare.json` (same run).
