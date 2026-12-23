# buildContext offline baseline (context-engine slice 0, frozen)

- Generated: 2026-12-23T10:27:54.806Z
- Node: v22.23.3 · Platform: linux/x64 · Package commit: 4f48aec221d2
- Arm: lib-only `buildContext` facade (`createContextEngine`) fed by a deterministic offline lexical provider (benchmark-only, `benchmarks/context/provider.ts`). No network, no model, no CIE index, no production wiring. Knowledge/project/static sources are absent and report `unavailable`; they are not measured.
- Cases: n=38 (gold-bearing=33, abstention=5). Corpora: Stage-A retrieval gold (pinned + held-out, `retrieval-repo`), CIE embedded gold (arkts/razor/cfml/cfscript/cfquery/cobol/objc), polyglot fixture (`multilingual-repo`: TypeScript + JSON + Markdown es/pt/ja).
- Measured languages: arkts, cfml, cfquery, cfscript, cobol, json, markdown, objc, razor, typescript.
- Tokens are bytes/4 estimates of the delivered evidence JSON, not billed cost. Latency is wall-clock on the generating machine and is not comparable across machines. Utilization is a delivered∩goldUsed proxy, not an observed agent trace (see Limitations).

## Headline (aggregate is reported only alongside the strata below)

| n | gold queries | P micro | R micro | F1 micro | P macro | R macro | F1 macro | utilization (proxy) | abstained | mean est. tokens | duplicated | stale |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| 38 | 33 | 0.146 | 0.714 | 0.243 | 0.274 | 0.788 | 0.379 | 0.711 | 5/5 | 970.5 | 0 | 0 |

## Stratified metrics (§9)

### By language

| language | n | gold queries | P (micro) | R (micro) | F1 (micro) | P (macro) | R (macro) | F1 (macro) | utilization (proxy) | abstained | mean delivered | mean est. tokens | latency p50 ms | latency p95 ms | duplicated | stale |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| arkts | 1 | 1 | 0.333 | 1.000 | 0.500 | 0.333 | 1.000 | 0.500 | 1.000 | 0/0 | 3.00 | 347.0 | 0.7 | 0.7 | 0 | 0 |
| cfml | 1 | 1 | 0.500 | 1.000 | 0.667 | 0.500 | 1.000 | 0.667 | 1.000 | 0/0 | 2.00 | 239.0 | 0.4 | 0.4 | 0 | 0 |
| cfquery | 1 | 1 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 0/0 | 1.00 | 127.0 | 0.5 | 0.5 | 0 | 0 |
| cfscript | 1 | 1 | 0.500 | 1.000 | 0.667 | 0.500 | 1.000 | 0.667 | 1.000 | 0/0 | 2.00 | 232.0 | 1.3 | 1.3 | 0 | 0 |
| cobol | 1 | 1 | 0.500 | 1.000 | 0.667 | 0.500 | 1.000 | 0.667 | 1.000 | 0/0 | 2.00 | 218.0 | 0.5 | 0.5 | 0 | 0 |
| json | 1 | 1 | 0.333 | 1.000 | 0.500 | 0.333 | 1.000 | 0.500 | 1.000 | 0/0 | 3.00 | 383.0 | 0.6 | 0.6 | 0 | 0 |
| markdown | 1 | 1 | 0.125 | 1.000 | 0.222 | 0.125 | 1.000 | 0.222 | 1.000 | 0/0 | 8.00 | 1082.0 | 0.8 | 0.8 | 0 | 0 |
| objc | 1 | 1 | 0.333 | 1.000 | 0.500 | 0.333 | 1.000 | 0.500 | 1.000 | 0/0 | 3.00 | 343.0 | 0.5 | 0.5 | 0 | 0 |
| razor | 1 | 1 | 0.500 | 1.000 | 0.667 | 0.500 | 1.000 | 0.667 | 1.000 | 0/0 | 2.00 | 229.0 | 0.4 | 0.4 | 0 | 0 |
| typescript | 29 | 24 | 0.126 | 0.660 | 0.212 | 0.205 | 0.708 | 0.297 | 0.621 | 5/5 | 9.00 | 1161.3 | 2.3 | 12.2 | 0 | 0 |

