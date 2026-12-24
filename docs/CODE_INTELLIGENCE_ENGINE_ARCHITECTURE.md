# Code Intelligence Engine (CIE) — native code-intelligence architecture

> Positioning: CIE is the native **Code Graph / evidence pillar** of the **Context Engine**
> (see [`CONTEXT_ENGINE_RESEARCH.md`](CONTEXT_ENGINE_RESEARCH.md)). The Context Engine also covers
> knowledge/memory, static analysis, project/change context, context selection/routing, and a
> verification gate; **Engram is the designated Knowledge Base/memory backend** (setup:
> [`ENGRAM_KNOWLEDGE_BASE.md`](ENGRAM_KNOWLEDGE_BASE.md)), while CIE is the first-party
> code-evidence provider.

Status: **implemented and shipped as the only active structural engine**.
`providers.structural: "cie"` is the shipped default; `"none"` composes no structural provider.
The legacy provider is retired (dormant in-tree modules, no composition, no fallback path).
A config layer still naming the removed provider value is invalid: resolution discards that
layer whole, startup warns naming the rejected field, and `doctor` reports the discard
(`config discarded: <layer> config <path> (<code>)`) — never echoing the removed value, and
never modifying the config file. Valid `cie`/`none` selections stay silent.
Companion documents: [`BASH_EXPLORATION_PATTERNS.md`](BASH_EXPLORATION_PATTERNS.md) and
[`SEARCH_BENCH_OPTIMAL_USAGE.md`](SEARCH_BENCH_OPTIMAL_USAGE.md).

## 1. Executive summary

- **Why build:** the measured bottleneck is getting *the few relevant facts* (import/export
  statements, resolved specifiers, binding origins across re-exports, ordered flow edges, test
  imports) in one/few turns. Bash and the original `search` exposed 11–175 KB to answer tasks
  whose gold facts are ~0.15–1.6 KB (`docs/SEARCH_BENCH_OPTIMAL_USAGE.md`). The required
  contract: direct-vs-via-re-export resolution, verified labels, honest coverage — in one
  bounded call.
- **Shipped design:** a **hybrid, first-party evidence layer (“Code Intelligence Engine (CIE)”)**,
  composed for production `search`/`explore` as follows:
  1. **Fast syntax/statement tier** over the multi-language AST grammar stack (`@ast-grep/napi`
     plus WASM/custom grammars): declarations, complete `import`/`export` statements, specifiers,
     bindings, calls/references, test annotations.
  2. **Semantic resolution tiers per language:** a pure JS/TS import/export resolver (package
     `exports`/`__vitest_source__`-style maps, tsconfig paths, re-export chains, direct-vs-via
     partitions) and a multilang resolver graph for Python/Rust/Go/Java/C/C++/C#/Ruby/Lua/Bash/
     PHP and SFC grammars; JSON/YAML keys are terminal-unsupported for relationships and stay
     honest. Labels separate `verified-origin` / `verified-syntax` / `textual-candidate`.
  3. **Content-addressed local cache + per-worktree manifests on SQLite (`node:sqlite`, WAL)**:
     parsed facts keyed by blob hash; manifests per worktree/HEAD/dirty state; shared across
     worktrees/branches; freshness verification against current bytes.
  4. **Lazy session index manager:** no processes/watchers at import time; the first structural
     call opens the isolated content-addressed store; session release closes it.
  5. **One query tool surface** (`search`, query-primary) with task-shaped evidence operations and
     truthful coverage/pagination; `read` remains; Bash remains for build/test/scripts/git.
  6. **Context Engine production wiring:** Pi composition wraps the CIE provider with the
     Context Engine structural adapter (`lib/intelligence/context/engine.ts`). Each structural
     call derives a Context Plan (task kind, operations, budgets from role/model profile), then
     runs the returned CIE evidence through the verification gate against current bytes.
     Supported evidence is delegated byte-identical with omitted defaults; contradicted or
     unverifiable evidence is downgraded to `partial` with a named `context-engine:` limit.
- **Not chosen:** Dolt/DoltLite/Offshoot as the primary store (see §5), pure vector
  DB/embeddings retrieval (complement only, gated), a world-class compiler/type checker for
  every language, or a mandatory global daemon.
