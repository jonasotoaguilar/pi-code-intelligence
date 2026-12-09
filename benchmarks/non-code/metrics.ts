import type { ContentKind } from "../../contracts/evidence.ts";
import { abstentionOutcome, average, budgetedPrefix, overlapsGold, percentile, precisionRanges, recallRanges, reciprocalRank } from "../retrieval/metrics.ts";
import type { MeasuredItem, ParserCheck, QueryMeasurement, QueryScore, ResolvedGold, RoutingScore } from "./types.ts";

/**
 * Non-code retrieval metrics (BENCHMARKS §10.1), computed from one measured call.
 *
 * The existing retrieval metrics are reused rather than re-derived: `recallRanges`,
 * `precisionRanges`, `reciprocalRank`, `budgetedPrefix` and `overlapsGold` are the same helpers the
 * Stage A report used, so a section-level recall here means what a range-level recall means there.
 * The three metrics this file adds are the three BENCHMARKS §10.1 names and the code retrieval
 * report did not need: byte-exact span accuracy, required-evidence coverage inside the shared
 * budget, and redundancy across kinds. Everything is pure: no file is read here, so a test can
 * score known inputs by hand.
 */

export const BUDGET_TOKENS = 2_000;

/** A returned span is byte-exact when it is the same file, the same range, and the same bytes. */
export function byteExact(evidence: ResolvedGold, item: MeasuredItem): boolean {
  return (
    item.exists &&
    evidence.file === item.file &&
    evidence.startLine === item.startLine &&
    evidence.endLine === item.endLine &&
    evidence.bytes === item.bytes
  );
}

/** The distinct content kinds the gold evidence lives in. */
function kindsOf(evidence: readonly ResolvedGold[]): readonly ("code" | "docs" | "config")[] {
  return [...new Set(evidence.map((entry) => entry.fileKind))];
}

function routing(
  expected: RoutingScore["expected"],
  items: readonly MeasuredItem[],
  evidence: readonly ResolvedGold[],
  selectedKinds: readonly ContentKind[],
): RoutingScore {
  const lead = items[0]?.contentKind ?? null;
  const nonCodeNeeded = kindsOf(evidence).some((kind) => kind !== "code");
  const nonCodeRetrieved = items.some((item) => item.contentKind === "docs" || item.contentKind === "config");
  return {
    expected,
    selectedKinds,
    lead,
    leadsExpected: lead !== null && lead === expected,
    nonCodeNeeded,
    nonCodeRetrieved,
    withheld: expected === "code" && !nonCodeRetrieved,
  };
}

/**
 * Knowledge extraction states a call's coverage limits report. A limit is the only place the
 * pipeline states that a parse failed, a span was cut or a unit fell back to exact lines, so the
 * state is read from there instead of being guessed from the item shape.
 */
export function extractionStates(limits: readonly string[]): readonly string[] {
  const states = new Set<string>();
  for (const limit of limits) {
    const state = stateOf(limit);
    if (state !== undefined) {
      states.add(state);
    }
  }
  return [...states].sort();
}

