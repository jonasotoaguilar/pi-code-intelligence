import { homedir } from "node:os";
import { parse } from "node:path";

import type { WorkspaceIdentity } from "../../contracts/workspace.ts";
import { canonicalizeCodegraphPathSync } from "../workspace/codegraph-store.ts";
import { isSensitiveFile } from "../workspace/sensitive.ts";
import { checkCodegraphVersion } from "./codegraph-version.ts";
import {
  connectCodegraphProxy,
  DEFAULT_PING_TIMEOUT_MS,
  type CodegraphMcpClient,
  type CodegraphProxySpawner,
} from "./codegraph-mcp-client.ts";

/**
 * The CodeGraph freshness keeper: a per-session registry of touched roots.
 *
 * One registry belongs to one Pi session/process (a delegated subagent gets
 * its own, exactly like a parallel Pi instance). It holds at most one thin
 * official `serve --mcp` proxy child per canonical root; every proxy attaches
 * to the same official per-root daemon/watcher, so N sessions on one root are
 * N proxies and one watcher — never N plugin watchers, and never a second
 * index: a linked worktree is a different canonical root with its own managed
 * index even when it shares the main checkout's git common dir.
 *
 * Shutdown closes only the proxies this registry spawned. The daemon pid is
 * never read or signalled; a crashed proxy is left to CodeGraph's dead-peer
 * sweep and replaced lazily on the next touch. Roots are bounded (LRU
 * eviction closes the evicted root's proxy), concurrent touches coalesce to
 * one spawn, and a failed spawn degrades in memory — it never throws, so a
 * keeper failure can never fail a tool call.
 *
 * The safety gate decides, before any marker mutation or daemon attach:
 *  - the session root and same-repo linked worktrees may init-and-keep;
 *  - an unrelated root may only keep an index that already exists, unless the
 *    caller explicitly trusts that root (init-and-keep);
 *  - filesystem-root, home, system-tree and secret-named roots are refused
 *    always, whatever the relation.
 */

export type KeeperRelation = "session" | "same-repo" | "unrelated";
export type KeeperAction = "init-and-keep" | "keep-only" | "refuse";
export type KeeperRootStatus = "attaching" | "attached" | "degraded" | "refused" | "detached";

export interface KeeperGateInput {
  readonly workspace: WorkspaceIdentity;
  /**
   * The session's own resolved workspace. Absent is fail-closed: relation cannot be
   * proven, so no init and no keeper attach are allowed until a caller (or the
   * registry's learned session workspace) supplies one.
   */
  readonly sessionWorkspace?: WorkspaceIdentity;
  /** Explicit trust in this exact root (never inherited from the session project). */
  readonly trusted?: boolean;
  /** Whether an index already exists at this root; decides keep-only vs init-and-keep. */
  readonly initialized?: boolean;
  readonly homeDir?: string;
}

export interface KeeperGate {
  readonly allowed: boolean;
  readonly action: KeeperAction;
  readonly relation: KeeperRelation;
  readonly root: string;
  readonly reason?: string;
  /**
   * True for absolute safety refusals (home/filesystem-root/system/sensitive paths and
   * unresolved session workspace). Providers must honor these in *every* mutation path
   * (init/sync/reindex), not only keeper attach. Unrelated-untrusted refusals are not
   * safety refusals: explore's pre-existing lazy-init exception is unaffected by them.
   */
  readonly safetyRefused?: boolean;
}

const SYSTEM_ROOTS: readonly string[] = ["/etc", "/usr", "/sys", "/proc", "/dev", "/bin", "/sbin", "/boot", "/var"];

function isAtOrUnder(root: string, parent: string): boolean {
  return root === parent || root.startsWith(`${parent}/`) || root.startsWith(`${parent}\\`);
}

