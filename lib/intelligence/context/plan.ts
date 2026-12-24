/**
 * Context Plan / profiles (Context Engine P1, T13).
 *
 * Pure and deterministic: classify a coding task from an explicit kind or from
 * bounded textual/path cues, then derive sources, evidence operations, depth,
 * verbosity and budgets from the existing role/model-profile identities. No
 * model call, no tool execution, no filesystem or network access, and no host
 * adapter import: the same input always yields the same plan, the input is
 * never mutated, and a plan never widens any authorization scope — it only
 * reads `role`, `modelProfile` and `deadlineMs` from a request context.
 */

import type { RequestContextData } from "../../../contracts/workspace.ts";
import { resolveIntent } from "../intent/resolve.ts";
import {
  TEST_DEMAND_PATTERN,
  detectEvidenceIntents,
  type EvidenceIntent,
} from "../intent/requested.ts";
import { DEFAULT_EXPLORE_BUDGETS, type ExploreBudgets } from "../retrieval/budgets.ts";

/* -------------------------------------------------------------------------- */
/* Task kinds and classification                                              */
/* -------------------------------------------------------------------------- */

export const TASK_KINDS = [
  "explain-flow",
  "bugfix-debug",
  "refactor-impact",
  "implement-feature",
  "review",
  "tests",
  "docs-config",
  "generic",
] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export type ContextTaskKind = TaskKind;

/** Tie-break order when two kinds score equally; earlier wins. */
const CLASSIFY_PRIORITY: readonly TaskKind[] = [
  "bugfix-debug",
  "review",
  "refactor-impact",
  "implement-feature",
  "tests",
  "explain-flow",
  "docs-config",
  "generic",
];

/** Documented aliases accepted for an explicit kind override. */
const KIND_ALIASES: Readonly<Record<string, TaskKind>> = {
  architecture: "explain-flow",
  explain: "explain-flow",
  flow: "explain-flow",
  debug: "bugfix-debug",
  bugfix: "bugfix-debug",
  bug: "bugfix-debug",
  refactor: "refactor-impact",
  impact: "refactor-impact",
  feature: "implement-feature",
  implement: "implement-feature",
  implementation: "implement-feature",
  test: "tests",
  testing: "tests",
  docs: "docs-config",
  config: "docs-config",
  documentation: "docs-config",
};

/** Normalizes an explicit kind value; unknown or non-string values yield `undefined`. */
export function normalizeTaskKind(value: unknown): TaskKind | undefined {
  if (typeof value !== "string") return undefined;
  const lowered = value.trim().toLowerCase();
  if ((TASK_KINDS as readonly string[]).includes(lowered)) return lowered as TaskKind;
  return KIND_ALIASES[lowered];
}

export interface ContextTaskInput {
  /** The prompt or query text; `prompt` is accepted as an alias. */
  readonly query?: string;
  readonly prompt?: string;
  /** Explicit kind override (any documented alias); unknown values are ignored. */
  readonly kind?: string;
  readonly changedPaths?: readonly string[];
  readonly testHints?: readonly string[];
  readonly hasDiff?: boolean;
  readonly hasFailingTests?: boolean;
  readonly errorExcerpt?: string;
}

export type ConfidenceLevel = "high" | "medium" | "low";

export interface TaskClassification {
  readonly kind: TaskKind;
  readonly secondaryKinds: readonly TaskKind[];
  readonly confidence: { readonly score: number; readonly level: ConfidenceLevel };
  readonly method: "explicit-override" | "cues" | "fallback";
  readonly reason: string;
  readonly signals: readonly string[];
  readonly scores: Readonly<Partial<Record<TaskKind, number>>>;
}

interface Cue {
  readonly kind: Exclude<TaskKind, "generic">;
  readonly label: string;
  readonly pattern: RegExp;
  readonly weight: number;
}

