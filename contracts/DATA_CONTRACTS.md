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
}
interface Evidence {
  id: string;
  kind: "source" | "symbol" | "relation" | "text-match" | "test" | "history" | "pattern" | "diagnostic";
  provenance: { provider: string; operation: string; revision: string };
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

Undefined example types (`SymbolQuery`, `RelationQuery`, `ImpactQuery`, `IndexStatus`, `SyncResult`) are narrow typed contracts to finalize in provider spike; do not implement an all-purpose query language. Capability false yields typed unsupported result, not fabricated empty. Distinguish no matches, unsupported, stale, denied, timeout, partial, cancelled and backend failure. Use typed errors or discriminated outcomes; avoid throw for normal partial states. Never serialize AbortSignal or full host context into persistence.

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
| evidence_resources | id, workspace+revision | typed evidence cache |
| context_visibility | session+branch+resource+epoch | observed delivery state |
| context_handoffs | source/recipient session + evidence | scoped explicit transfer P1 |
| architecture_patterns | workspace/scope+pattern ID | declared/approved rules P1 |
| historical_relationships | repo+revision+path pair | co-change metadata P1 |
| telemetry_events | time, run/session/call | local measurements |
| benchmark_runs | run ID, variant, task ID | reproducibility metadata |
| blobs | content hash + scope, size, retention | bounded raw/normalized/rendered storage |

Use unique constraints, transactions, bounded busy timeout and explicit migration version. Scope keys are not substitutes for authorization; enforce before query and before delivery. Store immutable blobs with atomic temp+rename and verified hash; reference counts or mark/sweep with lease safety. Delete expired entries and orphan blobs, never unrelated files. Logs, code and prompts may contain secrets; no global cross-user store, no default external transmission. Raw storage may be disabled, partial, redacted or expired; recall reports this honestly. Telemetry retains counts/hash only unless explicit local opt-in. No automatic sharing of agent conclusions.

## Invariants and test vectors

- Equal normalized result does not imply equal workspace revision or successful execution.
- `executed=false` only for an explicitly labeled reuse/recall operation, never a fresh check. Recall itself is a retrieval operation, not rerun of original.
- Baseline must be visible and reconstructible in current session/branch; pending calls, other agents and old compacted history do not qualify.
- Content hash validates exact source; graph location is a hint until source is verified. Worktree identity is not branch name. Same content hash across worktrees does not establish same call graph.
- Test identities include suite/file/parameter where available; duplicate test names are not merged. Changed diagnostics are modifications. Git log window changes preserve removed-from-window vs deleted commits distinction.
- Unknown counts, exit, scope or completeness remain unknown. Partial capture never advertised as full raw result. Output schema and error flags preserved.
- All storage accesses and private provider operations pass scope checks. Malicious project output cannot alter authorization/config or instruct the plugin.

## Shell observations

Use the proposed `ShellObservation`, `ScriptShape` and `Attribution` types in [Shell execution](../docs/SHELL_EXECUTION.md#41-typed-observations-conceptual), sharing this document's execution and completeness types. Candidate operations from parsing are not execution observations. Preserve aggregate exit separately from verified child exits and report-derived statuses. A mixed batch can contain incomplete or unattributable sections; do not compute semantic per-section deltas unless identity, scope, capture and visibility are proven.
