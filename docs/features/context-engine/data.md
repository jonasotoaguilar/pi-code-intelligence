---
title: Context Engine — data model
owner: TBD
sources:
  - lib/code-intelligence/manifest.ts
  - lib/context/delivered-functions.ts
  - lib/context/read-snapshots.ts
  - lib/context/visibility/states.ts
  - lib/context/visibility/registry.ts
  - lib/context/recall/service.ts
  - lib/intelligence/context/handoff.ts
  - lib/context/evidence/registry.ts
  - lib/code-intelligence/comment-index.ts
  - lib/intelligence/retrieval/fielded-lexical.ts
  - lib/intelligence/context/project-index.ts
  - lib/intelligence/context/change-context.ts
  - lib/intelligence/activity/types.ts
  - lib/intelligence/activity/service.ts
  - lib/intelligence/context/static-analysis.ts
  - contracts/telemetry.ts
  - contracts/evidence.ts
verified: 727549a
status: current
---

# Data model

Two stores matter: the persistent, content-addressed CIE SQLite store, and the bounded per-session evidence stores. Source text is never duplicated into the CIE store; session recall keeps captured tool output under workspace+session scope only.

```mermaid
erDiagram
    MANIFESTS ||--o{ MANIFEST_ENTRIES : "workspace_key"
    BLOB_FACTS ||--o{ MANIFEST_ENTRIES : "content_hash"
    MANIFESTS {
        string workspace_key PK
        int revision
        string updated_at
    }
    MANIFEST_ENTRIES {
        string workspace_key PK,FK
        string path PK
        string content_hash
        int size_bytes
        float mtime_ms
    }
    BLOB_FACTS {
        string content_hash PK
        string parser PK
        string parser_version PK
        string kind PK
        string payload_json
        string created_at
    }
```

## CIE store (`lib/code-intelligence/manifest.ts`, `SCHEMA_SQL`, schema version 1)

| Entity.field | Type | Meaning | Valid values | Written by |
|---|---|---|---|---|
| `blob_facts.content_hash` | TEXT (sha256 hex) | Hash of exact file bytes; facts are shared by content across worktrees | sha256 hex | `ManifestStore.putFact` via CIE indexer |
| `blob_facts.parser` / `parser_version` / `kind` | TEXT | Fact producer identity; `kind` defaults to `facts`. Comment facts use parser `cie-comments`, version `v1`, kind `comments:<language>:<lexer|textual-partial>` | bounded key parts | indexer (`CIE_FACTS_PARSER`, multilang variant, `CIE_COMMENT_FACTS_PARSER`) |
| `blob_facts.payload_json` | TEXT JSON | Parsed syntax/graph facts for that blob+parser, or a validated comment-facts payload (`language`, `parserVersion`, byte/UTF-16 lengths, `declarationsKey`, facts/limits/truncated). Grammar-unavailable and textual-candidate payloads are never persisted | ≤ payload cap (`DEFAULT_MAX_PAYLOAD_BYTES`, 8 MiB); comment payloads also bounded by extraction caps | `putFact` via indexer (`getStoredCommentFacts`/`storeCommentFacts`); corrupt/over-large refused with reparse/re-extraction fallback |
| `blob_facts.created_at` | TEXT | Insertion time | ISO timestamp | `putFact` |
| `manifests.workspace_key` | TEXT PK | Canonical workspace/worktree identity (≤1024 chars) | derived in `deriveCieWorkspaceKey` | `upsertFile` / `replaceManifest` |
| `manifests.revision` | INTEGER | Monotonic per-workspace revision; moves only on real content change | ≥ 0 | store mutations |
| `manifests.updated_at` | TEXT | Last mutation time | ISO timestamp | store mutations |
| `manifest_entries.path` | TEXT PK (composite) | Workspace-relative POSIX path | no absolute/`..`/backslash segments (`validateWorkspaceRelativePath`) | `replaceManifestFromBytes`, `upsertFile` |
| `manifest_entries.content_hash` | TEXT | Current blob hash for that path | sha256 hex | indexer refresh |
| `manifest_entries.size_bytes` / `mtime_ms` | INTEGER / REAL, nullable | Cheap change signals; bytes are re-hashed for verification regardless | ≥ 0 when present | indexer refresh |

