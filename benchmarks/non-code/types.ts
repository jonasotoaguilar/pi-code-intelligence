import type { ContentKind } from "../../contracts/evidence.ts";
import type { ExploreContent, ExploreItemKind, ExploreProviderReport } from "../../contracts/tools.ts";
import type { GoldRange } from "../retrieval/types.ts";

/**
 * Shared vocabulary of the non-code retrieval benchmark (plan §7 B01, BENCHMARKS §10.1).
 *
 * Only data. The corpus, the runner, the scorer and the report all speak these types, so a
 * measurement can be re-scored or re-rendered without re-running a provider.
 */

/** The fixture classes BENCHMARKS §10.1 requires, one query family each. */
export const FIXTURE_CLASSES = [
  "code-only",
  "docs-only",
  "config-only",
  "mixed",
  "ambiguous",
  "contradictory",
  "long-repetitive",
  "adversarial-readme",
  "parser-failure",
  "no-match",
  "worktree-mutation",
  "multilingual",
] as const;
export type FixtureClass = (typeof FIXTURE_CLASSES)[number];

/**
 * How each class is measured. A class with no scored query is still in the corpus: the worktree
 * mutation class is measured by the hard checks in `mutation.ts`, and the gold test asserts that
 * every class is accounted for here.
 */
export const CLASS_COVERAGE: Readonly<Record<FixtureClass, "query" | "mutation-check">> = Object.freeze({
  "code-only": "query",
  "docs-only": "query",
  "config-only": "query",
  mixed: "query",
  ambiguous: "query",
  contradictory: "query",
  "long-repetitive": "query",
  "adversarial-readme": "query",
  "parser-failure": "query",
  "no-match": "query",
  "worktree-mutation": "mutation-check",
  multilingual: "query",
});

/** The content kind a query must lead with. `code` includes the shipped call that never asks. */
export type LeadKind = "code" | "docs" | "config";

/**
 * Whether the fixture copy carries a CodeGraph index. `docs-only` is specified as a documentation
 * answer with the structural provider uninitialized, so that class runs on an unindexed copy; the
 * classes whose gold includes code run on an indexed one.
 */
export type StructuralMode = "indexed" | "unindexed";

/** One manually verified piece of gold evidence: a file, an inclusive range and its exact anchor. */
export interface GoldEvidence extends GoldRange {
  /**
   * True when the answer is incomplete without this evidence. Required evidence is what
   * `required-evidence coverage` counts; supplemental evidence is truth the query does not need.
   */
  readonly required: boolean;
  /**
   * Documented key path the returned span must contain, for a configuration or property answer:
   * an RFC 6901 pointer for JSON (`/gateway/shutdownTimeoutMs`), a dotted key path for YAML/TOML
   * (`workers.limits.maxConcurrent`). Every segment must appear in order inside the span bytes.
   */
  readonly keyPath?: string;
}

/** A gold entry with the exact bytes of its range resolved from the committed fixture. */
export interface ResolvedGold extends GoldEvidence {
  readonly bytes: string;
  /** Kind of the file the evidence lives in, from the provider's own path classification. */
  readonly fileKind: "code" | "docs" | "config";
}

export interface NonCodeQuery {
  readonly id: string;
  readonly fixtureClass: FixtureClass;
  /** The query string sent unchanged to `explore`. */
  readonly query: string;
  /**
   * The `content` selector this query pins. Absent is the shipped call: no selector, no knowledge
   * provider reached, code evidence only.
   */
  readonly content?: ExploreContent;
  readonly structural: StructuralMode;
  /** Why this gold set is the answer, and which class property the query discriminates. */
  readonly rationale: string;
  /** Kind that must lead the answer for routing precision to count for this query. */
  readonly expectedKind: LeadKind;
  readonly gold: readonly GoldEvidence[];
  /** True when the correct answer is an explicit abstention rather than evidence. */
  readonly expectAbstain: boolean;
  /**
   * True when the file this query names is deliberately unparseable: the answer may be exact
   * lines or a typed failure, and any structure claimed for it would be fabricated.
   */
  readonly expectParserFailure: boolean;
  /** The unparseable file, when `expectParserFailure` is true. */
  readonly malformedFile?: string;
  /** Files a plausible trial would be tempted by: they must not lead the answer. */
  readonly decoys: readonly string[];
}

/** One returned location, with the bytes its range covers in the copy the call read. */
export interface MeasuredItem {
  /** `provenance.provider` of the returned item. */
  readonly provider: string;
  readonly itemKind: ExploreItemKind;
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  /** Exact bytes of that inclusive range, read from the copy after the call. */
  readonly bytes: string;
  /** False when the range does not exist in the copy: a fabricated span, which must never happen. */
  readonly exists: boolean;
  /** Line count of the file in the copy, so a whole-document span is observable. */
  readonly fileLines: number;
  /** Estimated model-visible tokens of this item, using the pipeline's own cost model. */
  readonly cost: number;
  /** Position inside the rendered result, best first. */
  readonly step: number;
  /** Content kind of the file this item names, from the provider's own classification. */
  readonly contentKind: ContentKind;
}

