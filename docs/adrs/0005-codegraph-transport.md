# ADR-0005 — CodeGraph transport

**Summary:** the CodeGraph CLI is the primary transport for `StructuralProvider`, JSON subcommands only; MCP and the programmatic API are rejected as primary.

Status: accepted for SPIKE-02; updated 2026-12-17 after worktree isolation, CLI version gating and request-local status reuse. Measured on the installed host: `codegraph` CLI 1.6.5 (global npm install), `@colbymchenry/codegraph` 1.6.7 from npm, `@modelcontextprotocol/sdk` 1.32.2, Node 26.8.1, Linux x64. Date: 2026-12-07.

## Context

`StructuralProvider` (see [Data contracts](../../contracts/DATA_CONTRACTS.md)) needs symbol search, definition/inspect with exact `file:line` ranges, callers/callees, impact, index status, freshness, structured evidence, real cancellation, cwd/root selection, concurrency and honest failure when the backend is missing. [TECHNICAL_SPEC §2](../TECHNICAL_SPEC.md) additionally requires: choose one primary transport, no coupling to the internal SQLite schema, no prose turned into fabricated edges, no auto-install, and a graceful limitation result when the provider is absent.

This record answers which transport the provider speaks, with measurements rather than documentation claims. All numbers below were taken on a disposable fixture repository in the OS temp directory: 3 TypeScript files (a real call chain `report` → `Format.Price`, an aliased import `report as renderReport`, a string-dispatched handler, a test file, and a `ROUTING_CONFIG` object literal that is not a declared symbol), 15 nodes / 25 edges; a generated 300-file variant measured the scale end.

## Candidates

1. **CLI** — `codegraph` 1.6.5 on `PATH`, one process per operation, `--json` subcommands.
2. **Private persistent MCP connection** — `codegraph serve --mcp -p <root>` over stdio, driven by the official MCP TypeScript SDK client.
3. **Programmatic TypeScript API** — `import CodeGraph from "@colbymchenry/codegraph"` (1.6.7), in-process on our runtime (`node:sqlite`, Node 22.5+).

## Measured

