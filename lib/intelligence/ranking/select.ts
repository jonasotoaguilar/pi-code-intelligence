import type { ExploreGroupName } from "../../../contracts/tools.ts";
import { bareSymbolName, type Candidate } from "../retrieval/candidates.ts";
import type { KnowledgeKind } from "../retrieval/routing.ts";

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
  /** Lead with text evidence and fill with structural evidence after it (literal/path intent). */
  readonly textFirst?: boolean;
  /**
   * The selected knowledge kinds lead the answer, because the call asked for them: an explicit
   * kind request reserves its items first. Without it they follow the code evidence and use the
   * reserved slots the shaping step keeps for them.
   */
  readonly knowledgeFirst?: boolean;
  /**
   * A query explicitly asking for tests keeps Primary implementation first and puts Test candidate
   * items next, ahead of other context that the item/token budget could otherwise use. It changes
   * order only; test candidates remain static matches, never proof of coverage.
   */
  readonly testsFirst?: boolean;
  /**
   * The evidence groups a multi-intent query explicitly requested, in request order. When
   * present they lead after primary definitions (deduped), ahead of the existing order, so a
   * requested group is never ranked behind unrequested context. Absent, `testsFirst` and the
   * shipped order rule exactly as before.
   */
  readonly priorityGroups?: readonly ExploreGroupName[];
  /**
   * Knowledge unit ids that add nothing new. They stay available but are ranked after the units of
   * their own kind that do carry something new, so a restatement never takes a reserved slot first.
   */
  readonly redundant?: ReadonlySet<string>;
}

export interface GroupedCandidate {
  readonly group: ExploreGroupName;
  readonly label: string;
  /** Set when this bucket is a knowledge pool: the content kind its items were extracted as. */
  readonly knowledge?: KnowledgeKind;
  readonly items: Candidate[];
}

export interface GroupedSelection {
  readonly groups: GroupedCandidate[];
  /** Ids that did not fit the per-group limit. */
  readonly dropped: string[];
}

const GROUP_ORDER: readonly ExploreGroupName[] = ["primary", "contract", "caller", "dependency", "test", "reference"];

/** A literal or path query answers with text first, then the structural context around it. */
const LEADING_TEXT_ORDER: readonly ExploreGroupName[] = [
  "reference",
  "primary",
  "contract",
  "caller",
  "dependency",
  "test",
];

/** For an explicit tests request: primary definitions first, then tests, then other context. */
const TESTS_FIRST_ORDER: readonly ExploreGroupName[] = [
  "primary",
  "test",
  "contract",
  "caller",
  "dependency",
  "reference",
];

const GROUP_LABELS: Readonly<Record<ExploreGroupName, string>> = {
  primary: "Primary implementation",
  contract: "Contract",
  caller: "Caller",
  dependency: "Dependency",
  test: "Test candidate",
  reference: "Reference",
};

/** TOOL_CONTRACTS §2: a non-code group label states the kind it carries. */
const KNOWLEDGE_LABELS: Readonly<Record<KnowledgeKind, string>> = {
  docs: "Documented constraint",
  config: "Configuration",
};

const KNOWLEDGE_ORDER: readonly KnowledgeKind[] = ["docs", "config"];

/** The knowledge pool a candidate belongs to; code candidates have none. */
function knowledgeKindOf(candidate: Candidate): KnowledgeKind | undefined {
  return candidate.contentKind === "docs" || candidate.contentKind === "config"
    ? candidate.contentKind
    : undefined;
}

const DECLARATION_KINDS: ReadonlySet<string> = new Set(["interface", "type", "enum", "trait"]);
/** Graph nodes that locate a file or an import: evidence of a reference, not a definition. */
const REFERENCE_KINDS: ReadonlySet<string> = new Set(["import", "file"]);
/**
 * Node kinds that define a name as a code entity. A member (`property`, `field`, `parameter`)
 * declares data, not the entity the name refers to, so it is not authoritative on its own.
 */
const DEFINITION_KINDS: ReadonlySet<string> = new Set([
  "function",
  "method",
  "constructor",
  "class",
  "interface",
  "type",
  "enum",
  "trait",
  "struct",
  "record",
  "constant",
  "variable",
  "module",
  "namespace",
]);

const DEFAULT_PRIMARY_SLOTS = 3;
const DEFAULT_PER_GROUP_LIMIT = 8;

function overlaps(left: Candidate, right: Candidate): boolean {
  return left.startLine <= right.endLine && left.endLine >= right.startLine;
}

/**
 * Drops a candidate whose file and range are already covered by an earlier, better-ranked one.
 * A relation edge is exempt: its range is the call site, and dropping it because a definition or
 * file node happens to span the same lines would hide a real caller. Both facts stay visible.
 */
