# CIE workspace lifecycle — scenario matrix

How the Code Intelligence Engine (CIE) handles workspaces, git state, freshness,
and multiple instances. Every row states behavior that is implemented today and
covered by the named tests; anything not implemented is listed as a gap, not
implied. Companion: [`CODE_INTELLIGENCE_ENGINE_ARCHITECTURE.md`](CODE_INTELLIGENCE_ENGINE_ARCHITECTURE.md).

## Store layout: one default global database (configurable path), per-workspace manifests, shared facts

By default there is **one shared SQLite store file**, not one per checkout
and not one per worktree. It is a default, not a literal whole-machine
absolute: the path is configurable per `PI_CIE_INDEX_STORE` (or a manager
`storePath` option), so two differently configured paths are two stores;

- Path: `$PI_CIE_INDEX_STORE` when set, else
  `$XDG_CACHE_HOME/pi-code-intelligence/cie-index.db`, else
  `~/.cache/pi-code-intelligence/cie-index.db`
  (`lib/code-intelligence/indexer.ts`, `defaultCieIndexStorePath`).
- Hidden path segments are handled exactly as `isHiddenStorePath` codes it
  (`lib/code-intelligence/indexer.ts`): segments named `.cache`, `.local`, or
  containing `cache` are allowed. For any other hidden segment, a
  non-canonical store path is **refused** and never created; the canonical
  tail `<hidden>/…/pi-code-intelligence/cie-index.db` may be accepted —
  e.g. a new hidden XDG root — only when that hidden directory does not
  exist yet, is empty, or already contains `pi-code-intelligence`
  (reopening the CIE-created layout) — even when that directory also holds
  unrelated entries alongside `pi-code-intelligence`. It is **refused**
  only when that hidden directory is non-empty *without* a
  `pi-code-intelligence` entry, or is unreadable. The file is created
  lazily on first use.
- Tables (`lib/code-intelligence/manifest.ts`): `blob_facts` — parsed syntax
  facts (JS/TS and, since slice 4, multi-language) keyed by
  `(content_hash, parser, parser_version, kind)`, shared by every workspace;
  JS/TS facts keep parser `cie-syntax`/`v1`, kind `syntax`; multi-language
  facts use parser `cie-multilang-syntax`/`v1` and kind
  `multilang:<grammar>:<tier>` (tier = the grammar's static honesty tier:
  `verified-syntax`, `delegated-ast` or `textual-partial`); `manifests` — one
  row per workspace key with a monotonic `revision`; `manifest_entries` —
  that workspace's `path → content_hash` mapping. Whole source files are not
  stored as such, but the store is not source-free: alongside content hashes
  it persists the extracted syntax facts (`payload_json`), and those facts
  embed source-derived text — full statement/declaration/call text slices,
  signatures, identifiers, specifiers and paths. Treat the database as
  holding source-derived text with the same sensitivity as the indexed
  sources.
- **Schema refusal:** a database whose `PRAGMA user_version` is newer than the
  supported schema version (1), or that claims the CIE schema but lacks the
  tables, is refused (`unsupported-schema-version` / `invalid-schema`) instead
  of being downgraded or half-migrated. The manager then answers typed
  `unavailable` outcomes; searches surface that honestly.
- **Multi-language facts persisted (slice 4):** the provider's
  `attachMultilang` reuses stored facts without reparse when an index manager
  is supplied (`getStoredMultilangFacts`/`storeMultilangFacts`): a validated
  store hit is served without loading the backend at all, and a fully warm
  build never touches the backend loader. Only content-determined outcomes
  persist — `ok` facts (verified confidence, tier validated on restore) and
  `parser-failure` facts (persisted honestly as parser failures, never as
  `ok`) — while `grammar-unavailable` and textual-candidate fallbacks are
  never persisted and are re-derived per build, so an earlier missing backend
  cannot poison later builds. Corrupt or tier-mismatched payloads
  (`corrupt-payload`/`unusable-payload`) and bounded-payload refusals
  (`payload-too-large`, 8 MiB default cap) are named gaps
  (`multilang-fact-unusable:<path>` / `multilang-fact-not-cached:<path>:<reason>`)
  with an honest reparse fallback; the caller keeps using its in-memory facts.
  Without a manager, behavior is the previous in-memory-only parse (plus the
  per-process, per-root WASM parse cache).