function refusalReason(root: string, home: string): string | undefined {
  if (root.length === 0 || !root.startsWith("/") && !/^[a-zA-Z]:[\\/]/.test(root)) {
    return `keeper root is not an absolute path: ${root}`;
  }
  if (root === parse(root).root) {
    return `keeper refuses the filesystem root ${root}`;
  }
  if (root === home) {
    return `keeper refuses the home directory ${root}`;
  }
  for (const system of SYSTEM_ROOTS) {
    if (isAtOrUnder(root, system)) {
      return `keeper refuses the system path ${root}`;
    }
  }
  const segments = root.split(/[\\/]+/).filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === ".git")) {
    return `keeper refuses a path inside a .git directory: ${root}`;
  }
  if (segments.some((segment) => isSensitiveFile(segment))) {
    return `keeper refuses a path through a sensitive name: ${root}`;
  }
  return undefined;
}

/** Pure gate: relation + refusals + init permission, before anything is spawned or created. */
export function evaluateCodegraphKeeperGate(input: KeeperGateInput): KeeperGate {
  const root = canonicalizeCodegraphPathSync(input.workspace.root);
  const home = canonicalizeCodegraphPathSync(input.homeDir ?? homedir());
  const refused = refusalReason(root, home);
  let relation: KeeperRelation;
  const session = input.sessionWorkspace;
  if (session === undefined) {
    // Fail closed: without a resolved session workspace no relation can be proven,
    // so even an initialized root gets no keeper and no init from this touch.
    return {
      allowed: false,
      action: "refuse",
      relation: "unrelated",
      root,
      reason: `keeper session workspace is not resolved; refusing init/attach for ${root}`,
      safetyRefused: true,
    };
  } else {
    const sessionRoot = canonicalizeCodegraphPathSync(session.root);
    if (sessionRoot === root || session.id === input.workspace.id) {
      relation = "session";
    } else if (
      session.gitCommonDir !== undefined &&
      input.workspace.gitCommonDir !== undefined &&
      canonicalizeCodegraphPathSync(session.gitCommonDir) ===
        canonicalizeCodegraphPathSync(input.workspace.gitCommonDir)
    ) {
      relation = "same-repo";
    } else {
      relation = "unrelated";
    }
  }
  if (refused !== undefined) {
    return { allowed: false, action: "refuse", relation, root, reason: refused, safetyRefused: true };
  }
  if (relation === "unrelated" && input.trusted !== true) {
    if (input.initialized === true) {
      return { allowed: true, action: "keep-only", relation, root };
    }
    return {
      allowed: false,
      action: "refuse",
      relation,
      root,
      reason: `unrelated root ${root} is not trusted and has no index; refusing to init or watch it`,
    };
  }
  return { allowed: true, action: "init-and-keep", relation, root };
}

export interface KeeperTouchInput extends KeeperGateInput {}

export interface KeeperRootSnapshot {
  readonly root: string;
  readonly workspaceId: string;
  readonly relation: KeeperRelation;
  readonly action: KeeperAction;
  readonly status: KeeperRootStatus;
  readonly pid?: number;
  readonly attachedAt?: string;
  readonly error?: string;
}

export interface CodegraphKeeperOptions {
  readonly binary?: string;
  readonly spawner?: CodegraphProxySpawner;
  /** Bound on simultaneously remembered roots; the least-recent is evicted. */
  readonly maxRoots?: number;
  readonly handshakeTimeoutMs?: number;
  readonly pingTimeoutMs?: number;
  readonly closeGraceMs?: number;
  /** A degraded root is not retried until this long after the failed attempt. */
  readonly retryAfterMs?: number;
}

export const DEFAULT_KEEPER_MAX_ROOTS = 16;
const DEFAULT_RETRY_AFTER_MS = 10_000;

interface KeeperEntry {
  readonly root: string;
  readonly workspaceId: string;
  readonly gate: KeeperGate;
  status: KeeperRootStatus;
  client?: CodegraphMcpClient;
  attaching?: Promise<KeeperRootSnapshot>;
  attachedAt?: string;
  error?: string;
  lastAttemptAt: number;
}

