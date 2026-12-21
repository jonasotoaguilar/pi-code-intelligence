# Code Intelligence Engine (CIE) — native code-intelligence architecture (research + proposed design)

> Positioning (2026-12-20): CIE is the native **Code Graph / evidence pillar** of a broader **Context Engine** (see [`CONTEXT_ENGINE_RESEARCH.md`](CONTEXT_ENGINE_RESEARCH.md)). The Context Engine also covers knowledge/memory, static analysis, project/change context, context selection/routing, and a verification gate; **Engram is the designated Knowledge Base/memory backend** (external prerequisite/setup: [`ENGRAM_KNOWLEDGE_BASE.md`](ENGRAM_KNOWLEDGE_BASE.md)), while CIE remains the first-party code-evidence provider.

Status: **proposal for discussion**, not an accepted ADR yet. Scope: first-party evidence provider
to run alongside/inside Pi, with CodeGraph kept as fallback. Companion documents:
[`BASH_EXPLORATION_PATTERNS.md`](BASH_EXPLORATION_PATTERNS.md) and
[`SEARCH_BENCH_OPTIMAL_USAGE.md`](SEARCH_BENCH_OPTIMAL_USAGE.md).
Date: 2026-12-20. Branch reviewed: `feat/search-adoption-arms` (HEAD `1275667`).

## 1. Executive summary

- **Why build:** the measured bottleneck is no longer schema validation; it is that the agent
  cannot get *the few relevant facts* (import/export statements, resolved specifiers, binding
  origins across re-exports, ordered flow edges, test imports) in one/few turns. Bash and current
  `search` expose 11–175 KB to answer tasks whose gold facts are ~0.15–1.6 KB
  (`docs/SEARCH_BENCH_OPTIMAL_USAGE.md`). CodeGraph is a useful structural provider, but its
  contract here is direct-callers-only, has lock/degradation cases, and cannot resolve the
  re-export/binding questions that dominate `vitest-stringify-*`.
- **Recommendation:** build a **hybrid, first-party evidence layer (“Code Intelligence Engine (CIE)”)** inside the
  existing `StructuralProvider` seam, not a giant multi-language semantic engine in one step:
  1. **Fast syntax/statement tier** over our existing multi-language AST grammar stack
     (`@ast-grep/napi` + optional grammars): declarations, complete `import`/`export` statements,
     specifiers, bindings, calls/references, test annotations.
  2. **Semantic resolution tier per language**, starting with JS/TS (TypeScript compiler
     API/package-exports resolver): binding origins, `package.json` exports/`__vitest_source__`,
     re-export chains, direct-vs-via-reexport partitions, verified vs textual labels.
  3. **Content-addressed local cache + per-worktree manifests on SQLite (`node:sqlite`, WAL)**:
     parsed facts keyed by blob hash; manifests per worktree/HEAD/dirty state; shared across
     worktrees/branches; freshness verification against current bytes; no DB-level branch merge
     required (for now).
  4. **Background lazy indexer/watcher per touched root**, optional shared worker; cross-cwd and
     multi-session native registration; own children only; fail-closed boundaries; bounded memory.
  5. **One query tool surface** (`search`, query-primary) with task-shaped evidence operations and
     truthful coverage/pagination; `read` remains; Bash remains for build/test/scripts/git.
  6. **CodeGraph stays as optional fallback** until Code Intelligence Engine (CIE) matches/exceeds its coverage on
     verified benchmarks and multiple languages; comparison via benchmark arms.

- **Not chosen (for the MVP):** Dolt/DoltLite/Offshoot as the primary store (see §5), pure vector
  DB/embeddings retrieval (complement only), a world-class compiler/type checker for every
  language from day one, or a mandatory global daemon.

- **Language decision:** start in TypeScript per ADR-0001/ARCHITECTURE constraints, reusing the
  existing native grammars (`@ast-grep/napi` optionalDependencies) and `node:sqlite`. A Rust/native
  core is a **candidate optimization** (step 2 after measuring latency/RSS) and requires a new ADR
  and owner approval because ADR-0001 excludes Rust from the current scope. Do not silently switch
  implementation language.

## 2. Requirements and constraints

### Functional (from tasks and evidence)

1. **Software-development task classes** (see `SEARCH_BENCH_OPTIMAL_USAGE.md` §1):
   explain flow/architecture; inventory/reexports; direct callers/rename impact; refactor impact
   partition by resolved import specifier; callers across re-export chains; composite
   relations+flow+tests; implement/refactor/debug context.
2. **Precise facts, not dumps:** return declaration lines, complete statements, edges, path sets,
   specifier/origin partitions, test import/alias proof, bounded `context` excerpts on demand;
   keep irrelevant bytes out.