| Dimension | CLI 1.6.5 | MCP (stdio) | API 1.6.7 |
|---|---|---|---|
| Wiring cost to us | none; binary must be installed by the user | MCP SDK client + spawn | npm dependency in our package (plus a per-platform binary package) |
| Operations available | `query`, `node`, `context`, `callers`, `callees`, `impact`, `implementations`, `affected`, `cycles`, `files`, `status`, `sync`, `index`, `init`, `unlock` | `tools/list` returns **1** tool by default: `codegraph_explore`. Eight tools appear only with `CODEGRAPH_MCP_TOOLS=explore,search,node,callers,callees,impact,files,status`; below 500 indexed files the server caps the visible set to explore/search/node | whole `CodeGraph` class (documented facade plus lower-level primitives) |
| Structured data | JSON for `query`, `callers`, `callees`, `impact`, `implementations`, `affected`, `cycles`, `files`, `status`, and `context --format json`. `explore` and `node` are **prose only** (`--json` is rejected: `error: unknown option '--json'`, exit 1) | **none**: every tool returns one text content block, `structuredContent` is `null`, `isError` absent. With the allowlist set, `codegraph_search` still answers `**Search Results (3 found)** …` markdown | objects: node records; `getCallers`/`getCallees` return `{node, edge}`; `getImpactRadius` returns `{nodes, edges, roots, truncated}`; `buildContext(..., {format:"json"})` returns a JSON **string** |
| Exact ranges | per node `startLine`, `endLine`, `startColumn`, `endColumn`, `signature`, `id`, `kind`, `qualifiedName`, `filePath`; `callers`/`impact` edges carry `line`, `column`, `metadata.confidence`, `metadata.resolvedBy`, `refName` | prose ranges only (`src/fmt.ts:8`, `price:2`) | same node fields as the CLI; edges carry `line`, `column`, `metadata` |
| Cold | `init` 3 files 512 ms (index phase 210 ms); 300 files 727 ms | connect 163 ms, first `explore` call 246 ms | `open` 119 ms; `init` 107 ms + `indexAll` 264 ms (300 files) |
| Warm p50 (n=12 CLI, n=10 MCP/API) | `status` 176 ms, `query` 97, `callers` 99, `callees` 96, `impact` 99, `explore` 174 | `explore` 4.5 ms, `search` 2.7 ms | `searchNodes` 0.17 ms, `getCallers` 0.5 ms, `buildContext` 12.3 ms, `sync` 66–81 ms |
| Cancellation | kill the child: SIGTERM ends the process, which has no child tree, and no orphan remains. A kill during `index` can leave `.codegraph/rebuild.pid` and `.codegraph/writer.pid`; the *next* `index` clears them. Until then `status` reports `rebuildInProgress: true`, `state: "indexing"` and queries print `⚠ An index rebuild … is running in another process` while still answering | client abort sends `notifications/cancelled`; the call fails with `McpError -32001: AbortError` and the server stays healthy. The daemon is **not** cancelled | `indexAll({signal})` honours `AbortSignal`: resolves `{success:false, errors:[{message:"Aborted"}]}` in 20 ms. Read calls are synchronous, so they cannot be interrupted and need no signal |
| cwd / root | `-p <path>` for query-family commands (a second positional argument is an error: `too many arguments for 'query'`); `status`/`sync`/`index`/`init` take a positional path; a directory or a file is accepted as `-p`; without a path it walks up from cwd to the nearest indexed project | `-p` at spawn plus a per-call `projectPath`; switching roots served the right index every time (worktree A `src/fmt.ts` vs worktree B `src/format.ts`, no mixing) | explicit path per `open`; `isInitialized(path)`, `findNearestCodeGraphRoot(path)`, `getDatabasePath(path)` exported |
| Concurrency | two parallel queries: 105 ms total, both correct (independent processes) | two parallel calls: 8.8 ms total, both correct | two parallel `buildContext`: 14 ms; a CLI `index` in another process succeeded while the API held the project open |
| Missing index | `query`/`callers` exit **1**, stdout empty, stderr `✗ CodeGraph not initialized in <dir>`; `status --json` exits **0** with `"initialized":false` | returns prose "The project at … isn't indexed with codegraph …", `isError` **undefined** (not an error) | `CodeGraph.open()` throws `CodeGraph not initialized in <dir>. Run init() first.` |
| Stale after external edit | new symbol invisible to `query` until `sync`; `callers`/`impact` warn on stderr (`⚠ src/format.ts changed on disk after it was last indexed …`) while stdout stays valid JSON; `status --json` gives `pendingChanges.modified` | auto-syncs: the watcher made a new symbol visible within 500 ms, writing `daemon.log`, `daemon.pid`, `daemon.sock`, `writer.pid` into `.codegraph` | new symbol invisible until `sync`; `getChangedFiles()` reported `modified:["src/fmt.ts"]`, `pendingFiles` empty |
| Delete / rename | stale nodes and stale paths are served silently by `query` (no warning, exit 0) until `sync`; only `status --json pendingChanges.removed` reports the deletion | auto-sync | `getChangedFiles()` reports `removed` |
| Backend absent | spawn fails with `ENOENT` (-2), no stdout | same `ENOENT` | not applicable (library) |
| Daemon / leftover processes | **none** spawned by any CLI command run; a CLI query does cooperate with an existing daemon (an edit made while an MCP daemon watched was already synced: `pendingChanges` 0/0/0) | a detached daemon pair survives client close (`.codegraph/daemon.sock`, logged idle timeout 300000 ms) and later clients attach to it instead of spawning | none; in-process |
| Two worktrees, different contents at the same relative path | each worktree keeps its own `.codegraph`; cross-queries returned `[]` (no mixed nodes); an unindexed copy says `not initialized` | separate indexes per `projectPath`, correct results, no mixing | per-path |

