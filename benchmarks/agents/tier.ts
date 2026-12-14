import type { TaskTier } from "./types.ts";

/**
 * The tier is not one axis (design v2). Implementation and verification measure the **size of the
 * change**; exploration measures the **search space**. A label nobody computes is the thing this
 * guard exists to remove, so both functions below take measured numbers and never a declaration.
 *
 * Boundaries, and where they come from:
 * - search space: GraphCode-Bench evaluates call-graph questions at 1 and 2 hops with read-only tools
 *   and at most 10 turns, so 1 hop is the cheap case; the 60-candidate cut is where a plain `grep`
 *   returns more noise than signal and the arm must choose a subtree before reading;
 * - change size: SWE-bench Verified bands on `files_touched`/`net_loc` and reports that lines changed
 *   predict difficulty 11x while multi-file tasks are 4x harder, so files dominate and lines refine.
 *   Four to six mechanical files (within 30 net lines, no test edits) stay medium: the scale corpus
 *   needs a medium multi-edit tier below the seven-file large boundary.
 */

export interface SearchSpaceMeasurement {
  /** Files in the subtree the question points at. */
  readonly candidates: number;
  /** How many relationship steps the answer needs: 1 is "find it", 2 is "find it and what uses it". */
  readonly hops: number;
  /** A term with plausible false positives, so narrowing is part of the work. */
  readonly ambiguous: boolean;
}

export function tierForSearchSpace(measurement: SearchSpaceMeasurement): TaskTier {
  if (measurement.hops >= 2 || measurement.candidates > 60) {
    return "large";
  }
  if (measurement.ambiguous || measurement.candidates > 10) {
    return "medium";
  }
  return "small";
}

export interface ChangeMeasurement {
  /** Files the reference patch touches. */
  readonly files: number;
  /** Net lines added and removed. */
  readonly netLines: number;
  /** Whether the change also required touching tests. */
  readonly touchesTests: boolean;
}

export function tierForChange(measurement: ChangeMeasurement): TaskTier {
  if (measurement.touchesTests || measurement.files > 6 || measurement.netLines > 30) {
    return "large";
  }
  if (measurement.files > 1) {
    return "medium";
  }
  return "small";
}

/** The axis a front is graded on, so a caller cannot compare the two by accident. */
export function axisForFront(front: "exploration" | "implementation" | "verification"): "search" | "change" {
  return front === "exploration" ? "search" : "change";
}
