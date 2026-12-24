import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { join } from "node:path";

import { type Static, type TSchema } from "typebox";
import Value from "typebox/value";

import type {
  CommandRunner,
  LeaseOwner,
  StorageScope,
  StructuralProvider,
  WorkspaceLeaseRepository,
} from "../../contracts/ports.ts";
import type { RequestContext, WorkspaceIdentity } from "../../contracts/workspace.ts";
import type {
  Evidence,
  EvidenceOutcome,
  EvidenceResult,
  ImpactQuery,
  IndexState,
  IndexStatus,
  Outcome,
  ProviderCapabilities,
  ProviderOpenResult,
  RelationQuery,
  SourceRef,
  StaleLocation,
  SymbolQuery,
  SyncResult,
  UnsupportedOutcome,
} from "../../contracts/evidence.ts";
import {
  acquireCodegraphIndexLock,
  canonicalizeCodegraphPath,
  inspectCodegraphIndexBinding,
  withManagedCodegraphIndex,
} from "../workspace/codegraph-store.ts";
import { readSourceRange, verifySourceRange } from "../workspace/source.ts";
import { createCommandRunner } from "./exec.ts";
import {
  ImpactPayloadSchema,
  QueryPayloadSchema,
  RelationPayloadSchema,
  StatusPayloadSchema,
  type StatusPayload,
} from "./codegraph-payloads.ts";
import { evaluateCodegraphKeeperGate, type CodegraphKeeperRegistry } from "./codegraph-keeper.ts";
import {
  checkCodegraphVersion,
  MIN_CODEGRAPH_VERSION,
  TESTED_CODEGRAPH_VERSION,
} from "./codegraph-version.ts";

/**
 * Structural provider over the CodeGraph CLI (ADR-0005).
 *
 * Only JSON subcommands are parsed; `explore`/`node` prose is never turned into
 * edges. The index is a cache: `status --json` decides whether a query needs a
 * sync first, "rebuild in progress" is treated as staleness, and every returned
 * range is verified against current bytes before it becomes a SourceRef.
 */

export const DEFAULT_STATUS_TIMEOUT_MS = 5_000;
export const DEFAULT_QUERY_TIMEOUT_MS = 10_000;
export const DEFAULT_SYNC_TIMEOUT_MS = 30_000;
/** A lease outlives the bounded step it protects, so a slow sync never lapses mid-flight. */
export const DEFAULT_LEASE_TTL_MS = 120_000;

/** Report label of the CodeGraph structural provider, in evidence provenance and coverage. */
export const CODEGRAPH_PROVIDER_NAME = "codegraph";
/** Watcher-drain poll: total window and interval defaults for the freshness backstop. */
export const DEFAULT_FRESHNESS_POLL_WINDOW_MS = 2_000;
export const DEFAULT_FRESHNESS_POLL_INTERVAL_MS = 300;

/** Terminal outcomes, which are assignable to every `Outcome<T>`. */
type TerminalOutcome = Extract<
  Outcome<unknown>,
  { status: "cancelled" | "timeout" | "denied" | "unsupported" | "backend-failure" }
>;

function terminalDetail(outcome: TerminalOutcome): string {
  if ("detail" in outcome) return outcome.detail;
  return outcome.status === "timeout" ? `timed out after ${String(outcome.deadlineMs)} ms` : outcome.status;
}

type CliCall =
  | { readonly status: "ok"; readonly exitCode: number; readonly stdout: string; readonly stderr: string }
  | TerminalOutcome;

type Preparation =
  | { readonly status: "usable"; readonly index: IndexStatus; readonly limits: readonly string[] }
  | { readonly status: "blocked"; readonly outcome: TerminalOutcome };

interface StatusOwnership {
  readonly claimedRoot?: string;
  readonly detail: string;
}

interface VersionObservations {
  readonly cliVersion?: string;
  readonly minimumVersion: string;
  readonly testedVersion: string;
  readonly indexVersion?: string;
  readonly reindexRecommended?: boolean;
}

type StatusRead =
  | {
      readonly status: "ok";
      readonly value: IndexStatus;
      readonly ownership?: StatusOwnership;
      readonly version: VersionObservations;
    }
  | {
      readonly status: "failure";
      readonly outcome: TerminalOutcome;
      readonly version: VersionObservations;
    };

function versionObservations(cliVersion?: string, payload?: StatusPayload): VersionObservations {
  return {
    minimumVersion: MIN_CODEGRAPH_VERSION,
    testedVersion: TESTED_CODEGRAPH_VERSION,
    ...(cliVersion === undefined ? {} : { cliVersion }),
    ...(payload?.index?.builtWithVersion === undefined
      ? {}
      : { indexVersion: payload.index.builtWithVersion }),
    ...(payload?.index?.reindexRecommended === undefined
      ? {}
      : { reindexRecommended: payload.index.reindexRecommended }),
  };
}

/** The outcome of the guarded mutation region: prepared, blocked, or lease-skipped. */
type Maintained =
  | { readonly status: "prepared"; readonly index: IndexStatus; readonly limits: readonly string[] }
  | { readonly status: "blocked"; readonly outcome: TerminalOutcome };

/** The lease held for one operation; renewal is offered between bounded steps. */
interface LeaseGuard {
  /** Extends the live lease; returns the limit that explains a lost lease. */
  renew(): string | undefined;
}

type GuardedRun<T> =
  | { readonly status: "held"; readonly value: T }
  | { readonly status: "skipped"; readonly reason: string };

/**
 * Cross-process coordination for index mutations.
 *
 * The workspace and session of each call come from its request context, so one provider
 * serves every checkout of a session. Without this option the provider mutates the index
 * uncoordinated, which is what every earlier release did.
 */
export interface CodegraphLeaseOptions {
  readonly repository: WorkspaceLeaseRepository;
  /** Process identity of the owner: two sessions in one process stay distinct owners. */
  readonly processId: string;
  /** Lease lifetime; defaults to `DEFAULT_LEASE_TTL_MS`, never below one bounded step. */
  readonly ttlMs?: number;
}

export interface CodegraphProviderOptions {
  runner?: CommandRunner;
  binary?: string;
  statusTimeoutMs?: number;
  queryTimeoutMs?: number;
  syncTimeoutMs?: number;
  maxOutputBytes?: number;
  /** Run `sync` before a query when status reports work; defaults to true. */
  syncBeforeQuery?: boolean;
  /** Allow `init` when the index is absent; defaults to false (report it instead). */
  allowLazyIndex?: boolean;
  /**
   * The shared freshness keeper (one per Pi session/process, owned by the composition
   * root): attached proxies keep the official per-root daemon/watcher alive between
   * calls. A keeper failure degrades to a limit, never a failed query, and `close()`
   * never closes the registry — other provider instances may share it.
   */
  keeper?: CodegraphKeeperRegistry;
  /** The session workspace the keeper gate measures relation against. */
  keeperSessionWorkspace?: WorkspaceIdentity;
  /** Explicit trust in an unrelated keeper root; defaults to false. */
  keeperTrusted?: boolean;
  /** Home directory for the keeper safety gate; defaults to the OS home. */
  keeperHomeDir?: string;
  /**
   * Query-time freshness for read-only callers (`syncBeforeQuery: false`): poll for the
   * watcher to drain, then one bounded sync fallback for an existing dirty index.
   * Initializes a missing index only on a keeper-gated safe root (session/same-repo/trusted,
   * init-before-keep under lease+store lock) and never reindexes; a still-unusable index
   * answers as explicit limited evidence instead of silent stale data. Defaults to false.
   */
  freshnessBackstop?: boolean;
  freshnessPollWindowMs?: number;
  freshnessPollIntervalMs?: number;
  /** Bounded CLI-sync attempts in the backstop (lock contention retries). Defaults to 2. */
  freshnessSyncAttempts?: number;
  /** Coordinate index mutations through a workspace lease; absent means uncoordinated. */
  lease?: CodegraphLeaseOptions;
}

function firstLine(text: string): string {
  return (text.split("\n")[0] ?? "").trim();
}

function isUsable(index: IndexStatus): boolean {
  const pending = index.pendingChanges.added + index.pendingChanges.modified + index.pendingChanges.removed;
  return (
    index.initialized &&
    index.state === "ready" &&
    !index.rebuildInProgress &&
    !index.reindexRecommended &&
    pending === 0
  );
}

const INDEX_FILES = ["codegraph.db", "codegraph.db-wal", "codegraph.db-shm"] as const;
interface IndexBackup {
  readonly dir: string;
  readonly kept: readonly string[];
}

/**
 * Copies the current index files into a backup directory, leaving them in place: `codegraph index`
 * updates the existing database in place and refuses to run ("CodeGraph not initialized") when the
 * database has been moved out of `.codegraph`. On failure the copies are restored over whatever the
 * failed run wrote; on success the backup directory is discarded.
 */