Payload sizes of the CLI on the small fixture: `status --json` 928 B, `query --json` 1,765 B, `callers --json` 1,917 B, `impact --json` 4,453 B, `explore` prose 1,031 B.

## Decision

**The CLI is the primary transport.** It is the only candidate that delivers structured evidence with exact `file:line` ranges for every operation `explore` needs, real cancellation (kill the owned child), no daemon or leftover process, and honest failure (`exit 1` + stderr; `status --json` with `initialized:false`) without adding a runtime dependency. Its warm latency (96–176 ms p50 per operation here, 0.5–0.7 s cold) is inside the retrieval budget of [TECHNICAL_SPEC §3](../TECHNICAL_SPEC.md), and a single 300-file index stays under a second.

Rejected as primary:

- **MCP**: default surface is one prose tool; even with `CODEGRAPH_MCP_TOOLS` widened, no tool returns structured data, so `callers`/`impact` edges would have to be parsed out of markdown — exactly the fabrication the spec forbids. It also keeps a detached daemon, socket and pid files alive after the caller returns, and reports a missing index as a normal (non-error) answer. It stays the fastest transport (2.7–4.5 ms warm) and would be the fallback if latency ever became binding.
- **Programmatic API**: richest and fastest in-process, and the honest choice if we were willing to make CodeGraph a dependency of this package (per-platform native package, `node >= 22.5`, version lock-step with the index it opens). It is not simpler: it adds install/upgrade surface and a second engine version next to the user's CLI, and its sync reads are uninterruptible. Recorded as the alternative to revisit if the CLI's per-call process cost is measured as a problem on large monorepos.

Rule for the provider: **JSON subcommands only**. `explore` and `node` prose is never parsed into edges; our own `explore` composes evidence from `query`, `callers`, `callees`, `impact`, `context --format json`, `files --json` and local file reads.

## T11 measured note (CLI vs in-process vs daemon)

Measured 2026-12-16 on temp copies of six cached repositories (express, fastify, hono, nest, vitest, self) with installed `codegraph` CLI 1.6.5 and temp-installed `@colbymchenry/codegraph` 1.6.7; full data in `benchmarks/engine-probe/PROBE.md` and `report.json`. This note records evidence without changing the decision below.

