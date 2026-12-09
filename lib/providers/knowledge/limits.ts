/**
 * Bounded knowledge-provider limits.
 *
 * Every bound is explicit so a cut is reported with the limit that caused it; a caller may
 * tighten them through `createKnowledgeProvider`, and an extraction request may tighten its own
 * line and byte bound.
 */

export interface KnowledgeLimits {
  /** Candidate locations one discovery call may return. */
  readonly maxCandidates: number;
  /** Directory entries one discovery call may inspect. */
  readonly maxScanEntries: number;
  /** Directory depth below a read root. */
  readonly maxDepth: number;
  /** A larger file is skipped by discovery and reported as unresolved. */
  readonly maxFileBytes: number;
  /** Prefix read for content classification and term matching. */
  readonly maxProbeBytes: number;
  /** Lines one extracted unit may cover unless the request asks for less. */
  readonly maxLines: number;
  /** UTF-8 bytes one extracted unit may carry unless the request asks for less. */
  readonly maxBytes: number;
}

const DEFAULT_KNOWLEDGE_LIMITS: KnowledgeLimits = Object.freeze({
  maxCandidates: 200,
  maxScanEntries: 5_000,
  maxDepth: 24,
  maxFileBytes: 1_048_576,
  maxProbeBytes: 4_096,
  maxLines: 2_000,
  maxBytes: 262_144,
});

export function withKnowledgeLimits(overrides: Partial<KnowledgeLimits> = {}): KnowledgeLimits {
  return { ...DEFAULT_KNOWLEDGE_LIMITS, ...overrides };
}