function keepIndexAside(indexDir: string): { readonly backup?: IndexBackup } | { readonly error: string } {
  const kept = INDEX_FILES.filter((name) => existsSync(join(indexDir, name)));
  if (kept.length === 0) return {};
  let dir: string;
  try {
    dir = mkdtempSync(join(indexDir, "rebuild-backup-"));
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  try {
    for (const name of kept) {
      copyFileSync(join(indexDir, name), join(dir, name));
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    return { error: error instanceof Error ? error.message : String(error) };
  }
  return { backup: { dir, kept } };
}

function discardIndexBackup(backup: IndexBackup | undefined): void {
  if (backup !== undefined) rmSync(backup.dir, { recursive: true, force: true });
}

function restoreIndexBackup(indexDir: string, backup: IndexBackup | undefined): boolean {
  if (backup === undefined) return true;
  try {
    for (const name of INDEX_FILES) {
      if (!backup.kept.includes(name)) rmSync(join(indexDir, name), { force: true });
    }
    for (const name of backup.kept) {
      copyFileSync(join(backup.dir, name), join(indexDir, name));
    }
  } catch {
    return false;
  }
  discardIndexBackup(backup);
  return true;
}

const NO_PENDING_CHANGES = { added: 0, modified: 0, removed: 0 } as const;

function pendingOf(payload: StatusPayload): { added: number; modified: number; removed: number } {
  return payload.pendingChanges ?? NO_PENDING_CHANGES;
}

function toIndexState(payload: StatusPayload): IndexState {
  if (!payload.initialized) {
    return "missing";
  }
  const state = payload.index?.state;
  if (state === "failed") {
    return "failed";
  }
  if (payload.rebuildInProgress === true || state !== "complete") {
    return "degraded";
  }
  const pending = pendingOf(payload);
  return pending.added + pending.modified + pending.removed > 0 ? "dirty" : "ready";
}

function uninitializedAt(root: string, cliVersion?: string): IndexStatus {
  return {
    initialized: false,
    state: "missing",
    pendingChanges: NO_PENDING_CHANGES,
    rebuildInProgress: false,
    reindexRecommended: false,
    parseErrors: 0,
    languages: [],
    root,
    ...(cliVersion === undefined ? {} : { cliVersion }),
  };
}

function toIndexStatus(payload: StatusPayload, root: string, cliVersion?: string): IndexStatus {
  const counts =
    payload.fileCount !== undefined && payload.nodeCount !== undefined && payload.edgeCount !== undefined
      ? { files: payload.fileCount, nodes: payload.nodeCount, edges: payload.edgeCount }
      : undefined;
  return {
    initialized: payload.initialized,
    state: toIndexState(payload),
    pendingChanges: pendingOf(payload),
    rebuildInProgress: payload.rebuildInProgress ?? false,
    reindexRecommended: payload.index?.reindexRecommended ?? false,
    parseErrors: payload.index?.filesWithParseErrors ?? 0,
    languages: payload.languages ?? [],
    root,
    ...(cliVersion === undefined ? {} : { cliVersion }),
    ...(payload.lastIndexed === undefined || payload.lastIndexed === null ? {} : { lastIndexed: payload.lastIndexed }),
    ...(payload.index?.builtWithVersion === undefined ? {} : { indexVersion: payload.index.builtWithVersion }),
    ...(counts === undefined ? {} : { counts }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nestedImpactEntries(definitions: unknown): readonly Record<string, unknown>[] {
  if (!Array.isArray(definitions)) return [];
  const entries: Record<string, unknown>[] = [];
  for (const definition of definitions) {
    if (!isRecord(definition) || !Array.isArray(definition["affected"])) continue;
    for (const entry of definition["affected"]) {
      if (isRecord(entry)) entries.push(entry);
    }
  }
  return entries;
}

function fallbackImpactId(entry: Record<string, unknown>): string {
  const kind = typeof entry["kind"] === "string" ? entry["kind"] : "symbol";
  const filePath = typeof entry["filePath"] === "string" ? entry["filePath"] : "?";
  const startLine = typeof entry["startLine"] === "number" ? String(entry["startLine"]) : "?";
  const name = typeof entry["name"] === "string" ? entry["name"] : "?";
  return `${kind}:${filePath}:${startLine}:${name}`;
}

/**
 * CodeGraph CLI 1.6.5 prints top-level `impact.affected` entries without the `id` field
 * that `ImpactPayloadSchema` requires; the nested `definitions[].affected` records carry
 * it. Normalize only that missing field and let the schema reject everything else.
 */
function normalizeImpactPayload(parsed: unknown): unknown {
  if (!isRecord(parsed) || !Array.isArray(parsed["affected"])) return parsed;
  const nested = nestedImpactEntries(parsed["definitions"]);
  let changed = false;
  const affected = parsed["affected"].map((entry) => {
    if (!isRecord(entry) || Object.prototype.hasOwnProperty.call(entry, "id")) return entry;
    changed = true;
    const match = nested.find(
      (candidate) =>
        typeof candidate["id"] === "string" &&
        candidate["name"] === entry["name"] &&
        candidate["filePath"] === entry["filePath"] &&
        candidate["startLine"] === entry["startLine"] &&
        (candidate["kind"] === undefined || entry["kind"] === undefined || candidate["kind"] === entry["kind"]),
    );
    const id = match !== undefined && typeof match["id"] === "string" ? match["id"] : fallbackImpactId(entry);
    return { ...entry, id };
  });
  return changed ? { ...parsed, affected } : parsed;
}

function parsePayload<Schema extends TSchema>(
  label: string,
  stdout: string,
  schema: Schema,
  normalize?: (parsed: unknown) => unknown,
): { status: "ok"; value: Static<Schema> } | { status: "invalid"; detail: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    return { status: "invalid", detail: `${label}: invalid JSON output (${String(error)})` };
  }
  const candidate = normalize === undefined ? parsed : normalize(parsed);
  if (!Value.Check(schema, candidate)) {
    return { status: "invalid", detail: `${label}: invalid payload shape` };
  }
  return { status: "ok", value: candidate as Static<Schema> };
}

function evidenceResult(items: readonly Evidence[], gaps: readonly string[], unresolved: readonly string[]): EvidenceResult<Evidence> {
  const limits = [...new Set(gaps)];
  return {
    items,
    completeness: limits.length === 0 && unresolved.length === 0 ? "complete-within-scope" : "partial",
    unresolved: [...unresolved],
    limits,
  };
}

export function createCodegraphProvider(options: CodegraphProviderOptions = {}): StructuralProvider {
  const runner = options.runner ?? createCommandRunner();
  const binary = options.binary ?? "codegraph";
  const statusTimeoutMs = options.statusTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS;
  const queryTimeoutMs = options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
  const syncTimeoutMs = options.syncTimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
  const syncBeforeQuery = options.syncBeforeQuery ?? true;
  const allowLazyIndex = options.allowLazyIndex ?? false;
  const freshnessBackstop = options.freshnessBackstop ?? false;
  // A lease outlives every bounded step it protects: a mid-step lapse would let a second
  // owner start before this one has finished. Renewal between steps extends it further.
  const leaseTtlMs = Math.max(options.lease?.ttlMs ?? DEFAULT_LEASE_TTL_MS, syncTimeoutMs + statusTimeoutMs);
  let observed: ProviderCapabilities = {
    search: true,
    inspect: true,
    relationships: true,
    impact: true,
    sync: true,
    consistentSnapshot: false,
    cancellation: true,
    languages: [],
  };
  type SafeBinding = Extract<
    Awaited<ReturnType<typeof inspectCodegraphIndexBinding>>,
    { readonly status: "local" | "managed" }
  >;
  interface StatusSnapshot {
    readonly index: IndexStatus;
    readonly version: VersionObservations;
    readonly bindingIdentity: string;
    readonly freshness: string;
    readonly epoch: number;
  }
  interface RequestLocalState {
    readonly scope: string;
    cliVersion?: string;
    status?: StatusSnapshot;
    generation: number;
    probeSequence: number;
    publishedSequence: number;
  }
  const FINGERPRINT_SKIP_DIRS = new Set([".git", ".codegraph", "node_modules"]);
  function workspaceFingerprint(root: string): string {
    const hash = createHash("sha256");
    const walk = (dir: string, prefix: string): void => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
      for (const entry of entries) {
        const relativePath = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
        const fullPath = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          try {
            const info = lstatSync(fullPath, { bigint: true });
            hash.update(`L\0${relativePath}\0${info.dev}\0${info.ino}\0${info.mtimeNs}\0${readlinkSync(fullPath)}\n`);
          } catch {
            hash.update(`M\0${relativePath}\n`);
          }
          continue;
        }
        if (entry.isDirectory()) {
          if (FINGERPRINT_SKIP_DIRS.has(entry.name)) continue;
          walk(fullPath, relativePath);
          continue;
        }
        if (entry.isFile()) {
          try {
            const info = lstatSync(fullPath, { bigint: true });
            hash.update(
              `F\0${relativePath}\0${info.size}\0${info.mtimeNs}\0${info.ctimeNs}\0${info.dev}\0${info.ino}\n`,
            );
          } catch {
            hash.update(`M\0${relativePath}\n`);
          }
        }
      }
    };
    walk(root, "");
    return hash.digest("hex");
  }
  function bindingIdentity(binding: SafeBinding): string | undefined {
    try {
      const link = lstatSync(binding.linkPath, { bigint: true });
      if (binding.status === "local") {
        return ["local", binding.linkPath, binding.indexPath, `${link.dev}`, `${link.ino}`].join("\0");
      }
      const target = lstatSync(binding.indexPath, { bigint: true });
      const metadata = binding.metadata;
      return [
        "managed",
        binding.linkPath,
        binding.indexPath,
        `${link.dev}`,
        `${link.ino}`,
        `${target.dev}`,
        `${target.ino}`,
        readlinkSync(binding.linkPath),
        JSON.stringify({
          schemaVersion: metadata.schemaVersion,
          managed: metadata.managed,
          key: metadata.key,
          storeRoot: metadata.storeRoot,
          worktreeRoot: metadata.worktreeRoot,
          gitCommonDir: metadata.gitCommonDir,
          gitDir: metadata.gitDir,
          repoIdentity: metadata.repoIdentity,
          sourcePath: metadata.sourcePath,
          createdAt: metadata.createdAt,
        }),
      ].join("\0");
    } catch {
      return undefined;
    }
  }
  // Request-local evidence is keyed by both the per-call AbortSignal and the logical call scope,
  // so derived phase contexts share it while fresh signals or fresh call identities cannot.
  // The provider mutation epoch invalidates in-flight probes and snapshots across request scopes.
  const requestStates = new WeakMap<AbortSignal, Map<string, RequestLocalState>>();
  let requestMutationEpoch = 0;
  function requestVersionScope(ctx: RequestContext): string {
    return [
      ctx.workspace.id,
      ctx.workspace.root,
      ctx.sessionId,
      ctx.branchId,
      ctx.callId,
      ctx.parentCallId ?? "",
    ].join("\0");
  }
  function currentRequestState(ctx: RequestContext): RequestLocalState | undefined {
    return requestStates.get(ctx.signal)?.get(requestVersionScope(ctx));
  }
  function ensureRequestState(ctx: RequestContext): RequestLocalState {
    let states = requestStates.get(ctx.signal);
    if (states === undefined) {
      states = new Map();
      requestStates.set(ctx.signal, states);
    }
    const scope = requestVersionScope(ctx);
    let state = states.get(scope);
    if (state === undefined) {
      state = { scope, generation: 0, probeSequence: 0, publishedSequence: 0 };
      states.set(scope, state);
    }
    return state;
  }
  function stateUnchanged(ctx: RequestContext, state: RequestLocalState, generation: number): boolean {
    return currentRequestState(ctx) === state && state.scope === requestVersionScope(ctx) && state.generation === generation;
  }
  function knownRequestVersion(ctx: RequestContext): string | undefined {
    return currentRequestState(ctx)?.cliVersion;
  }
  function rememberRequestVersion(ctx: RequestContext, cliVersion: string): void {
    ensureRequestState(ctx).cliVersion = cliVersion;
  }
  function dropRequestStatus(state: RequestLocalState): void {
    state.generation += 1;
    delete state.status;
  }
  function invalidateRequestStatus(ctx: RequestContext): void {
    requestMutationEpoch += 1;
    dropRequestStatus(ensureRequestState(ctx));
  }
  function cloneIndexStatus(index: IndexStatus): IndexStatus {
    return {
      ...index,
      pendingChanges: { ...index.pendingChanges },
      languages: [...index.languages],
      ...(index.counts === undefined ? {} : { counts: { ...index.counts } }),
    };
  }
  function cloneVersionObservations(version: VersionObservations): VersionObservations {
    return { ...version };
  }
  async function cachedRequestStatus(
    ctx: RequestContext,
    state: RequestLocalState,
    generation: number,
  ): Promise<StatusRead | undefined> {
    if (ctx.signal.aborted || ctx.deadlineMs <= 1) return undefined;
    if (state.generation !== generation || state.status === undefined) return undefined;
    const snapshot = state.status;
    if (snapshot.epoch !== requestMutationEpoch) {
      dropRequestStatus(state);
      return undefined;
    }
    const binding = await inspectCodegraphIndexBinding(ctx.workspace);
    if (!stateUnchanged(ctx, state, generation) || state.status !== snapshot) return undefined;
    const liveBindingIdentity =
      binding.status === "local" || binding.status === "managed" ? bindingIdentity(binding) : undefined;
    if (liveBindingIdentity === undefined || liveBindingIdentity !== snapshot.bindingIdentity) {
      dropRequestStatus(state);
      return undefined;
    }
    const freshness = workspaceFingerprint(ctx.workspace.root);
    if (!stateUnchanged(ctx, state, generation) || state.status !== snapshot) return undefined;
    if (freshness !== snapshot.freshness) {
      dropRequestStatus(state);
      return undefined;
    }
    if (ctx.signal.aborted || ctx.deadlineMs <= 1) return undefined;
    observed = { ...observed, languages: [...snapshot.index.languages] };
    return {
      status: "ok",
      value: cloneIndexStatus(snapshot.index),
      version: cloneVersionObservations(snapshot.version),
    };
  }

  async function runCli(ctx: RequestContext, args: readonly string[], timeoutMs: number): Promise<CliCall> {
    const result = await runner.run(binary, {
      args,
      cwd: ctx.workspace.root,
      timeoutMs: Math.max(1, Math.min(timeoutMs, ctx.deadlineMs)),
      signal: ctx.signal,
      ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
    });
    if (result.cancelled) {
      return { status: "cancelled" };
    }
    if (result.timedOut) {
      return { status: "timeout", deadlineMs: ctx.deadlineMs };
    }
    if (result.spawnErrorCode === "ENOENT") {
      return {
        status: "backend-failure",
        reason: "missing-backend",
        detail: `${binary} is not installed on PATH; CodeGraph is optional and the filesystem provider is the fallback`,
      };
    }
    if (result.spawnErrorCode !== undefined) {
      return { status: "backend-failure", reason: "spawn-failure", detail: `${binary}: ${result.spawnErrorCode}` };
    }
    return { status: "ok", exitCode: result.exitCode ?? 0, stdout: result.stdout, stderr: result.stderr };
  }

  async function probeCliVersion(
    ctx: RequestContext,
  ): Promise<{ status: "ok"; raw: string } | { status: "failure"; outcome: TerminalOutcome }> {
    const call = await runCli(ctx, ["--version"], statusTimeoutMs);
    if (call.status !== "ok") {
      return { status: "failure", outcome: call };
    }
    if (call.exitCode !== 0) {
      return {
        status: "failure",
        outcome: {
          status: "backend-failure",
          reason: "exit-failure",
          detail: firstLine(call.stderr) || `codegraph --version exited with ${String(call.exitCode)}`,
        },
      };
    }
    return { status: "ok", raw: call.stdout };
  }

  async function readStatus(
    ctx: RequestContext,
    options: {
      readonly allowAbsentBinding?: boolean;
      readonly allowVersionProbe?: boolean;
      readonly knownVersion?: string;
    } = {},
  ): Promise<StatusRead> {
    const emptyVersion = versionObservations();
    let state = ensureRequestState(ctx);
    const cached = await cachedRequestStatus(ctx, state, state.generation);
    if (cached !== undefined) return cached;
    state = ensureRequestState(ctx);
    const generation = state.generation;
    const epoch = requestMutationEpoch;
    const probeSequence = ++state.probeSequence;
    const captureFreshness = !ctx.signal.aborted && ctx.deadlineMs > 1;
    const freshnessBefore = captureFreshness ? workspaceFingerprint(ctx.workspace.root) : undefined;
    const call = await runCli(ctx, ["status", "--json", ctx.workspace.root], statusTimeoutMs);
    if (call.status !== "ok") {
      return { status: "failure", outcome: call, version: emptyVersion };
    }
    if (call.exitCode !== 0) {
      return {
        status: "failure",
        outcome: {
          status: "backend-failure",
          reason: "exit-failure",
          detail: firstLine(call.stderr) || `codegraph status exited with ${String(call.exitCode)}`,
        },
        version: emptyVersion,
      };
    }
    const parsed = parsePayload("codegraph status --json", call.stdout, StatusPayloadSchema);
    if (parsed.status !== "ok") {
      return {
        status: "failure",
        outcome: { status: "backend-failure", reason: "invalid-response", detail: parsed.detail },
        version: emptyVersion,
      };
    }
    const expectedRoot = await canonicalizeCodegraphPath(ctx.workspace.root);
    const claimedRoot = parsed.value.projectPath;
    const canonicalClaim =
      claimedRoot === undefined ? undefined : await canonicalizeCodegraphPath(claimedRoot);
    const claimedExactRoot = canonicalClaim === expectedRoot;
    let runningVersion = parsed.value.version;
    if (runningVersion === undefined) {
      runningVersion = options.knownVersion ?? knownRequestVersion(ctx);
      if (runningVersion === undefined && options.allowVersionProbe === true) {
        const probed = await probeCliVersion(ctx);
        if (probed.status === "failure") {
          return {
            status: "failure",
            outcome: probed.outcome,
            version: versionObservations(undefined, claimedExactRoot ? parsed.value : undefined),
          };
        }
        runningVersion = probed.raw;
      }
    }
    const versionCheck = checkCodegraphVersion(runningVersion);
    if (versionCheck.status !== "supported") {
      const found =
        versionCheck.status === "invalid"
          ? versionCheck.found
          : versionCheck.status === "unknown"
            ? undefined
            : versionCheck.version;
      return {
        status: "failure",
        outcome: {
          status: "unsupported",
          capability: "codegraph-cli-version",
          detail: versionCheck.detail,
        },
        version: versionObservations(found, claimedExactRoot ? parsed.value : undefined),
      };
    }
    const version = versionObservations(versionCheck.version);
    const statusCarriedVersion = parsed.value.version !== undefined;
    if (!statusCarriedVersion) {
      rememberRequestVersion(ctx, versionCheck.version);
    }
    if (canonicalClaim !== expectedRoot) {
      const detail =
        claimedRoot === undefined
          ? `codegraph status for ${ctx.workspace.root} omitted projectPath; refusing to use an unverified index`
          : `codegraph status resolved ${claimedRoot} instead of workspace root ${expectedRoot}; refusing ancestor or foreign index evidence`;
      return {
        status: "ok",
        value: uninitializedAt(expectedRoot, versionCheck.version),
        ownership: {
          ...(claimedRoot === undefined ? {} : { claimedRoot }),
          detail,
        },
        version,
      };
    }
    let readyBindingIdentity: string | undefined;
    if (parsed.value.initialized) {
      const binding = await inspectCodegraphIndexBinding(ctx.workspace);
      const acceptedAbsent = options.allowAbsentBinding === true && binding.status === "absent";
      if (!acceptedAbsent && binding.status !== "local" && binding.status !== "managed") {
        const detail =
          binding.status === "refused"
            ? `refusing index binding (${binding.reason}): ${binding.detail}`
            : binding.status === "unavailable"
              ? `cannot verify index binding: ${binding.detail}`
              : `codegraph status reported initialized for ${ctx.workspace.root}, but ${binding.linkPath} is absent; refusing an unverified index`;
        return {
          status: "ok",
          value: uninitializedAt(expectedRoot, versionCheck.version),
          ownership: { detail },
          version,
        };
      }
      if (binding.status === "local" || binding.status === "managed") {
        readyBindingIdentity = bindingIdentity(binding);
      }
    }
    const index = toIndexStatus(parsed.value, expectedRoot, versionCheck.version);
    observed = { ...observed, languages: [...index.languages] };
    const freshnessAfter = captureFreshness ? workspaceFingerprint(ctx.workspace.root) : undefined;
    if (
      statusCarriedVersion &&
      readyBindingIdentity !== undefined &&
      freshnessBefore !== undefined &&
      freshnessAfter === freshnessBefore &&
      isUsable(index) &&
      requestMutationEpoch === epoch &&
      probeSequence > state.publishedSequence &&
      stateUnchanged(ctx, state, generation)
    ) {
      state.status = {
        index: cloneIndexStatus(index),
        version: cloneVersionObservations(version),
        bindingIdentity: readyBindingIdentity,
        freshness: freshnessAfter,
        epoch,
      };
      state.publishedSequence = probeSequence;
    }
    return { status: "ok", value: index, version };
  }

  /** Rebuilds a stale extraction index, restoring the previous database when the rebuild fails. */
  async function runReindex(
    ctx: RequestContext,
    indexDir: string,
  ): Promise<{ status: "ok" } | { status: "failed"; detail: string }> {
    invalidateRequestStatus(ctx);
    const protectedIndex = keepIndexAside(indexDir);
    if ("error" in protectedIndex) {
      invalidateRequestStatus(ctx);
      return { status: "failed", detail: `could not back up the existing index: ${protectedIndex.error}` };
    }
    const backup = protectedIndex.backup;
    let call: CliCall;
    try {
      call = await runCli(ctx, ["index", "-q"], syncTimeoutMs);
    } catch (error) {
      invalidateRequestStatus(ctx);
      restoreIndexBackup(indexDir, backup);
      throw error;
    }
    invalidateRequestStatus(ctx);
    const failure =
      call.status !== "ok"
        ? terminalDetail(call)
        : call.exitCode === 0
          ? undefined
          : firstLine(call.stderr) || `codegraph index exited with ${String(call.exitCode)}`;
    if (failure !== undefined) {
      const restored = restoreIndexBackup(indexDir, backup);
      return {
        status: "failed",
        detail: restored ? failure : `${failure}; restoring the previous index failed, backup remains at ${backup?.dir ?? "unknown"}`,
      };
    }
    discardIndexBackup(backup);
    return { status: "ok" };
  }

  /** Runs one bounded sync; the caller decides whether a second status is worth it. */
  async function runSync(ctx: RequestContext): Promise<{ status: "ok" } | TerminalOutcome> {
    invalidateRequestStatus(ctx);
    let call: CliCall;
    try {
      call = await runCli(ctx, ["sync", ctx.workspace.root], syncTimeoutMs);
    } catch (error) {
      invalidateRequestStatus(ctx);
      throw error;
    }
    invalidateRequestStatus(ctx);
    if (call.status !== "ok") {
      return call;
    }
    if (call.exitCode !== 0) {
      return {
        status: "backend-failure",
        reason: "exit-failure",
        detail: firstLine(call.stderr) || `codegraph sync exited with ${String(call.exitCode)}`,
      };
    }
    return { status: "ok" };
  }

  /**
   * The keeper safety gate for auto-init: only session/same-repo/trusted roots may be
   * initialized by a read-only freshness caller; sensitive/home/system roots and
   * unrelated untrusted roots are refused (no marker mutation, no keeper).
   */
  /**
   * The one gate evaluation every keeper decision shares. Without a keeper the
   * workspace itself stands in as session root (legacy safety-only semantics);
   * with a keeper an unresolved session workspace fails closed inside the gate.
   */
  function keeperGateFor(ctx: RequestContext, initialized: boolean) {
    const sessionWorkspace =
      options.keeperSessionWorkspace ??
      options.keeper?.sessionWorkspace() ??
      (options.keeper === undefined ? ctx.workspace : undefined);
    return evaluateCodegraphKeeperGate({
      workspace: ctx.workspace,
      ...(sessionWorkspace === undefined ? {} : { sessionWorkspace }),
      trusted: options.keeperTrusted ?? false,
      initialized,
      ...(options.keeperHomeDir === undefined ? {} : { homeDir: options.keeperHomeDir }),
    });
  }

  /** Absolute safety refusal (home/root/system/sensitive/unknown session), if any. */
  function keeperSafetyRefusal(ctx: RequestContext) {
    const gate = keeperGateFor(ctx, true);
    return gate.safetyRefused === true ? gate : undefined;
  }

  function freshnessGateAllowsInit(ctx: RequestContext): boolean {
    if (options.keeper === undefined) return false;
    return keeperGateFor(ctx, false).action === "init-and-keep";
  }

  /** Records a gate refusal in the registry snapshot (doctor-visible); spawns nothing. */
  async function recordKeeperRefusal(ctx: RequestContext): Promise<void> {
    const registry = options.keeper;
    if (registry === undefined) return;
    try {
      await registry.touch({
        workspace: ctx.workspace,
        ...(options.keeperSessionWorkspace === undefined ? {} : { sessionWorkspace: options.keeperSessionWorkspace }),
        trusted: options.keeperTrusted ?? false,
        initialized: false,
      });
    } catch {
      // Recording a refusal is diagnostics only.
    }
  }

  /**
   * Attaches this session's keeper proxy for an initialized root (init already happened
   * through the guarded paths above — the daemon requires an initialized index). Returns
   * the limit to report when the keeper is degraded; every other outcome is silent here
   * and visible in the registry snapshot (doctor). Never throws.
   */
  async function touchKeeper(ctx: RequestContext, index: IndexStatus): Promise<string | undefined> {
    const registry = options.keeper;
    if (registry === undefined || !index.initialized) return undefined;
    try {
      const snapshot = await registry.touch({
        workspace: ctx.workspace,
        ...(options.keeperSessionWorkspace === undefined ? {} : { sessionWorkspace: options.keeperSessionWorkspace }),
        trusted: options.keeperTrusted ?? false,
        initialized: index.initialized,
        ...(options.keeperHomeDir === undefined ? {} : { homeDir: options.keeperHomeDir }),
      });
      return snapshot.status === "degraded" || (snapshot.status === "detached" && snapshot.error !== undefined)
        ? `keeper-degraded:${snapshot.error ?? "unknown"}`
        : undefined;
    } catch {
      return "keeper-degraded:unknown";
    }
  }

  /** After a CLI reindex stops the official daemon: close only our proxy and re-attach. */
  async function resetKeeperAfterReindex(ctx: RequestContext, index: IndexStatus): Promise<string | undefined> {
    const registry = options.keeper;
    if (registry === undefined) return undefined;
    try {
      await registry.reset(ctx.workspace.root);
    } catch {
      // Closing our own proxy is best-effort; a fresh one attaches on the next touch.
    }
    return await touchKeeper(ctx, index);
  }

  function delayAbortable(ms: number, signal: AbortSignal): Promise<void> {
    if (ms <= 0 || signal.aborted) return Promise.resolve();
    return new Promise((resolveDelay) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolveDelay();
      }, ms);
      const onAbort = (): void => {
        clearTimeout(timer);
        resolveDelay();
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * Polls `status` for the official watcher to drain terminal pending work (plus a
   * rebuild finishing), bounded by the configured window. A reindex recommendation is
   * not drainable by watching, so polling stops there for the rebuild path to handle.
   */
  async function pollForFreshness(ctx: RequestContext, current: IndexStatus): Promise<IndexStatus> {
    const windowMs = Math.max(0, options.freshnessPollWindowMs ?? DEFAULT_FRESHNESS_POLL_WINDOW_MS);
    const intervalMs = Math.max(1, options.freshnessPollIntervalMs ?? DEFAULT_FRESHNESS_POLL_INTERVAL_MS);
    const deadline = Date.now() + windowMs;
    let index = current;
    while (!isUsable(index) && !index.reindexRecommended) {
      const remaining = deadline - Date.now();
      if (remaining <= 0 || ctx.signal.aborted || ctx.deadlineMs <= 1) break;
      await delayAbortable(Math.min(intervalMs, remaining), ctx.signal);
      if (ctx.signal.aborted || ctx.deadlineMs <= 1) break;
      const rechecked = await readStatus(ctx);
      if (rechecked.status !== "ok") break;
      index = rechecked.value;
    }
    return index;
  }

  /** One bounded sync, retried only for transient lock contention with the daemon writer. */
  async function runSyncWithRetry(ctx: RequestContext): Promise<{ status: "ok" } | TerminalOutcome> {
    const attempts = Math.max(1, options.freshnessSyncAttempts ?? 2);
    let result = await runSync(ctx);
    for (let attempt = 1; attempt < attempts && result.status !== "ok"; attempt += 1) {
      const detail = terminalDetail(result);
      if (!/locked|busy/i.test(detail)) break;
      await delayAbortable(options.freshnessPollIntervalMs ?? DEFAULT_FRESHNESS_POLL_INTERVAL_MS, ctx.signal);
      result = await runSync(ctx);
    }
    return result;
  }

  /** Concurrent backstop syncs for one root coalesce: one CLI sync, shared recheck. */
  const backstopSyncs = new Map<string, Promise<{ status: "ok" } | TerminalOutcome>>();

  async function acquireIndexMutationLock(
    ctx: RequestContext,
    timeoutMs = 0,
  ): Promise<
    | { readonly status: "acquired"; release(): Promise<void> }
    | { readonly status: "held" | "unavailable"; readonly detail: string }
  > {
    try {
      const lock = await acquireCodegraphIndexLock(ctx.workspace, { timeoutMs });
      if (lock.status === "acquired") {
        return { status: "acquired", release: lock.release };
      }
      return {
        status: "held",
        detail: `the codegraph index lock for ${ctx.workspace.root} is held by another owner`,
      };
    } catch (error) {
      return {
        status: "unavailable",
        detail: `the codegraph index lock for ${ctx.workspace.root} is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /**
   * Runs one mutating step under the workspace lease.
   *
   * The lease is acquired before the step and released in `finally`, including when the
   * step times out, is cancelled or the backend cannot spawn. A live lease held by another
   * owner skips the step instead of writing the index concurrently. Without a configured
   * lease the step runs exactly as before.
   */
  async function withIndexLease<T>(
    ctx: RequestContext,
    body: (guard: LeaseGuard) => Promise<T>,
  ): Promise<GuardedRun<T>> {
    const lease = options.lease;
    if (lease === undefined) {
      return { status: "held", value: await body({ renew: () => undefined }) };
    }
    const scope: StorageScope = { workspaceId: ctx.workspace.id, sessionId: ctx.sessionId };
    const owner: LeaseOwner = { sessionId: ctx.sessionId, processId: lease.processId };
    const acquired = lease.repository.acquire(scope, {
      workspaceId: ctx.workspace.id,
      owner,
      ttlMs: leaseTtlMs,
    });
    if (acquired.status !== "found") {
      return {
        status: "skipped",
        reason: acquired.status === "conflict" ? "lease-held" : `lease-${acquired.status}`,
      };
    }
    try {
      return {
        status: "held",
        value: await body({
          renew(): string | undefined {
            const renewed = lease.repository.renew(scope, {
              workspaceId: ctx.workspace.id,
              owner,
              ttlMs: leaseTtlMs,
            });
            if (renewed.status === "found") {
              return undefined;
            }
            return `lease-lost:${renewed.status === "conflict" ? "lease-held" : renewed.status}`;
          },
        }),
      };
    } finally {
      // Releasing is owner-scoped: a lease already taken over by a newer owner stays theirs.
      lease.repository.release(scope, { workspaceId: ctx.workspace.id, owner });
    }
  }

  /** An honest terminal outcome for a mutation another owner's live lease prevented. */
  function leaseRefusal(ctx: RequestContext, reason: string, index: IndexStatus): TerminalOutcome {
    const pending = index.pendingChanges.added + index.pendingChanges.modified + index.pendingChanges.removed;
    const state = index.initialized ? `state "${index.state}" with ${String(pending)} pending change(s)` : "not initialized";
    const cause =
      reason === "lease-held"
        ? `another owner holds the workspace lease for ${ctx.workspace.root}`
        : `the workspace lease for ${ctx.workspace.root} could not be acquired (${reason})`;
    return {
      status: "backend-failure",
      reason: "lease-held",
      detail: `${cause}; the index is ${state} and was not mutated`,
    };
  }

  function missingIndex(detail: string): TerminalOutcome {
    return { status: "backend-failure", reason: "missing-index", detail };
  }

  /** Limits that explain why a still-unusable index cannot answer fully. */
  function unusableLimits(ctx: RequestContext, index: IndexStatus): readonly string[] {
    if (isUsable(index)) {
      return [];
    }
    const limits: string[] = [];
    const pending = index.pendingChanges.added + index.pendingChanges.modified + index.pendingChanges.removed;
    if (pending > 0) {
      limits.push(`index-dirty:${pending}`);
    }
    if (index.state !== "ready") {
      limits.push(`index-state:${index.state}`);
    }
    if (index.rebuildInProgress) {
      limits.push(`rebuild-in-progress:${ctx.workspace.root}`);
    }
    if (index.reindexRecommended) {
      limits.push("reindex-recommended");
    }
    return limits;
  }

  function missingIndexDetail(ctx: RequestContext, ownership?: StatusOwnership): string {
    if (ownership !== undefined) {
      return `CodeGraph index is not initialized at ${ctx.workspace.root}: ${ownership.detail}`;
    }
    return `CodeGraph index is not initialized for ${ctx.workspace.root}; run codegraph init or enable lazy indexing`;
  }

  async function runExactInit(
    ctx: RequestContext,
    knownVersion?: string,
  ): Promise<{ status: "ok"; index: IndexStatus } | { status: "blocked"; outcome: TerminalOutcome }> {
    invalidateRequestStatus(ctx);
    let init: CliCall;
    try {
      init = await runCli(ctx, ["init", "-y", ctx.workspace.root], syncTimeoutMs);
    } catch (error) {
      invalidateRequestStatus(ctx);
      throw error;
    }
    invalidateRequestStatus(ctx);
    if (init.status !== "ok") {
      return { status: "blocked", outcome: init };
    }
    if (init.exitCode !== 0) {
      return {
        status: "blocked",
        outcome: {
          status: "backend-failure",
          reason: "exit-failure",
          detail: firstLine(init.stderr) || `codegraph init exited with ${String(init.exitCode)}`,
        },
      };
    }
    const rechecked = await readStatus(
      ctx,
      knownVersion === undefined ? {} : { knownVersion },
    );
    if (rechecked.status !== "ok") {
      return { status: "blocked", outcome: rechecked.outcome };
    }
    if (!rechecked.value.initialized) {
      return {
        status: "blocked",
        outcome: missingIndex(
          rechecked.ownership === undefined
            ? `codegraph init did not initialize ${ctx.workspace.root}`
            : missingIndexDetail(ctx, rechecked.ownership),
        ),
      };
    }
    return { status: "ok", index: rechecked.value };
  }

  /**
   * Initializes the exact workspace root, binding a new index in the managed
   * per-worktree store when possible. An existing local .codegraph directory is
   * preserved; a foreign symlink/metadata mismatch is refused; an unavailable
   * store falls back to a local index with an explicit limit.
   */
  function bindingRefusal(detail: string): TerminalOutcome {
    return { status: "denied", reason: "unresolvable", detail };
  }

  function inspectionRefusal(
    inspection: Awaited<ReturnType<typeof inspectCodegraphIndexBinding>>,
  ): TerminalOutcome | undefined {
    if (inspection.status === "refused" || inspection.status === "unavailable") {
      return bindingRefusal(
        `refusing index binding (${inspection.reason}): ${inspection.detail}`,
      );
    }
    return undefined;
  }

  async function initializeExactIndex(
    ctx: RequestContext,
    knownVersion?: string,
  ): Promise<
    | { readonly status: "ok"; readonly index: IndexStatus; readonly limits: readonly string[] }
    | { readonly status: "blocked"; readonly outcome: TerminalOutcome }
  > {
    invalidateRequestStatus(ctx);
    const initialInspection = await inspectCodegraphIndexBinding(ctx.workspace);
    const initialRefusal = inspectionRefusal(initialInspection);
    if (initialRefusal !== undefined) {
      invalidateRequestStatus(ctx);
      return { status: "blocked", outcome: initialRefusal };
    }

    const result = await withManagedCodegraphIndex(
      ctx.workspace,
      {},
      async () => await runExactInit(ctx, knownVersion),
    );
    if (result.status === "ok") {
      if (result.value.status === "blocked") {
        invalidateRequestStatus(ctx);
        return result.value;
      }
      return { status: "ok", index: result.value.index, limits: [] };
    }
    if (result.status === "locked") {
      invalidateRequestStatus(ctx);
      return {
        status: "blocked",
        outcome: {
          status: "backend-failure",
          reason: "lease-held",
          detail: result.detail,
        },
      };
    }
    if (result.status === "refused") {
      invalidateRequestStatus(ctx);
      return { status: "blocked", outcome: bindingRefusal(result.detail) };
    }

    const fallbackInspection = await inspectCodegraphIndexBinding(ctx.workspace);
    const fallbackRefusal = inspectionRefusal(fallbackInspection);
    if (fallbackRefusal !== undefined) {
      invalidateRequestStatus(ctx);
      return { status: "blocked", outcome: fallbackRefusal };
    }
    if (fallbackInspection.status === "managed") {
      invalidateRequestStatus(ctx);
      return {
        status: "blocked",
        outcome: bindingRefusal(
          "refusing local fallback while a managed index binding exists and the store lock could not be acquired",
        ),
      };
    }
    const fallback = await runExactInit(ctx, knownVersion);
    if (fallback.status === "blocked") {
      invalidateRequestStatus(ctx);
      return fallback;
    }
    return {
      status: "ok",
      index: fallback.index,
      limits: [`managed-store-unavailable:${result.reason}`],
    };
  }

  /**
   * Creates the index when lazy indexing allows it, then syncs once when the index still
   * cannot answer. Both steps mutate the index, so they run under the workspace lease; a
   * sync that fails, times out or leaves work pending becomes a limit on the evidence and
   * never blocks the answer, and a lease held elsewhere only skips the mutation.
   */
  async function prepare(ctx: RequestContext): Promise<Preparation> {
    let initial = await readStatus(ctx);
    if (initial.status !== "ok") {
      return { status: "blocked", outcome: initial.outcome };
    }
    if (options.keeper?.sealed === true) {
      // Session released while this call was in flight (e.g. paused in status): never
      // query through a sealed keeper, spawn, or resurrect a proxy. The tool layer
      // falls back (text) instead of serving evidence from a dead session.
      return {
        status: "blocked",
        outcome: {
          status: "backend-failure",
          reason: "internal",
          detail: "codegraph keeper registry is closed (session released); refusing to query or spawn after release",
        },
      };
    }
    if (isUsable(initial.value)) {
      const keeperLimit = await touchKeeper(ctx, initial.value);
      return { status: "usable", index: initial.value, limits: keeperLimit === undefined ? [] : [keeperLimit] };
    }
    let initLimits: readonly string[] = [];
    if (!initial.value.initialized && !allowLazyIndex && freshnessBackstop && options.keeper !== undefined) {
      // Owner contract (always initialized): a search-only session on a safe touched
      // root initializes it here, bounded, under the lease + store lock, then the
      // keeper attaches (init-before-keep). The gate refuses sensitive/home/system
      // roots always and unrelated untrusted roots here, so those stay missing-index
      // fallbacks with no marker mutation. A lease held elsewhere also stays a
      // fallback rather than a concurrent init. Version floor already passed above:
      // a too-old CLI never reaches this branch (readStatus blocked it).
      if (!freshnessGateAllowsInit(ctx)) {
        await recordKeeperRefusal(ctx);
      }
      if (freshnessGateAllowsInit(ctx)) {
        const warmed = await withIndexLease(ctx, () => initializeExactIndex(ctx));
        if (warmed.status === "held" && warmed.value.status === "blocked") {
          return { status: "blocked", outcome: warmed.value.outcome };
        }
        if (warmed.status === "held" && warmed.value.status === "ok") {
          initLimits = warmed.value.limits;
          initial = { status: "ok", value: warmed.value.index, version: initial.version };
          const keeperLimit = await touchKeeper(ctx, initial.value);
          if (isUsable(initial.value)) {
            return {
              status: "usable",
              index: initial.value,
              limits: [...initLimits, ...(keeperLimit === undefined ? [] : [keeperLimit])],
            };
          }
        }
      }
    }
    if (!initial.value.initialized && !allowLazyIndex) {
      return {
        status: "blocked",
        outcome: missingIndex(missingIndexDetail(ctx, initial.ownership)),
      };
    }
    if (!allowLazyIndex && !syncBeforeQuery && freshnessBackstop) {
      // Freshness backstop for read-only callers (search): an existing dirty index is
      // first given the official watcher a bounded window to drain, then one bounded
      // CLI sync fallback. Never a reindex — that needs a maintaining caller — so a
      // still-unusable index answers as limited evidence. (A missing index on a safe
      // gated root was initialized just above under the same lease.)
      const maintained = await withIndexLease(ctx, () => maintainBackstop(ctx, initial.value));
      if (maintained.status === "skipped") {
        const limits = [`sync-skipped:${maintained.reason}`, ...unusableLimits(ctx, initial.value)];
        return { status: "usable", index: initial.value, limits: [...new Set(limits)] };
      }
      if (maintained.value.status === "blocked") {
        return { status: "blocked", outcome: maintained.value.outcome };
      }
      return {
        status: "usable",
        index: maintained.value.index,
        limits: [...new Set([...initLimits, ...maintained.value.limits])],
      };
    }
    if (!allowLazyIndex && !syncBeforeQuery) {
      // Read-only request: neither create nor maintain the index, and never take the write
      // lease to find out. An initialized but unusable index (dirty, rebuilding, or one the
      // CLI says to reindex) still answers as limited evidence, exactly as a sync this call
      // was not allowed to run would have left it; the limits name why it is limited.
      return { status: "usable", index: initial.value, limits: unusableLimits(ctx, initial.value) };
    }

    const maintained = await withIndexLease(ctx, (guard) => maintain(ctx, initial.value, guard));
    if (maintained.status === "skipped") {
      if (!initial.value.initialized) {
        return { status: "blocked", outcome: leaseRefusal(ctx, maintained.reason, initial.value) };
      }
      // A dirty index still answers; the mutation this call skipped is a reported limit.
      const limits = [`sync-skipped:${maintained.reason}`, ...unusableLimits(ctx, initial.value)];
      return { status: "usable", index: initial.value, limits: [...new Set(limits)] };
    }
    if (maintained.value.status === "blocked") {
      return { status: "blocked", outcome: maintained.value.outcome };
    }
    return {
      status: "usable",
      index: maintained.value.index,
      limits: [...new Set(maintained.value.limits)],
    };
  }

  /** One bounded mutation region: create the index if it is absent, then sync if unusable. */
  async function maintain(
    ctx: RequestContext,
    initial: IndexStatus,
    guard: LeaseGuard,
  ): Promise<Maintained> {
    let index = initial;
    let created = false;
    const limits: string[] = [];
    // Absolute safety refusals (home/root/system/sensitive/unknown session) block every
    // mutation path here too — init, sync, and reindex alike. Unrelated-untrusted
    // refusals are NOT safety refusals: explore's pre-existing lazy-init exception for
    // such roots is unchanged.
    const safety = keeperSafetyRefusal(ctx);

    if (!index.initialized) {
      if (safety !== undefined) {
        return { status: "blocked", outcome: bindingRefusal(`refusing to initialize: ${safety.reason ?? "keeper gate refused"}`) };
      }
      const initialized = await initializeExactIndex(ctx);
      if (initialized.status === "blocked") {
        return { status: "blocked", outcome: initialized.outcome };
      }
      index = initialized.index;
      created = true;
      limits.push(...initialized.limits);
      // Init-before-keep: the daemon refuses an uninitialized root, so the keeper
      // proxy attaches only now that the guarded init above has landed.
      const keeperLimit = await touchKeeper(ctx, index);
      if (keeperLimit !== undefined) limits.push(keeperLimit);
    }

    if (!isUsable(index)) {
      if (index.rebuildInProgress) {
        limits.push(`rebuild-in-progress:${ctx.workspace.root}`);
      }
      if (safety !== undefined) {
        limits.push(`sync-skipped:keeper-refused:${safety.reason ?? "refused"}`);
      } else if (options.keeper !== undefined && syncBeforeQuery && !index.reindexRecommended && !index.rebuildInProgress) {
        // Poll the official watcher first (it owns incremental sync while attached);
        // the CLI sync below stays the fallback for work the watcher has not drained.
        const keeperLimit = await touchKeeper(ctx, index);
        if (keeperLimit !== undefined) limits.push(keeperLimit);
        index = await pollForFreshness(ctx, index);
      }
      let didRebuild = false;
      if (safety === undefined && syncBeforeQuery && !isUsable(index)) {
        // The sync is a second bounded mutation: a slow init must not leave it unprotected,
        // and a lease that cannot be extended is reported instead of writing anyway.
        const lost = created ? guard.renew() : undefined;
        if (lost !== undefined) {
          limits.push(`sync-skipped:${lost}`);
        } else {
          const locked = await acquireIndexMutationLock(ctx);
          if (locked.status !== "acquired") {
            limits.push(
              `sync-skipped:${locked.status === "held" ? "index-lock-held" : "index-lock-unavailable"}`,
            );
          } else {
            try {
              const inspection = await inspectCodegraphIndexBinding(ctx.workspace);
              if (inspection.status !== "managed" && inspection.status !== "local") {
                limits.push("sync-skipped:index-binding-refused");
              } else if (index.reindexRecommended && index.rebuildInProgress) {
                limits.push("reindex-skipped:rebuild-in-progress");
              } else {
                const rebuilding = index.reindexRecommended === true;
                didRebuild = rebuilding;
                const run = rebuilding ? await runReindex(ctx, inspection.indexPath) : await runSync(ctx);
                if (run.status !== "ok") {
                  const detail = run.status === "failed" ? run.detail : terminalDetail(run);
                  limits.push(`${rebuilding ? "reindex" : "sync"}-failed:${detail}`);
                }
                const rechecked = await readStatus(ctx);
                if (rechecked.status === "ok") {
                  index = rechecked.value;
                } else {
                  limits.push(`status-unavailable:${rechecked.outcome.status}`);
                }
              }
            } finally {
              await locked.release();
            }
          }
        }
      }
      if (didRebuild) {
        // `codegraph index` stops the daemon and other sessions' proxies fall back on
        // their next touch; ours re-attaches now, closing only our own proxy child.
        const keeperLimit = await resetKeeperAfterReindex(ctx, index);
        if (keeperLimit !== undefined) limits.push(keeperLimit);
      }
      limits.push(...unusableLimits(ctx, index));
    }

    return { status: "prepared", index, limits };
  }

  /**
   * The read-only freshness region: attach the keeper, poll for the watcher to drain,
   * then fall back to one bounded CLI sync (coalesced per root, lock-retrying) for a
   * still-dirty index. A reindex recommendation stays a limit here — rebuilding needs
   * a maintaining caller — and a missing index never reaches this region.
   */
  async function maintainBackstop(ctx: RequestContext, initial: IndexStatus): Promise<Maintained> {
    const limits: string[] = [];
    let index = initial;
    const gate = keeperGateFor(ctx, index.initialized);
    if (gate.action === "refuse") {
      // Safety/untrusted refusal: no keeper attach, no watcher poll fiction, and above
      // all no CLI sync mutation. The index stays exactly as found; the caller answers
      // with the baseline limited (stale-named) evidence instead of fresh-looking data.
      limits.push(`keeper-refused:${gate.reason ?? "refused"}`);
      limits.push(...unusableLimits(ctx, index));
      return { status: "prepared", index, limits: [...new Set(limits)] };
    }
    const keeperLimit = await touchKeeper(ctx, index);
    if (keeperLimit !== undefined) limits.push(keeperLimit);
    index = await pollForFreshness(ctx, index);
    if (isUsable(index)) {
      return { status: "prepared", index, limits };
    }
    if (index.reindexRecommended) {
      limits.push(...unusableLimits(ctx, index));
      return { status: "prepared", index, limits: [...new Set(limits)] };
    }
    const locked = await acquireIndexMutationLock(ctx, 1_000);
    if (locked.status !== "acquired") {
      limits.push(`sync-skipped:${locked.status === "held" ? "index-lock-held" : "index-lock-unavailable"}`);
      limits.push(...unusableLimits(ctx, index));
      return { status: "prepared", index, limits: [...new Set(limits)] };
    }
    try {
      const inspection = await inspectCodegraphIndexBinding(ctx.workspace);
      if (inspection.status !== "managed" && inspection.status !== "local") {
        limits.push("sync-skipped:index-binding-refused");
      } else {
        const key = ctx.workspace.root;
        let inflight = backstopSyncs.get(key);
        if (inflight === undefined) {
          inflight = runSyncWithRetry(ctx);
          backstopSyncs.set(key, inflight);
          void inflight
            .finally(() => {
              if (backstopSyncs.get(key) === inflight) backstopSyncs.delete(key);
            })
            .catch(() => undefined);
        }
        const run = await inflight;
        if (run.status !== "ok") {
          limits.push(`sync-failed:${terminalDetail(run)}`);
        }
        const rechecked = await readStatus(ctx);
        if (rechecked.status === "ok") {
          index = rechecked.value;
        } else {
          limits.push(`status-unavailable:${rechecked.outcome.status}`);
        }
      }
    } finally {
      await locked.release();
    }
    limits.push(...unusableLimits(ctx, index));
    return { status: "prepared", index, limits: [...new Set(limits)] };
  }

  function generationOf(index: IndexStatus): string | undefined {
    return index.lastIndexed ?? index.indexVersion;
  }

  function provenance(operation: string, index: IndexStatus): Evidence["provenance"] {
    return { provider: CODEGRAPH_PROVIDER_NAME, operation, revision: generationOf(index) ?? "unknown" };
  }

  return {
    providerName: CODEGRAPH_PROVIDER_NAME,

    capabilities(): ProviderCapabilities {
      return observed;
    },

    async open(ctx: RequestContext): Promise<ProviderOpenResult> {
      const status = await readStatus(ctx, { allowAbsentBinding: true, allowVersionProbe: true });
      const versions = status.version;
      if (status.status === "failure") {
        const outcome = status.outcome;
        if (outcome.status === "backend-failure" && outcome.reason === "missing-backend") {
          return { status: "unavailable", detail: outcome.detail, ...versions };
        }
        if (outcome.status === "unsupported") {
          return { status: "unavailable", detail: outcome.detail, ...versions };
        }
        const detail =
          outcome.status === "backend-failure"
            ? outcome.detail
            : "detail" in outcome
              ? `codegraph status: ${outcome.status}: ${outcome.detail}`
              : `codegraph status: ${outcome.status}`;
        return { status: "failed", detail, ...versions };
      }
      if (options.keeper?.sealed === true) {
        return {
          status: "failed",
          detail: "codegraph keeper registry is closed (session released); refusing to open after release",
          ...versions,
        };
      }
      const index = status.value;
      if (!index.initialized) {
        // Freshness backstop callers (search) may initialize a missing index here too:
        // the retrieval pipeline opens before it searches, so gating only `prepare`
        // would never reach the init. Same lease+store-lock warm as lazy indexing;
        // unsafe/unrelated roots keep the missing result (explicit fallback upstream).
        const freshnessInit = !allowLazyIndex && freshnessBackstop && freshnessGateAllowsInit(ctx);
        const safety = keeperSafetyRefusal(ctx);
        if (safety !== undefined) {
          return {
            status: "missing",
            detail: `${missingIndexDetail(ctx, status.ownership)}; refusing to initialize: ${safety.reason ?? "keeper gate refused"}`,
            ...versions,
          };
        }
        if (!allowLazyIndex && !freshnessInit) {
          return { status: "missing", detail: missingIndexDetail(ctx, status.ownership), ...versions };
        }
        const warm = await withIndexLease(ctx, async (): Promise<ProviderOpenResult> => {
          const initialized = await initializeExactIndex(ctx, index.cliVersion);
          if (initialized.status === "blocked") {
            const outcome = initialized.outcome;
            if (outcome.status === "backend-failure" && outcome.reason === "lease-held") {
              return { status: "degraded", index, detail: outcome.detail, ...versions };
            }
            return {
              status:
                outcome.status === "backend-failure" && outcome.reason === "missing-index" ? "missing" : "failed",
              detail: terminalDetail(outcome),
              ...versions,
            };
          }
          if (initialized.limits.length > 0) {
            return { status: "degraded", index: initialized.index, detail: initialized.limits.join("; "), ...versions };
          }
          return { status: "ready", index: initialized.index, ...versions };
        });
        if (warm.status === "held" && "index" in warm.value && warm.value.index.initialized) {
          await touchKeeper(ctx, warm.value.index);
        }
        if (warm.status === "skipped") {
          // Another owner is creating this index; report the state instead of racing it.
          return {
            status: "degraded",
            index,
            detail: `the workspace lease for ${ctx.workspace.root} is held elsewhere (${warm.reason}); lazy indexing was skipped`,
            ...versions,
          };
        }
        return warm.value;
      }
      if (index.state !== "failed") {
        // A read of an initialized index is a touch: keep its watcher alive this session.
        await touchKeeper(ctx, index);
      }
      switch (index.state) {
        case "ready":
          return { status: "ready", index, ...versions };
        case "dirty":
          return { status: "dirty", index, ...versions };
        case "failed":
          return { status: "failed", detail: `CodeGraph index is in state ${index.state}`, ...versions };
        case "missing":
          return {
            status: "missing",
            detail: `CodeGraph index is not initialized for ${ctx.workspace.root}`,
            ...versions,
          };
        default:
          return {
            status: "degraded",
            index,
            detail: `CodeGraph index reports state "${index.state}" (rebuild in progress: ${String(index.rebuildInProgress)})`,
            ...versions,
          };
      }
    },

    async search(ctx: RequestContext, query: SymbolQuery): Promise<EvidenceOutcome> {
      const prepared = await prepare(ctx);
      if (prepared.status === "blocked") {
        return prepared.outcome;
      }

      const args = ["query", query.term, "-j"];
      if (query.limit !== undefined) {
        args.push("-l", String(query.limit));
      }
      if (query.kind !== undefined) {
        args.push("-k", query.kind);
      }
      args.push("-p", ctx.workspace.root);

      const call = await runCli(ctx, args, queryTimeoutMs);
      if (call.status !== "ok") {
        return call;
      }
      if (call.exitCode !== 0) {
        const detail = firstLine(call.stderr) || `codegraph query exited with ${String(call.exitCode)}`;
        const reason = /not initialized/i.test(call.stderr) ? "missing-index" : "exit-failure";
        return { status: "backend-failure", reason, detail };
      }
      const parsed = parsePayload("codegraph query --json", call.stdout, QueryPayloadSchema);
      if (parsed.status !== "ok") {
        return { status: "backend-failure", reason: "invalid-response", detail: parsed.detail };
      }

      const gaps: string[] = [...prepared.limits];
      const unresolved: string[] = [];
      const stale: StaleLocation[] = [];
      const items: Evidence[] = [];
      const generation = generationOf(prepared.index);

      for (const hit of parsed.value) {
        const node = hit.node;
        const request = {
          relativePath: node.filePath,
          startLine: node.startLine,
          endLine: node.endLine,
          symbol: node.name,
          ...(generation === undefined ? {} : { indexGeneration: generation }),
        };
        let read = await readSourceRange(ctx, request);
        if (
          // codegraph 1.6.5 counts the empty line after the final newline in file nodes only.
          node.kind === "file" &&
          read.status === "stale" &&
          read.stale.reason === "range-out-of-bounds" &&
          node.endLine > node.startLine
        ) {
          read = await readSourceRange(ctx, { ...request, endLine: node.endLine - 1 });
        }
        if (read.status === "denied") {
          unresolved.push(`${node.filePath}: ${read.reason}`);
          gaps.push(`denied:${node.filePath}`);
          continue;
        }
        if (read.status === "missing") {
          gaps.push(`missing:${node.filePath}`);
          continue;
        }
        if (read.status === "stale") {
          stale.push(read.stale);
          gaps.push(`stale:${read.stale.relativePath}:${read.stale.reason}`);
          continue;
        }
        items.push({
          id: `codegraph:${read.ref.relativePath}:${node.name}`,
          kind: "symbol",
          provenance: provenance("query --json", prepared.index),
          confidence: "verified",
          freshness: "current",
          refs: [read.ref],
          name: node.name,
          symbolKind: node.kind,
          ...(node.signature === null || node.signature === undefined ? {} : { signature: node.signature }),
        });
      }

      const value = evidenceResult(items, gaps, unresolved);
      if (stale.length > 0) {
        return { status: "stale", value, stale };
      }
      if (value.limits.length > 0 || unresolved.length > 0) {
        return { status: "partial", value, limits: value.limits };
      }
      if (items.length === 0) {
        return { status: "no-matches", value };
      }
      return { status: "ok", value };
    },

    async inspect(ctx: RequestContext, ref: SourceRef): Promise<EvidenceOutcome> {
      const read = await verifySourceRange(ctx, ref);
      if (read.status === "denied") {
        return { status: "denied", reason: read.reason, detail: read.detail };
      }
      if (read.status === "missing") {
        const stale: StaleLocation = {
          relativePath: ref.relativePath,
          startLine: ref.startLine,
          endLine: ref.endLine,
          reason: "path-missing",
          detail: read.detail,
        };
        return {
          status: "stale",
          value: evidenceResult([], [`stale:${ref.relativePath}:path-missing`], [ref.relativePath]),
          stale: [stale],
        };
      }
      if (read.status === "stale") {
        return {
          status: "stale",
          value: evidenceResult([], [`stale:${read.stale.relativePath}:${read.stale.reason}`], []),
          stale: [read.stale],
        };
      }
      const item: Evidence = {
        id: `codegraph:${read.ref.relativePath}:${read.ref.startLine}:source`,
        kind: "source",
        provenance: { provider: CODEGRAPH_PROVIDER_NAME, operation: "inspect", revision: read.ref.contentHash },
        confidence: "verified",
        freshness: "current",
        refs: [read.ref],
        text: read.text,
      };
      const gaps = read.status === "partial" ? [read.limit] : [];
      const value = evidenceResult([item], gaps, []);
      return gaps.length > 0 ? { status: "partial", value, limits: value.limits } : { status: "ok", value };
    },

    async relationships(ctx: RequestContext, query: RelationQuery): Promise<EvidenceOutcome> {
      const prepared = await prepare(ctx);
      if (prepared.status === "blocked") {
        return prepared.outcome;
      }

      const args = [query.direction, query.symbol, "-j"];
      if (query.limit !== undefined) {
        args.push("-l", String(query.limit));
      }
      args.push("-p", ctx.workspace.root);

      const call = await runCli(ctx, args, queryTimeoutMs);
      if (call.status !== "ok") {
        return call;
      }
      if (call.exitCode !== 0) {
        const detail = firstLine(call.stderr) || `codegraph ${query.direction} exited with ${String(call.exitCode)}`;
        const reason = /not initialized/i.test(call.stderr) ? "missing-index" : "exit-failure";
        return { status: "backend-failure", reason, detail };
      }
      const parsed = parsePayload(`codegraph ${query.direction} --json`, call.stdout, RelationPayloadSchema);
      if (parsed.status !== "ok") {
        return { status: "backend-failure", reason: "invalid-response", detail: parsed.detail };
      }

      const payload = parsed.value;
      const entries =
        query.direction === "callers"
          ? (payload.callers ?? payload.definitions.flatMap((definition) => definition.callers ?? []))
          : (payload.callees ?? payload.definitions.flatMap((definition) => definition.callees ?? []));
      const edges = payload.definitions.flatMap((definition) => definition.edges ?? []);

      const gaps: string[] = [...prepared.limits];
      const unresolved: string[] = [];
      const stale: StaleLocation[] = [];
      const items: Evidence[] = [];
      if (payload.truncated === true) {
        gaps.push(`relations-truncated:${payload.limit ?? "unknown"}`);
      }

      for (const entry of entries) {
        const line = entry.lines?.[0] ?? entry.startLine;
        if (line === undefined) {
          gaps.push(`unlocated:${entry.filePath}:${entry.name}`);
          continue;
        }
        const read = await readSourceRange(ctx, {
          relativePath: entry.filePath,
          startLine: line,
          endLine: line,
          symbol: entry.name,
        });
        if (read.status === "denied") {
          unresolved.push(`${entry.filePath}: ${read.reason}`);
          gaps.push(`denied:${entry.filePath}`);
          continue;
        }
        if (read.status === "missing") {
          gaps.push(`missing:${entry.filePath}`);
          continue;
        }
        if (read.status === "stale") {
          stale.push(read.stale);
          gaps.push(`stale:${read.stale.relativePath}:${read.stale.reason}`);
          continue;
        }

        const edge =
          entry.id === undefined
            ? undefined
            : edges.find((candidate) =>
                query.direction === "callers" ? candidate.source === entry.id : candidate.target === entry.id,
              );
        // Without an edge, the entry's own relationship list says whether it calls or only imports.
        const relation =
          edge !== undefined
            ? edge.kind === "calls"
              ? "calls"
              : "references"
            : entry.relationships === undefined || entry.relationships.includes("calls")
              ? "calls"
              : "references";
        const confidence = payload.ambiguous ? "ambiguous" : "inferred";
        items.push({
          id: `codegraph:${query.direction}:${entry.id ?? `${entry.filePath}:${entry.name}`}:${line}`,
          kind: "relation",
          provenance: provenance(`${query.direction} --json`, prepared.index),
          confidence,
          freshness: "current",
          refs: [read.ref],
          relation,
          from: query.direction === "callers" ? entry.name : payload.symbol,
          to: query.direction === "callers" ? payload.symbol : entry.name,
        });
      }

      const value = evidenceResult(items, gaps, unresolved);
      if (stale.length > 0) {
        return { status: "stale", value, stale };
      }
      if (value.limits.length > 0 || unresolved.length > 0) {
        return { status: "partial", value, limits: value.limits };
      }
      if (items.length === 0) {
        return { status: "no-matches", value };
      }
      return { status: "ok", value };
    },

    async impact(ctx: RequestContext, query: ImpactQuery): Promise<EvidenceOutcome> {
      const prepared = await prepare(ctx);
      if (prepared.status === "blocked") {
        return prepared.outcome;
      }

      // CLI 1.6.5 has no `-l` option on `impact`; the limit is applied to the returned set locally.
      const args = ["impact", query.symbol, "-j", "-d", String(query.depth), "-p", ctx.workspace.root];

      const call = await runCli(ctx, args, queryTimeoutMs);
      if (call.status !== "ok") {
        return call;
      }
      if (call.exitCode !== 0) {
        const detail = firstLine(call.stderr) || `codegraph impact exited with ${String(call.exitCode)}`;
        const reason = /not initialized/i.test(call.stderr) ? "missing-index" : "exit-failure";
        return { status: "backend-failure", reason, detail };
      }
      const parsed = parsePayload("codegraph impact --json", call.stdout, ImpactPayloadSchema, normalizeImpactPayload);
      if (parsed.status !== "ok") {
        return { status: "backend-failure", reason: "invalid-response", detail: parsed.detail };
      }

      const payload = parsed.value;
      const affectedEntries =
        query.limit === undefined ? payload.affected : payload.affected.slice(0, query.limit);
      const truncated = payload.truncated === true || affectedEntries.length < payload.affected.length;
      const gaps: string[] = [
        ...prepared.limits,
        "impact-symbol-level",
        `impact-depth:${payload.depth}`,
        ...(truncated ? ["impact-truncated"] : []),
      ];
      const unresolved: string[] = [];
      const stale: StaleLocation[] = [];
      const items: Evidence[] = [];

      for (const affected of affectedEntries) {
        const read = await readSourceRange(ctx, {
          relativePath: affected.filePath,
          startLine: affected.startLine,
          endLine: affected.startLine,
          symbol: affected.name,
        });
        if (read.status === "denied") {
          unresolved.push(`${affected.filePath}: ${read.reason}`);
          gaps.push(`denied:${affected.filePath}`);
          continue;
        }
        if (read.status === "missing") {
          gaps.push(`missing:${affected.filePath}`);
          continue;
        }
        if (read.status === "stale") {
          stale.push(read.stale);
          gaps.push(`stale:${read.stale.relativePath}:${read.stale.reason}`);
          continue;
        }
        items.push({
          id: `codegraph:impact:${affected.id}`,
          kind: "symbol",
          provenance: provenance("impact --json", prepared.index),
          confidence: "inferred",
          freshness: "current",
          refs: [read.ref],
          name: affected.name,
          symbolKind: affected.kind,
        });
      }

      const value = evidenceResult(items, gaps, unresolved);
      // Impact is never "complete": depth, symbol-level anchors and truncation are reported.
      return stale.length > 0 ? { status: "stale", value, stale } : { status: "partial", value, limits: value.limits };
    },

    async status(ctx: RequestContext): Promise<Outcome<IndexStatus>> {
      const result = await readStatus(ctx);
      return result.status === "ok" ? { status: "ok", value: result.value } : result.outcome;
    },

    async synchronize(ctx: RequestContext): Promise<Outcome<SyncResult>> {
      if (options.keeper?.sealed === true) {
        return {
          status: "backend-failure",
          reason: "internal",
          detail: "codegraph keeper registry is closed (session released); refusing to sync after release",
        };
      }
      const safety = keeperSafetyRefusal(ctx);
      if (safety !== undefined) {
        return bindingRefusal(`refusing to sync: ${safety.reason ?? "keeper gate refused"}`);
      }
      const before = await readStatus(ctx);
      if (before.status !== "ok") {
        return before.outcome;
      }
      if (!before.value.initialized) {
        return missingIndex(missingIndexDetail(ctx, before.ownership));
      }
      type SyncStep =
        | { readonly status: "ok"; readonly value: SyncResult }
        | { readonly status: "failed"; readonly outcome: TerminalOutcome };
      const synced = await withIndexLease(ctx, async (): Promise<SyncStep> => {
        const locked = await acquireIndexMutationLock(ctx);
        if (locked.status !== "acquired") {
          return {
            status: "failed",
            outcome: {
              status: "backend-failure",
              reason: "lease-held",
              detail: locked.detail,
            },
          };
        }
        try {
          const inspection = await inspectCodegraphIndexBinding(ctx.workspace);
          if (inspection.status !== "managed" && inspection.status !== "local") {
            return {
              status: "failed",
              outcome: bindingRefusal(
                inspection.status === "refused" || inspection.status === "unavailable"
                  ? `refusing index binding (${inspection.reason}): ${inspection.detail}`
                  : `refusing to sync ${ctx.workspace.root}: its .codegraph binding is absent`,
              ),
            };
          }
          const rebuilding = before.value.reindexRecommended === true;
          if (rebuilding && before.value.rebuildInProgress) {
            return {
              status: "failed",
              outcome: {
                status: "backend-failure",
                reason: "exit-failure",
                detail: "the index rebuild is already in progress; not starting another one",
              },
            };
          }
          const run = rebuilding ? await runReindex(ctx, inspection.indexPath) : await runSync(ctx);
          if (run.status !== "ok") {
            return {
              status: "failed",
              outcome:
                run.status === "failed"
                  ? {
                      status: "backend-failure",
                      reason: "exit-failure",
                      detail: rebuilding ? `reindex-failed:${run.detail}` : run.detail,
                    }
                  : run,
            };
          }
          const after = await readStatus(ctx);
          if (after.status !== "ok") {
            return { status: "failed", outcome: after.outcome };
          }
          if (rebuilding) {
            // The rebuild stopped the daemon; close only our proxy and re-attach.
            await resetKeeperAfterReindex(ctx, after.value);
          } else {
            await touchKeeper(ctx, after.value);
          }
          return {
            status: "ok",
            value: { pendingBefore: before.value.pendingChanges, pendingAfter: after.value.pendingChanges },
          };
        } finally {
          await locked.release();
        }
      });
      if (synced.status === "skipped") {
        return leaseRefusal(ctx, synced.reason, before.value);
      }
      return synced.value.status === "ok" ? synced.value : synced.value.outcome;
    },

    async snapshot(_ctx: RequestContext): Promise<UnsupportedOutcome> {
      return {
        status: "unsupported",
        capability: "consistentSnapshot",
        detail: "the CodeGraph CLI exposes no snapshot or export; each worktree indexes its own root",
      };
    },

    async close(): Promise<void> {
      // Provider instances are ephemeral (one per call); the keeper registry is owned
      // by the composition root and outlives them, so closing a provider closes nothing.
    },
  };
}