3. **Languages:** hard product requirement is multi-language (Rust, Python, Go, Java, C/C++, C#,
   Ruby, Lua, Bash, JS/TS/TSX/JSX, JSON/YAML; PHP/Vue currently explicit unsupported). Syntax tier
   must be honest per language; semantic resolution can be progressive/optional.
4. **Worktrees/multi-session/cross-cwd:** multiple Pi sessions may share a cwd, use different
   linked worktrees of one repo, or reach other approved repositories via `workdir`/Bash/edits.
   Indexes/facts must stay fresh, isolated, and reused safely.
5. **Output contract:** workspace-relative paths, byte-verified ranges, explicit
   `verified-origin` vs `textual-candidate`, total/nextOffset/limit honesty, decisive
   `complete-within-scope` stop signal, fallback labels; never silent stale or false complete.
6. **Compatibility/fallback:** keep `search` query-primary and base tools unchanged; keep CodeGraph
   and native grep/ripgrep fallback available; no prompt bloat/renaming promotion without evidence.

### Non-functional constraints / existing decisions

- **Single package, single extension entry** (`package.json:14-16`, `files` allowlist `:19-36`) and
  Node `>=22.19.0` (`:38-40`), peer Pi/typebox; no package install scripts. Native artifacts
  follow the existing **optionalDependencies** precedent (`@ast-grep/napi` + 12 `lang-*` optional
  packages, lazily loaded, absent-tolerant).
- **Architecture ADR constraint:** `docs/ARCHITECTURE.md:30` says all first-party executable
  implementation/tests/benchmarks are TypeScript and Rust is excluded from initial scope; any
  language change needs an ADR + user approval. ADR-0001/0005 context: CodeGraph CLI JSON selected
  over MCP/in-process worker; in-process worker measured 298 MiB/platform and up to 1,203 MiB RSS;
  CLI cold/warm status chains 2.1–3.2 s; current provider caches request-local status and verifies
  workspace/bindings.
- **Storage already in-tree:** `node:sqlite` `DatabaseSync` with WAL, busy_timeout, FK; no
  `better-sqlite3`/SQLite CLI dependency (`lib/storage/sqlite/database.ts:47-76`, sync-by-design
  `contracts/ports.ts:24-28`). CI uses apt `ripgrep` + `fd-find`; CodeGraph `@1.6.5` is optional
  (`continue-on-error`).
- **Extension lifecycle:** no processes/watchers at import time; defer to tool/session events;
  idempotent shutdown; own children only; sealed registry; foreign locks/dirs fail closed
  (`docs/.../extensions.md:252-256`, `lib/providers/codegraph-keeper.ts`, `codegraph-store.ts`).
- **Authorization:** `contracts/workspace.ts:17-45` identity = canonical checkout root +
  `gitCommonDir`; `AuthorizedScope.readRoots` is the only read grant. Native indexing must respect
  scopes/symlink guards; no scanning home/untrusted roots.

## 3. What the Bash/Bench evidence tells us to build

Summarized from `docs/BASH_EXPLORATION_PATTERNS.md`:

- **Dominant primitives:** `grep -rn` broad/targeted (with pipelines/filters), glob/`for` loops to
  dump files, `sed`/`cat`/batch range reads, inline Python/Node classifiers for imports/specifiers,
  and Codemode search loops when results look truncated/distrusted. Builds/tests/git must stay Bash.
- **What is missing in current tools:** statement-aware multiline imports/exports; binding origin
  across re-exports/package exports; ordered flow/edge evidence; test import/alias proof; precise
  path sets; decisive coverage/caps/next offsets; routing for specifier strings and identifier
  lists; compact task-shaped output with noise removed.
- **Failure amplification:** an unreliable cap/footer turns one search into 57 nested searches;
  reference-only results turn one question into 49 reads; broad grep + inline classifiers appear
  when imports/exports are not first-class data.

## 4. External landscape — what to reuse/borrow, not copy