- **Latency.** CLI provider warm p50 was 676.8–1303.1 ms for `search`, 659.8–1551.8 ms for `relationships`, 703.9–1486.0 ms for `impact` (the pre-fix failure path) and 2033.3–4160.3 ms for an explore-like sequence; direct CLI `impact -j -d 2 -f <file>` was 211.0–424.1 ms. In-process warm p50 was 0.4–6.3 ms for `search` (0.7–7.2 ms for a second search), 0.1–0.3 ms for `getCallers`, 0.1–36.3 ms for `getImpactRadius`, 13.7–33.0 ms for `buildContext`; library import was 61.5–138.5 ms, `indexAll` 3.8–23.7 s, one-file `sync` 678.8–3323.8 ms, with worker max RSS 331.3–1203.0 MiB.
- **Status-spawn overhead.** Every provider search/relationships/impact call spawns `status --json` first. The warm loop recorded 44 spawns per repo; 24 of them were `status` spawns consuming 11.4–26.7 s of the 15.9–32.3 s total (about 71–83%). One explore-like sequence (search, search, relationships, impact) cost 8 spawns: `status, query, status, query, status, callers, status, impact`. Caching or removing the per-call status probe is the largest CLI latency lever.
- **Dependency cost.** Installing `@colbymchenry/codegraph` 1.6.7 for one platform added 298 MiB across 2,032 files (312,124,230 bytes on linux-x64): one 35.9 MiB native `.node` kernel, a 121 MiB bundled Node runtime and 68 WASM grammar files (118 MiB). License is MIT, no install scripts, six optional platform packages, no published `engines` field while upstream source declares `node >=20 <25` and uses `node:sqlite` (practical floor Node >=22.5). ESM import exposes only a CJS default export (`default.CodeGraph`).
- **Accuracy.** 23/24 compared query sets matched exactly between CLI and in-process library (all search symbol/path/range matches on the common set, all callers and all impact sets on 6/6 repos); the sole difference was a top-5 ranking boundary in Hono `search2` under the 1.6.5/1.6.7 version skew.
- **Daemon/MCP limitation.** Even with `CODEGRAPH_MCP_TOOLS` widened, every MCP tool returns prose markdown only: `content[0].type = "text"`, no `structuredContent`, no `isError`, not JSON-parseable. Default surface is one tool (`codegraph_explore`). It is warm-fast (search p50 2.2–27.3 ms after a 661.2–1384.9 ms cold call; attach/initialize 225.1–429.0 ms) but requires a detached daemon with socket/pid/log/watcher lifecycle (default 300 s idle) and left `daemon.log` behind in every repo copy; it still cannot replace structured JSON evidence.
- **Provider impact defects fixed.** CLI 1.6.5 prints top-level `impact.affected` entries without `id` (the id is in nested `definitions[].affected`), which made `ImpactPayloadSchema` reject every affected payload as `invalid-response`; the provider now normalizes only the missing top-level id (matching the nested id when present, otherwise a deterministic fallback) and keeps strict schema validation for all other fields. CLI 1.6.5 also has no `-l` option on `impact`, so the provider no longer passes it and applies `limit` locally, reporting `impact-truncated` when the cap cuts entries.
- **Packaging decision (updated 2026-12-17): optional worker deferred.** The existing CLI decision and fallback stay unchanged. Adoption of an optional in-process library worker is not part of this change: it would add a 298 MiB per-platform native/WASM bundle, higher process memory, an experimental `node:sqlite` floor, CJS default-only interop and version lock-step with the index. The follow-up below records the status-reuse work already done and the task-level evidence still needed before revisiting the worker. The daemon/MCP path remains rejected as primary because it returns prose only.

## 2026-12-17 implementation update — worktree ownership, version gate and request-local status

The CLI remains the primary/default transport; no new engine or runtime dependency was added. Three provider-layer changes were implemented and independently verified against the support boundaries above:

- **Per-worktree ownership and managed storage (T1).** Every sibling or nested linked worktree is checked against its exact canonical root and live `.codegraph` binding, never an ancestor's index. New lazy-init indexes can live in a central managed store keyed by repository identity plus worktree root, with per-key locks, SQLite-serialized stale-lock claim transitions, identity metadata and conservative manual GC. Existing real local index directories stay local; foreign or replaced links are refused. This is isolation and lifecycle handling, not database deduplication or a measured disk/time saving. The protocol assumes a local POSIX-like filesystem and cooperating current-protocol writers; mixed-version writers and nonlocal filesystems were not tested.
- **Running-CLI version gate (T2).** `MIN_CODEGRAPH_VERSION=1.6.5`, with `1.6.7` preferred/tested without raising the floor. Compatibility uses `status --json` `version` (running CLI), never `index.builtWithVersion`; `open`/doctor fall back to `--version` only when status omits a version. Old, invalid or unknown running versions cannot authorize `init`/`sync` and produce typed outcomes with found/minimum/upgrade guidance while native text/filesystem fallback remains usable. Doctor, open results and benchmark preparation report CLI/index compatibility diagnostics where available. The installed CLI in this slice was 1.6.7; 1.6.5 floor behavior is fixture/contract-tested, not a second installed binary.
- **Request-local status reuse (T3).** A warm `open → search → relationships → impact` chain reuses one validated ready, version-bearing status instead of probing before each step. State is scoped to the logical request (signal plus workspace/session/branch/call scope), never shared across fresh requests or stored globally. Reuse rechecks live `.codegraph` binding identity, workspace source-metadata freshness and the provider mutation epoch; init/sync invalidate before and after the operation, and overlapping probes have monotonic publication ordering. Non-ready, failed, unparseable, unversioned and query-only unknown paths still take fresh-probe/S3 behavior. Source/binding freshness scans add cost and are included in the measured `open` times. No graph query/result cache, TTL or daemon was introduced.

