import type { ContentKind, KnowledgeRoutingDecision } from "../../../contracts/evidence.ts";
import type { ExploreContent } from "../../../contracts/tools.ts";
import type { ResolvedIntent } from "../intent/resolve.ts";
import type { UnitVocabulary } from "./units.ts";

/**
 * Content routing for one `explore` call (plan §4 A01 extension, TECHNICAL_SPEC §3).
 *
 * The selector is the first routing step and it is not a second ranker: it decides which providers
 * this call may reach, which content kinds lead the answer, and it records the decision so the
 * result explains itself. An explicit value outranks the automatic routing and narrows the
 * provider calls; `auto` reads only deterministic signals from the resolved intent, so the same
 * query always routes the same way.
 *
 * The four steps of the plan run in order and each one ends the decision when it can: the explicit
 * selector, the deterministic signals, one bounded preliminary search (`planPreliminarySearch`),
 * and one expansion on an observable gap (`planExpansion`). A step that is available but cannot be
 * taken is recorded as a limit, never dropped silently.
 */

/** The knowledge provider's report name; it carries text evidence, not graph evidence. */
export const KNOWLEDGE_PROVIDER_NAME = "knowledge";

/** Kinds the knowledge provider owns. `unknown` and `mixed` are never coerced into these. */
export type KnowledgeKind = Extract<ContentKind, "docs" | "config">;

export interface ContentRouting {
  /** The selector this call asked for; an omitted selector reads as `code`. */
  readonly selection: ExploreContent;
  /** Kinds the knowledge provider is asked for; empty when it is not asked at all. */
  readonly kinds: readonly KnowledgeKind[];
  readonly structural: boolean;
  readonly textual: boolean;
  readonly knowledge: boolean;
  /** True when the selected kinds lead the answer instead of following the code evidence. */
  readonly knowledgeFirst: boolean;
  /** Terms discovery is called with; the routing vocabulary itself is not a lookup term. */
  readonly terms: readonly string[];
  readonly decision: KnowledgeRoutingDecision;
}

/** Documentation vocabulary: a question using these words asks about written behaviour. */
const DOC_WORDS: ReadonlySet<string> = new Set([
  "doc",
  "docs",
  "document",
  "documents",
  "documentation",
  "documented",
  "readme",
  "guide",
  "guides",
  "handbook",
  "manual",
  "manuals",
  "spec",
  "specs",
  "specification",
  "specifications",
  "tutorial",
  "tutorials",
  "notes",
  "changelog",
]);

/** Configuration vocabulary: these words ask about a setting or a manifest. */
const CONFIG_WORDS: ReadonlySet<string> = new Set([
  "config",
  "configs",
  "configuration",
  "configurations",
  "configure",
  "configured",
  "configuring",
  "setting",
  "settings",
  "option",
  "options",
  "environment",
  "env",
  "manifest",
  "manifests",
  "defaults",
]);

const DOC_EXTENSIONS: readonly string[] = [
  ".md",
  ".markdown",
  ".mdown",
  ".mkd",
  ".mdx",
  ".rst",
  ".adoc",
  ".asciidoc",
  ".txt",
];

const CONFIG_EXTENSIONS: readonly string[] = [
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".properties",
];

const WORD_SPLIT = /[^\p{L}\p{M}\p{Nd}\p{Pc}]+/u;

/**
 * A dotted term whose segments start lowercase (`workers.permissions`, `gateway.defaultTimeoutMs`)
 * is a configuration key by shape, not a symbol: a camelCase segment is how a key is spelled in the
 * formats the provider extracts, while a capitalized one (`session.Store`) is a qualified name.
 */
const KEY_PATH = /^[a-z][a-zA-Z0-9_-]*(?:\.[a-z0-9_-][a-zA-Z0-9_-]*)+$/;

/** True for a term shaped like a configuration key; the same rule a document's keys are read with. */
export function isConfigurationKey(term: string): boolean {
  return KEY_PATH.test(term);
}

