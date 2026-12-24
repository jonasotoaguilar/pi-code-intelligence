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
  - lib/context/evidence/registry.ts
  - lib/intelligence/activity/service.ts
  - lib/pi/tools/activity.ts
  - lib/pi/index.ts
verified: 727549a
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

## Evidence registry freshness (implemented behind `features.contextReuse`)

Closed freshness classes on each `EvidenceRecord`: `verified-range`, `partial-cropped`, `textual-locator`, `recall`, `shell-dynamic`, `handoff`, `unknown`. Reuse as fact is licensed only for a complete, byte-current (content-hash-equal at use time), transcript-observed range in a stable class (`verified-range` or `handoff`); everything else retrieves selectively. `unknown` is first-class and never upgraded; shell/dynamic output is never durable evidence.

```mermaid
stateDiagram-v2
    [*] --> recorded: delivery recorded with keys, hash, freshness class
    recorded --> reusable: complete + hash-current + observed + stable class
    recorded --> locator_only: textual-locator / recall class
    recorded --> not_reusable: shell-dynamic / unknown / unobserved
    reusable --> stale: bytes re-hash differs at use time
    reusable --> cleared: compaction, restart, or session_tree navigation
    locator_only --> cleared: compaction, restart, or session_tree navigation
    not_reusable --> cleared: compaction, restart, or session_tree navigation
    stale --> [*]: retrieve selectively, never reuse
```

| From | To | Trigger | Guard | Code |
|---|---|---|---|---|
| (delivery) | recorded | a tool result is recorded with workspace/session/branch/path/range/hash keys | `bash` source is never a reusable record | `EvidenceRegistry.record` (`lib/context/evidence/registry.ts`) |
| recorded | reusable | complete range, hash-current, `observedInTranscript`, stable class | re-verified against current lines at query/use time | registry reuse check + gated `read` (`lib/pi/tools/read.ts`) |
| recorded | cleared | `clearAll()` on compaction, session start/shutdown, `session_tree` | branch navigation voids claims even where hashes still match | `lib/pi/index.ts` handlers |

## Gated fronts: fielded lexical and repository activity (implemented, default-off)

```mermaid
stateDiagram-v2
    [*] --> absent: fieldedLexical / repositoryActivity gate off
    absent --> active: gate on (provider option / service constructed at session_start)
    active --> unavailable: provider off, no service, adapter absent, or reload turned gate off
    active --> refused: cutoff violation, denied workdir, malformed ref/view
    unavailable --> [*]: honest named outcome, no fabricated items
    refused --> [*]
```

Gate-off there is no fielded index build/consult, no comment-fact lookup or write, and no activity registration; a reload that turns `features.repositoryActivity` off leaves registered activity tools answering `unavailable`. Activity outcomes (`unknown/unavailable/invalid/denied/cutoff-violation/not-found`) and low-history degradation are named states, never upgraded.

Comment-fact persistence sub-state (gate on, index manager present): a stored payload keyed by content hash + parser `cie-comments`/`v1` + kind `comments:<language>:<lexer|textual-partial>` is `reused` only after validation against current language, byte/UTF-16 length and declarations key, rebound to the current path — changed bytes hash to a different key, and a parser-version, wrong-language/tier, or declarations/length mismatch makes the payload unusable. Unusable payloads are named `comment-fact-unusable:<path>` and oversize/unpersistable fresh extractions `comment-fact-not-cached:<path>:<reason>`; both fall back to honest re-extraction (in-memory facts still serve the build), never to fabricated or stale-trusted facts. The fielded index built over the resulting facts remains in-memory session state.

## Verification records and test/semantic annotations (implemented behind `features.verificationContext` / `features.testIntelligence` / `features.semanticIntelligence`)

```mermaid
stateDiagram-v2
    [*] --> absent: verificationContext gate off (no store constructed)
    absent --> captured: gate on + an existing Bash result observed
    captured --> completed: exit 0 observed
    captured --> failed: non-zero exit observed
    captured --> partial: truncated capture
    captured --> timeout: host reported timeout
    captured --> cancelled: host reported cancellation
    captured --> omitted: output omitted/spilled (availability named, summary only)
    completed --> stale: freshness inputs (deps/config/fixtures/lockfiles/tool/env/external/other-agent) changed or force-rerun marked
    failed --> stale: freshness inputs changed or force-rerun marked
    completed --> unknown: freshness cannot be evaluated from supplied inputs
    completed --> cleared: compaction, session start/shutdown, or session_tree
    stale --> cleared: compaction, session start/shutdown, or session_tree
    absent --> [*]: gate-off sessions record and retain nothing
```

Record states are closed (`completed/failed/pending/omitted/partial/timeout/cancelled/stale/unknown`) with `observed` provenance for live Bash captures; freshness evaluates fresh/stale/unknown and required-coverage answers proven/not-proven/unknown — an unrelated completed record never proves a distinct required check. Test-role and semantic annotations have only two states, `absent` (gate off: not computed, result byte-identical) and `annotated` (gate on: bounded lines in the provider detail; evidence, selection, completeness and limits unchanged). Semantic confidences are `parsed-annotation`/`inferred`/`verified-type`/`unknown` for contracts (verified-type only from injected verified facts) and annotation evidence never claims `unresolved` (mapped to `unknown`).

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
| delivered / read_full | unknown | `clearAll()` on `session_compact` / `session_start` / `session_tree` | evidence registry clears with them | `lib/pi/index.ts` handlers |

## Findings

1. **Visibility registry never omits; evidence registry reuses narrowly.** Per [ADR-0010](../../adrs/0010-context-visibility.md) the visibility registry is a bounded claim only; nothing uses `present` to omit, shorten or rewrite a delivered result. Any sufficiency design must keep that boundary until measured otherwise.
2. **`session_tree` clearing fixed (F11).** `session_compact`, `session_start` and `session_tree` now all clear delivered blocks, read snapshots and the evidence registry, and branch navigation invalidates visibility claims (`invalidated({kind:"branch-switch"})`) in `lib/pi/index.ts`. The earlier hole — still-matching blocks elidable on a branch whose transcript never contained them — is closed for the gated registry path; the shipped delivered-block guard remains hash-based as before.
3. **Freshness is labelled, not hidden.** A held snapshot that no longer matches is returned `stale` with reasons, never `fresh` — intent and code agree here.

## See also

[Data](data.md) · [Flows](flows.md) · [Glossary](../../glossary.md)