const CUES: readonly Cue[] = [
  // explain-flow / architecture
  { kind: "explain-flow", label: "explain-phrase", pattern: /\b(explain|describe|how does|how do|walk me through|overview of)\b/i, weight: 2 },
  { kind: "explain-flow", label: "flow-words", pattern: /\b(flows?|flowing|execution flow|end[- ]to[- ]end)\b/i, weight: 3 },
  { kind: "explain-flow", label: "architecture-words", pattern: /\b(architecture|architectural|how .*parts connect|module map)\b/i, weight: 3 },
  { kind: "explain-flow", label: "reach-words", pattern: /\b(reach(?:es|ing)?|propagat(?:e|es|ed|ing)|trace(?:s|d)? through|steps? through|sequence of)\b/i, weight: 2 },
  // bugfix-debug
  { kind: "bugfix-debug", label: "fix-bug-words", pattern: /\b(fix(?:es|ed|ing)?|bug|bugs|broken)\b/i, weight: 3 },
  { kind: "bugfix-debug", label: "crash-words", pattern: /\b(crash(?:es|ed|ing)?|regression|broke|throws?|throwing)\b/i, weight: 3 },
  { kind: "bugfix-debug", label: "debug-words", pattern: /\b(debug|debugging|diagnose|diagnosing)\b/i, weight: 3 },
  { kind: "bugfix-debug", label: "failure-words", pattern: /\b(fail(?:ing|ed|ure|s)?|error|exception|TypeError|stack trace)\b/i, weight: 2 },
  { kind: "bugfix-debug", label: "failing-test", pattern: /\b(?:test|spec)s?\b[^.\n]{0,24}\bfail(?:ing|ed|ure)?\b|\bfail(?:ing|ed)\b[^.\n]{0,24}\b(?:test|spec)s?\b/i, weight: 4 },
  // refactor-impact
  { kind: "refactor-impact", label: "refactor-words", pattern: /\b(refactor(?:ing|ed|s)?|rename|renaming|renamed|restructure|restructuring)\b/i, weight: 3 },
  { kind: "refactor-impact", label: "impact-words", pattern: /\b(impact(?:ed|s)?|what breaks|breaks if|affected by|depends on|dependents?)\b/i, weight: 3 },
  { kind: "refactor-impact", label: "caller-set-words", pattern: /\b(callers?|importers?)\b/i, weight: 2 },
  { kind: "refactor-impact", label: "update-callers", pattern: /\bupdat\w+\s+(all\s+)?(callers?|importers?|references?)\b/i, weight: 3 },
  { kind: "refactor-impact", label: "migration-words", pattern: /\b(extract(?:ing)?|migrat(?:e|ion|ing)|move .* to)\b/i, weight: 2 },
  // implement-feature
  { kind: "implement-feature", label: "implement-words", pattern: /\b(implement(?:s|ed|ing|ation)?|introduce|introducing)\b/i, weight: 3 },
  { kind: "implement-feature", label: "add-support", pattern: /\b(add|adding)\s+support\b/i, weight: 3 },
  { kind: "implement-feature", label: "feature-words", pattern: /\b(features?|new page|endpoint|dashboard|caching|functionality)\b/i, weight: 2 },
  { kind: "implement-feature", label: "build-words", pattern: /\b(build|builds|building|create|creating)\b/i, weight: 2 },
  // review
  { kind: "review", label: "review-words", pattern: /\breview(?:s|ed|ing)?\b/i, weight: 3 },
  { kind: "review", label: "change-artifact-words", pattern: /\b(pull request|diff|patch|code change)\b|\bPR\b/, weight: 2 },
  { kind: "review", label: "changed-files-words", pattern: /\b(changed files|changes in this|this change|these changes)\b/i, weight: 2 },
  // tests
  { kind: "tests", label: "test-demand", pattern: TEST_DEMAND_PATTERN, weight: 3 },
  { kind: "tests", label: "write-tests", pattern: /\b(add|write|create|adding|writing)\s+(?:\w+\s+){0,2}tests?\b/i, weight: 3 },
  { kind: "tests", label: "tests-cover", pattern: /\btests?\b[^.\n]{0,24}\b(cover(?:s|ing|age)?|regression)\b/i, weight: 2 },
  // docs-config
  { kind: "docs-config", label: "docs-words", pattern: /\b(readme|documentation|docs?|document(?:s|ed|ing|ation)?|changelog)\b/i, weight: 3 },
  { kind: "docs-config", label: "config-words", pattern: /\b(configure|configured|configuring|configuration|configurations)\b/i, weight: 3 },
  { kind: "docs-config", label: "setting-words", pattern: /\b(settings?|manifest|configuration key)\b/i, weight: 2 },
];

