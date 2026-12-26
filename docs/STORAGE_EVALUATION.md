# Storage Evaluation (T19, S56/S58)

Measured evaluation of the current storage/indexing stack **instead of** migrating it (S56 forbids an automatic SQLite migration; identity, concurrency, transactions and invalidation come first). This document records what was measured, what each number implies, which alternatives remain candidates, and the questions each candidate would still have to answer. Nothing here asserts a finding that was not measured below; unmeasured options are named as candidates with open questions only.

## How to reproduce

```bash
node benchmarks/storage/storage-probe.ts --json
node --test tests/unit/storage-probe.test.ts
```

The probe is offline, uses only temp directories, cleans them up, and adds no dependencies. It measures the current production paths:
`ManifestStore` (`lib/code-intelligence/manifest.ts`, over
`node:sqlite` in WAL mode via `lib/storage/sqlite/database.ts`) and the
CIE indexer fact/manifest persistence paths (`lib/code-intelligence/indexer.ts`: per-file `getFact`/`putFact` inside the refresh loop, then one `replaceManifest`).

Two comparison points use only the bundled Node SQLite (`node:sqlite`, SQLite 3.51.3 on Node v22.23.3 at measurement time):

- (a) the same facts + manifest written through a single raw `BEGIN IMMEDIATE … COMMIT` transaction, with exact statement counting via a counting wrapper around a probe-owned `DatabaseSync`;
- (b) an FTS5 virtual table over the same documents, when the bundled SQLite exposes `fts5` (it did here; the probe detects and skips with a reason otherwise), with lexical query latency over 200 iterations.

Statement counting caveat: `ManifestStore` owns its `DatabaseSync` privately, so its internal SQL cannot be wrapped without changing production code. The probe therefore reports exact store **API call** counts for production paths, a documented lower-bound statement estimate per code path (see `statementsNote` in the JSON), and exact statement counts only for the probe-owned comparison databases.

## Measured run

Single run, 2026-12-26, Node v22.23.3, SQLite 3.51.3. Repeat runs vary (a contended run in the same session was 2–8× slower on several metrics); treat these as one sample, not a distribution. Synthetic corpus: 60 generated `.ts` files, 184,350 bytes total. Repo corpus: 676 `.ts` files under `lib/`, `contracts/`, `extensions/`, `tests/`, `scripts/` (≤800 files, ≤512 KB each), 10,184,183 bytes total. Fact payloads in the probe are small (`{path, symbols:[path], size}`); real indexer fact payloads are larger, so fact-write absolutes are lower bounds for the real indexer's payload sizes (see "Recommendation").

### Indexer build (synthetic workspace, production `indexer.ts`)

| Phase | Time | Blobs parsed |
| --- | ---: | ---: |
| Cold build (fresh store) | 1,464.7 ms | 60 |
| Warm refresh (same store, no changes) | 129.1 ms | 0 |
| Re-index after modifying 1 file | 99.4 ms | 1 |

The warm refresh parses nothing, and a one-file change reparses exactly one blob — content-addressed fact reuse works as designed (S58 "facts reused vs recomputed", "cost of indexing one modified file"). Cold cost is dominated by backend load + first parses, not by storage: the storage-only cold build of the same 60 files (below) is ~123 ms.

### Manifest store (production `manifest.ts`)

| Metric | Synthetic (60 files) | Repo corpus (676 files) |
| --- | ---: | ---: |
| Cold build (facts + manifest) | 122.7 ms | 915.6 ms |
| Warm reopen + read | 2.6 ms | 5.2 ms |
| No-change `replaceManifest` | 1.7 ms, revision 1→1, **0 rows written** | 6.0 ms, revision 1→1, **0 rows written** |
| One-change `replaceManifest` | 3.2 ms, revision 1→2, **1 row written** | 7.6 ms, revision 1→2, **1 row written** |
| Unchanged rows rewritten (one-change) | 0 | 0 |

The incremental update from `eb346f4` is confirmed by measurement, and the probe proves it directly: unchanged entries are submitted with a bogus `mtimeMs` sentinel, and the stored rows keep their original
`mtimeMs`, so unchanged rows are provably not rewritten — only the one
changed row is. A no-change refresh writes nothing and does not bump the revision, so other sessions' warm caches are not churned.

### Fact writes and lookups (production `manifest.ts`, per-file transactions)

| Metric | Synthetic (60) | Repo corpus (676) |
| --- | ---: | ---: |
| `putFact` per file | 1.95 ms | 1.33 ms |
| All fact writes | 116.9 ms | 896.6 ms |
| `getFact` per lookup | 0.098 ms | 0.082 ms |
| Store API calls in probe section | 465 | 1,081 |

