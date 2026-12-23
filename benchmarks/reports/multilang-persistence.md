# Multilang fact persistence — per-language cold/warm evidence (slice 4, T4)

- Harness: `node benchmarks/cie/multilang-persistence.ts` (embedded fixtures, temp dirs, deterministic).
- Durable pin: `tests/unit/providers/code-intelligence-multilang-persist.test.ts`
  ("per-language cold/warm evidence", "malformed declaration … reparsed and overwritten").
- Store: the existing content-addressed `blob_facts` store, keyed by content
  hash + parser + parser version + kind `multilang:<grammar>:<tier>`.

## Observed results

| file | tier (kind) | cold parse | warm build |
| --- | --- | --- | --- |
| `greet.py` | verified-syntax (`multilang:python:verified-syntax`) | parses=1, loaderCalls=1, found | loaderCalls=0, parses=0, found |
| `Comp.vue` | delegated-ast (`multilang:vue:delegated-ast`) | parses=1, loaderCalls=1, found | loaderCalls=0, parses=0, found |
| `data.xml` | textual-partial (`multilang:xml:textual-partial`) | parses=0, loaderCalls=0 (custom extractor, no AST backend by design), found + stored | loaderCalls=0, parses=0, found |

Cold parses once per AST-backed file and stores the fact; warm builds (new
manager/provider over the same store, and cross-worktree/cross-path reuse in
the pinned tests) serve the stored fact with zero backend loads and zero
parses. The polyglot case in the pinned tests covers all three tiers in one
tree plus a renamed cross-worktree Python file.

## Honesty preserved

- Parser failures persist as parser failures and are never served as `ok` warm.
- Grammar-unavailable outcomes are never persisted (a later working backend parses).
- Stored payloads are deep-validated (ranges, declaration/statement/call
  shapes) before serving; an invalid payload is named
  `multilang-fact-unusable:<path>`, reparsed, and overwritten — never served
  as a backend failure.
- Oversized payloads are named `multilang-fact-not-cached:<path>:payload-too-large`
  and reparsed next build.
- Tier labels are static per grammar and never upgraded on restore.
