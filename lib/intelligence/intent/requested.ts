/**
 * Requested-evidence detection for multi-intent queries (search-multi-intent T1, S1–S3).
 *
 * One query may explicitly ask for several evidence types about the same anchor
 * ("which tests and calls cover refreshSession?"). Each strict cue is detected
 * independently, so any subset of the five intents can be requested at once; the
 * single-intent routing precedence in `search` is unchanged and still decides the
 * headline mode. A broad caller cue (`calls`, `called`, …) only joins when a strict
 * intent is already present, so "what calls X?" stays a plain question and
 * "which tests cover X?" stays tests-only. Quoted, bare-identifier, literal and
 * path shapes name no intent at all: their established routes are untouched.
 */

import type { ExploreGroupName } from "../../../contracts/tools.ts";
import { resolveIntent, type ResolvedIntent } from "./resolve.ts";

/** The evidence types one query can explicitly request, in canonical order. */
export const EVIDENCE_INTENTS = ["tests", "callers", "impact", "flow", "related"] as const;
export type EvidenceIntent = (typeof EVIDENCE_INTENTS)[number];

/** The evidence group(s) each intent maps to; redundant caller-group intents merge. */
const INTENT_GROUPS: Readonly<Record<EvidenceIntent, readonly ExploreGroupName[]>> = {
  tests: ["test"],
  callers: ["caller"],
  impact: ["caller"],
  flow: ["dependency", "caller"],
  related: ["caller"],
};

/** The deduped evidence groups a set of requested intents needs, in first-mention order. */
export function evidenceGroupsForIntents(
  intents: readonly EvidenceIntent[],
): readonly ExploreGroupName[] {
  const groups: ExploreGroupName[] = [];
  for (const intent of intents) {
    for (const group of INTENT_GROUPS[intent]) {
      if (!groups.includes(group)) {
        groups.push(group);
      }
    }
  }
  return groups;
}

/**
 * An explicit tests request, distinct from a bare symbol named `tests` or `find spec`.
 * Moved here verbatim from `budgets.ts` so detection and the shipped tests-first
 * precedence read the one pattern; `asksForTests` re-exports this behaviour.
 */
export const TEST_DEMAND_PATTERN = new RegExp(
  [
    // Interrogatives may name one test (`which test covers X`); action verbs need the plural so
    // a symbol lookup like `find spec` is not reclassified as a tests request.
    String.raw`\b(?:which|what)\s+(?:(?:the|any|all|regression|existing|relevant)\s+)*(?:tests?|specs?)\b`,
    String.raw`\b(?:list|find|show|give)\s+(?:(?:the|any|all|regression|existing|relevant)\s+)*(?:tests|specs)\b`,
    String.raw`\bwhere\s+(?:are|is)\s+(?:(?:the|any|all)\s+)*(?:tests|specs)\b`,
    String.raw`\b(?:tests?|specs?|test\s+(?:cases?|files?|suites?))\s+(?:that|which|cover(?:ing|s)?|exercise(?:s)?|test(?:s)?|verify|verifies|check(?:s)?|for|of)\b`,
    String.raw`\b(?:test\s+coverage|covered\s+by\s+(?:tests?|specs?)|regression\s+tests?)\b`,
  ].join("|"),
  "i",
);