`putFact` opens its own `BEGIN IMMEDIATE … COMMIT` transaction per file
plus a follow-up `SELECT created_at`, so cold-build fact persistence is dominated by per-transaction WAL commit cost — roughly 95% of the storage cold-build time in both corpora (116.9 of 122.7 ms synthetic; 896.6 of 915.6 ms repo). Lookups are cheap and single-statement.

### Comparison (a): single-transaction batch (raw probe DB)

| Metric | Synthetic (60) | Repo corpus (676) |
| --- | ---: | ---: |
| Batch fact inserts (1 transaction) | 1.4 ms | 9.9 ms |
| Batch manifest insert (same transaction) | 9.7 ms | 9.4 ms |
| Raw statements executed (counted) | 130 | 1,362 |
| Current-code fact writes (for contrast) | 116.9 ms | 896.6 ms |

The same rows, written in one transaction, are ~85× (synthetic) to ~90× (repo) faster than per-file `putFact` transactions. Note the comparison payload is the probe's small fact shape; the batched
`replaceManifest` already is a single transaction in production code,
so the manifest side shows no such gap (9.7 ms batch vs ~2–8 ms current incremental paths — the batch cost here includes writing all rows).

### Comparison (b): FTS5 (bundled SQLite exposes it)

| Metric | Value |
| --- | --- |
| Build (60 docs, 1 transaction) | 8.4 ms |
| Database size | 315,392 bytes for 184,350 bytes of docs |
| Lexical query (`MATCH 'rareterm'`, 200 iters) | p50 0.085 ms, p95 0.106 ms |
| Statements (counted) | 64 |

FTS5 was available and fast for lexical lookup on this corpus, at ~1.7× the raw text size in index storage. This measures latency and size only — not retrieval quality (Recall@K / MRR / nDCG, S58), and not code-identifier tokenization, which is where the current BM25 in
`project-index.ts` is suspected to win (S54/F14).

### Read latency (warm, production code)

| Operation | Synthetic p50 / p95 | Repo corpus p50 / p95 |
| --- | ---: | ---: |
| `readManifest` | 0.43 / 0.60 ms | 2.89 / 3.96 ms |
| `getFact` | 0.087 / 0.139 ms | 0.081 / 0.087 ms |

(n = 200 each.) Manifest read cost grows with entry count (it materializes every entry in one snapshot transaction, F09a) but stays in single-digit milliseconds at 676 entries.

### Database size, WAL, checkpoint

| Metric | Synthetic | Repo corpus |
| --- | ---: | ---: |
| DB bytes after indexing | 69,632 | 450,560 |
| DB bytes per file | ~1,161 | ~666 |
| WAL bytes before checkpoint | 613,912 | 4,136,512 |
| WAL bytes after `wal_checkpoint(TRUNCATE)` | 0 | 0 |
| Checkpoint time | 1.1 ms | 1.0 ms |
| Journal mode granted | `wal` | `wal` |

