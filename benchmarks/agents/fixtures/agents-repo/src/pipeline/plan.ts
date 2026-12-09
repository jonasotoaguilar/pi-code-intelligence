export interface PlanInput {
  readonly stageCount: number;
  readonly retries: number;
}

/** Estimated cost in abstract units: one unit per stage plus one per retry. */
export function estimateCost(input: PlanInput): number {
  return input.stageCount + input.retries;
}