- **Language decision:** TypeScript per ADR-0001/ARCHITECTURE constraints, reusing the native
  grammars (`@ast-grep/napi` optionalDependencies) and `node:sqlite`. Optional measured Rust
  hot cores are allowed under ADR-0014 (benchmark gate, TS/text fallback, no mandatory build).

### Current evidence

- Offline gold comparison: CIE matches gold relations (55 gold cases / 193 relations at
  recall/precision 1.00 in the tracked comparison) and 13 real repositories at 1.00 on the
  measured relations; see `benchmarks/reports/` for the tracked reports. Language coverage
  gaps outside the shipped grammars are explicit `unsupported`/partial outcomes, never a
  fallback provider.

## 2. Requirements and constraints

### Functional (from tasks and evidence)

1. **Software-development task classes** (see `SEARCH_BENCH_OPTIMAL_USAGE.md` §1):
   explain flow/architecture; inventory/re-exports; direct callers/rename impact; refactor
   impact partition by resolved import specifier; callers across re-export chains; composite
   relations+flow+tests; implement/refactor/debug context.
2. **Precise facts, not dumps:** declaration lines, complete statements, edges, path sets,
   specifier/origin partitions, test import/alias proof, bounded `context` excerpts on demand.
3. **Languages:** multi-language syntax tier (JS/TS/TSX/JSX, Python, Rust, Go, Java, C/C++,
   C#, Ruby, Lua, Bash, YAML/JSON, PHP, Vue/Svelte/Astro/Razor, ArkTS) with per-language
   honest tiers; relationship resolution is native where a resolver graph exists and a typed
   `unsupported` elsewhere.
4. **Worktrees/multi-session/cross-cwd:** multiple Pi sessions may share a cwd, use different
   linked worktrees of one repo, or reach other approved repositories via `workdir`/scope.
   Bash and edits do not register roots; a workspace enters the index manager lazily on its
   first structural call, and proven mutations afterwards note that primed workspace only.
   Indexes stay fresh, isolated, and reused safely (per-worktree manifests in one shared
   store keyed by repo identity, content-addressed facts shared by blob hash; a changed
   on-disk HEAD invalidates a cached snapshot even when ctx tokens are stale). The full
   scenario matrix lives in [`CIE_WORKSPACE_SCENARIOS.md`](CIE_WORKSPACE_SCENARIOS.md).
5. **Output contract:** workspace-relative paths, byte-verified ranges, explicit
   `verified-origin` vs `textual-candidate`, total/nextOffset/limit honesty, decisive
   `complete-within-scope` stop signal; never silent stale or false complete.
6. **Compatibility:** `search` stays query-primary and base tools unchanged; omitted-option
   defaults stay byte-identical; no prompt bloat/renaming promotion without evidence.

### Non-functional constraints / existing decisions

- **Single package, single extension entry** and Node `>=22.19.0`; no package install scripts.
  Native artifacts follow the existing **optionalDependencies** precedent (`@ast-grep/napi` +
  `lang-*` optional packages, lazily loaded, absent-tolerant; WASM grammars lazy-loaded per
  grammar, absent-tolerant with a named gap).
- **Architecture ADR constraint:** `docs/ARCHITECTURE.md` keeps all first-party implementation
  TypeScript; Rust hot cores need ADR-0014's measured gate (ADR + owner approval, benchmark
  vs the TS reference, optional prebuilt artifacts, TS/text fallback).
- **Storage already in-tree:** `node:sqlite` `DatabaseSync` with WAL, busy_timeout, FK; no
  `better-sqlite3`/SQLite CLI dependency. CI uses apt `ripgrep` + `fd-find`.
- **Extension lifecycle:** no processes/watchers at import time; defer to tool/session events;
  idempotent shutdown; own children only; sealed registry; foreign locks/dirs fail closed.
  The CIE index manager owns its isolated store (`PI_CIE_INDEX_STORE` env or the cache
  convention) and never touches any other provider's index directory.
- **Authorization:** `contracts/workspace.ts` identity = canonical checkout root +
  `gitCommonDir`; `AuthorizedScope.readRoots` is the only read grant. Indexing respects
  scopes/symlink guards; no scanning home/untrusted roots. A Context Plan never widens scope.

## 3. What the Bash/Bench evidence tells us to build

Summarized from `docs/BASH_EXPLORATION_PATTERNS.md`:

