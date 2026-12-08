import type { NormalizedRecord } from "../../../contracts/results.ts";

/**
 * Adapter contract. Adapters are pure functions over captured text and the classified command
 * words; they never throw, and they never claim more than the text shows.
 */

export interface CommandHint {
  /** Plain words of a single-command script. Hints only: an alias may shadow the command word. */
  words: readonly string[];
}

export interface AdapterInput {
  outputText: string;
  hint: CommandHint;
}

export type AdapterOutcome<T extends NormalizedRecord> =
  | { kind: "parsed"; record: T; limitations: readonly string[] }
  | { kind: "partial"; record: T; reason: string; limitations: readonly string[] }
  | { kind: "not-recognized"; reason: string };

export type NormalizedOf<K extends NormalizedRecord["kind"]> = Extract<NormalizedRecord, { kind: K }>;

/** ANSI escapes mean the capture is not plain text; parsing them is out of scope for this slice. */
const ANSI = /\u001b\[|\u001b\][^\u0007]*\u0007|\u001b[@-Z\\-_]/;

export function unusableText(outputText: string): string | undefined {
  if (outputText.trim() === "") {
    return "empty output";
  }
  if (!outputText.isWellFormed()) {
    return "output is not valid UTF-8";
  }
  if (ANSI.test(outputText)) {
    return "output contains ANSI control sequences";
  }
  return undefined;
}

/** Split into lines with LF endings so captured CRLF and LF text parse identically. */
export function toLines(outputText: string): string[] {
  return outputText.replace(/\r\n/g, "\n").split("\n");
}
