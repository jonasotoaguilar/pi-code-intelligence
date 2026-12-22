import type { ResultDelta } from "./comparison.ts";
import type {
  EvidenceOutcome,
  EvidenceResult,
  ExtractRequest,
  ImpactQuery,
  IndexStatus,
  KnowledgeCapabilities,
  Outcome,
  ProviderCapabilities,
  ProviderOpenResult,
  RelationQuery,
  ResourceCandidate,
  ResourceQuery,
  SourceReadOutcome,
  SourceRef,
  SourceRequest,
  SymbolQuery,
  SyncResult,
  TextCapabilities,
  TextSearchQuery,
  UnsupportedOutcome,
} from "./evidence.ts";
import type { RequestContext } from "./workspace.ts";

/**
 * Narrow storage ports the core may depend on.
 *
 * The SQLite and blob implementation lives in `lib/storage`; nothing here touches
 * the Pi host, a database driver or the filesystem. Every operation reports a
 * discriminated result instead of throwing, because `denied`, `expired`, `not-found`
 * and `unavailable` are ordinary outcomes of a recall path and must stay reportable.
 *
 * The ports are synchronous on purpose: the initial store is the built-in local
 * SQLite database plus plain files, so a promise would only hide blocking work.
 */

/** Workspace plus session bounds every stored row and every blob read. */
export interface StorageScope {
  workspaceId: string;
  sessionId: string;
}

/** Outcomes that are reported, never thrown. */
export type StorageFailure =
  | { status: "not-found" }
  | { status: "expired" }
  | { status: "denied"; reason: string }
  | { status: "conflict"; reason: string }
  | { status: "invalid"; reason: string }
  | { status: "unavailable"; reason: string };

export type StorageResult<T> = { status: "found"; value: T } | StorageFailure;

export interface StorageWarning {
  code: "wal-unavailable" | "foreign-keys-unavailable";
  detail: string;
}

/** Non-fatal facts about an opened store; a caller may show them in diagnostics. */
export interface StorageReport {
  schemaVersion: number;
  journalMode: string;
  warnings: readonly StorageWarning[];
}

// ---------------------------------------------------------------------------
// Workspaces and sessions
// ---------------------------------------------------------------------------

export interface WorkspaceIdentityRecord {
  id: string;
  /** Canonical checkout root; unique across the store. */
  root: string;
  gitCommonDir?: string;
  gitDir?: string;
  head?: string;
}

export interface WorkspaceRecord extends WorkspaceIdentityRecord {
  createdAt: string;
}

export interface WorkspaceRepository {
  /** Inserts or refreshes a workspace; a canonical root stays owned by one id. */
  register(identity: WorkspaceIdentityRecord): StorageResult<WorkspaceRecord>;
  byId(id: string): StorageResult<WorkspaceRecord>;
  byRoot(root: string): StorageResult<WorkspaceRecord>;
}

export interface SessionKey {
  workspaceId: string;
  sessionId: string;
  branchId: string;
}

export interface SessionRecord extends SessionKey {
  role?: string;
  modelProfile?: string;
  startedAt: string;
}

export interface SessionRepository {
  record(session: SessionRecord): StorageResult<SessionRecord>;
  get(key: SessionKey): StorageResult<SessionRecord>;
}

// ---------------------------------------------------------------------------
// Captured tool results
// ---------------------------------------------------------------------------

export type ExecutionStatus = "success" | "failure" | "cancelled" | "timeout" | "unknown";

export interface ExecutionOutcome {
  executed: boolean;
  status: ExecutionStatus;
  exitCode?: number;
  signal?: string;
  durationMs?: number;
}

export type CaptureLevel = "raw" | "host-received" | "partial" | "none";
export type Completeness = "complete" | "partial" | "unknown";

export interface ToolResultRecord {
  id: string;
  scope: StorageScope;
  branchId: string;
  callId: string;
  toolName: string;
  /** Stable hash of the normalized operation; raw arguments are not stored. */
  operationHash: string;
  execution: ExecutionOutcome;
  captureLevel: CaptureLevel;
  completeness: Completeness;
  contentHash: string;
  rawBlobId?: string;
  normalizedBlobId?: string;
  renderedBlobId?: string;
  receivedAt: string;
}

