# Internal data and provider contracts

Proposed TypeScript shapes; implement runtime validation at external boundaries, derive types where practical. All IDs opaque, scoped and versioned. Keep host-independent; never use Pi types in core contracts. No persistence of secrets by default.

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

/** What the non-code provider can actually do in this workspace; capability false is reported. */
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
  state: "full" | "unchanged" | "changed" | "reused";
  total?: number; added?: number; removed?: number; modified?: number; unchanged?: number;
  // Typed changes include ordering/window semantics and previous/current records.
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

Undefined example types (`SymbolQuery`, `RelationQuery`, `ImpactQuery`, `IndexStatus`, `SyncResult`, and the `ResourceQuery`/`ExtractRequest` above) are narrow typed contracts to finalize in provider spike; do not implement an all-purpose query language. Capability false yields typed unsupported result, not fabricated empty. Distinguish no matches, unsupported, stale, denied, timeout, partial, cancelled and backend failure. Use typed errors or discriminated outcomes; avoid throw for normal partial states. Never serialize AbortSignal or full host context into persistence.

## Storage schema and indexes

Use migrations owned by plugin; separate database from CodeGraph. Proposed logical tables (columns subject to SPIKE-02/03; all foreign keys and scoped lookup validated):

| Table | Key / indexes | Purpose |
|---|---|---|
| workspaces | id, unique canonical root/common dir | identity and provider config |
| workspace_revisions | workspace + revision/generation | freshness metadata |
| backend_instances | workspace + provider/version | status, ownership, lease |
| leases | workspace + owner, expires | concurrency coordination |
| sessions | session + branch + workspace | actor/profile provenance |
| task_contexts | session + task | authorized task metadata, bounded retention |
| operations | operation hash, workspace/session/branch | comparison domain |
| tool_results | id, operation+time, call ID | execution, capture/completeness, blob refs |
| result_deltas | id, snapshot, baseline | semantic diff and chain |
| source_references | workspace+path+hash+range | exact evidence anchors |
| evidence_resources | id, workspace+revision | typed evidence cache; also holds `document-section` and `configuration` evidence with their `ExtractedUnit` metadata, so no parallel document registry exists |
| context_visibility | session+branch+resource+epoch | observed delivery state |
| context_handoffs | source/recipient session + evidence | scoped explicit transfer P1 |
| architecture_patterns | workspace/scope+pattern ID | declared/approved rules P1 |
| historical_relationships | repo+revision+path pair | co-change metadata P1 |
| telemetry_events | time, run/session/call | local measurements |
| benchmark_runs | run ID, variant, task ID | reproducibility metadata |
| blobs | content hash + scope, size, retention | bounded raw/normalized/rendered storage |

A persistent documentation index (EXP) adds its own tables in the same per-checkout database, never in CodeGraph's: `knowledge_documents` (workspace, path, content hash, kind, size, parser version) and an FTS5 virtual table over section/property text with `external content` pointing at verified rows. Rows are removed transactionally when a file is deleted, renamed or rehashed, and an index hit is a candidate whose bytes are verified before it is rendered. These tables are proposed, not implemented, and are created only after SPIKE-07 confirms FTS5 in the runtime.

Use unique constraints, transactions, bounded busy timeout and explicit migration version. Scope keys are not substitutes for authorization; enforce before query and before delivery. Store immutable blobs with atomic temp+rename and verified hash; reference counts or mark/sweep with lease safety. Delete expired entries and orphan blobs, never unrelated files. Logs, code and prompts may contain secrets; no global cross-user store, no default external transmission. Raw storage may be disabled, partial, redacted or expired; recall reports this honestly. Telemetry retains counts/hash only unless explicit local opt-in. No automatic sharing of agent conclusions.

## Invariants and test vectors

- Equal normalized result does not imply equal workspace revision or successful execution.
- `executed=false` only for an explicitly labeled reuse/recall operation, never a fresh check. Recall itself is a retrieval operation, not rerun of original.
- Baseline must be visible and reconstructible in current session/branch; pending calls, other agents and old compacted history do not qualify.
- Content hash validates exact source; graph location is a hint until source is verified. Worktree identity is not branch name. Same content hash across worktrees does not establish same call graph.
- Test identities include suite/file/parameter where available; duplicate test names are not merged. Changed diagnostics are modifications. Git log window changes preserve removed-from-window vs deleted commits distinction.
- Unknown counts, exit, scope or completeness remain unknown. Partial capture never advertised as full raw result. Output schema and error flags preserved.
- All storage accesses and private provider operations pass scope checks. Malicious project output cannot alter authorization/config or instruct the plugin.
- A non-code span is source evidence only when its bytes verify against the current file hash; a section or property path without a verified range is a location, not a quote. `contentKind` describes content, never authority: a document is not authoritative because it is versioned, and a configuration file is not current truth because it exists.
- Duplicate identity for non-code evidence is (workspace, resource hash, span, unit). The same path in another worktree is different evidence even with an identical hash, because its retrieval scope and coverage differ. Same hash plus same span plus same heading ancestry or property path is the same excerpt; that is the only condition under which repeating it may be avoided, and only when the earlier delivery is current and actually visible.
- A documentation-versus-code disagreement is recorded as two verified references plus a conflict marker. No field stores a resolved winner, and no adapter may synthesize one.
- `unknown` and `mixed` content kinds are valid outcomes and are never coerced into `docs` or `config` to make a query succeed. An `unsupported` extraction is preferable to a guessed structure.

## Shell observations

Use the proposed `ShellObservation`, `ScriptShape` and `Attribution` types in [Shell execution](../docs/SHELL_EXECUTION.md#41-typed-observations-conceptual), sharing this document's execution and completeness types. Candidate operations from parsing are not execution observations. Preserve aggregate exit separately from verified child exits and report-derived statuses. A mixed batch can contain incomplete or unattributable sections; do not compute semantic per-section deltas unless identity, scope, capture and visibility are proven.
