---
title: Context Engine — flows
owner: TBD
sources:
  - lib/pi/tools/search.ts
  - lib/pi/tools/read.ts
  - lib/intelligence/retrieval/retrieve.ts
  - lib/intelligence/context/engine.ts
  - lib/code-intelligence/indexer.ts
  - lib/pi/hooks/mutation-result.ts
  - lib/intelligence/context/static-wiring.ts
  - lib/intelligence/context/project-wiring.ts
  - lib/pi/prompts/index.ts
  - lib/pi/index.ts
  - lib/context/evidence/registry.ts
  - lib/intelligence/retrieval/fielded-lexical.ts
  - lib/intelligence/activity/service.ts
  - lib/pi/tools/activity.ts
verified: 727549a
status: current
---

# Flows

## Search request: planner, retrieval, verification, Stop

```mermaid
sequenceDiagram
    autonumber
    actor A as Agent
    participant S as search tool
    participant P as Planner and routing
    participant R as Retrieval pools
    participant V as Verification
    A->>S: query plus scope, workdir, limit, context
    S->>P: resolve intent by query shape
    P-->>S: route (text, path, symbol, relation) and budgets
    alt denied scope
        S-->>A: denied result, Stop names the fix
    else provider failure, timeout, cancel
        R-->>S: error outcome, no shaped items
        S-->>A: error Stop, claim no evidence
    else retrieval runs
        S->>R: bounded candidates per pool
        R->>V: candidate ranges
        V->>V: re-verify bytes and content hash per range
        V-->>S: verified ranges, coverage, limits, unresolved
        S-->>A: grouped results, coverage line, Stop line
    end
```

Failure paths are first-class outcomes, never upgraded: `denied`, `error`, `empty` and `partial` each get their own Stop wording (`lib/intelligence/retrieval/render.ts`). Empty is not proof of absence; partial obeys its named limit once. Budgets are byte-exact inside shipped ceilings (planner narrowing only tightens, gate `features.plannerBudgets`).

## Mutation / bash to freshness

```mermaid
sequenceDiagram
    autonumber
    participant H as Host tool result
    participant M as Mutation hook
    participant CIE as CieIndexManager
    participant ST as CIE store
    H->>M: tool_result reports a proven mutation path
    M->>CIE: noteChangedPath(path)
    CIE->>CIE: mark pending, schedule debounced refresh
    CIE->>ST: refresh scan, hash and size diff
    ST-->>CIE: manifest revision moves only on real change
    CIE-->>CIE: held snapshot fresh again, or labelled stale with reasons
    Note over CIE: a cancelled or timed-out refresh never mutates the manifest
```

Successful `bash` results with no single proven path forward a possible-mutation signal (`lib/pi/hooks/mutation-result.ts`); only already-refreshed workspaces are noted, so a merely registered workspace is never scheduled by accident. Cross-process revision moves are detected on get: the held snapshot reports `manifest-revision-changed` instead of claiming fresh.

## Read: delivered-block elision

```mermaid
sequenceDiagram
    autonumber
    actor A as Agent
    participant S as search
    participant D as DeliveredFunctions
    participant R as read
    S->>D: record whole block, lines and fingerprint
    A->>R: read exact range
    R->>D: lookup blocks for file
    alt range equals recorded block and fingerprint matches current bytes
        R-->>A: elided marker instead of re-delivery
    else changed bytes, partial overlap, or nothing recorded
        R-->>A: fresh bytes from disk
    end
    Note over D: cleared on compaction, session start and session_tree navigation
```

Only the exact whole block is ever elided; the fingerprint check runs against current bytes on every read, so a stale entry cannot serve changed content (see [states.md](states.md) finding 2). Behind `features.contextReuse`, the same hash-verified whole-block rule consults the session evidence registry across tools (`search`/`read` deliveries key identically by content hash); partial overlaps, cropped ranges, shell output and `unknown` freshness never reuse.

## Static capture and prompt lint

