import { type Static, type TSchema } from "typebox";
import Value from "typebox/value";

import type { CommandRunner, StructuralProvider } from "../../contracts/ports.ts";
import type { RequestContext } from "../../contracts/workspace.ts";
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
import { readSourceRange, verifySourceRange } from "../workspace/source.ts";
import { createCommandRunner } from "./exec.ts";
import {
  ImpactPayloadSchema,
  QueryPayloadSchema,
  RelationPayloadSchema,
  StatusPayloadSchema,
  type StatusPayload,
} from "./codegraph-payloads.ts";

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

/** Terminal outcomes, which are assignable to every `Outcome<T>`. */
type TerminalOutcome = Extract<
  Outcome<unknown>,
  { status: "cancelled" | "timeout" | "denied" | "unsupported" | "backend-failure" }
>;

type CliCall =
  | { readonly status: "ok"; readonly exitCode: number; readonly stdout: string; readonly stderr: string }
  | TerminalOutcome;

type Preparation =
  | { readonly status: "usable"; readonly index: IndexStatus; readonly limits: readonly string[] }
  | { readonly status: "blocked"; readonly outcome: TerminalOutcome };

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
}

function firstLine(text: string): string {
  return (text.split("\n")[0] ?? "").trim();
}

function isUsable(index: IndexStatus): boolean {
  const pending = index.pendingChanges.added + index.pendingChanges.modified + index.pendingChanges.removed;
  return index.initialized && index.state === "ready" && !index.rebuildInProgress && pending === 0;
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

function toIndexStatus(payload: StatusPayload, root: string): IndexStatus {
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
    root: payload.projectPath ?? root,
    ...(payload.lastIndexed === undefined || payload.lastIndexed === null ? {} : { lastIndexed: payload.lastIndexed }),
    ...(payload.index?.builtWithVersion === undefined ? {} : { indexVersion: payload.index.builtWithVersion }),
    ...(counts === undefined ? {} : { counts }),
  };
}

