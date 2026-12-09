import { classifyScript, type ScriptClassification } from "../shell/classification.ts";
import { findReportBlock, runAdapter, selectAdapter, type AdapterName } from "./adapters/index.ts";
import type { OutputRecord } from "./adapters/records.ts";
import { validateRenderedResult } from "./integrity.ts";
import { renderNormalizedResult } from "./rendering.ts";
import { toLines } from "./adapters/types.ts";
import type { CaptureLevel, Completeness, ExecutionOutcome, RenderedResult } from "../../contracts/results.ts";

/**
 * The pure output entry point: classification -> adapter -> rendering -> integrity, with the
 * original captured text as the fallback for everything this slice cannot do safely.
 *
 * A single-command script whose command word selects an adapter is shaped end to end. A script
 * that runs several commands is never split or re-executed: the capture keeps its original bytes,
 * and every format-recognized block is attributed to its own adapter (with the aggregate exit
 * status preserved separately) while everything outside a block stays raw.
 */

export interface AttributedBlock {
  adapter: AdapterName;
  /** 0-based, inclusive start line in the captured text (LF-normalized). */
  startLine: number;
  /** Exclusive end line. */
  endLine: number;
  record: OutputRecord;
}

export interface ShapeAttribution {
  /** Adapter chosen for a single-command capture; absent when the script runs several commands. */
  adapter?: AdapterName;
  /** Record the adapter recognized in a single-command capture; absent when it did not. */
  record?: OutputRecord;
  /** Recognized blocks of a multi-command capture, in captured order. */
  blocks: readonly AttributedBlock[];
  /**
   * Captured lines outside every recognized block, which stay raw in `text`. Zero when no
   * multi-command capture was examined, so `blocks: []` with `rawLines: 0` means "no attribution
   * attempted" and `blocks: []` with `rawLines: N` means "examined, nothing recognized".
   */
  rawLines: number;
}

export interface ShapeBashInput {
  command: string;
  outputText: string;
  /** Absent when the host did not report one (timeout, abort); never inferred from `isError`. */
  exitCode?: number;
  captureLevel: CaptureLevel;
  completeness: Completeness;
  /** Accepted because the host reports it, but it never overrides the exit status. */
  isError: boolean;
  recallId?: string;
}

export interface ShapeBashOutput {
  text: string;
  strategy: "original" | "rendered";
  reason: string;
  /**
   * Whether the capture may be counted exhaustively. Stated here because it is the pipeline's own
   * rule, so a caller that compares or renders incrementally never re-derives it.
   */
  exhaustive: boolean;
  /** What was recognized, and what remained raw, without changing the execution model. */
  attribution: ShapeAttribution;
  /**
   * The structured form the adapter recognized, whether or not it was rendered: the normalized
   * snapshot a caller may store. Absent when no adapter recognized the output.
   */
  normalized?: OutputRecord;
  /**
   * The rendering this call delivered. Present only for `strategy: "rendered"`: a rejected or
   * cost-negative rendering was never the model-visible result, so it is not a snapshot.
   */
  rendered?: RenderedResult;
}

const NOTHING_ATTRIBUTED: ShapeAttribution = { blocks: [], rawLines: 0 };