### By language family

| family | n | gold queries | P (micro) | R (micro) | F1 (micro) | P (macro) | R (macro) | F1 (macro) | utilization (proxy) | abstained | mean delivered | mean est. tokens | latency p50 ms | latency p95 ms | duplicated | stale |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| config-markup-infra | 3 | 3 | 0.500 | 1.000 | 0.667 | 0.611 | 1.000 | 0.722 | 1.000 | 0/0 | 2.00 | 249.7 | 0.5 | 0.6 | 0 | 0 |
| docs | 1 | 1 | 0.125 | 1.000 | 0.222 | 0.125 | 1.000 | 0.222 | 1.000 | 0/0 | 8.00 | 1082.0 | 0.8 | 0.8 | 0 | 0 |
| dotnet | 1 | 1 | 0.500 | 1.000 | 0.667 | 0.500 | 1.000 | 0.667 | 1.000 | 0/0 | 2.00 | 229.0 | 0.4 | 0.4 | 0 | 0 |
| js-ts-web | 30 | 25 | 0.129 | 0.667 | 0.216 | 0.211 | 0.720 | 0.305 | 0.633 | 5/5 | 8.80 | 1134.2 | 2.0 | 12.2 | 0 | 0 |
| scripting | 1 | 1 | 0.500 | 1.000 | 0.667 | 0.500 | 1.000 | 0.667 | 1.000 | 0/0 | 2.00 | 232.0 | 1.3 | 1.3 | 0 | 0 |
| systems | 2 | 2 | 0.400 | 1.000 | 0.571 | 0.417 | 1.000 | 0.583 | 1.000 | 0/0 | 2.50 | 280.5 | 0.5 | 0.5 | 0 | 0 |

### By grammar tier

| tier | n | gold queries | P (micro) | R (micro) | F1 (micro) | P (macro) | R (macro) | F1 (macro) | utilization (proxy) | abstained | mean delivered | mean est. tokens | latency p50 ms | latency p95 ms | duplicated | stale |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| delegated-ast | 1 | 1 | 0.500 | 1.000 | 0.667 | 0.500 | 1.000 | 0.667 | 1.000 | 0/0 | 2.00 | 229.0 | 0.4 | 0.4 | 0 | 0 |
| textual-partial | 1 | 1 | 0.125 | 1.000 | 0.222 | 0.125 | 1.000 | 0.222 | 1.000 | 0/0 | 8.00 | 1082.0 | 0.8 | 0.8 | 0 | 0 |
| verified-syntax | 36 | 31 | 0.144 | 0.704 | 0.240 | 0.272 | 0.774 | 0.375 | 0.694 | 5/5 | 7.69 | 988.0 | 1.6 | 12.2 | 0 | 0 |

### By corpus

| corpus | n | gold queries | P (micro) | R (micro) | F1 (micro) | P (macro) | R (macro) | F1 (macro) | utilization (proxy) | abstained | mean delivered | mean est. tokens | latency p50 ms | latency p95 ms | duplicated | stale |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| cie-embedded | 7 | 7 | 0.467 | 1.000 | 0.636 | 0.524 | 1.000 | 0.667 | 1.000 | 0/0 | 2.14 | 247.9 | 0.5 | 1.3 | 0 | 0 |
| polyglot-fixture | 6 | 5 | 0.192 | 1.000 | 0.323 | 0.310 | 1.000 | 0.444 | 0.833 | 1/1 | 4.33 | 580.7 | 0.8 | 1.4 | 0 | 0 |
| retrieval-heldout | 5 | 4 | 0.136 | 0.750 | 0.231 | 0.227 | 0.688 | 0.332 | 0.600 | 1/1 | 8.80 | 1128.8 | 2.0 | 3.8 | 0 | 0 |
| retrieval-pinned | 20 | 17 | 0.119 | 0.611 | 0.199 | 0.172 | 0.662 | 0.252 | 0.600 | 3/3 | 10.10 | 1300.8 | 3.2 | 12.2 | 0 | 0 |

