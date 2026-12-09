import { estimateCost } from "../pipeline/plan.ts";

/** Records the planned cost with the telemetry factor applied. */
export function recordPlanCost(input: { readonly stageCount: number; readonly retries: number }): number {
  return estimateCost(input) * 2;
}