- **Garbage collection:** superseded blob facts stay in `blob_facts` until an
  explicit `pruneUnreferencedFacts()` store call. Nothing in production runs
  it automatically, so the store can grow with churned blobs.

## Workspace identity

- Session workspace identity (`lib/workspace/identity.ts`) is
  `sha256(root ␀ gitCommonDir)` over the canonical checkout root. It is
  resolved with `git rev-parse --show-toplevel --git-common-dir --git-dir`
  (with `GIT_OPTIONAL_LOCKS=0`, a bounded timeout, and no prompt path).
  Branch and HEAD are provenance metadata only; they never change the id.
- **Non-git fallback:** a directory git does not recognize (or a missing git
  binary) still resolves, to the canonical directory with an empty common
  dir and no branch/HEAD metadata. Only an unresolvable cwd, cancellation,
  timeout, or a spawn failure other than "binary absent" leaves a workspace
  unresolved.
- The CIE **manifest key** (`deriveCieWorkspaceKey` in the indexer) is derived
  without spawning anything: an explicit key if supplied, else
  `sha256(workspace.id ␀ gitCommonDir ␀ canonicalRoot)`, reading `.git` /
  `commondir` files directly. Two linked worktrees therefore get **distinct
  manifests** (different roots) over the **same shared `blob_facts`**.
- No root is ever registered by scanning: a workspace enters the manager only
  when a structural call (`search`/`open`/`synchronize`) names its root.
  Bash commands and edits do **not** register roots; after a workspace has
  been refreshed once, proven mutations in it are forwarded to the manager
  (see Freshness), but an unprimed workspace is never force-built by a
  mutation.

## Scenario matrix

