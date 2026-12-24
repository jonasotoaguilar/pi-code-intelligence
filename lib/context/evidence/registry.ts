/**
 * Session-scoped evidence registry (ADR-0016 B/D): one keyed, bounded view over the
 * evidence this session has already delivered, extending the keys the existing stores
 * use — workspace/session/branch/worktree/revision/path/range/content hash — instead of
 * opening a parallel persistent store. It dies with the session: the composition calls
 * `clearAll()` on compaction, session start/shutdown, and branch navigation
 * (`session_tree`), exactly as it does for delivered blocks and read snapshots.
 *
 * The registry records claims, not proof of retention: `observedInTranscript` is the
 * bounded ADR-0010 claim that a delivery was provable in a request transcript, never
 * "the model saw and retained it", and visibility is never an omission authority — the
 * only reuse this module licences is a complete, byte-current (content-hash-equal),
 * transcript-observed range in a stable freshness class. `unknown` is first-class and
 * is never upgraded; shell/dynamic output is never durable evidence. Pure in-memory
 * logic: no clock, no I/O, no LLM.
 *
 * `contentHash` is the hash of exactly the delivered lines (`fingerprintDeliveredLines`),
 * the same value the delivered-block registry records, so a search-delivered block and a
 * read-delivered range key identically across tools. Re-verification is always against
 * the file's current lines at query/use time.
 */

import { resolve as resolvePath } from "node:path";

/** Maximum entries retained; the oldest is evicted FIFO beyond this. */
export const EVIDENCE_MAX_ENTRIES = 512;

/** How a delivered range may be reused, per the ADR-0016 freshness table. */
export type EvidenceFreshnessClass =
  | "verified-range"
  | "partial-cropped"
  | "textual-locator"
  | "recall"
  | "shell-dynamic"
  | "handoff"
  | "unknown";

/** The classes whose complete, hash-current, observed ranges may be reused as fact. */
const REUSABLE_CLASSES: ReadonlySet<EvidenceFreshnessClass> = new Set(["verified-range", "handoff"]);

/** One delivered range and the keys that scope it to a workspace/session/branch. */
export interface EvidenceRecordInput {
  readonly workspace: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly contentHash: string;
  /** The tool that delivered the range (`read`, `search`, …); `bash` is never reusable. */
  readonly sourceTool: string;
  /** The symbol name a delivered block carried, when the delivering tool named one. */
  readonly symbol?: string;
  /** True only when the whole `[startLine, endLine]` range was delivered uncropped. */
  readonly complete: boolean;
  readonly freshnessClass: EvidenceFreshnessClass;
  readonly sessionId?: string;
  readonly branchId?: string;
  readonly worktree?: string;
  readonly revision?: string;
  /** The bounded ADR-0010 claim; absent/false means reuse is not licensed. */
  readonly observedInTranscript?: boolean;
}

/** A recorded range, as returned by a query (a copy; mutating it changes nothing). */
export interface EvidenceRecord extends EvidenceRecordInput {}


export interface EvidenceQuery {
  readonly workspace: string;
  readonly path: string;
  readonly sessionId?: string;
  readonly branchId?: string;
  readonly worktree?: string;
  readonly revision?: string;
  /** When given, only entries wholly covering this range qualify. */
  readonly range?: { readonly startLine: number; readonly endLine: number };
  /** The hash of the bytes as they are now; only exact matches qualify. */
  readonly currentHash: string;
}

export interface EvidenceMetrics {
  readonly recorded: number;
  readonly hits: number;
  readonly misses: number;
  /** Scope/path matches excluded for staleness, incompleteness or a non-stable class. */
  readonly rejected: number;
}

export interface EvidenceRegistry {
  record(input: EvidenceRecordInput): void;
  /** Complete, hash-current, transcript-observed, scope-matching reusable entries. */
  query(query: EvidenceQuery): readonly EvidenceRecord[];
  /**
   * Scope/path-matching entries, unverified: the caller re-hashes the current bytes per
   * range and applies {@link classifySufficiency} before trusting any of them (the read
   * tool's elision path, where each candidate range hashes differently).
   */
  candidates(input: {
    readonly workspace: string;
    readonly path: string;
    readonly sessionId?: string;
    readonly branchId?: string;
    readonly worktree?: string;
    readonly revision?: string;
  }): readonly EvidenceRecord[];
  /** Drops one scope: every field given must match; no fields drops everything. */
  clear(scope?: { readonly workspace?: string; readonly sessionId?: string; readonly branchId?: string }): void;
  clearAll(): void;
  size(): number;
  metrics(): EvidenceMetrics;
}

/** Sufficiency buckets: reuse the delivered range, or retrieve selectively (ADR-0016 D). */
export type SufficiencyBucket = "reuse" | "retrieve-selectively";

export interface SufficiencyDecision {
  readonly bucket: SufficiencyBucket;
  readonly reusable: boolean;
  readonly freshnessClass: EvidenceFreshnessClass;
  readonly reason: string;
}

/**
 * The deterministic sufficiency rule over one entry and the bytes as they are now:
 * reuse only when the range is complete, byte-current, transcript-observed, from a
 * non-dynamic tool, and in a stable freshness class. Everything else — cropped,
 * locator-only, shell/dynamic, `unknown`, stale, unobserved — retrieves selectively
 * (the missing ranges, a delta, or a re-verification), never a silent omission.
 */