- **Dominant primitives:** `grep -rn` broad/targeted (with pipelines/filters), glob/`for`
  loops to dump files, `sed`/`cat`/batch range reads, inline Python/Node classifiers for
  imports/specifiers, and Codemode search loops when results look truncated/distrusted.
  Builds/tests/git must stay Bash.
- **What was missing in the original tools:** statement-aware multiline imports/exports;
  binding origin across re-exports/package exports; ordered flow/edge evidence; test
  import/alias proof; precise path sets; decisive coverage/caps/next offsets; routing for
  specifier strings and identifier lists; compact task-shaped output with noise removed.
- **Failure amplification:** an unreliable cap/footer turns one search into 57 nested searches;
  reference-only results turn one question into 49 reads; broad grep + inline classifiers
  appear when imports/exports are not first-class data.

## 4. External landscape — what to reuse/borrow, not copy

| Approach | Representative systems/studies | Strength | Limitation for our target | Decision for CIE |
|---|---|---|---|---|
| Syntax/fast tier | tree-sitter, ast-grep/SGQL, Infigraph (tree-sitter + ANTLR), Travsr, ClickHouse Loom (fast tier every commit + SCIP changed files) | Multi-language fast parsing, statement/AST extraction, works without compiler | No name/binding resolution by itself; grammar gaps/cold loads | **Adopted as tier 1** via existing `@ast-grep/napi` grammar stack + WASM/custom grammars; statements/defs/imports/exports first |
| Precise compiler/index tier | SCIP/LSIF (Sourcegraph), LSP (tsserver, rust-analyzer), language services, package-export resolvers | True definitions/references/import bindings; handles aliases/re-exports/type-only | Per-language tooling/build, staleness/versioning, install weight, unsupported/broken builds | **Adopted per language incrementally** as pure resolvers (JS/TS + multilang graph); labels stay honest when unavailable |
| Full code graphs/fact DBs | CodeQL, Glean, Kythe, Joern CPG; CodexGraph/REPOGRAPH/CodeRAG-Bench/CAST | Rich relations, Datalog/CPG queries, graph context boosts RAG | Heavy storage/build, language-specific schemas, overkill for local extension | Borrow schema/provenance ideas; not the engine; CPG/taint later if needed |
| Trigram/text search | Zoekt (positional trigrams), ripgrep | Huge fast regex/literal search across languages; no per-language setup | Lexical only; not semantic/origin-aware | Keep ripgrep as the live text provider; optional native text index only if measured |
| Embeddings/vector/GraphRAG | CodeRAG-Bench, CAST, CodexGraph, REPOGRAPH | Fuzzy discovery, docs/conventions, semantic similarity | Not source-of-truth for exact bindings/ranges/freshness | **Later complement** for conceptual queries; exact graph/text first, labels/confidence mandatory |
| Incremental computation | rust-analyzer + Salsa (red-green incremental databases), VFS snapshots | Recompute only affected facts; immutability/snapshots | Rust-specific/Salsa dependency; semantic model complexity | Borrow **immutable parsed facts + content hashes + dependency invalidation**; TS-first scheduler |
| Incremental DB/storage | SQLite WAL/FTS5, sqlite-vec; DoltLite, Offshoot, Dolt, LMDB, RocksDB, redb, SlateDB | Mature local ACID or specialized retrieval/versioning | See §5 | **SQLite + content-addressed manifests**; revisit only with benchmarks |

Key takeaway: **hybrid tiers win** — cheap syntax/text everywhere plus resolver-accurate
resolution only where supported; do not choose a single monolithic graph or pure embeddings.

## 5. Storage and worktree-versioning analysis

### Problem context

- Source code is versioned by **Git** and isolated by **worktrees**. The index is derived
  data, rebuildable from source; Git branches merge source, not index facts.
- Requirements: share parsed facts for unchanged blobs across worktrees/branches; know which
  file set is visible in a worktree (HEAD + dirty/untracked, ignored rules); update changed
  blobs incrementally; verify current bytes before returning ranges; keep operations fast
  and memory bounded.

### Shipped store

**SQLite (`node:sqlite`) with content-addressed parsed-fact cache + per-worktree manifests**,
under the isolated CIE store path, keyed by repo identity/worktree root:

- `blob_facts` keyed by `blob_hash` (content hash + parser version + language): symbols/
  declarations, complete import/export statements, references/calls, diagnostics/limits.
  These facts embed source-derived text (full statement/declaration/call slices,
  plus signatures/identifiers/paths), so the store holds
  source-derived text and must be treated with the same sensitivity as the indexed
  sources — it is not a hashes-only store. Sharing means *committed* facts are reused
  on later loads/refreshes; concurrent cold worktrees may both parse the same blob
  once before either commits, then dedupe to one fact row at commit. Multi-language
  facts persist in this same store (slice 4): parser `cie-multilang-syntax`/`v1`,
  kind `multilang:<grammar>:<tier>` carrying the grammar's static honesty tier
  (`verified-syntax`/`delegated-ast`/`textual-partial`); the provider's
  `attachMultilang` serves a validated hit without loading the backend or
  reparsing, persists `ok` facts and `parser-failure` facts honestly as failures,
  never persists `grammar-unavailable`/textual-candidate fallbacks (re-derived per
  build), and names corrupt/tier-mismatched or over-large (`payload-too-large`,
  8 MiB default) payloads as gaps with an honest reparse fallback. JS/TS facts
  keep their existing `cie-syntax`/`v1`/`syntax` key shape, untouched.
- Manifests per workspace/worktree mapping visible path → blob hash + mtime/size fast path;
  changed dirty/untracked files tracked by stat/hash checks. Worktrees/branches share
  `blob_facts`; a new manifest is cheap.
- Query plan: resolve authorized scope → select manifest entries → join blob facts → filter/
  rank → verify current file content hashes for emitted ranges → render minimal evidence.
  Deletion/rename handled by manifest generation.
- Storage stays behind a small internal store interface so a future Rust core could use
  SQLite via rusqlite, LMDB/redb, or DoltLite without rewriting retrieval/query layers.

Alternatives evaluated and rejected for the core (see git history / §12 sources):
**DoltLite** (pre-1.0 format, own storage semantics), **Offshoot** (external Go binary/daemon,
no merge), **Dolt** (server/MySQL weight), **libSQL/Turso** (cloud/sync unnecessary),
**DuckDB** (analytics, poor row writes), **LMDB/RocksDB/redb/SlateDB** (no SQL suitable for
the TS-first path; revisit only inside a measured Rust core), **vector-only stores** (not a
source of truth for exact bindings/ranges/freshness).

## 6. Shipped CIE architecture

```
Pi sessions / tools (search, explore, read, edit, bash hooks)
            │
            ▼
  Context Engine structural adapter (plan per call + verification gate over evidence)
            │  wraps, production-composed in lib/pi/index.ts
            ▼
  Workspace & Root Manager  ── identity(root + gitCommonDir), worktree discovery, scopes,
            │                  lazy root registration on first structural call
            ▼
  CIE index manager (lazy, session-scoped) ── scheduling, debounce, cancellation,
            │    manifest refresh reusing stored facts, own children only
            ├───────────────┐
            ▼               ▼
  Syntax fact extractor   Semantic resolvers (JS/TS pure resolver; multilang resolver graph;
  (AST/WASM/custom        re-export chains, binding origins, direct-vs-via partitions)
   grammars; statements/
   imports/exports/defs/
   calls/tests)
            └───────┬───────┘
                    ▼
          Fact store + manifests (SQLite WAL; blob-hash facts; worktree manifests)
                    │
                    ▼
          Retrieval pipeline (intent, structural/textual/knowledge rounds, expansion,
           byte verification, selection, honest coverage) + Context Engine verification
                    │
        ┌───────────┴───────────┐
        ▼                       ▼
  search tool (query UI)   ripgrep text / read / Bash
```

### Components

1. **Workspace/root manager**
   - Canonical root + `gitCommonDir` identity (`lib/workspace/identity.ts`), HEAD/branch
     provenance, worktree parsing (`.git` file/gitdir/common dir), scope/read-root validation.
   - Roots register **lazily on first structural use only**: the manager opens a workspace
     when a search/open/synchronize names its root. Bash cwd, edits, and reads do **not**
     register roots (mutation notes after T2 reach only workspaces already primed by a
     refresh). No scanning outside authorized roots/trust gates.
   - One default shared store under the CIE store convention (path configurable via
     `PI_CIE_INDEX_STORE` override or a manager `storePath`), not a fixed whole-machine path;
     fail-closed on foreign/invalid slots. There are **no per-root leases or epochs**:
     cross-session coordination is SQLite WAL + `busy_timeout` + `BEGIN IMMEDIATE`
     transactions plus the per-manifest revision counter in the store. A cached snapshot
     is gated by the on-disk HEAD token (branch switch/commit rebuilds) and, when
     manager-backed, by the manager's pending/refreshing/stale state and store revision.

