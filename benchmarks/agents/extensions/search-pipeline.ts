/**
 * Shared bench-only plumbing for arm U's unified `search` tool and arm F's `find` alias.
 *
 * Both tools reuse the package's own structural/textual providers and retrieval pipeline rather
 * than reimplementing them. This file only states the provider composition, request context,
 * mode-to-query mapping and the merging used by `related`; it makes no tool decision of its own.
 */

import type { StructuralProvider, TextSearchProvider } from "../../../contracts/ports.ts";
import type { ExploreResult } from "../../../contracts/tools.ts";
import type { RequestContext, WorkspaceIdentity } from "../../../contracts/workspace.ts";
import { resolveIntent } from "../../../lib/intelligence/intent/resolve.ts";
import { DEFAULT_EXPLORE_BUDGETS } from "../../../lib/intelligence/retrieval/budgets.ts";
import {
  retrieveExploration,
  type ExploreRequest,
  type ExploreRetrievalDeps,
} from "../../../lib/intelligence/retrieval/retrieve.ts";
import { sessionIdsOf, type ToolSessionContext } from "../../../lib/pi/tools/session-context.ts";
import { createCodegraphProvider } from "../../../lib/providers/codegraph.ts";
import { createCommandRunner } from "../../../lib/providers/exec.ts";
import { createRipgrepProvider } from "../../../lib/providers/ripgrep.ts";
import {
  resolveWorkspaceIdentity,
  type WorkspaceResolution,
} from "../../../lib/workspace/identity.ts";

export const STRUCTURAL_RETRIEVAL_DEADLINE_MS = 30_000;

export type RetrieveFn = (request: ExploreRequest, deps?: ExploreRetrievalDeps) => Promise<ExploreResult>;

export interface SearchProviders {
  readonly structural?: StructuralProvider;
  readonly textual?: TextSearchProvider;
  readonly lazyIndex?: boolean;
  readonly lazyIndexMs?: number;
}

export function defaultSearchProviders(): SearchProviders {
  return {
    structural: createCodegraphProvider({
      allowLazyIndex: true,
      statusTimeoutMs: 5_000,
      queryTimeoutMs: 10_000,
      syncTimeoutMs: DEFAULT_EXPLORE_BUDGETS.lazyInitMs,
    }),
    textual: createRipgrepProvider(),
    lazyIndex: true,
    lazyIndexMs: DEFAULT_EXPLORE_BUDGETS.lazyInitMs,
  };
}

export async function defaultResolveWorkspace(cwd: string): Promise<WorkspaceResolution> {
  return await resolveWorkspaceIdentity({ cwd, runner: createCommandRunner() });
}

export function retrievalDeps(providers: SearchProviders, now?: () => number): ExploreRetrievalDeps {
  return {
    ...(providers.structural === undefined ? {} : { structural: providers.structural }),
    ...(providers.textual === undefined ? {} : { textual: providers.textual }),
    ...(providers.lazyIndex === undefined ? {} : { lazyIndex: providers.lazyIndex }),
    ...(providers.lazyIndexMs === undefined ? {} : { lazyIndexMs: providers.lazyIndexMs }),
    ...(now === undefined ? {} : { now }),
  };
}

export async function runRetrieval(
  retrieve: RetrieveFn | undefined,
  request: ExploreRequest,
  deps: ExploreRetrievalDeps,
): Promise<ExploreResult> {
  return retrieve === undefined ? await retrieveExploration(request, deps) : await retrieve(request, deps);
}

export interface RequestContextInput {
  readonly workspace: WorkspaceIdentity;
  readonly ctx: unknown;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly policyVersion: string;
  readonly deadlineMs: number;
  readonly signal: AbortSignal | undefined;
}

export interface OpenedRequestContext {
  readonly request: RequestContext;
  close(): void;
}

export function openRequestContext(input: RequestContextInput): OpenedRequestContext {
  const session = sessionIdsOf(input.ctx as ToolSessionContext | undefined);
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  if (input.signal?.aborted === true) {
    controller.abort();
  } else {
    input.signal?.addEventListener("abort", abort, { once: true });
  }
  return {
    request: {
      workspace: input.workspace,
      sessionId: session.sessionId,
      branchId: session.branchId,
      callId: input.toolCallId,
      role: "default",
      modelProfile: "universal",
      authorizedScope: {
        readRoots: [input.workspace.root],
        allowedTools: [input.toolName],
        policyVersion: input.policyVersion,
      },
      deadlineMs: input.deadlineMs,
      signal: controller.signal,
    },
    close: () => input.signal?.removeEventListener("abort", abort),
  };
}