export class CodegraphKeeperRegistry {
  readonly #binary: string;
  readonly #spawner?: CodegraphProxySpawner;
  readonly #maxRoots: number;
  readonly #handshakeTimeoutMs?: number;
  readonly #pingTimeoutMs: number;
  readonly #closeGraceMs: number;
  readonly #retryAfterMs: number;
  #knownSessionWorkspace: WorkspaceIdentity | undefined;
  #sealed = false;
  readonly #entries = new Map<string, KeeperEntry>();
  readonly #inflight = new Map<string, Promise<unknown>>();

  constructor(options: CodegraphKeeperOptions = {}) {
    this.#binary = options.binary ?? "codegraph";
    this.#spawner = options.spawner;
    this.#maxRoots = Math.max(1, options.maxRoots ?? DEFAULT_KEEPER_MAX_ROOTS);
    this.#handshakeTimeoutMs = options.handshakeTimeoutMs;
    this.#pingTimeoutMs = Math.max(1, options.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS);
    this.#closeGraceMs = options.closeGraceMs ?? 500;
    this.#retryAfterMs = Math.max(0, options.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS);
  }

  /**
   * Records this session's resolved workspace (learned once per registry). Touches may
   * omit `sessionWorkspace` afterwards; before this is set they fail closed.
   */
  setSessionWorkspace(workspace: WorkspaceIdentity): void {
    if (this.#sealed) return;
    this.#knownSessionWorkspace = workspace;
  }

  /** True once `closeAll` sealed this registry: no touch may spawn or attach again. */
  get sealed(): boolean {
    return this.#sealed;
  }

  /** The learned session workspace, if resolution has supplied one yet. */
  sessionWorkspace(): WorkspaceIdentity | undefined {
    return this.#knownSessionWorkspace;
  }

  /** The snapshot for one touch input: spawns or reuses our proxy, never throws. */
  async touch(input: KeeperTouchInput): Promise<KeeperRootSnapshot> {
    try {
      return await this.#touch(input);
    } catch (error) {
      // A keeper failure is degraded evidence, never a failed tool call.
      return {
        root: canonicalizeCodegraphPathSync(input.workspace.root),
        workspaceId: input.workspace.id,
        relation: "session",
        action: "refuse",
        status: "degraded",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  #sealedSnapshot(input: KeeperTouchInput): KeeperRootSnapshot {
    const gate = evaluateCodegraphKeeperGate(
      input.sessionWorkspace === undefined && this.#knownSessionWorkspace !== undefined
        ? { ...input, sessionWorkspace: this.#knownSessionWorkspace }
        : input,
    );
    return {
      root: gate.root,
      workspaceId: input.workspace.id,
      relation: gate.relation,
      action: "refuse",
      status: "detached",
      error: "keeper registry is closed",
    };
  }

  async #touch(input: KeeperTouchInput): Promise<KeeperRootSnapshot> {
    if (this.#sealed) return this.#sealedSnapshot(input);
    const effective: KeeperTouchInput =
      input.sessionWorkspace === undefined && this.#knownSessionWorkspace !== undefined
        ? { ...input, sessionWorkspace: this.#knownSessionWorkspace }
        : input;
    const gate = evaluateCodegraphKeeperGate(effective);
    const key = gate.root;
    const existing = this.#entries.get(key);
    if (existing !== undefined) {
      if (existing.attaching !== undefined) {
        return await existing.attaching;
      }
      if (existing.status === "attached" && existing.client?.alive === true) {
        // A live proxy process is not proof of a live daemon (an external reindex
        // stops the daemon while proxies linger). Verify with a daemon ping,
        // coalesced on the entry, and respawn our own proxy when it fails.
        const verifying = this.#verifyOrRespawn(existing, effective, gate);
        existing.attaching = verifying;
        try {
          return await verifying;
        } finally {
          if (existing.attaching === verifying) existing.attaching = undefined;
        }
      }
      if (existing.status === "refused" && gate.action === "refuse") {
        this.#remember(existing);
        return this.#snapshot(existing);
      }
      if (
        existing.status === "degraded" &&
        Date.now() - existing.lastAttemptAt < this.#retryAfterMs &&
        gate.allowed
      ) {
        return this.#snapshot(existing);
      }
      if (existing.status === "attached" && existing.client?.alive !== true) {
        // Our proxy crashed or exited: drop the stale handle (no disk cleanup —
        // CodeGraph sweeps its dead peer) and fall through to one respawn.
        existing.status = "detached";
        existing.client = undefined;
      }
    }

    return this.#spawnFresh(input, gate);
  }

  async #verifyOrRespawn(entry: KeeperEntry, input: KeeperTouchInput, gate: KeeperGate): Promise<KeeperRootSnapshot> {
    const client = entry.client;
    try {
      if (client === undefined) throw new Error("keeper proxy client missing");
      await client.ping(this.#pingTimeoutMs);
      if (this.#sealed || this.#entries.get(entry.root) !== entry) {
        return this.#sealedSnapshot(input);
      }
      this.#remember(entry);
      return this.#snapshot(entry);
    } catch {
      const stale = entry.client;
      entry.client = undefined;
      entry.status = "detached";
      if (this.#entries.get(entry.root) === entry) this.#entries.delete(entry.root);
      await stale?.close(this.#closeGraceMs).catch(() => undefined);
      if (this.#sealed) return this.#sealedSnapshot(input);
      return this.#spawnFresh(input, gate);
    }
  }

  async #spawnFresh(input: KeeperTouchInput, gate: KeeperGate): Promise<KeeperRootSnapshot> {
    if (this.#sealed) return this.#sealedSnapshot(input);
    const entry: KeeperEntry = {
      root: gate.root,
      workspaceId: input.workspace.id,
      gate,
      status: gate.allowed ? "attaching" : "refused",
      ...(gate.allowed ? {} : { error: gate.reason ?? "keeper root refused" }),
      lastAttemptAt: Date.now(),
    };
    this.#entries.set(gate.root, entry);
    this.#evictOverflow(entry);
    if (!gate.allowed) {
      return this.#snapshot(entry);
    }
    const attaching = this.#attach(entry);
    entry.attaching = attaching;
    try {
      return await attaching;
    } finally {
      if (entry.attaching === attaching) {
        entry.attaching = undefined;
      }
    }
  }

  async #attach(entry: KeeperEntry): Promise<KeeperRootSnapshot> {
    try {
      const client = await connectCodegraphProxy(
        { root: entry.root, binary: this.#binary },
        {
          ...(this.#spawner === undefined ? {} : { spawner: this.#spawner }),
          ...(this.#handshakeTimeoutMs === undefined ? {} : { handshakeTimeoutMs: this.#handshakeTimeoutMs }),
          closeGraceMs: Math.min(50, this.#closeGraceMs),
        },
      );
      // The version floor applies at the keeper too: a proxy whose daemon reports an
      // unsupported version is closed (our child only) instead of kept attached.
      const versionCheck = checkCodegraphVersion(client.serverVersion);
      if (versionCheck.status !== "supported") {
        await client.close(Math.min(50, this.#closeGraceMs)).catch(() => undefined);
        throw new Error(versionCheck.detail);
      }
      if (this.#sealed || this.#entries.get(entry.root) !== entry) {
        // Sealed/evicted/reset while attaching: close the child we just proved, keep nothing.
        entry.status = "detached";
        entry.error = this.#sealed ? "keeper registry is closed" : entry.error;
        await client.close(this.#closeGraceMs).catch(() => undefined);
        return this.#snapshot(entry);
      }
      entry.client = client;
      entry.status = "attached";
      entry.attachedAt = new Date().toISOString();
      entry.error = undefined;
      entry.lastAttemptAt = Date.now();
    } catch (error) {
      entry.status =
        this.#sealed || this.#entries.get(entry.root) !== entry ? "detached" : "degraded";
      entry.error = error instanceof Error ? error.message : String(error);
      entry.lastAttemptAt = Date.now();
    }
    return this.#snapshot(entry);
  }

  /** Runs `work` once per root at a time for this registry; concurrent callers share its promise. */
  coalesce<T>(key: string, work: () => Promise<T>): Promise<T> {
    const canonical = canonicalizeCodegraphPathSync(key);
    const existing = this.#inflight.get(canonical);
    if (existing !== undefined) {
      return existing as Promise<T>;
    }
    const promise = work().finally(() => {
      if (this.#inflight.get(canonical) === promise) {
        this.#inflight.delete(canonical);
      }
    });
    this.#inflight.set(canonical, promise);
    return promise;
  }

  isAttached(root: string): boolean {
    const entry = this.#entries.get(canonicalizeCodegraphPathSync(root));
    return entry?.status === "attached" && entry.client?.alive === true;
  }

  has(root: string): boolean {
    return this.#entries.has(canonicalizeCodegraphPathSync(root));
  }

  snapshot(): readonly KeeperRootSnapshot[] {
    return [...this.#entries.values()].map((entry) => this.#snapshot(entry));
  }

  /**
   * Drops one root, closing only this registry's proxy for it. Used after a
   * CLI reindex stops the official daemon (other sessions' proxies fall back
   * to a fresh daemon on their next touch — no kill, no storm).
   */
  async reset(root: string): Promise<void> {
    if (this.#sealed) return;
    const key = canonicalizeCodegraphPathSync(root);
    const entry = this.#entries.get(key);
    if (entry === undefined) return;
    this.#entries.delete(key);
    const client = entry.client;
    entry.client = undefined;
    entry.status = "detached";
    if (entry.attaching !== undefined) {
      await entry.attaching.catch(() => undefined);
    }
    await client?.close(this.#closeGraceMs).catch(() => undefined);
  }

  /**
   * Seals the registry and closes every proxy it spawned — and nothing else, ever.
   * Sealing is first and permanent: any touch already in flight (or queued behind an
   * await) that reaches the registry afterwards sees `sealed` and spawns nothing, so
   * a released session can never resurrect keepers or keep a daemon alive.
   */
  async closeAll(): Promise<void> {
    this.#sealed = true;
    const entries = [...this.#entries.values()];
    this.#entries.clear();
    await Promise.allSettled(
      entries.map(async (entry) => {
        if (entry.attaching !== undefined) {
          await entry.attaching.catch(() => undefined);
        }
        const client = entry.client;
        entry.client = undefined;
        entry.status = "detached";
        await client?.close(this.#closeGraceMs).catch(() => undefined);
      }),
    );
  }

  #remember(entry: KeeperEntry): void {
    this.#entries.delete(entry.root);
    this.#entries.set(entry.root, entry);
  }

  #evictOverflow(keep: KeeperEntry): void {
    while (this.#entries.size > this.#maxRoots) {
      const oldest = this.#entries.values().next().value as KeeperEntry | undefined;
      if (oldest === undefined || oldest === keep) return;
      this.#entries.delete(oldest.root);
      const client = oldest.client;
      oldest.client = undefined;
      oldest.status = "detached";
      void client?.close(this.#closeGraceMs).catch(() => undefined);
    }
  }

  #snapshot(entry: KeeperEntry): KeeperRootSnapshot {
    const client = entry.client;
    const dead = entry.status === "attached" && client?.alive !== true;
    return {
      root: entry.root,
      workspaceId: entry.workspaceId,
      relation: entry.gate.relation,
      action: entry.gate.action,
      status: dead ? "detached" : entry.status,
      ...(client?.pid === undefined ? {} : { pid: client.pid }),
      ...(entry.attachedAt === undefined ? {} : { attachedAt: entry.attachedAt }),
      ...(entry.error === undefined ? {} : { error: entry.error }),
    };
  }
}