function stateOf(limit: string): string | undefined {
  if (limit.startsWith("knowledge-unsupported:")) {
    return "unsupported";
  }
  if (limit.startsWith("knowledge-failure:") || limit.startsWith("knowledge-error:")) {
    return "failed";
  }
  if (limit.startsWith("knowledge-partial:")) {
    return /parse/i.test(limit) ? "parse-failed" : "truncated";
  }
  if (limit.startsWith("knowledge-stale:")) {
    return "stale";
  }
  if (limit.startsWith("knowledge-candidate-limit:")) {
    return "candidate-limited";
  }
  // A per-file note travels as `knowledge:<path>:<note>`; the note is what names the state.
  const match = /^knowledge:(.+?):(.*)$/.exec(limit);
  const note = match?.[2] ?? limit;
  if (note === "heading-free" || note.startsWith("span-mismatch:")) {
    return "line-fallback";
  }
  if (note === "truncated" || note.startsWith("max-lines") || note.startsWith("max-bytes")) {
    return "truncated";
  }
  return undefined;
}
export function scoreQuery(
  expected: RoutingScore["expected"],
  evidence: readonly ResolvedGold[],
  items: readonly MeasuredItem[],
  options: {
    readonly budget?: number;
    readonly limits?: readonly string[];
    readonly selectedKinds?: readonly ContentKind[];
    readonly expectAbstain?: boolean;
    readonly decoys?: readonly string[];
  } = {},
): QueryScore {
  const budget = options.budget ?? BUDGET_TOKENS;
  const limits = options.limits ?? [];
  const budgeted = budgetedPrefix(items, budget);
  const required = evidence.filter((entry) => entry.required);
  const requiredFound = required.filter((entry) => budgeted.some((item) => overlapsGold(item, entry))).length;
  const exact = items.filter((item) => evidence.some((entry) => byteExact(entry, item))).length;

  const locations = new Set<string>();
  let repeatedLocations = 0;
  let crossKindRepeats = 0;
  for (const [index, item] of items.entries()) {
    const key = `${item.file}:${String(item.startLine)}-${String(item.endLine)}`;
    if (locations.has(key)) {
      repeatedLocations += 1;
    }
    locations.add(key);
    const earlier = items.slice(0, index);
    if (earlier.some((other) => other.bytes === item.bytes && other.contentKind !== item.contentKind)) {
      crossKindRepeats += 1;
    }
  }

  return {
    recallAt5: recallRanges(items, evidence, 5),
    recallAt10: recallRanges(items, evidence, 10),
    recallAtBudget: recallRanges(budgeted, evidence, budgeted.length),
    precisionAt10: precisionRanges(items, evidence, 10),
    mrr: reciprocalRank(items, evidence, "range"),
    spanAccuracy: items.length === 0 ? 0 : exact / items.length,
    byteExactItems: exact,
    returnedItems: items.length,
    requiredCoverage: required.length === 0 ? 0 : requiredFound / required.length,
    requiredFound,
    requiredTotal: required.length,
    repeatedLocations,
    crossKindRepeats,
    redundancy: items.length === 0 ? 0 : repeatedLocations / items.length,
    routing: routing(expected, items, evidence, options.selectedKinds ?? []),
    abstention: abstentionOutcome(options.expectAbstain === true, items.length),
    decoyLeads: items[0] === undefined ? false : (options.decoys ?? []).includes(items[0].file),
    fabricatedBytes: items.filter((item) => !item.exists).length,
    extractionStates: extractionStates(limits),
  };
}

export interface Aggregate {
  readonly queries: number;
  readonly goldQueries: number;
  readonly recallAt5: number;
  readonly recallAt10: number;
  readonly precisionAt10: number;
  readonly mrr: number;
  readonly spanAccuracy: number;
  readonly byteExactItems: number;
  readonly returnedItems: number;
  readonly requiredCoverage: number;
  readonly routingPrecision: number;
  readonly routedQueries: number;
  readonly withheldCorrect: number;
  readonly withheldTotal: number;
  readonly redundancy: number;
  readonly crossKindRepeats: number;
  readonly knowledgeCalls: number;
  readonly structuralCalls: number;
  readonly textualCalls: number;
  readonly callsPerQuery: number;
  readonly estimatedTokens: number;
  readonly latencyP50: number;
  readonly latencyP95: number;
  readonly abstainCorrect: number;
  readonly abstainTotal: number;
  readonly unsupportedQueries: number;
  readonly fallbackQueries: number;
  readonly fabricated: number;
}

/**
 * Per-class summary. Classes are never pooled silently: a caller aggregates one class at a time and
 * the report prints every class, because a figure averaged over unlike fixtures states nothing.
 */
