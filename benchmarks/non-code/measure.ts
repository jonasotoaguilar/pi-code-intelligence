import { readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import type { ContentKind, ResourceQuery } from "../../contracts/evidence.ts";
import type { KnowledgeProvider, StructuralProvider, TextSearchProvider } from "../../contracts/ports.ts";
import type { RequestContext } from "../../contracts/workspace.ts";
import type { ExploreContent, ExploreResult } from "../../contracts/tools.ts";
import { retrieveExploration } from "../../lib/intelligence/retrieval/retrieve.ts";
import { formatExploreResult } from "../../lib/intelligence/retrieval/render.ts";
import { createCodegraphProvider } from "../../lib/providers/codegraph.ts";
import { classifyByPath } from "../../lib/providers/knowledge/classify.ts";
import { createKnowledgeProvider } from "../../lib/providers/knowledge/index.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";
import { createRipgrepProvider } from "../../lib/providers/ripgrep.ts";
import { resolveWorkspaceIdentity } from "../../lib/workspace/identity.ts";
import { exploreItemCost } from "../retrieval/arms.ts";
import type { MeasuredItem, ProviderCalls } from "./types.ts";

/**
 * One measured `explore` call, composed as the Pi adapter composes it (W03 + A01).
 * The knowledge provider and the `content` selector are passed exactly as `lib/pi/index.ts` passes
 * them while `features.knowledgeRetrieval` is on; the structural and textual providers are the
 * production ones. Provider calls are counted by thin wrappers created here, so a count is an
 * observation and not a re-derivation from the result: one answering operation is one call, and a
 * knowledge extraction is attributed to the kind the provider itself classified for that path.
 */

interface CallLog {
  structural: number;
  textual: number;
  knowledgeDiscover: number;
  knowledgeDocs: number;
  knowledgeConfig: number;
  kinds: readonly ContentKind[];
}

function countingStructural(provider: StructuralProvider, log: CallLog): StructuralProvider {
  const counted = <T>(call: () => Promise<T>): Promise<T> => {
    log.structural += 1;
    return call();
  };
  return {
    ...provider,
    search: (ctx, query) => counted(() => provider.search(ctx, query)),
    inspect: (ctx, ref) => counted(() => provider.inspect(ctx, ref)),
    relationships: (ctx, query) => counted(() => provider.relationships(ctx, query)),
    impact: (ctx, query) => counted(() => provider.impact(ctx, query)),
  };
}

function countingTextual(provider: TextSearchProvider, log: CallLog): TextSearchProvider {
  return {
    ...provider,
    search: (ctx, query) => {
      log.textual += 1;
      return provider.search(ctx, query);
    },
  };
}

function countingKnowledge(provider: KnowledgeProvider, log: CallLog): KnowledgeProvider {
  return {
    ...provider,
    discover: (ctx, query: ResourceQuery) => {
      log.knowledgeDiscover += 1;
      log.kinds = [...query.kinds];
      return provider.discover(ctx, query);
    },
    extract: (ctx, request) => {
      const kind = classifyByPath(request.relativePath)?.contentKind;
      if (kind === "docs") {
        log.knowledgeDocs += 1;
      } else if (kind === "config") {
        log.knowledgeConfig += 1;
      }
      return provider.extract(ctx, request);
    },
  };
}

export interface Harness {
  /** One call on this copy; the provider instances are reused as the adapter reuses them. */
  measure(query: string, content: ExploreContent | undefined, callId: string): Promise<MeasuredCall>;
  close(): Promise<void>;
}

export interface MeasuredCall {
  readonly result: ExploreResult;
  readonly items: readonly MeasuredItem[];
  readonly calls: ProviderCalls;
  readonly latencyMs: number;
  readonly renderedBytes: number;
}

/** Line cache per copy: the bytes an item claims are read once per file per call. */
function lineReader(root: string): (relativePath: string) => string[] {
  const cache = new Map<string, string[]>();
  return (relativePath: string): string[] => {
    const cached = cache.get(relativePath);
    if (cached !== undefined) {
      return cached;
    }
    let lines: string[] = [];
    try {
      lines = readFileSync(join(root, relativePath), "utf8").split("\n");
    } catch {
      lines = [];
    }
    cache.set(relativePath, lines);
    return lines;
  };
}

/** Logical line count: a trailing newline is a terminator, not an extra line. */
function logicalLines(lines: readonly string[]): number {
  return lines.length === 0 ? 0 : lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

function itemBytes(lines: readonly string[], startLine: number, endLine: number): string | undefined {
  if (startLine < 1 || endLine < startLine || endLine > lines.length) {
    return undefined;
  }
  return lines.slice(startLine - 1, endLine).join("\n");
}

function measuredItems(result: ExploreResult, root: string): MeasuredItem[] {
  const read = lineReader(root);
  const items: MeasuredItem[] = [];
  for (const group of result.groups) {
    for (const item of group.items) {
      // The kind of an item is the kind of the file it names, from the provider's own path
      // classification: a ripgrep hit inside a Markdown page is documentation evidence, not code.
      const classified = classifyByPath(item.relativePath)?.contentKind;
      const contentKind = classified === "docs" || classified === "config" ? classified : "code";
      const lines = read(item.relativePath);
      const bytes = itemBytes(lines, item.startLine, item.endLine);
      items.push({
        provider: item.provenance.provider,
        itemKind: item.kind,
        file: item.relativePath,
        startLine: item.startLine,
        endLine: item.endLine,
        bytes: bytes ?? "",
        exists: bytes !== undefined,
        fileLines: logicalLines(lines),
        cost: exploreItemCost(item),
        step: items.length,
        contentKind,
      });
    }
  }
  return items;
}

function callsOf(log: CallLog): ProviderCalls {
  return {
    structural: log.structural,
    textual: log.textual,
    knowledgeDiscover: log.knowledgeDiscover,
    knowledgeDocs: log.knowledgeDocs,
    knowledgeConfig: log.knowledgeConfig,
    kinds: [...log.kinds],
  };
}

export interface HarnessOptions {
  /** True for a copy whose index exists, or may be created lazily on the first query. */
  readonly indexed: boolean;
}

export async function createHarness(root: string, options: HarnessOptions): Promise<Harness> {
  const resolution = await resolveWorkspaceIdentity({ cwd: root, runner: createCommandRunner() });
  if (resolution.status !== "resolved") {
    throw new Error(`the fixture copy cannot be resolved as a workspace: ${resolution.detail}`);
  }
  const workspace = resolution.workspace;
  const log: CallLog = {
    structural: 0,
    textual: 0,
    knowledgeDiscover: 0,
    knowledgeDocs: 0,
    knowledgeConfig: 0,
    kinds: [],
  };
  const structural = countingStructural(
    createCodegraphProvider({
      allowLazyIndex: options.indexed,
      syncTimeoutMs: 20_000,
      statusTimeoutMs: 5_000,
      queryTimeoutMs: 10_000,
    }),
    log,
  );
  const textual = countingTextual(createRipgrepProvider(), log);
  const knowledge = countingKnowledge(createKnowledgeProvider(), log);

  return {
    async measure(query: string, content: ExploreContent | undefined, callId: string): Promise<MeasuredCall> {
      const controller = new AbortController();
      const ctx: RequestContext = {
        workspace,
        sessionId: "non-code-benchmark",
        branchId: "main",
        callId,
        role: "default",
        modelProfile: "universal",
        authorizedScope: {
          readRoots: [workspace.root],
          allowedTools: [],
          policyVersion: "explore:non-code-benchmark",
        },
        deadlineMs: 30_000,
        signal: controller.signal,
      };
      log.structural = 0;
      log.textual = 0;
      log.knowledgeDiscover = 0;
      log.knowledgeDocs = 0;
      log.knowledgeConfig = 0;
      log.kinds = [];
      const started = performance.now();
      const result = await retrieveExploration(
        { query, ...(content === undefined ? {} : { content }), ctx },
        {
          structural,
          textual,
          knowledge,
          lazyIndex: options.indexed,
          lazyIndexMs: 20_000,
        },
      );
      const latencyMs = performance.now() - started;
      return {
        result,
        items: measuredItems(result, root),
        calls: callsOf(log),
        latencyMs,
        renderedBytes: Buffer.byteLength(formatExploreResult(result), "utf8"),
      };
    },
    async close(): Promise<void> {
      await structural.close();
      await textual.close();
      await knowledge.close();
    },
  };
}
