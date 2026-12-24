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
verified: 1e67133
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
    Note over D: cleared on compaction and session start, not on session_tree navigation
```

Only the exact whole block is ever elided; the fingerprint check runs against current bytes on every read, so a stale entry cannot serve changed content (see [states.md](states.md) finding 2).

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

## Proposed: Context Reuse & Sufficiency (not shipped)

```mermaid
sequenceDiagram
    autonumber
    actor A as Agent
    participant Q as Sufficiency check (proposed)
    participant E as Evidence registry (proposed)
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
    Note over Q,E: failure paths: stale hash means retrieve; unknown visibility means retrieve;<br/>cross-worktree means never reuse; partial coverage names the gap
```

No code implements this flow today; the current equivalents are read delivered-block elision and the Stop line. Proposal: [ADR-0016](../../adrs/0016-context-reuse-and-sufficiency.md). Measurement gate before any enforcement: adoption and redundant-call rates in [evidence.md](evidence.md).

## See also

[README](README.md) · [States](states.md) · [Data](data.md) · [Evidence](evidence.md)