/** Both knowledge kinds in the documented order, for a round no signal narrowed. */
export const ALL_KNOWLEDGE_KINDS: readonly KnowledgeKind[] = Object.freeze(["docs", "config"] as const);

function words(query: string): string[] {
  return query
    .split(WORD_SPLIT)
    .map((word) => word.toLowerCase())
    .filter((word) => word.length > 0);
}

function isRoutingVocabulary(term: string): boolean {
  const lowered = term.toLowerCase();
  return DOC_WORDS.has(lowered) || CONFIG_WORDS.has(lowered);
}

function extensionKind(term: string): KnowledgeKind | undefined {
  const lowered = term.toLowerCase();
  if (DOC_EXTENSIONS.some((extension) => lowered.endsWith(extension))) {
    return "docs";
  }
  if (CONFIG_EXTENSIONS.some((extension) => lowered.endsWith(extension))) {
    return "config";
  }
  return undefined;
}

/** Human label of a kind set, so a caller, a limit and a provider detail all say the same words. */
export function contentKindLabel(kinds: readonly KnowledgeKind[]): string {
  return kinds.map((kind) => (kind === "docs" ? "documentation" : "configuration")).join(" and ");
}

/**
 * Lookup terms for discovery: the routing vocabulary is dropped, because a word that asked for
 * documentation is not a word the documentation has to contain. A term list that would be empty
 * keeps the resolved terms, so discovery is never called with no term at all.
 */
export function knowledgeTerms(intent: ResolvedIntent, maxTerms: number): string[] {
  const filtered = intent.terms.filter((term) => !isRoutingVocabulary(term));
  const chosen = filtered.length > 0 ? filtered : intent.terms;
  return chosen.slice(0, Math.max(1, maxTerms));
}

/** Kinds in the documented order, so two calls with the same signal set ask for the same kinds. */
function orderedKinds(kinds: ReadonlySet<KnowledgeKind>): KnowledgeKind[] {
  return (["docs", "config"] as const).filter((kind) => kinds.has(kind));
}

function decide(
  kinds: readonly KnowledgeKind[],
  step: KnowledgeRoutingDecision["step"],
  reason: string,
  signals: readonly string[],
  ambiguous = false,
): KnowledgeRoutingDecision {
  return { kinds, step, reason, ambiguous, signals: [...signals] };
}

function explicitRouting(selection: Exclude<ExploreContent, "auto">, terms: readonly string[]): ContentRouting {
  const signals = [`content:${selection}`];
  switch (selection) {
    case "docs":
      return {
        selection,
        kinds: ["docs"],
        structural: false,
        textual: false,
        knowledge: true,
        knowledgeFirst: true,
        terms,
        decision: decide(
          ["docs"],
          "explicit-selection",
          "content=docs restricts primary evidence and provider calls to documentation",
          signals,
        ),
      };
    case "config":
      return {
        selection,
        kinds: ["config"],
        structural: false,
        textual: false,
        knowledge: true,
        knowledgeFirst: true,
        terms,
        decision: decide(
          ["config"],
          "explicit-selection",
          "content=config restricts primary evidence and provider calls to configuration",
          signals,
        ),
      };
    case "all":
      return {
        selection,
        kinds: ["docs", "config"],
        structural: true,
        textual: true,
        knowledge: true,
        knowledgeFirst: false,
        terms,
        decision: decide(
          ["docs", "config"],
          "explicit-selection",
          "content=all searches code, documentation and configuration inside the same budgets",
          signals,
        ),
      };
    case "code":
      return {
        selection,
        kinds: [],
        structural: true,
        textual: true,
        knowledge: false,
        knowledgeFirst: false,
        terms,
        decision: decide(
          [],
          "explicit-selection",
          "content=code restricts evidence and provider calls to code",
          signals,
        ),
      };
  }
}

/**
 * The automatic routing of the plan's second step: a path or identifier shape leads with code, and
 * a question about a setting or documented behaviour leads with documentation and configuration.
 * Only deterministic signals are read, and every signal that fired is recorded.
 */