2. **Syntax fact extractor (fast tier)**
   - Multi-language grammar registry: `@ast-grep/napi` JS/TS + multilang grammars, plus
     real tree-sitter **WASM** grammars (lazy-loaded once per grammar/process, honest
     unavailable gaps) and custom file-level grammars (JSON/YAML keys and similar).
     Grammar-unavailable/parser-failure files become named gaps, never throws.
   - Extract per file/blob: declarations/symbols (name, kind, range, signature, exported
     flag); complete `import`/`export` statements (specifiers, aliases, default/namespace/
     type-only, re-export flag, syntactic target kind); call/reference sites; test hints;
     diagnostics/limits for honest output. Byte ranges and exact source slices are preserved;
     heuristic recovery is labelled `textual-candidate`/`inferred`, never `verified`.

3. **Semantic resolution (precision tier)**
   - JS/TS: pure resolver over syntax facts + workspace snapshots (package `exports`
     string/conditional/pattern, `main`/`module`, self-reference, simple tsconfig
     paths/baseUrl, binding/re-export/star tracing with cycle/conflict labels).
   - Multilang: resolver graph over multilang facts for Python/Rust/Go/Java/C/C++/C#/Ruby/
     Lua/Bash/PHP and SFC grammars (Vue/Svelte/Astro script blocks delegate to TS/JS):
     exports/imports/re-exports, bindings, callers/importers/tests. Dynamic constructs are
     partial/unresolved; JSON/YAML relationships are terminal `unsupported` by design.
   - Every edge carries provenance/confidence; unresolved candidates stay separate; the
     answer never claims completeness when resolution is missing for the queried binding.
   - Flow/impact derive ordered edges for known patterns and resolved bindings; dynamic
     dispatch lists candidates + limitations rather than fabricating order.