| Scenario | What happens | Evidence |
|---|---|---|
| First search in a workspace | Snapshot loads lazily through the manager; blobs not yet in `blob_facts` are parsed for that load, the workspace manifest is committed (revision bump). Nothing runs at import, registration, or session start. | `indexer.test.ts` lazy-start tests; `pi/index.test.ts` CIE composition test |
| Second search, nothing changed | Provider warm cache hit: no rescan, no reparse. Manager status still reports the same store revision and no pending work. | Provider HEAD-token warm-hit test; manager reuse tests |
| Branch switch via ctx (new `head`/`branch` shown by the host) | The provider cache key includes the ctx HEAD/branch tokens, so the entry misses and rebuilds; the new branch's content is served, never the old branch's. | `code-intelligence.test.ts` T22 ctx-token test |
| Branch/HEAD switch on disk, same ctx (e.g. `git checkout` in a terminal, or a commit) | File changes alone do not move any token in ctx, so the provider additionally reads the on-disk `.git/HEAD` token (ref + sha, incl. linked worktrees and packed refs) on every warm hit. A change misses the cache and rebuilds. A HEAD change *during* a build discards that build and retries (bounded); a HEAD that keeps changing yields an honest `backend-failure` and caches nothing. | T22 on-disk HEAD tests; mid-build retry test; T2/T3 manager-backed branch-switch test |
| Linked worktree added later | Registering its root is lazy (no load). The first search/refresh there builds its own manifest, reusing facts already stored for identical blobs — zero reparse for shared content. | T3 linked-worktree test in `indexer.test.ts` |
| Worktree removed / root deleted | Manager refresh answers `invalid-root`; the provider answers `backend-failure` with reason `missing-index`. Neither serves the stale manifest as fresh or fabricates `ok`. A held snapshot may still be *labelled* stale by the manager, which is the honest form of the same fact. | T3 removed-root tests (manager + provider) |
| Stale manifest (files changed, no refresh yet) | The manager labels the held snapshot `stale` with reasons (manifest revision moved, or per-entry byte-hash mismatch) — never `fresh`. The provider misses its warm entry when the manager reports pending/refreshing/stale or a moved store revision, and rebuilds. Returned refs are additionally byte-verified per query, so edited ranges surface as `stale`, not `verified`. | Manager stale-labelling test; provider T2 tests |
| Edit/write/rewrite by the agent | The mutation-result hook forwards each proven changed file to the session manager (`notePathChanged`, workspace-relative, debounced). The next search sees the manager pending (or refreshed) and rebuilds — new bytes, new hashes, the old definition gone — without needing `synchronize`. Failed/no-op results note nothing. | Mutation-notifier tests; provider T2 note test; pi composition T2 test |
| Bash mutation (command writes files) | A possible-mutation successful bash result (exit 0, or no exit code reported and no error) notes the primed workspace containing the call's resolved target workdir: `event.input.workdir` when present (absolute as-is, relative resolved against the call cwd), else the call cwd. Provably read-only single commands (`pwd`/`ls`/`cat`/`head`/`tail`/`wc`/`grep`/`rg`/`find` read forms, `git status` in safe non-verbose recognised forms, the exact `git branch --show-current`, trivial `echo`/`printf`/`true`/`test`/`which`, `node -v`, …) are skipped **only in recognised read-only option forms**: every option must be in that command's allowlist — the allowlist is conservative, so write-capable forms (`git diff --output=patch`, `--ext-diff`, `-o`, `rg --pre`/`--pre-glob`, `find -fprint`/`-fprintf`/`-delete`, `sed -i`) and any unrecognised option count as a possible mutation. For Git the allowlist is deliberately minimal and conservative: **only safe non-verbose `git status` (safe non-verbose status arguments only) and the exact `git branch --show-current` are provably read-only; verbose status (`-v`/`--verbose`, including combined short forms such as `-sv`) counts as a possible mutation because it can emit patch output (`diff --git ...` for a staged file); every other git command — `git diff`, `git show` and `git log` in every form, including with `--no-ext-diff --no-textconv`, `--oneline`, `--binary`, `--check`, pickaxe `-S`/`-G`, line-history `-L` and `--output` tricks — counts as a possible mutation.** Proving diff-producing forms safe is unsound: repo config (`diff.external`, `diff.<driver>.textconv`) and gitattributes can make the diff machinery execute configured external diff/textconv drivers, which may write files, and Git's option surface (required-value options hiding a following `--output`, ever-more-obscure diff-producing options) is too large to prove soundly. A false-positive freshness note is accepted by design (it is debounced and cheap) — never a missed write. Any redirection, pipe, write-ish or unknown command still counts as a possible mutation and notes the target workspace — preferring a false-positive note over a missed write. When several primed workspaces contain the target (a nested repo inside a primed parent), the most specific (deepest-root) workspace is the one noted. | Workspace-notifier test; bash workdir/read-only tests in `mutation-result.test.ts` |
| External edit (editor, terminal, another tool) with watcher delivery | `fs.watch` on the workspace root notes the changed path; debounced refresh follows. Recursive watching is preferred, with a non-recursive fallback when the recursive call throws (if that also throws, the error is recorded in the manager status limits and no watcher runs). With `watch: true`: an explicit `start()` watches every workspace registered at that moment; a workspace *newly* registered after the manager has started (explicitly or implicitly) is watched on registration, before its first refresh. The implicit start case differs: a first refresh sets the manager started but watches only the workspace that refresh just completed — another workspace registered *before* that refresh stays unwatched until its own successful refresh, an explicit `watch()` call, or a later explicit `start()`. Events naming hidden path segments are ignored, and events for the manager's own store DB and sidecars (`-wal`/`-shm`/`-journal`) are ignored even when the store lives inside the watched root (resolved store path compared relative to the root), so a refresh never self-triggers. | Watcher tests in `indexer.test.ts` (incl. in-checkout store); production `watch: true` composition test |
| External edit with watcher delivery missed (some filesystems/platforms drop events) | Honest gap: per-ref byte verification still refuses to serve edited ranges as verified, and a manager revision move by any other writer is detected. But a brand-new symbol from an edit that produced **no** watcher event, **no** mutation note, and **no** store revision move can be missed (stale `no-matches`) until the next refresh trigger. Polling (`pollIntervalMs`) exists as an option but is **off** in production composition. | Documented limitation; manager verification is the last line of defence |
| `cwd` / `workdir` / scope targets another project | The call's resolved workspace root decides the manifest key; other projects get their own manifests in the same store and share blob facts by hash. `AuthorizedScope.readRoots` is the only read grant: a root outside it is denied fail-closed and writes no manifest. | Scope-denial test; two-workspace composition test |
| Nested repository inside a larger checkout | CIE workspace identity root is still the nearest git toplevel (`git rev-parse --show-toplevel` in `identity.ts`): targeting the nested repo gives it its own workspace root/common dir and manifest, and a snapshot walks that nested root only. Read authorization follows `lib/workspace/scope.ts` containment: an authorized parent read root covers descendants, so granting the parent authorizes reads under the nested root — but it does not merge the nested repo into the parent workspace or widen the snapshot beyond the targeted root. | Identity resolution semantics (`identity.ts`); scope containment (`scope.ts`) |
| Two Pi instances / sessions, same cwd | Separate processes, each with its own provider cache and manager state, over the one (default) store file. SQLite serializes the fact/manifest **commits** (`BEGIN IMMEDIATE` transactions, `busy_timeout`, WAL requested at open), not whole refreshes: the scan-and-parse phase runs outside any transaction, so two concurrent cold managers can both parse the same blob before either commits facts — bounded duplicate work, never corruption, because facts are content-addressed and identical blobs dedupe to one fact row at commit. When one side commits a real content change, its manifest revision moves: the other side's manager/provider detects the moved store revision and rebuilds instead of silently claiming its cache is fresh. An unchanged refresh is a no-op (identical-entry `replaceManifest` keeps the stored revision), so alternating searches on two warm providers with unchanged files do not churn the revision. Last commit wins; facts are content-addressed so no interleaving corrupts them. | T4 concurrent-managers test; T4 two-provider tests (incl. stable-revision alternating search) |
| Two Pi instances, different worktrees of one repo | Distinct manifest keys and manifests, shared `blob_facts`. A refresh in one worktree never rewrites the other's entries. Committed facts are reused on later loads/refreshes in either worktree; concurrent cold worktrees may both parse the same blob once before either commits, then dedupe to one fact row at commit (bounded duplicate work). | Multi-worktree sharing tests |
| Subagent delegation (separate Pi process) | Same as any other instance: its own in-memory caches, the shared on-disk store. Same-cwd subagents share the manifest and observe each other's revision moves; subagents in another worktree load that worktree's manifest lazily on first use. Nothing is registered for a subagent's cwd until it actually searches there. | T4 tests (in-process stand-ins for separate sessions — see Guarantees) |
| `synchronize` called explicitly | Forces a fresh manager `refreshWorkspace` scan (bypassing held-snapshot reuse) and rebuilds the provider entry; reports pending-before diffs computed from entry hashes. If entries are unchanged the manifest replace is a no-op and the store revision does not move. The freshness paths above exist so correctness no longer depends on callers remembering it. | Existing synchronize tests; provider held-reuse test |
| Session shutdown / reload | The session manager closes its own watchers, timers, and store connection (idempotent). The store file persists; the next session's manager reuses committed facts and parses nothing for unchanged blobs. | Session lifecycle test in `pi/index.test.ts` |
| Store schema too new / store unavailable | Typed `unavailable` at the manager and a typed failure outcome at the provider — never a silent downgrade, never a fabricated empty index. | Schema refusal in `manifest.ts`; manager unavailable outcomes |

