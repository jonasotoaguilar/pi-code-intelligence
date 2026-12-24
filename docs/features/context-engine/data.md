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
  - lib/intelligence/context/static-analysis.ts
  - contracts/telemetry.ts
  - contracts/evidence.ts
verified: 1e67133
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
| `blob_facts.parser` / `parser_version` / `kind` | TEXT | Fact producer identity; `kind` defaults to `facts` | bounded key parts | indexer (`CIE_FACTS_PARSER`, multilang variant) |
| `blob_facts.payload_json` | TEXT JSON | Parsed syntax/graph facts for that blob+parser. Grammar-unavailable and textual-candidate payloads are never persisted | ≤ payload cap (`DEFAULT_MAX_PAYLOAD_BYTES`, 8 MiB) | `putFact`; corrupt/over-large refused with reparse fallback |
| `blob_facts.created_at` | TEXT | Insertion time | ISO timestamp | `putFact` |
| `manifests.workspace_key` | TEXT PK | Canonical workspace/worktree identity (≤1024 chars) | derived in `deriveCieWorkspaceKey` | `upsertFile` / `replaceManifest` |
| `manifests.revision` | INTEGER | Monotonic per-workspace revision; moves only on real content change | ≥ 0 | store mutations |
| `manifests.updated_at` | TEXT | Last mutation time | ISO timestamp | store mutations |
| `manifest_entries.path` | TEXT PK (composite) | Workspace-relative POSIX path | no absolute/`..`/backslash segments (`validateWorkspaceRelativePath`) | `replaceManifestFromBytes`, `upsertFile` |
| `manifest_entries.content_hash` | TEXT | Current blob hash for that path | sha256 hex | indexer refresh |
| `manifest_entries.size_bytes` / `mtime_ms` | INTEGER / REAL, nullable | Cheap change signals; bytes are re-hashed for verification regardless | ≥ 0 when present | indexer refresh |

Facts are garbage-collected only by explicit `pruneUnreferencedFacts()`. A store whose `user_version` is newer than supported is refused (`unsupported-schema-version`), never downgraded.

## Session evidence stores (in-memory / session files, never persisted across sessions)

| Store.field | Type | Meaning | Valid values / bounds | Written by |
|---|---|---|---|---|
| `deliveredFunctions` block (`DeliveredBlock`) | `{startLine, endLine, symbol?, fingerprint}` | A whole block `search` already delivered uncropped; `read` may elide re-delivery only when current bytes hash to `fingerprint` | keyed by resolved root + relative path; cleared on compaction/session start | `createDeliveredFunctions().record` (`lib/context/delivered-functions.ts`) |
| `readSnapshots` entry | sha256 hex of raw bytes | Internal stale-edit guard hash; never emitted to a model | ≤256 entries FIFO, ≤2 MiB/entry; over-cap forgets prior | `createReadSnapshots().record` (`lib/context/read-snapshots.ts`) |
| Visibility delivery | `{recordId?, callId, toolName, branchId, leafId?, batchId?}` | One captured result as delivered; repeated identity ignored | ≤512 deliveries, ≤256 observations (oldest dropped → reads `unknown/not-recorded`) | `VisibilityRegistry.delivered` (`lib/context/visibility/registry.ts`) |
| Visibility observation / invalidation | `{request, branchId, toolCallIds, contextToolCallIds?}` / `{kind, request?}` | Pre-request transcript evidence; invalidation reasons `compaction`, `pruning`, `branch-switch`, `session-restart` | claim boundary always `pre-request-transcript` | `.observed` / `.invalidated` |
| Recall capture (`CaptureRequest`) | `{branchId, callId, toolName, command, outputText, exitCode?, captureLevel, completeness, levels?}` | Bounded captured tool result, scoped to one (workspace, session); stored bytes only, never re-run | replay on same call id returns existing row; byte-capped reads (`DEFAULT_RECALL_LIMITS`) | `RecallService.capture` (`lib/context/recall/service.ts`) |
| Recall snapshot levels | `raw` / `normalized` / `rendered` | Which stored snapshot answered a recall page | levels only where produced; none invented | capture `levels()` callback |
| Captured diagnostics (`StaticDiagnostic`) | `{severity, kind, message, range?, source?, code?, related?}` | Parsed type/lint/test diagnostics, deduped and range-filterable | kinds `type/lint/test/build/parser/security/unknown`; default cap 1000, hard 10 000 | `lib/intelligence/context/static-analysis.ts`, fed by captured output (`static-wiring.ts`) |
| Token ledger entry (`TokenLedgerEntry`) | `{kind, name, deliveredBytes, estimatedTokens, cacheReadTokens?, cacheWriteTokens?}` | Additive per-section/provider/tool usage accounting; reported, never enforced | kinds `section/provider/tool`; ≤8 entries/event (`TOKEN_LEDGER_MAX_ENTRIES`); estimate basis `bytes/4`, billing `not-billing` | `lib/telemetry/ledger.ts`, `contracts/telemetry.ts` |

## Handoff bundle keys (`lib/intelligence/context/handoff.ts`)

| Field | Meaning |
|---|---|
| `schemaVersion: 1`, `workspaceId` | Bundle identity; cross-worktree bundles are rejected outright |
| `head?`, `dirtyFingerprint`, `manifestRevision?` | Revision the spans were produced against (`handoffBundleKey` derives the key) |
| `spans[].{relativePath, language, tier, contentHash?, startLine?, endLine?, symbol?}` | Span references only — never source text. `tier` is the producer label (`verified-syntax` / `delegated-AST` / `textual-partial` / `unknown`), preserved verbatim, never upgraded |

Verification outcomes: `accepted` (reuse), `partial` (stale spans withheld beside verified), `re-retrieve` (fresh spans retrieved in this worktree; sender spans never reused unverified).

## Proposed: evidence registry and sufficiency state (not shipped)

| Proposed field | Meaning | Owner |
|---|---|---|
| `evidence_id` (workspace, branch, revision, path, range, content_hash) | One registry key unifying delivered blocks, visibility claims and recall handles | TBD |
| `availability` | `visible / masked / compact / expired / reusable` (see [states.md](states.md)) | TBD |
| `provenance`, `tier`, `coverage` | Producer, honesty tier and completeness carried with the item; never upgraded | TBD |
| `sufficiency.{question_key, satisfied, gaps}` | Whether existing evidence covers a question, and what is still missing | TBD |
| `last_used_at`, `use_count` | Observed-reuse signal; recency/lexical cost inputs | TBD |

> Inferred: `TBD (owner: TBD)` until a decision records where the registry lives (CIE store vs session store) and what expires it.

## Retention

- CIE facts/manifests persist until explicit prune; they are derived and rebuildable by reparse.
- Session stores die with the session: delivered blocks and read snapshots clear on compaction/session start; visibility claims are void after invalidation events; recall rows live in the bounded per-session store ([ADR-0006](../../adrs/0006-session-recall-store.md)).
- No retention/SLO numbers are stated in code for these stores beyond the bounds above; anything else is `TBD (owner: TBD)`.

## See also

[States](states.md) · [Flows](flows.md) · [Glossary](../../glossary.md)