```mermaid
sequenceDiagram
    autonumber
    participant H as Host
    participant W as Static wiring
    participant P as Prompt hook
    H->>W: captured command output (type, lint, or test run)
    W->>W: parse diagnostics, normalize ranges, dedupe
    W-->>P: bounded diagnostics for changed ranges
    alt staticAnalysis gate on and workspace trusted and lint script detected
        P-->>H: prompt appends the detected lint command suggestion
    else gate off or untrusted workspace
        P-->>H: no command is executed or suggested from repository config
    end
```

Truncated capture is `partial` with a named limit and incomplete counts — never a clean complete zero (`lib/intelligence/context/static-wiring.ts`). A detected lint binds to its own manifest directory and nearest lockfile; an untrusted workspace never executes a detected or configured lint command.

## Project, git, memory and handoff prompt delivery

```mermaid
sequenceDiagram
    autonumber
    participant H as Pi host
    participant P as Prompt hook
    participant G as Gatherers
    H->>P: before_agent_start
    alt projectContext gate on
        P->>G: bounded rules, ecosystem commands, changed files (textual-fallback label)
        G-->>P: stable prefix text, fingerprint-cached per session
    end
    alt memoryContext gate on and host client injected
        P->>G: advisory memory read
        G-->>P: labelled unverified text, or unavailable/timeout status
    end
    alt handoffContext gate on and host bundle supplied
        P->>G: re-verify bundle identity, revision, span hashes
        G-->>P: accepted spans, partial, or re-retrieved fresh spans
    end
    P-->>H: system prompt with stable prefix first, volatile blocks trailing
```

All three arms are default-off and byte-identical when off. Cross-worktree handoff bundles are rejected outright; same-worktree mismatches re-retrieve in this worktree and never trust sender spans (`lib/intelligence/context/handoff.ts`). Memory gathering failures degrade to an honest status, never to invented text.

## Context Reuse & Sufficiency (implemented behind `features.contextReuse`)

```mermaid
sequenceDiagram
    autonumber
    actor A as Agent
    participant Q as Sufficiency check (gated)
    participant E as Evidence registry (gated)
    participant T as Tools
    A->>Q: question or next step needed
    Q->>E: lookup by workspace, branch, revision, range, hash
    alt fresh, visible, covering evidence exists
        E-->>Q: reusable items
        Q-->>A: reuse (masked or compact rendering with reference)
    else gap remains
        Q->>T: selective retrieve for the gap only
        T-->>E: new evidence recorded with provenance and tier
        E-->>A: delivered with coverage and limits
    end
    Note over Q,E: failure paths: stale hash means retrieve; unknown visibility means retrieve;<br/>shell-dynamic means guidance only; partial coverage names the gap; session_tree clears the registry
```

Implemented behind `features.contextReuse` (ADR-0016): the constant sufficiency clause rides the stable prompt section only while the gate is on, `read` reuse consults the registry under the whole-block/hash/observed/stable-class rule, and anything else retrieves selectively. The shipped equivalents (delivered-block elision, Stop line) are unchanged while the gate is off. Still gated on measurement before any enforcement/promotion: adoption and redundant-call (over-use vs necessary-call) rates in [evidence.md](evidence.md).


## Repository activity search/get (implemented behind `features.repositoryActivity`)

```mermaid
sequenceDiagram
    autonumber
    actor A as Agent
    participant T as activity_search/activity_get
    participant S as Activity service
    participant G as Local git (injected runner)
    participant H as Host structured adapter (optional)
    A->>T: query/types/state/include/exclude/limit/offset or ref+view
    alt gate off
        T-->>A: tool absent (never registered while off)
    else service unavailable or workdir denied
        T-->>A: unavailable/invalid/denied, isError, named limits
    else search runs
        T->>S: search (local commit index)
        opt structured provider injected
            S->>H: structured items (no default network adapter)
        end
        S->>S: cutoff filter, state/provenance/freshness labelling
        S-->>A: compact grouped refs, total, nextOffset, limits
        A->>T: activity_get(ref, summary|patch|compare|worktree)
        T->>S: get by recoverable ref (malformed ref/view refused pre-command)
        S-->>A: bounded view; post-cutoff items refused, never leaked
    end
```

