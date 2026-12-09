import type { CaptureLevel, Completeness } from "../../contracts/results.ts";

/**
 * The replay corpus vocabulary: one saved output, the facts a correct answer must still state,
 * and the observation a replay produced. The corpus never holds a private path or a real user
 * output; every entry is captured from a throwaway repository, reused from the committed Vitest
 * fixtures, or hand-made.
 */

export type OutputSource =
  | { readonly kind: "capture"; readonly file: string }
  | { readonly kind: "fixture"; readonly file: string }
  | { readonly kind: "inline"; readonly text: string };

export interface ExpectedFailure {
  /** Test name as the report prints it, for a suite failure the file path. */
  readonly name: string;
  /** Exact diagnostic text that must survive. */
  readonly diagnostic: string;
}

export interface ExpectedCounts {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly todo: number;
}

export interface ReplayExpectation {
  /** Strategy the pipeline must choose; omitted when either is acceptable. */
  readonly rendered?: boolean;
  /** Execution status the rendered text must state. */
  readonly status?: "success" | "failure" | "unknown";
  /** When set, the model-visible text must equal the original byte for byte. */
  readonly unchangedOutput?: boolean;
  readonly counts?: { readonly tests?: ExpectedCounts };
  /** Totals must not be claimed: the capture cannot support them. */
  readonly omitCounts?: boolean;
  readonly failures?: readonly ExpectedFailure[];
  readonly suiteFailures?: readonly ExpectedFailure[];
  /** A recall id must (or must not) appear, and it must point at stored bytes. */
  readonly recallReference?: boolean;
  /** The display cut these counts from; the omitted tail must be readable through recall. */
  readonly displayOmitted?: {
    readonly lines: number;
    readonly bytes: number;
    readonly totalLines: number;
    readonly totalBytes: number;
  };
  /** The final line of the full output must be recoverable with its number and exact bytes. */
  readonly lastLineRecoverable?: boolean;
}

export interface ReplayCase {
  readonly id: string;
  /** The script as the user sent it; replay never executes it. */
  readonly command: string;
  readonly origin: "captured" | "synthetic";
  readonly output: OutputSource;
  /** Absent when the host reported none (timeout, abort). */
  readonly exitCode?: number;
  readonly captureLevel: CaptureLevel;
  readonly completeness: Completeness;
  readonly isError: boolean;
  /** Model-visible text before shaping; defaults to the captured text. */
  readonly visibleText?: string;
  /**
   * Which production entry point replays this case. `hook` (default) goes through the
   * `tool_result` hook, which derives the capture level from the host payload; `direct` calls
   * `shapeBashResult` with the declared capture level, for the one shape the hook cannot express.
   */
  readonly path?: "hook" | "direct";
  readonly expect: ReplayExpectation;
  readonly note: string;
}

/** What one replay observed; the checker reads only this, never the implementation. */
export interface ReplayObservation {
  readonly strategy: "original" | "rendered";
  /** Model-visible text after the hook. */
  readonly text: string;
  /** Model-visible text before the hook. */
  readonly original: string;
  readonly exitCode?: number;
  readonly completeness: Completeness;
  /** Execution status parsed out of the rendered text, when it states one. */
  readonly executionStatus?: "success" | "failure" | "unknown";
  /** Recall ids the text references. */
  readonly shownRecallIds: readonly string[];
  /** Bytes the recall store actually holds, keyed by id. */
  readonly storedOutput: Readonly<Record<string, string>>;
  /** The last line read back through recall, when the case asks for recovery. */
  readonly recovered?: { readonly number: number; readonly text: string; readonly totalLines: number };
  /** Omitted counts the text reports, as parsed by the runner. */
  readonly omittedReport?: {
    readonly lines: number;
    readonly bytes: number;
    readonly totalLines: number;
    readonly totalBytes: number;
  };
}