export interface ToolResultRepository {
  record(result: ToolResultRecord): StorageResult<ToolResultRecord>;
  /** A result outside `scope` reports `denied`, never the row. */
  byId(scope: StorageScope, id: string): StorageResult<ToolResultRecord>;
  byCall(scope: StorageScope, branchId: string, callId: string): StorageResult<ToolResultRecord>;
}

// ---------------------------------------------------------------------------
// Semantic deltas
// ---------------------------------------------------------------------------

/**
 * One comparison of two captures of the same operation, kept beside the snapshot it describes
 * (O04). It holds counters and change kinds only: the current normalized record is already stored
 * with the current tool result, so a delta never duplicates result content.
 */
export interface ResultDeltaRecord {
  id: string;
  scope: StorageScope;
  branchId: string;
  /** Operation fingerprint the two captures belong to. */
  operationHash: string;
  /** The captured result this delta describes (a `tool_results` id). */
  snapshotId: string;
  /** The capture it was compared with; absent when there was no baseline to compare. */
  baselineId?: string;
  delta: ResultDelta;
  createdAt: string;
}

/**
 * Delta rows are read one operation at a time and never scanned: `latest` returns the newest row
 * for one operation in the caller's scope, so a growing history cannot turn a lookup into a scan.
 */
export interface ResultDeltaRepository {
  record(delta: ResultDeltaRecord): StorageResult<ResultDeltaRecord>;
  /** A delta outside `scope` reports `denied`, never the row. */
  byId(scope: StorageScope, id: string): StorageResult<ResultDeltaRecord>;
  /** The newest delta for one operation and branch; another scope reads `not-found`. */
  latest(scope: StorageScope, branchId: string, operationHash: string): StorageResult<ResultDeltaRecord>;
}

// ---------------------------------------------------------------------------
// Blobs
// ---------------------------------------------------------------------------

export interface BlobRef {
  contentHash: string;
  scope: StorageScope;
  sizeBytes: number;
  createdAt: string;
  expiresAt: string;
}

export interface BlobContent {
  contentHash: string;
  bytes: Uint8Array;
}

export interface BlobWriteInput {
  /** SHA-256 of `bytes` as lowercase hex; verified before anything is committed. */
  contentHash: string;
  bytes: Uint8Array;
  /** Explicit retention deadline; defaults to the store's `retentionDays`. */
  expiresAt?: string;
}

export type BlobWriteResult =
  | { status: "stored"; blob: BlobRef }
  | { status: "disabled"; reason: "raw-retention-disabled" }
  | { status: "rejected"; reason: "too-large" | "budget-exceeded" }
  | StorageFailure;

export interface BlobSweepReport {
  deletedBlobs: number;
  deletedOrphanFiles: number;
  deletedTempFiles: number;
}

export interface BlobStore {
  put(scope: StorageScope, input: BlobWriteInput): BlobWriteResult;
  /** Verifies the hash again and checks the scope before returning any bytes. */
  get(scope: StorageScope, contentHash: string): StorageResult<BlobContent>;
  usageBytes(): number;
  /**
   * Deletes only blobs this store owns that are expired and unreferenced, plus its
   * own stale temporary files. Foreign files in the root are never touched.
   */
  sweep(now?: Date): BlobSweepReport;
}

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

/** Counts and hashes only: no prompt, output or source text. */
export interface TelemetryEventInput {
  scope?: StorageScope;
  callId?: string;
  /** Stable dotted event name, for example `recall.hit`. */
  event: string;
  count: number;
  bytes?: number;
  contentHash?: string;
  durationMs?: number;
  recordedAt: string;
}

export interface TelemetryEvent extends TelemetryEventInput {
  id: number;
}

export interface TelemetryRepository {
  append(event: TelemetryEventInput): StorageResult<TelemetryEvent>;
  countByEvent(scope: StorageScope | undefined, event: string): number;
}

// ---------------------------------------------------------------------------
// Workspace leases
// ---------------------------------------------------------------------------

/**
 * Who holds a workspace lease: the session doing the work plus the process running it.
 * Both parts are required, because two sessions in one process and one session in two
 * processes are different owners. Nothing here identifies a machine or a user.
 */
