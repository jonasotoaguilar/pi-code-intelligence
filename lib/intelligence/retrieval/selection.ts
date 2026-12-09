import type { ResolvedIntent, SearchMode } from "../intent/resolve.ts";

/**
 * Evidence-based selection (plan §6 E01b, TECHNICAL_SPEC §3).
 *
 * The resolver reads the query text and nothing else, so the `shape` and `mode` it publishes are a
 * hint. Once both backends have answered, what they returned decides which evidence is
 * authoritative: a shape hint only breaks a tie between two positive answers, and an empty answer
 * from one backend never discards the other. Selection is model-free, deterministic for the same
 * observation, and consumes the candidates the existing pipeline already collected, so it adds no
 * ranking of its own.
 */

export interface EvidenceObservation {
  /** Distinct candidates the structural provider returned in this call. */
  readonly structuralCandidates: number;
  /** Distinct candidates the textual provider returned in this call. */
  readonly textualCandidates: number;
}

export interface EvidenceSelection {
  /** What to publish: the hint, with the authoritative mode the answers support. */
  readonly intent: ResolvedIntent;
  /** True when text evidence leads the answer, because it is the authoritative evidence. */
  readonly textFirst: boolean;
}

export function selectEvidence(intent: ResolvedIntent, observed: EvidenceObservation): EvidenceSelection {
  const structural = observed.structuralCandidates > 0;
  const textual = observed.textualCandidates > 0;

  // One backend answered: that answer is the authoritative evidence whatever the hint expected.
  // Both answered (or neither): the hint decides, so an existing shape keeps its published mode.
  let mode: SearchMode = intent.mode;
  if (structural !== textual) {
    mode = structural ? "structural" : "textual";
  }

  // Text evidence leads while it is what answered. When only the graph answered, its definitions
  // lead instead: a path-shaped query must not push a real definition behind an empty text group.
  const textHinted = intent.shape === "literal" || intent.shape === "file-path" || intent.shape === "glob";
  const textFirst = textHinted ? !structural || textual : textual && !structural;

  return { intent: mode === intent.mode ? intent : { ...intent, mode }, textFirst };
}