const NEGATED_BEFORE = /(?:\b(?:no|not|without|exclude|excluding|except|never)\s+(?:[\w'-]+\s+){0,2})$/i;
const MAX_SCAN_CHARS = 4_000;
const MAX_PATHS_SCANNED = 64;
const CLASSIFY_THRESHOLD = 3;

function hasUnnegated(text: string, pattern: RegExp): boolean {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const global = new RegExp(pattern.source, flags);
  for (let match = global.exec(text); match !== null; match = global.exec(text)) {
    const prefix = text.slice(Math.max(0, match.index - 48), match.index);
    if (!NEGATED_BEFORE.test(prefix)) return true;
    if (match[0].length === 0) global.lastIndex += 1;
  }
  return false;
}

const TEST_PATH = /(^|\/)(tests?|__tests__|specs?)(\/|$)|\.(test|spec)\.[^/]+$|test_[^/]+\.[^/]+$/i;
const DOC_PATH = /\.(md|markdown|mdx|rst|adoc|txt)$/i;
const CONFIG_PATH = /\.(json|jsonc|yaml|yml|toml|ini|cfg|conf|properties)$/i;
const DOCS_DIR = /(^|\/)(docs?|documentation)(\/|$)/i;

/** Classifies a coding task deterministically from cues and hints. Pure; never mutates the input. */
export function classifyTask(input: ContextTaskInput): TaskClassification {
  const rawText = `${input.query ?? ""}\n${input.prompt ?? ""}`;
  const truncated = rawText.length > MAX_SCAN_CHARS;
  const text = truncated ? rawText.slice(0, MAX_SCAN_CHARS) : rawText;
  const scores = new Map<TaskKind, number>();
  const signals: string[] = [];
  if (truncated) signals.push("input-truncated:4000");
  const add = (kind: TaskKind, points: number, label: string): void => {
    scores.set(kind, Math.min(12, (scores.get(kind) ?? 0) + points));
    signals.push(label);
  };

  for (const cue of CUES) {
    if (hasUnnegated(text, cue.pattern)) add(cue.kind, cue.weight, `cue:${cue.label}`);
  }

  const intent = resolveIntent(text.trim());
  if (intent.shape === "stack-trace") add("bugfix-debug", 4, "intent:stack-trace");
  if (intent.task === "flow" && !NEGATED_BEFORE.test(text.slice(Math.max(0, text.toLowerCase().indexOf("flow") - 24), text.toLowerCase().indexOf("flow")))) {
    add("explain-flow", 2, "intent:flow-task");
  }
  for (const evidence of detectEvidenceIntents(text.trim(), intent)) {
    if (evidence === "flow") add("explain-flow", 2, "evidence:flow");
    else if (evidence === "impact") add("refactor-impact", 2, "evidence:impact");
    else if (evidence === "tests") add("tests", 2, "evidence:tests");
    else if (evidence === "callers") add("refactor-impact", 1, "evidence:callers");
    else if (evidence === "related") add("explain-flow", 1, "evidence:related");
  }

  const changedPaths = (input.changedPaths ?? []).slice(0, MAX_PATHS_SCANNED);
  if (changedPaths.some((p) => TEST_PATH.test(p))) add("tests", 3, "path:test-file");
  if (changedPaths.some((p) => DOC_PATH.test(p) || DOCS_DIR.test(p))) add("docs-config", 3, "path:docs-file");
  if (changedPaths.some((p) => CONFIG_PATH.test(p)) && !changedPaths.some((p) => p.endsWith("package.json") && TEST_PATH.test(p))) {
    add("docs-config", 2, "path:config-file");
  }
  if (input.hasDiff === true) add("review", 4, "hint:has-diff");
  if (input.hasFailingTests === true) add("bugfix-debug", 4, "hint:failing-tests");
  if ((input.testHints?.length ?? 0) > 0) add("tests", 2, "hint:test-hints");
  if ((input.errorExcerpt?.trim().length ?? 0) > 0) add("bugfix-debug", 3, "hint:error-excerpt");

  const ranked = [...scores.entries()]
    .filter(([, score]) => score > 0)
    .sort((a, b) => b[1] - a[1] || CLASSIFY_PRIORITY.indexOf(a[0]) - CLASSIFY_PRIORITY.indexOf(b[0]));
  const [top, second] = [ranked[0], ranked[1]];
  const topScore = top?.[1] ?? 0;
  const margin = topScore - (second?.[1] ?? 0);

  const explicit = normalizeTaskKind(input.kind);
  const frozenSignals = Object.freeze([...new Set(signals)]);
  const frozenScores = Object.freeze(Object.fromEntries(scores)) as Readonly<Partial<Record<TaskKind, number>>>;

  if (explicit !== undefined) {
    const secondary = ranked
      .map(([kind]) => kind)
      .filter((kind) => kind !== explicit)
      .filter((kind) => (scores.get(kind) ?? 0) >= CLASSIFY_THRESHOLD && (scores.get(kind) ?? 0) >= Math.round(topScore * 0.6))
      .slice(0, 2);
    return Object.freeze({
      kind: explicit,
      secondaryKinds: Object.freeze(secondary),
      confidence: Object.freeze({
        score: 0.95,
        level: "high" as ConfidenceLevel,
      }),
      method: "explicit-override" as const,
      reason: `explicit kind override "${explicit}" wins over deterministic cues`,
      signals: frozenSignals,
      scores: frozenScores,
    });
  }

  if (top === undefined || topScore < CLASSIFY_THRESHOLD) {
    return Object.freeze({
      kind: "generic" as TaskKind,
      secondaryKinds: Object.freeze([]),
      confidence: Object.freeze({ score: topScore === 0 ? 0.1 : 0.25, level: "low" as ConfidenceLevel }),
      method: "fallback" as const,
      reason:
        topScore === 0
          ? "no deterministic cue matched; generic fallback with low confidence"
          : `cue score ${String(topScore)} is below the classification threshold; generic fallback with low confidence`,
      signals: frozenSignals,
      scores: frozenScores,
    });
  }

  const level: ConfidenceLevel = topScore >= 6 && margin >= 2 ? "high" : "medium";
  const secondary = ranked
    .slice(1)
    .filter(([, score]) => score >= CLASSIFY_THRESHOLD && score >= Math.round(topScore * 0.6))
    .slice(0, 2)
    .map(([kind]) => kind);
  return Object.freeze({
    kind: top[0],
    secondaryKinds: Object.freeze(secondary),
    confidence: Object.freeze({ score: Math.round((topScore / (topScore + 2)) * 100) / 100, level }),
    method: "cues" as const,
    reason: `deterministic cues scored ${top[0]} at ${String(topScore)} (margin ${String(margin)})`,
    signals: frozenSignals,
    scores: frozenScores,
  });
}

/* -------------------------------------------------------------------------- */
/* Sources, operations and per-kind profiles                                 */
/* -------------------------------------------------------------------------- */

export const CONTEXT_SOURCES = [
  "code-graph",
  "knowledge-engram",
  "project-rules-docs",
  "git-project-context",
  "static-analysis",
  "tests",
] as const;
export type ContextSource = (typeof CONTEXT_SOURCES)[number];

export const CONTEXT_OPERATIONS = [
  "definitions",
  "statements",
  "imports-exports",
  "importers",
  "callers",
  "impact",
  "tests",
  "flow",
  "context-excerpts",
  "paths-counts",
] as const;
export type ContextOperation = (typeof CONTEXT_OPERATIONS)[number];

export interface SourcePlan {
  readonly source: ContextSource;
  readonly priority: number;
  /** Advisory sources inform but never outrank verified code evidence. */
  readonly advisory: boolean;
  readonly reason: string;
}

export interface OperationPlan {
  readonly operation: ContextOperation;
  readonly priority: number;
  readonly limit: number;
}

export type Verbosity = "concise" | "standard" | "detailed";
export type OutputMode = "evidence" | "evidence-with-excerpts";
export type ContextPolicy = "minimal" | "balanced" | "thorough";
export type ProjectContextMode = "none" | "rules-only" | "changed-only" | "rules-and-history" | "changed-and-history";

interface TaskProfile {
  readonly sources: readonly ContextSource[];
  readonly operations: readonly ContextOperation[];
  readonly baseDepth: number;
  readonly baseRounds: number;
  readonly verbosity: Verbosity;
  readonly outputMode: OutputMode;
  readonly projectContextMode: ProjectContextMode;
  readonly tokenFactor: number;
  readonly itemFactor: number;
  readonly candidateFactor: number;
  readonly perGroupFactor: number;
  readonly snippetFactor: number;
}

const TASK_PROFILES: Readonly<Record<TaskKind, TaskProfile>> = {
  "explain-flow": {
    sources: ["code-graph", "project-rules-docs", "knowledge-engram", "git-project-context", "static-analysis", "tests"],
    operations: ["flow", "definitions", "callers", "imports-exports", "context-excerpts", "paths-counts", "statements", "importers", "impact", "tests"],
    baseDepth: 3, baseRounds: 2, verbosity: "detailed", outputMode: "evidence-with-excerpts",
    projectContextMode: "rules-only", tokenFactor: 1.25, itemFactor: 1.5, candidateFactor: 2, perGroupFactor: 2, snippetFactor: 1,
  },
  "bugfix-debug": {
    sources: ["static-analysis", "code-graph", "tests", "git-project-context", "project-rules-docs", "knowledge-engram"],
    operations: ["definitions", "context-excerpts", "tests", "statements", "callers", "impact", "imports-exports", "importers", "paths-counts", "flow"],
    baseDepth: 2, baseRounds: 1, verbosity: "standard", outputMode: "evidence-with-excerpts",
    projectContextMode: "changed-only", tokenFactor: 1, itemFactor: 1, candidateFactor: 1, perGroupFactor: 1.5, snippetFactor: 1,
  },
  "refactor-impact": {
    sources: ["code-graph", "tests", "static-analysis", "git-project-context", "project-rules-docs", "knowledge-engram"],
    operations: ["impact", "importers", "callers", "tests", "definitions", "imports-exports", "paths-counts", "statements", "flow", "context-excerpts"],
    baseDepth: 2, baseRounds: 2, verbosity: "detailed", outputMode: "evidence",
    projectContextMode: "rules-and-history", tokenFactor: 1.25, itemFactor: 2, candidateFactor: 4, perGroupFactor: 3, snippetFactor: 0.75,
  },
  "implement-feature": {
    sources: ["code-graph", "project-rules-docs", "tests", "knowledge-engram", "static-analysis", "git-project-context"],
    operations: ["definitions", "imports-exports", "tests", "context-excerpts", "statements", "paths-counts", "callers", "importers", "impact", "flow"],
    baseDepth: 2, baseRounds: 1, verbosity: "standard", outputMode: "evidence-with-excerpts",
    projectContextMode: "rules-only", tokenFactor: 1, itemFactor: 1.25, candidateFactor: 1.5, perGroupFactor: 1.5, snippetFactor: 1,
  },
  review: {
    sources: ["git-project-context", "code-graph", "static-analysis", "tests", "project-rules-docs", "knowledge-engram"],
    operations: ["context-excerpts", "definitions", "impact", "tests", "paths-counts", "callers", "imports-exports", "statements", "importers", "flow"],
    baseDepth: 2, baseRounds: 1, verbosity: "standard", outputMode: "evidence",
    projectContextMode: "changed-and-history", tokenFactor: 1.25, itemFactor: 1.5, candidateFactor: 2, perGroupFactor: 2, snippetFactor: 0.75,
  },
  tests: {
    sources: ["tests", "code-graph", "static-analysis", "git-project-context", "project-rules-docs", "knowledge-engram"],
    operations: ["tests", "definitions", "callers", "imports-exports", "context-excerpts", "statements", "importers", "impact", "paths-counts", "flow"],
    baseDepth: 1, baseRounds: 1, verbosity: "standard", outputMode: "evidence",
    projectContextMode: "none", tokenFactor: 0.75, itemFactor: 1, candidateFactor: 1.5, perGroupFactor: 1.5, snippetFactor: 1,
  },
  "docs-config": {
    sources: ["project-rules-docs", "knowledge-engram", "code-graph", "git-project-context", "static-analysis", "tests"],
    operations: ["paths-counts", "context-excerpts", "definitions", "statements", "imports-exports", "importers", "callers", "tests", "impact", "flow"],
    baseDepth: 1, baseRounds: 0, verbosity: "concise", outputMode: "evidence",
    projectContextMode: "rules-only", tokenFactor: 0.6, itemFactor: 0.75, candidateFactor: 1, perGroupFactor: 1, snippetFactor: 0.75,
  },
  generic: {
    sources: ["code-graph", "project-rules-docs", "knowledge-engram", "tests", "static-analysis", "git-project-context"],
    operations: ["definitions", "context-excerpts", "paths-counts", "statements", "imports-exports", "callers", "tests", "importers", "impact", "flow"],
    baseDepth: 1, baseRounds: 1, verbosity: "standard", outputMode: "evidence",
    projectContextMode: "rules-only", tokenFactor: 1, itemFactor: 1, candidateFactor: 1, perGroupFactor: 1, snippetFactor: 1,
  },
};

const SOURCE_REASONS: Readonly<Record<ContextSource, string>> = {
  "code-graph": "verified definitions, statements and relationships lead",
  "knowledge-engram": "advisory memory and documented decisions; never overrides code evidence",
  "project-rules-docs": "project rules and documentation anchor conventions",
  "git-project-context": "change and history context for the touched paths",
  "static-analysis": "diagnostics can confirm or contradict graph evidence",
  tests: "test evidence proves coverage and behavior",
};

/* -------------------------------------------------------------------------- */
/* Role / model-profile resolution (existing identities only)                 */
/* -------------------------------------------------------------------------- */

export interface RoleModelProfile {
  readonly requestedRole: string | undefined;
  readonly canonicalRole: string;
  readonly roleFallback: boolean;
  readonly requestedModelProfile: string | undefined;
  readonly canonicalModelProfile: string;
  readonly modelProfileFallback: boolean;
  readonly tokenFactor: number;
  readonly itemFactor: number;
  readonly candidateFactor: number;
  readonly perGroupFactor: number;
  readonly snippetFactor: number;
  readonly depthCap: number;
  readonly roundsCap: number;
  readonly verbosityShift: -1 | 0 | 1;
  readonly notes: readonly string[];
}

interface RoleFactors {
  readonly token: number; readonly items: number; readonly candidates: number;
  readonly perGroup: number; readonly snippet: number; readonly depthCap: number;
  readonly roundsCap: number; readonly verbosityShift: -1 | 0 | 1;
}

const ROLE_FACTORS: Readonly<Record<string, RoleFactors>> = {
  default: { token: 1, items: 1, candidates: 1, perGroup: 1, snippet: 1, depthCap: 3, roundsCap: 2, verbosityShift: 0 },
  orchestrator: { token: 1, items: 1.5, candidates: 1.5, perGroup: 1.5, snippet: 1, depthCap: 2, roundsCap: 1, verbosityShift: -1 },
  explorer: { token: 1.5, items: 1.5, candidates: 2, perGroup: 2, snippet: 1, depthCap: 3, roundsCap: 2, verbosityShift: 1 },
  worker: { token: 0.75, items: 0.75, candidates: 1, perGroup: 1, snippet: 1, depthCap: 1, roundsCap: 1, verbosityShift: -1 },
  verify: { token: 1, items: 1, candidates: 1.25, perGroup: 1.25, snippet: 1, depthCap: 1, roundsCap: 1, verbosityShift: 0 },
};

const MODEL_FACTORS: Readonly<Record<string, RoleFactors>> = {
  universal: { token: 1, items: 1, candidates: 1, perGroup: 1, snippet: 1, depthCap: 3, roundsCap: 2, verbosityShift: 0 },
  explicit: { token: 1.25, items: 1.25, candidates: 1.25, perGroup: 1.25, snippet: 1, depthCap: 3, roundsCap: 2, verbosityShift: 1 },
  concise: { token: 0.5, items: 0.6, candidates: 0.5, perGroup: 0.5, snippet: 0.5, depthCap: 3, roundsCap: 2, verbosityShift: -1 },
};

/**
 * Maps an existing role / model-profile identity to conservative budget factors.
 * Known values come from the role catalogue (`default`, `orchestrator`,
 * `explorer`, `worker`, `verify`) and the built-in model profiles
 * (`universal`, `explicit`, `concise`); anything else falls back safely.
 */
export function resolveRoleModelProfile(
  role: string | undefined,
  modelProfile: string | undefined,
): RoleModelProfile {
  const notes: string[] = [];
  const requestedRole = role?.trim().length ? role.trim().toLowerCase() : undefined;
  const roleFactors = requestedRole !== undefined ? ROLE_FACTORS[requestedRole] : undefined;
  const roleFallback = roleFactors === undefined;
  if (roleFallback) notes.push(requestedRole === undefined ? "role:default" : `role:unknown:${requestedRole}->default`);

  const requestedProfile = modelProfile?.trim().length ? modelProfile.trim().toLowerCase() : undefined;
  const profileFactors = requestedProfile !== undefined ? MODEL_FACTORS[requestedProfile] : undefined;
  const profileFallback = profileFactors === undefined;
  if (profileFallback) {
    notes.push(requestedProfile === undefined ? "modelProfile:default" : `modelProfile:unknown:${requestedProfile}->universal`);
  }

  const rf = roleFactors ?? ROLE_FACTORS["default"]!;
  const mf = profileFactors ?? MODEL_FACTORS["universal"]!;
  const rawShift = requestedProfile === "concise" ? -1 : rf.verbosityShift + (profileFallback ? 0 : mf.verbosityShift);
  const verbosityShift = Math.max(-1, Math.min(1, rawShift)) as -1 | 0 | 1;
  return Object.freeze({
    requestedRole,
    canonicalRole: roleFallback ? "default" : requestedRole!,
    roleFallback,
    requestedModelProfile: requestedProfile,
    canonicalModelProfile: profileFallback ? "universal" : requestedProfile!,
    modelProfileFallback: profileFallback,
    tokenFactor: rf.token * mf.token,
    itemFactor: rf.items * mf.items,
    candidateFactor: rf.candidates * mf.candidates,
    perGroupFactor: rf.perGroup * mf.perGroup,
    snippetFactor: rf.snippet * mf.snippet,
    depthCap: Math.min(rf.depthCap, mf.depthCap),
    roundsCap: Math.min(rf.roundsCap, mf.roundsCap),
    verbosityShift,
    notes: Object.freeze(notes),
  });
}

const VERBOSITY_ORDER: readonly Verbosity[] = ["concise", "standard", "detailed"];

function shiftVerbosity(base: Verbosity, shift: number): Verbosity {
  const index = Math.max(0, Math.min(VERBOSITY_ORDER.length - 1, VERBOSITY_ORDER.indexOf(base) + shift));
  return VERBOSITY_ORDER[index]!;
}

/* -------------------------------------------------------------------------- */
/* Budgets, caps and floors                                                   */
/* -------------------------------------------------------------------------- */

export const CONTEXT_PLAN_CAPS = Object.freeze({
  maxItems: 120,
  maxModelTokens: 4_000,
  maxBytes: 16_000,
  initialCandidates: 400,
  perGroupLimit: 60,
  snippetMaxLines: 80,
  snippetMaxItems: 10,
  primarySlots: 5,
  expansionTargets: 5,
  expansionLimit: 60,
  deadlineMs: 30_000,
  lazyInitMs: 20_000,
  maxTerms: 5,
  knowledgeCandidates: 10,
  knowledgeSlots: 5,
  maxDepth: 3,
  maxExpansionRounds: 2,
});

export interface ContextBudgets {
  readonly initialCandidates: number;
  readonly maxModelTokens: number;
  readonly maxBytes: number;
  readonly maxItems: number;
  readonly snippetMaxLines: number;
  readonly snippetMaxItems: number;
  readonly primarySlots: number;
  readonly perGroupLimit: number;
  readonly expansionTargets: number;
  readonly expansionLimit: number;
  readonly deadlineMs: number;
  readonly lazyInitMs: number;
  readonly maxTerms: number;
  readonly knowledgeCandidates: number;
  readonly knowledgeSlots: number;
}

const BUDGET_FLOORS: Readonly<Record<keyof ContextBudgets, number>> = {
  initialCandidates: 5,
  maxModelTokens: 100,
  maxBytes: 400,
  maxItems: 1,
  snippetMaxLines: 5,
  snippetMaxItems: 1,
  primarySlots: 1,
  perGroupLimit: 1,
  expansionTargets: 1,
  expansionLimit: 1,
  deadlineMs: 1,
  lazyInitMs: 1,
  maxTerms: 1,
  knowledgeCandidates: 1,
  knowledgeSlots: 1,
};

const EXPANSION_SIGNALS = [
  "missing-definition",
  "no-tests-found",
  "unclear-flow",
  "missing-callers",
  "missing-docs",
  "truncated-results",
] as const;
export type ExpansionGapSignal = (typeof EXPANSION_SIGNALS)[number];

/* -------------------------------------------------------------------------- */
/* The plan                                                                   */
/* -------------------------------------------------------------------------- */

export interface PlanDecision {
  readonly step: string;
  readonly value: string;
  readonly reason: string;
  readonly signals: readonly string[];
}

export interface ExpansionRules {
  readonly maxRounds: number;
  readonly allowedSignals: readonly ExpansionGapSignal[];
  readonly stopWhen: readonly string[];
}

export interface PaginationRules {
  readonly pageSize: number;
  readonly requireTotal: boolean;
  readonly stopAtEnd: boolean;
}

export interface ContextPlan {
  readonly taskKind: TaskKind;
  readonly classification: TaskClassification;
  readonly sources: readonly SourcePlan[];
  readonly operations: readonly OperationPlan[];
  readonly depth: number;
  readonly maxDepth: number;
  readonly includeProjectContext: boolean;
  readonly projectContextMode: ProjectContextMode;
  readonly outputMode: OutputMode;
  readonly verbosity: Verbosity;
  readonly contextPolicy: ContextPolicy;
  readonly budgets: ContextBudgets;
  readonly expansion: ExpansionRules;
  readonly pagination: PaginationRules;
  readonly role: string;
  readonly modelProfile: string;
  readonly decisions: readonly PlanDecision[];
}

export interface DeriveContextPlanInput extends ContextTaskInput {
  readonly role?: string;
  readonly modelProfile?: string;
  /** Request identity to read role/modelProfile/deadlineMs from; never copied into the plan. */
  readonly request?: Readonly<Pick<RequestContextData, "role" | "modelProfile" | "deadlineMs">>;
  readonly budgetOverrides?: Partial<ContextBudgets>;
  readonly deadlineMs?: number;
}

export type PlanRequestContext = Readonly<Pick<RequestContextData, "role" | "modelProfile" | "deadlineMs">>;

function clampInt(value: number, floor: number, cap: number): number {
  return Math.max(floor, Math.min(cap, Math.floor(value)));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Derives a complete, bounded context plan. Pure: same input, same plan. */
export function deriveContextPlan(input: DeriveContextPlanInput): ContextPlan {
  const decisions: PlanDecision[] = [];
  const classification = classifyTask(input);
  const profile = TASK_PROFILES[classification.kind];
  const hasChanged = (input.changedPaths?.length ?? 0) > 0 || input.hasDiff === true;

  decisions.push({
    step: "classification",
    value: classification.kind,
    reason: classification.reason,
    signals: classification.signals,
  });
  if (classification.secondaryKinds.length > 0) {
    decisions.push({
      step: "classification-secondary",
      value: classification.secondaryKinds.join(","),
      reason: "clear secondary cues retained as bounded multi-labels",
      signals: classification.signals,
    });
  }
  if (input.kind !== undefined && normalizeTaskKind(input.kind) === undefined) {
    decisions.push({
      step: "classification-override-ignored",
      value: String(input.kind),
      reason: "unknown explicit kind ignored; deterministic cues classify the task",
      signals: ["override:unknown"],
    });
  }

  const requestedRole = input.role ?? input.request?.role;
  const requestedProfile = input.modelProfile ?? input.request?.modelProfile;
  const rm = resolveRoleModelProfile(requestedRole, requestedProfile);
  decisions.push({
    step: "role-model-profile",
    value: `${rm.canonicalRole}/${rm.canonicalModelProfile}`,
    reason: rm.notes.length > 0 ? rm.notes.join("; ") : "known role and model profile",
    signals: rm.notes,
  });

  const base = DEFAULT_EXPLORE_BUDGETS;
  const scaled: ContextBudgets = {
    initialCandidates: clampInt(base.initialCandidates * profile.candidateFactor * rm.candidateFactor, BUDGET_FLOORS.initialCandidates, CONTEXT_PLAN_CAPS.initialCandidates),
    maxModelTokens: clampInt(base.maxModelTokens * profile.tokenFactor * rm.tokenFactor, BUDGET_FLOORS.maxModelTokens, CONTEXT_PLAN_CAPS.maxModelTokens),
    maxBytes: 0, // derived after overrides so the byte budget always tracks tokens
    maxItems: clampInt(base.maxItems * profile.itemFactor * rm.itemFactor, BUDGET_FLOORS.maxItems, CONTEXT_PLAN_CAPS.maxItems),
    snippetMaxLines: clampInt(base.snippetMaxLines * profile.snippetFactor * rm.snippetFactor, BUDGET_FLOORS.snippetMaxLines, CONTEXT_PLAN_CAPS.snippetMaxLines),
    snippetMaxItems: clampInt(base.snippetMaxItems * rm.snippetFactor, BUDGET_FLOORS.snippetMaxItems, CONTEXT_PLAN_CAPS.snippetMaxItems),
    primarySlots: clampInt(profile.itemFactor >= 1.5 ? 3 : 2, BUDGET_FLOORS.primarySlots, CONTEXT_PLAN_CAPS.primarySlots),
    perGroupLimit: clampInt(base.perGroupLimit * profile.perGroupFactor * rm.perGroupFactor, BUDGET_FLOORS.perGroupLimit, CONTEXT_PLAN_CAPS.perGroupLimit),
    expansionTargets: 0,
    expansionLimit: clampInt(base.expansionLimit * profile.perGroupFactor * rm.perGroupFactor, BUDGET_FLOORS.expansionLimit, CONTEXT_PLAN_CAPS.expansionLimit),
    deadlineMs: base.deadlineMs,
    lazyInitMs: base.lazyInitMs,
    maxTerms: clampInt(classification.kind === "docs-config" || classification.kind === "refactor-impact" ? 3 : 2, BUDGET_FLOORS.maxTerms, CONTEXT_PLAN_CAPS.maxTerms),
    knowledgeCandidates: clampInt(classification.kind === "docs-config" ? 5 : base.knowledgeCandidates, BUDGET_FLOORS.knowledgeCandidates, CONTEXT_PLAN_CAPS.knowledgeCandidates),
    knowledgeSlots: base.knowledgeSlots,
  };
  // Depth: task base bounded by the role/profile depth cap and the hard cap.
  const maxDepth = Math.min(CONTEXT_PLAN_CAPS.maxDepth, rm.depthCap);
  const depth = Math.max(1, Math.min(maxDepth, profile.baseDepth));
  const maxRounds = Math.max(0, Math.min(CONTEXT_PLAN_CAPS.maxExpansionRounds, rm.roundsCap, profile.baseRounds));

  // Overrides: finite values replace, then every field clamps to [floor, cap].
  const budgets: Record<keyof ContextBudgets, number> = { ...scaled, expansionTargets: clampInt(depth >= 2 ? 2 : 1, BUDGET_FLOORS.expansionTargets, CONTEXT_PLAN_CAPS.expansionTargets) };
  const overrides = input.budgetOverrides ?? {};
  let clampedAny = false;
  let ignoredAny = false;
  for (const key of Object.keys(BUDGET_FLOORS) as Array<keyof ContextBudgets>) {
    const raw = overrides[key];
    if (raw === undefined) continue;
    if (!Number.isFinite(raw)) {
      ignoredAny = true;
      continue;
    }
    const clamped = clampInt(raw, BUDGET_FLOORS[key], CONTEXT_PLAN_CAPS[key]);
    if (clamped !== Math.floor(raw)) clampedAny = true;
    budgets[key] = clamped;
  }
  // The request deadline is a hard ceiling for this call, never widened.
  const deadlineCap = Math.min(
    CONTEXT_PLAN_CAPS.deadlineMs,
    input.request?.deadlineMs !== undefined && Number.isFinite(input.request.deadlineMs) && input.request.deadlineMs > 0
      ? Math.floor(input.request.deadlineMs)
      : CONTEXT_PLAN_CAPS.deadlineMs,
    input.deadlineMs !== undefined && Number.isFinite(input.deadlineMs) && input.deadlineMs > 0
      ? Math.floor(input.deadlineMs)
      : CONTEXT_PLAN_CAPS.deadlineMs,
  );
  if (budgets.deadlineMs > deadlineCap) {
    budgets.deadlineMs = Math.max(1, deadlineCap);
    clampedAny = true;
  }
  budgets.lazyInitMs = Math.min(budgets.lazyInitMs, budgets.deadlineMs);
  // Bytes always track the final token budget (4 bytes per estimated token).
  const byteCap = Math.min(CONTEXT_PLAN_CAPS.maxBytes, budgets.maxModelTokens * 4);
  budgets.maxBytes = overrides.maxBytes !== undefined && Number.isFinite(overrides.maxBytes)
    ? clampInt(overrides.maxBytes, BUDGET_FLOORS.maxBytes, Math.max(BUDGET_FLOORS.maxBytes, byteCap))
    : clampInt(budgets.maxModelTokens * 4, BUDGET_FLOORS.maxBytes, Math.max(BUDGET_FLOORS.maxBytes, byteCap));
  if (budgets.maxBytes > budgets.maxModelTokens * 4) budgets.maxBytes = Math.max(BUDGET_FLOORS.maxBytes, budgets.maxModelTokens * 4);
  if (clampedAny) {
    decisions.push({
      step: "budget-override-clamped",
      value: "clamped",
      reason: "explicit overrides were clamped to bounded caps and floors; the request deadline is a hard ceiling",
      signals: ["bounds:hard-caps"],
    });
  }
  if (ignoredAny) {
    decisions.push({
      step: "budget-override-ignored",
      value: "ignored",
      reason: "non-finite override values were ignored",
      signals: ["bounds:non-finite-ignored"],
    });
  }

  const verbosity: Verbosity =
    rm.canonicalModelProfile === "concise" ? "concise" : shiftVerbosity(profile.verbosity, rm.verbosityShift);
  const contextPolicy: ContextPolicy =
    rm.canonicalModelProfile === "concise" || depth <= 1 ? "minimal" : depth >= 3 ? "thorough" : "balanced";
  const projectContextMode: ProjectContextMode =
    (classification.kind === "bugfix-debug" || classification.kind === "tests") && !hasChanged
      ? "none"
      : profile.projectContextMode;

  const sources: SourcePlan[] = profile.sources.map((source, index) => ({
    source,
    priority: index + 1,
    advisory: source === "knowledge-engram",
    reason: SOURCE_REASONS[source],
  }));
  const operations: OperationPlan[] = profile.operations.map((operation, index) => ({
    operation,
    priority: index + 1,
    limit: index < 3 ? budgets.perGroupLimit : Math.max(1, Math.floor(budgets.perGroupLimit / 2)),
  }));

  decisions.push({
    step: "budgets",
    value: `tokens:${String(budgets.maxModelTokens)} items:${String(budgets.maxItems)} depth:${String(depth)}`,
    reason: "task factor scaled by role/model-profile factors over the shipped explore defaults, then clamped",
    signals: [`task:${classification.kind}`, ...rm.notes],
  });
  decisions.push({
    step: "scope",
    value: "unchanged",
    reason: "a context plan never widens authorized scope, read roots or tool permissions",
    signals: ["scope:unchanged"],
  });

  return deepFreeze({
    taskKind: classification.kind,
    classification,
    sources,
    operations,
    depth,
    maxDepth,
    includeProjectContext: projectContextMode !== "none",
    projectContextMode,
    outputMode: profile.outputMode,
    verbosity,
    contextPolicy,
    budgets: { ...budgets },
    expansion: {
      maxRounds,
      allowedSignals: [...EXPANSION_SIGNALS],
      stopWhen: ["complete-within-scope", "budget-exhausted", "max-depth", "max-rounds", "no-gap-signal"],
    },
    pagination: { pageSize: budgets.perGroupLimit, requireTotal: true, stopAtEnd: true },
    role: rm.canonicalRole,
    modelProfile: rm.canonicalModelProfile,
    decisions,
  });
}

/** Derives a plan from a request context's identity fields plus task input. */
export function planForRequest(
  request: PlanRequestContext,
  input: Omit<DeriveContextPlanInput, "request" | "role" | "modelProfile"> & {
    readonly role?: string;
    readonly modelProfile?: string;
  } = {},
): ContextPlan {
  return deriveContextPlan({
    ...input,
    request,
    role: input.role ?? request.role,
    modelProfile: input.modelProfile ?? request.modelProfile,
  });
}

/* -------------------------------------------------------------------------- */
/* Expansion / pagination decisions                                           */
/* -------------------------------------------------------------------------- */

export interface ExpansionObservation {
  readonly gapSignal?: string | undefined;
  readonly roundsSpent: number;
  readonly depth: number;
  readonly remainingMs: number;
  readonly coverageComplete?: boolean;
}

export interface ExpansionDecision {
  readonly expand: boolean;
  readonly reason: string;
}

export function decideExpansion(plan: ContextPlan, observed: ExpansionObservation): ExpansionDecision {
  if (observed.coverageComplete === true) return { expand: false, reason: "stop: coverage is complete-within-scope" };
  if (observed.remainingMs <= 0) return { expand: false, reason: "stop: time budget exhausted" };
  if (observed.roundsSpent >= plan.expansion.maxRounds) return { expand: false, reason: "stop: maximum expansion rounds reached" };
  if (observed.depth >= plan.maxDepth) return { expand: false, reason: "stop: maximum depth reached" };
  if (observed.gapSignal === undefined || observed.gapSignal.length === 0) {
    return { expand: false, reason: "stop: no observable gap signal" };
  }
  if (!(plan.expansion.allowedSignals as readonly string[]).includes(observed.gapSignal)) {
    return { expand: false, reason: `stop: gap signal "${observed.gapSignal}" is not in the plan's allowed signals` };
  }
  return { expand: true, reason: `expand on observable gap "${observed.gapSignal}" within rounds, depth and time budgets` };
}

export interface ContextPage {
  readonly offset: number;
  readonly limit: number;
  readonly end: number;
  readonly done: boolean;
}

/** The deterministic next page window for an offset, optionally bounded by a known total. */
export function contextPage(plan: ContextPlan, offset: number, total?: number): ContextPage {
  const start = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  const limit = plan.pagination.pageSize;
  const end = total !== undefined && Number.isFinite(total) ? Math.min(start + limit, Math.max(0, Math.floor(total))) : start + limit;
  return Object.freeze({ offset: start, limit, end, done: total !== undefined && end >= Math.max(0, Math.floor(total)) });
}

/* -------------------------------------------------------------------------- */
/* Integration helpers                                                        */
/* -------------------------------------------------------------------------- */

/** Maps a plan onto the shipped explore budgets; untouched fields keep shipped values. */
export function planToExploreBudgets(plan: ContextPlan): ExploreBudgets {
  const b = plan.budgets;
  return Object.freeze({
    ...DEFAULT_EXPLORE_BUDGETS,
    initialCandidates: b.initialCandidates,
    maxModelTokens: b.maxModelTokens,
    maxItems: b.maxItems,
    snippetMaxLines: b.snippetMaxLines,
    snippetMaxItems: b.snippetMaxItems,
    primarySlots: b.primarySlots,
    perGroupLimit: b.perGroupLimit,
    expansionTargets: b.expansionTargets,
    expansionLimit: b.expansionLimit,
    deadlineMs: b.deadlineMs,
    lazyInitMs: Math.min(b.lazyInitMs, b.deadlineMs),
    maxTerms: b.maxTerms,
    knowledgeCandidates: b.knowledgeCandidates,
    knowledgeSlots: b.knowledgeSlots,
  });
}

/**
 * The plan's explore budgets narrowed field-by-field against `ceilings`: every value is the
 * smaller of the plan budget and the ceiling, so a plan factor above a ceiling (an explorer or
 * explain-flow profile) can never widen a call past what the ceilings already allow. Pure.
 */
export function narrowExploreBudgets(plan: ContextPlan, ceilings: ExploreBudgets): ExploreBudgets {
  const planned = planToExploreBudgets(plan);
  const keys = Object.keys(ceilings) as Array<keyof ExploreBudgets>;
  const narrowed = { ...ceilings } as Record<keyof ExploreBudgets, number>;
  for (const key of keys) {
    narrowed[key] = Math.min(planned[key], ceilings[key]);
  }
  return Object.freeze(narrowed as ExploreBudgets);
}

export interface EvidenceOptions {
  readonly requestedEvidence: readonly EvidenceIntent[];
  /** Surrounding lines for non-primary items, inside the shipped 0–5 bound. */
  readonly context: number;
}

/** Maps plan operations to the evidence intents and context lines an explore call consumes. */
export function planToEvidenceOptions(plan: ContextPlan): EvidenceOptions {
  const priorityOf = (operation: ContextOperation): number =>
    plan.operations.find((o) => o.operation === operation)?.priority ?? Number.MAX_SAFE_INTEGER;
  const requested: EvidenceIntent[] = [];
  if (priorityOf("tests") <= 5) requested.push("tests");
  if (priorityOf("callers") <= 4) requested.push("callers");
  if (priorityOf("impact") <= 3) requested.push("impact");
  if (priorityOf("flow") <= 2) requested.push("flow");
  if (plan.classification.secondaryKinds.includes("explain-flow") && !requested.includes("flow")) requested.push("flow");
  const context = plan.verbosity === "concise" ? 0 : plan.outputMode === "evidence-with-excerpts" ? 3 : 1;
  return Object.freeze({
    requestedEvidence: Object.freeze(requested),
    context: Math.max(0, Math.min(5, context)),
  });
}