export function aggregate(measurements: readonly QueryMeasurement[]): Aggregate {
  const scored = measurements.filter((measurement) => measurement.scores.requiredTotal > 0);
  const routed = measurements.filter((measurement) => measurement.scores.returnedItems > 0);
  const withheld = measurements.filter(
    (measurement) => measurement.scores.routing.expected === "code" && !measurement.scores.routing.nonCodeNeeded,
  );
  const abstain = measurements.filter((measurement) => measurement.scores.abstention !== "not-applicable");
  const latencies = measurements.map((measurement) => measurement.latencyMs);
  const meanOf = (pick: (measurement: QueryMeasurement) => number): number => average(measurements.map(pick));
  // Span accuracy divides by returned spans, so a query that returned nothing has no span to score
  // and is not counted as a zero: its answer is measured by the abstention outcome instead.
  const withSpans = measurements.filter((measurement) => measurement.scores.returnedItems > 0);

  return {
    queries: measurements.length,
    goldQueries: scored.length,
    recallAt5: average(scored.map((measurement) => measurement.scores.recallAt5)),
    recallAt10: average(scored.map((measurement) => measurement.scores.recallAt10)),
    precisionAt10: average(scored.map((measurement) => measurement.scores.precisionAt10)),
    mrr: average(scored.map((measurement) => measurement.scores.mrr)),
    spanAccuracy: average(withSpans.map((measurement) => measurement.scores.spanAccuracy)),
    byteExactItems: measurements.reduce((sum, measurement) => sum + measurement.scores.byteExactItems, 0),
    returnedItems: measurements.reduce((sum, measurement) => sum + measurement.scores.returnedItems, 0),
    requiredCoverage: average(scored.map((measurement) => measurement.scores.requiredCoverage)),
    routingPrecision: average(routed.map((measurement) => (measurement.scores.routing.leadsExpected ? 1 : 0))),
    routedQueries: routed.length,
    withheldCorrect: withheld.filter((measurement) => measurement.scores.routing.withheld).length,
    withheldTotal: withheld.length,
    redundancy: meanOf((measurement) => measurement.scores.redundancy),
    crossKindRepeats: measurements.reduce((sum, measurement) => sum + measurement.scores.crossKindRepeats, 0),
    knowledgeCalls: measurements.reduce(
      (sum, measurement) => sum + measurement.calls.knowledgeDiscover + measurement.calls.knowledgeDocs + measurement.calls.knowledgeConfig,
      0,
    ),
    structuralCalls: measurements.reduce((sum, measurement) => sum + measurement.calls.structural, 0),
    textualCalls: measurements.reduce((sum, measurement) => sum + measurement.calls.textual, 0),
    callsPerQuery: meanOf(
      (measurement) =>
        measurement.calls.structural + measurement.calls.textual + measurement.calls.knowledgeDiscover + measurement.calls.knowledgeDocs + measurement.calls.knowledgeConfig,
    ),
    estimatedTokens: meanOf((measurement) => measurement.estimatedTokens),
    latencyP50: percentile(latencies, 0.5),
    latencyP95: percentile(latencies, 0.95),
    abstainCorrect: abstain.filter((measurement) => measurement.scores.abstention === "correct").length,
    abstainTotal: abstain.length,
    unsupportedQueries: measurements.filter((measurement) => measurement.scores.extractionStates.includes("unsupported")).length,
    fallbackQueries: measurements.filter((measurement) => measurement.scores.extractionStates.includes("line-fallback")).length,
    fabricated: measurements.reduce((sum, measurement) => sum + measurement.scores.fabricatedBytes, 0),
  };
}

/**
 * The parser-failure check of one measured call (BENCHMARKS §10.1, fixture class `parser failure`).
 *
 * The malformed file may answer with exact lines or with a typed failure, and it must never answer
 * with structure no parser accepted. What is observable through the published result is narrower
 * than the internal unit: no fabricated bytes, and either a typed state that names the file or a
 * knowledge item that spans the whole document (a line fallback, never a narrower claimed section).
 */
export function parserFailureCheck(
  id: string,
  file: string,
  items: readonly MeasuredItem[],
  limits: readonly string[],
): ParserCheck {
  const forFile = items.filter((item) => item.file === file && item.provider === "knowledge");
  const typed = limits.some(
    (limit) => limit.includes(file) && /parse|unsupported|invalid/i.test(limit),
  );
  const wholeFileOnly = forFile.every((item) => item.startLine === 1 && item.endLine === item.fileLines);
  const fabricated = items.some((item) => !item.exists);
  const passed = !fabricated && (forFile.length === 0 ? typed : wholeFileOnly);
  const observed =
    forFile.length === 0
      ? typed
        ? "no evidence and a typed parse/unsupported state"
        : "no evidence and no typed state"
      : wholeFileOnly
        ? "exact whole-document lines and no narrower claimed structure"
        : "a narrower claimed structure for bytes no parser accepted";
  return {
    id,
    file,
    passed,
    typed,
    wholeFileOnly,
    detail: `${observed}; fabricated spans: ${String(items.filter((item) => !item.exists).length)}`,
  };
}