Measured provider-chain comparison on pinned Fastify, Hono and Vitest repositories (CLI 1.6.7, same baseline `29f5d6d` vs candidate `1313bdb`, interleaved 5-sample order, parity unchanged 5/5 per repo, index digests unchanged; details in `benchmarks/engine-probe/PROBE.md` §7 and `provider-chain-report.json`):

| Repo | Baseline p50 | Candidate p50 | Status spawns | Total spawns |
| --- | ---: | ---: | ---: | ---: |
| fastify | 4491.96 ms | 2080.61 ms | 20 → 5 | 35 → 20 |
| hono | 4952.81 ms | 2367.82 ms | 20 → 5 | 35 → 20 |
| vitest | 8142.37 ms | 3208.60 ms | 20 → 5 | 35 → 20 |

These are provider-chain microbenchmark results, not evidence of fewer agent turns, tokens or task passes. An optional persistent in-process CodeGraph library worker would address the remaining per-operation spawn cost (T11 measured warm library queries at sub-40 ms and 23/24 exact compared query sets, vs a 298 MiB per-platform package and up to 1203 MiB max RSS), but it is deferred: the CLI chain already removed repeated status spawns with no new dependency, and no task-level benchmark shows that remaining structural-query latency is decisive. Revisit it only as an explicit opt-in worker with a CLI fallback if such task-level evidence identifies that bottleneck.

## Freshness

`query` alone cannot be trusted: it serves deleted and renamed symbols and old paths silently. Before a graph query that will produce evidence:

1. `status --json` (one call, ~176 ms). Treat the index as usable only when `initialized` is true, `index.state` is `complete`, `rebuildInProgress` is false and `pendingChanges` is 0/0/0. Within one logical request, a validated ready version-bearing snapshot may be reused only after live binding/source freshness checks and mutation-epoch validation; fresh requests and non-ready/unknown-version paths still make a fresh status call as described above.
2. If any of those is false, run `sync <root>` within the request deadline, re-read `status --json` once, and use the second answer. A `sync` that fails, times out or leaves pending changes marks the evidence `freshness: "stale"` and adds a limit; it never blocks the answer.
3. Stale `rebuild.pid`/`writer.pid` from a cancelled `index` look like a rebuild in progress. Since the pid may be dead, treat "rebuild in progress" as staleness, not as an error: `sync`/`index` recovers, and the next index clears the markers.
4. Independently of the index, verify every returned range against the current bytes on disk (existence, line count, content hash) before it becomes a `SourceRef`; a mismatch downgrades that hit to stale and is re-resolved or dropped.

## Consequences

- One short-lived process per operation; no shared state of ours, nothing to leak. `close()` has nothing to release.
- Secrets/credentials: none used, and no credential file is read. Unrelated notices (for example an update notice) can appear on stderr; they are never parsed as evidence, and a field is only trusted when the JSON payload carries it.
- The backend is optional: missing binary (`ENOENT`), missing index (exit 1) and unsupported operations become typed `unsupported`/limitation results with the filesystem as fallback evidence, never an empty "no matches".
- Output contracts must be pinned by tests. The JSON shapes we depend on are asserted in `tests/integration/codegraph/` and a shape change fails those tests instead of silently degrading evidence.
- Versions matter: the CLI writes an index with `builtWithVersion`; `status --json` exposes `reindexRecommended`, so a version skew can be surfaced instead of guessed. `isIndexStale()` from the API layer was observed true even on a clean open, so it is not used for that judgement.
- No `consistentSnapshot` capability: neither the API reference nor the CLI help documents a snapshot or export, so seeding or sharing an index between worktrees is unsupported; each worktree indexes its own root.
- Root selection is explicit: we always pass an absolute path (`-p` for query-family commands, positional for `status`/`sync`/`index`/`init`) and set the child cwd to the workspace root, because the two families accept paths differently. Linked worktrees verify both the CLI `projectPath` and live `.codegraph` binding against their exact canonical root; managed storage is configured as described in [TECHNICAL_SPEC §5](../TECHNICAL_SPEC.md).

