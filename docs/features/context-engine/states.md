---
title: Context Engine — states
owner: TBD
sources:
  - lib/code-intelligence/indexer.ts
  - lib/code-intelligence/manifest.ts
  - lib/code-intelligence/query.ts
  - contracts/evidence.ts
  - lib/intelligence/retrieval/render.ts
  - lib/context/visibility/states.ts
  - lib/context/visibility/registry.ts
  - lib/context/delivered-functions.ts
  - lib/context/read-snapshots.ts
  - lib/pi/index.ts
verified: 1e67133
status: current
---

# States

## CIE workspace freshness / availability

`CieWorkspaceStatus` reports `freshness: fresh | stale | unknown` plus boolean `pending` and `refreshing` flags and a manager-level `closed` flag (`lib/code-intelligence/indexer.ts`). Open/refresh/get outcomes add `invalid-root` and `unavailable` (including `closed`).

```mermaid
stateDiagram-v2
    [*] --> unknown: ensureWorkspace, never refreshed
    unknown --> refreshing: refreshWorkspace / first get
    refreshing --> fresh: refreshed, manifest committed
    refreshing --> stale: revision moved or bytes changed
    fresh --> pending: mutation note or watcher marks dirty
    pending --> refreshing: debounced refresh fires
    fresh --> stale: getWorkspaceSnapshot verification fails
    stale --> refreshing: refreshWorkspace
    fresh --> closed: manager close
    stale --> closed: manager close
    unknown --> invalid_root: invalid root
    refreshing --> unavailable: store unavailable or refresh failed
```

| From | To | Trigger | Guard | Code |
|---|---|---|---|---|
| unknown | refreshing | first `refreshWorkspace` / lazy `getWorkspaceSnapshot` | workspace registered | `CieIndexManager.refreshWorkspace` |
| refreshing | fresh | refresh commits; freshness `fresh` | manifest revision matches held state | `#refreshLoop`, `getWorkspaceSnapshot` |
| fresh | stale | manifest revision moved by another session, or per-entry hash/size check differs | named `staleReasons` (e.g. `manifest-revision-changed:…`, `content-changed:<path>`) | `getWorkspaceSnapshot` |
| fresh/pending | refreshing | debounced watcher/mutation note | refresh coalescing; at most `maxConcurrentRefreshes` runs | `noteChangedPath`, `#refreshLoop` |
| any | closed | `close()` | idempotent; later calls return `unavailable: closed` | `CieIndexManager` |
| any | invalid-root / unavailable | bad root, refused newer schema, store failure | never downgraded; textual fallback answers from there | `openManifestStore` (`lib/code-intelligence/manifest.ts`) |

## Search outcome and coverage

Outcome (`contracts/evidence.ts` `OUTCOME_STATUSES`, rendered in `lib/intelligence/retrieval/render.ts`) and completeness (`complete-within-scope | partial | unknown`) are separate axes. The Stop line is derived from both.

```mermaid
stateDiagram-v2
    [*] --> found
    [*] --> empty: no matches within scope
    [*] --> denied: scope or policy guard
    [*] --> error: provider or timeout failure
    found --> complete: complete-within-scope, no limits or unresolved
    found --> partial: limits, unresolved, or truncated
    empty --> partial: pagination offset past end or skipped
    partial --> [*]: Stop names the next action once
    complete --> [*]: Stop: stop
    empty --> [*]: Stop: empty is not proof of absence
    denied --> [*]: Stop: fix denied scope
    error --> [*]: Stop: do not claim evidence
```

| From | To | Trigger | Guard | Code |
|---|---|---|---|---|
| (request) | denied | scope resolves outside workspace, symlink escape, sensitive path | fail-closed before any provider call | `lib/workspace/scope.ts`, `deniedStructured` in `lib/pi/tools/search.ts` |
| (request) | found → complete | completeness `complete-within-scope`, zero limits/unresolved, not truncated | Stop line: stop | `stopLine`/`formatExploreResult` in `render.ts` |
| (request) | found → partial | any named limit, unresolved item, or truncation | Stop line: act on the named limit once | same |
| (request) | empty | known outcome, no matches | empty partial page (offset past end) is `partial`, never complete | `retrieveExploration` (`lib/intelligence/retrieval/retrieve.ts`) |
| (request) | error | provider failure, timeout, cancellation | terminal branches carry no shaped items to price | `retrieve.ts`, `stopLine` |

## Evidence availability / visibility (as implemented)

Closed set `present | pending | absent | invalidated | unknown` (`VISIBILITY_STATES`, `lib/context/visibility/states.ts`). There is deliberately **no `visible` state**: presence is proven only in the pre-request transcript the package observed, before later handlers ran ([ADR-0010](../../adrs/0010-context-visibility.md)).