export type StructuralMode = "symbol" | "callers" | "impact" | "flow";

/** The query text each structural mode sends through the explore intent resolver. */
export function structuralQueryFor(mode: StructuralMode, raw: string): string {
  switch (mode) {
    case "symbol":
      return raw;
    case "callers":
      return /\b(who calls|who uses|callers of)\b/i.test(raw) ? raw : `who calls ${raw}`;
    case "impact":
      return /\b(what breaks|impact|affected)\b/i.test(raw) ? raw : `what breaks if I change ${raw}`;
    case "flow":
      return /\b(flows?|reaches?|chains?|pipeline|through)\b/i.test(raw)
        ? raw
        : `how does execution flow through ${raw}`;
  }
}

/** A path or glob shape, read with the package's own intent resolver plus a glob-character check. */
export function isPathLikeOrGlob(value: string): boolean {
  const shape = resolveIntent(value).shape;
  if (shape === "file-path" || shape === "glob") {
    return true;
  }
  return /[*?[\]]/.test(value) && !/\s/.test(value);
}

/** The identifier-like term a question or phrase names, for a path-matching fallback glob. */
export function fallbackTermFor(value: string): string {
  const intent = resolveIntent(value);
  const term = intent.terms.find((candidate) => /^[A-Za-z_$][A-Za-z0-9_$.-]*$/.test(candidate));
  return term ?? value.trim();
}

/** True when the structural provider was not composed or could not answer this call. */
export function structuralUnavailable(result: ExploreResult): boolean {
  const report = result.coverage.providers.find((provider) => provider.role === "structural");
  if (report === undefined) {
    return true;
  }
  return report.status !== "answered" && report.status !== "no-matches";
}

const GROUP_ORDER = ["primary", "contract", "caller", "dependency", "test", "reference"] as const;

function itemKey(item: ExploreResult["groups"][number]["items"][number]): string {
  return [
    item.group,
    item.kind,
    item.relativePath,
    String(item.startLine),
    String(item.endLine),
    item.symbol ?? "",
    item.relatedSymbol ?? "",
  ].join("\u0000");
}

/** Merge several explore results into one bundled answer, deduplicating items and coverage gaps. */
export function mergeExploreResults(target: string, results: readonly ExploreResult[]): ExploreResult {
  const first = results[0];
  if (first === undefined) {
    throw new Error("mergeExploreResults needs at least one result");
  }
  const groups = new Map<
    ExploreResult["groups"][number]["group"],
    {
      label: string;
      items: Map<string, ExploreResult["groups"][number]["items"][number]>;
    }
  >();
  const providers = new Map<string, ExploreResult["coverage"]["providers"][number]>();
  const limits: string[] = [];
  const unresolved: string[] = [];
  let estimatedTokens = 0;
  let truncated = false;

  for (const result of results) {
    estimatedTokens += result.coverage.estimatedTokens;
    truncated = truncated || result.coverage.truncated;
    for (const provider of result.coverage.providers) {
      providers.set(`${provider.name}:${provider.role}`, provider);
    }
    for (const limit of result.coverage.limits) {
      if (!limits.includes(limit)) {
        limits.push(limit);
      }
    }
    for (const gap of result.coverage.unresolved) {
      if (!unresolved.includes(gap)) {
        unresolved.push(gap);
      }
    }
    for (const group of result.groups) {
      const bucket = groups.get(group.group) ?? { label: group.label, items: new Map() };
      for (const item of group.items) {
        const key = itemKey(item);
        if (!bucket.items.has(key)) {
          bucket.items.set(key, item);
        }
      }
      groups.set(group.group, bucket);
    }
  }

  const mergedGroups: ExploreResult["groups"] = [];
  for (const name of GROUP_ORDER) {
    const bucket = groups.get(name);
    if (bucket === undefined || bucket.items.size === 0) {
      continue;
    }
    mergedGroups.push({ group: name, label: bucket.label, items: [...bucket.items.values()] });
  }
  const found = mergedGroups.length > 0;
  return {
    outcome: found ? "found" : first.outcome === "found" ? "empty" : first.outcome,
    query: target,
    ...(first.scope === undefined ? {} : { scope: first.scope }),
    intent: first.intent,
    groups: mergedGroups,
    coverage: {
      completeness: found ? (results.length > 1 ? "partial" : first.coverage.completeness) : "partial",
      unresolved,
      limits,
      providers: [...providers.values()],
      estimatedTokens,
      truncated,
      deadlineMs: Math.max(...results.map((result) => result.coverage.deadlineMs)),
    },
    ...(found ? {} : { message: first.message ?? "no related context was found" }),
  };
}
