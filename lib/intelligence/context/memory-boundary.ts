/**
 * Memory boundary injection seam (Context Engine evolution slice 6, plan §12 Q2).
 *
 * This package ships no memory client and no persistent memory store. The seam consumes a client
 * only when the host injects one at registration; with none injected every read is honestly
 * `unavailable`. Reads are advisory (the underlying Engram adapter labels them `advisory: true` /
 * `isCodeTruth: false` and redacts secret-like content), and writes stay off unconditionally —
 * even a caller asking for `allowWrites` cannot turn them on through this boundary.
 */

import {
  createEngramKnowledgeProvider,
  redactSecrets,
  type EngramCapabilities,
  type EngramKnowledgeClient,
  type EngramKnowledgeItem,
  type EngramKnowledgeProvider,
} from "./engram.ts";

export type MemoryBoundaryClient = EngramKnowledgeClient;

export type MemoryGatherStatus = "off" | "applied" | "omitted" | "unavailable" | "timeout" | "cancelled";

export interface MemoryGatherOutcome {
  readonly status: MemoryGatherStatus;
  /** Bounded advisory text when `status` is "applied"; absent otherwise (never fabricated). */
  readonly text?: string;
  readonly items: readonly EngramKnowledgeItem[];
  readonly detail?: string;
}

export interface MemoryGatherInput {
  readonly query?: string;
  readonly project?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

export interface MemoryBoundaryOptions {
  /** Slice 6 gate (`features.memoryContext`); off means the client is never consulted. */
  readonly enabled: boolean;
  readonly defaultProject?: string;
  readonly timeoutMs?: number;
  /** Ignored by design: the boundary forces writes off. Accepted so a stray ask is visibly refused. */
  readonly allowWrites?: boolean;
}

export interface MemoryBoundary {
  readonly enabled: boolean;
  readonly clientInjected: boolean;
  readonly capabilities: EngramCapabilities;
  /** The read-only provider over the injected client (writes refuse as `unsupported`). */
  readonly provider: EngramKnowledgeProvider;
  gather(input?: MemoryGatherInput): Promise<MemoryGatherOutcome>;
}

export const MEMORY_ADVISORY_HEADER = "Memory (advisory, unverified; never code truth)";
const DEFAULT_MAX_BYTES = 4096;
const MIN_MAX_BYTES = 128;

/** Render adhesive advisory items as one bounded block; content is (re-)redacted at this edge too. */
export function renderAdvisoryMemory(
  items: readonly EngramKnowledgeItem[],
  maxBytes: number = DEFAULT_MAX_BYTES,
): string {
  const cap = Math.max(MIN_MAX_BYTES, Math.floor(maxBytes) || DEFAULT_MAX_BYTES);
  const encoder = new TextEncoder();
  const lines = [MEMORY_ADVISORY_HEADER];
  let used = encoder.encode(lines[0]!).length;
  for (const item of items) {
    const body = redactSecrets(item.content).text.trim();
    if (body === "") continue;
    const rawTitle = item.title !== undefined && item.title.trim() !== "" ? item.title.trim() : item.id;
    const title = redactSecrets(rawTitle).text.trim() || item.id;
    const block = `## ${title}\n${body}`;
    const blockBytes = encoder.encode(block).length + 1;
    if (used + blockBytes > cap) break;
    lines.push(block);
    used += blockBytes;
  }
  return lines.join("\n");
}

export function createMemoryBoundary(
  client: MemoryBoundaryClient | null | undefined,
  options: MemoryBoundaryOptions,
): MemoryBoundary {
  const enabled = options.enabled === true;
  const provider = createEngramKnowledgeProvider(client ?? null, {
    // Writes stay off at this boundary regardless of any caller ask (slice 6).
    allowWrites: false,
    ...(options.defaultProject === undefined ? {} : { defaultProject: options.defaultProject }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  const capabilities = provider.capabilities();

  async function gather(input: MemoryGatherInput = {}): Promise<MemoryGatherOutcome> {
    if (!enabled) {
      return { status: "off", items: [], detail: "memoryContext gate is off" };
    }
    if (client == null) {
      return { status: "unavailable", items: [], detail: "no host-supplied memory client" };
    }
    const timeoutMs = input.timeoutMs;
    const outcome = input.query !== undefined && input.query.trim() !== ""
      ? await provider.getContext({
          query: input.query,
          ...(input.project === undefined ? {} : { project: input.project }),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        })
      : await provider.getContext({
          ...(input.project === undefined ? {} : { project: input.project }),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        });
    switch (outcome.status) {
      case "available":
      case "partial": {
        // Redact title AND body at this boundary, and drop whitespace-only
        // items honestly: a client returning only blank output is omitted,
        // never an applied advisory block.
        const meaningful = outcome.items
          .map((item) => ({
            ...item,
            ...(item.title === undefined ? {} : { title: redactSecrets(item.title).text }),
            content: redactSecrets(item.content).text,
          }))
          .filter((item) => item.content.trim() !== "");
        if (meaningful.length === 0) return { status: "omitted", items: [] };
        return {
          status: "applied",
          text: renderAdvisoryMemory(meaningful, input.maxBytes),
          items: meaningful,
          ...(outcome.unresolved.length === 0 ? {} : { detail: outcome.unresolved.join("; ") }),
        };
      }
      case "empty":
        return { status: "omitted", items: [] };
      case "timeout":
        return { status: "timeout", items: [], detail: outcome.detail };
      case "cancelled":
        return { status: "cancelled", items: [], detail: outcome.detail };
      case "unavailable":
        return { status: "unavailable", items: [], detail: outcome.detail };
    }
  }

  return { enabled, clientInjected: client != null, capabilities, provider, gather };
}
