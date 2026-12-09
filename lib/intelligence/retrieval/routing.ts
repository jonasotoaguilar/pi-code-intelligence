import type { ContentKind, KnowledgeRoutingDecision } from "../../../contracts/evidence.ts";
import type { ExploreContent } from "../../../contracts/tools.ts";
import type { ResolvedIntent } from "../intent/resolve.ts";

/**
 * Content routing for one `explore` call (plan §4 A01 extension, TECHNICAL_SPEC §3).
 *
 * The selector is the first routing step and it is not a second ranker: it decides which providers
 * this call may reach, which content kinds lead the answer, and it records the decision so the
 * result explains itself. An explicit value outranks the automatic routing and narrows the
 * provider calls; `auto` reads only deterministic signals from the resolved intent, so the same
 * query always routes the same way.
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

/** An all-lowercase dotted term (`workers.permissions`) is a configuration key, not a symbol. */
const KEY_PATH = /^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+$/;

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
): KnowledgeRoutingDecision {
  return { kinds, step, reason, ambiguous: false, signals: [...signals] };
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
        signals,
      ),
    };
  }

  // A path or vocabulary signal asks for the kinds, so they lead; a bare key-path shape keeps code
  // first, because an all-lowercase dotted term can still be a symbol in some languages.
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
    decision: decide(selected, "deterministic-analysis", reason, signals),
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