export function dedupeCandidates(candidates: readonly Candidate[]): Candidate[] {
  const kept: Candidate[] = [];
  for (const candidate of candidates) {
    const overlapping = kept.find(
      (existing) => existing.relativePath === candidate.relativePath && overlaps(existing, candidate),
    );
    if (overlapping === undefined) {
      kept.push(candidate);
      continue;
    }
    if (candidate.kind === "relation") {
      if (overlapping.kind === "symbol" || overlapping.kind === "source") {
        // A definition and a call edge at the same range are different facts: keep both.
        kept.push(candidate);
      } else if (overlapping.kind === "text-match") {
        // The edge carries more meaning than the bare text hit it overlaps.
        kept[kept.indexOf(overlapping)] = candidate;
      }
      continue;
    }
    if (overlapping.kind === "relation" && (candidate.kind === "symbol" || candidate.kind === "source")) {
      kept.push(candidate);
      continue;
    }
    if (overlapping.kind === "text-match" && candidate.contentKind !== undefined) {
      // A knowledge unit states its content kind and extraction provenance; the bare text hit it
      // overlaps does not, so the same range is answered once, by the evidence that can be labelled.
      kept[kept.indexOf(overlapping)] = candidate;
      continue;
    }
    // Otherwise the earlier, better-ranked candidate wins, as before.
  }
  return kept;
}

/**
 * How well a definition name answers a queried term: `0` case-sensitive exact, `1` exact when
 * case is ignored, `2` a name that merely contains the term. Exact matches always outrank a
 * containing name, so a deprecated twin or a wrapper never takes a reserved primary slot.
 */
function matchQuality(candidate: Candidate, terms: ReadonlySet<string>): number | undefined {
  const symbol = candidate.symbol;
  if (symbol === undefined) {
    return undefined;
  }
  if (terms.size === 0) {
    return 2;
  }
  const bare = bareSymbolName(symbol) ?? symbol;
  const exact = [symbol, bare];
  if (exact.some((name) => terms.has(name))) {
    return 0;
  }
  const lowered = exact.map((name) => name.toLowerCase());
  if (lowered.some((name) => terms.has(name))) {
    return 1;
  }
  // A question about "session refresh" should still reserve the `refreshSession` definition.
  if (lowered.some((name) => [...terms].some((term) => term.length >= 4 && name.includes(term)))) {
    return 2;
  }
  return undefined;
}

function canBePrimary(candidate: Candidate): boolean {
  if (candidate.kind !== "symbol" && candidate.kind !== "source") {
    return false;
  }
  if (DECLARATION_KINDS.has(candidate.symbolKind ?? "")) {
    return false;
  }
  if (REFERENCE_KINDS.has(candidate.symbolKind ?? "")) {
    return false;
  }
  return classifyPath(candidate.relativePath) === "production";
}

