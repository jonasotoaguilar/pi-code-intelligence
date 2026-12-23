# Multilang fact persistence — per-language cold/warm evidence (slice 4, T4)

- Generated: 2026-12-23T18:21:09.631Z
- Harness: `node benchmarks/cie/multilang-persistence.ts` (embedded fixtures, temp dirs under the OS temp dir, deterministic; exit 0 only when every row is `ok`).
- Environment: Node v22.23.3, linux/x64, one process, n=1 per case (descriptive, not statistical).
- Durable pin: `tests/unit/providers/code-intelligence-multilang-persist.test.ts`; counting/polyglot unit tests: `tests/unit/benchmarks/cie/multilang-persistence.test.ts`.
- Store: the existing content-addressed `blob_facts` store, keyed by content hash + parser + parser version + kind `multilang:<grammar>:<tier>`.

## Observed results

| Case | File(s) | Tier(s) | Cold found | Cold loaderCalls | Cold backendInits | Cold parses | Warm found | Warm loaderCalls | Warm backendInits | Warm parses | ok |
|---|---|---|---|---:|---:|---:|---|---:|---:|---:|---|
| greet.py | `greet.py` | verified-syntax | greet_py=found | 1 | 1 | 1 | greet_py=found | 0 | 0 | 0 | yes |
| Comp.vue | `Comp.vue` | delegated-ast | greetVue=found | 1 | 1 | 1 | greetVue=found | 0 | 0 | 0 | yes |
| data.xml | `data.xml` | textual-partial | greetXml=found | 0 | 0 | 0 | greetXml=found | 0 | 0 | 0 | yes |
| polyglot | `greet.py`, `Comp.vue`, `data.xml` | verified-syntax, delegated-ast, textual-partial | greet_py=found, greetVue=found, greetXml=found | 1 | 1 | 2 | greet_py=found, greetVue=found, greetXml=found | 0 | 0 | 0 | yes |

Cold parses once per AST-backed file and stores the fact; warm builds (new manager/provider — a new session — over the same store) serve the stored fact with zero injected loader calls, zero backend inits, and zero parses. The `polyglot` row is one workspace containing verified-syntax (`greet.py`), delegated-ast (`Comp.vue`), and textual-partial (`data.xml`) files together, cold then warm across sessions (managers/providers).

## Counting scope (read before citing warm zeros)

- Each phase injects a FRESH counting loader as the provider's `loadMultilangBackend`; it wraps `loadDefaultMultilangBackend` lazily — construction pre-loads nothing. `loaderCalls` counts every invocation of the injected loader, `backendInits` counts each non-null backend returned/wrapped, and `parses` counts wrapper `parse()` calls on real sources (`ensureLanguageCalls`/`patternCalls` are counted separately and are also zero when warm — see the JSON rows).
- Parser/loader scope, honestly: `loadDefaultMultilangBackend` memoizes `@ast-grep/napi` import + grammar registration process-wide, so cold cases after the first in this process count injected calls/inits returned to the provider, not a fresh napi initialization. The default backend's internal `ensureLanguage` probe (`parse(grammar, "")`) is an internal probe, counted as an `ensureLanguageCall`, not a wrapper parse. A warm all-zero row therefore proves: that warm build never invoked the injected loader, obtained no backend through it, and ran no wrapper parses in that build. It makes no claim about other processes or about memoized module state from earlier cold runs in the same process.
- `data.xml` (textual-partial) uses a custom file-level extractor that never uses the AST backend by design, so its cold loader/parses counts are honestly 0; it is still stored and served warm. In the polyglot workspace the AST-backed tiers drive the loader.
- Fixtures are embedded and minimal, so counts are per-fixture evidence (one parse per AST-backed file, cold), not a throughput or latency benchmark.

## Honesty preserved

- Parser failures persist as parser failures and are never served as `ok` warm.
- Grammar-unavailable outcomes are never persisted (a later working backend parses).
- Stored payloads are deep-validated (ranges, declaration/statement/call shapes) before serving; an invalid payload is named `multilang-fact-unusable:<path>`, reparsed, and overwritten — never served as a backend failure.
- Oversized payloads are named `multilang-fact-not-cached:<path>:payload-too-large` and reparsed next build.
- Tier labels are static per grammar and never upgraded on restore.
