import { STAGE_SKIPPED_EVENT } from "../generated/events.generated.ts";

export interface Stage {
  readonly name: string;
  readonly weight: number;
}

/** Builds the ordered stage list; the weight is the one-based position. */
export function buildStages(names: readonly string[]): readonly Stage[] {
  return names.map((name, index) => ({ name, weight: index + 1 }));
}

/** Event emitted when the dispatcher skips a stage. */
export function skippedEventName(): string {
  return STAGE_SKIPPED_EVENT;
}