function groupOf(candidate: Candidate, primaryIds: ReadonlySet<string>): ExploreGroupName {
  if (primaryIds.has(candidate.id)) {
    return "primary";
  }
  const pathClass = classifyPath(candidate.relativePath);
  if (pathClass === "test") {
    return "test";
  }
  if (REFERENCE_KINDS.has(candidate.symbolKind ?? "")) {
    return "reference";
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
 * True when the graph already defined one of the queried terms as a code entity. A name can also
 * occur as configuration, a member, a string or a path the graph does not model, so an exact
 * member declaration is not a definition of every site the token occurs at.
 */
export function definesQueriedTerm(candidates: readonly Candidate[], terms: readonly string[]): boolean {
  if (terms.length === 0) {
    return false;
  }
  const termSet = new Set<string>();
  for (const term of terms) {
    termSet.add(term);
    termSet.add(term.toLowerCase());
  }
  return candidates.some((candidate) => {
    if (candidate.kind !== "symbol") {
      return false;
    }
    if (!DEFINITION_KINDS.has(candidate.symbolKind ?? "")) {
      return false;
    }
    const quality = matchQuality(candidate, termSet);
    return quality !== undefined && quality <= 1;
  });
}

/**
 * The symbol names the code evidence already answers as primary evidence, keyed by the lowercased
 * bare name. A non-code unit that repeats one of these names adds no new evidence, so the ranker
 * keeps that kind's reserved slots for a unit that does.
 */
export function primaryEvidenceNames(candidates: readonly Candidate[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const candidate of candidates) {
    if (candidate.contentKind !== undefined || !canBePrimary(candidate)) {
      continue;
    }
    const symbol = candidate.symbol;
    if (symbol === undefined) {
      continue;
    }
    const bare = bareSymbolName(symbol) ?? symbol;
    const lowered = bare.toLowerCase();
    if (!names.has(lowered)) {
      names.set(lowered, bare);
    }
  }
  return names;
}

/**
 * Groups already-ordered candidates. `ordered` is the fused order, so the first production
 * definition that matches the query gets the first primary slot.
 */
export function selectGroups(ordered: readonly Candidate[], options: SelectOptions = {}): GroupedSelection {
  const termSet = new Set<string>();
  for (const term of options.terms ?? []) {
    termSet.add(term);
    termSet.add(term.toLowerCase());
  }
  const primarySlots = options.primarySlots ?? DEFAULT_PRIMARY_SLOTS;
  const perGroupLimit = options.perGroupLimit ?? DEFAULT_PER_GROUP_LIMIT;

  const eligible = ordered.filter(canBePrimary);
  let bestQuality: number | undefined;
  for (const candidate of eligible) {
    const quality = matchQuality(candidate, termSet);
    if (quality === undefined) {
      continue;
    }
    if (bestQuality === undefined || quality < bestQuality) {
      bestQuality = quality;
    }
  }
  const primaryIds = new Set<string>();
  if (bestQuality !== undefined) {
    for (const candidate of eligible) {
      if (primaryIds.size >= primarySlots) {
        break;
      }
      if (matchQuality(candidate, termSet) === bestQuality) {
        primaryIds.add(candidate.id);
      }
    }
  }
  const primaryLabel = bestQuality === undefined || bestQuality <= 1 ? GROUP_LABELS.primary : `${GROUP_LABELS.primary} (inexact match)`;

  const buckets = new Map<ExploreGroupName, Candidate[]>();
  const knowledge = new Map<KnowledgeKind, Candidate[]>();
  for (const candidate of ordered) {
    const group = groupOf(candidate, primaryIds);
    // Non-code evidence keeps its own pool whatever its path looks like, so its group label can
    // state the kind it carries instead of a code path classification.
    const kind = knowledgeKindOf(candidate);
    if (kind !== undefined) {
      const bucket = knowledge.get(kind) ?? [];
      bucket.push(candidate);
      knowledge.set(kind, bucket);
      continue;
    }
    const bucket = buckets.get(group) ?? [];
    bucket.push(candidate);
    buckets.set(group, bucket);
  }

  const dropped: string[] = [];
  const groups: GroupedCandidate[] = [];
  const redundant = options.redundant ?? new Set<string>();
  const push = (group: ExploreGroupName, label: string, bucket: readonly Candidate[], kind?: KnowledgeKind): void => {
    if (bucket.length === 0) {
      return;
    }
    const sorted = [...bucket].sort(
      (left, right) =>
        left.depth - right.depth ||
        (left.order ?? left.rank) - (right.order ?? right.rank) ||
        left.relativePath.localeCompare(right.relativePath) ||
        left.startLine - right.startLine ||
        left.id.localeCompare(right.id),
    );
    // Inside one knowledge kind the units that add something new come first: a restatement of code
    // evidence that is already in the answer is a novelty signal, so it never displaces the unit
    // that carries the documented constraint the query was looking for.
    const ordered =
      kind === undefined || redundant.size === 0
        ? sorted
        : [
            ...sorted.filter((candidate) => !redundant.has(candidate.id)),
            ...sorted.filter((candidate) => redundant.has(candidate.id)),
          ];
    const items = ordered.slice(0, perGroupLimit);
    for (const overflow of ordered.slice(perGroupLimit)) {
      dropped.push(overflow.id);
    }
    groups.push({ group, label, ...(kind === undefined ? {} : { knowledge: kind }), items });
  };
  const pushKnowledge = (): void => {
    for (const kind of KNOWLEDGE_ORDER) {
      push("reference", KNOWLEDGE_LABELS[kind], knowledge.get(kind) ?? [], kind);
    }
  };
  const baseOrder =
    options.textFirst === true
      ? LEADING_TEXT_ORDER
      : options.testsFirst === true
        ? TESTS_FIRST_ORDER
        : GROUP_ORDER;
  const order =
    options.priorityGroups !== undefined && options.priorityGroups.length > 0
      ? [...new Set<ExploreGroupName>(["primary", ...options.priorityGroups, ...baseOrder])]
      : baseOrder;
  for (const group of order) {
    if (group === "reference") {
      if (options.knowledgeFirst !== true) {
        push(group, GROUP_LABELS[group], buckets.get(group) ?? []);
        pushKnowledge();
      } else {
        pushKnowledge();
        push(group, GROUP_LABELS[group], buckets.get(group) ?? []);
      }
      continue;
    }
    push(group, group === "primary" ? primaryLabel : GROUP_LABELS[group], buckets.get(group) ?? []);
  }
  return { groups, dropped };
}
