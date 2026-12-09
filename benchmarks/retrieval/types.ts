/**
 * Shared vocabulary of the Stage A retrieval benchmark.
 *
 * Only data: the metrics, the gold corpus, the three arms and the runner all speak these types,
 * so a per-query record can be compared across arms without re-deriving shapes.
 */

/** What a query is testing, from BENCHMARKS §2 task groups. */
export type QueryGroup =
  | "locate"
  | "literal"
  | "flow"
  | "impact"
  | "code2test"
  | "ambiguous"
  | "config"
  | "stack-trace"
  | "natural-language"
  | "no-gold";

/** One manually verified piece of gold evidence: a file and an inclusive line range. */
export interface GoldRange {
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  /** Exact text that must appear inside the range; the unit test checks it against the bytes. */
  readonly anchor: string;
}

/** One verified caller/callee pair for an impact query. */
export interface GoldRelation {
  readonly callerFile: string;
  readonly callerStartLine: number;
  readonly callerEndLine: number;
  readonly callerSymbol: string;
  readonly calleeSymbol: string;
}

export interface GoldQuery {
  readonly id: string;
  readonly group: QueryGroup;
  /** The query string sent unchanged to every arm. */
  readonly query: string;
  /** Why this gold set is the answer; required for every query. */
  readonly rationale: string;
  readonly gold: readonly GoldRange[];
  readonly relations: readonly GoldRelation[];
  /** Near-miss symbol names that count as a distractor hit when returned. */
  readonly distractors: readonly string[];
  /** True when the correct answer is an explicit abstention. */
  readonly expectAbstain: boolean;
}

/** One retrieved location, normalized across arms so the same scorer can read it. */
export interface RetrievedItem {
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly symbol?: string;
  /** Graph relation type, when the arm returned relation-typed evidence. */
  readonly relation?: "calls" | "references";
  /** Estimated model-visible tokens of this item's rendered line(s), bytes/4. */
  readonly cost: number;
  /** Position inside its arm's output, best first. */
  readonly step: number;
}

export interface ArmOutput {
  readonly arm: string;
  readonly items: readonly RetrievedItem[];
  /** Model-visible text this arm produced for the query. */
  readonly text: string;
  /** Bytes and estimated tokens of that text. */
  readonly bytes: number;
  readonly estimatedTokens: number;
  /** Wall time of this one call. */
  readonly latencyMs: number;
  /** Items the arm retrieved before any budget shaping. */
  readonly candidates: number;
  /** Provider or command failures observed while answering. */
  readonly failures: readonly string[];
  /** For explainability: which extraction or symbol a conventional arm chose. */
  readonly note?: string;
}