WAL is granted on this filesystem (no `wal-unavailable` fallback). The pre-checkpoint WAL is large relative to the DB because every per-file
`putFact` transaction appends frames that are only folded by checkpoint
on close/checkpoint; the DB file itself stays compact (~0.7–1.2 KB per file with the probe's small fact payloads). Checkpoint is ~1 ms at these sizes. (WAL size is captured before closing the store, since last-connection close checkpoints and removes `-wal`.)

### Event-loop delay and memory

- During the indexer cold build specifically (`monitorEventLoopDelay`, 10 ms resolution): max ≈ p95 ≈ 10.0 ms — refresh work is awaited in slices (backend load dominates, parses are per-file), so no long synchronous block was recorded there.
- Across the whole probe run: p95 51.8 ms, max 1,563 ms. The corpus section is a synchronous loop (676 sequential `putFact` calls with no awaits), so the event loop cannot turn during it; that max reflects probe structure (and any one long synchronous stretch), not a production async path. It is reported for completeness, not as an indexer property.
- RSS: 98.7 MB before, 197.8 MB sampled peak (+99.1 MB), 218.3 MB after the probe run. The delta covers loading the WASM syntax backend, holding both corpora in memory, and not returning freed memory to the OS — it is an upper-bound whole-probe figure, not an isolated build cost. A cleaner per-phase RSS attribution needs a dedicated run with corpora streamed rather than held.

## What each number implies for the current design

1. **Content-addressed reuse works** (S58): warm refresh parses 0 blobs, one modified file parses exactly 1. Any storage change must preserve this; it is the main reason cold/warm asymmetry is ~11×.
2. **Incremental manifest writes are fixed and cheap** (F10/eb346f4): 0 rows on no-change, 1 row on one-change, ~2–8 ms, revision semantics correct. There is no remaining "small change rewrites the whole manifest" cost to chase here.
3. **Per-file fact transactions dominate cold builds**: ~95% of storage cold-build time is `putFact` transaction-per-file overhead, and the measured single-transaction alternative is ~85–90× faster for the identical rows. This is the largest measured storage inefficiency. It also inflates pre-checkpoint WAL (9× DB size on the repo corpus).
4. **Reads are not the problem**: warm manifest p50 ≤ 2.9 ms and fact lookup p50 ≈ 0.08 ms at repo scale. No read-path migration is justified by these numbers.
5. **Storage size is not the problem**: ~0.7–1.2 KB/file (small probe payloads). Real fact payloads will raise this; measure with real payloads before drawing capacity conclusions.
6. **FTS5 is available and latency-competitive** for lexical queries, but only latency/size were measured. Retrieval quality and code-identifier tokenization are unmeasured and are exactly the properties S54 says decide BM25-vs-FTS5.

## Candidates named by S56 — open questions, not findings

- **SQLite WAL (already current)**: measured above. Open: is `wal_autocheckpoint` tuning or an explicit checkpoint policy needed at real payload sizes, or does transaction batching (below) make the WAL growth moot?
- **FTS5**: available in bundled SQLite 3.51.3, p50 0.085 ms lexical query. Must still answer: Recall@K/MRR vs current BM25 on a suitable retrieval dataset (S58); code-identifier tokenization (camelCase, snake_case splitting) vs `project-index.ts`; index-update cost on incremental refresh; field weighting. Candidate scope is the lexical index (S54), not facts/manifest.
- **sqlite-vec**: not measured (no extension load attempted; would add a native dependency decision). Must answer: can `node:sqlite` load it on all supported platforms without breaking the zero-dependency store? What measured retrieval gain over lexical+structural exists? Optional-vector clause in S56 applies — only with measured value.
- **Tantivy**: not measured (Rust/native dependency, new process or FFI surface). Must answer: does it beat FTS5 on retrieval quality for code identifiers enough to justify a second engine beside SQLite? Update/merge cost on incremental refresh? Distribution size?
- **LanceDB**: not measured. Must answer: measured vector-retrieval gain on an actual labeled set, embedding cost per file, dependency and platform footprint vs the current single-file store.
- **Dolt**: not measured. Must answer: does its versioning model fit per-worktree manifests keyed by Git common dir (S56: separate DB versioning from worktree state), or duplicate it? Operational cost of a server/binary vs embedded `node:sqlite`?
- **Rust/Node-API hotspots, libgit2/Git alternatives**: not measured; no hotspot in the measured paths justifies them yet (parser/backend load dominates cold builds, not storage).

## Recommendation: keep SQLite/WAL; measure more, then batch fact writes

**Keep** the current storage engine (SQLite via `node:sqlite`, WAL, content-addressed facts + per-worktree manifests). No measured number justifies migrating engines: reads are sub-ms to single-digit-ms, incremental manifest writes touch only changed rows, sizes are small, and reuse semantics (0-parse warm, 1-parse one-change) already hold. S56's ordering is respected: this task changes no production code.

**Measure more** before the next change, in this order:

1. Re-run the probe's fact section with **real indexer fact payloads** (sizes from an actual production store), since probe payloads are small by construction. If per-file transaction overhead still dominates (expected — it is per-transaction, not per-byte), the fix below is justified.
2. For FTS5 vs current BM25 (S54): a retrieval-quality run (Recall@K/MRR, code-identifier queries) — latency alone must not decide it.

**Change (next, separately tasked, not done here)**: batch fact writes in the indexer refresh loop into one transaction per refresh (or bounded batches), mirroring the already-batched `replaceManifest`. Measured headroom on identical rows: ~85–90× on fact-write time and a proportionally smaller pre-checkpoint WAL. This is a transaction-shape change inside the existing store, not an engine migration, and it must preserve F09/F10 semantics (revision reads inside the lock, optimistic concurrency, GC grace for in-flight facts) with the existing multi-process tests in `tests/unit/cie-facts-manifest.test.ts` as the regression net.

## What could not be measured

- Internal SQL statement counts of production `ManifestStore` (private `DatabaseSync`; only API-call counts + documented lower-bound estimates are available without changing production code).
- Retrieval quality (Recall@K/MRR/nDCG) for FTS5 vs BM25 — no labeled retrieval set in this probe.
- sqlite-vec, Tantivy, LanceDB, Dolt — not present in this environment and adding them would need dependency decisions outside this task.
- Real-payload fact sizes, multi-process contention, branch-switch and worktree-creation costs (S58 lists them; they need the integration matrix of T20, not this single-process probe).
- Isolated per-phase RSS/event-loop attribution (whole-probe figures reported with caveats above).

Additions: none beyond the three delegated files (`benchmarks/storage/storage-probe.ts`, this doc,
`tests/unit/storage-probe.test.ts`); no production storage code changed.