| Approach | Representative systems/studies | Strength | Limitation for our target | Decision for Code Intelligence Engine (CIE) |
|---|---|---|---|---|
| Syntax/fast tier | tree-sitter, ast-grep/SGQL, Infigraph (tree-sitter + ANTLR), Travsr, ClickHouse Loom (fast tier every commit + SCIP changed files) | Multi-language fast parsing, statement/AST extraction, works without compiler | No name/binding resolution by itself; grammar gaps/cold loads | **Adopt as tier 1** via existing `@ast-grep/napi` grammar stack; statement/defs/imports/exports first |
| Precise compiler/index tier | SCIP/LSIF (Sourcegraph), LSP (tsserver, rust-analyzer), language services, package-export resolvers | True definitions/references/import bindings; handles aliases/re-exports/type-only | Per-language tooling/build, staleness/versioning, install weight, unsupported/broken builds; LSIF/SCIP index formats are transmission, not store | **Adopt per language incrementally**; first JS/TS resolver; keep labels/fallback when unavailable |
| Full code graphs/fact DBs | CodeQL, Glean, Kythe, Joern CPG; CodexGraph/REPOGRAPH/CodeRAG-Bench/CAST | Rich relations, Datalog/CPG queries, graph context boosts RAG | Heavy storage/build, language-specific schemas, overkill for local extension; CPG taint adds complexity | Borrow schema/provenance ideas; **not** initial engine; CPG/taint later if needed |
| Trigram/text search | Zoekt (positional trigrams; Git-native, language-agnostic, sub-50ms corpora), ripgrep | Huge fast regex/literal search across languages; no per-language setup | Lexical only; not semantic/origin-aware; index memory/size | Keep ripgrep as live text fallback; optional trigram/native text index if measured; do not duplicate without data |
| Embeddings/vector/GraphRAG | CodeRAG-Bench, CAST, CodexGraph, REPOGRAPH, HDLxGraph, “code as database” surveys | Fuzzy discovery, docs/conventions, semantic similarity | Not source-of-truth for exact bindings/ranges/freshness; chunking can break statements; vector store adds weight | **Later complement** for conceptual queries/ranking; exact graph/text first; if added, hybrid with labels/confidence, not primary facts |
| Incremental computation | rust-analyzer + Salsa (red-green incremental databases), VFS snapshots, per-file isolation | Recompute only affected facts on edits; immutability/snapshots | Rust-specific/Salsa dependency; semantic model complexity; need robust invalidation | Borrow **immutable parsed facts + content hashes + dependency invalidation**; TS-first scheduler; consider Salsa-like design later |
| Incremental DB/storage | SQLite WAL/FTS5, sqlite-vec; DoltLite, Offshoot, Dolt, libSQL, DuckDB, LMDB, RocksDB, redb, SlateDB | Mature local ACID or specialized retrieval/versioning | See §5 | **SQLite + content-addressed manifests** for MVP; revisit only with benchmarks |

Key takeaway from the market/studies: **hybrid tiers win** — cheap syntax/text everywhere plus
compiler-accurate resolution only where supported/changed; do not choose a single monolithic graph
or pure embeddings. Sources are listed in §11.

## 5. Storage and worktree-versioning analysis

### Problem context

- Source code is already versioned by **Git** and isolated by **worktrees**. Our index is derived
  data, rebuildable from source; Git branches merge source, not index facts.
- What we actually need is: share parsed facts for unchanged blobs across worktrees/branches;
  know which file set is visible in a worktree (HEAD + dirty/untracked, ignored rules); update
  changed blobs incrementally; verify current bytes before returning ranges; keep operations fast
  and memory bounded.

### Candidate comparison (retrieved 2026-12-20)

