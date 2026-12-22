---
title: Internal data and provider contracts
owner: jonasotoaguilar
sources:
  - contracts/*.ts
  - lib/storage/**
  - lib/providers/**
verified: 633b2b7
status: draft
---

# Internal data and provider contracts

Proposed TypeScript shapes. These contracts carry evidence, execution results and storage between modules; they are internal, so no agent and no model sees them directly.

Rules that apply to every contract below:

- **Validate at the boundary.** Implement runtime validation at external boundaries and derive types where practical.
- **Opaque, scoped, versioned IDs.** All IDs are opaque, scoped and versioned.
- **Host-independent.** Keep these contracts host-independent; never use Pi types in core contracts.
- **No secrets by default.** Never persist secrets by default.
- **Where the types live.** `contracts/evidence.ts` holds the evidence types, `contracts/ports.ts` the provider and storage ports, and `contracts/comparison.ts` the semantic-delta vocabulary; the knowledge provider (`KnowledgeProvider` below) is implemented behind the knowledge flags, which ship off (plan §11 W03 and A01); it is P1 and no shipped default uses it yet. The operation fingerprint itself is `lib/output/fingerprint.ts` (`OperationFingerprint`), because its adapter domain is the output engine's.
- **Requirement IDs.** `E-12` is defined in [PRD section 5](../PRD.md#5-functional-requirements); P1 and EXP follow the [PRD release policy](../PRD.md#4-release-policy).

## Contents

| Section | Answers |
|---|---|
| 1 | Provider and request contracts |
| 2 | Storage schema and indexes |
| 3 | Invariants and test vectors |
| 4 | Shell observations |

## 1. Provider contracts

```ts
interface WorkspaceIdentity {
  id: string;
  root: string; // canonical checkout root
  gitCommonDir?: string;
  gitDir?: string;
  head?: string; // metadata, not proof of freshness
}
interface RequestContext {
  workspace: WorkspaceIdentity;
  sessionId: string;
  branchId: string;
  callId: string;
  parentCallId?: string;
  role: string;
  modelProfile: string;
  authorizedScope: AuthorizedScope;
  deadlineMs: number;
  signal: AbortSignal;
}
interface AuthorizedScope {
  readRoots: readonly string[];
  allowedTools: readonly string[];
  policyVersion: string;
}
interface SourceRef {
  workspaceId: string;
  relativePath: string;
  contentHash: string;
  startLine: number;
  endLine: number;
  symbol?: string;
  indexGeneration?: string;
  // P1 extension (E-12): absent means `code`, so existing values stay valid.
  contentKind?: ContentKind;
  /** The extracted unit this range is, and how it was addressed. */
  unit?: ExtractedUnit;
}

/** Classification by content, not by extension alone; unknown and mixed are preserved. */
type ContentKind = "code" | "docs" | "config" | "unknown" | "mixed";