/** Provider calls one measured call made, per provider and per content kind. */
export interface ProviderCalls {
  /** Structural provider calls (`open`, `search`, `relationships`, `inspect`, `impact`). */
  readonly structural: number;
  /** Textual provider calls. */
  readonly textual: number;
  /** Knowledge discovery calls, which are the calls that returned candidate locations. */
  readonly knowledgeDiscover: number;
  /** Knowledge extraction calls attributed to a documentation candidate. */
  readonly knowledgeDocs: number;
  /** Knowledge extraction calls attributed to a configuration candidate. */
  readonly knowledgeConfig: number;
  /** Kinds the knowledge provider was asked for; empty when it was never asked. */
  readonly kinds: readonly ContentKind[];
}

/** Routing outcome of one measured call. */
export interface RoutingScore {
  readonly expected: LeadKind;
  /** Kinds the knowledge provider was asked for; empty means code only. */
  readonly selectedKinds: readonly ContentKind[];
  /** Content kind of the first returned item; `null` when nothing was returned. */
  readonly lead: ContentKind | null;
  /** True when the answer leads with the kind the query needed. */
  readonly leadsExpected: boolean;
  /** True when the query needs non-code evidence (its required gold is not all code). */
  readonly nonCodeNeeded: boolean;
  readonly nonCodeRetrieved: boolean;
  /** True when a code-only query returned no non-code evidence at all. */
  readonly withheld: boolean;
}

export interface QueryScore {
  /** Section/property-level recall over all gold evidence, at the levels BENCHMARKS §10.1 names. */
  readonly recallAt5: number;
  readonly recallAt10: number;
  readonly recallAtBudget: number;
  readonly precisionAt10: number;
  readonly mrr: number;
  /** Byte-exact spans / returned spans: same file, same range, same bytes as a gold entry. */
  readonly spanAccuracy: number;
  /** Byte-exact spans that matched a gold entry, over the returned item count. */
  readonly byteExactItems: number;
  readonly returnedItems: number;
  /** Required gold evidence present inside the shared budget. */
  readonly requiredCoverage: number;
  readonly requiredFound: number;
  readonly requiredTotal: number;
  /** Items that repeat a location already returned, and repeats across a different kind. */
  readonly repeatedLocations: number;
  readonly crossKindRepeats: number;
  readonly redundancy: number;
  readonly routing: RoutingScore;
  readonly abstention: "correct" | "false-abstention" | "false-positive" | "not-applicable";
  /** True when a declared decoy file led the answer: the crowding the class exists to expose. */
  readonly decoyLeads: boolean;
  /** Returned items whose bytes do not exist in the file: must be zero. */
  readonly fabricatedBytes: number;
  /** Knowledge extraction states observed for this query, from its coverage limits. */
  readonly extractionStates: readonly string[];
}

/** One `explore` call, measured. */
export interface QueryMeasurement {
  readonly id: string;
  readonly fixtureClass: FixtureClass;
  readonly query: string;
  /** The selector as sent, or `null` for the shipped call with no selector. */
  readonly content: string | null;
  readonly structuralMode: StructuralMode;
  readonly outcome: string;
  readonly items: readonly MeasuredItem[];
  readonly providerReports: readonly ExploreProviderReport[];
  readonly limits: readonly string[];
  readonly calls: ProviderCalls;
  /** Model-visible tokens the pipeline reported, estimated as bytes/4. */
  readonly estimatedTokens: number;
  /** Model-visible bytes of the rendered result. */
  readonly renderedBytes: number;
  /** Wall time of the one call. */
  readonly latencyMs: number;
  /** True when every repetition of this query returned the same locations. */
  readonly repeatItemsIdentical: boolean;
  readonly repeats: number;
  readonly scores: QueryScore;
}

/** A worktree-mutation check. It is a hard check, not a score: any failure is a hard stop. */
export interface MutationCheck {
  readonly id: string;
  readonly query: string;
  readonly content: string | null;
  /** What the check changed between the two calls. */
  readonly mutation: string;
  readonly passed: boolean;
  /** Why it passed or failed, from the observed bytes. */
  readonly detail: string;
}

/**
 * A parser-failure check (BENCHMARKS §10.1): the malformed file may answer with exact lines or a
 * typed failure, never with fabricated structure. Also a hard check, not a score.
 */
export interface ParserCheck {
  readonly id: string;
  readonly file: string;
  readonly passed: boolean;
  /** True when the call reported a parse or unsupported state for this file. */
  readonly typed: boolean;
  /** True when every knowledge item for the file spans the whole document. */
  readonly wholeFileOnly: boolean;
  readonly detail: string;
}

export interface Environment {
  readonly node: string;
  readonly platform: string;
  readonly cpus: string;
  readonly packageVersion: string;
  /** Commit the package was checked out at; `unknown` when git is unavailable. */
  readonly packageCommit: string;
  readonly codegraph: string;
  readonly ripgrep: string;
  readonly git: string;
}

export interface RunManifest {
  readonly generatedAt: string;
  readonly environment: Environment;
  readonly fixtureDigest: string;
  readonly goldDigest: string;
  readonly budgetTokens: number;
  readonly repeats: number;
  readonly queries: number;
  readonly wallMs: number;
  /** Copies of the fixture the runner created and removed. */
  readonly fixtureCopies: number;
  /** True when the indexed copy was actually indexed; the reason is in `indexNote` when false. */
  readonly indexed: boolean;
  readonly indexNote: string;
}

export interface RunRecord {
  readonly manifest: RunManifest;
  readonly queries: readonly QueryMeasurement[];
  readonly mutations: readonly MutationCheck[];
  readonly parser: readonly ParserCheck[];
}