| Store | Model | Pros | Cons / fit for Code Intelligence Engine (CIE) |
|---|---|---|---|
| **SQLite (`node:sqlite`)** | Relational embedded, WAL, FTS5, JSON, SQL; optional extensions/vec | Already in repo with WAL/busy_timeout; zero native dep; synchronous fast reads; ACID; FTS5; easy content-addressed tables; multi-process readers + single writer | Not Git/version-aware itself; `node:sqlite` extension loading/FTS availability must be verified per Node; concurrency single-writer (fine for indexer); WAL on network FS caveats | **Recommended MVP store**; worktree/branch semantics implemented in manifest tables + blob hashes, not DB branching |
| **DoltLite** | SQLite fork in C; prolly-tree content-addressed chunk store; Git-like `dolt_branch`/checkout/diff/merge/tags/cherry-pick; embedded; Node/Rust/WASM bindings; built-in `vec1` ANN | Branchable/versioned DB with row-level merge/conflicts, vector built-in; compact copy-on-write branches | Pre-1.0/beta (format v12 frozen for beta); own file format, **no WAL/journal/shared-memory sidecars**; one writer at a time (`SQLITE_BUSY`), different SQLite storage semantics; FTS5/extension compatibility not verified; native binding distribution; added engine to debug; branch merging is not how our source worktrees work | **Watch, don't adopt now.** Good spike candidate only if we need versioned facts/audit/vector DB inside one engine or multi-branch diff of cached facts; requires explicit validation (FTS5, Node API, performance/RSS, license, crash/upgrade story) |
| **Offshoot** (`sricola/offshoot`) | Go CLI/MCP pre-1.0; copy-on-write forks of **stock SQLite files**; checkpoints/rollback/promote/TTL; local disk or S3; daemon/session capture | Fork-per-attempt cheap (~377 B shared fork of 100 MB; ~9–10 ms), stock `.db` checkouts, crash-tested capture; useful for eval/test DB attempts | No merge/conflict resolution (promote winner), Linux/macOS only (no native Windows), external Go binary/daemon, pre-1.0; not an embedded query engine and not source-worktree versioning | **Not core index storage.** Useful reference/possible tool for eval runs or recall-store snapshots; keep out of critical path |
| **Dolt** | Go MySQL-compatible server; Git-for-data branches/merge/diff; single ~103 MB binary | Mature versioned SQL, audit/branch/merge | Server/MySQL protocol, heavy for local Pi extension; overkill for derived index | No for core; consider only if shared auditable DB service is a product requirement |
| **libSQL / Turso** | SQLite fork; embedded replicas/sync; vector support; docs point new projects to Turso DB rewrite | SQLite-compatible, sync/replicas, vector | Cloud/sync is unnecessary for local-first single-user index; libSQL being superseded by rewrite; no Git-worktree branch semantics | Optional future if multi-device/sync becomes a requirement |
| **DuckDB** | Columnar analytical embedded SQL | Excellent bulk scans/Parquet/analytics | Row-level incremental writes/concurrent serving poorer fit; extension/native weight; not OLTP graph store | Analytics/reporting only, not primary index |
| **LMDB** | Memory-mapped B+tree KV, ACID, single-writer, readers concurrent | Very fast reads, tiny footprint, crash-safe, mature; Rust/C bindings | No SQL/FTS/query language; custom query layer; map sizing/preallocation; no built-in multi-language text | Candidate only if a **Rust native core** wants raw KV; not MVP |
| **RocksDB** | LSM-tree KV, column families, checkpoints/backups | High write throughput, compaction, battle-tested | Heavy dependency/binary, compaction/RSS variance, read amp; custom query layer; no SQL/FTS | No for local small index unless write-heavy scale proves need |
| **redb** | Pure-Rust embedded ACID B-tree, MVCC, zero C deps | Clean Rust-native, portable/WASM-friendly, low dep | Smaller ecosystem; no SQL/FTS/vector; concurrency model single-writer | Candidate for future Rust core if we avoid SQLite dependency; not MVP |
| **SlateDB** | Rust LSM on object storage | Cloud/object-store scale, durability | Overkill for local disk/worktree index; async/object-store orientation | No |
| **Vector-only (e.g. sqlite-vec / DoltLite vec1 / libSQL vector)** | ANN search | Semantic similarity | Not exact symbol/origin/freshness source of truth; can hallucinate/retrieve stale chunks | Complement later, attached to SQLite/FTS/graph rows with provenance; not primary store |

### Recommendation

**MVP:** SQLite (`node:sqlite`) with **content-addressed parsed-fact cache + per-worktree
manifest tables**, managed under the existing cache root and keyed by repo identity/worktree root.
Store no sole source-of-truth copies of source; always verify ranges/bytes against current files.

- `blob_facts` keyed by `blob_hash` (e.g. SHA-256/BLAKE3 content hash + parser version + language):
  symbols/declarations, complete import/export statements, references/calls, diagnostics/limits.
- `snapshots/manifests` per workspace/worktree (and optionally HEAD/dirty epoch): mapping visible
  path → blob hash + mtime/size fast path; changed dirty/untracked files tracked by FILE events and
  stat/hash backstop. Worktrees/branches share `blob_facts`; a new manifest is cheap.
- Query plan: resolve authorized scope → select manifest entries → join blob facts (with SQLite
  FTS5 for symbol/statement text if useful) → filter/rank → verify current file content hashes for
  emitted ranges → render minimal evidence. This gives instant worktree switching and sharing
  without DB branches; deletion/rename handled by manifest generation.
- **Avoid storing one DB per branch** initially; avoid duplicating source contents (except optional
  bounded caching validated by hash). If branch-level audit/diff of index facts becomes a feature,
  evaluate DoltLite in a spike; if eval-database branching becomes needed, evaluate Offshoot.
- Keep storage behind a small internal store interface (SQLite in MVP) so a future Rust core could
  use SQLite via rusqlite, LMDB/redb, or DoltLite without rewriting retrieval/query layers.

## 6. Proposed Code Intelligence Engine (CIE) architecture