## Per-case results

| corpus | case | language | tier | delivered | gold | precision | recall | F1 | abstention | est. tokens | latency ms | duplicated | stale |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| retrieval-pinned | q01-locate-refresh-session | typescript | verified-syntax | 15 | 1 | 0.000 | 0.000 | 0.000 | not-applicable | 1953 | 38.8 | 0 | 0 |
| retrieval-pinned | q02-locate-production-vs-test | typescript | verified-syntax | 12 | 1 | 0.083 | 1.000 | 0.154 | not-applicable | 1555 | 5.4 | 0 | 0 |
| retrieval-pinned | q03-locate-deprecated | typescript | verified-syntax | 4 | 1 | 0.250 | 1.000 | 0.400 | not-applicable | 545 | 1.6 | 0 | 0 |
| retrieval-pinned | q04-literal-protocol | typescript | verified-syntax | 3 | 2 | 0.667 | 1.000 | 0.800 | not-applicable | 378 | 2.7 | 0 | 0 |
| retrieval-pinned | q05-literal-route | typescript | verified-syntax | 15 | 2 | 0.133 | 1.000 | 0.235 | not-applicable | 1901 | 3.9 | 0 | 0 |
| retrieval-pinned | q06-literal-header | typescript | verified-syntax | 15 | 1 | 0.067 | 1.000 | 0.125 | not-applicable | 1927 | 4.3 | 0 | 0 |
| retrieval-pinned | q07-string-dispatch | typescript | verified-syntax | 15 | 2 | 0.067 | 0.500 | 0.118 | not-applicable | 1888 | 9.6 | 0 | 0 |
| retrieval-pinned | q08-flow-natural-language | typescript | verified-syntax | 19 | 5 | 0.000 | 0.000 | 0.000 | not-applicable | 2428 | 12.2 | 0 | 0 |
| retrieval-pinned | q09-impact-callers-refresh | typescript | verified-syntax | 19 | 4 | 0.158 | 0.750 | 0.261 | not-applicable | 2495 | 6.4 | 0 | 0 |
| retrieval-pinned | q10-impact-rename-rotate | typescript | verified-syntax | 18 | 2 | 0.167 | 1.000 | 0.286 | not-applicable | 2242 | 5.1 | 0 | 0 |
| retrieval-pinned | q11-code2test-validate | typescript | verified-syntax | 7 | 2 | 0.286 | 1.000 | 0.444 | not-applicable | 906 | 2.3 | 0 | 0 |
| retrieval-pinned | q12-code2test-handler | typescript | verified-syntax | 11 | 2 | 0.000 | 0.000 | 0.000 | not-applicable | 1424 | 5.5 | 0 | 0 |
| retrieval-pinned | q13-ambiguous-symbol | typescript | verified-syntax | 5 | 2 | 0.400 | 1.000 | 0.571 | not-applicable | 645 | 1.0 | 0 | 0 |
| retrieval-pinned | q14-config-key | typescript | verified-syntax | 9 | 4 | 0.556 | 1.000 | 0.714 | not-applicable | 1121 | 1.3 | 0 | 0 |
| retrieval-pinned | q15-stack-trace | typescript | verified-syntax | 15 | 2 | 0.000 | 0.000 | 0.000 | not-applicable | 1966 | 7.1 | 0 | 0 |
| retrieval-pinned | q16-natural-language | typescript | verified-syntax | 10 | 2 | 0.000 | 0.000 | 0.000 | not-applicable | 1301 | 1.9 | 0 | 0 |
| retrieval-pinned | q17-locate-dispatch | typescript | verified-syntax | 10 | 1 | 0.100 | 1.000 | 0.182 | not-applicable | 1338 | 1.1 | 0 | 0 |
| retrieval-pinned | q18-no-gold-refund | typescript | verified-syntax | 0 | 0 | 0.000 | 0.000 | 0.000 | correct | 1 | 1.4 | 0 | 0 |
| retrieval-pinned | q19-no-gold-kafka | typescript | verified-syntax | 0 | 0 | 0.000 | 0.000 | 0.000 | correct | 1 | 2.6 | 0 | 0 |
| retrieval-pinned | q20-no-gold-saml | typescript | verified-syntax | 0 | 0 | 0.000 | 0.000 | 0.000 | correct | 1 | 3.2 | 0 | 0 |
| retrieval-heldout | h01-qualified-method | typescript | verified-syntax | 8 | 2 | 0.250 | 1.000 | 0.400 | not-applicable | 982 | 2.0 | 0 | 0 |
| retrieval-heldout | h02-identifier-in-question | typescript | verified-syntax | 15 | 1 | 0.000 | 0.000 | 0.000 | not-applicable | 1912 | 3.8 | 0 | 0 |
| retrieval-heldout | h03-literal-audit-tag | typescript | verified-syntax | 2 | 1 | 0.500 | 1.000 | 0.667 | not-applicable | 254 | 0.5 | 0 | 0 |
| retrieval-heldout | h04-caller-question-aliased | typescript | verified-syntax | 19 | 4 | 0.158 | 0.750 | 0.261 | not-applicable | 2495 | 1.4 | 0 | 0 |
| retrieval-heldout | h05-no-gold-oauth | typescript | verified-syntax | 0 | 0 | 0.000 | 0.000 | 0.000 | correct | 1 | 2.0 | 0 | 0 |
| cie-embedded | gold-multilang-arkts | arkts | verified-syntax | 3 | 1 | 0.333 | 1.000 | 0.500 | not-applicable | 347 | 0.7 | 0 | 0 |
| cie-embedded | gold-multilang-razor | razor | delegated-ast | 2 | 1 | 0.500 | 1.000 | 0.667 | not-applicable | 229 | 0.4 | 0 | 0 |
| cie-embedded | gold-multilang-cfml | cfml | verified-syntax | 2 | 1 | 0.500 | 1.000 | 0.667 | not-applicable | 239 | 0.4 | 0 | 0 |
| cie-embedded | gold-multilang-cfscript | cfscript | verified-syntax | 2 | 1 | 0.500 | 1.000 | 0.667 | not-applicable | 232 | 1.3 | 0 | 0 |
| cie-embedded | gold-multilang-cfquery | cfquery | verified-syntax | 1 | 1 | 1.000 | 1.000 | 1.000 | not-applicable | 127 | 0.5 | 0 | 0 |
| cie-embedded | gold-multilang-cobol | cobol | verified-syntax | 2 | 1 | 0.500 | 1.000 | 0.667 | not-applicable | 218 | 0.5 | 0 | 0 |
| cie-embedded | gold-multilang-objc | objc | verified-syntax | 3 | 1 | 0.333 | 1.000 | 0.500 | not-applicable | 343 | 0.5 | 0 | 0 |
| polyglot-fixture | poly-locate-refresh | typescript | verified-syntax | 11 | 1 | 0.091 | 1.000 | 0.167 | not-applicable | 1478 | 0.9 | 0 | 0 |
| polyglot-fixture | poly-locate-require | typescript | verified-syntax | 2 | 1 | 0.500 | 1.000 | 0.667 | not-applicable | 272 | 0.8 | 0 | 0 |
| polyglot-fixture | poly-config-retrybudget | json | verified-syntax | 3 | 1 | 0.333 | 1.000 | 0.500 | not-applicable | 383 | 0.6 | 0 | 0 |
| polyglot-fixture | poly-docs-refresh-es | markdown | textual-partial | 8 | 1 | 0.125 | 1.000 | 0.222 | not-applicable | 1082 | 0.8 | 0 | 0 |
| polyglot-fixture | poly-docs-settings-path | typescript | verified-syntax | 2 | 1 | 0.500 | 1.000 | 0.667 | not-applicable | 268 | 1.4 | 0 | 0 |
| polyglot-fixture | poly-no-gold-checkout | typescript | verified-syntax | 0 | 0 | 0.000 | 0.000 | 0.000 | correct | 1 | 1.1 | 0 | 0 |

