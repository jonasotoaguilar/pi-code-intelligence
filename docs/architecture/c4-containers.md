---
title: Containers (C4 level 2)
owner: TBD
sources:
  - extensions/index.ts
  - lib/pi/index.ts
  - lib/code-intelligence/manifest.ts
  - lib/code-intelligence/indexer.ts
  - lib/context/**
  - lib/intelligence/context/**
  - lib/intelligence/retrieval/**
  - contracts/config.ts
verified: 1e67133
status: current
---

# Containers

One Pi host process loads one extension. The extension core is host-independent TypeScript in `lib/`; `extensions/index.ts` is a thin composition entry. Derived index state lives in one content-addressed SQLite store; everything session-scoped (delivered blocks, read snapshots, visibility, recall rows, captured diagnostics, token ledger) lives in bounded per-session stores created by the composition root. No daemon, watcher or network service is started at import.

```mermaid
flowchart LR
    subgraph hostproc["Pi host process"]
        host["Host runtime<br/>session, transcript, tools"]
        ext["Extension core<br/>lib/pi composition, lib/intelligence, lib/context"]
        host -->|"hooks and tool calls"| ext
    end
    subgraph stores["Local stores"]
        cie[("CIE store<br/>blob_facts, manifests, manifest_entries")]
        sess[("Session stores<br/>delivered, snapshots, visibility, recall,<br/>diagnostics, ledger")]
    end
    ext -->|"content-addressed facts and manifests"| cie
    ext -->|"in-memory and session-file evidence"| sess
    ext -->|"bounded commands and literal search"| runner["Local tools and runner"]
    ext -->|"advisory read only, injected"| extmem["External memory boundary<br/>host-injected client port"]
    bench["Benchmarks<br/>offline arms and live harness"] -->|"same public tools and gates"| ext
    ext -.->|"proposed: evidence registry,<br/>sufficiency policy"| proposed["Proposed additions<br/>not shipped"]
```

| Container | Technology | Responsibility | Code | Deployed as |
|---|---|---|---|---|
| Pi host process | Pi coding-agent runtime | Session lifecycle, transcript/compaction, tool dispatch, trust | `extensions/index.ts` → `lib/pi/index.ts` | user machine, one process |
| Extension core / composition | TypeScript (ESM, no build step) | Registers tools/hooks, owns gates, wires providers and session stores | `lib/pi/index.ts`, `contracts/config.ts` | in-process extension |
| CIE index store | SQLite via `node:sqlite`, WAL, `user_version` schema guard | `blob_facts` (shared parsed facts) + `manifests`/`manifest_entries` (per-workspace path→hash) | `lib/code-intelligence/manifest.ts`, `indexer.ts` | local cache file, e.g. `PI_CIE_INDEX_STORE` |
| Session context stores | In-memory maps + bounded session files | Delivered blocks, read snapshots, visibility registry, recall rows/labels, captured diagnostics, token ledger (summarized, never enforced) | `lib/context/**`, `lib/telemetry/ledger.ts` | per-session, dies with session |
| Local tools / runner | Bounded child processes, literal search backend | Git probes, detected lint/test commands (trusted workspaces only), literal text search | `lib/providers/exec.ts`, `lib/intelligence/context/static-wiring.ts` | subprocesses of the host |
| External memory boundary | Injected client port, no shipped client | Advisory memory text under a fixed unverified header; writes forced off | `lib/intelligence/context/memory-boundary.ts` | host-supplied, optional |
| Benchmarks | Offline arms + live agent harness | Frozen gold, adoption/cost measurement, gate decisions | `benchmarks/`, [BENCHMARKS.md](../BENCHMARKS.md) | developer machine / CI |

## Boundaries and protocols

| Boundary | Protocol / shape | Trust rule |
|---|---|---|
| Host ↔ extension | Extension API registration, `tool_call`/`tool_result` hooks, prompt hooks | Host owns execution and trust; extension hooks fail open |
| Extension ↔ CIE store | Typed store API (`openManifestStore`, `CieIndexManager`); newer schema refused, never downgraded | Facts are derived and rebuildable; source text is never stored |
| Extension ↔ repository | Scoped reads with realpath containment; per-range hash verification | Authorization fail-closed (`lib/workspace/scope.ts`) |
| Extension ↔ command runner | Bounded, timed, captured execution; detected commands only in trusted workspaces | Repository-declared commands never run untrusted |
| Extension ↔ external memory | Injected read-only port; output labelled advisory and unverified | No writes, no shipped client, gate default-off |
| Extension ↔ handoff bundle | Host-supplied span references only (no source text), re-verified against worktree identity + revision | Cross-worktree bundles rejected; labels never upgraded (`lib/intelligence/context/handoff.ts`) |

## Proposed additions (not shipped)

- **Evidence registry** keyed by workspace/branch/revision/range/content hash, unifying delivered blocks, visibility claims and recall handles — see [data.md](../features/context-engine/data.md). Owner: `TBD`.
- **Sufficiency policy** deciding when fresh visible evidence makes a new tool call unnecessary — see [flows.md](../features/context-engine/flows.md). Owner: `TBD`.
- **Repository activity index** (local commits first) behind an experiment gate — [ADR-0019](../adrs/0019-repository-activity-and-project-change-context.md).
- **Test intelligence, verification context and semantic intelligence** behind default-off gates (`features.testIntelligence`, `features.verificationContext`, `features.semanticIntelligence`): labels/hints in the existing provider detail channel, session-scoped capture of already-produced results; no execution, no new tool, no resident server — [ADR-0020](../adrs/0020-test-intelligence.md), [ADR-0021](../adrs/0021-verification-context.md), [ADR-0022](../adrs/0022-semantic-intelligence.md).

## Open questions

- Does the visibility registry ever graduate from bounded claim to omission authority? Current decision: no ([ADR-0010](../adrs/0010-context-visibility.md)). `TBD (owner: TBD)`.
- Is a persistent evidence registry in the CIE store or a session store? `TBD (owner: TBD)`.

## See also

[System context](c4-context.md) · [Context Engine](../features/context-engine/README.md) · [ADRs 0015–0019](../adrs/0015-context-engine-six-module-architecture.md)