```
Pi sessions / tools (search, read, edit, bash hooks)
            │
            ▼
  Workspace & Root Manager  ── identity(root + gitCommonDir), worktree discovery, scopes,
            │                  touched-root registration, per-root leases/epochs
            ▼
  Index coordinator (background) ── scheduling, debounce, cancellation, watcher/backstop,
            │                        write-through on edit/write/rewrite events, own children only
            ├───────────────┐
            ▼               ▼
  Syntax fact extractor   Semantic resolvers (per language; JS/TS first: package exports,
  (AST grammars;          TS compiler API/import bindings/aliases/re-export chains)
  statements/imports/      │
  exports/defs/calls/tests)│
            └───────┬───────┘
                    ▼
          Fact store + manifests (SQLite WAL/FTS5; blob-hash facts; worktree manifests)
                    │
                    ▼
          Evidence engine / query planner + renderer
          (operations: text, paths, symbols, imports/exports, callers/importers, tests,
           flow/edges, impact, context/read; coverage/limits/nextOffset/provenance)
                    │
        ┌───────────┴───────────┐
        ▼                       ▼
  search tool (query UI)   CodeGraph provider (fallback) / ripgrep / read/Bash
```

### Components

1. **Workspace/root manager**
   - Use canonical root + `gitCommonDir` identity (`lib/workspace/identity.ts`), HEAD/branch
     provenance, worktree parsing (`.git` file/gitdir/common dir), scope/read-root validation.
   - Register roots lazily on session/tool execution: when a tool uses `workdir`, runs Bash in a
     cwd, edits/reads another project, or opens another worktree. No scanning outside authorized
     roots/trust gates; own child lifecycle only.
   - Per-root lease/epoch and cache root under `~/.cache/...` with `PI_CODE_INTELLIGENCE_*`
     override; never touch `.codegraph`; fail-closed on foreign/invalid slots.

2. **Syntax fact extractor (fast tier)**
   - Use existing multi-language grammar registry/`@ast-grep/napi` optional packages; keep PHP/Vue
     explicit unsupported; fail open to text search with truthful coverage when grammar missing.
   - Extract per file/blob:
     - declarations/symbols: name, kind, range, signature, parent/qualified name, exported flag;
     - complete `import`/`export` statements: statement range, full text/specifier(s), imported
       names/aliases, default/namespace/type-only, re-export flag, target kind if syntactically
       known (`factory`/`const`/`class`/`function`/import);
     - call/reference sites with range and syntactic target; test annotations/test-file hints;
     - diagnostics/limits (unsupported/partial/truncated) for honest output.
   - Language-specific statement parsers must preserve byte ranges and exact source slices; use
     AST/statement nodes (not naive line loops); fallback to anchored regex only with `textual`
     provenance.

3. **Semantic resolution (precision tier, progressive)**
   - Start with JS/TS: TypeScript compiler API or language-service resolution/package exports
     (`package.json` `exports`/`main`/conditions, tsconfig paths/aliases, workspace packages,
     `__vitest_source__`-style custom export maps) to resolve:
     - import specifier → target file/binding/declaration;
     - re-export chains and binding origin (original vs re-exporting file);
     - direct importers vs via-re-export importers; type-only vs value imports; test consumers.
   - Label every resolved edge: `verified-origin` (resolved by language-specific resolver with
     config success) vs `textual-candidate` (syntax/regex heuristic); list unresolved candidates
     separately; never claim complete when packages/types/config are missing.
   - Other languages: syntax-tier first with per-language import rules and explicit confidence;
     add resolvers/LSP/SCIP adapters later (Python/Go/Rust/Java/…), respecting install weight;
     no silent false origin across languages.
   - Flow/impact: derive ordered call/hand-off edges for known syntax patterns and resolved
     bindings; for dynamic/di dispatch, list candidates + limitations rather than fabricate order.

4. **Index coordinator / freshness engine**
   - **Startup:** no import-time processes/watchers; start lazily on first relevant tool call or
     explicit session opt-in; visible/background indexing bounded by CPU/memory/concurrency.
   - **Watcher:** platform watcher with directory caps (inotify on Linux; recursive fs.watch only
     where reliable; WSL2/network/remote fallback off), `.gitignore`/exclude handling, debounce;
     ENOSPC/overflow reports a coverage limitation and triggers stat/hash backstop; no silent
     stale claims. Existing CodeGraph watcher lessons (50k dir cap, inotify exhaustion warning,
     WSL2 off) inform limits.
   - **Write-through/invalidation:** edit/write/rewrite tool results give known paths/ranges;
     update/queue immediately and invalidate dependent facts; hook `tool_call`/`tool_result`/
     `session_shutdown` with own lifecycle; Bash is opaque → watcher/git diff/backstop catches.
   - **Verification:** before returning any line range, confirm content hash/bytes against current
     disk (existing ADR-0005/0006 discipline); stale/unknown is labelled/refused, not served as
     `verified`.
   - **Multi-session:** WAL + busy_timeout + leases/epochs per root; concurrent readers, one
     writer transaction; content-addressed blob facts dedupe work; session-scope cached statuses
     confined to request/epoch and invalidated around mutations; stale lock/ownership recovery
     never touches other processes' daemons/children. Optional shared local worker/daemon only if
     measurements show duplicate parses/watchers cost more than coordination complexity; start
     with in-process jobs + SQLite.
   - **Cross-cwd/other projects:** native registration of touched worktrees/repos; per-root
     isolated stores; worktree manifests share facts only within the same repo identity; unrelated
     project roots initialize only when explicitly authorized/touched; garbage collect aged,
     unlocked, identity-matching entries (manual/backstop), never aggressive hidden deletes.