function autoRouting(intent: ResolvedIntent, terms: readonly string[]): ContentRouting {
  const signals: string[] = ["content:auto", `shape:${intent.shape}`];
  const kinds = new Set<KnowledgeKind>();
  for (const term of intent.terms) {
    const kind = extensionKind(term);
    if (kind !== undefined) {
      kinds.add(kind);
      signals.push(`resource:${kind}`);
    }
    if (KEY_PATH.test(term)) {
      kinds.add("config");
      signals.push(`key-path:${term}`);
    }
  }
  const vocabulary = words(intent.terms.join(" "));
  if (vocabulary.some((word) => DOC_WORDS.has(word))) {
    kinds.add("docs");
    signals.push("vocabulary:docs");
  }
  if (vocabulary.some((word) => CONFIG_WORDS.has(word))) {
    kinds.add("config");
    signals.push("vocabulary:config");
  }
  const selected = orderedKinds(kinds);
  const asksForKinds = signals.some(
    (signal) => signal.startsWith("vocabulary:") || signal.startsWith("resource:"),
  );

  if (selected.length === 0) {
    // A prose question that names nothing is the one unsettled automatic decision: code leads
    // because nothing argued otherwise. The ambiguity is recorded instead of being resolved into a
    // speculative single mode, which is what makes the bounded preliminary search of step three
    // available for exactly this case.
    const prose = intent.shape === "question" || intent.shape === "natural-language";
    return {
      selection: "auto",
      kinds: [],
      structural: true,
      textual: true,
      knowledge: false,
      knowledgeFirst: false,
      terms,
      decision: decide(
        [],
        "deterministic-analysis",
        `auto: the ${intent.shape} query names no documentation or configuration signal; code leads`,
        prose ? [...signals, "ambiguity:prose-without-kind-signal"] : signals,
        prose,
      ),
    };
  }

  // A path or vocabulary signal asks for the kinds, so they lead; a bare key-path shape keeps code
  // first, because a dotted term can still be a symbol in some languages. That tie-break is a
  // recorded ambiguity, not a conclusion: both sides are asked either way.
  const reason = asksForKinds
    ? `auto: the ${intent.shape} query names ${contentKindLabel(selected)}; the selected kinds lead the answer`
    : `auto: the ${intent.shape} query names a configuration key shape; code leads and configuration follows`;
  return {
    selection: "auto",
    kinds: selected,
    structural: true,
    textual: true,
    knowledge: true,
    knowledgeFirst: asksForKinds,
    terms,
    decision: decide(
      selected,
      "deterministic-analysis",
      reason,
      asksForKinds ? signals : [...signals, "ambiguity:key-path-or-symbol"],
      !asksForKinds,
    ),
  };
}

/**
 * The routing of one call. An omitted selector reads as `code`, exactly as the published contract
 * says until the non-code pilot measures the automatic default.
 */
export function routeContent(
  intent: ResolvedIntent,
  content: ExploreContent | undefined,
  maxTerms: number,
): ContentRouting {
  const terms = knowledgeTerms(intent, maxTerms);
  if (content === undefined) {
    return {
      selection: "code",
      kinds: [],
      structural: true,
      textual: true,
      knowledge: false,
      knowledgeFirst: false,
      terms,
      decision: decide(
        [],
        "deterministic-analysis",
        "no content selector was given; evidence is restricted to code",
        [],
      ),
    };
  }
  if (content === "auto") {
    return autoRouting(intent, terms);
  }
  return explicitRouting(content, terms);
}

/* -------------------------------------------------------------------------- */
/* Step three: one bounded preliminary search                                 */
/* -------------------------------------------------------------------------- */

/** What the pipeline observed before deciding whether a preliminary round is worth a call. */
export interface PreliminaryObservation {
  /** True when the side that leads returned at least one candidate of its own. */
  readonly leadingUsable: boolean;
  /** True when a knowledge provider is composed for this call. */
  readonly knowledge: boolean;
  /** Milliseconds left of the call deadline; the round fits inside the same deadline. */
  readonly remainingMs: number;
}