Registration happens at `session_start` only while the gate is on; a reload-off leaves registered tools answering `unavailable` with no service construction. Co-change is labelled inferred-only and an open structured item is a proposal, never an approved decision (`lib/intelligence/activity/service.ts`, `lib/pi/tools/activity.ts`).

## Fielded lexical / comment retrieval (implemented prototype behind `features.fieldedLexical`)

For an explanatory query with the gate on, the CIE provider consults the in-memory fielded index (name/signature/path/docs/comments/code) built from comment facts plus current snapshot fields, and returns inferred lexical outcomes (same candidates exposed by the `searchLexical` seam) labelled by field/tier; comment/documentation hits never satisfy structural coverage. Building that index first resolves comment facts per file: gate-on with an index manager present, `ensureLexical` looks up persisted facts in `blob_facts` (content hash + parser `cie-comments`/`v1` + kind `comments:<language>:<lexer|textual-partial>`), validates them against language, byte/UTF-16 length and declarations key and rebinds them to the current path — a validated hit is reused without re-extraction across sessions/worktrees; a corrupt/wrong-tier payload is named `comment-fact-unusable:<path>`, fresh extractions are stored back (an oversize/unpersistable store is named `comment-fact-not-cached:<path>:<reason>`), and either way extraction proceeds honestly in-memory. The fielded index itself is never persisted (no schema bump, no FTS5/full-text table, no embeddings/models). Gate-off (or a code-shaped query) the provider never builds/consults the index, performs no comment-fact lookup or write, and the shipped routes answer byte-identically (`lib/intelligence/retrieval/fielded-lexical.ts`, `lib/code-intelligence/comment-index.ts`, `lib/code-intelligence/indexer.ts` `getStoredCommentFacts`/`storeCommentFacts`, provider `ensureLexical`/`lexicalEvidence`/`searchLexical` in `lib/providers/code-intelligence.ts`).

## Project docs / Rules Resolver / change context prompt delivery (`features.projectContext`)

With the gate on, the prompt gather discovers project docs once per fingerprint, serves doc hits searched with the turn's task text (skipped honestly when no task text exists — no query is fabricated), resolves rules nearest-scope-first, and renders change context as textual fallback under a named byte cap (`gatherProjectChangeAdditions` → `renderProjectAndChangeAdditions` in `lib/pi/index.ts`; `project-index.ts`, `change-context.ts`).

## Verification capture (implemented behind `features.verificationContext`)

```mermaid
sequenceDiagram
    autonumber
    actor A as Agent
    participant H as Host bash execution
    participant K as Bash-result hook (observer)
    participant C as Composition (lib/pi/index.ts)
    participant S as Session verification store
    A->>H: bash command (host runs it; package never does)
    H-->>K: tool_result with command/exit/output facts
    K->>K: existing shaping/recall/annotation pipeline (unchanged)
    K->>C: onBashResult(facts) — infallible observer
    alt gate off or session released
        C-->>C: record nothing; no store constructed
    else gate on
        C->>S: verificationRecordFromBashResult(facts) → store.record
        Note over S: raw output not retained; availability + exit summary only<br/>cleared on compact/tree/start/shutdown
    end
    K-->>A: result exactly as the shipped pipeline produced it
```

## Test/semantic annotations in retrieval (implemented behind `features.testIntelligence` / `features.semanticIntelligence`)

The composition carries both flags on the structural provider object (the seam the tool provider bundle spreads into retrieval); retrieval reads them (or the explicit deps) after groups are selected and appends bounded lines — signal-based test-role labels and syntactic-inferred contract hints over shown symbol signatures — to the provider report detail. Evidence items, selection, completeness, limits and provider calls are unchanged; gate-off neither flag is set and nothing is computed. No test or verification command is executed by either gate, and no language-server process is started (`lib/pi/index.ts` structural seam, `lib/intelligence/retrieval/retrieve.ts` `intelligenceDetailSuffix`).

## See also

[README](README.md) · [States](states.md) · [Data](data.md) · [Evidence](evidence.md)