```mermaid
stateDiagram-v2
    [*] --> unknown: not recorded in this runtime
    unknown --> pending: delivered, no later request observed
    pending --> present: later request transcript provably carried it
    pending --> absent: later same-branch request did not carry it
    present --> invalidated: compaction, branch switch, restart, or pruning
    pending --> invalidated: compaction, branch switch, restart
    absent --> invalidated: compaction, branch switch, restart
    present --> unknown: fell out of bounded window
    invalidated --> [*]
```

| From | To | Trigger | Guard | Code |
|---|---|---|---|---|
| unknown | pending | `delivered()` records a captured result | duplicate identity ignored | `createVisibilityRegistry` (`registry.ts`) |
| pending | present | `observed()` request on same branch carries the call id, boundary `pre-request-transcript` | parallel-batch straddle → unattributable, stays unproven | `deriveState` (`lib/context/visibility/derive.ts`) |
| pending/present | absent | later same-branch request observed without it | cause unobserved; not proof of non-delivery to the model | `ABSENT_NOTE` in `states.ts` |
| any claim | invalidated | `invalidated()` with `compaction` / `branch-switch` / `session-restart` (whole record) or `pruning` (one result) | claim becomes unusable, note names the event | `INVALIDATION_NOTES` |
| any | unknown | delivery dropped past 512-result bound, or only other-branch/parallel evidence | reason `not-recorded` / `other-branch` / `parallel-unattributed` | `MAX_TRACKED_RESULTS` |

## Proposed evidence availability (not shipped)

Proposed complement for Context Reuse & Sufficiency ([ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md)): `visible → masked / compact → expired`, with `reusable` when fresh + visible + covering. No code implements these states yet; owner `TBD`.

```mermaid
stateDiagram-v2
    [*] --> reusable: fresh, visible, covers question
    reusable --> masked: later tool supersedes same range
    reusable --> compact: renderer compacts with a reference
    masked --> expired: revision or hash no longer matches
    compact --> expired: revision or hash no longer matches
    expired --> [*]
    reusable --> expired: workspace revision moves
```

## Delivered-block reuse / full-read state

```mermaid
stateDiagram-v2
    [*] --> unknown: nothing recorded for this file
    unknown --> delivered: search shows whole block uncropped
    unknown --> read_full: plain full-file read records snapshot
    delivered --> elided: read range equals block and fingerprint matches current bytes
    delivered --> unknown: compaction or session start clears
    delivered --> stale: current bytes hash differs, read returns fresh bytes
    read_full --> stale_edit_refused: edit sees bytes hash differs
    read_full --> unknown: compaction, session start, or over-cap forget
```

| From | To | Trigger | Guard | Code |
|---|---|---|---|---|
| unknown | delivered | `search` records a complete `[startLine, endLine]` block, uncropped | fingerprint = sha256 of exactly those lines | `DeliveredFunctions.record`, `fingerprintDeliveredLines` |
| delivered | elided | `read` asks for exactly that range and current bytes still hash to the fingerprint | only that whole block; partial overlaps are never elided | `lib/pi/tools/read.ts` (delivered dep) |
| delivered | stale (falls back to fresh bytes) | bytes changed since delivery | fingerprint check keeps elision safe even before clearing | `lib/context/delivered-functions.ts` header |
| read_full | stale_edit_refused | `edit` about to mutate a snapshotted file whose bytes differ | refused before writing; message names path, carries no digest | `ReadSnapshots.isStale`, `readSnapshotStaleMessage` |
| delivered / read_full | unknown | `clearAll()` on `session_compact` / `session_start` | — | `lib/pi/index.ts` handlers |

## Findings

1. **Registry never omits.** Per [ADR-0010](../../adrs/0010-context-visibility.md) the visibility registry is a bounded claim only; nothing uses `present` to omit, shorten or rewrite a delivered result. Any sufficiency design must keep that boundary until measured otherwise.
2. **`session_tree` does not clear delivered caches.** `session_compact` and `session_start` call `deliveredFunctions.clearAll()` / `readSnapshots.clearAll()`; the `session_tree` handler (branch navigation) only clears pending rewrite plans and the response probe (`lib/pi/index.ts`). The fingerprint guard prevents serving changed bytes, but after navigating to a branch whose transcript never contained the block, a still-matching block could be elided from `read` even though the model on this branch may not have it. Flagged as fracture F11 in [README](README.md).
3. **Freshness is labelled, not hidden.** A held snapshot that no longer matches is returned `stale` with reasons, never `fresh` — intent and code agree here.

## See also

[Data](data.md) · [Flows](flows.md) · [Glossary](../../glossary.md)