/** One addressable unit inside a resource, with the exact bytes it covers. */
interface ExtractedUnit {
  kind: "section" | "property" | "text";
  /** Markdown heading ancestry, outermost first; disambiguates duplicate headings. */
  headingAncestry?: readonly string[];
  /** Documented key path: a JSON Pointer (RFC 6901) for JSON, an equivalent path for YAML/TOML. */
  propertyPath?: string;
  /** Extraction produced a verified range, an exact-line fallback or nothing structured. */
  extraction: "structured" | "line-fallback" | "unsupported";
  /** Parser identity and version that produced the range, so a span is attributable. */
  parser: string;
  /** True when the unit was cut by a size or line bound rather than ending naturally. */
  truncated: boolean;
}
interface Evidence {
  id: string;
  kind:
    | "source"
    | "symbol"
    | "relation"
    | "text-match"
    | "test"
    | "history"
    | "pattern"
    | "diagnostic"
    | "document-section" // P1: a Markdown section, ancestry in `refs[].unit`
    | "configuration"; // P1: a configuration property block, key path in `refs[].unit`
  provenance: { provider: string; operation: string; revision: string; extraction?: string };
  confidence: "verified" | "inferred" | "ambiguous";
  freshness: "current" | "stale" | "unknown";
  refs: readonly SourceRef[];
  // Use discriminated subtypes for kind-specific records rather than arbitrary strings.
}
interface EvidenceResult<T> {
  items: readonly T[];
  completeness: "complete-within-scope" | "partial" | "unknown";
  unresolved: readonly string[];
  limits: readonly string[];
}
interface ProviderCapabilities {
  search: boolean; inspect: boolean; relationships: boolean; impact: boolean;
  sync: boolean; consistentSnapshot: boolean; cancellation: boolean;
  languages: readonly string[];
}
interface StructuralProvider {
  capabilities(): ProviderCapabilities;
  open(ctx: RequestContext): Promise<void>;
  search(ctx: RequestContext, query: SymbolQuery): Promise<EvidenceResult<Evidence>>;
  inspect(ctx: RequestContext, ref: SourceRef): Promise<EvidenceResult<Evidence>>;
  relationships(ctx: RequestContext, query: RelationQuery): Promise<EvidenceResult<Evidence>>;
  impact(ctx: RequestContext, query: ImpactQuery): Promise<EvidenceResult<Evidence>>;
  status(ctx: RequestContext): Promise<IndexStatus>;
  synchronize(ctx: RequestContext): Promise<SyncResult>;
  close(): Promise<void>;
}

/** What the knowledge provider can actually do in this workspace; capability false is reported. */
interface KnowledgeCapabilities {
  /** Content kinds this provider can classify and retrieve here. */
  kinds: readonly ContentKind[];
  /** Formats with a verified-range parser; everything else is line fallback. */
  structuredFormats: readonly ("markdown" | "json" | "yaml" | "toml")[];
  lineFallback: boolean;
  cancellation: boolean;
  /** True only when a persistent index exists and passed its own probe. */
  index: boolean;
}

/** Narrow port; the provider returns evidence and never renders or calls the host. */
interface KnowledgeProvider {
  capabilities(): KnowledgeCapabilities;
  /** Bounded discovery of eligible resources; returns candidate locations, not bodies. */
  discover(ctx: RequestContext, query: ResourceQuery): Promise<EvidenceResult<ResourceCandidate>>;
  /** On-demand extraction of addressed units; every span is sliced from current bytes. */
  extract(ctx: RequestContext, request: ExtractRequest): Promise<EvidenceResult<Evidence>>;
  close(): Promise<void>;
}

interface ResourceCandidate {
  relativePath: string;
  contentKind: ContentKind;
  sizeBytes: number;
  discoveredBy: "ripgrep" | "filesystem" | "explicit-path";
}

interface ResourceQuery {
  /** Terms, paths or property names to match; language-neutral shapes only. */
  terms: readonly string[];
  kinds: readonly ContentKind[];
  paths?: readonly string[];
  maxCandidates?: number;
}

