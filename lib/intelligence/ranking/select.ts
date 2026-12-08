import type { ExploreGroupName } from "../../../contracts/tools.ts";
import { bareSymbolName, type Candidate } from "../retrieval/candidates.ts";

/**
 * Evidence grouping and selection (TECHNICAL_SPEC §3).
 *
 * Production definitions of the queried symbol keep reserved primary slots; a test match is a
 * candidate, never coverage and never a primary implementation; overlapping ranges in one file
 * collapse to the better-ranked candidate; the output order is stable for the same input.
 */

export type PathClass = "test" | "contract" | "config" | "production";

const TEST_PATH =
  /(?:^|\/)(?:__tests__|tests?|specs?)\/|\.(?:test|spec)\.[^./]+$|(?:^|\/)test_[^/]+$/i;
const CONTRACT_PATH = /(?:^|\/)contracts\/|\.d\.ts$|(?:^|\/)(?:types|contract|interfaces)\.ts$/i;
const CONFIG_PATH = /(?:^|\/)(?:config|configs|settings)\/|[./](?:json|ya?ml|toml|ini|cfg|conf)$/i;

export function classifyPath(relativePath: string): PathClass {
  if (TEST_PATH.test(relativePath)) {
    return "test";
  }
  if (CONTRACT_PATH.test(relativePath)) {
    return "contract";
  }
  if (CONFIG_PATH.test(relativePath)) {
    return "config";
  }
  return "production";
}

export interface SelectOptions {
  /** Query terms whose exact match may hold a primary slot. */
  readonly terms?: readonly string[];
  readonly primarySlots?: number;
  readonly perGroupLimit?: number;
}

export interface GroupedCandidate {
  readonly group: ExploreGroupName;
  readonly label: string;
  readonly items: Candidate[];
}

export interface GroupedSelection {
  readonly groups: GroupedCandidate[];
  /** Ids that did not fit the per-group limit. */
  readonly dropped: string[];
}

const GROUP_ORDER: readonly ExploreGroupName[] = ["primary", "contract", "caller", "dependency", "test", "reference"];

const GROUP_LABELS: Readonly<Record<ExploreGroupName, string>> = {
  primary: "Primary implementation",
  contract: "Contract",
  caller: "Caller",
  dependency: "Dependency",
  test: "Test candidate",
  reference: "Reference",
};

const DECLARATION_KINDS: ReadonlySet<string> = new Set(["interface", "type", "enum", "trait"]);

const DEFAULT_PRIMARY_SLOTS = 3;
const DEFAULT_PER_GROUP_LIMIT = 8;

function overlaps(left: Candidate, right: Candidate): boolean {
  return left.startLine <= right.endLine && left.endLine >= right.startLine;
}

/** Drops a candidate whose file and range are already covered by an earlier, better-ranked one. */
export function dedupeCandidates(candidates: readonly Candidate[]): Candidate[] {
  const kept: Candidate[] = [];
  for (const candidate of candidates) {
    const duplicate = kept.some(
      (existing) => existing.relativePath === candidate.relativePath && overlaps(existing, candidate),
    );
    if (!duplicate) {
      kept.push(candidate);
    }
  }
  return kept;
}

function matchesTerm(candidate: Candidate, terms: ReadonlySet<string>): boolean {
  const name = bareSymbolName(candidate.symbol) ?? candidate.symbol;
  if (name === undefined) {
    return false;
  }
  if (terms.size === 0) {
    return true;
  }
  const lowered = name.toLowerCase();
  if (terms.has(lowered)) {
    return true;
  }
  // A question about "session refresh" should still reserve the `refreshSession` definition.
  return [...terms].some((term) => term.length >= 4 && lowered.includes(term));
}

function groupOf(candidate: Candidate, primaryIds: ReadonlySet<string>): ExploreGroupName {
  if (primaryIds.has(candidate.id)) {
    return "primary";
  }
  const pathClass = classifyPath(candidate.relativePath);
  if (pathClass === "test") {
    return "test";
  }
  if (candidate.kind === "relation") {
    return candidate.direction === "callees" ? "dependency" : "caller";
  }
  // An interface or type is a contract, not an implementation.
  if (pathClass === "contract" || DECLARATION_KINDS.has(candidate.symbolKind ?? "")) {
    return "contract";
  }
  return "reference";
}

/**
 * Groups already-ordered candidates. `ordered` is the fused order, so the first production
 * definition that matches the query gets the first primary slot.
 */
export function selectGroups(ordered: readonly Candidate[], options: SelectOptions = {}): GroupedSelection {
  const terms = new Set((options.terms ?? []).map((term) => term.toLowerCase()));
  const primarySlots = options.primarySlots ?? DEFAULT_PRIMARY_SLOTS;
  const perGroupLimit = options.perGroupLimit ?? DEFAULT_PER_GROUP_LIMIT;

  const primaryIds = new Set<string>();
  for (const candidate of ordered) {
    if (primaryIds.size >= primarySlots) {
      break;
    }
    if (candidate.kind !== "symbol" && candidate.kind !== "source") {
      continue;
    }
    if (DECLARATION_KINDS.has(candidate.symbolKind ?? "")) {
      continue;
    }
    if (classifyPath(candidate.relativePath) !== "production") {
      continue;
    }
    if (!matchesTerm(candidate, terms)) {
      continue;
    }
    primaryIds.add(candidate.id);
  }

  const buckets = new Map<ExploreGroupName, Candidate[]>();
  for (const candidate of ordered) {
    const group = groupOf(candidate, primaryIds);
    const bucket = buckets.get(group) ?? [];
    bucket.push(candidate);
    buckets.set(group, bucket);
  }

  const dropped: string[] = [];
  const groups: GroupedCandidate[] = [];
  for (const group of GROUP_ORDER) {
    const bucket = buckets.get(group);
    if (bucket === undefined || bucket.length === 0) {
      continue;
    }
    const sorted = [...bucket].sort(
      (left, right) =>
        left.depth - right.depth ||
        (left.order ?? left.rank) - (right.order ?? right.rank) ||
        left.relativePath.localeCompare(right.relativePath) ||
        left.startLine - right.startLine,
    );
    const items = sorted.slice(0, perGroupLimit);
    for (const overflow of sorted.slice(perGroupLimit)) {
      dropped.push(overflow.id);
    }
    groups.push({ group, label: GROUP_LABELS[group], items });
  }
  return { groups, dropped };
}