## StructuralProvider mapping

| Method | Honest implementation | Notes |
|---|---|---|
| `capabilities()` | `search: true, inspect: true, relationships: true, impact: true, sync: true, consistentSnapshot: false, cancellation: true`; `languages` from `status --json languages` | capabilities describe the observed surface, not the vendor's language list |
| `open()` | resolve root, `status --json`, classify `missing` / `dirty` / `ready` / `degraded` / `failed` | never initializes the project on its own |
| `search()` | `query --json -p root <term> -l <limit>`, map node records, verify ranges on disk | exact symbol and literal-name hits only |
| `inspect()` | `query --json` resolution + read the file's current bytes ourselves (`node`'s prose is not parsed) | source bytes come from the filesystem, not the graph |
| `relationships()` | `callers --json` / `callees --json`; edges only from the `edges` array (`kind`, `line`, `column`, `metadata.confidence`, `metadata.resolvedBy`) | `truncated` → `completeness: "partial"`; `ambiguous` → `confidence: "ambiguous"` |
| `impact()` | `impact --json`, map `affected` nodes and `edges` | `affected` records carry `startLine` only (no `endLine`), so impact refs are symbol-level, and `truncated`/depth limits are always reported; never "complete impact" |
| `status()` | `status --json`: `initialized`, `lastIndexed`, counts, `pendingChanges`, `rebuildInProgress`, `index.state`, `reindexRecommended`, parse-error counts | exit 0 even when uninitialized |
| `synchronize()` | `sync <root>` bounded by the deadline; re-read `status --json` for before/after counts | exit code is the outcome; `exit 143`/kill is `cancelled` |
| `close()` | nothing owned; mark closed | no daemon, no lock |

Not honestly implementable from this transport, so they stay typed `unsupported`: `consistentSnapshot`; any "complete graph impact" claim; any cross-worktree index sharing; `explore`/`node` prose as a source of edges. `implementations`, `affected` and `cycles` exist in the CLI but are not `StructuralProvider` methods and are left to a later task.

## Not verified

- Behaviour on the Windows and macOS builds, and on non-Node host runtimes (only the Linux x64 CLI and Node 26.8.1 were exercised).
- Very large repositories (the scale probe stopped at 300 files / 950 nodes).
- Whether a killed `index` can leave a database that needs `codegraph unlock`; every kill here recovered with a plain reindex, and `.codegraph/*.pid` markers were the only residue.
- Concurrency against a single root at high parallelism (only two simultaneous calls were measured).
- CodeGraph versions other than CLI 1.6.5 / package 1.6.7; the JSON shapes are asserted for 1.6.5 only.
- The `CODEGRAPH_MCP_TOOLS` allowlist is a vendor-internal environment variable, documented here only as an observation; the MCP surface could change without a major version.
- Telemetry: the CLI has a telemetry setting (`codegraph telemetry`) that was left untouched; whether a first run prompts for it was not observed because `init -y` produced none.

## Alternatives

- **Wrap both CLI and MCP and pick per call**: rejected for now; two transports double the surface to test for a latency gain that is not yet measurable inside a retrieval budget.
- **Make the programmatic API the primary transport and ship it as an optional peer**: viable later; it would need explicit user opt-in to install CodeGraph, a version pin shared with the CLI index, and it would still need the CLI for `status`/`sync` fallback.
- **Read `.codegraph/codegraph.db` directly**: rejected outright; the spec forbids coupling to the internal SQLite schema.
- **Parse `explore`/`node` prose into edges**: rejected; undetectable breakage would surface as fabricated evidence.