export interface LeaseOwner {
  readonly sessionId: string;
  /** Bounded process identity, for example the pid of the process running the work. */
  readonly processId: string;
}

/**
 * One workspace lease. At most one exists per workspace, and only between
 * `acquiredAt` and `expiresAt`: at or after the expiry the row grants nothing and a
 * single new owner may take it over, so a crashed holder cannot block the workspace.
 */
export interface WorkspaceLease {
  readonly workspaceId: string;
  readonly owner: LeaseOwner;
  /** Canonical ISO-8601 acquisition instant; a takeover records a new one. */
  readonly acquiredAt: string;
  /** Canonical ISO-8601 expiry instant. */
  readonly expiresAt: string;
}

/** Names the workspace and the owner a lease operation applies to. */
export interface LeaseRequest {
  readonly workspaceId: string;
  readonly owner: LeaseOwner;
}

export interface LeaseAcquireRequest extends LeaseRequest {
  /** Lease lifetime from `now`; a holder renews before it lapses. */
  readonly ttlMs: number;
  /** Acquisition instant; defaults to the current time. */
  readonly now?: string;
}

export interface LeaseRenewRequest extends LeaseRequest {
  readonly ttlMs: number;
  /** Renewal instant; defaults to the current time. */
  readonly now?: string;
}

export interface LeaseSweepReport {
  /** Expired rows deleted; they already granted nothing. */
  readonly deletedLeases: number;
}

/**
 * Concurrency coordination for one workspace index or cache.
 *
 * A live lease held by another owner reports `conflict`, an expired one is taken over
 * by exactly one new owner, and a workspace outside the caller's scope reports `denied`
 * without ever returning the row. Renewal extends a live lease and never inserts a
 * second row; releasing a lease this owner no longer holds reports `expired`.
 */