## Git usage

CIE uses git in exactly two bounded ways, and nothing else:

1. **Identity:** `git rev-parse --show-toplevel --git-common-dir --git-dir`
   during workspace resolution (see above).
2. **HEAD token:** the provider reads `.git/HEAD`, loose refs, and
   `packed-refs` files directly (no process) to detect branch switches and
   commits between calls.

There are **no git hooks, no `git status`, no index/working-tree scans** in
CIE. Dirty/untracked state is derived from the bounded snapshot loader's own
walk (respecting ignore rules and caps), not from git. A branch switch is
therefore not "hooked" — it is detected by comparing HEAD tokens and file
hashes at call time.

## Multi-instance guarantees (actual, not aspirational)

- **Coordination primitives:** SQLite WAL (requested at open; if the
  filesystem cannot provide it, the open continues in SQLite's chosen journal
  mode), `busy_timeout` (default 5000 ms), `BEGIN IMMEDIATE` write
  transactions for fact/manifest commits, and the per-manifest **revision**
  counter as the cross-writer freshness signal.
- **No leases, no epochs, no daemon.** There is no lock file, lease registry,
  epoch counter, or shared background process. Each Pi process owns only its
  own in-memory state and its own store connection.
- **What revision detection buys:** if instance A commits a refresh, instance
  B's next search does not silently serve its pre-refresh cache as fresh —
  B's provider gate compares the store revision against the revision its
  entry was built from and rebuilds (reusing committed stored facts, no
  reparse of known blobs).
