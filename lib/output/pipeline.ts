import { classifyScript } from "../shell/classification.ts";
import { runAdapter, selectAdapter } from "./adapters/index.ts";
import { validateRenderedResult } from "./integrity.ts";
import { renderNormalizedResult } from "./rendering.ts";
import type { CaptureLevel, Completeness, ExecutionOutcome } from "../../contracts/results.ts";

/**
 * The pure output entry point: classification -> adapter -> rendering -> integrity, with the
 * original captured text as the fallback for everything this slice cannot do safely.
 *
 * Only `simple` scripts whose command word selects an adapter are shaped; lists, pipelines,
 * mixed and opaque scripts keep their original text (per-block attribution is a later slice), and
 * a capture that is not complete never yields exhaustive totals.
 */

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
}

export function shapeBashResult(input: ShapeBashInput): ShapeBashOutput {
  const original = (reason: string): ShapeBashOutput => ({ text: input.outputText, strategy: "original", reason });

  if (input.outputText === "") {
    return original("empty-output");
  }
  if (input.captureLevel === "none") {
    return original("capture:none");
  }

  const classification = classifyScript(input.command);
  if (classification.shape !== "simple") {
    return original(`shape:${classification.shape}`);
  }

  const hint = { words: classification.words };
  const adapter = selectAdapter(hint);
  if (adapter === undefined) {
    return original("command-not-adapted");
  }

  const outcome = runAdapter(adapter, { outputText: input.outputText, hint });
  if (outcome.kind === "not-recognized") {
    return original(`adapter-not-recognized: ${outcome.reason}`);
  }

  const exhaustive = input.completeness === "complete" && input.captureLevel !== "partial";
  const rendered = renderNormalizedResult({
    record: outcome.record,
    execution: executionOutcome(input.exitCode),
    completeness: input.completeness,
    exhaustive,
    originalText: input.outputText,
    ...(input.recallId === undefined ? {} : { recall: { id: input.recallId } }),
  });
  if (rendered.kind === "rejected") {
    return original(rendered.reason);
  }

  const problems = validateRenderedResult({ rendered: rendered.result, record: outcome.record, exhaustive });
  if (problems.length > 0) {
    return original(`integrity: ${problems[0] as string}`);
  }

  return { text: rendered.result.text, strategy: "rendered", reason: "rendered" };
}

/** Execution status comes from the reported exit code only (ADR-0004); no exit code stays unknown. */
export function executionOutcome(exitCode: number | undefined): ExecutionOutcome {
  if (exitCode === undefined) {
    return { executed: true, status: "unknown" };
  }
  return { executed: true, status: exitCode === 0 ? "success" : "failure", exitCode };
}