/**
 * The outcome of the planning: `run` spends the round, `skipped` states why the round was not
 * available, and `not-needed` means the step never applied (the decision was not ambiguous, the
 * leading evidence answered, or the other provider could not answer at all).
 */
export type PreliminarySearchPlan =
  | { readonly status: "not-needed"; readonly reason: string }
  | { readonly status: "skipped"; readonly limit: string; readonly reason: string }
  | {
      readonly status: "run";
      readonly kinds: readonly KnowledgeKind[];
      readonly signal: string;
      readonly reason: string;
    };

/**
 * Step three: when the leading side returned nothing usable and the automatic decision was
 * ambiguous, one bounded preliminary search on the other side decides which kind leads. It is one
 * round, never repeated, and it shares the call's candidate budgets and deadline.
 */
export function planPreliminarySearch(
  routing: ContentRouting,
  observed: PreliminaryObservation,
): PreliminarySearchPlan {
  if (routing.selection !== "auto" || routing.knowledge || !routing.decision.ambiguous) {
    return { status: "not-needed", reason: routing.decision.reason };
  }
  if (observed.leadingUsable) {
    return { status: "not-needed", reason: "the leading evidence answered, so no preliminary search was needed" };
  }
  if (!observed.knowledge) {
    return { status: "not-needed", reason: "no knowledge provider is composed" };
  }
  const label = contentKindLabel(ALL_KNOWLEDGE_KINDS);
  if (observed.remainingMs <= 0) {
    return {
      status: "skipped",
      limit: "preliminary-search:skipped:time-budget",
      reason: `the ambiguous query had no time left for the bounded preliminary ${label} search`,
    };
  }
  return {
    status: "run",
    kinds: [...ALL_KNOWLEDGE_KINDS],
    signal: `preliminary-search:${ALL_KNOWLEDGE_KINDS.join("+")}`,
    reason: `code returned no usable evidence, so one bounded preliminary ${label} search decided the lead`,
  };
}

/**
 * The routing a later round runs with: the same selection and the same lookup terms, the kinds
 * that round may reach, and a decision that records the step it came from.
 */
export function roundRouting(
  routing: ContentRouting,
  change: {
    readonly kinds: readonly KnowledgeKind[];
    readonly terms?: readonly string[];
    readonly step: KnowledgeRoutingDecision["step"];
    readonly reason: string;
    readonly signal: string;
  },
): ContentRouting {
  return {
    ...routing,
    kinds: change.kinds,
    knowledge: change.kinds.length > 0,
    terms: change.terms ?? routing.terms,
    decision: {
      ...routing.decision,
      step: change.step,
      reason: `${routing.decision.reason}; ${change.reason}`,
      signals: [...routing.decision.signals, change.signal],
    },
  };
}

/**
 * Records a step the decision reached but could not take. The limit is also reported as a coverage
 * limit by the caller; here it stays attached to the decision that produced it.
 */
export function notedLimit(routing: ContentRouting, limit: string): ContentRouting {
  return {
    ...routing,
    decision: {
      ...routing.decision,
      reason: `${routing.decision.reason}; ${limit}`,
      signals: [...routing.decision.signals, `limit:${limit}`],
    },
  };
}

/**
 * Step three's result: the preliminary search answered, so its kinds lead; it did not, so code
 * keeps the lead and the ambiguity stays recorded rather than being resolved by a guess.
 */
