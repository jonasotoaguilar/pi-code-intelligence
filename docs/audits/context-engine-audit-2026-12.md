# Context Engine audit and correction record (December 2026)

Four read-only review fronts (legibility/maintainability, correctness/tests, scalability/optimization, security/trust) audited the current application state at `27da50b`. This record lists confirmed findings, their disposition, and explicitly deferred lower-priority work. Correction branch: `feat/context-engine-audit-fixes`; feature document: `odd/tasks/context-engine-audit-fixes.md`.

## Fixed (implemented on the correction branch)

### Security and trust boundaries
- Untrusted workspaces no longer inject repository `AGENTS.md`/`README`/docs as authoritative stable-prefix rules: project-context prompt delivery requires `projectTrusted`; otherwise it returns an honest unavailable line. Trusted-workspace behavior and a regression test cover both paths.
- Activity cutoff now uses committer time (`timestampMs` / `%ct`) consistently for commit items and cutoff verification instead of author date, so a retroactive author date cannot bypass a pre-task cutoff.
- Invalid/unparsable activity cutoff fails closed (`cutoff-violation`) for both search and get; it is never interpreted as "no cutoff".
- CodeGraph MCP proxy spawn uses the minimal inherited environment (not full `process.env`) and caps buffered stdout; an oversized stream kills the proxy instead of growing memory without bound even though the runtime is disabled.
- `CommandRunner` spawns POSIX children detached in their own process group and signals the group on timeout/abort (with direct-child fallback), so grandchildren are not left running.

### Correctness and lifecycle
- `session_tree` clears pending visibility state (and invalidates branch-switch claims) so stale `present` observations cannot be revived from the abandoned branch.
- `DeliveredFunctions` has a bounded FIFO registry (512 files / 512 blocks) with tests, matching sibling evidence/snapshot caps.
- Render output uses one completeness predicate for both the Stop line and the footer; a `complete` coverage label with unresolved/limits/truncated no longer produces contradictory "no limits" guidance.
- Watcher error limits mark the manager moved and disable held-snapshot reuse, forcing a rebuild instead of serving stale evidence after a watcher failure.
- Prompt volatile/project sections truncate by UTF-8 byte cap without splitting code points.

### Maintainability, scalability and contracts
- `testIntelligence` and `semanticIntelligence` gate seams are typed optional fields on `StructuralProvider`; retrieval no longer casts through a local untyped interface.
- `PROJECT_TIGHTEN_ONLY_PATHS` is derived from the feature schema keys minus an explicit legacy allowlist, so new feature gates are tighten-only for project configuration automatically.
- Provider workspace entry cache is bounded LRU (4 entries), preventing unbounded snapshot memory across workspaces/branches/worktrees.
- Audit findings and deferred items are recorded in the feature document and this report.

## Deferred (documented, not implemented in this slice)

- **Full-rescan optimization**: replacing full snapshot rehash/reparse with a stat/mtime fast-path conflicts with the byte-hash honesty guarantee unless designed with careful fallback/threat analysis; incremental `dirtyPaths` refresh and bounded concurrent file reading are the recommended follow-up with replay/large-repo benchmarks.
- **Per-query lexical re-tokenization** in project doc and activity search: precompute term frequencies/inverted maps at index build (medium change; lower urgency under current gates/sizes).
- **Hook duplication** between retry-nudge and verification-nudge plus helper duplication for path normalization: refactor candidates, no behavior defect found.
- **Bash workdir scope**: `bash` retains host-level user authority; documenting this trust-model limitation is preferred over silently changing host bash semantics. Prompt-injection framing for advisory surfaces is defense-in-depth, not a security boundary.
- **Flaky timing tests**: replace remaining fixed `setTimeout` negative assertions with idle/status polling in a dedicated test-hardening task.
- **Prompt/memory text framing**: all injected advisory surfaces remain model-guidance, not executable barriers; repository docs in untrusted workspaces are already omitted authoritatively.

## Verification references
- Unit/focused suites recorded per commit in the feature document Log; full gates are run before merge.
- No new dependencies, models, tools, resident language servers, or automatic lint/test/build execution were added by the audit fixes.