4. **Index coordinator / freshness engine**
   - **Startup:** no import-time processes/watchers; the session index manager opens lazily
     on first structural use. Production composition enables `fs.watch` watching
     (`watch: true`): an explicit `start()` watches every workspace registered at that
     moment, and a workspace newly registered after the manager has started is watched
     on registration (before its first refresh); but an implicit start via a first
     refresh watches only the workspace that refresh completed — another workspace
     registered before that refresh stays unwatched until its own successful refresh,
     an explicit `watch()` call, or a later explicit `start()`. Recursive watching is
     preferred with a non-recursive fallback when the recursive call throws; watcher
     failures are recorded as `cie-watcher-error:` status limits, never thrown. No poll
     interval is configured in production (the option exists as a backstop).
   - **Freshness:** manifest refreshes reuse stored facts for unchanged blobs and an
     identical-entry manifest replace is a no-op (no revision bump, no rewrite); a
     manager-driven provider miss reuses the manager's held fresh snapshot instead of a
     second scan only when an existing entry for that exact cache key hit, passed the
     warm HEAD-token check, its recorded disk HEAD token still equals the token read at
     build attempt 1, and the held snapshot is fresh at the manager's current store
     revision with nothing pending/refreshing/dirty (`synchronize`, a cold/key/HEAD-token
     miss, and any retry after a HEAD change always force a scan), and starting a refresh
     cancels any pending debounce. The provider warm cache is gated by the on-disk HEAD token and
     by manager state (pending/refreshing/stale/store-revision); proven
     edit/write/rewrite results note the changed path on the manager and possible-mutation
     successful bash results note their resolved target workspace (`input.workdir`
     resolved against the call cwd; provably read-only single commands are skipped — for Git the allowlist is deliberately minimal: only safe non-verbose `git status` in recognised forms and the exact `git branch --show-current` are provably read-only (verbose `-v`/`--verbose` status, which can emit patch output, counts as a possible mutation), and every other git command (`git diff`/`git show`/`git log` in every form, with or without `--no-ext-diff`/`--no-textconv`, `--check`, pickaxe `-S`/`-G`, line-history `-L`, `--binary`, `--output` tricks, …) counts as a possible mutation, because repo config (`diff.external`, `diff.<driver>.textconv`) or gitattributes can make the diff machinery execute a configured external diff/textconv driver and Git's option surface is too large to prove safe forms soundly; a debounced false-positive freshness note is accepted by design — never a missed write),
     so the next search rebuilds without requiring `synchronize`. The watcher ignores the
     manager's own store DB/sidecars even inside the watched root. Stale/unknown ranges
     are labelled or refused, never served verified.
   - **Multi-session:** WAL (requested) + busy_timeout + `BEGIN IMMEDIATE` + manifest
     revision detection — no leases/epochs/daemon (see §6.1 and
     `CIE_WORKSPACE_SCENARIOS.md`); content-addressed blob facts dedupe work across
     worktrees/sessions; session release closes the manager (watchers/timers/store
     connection); facts committed to the persisted store are reused by the next session.

5. **Evidence operations / query API (inside the single `search` surface)**
   - Routes by query shape: literal text, path/glob, identifier definition, callers,
     impact, flow, related, tests, multi-intent combined, and free-form question — inside
     the one `search` tool, with `scope`/`workdir` restricting/targeting only.
   - Operations: definitions, complete statements, imports/exports and importers, callers
     (direct vs via re-export), tests, flow, impact, related context, text/path with
     granularity options (`regex`, `ignoreCase`, `context`, `limit`, `offset`,
     `output_mode`, `include`, `exclude`). Omitted options keep shipped shaping.
   - Output: task-shaped minimal facts; coverage with stop signal/total/nextOffset;
     workspace-relative paths; byte-identical text when defaults are omitted.

6. **Context Engine production adapter**
   - Pi composition (`structuralProviders` in `lib/pi/index.ts`) wraps the CIE provider
     with `withContextEngineStructuralProvider`. Per structural call it derives the plan
     from the request context (role, model profile, deadline), delegates to CIE, and — with
     the composition's current-bytes verifier — runs the evidence claims through the
     verification gate (`lib/intelligence/context/verification.ts`). Supported evidence
     passes through unchanged; contradicted/unverifiable evidence adds a
     `context-engine:verification-…` limit and downgrades completeness to `partial`.
   - The wider engine (`lib/intelligence/context/`) composes plan, Engram knowledge
     (advisory only, never code truth), project/git context, static diagnostics and test
     outcomes behind injected dependencies. Search's production path uses the plan +
     verification + CIE evidence slice; absent injected sources are typed
     unavailable/limit sections, never fabricated.

## 7. Tool surface and workflow implications

- **Tool count:** keep one `search` tool (`explore` remains the opt-in arm) plus existing
  `read`/edit/bash; do **not** proliferate `impact`/`test` tools. Separate names/aliases did
  not carry adoption; fragmented queries caused loops. Capabilities are query intents/
  options and result sections.
- **Strict rule / guidance:** the SB strict rule stays the adoption mechanism; one combined
  query for same-anchor asks, parallel independent calls for distinct anchors, stop on
  trustworthy coverage, no per-package Codemode loops. Prompt bytes stay limited.
- **No shell for discovery:** indexing/query paths use AST/resolvers/SQLite/ripgrep API, not
  Bash; arbitrary command execution (tests/builds/scripts/git) remains Bash.

## 8. Runtime/language: TypeScript first, optional measured Rust hot cores (ADR-0014)

Owner decision 2026-12-20: TS remains the default/integration language; optional prebuilt
Rust hot cores are allowed where measured latency/throughput/RSS/fault-isolation benefits
justify them (including Context Engine fronts: indexing, static diagnostics/SARIF, git/co-change
scanning, local embeddings/tokenization). Every Rust slice is benchmarked against the TS
reference, keeps TS/text fallback, and ships as optional platform artifacts; see
`docs/adrs/0014-hybrid-typescript-rust-core.md`.

| Option | Pros | Cons | Recommendation |
|---|---|---|---|
| **TS + optional native grammars + node:sqlite** | Complies with ADR-0001; reuses AST registry/@ast-grep/napi; no build; sync SQLite; zero mandatory deps | JS CPU/RSS for resolution/indexer; Node parser cold grammar loads | **Shipped implementation**; instrument latency/RSS/cold/warm/update |
| **Rust native core (NAPI/worker/sidecar) + SQLite/redb/LMDB** | Faster parsing/resolution, bounded RSS, parallel CPU work, fault isolation, own watcher; matches fff warm-resident lesson | Platform binaries/build matrix, distribution friction, native crash/fault handling, packaging allowlist; duplicate engine maintenance | **Second stage after budgets**. Prefer prebuilt optional platform packages/NAPI like `@ast-grep/napi`; fallback TS/text; spike and measure before committing |
| **WASM** | Portable; real tree-sitter grammars without native builds | IO/watchers/threads limited; slower parsing; still needs host glue | **Shipped for selected multilang grammars** (lazy, honest when unavailable); not the core indexer |

Budget targets (measured in benchmarks, tracked under `benchmarks/`): warm symbol/import
query p50 ≤100 ms, p95 ≤250 ms; first query never blocks long without a status/limit;
RSS bounded per active root (in-process worker blowups were rejected per ADR-0005);
incremental single-file update ≤100 ms typical. These gates decide Rust/native adoption,
not current claims.

## 9. Migration state and non-goals

- **Provider state:** CIE is the only active structural provider and the shipped default.
  The legacy provider is dormant/retired: its modules remain in-tree for the tracked
  benchmark comparison tooling only; the runtime composition imports, loads and exports
  none of it, and no fallback delegation exists. Removing a layer's invalid value is a
  config error (discarded whole), never a silent switch.
- **Feature/provider switch:** `providers.structural` accepts only `"cie"` (default) or
  `"none"` (project layers may only tighten to `"none"`). Never silently mix unlabeled
  providers.
- **Fallbacks:** grammar/resolver unavailable, repository too large/untrusted, store errors
  → typed `unsupported`/`partial` outcomes with named limits, and retrieval's textual
  fallback where the contract allows; no false completeness; range-byte verification
  remains mandatory.
- **Non-goals:** full semantic resolution for every grammar; vector/embedding retrieval as
  primary; multi-user server; runtime/dynamic dispatch exactness; AST rewrite beyond the
  existing registry.

## 10. Roadmap and acceptance criteria

1. **Done:** syntax/statement extraction, JS/TS + multilang resolvers, content-addressed
   store/manifests (including persisted multi-language facts, slice 4 — see §5),
   provider + composition wiring, Context Engine modules (plan, project/
   change context, static-analysis normalizer, verification gate, Engram adapter,
   orchestrator) with the production structural adapter described in §6.6. Context
   Engine slices 0–7 are implemented behind their default-off gates
   (`plannerBudgets`, `projectContext`, `staticAnalysis`, `memoryContext`,
   `handoffContext`); slice 8 remains deferred. Multi-language benefits are no
   longer JS/TS-only: persisted multilang facts are reused across sessions/worktrees
   subject to the honesty/cap/corrupt rules in §5.
2. **Language coverage:** expand grammars/resolvers until coverage matches the supported
   set above per language with gold benchmarks per language; unsupported stays typed.
3. **Measured adoption:** per-language gold + real-repo benchmarks (tracked under
   `benchmarks/`); no default changes without verified parity/improvement and full gates.
4. **Then:** optional semantic search/embeddings, co-change/PageRank ranking, and Rust hot
   cores — each only if measured needs (storage branching/audit, semantic search,
   latency/RSS) justify complexity, each behind its own benchmark/package gate.

## 11. Open decisions / risks

- **Rust:** benchmark-gated per ADR-0014; premature adoption risks packaging/build matrix
  and maintenance duplication.
- **Storage:** SQLite+manifests shipped; DoltLite/Offshoot/others remain evaluated
  alternatives for specific needs, not assumed.
- **Semantic depth:** dynamic/runtime behavior and macro/template systems are inherently
  limited; always label confidence.
- **Performance/RSS:** cold index, grammar first-load (including WASM), watcher limits and
  large monorepos need measured budgets; avoid in-process worker RSS blowups.
- **Multi-session:** shipped coordination is SQLite WAL (requested at open) +
  `busy_timeout` + `BEGIN IMMEDIATE` transactions + manifest-revision detection in the
  provider gate; there is **no lease/epoch mechanism and no shared daemon**. Duplicate
  per-session work is bounded by content-addressed fact reuse. Remaining risk is
  cross-process contention beyond the busy timeout (typed failures, not corruption) and
  the absence of spawned-process stress proof; see `CIE_WORKSPACE_SCENARIOS.md`.
- **Model adoption:** tool improvements only help if selected/used; keep the strict rule,
  measure thinking/loops; avoid prompt bloat and mode proliferation.
- **Security/trust:** untrusted repos, symlinks, generated/minified files, huge files,
  secrets/private material exclusion, parser crashes/hangs; fail closed, limits honest.
- **Web research limits:** initial results came from web search and official pages fetched
  2026-12-20. Re-check versions/licenses before adopting any dependency.

## 12. Sources

Local code/docs: `docs/ARCHITECTURE.md`, `docs/adrs/0001-typescript-modular-extension.md`,
`docs/adrs/0013-code-intelligence-engine-native-provider.md`,
`docs/adrs/0014-hybrid-typescript-rust-core.md`, `contracts/ports.ts`,
`contracts/workspace.ts`, `lib/providers/code-intelligence.ts`,
`lib/code-intelligence/`, `lib/intelligence/context/`, `lib/workspace/identity.ts`,
`lib/pi/tools/ast-languages.ts`, `lib/pi/tools/rewrite-ast.ts`,
`lib/storage/sqlite/database.ts`, `package.json`, `.github/workflows/ci.yml`,
`docs/SEARCH_BENCH_OPTIMAL_USAGE.md`, `docs/BASH_EXPLORATION_PATTERNS.md`,
`benchmarks/sessions/reports/session-test-behavior.md`,
`benchmarks/reports/unified-search-arch.md`.

External sources retrieved 2026-12-20:

- Code-intelligence architecture/studies: Infigraph architecture
  <https://intuit.github.io/infigraph/architecture.html>; Travsr architecture
  <https://docs.travsr.com/architecture/>; ClickHouse Loom language-tier design
  <https://loom.clickhouse.com/docs/development/adding-language-support>; SCIP design
  <https://github.com/scip-code/scip/blob/main/docs/DESIGN.md> and Sourcegraph SCIP/LSIF overview
  <https://sourcegraph.com/blog/announcing-scip>; Sourcegraph architecture
  <https://sourcegraph.com/docs/admin/architecture>; Zoekt design
  <https://github.com/sourcegraph/zoekt/blob/main/doc/design.md>; Snap code search
  <https://eng.snap.com/code_search>; Glean/Kythe/CodeQL comparison
  <https://sparkles-docs.pages.dev/research/autological-artifacts/code-as-database>; State of the
  Art code indexing/semantic search
  <https://mathstruct.org/Sophia/vault/State-of-the-Art/State-of-the-Art---Code-Indexing-and-Semantic-Search>;
  codeintel architecture <https://github.com/phuongddx/codeintel/blob/main/docs/system-architecture.md>;
  Cairnmind local SCIP/tree-sitter graph
  <https://cairnmind.dev/use-cases/local-private-code-intelligence/>; rust-analyzer architecture
  <https://rust-analyzer.github.io/book/contributing/architecture.html>.
- Code RAG/studies: CodeRAG-Bench <https://arxiv.org/html/2406.14497v2>; CAST AST-aware chunking
  <https://aclanthology.org/2025.findings-emnlp.430.pdf>; CodexGraph
  <https://aclanthology.org/2025.naacl-long.7.pdf>; RepoGraph
  <https://export.arxiv.org/pdf/2410.14684>.
- Storage: SQLite WAL <https://sqlite.org/wal.html>; SQLite FTS5
  <https://sqlite.org/fts5.html>; sqlite-vec <https://github.com/asg017/sqlite-vec>; DoltLite
  <https://github.com/dolthub/doltlite> and architecture <https://docs.dolthub.com/architecture/architecture>;
  Offshoot <https://github.com/sricola/offshoot>; libSQL <https://docs.turso.tech/libsql>;
  Turso embedded replicas <https://docs.turso.tech/features/embedded-replicas/introduction>;
  DuckDB <https://github.com/duckdb/duckdb>; LMDB <https://github.com/lmdb/lmdb>; RocksDB
  <https://github.com/facebook/rocksdb>; redb <https://github.com/cberner/redb>; SlateDB
  <https://github.com/slatedb/slatedb>.