5. **Evidence operations / query API (inside existing `search` surface)**
   - Keep `StructuralProvider` contract and `RequestContext`/scope/authorization; add internal
     operations (or a new capability interface) while preserving current `textual`/`structural`
     providers and response semantics:
     - `text`: regex/literal/case/context/include/exclude/output_mode/offset/limit (honest caps and
       total/nextOffset; provider caps honored up to contract bound; exact page when capped host
       data is incomplete).
     - `paths`: glob/dir/file list with scope/exclude/type, count/limit/offset.
     - `symbols`: definitions/declarations/signatures/overloads; exact range/symbol.
     - `imports_exports`: complete statements, specifiers, alias/type/re-export metadata, package
       export maps; importer/exporter lookup.
     - `callers/importers`: direct callers, resolved importers/binding users, re-export chains,
       direct vs via-reexport partition, tests; provenance/confidence.
     - `tests`: affected test candidates with import/alias/call evidence (feeds existing autoTest).
     - `flow`: ordered declaration+edge evidence for an anchor/path; `impact`: dependents/transitive
       reach where resolved, with limits.
     - `context`: bounded excerpts/statement context; `read` remains authoritative for arbitrary
       bodies/ranges and dedupe.
     - `status`: index/freshness/coverage/limits diagnostics; no user-facing mode knob.
   - Evidence item schema (draft): file/path, byte/line range, kind (definition/import/export/
     caller/test/flow-edge/excerpt/…), symbol names, related target, statement/specifier/origin
     fields, `provenance` (parser/resolver/provider/version), `confidence` (`verified-origin`/
     `verified-syntax`/`textual-candidate`), `freshness`, `statementText`/bounded `snippet` only
     where allowed, expansion/context info.
   - Output shaping: task-shaped minimal facts; bounded context; coverage with stop signal/total/
     nextOffset; no repeated denied-path/budget disclaimers; workspace-relative paths always;
     omitted-option default contracts tested byte-for-byte where required.

6. **Background/interactive flow**
   - First query: schedule index for authorized roots; return `indexing` status or serve from
     ripgrep/fallback for immediate useful answer; no long block without progress/coverage label.
   - Warm queries: read SQLite snapshot + verify changed bytes; watcher keeps fresh; periodic
     backstop catches missed events; index errors degrade to text/CodeGraph with named limits.
   - Long-running work is cancellable via AbortSignal/request deadline; per-session cleanup on
     shutdown; own watchers/children only; memory/queue caps; most-recent-worktree LRU.

## 7. Tool surface and workflow implications

- **Tool count:** keep one `search` tool as the human/model-facing entry point plus existing
  `read`/edit/bash; do **not** proliferate `impact`/`test`/`explore` tools by default. The measured
  evidence: separate names/aliases did not carry adoption (S/SI/SX ignored `search`; `command`
  arrays 0 in first run, 1 single grep in second; SB strict rule is the strong adoption lever),
  and fragmented queries caused loops. Expose capabilities as query intents/options and result
  sections; add a tool only if a benchmark shows selection benefit.
- **Strict rule / guidance:** keep SB strict rule as adoption mechanism (user decision), with its
  cost-efficient guidance (already committed `c28f3d5`): one combined regex for multi-anchor,
  `files_with_matches`/`count` for broad sets, `context` for needed statements/excerpts, stop on
  trustworthy coverage, no per-package Codemode loops; keep prompt bytes limited. No playbook
  framework until measured (prior workflow experiments hurt cost/correctness).
- **Optional tools/background:** an internal background worker is preferable to a separate
  user-visible tool. If exposed, status/diagnostics belong in existing doctor/coverage instead of
  new discovery tools. Batching is parallel independent `search` calls in one turn (Codemode batching too) plus
  same-anchor multi-intent in one query; the former Codemode-only batch companion was removed
  as redundant, and honest coverage should reduce loops.
- **No shell for discovery:** indexing/query paths use AST/resolvers/SQLite/ripgrep API, not Bash;
  arbitrary command execution (tests/builds/scripts/git) remains Bash.