/** The shipped single-intent cues, preserved byte-for-byte from `search`'s routing. */
export const CALLERS_QUERY = /\b(who calls|who uses|who invokes|callers? of|list (?:the )?callers?|find (?:the )?callers?|all callers?)\b/i;
export const IMPACT_QUERY = /\b(what breaks|breaks if|impact(?:ed)?(?: of| by)?|affected by|what is affected|what's affected)\b/i;
export const RELATED_QUERY =
  /\b(related context|related (?:to|for)|context (?:of|for)|everything about|all about|full context|list (?:every|all)|complete set)\b/i;
export const FLOW_QUERY = /\b(flows?|flowing|reaches?|reach(?:es|ing)?|chains?|pipeline|execution through|trace(?:s)? through)\b/i;

/**
 * Explicit related-context phrases for multi-intent detection. The shipped `RELATED_QUERY`
 * also carries generic enumeration cues (`list every/all`) that route a single-intent query;
 * counting those here would add a spurious related intent to "list all callers of X".
 */
const RELATED_EXPLICIT_QUERY =
  /\b(related context|related (?:to|for)|context (?:of|for)|everything about|all about|full context|complete set)\b/i;

/** Flow-task words the intent resolver also recognises; used only to honour flow negation. */
const FLOW_TASK_WORDS =
  /\b(?:flows?|flowing|reaches?|reach(?:es|ing)?|chains?|pipeline|through|end[- ]to[- ]end|sequence|journey|travels?|propagat(?:e|es|ed|ing)|steps?|paths?)\b/gi;

/**
 * A caller word that is evidence only beside a strict intent ("which tests and calls…").
 * Generic use/verify wording does not count: "tests used to verify X" asks for tests only.
 */
const BROAD_CALLER_QUERY = /\b(?:callers?|calls?|called|calling|invokes?|invoked|invoking|invocations?|importers?)\b/gi;

/** Shapes whose established routes (literal text, path, bare definition) name no intent. */
const NO_INTENT_SHAPES: ReadonlySet<ResolvedIntent["shape"]> = new Set([
  "literal",
  "stack-trace",
  "file-path",
  "glob",
  "identifier",
  "qualified-identifier",
]);

const NEGATION_BEFORE = /(?:\b(?:no|not|without|exclude|excluding|except|never)\s+(?:[\w'-]+\s+){0,2})$/i;

/** True when at least one match of `pattern` is not immediately negated ("no tests cover…"). */
function hasUnnegatedMatch(query: string, pattern: RegExp): boolean {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const global = new RegExp(pattern.source, flags);
  for (let match = global.exec(query); match !== null; match = global.exec(query)) {
    const prefix = query.slice(Math.max(0, match.index - 40), match.index);
    if (!NEGATION_BEFORE.test(prefix)) {
      return true;
    }
    if (match[0].length === 0) {
      global.lastIndex += 1;
    }
  }
  return false;
}

/**
 * The explicit evidence intents a query requests, in canonical order. Each strict cue
 * is detected independently; the broad caller cue joins only beside a strict intent.
 */
export function detectEvidenceIntents(
  query: string,
  intent: ResolvedIntent = resolveIntent(query),
): readonly EvidenceIntent[] {
  if (NO_INTENT_SHAPES.has(intent.shape)) {
    return [];
  }
  const found = new Set<EvidenceIntent>();
  if (hasUnnegatedMatch(query, TEST_DEMAND_PATTERN)) {
    found.add("tests");
  }
  if (hasUnnegatedMatch(query, CALLERS_QUERY)) {
    found.add("callers");
  }
  if (hasUnnegatedMatch(query, IMPACT_QUERY)) {
    found.add("impact");
  }
  // A negated flow mention ("no flow", "not flow") suppresses flow even when the intent
  // resolver's broader task words fired on the same word.
  if (
    hasUnnegatedMatch(query, FLOW_QUERY) ||
    (intent.task === "flow" && hasUnnegatedMatch(query, FLOW_TASK_WORDS))
  ) {
    found.add("flow");
  }
  if (hasUnnegatedMatch(query, RELATED_EXPLICIT_QUERY)) {
    found.add("related");
  }
  if (found.size > 0 && hasUnnegatedMatch(query, BROAD_CALLER_QUERY)) {
    found.add("callers");
  }
  return EVIDENCE_INTENTS.filter((candidate) => found.has(candidate));
}

/* -------------------------------------------------------------------------- */
/* Distinct anchors: a combined query must name one anchor to claim completeness */
/* -------------------------------------------------------------------------- */

const ANCHOR_TOKEN_PATTERN = /[A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*/g;
const CUE_OBJECT_PATTERNS: readonly RegExp[] = [
  /\bwho\s+(?:calls|uses|invokes)\s+(?:the\s+)?([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*)/gi,
  /\bcallers?\s+of\s+(?:the\s+)?([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*)/gi,
  /\btests?\s+(?:that\s+|which\s+)?(?:cover|covering|covers|exercise|verify|verifies|check|for)\s+(?:the\s+)?([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*)/gi,
  /\bbreaks\s+if\b[^?\n]*?\b(?:change|rename|renaming|edit|modify|update|remove|move)\s+([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*)/gi,
  /\bimpact(?:ed)?\s+(?:of|by)\s+([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*)/gi,
  /\bflows?\s+through\s+([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*)/gi,
  /\brelated\s+(?:context\s+)?(?:to|for)\s+([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*)/gi,
  /\bcontext\s+(?:of|for)\s+([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*)/gi,
];
const NON_ANCHOR_TOKENS: ReadonlySet<string> = new Set([
  "the", "a", "an", "it", "its", "this", "that", "any", "all", "i", "we", "you", "change",
]);

/**
 * The anchor identity a token names: the full qualified name (`session.refreshSession`
 * and `auth.refreshSession` are distinct anchors), with `::` separators normalized to
 * `.`. `undefined` for file paths and prose words. Identity is never collapsed to the
 * bare last segment here — that is what conflated distinct qualified anchors.
 */
function anchorIdentity(token: string): string | undefined {
  if (resolveIntent(token).shape === "file-path") {
    return undefined;
  }
  const bare = token.split(/\.|::/).at(-1);
  if (bare === undefined || NON_ANCHOR_TOKENS.has(bare.toLowerCase())) {
    return undefined;
  }
  return token.replaceAll("::", ".");
}

function lastSegment(identity: string): string {
  return identity.split(".").at(-1) ?? identity;
}

/** A token shaped like code (qualified, snake_case, digit-bearing or camelCase), not prose. */
function isStrongAnchorToken(token: string): boolean {
  if (resolveIntent(token).shape === "file-path") {
    return false;
  }
  return (
    /(?:\.|::)/.test(token) ||
    token.includes("_") ||
    /\d/.test(token) ||
    /[a-z][A-Z]/.test(token)
  );
}

/**
 * The distinct code anchors a query names, in first-mention order: strong code tokens
 * anywhere, plus the named object of an explicit relation cue (which may be a plain
 * lowercase identifier). Qualified names keep their identity (`session.refreshSession`
 * ≠ `auth.refreshSession`); a bare name collapses into a qualified spelling only when
 * exactly one qualified anchor shares its last segment (bare + `session.refreshSession`
 * stays one anchor, while bare beside two qualified spellings stays its own). Path
 * words (`src/session.ts`) and prose name no anchor, so a one-anchor combined query
 * mentioning its file stays one anchor.
 */
export function distinctCodeAnchors(
  query: string,
  intent: ResolvedIntent = resolveIntent(query),
): readonly string[] {
  if (NO_INTENT_SHAPES.has(intent.shape)) {
    return [];
  }
  const mentioned: Array<{ identity: string; position: number }> = [];
  const mention = (token: string, position: number): void => {
    const identity = anchorIdentity(token);
    if (identity !== undefined) {
      mentioned.push({ identity, position });
    }
  };
  ANCHOR_TOKEN_PATTERN.lastIndex = 0;
  for (let match = ANCHOR_TOKEN_PATTERN.exec(query); match !== null; match = ANCHOR_TOKEN_PATTERN.exec(query)) {
    if (isStrongAnchorToken(match[0])) {
      mention(match[0], match.index);
    }
  }
  for (const pattern of CUE_OBJECT_PATTERNS) {
    for (let match = pattern.exec(query); match !== null; match = pattern.exec(query)) {
      const token = match[1] ?? "";
      // A token immediately followed by `/` is a path segment (`cover src/session.ts`).
      if (query[match.index + match[0].length] !== "/") {
        mention(token, match.index + match[0].length - token.length);
      }
    }
  }
  mentioned.sort((left, right) => left.position - right.position);
  const qualified = new Set(
    mentioned.map((entry) => entry.identity).filter((identity) => identity.includes(".")),
  );
  const anchors: string[] = [];
  for (const { identity } of mentioned) {
    let resolved = identity;
    if (!identity.includes(".")) {
      const matching = [...qualified].filter((candidate) => lastSegment(candidate) === identity);
      if (matching.length === 1) {
        resolved = matching[0]!;
      }
    }
    if (!anchors.includes(resolved)) {
      anchors.push(resolved);
    }
  }
  return anchors;
}