function parsePayload<Schema extends TSchema>(
  label: string,
  stdout: string,
  schema: Schema,
): { status: "ok"; value: Static<Schema> } | { status: "invalid"; detail: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    return { status: "invalid", detail: `${label}: invalid JSON output (${String(error)})` };
  }
  if (!Value.Check(schema, parsed)) {
    return { status: "invalid", detail: `${label}: invalid payload shape` };
  }
  return { status: "ok", value: parsed as Static<Schema> };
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

  async function readStatus(ctx: RequestContext): Promise<{ status: "ok"; value: IndexStatus } | TerminalOutcome> {
    const call = await runCli(ctx, ["status", "--json", ctx.workspace.root], statusTimeoutMs);
    if (call.status !== "ok") {
      return call;
    }
    if (call.exitCode !== 0) {
      return {
        status: "backend-failure",
        reason: "exit-failure",
        detail: firstLine(call.stderr) || `codegraph status exited with ${String(call.exitCode)}`,
      };
    }
    const parsed = parsePayload("codegraph status --json", call.stdout, StatusPayloadSchema);
    if (parsed.status !== "ok") {
      return { status: "backend-failure", reason: "invalid-response", detail: parsed.detail };
    }
    const index = toIndexStatus(parsed.value, ctx.workspace.root);
    observed = { ...observed, languages: [...index.languages] };
    return { status: "ok", value: index };
  }

  /** Runs one bounded sync; the caller decides whether a second status is worth it. */
  async function runSync(ctx: RequestContext): Promise<{ status: "ok" } | TerminalOutcome> {
    const call = await runCli(ctx, ["sync", ctx.workspace.root], syncTimeoutMs);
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
   * Decides whether the index may answer, and syncs once when it may not.
   * A sync that fails, times out or leaves work pending becomes a limit on the
   * evidence; it never blocks the answer.
   */
  async function prepare(ctx: RequestContext): Promise<Preparation> {
    const initial = await readStatus(ctx);
    if (initial.status !== "ok") {
      return { status: "blocked", outcome: initial };
    }
    let index = initial.value;
    const limits: string[] = [];

    if (!index.initialized) {
      if (!allowLazyIndex) {
        return {
          status: "blocked",
          outcome: {
            status: "backend-failure",
            reason: "missing-index",
            detail: `CodeGraph index is not initialized for ${ctx.workspace.root}; run codegraph init or enable lazy indexing`,
          },
        };
      }
      const init = await runCli(ctx, ["init", "-y", ctx.workspace.root], syncTimeoutMs);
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
      const rechecked = await readStatus(ctx);
      if (rechecked.status !== "ok") {
        return { status: "blocked", outcome: rechecked };
      }
      index = rechecked.value;
      if (!index.initialized) {
        return {
          status: "blocked",
          outcome: {
            status: "backend-failure",
            reason: "missing-index",
            detail: `codegraph init did not initialize ${ctx.workspace.root}`,
          },
        };
      }
    }

    if (!isUsable(index)) {
      if (index.rebuildInProgress) {
        limits.push(`rebuild-in-progress:${ctx.workspace.root}`);
      }
      if (syncBeforeQuery) {
        const synced = await runSync(ctx);
        if (synced.status !== "ok") {
          limits.push(`sync-failed:${synced.status === "backend-failure" ? synced.reason : synced.status}`);
        }
        const rechecked = await readStatus(ctx);
        if (rechecked.status === "ok") {
          index = rechecked.value;
        } else {
          limits.push(`status-unavailable:${rechecked.status}`);
        }
      }
      if (!isUsable(index)) {
        const pending = index.pendingChanges.added + index.pendingChanges.modified + index.pendingChanges.removed;
        if (pending > 0) {
          limits.push(`index-dirty:${pending}`);
        }
        if (index.state !== "ready") {
          limits.push(`index-state:${index.state}`);
        }
        if (index.rebuildInProgress && !limits.some((limit) => limit.startsWith("rebuild-in-progress"))) {
          limits.push(`rebuild-in-progress:${ctx.workspace.root}`);
        }
      }
    }

    return { status: "usable", index, limits: [...new Set(limits)] };
  }

  function generationOf(index: IndexStatus): string | undefined {
    return index.lastIndexed ?? index.indexVersion;
  }

  function provenance(operation: string, index: IndexStatus): Evidence["provenance"] {
    return { provider: "codegraph", operation, revision: generationOf(index) ?? "unknown" };
  }

  return {
    capabilities(): ProviderCapabilities {
      return observed;
    },

    async open(ctx: RequestContext): Promise<ProviderOpenResult> {
      const status = await readStatus(ctx);
      if (status.status === "backend-failure" && status.reason === "missing-backend") {
        return { status: "unavailable", detail: status.detail };
      }
      if (status.status !== "ok") {
        return {
          status: "failed",
          detail: status.status === "backend-failure" ? status.detail : `codegraph status: ${status.status}`,
        };
      }
      const index = status.value;
      if (!index.initialized) {
        if (!allowLazyIndex) {
          return { status: "missing", detail: `CodeGraph index is not initialized for ${ctx.workspace.root}` };
        }
        const init = await runCli(ctx, ["init", "-y", ctx.workspace.root], syncTimeoutMs);
        if (init.status !== "ok") {
          return { status: "failed", detail: `codegraph init: ${init.status}` };
        }
        if (init.exitCode !== 0) {
          return { status: "failed", detail: firstLine(init.stderr) || `codegraph init exited with ${String(init.exitCode)}` };
        }
        const rechecked = await readStatus(ctx);
        if (rechecked.status !== "ok") {
          return { status: "failed", detail: `codegraph status after init: ${rechecked.status}` };
        }
        return { status: "ready", index: rechecked.value };
      }
      switch (index.state) {
        case "ready":
          return { status: "ready", index };
        case "dirty":
          return { status: "dirty", index };
        case "failed":
          return { status: "failed", detail: `CodeGraph index is in state ${index.state}` };
        case "missing":
          return { status: "missing", detail: `CodeGraph index is not initialized for ${ctx.workspace.root}` };
        default:
          return {
            status: "degraded",
            index,
            detail: `CodeGraph index reports state "${index.state}" (rebuild in progress: ${String(index.rebuildInProgress)})`,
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
        provenance: { provider: "codegraph", operation: "inspect", revision: read.ref.contentHash },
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

      const args = ["impact", query.symbol, "-j", "-d", String(query.depth)];
      if (query.limit !== undefined) {
        args.push("-l", String(query.limit));
      }
      args.push("-p", ctx.workspace.root);

      const call = await runCli(ctx, args, queryTimeoutMs);
      if (call.status !== "ok") {
        return call;
      }
      if (call.exitCode !== 0) {
        const detail = firstLine(call.stderr) || `codegraph impact exited with ${String(call.exitCode)}`;
        const reason = /not initialized/i.test(call.stderr) ? "missing-index" : "exit-failure";
        return { status: "backend-failure", reason, detail };
      }
      const parsed = parsePayload("codegraph impact --json", call.stdout, ImpactPayloadSchema);
      if (parsed.status !== "ok") {
        return { status: "backend-failure", reason: "invalid-response", detail: parsed.detail };
      }

      const payload = parsed.value;
      const gaps: string[] = [
        ...prepared.limits,
        "impact-symbol-level",
        `impact-depth:${payload.depth}`,
        ...(payload.truncated === true ? ["impact-truncated"] : []),
      ];
      const unresolved: string[] = [];
      const stale: StaleLocation[] = [];
      const items: Evidence[] = [];

      for (const affected of payload.affected) {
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
      return await readStatus(ctx);
    },

    async synchronize(ctx: RequestContext): Promise<Outcome<SyncResult>> {
      const before = await readStatus(ctx);
      if (before.status !== "ok") {
        return before;
      }
      if (!before.value.initialized) {
        return {
          status: "backend-failure",
          reason: "missing-index",
          detail: `CodeGraph index is not initialized for ${ctx.workspace.root}`,
        };
      }
      const synced = await runSync(ctx);
      if (synced.status !== "ok") {
        return synced;
      }
      const after = await readStatus(ctx);
      if (after.status !== "ok") {
        return after;
      }
      return {
        status: "ok",
        value: { pendingBefore: before.value.pendingChanges, pendingAfter: after.value.pendingChanges },
      };
    },

    async snapshot(_ctx: RequestContext): Promise<UnsupportedOutcome> {
      return {
        status: "unsupported",
        capability: "consistentSnapshot",
        detail: "the CodeGraph CLI exposes no snapshot or export; each worktree indexes its own root",
      };
    },

    async close(): Promise<void> {
      // One short-lived child per operation; nothing is owned between calls.
    },
  };
}