export interface WorkspaceLeaseRepository {
  /** Acquires the workspace lease, or extends it when this owner already holds it. */
  acquire(scope: StorageScope, request: LeaseAcquireRequest): StorageResult<WorkspaceLease>;
  /** Extends a live lease owned by `request.owner`; a lapsed or foreign one is reported. */
  renew(scope: StorageScope, request: LeaseRenewRequest): StorageResult<WorkspaceLease>;
  /** Returns the released lease, or `expired` when this owner no longer holds it. */
  release(scope: StorageScope, request: LeaseRequest): StorageResult<WorkspaceLease>;
  /**
   * The stored row for one workspace, whatever its expiry: liveness is
   * `expiresAt` against the caller's clock. An absent lease reports `not-found`.
   */
  byWorkspace(scope: StorageScope, workspaceId: string): StorageResult<WorkspaceLease>;
  /**
   * Deletes expired rows across the store. A live lease is never swept, and an
   * expired row already grants nothing, so no scope owns the deletion.
   */
  sweep(now?: string): StorageResult<LeaseSweepReport>;
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

export interface StoragePort {
  readonly workspaces: WorkspaceRepository;
  readonly sessions: SessionRepository;
  readonly toolResults: ToolResultRepository;
  readonly deltas: ResultDeltaRepository;
  readonly telemetry: TelemetryRepository;
  readonly leases: WorkspaceLeaseRepository;
  readonly blobs: BlobStore;
  close(): void;
}

export interface StorageOptions {
  /** SQLite database file, or `":memory:"` for a transient store. */
  databasePath: string;
  /** Root directory for content-addressed blobs. */
  blobRoot: string;
  /** When false, raw bytes are never written and the store says so. */
  retainRaw: boolean;
  retentionDays: number;
  /** Total budget for stored blob bytes. */
  maxStoreMiB: number;
  /** Per-blob bound; defaults to 8 MiB. */
  maxBlobBytes?: number;
  /** Bounded wait for a database lock; defaults to 2000 ms. */
  busyTimeoutMs?: number;
  /** Age after which a leftover temporary or orphaned blob file is swept; defaults to 60 s. */
  staleTempMs?: number;
}

export type StorageOpenResult =
  | { status: "opened"; storage: StoragePort; report: StorageReport }
  | { status: "unavailable"; reason: string; detail?: string };

// ---------------------------------------------------------------------------
// Provider ports
// ---------------------------------------------------------------------------

/**
 * One controlled external process: an explicit command, an argument array, an
 * explicit cwd and a bound. No shell, no ambient cwd, no inherited `GIT_*`.
 */
export interface CommandRequest {
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly maxOutputBytes?: number;
  /** Added on top of the runner's minimal inherited environment. */
  readonly env?: Readonly<Record<string, string>>;
}

export interface CommandResult {
  /** `null` when the process was killed or never started. */
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly truncated: boolean;
  /** Spawn failure code such as `ENOENT` when the binary is absent. */
  readonly spawnErrorCode?: string;
}

/** Injected so providers are testable with a fake runner and killable for real. */
export interface CommandRunner {
  run(command: string, request: CommandRequest): Promise<CommandResult>;
}

/** Structural graph provider (CodeGraph CLI in the current transport). */
export interface StructuralProvider {
  /**
   * Report label for this provider (for example `codegraph` or `cie`), used for coverage
   * provider entries and for telemetry backend-operation naming. Optional for backwards
   * compatibility: when absent, retrieval and telemetry fall back to the historical label
   * (`codegraph`), so existing providers and test doubles keep their previous reporting
   * unchanged — shipped providers always declare it.
   */
  providerName?: string;
  /**
   * Report label of a fallback provider this provider delegates to on its terminal
   * outcomes (for example `codegraph` behind a `cie` primary). Retrieval uses it only to
   * label delegated evidence honestly (e.g. `cie+codegraph-fallback`); absent means no
   * fallback label is available and a generic `fallback` suffix is used instead.
   */
  fallbackProviderName?: string;
  capabilities(): ProviderCapabilities;
  /** Classifies the index state; never initializes a project on its own. */
  open(ctx: RequestContext): Promise<ProviderOpenResult>;
  search(ctx: RequestContext, query: SymbolQuery): Promise<EvidenceOutcome>;
  inspect(ctx: RequestContext, ref: SourceRef): Promise<EvidenceOutcome>;
  relationships(ctx: RequestContext, query: RelationQuery): Promise<EvidenceOutcome>;
  impact(ctx: RequestContext, query: ImpactQuery): Promise<EvidenceOutcome>;
  status(ctx: RequestContext): Promise<Outcome<IndexStatus>>;
  synchronize(ctx: RequestContext): Promise<Outcome<SyncResult>>;
  /** No transport here can export a consistent snapshot; typed unsupported. */
  snapshot(ctx: RequestContext): Promise<UnsupportedOutcome>;
  close(): Promise<void>;
}

/** Exact text search (ripgrep) with its native no-match semantics preserved. */
export interface TextSearchProvider {
  capabilities(): TextCapabilities;
  search(ctx: RequestContext, query: TextSearchQuery): Promise<EvidenceOutcome>;
  close(): Promise<void>;
}

/** Authoritative current bytes with scope checks and line/hash verification. */
export interface SourceReadOptions {
  /** Maximum range size; a longer range is reported as `partial`, never silently cut. */
  readonly maxLines?: number;
}

export interface SourceProvider {
  readSource(
    ctx: RequestContext,
    request: SourceRequest,
    options?: SourceReadOptions,
  ): Promise<SourceReadOutcome>;
}

/**
 * Documentation and configuration evidence: bounded discovery of candidate resources, then
 * on-demand extraction of exact spans from current bytes. It never renders, never calls Pi,
 * never runs repository content and never starts a daemon; a format it cannot parse returns a
 * typed `unsupported` or `partial` outcome instead of a guessed structure.
 */
export interface KnowledgeProvider {
  capabilities(): KnowledgeCapabilities;
  /** Candidate locations only, inside the authorized read roots and the existing ignore policy. */
  discover(ctx: RequestContext, query: ResourceQuery): Promise<Outcome<EvidenceResult<ResourceCandidate>>>;
  /** Verified spans sliced from the current bytes; a cut or a failed parse is reported. */
  extract(ctx: RequestContext, request: ExtractRequest): Promise<EvidenceOutcome>;
  close(): Promise<void>;
}