## 8. Runtime/language: TypeScript first, optional measured Rust hot cores (ADR-0014)

Owner decision 2026-12-20: TS remains the default/integration language; optional prebuilt Rust hot cores are allowed where measured latency/throughput/RSS/fault-isolation benefits justify them (including future Context Engine fronts such as indexing, static diagnostics/SARIF, git/co-change scanning and local embeddings/tokenization). Every Rust slice is benchmarked against the TS reference, keeps TS/text fallback, and ships as optional platform artifacts; see `docs/adrs/0014-hybrid-typescript-rust-core.md`. The table below records the original CIE runtime options under that policy.

| Option | Pros | Cons | Recommendation |
|---|---|---|---|
| **TS + optional native grammars + node:sqlite** | Complies with ADR-0001; reuses existing AST registry/@ast-grep/napi; no build; fast to ship; sync SQLite; zero mandatory deps | JS CPU/RSS for resolution/indexer/watch scheduling; TS compiler API memory; Node parser cold grammar loads | **MVP / first implementation**; instrument latency/RSS/cold/warm/update |
| **Rust native core (NAPI/worker/sidecar) + SQLite/redb/LMDB** | Faster parsing/resolution, bounded RSS, parallel CPU work, fault isolation, own watcher; existing Rust grammar ecosystem (tree-sitter/ast-grep internals); matches fff warm-resident lesson | Platform binaries/build matrix, distribution friction (fff binary install; CodeGraph optional CLI), native crash/fault handling, packaging allowlist, ADR-0001 requires ADR + owner approval; duplicate engine maintenance | **Second stage after budgets**. Prefer prebuilt optional platform packages/NAPI like `@ast-grep/napi`; fallback TS/text; spike and measure before committing |
| **WASM** | Portable | IO/watchers/threads limited; slower parsing; still needs host glue | Only for grammar/portable pieces, not core indexer initially |

Budget targets to validate in a spike (proposed, not measured yet): warm symbol/import query p50
≤100 ms, p95 ≤250 ms; first query never blocks >~1 s before fallback/status; background indexing
throughput enough for medium repos; RSS ceiling ≤300–400 MiB per active root (CodeGraph in-process
worker reached 331–1,203 MiB and was rejected per ADR-0005; current repo has no explicit RSS
budget); incremental single-file update ≤100 ms typical; watcher/backstop recovery within seconds.
These are gates for choosing Rust/native later, not current claims.

## 9. Migration/fallback and non-goals

- **CodeGraph:** keep official per-root daemon/keeper integration as fallback provider for
  languages/features not yet covered and as comparison baseline; do not touch `.codegraph`, do not
  signal foreign daemons; own watchers on separate managed store only.
- **Feature/provider switch:** start behind an opt-in provider/benchmark arm (`GG`) with explicit
  provenance in output; run A/S/SB/GG on the same 8 arch tasks plus `repos/workflow/hard` and
  multi-language corpus; only switch default after verified parity/improvement. Never silently
  mix unlabeled providers.
- **Fallbacks:** grammar/resolver unavailable, repository too large/untrusted, watcher errors,
  DB locked/corrupt → bounded text/CodeGraph fallback with explicit limitations; no false
  completeness; range-byte verification remains mandatory.
- **Non-goals for first release:** full semantic resolution for all 13 languages; vector/embedding
  retrieval as primary; general Git history/blame/graph queries (separate capability); Dolt/outbound
  sync; multi-user server; runtime/dynamic dispatch exactness; AST rewrite of all languages beyond
  existing registry.

## 10. Roadmap, experiments and acceptance criteria

1. **Spike 0 — CodeGraph capability audit (cheap, before replacing):** check upstream CodeGraph
   schema/CLI for any existing import/export/impact-transitive capabilities we are not calling;
   test its outputs on Nest/Vitest gold. Confirm gaps with data.
2. **Spike 1 — TS/JS syntax+statement extractor:** reuse `@ast-grep/napi` grammar registry to
   extract declarations, complete multi-line import/export statements, specifiers, target kinds,
   calls/tests; test Hono/Nest helpers/Vitest stringify gold. Success: exact statement/specifier
   facts, no fragment-only misses; compare output bytes vs current Bash/SB.
3. **Spike 2 — JS/TS resolver:** package exports/aliases/re-export chains/binding origins; verify
   direct vs via-reexport partitions and tests; label verified/textual; fallback when unresolved.
   Success: Vitest stringify callers/relations and Nest relations facts exact; turns/tokens ≤ A/SB
   in probes; no false verified claims.