export function applyPreliminaryResult(round: ContentRouting, answered: number): ContentRouting {
  const label = contentKindLabel(round.kinds);
  const leads = answered > 0;
  return {
    ...round,
    knowledgeFirst: leads,
    decision: {
      ...round.decision,
      step: "evidence-based-selection",
      ambiguous: leads ? false : round.decision.ambiguous,
      reason: leads
        ? `${round.decision.reason}; the preliminary search answered with ${label}, so ${label} leads`
        : `${round.decision.reason}; the preliminary search returned no ${label} answer, so the ambiguity stays recorded`,
      signals: [
        ...round.decision.signals,
        leads ? `preliminary-search:answered:${String(answered)}` : "preliminary-search:no-matches",
      ],
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Step four: expansion on an observable signal                               */
/* -------------------------------------------------------------------------- */

/** The gaps the plan names as a reason to look at another kind, in the order they are read. */
export const EXPANSION_SIGNALS = [
  "code-missing-documented-identifier",
  "key-without-code-definition",
  "document-references-contract",
  "selected-kind-no-matches",
] as const;
export type ExpansionSignal = (typeof EXPANSION_SIGNALS)[number];

/** Everything step four may read: evidence this call already collected, never a new provider. */
export interface ExpansionObservation {
  /** Candidates the code side returned; zero means it answered nothing. */
  readonly codeCandidates: number;
  /** True when the graph defined one of the queried terms as a code entity. */
  readonly codeDefinesTerm: boolean;
  /** Bare names the code evidence already answers, lowercased. */
  readonly codeNames: ReadonlySet<string>;
  /** Queried terms, in priority order. */
  readonly terms: readonly string[];
  /** Vocabulary the retrieved documentation and configuration units carry. */
  readonly vocabulary: UnitVocabulary;
  /** Kinds the knowledge pool has been asked for so far. */
  readonly asked: readonly KnowledgeKind[];
  /** True when the pool answered `no-matches` for everything it was asked. */
  readonly noMatches: boolean;
  /** Milliseconds left of the call deadline; expansion fits inside the same deadline. */
  readonly remainingMs: number;
  /** True when the textual code provider is composed for this call. */
  readonly textual: boolean;
  /** True when the knowledge provider is composed for this call. */
  readonly knowledge: boolean;
  /** True once the call has spent its one expansion round. */
  readonly alreadyExpanded: boolean;
  /** The signal the spent round acted on, so the same gap is not reported twice. */
  readonly actedSignal?: ExpansionSignal;
}

export type ExpansionPlan =
  | { readonly status: "none"; readonly reason: string }
  | {
      readonly status: "skipped";
      readonly signal: ExpansionSignal;
      readonly limit: string;
      readonly reason: string;
    }
  | {
      readonly status: "expand";
      readonly signal: ExpansionSignal;
      readonly target: "code";
      readonly term: string;
      readonly reason: string;
    }
  | {
      readonly status: "expand";
      readonly signal: ExpansionSignal;
      readonly target: "knowledge";
      readonly kinds: readonly KnowledgeKind[];
      readonly terms: readonly string[];
      readonly reason: string;
    };

type Gap =
  | {
      readonly signal: ExpansionSignal;
      readonly target: "code";
      readonly term: string;
      readonly reason: string;
    }
  | {
      readonly signal: ExpansionSignal;
      readonly target: "knowledge";
      readonly kinds: readonly KnowledgeKind[];
      readonly terms: readonly string[];
      readonly reason: string;
    };

/**
 * The first gap signal the collected evidence shows, or none. Only the four signals the plan names
 * are read, and only from evidence this call already holds: each one is a documented gap, not an
 * interpretation of the query.
 */
function gapSignal(routing: ContentRouting, observed: ExpansionObservation): Gap | undefined {
  const weak = observed.codeCandidates === 0 || !observed.codeDefinesTerm;
  const keyWithoutCode = observed.vocabulary.keys.find(
    (key) => !observed.codeNames.has(key.toLowerCase()),
  );
  const contract = observed.vocabulary.identifiers.find(
    (name) => !observed.codeNames.has(name.toLowerCase()),
  );
  const missingKinds = ALL_KNOWLEDGE_KINDS.filter((kind) => !observed.asked.includes(kind));

  const gaps: ReadonlyArray<Gap | undefined> = [
    // (a) code is missing or weak, but a retrieved document names the queried identifier.
    weak && observed.vocabulary.terms[0] !== undefined
      ? {
          signal: "code-missing-documented-identifier",
          target: "code",
          term: observed.vocabulary.terms[0],
          reason: `code is missing or weak and a retrieved document names "${observed.vocabulary.terms[0]}"`,
        }
      : undefined,
    // (b) a configuration key is mentioned but no code definition of it was returned.
    keyWithoutCode !== undefined && !observed.asked.includes("config")
      ? {
          signal: "key-without-code-definition",
          target: "knowledge",
          kinds: ["config"],
          terms: [keyWithoutCode],
          reason: `"${keyWithoutCode}" is mentioned but the code query returned no definition, so configuration is searched`,
        }
      : undefined,
    // (c) a retrieved document references a name the code query did not return.
    contract !== undefined
      ? {
          signal: "document-references-contract",
          target: "code",
          term: contract,
          reason: `a retrieved document references "${contract}", which the code query did not return`,
        }
      : undefined,
    // (d) the kind that was asked answered no-matches, and the decision was already ambiguous
    // about which kind should answer, so the other kind is looked at once.
    observed.noMatches &&
    observed.asked.length > 0 &&
    missingKinds.length > 0 &&
    routing.decision.ambiguous
      ? {
          signal: "selected-kind-no-matches",
          target: "knowledge",
          kinds: missingKinds,
          terms: [...observed.terms],
          reason: `${contentKindLabel(observed.asked)} answered no-matches for an ambiguous query, so ${contentKindLabel(missingKinds)} is looked at once`,
        }
      : undefined,
  ];
  return gaps.find((gap) => gap !== undefined && gap.signal !== observed.actedSignal);
}

/**
 * Step four: expand only on one of the plan's observable signals, only for an automatic decision
 * (an explicit selector is the caller's decision and is never second-guessed), at most one round,
 * and only while the call's deadline has time left. Every other outcome is stated as a limit.
 */
export function planExpansion(
  routing: ContentRouting,
  observed: ExpansionObservation,
): ExpansionPlan {
  if (routing.selection !== "auto") {
    return {
      status: "none",
      reason: "an explicit selector is the caller's decision and is never expanded",
    };
  }
  const gap = gapSignal(routing, observed);
  if (gap === undefined) {
    return { status: "none", reason: "no observable gap signal fired" };
  }
  if (observed.remainingMs <= 0) {
    return {
      status: "skipped",
      signal: gap.signal,
      limit: `expansion-skipped:${gap.signal}:time-budget`,
      reason: "the call deadline left no time for the expansion round",
    };
  }
  if (observed.alreadyExpanded) {
    return {
      status: "skipped",
      signal: gap.signal,
      limit: `expansion-skipped:${gap.signal}:rounds:1`,
      reason: "the call already spent its one expansion round",
    };
  }
  if (gap.target === "code" && !observed.textual) {
    return {
      status: "skipped",
      signal: gap.signal,
      limit: `expansion-skipped:${gap.signal}:no-textual-provider`,
      reason: "no textual code provider is composed for this call",
    };
  }
  if (gap.target === "knowledge" && !observed.knowledge) {
    return {
      status: "skipped",
      signal: gap.signal,
      limit: `expansion-skipped:${gap.signal}:no-knowledge-provider`,
      reason: "no knowledge provider is composed for this call",
    };
  }
  return { status: "expand", ...gap };
}

/** The routing after a spent expansion round: the decision states the step and the signal. */
export function appliedExpansion(
  routing: ContentRouting,
  plan: Extract<ExpansionPlan, { status: "expand" }>,
): ContentRouting {
  const target =
    plan.target === "code" ? `code evidence for "${plan.term}"` : contentKindLabel(plan.kinds);
  return {
    ...routing,
    kinds: plan.target === "knowledge" ? unionKinds(routing.kinds, plan.kinds) : routing.kinds,
    knowledge: plan.target === "knowledge" ? true : routing.knowledge,
    terms: plan.target === "knowledge" ? plan.terms : routing.terms,
    decision: {
      ...routing.decision,
      step: "adaptive-expansion",
      reason: `${routing.decision.reason}; expanded to ${target} on ${plan.signal}`,
      signals: [...routing.decision.signals, `expansion:${plan.signal}:${plan.target}`],
    },
  };
}

function unionKinds(left: readonly KnowledgeKind[], right: readonly KnowledgeKind[]): KnowledgeKind[] {
  return orderedKinds(new Set([...left, ...right]));
}