export function classifySufficiency(
  entry: EvidenceRecordInput,
  currentHash: string,
): SufficiencyDecision {
  const refuse = (reason: string): SufficiencyDecision => ({
    bucket: "retrieve-selectively",
    reusable: false,
    freshnessClass: entry.freshnessClass,
    reason,
  });
  if (entry.sourceTool === "bash" || entry.freshnessClass === "shell-dynamic") {
    return refuse("shell/dynamic output is never durable evidence; retrieve selectively");
  }
  if (entry.freshnessClass === "unknown") {
    return refuse("freshness is unknown and is never upgraded; retrieve selectively");
  }
  if (!entry.complete || entry.freshnessClass === "partial-cropped") {
    return refuse("a cropped/partial delivery covers only its shown sub-range; retrieve the missing ranges");
  }
  if (entry.freshnessClass === "textual-locator") {
    return refuse("a textual/lexical match is a locator only; re-verify before reuse as fact");
  }
  if (entry.freshnessClass === "recall") {
    return refuse("recall-restored output carries its original class, not a freshness proof of its own; re-verify");
  }
  if (!REUSABLE_CLASSES.has(entry.freshnessClass)) {
    return refuse(`freshness class ${entry.freshnessClass} is not a stable reuse class; retrieve selectively`);
  }
  if (entry.contentHash.length === 0 || entry.contentHash !== currentHash) {
    return refuse("stale evidence: the current bytes do not hash to the recorded content hash; retrieve selectively");
  }
  if (entry.observedInTranscript !== true) {
    return refuse("not observed in a request transcript; retrieve selectively");
  }
  return {
    bucket: "reuse",
    reusable: true,
    freshnessClass: entry.freshnessClass,
    reason: "complete, byte-current, transcript-observed evidence in a stable freshness class",
  };
}

/** Paths normalize the way the delivered registry normalizes them (`./a.ts` ≡ `a.ts`). */
function normalizePath(path: string): string {
  let normalized = path.replace(/\\/g, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

function keyOf(entry: EvidenceRecordInput): string {
  return [
    resolvePath(entry.workspace),
    entry.sessionId ?? "",
    entry.branchId ?? "",
    entry.worktree ?? "",
    entry.revision ?? "",
    normalizePath(entry.path),
    `${String(entry.startLine)}-${String(entry.endLine)}`,
    entry.sourceTool,
  ].join("\n");
}

export function createEvidenceRegistry(): EvidenceRegistry {
  const byKey = new Map<string, EvidenceRecord>();
  let recorded = 0;
  let hits = 0;
  let misses = 0;
  let rejected = 0;

  const scopeMatches = (entry: EvidenceRecord, query: EvidenceQuery): boolean =>
    resolvePath(entry.workspace) === resolvePath(query.workspace) &&
    normalizePath(entry.path) === normalizePath(query.path) &&
    (query.sessionId === undefined || entry.sessionId === query.sessionId) &&
    (query.branchId === undefined || entry.branchId === query.branchId) &&
    (query.worktree === undefined || entry.worktree === query.worktree) &&
    (query.revision === undefined || entry.revision === query.revision);

  return {
    record(input) {
      if (
        !(input.startLine >= 1 && input.endLine >= input.startLine) ||
        input.contentHash.length === 0 ||
        input.sourceTool.length === 0
      ) {
        return;
      }
      const key = keyOf(input);
      // Re-insert so a refreshed entry is newest for FIFO eviction.
      byKey.delete(key);
      byKey.set(key, { ...input, path: normalizePath(input.path) });
      recorded += 1;
      while (byKey.size > EVIDENCE_MAX_ENTRIES) {
        const oldest = byKey.keys().next().value;
        if (oldest === undefined) break;
        byKey.delete(oldest);
      }
    },

    query(query) {
      const found: EvidenceRecord[] = [];
      for (const entry of byKey.values()) {
        if (!scopeMatches(entry, query)) {
          continue;
        }
        if (
          query.range !== undefined &&
          !(entry.startLine <= query.range.startLine && entry.endLine >= query.range.endLine)
        ) {
          continue;
        }
        if (!classifySufficiency(entry, query.currentHash).reusable) {
          rejected += 1;
          continue;
        }
        found.push({ ...entry });
      }
      found.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
      if (found.length > 0) {
        hits += 1;
      } else {
        misses += 1;
      }
      return found;
    },

    candidates(input) {
      const found: EvidenceRecord[] = [];
      for (const entry of byKey.values()) {
        if (scopeMatches(entry, { ...input, currentHash: "" })) {
          found.push({ ...entry });
        }
      }
      found.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
      return found;
    },

    clear(scope) {
      if (scope === undefined) {
        byKey.clear();
        return;
      }
      for (const [key, entry] of [...byKey.entries()]) {
        if (scope.workspace !== undefined && resolvePath(entry.workspace) !== resolvePath(scope.workspace)) {
          continue;
        }
        if (scope.sessionId !== undefined && entry.sessionId !== scope.sessionId) {
          continue;
        }
        if (scope.branchId !== undefined && entry.branchId !== scope.branchId) {
          continue;
        }
        byKey.delete(key);
      }
    },

    clearAll() {
      byKey.clear();
    },

    size() {
      return byKey.size;
    },

    metrics() {
      return { recorded, hits, misses, rejected };
    },
  };
}