Facts are garbage-collected only by explicit `pruneUnreferencedFacts()`. A store whose `user_version` is newer than supported is refused (`unsupported-schema-version`), never downgraded.

## Session evidence stores (in-memory / session files; comment facts behind `features.fieldedLexical` instead persist in `blob_facts` above)

| Store.field | Type | Meaning | Valid values / bounds | Written by |
|---|---|---|---|---|
| `deliveredFunctions` block (`DeliveredBlock`) | `{startLine, endLine, symbol?, fingerprint}` | A whole block `search` already delivered uncropped; `read` may elide re-delivery only when current bytes hash to `fingerprint` | keyed by resolved root + relative path; cleared on compaction/session start and `session_tree` | `createDeliveredFunctions().record` (`lib/context/delivered-functions.ts`) |
| `readSnapshots` entry | sha256 hex of raw bytes | Internal stale-edit guard hash; never emitted to a model | ≤256 entries FIFO, ≤2 MiB/entry; over-cap forgets prior | `createReadSnapshots().record` (`lib/context/read-snapshots.ts`) |
| Visibility delivery | `{recordId?, callId, toolName, branchId, leafId?, batchId?}` | One captured result as delivered; repeated identity ignored | ≤512 deliveries, ≤256 observations (oldest dropped → reads `unknown/not-recorded`) | `VisibilityRegistry.delivered` (`lib/context/visibility/registry.ts`) |
| Visibility observation / invalidation | `{request, branchId, toolCallIds, contextToolCallIds?}` / `{kind, request?}` | Pre-request transcript evidence; invalidation reasons `compaction`, `pruning`, `branch-switch`, `session-restart` | claim boundary always `pre-request-transcript` | `.observed` / `.invalidated` |
| Recall capture (`CaptureRequest`) | `{branchId, callId, toolName, command, outputText, exitCode?, captureLevel, completeness, levels?}` | Bounded captured tool result, scoped to one (workspace, session); stored bytes only, never re-run | replay on same call id returns existing row; byte-capped reads (`DEFAULT_RECALL_LIMITS`) | `RecallService.capture` (`lib/context/recall/service.ts`) |
| Recall snapshot levels | `raw` / `normalized` / `rendered` | Which stored snapshot answered a recall page | levels only where produced; none invented | capture `levels()` callback |
| Captured diagnostics (`StaticDiagnostic`) | `{severity, kind, message, range?, source?, code?, related?}` | Parsed type/lint/test diagnostics, deduped and range-filterable | kinds `type/lint/test/build/parser/security/unknown`; default cap 1000, hard 10 000 | `lib/intelligence/context/static-analysis.ts`, fed by captured output (`static-wiring.ts`) |
| Evidence registry entry (`EvidenceRecord`) — implemented, gated `features.contextReuse` | `{workspace, path, startLine, endLine, contentHash, sourceTool, symbol?, complete, freshnessClass, sessionId?, branchId?, worktree?, revision?, observedInTranscript?}` | One delivered range keyed like the stores it extends; reuse licensed only for complete, byte-current (re-hash on use), transcript-observed ranges in a stable class (`verified-range`/`handoff`); `shell-dynamic`/`unknown` never reusable; `bash` never durable | ≤512 entries FIFO (`EVIDENCE_MAX_ENTRIES`); session-scoped in-memory; cleared on compaction/session start/shutdown and `session_tree` | `lib/context/evidence/registry.ts` |
| Comment fact — implemented, gated `features.fieldedLexical` | `{tier, …}` with association to a following/enclosing symbol, file (unattached), or tag item; persisted payload adds `language`/`parserVersion`/`byteLength`/`utf16Length`/`declarationsKey`/`limits`/`truncated` | Tier-honest comment/documentation fact (`lexer-associated`/`lexer-unattached`/`textual-partial`); never satisfies structural coverage; sensitive/ignored exclusions inherited. Stored under compound key content hash + parser `cie-comments`/`v1` + kind `comments:<language>:<lexer|textual-partial>`; restored onto the current path only after validation against language, byte/UTF-16 length, declarations key and per-fact tier/association honesty | Bounded extraction caps (`COMMENT_MAX_FACTS`, `COMMENT_MAX_TEXT_CHARS`) + store payload cap; invalidated by content-hash change (new key), parser-version mismatch, wrong language/tier, or declarations/length mismatch — corrupt/wrong-tier/oversize payloads are named `comment-fact-unusable:<path>` / `comment-fact-not-cached:<path>:<reason>` with re-extraction fallback. Gate-on only; gate-off performs no lookup/write | `lib/code-intelligence/comment-index.ts` (`commentFactsKind`, validation/restore), `lib/code-intelligence/indexer.ts` (`getStoredCommentFacts`/`storeCommentFacts`), provider `ensureLexical`/`lexicalEvidence` in `lib/providers/code-intelligence.ts` |
| Fielded lexical document/term — implemented prototype, gated `features.fieldedLexical` | `{terms, lengths, df/avgLen}` per field `name/signature/path/docs/comments/code` | Weighted lexical statistics over the loaded snapshot for explanatory queries, built from persisted comment facts + declarations plus current snapshot fields; frozen default weights, named truncation limits | Index in-memory only (rebuilt per build); caps via limits (`maxDocuments`, `maxTermsPerDocument`, `maxTotalTerms`); no FTS/full-text table, no schema bump — only the comment facts it consumes persist (in `blob_facts`, above) | `lib/intelligence/retrieval/fielded-lexical.ts` |
| Project documentation index — implemented, gated `features.projectContext` | Discovered doc/rule files + fingerprint-cached lexical index; Rules Resolver output `{path, authority, scopeDir, excerpt}` nearest-scope-first | Prompt-time doc hits (searched with the turn's task text only) and deterministic rule resolution; index keyed by workspace root + fingerprint, ≤64 files in prompt discovery | In-memory session cache; dies with the session/fingerprint change | `lib/intelligence/context/project-index.ts`, `lib/pi/index.ts` (`gatherProjectChangeAdditions`) |
| Structural change view — implemented, gated `features.projectContext` | Changed files vs HEAD with structural-vs-textual labelling from CIE facts where available | Prompt delivery is textual-fallback only (no CIE facts built per prompt turn); symbol claims only with CIE facts + non-textual tier | Bounded (`maxFiles` in prompt compare); rendered via `renderProjectAndChangeAdditions` under a named byte cap | `lib/intelligence/context/change-context.ts` |
| Activity item/outcome — implemented, gated `features.repositoryActivity` | `{ref, id, type, title, summary, paths, timestamp?, state, provenance, …}`; search outcome `{status, total, groups, sources, offset, limit, nextOffset?, limits}` | Local commits (`local-history`) plus optional structured items (`host-adapter`, injected only); recoverable `ref` for `activity_get`; post-cutoff items filtered/refused | Bounded paging (limit 1–50 default 10, offset 0–10000); commit-index cache lives in the service closure, nothing persisted | `lib/intelligence/activity/types.ts`, `service.ts`, `commit-index.ts`, `structured.ts` |
| Verification record (`VerificationRecord`) — implemented, gated `features.verificationContext` | `{ref, kind, command?, provider, runId?, workspace?, sessionId?, agentId?, worktree?, branchId?, revision?, codeState, inputs, scopePaths, exitCode?, resultSummary, recordedAt, durationMs?, state, provenance, mode, availability, limits, diagnosticPointers}`; states `completed/failed/pending/omitted/partial/timeout/cancelled/stale/unknown`, provenance `observed/inferred/unknown` | Bounded in-memory FIFO store (default cap 512 records, hard 4096; ≤50 diagnostic pointers/record default); session-scoped, cleared on compaction/session start/shutdown and `session_tree`; raw captured output is **never retained** (availability + bounded exit summary only); gate-off no store is constructed and nothing is recorded | `lib/context/evidence/verification-context.ts` (`verificationRecordFromBashResult`, `createVerificationContextStore`), captured by `recordBashVerification` in `lib/pi/index.ts` via the bash-result hook observer |
| Test/semantic annotations — implemented, gated `features.testIntelligence` / `features.semanticIntelligence` | Test-role labels (`role/framework/confidence/source/provenance/partial/limits`) and semantic contract hints (parameter/return/generic/heritage/confidence) derived per call from shown items | **Not stored**: computed per retrieval call from already-shown items, bounded (≤10 symbol items, ≤600 chars per annotation line), rendered only inside the provider report detail; gate-off not computed at all | `lib/intelligence/retrieval/test-intelligence.ts`, `lib/code-intelligence/test-intelligence.ts`, `lib/code-intelligence/semantic-intelligence.ts`, consumed in `lib/intelligence/retrieval/retrieve.ts` |
| Token ledger entry (`TokenLedgerEntry`) | `{kind, name, deliveredBytes, estimatedTokens, cacheReadTokens?, cacheWriteTokens?}` | Additive per-section/provider/tool usage accounting; reported, never enforced | kinds `section/provider/tool`; ≤8 entries/event (`TOKEN_LEDGER_MAX_ENTRIES`); estimate basis `bytes/4`, billing `not-billing` | `lib/telemetry/ledger.ts`, `contracts/telemetry.ts` |

## Handoff bundle keys (`lib/intelligence/context/handoff.ts`)

| Field | Meaning |
|---|---|
| `schemaVersion: 1`, `workspaceId` | Bundle identity; cross-worktree bundles are rejected outright |
| `head?`, `dirtyFingerprint`, `manifestRevision?` | Revision the spans were produced against (`handoffBundleKey` derives the key) |
| `spans[].{relativePath, language, tier, contentHash?, startLine?, endLine?, symbol?}` | Span references only — never source text. `tier` is the producer label (`verified-syntax` / `delegated-AST` / `textual-partial` / `unknown`), preserved verbatim, never upgraded |

Verification outcomes: `accepted` (reuse), `partial` (stale spans withheld beside verified), `re-retrieve` (fresh spans retrieved in this worktree; sender spans never reused unverified).

## Evidence registry and sufficiency state (implemented behind `features.contextReuse`)

| Field | Meaning | Status |
|---|---|---|
| `evidence_id` keys (workspace, session, branch/worktree, revision, path, range, content_hash) | One registry key unifying delivered blocks, visibility claims and recall handles | Implemented: `EvidenceRecord` in `lib/context/evidence/registry.ts` (session-scoped, ≤512 FIFO) |
| `freshnessClass` (`verified-range/partial-cropped/textual-locator/recall/shell-dynamic/handoff/unknown`) | Whether/how a delivered range may be reused; `unknown` first-class, never upgraded | Implemented; only `verified-range`/`handoff` complete+observed+hash-current ranges are reusable as fact (see [states.md](states.md)) |
| `provenance`, `tier`, `coverage` | Producer, honesty tier and completeness carried with the item; never upgraded | Implemented for provenance/tier on records; coverage stays with the delivering result |
| `sufficiency.{question_key, satisfied, gaps}` | Whether existing evidence covers a question, and what is still missing | Partially implemented: deterministic sufficiency rule/feedback in gated `read` reuse; question-keyed sufficiency state and live measurement remain open (owner TBD) |
| `last_used_at`, `use_count` | Observed-reuse signal; recency/lexical cost inputs | Not implemented as registry fields; no TTL numbers stated — `TBD (owner: TBD)` until measured |

> Implemented note: the registry lives in the session store (in-memory), not the CIE store, and dies with the session; expiry beyond byte-hash remains open above.

## Retention

- CIE facts/manifests persist until explicit prune; they are derived and rebuildable by reparse.
- Session stores die with the session: delivered blocks, read snapshots and the evidence registry clear on compaction/session start and on `session_tree` branch navigation (activity/fielded/project indexes are likewise in-memory session state; the one persistence addition is gate-on comment facts in the CIE `blob_facts` store above, which persists like other CIE facts until explicit prune); visibility claims are void after invalidation events; recall rows live in the bounded per-session store ([ADR-0006](../../adrs/0006-session-recall-store.md)).
- No retention/SLO numbers are stated in code for these stores beyond the bounds above; anything else is `TBD (owner: TBD)`.

## See also

[States](states.md) · [Flows](flows.md) · [Glossary](../../glossary.md)