4. **Spike 3 — storage/worktree/multi-session:** SQLite schema + content-addressed blob facts +
   per-worktree manifests; two worktrees/sessions sharing a repo; external edits and branch
   switch; watcher/backstop; range verification. Measure index time, warm query p50/p95, RSS,
   stale/refetch count, lock/ownership behavior.
5. **Spike 4 — provider integration + benchmark:** implement Code Intelligence Engine (CIE) as provider behind
   benchmark arm(s) (e.g. A, S, SB, GG) using same 8 arch tasks; archive raw JSONL durably; run
   enough reps/non-ceiling `repos/workflow/hard` with explicit cap. Metrics: verified, turns,
   tokens, cost, search/Bash calls, nested Codemode, duplicate reads/greps, output bytes relevant
   vs noise, required-fact coverage, freshness/fallback errors. Acceptance: no verified drop;
   SB/GG ≤ A/S in turns/cost on target tasks; no false completeness/verified claims; fallback
   works. If not achieved, adjust/stop rather than promote.
6. **Then:** expand syntax languages with honest per-language confidence; add optional semantic
   resolvers; consider DoltLite/Offshoot/vector/native Rust only if measured needs (storage
   branching/audit, eval snapshots, semantic search, latency/RSS) justify their complexity.

## 11. Open decisions / risks

- **Language/Rust:** invoking a new implementation language needs ADR + owner approval; decide
  after TS MVP measurements. Risk of premature Rust: packaging/build matrix and maintenance.
- **Storage:** SQLite+manifests recommended; test FTS5/extension availability in `node:sqlite`;
  DoltLite/Offshoot/others remain evaluated alternatives for specific needs, not assumed.
- **Semantic depth:** JS/TS resolver first; other languages may stay syntax/textual-tier for a
  while; always label confidence; dynamic/runtime behavior and macro/template systems are
  inherently limited.
- **Performance/RSS:** cold index, grammar first-load, TS compiler startup/memory, watcher limits
  and large monorepos need measured budgets; avoid CodeGraph-like worker RSS blowups.
- **Multi-session:** SQLite WAL/lock coordination and duplicate per-session watchers/jobs need
  stress tests; shared daemon is deferred until proven necessary.
- **Model adoption:** tool improvements only help if selected/used; keep SB strict rule and
  measure thinking/loops; avoid prompt bloat and mode proliferation; current bench has ceiling
  effects (all 8/8, n=1).
- **Security/trust:** untrusted repos, symlinks, generated/minified files, huge files, secrets/
  private material exclusion, parser crashes/hangs; fail closed/limits honest.
- **Web research limits:** initial code-search results came from web search; storage queries hit
  provider rate limits, so DoltLite/Offshoot/etc. facts come from directly fetched official
  README/docs/GitHub API pages on 2026-12-20. Re-check versions/licenses before adopting any
  dependency.

## 12. Sources

Local code/docs: `docs/ARCHITECTURE.md`, `docs/adrs/0001-typescript-modular-extension.md`,
`docs/adrs/0005-codegraph-transport.md`, `contracts/ports.ts`, `contracts/workspace.ts`,
`lib/providers/codegraph.ts`, `lib/providers/codegraph-keeper.ts`,
`lib/providers/codegraph-mcp-client.ts`, `lib/workspace/identity.ts`,
`lib/workspace/codegraph-store.ts`, `lib/pi/tools/ast-languages.ts`,
`lib/pi/tools/rewrite-ast.ts`, `lib/storage/sqlite/database.ts`, `package.json`,
`.github/workflows/ci.yml`, `docs/SEARCH_BENCH_OPTIMAL_USAGE.md`,
`docs/BASH_EXPLORATION_PATTERNS.md`, `benchmarks/sessions/reports/session-test-behavior.md`,
`benchmarks/reports/unified-search-arch.md`; upstream local examples under
`/home/sv-home/dev/upstream/{codegraph,fff,fff-pi,gentle-shell,pi-read-map,pi-hashline-readmap,deepseek-harness}`.

External sources fetched/retrieved 2026-12-20:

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
  <https://github.com/dolthub/doltlite>; Dolt repo <https://github.com/dolthub/dolt> and
  architecture <https://docs.dolthub.com/architecture/architecture>; Offshoot
  <https://github.com/sricola/offshoot>; libSQL <https://docs.turso.tech/libsql>; Turso embedded
  replicas <https://docs.turso.tech/features/embedded-replicas/introduction>; DuckDB
  <https://github.com/duckdb/duckdb>; LMDB <https://github.com/LMDB/lmdb>; RocksDB
  <https://github.com/facebook/rocksdb>; redb <https://github.com/cberner/redb>; SlateDB
  <https://github.com/slatedb/slatedb>.