## Unmeasured strata (no claim made)

These strata have no committed corpus in this arm, or cannot be observed offline. `unmeasured` is a statement about evidence, not a result.

| stratum | reason |
| --- | --- |
| ceiling / saturation split | needs a baseline arm saturated-task analysis; not computable from one offline arm |
| cold/warm CIE index | the slice-0 provider is a lexical scan with no index; index strata belong to a CIE-backed arm |
| language:astro | CIE gold case gold-multilang-astro needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:bash | CIE gold case gold-multilang-bash needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:c | CIE gold case gold-multilang-c needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:cpp | CIE gold case gold-multilang-cpp needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:csharp | CIE gold case gold-multilang-csharp needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:dart | CIE gold case gold-multilang-dart needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:erlang | CIE gold case gold-multilang-erlang needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:go | CIE gold case gold-multilang-go needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:java | CIE gold case gold-multilang-java needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:kotlin | CIE gold case gold-multilang-kotlin needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:liquid | no committed in-repo gold corpus for this language in the slice-0 arm (CIE Serena / gitignored real-repo fixtures are not committed); reported unmeasured, not as a win |
| language:lua | CIE gold case gold-multilang-lua needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:luau | CIE gold case gold-multilang-luau needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:nix | CIE gold case gold-multilang-nix needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:pascal | CIE gold case gold-multilang-pascal needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:php | CIE gold case gold-multilang-php needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:properties | no committed in-repo gold corpus for this language in the slice-0 arm (CIE Serena / gitignored real-repo fixtures are not committed); reported unmeasured, not as a win |
| language:python | CIE gold case gold-multilang-python needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:r | CIE gold case gold-multilang-r needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:ruby | CIE gold case gold-multilang-ruby needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:rust | CIE gold case gold-multilang-rust needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:scala | CIE gold case gold-multilang-scala needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:solidity | CIE gold case gold-multilang-solidity needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:svelte | CIE gold case gold-multilang-svelte needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:swift | CIE gold case gold-multilang-swift needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:terraform | CIE gold case gold-multilang-terraform needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:twig | no committed in-repo gold corpus for this language in the slice-0 arm (CIE Serena / gitignored real-repo fixtures are not committed); reported unmeasured, not as a win |
| language:vbnet | CIE gold case gold-multilang-vbnet needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:vue | CIE gold case gold-multilang-vue needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| language:xml | no committed in-repo gold corpus for this language in the slice-0 arm (CIE Serena / gitignored real-repo fixtures are not committed); reported unmeasured, not as a win |
| language:yaml | CIE gold case gold-multilang-yaml needs the external Serena fixture, which is not committed in this repo; no slice-0 case was invented for it |
| large repos (>=1k files) | no committed >=1k-file gold corpus driven offline in slice 0 |
| real-repo-matrix (benchmarks/.real-repos) | gitignored, uncommitted clones cannot freeze a baseline; excluded from measured strata |
| role profiles | slice 0 runs the default planner profile only; per-role strata are unmeasured |
| task outcome / adoption / billed cost | no live agent or model runs offline; §9 outcome and cost metrics need an agent arm |
| utilization (observed agent use) | offline proxy is delivered∩goldUsed; actually-used traces need a live agent |

## Limitations — no claims beyond this evidence

- This baseline measures the lib-only facade composed with a lexical text provider. It does **not** measure production CIE/search quality, any live agent outcome, adoption, or billed cost: those are unmeasured above.
- The lexical provider emits `inferred` text-match evidence for every language. Tier labels describe the corpus language's CIE grammar tier; they do not upgrade lexical hits to verified syntax.
- Precision/recall are range-overlap scores against gold definitions/ranges for locate-style queries (plus the Stage-A gold ranges). Impact/flow gold relations beyond ranges are not scored here.
- Latency is single-machine wall-clock for an in-memory scan; cold/warm index behaviour is unmeasured.
- Utilization here is delivered∩goldUsed (goldUse proxy). Explored-vs-utilized with a real agent is unmeasured.
- Frozen numbers: re-running `node benchmarks/context/run.ts` on the same commit reproduces every precision/recall/F1/abstention/token figure exactly (the provider is deterministic); latency may differ. A change in the figures below requires a new baseline, not an edit in place.