- **Honest proof boundary:** the concurrency tests exercise two managers and
  two providers over one store file in one process (the same code paths and
  SQLite locking, without OS-level process scheduling). Cross-process
  contention beyond `busy_timeout` (e.g. a writer holding a transaction past
  the timeout surfaces as a typed unavailable/failure outcome) is bounded by
  SQLite's own guarantees but is not separately stress-proven with spawned
  processes here.

## Freshness pipeline (production)

1. **Watch:** production composition creates the session manager with
   `watch: true`. An explicit `start()` watches all workspaces registered
   at that moment, and a workspace newly registered after the manager has
   started is watched on registration (before its first refresh). But an
   implicit start — the first refresh, which flips the manager to started
   without calling `start()` — watches only the workspace that refresh
   completed; any other workspace registered before that refresh stays
   unwatched until its own successful refresh, an explicit `watch()`
   call, or a later explicit `start()`. Watchers are torn down
   on manager close. Recursive `fs.watch` is preferred, falling back to
   non-recursive when the recursive call throws; a watcher error (on
   creation or via the watcher's `error` event) is recorded as a
   `cie-watcher-error:` status limit instead of throwing. No poll
   interval is configured in production.
2. **Mutation notes:** proven `edit`/`write`/`rewrite` results note their
   file; possible-mutation successful `bash` results note their resolved
   target workspace (provably read-only single commands are skipped). Notes
   are no-ops for workspaces never refreshed, so they never force a build.
3. **Provider gate:** a warm hit requires the on-disk HEAD token to match
   *and* (manager-backed) the manager to be non-pending, non-refreshing,
   non-stale, with an unmoved store revision. Otherwise the entry rebuilds
   through the manager — reusing the manager's held fresh snapshot only
   when *all* of these hold: an existing entry for that exact cache key
   hit and passed the warm HEAD-token check, the miss was manager-driven
   (pending/refreshing/stale/moved revision), the held snapshot itself is
   fresh with a store revision matching the manager's current revision
   and nothing pending/refreshing/dirty, this is build attempt 1, and
   the hit's recorded disk HEAD token still equals the token read at
   that build attempt (no second scan). A cold entry, a branch/HEAD ctx
   change, a HEAD-token/root miss, a HEAD switch landing between the
   warm check and the build-attempt token read (or during the build, on
   retry), or `synchronize` always rescans, reusing stored facts for
   unchanged blobs.
   An identical manifest replace is a no-op: it does not bump the revision.
4. **Per-ref verification:** every returned range is verified against
   current bytes with the snapshot's content hash, independent of all of
   the above.

Debounce: mutation/watcher notes schedule a manager refresh after a short
debounce (50 ms default). A search that arrives during the debounce does
not wait for the timer — the provider gate misses and the rebuild refreshes
immediately (coalesced with any in-flight run), and starting that refresh
cancels the pending debounce timer so the change is not scanned twice.

## Remaining gaps

- Watcher-event loss on some filesystems/platforms can delay discovery of
  external edits until a mutation note, a revision move, a `synchronize`,
  or a poll (off by default) triggers a refresh; see the matrix row above.
  Per-ref verification prevents serving edited bytes as verified in the
  meantime, but brand-new symbols can be missed in that window.
- Cross-process store contention is handled by SQLite timeouts and typed
  failures, not proven under spawned-process stress.
- Superseded blob facts accumulate until an explicit prune (no automatic
  garbage collection).
- Multi-language facts persist and are reused across sessions/worktrees
  (slice 4, above); what remains per-build is only the never-persisted
  environment-dependent outcomes (`grammar-unavailable`, textual-candidate
  fallbacks) and any fact the bounded/corrupt payload path refused to cache
  (named gap + reparse). Without an index manager, multi-language parsing is
  in-memory-only per process.
- Manifest revision movement now means "entries changed": an identical
  `replaceManifest` (same path→contentHash/sizeBytes) is a no-op that keeps
  the stored revision and rewrites nothing, so unchanged refreshes and
  alternating warm-provider searches do not churn other sessions' caches.