export function shapeBashResult(input: ShapeBashInput): ShapeBashOutput {
  const exhaustive = input.completeness === "complete" && input.captureLevel !== "partial";
  const original = (reason: string, attribution: ShapeAttribution = NOTHING_ATTRIBUTED): ShapeBashOutput => ({
    text: input.outputText,
    strategy: "original",
    reason,
    exhaustive,
    attribution,
  });

  if (input.outputText === "") {
    return original("empty-output");
  }
  if (input.captureLevel === "none") {
    return original("capture:none");
  }

  const classification = classifyScript(input.command);
  if (classification.shape !== "simple") {
    // Only a complete capture of a shape that runs several commands is attributed: a pipeline or an
    // opaque script has one observed stream whose producer cannot be proven, and a truncated
    // capture cannot support a count for any block.
    const complete = input.captureLevel !== "partial" && input.completeness === "complete";
    const multi = complete && (classification.shape === "list" || classification.shape === "mixed");
    return original(
      `shape:${classification.shape}`,
      multi ? attributeBlocks(classification, input.outputText) : NOTHING_ATTRIBUTED,
    );
  }

  const hint = { words: classification.words };
  const adapter = selectAdapter(hint);
  if (adapter === undefined) {
    return original("command-not-adapted");
  }

  const outcome = runAdapter(adapter, {
    outputText: input.outputText,
    hint,
    ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
  });
  if (outcome.kind === "not-recognized") {
    return original(`adapter-not-recognized: ${outcome.reason}`, { adapter, blocks: [], rawLines: 0 });
  }
  const attributed: ShapeAttribution = { adapter, record: outcome.record, blocks: [], rawLines: 0 };

  const normalized = outcome.record;
  const rendered = renderNormalizedResult({
    record: outcome.record,
    execution: executionOutcome(input.exitCode),
    completeness: input.completeness,
    exhaustive,
    originalText: input.outputText,
    ...(input.recallId === undefined ? {} : { recall: { id: input.recallId } }),
  });
  if (rendered.kind === "rejected") {
    return { ...original(rendered.reason, attributed), normalized };
  }

  const problems = validateRenderedResult({ rendered: rendered.result, record: outcome.record, exhaustive });
  if (problems.length > 0) {
    return { ...original(`integrity: ${problems[0] as string}`, attributed), normalized };
  }

  return {
    text: rendered.result.text,
    strategy: "rendered",
    reason: "rendered",
    exhaustive,
    attribution: attributed,
    normalized,
    rendered: rendered.result,
  };
}

/**
 * Attribute a multi-command capture without touching execution: the text is scanned for
 * format-specific block starts, each candidate block is bounded by its own grammar, and a block is
 * only kept when that adapter parses it completely and the script itself selects that adapter. An
 * unparsed block, and every line outside a kept block, stays raw.
 */
function attributeBlocks(classification: ScriptClassification, outputText: string): ShapeAttribution {
  const lines = withoutTrailingBlank(toLines(outputText));
  const rawLines = lines.length;
  const known = new Set<AdapterName>();
  for (const segment of classification.segments) {
    const adapter = selectAdapter({ words: segment.words });
    if (adapter !== undefined) {
      known.add(adapter);
    }
  }
  if (known.size === 0) {
    return { blocks: [], rawLines };
  }

  const blocks: AttributedBlock[] = [];
  let covered = 0;
  let index = 0;
  while (index < lines.length) {
    const candidate = findReportBlock(lines, index, known);
    if (candidate === undefined) {
      index += 1;
      continue;
    }
    const blockText = lines.slice(candidate.startLine, candidate.endLine).join("\n");
    const outcome = runAdapter(candidate.adapter, { outputText: blockText, hint: { words: [] } });
    if (outcome.kind === "parsed") {
      blocks.push({
        adapter: candidate.adapter,
        startLine: candidate.startLine,
        endLine: candidate.endLine,
        record: outcome.record,
      });
      covered += candidate.endLine - candidate.startLine;
      index = candidate.endLine;
      continue;
    }
    index = candidate.startLine + 1;
  }

  return { blocks, rawLines: Math.max(0, rawLines - covered) };
}

function withoutTrailingBlank(lines: readonly string[]): readonly string[] {
  return lines.length > 0 && lines[lines.length - 1] === "" ? lines.slice(0, -1) : lines;
}

/** Execution status comes from the reported exit code only (ADR-0004); no exit code stays unknown. */
export function executionOutcome(exitCode: number | undefined): ExecutionOutcome {
  if (exitCode === undefined) {
    return { executed: true, status: "unknown" };
  }
  return { executed: true, status: exitCode === 0 ? "success" : "failure", exitCode };
}