interface ExtractRequest {
  relativePath: string;
  expectedContentHash?: string;
  selector?: { section?: string; propertyPath?: string; lines?: { from: number; to: number } };
  /** Bound on the returned unit; a cut is reported, never hidden. */
  maxLines?: number;
  maxBytes?: number;
}
interface TaskContext {
  task: string;
  workspaceId: string;
  role?: string;
  intent?: "locate" | "debug" | "implement" | "refactor" | "test" | "verify";
  targetPaths?: string[];
  targetSymbols?: string[];
  allowedEditPaths?: string[];
  baselineRef?: string;
  acceptanceCriteria?: string[];
}
interface ExecutionOutcome {
  executed: boolean;
  status: "success" | "failure" | "cancelled" | "timeout" | "unknown";
  exitCode?: number;
  signal?: string;
  durationMs?: number;
}
interface OperationKey {
  workspaceId: string; sessionId: string; branchId: string;
  toolName: string; cwd: string; operation: string;
  argsHash: string; environmentHash?: string; scopeHash: string;
  adapterVersion: string;
}
interface ToolResultSnapshot {
  id: string; key: OperationKey; callId: string; revision?: string;
  execution: ExecutionOutcome;
  captureLevel: "raw" | "host-received" | "partial" | "none";
  completeness: "complete" | "partial" | "unknown";
  contentHash: string; rawBlobId?: string; normalizedBlobId?: string;
  renderedBlobId?: string; receivedAt: string;
}
interface ResultDelta {
  id: string; snapshotId: string; baselineId?: string;
  // As implemented in `contracts/comparison.ts` and produced by `lib/output/comparison.ts`:
  // `full` and `reused` belong to the no-baseline and deduplication paths (O05/O06) and are not
  // produced yet, and `unknown` was added because an exact comparison that cannot be proven must
  // not read as `unchanged`.
  state: "unchanged" | "changed" | "unknown";
  changes: readonly DeltaChangeKind[]; // every observed change, not one exclusive label
  reason?: "fingerprint-mismatch" | "record-kind-mismatch" | "format-mismatch" | "capture-not-exhaustive";
  total?: number; added: number; removed: number; modified: number; unchanged: number;
  // A full git log window explains departures instead of implying deletion.
  outsideWindow?: number;
  completeness: "complete" | "partial" | "unknown";
}
interface ContextVisibility {
  sessionId: string; branchId: string; workspaceId: string;
  resourceId: string; deliveredMessageId?: string;
  contextEpoch: number;
  status: "pending" | "visible" | "uncertain" | "absent";
  baselineChain: readonly string[];
}
```

The provider query types (`SymbolQuery`, `RelationQuery`, `ImpactQuery`, `IndexStatus`, `SyncResult`) are implemented in `contracts/evidence.ts`; `ResourceQuery` and `ExtractRequest` above are P1 shapes to finalize with the knowledge provider, and neither is a general-purpose query language.

Rules for provider outcomes:

- Capability false yields a typed unsupported result, not a fabricated empty.
- Distinguish no matches, unsupported, stale, denied, timeout, partial, cancelled and backend failure.
- A mutating index operation blocked by another owner's live workspace lease is a `backend-failure` with reason `lease-held` and the observed index state in the detail; it is never a silent success and never a second concurrent writer. A read under a foreign lease proceeds from `status` and reports the skipped mutation as an explicit limit.
- Use typed errors or discriminated outcomes; avoid throw for normal partial states.
- Never serialize AbortSignal or full host context into persistence.

## 2. Storage schema and indexes

Use migrations owned by the plugin, in a database separate from the structural index. `lib/storage/sqlite/migrations.ts` creates `workspaces`, `sessions`, `tool_results`, `blobs`, `telemetry_events`, `leases` and (migration 3) `result_deltas` today; the other rows below are proposed (columns subject to SPIKE-02/03; all foreign keys and scoped lookup validated):

| Table | Key / indexes | Purpose |
|---|---|---|
| workspaces | id, unique canonical root/common dir | identity and provider config |
| workspace_revisions | workspace + revision/generation | freshness metadata |
| backend_instances | workspace + provider/version | status, ownership, lease |
| leases | workspace (unique), owner = session+process, expires | concurrency coordination: one live owner per workspace, takeover only at or after expiry |
| sessions | session + branch + workspace | actor/profile provenance |
| task_contexts | session + task | authorized task metadata, bounded retention |
| operations | operation hash, workspace/session/branch | comparison domain |
| tool_results | id, operation+time, call ID | execution, capture/completeness, blob refs |
| result_deltas | id (unique), workspace+session+branch+operation+insertion order; snapshot, baseline | semantic diff and chain; counters, change kinds and completeness only, because the current normalized record is already stored with the current `tool_results` row |
| source_references | workspace+path+hash+range | exact evidence anchors |
| evidence_resources | id, workspace+revision | typed evidence cache; also holds `document-section` and `configuration` evidence with their `ExtractedUnit` metadata, so no parallel document registry exists |
| context_visibility | session+branch+resource+epoch | observed delivery state |
| context_handoffs | source/recipient session + evidence | scoped explicit transfer P1 |
| architecture_patterns | workspace/scope+pattern ID | declared/approved rules P1 |
| historical_relationships | repo+revision+path pair | co-change metadata P1 |
| telemetry_events | time, run/session/call | local measurements |
| benchmark_runs | run ID, variant, task ID | reproducibility metadata |
| blobs | content hash + scope, size, retention | bounded raw/normalized/rendered storage |

A persistent documentation index (EXP) adds its own tables in the same per-checkout database, never in the structural index's: `knowledge_documents` (workspace, path, content hash, kind, size, parser version) and an FTS5 virtual table over section/property text with `external content` pointing at verified rows. Rows are removed transactionally when a file is deleted, renamed or rehashed, and an index hit is a candidate whose bytes are verified before it is rendered. These tables are proposed, not implemented, and are created only after SPIKE-07 confirms FTS5 in the runtime; [ADR-0011](../docs/adrs/0011-knowledge-retrieval-feasibility.md) observed it on Node 22.23.4 and 26.8.1, and 22.19.0 remains unverified.

Rules for storage:

- **Schema.** Use unique constraints, transactions, a bounded busy timeout and an explicit migration version.
- **Authorization first.** Scope keys are not substitutes for authorization; enforce it before the query and before delivery.
- **Blobs.** Store immutable blobs with atomic temp+rename and a verified hash; reference counts or mark/sweep with lease safety.
- **Cleanup.** Delete expired entries and orphan blobs, never unrelated files.
- **Secrets.** Logs, code and prompts may contain secrets; no global cross-user store and no default external transmission.
- **Degraded storage.** Raw storage may be disabled, partial, redacted or expired; recall reports this honestly.
- **Telemetry.** Retains counts and hashes only unless the user opts in locally; no automatic sharing of agent conclusions.

**Provider-response telemetry (implemented, harness-insights T2).** The base v1 event contract (`contracts/telemetry.ts`) is unchanged; assistant responses observed on the pinned Pi 1.10 stream (`turn_start`, `message_start`, `message_update`, `message_end`) record one local `provider-response` event per response (`lib/telemetry/types.ts`), carrying only numbers the host exposed on `AssistantMessage.usage` and event timestamps: input/output/cache-read/cache-write/cache-write-1h/reasoning/total tokens, `ttftMs` and `turnDurationMs` when observed, and the host cost with an explicit source — `provider-reported` only when the pinned `cost.totalFromProvider` flag is true, `catalog-estimated` for Pi's catalog-derived total, `unknown` (no total recorded) whenever the host reported no usable total, including component-only costs; `ttftMs` is set only by an actual non-empty content/toolcall delta or completed block, never by an empty block start. Unreported usage stays absent, never a fabricated zero, and the separate `bytes/4` tool token estimate keeps its `not-billing` label. In `telemetry_events` a response persists as its base row plus integer token-count rows, a per-source cost presence row (float dollars never enter the integer count/bytes columns; exact totals live in the session's retained events that `doctor` reads), and TTFT/turn-duration rows carrying `durationMs`. When no tool arm emits telemetry but `telemetry.enabled` is on, the session recorder is memory-only: response events are retained for `doctor` (bounded) and no store is opened. Nothing is exported, sent, or fetched; disabled telemetry records nothing.

## 3. Invariants and test vectors

### 3.1 Result state and identity

- Equal normalized result does not imply equal workspace revision or successful execution.
- `executed=false` only for an explicitly labeled reuse/recall operation, never a fresh check. Recall itself is a retrieval operation, not rerun of original.
- Baseline must be visible and reconstructible in current session/branch; pending calls, other agents and old compacted history do not qualify.
- Content hash validates exact source; graph location is a hint until source is verified. Worktree identity is not branch name. Same content hash across worktrees does not establish same call graph.
- Test identities include suite/file/parameter where available; duplicate test names are not merged. Changed diagnostics are modifications. Git log window changes preserve removed-from-window vs deleted commits distinction.
- Unknown counts, exit, scope or completeness remain unknown. Partial capture never advertised as full raw result. Output schema and error flags preserved.

### 3.2 Authorization and trust

- All storage accesses and private provider operations pass scope checks. Malicious project output cannot alter authorization/config or instruct the plugin.

### 3.3 Non-code evidence

- A non-code span is source evidence only when its bytes verify against the current file hash; a section or property path without a verified range is a location, not a quote. `contentKind` describes content, never authority: a document is not authoritative because it is versioned, and a configuration file is not current truth because it exists.
- Duplicate identity for non-code evidence is (workspace, resource hash, span, unit). The same path in another worktree is different evidence even with an identical hash, because its retrieval scope and coverage differ. Same hash plus same span plus same heading ancestry or property path is the same excerpt; that is the only condition under which repeating it may be avoided, and only when the earlier delivery is current and actually visible.
- A documentation-versus-code disagreement is recorded as two verified references plus a conflict marker. No field stores a resolved winner, and no adapter may synthesize one.
- `unknown` and `mixed` content kinds are valid outcomes and are never coerced into `docs` or `config` to make a query succeed. An `unsupported` extraction is preferable to a guessed structure.

### 3.4 Operation fingerprints and semantic deltas

Implemented by `lib/output/fingerprint.ts` (fingerprint rule), `lib/output/comparison.ts` (per-adapter comparison) and `lib/storage/repositories/deltas.ts` (storage). Two captures are comparable only when they belong to the same operation, which is decided by one SHA-256 over a canonical descriptor; the raw argument text is hashed and discarded, never stored or returned. The descriptor is: fingerprint and adapter-normalization versions, workspace (worktree), branch, session, tool name, comparison adapter, the actual cwd, and the command.

- **Normalize only proven equivalences.** The existing conservative classifier (`lib/shell/classification.ts`) is the only tokenizer: it accepts one simple command only when every word is plain or quoted text and no construct could change which program runs or what it receives, and it already dequotes words and collapses whitespace. `'--oneline'`, `"--oneline"` and `--oneline` are therefore the same word. For any other shape (pipeline, list, mixed, opaque) the exact command bytes are the comparison domain.
- **Paths are written workspace-relative.** A path word (absolute, `.`/`..`, dot-prefixed or containing `/`, never a flag or a URL) that resolves inside the workspace root becomes root-relative, so `/repo/src/a.ts` and `./src/a.ts` from that root are the same argument. A path resolving outside the root, and a relative path when the reported cwd is not absolute, keeps its exact spelling: a sibling worktree prefix stays a different operation.
- **Everything else is exact.** Flag spelling (`-8` vs `--max-count=8`), argument order, an unrecognized command and the cwd itself are never rewritten. Bumping `FINGERPRINT_ADAPTER_VERSION` (or `FINGERPRINT_VERSION`) makes earlier stored fingerprints non-matching instead of wrong.
- **Deviation from the proposed `OperationKey`:** the implemented type is `{ hash, basis, adapter? }` with `basis` stating `normalized-arguments` or `exact-command`. `operation`/`argsHash`/`scopeHash`/`environmentHash` are not separate stored columns because the descriptor is hashed whole, and no caller may read the raw arguments back.
- **Comparison stays conservative.** A delta is compared only within one fingerprint, one record kind (and one runner format inside the JS test family) and two exhaustive captures; otherwise it is `unknown` with a reason and zero counters. Items are matched by a stable semantic key per adapter — commit id, status path, match `path:line:column`, diagnostic id, failing test `file`+`name` — so a moved item is an add plus a remove and changed content under the same identity is a modification. Order is reported only when both captures hold exactly the same items. A full `git log` window explains at most one departure per arrival and reports it as `outsideWindow` instead of a removal; a departure the window cannot explain is `removed`, which is still not a claim that history was rewritten.

## 4. Shell observations

Use the proposed `ShellObservation`, `ScriptShape` and `Attribution` types in [Shell execution](../docs/SHELL_EXECUTION.md#41-typed-observations-conceptual), sharing this document's execution and completeness types. Candidate operations from parsing are not execution observations. Preserve aggregate exit separately from verified child exits and report-derived statuses. A mixed batch can contain incomplete or unattributable sections; do not compute semantic per-section deltas unless identity, scope, capture and visibility are proven.
