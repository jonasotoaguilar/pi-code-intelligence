import { annotationBlock } from "./annotation.ts";

/**
 * E02 for Bash: an observation about a capture the existing machinery already called a search.
 *
 * The conservative classifier ([`classifyScript`](../../shell/classification.ts)) decides whether a
 * script is one plain command, and the output pipeline's own adapter selection decides which command
 * produces a literal search report; this module restates their verdict and nothing else. It never
 * parses the captured bytes, never reads a matched path, never spawns anything and never runs the
 * command again: when the pipeline already recognized a search report, its counts are the counts
 * stated here, so no capture is processed twice.
 */

export interface BashSearchObservationInput {
  /** True when this capture is one plain command, not a pipeline, list or opaque script. */
  readonly simple: boolean;
  /** True when the existing adapter selection called that command a literal search. */
  readonly recognized: boolean;
  /** The command word, when a classifier read it; absent when the pipeline's own verdict was reused. */
  readonly commandWord?: string;
  /** Matches and files the pipeline's own report already counted. */
  readonly matches?: number;
  readonly files?: number;
}

/** `match`/`matches` and `file`/`files`, with the doubled consonant the first needs. */
function plural(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * One block for a recognized search, or `undefined`. With a pipeline report the counts come from it;
 * without one the observation states only what the classification proves, so no number is ever
 * invented from a second parse of the same bytes.
 */
export function bashSearchObservation(input: BashSearchObservationInput): string | undefined {
  if (!input.recognized || !input.simple) {
    return undefined;
  }
  if (input.matches !== undefined && input.files !== undefined) {
    return annotationBlock([
      `Search: the existing literal-search adapter recognized ${plural(input.matches, "match", "matches")} in ` +
        `${plural(input.files, "file", "files")} in this capture; every match above is unchanged and no line ` +
        "was parsed a second time.",
    ]);
  }
  const word = input.commandWord === undefined || input.commandWord === "" ? "" : `"${input.commandWord}" `;
  return annotationBlock([
    `Search: this capture is one plain ${word}search the existing classification recognizes; ` +
      "every match above is unchanged and nothing was re-read or re-executed.",
  ]);
}
