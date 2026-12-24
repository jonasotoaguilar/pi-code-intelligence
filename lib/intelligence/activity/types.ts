/**
 * Repository Activity (ADR-0019, T5): shared types for the local commit
 * index, the optional structured issue/PR adapter seam, and the unified
 * search/get service behind the experimental `activity_*` tools.
 *
 * Local-first and read-only: commits come from local git history through an
 * injected `CommandRunner`; structured items exist only when a host supplies
 * a structured adapter (over the CLI seam); nothing here requires network,
 * credentials, a new dependency, a new store, or a model. Outcomes name
 * their degradation honestly (low/shallow/no history, adapter unavailable,
 * pre-task cutoff filtering) instead of fabricating or guessing.
 */

export type ActivityItemType = "commit" | "issue" | "pull-request";

export const ACTIVITY_ITEM_TYPES: readonly ActivityItemType[] = ["commit", "issue", "pull-request"];

/**
 * Lifecycle state as labelled by the source. An `open` proposal is never an
 * approved decision; a commit's state is simply `committed`.
 */
export type ActivityState = "open" | "closed" | "merged" | "committed" | "draft" | "unknown";

export const ACTIVITY_STATES: readonly ActivityState[] = ["open", "closed", "merged", "committed", "draft", "unknown"];

/** Where an item came from: verifiable local history, or a host adapter. */
export type ActivityProvenance = "local-history" | "host-adapter";

/**
 * How a link to another item is known. `explicit` means a reference stated in
 * a message, trailer, or task text; `inferred` means a computed similarity
 * signal such as co-change, which is never stated intent.
 */
export type ActivityLinkProvenance = "explicit" | "inferred" | "none";

export type ActivityFreshness = "fresh" | "aging" | "stale" | "unknown";

export interface ActivityItem {
  /** Recoverable handle accepted by `activity_get`, e.g. `commit:<sha>`, `issue:42`. */
  readonly ref: string;
  /** Source-scoped id: full sha for commits, number string for structured items. */
  readonly id: string;
  readonly type: ActivityItemType;
  readonly title: string;
  readonly summary: string;
  readonly paths: readonly string[];
  /** ISO timestamp when the source states one. */
  readonly timestamp?: string;
  readonly state: ActivityState;
  readonly provenance: ActivityProvenance;
  readonly linkProvenance: ActivityLinkProvenance;
  readonly freshness: ActivityFreshness;
  /** Lexical score, present only for query searches. */
  readonly score?: number;
  readonly changedSymbols?: readonly string[];
  /** References stated in the item's own text/trailers, e.g. `#42`. */
  readonly explicitRefs?: readonly string[];
  readonly author?: string;
}

export interface ActivityGroup {
  readonly type: ActivityItemType;
  readonly items: readonly ActivityItem[];
}

export interface ActivitySearchQuery {
  readonly query?: string;
  readonly types?: readonly ActivityItemType[];
  readonly state?: ActivityState;
  /** Repo-relative path prefixes an item must touch. */
  readonly include?: readonly string[];
  /** Repo-relative path prefixes an item must not touch. */
  readonly exclude?: readonly string[];
  readonly workdir?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface ActivitySearchSources {
  readonly commits: "ok" | "partial" | "unknown" | "unavailable" | "skipped";
  readonly structured: "ok" | "partial" | "unavailable" | "skipped";
}

export type ActivitySearchOutcome =
  | {
      readonly status: "ok" | "partial";
      readonly items: readonly ActivityItem[];
      readonly groups: readonly ActivityGroup[];
      readonly total: number;
      readonly offset: number;
      readonly limit: number;
      readonly nextOffset?: number;
      readonly limits: readonly string[];
      readonly sources: ActivitySearchSources;
    }
  | {
      readonly status: "unknown" | "unavailable" | "invalid" | "denied" | "cutoff-violation";
      readonly detail: string;
      readonly limits: readonly string[];
      readonly sources?: ActivitySearchSources;
    };

export type ActivityView = "summary" | "patch" | "compare" | "worktree";

export const ACTIVITY_VIEWS: readonly ActivityView[] = ["summary", "patch", "compare", "worktree"];

export interface ActivityTrailer {
  readonly key: string;
  readonly value: string;
}

export interface ActivityFileEntry {
  readonly path: string;
  readonly status?: string;
  readonly previousPath?: string;
}

export interface ActivityCoChange {
  /** A path that frequently changes together with this item's paths. Inferred. */
  readonly path: string;
  readonly count: number;
}

export interface ActivitySummary {
  readonly title: string;
  readonly body?: string;
  readonly trailers: readonly ActivityTrailer[];
  readonly paths: readonly string[];
  readonly changedSymbols: readonly string[];
  readonly explicitRefs: readonly string[];
  /** Inferred co-change signal only; never a dependency or stated intent. */
  readonly coChange: readonly ActivityCoChange[];
}

export type ActivityGetOutcome =
  | {
      readonly status: "ok" | "partial";
      readonly ref: string;
      readonly view: ActivityView;
      readonly item?: ActivityItem;
      readonly summary?: ActivitySummary;
      readonly patch?: string;
      readonly files?: readonly ActivityFileEntry[];
      readonly truncated?: boolean;
      readonly limits: readonly string[];
    }
  | {
      readonly status: "invalid" | "not-found" | "unavailable" | "denied" | "cutoff-violation";
      readonly ref: string;
      readonly view: ActivityView;
      readonly detail: string;
      readonly limits: readonly string[];
    };

/**
 * Pre-task cutoff: items created or updated after this instant are
 * contamination for a task based at the cutoff and must never surface.
 */
export interface ActivityCutoff {
  /** ISO instant; items strictly after it are excluded/refused. */
  readonly before: string;
  readonly label?: string;
}

export function freshnessFor(timestampIso: string | undefined, nowMs: number): ActivityFreshness {
  if (timestampIso === undefined) return "unknown";
  const at = Date.parse(timestampIso);
  if (!Number.isFinite(at)) return "unknown";
  const ageDays = (nowMs - at) / 86_400_000;
  if (ageDays < 0) return "fresh";
  if (ageDays < 30) return "fresh";
  if (ageDays < 180) return "aging";
  return "stale";
}
